// Довідник навчальних закладів з RAD-on (#86, 21.12.2026). Публічне API без ключа:
// https://radon.nauka.gov.pl/opendata/polon/institutions — 841 установа (вузи + наукові інститути + федерації),
// беремо лише вузи (iKindName «Uczelnia …»). Правило Антона (зголошення #86): заклад рахується, якщо він
// є в RAD-on зі статусом «Działająca». Довідник лише підказує й ставить задачу — движок легальності не чіпаємо
// (право на працю студента і далі дає attrs.studyMode).
import { db, refSchoolsTable } from "@workspace/db";
import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import { logger } from "../lib/logger";

const RADON_URL = "https://radon.nauka.gov.pl/opendata/polon/institutions";
const PAGE = 100;
export const SCHOOL_ACTIVE_STATUS = "Działająca";
// Захист від поламаної відповіді: якщо прийшло помітно менше вузів, ніж уже є, нікого не позначаємо «зниклим»
const MIN_SANE_SHARE = 0.8;

export interface RadonInstitution {
  institutionUuid?: string; name?: string; names?: { name?: string; dateFrom?: string }[];
  iKindName?: string | null; status?: string | null; city?: string | null; voivodeship?: string | null;
}

// нижній регістр, без діакритики й пунктуації, одиничні пробіли — «Uniwersytet Łódzki» = «uniwersytet lodzki»
export function normSchool(s: string): string {
  return s.toLocaleLowerCase("pl-PL").replace(/ł/g, "l").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

export function isUniversity(i: RadonInstitution): boolean {
  return /^uczelnia/i.test(i.iKindName ?? "");
}

export function schoolRow(i: RadonInstitution) {
  const names = (i.names ?? []).filter(n => n?.name).map(n => ({ name: n.name!.trim(), dateFrom: n.dateFrom ?? null }));
  const all = [i.name ?? "", ...names.map(n => n.name)].filter(Boolean);
  return {
    uuid: i.institutionUuid!, name: (i.name ?? "").trim(), names, kind: i.iKindName ?? null, status: i.status ?? null,
    city: i.city ?? null, voivodeship: i.voivodeship ?? null,
    search: [...new Set(all.map(normSchool))].join(" | "),
  };
}

async function fetchAll(fetcher: typeof fetch): Promise<RadonInstitution[]> {
  const out: RadonInstitution[] = [];
  let token: string | null = null;
  for (let page = 0; page < 50; page++) { // 841 установ = 9 сторінок; 50 — стеля від зациклення
    const url = `${RADON_URL}?resultNumbers=${PAGE}${token ? `&token=${encodeURIComponent(token)}` : ""}`;
    const res = await fetcher(url, { signal: AbortSignal.timeout(60_000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`RAD-on HTTP ${res.status}`);
    const body = await res.json() as { results?: RadonInstitution[]; pagination?: { token?: string | null } };
    const rows = Array.isArray(body.results) ? body.results : [];
    out.push(...rows);
    token = body.pagination?.token ?? null;
    if (rows.length < PAGE || !token) break;
  }
  return out;
}

export interface RadonSyncStats { fetched: number; universities: number; upserted: number; missing: number; skippedMissing?: boolean }

// Нічний синк (scheduler, 04:00). Зниклий з RAD-on вуз не видаляємо — missing_since (на нього можуть посилатись
// документи й анкети); повернувся — позначку знімаємо.
// нічний крон, стартовий синк і ручна кнопка — у тому самому процесі: другий виклик чекає на перший
let inflight: Promise<RadonSyncStats> | null = null;
export function syncRadonSchools(fetcher: typeof fetch = fetch): Promise<RadonSyncStats> {
  if (!inflight) inflight = runRadonSync(fetcher).finally(() => { inflight = null; });
  return inflight;
}
async function runRadonSync(fetcher: typeof fetch): Promise<RadonSyncStats> {
  const all = await fetchAll(fetcher);
  const unis = all.filter(i => isUniversity(i) && i.institutionUuid && i.name);
  // той самий вуз на двох сторінках (курсор зсунувся під час оновлення реєстру) — один рядок: інакше одна пачка
  // upsert зачепила б рядок двічі, і Postgres відкинув би весь синк
  const rows = [...new Map(unis.map(schoolRow).map(r => [r.uuid, r])).values()];
  const now = new Date();
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map(r => ({ ...r, missingSince: null, refreshedAt: now }));
    await db.insert(refSchoolsTable).values(chunk).onConflictDoUpdate({
      target: refSchoolsTable.uuid,
      set: {
        name: sql`excluded.name`, names: sql`excluded.names`, kind: sql`excluded.kind`, status: sql`excluded.status`,
        city: sql`excluded.city`, voivodeship: sql`excluded.voivodeship`, search: sql`excluded.search`,
        missingSince: sql`null`, refreshedAt: sql`excluded.refreshed_at`,
      },
    });
  }
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(refSchoolsTable);
  let missing = 0;
  const skippedMissing = rows.length < n * MIN_SANE_SHARE;
  if (!skippedMissing && rows.length) {
    const gone = await db.update(refSchoolsTable).set({ missingSince: sql`current_date` })
      .where(and(notInArray(refSchoolsTable.uuid, rows.map(r => r.uuid)), isNull(refSchoolsTable.missingSince))).returning({ uuid: refSchoolsTable.uuid });
    missing = gone.length;
  } else if (skippedMissing) {
    logger.warn({ got: rows.length, have: n }, "radon: відповідь підозріло мала — «зниклих» не позначаємо");
  }
  const { setRegistryState } = await import("./addressRegistry");
  await setRegistryState("radon", { rows: rows.length, ok: true });
  return { fetched: all.length, universities: unis.length, upserted: rows.length, missing, ...(skippedMissing ? { skippedMissing } : {}) };
}

export type SchoolRef = { uuid: string; name: string; status: string | null; city: string | null; kind: string | null; missingSince: string | null; formerName?: string | null; ok: boolean };

export function schoolOk(s: { status: string | null; missingSince: string | null }): boolean {
  return s.status === SCHOOL_ACTIVE_STATUS && !s.missingSince;
}

const cols = { uuid: refSchoolsTable.uuid, name: refSchoolsTable.name, names: refSchoolsTable.names, status: refSchoolsTable.status, city: refSchoolsTable.city, kind: refSchoolsTable.kind, missingSince: refSchoolsTable.missingSince };
type Row = { uuid: string; name: string; names: unknown; status: string | null; city: string | null; kind: string | null; missingSince: string | null };

function toRef(r: Row, q?: string[]): SchoolRef {
  // знайшли за попередньою назвою — показуємо її, щоб людина впізнала заклад з довідки
  let formerName: string | null = null;
  if (q?.length && !q.every(t => normSchool(r.name).includes(t))) {
    const hit = ((r.names as { name: string }[]) ?? []).find(n => q.every(t => normSchool(n.name).includes(t)));
    if (hit && hit.name !== r.name) formerName = hit.name;
  }
  return { uuid: r.uuid, name: r.name, status: r.status, city: r.city, kind: r.kind, missingSince: r.missingSince, formerName, ok: schoolOk(r) };
}

// Пошук для поля вводу: кожне слово запиту має бути в одній із назв (теперішній чи попередній), без діакритики.
// Чинні вузи — першими.
export async function searchSchools(q: string, limit = 20): Promise<SchoolRef[]> {
  const terms = normSchool(q).split(" ").filter(t => t.length >= 2).slice(0, 6);
  if (!terms.length) return [];
  const rows = await db.select(cols).from(refSchoolsTable)
    .where(and(...terms.map(t => sql`${refSchoolsTable.search} like ${"%" + t + "%"}`)))
    .orderBy(sql`(${refSchoolsTable.status} = ${SCHOOL_ACTIVE_STATUS} and ${refSchoolsTable.missingSince} is null) desc`, refSchoolsTable.name)
    .limit(Math.min(Math.max(limit, 1), 50));
  return rows.map(r => toRef(r, terms));
}

export async function schoolByUuid(uuid: string): Promise<SchoolRef | null> {
  if (!uuid || uuid.length > 64) return null;
  const [r] = await db.select(cols).from(refSchoolsTable).where(eq(refSchoolsTable.uuid, uuid));
  return r ? toRef(r) : null;
}

// Точний збіг вільного тексту з однією з назв (для перенесення старих записів): один вуз — його uuid, інакше null
export async function exactSchoolMatch(text: string): Promise<string | null> {
  const n = normSchool(text);
  if (n.length < 4) return null;
  const rows = await db.select({ uuid: refSchoolsTable.uuid }).from(refSchoolsTable)
    .where(sql`${n} = any(string_to_array(${refSchoolsTable.search}, ' | '))`).limit(2);
  return rows.length === 1 ? rows[0]!.uuid : null;
}

export async function schoolsSummary(): Promise<{ total: number; active: number; missing: number; refreshedAt: string | null }> {
  const [r] = await db.select({
    total: sql<number>`count(*)::int`,
    active: sql<number>`count(*) filter (where ${refSchoolsTable.status} = ${SCHOOL_ACTIVE_STATUS} and ${refSchoolsTable.missingSince} is null)::int`,
    missing: sql<number>`count(*) filter (where ${refSchoolsTable.missingSince} is not null)::int`,
    refreshedAt: sql<string | null>`max(${refSchoolsTable.refreshedAt})::text`,
  }).from(refSchoolsTable);
  return r ?? { total: 0, active: 0, missing: 0, refreshedAt: null };
}

// Увесь довідник компактно — для поля вводу (веб-панель і анкета працівника): [uuid, назва, місто, статус, чинний 0/1, попередні назви]
export type SchoolCompact = [string, string, string | null, string | null, 0 | 1, string[]];
export async function schoolsCompact(): Promise<{ refreshedAt: string | null; schools: SchoolCompact[] }> {
  const rows = await db.select({ ...cols, refreshedAt: refSchoolsTable.refreshedAt }).from(refSchoolsTable).orderBy(refSchoolsTable.name);
  let refreshedAt: string | null = null;
  const schools = rows.map(r => {
    const at = r.refreshedAt ? String(r.refreshedAt instanceof Date ? r.refreshedAt.toISOString() : r.refreshedAt) : null;
    if (at && (!refreshedAt || at > refreshedAt)) refreshedAt = at;
    const former = [...new Set(((r.names as { name: string }[]) ?? []).map(n => n.name).filter(n => n && n !== r.name))];
    return [r.uuid, r.name, r.city, r.status, schoolOk(r) ? 1 : 0, former] as SchoolCompact;
  });
  return { refreshedAt, schools };
}

// Привʼязка анкети до вузу (worker_questionnaires.school_uuid): явний schoolUuid — лише з довідника (назва
// підставляється його, якщо не прийшла своя); змінили назву без uuid — привʼязку знімаємо (текст уже не з реєстру).
export async function questionnaireSchoolPatch(body: { schoolUuid?: unknown; schoolName?: unknown }, before: { schoolName?: string | null } | undefined, nextName: string | null | undefined):
  Promise<{ schoolUuid?: string | null; schoolName?: string } | { error: string }> {
  if (body.schoolUuid !== undefined) {
    if (!body.schoolUuid) return { schoolUuid: null };
    const sc = await schoolByUuid(String(body.schoolUuid));
    if (!sc) return { error: "invalid" };
    return { schoolUuid: sc.uuid, ...(nextName ? {} : { schoolName: sc.name }) };
  }
  if (nextName !== undefined && (nextName ?? null) !== (before?.schoolName ?? null)) return { schoolUuid: null };
  return {};
}
