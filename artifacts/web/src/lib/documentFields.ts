// Типоспецифічні поля документів працівника (профіль → «Документи»). Кожен тип
// каталогу легалізації (document_types.code, services/legalizationCatalog.ts)
// має власний набір полів модалки замість одного спільного блоку «Легалізація»
// (відгук власника 03.09.2026: «у кожного документа свої специфічні дані»).
import type { DocumentType, WorkerFieldKey } from "./api";
import { STAY_ARTICLE_OPTIONS } from "./stayArticles";

export type DocFieldKey =
  | "number" | "validFrom" | "expiresAt" | "issuedAt" | "issuer"
  | "employerCompanyId" | "caseStatus" | "submittedAt" | "caseNumber" | "decisionAt"
  | "laborMarketAccess" | "studyMode" | "purpose" | "article"
  // powiadomienie_ua (attrs, 14.10.2026) — ті самі ключі, що пише робот praca.gov.pl (services/pracaGov/confirm.ts)
  | "factory" | "dateFromActual" | "hoursPerMonth" | "hourlyRate" | "position" | "kzis";

export interface DocFieldOption { value: string; label: string }

export interface DocField {
  key: DocFieldKey;
  label: string;
  required?: boolean;
  kind: "text" | "date" | "number" | "company" | "caseStatus" | "boolean" | "select";
  hint?: string;
  options?: DocFieldOption[]; // лише для kind: "select"
  // "ukrEnd" — значення читається з LegalizationGlobals.ukrStatusEnd, поле read-only й НЕ шлеться на сервер;
  // "plus730" — якщо порожнє, підставляється validFrom + 730 днів при зміні validFrom (oświadczenie).
  auto?: "ukrEnd" | "plus730";
  // поле з LEGAL_FIELD_KEYS, яке тут НЕ legal (йде звичайним збереженням документа, без cap legalization)
  open?: boolean;
  // issuer = навчальний заклад: поле з довідником вузів RAD-on (#86, components/SchoolInput.tsx) → attrs.schoolUuid
  school?: boolean;
}

const F = (key: DocFieldKey, label: string, kind: DocField["kind"], o: Partial<DocField> = {}): DocField => ({ key, label, kind, ...o });

export const TRC_PURPOSE_OPTIONS: DocFieldOption[] = [
  { value: "work", label: "Праця" },
  { value: "study", label: "Навчання" },
  { value: "family", label: "Возз'єднання сім'ї" },
  { value: "business", label: "Бізнес" },
  { value: "other", label: "Інше" },
];

// код типу → поля модалки, у порядку показу. Дзеркалить DOCUMENT_TYPE_SEED
// (services/legalizationCatalog.ts) — лише ті коди, де є специфічні поля.
// Мінімальний набір (відгук власника 03.09.2026: «пододавав дані, яких я не
// просив» — номер oświadczenia і подібні поля прибрані, лишились строки/справа/
// роботодавець там, де вони справді потрібні).
export const DOC_FIELD_SPEC: Record<string, DocField[]> = {
  passport: [
    F("expiresAt", "Дійсний до", "date", { required: true }),
    F("number", "Номер", "text"),
  ],
  // скан підтвердження надання PESEL (15.10.2026): номер іде в профіль, якщо там ще порожньо
  pesel: [
    F("number", "Numer PESEL", "text", { required: true, hint: "11 цифр — запишеться в профіль працівника, якщо там PESEL ще немає" }),
  ],
  id_card_pl: [
    F("expiresAt", "Дійсний до", "date", { required: true }),
  ],
  id_card_eu: [
    F("expiresAt", "Дійсний до", "date", { required: true }),
  ],
  visa_d: [
    F("validFrom", "Від", "date", { required: true }),
    F("expiresAt", "До", "date", { required: true }),
  ],
  visa_c: [
    F("validFrom", "Від", "date", { required: true }),
    F("expiresAt", "До", "date", { required: true }),
  ],
  visa_free: [
    F("expiresAt", "До (90/180)", "date", { required: true }),
  ],
  trc: [
    F("expiresAt", "Дійсна до", "date", { required: true }),
    F("laborMarketAccess", "Z dostępem do rynku pracy — дає й право на працю", "boolean"),
    // стаття decyzji (20.09.2026, lib/stayArticles.ts): мета підставляється зі статті, довідник каже, чи дає працю
    F("article", "Podstawa — стаття decyzji", "select", { options: STAY_ARTICLE_OPTIONS, hint: "Мета перебування підставиться сама; підказка під полем — що стаття дає для праці" }),
    // для статей з привʼязкою до роботодавця (114/126/127/139a) движок вимагає фірму з decyzji
    F("employerCompanyId", "Роботодавець з decyzji (для art. 114/126/127/139a)", "company"),
    // мета перебування — з decyzji (на карті не друкується), інформаційно + для задач офісу
    F("purpose", "Мета перебування (з decyzji)", "select", { options: TRC_PURPOSE_OPTIONS }),
  ],
  // скан decyzji o zezwoleniu na pobyt (15.10.2026) — окремо від карти; як TRC: стаття decyzji каже,
  // чи дає працю, для 114/126/127/139a — роботодавець з decyzji
  decyzja_pobyt: [
    F("validFrom", "Від", "date", { required: true }),
    F("expiresAt", "До", "date", { required: true }),
    F("decisionAt", "Дата decyzji", "date"),
    F("article", "Podstawa — стаття decyzji", "select", { options: STAY_ARTICLE_OPTIONS, hint: "Мета перебування підставиться сама; підказка під полем — що стаття дає для праці" }),
    F("laborMarketAccess", "Z dostępem do rynku pracy — дає й право на працю", "boolean"),
    F("employerCompanyId", "Роботодавець з decyzji (для art. 114/126/127/139a)", "company"),
    F("purpose", "Мета перебування (з decyzji)", "select", { options: TRC_PURPOSE_OPTIONS }),
  ],
  zezwolenie_jednolite: [
    F("employerCompanyId", "Роботодавець", "company", { required: true }),
    F("expiresAt", "Дійсний до", "date", { required: true }),
  ],
  karta_stalego_pobytu: [
    F("expiresAt", "Карта дійсна до", "date", { required: true }),
  ],
  rezydent_ue: [
    F("expiresAt", "Карта дійсна до", "date", { required: true }),
  ],
  // гуманітарні підстави — побут + праця без zezwolenia, лише строк дії
  humanitarian_visa: [
    F("validFrom", "Від", "date", { required: true }),
    F("expiresAt", "До", "date", { required: true }),
  ],
  refugee_status: [F("expiresAt", "Карта дійсна до", "date", { required: true })],
  subsidiary_protection: [F("expiresAt", "Карта дійсна до", "date", { required: true })],
  humanitarian_stay: [F("expiresAt", "Карта дійсна до", "date", { required: true })],
  tolerated_stay: [F("expiresAt", "Карта дійсна до", "date", { required: true })],
  eu_family_member_card: [F("expiresAt", "Карта дійсна до", "date", { required: true })],
  stay_case_certificate: [
    F("submittedAt", "Подано", "date", { required: true }),
    F("caseStatus", "Статус справи", "caseStatus", { required: true }),
  ],
  status_ukr: [
    F("expiresAt", "Дійсний до", "date", { auto: "ukrEnd", hint: "дата з правила global.ukr_status_end" }),
  ],
  karta_polaka: [
    F("expiresAt", "Дійсний до", "date", { required: true }),
  ],
  oswiadczenie: [
    F("issuer", "PUP", "text", { required: true }),
    F("employerCompanyId", "Роботодавець", "company", { required: true }),
    F("validFrom", "Від", "date", { required: true }),
    F("expiresAt", "До", "date", { required: true, auto: "plus730" }),
  ],
  zezwolenie_a: [
    F("employerCompanyId", "Роботодавець", "company", { required: true }),
    F("validFrom", "Чинний з", "date", { required: true }),
    F("expiresAt", "Дійсний до", "date", { required: true }),
  ],
  // Ті самі дані, що робот бере з подачі (фірма, фабрика, дати, години, ставка, посада) — щоб ручне
  // завантаження потвердження мало той самий набір у профілі (прохання власника 14.10.2026).
  powiadomienie_ua: [
    F("employerCompanyId", "Роботодавець", "company", { required: true }),
    F("factory", "Фабрика", "text"),
    F("validFrom", "Праця від", "date", { required: true }),
    F("expiresAt", "Праця до", "date"),
    F("dateFromActual", "Фактичний перший день", "date", { hint: "якщо повідомлення подано пізніше за 7-денний строк — реальна дата початку" }),
    F("hoursPerMonth", "Годин на місяць", "number"),
    F("hourlyRate", "Ставка, zł/год", "text"),
    F("position", "Посада у формі (stanowisko)", "text"),
    F("kzis", "Код KZiS", "text"),
    F("number", "Nr potwierdzenia", "text"),
  ],
  student_cert: [
    // Тип навчання — зберігається в attrs.studyMode (як laborMarketAccess у TRC):
    // лише стаціонар університету дає право на працю без zezwolenia, решта форм —
    // студентська ставка за прапорцем у профілі (відгук власника 03.09.2026).
    F("studyMode", "Тип навчання", "select", {
      required: true,
      options: [
        { value: "stationary", label: "Стаціонар (університет) — дає право на працю без zezwolenia" },
        { value: "part_time", label: "Заочно/вечірньо (університет) — лише ставка студента" },
        { value: "school", label: "Школа / policealna — лише ставка студента" },
      ],
      hint: "Право на працю без zezwolenia дає лише стаціонар університету; інші форми — студентська ставка (до 26 років) за прапорцем у профілі",
    }),
    F("issuer", "Навчальний заклад", "text", { required: true, school: true }),
    F("validFrom", "З", "date", { required: true }),
    F("expiresAt", "До", "date", { required: true }),
  ],
  diploma: [
    F("issuer", "Навчальний заклад", "text", { required: true, school: true }),
    // data ukończenia studiów: з неї право на працю і кінець студентства (довідка студента далі не рахується)
    F("issuedAt", "Дата закінчення студій", "date", { required: true, open: true, hint: "З цієї дати людина вже не студент для виплат; право на працю за дипломом — теж від неї" }),
  ],
  medical_exam: [
    F("issuedAt", "Дата badań", "date", { required: true }),
    F("expiresAt", "Дійсні до", "date", { required: true }),
  ],
  sanepid: [
    F("expiresAt", "Дійсна до", "date", { required: true }),
  ],
  bhp: [
    F("issuedAt", "Дата шкільонного", "date", { required: true }),
  ],
  // ZWUA — подія, не строк дії: дата, якою людину виреєстровано з ZUS (відгук 01.10.2026);
  // по фірмі-платнику (28.10.2026) — людина на двох фірмах має два документи
  zus_zwua: [
    F("issuedAt", "Дата виреєстрування з ZUS", "date", { required: true, open: true }),
    F("employerCompanyId", "Роботодавець (фірма, з якої виреєстровано)", "company", { required: true, open: true, hint: "ZWUA подає конкретна фірма-платник" }),
  ],
  // ZUA/ZZA — зголошення до ZUS: не «дійсний до», а дата зголошення; чинне, поки нема ZWUA
  // (відгук 28.10.2026); по фірмі-платнику
  zus_zua: [
    F("issuedAt", "Дата зголошення до ZUS", "date", { required: true, open: true }),
    F("employerCompanyId", "Роботодавець (фірма, що зголосила)", "company", { required: true, open: true, hint: "ZUA подає конкретна фірма-платник; чинне до ZWUA цієї фірми" }),
  ],
  zus_zza: [
    F("issuedAt", "Дата зголошення до ZUS", "date", { required: true, open: true }),
    F("employerCompanyId", "Роботодавець (фірма, що зголосила)", "company", { required: true, open: true, hint: "ZZA подає конкретна фірма-платник" }),
  ],
  other: [
    F("expiresAt", "Дійсний до", "date"),
  ],
};

// Дефолт для кастомних типів (без code або невідомий у каталозі) — назва вже
// редагується окремим полем «Назва» в модалці (поза цим списком).
const DEFAULT_FIELDS: DocField[] = [
  F("expiresAt", "Дійсний до", "date"),
];

// Дані, які працівник вписує САМ при завантаженні на /docs/:token (11.10.2026) — дзеркало
// WORKER_FIELD_KEYS у api-server/services/workerDocuments.ts; склад на тип — document_types.worker_fields
// (Налаштування → Документи). Підписи — укр-ключі i18n; сторінка працівника має свої 5 мов.
export const WORKER_FIELD_KEYS: WorkerFieldKey[] = ["number", "validFrom", "issuedAt", "expiresAt", "issuer"];
export const WORKER_FIELD_LABEL: Record<WorkerFieldKey, string> = {
  number: "номер", validFrom: "дійсний з", issuedAt: "дата видачі", expiresAt: "дійсний до", issuer: "ким виданий",
};

export function fieldsFor(type: DocumentType | null): DocField[] {
  if (!type?.code) return DEFAULT_FIELDS;
  return DOC_FIELD_SPEC[type.code] ?? DEFAULT_FIELDS;
}

// ── Громадянство ↔ тип документа ────────────────────────────────────────────
// document_types.applies_to_nationalities містить або прямі коди країн
// (lib/nationality.tsx), або групи ua/eu/non_eu (як у services/legalizationCatalog.ts
// та lib/legality.ts NAT_GROUP_LABEL). EU-група — рішення 02.09.2026: poland|romania|eu_other.
const EU_NATIONALITIES = new Set(["poland", "romania", "eu_other"]);

export const isEuNationality = (nationality?: string | null): boolean => !!nationality && EU_NATIONALITIES.has(nationality);

function matchesGroup(nationality: string | null | undefined, group: string): boolean {
  if (group === "eu") return isEuNationality(nationality);
  if (group === "ua") return nationality === "ukraine";
  if (group === "non_eu") return !!nationality && !isEuNationality(nationality);
  return nationality === group; // прямий код країни
}

// Чи підходить тип документа громадянству працівника. null nationality або
// порожній appliesToNationalities → підходить усім.
export function typeMatchesNationality(type: DocumentType, nationality: string | null | undefined): boolean {
  if (!nationality) return true;
  if (!type.appliesToNationalities?.length) return true;
  return type.appliesToNationalities.some(g => matchesGroup(nationality, g));
}
