// Кінець умови й документи звільнення (рішення власника 10.09.2026):
//   • умова закінчилась (date_to настав), працівник активний, чинної наступної умови/аннексу на цю
//     фабрику нема → графіковій ЗАДАЧА-РІШЕННЯ (правило contract_end, taskAutoRules): «звільнити»
//     (fireWorker датою кінця умови) або «продовжити аннексом» (POST /contracts/:id/annex → документ
//     kind=aneks на підпис; після підпису date_to оригінальної умови подовжується — finalize);
//   • при ЗВІЛЬНЕННІ (terminationFlow) на кожну підписану умову: zaświadczenie o zatrudnieniu
//     (kind=zaswiadczenie, печатка фірми одразу → approved → задача «на підпис»); якщо звільнення
//     раніше кінця умови (або умова безстрокова) — ще wypowiedzenie umowy zlecenia від імені
//     ПРАЦІВНИКА (kind=wypowiedzenie, без печатки, працівник підписує). Świadectwo pracy не видаємо.
// Після підпису працівника фірма підписує автоматично (DATA_AUTO_FINALIZE, routes/sign.ts).
// Один документ на (умова, вид): sourceKey `<вид>:<contractId>` у задачі — замок (unique).
import { db, contractsTable, contractFilesTable, documentTemplatesTable, tasksTable, workersTable, factoriesTable, companiesTable } from "@workspace/db";
import { and, eq, gte, inArray, isNotNull, lte, ne, or, isNull, gt, sql } from "drizzle-orm";
import { addDaysStr } from "../lib/dates";
import { createTask, resolveAssignee, warsawToday, dateStr, mdEsc, OPEN_STATUSES, claimFiringTaskKey } from "./tasks";
import { normalizeChecklist } from "./taskUtils";
import { generateContract, stampDraftWithCompany, sendContractForSignature, extractPlaceholderKeys, EVENT_KINDS, DATA_AUTO_FINALIZE, DATA_SOURCE_CONTRACT, DATA_EXTENDS_CONTRACT, CONTRACT_GAP_PLACEHOLDERS } from "./contracts";
import { notifyAdminById } from "../bot/notify";
import { logger } from "../lib/logger";

export const ZASW_KIND = "zaswiadczenie";
export const WYPOW_KIND = "wypowiedzenie";
export const WYPOW_FIRMA_KIND = "wypowiedzenie_firma"; // від фірми (виповідзення на умові з ініціатором company, 29.10.2026)
export const ANEKS_KIND = "aneks";
export const ANEKS_RATE_KIND = "aneks_stawka"; // продовження + нова ставка (кампанія #91)
export const DATA_ENDED_AT_FACTORY = "_endedAtFactory"; // умову закрито виповідзенням по фабриці (workerFire.endWorkerAtFactory) — кінець вирішено
const LOOKBACK_DAYS = 30; // умови, що закінчились давніше, не бекфілимо (модуль запустився 08.09.2026)

type Tpl = typeof documentTemplatesTable.$inferSelect;
// найспецифічніший активний шаблон виду для фірми/фабрики умови (factory > company > all), як у
// resolveDocumentSet — generateContract з явними templateIds scope не фільтрує
export async function pickEventTemplate(kind: string, factoryId: number | null, companyId: number | null): Promise<Tpl | null> {
  const tpls = await db.select().from(documentTemplatesTable).where(and(eq(documentTemplatesTable.kind, kind), eq(documentTemplatesTable.isActive, true)));
  const score = (t: Tpl) =>
    t.scope === "factory" && factoryId != null && (t.scopeFactoryIds as number[]).includes(factoryId) ? 3
    : t.scope === "company" && companyId != null && (t.scopeCompanyIds as number[]).includes(companyId) ? 2
    : t.scope === "all" ? 1 : 0;
  return tpls.map(t => ({ t, s: score(t) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s)[0]?.t ?? null;
}

// id умов, чиї файли — подієві документи (самі не «умови»)
export async function eventContractIds(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  return new Set((await db.select({ contractId: contractFilesTable.contractId })
    .from(contractFilesTable).innerJoin(documentTemplatesTable, eq(contractFilesTable.templateId, documentTemplatesTable.id))
    .where(and(inArray(contractFilesTable.contractId, ids), inArray(documentTemplatesTable.kind, [...EVENT_KINDS])))).map(r => r.contractId));
}

// ── Кандидати правила contract_end (для taskAutoRules.collectCandidates) ──────────────────
export interface ContractEndCandidate { contractId: number; workerId: number; workerName: string; factoryId: number; factoryName: string; dateTo: string; companyId: number | null }
export async function collectContractEndCandidates(today = warsawToday()): Promise<ContractEndCandidate[]> {
  const ended = await db.select({ c: contractsTable, workerName: workersTable.fullName, isActive: workersTable.isActive, factoryName: factoriesTable.name })
    .from(contractsTable).innerJoin(workersTable, eq(contractsTable.workerId, workersTable.id)).leftJoin(factoriesTable, eq(contractsTable.factoryId, factoriesTable.id))
    .where(and(eq(contractsTable.status, "signed"), isNotNull(contractsTable.factoryId), isNotNull(contractsTable.dateTo),
      lte(contractsTable.dateTo, today), gte(contractsTable.dateTo, addDaysStr(today, -LOOKBACK_DAYS)), eq(workersTable.isActive, true)));
  if (!ended.length) return [];
  const events = await eventContractIds(ended.map(r => r.c.id));
  const out: ContractEndCandidate[] = [];
  for (const r of ended) {
    if (events.has(r.c.id)) continue;
    if ((r.c.data as Record<string, unknown> | null)?.[DATA_ENDED_AT_FACTORY]) continue; // людина пішла з фабрики — рішення вже є
    // чинна наступна умова на ту саму фабрику (нова умова або підписаний аннекс подовжив цю) → не кандидат
    const [successor] = await db.select({ id: contractsTable.id }).from(contractsTable).where(and(
      eq(contractsTable.workerId, r.c.workerId), eq(contractsTable.factoryId, r.c.factoryId!), eq(contractsTable.status, "signed"), ne(contractsTable.id, r.c.id),
      or(isNull(contractsTable.dateTo), gt(contractsTable.dateTo, today)))).limit(1);
    if (successor) continue;
    // аннекс уже в дорозі (згенеровано/надіслано, ще не підписано) — задача лишається, але без дубля
    out.push({ contractId: r.c.id, workerId: r.c.workerId, workerName: r.workerName, factoryId: r.c.factoryId!, factoryName: r.factoryName ?? `#${r.c.factoryId}`, dateTo: dateStr(r.c.dateTo)!, companyId: r.c.companyId ?? null });
  }
  return out;
}

// Правило власника 10.09.2026 для zaświadczenia ES GROUP: один клієнт у періоді → «u klienta: <фабрика>»,
// кілька → «w <фірма> (różni klienci)». Аутсорсингові фірми користуються шаблоном без цього
// плейсхолдера (лише okres zatrudnienia). Рахуємо по підписаних умовах працівника цієї фірми, що
// перетинають період (подієві документи не рахуються).
async function workplacePhrase(workerId: number, companyId: number | null, from: string | null, to: string): Promise<string> {
  const rows = await db.select({ id: contractsTable.id, factoryId: contractsTable.factoryId, dateFrom: contractsTable.dateFrom, dateTo: contractsTable.dateTo, fname: factoriesTable.name, legalName: factoriesTable.legalName })
    .from(contractsTable).leftJoin(factoriesTable, eq(contractsTable.factoryId, factoriesTable.id))
    .where(and(eq(contractsTable.workerId, workerId), eq(contractsTable.status, "signed"), isNotNull(contractsTable.factoryId), companyId != null ? eq(contractsTable.companyId, companyId) : sql`true`));
  const events = await eventContractIds(rows.map(r => r.id));
  const names = new Set<string>();
  for (const r of rows) {
    if (events.has(r.id)) continue;
    const f = dateStr(r.dateFrom), t = dateStr(r.dateTo);
    if ((t && from && t < from) || (f && f > to)) continue; // не перетинається з періодом
    // офіційна назва клієнта (Налаштування → Дані для умов); внутрішня назва фабрики — лише поки її не заповнено
    const client = r.legalName?.trim() || r.fname;
    if (client) names.add(client);
  }
  if (names.size === 1) return `u klienta: ${[...names][0]}`;
  const [co] = companyId != null ? await db.select({ legalName: companiesTable.legalName, name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, companyId)) : [];
  return names.size > 1 ? `w ${co?.legalName ?? co?.name ?? "firmie"} (różni klienci)` : "";
}

// Документи звільнення беруть офіційну назву клієнта й місце роботи (Налаштування → Дані для умов). Ланцюжок
// звільнення через незаповнену фабрику не зупиняється — документ виходить з внутрішньою назвою, але задача
// про це попереджає першим рядком, щоб його не надіслали людині як є.
const CLIENT_KEYS = ["Miejsce pracy zaświadczenia", ...CONTRACT_GAP_PLACEHOLDERS.clientName];
async function internalNameWarning(tpl: Tpl, factoryId: number | null): Promise<string | null> {
  if (factoryId == null) return null;
  const used = new Set(Object.values((tpl.body ?? {}) as Record<string, string>).flatMap(b => extractPlaceholderKeys(b ?? "")));
  const [f] = await db.select({ legalName: factoriesTable.legalName, workplace: factoriesTable.contractWorkplace }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  const miss: string[] = [];
  if (!f?.legalName?.trim() && CLIENT_KEYS.some(k => used.has(k))) miss.push("офіційну назву клієнта");
  if (!f?.workplace?.trim() && CONTRACT_GAP_PLACEHOLDERS.workplace.some(k => used.has(k))) miss.push("місце виконання роботи");
  return miss.length ? `⚠ У документі стоїть внутрішня назва фабрики: не заповнено ${miss.join(" і ")} (Налаштування → Дані для умов). Не надсилайте, поки не виправите.` : null;
}

// Сам документ (без задачі): пакет з шаблону виду, маркери авто-підпису фірми й умови-джерела,
// печатка (zaświadczenie) або одразу approved (wypowiedzenie — підписує працівник).
async function generateEventDoc(opts: {
  kind: string; contract: typeof contractsTable.$inferSelect; worker: { id: number; fullName: string }; dateTo: string; stamp: boolean; actorAdminId: number | null; tpl: Tpl;
}): Promise<{ docId: number; stamped: boolean }> {
  const { contract: c, worker } = opts;
  const doc = await generateContract({
    workerId: worker.id, factoryId: c.factoryId, companyId: c.companyId ?? null, templateIds: [opts.tpl.id],
    dateFrom: dateStr(c.dateFrom), dateTo: opts.dateTo, allowUnverified: true,
    extraData: {
      "Data zawarcia umowy": dateStr(c.dateFrom) ?? "", // «umowę zawartą dnia …» — дата оригінальної умови
      "Miejsce pracy zaświadczenia": opts.kind === ZASW_KIND ? await workplacePhrase(worker.id, c.companyId ?? null, dateStr(c.dateFrom), opts.dateTo) : "",
    },
  });
  await db.update(contractsTable).set({
    data: sql`${contractsTable.data} || ${JSON.stringify({ [DATA_AUTO_FINALIZE]: "1", [DATA_SOURCE_CONTRACT]: String(c.id) })}::jsonb`, updatedAt: new Date(),
  }).where(eq(contractsTable.id, doc.id));
  let stamped = false;
  if (opts.stamp) stamped = (await stampDraftWithCompany(doc.id, opts.actorAdminId)).stamped;
  else await db.update(contractsTable).set({ status: "approved", updatedAt: new Date() }).where(eq(contractsTable.id, doc.id));
  return { docId: doc.id, stamped };
}

// Дату звільнення виправлено (workerFire.changeFireDate, 05.11.2026): zaświadczenie й wypowiedzenie
// умов, закритих цим звільненням, несуть стару дату. Ще НЕ надіслані (чернетка / затверджено) —
// перегенеровуються з новою датою в тій самій задачі, старий пакет скасовується. Надіслані на
// підпис і підписані не чіпаємо (документ уже в працівника) — повертаються списком для попередження.
const UNSENT_DOC = new Set(["draft", "pending_approval", "approved"]);
export async function refreshTerminationDocs(worker: { id: number; fullName: string }, contractIds: number[], newDate: string, actorAdminId: number | null): Promise<{ regenerated: number; stale: { contractId: number; kind: string; status: string }[] }> {
  const res = { regenerated: 0, stale: [] as { contractId: number; kind: string; status: string }[] };
  if (!contractIds.length) return res;
  const sources = new Map((await db.select().from(contractsTable).where(inArray(contractsTable.id, contractIds))).map(c => [c.id, c]));
  const docs = await db.select().from(contractsTable).where(and(
    eq(contractsTable.workerId, worker.id), inArray(sql<string>`${contractsTable.data}->>${DATA_SOURCE_CONTRACT}`, contractIds.map(String)),
    sql`${contractsTable.status} not in ('cancelled', 'superseded', 'declined', 'expired')`));
  if (!docs.length) return res;
  const kinds = new Map((await db.select({ contractId: contractFilesTable.contractId, kind: documentTemplatesTable.kind })
    .from(contractFilesTable).innerJoin(documentTemplatesTable, eq(contractFilesTable.templateId, documentTemplatesTable.id))
    .where(inArray(contractFilesTable.contractId, docs.map(d => d.id)))).map(r => [r.contractId, r.kind]));
  for (const d of docs) {
    const kind = kinds.get(d.id);
    if (kind !== ZASW_KIND && kind !== WYPOW_KIND) continue; // аннекс / виповідзення на умові мають власні дати
    if (dateStr(d.dateTo) === newDate) continue;
    const src = sources.get(Number((d.data as Record<string, unknown> | null)?.[DATA_SOURCE_CONTRACT]));
    if (!src) continue;
    if (!UNSENT_DOC.has(d.status)) { res.stale.push({ contractId: d.id, kind, status: d.status }); continue; }
    const tpl = await pickEventTemplate(kind, src.factoryId, src.companyId ?? null);
    if (!tpl) { res.stale.push({ contractId: d.id, kind, status: d.status }); continue; }
    try {
      const { docId, stamped } = await generateEventDoc({ kind, contract: src, worker, dateTo: newDate, stamp: kind === ZASW_KIND, actorAdminId, tpl });
      // старий пакет скасовуємо, лише якщо його ДОСІ не надіслали: поки йшла генерація, графіковий міг
      // натиснути «надіслати» — тоді в працівника вже лежить старий документ, а зайвий — новий
      const [old] = await db.update(contractsTable).set({ status: "cancelled", declineReason: `дату звільнення змінено на ${newDate} — документ перегенеровано (#${docId})`, updatedAt: new Date() })
        .where(and(eq(contractsTable.id, d.id), inArray(contractsTable.status, [...UNSENT_DOC]))).returning({ id: contractsTable.id });
      if (!old) {
        await db.update(contractsTable).set({ status: "cancelled", declineReason: "попередній документ встигли надіслати — перегенерація не потрібна", updatedAt: new Date() }).where(eq(contractsTable.id, docId));
        const [now] = await db.select({ status: contractsTable.status }).from(contractsTable).where(eq(contractsTable.id, d.id));
        res.stale.push({ contractId: d.id, kind, status: now?.status ?? d.status });
        continue;
      }
      await db.update(tasksTable).set({ contractId: docId, autoParams: sql`${tasksTable.autoParams} || ${JSON.stringify({ contractId: docId, stamped, dateTo: newDate })}::jsonb`, updatedAt: new Date() })
        .where(and(eq(tasksTable.source, "auto:termination_doc"), eq(tasksTable.contractId, d.id)));
      // виповідзення, збережене на самій умові (contracts.termination_doc_id), теж показує новий пакет
      await db.update(contractsTable).set({ terminationDocId: docId }).where(and(eq(contractsTable.id, src.id), eq(contractsTable.terminationDocId, d.id)));
      res.regenerated++;
    } catch (e: any) {
      logger.warn({ err: e?.message, kind, contractId: d.id, workerId: worker.id }, "termination doc regeneration failed");
      res.stale.push({ contractId: d.id, kind, status: d.status });
    }
  }
  return res;
}

// ── Документ звільнення для ОДНІЄЇ умови: zaświadczenie (з печаткою) або wypowiedzenie ──────
export async function issueEventDoc(opts: {
  kind: string; contract: typeof contractsTable.$inferSelect; worker: { id: number; fullName: string }; dateTo: string;
  title: string; checklistFirst: string; stamp: boolean; actorAdminId: number | null;
}): Promise<boolean> { return (await issueEventDocId(opts)) != null; }
/** Те саме, але повертає id створеного пакета (null — уже був / нема шаблону / збій). */
export async function issueEventDocId(opts: {
  kind: string; contract: typeof contractsTable.$inferSelect; worker: { id: number; fullName: string }; dateTo: string;
  title: string; checklistFirst: string; stamp: boolean; actorAdminId: number | null;
}): Promise<number | null> {
  const { contract: c, worker } = opts;
  const key = `${opts.kind}:${c.id}`;
  const legacyKey = opts.kind === ZASW_KIND ? `zasw:${c.id}` : null; // ключ першої версії крону (10.09)
  if (legacyKey) {
    const [legacy] = await db.select({ id: tasksTable.id }).from(tasksTable).where(eq(tasksTable.sourceKey, legacyKey));
    if (legacy) return null;
  }
  // відкрита задача = документ уже в роботі; закрита — з попереднього звільнення (людину повернули й
  // звільнили знову, 21.12.2026): новий документ, крім задачі на ту саму дату, закритої виконанням
  // («done» офісом або auto_resolved — пакет надіслано/підписано): інакше був би дубль документа
  if (await claimFiringTaskKey(key, t => (t.status === "done" || t.status === "auto_resolved") && (t.autoParams as { dateTo?: string } | null)?.dateTo === opts.dateTo)) return null;
  const tpl = await pickEventTemplate(opts.kind, c.factoryId, c.companyId ?? null);
  if (!tpl) return null;
  const assignee = await resolveAssignee({ factoryId: c.factoryId, ruleCode: "termination_doc", useScheduler: true });
  const warn = await internalNameWarning(tpl, c.factoryId).catch(() => null);
  // СПЕРШУ задача (unique source_key = замок), потім документ; збій генерації → задачу прибираємо
  let task: { id: number };
  try {
    task = await createTask({
      kind: "task", title: opts.title, description: warn, priority: "normal", dueAt: addDaysStr(warsawToday(), 3), assigneeAdminId: assignee,
      workerId: worker.id, factoryId: c.factoryId, source: "auto:termination_doc", sourceKey: key,
      autoParams: { workerName: worker.fullName, forContractId: c.id, dateFrom: dateStr(c.dateFrom), dateTo: opts.dateTo, signRequired: true, docKind: opts.kind },
      checklist: normalizeChecklist([{ id: "", text: opts.checklistFirst, done: false }, { id: "", text: "Надіслати працівнику на підпис", done: false, auto: "sent" }]),
      notify: false,
    }, opts.actorAdminId);
  } catch { return null; }
  try {
    const { docId, stamped } = await generateEventDoc({ kind: opts.kind, contract: c, worker, dateTo: opts.dateTo, stamp: opts.stamp, actorAdminId: opts.actorAdminId, tpl });
    const doc = { id: docId };
    await db.update(tasksTable).set({ contractId: doc.id, autoParams: sql`${tasksTable.autoParams} || ${JSON.stringify({ contractId: doc.id, stamped })}::jsonb`, updatedAt: new Date() }).where(eq(tasksTable.id, task.id));
    if (assignee) await notifyAdminById(assignee, "tasks", `📄 *${mdEsc(tpl.title)}* — ${mdEsc(worker.fullName)}: документ готовий, надішли на підпис (задача)`, { parse_mode: "Markdown" }).catch(() => {});
    return doc.id;
  } catch (e: any) {
    // документ не вдався — задачу НЕ прибираємо (21.12.2026: раніше лишався лише рядок у лозі, і людина
    // виходила без документів мовчки): виконавець бачить причину й кнопку «Створити документ ще раз»
    const reason = String(e?.message ?? e ?? "невідома помилка").slice(0, 300);
    logger.warn({ err: reason, kind: opts.kind, contractId: c.id, workerId: worker.id }, "event document generation failed");
    await markDocFailed(task.id, reason, warn).catch(() => {});
    if (assignee) await notifyAdminById(assignee, "tasks", `⚠ *${mdEsc(tpl.title)}* — ${mdEsc(worker.fullName)}: документ не створився (${mdEsc(reason)}). Задача з кнопкою «Створити ще раз»`, { parse_mode: "Markdown" }).catch(() => {});
    return null;
  }
}

function failedDescription(reason: string, warn: string | null): string {
  return [`⚠ Документ не створився: ${reason}`, "Виправте причину (шаблон, дані умови) і натисніть «Створити документ ще раз».", warn].filter(Boolean).join("\n");
}
async function markDocFailed(taskId: number, reason: string, warn: string | null) {
  await db.update(tasksTable).set({
    description: failedDescription(reason, warn),
    autoParams: sql`(${tasksTable.autoParams} - 'genRetryAt') || ${JSON.stringify({ genError: reason })}::jsonb`, updatedAt: new Date(),
  }).where(eq(tasksTable.id, taskId));
}

/** Дія задачі termination_doc «Створити документ ще раз» — після збою генерації (autoParams.genError). */
export async function retryEventDoc(task: typeof tasksTable.$inferSelect, actorAdminId: number | null): Promise<number> {
  const p = (task.autoParams ?? {}) as { genError?: string; forContractId?: number; docKind?: string; dateTo?: string };
  if (task.contractId != null || !p.genError) throw new Error("Документ уже створено");
  const kind = String(p.docKind ?? "");
  if (kind !== ZASW_KIND && kind !== WYPOW_KIND && kind !== WYPOW_FIRMA_KIND) throw new Error("Невідомий вид документа");
  const [c] = p.forContractId ? await db.select().from(contractsTable).where(eq(contractsTable.id, Number(p.forContractId))) : [];
  if (!c) throw new Error("Умову не знайдено");
  const [worker] = await db.select({ id: workersTable.id, fullName: workersTable.fullName }).from(workersTable).where(eq(workersTable.id, c.workerId));
  if (!worker) throw new Error("Працівника не знайдено");
  // zaświadczenie — на кінець умови, яким він є ЗАРАЗ (дату звільнення могли виправити); wypowiedzenie — на дату задачі
  const dateTo = kind === ZASW_KIND ? dateStr(c.dateTo) : (p.dateTo ?? null);
  if (!dateTo) throw new Error("Немає дати документа");
  const tpl = await pickEventTemplate(kind, c.factoryId, c.companyId ?? null);
  if (!tpl) throw new Error("Немає активного шаблону цього документа в бібліотеці");
  const warn = await internalNameWarning(tpl, c.factoryId).catch(() => null);
  // захоплення задачі одним UPDATE: два одночасні «Створити ще раз» не роблять двох документів (ревʼю codex).
  // genError лишається до успіху, а захоплення має строк 10 хв: процес, що впав посеред генерації, не лишає
  // задачу назавжди «уже створюється» (і нічний синк її тримає, бо genError на місці)
  const [claimed] = await db.update(tasksTable).set({ autoParams: sql`${tasksTable.autoParams} || jsonb_build_object('genRetryAt', now()::timestamp::text)`, updatedAt: new Date() })
    .where(and(eq(tasksTable.id, task.id), isNull(tasksTable.contractId), sql`${tasksTable.autoParams} ? 'genError'`,
      sql`(not (${tasksTable.autoParams} ? 'genRetryAt') or (${tasksTable.autoParams}->>'genRetryAt')::timestamp < now()::timestamp - interval '10 minutes')`)).returning({ id: tasksTable.id });
  if (!claimed) throw new Error("Документ уже створюється або створений — оновіть задачу");
  try {
    const { docId, stamped } = await generateEventDoc({ kind, contract: c, worker, dateTo, stamp: kind !== WYPOW_KIND, actorAdminId, tpl });
    await db.update(tasksTable).set({
      contractId: docId, description: warn,
      autoParams: sql`(${tasksTable.autoParams} - 'genError' - 'genRetryAt') || ${JSON.stringify({ contractId: docId, stamped, dateTo })}::jsonb`, updatedAt: new Date(),
    }).where(eq(tasksTable.id, task.id));
    if (kind !== ZASW_KIND) await db.update(contractsTable).set({ terminationDocId: docId }).where(and(eq(contractsTable.id, c.id), isNull(contractsTable.terminationDocId)));
    return docId;
  } catch (e: any) {
    const reason = String(e?.message ?? e ?? "невідома помилка").slice(0, 300);
    await markDocFailed(task.id, reason, warn).catch(() => {});
    throw new Error(`Документ знову не створився: ${reason}`);
  }
}

// При звільненні: для кожної підписаної факторі-умови працівника, що закінчилась не давніше LOOKBACK_DAYS
// (у т.ч. щойно закритої датою звільнення) — zaświadczenie; для умов, закритих РАНІШЕ їхнього кінця
// (earlyContractIds з fireWorker: date_to було порожнє або пізніше за дату) — ще wypowiedzenie.
// opts.factoryId — виповідзення по фабриці: лише умови цієї фабрики.
export async function issueTerminationDocs(worker: { id: number; fullName: string }, fireDate: string, earlyContractIds: number[], actorAdminId: number | null, opts: { factoryId?: number } = {}): Promise<{ zaswiadczenie: number; wypowiedzenie: number }> {
  const stats = { zaswiadczenie: 0, wypowiedzenie: 0 };
  const rows = await db.select().from(contractsTable).where(and(
    eq(contractsTable.workerId, worker.id), eq(contractsTable.status, "signed"), isNotNull(contractsTable.factoryId), isNotNull(contractsTable.dateTo),
    opts.factoryId != null ? eq(contractsTable.factoryId, opts.factoryId) : sql`true`,
    gte(contractsTable.dateTo, addDaysStr(fireDate, -LOOKBACK_DAYS)), lte(contractsTable.dateTo, fireDate)));
  const events = await eventContractIds(rows.map(r => r.id));
  for (const c of rows) {
    if (events.has(c.id)) continue;
    if (await issueEventDoc({ kind: ZASW_KIND, contract: c, worker, dateTo: dateStr(c.dateTo)!, stamp: true, actorAdminId,
      title: `Zaświadczenie o zatrudnieniu — надіслати на підпис: ${worker.fullName}`, checklistFirst: "Переглянути zaświadczenie (PDF у задачі, печатка фірми вже стоїть)" })) stats.zaswiadczenie++;
    if (earlyContractIds.includes(c.id) && c.terminationDocId == null && await issueEventDoc({ kind: WYPOW_KIND, contract: c, worker, dateTo: fireDate, stamp: false, actorAdminId,
      title: `Wypowiedzenie umowy zlecenia (від працівника) — надіслати на підпис: ${worker.fullName}`, checklistFirst: "Переглянути wypowiedzenie (PDF у задачі; підписує працівник)" })) stats.wypowiedzenie++;
  }
  return stats;
}

// ── Аннекс на продовження умови: документ на підпис одразу; після підпису date_to оригіналу
//    подовжується (finalizeContractSignature за DATA_EXTENDS_CONTRACT) ─────────────────────
/** rate — кампанія продовження (#91): аннекс шаблону kind=aneks_stawka з новою ставкою з дати rate.from. */
export async function createContractAnnex(contractId: number, newDateTo: string, adminId: number | null,
  rate?: { value: number; from: string }): Promise<typeof contractsTable.$inferSelect & { link: string | null; notified: boolean }> {
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!c) throw new Error("Умову не знайдено");
  if (c.status !== "signed" || c.factoryId == null) throw new Error("Аннекс можна зробити лише до підписаної умови на фабрику");
  if ((await eventContractIds([c.id])).has(c.id)) throw new Error("Це подієвий документ (zaświadczenie/wypowiedzenie/aneks), а не умова — аннекс робиться до самої умови");
  const [wk] = await db.select({ isActive: workersTable.isActive }).from(workersTable).where(eq(workersTable.id, c.workerId));
  if (!wk?.isActive) throw new Error("Працівник звільнений — аннекс неможливий");
  const curTo = dateStr(c.dateTo);
  if (curTo && newDateTo <= curTo) throw new Error(`Нова дата має бути пізніша за поточний кінець умови (${curTo})`);
  const [pending] = await db.select({ id: contractsTable.id }).from(contractsTable).where(and(
    eq(contractsTable.workerId, c.workerId), sql`${contractsTable.data}->>${DATA_EXTENDS_CONTRACT} = ${String(c.id)}`,
    inArray(contractsTable.status, ["draft", "pending_approval", "approved", "sent", "viewed", "worker_signed"]))).limit(1);
  if (pending) throw new Error("Аннекс до цієї умови вже надіслано на підпис — дочекайтесь підпису або скасуйте його");
  const tpl = await pickEventTemplate(rate ? ANEKS_RATE_KIND : ANEKS_KIND, c.factoryId, c.companyId ?? null);
  if (!tpl) throw new Error(rate ? "Немає активного шаблону «Aneks — przedłużenie i stawka» у бібліотеці" : "Немає активного шаблону «Aneks» у бібліотеці");
  const doc = await generateContract({
    workerId: c.workerId, factoryId: c.factoryId, companyId: c.companyId ?? null, templateIds: [tpl.id],
    dateFrom: dateStr(c.dateFrom), dateTo: newDateTo, allowUnverified: true,
    extraData: {
      // «aneks do umowy zawartej dnia …» — дата укладення з самої умови (виправлена офісом), інакше початок праці
      "Data zawarcia umowy": ((c.data ?? {}) as Record<string, string>)["Data zawarcia umowy"] || (dateStr(c.dateFrom) ?? ""),
      "Poprzednia data zakończenia": curTo ?? "",
      ...(rate ? { "Nowa stawka": `${rate.value.toFixed(2).replace(".", ",")} zł`, "Data nowej stawki": rate.from } : {}),
      // маркери — тим самим INSERT, що й документ: збій між генерацією й окремим UPDATE лишав би аннекс без
      // привʼязки, і повторний запуск кампанії зробив би другий
      [DATA_AUTO_FINALIZE]: "1", [DATA_EXTENDS_CONTRACT]: String(c.id),
    },
  });
  await stampDraftWithCompany(doc.id, adminId); // печатка фірми одразу (як zaświadczenie) → approved
  const r = await sendContractForSignature(doc.id, adminId, { bundle: false });
  const [fresh] = await db.select().from(contractsTable).where(eq(contractsTable.id, doc.id));
  logger.info({ annexId: doc.id, contractId, newDateTo, adminId, notified: r.notified }, "contract annex sent for signature");
  return { ...fresh!, link: r.link, notified: r.notified };
}

// Відкриті задачі contract_end для працівника — закриваються синком taskAutoRules (кандидат зник),
// тут лише для дії «звільнити» з задачі: перевірити, що умова ще та сама.
export async function contractEndTaskContract(taskContractId: number | null) {
  if (!taskContractId) return null;
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, taskContractId));
  return c ?? null;
}
export { OPEN_STATUSES };
