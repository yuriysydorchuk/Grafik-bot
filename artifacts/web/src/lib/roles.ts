// Role + capability CATALOGUES (mirror of api-server/src/lib/roles.ts). Role MEMBERSHIP
// comes from the API per-user (me.caps / me.pages); this file only holds the fixed
// capability/page keys + labels and the pure access helpers. Keep keys in sync with the backend.
export type Role = string;
export const OWNER = "owner";

// Action capabilities a role can be granted.
export const CAP_KEYS = ["editData", "viewFinance", "factoryRates", "assignDrivers", "deleteWorkers", "viewWorkers", "svodni", "svodniSensitive", "costInvoices", "invoiceScan", "fuel", "hostelOps", "cleaning", "workerDocs", "legalization", "tasksGroup", "tasksManage", "workerPay", "blacklist", "workerLifecycle", "advances", "signupLinks", "workerNote", "mergeWorkers", "workerProfile", "contractData"] as const;
export type Capability = (typeof CAP_KEYS)[number];
export const CAP_LABEL: Record<Capability, string> = {
  editData: "Редагувати дані (графіки, замовлення, фабрики, працівники)",
  viewFinance: "Фінанси (ставки, рахунки)",
  factoryRates: "Ставки фабрик (оплата працівникам і ставка клієнту; без NIP/P&L)",
  assignDrivers: "Водійські дії (борд, призначення, посадка)",
  deleteWorkers: "Видаляти працівників назавжди",
  viewWorkers: "Переглядати працівників (лише перегляд, без editData — без редагування)",
  svodni: "Сводні (офіційна частина: фактичні години, ставки, до виплати)",
  svodniSensitive: "Сводні — закритий шар (księgowość, готівка)",
  costInvoices: "Фактури коштові (внесення і оплати — для бухгалтерії)",
  invoiceScan: "Сканування фактур у боті (кнопка «📄 Фактура»)",
  fuel: "Пальне (фактури Orlen, аналітика по містах/водіях/авто)",
  hostelOps: "Хостели — операційне ведення (кімнати, проживання, платежі мешканців)",
  cleaning: "Прибирання — окремий бізнес (вспульноти: дохід, винагродження, видатки, P&L)",
  workerDocs: "Документи й підписання (паспортні дані, анкети, умови працівників)",
  legalization: "Легалізація (документи зі строками й номерами, справи, правила легальності)",
  tasksGroup: "Групові задачі та зустрічі (скликати зустрічі, ставити задачі кільком)",
  tasksManage: "Керувати задачами (перепризначати чужі, автоправила, контроль)",
  workerPay: "Зарплата працівника в профілі — лише перегляд (години, ставка нетто, премії, потрачення, до виплати; без konto/готівки)",
  blacklist: "Чорний список — вносити людей з причиною і прибирати з нього",
  workerLifecycle: "Запрошувати й звільняти працівників (лінк «скан + анкета → бот», звільнення, виповідзення, повернення, фабрика профілю без фабрики) — без решти редагування",
  mergeWorkers: "Обʼєднувати дублі профілів (кнопка «Дубль?» у профілі) — без решти редагування",
  workerProfile: "Правити основні дані профілю (імʼя, друге імʼя, PESEL, стать, посада, фабрика, фірма) — без решти редагування",
  contractData: "Дані для умов: офіційна назва клієнта, місце роботи, назва посади й обовʼязки в умові (Налаштування → Дані для умов) — без решти налаштувань",
  advances: "Залічки й потрачення — залічки, бадання, одяг (вносити, редагувати, передавати до виплати); без сводних",
  signupLinks: "Лінки реєстрації працівників — персональний лінк/QR на фабрику (веб і бот), «хто привів» у профілі",
  workerNote: "Примітка в профілі працівника — читати й писати (без решти закритого шару сводних)",
};

// Режим ролі «лише перегляд» — прапорець у roles.caps, НЕ capability (дзеркало бекенду):
// owner його не має, can() його не бачить. Мутації блокує сервер (authRequired).
export const READ_ONLY = "readOnly";
export const READ_ONLY_LABEL = "🔒 Лише перегляд — жодних змін (обрані сторінки й дії — тільки для читання; у боті без офісного меню)";

// Pages a role can be granted access to (nav + route guards).
export const PAGE_LABEL: Record<string, string> = {
  "/": "Огляд", "/schedule": "Графік", "/driver-shifts": "Зміни водіїв",
  "/orders": "Замовлення", "/availability": "Доступність", "/reliability": "Надійність",
  "/hours": "Облік годин", "/absences": "Відсутності", "/advances": "Аванси", "/trips": "Поїздки",
  "/mileage": "Звіт по пробігу",
  "/reports": "Звіти", "/finance": "Фінанси", "/bank": "Витяги", "/cash": "Каса", "/cashflow": "Кешфлоу", "/cfo": "CFO", "/analytics": "Аналітика", "/balance": "Баланс", "/obligations": "Належності", "/cost-invoices": "Фактури", "/pnl": "P&L", "/payroll": "Зарплати", "/svodni": "Сводні", "/hostels": "Хостели", "/penalties": "Штрафи", "/fuel": "Пальне", "/cleaning": "Прибирання", "/settings": "Налаштування",
  "/workers": "Працівники", "/recruitment": "Рекрутинг", "/broadcast": "Розсилка", "/sms-campaigns": "SMS-кампанії",
  "/drivers": "Водії", "/fleet": "Автопарк", "/transport": "Транспорт", "/clothing": "Одяг", "/factories": "Фабрики", "/admins": "Адміни",
  "/sushi": "Суші (проєкт)", "/andros": "Андрос (проєкт)",
  "/contracts": "Документи й умови",
  "/document-templates": "Бібліотека шаблонів документів",
  "/legalization": "Легалізація",
  "/contract-renewal": "Продовження умов",
  "/tasks": "Задачі",
  "/workers-calendar": "Календар працівників",
  "/signup-links": "Лінки реєстрації",
};
export const PAGE_KEYS = Object.keys(PAGE_LABEL);

// Bot notification types a role can be subscribed to — independent of caps.
// Owner is NOT auto-included here (unlike caps/pages) — plain per-role list.
export const NOTIFY_KEYS = [
  "no_show", "cancellation", "hours_correction", "advance", "substitution", "availability_change",
  "absence_warning", "weekly_summary", "finance_alerts", "tasks", "sms", "feedback",
] as const;
export type NotifyType = (typeof NOTIFY_KEYS)[number];
export const NOTIFY_LABEL: Record<NotifyType, string> = {
  no_show: "🔴 Невихід на зміну",
  cancellation: "❌ Скасування зміни",
  hours_correction: "⚠️ Помилка в годинах фабрики",
  advance: "💰 Запит на аванс",
  substitution: "🔁 Заміна на зміні (графік)",
  availability_change: "📋 Зміна доступності працівника",
  absence_warning: "🟡 Повторні пропуски (попередження)",
  weekly_summary: "🤖 Тижневий звіт розсилки нагадувань",
  finance_alerts: "💳 Фінансові алерти (банк / KSeF / komornik)",
  tasks: "📋 Задачі (призначено мені, нагадування, дайджест, зустрічі)",
  sms: "📨 SMS-кампанії (денний звіт хвилі, завершення кампанії)",
  feedback: "🐞 Зголошення з панелі (нові проблеми/побажання, вечірній підсумок)",
};

// The resolved access carried on the current user (from /auth/me).
export type Access = { role?: string | null; isMain?: boolean; caps?: string[]; pages?: string[]; canInviteRoles?: string[] } | null | undefined;

// owner is the immutable superuser → always allowed.
export function can(me: Access, cap: Capability): boolean {
  if (!me) return false;
  if (me.role === OWNER) return true;
  return !!me.caps?.includes(cap);
}
export function isReadOnly(me: Access): boolean {
  return !!me && me.role !== OWNER && !me.isMain && !!me.caps?.includes(READ_ONLY);
}
export function canAccessPage(me: Access, path: string): boolean {
  if (!me) return false;
  // /admins — головний адмін (користувачі/ролі) або делегат запрошень (бачить лише свої запрошення)
  if (path === "/admins") return !!me.isMain || !!me.canInviteRoles?.length;
  if (path === "/security") return !!me.isMain; // sessions — head admin only
  if (path === "/feedback") return !!me.isMain; // зголошення з панелі — лише головний (віджет є в усіх)
  if (path === "/replays") return !!me.isMain; // записи екрана працівників — лише головний (рішення власника)
  if (me.role === OWNER) return true;
  return !!me.pages?.includes(path);
}
