// Типи модуля «Задачі» (routes/tasks.ts) — окремий файл, щоб не роздувати api.ts.
export type TaskKind = "task" | "group" | "meeting";
export type TaskStatus = "open" | "in_progress" | "review" | "done" | "cancelled" | "auto_resolved";
export type TaskPriority = "low" | "normal" | "high" | "urgent";
export type ChecklistItem = { id: string; text: string; done: boolean; doneBy?: number | null; doneAt?: string | null; auto?: string };
export interface UploadInfo { id: number; title: string; typeName: string | null; fileUrl: string; isImage: boolean; uploadedAt: string | null; status: string }
export type Recurrence = { freq: "daily" | "weekly" | "monthly"; interval?: number; weekday?: number; monthday?: number; until?: string | null };

export interface TaskRow {
  id: number; kind: TaskKind; title: string; description: string | null; status: TaskStatus; priority: TaskPriority;
  dueAt: string | null; dueTime: string | null; durationMin: number | null; place: string | null;
  plannedFor: string | null; plannedTime: string | null; snoozedUntil: string | null; rolloverCount: number;
  creatorAdminId: number | null; assigneeAdminId: number | null; reviewRequired: boolean;
  workerId: number | null; factoryId: number | null; documentId: number | null; contractId: number | null; candidateId: number | null;
  source: string; sourceKey: string | null; autoParams: Record<string, unknown> | null;
  checklist: ChecklistItem[]; recurrence: Recurrence | null; remindersSent: number[];
  completedAt: string | null; completedById: number | null; resolutionNote: string | null; createdAt: string; updatedAt: string;
  assigneeName: string | null; creatorName: string | null; completedByName: string | null;
  worker: { id: number; fullName: string; workerCode: string | null } | null; factoryName: string | null;
  assignees: { adminId: number; name: string | null; status: "pending" | "accepted" | "declined" | "done"; respondedAt?: string | null }[];
  watchers: { adminId: number; name: string | null }[]; // спостерігачі
  agenda: string[]; summary: string | null;           // зустріч: порядок денний, підсумок після «Провели»
  documentTitle: string | null; contractLabel: string | null; candidateName: string | null; // привʼязки
  overdue: boolean; checklistDone: number; checklistTotal: number; commentCount?: number;
  stack?: { key: string; label: string } | null; // стопка однотипних задач по фірмі/фабриці (lib/taskStacks.ts)
}
export interface TaskAttachment { path: string; name: string; mime: string; size: number }
export interface TaskComment { id: number; adminId: number | null; name: string | null; body: string; mentions?: number[]; attachments?: TaskAttachment[]; createdAt: string }
export interface TaskEvent { id: number; adminId: number | null; name: string | null; kind: string; payload: Record<string, unknown> | null; createdAt: string }
// «Як вирішити» — контекст автозадачі і дії (services/taskResolve.ts)
export interface TaskAction { code: string; label: string; kind: "api" | "link" | "modal"; href?: string; needsNote?: boolean; notePlaceholder?: string; confirm?: string; primary?: boolean; done?: string | null; bot?: boolean }
export interface TaskContext {
  rule: string | null; why: string; closesWhen: string | null;
  worker?: { id: number; fullName: string; telegram: boolean; nationality: string | null; language: string | null; factoryId: number | null } | null;
  document?: { id: number; title: string; typeName: string | null; typeCode: string | null; docTypeId: number | null; number: string | null; expiresAt: string | null; issuedAt?: string | null; status: string; fileUrl: string | null; hasFile: boolean; isImage: boolean; requestedAt: string | null; reviewNote: string | null; updatedAt: string | null } | null;
  uploads?: UploadInfo[];
  contract?: { id: number | null; status: string | null; dateTo: string | null; factoryId: number | null; factoryName: string | null; code: string | null } | null;
  change?: { id: number; oldValue: string | null; newValue: string | null; effectiveDate: string | null } | null;
  missing?: { code: string; name: string; docTypeId: number | null }[];
  absences?: string[];
  reasons?: { code: string; axis?: string; severity?: string; params?: Record<string, unknown> }[];
  ua?: { stage: 1 | 2; rows: UaRow[] }; // ланцюжок powiadomienie UA (групова задача)
  fireReview?: { rows: FireReviewRow[]; done: FireReviewDone[] }; // звільнення з обліку годин (групова задача)
}
// рядок людини в задачі «звільнення з обліку годин»: check — уже звільнений, перевіряється сама дата;
// last — останній слід роботи (exact=false — лише з точністю до місяця, точну дату дає lastExact)
export interface FireReviewPoint { date: string; source: string; exact: boolean }
// elsewhere — слід роботи на ІНШИХ фабриках (людину могли перевести): live — фабрика вже в профілі; sameCompany — та сама фірма
export interface FireReviewElsewhere extends FireReviewPoint { factoryId: number; factoryName: string; live: boolean; sameCompany: boolean }
export interface FireReviewRow { id: number; name: string; factoryId: number | null; month: string | null; check?: boolean; active: boolean; firedDate: string | null; otherFactories: number; last: (FireReviewPoint & { lastExact: FireReviewPoint | null }) | null; elsewhere?: FireReviewElsewhere[] }
export interface FireReviewDone { id: number; name: string; outcome: "fired" | "factory_end" | "transfer" | "keep" | "vacation" | "not_started" | "date" | "date_ok" | "gone"; date?: string | null }
// рядок людини в груповій задачі powiadomienie
export interface UaRow { attended?: boolean; id: number; name: string; factoryId: number | null; factoryName: string | null; companyId?: number | null; companyName?: string | null; start: string | null; dueAt: string; daysLeft: number; sentAt?: string | null; submittedAt?: string | null; fired?: boolean; missing: string[]; docId: number | null; docFileUrl: string | null; nationality: string | null; steps: { data: boolean; submitted: boolean; entered: boolean } }
export interface UaCardField { key: string; label: string; value: string; required?: boolean; source?: string }
export interface UaCard { workerId: number; name: string; groups: { title: string; fields: UaCardField[] }[]; missing: string[] }
export interface TaskResolution { context: TaskContext; actions: TaskAction[] }
export interface TaskDetail extends TaskRow { comments: TaskComment[]; events: TaskEvent[]; resolution?: TaskResolution; can: { edit: boolean; reassign: boolean; handoverOnly?: boolean; review: boolean; participant: boolean } }
export interface MyDay {
  date: string; overdue: TaskRow[]; today: TaskRow[]; meetings: TaskRow[]; planned: TaskRow[]; newOvernight: TaskRow[]; doneToday: TaskRow[];
  stats: { done: number; total: number; plannedMin: number }; counters: TaskCounters;
}
export interface TaskCounters { overdue: number; today: number; week: number; meetingsToday: number }
export interface TaskAdmin { id: number; name: string; role: string; isMain: boolean; hasTelegram: boolean }
export interface TaskControlRow { adminId: number; name: string; role: string; open: number; overdue: number; done: number; avgDays: number | null; auto: number; manual: number }
export interface TaskTemplate { id: number; name: string; kind: TaskKind; titleTemplate: string; description: string | null; checklist: string[]; defaultAssigneeAdminId: number | null; reviewRequired: boolean; dueInDays: number | null; recurrence: Recurrence | null; trigger: "manual" | "worker_created" | "worker_fired"; isActive: boolean }
export interface AutoRuleRow { code: string; label: string; description: string; enabled: boolean; leadDays: number | null; fallbackAdminId: number | null; scheduler?: boolean; params?: Record<string, unknown> }
export interface TaskSettings { ladder: number[]; manualLadder: number[]; escalationDays: number; digestTime: string; eveningTime: string; skipWeekends: boolean; rollover: boolean; groupAbove?: number; autoRequest: boolean; workerLadder: number[]; silenceDays: number; officeThresholdDays: number; legacyBefore?: string | null }

export const STATUS_LABEL: Record<TaskStatus, string> = { open: "нова", in_progress: "в роботі", review: "на перевірці", done: "виконано", cancelled: "скасовано", auto_resolved: "вирішено автоматично" };
export const STATUS_BADGE: Record<TaskStatus, "slate" | "blue" | "amber" | "green" | "rose"> = { open: "slate", in_progress: "blue", review: "amber", done: "green", cancelled: "slate", auto_resolved: "green" };
export const PRIORITY_LABEL: Record<TaskPriority, string> = { low: "низький", normal: "звичайний", high: "високий", urgent: "терміново" };
export const PRIORITY_CLS: Record<TaskPriority, string> = { low: "bg-slate-100 text-slate-500", normal: "bg-slate-100 text-slate-600", high: "bg-amber-100 text-amber-700", urgent: "bg-rose-100 text-rose-700" };
export const PRIORITY_BORDER: Record<TaskPriority, string> = { low: "border-l-slate-200", normal: "border-l-slate-300", high: "border-l-amber-400", urgent: "border-l-rose-500" };
export const SOURCE_LABEL: Record<string, string> = {
  manual: "ручна", "auto:doc_expiring": "авто · документ", "auto:doc_expired": "авто · прострочений документ", "auto:contract": "авто · умова",
  "auto:obligation": "авто · обов'язок", "auto:required_missing": "авто · бракує підстави", "auto:pending_doc": "авто · перевірка файлу",
  "auto:payroll_change": "авто · виплати", "auto:review_required": "авто · перевірка", "auto:absence_unexplained": "авто · пропуск", "auto:candidate_stale": "авто · рекрутинг",
  feedback: "зголошення", "auto:doc_no_response": "авто · не надіслав документ", "auto:ua_notification": "авто · powiadomienie", "auto:termination_zus": "авто · ZUS: виреєстрування (ZWUA)", "auto:hire_zus": "авто · ZUS: зголошення (ZUA / студент — Gratyfikant)", "auto:termination_doc": "авто · звільнення: документи", "auto:fire_review": "авто · звільнення з обліку годин", "auto:permit_end": "авто · звільнення: анулювати дозвіл на працю", "auto:cash_payout_scan": "авто · скан Dowodu wypłaty", "auto:apt_limit": "авто · ліміт 18 місяців",
};
// Групи у фільтрі «Джерело» (зголошення #13, 03.11.2026): ZUS-зголошення й виреєстрування поруч,
// плюс груповий пункт — у value кілька джерел через кому (бекенд → inArray)
export const SOURCE_GROUPS: { label: string; all?: { value: string; label: string }; keys: string[] }[] = [
  { label: "ZUS і звільнення", all: { value: "hire_zus,termination_zus", label: "ZUS: зголошення + виреєстрування" }, keys: ["hire_zus", "termination_zus", "termination_doc", "permit_end", "fire_review"] },
  { label: "Документи й легальність", keys: ["doc_expiring", "doc_expired", "pending_doc", "doc_no_response", "required_missing", "contract", "obligation", "ua_notification", "review_required", "apt_limit"] },
];
export const KIND_LABEL: Record<TaskKind, string> = { task: "задача", group: "групова", meeting: "зустріч" };
export const RULE_LABEL: Record<string, string> = {
  doc_expiring: "документ спливає", doc_expired: "документ прострочений", contract: "умова", obligation: "обовʼязок", required_missing: "бракує підстави",
  pending_doc: "перевірка файлу", payroll_change: "зміна виплат", review_required: "перевірка движка", absence_unexplained: "пропуск без пояснення", candidate_stale: "кандидат без руху",
  doc_no_response: "не надіслав документ", ua_notification: "powiadomienie UA", termination_zus: "ZUS ZWUA після звільнення", hire_zus: "зголошення нового працівника", termination_doc: "документ звільнення", fire_review: "звільнення з обліку годин", permit_end: "анулювати дозвіл на працю", cash_payout_scan: "скан Dowodu wypłaty", apt_limit: "ліміт 18 місяців",
};

// ── «Календар працівників» (GET /workers-calendar) ──
export type CalKind = "doc" | "contract" | "obligation" | "absence" | "vacation" | "hostel" | "birthday" | "start" | "end" | "termination" | "task" | "shift" | "created";
export interface CalEvent {
  id: string; kind: CalKind; date: string; title: string; detail?: string | null;
  workerId: number; workerName: string; factoryId: number | null; factoryName: string | null;
  severity: "info" | "warn" | "danger"; taskId?: number; docId?: number;
}
export const CAL_KINDS: CalKind[] = ["doc", "contract", "obligation", "absence", "vacation", "hostel", "birthday", "start", "end", "termination", "task", "created", "shift"];
// зміни з графіку і «нові в системі» — вимкнені фільтри (вмикаються чипом)
export const CAL_KINDS_DEFAULT: CalKind[] = CAL_KINDS.filter(k => k !== "shift" && k !== "created");
export const CAL_KIND_LABEL: Record<CalKind, string> = { doc: "документи", contract: "умови", obligation: "обовʼязки", absence: "відпрошування", vacation: "відпустки / поза обліком", hostel: "хостел", birthday: "дні народження", start: "перший робочий день", end: "останній робочий день", termination: "звільнення", task: "задачі", shift: "зміни з графіку", created: "нові в системі" };
// повні класи (Tailwind v4 сканує літерали); дарк — через CSS-змінні
export const CAL_KIND_CLS: Record<CalKind, string> = {
  doc: "bg-amber-100 text-amber-800", contract: "bg-violet-100 text-violet-800", obligation: "bg-rose-100 text-rose-800", absence: "bg-sky-100 text-sky-800",
  birthday: "bg-pink-100 text-pink-800", start: "bg-emerald-100 text-emerald-800", end: "bg-slate-200 text-slate-700", termination: "bg-red-100 text-red-800", task: "bg-blue-100 text-blue-800",
  vacation: "bg-teal-100 text-teal-800", hostel: "bg-orange-100 text-orange-800", shift: "bg-slate-100 text-slate-500", created: "bg-indigo-100 text-indigo-800",
};
export const CAL_KIND_DOT: Record<CalKind, string> = { doc: "bg-amber-500", contract: "bg-violet-500", obligation: "bg-rose-500", absence: "bg-sky-500", vacation: "bg-teal-500", hostel: "bg-orange-500", birthday: "bg-pink-500", start: "bg-emerald-500", end: "bg-slate-500", termination: "bg-red-500", task: "bg-blue-500", shift: "bg-slate-400", created: "bg-indigo-500" };
export const fmtD = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : "");
export const fmtDShort = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : "");
export const todayStr = () => new Date().toLocaleDateString("sv-SE");
export const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00"); x.setDate(x.getDate() + n); return x.toLocaleDateString("sv-SE"); };
export const weekdayIdx = (d: string) => (new Date(d + "T00:00:00").getDay() + 6) % 7; // 0=Пн
export const DAY_SHORT = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"];
export const MONTHS_GEN = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
export const MONTHS_NOM = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
