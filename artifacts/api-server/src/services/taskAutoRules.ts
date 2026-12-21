// Автозадачі (модуль «Задачі», 06.09.2026): нічний генератор із кешу легальності
// (worker_legality) та інших джерел. Одна задача на випадок (source_key), повторний
// прогін оновлює строк/пріоритет, зникла причина → auto_resolved. Нагадування за
// драбиною днів (60/30/14/7/0 з налаштувань), ескалація головному після N днів
// прострочення. Джерела вмикаються/вимикаються в task_auto_rules.
import {
  db, tasksTable, workersTable, workerLegalityTable, workerDocumentsTable, documentTypesTable, factoriesTable,
  workerChangesTable, scheduleEntriesTable, scheduleWeeksTable, candidatesTable, taskAutoRulesTable, adminsTable, workerQuestionnairesTable, refSchoolsTable,
  type Task,
 type DayOfWeek } from "@workspace/db";
import { and, eq, gte, inArray, isNull, like, lt, lte, ne, sql } from "drizzle-orm";
import { entryDateStr, addDaysStr, DAYS } from "../lib/dates";
import {
  createTask, logTaskEvent, resolveAssignee, DOC_HANDLER_RULES, priorityForDays, loadTaskSettings, warsawToday, diffDays, dateStr, fmtDate, mdEsc,
  mainAdminId, adminName, taskContextButtons, taskPanelUrl, OPEN_STATUSES, claimFiringTaskKey, type TaskPriority,
} from "./tasks";
import { defaultChecklist } from "./taskResolve";
import { normalizeChecklist } from "./taskUtils";
import { autoRequestDocuments, selfServiceTypeIds, silenceDays } from "./docRequests";
import { loadLeadDays } from "./legalityRecompute";
import { loadLegacyWorkerIds } from "./taskLegacy";
import { notifyAdminById } from "../bot/notify";
import { logger } from "../lib/logger";

// типи, чия дата в expires_at — не строк дії (див. фільтр doc_expiring/doc_expired)
const NO_EXPIRY_DOC_CODES = new Set(["stay_case_certificate", "zus_zwua", "zus_zua", "zus_zza"]); // ZUA/ZZA — дата зголошення, чинне до ZWUA (28.10.2026)

export interface AutoRuleDef { code: string; label: string; description: string; leadDays: number | null; enabledByDefault: boolean; scheduler?: boolean }
export const AUTO_RULE_DEFS: AutoRuleDef[] = [
  { code: "doc_expiring", label: "Документ спливає", description: "Строк документа у жовтій зоні (правило легальності «Строки та нагадування», або власний строк типу, або це поле)", leadDays: null, enabledByDefault: true },
  { code: "doc_expired", label: "Документ прострочений", description: "Строк минув, заміни немає", leadDays: null, enabledByDefault: true },
  { code: "contract", label: "Умова спливає або відсутня", description: "Вісь «умова» движка жовта чи червона", leadDays: 7, enabledByDefault: true },
  { code: "obligation", label: "Обов'язок з терміном", description: "Напр. powiadomienie для UA — 7 днів від початку праці", leadDays: null, enabledByDefault: true },
  { code: "required_missing", label: "Бракує обов'язкового документа", description: "Движок каже «немає підстави» (перебування/праця)", leadDays: null, enabledByDefault: true },
  { code: "pending_doc", label: "Перевірити завантажений документ", description: "Працівник надіслав файл за запитом — підтвердити або відхилити", leadDays: null, enabledByDefault: true },
  { code: "payroll_change", label: "Прийняти зміну статусу виплат", description: "Резолвер знайшов зміну за документами — прийняти або відхилити в профілі", leadDays: null, enabledByDefault: true },
  { code: "review_required", label: "Потребує перевірки (движок)", description: "Конфлікт громадянства, кілька підстав тощо", leadDays: null, enabledByDefault: true },
  { code: "absence_unexplained", label: "Пропуск без пояснення", description: "Пропуск без пояснення понад N днів (графікова фабрики)", leadDays: 2, enabledByDefault: true, scheduler: true },
  { code: "candidate_stale", label: "Кандидат без руху", description: "Дата наступної дії в рекрутингу минула", leadDays: 1, enabledByDefault: false },
  { code: "doc_no_response", label: "Працівник не надіслав документ", description: "Автозапит і нагадування в бот минули, файлу немає — звʼязатись самостійно", leadDays: null, enabledByDefault: true },
  // ланцюжок powiadomienie UA (services/uaNotification.ts): ступінь 1 графіковій на N-й день роботи → ступінь 2 виконавцю з params.stage2AdminId
  // громадянство порожнє → жодне правило легальності (зокрема powiadomienie UA) не спрацює; задача графіковій вказати його в профілі
  { code: "nationality_missing", label: "Вказати громадянство", description: "Активний працівник без громадянства в профілі (і без паспорта в анкеті) — правила легалізації, зокрема powiadomienie для UA, не працюють, поки поле порожнє", leadDays: null, enabledByDefault: true, scheduler: true },
  { code: "ua_notification", label: "Powiadomienie для UA (2 ступені)", description: "На N-й робочий день графіковій список нових людей → «Вислати» → задача подачі на praca.gov.pl виконавцю ступеня 2 (картка PSZ-PPWPU, завантаження підтвердження)", leadDays: null, enabledByDefault: true, scheduler: true },
  // ZUS ZCNA (services/zcna.ts): подати зголошення родини в Płatnik; закривається, коли внесено документ zus_zcna
  { code: "zcna_file", label: "ZUS ZCNA — подати зголошення родини", description: "Після генерації документа ZCNA (на прохання працівника) — виконавець ZUS подає в Płatnik і вносить підтвердження (тип ZUS ZCNA); задача закривається, коли документ у профілі", leadDays: null, enabledByDefault: true },
  // кінець умови (services/contractEndDocs.ts): графіковій рішення «звільнити або продовжити аннексом»
  { code: "contract_end", label: "Умова закінчилась — звільнити чи продовжити", description: "Підписана умова на фабрику дійшла до дати кінця, працівник активний, нової умови/аннексу нема → графікова або звільняє (тоді zaświadczenie), або робить аннекс на продовження (документ на підпис)", leadDays: null, enabledByDefault: true, scheduler: true },
  // ліміт агенційної праці (services/aptLimit.ts, #90)
  { code: "apt_limit", label: "Ліміт агенційної праці 18 місяців", description: "Агенційний працівник за N днів вичерпає 18 місяців з 36 у цього клієнта (або вже вичерпав), а умова ще чинна → графікова вирішує: інша фабрика, аутсорсинг чи закінчення. Закривається, коли чинної умови в цього клієнта більше нема або ліміт знову є", leadDays: 30, enabledByDefault: true },
  // документи звільнення (services/contractEndDocs.ts): zaświadczenie o zatrudnieniu (з печаткою) і wypowiedzenie від працівника — на підпис через лінк
  { code: "termination_doc", label: "Документ звільнення — надіслати на підпис", description: "Після звільнення: zaświadczenie o zatrudnieniu на кожну умову (печатка фірми вже стоїть) і wypowiedzenie від працівника, якщо звільнення раніше кінця умови → графікова надсилає лінк на підпис", leadDays: null, enabledByDefault: true, scheduler: true },
  // зголошення нового працівника (services/hireRegistration.ts): після підпису умови працівником
  { code: "hire_zus", label: "Зголосити нового працівника (ZUS ZUA / Gratyfikant)", description: "Одразу після підпису умови ОБОМА сторонами (працівник + фірма) — виконавцю ZUS: перевірити умову й документи, зголосити до ZUS (ZUA) по фірмі умови й додати в Gratyfikant; студент до 26 — лише Gratyfikant, без ZUS. Закривається, коли ZUA внесено в профіль (студент — вручну)", leadDays: 7, enabledByDefault: true },
  // звільнення з обліку годин (services/fireReview.ts): «звільнити» на /hours нікого не звільняє — графіковому список з останнім слідом кожного
  { code: "fire_review", label: "Звільнення з обліку годин — перевірити дату", description: "Людей без годин за місяць, переданих на звільнення з обліку годин, не звільняємо одразу: графіковий фабрики бачить останній робочий слід кожного і звільняє перевіреною датою (або лишає: працює далі / відпустка / ще не приступив). Закривається, коли по всіх прийнято рішення", leadDays: null, enabledByDefault: true, scheduler: true },
  // квоти доступності (services/availabilityQuotas.ts, #39): за два дні до тижня — графіковій список клітинок, де доступності менше за замовлення
  { code: "availability_gap", label: "Замовлення без доступності", description: "Фабрика з квотами доступності: на наступний тиждень є клітинки день×зміна, де працівників записалось менше, ніж замовлено — одна задача на фабрику графіковій зі списком «вільно N з M»; закривається сама, коли місця заповнені", leadDays: 2, enabledByDefault: true, scheduler: true },
  { code: "termination_zus", label: "Виреєструвати з ZUS (ZWUA)", description: "Після звільнення — 7 днів на ZWUA; закривається, коли документ ZUS ZWUA внесено в профіль", leadDays: 7, enabledByDefault: true },
  // після звільнення: анулювати дозвіл на працю в уряді (services/permitEnd.ts, 08.12.2026)
  { code: "permit_end", label: "Анулювати oświadczenie / zezwolenie після звільнення", description: "У звільненого (або того, хто пішов з фірми) є чинне oświadczenie o powierzeniu pracy чи zezwolenie na pracę typ A — задача на кожен такий документ у день звільнення; закривається вручну після подачі в уряд", leadDays: null, enabledByDefault: true },
  // Dowód wypłaty (services/cashPayouts.ts, #87): скан підписаного необовʼязковий, але без нього за N днів — тому, хто видав
  { code: "cash_payout_scan", label: "Скан підписаного Dowodu wypłaty", description: "Готівку видано з документом Dowód wypłaty, а скан/фото підписаного не завантажено — через N днів після видачі задача тому, хто видав (сторінка «Аванси» → «Скан»); закривається сама, коли скан додано або видачу скасовано", leadDays: 7, enabledByDefault: true },
  // навчальний заклад довідки студента / диплома (#86, services/radon.ts): вибраний з RAD-on вуз не «Działająca»
  { code: "school_check", label: "Перевірити навчальний заклад", description: "Довідка студента чи диплом з вузом, який у RAD-on не має статусу «Działająca» (у ліквідації, ліквідований, перетворений або зник з реєстру), — тому, хто веде документи людини: перевірити й позначити «Перевірено вручну» в документі або замінити документ. Закривається сама після позначки чи заміни", leadDays: 7, enabledByDefault: true },
  // SMS-кампанії (services/sms/automation.ts): групова задача на кампанію — подзвонити тим, хто відкрив сторінку, але в бот не зайшов
  { code: "sms_no_bot", label: "SMS: відкрили сторінку, не зайшли в бот", description: "Отримувачі SMS-кампанії відкрили персональну сторінку N+ днів тому і не зайшли в бот — список на обдзвон рекрутеру кампанії (вікно 7 днів)", leadDays: 2, enabledByDefault: true },
];

// Ідемпотентний сід правил (нові коди додаються, наявні не чіпаються).
const RELATIVE_DUE_RULES = new Set(["required_missing", "review_required", "pending_doc", "payroll_change", "doc_no_response", "absence_unexplained", "sms_no_bot", "nationality_missing", "school_check"]);

export async function ensureAutoRules(): Promise<void> {
  const have = new Set((await db.select({ code: taskAutoRulesTable.code }).from(taskAutoRulesTable)).map(r => r.code));
  const rows = AUTO_RULE_DEFS.filter(d => !have.has(d.code)).map(d => ({ code: d.code, enabled: d.enabledByDefault, leadDays: d.leadDays, params: {} }));
  if (!have.has("settings")) rows.push({ code: "settings", enabled: true, leadDays: null, params: {} });
  if (rows.length) await db.insert(taskAutoRulesTable).values(rows);
}

interface Candidate {
  sourceKey: string; rule: string; title: string; description?: string | null; priority: TaskPriority; dueAt: string | null;
  workerId?: number | null; factoryId?: number | null; documentId?: number | null; contractId?: number | null; candidateId?: number | null;
  autoParams: Record<string, unknown>; assign: { factoryId?: number | null; prefer?: number | null; useScheduler?: boolean };
}

const REQUIRED_LABEL: Record<string, string> = { stay_basis: "підстава перебування", work_basis: "підстава праці" };
const REASON_TITLE: Record<string, (f: string, p: Record<string, unknown>) => string> = {
  contract_missing: f => `Немає чинної умови на ${f}`,
  contract_expired: (f, p) => `Умова на ${f} закінчилась${p.expiresAt ? ` ${fmtDate(String(p.expiresAt))}` : ""}`,
  contract_expiring: (f, p) => `Умова на ${f} спливає${p.expiresAt ? ` ${fmtDate(String(p.expiresAt))}` : ""}`,
  contract_wrong_company: f => `Умова на ${f} від іншої нашої фірми`,
  contract_awaiting_company: f => `Підписати умову від компанії: ${f}`,
};

export async function collectCandidates(today = warsawToday()): Promise<Candidate[]> {
  const rules = new Map((await db.select().from(taskAutoRulesTable)).map(r => [r.code, r]));
  const on = (code: string) => rules.get(code)?.enabled ?? AUTO_RULE_DEFS.find(d => d.code === code)?.enabledByDefault ?? false;
  const lead = (code: string) => rules.get(code)?.leadDays ?? AUTO_RULE_DEFS.find(d => d.code === code)?.leadDays ?? null;
  const out: Candidate[] = [];

  const workers = await db.select({ id: workersTable.id, fullName: workersTable.fullName, factoryId: workersTable.factoryId, nationality: workersTable.nationality, telegramId: workersTable.telegramId })
    .from(workersTable).where(eq(workersTable.isActive, true));
  const wById = new Map(workers.map(w => [w.id, w]));
  const ids = workers.map(w => w.id);
  // ланцюжок звільнення — по звільнених, тож ДО раннього виходу «немає активних»
  // 11. Ланцюжок звільнення: ZWUA — звільнені за 90 днів без документа zus_zwua (задачу створює
  // startTerminationFlow одразу; тут — підтримка/auto_resolved, коли документ зʼявився)
  const settings = await loadTaskSettings();
  if (on("termination_zus")) {
    const lead = rules.get("termination_zus")?.leadDays ?? 7;
    // звільнені до дати запуску модуля (settings.legacyBefore) — не ретроактивно (taskLegacy.ts)
    const firedFrom = new Date(Date.now() - 90 * 86400000);
    const fired = (await db.select({ id: workersTable.id, fullName: workersTable.fullName, factoryId: workersTable.factoryId, firedAt: workersTable.firedAt })
      .from(workersTable).where(and(eq(workersTable.isActive, false), gte(workersTable.firedAt, firedFrom))))
      .filter(f => !settings.legacyBefore || (dateStr(f.firedAt) ?? "") >= settings.legacyBefore);
    // «ZWUA вже є» = ZWUA саме ЦЬОГО звільнення (zusPairs.zwuaCoversFiring): старий ZWUA людини, яку взяли
    // знову й звільнили вдруге, нову задачу не гасить (зголошення #16). Пари — одним запитом на всіх.
    const { loadZusPairsMany, zwuaCoversFiring, openRegistrations } = await import("./zusPairs");
    const firedZus = await loadZusPairsMany(fired.map(f => f.id));
    // звільнення «не приступив до роботи» (#50, журнал fireNote=notStarted): людину не зголошували — виреєстровувати
    // нікого; задача потрібна лише за чинного зголошення (її одразу ставить fireWorker → startZwuaOnly)
    const notStarted = new Set(fired.length ? (await db.select({ workerId: workerChangesTable.workerId, d: workerChangesTable.effectiveDate }).from(workerChangesTable)
      .where(and(inArray(workerChangesTable.workerId, fired.map(f => f.id)), eq(workerChangesTable.field, "fireNote"), eq(workerChangesTable.oldValue, "notStarted")))).map(r => `${r.workerId}:${String(r.d)}`) : []);
    // задача по фірмі ЦЬОГО звільнення (startTerminationFlow, кілька фірм; та сама дата звільнення) на фірму,
    // з якої воно справді виреєстровує, — загальну zwua:<w> поруч не ставимо: вона ставала третьою, дублем
    // (08.12.2026). Беремо задачі в будь-якому статусі: закрита офісом задача по фірмі теж означає «рішення
    // є» — інакше загальна, уже погашена як дубль, оживала б наступної ночі. Якщо ж по фірмі є лише хибні
    // задачі (їх нижче гасить перевірка фірми), загальна лишається — людина не має зостатись без задачі
    const openZAll = await db.select().from(tasksTable).where(and(eq(tasksTable.source, "auto:termination_zus"), inArray(tasksTable.status, OPEN_STATUSES)));
    const { zwuaCompaniesFor } = await import("./terminationFlow");
    const firedZ = fired.length ? await db.select({ workerId: tasksTable.workerId, sourceKey: tasksTable.sourceKey, autoParams: tasksTable.autoParams }).from(tasksTable)
      .where(and(eq(tasksTable.source, "auto:termination_zus"), inArray(tasksTable.workerId, fired.map(f => f.id)))) : [];
    const perCompany = new Map<string, (number | null)[]>(); // «працівник:дата звільнення» → фірми задач по фірмі
    for (const t of firedZ) {
      const p = (t.autoParams ?? {}) as { fireDate?: string; companyId?: number | null; factoryEnd?: boolean };
      if ((t.sourceKey ?? "").split(":").length !== 3 || p.factoryEnd || !p.fireDate) continue;
      const k = `${t.workerId}:${p.fireDate}`;
      perCompany.set(k, [...(perCompany.get(k) ?? []), p.companyId ?? null]);
    }
    for (const f of fired) {
      const fireDate = dateStr(f.firedAt)!;
      const taskCos = perCompany.get(`${f.id}:${fireDate}`);
      if (taskCos) {
        const cos = await zwuaCompaniesFor(f.id, fireDate);
        if (taskCos.some(c => c != null && cos.includes(c))) continue;
      }
      if (zwuaCoversFiring(firedZus.get(f.id) ?? [], { fireDate, companyId: null })) continue;
      if (notStarted.has(`${f.id}:${fireDate}`) && !openRegistrations(firedZus.get(f.id) ?? [], null).length) continue;
      const due = addDaysStr(fireDate, lead);
      const { zwuaTaskDescription } = await import("./terminationFlow");
      out.push({ sourceKey: `zwua:${f.id}`, rule: "termination_zus", title: `Виреєструвати з ZUS (ZWUA): ${f.fullName}`, description: await zwuaTaskDescription(f.id, fireDate, null), priority: diffDays(due, today) < 0 ? "urgent" : "high", dueAt: due,
        workerId: f.id, factoryId: f.factoryId, autoParams: { workerName: f.fullName, fireDate, docTypeCode: "zus_zwua" }, assign: { factoryId: null } });
    }
    // задачі по фірмі (zwua:<w>:<company>, виповідзення з однієї фабрики — людина лишається
    // активною, тож у fired її нема) живуть, поки не внесено ZWUA після задачі; без цього
    // нічний прогін закривав їх наступного ранку без документа
    const pushed = new Set(out.map(c => c.sourceKey));
    const openZ = openZAll.filter(t => t.sourceKey && t.workerId && !pushed.has(t.sourceKey) && t.sourceKey.split(":").length === 3);
    const zDocs = await loadZusPairsMany(openZ.map(t => t.workerId!));
    for (const t of openZ) {
      if (zwuaSatisfied(t, zDocs, zwuaCoversFiring)) continue;
      // задача на фірму, з якої це звільнення людину не виреєстровує (умова з нею скінчилась раніше —
      // до 08.12.2026 бралась кожна підписана умова): причина зникла. Виповідзення по фабриці й
      // «не приступив» мають власну логіку фірми — їх не чіпаємо
      const zp = (t.autoParams ?? {}) as { fireDate?: string; companyId?: number | null; factoryEnd?: boolean; notStarted?: boolean };
      if (!zp.factoryEnd && !zp.notStarted && zp.fireDate && zp.companyId != null) {
        const cos = await zwuaCompaniesFor(t.workerId!, zp.fireDate);
        if (cos.length && !cos.includes(zp.companyId)) continue;
      }
      out.push({ sourceKey: t.sourceKey!, rule: "termination_zus", title: t.title, priority: t.priority as TaskPriority, dueAt: dateStr(t.dueAt), workerId: t.workerId, factoryId: t.factoryId, autoParams: (t.autoParams ?? {}) as Record<string, unknown>, assign: { factoryId: null } });
    }
  }
  // 12a. Анулювання дозволу на працю: задача живе, поки документ є в профілі; закриває її офіс вручну
  if (on("permit_end")) {
    const { openPermitEndTasksStillPending } = await import("./permitEnd");
    for (const t of await openPermitEndTasksStillPending()) {
      out.push({ sourceKey: t.sourceKey!, rule: "permit_end", title: t.title, priority: diffDays(dateStr(t.dueAt) ?? today, today) < 0 ? "urgent" : (t.priority as TaskPriority), dueAt: dateStr(t.dueAt), workerId: t.workerId, factoryId: t.factoryId, documentId: t.documentId, autoParams: (t.autoParams ?? {}) as Record<string, unknown>, assign: { factoryId: null } });
    }
  }
  // 12b. Dowód wypłaty без скана підписаного понад N днів — тому, хто видав (без нього — фолбек правила)
  if (on("cash_payout_scan")) {
    const { unsignedOlderThan } = await import("./cashPayouts");
    for (const p of await unsignedOlderThan(lead("cash_payout_scan") ?? 7, today)) {
      out.push({ sourceKey: `cashpay:${p.id}`, rule: "cash_payout_scan", title: `Скан підписаного ${p.number} — ${p.workerName ?? ""}`.trim(), priority: "normal", dueAt: today,
        description: `Готівка ${p.amount.toFixed(2).replace(".", ",")} zł видана ${String(p.payoutDate).split("-").reverse().join(".")}. Завантажте скан або фото підписаного документа: «Аванси» → рядок → «Скан».`,
        workerId: p.workerId, factoryId: p.factoryId, autoParams: { cashPayoutId: p.id, advanceId: p.advanceId, companyId: p.companyId }, assign: { factoryId: null, prefer: p.issuedBy } });
    }
  }
  // 12. Документ звільнення: задача живе, поки пакет не надіслано/підписано (інакше auto_resolved)
  if (on("termination_doc")) {
    const openDoc = await db.select().from(tasksTable).where(and(eq(tasksTable.source, "auto:termination_doc"), inArray(tasksTable.status, OPEN_STATUSES)));
    for (const t of openDoc) {
      if (!t.sourceKey) continue;
      // документ не створився (збій генерації) — задача живе з кнопкою «Створити ще раз», доки її не закриють
      const failed = !t.contractId && !!(t.autoParams as { genError?: string } | null)?.genError;
      if (!t.contractId && !failed) continue;
      if (t.contractId) {
        const { contractsTable } = await import("@workspace/db");
        const [c] = await db.select({ status: contractsTable.status }).from(contractsTable).where(eq(contractsTable.id, t.contractId));
        if (!c || !["draft", "pending_approval", "approved"].includes(c.status)) continue; // надіслано/підписано/скасовано → зникне
      }
      out.push({ sourceKey: t.sourceKey, rule: "termination_doc", title: t.title, priority: t.priority as TaskPriority, dueAt: dateStr(t.dueAt), workerId: t.workerId, factoryId: t.factoryId, contractId: t.contractId, autoParams: (t.autoParams ?? {}) as Record<string, unknown>, assign: { factoryId: t.factoryId, useScheduler: true } });
    }
  }

  // SMS-кампанії: групова задача «відкрили сторінку, не зайшли в бот» — не залежить від працівників,
  // тож стоїть перед раннім виходом (порожня база працівників)
  if (on("sms_no_bot")) {
    try { const { smsNoBotCandidates } = await import("./sms/automation"); out.push(...await smsNoBotCandidates(today, lead("sms_no_bot") ?? 2)); }
    catch (e: any) { logger.warn({ err: e?.message }, "sms_no_bot candidates failed"); }
  }

  if (!ids.length) return out;
  // автозапит документів: self-service тип + Telegram → офісна задача лише при мовчанні
  // (silenceDays) або коли до строку ≤ officeThresholdDays; інакше система сама просить/нагадує
  const ld = await loadLeadDays(); // жовта/червона зона з правила легальності
  const legacy = await loadLegacyWorkerIds(ids, settings.legacyBefore); // «старі» без слідів у модулі — без движкових задач
  const selfIds = settings.autoRequest ? await selfServiceTypeIds() : new Set<number>();
  const allDocs = await db.select().from(workerDocumentsTable).where(inArray(workerDocumentsTable.workerId, ids));
  const docsOf = (workerId: number, docTypeId: number | null) => allDocs.filter(d => d.workerId === workerId && d.docTypeId === docTypeId);
  const selfServed = (w: { telegramId: string | null }, docTypeId: number | null | undefined) => !!w.telegramId && docTypeId != null && selfIds.has(docTypeId);
  const noResponse = (w: { id: number; fullName: string; factoryId: number | null }, d: { id: number; docTypeId: number | null; requestedAt: Date | null; requestRemindCount: number; status: string; expiresAt: unknown }, typeName: string): Candidate | null => {
    const silence = silenceDays(d, today);
    if (silence == null || silence < settings.silenceDays) return null;
    return { sourceKey: `nores:${w.id}:${d.docTypeId}`, rule: "doc_no_response", title: `Не надіслав документ: ${typeName} (запитано ${fmtDate(dateStr(d.requestedAt)!)}, нагадувань ${d.requestRemindCount})`, priority: "high", dueAt: addDaysStr(today, 3),
      workerId: w.id, factoryId: w.factoryId, documentId: d.id, autoParams: { docTypeCode: null, typeName, requestedAt: dateStr(d.requestedAt), reminders: d.requestRemindCount, silenceDays: silence, expiresAt: dateStr(d.expiresAt), workerName: w.fullName }, assign: { factoryId: w.factoryId } };
  };
  const facs = new Map((await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable)).map(f => [f.id, f.name]));
  const facName = (id: number | null | undefined) => (id != null ? facs.get(id) ?? `#${id}` : "—");
  const types = new Map((await db.select().from(documentTypesTable)).map(t => [t.id, t]));

  // 1–2. Документи: спливають / прострочені (present з датою)
  if (on("doc_expiring") || on("doc_expired")) {
    const allDocs = await db.select().from(workerDocumentsTable).where(and(inArray(workerDocumentsTable.workerId, ids), eq(workerDocumentsTable.status, "present")));
    // zaświadczenie o złożeniu wniosku (справа — перебування законне до рішення, дата в записі
    // лишилась від попереднього типу: кейс 02.10.2026 karta pobytu → справа, задача «прострочений
    // з 04.09») і ZWUA (дата = виреєстрування) строку дії не мають — у задачі не йдуть.
    // Дзеркало — docExpiry у web WorkerDetail.tsx.
    const docs = allDocs.filter(d => { const ty = d.docTypeId != null ? types.get(d.docTypeId) : undefined; return !ty?.code || !NO_EXPIRY_DOC_CODES.has(ty.code); });
    // заміна того ж типу з пізнішим строком гасить стару
    const latestByWorkerType = new Map<string, string>();
    for (const d of docs) { const e = dateStr(d.expiresAt); if (!e) continue; const k = `${d.workerId}:${d.docTypeId}`; if (!latestByWorkerType.has(k) || latestByWorkerType.get(k)! < e) latestByWorkerType.set(k, e); }
    for (const d of docs) {
      const exp = dateStr(d.expiresAt); if (!exp) continue;
      if (latestByWorkerType.get(`${d.workerId}:${d.docTypeId}`) !== exp) continue; // є новіший документ того ж типу
      const w = wById.get(d.workerId)!; const ty = d.docTypeId != null ? types.get(d.docTypeId) : undefined;
      const daysLeft = diffDays(exp, today);
      const leadDays = ty?.renewalLeadDays ?? lead("doc_expiring") ?? ld.warn;
      const name = ty?.name ?? d.title;
      if (daysLeft < 0 && on("doc_expired")) {
        out.push({ sourceKey: `doc:${d.id}`, rule: "doc_expired", title: `${name} прострочений з ${fmtDate(exp)}`, priority: "urgent", dueAt: exp, workerId: w.id, factoryId: w.factoryId, documentId: d.id,
          autoParams: { docTypeCode: ty?.code ?? null, expiresAt: exp, daysLeft, workerName: w.fullName }, assign: { factoryId: w.factoryId } });
      } else if (daysLeft >= 0 && daysLeft <= leadDays && on("doc_expiring")) {
        // self-service + Telegram: система сама просить; офісу — лише «не надіслав» після мовчання або коли строк впритул
        if (selfServed(w, d.docTypeId) && daysLeft > settings.officeThresholdDays) {
          const pendingSame = docsOf(w.id, d.docTypeId).some(x => x.status === "pending");
          if (pendingSame) continue; // файл уже на перевірці → задача pending_doc
          const nr = on("doc_no_response") ? noResponse(w, { ...d, docTypeId: d.docTypeId ?? null }, name) : null;
          if (nr) out.push(nr);
          continue;
        }
        out.push({ sourceKey: `doc:${d.id}`, rule: "doc_expiring", title: `${name} спливає ${fmtDate(exp)}`, priority: priorityForDays(daysLeft, ld.urgent, ld.warn), dueAt: exp, workerId: w.id, factoryId: w.factoryId, documentId: d.id,
          autoParams: { docTypeCode: ty?.code ?? null, expiresAt: exp, daysLeft, workerName: w.fullName }, assign: { factoryId: w.factoryId } });
      }
    }
  }

  // 2b. Громадянство порожнє (рішення власника 08.10.2026): без nationality движок не ставить
  //     жодного обовʼязку (powiadomienie UA мовчало для 17 нових на проді). Фолбек як у движку —
  //     громадянство з паспорта в анкеті (MRZ → каталог); є воно — задачі нема. Legacy-гейт той самий.
  if (on("nationality_missing")) {
    const { mrzNationalityToCatalog } = await import("./docai");
    const qs = await db.select({ workerId: workerQuestionnairesTable.workerId, citizenship: workerQuestionnairesTable.citizenship })
      .from(workerQuestionnairesTable).where(inArray(workerQuestionnairesTable.workerId, ids));
    const fromPassport = new Map(qs.map(q => [q.workerId, mrzNationalityToCatalog(q.citizenship)]));
    for (const w of workers) {
      if (w.nationality || fromPassport.get(w.id) || legacy.has(w.id)) continue;
      out.push({ sourceKey: `nat:${w.id}`, rule: "nationality_missing", title: `Вказати громадянство: ${w.fullName}`, priority: "high", dueAt: addDaysStr(today, 3),
        workerId: w.id, factoryId: w.factoryId, autoParams: { workerName: w.fullName }, assign: { factoryId: w.factoryId, useScheduler: true } });
    }
  }

  // 2c. Навчальний заклад (#86): чинна довідка студента / диплом з вузом із довідника RAD-on, який не «Działająca»,
  //     і без ручної перевірки офісу. Документи без вибраного вузу сюди не йдуть — вони в списку «до розбору».
  if (on("school_check")) {
    const { schoolOk } = await import("./radon");
    const schoolTypes = [...types.values()].filter(ty => ty.code === "student_cert" || ty.code === "diploma");
    const sDocs = schoolTypes.length ? await db.select().from(workerDocumentsTable).where(and(inArray(workerDocumentsTable.workerId, ids),
      inArray(workerDocumentsTable.docTypeId, schoolTypes.map(ty => ty.id)), eq(workerDocumentsTable.status, "present"),
      sql`${workerDocumentsTable.attrs} ? 'schoolUuid'`, sql`not (${workerDocumentsTable.attrs} ? 'schoolManualOk')`,
      sql`(${workerDocumentsTable.expiresAt} is null or ${workerDocumentsTable.expiresAt} >= ${today})`)) : [];
    const uuids = [...new Set(sDocs.map(d => String((d.attrs as Record<string, unknown>).schoolUuid)))];
    const schools = new Map(uuids.length ? (await db.select().from(refSchoolsTable).where(inArray(refSchoolsTable.uuid, uuids))).map(r => [r.uuid, r]) : []);
    const schoolLead = lead("school_check") ?? 7;
    for (const d of sDocs) {
      if (legacy.has(d.workerId)) continue;
      const sc = schools.get(String((d.attrs as Record<string, unknown>).schoolUuid));
      if (!sc || schoolOk(sc)) continue;
      const w = wById.get(d.workerId)!; const ty = types.get(d.docTypeId!);
      const why = sc.missingSince ? `зник з RAD-on ${fmtDate(String(sc.missingSince))}` : `статус у RAD-on — «${sc.status ?? "невідомий"}»`;
      out.push({ sourceKey: `school:${d.id}`, rule: "school_check", title: `Перевірити навчальний заклад: ${w.fullName}`, priority: "normal", dueAt: addDaysStr(today, schoolLead),
        description: `${ty?.name ?? d.title}: ${sc.name} — ${why}.\nПеревірте документ: якщо заклад справжній і людина навчається, позначте «Перевірено вручну» в документі; інакше — попросіть новий документ.`,
        workerId: w.id, factoryId: w.factoryId, documentId: d.id, autoParams: { workerName: w.fullName, school: sc.name, schoolStatus: sc.status, missingSince: sc.missingSince }, assign: { factoryId: w.factoryId } });
    }
  }

  // 3–5, 8. З кешу легальності: умова, обов'язки, бракує підстави, review
  const lg = await db.select().from(workerLegalityTable).where(inArray(workerLegalityTable.workerId, ids));
  for (const l of lg) {
    if (legacy.has(l.workerId)) continue;
    const w = wById.get(l.workerId)!;
    const reasons = (l.reasons ?? []) as { code: string; axis: string; params?: Record<string, unknown> }[];
    if (on("contract")) {
      const byFactory = new Map<number | null, { code: string; params: Record<string, unknown> }>();
      for (const r of reasons) {
        if (!REASON_TITLE[r.code]) continue;
        const fid = typeof r.params?.factoryId === "number" ? (r.params.factoryId as number) : (w.factoryId ?? null);
        const prev = byFactory.get(fid);
        const rank = (c: string) => (c === "contract_missing" || c === "contract_expired" ? 3 : c === "contract_wrong_company" ? 2 : 1);
        if (!prev || rank(r.code) > rank(prev.code)) byFactory.set(fid, { code: r.code, params: r.params ?? {} });
      }
      for (const [fid, r] of byFactory) {
        const exp = r.params.expiresAt ? String(r.params.expiresAt).slice(0, 10) : null;
        const daysLeft = exp ? diffDays(exp, today) : null;
        const leadDays = lead("contract") ?? 30;
        if (r.code === "contract_expiring" && daysLeft != null && daysLeft > leadDays) continue;
        const prio: TaskPriority = r.code === "contract_expiring" ? priorityForDays(daysLeft, ld.urgent, ld.warn) : r.code === "contract_awaiting_company" ? "high" : "high";
        out.push({ sourceKey: `contract:${w.id}:${fid ?? 0}`, rule: "contract", title: REASON_TITLE[r.code]!(facName(fid), r.params), priority: prio, dueAt: exp ?? addDaysStr(today, 14),
          workerId: w.id, factoryId: fid, contractId: typeof r.params.contractId === "number" ? (r.params.contractId as number) : null,
          autoParams: { code: r.code, ...r.params, workerName: w.fullName }, assign: { factoryId: fid ?? w.factoryId } });
      }
    }
    if (on("obligation")) {
      for (const o of (l.obligations ?? []) as { code: string; dueAt: string; overdue: boolean; satisfied?: boolean; params?: Record<string, unknown> }[]) {
        if (o.satisfied) continue;
        if (o.code === "obligation.ua_notification" && on("ua_notification")) continue; // веде двоступеневий ланцюжок (uaNotification.ts)
        const due = String(o.dueAt).slice(0, 10);
        const daysLeft = diffDays(due, today);
        const what = o.code === "obligation.ua_notification" || o.params?.docCode === "powiadomienie_ua" ? "Подати powiadomienie" : `Виконати обов'язок ${o.code}`;
        // обовʼязок по фірмі (кілька роботодавців) — окрема задача на фірму, з назвою фірми в заголовку
        const cid = o.params?.companyId != null ? Number(o.params.companyId) : null;
        const co = typeof o.params?.company === "string" && o.params.company ? ` (${o.params.company})` : "";
        out.push({ sourceKey: `obl:${w.id}:${o.code}${cid != null ? `:${cid}` : ""}`, rule: "obligation", title: `${what}${co} до ${fmtDate(due)}${o.overdue ? " (прострочено)" : ""}`, priority: o.overdue ? "urgent" : priorityForDays(daysLeft, ld.urgent, ld.warn), dueAt: due,
          workerId: w.id, factoryId: w.factoryId, autoParams: { code: o.code, ...(o.params ?? {}), workerName: w.fullName }, assign: { factoryId: w.factoryId } });
      }
    }
    if (on("required_missing")) {
      // одна задача на людину з усіма пунктами, що бракує (не по пункту)
      // відсутні документи система НЕ просить (рішення 07.09.2026) — усі пункти в задачу офісу
      const codes = ((l.requiredMissing ?? []) as string[]);
      if (codes.length) {
        const labels = codes.map(code => REQUIRED_LABEL[code] ?? [...types.values()].find(t => t.code === code)?.name ?? code);
        out.push({ sourceKey: `req:${w.id}`, rule: "required_missing", title: `Бракує: ${labels.join(", ")}`, priority: "high", dueAt: addDaysStr(today, 7),
          workerId: w.id, factoryId: w.factoryId, autoParams: { codes, workerName: w.fullName }, assign: { factoryId: w.factoryId } });
      }
    }
    if (on("review_required") && l.reviewRequired) {
      out.push({ sourceKey: `review:${w.id}`, rule: "review_required", title: "Перевірити легалізацію (потребує перевірки)", priority: "normal", dueAt: addDaysStr(today, 7),
        workerId: w.id, factoryId: w.factoryId, autoParams: { reasons: reasons.map(r => r.code), workerName: w.fullName }, assign: { factoryId: w.factoryId } });
    }
  }

  // 6. Завантажені файли на перевірці
  if (on("pending_doc")) {
    const pend = await db.select().from(workerDocumentsTable).where(and(inArray(workerDocumentsTable.workerId, ids), eq(workerDocumentsTable.status, "pending")));
    for (const d of pend) {
      const w = wById.get(d.workerId)!; const ty = d.docTypeId != null ? types.get(d.docTypeId) : undefined;
      out.push({ sourceKey: `pending:${d.id}`, rule: "pending_doc", title: `Перевірити завантажений документ: ${ty?.name ?? d.title}`, priority: "high", dueAt: addDaysStr(today, 2),
        workerId: w.id, factoryId: w.factoryId, documentId: d.id, autoParams: { workerName: w.fullName, source: d.source }, assign: { factoryId: w.factoryId, prefer: d.requestedBy ?? null } });
    }
  }

  // 7. Зміна статусу виплат за документами (відкритий запис журналу)
  if (on("payroll_change")) {
    const ch = await db.select().from(workerChangesTable).where(and(inArray(workerChangesTable.workerId, ids), eq(workerChangesTable.field, "effectiveLegalStatus"), isNull(workerChangesTable.reviewDismissedAt), isNull(workerChangesTable.appliedRows)));
    for (const c of ch) {
      const w = wById.get(c.workerId)!;
      out.push({ sourceKey: `payroll:${c.id}`, rule: "payroll_change", title: `Прийняти зміну статусу виплат: ${c.oldValue ?? "не зголошений"} → ${c.newValue ?? "не зголошений"}`, priority: "high", dueAt: addDaysStr(today, 3),
        workerId: w.id, factoryId: w.factoryId, autoParams: { changeId: c.id, effectiveDate: dateStr(c.effectiveDate), workerName: w.fullName }, assign: { factoryId: null, prefer: null } });
    }
  }

  // 8a. ZCNA: відкриті задачі живуть, поки нема підтвердження zus_zcna, внесеного після задачі (services/zcna.ts)
  if (on("zcna_file")) {
    const { openZcnaTasksStillPending } = await import("./zcna");
    for (const { sourceKey, task } of await openZcnaTasksStillPending()) {
      out.push({ sourceKey, rule: "zcna_file", title: task.title, priority: task.priority as TaskPriority, dueAt: dateStr(task.dueAt), workerId: task.workerId, factoryId: task.factoryId, contractId: task.contractId, autoParams: (task.autoParams ?? {}) as Record<string, unknown>, assign: { factoryId: null } });
    }
  }
  // 8b. Зголошення нового працівника (services/hireRegistration.ts): задача живе, поки нема ZUA цієї фірми
  //     після задачі (студент до 26 / «ZUA вже була» — лише вручну); умова відкликана → auto_resolved
  if (on("hire_zus")) {
    const { openHireTasksStillPending } = await import("./hireRegistration");
    for (const { sourceKey, task } of await openHireTasksStillPending()) {
      out.push({ sourceKey, rule: "hire_zus", title: task.title, description: task.description, priority: diffDays(dateStr(task.dueAt) ?? today, today) < 0 ? "urgent" : (task.priority as TaskPriority), dueAt: dateStr(task.dueAt), workerId: task.workerId, factoryId: task.factoryId, contractId: task.contractId, autoParams: (task.autoParams ?? {}) as Record<string, unknown>, assign: { factoryId: null } });
    }
  }

  // 8b. Умова закінчилась — рішення графіковій (services/contractEndDocs.ts)
  if (on("contract_end")) {
    const { collectContractEndCandidates } = await import("./contractEndDocs");
    for (const c of await collectContractEndCandidates(today)) {
      if (legacy.has(c.workerId)) continue;
      out.push({ sourceKey: `contract_end:${c.contractId}:${c.dateTo}`, rule: "contract_end", title: `Умова на ${c.factoryName} закінчилась ${fmtDate(c.dateTo)}: звільнити або продовжити аннексом`, priority: "high", dueAt: addDaysStr(c.dateTo, 3),
        workerId: c.workerId, factoryId: c.factoryId, contractId: c.contractId, autoParams: { workerName: c.workerName, contractId: c.contractId, dateTo: c.dateTo, factoryName: c.factoryName, companyId: c.companyId }, assign: { factoryId: c.factoryId, useScheduler: true } });
    }
  }

  // 8c. Ліміт агенційної праці 18 з 36 місяців (services/aptLimit.ts, #90) — графіковій фабрики
  if (on("apt_limit")) {
    const { aptLimitCandidates } = await import("./aptLimit");
    for (const { workerId, client } of await aptLimitCandidates(ids, lead("apt_limit") ?? 30, today)) {
      const from = client.blockedFrom!, over = from <= today, w = wById.get(workerId)!, fac = client.factories.find(f => f.id === w.factoryId) ?? client.factories.at(-1)!;
      out.push({ sourceKey: `apt_limit:${workerId}:${client.key}`, rule: "apt_limit", title: over ? `Вичерпано 18 місяців агенційної праці: ${client.clientName}` : `${fmtDate(from)} закінчиться ліміт 18 місяців: ${client.clientName}`,
        description: "⚠ З цього дня людину не можна ставити в графік цього клієнта як агенційну\nВирішити: інша фабрика, умова аутсорсингу або закінчення", priority: over ? "urgent" : "high", dueAt: addDaysStr(from, -1),
        workerId, factoryId: fac.id, autoParams: { workerName: w.fullName, clientName: client.clientName, blockedFrom: from, usedDays: client.usedDays }, assign: { factoryId: fac.id, useScheduler: true } });
    }
  }

  // 9. Пропуски без пояснення (графікова фабрики)
  if (on("absence_unexplained")) {
    const after = lead("absence_unexplained") ?? 2;
    const from = addDaysStr(today, -30);
    const rows = await db.select({ id: scheduleEntriesTable.id, workerId: scheduleEntriesTable.workerId, factoryId: scheduleEntriesTable.factoryId, day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
      .from(scheduleEntriesTable).innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
      .where(and(eq(scheduleEntriesTable.status, "absent"), isNull(scheduleEntriesTable.absenceExplainedAt), eq(scheduleEntriesTable.absenceExcused, false), inArray(scheduleEntriesTable.workerId, ids), gte(scheduleWeeksTable.weekStart, addDaysStr(from, -7))));
    const byWorker = new Map<number, { dates: string[]; factoryId: number | null; ids: number[] }>();
    for (const r of rows) {
      const d = entryDateStr(String(r.weekStart), r.day);
      if (d < from || d > addDaysStr(today, -after)) continue;
      const g = byWorker.get(r.workerId) ?? { dates: [], factoryId: r.factoryId, ids: [] };
      g.dates.push(d); g.ids.push(r.id); byWorker.set(r.workerId, g);
    }
    for (const [wid, g] of byWorker) {
      const w = wById.get(wid)!; g.dates.sort();
      out.push({ sourceKey: `absence:${wid}:${g.dates[0]}`, rule: "absence_unexplained", title: `Пропуск без пояснення ${g.dates.map(fmtDate).join(", ")}`, priority: "normal", dueAt: addDaysStr(today, 2),
        workerId: wid, factoryId: g.factoryId ?? w.factoryId, autoParams: { dates: g.dates, entryIds: g.ids, workerName: w.fullName }, assign: { factoryId: g.factoryId ?? w.factoryId, useScheduler: true } });
    }
  }

  // Масові випадки (умови / бракує підстав) по фабриці згортаються в одну задачу на
  // фабрику, коли їх більше за поріг (settings.groupAbove, типово 5) — інакше день
  // деплою дав би сотні однакових задач одній людині. Індивідуальні лишаються, коли
  // випадків мало (їх реально робити по одному).
  const groupAbove = Number((rules.get("settings")?.params as any)?.groupAbove ?? 5);
  const grouped: Candidate[] = [];
  for (const rule of ["contract", "required_missing", "nationality_missing"] as const) {
    const mine = out.filter(c => c.rule === rule);
    const byFac = new Map<number | null, Candidate[]>();
    for (const c of mine) { const l = byFac.get(c.factoryId ?? null) ?? []; l.push(c); byFac.set(c.factoryId ?? null, l); }
    for (const [fid, list] of byFac) {
      if (list.length <= groupAbove) { grouped.push(...list); continue; }
      const names = [...new Set(list.map(c => String(c.autoParams.workerName ?? "")))].filter(Boolean);
      const workerIds = [...new Set(list.map(c => c.workerId).filter((x): x is number => x != null))];
      grouped.push({
        sourceKey: `${rule}:factory:${fid ?? 0}`, rule, priority: "high", dueAt: addDaysStr(today, 14), factoryId: fid, workerId: null,
        title: rule === "contract" ? `Умови на ${facName(fid)}: ${workerIds.length} працівників без чинної умови` : rule === "nationality_missing" ? `Вказати громадянство у ${workerIds.length} працівників на ${facName(fid)}` : `Бракує підстав у ${workerIds.length} працівників на ${facName(fid)}`,
        autoParams: { grouped: true, count: workerIds.length, workerIds, workerNames: names.slice(0, 15) }, assign: { factoryId: fid, useScheduler: rule === "nationality_missing" },
      });
    }
  }
  const restRules = out.filter(c => c.rule !== "contract" && c.rule !== "required_missing" && c.rule !== "nationality_missing");
  out.length = 0; out.push(...restRules, ...grouped);

  // 11. Квоти доступності (#39): наступний тиждень, фабрики в режимі hint/quota — клітинки, де зайнято менше за замовлення.
  //     Одна задача на фабрику й тиждень (ключ availgap:<фабрика>:<тиждень>), зʼявляється за leadDays до понеділка,
  //     зникає сама, коли доступність покрила замовлення або тиждень почався.
  if (on("availability_gap")) {
    const { getNextMonday } = await import("./scheduleGenerator");
    const { quotaMap } = await import("./availabilityQuotas");
    const weekStart = getNextMonday();
    const leadDays = lead("availability_gap") ?? 2;
    if (diffDays(weekStart, today) <= leadDays) {
      const facs = await db.select({ id: factoriesTable.id, name: factoriesTable.name, mode: factoriesTable.availabilityMode })
        .from(factoriesTable).where(and(eq(factoriesTable.usesScheduling, true), inArray(factoriesTable.availabilityMode, ["hint", "quota"])));
      const DAY_LBL: Record<string, string> = { mon: "Пн", tue: "Вт", wed: "Ср", thu: "Чт", fri: "Пт", sat: "Сб", sun: "Нд" };
      for (const f of facs) {
        const qm = await quotaMap(f.id, weekStart);
        // прогалина — коли бодай для якоїсь статі лишилось місце (двоє чоловіків на «1 Ч + 1 Ж» тотал покривають, жіноче місце — ні; ревʼю codex)
        const gaps = Object.entries(qm.cells).filter(([, c]) => c.total > 0 && Math.max(c.free.female, c.free.male, c.free.any) > 0)
          .map(([k, c]) => ({ key: k, day: k.split("-")[0]!, shift: k.split("-")[1]!, total: c.total, taken: c.takenTotal, free: Math.max(c.free.female, c.free.male, c.free.any), freeF: c.free.female, freeM: c.free.male, waitlist: c.waitlist }))
          .sort((a, b) => DAYS.indexOf(a.day as DayOfWeek) - DAYS.indexOf(b.day as DayOfWeek) || a.shift.localeCompare(b.shift));
        if (!gaps.length) continue;
        const lines = gaps.map(g => `${DAY_LBL[g.day] ?? g.day} ${g.shift} зм: вільно ${g.free} з ${g.total}${g.freeF !== g.freeM ? ` (Ж ${g.freeF}, Ч ${g.freeM})` : ""}${g.waitlist ? `, у запасі ${g.waitlist}` : ""}`);
        out.push({
          sourceKey: `availgap:${f.id}:${weekStart}`, rule: "availability_gap", title: `Доступність не покриває замовлення: ${f.name} (тиждень ${weekStart})`,
          description: `Тиждень ${weekStart}, замовлення без доступності:\n${lines.join("\n")}\n\nНагадайте людям заповнити доступність або зменшіть замовлення.`,
          priority: "normal", dueAt: addDaysStr(weekStart, -1), factoryId: f.id,
          autoParams: { weekStart, factoryName: f.name, gaps, count: gaps.length }, assign: { factoryId: f.id, useScheduler: true },
        });
      }
    }
  }

  // 10. Кандидати без руху
  if (on("candidate_stale")) {
    const after = lead("candidate_stale") ?? 1;
    const cands = await db.select().from(candidatesTable).where(and(isNull(candidatesTable.workerId), lt(candidatesTable.nextActionAt, new Date(Date.now() - after * 86400000))));
    for (const c of cands) {
      out.push({ sourceKey: `cand:${c.id}:${dateStr(c.nextActionAt)}`, rule: "candidate_stale", title: `Кандидат без руху: ${c.fullName}`, priority: "normal", dueAt: today,
        candidateId: c.id, factoryId: c.factoryId, autoParams: { stage: c.stage, nextActionAt: dateStr(c.nextActionAt) }, assign: { factoryId: c.factoryId, prefer: c.assignedAdminId ?? null } });
    }
  }
  return out;
}

export interface AutoRunStats { created: number; reopened: number; updated: number; resolved: number; reminded: number; escalated: number; checked: number; autoRequested: number; autoReminded: number }

// Файл від працівника → задача «Перевірити завантажений документ» одразу (не чекаючи ночі).
export async function ensurePendingDocTask(documentId: number): Promise<Task | null> {
  const [d] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, documentId));
  if (!d || d.status !== "pending") return null;
  const sourceKey = `pending:${d.id}`;
  const [ex] = await db.select().from(tasksTable).where(and(eq(tasksTable.sourceKey, sourceKey), inArray(tasksTable.status, OPEN_STATUSES)));
  if (ex) return ex;
  const [w] = await db.select({ id: workersTable.id, fullName: workersTable.fullName, factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, d.workerId));
  if (!w) return null;
  const ty = d.docTypeId ? (await db.select().from(documentTypesTable).where(eq(documentTypesTable.id, d.docTypeId)))[0] : undefined;
  const assignee = await resolveAssignee({ factoryId: w.factoryId, ruleCode: "pending_doc", prefer: d.requestedBy ?? null, docsWorkerId: w.id });
  const { defaultChecklist: dc } = await import("./taskResolve");
  return createTask({ kind: "task", title: `Перевірити завантажений документ: ${ty?.name ?? d.title}`, priority: "high", dueAt: addDaysStr(warsawToday(), 2), assigneeAdminId: assignee, workerId: w.id, factoryId: w.factoryId, documentId: d.id,
    source: "auto:pending_doc", sourceKey, autoParams: { workerName: w.fullName, source: d.source }, checklist: dc("pending_doc", null) }, null);
}

// Задача ZWUA закрита документом? І zwua:<w>, і zwua:<w>:<company> — ZWUA ЦЬОГО звільнення
// (services/zusPairs.ts zwuaCoversFiring: дата/час внесення від дня звільнення + у фірми немає чинного
// зголошення); для задачі по фірмі — ZWUA саме цієї фірми (або без роботодавця на документі).
type ZusRows = Awaited<ReturnType<typeof import("./zusPairs").loadZusPairs>>;
type CoversFn = typeof import("./zusPairs").zwuaCoversFiring;
function zwuaSatisfied(t: Task, docs: Map<number, ZusRows>, covers: CoversFn): boolean {
  const rows = docs.get(t.workerId ?? -1) ?? [];
  const parts = (t.sourceKey ?? "").split(":");
  const fireDate = ((t.autoParams ?? {}) as { fireDate?: string }).fireDate ?? null;
  if (parts.length !== 3) return covers(rows, { fireDate, companyId: null });
  return covers(rows, { fireDate, companyId: Number(parts[2]), fallbackSince: t.createdAt });
}

// Одразу після внесення документа ZWUA (services/documentEvents.ts) — закрити задачі
// виреєстрування цього працівника, не чекаючи нічного прогону (06:30).
export async function resolveZwuaTasksNow(workerId: number): Promise<number> {
  const open = await db.select().from(tasksTable).where(and(eq(tasksTable.source, "auto:termination_zus"), eq(tasksTable.workerId, workerId), inArray(tasksTable.status, OPEN_STATUSES)));
  if (!open.length) return 0;
  const { loadZusPairsMany, zwuaCoversFiring } = await import("./zusPairs");
  const docs = await loadZusPairsMany([workerId]);
  let n = 0;
  for (const t of open) {
    if (!zwuaSatisfied(t, docs, zwuaCoversFiring)) continue;
    await db.update(tasksTable).set({ status: "auto_resolved", completedAt: new Date(), resolutionNote: "документ ZUS ZWUA внесено в профіль", updatedAt: new Date() }).where(eq(tasksTable.id, t.id));
    await logTaskEvent(t.id, "auto_resolved", null);
    n++;
  }
  return n;
}

export async function runAutoTasks(today = warsawToday()): Promise<AutoRunStats> {
  await ensureAutoRules();
  const stats: AutoRunStats = { created: 0, reopened: 0, updated: 0, resolved: 0, reminded: 0, escalated: 0, checked: 0, autoRequested: 0, autoReminded: 0 };
  // спершу автозапити працівникам (self-service типи), потім задачі офісу
  try { const ar = await autoRequestDocuments(today); stats.autoRequested = ar.requested; stats.autoReminded = ar.reminded; }
  catch (e: any) { logger.warn({ err: e?.message }, "doc auto-request failed"); }
  const candidates = await collectCandidates(today);
  // групові задачі ланцюжка powiadomienie живуть своїм синком (списки людей), не кандидатами
  // (так само — списки «звільнення з обліку годин», services/fireReview.ts)
  const existing = (await db.select().from(tasksTable).where(like(tasksTable.source, "auto:%"))).filter(t => t.source !== "auto:ua_notification" && t.source !== "auto:fire_review");
  try { stats.resolved += await (await import("./fireReview")).syncFireReviewTasks(); }
  catch (e: any) { logger.warn({ err: e?.message }, "fire review sync failed"); }
  try { const ua = await (await import("./uaNotification")).syncUaNotificationTasks(today); stats.created += ua.created; stats.updated += ua.updated; stats.resolved += ua.resolved; }
  catch (e: any) { logger.warn({ err: e?.message }, "ua notification sync failed"); }
  const byKey = new Map(existing.filter(t => t.sourceKey).map(t => [t.sourceKey!, t]));
  const seen = new Set<string>();
  for (const c of candidates) {
    seen.add(c.sourceKey);
    let ex = byKey.get(c.sourceKey);
    // ZWUA НОВОГО звільнення: закрита задача з тим самим ключем лишилась від попереднього звільнення (інша
    // дата) — вона не «закрив офіс», її ключ звільняємо, і людина отримує свою задачу (21.12.2026: повернених
    // і звільнених знову синк пропускав, бо бачив done)
    if (ex && c.rule === "termination_zus" && !OPEN_STATUSES.includes(ex.status as any)
      && ((ex.autoParams ?? {}) as { fireDate?: string }).fireDate !== c.autoParams.fireDate) {
      if (await claimFiringTaskKey(c.sourceKey)) continue; // нову вже поставив ланцюжок (або задачу щойно відкрили)
      ex = undefined;
    }
    if (!ex) {
      const assignee = await resolveAssignee({ factoryId: c.assign.factoryId, ruleCode: c.rule, prefer: c.assign.prefer, useScheduler: c.assign.useScheduler, docsWorkerId: DOC_HANDLER_RULES.has(c.rule) ? c.workerId ?? null : null });
      await createTask({ kind: "task", title: c.title, description: c.description ?? null, priority: c.priority, dueAt: c.dueAt, assigneeAdminId: assignee, workerId: c.workerId, factoryId: c.factoryId, documentId: c.documentId, contractId: c.contractId, candidateId: c.candidateId, source: `auto:${c.rule}`, sourceKey: c.sourceKey, autoParams: c.autoParams, checklist: c.autoParams.grouped ? [] : defaultChecklist(c.rule, c.autoParams) }, null);
      stats.created++;
      // «Документ прострочений: копія головному» (макет) — коли виконавець не головний
      if (c.rule === "doc_expired") { const main = await mainAdminId(); if (main && assignee !== main) await notifyAdminById(main, "tasks", `📄 *Прострочений документ* (копія): ${mdEsc(c.title)}\n${mdEsc(String(c.autoParams.workerName ?? ""))} · виконавець: ${mdEsc(await adminName(assignee))}`, { parse_mode: "Markdown" }).catch(() => {}); }
      continue;
    }
    if (ex.status === "auto_resolved") {
      // причина повернулась — та сама задача оживає
      await db.update(tasksTable).set({ status: "open", title: c.title, priority: c.priority, dueAt: c.dueAt, autoParams: c.autoParams, remindersSent: [], completedAt: null, completedById: null, resolutionNote: null, escalatedAt: null, updatedAt: new Date() }).where(eq(tasksTable.id, ex.id));
      await logTaskEvent(ex.id, "reopened", null, { rule: c.rule });
      if (ex.assigneeAdminId) await notifyAdminById(ex.assigneeAdminId, "tasks", `🔁 *Знову актуально*: ${mdEsc(c.title)}${c.dueAt ? `\nдо ${fmtDate(c.dueAt)}` : ""}`, { parse_mode: "Markdown" }).catch(() => {});
      stats.reopened++;
      continue;
    }
    if (ex.status === "done" || ex.status === "cancelled") continue; // закрив офіс — не воскрешаємо
    // правила зі строком «сьогодні + N» (не з дати документа) інакше щодня переписували б dueAt і
    // задача ніколи не ставала простроченою — тримаємо перший призначений строк
    const dueAt = RELATIVE_DUE_RULES.has(c.rule) && ex.dueAt ? dateStr(ex.dueAt) : c.dueAt;
    const descChanged = c.description !== undefined && (ex.description ?? null) !== (c.description ?? null);
    // групова задача: склад людей міг змінитись при тій самій кількості (один вибув, інший додався) —
    // заголовок однаковий, але workerIds/workerNames треба перезаписати (ревʼю codex 09.10.2026)
    const idsOf = (p: unknown) => [...((p as { workerIds?: number[] } | null)?.workerIds ?? [])].sort((a, b) => a - b).join(",");
    const groupChanged = !!c.autoParams.grouped && idsOf(ex.autoParams) !== idsOf(c.autoParams);
    const changed = ex.title !== c.title || dateStr(ex.dueAt) !== dueAt || ex.priority !== c.priority || descChanged || groupChanged;
    // бекфіл дефолтного чекліста для задач, створених до появи чеклістів (лише якщо порожній)
    // (і заміна старого чекліста без auto-ключів, поки в ньому нічого не відмічено)
    const exList = (ex.checklist ?? []) as { done: boolean; auto?: string }[];
    const stale = exList.length > 0 && !exList.some(x => x.auto) && !exList.some(x => x.done);
    const defaults = (!exList.length || stale) && !c.autoParams.grouped ? defaultChecklist(c.rule, c.autoParams) : [];
    if (changed || defaults.length) {
      await db.update(tasksTable).set({ title: c.title, priority: c.priority, dueAt, autoParams: c.autoParams, updatedAt: new Date(), ...(descChanged ? { description: c.description ?? null } : {}), ...(defaults.length ? { checklist: normalizeChecklist(defaults) } : {}) }).where(eq(tasksTable.id, ex.id));
      if (ex.priority !== c.priority) await logTaskEvent(ex.id, "priority", null, { from: ex.priority, to: c.priority });
      if (changed) stats.updated++;
    }
  }
  // причина зникла → вирішено автоматично
  for (const ex of existing) {
    if (!ex.sourceKey || seen.has(ex.sourceKey) || !OPEN_STATUSES.includes(ex.status as any)) continue;
    await db.update(tasksTable).set({ status: "auto_resolved", completedAt: new Date(), resolutionNote: "причина зникла (перевірка системи)", updatedAt: new Date() }).where(eq(tasksTable.id, ex.id));
    await logTaskEvent(ex.id, "auto_resolved", null);
    stats.resolved++;
  }
  // авто-чекліст відкритих автозадач (запит надіслано / файл прийшов / підтверджено / умова …)
  try {
    const { buildTaskResolution } = await import("./taskResolve");
    const openAuto = await db.select().from(tasksTable).where(and(inArray(tasksTable.status, OPEN_STATUSES), sql`${tasksTable.source} like 'auto:%'`, sql`jsonb_array_length(${tasksTable.checklist}) > 0`));
    for (const t of openAuto) { try { if ((await buildTaskResolution(t)).checklistChanged) stats.checked++; } catch { /* best-effort */ } }
  } catch (e: any) { logger.warn({ err: e?.message }, "auto checklist sync failed"); }
  const rem = await sendReminders(today);
  stats.reminded = rem.reminded; stats.escalated = rem.escalated;
  logger.info(stats, "auto tasks run");
  return stats;
}

// Нагадування за драбиною (автозадачі: 60/30/14/7/0; ручні: 1/0) + ескалація головному.
// Кроки драбини лише фіксуються (їх видно в ранковому дайджесті й у панелі); окреме повідомлення
// в бот — тільки коли строк сьогодні або прострочено не більше FRESH_OVERDUE_DAYS (рішення
// власника 06.12.2026: за 10 тижнів бот надіслав 4 тис. нагадувань, і їх перестали читати),
// не більше MAX_INDIVIDUAL на людину за прогін, решта одним підсумком. Ескалація лише ставить
// позначку на задачі — головному вона йде раз на тиждень зведенням по людях
// (sendWeeklyControlReport), а не списком задач щодня.
const MAX_INDIVIDUAL = 10;
const FRESH_OVERDUE_DAYS = 3;
export async function sendReminders(today = warsawToday()): Promise<{ reminded: number; escalated: number }> {
  const s = await loadTaskSettings();
  let reminded = 0, escalated = 0;
  const open = await db.select().from(tasksTable).where(and(inArray(tasksTable.status, OPEN_STATUSES), sql`${tasksTable.dueAt} is not null`));
  const main = await mainAdminId();
  const escalations: Task[] = [];
  const perAdmin = new Map<number, { t: Task; daysLeft: number }[]>();
  for (const t of open) {
    const due = dateStr(t.dueAt)!;
    if (t.snoozedUntil && dateStr(t.snoozedUntil)! > today) continue;
    const daysLeft = diffDays(due, today);
    const ladder = t.source.startsWith("auto:") ? s.ladder : s.manualLadder;
    const sent = (t.remindersSent ?? []) as number[];
    const dueSteps = ladder.filter(step => daysLeft <= step && !sent.includes(step));
    if (dueSteps.length && t.assigneeAdminId && t.kind !== "meeting") {
      await db.update(tasksTable).set({ remindersSent: [...sent, ...dueSteps] }).where(eq(tasksTable.id, t.id));
      await logTaskEvent(t.id, "reminder", null, { steps: dueSteps, daysLeft });
      if (daysLeft <= 0 && daysLeft >= -FRESH_OVERDUE_DAYS) { const l = perAdmin.get(t.assigneeAdminId) ?? []; l.push({ t, daysLeft }); perAdmin.set(t.assigneeAdminId, l); }
      reminded++;
    }
    if (t.kind === "meeting" && daysLeft === 1 && !sent.includes(1)) {
      // зустріч: за день учасникам
      const parts = await db.select({ adminId: sql<number>`admin_id` }).from(sql`task_assignees`).where(sql`task_id = ${t.id}`);
      for (const p of parts) await notifyAdminById(p.adminId, "tasks", `🗓 Завтра${t.dueTime ? ` о ${t.dueTime}` : ""}: *${mdEsc(t.title)}*${t.place ? ` · ${mdEsc(t.place)}` : ""}`, { parse_mode: "Markdown" }).catch(() => {});
      await db.update(tasksTable).set({ remindersSent: [...sent, 1] }).where(eq(tasksTable.id, t.id));
      reminded++;
    }
    if (daysLeft <= -s.escalationDays && !t.escalatedAt && main && t.assigneeAdminId !== main) escalations.push(t);
  }
  for (const [adminId, list] of perAdmin) {
    list.sort((a, b) => a.daysLeft - b.daysLeft);
    // однотипні задачі «по людині» (ZWUA, зголошення ZUS, документи звільнення) — одне нагадування на фірму/фабрику
    const { loadTaskStacks, foldStacks, stackSummary } = await import("./taskStacks");
    const items = foldStacks(list.map(x => ({ id: x.t.id, ...x })), await loadTaskStacks(list.map(x => x.t)));
    for (const it of items.slice(0, MAX_INDIVIDUAL)) {
      if (it.stack) {
        const sum = stackSummary(it.tasks.map(x => ({ workerId: x.t.workerId })));
        await notifyAdminById(adminId, "tasks", `⏰ *строк настав*: 📚 ${mdEsc(it.stack.label)} — *${sum.people}* людей`,
          { parse_mode: "Markdown", reply_markup: { inline_keyboard: taskPanelUrl() ? [[{ text: "🔗 Список у панелі", url: `${taskPanelUrl()}/tasks` }]] : [] } }).catch(() => {});
        continue;
      }
      const { t, daysLeft } = it.task;
      const label = daysLeft < 0 ? `прострочено ${-daysLeft} дн.` : daysLeft === 0 ? "строк сьогодні" : `за ${daysLeft} дн.`;
      const rows: { text: string; callback_data?: string; url?: string }[][] = [[{ text: "✅ Готово", callback_data: `tsk:done:${t.id}` }, { text: "⏰ Завтра", callback_data: `tsk:snooze:${t.id}` }, ...(taskPanelUrl() ? [{ text: "🔗 Відкрити", url: `${taskPanelUrl()}/tasks?task=${t.id}` }] : [])]];
      const ctxButtons = await taskContextButtons(t);
      if (ctxButtons.length) rows.push(ctxButtons);
      await notifyAdminById(adminId, "tasks", `⏰ *${mdEsc(label)}*: ${mdEsc(t.title)}${(t.autoParams as any)?.workerName ? `\n${mdEsc(String((t.autoParams as any).workerName))}` : ""}`,
        { parse_mode: "Markdown", reply_markup: { inline_keyboard: rows } }).catch(() => {});
    }
    if (items.length > MAX_INDIVIDUAL) await notifyAdminById(adminId, "tasks", `📋 …і ще ${items.length - MAX_INDIVIDUAL} нагадувань — у панелі «Задачі»`, {}).catch(() => {});
  }
  for (const t of escalations) {
    await db.update(tasksTable).set({ escalatedAt: new Date() }).where(eq(tasksTable.id, t.id));
    await logTaskEvent(t.id, "escalated", null, { to: main });
  }
  escalated = escalations.length;
  return { reminded, escalated };
}

// Список адмінів для пікерів (без web-only водіїв) — той самий фільтр, що бот
export async function officeAdmins() {
  return db.select({ id: adminsTable.id, name: adminsTable.name, role: adminsTable.role, isMain: adminsTable.isMain, hasTelegram: sql<boolean>`${adminsTable.telegramId} is not null` })
    .from(adminsTable).where(and(ne(adminsTable.role, "driver"), isNull(adminsTable.deactivatedAt))).orderBy(adminsTable.name);
}
export { lte };
