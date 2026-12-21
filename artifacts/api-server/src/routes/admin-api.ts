import { journalQuestionnaire } from "../services/questionnaireJournal";
import { changeMeta } from "../services/workerData";
import { Router, type IRouter } from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { db, workerSelfTransportTable,
} from "@workspace/db";
import {
  workersTable, driversTable, factoriesTable, factoryOrdersTable,
  availabilityTable, scheduleWeeksTable, scheduleEntriesTable,
  driverShiftAssignmentsTable, driverTripsTable, driverWorkdaysTable, adminsTable, settingsTable,
  scheduleApprovalsTable, notificationsTable, unplannedWorkersTable, candidatesTable,
  hoursDisputesTable, absenceRequestsTable, advanceRequestsTable, monthlyReportsTable, weeklyReportsTable, factoryHoursTable, hoursNotesTable, funnelsTable, candidateActivityTable, companiesTable,
  documentTypesTable, workerDocumentsTable, workerBankAccountsTable, positionsTable, factoryPositionsTable, rolesTable, absenceAttachmentsTable,
  vehiclesTable, shiftCancellationsTable, adminSessionsTable, loginEventsTable, svodniRowsTable,
  workerChangesTable, hostelDeductionsTable, penaltiesTable, factoryShiftOverridesTable, workerFactoryCodesTable, workerFactoriesTable, hoursMonthExclusionsTable, workerBadaniaTable, gratyfikantUmowyTable,
  contractsTable, contractFilesTable, documentTemplatesTable, passportScanTokensTable, workerLegalityTable,
  emailTemplatesTable, workerFactoryPositionsTable,
  type DayOfWeek, type Shift, type FunnelStage, type OrderRequirement,
} from "@workspace/db";
import { eq, and, or, asc, desc, gte, lt, lte, inArray, isNull, isNotNull, ne, sql } from "drizzle-orm";
import { factoryCityMap, isUnder26, canonCity } from "../services/svodniSync";
import { aliasedTable } from "drizzle-orm";
import { authRequired, requireRole, requireCap, requireAnyCap, requireMainAdmin, invalidateRolesCache, type AuthedRequest } from "../lib/auth";
import { hasCap, OWNER, CAP_KEYS, PAGE_KEYS, NOTIFY_KEYS, READ_ONLY, type Role } from "../lib/roles";
import { logger } from "../lib/logger";
import {
  generateSchedule, formatWeekStart, getNextMonday, getCurrentMonday,
} from "../services/scheduleGenerator";
import { exportScheduleToDrive, getDriveFolderLink } from "../services/drive";
import { resolveWeekRow, ensureWeekRow, accountingWeekSql } from "../services/weeks";
import { effectivePositionSql, loadFactoryPositions, resolvePositionId } from "../services/workerPositions";
import { WORKER_FIELD_KEYS } from "../services/workerDocuments";
import { findWorkerByReferralCode } from "../lib/referral";
import { parseInstallments, installmentRows, dueBy, isMonth as isYm } from "../lib/installments";
import { loadCampaignParams } from "../services/referralCampaign";
import { factoryShiftHours, factoryShifts, nowWarsaw, warsawDayName, warsawDateStr, reportMonthFor } from "../bot/time";
import { loadWeekShiftOverrides, loadDateShiftOverrides, loadDatesShiftOverrides, overrideFor, shiftOverrideKey, shiftDurationHours, type ShiftOverrideMap } from "../services/shiftOverrides";
import { hashPassword } from "../lib/auth";
import { workerFileDownloadName, contentDisposition } from "../lib/downloadName";
import { parseKzis, KZIS_CODES, KZIS_VERSION } from "../lib/kzis";
import { scopeGate, workerInScopeSql, factoryInScope, factoryInScopeSql, factoriesOutsideScope, svodniCityAllowed, type AdminScope } from "../lib/scope";
import { calcPayroll, round2, DEFAULT_RATES, type FinanceRates } from "../lib/payroll";
import { WORKER_DOCS_DIR, UPLOADS_ROOT, makeStoredName, deleteStoredFile, sniffDocMime, compressUploadImage } from "../lib/uploads";
import { fixedShiftForWeek, mondayOf } from "../lib/fixedShift";
import { DAYS, entryDateStr, weekFromForMonth, addDaysStr } from "../lib/dates";
import { quotaMap, normAvailabilityMode } from "../services/availabilityQuotas";
import { terminatedOn } from "../lib/termination";
import { aptGuard, APT_BLOCK_TEXT } from "../services/aptLimit";
import { worksAtFactorySql } from "../lib/factoryPeople";
import { workerQuestionnairesTable } from "@workspace/db";
import { DEFAULT_ABSENCE_PENALTY, absencePenaltyOf } from "../lib/absences";
import { randomInviteCode, ensureWorkerInviteCode, workerInviteLink } from "../lib/invite";
import { workerSignupInfo } from "../services/signupLinks";
import { createAnketaToken, createOfficeScanToken, createSelfScanToken, passportScanLink } from "./passportScan";
import { documentChanged, workerLegalityChanged, LEGALITY_PROFILE_FIELDS } from "../services/documentEvents";
import { documentAuditDiff } from "../services/documentAudit";
import { LEGAL_STATUSES, normalizeProfileLegal } from "../services/svodni";
import { effectiveView, loadLegalityCache } from "../services/effectiveStatus";
import { PayoutRules } from "../services/factoryRules";
import { findLikelyDuplicate, matchWorker } from "../bot/workerMatch";
import { clearState } from "../bot/state";
import { nextWorkerCode } from "../lib/workerCode";
import { payoutFor } from "../lib/advancePayout";
import { zaliczkaRecords, groupPayDate, listaXlsxBuffer, type ZaliczkaSourceRow } from "../services/gratyfikantExport";
import { umowaStatusFor } from "../services/gratyfikantImport";
import { loadNotifyHours, setFactoryNotifyHours } from "../services/notifyHours";
import { canonicalCountry, countryToCatalog, countryOfRegion } from "../lib/countries";
import { loadSelfTransport, isSelfOn, selfIntervalOn, intervalsOfWorker, selfPredicateForWeek, setSelfTransport, moveSelfTransportSince, journalSelfTransport, selfLabel, addSelfInterval, deductedMonthsOf, applySelfEvent, reopenSelfInterval } from "../services/selfTransport";

const router: IRouter = Router();

// Everything here requires a valid session
router.use(authRequired);
// Адмін зі скоупом міст/фабрик — лише білий список ендпойнтів (lib/scope.ts). Стоїть тут,
// бо цей router.use бачать і запити до всіх роутерів, змонтованих нижче в routes/index.ts.
router.use(scopeGate);

// Read/write capability for owner + scheduler (driver is read-only / live-only)
const RW = requireCap("editData");
// Документи й підписання (паспорт-скан/анкета/умови) — той самий cap, що routes/contracts.ts.
const WD = requireCap("workerDocs");
// Перегляд картки/списку працівників — editData (як завжди) АБО viewWorkers
// (read-only cap для ролі «бухгалтерія»: бачить дані, не редагує — самі
// мутуючі роути (POST/PATCH/DELETE/fire/restore) лишаються лише на RW)
const WORKERS_RO = requireAnyCap("editData", "viewWorkers");
// Життєвий цикл працівника без решти редагування (08.10.2026, офіс-менеджер): лінк-запрошення в бот,
// звільнення, виповідзення, повернення. Залічки — окремий cap (без сводних/бадань).
const LIFECYCLE = requireAnyCap("editData", "workerLifecycle");
// Основні дані профілю без решти редагування (cap workerProfile, 07.12.2026): офіс-менеджер править імʼя,
// PESEL, стать, посаду, фабрику й фірму своїх людей. Решта полів PATCH /workers/:id — лише editData.
const PROFILE_RW = requireAnyCap("editData", "workerProfile");
const PROFILE_ONLY_FIELDS: ReadonlySet<string> = new Set(["fullName", "middleName", "pesel", "gender", "positionId", "factoryId", "companyId", "language"]);
// мови бота працівника = мови шаблонів документів (bot/i18n.ts)
const WORKER_LANGS: ReadonlySet<string> = new Set(["uk", "en", "es", "ru", "pl"]);
const ADV = requireAnyCap("editData", "advances");
// Документи працівника: додавати/правити/завантажувати файл — editData АБО кадрові cap-и
// (офіс-менеджер: workerDocs/legalization, 01.10.2026). Видалення лишається на RW.
const DOCS_RW = requireAnyCap("editData", "workerDocs", "legalization");

// КАНОН статусу «студент до 26» (як у сводній): студент = чекбокс АБО
// legalStatus="student"; вік — з дати народження, прапорець under26 — лише
// фолбек, коли дати нема. Всі розрахунки ЗП мають іти через цей хелпер.
const stud26Of = (w: { isStudent: boolean | null; legalStatus?: string | null; birthDate?: string | Date | null; under26: boolean | null }) => ({
  isStudent: !!(w.isStudent || w.legalStatus === "student"),
  under26: w.birthDate ? isUnder26(String(w.birthDate)) : !!w.under26,
});
// Whether the requester's role may see/edit financial fields (rates, invoices).
const canFinance = (req: any) => hasCap((req as AuthedRequest).admin?.role, (req as AuthedRequest).admin?.caps, "viewFinance");
// Скоуп міст/фабрик поточного адміна (null = без обмежень) — lib/scope.ts.
const scopeOf = (req: any) => (req as AuthedRequest).admin?.scope ?? null;
const canSensitiveReq = (req: any) => hasCap((req as AuthedRequest).admin?.role, (req as AuthedRequest).admin?.caps, "svodniSensitive");
// Примітка в профілі — закритий шар АБО вужче право workerNote (без готівки/побажань по виплаті)
const canWorkerNoteReq = (req: any) => canSensitiveReq(req) || hasCap((req as AuthedRequest).admin?.role, (req as AuthedRequest).admin?.caps, "workerNote");
// Ставки фабрик (rateBrutto/rateNetto/nightAddon/invoiceRate + ставки посад) відкриті
// й вужчим правом factoryRates; привʼязка клієнта до фінблоку (clientNip, pnlLabel)
// лишається лише під viewFinance.
const canFactoryRates = (req: any) => canFinance(req) || hasCap((req as AuthedRequest).admin?.role, (req as AuthedRequest).admin?.caps, "factoryRates");

// Ехо-відповіді create/PATCH/fire/restore працівника фільтруються тими самими
// гейтами, що GET /workers/:id — інакше editData читав би ставки/нотатки з еха
function stripWorkerEcho(w: Record<string, unknown> | undefined, req: any) {
  if (!w) return w;
  const out: Record<string, unknown> = { ...w };
  if (!canFinance(req)) { delete out.hourlyRate; delete out.hourlyRateNetto; delete out.isStudent; delete out.under26; }
  if (!canWorkerNoteReq(req)) delete out.note;
  if (!canSensitiveReq(req)) {
    delete out.payoutPrefKind; delete out.payoutPrefValue;
    delete out.agramStazBonus; delete out.agramCashBonus;
  }
  return out;
}

// Те саме для фабрик: фінансові поля еха POST/PATCH фільтруються дзеркально GET /factories
// (NIP/P&L-підпис — viewFinance; ставки — viewFinance або factoryRates)
function stripFactoryEcho(f: Record<string, unknown> | undefined, req: any) {
  if (!f || canFinance(req)) return f;
  const { clientNip, pnlLabel, ...rest } = f as any;
  if (canFactoryRates(req)) return rest;
  const { invoiceRate, rateBrutto, rateNetto, nightAddon, contractRateBrutto, ...rest2 } = rest;
  return rest2;
}

const ok = (res: any, data: any) => res.json(data);
const fail = (res: any, code: number, msg: string) => res.status(code).json({ error: msg });

// Uploaded document files: held in memory (≤15 MB), then written to disk by the
// handler. Whitelist common document/image types.
const DOC_MIME_WHITELIST = new Set([
  "application/pdf",
  "image/jpeg", "image/png", "image/webp", "image/heic",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
const uploadDoc = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    cb(null, DOC_MIME_WHITELIST.has(file.mimetype)),
});

// ─── Dashboard (rich analytics) ────────────────────────────────────────────────
router.get("/dashboard", async (req, res) => {
  const currentWeek = getCurrentMonday();
  const nextWeek = getNextMonday();
  const scope = scopeOf(req); // скоуп-адмін: лише свої фабрики і їхні люди

  const [workersAll, drivers, factoriesAll, allWeeks] = await Promise.all([
    db.select().from(workersTable).where(eq(workersTable.isActive, true)),
    db.select().from(driversTable).where(eq(driversTable.isActive, true)),
    db.select().from(factoriesTable).orderBy(factoriesTable.name),
    db.select().from(scheduleWeeksTable).orderBy(desc(scheduleWeeksTable.id)),
  ]);
  const factories = factoriesAll.filter(f => factoryInScope(scope, f.id));
  const workers = scope ? workersAll.filter(w => factoryInScope(scope, w.factoryId)) : workersAll;

  // Resolve the "primary" week row per weekStart: approved preferred, else latest id
  const weekByStart = new Map<string, typeof allWeeks[number]>();
  for (const w of allWeeks) {
    const cur = weekByStart.get(w.weekStart);
    if (!cur || (w.status === "approved" && cur.status !== "approved")) weekByStart.set(w.weekStart, w);
  }
  const entryCounts = new Map<number, number>();
  {
    const rows = await db
      .select({ weekId: scheduleEntriesTable.weekId, count: sql<number>`count(*)::int` })
      .from(scheduleEntriesTable).where(scope ? factoryInScopeSql(scope, scheduleEntriesTable.factoryId) : undefined).groupBy(scheduleEntriesTable.weekId);
    for (const r of rows) entryCounts.set(r.weekId, r.count);
  }

  // ── Planning summary for the focus week (next week) ──
  const focusWeek = nextWeek;
  const focusWk = weekByStart.get(focusWeek);
  const orders = await db.select().from(factoryOrdersTable).where(and(eq(factoryOrdersTable.weekStart, focusWeek), scope ? factoryInScopeSql(scope, factoryOrdersTable.factoryId) : undefined));
  const focusEntries = focusWk
    ? await db.select({ factoryId: scheduleEntriesTable.factoryId, day: scheduleEntriesTable.dayOfWeek, shift: scheduleEntriesTable.shift })
        .from(scheduleEntriesTable).where(and(eq(scheduleEntriesTable.weekId, focusWk.id), scope ? factoryInScopeSql(scope, scheduleEntriesTable.factoryId) : undefined))
    : [];
  const avail = await db.select({ workerId: availabilityTable.workerId, wFactory: workersTable.factoryId })
    .from(availabilityTable).leftJoin(workersTable, eq(availabilityTable.workerId, workersTable.id))
    .where(eq(availabilityTable.weekStart, focusWeek));

  const orderedByFactory = new Map<number, number>();
  const neededBySlot = new Map<string, number>(); // factoryId|day|shift -> needed
  for (const o of orders) {
    orderedByFactory.set(o.factoryId, (orderedByFactory.get(o.factoryId) ?? 0) + o.workersNeeded);
    neededBySlot.set(`${o.factoryId}|${o.dayOfWeek}|${o.shift}`, o.workersNeeded);
  }
  const assignedByFactory = new Map<number, number>();
  const assignedBySlot = new Map<string, number>();
  for (const e of focusEntries) {
    assignedByFactory.set(e.factoryId, (assignedByFactory.get(e.factoryId) ?? 0) + 1);
    const k = `${e.factoryId}|${e.day}|${e.shift}`;
    assignedBySlot.set(k, (assignedBySlot.get(k) ?? 0) + 1);
  }
  const availByFactory = new Map<number, Set<number>>();
  for (const a of avail) {
    if (a.workerId == null) continue;
    for (const f of factories) {
      if (!a.wFactory || a.wFactory === f.id) {
        if (!availByFactory.has(f.id)) availByFactory.set(f.id, new Set());
        availByFactory.get(f.id)!.add(a.workerId);
      }
    }
  }

  const planning = factories.map(f => ({
    factoryId: f.id, name: f.name,
    ordered: orderedByFactory.get(f.id) ?? 0,
    assigned: assignedByFactory.get(f.id) ?? 0,
    available: availByFactory.get(f.id)?.size ?? 0,
    status: focusWk?.status ?? "none",
  }));

  // Shortages on the focus week (needed - assigned, where positive)
  const shortages: any[] = [];
  for (const [slot, needed] of neededBySlot) {
    const [fid, day, shift] = slot.split("|");
    const assigned = assignedBySlot.get(slot) ?? 0;
    if (needed - assigned > 0) {
      shortages.push({
        factory: factories.find(f => f.id === Number(fid))?.name ?? "—",
        day, shift, needed, assigned, short: needed - assigned,
      });
    }
  }

  // ── Attendance for the latest approved week ──
  const approved = allWeeks.find(w => w.status === "approved");
  let attendance: any = null;
  if (approved) {
    const rows = await db.select({ status: scheduleEntriesTable.status }).from(scheduleEntriesTable).where(and(eq(scheduleEntriesTable.weekId, approved.id), scope ? factoryInScopeSql(scope, scheduleEntriesTable.factoryId) : undefined));
    const c = { present: 0, absent: 0, scheduled: 0 };
    for (const r of rows) { if (r.status === "present") c.present++; else if (r.status === "absent") c.absent++; else c.scheduled++; }
    attendance = { weekStart: approved.weekStart, label: formatWeekStart(approved.weekStart), ...c, total: rows.length };
  }

  const recentWeeks = [...weekByStart.values()]
    .sort((a, b) => b.weekStart.localeCompare(a.weekStart)).slice(0, 8)
    .map(w => ({ weekStart: w.weekStart, status: w.status, label: formatWeekStart(w.weekStart), entries: entryCounts.get(w.id) ?? 0 }));

  ok(res, {
    counts: {
      workers: workers.length,
      workersLinked: workers.filter(w => w.telegramId).length,
      drivers: drivers.length,
      driversLinked: drivers.filter(d => d.telegramId).length,
      factories: factories.length,
    },
    currentWeek, nextWeek,
    focusWeek, focusWeekLabel: formatWeekStart(focusWeek),
    planning, shortages, attendance, recentWeeks,
  });
});

// ─── Attention panel: open items waiting for office action ───────────────────
router.get("/attention", async (req, res) => {
  const today = warsawDateStr();
  const currentWeek = getCurrentMonday();
  const nextWeek = getNextMonday();
  const scope = scopeOf(req); // скоуп-адмін: лічильники лише по своїх фабриках/людях
  const wScope = (col: any) => (scope ? workerInScopeSql(scope, col) : undefined);
  const fScope = (col: any) => (scope ? factoryInScopeSql(scope, col) : undefined);

  const count = (p: Promise<{ n: number }[]>) => p.then(r => r[0]?.n ?? 0);
  const [pendingAbsences, hoursDisputes, pendingAdvances, unlinkedUnplanned] = await Promise.all([
    count(db.select({ n: sql<number>`count(*)::int` }).from(absenceRequestsTable).where(and(eq(absenceRequestsTable.status, "pending"), wScope(absenceRequestsTable.workerId)))),
    count(db.select({ n: sql<number>`count(*)::int` }).from(hoursDisputesTable).where(and(eq(hoursDisputesTable.status, "new"), wScope(hoursDisputesTable.workerId)))),
    count(db.select({ n: sql<number>`count(*)::int` }).from(advanceRequestsTable).where(and(eq(advanceRequestsTable.status, "pending"), wScope(advanceRequestsTable.workerId)))),
    count(db.select({ n: sql<number>`count(*)::int` }).from(unplannedWorkersTable).where(and(isNull(unplannedWorkersTable.workerId), fScope(unplannedWorkersTable.factoryId)))),
  ]);

  // Unmarked attendance: approved weeks that can still contain past days (last 3 Mondays),
  // entries left `scheduled` whose actual date is already behind us.
  let unmarkedAttendance = 0;
  {
    const weeks = await db.select().from(scheduleWeeksTable)
      .where(and(eq(scheduleWeeksTable.status, "approved"), gte(scheduleWeeksTable.weekStart, addDaysStr(currentWeek, -14))));
    if (weeks.length) {
      const rows = await db.select({ weekId: scheduleEntriesTable.weekId, day: scheduleEntriesTable.dayOfWeek })
        .from(scheduleEntriesTable)
        .where(and(inArray(scheduleEntriesTable.weekId, weeks.map(w => w.id)), eq(scheduleEntriesTable.status, "scheduled"), fScope(scheduleEntriesTable.factoryId)));
      const startOf = new Map(weeks.map(w => [w.id, w.weekStart]));
      unmarkedAttendance = rows.filter(r => entryDateStr(startOf.get(r.weekId)!, r.day) < today).length;
    }
  }

  // Delivery gaps: today-and-later slots (this + next week) that have workers needing
  // transport (self-transport excluded, factory must use transport) but no `delivery`
  // driver assignment yet.
  let driverGaps = 0;
  {
    const weekRows = await db.select().from(scheduleWeeksTable)
      .where(inArray(scheduleWeeksTable.weekStart, [currentWeek, nextWeek]));
    // Primary row per weekStart: approved preferred, mirrors GET /dashboard
    const byStart = new Map<string, typeof weekRows[number]>();
    for (const w of weekRows) {
      const cur = byStart.get(w.weekStart);
      if (!cur || (w.status === "approved" && cur.status !== "approved")) byStart.set(w.weekStart, w);
    }
    const weeks = [...byStart.values()];
    if (weeks.length) {
      const transported = new Set(
        (await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.usesTransport, true))).map(f => f.id));
      const entriesAll = await db.select({
          weekId: scheduleEntriesTable.weekId, factoryId: scheduleEntriesTable.factoryId, workerId: scheduleEntriesTable.workerId,
          day: scheduleEntriesTable.dayOfWeek, shift: scheduleEntriesTable.shift,
        })
        .from(scheduleEntriesTable)
        .where(and(inArray(scheduleEntriesTable.weekId, weeks.map(w => w.id)), fScope(scheduleEntriesTable.factoryId)));
      const deliveries = await db.select({
          weekId: driverShiftAssignmentsTable.weekId, factoryId: driverShiftAssignmentsTable.factoryId,
          day: driverShiftAssignmentsTable.dayOfWeek, shift: driverShiftAssignmentsTable.shift,
        })
        .from(driverShiftAssignmentsTable)
        .where(and(inArray(driverShiftAssignmentsTable.weekId, weeks.map(w => w.id)), eq(driverShiftAssignmentsTable.kind, "delivery")));
      const covered = new Set(deliveries.map(a => `${a.weekId}|${a.factoryId}|${a.day}|${a.shift}`));
      const startOf = new Map(weeks.map(w => [w.id, w.weekStart]));
      // «доїжджає сам» — по фабриці й поденно (services/selfTransport.ts)
      const selfMap = await loadSelfTransport();
      const entries = entriesAll.filter(e => !isSelfOn(selfMap, e.workerId, e.factoryId, entryDateStr(startOf.get(e.weekId)!, e.day)));
      const gapSlots = new Set<string>();
      for (const e of entries) {
        if (!transported.has(e.factoryId)) continue;
        if (entryDateStr(startOf.get(e.weekId)!, e.day) < today) continue; // past — nothing to fix
        const k = `${e.weekId}|${e.factoryId}|${e.day}|${e.shift}`;
        if (!covered.has(k)) gapSlots.add(k);
      }
      driverGaps = gapSlots.size;
    }
  }

  const availabilityMissing = (await missingAvailabilityWorkers(nextWeek, scope)).length;

  // розсинхрон полів-двійників (вік/студент/місто фабрики) — канон описаний у services/dataDrift.ts; глобальна гігієна — не для скоупу
  const { findDataDrift, driftTotal } = await import("../services/dataDrift");
  const dataDrift = scope ? 0 : driftTotal(await findDataDrift());

  // легалізація (кеш worker_legality, лише активні): без підстави/даних, строки в червоній зоні (defaults.lead_days.urgentDays), аплоуди з бота на перевірці
  const leadDays = await (await import("../services/legalityRecompute")).loadLeadDays();
  // «без підстави / без даних» — як на сторінці «Легалізація» (#89): перебування або праця, і лише ті, хто працює зараз;
  // вісь «умова» сюди не входить (вона на вкладці «Умови й документи»)
  const noBasisIds = (await db.select({ id: workerLegalityTable.workerId }).from(workerLegalityTable)
    .innerJoin(workersTable, eq(workerLegalityTable.workerId, workersTable.id))
    .where(and(eq(workersTable.isActive, true), wScope(workerLegalityTable.workerId),
      or(inArray(workerLegalityTable.stay, ["illegal", "unknown"]), inArray(workerLegalityTable.work, ["illegal", "unknown"]))))).map(r => r.id);
  const workNow = await (await import("../services/workingNow")).loadWorkNow(noBasisIds, today);
  const [legalityIllegal, legalityExpiring, pendingDocUploads] = await Promise.all([
    Promise.resolve(noBasisIds.filter(id => workNow.get(id)?.now).length),
    count(db.select({ n: sql<number>`count(*)::int` }).from(workerLegalityTable)
      .where(and(gte(workerLegalityTable.nextExpiryAt, today), lte(workerLegalityTable.nextExpiryAt, addDaysStr(today, leadDays.urgent)), wScope(workerLegalityTable.workerId)))),
    count(db.select({ n: sql<number>`count(*)::int` }).from(workerDocumentsTable).innerJoin(workersTable, eq(workerDocumentsTable.workerId, workersTable.id))
      .where(and(eq(workerDocumentsTable.status, "pending"), eq(workersTable.isActive, true), wScope(workerDocumentsTable.workerId)))),
  ]);

  ok(res, {
    pendingAbsences, hoursDisputes, pendingAdvances, unlinkedUnplanned,
    unmarkedAttendance, driverGaps, availabilityMissing, dataDrift,
    legalityIllegal, legalityExpiring, pendingDocUploads, legalityUrgentDays: leadDays.urgent,
  });
});

// ─── Workers ─────────────────────────────────────────────────────────────────
router.get("/workers", WORKERS_RO, async (req, res) => {
  const factoryId = req.query.factoryId ? Number(req.query.factoryId) : undefined;
  const companies = await db.select().from(companiesTable);
  const coMap = new Map(companies.map(c => [c.id, c.name]));
  const positions = await db.select().from(positionsTable);
  const posMap = new Map(positions.map(p => [p.id, p]));
  // Зріз умов з модуля підпису для колонки «Легалізація»: остання жива umowa (факторі-пакет),
  // чия фабрика належить фірмі працівника, + сталий підписаний комплект. Фірма на умові не
  // зберігається — беремо через factories.company_id.
  const CONTRACT_LIVE = ["approved", "sent", "viewed", "worker_signed", "signed"];
  const contractRows = await db.select({
      id: contractsTable.id, workerId: contractsTable.workerId, factoryId: contractsTable.factoryId, status: contractsTable.status,
      dateTo: contractsTable.dateTo, factoryCompanyId: factoriesTable.companyId, factoryName: factoriesTable.name,
    }).from(contractsTable).leftJoin(factoriesTable, eq(contractsTable.factoryId, factoriesTable.id))
    .where(inArray(contractsTable.status, CONTRACT_LIVE)).orderBy(desc(contractsTable.id));
  // лише пакети з umową: świadectwo при звільненні теж має factoryId і статус sent, але умовою не є.
  // Пакет без жодного файла (старі/тестові рядки) не відкидаємо — виключаємо лише ті, чиї файли всі не-umowa.
  const fileKinds = contractRows.length ? await db.select({ contractId: contractFilesTable.contractId, kind: documentTemplatesTable.kind }).from(contractFilesTable)
    .innerJoin(documentTemplatesTable, eq(contractFilesTable.templateId, documentTemplatesTable.id))
    .where(inArray(contractFilesTable.contractId, contractRows.map(c => c.id))) : [];
  const withFiles = new Set(fileKinds.map(r => r.contractId));
  const umowaIds = new Set(fileKinds.filter(r => r.kind === "umowa" || r.kind === "sprzatanie_umowa").map(r => r.contractId));
  const isUmowaPkg = (id: number) => umowaIds.has(id) || !withFiles.has(id);
  const todayStr = warsawDateStr();
  const contractsOf = (workerId: number, companyId: number | null) => {
    const mine = contractRows.filter(c => c.workerId === workerId);
    const umowa = mine.find(c => c.factoryId != null && isUmowaPkg(c.id) && (companyId == null || c.factoryCompanyId === companyId)) ?? null;
    const pkg = mine.find(c => c.factoryId == null) ?? null;
    return {
      umowa: umowa ? { id: umowa.id, status: umowa.status, dateTo: umowa.dateTo, factoryName: umowa.factoryName, expired: !!umowa.dateTo && umowa.dateTo < todayStr } : null,
      package: pkg ? { id: pkg.id, status: pkg.status } : null,
    };
  };
  const selfMapAll = await loadSelfTransport();
  // чинні додаткові фабрики (worker_factories, як liveFactoriesOf: без valid_to або valid_to після сьогодні;
  // рядок з майбутнім початком теж іде — заплановане переведення видно у фільтрі нової фабрики заздалегідь) —
  // фільтр фабрики у списку шукав лише за основною, і людину «з двох фабрик» на другій не знаходили (06.12.2026)
  // фірма додаткової фабрики — з рядка worker_factories, інакше фірма фабрики (фільтр «Фірма» теж шукає по них)
  const extraFacOf = new Map<number, number[]>();
  const extraFirmOf = new Map<string, number | null>(); // `${workerId}|${factoryId}` → фірма
  for (const x of await db.select({ workerId: workerFactoriesTable.workerId, factoryId: workerFactoriesTable.factoryId, companyId: workerFactoriesTable.companyId, factoryCompanyId: factoriesTable.companyId })
    .from(workerFactoriesTable).leftJoin(factoriesTable, eq(workerFactoriesTable.factoryId, factoriesTable.id))
    .where(sql`(${workerFactoriesTable.validTo} is null or ${workerFactoriesTable.validTo} > ${todayStr}::date)`)) {
    const l = extraFacOf.get(x.workerId) ?? [];
    if (!l.includes(x.factoryId)) l.push(x.factoryId);
    extraFacOf.set(x.workerId, l);
    extraFirmOf.set(`${x.workerId}|${x.factoryId}`, x.companyId ?? x.factoryCompanyId ?? null);
  }
  const rows = (await db
    .select({
      id: workersTable.id, fullName: workersTable.fullName, workerCode: workersTable.workerCode, referralCode: workersTable.referralCode,
      telegramId: workersTable.telegramId, factoryId: workersTable.factoryId, companyId: workersTable.companyId,
      positionId: workersTable.positionId, gender: workersTable.gender, fixedShift: workersTable.fixedShift,
      fixedShiftAlt: workersTable.fixedShiftAlt, fixedShiftAnchor: workersTable.fixedShiftAnchor,
      nationality: workersTable.nationality, nationalityCountry: workersTable.nationalityCountry, language: workersTable.language,
      gratyfikantName: workersTable.gratyfikantName, pesel: workersTable.pesel,
      factoryName: factoriesTable.name, status: workersTable.status, isActive: workersTable.isActive,
      doNotHire: workersTable.doNotHire, doNotHireReason: workersTable.doNotHireReason, // чорний список — окрема вкладка списку
      terminationDate: workersTable.terminationDate, terminationFactoryId: workersTable.terminationFactoryId, // пікери графіку ховають з цієї дати
      hourlyRate: workersTable.hourlyRate, isStudent: workersTable.isStudent, under26: workersTable.under26,
      legalStatus: workersTable.legalStatus, birthDate: workersTable.birthDate,
      // світлофори легалізації з кешу worker_legality (усім ролям — без деталей документів, D6)
      lgOverall: workerLegalityTable.overall, lgStay: workerLegalityTable.stay, lgWork: workerLegalityTable.work,
      lgNextExpiry: workerLegalityTable.nextExpiryAt, lgReview: workerLegalityTable.reviewRequired,
      lgDerived: workerLegalityTable.derivedLegalStatus, lgMismatch: workerLegalityTable.legacyMismatchKind,
      lgEffective: workerLegalityTable.effectiveLegalStatus, lgSource: workerLegalityTable.effectiveSource,
    })
    .from(workersTable)
    .leftJoin(factoriesTable, eq(workersTable.factoryId, factoriesTable.id))
    .leftJoin(workerLegalityTable, eq(workerLegalityTable.workerId, workersTable.id))
    .where(scopeOf(req) ? workerInScopeSql(scopeOf(req)!) : undefined)
    .orderBy(workersTable.fullName))
    .map(({ birthDate, lgOverall, lgStay, lgWork, lgNextExpiry, lgReview, lgDerived, lgMismatch, lgEffective, lgSource, ...r }) => {
      // «доїжджає сам» — зріз по основній фабриці на сьогодні (worker_self_transport);
      // модалка редагування бере звідси початковий стан чекбокса
      const selfIv = r.factoryId != null ? selfIntervalOn(selfMapAll, r.id, r.factoryId, todayStr) : undefined;
      // форма легалізації + похідні статуси для фільтрів/підсвітки списку —
      // доступні всім ролям (як і в профілі); сирі payroll-поля лишаються owner-only.
      // legalStatus — ручне поле профілю; effectiveLegalStatus — те, що йде у виплати
      // (за документами, коли людина повністю оформлена, інакше ручне) — resolver 06.09.2026
      const legalStatus = normalizeProfileLegal(r.legalStatus) ?? r.legalStatus;
      const eff = effectiveView({ legalStatus: r.legalStatus, isStudent: r.isStudent }, lgOverall ? { overall: lgOverall, derivedLegalStatus: lgDerived, legacyMismatchKind: lgMismatch ?? "none" } : null);
      const s26 = stud26Of({ isStudent: eff.isStudent, legalStatus: eff.legalStatus, birthDate, under26: r.under26 });
      const extraFactoryIds = r.isActive ? (extraFacOf.get(r.id) ?? []).filter(id => id !== r.factoryId && factoryInScope(scopeOf(req), id)) : []; // скоуп-адміну — лише свої фабрики
      const extraCompanyIds = [...new Set(extraFactoryIds.map(id => extraFirmOf.get(`${r.id}|${id}`)).filter((c): c is number => c != null && c !== r.companyId))];
      return {
        ...r,
        selfTransport: !!selfIv, selfTransportSince: selfIv?.since ?? null,
        extraFactoryIds, extraCompanyIds,
        legalStatus,
        effectiveLegalStatus: eff.legalStatus, legalSource: eff.legalSource,
        student: s26.isStudent,
        stud26: s26.isStudent && s26.under26,
        legality: lgOverall ? { overall: lgOverall, stay: lgStay, work: lgWork, nextExpiryAt: lgNextExpiry, reviewRequired: !!lgReview, derivedLegalStatus: lgDerived, legacyMismatchKind: lgMismatch } : null,
        contracts: contractsOf(r.id, r.companyId),
        companyName: r.companyId ? (coMap.get(r.companyId) ?? null) : null,
        positionName: r.positionId ? (posMap.get(r.positionId)?.name ?? null) : null,
        positionColor: r.positionId ? (posMap.get(r.positionId)?.color ?? null) : null,
      };
    });
  const filtered = rows.filter(r => factoryId == null || r.factoryId === factoryId || r.extraFactoryIds.includes(factoryId));
  // payroll fields are financial — owner only
  if (!canFinance(req)) {
    return ok(res, filtered.map(({ hourlyRate, isStudent, under26, ...rest }) => rest));
  }
  ok(res, filtered);
});

const normGender = (g: any): string | null => (g === "male" || g === "female") ? g : null;
const normFixedShift = (s: any): string | null => (s != null && /^[1-6]$/.test(String(s))) ? String(s) : null;
// Чергування закріпленої зміни (23.10.2026): alt лише разом із закріпленою і не та сама; якір —
// понеділок (нормалізуємо); alt щойно ввімкнули без якоря → якір = поточний тиждень (цього тижня —
// закріплена, наступного — alt). Поля, яких у body нема, беруться з поточного рядка (PATCH).
const isCalendarDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const fixedShiftFields = (body: any, before?: { fixedShift: string | null; fixedShiftAlt: string | null; fixedShiftAnchor: string | null }) => {
  const has = (k: string) => body?.[k] !== undefined;
  if (!has("fixedShift") && !has("fixedShiftAlt") && !has("fixedShiftAnchor")) return {};
  const fs = has("fixedShift") ? normFixedShift(body.fixedShift) : before?.fixedShift ?? null;
  let alt = has("fixedShiftAlt") ? normFixedShift(body.fixedShiftAlt) : before?.fixedShiftAlt ?? null;
  let anchor = has("fixedShiftAnchor")
    ? (isCalendarDate(body.fixedShiftAnchor) ? mondayOf(body.fixedShiftAnchor) : null) // «2026-02-30» не приймаємо (JS тихо зсунув би)
    : before?.fixedShiftAnchor ?? null;
  if (!fs || alt === fs) alt = null;
  if (!alt) anchor = null; else if (!anchor) anchor = mondayOf(warsawToday());
  return { fixedShift: fs, fixedShiftAlt: alt, fixedShiftAnchor: anchor };
};
// національність — прапорець біля імені (профіль, довози, сводна); дзеркало веб-каталогу lib/nationality.ts
const NATIONALITIES = ["ukraine", "belarus", "poland", "moldova", "romania", "georgia", "azerbaijan", "turkey", "eu_other", "africa", "latin_america", "central_asia", "south_asia", "other"];

router.post("/workers", RW, async (req, res) => {
  const { fullName, factoryId, companyId, positionId, gender, fixedShift, telegramId, workerCode, hourlyRate, isStudent, under26, selfTransport, force } = req.body ?? {};
  if (!fullName?.trim()) return fail(res, 400, "Вкажіть ім'я");
  // захист від дублікатів: схоже імʼя вже в базі → 409; force=true створює свідомо
  if (!force) {
    const likely = findLikelyDuplicate(String(fullName), await db.select().from(workersTable));
    if (likely) {
      return res.status(409).json({
        error: `Схожий працівник уже є: ${likely.fullName} (№${likely.workerCode ?? likely.id}${likely.isActive ? "" : ", звільнений"})`,
        duplicate: { id: likely.id, fullName: likely.fullName, workerCode: likely.workerCode, isActive: likely.isActive },
      });
    }
  }
  let code = workerCode?.trim();
  if (code && !/^\d+$/.test(code)) return fail(res, 400, "Код — лише цифри");
  if (!code) code = await nextWorkerCode();
  const dup = await db.select().from(workersTable).where(eq(workersTable.workerCode, code));
  if (dup.length) return fail(res, 400, `Код ${code} вже зайнятий`);
  // telegram_id у схемі unique — без перевірки конфлікт падав би 500-кою з БД
  const tgId = telegramId?.trim() || null;
  if (tgId) {
    const [holder] = await db.select().from(workersTable).where(eq(workersTable.telegramId, tgId));
    if (holder) return fail(res, 400, `Telegram ID вже привʼязаний до ${holder.fullName} (№${holder.workerCode ?? holder.id}${holder.isActive ? "" : ", звільнений"})`);
  }
  if (strOrNull(req.body?.nationalityCountry) && !canonicalCountry(strOrNull(req.body.nationalityCountry))) return fail(res, 400, "Невідома країна громадянства — оберіть зі списку");
  const values: any = {
    fullName: fullName.trim(), factoryId: factoryId ?? null, companyId: companyId ?? null,
    positionId: positionId ?? null, gender: normGender(gender), fixedShift: normFixedShift(fixedShift), ...fixedShiftFields(req.body),
    telegramId: tgId, workerCode: code,
    ...(() => { // країна громадянства (#85) задає й регіон; без країни — регіон як раніше (одна країна в регіоні — підставляємо)
      const country = canonicalCountry(strOrNull(req.body?.nationalityCountry)) || null;
      const region = country ? countryToCatalog(country) : NATIONALITIES.includes(String(req.body?.nationality)) ? String(req.body.nationality) : null;
      return { nationality: region, nationalityCountry: country ?? countryOfRegion(region) };
    })(),
    gratyfikantName: strOrNull(req.body?.gratyfikantName),
    pesel: typeof req.body?.pesel === "string" && /^\d{11}$/.test(req.body.pesel.trim()) ? req.body.pesel.trim() : null,
    middleName: strOrNull(req.body?.middleName),
  };
  if (canFinance(req)) {
    if (hourlyRate !== undefined) { const r = parseRate(hourlyRate); if (r != null) values.hourlyRate = r; }
    if (isStudent !== undefined) values.isStudent = !!isStudent;
    if (under26 !== undefined) values.under26 = !!under26;
  }
  const [w] = await db.insert(workersTable).values(values).returning();
  // «доїжджає сам» — по фабриці й поденно: чекбокс модалки = інтервал на обрану фабрику
  if (selfTransport && w!.factoryId != null) {
    const since = typeof req.body?.selfTransportSince === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.selfTransportSince)
      ? req.body.selfTransportSince : warsawToday();
    await setSelfTransport(w!.id, w!.factoryId, true, since);
    await journalSelfTransport(w!.id, w!.factoryId, "firma", selfLabel({ since, until: null }), since, (req as AuthedRequest).admin?.adminId ?? null);
  }
  // нова людина могла вже фігурувати в сводних — підвʼязуємо її історію за іменем
  import("../services/svodniSync").then(m => m.rematchSvodni()).catch(() => {});
  import("../services/tasks").then(m => m.workerTrigger("worker_created", w)).catch(() => {}); // шаблони задач «при реєстрації»
  ok(res, stripWorkerEcho(w, req));
});

// Nullable text field from a JSON body: null/empty → SQL NULL. Plain String(x) here is
// a trap — String(null) is the literal "null" (it once wiped workers' bot languages).
const strOrNull = (v: unknown): string | null => (v == null ? null : String(v).trim() || null);

// Поля профілю, зміни яких пишуться в журнал worker_changes (історія станів
// людини; effective_date = сьогодні для звичайного PATCH, обрана дата — через
// /svodni/profile-apply). Використовується сводними і майбутніми сегментами.
const JOURNALED_FIELDS = [
  "factoryId", "positionId", "legalStatus", "birthDate", "notifyHours", "employmentStartDate",
  "firstWorkDate", // перший робочий день: від нього рахується powiadomienie UA (обовʼязки легалізації)
  "agramStazBonus", "agramCashBonus", "hourlyRate", "hourlyRateNetto", "isStudent",
  "payoutPrefKind", "payoutPrefValue",
  "nationality", // прапорець біля імені: історія зміни — в журналі
  "companyId",   // фірма-роботодавець: дата переходу = employerSince для легалізації (обов'язки/документи на фірму); лише журнал, поведінка PATCH без змін
] as const;
const warsawToday = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
async function journalWorkerChanges(workerId: number, before: Record<string, unknown>, patch: Record<string, unknown>, adminId: number | null, effectiveDate?: string) {
  for (const f of JOURNALED_FIELDS) {
    if (!(f in patch)) continue;
    const oldV = before[f], newV = patch[f];
    if (String(oldV ?? "") === String(newV ?? "")) continue;
    await db.insert(workerChangesTable).values({
      workerId, field: f,
      oldValue: oldV == null ? null : String(oldV),
      newValue: newV == null ? null : String(newV),
      effectiveDate: effectiveDate ?? warsawToday(),
      adminId,
    }).catch(err => logger.error({ err }, "worker change journal failed"));
  }
}

router.patch("/workers/:id", PROFILE_RW, async (req, res) => {
  const id = Number(req.params.id);
  const { fullName, factoryId, companyId, positionId, gender, fixedShift, telegramId, workerCode, language, hourlyRate, isStudent, under26, selfTransport } = req.body ?? {};
  const [before] = await db.select().from(workersTable).where(eq(workersTable.id, id));
  // Без editData (лише workerProfile) — тільки білий список полів; чуже поле не ігноруємо мовчки, а відмовляємо
  // з назвою. Фабрику така роль міняє, але не прибирає, і не забирає людину з основної фабрики поза своїм
  // доступом (людина у скоупі через додаткову фабрику) — як і «Перевести».
  const patchAdmin = (req as AuthedRequest).admin!;
  if (!hasCap(patchAdmin.role, patchAdmin.caps, "editData")) {
    const extra = Object.keys(req.body ?? {}).filter(k => !PROFILE_ONLY_FIELDS.has(k) && k !== "_effectiveDate" && k !== "_reason");
    if (extra.length) return fail(res, 403, `Ваша роль править лише основні дані профілю (імʼя, PESEL, стать, посада, фабрика, фірма, мова). Недоступно: ${extra.join(", ")}`);
    // мова бота й документів (зголошення #69): лише відома мова або порожньо
    if (language != null && language !== "" && !(typeof language === "string" && WORKER_LANGS.has(language))) return fail(res, 400, "Невідома мова");
    if (fullName !== undefined && (typeof fullName !== "string" || !fullName.trim())) return fail(res, 400, "Імʼя не може бути порожнім");
    for (const k of ["middleName", "pesel"] as const) {
      const v = req.body?.[k];
      if (v != null && typeof v !== "string") return fail(res, 400, `Невірне значення ${k}`);
    }
    // id — лише null або ціле > 0 (рядок "" чи масив не мають доходити до UPDATE)
    for (const [k, v] of [["factoryId", factoryId], ["companyId", companyId], ["positionId", positionId]] as const) {
      if (v != null && !(typeof v === "number" && Number.isInteger(v) && v > 0)) return fail(res, 400, `Невірне значення ${k}`);
    }
    if (factoryId !== undefined && before && (factoryId ?? null) !== before.factoryId) {
      if (factoryId == null) return fail(res, 403, "Прибрати фабрику з профілю ваша роль не може — змініть на іншу або скористайтесь «Звільнити»");
      if (patchAdmin.scope && before.factoryId != null && !factoryInScope(patchAdmin.scope, before.factoryId)) return fail(res, 403, "Основна фабрика працівника поза вашим доступом — змінити її не можна");
    }
  }
  const meta = changeMeta(req.body); // вкладка «Dane»: «діє з» і підстава — лише для журналу q.*
  if (typeof meta === "string") return fail(res, 400, meta);
  const patch: any = {};
  if (fullName !== undefined) patch.fullName = String(fullName).trim();
  // точне написання в Gratyfikant nexo — живе лише в експорті naliczeń
  if (req.body?.gratyfikantName !== undefined) patch.gratyfikantName = strOrNull(req.body.gratyfikantName);
  if (req.body?.pesel !== undefined) {
    const p = strOrNull(req.body.pesel);
    if (p && !/^\d{11}$/.test(p)) return fail(res, 400, "PESEL — 11 цифр");
    patch.pesel = p;
  }
  if (req.body?.middleName !== undefined) patch.middleName = strOrNull(req.body.middleName);
  if (factoryId !== undefined) patch.factoryId = factoryId ?? null;
  if (companyId !== undefined) patch.companyId = companyId ?? null;
  // Фабрика → фірма (зголошення #28): перевели на іншу фабрику, а фірму лишили стару — умови, ZUS і
  // powiadomienie йшли б не на того роботодавця. Якщо фабрика СПРАВДІ змінилась, фірму в цьому ж
  // запиті не передали (бейдж фабрики в профілі), і в нової фабрики фірма одна (не multi_firm) —
  // ставимо фірму фабрики. Форма редагування шле обидва поля й підставляє фірму сама (WorkerModal) —
  // там свідомий вибір іншої фірми поважаємо.
  let autoCompany: { id: number; name: string } | null = null;
  if (before && patch.factoryId != null && patch.factoryId !== before.factoryId && companyId === undefined) {
    const [nf] = await db.select({ companyId: factoriesTable.companyId, multiFirm: factoriesTable.multiFirm }).from(factoriesTable).where(eq(factoriesTable.id, Number(patch.factoryId)));
    if (nf && !nf.multiFirm && nf.companyId != null && nf.companyId !== before.companyId) {
      patch.companyId = nf.companyId;
      const [co] = await db.select({ name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, nf.companyId));
      autoCompany = { id: nf.companyId, name: co?.name ?? `#${nf.companyId}` };
    }
  }
  if (positionId !== undefined) patch.positionId = positionId ?? null;
  if (gender !== undefined) patch.gender = normGender(gender);
  if (fixedShift !== undefined) patch.fixedShift = normFixedShift(fixedShift);
  Object.assign(patch, fixedShiftFields(req.body, before)); // + чергування (alt/якір), узгоджене з закріпленою
  if (telegramId !== undefined) {
    // telegram_id unique: чужа привʼязка → людське 400 замість 500 з БД
    const tgId = strOrNull(telegramId);
    if (tgId) {
      const [holder] = await db.select().from(workersTable).where(eq(workersTable.telegramId, tgId));
      if (holder && holder.id !== id) return fail(res, 400, `Telegram ID вже привʼязаний до ${holder.fullName} (№${holder.workerCode ?? holder.id}${holder.isActive ? "" : ", звільнений"})`);
    }
    patch.telegramId = tgId;
    // інший Telegram = чужий @нік: скидаємо, бот запише актуальний при наступній дії людини
    if (tgId !== (before?.telegramId ?? null)) patch.telegramUsername = null;
  }
  if (workerCode !== undefined) {
    const code = strOrNull(workerCode);
    if (code) {
      if (!/^\d+$/.test(code)) return fail(res, 400, "Код — лише цифри");
      const dup = await db.select().from(workersTable).where(eq(workersTable.workerCode, code));
      if (dup.some(d => d.id !== id)) return fail(res, 400, `Код ${code} вже зайнятий`);
      patch.workerCode = code;
    } else patch.workerCode = null;
  }
  if (language !== undefined) patch.language = strOrNull(language);
  // «доїжджає сам» — по фабриці й поденно (worker_self_transport). Чекбокс модалки
  // стосується фабрики, ЯКУ МОДАЛКА ПОКАЗУВАЛА (before.factoryId) — зміна фабрики
  // в тому ж збереженні режим на нову НЕ переносить (рішення 11.09.2026).
  // Ідемпотентно: модалка завжди шле поточні значення — діємо лише на реальну
  // зміну (стан на сьогодні або явно інша дата «з»).
  const selfFactoryId: number | null = before?.factoryId ?? null;
  const selfSinceRaw = req.body?.selfTransportSince;
  if (selfSinceRaw !== undefined && selfSinceRaw !== null && selfSinceRaw !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(String(selfSinceRaw))) {
    return fail(res, 400, "Дата «діє з» — формат YYYY-MM-DD");
  }
  if (before && selfFactoryId != null && (selfTransport !== undefined || typeof selfSinceRaw === "string")) {
    const today = warsawToday();
    const curIv = selfIntervalOn(await loadSelfTransport([id]), id, selfFactoryId, today);
    const wantSelf = selfTransport !== undefined ? !!selfTransport : !!curIv;
    const wantSince = typeof selfSinceRaw === "string" && selfSinceRaw ? selfSinceRaw : null;
    const selfAdmin = (req as AuthedRequest).admin?.adminId ?? null;
    if (wantSelf !== !!curIv) {
      const at = wantSince ?? today;
      await setSelfTransport(id, selfFactoryId, wantSelf, at);
      const after = selfIntervalOn(await loadSelfTransport([id]), id, selfFactoryId, at);
      await journalSelfTransport(id, selfFactoryId, selfLabel(curIv), selfLabel(after), at, selfAdmin);
    } else if (curIv && wantSince && wantSince !== curIv.since) {
      await moveSelfTransportSince(id, selfFactoryId, wantSince);
      await journalSelfTransport(id, selfFactoryId, selfLabel(curIv), selfLabel({ ...curIv, since: wantSince }), wantSince, selfAdmin);
    }
  }
  // перший робочий день — операційне поле графікової (editData), не фінансове;
  // порожнє → система знову поставить сама з першої явки
  if (req.body?.firstWorkDate !== undefined) {
    const d = strOrNull(req.body.firstWorkDate);
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return fail(res, 400, "Перший робочий день — формат YYYY-MM-DD");
    patch.firstWorkDate = d;
  }
  if (req.body?.nationality !== undefined) {
    const n = strOrNull(req.body.nationality);
    if (n && !NATIONALITIES.includes(n)) return fail(res, 400, "Невідома національність");
    patch.nationality = n;
    // інше громадянство — ручне підтвердження старого втрачає сенс (движок перевірить документи заново)
    if (before && n !== before.nationality) {
      patch.nationalityVerifiedAt = null; patch.nationalityVerifiedBy = null;
      patch.nationalityCountry = countryOfRegion(n); // інший регіон — стара країна вже не пасує; одна країна в регіоні — вона
    } else if (before) {
      // регіон той самий — країну пишемо разом з ним (а не лишаємо «як є в базі»): одночасна зміна країни іншим
      // адміном не лишить пару «регіон одного запиту + країна іншого»
      const cur = before.nationalityCountry;
      patch.nationalityCountry = cur && countryToCatalog(cur) === n ? cur : countryOfRegion(n);
    }
  }
  // Країна громадянства (#85, 15.12.2026): лише з каталогу; задає й регіон (правила легальності — по регіонах).
  // Порожньо — прибрати країну, регіон лишається.
  if (req.body?.nationalityCountry !== undefined) {
    const raw = strOrNull(req.body.nationalityCountry);
    const country = raw ? canonicalCountry(raw) : "";
    if (raw && !country) return fail(res, 400, "Невідома країна громадянства — оберіть зі списку");
    patch.nationalityCountry = country || null;
    if (country) {
      const region = countryToCatalog(country);
      patch.nationality = region;
      const changed = !!before && region !== before.nationality;
      patch.nationalityVerifiedAt = changed ? null : before?.nationalityVerifiedAt ?? null;
      patch.nationalityVerifiedBy = changed ? null : before?.nationalityVerifiedBy ?? null;
    }
  }
  const { birthDate } = req.body ?? {};
  if (birthDate !== undefined) {
    const bd = strOrNull(birthDate);
    if (bd && !/^\d{4}-\d{2}-\d{2}$/.test(bd)) return fail(res, 400, "Дата народження — формат YYYY-MM-DD");
    patch.birthDate = bd;
    // «до 26» — податкова властивість, виводиться з дати народження; очищення
    // дати скидає прапорець (безпечний бік: без дати не вважаємо пільговиком)
    patch.under26 = bd ? new Date(bd).getTime() > Date.now() - 26 * 365.25 * 86400000 : false;
  }
  // форма легалізації (student|dyplom|do26|zus|oczekuje|karta_pobytu|staly_pobyt|polak) + години в повідомленні
  const { legalStatus, notifyHours } = req.body ?? {};
  if (legalStatus !== undefined) {
    const ls = strOrNull(legalStatus);
    if (ls && !LEGAL_STATUSES.includes(ls as any)) return fail(res, 400, "Невідома форма легалізації");
    patch.legalStatus = ls;
    // статус керує прапорцем студента, включно з очищенням: «—» ≠ студент
    patch.isStudent = ls === "student";
  }
  if (notifyHours !== undefined) {
    const nh = notifyHours == null || notifyHours === "" ? null : Number(notifyHours);
    if (nh != null && (!Number.isFinite(nh) || nh < 0)) return fail(res, 400, "Години в повідомленні — число");
    patch.notifyHours = nh;
  }
  // дата працевлаштування + галочки бонусів (Agram/LST) впливають на ЗП —
  // редагування лише з доступом до кшєнгових даних (svodniSensitive)
  const { employmentStartDate, agramStazBonus, agramCashBonus } = req.body ?? {};
  if (employmentStartDate !== undefined || agramStazBonus !== undefined || agramCashBonus !== undefined) {
    if (!hasCap((req as AuthedRequest).admin!.role, (req as AuthedRequest).admin!.caps, "svodniSensitive")) return fail(res, 403, "forbidden");
    if (employmentStartDate !== undefined) {
      const d = strOrNull(employmentStartDate);
      if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return fail(res, 400, "Дата працевлаштування — формат YYYY-MM-DD");
      patch.employmentStartDate = d;
    }
    if (agramStazBonus !== undefined) patch.agramStazBonus = !!agramStazBonus;
    if (agramCashBonus !== undefined) patch.agramCashBonus = !!agramCashBonus;
  }
  // примітка — закритий шар сводних або право workerNote
  const { note, payoutPrefKind, payoutPrefValue } = req.body ?? {};
  if (note !== undefined) {
    if (!canWorkerNoteReq(req)) return fail(res, 403, "forbidden");
    patch.note = strOrNull(note);
  }
  // побажання по виплаті — лише з доступом до закритого шару сводних
  if (payoutPrefKind !== undefined || payoutPrefValue !== undefined) {
    if (!hasCap((req as AuthedRequest).admin!.role, (req as AuthedRequest).admin!.caps, "svodniSensitive")) return fail(res, 403, "forbidden");
    if (payoutPrefKind !== undefined) {
      const k = strOrNull(payoutPrefKind);
      if (k && !["all_konto", "hours", "amount"].includes(k)) return fail(res, 400, "Невідомий тип побажання");
      patch.payoutPrefKind = k;
      if (!k) patch.payoutPrefValue = null;
    }
    if (payoutPrefValue !== undefined) {
      const v = payoutPrefValue == null || payoutPrefValue === "" ? null : Number(payoutPrefValue);
      if (v != null && (!Number.isFinite(v) || v < 0)) return fail(res, 400, "Значення побажання — число");
      patch.payoutPrefValue = v;
    }
  }
  // payroll fields — owner only
  if (canFinance(req)) {
    // порожньо = «авто» за правилами фабрики (ставка-override знімається)
    if (hourlyRate !== undefined) patch.hourlyRate = parseRate(hourlyRate);
    if (isStudent !== undefined) patch.isStudent = !!isStudent;
    if (under26 !== undefined) patch.under26 = !!under26;
  }
  // порожній patch (усі поля відфільтровані гейтами) — не 500, а поточний рядок
  const [w] = Object.keys(patch).length
    ? await db.update(workersTable).set(patch).where(eq(workersTable.id, id)).returning()
    : await db.select().from(workersTable).where(eq(workersTable.id, id));
  if (before) {
    await journalWorkerChanges(id, before as any, patch, (req as AuthedRequest).admin?.adminId ?? null);
    const own = Object.fromEntries((["pesel", "middleName", "fullName"] as const).filter(k => k in patch).map(k => [k, patch[k]]));
    await journalQuestionnaire(id, before as any, own, (req as AuthedRequest).admin?.adminId ?? null, meta);
  }
  // зміна полів, від яких залежить легальність (фірма/національність/дати/легасі-статус) → перерахунок кешу (best-effort)
  if (LEGALITY_PROFILE_FIELDS.some(f => f in patch)) void workerLegalityChanged(id);
  // Mid-month factory change: offer a report for the OLD factory right away
  // (fire-and-forget; only sent if they actually worked there this month).
  if (before?.factoryId && patch.factoryId !== undefined && patch.factoryId !== before.factoryId && w?.telegramId) {
    import("../bot/notify")
      .then(m => m.offerTransferReport(w.id, before.factoryId!))
      .catch(err => logger.error({ err }, "transfer report offer failed"));
  }
  // worker-docs-signing §7: якщо на старій фабриці була ПІДПИСАНА умова — фронт
  // пропонує згенерувати нову (POST /workers/:id/contracts з supersedesId).
  // Стара умова НЕ чіпається тут — superseded виставляється лише при підписанні
  // нової (Етап 5).
  let supersedeContractId: number | null = null;
  if (before?.factoryId && patch.factoryId !== undefined && patch.factoryId !== before.factoryId) {
    const [signed] = await db.select({ id: contractsTable.id }).from(contractsTable)
      .where(and(eq(contractsTable.workerId, id), eq(contractsTable.status, "signed"), eq(contractsTable.factoryId, before.factoryId)))
      .orderBy(desc(contractsTable.id)).limit(1);
    supersedeContractId = signed?.id ?? null;
  }
  ok(res, { ...stripWorkerEcho(w, req), supersedeContractId, autoCompany });
});

// Профіль без фабрики («нічий» — lib/scope.ts orphanWorkerSql): призначити фабрику може й роль без
// editData (workerLifecycle); скоуп-адмін — лише свою (гейт звіряє body.factoryId). Фірма — з фабрики,
// якщо вона в неї одна. Зміна фабрики профілю, в якого вона вже є, — як і раніше лише PATCH (editData).
router.post("/workers/:id/assign-factory", LIFECYCLE, async (req, res) => {
  const id = Number(req.params.id), factoryId = Number(req.body?.factoryId);
  if (!Number.isInteger(factoryId) || factoryId <= 0) return fail(res, 400, "Виберіть фабрику");
  const [before] = await db.select().from(workersTable).where(eq(workersTable.id, id));
  if (!before) return fail(res, 404, "Не знайдено");
  if (!before.isActive) return fail(res, 400, "Профіль неактивний");
  if (before.factoryId != null) return fail(res, 400, "У працівника вже є фабрика — змінити її можна в картці (право редагування)");
  const [f] = await db.select({ id: factoriesTable.id, companyId: factoriesTable.companyId, multiFirm: factoriesTable.multiFirm }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!f) return fail(res, 404, "Фабрику не знайдено");
  const patch: Record<string, unknown> = { factoryId };
  if (!f.multiFirm && f.companyId != null && f.companyId !== before.companyId) patch.companyId = f.companyId;
  // передумови — у самому UPDATE: двоє адмінів різних фабрик одночасно не перепризначать одне одного
  const [w] = await db.update(workersTable).set(patch).where(and(eq(workersTable.id, id), isNull(workersTable.factoryId), eq(workersTable.isActive, true))).returning();
  if (!w) return fail(res, 409, "Фабрику цьому профілю щойно призначив хтось інший — оновіть сторінку");
  await journalWorkerChanges(id, before as any, patch, (req as AuthedRequest).admin?.adminId ?? null);
  void workerLegalityChanged(id);
  ok(res, stripWorkerEcho(w, req));
});

// Переведення на іншу фабрику (#58/#63/#55, 04.12.2026) — services/workerTransfer.ts: нова фабрика з дати,
// стара закінчується днем раніше (одразу або плановим виповідзенням по фабриці). Скоуп-адмін — лише
// між фабриками свого доступу. Нову умову генерують окремо (веб відкриває модалку одразу після).
router.post("/workers/:id/transfer", LIFECYCLE, async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body ?? {};
  const from = Number(b.fromFactoryId), to = Number(b.toFactoryId);
  if (!Number.isInteger(from) || from <= 0 || !Number.isInteger(to) || to <= 0) return fail(res, 400, "Виберіть фабрики");
  const trScope = (req as AuthedRequest).admin?.scope;
  if (trScope && !(factoryInScope(trScope, from) && factoryInScope(trScope, to))) return fail(res, 403, "Перевести можна лише між фабриками вашого доступу");
  const companyId = b.companyId == null || b.companyId === "" ? null : Number(b.companyId);
  const { transferWorker } = await import("../services/workerTransfer");
  const r = await transferWorker({ workerId: id, fromFactoryId: from, toFactoryId: to, companyId, date: String(b.date ?? ""), adminId: (req as AuthedRequest).admin?.adminId ?? null });
  if (!r.ok) return fail(res, 400, r.error);
  ok(res, { ...stripWorkerEcho(r.worker, req), transfer: { planned: r.planned, date: r.date, lastDay: r.lastDay, toFactoryId: r.toFactoryId, companyId: r.companyId, closedContracts: r.closedContracts, removedEntries: r.removedEntries } });
});

// Дата звільнення вже звільненого — services/workerFire.ts changeFireDate (22.10.2026)
router.put("/workers/:id/fire-date", LIFECYCLE, async (req, res) => {
  const { changeFireDate } = await import("../services/workerFire");
  const r = await changeFireDate(Number(req.params.id), String(req.body?.date ?? ""), (req as AuthedRequest).admin?.adminId ?? null);
  if (!r.ok) return fail(res, 400, r.error);
  ok(res, r);
});

router.post("/workers/:id/fire", LIFECYCLE, async (req, res) => {
  const id = Number(req.params.id);
  const offerReport = !!(req.body ?? {}).offerReport;
  // Опційна дата звільнення «від коли» (YYYY-MM-DD, дозволено минулим числом; множинне
  // звільнення зі списку обліку годин, модалка профілю); без неї — сьогодні. Уся логіка
  // (журнал, умови, нерозісланий графік, тригери, ланцюжок звільнення) — services/workerFire.ts.
  const rawDate = typeof (req.body ?? {}).date === "string" ? String(req.body.date) : "";
  // скоуп-адмін звільняє «з усіх» лише людину без чинної фабрики поза своїм доступом —
  // інакше виповідзення по фабриці (POST /workers/:id/termination {factoryId})
  const outside = await factoriesOutsideScope((req as AuthedRequest).admin?.scope, id);
  if (outside.length) return fail(res, 403, "Людина працює ще на фабриці поза вашим доступом — використайте виповідзення по фабриці");
  // «нічий» профіль (без фабрики) скоуп-адмін бачить, але звільнений він зник би з його скоупу, і
  // помилку вже не скасувати — спершу фабрика (assign-factory), тоді звільнення (ревʼю codex 05.11.2026)
  if ((req as AuthedRequest).admin?.scope) {
    const [cur] = await db.select({ factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, id));
    if (cur && cur.factoryId == null) return fail(res, 400, "У профілю немає фабрики — спершу призначте фабрику, тоді звільняйте");
  }
  const { fireWorker } = await import("../services/workerFire");
  // нотатка до звільнення й «не приступив до роботи» (зголошення #50) — services/workerFire.ts
  const fireNote = typeof (req.body ?? {}).note === "string" ? String(req.body.note) : null;
  const notStarted = (req.body ?? {}).notStarted === true;
  const r = await fireWorker({ workerId: id, date: rawDate || null, adminId: (req as AuthedRequest).admin?.adminId ?? null, source: "web", note: fireNote, notStarted });
  if (!r.ok) return fail(res, 400, r.error);
  const w = r.worker;
  // Farewell report: on the scheduler's request the leaver gets inline month
  // buttons in the bot (entry stays valid 30 days after firing).
  let reportOffered = false;
  if (offerReport && !notStarted && w?.telegramId) {
    try {
      const { farewellReportMonths, sendReportOffer } = await import("../bot/notify");
      reportOffered = await sendReportOffer(w.id, { months: await farewellReportMonths(w.id), textKey: "report.firedOffer" });
    } catch (e) { logger.error({ err: e }, "farewell report offer failed"); }
  }
  ok(res, { ...stripWorkerEcho(w, req), reportOffered, ...(notStarted ? { notStarted: true, annulledContracts: r.annulledContracts ?? 0, cancelledHireTasks: r.cancelledHireTasks ?? 0, zwuaNeeded: !!r.zwuaNeeded } : {}) });
});

// «Закінчити роботу» (21.12.2026) — єдина дія завершення роботи в профілі: вибір умов/фабрик, превʼю
// документів, підпис фірми на умовах, підписаних лише працівником (services/endWork.ts).
const canSignReq = (req: any) => hasCap((req as AuthedRequest).admin?.role, (req as AuthedRequest).admin?.caps, "workerDocs");
router.get("/workers/:id/end-work", LIFECYCLE, async (req, res) => {
  const date = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  const { previewEndWork } = await import("../services/endWork");
  const p = await previewEndWork(Number(req.params.id), date, req.query.by === "company" ? "company" : "worker", canSignReq(req));
  if (!p) return fail(res, 404, "Працівника не знайдено");
  const scope = (req as AuthedRequest).admin?.scope;
  // скоуп-адмін бачить фабрики поза доступом (щоб розуміти, що людина там лишається), але вибрати їх не може
  ok(res, { ...p, factories: p.factories.map(f => ({ ...f, inScope: !scope || factoryInScope(scope, f.factoryId) })) });
});
router.post("/workers/:id/end-work", LIFECYCLE, async (req, res) => {
  const id = Number(req.params.id);
  const { planEndWork, executeEndWork } = await import("../services/endWork");
  const pl = await planEndWork(id, req.body ?? {}, canSignReq(req));
  if (!pl.ok) return fail(res, pl.status, pl.error);
  const scope = (req as AuthedRequest).admin?.scope;
  if (scope) {
    if (pl.plan.touchedFactories.some(fid => !factoryInScope(scope, fid))) return fail(res, 403, "Фабрика поза вашим доступом");
    if (pl.plan.whole) {
      if ((await factoriesOutsideScope(scope, id)).length) return fail(res, 403, "Людина працює ще на фабриці поза вашим доступом");
      const [cur] = await db.select({ factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, id));
      if (cur && cur.factoryId == null) return fail(res, 400, "У профілю немає фабрики — спершу призначте фабрику, тоді звільняйте");
    }
  }
  const r = await executeEndWork(id, pl.plan, (req as AuthedRequest).admin?.adminId ?? null);
  // звільнено одразу — як і «Звільнити» раніше: на прохання графікової людина отримує в боті кнопки рапорту
  let reportOffered = false;
  if (r.firedNow && r.whole && !r.notStarted && (req.body ?? {}).offerReport === true) {
    try {
      const [w] = await db.select({ telegramId: workersTable.telegramId }).from(workersTable).where(eq(workersTable.id, id));
      if (w?.telegramId) {
        const { farewellReportMonths, sendReportOffer } = await import("../bot/notify");
        reportOffered = await sendReportOffer(id, { months: await farewellReportMonths(id), textKey: "report.firedOffer" });
      }
    } catch (e) { logger.error({ err: e }, "farewell report offer failed"); }
  }
  ok(res, { ...r, reportOffered });
});

// Виповідзення: запланована дата звільнення (null = скасувати). Дата ≤ сьогодні звільняє
// одразу; майбутня — крон 00:10 (services/workerFire.ts fireDueTerminations). factoryId —
// лише з цієї фабрики (людина лишається на решті), без нього — з усіх.
router.post("/workers/:id/termination", LIFECYCLE, async (req, res) => {
  const id = Number(req.params.id);
  const raw = (req.body ?? {}).date;
  const date = raw == null || raw === "" ? null : String(raw);
  const rawF = (req.body ?? {}).factoryId;
  const factoryId = rawF == null || rawF === "" ? null : Number(rawF);
  const termScope = (req as AuthedRequest).admin?.scope;
  if (termScope) {
    const outside = await factoriesOutsideScope(termScope, id);
    // поставити «з усіх» — лише людині без чинної фабрики поза скоупом
    if (date && factoryId == null && outside.length) return fail(res, 403, "Людина працює ще на фабриці поза вашим доступом — вкажіть фабрику, з якої йде");
    // чуже виповідзення (по фабриці поза скоупом або «з усіх» у людини з чужою фабрикою) не скасувати
    // й не перезаписати своїм — у профілі одна дата/фабрика
    const [cur] = await db.select({ td: workersTable.terminationDate, tf: workersTable.terminationFactoryId }).from(workersTable).where(eq(workersTable.id, id));
    if (cur?.td && (cur.tf != null ? !factoryInScope(termScope, cur.tf) : outside.length > 0)) return fail(res, 403, "Чинне виповідзення стосується фабрики поза вашим доступом");
  }
  if (factoryId != null && !Number.isInteger(factoryId)) return fail(res, 400, "factoryId");
  const { setTerminationDate } = await import("../services/workerFire");
  const r = await setTerminationDate(id, date, (req as AuthedRequest).admin?.adminId ?? null, factoryId);
  if (!r.ok) return fail(res, 400, r.error);
  ok(res, { ...stripWorkerEcho(r.worker, req), firedNow: r.firedNow });
});

// ─── Лист роботодавцю про виповідзення ───────────────────────────────────────
// Шаблон (один, у settings) редагується в Налаштування → Email-шаблони; чернетка
// рендериться на сервері (плейсхолдери), адреси — отримувачі фабрики (factory_email_recipients
// ∪ legacy client_email) + довільні; факт надсилання — у журнал worker_changes (terminationEmail).
router.get("/termination-email-template", RW, async (_req, res) => {
  const { getTerminationEmailTemplate, TERMINATION_EMAIL_DEFAULTS } = await import("../services/email");
  ok(res, { template: await getTerminationEmailTemplate(), defaults: TERMINATION_EMAIL_DEFAULTS });
});
router.put("/termination-email-template", RW, async (req, res) => {
  const subject = String(req.body?.subject ?? "").trim();
  const body = String(req.body?.body ?? "").trim();
  if (!subject || !body) return fail(res, 400, "Тема і текст листа обовʼязкові");
  const { saveTerminationEmailTemplate } = await import("../services/email");
  await saveTerminationEmailTemplate({ subject, body });
  ok(res, { subject, body });
});

// Чернетка листа для працівника: фабрики, де людина працює (з адресами), і текст
// під обрану (?factoryId=, типово termination_factory_id → основна). Без дати
// виповідзення можна передати ?date= (превʼю до збереження).
router.get("/workers/:id/termination-email", LIFECYCLE, async (req, res) => {
  const id = Number(req.params.id);
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, id));
  if (!w) return fail(res, 404, "Працівника не знайдено");
  const qDate = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : null;
  const date = qDate ?? (w.terminationDate ? String(w.terminationDate) : null);
  if (!date) return fail(res, 400, "Дата виповідзення не вказана");
  const { liveFactoriesOf } = await import("../services/workerFire");
  const { factoryEmailRecipients, getTerminationEmailTemplate, renderTerminationEmail } = await import("../services/email");
  // Фабрики — на ОСТАННІЙ робочий день (день перед датою): якщо дата вже настала,
  // endWorkerAtFactory уже поставив valid_to = date і сама фабрика випала б зі списку.
  // Явно запитану / записану в виповідзенні фабрику додаємо завжди.
  const lastDay = (() => { const d = new Date(date + "T00:00:00"); d.setDate(d.getDate() - 1); return d.toLocaleDateString("sv-SE"); })();
  const live = await liveFactoriesOf(w, lastDay);
  const reqF = req.query.factoryId != null && req.query.factoryId !== "" ? Number(req.query.factoryId) : null;
  for (const fid of [reqF, w.terminationFactoryId ?? null]) {
    if (fid != null && Number.isInteger(fid) && !live.some(f => f.factoryId === fid)) live.push({ factoryId: fid, primary: false, rowId: null, companyId: null, validFrom: null, validTo: null });
  }
  const facRows = live.length ? await db.select({ id: factoriesTable.id, name: factoriesTable.name, clientEmail: factoriesTable.clientEmail, companyId: factoriesTable.companyId }).from(factoriesTable).where(inArray(factoriesTable.id, live.map(f => f.factoryId))) : [];
  const companies = await db.select({ id: companiesTable.id, name: companiesTable.name }).from(companiesTable);
  const compName = (cid: number | null | undefined) => companies.find(c => c.id === cid)?.name ?? "";
  const factories = await Promise.all(live.map(async lf => {
    const f = facRows.find(x => x.id === lf.factoryId);
    const recipients = await factoryEmailRecipients(lf.factoryId, f?.clientEmail);
    // legacy client_email може прийти одним рядком «a@b.pl, c@d.pl»
    const seen = new Set<string>();
    const flat = recipients.flatMap(r => r.email.split(/[,;]/).map(x => x.trim()).filter(Boolean).map(email => ({ email, name: r.name })))
      .filter(r => !seen.has(r.email) && seen.add(r.email));
    return { id: lf.factoryId, name: f?.name ?? `#${lf.factoryId}`, company: compName(lf.companyId ?? w.companyId ?? f?.companyId), recipients: flat };
  }));
  const pick = factories.find(f => f.id === reqF) ?? factories.find(f => f.id === w.terminationFactoryId) ?? factories.find(f => f.id === w.factoryId) ?? factories[0];
  const tpl = await getTerminationEmailTemplate();
  const draft = renderTerminationEmail(tpl, { pracownik: w.fullName, data: date, fabryka: pick?.name ?? "", firma: pick?.company ?? "" });
  ok(res, { date, factoryId: pick?.id ?? null, factories, ...draft });
});

router.post("/workers/:id/termination-email", LIFECYCLE, async (req, res) => {
  const id = Number(req.params.id);
  const [w] = await db.select({ id: workersTable.id, fullName: workersTable.fullName }).from(workersTable).where(eq(workersTable.id, id));
  if (!w) return fail(res, 404, "Працівника не знайдено");
  const subject = String(req.body?.subject ?? "").trim();
  const body = String(req.body?.body ?? "").trim();
  if (!subject || !body) return fail(res, 400, "Тема і текст листа обовʼязкові");
  const toList = parseEmailList(req.body?.to);
  if (!toList) return fail(res, 400, "Некоректний email отримувача");
  const factoryId = req.body?.factoryId != null && req.body.factoryId !== "" && Number.isInteger(Number(req.body.factoryId)) ? Number(req.body.factoryId) : null;
  try {
    const { sendEmailWithAttachments } = await import("../services/email");
    await sendEmailWithAttachments(toList.join(", "), subject, body, []);
  } catch (e: any) {
    logger.error({ err: e, workerId: id }, "termination email failed");
    return fail(res, 500, e?.message ?? "Помилка надсилання email");
  }
  await db.insert(workerChangesTable).values({
    workerId: id, field: "terminationEmail", oldValue: null, newValue: `${toList.join(", ")}${factoryId != null ? ` @${factoryId}` : ""}`,
    effectiveDate: warsawToday(), adminId: (req as AuthedRequest).admin?.adminId ?? null,
  }).catch(() => {});
  ok(res, { sent: true, to: toList.join(", ") });
});

// «Обʼєднати з дублем» у профілі (22.10.2026, рішення власника: усі з editData): :id — профіль,
// що лишається, dropId — дубль (видаляється, усе переїжджає в :id; services/workerMerge.ts).
// Скоуп-адмін — лише коли обидва профілі в його скоупі (:id звіряє scopeGate).
const mergeDropId = async (req: any, res: any): Promise<number | null> => {
  const dropId = Number(req.query.dropId ?? req.body?.dropId);
  if (!Number.isInteger(dropId) || dropId <= 0) { fail(res, 400, "dropId обовʼязковий"); return null; }
  const { workerInScope } = await import("../lib/scope");
  if (!(await workerInScope(scopeOf(req), dropId))) { fail(res, 403, "Дубль поза вашим скоупом"); return null; }
  return dropId;
};
// Злиття дублів — editData або окреме право mergeWorkers (зголошення #23: офіс-менеджер бачить дубль,
// а злити не може). Скоуп: і профіль, що лишається (шлях), і дубль (mergeDropId) мають бути в скоупі.
const MERGE = requireAnyCap("editData", "mergeWorkers");
router.get("/workers/:id/merge-preview", MERGE, async (req, res) => {
  const dropId = await mergeDropId(req, res); if (dropId == null) return;
  const { mergePreview } = await import("../services/workerMerge");
  const r = await mergePreview(Number(req.params.id), dropId);
  if ("error" in r) return fail(res, 400, r.error);
  ok(res, r);
});
router.post("/workers/:id/merge", MERGE, async (req, res) => {
  const dropId = await mergeDropId(req, res); if (dropId == null) return;
  const { mergeWorkers } = await import("../services/workerMerge");
  try {
    const r = await mergeWorkers(Number(req.params.id), dropId, { adminId: (req as AuthedRequest).admin?.adminId ?? null, manual: true });
    if (!r.ok) return fail(res, 400, r.error);
    ok(res, { ok: true, keepId: Number(req.params.id) });
  } catch (e: any) {
    logger.error({ err: e?.message, keepId: req.params.id, dropId }, "manual worker merge failed");
    fail(res, 500, `Не вдалося обʼєднати: ${e?.message ?? e}`);
  }
});

// Відновлення звільненого — services/workerRehire.ts (спільно з «✅ Відновити»
// офіса в боті). Опційні factoryId/positionId — «Відновити його» з модалки дубля
// одразу ставить нову фабрику/посаду; кожна зміна — у журнал worker_changes.
router.post("/workers/:id/restore", LIFECYCLE, async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body ?? {};
  const optId = (v: unknown): number | null | undefined => v === undefined ? undefined : (Number.isInteger(v) ? Number(v) : null);
  const { restoreWorker } = await import("../services/workerRehire");
  // force = свідоме повернення людини з чорного списку; лише той, хто може видаляти працівників
  const force = b.force === true && hasCap((req as AuthedRequest).admin?.role, (req as AuthedRequest).admin?.caps, "deleteWorkers");
  // mistaken — «звільнили помилково»: не новий найм (перший день і powiadomienie чинні), наслідки звільнення — назад
  const r = await restoreWorker({ workerId: id, factoryId: optId(b.factoryId), positionId: optId(b.positionId), adminId: (req as AuthedRequest).admin?.adminId ?? null, force, mistaken: b.mistaken === true });
  if (!r.ok) return fail(res, 400, r.error);
  if (r.clearedRehire) await notifyRestoredInBot(r.worker);
  ok(res, { ...stripWorkerEcho(r.worker, req), undo: r.undo ?? null, undoFailed: !!r.undoFailed });
});

// Людина чекала відповіді на заявку з бота (клавіатуру тоді прибрали) — кажемо, що відновлено,
// і просимо /start, який віддасть меню (02.10.2026). Best-effort, без бота відповідь та сама.
async function notifyRestoredInBot(w: typeof workersTable.$inferSelect) {
  if (!w.telegramId) return;
  try {
    const [{ bot }, { t, asLang }, { Markup }] = await Promise.all([import("../bot/instance"), import("../bot/i18n"), import("telegraf")]);
    const [fac] = w.factoryId != null ? await db.select({ name: factoriesTable.name }).from(factoriesTable).where(eq(factoriesTable.id, w.factoryId)) : [undefined];
    await bot.telegram.sendMessage(w.telegramId, t(asLang(w.language), "rehire.restoredWeb", { factory: (fac?.name ?? "—").replace(/[*_`\[]/g, "") }), { parse_mode: "Markdown", ...Markup.removeKeyboard() });
  } catch (e) { logger.warn({ err: String(e), workerId: w.id }, "restore notify failed"); }
}

// ─── Чорний список (рішення власника 21.09.2026): «не наймати» з причиною ────────────────
// Прапорець не звільняє і нічого не ховає; звільнений з прапорцем показується лише у вкладці
// «Чорний список», повернення — лише force з підтвердженням, кандидат-тезка — 409 на створенні.
// Внести і зняти — cap `blacklist` (02.10.2026: графікова теж; міграція 2026-10-02-blacklist-cap)
// або deleteWorkers (рішення власника: хто вносить, той і прибирає).
router.post("/workers/:id/do-not-hire", requireAnyCap("blacklist", "deleteWorkers"), async (req, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason ?? "").trim() || null;
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, id));
  if (!w) return fail(res, 404, "Не знайдено");
  const adminId = (req as AuthedRequest).admin?.adminId ?? null;
  const [row] = await db.update(workersTable).set({ doNotHire: true, doNotHireReason: reason, doNotHireAt: new Date(), doNotHireBy: adminId }).where(eq(workersTable.id, id)).returning();
  await db.insert(workerChangesTable).values({ workerId: id, field: "doNotHire", oldValue: w.doNotHire ? "1" : "0", newValue: reason ? `1: ${reason}` : "1", effectiveDate: new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }), adminId });
  ok(res, stripWorkerEcho(row, req));
});
router.delete("/workers/:id/do-not-hire", requireAnyCap("blacklist", "deleteWorkers"), async (req, res) => {
  const id = Number(req.params.id);
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, id));
  if (!w) return fail(res, 404, "Не знайдено");
  const adminId = (req as AuthedRequest).admin?.adminId ?? null;
  const [row] = await db.update(workersTable).set({ doNotHire: false, doNotHireReason: null, doNotHireAt: null, doNotHireBy: null }).where(eq(workersTable.id, id)).returning();
  if (w.doNotHire) await db.insert(workerChangesTable).values({ workerId: id, field: "doNotHire", oldValue: "1", newValue: "0", effectiveDate: new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }), adminId });
  ok(res, stripWorkerEcho(row, req));
});

// ─── Залічки за бадання: список записів у профілі (додати/позначити/видалити) ─
router.post("/workers/:id/badania", ADV, async (req, res) => {
  const workerId = Number(req.params.id);
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount <= 0) return fail(res, 400, "Сума залічки > 0");
  const [w] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return fail(res, 404, "Працівника не знайдено");
  const enteredAt = typeof req.body?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date) ? req.body.date : warsawToday();
  // частинами (13.10.2026): body.parts (1 = зразу) + body.firstMonth → N рядків зі
  // своїм due_month; перенесення у сводну бере лише частини, чий місяць настав
  const plan = parseInstallments(req.body);
  if (typeof plan === "string") return fail(res, 400, plan);
  const note = strOrNull(req.body?.note);
  const created = await db.transaction(async (tx) => { // частини + part_group атомарно
    const rows = await tx.insert(workerBadaniaTable).values(installmentRows(amount, plan).map(p => ({
      workerId, amount: p.amount, enteredAt, note, dueMonth: p.dueMonth, partNo: p.partNo, partsTotal: p.partsTotal,
    }))).returning();
    if (rows.length > 1) {
      await tx.update(workerBadaniaTable).set({ partGroup: rows[0]!.id })
        .where(inArray(workerBadaniaTable.id, rows.map(c => c.id)));
      for (const c of rows) c.partGroup = rows[0]!.id; // ехо після апдейту
    }
    return rows;
  });
  ok(res, created.length === 1 ? created[0] : { ...created[0], parts: created });
});

router.patch("/worker-badania/:id", ADV, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return fail(res, 400, "bad id");
  const [cur] = await db.select().from(workerBadaniaTable).where(eq(workerBadaniaTable.id, id));
  if (!cur) return fail(res, 404, "Не знайдено");
  const patch: Record<string, unknown> = {};
  if (req.body?.amount !== undefined) {
    const amount = Number(req.body.amount);
    if (!Number.isFinite(amount) || amount <= 0) return fail(res, 400, "Сума залічки > 0");
    patch.amount = Math.round(amount * 100) / 100;
  }
  if (req.body?.deducted !== undefined) {
    const d = !!req.body.deducted;
    // знято ПЕРЕНЕСЕННЯМ у сводну (deducted_month) — простим кліком не відміняється,
    // інакше сума залишиться в Zaliczka BD; шлях відміни — «Бадання → Зняті → ↩»
    if (!d && cur.deducted && cur.deductedMonth != null) {
      return fail(res, 400, "Знято перенесенням у сводну — відміняй з вкладки «Бадання → Зняті» (сума віднімається зі сводної)");
    }
    patch.deducted = d;
    patch.deductedAt = d ? warsawToday() : null; // дата «знято» живе разом зі статусом
  }
  if (req.body?.note !== undefined) patch.note = strOrNull(req.body.note);
  if (req.body?.dueMonth !== undefined) { // місяць частини (NULL = зразу)
    if (req.body.dueMonth != null && req.body.dueMonth !== "" && !isYm(req.body.dueMonth)) return fail(res, 400, "dueMonth=YYYY-MM");
    patch.dueMonth = isYm(req.body.dueMonth) ? req.body.dueMonth : null;
  }
  if (!Object.keys(patch).length) return fail(res, 400, "нема що оновлювати");
  const [u] = await db.update(workerBadaniaTable).set(patch).where(eq(workerBadaniaTable.id, id)).returning();
  ok(res, u);
});

router.delete("/worker-badania/:id", ADV, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return fail(res, 400, "bad id");
  await db.delete(workerBadaniaTable).where(eq(workerBadaniaTable.id, id));
  ok(res, { ok: true });
});

// Всі незняті залічки за бадання (вкладка «Бадання» на /advances): список для
// вибіркового перенесення у сводну (POST /svodni/apply-badania-deductions)
router.get("/badania/pending", ADV, async (req, res) => {
  const scope = (req as AuthedRequest).admin?.scope; // скоуп-адмін — лише люди своїх фабрик
  const rows = await db.select({ b: workerBadaniaTable, workerName: workersTable.fullName, nationality: workersTable.nationality })
    .from(workerBadaniaTable)
    .innerJoin(workersTable, eq(workerBadaniaTable.workerId, workersTable.id))
    .where(and(eq(workerBadaniaTable.deducted, false), scope ? workerInScopeSql(scope, workerBadaniaTable.workerId) : undefined))
    .orderBy(workersTable.fullName, desc(workerBadaniaTable.enteredAt), workerBadaniaTable.partNo);
  ok(res, {
    rows: rows.map(({ b, workerName, nationality }) => ({
      id: b.id, workerId: b.workerId, workerName, nationality,
      amount: b.amount, enteredAt: b.enteredAt, note: b.note,
      dueMonth: b.dueMonth, partNo: b.partNo, partsTotal: b.partsTotal, // частинами: місяць частини
    })),
    total: Math.round(rows.reduce((s, { b }) => s + b.amount, 0) * 100) / 100,
  });
});

// Зняті залічки за бадання — історія перенесень (з місяцем сводної) і ручних
// позначок; відміна перенесеного — POST /svodni/undo-badania-deduction
router.get("/badania/deducted", ADV, async (req, res) => {
  const scope = (req as AuthedRequest).admin?.scope;
  const rows = await db.select({ b: workerBadaniaTable, workerName: workersTable.fullName, nationality: workersTable.nationality })
    .from(workerBadaniaTable)
    .innerJoin(workersTable, eq(workerBadaniaTable.workerId, workersTable.id))
    .where(and(eq(workerBadaniaTable.deducted, true), scope ? workerInScopeSql(scope, workerBadaniaTable.workerId) : undefined))
    .orderBy(desc(workerBadaniaTable.deductedAt), desc(workerBadaniaTable.id))
    .limit(300);
  ok(res, {
    rows: rows.map(({ b, workerName, nationality }) => ({
      id: b.id, workerId: b.workerId, workerName, nationality,
      amount: b.amount, enteredAt: b.enteredAt, deductedAt: b.deductedAt, deductedMonth: b.deductedMonth, note: b.note,
      dueMonth: b.dueMonth, partNo: b.partNo, partsTotal: b.partsTotal,
    })),
    total: Math.round(rows.reduce((s, { b }) => s + b.amount, 0) * 100) / 100,
  });
});

// Історія змін профілю (журнал worker_changes) — таймлайн у профілі
router.get("/workers/:id/changes", WORKERS_RO, async (req, res) => {
  const id = Number(req.params.id);
  const rows = await db.select({ c: workerChangesTable, adminName: adminsTable.name, factoryName: factoriesTable.name })
    .from(workerChangesTable)
    .leftJoin(adminsTable, eq(workerChangesTable.adminId, adminsTable.id))
    .leftJoin(factoriesTable, eq(workerChangesTable.factoryId, factoriesTable.id))
    .where(eq(workerChangesTable.workerId, id))
    .orderBy(desc(workerChangesTable.createdAt));
  // фінансові поля історії — лише з viewFinance; побажання по виплаті —
  // закритий шар (svodniSensitive), як і в GET /workers/:id
  const fin = canFinance(req);
  const sens = hasCap((req as AuthedRequest).admin!.role, (req as AuthedRequest).admin!.caps, "svodniSensitive");
  // історія анкети (q.*: паспорт, IBAN, адреси) — лише тим, хто бачить саму анкету
  const docs = hasCap((req as AuthedRequest).admin!.role, (req as AuthedRequest).admin!.caps, "workerDocs");
  ok(res, rows
    .filter(({ c }) => (docs || !c.field.startsWith("q."))
      && (fin || !["hourlyRate", "hourlyRateNetto"].includes(c.field))
      // дзеркало SENSITIVE_TRACKED (svodni.ts): бонусні галочки і дата працевлаштування — теж закритий шар
      && (sens || !["payoutPrefKind", "payoutPrefValue", "agramStazBonus", "agramCashBonus", "employmentStartDate"].includes(c.field)))
    .map(({ c, adminName, factoryName }) => ({
      id: c.id, field: c.field, oldValue: c.oldValue, newValue: c.newValue,
      effectiveDate: c.effectiveDate, appliedRows: c.appliedRows, skippedLocked: c.skippedLocked,
      adminName, createdAt: c.createdAt,
      factoryId: c.factoryId, factoryName, // зміна по фабриці (години в повідомленні)
    })));
});

// Hard delete — owner only. Firing keeps the record (status="fired"); this wipes it
// together with all owned history (schedule, availability, absences, disputes, docs).
// References owned by OTHER entities are nulled, not deleted (e.g. a request where this
// worker stood in as a substitute, or a candidate they referred / were converted from).
router.delete("/workers/:id", requireCap("deleteWorkers"), async (req, res) => {
  const id = Number(req.params.id);
  const [worker] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, id));
  if (!worker) return fail(res, 404, "Працівника не знайдено");
  // Files live outside the DB — collect paths before the rows go away, unlink after commit.
  const docs = await db.select({ filePath: workerDocumentsTable.filePath }).from(workerDocumentsTable).where(eq(workerDocumentsTable.workerId, id));
  await db.transaction(async (tx) => {
    // Owned history → delete.
    await tx.delete(scheduleEntriesTable).where(eq(scheduleEntriesTable.workerId, id));
    await tx.delete(availabilityTable).where(eq(availabilityTable.workerId, id));
    await tx.delete(absenceRequestsTable).where(eq(absenceRequestsTable.workerId, id));
    await tx.delete(hoursDisputesTable).where(eq(hoursDisputesTable.workerId, id));
    await tx.delete(workerDocumentsTable).where(eq(workerDocumentsTable.workerId, id));
    await tx.delete(advanceRequestsTable).where(eq(advanceRequestsTable.workerId, id));
    await tx.delete(monthlyReportsTable).where(eq(monthlyReportsTable.workerId, id));
    await tx.delete(factoryHoursTable).where(eq(factoryHoursTable.workerId, id));
    await tx.delete(workerChangesTable).where(eq(workerChangesTable.workerId, id));
    await tx.delete(hostelDeductionsTable).where(eq(hostelDeductionsTable.workerId, id));
    await tx.delete(penaltiesTable).where(eq(penaltiesTable.workerId, id));
    // Pointers owned by other entities → unlink, keep the other entity.
    await tx.update(absenceRequestsTable).set({ substituteWorkerId: null }).where(eq(absenceRequestsTable.substituteWorkerId, id));
    await tx.update(unplannedWorkersTable).set({ workerId: null }).where(eq(unplannedWorkersTable.workerId, id));
    await tx.update(unplannedWorkersTable).set({ replacesWorkerId: null }).where(eq(unplannedWorkersTable.replacesWorkerId, id));
    await tx.update(candidatesTable).set({ workerId: null }).where(eq(candidatesTable.workerId, id));
    await tx.update(candidatesTable).set({ referrerWorkerId: null }).where(eq(candidatesTable.referrerWorkerId, id));
    // Рядки сводних лишаються (фінансова історія місяця) — відвʼязуємо людину.
    await tx.update(svodniRowsTable).set({ workerId: null, linkStatus: "unmatched" }).where(eq(svodniRowsTable.workerId, id));
    await tx.delete(workersTable).where(eq(workersTable.id, id));
  });
  for (const d of docs) deleteStoredFile(d.filePath);
  ok(res, { ok: true });
});

// Per-worker profile + analytics (for the worker detail page).
const DAY_OFFSET: Record<string, number> = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };

// ── «Доїжджає сам» по фабриці (worker_self_transport) ────────────────────────
// Інтервали [since, until) пари працівник+фабрика; операційне поле графікової
// (editData). Мутації — лише через services/selfTransport.ts.
router.get("/workers/:id/self-transport", WORKERS_RO, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return fail(res, 400, "bad id");
  const [w] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, id));
  if (!w) return fail(res, 404, "not found");
  const facs = await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable);
  const facName = new Map(facs.map(f => [f.id, f.name]));
  const map = await loadSelfTransport([id]);
  const rows = [...intervalsOfWorker(map, id)].flatMap(([factoryId, list]) =>
    list.map(i => ({ id: i.id, factoryId, factoryName: facName.get(factoryId) ?? null, since: i.since, until: i.until })));
  // місяці з уже розрахованими зняттями за довіз — веб попереджає при правці минулого
  ok(res, { rows, deductedMonths: await deductedMonthsOf(id) });
});
// PUT {factoryId, self, since?} — подія «з дати — сам / возить фірма» (типово сьогодні);
// майбутні періоди пари не чіпає (applySelfEvent), нічого не міняє → 400
router.put("/workers/:id/self-transport", RW, async (req, res) => {
  const id = Number(req.params.id);
  const factoryId = Number(req.body?.factoryId);
  const since = typeof req.body?.since === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.since) ? req.body.since : warsawToday();
  if (!Number.isFinite(id) || !Number.isFinite(factoryId)) return fail(res, 400, "factoryId обовʼязковий");
  const [w] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, id));
  if (!w) return fail(res, 404, "not found");
  const selfBefore = selfIntervalOn(await loadSelfTransport([id]), id, factoryId, since);
  const ev = await applySelfEvent(id, factoryId, !!req.body?.self, since);
  if ("error" in ev) return fail(res, 400, ev.error);
  const selfAfter = selfIntervalOn(await loadSelfTransport([id]), id, factoryId, since);
  await journalSelfTransport(id, factoryId, selfLabel(selfBefore), selfLabel(selfAfter), since, (req as AuthedRequest).admin?.adminId ?? null);
  ok(res, { ok: true });
});
// POST {factoryId, since, until?} — додати період у довільному місці (вкл. минуле: «з 20.08 сам,
// з 03.09 знову фірма»); перекриття з наявними періодами пари — 400
router.post("/workers/:id/self-transport", RW, async (req, res) => {
  const id = Number(req.params.id);
  const factoryId = Number(req.body?.factoryId);
  const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (!Number.isFinite(id) || !Number.isFinite(factoryId)) return fail(res, 400, "factoryId обовʼязковий");
  if (!isDate(req.body?.since)) return fail(res, 400, "since — YYYY-MM-DD");
  const rawUntil = req.body?.until;
  const until: string | null = rawUntil == null || rawUntil === "" ? null : String(rawUntil);
  if (until != null && !isDate(until)) return fail(res, 400, "until — YYYY-MM-DD");
  const [w] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, id));
  if (!w) return fail(res, 404, "not found");
  const r = await addSelfInterval(id, factoryId, req.body.since, until);
  if ("error" in r) return fail(res, 400, r.error);
  await journalSelfTransport(id, factoryId, "firma", selfLabel({ since: req.body.since, until }), req.body.since, (req as AuthedRequest).admin?.adminId ?? null);
  ok(res, { ok: true, id: r.id });
});
// PATCH рядка — правка дат вручну (since/until)
router.patch("/workers/:id/self-transport/:rowId", RW, async (req, res) => {
  const id = Number(req.params.id), rowId = Number(req.params.rowId);
  const patch: { since?: string; until?: string | null } = {};
  const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (req.body?.since !== undefined) { if (!isDate(req.body.since)) return fail(res, 400, "since — YYYY-MM-DD"); patch.since = req.body.since; }
  if (req.body?.until !== undefined) {
    if (req.body.until === null || req.body.until === "") patch.until = null;
    else if (!isDate(req.body.until)) return fail(res, 400, "until — YYYY-MM-DD");
    else patch.until = req.body.until;
  }
  const [row] = await db.select().from(workerSelfTransportTable).where(and(eq(workerSelfTransportTable.id, rowId), eq(workerSelfTransportTable.workerId, id)));
  if (!row) return fail(res, 404, "not found");
  const since = patch.since ?? String(row.since), until = patch.until !== undefined ? patch.until : (row.until ? String(row.until) : null);
  if (until != null && until <= since) return fail(res, 400, "«до» має бути пізніше за «з»");
  // перекриття з іншими інтервалами тієї ж пари — заборонено (інакше «вимкнути» закриє лише один)
  const siblings = await db.select().from(workerSelfTransportTable)
    .where(and(eq(workerSelfTransportTable.workerId, id), eq(workerSelfTransportTable.factoryId, row.factoryId)));
  const overlaps = siblings.some(s => s.id !== rowId && String(s.since) < (until ?? "9999-12-31") && (s.until == null || String(s.until) > since));
  if (overlaps) return fail(res, 400, "Період перекривається з іншим записом цієї фабрики");
  await db.update(workerSelfTransportTable).set(patch).where(eq(workerSelfTransportTable.id, rowId));
  await journalSelfTransport(id, row.factoryId, selfLabel({ since: String(row.since), until: row.until ? String(row.until) : null }), selfLabel({ since, until }),
    since < String(row.since) ? since : String(row.since), (req as AuthedRequest).admin?.adminId ?? null);
  ok(res, { ok: true });
});
router.delete("/workers/:id/self-transport/:rowId", RW, async (req, res) => {
  const id = Number(req.params.id), rowId = Number(req.params.rowId);
  const [row] = await db.select().from(workerSelfTransportTable).where(and(eq(workerSelfTransportTable.id, rowId), eq(workerSelfTransportTable.workerId, id)));
  if (!row) return fail(res, 404, "not found");
  // ?part=end — прибрати лише подію «з нами» (кінець періоду): період знову відкритий
  if (req.query.part === "end") {
    const r = await reopenSelfInterval(id, rowId);
    if (!r) return fail(res, 404, "not found");
    await journalSelfTransport(id, row.factoryId, selfLabel({ since: r.since, until: r.oldUntil }), selfLabel({ since: r.since, until: r.until }), r.oldUntil ?? r.since, (req as AuthedRequest).admin?.adminId ?? null);
    return ok(res, { ok: true });
  }
  await db.delete(workerSelfTransportTable).where(eq(workerSelfTransportTable.id, rowId));
  await journalSelfTransport(id, row.factoryId, selfLabel({ since: String(row.since), until: row.until ? String(row.until) : null }), "firma", String(row.since), (req as AuthedRequest).admin?.adminId ?? null);
  ok(res, { ok: true });
});

// Години в повідомленні ПО ФАБРИЦІ (15.10.2026) напряму, без превʼю сводної — для ролі без svodni
// (з нею веб іде через /svodni/profile-apply з notifyHoursFactoryId). hours null = прибрати значення
// фабрики (назад до спільного). Вписане тут — ручне: повідомлення його не перезапише.
router.put("/workers/:id/notify-hours", RW, async (req, res) => {
  const workerId = Number(req.params.id);
  const factoryId = Number(req.body?.factoryId);
  const raw = req.body?.hours;
  const hours = raw == null || raw === "" ? null : Number(raw);
  if (!Number.isInteger(factoryId) || factoryId <= 0) return fail(res, 400, "factoryId обовʼязковий");
  if (hours != null && (!Number.isFinite(hours) || hours < 0)) return fail(res, 400, "Години в повідомленні — число");
  const adminId = (req as AuthedRequest).admin?.adminId ?? null;
  const before = (await loadNotifyHours([workerId])).get(workerId)?.get(factoryId)?.hours ?? null;
  await setFactoryNotifyHours(workerId, factoryId, hours, { source: "manual", adminId });
  if (String(before ?? "") !== String(hours ?? "")) {
    await db.insert(workerChangesTable).values({
      workerId, field: "notifyHours", factoryId,
      oldValue: before == null ? null : String(before), newValue: hours == null ? null : String(hours),
      effectiveDate: warsawToday(), adminId,
    });
  }
  ok(res, { ok: true });
});

// Посада людини на фабриці (#12 03.11.2026) без пропагації в сводну (для тих, хто без cap svodni; з нею веб
// іде через /svodni/profile-apply {positionByFactory}). positionId null = як у профілі (рядок пари геть).
router.put("/workers/:id/factory-position", PROFILE_RW, async (req, res) => {
  const workerId = Number(req.params.id);
  const factoryId = Number(req.body?.factoryId);
  const raw = req.body?.positionId;
  const positionId = raw == null || raw === "" ? null : Number(raw);
  if (!Number.isInteger(factoryId) || factoryId <= 0) return fail(res, 400, "factoryId обовʼязковий");
  if (positionId != null && (!Number.isInteger(positionId) || positionId <= 0)) return fail(res, 400, "Невідома посада");
  if (positionId != null && !(await db.select({ id: positionsTable.id }).from(positionsTable).where(eq(positionsTable.id, positionId))).length) return fail(res, 404, "Посаду не знайдено");
  const adminId = (req as AuthedRequest).admin?.adminId ?? null;
  const { changeFactoryPosition } = await import("../services/workerPositions");
  await changeFactoryPosition(workerId, factoryId, positionId, adminId); // журнал + KZiS/Stanowisko powiadomienia
  ok(res, { ok: true });
});

router.get("/workers/:id", WORKERS_RO, async (req, res) => {
  const id = Number(req.params.id);
  const w = (await db.select().from(workersTable).where(eq(workersTable.id, id)))[0];
  if (!w) return fail(res, 404, "Не знайдено");
  const isOwner = canFinance(req);
  const factories = await db.select().from(factoriesTable);
  const facMap = new Map(factories.map(f => [f.id, f]));
  const companies = await db.select().from(companiesTable);
  const coName = w.companyId ? (companies.find(c => c.id === w.companyId)?.name ?? null) : null;
  const pos = w.positionId ? (await db.select().from(positionsTable).where(eq(positionsTable.id, w.positionId)))[0] : null;
  // effective gross rate = per-(factory,position) override if set, else worker's own rate
  const mainPos = await (await import("../services/workerPositions")).positionForFactory(w.id, w.positionId, w.factoryId); // посада на основній фабриці (#12)
  const fpRate = (w.factoryId != null && mainPos != null)
    ? (await db.select({ rate: factoryPositionsTable.rate }).from(factoryPositionsTable)
        .where(and(eq(factoryPositionsTable.factoryId, w.factoryId), eq(factoryPositionsTable.positionId, mainPos))))[0]?.rate ?? null
    : null;

  const rows = await db
    .select({
      id: scheduleEntriesTable.id,
      day: scheduleEntriesTable.dayOfWeek, shift: scheduleEntriesTable.shift, status: scheduleEntriesTable.status,
      hoursOverride: scheduleEntriesTable.hoursOverride, weekStart: scheduleWeeksTable.weekStart,
      factoryId: scheduleEntriesTable.factoryId, factoryName: factoriesTable.name,
    })
    .from(scheduleEntriesTable)
    .leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .leftJoin(factoriesTable, eq(scheduleEntriesTable.factoryId, factoriesTable.id))
    .where(eq(scheduleEntriesTable.workerId, id));

  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const dateOf = (weekStart: string | null, day: string) => {
    if (!weekStart) return null;
    const d = new Date(weekStart + "T00:00:00"); d.setDate(d.getDate() + (DAY_OFFSET[day] ?? 0));
    return d;
  };
  // Дата — рядком за локальним календарем: toISOString() від локальної півночі зрізав день
  // (сервер у Europe/Berlin → понеділок 28.09 показувався як 27.09).
  const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const hoursOf = (r: typeof rows[number]) => r.hoursOverride ?? factoryShiftHours(r.factoryId ? facMap.get(r.factoryId) : undefined, r.shift as any);

  let allShifts = 0, allHours = 0, allAbsent = 0, monShifts = 0, monHours = 0, monAbsent = 0;
  const enriched = rows.map(r => {
    const dt = dateOf(r.weekStart, r.day);
    const ym = dt ? `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}` : "";
    if (r.status === "present") { allShifts++; allHours += hoursOf(r); if (ym === thisMonth) { monShifts++; monHours += hoursOf(r); } }
    if (r.status === "absent") { allAbsent++; if (ym === thisMonth) monAbsent++; }
    // id/hoursOverride/computedHours — щоб «Останні зміни» у профілі можна було правити на місці
    // (години, фабрика, статус через PATCH /worker-days/entry/:id — запит графікової 09.10.2026)
    const computed = Math.round(factoryShiftHours(r.factoryId ? facMap.get(r.factoryId) : undefined, r.shift as any) * 100) / 100;
    return { id: r.id, date: dt ? ymdLocal(dt) : null, ts: dt ? dt.getTime() : 0, factoryId: r.factoryId ?? null, factoryName: r.factoryName, shift: r.shift, status: r.status, hoursOverride: r.hoursOverride ?? null, computedHours: computed, hours: r.status === "present" ? Math.round(hoursOf(r) * 100) / 100 : 0 };
  });
  const recent = enriched.filter(e => e.date).sort((a, b) => b.ts - a.ts).slice(0, 15).map(({ ts, ...e }) => e);
  const rel = allShifts + allAbsent > 0 ? Math.round((allShifts / (allShifts + allAbsent)) * 100) : null;
  const referralCount = (await db.select({ id: candidatesTable.id }).from(candidatesTable).where(eq(candidatesTable.referrerWorkerId, id))).length;
  const round = (n: number) => Math.round(n * 100) / 100;

  // Employment history per factory: worked shifts/hours/absences and the first–last
  // entry dates there (a mid-month transfer or re-hire keeps the old factory visible).
  const byFactory = new Map<number, { factoryId: number | null; factoryName: string | null; shifts: number; hours: number; absent: number; firstDate: string; lastDate: string }>();
  for (const e of enriched) {
    if (!e.date) continue;
    const key = e.factoryId ?? 0;
    if (!byFactory.has(key)) byFactory.set(key, { factoryId: e.factoryId, factoryName: e.factoryName, shifts: 0, hours: 0, absent: 0, firstDate: e.date, lastDate: e.date });
    const f = byFactory.get(key)!;
    if (e.status === "present") { f.shifts++; f.hours += e.hours; }
    if (e.status === "absent") f.absent++;
    if (e.date < f.firstDate) f.firstDate = e.date;
    if (e.date > f.lastDate) f.lastDate = e.date;
  }
  const factoryHistory = [...byFactory.values()]
    .map(f => ({ ...f, hours: round(f.hours) }))
    .sort((a, b) => b.lastDate.localeCompare(a.lastDate));

  // ключі фабрик (особисті номери в системах фабрик, worker_factory_codes) —
  // показ у профілі; ведуться в Обліку годин (модалка «🔑 Ключі»)
  const facCodes = await db.select({ factoryId: workerFactoryCodesTable.factoryId, code: workerFactoryCodesTable.code })
    .from(workerFactoryCodesTable).where(eq(workerFactoryCodesTable.workerId, id));
  const selfMap = await loadSelfTransport([id]);
  const selfToday = w.factoryId != null ? selfIntervalOn(selfMap, id, w.factoryId, warsawToday()) : undefined;
  // Перший робочий день — лінивий дорахунок при відкритті профілю (нові люди без явки: розіслана
  // минула зміна / години фабрики — services/firstWorkDate.ts), щоб не чекати нічного бекфілу
  if (!w.firstWorkDate && w.isActive) {
    const d = await (await import("../services/firstWorkDate")).ensureFirstWorkDate(id).catch(() => null);
    if (d) (w as any).firstWorkDate = d;
  }
  // Перший день ПО ФАБРИКАХ (02.10.2026, людина на кількох фабриках): той самий хелпер, що
  // й «Календар працівників» — щоб профіль і календар не розходились
  const firstByFactory = await (await import("../services/firstWorkDate")).firstWorkDatesByFactory([id]).catch(() => new Map<string, string>());
  const firstFacIds = [...firstByFactory.keys()].map(k => Number(k.split(":")[1]));
  const firstFacNames = firstFacIds.length ? await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable).where(inArray(factoriesTable.id, firstFacIds)) : [];
  const firstWorkDates = [...firstByFactory.entries()]
    .map(([k, date]) => { const fid = Number(k.split(":")[1]); return { factoryId: fid, factoryName: firstFacNames.find(f => f.id === fid)?.name ?? null, date }; })
    .sort((a, b) => a.date.localeCompare(b.date));
  // Телефон: у workers колонки немає — читаємо з анкети (worker_questionnaires.phone, у профілі
  // не редагується — рішення власника 20.09.2026); фолбек — картка кандидата, з якої людину створили.
  const [qRow] = await db.select({ phone: workerQuestionnairesTable.phone }).from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, id));
  const [candRow] = qRow?.phone ? [] : await db.select({ phone: candidatesTable.phone }).from(candidatesTable).where(eq(candidatesTable.workerId, id)).orderBy(desc(candidatesTable.id)).limit(1);
  const selfRows = [...intervalsOfWorker(selfMap, id)].flatMap(([factoryId, list]) =>
    list.map(i => ({ id: i.id, factoryId, factoryName: facMap.get(factoryId)?.name ?? null, since: i.since, until: i.until })));
  ok(res, {
    id: w.id, fullName: w.fullName, workerCode: w.workerCode, telegramId: w.telegramId,
    telegramUsername: w.telegramId ? w.telegramUsername : null, // @нік з бота — лінк t.me у профілі
    signupLink: await workerSignupInfo(w.signupLinkId), // «хто привів» (персональний лінк рекрутера) — null, якщо реєстрація не за ним
    factoryCodes: facCodes.map(c => ({ factoryId: c.factoryId, factoryName: facMap.get(c.factoryId)?.name ?? null, code: c.code })),
    factoryId: w.factoryId, factoryName: w.factoryId ? (facMap.get(w.factoryId)?.name ?? null) : null,
    companyId: w.companyId, companyName: coName,
    positionId: w.positionId, positionName: pos?.name ?? null, positionColor: pos?.color ?? null,
    // «доїжджає сам» — по фабриці й поденно; selfTransport/Since — зріз по основній
    // фабриці на сьогодні (сумісність модалки), повний список — selfTransportRows
    gender: w.gender, fixedShift: w.fixedShift, selfTransport: !!selfToday,
    // чергування змін: друга зміна, якір і яка зміна діє цього тижня (lib/fixedShift.ts)
    fixedShiftAlt: w.fixedShiftAlt, fixedShiftAnchor: w.fixedShiftAnchor, fixedShiftThisWeek: fixedShiftForWeek(w, mondayOf(warsawToday())),
    selfTransportSince: selfToday?.since ?? null,
    selfTransportRows: selfRows,
    // без цих полів модалки профілю (редагування, анкета) відкривались би з порожніми
    // полями і затирали б їх при збереженні (firstName/lastName — анкета, до 14.10.2026
    // «Зберегти» в анкеті обнуляло ім'я/прізвище в профілі)
    gratyfikantName: w.gratyfikantName, pesel: w.pesel, firstName: w.firstName, middleName: w.middleName, lastName: w.lastName,
    // залічки за бадання — список записів (окрема таблиця, CRUD нижче)
    // частини однієї залічки — поруч і по порядку (1/6, 2/6, …), новіші групи першими
    badania: await db.select().from(workerBadaniaTable)
      .where(eq(workerBadaniaTable.workerId, id))
      .orderBy(desc(workerBadaniaTable.enteredAt), sql`coalesce(${workerBadaniaTable.partGroup}, ${workerBadaniaTable.id}) desc`, asc(workerBadaniaTable.partNo), desc(workerBadaniaTable.id)),
    nationality: w.nationality, nationalityCountry: w.nationalityCountry,
    status: w.status, isActive: w.isActive, createdAt: w.createdAt, firedAt: w.firedAt,
    doNotHire: w.doNotHire, doNotHireReason: w.doNotHireReason, doNotHireAt: w.doNotHireAt,
    language: w.language,
    birthDate: w.birthDate,
    // старі ключі статусів (oswiadczenie/student_do26/…) нормалізуються до
    // канонічних — інакше select у профілі показує порожнє
    legalStatus: normalizeProfileLegal(w.legalStatus) ?? w.legalStatus, notifyHours: w.notifyHours,
    // години в повідомленні ПО ФАБРИЦІ (15.10.2026): основна + чинні додаткові + ті, де вже є значення;
    // без свого рядка фабрика показує спільне workers.notify_hours (source "shared")
    notifyHoursByFactory: await (async () => {
      const own = (await loadNotifyHours([w.id])).get(w.id) ?? new Map();
      const extra = await db.select({ factoryId: workerFactoriesTable.factoryId }).from(workerFactoriesTable)
        .where(and(eq(workerFactoriesTable.workerId, w.id), sql`(${workerFactoriesTable.validTo} is null or ${workerFactoriesTable.validTo} >= current_date)`));
      const ids = [...new Set([w.factoryId, ...extra.map(e => e.factoryId), ...own.keys()].filter((x): x is number => x != null))];
      return ids.map(fid => {
        const e = own.get(fid);
        return {
          factoryId: fid, factoryName: facMap.get(fid)?.name ?? null,
          hours: e ? e.hours : w.notifyHours ?? null,
          source: e ? e.source : w.notifyHours != null ? "shared" : null,
          documentId: e?.documentId ?? null, updatedAt: e?.updatedAt ?? null,
        };
      });
    })(),
    // посада ПО ФАБРИЦІ (#12 03.11.2026): основна + чинні додаткові + ті, де вже задано; own=false — як у профілі
    positionsByFactory: await (async () => {
      const own = (await loadFactoryPositions([w.id])).get(w.id) ?? new Map<number, number>();
      const extra = await db.select({ factoryId: workerFactoriesTable.factoryId }).from(workerFactoriesTable)
        .where(and(eq(workerFactoriesTable.workerId, w.id), sql`(${workerFactoriesTable.validTo} is null or ${workerFactoriesTable.validTo} >= current_date)`));
      const ids = [...new Set([w.factoryId, ...extra.map(e => e.factoryId), ...own.keys()].filter((x): x is number => x != null))];
      return ids.map(fid => ({ factoryId: fid, factoryName: facMap.get(fid)?.name ?? null, positionId: own.get(fid) ?? w.positionId ?? null, own: own.has(fid) }));
    })(),
    employmentStartDate: w.employmentStartDate,
    firstWorkDate: w.firstWorkDate, firstWorkDates, terminationDate: w.terminationDate, terminationFactoryId: w.terminationFactoryId,
    phone: qRow?.phone || candRow?.phone || null, phoneSource: qRow?.phone ? "questionnaire" : candRow?.phone ? "candidate" : null,
    // бонуси — лише для працівників бонусних фабрик (правило konto/готівки
    // фабрики на поточний місяць: стаж → обидві галочки, лише нал → одна)
    // і лише з доступом до кшєнгових даних (галочки впливають на ЗП; редагування
    // гейтиться дзеркально у PATCH)
    ...(hasCap((req as AuthedRequest).admin!.role, (req as AuthedRequest).admin!.caps, "svodniSensitive")
      ? await (async () => {
        const rule = w.factoryId != null
          ? (await PayoutRules.load([w.factoryId])).for(w.factoryId, facMap.get(w.factoryId)?.name ?? null, thisMonth)
          : null;
        // галочка, що ВЖЕ стоїть, видима й на фабриці без бонусного правила
        // (людину перекинули з бонусної) — інакше бонус невидимо тягнеться у
        // сводні/from-hours, а зняти його в профілі нема де (кейс 28.08:
        // люди на ANDROS із застряглими Agram-галочками)
        if (rule?.stazBonus || w.agramStazBonus) return { agramFactory: true, agramStazBonus: w.agramStazBonus, agramCashBonus: w.agramCashBonus };
        if ((rule != null && rule.cashBonus > 0) || w.agramCashBonus) return { cashBonusFactory: true, agramCashBonus: w.agramCashBonus };
        return {};
      })()
      : {}),
    ...(canWorkerNoteReq(req) ? { note: w.note } : {}),
    ...(hasCap((req as AuthedRequest).admin!.role, (req as AuthedRequest).admin!.caps, "svodniSensitive")
      ? { payoutPrefKind: w.payoutPrefKind, payoutPrefValue: w.payoutPrefValue }
      : {}),
    ...(isOwner ? { hourlyRate: w.hourlyRate, hourlyRateNetto: w.hourlyRateNetto, positionRate: fpRate, effectiveRate: fpRate ?? w.hourlyRate, isStudent: w.isStudent, under26: w.under26 } : {}),
    stats: {
      month: thisMonth, monthShifts: monShifts, monthHours: round(monHours), monthAbsent: monAbsent,
      totalShifts: allShifts, totalHours: round(allHours), totalAbsent: allAbsent, reliability: rel, referralCount,
    },
    factoryHistory,
    recent,
  });
});

// Аванси працівника — для блоку на сторінці профілю (той самий гейт, що /advances)
router.get("/workers/:id/advances", WORKERS_RO, async (req, res) => {
  const id = Number(req.params.id);
  const rows = await db
    .select({
      id: advanceRequestsTable.id, amount: advanceRequestsTable.amount,
      status: advanceRequestsTable.status, comment: advanceRequestsTable.comment,
      reqFactoryId: advanceRequestsTable.factoryId,
      payoutMonth: advanceRequestsTable.payoutMonth, payoutGroup: advanceRequestsTable.payoutGroup,
      paidAt: advanceRequestsTable.paidAt, paidMethod: advanceRequestsTable.paidMethod,
      svodniMonth: advanceRequestsTable.svodniMonth, createdAt: advanceRequestsTable.createdAt,
    })
    .from(advanceRequestsTable)
    .where(eq(advanceRequestsTable.workerId, id))
    .orderBy(desc(advanceRequestsTable.id))
    .limit(60);
  const w = (await db.select({ factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, id)))[0];
  const facAll = await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable);
  const facNameById = new Map(facAll.map(f => [f.id, f.name]));
  // скоуп-адмін бачить лише аванси своїх фабрик (людина може працювати і в іншому місті)
  const scope = scopeOf(req);
  const shown = scope ? rows.filter(r => factoryInScope(scope, r.reqFactoryId ?? w?.factoryId ?? null)) : rows;
  const paidTotal = Math.round(shown.filter(r => r.paidAt).reduce((s, r) => s + r.amount, 0) * 100) / 100;
  ok(res, {
    paidTotal,
    rows: shown.map(({ reqFactoryId, ...r }) => {
      const factoryId = reqFactoryId ?? w?.factoryId ?? null;
      return { ...r, factory: factoryId != null ? facNameById.get(factoryId) ?? null : null };
    }),
  });
});

// Довідки/скріншоти до пропусків, прикріплені працівником у боті: мапа entryId → файли
type AbsenceFile = { id: number; fileName: string | null; fileMime: string | null; createdAt: Date };
async function absenceFilesFor(entryIds: number[]): Promise<Map<number, AbsenceFile[]>> {
  const map = new Map<number, AbsenceFile[]>();
  if (!entryIds.length) return map;
  const rows = await db.select({ id: absenceAttachmentsTable.id, entryId: absenceAttachmentsTable.entryId, fileName: absenceAttachmentsTable.fileName, fileMime: absenceAttachmentsTable.fileMime, createdAt: absenceAttachmentsTable.createdAt })
    .from(absenceAttachmentsTable).where(inArray(absenceAttachmentsTable.entryId, entryIds)).orderBy(absenceAttachmentsTable.id);
  for (const r of rows) { const arr = map.get(r.entryId) ?? []; arr.push({ id: r.id, fileName: r.fileName, fileMime: r.fileMime, createdAt: r.createdAt }); map.set(r.entryId, arr); }
  return map;
}

// Пропуски працівника з усіх затверджених тижнів — блок на сторінці профілю
router.get("/workers/:id/absences", WORKERS_RO, async (req, res) => {
  const id = Number(req.params.id);
  const rows = await db
    .select({
      entryId: scheduleEntriesTable.id, factory: factoriesTable.name, factoryId: scheduleEntriesTable.factoryId,
      day: scheduleEntriesTable.dayOfWeek, shift: scheduleEntriesTable.shift,
      reason: scheduleEntriesTable.absenceReason, explainedAt: scheduleEntriesTable.absenceExplainedAt,
      excusedFlag: scheduleEntriesTable.absenceExcused, penaltyOverride: scheduleEntriesTable.absencePenalty,
      deductedMonth: scheduleEntriesTable.absenceDeductedMonth, deductedAmount: scheduleEntriesTable.absenceDeductedAmount,
      officeNote: scheduleEntriesTable.absenceOfficeNote,
      weekStart: scheduleWeeksTable.weekStart,
    })
    .from(scheduleEntriesTable)
    .leftJoin(factoriesTable, eq(scheduleEntriesTable.factoryId, factoriesTable.id))
    .leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(eq(scheduleEntriesTable.workerId, id), eq(scheduleEntriesTable.status, "absent"), eq(scheduleWeeksTable.status, "approved")));
  const absScope = scopeOf(req); // скоуп-адмін — лише пропуски на своїх фабриках
  const absences = rows
    .filter(r => factoryInScope(absScope, r.factoryId))
    .map(r => ({
      entryId: r.entryId, factory: r.factory, date: entryDateStr(String(r.weekStart), r.day), shift: r.shift,
      reason: r.reason, explainedAt: r.explainedAt, excused: !!r.reason, justified: !!r.excusedFlag,
      penalty: absencePenaltyOf({ absenceExcused: r.excusedFlag, absencePenalty: r.penaltyOverride }),
      deductedMonth: r.deductedMonth, deductedAmount: r.deductedAmount, officeNote: r.officeNote,
    }))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 60);
  const files = await absenceFilesFor(absences.map(a => a.entryId));
  for (const a of absences as any[]) a.attachments = files.get(a.entryId) ?? [];
  const counted = absences.filter(a => !a.justified);
  const penaltyTotal = Math.round(absences.reduce((s, a) => s + a.penalty, 0) * 100) / 100;
  ok(res, { total: counted.length, justified: absences.length - counted.length, penaltyTotal, absences });
});

// Місяці сводної працівника (відкритий шар; konto/готівка — лише svodniSensitive)
router.get("/workers/:id/svodni", requireCap("svodni"), async (req, res) => {
  const id = Number(req.params.id);
  const sensitive = hasCap((req as AuthedRequest).admin!.role, (req as AuthedRequest).admin!.caps, "svodniSensitive");
  const rows = await db
    .select({
      id: svodniRowsTable.id, month: svodniRowsTable.periodMonth, city: svodniRowsTable.city,
      firm: svodniRowsTable.firm, factoryLabel: svodniRowsTable.factoryLabel,
      hours: svodniRowsTable.hours, shifts: svodniRowsTable.shifts, rateNetto: svodniRowsTable.rateNetto,
      premia: svodniRowsTable.premia, zaliczka: svodniRowsTable.zaliczka, kara: svodniRowsTable.kara,
      doWyplaty: svodniRowsTable.doWyplaty, factoryId: svodniRowsTable.factoryId,
      gotowka: svodniRowsTable.gotowka, konto: svodniRowsTable.konto,
    })
    .from(svodniRowsTable)
    .where(eq(svodniRowsTable.workerId, id))
    .orderBy(desc(svodniRowsTable.periodMonth), svodniRowsTable.factoryLabel)
    .limit(36);
  const scope = scopeOf(req); // скоуп-адмін — лише рядки своїх фабрик
  // factoryId — для вкладки «Умови» профілю: сводна умови = рядки її фабрики за місяці дії (21.12.2026)
  ok(res, rows.filter(r => factoryInScope(scope, r.factoryId)).map(({ gotowka, konto, ...r }) => sensitive ? { ...r, gotowka, konto } : r));
});

// ─── Work positions (admin-managed roles catalogue) ────────────────────────────
router.get("/positions", async (_req, res) => {
  const rows = await db.select().from(positionsTable).orderBy(positionsTable.sortOrder, positionsTable.id);
  ok(res, rows);
});
router.post("/positions", RW, async (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name) return fail(res, 400, "Вкажіть назву посади");
  const maxOrder = (await db.select().from(positionsTable)).reduce((m, p) => Math.max(m, p.sortOrder), 0);
  const [p] = await db.insert(positionsTable).values({
    name, color: String(req.body?.color ?? "slate"), sortOrder: maxOrder + 1,
  }).returning();
  ok(res, p);
});
router.patch("/positions/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const patch: any = {};
  if (req.body?.name !== undefined) { const n = String(req.body.name).trim(); if (!n) return fail(res, 400, "Назва не може бути порожньою"); patch.name = n; }
  if (req.body?.color !== undefined) patch.color = String(req.body.color);
  if (req.body?.kzisCode !== undefined) { // форма PSZ-PPWPU 3.3 — код з чинної класифікації (lib/kzis.ts)
    const [cur] = await db.select({ k: positionsTable.kzisCode }).from(positionsTable).where(eq(positionsTable.id, id));
    try { patch.kzisCode = parseKzis(req.body.kzisCode, cur?.k); } catch (e: any) { return fail(res, 400, e.message); }
  }
  if (req.body?.isActive !== undefined) patch.isActive = !!req.body.isActive;
  if (req.body?.sortOrder !== undefined) patch.sortOrder = Number(req.body.sortOrder);
  const [p] = await db.update(positionsTable).set(patch).where(eq(positionsTable.id, id)).returning();
  ok(res, p);
});
router.delete("/positions/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const used = (await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.positionId, id))).length
    + (await db.select({ id: workerFactoryPositionsTable.id }).from(workerFactoryPositionsTable).where(eq(workerFactoryPositionsTable.positionId, id))).length; // і посади по фабриках (#12)
  if (used > 0) return fail(res, 400, `Посада використовується у ${used} працівників — спочатку приберіть`);
  // посада на фабриці (ставки/обовʼязки) чи в шаблоні документа — FK без каскаду, delete падав 500 (зголошення #12, 03.11.2026)
  const onFactories = await db.select({ name: factoriesTable.name }).from(factoryPositionsTable)
    .innerJoin(factoriesTable, eq(factoriesTable.id, factoryPositionsTable.factoryId)).where(eq(factoryPositionsTable.positionId, id));
  if (onFactories.length) return fail(res, 400, `Посада налаштована на фабриках: ${[...new Set(onFactories.map(f => f.name))].join(", ")} — спершу приберіть її там (Фабрики → «Розрізняти посади») або вимкніть посаду`);
  const inTemplates = (await db.select({ id: documentTemplatesTable.id }).from(documentTemplatesTable).where(eq(documentTemplatesTable.positionId, id))).length;
  if (inTemplates) return fail(res, 400, `Посада привʼязана до ${inTemplates} шаблон(ів) документів — спершу змініть шаблони або вимкніть посаду`);
  await db.delete(positionsTable).where(eq(positionsTable.id, id));
  ok(res, { ok: true });
});

// ─── Document types (admin-managed required-docs catalogue) ─────────────────────
// читання каталогу — усім, хто веде документи профілю (додавання документа бере звідси типи)
router.get("/document-types", requireAnyCap("editData", "viewWorkers", "workerDocs", "legalization"), async (_req, res) => {
  const rows = await db.select().from(documentTypesTable).orderBy(documentTypesTable.sortOrder, documentTypesTable.id);
  ok(res, rows);
});
router.post("/document-types", RW, async (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name) return fail(res, 400, "Вкажіть назву документа");
  const maxOrder = (await db.select().from(documentTypesTable)).reduce((m, d) => Math.max(m, d.sortOrder), 0);
  const legal = docTypeLegalPatch(req.body);
  if (typeof legal === "string") return fail(res, 400, legal);
  const [d] = await db.insert(documentTypesTable).values({
    name, required: req.body?.required !== false, hasExpiry: !!req.body?.hasExpiry, sortOrder: maxOrder + 1,
    icon: req.body?.icon ? String(req.body.icon) : null, ...legal,
  }).returning();
  ok(res, d);
});
// Поля легалізації типу документа (02.09.2026): категорія, «що дає», роботодавець, строки, національності.
// `code` з API не правиться (стабільний ключ сіду/правил).
const DOC_CATEGORIES = new Set(["identity", "stay", "work", "payroll", "medical", "other"]);
const NAT_GROUPS = new Set(["ua", "eu", "non_eu", ...NATIONALITIES]);
function docTypeLegalPatch(b: any): Record<string, unknown> | string {
  const p: Record<string, unknown> = {};
  if (b?.category !== undefined) { if (!DOC_CATEGORIES.has(String(b.category))) return "Невідома категорія документа"; p.category = String(b.category); }
  for (const f of ["grantsStay", "grantsWork", "requiresEmployerMatch", "isActive", "selfService"] as const) if (b?.[f] !== undefined) p[f] = !!b[f];
  for (const f of ["defaultValidityDays", "renewalLeadDays"] as const) {
    if (b?.[f] === undefined) continue;
    if (b[f] === null || b[f] === "") { p[f] = null; continue; }
    const n = Number(b[f]); if (!Number.isInteger(n) || n < 0) return `${f}: ціле число днів ≥ 0`; p[f] = n;
  }
  // що працівник вписує сам при завантаженні (11.10.2026): підмножина WORKER_FIELD_KEYS; [] / null = лише файл
  // Свідомо спорожнений офісом список зберігаємо як [] (не NULL): сід міграції заповнює лише NULL —
  // інакше повторний прогін повернув би дефолти (ревʼю codex 11.10.2026).
  if (b?.workerFields !== undefined) {
    if (b.workerFields === null) p.workerFields = null;
    else if (!Array.isArray(b.workerFields) || !b.workerFields.every((x: unknown) => (WORKER_FIELD_KEYS as readonly string[]).includes(String(x)))) return `Поля працівника: лише ${WORKER_FIELD_KEYS.join("|")}`;
    else p.workerFields = (WORKER_FIELD_KEYS as readonly string[]).filter(k => b.workerFields.map(String).includes(k)); // канонічний порядок, може бути []
  }
  if (b?.appliesToNationalities !== undefined) {
    if (b.appliesToNationalities === null || (Array.isArray(b.appliesToNationalities) && b.appliesToNationalities.length === 0)) p.appliesToNationalities = null;
    else if (!Array.isArray(b.appliesToNationalities) || !b.appliesToNationalities.every((x: unknown) => NAT_GROUPS.has(String(x)))) return "Національності: список кодів каталогу або груп ua/eu/non_eu";
    else p.appliesToNationalities = b.appliesToNationalities.map(String);
  }
  return p;
}
router.patch("/document-types/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const patch: any = {};
  if (req.body?.name !== undefined) { const n = String(req.body.name).trim(); if (!n) return fail(res, 400, "Назва не може бути порожньою"); patch.name = n; }
  if (req.body?.required !== undefined) patch.required = !!req.body.required;
  if (req.body?.hasExpiry !== undefined) patch.hasExpiry = !!req.body.hasExpiry;
  if (req.body?.sortOrder !== undefined) patch.sortOrder = Number(req.body.sortOrder);
  if (req.body?.icon !== undefined) patch.icon = req.body.icon ? String(req.body.icon) : null;
  const legal = docTypeLegalPatch(req.body);
  if (typeof legal === "string") return fail(res, 400, legal);
  Object.assign(patch, legal);
  const [d] = await db.update(documentTypesTable).set(patch).where(eq(documentTypesTable.id, id)).returning();
  // прапорці «що дає»/строки впливають на світлофори всіх, хто має цей тип → перерахунок (best-effort)
  if (["category", "grantsStay", "grantsWork", "requiresEmployerMatch", "renewalLeadDays", "appliesToNationalities", "hasExpiry"].some(k => k in patch)) {
    import("../services/legalityRecompute").then(m => m.recomputeAllActiveLegality()).catch(err => logger.warn({ err: String(err) }, "recompute after doc-type change failed"));
  }
  ok(res, d);
});
router.delete("/document-types/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const [t] = await db.select({ isSystem: documentTypesTable.isSystem }).from(documentTypesTable).where(eq(documentTypesTable.id, id));
  if (t?.isSystem) return fail(res, 400, "Системний тип (сід легалізації) не видаляється — вимкніть його (isActive)");
  const used = (await db.select({ id: workerDocumentsTable.id }).from(workerDocumentsTable).where(eq(workerDocumentsTable.docTypeId, id))).length;
  if (used > 0) return fail(res, 400, `Документ використовується у ${used} працівників — спочатку приберіть`);
  await db.delete(documentTypesTable).where(eq(documentTypesTable.id, id));
  ok(res, { ok: true });
});

// Довідник KZiS (коди zawodów, lib/kzisData.ts) для пікера «код · назва» у вебі — зголошення #26.
// Статичний (міняється лише з релізом) → браузер кешує на добу.
router.get("/reference/kzis", (_req, res) => {
  res.setHeader("Cache-Control", "private, max-age=86400");
  ok(res, { version: KZIS_VERSION, codes: KZIS_CODES });
});
// Реєстр адрес PRG для поля адреси (#86, services/addressRegistry.ts): місцевості / вулиці / код за номером / urzędy
router.get("/reference/address/:kind", async (req, res) => {
  const { addressLookup } = await import("../services/addressRegistry");
  const r = await addressLookup(String(req.params.kind), req.query as Record<string, unknown>);
  if (r === null) return fail(res, 404, "Не знайдено");
  ok(res, r);
});
// Довідник вузів з RAD-on (#86, services/radon.ts): увесь (~540 рядків) — пошук робить поле вводу в браузері.
// Публічні дані реєстру.
router.get("/reference/schools", async (_req, res) => {
  const { schoolsCompact } = await import("../services/radon");
  res.setHeader("Cache-Control", "private, max-age=3600");
  ok(res, await schoolsCompact());
});

// ─── Per-worker documents ───────────────────────────────────────────────────────
router.get("/workers/:id/documents", WORKERS_RO, async (req, res) => {
  const id = Number(req.params.id);
  const docs = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.workerId, id)).orderBy(desc(workerDocumentsTable.id));
  // ZUS: стан пари «зголошення ↔ виреєстрування» на кожен ZUA/ZZA/ZWUA (services/zusPairs.ts, зголошення #16)
  const [wk] = await db.select({ isActive: workersTable.isActive }).from(workersTable).where(eq(workersTable.id, id));
  const { zusDocLabels } = await import("../services/zusPairs");
  const zus = await zusDocLabels(id, wk?.isActive ?? true);
  ok(res, zus.size ? docs.map(d => (zus.has(d.id) ? { ...d, zus: zus.get(d.id) } : d)) : docs);
});
// Звірка дат умови / powiadomienia / ZUA / ZWUA (services/dateChecks.ts, зголошення #25) — лише попередження
router.get("/workers/:id/date-checks", WORKERS_RO, async (req, res) => {
  const { workerDateWarnings } = await import("../services/dateChecks");
  ok(res, { warnings: await workerDateWarnings(Number(req.params.id)) });
});
router.post("/workers/:id/documents", DOCS_RW, async (req, res) => {
  const workerId = Number(req.params.id);
  const docTypeId = req.body?.docTypeId != null ? Number(req.body.docTypeId) : null;
  let title = String(req.body?.title ?? "").trim();
  if (!title && docTypeId != null) title = (await db.select({ name: documentTypesTable.name }).from(documentTypesTable).where(eq(documentTypesTable.id, docTypeId)))[0]?.name ?? "";
  if (!title) return fail(res, 400, "Вкажіть назву документа");
  const [d] = await db.insert(workerDocumentsTable).values({
    workerId, docTypeId, title,
    status: String(req.body?.status ?? "present"),
    number: req.body?.number?.trim() || null,
    expiresAt: req.body?.expiresAt || null,
    // дата події без строку дії (ZUS ZWUA — дата виреєстрування): не legal-поле, пише будь-хто з RW
    issuedAt: /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.issuedAt ?? "")) ? req.body.issuedAt : null,
    fileUrl: req.body?.fileUrl?.trim() || null,
    note: req.body?.note?.trim() || null,
  }).returning();
  // журнал document_audit + перерахунок світлофорів легальності (services/documentEvents.ts)
  await documentChanged({ id: d!.id, workerId }, "created", { adminId: actingAdminId(req) });
  ok(res, d);
});
router.patch("/worker-documents/:id", DOCS_RW, async (req, res) => {
  const id = Number(req.params.id);
  const patch: any = { updatedAt: new Date() };
  for (const k of ["title", "status", "number", "fileUrl", "note"]) if (req.body?.[k] !== undefined) patch[k] = req.body[k] == null ? null : String(req.body[k]).trim() || null;
  if (patch.title === null) return fail(res, 400, "Назва не може бути порожньою");
  if (req.body?.expiresAt !== undefined) patch.expiresAt = req.body.expiresAt || null;
  if (req.body?.issuedAt !== undefined) {
    if (req.body.issuedAt && !/^\d{4}-\d{2}-\d{2}$/.test(String(req.body.issuedAt))) return fail(res, 400, "issuedAt: формат YYYY-MM-DD");
    patch.issuedAt = req.body.issuedAt || null;
  }
  // зміна типу (напр. «власний» → каталожний): без цього движок легальності не бачив
  // документ як підставу — назва мінялась, doc_type_id лишався NULL (баг 10.09.2026)
  if (req.body?.docTypeId !== undefined) {
    const docTypeId = req.body.docTypeId != null && req.body.docTypeId !== "" ? Number(req.body.docTypeId) : null;
    if (docTypeId != null) {
      if (!Number.isInteger(docTypeId)) return fail(res, 400, "Невірний тип документа");
      const [ty] = await db.select({ id: documentTypesTable.id, name: documentTypesTable.name }).from(documentTypesTable).where(eq(documentTypesTable.id, docTypeId));
      if (!ty) return fail(res, 404, "Тип документа не знайдено");
      if (patch.title === undefined) patch.title = ty.name;
    }
    patch.docTypeId = docTypeId;
  }
  const [before] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, id));
  if (!before) return fail(res, 404, "Документ не знайдено");
  const [d] = await db.update(workerDocumentsTable).set(patch).where(eq(workerDocumentsTable.id, id)).returning();
  if (d) await documentChanged({ id, workerId: before.workerId }, "updated", { adminId: actingAdminId(req) }, documentAuditDiff(before, patch));
  ok(res, d);
});
router.delete("/worker-documents/:id", DOCS_RW, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail(res, 400, "Невірний id документа");
  // На документ можуть посилатись його «поновлення» (replaces_document_id) і скан анкети (ocr_doc_id) — обидва FK
  // без ON DELETE, тож видалення такого документа падало 500 (07.12.2026). Ланцюг поновлень перешиваємо на
  // попередника видаленого, посилання анкети знімаємо (без документа OCR-дані вже нема з чим звіряти).
  // Рядок беремо під замок: поки він тримається, ніхто не допише нове посилання на документ і не змінить файл.
  const doc = await db.transaction(async tx => {
    const [d] = await tx.select({ filePath: workerDocumentsTable.filePath, workerId: workerDocumentsTable.workerId, title: workerDocumentsTable.title, replacesDocumentId: workerDocumentsTable.replacesDocumentId })
      .from(workerDocumentsTable).where(eq(workerDocumentsTable.id, id)).for("update");
    if (!d) return null;
    const prev = d.replacesDocumentId !== id ? d.replacesDocumentId : null;
    // наступник, що сам є попередником видаленого (цикл у даних), лишається без попередника, а не з посиланням на себе
    if (prev != null) await tx.update(workerDocumentsTable).set({ replacesDocumentId: prev }).where(and(eq(workerDocumentsTable.replacesDocumentId, id), ne(workerDocumentsTable.id, prev)));
    await tx.update(workerDocumentsTable).set({ replacesDocumentId: null }).where(eq(workerDocumentsTable.replacesDocumentId, id));
    await tx.update(workerQuestionnairesTable).set({ ocrDocId: null }).where(eq(workerQuestionnairesTable.ocrDocId, id));
    await tx.delete(workerDocumentsTable).where(eq(workerDocumentsTable.id, id));
    return d;
  });
  // повторний запит на вже видалений документ — тихе «ок», без другого запису в журнал
  if (doc) {
    deleteStoredFile(doc.filePath);
    await documentChanged({ id, workerId: doc.workerId }, "deleted", { adminId: actingAdminId(req) }, [{ field: "title", from: doc.title, to: null }]);
  }
  ok(res, { ok: true });
});

// ─── Банківські рахунки працівника ─────────────────────────────────────────────
// IBAN-и, на які людині платять ЗП/аванси: перекази на них класифікуються як
// salary/zaliczki навіть без ключових слів у призначенні (services/counterparties.ts).
router.get("/workers/:id/bank-accounts", async (req, res) => {
  const rows = await db.select().from(workerBankAccountsTable)
    .where(eq(workerBankAccountsTable.workerId, Number(req.params.id)))
    .orderBy(desc(workerBankAccountsTable.id));
  ok(res, rows);
});
// Керувати рахунками може й той, хто веде залічки або бачить ЗП у профілі (зголошення #53/#59/#62, рішення
// власника 04.12.2026): офіс-менеджер без editData діставав 403 на видиме поле «додати рахунок»
const BANK_RW = requireAnyCap("editData", "advances", "workerPay");
router.post("/workers/:id/bank-accounts", BANK_RW, async (req, res) => {
  const workerId = Number(req.params.id);
  const iban = String(req.body?.iban ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (iban.length < 15) return fail(res, 400, "IBAN закороткий");
  try {
    // перший ручний рахунок людини стає основним (показ в авансах, файл виплат)
    const hasPrimary = (await db.select({ id: workerBankAccountsTable.id }).from(workerBankAccountsTable)
      .where(and(eq(workerBankAccountsTable.workerId, workerId), eq(workerBankAccountsTable.isPrimary, true))).limit(1)).length > 0;
    const [row] = await db.insert(workerBankAccountsTable).values({ workerId, iban, source: "manual", isPrimary: !hasPrimary }).returning();
    import("../services/counterparties").then(m => m.resolveBankCounterparties()).catch(() => {});
    ok(res, row);
  } catch { fail(res, 400, "Цей IBAN уже привʼязаний (можливо, до іншого працівника)"); }
});
router.post("/worker-bank-accounts/:id/primary", BANK_RW, async (req, res) => {
  const id = Number(req.params.id);
  const [acc] = await db.select().from(workerBankAccountsTable).where(eq(workerBankAccountsTable.id, id));
  if (!acc) return fail(res, 404, "Не знайдено");
  await db.transaction(async (tx) => {
    await tx.update(workerBankAccountsTable).set({ isPrimary: false })
      .where(and(eq(workerBankAccountsTable.workerId, acc.workerId), eq(workerBankAccountsTable.isPrimary, true)));
    await tx.update(workerBankAccountsTable).set({ isPrimary: true }).where(eq(workerBankAccountsTable.id, id));
  });
  ok(res, { ok: true });
});
router.delete("/worker-bank-accounts/:id", BANK_RW, async (req, res) => {
  await db.delete(workerBankAccountsTable).where(eq(workerBankAccountsTable.id, Number(req.params.id)));
  ok(res, { ok: true });
});

// Upload (or replace) the file attached to an existing document.
// file — один файл (як раніше), files — кілька фото/PDF → один PDF; append=1 — дописати сторінки
// до наявного файлу документа (22.10.2026: паспорт зі штампами, кілька медичних довідок)
router.post("/worker-documents/:id/file", DOCS_RW, uploadDoc.fields([{ name: "file", maxCount: 1 }, { name: "files", maxCount: 30 }]), async (req, res) => {
  const id = Number(req.params.id);
  const got = req.files as Record<string, Express.Multer.File[]> | undefined;
  const files = [...(got?.file ?? []), ...(got?.files ?? [])];
  if (!files.length) return fail(res, 400, "Файл не отримано (недопустимий тип або завеликий)");
  const [doc] = await db.select({ filePath: workerDocumentsTable.filePath, fileName: workerDocumentsTable.fileName, fileMime: workerDocumentsTable.fileMime, attrs: workerDocumentsTable.attrs, workerId: workerDocumentsTable.workerId, title: workerDocumentsTable.title }).from(workerDocumentsTable).where(eq(workerDocumentsTable.id, id));
  if (!doc) return fail(res, 404, "Документ не знайдено");

  const { buildDocFile, readDocFile, archivePreviousFile } = await import("../services/workerDocuments");
  const appendTo = req.body?.append === "1" ? await readDocFile(doc.filePath, doc.fileMime) : null;
  if (req.body?.append === "1" && doc.filePath && !appendTo) return fail(res, 400, "До цього файлу не можна дописати сторінки (лише PDF/JPG/PNG) — завантажте документ заново");
  let built;
  try {
    // Original filename arrives latin1-encoded from multipart — decode to UTF-8.
    built = await buildDocFile(files.map(f => ({ buffer: f.buffer, name: Buffer.from(f.originalname, "latin1").toString("utf8") })), appendTo, doc.title, DOC_MIME_WHITELIST);
  } catch (e: any) { return fail(res, 400, e?.message ?? "Не вдалося обробити файл"); }
  const { buffer, mime: realMime, fileName: originalName } = built;
  const storedName = makeStoredName(originalName);
  const relPath = path.join("worker-documents", storedName);
  await fs.promises.writeFile(path.join(WORKER_DOCS_DIR, storedName), buffer);

  const [d] = await db.update(workerDocumentsTable).set({
    filePath: relPath,
    fileName: originalName,
    fileMime: realMime,
    // попередній файл НЕ видаляється — лишається попередньою версією документа (рішення власника 26.10.2026)
    attrs: archivePreviousFile(actingAdminId(req)),
    updatedAt: new Date(),
  }).where(eq(workerDocumentsTable.id, id)).returning();
  await documentChanged({ id, workerId: doc.workerId }, "file", { adminId: actingAdminId(req) }, [{ field: "fileName", to: originalName }]);
  ok(res, d);
});

// Попередня версія файлу документа (attrs.previousFiles[i]) — ті самі права, що й на чинний файл
router.get("/worker-documents/:id/file/prev/:idx", requireAnyCap("editData", "viewWorkers", "workerDocs", "legalization"), async (req, res) => {
  const id = Number(req.params.id), idx = Number(req.params.idx);
  const [doc] = await db.select({ attrs: workerDocumentsTable.attrs, workerId: workerDocumentsTable.workerId, docTypeId: workerDocumentsTable.docTypeId, title: workerDocumentsTable.title, issuedAt: workerDocumentsTable.issuedAt }).from(workerDocumentsTable).where(eq(workerDocumentsTable.id, id));
  const list = Array.isArray(doc?.attrs?.previousFiles) ? (doc!.attrs!.previousFiles as { filePath: string; fileName: string | null; fileMime: string | null }[]) : [];
  const prev = Number.isInteger(idx) ? list[idx] : undefined;
  if (!prev?.filePath) return fail(res, 404, "Попередньої версії не знайдено");
  const abs = path.resolve(UPLOADS_ROOT, prev.filePath);
  if (!abs.startsWith(UPLOADS_ROOT) || !fs.existsSync(abs)) return fail(res, 404, "Файл не знайдено");
  if (prev.fileMime) res.type(prev.fileMime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  const { label, fullName } = await docNameParts(doc!);
  res.setHeader("Content-Disposition", contentDisposition(req.query.download === "1" ? "attachment" : "inline",
    workerFileDownloadName({ label, fullName, date: dateOnly(doc!.issuedAt), fileName: prev.fileName, mime: prev.fileMime, suffix: `v${idx + 1}`, fallback: `document-${id}-v${idx + 1}` })));
  fs.createReadStream(abs).pipe(res);
});

// Поворот завантаженого файлу (22.10.2026: фото боком/догори дриґом): фото — цілком (спершу
// вирівнюємо за EXIF, як браузер показує, потім degrees), PDF — сторінка page (з 1) або всі
// (pdf-lib setRotation). Новий файл на диску (кеш перегляду), старий — геть, поворот — у журнал документа.
router.post("/worker-documents/:id/rotate", DOCS_RW, async (req, res) => {
  const id = Number(req.params.id);
  const deg = Number(req.body?.degrees);
  if (![90, 180, 270].includes(deg)) return fail(res, 400, "degrees: 90 | 180 | 270");
  const page = req.body?.page == null || req.body.page === "" ? null : Number(req.body.page);
  const [doc] = await db.select({ filePath: workerDocumentsTable.filePath, fileMime: workerDocumentsTable.fileMime, fileName: workerDocumentsTable.fileName, workerId: workerDocumentsTable.workerId })
    .from(workerDocumentsTable).where(eq(workerDocumentsTable.id, id));
  if (!doc?.filePath) return fail(res, 404, "Файл не прикріплено");
  const { readDocFile } = await import("../services/workerDocuments");
  const src = await readDocFile(doc.filePath, doc.fileMime);
  if (!src) return fail(res, 400, "Повернути можна лише фото (JPG/PNG) або PDF");
  let out: Buffer;
  try {
    if (src.mime === "application/pdf") {
      const { PDFDocument, degrees } = await import("pdf-lib");
      const pdf = await PDFDocument.load(new Uint8Array(src.buffer), { ignoreEncryption: true });
      const pages = pdf.getPages();
      if (page != null && (!Number.isInteger(page) || page < 1 || page > pages.length)) return fail(res, 400, `Сторінка має бути від 1 до ${pages.length}`);
      pages.forEach((p, i) => { if (page == null || i === page - 1) p.setRotation(degrees((p.getRotation().angle + deg) % 360)); });
      out = Buffer.from(await pdf.save());
    } else {
      const sharp = (await import("sharp")).default;
      const upright = await sharp(src.buffer).rotate().toBuffer();
      out = await sharp(upright).rotate(deg).toBuffer();
    }
  } catch (e: any) { return fail(res, 400, `Не вдалося повернути: ${e?.message ?? e}`); }
  const ext = path.extname(doc.fileName ?? doc.filePath) || (src.mime === "application/pdf" ? ".pdf" : ".jpg");
  const storedName = makeStoredName(`rotated${ext}`);
  await fs.promises.writeFile(path.join(WORKER_DOCS_DIR, storedName), out);
  const newPath = path.join("worker-documents", storedName);
  // лише якщо файл не замінили, поки крутили (паралельне завантаження/поворот) — інакше затерли б новий
  const [d] = await db.update(workerDocumentsTable).set({ filePath: newPath, updatedAt: new Date() })
    .where(and(eq(workerDocumentsTable.id, id), eq(workerDocumentsTable.filePath, doc.filePath))).returning();
  if (!d) { deleteStoredFile(newPath); return fail(res, 409, "Файл документа щойно змінився — відкрийте його ще раз"); }
  deleteStoredFile(doc.filePath);
  await documentChanged({ id, workerId: doc.workerId }, "file", { adminId: actingAdminId(req) }, [{ field: "rotation", to: page != null ? `стор. ${page}: ${deg}°` : `${deg}°` }]);
  ok(res, d);
});

// Stream an uploaded document file (behind auth — these are personal docs).
router.get("/worker-documents/:id/file", requireAnyCap("editData", "viewWorkers", "workerDocs", "legalization"), async (req, res) => {
  const id = Number(req.params.id);
  const [doc] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, id));
  if (!doc?.filePath) return fail(res, 404, "Файл не прикріплено");
  const abs = path.resolve(UPLOADS_ROOT, doc.filePath);
  if (!abs.startsWith(UPLOADS_ROOT) || !fs.existsSync(abs)) return fail(res, 404, "Файл не знайдено");
  if (doc.fileMime) res.type(doc.fileMime);
  // The stored MIME is now validated by magic bytes on upload; still force nosniff so the
  // browser can't reinterpret the response as an executable type.
  res.setHeader("X-Content-Type-Options", "nosniff");
  // ?download=1 — кнопка «Скачати» в профілі; без нього — перегляд у вкладці/модалці.
  // Імʼя — «Тип_NAZWISKO IMIE_дата» (зголошення #21), не оригінальна назва з телефону.
  const disposition = req.query.download === "1" ? "attachment" : "inline";
  const { label, fullName } = await docNameParts(doc);
  res.setHeader("Content-Disposition", contentDisposition(disposition,
    workerFileDownloadName({ label, fullName, date: dateOnly(doc.issuedAt) ?? dateOnly(doc.validFrom), fileName: doc.fileName, mime: doc.fileMime, fallback: `document-${id}` })));
  fs.createReadStream(abs).pipe(res);
});
// Частини імені файлу документа: тип (для «Inny» — назва, вписана офісом) і працівник
const dateOnly = (v: unknown): string | null => (v == null ? null : typeof v === "string" ? v.slice(0, 10) : v instanceof Date ? v.toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }) : null);
async function docNameParts(doc: { workerId: number; docTypeId: number | null; title: string }): Promise<{ label: string; fullName: string | null }> {
  const [ty] = doc.docTypeId != null ? await db.select({ name: documentTypesTable.name, code: documentTypesTable.code }).from(documentTypesTable).where(eq(documentTypesTable.id, doc.docTypeId)) : [];
  const [w] = await db.select({ fullName: workersTable.fullName }).from(workersTable).where(eq(workersTable.id, doc.workerId));
  return { label: ty && ty.code !== "other" ? ty.name : (doc.title || ty?.name || ""), fullName: w?.fullName ?? null };
}

// Personal invite link for a worker — they tap it and the bot links their Telegram.
// Binds via an unguessable invite_code (?start=emp<code>), regenerated here if missing/burned;
// worker_code stays a public display id only, never the binding secret.
// Голий лінк привʼязки — лише з правом редагування (зголошення #23, рішення власника 05.11.2026): ним
// людина заходила в бот, а анкету ніхто не просив. Ролі без editData запрошують лінком «скан + анкета»
// (POST /workers/:id/docs-invite) — сторінка анкети в кінці сама веде в бот на привʼязку.
router.get("/workers/:id/invite", RW, async (req, res) => {
  const id = Number(req.params.id);
  const w = (await db.select().from(workersTable).where(eq(workersTable.id, id)))[0];
  if (!w) return fail(res, 404, "Не знайдено");
  const invite = await ensureWorkerInviteCode(id);
  ok(res, { code: w.workerCode, link: workerInviteLink(invite) });
});

// Запросити ІСНУЮЧОГО працівника подати паспорт (якщо ще нема на файлі) і/або
// заповнити анкету — anketa-токен (routes/passportScan.ts сам вирішує на
// GET /passport-scan/:token, чи показувати крок сканування). Best-effort
// push у Telegram, як /contracts/:id/send — офіс копіює лінк, якщо не вийшло.
router.post("/workers/:id/docs-invite", requireAnyCap("workerDocs", "editData", "workerLifecycle"), async (req, res) => {
  const id = Number(req.params.id);
  const w = (await db.select().from(workersTable).where(eq(workersTable.id, id)))[0];
  if (!w) return fail(res, 404, "Не знайдено");
  const token = await createAnketaToken(id);
  const link = passportScanLink(token);
  let notified = false;
  if (w.telegramId) {
    const { sendDocsInviteLink } = await import("../bot/notify");
    notified = await sendDocsInviteLink(w.telegramId, w.language ?? "uk", link);
  }
  ok(res, { notified, link });
});

// Лінк для НОВОГО кандидата (веб-панель «Додати» → скан замість ручної
// форми) — той самий office-токен, що бот «🪪 Паспорт → 🆕 Новий кандидат».
router.post("/workers/scan-invite", WD, async (req, res) => {
  const adminId = actingAdminId(req);
  if (!adminId) return fail(res, 401, "Не авторизовано");
  // factoryId (опц.; для адміна зі скоупом обовʼязковий — scopeGate) одразу привʼязує
  // нового працівника до фабрики, щоб офіс-менеджер міста бачив його після скану.
  const factoryId = req.body?.factoryId ? Number(req.body.factoryId) : undefined;
  const token = await createOfficeScanToken(adminId, undefined, factoryId);
  ok(res, { link: passportScanLink(token) });
});

// ─── Manual broadcast + chat cleanup ───────────────────────────────────────────
// Send a custom message to all workers / one factory's workers / selected workers.
router.post("/broadcast", RW, async (req, res) => {
  const { text, target, factoryId, workerIds } = req.body ?? {};
  if (!text?.trim()) return fail(res, 400, "Введіть текст повідомлення");
  // скоуп-адмін: лише по фабриці або вибраним людям зі скоупу (значення звірив гейт), «всім» — ні
  if (scopeOf(req) && target !== "factory" && target !== "selected") return fail(res, 403, "Оберіть фабрику або людей зі свого доступу");
  const workers = await db.select({ id: workersTable.id, tid: workersTable.telegramId, factoryId: workersTable.factoryId })
    .from(workersTable).where(eq(workersTable.isActive, true));
  let targets = workers;
  if (target === "factory") {
    if (!factoryId || !Number.isInteger(Number(factoryId))) return fail(res, 400, "Оберіть фабрику");
    // люди фабрики = основна ∪ чинна додаткова (lib/factoryPeople.ts)
    const mine = new Set((await db.select({ id: workersTable.id }).from(workersTable)
      .where(and(eq(workersTable.isActive, true), worksAtFactorySql(Number(factoryId), warsawToday())))).map(w => w.id));
    targets = workers.filter(w => mine.has(w.id));
  } else if (target === "selected") {
    const ids: number[] = Array.isArray(workerIds) ? workerIds.map(Number) : [];
    if (!ids.length) return fail(res, 400, "Оберіть працівників");
    targets = workers.filter(w => ids.includes(w.id));
  }
  try {
    const { sendBroadcast } = await import("../bot/notify");
    const r = await sendBroadcast(targets.map(w => w.tid), String(text));
    ok(res, r);
  } catch (e) {
    logger.error({ err: e }, "broadcast failed");
    fail(res, 500, "Помилка розсилки");
  }
});

// Delete recent (< 48h) tracked bot/user messages from all workers' private chats.
router.post("/chat/clear", RW, async (_req, res) => {
  try {
    const { clearRecentChats } = await import("../bot/chat");
    const r = await clearRecentChats();
    ok(res, r);
  } catch (e) {
    logger.error({ err: e }, "chat clear failed");
    fail(res, 500, "Помилка очищення");
  }
});

// ─── Recruitment funnels ───────────────────────────────────────────────────────
const slugifyStage = (label: string, i: number) =>
  (label.toLowerCase().replace(/[^a-z0-9а-яіїєґ]+/gi, "").slice(0, 16) || `s${i + 1}`);

// Normalize an incoming stages array: ensure unique, non-empty keys + labels.
function normStages(input: any, existing: FunnelStage[] = []): FunnelStage[] {
  const exByLabel = new Map(existing.map(s => [s.label, s.key]));
  const seen = new Set<string>();
  const out: FunnelStage[] = [];
  for (const [i, raw] of (Array.isArray(input) ? input : []).entries()) {
    const label = String(raw?.label ?? "").trim();
    if (!label) continue;
    let key = String(raw?.key ?? "").trim() || exByLabel.get(label) || slugifyStage(label, i);
    while (seen.has(key)) key += "_";
    seen.add(key);
    out.push({ key, label, color: String(raw?.color ?? "slate") });
  }
  return out;
}

async function getFunnel(id: number) {
  return (await db.select().from(funnelsTable).where(eq(funnelsTable.id, id)))[0];
}

router.get("/funnels", RW, async (_req, res) => {
  const funnels = await db.select().from(funnelsTable).orderBy(funnelsTable.sortOrder, funnelsTable.id);
  const counts = await db.select().from(candidatesTable);
  const countBy = new Map<number, number>();
  for (const c of counts) if (c.funnelId != null) countBy.set(c.funnelId, (countBy.get(c.funnelId) ?? 0) + 1);
  ok(res, funnels.map(f => ({ id: f.id, name: f.name, kind: f.kind, stages: f.stages ?? [], count: countBy.get(f.id) ?? 0 })));
});

router.post("/funnels", RW, async (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name) return fail(res, 400, "Вкажіть назву воронки");
  const stages = normStages(req.body?.stages);
  const finalStages = stages.length ? stages : [
    { key: "new", label: "Нові", color: "blue" },
    { key: "inprogress", label: "В роботі", color: "amber" },
    { key: "done", label: "Готово", color: "emerald" },
  ];
  const maxOrder = (await db.select().from(funnelsTable)).reduce((m, f) => Math.max(m, f.sortOrder), 0);
  const [f] = await db.insert(funnelsTable).values({ name, kind: "custom", stages: finalStages, sortOrder: maxOrder + 1 }).returning();
  ok(res, f);
});

router.patch("/funnels/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const f = await getFunnel(id);
  if (!f) return fail(res, 404, "Воронку не знайдено");
  const patch: any = {};
  if (req.body?.name !== undefined) { const n = String(req.body.name).trim(); if (!n) return fail(res, 400, "Назва не може бути порожньою"); patch.name = n; }
  if (req.body?.stages !== undefined) {
    const next = normStages(req.body.stages, f.stages ?? []);
    if (next.length === 0) return fail(res, 400, "Має бути хоча б один етап");
    // For the built-in referral funnel, keep the original stage KEYS (bonus/convert depend on them)
    if (f.kind === "referral") {
      const origKeys = (f.stages ?? []).map(s => s.key);
      const byKey = new Map(next.map(s => [s.key, s]));
      patch.stages = origKeys.map(k => byKey.get(k) ?? (f.stages ?? []).find(s => s.key === k)!);
    } else {
      patch.stages = next;
    }
  }
  const [updated] = await db.update(funnelsTable).set(patch).where(eq(funnelsTable.id, id)).returning();
  ok(res, updated);
});

router.delete("/funnels/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const f = await getFunnel(id);
  if (!f) return fail(res, 404, "Воронку не знайдено");
  if (f.kind === "referral") return fail(res, 400, "Вбудовану воронку рефералів видалити не можна");
  const used = (await db.select({ id: candidatesTable.id }).from(candidatesTable).where(eq(candidatesTable.funnelId, id))).length;
  if (used > 0) return fail(res, 400, `У воронці ${used} кандидат(ів) — спочатку перенесіть або видаліть їх`);
  await db.delete(funnelsTable).where(eq(funnelsTable.id, id));
  ok(res, { ok: true });
});

// ─── Candidates / recruitment ──────────────────────────────────────────────────
async function referralFunnelId(): Promise<number | null> {
  const f = (await db.select({ id: funnelsTable.id }).from(funnelsTable).where(eq(funnelsTable.kind, "referral")))[0];
  return f?.id ?? null;
}

// CRM activity log helper. adminId = the acting user (from auth), or null for system events.
async function logActivity(candidateId: number, adminId: number | null, kind: string, detail?: string | null) {
  try { await db.insert(candidateActivityTable).values({ candidateId, adminId: adminId ?? null, kind, detail: detail ?? null }); }
  catch (e) { logger.error({ err: e }, "logActivity failed"); }
}
const actingAdminId = (req: any): number | null => (req as AuthedRequest).admin?.adminId ?? null;
// resolve a stage key to its human label within a funnel
async function stageLabelOf(funnelId: number | null, key: string): Promise<string> {
  if (funnelId == null) return key;
  const f = await getFunnel(funnelId);
  return (f?.stages ?? []).find(s => s.key === key)?.label ?? key;
}

const adminNameMap = async () => {
  const admins = await db.select({ id: adminsTable.id, name: adminsTable.name }).from(adminsTable);
  return new Map(admins.map(a => [a.id, a.name]));
};

router.get("/candidates", RW, async (req, res) => {
  const funnelId = req.query.funnelId ? Number(req.query.funnelId) : null;
  const q = String(req.query.q ?? "").trim().toLowerCase();
  const rows = await db.select().from(candidatesTable).orderBy(desc(candidatesTable.id));
  const workers = await db.select({ id: workersTable.id, fullName: workersTable.fullName, isActive: workersTable.isActive, code: workersTable.workerCode }).from(workersTable);
  const factories = await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable);
  const aMap = await adminNameMap();
  const wMap = new Map(workers.map(w => [w.id, w]));
  const fMap = new Map(factories.map(f => [f.id, f.name]));
  let filtered = funnelId != null ? rows.filter(c => c.funnelId === funnelId) : rows;
  const campaignId = req.query.campaignId ? Number(req.query.campaignId) : null;
  if (campaignId != null) filtered = filtered.filter(c => c.campaignId === campaignId);
  if (q) filtered = filtered.filter(c => {
    const refName = c.referrerWorkerId ? (wMap.get(c.referrerWorkerId)?.fullName ?? "") : "";
    const asgName = c.assignedAdminId ? (aMap.get(c.assignedAdminId) ?? "") : "";
    return [c.fullName, c.phone, c.telegramId, c.email, c.notes, refName, asgName].some(v => (v ?? "").toLowerCase().includes(q));
  });
  ok(res, filtered.map(c => ({
    id: c.id, fullName: c.fullName, telegramId: c.telegramId, phone: c.phone, email: c.email, funnelId: c.funnelId,
    stage: c.stage, factoryId: c.factoryId, factoryName: c.factoryId ? (fMap.get(c.factoryId) ?? null) : null,
    referrerWorkerId: c.referrerWorkerId,
    referrerName: c.referrerWorkerId ? (wMap.get(c.referrerWorkerId)?.fullName ?? null) : null,
    assignedAdminId: c.assignedAdminId, assignedName: c.assignedAdminId ? (aMap.get(c.assignedAdminId) ?? null) : null,
    nextActionAt: c.nextActionAt,
    workerId: c.workerId,
    workerActive: c.workerId ? !!wMap.get(c.workerId)?.isActive : false,
    workerCode: c.workerId ? (wMap.get(c.workerId)?.code ?? null) : null,
    bonusAmount: c.bonusAmount, bonusPaid: c.bonusPaid, notes: c.notes, createdAt: c.createdAt,
    source: c.source, campaignId: c.campaignId, language: c.language,
  })));
});

// Lightweight staff list for assignee pickers (owner+scheduler) — names only.
router.get("/staff", RW, async (_req, res) => {
  const admins = await db.select({ id: adminsTable.id, name: adminsTable.name, role: adminsTable.role }).from(adminsTable).where(isNull(adminsTable.deactivatedAt)).orderBy(adminsTable.id);
  ok(res, admins);
});

// Full candidate detail + activity timeline.
router.get("/candidates/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const c = (await db.select().from(candidatesTable).where(eq(candidatesTable.id, id)))[0];
  if (!c) return fail(res, 404, "Не знайдено");
  const aMap = await adminNameMap();
  const wMap = new Map((await db.select({ id: workersTable.id, fullName: workersTable.fullName, isActive: workersTable.isActive, code: workersTable.workerCode }).from(workersTable)).map(w => [w.id, w]));
  const fName = c.factoryId ? (await db.select({ name: factoriesTable.name }).from(factoriesTable).where(eq(factoriesTable.id, c.factoryId)))[0]?.name ?? null : null;
  const acts = await db.select().from(candidateActivityTable).where(eq(candidateActivityTable.candidateId, id)).orderBy(desc(candidateActivityTable.id));
  ok(res, {
    id: c.id, fullName: c.fullName, telegramId: c.telegramId, phone: c.phone, email: c.email, funnelId: c.funnelId,
    stage: c.stage, factoryId: c.factoryId, factoryName: fName,
    referrerWorkerId: c.referrerWorkerId, referrerName: c.referrerWorkerId ? (wMap.get(c.referrerWorkerId)?.fullName ?? null) : null,
    assignedAdminId: c.assignedAdminId, assignedName: c.assignedAdminId ? (aMap.get(c.assignedAdminId) ?? null) : null,
    nextActionAt: c.nextActionAt,
    workerId: c.workerId, workerActive: c.workerId ? !!wMap.get(c.workerId)?.isActive : false, workerCode: c.workerId ? (wMap.get(c.workerId)?.code ?? null) : null,
    bonusAmount: c.bonusAmount, bonusPaid: c.bonusPaid, notes: c.notes, createdAt: c.createdAt,
    activity: acts.map(a => ({ id: a.id, kind: a.kind, detail: a.detail, adminId: a.adminId, adminName: a.adminId ? (aMap.get(a.adminId) ?? null) : null, createdAt: a.createdAt })),
  });
});

// Add a manual activity entry (note / call / message / meeting).
router.post("/candidates/:id/activity", RW, async (req, res) => {
  const id = Number(req.params.id);
  const kind = String(req.body?.kind ?? "note");
  const detail = String(req.body?.detail ?? "").trim();
  if (!["note", "call", "message", "meeting"].includes(kind)) return fail(res, 400, "Невірний тип дії");
  if (!detail && kind === "note") return fail(res, 400, "Порожня нотатка");
  await logActivity(id, actingAdminId(req), kind, detail || null);
  ok(res, { ok: true });
});

// Assign / take a candidate (adminId omitted = take it yourself).
router.post("/candidates/:id/assign", RW, async (req, res) => {
  const id = Number(req.params.id);
  const me = actingAdminId(req);
  const target = req.body?.adminId === null ? null : (req.body?.adminId != null ? Number(req.body.adminId) : me);
  const aMap = await adminNameMap();
  await db.update(candidatesTable).set({ assignedAdminId: target }).where(eq(candidatesTable.id, id));
  await logActivity(id, me, "assigned", target == null ? "Знято призначення" : `Призначено: ${aMap.get(target) ?? target}`);
  ok(res, { ok: true });
});

// Set / clear the next follow-up date.
router.post("/candidates/:id/followup", RW, async (req, res) => {
  const id = Number(req.params.id);
  const when = req.body?.when ? new Date(req.body.when) : null;
  await db.update(candidatesTable).set({ nextActionAt: when }).where(eq(candidatesTable.id, id));
  await logActivity(id, actingAdminId(req), "note", when ? `📅 Заплановано контакт: ${when.toLocaleString("uk-UA")}` : "Прибрано дату контакту");
  ok(res, { ok: true });
});

router.post("/candidates", RW, async (req, res) => {
  const { fullName, phone, factoryId, stage, notes } = req.body ?? {};
  if (!fullName?.trim()) return fail(res, 400, "Вкажіть ім'я");
  // чорний список: тезка або той самий телефон → 409, клієнт перепитує і шле force
  if (req.body?.force !== true) {
    const { findBlacklisted } = await import("../services/blacklist");
    const bl = await findBlacklisted({ fullName, phone });
    if (bl) return res.status(409).json({ error: "blacklisted", worker: bl });
  }
  // Реферер — id або код «ES-XXXXX», який кандидат назвав по телефону/в офісі (кампанія 17.09.2026).
  let referrerWorkerId: number | null = req.body?.referrerWorkerId ? Number(req.body.referrerWorkerId) : null;
  if (!referrerWorkerId && typeof req.body?.referrerCode === "string" && req.body.referrerCode.trim()) {
    const ref = await findWorkerByReferralCode(req.body.referrerCode);
    if (!ref) return fail(res, 400, "Реферальний код не знайдено");
    referrerWorkerId = ref.id;
  }
  const funnelId = req.body?.funnelId != null ? Number(req.body.funnelId) : await referralFunnelId();
  const funnel = funnelId != null ? await getFunnel(funnelId) : undefined;
  const keys = (funnel?.stages ?? []).map(s => s.key);
  const st = keys.includes(String(stage)) ? String(stage) : (keys[0] ?? "new");
  const [c] = await db.insert(candidatesTable).values({
    funnelId: funnelId ?? null,
    fullName: fullName.trim(), phone: phone?.trim() || null, email: req.body?.email?.trim() || null,
    factoryId: factoryId ? Number(factoryId) : null,
    referrerWorkerId,
    assignedAdminId: req.body?.assignedAdminId != null ? Number(req.body.assignedAdminId) : null,
    stage: st, notes: notes?.trim() || null,
    bonusAmount: referrerWorkerId ? (await loadCampaignParams()).bonus1 : null, // базовий бонус з чинних умов кампанії
  }).returning();
  await logActivity(c!.id, actingAdminId(req), "created", `Кандидата створено${referrerWorkerId ? " (реферал)" : ""}`);
  ok(res, c);
});

router.patch("/candidates/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const { fullName, phone, factoryId, stage, notes, referrerWorkerId, funnelId } = req.body ?? {};
  const existing = (await db.select().from(candidatesTable).where(eq(candidatesTable.id, id)))[0];
  if (!existing) return fail(res, 404, "Не знайдено");
  const patch: any = {};
  if (fullName !== undefined) { if (!String(fullName).trim()) return fail(res, 400, "Ім'я не може бути порожнім"); patch.fullName = String(fullName).trim(); }
  if (phone !== undefined) patch.phone = String(phone).trim() || null;
  if (factoryId !== undefined) patch.factoryId = factoryId ? Number(factoryId) : null;
  if (referrerWorkerId !== undefined) patch.referrerWorkerId = referrerWorkerId ? Number(referrerWorkerId) : null;
  if (notes !== undefined) patch.notes = String(notes).trim() || null;
  if (req.body?.email !== undefined) patch.email = String(req.body.email).trim() || null;
  if (req.body?.assignedAdminId !== undefined) patch.assignedAdminId = req.body.assignedAdminId ? Number(req.body.assignedAdminId) : null;
  if (funnelId !== undefined) patch.funnelId = funnelId ? Number(funnelId) : null;
  if (stage !== undefined) {
    const fid = patch.funnelId ?? existing.funnelId;
    const funnel = fid != null ? await getFunnel(fid) : undefined;
    const keys = (funnel?.stages ?? []).map(s => s.key);
    if (keys.length && !keys.includes(String(stage))) return fail(res, 400, "Невірний етап");
    patch.stage = String(stage);
  }
  const [c] = await db.update(candidatesTable).set(patch).where(eq(candidatesTable.id, id)).returning();
  // CRM activity: log meaningful changes
  const who = actingAdminId(req);
  if (patch.stage !== undefined && patch.stage !== existing.stage) {
    const from = await stageLabelOf(existing.funnelId, existing.stage);
    const to = await stageLabelOf(patch.funnelId ?? existing.funnelId, patch.stage);
    await logActivity(id, who, "stage", `${from} → ${to}`);
  }
  if (patch.assignedAdminId !== undefined && patch.assignedAdminId !== existing.assignedAdminId) {
    const aMap = await adminNameMap();
    await logActivity(id, who, "assigned", patch.assignedAdminId == null ? "Знято призначення" : `Призначено: ${aMap.get(patch.assignedAdminId) ?? patch.assignedAdminId}`);
  }
  const editedFields = ["fullName", "phone", "email", "factoryId", "referrerWorkerId", "notes"].filter(f => patch[f] !== undefined && patch[f] !== (existing as any)[f]);
  if (editedFields.length) await logActivity(id, who, "updated", "Оновлено дані картки");
  ok(res, c);
});

// Convert a candidate into an active worker (after the interview/decision).
router.post("/candidates/:id/convert", RW, async (req, res) => {
  const id = Number(req.params.id);
  const c = (await db.select().from(candidatesTable).where(eq(candidatesTable.id, id)))[0];
  if (!c) return fail(res, 404, "Не знайдено");
  const factoryId = req.body?.factoryId != null ? Number(req.body.factoryId) : c.factoryId;
  const workerById = async (wid: number) => (await db.select().from(workersTable).where(eq(workersTable.id, wid)))[0];
  // Картку вже привʼязано до профілю: активний — готово; звільнений — повертаємо його
  // (скан колишньої працівниці з «Це я?» привʼязував картку до старого профілю, а сама
  // заявка на повернення в боті могла загубитись — картка висіла «переведений»).
  const linked = c.workerId ? await workerById(c.workerId) : undefined;
  if (linked?.isActive) return fail(res, 400, "Кандидат вже переведений у працівники");

  // Профіль людини вже є в системі — це не живий онбординг (паспорт/анкета вже мали
  // пройти раніше), повертаємо/привʼязуємо його одразу, без скану: (1) привʼязаний
  // звільнений, (2) Telegram кандидата, (3) офіс підтвердив «це той самий» (restoreWorkerId)
  // після 409 formerWorker — тезка або той самий телефон серед звільнених.
  const restoreWorkerId = Number.isInteger(req.body?.restoreWorkerId) ? Number(req.body.restoreWorkerId) : null;
  const existingWorker = linked
    ?? (c.telegramId ? (await db.select().from(workersTable).where(eq(workersTable.telegramId, c.telegramId)))[0] : undefined)
    ?? (restoreWorkerId != null ? await workerById(restoreWorkerId) : undefined);
  if (restoreWorkerId != null && !existingWorker) return fail(res, 404, "Профіль не знайдено");
  if (!existingWorker && req.body?.newPerson !== true) {
    const { findFormerWorker } = await import("../services/workerRehire");
    const former = await findFormerWorker({ fullName: c.fullName, phone: c.phone });
    if (former) return res.status(409).json({ error: "formerWorker", worker: former });
  }

  if (existingWorker) {
    // чорний список: конвертація кандидата не має обходити force/deleteWorkers з restoreWorker
    const force = req.body?.force === true && hasCap((req as AuthedRequest).admin?.role, (req as AuthedRequest).admin?.caps, "deleteWorkers");
    if (existingWorker.doNotHire && !force)
      return res.status(409).json({ error: "blacklisted", worker: { id: existingWorker.id, fullName: existingWorker.fullName, reason: existingWorker.doNotHireReason } });
    if (!existingWorker.isActive) {
      // повернення — лише через сервіс: журнал `restored` (новий найм: first_work_date, powiadomienie),
      // фабрика/Telegram з журналом, зняття завислої заявки rehire:* у боті
      const { restoreWorker } = await import("../services/workerRehire");
      const r = await restoreWorker({ workerId: existingWorker.id, factoryId: factoryId ?? undefined, telegramId: c.telegramId, adminId: actingAdminId(req), force });
      if (!r.ok) return fail(res, 400, r.error);
      if (r.clearedRehire) await notifyRestoredInBot(r.worker);
      // старий ще не пройдений лінк скану цієї картки більше не потрібен: пройдений пізніше,
      // він бачив би активного тезку і створив би дубль-профіль
      await db.update(passportScanTokensTable).set({ expiresAt: new Date() })
        .where(and(eq(passportScanTokensTable.candidateId, id), isNull(passportScanTokensTable.usedAt)));
    } else {
      await db.update(workersTable).set({ factoryId: factoryId ?? existingWorker.factoryId, ...(existingWorker.doNotHire ? { doNotHire: false, doNotHireReason: null, doNotHireAt: null, doNotHireBy: null } : {}) }).where(eq(workersTable.id, existingWorker.id));
      if (existingWorker.doNotHire) await db.insert(workerChangesTable).values({ workerId: existingWorker.id, field: "doNotHire", oldValue: "1", newValue: "0", effectiveDate: new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }), adminId: actingAdminId(req) });
    }
    const [updated] = await db.update(candidatesTable)
      .set({ workerId: existingWorker.id, stage: "hired", factoryId: factoryId ?? c.factoryId })
      .where(eq(candidatesTable.id, id)).returning();

    try {
      if (c.referrerWorkerId) {
        const ref = (await db.select().from(workersTable).where(eq(workersTable.id, c.referrerWorkerId)))[0];
        if (ref?.telegramId) {
          const { sendCandidateActive } = await import("../bot/notify");
          await sendCandidateActive(ref.telegramId, c.fullName, ref.language);
        }
      }
    } catch (e) { logger.error({ err: e }, "notify referrer (convert) failed"); }

    await logActivity(id, actingAdminId(req), "converted", existingWorker.isActive
      ? "Переведено у працівники (профіль уже існував)"
      : `Повернено звільнений профіль${existingWorker.workerCode ? ` №${existingWorker.workerCode}` : ""}`);
    try { const { markCandidateSmsEvent } = await import("../services/sms/campaigns"); await markCandidateSmsEvent(id, "hired"); } catch { /* best-effort */ }
    return ok(res, { notified: true, link: null, worker: updated, restoredWorkerId: existingWorker.isActive ? null : existingWorker.id, hasTelegram: !!(existingWorker.telegramId || c.telegramId) });
  }

  // Живий новий кандидат — НЕ створюємо працівника напряму: шлемо лінк на
  // скан паспорта+анкету (той самий шлях, що онбординг з веб-панелі/бота).
  // worker/stage прив'язуються лише в POST /passport-scan/:token/confirm
  // (candidateId на токені) — після того, як кандидат сам пройде сканування.
  if (!factoryId) return fail(res, 400, "Потрібна фабрика для переведення");
  const adminId = actingAdminId(req);
  if (!adminId) return fail(res, 401, "Не авторизовано");

  // Ідемпотентність: повторний клік на «Перевести» до того, як кандидат
  // пройшов скан — не плодить другий токен/другого дубль-працівника при
  // завершенні обох, а повертає той самий ще живий лінк.
  const [liveToken] = await db.select().from(passportScanTokensTable)
    .where(and(eq(passportScanTokensTable.candidateId, id), isNull(passportScanTokensTable.usedAt), gte(passportScanTokensTable.expiresAt, new Date())));
  if (liveToken) return ok(res, { notified: false, link: passportScanLink(liveToken.token) });

  let notified = false;
  let link: string;
  if (c.telegramId) {
    const token = await createSelfScanToken({ factoryId, telegramId: c.telegramId, language: "uk", candidateId: id });
    link = passportScanLink(token);
    const { sendDocsInviteLink } = await import("../bot/notify");
    notified = await sendDocsInviteLink(c.telegramId, "uk", link);
  } else {
    const token = await createOfficeScanToken(adminId, id, factoryId); // фабрика з модалки → профіль після скану
    link = passportScanLink(token);
  }

  await logActivity(id, adminId, "note", `📋 Запрошення на скан паспорта+анкету надіслано${notified ? "" : " (лінк для ручної передачі)"}`);
  ok(res, { notified, link });
});

router.post("/candidates/:id/bonus", RW, async (req, res) => {
  const id = Number(req.params.id);
  const c = (await db.select().from(candidatesTable).where(eq(candidatesTable.id, id)))[0];
  if (!c) return fail(res, 404, "Не знайдено");
  const patch: any = {};
  if (req.body?.bonusAmount !== undefined) patch.bonusAmount = parseRate(req.body.bonusAmount);
  if (req.body?.bonusPaid !== undefined) patch.bonusPaid = !!req.body.bonusPaid;
  const [updated] = await db.update(candidatesTable).set(patch).where(eq(candidatesTable.id, id)).returning();
  // Notify the referrer when a bonus is marked paid.
  try {
    if (patch.bonusPaid === true && !c.bonusPaid && c.referrerWorkerId) {
      const ref = (await db.select().from(workersTable).where(eq(workersTable.id, c.referrerWorkerId)))[0];
      if (ref?.telegramId) {
        const { sendBonusPaid } = await import("../bot/notify");
        await sendBonusPaid(ref.telegramId, c.fullName, updated!.bonusAmount ?? null, ref.language);
      }
    }
  } catch (e) { logger.error({ err: e }, "notify referrer (bonus) failed"); }
  if (patch.bonusPaid === true && !c.bonusPaid) await logActivity(id, actingAdminId(req), "bonus", `💰 Бонус виплачено${updated?.bonusAmount != null ? ` — ${updated.bonusAmount} zł` : ""}`);
  ok(res, updated);
});

router.delete("/candidates/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  await db.delete(candidatesTable).where(eq(candidatesTable.id, id));
  ok(res, { ok: true });
});

// ─── Drivers ─────────────────────────────────────────────────────────────────
router.get("/drivers", async (_req, res) => {
  const rows = await db.select().from(driversTable).where(eq(driversTable.isActive, true)).orderBy(driversTable.name);
  ok(res, rows);
});

// Driver roster management is open to "driver actions" (head driver on the web)
// as well as editData — mirrors the bot, where the head driver manages the roster.
const DRIVER_RW = requireAnyCap("editData", "assignDrivers");

router.post("/drivers", DRIVER_RW, async (req, res) => {
  const { name, vehicle, phone, seats } = req.body ?? {};
  if (!name?.trim()) return fail(res, 400, "Вкажіть ім'я");
  // unique crypto-random invite code (unguessable ?start=drv<code> secret)
  let code = "";
  for (let i = 0; i < 50; i++) {
    const c = randomInviteCode();
    if ((await db.select().from(driversTable).where(eq(driversTable.inviteCode, c))).length === 0) { code = c; break; }
  }
  if (!code) code = randomInviteCode(16);
  const [d] = await db.insert(driversTable).values({
    name: name.trim(), vehicle: vehicle?.trim() || null,
    phone: phone?.trim() || null, inviteCode: code,
    seats: Number(seats) > 0 ? Math.floor(Number(seats)) : null,
  }).returning();
  ok(res, d);
});

router.patch("/drivers/:id", DRIVER_RW, async (req, res) => {
  const id = Number(req.params.id);
  const { name, vehicle, phone, isHeadDriver } = req.body ?? {};
  // Promoting/demoting a head driver is a role assignment — head admin only.
  if (isHeadDriver !== undefined && !(req as AuthedRequest).admin?.isMain) {
    return fail(res, 403, "Лише головний адміністратор може призначати головного водія");
  }
  if (isHeadDriver === true) {
    await db.update(driversTable).set({ isHeadDriver: false });
  }
  const patch: any = {};
  if (name !== undefined) patch.name = String(name).trim();
  if (vehicle !== undefined) patch.vehicle = String(vehicle).trim() || null;
  if (phone !== undefined) patch.phone = String(phone).trim() || null;
  if (req.body?.seats !== undefined) patch.seats = Number(req.body.seats) > 0 ? Math.floor(Number(req.body.seats)) : null;
  if (isHeadDriver !== undefined) patch.isHeadDriver = !!isHeadDriver;
  const [d] = await db.update(driversTable).set(patch).where(eq(driversTable.id, id)).returning();
  ok(res, d);
});

router.delete("/drivers/:id", DRIVER_RW, async (req, res) => {
  const id = Number(req.params.id);
  // Soft-delete + unlink Telegram/invite so the person loses bot access immediately
  // and the (unique) Telegram id is freed for a future re-invite. Their upcoming
  // schedule assignments are removed so the name disappears from the grid.
  const { deactivateDriver, removeDriverUpcomingAssignments } = await import("../services/drivers");
  await deactivateDriver(id);
  const removed = await removeDriverUpcomingAssignments(id);
  ok(res, { ok: true, removedAssignments: removed });
});

// ─── Vehicles (fleet) ────────────────────────────────────────────────────────
// Same access as the driver roster: the head driver manages the fleet from the
// web too (mirrors the bot's «🚙 Авто» menu). Delete is a soft-delete so old
// workdays keep their plate in the mileage report.
router.get("/vehicles", async (_req, res) => {
  const rows = await db.select().from(vehiclesTable).where(eq(vehiclesTable.isActive, true)).orderBy(vehiclesTable.plate);
  ok(res, rows);
});

router.post("/vehicles", DRIVER_RW, async (req, res) => {
  const { plate, brandModel, seats } = req.body ?? {};
  if (!plate?.trim()) return fail(res, 400, "Вкажіть номер авто");
  const [v] = await db.insert(vehiclesTable).values({
    plate: String(plate).trim().toUpperCase(),
    brandModel: brandModel?.trim() || null,
    seats: Number(seats) > 0 ? Math.floor(Number(seats)) : null,
  }).returning();
  ok(res, v);
});

router.patch("/vehicles/:id", DRIVER_RW, async (req, res) => {
  const id = Number(req.params.id);
  const { plate, brandModel, seats } = req.body ?? {};
  const patch: any = {};
  if (plate !== undefined) {
    if (!String(plate).trim()) return fail(res, 400, "Вкажіть номер авто");
    patch.plate = String(plate).trim().toUpperCase();
  }
  if (brandModel !== undefined) patch.brandModel = String(brandModel).trim() || null;
  if (seats !== undefined) patch.seats = Number(seats) > 0 ? Math.floor(Number(seats)) : null;
  const [v] = await db.update(vehiclesTable).set(patch).where(eq(vehiclesTable.id, id)).returning();
  if (!v) return fail(res, 404, "Не знайдено");
  ok(res, v);
});

router.delete("/vehicles/:id", DRIVER_RW, async (req, res) => {
  const id = Number(req.params.id);
  await db.update(vehiclesTable).set({ isActive: false }).where(eq(vehiclesTable.id, id));
  ok(res, { ok: true });
});

router.get("/drivers/:id/invite", DRIVER_RW, async (req, res) => {
  const id = Number(req.params.id);
  const d = (await db.select().from(driversTable).where(eq(driversTable.id, id)))[0];
  if (!d) return fail(res, 404, "Не знайдено");
  let code = d.inviteCode;
  if (!code) {
    code = randomInviteCode();
    await db.update(driversTable).set({ inviteCode: code }).where(eq(driversTable.id, id));
  }
  const username = process.env.TELEGRAM_BOT_USERNAME || "";
  ok(res, { code, link: username ? `https://t.me/${username}?start=drv${code}` : `?start=drv${code}` });
});

// ─── Companies (our agencies) ───────────────────────────────────────────────────
router.get("/companies", async (_req, res) => {
  const rows = await db.select().from(companiesTable).orderBy(companiesTable.name);
  const workers = await db.select({ companyId: workersTable.companyId }).from(workersTable).where(eq(workersTable.isActive, true));
  const cnt = new Map<number, number>();
  for (const w of workers) if (w.companyId != null) cnt.set(w.companyId, (cnt.get(w.companyId) ?? 0) + 1);
  ok(res, rows.map(c => ({ ...c, workerCount: cnt.get(c.id) ?? 0 })));
});
router.post("/companies", RW, async (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name) return fail(res, 400, "Вкажіть назву фірми");
  const [c] = await db.insert(companiesTable).values({ name }).returning();
  ok(res, c);
});
const COMPANY_REGISTRY_FIELDS = ["legalName", "nip", "krs", "regon", "street", "houseNumber", "postalCode", "city", "representative", "pkd", "kraz", "contactEmail", "contactPhone"] as const; // pkd/kraz — форма PSZ-PPWPU (powiadomienie UA)
// Секція 4 форми PSZ-PPWPU: чисельність за umową o pracę / umowami cywilnoprawnymi (ціле ≥0, "" = порожньо)
const parseHeadcount = (v: unknown): number | null => { if (v === undefined || v === null || v === "") return null; const n = Number(v); return Number.isInteger(n) && n >= 0 ? n : null; };
router.patch("/companies/:id", RW, async (req, res) => {
  const patch: Record<string, unknown> = {};
  if (req.body?.name !== undefined) {
    const name = String(req.body.name).trim();
    if (!name) return fail(res, 400, "Назва не може бути порожньою");
    patch.name = name;
  }
  for (const k of COMPANY_REGISTRY_FIELDS) if (req.body?.[k] !== undefined) patch[k] = req.body[k] == null ? null : String(req.body[k]).trim() || null;
  for (const k of ["headcountEmployment", "headcountCivil"] as const) if (req.body?.[k] !== undefined) patch[k] = parseHeadcount(req.body[k]);
  if (req.body?.employsWorkers !== undefined) patch.employsWorkers = !!req.body.employsWorkers; // RS/TS (JDG власників) — не роботодавці
  const [c] = await db.update(companiesTable).set(patch).where(eq(companiesTable.id, Number(req.params.id))).returning();
  ok(res, c);
});
router.delete("/companies/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const usedW = (await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.companyId, id))).length;
  const usedF = (await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.companyId, id))).length;
  if (usedW + usedF > 0) return fail(res, 400, `Фірма використовується (${usedW} прац., ${usedF} фабрик) — спочатку переприв'яжіть`);
  await db.delete(companiesTable).where(eq(companiesTable.id, id));
  ok(res, { ok: true });
});

// ─── Factories ─────────────────────────────────────────────────────────────────
router.get("/factories", async (req, res) => {
  const rows = (await db.select().from(factoriesTable).orderBy(factoriesTable.name)).filter(r => factoryInScope(scopeOf(req), r.id));
  const companies = await db.select().from(companiesTable);
  const coMap = new Map(companies.map(c => [c.id, c.name]));
  const fin = canFinance(req);
  const rates = canFactoryRates(req);
  // per-factory positions (with the catalogue name/colour); rates → viewFinance|factoryRates
  const fp = await db
    .select({ factoryId: factoryPositionsTable.factoryId, positionId: factoryPositionsTable.positionId, rate: factoryPositionsTable.rate, rateNetto: factoryPositionsTable.rateNetto, invoiceRate: factoryPositionsTable.invoiceRate, sortOrder: factoryPositionsTable.sortOrder, contractDuties: factoryPositionsTable.contractDuties, contractName: factoryPositionsTable.contractName, kzisCode: factoryPositionsTable.kzisCode, contractRateBrutto: factoryPositionsTable.contractRateBrutto, name: positionsTable.name, color: positionsTable.color })
    .from(factoryPositionsTable)
    .leftJoin(positionsTable, eq(factoryPositionsTable.positionId, positionsTable.id))
    .orderBy(factoryPositionsTable.sortOrder, factoryPositionsTable.id);
  const posByFactory = new Map<number, any[]>();
  for (const p of fp) {
    // офіційна частина посади (назва й обовʼязки в умові, KZiS) — не фінансова: з неї «Дані для умов» рахує прогалини
    const entry: any = { positionId: p.positionId, name: p.name, color: p.color ?? "slate", contractName: p.contractName, contractDuties: p.contractDuties, kzisCode: p.kzisCode };
    if (rates) { entry.rate = p.rate; entry.rateNetto = p.rateNetto; entry.invoiceRate = p.invoiceRate; entry.contractRateBrutto = p.contractRateBrutto; }
    (posByFactory.get(p.factoryId) ?? posByFactory.set(p.factoryId, []).get(p.factoryId)!).push(entry);
  }
  // отримувачі графіку (email + шаблон); clientEmail лишається кешем «усі через кому»
  const { factoryEmailMap } = await import("../services/email");
  const recipients = await factoryEmailMap(rows.map(r => r.id), new Map(rows.map(r => [r.id, r.clientEmail])));
  const withCo = rows.map(r => ({
    ...r,
    companyName: r.companyId ? (coMap.get(r.companyId) ?? null) : null,
    positions: posByFactory.get(r.id) ?? [],
    emailRecipients: recipients.get(r.id) ?? [],
  }));
  // NIP/P&L-підпис — лише viewFinance; ставки (оплата + фактурна) — також factoryRates
  if (fin) return ok(res, withCo);
  if (rates) return ok(res, withCo.map(({ clientNip, pnlLabel, ...rest }) => rest));
  ok(res, withCo.map(({ invoiceRate, rateBrutto, rateNetto, nightAddon, contractRateBrutto, clientNip, pnlLabel, ...rest }) => rest));
});

// Дані клієнта для умови (#88, 15.12.2026): офіційна назва й місце виконання роботи — не фінансові, пише editData
const FACTORY_CONTRACT_TEXT = ["legalName", "contractWorkplace"] as const;

// Replace a factory's position rows from a [{positionId, rate}] payload.
// Ставки (rate/rateNetto/invoiceRate) — фінансові: без viewFinance|factoryRates
// вхідні значення ігноруються, а наявні ставки позицій зберігаються (UI без
// права шле позиції БЕЗ ставок — інакше збереження фабрики тихо стирало б їх).
async function setFactoryPositions(factoryId: number, positions: any, ratesAllowed: boolean) {
  if (!Array.isArray(positions)) return;
  const prev = await db.select().from(factoryPositionsTable).where(eq(factoryPositionsTable.factoryId, factoryId));
  const prevById = new Map(prev.map(p => [p.positionId, p]));
  await db.delete(factoryPositionsTable).where(eq(factoryPositionsTable.factoryId, factoryId));
  const seen = new Set<number>();
  const rows = positions
    .map((p: any, i: number) => {
      const positionId = Number(p?.positionId);
      const old = prevById.get(positionId);
      // обов'язки в умові (Czynności) — не фінансове поле, зберігаються з будь-яким правом
      const contractDuties = p?.contractDuties !== undefined ? (String(p.contractDuties ?? "").trim() || null) : (old?.contractDuties ?? null);
      // поля powiadomienia (Налаштування → praca.gov.pl) ведуться окремим API — тут лише зберігаємо наявні
      // офіційна назва й ставка в умові — так само окремим API (Налаштування → Дані для умов)
      // переклад обовʼязків зберігається, поки польський текст той самий; змінили текст — старий переклад знімається
      const ua = { uaStanowisko: old?.uaStanowisko ?? null, kzisCode: old?.kzisCode ?? null, contractName: old?.contractName ?? null, contractRateBrutto: old?.contractRateBrutto ?? null,
        contractDutiesI18n: contractDuties === (old?.contractDuties ?? null) ? old?.contractDutiesI18n ?? null : null };
      return ratesAllowed
        ? { positionId, rate: parseRate(p?.rate), rateNetto: parseRate(p?.rateNetto), invoiceRate: parseRate(p?.invoiceRate), sortOrder: i, contractDuties, ...ua }
        : { positionId, rate: old?.rate ?? null, rateNetto: old?.rateNetto ?? null, invoiceRate: old?.invoiceRate ?? null, sortOrder: i, contractDuties, ...ua };
    })
    .filter(p => Number.isInteger(p.positionId) && p.positionId > 0 && !seen.has(p.positionId) && seen.add(p.positionId));
  if (rows.length) await db.insert(factoryPositionsTable).values(rows.map(r => ({ factoryId, ...r })));
}

// availability | orders | all  (kept in sync with the legacy usesAvailability boolean)
const normGenMode = (m: any): "availability" | "orders" | "all" =>
  (m === "orders" || m === "all") ? m : "availability";

// Validate/clean a shifts payload: [{start,end}] up to 6, "HH:MM" each
const isTime = (v: any) => typeof v === "string" && /^\d{1,2}:\d{2}$/.test(v.trim());
function cleanShifts(input: any): { start: string; end: string }[] | undefined {
  if (!Array.isArray(input)) return undefined;
  return input
    .filter(s => s && isTime(s.start) && isTime(s.end))
    .slice(0, 6)
    .map(s => ({ start: s.start.trim(), end: s.end.trim() }));
}

const parseRate = (v: any): number | null => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null;
};

// Структурована адреса фабрики (TERYT) для форми PSZ-PPWPU 3.4 — робот praca.gov.pl (12.10.2026)
const FACTORY_ADDR_FIELDS = ["addrPostalCode", "addrWojewodztwo", "addrPowiat", "addrGmina", "addrMiejscowosc", "addrStreet", "addrHouseNo", "addrAptNo"] as const;
function applyFactoryAddr(body: any, target: Record<string, unknown>): void {
  for (const k of FACTORY_ADDR_FIELDS) if (body?.[k] !== undefined) target[k] = String(body[k] ?? "").trim() || null;
}

// Validate/clean pickup stops: [{name, time}], time optional "HH:MM"
function cleanStops(input: any): { name: string; time: string }[] | undefined {
  if (!Array.isArray(input)) return undefined;
  return input
    .filter(s => s && typeof s.name === "string" && s.name.trim())
    .slice(0, 30)
    .map(s => ({ name: String(s.name).trim(), time: isTime(s.time) ? String(s.time).trim() : "" }));
}

router.post("/factories", RW, async (req, res) => {
  const { name, address, companyId, shifts, genMode, usesAvailability, usesPositions, usesGender, usesTransport, usesScheduling, showWorkerHours, showCode, invoiceRate, stops, positions } = req.body ?? {};
  if (!name?.trim()) return fail(res, 400, "Вкажіть назву");
  const cs = cleanShifts(shifts);
  const values: any = { name: name.trim(), address: address?.trim() || null, companyId: companyId ?? null };
  if (cs && cs.length) { values.shifts = cs; values.shiftCount = cs.length; }
  const st = cleanStops(stops);
  if (st) values.stops = st;
  // gen mode: prefer explicit genMode; fall back to legacy usesAvailability boolean
  const gm = genMode !== undefined ? normGenMode(genMode) : (usesAvailability === false ? "orders" : "availability");
  values.genMode = gm; values.usesAvailability = gm === "availability";
  if (usesPositions !== undefined) values.usesPositions = !!usesPositions;
  if (usesGender !== undefined) values.usesGender = !!usesGender;
  if (usesTransport !== undefined) values.usesTransport = !!usesTransport;
  if (usesScheduling !== undefined) values.usesScheduling = !!usesScheduling;
  if (showWorkerHours !== undefined) values.showWorkerHours = !!showWorkerHours;
  if (showCode !== undefined) values.showCode = !!showCode;
  if (req.body?.requiresSanepid !== undefined) values.requiresSanepid = !!req.body.requiresSanepid;
  if (req.body?.weeklyHours !== undefined) values.weeklyHours = !!req.body.weeklyHours; // тижневий облік годин (26.10.2026)
  if (req.body?.availabilityMode !== undefined) values.availabilityMode = normAvailabilityMode(req.body.availabilityMode); // квоти доступності (#39)
  if (req.body?.availabilityExtra !== undefined) values.availabilityExtra = Math.max(0, Math.min(99, Math.trunc(Number(req.body.availabilityExtra) || 0)));
  if (req.body?.responsibleAdminId !== undefined) values.responsibleAdminId = req.body.responsibleAdminId ? Number(req.body.responsibleAdminId) : null; // задачі (D7)
  if (req.body?.schedulerAdminId !== undefined) values.schedulerAdminId = req.body.schedulerAdminId ? Number(req.body.schedulerAdminId) : null;
  if (req.body?.isOffice !== undefined) values.isOffice = !!req.body.isOffice;
  if (req.body?.city !== undefined) values.city = canonCity(req.body.city); // не String(null)="null"
  // скоуп-адмін додає фабрику лише у своєму місті (звіряємо те, що запишемо: у доступ вона входить через місто)
  const scope = scopeOf(req);
  if (scope && !svodniCityAllowed(scope, values.city)) return fail(res, 403, "Нову фабрику можна додати лише у своєму місті — вкажіть місто зі свого доступу");
  applyFactoryAddr(req.body, values);
  if (req.body?.fuelCommute !== undefined) values.fuelCommute = !!req.body.fuelCommute;
  if (req.body?.paidTransport !== undefined) values.paidTransport = !!req.body.paidTransport;
  if (req.body?.transportFeePerShift !== undefined) values.transportFeePerShift = parseRate(req.body.transportFeePerShift);
  if (req.body?.transportFeeMonthCap !== undefined) values.transportFeeMonthCap = parseRate(req.body.transportFeeMonthCap);
  if (req.body?.contractDuties !== undefined) values.contractDuties = String(req.body.contractDuties ?? "").trim() || null;
  for (const k of FACTORY_CONTRACT_TEXT) if (req.body?.[k] !== undefined) values[k] = String(req.body[k] ?? "").trim() || null;
  if (canFinance(req)) {
    if (req.body?.clientNip !== undefined) {
      const nip = String(req.body.clientNip ?? "").replace(/\D/g, "");
      if (nip && nip.length !== 10) return fail(res, 400, "NIP — 10 цифр");
      values.clientNip = nip || null;
    }
    // підпис у P&L зливає дохід і собівартість по всій компанії — скоуп-адмін його не задає (рішення власника 07.12.2026)
    if (req.body?.pnlLabel !== undefined) {
      if (scopeOf(req)) return fail(res, 403, "Підпис клієнта в P&L задає адміністратор без обмеження по містах");
      values.pnlLabel = String(req.body.pnlLabel ?? "").trim() || null;
    }
  }
  if (canFactoryRates(req)) {
    if (invoiceRate !== undefined) values.invoiceRate = parseRate(invoiceRate);
    for (const k of ["rateBrutto", "rateNetto", "nightAddon", "contractRateBrutto"] as const) {
      if (req.body?.[k] !== undefined) values[k] = parseRate(req.body[k]);
    }
  }
  const [f] = await db.insert(factoriesTable).values(values).returning();
  if (positions !== undefined) await setFactoryPositions(f!.id, positions, canFactoryRates(req));
  ok(res, stripFactoryEcho(f, req));
});

// ── Посади ВСЕРЕДИНІ фабрики (Налаштування → Посади, зголошення #12, 03.11.2026): усе про посаду на фабриці
// в одному місці — ставки (лише viewFinance|factoryRates), обовʼязки в умові, Stanowisko/KZiS для powiadomienia.
// Рядок = factory_positions (той самий, що й модалка фабрики «Розрізняти посади» та praca.gov → Фабрики).
router.get("/factories/:id/positions", RW, async (req, res) => {
  const fid = Number(req.params.id);
  const rates = canFactoryRates(req);
  const rows = await db.select({
    positionId: factoryPositionsTable.positionId, name: positionsTable.name, color: positionsTable.color, isActive: positionsTable.isActive,
    rate: factoryPositionsTable.rate, rateNetto: factoryPositionsTable.rateNetto, invoiceRate: factoryPositionsTable.invoiceRate,
    contractDuties: factoryPositionsTable.contractDuties, uaStanowisko: factoryPositionsTable.uaStanowisko, kzisCode: factoryPositionsTable.kzisCode,
    contractName: factoryPositionsTable.contractName, contractRateBrutto: factoryPositionsTable.contractRateBrutto,
    catalogKzis: positionsTable.kzisCode,
  }).from(factoryPositionsTable).leftJoin(positionsTable, eq(factoryPositionsTable.positionId, positionsTable.id))
    .where(eq(factoryPositionsTable.factoryId, fid)).orderBy(factoryPositionsTable.sortOrder, factoryPositionsTable.id);
  // люди фабрики (основна або чинна додаткова) за ЕФЕКТИВНОЮ посадою на ній (#12: посада по фабриці)
  // (групування — у JS: параметр фабрики в select і group by — різні $n, Postgres їх не зіставляє)
  const people = await db.select({ positionId: effectivePositionSql(workersTable.id, sql`${fid}`, workersTable.positionId) }).from(workersTable)
    .where(and(eq(workersTable.isActive, true), or(eq(workersTable.factoryId, fid),
      sql`exists (select 1 from worker_factories wf where wf.worker_id = ${workersTable.id} and wf.factory_id = ${fid} and (wf.valid_to is null or wf.valid_to >= current_date))`)));
  const byPos = new Map<number | null, number>();
  for (const p of people) byPos.set(p.positionId, (byPos.get(p.positionId) ?? 0) + 1);
  ok(res, rows.map(({ rate, rateNetto, invoiceRate, contractRateBrutto, ...r }) => ({ ...r, workers: byPos.get(r.positionId) ?? 0, ...(rates ? { rate, rateNetto, invoiceRate, contractRateBrutto } : {}) })));
});
// Додати посаду на фабрику / оновити поля одного рядка (без перезапису всіх посад фабрики, як PATCH /factories/:id)
router.put("/factories/:id/positions/:positionId", RW, async (req, res) => {
  const fid = Number(req.params.id), pid = Number(req.params.positionId);
  if (!Number.isInteger(fid) || !Number.isInteger(pid)) return fail(res, 400, "Невірний id");
  const [fac] = await db.select({ id: factoriesTable.id, usesPositions: factoriesTable.usesPositions }).from(factoriesTable).where(eq(factoriesTable.id, fid));
  if (!fac) return fail(res, 404, "Фабрику не знайдено");
  const [pos] = await db.select({ id: positionsTable.id }).from(positionsTable).where(eq(positionsTable.id, pid));
  if (!pos) return fail(res, 404, "Посаду не знайдено");
  const b = req.body ?? {};
  const patch: Record<string, unknown> = {};
  const txt = (v: unknown) => String(v ?? "").trim() || null;
  if (b.contractDuties !== undefined) {
    patch.contractDuties = txt(b.contractDuties);
    // польський текст змінили цим (старим) шляхом — збережений переклад уже не про нього (в умову піде автопереклад)
    const [cur] = await db.select({ d: factoryPositionsTable.contractDuties }).from(factoryPositionsTable).where(and(eq(factoryPositionsTable.factoryId, fid), eq(factoryPositionsTable.positionId, pid)));
    if (cur && (cur.d ?? null) !== patch.contractDuties) patch.contractDutiesI18n = null;
  }
  if (b.uaStanowisko !== undefined) patch.uaStanowisko = txt(b.uaStanowisko);
  if (b.contractName !== undefined) patch.contractName = txt(b.contractName);
  if (b.kzisCode !== undefined) { // код з чинної класифікації (lib/kzis.ts); уже збережений можна лишити
    const [cur] = await db.select({ k: factoryPositionsTable.kzisCode }).from(factoryPositionsTable).where(and(eq(factoryPositionsTable.factoryId, fid), eq(factoryPositionsTable.positionId, pid)));
    try { patch.kzisCode = parseKzis(b.kzisCode, cur?.k); } catch (e: any) { return fail(res, 400, e.message); }
  }
  // ставки — фінансові: без права мовчки ігноруються (як у setFactoryPositions)
  if (canFactoryRates(req)) for (const k of ["rate", "rateNetto", "invoiceRate", "contractRateBrutto"] as const) if (b[k] !== undefined) patch[k] = parseRate(b[k]);
  const [existing] = await db.select({ id: factoryPositionsTable.id }).from(factoryPositionsTable)
    .where(and(eq(factoryPositionsTable.factoryId, fid), eq(factoryPositionsTable.positionId, pid)));
  if (existing) {
    if (Object.keys(patch).length) await db.update(factoryPositionsTable).set(patch).where(eq(factoryPositionsTable.id, existing.id));
  } else {
    const [mx] = await db.select({ m: sql<number>`coalesce(max(${factoryPositionsTable.sortOrder}), -1)::int` }).from(factoryPositionsTable).where(eq(factoryPositionsTable.factoryId, fid));
    await db.insert(factoryPositionsTable).values({ factoryId: fid, positionId: pid, sortOrder: (mx?.m ?? -1) + 1, ...patch } as any);
    // перша посада на фабриці — вмикаємо «Розрізняти посади», інакше графік/замовлення її не побачать
    if (!fac.usesPositions) await db.update(factoriesTable).set({ usesPositions: true }).where(eq(factoriesTable.id, fid));
  }
  ok(res, { ok: true });
});
router.delete("/factories/:id/positions/:positionId", RW, async (req, res) => {
  const fid = Number(req.params.id), pid = Number(req.params.positionId);
  // основна фабрика АБО чинна додаткова (worker_factories) — посада людини діє і там
  const busy = (await db.select({ id: workersTable.id }).from(workersTable)
    .where(and(sql`${effectivePositionSql(workersTable.id, sql`${fid}`, workersTable.positionId)} = ${pid}`, eq(workersTable.isActive, true), or(eq(workersTable.factoryId, fid),
      sql`exists (select 1 from worker_factories wf where wf.worker_id = ${workersTable.id} and wf.factory_id = ${fid} and (wf.valid_to is null or wf.valid_to >= current_date))`)))).length;
  if (busy) return fail(res, 400, `На цій посаді на фабриці ${busy} активних працівників — спершу змініть їм посаду`);
  await db.delete(factoryPositionsTable).where(and(eq(factoryPositionsTable.factoryId, fid), eq(factoryPositionsTable.positionId, pid)));
  ok(res, { ok: true });
});

router.patch("/factories/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const { name, address, clientEmail, companyId, shifts, shiftCount, genMode, usesAvailability, usesPositions, usesGender, usesTransport, usesScheduling, showWorkerHours, showCode, invoiceRate, positions } = req.body ?? {};
  const patch: any = {};
  for (const [k, v] of Object.entries({ name, address, clientEmail })) {
    if (v !== undefined) patch[k] = v === "" ? null : v;
  }
  if (companyId !== undefined) patch.companyId = companyId ?? null;
  if (req.body?.city !== undefined) patch.city = canonCity(req.body.city); // не String(null)="null"
  // скоуп-адмін: місто фабрики міняється лише на місто зі свого доступу (інакше фабрика «виїхала» б
  // з його скоупу або в чуже місто); форма шле місто завжди — незмінене значення проходить
  const scope = scopeOf(req);
  if (scope && patch.city !== undefined) {
    const [cur] = await db.select({ city: factoriesTable.city }).from(factoriesTable).where(eq(factoriesTable.id, id));
    if (!cur) return fail(res, 404, "Не знайдено");
    if ((cur.city ?? null) !== patch.city && !svodniCityAllowed(scope, patch.city)) return fail(res, 403, "Місто фабрики можна змінити лише на місто зі свого доступу");
  }
  applyFactoryAddr(req.body, patch);
  if (req.body?.fuelCommute !== undefined) patch.fuelCommute = !!req.body.fuelCommute;
  if (req.body?.paidTransport !== undefined) patch.paidTransport = !!req.body.paidTransport;
  if (req.body?.transportFeePerShift !== undefined) patch.transportFeePerShift = parseRate(req.body.transportFeePerShift);
  if (req.body?.transportFeeMonthCap !== undefined) patch.transportFeeMonthCap = parseRate(req.body.transportFeeMonthCap);
  if (req.body?.contractDuties !== undefined) {
    patch.contractDuties = String(req.body.contractDuties ?? "").trim() || null;
    const [cur] = await db.select({ d: factoriesTable.contractDuties }).from(factoriesTable).where(eq(factoriesTable.id, id));
    if (cur && (cur.d ?? null) !== patch.contractDuties) patch.contractDutiesI18n = null; // переклад — лише до того самого польського тексту
  }
  for (const k of FACTORY_CONTRACT_TEXT) if (req.body?.[k] !== undefined) patch[k] = String(req.body[k] ?? "").trim() || null;
  // NIP/P&L-підпис — лише viewFinance; ставки (оплата + фактурна) — також factoryRates
  if (canFinance(req)) {
    // привʼязка клієнта для P&L: NIP (матчинг фактур KSeF) + канонічний підпис
    if (req.body?.clientNip !== undefined) {
      const nip = String(req.body.clientNip ?? "").replace(/\D/g, "");
      if (nip && nip.length !== 10) return fail(res, 400, "NIP — 10 цифр");
      patch.clientNip = nip || null;
    }
    if (req.body?.pnlLabel !== undefined) {
      if (scopeOf(req)) return fail(res, 403, "Підпис клієнта в P&L задає адміністратор без обмеження по містах");
      patch.pnlLabel = String(req.body.pnlLabel ?? "").trim() || null;
    }
  }
  if (canFactoryRates(req)) {
    if (invoiceRate !== undefined) patch.invoiceRate = parseRate(invoiceRate);
    for (const k of ["rateBrutto", "rateNetto", "nightAddon", "contractRateBrutto"] as const) {
      if (req.body?.[k] !== undefined) patch[k] = parseRate(req.body[k]);
    }
  }
  const cs = cleanShifts(shifts);
  if (cs) {
    patch.shifts = cs;
    patch.shiftCount = Math.min(6, Math.max(1, cs.length || Number(shiftCount) || 1));
    // keep legacy start columns roughly in sync for any old readers
    patch.shift1Start = cs[0]?.start ?? null;
    patch.shift2Start = cs[1]?.start ?? null;
    patch.shift3Start = cs[2]?.start ?? null;
  } else if (shiftCount !== undefined) {
    patch.shiftCount = Math.min(6, Math.max(1, Number(shiftCount) || 1));
  }
  if (genMode !== undefined) { patch.genMode = normGenMode(genMode); patch.usesAvailability = patch.genMode === "availability"; }
  else if (usesAvailability !== undefined) { patch.usesAvailability = !!usesAvailability; patch.genMode = usesAvailability ? "availability" : "orders"; }
  if (usesPositions !== undefined) patch.usesPositions = !!usesPositions;
  if (usesGender !== undefined) patch.usesGender = !!usesGender;
  if (usesTransport !== undefined) patch.usesTransport = !!usesTransport;
  if (usesScheduling !== undefined) patch.usesScheduling = !!usesScheduling;
  if (showWorkerHours !== undefined) patch.showWorkerHours = !!showWorkerHours;
  if (showCode !== undefined) patch.showCode = !!showCode;
  if (req.body?.requiresSanepid !== undefined) patch.requiresSanepid = !!req.body.requiresSanepid;
  if (req.body?.weeklyHours !== undefined) patch.weeklyHours = !!req.body.weeklyHours; // тижневий облік годин (26.10.2026)
  if (req.body?.availabilityMode !== undefined) patch.availabilityMode = normAvailabilityMode(req.body.availabilityMode); // квоти доступності (#39)
  if (req.body?.availabilityExtra !== undefined) patch.availabilityExtra = Math.max(0, Math.min(99, Math.trunc(Number(req.body.availabilityExtra) || 0)));
  if (req.body?.isOffice !== undefined) patch.isOffice = !!req.body.isOffice; // «Biuro» — офісні працівники
  // модуль «Задачі» (D7): відповідальний за фабрику / графікова фабрики — admins.id
  if (req.body?.responsibleAdminId !== undefined) patch.responsibleAdminId = req.body.responsibleAdminId ? Number(req.body.responsibleAdminId) : null;
  if (req.body?.schedulerAdminId !== undefined) patch.schedulerAdminId = req.body.schedulerAdminId ? Number(req.body.schedulerAdminId) : null;
  // мінімум днів доступності на тиждень (1–7; ""/null/0 = без правила)
  if (req.body?.minDaysPerWeek !== undefined) {
    const n = Number(req.body.minDaysPerWeek);
    patch.minDaysPerWeek = Number.isInteger(n) && n >= 1 ? Math.min(7, n) : null;
  }
  const st = cleanStops(req.body?.stops);
  if (st) patch.stops = st;
  const [f] = Object.keys(patch).length
    ? await db.update(factoriesTable).set(patch).where(eq(factoriesTable.id, id)).returning()
    : await db.select().from(factoriesTable).where(eq(factoriesTable.id, id));
  if (positions !== undefined) await setFactoryPositions(id, positions, canFactoryRates(req));
  ok(res, stripFactoryEcho(f, req));
});

// Отримувачі графіку фабрики: повна заміна списку [{email, name?, templateId?}]
router.put("/factories/:id/email-recipients", RW, async (req, res) => {
  const id = Number(req.params.id);
  const f = (await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.id, id)))[0];
  if (!f) return fail(res, 404, "Не знайдено");
  const list = Array.isArray(req.body?.recipients) ? req.body.recipients : [];
  const { isEmail, setFactoryRecipients } = await import("../services/email");
  for (const r of list) {
    if (!isEmail(String(r?.email ?? "").trim())) return fail(res, 400, `Невірний email: ${String(r?.email ?? "")}`);
  }
  const saved = await setFactoryRecipients(id, list.map((r: any) => ({
    email: String(r.email), name: r.name != null ? String(r.name) : null,
    templateId: Number.isInteger(Number(r.templateId)) && Number(r.templateId) > 0 ? Number(r.templateId) : null,
  })));
  ok(res, saved);
});

// Shared self-signup links for a factory — fixed Telegram deep links
// (t.me/<bot>?start=fac<id> / facs<id>, independent of WEB_APP_URL/token TTL).
// `fac` = старий флоу (ім'я в чаті), `facs` = новий (bot/index.ts worker_signup:lang
// → passport-scan+questionnaire link, createSelfScanToken). Office reviews after.
router.get("/factories/:id/join-link", requireAnyCap("editData", "workerDocs"), async (req, res) => {
  const id = Number(req.params.id);
  const f = (await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.id, id)))[0];
  if (!f) return fail(res, 404, "Не знайдено");
  const username = process.env.TELEGRAM_BOT_USERNAME || "";
  // Два лінки на перехідний період (06.09.2026): `link` — старий (ім'я в чаті,
  // роздані QR/лінки працюють), `scanLink` — новий (скан паспорта + анкета на вебі).
  const mk = (p: string) => username ? `https://t.me/${username}?start=${p}${id}` : `?start=${p}${id}`;
  ok(res, { link: mk("fac"), scanLink: mk("facs") });
});

// ─── Orders ─────────────────────────────────────────────────────────────────
router.get("/orders", RW, async (req, res) => {
  const factoryId = Number(req.query.factoryId);
  const weekStart = String(req.query.weekStart);
  if (!factoryId || !weekStart) return fail(res, 400, "factoryId та weekStart обовʼязкові");
  const [fac] = await db.select({ shiftCount: factoriesTable.shiftCount }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  const nCfg = Math.min(6, Math.max(1, fac?.shiftCount ?? 3));
  const rows = await db.select().from(factoryOrdersTable)
    .where(and(eq(factoryOrdersTable.factoryId, factoryId), eq(factoryOrdersTable.weekStart, weekStart)));
  // Grid width = configured shifts PLUS any higher shift that already has an order —
  // lowering the factory's shiftCount must not hide existing ordered headcount.
  const maxOrdered = rows.reduce((m, r) => Math.max(m, Number(r.shift)), 0);
  const n = Math.min(6, Math.max(nCfg, maxOrdered));
  // `totals` = headcount per day×shift (legacy grid). `req` = optional position/gender breakdown keyed "day-shift".
  const totals: Record<string, number[]> = {};
  for (const d of DAYS) totals[d] = Array(n).fill(0);
  const reqs: Record<string, OrderRequirement[]> = {};
  for (const r of rows) {
    const i = Number(r.shift) - 1;
    if (totals[r.dayOfWeek] && i < n) totals[r.dayOfWeek]![i] = r.workersNeeded;
    if ((r.requirements ?? []).length) reqs[`${r.dayOfWeek}-${r.shift}`] = r.requirements;
  }
  // квоти доступності (#39): для фабрики в режимі hint/quota — зайнято/вільно по клітинках (сторінка замовлень показує лічильники)
  const quota = await quotaMap(factoryId, weekStart);
  ok(res, { totals, req: reqs, shiftCount: nCfg, ...(quota.mode !== "off" ? { quota: { mode: quota.mode, extra: quota.extra, cells: quota.cells } } : {}) });
});

// Sum requirement line counts → the slot's total headcount.
const reqTotal = (lines: OrderRequirement[]) => lines.reduce((s, l) => s + (Number(l.count) || 0), 0);
const normReq = (lines: any): OrderRequirement[] =>
  (Array.isArray(lines) ? lines : [])
    .map(l => ({
      positionId: l?.positionId != null ? Number(l.positionId) : null,
      gender: (l?.gender === "male" || l?.gender === "female") ? l.gender : "any",
      count: Math.max(0, Number(l?.count) || 0),
    } as OrderRequirement))
    .filter(l => l.count > 0);

router.put("/orders", RW, async (req, res) => {
  const { factoryId, weekStart, totals, req: reqMap } = req.body ?? {};
  if (!factoryId || !weekStart || !totals) return fail(res, 400, "Невірні дані");
  for (const day of DAYS) {
    const counts = (totals[day] ?? []) as number[];
    for (let s = 0; s < 6; s++) {
      const shift = String(s + 1) as Shift;
      const lines = normReq(reqMap?.[`${day}-${shift}`]);
      // breakdown present → headcount = sum of lines; otherwise use the plain number cell
      const needed = lines.length ? reqTotal(lines) : (counts[s] ?? 0);
      await db.delete(factoryOrdersTable).where(and(
        eq(factoryOrdersTable.factoryId, factoryId), eq(factoryOrdersTable.weekStart, weekStart),
        eq(factoryOrdersTable.dayOfWeek, day), eq(factoryOrdersTable.shift, shift),
      ));
      if (needed > 0) {
        await db.insert(factoryOrdersTable).values({
          factoryId, weekStart, dayOfWeek: day, shift, workersNeeded: needed, requirements: lines,
        });
      }
    }
  }
  ok(res, { ok: true });
});

// ─── Availability ─────────────────────────────────────────────────────────────
router.get("/availability", RW, async (req, res) => {
  const weekStart = String(req.query.weekStart);
  if (!weekStart) return fail(res, 400, "weekStart обовʼязковий");
  const rows = await db
    .select({
      workerId: availabilityTable.workerId, name: availabilityTable.fullNameRaw,
      day: availabilityTable.dayOfWeek, shift: availabilityTable.shift, source: availabilityTable.source,
      submittedAt: availabilityTable.submittedAt, waitlist: availabilityTable.waitlist,
      factoryId: workersTable.factoryId, factoryName: factoriesTable.name,
    })
    .from(availabilityTable)
    .leftJoin(workersTable, eq(availabilityTable.workerId, workersTable.id))
    .leftJoin(factoriesTable, eq(workersTable.factoryId, factoriesTable.id))
    // звільнений після подачі диспозиційності в списку не показується (непривʼязані рядки лишаються)
    .where(and(eq(availabilityTable.weekStart, weekStart), or(isNull(availabilityTable.workerId), eq(workersTable.isActive, true))));
  // group by worker (a worker can report several shifts per day → arrays)
  const byWorker = new Map<string, { name: string; workerId: number | null; source: string; factoryId: number | null; factoryName: string | null; days: Record<string, string[]>; wait?: Record<string, string[]>; dayOff: Record<string, string>; filledAt: string | null; hasLate?: boolean; history?: { at: string; late?: boolean; pairs: { day: string; shift: string }[] }[] }>();
  // Telegram submissions per worker: rows of one save share submitted_at, so the
  // per-worker timeline groups back into batches — "filled first at X, added Y at Z".
  const subsByKey = new Map<string, { at: Date; day: string; shift: string }[]>();
  for (const r of rows) {
    const key = r.workerId != null ? `w${r.workerId}` : `n:${r.name}`;
    if (!byWorker.has(key)) byWorker.set(key, { name: r.name, workerId: r.workerId, source: r.source, factoryId: r.factoryId, factoryName: r.factoryName, days: {}, dayOff: {}, filledAt: null });
    const days = byWorker.get(key)!.days;
    (days[r.day] ??= []);
    if (!days[r.day]!.includes(r.shift)) days[r.day]!.push(r.shift);
    if (r.waitlist) { const w = (byWorker.get(key)!.wait ??= {}); (w[r.day] ??= []); if (!w[r.day]!.includes(r.shift)) w[r.day]!.push(r.shift); } // «у запас» (#39)
    if (r.source === "telegram" && r.submittedAt)
      (subsByKey.get(key) ?? subsByKey.set(key, []).get(key)!).push({ at: new Date(r.submittedAt), day: r.day, shift: r.shift });
  }
  // keep shifts sorted for stable display
  for (const w of byWorker.values()) for (const d of Object.keys(w.days)) w.days[d]!.sort();
  // Fill history: needed by the scheduler only for ~2 weeks (current planning
  // horizon) — older weeks keep just the plain availability, no timeline.
  const historyOk = weekStart >= addDaysStr(warsawDateStr(), -14);
  // «Пізні» батчі — надіслані ПІСЛЯ затвердження/розсилки тижня для фабрики
  // працівника: підсвічуються в історії і бейджем на рядку.
  const relByFac = new Map<number | null, Date | null>();
  if (historyOk) {
    const { factoryWeekReleaseAt } = await import("../services/weeks");
    const facIds = [...new Set([...byWorker.values()].map(w => w.factoryId))];
    for (const fid of facIds) relByFac.set(fid, await factoryWeekReleaseAt(weekStart, fid));
  }
  const dayIdx = (d: string) => DAYS.indexOf(d as DayOfWeek);
  for (const [key, subs] of subsByKey) {
    const w = byWorker.get(key)!;
    subs.sort((a, b) => a.at.getTime() - b.at.getTime() || dayIdx(a.day) - dayIdx(b.day) || a.shift.localeCompare(b.shift));
    w.filledAt = subs[subs.length - 1]!.at.toISOString();
    if (!historyOk) continue;
    const releaseAt = relByFac.get(w.factoryId) ?? null;
    const batches: { at: string; late?: boolean; pairs: { day: string; shift: string }[] }[] = [];
    for (const s of subs) {
      const iso = s.at.toISOString();
      const last = batches[batches.length - 1];
      if (last && last.at === iso) last.pairs.push({ day: s.day, shift: s.shift });
      else batches.push({ at: iso, ...(releaseAt && s.at > releaseAt ? { late: true } : {}), pairs: [{ day: s.day, shift: s.shift }] });
    }
    w.history = batches;
    if (batches.some(b => b.late)) w.hasLate = true;
  }
  // Day-off requests for this week → per-day marker on the worker's row
  // (pending = ⚠️ awaiting the scheduler's decision, accepted/substituted = confirmed off).
  const offReqs = await db.select({ workerId: absenceRequestsTable.workerId, day: absenceRequestsTable.dayOfWeek, status: absenceRequestsTable.status })
    .from(absenceRequestsTable)
    .where(and(eq(absenceRequestsTable.weekStart, weekStart), ne(absenceRequestsTable.status, "rejected")));
  // A worker who asked for a day off but has no availability rows still gets a row —
  // the scheduler must see the request while building the schedule.
  const missingIds = [...new Set(offReqs.filter(r => !byWorker.has(`w${r.workerId}`)).map(r => r.workerId))];
  if (missingIds.length) {
    const ws = await db.select({ id: workersTable.id, name: workersTable.fullName, factoryId: workersTable.factoryId, factoryName: factoriesTable.name })
      .from(workersTable).leftJoin(factoriesTable, eq(workersTable.factoryId, factoriesTable.id)).where(inArray(workersTable.id, missingIds));
    for (const w of ws) byWorker.set(`w${w.id}`, { name: w.name, workerId: w.id, source: "dayoff", factoryId: w.factoryId, factoryName: w.factoryName, days: {}, dayOff: {}, filledAt: null });
  }
  for (const r of offReqs) {
    const w = byWorker.get(`w${r.workerId}`);
    if (!w) continue;
    // pending wins over an accepted marker (needs the scheduler's attention)
    if (r.status === "pending" || !w.dayOff[r.day]) w.dayOff[r.day] = r.status;
  }
  // скоуп-адмін: лише люди своїх фабрик (непривʼязані рядки без фабрики — ні)
  const avScope = scopeOf(req);
  ok(res, [...byWorker.values()].filter(r => !avScope || factoryInScope(avScope, r.factoryId)).sort((a, b) => a.name.localeCompare(b.name, "uk")));
});

// ─── Schedule ─────────────────────────────────────────────────────────────────
router.get("/weeks", async (req, res) => {
  const weeks = await db.select().from(scheduleWeeksTable).orderBy(desc(scheduleWeeksTable.weekStart));
  const counts = await db.select({ weekId: scheduleEntriesTable.weekId, id: scheduleEntriesTable.id }).from(scheduleEntriesTable)
    .where(scopeOf(req) ? factoryInScopeSql(scopeOf(req)!, scheduleEntriesTable.factoryId) : undefined); // скоуп: обсяги лише своїх фабрик
  const byWeek = new Map<number, number>();
  for (const c of counts) byWeek.set(c.weekId, (byWeek.get(c.weekId) ?? 0) + 1);
  ok(res, weeks.map(w => ({ id: w.id, weekStart: w.weekStart, status: w.status, label: formatWeekStart(w.weekStart), entries: byWeek.get(w.id) ?? 0 })));
});

router.get("/schedule", async (req, res) => {
  const weekStart = String(req.query.weekStart);
  const factoryId = req.query.factoryId ? Number(req.query.factoryId) : undefined;
  // A weekStart can have both an approved and a draft row — prefer approved, else latest id
  const candidates = await db.select().from(scheduleWeeksTable).where(eq(scheduleWeeksTable.weekStart, weekStart)).orderBy(desc(scheduleWeeksTable.id));
  const week = candidates.find(w => w.status === "approved") ?? candidates[0];
  // No week row yet (not generated). Still return reserve/available/factory so the
  // editor can show pools and let admins build the schedule (esp. manual factories).
  const conds = week ? [eq(scheduleEntriesTable.weekId, week.id)] : [];
  if (week && factoryId != null) conds.push(eq(scheduleEntriesTable.factoryId, factoryId));
  const entries = !week ? [] : await (db
    .select({
      id: scheduleEntriesTable.id, day: scheduleEntriesTable.dayOfWeek, shift: scheduleEntriesTable.shift,
      status: scheduleEntriesTable.status, workerId: scheduleEntriesTable.workerId,
      workerName: workersTable.fullName, workerCode: workersTable.workerCode,
      positionId: effectivePositionSql(workersTable.id, scheduleEntriesTable.factoryId, workersTable.positionId), gender: workersTable.gender, // посада на фабриці запису (#12)
      factoryId: scheduleEntriesTable.factoryId, factoryName: factoriesTable.name,
      pickedUpByName: driversTable.name,
      officeNote: scheduleEntriesTable.absenceOfficeNote, // нотатка офісу до пропуску (#29)
    })
    .from(scheduleEntriesTable)
    .leftJoin(workersTable, eq(scheduleEntriesTable.workerId, workersTable.id))
    .leftJoin(factoriesTable, eq(scheduleEntriesTable.factoryId, factoriesTable.id))
    .leftJoin(driversTable, eq(scheduleEntriesTable.pickedUpBy, driversTable.id))
    .where(and(...conds)))
    // «доїжджає сам» — по фабриці й поденно (значок у клітинці графіку)
    .then(async list => {
      const selfMap = await loadSelfTransport(list.map(e => e.workerId));
      return list.map(e => ({ ...e, selfTransport: isSelfOn(selfMap, e.workerId, e.factoryId, entryDateStr(weekStart, e.day)) }));
    });

  // Reserve pool: workers who filled availability for a day+shift but aren't assigned that day
  const reserve: Record<string, { workerId: number; name: string; code: string | null; positionId: number | null; gender: string | null }[]> = {};
  const available: Record<string, { workerId: number; name: string; code: string | null; positionId: number | null; gender: string | null }[]> = {};
  let peopleIds: number[] = []; // люди фабрики В ЦЕЙ тиждень (основна ∪ чинна в тижні додаткова) — веб-пікер «Додати людину»
  let factoryInfo: { shiftCount: number; usesAvailability: boolean; genMode: string; usesPositions: boolean; usesGender: boolean; shiftTimes: { start: string; end: string }[] } | null = null;
  if (factoryId != null) {
    // who is assigned each day (any shift) / each day+shift
    const assignedThatDay = new Map<string, Set<number>>(); // day -> workerIds
    const assignedThatShift = new Set<string>(); // "day-shift-workerId"
    for (const e of entries) {
      if (!assignedThatDay.has(e.day)) assignedThatDay.set(e.day, new Set());
      if (e.workerId) { assignedThatDay.get(e.day)!.add(e.workerId); assignedThatShift.add(`${e.day}-${e.shift}-${e.workerId}`); }
    }

    const av = await db
      .select({ workerId: availabilityTable.workerId, day: availabilityTable.dayOfWeek, shift: availabilityTable.shift, name: workersTable.fullName, code: workersTable.workerCode, wFactory: workersTable.factoryId, positionId: effectivePositionSql(workersTable.id, sql`${factoryId}`, workersTable.positionId), gender: workersTable.gender })
      .from(availabilityTable)
      .innerJoin(workersTable, eq(availabilityTable.workerId, workersTable.id))
      .where(and(eq(availabilityTable.weekStart, weekStart), eq(workersTable.isActive, true))); // звільнений у запас не потрапляє
    const reserveThatDay = new Map<string, Set<number>>(); // day -> workerIds in reserve
    const seen = new Set<string>();
    for (const a of av) {
      if (a.workerId == null) continue;
      if (a.wFactory && a.wFactory !== factoryId) continue; // other factory's worker
      if (!a.wFactory && scopeOf(req)) continue; // скоуп: людина без фабрики — не в запасі чужого міста
      const key = `${a.day}-${a.shift}`;
      // Запас — по зміні, не по дню: людина на 1-й зміні лишається в запасі 2-ї (друга
      // зміна того ж дня дозволена; веб підсвітить замалий відпочинок помаранчевим)
      if (assignedThatShift.has(`${key}-${a.workerId}`)) continue;
      const dedup = `${key}-${a.workerId}`;
      if (seen.has(dedup)) continue; seen.add(dedup);
      (reserve[key] ??= []).push({ workerId: a.workerId, name: a.name ?? "—", code: a.code, positionId: a.positionId, gender: a.gender });
      if (!reserveThatDay.has(a.day)) reserveThatDay.set(a.day, new Set());
      reserveThatDay.get(a.day)!.add(a.workerId);
    }

    // factory settings (+ resolved shift times so the grid can label/prefill columns)
    const [f] = await db.select().from(factoriesTable).where(eq(factoriesTable.id, factoryId));
    if (f) factoryInfo = { shiftCount: f.shiftCount, usesAvailability: f.usesAvailability, genMode: f.genMode, usesPositions: f.usesPositions, usesGender: f.usesGender, shiftTimes: factoryShifts(f) };

    // "available" pool: active workers of this factory who are NOT assigned and NOT in reserve that day
    const activeWorkers = await db
      .select({ id: workersTable.id, name: workersTable.fullName, code: workersTable.workerCode, positionId: effectivePositionSql(workersTable.id, sql`${factoryId}`, workersTable.positionId), gender: workersTable.gender })
      .from(workersTable)
      .where(and(worksAtFactorySql(factoryId, weekStart, addDaysStr(weekStart, 6)), eq(workersTable.isActive, true)));
    peopleIds = activeWorkers.map(w => w.id);
    for (const day of DAYS) {
      const assigned = assignedThatDay.get(day);
      const inReserve = reserveThatDay.get(day);
      available[day] = activeWorkers
        .filter(w => !assigned?.has(w.id) && !inReserve?.has(w.id))
        .map(w => ({ workerId: w.id, name: w.name, code: w.code, positionId: w.positionId, gender: w.gender }));
    }
  }

  // Per-factory approval state (approval is factory-scoped)
  let approved = false;
  if (week && factoryId != null) {
    const a = await db.select().from(scheduleApprovalsTable)
      .where(and(eq(scheduleApprovalsTable.weekId, week.id), eq(scheduleApprovalsTable.factoryId, factoryId)));
    approved = a.length > 0;
  }

  // Driver assignments for this week+factory (per day-shift → list of drivers) + picker list
  const assignments: Record<string, { driverId: number; driverName: string | null }[]> = {};
  if (week && factoryId != null) {
    const rows = await db
      .select({ day: driverShiftAssignmentsTable.dayOfWeek, shift: driverShiftAssignmentsTable.shift, driverId: driverShiftAssignmentsTable.driverId, driverName: driversTable.name })
      .from(driverShiftAssignmentsTable)
      .leftJoin(driversTable, eq(driverShiftAssignmentsTable.driverId, driversTable.id))
      .where(and(eq(driverShiftAssignmentsTable.weekId, week.id), eq(driverShiftAssignmentsTable.factoryId, factoryId), eq(driverShiftAssignmentsTable.kind, "delivery")));
    for (const r of rows) (assignments[`${r.day}-${r.shift}`] ??= []).push({ driverId: r.driverId, driverName: r.driverName });
  }
  const drivers = await db.select({ id: driversTable.id, name: driversTable.name }).from(driversTable).where(eq(driversTable.isActive, true)).orderBy(driversTable.name);

  // Ordered headcount per day-shift (from client orders) so the grid can show "ordered vs scheduled".
  // orderReq carries the optional position/gender breakdown for the same slot.
  const orders: Record<string, number> = {};
  const orderReq: Record<string, OrderRequirement[]> = {};
  if (factoryId != null) {
    const orderRows = await db.select().from(factoryOrdersTable)
      .where(and(eq(factoryOrdersTable.factoryId, factoryId), eq(factoryOrdersTable.weekStart, weekStart)));
    for (const o of orderRows) {
      orders[`${o.dayOfWeek}-${o.shift}`] = o.workersNeeded;
      if ((o.requirements ?? []).length) orderReq[`${o.dayOfWeek}-${o.shift}`] = o.requirements;
    }
  }
  // Positions catalogue (for grouping/labels/colours on the schedule grid)
  const positions = await db.select({ id: positionsTable.id, name: positionsTable.name, color: positionsTable.color }).from(positionsTable).orderBy(positionsTable.sortOrder, positionsTable.id);

  // Unplanned workers drivers added on the spot (per day-shift) — shown for shifts that already happened.
  // workerId=null means the driver typed a free-text name; link it via POST /unplanned/:id/link.
  const unplanned: Record<string, { id: number; name: string; workerId: number | null; replacesName: string | null }[]> = {};
  if (week && factoryId != null) {
    const replacedWorkers = aliasedTable(workersTable, "replaced_workers");
    const ur = await db.select({ id: unplannedWorkersTable.id, day: unplannedWorkersTable.dayOfWeek, shift: unplannedWorkersTable.shift, name: unplannedWorkersTable.workerName, workerId: unplannedWorkersTable.workerId, replacesName: replacedWorkers.fullName })
      .from(unplannedWorkersTable)
      .leftJoin(replacedWorkers, eq(unplannedWorkersTable.replacesWorkerId, replacedWorkers.id))
      .where(and(eq(unplannedWorkersTable.weekId, week.id), eq(unplannedWorkersTable.factoryId, factoryId)));
    for (const u of ur) (unplanned[`${u.day}-${u.shift}`] ??= []).push({ id: u.id, name: u.name, workerId: u.workerId, replacesName: u.replacesName });
  }

  // One-off per-day shift times ("day-shift" → {start,end}): extra shifts for a single
  // date or changed hours of an existing shift that day.
  const shiftOverrides: Record<string, { start: string; end: string }> = {};
  if (factoryId != null) {
    const ovRows = await db.select().from(factoryShiftOverridesTable).where(and(
      eq(factoryShiftOverridesTable.factoryId, factoryId),
      gte(factoryShiftOverridesTable.date, weekStart),
      lte(factoryShiftOverridesTable.date, addDaysStr(weekStart, 6)),
    ));
    for (const r of ovRows) {
      const idx = Math.round((new Date(String(r.date) + "T00:00:00").getTime() - new Date(weekStart + "T00:00:00").getTime()) / 86400000);
      const day = DAYS[idx];
      if (day) shiftOverrides[`${day}-${r.shift}`] = { start: r.start, end: r.end };
    }
  }

  // Cells cancelled by the scheduler ("day-shift" keys) — rendered as a banner,
  // excluded from reliability by keeping entries scheduled.
  let cancelledCells: string[] = [];
  if (week && factoryId != null) {
    const cr = await db.select({ day: shiftCancellationsTable.dayOfWeek, shift: shiftCancellationsTable.shift })
      .from(shiftCancellationsTable)
      .where(and(eq(shiftCancellationsTable.weekId, week.id), eq(shiftCancellationsTable.factoryId, factoryId)));
    cancelledCells = cr.map(c => `${c.day}-${c.shift}`);
  }

  // Absence requests for this week → annotate planned chips: who asked off (pending /
  // confirmed) and who is covering for whom (substitute = "вийшов замість X").
  const absenceByWorker: Record<string, { status: string; reason: string | null }> = {};
  const substituteFor: Record<string, string> = {};
  if (week) {
    const reqs = await db.select({
      workerId: absenceRequestsTable.workerId, day: absenceRequestsTable.dayOfWeek, shift: absenceRequestsTable.shift,
      status: absenceRequestsTable.status, reason: absenceRequestsTable.reason, substituteWorkerId: absenceRequestsTable.substituteWorkerId,
    }).from(absenceRequestsTable).where(and(eq(absenceRequestsTable.weekStart, weekStart),
      scopeOf(req) ? workerInScopeSql(scopeOf(req)!, absenceRequestsTable.workerId) : undefined)); // скоуп: відпрошування лише своїх людей
    if (reqs.length) {
      const ids = [...new Set(reqs.flatMap(r => [r.workerId, r.substituteWorkerId].filter((x): x is number => x != null)))];
      const names = await db.select({ id: workersTable.id, name: workersTable.fullName }).from(workersTable).where(inArray(workersTable.id, ids));
      const nameOf = new Map(names.map(n => [n.id, n.name]));
      // Shift-tied requests first; whole-day requests (shift NULL) then mark every
      // shift of the day without overwriting a more specific entry.
      for (const r of reqs) {
        if (r.shift == null) continue;
        absenceByWorker[`${r.workerId}-${r.day}-${r.shift}`] = { status: r.status, reason: r.reason };
        if (r.substituteWorkerId) substituteFor[`${r.substituteWorkerId}-${r.day}-${r.shift}`] = nameOf.get(r.workerId) ?? "?";
      }
      for (const r of reqs) {
        if (r.shift != null) continue;
        for (let s = 1; s <= 6; s++) {
          absenceByWorker[`${r.workerId}-${r.day}-${s}`] ??= { status: r.status, reason: r.reason };
        }
      }
    }
  }

  // примітки профілю людей на сторінці (workerNote/svodniSensitive, як у профілі) — коротко біля імені, повністю в тултипі
  const workerNotes: Record<number, string> = {};
  if (canWorkerNoteReq(req)) {
    const ids = new Set<number>();
    for (const e of entries) if (e.workerId != null) ids.add(e.workerId);
    for (const list of [...Object.values(reserve), ...Object.values(available)]) for (const w of list) ids.add(w.workerId);
    for (const list of Object.values(unplanned)) for (const u of list) if (u.workerId != null) ids.add(u.workerId);
    if (ids.size) {
      const rows = await db.select({ id: workersTable.id, note: workersTable.note }).from(workersTable)
        .where(and(inArray(workersTable.id, [...ids]), isNotNull(workersTable.note)));
      for (const r of rows) if (r.note?.trim()) workerNotes[r.id] = r.note.trim();
    }
  }

  // «!» без умови (зголошення #45, 13.11.2026): дні тижня, на які в людини немає підписаної (працівником) умови
  // на фабрику запису або її фірму — щоб графікова не поставила в графік того, хто ще не підписав. ПОДЕННО (ревʼю
  // codex: умова з неділі не має знімати «!» з Пн–Сб): workerId → дати без умови; запис показує «!» лише на свою
  // дату, резерв/пікер — якщо є хоч один такий день. Подієві документи (zaświadczenie/wypowiedzenie/aneks/zcna)
  // умовою не є. Резерв/вільні — по фабриці запиту; без фабрики — обʼєднання по фабриках записів.
  const noContract: Record<number, string[]> = {};
  {
    const ids = new Set<number>();
    for (const e of entries) ids.add(e.workerId);
    for (const list of [...Object.values(reserve), ...Object.values(available)]) for (const w of list) ids.add(w.workerId);
    if (ids.size) {
      const weekDates = Array.from({ length: 7 }, (_, i) => addDaysStr(weekStart, i));
      const cs = await db.select({ id: contractsTable.id, workerId: contractsTable.workerId, factoryId: contractsTable.factoryId, companyId: contractsTable.companyId, dateFrom: contractsTable.dateFrom, dateTo: contractsTable.dateTo })
        .from(contractsTable).where(and(inArray(contractsTable.workerId, [...ids]), inArray(contractsTable.status, ["worker_signed", "signed"])));
      const { eventContractIds } = await import("../services/contractEndDocs");
      const ev = await eventContractIds(cs.map(c => c.id));
      const facCompany = new Map((await db.select({ id: factoriesTable.id, companyId: factoriesTable.companyId }).from(factoriesTable)).map(f => [f.id, f.companyId]));
      const d10 = (v: unknown) => v == null ? null : String(v).slice(0, 10);
      const byWorker = new Map<number, typeof cs>();
      for (const c of cs) if (!ev.has(c.id)) byWorker.set(c.workerId, [...(byWorker.get(c.workerId) ?? []), c]);
      const coveredOn = (workerId: number, facId: number, date: string) => (byWorker.get(workerId) ?? []).some(c => {
        const from = d10(c.dateFrom), to = d10(c.dateTo);
        if ((from && from > date) || (to && to < date)) return false;
        const cCompany = c.companyId ?? (c.factoryId != null ? facCompany.get(c.factoryId) ?? null : null);
        const fCompany = facCompany.get(facId) ?? null;
        return c.factoryId === facId || (cCompany != null && cCompany === fCompany);
      });
      const mark = (workerId: number, facId: number, dates: string[]) => {
        for (const d of dates) if (!coveredOn(workerId, facId, d)) { const l = (noContract[workerId] ??= []); if (!l.includes(d)) l.push(d); }
      };
      for (const e of entries) mark(e.workerId, e.factoryId, [entryDateStr(weekStart, e.day)]);
      if (factoryId != null) for (const list of [...Object.values(reserve), ...Object.values(available)]) for (const w of list) mark(w.workerId, factoryId, weekDates);
      for (const l of Object.values(noContract)) l.sort();
    }
  }
  // ліміт агенційної праці 18 з 36 місяців (#90): фабрика → працівник → дні тижня, на які ставити вже не можна.
  // Усі люди бази, а не лише резерв: пікер «Додати людину» шукає по всій базі.
  const aptBlocked: Record<number, Record<number, string[]>> = {};
  {
    const ids = new Set<number>(entries.map(e => e.workerId));
    for (const list of [...Object.values(reserve), ...Object.values(available)]) for (const w of list) ids.add(w.workerId);
    if (factoryId != null) for (const w of await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.isActive, true))) ids.add(w.id);
    const blocked = await aptGuard([...ids]);
    const weekDates = Array.from({ length: 7 }, (_, i) => addDaysStr(weekStart, i));
    for (const f of new Set([...(factoryId != null ? [factoryId] : []), ...entries.map(e => e.factoryId)])) for (const id of ids) {
      const dates = weekDates.filter(d => blocked(id, f, d));
      if (dates.length) (aptBlocked[f] ??= {})[id] = dates;
    }
  }

  ok(res, { week: week ? { id: week.id, weekStart: week.weekStart, status: week.status } : null, entries, reserve, available, peopleIds, approved, factory: factoryInfo, assignments, drivers, orders, orderReq, positions, unplanned, absenceByWorker, substituteFor, cancelledCells, shiftOverrides, workerNotes, noContract, aptBlocked });
});

// Link a driver-typed unplanned worker to a real worker from the base.
// Mirrors the boarding flow: the person was on the shift, so an attendance
// entry (status=present) is created unless one already exists.
router.post("/unplanned/:id/link", RW, async (req, res) => {
  const id = Number(req.params.id);
  const workerId = Number(req.body?.workerId);
  if (!Number.isInteger(id) || !Number.isInteger(workerId)) return fail(res, 400, "Невірні дані");
  const [row] = await db.select().from(unplannedWorkersTable).where(eq(unplannedWorkersTable.id, id));
  if (!row) return fail(res, 404, "Запис не знайдено");
  const [worker] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!worker) return fail(res, 404, "Працівника не знайдено");
  await db.update(unplannedWorkersTable).set({ workerId: worker.id, workerName: worker.fullName }).where(eq(unplannedWorkersTable.id, id));
  // людина реально вийшла на цій фабриці → фабрика в профіль додатковою (без питання), офісу — тост
  const [wk] = await db.select({ weekStart: scheduleWeeksTable.weekStart }).from(scheduleWeeksTable).where(eq(scheduleWeeksTable.id, row.weekId));
  const fa = wk ? await (await import("../services/workerFactories")).ensureWorkerFactory(worker.id, row.factoryId, { date: entryDateStr(String(wk.weekStart), row.dayOfWeek), adminId: actingAdminId(req), source: "link" }) : { added: false, brief: null };
  const existing = await db.select({ id: scheduleEntriesTable.id }).from(scheduleEntriesTable)
    .where(and(eq(scheduleEntriesTable.weekId, row.weekId), eq(scheduleEntriesTable.workerId, worker.id),
      eq(scheduleEntriesTable.dayOfWeek, row.dayOfWeek), eq(scheduleEntriesTable.shift, row.shift), eq(scheduleEntriesTable.factoryId, row.factoryId)));
  if (existing.length === 0) {
    await db.insert(scheduleEntriesTable).values({
      weekId: row.weekId, workerId: worker.id, factoryId: row.factoryId,
      dayOfWeek: row.dayOfWeek, shift: row.shift, status: "present", pickedUpBy: row.driverId,
    });
  }
  import("../services/firstWorkDate").then(m => m.ensureFirstWorkDate(worker.id)).catch(() => {}); // перший робочий день
  ok(res, { linked: true, workerName: worker.fullName, factoryAdded: fa.added ? fa.brief?.factoryName ?? null : null });
});

// Move an existing entry to another shift (drag between shifts)
router.patch("/schedule/entry/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const { shift } = req.body ?? {};
  if (!["1", "2", "3", "4", "5", "6"].includes(shift)) return fail(res, 400, "Невірна зміна");
  const [e] = await db.update(scheduleEntriesTable).set({ shift }).where(eq(scheduleEntriesTable.id, id)).returning();
  ok(res, e);
});

// Manually correct attendance (scheduler/owner) — present | absent | scheduled
router.patch("/schedule/entry/:id/status", RW, async (req, res) => {
  const id = Number(req.params.id);
  const status = String((req.body ?? {}).status);
  if (!["present", "absent", "scheduled"].includes(status)) return fail(res, 400, "Невірний статус");
  const patch: any = { status };
  if (status !== "present") patch.pickedUpBy = null; // clearing presence drops the pickup attribution
  const [e] = await db.update(scheduleEntriesTable).set(patch).where(eq(scheduleEntriesTable.id, id)).returning();
  if (!e) return fail(res, 404, "Не знайдено");
  import("../bot/notify").then(m => m.refreshExcelReports()).catch(err => logger.error({ err }, "refreshExcelReports after status edit failed"));
  if (status === "present") import("../services/firstWorkDate").then(m => m.ensureFirstWorkDate(e.workerId)).catch(() => {}); // перший робочий день
  ok(res, e);
});

// Cancel a whole factory shift (day+shift cell). Entries stay "scheduled" so
// reliability ignores them (no-show is not counted for a cancelled shift);
// driver assignments are removed so the run disappears from driver schedules.
// Notifications to workers/drivers are optional (checkboxes in the dialog).
router.post("/schedule/shift-cancel", RW, async (req: AuthedRequest, res) => {
  const { weekStart, factoryId, day, shift, notifyWorkers, notifyDrivers } = req.body ?? {};
  if (!weekStart || !Number.isInteger(factoryId) || !DAYS.includes(day) || !["1", "2", "3", "4", "5", "6"].includes(String(shift))) {
    return fail(res, 400, "Невірні дані");
  }
  const candidates = await db.select().from(scheduleWeeksTable).where(eq(scheduleWeeksTable.weekStart, weekStart)).orderBy(desc(scheduleWeeksTable.id));
  const week = candidates.find(w => w.status === "approved") ?? candidates[0];
  if (!week) return fail(res, 404, "Тиждень не знайдено");
  const [factory] = await db.select().from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!factory) return fail(res, 404, "Фабрику не знайдено");
  const cancelCell = and(eq(shiftCancellationsTable.weekId, week.id), eq(shiftCancellationsTable.factoryId, factoryId), eq(shiftCancellationsTable.dayOfWeek, day as DayOfWeek), eq(shiftCancellationsTable.shift, shift as Shift));
  const assignCell = and(eq(driverShiftAssignmentsTable.weekId, week.id), eq(driverShiftAssignmentsTable.factoryId, factoryId), eq(driverShiftAssignmentsTable.dayOfWeek, day as DayOfWeek), eq(driverShiftAssignmentsTable.shift, shift as Shift));
  const entryCell = and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.factoryId, factoryId), eq(scheduleEntriesTable.dayOfWeek, day as DayOfWeek), eq(scheduleEntriesTable.shift, shift as Shift));

  const already = await db.select({ id: shiftCancellationsTable.id }).from(shiftCancellationsTable).where(cancelCell);
  if (already.length === 0) {
    await db.insert(shiftCancellationsTable).values({
      weekId: week.id, factoryId, dayOfWeek: day as DayOfWeek, shift: shift as Shift,
      cancelledBy: req.admin?.name ?? null,
    });
  }

  // Assigned drivers (delivery + pickup) — remember them for the optional heads-up,
  // then drop the assignments: the run must vanish from driver boards/schedules.
  const assignedDrivers = await db
    .select({ telegramId: driversTable.telegramId, name: driversTable.name, language: driversTable.language })
    .from(driverShiftAssignmentsTable)
    .leftJoin(driversTable, eq(driverShiftAssignmentsTable.driverId, driversTable.id))
    .where(assignCell);
  await db.delete(driverShiftAssignmentsTable).where(assignCell);

  // A no-show can't exist on a cancelled shift — roll auto/driver-marked absences back.
  await db.update(scheduleEntriesTable).set({ status: "scheduled", absenceReason: null, pickedUpBy: null })
    .where(and(entryCell, eq(scheduleEntriesTable.status, "absent")));

  // The actual calendar date of this cell (weekStart is Monday).
  const d0 = new Date(weekStart + "T00:00:00");
  d0.setDate(d0.getDate() + DAYS.indexOf(day as DayOfWeek));
  const dateStr = `${String(d0.getDate()).padStart(2, "0")}.${String(d0.getMonth() + 1).padStart(2, "0")}`;

  let workersNotified = 0;
  let driversNotified = 0;
  const { bot } = await import("../bot");
  if (notifyWorkers) {
    const ws = await db
      .select({ telegramId: workersTable.telegramId, language: workersTable.language })
      .from(scheduleEntriesTable)
      .leftJoin(workersTable, eq(scheduleEntriesTable.workerId, workersTable.id))
      .where(entryCell);
    const { t, asLang } = await import("../bot/i18n");
    for (const w of ws) {
      if (!w.telegramId) continue;
      const lang = asLang(w.language);
      try {
        await bot.telegram.sendMessage(w.telegramId, t(lang, "notif.shiftCancelled", { factory: factory.name, date: dateStr, shift: String(shift) }), { parse_mode: "Markdown" });
        workersNotified++;
        await new Promise(r => setTimeout(r, 50));
      } catch { /* worker blocked the bot etc. */ }
    }
  }
  if (notifyDrivers) {
    const { tb, oLang } = await import("../bot/i18n");
    for (const drv of assignedDrivers) {
      if (!drv.telegramId) continue;
      try {
        await bot.telegram.sendMessage(drv.telegramId, tb(oLang(drv.language), "❌ Зміну скасовано: {factory} · {date} · {shift} зміна. Її прибрано з вашого графіку.", { factory: factory.name, date: dateStr, shift: String(shift) }));
        driversNotified++;
        await new Promise(r => setTimeout(r, 50));
      } catch { /* ignore */ }
    }
  }
  logger.info({ weekStart, factoryId, day, shift, workersNotified, driversNotified }, "shift cancelled");
  ok(res, { cancelled: true, workersNotified, driversNotified, driversUnassigned: assignedDrivers.length });
});

// Undo a cancellation. Driver assignments are NOT restored automatically —
// the scheduler re-assigns drivers by hand if the shift is back on.
router.post("/schedule/shift-restore", RW, async (req, res) => {
  const { weekStart, factoryId, day, shift } = req.body ?? {};
  if (!weekStart || !Number.isInteger(factoryId) || !DAYS.includes(day) || !["1", "2", "3", "4", "5", "6"].includes(String(shift))) {
    return fail(res, 400, "Невірні дані");
  }
  const candidates = await db.select().from(scheduleWeeksTable).where(eq(scheduleWeeksTable.weekStart, weekStart)).orderBy(desc(scheduleWeeksTable.id));
  const week = candidates.find(w => w.status === "approved") ?? candidates[0];
  if (!week) return fail(res, 404, "Тиждень не знайдено");
  await db.delete(shiftCancellationsTable).where(and(
    eq(shiftCancellationsTable.weekId, week.id), eq(shiftCancellationsTable.factoryId, factoryId),
    eq(shiftCancellationsTable.dayOfWeek, day as DayOfWeek), eq(shiftCancellationsTable.shift, shift as Shift)));
  ok(res, { restored: true });
});

router.post("/schedule/generate", RW, async (req, res) => {
  const { weekStart, factoryId, augment } = req.body ?? {};
  if (!weekStart) return fail(res, 400, "weekStart обовʼязковий");
  try {
    const result = await generateSchedule(weekStart, factoryId ?? undefined, { augment: !!augment });
    ok(res, result);
  } catch (e) {
    logger.error({ err: e }, "web generate failed");
    fail(res, 500, "Помилка генерації");
  }
});

// Approve a schedule. Scoped to a factory when factoryId is given (default: whole week).
// Email to client is opt-in via sendEmail.
router.post("/schedule/approve", RW, async (req, res) => {
  const { weekStart, factoryId, sendEmail } = req.body ?? {};
  const candidates = await db.select().from(scheduleWeeksTable).where(eq(scheduleWeeksTable.weekStart, weekStart)).orderBy(desc(scheduleWeeksTable.id));
  const week = candidates.find(w => w.status === "approved") ?? candidates[0];
  if (!week) return fail(res, 404, "Тиждень не знайдено");

  // Which factories to approve: one, or all that have entries this week
  let factoryIds: number[];
  if (factoryId != null) factoryIds = [Number(factoryId)];
  else {
    const rows = await db.selectDistinct({ f: scheduleEntriesTable.factoryId }).from(scheduleEntriesTable).where(eq(scheduleEntriesTable.weekId, week.id));
    factoryIds = rows.map(r => r.f);
  }
  if (factoryIds.length === 0) return fail(res, 400, "Немає графіку для затвердження");

  await db.update(scheduleWeeksTable).set({ status: "approved", approvedAt: new Date() }).where(eq(scheduleWeeksTable.id, week.id));

  const messages: string[] = [];
  for (const fId of factoryIds) {
    // record approval (idempotent)
    const exists = await db.select().from(scheduleApprovalsTable).where(and(eq(scheduleApprovalsTable.weekId, week.id), eq(scheduleApprovalsTable.factoryId, fId)));
    if (exists.length === 0) await db.insert(scheduleApprovalsTable).values({ weekId: week.id, factoryId: fId });
    else await db.update(scheduleApprovalsTable).set({ approvedAt: new Date() }).where(eq(scheduleApprovalsTable.id, exists[0]!.id));
    // Drive export (this factory only)
    try { await exportScheduleToDrive(week.id, week.weekStart, fId); } catch (e) { logger.error({ err: e }, "drive export"); messages.push("Drive: помилка"); }
    // optional email
    if (sendEmail) {
      const factory = (await db.select().from(factoriesTable).where(eq(factoriesTable.id, fId)))[0];
      if (factory?.clientEmail) {
        try { const { sendScheduleEmail } = await import("../services/email"); const s = await sendScheduleEmail(fId, week.weekStart); messages.push(`Email (${factory.name}): ${s}`); }
        catch (e) { logger.error({ err: e }, "email"); messages.push(`Email (${factory.name}): помилка`); }
      } else messages.push(`Email (${factory?.name ?? fId}): немає адреси клієнта`);
    }
  }
  messages.unshift("Збережено на Google Drive");
  ok(res, { status: "approved", messages });
});

// Add a worker to a shift (manual edit)
router.post("/schedule/entry", RW, async (req, res) => {
  const { weekStart, workerId, factoryId, day, shift } = req.body ?? {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart))) return fail(res, 400, "Невірні дані");
  // Тиждень: approved ?? останній draft; якщо графіку ще немає взагалі — створюємо
  // draft-рядок, щоб графік можна було зібрати вручну ще до «Згенерувати»
  // (дзеркально призначенню водіїв наперед у PUT /schedule/driver-assignments).
  const week = await ensureWeekRow(String(weekStart));
  // Виповідзення: на дату ≥ дати звільнення (з усіх фабрик або саме з цієї) не ставимо
  // (lib/termination.ts; інцидент 15.09.2026 — Oleksiiuk R. ставився на 17–18.09 після звільнення з 17.09)
  const [wRow] = await db.select({ terminationDate: workersTable.terminationDate, terminationFactoryId: workersTable.terminationFactoryId, isActive: workersTable.isActive })
    .from(workersTable).where(eq(workersTable.id, Number(workerId)));
  if (!wRow) return fail(res, 404, "Працівника не знайдено");
  if (!wRow.isActive) return fail(res, 400, "Працівник звільнений");
  if (terminatedOn(wRow, factoryId, entryDateStr(String(weekStart), String(day)))) return fail(res, 400, `Працівник звільняється з ${String(wRow.terminationDate).slice(0, 10)} — на цю дату ставити не можна`);
  // ліміт агенційної праці 18 з 36 місяців вичерпано (#90)
  if ((await aptGuard([Number(workerId)]))(Number(workerId), Number(factoryId), entryDateStr(String(weekStart), String(day)))) return fail(res, 400, APT_BLOCK_TEXT);
  // Дві зміни в один день на ТІЙ САМІЙ фабриці — дозволено (1+2 тощо), але з
  // попередженням restGapHours, якщо пауза між змінами < MIN_REST_HOURS (веб підсвічує
  // помаранчевим). Дубль тієї ж зміни й зміна на іншій фабриці того дня — блок.
  const workerWeek = await db.select().from(scheduleEntriesTable)
    .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.workerId, workerId)));
  const sameDay = workerWeek.filter(e => e.dayOfWeek === day);
  if (sameDay.some(e => e.factoryId === factoryId && e.shift === shift)) return fail(res, 400, "Працівник уже в цій зміні");
  if (sameDay.some(e => e.factoryId !== factoryId)) return fail(res, 400, "Працівник уже має зміну цього дня на іншій фабриці");
  let restGapHours: number | null = null;
  if (workerWeek.length) {
    const facIds = [...new Set([factoryId, ...workerWeek.map(e => e.factoryId)])];
    const facs = await db.select().from(factoriesTable).where(inArray(factoriesTable.id, facIds));
    const facById = new Map(facs.map(f => [f.id, f]));
    const ov = await loadWeekShiftOverrides(String(weekStart));
    const timeOf = (fid: number, d: string, s: string) =>
      overrideFor(ov, fid, String(weekStart), d, s) ?? factoryShifts(facById.get(fid))[Number(s) - 1];
    const tTime = timeOf(factoryId, String(day), String(shift));
    if (tTime) {
      const { shiftIntervalMin, minRestGapHours, MIN_REST_HOURS } = await import("../services/restGap");
      const others = workerWeek.flatMap(e => {
        const tm = timeOf(e.factoryId, e.dayOfWeek, e.shift);
        return tm ? [shiftIntervalMin(DAYS.indexOf(e.dayOfWeek), tm)] : [];
      });
      const gap = minRestGapHours(shiftIntervalMin(DAYS.indexOf(day), tTime), others);
      if (gap !== null && gap < MIN_REST_HOURS) restGapHours = gap;
    }
  }
  // Клітинка з разовим override часу → фіксуємо його тривалість у hoursOverride,
  // щоб облік годин не взяв дефолтні 8 для зміни поза конфігом фабрики.
  const [cellOv] = await db.select().from(factoryShiftOverridesTable).where(and(
    eq(factoryShiftOverridesTable.factoryId, factoryId),
    eq(factoryShiftOverridesTable.date, entryDateStr(String(weekStart), String(day))),
    eq(factoryShiftOverridesTable.shift, shift),
  ));
  // Чужа фабрика (нема в профілі ні основною, ні додатковою): без підтвердження — 409, веб питає
  // «додати фабрику в профіль і поставити?»; з addFactory — фабрика стає додатковою (потрібна умова)
  // (services/workerFactories.ts, рішення 01.10.2026)
  {
    const { factoryInProfile, ensureWorkerFactory, factoryBrief } = await import("../services/workerFactories");
    const entryDate = entryDateStr(String(weekStart), String(day));
    if (!(await factoryInProfile(Number(workerId), Number(factoryId), entryDate))) {
      if (!req.body?.addFactory) {
        const b = await factoryBrief(Number(factoryId));
        return res.status(409).json({ error: `Фабрики ${b?.factoryName ?? factoryId} немає в профілі працівника`, code: "factory_not_in_profile", factoryName: b?.factoryName ?? null, companyName: b?.companyName ?? null });
      }
      await ensureWorkerFactory(Number(workerId), Number(factoryId), { date: entryDate, adminId: actingAdminId(req), source: "web" });
    }
  }
  const [e] = await db.insert(scheduleEntriesTable).values({
    weekId: week.id, workerId, factoryId, dayOfWeek: day, shift, status: "scheduled",
    hoursOverride: cellOv ? shiftDurationHours(cellOv.start, cellOv.end) : null,
  }).returning();
  ok(res, { ...e, restGapHours });
});

router.delete("/schedule/entry/:id", RW, async (req, res) => {
  await db.delete(scheduleEntriesTable).where(eq(scheduleEntriesTable.id, Number(req.params.id)));
  ok(res, { ok: true });
});

// «Заповнити тиждень як цей день»: людей джерельного дня розставити в ті самі зміни
// вибраних днів тижня. mode=preview — класифікація без запису (ok / noAvail /
// absence / skipped), mode=apply — вставка ok-людей плюс явно підтверджених у force
// ("day-workerId" пари з попереджених). Разовий час зміни джерельної клітинки
// копіюється на цільову дату, якщо там свого нема — інакше зміна поза налаштуванням
// фабрики лишилась би без часу (пуші/борд водія/Excel її не побачили б).
// (Відновлено 11.08.2026: коміт b94e5fe затер цей ендпойнт старою копією файлу.)
router.post("/schedule/copy-day", RW, async (req, res) => {
  const { weekStart, factoryId, sourceDay, targetDays, mode, force } = req.body ?? {};
  const fid = Number(factoryId);
  const tgt: string[] = Array.isArray(targetDays) ? targetDays.map(String) : [];
  const days = DAYS.filter(d => tgt.includes(d) && d !== sourceDay);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart)) || !Number.isInteger(fid)
    || !DAYS.includes(sourceDay) || !days.length || !["preview", "apply"].includes(mode)) {
    return fail(res, 400, "Невірні дані");
  }
  // Same row resolution as GET /schedule: prefer the approved row, else the newest
  const weekCands = await db.select().from(scheduleWeeksTable).where(eq(scheduleWeeksTable.weekStart, weekStart)).orderBy(desc(scheduleWeeksTable.id));
  const week = weekCands.find(w => w.status === "approved") ?? weekCands[0];
  if (!week) return fail(res, 404, "Тиждень не знайдено");

  const src = await db.select({ workerId: scheduleEntriesTable.workerId, shift: scheduleEntriesTable.shift, name: workersTable.fullName })
    .from(scheduleEntriesTable)
    .leftJoin(workersTable, eq(scheduleEntriesTable.workerId, workersTable.id))
    .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.factoryId, fid), eq(scheduleEntriesTable.dayOfWeek, sourceDay)));
  if (!src.length) return fail(res, 400, "У джерельному дні нікого немає");
  // одна людина = одна зміна на день, але про всяк випадок дедуп по працівнику
  const srcByWorker = new Map<number, { workerId: number; shift: Shift; name: string }>();
  for (const e of src) if (!srcByWorker.has(e.workerId)) srcByWorker.set(e.workerId, { workerId: e.workerId, shift: e.shift, name: e.name ?? "—" });
  const people = [...srcByWorker.values()];
  const workerIds = people.map(p => p.workerId);

  const [factory] = await db.select().from(factoriesTable).where(eq(factoriesTable.id, fid));
  const usesAvail = factory?.usesAvailability ?? true;

  // запис будь-якої фабрики того дня блокує (та сама семантика, що POST /schedule/entry)
  const busyRows = await db.select({ workerId: scheduleEntriesTable.workerId, day: scheduleEntriesTable.dayOfWeek })
    .from(scheduleEntriesTable)
    .where(and(eq(scheduleEntriesTable.weekId, week.id), inArray(scheduleEntriesTable.workerId, workerIds), inArray(scheduleEntriesTable.dayOfWeek, days)));
  const busy = new Set(busyRows.map(r => `${r.day}-${r.workerId}`));

  const availRows = !usesAvail ? [] : await db
    .select({ workerId: availabilityTable.workerId, day: availabilityTable.dayOfWeek, shift: availabilityTable.shift })
    .from(availabilityTable)
    .where(and(eq(availabilityTable.weekStart, weekStart), inArray(availabilityTable.workerId, workerIds)));
  const availExact = new Set(availRows.map(r => `${r.day}-${r.shift}-${r.workerId}`));
  const availDay = new Set(availRows.map(r => `${r.day}-${r.workerId}`));

  const cancRows = await db.select({ day: shiftCancellationsTable.dayOfWeek, shift: shiftCancellationsTable.shift })
    .from(shiftCancellationsTable)
    .where(and(eq(shiftCancellationsTable.weekId, week.id), eq(shiftCancellationsTable.factoryId, fid)));
  const cancelledCell = new Set(cancRows.map(r => `${r.day}-${r.shift}`));

  const absRows = await db.select().from(absenceRequestsTable)
    .where(and(eq(absenceRequestsTable.weekStart, weekStart), inArray(absenceRequestsTable.workerId, workerIds), ne(absenceRequestsTable.status, "rejected")));
  const absenceOf = (workerId: number, day: DayOfWeek, shift: Shift) =>
    absRows.find(r => r.workerId === workerId && r.dayOfWeek === day && (r.shift == null || r.shift === shift));

  const ovRows = await db.select().from(factoryShiftOverridesTable).where(and(
    eq(factoryShiftOverridesTable.factoryId, fid),
    gte(factoryShiftOverridesTable.date, String(weekStart)),
    lte(factoryShiftOverridesTable.date, addDaysStr(String(weekStart), 6)),
  ));
  const ovByDateShift = new Map(ovRows.map(r => [`${r.date}-${r.shift}`, { start: r.start, end: r.end }]));

  // виповідзення: на дату ≥ дати звільнення людину не копіюємо (lib/termination.ts)
  const termRows = workerIds.length ? await db.select({ id: workersTable.id, terminationDate: workersTable.terminationDate, terminationFactoryId: workersTable.terminationFactoryId, isActive: workersTable.isActive })
    .from(workersTable).where(inArray(workersTable.id, workerIds)) : [];
  const termById = new Map(termRows.map(r => [r.id, r]));
  const aptBlocked = await aptGuard(workerIds); // ліміт 18 з 36 місяців (#90)

  type PlanPerson = { workerId: number; name: string; shift: Shift; note?: string | null };
  const plan = days.map(day => {
    const okL: PlanPerson[] = [], noAvail: PlanPerson[] = [], absence: PlanPerson[] = [];
    const skipped: (PlanPerson & { reason: "cancelled" | "busy" | "terminated" | "aptLimit" })[] = [];
    const date = entryDateStr(String(weekStart), day);
    for (const p of people) {
      if (cancelledCell.has(`${day}-${p.shift}`)) { skipped.push({ ...p, reason: "cancelled" }); continue; }
      const tw = termById.get(p.workerId);
      if (tw && (!tw.isActive || terminatedOn(tw, fid, date))) { skipped.push({ ...p, reason: "terminated" }); continue; }
      if (aptBlocked(p.workerId, fid, date)) { skipped.push({ ...p, reason: "aptLimit" }); continue; }
      if (busy.has(`${day}-${p.workerId}`)) { skipped.push({ ...p, reason: "busy" }); continue; }
      const ab = absenceOf(p.workerId, day, p.shift);
      if (ab) { absence.push({ ...p, note: ab.reason }); continue; }
      if (!usesAvail || availExact.has(`${day}-${p.shift}-${p.workerId}`)) { okL.push(p); continue; }
      noAvail.push({ ...p, note: availDay.has(`${day}-${p.workerId}`) ? "other_shift" : null });
    }
    return { day, ok: okL, noAvail, absence, skipped };
  });

  if (mode === "preview") return ok(res, { sourceDay, usesAvailability: usesAvail, people: people.length, days: plan });

  const forceSet = new Set((Array.isArray(force) ? force : []).map((f: any) => `${f?.day}-${Number(f?.workerId)}`));
  const srcDate = entryDateStr(String(weekStart), String(sourceDay));
  let created = 0, overridesCopied = 0;
  const perDay: Record<string, number> = {};
  for (const d of plan) {
    const toAdd = [...d.ok, ...[...d.noAvail, ...d.absence].filter(p => forceSet.has(`${d.day}-${p.workerId}`))];
    perDay[d.day] = toAdd.length;
    if (!toAdd.length) continue;
    const date = entryDateStr(String(weekStart), d.day);
    // час клітинки: свій разовий, інакше копія разового часу джерельного дня
    const hoursFor = new Map<Shift, number | null>();
    for (const shift of new Set(toAdd.map(p => p.shift))) {
      let ov = ovByDateShift.get(`${date}-${shift}`) ?? null;
      if (!ov) {
        const srcOv = ovByDateShift.get(`${srcDate}-${shift}`);
        if (srcOv) {
          await db.insert(factoryShiftOverridesTable)
            .values({ factoryId: fid, date, shift, start: srcOv.start, end: srcOv.end })
            .onConflictDoNothing();
          ovByDateShift.set(`${date}-${shift}`, srcOv);
          ov = srcOv;
          overridesCopied++;
        }
      }
      hoursFor.set(shift, ov ? shiftDurationHours(ov.start, ov.end) : null);
    }
    const inserted = await db.insert(scheduleEntriesTable).values(toAdd.map(p => ({
      weekId: week.id, workerId: p.workerId, factoryId: fid, dayOfWeek: d.day, shift: p.shift,
      status: "scheduled" as const, hoursOverride: hoursFor.get(p.shift) ?? null,
    }))).returning({ id: scheduleEntriesTable.id });
    created += inserted.length;
    perDay[d.day] = inserted.length;
  }
  ok(res, { created, overridesCopied, days: perDay });
});

// Очистка графіку фабрики на тижні: видаляє записи змін, що ЩЕ НЕ ПОЧАЛИСЬ
// (час по Варшаві; разові зміни враховано; зміна без відомого часу = майбутня,
// як у сітці). Минулі/поточні зміни лишаються, призначення водіїв не чіпаються —
// перегенерація графіку їх перевикористає.
router.post("/schedule/clear", RW, async (req, res) => {
  const { weekStart, factoryId } = req.body ?? {};
  const fid = Number(factoryId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart)) || !Number.isInteger(fid)) return fail(res, 400, "Невірні дані");
  const week = await resolveWeekRow(String(weekStart));
  if (!week) return ok(res, { cleared: 0, keptStarted: 0 });
  const [factory] = await db.select().from(factoriesTable).where(eq(factoriesTable.id, fid));
  if (!factory) return fail(res, 404, "Фабрику не знайдено");
  const entries = await db.select({ id: scheduleEntriesTable.id, day: scheduleEntriesTable.dayOfWeek, shift: scheduleEntriesTable.shift })
    .from(scheduleEntriesTable)
    .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.factoryId, fid)));
  const ovRows = await db.select().from(factoryShiftOverridesTable).where(and(
    eq(factoryShiftOverridesTable.factoryId, fid),
    gte(factoryShiftOverridesTable.date, String(weekStart)),
    lte(factoryShiftOverridesTable.date, addDaysStr(String(weekStart), 6)),
  ));
  const ovStart = new Map(ovRows.map(r => [`${r.date}-${r.shift}`, r.start]));
  const times = factoryShifts(factory);
  const now = nowWarsaw();
  const nowStr = `${warsawDateStr()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const pad = (t: string) => { const [h, m] = t.split(":"); return `${h!.padStart(2, "0")}:${m}`; };
  const startedIds: number[] = [], futureIds: number[] = [];
  for (const e of entries) {
    const date = entryDateStr(String(weekStart), e.day);
    const start = ovStart.get(`${date}-${e.shift}`) ?? times[Number(e.shift) - 1]?.start;
    (start && `${date} ${pad(start)}` <= nowStr ? startedIds : futureIds).push(e.id);
  }
  if (futureIds.length) await db.delete(scheduleEntriesTable).where(inArray(scheduleEntriesTable.id, futureIds));
  ok(res, { cleared: futureIds.length, keptStarted: startedIds.length });
});

// Разова зміна на конкретний день фабрики: додати зміну поза стандартним набором
// або змінити час наявної зміни лише на цю дату. Люди в зміну додаються звичайним
// POST /schedule/entry — запис у factory_shift_overrides дає їй час скрізь
// (пуші, водійський борд, Excel, лайв).
router.post("/schedule/shift-override", RW, async (req, res) => {
  const { factoryId, date, shift, start, end } = req.body ?? {};
  const isTime = (v: unknown) => typeof v === "string" && /^\d{1,2}:\d{2}$/.test(v);
  if (!Number.isInteger(factoryId) || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))
    || !["1", "2", "3", "4", "5", "6"].includes(String(shift)) || !isTime(start) || !isTime(end)) {
    return fail(res, 400, "Невірні дані");
  }
  const cellWhere = and(
    eq(factoryShiftOverridesTable.factoryId, factoryId),
    eq(factoryShiftOverridesTable.date, String(date)),
    eq(factoryShiftOverridesTable.shift, String(shift) as Shift),
  );
  const [prev] = await db.select().from(factoryShiftOverridesTable).where(cellWhere);
  const [row] = await db.insert(factoryShiftOverridesTable)
    .values({ factoryId, date: String(date), shift: String(shift) as Shift, start, end })
    .onConflictDoUpdate({
      target: [factoryShiftOverridesTable.factoryId, factoryShiftOverridesTable.date, factoryShiftOverridesTable.shift],
      set: { start, end },
    })
    .returning();
  // Години обліку/фінансів рахуються з hoursOverride ?? конфіг фабрики — для зміни
  // поза конфігом це дефолтні 8. Проставляємо фактичну тривалість override-а явкам
  // клітинки (не чіпаючи ручні корекції: лише NULL або значення попереднього override).
  const dur = shiftDurationHours(start, end);
  const cell = await entryCellForDate(factoryId, String(date), String(shift) as Shift);
  if (cell) {
    const prevDur = prev ? shiftDurationHours(prev.start, prev.end) : null;
    await db.update(scheduleEntriesTable).set({ hoursOverride: dur }).where(and(
      cell,
      prevDur == null
        ? isNull(scheduleEntriesTable.hoursOverride)
        : sql`(${scheduleEntriesTable.hoursOverride} IS NULL OR ${scheduleEntriesTable.hoursOverride} = ${prevDur})`,
    ));
  }
  ok(res, row);
});

router.delete("/schedule/shift-override", RW, async (req, res) => {
  const factoryId = Number(req.query.factoryId);
  const date = String(req.query.date);
  const shift = String(req.query.shift);
  if (!Number.isInteger(factoryId) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !["1", "2", "3", "4", "5", "6"].includes(shift)) {
    return fail(res, 400, "Невірні дані");
  }
  const [prev] = await db.select().from(factoryShiftOverridesTable).where(and(
    eq(factoryShiftOverridesTable.factoryId, factoryId),
    eq(factoryShiftOverridesTable.date, date),
    eq(factoryShiftOverridesTable.shift, shift as Shift),
  ));
  if (prev) {
    await db.delete(factoryShiftOverridesTable).where(eq(factoryShiftOverridesTable.id, prev.id));
    // Прибираємо проставлену override-ом тривалість (ручні корекції не чіпаємо)
    const cell = await entryCellForDate(factoryId, date, shift as Shift);
    if (cell) {
      await db.update(scheduleEntriesTable).set({ hoursOverride: null })
        .where(and(cell, eq(scheduleEntriesTable.hoursOverride, shiftDurationHours(prev.start, prev.end))));
    }
  }
  ok(res, { ok: true });
});

// Умова «явки клітинки дата+зміна фабрики» (усі week-рядки цього понеділка).
async function entryCellForDate(factoryId: number, date: string, shift: Shift) {
  const d = new Date(date + "T00:00:00");
  const dayIdx = (d.getDay() + 6) % 7;
  const monday = addDaysStr(date, -dayIdx);
  const dayName = DAYS[dayIdx]!;
  const weekRows = await db.select({ id: scheduleWeeksTable.id }).from(scheduleWeeksTable)
    .where(eq(scheduleWeeksTable.weekStart, monday));
  if (!weekRows.length) return null;
  return and(
    inArray(scheduleEntriesTable.weekId, weekRows.map(w => w.id)),
    eq(scheduleEntriesTable.factoryId, factoryId),
    eq(scheduleEntriesTable.dayOfWeek, dayName),
    eq(scheduleEntriesTable.shift, shift),
  );
}

// Download the Excel for one factory's week
router.get("/schedule/excel", RW, async (req, res) => {
  const weekStart = String(req.query.weekStart);
  const factoryId = Number(req.query.factoryId);
  const dayRaw = req.query.day ? String(req.query.day) : null;         // optional single-day download
  const day = dayRaw && (DAYS as string[]).includes(dayRaw) ? dayRaw : null;
  if (!weekStart || !factoryId) return fail(res, 400, "weekStart та factoryId обовʼязкові");
  const candidates = await db.select().from(scheduleWeeksTable).where(eq(scheduleWeeksTable.weekStart, weekStart)).orderBy(desc(scheduleWeeksTable.id));
  const week = candidates.find(w => w.status === "approved") ?? candidates[0];
  if (!week) return fail(res, 404, "Графік не знайдено");
  const { buildScheduleExcelBuffer } = await import("../services/drive");
  const out = await buildScheduleExcelBuffer(week.id, factoryId, day);
  if (!out) return fail(res, 404, "Не вдалося сформувати файл");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(out.fileName)}"`);
  res.send(out.buffer);
});

// Email the schedule to the factory's client — whole week, or a single day when `day` is given
router.post("/schedule/email", RW, async (req, res) => {
  const { weekStart, factoryId, day: dayRaw } = req.body ?? {};
  if (!weekStart || !factoryId) return fail(res, 400, "weekStart та factoryId обовʼязкові");
  const day = dayRaw && (DAYS as string[]).includes(dayRaw) ? dayRaw : null;
  try {
    const { sendScheduleEmail } = await import("../services/email");
    const message = await sendScheduleEmail(Number(factoryId), String(weekStart), day);
    ok(res, { message });
  } catch (e) {
    logger.error({ err: e }, "schedule email");
    fail(res, 500, "Помилка надсилання email");
  }
});

// Email templates — глобальний список шаблонів листа з графіком (таблиця email_templates).
// Кожен отримувач фабрики може мати свій; isDefault — для отримувачів без шаблону.
// Адмін з доступом по містах править лише СВОЇ не стандартні шаблони (lib/scope.ts `ownEmailTemplate`);
// `editable` — та сама умова для інтерфейсу.
router.get("/email-templates", RW, async (req, res) => {
  const { listEmailTemplates, SCHEDULE_EMAIL_DEFAULTS } = await import("../services/email");
  const a = (req as AuthedRequest).admin!, me = a.adminId;
  const ownOnly = !!scopeOf(req), canOwn = a.pages.includes("/settings");
  const templates = (await listEmailTemplates()).map(tp => ({ ...tp, mine: tp.createdByAdminId === me, editable: !ownOnly || (canOwn && tp.createdByAdminId === me && !tp.isDefault) }));
  ok(res, { templates, defaults: SCHEDULE_EMAIL_DEFAULTS });
});

// Умова рядка для зміни/видалення: скоуп-адмін — лише свій не стандартний шаблон. Те саме звіряє scopeGate
// (`ownEmailTemplate`), але умова в самому запиті закриває гонку з «зробити стандартним» (ревʼю codex 07.12.2026).
const templateWriteCond = (req: any, id: number) => scopeOf(req)
  ? and(eq(emailTemplatesTable.id, id), eq(emailTemplatesTable.createdByAdminId, (req as AuthedRequest).admin!.adminId), eq(emailTemplatesTable.isDefault, false))
  : eq(emailTemplatesTable.id, id);

type TemplateInput = { name: string; subject: string; body: string };
// null = невалідно (причина у другому елементі)
const cleanTemplateBody = (b: any): [TemplateInput | null, string] => {
  const name = String(b?.name ?? "").trim();
  const subject = String(b?.subject ?? "").trim();
  const body = String(b?.body ?? "").trim();
  if (!name) return [null, "Вкажіть назву шаблону"];
  if (!subject || !body) return [null, "Тема і текст листа обовʼязкові"];
  return [{ name: name.slice(0, 80), subject, body }, ""];
};

router.post("/email-templates", RW, async (req, res) => {
  const [c, err] = cleanTemplateBody(req.body);
  if (!c) return fail(res, 400, err);
  await (await import("../services/email")).ensureDefaultTemplate();
  const [row] = await db.insert(emailTemplatesTable).values({ ...c, createdByAdminId: (req as AuthedRequest).admin!.adminId }).returning();
  ok(res, row);
});

router.put("/email-templates/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const [c, err] = cleanTemplateBody(req.body);
  if (!c) return fail(res, 400, err);
  const [row] = await db.update(emailTemplatesTable).set({ ...c, updatedAt: new Date() })
    .where(templateWriteCond(req, id)).returning();
  if (!row) return fail(res, 404, "Не знайдено");
  ok(res, row);
});

// Зробити стандартним (рівно один isDefault)
router.post("/email-templates/:id/default", RW, async (req, res) => {
  const id = Number(req.params.id);
  const exists = (await db.select({ id: emailTemplatesTable.id }).from(emailTemplatesTable).where(eq(emailTemplatesTable.id, id)))[0];
  if (!exists) return fail(res, 404, "Не знайдено");
  await db.transaction(async (tx) => {
    await tx.update(emailTemplatesTable).set({ isDefault: false });
    await tx.update(emailTemplatesTable).set({ isDefault: true }).where(eq(emailTemplatesTable.id, id));
  });
  ok(res, {});
});

// Видалити (не стандартний; отримувачі з цим шаблоном переходять на стандартний через ON DELETE SET NULL)
router.delete("/email-templates/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const row = (await db.select().from(emailTemplatesTable).where(eq(emailTemplatesTable.id, id)))[0];
  if (!row) return fail(res, 404, "Не знайдено");
  if (row.isDefault) return fail(res, 400, "Стандартний шаблон видалити не можна — спершу зробіть стандартним інший");
  const gone = await db.delete(emailTemplatesTable).where(and(templateWriteCond(req, id), eq(emailTemplatesTable.isDefault, false))).returning({ id: emailTemplatesTable.id });
  if (!gone.length) return fail(res, 409, "Шаблон щойно змінили — оновіть сторінку");
  ok(res, {});
});

// Send the factory's schedule to its workers + head driver via Telegram
router.post("/schedule/notify", RW, async (req, res) => {
  const { weekStart, factoryId, day } = req.body ?? {};
  if (!weekStart || !factoryId) return fail(res, 400, "weekStart та factoryId обовʼязкові");
  const candidates = await db.select().from(scheduleWeeksTable).where(eq(scheduleWeeksTable.weekStart, weekStart)).orderBy(desc(scheduleWeeksTable.id));
  const week = candidates.find(w => w.status === "approved") ?? candidates[0];
  if (!week) return fail(res, 404, "Графік не знайдено");
  const dayCode = day && DAYS.includes(day) ? (day as DayOfWeek) : undefined;
  try {
    const { notifyFactorySchedule } = await import("../bot/notify");
    const result = await notifyFactorySchedule(week.id, week.weekStart, Number(factoryId), dayCode);
    // Mark these entries as sent — workers only see sent days in their bot schedule.
    await db.update(scheduleEntriesTable).set({ sentAt: new Date() }).where(and(
      eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.factoryId, Number(factoryId)),
      ...(dayCode ? [eq(scheduleEntriesTable.dayOfWeek, dayCode)] : []),
    ));
    ok(res, result);
  } catch (e) {
    logger.error({ err: e }, "notifyFactorySchedule failed");
    fail(res, 500, "Помилка розсилки");
  }
});

// ─── Drive link ─────────────────────────────────────────────────────────────
router.get("/drive/link", async (_req, res) => {
  ok(res, { link: await getDriveFolderLink() });
});

// ─── Reports / Google Drive links ──────────────────────────────────────────────
async function settingVal(key: string): Promise<string | null> {
  const r = await db.select().from(settingsTable).where(eq(settingsTable.key, key));
  return r[0]?.value ?? null;
}
const folderLink = (id: string | null) => id ? `https://drive.google.com/drive/folders/${id}` : null;
const fileLink = (id: string | null) => id ? `https://drive.google.com/file/d/${id}/view` : null;

router.get("/reports", RW, async (_req, res) => {
  const [root, sched, hours, trips, reports] = await Promise.all([
    settingVal("drive_root_folder_id"), settingVal("drive_schedules_folder_id"),
    settingVal("drive_hours_folder_id"), settingVal("drive_trips_folder_id"), settingVal("drive_reports_folder_id"),
  ]);
  // Per-week schedule Excel files (settings key: schedule_file_{weekId}_{factoryId})
  const allSettings = await db.select().from(settingsTable);
  const weeks = await db.select().from(scheduleWeeksTable);
  const factories = await db.select().from(factoriesTable);
  const wkById = new Map<number, typeof weeks[number]>(weeks.map(w => [w.id, w]));
  const facById = new Map<number, typeof factories[number]>(factories.map(f => [f.id, f]));
  const scheduleFiles = allSettings
    .filter(s => s.key.startsWith("schedule_file_"))
    .map(s => {
      const [, , weekId, factoryId] = s.key.split("_");
      const wk = wkById.get(Number(weekId));
      return {
        week: wk ? formatWeekStart(wk.weekStart) : weekId,
        weekStart: wk?.weekStart ?? "",
        factory: facById.get(Number(factoryId))?.name ?? factoryId,
        link: fileLink(s.value),
      };
    })
    .sort((a, b) => String(b.weekStart).localeCompare(String(a.weekStart)));
  ok(res, {
    folders: {
      root: folderLink(root), schedules: folderLink(sched),
      hours: folderLink(hours), trips: folderLink(trips), reports: folderLink(reports),
    },
    scheduleFiles,
  });
});

// ─── Reliability: per-worker attendance for a month ─────────────────────────────
router.get("/reliability", RW, async (req, res) => {
  const month = String(req.query.month || new Date().toISOString().slice(0, 7)); // YYYY-MM
  const [y, m] = month.split("-").map(Number);
  const monthStart = `${month}-01`;
  const monthEnd = m! === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, "0")}-01`; // first day of next month (tz-safe)
  const rows = await db
    .select({
      workerId: scheduleEntriesTable.workerId, name: workersTable.fullName, code: workersTable.workerCode,
      factoryName: factoriesTable.name, status: scheduleEntriesTable.status, reason: scheduleEntriesTable.absenceReason,
      day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart,
    })
    .from(scheduleEntriesTable)
    .leftJoin(workersTable, eq(scheduleEntriesTable.workerId, workersTable.id))
    .leftJoin(factoriesTable, eq(scheduleEntriesTable.factoryId, factoriesTable.id))
    .leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(eq(scheduleWeeksTable.status, "approved"), gte(scheduleWeeksTable.weekStart, weekFromForMonth(monthStart)), lt(scheduleWeeksTable.weekStart, monthEnd),
      scopeOf(req) ? factoryInScopeSql(scopeOf(req)!, scheduleEntriesTable.factoryId) : undefined)); // скоуп: зміни лише своїх фабрик
  const byWorker = new Map<number, any>();
  for (const r of rows) {
    if (!r.workerId) continue;
    const date = entryDateStr(String(r.weekStart), r.day);
    if (date < monthStart || date >= monthEnd) continue; // day falls outside the queried month
    if (!byWorker.has(r.workerId)) byWorker.set(r.workerId, { workerId: r.workerId, name: r.name, code: r.code, factory: r.factoryName, present: 0, absent: 0, cancelled: 0, scheduled: 0 });
    const s = byWorker.get(r.workerId);
    if (r.status === "present") s.present++;
    else if (r.status === "absent") { r.reason ? s.cancelled++ : s.absent++; }
    else s.scheduled++;
  }
  const list = [...byWorker.values()].map(s => {
    const done = s.present + s.absent + s.cancelled;
    s.rate = done > 0 ? Math.round((s.present / done) * 100) : null;
    s.shifts = s.present;
    s.hours = s.present * 8;
    return s;
  }).sort((a, b) => (a.rate ?? 101) - (b.rate ?? 101) || b.absent - a.absent);
  ok(res, { month, workers: list });
});

// ─── Driver trips for a month ───────────────────────────────────────────────────
router.get("/trips", async (req, res) => {
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const [y, m] = month.split("-").map(Number);
  const monthStart = `${month}-01`;
  const monthEnd = m! === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, "0")}-01`; // first day of next month (tz-safe)
  const rows = await db
    .select({
      driverId: driverTripsTable.driverId, name: driversTable.name, vehicle: driversTable.vehicle,
      lateP: driverTripsTable.lateToPickup, lateF: driverTripsTable.lateToFactory,
    })
    .from(driverTripsTable)
    .leftJoin(driversTable, eq(driverTripsTable.driverId, driversTable.id))
    .where(and(gte(driverTripsTable.tripDate, monthStart), lt(driverTripsTable.tripDate, monthEnd)));
  const byDriver = new Map<number, any>();
  for (const r of rows) {
    if (!r.driverId) continue;
    if (!byDriver.has(r.driverId)) byDriver.set(r.driverId, { driverId: r.driverId, name: r.name, vehicle: r.vehicle, total: 0, latePickup: 0, lateFactory: 0 });
    const s = byDriver.get(r.driverId);
    s.total++; if (r.lateP) s.latePickup++; if (r.lateF) s.lateFactory++;
  }
  ok(res, { month, drivers: [...byDriver.values()].sort((a, b) => b.total - a.total) });
});

// ─── Mileage report (driver workdays with odometer readings) ────────────────────
// Any authed role may read (the head driver's web role sees all drivers).
router.get("/mileage", async (req, res) => {
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const [y, m] = month.split("-").map(Number);
  const monthStart = `${month}-01`;
  const monthEnd = m! === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, "0")}-01`; // first day of next month (tz-safe)
  const rows = await db
    .select({
      id: driverWorkdaysTable.id,
      driverId: driverWorkdaysTable.driverId, name: driversTable.name, vehicle: driversTable.vehicle,
      workDate: driverWorkdaysTable.workDate, startedAt: driverWorkdaysTable.startedAt, endedAt: driverWorkdaysTable.endedAt,
      odoStart: driverWorkdaysTable.odometerStart, odoEnd: driverWorkdaysTable.odometerEnd,
      vehiclePlate: vehiclesTable.plate, manualFactoryId: driverWorkdaysTable.factoryId,
    })
    .from(driverWorkdaysTable)
    .leftJoin(driversTable, eq(driverWorkdaysTable.driverId, driversTable.id))
    .leftJoin(vehiclesTable, eq(driverWorkdaysTable.vehicleId, vehiclesTable.id))
    .where(and(gte(driverWorkdaysTable.workDate, monthStart), lt(driverWorkdaysTable.workDate, monthEnd)))
    .orderBy(driverWorkdaysTable.workDate, driverWorkdaysTable.id);
  // Which factories the driver went to that day: planned assignments (delivery /
  // pickup) ∪ actual trip tracking. A workday is one row per driver per date, so
  // several factories collapse into one list; the week straddling the month
  // boundary is resolved per real date (entryDateStr), not by the week's Monday.
  type DayFactory = { factoryId: number; name: string; shift: string; kind: string; at: Date | null; m?: number | null };
  const factoriesByDay = new Map<string, DayFactory[]>(); // `${driverId}|${date}`
  // The day before the month is loaded too: its overnight-shift pickups roll over to the 1st.
  const fromDate = addDaysStr(monthStart, -1);
  const addFactory = (driverId: number, date: string, f: DayFactory) => {
    if (date < fromDate || date >= monthEnd) return;
    const key = `${driverId}|${date}`;
    const list = factoriesByDay.get(key) ?? [];
    const dup = list.find(x => x.factoryId === f.factoryId && x.shift === f.shift && x.kind === f.kind);
    if (dup) { dup.at ??= f.at; return; } // the tracked trip refines the planned row with a real timestamp
    list.push(f);
    factoriesByDay.set(key, list);
  };
  const assigns = await db
    .select({
      driverId: driverShiftAssignmentsTable.driverId, factoryId: driverShiftAssignmentsTable.factoryId, name: factoriesTable.name,
      day: driverShiftAssignmentsTable.dayOfWeek, shift: driverShiftAssignmentsTable.shift, kind: driverShiftAssignmentsTable.kind,
      weekStart: scheduleWeeksTable.weekStart,
    })
    .from(driverShiftAssignmentsTable)
    .innerJoin(scheduleWeeksTable, eq(driverShiftAssignmentsTable.weekId, scheduleWeeksTable.id))
    .leftJoin(factoriesTable, eq(driverShiftAssignmentsTable.factoryId, factoriesTable.id))
    .where(and(gte(scheduleWeeksTable.weekStart, weekFromForMonth(fromDate)), lt(scheduleWeeksTable.weekStart, monthEnd)));
  for (const a of assigns) addFactory(a.driverId, entryDateStr(String(a.weekStart), a.day), { factoryId: a.factoryId, name: a.name ?? "—", shift: a.shift, kind: a.kind, at: null });
  const trips = await db
    .select({
      driverId: driverTripsTable.driverId, factoryId: driverTripsTable.factoryId, name: factoriesTable.name, shift: driverTripsTable.shift,
      tripDate: driverTripsTable.tripDate, pickupAt: driverTripsTable.pickupStartedAt,
    })
    .from(driverTripsTable)
    .leftJoin(factoriesTable, eq(driverTripsTable.factoryId, factoriesTable.id))
    .where(and(gte(driverTripsTable.tripDate, fromDate), lt(driverTripsTable.tripDate, monthEnd)));
  for (const tr of trips) addFactory(tr.driverId, String(tr.tripDate), { factoryId: tr.factoryId, name: tr.name ?? "—", shift: tr.shift, kind: "delivery", at: tr.pickupAt });

  // A driver may open several workdays on one date (morning run, afternoon run…).
  // Then each trip goes to the workday whose leave→return window covers the moment
  // of the trip: real pickup timestamp when tracked, else the shift's start
  // (delivery) / end (pickup) from the factory settings + one-off overrides.
  // Everything is measured in Warsaw wall-clock minutes from the workday's midnight.
  // Wall-clock minutes (not elapsed ms — on a DST switch day those differ by an hour
  // and would no longer be comparable with the factory's "HH:MM" shift times).
  const wallFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const minutesRel = (ts: Date, date: string) => {
    const part = Object.fromEntries(wallFmt.formatToParts(new Date(ts)).map(x => [x.type, Number(x.value)]));
    const dayDiff = Math.round((Date.UTC(part.year!, part.month! - 1, part.day!) - Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))) / 86_400_000);
    return dayDiff * 24 * 60 + part.hour! * 60 + part.minute!;
  };
  const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
  const facIds = new Set<number>(), facDates = new Set<string>();
  for (const [key, list] of factoriesByDay) { facDates.add(key.split("|")[1]!); for (const f of list) facIds.add(f.factoryId); }
  for (const r of rows) if (r.manualFactoryId != null) facIds.add(r.manualFactoryId);
  const facById = new Map(facIds.size
    ? (await db.select({ id: factoriesTable.id, name: factoriesTable.name, shifts: factoriesTable.shifts, shift1Start: factoriesTable.shift1Start, shift2Start: factoriesTable.shift2Start, shift3Start: factoriesTable.shift3Start })
        .from(factoriesTable).where(inArray(factoriesTable.id, [...facIds]))).map(f => [f.id, f] as const)
    : []);
  const ov = await loadDatesShiftOverrides([...facDates]);
  const momentOf = (f: DayFactory, date: string): number | null => {
    if (f.m !== undefined) return f.m;
    if (f.at) return minutesRel(f.at, date);
    const st = ov.get(shiftOverrideKey(f.factoryId, date, f.shift)) ?? factoryShifts(facById.get(f.factoryId))[Number(f.shift) - 1];
    if (!st) return null;
    if (f.kind !== "pickup") return toMin(st.start);
    return toMin(st.end) + (toMin(st.end) <= toMin(st.start) ? 24 * 60 : 0); // overnight shift ends next day
  };
  // A pickup from an overnight shift (22:00–06:00) happens the NEXT morning, but its
  // assignment row lives on the day the shift started — move it to the next date so
  // it lands in that morning's workday (moment frozen relative to the new date).
  // Two passes: first detach every rolling pickup (so a pickup moved onto a date does
  // not collide with that date's own still-unmoved pickup of the same shift), then attach.
  const moved: { driverId: number; date: string; f: DayFactory }[] = [];
  for (const [key, list] of factoriesByDay) {
    const [driverId, date] = key.split("|") as [string, string];
    for (const f of list.filter(x => x.kind === "pickup" && !x.at)) {
      const m = momentOf(f, date);
      if (m == null || m < 24 * 60) continue;
      list.splice(list.indexOf(f), 1);
      moved.push({ driverId: Number(driverId), date: addDaysStr(date, 1), f: { ...f, m: m - 24 * 60 } });
    }
  }
  for (const x of moved) addFactory(x.driverId, x.date, x.f);
  for (const [key, list] of factoriesByDay) if (!list.length || key.split("|")[1]! < monthStart) factoriesByDay.delete(key);
  const stripAt = ({ at: _at, m: _m, ...rest }: DayFactory) => rest;
  const rowsByDay = new Map<string, typeof rows>();
  for (const r of rows) { const k = `${r.driverId}|${r.workDate}`; rowsByDay.set(k, [...(rowsByDay.get(k) ?? []), r]); }
  // Planned trips are attributed among the day's workdays; a workday whose factory
  // the driver picked by hand (off-plan run) stays out of that attribution as long
  // as the day has other rows to carry the plan.
  const factoriesFor = (r: (typeof rows)[number]) => {
    const key = `${r.driverId}|${r.workDate}`;
    const all = factoriesByDay.get(key) ?? [];
    const dayRows = rowsByDay.get(key) ?? [r];
    const planRows = dayRows.filter(w => w.manualFactoryId == null);
    const siblings = planRows.length ? planRows : dayRows;
    const manual = r.manualFactoryId != null
      ? [{ factoryId: r.manualFactoryId, name: facById.get(r.manualFactoryId)?.name ?? "—", shift: "", kind: "manual" }]
      : [];
    if (!siblings.some(w => w.id === r.id)) return manual;
    const picked = siblings.length <= 1 ? all : all.filter(f => {
      const m = momentOf(f, String(r.workDate));
      if (m == null) return siblings[0]!.id === r.id; // unknown shift time → first workday of the day
      // distance from the trip moment to each workday's window; 0 = inside
      const dist = (w: (typeof rows)[number]) => {
        const s = minutesRel(w.startedAt, String(r.workDate));
        const e = w.endedAt ? minutesRel(w.endedAt, String(r.workDate)) : Number.POSITIVE_INFINITY;
        return m < s ? s - m : m > e ? m - e : 0;
      };
      const best = siblings.reduce((a, b) => (dist(b) < dist(a) ? b : a));
      return best.id === r.id;
    });
    return [...manual, ...picked.map(stripAt).sort((a, b) => a.shift.localeCompare(b.shift) || a.name.localeCompare(b.name))];
  };
  const byDriver = new Map<number, any>();
  for (const r of rows) {
    if (!byDriver.has(r.driverId)) byDriver.set(r.driverId, { driverId: r.driverId, name: r.name, vehicle: r.vehicle, days: [], totalKm: 0, closedShifts: 0 });
    const s = byDriver.get(r.driverId);
    const km = r.odoEnd != null ? r.odoEnd - r.odoStart : null; // open workday → km unknown yet
    s.days.push({ id: r.id, date: r.workDate, startedAt: r.startedAt, endedAt: r.endedAt, odoStart: r.odoStart, odoEnd: r.odoEnd, km, vehiclePlate: r.vehiclePlate, manualFactoryId: r.manualFactoryId, factories: factoriesFor(r) });
    if (km != null) { s.totalKm += km; s.closedShifts++; }
  }
  const drivers = [...byDriver.values()].map(d => ({ ...d, avgKm: d.closedShifts ? Math.round(d.totalKm / d.closedShifts) : null }));
  ok(res, { month, drivers: drivers.sort((a, b) => a.name.localeCompare(b.name)) });
});

// Fix odometer readings of a driver workday (admin or head driver from the web;
// drivers themselves have a 24h window in the bot).
router.patch("/driver-workdays/:id", DRIVER_RW, async (req, res) => {
  const id = Number(req.params.id);
  const wd = (await db.select().from(driverWorkdaysTable).where(eq(driverWorkdaysTable.id, id)))[0];
  if (!wd) return fail(res, 404, "Запис не знайдено");
  const parseKm = (v: unknown) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 3_000_000 ? n : null;
  };
  const patch: { odometerStart?: number; odometerEnd?: number; factoryId?: number | null } = {};
  // Factory of an off-plan run (null clears it) — same field the driver picks in the bot.
  if (req.body?.factoryId !== undefined) {
    if (req.body.factoryId === null || req.body.factoryId === "" || req.body.factoryId === 0) patch.factoryId = null;
    else {
      const fid = Number(req.body.factoryId);
      const fac = Number.isInteger(fid) ? (await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.id, fid)))[0] : undefined;
      if (!fac) return fail(res, 400, "Фабрику не знайдено");
      patch.factoryId = fid;
    }
  }
  if (req.body?.odometerStart !== undefined) {
    const n = parseKm(req.body.odometerStart);
    if (n == null) return fail(res, 400, "Пробіг має бути цілим числом у км");
    patch.odometerStart = n;
  }
  if (req.body?.odometerEnd !== undefined) {
    if (!wd.endedAt) return fail(res, 400, "Зміна ще відкрита — кінцевий пробіг редагувати не можна");
    const n = parseKm(req.body.odometerEnd);
    if (n == null) return fail(res, 400, "Пробіг має бути цілим числом у км");
    patch.odometerEnd = n;
  }
  if (!Object.keys(patch).length) return fail(res, 400, "Немає полів для оновлення");
  const start = patch.odometerStart ?? wd.odometerStart;
  const end = patch.odometerEnd ?? wd.odometerEnd;
  if (end != null && end < start) return fail(res, 400, "Кінцевий пробіг не може бути меншим за початковий");
  const [row] = await db.update(driverWorkdaysTable).set(patch).where(eq(driverWorkdaysTable.id, id)).returning();
  ok(res, row);
});

// ─── Hours worked per worker for a month (payroll view, from approved schedule) ──
// ─── Hours disputes (worker-reported corrections) ──────────────────────────────
router.get("/hours-reports", RW, async (req, res) => {
  const rows = await db
    .select({
      id: hoursDisputesTable.id, workerId: hoursDisputesTable.workerId, message: hoursDisputesTable.message,
      month: hoursDisputesTable.month, items: hoursDisputesTable.items,
      hasPhoto: hoursDisputesTable.photoFileId, status: hoursDisputesTable.status,
      createdAt: hoursDisputesTable.createdAt, resolvedAt: hoursDisputesTable.resolvedAt,
      workerName: workersTable.fullName, factoryName: factoriesTable.name,
    })
    .from(hoursDisputesTable)
    .leftJoin(workersTable, eq(hoursDisputesTable.workerId, workersTable.id))
    .leftJoin(factoriesTable, eq(workersTable.factoryId, factoriesTable.id))
    .where(scopeOf(req) ? workerInScopeSql(scopeOf(req)!, hoursDisputesTable.workerId) : undefined) // скоуп: лише свої люди
    .orderBy(desc(hoursDisputesTable.id));
  ok(res, rows.map(r => ({ ...r, hasPhoto: !!r.hasPhoto, items: r.items ?? [] })));
});

// Tell the worker which of their proposed corrections were accepted / not.
async function notifyWorkerDisputeResult(disputeId: number) {
  const d = (await db.select().from(hoursDisputesTable).where(eq(hoursDisputesTable.id, disputeId)))[0];
  if (!d) return;
  const w = (await db.select({ tid: workersTable.telegramId, language: workersTable.language }).from(workersTable).where(eq(workersTable.id, d.workerId)))[0];
  if (!w?.tid) return;
  const { t, asLang } = await import("../bot/i18n");
  const lang = asLang(w.language);
  const items = (d.items ?? []) as any[];
  const label = (it: any) => it.kind === "add" ? t(lang, "notif.dispAdd", { date: it.date, shift: it.shift })
    : it.kind === "remove" ? t(lang, "notif.dispRemove", { date: it.date, shift: it.shift })
    : t(lang, "notif.dispChange", { date: it.date, shift: it.shift, hours: it.hours ?? "?" });
  const lines = items.map(it => `${it.applied ? t(lang, "notif.dispYes") : t(lang, "notif.dispNo")}: ${label(it)}`).join("\n");
  try {
    const { bot } = await import("../bot");
    await bot.telegram.sendMessage(w.tid, t(lang, "notif.dispHdr", { lines }), { parse_mode: "Markdown" });
  } catch (e) { logger.error({ err: e }, "notify worker dispute result failed"); }
}

router.post("/hours-reports/:id/resolve", RW, async (req, res) => {
  const id = Number(req.params.id);
  const resolved = req.body?.resolved !== false;
  const [r] = await db.update(hoursDisputesTable)
    .set({ status: resolved ? "resolved" : "new", resolvedAt: resolved ? new Date() : null })
    .where(eq(hoursDisputesTable.id, id)).returning();
  if (resolved) notifyWorkerDisputeResult(id).catch(() => {});
  ok(res, r);
});

router.delete("/hours-reports/:id", RW, async (req, res) => {
  await db.delete(hoursDisputesTable).where(eq(hoursDisputesTable.id, Number(req.params.id)));
  ok(res, { ok: true });
});

// Stream the attached photo via the bot (keeps the bot token server-side).
router.get("/hours-reports/:id/photo", RW, async (req, res) => {
  const d = (await db.select().from(hoursDisputesTable).where(eq(hoursDisputesTable.id, Number(req.params.id))))[0];
  if (!d?.photoFileId) return fail(res, 404, "Немає фото");
  try {
    const { bot } = await import("../bot");
    const link = await bot.telegram.getFileLink(d.photoFileId);
    const r = await fetch(link.href);
    if (!r.ok) return fail(res, 502, "Не вдалося завантажити фото");
    res.setHeader("Content-Type", r.headers.get("content-type") ?? "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    logger.error({ err: e }, "hours dispute photo fetch failed");
    fail(res, 500, "Помилка фото");
  }
});

router.get("/hours", RW, async (req, res) => {
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const isOwner = canFinance(req);
  // «не оформлений» (без форми легалізації і не студент) або «не поданий» (oczekuje) —
  // прапорець для червоної підсвітки; видимість — як у бейджів легалізації сводної (cap svodni)
  const canSvodni = hasCap((req as AuthedRequest).admin?.role, (req as AuthedRequest).admin?.caps, "svodni");
  const rates = await getFinanceRates();
  // Ставка — тим самим ланцюжком, що сводна (resolveBaseRates): профіль →
  // пара посади фабрики → найдешевша посада → базова пара фабрики; дефолт
  // з налаштувань фінансів лише коли ставки нема ніде.
  const { loadRateRules } = await import("../services/rateRules");
  const { resolveBaseRates } = await import("../services/svodni");
  const ruleOf = await loadRateRules();
  const svodniRate = (profileRate: number | null | undefined, factoryId: number | null, positionId: number | null): number =>
    resolveBaseRates({ hourlyRate: profileRate ?? null, hourlyRateNetto: null }, ruleOf(factoryId, positionId), false).brutto ?? rates.defaultRate;
  // Рядки (явки затверджених тижнів + рапорти + години фабрики) — спільний
  // збирач з Excel-експортом (services/hoursRows.ts), щоб файл ніколи не
  // розходився зі сторінкою.
  const { buildHoursMergedRows } = await import("../services/hoursRows");
  const { rows: mergedRaw, facById, excluded: excludedAll } = await buildHoursMergedRows(month);
  // скоуп-адмін: рядки й виключення лише по своїх фабриках (підсумки нижче рахуються з відфільтрованого)
  const hScope = scopeOf(req);
  const excluded = hScope ? (excludedAll as any[]).filter(e => factoryInScope(hScope, e.factoryId)) : excludedAll;
  // статус виплат — ефективний (за документами / вручну), як у сводній (resolver 06.09.2026)
  const lgCache = await loadLegalityCache(mergedRaw.map(r => r.workerId));
  const merged = mergedRaw.filter(r => factoryInScope(hScope, r.factoryId)).map(r => effectiveView(r, lgCache.get(r.workerId)));
  // місто фабрики — історія сводних + регіони «Зарплат» (для групування і кнопок «→ до сводної»)
  const cityByFactory = await factoryCityMap();
  // фабрики, чиї рядки цього місяця вже є у сводній (from-hours пише factory_id) —
  // маркер ✓ на вкладках фабрик; видимість — разом з кнопками «До сводної» (cap svodni)
  let svodniDone: number[] = [];
  if (canSvodni) {
    const done = await db.selectDistinct({ factoryId: svodniRowsTable.factoryId }).from(svodniRowsTable)
      .where(and(eq(svodniRowsTable.periodMonth, month), sql`${svodniRowsTable.factoryId} IS NOT NULL`));
    svodniDone = done.map(r => r.factoryId).filter((n): n is number => n != null && factoryInScope(hScope, n));
  }
  const workers = merged
    .map(w => {
      const hours = round2(w.hours);
      const base: any = {
        workerId: w.workerId, name: w.name, code: w.code, factoryId: w.factoryId, factory: w.factory, firm: w.firm,
        factoryShiftCount: w.factoryShiftCount,
        rate: svodniRate(w.profileRate, w.factoryId, w.positionId), ...stud26Of(w),
        byShift: w.byShift, shifts: w.shifts, weekendShifts: w.weekendShifts, hours,
        reportHours: w.reportHours, reportSubmitted: w.reportSubmitted, reportLink: w.reportLink,
        factoryHours: w.factoryHours, factoryDays: w.factoryDays, factoryConfirmed: w.factoryConfirmed,
        createdViaImport: w.createdViaImport,
        // запит підтвердження годин у бот і відповідь працівника
        askSentAt: w.askSentAt, askHours: w.askHours,
        workerResponse: w.workerResponse, workerResponseAt: w.workerResponseAt, workerNote: w.workerNote,
        note: w.note,
        clientEmail: w.factoryId != null ? facById.get(w.factoryId)?.clientEmail ?? null : null,
        city: (w.factoryId != null ? cityByFactory.get(w.factoryId) : null) ?? "Без міста",
        ...(canSvodni ? { unlegalized: (!w.legalStatus && !w.isStudent) || w.legalStatus === "oczekuje", legalSource: w.legalSource } : {}),
      };
      if (isOwner) {
        const p = calcPayroll(hours * (base.rate ?? rates.defaultRate), base.isStudent, base.under26, rates);
        base.gross = round2(p.gross); base.net = round2(p.net); base.laborCost = round2(p.laborCost);
        // Payroll based on the hours the worker reported themselves (not the schedule).
        if (w.reportHours != null) {
          const rp = calcPayroll(w.reportHours * (base.rate ?? rates.defaultRate), base.isStudent, base.under26, rates);
          base.reportGross = round2(rp.gross); base.reportNet = round2(rp.net);
        } else { base.reportGross = null; base.reportNet = null; }
      } else {
        delete base.rate; delete base.isStudent; delete base.under26;
      }
      return base;
    })
    .sort((a, b) => (a.factory ?? "").localeCompare(b.factory ?? "", "uk") || a.name.localeCompare(b.name, "uk"));
  ok(res, {
    month, workers, excluded,
    // фабрики з тижневим обліком (26.10.2026) — вкладка має підвкладки тижнів (GET /hours/weeks)
    weeklyFactoryIds: [...facById.values()].filter(f => f.weeklyHours).map(f => f.id),
    ...(canSvodni ? { svodniDone } : {}),
    totalHours: Math.round(workers.reduce((s, w) => s + w.hours, 0) * 100) / 100,
    totalShifts: workers.reduce((s, w) => s + w.shifts, 0),
    totalWeekendShifts: workers.reduce((s, w) => s + w.weekendShifts, 0),
    totalReportHours: round2(workers.reduce((s, w) => s + (w.reportHours ?? 0), 0)),
    totalFactoryHours: round2(workers.reduce((s, w) => s + (w.factoryHours ?? 0), 0)),
    ...(isOwner ? {
      totalNet: round2(workers.reduce((s, w) => s + (w.net ?? 0), 0)),
      totalGross: round2(workers.reduce((s, w) => s + (w.gross ?? 0), 0)),
      totalReportNet: round2(workers.reduce((s, w) => s + (w.reportNet ?? 0), 0)),
    } : {}),
  });
});

// Remind active workers who haven't submitted their monthly report yet.
// «Не здав» рахується ПО ПАРАХ (працівник, фабрика): людина, що працювала в
// місяці на 2-3 фабриках (переведення/разова підміна), здає окремий рапорт на
// кожну — один рапорт не означає «здав усе». Хто не має жодної явки місяця —
// нагадування не отримує.
//
// З `factoryId` (09.12.2026) — запит МІСЯЧНОГО рапорту по одній фабриці: місяць зі сторінки (`month`,
// не старший за 3 місяці — стільки приймає бот), люди — `workerIds` з вкладки (без них — усі з явками
// місяця на цій фабриці), у повідомленні кнопка `repi:<місяць>:<фабрика>`, що відкриває рапорт саме за
// цей місяць × фабрику. На тижневій фабриці це окремий запит від тижневого (`/hours/weeks/remind`):
// текст прямо каже «за весь місяць, окремо від тижневих» (#38 — місячний рапорт самостійний).
router.post("/hours/report-remind", RW, async (req, res) => {
  const rrScope = scopeOf(req); // скоуп — лише пари (людина, фабрика) своїх фабрик
  if (req.body?.factoryId != null && req.body.factoryId !== "") {
    const factoryId = Number(req.body.factoryId);
    const month = req.body?.month == null ? reportMonthFor() : String(req.body.month);
    if (!Number.isInteger(factoryId) || factoryId <= 0 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail(res, 400, "factoryId та month=YYYY-MM обовʼязкові");
    if (!factoryInScope(rrScope, factoryId)) return fail(res, 403, "Фабрика поза вашим доступом");
    const now = nowWarsaw(), ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (month > ym(now) || month < ym(new Date(now.getFullYear(), now.getMonth() - 3, 1))) return fail(res, 400, "Рапорт можна попросити лише за останні 3 місяці");
    const [fac] = await db.select({ name: factoriesTable.name, weeklyHours: factoriesTable.weeklyHours }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
    if (!fac) return fail(res, 404, "Фабрику не знайдено");
    let ids: number[];
    if (Array.isArray(req.body?.workerIds)) {
      ids = [...new Set<number>(req.body.workerIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))];
    } else {
      const [y, m] = month.split("-").map(Number);
      const monthStart = `${month}-01`;
      const monthEnd = m! === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, "0")}-01`;
      const att = await db.select({ workerId: scheduleEntriesTable.workerId, day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
        .from(scheduleEntriesTable).leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
        .where(and(
          accountingWeekSql, eq(scheduleEntriesTable.status, "present"), eq(scheduleEntriesTable.factoryId, factoryId),
          gte(scheduleWeeksTable.weekStart, weekFromForMonth(monthStart)), lt(scheduleWeeksTable.weekStart, monthEnd),
        ));
      ids = [...new Set(att.filter(r => {
        if (!r.workerId) return false;
        const date = entryDateStr(String(r.weekStart), r.day);
        return date >= monthStart && date < monthEnd;
      }).map(r => r.workerId!))];
    }
    if (!ids.length) return ok(res, { notified: 0, skipped: 0, total: 0, month });
    const done = new Set((await db.select({ workerId: monthlyReportsTable.workerId }).from(monthlyReportsTable)
      .where(and(eq(monthlyReportsTable.month, month), eq(monthlyReportsTable.factoryId, factoryId), inArray(monthlyReportsTable.workerId, ids)))).map(r => r.workerId));
    // звільнений здає рапорт ще LEAVER_GRACE_DAYS після звільнення (bot/roles.ts getLeaver) — пізніше кнопка не відкриється
    const people = (await db.select({ id: workersTable.id, tid: workersTable.telegramId, lang: workersTable.language, isActive: workersTable.isActive, firedAt: workersTable.firedAt })
      .from(workersTable).where(inArray(workersTable.id, ids))).filter(w => !done.has(w.id));
    const { LEAVER_GRACE_DAYS } = await import("../bot/roles");
    const reachable = (w: typeof people[number]) => !!w.tid && (w.isActive || (!!w.firedAt && Date.now() - new Date(w.firedAt).getTime() <= LEAVER_GRACE_DAYS * 24 * 3600_000));
    let notified = 0, skipped = 0;
    try {
      const { bot } = await import("../bot");
      const { t, asLang, DATE_LOCALE } = await import("../bot/i18n");
      const { mdSafe } = await import("../bot/display");
      for (const w of people) {
        if (!reachable(w)) { skipped++; continue; }
        const lang = asLang(w.lang);
        const label = new Date(`${month}-01`).toLocaleDateString(DATE_LOCALE[lang], { month: "long", year: "numeric" });
        try {
          await bot.telegram.sendMessage(w.tid!, t(lang, fac.weeklyHours ? "notif.reportRequestMonthWeekly" : "notif.reportRequestMonth", { month: label, factory: mdSafe(fac.name) }), {
            parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: t(lang, "notif.reportRequestBtn", { month: label }), callback_data: `repi:${month}:${factoryId}` }]] },
          });
          notified++;
        } catch { skipped++; }
        await new Promise(r => setTimeout(r, 50));
      }
    } catch (e) { logger.error({ err: e }, "factory report request failed"); return fail(res, 500, "Помилка розсилки"); }
    return ok(res, { notified, skipped, total: people.length, month });
  }
  // The report month follows the collection window (first 7 days of a month → previous
  // month), not the calendar month or the page selector — otherwise on the 1st we'd nag
  // people for a month that hasn't ended. Server-authoritative so it can't drift.
  const month = reportMonthFor();
  const [y, m] = month.split("-").map(Number);
  const monthStart = `${month}-01`;
  const monthEnd = m! === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, "0")}-01`;
  const att = await db.select({
    workerId: scheduleEntriesTable.workerId, factoryId: scheduleEntriesTable.factoryId,
    day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart,
  }).from(scheduleEntriesTable)
    .leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(
      accountingWeekSql, eq(scheduleEntriesTable.status, "present"),
      gte(scheduleWeeksTable.weekStart, weekFromForMonth(monthStart)), lt(scheduleWeeksTable.weekStart, monthEnd),
    ));
  const pairs = new Map<number, Set<number>>(); // workerId → фабрики з явками місяця
  for (const r of att) {
    if (!r.workerId || r.factoryId == null || !factoryInScope(rrScope, r.factoryId)) continue;
    const date = entryDateStr(String(r.weekStart), r.day);
    if (date < monthStart || date >= monthEnd) continue;
    (pairs.get(r.workerId) ?? pairs.set(r.workerId, new Set<number>()).get(r.workerId)!).add(r.factoryId);
  }
  const active = await db.select({ id: workersTable.id, tid: workersTable.telegramId, lang: workersTable.language, factoryId: workersTable.factoryId })
    .from(workersTable).where(eq(workersTable.isActive, true));
  const activeById = new Map(active.map(w => [w.id, w]));
  const reports = await db.select({ workerId: monthlyReportsTable.workerId, factoryId: monthlyReportsTable.factoryId })
    .from(monthlyReportsTable).where(eq(monthlyReportsTable.month, month));
  const covered = new Set<string>();
  for (const r of reports) if (r.factoryId != null) covered.add(`${r.workerId}|${r.factoryId}`);
  // legacy/ручний рапорт без фабрики покриває одну пару: поточну фабрику, інакше першу
  for (const r of reports) {
    if (r.factoryId != null) continue;
    const facs = pairs.get(r.workerId);
    if (!facs?.size) continue;
    const cur = activeById.get(r.workerId)?.factoryId;
    covered.add(`${r.workerId}|${cur != null && facs.has(cur) ? cur : [...facs][0]!}`);
  }
  const facRows = await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable);
  const facName = new Map(facRows.map(f => [f.id, f.name]));
  const missing: { id: number; tid: string | null; lang: string | null; factories: string[] }[] = [];
  for (const [workerId, facs] of pairs) {
    const w = activeById.get(workerId);
    if (!w) continue; // звільнених веде farewell-флоу зі своїм вікном
    const miss = [...facs].filter(f => !covered.has(`${workerId}|${f}`)).map(f => facName.get(f) ?? String(f));
    if (miss.length) missing.push({ id: w.id, tid: w.tid, lang: w.lang, factories: miss });
  }
  const targets = missing.filter(w => w.tid);
  if (targets.length === 0) return ok(res, { notified: 0, skipped: missing.length, total: missing.length, month });
  let notified = 0, skipped = 0;
  try {
    const { bot } = await import("../bot");
    const { t, asLang } = await import("../bot/i18n");
    const label = new Date(`${month}-01`).toLocaleDateString("uk-UA", { month: "long", year: "numeric" });
    for (const w of targets) {
      const lang = asLang(w.lang);
      try {
        await bot.telegram.sendMessage(w.tid!, t(lang, "notif.reportRemindFactories", {
          month: label, factories: w.factories.join(", "), btn: t(lang, "menu.report"),
        }), { parse_mode: "Markdown" });
        notified++;
      } catch { skipped++; }
      await new Promise(r => setTimeout(r, 50));
    }
  } catch (e) { logger.error({ err: e }, "report remind failed"); return fail(res, 500, "Помилка розсилки"); }
  ok(res, { notified, skipped: skipped + (missing.length - targets.length), total: missing.length, month });
});

// Manually set/clear a worker's report hours for a month+factory (admin fills it on
// the web). No photo is required for a manual entry. Empty/null hours clears the record.
router.post("/hours/report", RW, async (req, res) => {
  const workerId = Number(req.body?.workerId);
  const month = String(req.body?.month || "");
  if (!workerId || !/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "workerId та month обовʼязкові");
  // Factory the row belongs to (from the Hours group); falls back to the worker's current one.
  let factoryId: number | null = req.body?.factoryId != null ? Number(req.body.factoryId) : null;
  if (factoryId == null) {
    const [w] = await db.select({ factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, workerId));
    factoryId = w?.factoryId ?? null;
  }
  if (scopeOf(req) && !factoryInScope(scopeOf(req), factoryId)) return fail(res, 403, "Фабрика рапорту поза вашим доступом — вкажіть фабрику");
  const facCond = factoryId != null ? eq(monthlyReportsTable.factoryId, factoryId) : isNull(monthlyReportsTable.factoryId);
  const raw = req.body?.hours;
  if (raw === null || raw === undefined || raw === "") {
    await db.delete(monthlyReportsTable).where(and(eq(monthlyReportsTable.workerId, workerId), eq(monthlyReportsTable.month, month), facCond));
    return ok(res, { ok: true, cleared: true });
  }
  const hours = Number(raw);
  // Адмінам дозволений 0 («не працював, рапорт нульовий») — бот для працівників
  // тримає власний ліміт 1–400; порожнє значення, як і раніше, видаляє рапорт.
  if (!Number.isFinite(hours) || hours < 0 || hours > 400) return fail(res, 400, "Години: число від 0 до 400");
  const h = Math.round(hours * 100) / 100;
  if (factoryId != null) {
    await db.insert(monthlyReportsTable)
      .values({ workerId, month, factoryId, hoursReported: h, photoLink: null })
      .onConflictDoUpdate({ target: [monthlyReportsTable.workerId, monthlyReportsTable.month, monthlyReportsTable.factoryId], set: { hoursReported: h } });
  } else {
    // Partial unique index (factory IS NULL) can't be an onConflict target — upsert manually.
    const [existing] = await db.select({ id: monthlyReportsTable.id }).from(monthlyReportsTable)
      .where(and(eq(monthlyReportsTable.workerId, workerId), eq(monthlyReportsTable.month, month), facCond));
    if (existing) await db.update(monthlyReportsTable).set({ hoursReported: h }).where(eq(monthlyReportsTable.id, existing.id));
    else await db.insert(monthlyReportsTable).values({ workerId, month, factoryId: null, hoursReported: h, photoLink: null });
  }
  ok(res, { ok: true, hours: h });
});

// «Попросити перезняти рапорт» (зголошення #32, 05.11.2026): працівник прислав шматок аркуша замість
// цілого. Перевірити «фото повне» кодом не можна — офіс дивиться фото й одним кліком повертає на
// перезйомку: людині в бот іде прохання з причиною й кнопкою, що відкриває рапорт саме за цей
// місяць×фабрику (repi:) або тиждень (wkr:go:). Наявний рапорт лишається, доки людина не здасть новий.
// body: { workerId, factoryId, month | weekStart, reason? }
router.post("/hours/report-retake", RW, async (req, res) => {
  const workerId = Number(req.body?.workerId), factoryId = Number(req.body?.factoryId);
  const month = req.body?.month == null ? null : String(req.body.month);
  const weekStart = req.body?.weekStart == null ? null : String(req.body.weekStart);
  const reason = String(req.body?.reason ?? "").trim();
  if (!workerId || !factoryId) return fail(res, 400, "workerId та factoryId обовʼязкові");
  if (reason.length > 500) return fail(res, 400, "Причина до 500 символів");
  const isMonday = !!weekStart && /^\d{4}-\d{2}-\d{2}$/.test(weekStart) && new Date(weekStart + "T00:00:00").getDay() === 1;
  if (weekStart ? !isMonday : !(month && /^\d{4}-\d{2}$/.test(month))) return fail(res, 400, "Потрібен month=YYYY-MM або weekStart (понеділок)");
  const [w] = await db.select({ tid: workersTable.telegramId, lang: workersTable.language }).from(workersTable).where(eq(workersTable.id, workerId));
  const [fac] = await db.select({ name: factoriesTable.name, weeklyHours: factoriesTable.weeklyHours }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!w || !fac) return fail(res, 404, "Працівника або фабрику не знайдено");
  if (!w.tid) return fail(res, 400, "Працівник не підключений до бота");
  const { t, asLang, DATE_LOCALE } = await import("../bot/i18n");
  const { mdSafe } = await import("../bot/display");
  const lang = asLang(w.lang);
  let period: string, callback: string;
  if (weekStart) {
    const { weekLabel } = await import("../lib/weekMath");
    if (!fac.weeklyHours) return fail(res, 400, "Фабрика з місячним обліком — попросіть перезняти з вкладки місяця");
    const [rep] = await db.select({ id: weeklyReportsTable.id, submittedAt: weeklyReportsTable.submittedAt }).from(weeklyReportsTable)
      .where(and(eq(weeklyReportsTable.workerId, workerId), eq(weeklyReportsTable.factoryId, factoryId), eq(weeklyReportsTable.weekStart, weekStart)));
    if (!rep?.submittedAt) return fail(res, 400, "Рапорту за цей тиждень ще немає — перезнімати нічого");
    period = weekLabel(weekStart); callback = `wkr:go:${rep.id}`;
  } else {
    const [rep] = await db.select({ id: monthlyReportsTable.id }).from(monthlyReportsTable)
      .where(and(eq(monthlyReportsTable.workerId, workerId), eq(monthlyReportsTable.month, month!), eq(monthlyReportsTable.factoryId, factoryId)));
    if (!rep) return fail(res, 400, "Рапорту за цей місяць і фабрику ще немає — перезнімати нічого");
    // бот приймає рапорт не старіший за 3 місяці (repi:) — старіший запит людина не змогла б виконати
    const now = new Date(), oldest = new Date(now.getFullYear(), now.getMonth() - 3, 1);
    const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (month! > ym(now) || month! < ym(oldest)) return fail(res, 400, "Рапорт можна перезняти лише за останні 3 місяці");
    period = new Date(`${month}-01`).toLocaleDateString(DATE_LOCALE[lang], { month: "long", year: "numeric" });
    callback = `repi:${month}:${factoryId}`;
  }
  try {
    const { bot } = await import("../bot");
    await bot.telegram.sendMessage(w.tid, t(lang, "report.retake", { period, factory: mdSafe(fac.name), reason: reason ? `\n\n💬 ${mdSafe(reason)}` : "" }), {
      parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: t(lang, "report.retakeBtn"), callback_data: callback }]] },
    });
  } catch (e) { logger.warn({ err: e, workerId }, "report retake request failed"); return fail(res, 502, "Не вдалося надіслати в бот (працівник міг заблокувати бота)"); }
  ok(res, { sent: true });
});

// Фото рапорту з панелі (зголошення #37, 13.11.2026): офіс завантажує фото/PDF рапорту сам — тим самим
// хелпером, що й бот (`uploadReportPhoto`: PDF на Drive у папці місяця, повторне фото дописується сторінкою
// в той самий файл). Потрібен уже вписаний рапорт (години) за місяць×фабрику або тиждень — фото без годин
// у рядку обліку не має сенсу. multipart: file + workerId, factoryId, month | weekStart. Скоуп — у хендлері
// (multipart парситься після гейта, як /hours/factory-parse).
router.post("/hours/report-photo", RW, uploadDoc.single("file"), async (req, res) => {
  const workerId = Number(req.body?.workerId), factoryId = Number(req.body?.factoryId);
  const month = req.body?.month ? String(req.body.month) : null;
  const weekStart = req.body?.weekStart ? String(req.body.weekStart) : null;
  const file = (req as any).file as { buffer: Buffer; mimetype: string } | undefined;
  if (!workerId || !factoryId) return fail(res, 400, "workerId та factoryId обовʼязкові");
  if (!file) return fail(res, 400, "Потрібен файл (фото або PDF)");
  if (!/^image\/|^application\/pdf$/.test(file.mimetype)) return fail(res, 400, "Лише фото або PDF");
  if (scopeOf(req) && !factoryInScope(scopeOf(req), factoryId)) return fail(res, 403, "Фабрика поза вашим доступом");
  const isMonday = !!weekStart && /^\d{4}-\d{2}-\d{2}$/.test(weekStart) && new Date(weekStart + "T00:00:00").getDay() === 1;
  if (weekStart ? !isMonday : !(month && /^\d{4}-\d{2}$/.test(month))) return fail(res, 400, "Потрібен month=YYYY-MM або weekStart (понеділок)");
  const [w] = await db.select({ fullName: workersTable.fullName }).from(workersTable).where(eq(workersTable.id, workerId));
  const [fac] = await db.select({ name: factoriesTable.name, weeklyHours: factoriesTable.weeklyHours }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!w || !fac) return fail(res, 404, "Працівника або фабрику не знайдено");
  const { uploadReportPhoto } = await import("../services/drive");
  try {
    if (weekStart) {
      const { isoMonthOfWeek, weekLabel } = await import("../lib/weekMath");
      const [rep] = await db.select({ id: weeklyReportsTable.id, hoursReported: weeklyReportsTable.hoursReported, photoLink: weeklyReportsTable.photoLink }).from(weeklyReportsTable)
        .where(and(eq(weeklyReportsTable.workerId, workerId), eq(weeklyReportsTable.factoryId, factoryId), eq(weeklyReportsTable.weekStart, weekStart)));
      if (!rep || rep.hoursReported == null) return fail(res, 400, "Спершу впишіть години рапорту за тиждень");
      const link = await uploadReportPhoto(fac.name, w.fullName, isoMonthOfWeek(weekStart), file.buffer, file.mimetype, rep.photoLink, `tydzień ${weekLabel(weekStart)}`);
      if (!link) return fail(res, 502, "Не вдалося зберегти файл на Drive");
      await db.update(weeklyReportsTable).set({ photoLink: link, updatedAt: new Date() }).where(eq(weeklyReportsTable.id, rep.id));
      return ok(res, { ok: true, link });
    }
    const [rep] = await db.select({ id: monthlyReportsTable.id, photoLink: monthlyReportsTable.photoLink }).from(monthlyReportsTable)
      .where(and(eq(monthlyReportsTable.workerId, workerId), eq(monthlyReportsTable.month, month!), eq(monthlyReportsTable.factoryId, factoryId)));
    if (!rep) return fail(res, 400, "Спершу впишіть години рапорту за місяць");
    const link = await uploadReportPhoto(fac.name, w.fullName, month!, file.buffer, file.mimetype, rep.photoLink);
    if (!link) return fail(res, 502, "Не вдалося зберегти файл на Drive");
    await db.update(monthlyReportsTable).set({ photoLink: link }).where(eq(monthlyReportsTable.id, rep.id));
    ok(res, { ok: true, link });
  } catch (e) { logger.error({ err: e, workerId }, "report photo upload failed"); fail(res, 500, "Помилка завантаження"); }
});

// Ручна замітка рядка обліку годин — вільний текст графіка/офісу до пари
// (працівник, місяць, фабрика). Порожнє значення — видалити.
router.post("/hours/note", RW, async (req, res) => {
  const workerId = Number(req.body?.workerId);
  const month = String(req.body?.month || "");
  const factoryId = req.body?.factoryId != null ? Number(req.body.factoryId) : null;
  if (!workerId || !/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "workerId та month обовʼязкові");
  const facCond = factoryId != null ? eq(hoursNotesTable.factoryId, factoryId) : isNull(hoursNotesTable.factoryId);
  const note = String(req.body?.note ?? "").trim().slice(0, 500);
  if (!note) {
    await db.delete(hoursNotesTable).where(and(eq(hoursNotesTable.workerId, workerId), eq(hoursNotesTable.month, month), facCond));
    return ok(res, { ok: true, cleared: true });
  }
  if (factoryId != null) {
    await db.insert(hoursNotesTable).values({ workerId, month, factoryId, note })
      .onConflictDoUpdate({ target: [hoursNotesTable.workerId, hoursNotesTable.month, hoursNotesTable.factoryId], set: { note, updatedAt: new Date() } });
  } else {
    // Partial unique index (factory IS NULL) can't be an onConflict target — upsert manually.
    const [existing] = await db.select({ id: hoursNotesTable.id }).from(hoursNotesTable)
      .where(and(eq(hoursNotesTable.workerId, workerId), eq(hoursNotesTable.month, month), facCond));
    if (existing) await db.update(hoursNotesTable).set({ note, updatedAt: new Date() }).where(eq(hoursNotesTable.id, existing.id));
    else await db.insert(hoursNotesTable).values({ workerId, month, factoryId: null, note });
  }
  ok(res, { ok: true, note });
});

// ─── Години з фабрики (звірка з рапортами) ───────────────────────────────────
type FactoryDayValue = number | Record<string, number>; // разом за день АБО { "№зміни": год }
type FactoryHoursExtras = NonNullable<typeof factoryHoursTable.$inferSelect.extras>;
// extras: undefined = не чіпати збережене (ручна правка годин не губить нічні
// Eurocash), null/обʼєкт = записати як є (повторний імпорт файла перекриває)
const upsertFactoryHours = async (workerId: number, month: string, factoryId: number, hours: number, source: string, days: Record<string, FactoryDayValue> | null = null, extras?: FactoryHoursExtras | null) => {
  await db.insert(factoryHoursTable)
    .values({ workerId, month, factoryId, hours, source, days, extras: extras ?? null })
    .onConflictDoUpdate({
      target: [factoryHoursTable.workerId, factoryHoursTable.month, factoryHoursTable.factoryId],
      // години змінилися → ручне «все ок» більше не діє
      set: { hours, source, days, confirmed: false, updatedAt: new Date(), ...(extras !== undefined ? { extras } : {}) },
    });
};
// Санітизація extras Eurocash з тіла запиту: лише відомі ключі, числа скінченні
const normFactoryHoursExtras = (v: unknown): FactoryHoursExtras | null => {
  if (!v || typeof v !== "object") return null;
  const src = v as Record<string, unknown>;
  const out: FactoryHoursExtras = {};
  for (const k of ["nocneH", "produktywnosc", "stawkaAgencji", "potracenia", "innePotracenia", "korekta", "koncowe"] as const) {
    const n = Number(src[k]);
    if (src[k] != null && Number.isFinite(n)) out[k] = n;
  }
  if (typeof src.nrOsobowy === "string" && src.nrOsobowy.trim()) out.nrOsobowy = src.nrOsobowy.trim().slice(0, 32);
  return Object.keys(out).length ? out : null;
};
// Валідація значення дня розбивки: число (0..24) або { зміна 1..6: год 0..24 }.
const normFactoryDayValue = (v: unknown): FactoryDayValue | null => {
  if (typeof v === "number" || typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 && n <= 24 ? Math.round(n * 100) / 100 : null;
  }
  if (v && typeof v === "object") {
    const out: Record<string, number> = {};
    for (const [s, h] of Object.entries(v as Record<string, unknown>)) {
      const sN = Number(s), hN = Number(h);
      if (Number.isInteger(sN) && sN >= 1 && sN <= 6 && Number.isFinite(hN) && hN > 0 && hN <= 24) out[String(sN)] = Math.round(hN * 100) / 100;
    }
    return Object.keys(out).length ? out : null;
  }
  return null;
};
const factoryDayTotal = (v: FactoryDayValue): number =>
  typeof v === "number" ? v : Object.values(v).reduce((s, h) => s + h, 0);

// Ручне редагування однієї клітинки «Години з фабрики» (порожнє значення — очистити).
router.post("/hours/factory", RW, async (req, res) => {
  const workerId = Number(req.body?.workerId);
  const month = String(req.body?.month || "");
  const factoryId = Number(req.body?.factoryId);
  if (!workerId || !factoryId || !/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "workerId, factoryId та month обовʼязкові");
  // Редагування розбивки по днях/змінах (модалка «дні від фабрики»): повна
  // заміна days; підсумок місяця перераховується з розбивки.
  if (req.body?.days && typeof req.body.days === "object") {
    const days: Record<string, FactoryDayValue> = {};
    for (const [k, v] of Object.entries(req.body.days as Record<string, unknown>)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !k.startsWith(`${month}-`)) continue;
      const norm = normFactoryDayValue(v);
      if (norm != null) days[k] = norm;
    }
    if (!Object.keys(days).length) return fail(res, 400, "Порожня розбивка по днях");
    let sum = 0;
    for (const v of Object.values(days)) sum += factoryDayTotal(v);
    const total = Math.round(sum * 100) / 100;
    await upsertFactoryHours(workerId, month, factoryId, total, "manual", days);
    return ok(res, { ok: true, hours: total });
  }
  const raw = req.body?.hours;
  if (raw === null || raw === undefined || raw === "") {
    await db.delete(factoryHoursTable).where(and(
      eq(factoryHoursTable.workerId, workerId), eq(factoryHoursTable.month, month), eq(factoryHoursTable.factoryId, factoryId)));
    return ok(res, { ok: true, cleared: true });
  }
  const hours = Number(String(raw).replace(",", "."));
  if (!Number.isFinite(hours) || hours < 0 || hours > 500) return fail(res, 400, "Години: число від 0 до 500");
  const h = Math.round(hours * 100) / 100;
  await upsertFactoryHours(workerId, month, factoryId, h, "manual");
  ok(res, { ok: true, hours: h });
});

// Очистити колонку «Години з фабрики» вкладки перед завантаженням нового
// файла: зносить рядки factory_hours місяця для перелічених працівників
// (клієнт шле людей СВОЄЇ вкладки — на мульти-контрактній фабриці сусідня
// фірма не зачіпається). Рапорти працівників не чіпаються.
router.post("/hours/factory-clear", RW, async (req, res) => {
  const month = String(req.body?.month || "");
  const factoryId = Number(req.body?.factoryId);
  const workerIds: number[] = Array.isArray(req.body?.workerIds) ? req.body.workerIds.map(Number).filter(Number.isInteger) : [];
  if (!factoryId || !/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "factoryId та month обовʼязкові");
  if (!workerIds.length) return fail(res, 400, "Порожній список працівників");
  // місячні рядки тижневої фабрики — окремі (#38, 14.11.2026): чистимо лише місяць, тижні не чіпаємо
  const gone = await db.delete(factoryHoursTable).where(and(
    eq(factoryHoursTable.month, month), eq(factoryHoursTable.factoryId, factoryId),
    inArray(factoryHoursTable.workerId, workerIds),
  )).returning({ id: factoryHoursTable.id });
  ok(res, { cleared: gone.length });
});

// Розсилка працівникам «підтверди свої години фабрики»: шле в бот години з
// колонки «Години з фабрики» з кнопками ✅/❌ (мовою працівника). Відповідь
// пишеться в factory_hours (worker_response/worker_note) і показується
// колонкою «Підтв. працівника». Повторна розсилка скидає попередню відповідь.
router.post("/hours/factory-notify", RW, async (req, res) => {
  const month = String(req.body?.month || "");
  const factoryId = Number(req.body?.factoryId);
  const workerIds: number[] = Array.isArray(req.body?.workerIds) ? req.body.workerIds.map(Number).filter(Number.isInteger) : [];
  if (!factoryId || !/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "factoryId та month обовʼязкові");
  if (!workerIds.length) return fail(res, 400, "Порожній список працівників");
  const [fac] = await db.select({ name: factoriesTable.name }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!fac) return fail(res, 404, "Фабрику не знайдено");
  const fhRows = await db.select().from(factoryHoursTable).where(and(
    eq(factoryHoursTable.month, month), eq(factoryHoursTable.factoryId, factoryId),
    inArray(factoryHoursTable.workerId, workerIds),
  ));
  const people = await db.select({ id: workersTable.id, fullName: workersTable.fullName, telegramId: workersTable.telegramId, language: workersTable.language })
    .from(workersTable).where(inArray(workersTable.id, fhRows.map(r => r.workerId)));
  const byId = new Map(people.map(p => [p.id, p]));
  const { bot } = await import("../bot");
  const { t, asLang, DATE_LOCALE } = await import("../bot/i18n");
  let sent = 0, skipped = 0;
  for (const row of fhRows) {
    const w = byId.get(row.workerId);
    if (!w?.telegramId) { skipped++; continue; }
    const lang = asLang(w.language);
    const monthLabel = new Date(`${month}-01`).toLocaleDateString(DATE_LOCALE[lang], { month: "long", year: "numeric" });
    try {
      await bot.telegram.sendMessage(w.telegramId, t(lang, "fh.ask", { factory: fac.name, month: monthLabel, hours: row.hours }), {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[
          { text: t(lang, "fh.btnOk"), callback_data: `fh:ok:${row.id}` },
          { text: t(lang, "fh.btnNo"), callback_data: `fh:no:${row.id}` },
        ]] },
      });
      await db.update(factoryHoursTable)
        .set({ askSentAt: new Date(), askHours: row.hours, workerResponse: null, workerResponseAt: null, workerNote: null })
        .where(eq(factoryHoursTable.id, row.id));
      sent++;
    } catch { skipped++; }
    await new Promise(r => setTimeout(r, 50));
  }
  ok(res, { sent, skipped: skipped + (workerIds.length - fhRows.length) });
});

// Підтвердити розбіжність «рапорт ↔ фабрика»: адмін перевірив числа й каже
// «все ок» — рядок на /hours світиться зеленим, Excel «лише помилки» його
// не включає. Повторний виклик з confirmed=false знімає позначку.
router.post("/hours/factory-confirm", RW, async (req, res) => {
  const workerId = Number(req.body?.workerId);
  const month = String(req.body?.month || "");
  const factoryId = Number(req.body?.factoryId);
  const confirmed = req.body?.confirmed === true;
  if (!workerId || !factoryId || !/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "workerId, factoryId та month обовʼязкові");
  const [row] = await db.update(factoryHoursTable).set({ confirmed, updatedAt: new Date() })
    .where(and(eq(factoryHoursTable.workerId, workerId), eq(factoryHoursTable.month, month), eq(factoryHoursTable.factoryId, factoryId)))
    .returning({ id: factoryHoursTable.id });
  if (!row) return fail(res, 404, "Годин фабрики для цієї пари немає");
  ok(res, { ok: true, confirmed });
});

// Нормалізація ключа фабрики (особистого номера працівника) для порівняння:
// digits-only ключі звіряємо без провідних нулів ("0123" == "123").
const normFactoryKey = (s: string) => s.trim().replace(/^0+(?=\d)/, "");

// Розбір файла фабрики (Excel, 3 формати) або вставленого списку «ім'я + години»
// → превʼю з матчингом імен по базі (bot/workerMatch). Нічого не зберігає.
const uploadHoursFile = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
router.post("/hours/factory-parse", RW, uploadHoursFile.single("file"), async (req, res) => {
  const month = String(req.body?.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "month=YYYY-MM обовʼязковий");
  const parseFactoryId = req.body?.factoryId != null && Number(req.body.factoryId) > 0 ? Number(req.body.factoryId) : null;
  // multipart — гейт тіла фабрику не бачив: для скоуп-адміна вона обовʼязкова і зі скоупу
  const fpScope = scopeOf(req);
  if (fpScope && (parseFactoryId == null || !factoryInScope(fpScope, parseFactoryId))) return res.status(403).json({ error: "Немає доступу до даних цього міста/фабрики", code: "scope" });
  const { parseFactoryHoursWorkbook, parseFactoryHoursText, parseWeekHoursText, monthFromPolishFilename } = await import("../services/factoryHours");
  const weekStart = typeof req.body?.weekStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.weekStart) ? String(req.body.weekStart) : null;
  let parsed: import("../services/factoryHours").ParsedHoursRow[] = [];
  let monthDetected: string | null = null;
  let format: string = "text";
  try {
    if (req.file?.buffer) {
      const f = parseFactoryHoursWorkbook(req.file.buffer);
      parsed = f.rows; format = f.format;
      // евіденція дати в аркуші не має — місяць добираємо з імені файла
      monthDetected = f.monthDetected ?? monthFromPolishFilename(req.file.originalname ?? "");
    } else if (typeof req.body?.text === "string" && req.body.text.trim()) {
      // тижневий режим: «імʼя; пн; вт; …; нд» (7 чисел → дати тижня) або «імʼя; години»
      parsed = weekStart ? parseWeekHoursText(req.body.text, weekStart) : parseFactoryHoursText(req.body.text);
    } else return fail(res, 400, "Потрібен файл або текст");
  } catch (e: any) { return fail(res, 400, e?.message ?? "Не вдалося розібрати файл"); }
  // тижневий режим (26.10.2026): дні місяця з Excel → дати; беремо лише дати цього тижня
  // (день ≥ дня понеділка — місяць понеділка, менший — наступний місяць: тиждень на межі)
  if (weekStart) {
    const { weekDates: wd, round2: r2 } = await import("../lib/weekMath");
    const dates = wd(weekStart);
    const monDay = Number(weekStart.slice(8, 10));
    const nextMonth = dates[6]!.slice(0, 7);
    parsed = parsed.filter(p => {
      if (!p.days) return true;
      const out: Record<string, number | Record<string, number>> = {};
      for (const [k, v] of Object.entries(p.days)) {
        const d = /^\d{4}-\d{2}-\d{2}$/.test(k) ? k : `${Number(k) >= monDay ? weekStart.slice(0, 7) : nextMonth}-${String(Number(k)).padStart(2, "0")}`;
        if (dates.includes(d)) out[d] = v;
      }
      if (!Object.keys(out).length) return false; // файл з днями, але жодного дня цього тижня — місячний тотал у тиждень не пишемо
      (p as any).days = out;
      p.hours = r2(Object.values(out).reduce<number>((s, v) => s + (typeof v === "number" ? v : Object.values(v).reduce((a, b) => a + b, 0)), 0)); // тотал тижня = лише його дні
      return true;
    });
  }
  if (!parsed.length) return fail(res, 400, "У файлі/тексті не знайдено жодного рядка з годинами");
  // Матчинг по всій базі (звільнений теж міг відпрацювати місяць); активні
  // виграють при рівних кандидатах — matchWorker сам ранжує за схожістю.
  const all = await db.select({ id: workersTable.id, fullName: workersTable.fullName, workerCode: workersTable.workerCode, isActive: workersTable.isActive })
    .from(workersTable).where(scopeOf(req) ? workerInScopeSql(scopeOf(req)!) : undefined); // скоуп: матчити лише своїх
  // Профілі-дублі (однакове ім'я двічі в базі): перевага тому, хто ВЖЕ в
  // обліку годин цього місяця на цій фабриці (явки/рапорт/години фабрики) —
  // саме його рядок звіряється з файлом.
  const inHours = new Set<number>();
  if (parseFactoryId) {
    const [y, m] = month.split("-").map(Number);
    const monthStart = `${month}-01`;
    const monthEnd = m! === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, "0")}-01`;
    const ents = await db.select({ workerId: scheduleEntriesTable.workerId, day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
      .from(scheduleEntriesTable)
      .leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
      .where(and(
        accountingWeekSql, eq(scheduleEntriesTable.status, "present"),
        eq(scheduleEntriesTable.factoryId, parseFactoryId),
        gte(scheduleWeeksTable.weekStart, weekFromForMonth(monthStart)), lt(scheduleWeeksTable.weekStart, monthEnd),
      ));
    for (const e of ents) {
      if (!e.workerId) continue;
      const d = entryDateStr(String(e.weekStart), e.day);
      if (d >= monthStart && d < monthEnd) inHours.add(e.workerId);
    }
    for (const r of await db.select({ workerId: monthlyReportsTable.workerId }).from(monthlyReportsTable)
      .where(and(eq(monthlyReportsTable.month, month), eq(monthlyReportsTable.factoryId, parseFactoryId)))) inHours.add(r.workerId);
    for (const r of await db.select({ workerId: factoryHoursTable.workerId }).from(factoryHoursTable)
      .where(and(eq(factoryHoursTable.month, month), eq(factoryHoursTable.factoryId, parseFactoryId)))) inHours.add(r.workerId);
  }
  // Ключі фабрики (особисті номери працівників): відомий ключ у рядку файла —
  // впевнений матч без fuzzy. Порівняння — без провідних нулів ("0123" == "123").
  const codeByKey = new Map<string, number>();
  if (parseFactoryId) {
    for (const c of await db.select().from(workerFactoryCodesTable).where(eq(workerFactoryCodesTable.factoryId, parseFactoryId)))
      codeByKey.set(normFactoryKey(c.code), c.workerId);
  }
  const byId = new Map(all.map(w => [w.id, w]));
  const rows = parsed.map(p => {
    const key = p.key ?? p.extras?.nrOsobowy ?? null;
    const keyWorker = key != null ? byId.get(codeByKey.get(normFactoryKey(key)) ?? -1) : undefined;
    if (keyWorker) {
      return {
        name: p.name, hours: p.hours, days: p.days ?? null, extras: p.extras ?? null, key, byKey: true,
        workerId: keyWorker.id, matchName: keyWorker.fullName, candidates: [],
      };
    }
    // нижчий поріг кандидатів, ніж у водійському флоу: сильно спотворені
    // прізвища ("Khdvarenko") мають хоч показати людей зі спільним іменем
    const m = matchWorker(p.name, all, { minCandidate: 0.5, maxCandidates: 8, prefer: w => inHours.has(w.id) ? 1 : 0 });
    return {
      name: p.name, hours: p.hours, days: p.days ?? null, extras: p.extras ?? null, key, byKey: false,
      workerId: m.confident?.id ?? null,
      matchName: m.confident?.fullName ?? null,
      candidates: m.confident ? [] : m.candidates.map(c => ({ id: c.id, name: c.fullName, active: !!c.isActive })),
    };
  });
  ok(res, { month, monthDetected, format, rows });
});

// Застосувати підтверджене превʼю: масовий upsert годин фабрики.
router.post("/hours/factory-apply", RW, async (req, res) => {
  const month = String(req.body?.month || "");
  const factoryId = Number(req.body?.factoryId);
  const source = ["excel", "paste"].includes(req.body?.source) ? String(req.body.source) : "excel";
  const rows: { workerId?: unknown; hours?: unknown; days?: unknown; create?: unknown; name?: unknown; extras?: unknown; key?: unknown }[] = Array.isArray(req.body?.rows) ? req.body.rows : [];
  // фірма для СТВОРЮВАНИХ профілів (вкладка мульти-контрактної фабрики знає свою)
  const createCompanyId = req.body?.createCompanyId != null ? Number(req.body.createCompanyId) : null;
  if (!factoryId || !/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "factoryId та month обовʼязкові");
  if (!rows.length) return fail(res, 400, "Порожній список рядків");
  const [fac] = await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!fac) return fail(res, 404, "Фабрику не знайдено");
  // Рядки без збігу в базі: адмін позначив «створити профіль» — людина з файла
  // фабрики, якої ще нема (нове ім'я в евіденції). Створюємо активний профіль
  // на цій фабриці і кладемо години; імена файлів UPPERCASE → Title Case.
  const titleCaseName = (s: string) => s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, m => m.toUpperCase());
  let created = 0;
  const allWorkers = rows.some(r => r.create === true) ? await db.select().from(workersTable) : [];
  for (const r of rows) {
    if (r.create !== true || r.workerId != null) continue;
    const name = titleCaseName(String(r.name ?? "").replace(/\s+/g, " ").trim());
    if (!name) continue;
    // між превʼю і застосуванням людину могли створити (повторний імпорт) —
    // тоді підвʼязуємось до наявного профілю, а не плодимо дубль
    const likely = findLikelyDuplicate(name, allWorkers);
    if (likely) { (r as any).workerId = likely.id; continue; }
    const [w] = await db.insert(workersTable).values({
      fullName: name, factoryId, companyId: createCompanyId, workerCode: await nextWorkerCode(),
      createdSource: "hours_import", // маркер походження → 🗑 у списку обліку годин
    }).returning();
    allWorkers.push(w!);
    (r as any).workerId = w!.id;
    created++;
  }
  if (created) import("../services/svodniSync").then(m => m.rematchSvodni()).catch(() => {});
  // Кілька рядків файла на одного працівника (дві посади/умови, або два
  // написання імені, які матчер звів до одного профілю): upsert замінює
  // значення, тож без злиття зберігся б лише останній рядок, а решта годин
  // мовчки зникала (інцидент Sushi 08.2026 — загублено 16 год). Зливаємо:
  // години — сума, розбивка по днях — сума по дню/зміні, extras — останній непорожній.
  const skippedRows: { name: string; hours: number | null }[] = [];
  const byWorker = new Map<number, { hours: number; days: Record<string, FactoryDayValue> | null; extras: FactoryHoursExtras | null; keys: string[]; names: string[]; rows: number }>();
  for (const r of rows) {
    const workerId = Number(r.workerId);
    const hours = Number(r.hours);
    if (!workerId || !Number.isFinite(hours) || hours < 0 || hours > 500) {
      skippedRows.push({ name: String(r.name ?? "").trim(), hours: Number.isFinite(hours) ? hours : null });
      continue;
    }
    // розбивка по днях (день місяця → год АБО { зміна: год }) → ключі-дати "YYYY-MM-DD"
    let days: Record<string, FactoryDayValue> | null = null;
    if (r.days && typeof r.days === "object") {
      days = {};
      for (const [d, v] of Object.entries(r.days as Record<string, unknown>)) {
        const dayN = Number(d);
        if (!Number.isInteger(dayN) || dayN < 1 || dayN > 31) continue;
        const norm = normFactoryDayValue(v);
        if (norm != null) days[`${month}-${String(dayN).padStart(2, "0")}`] = norm;
      }
      if (!Object.keys(days).length) days = null;
    }
    const rawKey = typeof r.key === "string" && r.key.trim() ? r.key : (r.extras as any)?.nrOsobowy;
    const extras = normFactoryHoursExtras(r.extras);
    const acc = byWorker.get(workerId);
    if (!acc) {
      byWorker.set(workerId, { hours, days, extras, keys: typeof rawKey === "string" && rawKey.trim() ? [rawKey] : [], names: [String(r.name ?? "")], rows: 1 });
      continue;
    }
    acc.rows++;
    acc.hours += hours;
    acc.days = mergeFactoryDays(acc.days, days);
    if (extras) acc.extras = extras;
    if (typeof rawKey === "string" && rawKey.trim()) acc.keys.push(rawKey);
    acc.names.push(String(r.name ?? ""));
  }
  const merged = [...byWorker.entries()].filter(([, a]) => a.rows > 1)
    .map(([workerId, a]) => ({ workerId, rows: a.rows, hours: Math.round(a.hours * 100) / 100, names: a.names }));
  let saved = 0;
  for (const [workerId, a] of byWorker) {
    // extras Eurocash (нічні/ставка/потроненя): імпорт файла завжди їх виставляє
    // (null для форматів без extras — застарілі значення не залипають)
    await upsertFactoryHours(workerId, month, factoryId, Math.round(a.hours * 100) / 100, source, a.days, a.extras);
    // перший робочий день — з днів імпорту, якщо явок у графіку не було (services/firstWorkDate.ts)
    import("../services/firstWorkDate").then(m => m.ensureFirstWorkDate(workerId)).catch(() => {});
    saved++;
    // Ключ фабрики з підтвердженого рядка (вставка або Nr Osobowy Eurocash) —
    // запам'ятовуємо пару, наступні імпорти заматчаться по ньому без fuzzy.
    // Ключ, зайнятий іншим працівником цієї фабрики, мовчки пропускаємо.
    // У злитого працівника ключ один на профіль — беремо перший.
    const rawKey = a.keys[0];
    if (typeof rawKey === "string" && rawKey.trim()) {
      try {
        await db.insert(workerFactoryCodesTable)
          .values({ workerId, factoryId, code: normFactoryKey(rawKey) })
          .onConflictDoUpdate({
            target: [workerFactoryCodesTable.workerId, workerFactoryCodesTable.factoryId],
            set: { code: normFactoryKey(rawKey) },
          });
      } catch { /* unique (factory, code) — ключ уже за іншим профілем */ }
    }
  }
  // skipped — рядки з некоректними годинами/без профілю (їх години НЕ збережено);
  // merged — працівники, на яких зійшлось кілька рядків (години підсумовано)
  ok(res, { saved, skipped: skippedRows.length, skippedRows, created, merged });
});

// Злиття розбивок по днях двох рядків одного працівника: по даті — сума;
// якщо один бік число, а другий по змінах — зводимо до числа (разом за день).
function mergeFactoryDays(a: Record<string, FactoryDayValue> | null, b: Record<string, FactoryDayValue> | null): Record<string, FactoryDayValue> | null {
  if (!a) return b;
  if (!b) return a;
  const sumOf = (v: FactoryDayValue) => typeof v === "number" ? v : Object.values(v).reduce((s, h) => s + h, 0);
  const out: Record<string, FactoryDayValue> = { ...a };
  for (const [d, v] of Object.entries(b)) {
    const cur = out[d];
    if (cur == null) { out[d] = v; continue; }
    if (typeof cur !== "number" && typeof v !== "number") {
      const m: Record<string, number> = { ...cur };
      for (const [s, h] of Object.entries(v)) m[s] = Math.round(((m[s] ?? 0) + h) * 100) / 100;
      out[d] = m;
    } else out[d] = Math.round((sumOf(cur) + sumOf(v)) * 100) / 100;
  }
  return out;
}

// ── Ключі фабрики: особисті номери працівників у системі фабрики ─────────────
// Довідник пар «працівник ↔ номер» по фабриці; імпорт годин матчить рядки
// спершу по цих ключах (без fuzzy), потім по імені.

router.get("/hours/factory-codes", RW, async (req, res) => {
  const factoryId = Number(req.query.factoryId);
  if (!factoryId) return fail(res, 400, "factoryId обовʼязковий");
  const rows = await db.select({
    id: workerFactoryCodesTable.id, code: workerFactoryCodesTable.code,
    workerId: workerFactoryCodesTable.workerId, workerName: workersTable.fullName,
    isActive: workersTable.isActive,
  }).from(workerFactoryCodesTable)
    .leftJoin(workersTable, eq(workerFactoryCodesTable.workerId, workersTable.id))
    .where(eq(workerFactoryCodesTable.factoryId, factoryId));
  rows.sort((a, b) => (Number(a.code) - Number(b.code)) || a.code.localeCompare(b.code));
  ok(res, rows);
});

// Превʼю вставленого списку «ключ; ім'я» → матчинг імен по базі (нічого не зберігає)
router.post("/hours/factory-codes-parse", RW, async (req, res) => {
  const factoryId = Number(req.body?.factoryId);
  const text = typeof req.body?.text === "string" ? req.body.text : "";
  if (!factoryId || !text.trim()) return fail(res, 400, "factoryId і text обовʼязкові");
  const { parseFactoryCodesText } = await import("../services/factoryHours");
  const parsed = parseFactoryCodesText(text);
  if (!parsed.length) return fail(res, 400, "Не знайдено жодного рядка «ключ — ім'я»");
  const all = await db.select({ id: workersTable.id, fullName: workersTable.fullName, workerCode: workersTable.workerCode, isActive: workersTable.isActive })
    .from(workersTable).where(scopeOf(req) ? workerInScopeSql(scopeOf(req)!) : undefined); // скоуп: матчити лише своїх
  const byId = new Map(all.map(w => [w.id, w]));
  const existing = await db.select().from(workerFactoryCodesTable).where(eq(workerFactoryCodesTable.factoryId, factoryId));
  const codeToWorker = new Map(existing.map(c => [normFactoryKey(c.code), c.workerId]));
  const rows = parsed.map(p => {
    const m = matchWorker(p.name, all, { minCandidate: 0.5, maxCandidates: 8 });
    // ключ уже за ІНШИМ профілем цієї фабрики — показуємо конфлікт у превʼю
    const holderId = codeToWorker.get(normFactoryKey(p.code)) ?? null;
    const conflict = holderId != null && holderId !== m.confident?.id ? byId.get(holderId) : null;
    return {
      code: p.code, name: p.name,
      workerId: m.confident?.id ?? null, matchName: m.confident?.fullName ?? null,
      candidates: m.confident ? [] : m.candidates.map(c => ({ id: c.id, name: c.fullName, active: !!c.isActive })),
      conflictName: conflict?.fullName ?? null,
    };
  });
  ok(res, { rows });
});

// Масове збереження підтвердженого превʼю: upsert пари працівник↔ключ.
// Ключ, зайнятий іншим профілем фабрики, не перезаписується — у conflicts
// (звільни його видаленням старої пари).
router.post("/hours/factory-codes-apply", RW, async (req, res) => {
  const factoryId = Number(req.body?.factoryId);
  const rows: { workerId?: unknown; code?: unknown }[] = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (!factoryId) return fail(res, 400, "factoryId обовʼязковий");
  if (!rows.length) return fail(res, 400, "Порожній список рядків");
  const [fac] = await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!fac) return fail(res, 404, "Фабрику не знайдено");
  let saved = 0;
  const conflicts: string[] = [];
  for (const r of rows) {
    const workerId = Number(r.workerId);
    const code = typeof r.code === "string" ? normFactoryKey(r.code) : "";
    if (!workerId || !code) continue;
    try {
      await db.insert(workerFactoryCodesTable).values({ workerId, factoryId, code })
        .onConflictDoUpdate({
          target: [workerFactoryCodesTable.workerId, workerFactoryCodesTable.factoryId],
          set: { code },
        });
      saved++;
    } catch { conflicts.push(code); }
  }
  ok(res, { saved, skipped: rows.length - saved, conflicts });
});

router.delete("/hours/factory-codes/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return fail(res, 400, "Невірний id");
  await db.delete(workerFactoryCodesTable).where(eq(workerFactoryCodesTable.id, id));
  ok(res, { ok: true });
});

// ── Виключення з місяця обліку («прибрати зі списку» / відпустка / не приступив) ──
// Ховає лише авто-доданий нульовий рядок працівника в місяці; реальні дані
// (явки/рапорт/години фабрики) повертають рядок незалежно від виключення.

router.post("/hours/exclusions", RW, async (req, res) => {
  const month = String(req.body?.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "month=YYYY-MM обовʼязковий");
  const items: { workerId?: unknown; reason?: unknown }[] = Array.isArray(req.body?.items) ? req.body.items : [];
  if (!items.length) return fail(res, 400, "Порожній список");
  let saved = 0;
  for (const it of items) {
    const workerId = Number(it.workerId);
    const reason = ["manual", "vacation", "not_started"].includes(String(it.reason)) ? String(it.reason) : "manual";
    if (!workerId) continue;
    await db.insert(hoursMonthExclusionsTable).values({ workerId, month, reason })
      .onConflictDoUpdate({ target: [hoursMonthExclusionsTable.workerId, hoursMonthExclusionsTable.month], set: { reason } });
    saved++;
  }
  ok(res, { saved });
});

router.post("/hours/exclusions-remove", RW, async (req, res) => {
  const month = String(req.body?.month || "");
  const workerIds: number[] = Array.isArray(req.body?.workerIds) ? req.body.workerIds.map(Number).filter(Boolean) : [];
  if (!/^\d{4}-\d{2}$/.test(month) || !workerIds.length) return fail(res, 400, "month і workerIds обовʼязкові");
  await db.delete(hoursMonthExclusionsTable)
    .where(and(eq(hoursMonthExclusionsTable.month, month), inArray(hoursMonthExclusionsTable.workerId, workerIds)));
  ok(res, { ok: true });
});

// Остання дата даних працівників (явки затверджених тижнів, дні/місяці годин
// фабрики, рапорти) — попередження про конфлікт при звільненні ранішою датою:
// «звільняєш з 1.07, а в нього явки до 5.07».
router.post("/hours/last-activity", RW, async (req, res) => {
  const workerIds: number[] = Array.isArray(req.body?.workerIds) ? req.body.workerIds.map(Number).filter(Boolean) : [];
  if (!workerIds.length) return fail(res, 400, "workerIds обовʼязкові");
  const { loadLastActivity } = await import("../services/lastActivity");
  const last = await loadLastActivity(workerIds);
  ok(res, { last: [...last.entries()].map(([workerId, v]) => ({ workerId, date: v.date, source: v.source })) });
});

// Звільнення з обліку годин — НЕ одразу, а задачею графіковому фабрики (рішення власника 05.11.2026:
// на початку листопада 29 людей звільнили однією датою 01.10, хоча останні зміни були 4–28.09):
// людей ховаємо з місяця («очікує звільнення»), графіковий у задачі бачить останній слід кожного
// й звільняє перевіреною датою — services/fireReview.ts.
router.post("/hours/fire-review", RW, async (req, res) => {
  const month = String(req.body?.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "month=YYYY-MM обовʼязковий");
  const items = (Array.isArray(req.body?.items) ? req.body.items : [])
    .map((it: { workerId?: unknown; factoryId?: unknown }) => ({ workerId: Number(it?.workerId), factoryId: it?.factoryId != null && it.factoryId !== "" ? Number(it.factoryId) : null }))
    .filter((it: { workerId: number }) => it.workerId > 0);
  if (!items.length) return fail(res, 400, "Порожній список");
  const { requestFireReview } = await import("../services/fireReview");
  const me = (req as AuthedRequest).admin?.adminId ?? null;
  // скоуп-адмін: задача лише на свою фабрику (людина з основною фабрикою поза скоупом іде по чинній своїй)
  const frScope = (req as AuthedRequest).admin?.scope ?? null;
  const tasks = await requestFireReview({ items, month, actorAdminId: me, factoryAllowed: frScope ? (fid => factoryInScope(frScope, fid)) : undefined });
  ok(res, { tasks, added: tasks.reduce((s, t) => s + t.added, 0) });
});

// Позмінна звірка для листа: коли рапорт ≠ фабрика, але рапорт = нашим
// підтвердженим явкам (водій/графікова), і файл фабрики має розбивку по днях —
// віддаємо конкретні дні, де наші явки розходяться з таблицею фабрики.
router.get("/hours/day-compare", RW, async (req, res) => {
  const month = String(req.query.month || "");
  const factoryId = Number(req.query.factoryId);
  if (!factoryId || !/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "factoryId та month обовʼязкові");
  const [y, m] = month.split("-").map(Number);
  const monthStart = `${month}-01`;
  const monthEnd = m! === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, "0")}-01`;
  const fh = await db.select().from(factoryHoursTable)
    .where(and(eq(factoryHoursTable.month, month), eq(factoryHoursTable.factoryId, factoryId)));
  const withDays = fh.filter(r => r.days && Object.keys(r.days).length);
  if (!withDays.length) return ok(res, { workers: [] });
  const workerIds = withDays.map(r => r.workerId);
  const reports = await db.select({ workerId: monthlyReportsTable.workerId, hours: monthlyReportsTable.hoursReported })
    .from(monthlyReportsTable)
    .where(and(eq(monthlyReportsTable.month, month), eq(monthlyReportsTable.factoryId, factoryId), inArray(monthlyReportsTable.workerId, workerIds)));
  const repBy = new Map(reports.map(r => [r.workerId, r.hours]));
  const [facFull] = await db.select().from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  // наші підтверджені явки (approved-тижні, present) по днях
  const att = await db.select({
    workerId: scheduleEntriesTable.workerId, shift: scheduleEntriesTable.shift,
    hoursOverride: scheduleEntriesTable.hoursOverride, day: scheduleEntriesTable.dayOfWeek,
    weekStart: scheduleWeeksTable.weekStart,
  }).from(scheduleEntriesTable)
    .leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(
      accountingWeekSql, eq(scheduleEntriesTable.status, "present"),
      eq(scheduleEntriesTable.factoryId, factoryId), inArray(scheduleEntriesTable.workerId, workerIds),
      gte(scheduleWeeksTable.weekStart, weekFromForMonth(monthStart)), lt(scheduleWeeksTable.weekStart, monthEnd),
    ));
  const ourBy = new Map<number, Map<string, { hours: number; shifts: string[] }>>();
  for (const e of att) {
    if (!e.workerId) continue;
    const date = entryDateStr(String(e.weekStart), e.day);
    if (date < monthStart || date >= monthEnd) continue;
    const byDate = ourBy.get(e.workerId) ?? ourBy.set(e.workerId, new Map()).get(e.workerId)!;
    const cur = byDate.get(date) ?? byDate.set(date, { hours: 0, shifts: [] }).get(date)!;
    cur.hours += e.hoursOverride ?? factoryShiftHours(facFull, e.shift as any);
    cur.shifts.push(String(e.shift));
  }
  const workers: { workerId: number; days: { date: string; our: number; ourShifts: string[]; factory: number }[] }[] = [];
  for (const r of withDays) {
    const rep = repBy.get(r.workerId);
    if (rep == null || Math.abs(rep - r.hours) <= 0.01) continue; // тотали сходяться / рапорту нема
    const our = ourBy.get(r.workerId) ?? new Map<string, { hours: number; shifts: string[] }>();
    const ourTotal = round2([...our.values()].reduce((s, d) => s + d.hours, 0));
    if (Math.abs(rep - ourTotal) > 0.01) continue; // явки не підтверджують рапорт — днями не аргументуємо
    const dates = [...new Set([...our.keys(), ...Object.keys(r.days!)])].sort();
    const days = dates
      .map(d => ({ date: d, our: round2(our.get(d)?.hours ?? 0), ourShifts: our.get(d)?.shifts ?? [], factory: round2(r.days![d] != null ? factoryDayTotal(r.days![d]!) : 0) }))
      .filter(x => Math.abs(x.our - x.factory) > 0.01);
    if (days.length) workers.push({ workerId: r.workerId, days });
  }
  ok(res, { workers });
});

// Лист клієнту про розбіжності годин: тіло генерує веб (живий драфт), сервер
// прикріплює PDF-рапорти працівників з Drive як докази і шле через SMTP.
// Отримувачі листа з обліку годин: масив або рядок «через кому/крапку з комою»
// (адреси з бази фабрики + дописані вручну). Елементи масиву теж ріжуться по
// роздільниках — legacy factories.client_email приходить одним рядком з комами.
// null = хоч одна адреса некоректна.
function parseEmailList(raw: unknown): string[] | null {
  const parts = (Array.isArray(raw) ? raw.map(String) : [String(raw ?? "")]).flatMap(s => s.split(/[,;]/));
  const list = [...new Set(parts.map(s => s.trim().toLowerCase()).filter(Boolean))];
  if (!list.length || list.some(a => !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(a))) return null;
  return list;
}

// weekStart (28.10.2026, тижнева фабрика): лист за тиждень — вкладення з weekly_reports (фото рапорту тижня).
router.post("/hours/discrepancy-email", RW, async (req, res) => {
  const month = String(req.body?.month || "");
  const factoryId = Number(req.body?.factoryId);
  const subject = String(req.body?.subject || "").trim();
  const body = String(req.body?.body || "").trim();
  const attachWorkerIds: number[] = Array.isArray(req.body?.attachWorkerIds) ? req.body.attachWorkerIds.map(Number).filter(Boolean) : [];
  const weekStart = typeof req.body?.weekStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.weekStart) ? String(req.body.weekStart) : null;
  if (!factoryId || (!weekStart && !/^\d{4}-\d{2}$/.test(month))) return fail(res, 400, "factoryId та month (або weekStart) обовʼязкові");
  if (!subject || !body) return fail(res, 400, "Тема і текст листа обовʼязкові");
  const toList = parseEmailList(req.body?.to);
  if (!toList) return fail(res, 400, "Некоректний email отримувача");
  const to = toList.join(", ");
  // PDF-рапорти вибраних працівників по цій фабриці (докази розбіжностей)
  const attachments: { filename: string; content: Buffer }[] = [];
  const missing: string[] = [];
  if (attachWorkerIds.length) {
    const reps = weekStart
      ? await db.select({ workerId: weeklyReportsTable.workerId, link: weeklyReportsTable.photoLink }).from(weeklyReportsTable)
          .where(and(eq(weeklyReportsTable.weekStart, weekStart), eq(weeklyReportsTable.factoryId, factoryId), inArray(weeklyReportsTable.workerId, attachWorkerIds)))
      : await db.select({ workerId: monthlyReportsTable.workerId, link: monthlyReportsTable.photoLink })
          .from(monthlyReportsTable)
          .where(and(eq(monthlyReportsTable.month, month), eq(monthlyReportsTable.factoryId, factoryId), inArray(monthlyReportsTable.workerId, attachWorkerIds)));
    const linkByWorker = new Map(reps.map(r => [r.workerId, r.link]));
    const names = await db.select({ id: workersTable.id, fullName: workersTable.fullName })
      .from(workersTable).where(inArray(workersTable.id, attachWorkerIds));
    const { downloadDriveFileByLink } = await import("../services/drive");
    for (const w of names) {
      const link = linkByWorker.get(w.id);
      if (!link) { missing.push(w.fullName); continue; }
      const file = await downloadDriveFileByLink(link);
      if (!file) { missing.push(w.fullName); continue; }
      attachments.push({ filename: file.name, content: file.buffer });
    }
  }
  try {
    const { sendEmailWithAttachments } = await import("../services/email");
    await sendEmailWithAttachments(toList.join(", "), subject, body, attachments);
  } catch (e: any) {
    logger.error({ err: e }, "discrepancy email failed");
    return fail(res, 500, e?.message ?? "Помилка надсилання email");
  }
  ok(res, { sent: true, to, attached: attachments.length, missingReports: missing });
});

// Zestawienie godzin клієнту: Excel з однією обраною колонкою годин (графік /
// рапорт / фабрика) у вкладенні; тіло листа генерує веб (як лист про розбіжності).
// attachExcel=false — лише лист без вкладення (список годин уже в тексті).
router.post("/hours/statement-email", RW, async (req, res) => {
  const month = String(req.body?.month || "");
  const factoryId = Number(req.body?.factoryId);
  const subject = String(req.body?.subject || "").trim();
  const body = String(req.body?.body || "").trim();
  const source = req.body?.source;
  const weekStart = typeof req.body?.weekStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.weekStart) ? String(req.body.weekStart) : undefined;
  const { buildReportHoursExcel, isStatementSource } = await import("../services/drive");
  if (!factoryId || (!weekStart && !/^\d{4}-\d{2}$/.test(month))) return fail(res, 400, "factoryId та month (або weekStart) обовʼязкові");
  if (!isStatementSource(source)) return fail(res, 400, "source: hours | report | factoryHours");
  if (!subject || !body) return fail(res, 400, "Тема і текст листа обовʼязкові");
  const toList = parseEmailList(req.body?.to);
  if (!toList) return fail(res, 400, "Некоректний email отримувача");
  const withCode = req.body?.withCode !== false;
  const attachExcel = req.body?.attachExcel !== false;
  const cols: import("../services/drive").HoursXlsxColKey[] = withCode ? ["code", "name", source] : ["name", source];
  const { buffer, facName, rowCount, total } = await buildReportHoursExcel(month, factoryId, { cols, statement: source, weekStart });
  if (!rowCount) return fail(res, 400, weekStart ? "У вибраній колонці немає годин за цей тиждень" : "У вибраній колонці немає годин за цей місяць");
  const filename = `Zestawienie godzin ${facName ? `${facName} ` : ""}${weekStart ? `tydzien ${weekStart}` : month}.xlsx`;
  try {
    const { sendEmailWithAttachments } = await import("../services/email");
    await sendEmailWithAttachments(toList.join(", "), subject, body, attachExcel ? [{ filename, content: buffer }] : []);
  } catch (e: any) {
    logger.error({ err: e }, "statement email failed");
    return fail(res, 500, e?.message ?? "Помилка надсилання email");
  }
  ok(res, { sent: true, to: toList.join(", "), rows: rowCount, total, attached: attachExcel });
});

// Download an Excel of monthly hours. Optional query params:
//   cols=code,name,factory,report,factoryHours,diff,status — which columns to include
//   errorsOnly=1 — only rows where report ↔ factory hours disagree (mismatch/partial)
router.get("/hours/report-excel", RW, async (req, res) => {
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const factoryId = req.query.factoryId ? Number(req.query.factoryId) : undefined;
  const { buildReportHoursExcel, HOURS_XLSX_COLS, isStatementSource } = await import("../services/drive");
  const validKeys = new Set<string>(HOURS_XLSX_COLS.map(c => c.key));
  const cols = String(req.query.cols ?? "").split(",").map(s => s.trim()).filter(s => validKeys.has(s)) as
    import("../services/drive").HoursXlsxColKey[];
  const errorsOnly = req.query.errorsOnly === "1" || req.query.errorsOnly === "true";
  // statement=hours|report|factoryHours — «Zestawienie godzin» з однією колонкою годин
  const statement = isStatementSource(req.query.statement) ? req.query.statement : undefined;
  // weekStart=YYYY-MM-DD (понеділок) — тиждень тижневої фабрики (потрібен factoryId)
  const weekStart = typeof req.query.weekStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.weekStart) && factoryId ? req.query.weekStart : undefined;
  const { buffer, facName } = await buildReportHoursExcel(month, factoryId, { cols, errorsOnly, statement, weekStart });
  const namePart = facName ? `${facName} ` : "";
  const suffix = errorsOnly ? " rozbieżności" : "";
  const base = statement ? "Zestawienie godzin" : `Godziny${suffix}`;
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(`${base} ${namePart}${weekStart ? `tydzien ${weekStart}` : month}.xlsx`)}"`);
  res.send(buffer);
});

// ─── Finance (owner only): live invoice + labor cost + profit per factory ────────
async function getFinanceRates(): Promise<FinanceRates> {
  const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "finance_rates"));
  if (!row) return DEFAULT_RATES;
  try { return { ...DEFAULT_RATES, ...JSON.parse(row.value) }; } catch { return DEFAULT_RATES; }
}

// Per-(factory, position) gross hourly rate overrides → effective rate resolver.
async function getPositionRates(): Promise<Map<string, number>> {
  const rows = await db.select({ factoryId: factoryPositionsTable.factoryId, positionId: factoryPositionsTable.positionId, rate: factoryPositionsTable.rate }).from(factoryPositionsTable);
  const m = new Map<string, number>();
  for (const r of rows) if (r.rate != null) m.set(`${r.factoryId}-${r.positionId}`, r.rate);
  return m;
}
// Per-(factory, position) CLIENT invoice rate overrides.
async function getPositionInvoiceRates(): Promise<Map<string, number>> {
  const rows = await db.select({ factoryId: factoryPositionsTable.factoryId, positionId: factoryPositionsTable.positionId, invoiceRate: factoryPositionsTable.invoiceRate }).from(factoryPositionsTable);
  const m = new Map<string, number>();
  for (const r of rows) if (r.invoiceRate != null) m.set(`${r.factoryId}-${r.positionId}`, r.invoiceRate);
  return m;
}
const effRate = (m: Map<string, number>, factoryId: number | null | undefined, positionId: number | null | undefined, base: number): number =>
  (factoryId != null && positionId != null && m.get(`${factoryId}-${positionId}`) != null) ? m.get(`${factoryId}-${positionId}`)! : base;

const ymdStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Calendar months fully covered by [start, end) — a worker's monthly report is a single
// figure for a whole month, so it can only override hours when the month fits entirely.
function fullMonthsIn(start: string, end: string): string[] {
  const months: string[] = [];
  let d = new Date(start + "T00:00:00");
  if (d.getDate() !== 1) d = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  while (ymdStr(new Date(d.getFullYear(), d.getMonth() + 1, 1)) <= end) {
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    d = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  }
  return months;
}

// Compute finance for an arbitrary [start, end) range (approved schedules only).
// Each shift counts under its actual calendar date, not the week's Monday — a week
// straddling the range edge contributes only the days that fall inside.
// For months fully inside the range, a submitted worker report (monthly_reports)
// overrides the schedule-derived hours for that worker+factory+month.
async function computeFinanceRange(start: string, end: string, rates: FinanceRates) {
  const facRows = await db.select().from(factoriesTable);
  const facById = new Map<number, typeof facRows[number]>(facRows.map(f => [f.id, f]));
  const posRates = await getPositionRates();
  const posInvoice = await getPositionInvoiceRates();
  const rows = await db
    .select({
      workerId: scheduleEntriesTable.workerId, factoryId: scheduleEntriesTable.factoryId, shift: scheduleEntriesTable.shift,
      hoursOverride: scheduleEntriesTable.hoursOverride,
      day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart,
      positionId: effectivePositionSql(workersTable.id, scheduleEntriesTable.factoryId, workersTable.positionId), // посада на фабриці (#12) — ставка посади фабрики
      rate: workersTable.hourlyRate, isStudent: workersTable.isStudent, under26: workersTable.under26,
      legalStatus: workersTable.legalStatus, birthDate: workersTable.birthDate,
    })
    .from(scheduleEntriesTable)
    .leftJoin(workersTable, eq(scheduleEntriesTable.workerId, workersTable.id))
    .leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(accountingWeekSql, gte(scheduleWeeksTable.weekStart, weekFromForMonth(start)), lt(scheduleWeeksTable.weekStart, end), eq(scheduleEntriesTable.status, "present")));
  // aggregate hours per (factory, worker, position, month) — payroll/invoice are linear so per-portion is exact.
  // position matters because both pay rate and client invoice rate can vary by position;
  // month matters because report overrides apply per month.
  type Portion = { factoryId: number; workerId: number; positionId: number | null; month: string; rate: number; invoiceRate: number; isStudent: boolean; under26: boolean; hours: number };
  const wf = new Map<string, Portion>();
  for (const r of rows) {
    if (!r.workerId || r.factoryId == null) continue;
    const date = entryDateStr(String(r.weekStart), r.day);
    if (date < start || date >= end) continue;
    const month = date.slice(0, 7);
    const fac = facById.get(r.factoryId);
    const key = `${r.factoryId}:${r.workerId}:${r.positionId ?? 0}:${month}`;
    if (!wf.has(key)) wf.set(key, {
      factoryId: r.factoryId, workerId: r.workerId, positionId: r.positionId ?? null, month,
      rate: effRate(posRates, r.factoryId, r.positionId, r.rate ?? rates.defaultRate),
      invoiceRate: effRate(posInvoice, r.factoryId, r.positionId, fac?.invoiceRate ?? 0),
      ...stud26Of(r), hours: 0,
    });
    wf.get(key)!.hours += r.hoursOverride ?? factoryShiftHours(fac, r.shift as any);
  }
  // Worker monthly reports take precedence over schedule hours.
  const months = fullMonthsIn(start, end);
  if (months.length) {
    const reports = await db.select({ workerId: monthlyReportsTable.workerId, factoryId: monthlyReportsTable.factoryId, month: monthlyReportsTable.month, hours: monthlyReportsTable.hoursReported })
      .from(monthlyReportsTable).where(inArray(monthlyReportsTable.month, months));
    if (reports.length) {
      // group schedule portions by (factory, worker, month) so a report can rescale them
      const byFwm = new Map<string, { keys: string[]; hours: number }>();
      for (const [key, e] of wf) {
        const k = `${e.factoryId}:${e.workerId}:${e.month}`;
        if (!byFwm.has(k)) byFwm.set(k, { keys: [], hours: 0 });
        const g = byFwm.get(k)!;
        g.keys.push(key); g.hours += e.hours;
      }
      const repWorkers = await db.select({
        id: workersTable.id, factoryId: workersTable.factoryId, positionId: workersTable.positionId,
        rate: workersTable.hourlyRate, isStudent: workersTable.isStudent, under26: workersTable.under26,
        legalStatus: workersTable.legalStatus, birthDate: workersTable.birthDate,
      }).from(workersTable).where(inArray(workersTable.id, [...new Set(reports.map(r => r.workerId))]));
      const wById = new Map(repWorkers.map(w => [w.id, w]));
      const repPos = await loadFactoryPositions(repWorkers.map(w => w.id)); // посада на фабриці рапорту (#12)
      for (const rep of reports) {
        const w = wById.get(rep.workerId);
        // legacy reports without a factory → the factory where the worker has hours that month, preferring the current one
        let facId = rep.factoryId;
        if (facId == null) {
          const wGroups = [...byFwm.keys()].filter(k => k.split(":")[1] === String(rep.workerId) && k.endsWith(`:${rep.month}`));
          const curKey = `${w?.factoryId}:${rep.workerId}:${rep.month}`;
          facId = wGroups.includes(curKey) ? w!.factoryId! : wGroups.length ? Number(wGroups[0]!.split(":")[0]) : (w?.factoryId ?? null);
        }
        if (facId == null) continue;
        const grp = byFwm.get(`${facId}:${rep.workerId}:${rep.month}`);
        if (grp && grp.hours > 0) {
          // rescale the schedule portions proportionally — keeps the per-position rate split
          const scale = rep.hours / grp.hours;
          for (const key of grp.keys) wf.get(key)!.hours *= scale;
        } else if (w) {
          // report without any marked shifts — count it at the worker's current position/rate
          const fac = facById.get(facId);
          const wPos = resolvePositionId(w.positionId, repPos.get(w.id), facId);
          wf.set(`${facId}:${rep.workerId}:${wPos ?? 0}:${rep.month}`, {
            factoryId: facId, workerId: rep.workerId, positionId: wPos ?? null, month: rep.month,
            rate: effRate(posRates, facId, wPos, w.rate ?? rates.defaultRate),
            invoiceRate: effRate(posInvoice, facId, wPos, fac?.invoiceRate ?? 0),
            ...stud26Of(w), hours: rep.hours,
          });
        }
      }
    }
  }
  const perFactory = new Map<number, any>();
  for (const f of facRows) perFactory.set(f.id, { factoryId: f.id, name: f.name, invoiceRate: f.invoiceRate ?? null, hours: 0, invoiceNet: 0, salaryGross: 0, zusEmployer: 0, laborCost: 0, people: new Set<number>() });
  const allPeople = new Set<number>();
  for (const e of wf.values()) {
    const pf = perFactory.get(e.factoryId); if (!pf) continue;
    pf.hours += e.hours;
    pf.invoiceNet += e.hours * (e.invoiceRate ?? 0);
    const p = calcPayroll(e.hours * e.rate, e.isStudent, e.under26, rates);
    pf.salaryGross += p.gross;
    pf.zusEmployer += p.erTotal;
    pf.laborCost += p.laborCost;
    pf.people.add(e.workerId);
    allPeople.add(e.workerId);
  }
  const factories = [...perFactory.values()].filter(pf => pf.hours > 0).map(pf => {
    const invoiceNet = round2(pf.invoiceNet);
    const invoiceVat = round2(invoiceNet * (rates.vat / 100));
    const laborCost = round2(pf.laborCost);
    const profit = round2(invoiceNet - laborCost);
    return {
      factoryId: pf.factoryId, name: pf.name, invoiceRate: pf.invoiceRate, hasRate: pf.invoiceRate != null || pf.invoiceNet > 0,
      hours: round2(pf.hours), workers: pf.people.size, people: pf.people.size,
      invoiceNet, invoiceVat, invoiceGross: round2(invoiceNet + invoiceVat),
      salaryGross: round2(pf.salaryGross), zusEmployer: round2(pf.zusEmployer),
      laborCost, profit, margin: invoiceNet > 0 ? Math.round((profit / invoiceNet) * 100) : null,
    };
  }).sort((a, b) => b.profit - a.profit);
  const sum = (k: string) => round2(factories.reduce((s, f) => s + (f as any)[k], 0));
  const totals = {
    hours: sum("hours"), invoiceNet: sum("invoiceNet"), invoiceVat: sum("invoiceVat"),
    invoiceGross: sum("invoiceGross"), salaryGross: sum("salaryGross"), zusEmployer: sum("zusEmployer"),
    laborCost: sum("laborCost"), profit: sum("profit"),
    people: allPeople.size,
  };
  return { factories, totals };
}

// month range helper → [start, end)
function monthBounds(month: string) {
  const [y, m] = month.split("-").map(Number);
  return { start: `${month}-01`, end: ymdStr(new Date(y!, m!, 1)) };
}

router.get("/finance", requireCap("viewFinance"), async (req, res) => {
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const rates = await getFinanceRates();
  const { start, end } = monthBounds(month);
  const cur = await computeFinanceRange(start, end, rates);
  const [y, m] = month.split("-").map(Number);
  const prevDate = new Date(y!, m! - 2, 1);
  const prevMonth = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`;
  const pb = monthBounds(prevMonth);
  const prev = await computeFinanceRange(pb.start, pb.end, rates);
  ok(res, { month, ...cur, prev: { month: prevMonth, totals: prev.totals } });
});

// ─── Finance rate settings (owner) ───────────────────────────────────────────────
router.get("/finance/settings", requireCap("viewFinance"), async (_req, res) => {
  ok(res, await getFinanceRates());
});
router.put("/finance/settings", requireCap("viewFinance"), async (req, res) => {
  const body = req.body ?? {};
  const current = await getFinanceRates();
  const next: any = { ...current };
  for (const k of Object.keys(DEFAULT_RATES) as (keyof FinanceRates)[]) {
    const v = Number(body[k]);
    if (Number.isFinite(v) && v >= 0) next[k] = v;
  }
  await db.insert(settingsTable).values({ key: "finance_rates", value: JSON.stringify(next), updatedAt: new Date() })
    .onConflictDoUpdate({ target: settingsTable.key, set: { value: JSON.stringify(next), updatedAt: new Date() } });
  ok(res, next);
});

// ─── Finance comparison (owner): turnover/profit/hours/people, per factory + company ──
router.get("/finance/compare", requireCap("viewFinance"), async (req, res) => {
  const mode = String(req.query.mode || "mtd"); // mtd | mom | yoy_month | yoy
  const rates = await getFinanceRates();
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(); // m 0-based
  const day = now.getDate();
  let curStart: Date, curEnd: Date, cmpStart: Date, cmpEnd: Date, curLabel: string, cmpLabel: string;
  const monthName = (d: Date) => d.toLocaleDateString("uk-UA", { month: "long", year: "numeric" });
  if (mode === "mom") {
    curStart = new Date(y, m, 1); curEnd = new Date(y, m + 1, 1);
    cmpStart = new Date(y, m - 1, 1); cmpEnd = new Date(y, m, 1);
    curLabel = monthName(curStart); cmpLabel = monthName(cmpStart);
  } else if (mode === "yoy_month") {
    curStart = new Date(y, m, 1); curEnd = new Date(y, m + 1, 1);
    cmpStart = new Date(y - 1, m, 1); cmpEnd = new Date(y - 1, m + 1, 1);
    curLabel = monthName(curStart); cmpLabel = monthName(cmpStart);
  } else if (mode === "yoy") {
    curStart = new Date(y, 0, 1); curEnd = new Date(y + 1, 0, 1);
    cmpStart = new Date(y - 1, 0, 1); cmpEnd = new Date(y, 0, 1);
    curLabel = String(y); cmpLabel = String(y - 1);
  } else { // mtd — month-to-date vs same day-span last month
    curStart = new Date(y, m, 1); curEnd = new Date(y, m, day + 1);
    cmpStart = new Date(y, m - 1, 1); cmpEnd = new Date(y, m - 1, day + 1);
    curLabel = `${monthName(curStart)} (1–${day})`; cmpLabel = `${monthName(cmpStart)} (1–${day})`;
  }
  const cur = await computeFinanceRange(ymdStr(curStart), ymdStr(curEnd), rates);
  const cmp = await computeFinanceRange(ymdStr(cmpStart), ymdStr(cmpEnd), rates);
  // merge per-factory (union of factories present in either period)
  const ids = new Set<number>([...cur.factories.map(f => f.factoryId), ...cmp.factories.map(f => f.factoryId)]);
  const curById = new Map(cur.factories.map(f => [f.factoryId, f]));
  const cmpById = new Map(cmp.factories.map(f => [f.factoryId, f]));
  const pick = (f: any) => f ? { turnover: f.invoiceNet, profit: f.profit, hours: f.hours, people: f.people } : { turnover: 0, profit: 0, hours: 0, people: 0 };
  const factories = [...ids].map(id => {
    const c = curById.get(id), p = cmpById.get(id);
    return { factoryId: id, name: (c ?? p)!.name, current: pick(c), compare: pick(p) };
  }).sort((a, b) => b.current.turnover - a.current.turnover);
  const companyOf = (t: any) => ({ turnover: t.invoiceNet, profit: t.profit, hours: t.hours, people: t.people });
  ok(res, {
    mode,
    current: { label: curLabel }, compare: { label: cmpLabel },
    company: { current: companyOf(cur.totals), compare: companyOf(cmp.totals) },
    factories,
  });
});

// ─── Absences with reasons for a month (from approved schedule) ──────────────────
// Стандарт/ефективний штраф — спільний канон з перенесенням у сводну (lib/absences.ts)

router.get("/absences", RW, async (req, res) => {
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const [y, m] = month.split("-").map(Number);
  const monthStart = `${month}-01`;
  const monthEnd = m! === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, "0")}-01`; // first day of next month (tz-safe)
  const rows = await db
    .select({
      entryId: scheduleEntriesTable.id, workerId: scheduleEntriesTable.workerId,
      name: workersTable.fullName, code: workersTable.workerCode, factory: factoriesTable.name, city: factoriesTable.city,
      day: scheduleEntriesTable.dayOfWeek, shift: scheduleEntriesTable.shift, reason: scheduleEntriesTable.absenceReason,
      explainedAt: scheduleEntriesTable.absenceExplainedAt,
      excusedFlag: scheduleEntriesTable.absenceExcused, penaltyOverride: scheduleEntriesTable.absencePenalty,
      deductedMonth: scheduleEntriesTable.absenceDeductedMonth, deductedAmount: scheduleEntriesTable.absenceDeductedAmount,
      officeNote: scheduleEntriesTable.absenceOfficeNote,
      weekStart: scheduleWeeksTable.weekStart,
    })
    .from(scheduleEntriesTable)
    .leftJoin(workersTable, eq(scheduleEntriesTable.workerId, workersTable.id))
    .leftJoin(factoriesTable, eq(scheduleEntriesTable.factoryId, factoriesTable.id))
    .leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(eq(scheduleWeeksTable.status, "approved"), gte(scheduleWeeksTable.weekStart, weekFromForMonth(monthStart)), lt(scheduleWeeksTable.weekStart, monthEnd), eq(scheduleEntriesTable.status, "absent"),
      scopeOf(req) ? factoryInScopeSql(scopeOf(req)!, scheduleEntriesTable.factoryId) : undefined)); // скоуп: пропуски лише своїх фабрик
  const absences = rows
    .map(r => ({
      entryId: r.entryId, workerId: r.workerId, name: r.name, code: r.code, factory: r.factory, city: r.city,
      date: entryDateStr(String(r.weekStart), r.day), day: r.day, shift: r.shift, reason: r.reason,
      explainedAt: r.explainedAt, // коли працівник вніс пояснення в боті (NULL = причину поставив адмін/водій)
      excused: !!r.reason,
      justified: !!r.excusedFlag, // «виправдано» адміном: не рахується в кількість/штраф
      penalty: absencePenaltyOf({ absenceExcused: r.excusedFlag, absencePenalty: r.penaltyOverride }),
      penaltyOverride: r.penaltyOverride, // NULL = стандарт (для UI-редактора)
      deductedMonth: r.deductedMonth, // YYYY-MM сводної, куди перенесено штраф (NULL = ні)
      deductedAmount: r.deductedAmount,
      officeNote: r.officeNote, // внутрішня нотатка офісу (#29) — працівник її не бачить
    }))
    .filter(a => a.date >= monthStart && a.date < monthEnd) // keep only days that fall inside the queried month
    .sort((a, b) => b.date.localeCompare(a.date) || (a.name ?? "").localeCompare(b.name ?? "", "uk"));
  const files = await absenceFilesFor(absences.map(a => a.entryId));
  for (const a of absences as any[]) a.attachments = files.get(a.entryId) ?? [];
  // листування офіс↔працівник по пропуску (services/absenceMessages.ts)
  const { absenceMessagesFor } = await import("../services/absenceMessages");
  const msgs = await absenceMessagesFor(absences.map(a => a.entryId));
  for (const a of absences as any[]) a.messages = msgs.get(a.entryId) ?? [];
  // Кількісні підсумки рахуються БЕЗ виправданих (justified) пропусків
  const counted = absences.filter(a => !a.justified);
  const noShow = counted.filter(a => !a.excused).length;
  const penaltyTotal = Math.round(absences.reduce((s, a) => s + a.penalty, 0) * 100) / 100;
  ok(res, {
    month, absences, total: counted.length, excused: counted.length - noShow, noShow,
    justified: absences.length - counted.length, penaltyTotal, defaultPenalty: DEFAULT_ABSENCE_PENALTY,
  });
});

// Написати працівнику щодо пропуску (20.09.2026): повідомлення в бот мовою працівника з кнопками
// «Відповісти» / «Додати файл» — відкриває йому вікно повторного пояснення. body: { text }
router.post("/absences/:entryId/message", RW, async (req, res) => {
  const id = Number(req.params.entryId);
  const text = String(req.body?.text ?? "").trim();
  if (!Number.isInteger(id) || !text) return fail(res, 400, "Потрібен текст повідомлення");
  if (text.length > 2000) return fail(res, 400, "Повідомлення до 2000 символів");
  try {
    const { sendAbsenceMessage } = await import("../services/absenceMessages");
    const r = await sendAbsenceMessage({ entryId: id, adminId: (req as AuthedRequest).admin?.adminId ?? null, text });
    ok(res, r);
  } catch (e: any) { fail(res, 400, e?.message ?? "Помилка"); }
});

// Масове нагадування про невиправдані пропуски місяця (кнопка на /absences). body: { month, workerIds? }
router.post("/absences/remind", RW, async (req, res) => {
  const month = String(req.body?.month ?? "");
  if (!/^\d{4}-\d{2}$/.test(month)) return fail(res, 400, "month = YYYY-MM");
  let workerIds = Array.isArray(req.body?.workerIds) ? (req.body.workerIds as unknown[]).map(Number).filter(Number.isInteger) : undefined;
  // скоуп-адмін без явного списку — лише свої люди (гейт тіла звірив явний список)
  const arScope = scopeOf(req);
  if (arScope && !workerIds) workerIds = (await db.select({ id: workersTable.id }).from(workersTable).where(workerInScopeSql(arScope))).map(w => w.id);
  try {
    const { remindUnexcusedAbsences } = await import("../services/absenceMessages");
    ok(res, await remindUnexcusedAbsences(month, (req as AuthedRequest).admin?.adminId ?? null, { workerIds }));
  } catch (e: any) { fail(res, 400, e?.message ?? "Помилка"); }
});

// Виправдання пропуску / коригування штрафу / нотатка офісу.
// body: { justified?: boolean; penalty?: number|null; officeNote?: string|null }
// penalty: null = повернути стандарт, 0 = анулювати, число = свій розмір (zł).
// officeNote (#29): внутрішня примітка до дня пропуску, порожнє/null — прибрати; грошей не чіпає,
// тож правиться й після перенесення штрафу в сводну.
router.patch("/absences/:entryId", RW, async (req, res) => {
  const id = Number(req.params.entryId);
  if (!Number.isInteger(id)) return fail(res, 400, "Невірний id");
  const [entry] = await db.select({ id: scheduleEntriesTable.id, status: scheduleEntriesTable.status, deductedMonth: scheduleEntriesTable.absenceDeductedMonth })
    .from(scheduleEntriesTable).where(eq(scheduleEntriesTable.id, id));
  if (!entry) return fail(res, 404, "Запис не знайдено");
  if (entry.status !== "absent") return fail(res, 400, "Запис не є пропуском");
  const body = req.body ?? {};
  const patch: Partial<{ absenceExcused: boolean; absencePenalty: number | null; absenceOfficeNote: string | null }> = {};
  if ("officeNote" in body) {
    const note = body.officeNote == null ? "" : String(body.officeNote).trim();
    if (note.length > 1000) return fail(res, 400, "Нотатка до 1000 символів");
    patch.absenceOfficeNote = note || null;
  }
  // Штраф уже перенесено в Kara сводної — редагування розсинхронізувало б суми
  if (entry.deductedMonth && (typeof body.justified === "boolean" || "penalty" in body)) return fail(res, 409, `Штраф перенесено у сводну ${entry.deductedMonth} — спершу відміни перенесення`);
  if (typeof body.justified === "boolean") patch.absenceExcused = body.justified;
  if ("penalty" in body) {
    if (body.penalty === null) patch.absencePenalty = null;
    else {
      const p = Number(body.penalty);
      if (!Number.isFinite(p) || p < 0 || p > 100000) return fail(res, 400, "Невірний штраф");
      patch.absencePenalty = p;
    }
  }
  if (!Object.keys(patch).length) return fail(res, 400, "Нема що змінювати");
  const [e] = await db.update(scheduleEntriesTable).set(patch).where(eq(scheduleEntriesTable.id, id)).returning();
  ok(res, {
    entryId: e!.id, justified: e!.absenceExcused, penaltyOverride: e!.absencePenalty,
    penalty: absencePenaltyOf({ absenceExcused: e!.absenceExcused, absencePenalty: e!.absencePenalty }),
    officeNote: e!.absenceOfficeNote,
  });
});

// Файл довідки до пропуску (за авторизацією; особисті документи — nosniff, inline)
router.get("/absence-attachments/:id/file", WORKERS_RO, async (req, res) => {
  const id = Number(req.params.id);
  const [f] = await db.select().from(absenceAttachmentsTable).where(eq(absenceAttachmentsTable.id, id));
  if (!f) return fail(res, 404, "Файл не знайдено");
  const abs = path.resolve(UPLOADS_ROOT, f.filePath);
  if (!abs.startsWith(UPLOADS_ROOT) || !fs.existsSync(abs)) return fail(res, 404, "Файл не знайдено");
  if (f.fileMime) res.type(f.fileMime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  // ?download=1 — кнопка «Скачати» (22.10.2026); без нього — перегляд
  res.setHeader("Content-Disposition", `${req.query.download === "1" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(f.fileName || `absence-${id}`)}`);
  fs.createReadStream(abs).pipe(res);
});

router.delete("/absence-attachments/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const [f] = await db.delete(absenceAttachmentsTable).where(eq(absenceAttachmentsTable.id, id)).returning();
  if (!f) return fail(res, 404, "Файл не знайдено");
  deleteStoredFile(f.filePath);
  ok(res, { id });
});

// ─── Absence requests (worker self-reported) — approve / reject on the site ──────
// Possible substitutes for a slot: same-factory active workers who reported availability
// for that day+shift and aren't already scheduled then.
async function substitutesFor(weekStart: string, day: DayOfWeek, shift: Shift, factoryId: number | null, requesterId: number) {
  if (!factoryId) return [];
  const avail = await db.select({ wid: availabilityTable.workerId }).from(availabilityTable)
    .where(and(eq(availabilityTable.weekStart, weekStart), eq(availabilityTable.dayOfWeek, day), eq(availabilityTable.shift, shift)));
  const availIds = new Set(avail.map(a => a.wid).filter((x): x is number => x != null));
  if (availIds.size === 0) return [];
  const week = (await db.select({ id: scheduleWeeksTable.id }).from(scheduleWeeksTable)
    .where(and(eq(scheduleWeeksTable.weekStart, weekStart), eq(scheduleWeeksTable.status, "approved")))
    .orderBy(desc(scheduleWeeksTable.id)))[0];
  let scheduled = new Set<number>();
  if (week) {
    const sch = await db.select({ wid: scheduleEntriesTable.workerId }).from(scheduleEntriesTable)
      .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.dayOfWeek, day), eq(scheduleEntriesTable.shift, shift)));
    scheduled = new Set(sch.map(s => s.wid));
  }
  const cands = await db.select({ id: workersTable.id, name: workersTable.fullName }).from(workersTable)
    .where(and(eq(workersTable.isActive, true), worksAtFactorySql(factoryId, entryDateStr(weekStart, day))));
  const aptBlocked = await aptGuard(cands.map(c => c.id)), date = entryDateStr(weekStart, day); // ліміт 18 з 36 місяців (#90)
  return cands.filter(c => availIds.has(c.id) && !scheduled.has(c.id) && c.id !== requesterId && !aptBlocked(c.id, factoryId, date))
    .map(c => ({ id: c.id, name: c.name })).slice(0, 8);
}

router.get("/absence-requests", RW, async (req, res) => {
  const rows = await db
    .select({
      id: absenceRequestsTable.id, workerId: absenceRequestsTable.workerId, name: workersTable.fullName,
      factoryId: workersTable.factoryId, factory: factoriesTable.name, weekStart: absenceRequestsTable.weekStart, day: absenceRequestsTable.dayOfWeek,
      shift: absenceRequestsTable.shift, reason: absenceRequestsTable.reason, status: absenceRequestsTable.status,
      createdAt: absenceRequestsTable.createdAt,
    })
    .from(absenceRequestsTable)
    .leftJoin(workersTable, eq(absenceRequestsTable.workerId, workersTable.id))
    .leftJoin(factoriesTable, eq(workersTable.factoryId, factoriesTable.id))
    // скоуп: лише свої люди, і їхня основна фабрика (звідти беруться кандидати на заміну) — зі скоупу
    .where(scopeOf(req) ? and(workerInScopeSql(scopeOf(req)!, absenceRequestsTable.workerId), factoryInScopeSql(scopeOf(req)!, workersTable.factoryId)) : undefined)
    .orderBy(desc(absenceRequestsTable.id));
  const out = [];
  for (const r of rows) {
    // Whole-day requests (shift NULL) have no substitute flow — nothing to cover yet.
    const substitutes = r.status === "pending" && r.shift != null
      ? await substitutesFor(String(r.weekStart), r.day as DayOfWeek, r.shift as Shift, r.factoryId, r.workerId)
      : [];
    out.push({ ...r, date: entryDate(String(r.weekStart), r.day), substitutes });
  }
  ok(res, out);
});

async function notifyAbsenceDecision(workerId: number, day: DayOfWeek, shift: Shift | null, accepted: boolean, rejectReason?: string | null) {
  const w = (await db.select({ tid: workersTable.telegramId, language: workersTable.language }).from(workersTable).where(eq(workersTable.id, workerId)))[0];
  if (!w?.tid) return;
  try {
    const { bot } = await import("../bot");
    const { t, asLang, dayShort } = await import("../bot/i18n");
    const { mdSafe } = await import("../bot/display");
    const lang = asLang(w.language);
    let txt: string;
    if (shift == null) {
      // Whole-day off request (no concrete shift)
      txt = accepted
        ? t(lang, "notif.absAcceptedDay", { day: dayShort(lang, day) })
        : t(lang, "notif.absRejectedDay", { day: dayShort(lang, day) });
    } else {
      const params = { day: dayShort(lang, day), shift: t(lang, "hr.shiftN", { n: shift }) };
      txt = accepted
        ? t(lang, "notif.absAccepted", params)
        : t(lang, "notif.absRejected", params);
    }
    if (!accepted && rejectReason) txt += `\n${t(lang, "notif.absRejectReason", { reason: mdSafe(rejectReason) })}`;
    await bot.telegram.sendMessage(w.tid, txt, { parse_mode: "Markdown" });
  } catch (e) { logger.error({ err: e }, "notify absence decision failed"); }
}

router.post("/absence-requests/:id/approve", RW, async (req, res) => {
  const id = Number(req.params.id);
  const r = (await db.select().from(absenceRequestsTable).where(eq(absenceRequestsTable.id, id)))[0];
  if (!r) return fail(res, 404, "Не знайдено");
  await db.update(absenceRequestsTable).set({ status: "accepted" }).where(eq(absenceRequestsTable.id, id));
  // mark the matching schedule entry absent (whole-day request → every scheduled shift that day)
  const week = (await db.select({ id: scheduleWeeksTable.id }).from(scheduleWeeksTable)
    .where(and(eq(scheduleWeeksTable.weekStart, String(r.weekStart)), eq(scheduleWeeksTable.status, "approved")))
    .orderBy(desc(scheduleWeeksTable.id)))[0];
  if (week) {
    if (r.shift == null) {
      await db.update(scheduleEntriesTable).set({ status: "absent", absenceReason: r.reason ?? undefined, pickedUpBy: null })
        .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.workerId, r.workerId), eq(scheduleEntriesTable.dayOfWeek, r.dayOfWeek), eq(scheduleEntriesTable.status, "scheduled"),
          scopeOf(req) ? factoryInScopeSql(scopeOf(req)!, scheduleEntriesTable.factoryId) : undefined)); // скоуп: чужу зміну не чіпати
    } else {
      const [e] = await db.select({ id: scheduleEntriesTable.id, factoryId: scheduleEntriesTable.factoryId }).from(scheduleEntriesTable)
        .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.workerId, r.workerId), eq(scheduleEntriesTable.dayOfWeek, r.dayOfWeek), eq(scheduleEntriesTable.shift, r.shift)));
      if (e && scopeOf(req) && !factoryInScope(scopeOf(req), e.factoryId)) return fail(res, 403, "Зміна на фабриці поза вашим доступом");
      if (e) await db.update(scheduleEntriesTable).set({ status: "absent", absenceReason: r.reason ?? undefined, pickedUpBy: null }).where(eq(scheduleEntriesTable.id, e.id));
    }
  }
  notifyAbsenceDecision(r.workerId, r.dayOfWeek as DayOfWeek, r.shift as Shift | null, true).catch(() => {});
  import("../bot/notify").then(m => m.refreshExcelReports()).catch(() => {});
  ok(res, { ok: true });
});

router.post("/absence-requests/:id/reject", RW, async (req, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason ?? "").trim() || null;
  const r = (await db.select().from(absenceRequestsTable).where(eq(absenceRequestsTable.id, id)))[0];
  if (!r) return fail(res, 404, "Не знайдено");
  await db.update(absenceRequestsTable).set({ status: "rejected", rejectReason: reason }).where(eq(absenceRequestsTable.id, id));
  notifyAbsenceDecision(r.workerId, r.dayOfWeek as DayOfWeek, r.shift as Shift | null, false, reason).catch(() => {});
  ok(res, { ok: true });
});

// Approve the absence AND put a substitute on that slot in one click.
router.post("/absence-requests/:id/substitute", RW, async (req, res) => {
  const id = Number(req.params.id);
  const subId = Number(req.body?.workerId);
  const r = (await db.select().from(absenceRequestsTable).where(eq(absenceRequestsTable.id, id)))[0];
  if (!r) return fail(res, 404, "Не знайдено");
  if (r.shift == null) return fail(res, 400, "Для цілоденного вихідного заміна недоступна — підтвердіть без заміни");
  if (!subId) return fail(res, 400, "Оберіть заміну");
  const week = (await db.select({ id: scheduleWeeksTable.id }).from(scheduleWeeksTable)
    .where(and(eq(scheduleWeeksTable.weekStart, String(r.weekStart)), eq(scheduleWeeksTable.status, "approved")))
    .orderBy(desc(scheduleWeeksTable.id)))[0];
  // ліміт агенційної праці 18 з 36 місяців вичерпано (#90) — до будь-якого запису
  if (week) {
    const [slot] = await db.select({ factoryId: scheduleEntriesTable.factoryId }).from(scheduleEntriesTable)
      .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.workerId, r.workerId), eq(scheduleEntriesTable.dayOfWeek, r.dayOfWeek), eq(scheduleEntriesTable.shift, r.shift)));
    if (slot && (await aptGuard([subId]))(subId, slot.factoryId, entryDateStr(String(r.weekStart), r.dayOfWeek))) return fail(res, 400, APT_BLOCK_TEXT);
  }
  await db.update(absenceRequestsTable).set({ status: "substituted", substituteWorkerId: subId }).where(eq(absenceRequestsTable.id, id));
  let factoryId: number | null = null;
  if (week) {
    const [e] = await db.select().from(scheduleEntriesTable)
      .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.workerId, r.workerId), eq(scheduleEntriesTable.dayOfWeek, r.dayOfWeek), eq(scheduleEntriesTable.shift, r.shift)));
    if (e) {
      factoryId = e.factoryId;
      if (scopeOf(req) && !factoryInScope(scopeOf(req), e.factoryId)) return fail(res, 403, "Зміна на фабриці поза вашим доступом");
      await db.update(scheduleEntriesTable).set({ status: "absent", absenceReason: r.reason ?? undefined, pickedUpBy: null }).where(eq(scheduleEntriesTable.id, e.id));
    }
    // add the substitute on the same slot (skip if already there)
    if (factoryId) {
      const dup = (await db.select({ id: scheduleEntriesTable.id }).from(scheduleEntriesTable)
        .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.workerId, subId), eq(scheduleEntriesTable.dayOfWeek, r.dayOfWeek), eq(scheduleEntriesTable.shift, r.shift))))[0];
      if (dup) await db.update(scheduleEntriesTable).set({ status: "scheduled", factoryId }).where(eq(scheduleEntriesTable.id, dup.id));
      else await db.insert(scheduleEntriesTable).values({ weekId: week.id, workerId: subId, factoryId, dayOfWeek: r.dayOfWeek, shift: r.shift, status: "scheduled" });
    }
  }
  // notify requester (accepted) + substitute (assigned)
  notifyAbsenceDecision(r.workerId, r.dayOfWeek as DayOfWeek, r.shift as Shift, true).catch(() => {});
  try {
    const sub = (await db.select({ tid: workersTable.telegramId, language: workersTable.language }).from(workersTable).where(eq(workersTable.id, subId)))[0];
    if (sub?.tid) {
      const { bot } = await import("../bot");
      const { t, asLang, dayShort } = await import("../bot/i18n");
      const lang = asLang(sub.language);
      await bot.telegram.sendMessage(sub.tid, t(lang, "notif.subAssigned", { day: dayShort(lang, r.dayOfWeek), shift: t(lang, "hr.shiftN", { n: r.shift }), btn: t(lang, "menu.schedule") }), { parse_mode: "Markdown" });
    }
  } catch (e) { logger.error({ err: e }, "notify substitute failed"); }
  import("../bot/notify").then(m => m.refreshExcelReports()).catch(() => {});
  ok(res, { ok: true });
});

// ─── Salary advances ──────────────────────────────────────────────────────────
// (Відновлено 11.08.2026 після b94e5fe: коміт затер офісну подачу, групи виплат
// 15/30, IBAN-збагачення і primary-рахунки старою копією файлу.)
router.get("/advances", ADV, async (req, res) => {
  // адмін зі скоупом міст/фабрик бачить лише залічки людей своїх фабрик (lib/scope.ts)
  const scope = (req as AuthedRequest).admin?.scope;
  const rows = await db
    .select({
      id: advanceRequestsTable.id, workerId: advanceRequestsTable.workerId,
      name: workersTable.fullName, code: workersTable.workerCode,
      // фабрика ЗАПИТУ (advance_requests.factory_id); історія без привʼязки —
      // фолбек на поточну фабрику профілю (як було)
      reqFactoryId: advanceRequestsTable.factoryId,
      profileFactoryId: workersTable.factoryId,
      company: companiesTable.name,
      amount: advanceRequestsTable.amount, comment: advanceRequestsTable.comment,
      status: advanceRequestsTable.status, adminNote: advanceRequestsTable.adminNote,
      decidedAt: advanceRequestsTable.decidedAt, decidedByName: adminsTable.name,
      payoutMonth: advanceRequestsTable.payoutMonth, payoutGroup: advanceRequestsTable.payoutGroup,
      paidAt: advanceRequestsTable.paidAt, paidMethod: advanceRequestsTable.paidMethod,
      paidTxnId: advanceRequestsTable.paidTxnId, paidBy: advanceRequestsTable.paidBy,
      svodniMonth: advanceRequestsTable.svodniMonth,
      createdAt: advanceRequestsTable.createdAt,
    })
    .from(advanceRequestsTable)
    .leftJoin(workersTable, eq(advanceRequestsTable.workerId, workersTable.id))
    .leftJoin(companiesTable, eq(workersTable.companyId, companiesTable.id))
    .leftJoin(adminsTable, eq(advanceRequestsTable.decidedBy, adminsTable.id))
    // людина зі скоупу І фабрика залічки (запиту або профілю) зі скоупу — людина з двох міст не світить чужу
    .where(scope ? and(workerInScopeSql(scope, advanceRequestsTable.workerId), factoryInScopeSql(scope, sql`coalesce(${advanceRequestsTable.factoryId}, ${workersTable.factoryId})`)) : undefined)
    .orderBy(desc(advanceRequestsTable.id));
  // місто фабрики — історія сводних + регіони «Зарплат» (той самий словник, що у from-hours)
  const cityByFactory = await factoryCityMap();
  const facAll = await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable);
  const facNameById = new Map(facAll.map(f => [f.id, f.name]));
  const adminsAll = await db.select({ id: adminsTable.id, name: adminsTable.name }).from(adminsTable);
  const adminNameById = new Map(adminsAll.map(a => [a.id, a.name]));
  // IBAN для показу/копіювання: основний → найновіший ручний → найновіший авто
  const accts = await db.select().from(workerBankAccountsTable);
  const bestIban = new Map<number, { score: number; id: number; iban: string }>();
  for (const a of accts) {
    const score = a.isPrimary ? 2 : a.source === "manual" ? 1 : 0;
    const cur = bestIban.get(a.workerId);
    if (!cur || score > cur.score || (score === cur.score && a.id > cur.id))
      bestIban.set(a.workerId, { score, id: a.id, iban: a.iban });
  }
  const { cashPayoutsByAdvance } = await import("../services/cashPayouts");
  const dw = await cashPayoutsByAdvance(rows.filter(r => r.paidMethod === "cash").map(r => r.id));
  ok(res, rows.map(({ reqFactoryId, profileFactoryId, paidBy, ...r }) => {
    const factoryId = reqFactoryId ?? profileFactoryId;
    return {
      ...r, cashPayout: dw.get(r.id) ?? null,
      factoryId, factory: factoryId != null ? facNameById.get(factoryId) ?? null : null,
      factoryFromRequest: reqFactoryId != null,
      city: (factoryId != null ? cityByFactory.get(factoryId) : null) ?? "Без міста",
      paidByName: paidBy != null ? adminNameById.get(paidBy) ?? null : null,
      iban: bestIban.get(r.workerId)?.iban ?? null,
    };
  }));
});

// ── Ліста залічок до Gratyfikant nexo (кнопка Gratyfikant на /advances) ───────
// Той самий 4-колонковий формат, що ліста сводної (services/gratyfikantExport):
// Імʼя (нексо-форма) | PESEL | Дата виплати | Сума. Джерело — аванси «передано
// до виплати» вибраної групи 15/30; одна ліста = одна фірма (підмiot nexo,
// фірма працівника). Дата — день групи (редагована в модалці). Гейт —
// svodniSensitive, як усі Gratyfikant-поверхні (превʼю світить PESEL).
async function zaliczkaListaScope(req: any, res: any): Promise<{
  month: string; group: "15" | "30"; firm: string; rows: (ZaliczkaSourceRow & { workerId: number })[];
} | null> {
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month ?? "")) ? String(req.query.month) : null;
  const group = ["15", "30"].includes(String(req.query.group ?? "")) ? String(req.query.group) as "15" | "30" : null;
  const firm = String(req.query.firm ?? "").trim();
  if (!month || !group) { fail(res, 400, "month=YYYY-MM і group=15|30 обовʼязкові"); return null; }
  if (!firm) { fail(res, 400, "firm обовʼязкова"); return null; }
  const raw = await db.select({
    id: advanceRequestsTable.id, workerId: advanceRequestsTable.workerId,
    amount: advanceRequestsTable.amount,
    reqFactoryId: advanceRequestsTable.factoryId, profileFactoryId: workersTable.factoryId,
    workerName: workersTable.fullName, gratyfikantName: workersTable.gratyfikantName,
    pesel: workersTable.pesel, firm: companiesTable.name,
  }).from(advanceRequestsTable)
    .leftJoin(workersTable, eq(advanceRequestsTable.workerId, workersTable.id))
    .leftJoin(companiesTable, eq(workersTable.companyId, companiesTable.id))
    .where(and(
      eq(advanceRequestsTable.status, "approved"),
      eq(advanceRequestsTable.payoutMonth, month), eq(advanceRequestsTable.payoutGroup, group),
    ));
  const facAll = await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable);
  const facNameById = new Map(facAll.map(f => [f.id, f.name]));
  const rows = raw.map(({ reqFactoryId, profileFactoryId, ...r }) => {
    const factoryId = reqFactoryId ?? profileFactoryId;
    return { ...r, factoryLabel: factoryId != null ? facNameById.get(factoryId) ?? null : null };
  });
  return { month, group, firm, rows };
}

router.get("/advances/gratyfikant-preview", requireCap("svodniSensitive"), async (req, res) => {
  const scope = await zaliczkaListaScope(req, res);
  if (!scope) return;
  const { month, group, firm, rows } = scope;
  const records = zaliczkaRecords(rows, { firm, payDate: groupPayDate(month, group) });
  const byId = new Map(rows.map(r => [r.id, r]));
  // знімок умов для попереджень (як у лісті сводної); статус — по місяцю виплати
  const workerIds = [...new Set(records.map(r => byId.get(r.rowId)!.workerId))];
  const umowy = workerIds.length
    ? await db.select().from(gratyfikantUmowyTable).where(inArray(gratyfikantUmowyTable.workerId, workerIds))
    : [];
  const byWorker = new Map<number, { firm: string; od: string | null; do: string | null }[]>();
  for (const u of umowy) {
    (byWorker.get(u.workerId!) ?? byWorker.set(u.workerId!, []).get(u.workerId!)!)
      .push({ firm: u.firm, od: u.odDnia, do: u.doDnia });
  }
  const anyUmowy = (await db.select({ id: gratyfikantUmowyTable.id }).from(gratyfikantUmowyTable).limit(1)).length > 0;
  const out = records.map(r => {
    const row = byId.get(r.rowId)!;
    const warnings: string[] = [];
    if (!r.pesel) warnings.push("no_pesel");
    if (anyUmowy) {
      const st = umowaStatusFor(month, firm, byWorker.get(row.workerId) ?? []);
      if (st !== "ok") warnings.push(`umowa_${st}`);
    }
    return { rowId: r.rowId, name: r.name, pesel: r.pesel, factoryLabel: row.factoryLabel, kwota: r.kwota, warnings };
  });
  ok(res, {
    month, group, firm, payDate: groupPayDate(month, group), umowySnapshot: anyUmowy,
    rows: out,
    totals: { count: out.length, sum: Math.round(out.reduce((a, r) => a + r.kwota, 0) * 100) / 100 },
  });
});

router.get("/advances/gratyfikant", requireCap("svodniSensitive"), async (req, res) => {
  const scope = await zaliczkaListaScope(req, res);
  if (!scope) return;
  const { month, group, firm, rows } = scope;
  const payDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.payDate ?? ""))
    ? String(req.query.payDate) : groupPayDate(month, group);
  const wanted = String(req.query.rows ?? "").split(",").map(s => Number(s)).filter(n => Number.isFinite(n) && n > 0);
  let records = zaliczkaRecords(rows, { firm, payDate });
  if (wanted.length) {
    const set = new Set(wanted);
    records = records.filter(r => set.has(r.rowId));
  }
  if (!records.length) return fail(res, 404, "немає рядків за вибором");
  const buffer = await listaXlsxBuffer(records);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(`Zaliczki ${firm} ${month} (${group}).xlsx`)}"`);
  res.send(buffer);
});

// ── Перенесення виплачених залічок у сводну (вкладка «У сводну») ──────────────
// Список кандидатів: виплачені аванси, ще не перенесені (svodni_month IS NULL).
// Саме перенесення/відміна — POST /svodni/apply-zaliczki | /svodni/undo-zaliczka.
// Фінансова довідка до запиту авансу: години/нараховано за конвенцією сводної,
// незняті залічки, kary, badania, борг M−1 (services/workerBalance.ts). Гейт —
// той самий, що й на розділ «Аванси» (RW): рішення про аванс ухвалює саме ця роль.
router.get("/advances/:id/balance", ADV, async (req, res) => {
  const id = Number(req.params.id);
  const [r] = await db.select({ id: advanceRequestsTable.id, workerId: advanceRequestsTable.workerId, factoryId: advanceRequestsTable.factoryId })
    .from(advanceRequestsTable).where(eq(advanceRequestsTable.id, id));
  if (!r) return fail(res, 404, "Не знайдено");
  const { computeWorkerBalance } = await import("../services/workerBalance");
  const bal = await computeWorkerBalance(r.workerId, { factoryId: r.factoryId ?? null, excludeAdvanceId: r.id });
  if (!bal) return fail(res, 404, "Працівника не знайдено");
  ok(res, bal);
});

router.get("/advances/svodni-pending", RW, async (_req, res) => {
  const rows = await db.select({
    id: advanceRequestsTable.id, workerId: advanceRequestsTable.workerId,
    workerName: workersTable.fullName, nationality: workersTable.nationality,
    company: companiesTable.name,
    reqFactoryId: advanceRequestsTable.factoryId, profileFactoryId: workersTable.factoryId,
    amount: advanceRequestsTable.amount,
    payoutMonth: advanceRequestsTable.payoutMonth, payoutGroup: advanceRequestsTable.payoutGroup,
    paidAt: advanceRequestsTable.paidAt, paidMethod: advanceRequestsTable.paidMethod,
    paidTxnId: advanceRequestsTable.paidTxnId,
  }).from(advanceRequestsTable)
    .leftJoin(workersTable, eq(advanceRequestsTable.workerId, workersTable.id))
    .leftJoin(companiesTable, eq(workersTable.companyId, companiesTable.id))
    .where(and(eq(advanceRequestsTable.status, "paid"), isNull(advanceRequestsTable.svodniMonth)))
    .orderBy(desc(advanceRequestsTable.paidAt));
  const facAll = await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable);
  const facNameById = new Map(facAll.map(f => [f.id, f.name]));
  const out = rows.map(({ reqFactoryId, profileFactoryId, ...r }) => {
    const factoryId = reqFactoryId ?? profileFactoryId;
    return { ...r, factory: factoryId != null ? facNameById.get(factoryId) ?? null : null };
  });
  ok(res, { rows: out, total: Math.round(out.reduce((a, r) => a + r.amount, 0) * 100) / 100 });
});

// Перенесені: свіжі зверху, з місяцем сводної — для відміни (↩).
router.get("/advances/svodni-applied", RW, async (_req, res) => {
  const rows = await db.select({
    id: advanceRequestsTable.id, workerId: advanceRequestsTable.workerId,
    workerName: workersTable.fullName, nationality: workersTable.nationality,
    amount: advanceRequestsTable.amount,
    paidAt: advanceRequestsTable.paidAt,
    svodniMonth: advanceRequestsTable.svodniMonth, svodniAppliedAt: advanceRequestsTable.svodniAppliedAt,
  }).from(advanceRequestsTable)
    .leftJoin(workersTable, eq(advanceRequestsTable.workerId, workersTable.id))
    .where(isNotNull(advanceRequestsTable.svodniMonth))
    .orderBy(desc(advanceRequestsTable.svodniAppliedAt), desc(advanceRequestsTable.id))
    .limit(300);
  ok(res, { rows });
});

// Офісна подача залічки: одразу «передано до виплати» від імені того, хто подав
// (decided_by = подавач), група виплати — за сьогоднішньою датою (Warsaw).
router.post("/advances", ADV, async (req, res) => {
  const workerId = Number(req.body?.workerId);
  const amount = Math.round(Number(req.body?.amount) * 100) / 100;
  if (!workerId || !isFinite(amount) || amount <= 0) return fail(res, 400, "Вкажіть працівника і суму");
  const comment = String(req.body?.comment ?? "").trim() || null;
  const w = (await db.select({ id: workersTable.id, factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, workerId)))[0];
  if (!w) return fail(res, 404, "Працівника не знайдено");
  // фабрика запиту: явна з форми, інакше поточна фабрика профілю
  const factoryId = req.body?.factoryId != null && Number.isFinite(Number(req.body.factoryId))
    ? Number(req.body.factoryId) : w.factoryId;
  // скоуп-адмін: фабрика залічки (і підставлена з профілю) мусить бути в його доступі
  const advScope = (req as AuthedRequest).admin?.scope;
  if (advScope && !factoryInScope(advScope, factoryId)) return fail(res, 403, "Фабрика залічки поза вашим доступом — вкажіть фабрику зі свого міста");
  const [row] = await db.insert(advanceRequestsTable).values({
    workerId, factoryId, amount, comment, status: "approved",
    decidedBy: (req as AuthedRequest).admin?.adminId ?? null, decidedAt: new Date(),
    ...payoutFor(warsawDateStr()),
  }).returning();
  import("../bot/notify").then(m => m.notifyWorkerAdvance(workerId, "approved", amount, null)).catch(err => logger.error({ err }, "notifyWorkerAdvance failed"));
  ok(res, row);
});

// Перенесення авансу в іншу групу виплат і/або зміна фабрики запиту
// (лише поки не виплачений).
router.patch("/advances/:id", ADV, async (req, res) => {
  const id = Number(req.params.id);
  const r = (await db.select().from(advanceRequestsTable).where(eq(advanceRequestsTable.id, id)))[0];
  if (!r) return fail(res, 404, "Не знайдено");
  const patch: Record<string, unknown> = {};
  if (req.body?.payoutMonth !== undefined || req.body?.payoutGroup !== undefined) {
    const month = String(req.body?.payoutMonth ?? "");
    const group = String(req.body?.payoutGroup ?? "");
    if (!/^\d{4}-\d{2}$/.test(month) || !["15", "30"].includes(group)) return fail(res, 400, "Вкажіть місяць (YYYY-MM) і групу (15 або 30)");
    patch.payoutMonth = month; patch.payoutGroup = group;
  }
  if (req.body?.factoryId !== undefined) {
    const fid = req.body.factoryId == null || req.body.factoryId === "" ? null : Number(req.body.factoryId);
    if (fid != null && !Number.isFinite(fid)) return fail(res, 400, "bad factoryId");
    patch.factoryId = fid;
  }
  if (!Object.keys(patch).length) return fail(res, 400, "нема що оновлювати");
  if (r.status !== "approved") return fail(res, 400, "Переносити можна лише аванс у статусі «передано до виплати»");
  await db.update(advanceRequestsTable).set(patch).where(eq(advanceRequestsTable.id, id));
  ok(res, { ok: true });
});

// Approve / reject / mark-paid. Each notifies the worker of the new status.
// approve = «передано до виплати» + група за датою рішення; paid приймає method
// (transfer | cash) — ручна помітка виплати вимагає вибору способу.
async function decideAdvance(req: any, res: any, target: "approved" | "rejected" | "paid") {
  const id = Number(req.params.id);
  const r = (await db.select().from(advanceRequestsTable).where(eq(advanceRequestsTable.id, id)))[0];
  if (!r) return fail(res, 404, "Не знайдено");
  if (target === "paid" && r.status !== "approved") return fail(res, 400, "Виплатити можна лише переданий до виплати аванс");
  const patch: any = { status: target };
  if (target === "paid") {
    patch.paidAt = new Date();
    const method = String(req.body?.method ?? "");
    patch.paidMethod = method === "cash" ? "cash" : method === "transfer" ? "transfer" : null;
    // хто ВРУЧНУ позначив виплату (авто-помітка по переказу цього не чіпає)
    patch.paidBy = (req as AuthedRequest).admin?.adminId ?? null;
  } else {
    patch.decidedBy = (req as AuthedRequest).admin?.adminId ?? null; patch.decidedAt = new Date();
    if (req.body?.note) patch.adminNote = String(req.body.note).trim() || null;
    if (target === "approved") Object.assign(patch, payoutFor(warsawDateStr()));
  }
  await db.update(advanceRequestsTable).set(patch).where(eq(advanceRequestsTable.id, id));
  import("../bot/notify").then(m => m.notifyWorkerAdvance(r.workerId, target, r.amount, patch.adminNote ?? null)).catch(err => logger.error({ err }, "notifyWorkerAdvance failed"));
  // виплачено готівкою → Dowód wypłaty (#87); збій документа не скасовує позначку виплати
  if (target === "paid" && patch.paidMethod === "cash") {
    const { issueAdvanceCashPayoutSafe } = await import("../services/cashPayouts");
    const p = await issueAdvanceCashPayoutSafe(id, patch.paidBy);
    return ok(res, { ok: true, cashPayout: p ? { id: p.id, number: p.number, signed: false } : null });
  }
  ok(res, { ok: true });
}
router.post("/advances/:id/approve", ADV, (req, res) => decideAdvance(req, res, "approved"));
router.post("/advances/:id/reject", ADV, (req, res) => decideAdvance(req, res, "rejected"));
router.post("/advances/:id/paid", ADV, (req, res) => decideAdvance(req, res, "paid"));

// month range helper for drill-downs. monthEnd = first day of next month (tz-safe string).
function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const monthEnd = m! === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, "0")}-01`;
  return { monthStart: `${month}-01`, monthEnd };
}
const entryDate = (weekStart: string, day: string) => {
  const d = new Date(String(weekStart) + "T00:00:00");
  d.setDate(d.getDate() + Math.max(0, DAYS.indexOf(day as DayOfWeek)));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// ─── Per-worker day-by-day detail (drill-down for Hours / Reliability) ───────────
router.get("/worker-days/:id", RW, async (req, res) => {
  const workerId = Number(req.params.id);
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const { monthStart, monthEnd } = monthRange(month);
  const facRows = await db.select().from(factoriesTable);
  const facById = new Map<number, typeof facRows[number]>(facRows.map(f => [f.id, f]));
  const w = (await db.select({ name: workersTable.fullName, code: workersTable.workerCode, factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, workerId)))[0];
  const rows = await db
    .select({
      id: scheduleEntriesTable.id,
      factoryId: scheduleEntriesTable.factoryId, factory: factoriesTable.name, day: scheduleEntriesTable.dayOfWeek,
      shift: scheduleEntriesTable.shift, status: scheduleEntriesTable.status, reason: scheduleEntriesTable.absenceReason,
      pickedUpBy: scheduleEntriesTable.pickedUpBy, weekStart: scheduleWeeksTable.weekStart,
      hoursOverride: scheduleEntriesTable.hoursOverride,
    })
    .from(scheduleEntriesTable)
    .leftJoin(factoriesTable, eq(scheduleEntriesTable.factoryId, factoriesTable.id))
    .leftJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(eq(scheduleEntriesTable.workerId, workerId), accountingWeekSql, gte(scheduleWeeksTable.weekStart, weekFromForMonth(monthStart)), lt(scheduleWeeksTable.weekStart, monthEnd)));
  const driverRows = await db.select({ id: driversTable.id, name: driversTable.name }).from(driversTable);
  const days = rows.map(r => {
    const fac = r.factoryId != null ? facById.get(r.factoryId) : undefined;
    const computed = Math.round(factoryShiftHours(fac, r.shift as any) * 100) / 100;
    return {
      entryId: r.id, date: entryDate(String(r.weekStart), r.day), day: r.day, factory: r.factory, factoryId: r.factoryId, shift: r.shift,
      status: r.status, reason: r.reason,
      computedHours: computed,
      hoursOverride: r.hoursOverride ?? null,
      hours: r.status === "present" ? (r.hoursOverride ?? computed) : 0,
      pickedUpBy: r.pickedUpBy ? (driverRows.find(d => d.id === r.pickedUpBy)?.name ?? null) : null,
    };
  }).filter(d => d.date >= monthStart && d.date < monthEnd) // attribute each shift to the month of its real date
    .sort((a, b) => a.date.localeCompare(b.date) || a.shift.localeCompare(b.shift));
  // worker's unresolved proposed corrections for this month (structured items)
  const disp = (await db.select().from(hoursDisputesTable)
    .where(and(eq(hoursDisputesTable.workerId, workerId), eq(hoursDisputesTable.status, "new")))
    .orderBy(desc(hoursDisputesTable.id)));
  const relevant = disp.filter(d => !d.month || d.month === month);
  ok(res, {
    workerId, name: w?.name ?? "—", code: w?.code ?? null, workerFactoryId: w?.factoryId ?? null, days,
    disputes: relevant.map(d => ({ id: d.id, message: d.message, items: d.items, hasPhoto: !!d.photoFileId, createdAt: d.createdAt })),
  });
});

// Тиждень обліку, що містить дату (YYYY-MM-DD): затверджений рядок понеділка, а без нього —
// найновіший draft (resolveWeekRow = accountingWeekSql) — інакше «додати зміну» з модалки годин
// падало на тижнях, затверджених лише по днях (зголошення #6, 02.11.2026)
async function weekForDate(date: string) {
  const dow = new Date(date + "T00:00:00").getDay(); // 0 = нд
  return resolveWeekRow(addDaysStr(date, dow === 0 ? -6 : 1 - dow));
}
const DOW: DayOfWeek[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const dayOfDate = (date: string): DayOfWeek => DOW[new Date(date + "T00:00:00").getDay()]!;

// Admin edits a single schedule entry's hours (override), status (e.g. remove a shift)
// or factory (shift logged at the wrong factory — fixed from the worker profile / hours modal).
router.patch("/worker-days/entry/:id", RW, async (req, res) => {
  const id = Number(req.params.id);
  const { hoursOverride, status, factoryId } = req.body ?? {};
  const patch: any = {};
  if (factoryId !== undefined) {
    const fid = Number(factoryId);
    if (!Number.isInteger(fid)) return fail(res, 400, "Невірна фабрика");
    const fac = (await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.id, fid)))[0];
    if (!fac) return fail(res, 404, "Фабрику не знайдено");
    const cur = (await db.select({ weekId: scheduleEntriesTable.weekId, workerId: scheduleEntriesTable.workerId, day: scheduleEntriesTable.dayOfWeek, shift: scheduleEntriesTable.shift, weekStart: scheduleWeeksTable.weekStart, factoryId: scheduleEntriesTable.factoryId, deductedMonth: scheduleEntriesTable.absenceDeductedMonth })
      .from(scheduleEntriesTable).innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id)).where(eq(scheduleEntriesTable.id, id)))[0];
    if (!cur) return fail(res, 404, "Не знайдено");
    // штраф за цей пропуск уже в Kara сводної старої фабрики, а undo бере поточну фабрику запису →
    // перенос розʼїхав би суми; спершу «Скасувати перенесення» на /absences (знахідка codex 09.10.2026)
    if (cur.deductedMonth && cur.factoryId !== fid) return fail(res, 409, `Штраф за цей пропуск уже перенесений у сводну ${cur.deductedMonth} — спершу скасуйте перенесення на сторінці пропусків`);
    // unique-індексу на записах немає: та сама людина/день/зміна на цільовій фабриці вже є → дубль
    // подвоїв би години в обліку, тож відмовляємо
    const dup = (await db.select({ id: scheduleEntriesTable.id }).from(scheduleEntriesTable).where(and(
      eq(scheduleEntriesTable.weekId, cur.weekId), eq(scheduleEntriesTable.workerId, cur.workerId), eq(scheduleEntriesTable.dayOfWeek, cur.day),
      eq(scheduleEntriesTable.shift, cur.shift), eq(scheduleEntriesTable.factoryId, fid), ne(scheduleEntriesTable.id, id),
    )))[0];
    if (dup) return fail(res, 409, "На цій фабриці в цей день і зміну запис уже є");
    // виповідзення по фабриці: не переносити зміну на фабрику, з якої людина вже пішла
    const wRow = (await db.select({ terminationDate: workersTable.terminationDate, terminationFactoryId: workersTable.terminationFactoryId }).from(workersTable).where(eq(workersTable.id, cur.workerId)))[0];
    if (wRow && terminatedOn(wRow, fid, entryDateStr(String(cur.weekStart), String(cur.day)))) return fail(res, 400, `Працівник звільнений з цієї фабрики з ${String(wRow.terminationDate).slice(0, 10)}`);
    if ((await aptGuard([cur.workerId]))(cur.workerId, fid, entryDateStr(String(cur.weekStart), String(cur.day)))) return fail(res, 400, APT_BLOCK_TEXT);
    patch.factoryId = fid;
  }
  if (hoursOverride !== undefined) {
    patch.hoursOverride = (hoursOverride === null || hoursOverride === "") ? null : Number(hoursOverride);
    if (patch.hoursOverride != null && !Number.isFinite(patch.hoursOverride)) return fail(res, 400, "Невірні години");
  }
  if (status !== undefined) {
    if (!["present", "absent", "scheduled"].includes(String(status))) return fail(res, 400, "Невірний статус");
    patch.status = status;
    if (status !== "present") patch.pickedUpBy = null;
  }
  if (!Object.keys(patch).length) return fail(res, 400, "Нічого змінювати");
  const [e] = await db.update(scheduleEntriesTable).set(patch).where(eq(scheduleEntriesTable.id, id)).returning();
  if (!e) return fail(res, 404, "Не знайдено");
  import("../bot/notify").then(m => m.refreshExcelReports()).catch(() => {});
  if (patch.status === "present") import("../services/firstWorkDate").then(m => m.ensureFirstWorkDate(e.workerId)).catch(() => {}); // перший робочий день
  ok(res, e);
});

// Admin adds a (present) shift for a worker on a given date.
router.post("/worker-days/:id/add-shift", RW, async (req, res) => {
  const workerId = Number(req.params.id);
  const { date, factoryId, shift } = req.body ?? {};
  if (!date || !factoryId || !shift) return fail(res, 400, "Вкажіть дату, фабрику і зміну");
  const week = await weekForDate(String(date));
  if (!week) return fail(res, 400, "Немає тижня графіку для цієї дати");
  const day = dayOfDate(String(date));
  const existing = (await db.select().from(scheduleEntriesTable).where(and(
    eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.workerId, workerId),
    eq(scheduleEntriesTable.dayOfWeek, day), eq(scheduleEntriesTable.shift, String(shift) as Shift),
    eq(scheduleEntriesTable.factoryId, Number(factoryId)),
  )))[0];
  let row;
  if (existing) {
    [row] = await db.update(scheduleEntriesTable).set({ status: "present" }).where(eq(scheduleEntriesTable.id, existing.id)).returning();
  } else {
    [row] = await db.insert(scheduleEntriesTable).values({
      weekId: week.id, workerId, factoryId: Number(factoryId), dayOfWeek: day, shift: String(shift) as Shift, status: "present",
    }).returning();
  }
  import("../bot/notify").then(m => m.refreshExcelReports()).catch(() => {});
  import("../services/firstWorkDate").then(m => m.ensureFirstWorkDate(workerId)).catch(() => {}); // перший робочий день
  ok(res, row);
});

// Apply one of a worker's proposed corrections (add / remove / corrected hours).
router.post("/hours-reports/:id/apply", RW, async (req, res) => {
  const id = Number(req.params.id);
  const index = Number(req.body?.index);
  const d = (await db.select().from(hoursDisputesTable).where(eq(hoursDisputesTable.id, id)))[0];
  if (!d) return fail(res, 404, "Не знайдено");
  const items = [...((d.items ?? []) as any[])];
  const it = items[index];
  if (!it) return fail(res, 400, "Немає такого пункту");
  // скоуп-адмін: запис графіку / фабрика доданої зміни — лише зі свого скоупу
  const apScope = scopeOf(req);
  if (apScope && it.entryId) {
    const [en] = await db.select({ factoryId: scheduleEntriesTable.factoryId }).from(scheduleEntriesTable).where(eq(scheduleEntriesTable.id, Number(it.entryId)));
    if (!en || !factoryInScope(apScope, en.factoryId)) return fail(res, 403, "Зміна на фабриці поза вашим доступом");
  }
  try {
    if (it.kind === "wrong" && it.entryId && it.hours != null) {
      // worker proposed corrected hours → set the override
      await db.update(scheduleEntriesTable).set({ status: "present", hoursOverride: Number(it.hours) }).where(eq(scheduleEntriesTable.id, it.entryId));
    } else if (it.kind === "remove" && it.entryId) {
      await db.update(scheduleEntriesTable).set({ status: "scheduled", pickedUpBy: null }).where(eq(scheduleEntriesTable.id, it.entryId));
    } else if (it.kind === "add" && it.date && it.shift) {
      const week = await weekForDate(String(it.date));
      if (!week) return fail(res, 400, "Немає тижня графіку для дати додавання");
      const day = dayOfDate(String(it.date));
      const wRow = (await db.select({ factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, d.workerId)))[0];
      const facId = it.factoryId ?? wRow?.factoryId;
      if (!facId) return fail(res, 400, "Невідома фабрика для доданої зміни");
      if (apScope && !factoryInScope(apScope, Number(facId))) return fail(res, 403, "Фабрика доданої зміни поза вашим доступом");
      const dup = (await db.select().from(scheduleEntriesTable).where(and(
        eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.workerId, d.workerId),
        eq(scheduleEntriesTable.dayOfWeek, day), eq(scheduleEntriesTable.shift, String(it.shift) as Shift),
      )))[0];
      if (dup) await db.update(scheduleEntriesTable).set({ status: "present" }).where(eq(scheduleEntriesTable.id, dup.id));
      else await db.insert(scheduleEntriesTable).values({ weekId: week.id, workerId: d.workerId, factoryId: Number(facId), dayOfWeek: day, shift: String(it.shift) as Shift, status: "present" });
    }
  } catch (e) { logger.error({ err: e }, "apply dispute item failed"); return fail(res, 500, "Помилка застосування"); }
  import("../services/firstWorkDate").then(m => m.ensureFirstWorkDate(d.workerId)).catch(() => {}); // перший робочий день
  items[index] = { ...it, applied: true };
  // a "wrong" item with no proposed hours has no action → counts as done
  const allDone = items.every(x => x.applied || (x.kind === "wrong" && x.hours == null));
  const [upd] = await db.update(hoursDisputesTable)
    .set({ items, ...(allDone ? { status: "resolved", resolvedAt: new Date() } : {}) })
    .where(eq(hoursDisputesTable.id, id)).returning();
  import("../bot/notify").then(m => m.refreshExcelReports()).catch(() => {});
  if (allDone) notifyWorkerDisputeResult(id).catch(() => {});
  ok(res, upd);
});

// ─── Per-driver day-by-day trips (drill-down for Trips) ──────────────────────────
router.get("/driver-days/:id", async (req, res) => {
  const driverId = Number(req.params.id);
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const { monthStart, monthEnd } = monthRange(month);
  const d = (await db.select({ name: driversTable.name, vehicle: driversTable.vehicle }).from(driversTable).where(eq(driversTable.id, driverId)))[0];
  const rows = await db
    .select({
      factory: factoriesTable.name, day: driverTripsTable.dayOfWeek, shift: driverTripsTable.shift, tripDate: driverTripsTable.tripDate,
      pickup: driverTripsTable.pickupStartedAt, arrived: driverTripsTable.arrivedFactoryAt, lateP: driverTripsTable.lateToPickup, lateF: driverTripsTable.lateToFactory,
    })
    .from(driverTripsTable)
    .leftJoin(factoriesTable, eq(driverTripsTable.factoryId, factoriesTable.id))
    .where(and(eq(driverTripsTable.driverId, driverId), gte(driverTripsTable.tripDate, monthStart), lt(driverTripsTable.tripDate, monthEnd)));
  const days = rows.map(r => ({
    date: String(r.tripDate), day: r.day, factory: r.factory, shift: r.shift,
    pickupAt: r.pickup, arrivedAt: r.arrived, lateP: !!r.lateP, lateF: !!r.lateF,
    travelMin: r.pickup && r.arrived ? Math.round((new Date(r.arrived).getTime() - new Date(r.pickup).getTime()) / 60000) : null,
  })).sort((a, b) => a.date.localeCompare(b.date) || a.shift.localeCompare(b.shift));
  ok(res, { driverId, name: d?.name ?? "—", vehicle: d?.vehicle ?? null, days });
});

// ─── Workers who haven't filled availability for a week ─────────────────────────
// Active workers who haven't filled availability for `weekStart` (manual-factory workers excluded — they don't fill)
async function missingAvailabilityWorkers(weekStart: string, scope: AdminScope | null = null) {
  const filled = await db.select({ workerId: availabilityTable.workerId }).from(availabilityTable).where(eq(availabilityTable.weekStart, weekStart));
  const ids = new Set(filled.map(f => f.workerId).filter(Boolean));
  const manualFactoryIds = new Set(
    (await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.usesAvailability, false))).map(f => f.id),
  );
  const workers = await db.select({ id: workersTable.id, fullName: workersTable.fullName, telegramId: workersTable.telegramId, language: workersTable.language, factoryId: workersTable.factoryId, factoryName: factoriesTable.name })
    .from(workersTable).leftJoin(factoriesTable, eq(workersTable.factoryId, factoriesTable.id))
    .where(eq(workersTable.isActive, true)).orderBy(workersTable.fullName);
  return workers.filter(w => !ids.has(w.id) && !(w.factoryId && manualFactoryIds.has(w.factoryId)) && factoryInScope(scope, w.factoryId));
}

router.get("/availability/missing", async (req, res) => {
  ok(res, await missingAvailabilityWorkers(String(req.query.weekStart), scopeOf(req)));
});

// Send a Telegram availability reminder to everyone in the "missing" list (owner+scheduler)
router.post("/availability/remind", RW, async (req, res) => {
  const weekStart = String((req.body ?? {}).weekStart || "");
  if (!weekStart) return fail(res, 400, "weekStart обовʼязковий");
  // factoryId — нагадати лише одній фабриці (фільтр сторінки «Доступність»; зголошення #4, 01.11.2026:
  // «Нагадати всім» без фабрики розсилало всім 256, хоча графікова хотіла лише свою)
  const fid = Number((req.body ?? {}).factoryId) || null;
  const missing = (await missingAvailabilityWorkers(weekStart, scopeOf(req))) // скоуп — нагадати лише своїм
    .filter(w => fid == null || w.factoryId === fid);
  const withTg = missing.filter(w => w.telegramId);
  if (withTg.length === 0) return ok(res, { notified: 0, skipped: missing.length, total: missing.length });
  try {
    const { remindAvailability } = await import("../services/scheduler");
    const r = await remindAvailability(weekStart, withTg);
    ok(res, { ...r, skipped: r.skipped + (missing.length - withTg.length), total: missing.length });
  } catch (e) {
    logger.error({ err: e }, "availability remind failed");
    fail(res, 500, "Помилка розсилки");
  }
});

// ─── Admins (owner only) ──────────────────────────────────────────────────────
const adminInviteLink = (code: string) => {
  const u = process.env.TELEGRAM_BOT_USERNAME || "";
  return u ? `https://t.me/${u}?start=adm${code}` : `?start=adm${code}`;
};
async function uniqueAdminCode(): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const c = randomInviteCode();
    if ((await db.select().from(adminsTable).where(eq(adminsTable.inviteCode, c))).length === 0) return c;
  }
  return randomInviteCode(16);
}
// The head admin is the row flagged is_main (set once in the DB; the bot can never grant it).
// Fall back to the lowest id only if the flag was somehow never set.
const mainAdminId = async () =>
  (await db.select({ id: adminsTable.id }).from(adminsTable).where(eq(adminsTable.isMain, true)).limit(1))[0]?.id
  ?? (await db.select({ id: adminsTable.id }).from(adminsTable).orderBy(adminsTable.id).limit(1))[0]?.id;

// Listing is visible to any owner; mutations below are head-admin-only.
async function roleExists(key: string): Promise<boolean> {
  const [r] = await db.select({ id: rolesTable.id }).from(rolesTable).where(eq(rolesTable.key, key));
  return !!r;
}

// Скоуп міст/фабрик і делеговані ролі для запрошень (01.10.2026) — нормалізація вводу.
const cleanCities = (v: any): string[] => Array.isArray(v) ? [...new Set(v.map((x: any) => String(x).trim()).filter(Boolean))] : [];
const cleanIds = (v: any): number[] => Array.isArray(v) ? [...new Set(v.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))] : [];
async function cleanInviteRoles(v: any): Promise<string[] | null> {
  const keys = Array.isArray(v) ? [...new Set(v.map(String))] : [];
  if (keys.includes("owner")) return null; // запрошувати на owner не можна делегувати
  for (const k of keys) if (!(await roleExists(k))) return null;
  return keys;
}

// «Є історія» = людина колись заходила (сесії/події входу): такий акаунт не видаляють, а деактивують.
// Без цього після reactivate (Telegram ще не приєднано → pending) кнопка видалення поверталась (ревʼю codex 11.10.2026).
const adminHasHistorySql = sql<boolean>`(exists(select 1 from admin_sessions s where s.admin_id = admins.id) or exists(select 1 from login_events e where e.admin_id = admins.id))`; // admins.id явно: у select-списку ${adminsTable.id} рендериться голим "id" і ловить колонку підзапиту
// Повторне запрошення задати логін/пароль веб-панелі (12.10.2026): запрошений приєднав Telegram, але крок
// «задайте логін» у боті пропустив — скоуп-адмін/рекрутер офісного меню в боті не має, тож сам до нього не дійде.
// Ставимо той самий стан web_login:username, що й deep-link adm, і шлемо підказку в бот.
async function promptWebLogin(a: { telegramId: string | null; username: string | null; name: string; language: string | null }): Promise<string | null> {
  if (!a.telegramId) return "Користувач ще не приєднав Telegram — надішліть посилання-запрошення";
  if (a.username) return "Веб-логін уже задано — скинути його може лише головний адміністратор («Скинути веб-доступ»)";
  const [{ bot }, { tb, oLang }, { setState, getState }, { cancelKb }] = await Promise.all([import("../bot/instance"), import("../bot/i18n"), import("../bot/state"), import("../bot/menus")]);
  // не скидати діалог посередині: на кроці пароля повторний запит повернув би людину на «логін», і введений
  // пароль пішов би як логін відкритим текстом (ревʼю codex 12.10.2026)
  if (getState(a.telegramId)?.action?.startsWith("web_login:")) return "Користувач уже задає веб-доступ у боті — зачекайте, поки завершить";
  const al = oLang(a.language);
  try {
    await bot.telegram.sendMessage(a.telegramId,
      tb(al, "🔐 *Веб-панель*\n\nЗадамо веб-доступ до панелі. Введіть бажаний *логін* (3–32 символи, лат./цифри):"),
      { parse_mode: "Markdown", ...cancelKb(al) });
  } catch { return "Не вдалося надіслати повідомлення в бот (користувач заблокував бота?)"; }
  setState(a.telegramId, "web_login:username", {});
  return null;
}

router.get("/admins", requireRole("owner"), async (_req, res) => {
  const admins = await db.select({ id: adminsTable.id, name: adminsTable.name, username: adminsTable.username, telegramId: adminsTable.telegramId, role: adminsTable.role, isMain: adminsTable.isMain, inviteCode: adminsTable.inviteCode,
    scopeCities: adminsTable.scopeCities, scopeFactoryIds: adminsTable.scopeFactoryIds, canInviteRoles: adminsTable.canInviteRoles, invitedBy: adminsTable.invitedBy, deactivatedAt: adminsTable.deactivatedAt,
    hasHistory: adminHasHistorySql }).from(adminsTable).orderBy(adminsTable.id);
  ok(res, admins.map(a => ({
    id: a.id, name: a.name, username: a.username, role: a.role ?? "owner",
    isMain: !!a.isMain, hasWebLogin: !!a.username, hasTelegram: !!a.telegramId, deactivatedAt: a.deactivatedAt,
    hasHistory: !!a.hasHistory, // уже заходив / мав сесії → видаляти не можна (лише деактивувати), навіть після reactivate без Telegram
    pending: !a.telegramId, inviteLink: a.inviteCode && !a.telegramId ? adminInviteLink(a.inviteCode) : null,
    scopeCities: a.scopeCities ?? [], scopeFactoryIds: a.scopeFactoryIds ?? [], canInviteRoles: a.canInviteRoles ?? [], invitedBy: a.invitedBy,
  })));
});

router.post("/admins/:id/web-access-prompt", requireMainAdmin, async (req, res) => {
  const [a] = await db.select({ telegramId: adminsTable.telegramId, username: adminsTable.username, name: adminsTable.name, language: adminsTable.language, deactivatedAt: adminsTable.deactivatedAt }).from(adminsTable).where(eq(adminsTable.id, Number(req.params.id)));
  if (!a || a.deactivatedAt) return fail(res, 404, "Не знайдено");
  const err = await promptWebLogin(a);
  if (err) return fail(res, 400, err);
  ok(res, { ok: true });
});

// Create a new user (invite-only): name + role; returns invite link to share
router.post("/admins", requireMainAdmin, async (req, res) => {
  const { name, role } = req.body ?? {};
  if (!name?.trim()) return fail(res, 400, "Вкажіть ім'я");
  const r = (String(role) as Role);
  if (!(await roleExists(r))) return fail(res, 400, "Невірна роль");
  const canInviteRoles = await cleanInviteRoles(req.body?.canInviteRoles);
  if (!canInviteRoles) return fail(res, 400, "Невірні ролі для запрошень");
  const code = await uniqueAdminCode();
  const [a] = await db.insert(adminsTable).values({ name: name.trim(), role: r, inviteCode: code,
    scopeCities: r === "owner" ? [] : cleanCities(req.body?.scopeCities), scopeFactoryIds: r === "owner" ? [] : cleanIds(req.body?.scopeFactoryIds),
    canInviteRoles, invitedBy: actingAdminId(req) ?? null }).returning();
  ok(res, { id: a!.id, name: a!.name, role: a!.role, inviteLink: adminInviteLink(code) });
});

// Edit name and/or role
router.patch("/admins/:id", requireMainAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { name, role } = req.body ?? {};
  const mainId = await mainAdminId();
  const patch: any = {};
  if (name !== undefined) { if (!String(name).trim()) return fail(res, 400, "Ім'я не може бути порожнім"); patch.name = String(name).trim(); }
  if (role !== undefined) {
    const r = String(role) as Role;
    if (!(await roleExists(r))) return fail(res, 400, "Невірна роль");
    if (id === mainId && r !== "owner") return fail(res, 400, "Головний власник має лишатися власником");
    patch.role = r;
  }
  // скоуп на головного/owner не діє (authRequired його ігнорує) — не зберігаємо, щоб не плутати
  if (req.body?.scopeCities !== undefined) patch.scopeCities = id === mainId ? [] : cleanCities(req.body.scopeCities);
  if (req.body?.scopeFactoryIds !== undefined) patch.scopeFactoryIds = id === mainId ? [] : cleanIds(req.body.scopeFactoryIds);
  if (req.body?.canInviteRoles !== undefined) {
    const roles = await cleanInviteRoles(req.body.canInviteRoles);
    if (!roles) return fail(res, 400, "Невірні ролі для запрошень");
    patch.canInviteRoles = roles;
  }
  if (!Object.keys(patch).length) return fail(res, 400, "Нічого змінювати");
  const [a] = await db.update(adminsTable).set(patch).where(eq(adminsTable.id, id)).returning();
  ok(res, a);
});

// Back-compat: role-only patch
router.patch("/admins/:id/role", requireMainAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const role = String((req.body ?? {}).role) as Role;
  if (!(await roleExists(role))) return fail(res, 400, "Невірна роль");
  if (id === (await mainAdminId()) && role !== "owner") return fail(res, 400, "Головний власник має лишатися власником");
  const [a] = await db.update(adminsTable).set({ role }).where(eq(adminsTable.id, id)).returning();
  ok(res, a);
});

// (Re)generate an invite link — only while the user hasn't linked Telegram yet
router.post("/admins/:id/invite", requireMainAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const [a] = await db.select().from(adminsTable).where(eq(adminsTable.id, id));
  if (!a) return fail(res, 404, "Не знайдено");
  if (a.telegramId) return fail(res, 400, "Користувач вже приєднаний до Telegram");
  let code = a.inviteCode;
  if (!code) { code = await uniqueAdminCode(); await db.update(adminsTable).set({ inviteCode: code }).where(eq(adminsTable.id, id)); }
  ok(res, { inviteLink: adminInviteLink(code) });
});

// Reset web access (clears login + password so the user re-creates them in the bot)
router.post("/admins/:id/reset-web", requireMainAdmin, async (req, res) => {
  const id = Number(req.params.id);
  // Bump token_version too → any active web session of that user is revoked immediately.
  await db.update(adminsTable).set({ username: null, passwordHash: null, tokenVersion: sql`${adminsTable.tokenVersion} + 1` }).where(eq(adminsTable.id, id));
  ok(res, { ok: true });
});

// Деактивація (11.10.2026) — замість hard-delete для людини з історією: усі сесії відкликано,
// token_version піднято, Telegram/логін/пароль/invite стерто, deactivated_at = now. Імʼя в журналах
// лишається, зі списків/пікерів/бота людина зникає. Повернення — reactivate (Telegram і логін
// треба приєднати заново через нове запрошення).
router.post("/admins/:id/deactivate", requireMainAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (id === (await mainAdminId())) return fail(res, 400, "Не можна деактивувати головного власника");
  if (id === (req as AuthedRequest).admin?.adminId) return fail(res, 400, "Не можна деактивувати власний акаунт");
  const [a] = await db.select({ id: adminsTable.id, deactivatedAt: adminsTable.deactivatedAt }).from(adminsTable).where(eq(adminsTable.id, id));
  if (!a) return fail(res, 404, "Не знайдено");
  if (a.deactivatedAt) return fail(res, 400, "Уже деактивований");
  const [full] = await db.select({ telegramId: adminsTable.telegramId }).from(adminsTable).where(eq(adminsTable.id, id));
  if (full?.telegramId) clearState(full.telegramId); // незавершений діалог бота не має дописати в БД після деактивації
  await db.transaction(async (tx) => {
    await tx.update(adminSessionsTable).set({ revokedAt: new Date() }).where(and(eq(adminSessionsTable.adminId, id), isNull(adminSessionsTable.revokedAt)));
    await tx.update(adminsTable).set({ deactivatedAt: new Date(), telegramId: null, username: null, passwordHash: null, inviteCode: null, tokenVersion: sql`${adminsTable.tokenVersion} + 1` }).where(eq(adminsTable.id, id));
  });
  ok(res, { ok: true });
});
router.post("/admins/:id/reactivate", requireMainAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const [a] = await db.select({ id: adminsTable.id, deactivatedAt: adminsTable.deactivatedAt }).from(adminsTable).where(eq(adminsTable.id, id));
  if (!a) return fail(res, 404, "Не знайдено");
  if (!a.deactivatedAt) return fail(res, 400, "Акаунт активний");
  const code = await uniqueAdminCode(); // новий invite — Telegram приєднується заново
  await db.update(adminsTable).set({ deactivatedAt: null, inviteCode: code }).where(eq(adminsTable.id, id));
  ok(res, { ok: true, inviteLink: adminInviteLink(code) });
});

router.delete("/admins/:id", requireMainAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (id === (await mainAdminId())) return fail(res, 400, "Не можна видалити головного власника");
  if (id === (req as AuthedRequest).admin?.adminId) return fail(res, 400, "Не можна видалити власний акаунт");
  const [hist] = await db.select({ h: adminHasHistorySql }).from(adminsTable).where(eq(adminsTable.id, id));
  if (hist?.h) return fail(res, 400, "Користувач уже заходив у панель — видалити не можна, натомість деактивуйте");
  // Clean up FK references first, or the delete fails (500) for anyone who ever logged in
  // or touched recruitment. Audit rows (login_events, candidate_activity) are kept but
  // unlinked; ephemeral sessions are dropped. Решта історії (worker_changes, задачі, документи,
  // умови — FK без каскаду) НЕ чиститься: такого адміна деактивуємо (вище), не видаляємо.
  try {
    await db.transaction(async (tx) => {
      await tx.delete(adminSessionsTable).where(eq(adminSessionsTable.adminId, id));
      await tx.update(loginEventsTable).set({ adminId: null }).where(eq(loginEventsTable.adminId, id));
      await tx.update(candidateActivityTable).set({ adminId: null }).where(eq(candidateActivityTable.adminId, id));
      await tx.update(candidatesTable).set({ assignedAdminId: null }).where(eq(candidatesTable.assignedAdminId, id));
      await tx.update(advanceRequestsTable).set({ decidedBy: null }).where(eq(advanceRequestsTable.decidedBy, id));
      await tx.delete(adminsTable).where(eq(adminsTable.id, id));
    });
  } catch (e: any) {
    const code = e?.cause?.code ?? e?.code;
    if (code === "23503") return fail(res, 400, "На цього користувача посилається історія (зміни працівників, задачі, документи) — видалити не можна, натомість деактивуйте");
    throw e;
  }
  ok(res, { ok: true });
});

// ─── Делеговані запрошення (01.10.2026) ────────────────────────────────────────
// Головний адмін видає людині admins.can_invite_roles (напр. ["office_manager"]) — вона
// запрошує на ці ролі, бачить і перевидає лінки лише СВОЇМ запрошеним (invited_by),
// ролей не редагує. Скоуп нового адміна — не ширший за власний: делегат зі скоупом мусить
// дати непорожній піднабір своїх міст/фабрик (порожній = «усе» = ескалація).
function requireInviter(req: any, res: any, next: any) {
  const a = (req as AuthedRequest).admin;
  if (!a) return res.status(401).json({ error: "unauthorized" });
  if (a.isMain || a.canInviteRoles.length) return next();
  return res.status(403).json({ error: "forbidden" });
}
const inviterRoles = async (req: any): Promise<string[]> => {
  const a = (req as AuthedRequest).admin!;
  if (a.isMain) return (await db.select({ key: rolesTable.key }).from(rolesTable)).map(r => r.key).filter(k => k !== "owner");
  return a.canInviteRoles.filter(k => k !== "owner");
};

router.get("/admin-invites", requireInviter, async (req, res) => {
  const me = (req as AuthedRequest).admin!;
  const allowed = await inviterRoles(req);
  const roles = allowed.length ? await db.select({ key: rolesTable.key, label: rolesTable.label }).from(rolesTable).where(inArray(rolesTable.key, allowed)) : [];
  const mine = await db.select({ id: adminsTable.id, name: adminsTable.name, role: adminsTable.role, telegramId: adminsTable.telegramId, inviteCode: adminsTable.inviteCode,
      username: adminsTable.username, scopeCities: adminsTable.scopeCities, scopeFactoryIds: adminsTable.scopeFactoryIds, createdAt: adminsTable.createdAt })
    .from(adminsTable).where(and(eq(adminsTable.invitedBy, me.adminId), isNull(adminsTable.deactivatedAt))).orderBy(desc(adminsTable.id));
  // Назви для ВСІХ ролей у списку: головний міг потім перевести запрошеного на роль, якої запрошувач
  // видавати не може (OnTon → Ivan Misiura на «Рекрутер», 27.10.2026) — інакше в таблиці сирий ключ
  const extraKeys = [...new Set(mine.map(a => a.role))].filter(k => !roles.some(r => r.key === k));
  const roleLabels: Record<string, string> = Object.fromEntries(roles.map(r => [r.key, r.label]));
  if (extraKeys.length) for (const r of await db.select({ key: rolesTable.key, label: rolesTable.label }).from(rolesTable).where(inArray(rolesTable.key, extraKeys))) roleLabels[r.key] = r.label;
  ok(res, {
    roles,
    roleLabels,
    // власний скоуп — для пікера (null = без обмежень)
    myScope: me.scope ? { cities: me.scope.cities, factoryIds: me.scope.factoryIds } : null,
    invites: mine.map(a => ({
      id: a.id, name: a.name, role: a.role, pending: !a.telegramId, hasWebLogin: !!a.username, hasTelegram: !!a.telegramId,
      inviteLink: a.inviteCode && !a.telegramId ? adminInviteLink(a.inviteCode) : null,
      scopeCities: a.scopeCities ?? [], scopeFactoryIds: a.scopeFactoryIds ?? [], createdAt: a.createdAt,
    })),
  });
});

router.post("/admin-invites", requireInviter, async (req, res) => {
  const me = (req as AuthedRequest).admin!;
  const name = String(req.body?.name ?? "").trim();
  if (!name) return fail(res, 400, "Вкажіть ім'я");
  const role = String(req.body?.role ?? "");
  if (!(await inviterRoles(req)).includes(role) || !(await roleExists(role))) return fail(res, 403, "Немає права запрошувати на цю роль");
  const cities = cleanCities(req.body?.scopeCities);
  const factoryIds = cleanIds(req.body?.scopeFactoryIds);
  if (me.scope) {
    if (!cities.length && !factoryIds.length) return fail(res, 400, "Оберіть місто або фабрики (у межах вашого доступу)");
    const myCities = new Set(me.scope.cities);
    if (cities.some(c => !myCities.has(c.toLocaleLowerCase("pl")))) return fail(res, 403, "Місто поза вашим доступом");
    if (factoryIds.some(id => !me.scope!.factoryIds.includes(id))) return fail(res, 403, "Фабрика поза вашим доступом");
  }
  const code = await uniqueAdminCode();
  const [a] = await db.insert(adminsTable).values({ name, role, inviteCode: code, scopeCities: cities, scopeFactoryIds: factoryIds, invitedBy: me.adminId }).returning();
  ok(res, { id: a!.id, name: a!.name, role: a!.role, inviteLink: adminInviteLink(code) });
});

// Лише свої запрошені: перевидати лінк (поки Telegram не привʼязаний) / відкликати неприйняте
async function myInvitee(req: any, res: any) {
  const id = Number(req.params.id);
  const [a] = await db.select().from(adminsTable).where(eq(adminsTable.id, id));
  if (!a || a.invitedBy !== (req as AuthedRequest).admin!.adminId || a.deactivatedAt) { fail(res, 404, "Не знайдено"); return null; } // деактивований — не «запрошення» делегата
  return a;
}
router.post("/admin-invites/:id/invite", requireInviter, async (req, res) => {
  const a = await myInvitee(req, res); if (!a) return;
  if (a.telegramId) return fail(res, 400, "Користувач вже приєднаний до Telegram");
  let code = a.inviteCode;
  if (!code) { code = await uniqueAdminCode(); await db.update(adminsTable).set({ inviteCode: code }).where(eq(adminsTable.id, a.id)); }
  ok(res, { inviteLink: adminInviteLink(code) });
});
router.post("/admin-invites/:id/web-access-prompt", requireInviter, async (req, res) => {
  const a = await myInvitee(req, res); if (!a) return;
  const err = await promptWebLogin(a);
  if (err) return fail(res, 400, err);
  ok(res, { ok: true });
});
router.delete("/admin-invites/:id", requireInviter, async (req, res) => {
  const a = await myInvitee(req, res); if (!a) return;
  if (a.telegramId) return fail(res, 400, "Запрошення вже прийняте — видалити акаунт може лише головний адміністратор");
  const [hist] = await db.select({ h: adminHasHistorySql }).from(adminsTable).where(eq(adminsTable.id, a.id));
  if (hist?.h) return fail(res, 400, "Користувач уже заходив у панель — видалити може лише головний адміністратор");
  await db.delete(adminsTable).where(eq(adminsTable.id, a.id));
  ok(res, { ok: true });
});

// ─── Roles (web access roles) — head admin only ───────────────────────────────
const slugify = (s: string) => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const cleanKeys = (input: any, allowed: readonly string[]): string[] =>
  Array.isArray(input) ? [...new Set(input.map(String).filter(x => allowed.includes(x)))] : [];
// roles.caps = capability + прапорець режиму «лише перегляд» (не capability, див. lib/roles.ts)
const ROLE_CAP_KEYS: readonly string[] = [...CAP_KEYS, READ_ONLY];

router.get("/roles", requireMainAdmin, async (_req, res) => {
  const rows = await db.select().from(rolesTable).orderBy(rolesTable.sortOrder, rolesTable.id);
  const admins = await db.select({ role: adminsTable.role }).from(adminsTable);
  const inUse = new Map<string, number>();
  for (const a of admins) inUse.set(a.role ?? "", (inUse.get(a.role ?? "") ?? 0) + 1);
  ok(res, rows.map(r => ({
    id: r.id, key: r.key, label: r.label, isSystem: r.isSystem,
    pages: r.pages ?? [], caps: r.caps ?? [], notify: r.notify ?? [], inUse: inUse.get(r.key) ?? 0,
  })));
});

router.post("/roles", requireMainAdmin, async (req, res) => {
  const { label, key, pages, caps, notify } = req.body ?? {};
  if (!label?.trim()) return fail(res, 400, "Вкажіть назву ролі");
  // key is internal (the label is what's shown); non-latin names slug to "" → auto-generate
  let k = slugify(key || label) || `role-${Date.now().toString(36).slice(-6)}`;
  if (await roleExists(k)) k = `${k}-${Date.now().toString(36).slice(-4)}`;
  const max = (await db.select({ s: rolesTable.sortOrder }).from(rolesTable)).reduce((a, r) => Math.max(a, r.s ?? 0), 0);
  const [r] = await db.insert(rolesTable).values({
    key: k, label: String(label).trim(), isSystem: false,
    pages: cleanKeys(pages, PAGE_KEYS), caps: cleanKeys(caps, ROLE_CAP_KEYS), notify: cleanKeys(notify, NOTIFY_KEYS), sortOrder: max + 1,
  }).returning();
  invalidateRolesCache();
  ok(res, r);
});

router.patch("/roles/:id", requireMainAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const [role] = await db.select().from(rolesTable).where(eq(rolesTable.id, id));
  if (!role) return fail(res, 404, "Роль не знайдено");
  const { label, pages, caps, notify } = req.body ?? {};
  // owner is the immutable superuser — label/pages/caps can't change, but its
  // notification prefs are a plain per-role list like everyone else's.
  if (role.key === OWNER && (label !== undefined || pages !== undefined || caps !== undefined)) {
    return fail(res, 400, "Роль «Власник»: можна змінювати лише сповіщення");
  }
  const patch: any = {};
  if (label !== undefined) { if (!String(label).trim()) return fail(res, 400, "Назва не може бути порожньою"); patch.label = String(label).trim(); }
  if (pages !== undefined) patch.pages = cleanKeys(pages, PAGE_KEYS);
  if (caps !== undefined) patch.caps = cleanKeys(caps, ROLE_CAP_KEYS);
  if (notify !== undefined) patch.notify = cleanKeys(notify, NOTIFY_KEYS);
  const [r] = await db.update(rolesTable).set(patch).where(eq(rolesTable.id, id)).returning();
  invalidateRolesCache();
  ok(res, r);
});

router.delete("/roles/:id", requireMainAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const [role] = await db.select().from(rolesTable).where(eq(rolesTable.id, id));
  if (!role) return fail(res, 404, "Роль не знайдено");
  if (role.isSystem) return fail(res, 400, "Системну роль не можна видалити");
  const [used] = await db.select({ id: adminsTable.id }).from(adminsTable).where(eq(adminsTable.role, role.key)).limit(1);
  if (used) return fail(res, 400, "Роль використовується — спершу переназначте користувачів");
  await db.delete(rolesTable).where(eq(rolesTable.id, id));
  invalidateRolesCache();
  ok(res, { ok: true });
});

// ─── Live shifts (today) ──────────────────────────────────────────────────────
router.get("/live", async (req, res) => {
  const weekStart = getCurrentMonday();
  const today = warsawDayName();
  const now = nowWarsaw();
  const candidates = await db.select().from(scheduleWeeksTable).where(eq(scheduleWeeksTable.weekStart, weekStart)).orderBy(desc(scheduleWeeksTable.id));
  const week = candidates.find(w => w.status === "approved") ?? candidates[0];
  // скоуп-адмін бачить живі зміни лише своїх фабрик
  const liveScope = (req as AuthedRequest).admin?.scope ?? null;
  const factories = (await db.select().from(factoriesTable).orderBy(factoriesTable.name)).filter(f => factoryInScope(liveScope, f.id));
  const drivers = await db.select({ id: driversTable.id, name: driversTable.name }).from(driversTable).where(eq(driversTable.isActive, true)).orderBy(driversTable.name);
  // Name lookup for pickup attribution — include inactive drivers too
  const allDrivers = await db.select({ id: driversTable.id, name: driversTable.name }).from(driversTable);
  const driverName = (id: number | null) => id ? (allDrivers.find(d => d.id === id)?.name ?? null) : null;

  // Work in Warsaw "minutes since midnight" to keep timers tz-correct on any client
  const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const shiftsOut: any[] = [];
  if (week) {
    const entries = await db
      .select({ workerId: scheduleEntriesTable.workerId, name: workersTable.fullName, factoryId: scheduleEntriesTable.factoryId, shift: scheduleEntriesTable.shift, status: scheduleEntriesTable.status, pickedUpBy: scheduleEntriesTable.pickedUpBy })
      .from(scheduleEntriesTable)
      .leftJoin(workersTable, eq(scheduleEntriesTable.workerId, workersTable.id))
      .where(and(eq(scheduleEntriesTable.weekId, week.id), eq(scheduleEntriesTable.dayOfWeek, today)));
    const trips = await db
      .select({ factoryId: driverTripsTable.factoryId, shift: driverTripsTable.shift, pickup: driverTripsTable.pickupStartedAt, arrived: driverTripsTable.arrivedFactoryAt })
      .from(driverTripsTable)
      .where(and(eq(driverTripsTable.weekId, week.id), eq(driverTripsTable.dayOfWeek, today)));
    const assigns = await db
      .select({ factoryId: driverShiftAssignmentsTable.factoryId, shift: driverShiftAssignmentsTable.shift, driverId: driverShiftAssignmentsTable.driverId, driverName: driversTable.name })
      .from(driverShiftAssignmentsTable)
      .leftJoin(driversTable, eq(driverShiftAssignmentsTable.driverId, driversTable.id))
      .where(and(eq(driverShiftAssignmentsTable.weekId, week.id), eq(driverShiftAssignmentsTable.dayOfWeek, today), eq(driverShiftAssignmentsTable.kind, "delivery")));

    // One-off shift-time overrides for today (extra shifts / changed hours for a date)
    const todayOv = await loadDateShiftOverrides(warsawDateStr());
    for (const f of factories) {
      const fShifts = factoryShifts(f);
      const fEntries = entries.filter(e => e.factoryId === f.id);
      if (!fEntries.length && !fShifts.length) continue;
      // Iterate ALL shifts that have entries — a shift outside the configured
      // shiftCount (one-off / count lowered later) must still show on the live board.
      for (let s = 1; s <= 6; s++) {
        const sc = String(s) as Shift;
        const list = fEntries.filter(e => e.shift === sc);
        if (!list.length) continue;
        const st = todayOv.get(shiftOverrideKey(f.id, warsawDateStr(), sc)) ?? fShifts[s - 1];
        const enRoute = trips.some(t => t.factoryId === f.id && t.shift === sc && t.pickup && !t.arrived);
        shiftsOut.push({
          factoryId: f.id, factory: f.name, shift: s, usesTransport: f.usesTransport,
          start: st?.start ?? null, end: st?.end ?? null,
          startMin: st ? toMin(st.start) : null, endMin: st ? toMin(st.end) : null,
          drivers: assigns.filter(a => a.factoryId === f.id && a.shift === sc).map(a => ({ id: a.driverId, name: a.driverName })),
          workers: list.map(e => ({
            workerId: e.workerId, name: e.name ?? "—",
            status: e.status, // present | absent | scheduled
            enRoute: e.status !== "present" && e.status !== "absent" && enRoute,
            pickedUpBy: driverName(e.pickedUpBy),
          })),
          present: list.filter(e => e.status === "present").length,
          absent: list.filter(e => e.status === "absent").length,
          total: list.length,
          enRoute,
        });
      }
    }
  }
  // загальний список водіїв (усіх міст) скоуп-адміну не потрібен — водії його змін уже в shifts[].drivers
  ok(res, { weekStart, day: today, nowMin, hasSchedule: !!week, shifts: shiftsOut, drivers: liveScope ? [] : drivers });
});

// Bulk-save driver assignments for a week+factory. `slots`: { "day-shift": number[] }.
// Replaces the whole factory's week assignments in one go (supports several drivers per shift).
// Saving does NOT notify — notification is an explicit separate action.
router.put("/schedule/driver-assignments", requireCap("assignDrivers"), async (req, res) => {
  const { weekStart, factoryId, slots } = req.body ?? {};
  if (!weekStart || !factoryId || typeof slots !== "object") return fail(res, 400, "Невірні дані");
  const week = await ensureWeekRow(String(weekStart)); // allow assigning ahead
  // A pickup-unaware client (Schedule page) sends only "day-shift" keys — then
  // replace ONLY delivery rows and keep the pickups saved via DriverShifts.
  const hasPickupKeys = Object.keys(slots as object).some(k => k.split("-")[2] === "p");
  await db.delete(driverShiftAssignmentsTable).where(and(
    eq(driverShiftAssignmentsTable.weekId, week!.id), eq(driverShiftAssignmentsTable.factoryId, Number(factoryId)),
    ...(hasPickupKeys ? [] : [eq(driverShiftAssignmentsTable.kind, "delivery")]),
  ));
  const rows: any[] = [];
  for (const [key, ids] of Object.entries(slots as Record<string, number[]>)) {
    // "day-shift" = delivery, "day-shift-p" = pickup («Забрати зі зміни»)
    const [day, shift, p] = key.split("-");
    if (!day || !shift || !Array.isArray(ids)) continue;
    for (const id of [...new Set(ids.map(Number).filter(Boolean))]) {
      rows.push({ weekId: week!.id, factoryId: Number(factoryId), dayOfWeek: day as DayOfWeek, shift: shift as Shift, driverId: id, kind: p === "p" ? "pickup" : "delivery" });
    }
  }
  if (rows.length) await db.insert(driverShiftAssignmentsTable).values(rows);
  ok(res, { ok: true, count: rows.length });
});

// Notify each assigned driver of their shifts for this week+factory (explicit action)
router.post("/schedule/notify-drivers", requireCap("assignDrivers"), async (req, res) => {
  const { weekStart, factoryId } = req.body ?? {};
  if (!weekStart || !factoryId) return fail(res, 400, "Невірні дані");
  try {
    const { notifyDriversOfWeek } = await import("../bot/notify");
    const r = await notifyDriversOfWeek(String(weekStart), Number(factoryId));
    ok(res, r);
  } catch (e) {
    logger.error({ err: e }, "notify-drivers failed");
    fail(res, 500, "Помилка розсилки");
  }
});

// Send each scheduled worker their week schedule with the assigned driver per shift.
router.post("/schedule/notify-workers", requireCap("assignDrivers"), async (req, res) => {
  const { weekStart, factoryId } = req.body ?? {};
  if (!weekStart || !factoryId) return fail(res, 400, "Невірні дані");
  try {
    const { notifyWorkersScheduleWithDrivers } = await import("../bot/notify");
    const r = await notifyWorkersScheduleWithDrivers(String(weekStart), Number(factoryId));
    ok(res, r);
  } catch (e) {
    logger.error({ err: e }, "notify-workers failed");
    fail(res, 500, "Помилка розсилки");
  }
});

// ─── Driver board: all factories' shifts for a week + per-driver assignment ──────
const findWeekRow = resolveWeekRow;

// Compact overview of every factory's running shifts (with hours + headcount + assigned drivers).
// Each cell also carries pickup («Забрати зі зміни») assignments and a `pickupGap`
// warning when nobody is set to take the shift's workers home (see gap rules below).
router.get("/driver-board", requireCap("assignDrivers"), async (req, res) => {
  const weekStart = String(req.query.weekStart);
  if (!weekStart) return fail(res, 400, "weekStart обовʼязковий");
  const week = await findWeekRow(weekStart);
  // Factories without agency transport never get drivers assigned — keep them off the board.
  const factories = await db.select().from(factoriesTable).where(eq(factoriesTable.usesTransport, true)).orderBy(factoriesTable.name);
  const drivers = await db.select({ id: driversTable.id, name: driversTable.name, seats: driversTable.seats, isHeadDriver: driversTable.isHeadDriver, telegramId: driversTable.telegramId })
    .from(driversTable).where(eq(driversTable.isActive, true)).orderBy(desc(driversTable.isHeadDriver), driversTable.name);
  const seatsOf = new Map(drivers.map(d => [d.id, d.seats]));

  let entries: { factoryId: number; day: string; shift: string }[] = [];
  // Self-transport people per cell — NOT in headcount, but shown so the driver
  // understands why the board count is lower than the factory schedule list.
  let selfEntries: { factoryId: number; day: string; shift: string }[] = [];
  let assigns: { factoryId: number; day: string; shift: string; driverId: number; driverName: string | null; kind: string }[] = [];
  const cancelledSet = new Set<string>();
  if (week) {
    const cRows = await db.select({ factoryId: shiftCancellationsTable.factoryId, day: shiftCancellationsTable.dayOfWeek, shift: shiftCancellationsTable.shift })
      .from(shiftCancellationsTable).where(eq(shiftCancellationsTable.weekId, week.id));
    for (const c of cRows) cancelledSet.add(`${c.factoryId}-${c.day}-${c.shift}`);
  }
  if (week) {
    // Self-transport workers get to work on their own → excluded from pickup headcount.
    // (режим — по фабриці й поденно, services/selfTransport.ts)
    const isSelf = await selfPredicateForWeek(week.id);
    const allEntries = await db.select({ workerId: scheduleEntriesTable.workerId, factoryId: scheduleEntriesTable.factoryId, day: scheduleEntriesTable.dayOfWeek, shift: scheduleEntriesTable.shift })
      .from(scheduleEntriesTable).where(eq(scheduleEntriesTable.weekId, week.id));
    entries = allEntries.filter(e => !isSelf(e.workerId, e.factoryId, e.day));
    selfEntries = allEntries.filter(e => isSelf(e.workerId, e.factoryId, e.day));
    assigns = await db.select({ factoryId: driverShiftAssignmentsTable.factoryId, day: driverShiftAssignmentsTable.dayOfWeek, shift: driverShiftAssignmentsTable.shift, driverId: driverShiftAssignmentsTable.driverId, driverName: driversTable.name, kind: driverShiftAssignmentsTable.kind })
      .from(driverShiftAssignmentsTable).leftJoin(driversTable, eq(driverShiftAssignmentsTable.driverId, driversTable.id))
      .where(eq(driverShiftAssignmentsTable.weekId, week.id));
  }

  const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h! * 60 + m!; };
  // One-off per-day shift times (extra shifts / changed hours for a single date)
  const boardOv: ShiftOverrideMap = week ? await loadWeekShiftOverrides(weekStart) : new Map();
  const out = factories.map(f => {
    const fShifts = factoryShifts(f);
    const n = Math.min(6, Math.max(1, f.shiftCount ?? fShifts.length ?? 1));
    const effTime = (day: string, s: number) => overrideFor(boardOv, f.id, weekStart, day, s) ?? fShifts[s - 1];
    const headcountOf = (day: string, sc: string) => entries.filter(e => e.factoryId === f.id && e.day === day && e.shift === sc).length;
    const selfCountOf = (day: string, sc: string) => selfEntries.filter(e => e.factoryId === f.id && e.day === day && e.shift === sc).length;
    const cellAssigns = (day: string, sc: string, kind: string) =>
      assigns.filter(a => a.factoryId === f.id && a.day === day && a.shift === sc && a.kind === kind).map(a => ({ id: a.driverId, name: a.driverName }));

    // Who takes shift N's workers home if no explicit pickup is assigned?
    // The delivery drivers of the shift that STARTS when N ends (same day, or the
    // next day when N crosses midnight). Gap = no such drivers at all, or the
    // headcount doesn't fit even into the largest buses: exact capacities aren't
    // tracked (vehicles rotate), the fleet is 9- and 20-seat buses, so an unknown
    // vehicle counts as 20 seats and we only flag what is certainly impossible.
    const pickupGapFor = (day: string, idx: number): { reason: string; people: number; seats: number | null } | null => {
      const st = effTime(day, idx + 1);
      const people = headcountOf(day, String(idx + 1));
      if (!st || people === 0) return null;
      if (cancelledSet.has(`${f.id}-${day}-${idx + 1}`)) return null; // cancelled cell — no run at all
      if (cellAssigns(day, String(idx + 1), "pickup").length > 0) return null; // explicitly covered
      const crossesMidnight = toMin(st.end) <= toMin(st.start);
      const coverDay = crossesMidnight ? DAYS[(DAYS.indexOf(day as any) + 1) % 7]! : day;
      let coverShift = 0;
      for (let s2 = 1; s2 <= 6; s2++) { if (effTime(coverDay, s2)?.start === st.end) { coverShift = s2; break; } }
      const covering = coverShift > 0 && headcountOf(coverDay, String(coverShift)) > 0
        ? cellAssigns(coverDay, String(coverShift), "delivery") : [];
      if (covering.length === 0) return { reason: "none", people, seats: null };
      const seats = covering.reduce<number>((a, d) => a + (seatsOf.get(d.id) ?? 20), 0);
      return seats < people ? { reason: "capacity", people, seats } : null;
    };

    const cells: any[] = [];
    for (const day of DAYS) {
      // ALL shifts, not just 1..shiftCount: cells with people/drivers outside the
      // configured count (one-off shifts) must stay visible to drivers.
      for (let s = 1; s <= 6; s++) {
        const sc = String(s);
        const headcount = headcountOf(day, sc);
        const selfCount = selfCountOf(day, sc);
        const cellDrivers = cellAssigns(day, sc, "delivery");
        const pickupDrivers = cellAssigns(day, sc, "pickup");
        if (headcount === 0 && selfCount === 0 && cellDrivers.length === 0 && pickupDrivers.length === 0) continue; // only relevant shifts
        const st = effTime(day, s);
        const cancelled = cancelledSet.has(`${f.id}-${day}-${sc}`);
        cells.push({ day, shift: sc, start: st?.start ?? null, end: st?.end ?? null, headcount, selfCount, drivers: cellDrivers, pickupDrivers, pickupGap: cancelled ? null : pickupGapFor(day, s - 1), cancelled });
      }
    }
    return { id: f.id, name: f.name, shiftCount: n, cells };
  }).filter(f => f.cells.length > 0);

  ok(res, { weekStart, hasWeek: !!week, factories: out, drivers });
});

// Save ONE driver's assignments across all factories for a week (full replace for that driver).
router.put("/schedule/driver-assignments/by-driver", requireCap("assignDrivers"), async (req, res) => {
  const { weekStart, driverId, slots } = req.body ?? {};
  if (!weekStart || !driverId || typeof slots !== "object") return fail(res, 400, "Невірні дані");
  const week = await ensureWeekRow(String(weekStart));
  await db.delete(driverShiftAssignmentsTable).where(and(
    eq(driverShiftAssignmentsTable.weekId, week!.id), eq(driverShiftAssignmentsTable.driverId, Number(driverId)),
  ));
  const rows: any[] = [];
  for (const [factoryId, keys] of Object.entries(slots as Record<string, string[]>)) {
    if (!Array.isArray(keys)) continue;
    for (const key of [...new Set(keys)]) {
      // "day-shift" = delivery, "day-shift-p" = pickup («Забрати зі зміни»)
      const [day, shift, p] = String(key).split("-");
      if (!day || !shift) continue;
      rows.push({ weekId: week!.id, factoryId: Number(factoryId), dayOfWeek: day as DayOfWeek, shift: shift as Shift, driverId: Number(driverId), kind: p === "p" ? "pickup" : "delivery" });
    }
  }
  if (rows.length) await db.insert(driverShiftAssignmentsTable).values(rows);
  ok(res, { ok: true, count: rows.length });
});

// Notify ONE driver of their week (explicit action)
router.post("/schedule/notify-driver", requireCap("assignDrivers"), async (req, res) => {
  const { weekStart, driverId } = req.body ?? {};
  if (!weekStart || !driverId) return fail(res, 400, "Невірні дані");
  try {
    const { notifyDriverOfWeek } = await import("../bot/notify");
    const r = await notifyDriverOfWeek(String(weekStart), Number(driverId));
    ok(res, r);
  } catch (e) {
    logger.error({ err: e }, "notify-driver failed");
    fail(res, 500, "Помилка розсилки");
  }
});

// Copy all driver assignments from one week to another (full replace of target week)
router.post("/schedule/driver-assignments/copy-week", requireCap("assignDrivers"), async (req, res) => {
  const { fromWeekStart, toWeekStart } = req.body ?? {};
  if (!fromWeekStart || !toWeekStart) return fail(res, 400, "Невірні дані");
  const from = await findWeekRow(String(fromWeekStart));
  if (!from) return fail(res, 400, "У попередньому тижні немає графіку");
  const src = await db.select().from(driverShiftAssignmentsTable).where(eq(driverShiftAssignmentsTable.weekId, from.id));
  if (!src.length) return fail(res, 400, "У попередньому тижні немає призначень водіїв");
  const to = await ensureWeekRow(String(toWeekStart));
  await db.delete(driverShiftAssignmentsTable).where(eq(driverShiftAssignmentsTable.weekId, to!.id));
  await db.insert(driverShiftAssignmentsTable).values(src.map(r => ({
    weekId: to!.id, factoryId: r.factoryId, dayOfWeek: r.dayOfWeek, shift: r.shift, driverId: r.driverId, kind: r.kind,
  })));
  ok(res, { ok: true, count: src.length });
});

// ─── Notifications (on-site bell) ─────────────────────────────────────────────
router.get("/notifications", async (req: AuthedRequest, res) => {
  const role = req.admin!.role;
  const myId = req.admin!.adminId;
  // дзвіночок — невиходи/скасування по всіх містах; адміну зі скоупом не показуємо (lib/scope.ts)
  if (req.admin!.scope) return ok(res, []);
  const rows = await db.select().from(notificationsTable).orderBy(desc(notificationsTable.id)).limit(50);
  const seesAll = role === "owner";
  const mine = rows.filter(n => seesAll || n.audience === "both" || n.audience === role);
  ok(res, mine.map(n => ({
    id: n.id, type: n.type, title: n.title, body: n.body, createdAt: n.createdAt,
    read: (n.readBy ?? []).includes(myId),
  })));
});

router.post("/notifications/read", async (req: AuthedRequest, res) => {
  const myId = req.admin!.adminId;
  const role = req.admin!.role;
  // Numeric id = one notification; anything else (the bell sends "all") = everything visible.
  const idNum = Number((req.body ?? {}).id);
  const me = JSON.stringify([myId]);
  const conds = [sql`NOT ${notificationsTable.readBy} @> ${me}::jsonb`];
  if (Number.isInteger(idNum) && idNum > 0) conds.push(eq(notificationsTable.id, idNum));
  if (role !== "owner") conds.push(inArray(notificationsTable.audience, ["both", role]));
  await db.update(notificationsTable)
    .set({ readBy: sql`${notificationsTable.readBy} || ${me}::jsonb` })
    .where(and(...conds));
  ok(res, { ok: true });
});

export default router;
