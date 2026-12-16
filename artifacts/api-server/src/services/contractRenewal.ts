// Кампанія продовження умов (#91, рішення власника 15.12.2026): умови, що закінчуються до вибраної дати, —
// усі разом одним списком; офіс знімає галочкою зайвих і запускає:
//   • згенерована умова, підписана обома — аннекс «przedłużenie i stawka» (кінець + ставка з дати);
//   • згенерована, підписана лише працівником — спершу підпис фірми (як «Підписати фірмою»), потім аннекс;
//   • скан (підписана поза системою) — НОВА умова з дня після кінця старої до нового кінця;
//   • ще не підписана працівником — не продовжується (спершу підпис), лише показується.
// Посилання на підпис — звичайні 72 години (рішення власника). Ставка нижче за кампанійну піднімається до неї,
// вища — не знижується. Схеми бази не міняє: стан кампанії видно з самих документів (аннекс — DATA_EXTENDS_CONTRACT,
// нова умова — DATA_RENEWS_CONTRACT).
import { db, contractsTable, contractFilesTable, workersTable, factoriesTable, companiesTable, documentTemplatesTable, workerQuestionnairesTable } from "@workspace/db";
import { and, eq, gte, inArray, isNotNull, lte, notInArray, sql } from "drizzle-orm";
import { addDaysStr } from "../lib/dates";
import { warsawToday, dateStr } from "./tasks";
import {
  generateContract, sendContractForSignature, finalizeContractSignature, resolveDocumentSet, resolveContractOfficial,
  officialGapsFor, EVENT_KINDS, DATA_AUTO_FINALIZE, DATA_SOURCE_CONTRACT, DATA_EXTENDS_CONTRACT, DATA_RENEWS_CONTRACT,
} from "./contracts";
import { createContractAnnex } from "./contractEndDocs";
import { contractPositionChoice } from "./workerPositions";
import { loadWorkNow } from "./workingNow";
import { loadAptLimits } from "./aptLimit";
import { logger } from "../lib/logger";

export type RenewalAction = "annex" | "companySignThenAnnex" | "newContract" | "waitSignature";
export type RenewalRow = {
  contractId: number; workerId: number; workerName: string; workerCode: string | null;
  factoryId: number; factoryName: string; companyId: number | null; companyName: string | null;
  dateFrom: string | null; dateTo: string; status: string; scan: boolean; telegram: boolean; workingNow: boolean;
  currentRate: number | null; action: RenewalAction;
  /** документ кампанії, що вже є (аннекс або нова умова): id, вид, статус */
  renewal: { id: number; kind: "annex" | "newContract"; status: string } | null;
  /** уже є інша чинна умова на цій фабриці після кінця цієї (продовжили вручну) */
  laterContractId: number | null;
  /** у людини на цій фабриці кілька умов з тим самим кінцем (скан + згенерована, два скани) — продовжується
   *  лише одна (згенерована перед сканом, далі найпізніший початок), решта вказують на неї */
  siblingOf: number | null;
  /** нова умова (скан) вимагає підтвердженої анкети: false — не підтверджена (продовження відмовить, спершу задача
   *  офісу «підтвердити анкети»); null — для аннексу анкета не потрібна */
  questionnaireOk: boolean | null;
  /** ліміт агенційної праці 18 з 36 місяців (#90): з якого дня в цього клієнта працювати вже не можна; null — ліміту нема */
  aptBlockedFrom: string | null;
};

const DEAD = ["declined", "cancelled", "superseded", "expired"];
const UNSIGNED = ["draft", "pending_approval", "approved", "sent", "viewed"];

/** «31,4 zł» / «31.40 zł» → 31.4; не число — null. */
export function parseRate(v: unknown): number | null {
  const m = typeof v === "string" ? v.replace(/\s/g, "").match(/^(\d+(?:[.,]\d+)?)/) : null;
  const n = m ? Number(m[1]!.replace(",", ".")) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function loadRenewalCandidates(endBy: string, today = warsawToday(), only?: { contractIds?: number[]; workerIds?: number[] }): Promise<RenewalRow[]> {
  const rows = await db.select({
    id: contractsTable.id, workerId: contractsTable.workerId, factoryId: contractsTable.factoryId, companyId: contractsTable.companyId,
    status: contractsTable.status, dateFrom: contractsTable.dateFrom, dateTo: contractsTable.dateTo, data: contractsTable.data,
    rateCol: contractsTable.contractRateBrutto, first: workersTable.firstName, last: workersTable.lastName, full: workersTable.fullName, code: workersTable.workerCode, tg: workersTable.telegramId,
    factoryName: factoriesTable.name, companyName: companiesTable.name,
  }).from(contractsTable)
    .innerJoin(workersTable, eq(workersTable.id, contractsTable.workerId))
    .innerJoin(factoriesTable, eq(factoriesTable.id, contractsTable.factoryId))
    .leftJoin(companiesTable, eq(companiesTable.id, contractsTable.companyId))
    .where(and(isNotNull(contractsTable.factoryId), eq(workersTable.isActive, true), notInArray(contractsTable.status, DEAD),
      gte(contractsTable.dateTo, today), lte(contractsTable.dateTo, endBy), only?.contractIds ? inArray(contractsTable.id, only.contractIds) : undefined,
      only?.workerIds ? inArray(contractsTable.workerId, only.workerIds) : undefined,
      sql`not (${contractsTable.data} ? ${DATA_SOURCE_CONTRACT}) and not (${contractsTable.data} ? ${DATA_EXTENDS_CONTRACT}) and not (${contractsTable.data} ? ${DATA_AUTO_FINALIZE})`));
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const files = await db.select({ contractId: contractFilesTable.contractId, templateId: contractFilesTable.templateId, kind: documentTemplatesTable.kind })
    .from(contractFilesTable).leftJoin(documentTemplatesTable, eq(documentTemplatesTable.id, contractFilesTable.templateId))
    .where(inArray(contractFilesTable.contractId, ids));
  const eventIds = new Set(files.filter(f => f.kind && EVENT_KINDS.has(f.kind)).map(f => f.contractId));
  const generated = new Set(files.filter(f => f.templateId != null).map(f => f.contractId));
  // документи кампанії, що вже є: аннекс до умови або нова умова, що її продовжує (живі)
  const docs = await db.select({ id: contractsTable.id, status: contractsTable.status, dateTo: contractsTable.dateTo, ext: sql<string | null>`${contractsTable.data}->>${DATA_EXTENDS_CONTRACT}`, ren: sql<string | null>`${contractsTable.data}->>${DATA_RENEWS_CONTRACT}` })
    .from(contractsTable).where(and(inArray(contractsTable.workerId, [...new Set(rows.map(r => r.workerId))]), notInArray(contractsTable.status, DEAD),
      sql`(${contractsTable.data} ? ${DATA_EXTENDS_CONTRACT} or ${contractsTable.data} ? ${DATA_RENEWS_CONTRACT})`));
  // інша умова на тій самій фабриці, що діє після кінця цієї (продовжили вручну) — без подієвих документів
  const later = await db.select({ id: contractsTable.id, workerId: contractsTable.workerId, factoryId: contractsTable.factoryId, dateTo: contractsTable.dateTo, data: contractsTable.data })
    .from(contractsTable).where(and(inArray(contractsTable.workerId, [...new Set(rows.map(r => r.workerId))]), notInArray(contractsTable.status, DEAD),
      sql`not (${contractsTable.data} ? ${DATA_SOURCE_CONTRACT}) and not (${contractsTable.data} ? ${DATA_EXTENDS_CONTRACT}) and not (${contractsTable.data} ? ${DATA_AUTO_FINALIZE})`));
  const work = await loadWorkNow(rows.map(r => r.workerId), today);
  const qs = await db.select({ workerId: workerQuestionnairesTable.workerId, status: workerQuestionnairesTable.status }).from(workerQuestionnairesTable)
    .where(inArray(workerQuestionnairesTable.workerId, [...new Set(rows.map(r => r.workerId))]));
  const verified = new Set(qs.filter(q => q.status === "verified").map(q => q.workerId));
  const apt = await loadAptLimits(rows.map(r => r.workerId), today);
  const out: RenewalRow[] = [];
  for (const r of rows) {
    if (eventIds.has(r.id)) continue;
    const data = (r.data ?? {}) as Record<string, unknown>;
    const scan = data.imported === true || !generated.has(r.id);
    const to = dateStr(r.dateTo)!;
    // документ продовження — лише той, що сягає далі за поточний кінець: давній підписаний аннекс уже переніс
    // кінець умови на свою дату і новим продовженням не є (інакше умову, продовжену торік, кампанія пропускала б)
    const doc = docs.find(d => (d.ext === String(r.id) || d.ren === String(r.id)) && (!d.dateTo || dateStr(d.dateTo)! > to));
    const lt = later.find(l => l.id !== r.id && l.workerId === r.workerId && l.factoryId === r.factoryId && (!l.dateTo || dateStr(l.dateTo)! > to)
      && !(((l.data ?? {}) as Record<string, unknown>)[DATA_RENEWS_CONTRACT] === String(r.id)));
    const action: RenewalAction = scan ? (r.status === "signed" || r.status === "worker_signed" ? "newContract" : "waitSignature")
      : r.status === "signed" ? "annex" : r.status === "worker_signed" ? "companySignThenAnnex" : "waitSignature";
    out.push({
      contractId: r.id, workerId: r.workerId, workerName: (r.last || r.first ? `${r.last ?? ""} ${r.first ?? ""}` : r.full ?? "").trim(), workerCode: r.code ?? null,
      factoryId: r.factoryId!, factoryName: r.factoryName, companyId: r.companyId ?? null, companyName: r.companyName ?? null,
      dateFrom: dateStr(r.dateFrom), dateTo: to, status: r.status, scan, telegram: !!r.tg, workingNow: !!work.get(r.workerId)?.now,
      // ставка з тексту умови; не читається — з колонки (вписана вручну при генерації), щоб аннекс її не знизив
      currentRate: parseRate(data["Wynagrodzenie"]) ?? (r.rateCol != null && Number(r.rateCol) > 0 ? Number(r.rateCol) : null), action,
      renewal: doc ? { id: doc.id, kind: doc.ext ? "annex" : "newContract", status: doc.status } : null,
      laterContractId: lt?.id ?? null, siblingOf: null, questionnaireOk: action === "newContract" ? verified.has(r.workerId) : null,
      aptBlockedFrom: apt.get(r.workerId)?.find(c => c.factories.some(f => f.id === r.factoryId))?.blockedFrom ?? null,
    });
  }
  // одна умова на людину × фабрику × дату кінця: інакше скан і згенерована з тим самим строком дали б і нову
  // умову, і аннекс. Уже продовжена в групі — головна вона; інакше згенерована (не скан), потім найпізніший початок.
  const groups = new Map<string, RenewalRow[]>();
  for (const r of out) if (r.action !== "waitSignature") {
    const k = `${r.workerId}:${r.factoryId}:${r.dateTo}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const main = [...g].sort((a, b) => Number(!!b.renewal) - Number(!!a.renewal) || Number(a.scan) - Number(b.scan)
      || (b.dateFrom ?? "").localeCompare(a.dateFrom ?? "") || b.contractId - a.contractId)[0]!;
    for (const r of g) if (r !== main) r.siblingOf = main.contractId;
  }
  return out.sort((a, b) => a.factoryName.localeCompare(b.factoryName, "pl") || a.workerName.localeCompare(b.workerName, "pl"));
}

const GAP_LABEL: Record<string, string> = { clientName: "офіційна назва клієнта", workplace: "місце виконання роботи", duties: "обовʼязки (Czynności) посади" };
export type RenewalParams = { dateTo: string; rate: number; rateFrom: string };
/** Мінімальна ставка godzinowa для umowy zlecenia за роками (rozporządzenie RM; 2027 — Dz.U. 2026 poz. 1213). */
export const MIN_HOURLY_BRUTTO: Record<number, number> = { 2026: 31.4, 2027: 32.3 };
/** Типові значення кампанії: умови, що кінчаються до 31.12 цього року → кінець 31.12 наступного, ставка з 01.01. */
export function renewalDefaults(endBy?: string, today = warsawToday()): { endBy: string; dateTo: string; rateFrom: string; rate: number | null } {
  const end = endBy ?? `${today.slice(0, 4)}-12-31`;
  const next = Number(end.slice(0, 4)) + 1;
  return { endBy: end, dateTo: `${next}-12-31`, rateFrom: `${next}-01-01`, rate: MIN_HOURLY_BRUTTO[next] ?? null };
}
export type RenewalResult = { contractId: number; factoryId?: number | null; ok: boolean; docId?: number; action?: RenewalAction; notified?: boolean; link?: string | null; error?: string; code?: string };

/** Одна умова кампанії. Перевіряє стан заново (список міг застаріти) і кидає зрозумілу помилку. */
export async function renewContract(contractId: number, p: RenewalParams, adminId: number | null): Promise<RenewalResult> {
  const [base] = await db.select({ workerId: contractsTable.workerId }).from(contractsTable).where(eq(contractsTable.id, contractId));
  // уся людина, а не одна умова: правило «одна умова на фабрику × дату кінця» дивиться на сусідні умови
  const row = base ? (await loadRenewalCandidates("9999-12-31", "1900-01-01", { workerIds: [base.workerId] })).find(r => r.contractId === contractId) : undefined;
  if (!row) return { contractId, ok: false, error: "Умова не підходить: звільнена людина, подієвий документ або вже скасована", code: "notCandidate" };
  if (row.renewal) return { contractId, ok: false, error: "Документ продовження вже є", code: "exists", docId: row.renewal.id };
  if (row.siblingOf) return { contractId, ok: false, error: "У людини на цій фабриці є інша умова з тим самим кінцем — продовжується вона", code: "sibling", docId: row.siblingOf };
  if (row.laterContractId) return { contractId, ok: false, error: "На цій фабриці вже є наступна умова", code: "laterContract", docId: row.laterContractId };
  // умова вже скінчилась — не продовжуємо заднім числом (день допуску: прогін, що перейшов через північ)
  if (row.dateTo < addDaysStr(warsawToday(), -1)) return { contractId, ok: false, error: `Умова вже скінчилась ${row.dateTo}`, code: "ended" };
  if (row.action === "waitSignature") return { contractId, ok: false, error: "Умову ще не підписав працівник — спершу підпис", code: "unsigned" };
  if (p.dateTo <= row.dateTo) return { contractId, ok: false, error: `Нова дата кінця має бути пізніша за ${row.dateTo}`, code: "badDate" };
  if (p.rateFrom > p.dateTo) return { contractId, ok: false, error: "Нова ставка не може діяти з дати після кінця умови", code: "badDate" };

  if (row.action === "newContract") {
    // нова умова — звичайна генерація: та сама вимога підтвердженої анкети (аннекс її не вимагає)
    const [q] = await db.select({ status: workerQuestionnairesTable.status }).from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, row.workerId));
    if (q?.status !== "verified") return { contractId, ok: false, error: "Анкета не підтверджена — підтвердіть її в профілі, тоді продовжиться", code: "questionnaire" };
    const choice = await contractPositionChoice(row.workerId, row.factoryId);
    if (choice.needsChoice) return { contractId, ok: false, error: "Посада людини на цій фабриці не визначена — оберіть у профілі", code: "positionRequired" };
    const tpls = await resolveDocumentSet(row.workerId, row.factoryId, row.companyId, choice.positionId);
    if (!tpls.length) return { contractId, ok: false, error: "Для фабрики не привʼязано шаблонів умови", code: "noTemplates" };
    const official = await resolveContractOfficial(row.factoryId, choice.positionId);
    const gaps = officialGapsFor(official, tpls.flatMap(t => Object.values((t.body ?? {}) as Record<string, string>)));
    if (gaps.length) return { contractId, ok: false, error: `Не заповнено «Дані для умов» фабрики: ${gaps.map(g => GAP_LABEL[g] ?? g).join(", ")}`, code: "officialDataMissing" };
    const from = addDaysStr(row.dateTo, 1);
    const today = warsawToday();
    const doc = await generateContract({
      workerId: row.workerId, factoryId: row.factoryId, companyId: row.companyId, templateIds: tpls.map(t => t.id),
      dateFrom: from, dateTo: p.dateTo, concludedAt: today <= from ? today : from,
      // ставка не нижча ні за ставку «в умові», ні за кампанійну, ні за вписану в скан (якщо офіс її вносив)
      contractRateBrutto: Math.max(official.rate.value, p.rate, row.currentRate ?? 0),
      extraData: { [DATA_RENEWS_CONTRACT]: String(contractId) }, // маркер тим самим INSERT — повтор бачить «exists»
    });
    await db.update(contractsTable).set({
      status: "approved", approvedBy: adminId, approvedAt: new Date(), updatedAt: new Date(),
    }).where(eq(contractsTable.id, doc.id));
    const r = await sendContractForSignature(doc.id, adminId, { bundle: false });
    logger.info({ contractId, newContractId: doc.id, adminId }, "renewal: new contract sent for signature");
    return { contractId, ok: true, docId: doc.id, action: row.action, notified: r.notified, link: r.link };
  }

  if (row.action === "companySignThenAnnex") {
    await finalizeContractSignature(contractId, adminId);
    const [c] = await db.select({ status: contractsTable.status }).from(contractsTable).where(eq(contractsTable.id, contractId));
    if (c?.status !== "signed") return { contractId, ok: false, error: "Підпис фірми не вдався", code: "companySign" };
  }
  const needRate = row.currentRate == null || row.currentRate < p.rate;
  const annex = await createContractAnnex(contractId, p.dateTo, adminId, needRate ? { value: p.rate, from: p.rateFrom } : undefined);
  return { contractId, ok: true, docId: annex.id, action: row.action, notified: annex.notified, link: annex.link };
}

// ── Фоновий прогін: ~5 с на документ (рендер PDF), 200 умов не вкладуться в HTTP-запит. Один прогін на процес. ──
export type RenewalJob = { id: string; startedAt: string; adminId: number | null; total: number; done: number; results: RenewalResult[]; finishedAt: string | null };
// Іде одночасно один прогін (замок від гонки двох запусків на ту саму умову), але останній прогін пам'ятається
// по кожному адміну: чужий запуск не затирає результатів і лінків попереднього.
let job: RenewalJob | null = null;
const lastByAdmin = new Map<number | null, RenewalJob>();
// фабрика кожної умови прогону (уся черга, не лише готові) — щоб скоуп-адмін бачив лічильники й результати (і лінки
// на підпис) лише своїх фабрик; поза JSON прогону
const jobFactories = new WeakMap<RenewalJob, Map<number, number | null>>();
export function renewalJob(): RenewalJob | null { return job; }
export async function startRenewalJob(contractIds: number[], p: RenewalParams, adminId: number | null): Promise<RenewalJob> {
  if (job && !job.finishedAt) throw new Error("Продовження вже йде — дочекайтесь кінця");
  const ids = [...new Set(contractIds)];
  const fac = new Map((await db.select({ id: contractsTable.id, factoryId: contractsTable.factoryId }).from(contractsTable)
    .where(inArray(contractsTable.id, ids))).map(c => [c.id, c.factoryId]));
  for (const id of ids) if (!fac.has(id)) fac.set(id, null); // неіснуюча умова — без фабрики: скоуп-адміну не видна
  if (job && !job.finishedAt) throw new Error("Продовження вже йде — дочекайтесь кінця"); // інший запуск, поки читали фабрики
  const cur: RenewalJob = { id: `${Date.now()}`, startedAt: new Date().toISOString(), adminId, total: ids.length, done: 0, results: [], finishedAt: null };
  job = cur; jobFactories.set(cur, fac); lastByAdmin.set(adminId, cur);
  void (async () => {
    try {
      for (const id of ids) {
        let res: RenewalResult;
        try { res = await renewContract(id, p, adminId); }
        catch (e) { res = { contractId: id, ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }; logger.warn({ err: String(e), contractId: id }, "renewal failed"); }
        cur.results.push({ ...res, factoryId: fac.get(id) ?? null }); cur.done++;
      }
    } catch (e) {
      logger.error({ err: String(e) }, "renewal job crashed"); // не лишати прогін «вічно йде»: наступний запуск мусить бути можливий
    } finally {
      cur.finishedAt = new Date().toISOString();
      logger.info({ total: cur.total, ok: cur.results.filter(r => r.ok).length, adminId }, "renewal job finished");
    }
  })();
  return cur;
}

/** Стан прогону для конкретного адміна: скоуп-адмін бачить лише умови своїх фабрик — і в результатах (лінки на
 *  підпис персональні), і в лічильниках (уся черга прогону, не лише готові). */
export function renewalJobFor(adminId: number | null, seeFactory: (factoryId: number | null | undefined) => boolean): RenewalJob | null {
  const view = (cur: RenewalJob | null | undefined): RenewalJob | null => {
    if (!cur) return null;
    const fac = jobFactories.get(cur) ?? new Map<number, number | null>();
    const mine = [...fac.entries()].filter(([, f]) => seeFactory(f)).map(([id]) => id);
    if (mine.length === fac.size && cur.results.every(r => seeFactory(r.factoryId))) return cur;
    if (!mine.length) return null; // чужий прогін: ні лічильників, ні результатів
    const results = cur.results.filter(r => seeFactory(r.factoryId));
    return { ...cur, results, done: results.length, total: mine.length };
  };
  // той, що йде зараз (якщо зачіпає мої фабрики), інакше — мій останній, інакше — останній чужий по моїх фабриках
  // (Антон запустив усіх разом — офіс-менеджер бачить результат і лінки своїх людей)
  return (job && !job.finishedAt ? view(job) : null) ?? view(lastByAdmin.get(adminId)) ?? view(job);
}

/** Задача офісу «підтвердити анкети» (рішення власника 16.12.2026): скани з непідтвердженою анкетою кампанія не
 *  продовжує — одна задача вибраному виконавцю з чеклістом людей; після підтвердження їх запускають у кампанії ще раз. */
export async function createQuestionnaireTask(rows: RenewalRow[], assigneeAdminId: number, actorAdminId: number | null) {
  const { createTask } = await import("./tasks");
  const people = [...new Map(rows.map(r => [r.workerId, r])).values()];
  const due = addDaysStr(warsawToday(), 3);
  return createTask({
    title: `Підтвердити анкети для продовження умов (${people.length})`,
    description: [
      "Ці люди працюють на умові-скані, яку кампанія «Продовження умов» замінює новою умовою, а нову умову без підтвердженої анкети не згенерувати.",
      "Відкрийте профіль → Анкета, звірте дані з паспортом і натисніть «Підтвердити».",
      "Після цього запустіть їх ще раз на сторінці «Продовження умов».",
    ].join("\n"),
    priority: "high", dueAt: due, assigneeAdminId, source: "manual",
    checklist: people.map(r => `${r.workerName}${r.workerCode ? ` #${r.workerCode}` : ""} — ${r.factoryName} (umowa do ${r.dateTo.split("-").reverse().join(".")})`),
  }, actorAdminId);
}
