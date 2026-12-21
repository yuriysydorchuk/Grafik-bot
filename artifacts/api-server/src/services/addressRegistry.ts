// Реєстр адрес для анкети (#86, 21.12.2026): PRG GUGiK «punkty adresowe» — офіційний реєстр усіх адрес Польщі
// з поштовими кодами, оновлюється щодня. Джерело відкривається лише з сервера (з локальної мережі — таймаут),
// тож довідник будує сам застосунок: раз на місяць качає архів кожного воєводства (~40 МБ zip, усередині
// shapefile, потрібен лише .dbf — до 1 ГБ), читає його потоком і зводить до місцевостей, вулиць і поштових кодів.
// Номери будинків тримаємо лише там, де на вулиці кілька кодів (код залежить від номера).
// Urząd skarbowy за адресою — lib/taxOfficeByGmina.ts (гміна → urząd, розпорядження МФ) + підтвердження офісу
// для міст з кількома urzędami (ref_tax_office_streets).
import { createReadStream, createWriteStream, promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";
import { randomBytes } from "node:crypto";
import {
  db, refAddrPlacesTable, refAddrStreetsTable, refAddrCodesTable, refRegistryStateTable, refTaxOfficeStreetsTable,
} from "@workspace/db";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import { POWIAT_NAMES, VOIVODESHIP_NAMES } from "../lib/tercNames";
import { taxOfficesForGmina } from "../lib/taxOfficeByGmina";
import { logger } from "../lib/logger";

export const VOIVODESHIP_CODES = ["02", "04", "06", "08", "10", "12", "14", "16", "18", "20", "22", "24", "26", "28", "30", "32"] as const;
const PRG_URL = (woj: string) => `https://opendata.geoportal.gov.pl/prg/adresy/PunktyAdresowe/${woj}/${woj}.zip`;

export const normAddr = (s: string): string =>
  s.toLocaleLowerCase("pl-PL").replace(/ł/g, "l").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

// ── zip: лише читання одного запису (deflate / stored), без zip64 — архів воєводства < 4 ГБ ─────────────────
async function zipEntry(file: string, name: RegExp): Promise<{ stream: NodeJS.ReadableStream; size: number; entry: string }> {
  const fh = await fsp.open(file, "r");
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65_557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("zip: немає кінцевого запису");
    const cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16);
    if (cdOff === 0xffffffff) throw new Error("zip64 не підтримується");
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOff);
    for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50;) {
      const method = cd.readUInt16LE(p + 10), csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
      const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32), lho = cd.readUInt32LE(p + 42);
      const entry = cd.toString("utf8", p + 46, p + 46 + nlen);
      p += 46 + nlen + xlen + clen;
      if (!name.test(entry)) continue;
      const lh = Buffer.alloc(30);
      await fh.read(lh, 0, 30, lho);
      if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error("zip: зіпсований локальний заголовок");
      const start = lho + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
      if (method !== 0 && method !== 8) throw new Error(`zip: метод ${method} не підтримується`);
      if (!csize) throw new Error(`zip: порожній ${entry}`);
      const raw = createReadStream(file, { start, end: start + csize - 1 });
      if (method === 0) return { stream: raw, size: usize, entry };
      // pipe() не передає помилку читання далі — без цього збій диска став би неперехопленою подією й поклав процес
      const inflate = createInflateRaw();
      raw.on("error", e => inflate.destroy(e));
      return { stream: raw.pipe(inflate), size: usize, entry };
    }
    throw new Error(`zip: немає файла ${name}`);
  } finally { await fh.close(); }
}

// ── dbf (dBASE III, як у shapefile PRG): потоком, запис за записом ───────────────────────────────────────
export async function* dbfRecords(stream: AsyncIterable<Buffer | string>): AsyncGenerator<Record<string, string>> {
  let buf = Buffer.alloc(0);
  let fields: { name: string; off: number; len: number }[] | null = null;
  let recLen = 0, headerLen = 0, total = 0, seen = 0;
  for await (const chunk of stream) {
    buf = buf.length ? Buffer.concat([buf, Buffer.from(chunk)]) : Buffer.from(chunk);
    if (!fields) {
      if (buf.length < 32) continue;
      total = buf.readUInt32LE(4); headerLen = buf.readUInt16LE(8); recLen = buf.readUInt16LE(10);
      if (buf.length < headerLen) continue;
      fields = [];
      let off = 1;
      for (let p = 32; p + 32 <= headerLen && buf[p] !== 0x0d; p += 32) {
        const name = buf.toString("latin1", p, p + 11).replace(/\0.*$/, "");
        const len = buf[p + 16]!;
        fields.push({ name, off, len }); off += len;
      }
      buf = buf.subarray(headerLen);
    }
    let p = 0;
    while (seen < total && p + recLen <= buf.length) {
      if (buf[p] !== 0x2a) { // «*» — видалений запис
        const rec: Record<string, string> = {};
        for (const f of fields) rec[f.name] = buf.toString("utf8", p + f.off, p + f.off + f.len).trim();
        yield rec;
      }
      p += recLen; seen++;
    }
    buf = buf.subarray(p);
    if (seen >= total) break;
  }
}

// ── зведення ─────────────────────────────────────────────────────────────────────────────────────────────
interface PlaceAgg { name: string; terytGmi: string; gmina: string; points: number }
interface StreetAgg { name: string; points: number; codes: Map<string, Set<string>> }
export interface AddressAgg { places: Map<string, PlaceAgg>; streets: Map<string, StreetAgg> }

export function newAgg(): AddressAgg { return { places: new Map(), streets: new Map() }; }

export function addPoint(agg: AddressAgg, r: Record<string, string>): void {
  const simc = r.ID_SIMC ?? "", kod = r.KOD_POCZT ?? "", teryt = r.TERYT_GMI ?? "";
  if (!/^\d{7}$/.test(simc) || !/^\d{2}-\d{3}$/.test(kod) || !/^\d{7}$/.test(teryt)) return;
  const pl = agg.places.get(simc);
  if (pl) pl.points++; else agg.places.set(simc, { name: r.NAZWA_MSC ?? "", terytGmi: teryt, gmina: r.NAZWA_GMI ?? "", points: 1 });
  const ulic = /^\d{5}$/.test(r.ID_ULIC ?? "") ? r.ID_ULIC! : "";
  const key = `${simc}|${ulic}`;
  let st = agg.streets.get(key);
  if (!st) agg.streets.set(key, st = { name: ulic ? r.NAZWA_ULC ?? "" : "", points: 0, codes: new Map() });
  st.points++;
  let nums = st.codes.get(kod);
  if (!nums) st.codes.set(kod, nums = new Set());
  if (r.NUMER_PORZ) nums.add(r.NUMER_PORZ.toUpperCase());
}

// Записати зведення одного воєводства: старі рядки воєводства прибираємо в тій самій транзакції
export async function saveVoivodeship(woj: string, agg: AddressAgg): Promise<number> {
  const places = [...agg.places].map(([simc, p]) => ({ simc, name: p.name, terytGmi: p.terytGmi, gmina: p.gmina, search: normAddr(p.name), points: p.points }));
  const streets: (typeof refAddrStreetsTable.$inferInsert)[] = [];
  const codes: (typeof refAddrCodesTable.$inferInsert)[] = [];
  for (const [key, s] of agg.streets) {
    const [simc, ulic] = key.split("|") as [string, string];
    const kods = [...s.codes.keys()].sort();
    streets.push({ simc, ulic, name: s.name, codes: kods, search: normAddr(s.name), points: s.points });
    for (const kod of kods) codes.push({ kod, simc, ulic, numbers: kods.length > 1 ? [...s.codes.get(kod)!].sort() : null });
  }
  await db.transaction(async tx => {
    const old = tx.select({ simc: refAddrPlacesTable.simc }).from(refAddrPlacesTable).where(like(refAddrPlacesTable.terytGmi, `${woj}%`));
    await tx.delete(refAddrCodesTable).where(inArray(refAddrCodesTable.simc, old));
    await tx.delete(refAddrStreetsTable).where(inArray(refAddrStreetsTable.simc, old));
    await tx.delete(refAddrPlacesTable).where(like(refAddrPlacesTable.terytGmi, `${woj}%`));
    // місцевість, яку раніше записало інше воєводство (зміна адмінподілу), — її старі вулиці й індекси теж геть
    for (let i = 0; i < places.length; i += 1000) {
      const simcs = places.slice(i, i + 1000).map(p => p.simc);
      await tx.delete(refAddrCodesTable).where(inArray(refAddrCodesTable.simc, simcs));
      await tx.delete(refAddrStreetsTable).where(inArray(refAddrStreetsTable.simc, simcs));
      await tx.delete(refAddrPlacesTable).where(inArray(refAddrPlacesTable.simc, simcs));
    }
    for (let i = 0; i < places.length; i += 1000) await tx.insert(refAddrPlacesTable).values(places.slice(i, i + 1000)).onConflictDoNothing();
    for (let i = 0; i < streets.length; i += 1000) await tx.insert(refAddrStreetsTable).values(streets.slice(i, i + 1000)).onConflictDoNothing();
    for (let i = 0; i < codes.length; i += 1000) await tx.insert(refAddrCodesTable).values(codes.slice(i, i + 1000)).onConflictDoNothing();
  });
  return streets.length;
}

async function setState(key: string, patch: { rows?: number; error?: string | null; ok?: boolean }) {
  const now = new Date();
  const values = { key, rows: patch.rows ?? null, error: patch.error ?? null, refreshedAt: patch.ok ? now : null, updatedAt: now };
  await db.insert(refRegistryStateTable).values(values).onConflictDoUpdate({
    target: refRegistryStateTable.key,
    set: { error: values.error, updatedAt: now, ...(patch.ok ? { refreshedAt: now, rows: values.rows } : {}) },
  });
}
export { setState as setRegistryState };

// Оновити одне воєводство з архіву (файл уже на диску) — для крону й тестів
export async function importVoivodeshipZip(woj: string, zipFile: string): Promise<number> {
  const { stream } = await zipEntry(zipFile, /PunktyAdresowe.*\.dbf$/i);
  const agg = newAgg();
  for await (const r of dbfRecords(stream as AsyncIterable<Buffer>)) addPoint(agg, r);
  if (!agg.places.size) throw new Error("порожній архів");
  return saveVoivodeship(woj, agg);
}

// Місячний синк (scheduler): воєводства по черзі; збій одного не зупиняє решту й не чіпає його старі дані
// крон, стартовий синк і ручна кнопка — у тому самому процесі: другий виклик чекає на перший, а не качає паралельно
let inflight: Promise<{ ok: string[]; failed: string[] }> | null = null;
export function syncAddressRegistry(opts: { voivodeships?: readonly string[]; fetcher?: typeof fetch } = {}): Promise<{ ok: string[]; failed: string[] }> {
  if (!inflight) inflight = runAddressSync(opts).finally(() => { inflight = null; });
  return inflight;
}
async function runAddressSync(opts: { voivodeships?: readonly string[]; fetcher?: typeof fetch }): Promise<{ ok: string[]; failed: string[] }> {
  const fetcher = opts.fetcher ?? fetch;
  const ok: string[] = [], failed: string[] = [];
  const list = opts.voivodeships ?? VOIVODESHIP_CODES;
  // джерело недоступне (локальна машина — лише сервер бачить opendata.geoportal) — не чекати 16 таймаутів
  try {
    const probe = await fetcher(PRG_URL(list[0] ?? "06"), { method: "HEAD", signal: AbortSignal.timeout(30_000) });
    if (!probe.ok) throw new Error(`HTTP ${probe.status}`);
  } catch (e: any) {
    await setState("prg", { error: `джерело недоступне: ${String(e?.message ?? e).slice(0, 200)}` }).catch(() => {});
    return { ok, failed: [...list] };
  }
  await setState("prg", { ok: true }).catch(() => {});
  for (const woj of list) {
    const file = path.join(tmpdir(), `prg-${woj}-${process.pid}-${randomBytes(4).toString("hex")}.zip`);
    try {
      const res = await fetcher(PRG_URL(woj), { signal: AbortSignal.timeout(15 * 60_000) });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body as any), createWriteStream(file));
      const rows = await importVoivodeshipZip(woj, file);
      await setState(`prg:${woj}`, { rows, ok: true });
      ok.push(woj);
    } catch (e: any) {
      failed.push(woj);
      logger.warn({ err: e, woj }, "PRG: воєводство не оновлено");
      await setState(`prg:${woj}`, { error: String(e?.message ?? e).slice(0, 300) }).catch(() => {});
    } finally {
      await fsp.rm(file, { force: true }).catch(() => {});
    }
  }
  return { ok, failed };
}

// ── пошук для поля адреси ───────────────────────────────────────────────────────────────────────────────
export interface PlaceHit { simc: string; name: string; gmina: string; powiat: string; voivodeship: string; terytGmi: string; codes?: string[] }
const placeView = (p: { simc: string; name: string; gmina: string; terytGmi: string }, codes?: string[]): PlaceHit => ({
  simc: p.simc, name: p.name, gmina: p.gmina, terytGmi: p.terytGmi,
  powiat: POWIAT_NAMES[p.terytGmi.slice(0, 4)] ?? "", voivodeship: VOIVODESHIP_NAMES[p.terytGmi.slice(0, 2)] ?? "",
  ...(codes ? { codes } : {}),
});

// q — поштовий код (повний чи початок «20-0») або назва місцевості (початок слова, без діакритики)
export async function searchPlaces(q: string, limit = 20): Promise<PlaceHit[]> {
  const s = q.trim();
  const lim = Math.min(Math.max(limit, 1), 50);
  const code = s.replace(/\s/g, "").match(/^(\d{2})-?(\d{0,3})$/);
  if (code) {
    const prefix = `${code[1]}-${code[2]}`;
    const rows = await db.select({
      simc: refAddrPlacesTable.simc, name: refAddrPlacesTable.name, gmina: refAddrPlacesTable.gmina, terytGmi: refAddrPlacesTable.terytGmi,
      codes: sql<string[]>`array_agg(distinct ${refAddrCodesTable.kod} order by ${refAddrCodesTable.kod})`,
    }).from(refAddrCodesTable).innerJoin(refAddrPlacesTable, eq(refAddrPlacesTable.simc, refAddrCodesTable.simc))
      .where(like(refAddrCodesTable.kod, `${prefix}%`))
      .groupBy(refAddrPlacesTable.simc, refAddrPlacesTable.name, refAddrPlacesTable.gmina, refAddrPlacesTable.terytGmi, refAddrPlacesTable.points)
      .orderBy(desc(refAddrPlacesTable.points)).limit(lim);
    return rows.map(p => placeView(p, p.codes));
  }
  const n = normAddr(s);
  if (n.length < 2) return [];
  const rows = await db.select().from(refAddrPlacesTable)
    .where(sql`(${refAddrPlacesTable.search} like ${n + "%"} or ${refAddrPlacesTable.search} like ${"% " + n + "%"})`)
    .orderBy(sql`(${refAddrPlacesTable.search} = ${n}) desc`, desc(refAddrPlacesTable.points)).limit(lim);
  return rows.map(p => placeView(p));
}

export async function placeBySimc(simc: string): Promise<PlaceHit | null> {
  if (!/^\d{7}$/.test(simc)) return null;
  const [p] = await db.select().from(refAddrPlacesTable).where(eq(refAddrPlacesTable.simc, simc));
  return p ? placeView(p) : null;
}

export interface StreetHit { ulic: string; name: string; codes: string[] }
// Вулиці місцевості; q — частина назви (без діакритики), порожньо — найбільші
export async function placeStreets(simc: string, q = "", limit = 30): Promise<StreetHit[]> {
  if (!/^\d{7}$/.test(simc)) return [];
  const n = normAddr(q);
  const rows = await db.select({ ulic: refAddrStreetsTable.ulic, name: refAddrStreetsTable.name, codes: refAddrStreetsTable.codes }).from(refAddrStreetsTable)
    .where(and(eq(refAddrStreetsTable.simc, simc), n ? sql`(${refAddrStreetsTable.search} like ${n + "%"} or ${refAddrStreetsTable.search} like ${"% " + n + "%"})` : undefined))
    .orderBy(desc(refAddrStreetsTable.points)).limit(Math.min(Math.max(limit, 1), 100));
  return rows;
}

// Поштовий код для номера будинку: один код на вулиці — він; кілька — за номером, інакше null (людина вибирає)
export async function codeForHouse(simc: string, ulic: string, house: string): Promise<{ codes: string[]; code: string | null }> {
  const [st] = await db.select({ codes: refAddrStreetsTable.codes }).from(refAddrStreetsTable)
    .where(and(eq(refAddrStreetsTable.simc, simc), eq(refAddrStreetsTable.ulic, ulic)));
  if (!st) return { codes: [], code: null };
  if (st.codes.length === 1) return { codes: st.codes, code: st.codes[0]! };
  const nr = house.trim().toUpperCase().replace(/\s+/g, "");
  if (!nr) return { codes: st.codes, code: null };
  const hit = await db.select({ kod: refAddrCodesTable.kod }).from(refAddrCodesTable)
    .where(and(eq(refAddrCodesTable.simc, simc), eq(refAddrCodesTable.ulic, ulic), sql`${nr} = any(${refAddrCodesTable.numbers})`));
  return { codes: st.codes, code: hit.length === 1 ? hit[0]!.kod : null };
}

// Urząd skarbowy за адресою: urzędy гміни; у місті з кількома — спершу ті, які офіс уже підтверджував для цієї вулиці
export async function taxOfficesForAddress(simc: string | null | undefined, ulic: string | null | undefined): Promise<{ offices: string[]; exact: boolean }> {
  if (!simc) return { offices: [], exact: false };
  const [p] = await db.select({ terytGmi: refAddrPlacesTable.terytGmi }).from(refAddrPlacesTable).where(eq(refAddrPlacesTable.simc, simc));
  const offices = taxOfficesForGmina(p?.terytGmi);
  if (offices.length <= 1) return { offices, exact: offices.length === 1 };
  const learned = await db.select({ office: refTaxOfficeStreetsTable.office, n: refTaxOfficeStreetsTable.confirmations }).from(refTaxOfficeStreetsTable)
    .where(and(eq(refTaxOfficeStreetsTable.simc, simc), eq(refTaxOfficeStreetsTable.ulic, ulic ?? "")));
  const score = new Map(learned.map(l => [l.office, l.n]));
  return { offices: [...offices].sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0) || a.localeCompare(b, "pl")), exact: false };
}

// Офіс підтвердив анкету з адресою в місті з кількома urzędami → «вулиця → urząd» +1
export async function learnTaxOffice(simc: string | null | undefined, ulic: string | null | undefined, office: string | null | undefined): Promise<void> {
  if (!simc || !office) return;
  const { offices } = await taxOfficesForAddress(simc, ulic);
  if (offices.length <= 1 || !offices.includes(office)) return;
  await db.insert(refTaxOfficeStreetsTable).values({ simc, ulic: ulic ?? "", office }).onConflictDoUpdate({
    target: [refTaxOfficeStreetsTable.simc, refTaxOfficeStreetsTable.ulic, refTaxOfficeStreetsTable.office],
    set: { confirmations: sql`${refTaxOfficeStreetsTable.confirmations} + 1`, lastAt: new Date() },
  });
}

export async function addressRegistrySummary(): Promise<{ places: number; streets: number; states: { key: string; refreshedAt: string | null; rows: number | null; error: string | null }[] }> {
  const [[{ places }], [{ streets }], states] = await Promise.all([
    db.select({ places: sql<number>`count(*)::int` }).from(refAddrPlacesTable),
    db.select({ streets: sql<number>`count(*)::int` }).from(refAddrStreetsTable),
    db.select({ key: refRegistryStateTable.key, refreshedAt: sql<string | null>`${refRegistryStateTable.refreshedAt}::text`, rows: refRegistryStateTable.rows, error: refRegistryStateTable.error }).from(refRegistryStateTable).orderBy(refRegistryStateTable.key),
  ]);
  return { places, streets, states };
}

// Спільний обробник запитів поля адреси (панель — /reference/address/*, анкета працівника — /passport-scan/:token/address/*)
export async function addressLookup(kind: string, q: Record<string, unknown>): Promise<unknown | null> {
  const str = (k: string, max = 80) => (typeof q[k] === "string" ? (q[k] as string).slice(0, max) : "");
  switch (kind) {
    case "places": return { places: await searchPlaces(str("q")) };
    case "streets": return { streets: await placeStreets(str("simc", 7), str("q")) };
    case "code": return codeForHouse(str("simc", 7), str("ulic", 5), str("nr", 12));
    case "tax-offices": return taxOfficesForAddress(str("simc", 7), str("ulic", 5));
    default: return null;
  }
}

// ── адреса анкети ↔ довідник (#86) ───────────────────────────────────────────────────────────────────────
export type AddrPrefix = "reg" | "zam";
const ADDR_NAME_KEYS = ["Wojewodztwo", "Powiat", "Gmina", "Miejscowosc", "Ulica", "NumerDomu", "KodPocztowy"] as const;
type AddrNames = Record<(typeof ADDR_NAME_KEYS)[number], string>;
export interface AddressLink { simc: string | null; ulic: string | null; manual: boolean }

/**
 * Привʼязка адреси анкети до довідника PRG. Вибрано з довідника (`simc`, без `manual`) → назви
 * воєводства/повіту/гміни/місцевості/вулиці беремо з довідника (не з тіла), індекс мусить бути
 * одним з індексів вулиці. «Ввести вручну» (`manual`) або закордонна адреса — як вписано, без привʼязки.
 * Без обох (старий клієнт, частковий офісний запис) — як вписано, привʼязка порожня («до розбору»).
 */
export async function linkAddress(prefix: AddrPrefix, body: Record<string, unknown>, names: AddrNames):
  Promise<{ link: AddressLink; names: AddrNames; errors: Record<string, string> }> {
  const errors: Record<string, string> = {};
  const manual = body[`${prefix}Manual`] === true;
  const simc = typeof body[`${prefix}Simc`] === "string" ? (body[`${prefix}Simc`] as string).trim() : "";
  if (manual || !simc) return { link: { simc: null, ulic: null, manual }, names, errors };
  const place = await placeBySimc(simc);
  if (!place) { errors[`${prefix}Miejscowosc`] = "registry"; return { link: { simc: null, ulic: null, manual: false }, names, errors }; }
  const out: AddrNames = { ...names, Wojewodztwo: place.voivodeship, Powiat: place.powiat, Gmina: place.gmina, Miejscowosc: place.name };
  const ulicRaw = body[`${prefix}Ulic`];
  const ulic = typeof ulicRaw === "string" ? ulicRaw.trim() : "";
  const [street] = await db.select({ name: refAddrStreetsTable.name, codes: refAddrStreetsTable.codes }).from(refAddrStreetsTable)
    .where(and(eq(refAddrStreetsTable.simc, simc), eq(refAddrStreetsTable.ulic, ulic)));
  if (!street) { errors[`${prefix}Ulica`] = "registry"; return { link: { simc, ulic: null, manual: false }, names: out, errors }; }
  // місцевість без вулиць: «вулиця» в документах = назва місцевості (як пишуть у польських адресах «Kolonia 12»)
  out.Ulica = ulic ? street.name : place.name;
  if (names.KodPocztowy && street.codes.length && !street.codes.includes(names.KodPocztowy)) errors[`${prefix}KodPocztowy`] = "registry";
  return { link: { simc, ulic, manual: false }, names: out, errors };
}
