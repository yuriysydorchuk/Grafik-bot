// Запис екрана панелі (06.12.2026, рішення власника: «бачу лише я», працівники знають про запис).
// Веб (web/src/lib/replay.ts, rrweb) шле стиснені gzip-шматки подій сторінки; тут вони дописуються у файл
// вкладки: uploads/screen-replay/<день>/<adminId>/<мс початку>-<вкладка>.ndjson.gz (gzip-члени підряд).
// Перегляд — лише головному адміну (routes/activity.ts, сторінка /replays). На екранах є персональні дані,
// тому: файли поза git і поза публічною роздачею, на Drive — ПРИВАТНО (без «доступ за посиланням»:
// getOrCreateFolder з services/drive.ts тут не годиться — він відкриває папку всім, хто має лінк).
// Вимикач: REPLAY_ENABLED=0 (або спільний ACTIVITY_LOG_ENABLED=0). Локально файли живуть REPLAY_DAYS
// (типово 30) — з них грає сторінка; нічний крон 04:00 складає завершені дні на Drive і чистить старі.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import type { Writable } from "node:stream";
import { google } from "googleapis";
import { db, settingsTable, adminsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { UPLOADS_ROOT } from "../lib/uploads";
import { addDaysStr } from "../lib/dates";
import { warsawToday } from "./taskUtils";
import { getDriveAuth } from "./drive";
import { logger } from "../lib/logger";

const gunzip = promisify(zlib.gunzip);

export const REPLAY_DIR = path.join(UPLOADS_ROOT, "screen-replay");
export const MAX_CHUNK = 3 * 1024 * 1024;        // один стиснений шматок (повний знімок великої сторінки ≈ 0,3–1 МБ)
const MAX_INFLATED = 64 * 1024 * 1024;           // захист від gzip-бомби
const TAB_RE = /^[a-z0-9]{6,24}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const FILE_RE = /^\d{13}-[a-z0-9]{6,24}$/;
const EXT = ".ndjson.gz";
const ARCHIVED = ".archived";                    // маркер у теці дня: день складено на Drive
const DRIVE_FOLDER = "Grafik — записи екрана";
const DRIVE_FOLDER_KEY = "replay_drive_folder_id";

const off = (v: unknown) => ["0", "false"].includes(String(v ?? "").toLowerCase());
const num = (v: unknown, def: number, min: number, max: number) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : def; };
export const replayEnabled = () => !off(process.env.ACTIVITY_LOG_ENABLED) && !off(process.env.REPLAY_ENABLED);
export const replayDays = () => num(process.env.REPLAY_DAYS, 30, 1, 365);
const dailyBytes = () => num(process.env.REPLAY_DAILY_MB, 300, 10, 5000) * 1024 * 1024;

const adminDir = (day: string, adminId: number) => path.join(REPLAY_DIR, day, String(adminId));
async function findTabFile(day: string, adminId: number, tab: string): Promise<string | null> {
  const dir = adminDir(day, adminId);
  const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
  const hit = names.find(n => n.endsWith(`-${tab}${EXT}`));
  return hit ? path.join(dir, hit) : null;
}
async function dirBytes(dir: string): Promise<number> {
  let sum = 0;
  for (const n of await fs.promises.readdir(dir).catch(() => [] as string[])) sum += (await fs.promises.stat(path.join(dir, n)).catch(() => null))?.size ?? 0;
  return sum;
}

// Черга на ЛЮДИНУ (не на вкладку): шматки лягають у порядку надходження, а денна квота рахується без гонок
// між вкладками. Розпаковування (найдорожче) теж іде по одному на людину; довша черга — відмова «busy».
const queues = new Map<number, { tail: Promise<unknown>; waiting: number }>();
const MAX_WAITING = 8;

// Дописати шматок запису. Повертає причину відмови (для статусу відповіді) або null.
export async function appendReplayChunk(adminId: number, tab: string, gz: Buffer): Promise<"bad" | "quota" | "busy" | null> {
  if (!TAB_RE.test(tab) || gz.length < 20 || gz.length > MAX_CHUNK || gz[0] !== 0x1f || gz[1] !== 0x8b) return "bad";
  const q = queues.get(adminId) ?? { tail: Promise.resolve(), waiting: 0 };
  if (q.waiting >= MAX_WAITING) return "busy";
  queues.set(adminId, q);
  q.waiting++;
  const run = q.tail.catch(() => {}).then(() => writeChunk(adminId, tab, gz));
  q.tail = run;
  try { return await run; } finally { if (--q.waiting === 0 && queues.get(adminId) === q) queues.delete(adminId); }
}

async function writeChunk(adminId: number, tab: string, gz: Buffer): Promise<"bad" | "quota" | null> {
  const today = warsawToday();
  const limit = dailyBytes();
  const todayDir = adminDir(today, adminId);
  let file = await findTabFile(today, adminId, tab);
  if (!file) {
    // вкладка, відкрита з учора, дописується у свій учорашній файл — запис не рветься опівночі;
    // учорашня квота вичерпана — починаємо файл сьогодні (плеєр стартує з першого повного знімка в ньому)
    const y = await findTabFile(addDaysStr(today, -1), adminId, tab);
    if (y && (await dirBytes(path.dirname(y))) + gz.length <= limit) file = y;
  }
  if ((!file || path.dirname(file) === todayDir) && (await dirBytes(todayDir)) + gz.length > limit) return "quota";
  // битий gzip-член зіпсував би читання всього файла — перевіряємо до запису
  try { await gunzip(gz, { maxOutputLength: MAX_INFLATED }); } catch { return "bad"; }
  if (!file) {
    await fs.promises.mkdir(todayDir, { recursive: true });
    file = path.join(todayDir, `${Date.now()}-${tab}${EXT}`);
  }
  const before = (await fs.promises.stat(file).catch(() => null))?.size ?? 0;
  try { await fs.promises.appendFile(file, gz); }
  catch (e) {
    // обірваний запис (диск) лишив би пів gzip-члена посеред файла — відкочуємо до попереднього розміру
    await (before ? fs.promises.truncate(file, before) : fs.promises.rm(file, { force: true })).catch(() => {});
    throw e;
  }
  return null;
}

export interface ReplayItem { day: string; adminId: number; adminName: string | null; file: string; startedAt: string; endedAt: string; bytes: number }

export async function replayDayList(): Promise<string[]> {
  return (await fs.promises.readdir(REPLAY_DIR).catch(() => [] as string[])).filter(n => DAY_RE.test(n)).sort().reverse();
}

export async function listReplays(day: string): Promise<ReplayItem[]> {
  if (!DAY_RE.test(day)) return [];
  const names = new Map((await db.select({ id: adminsTable.id, name: adminsTable.name }).from(adminsTable)).map(a => [a.id, a.name]));
  const out: ReplayItem[] = [];
  for (const a of await fs.promises.readdir(path.join(REPLAY_DIR, day)).catch(() => [] as string[])) {
    const adminId = Number(a);
    if (!Number.isInteger(adminId) || adminId <= 0) continue;
    for (const n of await fs.promises.readdir(adminDir(day, adminId)).catch(() => [] as string[])) {
      const file = n.endsWith(EXT) ? n.slice(0, -EXT.length) : "";
      if (!FILE_RE.test(file)) continue;
      const st = await fs.promises.stat(path.join(adminDir(day, adminId), n)).catch(() => null);
      if (!st) continue;
      out.push({ day, adminId, adminName: names.get(adminId) ?? null, file, startedAt: new Date(Number(file.slice(0, 13))).toISOString(), endedAt: st.mtime.toISOString(), bytes: st.size });
    }
  }
  return out.sort((x, y) => x.startedAt.localeCompare(y.startedAt));
}

// Шлях до файла запису з параметрів маршруту (усе звіряється з шаблонами — без виходу з теки).
export function replayFilePath(day: string, adminId: number, file: string): string | null {
  if (!DAY_RE.test(day) || !Number.isInteger(adminId) || adminId <= 0 || !FILE_RE.test(file)) return null;
  const p = path.join(adminDir(day, adminId), `${file}${EXT}`);
  return fs.existsSync(p) ? p : null;
}
// Розпакований потік подій (NDJSON) у відповідь: Node читає gzip-члени підряд як один потік.
// Помилка читання чи пошкоджений хвіст не валять процес і не рвуть відповідь — віддаємо те, що розпакувалось.
export function streamReplay(p: string, res: Writable): void {
  const src = fs.createReadStream(p);
  const gun = zlib.createGunzip();
  const finish = () => { src.destroy(); gun.destroy(); if (!res.writableEnded) res.end(); };
  src.on("error", finish);
  gun.on("error", finish);
  res.on("close", () => { src.destroy(); gun.destroy(); });
  src.pipe(gun).pipe(res);
}

// ── нічний архів на Drive і чистка ───────────────────────────────────────────
async function getSetting(key: string): Promise<string | null> {
  return (await db.select({ v: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, key)))[0]?.v ?? null;
}
const driveConfigured = () => !!(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET && process.env.GOOGLE_OAUTH_REFRESH_TOKEN);

type Drive = ReturnType<typeof google.drive>;
const FOLDER_MIME = "application/vnd.google-apps.folder";

// Приватна тека: без permissions.create — бачить лише власник акаунта Drive. Наявну теку з такою назвою
// беремо, ТІЛЬКИ якщо вона нікому не поширена (shared=false, враховує й успадкований доступ); поширену
// обходимо й створюємо поруч нову — записи не мають опинитись у теці, яку хтось колись відкрив.
async function privateFolder(drive: Drive, name: string, parentId: string | null): Promise<string> {
  const esc = name.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const q = `name='${esc}' and mimeType='${FOLDER_MIME}' and trashed=false and '${parentId ?? "root"}' in parents`;
  const found = ((await drive.files.list({ q, fields: "files(id,shared)", spaces: "drive", pageSize: 50 })).data.files ?? []).find(f => f.id && !f.shared);
  if (found?.id) return found.id;
  const id = (await drive.files.create({ requestBody: { name, mimeType: FOLDER_MIME, parents: [parentId ?? "root"] }, fields: "id,shared" })).data;
  if (id.shared) throw new Error("нова тека записів на Drive успадкувала спільний доступ — архів зупинено");
  return id.id!;
}
// збережена коренева тека ще існує й досі приватна?
async function stillPrivate(drive: Drive, id: string): Promise<boolean> {
  try { const f = (await drive.files.get({ fileId: id, fields: "id,trashed,shared" })).data; return !f.trashed && !f.shared; }
  catch (e) { if ((e as { code?: number; status?: number })?.code === 404 || (e as { status?: number })?.status === 404) return false; throw e; }
}

// Усі файли дня завантажено → true (тоді ставиться маркер); хоч один не вдався → false, наступної ночі повтор.
async function archiveDay(day: string): Promise<{ uploaded: number; complete: boolean }> {
  const drive = google.drive({ version: "v3", auth: getDriveAuth() });
  let rootId = await getSetting(DRIVE_FOLDER_KEY);
  if (!rootId || !(await stillPrivate(drive, rootId))) {
    rootId = await privateFolder(drive, DRIVE_FOLDER, null);
    await db.insert(settingsTable).values({ key: DRIVE_FOLDER_KEY, value: rootId }).onConflictDoUpdate({ target: settingsTable.key, set: { value: rootId, updatedAt: new Date() } });
  }
  const dayId = await privateFolder(drive, day, rootId);
  // що вже лежить на Drive (повтор після збою посеред дня) — за сталим ключем, не за назвою: імʼя людини можуть змінити
  const have = new Set<string>();
  let pageToken: string | undefined;
  do {
    const r = (await drive.files.list({ q: `'${dayId}' in parents and trashed=false`, fields: "nextPageToken, files(appProperties)", pageSize: 1000, pageToken })).data;
    for (const f of r.files ?? []) if (f.appProperties?.replayKey) have.add(f.appProperties.replayKey);
    pageToken = r.nextPageToken ?? undefined;
  } while (pageToken);

  let uploaded = 0, complete = true;
  for (const it of await listReplays(day)) {
    const replayKey = `${it.day}/${it.adminId}/${it.file}`;
    if (have.has(replayKey)) continue;
    const p = replayFilePath(it.day, it.adminId, it.file);
    if (!p) continue;
    const who = (it.adminName ?? `admin${it.adminId}`).replace(/[^\p{L}\p{N} _.-]/gu, "_");
    const tmp = path.join(os.tmpdir(), `replay-${randomBytes(8).toString("hex")}.gz`);
    try {
      // Один gzip-член замість багатьох: такий файл відкриє будь-який розпакувальник (і плеєр «з диска»).
      // Потоком через тимчасовий файл — розпакований запис у памʼять не беремо. Пошкоджений запис
      // перепакувати не вдасться — тоді кладемо на Drive як є (позначка raw), щоб не втратити.
      let src = tmp, name = `${who}__${it.file}${EXT}`;
      try { await pipeline(fs.createReadStream(p), zlib.createGunzip(), zlib.createGzip(), fs.createWriteStream(tmp)); }
      catch { src = p; name = `${who}__${it.file}.raw${EXT}`; }
      await drive.files.create({ requestBody: { name, parents: [dayId], mimeType: "application/gzip", appProperties: { replayKey } }, media: { mimeType: "application/gzip", body: fs.createReadStream(src) }, fields: "id" });
      uploaded++;
    } catch (e) {
      complete = false;
      logger.warn({ err: (e as Error)?.message, day, file: it.file }, "screen replay: файл не ліг на Drive");
    } finally { await fs.promises.rm(tmp, { force: true }).catch(() => {}); }
  }
  return { uploaded, complete };
}

// Крон 04:00: завершені дні → Drive (маркер у теці дня), далі чистка локальних тек, старших за REPLAY_DAYS.
// Не складений на Drive день тримаємо вдвічі довше (збій Drive не мусить зʼїсти запис), потім усе одно чистимо — диск важливіший.
export async function archiveAndPruneReplays(): Promise<{ archived: number; pruned: number }> {
  const today = warsawToday();
  let archived = 0, pruned = 0;
  for (const day of await replayDayList()) {
    const dir = path.join(REPLAY_DIR, day);
    const marker = path.join(dir, ARCHIVED);
    let done = fs.existsSync(marker);
    // учорашній день ще може дописуватись вкладкою, відкритою з учора, — складаємо з дводенним запасом
    if (!done && day < addDaysStr(today, -1) && replayEnabled() && driveConfigured()) {
      try {
        const r = await archiveDay(day);
        archived += r.uploaded;
        if (r.complete) { await fs.promises.writeFile(marker, new Date().toISOString()); done = true; }
      }
      catch (e) { logger.warn({ err: (e as Error)?.message, day }, "screen replay: архів на Drive не вдався"); }
    }
    const keep = replayDays();
    if (day < addDaysStr(today, -(done ? keep : keep * 2))) { await fs.promises.rm(dir, { recursive: true, force: true }); pruned++; }
  }
  return { archived, pruned };
}
