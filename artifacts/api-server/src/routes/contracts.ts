// «Документи й підписання» (cap `workerDocs`) — генерація умов (umowa
// zlecenie) із шаблону, онлайн-підписання пальцем, анкета працівника з OCR
// паспорта, облік строків дії документів. МОДУЛЬ У РОЗРОБЦІ
// (гілка feature/worker-docs-signing). Маршрути під кількома префіксами
// (/contracts, /workers/:id/questionnaire, ...) — cap гейт per-route (WD),
// не router.use(), щоб не повторити регресію з неупакованим use-гейтом
// (CLAUDE.md: скоупити по префіксу шляху).
//
// Публічні токен-роути підписання (§5 плану) — окремий файл routes/sign.ts,
// БЕЗ authRequired (токен у шляху — єдина авторизація). Виявилось, що CSRF-
// гейту app.ts виняток не потрібен: сторінка /sign/:token — наш власний
// same-origin фронтенд і шле X-Requested-With через ту саму обгортку
// api()/post(), що й решта панелі (на відміну від /auth/login, де лишився
// застарілий «сирий» fetch без цього заголовка).
import { Router, type IRouter } from "express";
import { workerFileDownloadName, contentDisposition } from "../lib/downloadName";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import {
  db, workerQuestionnairesTable, workerDocumentsTable, documentTypesTable,
  contractsTable, contractFilesTable, signatureTokensTable, signatureEventsTable,
  workersTable, factoriesTable, companiesTable, documentTemplatesTable, positionsTable,
} from "@workspace/db";
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { authRequired, requireCap, requireAnyCap, type AuthedRequest } from "../lib/auth";
import { hasCap, isReadOnly } from "../lib/roles";
import { factoryInScope } from "../lib/scope";
import { KSIEG_STD_BRUTTO } from "../services/svodni";
import { WORKER_DOCS_DIR, UPLOADS_ROOT, makeStoredName, sniffDocMime, compressUploadImage } from "../lib/uploads";
import { processPassport, passportOcrConfigured, mrzNationalityToCatalog, trustedPassportDraft, type PassportDraft, type MrzResult } from "../services/docai";
import { canonicalCountry } from "../lib/countries";
import { generateContract, updateContractDates, finalizeContractSignature, contractLegalityChanged, resolveDocumentSet, resolveContractOfficial, officialGapsFor, extractPlaceholderKeys, CONTRACT_GAP_PLACEHOLDERS, sendContractForSignature, EVENT_KINDS, asLang } from "../services/contracts";
import { ensureDocumentType } from "../services/workerDocuments";
import { journalQuestionnaire } from "../services/questionnaireJournal";
import { addressText, changeMeta, loadWorkerData } from "../services/workerData";
import { learnTaxOffice, linkAddress } from "../services/addressRegistry";
import { ADDR_KEYS as ADDR_PARTS } from "../lib/questionnaireRules";
import { randomInviteCode } from "../lib/invite";
import { sendSignLink } from "../bot/notify";
import { logger } from "../lib/logger";

const router: IRouter = Router();
router.use(authRequired);
const WD = requireCap("workerDocs");

const ok = (res: any, data: any) => res.json(data);
const fail = (res: any, code: number, msg: string, extra?: Record<string, unknown>) => res.status(code).json({ error: msg, ...extra });

const isRealDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

// Інбокс умов (§10 плану) — фільтр ?status=pending_approval і т.п.
router.get("/contracts", WD, async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const rows = await db.select({
    id: contractsTable.id, workerId: contractsTable.workerId, factoryId: contractsTable.factoryId,
    status: contractsTable.status, dateFrom: contractsTable.dateFrom, dateTo: contractsTable.dateTo,
    generatedAt: contractsTable.generatedAt, approvedAt: contractsTable.approvedAt,
    sentAt: contractsTable.sentAt, signedAt: contractsTable.signedAt, supersedesId: contractsTable.supersedesId,
    workerName: workersTable.fullName, factoryName: factoriesTable.name,
  }).from(contractsTable)
    .leftJoin(workersTable, eq(contractsTable.workerId, workersTable.id))
    .leftJoin(factoriesTable, eq(contractsTable.factoryId, factoriesTable.id))
    .where(status ? eq(contractsTable.status, status) : undefined)
    .orderBy(desc(contractsTable.id));
  ok(res, rows);
});

// Авторезолвлений чекліст документів для працівника — factoryId=опущено/null
// → сталий пакет (ZUS/tax/PPK/BHP/wniosek*), factoryId=N → факторі-пакет
// (Umowa/Regulamin/andros_extra). Веб показує це як чекліст перед генерацією,
// адмін може зняти/додати пункти (POST .../contracts приймає templateIds).
router.get("/workers/:id/document-set", WD, async (req, res) => {
  const workerId = Number(req.params.id);
  const factoryId = req.query.factoryId ? Number(req.query.factoryId) : null;
  // фірма й посада, обрані в модалці генерації (#92, 15.12.2026): без них чекліст підбирав шаблони за фірмою
  // ПРОФІЛЮ — пакет на ES виходив з «Regulamin — KLINEX»
  const companyId = req.query.companyId ? Number(req.query.companyId) : null;
  const positionId = req.query.positionId ? Number(req.query.positionId) : null;
  try {
    const templates = await resolveDocumentSet(workerId, factoryId, Number.isInteger(companyId) && companyId! > 0 ? companyId : null, Number.isInteger(positionId) && positionId! > 0 ? positionId : null);
    ok(res, templates.map(t => ({ id: t.id, kind: t.kind, title: t.title })));
  } catch (e: any) {
    fail(res, 400, e?.message ?? "Не вдалося підібрати комплект");
  }
});

// ─── Анкета працівника (паспорт + адмін-дані для генерації umowa zlecenie) ──────
const QUESTIONNAIRE_TEXT_FIELDS = [
  "passportNumber", "passportCountry", "birthPlace", "sex", "citizenship",
  "addressRegistered", "addressPl", "postalCode", "city", "motherName", "fatherName", "bankName", "bankIban",
  "phone", "email", "taxOffice", "nfzBranch", "schoolName", "seriaINumerDowodu",
  "emergencyContact", "otherEmploymentNote", "nip", "taxOfficeAddress",
  "regWojewodztwo", "regPowiat", "regGmina", "regMiejscowosc", "regUlica", "regNumerDomu", "regKodPocztowy",
  "zamWojewodztwo", "zamPowiat", "zamGmina", "zamMiejscowosc", "zamUlica", "zamNumerDomu", "zamKodPocztowy",
  "regLokal", "zamLokal",
] as const;
const QUESTIONNAIRE_DATE_FIELDS = ["passportIssuedAt", "passportExpiresAt"] as const;
const QUESTIONNAIRE_BOOL_FIELDS = [
  "isStudent", "hasOtherEmployment", "isRegisteredUnemployed", "waivesTaxAdvance", "pit0",
  "ankietaInnyPracodawca", "ankietaEmeryt", "ankietaRencista", "ankietaNiepelnosprawnosc", "ankietaSkladkaChorobowa",
] as const;

router.get("/workers/:id/questionnaire", WD, async (req, res) => {
  const workerId = Number(req.params.id);
  const [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId));
  ok(res, q ?? null);
});

// Вкладка «Dane» (#86): поточні значення анкети й профілю, джерело кожного та історія по періодах
router.get("/workers/:id/data", WD, async (req, res) => {
  const data = await loadWorkerData(Number(req.params.id));
  if (!data) return fail(res, 404, "Не знайдено");
  ok(res, data);
});

// Upsert — анкета редагується поетапно (офіс/працівник), одна на людину.
// status приймається лише draft|submitted тут; verified — виключно через /verify,
// щоб випадкова правка поля не могла тихо підтвердити ще не перевірені дані.
router.put("/workers/:id/questionnaire", WD, async (req, res) => {
  const workerId = Number(req.params.id);
  const body = req.body ?? {};
  if (body.status !== undefined && !["draft", "submitted"].includes(body.status)) {
    return fail(res, 400, "status може бути лише draft або submitted (verified — через /verify)");
  }
  const meta = changeMeta(body);
  if (typeof meta === "string") return fail(res, 400, meta);
  const patch: Record<string, unknown> = { updatedAt: new Date() };
  // null з форми — порожнє поле, а не текст «null» (модалка шле весь рядок анкети з null; до 21.12.2026 String(null)
  // записував у порожні поля буквальний «null», і той ішов у документи)
  for (const k of QUESTIONNAIRE_TEXT_FIELDS) if (body[k] !== undefined) patch[k] = body[k] == null ? null : String(body[k]).trim() || null;
  for (const k of QUESTIONNAIRE_DATE_FIELDS) if (body[k] !== undefined) patch[k] = body[k] || null;
  for (const k of QUESTIONNAIRE_BOOL_FIELDS) if (body[k] !== undefined) patch[k] = !!body[k];
  if (body.payoutMethod !== undefined) {
    if (!["konto", "reka"].includes(body.payoutMethod)) return fail(res, 400, "payoutMethod може бути лише konto або reka");
    patch.payoutMethod = body.payoutMethod;
  }
  if (body.status !== undefined) patch.status = body.status;
  if (body.status === "submitted") patch.submittedAt = new Date();

  const [existing] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId));
  // навчальний заклад з довідника RAD-on (#86)
  const sp = await (await import("../services/radon")).questionnaireSchoolPatch(body, existing, patch.schoolName as string | null | undefined);
  if ("error" in sp) return fail(res, 400, "Навчального закладу нема в довіднику RAD-on");
  Object.assign(patch, sp);
  // новий номер рахунку без вписаної назви банку — назва з переліку NBP (#86)
  if (typeof patch.bankIban === "string" && patch.bankIban !== (existing?.bankIban ?? null) && !patch.bankName) {
    const bn = (await import("../lib/bankCodes")).bankNameFromIban(patch.bankIban);
    if (bn) patch.bankName = bn;
  }
  // адреса з довідника PRG (#86): вибрана місцевість/вулиця → назви з довідника, індекс — один з індексів вулиці;
  // «вручну» — як вписано; правка полів адреси без вибору з довідника знімає стару привʼязку («до розбору»)
  for (const a of ["reg", "zam"] as const) {
    const sent = body[`${a}Simc`] !== undefined || body[`${a}Manual`] !== undefined;
    // номер будинку й індекс привʼязки не визначають — їх правка без вибору з довідника привʼязку не знімає
    const touched = (["Wojewodztwo", "Powiat", "Gmina", "Miejscowosc", "Ulica"] as const).some(k => patch[`${a}${k}`] !== undefined && patch[`${a}${k}`] !== ((existing as Record<string, unknown> | undefined)?.[`${a}${k}`] ?? null));
    if (!sent && !touched) continue;
    if (!sent) { Object.assign(patch, { [`${a}Simc`]: null, [`${a}Ulic`]: null }); continue; }
    const cur = { ...existing, ...patch } as Record<string, unknown>;
    const names = Object.fromEntries(ADDR_PARTS.map(k => [k, String(cur[`${a}${k}`] ?? "").trim()])) as Parameters<typeof linkAddress>[2];
    const r = await linkAddress(a, body, names);
    if (Object.keys(r.errors).length) return fail(res, 400, "Адреса не збігається з довідником адрес (місцевість, вулиця або поштовий індекс) — виберіть зі списку або «ввести вручну»", { fields: r.errors });
    for (const k of ADDR_PARTS) if (r.names[k] !== names[k] || patch[`${a}${k}`] !== undefined) patch[`${a}${k}`] = r.names[k] || null;
    Object.assign(patch, { [`${a}Simc`]: r.link.simc, [`${a}Ulic`]: r.link.ulic, [`${a}Manual`]: r.link.manual });
  }
  // адреса з вкладки «Dane» (#86) правиться лише по полях; текстові рядки для «Pełny adres …» збираємо з них,
  // як і у веб-анкеті працівника, — щоб одну адресу не вводити двічі
  const derive: string[] = Array.isArray(body._address) ? body._address : [];
  for (const a of ["zam", "reg"] as const) if (derive.includes(a)) Object.assign(patch, addressText(a, existing, { ...existing, ...patch }));
  const [q] = existing
    ? await db.update(workerQuestionnairesTable).set(patch).where(eq(workerQuestionnairesTable.workerId, workerId)).returning()
    : await db.insert(workerQuestionnairesTable).values({ workerId, ...patch }).returning();
  const adminId = (req as AuthedRequest).admin?.adminId ?? null;
  await journalQuestionnaire(workerId, existing, patch, adminId, meta); // історія: хто / з чого на що
  // анкета → профіль: рахунок з анкети стає рахунком профілю (services/questionnaireSync.ts)
  if (patch.bankIban !== undefined) await (await import("../services/questionnaireSync")).syncQuestionnaireToProfile(workerId);
  // поля, які людина реально змінила цим збереженням — їх значення виграє над профілем
  const changed = new Set(["citizenship", "sex"].filter(k => existing ? (existing as any)[k] !== (patch as any)[k] && patch[k] !== undefined : patch[k] != null));

  // Ім'я/по-батькові/прізвище — поля workersTable, не анкети (той самий поділ,
  // що routes/passportScan.ts) — офіс редагує напряму, fullName НЕ чіпаємо
  // (канонічне поле для сортування/матчингу/бота лишається як є).
  // Порожні ім'я/прізвище НЕ обнуляють профіль (обов'язкові для umowy; так модалка з
  // порожніми полями тихо стирала їх до 14.10.2026) — друге ім'я очистити можна.
  const namePatch: Record<string, unknown> = {};
  if (body.firstName !== undefined && String(body.firstName).trim()) namePatch.firstName = String(body.firstName).trim();
  if (body.middleName !== undefined) namePatch.middleName = String(body.middleName).trim() || null;
  if (body.lastName !== undefined && String(body.lastName).trim()) namePatch.lastName = String(body.lastName).trim();
  if (Object.keys(namePatch).length) {
    const [nameBefore] = await db.select({ firstName: workersTable.firstName, middleName: workersTable.middleName, lastName: workersTable.lastName })
      .from(workersTable).where(eq(workersTable.id, workerId));
    await db.update(workersTable).set(namePatch).where(eq(workersTable.id, workerId));
    await journalQuestionnaire(workerId, nameBefore, namePatch, adminId, meta);
  }
  // анкета → профіль (громадянство/стать) + перерахунок світлофорів легальності
  await syncProfileFromQuestionnaire(workerId, {
    citizenship: q?.citizenship ?? null, sex: q?.sex ?? null,
    passportNumber: q?.passportNumber ?? null, passportExpiresAt: q?.passportExpiresAt ?? null,
  }, changed);

  ok(res, q);
});

// Анкета — джерело фактів про особу; поля-двійники профілю (nationality ← citizenship
// MRZ, gender ← sex, birthDate ← MRZ при скані) підтягуються самі (рішення власника
// 03.09.2026: «поля анкети мають бути зв'язані з полями профілю»). Правило, щоб не
// затирати ручні правки профілю OCR-помилкою: пишемо, якщо поле профілю порожнє АБО
// саме це поле щойно змінили в анкеті (changed). is_student анкети НЕ синкається —
// це payroll-поле профілю (інваріант listy płac). Після синку — перерахунок worker_legality.
async function syncProfileFromQuestionnaire(
  workerId: number, src: { citizenship: string | null; sex: string | null; birthDate?: string | null; passportNumber?: string | null; passportExpiresAt?: string | null },
  changed: Set<string> = new Set(),
): Promise<void> {
  try {
    const [w] = await db.select({ nationality: workersTable.nationality, nationalityCountry: workersTable.nationalityCountry, gender: workersTable.gender, birthDate: workersTable.birthDate }).from(workersTable).where(eq(workersTable.id, workerId));
    if (!w) return;
    const patch: Record<string, unknown> = {};
    const nat = mrzNationalityToCatalog(src.citizenship);
    if (nat && (!w.nationality || changed.has("citizenship")) && nat !== w.nationality) patch.nationality = nat;
    // країна громадянства в профілі (#85) — за тим самим правилом і лише коли вона з регіону, що стоїть у профілі
    const country = canonicalCountry(src.citizenship);
    if (country && nat === (patch.nationality ?? w.nationality) && (!w.nationalityCountry || changed.has("citizenship")) && country !== w.nationalityCountry) patch.nationalityCountry = country;
    else if (patch.nationality && w.nationalityCountry && country !== w.nationalityCountry) patch.nationalityCountry = null; // регіон змінився, а країни з анкети не розпізнано
    // інший регіон — ручне підтвердження старого громадянства втрачає сенс, як і при зміні в профілі (движок звірить документи заново)
    if (patch.nationality) { patch.nationalityVerifiedAt = null; patch.nationalityVerifiedBy = null; }
    const gender = src.sex === "M" ? "male" : src.sex === "F" ? "female" : null;
    if (gender && (!w.gender || changed.has("sex")) && gender !== w.gender) patch.gender = gender;
    if (src.birthDate && /^\d{4}-\d{2}-\d{2}$/.test(src.birthDate) && !w.birthDate) patch.birthDate = src.birthDate;
    if (Object.keys(patch).length) await db.update(workersTable).set(patch).where(eq(workersTable.id, workerId));
    // паспорт як документ: номер і строк з анкети → рядок «Paszport» (present), щоб список документів
    // і движок бачили строк без ручного дублювання
    if (src.passportNumber !== undefined || src.passportExpiresAt !== undefined) {
      const [pdoc] = await db.select({ id: workerDocumentsTable.id, number: workerDocumentsTable.number, expiresAt: workerDocumentsTable.expiresAt })
        .from(workerDocumentsTable).innerJoin(documentTypesTable, eq(workerDocumentsTable.docTypeId, documentTypesTable.id))
        .where(and(eq(workerDocumentsTable.workerId, workerId), eq(documentTypesTable.code, "passport"), ne(workerDocumentsTable.status, "missing")))
        .orderBy(desc(workerDocumentsTable.id)).limit(1);
      if (pdoc) {
        const dp: Record<string, unknown> = {};
        if (src.passportNumber && src.passportNumber !== pdoc.number) dp.number = src.passportNumber;
        if (src.passportExpiresAt && /^\d{4}-\d{2}-\d{2}$/.test(src.passportExpiresAt) && src.passportExpiresAt !== pdoc.expiresAt) dp.expiresAt = src.passportExpiresAt;
        if (Object.keys(dp).length) await db.update(workerDocumentsTable).set({ ...dp, updatedAt: new Date() }).where(eq(workerDocumentsTable.id, pdoc.id));
      }
    }
    const { workerLegalityChanged } = await import("../services/documentEvents");
    await workerLegalityChanged(workerId);
  } catch (e) { logger.warn({ err: String(e), workerId }, "profile sync from questionnaire failed"); }
}

router.post("/workers/:id/questionnaire/verify", WD, async (req: AuthedRequest, res) => {
  const workerId = Number(req.params.id);
  const [existing] = await db.select({ id: workerQuestionnairesTable.id, status: workerQuestionnairesTable.status }).from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId));
  if (!existing) return fail(res, 404, "Анкета ще не заповнена");
  const [q] = await db.update(workerQuestionnairesTable).set({
    status: "verified", verifiedBy: req.admin?.adminId ?? null, verifiedAt: new Date(), updatedAt: new Date(),
  }).where(eq(workerQuestionnairesTable.workerId, workerId)).returning();
  await journalQuestionnaire(workerId, existing, { status: "verified" }, req.admin?.adminId ?? null);
  // офіс підтвердив urząd для адреси проживання в місті з кількома urzędami → підказка наступним з цієї вулиці (#86)
  if (q?.zamSimc && !q.zamManual) await learnTaxOffice(q.zamSimc, q.zamUlic, q.taxOffice).catch(err => logger.warn({ err }, "learnTaxOffice"));
  await syncProfileFromQuestionnaire(workerId, {
    citizenship: q?.citizenship ?? null, sex: q?.sex ?? null,
    passportNumber: q?.passportNumber ?? null, passportExpiresAt: q?.passportExpiresAt ?? null,
  });
  ok(res, q);
});

// ─── Скан паспорта (OCR → чернетка анкети) ──────────────────────────────────────
// Спільна логіка для веб-кнопки «Сканувати паспорт» (нижче) і бот-хендлера
// bot/handlers/passportScan.ts — за зразком createScannedInvoice у
// routes/costInvoices.ts (одна функція, два виклики).
const SCAN_MIME_WHITELIST = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic"]);
const uploadScan = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

const PASSPORT_DRAFT_FIELDS = ["passportNumber", "passportCountry", "passportIssuedAt", "passportExpiresAt", "citizenship", "sex"] as const;

export async function applyPassportScan(workerId: number, rawBuffer: Buffer, rawName: string, adminId: number | null = null): Promise<{
  documentId: number; questionnaire: typeof workerQuestionnairesTable.$inferSelect; draft: PassportDraft; mrz: MrzResult | null;
  nameDraft: { firstName: string | null; middleName: string | null; lastName: string | null };
  // номер у скані (валідна чек-сума MRZ) ≠ номер у ПІДТВЕРДЖЕНІЙ анкеті — анкету не чіпаємо, офіс вирішує
  passportConflict: { questionnaire: string; scan: string } | null;
}> {
  const rawMime = sniffDocMime(rawBuffer);
  if (!rawMime || !SCAN_MIME_WHITELIST.has(rawMime)) throw new Error("Тип файлу не підтверджено вмістом");
  // на диск — стиснута копія; OCR нижче отримує оригінал (normalizeForOcr робить своє)
  const { buffer: storedBuffer, mime: realMime, fileName: originalName } = await compressUploadImage(rawBuffer, rawMime, rawName);
  const buffer = rawBuffer;

  const docType = await ensureDocumentType("passport");

  const storedName = makeStoredName(originalName);
  await fs.promises.writeFile(path.join(WORKER_DOCS_DIR, storedName), storedBuffer);
  const [doc] = await db.insert(workerDocumentsTable).values({
    workerId, docTypeId: docType.id, title: docType.name, status: "present", source: "ocr",
    filePath: path.join("worker-documents", storedName), fileName: originalName, fileMime: realMime,
  }).returning();

  const { draft: rawDraft, mrz } = await processPassport(buffer, rawMime);
  // пишемо лише поля з валідною чек-сумою MRZ (як скан працівника, routes/passportScan.ts):
  // сирий OCR дав «2050-71-42» у строк → UPDATE документа падав і номер не зберігався
  // (Koshmak Kira, 21.10.2026); сирий результат — у ocrRaw для довідки
  const draft = trustedPassportDraft(rawDraft, mrz);
  logger.info({ workerId, documentId: doc!.id, mrzValid: mrz?.documentNumberValid ?? null }, "passport scan applied");

  // OCR ніколи не перезаписує вже ПІДТВЕРДЖЕНУ анкету — лише прикладає сирий
  // результат для довідки; людина сама вирішує, чи оновлювати підтверджені поля.
  const [existing] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId));
  const ocrPatch: Record<string, unknown> = { ocrRaw: { draft: rawDraft, mrz }, ocrDocId: doc!.id, updatedAt: new Date() };
  if (!existing || existing.status !== "verified") {
    for (const k of PASSPORT_DRAFT_FIELDS) if (draft[k]) ocrPatch[k] = draft[k];
  }
  const [questionnaire] = existing
    ? await db.update(workerQuestionnairesTable).set(ocrPatch).where(eq(workerQuestionnairesTable.workerId, workerId)).returning()
    : await db.insert(workerQuestionnairesTable).values({ workerId, ...ocrPatch }).returning();
  // історія: лише заміна вже вписаних значень (перша OCR-чернетка — не «зміна»)
  await journalQuestionnaire(workerId, existing, ocrPatch, adminId, { onlyOverwrites: true, source: "passport" });
  const normNo = (v: string | null | undefined) => String(v ?? "").replace(/[\s-]/g, "").toUpperCase();
  const passportConflict = existing?.status === "verified" && draft.passportNumber && existing.passportNumber
    && normNo(draft.passportNumber) !== normNo(existing.passportNumber)
    ? { questionnaire: existing.passportNumber, scan: draft.passportNumber } : null;

  // номер і строк паспорта з MRZ → на документ (список документів і движок легальності читають number/expires_at)
  const docPatch: Record<string, unknown> = {};
  if (draft.passportExpiresAt) docPatch.expiresAt = draft.passportExpiresAt;
  if (draft.passportNumber) docPatch.number = draft.passportNumber;
  if (Object.keys(docPatch).length) await db.update(workerDocumentsTable).set(docPatch).where(eq(workerDocumentsTable.id, doc!.id));
  // MRZ → профіль (громадянство/стать/дата народження — лише порожні поля; OCR ще не підтверджений) + перерахунок
  await syncProfileFromQuestionnaire(workerId, {
    citizenship: draft.citizenship ?? questionnaire?.citizenship ?? null, sex: draft.sex ?? questionnaire?.sex ?? null, birthDate: draft.birthDate,
  });

  // Ім'я/по-батькові/прізвище — поля workersTable, не анкети (той самий поділ,
  // що routes/passportScan.ts) — офіс підтверджує/править у QuestionnaireModal,
  // сюди лише пропонуємо чернетку, нічого не пишемо в workersTable сам.
  const nameDraft = { firstName: draft.firstName, middleName: draft.middleName, lastName: draft.lastName };

  return { documentId: doc!.id, questionnaire: questionnaire!, draft, mrz, nameDraft, passportConflict };
}

router.post("/workers/:id/passport-scan", WD, uploadScan.single("file"), async (req, res) => {
  const workerId = Number(req.params.id);
  if (!req.file) return fail(res, 400, "Файл не отримано (недопустимий тип або завеликий)");
  const realMime = sniffDocMime(req.file.buffer);
  if (!realMime || !SCAN_MIME_WHITELIST.has(realMime)) return fail(res, 400, "Тип файлу не підтверджено вмістом");
  if (!passportOcrConfigured()) return fail(res, 501, "OCR паспорта не налаштований на цьому сервері (GOOGLE_DOCAI_KEY_FILE)");
  try {
    const result = await applyPassportScan(workerId, req.file.buffer, Buffer.from(req.file.originalname, "latin1").toString("utf8"), (req as AuthedRequest).admin?.adminId ?? null);
    ok(res, result);
  } catch (e: any) {
    fail(res, 400, e?.message ?? "Не вдалося розпізнати паспорт");
  }
});

// ─── Генерація умов (§4/§12 Етап 3) ─────────────────────────────────────────────
// dateFrom/dateTo необов'язкові тут — умову можна підготувати заздалегідь
// (шаблон, паспорт, анкета вже готові), поки чекаємо запрошення/карту побиту/
// статус студента; дати дописуються пізніше через PATCH .../dates.
// factoryId відсутній/null → сталий пакет; templateIds — ручний override
// чекліста (§2.2 плану), інакше автовибір через resolveDocumentSet.
router.post("/workers/:id/contracts", WD, async (req, res) => {
  const workerId = Number(req.params.id);
  const { factoryId, templateIds, dateFrom, dateTo, supersedesId, contractRateBrutto, companyId, lang, concludedAt, positionId, keepProfilePosition } = req.body ?? {};
  if (dateFrom && dateTo && String(dateTo) < String(dateFrom)) return fail(res, 400, "Дата кінця раніше за дату початку");
  // мова документів — вибір офісу; порожньо = мова бота працівника. Невідоме значення не ігноруємо мовчки
  if (lang != null && lang !== "" && asLang(lang) !== lang) return fail(res, 400, "Невідома мова документів");
  // Дата укладення (#80, 10.12.2026): не пізніша за початок праці; без неї — сьогодні, а якщо праця вже почалась — дата початку
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  if (concludedAt != null && concludedAt !== "" && !ISO.test(String(concludedAt))) return fail(res, 400, "Невірна дата укладення");
  if (concludedAt && String(concludedAt) > today) return fail(res, 400, "Дата укладення не може бути в майбутньому");
  if (concludedAt && dateFrom && String(concludedAt) > String(dateFrom)) return fail(res, 400, "Дата укладення пізніша за дату початку праці");
  const concluded = concludedAt ? String(concludedAt) : (dateFrom && String(dateFrom) < today ? String(dateFrom) : null);
  // Посада на фабриці умови (#80): фабрика не основна і своєї посади на ній немає → офіс обирає явно
  const facId = factoryId ? Number(factoryId) : null;
  const posId = positionId != null && positionId !== "" ? Number(positionId) : null;
  if (posId != null && (!Number.isInteger(posId) || posId <= 0)) return fail(res, 400, "Невідома посада");
  if (facId != null) {
    const { contractPositionChoice, changeFactoryPosition } = await import("../services/workerPositions");
    const choice = await contractPositionChoice(workerId, facId);
    // та сама посада, що вже діє на ЦІЙ фабриці, — не зміна; а явний вибір, коли своєї посади тут немає (#80),
    // зберігаємо завжди — навіть якщо він збігся з посадою з іншої фабрики
    const changesPosition = posId != null && (posId !== choice.positionId || choice.needsChoice);
    if (changesPosition) {
      const admin = (req as AuthedRequest).admin!;
      // посаду в умові обирає той, хто генерує умову (workerDocs — гейт маршруту; офіс-менеджер без права на профіль,
      // рішення власника 16.12.2026): зберігається людині на фабриці умови, а фабрика скоуп-адміна — лише своя
      if (!["editData", "workerProfile", "workerDocs"].some(c => hasCap(admin.role, admin.caps, c as any))) return fail(res, 403, "Посаду людини міняє роль із правом редагувати профіль або документи");
      if (!(await db.select({ id: positionsTable.id }).from(positionsTable).where(eq(positionsTable.id, posId))).length) return fail(res, 404, "Посаду не знайдено");
    } else if (posId == null && choice.needsChoice && !keepProfilePosition) {
      return res.status(400).json({ error: "Оберіть посаду людини на фабриці умови — зараз підставилась би посада з іншої фабрики", code: "positionRequired" });
    }
    // Офіційні дані умови (#88, 15.12.2026): без назви клієнта / місця праці / розписаних обовʼязків умова вийшла б
    // із внутрішніми назвами зі сводної — зупиняємо ДО зміни посади й генерації. Звіряємо лише плейсхолдери,
    // які є в шаблонах цього пакета (Regulamin без «Nazwa Klienta» прогалиною не блокується).
    {
      const ids = Array.isArray(templateIds) ? templateIds.map(Number).filter(n => Number.isInteger(n) && n > 0) : [];
      const tpls = ids.length
        ? await db.select({ body: documentTemplatesTable.body }).from(documentTemplatesTable).where(inArray(documentTemplatesTable.id, ids))
        : await resolveDocumentSet(workerId, facId, companyId ? Number(companyId) : null, posId);
      const official = await resolveContractOfficial(facId, posId ?? choice.positionId);
      const gaps = officialGapsFor(official, tpls.flatMap(tp => Object.values((tp.body ?? {}) as Record<string, string>)));
      if (gaps.length) {
        const [fac] = await db.select({ name: factoriesTable.name }).from(factoriesTable).where(eq(factoriesTable.id, facId));
        const LABEL: Record<string, string> = { clientName: "офіційна назва клієнта", workplace: "місце виконання роботи", duties: "обовʼязки (Czynności) для посади" };
        return res.status(400).json({
          error: `Не заповнено дані для умови на фабриці «${fac?.name ?? facId}»: ${gaps.map(g => LABEL[g]).join(", ")}. Заповніть у Налаштування → Дані для умов — внутрішні назви зі сводної в умову не йдуть.`,
          code: "officialDataMissing", gaps, factoryId: facId,
        });
      }
    }
    if (changesPosition) await changeFactoryPosition(workerId, facId, posId!, (req as AuthedRequest).admin!.adminId ?? null);
  }
  try {
    const contract = await generateContract({
      concludedAt: concluded,
      lang: lang ? asLang(lang) : null,
      workerId, factoryId: factoryId ? Number(factoryId) : null, companyId: companyId ? Number(companyId) : null,
      templateIds: Array.isArray(templateIds) ? templateIds.map(Number) : undefined,
      dateFrom: dateFrom ? String(dateFrom) : null, dateTo: dateTo ? String(dateTo) : null,
      supersedesId: supersedesId ? Number(supersedesId) : null,
      contractRateBrutto: contractRateBrutto !== undefined && contractRateBrutto !== null && contractRateBrutto !== ""
        ? Number(contractRateBrutto) : null,
    });
    ok(res, contract);
  } catch (e: any) {
    fail(res, 400, e?.message ?? "Не вдалося згенерувати пакет документів");
  }
});

// Імпорт ВЖЕ підписаної умови (скан PDF) — бекфіл старих умов, підписаних поза
// системою (запит офісу 10.09.2026). Одразу status=signed, файл — як signedPath
// пакета (той самий GET /contracts/:id/files/:fileId), data.imported=true — для осі
// «умова» движка (legalityRecompute: hasUmowa без шаблону виду umowa).
const uploadContract = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
router.post("/workers/:id/contracts/import", WD, uploadContract.single("file"), async (req: AuthedRequest, res) => {
  const workerId = Number(req.params.id);
  const b = req.body ?? {};
  const factoryId = b.factoryId ? Number(b.factoryId) : null;
  const companyId = b.companyId ? Number(b.companyId) : null;
  // дата: порожньо → null; непорожнє мусить бути реальною календарною датою YYYY-MM-DD (не 2026-02-31)
  const isoDate = (v: unknown): string | null | false => {
    if (v == null || v === "") return null;
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = new Date(`${v}T00:00:00Z`); // 2026-13-01 проходить regex, але Date невалідний — toISOString кинув би RangeError (500)
    return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : false;
  };
  const dateFrom = isoDate(b.dateFrom), dateTo = isoDate(b.dateTo), signedAtIn = isoDate(b.signedAt);
  if (dateFrom === false || dateTo === false || signedAtIn === false) return fail(res, 400, "Дата: очікується YYYY-MM-DD");
  const signedOn = signedAtIn ?? dateFrom;
  if (!req.file) return fail(res, 400, "Файл не отримано (лише PDF до 15 МБ)");
  if (sniffDocMime(req.file.buffer) !== "application/pdf") return fail(res, 400, "Очікується PDF (тип файлу перевіряється за вмістом)");
  // білі сторінки (без тексту й зображень) — типово «вивантажений» PDF без змісту умови: з HRappka приходила
  // лише «Karta podpisów» після 3 порожніх сторінок (зголошення #10, 02.11.2026). Завантажити все одно — allowBlank=1.
  if (!(b.allowBlank === "1" || b.allowBlank === "true")) {
    const { blankPdfPages } = await import("../services/pdfBlank");
    const bp = await blankPdfPages(req.file.buffer);
    if (bp.blank.length) return res.status(409).json({ error: `Сторінки ${bp.blank.join(", ")} з ${bp.pages} порожні — без тексту й зображень. Схоже, вивантажився файл без змісту умови (напр. з HRappka лише «Karta podpisów»). Завантажте повний PDF.`, code: "blankPages", blank: bp.blank, pages: bp.pages });
  }
  if (!factoryId || !Number.isInteger(factoryId)) return fail(res, 400, "Вкажіть фабрику умови");
  // multipart: scopeGate тіла ще не бачив — фабрика умови мусить бути в скоупі адміна
  if (!factoryInScope(req.admin?.scope, factoryId)) return fail(res, 403, "Немає доступу до даних цього міста/фабрики");
  if (!companyId || !Number.isInteger(companyId)) return fail(res, 400, "Вкажіть нашу фірму в умові");
  if (!dateFrom) return fail(res, 400, "Вкажіть дату початку умови (YYYY-MM-DD)");
  if (dateTo && dateTo < dateFrom) return fail(res, 400, "Дата кінця раніше за дату початку");
  const [worker] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, workerId));
  if (!worker) return fail(res, 404, "Працівника не знайдено");
  const [factory] = await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!factory) return fail(res, 404, "Фабрику не знайдено");
  const [company] = await db.select({ id: companiesTable.id, name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, companyId));
  if (!company) return fail(res, 404, "Фірму не знайдено");

  const rawName = Buffer.from(req.file.originalname ?? "umowa.pdf", "latin1").toString("utf8");
  const storedName = makeStoredName(rawName.toLowerCase().endsWith(".pdf") ? rawName : `${rawName}.pdf`);
  const relPath = path.join("contracts", storedName);
  const sha256 = crypto.createHash("sha256").update(req.file.buffer).digest("hex");
  const signedAt = new Date(`${signedOn}T12:00:00Z`);
  const adminId = req.admin?.adminId ?? null;
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 500) : "";

  // Та сама умова вже є (підписана, ця фабрика й фірма, період перетинається) — типово імпорт
  // HRappka без PDF. Скан ПРИКРІПЛЮЄМО до неї, другого рядка умови не створюємо: дубль умови
  // при звільненні дає подвійні zaświadczenie/wypowiedzenie і ZWUA (інцидент Nina Hryhorian
  // 29.10.2026). Якщо в наявної файл уже є — 409; окрему умову поруч можна створити лише force=1.
  const force = b.force === "1" || b.force === "true";
  const { loadWorkerContracts } = await import("../services/legalityRecompute");
  const same = (await loadWorkerContracts(workerId)).filter(c =>
    c.hasUmowa && c.status === "signed" && c.factoryId === factoryId && (c.companyId == null || c.companyId === companyId)
    && (!c.dateTo || c.dateTo >= dateFrom) && (!dateTo || !c.dateFrom || c.dateFrom <= dateTo),
  ).sort((a, b2) => (a.dateFrom ?? "").localeCompare(b2.dateFrom ?? "") || a.id - b2.id);
  if (same.length && !force) {
    const target = same[0]!;
    const [withFile] = await db.select({ id: contractFilesTable.id }).from(contractFilesTable)
      .where(and(eq(contractFilesTable.contractId, target.id), sql`${contractFilesTable.signedPath} is not null`)).limit(1);
    if (withFile) {
      return res.status(409).json({ error: `Підписана умова на цю фабрику за цей період уже є (#${target.id}, ${target.dateFrom ?? "…"} – ${target.dateTo ?? "безстрокова"}) і файл у неї є. Перевірте дати або створіть окрему умову свідомо.`, code: "duplicate", contractId: target.id });
    }
    await fs.promises.mkdir(path.join(UPLOADS_ROOT, "contracts"), { recursive: true });
    await fs.promises.writeFile(path.join(UPLOADS_ROOT, relPath), req.file.buffer);
    let attached: typeof contractsTable.$inferSelect;
    try {
      attached = await db.transaction(async tx => {
        await tx.insert(contractFilesTable).values({ contractId: target.id, sortOrder: 0, title: "Umowa (skan podpisany)", signedPath: relPath, signedSha256: sha256 });
        const [c] = await tx.update(contractsTable).set({
          signedAt: sql`coalesce(${contractsTable.signedAt}, ${signedAt})`, companySignedAt: sql`coalesce(${contractsTable.companySignedAt}, ${signedAt})`,
          data: sql`${contractsTable.data} || ${JSON.stringify({ scanAttached: true, scanAttachedBy: adminId, scanAttachedAt: new Date().toISOString(), originalName: rawName, ...(note ? { scanNote: note } : {}) })}::jsonb`,
          updatedAt: new Date(),
        }).where(eq(contractsTable.id, target.id)).returning();
        return c!;
      });
    } catch (e) {
      await fs.promises.unlink(path.join(UPLOADS_ROOT, relPath)).catch(() => {});
      throw e;
    }
    const { workerLegalityChanged } = await import("../services/documentEvents");
    await workerLegalityChanged(workerId);
    logger.info({ contractId: target.id, workerId, factoryId, companyId, dateFrom, dateTo, adminId }, "signed contract scan attached to existing contract");
    return ok(res, { ...attached, factoryName: factory.name, companyName: company.name, attachedTo: target.id });
  }

  await fs.promises.mkdir(path.join(UPLOADS_ROOT, "contracts"), { recursive: true });
  await fs.promises.writeFile(path.join(UPLOADS_ROOT, relPath), req.file.buffer);
  // умова + файл — однією транзакцією; впало → файл з диска прибираємо (не лишати
  // signed-умову без PDF або PDF-сироту)
  let contract: typeof contractsTable.$inferSelect;
  try {
    contract = await db.transaction(async tx => {
      const [c] = await tx.insert(contractsTable).values({
        workerId, factoryId, companyId, status: "signed", dateFrom, dateTo,
        signedAt, companySignedAt: signedAt, companySignedBy: adminId,
        data: { imported: true, importedBy: adminId, importedAt: new Date().toISOString(), originalName: rawName, ...(note ? { note } : {}) },
      }).returning();
      await tx.insert(contractFilesTable).values({
        contractId: c!.id, sortOrder: 0, title: "Umowa (skan podpisany)", signedPath: relPath, signedSha256: sha256,
      });
      return c!;
    });
  } catch (e) {
    await fs.promises.unlink(path.join(UPLOADS_ROOT, relPath)).catch(() => {});
    throw e;
  }
  const { workerLegalityChanged } = await import("../services/documentEvents");
  await workerLegalityChanged(workerId);
  // імпортований скан = працівник уже підписав → задача «зголосити» (services/hireRegistration.ts); best-effort
  import("../services/hireRegistration").then(m => m.startHireRegistrationFlow([contract.id], adminId))
    .catch(err => logger.warn({ err: String(err), contractId: contract.id }, "hire registration flow failed"));
  logger.info({ contractId: contract.id, workerId, factoryId, companyId, dateFrom, dateTo, adminId }, "signed contract imported");
  ok(res, { ...contract, factoryName: factory.name, companyName: company.name });
});

// Імпорт сканів ВЖЕ підписаного сталого пакета (ZUS/PIT/PPK/BHP/wniosek) — запит
// власника 02.10.2026: весь пакет одним файлом АБО кожен документ окремо (кілька
// файлів за раз чи поодинці, у кілька заходів). Файли лягають у чинний підписаний
// сталий пакет працівника (contracts.factory_id IS NULL, status=signed); якщо його
// нема — створюється новий одразу signed з data.importedPackage=true. Це НЕ
// data.imported (та позначка = «умова без шаблону» для осі «умова» движка, див.
// legalityRecompute.loadWorkerContracts) — сталий пакет умовою не є. З тієї ж
// причини файл не можна тегнути шаблоном виду umowa/sprzatanie_umowa (join по
// template_id зробив би пакет «умовою») чи подієвим шаблоном. У ІМПОРТОВАНОМУ пакеті
// повторний скан того самого шаблону замінює попередній файл (переслали кращий
// скан); у підписаний у системі пакет файли лише додаються.
const uploadPackage = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 20 } });
const PACKAGE_FORBIDDEN_KINDS = new Set(["umowa", "sprzatanie_umowa", ...EVENT_KINDS]);
const PACKAGE_LOCK_NS = 7231002; // простір pg_advisory_xact_lock(ns, workerId) для імпорту сталого пакета
router.post("/workers/:id/standard-package/import", WD, uploadPackage.array("files", 20), async (req: AuthedRequest, res) => {
  const workerId = Number(req.params.id);
  const b = req.body ?? {};
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) return fail(res, 400, "Файли не отримано (PDF до 15 МБ, до 20 файлів)");
  for (const f of files) if (sniffDocMime(f.buffer) !== "application/pdf") return fail(res, 400, `«${Buffer.from(f.originalname ?? "", "latin1").toString("utf8")}»: очікується PDF (тип файлу перевіряється за вмістом)`);
  const isoDate = (v: unknown): string | null | false => {
    if (v == null || v === "") return null;
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = new Date(`${v}T00:00:00Z`); // 2026-13-01 проходить regex, але Date невалідний — toISOString кинув би RangeError (500)
    return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : false;
  };
  const signedAtIn = isoDate(b.signedAt), dateTo = isoDate(b.dateTo);
  if (signedAtIn === false || dateTo === false) return fail(res, 400, "Дата: очікується YYYY-MM-DD");
  const signedOn = signedAtIn ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  if (dateTo && dateTo < signedOn) return fail(res, 400, "Дата кінця раніше за дату підпису");
  // фірма-роботодавець пакета (26.10.2026): oświadczenia ZUS/PIT — по płatniku, тож пакет однієї фірми
  // і пакет іншої — два різні рядки. Без фірми другий комплект лягав у перший і «замінював» файли
  // тих самих шаблонів (інцидент: комплект Klinex затер комплект Grupa, старі файли з диска прибрано).
  const companyId = b.companyId != null && b.companyId !== "" ? Number(b.companyId) : null;
  if (companyId != null && !Number.isInteger(companyId)) return fail(res, 400, "companyId має бути числом");
  // items — JSON-масив паралельно файлам: { templateId?: number|null, title?: string }
  if (b.items !== undefined && typeof b.items !== "string") return fail(res, 400, "items: очікується один JSON-рядок");
  let items: { templateId: number | null; title: string }[] = [];
  try {
    const raw = typeof b.items === "string" && b.items ? JSON.parse(b.items) : [];
    if (!Array.isArray(raw)) throw new Error("items");
    items = raw.map((it: any) => ({
      templateId: it && it.templateId != null && it.templateId !== "" ? Number(it.templateId) : null,
      title: it && typeof it.title === "string" ? it.title.trim().slice(0, 200) : "",
    }));
  } catch { return fail(res, 400, "items: очікується JSON-масив"); }
  if (items.length && items.length !== files.length) return fail(res, 400, "items: кількість не збігається з файлами");
  for (const it of items) if (it.templateId != null && !Number.isInteger(it.templateId)) return fail(res, 400, "items: templateId має бути числом");

  const [worker] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, workerId));
  if (!worker) return fail(res, 404, "Працівника не знайдено");
  if (companyId != null && !(await db.select({ id: companiesTable.id }).from(companiesTable).where(eq(companiesTable.id, companyId))).length) return fail(res, 404, "Фірму не знайдено");
  const templateIds = [...new Set(items.map(i => i.templateId).filter((x): x is number => x != null))];
  const templates = templateIds.length
    ? await db.select({ id: documentTemplatesTable.id, kind: documentTemplatesTable.kind, title: documentTemplatesTable.title }).from(documentTemplatesTable).where(inArray(documentTemplatesTable.id, templateIds))
    : [];
  const tplById = new Map(templates.map(t => [t.id, t]));
  for (const id of templateIds) {
    const tpl = tplById.get(id);
    if (!tpl) return fail(res, 404, `Шаблон #${id} не знайдено`);
    if (PACKAGE_FORBIDDEN_KINDS.has(tpl.kind)) return fail(res, 400, `«${tpl.title}»: умова імпортується окремо («Завантажити підписану»), подієві документи — не частина пакета`);
  }

  const adminId = req.admin?.adminId ?? null;
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 500) : "";
  const signedAt = new Date(`${signedOn}T12:00:00Z`);
  const now = new Date().toISOString();
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  await fs.promises.mkdir(path.join(UPLOADS_ROOT, "contracts"), { recursive: true });
  const prepared = files.map((f, i) => {
    const rawName = Buffer.from(f.originalname ?? "dokument.pdf", "latin1").toString("utf8");
    const it = items[i];
    const tpl = it?.templateId != null ? tplById.get(it.templateId) ?? null : null;
    const title = it?.title || (tpl ? `${tpl.title} (skan podpisany)` : files.length === 1 && !items.length ? "Pakiet standardowy (skan podpisany)" : rawName.replace(/\.pdf$/i, ""));
    const storedName = makeStoredName(rawName.toLowerCase().endsWith(".pdf") ? rawName : `${rawName}.pdf`);
    return { buffer: f.buffer, rawName, title, templateId: tpl?.id ?? null, relPath: path.join("contracts", storedName), sha256: crypto.createHash("sha256").update(f.buffer).digest("hex") };
  });

  const written: string[] = [];
  const replaced: string[] = [];
  let created = false;
  let addedCount = 0;
  let contractId: number;
  try {
    contractId = await db.transaction(async tx => {
      // імпорти однієї людини — послідовно (ревʼю codex/agy 02.10.2026): без локу два паралельні
      // запити не бачили пакета один одного й створювали два, а заміна скану губила файл
      await tx.execute(sql`select pg_advisory_xact_lock(${PACKAGE_LOCK_NS}, ${workerId})`);
      // чинний підписаний сталий пакет (без фабрики) ТІЄЇ Ж фірми — файли додаються в нього;
      // пакет без фірми (старі імпорти) збігається лише з запитом без фірми
      const existingRows = await tx.select().from(contractsTable)
        .where(and(eq(contractsTable.workerId, workerId), isNull(contractsTable.factoryId), eq(contractsTable.status, "signed")))
        .orderBy(desc(contractsTable.id));
      const target = existingRows.find(c => (!c.dateTo || String(c.dateTo) >= today) && (c.companyId ?? null) === companyId) ?? null;
      const targetImported = !!target && (target.data as Record<string, unknown> | null)?.importedPackage === true;
      // дублі одного шаблону в одному запиті — лишаємо останній ЛИШЕ там, де діє заміна (імпортований
      // пакет): інакше заміна «сама себе» дала б два файли; у підписаний у системі пакет додаються всі
      const lastByTpl = new Map<number, number>();
      prepared.forEach((p, i) => { if (p.templateId != null) lastByTpl.set(p.templateId, i); });
      const toWrite = targetImported ? prepared.filter((p, i) => p.templateId == null || lastByTpl.get(p.templateId) === i) : prepared;
      for (const p of toWrite) { written.push(p.relPath); await fs.promises.writeFile(path.join(UPLOADS_ROOT, p.relPath), p.buffer); } // шлях у список ДО запису — частково записаний файл теж прибирається

      let cid = target?.id ?? null;
      if (cid == null) {
        const [c] = await tx.insert(contractsTable).values({
          workerId, factoryId: null, companyId, status: "signed", dateFrom: signedOn, dateTo,
          signedAt, companySignedAt: signedAt, companySignedBy: adminId, generatedAt: null,
          data: { importedPackage: true, importedBy: adminId, importedAt: now, ...(note ? { note } : {}) },
        }).returning();
        cid = c!.id; created = true;
      } else if (targetImported && (note || dateTo)) {
        // довантаження в імпортований пакет: нотатка дописується, «дійсний до» оновлюється, якщо вказано
        const d = (target!.data as Record<string, unknown>) ?? {};
        await tx.update(contractsTable).set({
          ...(note ? { data: { ...d, note: d.note ? `${d.note}\n${note}` : note } } : {}),
          ...(dateTo ? { dateTo } : {}),
        }).where(eq(contractsTable.id, cid));
      }
      const existingFiles = await tx.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, cid)).orderBy(contractFilesTable.sortOrder);
      let sortOrder = existingFiles.reduce((m, f) => Math.max(m, f.sortOrder), -1) + 1;
      // Замінений скан НЕ видаляється (рішення власника 26.10.2026 після втрати комплекту Grupa): старий рядок
      // файлу переїжджає в архівний рядок пакета (status superseded, data.archiveOf = id пакета) — видно в
      // профілі в «Архіві» зі скачуванням; на місце старого стає новий файл.
      let archiveId: number | null = null;
      let archiveSort = 0;
      const archiveRowId = async (): Promise<number> => {
        if (archiveId != null) return archiveId;
        const [arch] = await tx.select({ id: contractsTable.id }).from(contractsTable)
          .where(and(eq(contractsTable.workerId, workerId), eq(contractsTable.status, "superseded"), sql`${contractsTable.data}->>'archiveOf' = ${String(cid)}`)).limit(1);
        if (arch) {
          archiveId = arch.id;
          const [mx] = await tx.select({ m: sql<number>`coalesce(max(${contractFilesTable.sortOrder}), -1)` }).from(contractFilesTable).where(eq(contractFilesTable.contractId, arch.id));
          archiveSort = Number(mx?.m ?? -1) + 1;
          return arch.id;
        }
        const [c] = await tx.insert(contractsTable).values({
          workerId, factoryId: null, companyId: target?.companyId ?? companyId, status: "superseded",
          dateFrom: target?.dateFrom ?? signedOn, dateTo: target?.dateTo ?? null, signedAt: target?.signedAt ?? signedAt,
          companySignedAt: target?.companySignedAt ?? signedAt, companySignedBy: target?.companySignedBy ?? adminId, generatedAt: null,
          data: { importedPackage: true, archiveOf: cid, archivedBy: adminId, archivedAt: now, note: "Zastąpione skany pakietu standardowego" },
        }).returning();
        archiveId = c!.id;
        return c!.id;
      };
      for (const p of toWrite) {
        const same = targetImported && p.templateId != null ? existingFiles.find(f => f.templateId === p.templateId) : undefined;
        if (same) {
          const aid = await archiveRowId();
          await tx.update(contractFilesTable).set({ contractId: aid, sortOrder: archiveSort++, title: `${same.title} — zastąpiony ${today}` }).where(eq(contractFilesTable.id, same.id));
          await tx.insert(contractFilesTable).values({ contractId: cid, templateId: p.templateId, sortOrder: same.sortOrder, title: p.title, signedPath: p.relPath, signedSha256: p.sha256 });
          replaced.push(p.title);
        } else {
          await tx.insert(contractFilesTable).values({ contractId: cid, templateId: p.templateId, sortOrder: sortOrder++, title: p.title, signedPath: p.relPath, signedSha256: p.sha256 });
        }
      }
      addedCount = toWrite.length - replaced.length;
      return cid;
    });
  } catch (e) {
    for (const rp of written) await fs.promises.unlink(path.join(UPLOADS_ROOT, rp)).catch(() => {});
    throw e;
  }
  const { workerLegalityChanged } = await import("../services/documentEvents");
  await workerLegalityChanged(workerId);
  logger.info({ contractId, workerId, added: addedCount, created, replaced: replaced.length, adminId }, "signed standard package imported");
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  const outFiles = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId)).orderBy(contractFilesTable.sortOrder);
  ok(res, { ...contract, files: outFiles, created, added: addedCount, replaced: replaced.length });
});

// Аннекс на продовження умови (рішення власника 10.09.2026): {dateTo} → документ kind=aneks одразу
// на підпис працівнику; після підпису date_to оригінальної умови подовжується (finalize).
router.post("/contracts/:id/annex", WD, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const dateTo = typeof req.body?.dateTo === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.dateTo) && new Date(`${req.body.dateTo}T00:00:00Z`).toISOString().slice(0, 10) === req.body.dateTo ? req.body.dateTo : null;
  if (!dateTo) return fail(res, 400, "Вкажіть нову дату кінця умови (YYYY-MM-DD)");
  try {
    const { createContractAnnex } = await import("../services/contractEndDocs");
    ok(res, await createContractAnnex(id, dateTo, req.admin?.adminId ?? null));
  } catch (e: any) {
    fail(res, /не знайдено/i.test(e?.message ?? "") ? 404 : 400, e?.message ?? "Не вдалося створити аннекс");
  }
});

// ── Продовження умов кампанією (#91, рішення власника 15.12.2026): усі умови, що закінчуються до дати, одним
// списком; вибрані — аннекс (згенеровані) або нова умова (скани), на підпис одразу (services/contractRenewal.ts).
// Прогін фоновий (PDF рендериться секундами), стан — GET …/job.
const ISO_DATE = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const t = Date.parse(`${v}T00:00:00Z`); // 2027-13-01 → NaN (toISOString на Invalid Date кидав би → 500)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v ? v : null;
};
// Скоуп-адмін (офіс-менеджер міста, директор регіону — рішення власника 16.12.2026) бачить і продовжує лише умови
// фабрик свого доступу (зміна умови — за фабрикою умови, як і решта дій з умовами).
const renewalSees = (req: AuthedRequest) => (factoryId: number | null | undefined) => factoryInScope(req.admin?.scope, factoryId);
router.get("/contract-renewal", WD, async (req: AuthedRequest, res) => {
  const { loadRenewalCandidates, renewalJobFor, renewalDefaults } = await import("../services/contractRenewal");
  const { officeAdmins } = await import("../services/taskAutoRules");
  const endBy = ISO_DATE(req.query.endBy) ?? renewalDefaults().endBy;
  const sees = renewalSees(req);
  ok(res, {
    endBy, defaults: renewalDefaults(endBy), rows: (await loadRenewalCandidates(endBy)).filter(r => sees(r.factoryId)), job: renewalJobFor(req.admin?.adminId ?? null, sees),
    admins: (await officeAdmins()).map(a => ({ id: a.id, name: a.name })), // кому дати задачу «підтвердити анкети»
  });
});
router.get("/contract-renewal/job", WD, async (req: AuthedRequest, res) => {
  const { renewalJobFor } = await import("../services/contractRenewal");
  ok(res, renewalJobFor(req.admin?.adminId ?? null, renewalSees(req)));
});
/** id умов з тіла; скоуп-адміну — лише умови фабрик його доступу (інакше null → 403). */
async function renewalIds(req: AuthedRequest): Promise<number[] | null> {
  const b = req.body ?? {};
  const ids: number[] = Array.isArray(b.contractIds) ? [...new Set<number>(b.contractIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))] : [];
  if (!req.admin?.scope || !ids.length || ids.length > 1000) return ids; // понад 1000 — хендлер відповідає 400, базу не читаємо
  const rows = await db.select({ id: contractsTable.id, factoryId: contractsTable.factoryId }).from(contractsTable).where(inArray(contractsTable.id, ids));
  return rows.length === ids.length && rows.every(r => factoryInScope(req.admin?.scope, r.factoryId)) ? ids : null;
}
router.post("/contract-renewal/questionnaire-task", WD, async (req: AuthedRequest, res) => {
  const ids = await renewalIds(req);
  if (ids === null) return fail(res, 403, "Умова поза вашим доступом");
  if (!ids.length) return fail(res, 400, "Не вибрано жодної умови");
  if (ids.length > 1000) return fail(res, 400, "Забагато умов за раз");
  const assignee = Number(req.body?.assigneeAdminId);
  const { officeAdmins } = await import("../services/taskAutoRules");
  if (!(await officeAdmins()).some(a => a.id === assignee)) return fail(res, 400, "Виберіть виконавця");
  const { loadRenewalCandidates, createQuestionnaireTask } = await import("../services/contractRenewal");
  const rows = (await loadRenewalCandidates("9999-12-31", undefined, { contractIds: ids }))
    .filter(r => r.questionnaireOk === false && !r.renewal && !r.siblingOf && !r.laterContractId);
  if (!rows.length) return fail(res, 400, "Серед вибраних немає умов із непідтвердженою анкетою");
  const task = await createQuestionnaireTask(rows, assignee, req.admin?.adminId ?? null);
  ok(res, { taskId: task.id, people: new Set(rows.map(r => r.workerId)).size });
});
router.post("/contract-renewal/run", WD, async (req: AuthedRequest, res) => {
  const b = req.body ?? {};
  const ids = await renewalIds(req);
  if (ids === null) return fail(res, 403, "Умова поза вашим доступом");
  const dateTo = ISO_DATE(b.dateTo), rateFrom = ISO_DATE(b.rateFrom), rate = Number(b.rate);
  if (!ids.length) return fail(res, 400, "Не вибрано жодної умови");
  if (ids.length > 1000) return fail(res, 400, "Забагато умов за раз");
  if (!dateTo || !rateFrom) return fail(res, 400, "Дати: очікується YYYY-MM-DD");
  if (rateFrom > dateTo) return fail(res, 400, "Нова ставка не може діяти з дати після кінця умови");
  if (!Number.isFinite(rate) || rate < 10 || rate > 200) return fail(res, 400, "Ставка: число брутто за годину");
  try {
    const { startRenewalJob } = await import("../services/contractRenewal");
    ok(res, await startRenewalJob(ids, { dateTo, rate: Math.round(rate * 100) / 100, rateFrom }, req.admin?.adminId ?? null));
  } catch (e: any) { fail(res, 409, e?.message ?? "Не вдалося запустити"); }
});

// ── Виповідзення на умові (29.10.2026): останній робочий день + ініціатор → wypowiedzenie цієї умови на
// підпис одразу; остання жива умова на фабриці → профільне виповідзення по фабриці (services/contractTermination.ts)
const LIFECYCLE = requireAnyCap("editData", "workerLifecycle");
router.post("/contracts/:id/termination", LIFECYCLE, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const date = typeof req.body?.date === "string" ? req.body.date : "";
  const by = req.body?.by === "company" ? "company" : "worker";
  try {
    const { setContractTermination } = await import("../services/contractTermination");
    ok(res, await setContractTermination(id, { date, by }, req.admin?.adminId ?? null));
  } catch (e: any) { fail(res, /не знайдено/i.test(e?.message ?? "") ? 404 : 400, e?.message ?? "Не вдалося поставити виповідзення"); }
});
router.delete("/contracts/:id/termination", LIFECYCLE, async (req: AuthedRequest, res) => {
  try {
    const { clearContractTermination } = await import("../services/contractTermination");
    ok(res, await clearContractTermination(Number(req.params.id), req.admin?.adminId ?? null));
  } catch (e: any) { fail(res, /не знайдено/i.test(e?.message ?? "") ? 404 : 400, e?.message ?? "Не вдалося скасувати виповідзення"); }
});

// Дата може з'явитись у БУДЬ-якому нетермінальному статусі, навіть після
// підпису працівника — дозвіл на роботу часто оформлюють ВЖЕ маючи підписану
// умову, тож дата стає відома пізніше (services/contracts.ts:updateContractDates:
// у draft перегенеровує PDF, після — лише дані в БД, підписаного файлу не чіпає).
router.patch("/contracts/:id/dates", WD, async (req, res) => {
  const id = Number(req.params.id);
  const { dateFrom, dateTo, concludedAt } = req.body ?? {};
  if (!dateFrom && !dateTo && !concludedAt) return fail(res, 400, "Вкажіть хоча б одну дату (від, до або дату укладення)");
  try {
    const updated = await updateContractDates(id, dateFrom ? String(dateFrom) : null, dateTo ? String(dateTo) : null, concludedAt ? String(concludedAt) : null);
    ok(res, updated);
  } catch (e: any) {
    fail(res, 400, e?.message ?? "Не вдалося оновити дати");
  }
});

// Превʼю {%Czynności%} для модалки генерації: звідки візьметься текст обов'язків
// (посада на фабриці / поле фабрики / назва посади / нічого).
router.get("/workers/:id/contract-duties", WD, async (req, res) => {
  const [worker] = await db.select({ positionId: workersTable.positionId }).from(workersTable).where(eq(workersTable.id, Number(req.params.id)));
  if (!worker) return fail(res, 404, "Працівника не знайдено");
  const factoryId = req.query.factoryId ? Number(req.query.factoryId) : null;
  const { positionForFactory, contractPositionChoice } = await import("../services/workerPositions");
  // посада, обрана в модалці (ще не збережена), — превʼю показує, що піде в умову саме з нею (15.12.2026)
  const picked = req.query.positionId ? Number(req.query.positionId) : null;
  const posId = Number.isInteger(picked) && picked! > 0 ? picked : await positionForFactory(Number(req.params.id), worker.positionId, factoryId); // посада на фабриці (#12)
  const official = await resolveContractOfficial(factoryId, posId);
  // яка посада піде в умову і чи треба її обрати (#80): фабрика не основна і своєї посади на ній немає
  const position = factoryId ? await contractPositionChoice(Number(req.params.id), factoryId) : null;
  // прогалини, через які POST /workers/:id/contracts відмовить для ЦИХ шаблонів (та сама перевірка) — модалка
  // показує їх до натискання «Згенерувати»
  const ids = String(req.query.templateIds ?? "").split(",").map(Number).filter(n => Number.isInteger(n) && n > 0);
  const tpls = ids.length ? await db.select({ body: documentTemplatesTable.body }).from(documentTemplatesTable).where(inArray(documentTemplatesTable.id, ids)) : [];
  const bodies = tpls.flatMap(tp => Object.values((tp.body ?? {}) as Record<string, string>));
  const blocking = officialGapsFor(official, bodies);
  // які офіційні поля обрані шаблони взагалі містять: аутсорсингова умова клієнта не називає — модалка не лякає «не заповнено»
  const used = new Set(bodies.flatMap(b => extractPlaceholderKeys(b ?? "")));
  const uses = (Object.keys(CONTRACT_GAP_PLACEHOLDERS) as (keyof typeof CONTRACT_GAP_PLACEHOLDERS)[]).filter(g => CONTRACT_GAP_PLACEHOLDERS[g].some(k => used.has(k)));
  ok(res, { ...official.duties, position, official, blocking, uses });
});

// Ліміт агенційної праці 18 з 36 місяців (#90): стан по клієнтах; з ?factoryId=&companyId=&from= — ще й до якого
// дня вкладеться нова умова чи аннекс. Лише попередження: умову ліміт не блокує, графік — так (aptGuard).
const APT_EDIT = ["workerDocs", "editData", "workerLifecycle"] as const;
router.get("/workers/:id/apt-limit", requireAnyCap(...APT_EDIT, "legalization"), async (req: AuthedRequest, res) => {
  const workerId = Number(req.params.id);
  if (!Number.isInteger(workerId) || workerId <= 0) return fail(res, 400, "Невірний id");
  const { loadAptLimits, aptForContract, aptFactoriesOf } = await import("../services/aptLimit");
  const num = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  const factoryId = num(req.query.factoryId);
  if (factoryId) return ok(res, { contract: await aptForContract(workerId, factoryId, num(req.query.companyId), isRealDate(req.query.from) ? req.query.from : null, undefined, num(req.query.excludeContractId)) });
  const clients = (await loadAptLimits([workerId])).get(workerId) ?? [];
  const shown = new Set(clients.flatMap(c => c.factories.map(f => f.id)));
  const canEdit = !isReadOnly(req.admin!.role, req.admin!.caps) && APT_EDIT.some(c => hasCap(req.admin!.role, req.admin!.caps, c));
  // вписати стаж скоуп-адмін може лише по фабриці свого доступу
  const scoped = clients.map(c => ({ ...c, factories: c.factories.map(f => ({ ...f, editable: canEdit && factoryInScope(req.admin!.scope, f.id) })) }));
  ok(res, { clients: scoped, addable: (await aptFactoriesOf(workerId)).filter(f => !shown.has(f.id) && factoryInScope(req.admin!.scope, f.id)), canEdit });
});
router.put("/workers/:id/apt-since", requireAnyCap(...APT_EDIT), async (req: AuthedRequest, res) => {
  const workerId = Number(req.params.id), factoryId = Number(req.body?.factoryId), since = req.body?.since ?? null;
  if (!Number.isInteger(workerId) || workerId <= 0) return fail(res, 400, "Невірний id");
  if (!Number.isInteger(factoryId) || factoryId <= 0) return fail(res, 400, "Вкажіть фабрику");
  if (!factoryInScope(req.admin!.scope, factoryId)) return fail(res, 403, "Фабрика поза вашим доступом");
  const { warsawToday } = await import("../services/taskUtils");
  if (since !== null && (!isRealDate(since) || since < "2000-01-01" || since > warsawToday())) return fail(res, 400, "Дата «працює з» — справжня й не в майбутньому");
  const [w] = await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.id, workerId));
  const [f] = await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (!w || !f) return fail(res, 404, "Працівника або фабрику не знайдено");
  const { setClientSince } = await import("../services/aptLimit");
  await setClientSince(workerId, factoryId, since, req.admin!.adminId);
  ok(res, { ok: true });
});

// Превʼю ставки {%Wynagrodzenie%} для модалки генерації (15.10.2026): та сама черга, що й у
// buildContractData (ставка фабрики «в умові» → мінімальна ставка року), плюс ручна ставка з
// останньої умови цієї людини на цій фабриці — підказкою, щоб нова версія не губила її мовчки.
router.get("/workers/:id/contract-rate", WD, async (req, res) => {
  const workerId = Number(req.params.id);
  const factoryId = req.query.factoryId ? Number(req.query.factoryId) : null;
  // та сама черга, що й у buildContractData: ставка посади на фабриці «в умові» → фабрики → мінімальна року
  const picked = req.query.positionId ? Number(req.query.positionId) : null;
  const [w] = await db.select({ positionId: workersTable.positionId }).from(workersTable).where(eq(workersTable.id, workerId));
  const posId = Number.isInteger(picked) && picked! > 0 ? picked : await (await import("../services/workerPositions")).positionForFactory(workerId, w?.positionId ?? null, factoryId);
  const def = (await resolveContractOfficial(factoryId, posId)).rate;
  const [last] = factoryId ? await db.select({ rate: contractsTable.contractRateBrutto }).from(contractsTable)
    .where(and(eq(contractsTable.workerId, workerId), eq(contractsTable.factoryId, factoryId), sql`${contractsTable.contractRateBrutto} is not null`))
    .orderBy(desc(contractsTable.id)).limit(1) : [];
  ok(res, { defaultRate: def.value, source: def.source, lastRate: last?.rate ?? null });
});

// Список умов працівника з назвами фабрики/фірми і файлами пакета — картка в
// профілі показує документи пакета одразу, без окремого запиту на кожну умову.
router.get("/workers/:id/contracts", WD, async (req, res) => {
  const workerId = Number(req.params.id);
  const rows = await db.select({
    c: contractsTable, factoryName: factoriesTable.name, companyName: companiesTable.name,
  }).from(contractsTable)
    .leftJoin(factoriesTable, eq(contractsTable.factoryId, factoriesTable.id))
    .leftJoin(companiesTable, eq(contractsTable.companyId, companiesTable.id))
    .where(eq(contractsTable.workerId, workerId)).orderBy(desc(contractsTable.id));
  const ids = rows.map(r => r.c.id);
  const files = ids.length ? await db.select({
    id: contractFilesTable.id, contractId: contractFilesTable.contractId, title: contractFilesTable.title,
    sortOrder: contractFilesTable.sortOrder, signedSha256: contractFilesTable.signedSha256,
  }).from(contractFilesTable).where(inArray(contractFilesTable.contractId, ids)).orderBy(contractFilesTable.sortOrder) : [];
  ok(res, rows.map(r => ({
    ...r.c, factoryName: r.factoryName, companyName: r.companyName,
    files: files.filter(f => f.contractId === r.c.id).map(f => ({ id: f.id, title: f.title, signed: !!f.signedSha256 })),
  })));
});

router.get("/contracts/:id", WD, async (req, res) => {
  const id = Number(req.params.id);
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, id));
  if (!contract) return fail(res, 404, "Умову не знайдено");
  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, id)).orderBy(contractFilesTable.sortOrder);
  ok(res, { ...contract, files });
});

// ─── Workflow затвердження (§12 Етап 4) ─────────────────────────────────────────
const CONTRACT_TERMINAL = new Set(["declined", "cancelled", "superseded", "expired", "signed"]);

// draft → pending_approval: ставить умову в чергу на розгляд (окремо від
// генерації — офіс може перегенерувати чернетку, перш ніж формально подати).
// dateFrom НЕ вимагається: дата може залежати від дозволу на роботу, який
// оформлюють ВЖЕ маючи підписану умову (дописується пізніше, updateContractDates).
router.post("/contracts/:id/submit", WD, async (req, res) => {
  const id = Number(req.params.id);
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, id));
  if (!contract) return fail(res, 404, "Умову не знайдено");
  if (contract.status !== "draft") return fail(res, 400, `Подати на затвердження можна лише з draft (поточний статус: ${contract.status})`);
  const [updated] = await db.update(contractsTable).set({ status: "pending_approval", updatedAt: new Date() }).where(eq(contractsTable.id, id)).returning();
  ok(res, updated);
});

// draft|pending_approval → approved: суто робочий статус («офіс перевірив,
// готово до відправки») — БЕЗ печатки фірми. Компанія підписує лише після
// працівника (finalizeContractSignature, /contracts/:id/finalize нижче) —
// не тут, щоб не випередити підпис працівника.
router.post("/contracts/:id/approve", WD, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, id));
  if (!contract) return fail(res, 404, "Умову не знайдено");
  if (!["draft", "pending_approval"].includes(contract.status)) return fail(res, 400, `Не можна затвердити зі статусу ${contract.status}`);
  const [updated] = await db.update(contractsTable).set({
    status: "approved", approvedBy: req.admin?.adminId ?? null, approvedAt: new Date(), updatedAt: new Date(),
  }).where(eq(contractsTable.id, id)).returning();
  ok(res, updated);
});

// worker_signed → signed: компанія підписує/штампує У ВІДПОВІДЬ на вже
// підписаний працівником файл (best-effort щодо самої печатки — без
// COMPANY_STAMP_PNG статус усе одно просувається, §13 плану).
router.post("/contracts/:id/finalize", WD, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  try {
    const stamp = await finalizeContractSignature(id, req.admin?.adminId ?? null);
    const [updated] = await db.select().from(contractsTable).where(eq(contractsTable.id, id));
    ok(res, { ...updated, stamp });
  } catch (e: any) {
    fail(res, 400, e?.message ?? "Не вдалося завершити підписання");
  }
});

// signed → worker_signed: фірма знімає СВІЙ підпис, щоб виправити дати й підписати знову (зголошення #67,
// services/contracts.ts revokeCompanySignature). Підпис працівника лишається; скани й подієві документи — 400.
router.post("/contracts/:id/company-unsign", WD, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  try {
    const { revokeCompanySignature } = await import("../services/contracts");
    ok(res, await revokeCompanySignature(id, req.admin?.adminId ?? null));
  } catch (e: any) {
    fail(res, /не знайдено/i.test(e?.message ?? "") ? 404 : 400, e?.message ?? "Не вдалося зняти підпис фірми");
  }
});

// Актуалізувати офіційні дані НАЯВНОЇ умови за «Даними для умов» (15.12.2026, рішення власника): клієнт, місце
// праці, посада, обовʼязки — без нової умови й нового підпису; підписаний працівником файл перерендерюється з тим
// самим підписом. { positionId? } — посада для документа (профіль не міняє), { dryRun: true } — лише показати зміни.
// Підписана обома — 400 signedByBoth (спершу «Зняти підпис фірми»). Назад — /refresh-data/undo.
router.post("/contracts/:id/refresh-data", WD, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail(res, 404, "Умову не знайдено");
  const b = req.body ?? {};
  const positionId = b.positionId != null && b.positionId !== "" ? Number(b.positionId) : null;
  if (positionId != null && (!Number.isInteger(positionId) || positionId <= 0)) return fail(res, 400, "Невідома посада");
  const { refreshContractOfficialData, ContractRefreshError } = await import("../services/contracts");
  try {
    ok(res, await refreshContractOfficialData(id, { positionId, dryRun: b.dryRun === true, adminId: req.admin?.adminId ?? null }));
  } catch (e: any) {
    if (e instanceof ContractRefreshError) return void res.status(e.code === "notFound" ? 404 : e.code === "conflict" ? 409 : 400).json({ error: e.message, code: e.code, ...e.extra });
    fail(res, 400, e?.message ?? "Не вдалося актуалізувати дані умови");
  }
});
router.post("/contracts/:id/refresh-data/undo", WD, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail(res, 404, "Умову не знайдено");
  const { undoContractDataRefresh, ContractRefreshError } = await import("../services/contracts");
  try {
    ok(res, await undoContractDataRefresh(id, req.admin?.adminId ?? null));
  } catch (e: any) {
    if (e instanceof ContractRefreshError) return void res.status(e.code === "notFound" ? 404 : e.code === "conflict" ? 409 : 400).json({ error: e.message, code: e.code, ...e.extra });
    fail(res, 400, e?.message ?? "Не вдалося повернути попередні дані умови");
  }
});

// Будь-який нетермінальний статус → cancelled (з опційною причиною).
router.post("/contracts/:id/cancel", WD, async (req, res) => {
  const id = Number(req.params.id);
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, id));
  if (!contract) return fail(res, 404, "Умову не знайдено");
  if (CONTRACT_TERMINAL.has(contract.status)) return fail(res, 400, `Умова вже в термінальному статусі (${contract.status})`);
  const reason = req.body?.reason ? String(req.body.reason).trim() : null;
  const [updated] = await db.update(contractsTable).set({
    status: "cancelled", declineReason: reason, updatedAt: new Date(),
  }).where(eq(contractsTable.id, id)).returning();
  await contractLegalityChanged(contract.workerId);
  ok(res, updated);
});

// draft|pending_approval|approved → sent: одноразовий токен-лінк на /sign/:token
// (§5 плану), Telegram-повідомлення працівнику (best-effort — без telegramId
// токен усе одно створюється, офіс копіює лінк вручну з відповіді). Повторний
// send ревокує попередній живий токен цієї умови, щоб діяв лише один лінк
// одночасно. Дозволено прямо з draft — submit/approve лишились як окремі
// ендпоінти (напр. для команд з окремим внутрішнім рев'ю), але «Надіслати на
// підпис» — одна кнопка, без обов'язкового проміжного клацання по них.
router.post("/contracts/:id/send", WD, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  try {
    const r = await sendContractForSignature(id, req.admin?.adminId ?? null); // services/contracts.ts — те саме робить дія задачі
    const [updated] = await db.select().from(contractsTable).where(eq(contractsTable.id, id));
    ok(res, { ...updated, ...r });
  } catch (e: any) {
    fail(res, /не знайдено/i.test(e?.message ?? "") ? 404 : 400, e?.message ?? "Не вдалося надіслати на підпис");
  }
});

// «Підписати заново» (зголошення #43, рішення власника 13.11.2026): працівник поставив крапочки замість
// підпису — підписану умову анулюємо й шлемо той самий документ на підпис знову (services/contracts.ts resignContract).
router.post("/contracts/:id/resign", WD, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  try {
    const { resignContract } = await import("../services/contracts");
    const r = await resignContract(id, req.admin?.adminId ?? null);
    const [updated] = await db.select().from(contractsTable).where(eq(contractsTable.id, id));
    ok(res, { ...updated, ...r });
  } catch (e: any) {
    fail(res, /не знайдено/i.test(e?.message ?? "") ? 404 : 400, e?.message ?? "Не вдалося надіслати на повторний підпис");
  }
});

// Помилково натиснули «Підписати заново» (#102): поки людина не підписала — повернути попередній підпис і файли.
router.post("/contracts/:id/resign-undo", WD, async (req: AuthedRequest, res) => {
  try {
    const { undoResignContract } = await import("../services/contracts");
    ok(res, await undoResignContract(Number(req.params.id), req.admin?.adminId ?? null));
  } catch (e: any) {
    fail(res, /Умову не знайдено/i.test(e?.message ?? "") ? 404 : 400, e?.message ?? "Не вдалося повернути попередній підпис");
  }
});

// «Рапорт підписання» (21.12.2026): PDF польською — доставка лінка, перегляди, підпис працівника
// (час, IP, місто за IP, пристрій, повний рядок браузера, хеші), підпис фірми, доставка копій.
router.get("/contracts/:id/signature-report", WD, async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return fail(res, 400, "Некоректний id");
  try {
    const { buildSignatureReport } = await import("../services/signatureReport");
    // повна версія (історія змін після підпису) — лише головному адміну (рішення власника 21.12.2026)
    const full = req.query.full === "1";
    if (full && !req.admin?.isMain) return fail(res, 403, "Повний рапорт — лише головному адміну");
    const r = await buildSignatureReport(id, { adminId: req.admin?.adminId ?? null, name: req.admin?.name ?? null }, { full });
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", contentDisposition(req.query.download === "1" ? "attachment" : "inline", r.fileName));
    res.end(r.pdf);
  } catch (e: any) {
    fail(res, /не знайдено/i.test(e?.message ?? "") ? 404 : 500, e?.message ?? "Не вдалося сформувати рапорт");
  }
});

// Стрім PDF (unsigned — до підписання; signed зʼявляється після /sign/:token).
router.get("/contracts/:id/files/:fileId", WD, async (req, res) => {
  const contractId = Number(req.params.id);
  const fileId = Number(req.params.fileId);
  const [file] = await db.select().from(contractFilesTable).where(eq(contractFilesTable.id, fileId));
  if (!file || file.contractId !== contractId) return fail(res, 404, "Файл не знайдено");
  const relPath = file.signedPath ?? file.unsignedPath;
  if (!relPath) return fail(res, 404, "Файл ще не згенеровано");
  const abs = path.join(UPLOADS_ROOT, relPath);
  if (!fs.existsSync(abs)) return fail(res, 404, "Файл не знайдено на диску");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Type", "application/pdf");
  const disposition = req.query.download === "1" ? "attachment" : "inline"; // ?download=1 — «Скачати» в профілі
  // «Назва_NAZWISKO IMIE_дата початку.pdf» (зголошення #21); раніше діакритика назви ставала «_»
  const [own] = await db.select({ fullName: workersTable.fullName, dateFrom: contractsTable.dateFrom }).from(contractsTable)
    .innerJoin(workersTable, eq(contractsTable.workerId, workersTable.id)).where(eq(contractsTable.id, contractId));
  res.setHeader("Content-Disposition", contentDisposition(disposition,
    workerFileDownloadName({ label: file.title, fullName: own?.fullName, date: own?.dateFrom ? String(own.dateFrom).slice(0, 10) : null, fileName: "x.pdf", suffix: file.signedPath ? "podpisany" : null, fallback: `umowa-${contractId}` })));
  const stream = fs.createReadStream(abs);
  // помилка читання (права/диск) без обробника — необроблений 'error' стріму валить процес
  stream.on("error", () => { if (!res.headersSent) res.status(500).json({ error: "Не вдалося прочитати файл" }); else res.destroy(); });
  stream.pipe(res);
});

export default router;

// ─── ZUS ZCNA — члени родини (рішення власника 10.09.2026, services/zcna.ts) ──────────────
router.get("/workers/:id/family", WD, async (req, res) => {
  const { listFamily, latestZcnaDoc, ZCNA_RELATION_CODES, ZCNA_DISABILITY_CODES } = await import("../services/zcna");
  ok(res, { members: await listFamily(Number(req.params.id)), zcna: await latestZcnaDoc(Number(req.params.id)), relationCodes: ZCNA_RELATION_CODES, disabilityCodes: ZCNA_DISABILITY_CODES });
});
router.put("/workers/:id/family", WD, async (req, res) => {
  const members = Array.isArray(req.body?.members) ? req.body.members : null;
  if (!members) return fail(res, 400, "members[] обовʼязковий");
  try { const { replaceFamily, listFamily } = await import("../services/zcna"); await replaceFamily(Number(req.params.id), members, "office"); ok(res, { members: await listFamily(Number(req.params.id)) }); }
  catch (e: any) { res.status(400).json({ error: e?.message ?? "Не вдалося зберегти", field: e?.field ?? null, index: e?.index ?? null }); }
});
router.post("/workers/:id/zcna/invite", WD, async (req: AuthedRequest, res) => {
  try { const { createZcnaInvite } = await import("../services/zcna"); ok(res, await createZcnaInvite(Number(req.params.id), req.admin?.adminId ?? null)); }
  catch (e: any) { fail(res, 400, e?.message ?? "Не вдалося створити запрошення"); }
});
router.post("/workers/:id/zcna/generate", WD, async (req: AuthedRequest, res) => {
  try { const { generateZcnaDocument } = await import("../services/zcna"); ok(res, await generateZcnaDocument(Number(req.params.id), req.admin?.adminId ?? null)); }
  catch (e: any) { fail(res, 400, e?.message ?? "Не вдалося згенерувати ZCNA"); }
});
