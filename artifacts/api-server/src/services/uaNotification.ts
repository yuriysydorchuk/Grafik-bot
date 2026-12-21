// Ланцюжок powiadomienie для громадян України (правило задач `ua_notification`, 08.09.2026).
// Джерело — обовʼязок движка легальності obligation.ua_notification (7 днів від першого
// робочого дня, services/legality.ts). Дві ступені, обидві — ГРУПОВІ задачі (одна на
// виконавця, список людей в autoParams.workers):
//   1) графіковій фабрики (→ відповідальний → фолбек правила → головний) на
//      stage1Days-й день роботи: «нові люди чекають на powiadomienie», кнопки
//      «Вислати» по людині / «Вислати всіх» → людина переходить у ступінь 2,
//      АБО графікова подає сама прямо з цієї задачі (22.10.2026): ті самі картка PSZ-PPWPU,
//      «Подано», робот praca.gov.pl і «Додати підтвердження», що й у ступені 2;
//   2) виконавцю ступеня 2 (params.stage2AdminId → фолбек правила → головний):
//      по кожній людині кроки «дані зібрано» (авто з анкети/профілю), «подано на
//      praca.gov.pl» (руками або авто після завантаження), «підтвердження внесено»
//      (авто, коли документ powiadomienie_ua зʼявився); картка даних для форми
//      PSZ-PPWPU з копіюванням і завантаження PDF підтвердження прямо з задачі.
// Людина зникає зі списків, щойно обовʼязок виконано (документ у профілі) або профіль
// неактивний; порожній список → задача auto_resolved. Нічний syncUaNotificationTasks
// + миттєвий виклик після дій (send/upload).
import { countryNamePl } from "../lib/countries";
import {
  db, tasksTable, workersTable, workerLegalityTable, workerDocumentsTable, documentTypesTable, factoriesTable, companiesTable,
  positionsTable, workerQuestionnairesTable, contractsTable, taskAutoRulesTable,
  type Task,
} from "@workspace/db";
import { and, desc, eq, gte, inArray, isNull, like, or, sql } from "drizzle-orm";
import { createTask, logTaskEvent, resolveAssignee, priorityForDays, warsawToday, diffDays, dateStr, fmtDate, mdEsc, mainAdminId, adminName, taskPanelUrl, loadTaskSettings, OPEN_STATUSES, type TaskPriority } from "./tasks";
import { loadLegacyWorkerIds } from "./taskLegacy";
import { normalizeChecklist } from "./taskUtils";
import { loadLeadDays } from "./legalityRecompute";
import { documentChanged } from "./documentEvents";
import { notifyAdminById } from "../bot/notify";
import { logger } from "../lib/logger";
import { houseWithFlat } from "../lib/questionnaireRules";

export const UA_RULE = "ua_notification";
export const UA_SOURCE = `auto:${UA_RULE}`;
const DOC_CODE = "powiadomienie_ua";
const OBL_CODE = "obligation.ua_notification";

export interface UaRuleParams { stage1Days: number; stage2AdminId: number | null }
// stage1Days = 1: людина в списку з ПЕРШОГО робочого дня (рішення власника 08.10.2026; до того 3)
export const UA_PARAMS_DEFAULT: UaRuleParams = { stage1Days: 1, stage2AdminId: null };

export interface UaWorker {
  id: number; name: string; factoryId: number | null; factoryName: string | null;
  // фірма-роботодавець (20.09.2026: обовʼязок по КОЖНІЙ фірмі — людина на Bimiz+Agram має два
  // powiadomienia; рядок списку = працівник×фірма, ключ uaKey). null — старі записи/без фірми.
  companyId?: number | null; companyName?: string | null;
  start: string | null;        // перший робочий день (точка відліку)
  dueAt: string;               // строк подачі (start + 7 з правила легальності)
  sentAt?: string | null;      // ступінь 1 → 2 (ISO)
  sentBy?: number | null;
  submittedAt?: string | null; // «подано» відмічено руками (ISO) — до появи документа
  fired?: boolean;             // звільнений, але обовʼязок повідомити лишається (29.10.2026)
}
export interface UaParams { grouped: true; stage: 1 | 2; workers: UaWorker[]; count: number; workerNames: string[] }

export async function loadUaRule(): Promise<{ enabled: boolean; params: UaRuleParams; fallbackAdminId: number | null }> {
  const [r] = await db.select().from(taskAutoRulesTable).where(eq(taskAutoRulesTable.code, UA_RULE));
  const p = (r?.params ?? {}) as Partial<UaRuleParams>;
  return { enabled: r?.enabled ?? true, fallbackAdminId: r?.fallbackAdminId ?? null, params: { stage1Days: Math.max(1, Number(p.stage1Days ?? UA_PARAMS_DEFAULT.stage1Days) || UA_PARAMS_DEFAULT.stage1Days), stage2AdminId: p.stage2AdminId ?? null } };
}

const isUa = (t: Task) => t.source === UA_SOURCE;
const paramsOf = (t: Task): UaParams => {
  const p = (t.autoParams ?? {}) as Partial<UaParams>;
  return { grouped: true, stage: (p.stage === 2 ? 2 : 1), workers: Array.isArray(p.workers) ? (p.workers as UaWorker[]) : [], count: p.workers?.length ?? 0, workerNames: [] };
};
// заголовок рахує ЛЮДЕЙ (рядків може бути більше — по фірмі)
const titleFor = (stage: 1 | 2, n: number) => stage === 1 ? `Powiadomienie: ${n} ${n === 1 ? "нова людина чекає" : "нових людей чекають"} на подачу` : `Подати powiadomienie: ${n} ${n === 1 ? "особа" : "осіб"}`;
const distinctWorkers = (ws: UaWorker[]) => new Set(ws.map(w => w.id)).size;
// ключ рядка списку: працівник × фірма
export const uaKey = (w: { id: number; companyId?: number | null }) => `${w.id}:${w.companyId ?? 0}`;
const withCo = (w: UaWorker) => `${mdEsc(w.name)}${w.companyName ? ` (${mdEsc(w.companyName)})` : ""}`;

interface PendingObl { workerId: number; companyId: number | null; companyName: string | null; dueAt: string; start: string | null; fired: boolean; factoryId: number | null; factoryName: string | null }
// Звільнення обовʼязок НЕ знімає: powiadomienie подається за фактом початку праці, навіть якщо людина
// вже пішла (Влада не бачила звільнених у списку — 29.10.2026). Беремо звільнених за останні
// FIRED_WINDOW_DAYS днів; давніші — історія, не ретроактивно.
const FIRED_WINDOW_DAYS = 60;
async function pendingObligations(today: string): Promise<Map<string, PendingObl>> {
  const firedFrom = new Date(`${addDays(today, -FIRED_WINDOW_DAYS)}T00:00:00`);
  const rows = await db.select({ workerId: workerLegalityTable.workerId, obligations: workerLegalityTable.obligations, isActive: workersTable.isActive })
    .from(workerLegalityTable).innerJoin(workersTable, eq(workerLegalityTable.workerId, workersTable.id))
    .where(or(eq(workersTable.isActive, true), and(eq(workersTable.isActive, false), eq(workersTable.doNotHire, false), gte(workersTable.firedAt, firedFrom))));
  const out = new Map<string, PendingObl>();
  // «старі» без документів/умов (додані до запуску модуля) — не ретроактивно (taskLegacy.ts)
  const legacy = await loadLegacyWorkerIds(rows.map(r => r.workerId), (await loadTaskSettings()).legacyBefore);
  for (const r of rows) {
    if (legacy.has(r.workerId)) continue;
    for (const o of (r.obligations ?? []) as { code: string; dueAt: string; satisfied?: boolean; params?: Record<string, unknown> }[]) {
      if (o.code !== OBL_CODE || o.satisfied) continue;
      const dueAt = String(o.dueAt).slice(0, 10);
      const days = typeof o.params?.days === "number" ? (o.params.days as number) : 7;
      const companyId = o.params?.companyId != null ? Number(o.params.companyId) : null;
      const companyName = typeof o.params?.company === "string" ? (o.params.company as string) : null;
      // фабрика роботодавця з обовʼязку (#44: фірма з явок/умови поза профілем) — рядок задачі й виконавець по НІЙ, не по основній
      const factoryId = o.params?.factoryId != null ? Number(o.params.factoryId) : null;
      const factoryName = typeof o.params?.factory === "string" ? (o.params.factory as string) : null;
      const p: PendingObl = { workerId: r.workerId, companyId, companyName, dueAt, start: dueAt ? addDays(dueAt, -days) : null, fired: !r.isActive, factoryId, factoryName };
      out.set(uaKey({ id: r.workerId, companyId }), p);
    }
  }
  void today;
  return out;
}
function addDays(d: string, n: number): string { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }

async function writeTask(t: Task, workers: UaWorker[], today: string, ld: { urgent: number; warn: number }): Promise<void> {
  const p = paramsOf(t);
  if (!workers.length) {
    await db.update(tasksTable).set({ status: "auto_resolved", completedAt: new Date(), resolutionNote: "усі повідомлення подано (перевірка системи)", autoParams: { ...p, workers: [], count: 0, workerNames: [] }, updatedAt: new Date() }).where(eq(tasksTable.id, t.id));
    await logTaskEvent(t.id, "auto_resolved", null);
    return;
  }
  const dueAt = workers.map(w => w.dueAt).sort()[0]!;
  const minLeft = diffDays(dueAt, today);
  const priority: TaskPriority = minLeft < 0 ? "urgent" : priorityForDays(minLeft, ld.urgent, ld.warn);
  const title = titleFor(p.stage, distinctWorkers(workers));
  await db.update(tasksTable).set({ title, dueAt, priority, autoParams: { ...p, workers, count: workers.length, workerNames: [...new Set(workers.map(w => w.name))].slice(0, 15) }, updatedAt: new Date() }).where(eq(tasksTable.id, t.id));
  if (t.priority !== priority) await logTaskEvent(t.id, "priority", null, { from: t.priority, to: priority });
}

async function openUaTasks(): Promise<Task[]> {
  return db.select().from(tasksTable).where(and(eq(tasksTable.source, UA_SOURCE), inArray(tasksTable.status, OPEN_STATUSES)));
}

async function stage2Assignee(rule: Awaited<ReturnType<typeof loadUaRule>>): Promise<number | null> {
  return rule.params.stage2AdminId ?? rule.fallbackAdminId ?? (await mainAdminId());
}

// Створити/доповнити задачу ступеня для виконавця. Повертає задачу.
// Відкрита задача ступеня для виконавця — за ПРЕФІКСОМ ключа `ua<ступінь>:<виконавець>`. Ключ нової
// задачі отримує часовий суфікс: source_key має глобальний unique-індекс (tasks_source_key_uq), і
// після закриття задачі (done «усіх вислано» / cancelled) повторна вставка з тим самим ключем
// падала duplicate key → весь синк мовчав з 18.09.2026, нові люди в задачу не потрапляли.
const stageKeyPrefix = (stage: 1 | 2, assigneeId: number | null) => `ua${stage}:${assigneeId ?? 0}`;
async function openStageTask(stage: 1 | 2, assigneeId: number | null): Promise<Task | undefined> {
  const key = stageKeyPrefix(stage, assigneeId);
  const [ex] = await db.select().from(tasksTable)
    .where(and(eq(tasksTable.source, UA_SOURCE), inArray(tasksTable.status, OPEN_STATUSES), or(eq(tasksTable.sourceKey, key), like(tasksTable.sourceKey, `${key}:%`))))
    .orderBy(desc(tasksTable.id)).limit(1);
  return ex;
}

async function upsertStageTask(stage: 1 | 2, assigneeId: number | null, add: UaWorker[], today: string, ld: { urgent: number; warn: number }, actorAdminId: number | null): Promise<Task> {
  const key = `${stageKeyPrefix(stage, assigneeId)}:${Date.now().toString(36)}`;
  const ex = await openStageTask(stage, assigneeId);
  if (ex) {
    const cur = paramsOf(ex).workers;
    const merged = [...cur.filter(w => !add.some(a => uaKey(a) === uaKey(w))), ...add];
    await writeTask(ex, merged, today, ld);
    const [fresh] = await db.select().from(tasksTable).where(eq(tasksTable.id, ex.id));
    return fresh!;
  }
  const dueAt = add.map(w => w.dueAt).sort()[0]!;
  const minLeft = diffDays(dueAt, today);
  const checklist = stage === 1
    ? [{ id: "", text: "Вислати людей до powiadomienia або подати самостійно (кнопки нижче)", done: false, auto: "all_sent" }]
    : [{ id: "", text: "Зібрати дані по кожній людині (картка PSZ-PPWPU)", done: false, auto: "all_data" }, { id: "", text: "Подати повідомлення на praca.gov.pl по кожній людині", done: false, auto: "all_submitted" }, { id: "", text: "Завантажити підтвердження в профіль кожного", done: false, auto: "all_entered" }];
  const t = await createTask({
    kind: "task", title: titleFor(stage, distinctWorkers(add)), priority: minLeft < 0 ? "urgent" : priorityForDays(minLeft, ld.urgent, ld.warn), dueAt, assigneeAdminId: assigneeId,
    factoryId: stage === 1 && add.every(w => w.factoryId === add[0]!.factoryId) ? add[0]!.factoryId ?? null : null,
    source: UA_SOURCE, sourceKey: key, autoParams: { grouped: true, stage, workers: add, count: add.length, workerNames: [...new Set(add.map(w => w.name))].slice(0, 15) } satisfies UaParams,
    checklist: normalizeChecklist(checklist),
  }, actorAdminId);
  return t;
}

// Нічний/миттєвий синк: нові кандидати → ступінь 1; виконані/неактивні — геть зі списків.
export async function syncUaNotificationTasks(today = warsawToday()): Promise<{ created: number; updated: number; resolved: number }> {
  const rule = await loadUaRule();
  const stats = { created: 0, updated: 0, resolved: 0 };
  if (!rule.enabled) return stats;
  const ld = await loadLeadDays();
  const pending = await pendingObligations(today);
  const open = await openUaTasks();
  // 1) чистка списків: обовʼязок виконано / людина неактивна. Старі рядки без фірми
  //    (до 20.09.2026) матчимо на будь-який відкритий обовʼязок цієї людини й дописуємо фірму.
  const listed = new Set<string>();
  const findPending = (w: UaWorker): PendingObl | undefined => {
    if (w.companyId != null) return pending.get(uaKey(w));
    return pending.get(uaKey(w)) ?? [...pending.values()].find(p => p.workerId === w.id && !listed.has(uaKey({ id: p.workerId, companyId: p.companyId })));
  };
  // Людина, яка потрапила до фолбеку правила (у фабрики ще не було графікової/відповідальної), переїжджає до
  // виконавця фабрики, щойно його вказали (зголошення #75, 10.12.2026: люди Суші висіли в графікового Lublin).
  // Лише зі ступеня 1, лише ще не висланих і не відмічених «подано», і лише зі списку фолбеку — список,
  // який керівник свідомо передав людині, нічний синк не розбирає.
  const fallbackIds = new Set<number>([rule.fallbackAdminId, await mainAdminId()].filter((x): x is number => x != null));
  const factoryAssignee = new Map<number, number | null>();
  const moved = new Set<string>();
  const currentAssignee = async (factoryId: number | null): Promise<number | null> => {
    if (factoryId == null) return null;
    if (!factoryAssignee.has(factoryId)) factoryAssignee.set(factoryId, await resolveAssignee({ factoryId, ruleCode: UA_RULE, useScheduler: true }));
    return factoryAssignee.get(factoryId)!;
  };
  for (const t of open) {
    const cur = paramsOf(t).workers;
    const keep: UaWorker[] = [];
    // задача фолбеку = створена для фолбеку (ключ ua1:<id>) і досі в нього; передану людиною
    // (#72, виконавець ≠ адмін ключа) синк не розбирає — її свідомо віддали
    const keyAdmin = Number(/^ua1:(\d+)/.exec(t.sourceKey ?? "")?.[1] ?? NaN);
    const fromFallback = paramsOf(t).stage === 1 && t.assigneeAdminId != null && t.assigneeAdminId === keyAdmin && fallbackIds.has(t.assigneeAdminId);
    for (const w of cur) {
      const p = findPending(w);
      if (!p) continue;
      if (fromFallback && !w.sentAt && !w.submittedAt) {
        const now = await currentAssignee(p.factoryId ?? w.factoryId);
        if (now != null && now !== t.assigneeAdminId && !fallbackIds.has(now)) { moved.add(uaKey({ id: w.id, companyId: p.companyId })); continue; } // не в listed → крок 2 додасть до нового виконавця
      }
      const row: UaWorker = { ...w, companyId: p.companyId, companyName: p.companyName ?? w.companyName ?? null, dueAt: p.dueAt, start: p.start ?? w.start, fired: p.fired };
      keep.push(row); listed.add(uaKey(row));
    }
    const changed = keep.length !== cur.length || keep.some((w, i) => w.dueAt !== cur[i]?.dueAt || (w.companyId ?? null) !== (cur[i]?.companyId ?? null) || !!w.fired !== !!cur[i]?.fired);
    if (changed) { await writeTask(t, keep, today, ld); keep.length ? stats.updated++ : stats.resolved++; }
  }
  // 2) нові: stage1Days-й день роботи настав → у ступінь 1 виконавцю фабрики (рядок = людина×фірма).
  //    Строк минув ще до запуску модуля (settings.legacyBefore) — не ретроактивно: перший список (46 людей,
  //    09.09.2026) власник закрив вручну, повертати їх у «нові чекають» — шум; прострочення лишається видимим
  //    у профілі (notification_overdue). Гейт лише на НОВИХ кандидатів — чистку відкритих списків (ступінь 2)
  //    він не чіпає (ревʼю codex 08.10.2026). Повернений після звільнення має новий строк.
  const { legacyBefore } = await loadTaskSettings();
  const fresh = [...pending.values()].filter(p => !listed.has(uaKey({ id: p.workerId, companyId: p.companyId }))
    && (moved.has(uaKey({ id: p.workerId, companyId: p.companyId })) || !(legacyBefore && p.dueAt < legacyBefore))); // переїзд — не новий кандидат, гейт не застосовується
  if (!fresh.length) return stats;
  const ids = [...new Set(fresh.map(p => p.workerId))];
  const ws = await db.select({ id: workersTable.id, fullName: workersTable.fullName, factoryId: workersTable.factoryId, facName: factoriesTable.name })
    .from(workersTable).leftJoin(factoriesTable, eq(workersTable.factoryId, factoriesTable.id)).where(inArray(workersTable.id, ids));
  const byAssignee = new Map<number | null, UaWorker[]>();
  for (const o of fresh) {
    const w = ws.find(x => x.id === o.workerId);
    if (!w) continue;
    const start = o.start;
    if (start && addDays(start, rule.params.stage1Days - 1) > today) continue; // ще рано
    const factoryId = o.factoryId ?? w.factoryId, factoryName = o.factoryId != null ? o.factoryName : (w.facName ?? null);
    const assignee = await resolveAssignee({ factoryId, ruleCode: UA_RULE, useScheduler: true });
    const l = byAssignee.get(assignee) ?? [];
    l.push({ id: w.id, name: w.fullName, factoryId, factoryName, companyId: o.companyId, companyName: o.companyName, start, dueAt: o.dueAt, ...(o.fired ? { fired: true } : {}) });
    byAssignee.set(assignee, l);
  }
  for (const [assignee, list] of byAssignee) {
    const before = (await openStageTask(1, assignee)) ? 1 : 0;
    const t = await upsertStageTask(1, assignee, list, today, ld, null);
    if (before) stats.updated++; else {
      stats.created++;
      if (assignee) await notifyAdminById(assignee, "tasks", `🪪 *${mdEsc(t.title)}*\n${list.map(w => `• ${withCo(w)} · до ${fmtDate(w.dueAt)}`).join("\n")}`, { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "📨 Вислати всіх до powiadomienia", callback_data: `tska:ua_send_all:${t.id}` }, ...(taskPanelUrl() ? [{ text: "🔗 Відкрити", url: `${taskPanelUrl()}/tasks?task=${t.id}` }] : [])]] } }).catch(() => {});
    }
  }
  return stats;
}

// Вихід людини під сумнівом — зголошення #19: перший робочий день ставиться і з розісланої зміни БЕЗ
// відмітки явки, тож у списку ступеня 1 бувають люди, які на зміну так і не вийшли; подавати на них
// powiadomienie рано. Повертає тих, чий вихід ПІДТВЕРДЖЕНО: є явка (present) або день у файлі годин
// фабрики від дати початку рядка; або сумніватись нема в чому — жодної минулої розісланої зміни без
// явки (перший день вписано вручну / фабрика без графіку). «Вислати всіх» бере лише підтверджених.
// Повертає ключі uaKey (людина×фірма): рядок з companyId рахує лише явки на фабриках ЦІЄЇ фірми (#44),
// без companyId — усі фабрики. Для старих викликів у наборі є і голий workerId, якщо підтверджено хоч один його рядок.
export async function uaAttended(rows: { id: number; start?: string | null; companyId?: number | null }[], today = warsawToday()): Promise<Set<number | string>> {
  const ids = [...new Set(rows.map(r => r.id))];
  const out = new Set<number | string>();
  if (!ids.length) return out;
  const { scheduleEntriesTable, scheduleWeeksTable, factoryHoursTable, factoriesTable: facT } = await import("@workspace/db");
  const { entryDateStr } = await import("../lib/dates");
  // multi-firm фабрика (кілька наших фірм на одній) — явки там свої для будь-якої фірми рядка (ревʼю agy)
  const facCompany = new Map((await db.select({ id: facT.id, companyId: facT.companyId, multiFirm: facT.multiFirm }).from(facT)).map(f => [f.id, f.multiFirm ? null : f.companyId]));
  const ents = await db.select({ workerId: scheduleEntriesTable.workerId, factoryId: scheduleEntriesTable.factoryId, status: scheduleEntriesTable.status, sentAt: scheduleEntriesTable.sentAt, day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
    .from(scheduleEntriesTable).innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(inArray(scheduleEntriesTable.workerId, ids), inArray(scheduleEntriesTable.status, ["present", "scheduled", "absent"])));
  const fh = await db.select({ workerId: factoryHoursTable.workerId, factoryId: factoryHoursTable.factoryId, days: factoryHoursTable.days }).from(factoryHoursTable).where(inArray(factoryHoursTable.workerId, ids));
  for (const row of rows) {
    const key = uaKey(row);
    const from = (d: string) => !row.start || d >= row.start;
    // фабрика без фірми (multi-firm) — рахуємо як свою: краще зайвий сумнів, ніж хибне «вихід підтверджено» (ревʼю codex)
    const ownFactory = (fid: number | null) => row.companyId == null || fid == null || facCompany.get(fid) == null || facCompany.get(fid) === row.companyId;
    let present = false, doubt = false;
    for (const e of ents) {
      if (e.workerId !== row.id || !ownFactory(e.factoryId)) continue;
      const d = entryDateStr(String(e.weekStart), e.day);
      if (!from(d)) continue;
      if (e.status === "present") present = true;
      else if (e.status === "absent" || (e.sentAt && d < today)) doubt = true; // відмічена неявка або розіслана минула зміна без явки
    }
    for (const h of fh) {
      if (h.workerId !== row.id || !ownFactory(h.factoryId)) continue;
      for (const [d, v] of Object.entries((h.days ?? {}) as Record<string, number | Record<string, number>>)) {
        const hours = typeof v === "object" && v ? Object.values(v).reduce((s, x) => s + (Number(x) || 0), 0) : Number(v);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d) && hours > 0 && from(d)) present = true; // нуль годин — не вихід
      }
    }
    if (present || !doubt) { out.add(key); out.add(row.id); }
  }
  return out;
}

// Ступінь 1 → 2: вислати людину/всіх до powiadomienia. «Усіх» = лише з підтвердженим виходом
// (явка від дати початку); людину без явки можна вислати тільки поіменно — свідомо.
export async function uaSend(task: Task, workerId: number | null, actor: { adminId: number; name?: string | null }): Promise<string> {
  if (!isUa(task) || paramsOf(task).stage !== 1) throw new Error("Це не задача ступеня 1");
  const today = warsawToday();
  const rule = await loadUaRule();
  const ld = await loadLeadDays();
  const cur = paramsOf(task).workers;
  // «Вислати всіх» не бере тих, кого графікова вже подала сама («Подано» в ступені 1) — інакше ступінь 2
  // отримав би людину, яку вже подано (подвійна подача); такі лишаються тут до підтвердження
  const attended = workerId ? null : await uaAttended(cur);
  const move = workerId ? cur.filter(w => w.id === workerId) : cur.filter(w => !w.submittedAt && attended!.has(uaKey(w)));
  const heldBack = workerId ? 0 : cur.filter(w => !w.submittedAt && !attended!.has(uaKey(w))).length;
  if (!move.length) throw new Error(workerId ? "Людину в списку не знайдено" : heldBack ? `У списку лише люди без підтвердженого виходу (${heldBack}) — відмітьте явку в графіку або вишліть поіменно` : "Усіх у списку вже подано — лишилось додати підтвердження");
  const rest = cur.filter(w => !move.some(m => uaKey(m) === uaKey(w)));
  const stamped = move.map(w => ({ ...w, sentAt: new Date().toISOString(), sentBy: actor.adminId }));
  const to = await stage2Assignee(rule);
  const t2 = await upsertStageTask(2, to, stamped, today, ld, actor.adminId);
  if (rest.length) await writeTask(task, rest, today, ld);
  else {
    await db.update(tasksTable).set({ status: "done", completedAt: new Date(), completedById: actor.adminId, resolutionNote: `усіх вислано до powiadomienia → задача #${t2.id}`, autoParams: { ...paramsOf(task), workers: [], count: 0, workerNames: [] }, updatedAt: new Date() }).where(eq(tasksTable.id, task.id));
    await logTaskEvent(task.id, "status", actor.adminId, { to: "done", via: "ua_send_all" });
  }
  await logTaskEvent(t2.id, "comment", actor.adminId, { system: true, text: `${actor.name ?? "Офіс"} вислав(ла) до powiadomienia: ${stamped.map(w => w.name).join(", ")}` }).catch(() => {});
  if (to) await notifyAdminById(to, "tasks", `🪪 *Podać powiadomienie* — від ${mdEsc(actor.name ?? "офісу")}:\n${stamped.map(w => `• ${withCo(w)}${w.factoryName ? ` · ${mdEsc(w.factoryName)}` : ""} · до ${fmtDate(w.dueAt)}`).join("\n")}`,
    { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[...(taskPanelUrl() ? [{ text: "🔗 Відкрити задачу", url: `${taskPanelUrl()}/tasks?task=${t2.id}` }] : [])]] } }).catch(() => {});
  return workerId ? `${stamped[0]!.name} → задача «${t2.title}» (${await adminName(to)})` : `${stamped.length} ос. → задача «${t2.title}» (${await adminName(to)})${heldBack ? ` · без підтвердженого виходу лишилось: ${heldBack}` : ""}`;
}

// «Подано» руками (до появи підтвердження) — у ступені 2 або графіковою, що подає сама (ступінь 1).
// companyId — який саме рядок (людина×фірма); без нього — усі рядки людини.
export async function uaMarkSubmitted(task: Task, workerId: number, actor: { adminId: number }, companyId: number | null = null): Promise<string> {
  if (!isUa(task)) throw new Error("Це не задача powiadomienia");
  const cur = paramsOf(task).workers;
  // рядок = людина×фірма: з companyId — саме він; без — єдиний рядок людини (або старий без фірми);
  // кілька рядків без вказаної фірми — помилка, інакше toggle зачепив би обидві фірми
  const mine = cur.filter(x => x.id === workerId);
  const w = companyId != null ? mine.find(x => (x.companyId ?? null) === companyId) : mine.length === 1 ? mine[0] : mine.find(x => x.companyId == null);
  if (!w) throw new Error(mine.length > 1 ? "У людини кілька фірм — вкажіть фірму рядка" : "Людину в списку не знайдено");
  const hit = (x: UaWorker) => x === w;
  const next = cur.map(x => hit(x) ? { ...x, submittedAt: x.submittedAt ? null : new Date().toISOString() } : x);
  await db.update(tasksTable).set({ autoParams: { ...paramsOf(task), workers: next }, updatedAt: new Date() }).where(eq(tasksTable.id, task.id));
  void actor;
  const who = `${w.name}${w.companyName ? ` (${w.companyName})` : ""}`;
  return w.submittedAt ? `${who}: позначку «подано» знято` : `${who}: подано на praca.gov.pl — лишилось внести підтвердження`;
}

// Підтвердження (PDF/фото з praca.gov.pl) → документ powiadomienie_ua у профіль (present, verified,
// submitted_at) → перерахунок легальності → людина зникає зі списку (ступінь 2 або ступінь 1 — подала сама).
// companyId — фірма рядка (людина×фірма); документ отримує employer_company_id саме цієї фірми,
// інакше движок не зарахує його для другого роботодавця.
export async function uaUploadConfirmation(task: Task, workerId: number, file: { relPath: string; fileName: string; mime: string | null }, submittedAt: string | null, actor: { adminId: number }, companyId: number | null = null): Promise<string> {
  if (!isUa(task)) throw new Error("Це не задача powiadomienia");
  const rows = paramsOf(task).workers.filter(x => x.id === workerId);
  const w = rows.find(x => companyId == null || (x.companyId ?? null) === companyId);
  if (!w) throw new Error(companyId != null && rows.length ? "Цієї фірми немає в рядках людини — оновіть задачу" : "Людину в списку не знайдено");
  const { id: docId, typeName } = await uaInsertConfirmationDoc(workerId, file, submittedAt, actor, companyId ?? w.companyId ?? null);
  await logTaskEvent(task.id, "worker_upload", actor.adminId, { documentId: docId, title: `${typeName} — ${w.name}${w.companyName ? ` (${w.companyName})` : ""}` });
  await syncUaNotificationTasks().catch(() => {});
  return `${w.name}${w.companyName ? ` (${w.companyName})` : ""}: підтвердження внесено в профіль (${typeName})`;
}

// «Праця від» документа (valid_from) = дата початку праці з картки форми PSZ-PPWPU — та, яку офіс переносить
// на портал, — а не дата подання (#71: підтвердження із задачі писало дату подання і в «праця від», тож рядок
// профілю не збігався з умовою й першим днем). Дата невідома або пізніша за подання — лишається дата подання
// (робот теж не подає з початком у майбутньому); робот після вставки перезаписує поле датою зі своєї форми.
async function uaWorkStart(workerId: number, companyId: number | null, submitted: string): Promise<string> {
  try {
    const start = (await uaCard(workerId, companyId)).groups.flatMap(g => g.fields).find(f => f.key === "start")?.value ?? "";
    return /^\d{4}-\d{2}-\d{2}$/.test(start) && start <= submitted ? start : submitted;
  } catch { return submitted; }
}

// Сам документ powiadomienie_ua (present, verified, submitted_at) — спільний для задачі ступеня 2 і робота
// praca.gov.pl, запущеного з профілю без задачі (14.10.2026). Без companyId роботодавець = фірма профілю.
export async function uaInsertConfirmationDoc(workerId: number, file: { relPath: string; fileName: string; mime: string | null }, submittedAt: string | null, actor: { adminId: number }, companyId: number | null): Promise<{ id: number; typeName: string }> {
  const { ensureDocumentType } = await import("./workerDocuments");
  const ty = await ensureDocumentType(DOC_CODE);
  const [worker] = await db.select({ companyId: workersTable.companyId }).from(workersTable).where(eq(workersTable.id, workerId));
  const employerCompanyId = companyId ?? worker?.companyId ?? null;
  const sub = submittedAt && /^\d{4}-\d{2}-\d{2}$/.test(submittedAt) ? submittedAt : warsawToday();
  const [d] = await db.insert(workerDocumentsTable).values({
    workerId, docTypeId: ty.id, title: ty.name, status: "present", filePath: file.relPath, fileName: file.fileName, fileMime: file.mime,
    submittedAt: sub, validFrom: await uaWorkStart(workerId, employerCompanyId, sub), issuedAt: sub, employerCompanyId, source: "office", verifiedAt: new Date(), verifiedBy: actor.adminId,
  }).returning();
  await documentChanged({ id: d!.id, workerId }, "created", { adminId: actor.adminId });
  return { id: d!.id, typeName: ty.name };
}

// ── Контекст для «Як вирішити» ────────────────────────────────────────────────
export interface UaContextRow extends UaWorker {
  attended: boolean; // вихід підтверджено явкою (uaAttended) — без цього «Вислати всіх» людину не бере
  daysLeft: number; missing: string[]; docId: number | null; docFileUrl: string | null; nationality: string | null;
  steps: { data: boolean; submitted: boolean; entered: boolean };
}
export async function uaContext(task: Task): Promise<{ stage: 1 | 2; rows: UaContextRow[] }> {
  const p = paramsOf(task);
  const today = warsawToday();
  const ids = p.workers.map(w => w.id);
  const rows: UaContextRow[] = [];
  if (!ids.length) return { stage: p.stage, rows };
  const ty = (await db.select().from(documentTypesTable).where(eq(documentTypesTable.code, DOC_CODE)))[0];
  const docs = ty ? await db.select().from(workerDocumentsTable).where(and(inArray(workerDocumentsTable.workerId, ids), eq(workerDocumentsTable.docTypeId, ty.id))).orderBy(desc(workerDocumentsTable.id)) : [];
  const ws = await db.select().from(workersTable).where(inArray(workersTable.id, ids));
  // повернений після звільнення: powiadomienie з датою до повернення — з попереднього найму, не рахуємо
  // (дзеркало движка legality.ts fromThisHire; інакше картка показувала б «внесено» без кнопки завантаження)
  const restored = await (await import("./firstWorkDate")).restoredSince(ids);
  const fromThisHire = (d: { workerId: number; submittedAt: unknown; validFrom: unknown; issuedAt: unknown }) => {
    const r = restored.get(d.workerId); const at = dateStr(d.submittedAt) ?? dateStr(d.validFrom) ?? dateStr(d.issuedAt);
    return !r || !at || at >= r;
  };
  const attended = await uaAttended(p.workers);
  for (const w of p.workers) {
    // документ рахується для рядка лише коли виданий саме на його фірму (як у движку employerOk==="ok";
    // документ без фірми = «роботодавець невідомий», обовʼязок не закриває); старий рядок без фірми — будь-який
    const doc = docs.find(d => d.workerId === w.id && d.status !== "missing" && (w.companyId == null || d.employerCompanyId === w.companyId) && fromThisHire(d));
    const missing = (await uaCard(w.id, w.companyId ?? null)).missing; // обидві ступені: графікова теж може подати сама
    rows.push({ ...w, attended: attended.has(uaKey(w)), daysLeft: diffDays(w.dueAt, today), missing, docId: doc?.id ?? null, docFileUrl: doc?.filePath ? `/api/worker-documents/${doc.id}/file` : null, nationality: ws.find(x => x.id === w.id)?.nationality ?? null,
      steps: { data: !missing.length, submitted: !!w.submittedAt || !!doc, entered: !!doc } });
  }
  return { stage: p.stage, rows };
}

export function uaSatisfied(stage: 1 | 2, rows: UaContextRow[]): Set<string> {
  const s = new Set<string>();
  if (stage === 1 && rows.length === 0) s.add("all_sent");
  if (stage === 2 && rows.length && rows.every(r => r.steps.data)) s.add("all_data");
  if (stage === 2 && rows.length && rows.every(r => r.steps.submitted)) s.add("all_submitted");
  if (stage === 2 && rows.length && rows.every(r => r.steps.entered)) s.add("all_entered");
  return s;
}

// ── Картка для форми PSZ-PPWPU (praca.gov.pl) ─────────────────────────────────
export interface UaCardField { key: string; label: string; value: string; required?: boolean; source?: string }
export interface UaCard { workerId: number; name: string; groups: { title: string; fields: UaCardField[] }[]; missing: string[] }
// companyId — фірма-роботодавець для секції «Podmiot powierzający» (рядок людина×фірма);
// без нього — фірма профілю / фабрики, як раніше.
export async function uaCard(workerId: number, companyId: number | null = null): Promise<UaCard> {
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) throw new Error("Працівника не знайдено");
  const [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId));
  const [f] = w.factoryId ? await db.select().from(factoriesTable).where(eq(factoriesTable.id, w.factoryId)) : [undefined];
  const cid = companyId ?? w.companyId ?? (f?.multiFirm ? null : f?.companyId ?? null) ?? await (await import("./legalityRecompute")).contractCompanyOf(workerId, f?.id ?? null);
  const [c] = cid ? await db.select().from(companiesTable).where(eq(companiesTable.id, cid)) : [undefined];
  const posId = await (await import("./workerPositions")).positionForFactory(workerId, w.positionId, w.factoryId); // посада на фабриці (#12)
  const [pos] = posId ? await db.select().from(positionsTable).where(eq(positionsTable.id, posId)) : [undefined];
  const [contract] = await db.select().from(contractsTable).where(and(eq(contractsTable.workerId, workerId), w.factoryId ? eq(contractsTable.factoryId, w.factoryId) : isNull(contractsTable.factoryId), sql`${contractsTable.status} in ('signed','sent','viewed','worker_signed')`)).orderBy(desc(contractsTable.id)).limit(1);
  // посада, місце, клієнт і ставка — офіційні дані умови (Налаштування → Дані для умов), ті самі, що в роботі подачі
  const { resolveContractOfficial } = await import("./contracts");
  const official = await resolveContractOfficial(f?.id ?? null, posId ?? null);
  const rate = official.rate.value;
  // початок праці на ЦЮ фірму (#44): перша явка на її фабриках / умова з нею — з роботодавців движка; без них — як раніше
  const sinceCompany = cid ? (await (await import("./legalityRecompute")).loadWorkerEmployers({ id: w.id, factoryId: w.factoryId, companyId: w.companyId }, warsawToday())).find(e => e.companyId === cid)?.since ?? null : null;
  const start = sinceCompany ?? dateStr(w.firstWorkDate) ?? dateStr(w.employmentStartDate) ?? dateStr(contract?.dateFrom) ?? "";
  const addr = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(", ");
  const regAddr = q ? addr([q.regUlica && q.regNumerDomu ? `ul. ${q.regUlica} ${houseWithFlat(q.regNumerDomu, q.regLokal)}` : q.regUlica, q.regKodPocztowy, q.regMiejscowosc, q.regGmina ? `gm. ${q.regGmina}` : null, q.regPowiat ? `pow. ${q.regPowiat}` : null, q.regWojewodztwo ? `woj. ${q.regWojewodztwo}` : null]) || (q.addressRegistered ?? "") : "";
  const plAddr = q?.addressPl || addr([q?.postalCode, q?.city]) || regAddr;
  const sex = w.gender === "male" ? "mężczyzna" : w.gender === "female" ? "kobieta" : (q?.sex === "M" ? "mężczyzna" : q?.sex === "F" ? "kobieta" : "");
  const groups: UaCard["groups"] = [
    { title: "Podmiot powierzający pracę (pracodawca)", fields: [
      { key: "company", label: "Nazwa", value: c?.legalName ?? c?.name ?? "", required: true, source: "компанія" },
      { key: "nip", label: "NIP", value: c?.nip ?? "", required: true, source: "компанія" },
      { key: "regon", label: "REGON", value: c?.regon ?? "", required: true, source: "компанія" },
      { key: "krs", label: "KRS", value: c?.krs ?? "", source: "компанія" },
      { key: "pkd", label: "PKD (działalność związana z pracą cudzoziemca)", value: f?.uaPkd || c?.pkd || "", required: true, source: "фабрика → PKD (Налаштування → praca.gov.pl), інакше фірма" },
      { key: "caddr", label: "Adres siedziby", value: addr([c?.street ? `ul. ${c.street}${c?.houseNumber ? " " + c.houseNumber : ""}` : null, c?.postalCode, c?.city]), required: true, source: "компанія" },
      { key: "rep", label: "Osoba reprezentująca", value: c?.representative ?? "", source: "компанія" },
    ] },
    { title: "Cudzoziemiec", fields: [
      { key: "first", label: "Imię (imiona)", value: [w.firstName ?? w.fullName.split(" ").slice(1).join(" "), w.middleName].filter(Boolean).join(" "), required: true, source: "профіль" },
      { key: "last", label: "Nazwisko", value: w.lastName ?? w.fullName.split(" ")[0] ?? "", required: true, source: "профіль" },
      { key: "sex", label: "Płeć", value: sex, required: true, source: "профіль → стать" },
      { key: "birth", label: "Data urodzenia", value: dateStr(w.birthDate) ?? "", required: true, source: "профіль" },
      { key: "citizen", label: "Obywatelstwo", value: countryNamePl(q?.citizenship) || w.nationalityCountry || (w.nationality === "ukraine" ? "Ukraina" : w.nationality ?? ""), required: true, source: "анкета / профіль" },
      { key: "pesel", label: "PESEL", value: w.pesel ?? "", source: "профіль" },
      { key: "passport", label: "Dokument podróży (paszport) — seria i numer", value: q?.passportNumber ?? "", required: true, source: "анкета" },
      { key: "passportExp", label: "Paszport ważny do", value: dateStr(q?.passportExpiresAt) ?? "", source: "анкета" },
      // у чинній формі PSZ-PPWPU (знято 12.10.2026) адреси cudzoziemca немає — довідково, не обовʼязково
      { key: "addr", label: "Adres zamieszkania w Polsce", value: plAddr, source: "анкета → адреса" },
      { key: "phone", label: "Telefon", value: q?.phone ?? "", source: "анкета" },
      { key: "email", label: "E-mail", value: q?.email ?? "", source: "анкета" },
    ] },
    { title: "Praca", fields: [
      { key: "contractType", label: "Rodzaj umowy", value: "umowa zlecenie", required: true },
      { key: "position", label: "Stanowisko / rodzaj pracy", value: official.stanowisko.text, required: true, source: "Дані для умов → назва посади в умові" },
      { key: "place", label: "Miejsce wykonywania pracy", value: official.workplace ?? (f ? f.address ?? f.city ?? "" : ""), required: true, source: "Дані для умов → місце виконання роботи" },
      // клієнт — у powiadomieniu кожної фірми (і агенції, і аутсорсингу); внутрішня назва фабрики не підставляється — без офіційної «бракує»
      { key: "client", label: "Podmiot, do którego kierowany (klient)", value: official.clientName ?? "", required: true, source: "Дані для умов → офіційна назва клієнта (внутрішня назва фабрики в powiadomienie не йде — впишіть офіційну)" },
      { key: "hours", label: "Liczba godzin pracy w miesiącu (umowa zlecenie)", value: f?.uaNotifyHours != null ? String(f.uaNotifyHours) : "", required: true, source: "налаштування фабрики (praca.gov.pl) → години" },
      { key: "rate", label: "Wynagrodzenie (brutto, zł/h)", value: rate ? String(rate) : "", required: true, source: "фабрика → ставка в умові" },
      { key: "start", label: "Data rozpoczęcia pracy", value: start, required: true, source: "профіль → перший робочий день" },
      { key: "period", label: "Okres powierzenia pracy", value: contract ? `${dateStr(contract.dateFrom) ?? start} – ${dateStr(contract.dateTo) ?? "czas nieokreślony"}` : start ? `${start} – czas nieokreślony` : "", source: "умова" },
    ] },
  ];
  const missing = groups.flatMap(g => g.fields.filter(x => x.required && !x.value).map(x => x.label));
  return { workerId, name: w.fullName, groups, missing };
}
