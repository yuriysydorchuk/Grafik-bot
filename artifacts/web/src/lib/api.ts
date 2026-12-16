import { record, prompt } from "./breadcrumbs";
// Роль «лише перегляд» (сервер, authRequired → 403 code=readOnly) — повідомлення мовою панелі.
function errorMessage(data: any, status: number): string {
  if (data?.code === "readOnly") {
    let en = false;
    try { en = localStorage.getItem("lang") === "en"; } catch { /* ignore */ }
    return en ? "View-only mode: this role cannot make changes" : "Режим перегляду: ця роль не може вносити змін";
  }
  return data?.error || `Помилка ${status}`;
}

// «Хлібні крихти» для зголошень (lib/breadcrumbs.ts): кожен запит — метод, шлях (без /api),
// статус, час і X-Request-Id відповіді; 5xx → підказка «Зголосити?». Запити поза api()/upload()
// крихт не лишають — новий fetch до /api краще вести через ці обгортки.
function crumb(method: string, path: string, res: Response | null, started: number) {
  const status = res?.status ?? 0;
  const reqId = res?.headers.get("X-Request-Id") ?? undefined;
  record({ type: "api", text: `${method} ${path.split("?")[0]}`, status, ms: Date.now() - started, reqId });
  if (status >= 500 && !/\/feedback(\/|$)/.test(path)) prompt({ origin: "api5xx", message: `${method} ${path.split("?")[0]} → ${status}${reqId ? ` (req ${reqId})` : ""}` });
}

// Thin fetch wrapper — same-origin, cookie session.
export async function api<T = any>(path: string, opts: RequestInit = {}): Promise<T> {
  const started = Date.now();
  const method = (opts.method ?? "GET").toUpperCase();
  let res: Response;
  const send = () => fetch(`/api${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json", "X-Requested-With": "grafik", "X-Grafik-Page": location.pathname, ...(opts.headers || {}) },
    ...opts,
  });
  try {
    res = await send();
    // Разовий обрив між проксі й сервером (502/503/504 — зголошення #22: Caddy взяв зʼєднання, яке Node
    // щойно закрив) — читання безпечно повторити один раз; мутації не повторюємо ніколи.
    if (method === "GET" && (res.status === 502 || res.status === 503 || res.status === 504)) {
      crumb(method, path, res, started);
      await new Promise(r => setTimeout(r, 400));
      res = await send();
    }
  } catch (e) { crumb(method, path, null, started); throw e; }
  crumb(method, path, res, started);
  if (res.status === 401) {
    // session expired — bounce to login
    if (!location.pathname.startsWith("/login")) location.href = "/login";
    throw new Error("unauthorized");
  }
  const text = await res.text();
  // проксі може віддати HTML (502/504) — не-JSON не має вибухати SyntaxError-ом
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    // статус і тіло відповіді доступні обробникам (напр. 409 «схожий працівник»)
    const err: any = new Error(errorMessage(data, res.status));
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data as T;
}

export const get = <T = any>(p: string) => api<T>(p);
export const post = <T = any>(p: string, body?: any) => api<T>(p, { method: "POST", body: JSON.stringify(body ?? {}) });
export const put = <T = any>(p: string, body?: any) => api<T>(p, { method: "PUT", body: JSON.stringify(body ?? {}) });
export const patch = <T = any>(p: string, body?: any) => api<T>(p, { method: "PATCH", body: JSON.stringify(body ?? {}) });
export const del = <T = any>(p: string) => api<T>(p, { method: "DELETE" });

// Multipart upload — let the browser set the multipart boundary itself, so we
// must omit the JSON Content-Type that `api()` sends by default.
export async function upload<T = any>(p: string, form: FormData): Promise<T> {
  const started = Date.now();
  let res: Response;
  try { res = await fetch(`/api${p}`, { method: "POST", credentials: "include", headers: { "X-Requested-With": "grafik", "X-Grafik-Page": location.pathname }, body: form }); }
  catch (e) { crumb("POST", p, null, started); throw e; }
  crumb("POST", p, res, started);
  if (res.status === 401) {
    if (!location.pathname.startsWith("/login")) location.href = "/login";
    throw new Error("unauthorized");
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) { const err: any = new Error(errorMessage(data, res.status)); err.status = res.status; err.data = data; throw err; }
  return data as T;
}

// ─── Types ─────────────────────────────────────────────────────────────────
export type DayCode = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type ShiftCode = "1" | "2" | "3" | "4" | "5" | "6";

export interface Me { id: number; name: string; username: string; isMain: boolean; role: import("./roles").Role; roleLabel: string; caps: string[]; pages: string[]; lang?: "uk" | "en" | "ru" | null; prefs?: Record<string, unknown>;
  // доступ по містах/фабриках (null = усе) і ролі, на які можна запрошувати (01.10.2026)
  scope?: { cities: string[]; cityNames?: string[]; factoryIds: number[] } | null; canInviteRoles?: string[];
  buildVersion?: string; sessionSince?: string | null; // «sha7 дата» збірки бекенду й початок сесії — лягають у зголошення з панелі
  replay?: boolean } // запис екрана вкладки увімкнено для цього адміна (lib/replay.ts)
export interface RoleDef { id: number; key: string; label: string; isSystem: boolean; pages: string[]; caps: string[]; notify: string[]; inUse: number }
export interface AdvanceRequest {
  id: number; workerId: number; name: string | null; code: string | null; factory: string | null;
  factoryId: number | null; factoryFromRequest: boolean; // фабрика ЗАПИТУ (false = фолбек на фабрику профілю)
  city: string; company: string | null; iban: string | null;
  amount: number; comment: string | null; status: "pending" | "approved" | "rejected" | "paid";
  adminNote: string | null; decidedAt: string | null; decidedByName: string | null;
  payoutMonth: string | null; payoutGroup: "15" | "30" | null;
  paidAt: string | null; paidMethod: "transfer" | "cash" | null; paidTxnId: number | null;
  paidByName: string | null; // хто вручну позначив «виплачено» (сайт; бот-кнопка теж пише)
  svodniMonth: string | null; // YYYY-MM сводної, куди перенесено (вкладка «У сводну»)
  cashPayout: { id: number; number: string; signed: boolean } | null; // Dowód wypłaty (#87) — лише для виплати готівкою
  createdAt: string;
}
// Видача готівки з документом Dowód wypłaty (#87) — секція в профілі
export interface CashPayoutRow {
  id: number; number: string; source: string; advanceId: number | null; amount: number; title: string; payoutDate: string;
  issuedByName: string | null; hasFile: boolean; signedAt: string | null; cancelledAt: string | null; cancelReason: string | null; company: string | null;
}
export interface Company {
  id: number; name: string; workerCount?: number;
  legalName?: string | null; nip?: string | null;
  krs?: string | null; regon?: string | null;
  street?: string | null; houseNumber?: string | null; postalCode?: string | null; city?: string | null;
  representative?: string | null;
  pkd?: string | null; // код PKD — форма PSZ-PPWPU (powiadomienie UA)
  kraz?: string | null; headcountEmployment?: number | null; headcountCivil?: number | null; // форма PSZ-PPWPU: KRAZ, секція 4
  contactEmail?: string | null; contactPhone?: string | null; // форма PSZ-PPWPU 1.2/1.3
  employsWorkers?: boolean; // false — приватний підприємець власника (RS/TS): не роботодавець, не в списках «фабрика · фірма»
}
export type Gender = "male" | "female";
export interface Position { id: number; name: string; color: string; sortOrder: number; isActive: boolean; kzisCode?: string | null }
// Додаткова фабрика працівника (worker_factories): умова потрібна на кожну активну;
// companyId — ефективна наша фірма-роботодавець на ній (обрана або фірма фабрики)
export interface WorkerFactory { id: number; factoryId: number; factoryName: string | null; multiFirm?: boolean; companyId: number | null; companyName: string | null; validFrom: string | null; validTo: string | null; note: string | null }
// One requirement line in a factory order: how many workers of a position/gender.
export interface OrderRequirement { positionId: number | null; gender: "any" | Gender; count: number }
export type DocCategory = "identity" | "stay" | "work" | "payroll" | "medical" | "other";
export interface DocumentType {
  id: number; name: string; required: boolean; hasExpiry: boolean; sortOrder: number; icon: string | null;
  // легалізація (02.09.2026): тип = каталог evidence; що документ «дає» — прапорці; code — стабільний ключ сіду (не правиться)
  code: string | null; category: DocCategory; grantsStay: boolean; grantsWork: boolean; requiresEmployerMatch: boolean;
  defaultValidityDays: number | null; renewalLeadDays: number | null; appliesToNationalities: string[] | null;
  selfService: boolean; // працівник надсилає сам — автозапит у бот перед кінцем строку
  workerFields: WorkerFieldKey[] | null; // що працівник вписує сам при завантаженні на /docs/:token (lib/documentFields.ts WORKER_FIELD_KEYS); null = лише файл
  isActive: boolean; isSystem: boolean;
}
export type WorkerFieldKey = "number" | "validFrom" | "issuedAt" | "expiresAt" | "issuer";
export type CaseStatus = "to_submit" | "submitted" | "in_progress" | "decision_positive" | "decision_negative" | "withdrawn";
export interface WorkerDocument {
  id: number; workerId: number; docTypeId: number | null; title: string;
  status: string; number: string | null; expiresAt: string | null; fileUrl: string | null; note: string | null;
  fileName: string | null; fileMime: string | null;
  // легалізація: строки/справа/роботодавець/верифікація (PATCH /worker-documents/:id/legal, cap legalization)
  validFrom: string | null; issuedAt: string | null; issuer: string | null; employerCompanyId: number | null;
  caseStatus: CaseStatus | null; submittedAt: string | null; caseNumber: string | null; decisionAt: string | null;
  verifiedBy: number | null; verifiedAt: string | null; reviewNote: string | null;
  source: "office" | "worker_bot" | "ocr" | "import"; replacesDocumentId: number | null;
  requestedAt: string | null; requestedBy: number | null; requestRemindCount?: number; requestRemindedAt?: string | null;
  attrs: Record<string, unknown> | null; // типоспецифічні атрибути (lib/documentFields.ts): TRC {laborMarketAccess}
  // ZUS ZUA/ZZA/ZWUA: стан пари «зголошення ↔ виреєстрування» по фірмі (services/zusPairs.ts, зголошення #16)
  zus?: ZusPairState;
}
export type ZusPairState =
  | { kind: "reg"; status: "open"; date: string; needsDereg?: boolean }      // чинне (needsDereg — людину звільнено / умови з фірмою вже немає)
  | { kind: "reg"; status: "closed"; date: string; until: string }           // діяло до дати ZWUA
  | { kind: "reg"; status: "replaced"; date: string }                        // замінене новішим зголошенням без ZWUA
  | { kind: "dereg"; date: string; closesId: number | null; regDate: string | null };
export interface LegalizationGlobals { today: string; ukrStatusEnd: string | null; defaultLeadDays: number; urgentDays: number }
// Мапа «група виплат ↔ старий статус ↔ типи документів» (GET /legalization/status-map, services/legalStatusMap.ts)
export type PayrollGroupCode = "A_cash" | "B_student" | "C_registered" | "N_none";
export interface LegalStatusMap {
  groups: { code: PayrollGroupCode; label: string; money: string }[];
  studentMaxAge: number;
  overridden: boolean; // є чинне правило payroll.status_map (інакше — дефолти коду)
  rule: { id: number; effectiveFrom: string; verifiedAt: string | null; note: string | null } | null;
  statuses: { status: string; group: PayrollGroupCode; precedence: number; manualOnly: boolean; note: string; docTypes: { code: string; name: string }[] }[];
  docTypes: { typeCode: string; name: string; inCatalog: boolean; status: string | null; group: PayrollGroupCode; review: boolean; requiresEmployerMatch: boolean; condition: string | null }[];
}
// Результат движка легальності (кеш worker_legality; GET /workers/:id/legality — будь-яка роль)
export type LegalityStatus = "legal" | "pending" | "expiring" | "illegal" | "unknown";
export interface LegalityReason { code: string; axis: "stay" | "work" | "overall"; severity: "info" | "warn" | "block"; params?: Record<string, unknown> }
export interface LegalityAxis { basisDocId: number | null; basisRuleCode: string | null; expiresAt: string | null }
export interface WorkerLegality {
  workerId: number; stay: LegalityStatus; work: LegalityStatus; contract: LegalityStatus; overall: LegalityStatus;
  reviewRequired: boolean; reasons: LegalityReason[];
  nextExpiryAt: string | null; nextExpiryDocId: number | null; requiredMissing: string[];
  axes: { stay?: LegalityAxis; work?: LegalityAxis; contract?: LegalityAxis } | null;
  obligations: { code: string; dueAt: string; overdue: boolean; satisfied: boolean; params?: Record<string, unknown> }[];
  derivedLegalStatus: string | null; derivedPayrollClass: string | null;
  legacyMappingRequiresReview: boolean; legacyMismatchKind: "none" | "within_class" | "cross_class" | "no_proposal";
  payrollHints: { studentByProfile: boolean; studentCertMissingOrExpired: boolean; notifyHoursWithoutBasis: boolean; hoursExceedNotify: boolean | null; workBasisMissing: boolean } | null;
  // резолвер виплат (06.09.2026): що реально йде у сводну і звідки
  effectiveLegalStatus?: string | null; effectiveSource?: "documents" | "manual" | "none" | null; effectiveSince?: string | null;
  // по фабриках (лише коли роботодавців >1): що потрапить у рядок сводної кожної фабрики
  payrollByFactory?: { factoryId: number; factoryName: string | null; companyName: string | null; status: string | null; source: "documents" | "manual" | "none"; contract: string }[];
  // відкрита зміна ефективного статусу (за документами) — банер «вплине на сводну» з прийняти/відхилити
  pendingEffectiveChange?: { id: number; oldValue: string | null; newValue: string | null; effectiveDate: string; createdAt: string } | null;
  // остання зміна за документами будь-якого стану (29.09.2026): applied = авто/прийнято, dismissed → «Повернути»
  recentEffectiveChange?: { id: number; oldValue: string | null; newValue: string | null; effectiveDate: string; createdAt: string;
    state: "pending" | "applied" | "dismissed"; appliedCount: number; lockedCount: number; byAdmin: boolean; dismissedAt: string | null } | null;
  // роботодавці движка (#44, 14.11.2026): профіль ∪ підписані умови ∪ явки за 90 днів; since — початок праці на фірму
  employers?: { factoryId: number; factoryName: string | null; companyId: number | null; companyName: string | null; primary: boolean; source?: "profile" | "contract" | "shift"; since?: string | null }[];
  computedAt: string;
}
// Зріз умов (contracts) для списку /workers: umowa — останній факторі-пакет, чия фабрика належить
// фірмі працівника; package — сталий пакет (ZUS/PPK/BHP/wnioski). status: approved|sent|viewed|worker_signed|signed
export type ContractBriefStatus = "approved" | "sent" | "viewed" | "worker_signed" | "signed";
export interface WorkerContractsBrief {
  umowa: { id: number; status: ContractBriefStatus; dateTo: string | null; factoryName: string | null; expired: boolean } | null;
  package: { id: number; status: ContractBriefStatus } | null;
}
// Короткий зріз для списку /workers (усім ролям)
export interface WorkerLegalityBrief { overall: LegalityStatus; stay: LegalityStatus; work: LegalityStatus; contract?: LegalityStatus; nextExpiryAt: string | null; reviewRequired: boolean; derivedLegalStatus: string | null; legacyMismatchKind: string | null }
// Рядок дашборду GET /legalization (cap legalization)
export interface LegalizationRow {
  id: number; fullName: string; workerCode: string | null; nationality: string | null; legalStatus: string | null;
  factoryId: number | null; factoryName: string | null; companyId: number | null; companyName: string | null;
  legality: (Pick<WorkerLegality, "stay" | "work" | "contract" | "overall" | "reviewRequired" | "nextExpiryAt" | "nextExpiryDocId" | "requiredMissing" | "derivedLegalStatus" | "legacyMismatchKind" | "legacyMappingRequiresReview" | "reasons" | "computedAt">) | null;
  stayBasis: { label: string | null; until: string | null; docId: number | null } | null;
  workBasis: { label: string | null; until: string | null; docId: number | null } | null;
  contractBasis: { label: string | null; until: string | null; docId: number | null } | null;
  pendingDocs: number;
  responsibleName: string | null; // відповідальний фабрики (модуль «Задачі», D7)
  task: { id: number; status: string; title: string; assigneeName: string | null; count: number } | null; // відкрита автозадача по працівнику
  // «працює зараз» (#89): слід роботи за workingDays днів, зміна в графіку наперед або новий найм
  work: { now: boolean; last: string | null; lastSource: string | null; lastExact: boolean; next: string | null; hired: string | null } | null;
  aptLimit: AptClient | null; // ліміт 18 з 36 місяців (#90): лише коли близько, вичерпано або умова довша за ліміт
}
// Ліміт агенційної праці (#90): GET /workers/:id/apt-limit (services/aptLimit.ts)
export interface AptClient {
  key: string; clientName: string; factories: { id: number; name: string; since: string | null; editable?: boolean }[];
  usedDays: number; limitDays: number; blockedFrom: string | null; contractTo: string | null; hasContract: boolean;
  level: "ok" | "soon" | "over"; contractExceeds: boolean;
}
export interface AptContract { applies: boolean; usedDays: number; blockedFrom: string | null }
export interface WorkerAptLimit { clients: AptClient[]; addable: { id: number; name: string }[]; canEdit: boolean }
// Кампанія продовження умов (#91): GET /contract-renewal, POST /contract-renewal/run, GET /contract-renewal/job
export type RenewalAction = "annex" | "companySignThenAnnex" | "newContract" | "waitSignature";
export interface RenewalRow {
  contractId: number; workerId: number; workerName: string; workerCode: string | null;
  factoryId: number; factoryName: string; companyId: number | null; companyName: string | null;
  dateFrom: string | null; dateTo: string; status: string; scan: boolean; telegram: boolean; workingNow: boolean;
  currentRate: number | null; action: RenewalAction;
  renewal: { id: number; kind: "annex" | "newContract"; status: string } | null;
  laterContractId: number | null;
  siblingOf: number | null;
  /** нова умова (скан): false — анкета не підтверджена (без неї не згенерувати); null — аннекс */
  questionnaireOk: boolean | null;
  /** ліміт 18 з 36 місяців (#90): з якого дня працювати вже не можна */
  aptBlockedFrom: string | null;
}
export interface RenewalResult { contractId: number; factoryId?: number | null; ok: boolean; docId?: number; action?: RenewalAction; notified?: boolean; link?: string | null; error?: string; code?: string }
export interface RenewalJob { id: string; startedAt: string; adminId: number | null; total: number; done: number; results: RenewalResult[]; finishedAt: string | null }
export interface RenewalList { endBy: string; defaults: { endBy: string; dateTo: string; rateFrom: string; rate: number | null }; rows: RenewalRow[]; job: RenewalJob | null; admins: { id: number; name: string }[] }

export interface LegalizationDashboard {
  today: string; workingDays: number;
  summary: { total: number; legal: number; pending: number; expiring: number; illegal: number; unknown: number; notComputed: number; review: number; pendingDocs: number };
  rows: LegalizationRow[];
}
// Версійоване правило легальності (GET/POST/PATCH /legal-rules)
export interface LegalRule {
  id: number; code: string; kind: "basis_by_nationality" | "requirement" | "obligation" | "precedence" | "global";
  axis: "stay" | "work" | "both" | null; conditions: Record<string, unknown>;
  effectiveFrom: string; effectiveTo: string | null; source: string | null;
  verifiedAt: string | null; verifiedBy: number | null; note: string | null; isActive: boolean; createdBy: number | null; createdAt: string;
}
export interface DocumentAuditEntry { id: number; documentId: number; workerId: number; action: string; changes: { field: string; from?: unknown; to?: unknown }[] | null; adminId: number | null; adminName: string | null; source: string | null; createdAt: string }
export interface Worker {
  id: number; fullName: string; workerCode: string | null; telegramId: string | null;
  referralCode?: string | null; // «ES-XXXXX» — код «приведи друга» (deep-link / по телефону), не секрет
  factoryId: number | null; factoryName: string | null;
  extraFactoryIds?: number[]; // чинні додаткові фабрики (активний працівник) — фільтр фабрики шукає і по них
  extraCompanyIds?: number[]; // фірми цих фабрик, відмінні від фірми профілю — фільтр «Фірма» шукає і по них
  companyId?: number | null; companyName?: string | null;
  positionId?: number | null; positionName?: string | null; positionColor?: string | null;
  gender?: Gender | null; fixedShift?: string | null; selfTransport?: boolean;
  // чергування закріпленої зміни тиждень через тиждень (23.10.2026): друга зміна, понеділок-якір (тиждень fixedShift), зміна цього тижня (лише з профілю)
  fixedShiftAlt?: string | null; fixedShiftAnchor?: string | null; fixedShiftThisWeek?: string | null;
  selfTransportSince?: string | null; // «діє з»: дата чинності поточного значення selfTransport
  nationality?: string | null; // ukraine|belarus|africa|latin_america|central_asia|south_asia (lib/nationality.tsx)
  nationalityCountry?: string | null; // країна громадянства (#85): польська назва з lib/countries.ts; регіон вище виводиться з неї
  legalStatus?: string | null; // форма легалізації (lib/legalStatus.ts); null = без форми — РУЧНЕ поле
  effectiveLegalStatus?: string | null; // що йде у виплати (за документами або ручне) — резолвер 06.09.2026
  legalSource?: "documents" | "manual" | "none";
  legality?: WorkerLegalityBrief | null; // світлофори за документами (кеш worker_legality; null = ще не рахувалось)
  contracts?: WorkerContractsBrief; // зріз умов з модуля підпису: актуальна umowa на фірму працівника + сталий комплект
  student?: boolean; // похідне: is_student АБО legal_status='student' (усі ролі)
  stud26?: boolean; // похідне: студент І до 26 (вік з birth_date, фолбек under26)
  status: string; isActive: boolean; language?: string | null;
  doNotHire?: boolean; doNotHireReason?: string | null; doNotHireAt?: string | null; // чорний список (окрема вкладка списку; повернення лише force)
  terminationDate?: string | null; terminationFactoryId?: number | null; // виповідзення — пікери графіку ховають людину з цієї дати
  gratyfikantName?: string | null; // точне написання в Gratyfikant nexo (лише для експорту naliczeń)
  pesel?: string | null; // 11 цифр текстом (з картотек nexo; матчинг ліст по PESEL)
  middleName?: string | null; // необов'язкове; {%Drugie imię%} в Umowa — порожньо не йде в документ
  firstName?: string | null; lastName?: string | null; // структуровані зі сканування паспорта/анкети; {%Imię%}/{%Nazwisko%} в Umowa
  hourlyRate?: number; isStudent?: boolean; under26?: boolean; // owner only
}
export interface Driver {
  id: number; name: string; vehicle: string | null; phone: string | null; telegramId: string | null;
  seats: number | null; inviteCode: string | null; isHeadDriver: boolean; isActive: boolean;
}
export type GenMode = "availability" | "orders" | "all";
export type AvailabilityMode = "off" | "hint" | "quota";
// клітинка квоти доступності (GET /orders quota.cells, services/availabilityQuotas.ts)
export interface QuotaCell { ordered: { any: number; male: number; female: number }; taken: { any: number; male: number; female: number }; waitlist: number; total: number; takenTotal: number; free: { male: number; female: number; any: number } }
// Отримувач графіку фабрики; templateId null = стандартний шаблон
export interface EmailRecipient { id: number; email: string; name: string | null; templateId: number | null }
export interface EmailTemplate { id: number; name: string; subject: string; body: string; isDefault: boolean; mine?: boolean; editable?: boolean }
// contractName/contractDuties/kzisCode — офіційна частина посади (Налаштування → Дані для умов); contractRateBrutto — лише з правом на ставки
export interface FactoryPositionConf { positionId: number; name?: string | null; color?: string | null; rate?: number | null; invoiceRate?: number | null; contractDuties?: string | null; contractName?: string | null; kzisCode?: string | null; contractRateBrutto?: number | null }
export interface Factory {
  id: number; name: string; address: string | null; city?: string | null;
  // дані клієнта для умови (#88): name — внутрішня назва, в умову йдуть legalName і contractWorkplace
  legalName?: string | null; contractWorkplace?: string | null; contractDuties?: string | null; contractRateBrutto?: number | null;
  // структурована адреса (TERYT) для форми PSZ-PPWPU 3.4 (робот praca.gov.pl)
  addrPostalCode?: string | null; addrWojewodztwo?: string | null; addrPowiat?: string | null; addrGmina?: string | null; addrMiejscowosc?: string | null; addrStreet?: string | null; addrHouseNo?: string | null; addrAptNo?: string | null;
  companyId?: number | null; companyName?: string | null;
  multiFirm?: boolean; // кілька наших фірм на одній фабриці (Sushi): фірма умови/роботодавця обирається
  isOffice?: boolean;  // «Biuro» — фабрика офісних працівників
  shift1Start: string | null; shift2Start: string | null; shift3Start: string | null;
  clientEmail: string | null; // кеш «усі адреси через кому» — джерело правди emailRecipients
  emailRecipients?: EmailRecipient[];
  minDaysPerWeek?: number | null; // мінімум днів доступності на тиждень (null = без правила)
  shiftCount: number; usesAvailability: boolean;
  genMode: GenMode; usesPositions: boolean; usesGender: boolean;
  usesTransport: boolean; usesScheduling: boolean; showWorkerHours: boolean; showCode: boolean;
  requiresSanepid?: boolean; // фабрика вимагає książeczkę sanepidowską → плитка Sanepid у документах працівника
  weeklyHours?: boolean;      // тижневий облік годин: відмітки зміни + рапорт щотижня + години фабрики по тижнях (26.10.2026)
  // квоти доступності (#39, 14.11.2026): off — як раніше; hint — працівник бачить «вільно N з M»; quota — повна зміна лише «у запас»
  availabilityMode?: AvailabilityMode; availabilityExtra?: number;
  positions: FactoryPositionConf[];
  shifts: { start: string; end: string }[];
  stops?: { name: string; time: string }[];
  invoiceRate?: number | null; // owner only — net PLN/hour billed to factory
}
export type CandidateStage = string; // stage key within the candidate's funnel
export interface Candidate {
  id: number; fullName: string; telegramId: string | null; phone: string | null; email?: string | null;
  funnelId: number | null; stage: CandidateStage; factoryId: number | null; factoryName: string | null;
  referrerWorkerId: number | null; referrerName: string | null;
  assignedAdminId?: number | null; assignedName?: string | null; nextActionAt?: string | null;
  workerId: number | null; workerActive: boolean; workerCode: string | null;
  bonusAmount: number | null; bonusPaid: boolean; notes: string | null; createdAt: string;
  activity?: Activity[];
}
export interface Activity { id: number; kind: string; detail: string | null; adminId: number | null; adminName: string | null; createdAt: string }
export interface Staff { id: number; name: string; role: string }
export interface FunnelStage { key: string; label: string; color: string }
export interface Funnel { id: number; name: string; kind: "referral" | "custom"; stages: FunnelStage[]; count: number }

export interface WeekRow { id: number; weekStart: string; status: string; label: string; entries: number }
export interface ScheduleEntry {
  id: number; day: DayCode; shift: ShiftCode; status: string;
  workerId: number; workerName: string | null; workerCode: string | null;
  positionId?: number | null; gender?: Gender | null; selfTransport?: boolean;
  factoryId: number; factoryName: string | null; pickedUpByName?: string | null;
  officeNote?: string | null; // внутрішня нотатка офісу до пропуску (#29)
}
export interface Dashboard {
  counts: { workers: number; workersLinked: number; drivers: number; driversLinked: number; factories: number };
  weeks: { weekStart: string; status: string; label: string }[];
  currentWeek: string; nextWeek: string;
}
export interface AvailRow {
  name: string; workerId: number | null; source: string; factoryId: number | null; factoryName: string | null;
  days: Record<string, string[]>; dayOff?: Record<string, string>;
  wait?: Record<string, string[]>; // «у запас» на повну зміну (квоти доступності, #39)
  filledAt: string | null; // останнє Telegram-подання доступності
  hasLate?: boolean; // є подання ПІСЛЯ затвердження/розсилки тижня фабрики
  history?: { at: string; late?: boolean; pairs: { day: string; shift: string }[] }[]; // батчі подань (лише свіжі тижні, ~2 тижні)
}

export interface SessionRow {
  id: string; adminId: number; adminName: string | null;
  createdAt: string; lastSeenAt: string;
  ip: string | null; device: string | null; geo: string | null;
  revokedAt: string | null; active: boolean; current: boolean;
}
export interface LoginEventRow {
  id: number; adminId: number | null; adminName: string | null; usernameTried: string | null;
  at: string; ip: string | null; device: string | null; geo: string | null;
  event: "success" | "bad_password" | "bad_2fa" | "no_telegram" | "logout";
}

export const DAYS: DayCode[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const DAY_UK: Record<DayCode, string> = {
  mon: "Пн", tue: "Вт", wed: "Ср", thu: "Чт", fri: "Пт", sat: "Сб", sun: "Нд",
};
export const DAY_FULL: Record<DayCode, string> = {
  mon: "Понеділок", tue: "Вівторок", wed: "Середа", thu: "Четвер", fri: "П'ятниця", sat: "Субота", sun: "Неділя",
};
export const SHIFT_UK: Record<ShiftCode, string> = {
  "1": "1 зміна", "2": "2 зміна", "3": "3 зміна", "4": "4 зміна", "5": "5 зміна", "6": "6 зміна",
};
