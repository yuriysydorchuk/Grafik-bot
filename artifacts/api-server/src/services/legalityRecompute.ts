// Обгортка движка легальності над БД: зібрати вхід (працівник, документи з типами,
// чинні правила, employerSince з журналу), порахувати computeLegality(), покласти
// результат у кеш worker_legality. Тригери: події документів/профілю (фаза 2),
// нічний крон (фаза 3). Сюди ж — єдина точка масового перерахунку.
//
// Пише ЛИШЕ worker_legality. workers.* не чіпає (інваріант payroll).
import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import {
  db, workersTable, workerDocumentsTable, documentTypesTable, legalRulesTable, workerLegalityTable, workerChangesTable, workerQuestionnairesTable, uaNotificationSkipsTable,
  contractsTable, contractFilesTable, documentTemplatesTable, workerFactoriesTable, factoriesTable, companiesTable, scheduleEntriesTable, scheduleWeeksTable,
} from "@workspace/db";
import {
  computeLegality, type LegalityInput, type LegalityResult, type LegalityDocument, type LegalRuleInput, type LegalityWorker,
  type LegalityContract, type LegalityEmployer,
 readLeadDays, type LeadDays } from "./legality";
import { mrzNationalityToCatalog } from "./docai";
import { resolveEffectiveLegal, type EffectiveLegal } from "./effectiveStatus";
import { articleGrantsWork, stayArticleOf } from "./stayArticles";
import { logger } from "../lib/logger";
import { loadNotifyHours, totalNotifyHours } from "./notifyHours";

export const warsawToday = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const dateStr = (v: unknown): string | null => (v == null ? null : typeof v === "string" ? v.slice(0, 10) : v instanceof Date ? v.toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }) : String(v).slice(0, 10));
const sha1 = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex");

export async function loadLegalRules(): Promise<LegalRuleInput[]> {
  const rows = await db.select().from(legalRulesTable).where(eq(legalRulesTable.isActive, true));
  return rows.map(r => ({
    code: r.code, kind: r.kind, axis: (r.axis as LegalRuleInput["axis"]) ?? null, conditions: r.conditions ?? {},
    effectiveFrom: dateStr(r.effectiveFrom), effectiveTo: dateStr(r.effectiveTo), isActive: r.isActive, verifiedAt: r.verifiedAt,
  }));
}

// Жовта/червона зона строків з активного правила defaults.lead_days (кеш не потрібен — один select).
export async function loadLeadDays(): Promise<LeadDays> { return readLeadDays(await loadLegalRules()); }

// Документи decyzji про побут, де право на працю й привʼязка до роботодавця — зі статті (attrs.article)
// або анотації «dostęp do rynku pracy»: сама карта (TRC) і скан decyzji (окремий тип з 15.10.2026)
const STAY_DECISION_CODES = new Set(["trc", "decyzja_pobyt"]);

export async function loadWorkerDocuments(workerId: number): Promise<LegalityDocument[]> {
  const rows = await db.select({ d: workerDocumentsTable, t: documentTypesTable })
    .from(workerDocumentsTable)
    .leftJoin(documentTypesTable, eq(workerDocumentsTable.docTypeId, documentTypesTable.id))
    .where(eq(workerDocumentsTable.workerId, workerId));
  return rows.map(({ d, t }) => ({
    id: d.id, typeCode: t?.code ?? null, category: t?.category ?? "other",
    status: (d.status as LegalityDocument["status"]) ?? "present",
    hasExpiry: t?.hasExpiry ?? false, grantsStay: t?.grantsStay ?? false,
    // Атрибути документа перекривають прапорець типу: TRC «z dostępem do rynku pracy» дає й працю;
    // zaświadczenie студента дає право на працю ЛИШЕ для стаціонару університету (attrs.studyMode='stationary') —
    // заочне/школа/policealna дають тільки студентську ставку (payroll), не work-basis (рішення власника 03.09.2026)
    // TRC і скан decyzji: право на працю — з анотації «dostęp do rynku pracy» АБО зі статті decyzji (attrs.article,
    // довідник services/stayArticles.ts: 114/126/127/139a/144/158/159/186… дають працю без zezwolenia)
    grantsWork: t?.code === "student_cert"
      ? (d.attrs as Record<string, unknown> | null)?.studyMode === "stationary"
      : (t?.grantsWork ?? false) || (STAY_DECISION_CODES.has(t?.code ?? "") && ((d.attrs as Record<string, unknown> | null)?.laborMarketAccess === true || articleGrantsWork((d.attrs as Record<string, unknown> | null)?.article) === true)),
    // TRC за статтею з привʼязкою до роботодавця (114/126/127/139a) — праця лише у фірми з decyzji:
    // документ має нести employer_company_id, інакше движок дасть «роботодавець невідомий»
    requiresEmployerMatch: (t?.requiresEmployerMatch ?? false) || (STAY_DECISION_CODES.has(t?.code ?? "") && !!stayArticleOf((d.attrs as Record<string, unknown> | null)?.article)?.employerBound),
    // диплом: data ukończenia studiów (issued_at) = початок чинності — нормалізуємо ТУТ, щоб і
    // движок, і effectiveSinceOf (дата зміни статусу для сводної) бачили ту саму дату (ревʼю codex 02.10.2026)
    validFrom: dateStr(d.validFrom) ?? (t?.code === "diploma" ? dateStr(d.issuedAt) : null), issuedAt: dateStr(d.issuedAt),
    expiresAt: dateStr(d.expiresAt), renewalLeadDays: t?.renewalLeadDays ?? null,
    appliesToNationalities: t?.appliesToNationalities ?? null,
    employerCompanyId: d.employerCompanyId, caseStatus: d.caseStatus, submittedAt: dateStr(d.submittedAt),
    verifiedAt: d.verifiedAt ? d.verifiedAt.toISOString() : null, replacesDocumentId: d.replacesDocumentId,
    hasFile: !!(d.filePath || d.fileUrl), // локальний скан або зовнішній лінк (Drive), як у taskResolve
  }));
}

// Дата останнього повернення на роботу (restoreWorker → журнал `restored`), null — не повертався.
export async function rehiredAtOf(workerId: number): Promise<string | null> {
  const [r] = await db.select({ effectiveDate: workerChangesTable.effectiveDate })
    .from(workerChangesTable)
    .where(and(eq(workerChangesTable.workerId, workerId), eq(workerChangesTable.field, "restored")))
    .orderBy(desc(workerChangesTable.effectiveDate), desc(workerChangesTable.id)).limit(1);
  return dateStr(r?.effectiveDate);
}

// employerSince = max(перший робочий день ?? employment_start_date, дата останнього переходу
// фірми в журналі, дата останнього повернення на роботу). Перший робочий день (first_work_date,
// з першої явки) — точка відліку обовʼязків роботодавця (powiadomienie UA ≤ 7 днів від podjęcia
// pracy). Повернений після звільнення — новий найм: строк не раніше дати повернення, навіть
// поки first_work_date ще не перерахована (08.10.2026).
export async function employerSinceOf(worker: { id: number; employmentStartDate: string | null; firstWorkDate?: string | null }): Promise<string | null> {
  const [last] = await db.select({ effectiveDate: workerChangesTable.effectiveDate })
    .from(workerChangesTable)
    .where(and(eq(workerChangesTable.workerId, worker.id), eq(workerChangesTable.field, "companyId")))
    .orderBy(desc(workerChangesTable.effectiveDate), desc(workerChangesTable.id)).limit(1);
  const a = dateStr(worker.firstWorkDate) ?? dateStr(worker.employmentStartDate), b = dateStr(last?.effectiveDate), c = await rehiredAtOf(worker.id);
  const all = [a, b, c].filter((x): x is string => !!x);
  return all.length ? all.sort().at(-1)! : null;
}

// Умови працівника для осі «умова»: hasUmowa — у пакеті є файл із шаблону виду umowa
// (сталий пакет ZUS/PPK/BHP без umowy умовою не є — важливо для офісного пакета без фабрики).
export async function loadWorkerContracts(workerId: number): Promise<LegalityContract[]> {
  const rows = await db.select({ id: contractsTable.id, factoryId: contractsTable.factoryId, companyId: contractsTable.companyId, status: contractsTable.status, dateFrom: contractsTable.dateFrom, dateTo: contractsTable.dateTo, data: contractsTable.data })
    .from(contractsTable).where(eq(contractsTable.workerId, workerId));
  if (!rows.length) return [];
  const umowa = await db.select({ contractId: contractFilesTable.contractId })
    .from(contractFilesTable).innerJoin(documentTemplatesTable, eq(contractFilesTable.templateId, documentTemplatesTable.id))
    .where(and(inArray(contractFilesTable.contractId, rows.map(r => r.id)), inArray(documentTemplatesTable.kind, ["umowa", "sprzatanie_umowa"])));
  const withUmowa = new Set(umowa.map(u => u.contractId));
  // імпортований скан підписаної умови (POST /workers/:id/contracts/import) — умова без шаблону
  for (const r of rows) if ((r.data as Record<string, unknown> | null)?.imported === true) withUmowa.add(r.id);
  return rows.map(r => ({ id: r.id, factoryId: r.factoryId, companyId: r.companyId, status: r.status, dateFrom: dateStr(r.dateFrom), dateTo: dateStr(r.dateTo), hasUmowa: withUmowa.has(r.id) }));
}

// Фірма з умови на фабрику (рішення власника 19.10.2026: «фірми привʼязані до контрактів»): остання не скасована
// умова людини на цю фабрику (або без фабрики) → її company_id. Фолбек там, де фабрика без фірми (multi-firm) і профіль порожній.
const CONTRACT_LIVE = ["signed", "worker_signed", "sent", "viewed", "approved"];
// Лише умови ЦІЄЇ фабрики (або без фабрики), спершу чинні сьогодні; умова на чужу фабрику роботодавцем не стає.
export async function contractCompanyOf(workerId: number, factoryId: number | null, today = warsawToday()): Promise<number | null> {
  const rows = await db.select({ companyId: contractsTable.companyId, factoryId: contractsTable.factoryId, dateFrom: contractsTable.dateFrom, dateTo: contractsTable.dateTo }).from(contractsTable)
    .where(and(eq(contractsTable.workerId, workerId), inArray(contractsTable.status, CONTRACT_LIVE))).orderBy(desc(contractsTable.id));
  const own = rows.filter(r => r.companyId != null && (factoryId == null ? r.factoryId == null : r.factoryId === factoryId || r.factoryId == null));
  const inForce = (r: typeof own[number]) => { const from = dateStr(r.dateFrom), to = dateStr(r.dateTo); return (!from || from <= today) && (!to || to >= today); };
  return (own.find(inForce) ?? own[0])?.companyId ?? null;
}

// Роботодавці (#44, 14.11.2026): профіль (основна фабрика — фірма фабрики; multi-firm — фірма профілю, інакше з умови —
// + активні сьогодні додаткові worker_factories) ∪ фірми ПІДПИСАНИХ умов на фабрики поза профілем (date_to ≥ сьогодні−30)
// ∪ фабрики з явками за останні 90 днів поза профілем. Для кожного — `since`: перша явка на фабриках фірми (затверджений/
// розісланий тиждень або день у файлі фабрики, не раніше повернення після звільнення) → date_from умови → null.
// Профільні — source=profile (беруть участь у всіх осях), решта — лише обовʼязки powiadomienia (legality.ts).
const SHIFT_EMPLOYER_DAYS = 90, CONTRACT_EMPLOYER_GRACE_DAYS = 30;
export async function loadWorkerEmployers(worker: { id: number; factoryId: number | null; companyId?: number | null }, today: string): Promise<LegalityEmployer[]> {
  const out: LegalityEmployer[] = [];
  const companyName = new Map<number, string>();
  for (const c of await db.select({ id: companiesTable.id, name: companiesTable.name }).from(companiesTable)) companyName.set(c.id, c.name);
  const nameOf = (cid: number | null) => (cid != null ? companyName.get(cid) ?? null : null);
  if (worker.factoryId != null) {
    const [f] = await db.select({ id: factoriesTable.id, name: factoriesTable.name, companyId: factoriesTable.companyId }).from(factoriesTable).where(eq(factoriesTable.id, worker.factoryId));
    if (f) {
      const cid = f.companyId ?? worker.companyId ?? await contractCompanyOf(worker.id, f.id);
      out.push({ factoryId: f.id, factoryName: f.name, companyId: cid, companyName: nameOf(cid), primary: true, source: "profile" });
    }
  }
  const rows = await db.select({ factoryId: workerFactoriesTable.factoryId, name: factoriesTable.name, factoryCompanyId: factoriesTable.companyId, companyId: workerFactoriesTable.companyId, validFrom: workerFactoriesTable.validFrom, validTo: workerFactoriesTable.validTo })
    .from(workerFactoriesTable).leftJoin(factoriesTable, eq(workerFactoriesTable.factoryId, factoriesTable.id))
    .where(eq(workerFactoriesTable.workerId, worker.id));
  for (const r of rows) {
    const from = dateStr(r.validFrom), to = dateStr(r.validTo);
    if ((from && from > today) || (to && to < today)) continue;
    if (out.some(e => e.factoryId === r.factoryId)) continue;
    const cid = r.companyId ?? r.factoryCompanyId ?? null;
    out.push({ factoryId: r.factoryId, factoryName: r.name, companyId: cid, companyName: nameOf(cid), primary: false, source: "profile" });
  }
  // явки по фабриках: перша/остання дата (той самий предикат, що й first_work_date: затверджений тиждень або розіслана зміна;
  // present, або розіслана минула scheduled; підлога — повернення після звільнення; + дні >0 у файлі фабрики)
  const att = await attendanceByFactory(worker.id, today);
  const facIds = [...new Set([...att.keys()])].filter(id => !out.some(e => e.factoryId === id));
  const facs = facIds.length ? await db.select({ id: factoriesTable.id, name: factoriesTable.name, companyId: factoriesTable.companyId, multiFirm: factoriesTable.multiFirm }).from(factoriesTable).where(inArray(factoriesTable.id, facIds)) : [];
  const facById = new Map(facs.map(f => [f.id, f]));
  // підписані умови на фабрики поза профілем (не подієві — hasUmowa), чинні або закриті ≤ 30 днів тому
  const allContracts = await loadWorkerContracts(worker.id);
  const contracts = allContracts.filter(c => c.hasUmowa && (c.status === "signed" || c.status === "worker_signed") && c.factoryId != null && c.companyId != null
    && (!c.dateTo || c.dateTo >= addDaysIso(today, -CONTRACT_EMPLOYER_GRACE_DAYS)) && (!c.dateFrom || c.dateFrom <= today));
  const cFacIds = [...new Set(contracts.map(c => c.factoryId!))].filter(id => !out.some(e => e.factoryId === id) && !facById.has(id));
  if (cFacIds.length) for (const f of await db.select({ id: factoriesTable.id, name: factoriesTable.name, companyId: factoriesTable.companyId, multiFirm: factoriesTable.multiFirm }).from(factoriesTable).where(inArray(factoriesTable.id, cFacIds))) facById.set(f.id, f);
  for (const c of contracts) {
    // дедуп по парі фабрика×фірма (ревʼю codex): на multi-firm фабриці умова від другої фірми — окремий роботодавець
    if (out.some(e => e.factoryId === c.factoryId && e.companyId === c.companyId)) continue;
    const f = facById.get(c.factoryId!);
    out.push({ factoryId: c.factoryId!, factoryName: f?.name ?? null, companyId: c.companyId, companyName: nameOf(c.companyId), primary: false, source: "contract" });
  }
  const shiftFloor = addDaysIso(today, -SHIFT_EMPLOYER_DAYS);
  for (const [fid, a] of att) {
    if (out.some(e => e.factoryId === fid) || a.last < shiftFloor) continue;
    const f = facById.get(fid); if (!f) continue;
    const cid = (f.multiFirm ? worker.companyId ?? null : f.companyId) ?? worker.companyId ?? null;
    if (cid == null) continue; // фірму не визначити — обовʼязок не на кого виставити
    out.push({ factoryId: fid, factoryName: f.name, companyId: cid, companyName: nameOf(cid), primary: false, source: "shift" });
  }
  // since по фірмі: перша явка на будь-якій фабриці фірми → найраніша date_from підписаної умови з цією фірмою
  const firstShiftByCompany = new Map<number, string>();
  for (const e of out) { const a = att.get(e.factoryId); if (!a || e.companyId == null) continue; const cur = firstShiftByCompany.get(e.companyId); if (!cur || a.first < cur) firstShiftByCompany.set(e.companyId, a.first); }
  const firstContractByCompany = new Map<number, string>();
  for (const c of allContracts) { if (!c.hasUmowa || !["signed", "worker_signed"].includes(c.status) || c.companyId == null || !c.dateFrom) continue; const cur = firstContractByCompany.get(c.companyId); if (!cur || c.dateFrom < cur) firstContractByCompany.set(c.companyId, c.dateFrom); }
  const rehired = await rehiredAtOf(worker.id);
  for (const e of out) {
    if (e.companyId == null) { e.since = null; continue; }
    let since = firstShiftByCompany.get(e.companyId) ?? firstContractByCompany.get(e.companyId) ?? null;
    if (since && rehired && since < rehired) since = rehired;
    e.since = since;
  }
  return out;
}

const addDaysIso = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

/** Явки працівника по фабриках: перша й остання дата (предикат first_work_date + дні >0 у файлі фабрики, підлога — повернення). */
export async function attendanceByFactory(workerId: number, today: string): Promise<Map<number, { first: string; last: string }>> {
  const dayOff = sql`(case e.day_of_week when 'mon' then 0 when 'tue' then 1 when 'wed' then 2 when 'thu' then 3 when 'fri' then 4 when 'sat' then 5 else 6 end)`;
  const floor = sql`coalesce((select max(c.effective_date) from worker_changes c where c.worker_id = ${workerId} and c.field = 'restored'), date '1900-01-01')`;
  const shifts = await db.execute(sql`
    select e.factory_id as fid, min(k.week_start + ${dayOff})::text as first, max(k.week_start + ${dayOff})::text as last
    from schedule_entries e join schedule_weeks k on k.id = e.week_id
    where e.worker_id = ${workerId} and e.factory_id is not null
      and (k.status = 'approved' or e.sent_at is not null)
      and (e.status = 'present' or (e.status = 'scheduled' and e.sent_at is not null and k.week_start + ${dayOff} < ${today}::date))
      and k.week_start + ${dayOff} >= ${floor} and k.week_start + ${dayOff} <= ${today}::date
    group by e.factory_id`);
  const hours = await db.execute(sql`
    select h.factory_id as fid, min(d.key) as first, max(d.key) as last
    from factory_hours h, jsonb_each(coalesce(h.days, '{}'::jsonb)) d
    where h.worker_id = ${workerId} and d.key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and d.key::date >= ${floor} and d.key::date <= ${today}::date
      and (case when jsonb_typeof(d.value) = 'number' then (d.value)::text::numeric > 0
                when jsonb_typeof(d.value) = 'object' then (select coalesce(sum((v)::text::numeric), 0) from jsonb_each(d.value) x(k, v) where jsonb_typeof(v) = 'number') > 0
                else false end)
    group by h.factory_id`);
  const out = new Map<number, { first: string; last: string }>();
  for (const r of [...(shifts.rows as any[]), ...(hours.rows as any[])]) {
    const fid = Number(r.fid); const first = String(r.first).slice(0, 10), last = String(r.last).slice(0, 10);
    const cur = out.get(fid);
    out.set(fid, { first: cur && cur.first < first ? cur.first : first, last: cur && cur.last > last ? cur.last : last });
  }
  return out;
}

// Фабрики зі змінами в графіку за останні ~30 днів (тижні з week_start ≥ today−37):
// підказка «зміни на фабриці поза списком фабрик працівника».
async function scheduleFactoriesOf(workerId: number, today: string): Promise<{ factoryId: number; name: string | null }[]> {
  const from = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)) - 37)).toISOString().slice(0, 10);
  const rows = await db.select({ factoryId: scheduleEntriesTable.factoryId, name: factoriesTable.name })
    .from(scheduleEntriesTable)
    .innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .leftJoin(factoriesTable, eq(scheduleEntriesTable.factoryId, factoriesTable.id))
    .where(and(eq(scheduleEntriesTable.workerId, workerId), gte(scheduleWeeksTable.weekStart, from)))
    .groupBy(scheduleEntriesTable.factoryId, factoriesTable.name);
  return rows.map(r => ({ factoryId: r.factoryId, name: r.name }));
}

export async function loadLegalityInput(workerId: number, today = warsawToday(), rules?: LegalRuleInput[]): Promise<LegalityInput | null> {
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return null;
  // громадянство з паспорта (MRZ анкети): фолбек, коли профіль порожній; інакше — факт для звірки (nationality_conflict)
  const [q] = await db.select({ citizenship: workerQuestionnairesTable.citizenship }).from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId));
  const passportNationality = mrzNationalityToCatalog(q?.citizenship ?? null);
  const nationality = w.nationality ?? passportNationality;
  const worker: LegalityWorker = {
    id: w.id, nationality, birthDate: dateStr(w.birthDate), companyId: w.companyId,
    employmentStartDate: dateStr(w.employmentStartDate), employerSince: await employerSinceOf({ id: w.id, employmentStartDate: dateStr(w.employmentStartDate), firstWorkDate: dateStr(w.firstWorkDate) }),
    // години в повідомленні — сума по фабриках (services/notifyHours.ts), без рядків фабрик — спільне поле
    isStudent: w.isStudent, legalStatus: w.legalStatus, notifyHours: totalNotifyHours(w.notifyHours, (await loadNotifyHours([w.id])).get(w.id)),
    factoryId: w.factoryId,
    nationalityVerified: !!w.nationalityVerifiedAt,
    rehiredAt: await rehiredAtOf(w.id),
  };
  const [contracts, employers, scheduleFactories] = await Promise.all([loadWorkerContracts(workerId), loadWorkerEmployers({ id: w.id, factoryId: w.factoryId, companyId: w.companyId }, today), scheduleFactoriesOf(workerId, today)]);
  const skips = await db.select().from(uaNotificationSkipsTable).where(eq(uaNotificationSkipsTable.workerId, workerId));
  return {
    today, worker, documents: await loadWorkerDocuments(workerId), rules: rules ?? await loadLegalRules(),
    contracts, employers,
    facts: { passportNationality, nationalityFromPassport: !w.nationality && !!passportNationality, scheduleFactories },
    ...(skips.length ? { uaSkips: skips.map(x => ({ companyId: x.companyId, reason: x.reason, at: x.createdAt ? x.createdAt.toISOString().slice(0, 10) : null, adminId: x.adminId })) } : {}),
  };
}

// Від якої дати діє ефективний статус (рішення 06.09.2026 «з урахуванням дат
// документів»): за документами — найпізніша з дат початку підстав (перебування,
// праця, умова), не пізніше сьогодні; вручну/без статусу — дата перерахунку.
function effectiveSinceOf(input: LegalityInput, r: LegalityResult, eff: EffectiveLegal): string {
  if (eff.source !== "documents") return input.today;
  const dates: string[] = [];
  for (const ax of [r.stay, r.work]) {
    const d = ax.basisDocId != null ? input.documents.find(x => x.id === ax.basisDocId) : undefined;
    if (d?.validFrom) dates.push(d.validFrom);
  }
  const c = r.contract.basisDocId != null ? (input.contracts ?? []).find(x => x.id === r.contract.basisDocId) : undefined;
  if (c?.dateFrom) dates.push(c.dateFrom);
  // диплом з датою обрізає студента з цієї дати (02.10.2026): навіть коли підставою осі work
  // обрано інший документ (TRC тощо), статус student→C діє з дати диплома, не з дня перерахунку
  if (r.legacy?.derivedLegalStatus !== "student") {
    for (const d of input.documents) if (d.typeCode === "diploma" && d.status === "present" && d.validFrom && d.validFrom <= input.today) dates.push(d.validFrom);
  }
  const max = dates.sort().at(-1);
  return max && max < input.today ? max : input.today;
}

// Зміна ефективного статусу → запис у журнал змін профілю (worker_changes,
// field=effectiveLegalStatus). НЕ застосовується сам: офіс бачить попередження в
// профілі «вплине на сводну» і приймає/відхиляє через profile-impact/apply (незалочені
// місяці) або ревʼю при розлоку. Відкритий (не прийнятий і не відхилений) запис
// оновлюється замість дублювання; повернення до старого статусу знімає його.
// Рішення власника 29.09.2026: незалочені рядки сводної отримують зміну ОДРАЗУ
// (routes/svodni autoApplyEffectiveChange), залочені — чекають ревʼю при розлоку.
async function journalEffectiveChange(workerId: number, oldStatus: string | null, newStatus: string | null, since: string): Promise<void> {
  const [pending] = await db.select().from(workerChangesTable)
    .where(and(eq(workerChangesTable.workerId, workerId), eq(workerChangesTable.field, "effectiveLegalStatus"), isNull(workerChangesTable.reviewDismissedAt), isNull(workerChangesTable.appliedRows)))
    .orderBy(desc(workerChangesTable.id)).limit(1);
  let entryId: number;
  if (pending) {
    if ((pending.oldValue ?? null) === (newStatus ?? null)) { await db.delete(workerChangesTable).where(eq(workerChangesTable.id, pending.id)); return; }
    await db.update(workerChangesTable).set({ newValue: newStatus, effectiveDate: since }).where(eq(workerChangesTable.id, pending.id));
    entryId = pending.id;
  } else {
    const [ins] = await db.insert(workerChangesTable).values({ workerId, field: "effectiveLegalStatus", oldValue: oldStatus, newValue: newStatus, effectiveDate: since, adminId: null }).returning({ id: workerChangesTable.id });
    entryId = ins!.id;
  }
  try {
    const { autoApplyEffectiveChange } = await import("../routes/svodni");
    const r = await autoApplyEffectiveChange(entryId);
    logger.info({ workerId, entryId, oldStatus, newStatus, since, ...r }, "effective legal status change auto-applied to svodni");
  } catch (e: any) { logger.warn({ workerId, entryId, err: e?.message }, "auto-apply effective change failed"); }
}

export async function saveLegality(workerId: number, input: LegalityInput, r: LegalityResult): Promise<void> {
  const [prev] = await db.select({ status: workerLegalityTable.effectiveLegalStatus, source: workerLegalityTable.effectiveSource, since: workerLegalityTable.effectiveSince })
    .from(workerLegalityTable).where(eq(workerLegalityTable.workerId, workerId));
  const eff = resolveEffectiveLegal({ legalStatus: input.worker.legalStatus }, { overall: r.overall, derivedLegalStatus: r.legacy.derivedLegalStatus, legacyMismatchKind: r.legacy.legacyMismatchKind });
  const unchanged = !!prev && (prev.status ?? null) === (eff.status ?? null) && prev.source === eff.source;
  const effectiveSince = unchanged ? (dateStr(prev!.since) ?? input.today) : effectiveSinceOf(input, r, eff);
  const values = {
    effectiveLegalStatus: eff.status, effectiveSource: eff.source, effectiveSince,
    workerId, stay: r.stay.status, work: r.work.status, contract: r.contract.status, overall: r.overall,
    reviewRequired: r.reviewRequired, reasons: r.reasons,
    nextExpiryAt: r.nextExpiry?.date ?? null, nextExpiryDocId: r.nextExpiry?.docId ?? null,
    requiredMissing: r.requiredMissing, obligations: r.obligations,
    axes: {
      stay: { basisDocId: r.stay.basisDocId, basisRuleCode: r.stay.basisRuleCode, expiresAt: r.stay.expiresAt },
      work: { basisDocId: r.work.basisDocId, basisRuleCode: r.work.basisRuleCode, expiresAt: r.work.expiresAt },
      contract: { basisDocId: r.contract.basisDocId, basisRuleCode: null, expiresAt: r.contract.expiresAt }, // basisDocId = id умови
    },
    derivedLegalStatus: r.legacy.derivedLegalStatus, derivedPayrollClass: r.legacy.derivedPayrollClass,
    legacyMappingRequiresReview: r.legacy.legacyMappingRequiresReview, legacyMismatchKind: r.legacy.legacyMismatchKind,
    payrollHints: r.payrollHints as unknown as Record<string, unknown>,
    inputHash: sha1({ w: input.worker, d: input.documents, c: input.contracts ?? null, e: input.employers ?? null, s: input.uaSkips ?? null }), rulesHash: sha1(input.rules), computedAt: new Date(),
  };
  await db.insert(workerLegalityTable).values(values).onConflictDoUpdate({ target: workerLegalityTable.workerId, set: values });
  // Журнал — лише для змін, спричинених ДОКУМЕНТАМИ (нове або втрачене джерело
  // «documents»): ручну зміну «Форми легалізації» офіс уже провів через модалку
  // профілю. Перший розрахунок (кешу/ефективних колонок ще не було — міграція,
  // бекфіл на проді) журнал не пише.
  const docsInvolved = eff.source === "documents" || prev?.source === "documents";
  if (prev?.source && docsInvolved && (prev.status ?? null) !== (eff.status ?? null)) await journalEffectiveChange(workerId, prev.status ?? null, eff.status, effectiveSince);
}

export async function recomputeWorkerLegality(workerId: number, today = warsawToday(), rules?: LegalRuleInput[]): Promise<LegalityResult | null> {
  const input = await loadLegalityInput(workerId, today, rules);
  if (!input) return null;
  const result = computeLegality(input);
  await saveLegality(workerId, input, result);
  return result;
}

export async function recomputeAllActiveLegality(today = warsawToday()): Promise<{ total: number; byOverall: Record<string, number>; reviewRequired: number }> {
  const rules = await loadLegalRules();
  const ids = (await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.isActive, true))).map(r => r.id);
  const byOverall: Record<string, number> = {};
  let reviewRequired = 0;
  for (const id of ids) {
    try {
      const r = await recomputeWorkerLegality(id, today, rules);
      if (!r) continue;
      byOverall[r.overall] = (byOverall[r.overall] ?? 0) + 1;
      if (r.reviewRequired) reviewRequired++;
    } catch (e) {
      logger.warn({ err: String(e), workerId: id }, "legality recompute failed");
    }
  }
  // кеш звільнених — прибрати, щоб дашборд не показував неактивних
  const stale = await db.select({ workerId: workerLegalityTable.workerId }).from(workerLegalityTable);
  const activeSet = new Set(ids);
  const toDrop = stale.map(s => s.workerId).filter(id => !activeSet.has(id));
  if (toDrop.length) await db.delete(workerLegalityTable).where(inArray(workerLegalityTable.workerId, toDrop));
  return { total: ids.length, byOverall, reviewRequired };
}
