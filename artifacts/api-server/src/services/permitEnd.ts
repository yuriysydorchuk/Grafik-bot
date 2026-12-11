// Анулювання дозволу на працю після звільнення (08.12.2026, рішення власника): у кого в профілі є чинне
// oświadczenie o powierzeniu wykonywania pracy або zezwolenie na pracę typ A — одразу після звільнення
// (і після виходу з фірми при виповідзенні по фабриці) виконавцю правила permit_end ставиться задача
// «Анулювати …» на КОЖЕН такий документ, строк — день звільнення. Задача закривається лише вручну
// (підтвердження з уряду система не бачить); нічний синк тримає її, поки документ є в профілі.
// Документ, анульований один раз (задача виконана), повторно не просимо: повернений працівник отримує
// нове oświadczenie = новий рядок документа.
import { db, tasksTable, workerDocumentsTable, documentTypesTable, companiesTable, taskAutoRulesTable, workersTable, type Worker, type Task } from "@workspace/db";
import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { createTask, resolveAssignee, loadTaskSettings, warsawToday, OPEN_STATUSES } from "./tasks";
import { dateStr } from "./taskUtils";
import { defaultChecklist } from "./taskResolve";

/** Типи документів, які роботодавець анулює в уряді, коли людина перестає в нього працювати. */
export const PERMIT_END_CODES = ["oswiadczenie", "zezwolenie_a"];
const SHORT: Record<string, string> = { oswiadczenie: "oświadczenie", zezwolenie_a: "zezwolenie na pracę" };
export const PERMIT_END_SOURCE = "auto:permit_end";

const fmtDate = (d: string) => d.split("-").reverse().join(".");
type Flags = { notStarted?: boolean; factoryEnd?: boolean };
type DocRow = { typeName: string; number: string | null; validFrom: string | null; expiresAt: string | null; company: string | null };

function describe(d: DocRow, endDate: string, f: Flags): string {
  const lines = [`${f.factoryEnd ? "Останній день у фірмі" : "Дата звільнення"}: ${fmtDate(endDate)}`, `Документ: ${d.typeName}${d.number ? ` № ${d.number}` : ""}`];
  if (d.company) lines.push(`Фірма: ${d.company}`);
  if (d.validFrom || d.expiresAt) lines.push(`Дійсний: ${d.validFrom ? `від ${fmtDate(d.validFrom)} ` : ""}${d.expiresAt ? `до ${fmtDate(d.expiresAt)}` : "без строку"}`);
  // «⚠ » — важливий рядок, веб показує його виділено (TaskDescription)
  if (f.notStarted) lines.push("⚠ Не приступив до роботи — зголосити niepodjęcie pracy.");
  if (!d.company) lines.push("⚠ У документі не вказано фірму — перевірте, на кого він виданий.");
  return lines.join("\n");
}

// людину могли повернути («звільнили помилково»), поки йшов фоновий ланцюжок — тоді задач не ставимо
const stillFired = async (workerId: number) => !(await db.select({ a: workersTable.isActive }).from(workersTable).where(eq(workersTable.id, workerId)))[0]?.a;
const dueFor = (endDate: string) => (endDate > warsawToday() ? endDate : warsawToday()); // «одразу»: звільнення заднім числом — на сьогодні

const ruleEnabled = async () => (await db.select({ e: taskAutoRulesTable.enabled }).from(taskAutoRulesTable).where(eq(taskAutoRulesTable.code, "permit_end")))[0]?.e ?? true;

/**
 * Задачі «анулювати дозвіл» на чинні на дату звільнення документи людини.
 * `companyIds` — виповідзення по фабриці: лише документи цих фірм (людина з них іде) і документи без фірми;
 * без нього (повне звільнення) — усі.
 */
export async function startPermitEndTasks(worker: Worker, endDate: string, actorAdminId: number | null, opts: Flags & { companyIds?: number[] } = {}): Promise<number> {
  if (opts.companyIds && !opts.companyIds.length) return 0;
  if (!(await ruleEnabled())) return 0;
  const fullFire = !opts.factoryEnd; // вихід з однієї фабрики — людина лишається активною
  if (fullFire && !(await stillFired(worker.id))) return 0;
  // звільнення датою до запуску модуля задач — історія, як і ZWUA (taskLegacy)
  const legacyBefore = (await loadTaskSettings()).legacyBefore;
  if (legacyBefore && endDate < legacyBefore) return 0;
  const docs = (await db.select({ d: workerDocumentsTable, code: documentTypesTable.code, typeName: documentTypesTable.name })
    .from(workerDocumentsTable).innerJoin(documentTypesTable, eq(workerDocumentsTable.docTypeId, documentTypesTable.id))
    .where(and(eq(workerDocumentsTable.workerId, worker.id), inArray(documentTypesTable.code, PERMIT_END_CODES), eq(workerDocumentsTable.status, "present"),
      or(isNull(workerDocumentsTable.expiresAt), gte(workerDocumentsTable.expiresAt, endDate)))))
    // справа без позитивного рішення — дозволу ще немає, анулювати нічого
    .filter(x => !x.d.caseStatus || x.d.caseStatus === "decision_positive")
    .filter(x => !opts.companyIds || x.d.employerCompanyId == null || opts.companyIds.includes(x.d.employerCompanyId));
  if (!docs.length) return 0;
  const coIds = [...new Set(docs.map(x => x.d.employerCompanyId).filter((c): c is number => c != null))];
  const coName = new Map((coIds.length ? await db.select({ id: companiesTable.id, name: companiesTable.name }).from(companiesTable).where(inArray(companiesTable.id, coIds)) : []).map(c => [c.id, c.name]));
  const due = dueFor(endDate);
  let n = 0;
  for (const { d, code: rawCode, typeName } of docs) {
    const code = rawCode ?? "";
    const key = `permit_end:${d.id}`;
    const [ex] = await db.select({ id: tasksTable.id, status: tasksTable.status }).from(tasksTable).where(eq(tasksTable.sourceKey, key));
    if (ex && (ex.status === "done" || (OPEN_STATUSES as readonly string[]).includes(ex.status))) continue; // уже анульовано / уже просимо
    // скасована задача тримає unique source_key — звільняємо його (як hireRegistration / startZwuaOnly)
    if (ex) await db.update(tasksTable).set({ sourceKey: `${key}:${ex.id}` }).where(eq(tasksTable.id, ex.id));
    const company = d.employerCompanyId != null ? (coName.get(d.employerCompanyId) ?? `фірма #${d.employerCompanyId}`) : null;
    const flags: Flags = { ...(opts.notStarted ? { notStarted: true } : {}), ...(opts.factoryEnd ? { factoryEnd: true } : {}) };
    const autoParams = { workerName: worker.fullName, fireDate: endDate, docTypeCode: code, ...(d.employerCompanyId != null ? { companyId: d.employerCompanyId } : {}), ...flags };
    let created: Task;
    try {
      created = await createTask({
        kind: "task", title: `Анулювати ${SHORT[code] ?? typeName}${company ? ` (${company})` : ""}: ${worker.fullName}`,
        description: describe({ typeName, number: d.number, validFrom: dateStr(d.validFrom), expiresAt: dateStr(d.expiresAt), company }, endDate, flags),
        priority: "high", dueAt: due, assigneeAdminId: await resolveAssignee({ factoryId: null, ruleCode: "permit_end" }),
        workerId: worker.id, factoryId: worker.factoryId, documentId: d.id, source: PERMIT_END_SOURCE, sourceKey: key, autoParams,
        checklist: defaultChecklist("permit_end", autoParams),
      }, actorAdminId);
    } catch (e: any) {
      // паралельний виклик (два виходи з фабрик, звільнення + крон) уже створив задачу на цей документ
      if (e?.code === "23505" || e?.cause?.code === "23505") continue;
      throw e;
    }
    // відкат «звільнили помилково» міг пройти між перевіркою і створенням — прибираємо щойно створену (як ZWUA)
    if (fullFire && !(await stillFired(worker.id))) {
      await db.update(tasksTable).set({ status: "cancelled", completedAt: new Date(), resolutionNote: "звільнення скасовано (помилкове)", sourceKey: sql`${tasksTable.sourceKey} || ':undone:' || ${tasksTable.id}::text`, updatedAt: new Date() }).where(eq(tasksTable.id, created.id));
      return n;
    }
    n++;
  }
  return n;
}

/** Дату звільнення виправлено (workerFire.changeFireDate): відкриті задачі несуть стару дату в описі. */
export async function refreshPermitEndTasks(workerId: number, fireDate: string): Promise<number> {
  const open = await db.select().from(tasksTable).where(and(eq(tasksTable.workerId, workerId), eq(tasksTable.source, PERMIT_END_SOURCE), inArray(tasksTable.status, OPEN_STATUSES)));
  let n = 0;
  for (const t of open) {
    const p = (t.autoParams ?? {}) as Flags & { fireDate?: string };
    if (p.factoryEnd || p.fireDate === fireDate || !t.documentId) continue; // вихід з однієї фірми має власну дату
    const [x] = await db.select({ d: workerDocumentsTable, typeName: documentTypesTable.name, company: companiesTable.name })
      .from(workerDocumentsTable).innerJoin(documentTypesTable, eq(workerDocumentsTable.docTypeId, documentTypesTable.id))
      .leftJoin(companiesTable, eq(workerDocumentsTable.employerCompanyId, companiesTable.id)).where(eq(workerDocumentsTable.id, t.documentId));
    if (!x) continue;
    const description = describe({ typeName: x.typeName, number: x.d.number, validFrom: dateStr(x.d.validFrom), expiresAt: dateStr(x.d.expiresAt), company: x.company }, fireDate, p);
    await db.update(tasksTable).set({ description, dueAt: dueFor(fireDate), autoParams: { ...(t.autoParams ?? {}), fireDate }, updatedAt: new Date() }).where(eq(tasksTable.id, t.id));
    n++;
  }
  // за новою датою чинним міг стати документ, на який задачі ще нема (уже відкриті й виконані — пропускаються)
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (w && !w.isActive) await startPermitEndTasks(w, fireDate, null);
  return n;
}

/** Нічний синк (taskAutoRules): задача живе, поки її документ є в профілі (у будь-якому статусі — закриває лише офіс); документ видалили — причина зникла. */
export async function openPermitEndTasksStillPending(): Promise<Task[]> {
  const open = await db.select().from(tasksTable).where(and(eq(tasksTable.source, PERMIT_END_SOURCE), inArray(tasksTable.status, OPEN_STATUSES)));
  const docIds = open.map(t => t.documentId).filter((x): x is number => x != null);
  const alive = new Set(docIds.length ? (await db.select({ id: workerDocumentsTable.id }).from(workerDocumentsTable).where(inArray(workerDocumentsTable.id, docIds))).map(r => r.id) : []);
  return open.filter(t => t.sourceKey && t.documentId != null && alive.has(t.documentId));
}
