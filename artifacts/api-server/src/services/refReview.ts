// «До розбору» довідників (#86, 21.12.2026). Старі анкети й документи писали вуз і адресу вільним текстом;
// тепер вони привʼязуються до довідників (RAD-on — services/radon.ts, адреси PRG — services/addressRegistry.ts).
// Точні збіги привʼязуються самі (після кожного синку довідника), решта групується за написанням — людина
// вибирає запис довідника раз («Це він»), і привʼязуються всі рядки з таким самим написанням. Текст у анкеті
// й документах НЕ міняється (документи вже підписані з ним) — пишеться лише привʼязка (uuid / simc+ulic).
// «Лишити як є»: адреса → «вручну» (закордон, нове будівництво), вуз → запис у журналі, написання з розбору зникає.
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, refReviewLogTable, refAddrPlacesTable, refAddrStreetsTable, workerQuestionnairesTable, workerDocumentsTable, documentTypesTable, workersTable, adminsTable } from "@workspace/db";
import { normSchool, exactSchoolMatch, searchSchools, schoolByUuid, type SchoolRef } from "./radon";
import { normAddr, searchPlaces, placeBySimc, type PlaceHit } from "./addressRegistry";
import { logger } from "../lib/logger";

type Prefix = "reg" | "zam";
const PREFIXES: Prefix[] = ["reg", "zam"];
const SCHOOL_DOC_CODES = ["student_cert", "diploma"];

// «ul. Lipowa» / «ulica Lipowa» → «lipowa» (у реєстрі PRG назви без «ul.»)
const normStreet = (s: string | null | undefined): string => normAddr(s ?? "").replace(/^(ul|ulica)\s+/, "");
const normCode = (s: string | null | undefined): string => {
  const d = String(s ?? "").replace(/\s/g, "");
  return /^\d{5}$/.test(d) ? `${d.slice(0, 2)}-${d.slice(2)}` : d;
};
// написання без латинських літер (кирилиця, «-») нормалізується в порожнечу — тоді ключ — сам текст, інакше
// різні «Київ» і «Львів» злились би в одну групу, а порожній ключ не можна було б розібрати
const keyPart = (norm: string, raw: string | null | undefined): string => norm || (raw ?? "").trim().toLocaleLowerCase("uk-UA").replace(/\s+/g, " ");
export const addressKey = (msc: string | null | undefined, ulica: string | null | undefined, kod: string | null | undefined): string =>
  `${keyPart(normAddr(msc ?? ""), msc)}|${keyPart(normStreet(ulica), ulica)}|${normCode(kod)}`;
export const schoolKey = (name: string): string => keyPart(normSchool(name), name);

// ── рядки без привʼязки ─────────────────────────────────────────────────────────────────────────────────
interface AddrRow { id: number; workerId: number; prefix: Prefix; msc: string; ulica: string; kod: string; nr: string; woj: string }
async function unlinkedAddresses(): Promise<AddrRow[]> {
  const q = workerQuestionnairesTable;
  const rows = await db.select({
    id: q.id, workerId: q.workerId,
    regMsc: q.regMiejscowosc, regUl: q.regUlica, regKod: q.regKodPocztowy, regNr: q.regNumerDomu, regWoj: q.regWojewodztwo, regSimc: q.regSimc, regManual: q.regManual,
    zamMsc: q.zamMiejscowosc, zamUl: q.zamUlica, zamKod: q.zamKodPocztowy, zamNr: q.zamNumerDomu, zamWoj: q.zamWojewodztwo, zamSimc: q.zamSimc, zamManual: q.zamManual,
  }).from(q).where(sql`(${q.regSimc} is null and not ${q.regManual} and coalesce(${q.regMiejscowosc}, '') <> '')
    or (${q.zamSimc} is null and not ${q.zamManual} and coalesce(${q.zamMiejscowosc}, '') <> '')`);
  const out: AddrRow[] = [];
  for (const r of rows) for (const p of PREFIXES) {
    const g = <K extends string>(k: K) => (r as Record<string, unknown>)[`${p}${k}`];
    if (g("Simc") || g("Manual") || !String(g("Msc") ?? "").trim()) continue;
    out.push({ id: r.id, workerId: r.workerId, prefix: p, msc: String(g("Msc")), ulica: String(g("Ul") ?? ""), kod: String(g("Kod") ?? ""), nr: String(g("Nr") ?? ""), woj: String(g("Woj") ?? "") });
  }
  return out;
}

interface SchoolRow { source: "questionnaire" | "document"; id: number; workerId: number; name: string }
async function unlinkedSchools(): Promise<SchoolRow[]> {
  const q = workerQuestionnairesTable, d = workerDocumentsTable;
  const qs = await db.select({ id: q.id, workerId: q.workerId, name: q.schoolName }).from(q)
    .where(and(isNull(q.schoolUuid), sql`coalesce(trim(${q.schoolName}), '') <> ''`));
  const types = await db.select({ id: documentTypesTable.id }).from(documentTypesTable).where(inArray(documentTypesTable.code, SCHOOL_DOC_CODES));
  const docs = types.length ? await db.select({ id: d.id, workerId: d.workerId, name: d.issuer }).from(d)
    .where(and(inArray(d.docTypeId, types.map(t => t.id)), sql`coalesce(trim(${d.issuer}), '') <> ''`, sql`not (coalesce(${d.attrs}, '{}'::jsonb) ? 'schoolUuid')`)) : [];
  return [
    ...qs.map(r => ({ source: "questionnaire" as const, id: r.id, workerId: r.workerId, name: r.name! })),
    ...docs.map(r => ({ source: "document" as const, id: r.id, workerId: r.workerId, name: r.name! })),
  ];
}
async function dismissedSchools(): Promise<Set<string>> {
  // остання дія над написанням — «лишити як є»
  const rows = await db.execute(sql`select distinct on (spelling) spelling, target from ref_review_log where kind = 'school' and admin_id is not null order by spelling, id desc`);
  return new Set((rows.rows as { spelling: string; target: string | null }[]).filter(r => r.target == null).map(r => r.spelling));
}

// ── привʼязка ───────────────────────────────────────────────────────────────────────────────────────────
// Рядок оновлюється, лише якщо його текст той самий, що прочитали: правка між читанням і записом (інша
// назва, вже привʼязано) — рядок лишається як є, а не отримує привʼязку до чужого написання
async function linkSchoolRows(rows: SchoolRow[], uuid: string): Promise<number> {
  let n = 0;
  for (const r of rows) {
    const done = r.source === "questionnaire"
      ? await db.update(workerQuestionnairesTable).set({ schoolUuid: uuid })
        .where(and(eq(workerQuestionnairesTable.id, r.id), isNull(workerQuestionnairesTable.schoolUuid), eq(workerQuestionnairesTable.schoolName, r.name))).returning({ id: workerQuestionnairesTable.id })
      : await db.update(workerDocumentsTable).set({ attrs: sql`coalesce(${workerDocumentsTable.attrs}, '{}'::jsonb) || ${JSON.stringify({ schoolUuid: uuid })}::jsonb` })
        .where(and(eq(workerDocumentsTable.id, r.id), eq(workerDocumentsTable.issuer, r.name), sql`not (coalesce(${workerDocumentsTable.attrs}, '{}'::jsonb) ? 'schoolUuid')`)).returning({ id: workerDocumentsTable.id });
    n += done.length;
  }
  return n;
}
async function linkAddressRows(rows: AddrRow[], link: { simc: string; ulic: string } | "manual"): Promise<number> {
  const q = workerQuestionnairesTable;
  let n = 0;
  for (const r of rows) {
    const p = r.prefix;
    const set = link === "manual"
      ? (p === "reg" ? { regManual: true } : { zamManual: true })
      : (p === "reg" ? { regSimc: link.simc, regUlic: link.ulic } : { zamSimc: link.simc, zamUlic: link.ulic });
    const same = p === "reg"
      ? and(isNull(q.regSimc), eq(q.regManual, false), eq(q.regMiejscowosc, r.msc), sql`coalesce(${q.regUlica}, '') = ${r.ulica}`, sql`coalesce(${q.regKodPocztowy}, '') = ${r.kod}`)
      : and(isNull(q.zamSimc), eq(q.zamManual, false), eq(q.zamMiejscowosc, r.msc), sql`coalesce(${q.zamUlica}, '') = ${r.ulica}`, sql`coalesce(${q.zamKodPocztowy}, '') = ${r.kod}`);
    n += (await db.update(q).set(set).where(and(eq(q.id, r.id), same)).returning({ id: q.id })).length;
  }
  return n;
}

// Точний збіг адреси: місцевість з такою назвою, вулиця з такою назвою (або місцевість без вулиць), і саме цей індекс
async function exactAddressMatch(r: { msc: string; ulica: string; kod: string }): Promise<{ simc: string; ulic: string } | null> {
  const msc = normAddr(r.msc), st = normStreet(r.ulica), kod = normCode(r.kod);
  if (msc.length < 2 || !/^\d{2}-\d{3}$/.test(kod)) return null;
  const rows = await db.select({ simc: refAddrStreetsTable.simc, ulic: refAddrStreetsTable.ulic })
    .from(refAddrStreetsTable).innerJoin(refAddrPlacesTable, eq(refAddrPlacesTable.simc, refAddrStreetsTable.simc))
    .where(and(eq(refAddrPlacesTable.search, msc), sql`${kod} = any(${refAddrStreetsTable.codes})`,
      st && st !== msc ? eq(refAddrStreetsTable.search, st) : eq(refAddrStreetsTable.ulic, "")))
    .limit(2);
  return rows.length === 1 ? rows[0]! : null;
}

/** Автопривʼязка точних збігів (після синку довідника; повторний запуск безпечний) */
export async function autoLinkSchools(): Promise<number> {
  const groups = new Map<string, SchoolRow[]>();
  for (const r of await unlinkedSchools()) { const k = schoolKey(r.name); groups.set(k, [...(groups.get(k) ?? []), r]); }
  let n = 0;
  for (const rows of groups.values()) {
    const uuid = await exactSchoolMatch(rows[0]!.name);
    if (uuid) n += await linkSchoolRows(rows, uuid);
  }
  if (n) await db.insert(refReviewLogTable).values({ kind: "school", spelling: "*", sample: "auto", rows: n });
  return n;
}
export async function autoLinkAddresses(): Promise<number> {
  const groups = new Map<string, AddrRow[]>();
  for (const r of await unlinkedAddresses()) { const k = addressKey(r.msc, r.ulica, r.kod); groups.set(k, [...(groups.get(k) ?? []), r]); }
  let n = 0;
  for (const rows of groups.values()) {
    const m = await exactAddressMatch(rows[0]!);
    if (m) n += await linkAddressRows(rows, m);
  }
  if (n) await db.insert(refReviewLogTable).values({ kind: "address", spelling: "*", sample: "auto", rows: n });
  return n;
}
/** Обидві автопривʼязки — збій не валить крон */
export async function autoLinkAll(): Promise<{ schools: number; addresses: number }> {
  const schools = await autoLinkSchools().catch(err => { logger.warn({ err }, "autoLinkSchools"); return 0; });
  const addresses = await autoLinkAddresses().catch(err => { logger.warn({ err }, "autoLinkAddresses"); return 0; });
  return { schools, addresses };
}

// ── список «до розбору» ─────────────────────────────────────────────────────────────────────────────────
export interface ReviewGroup<S> { key: string; sample: string; rows: number; workers: { id: number; name: string }[]; suggestions: S[] }
async function workerNames(ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: workersTable.id, name: workersTable.fullName }).from(workersTable).where(inArray(workersTable.id, ids));
  return new Map(rows.map(r => [r.id, r.name]));
}
function grouped<R extends { workerId: number }>(rows: R[], keyOf: (r: R) => string): Map<string, R[]> {
  const m = new Map<string, R[]>();
  for (const r of rows) { const k = keyOf(r); m.set(k, [...(m.get(k) ?? []), r]); }
  return m;
}

export async function reviewCounts(): Promise<{ schools: number; addresses: number }> {
  const dismissed = await dismissedSchools();
  const schools = (await unlinkedSchools()).filter(r => !dismissed.has(schoolKey(r.name))).length;
  return { schools, addresses: (await unlinkedAddresses()).length };
}

export async function reviewSchools(limit = 100): Promise<ReviewGroup<SchoolRef>[]> {
  const dismissed = await dismissedSchools();
  const groups = [...grouped((await unlinkedSchools()).filter(r => !dismissed.has(schoolKey(r.name))), r => schoolKey(r.name))]
    .sort((a, b) => b[1].length - a[1].length).slice(0, limit);
  const names = await workerNames([...new Set(groups.flatMap(([, rs]) => [...new Set(rs.map(r => r.workerId))].slice(0, 5)))]);
  return Promise.all(groups.map(async ([key, rs]) => ({
    key, sample: rs[0]!.name, rows: rs.length,
    workers: [...new Set(rs.map(r => r.workerId))].slice(0, 5).map(id => ({ id, name: names.get(id) ?? `#${id}` })),
    suggestions: await searchSchools(rs[0]!.name, 3),
  })));
}

export async function reviewAddresses(limit = 100): Promise<ReviewGroup<PlaceHit>[]> {
  const groups = [...grouped(await unlinkedAddresses(), r => addressKey(r.msc, r.ulica, r.kod))].sort((a, b) => b[1].length - a[1].length).slice(0, limit);
  const names = await workerNames([...new Set(groups.flatMap(([, rs]) => [...new Set(rs.map(r => r.workerId))].slice(0, 5)))]);
  return Promise.all(groups.map(async ([key, rs]) => {
    const r = rs[0]!;
    return {
      key, sample: [[r.ulica, r.nr].filter(Boolean).join(" "), [r.kod, r.msc].filter(Boolean).join(" "), r.woj].filter(Boolean).join(", "), rows: rs.length,
      workers: [...new Set(rs.map(x => x.workerId))].slice(0, 5).map(id => ({ id, name: names.get(id) ?? `#${id}` })),
      suggestions: await searchPlaces(/^\d{2}-?\d{3}$/.test(r.kod.trim()) ? r.kod.trim() : r.msc, 3),
    };
  }));
}

// ── «Це він» / «Лишити як є» ────────────────────────────────────────────────────────────────────────────
export async function bindSchool(key: string, uuid: string | null, adminId: number): Promise<{ rows: number } | { error: string }> {
  const rows = (await unlinkedSchools()).filter(r => schoolKey(r.name) === key);
  if (!rows.length) return { error: "Такого написання вже нема в розборі" };
  let label: string | null = null;
  if (uuid) {
    const s = await schoolByUuid(uuid);
    if (!s) return { error: "Вузу нема в довіднику RAD-on" };
    label = s.name;
  }
  const n = uuid ? await linkSchoolRows(rows, uuid) : rows.length;
  await db.insert(refReviewLogTable).values({ kind: "school", spelling: key, sample: rows[0]!.name, target: uuid, targetLabel: label, rows: n, adminId });
  return { rows: n };
}

export async function bindAddress(key: string, link: { simc: string; ulic: string } | null, adminId: number): Promise<{ rows: number } | { error: string }> {
  const rows = (await unlinkedAddresses()).filter(r => addressKey(r.msc, r.ulica, r.kod) === key);
  if (!rows.length) return { error: "Такого написання вже нема в розборі" };
  let label: string | null = null;
  if (link) {
    const place = await placeBySimc(link.simc);
    const [st] = place ? await db.select({ name: refAddrStreetsTable.name }).from(refAddrStreetsTable)
      .where(and(eq(refAddrStreetsTable.simc, link.simc), eq(refAddrStreetsTable.ulic, link.ulic))) : [];
    if (!place || !st) return { error: "Такої адреси нема в довіднику адрес" };
    label = [link.ulic ? st.name : null, place.name, place.gmina && `gm. ${place.gmina}`].filter(Boolean).join(", ");
  }
  const r0 = rows[0]!;
  const n = await linkAddressRows(rows, link ?? "manual");
  await db.insert(refReviewLogTable).values({ kind: "address", spelling: key, sample: [r0.ulica, r0.kod, r0.msc].filter(Boolean).join(", "), target: link ? `${link.simc}|${link.ulic}` : null, targetLabel: label, rows: n, adminId });
  return { rows: n };
}

export async function reviewLog(limit = 50) {
  return db.select({
    id: refReviewLogTable.id, kind: refReviewLogTable.kind, sample: refReviewLogTable.sample, target: refReviewLogTable.target,
    targetLabel: refReviewLogTable.targetLabel, rows: refReviewLogTable.rows, adminName: adminsTable.name,
    createdAt: sql<string>`${refReviewLogTable.createdAt}::text`,
  }).from(refReviewLogTable).leftJoin(adminsTable, eq(adminsTable.id, refReviewLogTable.adminId)).orderBy(desc(refReviewLogTable.id)).limit(limit);
}
