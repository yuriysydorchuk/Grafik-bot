// Модуль «Легалізація» — фаза 2 (API). Cap `legalization` (D6): ведення документів
// зі строками/номерами/справами, правила, дашборд і Excel. Світлофори без деталей
// (GET /workers/:id/legality) — будь-якій авторизованій ролі.
//
// Гейти — per-route (не голий router.use(gate)): див. коментар у routes/contracts.ts.
// Payroll-інваріант: тут НЕМАЄ жодного запису у workers.* — лише worker_documents,
// legal_rules, worker_legality (кеш) і document_audit.
import { Router, type IRouter } from "express";
import { parseKzis } from "../lib/kzis";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  db, workersTable, workerDocumentsTable, documentTypesTable, legalRulesTable, workerLegalityTable, workerChangesTable,
  factoriesTable, companiesTable, workerFactoriesTable, contractsTable, adminsTable, tasksTable, uaNotificationSkipsTable,
} from "@workspace/db";
import { authRequired, requireCap, requireAnyCap, type AuthedRequest } from "../lib/auth";
import { recomputeWorkerLegality, recomputeAllActiveLegality, warsawToday } from "../services/legalityRecompute";
import { documentAuditDiff, documentAuditRows } from "../services/documentAudit";
import { documentChanged, workerLegalityChanged } from "../services/documentEvents";
import { STAY_ARTICLE_CODES, stayArticleOf } from "../services/stayArticles";
import { sendDocumentRequest } from "../services/docRequests";
import { PAYROLL_GROUPS, resolveStatusMap } from "../services/legalStatusMap";
import { nameCaps } from "../services/drive";
import { logger } from "../lib/logger";
import { applyNotificationHours, notifyFactoryOfDocument, revokeNotificationHours } from "../services/notifyHours";
import { workerInScopeSql } from "../lib/scope";
import { loadWorkNow, WORKING_NOW_DAYS } from "../services/workingNow";
import { loadAptLimits } from "../services/aptLimit";

const router: IRouter = Router();
router.use(authRequired);
const LG = requireCap("legalization");
const ok = (res: any, data: any) => res.json(data);
const fail = (res: any, code: number, msg: string) => res.status(code).json({ error: msg });
const adminOf = (req: any) => ({ adminId: (req as AuthedRequest).admin?.adminId ?? null, name: (req as AuthedRequest).admin?.name ?? null });
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const CASE_STATUSES = new Set(["to_submit", "submitted", "in_progress", "decision_positive", "decision_negative", "withdrawn"]);

// Громадянство для експорту у формі ZUS (каталог — web/src/lib/nationality.tsx; прикметники — lib/countries.ts CITIZENSHIP_ZUS)
const NAT_PL: Record<string, string> = {
  ukraine: "ukraińskie", belarus: "białoruskie", poland: "polskie", moldova: "mołdawskie", romania: "rumuńskie", georgia: "gruzińskie",
  azerbaijan: "azerbejdżańskie", turkey: "tureckie", eu_other: "UE/EOG", africa: "Afryka", latin_america: "Ameryka Łacińska",
  central_asia: "Azja Środkowa", south_asia: "Azja Południowa", other: "Inne",
};
const STATUS_PL: Record<string, string> = { legal: "OK", pending: "W toku", expiring: "Wygasa", illegal: "BRAK PODSTAWY", unknown: "Brak danych" };
const RULE_LABEL_PL: Record<string, string> = { "stay.pl_citizen": "Obywatel PL", "stay.eu_citizen": "Obywatel UE/EOG" };

type AxisBasis = { basisDocId: number | null; basisRuleCode: string | null; expiresAt: string | null };
type Axes = { stay?: AxisBasis; work?: AxisBasis; contract?: AxisBasis };

// ── Світлофори одного працівника (будь-яка роль) ──
router.get("/workers/:id/legality", async (req, res) => {
  const id = Number(req.params.id);
  let [row] = await db.select().from(workerLegalityTable).where(eq(workerLegalityTable.workerId, id));
  if (!row) {
    const r = await recomputeWorkerLegality(id);
    if (!r) return fail(res, 404, "Не знайдено");
    [row] = await db.select().from(workerLegalityTable).where(eq(workerLegalityTable.workerId, id));
  }
  // відкрита зміна ефективного статусу виплат (за документами) — офіс приймає/відхиляє в профілі
  const [pendingChange] = await db.select({
    id: workerChangesTable.id, oldValue: workerChangesTable.oldValue, newValue: workerChangesTable.newValue,
    effectiveDate: workerChangesTable.effectiveDate, createdAt: workerChangesTable.createdAt,
  }).from(workerChangesTable).where(and(
    eq(workerChangesTable.workerId, id), eq(workerChangesTable.field, "effectiveLegalStatus"),
    isNull(workerChangesTable.reviewDismissedAt), isNull(workerChangesTable.appliedRows),
  )).orderBy(desc(workerChangesTable.id)).limit(1);
  // остання зміна за документами будь-якого стану — інфо-рядок у профілі: застосовано авто /
  // чекає розлоку / відхилено (з «Повернути»); adminId NULL = зроблено системою
  const [recent] = await db.select().from(workerChangesTable).where(and(
    eq(workerChangesTable.workerId, id), eq(workerChangesTable.field, "effectiveLegalStatus"),
  )).orderBy(desc(workerChangesTable.id)).limit(1);
  const recentEffectiveChange = recent ? {
    id: recent.id, oldValue: recent.oldValue, newValue: recent.newValue, effectiveDate: recent.effectiveDate, createdAt: recent.createdAt,
    state: recent.reviewDismissedAt != null ? "dismissed" : recent.appliedRows != null ? "applied" : "pending",
    appliedCount: Array.isArray(recent.appliedRows) ? recent.appliedRows.length : 0,
    lockedCount: Array.isArray(recent.skippedLocked) ? recent.skippedLocked.length : 0,
    byAdmin: recent.adminId != null, dismissedAt: recent.reviewDismissedAt,
  } : null;
  // статус для виплат по фабриках (>1 роботодавця): рядок Agram може бути «за документами», рядок Sushi — ні
  const byFactory = await (await import("../services/legalityMonth")).payrollByFactory(id).catch(() => []);
  // роботодавці движка (#44): профіль ∪ умови ∪ явки, з джерелом і датою початку — профіль показує, звідки взявся обовʼязок
  const [wrow] = await db.select({ id: workersTable.id, factoryId: workersTable.factoryId, companyId: workersTable.companyId }).from(workersTable).where(eq(workersTable.id, id));
  const { loadWorkerEmployers, warsawToday } = await import("../services/legalityRecompute");
  const employers = wrow ? await loadWorkerEmployers(wrow, warsawToday()).catch(() => []) : [];
  ok(res, row ? { ...row, pendingEffectiveChange: pendingChange ?? null, recentEffectiveChange, payrollByFactory: byFactory, employers } : null);
});
router.post("/workers/:id/legality/recompute", LG, async (req, res) => {
  const id = Number(req.params.id);
  const r = await recomputeWorkerLegality(id);
  if (!r) return fail(res, 404, "Не знайдено");
  const [row] = await db.select().from(workerLegalityTable).where(eq(workerLegalityTable.workerId, id));
  ok(res, row);
});
// ── Ручне підтвердження громадянства (29.09.2026) ──
// «Поляк/ЄС» із документами іноземця (TRC/віза) — движок не застосовує правило громадянства
// (причина nationality_doc_conflict), поки офіс не підтвердить, що громадянство справді отримано.
// Скидається сам при зміні nationality у PATCH /workers/:id. Журнал — worker_changes.nationalityVerified.
async function setNationalityVerified(req: AuthedRequest, res: any, verified: boolean) {
  const id = Number(req.params.id);
  const [w] = await db.select({ id: workersTable.id, nationality: workersTable.nationality, verifiedAt: workersTable.nationalityVerifiedAt })
    .from(workersTable).where(eq(workersTable.id, id));
  if (!w) return fail(res, 404, "Не знайдено");
  if (verified && !w.nationality) return fail(res, 400, "Спершу вкажи громадянство в профілі");
  const was = !!w.verifiedAt;
  if (was !== verified) {
    const adminId = req.admin?.adminId ?? null;
    await db.update(workersTable).set({ nationalityVerifiedAt: verified ? new Date() : null, nationalityVerifiedBy: verified ? adminId : null }).where(eq(workersTable.id, id));
    await db.insert(workerChangesTable).values({ workerId: id, field: "nationalityVerified", oldValue: String(was), newValue: String(verified), effectiveDate: warsawToday(), adminId });
    await workerLegalityChanged(id);
  }
  const [row] = await db.select().from(workerLegalityTable).where(eq(workerLegalityTable.workerId, id));
  ok(res, { verified, legality: row ?? null });
}
// «Powiadomienie не потрібне» (зголошення #74, 10.12.2026): з рядка задачі UA або з профілю, причина обовʼязкова;
// по фірмі (companyId) або по всіх (null). Обовʼязок движка стає виконаним, людина зникає зі списків задач UA
// і не повертається, поки зняття стоїть; «Повернути» — DELETE. Хто/коли/чому — у самому рядку зняття
// (не в worker_changes: той журнал читає ревʼю сводної, а powiadomienie виплат не стосується).
const UA_SKIP = requireAnyCap("legalization", "editData");
async function afterUaSkip(workerId: number) {
  await workerLegalityChanged(workerId);
  await import("../services/uaNotification").then(m => m.syncUaNotificationTasks()).catch(e => logger.warn({ err: String(e), workerId }, "ua sync after skip failed"));
}
router.post("/workers/:id/ua-skip", UA_SKIP, async (req, res) => {
  const workerId = Number(req.params.id);
  if (!Number.isInteger(workerId) || workerId <= 0) return fail(res, 400, "bad id");
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  const companyId = req.body?.companyId == null || req.body.companyId === "" ? null : Number(req.body.companyId);
  if (!reason) return fail(res, 400, "Вкажіть причину");
  if (reason.length > 500) return fail(res, 400, "Причина задовга");
  if (companyId != null && !(Number.isInteger(companyId) && companyId > 0)) return fail(res, 400, "Невідома фірма");
  const [w] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return fail(res, 404, "Не знайдено");
  const { adminId } = adminOf(req);
  await db.transaction(async tx => {
    await tx.delete(uaNotificationSkipsTable).where(and(eq(uaNotificationSkipsTable.workerId, workerId), companyId == null ? isNull(uaNotificationSkipsTable.companyId) : eq(uaNotificationSkipsTable.companyId, companyId)));
    await tx.insert(uaNotificationSkipsTable).values({ workerId, companyId, reason, adminId });
  });
  await afterUaSkip(workerId);
  ok(res, { ok: true });
});
router.delete("/workers/:id/ua-skip", UA_SKIP, async (req, res) => {
  const workerId = Number(req.params.id);
  const raw = req.query.companyId;
  const companyId = raw == null || raw === "" ? null : Number(raw);
  if (!Number.isInteger(workerId) || workerId <= 0 || (companyId != null && !(Number.isInteger(companyId) && companyId > 0))) return fail(res, 400, "bad id");
  const gone = await db.delete(uaNotificationSkipsTable).where(and(eq(uaNotificationSkipsTable.workerId, workerId), companyId == null ? isNull(uaNotificationSkipsTable.companyId) : eq(uaNotificationSkipsTable.companyId, companyId))).returning();
  if (!gone.length) return fail(res, 404, "Зняття не знайдено");
  await afterUaSkip(workerId);
  ok(res, { ok: true });
});

router.post("/workers/:id/nationality/verify", LG, (req, res) => setNationalityVerified(req as AuthedRequest, res, true));
router.delete("/workers/:id/nationality/verify", LG, (req, res) => setNationalityVerified(req as AuthedRequest, res, false));

// Глобальні параметри для UI (будь-яка роль): дата кінця UKR (ефективний строк status_ukr у списку документів),
// дефолтний lead — без розкриття решти правил.
router.get("/legalization/globals", async (_req, res) => {
  const rows = await db.select().from(legalRulesTable).where(and(eq(legalRulesTable.isActive, true), inArray(legalRulesTable.code, ["global.ukr_status_end", "defaults.lead_days"])));
  const today = warsawToday();
  const live = rows.filter(r => r.effectiveFrom <= today && (!r.effectiveTo || r.effectiveTo > today));
  const ukr = live.find(r => r.code === "global.ukr_status_end");
  const lead = live.find(r => r.code === "defaults.lead_days");
  ok(res, { today, ukrStatusEnd: (ukr?.conditions as any)?.date ?? null, defaultLeadDays: (lead?.conditions as any)?.defaultLeadDays ?? 24, urgentDays: (lead?.conditions as any)?.urgentDays ?? 7 });
});

// Мапа статусів (services/legalStatusMap.ts) + назви типів з каталогу — вкладка «Правила легальності».
// ── Додаткові фабрики працівника (worker_factories) — вісь «умова» вимагає пакет на кожну ──
const WF = requireAnyCap("editData", "legalization");
router.get("/workers/:id/factories", async (req, res) => {
  const workerId = Number(req.params.id);
  // companyId/companyName — ефективна фірма-роботодавець на цій фабриці (worker_factories.company_id ?? фірма фабрики)
  const rows = await db.select({
      id: workerFactoriesTable.id, factoryId: workerFactoriesTable.factoryId, factoryName: factoriesTable.name, multiFirm: factoriesTable.multiFirm,
      companyId: sql<number | null>`coalesce(${workerFactoriesTable.companyId}, ${factoriesTable.companyId})`, companyName: companiesTable.name,
      validFrom: workerFactoriesTable.validFrom, validTo: workerFactoriesTable.validTo, note: workerFactoriesTable.note,
    })
    .from(workerFactoriesTable).leftJoin(factoriesTable, eq(workerFactoriesTable.factoryId, factoriesTable.id))
    .leftJoin(companiesTable, eq(companiesTable.id, sql`coalesce(${workerFactoriesTable.companyId}, ${factoriesTable.companyId})`))
    .where(eq(workerFactoriesTable.workerId, workerId)).orderBy(factoriesTable.name);
  ok(res, rows);
});
const parseCompany = async (v: unknown): Promise<number | null | "bad"> => {
  if (v == null || v === "") return null;
  const id = Number(v);
  if (!Number.isInteger(id)) return "bad";
  const [c] = await db.select({ id: companiesTable.id }).from(companiesTable).where(eq(companiesTable.id, id));
  return c ? id : "bad";
};
router.post("/workers/:id/factories", WF, async (req, res) => {
  const workerId = Number(req.params.id);
  const b = req.body ?? {};
  const factoryId = Number(b.factoryId);
  if (!Number.isInteger(factoryId)) return fail(res, 400, "factoryId");
  if (b.validFrom != null && b.validFrom !== "" && !isDate(b.validFrom)) return fail(res, 400, "validFrom: YYYY-MM-DD");
  if (b.validTo != null && b.validTo !== "" && !isDate(b.validTo)) return fail(res, 400, "validTo: YYYY-MM-DD");
  const companyId = await parseCompany(b.companyId);
  if (companyId === "bad") return fail(res, 400, "companyId: фірму не знайдено");
  const [w] = await db.select({ id: workersTable.id, factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return fail(res, 404, "Працівника не знайдено");
  if (w.factoryId === factoryId) return fail(res, 400, "Це основна фабрика працівника — вона вже в списку");
  const [f] = await db.select({ id: factoriesTable.id, multiFirm: factoriesTable.multiFirm }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!f) return fail(res, 404, "Фабрику не знайдено");
  if (f.multiFirm && companyId == null) return fail(res, 400, "Мультифірмова фабрика — вкажіть, яка наша фірма є роботодавцем на ній");
  const set = { validFrom: b.validFrom || null, validTo: b.validTo || null, companyId: f.multiFirm ? companyId : null };
  const [row] = await db.insert(workerFactoriesTable).values({ workerId, factoryId, ...set, note: typeof b.note === "string" && b.note.trim() ? b.note.trim() : null })
    .onConflictDoUpdate({ target: [workerFactoriesTable.workerId, workerFactoriesTable.factoryId], set }).returning();
  await workerLegalityChanged(workerId);
  ok(res, row);
});
router.patch("/worker-factories/:id", WF, async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body ?? {};
  const patch: Record<string, unknown> = {};
  if (b.validFrom !== undefined) { if (b.validFrom && !isDate(b.validFrom)) return fail(res, 400, "validFrom"); patch.validFrom = b.validFrom || null; }
  if (b.validTo !== undefined) { if (b.validTo && !isDate(b.validTo)) return fail(res, 400, "validTo"); patch.validTo = b.validTo || null; }
  if (b.note !== undefined) patch.note = b.note ? String(b.note).trim() : null;
  if (b.companyId !== undefined) { const c = await parseCompany(b.companyId); if (c === "bad") return fail(res, 400, "companyId"); patch.companyId = c; }
  const [row] = await db.update(workerFactoriesTable).set(patch).where(eq(workerFactoriesTable.id, id)).returning();
  if (!row) return fail(res, 404, "Не знайдено");
  await workerLegalityChanged(row.workerId);
  ok(res, row);
});
router.delete("/worker-factories/:id", WF, async (req, res) => {
  const id = Number(req.params.id);
  const [row] = await db.delete(workerFactoriesTable).where(eq(workerFactoriesTable.id, id)).returning();
  if (!row) return fail(res, 404, "Не знайдено");
  await workerLegalityChanged(row.workerId);
  ok(res, { ok: true });
});

// Чинна мапа = правило payroll.status_map (якщо є) поверх дефолтів коду.
router.get("/legalization/status-map", async (_req, res) => {
  const types = await db.select({ code: documentTypesTable.code, name: documentTypesTable.name, isActive: documentTypesTable.isActive }).from(documentTypesTable);
  const nameOf = new Map(types.map(t => [t.code, t.name]));
  const today = warsawToday();
  const [rule] = await db.select().from(legalRulesTable)
    .where(and(eq(legalRulesTable.code, "payroll.status_map"), eq(legalRulesTable.isActive, true), sql`${legalRulesTable.effectiveFrom} <= ${today}`, sql`(${legalRulesTable.effectiveTo} IS NULL OR ${legalRulesTable.effectiveTo} > ${today})`))
    .orderBy(desc(legalRulesTable.effectiveFrom)).limit(1);
  const m = resolveStatusMap(rule?.conditions as Record<string, unknown> | undefined);
  ok(res, {
    groups: PAYROLL_GROUPS,
    studentMaxAge: m.studentMaxAge,
    overridden: m.overridden,
    rule: rule ? { id: rule.id, effectiveFrom: rule.effectiveFrom, verifiedAt: rule.verifiedAt, note: rule.note } : null,
    statuses: m.statuses.map(s => ({ ...s, docTypes: m.docTypes.filter(d => d.status === s.status).map(d => ({ code: d.typeCode, name: nameOf.get(d.typeCode) ?? d.typeCode })) })),
    docTypes: m.docTypes.map(d => ({ ...d, name: nameOf.get(d.typeCode) ?? d.typeCode, inCatalog: nameOf.has(d.typeCode) })),
  });
});

// ── Дашборд ──
async function dashboardRows() {
  const rows = await db.select({
      id: workersTable.id, fullName: workersTable.fullName, workerCode: workersTable.workerCode,
      nationality: workersTable.nationality, legalStatus: workersTable.legalStatus, companyId: workersTable.companyId,
      factoryId: workersTable.factoryId, factoryName: factoriesTable.name, companyName: companiesTable.name,
      lg: workerLegalityTable,
    })
    .from(workersTable)
    .leftJoin(factoriesTable, eq(workersTable.factoryId, factoriesTable.id))
    .leftJoin(companiesTable, eq(workersTable.companyId, companiesTable.id))
    .leftJoin(workerLegalityTable, eq(workerLegalityTable.workerId, workersTable.id))
    .where(eq(workersTable.isActive, true))
    .orderBy(workersTable.fullName);
  // назви документів-підстав (по осях)
  const docIds = new Set<number>();
  for (const r of rows) { const a = (r.lg?.axes ?? {}) as Axes; if (a.stay?.basisDocId) docIds.add(a.stay.basisDocId); if (a.work?.basisDocId) docIds.add(a.work.basisDocId); }
  const docName = new Map<number, string>();
  if (docIds.size) {
    const docs = await db.select({ id: workerDocumentsTable.id, title: workerDocumentsTable.title, typeName: documentTypesTable.name })
      .from(workerDocumentsTable).leftJoin(documentTypesTable, eq(workerDocumentsTable.docTypeId, documentTypesTable.id))
      .where(inArray(workerDocumentsTable.id, [...docIds]));
    for (const d of docs) docName.set(d.id, d.typeName ?? d.title);
  }
  const pendingCounts = new Map<number, number>();
  for (const p of await db.select({ workerId: workerDocumentsTable.workerId, n: sql<number>`count(*)::int` }).from(workerDocumentsTable)
    .where(eq(workerDocumentsTable.status, "pending")).groupBy(workerDocumentsTable.workerId)) pendingCounts.set(p.workerId, p.n);
  const basis = (a?: Axes["stay"]) => !a ? null : a.basisDocId ? { label: docName.get(a.basisDocId) ?? null, until: a.expiresAt, docId: a.basisDocId }
    : a.basisRuleCode ? { label: RULE_LABEL_PL[a.basisRuleCode] ?? a.basisRuleCode, until: null, docId: null } : null;
  // вісь «умова»: basisDocId = id умови; підпис — фабрика умови або «Biuro»
  const contractIds = new Set<number>();
  for (const r of rows) { const c = ((r.lg?.axes ?? {}) as Axes).contract; if (c?.basisDocId) contractIds.add(c.basisDocId); }
  const contractLabel = new Map<number, string>();
  if (contractIds.size) {
    const cs = await db.select({ id: contractsTable.id, factoryName: factoriesTable.name })
      .from(contractsTable).leftJoin(factoriesTable, eq(contractsTable.factoryId, factoriesTable.id)).where(inArray(contractsTable.id, [...contractIds]));
    for (const c of cs) contractLabel.set(c.id, c.factoryName ? `Umowa — ${c.factoryName}` : "Umowa — Biuro");
  }
  const contractBasis = (a?: Axes["contract"]) => !a || !a.basisDocId ? null : { label: contractLabel.get(a.basisDocId) ?? "Umowa", until: a.expiresAt, docId: null };
  // відповідальний фабрики (factories.responsible_admin_id, модуль «Задачі» D7) — колонка Excel «Odpowiedzialny»
  const responsibleByFactory = new Map<number, string>();
  for (const f of await db.select({ id: factoriesTable.id, name: adminsTable.name }).from(factoriesTable).innerJoin(adminsTable, eq(factoriesTable.responsibleAdminId, adminsTable.id))) responsibleByFactory.set(f.id, f.name);
  // відкрита автозадача по працівнику (макет: колонка «Задача» — «в роботі #184»)
  const openTasks = rows.length ? await db.select({ id: tasksTable.id, workerId: tasksTable.workerId, status: tasksTable.status, title: tasksTable.title, assigneeAdminId: tasksTable.assigneeAdminId })
    .from(tasksTable).where(and(inArray(tasksTable.workerId, rows.map(r => r.id)), inArray(tasksTable.status, ["open", "in_progress", "review"]), sql`${tasksTable.source} like 'auto:%'`))
    .orderBy(sql`case ${tasksTable.priority} when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end`, tasksTable.id) : [];
  const taskOf = new Map<number, { id: number; status: string; title: string; assigneeName: string | null; count: number }>();
  const adminNames = new Map((await db.select({ id: adminsTable.id, name: adminsTable.name }).from(adminsTable)).map(a => [a.id, a.name]));
  for (const t of openTasks) { if (!t.workerId) continue; const cur = taskOf.get(t.workerId); if (cur) cur.count++; else taskOf.set(t.workerId, { id: t.id, status: t.status, title: t.title, assigneeName: t.assigneeAdminId ? adminNames.get(t.assigneeAdminId) ?? null : null, count: 1 }); }
  return rows.map(r => {
    const a = (r.lg?.axes ?? {}) as Axes;
    return {
      id: r.id, fullName: r.fullName, workerCode: r.workerCode, nationality: r.nationality, legalStatus: r.legalStatus,
      factoryId: r.factoryId, factoryName: r.factoryName, companyId: r.companyId, companyName: r.companyName,
      responsibleName: r.factoryId ? responsibleByFactory.get(r.factoryId) ?? null : null,
      task: taskOf.get(r.id) ?? null,
      legality: r.lg ? {
        stay: r.lg.stay, work: r.lg.work, contract: r.lg.contract, overall: r.lg.overall, reviewRequired: r.lg.reviewRequired,
        nextExpiryAt: r.lg.nextExpiryAt, nextExpiryDocId: r.lg.nextExpiryDocId, requiredMissing: r.lg.requiredMissing,
        derivedLegalStatus: r.lg.derivedLegalStatus, legacyMismatchKind: r.lg.legacyMismatchKind,
        legacyMappingRequiresReview: r.lg.legacyMappingRequiresReview, reasons: r.lg.reasons, computedAt: r.lg.computedAt,
      } : null,
      stayBasis: basis(a.stay), workBasis: basis(a.work), contractBasis: contractBasis(a.contract),
      pendingDocs: pendingCounts.get(r.id) ?? 0,
    };
  });
}
router.get("/legalization", LG, async (req: AuthedRequest, res) => {
  let rows = await dashboardRows();
  // офіс-менеджер міста бачить лише своїх (lib/scope.ts)
  const scope = req.admin?.scope;
  if (scope) {
    const allowed = new Set((await db.select({ id: workersTable.id }).from(workersTable).where(workerInScopeSql(scope))).map(r => r.id));
    rows = rows.filter(r => allowed.has(r.id));
  }
  const today = warsawToday();
  // #89: активний профіль ≠ працює зараз — сторінка типово показує лише тих, хто працює (services/workingNow.ts)
  const work = await loadWorkNow(rows.map(r => r.id), today);
  // #90: ліміт агенційної праці 18 з 36 місяців — чип на «Умови й документи» (найгірший клієнт людини)
  const apt = await loadAptLimits(rows.map(r => r.id), today);
  const aptOf = (id: number) => (apt.get(id) ?? []).filter(c => c.level !== "ok" || c.contractExceeds)
    .sort((a, b) => (a.blockedFrom ?? "9").localeCompare(b.blockedFrom ?? "9"))[0] ?? null;
  const withWork = rows.map(r => ({ ...r, work: work.get(r.id) ?? null, aptLimit: aptOf(r.id) }));
  const summary = { total: rows.length, legal: 0, pending: 0, expiring: 0, illegal: 0, unknown: 0, notComputed: 0, review: 0, pendingDocs: 0 };
  for (const r of rows) {
    if (!r.legality) { summary.notComputed++; continue; }
    (summary as any)[r.legality.overall] = ((summary as any)[r.legality.overall] ?? 0) + 1;
    if (r.legality.reviewRequired) summary.review++;
    summary.pendingDocs += r.pendingDocs;
  }
  ok(res, { today, summary, workingDays: WORKING_NOW_DAYS, rows: withWork });
});
router.post("/legalization/recompute-all", LG, async (_req, res) => {
  ok(res, await recomputeAllActiveLegality());
});

// Excel «Lista ważności dokumentów» — польською, імена капсом (nameCaps), колонки — рішення D15.
router.get("/legalization/excel", LG, async (_req, res) => {
  const rows = await dashboardRows();
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Lista ważności dokumentów");
  const cols = [
    { key: "name", header: "Nazwisko i imię", get: (r: any) => nameCaps(r.fullName) },
    { key: "nat", header: "Obywatelstwo", get: (r: any) => NAT_PL[r.nationality ?? ""] ?? "" },
    { key: "firm", header: "Firma", get: (r: any) => r.companyName ?? "" },
    { key: "factory", header: "Zakład", get: (r: any) => r.factoryName ?? "" },
    { key: "stay", header: "Podstawa pobytu", get: (r: any) => r.stayBasis?.label ?? "" },
    { key: "stayTo", header: "Pobyt do", get: (r: any) => r.stayBasis?.until ?? "" },
    { key: "work", header: "Podstawa pracy", get: (r: any) => r.workBasis?.label ?? "" },
    { key: "workTo", header: "Praca do", get: (r: any) => r.workBasis?.until ?? "" },
    { key: "umowa", header: "Umowa", get: (r: any) => (r.legality ? STATUS_PL[r.legality.contract] ?? r.legality.contract : "") },
    { key: "umowaTo", header: "Umowa do", get: (r: any) => r.contractBasis?.until ?? "" },
    { key: "status", header: "Status", get: (r: any) => (r.legality ? STATUS_PL[r.legality.overall] ?? r.legality.overall : "Brak danych") },
    { key: "next", header: "Najbliższy termin", get: (r: any) => r.legality?.nextExpiryAt ?? "" },
    { key: "resp", header: "Odpowiedzialny", get: (r: any) => r.responsibleName ?? "" }, // відповідальний фабрики (D7)
  ];
  ws.addRow(cols.map(c => c.header)).font = { bold: true };
  const sorted = [...rows].sort((a, b) => new Intl.Collator("pl").compare(a.fullName, b.fullName));
  for (const r of sorted) ws.addRow(cols.map(c => c.get(r)));
  ws.columns.forEach((c, i) => { c.width = i === 0 ? 32 : 18; });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(`Lista waznosci dokumentow ${warsawToday()}.xlsx`)}"`);
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
});

// ── Правила легальності: версії, не редагування на місці ──
router.get("/legal-rules", LG, async (_req, res) => {
  ok(res, await db.select().from(legalRulesTable).orderBy(legalRulesTable.code, desc(legalRulesTable.effectiveFrom)));
});
router.post("/legal-rules", LG, async (req, res) => {
  const b = req.body ?? {};
  const code = String(b.code ?? "").trim(), kind = String(b.kind ?? "").trim();
  if (!/^[a-z_]+\.[a-z_]+$/.test(code)) return fail(res, 400, "Код правила — формат група.назва (латиниця)");
  if (!["basis_by_nationality", "requirement", "obligation", "precedence", "global"].includes(kind)) return fail(res, 400, "Невідомий вид правила");
  if (!isDate(b.effectiveFrom)) return fail(res, 400, "Дата «діє з» — формат YYYY-MM-DD");
  const axis = ["stay", "work", "both"].includes(b.axis) ? b.axis : null;
  const conditions = b.conditions && typeof b.conditions === "object" ? b.conditions : null;
  if (!conditions) return fail(res, 400, "Умови правила — обов'язковий JSON-обʼєкт");
  const admin = adminOf(req);
  const created = await db.transaction(async tx => {
    // чинна попередня версія закривається датою нової
    await tx.update(legalRulesTable).set({ effectiveTo: b.effectiveFrom })
      .where(and(eq(legalRulesTable.code, code), sql`${legalRulesTable.effectiveTo} IS NULL`, sql`${legalRulesTable.effectiveFrom} < ${b.effectiveFrom}`));
    const [row] = await tx.insert(legalRulesTable).values({
      code, kind, axis, conditions, effectiveFrom: b.effectiveFrom, effectiveTo: isDate(b.effectiveTo) ? b.effectiveTo : null,
      source: b.source ? String(b.source).trim() : null, note: b.note ? String(b.note).trim() : null,
      verifiedAt: b.verified ? new Date() : null, verifiedBy: b.verified ? admin.adminId : null, createdBy: admin.adminId,
    }).returning();
    return row!;
  });
  recomputeAllActiveLegality().catch(err => logger.warn({ err: String(err) }, "recompute after rule change failed"));
  ok(res, created);
});
router.patch("/legal-rules/:id", LG, async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body ?? {};
  const patch: Record<string, unknown> = {};
  const admin = adminOf(req);
  if (b.verified !== undefined) { patch.verifiedAt = b.verified ? new Date() : null; patch.verifiedBy = b.verified ? admin.adminId : null; }
  if (b.note !== undefined) patch.note = b.note ? String(b.note).trim() : null;
  if (b.source !== undefined) patch.source = b.source ? String(b.source).trim() : null;
  if (b.isActive !== undefined) patch.isActive = !!b.isActive;
  if (b.effectiveTo !== undefined) { if (b.effectiveTo !== null && !isDate(b.effectiveTo)) return fail(res, 400, "Дата «діє до» — формат YYYY-MM-DD"); patch.effectiveTo = b.effectiveTo; }
  if (!Object.keys(patch).length) return fail(res, 400, "Нема що змінювати (умови/код правлять новою версією)");
  const [row] = await db.update(legalRulesTable).set(patch).where(eq(legalRulesTable.id, id)).returning();
  if (!row) return fail(res, 404, "Не знайдено");
  recomputeAllActiveLegality().catch(err => logger.warn({ err: String(err) }, "recompute after rule change failed"));
  ok(res, row);
});

// ── Документи: юридичні поля, верифікація, журнал ──
router.get("/worker-documents/:id/audit", LG, async (req, res) => {
  ok(res, await documentAuditRows(Number(req.params.id)));
});

const LEGAL_DATE_FIELDS = ["validFrom", "issuedAt", "submittedAt", "decisionAt", "expiresAt"] as const;
router.patch("/worker-documents/:id/legal", LG, async (req, res) => {
  const id = Number(req.params.id);
  const [before] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, id));
  if (!before) return fail(res, 404, "Документ не знайдено");
  const b = req.body ?? {};
  const patch: Record<string, unknown> = {};
  for (const f of LEGAL_DATE_FIELDS) {
    if (b[f] === undefined) continue;
    if (b[f] !== null && b[f] !== "" && !isDate(b[f])) return fail(res, 400, `${f}: формат YYYY-MM-DD`);
    patch[f] = b[f] || null;
  }
  for (const f of ["issuer", "caseNumber", "number", "note"] as const) if (b[f] !== undefined) patch[f] = b[f] ? String(b[f]).trim() || null : null;
  if (b.employerCompanyId !== undefined) {
    if (b.employerCompanyId === null || b.employerCompanyId === "") patch.employerCompanyId = null;
    else {
      const cid = Number(b.employerCompanyId);
      const [c] = await db.select({ id: companiesTable.id }).from(companiesTable).where(eq(companiesTable.id, cid));
      if (!c) return fail(res, 400, "Невідома фірма");
      patch.employerCompanyId = cid;
    }
  }
  if (b.caseStatus !== undefined) {
    if (b.caseStatus !== null && b.caseStatus !== "" && !CASE_STATUSES.has(b.caseStatus)) return fail(res, 400, "Невідомий статус справи");
    patch.caseStatus = b.caseStatus || null;
  }
  // типоспецифічні атрибути — білий список ключів (web/src/lib/documentFields.ts)
  if (b.attrs !== undefined) {
    // attrs: null = скинути легалізаційні атрибути; службова історія файлів (previousFiles, 26.10.2026) лишається
    if (b.attrs === null) patch.attrs = sql`case when ${workerDocumentsTable.attrs} ? 'previousFiles' then jsonb_build_object('previousFiles', ${workerDocumentsTable.attrs}->'previousFiles') else null end`;
    else if (typeof b.attrs !== "object" || Array.isArray(b.attrs)) return fail(res, 400, "attrs: обʼєкт");
    else {
      // laborMarketAccess — TRC z dostępem do rynku pracy; studyMode — тип навчання (stationary дає працю; part_time/school — лише ставка студента)
      // purpose — мета перебування карти (з decyzji, на карті не друкується): інформаційно + для задач офісу
      // article — стаття decyzji (services/stayArticles.ts, 20.09.2026): мета виводиться з неї, а
      // право на працю движок бере з довідника (articleGrantsWork) або з анотації карти
      // powiadomienie_ua (14.10.2026): фабрика/фактичний перший день/години/ставка/посада/KZiS — ті самі ключі,
      // що пише робот praca.gov.pl (services/pracaGov/confirm.ts); ручна форма в профілі їх редагує.
      const ALLOWED: Record<string, "boolean" | "string" | "number"> = {
        laborMarketAccess: "boolean", studyMode: "string", purpose: "string", article: "string",
        factory: "string", dateFromActual: "string", hoursPerMonth: "number", hourlyRate: "string", position: "string", kzis: "string",
        // заклад довідки студента / диплома з довідника RAD-on (#86): uuid вузу; schoolManualOk — офіс перевірив заклад,
        // якого нема в RAD-on або він не «Działająca» (закордонний вуз тощо): хто й коли — ставить сервер
        schoolUuid: "string", schoolManualOk: "boolean",
      };
      const ENUMS: Record<string, string[]> = { studyMode: ["stationary", "part_time", "school"], purpose: ["work", "study", "family", "business", "other"], article: STAY_ARTICLE_CODES };
      // злиття з наявними attrs: службові ключі робота (source, submissionId, confirmationNo, …) не затираються;
      // null у запиті = прибрати ключ
      const merged: Record<string, unknown> = { ...((before.attrs as Record<string, unknown> | null) ?? {}) };
      for (const [k, v] of Object.entries(b.attrs)) {
        if (!(k in ALLOWED)) return fail(res, 400, `attrs.${k}: невідомий атрибут`);
        if (v !== null && typeof v !== ALLOWED[k]) return fail(res, 400, `attrs.${k}: очікується ${ALLOWED[k]}`);
        if (v !== null && ENUMS[k] && !ENUMS[k].includes(String(v))) return fail(res, 400, `attrs.${k}: одне з ${ENUMS[k].join("|")}`);
        if (k === "dateFromActual" && v !== null && !isDate(v)) return fail(res, 400, "attrs.dateFromActual: формат YYYY-MM-DD");
        if (k === "kzis" && v !== null && v !== "") { // код з чинної класифікації; уже збережений (стара класифікація) можна лишити
          try { parseKzis(v, typeof merged.kzis === "string" ? merged.kzis : null); } catch (e: any) { return fail(res, 400, `attrs.kzis: ${e.message}`); }
        }
        if (k === "hoursPerMonth" && v !== null && (!Number.isInteger(v) || (v as number) <= 0)) return fail(res, 400, "attrs.hoursPerMonth: ціле число > 0");
        if (k === "schoolUuid" && v) {
          const { schoolByUuid } = await import("../services/radon");
          if (!(await schoolByUuid(String(v)))) return fail(res, 400, "attrs.schoolUuid: закладу нема в довіднику");
        }
        if (k === "schoolManualOk") { // true → печатка {by, at} (наявну не переписуємо); false/null → зняти
          if (v === true) { if (!merged.schoolManualOk) merged.schoolManualOk = { by: adminOf(req).adminId, at: warsawToday() }; }
          else delete merged.schoolManualOk;
          continue;
        }
        if (v === null || v === "") delete merged[k]; else merged[k] = typeof v === "string" ? v.trim() : v;
      }
      // інший заклад — давня ручна перевірка стосувалась попереднього; знімаємо, якщо в цьому ж запиті її не поставили знову
      if ("schoolUuid" in b.attrs && !("schoolManualOk" in b.attrs) && (merged.schoolUuid ?? null) !== (((before.attrs as Record<string, unknown> | null) ?? {}).schoolUuid ?? null)) delete merged.schoolManualOk;
      // виправили фабрику документа вручну — службовий factoryId робота більше не чинний (фабрика — з назви)
      if ("factory" in b.attrs && merged.factory !== ((before.attrs as Record<string, unknown> | null) ?? {}).factory) delete merged.factoryId;
      // мета — зі статті: коли статтю змінили без явної мети, стара мета зі злиття не має лишатись
      const art = stayArticleOf(merged.article);
      if (art && (!merged.purpose || ("article" in b.attrs && !("purpose" in b.attrs)))) merged.purpose = art.purpose;
      patch.attrs = Object.keys(merged).length ? merged : null;
    }
  }
  // назву закладу змінили — привʼязка до довідника й ручна перевірка стосувались попереднього тексту: знімаємо те,
  // чого цей запит не задав заново (інакше документ з назвою B перевірявся б за вузом A; #86, ревʼю 21.12.2026)
  if (patch.issuer !== undefined && (patch.issuer ?? null) !== (before.issuer ?? null)) {
    const sent = b.attrs && typeof b.attrs === "object" ? b.attrs as Record<string, unknown> : {};
    const drop = (["schoolUuid", "schoolManualOk"] as const).filter(k => !(k in sent));
    const cur = (patch.attrs !== undefined ? patch.attrs : before.attrs) as Record<string, unknown> | null;
    if (cur && typeof cur === "object" && !Array.isArray(cur) && drop.some(k => k in cur)) {
      const rest = Object.fromEntries(Object.entries(cur).filter(([k]) => !(drop as readonly string[]).includes(k)));
      patch.attrs = Object.keys(rest).length ? rest : null;
    }
  }
  if (b.replacesDocumentId !== undefined) {
    if (b.replacesDocumentId === null || b.replacesDocumentId === "") patch.replacesDocumentId = null;
    else {
      const rid = Number(b.replacesDocumentId);
      const [old] = await db.select({ id: workerDocumentsTable.id, workerId: workerDocumentsTable.workerId }).from(workerDocumentsTable).where(eq(workerDocumentsTable.id, rid));
      if (!old || old.workerId !== before.workerId || old.id === id) return fail(res, 400, "Поновлюваний документ має належати цьому ж працівнику");
      patch.replacesDocumentId = rid;
    }
  }
  if (!Object.keys(patch).length) return fail(res, 400, "Нема що змінювати");
  patch.updatedAt = new Date();
  const [d] = await db.update(workerDocumentsTable).set(patch).where(eq(workerDocumentsTable.id, id)).returning();
  const changes = documentAuditDiff(before, patch);
  await documentChanged({ id, workerId: before.workerId }, changes.some(c => c.field === "caseStatus") ? "case" : "updated", adminOf(req), changes);
  // Powiadomienie UA: години, вписані в ручну форму документа → профіль на фабрику документа
  // (якщо там нема ручного значення) + незалочені рядки сводної (services/notifyHours.ts, 15.10.2026)
  // виправили фабрику — години, що прийшли з ЦЬОГО документа, знімаються зі старої фабрики
  const attrsBefore = (before.attrs as Record<string, unknown> | null) ?? {};
  const attrsAfter = (d?.attrs as Record<string, unknown> | null) ?? {};
  const hoursChanged = (attrsAfter.hoursPerMonth ?? null) !== (attrsBefore.hoursPerMonth ?? null);
  const factoryChanged = (attrsAfter.factory ?? null) !== (attrsBefore.factory ?? null) || (attrsAfter.factoryId ?? null) !== (attrsBefore.factoryId ?? null);
  if (d && d.docTypeId != null && patch.attrs !== undefined && (hoursChanged || factoryChanged)) {
    const [dt] = await db.select({ code: documentTypesTable.code }).from(documentTypesTable).where(eq(documentTypesTable.id, d.docTypeId));
    if (dt?.code === "powiadomienie_ua") {
      try {
        const effectiveDate = String(attrsAfter.dateFromActual ?? d.validFrom ?? warsawToday());
        const facAfter = await notifyFactoryOfDocument(d.workerId, attrsAfter);
        if (factoryChanged) {
          const facBefore = await notifyFactoryOfDocument(d.workerId, attrsBefore);
          if (facBefore != null && facBefore !== facAfter) await revokeNotificationHours({ workerId: d.workerId, factoryId: facBefore, documentId: d.id, effectiveDate });
        }
        if (attrsAfter.hoursPerMonth != null) {
          await applyNotificationHours({ workerId: d.workerId, factoryId: facAfter, hours: Number(attrsAfter.hoursPerMonth), documentId: d.id, effectiveDate });
        }
      } catch (e) { logger.warn({ err: String(e), documentId: d.id }, "powiadomienie: hours → profile failed"); }
    }
  }
  ok(res, d);
});

router.post("/worker-documents/:id/verify", LG, async (req, res) => {
  const id = Number(req.params.id);
  const [before] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, id));
  if (!before) return fail(res, 404, "Документ не знайдено");
  const admin = adminOf(req);
  const patch = { verifiedAt: new Date(), verifiedBy: admin.adminId, reviewNote: null, status: before.status === "pending" ? "present" : before.status, updatedAt: new Date() };
  const [d] = await db.update(workerDocumentsTable).set(patch).where(eq(workerDocumentsTable.id, id)).returning();
  await documentChanged({ id, workerId: before.workerId }, "verified", admin, documentAuditDiff(before, patch));
  // паспорт: розбіжності з анкетою → веб питає «оновити анкету?» (services/passportSync.ts)
  const { passportQuestionnaireDiff } = await import("../services/passportSync");
  ok(res, { ...d, questionnaireDiff: await passportQuestionnaireDiff(id) });
});

// «Оновити анкету з паспорта» — після підтвердження нового паспорта, рішення офісу в модалці;
// у історію анкети (q.*) від імені адміна
router.post("/worker-documents/:id/apply-to-questionnaire", LG, async (req, res) => {
  const { applyPassportToQuestionnaire } = await import("../services/passportSync");
  try { ok(res, await applyPassportToQuestionnaire(Number(req.params.id), adminOf(req).adminId)); }
  catch (e: any) { fail(res, 400, e?.message ?? "Не вдалося оновити анкету"); }
});

// Відхилення аплоуду: рядок лишається (історія + повторний аплоуд з бота оновить його),
// статус → missing, причина — у review_note (бот покаже працівнику).
router.post("/worker-documents/:id/reject", LG, async (req, res) => {
  const id = Number(req.params.id);
  const note = String(req.body?.note ?? "").trim();
  if (!note) return fail(res, 400, "Вкажіть причину відхилення");
  const [before] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, id));
  if (!before) return fail(res, 404, "Документ не знайдено");
  const patch = { status: "missing", reviewNote: note, verifiedAt: null, verifiedBy: null, updatedAt: new Date() };
  const [d] = await db.update(workerDocumentsTable).set(patch).where(eq(workerDocumentsTable.id, id)).returning();
  await documentChanged({ id, workerId: before.workerId }, "rejected", adminOf(req), documentAuditDiff(before, patch));
  ok(res, d);
});

// Запит на подачу: позначає документ як запитаний (requested_at) і через documentChanged
// → notify шле працівнику лінк на веб-сторінку (скан/анкета). Самообслуговування в боті
// немає (рішення власника 06.09.2026: документи й анкета — лише за запитом офісу).
// Якщо рядка нема — створює порожній `missing` під тип.
router.post("/workers/:id/documents/request", LG, async (req, res) => {
  const workerId = Number(req.params.id);
  const docTypeId = Number(req.body?.docTypeId);
  if (!docTypeId) return fail(res, 400, "Вкажіть тип документа");
  const admin = adminOf(req);
  try {
    const r = await sendDocumentRequest({ workerId, docTypeId, kind: "office", actorAdminId: admin.adminId, actorName: admin.name });
    const [doc] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, r.docId));
    ok(res, { ...doc, sent: r.sent, link: r.link });
  } catch (e: any) { fail(res, 400, e?.message ?? "Не вдалося запросити"); }
});

export default router;
