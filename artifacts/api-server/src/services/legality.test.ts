// Юніти движка легальності (звіт фази 0, §7.1 L1–L35). Чиста функція, без БД.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeLegality, normalizeLegacyStatus, payrollClassOf, isUnder26At, daysBetween, addDaysStr, nationalityMatches,
  type LegalityDocument, type LegalityWorker, type LegalRuleInput, type LegalityInput, type LegalityContract, type LegalityEmployer,
} from "./legality.ts";
import { DOCUMENT_TYPE_SEED, LEGAL_RULE_SEED } from "./legalizationCatalog.ts";
import { normalizeProfileLegal, LEGAL_STATUSES } from "./svodni.ts";

const TODAY = "2026-09-02";
const rules = (over: Partial<Record<string, Partial<LegalRuleInput>>> = {}, drop: string[] = []): LegalRuleInput[] =>
  LEGAL_RULE_SEED.filter(r => !drop.includes(r.code)).map(r => ({
    code: r.code, kind: r.kind, axis: r.axis, conditions: r.conditions, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo,
    verifiedAt: r.verified ? "2026-09-02T00:00:00Z" : null, ...(over[r.code] ?? {}),
  }));

let nextId = 1;
const doc = (code: string, over: Partial<LegalityDocument> = {}): LegalityDocument => {
  const t = DOCUMENT_TYPE_SEED.find(x => x.code === code)!;
  return {
    id: nextId++, typeCode: t.code, category: t.category, status: "present", hasExpiry: t.hasExpiry,
    grantsStay: t.grantsStay, grantsWork: t.grantsWork, requiresEmployerMatch: t.requiresEmployerMatch,
    validFrom: null, expiresAt: null, renewalLeadDays: t.renewalLeadDays, appliesToNationalities: t.appliesToNationalities,
    employerCompanyId: null, caseStatus: null, submittedAt: null, verifiedAt: "2026-08-01T00:00:00Z", replacesDocumentId: null, ...over,
  };
};
const worker = (over: Partial<LegalityWorker> = {}): LegalityWorker => ({
  id: 1, nationality: "ukraine", birthDate: "1990-05-05", companyId: 1, employmentStartDate: "2026-01-10", employerSince: null,
  isStudent: false, legalStatus: null, notifyHours: null, ...over,
});
const run = (w: Partial<LegalityWorker>, docs: LegalityDocument[], extra: Partial<LegalityInput> = {}) =>
  computeLegality({ today: TODAY, worker: worker(w), documents: docs, rules: rules(), ...extra });
const has = (r: { reasons: { code: string }[] }, code: string) => r.reasons.some(x => x.code === code);

// ── хелпери ──
test("normalizeLegacyStatus дзеркалить svodni.normalizeProfileLegal", () => {
  for (const s of [...LEGAL_STATUSES, "student_do26", "student_po26", "do26", "oswiadczenie", "zezwolenie", "nieoformiony", "", null, "garbage"]) {
    assert.equal(normalizeLegacyStatus(s), normalizeProfileLegal(s), `розійшлись на "${s}"`);
  }
});
test("payrollClassOf: A=oczekuje і NULL (без статусу = не зголошений), B=student, решта C", () => {
  assert.equal(payrollClassOf("oczekuje"), "A_cash"); assert.equal(payrollClassOf("nieoformiony"), "A_cash");
  assert.equal(payrollClassOf("student"), "B_student"); assert.equal(payrollClassOf("do26"), "B_student");
  assert.equal(payrollClassOf(null), "A_cash"); assert.equal(payrollClassOf("garbage"), "A_cash");
  for (const s of ["dyplom", "powiadomienie", "zus", "karta_pobytu", "staly_pobyt", "polak", "zezwolenie", "oswiadczenie"]) assert.equal(payrollClassOf(s), "C_registered", s);
});
test("дати: daysBetween/addDaysStr/isUnder26At (26-річчя вже НЕ до 26)", () => {
  assert.equal(daysBetween("2026-09-02", "2026-09-12"), 10);
  assert.equal(addDaysStr("2026-08-28", 7), "2026-09-04");
  assert.equal(isUnder26At("2000-09-02", "2026-09-02"), false);
  assert.equal(isUnder26At("2000-09-03", "2026-09-02"), true);
  assert.equal(isUnder26At(null, TODAY), null);
});
test("nationalityMatches: групи eu/ua/non_eu, невідома → null", () => {
  assert.equal(nationalityMatches(["eu"], "romania"), true);
  assert.equal(nationalityMatches(["eu"], "eu_other"), true);
  assert.equal(nationalityMatches(["non_eu"], "poland"), false);
  assert.equal(nationalityMatches(["ua"], "ukraine"), true);
  assert.equal(nationalityMatches(null, null), true);
  assert.equal(nationalityMatches(["ua"], null), null);
});

// ── L1–L3: громадянство ──
test("L1 PL без документів → legal/legal, підстава stay.pl_citizen, derived polak", () => {
  const r = run({ nationality: "poland" }, []);
  assert.equal(r.stay.status, "legal"); assert.equal(r.work.status, "legal");
  assert.equal(r.stay.basisRuleCode, "stay.pl_citizen");
  assert.equal(r.legacy.derivedLegalStatus, "polak");
  assert.equal(r.legacy.evidence?.kind, "nationality");
  assert.equal(r.legacy.legacyMismatchKind, "cross_class"); // ручне NULL (клас N) vs C
  assert.equal(r.legacy.legacyMappingRequiresReview, false);
});
test("L2 romania (EU) → legal/legal без документів", () => {
  const r = run({ nationality: "romania" }, []);
  assert.equal(r.overall, "legal");
});
test("L3 africa без документів → unknown/unknown, requiredMissing", () => {
  const r = run({ nationality: "africa" }, []);
  assert.equal(r.stay.status, "unknown"); assert.equal(r.work.status, "unknown");
  assert.deepEqual(r.requiredMissing, ["passport", "stay_basis", "work_basis"]);
  // ані статусу, ані документів → не зголошений (готівка), без review; NULL і oczekuje — одна група
  assert.equal(r.legacy.derivedLegalStatus, "oczekuje"); assert.equal(r.legacy.derivedPayrollClass, "A_cash");
  assert.equal(r.legacy.legacyMismatchKind, "within_class"); assert.equal(r.legacy.legacyMappingRequiresReview, false);
  // старий статус є, документів нема → пропозиції немає (резолвер бере старий блок)
  const withStatus = run({ nationality: "africa", legalStatus: "zus" }, []);
  assert.equal(withStatus.legacy.derivedLegalStatus, null); assert.equal(withStatus.legacy.legacyMismatchKind, "no_proposal");
});

// ── L4–L7: UA, роботодавець ──
// Імпорт HRappka (21.09.2026) приніс status_ukr зі старим кінцем спецустави в expires_at — у панелі
// ця дата не видима й не редагується, тож строк завжди з правила (кейс Hnatiuk 23.10.2026)
test("status_ukr зі збереженою старою expires_at → строк лише з правила global.ukr_status_end", () => {
  const r = run({ employmentStartDate: "2026-08-01" }, [
    doc("status_ukr", { expiresAt: "2026-03-04" }), doc("powiadomienie_ua", { employerCompanyId: 1, submittedAt: "2026-08-03" }),
  ]);
  assert.equal(r.stay.status, "legal"); assert.equal(r.stay.expiresAt, "2027-03-04");
  assert.equal(r.nextExpiry?.date, "2027-03-04");
});

test("L4 UA + status_ukr + powiadomienie на нашу фірму → legal/legal, nextExpiry = глобальна дата UKR", () => {
  const r = run({ employmentStartDate: "2026-08-01" }, [
    doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 1, submittedAt: "2026-08-03" }),
  ]);
  assert.equal(r.stay.status, "legal"); assert.equal(r.stay.expiresAt, "2027-03-04");
  assert.equal(r.work.status, "legal");
  assert.equal(r.nextExpiry?.date, "2027-03-04");
  assert.equal(r.obligations[0]?.satisfied, true); assert.equal(r.obligations[0]?.overdue, false);
  assert.equal(r.legacy.derivedLegalStatus, "powiadomienie");
  assert.equal(r.reviewRequired, false);
});
test("L5 UA + oświadczenie на іншу фірму → work illegal employer_mismatch", () => {
  const r = run({ companyId: 1 }, [doc("status_ukr"), doc("oswiadczenie", { employerCompanyId: 2, expiresAt: "2027-12-31" })]);
  assert.equal(r.work.status, "illegal"); assert.ok(has(r.work, "employer_mismatch"));
  assert.equal(r.stay.status, "legal");
  assert.equal(r.legacy.derivedLegalStatus, null);
});
test("L6 oświadczenie без employer_company_id → work legal + reviewRequired employer_unknown", () => {
  const r = run({}, [doc("status_ukr"), doc("oswiadczenie", { employerCompanyId: null, expiresAt: "2027-12-31" })]);
  assert.equal(r.work.status, "legal"); assert.equal(r.reviewRequired, true); assert.ok(has(r, "employer_unknown"));
});
test("L7/L33 зміна company_id після видачі → mismatch; obligation від employerSince", () => {
  const r = run({ companyId: 2, employerSince: "2026-08-28" }, [doc("status_ukr"), doc("oswiadczenie", { employerCompanyId: 1, expiresAt: "2027-12-31" })]);
  assert.equal(r.work.status, "illegal"); assert.ok(has(r.work, "employer_mismatch"));
  assert.equal(r.obligations[0]?.dueAt, "2026-09-04"); assert.equal(r.obligations[0]?.overdue, false);
});

// ── L8–L9: строки ──
test("L8 student_cert спливає через 10 днів (lead 30) → work expiring", () => {
  const r = run({ nationality: "georgia" }, [doc("trc", { expiresAt: "2027-06-01" }), doc("student_cert", { expiresAt: addDaysStr(TODAY, 10) })]);
  assert.equal(r.work.status, "expiring"); assert.ok(has(r.work, "basis_expiring"));
  assert.equal(r.nextExpiry?.daysLeft, 10);
});
test("L9 student_cert прострочене, інших підстав нема → work illegal basis_expired; stay лишається legal", () => {
  const r = run({ nationality: "georgia" }, [doc("trc", { expiresAt: "2027-06-01" }), doc("student_cert", { expiresAt: "2026-08-01" })]);
  assert.equal(r.work.status, "illegal"); assert.ok(has(r.work, "basis_expired"));
  assert.equal(r.stay.status, "legal"); assert.equal(r.overall, "illegal");
});

// ── L10–L12: справи ──
test("L10 TRC чинна + справа на продовження → stay legal до дати TRC, потім legal за справою (подано вчасно, рішення власника 02.10.2026)", () => {
  const docs = [doc("trc", { expiresAt: "2026-12-31" }), doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: "2026-08-15" })];
  const before = run({ nationality: "georgia" }, docs);
  assert.equal(before.stay.status, "legal"); assert.equal(before.stay.basisDocId, docs[0]!.id);
  const after = computeLegality({ today: "2027-01-15", worker: worker({ nationality: "georgia" }), documents: docs, rules: rules() });
  assert.equal(after.stay.status, "legal"); assert.equal(after.stay.basisDocId, docs[1]!.id);
  assert.ok(has(after.stay, "case_in_progress")); assert.equal(after.stay.expiresAt, null);
});
test("L10b справа подана ПІСЛЯ закінчення TRC → stay pending + review case_filed_late", () => {
  const docs = [doc("trc", { expiresAt: "2026-06-30" }), doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: "2026-08-15" })];
  const r = run({ nationality: "georgia" }, docs);
  assert.equal(r.stay.status, "pending"); assert.equal(r.stay.basisDocId, docs[1]!.id);
  assert.ok(has(r.stay, "case_filed_late")); assert.equal(r.reviewRequired, true);
});
test("L10c попередня TRC записана зі статусом expired → теж рахується: подано після її кінця → pending + case_filed_late", () => {
  const docs = [doc("trc", { status: "expired", expiresAt: "2026-06-30" }), doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: "2026-08-15" })];
  const r = run({ nationality: "georgia" }, docs);
  assert.equal(r.stay.status, "pending"); assert.ok(has(r.stay, "case_filed_late"));
});
test("L10d пізніша коротка підстава не «амністує» несвоєчасне подання: чинність рахується на дату подання", () => {
  // усі дати в минулому: віза вже теж прострочена, тож крок 2 не бере її як чинну підставу сьогодні
  const docs = [doc("trc", { expiresAt: "2025-06-30" }), doc("visa_c", { validFrom: "2025-08-01", expiresAt: "2025-09-30" }), doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: "2025-07-15" })];
  const r = run({ nationality: "georgia" }, docs);
  assert.equal(r.stay.status, "pending"); assert.ok(has(r.stay, "case_filed_late"));
});
test("L10e справа без дати подання при наявній попередній підставі → legal + review case_submitted_unknown; без попередніх документів — legal без review", () => {
  const withPrior = run({ nationality: "georgia" }, [doc("trc", { expiresAt: "2026-06-30" }), doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: null })]);
  assert.equal(withPrior.stay.status, "legal"); assert.ok(has(withPrior.stay, "case_submitted_unknown")); assert.equal(withPrior.reviewRequired, true);
  const alone = run({ nationality: "georgia" }, [doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: null })]);
  assert.equal(alone.stay.status, "legal"); assert.ok(!has(alone.stay, "case_submitted_unknown"));
});
test("L11 справа submitted, до подання не було work-підстави → stay legal, work unknown + review work_during_case_uncertain", () => {
  const r = run({ nationality: "georgia" }, [doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: "2026-08-15" })]);
  assert.equal(r.stay.status, "legal");
  assert.equal(r.work.status, "unknown"); assert.ok(has(r.work, "work_during_case_uncertain")); assert.equal(r.reviewRequired, true);
});
test("L11b справа submitted + oświadczenie, чинне на дату подання, нині прострочене → work pending", () => {
  const r = run({}, [
    doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: "2026-08-15" }),
    doc("oswiadczenie", { employerCompanyId: 1, validFrom: "2024-09-01", expiresAt: "2026-08-31" }),
  ]);
  assert.equal(r.work.status, "pending"); assert.ok(has(r.work, "case_in_progress"));
});
test("L12 decision_negative при чинній TRC → TRC далі підстава", () => {
  const r = run({ nationality: "georgia" }, [doc("trc", { expiresAt: "2027-06-01" }), doc("trc", { caseStatus: "decision_negative", status: "pending", expiresAt: null })]);
  assert.equal(r.stay.status, "legal");
});

// ── L13–L16: evidence і правила ──
test("L13 pending-аплоуд без верифікації → НЕ підстава (D4); з unverifiedCountsAsBasis=true → legal + review", () => {
  const docs = [doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 1, status: "pending", verifiedAt: null })];
  const strict = run({}, docs);
  assert.equal(strict.work.status, "unknown"); assert.ok(has(strict, "evidence_unverified"));
  const lenient = computeLegality({ today: TODAY, worker: worker(), documents: docs, rules: rules({ "defaults.evidence": { conditions: { unverifiedCountsAsBasis: true } } }) });
  assert.equal(lenient.work.status, "legal"); assert.equal(lenient.reviewRequired, true);
});
test("L14 правило без verified_at → reviewRequired rule_unverified", () => {
  const r = computeLegality({ today: TODAY, worker: worker({ nationality: "romania" }), documents: [], rules: rules({ "stay.eu_citizen": { verifiedAt: null } }) });
  assert.equal(r.overall, "legal"); assert.equal(r.reviewRequired, true); assert.ok(has(r, "rule_unverified"));
});
test("L15 два чинних stay-документи → береться пізніший", () => {
  const docs = [doc("visa_d", { expiresAt: "2026-10-01" }), doc("trc", { expiresAt: "2027-06-01" })];
  const r = run({ nationality: "georgia" }, docs);
  assert.equal(r.stay.basisDocId, docs[1]!.id); assert.equal(r.stay.status, "legal");
});
test("L16b гуманітарні підстави: wiza humanitarna BY → stay+work legal без роботодавця; legacy без пропозиції + review", () => {
  const docs = [doc("humanitarian_visa", { validFrom: "2026-01-01", expiresAt: "2027-01-01" })];
  const r = run({ nationality: "belarus" }, docs);
  assert.equal(r.stay.status, "legal"); assert.equal(r.work.status, "legal"); assert.equal(r.work.basisDocId, docs[0]!.id);
  assert.equal(r.legacy.derivedLegalStatus, null); assert.equal(r.legacy.legacyMappingRequiresReview, true);
  const r2 = run({ nationality: "georgia" }, [doc("refugee_status", { expiresAt: "2028-01-01" })]);
  assert.equal(r2.overall, "legal");
  // wiza humanitarna — лише для громадян BY: для UA документ рахується, але з попередженням
  const r3 = run({ nationality: "ukraine" }, [doc("humanitarian_visa", { expiresAt: "2027-01-01" })]);
  assert.ok(has(r3, "doc_nationality_mismatch"));
});
test("L16d «поляк» із TRC/візою: громадянство сумнівне → правило PL не застосовано, nationality_doc_conflict + review, без пропозиції polak", () => {
  // інцидент 28.09.2026: nexo-бекфіл поставив poland іноземним студентам → усе зелене без документів
  const r = run({ nationality: "poland", legalStatus: "student" }, [doc("passport", { expiresAt: "2032-01-01" }), doc("trc", { expiresAt: "2028-09-23" })]);
  assert.ok(has(r, "nationality_doc_conflict")); assert.equal(r.reviewRequired, true);
  assert.notEqual(r.stay.basisRuleCode, "stay.pl_citizen"); assert.notEqual(r.work.basisRuleCode, "stay.pl_citizen");
  assert.notEqual(r.legacy.derivedLegalStatus, "polak");
  assert.ok(!has(r, "doc_nationality_mismatch"), "подокументний дубль не потрібен");
  // лише паспорт (без документів іноземця) — правило PL діє як раніше
  const ok = run({ nationality: "poland" }, [doc("passport", { expiresAt: "2032-01-01" })]);
  assert.equal(ok.stay.basisRuleCode, "stay.pl_citizen"); assert.ok(!has(ok, "nationality_doc_conflict"));
  // громадянин Румунії з TRC — те саме для правила ЄС
  const ro = run({ nationality: "romania" }, [doc("trc", { expiresAt: "2030-01-01" })]);
  assert.ok(has(ro, "nationality_doc_conflict")); assert.notEqual(ro.stay.basisRuleCode, "stay.eu_citizen"); assert.notEqual(ro.legacy.derivedLegalStatus, "polak");
  // ручне підтвердження офісу — правило знову діє, конфлікт стає інфо-приміткою
  const verified = run({ nationality: "poland", nationalityVerified: true }, [doc("trc", { expiresAt: "2028-09-23" })]);
  assert.ok(!has(verified, "nationality_doc_conflict")); assert.ok(has(verified, "nationality_verified"));
  assert.equal(verified.stay.basisRuleCode, "stay.pl_citizen"); assert.equal(verified.legacy.derivedLegalStatus, "polak");
  // dowód osobisty PL із файлом — те саме автоматично (params.by=document)
  const withId = run({ nationality: "poland" }, [doc("trc", { expiresAt: "2028-09-23" }), doc("id_card_pl", { expiresAt: "2030-01-01", hasFile: true })]);
  assert.ok(!has(withId, "nationality_doc_conflict")); assert.equal(withId.stay.basisRuleCode, "stay.pl_citizen");
  assert.equal(withId.reasons.find(r => r.code === "nationality_verified")?.params?.by, "document");
  // dowód без файлу (імпорт) — не знімає сумнів
  const idNoFile = run({ nationality: "poland" }, [doc("trc", { expiresAt: "2028-09-23" }), doc("id_card_pl", { expiresAt: "2030-01-01" })]);
  assert.ok(has(idNoFile, "nationality_doc_conflict"));
  // ревʼю codex 29.09: прострочена TRC — історія, не конфлікт; dowód PL у румуна — не «документ іноземця»
  const expired = run({ nationality: "poland" }, [doc("trc", { expiresAt: "2025-01-01" })]);
  assert.ok(!has(expired, "nationality_doc_conflict")); assert.equal(expired.stay.basisRuleCode, "stay.pl_citizen");
  const roWithPlId = run({ nationality: "romania" }, [doc("id_card_pl", { expiresAt: "2030-01-01" })]);
  assert.ok(!has(roWithPlId, "nationality_doc_conflict")); assert.equal(roWithPlId.stay.basisRuleCode, "stay.eu_citizen");
});
test("L16c правило payroll.status_map перекриває мапу: studentMaxAge, manualOnly, статус документа", () => {
  const mapRule: LegalRuleInput = {
    code: "payroll.status_map", kind: "global", axis: null, effectiveFrom: "2026-01-01", effectiveTo: null, verifiedAt: "2026-09-04T00:00:00Z",
    conditions: { studentMaxAge: 30, statuses: [{ status: "zus", manualOnly: true }], docTypes: [{ typeCode: "diploma", status: "zus" }] },
  };
  const rs = [...rules(), mapRule];
  // 28 років: за дефолтом (26) довідка → zus (повний ZUS), з межею 30 — студент
  const r = computeLegality({ today: TODAY, worker: worker({ nationality: "georgia", birthDate: "1998-01-01", legalStatus: "zus" }), documents: [doc("student_cert", { expiresAt: "2027-02-28" })], rules: rs });
  assert.equal(r.legacy.derivedLegalStatus, "student");
  const def = run({ nationality: "georgia", birthDate: "1998-01-01", legalStatus: "zus" }, [doc("student_cert", { expiresAt: "2027-02-28" })]);
  assert.equal(def.legacy.derivedLegalStatus, "zus"); assert.equal(def.legacy.legacyMismatchKind, "none");
  // zus лише вручну (manualOnly) → студент після 26 без пропозиції
  const over = computeLegality({ today: TODAY, worker: worker({ nationality: "georgia", birthDate: "1990-01-01" }), documents: [doc("student_cert", { expiresAt: "2027-02-28" })], rules: rs });
  assert.equal(over.legacy.derivedLegalStatus, null);
  // zus — лише вручну: zezwolenie_a більше не пропонує zus; diploma перемаплена на zus → теж пропускається
  const z = computeLegality({ today: TODAY, worker: worker({ nationality: "georgia" }), documents: [doc("zezwolenie_a", { employerCompanyId: 1, expiresAt: "2027-06-01" }), doc("diploma")], rules: rs });
  assert.equal(z.legacy.derivedLegalStatus, null);
  // зіпсований JSON у правилі → дефолти, без падіння
  const broken = computeLegality({ today: TODAY, worker: worker({ nationality: "georgia", birthDate: "2005-01-01" }), documents: [doc("student_cert", { expiresAt: "2027-02-28" })], rules: [...rules(), { ...mapRule, conditions: { studentMaxAge: "x", statuses: "no", docTypes: [null] } as any }] });
  assert.equal(broken.legacy.derivedLegalStatus, "student");
});
test("L16e студент після 26 = повний ZUS (рішення власника 12.10.2026, кейс Folaranmi): zus групи C без review; до 26 — student; без дати — student+review", () => {
  const cert = doc("student_cert", { validFrom: "2026-05-01", expiresAt: "2028-09-30" });
  const older = run({ nationality: "georgia", birthDate: "1994-05-12", legalStatus: null }, [doc("passport", { expiresAt: "2027-12-10" }), cert]);
  assert.equal(older.legacy.derivedLegalStatus, "zus"); assert.equal(older.legacy.derivedPayrollClass, "C_registered");
  assert.equal(older.legacy.legacyMappingRequiresReview, false); assert.equal(older.legacy.legacyMismatchKind, "cross_class");
  assert.equal(older.legacy.evidence?.kind, "document"); assert.equal((older.legacy.evidence as any)?.code, "student_cert");
  const young = run({ nationality: "georgia", birthDate: "2003-03-21" }, [cert]);
  assert.equal(young.legacy.derivedLegalStatus, "student"); assert.equal(young.legacy.derivedPayrollClass, "B_student");
  const noBirth = run({ nationality: "georgia", birthDate: null }, [cert]);
  assert.equal(noBirth.legacy.derivedLegalStatus, "student"); assert.equal(noBirth.legacy.legacyMappingRequiresReview, true);
  // сильніша C-підстава (TRC) бере гору за пріоритетом мапи, гроші ті самі
  const withTrc = run({ nationality: "georgia", birthDate: "1994-05-12" }, [cert, doc("trc", { expiresAt: "2027-06-01" })]);
  assert.equal(withTrc.legacy.derivedLegalStatus, "karta_pobytu");
});
// ── вісь «умова» (рішення власника 04.09.2026) ──
// Роботодавці (05.09.2026): фірма 1 = ES, 2 = ESO. AGRAM(5) → ES, SUSHI(7) → мультифірмова, LST(9) → ESO.
const AGRAM: LegalityEmployer = { factoryId: 5, factoryName: "AGRAM", companyId: 1, companyName: "ES", primary: true };
const SUSHI_ESO: LegalityEmployer = { factoryId: 7, factoryName: "SUSHI", companyId: 2, companyName: "ESO", primary: false };
const LST_ESO: LegalityEmployer = { factoryId: 9, factoryName: "LST", companyId: 2, companyName: "ESO", primary: false };
const C = (o: Partial<LegalityContract> & { id: number }): LegalityContract => ({ factoryId: 5, companyId: 1, status: "signed", dateFrom: "2026-01-01", dateTo: null, hasUmowa: true, ...o });
const runC = (w: Partial<LegalityWorker>, contracts: LegalityContract[] | undefined, employers: LegalityEmployer[] = [AGRAM], extra: Partial<LegalityInput> = {}) =>
  computeLegality({ today: TODAY, worker: worker({ nationality: "poland", factoryId: 5, ...w }), documents: [], rules: rules(), contracts, employers, ...extra });
test("C1 без даних про умови (contracts не передано) → вісь unknown, але overall лише за stay/work", () => {
  const r = runC({}, undefined);
  assert.equal(r.contract.status, "unknown"); assert.equal(r.overall, "legal");
});
test("C2 PL-громадянин з підписаною умовою на основну фабрику → усе legal; без умови → illegal + contract_missing з назвою фабрики", () => {
  const ok = runC({}, [C({ id: 1 })]);
  assert.equal(ok.contract.status, "legal"); assert.equal(ok.overall, "legal"); assert.equal(ok.contract.basisDocId, 1);
  const none = runC({}, []);
  assert.equal(none.contract.status, "illegal"); assert.equal(none.overall, "illegal");
  assert.deepEqual(none.reasons.filter(x => x.axis === "contract").map(x => [x.code, x.params?.factory]), [["contract_missing", "AGRAM"]]);
  assert.equal(none.reviewRequired, false, "без умови — червоне, але не «потребує перевірки»");
});
test("C3b оцінка за період (window, сводна місяця): умова 11–21.08 робить серпень legal, хоч на today вже закінчилась", () => {
  const c = [C({ id: 1, dateFrom: "2026-08-11", dateTo: "2026-08-21" })];
  assert.equal(runC({}, c).contract.status, "illegal", "на today — закінчилась");
  const aug = runC({}, c, [AGRAM], { window: { from: "2026-08-01", to: "2026-08-31" } });
  assert.equal(aug.contract.status, "legal"); assert.equal(aug.overall, "legal");
  const sep = runC({}, c, [AGRAM], { window: { from: "2026-09-01", to: "2026-09-30" } });
  assert.equal(sep.contract.status, "illegal", "у вересні умови вже немає");
});
test("C3 умова закінчилась → contract_expired з датою; безстрокова — чинна; спливає за ≤30 дн → expiring", () => {
  const exp = runC({}, [C({ id: 1, dateTo: "2026-08-31" })]);
  assert.equal(exp.contract.status, "illegal"); assert.equal(exp.reasons.find(x => x.code === "contract_expired")?.params?.expiresAt, "2026-08-31");
  assert.equal(runC({}, [C({ id: 2, dateTo: null })]).contract.status, "legal");
  const soon = runC({}, [C({ id: 3, dateTo: "2026-09-20" })]);
  assert.equal(soon.contract.status, "expiring"); assert.equal(soon.contract.expiresAt, "2026-09-20");
});
test("C4 worker_signed → pending (чекає компанії); draft/cancelled/superseded — не умова", () => {
  assert.equal(runC({}, [C({ id: 1, status: "worker_signed" })]).contract.status, "pending");
  for (const s of ["draft", "sent", "cancelled", "superseded", "declined"]) assert.equal(runC({}, [C({ id: 1, status: s })]).contract.status, "illegal", s);
});
test("C5 кілька фабрик: умова потрібна на кожного роботодавця від його фірми; причина по фабриці; фірма умови ≠ фірма роботодавця → contract_wrong_company", () => {
  const r = runC({}, [C({ id: 1 })], [AGRAM, SUSHI_ESO]);
  assert.equal(r.contract.status, "illegal");
  assert.deepEqual(r.reasons.filter(x => x.axis === "contract").map(x => x.params?.factory), ["SUSHI"]);
  const both = runC({}, [C({ id: 1 }), C({ id: 2, factoryId: 7, companyId: 2 })], [AGRAM, SUSHI_ESO]);
  assert.equal(both.contract.status, "legal"); assert.equal(both.contract.basisDocId, 1, "підстава — умова основної фабрики");
  const wrong = runC({}, [C({ id: 1 }), C({ id: 2, factoryId: 7, companyId: 1 })], [AGRAM, SUSHI_ESO]);
  assert.equal(wrong.contract.status, "illegal");
  assert.equal(wrong.reasons.find(x => x.code === "contract_wrong_company")?.params?.company, "ESO");
  // стара умова без фірми — не звіряємо
  assert.equal(runC({}, [C({ id: 1 }), C({ id: 2, factoryId: 7, companyId: null })], [AGRAM, SUSHI_ESO]).contract.status, "legal");
});
test("C6 без фабрики в профілі (порожній список роботодавців) → червоне no_factory; overall тягне", () => {
  const noFactory = runC({ factoryId: null }, [], []);
  assert.equal(noFactory.contract.status, "illegal"); assert.ok(noFactory.reasons.some(x => x.code === "no_factory"));
  assert.equal(noFactory.overall, "illegal");
});
test("C7 зміни в графіку на фабриці поза списком → попередження + review, статус не міняється", () => {
  const r = runC({}, [C({ id: 1 })], [AGRAM], { facts: { scheduleFactories: [{ factoryId: 7, name: "SUSHI" }] } });
  assert.equal(r.contract.status, "legal"); assert.equal(r.reviewRequired, true);
  assert.equal(r.reasons.find(x => x.code === "schedule_outside_factories")?.params?.factory, "SUSHI");
});
test("C8 праця по роботодавцях: UA з powiadomieniem лише на ES, працює в AGRAM(ES) і LST(ESO) → бракує для ESO; на обидві → legal; документ ESO не «на іншу фірму»", () => {
  const ua = { nationality: "ukraine", companyId: 1, factoryId: 5 };
  const docsES = [doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 1, submittedAt: "2026-01-12" })];
  const one = computeLegality({ today: TODAY, worker: worker(ua), documents: docsES, rules: rules(), contracts: [C({ id: 1 }), C({ id: 2, factoryId: 9, companyId: 2 })], employers: [AGRAM, LST_ESO] });
  assert.equal(one.work.status, "illegal");
  assert.equal(one.reasons.find(x => x.code === "work_basis_missing_for_company")?.params?.company, "ESO");
  assert.equal(one.contract.status, "legal");
  const both = computeLegality({ today: TODAY, worker: worker(ua), documents: [...docsES, doc("powiadomienie_ua", { employerCompanyId: 2, submittedAt: "2026-02-01" })], rules: rules(), contracts: [C({ id: 1 }), C({ id: 2, factoryId: 9, companyId: 2 })], employers: [AGRAM, LST_ESO] });
  assert.equal(both.work.status, "legal"); assert.equal(both.overall, "legal");
  assert.ok(!both.reasons.some(x => x.code === "employer_mismatch"), "документ на іншого НАШОГО роботодавця — не mismatch");
  // документ на фірму поза списком роботодавців — як і раніше, employer_mismatch
  const foreign = computeLegality({ today: TODAY, worker: worker(ua), documents: [doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 3 })], rules: rules(), contracts: [C({ id: 1 })], employers: [AGRAM] });
  assert.ok(foreign.reasons.some(x => x.code === "employer_mismatch"));
  // головна фірма профілю не серед роботодавців → попередження
  const stray = computeLegality({ today: TODAY, worker: worker({ ...ua, companyId: 3 }), documents: docsES, rules: rules(), contracts: [C({ id: 1 })], employers: [AGRAM] });
  assert.ok(stray.reasons.some(x => x.code === "main_company_not_employer"));
});
test("L36 (#44) роботодавець з явок/умови поза профілем: окремий обовʼязок powiadomienia зі строком від since; осі умови/праці не чіпає; документ на цю фірму — не mismatch", () => {
  const ua = { nationality: "ukraine", companyId: 1, factoryId: 5, employerSince: "2026-01-05" };
  const AGRAM_P: LegalityEmployer = { ...AGRAM, source: "profile", since: "2026-01-05" };
  const LST_SHIFT: LegalityEmployer = { ...LST_ESO, source: "shift", since: "2026-08-20" };
  const docsES = [doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 1, submittedAt: "2026-01-10" })];
  const r = computeLegality({ today: TODAY, worker: worker(ua), documents: docsES, rules: rules(), contracts: [C({ id: 1 })], employers: [AGRAM_P, LST_SHIFT] });
  const obl = r.obligations.filter(o => o.params?.docCode === "powiadomienie_ua");
  assert.equal(obl.length, 2, "обовʼязок на кожну фірму");
  const eso = obl.find(o => o.params?.companyId === 2)!;
  assert.equal(eso.dueAt, "2026-08-27"); assert.equal(eso.satisfied, false); assert.equal(eso.overdue, true);
  assert.equal(eso.params?.employerSource, "shift"); assert.equal(eso.params?.factoryId, 9); assert.equal(eso.params?.since, "2026-08-20");
  assert.equal(obl.find(o => o.params?.companyId === 1)?.dueAt, "2026-01-12", "основна фірма — як раніше, від employerSince");
  assert.equal(r.contract.status, "legal", "умова на LST не вимагається (роботодавець не з профілю)");
  assert.ok(!has(r, "work_basis_missing_for_company"), "підстава праці по фірмі з явок не блокує");
  assert.ok(!has(r, "contract_missing")); assert.equal(r.work.status, "legal"); assert.equal(r.overall, "legal", "hard:false → лише попередження");
  assert.ok(has(r, "notification_overdue"));
  // документ на ESO закриває її обовʼязок і не є «на іншу фірму»
  const r2 = computeLegality({ today: TODAY, worker: worker(ua), documents: [...docsES, doc("powiadomienie_ua", { employerCompanyId: 2, submittedAt: "2026-08-22" })], rules: rules(), contracts: [C({ id: 1 })], employers: [AGRAM_P, LST_SHIFT] });
  assert.equal(r2.obligations.find(o => o.params?.companyId === 2)?.satisfied, true);
  assert.ok(!has(r2, "employer_mismatch")); assert.ok(!has(r2, "notification_overdue"));
  // роботодавець з умови (source contract) — так само лише обовʼязок; since для основної фірми не раніше employerSince
  const r3 = computeLegality({ today: TODAY, worker: worker(ua), documents: docsES, rules: rules(), contracts: [C({ id: 1 })], employers: [{ ...AGRAM_P, since: "2025-12-01" }, { ...LST_ESO, source: "contract", since: "2026-08-30" }] });
  assert.equal(r3.obligations.find(o => o.params?.companyId === 1)?.dueAt, "2026-01-12");
  assert.equal(r3.obligations.find(o => o.params?.companyId === 2)?.overdue, false, "строк 06.09 ще не минув");
  assert.equal(r3.contract.status, "legal");
  // повернений після звільнення: since до повернення піднімається до дати повернення
  const r4 = computeLegality({ today: TODAY, worker: worker({ ...ua, rehiredAt: "2026-08-25" }), documents: docsES, rules: rules(), contracts: [C({ id: 1 })], employers: [AGRAM_P, LST_SHIFT] });
  assert.equal(r4.obligations.find(o => o.params?.companyId === 2)?.dueAt, "2026-09-01");
});
test("L16 has_expiry тип без дати → legal + review expiry_missing", () => {
  const r = run({ nationality: "georgia" }, [doc("trc", { expiresAt: null })]);
  assert.equal(r.stay.status, "legal"); assert.ok(has(r, "expiry_missing")); assert.equal(r.reviewRequired, true);
});

// ── L17–L18: обов'язок powiadomienia ──
test("L17 UA, 13 днів без powiadomienia, hard:false → obligation overdue, лише warn + review", () => {
  const r = run({ employmentStartDate: "2026-08-20" }, [doc("status_ukr")]);
  assert.equal(r.obligations[0]?.overdue, true);
  assert.ok(has(r, "notification_overdue")); assert.equal(r.reasons.find(x => x.code === "notification_overdue")?.severity, "warn");
  assert.equal(r.work.status, "unknown"); assert.equal(r.reviewRequired, true);
});
test("L18 те саме, hard:true → work illegal (block)", () => {
  const r = computeLegality({
    today: TODAY, worker: worker({ employmentStartDate: "2026-08-20" }), documents: [doc("status_ukr")],
    rules: rules({ "obligation.ua_notification": { conditions: { nationalities: ["ua"], days: 7, docCode: "powiadomienie_ua", hard: true } } }),
  });
  assert.equal(r.work.status, "illegal"); assert.equal(r.reasons.find(x => x.code === "notification_overdue")?.severity, "block");
});
test("L17c повернений після звільнення: powiadomienie з датою до повернення обовʼязок не закриває; без дати — закриває", () => {
  const old = run({ employerSince: "2026-10-02", rehiredAt: "2026-10-02" }, [doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 1, submittedAt: "2026-07-03", validFrom: "2026-07-03" })]);
  assert.equal(old.obligations[0]?.satisfied, false); assert.equal(old.obligations[0]?.dueAt, "2026-10-09");
  const fresh = run({ employerSince: "2026-10-02", rehiredAt: "2026-10-02" }, [doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 1, submittedAt: "2026-10-05", validFrom: "2026-10-05" })]);
  assert.equal(fresh.obligations[0]?.satisfied, true);
  const undated = run({ employerSince: "2026-10-02", rehiredAt: "2026-10-02" }, [doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 1 })]);
  assert.equal(undated.obligations[0]?.satisfied, true);
});
test("L17b працює на іншій підставі (dyplom) → прострочене powiadomienie лише інформаційне", () => {
  const r = run({ employmentStartDate: "2026-08-20" }, [doc("status_ukr"), doc("diploma")]);
  assert.equal(r.work.status, "legal");
});

// ── L19–L21 ──
test("L19 notify_hours 100, годин 120 → payrollHints, ніколи не блок", () => {
  const r = run({ notifyHours: 100 }, [doc("status_ukr")], { facts: { hoursThisMonth: 120 } });
  assert.equal(r.payrollHints.hoursExceedNotify, true); assert.equal(r.payrollHints.notifyHoursWithoutBasis, true);
  assert.notEqual(r.work.status, "illegal");
});
test("L20 overall = найгірший: stay legal + work unknown → unknown", () => {
  const r = run({}, [doc("status_ukr")]);
  assert.equal(r.stay.status, "legal"); assert.equal(r.work.status, "unknown"); assert.equal(r.overall, "unknown");
});
test("L21 межа: expiresAt === today → чинний (expiring, не illegal); завтра → illegal", () => {
  const docs = [doc("trc", { expiresAt: TODAY })];
  assert.equal(run({ nationality: "georgia" }, docs).stay.status, "expiring");
  assert.equal(computeLegality({ today: addDaysStr(TODAY, 1), worker: worker({ nationality: "georgia" }), documents: docs, rules: rules() }).stay.status, "illegal");
});

// ── L22–L32: legacy-адаптер ──
test("L22/L31 ручний zus + TRC → derived karta_pobytu, within_class", () => {
  const r = run({ nationality: "georgia", legalStatus: "zus" }, [doc("trc", { expiresAt: "2027-06-01" })]);
  assert.equal(r.legacy.derivedLegalStatus, "karta_pobytu"); assert.equal(r.legacy.legacyMismatchKind, "within_class");
  assert.equal(r.legacy.legacyMappingRequiresReview, false);
  assert.equal(r.payrollHints.workBasisMissing, true, "TRC без work-документа → підказка");
});
test("L23 ручний oczekuje + справа без підстави → derived oczekuje, kind none, review завжди", () => {
  const r = run({ nationality: "georgia", legalStatus: "oczekuje" }, [doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: "2026-08-15" })]);
  assert.equal(r.legacy.derivedLegalStatus, "oczekuje"); assert.equal(r.legacy.legacyMismatchKind, "none");
  assert.equal(r.legacy.legacyMappingRequiresReview, true); assert.equal(r.legacy.derivedPayrollClass, "A_cash");
});
test("L24 правило з effective_to у минулому ігнорується", () => {
  const r = computeLegality({ today: TODAY, worker: worker({ nationality: "romania" }), documents: [], rules: rules({ "stay.eu_citizen": { effectiveTo: "2020-01-01" } }) });
  assert.equal(r.stay.status, "unknown");
});
test("L25 oświadczenie → powiadomienie (НЕ zus)", () => {
  const r = run({}, [doc("status_ukr"), doc("oswiadczenie", { employerCompanyId: 1, expiresAt: "2027-12-31" })]);
  assert.equal(r.legacy.derivedLegalStatus, "powiadomienie");
});
test("L26 zezwolenie_a → zus", () => {
  const r = run({ nationality: "georgia" }, [doc("trc", { expiresAt: "2027-06-01" }), doc("zezwolenie_a", { employerCompanyId: 1, expiresAt: "2027-06-01" })]);
  assert.equal(r.legacy.derivedLegalStatus, "karta_pobytu", "TRC + zezwolenie_a — обидві C: за пріоритетом мапи karta_pobytu (#3) сильніша за zus (#4)");
  assert.equal(r.legacy.legacyMappingRequiresReview, false);
  const only = run({ nationality: "georgia" }, [doc("zezwolenie_a", { employerCompanyId: 1, expiresAt: "2027-06-01" })]);
  assert.equal(only.legacy.derivedLegalStatus, "zus");
});
test("L27 rezydent_ue → null + review, клас C", () => {
  const r = run({ nationality: "georgia" }, [doc("rezydent_ue", { expiresAt: "2030-01-01" })]);
  assert.equal(r.overall, "legal");
  assert.equal(r.legacy.derivedLegalStatus, null); assert.equal(r.legacy.legacyMappingRequiresReview, true);
  assert.equal(r.legacy.derivedPayrollClass, "C_registered");
});
test("L28 лише status_ukr → null + review", () => {
  const r = run({}, [doc("status_ukr")]);
  assert.equal(r.legacy.derivedLegalStatus, null); assert.equal(r.legacy.legacyMappingRequiresReview, true);
});
test("L29 student_cert: до 26 → student сильніший за C (усе на konto); після 26 — не впливає; без дати народження — review", () => {
  const docs = () => [doc("trc", { expiresAt: "2027-06-01" }), doc("student_cert", { expiresAt: "2027-02-28" })];
  const young = run({ nationality: "georgia", legalStatus: "zus", birthDate: "2005-03-03" }, docs());
  assert.equal(young.legacy.derivedLegalStatus, "student"); assert.equal(young.legacy.derivedPayrollClass, "B_student");
  assert.equal(young.legacy.legacyMappingRequiresReview, false); assert.equal(young.legacy.legacyMismatchKind, "cross_class");
  const old = run({ nationality: "georgia", legalStatus: "zus" }, docs()); // 1990 → ≥26: довідка на виплати не впливає
  assert.equal(old.legacy.derivedLegalStatus, "karta_pobytu"); assert.equal(old.legacy.derivedPayrollClass, "C_registered");
  const noBirth = run({ nationality: "georgia", legalStatus: "zus", birthDate: null }, [doc("student_cert", { expiresAt: "2027-02-28" })]);
  assert.equal(noBirth.legacy.derivedLegalStatus, "student"); assert.equal(noBirth.legacy.legacyMappingRequiresReview, true);
  const only = run({ nationality: "georgia", legalStatus: "zus", birthDate: "2005-03-03" }, [doc("student_cert", { expiresAt: "2027-02-28" })]);
  assert.equal(only.legacy.derivedLegalStatus, "student"); assert.equal(only.legacy.derivedPayrollClass, "B_student");
  assert.equal(only.legacy.legacyMappingRequiresReview, false); assert.equal(only.legacy.legacyMismatchKind, "cross_class");
});
test("L30 work pending без підстави, ручний zus → oczekuje, review, cross_class", () => {
  const r = run({ nationality: "georgia", legalStatus: "zus" }, [doc("stay_case_certificate", { caseStatus: "submitted", submittedAt: "2026-08-15" })]);
  assert.equal(r.legacy.derivedLegalStatus, "oczekuje"); assert.equal(r.legacy.legacyMismatchKind, "cross_class");
  assert.equal(r.legacy.legacyMappingRequiresReview, true);
});
test("L32 TRC + diploma (два C) → karta_pobytu за пріоритетом; ручний zus → within_class, ручний NULL → cross_class", () => {
  const docs = [doc("trc", { expiresAt: "2027-06-01" }), doc("diploma")];
  const r = run({ nationality: "georgia", legalStatus: "zus" }, docs);
  assert.equal(r.legacy.derivedLegalStatus, "karta_pobytu"); assert.equal(r.legacy.legacyMismatchKind, "within_class");
  assert.equal(run({ nationality: "georgia", legalStatus: "karta_pobytu" }, docs).legacy.legacyMismatchKind, "none");
  assert.equal(run({ nationality: "georgia", legalStatus: null }, docs).legacy.legacyMismatchKind, "cross_class");
});

// ── L34–L35: кілька фірм ──
test("L34 present документи на дві наші фірми → employer_ambiguous + review, але не illegal", () => {
  const r = run({ companyId: 1 }, [
    doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 1 }), doc("powiadomienie_ua", { employerCompanyId: 2 }),
  ]);
  assert.equal(r.work.status, "legal"); assert.ok(has(r, "employer_ambiguous")); assert.equal(r.reviewRequired, true);
});
test("L35 employer-незалежна підстава (stały pobyt) не реагує на зміну фірми", () => {
  const r = run({ nationality: "georgia", companyId: 2, employerSince: "2026-08-28" }, [doc("karta_stalego_pobytu", { expiresAt: "2035-01-01" })]);
  assert.equal(r.stay.status, "legal"); assert.equal(r.work.status, "legal"); assert.equal(r.legacy.derivedLegalStatus, "staly_pobyt");
});
test("payrollHints.studentByProfile дзеркалить stud26Of; studentCertMissingOrExpired", () => {
  const r = run({ legalStatus: "student", birthDate: "2003-01-01" }, [doc("status_ukr")]);
  assert.equal(r.payrollHints.studentByProfile, true); assert.equal(r.payrollHints.studentCertMissingOrExpired, true);
  const old = run({ isStudent: true, birthDate: "1990-01-01" }, [doc("status_ukr"), doc("student_cert", { expiresAt: "2027-02-28" })]);
  assert.equal(old.payrollHints.studentByProfile, false); assert.equal(old.payrollHints.studentCertMissingOrExpired, false);
});
test("громадянство з паспорта: профіль порожній → info; профіль ≠ паспорт → nationality_conflict + review", () => {
  const fromPassport = run({ nationality: "poland" }, [], { facts: { passportNationality: "poland", nationalityFromPassport: true } });
  assert.equal(fromPassport.overall, "legal"); assert.ok(has(fromPassport, "nationality_from_passport")); assert.equal(fromPassport.reviewRequired, false);
  const conflict = run({ nationality: "ukraine" }, [doc("status_ukr")], { facts: { passportNationality: "poland" } });
  assert.ok(has(conflict, "nationality_conflict")); assert.equal(conflict.reviewRequired, true);
  assert.equal(conflict.stay.status, "legal", "рахуємо за профілем, не за паспортом — конфлікт лише підсвічуємо");
});

test("nationality невідома → причина + вимоги застосовуються; без жодного документа reviewRequired=false (немає даних ≠ потребує перевірки)", () => {
  const r = run({ nationality: null }, []);
  assert.ok(has(r, "nationality_unknown")); assert.equal(r.reviewRequired, false);
  assert.ok(r.requiredMissing.includes("stay_basis"));
  const withDoc = run({ nationality: null }, [doc("trc", { expiresAt: "2027-06-01" })]);
  assert.equal(withDoc.reviewRequired, true, "є документ → невідоме громадянство вже треба перевірити");
});

test("L40 диплом: дата закінчення студій обрізає студента й дає працю з цієї дати; без дати — review", () => {
  const base = { nationality: "georgia", legalStatus: "zus", birthDate: "2005-03-03" } as const;
  const stud = () => doc("student_cert", { validFrom: "2025-10-01", expiresAt: "2027-02-28", verifiedAt: "2026-08-01T00:00:00Z" });
  // диплом у минулому → з його дати не студент: група C «dyplom», довідка не рахується
  const past = run(base, [stud(), doc("diploma", { issuedAt: "2026-07-15" })]);
  assert.equal(past.legacy.derivedLegalStatus, "dyplom"); assert.equal(past.legacy.derivedPayrollClass, "C_registered");
  // з TRC — сильніша C-підстава (precedence karta_pobytu > dyplom), але головне: не студент
  const withTrc = run(base, [doc("trc", { expiresAt: "2027-06-01" }), stud(), doc("diploma", { issuedAt: "2026-07-15" })]);
  assert.equal(withTrc.legacy.derivedPayrollClass, "C_registered"); assert.notEqual(withTrc.legacy.derivedLegalStatus, "student");
  assert.equal(past.work.status, "legal"); assert.ok(!has(past.work, "diploma_date_missing"));
  // диплом у майбутньому → ще студент; диплом ще не чинний (not_yet_valid), праця тримається на довідці
  const future = run(base, [stud(), doc("diploma", { issuedAt: "2026-10-15" })]);
  assert.equal(future.legacy.derivedLegalStatus, "student"); assert.ok(has(future.work, "not_yet_valid"));
  // диплом без дати → безстроково як раніше, але review; студента не обрізає
  const nodate = run(base, [stud(), doc("diploma")]);
  assert.equal(nodate.legacy.derivedLegalStatus, "student"); assert.ok(has(nodate.work, "diploma_date_missing")); assert.equal(nodate.reviewRequired, true);
  // диплом з датою, довідки немає → dyplom, без review
  const only = run(base, [doc("diploma", { issuedAt: "2026-07-15" })]);
  assert.equal(only.legacy.derivedLegalStatus, "dyplom"); assert.equal(only.work.status, "legal"); assert.equal(only.reviewRequired, false);
});

// ── #74/#76 (10.12.2026): powiadomienie не потрібне ──
test("студент денних студій (student_cert stationary, чинне) → обовʼязок powiadomienia виконано, exempt; заочне/прострочене — ні", () => {
  const ua = { employmentStartDate: "2026-08-01" };
  const st = run(ua, [doc("status_ukr"), doc("student_cert", { expiresAt: "2027-03-31", grantsWork: true })]);
  assert.equal(st.obligations[0]?.satisfied, true); assert.equal(st.obligations[0]?.overdue, false);
  assert.equal(st.obligations[0]?.params?.exempt, "student_stationary");
  assert.ok(!has(st, "notification_overdue"));
  const zaoczne = run(ua, [doc("status_ukr"), doc("student_cert", { expiresAt: "2027-03-31", grantsWork: false })]);
  assert.equal(zaoczne.obligations[0]?.satisfied, false, "заочне право на працю не дає — powiadomienie потрібне");
  const expired = run(ua, [doc("status_ukr"), doc("student_cert", { expiresAt: "2026-08-31", grantsWork: true })]);
  assert.equal(expired.obligations[0]?.satisfied, false);
});
test("«не потрібно» офісу (uaSkips): по фірмі закриває лише її обовʼязок, без фірми — усі; документ сильніший", () => {
  const emps: LegalityEmployer[] = [AGRAM, SUSHI_ESO];
  const base = { employmentStartDate: "2026-08-01" };
  const both = run(base, [doc("status_ukr")], { employers: emps, uaSkips: [{ companyId: 2, reason: "не працював на ESO" }] });
  const by = (cid: number) => both.obligations.find(o => o.params?.companyId === cid);
  assert.equal(by(2)?.satisfied, true); assert.deepEqual((by(2)?.params?.skipped as any)?.reason, "не працював на ESO");
  assert.equal(by(1)?.satisfied, false, "інша фірма — далі потрібне");
  const all = run(base, [doc("status_ukr")], { employers: emps, uaSkips: [{ companyId: null, reason: "x" }] });
  assert.ok(all.obligations.every(o => o.satisfied));
  const withDoc = run(base, [doc("status_ukr"), doc("powiadomienie_ua", { employerCompanyId: 1, submittedAt: "2026-08-03" })], { employers: [AGRAM], uaSkips: [{ companyId: null, reason: "x" }] });
  assert.equal(withDoc.obligations[0]?.params?.skipped, undefined, "поданий документ — підстава, не зняття");
});
