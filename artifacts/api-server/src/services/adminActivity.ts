// Журнал дій веб-панелі (06.12.2026): кожен запит до /api від залогіненого адміна лягає рядком у
// `admin_activity` — хто, який маршрут, з якої сторінки, статус і тривалість. Тіл запитів не пишемо
// (лише назви полів). Рядки копляться в памʼяті й пишуться пачкою, щоб не додавати запис у БД на
// кожен запит; збій запису журналу ніколи не валить сам запит. Вимикається ACTIVITY_LOG_ENABLED=0.
import type { RequestHandler } from "express";
import { db, adminActivityTable } from "@workspace/db";
import { lt, sql } from "drizzle-orm";
import { logger } from "../lib/logger";
import type { AuthedRequest } from "../lib/auth";

type Row = typeof adminActivityTable.$inferInsert;

const FLUSH_MS = 5_000;
const FLUSH_ROWS = 200;
const INSERT_CHUNK = 500; // 12 колонок × 500 — далеко від ліміту 65 535 параметрів одного запиту
const RETRY_MS = 15_000;
const MAX_BUFFER = 5_000; // БД недоступна довго — губимо найстаріше, а не памʼять процесу
const buf: Row[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
let failStreak = 0;
let retryAfter = 0; // після збою запису до цього часу не пишемо «по розміру» — лише таймером

const enabled = () => !["0", "false"].includes(String(process.env.ACTIVITY_LOG_ENABLED ?? "").toLowerCase());
// NUL-байт Postgres у text/jsonb не приймає — один такий рядок валив би всю пачку.
const clip = (raw: string, n: number) => { const s = raw.replace(/\u0000/g, ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

// Параметри запиту: до 12 ключів, значення — короткими рядками (масив → через кому).
// Значення параметрів, схожих на секрет (токен, код, підпис), у журнал не йдуть.
const SECRET_KEY = /token|secret|pass|pwd|code|key|sig|hash|auth|jwt|session|otp|cred/i;
function compactQuery(q: unknown): Record<string, string> | null {
  if (!q || typeof q !== "object") return null;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, v] of Object.entries(q as Record<string, unknown>)) {
    if (n >= 12) break;
    out[clip(k, 40)] = SECRET_KEY.test(k) ? "•"
      : Array.isArray(v) ? clip(v.map(x => (typeof x === "object" && x ? "{…}" : String(x ?? ""))).join(","), 80)
      : typeof v === "object" && v ? "{…}" // вкладені параметри не розгортаємо: всередині може бути що завгодно
      : clip(String(v ?? ""), 80);
    n++;
  }
  return n ? out : null;
}

function bodyKeysOf(body: unknown): string[] | null {
  if (!body || typeof body !== "object" || Array.isArray(body) || ArrayBuffer.isView(body)) return null;
  const keys = Object.keys(body as object).slice(0, 30).map(k => clip(k, 40));
  return keys.length ? keys : null;
}

// Шаблон маршруту: Express знає його лише для запиту, що дійшов до хендлера; інакше (403 гейта,
// 404) — фактичний шлях із числами, заміненими на :id, щоб рядки групувались. Коли відповідь
// формує загальний обробник помилок, Express уже повернув baseUrl і від шаблону лишається хвіст
// («/:id» замість «/bank/statements/:id») — тому шаблон беремо лише з тією ж кількістю сегментів.
const segments = (p: string) => p.split("/").filter(Boolean).length;
function routeOf(req: Parameters<RequestHandler>[0], path: string): string {
  const pattern = req.route?.path;
  if (typeof pattern === "string") {
    const full = (`${req.baseUrl ?? ""}${pattern}`.replace(/^\/api/, "").replace(/(.)\/$/, "$1")) || "/";
    if (segments(full) === segments(path)) return full;
  }
  return path.replace(/\/\d+(?=\/|$)/g, "/:id");
}

export const activityMiddleware: RequestHandler = (req, res, next) => {
  if (!enabled()) return next();
  const started = process.hrtime.bigint();
  const path = clip(req.path, 300);
  res.on("finish", () => {
    try {
      const admin = (req as AuthedRequest).admin;
      if (!admin) return; // публічні сторінки (підпис, анкета) і невдалі входи — не дії офісу
      buf.push({
        at: new Date(),
        adminId: admin.adminId,
        sessionId: admin.sessionId ?? null,
        method: req.method,
        route: clip(routeOf(req, path), 200),
        path,
        query: compactQuery(req.query),
        bodyKeys: bodyKeysOf(req.body),
        page: clip(String(req.get("X-Grafik-Page") ?? ""), 200) || null,
        status: res.statusCode,
        ms: Math.round(Number(process.hrtime.bigint() - started) / 1e6),
        reqId: String((req as { id?: unknown }).id ?? "") || null,
      });
      if (buf.length > MAX_BUFFER) buf.splice(0, buf.length - MAX_BUFFER);
      if (buf.length >= FLUSH_ROWS && Date.now() >= retryAfter) void flushActivity();
      else if (!timer) { timer = setTimeout(() => void flushActivity(), FLUSH_MS); timer.unref(); }
    } catch (e) { logger.warn({ err: e }, "admin activity: capture failed"); }
  });
  next();
};

async function insertRows(rows: Row[]): Promise<void> {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) await db.insert(adminActivityTable).values(rows.slice(i, i + INSERT_CHUNK));
}

export function flushActivity(): Promise<void> {
  if (flushing) return flushing;
  if (timer) { clearTimeout(timer); timer = null; }
  if (!buf.length) return Promise.resolve();
  const rows = buf.splice(0, buf.length);
  let wait = FLUSH_MS;
  flushing = insertRows(rows).then(() => { failStreak = 0; retryAfter = 0; })
    .catch(e => {
      // Короткий збій БД не має коштувати пачки: повертаємо її в буфер (у межах MAX_BUFFER) і
      // пробуємо знову через RETRY_MS — не на кожному наступному запиті. Після трьох невдач
      // поспіль пачку відпускаємо, щоб один «отруйний» рядок не заблокував журнал назавжди.
      // (Частина пачки могла встигнути записатись — повтор дасть дублі рядків; це прийнятніше
      // за втрату.)
      failStreak++;
      const drop = failStreak >= 3;
      if (drop) failStreak = 0;
      else { buf.unshift(...rows); if (buf.length > MAX_BUFFER) buf.splice(0, buf.length - MAX_BUFFER); }
      wait = RETRY_MS; retryAfter = Date.now() + RETRY_MS;
      logger.warn({ err: e, rows: rows.length, dropped: drop }, "admin activity: flush failed");
    })
    .finally(() => {
      flushing = null;
      if (buf.length && !timer) { timer = setTimeout(() => void flushActivity(), wait); timer.unref(); }
    });
  return flushing;
}

// Зупинка процесу: дочекатись запису, що вже летить, і дописати те, що встигло накопичитись.
export async function drainActivity(): Promise<void> {
  for (let i = 0; i < 2 && (flushing || buf.length); i++) await flushActivity();
}

// Нічне прибирання: сирі рядки старші за ACTIVITY_LOG_DAYS (типово 180) видаляються.
export async function pruneActivity(): Promise<number> {
  const raw = Math.floor(Number(process.env.ACTIVITY_LOG_DAYS));
  const days = Number.isFinite(raw) && raw >= 7 ? Math.min(raw, 3650) : 180;
  const r = await db.delete(adminActivityTable).where(lt(adminActivityTable.at, sql`now() - make_interval(days => ${days})`));
  return r.rowCount ?? 0;
}
