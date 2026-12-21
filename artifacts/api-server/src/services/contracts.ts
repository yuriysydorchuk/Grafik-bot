// Генерація пакетів документів (умова + додатки) — §4/§12 плану
// worker-docs-signing. Рушій: HTML {%Плейсхолдер%} (реальний формат шаблонів
// з архіву HrAppka, план Додаток A) → headless Chrome (Puppeteer) → PDF.
// Підпис/печатка НЕ малюються поверх координат — це повторний рендер того
// самого HTML з підставленим <img> у місце `{%Podpis odręczny ...%}`, оскільки
// сам шаблон уже описує, де саме виглядає підпис (порожній dashed-box у CSS).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import puppeteer, { type Browser } from "puppeteer";
import {
  db, workersTable, factoriesTable, companiesTable, positionsTable, factoryPositionsTable, workerQuestionnairesTable, workerFactoriesTable,
  contractsTable, documentTemplatesTable, contractFilesTable, signatureEventsTable, type Contract, type DocumentTemplate,
} from "@workspace/db";
import { KSIEG_STD_BRUTTO } from "./svodni";
import { UPLOADS_ROOT, CONTRACTS_DIR, SIGNATURES_DIR, makeStoredName } from "../lib/uploads";
import { logger } from "../lib/logger";
import { warsawDateStr } from "../bot/time";
import { taxOfficeAddressOf } from "../lib/taxOfficeAddresses";
import { fmtIban } from "../lib/iban";
import { countryNamePl, citizenshipZus } from "../lib/countries";
import { positionForFactory, contractPositionChoice } from "./workerPositions";
import { houseWithFlat } from "../lib/questionnaireRules";

export type Lang = "pl" | "en" | "es" | "ru" | "uk";
const LANGS: Lang[] = ["pl", "en", "es", "ru", "uk"];
export function asLang(v: string | null | undefined): Lang {
  return (LANGS as string[]).includes(v ?? "") ? (v as Lang) : "pl";
}
// Мова документів пакета фіксується при генерації (08.12.2026): офіс обирає її в модалці «Згенерувати
// документи» (типово — мова бота працівника), і всі наступні перерендери (дати, підпис працівника,
// печатка фірми) йдуть тією самою мовою. Раніше мова щоразу бралась з профілю: без мови бота умова
// виходила польською без вибору, а зміна мови бота між генерацією й підписом міняла мову документа.
// Пакети без маркера (до 08.12.2026) — як раніше, за мовою бота.
export const DATA_LANG = "_lang";
// Дата укладення, яку офіс вписав або яку підставила генерація (#80, 10.12.2026): без маркера перерахунок
// чернетки ставив би знову «сьогодні». Правило: дата укладення не пізніша за початок праці в умові.
export const DATA_CONCLUDED = "_concludedAt";
function keepConcluded(data: Record<string, string>, marker: string | null, from: string | null): Record<string, string> {
  let c = marker ?? data["Data zawarcia umowy"] ?? null;
  const clamped = !!(c && from && c > from);
  if (clamped) c = from;
  if (!c) return data;
  return { ...data, "Data zawarcia umowy": c, ...(marker || clamped ? { [DATA_CONCLUDED]: c } : {}) };
}
export function contractLang(data: unknown, workerLanguage: string | null | undefined): Lang {
  const v = (data as Record<string, unknown> | null)?.[DATA_LANG];
  return typeof v === "string" && (LANGS as string[]).includes(v) ? (v as Lang) : asLang(workerLanguage);
}

// ── Плейсхолдери ─────────────────────────────────────────────────────────────
// {%Ключ%} або {%Ключ модифікатор%} — модифікатор завжди останній «токен»:
// data:(d.m.Y) | format:tak_nie | format:iban | język:en|es|ru|uk
const PLACEHOLDER_RE = /\{%([^%]+)%\}/g;
const MODIFIER_RE = /^(data:|format:|język:)/;
const COMPANY_SIG_RE = /podpis.*pracodawc|piecz[eę]ć/i;
// Подієві документи: генеруються ланцюжками (звільнення — świadectwo/wypowiedzenie, кінець
// умови — zaświadczenie), НЕ входять в автонабір «Згенерувати документи».
// aneks_stawka — аннекс продовження з новою ставкою (кампанія продовження умов, #91, 15.12.2026)
export const EVENT_KINDS = new Set(["swiadectwo", "zaswiadczenie", "wypowiedzenie", "wypowiedzenie_firma", "aneks", "aneks_stawka", "zcna"]);
// Маркери в contracts.data (снапшот плейсхолдерів): підкреслення = службові, не для шаблонів.
export const DATA_AUTO_FINALIZE = "_autoFinalize"; // "1" → після підпису працівника компанія підписує автоматично
export const DATA_SOURCE_CONTRACT = "_forContractId"; // id умови, до якої згенеровано подієвий документ
export const DATA_EXTENDS_CONTRACT = "_extendsContractId"; // аннекс: id умови, чий date_to подовжується після підпису
export const DATA_RENEWS_CONTRACT = "_renewsContractId"; // нова умова з кампанії продовження (#91): id умови-скана, яку вона продовжує
const WORKER_SIG_RE = /podpis.*pracownik/i;
// Підпис керівника в «Karta szkolenia BHP» (клітинка «podpis kierownika komórki organizacyjnej», зголошення
// #30/#8, рішення власника 04.12.2026 — лише в BHP): одне зображення на всі фірми,
// uploads/company/bhp-supervisor.png (фолбек BHP_SUPERVISOR_SIGNATURE_PNG). Ставиться разом з печаткою фірми —
// при фінальному підписі пакета; без файла клітинка лишається порожньою, статус не блокується.
const SUPERVISOR_SIG_RE = /podpis.*kierownik/i;
const isSignatureKey = (key: string) => WORKER_SIG_RE.test(key) || COMPANY_SIG_RE.test(key) || SUPERVISOR_SIG_RE.test(key);

export function parsePlaceholder(raw: string): { key: string; modifier: string | null } {
  const trimmed = raw.trim();
  const parts = trimmed.split(/\s+/);
  const last = parts[parts.length - 1]!;
  if (parts.length > 1 && MODIFIER_RE.test(last)) return { key: parts.slice(0, -1).join(" "), modifier: last };
  return { key: trimmed, modifier: null };
}

// Усі базові ключі (без модифікаторів), що реально трапляються в HTML — для
// перевірки повноти даних (missingFields) і для палітри редактора шаблонів.
export function extractPlaceholderKeys(html: string): string[] {
  const keys = new Set<string>();
  for (const m of html.matchAll(PLACEHOLDER_RE)) keys.add(parsePlaceholder(m[1]!).key);
  return [...keys];
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function formatPolishDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

function formatValue(raw: string | undefined, modifier: string | null): string {
  const v = raw ?? "";
  if (!v) return "";
  if (modifier?.startsWith("data:")) return escapeHtml(formatPolishDate(v));
  if (modifier === "format:tak_nie") return v === "true" || v === "Tak" ? "Tak" : "Nie";
  if (modifier === "format:iban") return escapeHtml(fmtIban(v)); // «61 1090 1014 …» / «PL61 1090 …» (lib/iban.ts)
  if (modifier === "format:html") return v; // готовий HTML (таблиця членів родини ZCNA) — джерело лише наш код, не введення користувача
  return escapeHtml(v);
}

// Шаблони (архів HrAppka) обгортають {%Podpis...%} у dashed-рамку з сірим
// тлом (width/height + border: 1px dashed + background-color) — зручний
// плейсхолдер "постав підпис тут" в unsigned-прев'ю, але після РЕАЛЬНОГО
// підпису той самий dashed-бокс лишався навколо чорнила й виглядав як
// незаповнена форма (власник 03.09.2026). Знімаємо border/background САМЕ
// на боксі, куди підставляється реальне зображення — порожні боксі (ще не
// підписано) лишаються як є.
const SIG_BOX_RE = /<div\s+style="([^"]*)"([^>]*)>\s*\{%([^%]+)%\}\s*<\/div>/g;

// Підставляє дані в тіло шаблону. Підписи — окремий шлях (raw <img>, не
// екранується): opts.workerSignatureDataUrl / opts.companyStampDataUrl.
export function substitutePlaceholders(
  html: string, data: Record<string, string>,
  opts: { workerSignatureDataUrl?: string; companyStampDataUrl?: string; supervisorSignatureDataUrl?: string } = {},
): string {
  const withSigBoxes = html.replace(SIG_BOX_RE, (whole: string, style: string, rest: string, raw: string) => {
    const { key } = parsePlaceholder(raw);
    const img = WORKER_SIG_RE.test(key) ? opts.workerSignatureDataUrl
      : SUPERVISOR_SIG_RE.test(key) ? opts.supervisorSignatureDataUrl
      : COMPANY_SIG_RE.test(key) ? opts.companyStampDataUrl : undefined;
    if (!img) return whole; // не підпис, або ще не підписано — лишаємо як є
    const cleanStyle = style.replace(/border\s*:[^;]+;?/gi, "").replace(/background-color\s*:[^;]+;?/gi, "");
    return `<div style="${cleanStyle}"${rest}><img src="${img}" style="max-width:100%;max-height:100%;object-fit:contain" /></div>`;
  });
  return withSigBoxes.replace(PLACEHOLDER_RE, (_m, raw: string) => {
    const { key, modifier } = parsePlaceholder(raw);
    if (WORKER_SIG_RE.test(key)) {
      return opts.workerSignatureDataUrl
        ? `<img src="${opts.workerSignatureDataUrl}" style="max-width:100%;max-height:100%;object-fit:contain" />` : "";
    }
    if (SUPERVISOR_SIG_RE.test(key)) {
      return opts.supervisorSignatureDataUrl
        ? `<img src="${opts.supervisorSignatureDataUrl}" style="max-width:100%;max-height:100%;object-fit:contain" />` : "";
    }
    if (COMPANY_SIG_RE.test(key)) {
      return opts.companyStampDataUrl
        ? `<img src="${opts.companyStampDataUrl}" style="max-width:100%;max-height:100%;object-fit:contain" />` : "";
    }
    // {%Ключ język:uk%} — перекладене значення лежить у data під ПОВНИМ плейсхолдером
    // (кладе addTranslatedValues при генерації; снапшот у contracts.data → перерендери
    // підпису/дат бачать той самий переклад). Нема перекладу — польське значення.
    if (modifier?.startsWith("język:")) return formatValue(data[`${key} ${modifier}`] ?? data[key], null);
    return formatValue(data[key], modifier);
  });
}

// Двомовні шаблони (umowa: польська колонка + мова працівника) просять
// {%Czynności język:uk%} / {%Wynagrodzenie kwota i typ język:ru%} — до 01.10.2026
// модифікатор парсився, але ігнорувався, і в українській колонці стояв польський
// текст посади/обовʼязків (скарга власника). Перекладаємо значення Google
// Translate (той самий ключ, що й автопереклад шаблонів); сервіс не налаштований /
// впав — лишаємо польське (документ не блокуємо), пишемо warn.
export async function addTranslatedValues(data: Record<string, string>, bodies: string[]): Promise<Record<string, string>> {
  const wanted = new Map<string, { key: string; lang: string }>();
  for (const body of bodies) {
    for (const m of body.matchAll(PLACEHOLDER_RE)) {
      const { key, modifier } = parsePlaceholder(m[1]!);
      if (!modifier?.startsWith("język:")) continue;
      const lang = modifier.slice("język:".length);
      if (lang === "pl" || !["en", "es", "ru", "uk"].includes(lang)) continue;
      wanted.set(`${key} ${modifier}`, { key, lang });
    }
  }
  if (!wanted.size) return data;
  const out = { ...data };
  const { translateText, translateConfigured } = await import("./docTranslate");
  if (!translateConfigured()) { logger.warn({ keys: [...wanted.keys()] }, "język: placeholders — translation not configured, polish values used"); return out; }
  for (const [full, { key, lang }] of wanted) {
    const src = data[key];
    if (!src || out[full] !== undefined) continue;
    // крапку після обовʼязків ставить шаблон — автопереклад з крапкою давав «товаров..» (15.12.2026)
    try { const tr = await translateText(src, lang as "en" | "es" | "ru" | "uk"); out[full] = key === "Czynności" ? trimEndDot(tr) : tr; }
    catch (e) { logger.warn({ err: String(e), key, lang }, "język: placeholder translation failed, polish value used"); }
  }
  return out;
}

// ── Дані для підстановки — словник РЕАЛЬНИХ польських ключів (архів HrAppka) ─
// Ключ відсутній у словнику (не просто "") ⇒ ми свідомо не вигадуємо джерело
// (напр. "Wynagrodzenie słownie", "Numer umowy", гранулярна адреса
// zameldowania/zamieszkania по woj./powiat/gmina — план §13, буде дороблено
// разом із конкретним документом, що це реально використовує). Такий ключ
// заблокує генерацію лише для шаблону, що його реально містить.
// Фірма в умові (рішення 05.09.2026): явно обрана при генерації (мультифірмова
// фабрика) → фірма фабрики → фірма профілю. Стара евристика «профіль → фабрика»
// лишається лише для сталого пакету без фабрики.
export async function resolveContractCompanyId(workerId: number, factoryId: number | null, explicit?: number | null): Promise<number | null> {
  if (explicit != null) return explicit;
  const [worker] = await db.select({ companyId: workersTable.companyId, factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, workerId));
  if (factoryId == null) {
    // Сталий пакет (ZUS/tax/PPK/BHP/wnioski) без явної фірми (01.10.2026): раніше — лише
    // фірма ПРОФІЛЮ, яка у багатьох порожня/застаріла (нові профілі з бота, зміна
    // роботодавця через «роботодавці» в профілі) → wniosek виходив без реквізитів,
    // а «Miejscowość, data» внизу — без міста. Тепер: роботодавець на основній фабриці
    // (worker_factories.company_id → фірма фабрики, якщо не мультифірмова) → профіль →
    // фірма останньої умови на фабрику.
    if (worker?.factoryId != null) {
      const [wf] = await db.select({ companyId: workerFactoriesTable.companyId }).from(workerFactoriesTable)
        .where(and(eq(workerFactoriesTable.workerId, workerId), eq(workerFactoriesTable.factoryId, worker.factoryId), isNull(workerFactoriesTable.validTo)));
      if (wf?.companyId != null) return wf.companyId;
      const [f] = await db.select({ companyId: factoriesTable.companyId, multiFirm: factoriesTable.multiFirm }).from(factoriesTable).where(eq(factoriesTable.id, worker.factoryId));
      if (f && !f.multiFirm && f.companyId != null) return f.companyId;
    }
    if (worker?.companyId != null) return worker.companyId;
    const [last] = await db.select({ companyId: contractsTable.companyId }).from(contractsTable)
      .where(and(eq(contractsTable.workerId, workerId), isNotNull(contractsTable.factoryId), isNotNull(contractsTable.companyId)))
      .orderBy(desc(contractsTable.id)).limit(1);
    return last?.companyId ?? null;
  }
  const [factory] = await db.select({ companyId: factoriesTable.companyId, multiFirm: factoriesTable.multiFirm }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  if (factory?.multiFirm) return worker?.companyId ?? factory.companyId ?? null;
  return factory?.companyId ?? worker?.companyId ?? null;
}

// {%Czynności%} — обов'язки в умові (рішення власника 05.09.2026: розписуються
// в налаштуваннях фабрики ПІД КОЖНУ ПОСАДУ): посада працівника на цій фабриці
// (factory_positions.contract_duties) → поле фабрики (factories.contract_duties)
// → назва посади. `source` — щоб модалка генерації показала, звідки текст,
// і попередила, коли для посади нічого не розписано.
export type ContractDutiesSource = "position" | "factory" | "position_name" | "none";
// `i18n` — збережений офісом переклад цього ж тексту ({%Czynności język:uk%}); порожня мова — автопереклад.
export const DUTY_LANGS = ["uk", "ru", "en", "es"] as const;
export type DutyLang = (typeof DUTY_LANGS)[number];
export type DutiesI18n = Partial<Record<DutyLang, string>>;
/** Переклади з тіла запиту / з бази → лише відомі мови з непорожнім текстом; нічого не лишилось — null. */
export function cleanDutiesI18n(v: unknown): DutiesI18n | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: DutiesI18n = {};
  for (const l of DUTY_LANGS) { const t = (v as Record<string, unknown>)[l]; if (typeof t === "string" && t.trim()) out[l] = t.trim().slice(0, 4000); }
  return Object.keys(out).length ? out : null;
}
export async function resolveContractDuties(positionId: number | null, factoryId: number | null): Promise<{ text: string; source: ContractDutiesSource; i18n?: DutiesI18n | null }> {
  if (factoryId != null && positionId != null) {
    const [fp] = await db.select({ d: factoryPositionsTable.contractDuties, i18n: factoryPositionsTable.contractDutiesI18n }).from(factoryPositionsTable)
      .where(and(eq(factoryPositionsTable.factoryId, factoryId), eq(factoryPositionsTable.positionId, positionId)));
    if (fp?.d) return { text: fp.d, source: "position", i18n: cleanDutiesI18n(fp.i18n) };
  }
  if (factoryId != null) {
    const [f] = await db.select({ d: factoriesTable.contractDuties, i18n: factoriesTable.contractDutiesI18n }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
    if (f?.d) return { text: f.d, source: "factory", i18n: cleanDutiesI18n(f.i18n) };
  }
  if (positionId != null) {
    const [p] = await db.select({ name: positionsTable.name }).from(positionsTable).where(eq(positionsTable.id, positionId));
    if (p?.name) return { text: p.name, source: "position_name" };
  }
  return { text: "", source: "none" };
}

// ── Офіційні дані умови (15.12.2026, зголошення #88, рішення власника) ────────────────────────────────
// Назва фабрики й посади в системі — ВНУТРІШНІ (сводна, графік: «AGRAM MOTYCZ», «Pracownik produkcji»);
// в умову йдуть окремі офіційні поля (Налаштування → Дані для умов):
//   клієнт      — factories.legal_name            → {%Nazwa Klienta%}
//   місце праці — factories.contract_workplace    → {%Miejsce … wykonywania pracy%}
//   посада      — factory_positions.contract_name → {%Stanowisko%} (порожньо — назва з каталогу) і те саме
//                 значення — у 3.2 «Stanowisko» powiadomienia (рішення власника 15.12.2026: «має бути таке саме»)
//   обовʼязки   — resolveContractDuties           → {%Czynności%}
//   ставка      — ручна → посади на фабриці → фабрики «в умові» → мінімальна року → {%Wynagrodzenie%}
// `gaps` — чого бракує, щоб умова не вийшла з внутрішніми назвами. Ручна генерація з панелі на цьому
// зупиняється (officialGapsFor у POST /workers/:id/contracts); автоматичні подієві документи (zaświadczenie,
// wypowiedzenie, aneks) лишаються на фолбеку — ланцюжок звільнення не має падати через незаповнену фабрику.
// Тип співпраці — за фірмою: агенція праці тимчасової (є номер KRAZ: ES Group) називає в умові клієнта
// (pracodawca użytkownik), аутсорсинг (Klinex, ESO) — ні: там лише місце й обовʼязки. Що саме вимагає
// умова, визначають плейсхолдери її шаблону (officialGapsFor), тип — для підказок і powiadomienia.
export type CompanyKind = "agency" | "outsourcing";
export const companyKindOf = (c: { kraz?: string | null } | null | undefined): CompanyKind => (c?.kraz?.trim() ? "agency" : "outsourcing");
export type ContractGap = "clientName" | "workplace" | "duties";
export const CONTRACT_GAP_PLACEHOLDERS: Record<ContractGap, string[]> = {
  clientName: ["Nazwa Klienta"],
  workplace: ["Miejsce wykonywania pracy z projektu", "Miejsce lub miejsca wykonywania pracy"],
  duties: ["Czynności"],
};
export type ContractOfficial = {
  positionId: number | null;
  positionName: string | null; // внутрішня назва посади (каталог)
  stanowisko: { text: string; source: "contract" | "position_name" | "factory_default" | "none" };
  duties: { text: string; source: ContractDutiesSource; i18n?: DutiesI18n | null };
  clientName: string | null;
  workplace: string | null;
  rate: { value: number; source: "position" | "factory" | "minimum" };
  gaps: ContractGap[];
};
export async function resolveContractOfficial(factoryId: number | null, positionId: number | null): Promise<ContractOfficial> {
  const [factory] = factoryId != null
    ? await db.select({ legalName: factoriesTable.legalName, workplace: factoriesTable.contractWorkplace, rate: factoriesTable.contractRateBrutto, defaultStanowisko: factoriesTable.uaStanowisko }).from(factoriesTable).where(eq(factoriesTable.id, factoryId))
    : [undefined];
  const [position] = positionId != null ? await db.select({ name: positionsTable.name }).from(positionsTable).where(eq(positionsTable.id, positionId)) : [undefined];
  const [fp] = factoryId != null && positionId != null
    ? await db.select({ name: factoryPositionsTable.contractName, rate: factoryPositionsTable.contractRateBrutto }).from(factoryPositionsTable)
        .where(and(eq(factoryPositionsTable.factoryId, factoryId), eq(factoryPositionsTable.positionId, positionId)))
    : [undefined];
  const duties = await resolveContractDuties(positionId, factoryId);
  const clientName = factory?.legalName?.trim() || null, workplace = factory?.workplace?.trim() || null;
  const gaps: ContractGap[] = [];
  if (factoryId != null) {
    if (!clientName) gaps.push("clientName");
    if (!workplace) gaps.push("workplace");
    if (duties.source !== "position" && duties.source !== "factory") gaps.push("duties"); // назва посади — не опис обовʼязків
  }
  return {
    positionId, positionName: position?.name ?? null,
    // людина без посади на фабриці — типова назва фабрики (factories.ua_stanowisko, вкладка praca.gov.pl)
    stanowisko: fp?.name?.trim() ? { text: fp.name.trim(), source: "contract" } : position?.name ? { text: position.name, source: "position_name" }
      : factory?.defaultStanowisko?.trim() ? { text: factory.defaultStanowisko.trim(), source: "factory_default" } : { text: "", source: "none" },
    duties, clientName, workplace,
    rate: fp?.rate != null ? { value: fp.rate, source: "position" } : factory?.rate != null ? { value: factory.rate, source: "factory" } : { value: KSIEG_STD_BRUTTO(), source: "minimum" },
    gaps,
  };
}
/** Прогалини офіційних даних, які справді потраплять у документи: плейсхолдер є хоч в одному з шаблонів пакета. */
export function officialGapsFor(official: ContractOfficial, bodies: string[]): ContractGap[] {
  const used = new Set(bodies.flatMap(b => extractPlaceholderKeys(b)));
  return official.gaps.filter(g => CONTRACT_GAP_PLACEHOLDERS[g].some(k => used.has(k)));
}

const trimEndDot = (v: string) => v.replace(/[\s.]+$/u, "");

export async function buildContractData(
  workerId: number, factoryId: number | null,
  dates: { dateFrom?: string | null; dateTo?: string | null } = {},
  rateOverride?: number | null,
  companyIdOverride?: number | null,
  /** Посада лише для ЦЬОГО документа (актуалізація даних умови): профіль і посада людини на фабриці не міняються */
  positionIdOverride?: number | null,
): Promise<Record<string, string>> {
  const [workerRow] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!workerRow) throw new Error("Працівника не знайдено");
  // посада на ФАБРИЦІ умови (#12 03.11.2026): {%Stanowisko%}, {%Czynności%} — з неї, не з основної фабрики
  const worker = { ...workerRow, positionId: positionIdOverride ?? await positionForFactory(workerId, workerRow.positionId, factoryId) };
  const [factory] = factoryId ? await db.select().from(factoriesTable).where(eq(factoriesTable.id, factoryId)) : [undefined];
  const [questionnaire] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId));
  // офіційна частина: назва клієнта, місце праці, назва посади й ставка в умові (#88) — не внутрішні назви зі сводної
  const official = await resolveContractOfficial(factoryId, worker.positionId);

  // Ставка для {%Wynagrodzenie%} — ОКРЕМА від payroll-ставок (не hourlyRate/
  // rateBrutto): пер-генераційний override (адмін вписав вручну для цієї
  // людини) → ставка посади на фабриці «в умові» (factory_positions.contract_rate_brutto)
  // → ставка фабрики "в умові" (factories.contract_rate_brutto,
  // Налаштування → Дані для умов) → останній рубіж — законодавча мінімальна ставка
  // zlecenia (Налаштування → Фінанси/ставки → «Сводні: мінімальна ставка
  // року», той самий KSIEG_STD_BRUTTO) — Wynagrodzenie ніколи не лишається пустим.
  const rate = rateOverride ?? official.rate.value;

  const companyId = await resolveContractCompanyId(workerId, factoryId, companyIdOverride);
  const [company] = companyId ? await db.select().from(companiesTable).where(eq(companiesTable.id, companyId)) : [undefined];

  const todayIso = warsawDateStr(); // дата укладення — за Варшавою: UTC у перші години доби давав учорашню дату
  // Фолбек-евристика — лише для старих профілів без структурованих полів
  // (заповнених до worker-docs-signing "окремі поля з паспорта"); нові/оновлені
  // через скан-паспорта чи анкету йдуть напряму з worker.firstName/lastName.
  const [imieGuess, ...resztaGuess] = worker.fullName.trim().split(/\s+/);
  const nazwiskoGuess = resztaGuess.join(" ");

  const data: Record<string, string> = {
    "Imię": worker.firstName ?? imieGuess ?? "",
    "Drugie imię": worker.middleName ?? "",
    "Nazwisko": worker.lastName ?? nazwiskoGuess,
    "Data urodzenia": worker.birthDate ?? "",
    "PESEL pracownika": worker.pesel ?? "",
    "PESEL lub paszport": worker.pesel || questionnaire?.passportNumber || "",
    "Paszport": questionnaire?.passportNumber ?? "",
    // InPost-шаблон (HrAppka): «що посвідчується документом {%Operator dowód
    // pracownika%} за номером {%Paszport%}» — назва документа, чий номер іде
    // далі; в анкеті є лише паспорт, тож константа. Без ключа генерація для
    // InPost падала «Бракує даних» (той самий клас, що Miejsce zawarcia umowy).
    "Operator dowód pracownika": "paszport",
    "Paszport data wydania": questionnaire?.passportIssuedAt ?? "",
    "Paszport data ważności": questionnaire?.passportExpiresAt ?? "",
    "Seria i numer dowodu": questionnaire?.seriaINumerDowodu ?? "",
    "Miejsce urodzenia": questionnaire?.birthPlace ?? "",
    // форма ZUS («ukraińskie», довідник CITIZENSHIP_ZUS; сирий MRZ-код «UKR» теж
    // розшифровується) — так вимагають Oświadczenie ZUS/podatkowe; назва країни —
    // окремим плейсхолдером
    "Obywatelstwo": citizenshipZus(questionnaire?.citizenship),
    "Kraj obywatelstwa": countryNamePl(questionnaire?.citizenship),
    "Narodowość": worker.nationality ?? "",
    "Imię ojca": questionnaire?.fatherName ?? "",
    "Imię matki": questionnaire?.motherName ?? "",
    "Email pracownika": questionnaire?.email ?? "",
    "Telefon pracownika": questionnaire?.phone ?? "",
    "Pełny adres pracownika": questionnaire?.addressRegistered ?? "",
    "Pełny adres zamieszkania pracownika": questionnaire?.addressPl || questionnaire?.addressRegistered || "",
    "Bank pracownika": questionnaire?.bankName ?? "",
    "Rachunek pracownika": questionnaire?.bankIban ?? "",
    "Urząd Skarbowy pracownika": questionnaire?.taxOffice ?? "",
    // ручне поле офісу → офіційний реєстр KAS за назвою urzędu (працівник адресу не знає)
    "Urząd Skarbowy pracownika adres": questionnaire?.taxOfficeAddress || taxOfficeAddressOf(questionnaire?.taxOffice) || "",
    "Oddział NFZ": questionnaire?.nfzBranch ?? "",
    "Uczelnia": questionnaire?.schoolName ?? "",
    "Ankieta student": questionnaire?.isStudent ? "Tak" : "Nie",
    "NIP pracownika": questionnaire?.nip ?? "",
    "Ankieta 0 PIT": questionnaire?.pit0 ? "Tak" : "Nie",
    "Ankieta inny pracodawca": questionnaire?.ankietaInnyPracodawca ? "Tak" : "Nie",
    "Ankieta emeryt": questionnaire?.ankietaEmeryt ? "Tak" : "Nie",
    "Ankieta rencista": questionnaire?.ankietaRencista ? "Tak" : "Nie",
    "Ankieta niepełnosprawność": questionnaire?.ankietaNiepelnosprawnosc ? "Tak" : "Nie",
    "Ankieta składka chorobowa przy umowie zlecenie": questionnaire?.ankietaSkladkaChorobowa ? "Tak" : "Nie",
    "Województwo pracownika": questionnaire?.regWojewodztwo ?? "",
    "Powiat pracownika": questionnaire?.regPowiat ?? "",
    "Gmina pracownika": questionnaire?.regGmina ?? "",
    "Miejscowość pracownika": questionnaire?.regMiejscowosc ?? "",
    "Ulica pracownika": questionnaire?.regUlica ?? "",
    "Numer domu pracownika": houseWithFlat(questionnaire?.regNumerDomu, questionnaire?.regLokal),
    "Kod pocztowy pracownika": questionnaire?.regKodPocztowy ?? "",
    "Zamieszkania województwo pracownika": questionnaire?.zamWojewodztwo ?? "",
    "Zamieszkania powiat pracownika": questionnaire?.zamPowiat ?? "",
    "Zamieszkania gmina pracownika": questionnaire?.zamGmina ?? "",
    "Zamieszkania miejscowość pracownika": questionnaire?.zamMiejscowosc ?? "",
    "Zamieszkania ulica pracownika": questionnaire?.zamUlica ?? "",
    "Zamieszkania numer domu pracownika": houseWithFlat(questionnaire?.zamNumerDomu, questionnaire?.zamLokal),
    "Zamieszkania kod pocztowy pracownika": questionnaire?.zamKodPocztowy ?? "",
    "Stanowisko": official.stanowisko.text,
    // крапку в кінці ставить шаблон («… czynności: {%Czynności%}.») — вписана в «Дані для умов» давала «magazynie..»
    "Czynności": trimEndDot(official.duties.text),
    // переклад обовʼязків, який офіс зберіг у «Дані для умов», — замість автоперекладу (addTranslatedValues
    // не чіпає вже заповнений ключ); мови без збереженого перекладу перекладаються автоматично
    ...Object.fromEntries(Object.entries(official.duties.i18n ?? {}).map(([l, v]) => [`Czynności język:${l}`, trimEndDot(String(v ?? ""))])),
    "Wynagrodzenie": `${String(rate).replace(".", ",")} zł`,
    "Wynagrodzenie kwota i typ": `${String(rate).replace(".", ",")} zł brutto za godzinę`,
    // фолбек на внутрішню назву — лише для автоматичних подієвих документів і старих фабрик; ручну генерацію
    // з незаповненими офіційними полями зупиняє officialGapsFor
    "Nazwa Klienta": official.clientName ?? factory?.name ?? "",
    "Miejsce wykonywania pracy z projektu": official.workplace ?? factory?.name ?? "",
    "Miejsce lub miejsca wykonywania pracy": official.workplace ?? factory?.name ?? "",
    "Nazwa firmy": company?.legalName ?? company?.name ?? "",
    "NIP firmy": company?.nip ?? "",
    "KRS firmy": company?.krs ?? "",
    "REGON firmy": company?.regon ?? "",
    "Ulica firmy": company?.street ?? "",
    "Numer domu firmy": company?.houseNumber ?? "",
    "Kod pocztowy firmy": company?.postalCode ?? "",
    "Miejscowość firmy": company?.city ?? "",
    // Шаблони ANDROS/OUTSOURCING (HrAppka): «Укладено в день … w m. {%Miejsce
    // zawarcia umowy%}» — місце укладення = місто нашої фірми (AGRAM-шаблон
    // бере те саме через «Miejscowość firmy»). Без ключа генерація падала
    // «Бракує даних: Miejsce zawarcia umowy» (Yuriy, 08.09.2026).
    "Miejsce zawarcia umowy": company?.city ?? "",
    "Reprezentant firmy": company?.representative ?? "",
    "PKD firmy": company?.pkd ?? "", // świadectwo pracy: «Nr REGON-PKD»
    "Data dzisiejsza": todayIso,
    "Data zawarcia umowy": todayIso,
    "Data rozpoczęcia pracy": dates.dateFrom ?? "",
    "Data zakończenia pracy": dates.dateTo ?? "",
    "Podpis odręczny pracownika": "", "Podpis odręczny pracownik": "", "Podpis odręczny pracodawcy": "",
  };
  return data;
}

// Плейсхолдери підписів — не дані: їх підставляє рендер зображенням. Снапшот `contracts.data` уже згенерованих
// пакетів не знає підпису, доданого в шаблон пізніше, — без цього винятку їх підпис падав би «Бракує даних».
export function missingFields(data: Record<string, string>, keys: string[]): string[] {
  return keys.filter(k => data[k] === undefined && !isSignatureKey(k));
}

// ── Резолюція комплекту документів (§2.2 плану: factory > company > all) ─────
export async function resolveDocumentSet(workerId: number, factoryId: number | null, companyIdOverride?: number | null, positionIdOverride?: number | null): Promise<DocumentTemplate[]> {
  const [worker] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!worker) throw new Error("Працівника не знайдено");
  const workerPos = positionIdOverride ?? await positionForFactory(workerId, worker.positionId, factoryId); // посада, обрана в модалці генерації, ще не збережена
  const [questionnaire] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId));
  const companyId = await resolveContractCompanyId(workerId, factoryId, companyIdOverride); // company-scope шаблони — за фірмою умови

  const all = await db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.isActive, true));
  const specificity = (t: DocumentTemplate): number => {
    if (t.scope === "factory" && factoryId != null && (t.scopeFactoryIds as number[]).includes(factoryId)) return 3;
    if (t.scope === "company" && companyId != null && (t.scopeCompanyIds as number[]).includes(companyId)) return 2;
    if (t.scope === "all") return 1;
    return 0;
  };

  const factoryKinds = new Set(["umowa", "regulamin", "andros_extra", "sprzatanie_umowa"]);
  // "Одиничні" типи — рівно один переможець на kind (найспецифічніший scope).
  // "Множинні" типи (andros_extra, custom) — це НЕ один документ, а ціла родина
  // окремих інструктажів/декларацій, що йдуть РАЗОМ, коли підходять — інакше
  // 13 різних додатків Andros звелися б до одного випадкового переможця.
  const SINGULAR_KINDS = new Set([
    "umowa", "regulamin", "zus", "tax", "ppk", "bhp",
    "wniosek_konto", "wniosek_reka", "wniosek_zaliczki", "wniosek_chorobowe", "sprzatanie_umowa",
  ]);
  const payoutKind = questionnaire?.payoutMethod === "reka" ? "wniosek_reka" : "wniosek_konto";

  const byKind = new Map<string, DocumentTemplate>();
  const multi: DocumentTemplate[] = [];
  for (const t of all) {
    const isFactoryLevel = factoryKinds.has(t.kind);
    if (isFactoryLevel !== (factoryId != null)) continue; // факторі-типи лише для факторі-пакету, і навпаки
    if (t.kind === "andros_extra" && t.positionId != null && t.positionId !== workerPos) continue; // посада на фабриці (#12)
    if (EVENT_KINDS.has(t.kind)) continue; // подієві документи (звільнення / кінець умови) — лише явним templateIds
    if (t.kind === "wniosek_konto" && payoutKind !== "wniosek_konto") continue;
    if (t.kind === "wniosek_reka" && payoutKind !== "wniosek_reka") continue;
    // Wniosek o dobrowolne chorobowe — лише коли працівник позначив це в анкеті (нотатка власника 10.09.2026)
    if (t.kind === "wniosek_chorobowe" && !questionnaire?.ankietaSkladkaChorobowa) continue;
    // Wniosek o niepobieranie zaliczek — рішення власника 02.09.2026: стандартно
    // йде всім (як zus/tax/ppk/bhp), не лише коли анкета позначена waivesTaxAdvance;
    // адмін і так може зняти галочку вручну в чеклісті перед генерацією.
    const score = specificity(t);
    if (score === 0) continue;
    if (!SINGULAR_KINDS.has(t.kind)) { multi.push(t); continue; }
    const cur = byKind.get(t.kind);
    if (!cur || specificity(cur) < score) byKind.set(t.kind, t);
  }
  return [...byKind.values(), ...multi];
}

// ── Рендер: HTML → PDF через headless Chrome ─────────────────────────────────
let browserPromise: Promise<Browser> | null = null;
async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"] }).then(browser => {
      // Chromium може впасти/бути вбитим окремо від Node (08.09.2026: після
      // цього КОЖЕН рендер падав «Connection closed» до рестарту процесу) —
      // скидаємо кеш, наступний виклик підніме новий інстанс.
      browser.on("disconnected", () => { browserPromise = null; });
      return browser;
    });
    browserPromise.catch(() => { browserPromise = null; }); // launch не вдався — не кешувати відмову
  }
  return browserPromise;
}

// Закриває довгоживучий Chromium-інстанс (§4 плану) — без цього child-процес
// тримає event loop відкритим (node --test ніколи не завершує процес файлу,
// хоч усі тести й пройшли). Викликати в after() тестів, що генерують
// документи; у прод-процесі браузер живе, поки не завершиться сам сервер.
export async function closeBrowser(): Promise<void> {
  if (!browserPromise) return;
  const browser = await browserPromise;
  browserPromise = null;
  await browser.close();
}

// ── Прев'ю шаблону: структурний рендер (§ редактор бібліотеки) ──────────────
// Адмін бачить ФІНАЛЬНИЙ вигляд документа (реальний Puppeteer-рендер), але
// БЕЗ вигаданих демо-значень — на місці кожного {%Плейсхолдера%} підсвічена
// сама назва змінної (як вона записана в html). Мета прев'ю тут — верстка й
// розташування, не правдоподібний, але фейковий текст, який можна сплутати
// зі справжніми даними.
function placeholderNamePreview(html: string): string {
  return html.replace(PLACEHOLDER_RE, (_m, raw: string) => {
    const { key } = parsePlaceholder(raw);
    return `<span style="background:#fef08a;color:#78350f;padding:0 3px;border-radius:2px;font-size:0.9em">${escapeHtml(key)}</span>`;
  });
}

export async function renderTemplatePreview(html: string): Promise<Buffer> {
  return renderHtmlToPdf(placeholderNamePreview(html));
}

// ── Шрифт документа — вшитий, не системний ────────────────────────────────────
// Шаблони (архів HrAppka) верстані під 'Times New Roman'. На проді (Ubuntu) цього
// шрифту нема — Chrome підставив би DejaVu/Nimbus, і документ виглядав би
// інакше, ніж локально на Mac (інші метрики → інша розбивка на сторінки, інший
// sha256). Тому Liberation Serif (метричний двійник Times New Roman, SIL OFL,
// assets/fonts) вшивається @font-face ПІД ІМЕНЕМ «Times New Roman»: @font-face
// має пріоритет над локально встановленим шрифтом, тож рендер детермінований
// на будь-якій машині. Base64 CSS будується один раз на процес.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIRS = [path.resolve(HERE, "../../assets/fonts"), path.resolve(HERE, "../assets/fonts")];
const DOC_FONT_FACES: Array<[file: string, weight: string, style: string]> = [
  ["LiberationSerif-Regular.ttf", "normal", "normal"],
  ["LiberationSerif-Bold.ttf", "bold", "normal"],
  ["LiberationSerif-Italic.ttf", "normal", "italic"],
  ["LiberationSerif-BoldItalic.ttf", "bold", "italic"],
];
let docFontCss: string | null = null;
function documentFontCss(): string {
  if (docFontCss != null) return docFontCss;
  const rules: string[] = [];
  for (const [file, weight, style] of DOC_FONT_FACES) {
    const dir = FONT_DIRS.find(d => fs.existsSync(path.join(d, file)));
    if (!dir) { logger.warn({ file, dirs: FONT_DIRS }, "document font missing — falling back to system fonts"); continue; }
    const b64 = fs.readFileSync(path.join(dir, file)).toString("base64");
    for (const family of ["Times New Roman", "Times", "Liberation Serif"]) {
      rules.push(`@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};src:url(data:font/ttf;base64,${b64}) format("truetype")}`);
    }
  }
  docFontCss = rules.join("\n");
  return docFontCss;
}

export async function renderHtmlToPdf(innerHtml: string): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const doc = `<!DOCTYPE html><html><head><meta charset="utf-8" /><style>${documentFontCss()}\nbody{font-family:"Times New Roman",serif}</style></head><body style="margin:0">${innerHtml}</body></html>`;
    await page.setContent(doc, { waitUntil: "load" });
    const bytes = await page.pdf({ format: "A4", printBackground: true, margin: { top: "12mm", bottom: "12mm", left: "10mm", right: "10mm" } });
    return Buffer.from(bytes);
  } finally {
    await page.close();
  }
}

/** Готовий HTML-документ (зі своїм @page і шрифтами) → PDF без полів — для документів поза шаблонами умов
 *  (Dowód wypłaty, services/cashPayouts.ts). Той самий Chromium, що й умови. */
export async function renderDocumentPdf(fullHtml: string): Promise<Buffer> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setContent(fullHtml, { waitUntil: "load" });
    return Buffer.from(await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true, margin: { top: "0", bottom: "0", left: "0", right: "0" } }));
  } finally {
    await page.close();
  }
}

async function writeContractFile(contractId: number, tpl: DocumentTemplate, sortOrder: number, bytes: Buffer): Promise<void> {
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const storedName = makeStoredName(`${tpl.kind}-${tpl.id}.pdf`);
  await fs.promises.writeFile(path.join(CONTRACTS_DIR, storedName), bytes);
  const pageCount = (await PDFDocument.load(bytes)).getPageCount();
  await db.insert(contractFilesTable).values({
    contractId, templateId: tpl.id, sortOrder, title: tpl.title,
    unsignedPath: path.join("contracts", storedName), unsignedSha256: sha256, pageCount,
  });
}

// ── Генерація пакета ──────────────────────────────────────────────────────────
export async function generateContract(opts: {
  workerId: number; factoryId: number | null; templateIds?: number[];
  dateFrom?: string | null; dateTo?: string | null; supersedesId?: number | null;
  /** Ставка "в умові" для цієї конкретної людини — перекриває factories.contract_rate_brutto */
  contractRateBrutto?: number | null;
  /** Наша фірма в умові (мультифірмова фабрика — вибір адміна); null = за фабрикою/профілем */
  companyId?: number | null;
  /** Документи офісу без підпису працівника (świadectwo pracy при звільненні): анкета може бути непідтверджена/відсутня */
  allowUnverified?: boolean;
  /** Додаткові плейсхолдери подієвих документів (напр. «Data zawarcia umowy» оригінальної умови для wypowiedzenia/aneksu) */
  extraData?: Record<string, string>;
  /** Мова документів (вибір офісу в модалці генерації); без неї — мова бота працівника, порожня = польська */
  lang?: Lang | null;
  /** «Data zawarcia umowy» (#80): вписана офісом або підставлена маршрутом; без неї — день генерації */
  concludedAt?: string | null;
}): Promise<Contract> {
  const [questionnaire] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, opts.workerId));
  if (!opts.allowUnverified && (!questionnaire || questionnaire.status !== "verified")) {
    throw new Error("Анкета працівника ще не підтверджена (verified) — генерація документів заблокована");
  }
  const [worker] = await db.select().from(workersTable).where(eq(workersTable.id, opts.workerId));
  if (!worker) throw new Error("Працівника не знайдено");

  const templates = opts.templateIds?.length
    ? await db.select().from(documentTemplatesTable).where(inArray(documentTemplatesTable.id, opts.templateIds))
    : await resolveDocumentSet(opts.workerId, opts.factoryId, opts.companyId ?? null);
  if (!templates.length) throw new Error("Не знайдено жодного шаблону для цього комплекту — прив'яжіть шаблони у бібліотеці");

  const companyId = await resolveContractCompanyId(opts.workerId, opts.factoryId, opts.companyId ?? null);
  const lang = opts.lang ?? asLang(worker.language);
  const bodies = templates.map(tpl => (tpl.body as Record<string, string>)[lang] || (tpl.body as Record<string, string>).pl || "");
  const data = await addTranslatedValues(
    { ...(await buildContractData(opts.workerId, opts.factoryId, { dateFrom: opts.dateFrom ?? null, dateTo: opts.dateTo ?? null }, opts.contractRateBrutto ?? null, companyId)), ...(opts.extraData ?? {}), ...(opts.concludedAt ? { "Data zawarcia umowy": opts.concludedAt } : {}) },
    bodies,
  );

  const missing = new Set<string>();
  for (const tpl of templates) {
    const body = (tpl.body as Record<string, string>)[lang] || (tpl.body as Record<string, string>).pl || "";
    for (const f of missingFields(data, extractPlaceholderKeys(body))) missing.add(f);
  }
  if (missing.size) throw new Error(`Бракує даних для генерації: ${[...missing].join(", ")}`);

  if (opts.supersedesId) {
    const [prev] = await db.select({ id: contractsTable.id, workerId: contractsTable.workerId }).from(contractsTable).where(eq(contractsTable.id, opts.supersedesId));
    if (!prev || prev.workerId !== opts.workerId) throw new Error("supersedesId вказує на умову іншої людини або не існує");
  }
  const [contract] = await db.insert(contractsTable).values({
    workerId: opts.workerId, factoryId: opts.factoryId, companyId,
    payoutMethod: opts.factoryId == null ? questionnaire?.payoutMethod ?? null : null,
    status: "draft", dateFrom: opts.dateFrom ?? null, dateTo: opts.dateTo ?? null,
    supersedesId: opts.supersedesId ?? null, data: { ...data, [DATA_LANG]: lang, ...(data["Data zawarcia umowy"] ? { [DATA_CONCLUDED]: data["Data zawarcia umowy"] } : {}) }, generatedAt: new Date(),
    contractRateBrutto: opts.contractRateBrutto ?? null,
  }).returning();

  let i = 0;
  try {
    for (const tpl of templates) {
      const body = (tpl.body as Record<string, string>)[lang] || (tpl.body as Record<string, string>).pl || "";
      const html = substitutePlaceholders(body, data);
      const pdf = await renderHtmlToPdf(html);
      await writeContractFile(contract!.id, tpl, i++, pdf);
    }
  } catch (e) {
    // Chromium/диск впали посеред генерації — порожній чи неповний draft не лишаємо (його можна
    // було б відправити на підпис, і /send навіть підтягує такі пакети в комплект).
    const partial = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contract!.id));
    for (const f of partial) if (f.unsignedPath) await fs.promises.unlink(path.join(UPLOADS_ROOT, f.unsignedPath)).catch(() => {});
    await db.delete(contractFilesTable).where(eq(contractFilesTable.contractId, contract!.id));
    await db.delete(contractsTable).where(eq(contractsTable.id, contract!.id));
    throw e;
  }
  logger.info({ contractId: contract!.id, workerId: opts.workerId, factoryId: opts.factoryId, files: templates.length }, "document package generated");
  return contract!;
}

// ── Дати заднім числом ────────────────────────────────────────────────────────
// Умову легально генерують і підписують без дат (дозвіл на роботу оформлюють уже з
// підписаною умовою). Дописані дати мають потрапити В ДОКУМЕНТ (рішення 08.09.2026):
//   • до підпису працівника (draft/pending_approval/approved/sent/viewed) — перерендер
//     unsigned-файлів;
//   • підписав працівник, фірма ще ні (worker_signed) — перерендер signed-файлів з
//     новими датами і збереженим PNG підпису працівника (як applyWorkerSignature),
//     подія signature_events `dates_filled` зі старим/новим sha256;
//   • підписано обома (signed) — лише запис у БД, файл не чіпається (печатка + аудит).
// dateFrom може бути null (лише «до», напр. закриття умови датою звільнення) — тоді «від» не чіпається.
/** concludedAt — нова «Data zawarcia umowy» (15.12.2026, рішення власника): до підпису фірми її можна змінити, але не пізніше
 *  за початок праці й не в майбутньому; підписаний працівником файл перерендерюється з тим самим підписом, як і дати. */
/** keepDocumentDates — перерендер БЕЗ зміни дат у тексті: у документ ідуть дати, які вже в ньому стоять (contracts.data),
 *  а не колонки бази. Колонки після звільнення закриті датою звільнення (`_closedByFire`), а підписаний текст лишається
 *  з погодженою датою кінця — «Зняти підпис фірми» й актуалізація не мають її переписувати (інцидент 15.12.2026, умова 1448). */
export async function updateContractDates(contractId: number, dateFrom: string | null, dateTo?: string | null, concludedAt?: string | null, opts: { keepDocumentDates?: boolean } = {}): Promise<Contract> {
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!contract) throw new Error("Пакет не знайдено");
  const DEAD = new Set(["declined", "cancelled", "superseded", "expired"]);
  if (DEAD.has(contract.status)) throw new Error(`Пакет у термінальному статусі (${contract.status}) — дату вже не дописати`);
  const from = dateFrom ?? (contract.dateFrom ? String(contract.dateFrom) : null);
  const to = dateTo ?? (contract.dateTo ? String(contract.dateTo) : null); // PATCH лише з «від» не стирає «до»
  // одрук у даті (інцидент 26.10.2026: умова «закінчилась» раніше, ніж почалась) — не пропускати
  const keepDoc = !!opts.keepDocumentDates && contract.status !== "draft";
  // у режимі keepDocumentDates дати бази не пишуться в документ: звільнення ДО початку умови лишає в базі кінець раніше
  // за початок — це не одрук, і зняття підпису фірми не має на ньому падати (ревʼю agy 15.12.2026)
  if (!keepDoc && from && to && to < from) throw new Error(`Дата кінця (${to}) раніше за дату початку (${from})`);
  // початок праці, як він стоїть у документі (для меж дати укладення в режимі keepDocumentDates)
  const docFrom = keepDoc ? ((contract.data as Record<string, string> | null)?.["Data rozpoczęcia pracy"] || from) : from;

  if (concludedAt != null) {
    const real = /^\d{4}-\d{2}-\d{2}$/.test(concludedAt) && new Date(`${concludedAt}T00:00:00Z`).toISOString().slice(0, 10) === concludedAt;
    if (!real) throw new Error("Невірна дата укладення");
    // підписана обома: дата укладення — частина підписаного тексту, лише через «Зняти підпис фірми» (#67)
    if (contract.status === "signed" && concludedAt !== (contract.data as Record<string, string> | null)?.["Data zawarcia umowy"]) {
      throw new Error("Умова підписана обома сторонами — дату укладення можна змінити лише після «Зняти підпис фірми»");
    }
    if (docFrom && concludedAt > docFrom) throw new Error(`Дата укладення (${concludedAt}) пізніша за дату початку праці (${docFrom})`);
    if (concludedAt > warsawDateStr()) throw new Error("Дата укладення не може бути в майбутньому");
  }
  const concludedMarker = concludedAt ?? (typeof (contract.data as Record<string, unknown> | null)?.[DATA_CONCLUDED] === "string"
    ? String((contract.data as Record<string, unknown>)[DATA_CONCLUDED]) : null);
  if (contract.status === "signed") {
    const [updated] = await db.update(contractsTable).set({
      dateFrom: from, dateTo: to,
      data: keepConcluded({ ...(contract.data as Record<string, string>), "Data rozpoczęcia pracy": from ?? "", "Data zakończenia pracy": to ?? "" }, concludedMarker, from),
      updatedAt: new Date(),
    }).where(eq(contractsTable.id, contractId)).returning();
    logger.info({ contractId, dateFrom, dateTo, status: contract.status }, "contract dates recorded (signed by both — files untouched)");
    return updated!;
  }

  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  const [worker] = await db.select().from(workersTable).where(eq(workersTable.id, contract.workerId));
  const lang = contractLang(contract.data, worker?.language);
  // draft — повний перерахунок даних (профіль міг змінитись); після відправки/підпису —
  // ТІ САМІ дані, що бачив працівник (дата укладення, ставка, адреса), міняються лише дати
  // чернетка — з тих самих дат, що йдуть у базу (`to`): сирий dateTo = null при зміні лише «від» чи дати укладення
  // стирав кінець у тексті, а в базі він лишався (масова актуалізація 15.12.2026, умова 1367)
  // дата укладення: вписана офісом зберігається й у перерахованій чернетці; пізніша за новий початок — підтягується до нього (#80)
  const data: Record<string, string> = keepConcluded(contract.status === "draft"
    ? { ...(await buildContractData(contract.workerId, contract.factoryId, { dateFrom: from, dateTo: to }, contract.contractRateBrutto, contract.companyId ?? null)), [DATA_LANG]: lang }
    : keepDoc ? { ...(contract.data as Record<string, string>) }
    : { ...(contract.data as Record<string, string>), "Data rozpoczęcia pracy": from ?? "", "Data zakończenia pracy": to ?? "" }, concludedMarker, docFrom);
  const workerSigned = contract.status === "worker_signed" && !!contract.workerSignaturePath;
  const workerSignatureDataUrl = workerSigned
    ? `data:image/png;base64,${(await fs.promises.readFile(path.join(UPLOADS_ROOT, contract.workerSignaturePath!))).toString("base64")}` : undefined;

  for (const file of files) {
    if (!file.templateId || !file.unsignedPath) continue;
    const [tpl] = await db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.id, file.templateId));
    if (!tpl) continue;
    const body = (tpl.body as Record<string, string>)[lang] || (tpl.body as Record<string, string>).pl || "";
    const missing = missingFields(data, extractPlaceholderKeys(body));
    if (missing.length) throw new Error(`Бракує даних для генерації: ${missing.join(", ")}`);
    // unsigned — завжди (прев'ю без підпису)
    const pdf = await renderHtmlToPdf(substitutePlaceholders(body, data));
    const sha256 = crypto.createHash("sha256").update(pdf).digest("hex");
    await fs.promises.writeFile(path.join(UPLOADS_ROOT, file.unsignedPath), pdf);
    const pageCount = (await PDFDocument.load(pdf)).getPageCount();
    const patch: Partial<typeof contractFilesTable.$inferInsert> = { unsignedSha256: sha256, pageCount };
    // підписав працівник — перерендер signed-файла з тим самим PNG підпису
    if (workerSigned) {
      const signedPdf = await renderHtmlToPdf(substitutePlaceholders(body, data, { workerSignatureDataUrl }));
      const signedSha = crypto.createHash("sha256").update(signedPdf).digest("hex");
      const storedName = makeStoredName(`signed-${file.id}.pdf`);
      await fs.promises.writeFile(path.join(CONTRACTS_DIR, storedName), signedPdf);
      patch.signedPath = path.join("contracts", storedName); patch.signedSha256 = signedSha;
      await db.insert(signatureEventsTable).values({
        contractId, event: "dates_filled", docSha256: signedSha,
        extra: { fileId: file.id, previousSha256: file.signedSha256, dateFrom: from, dateTo: to },
      }).catch(err => logger.warn({ err: String(err), contractId }, "dates_filled event failed"));
    }
    await db.update(contractFilesTable).set(patch).where(eq(contractFilesTable.id, file.id));
  }

  const [updated] = await db.update(contractsTable).set({ dateFrom: from, dateTo: to, data, updatedAt: new Date() })
    .where(eq(contractsTable.id, contractId)).returning();
  logger.info({ contractId, dateFrom, dateTo, status: contract.status, workerSigned }, "contract dates updated, files regenerated");
  return updated!;
}

// ── Актуалізація офіційних даних умови ────────────────────────────────────────
// Умови, згенеровані до вкладки «Дані для умов» (15.12.2026), несуть внутрішні назви: фабрика замість клієнта й
// місця праці, назва посади зі сводної замість посади й обовʼязків. Рішення власника 15.12.2026: виправляємо
// В НАЯВНІЙ умові, без нової умови й нового підпису. Міняються ЛИШЕ офіційні поля (OFFICIAL_DATA_KEYS і їх
// переклади) — дати, ставка, дата укладення й персональні дані лишаються тими, що бачив працівник. Підписав
// працівник — підписаний файл перерендерюється з тим самим PNG підпису (як дописані дати, updateContractDates).
// Старі файли з диска НЕ зникають: їх шляхи й попередні значення лежать у події `data_refreshed`, і
// undoContractDataRefresh повертає все назад. Підписана обома — лише через «Зняти підпис фірми» (правило #67);
// скани й подієві документи — відмова. Посада для документа (opts.positionId) профіль людини не міняє.
export const OFFICIAL_DATA_KEYS = ["Nazwa Klienta", "Miejsce wykonywania pracy z projektu", "Miejsce lub miejsca wykonywania pracy", "Stanowisko", "Czynności"] as const;
export const DATA_OFFICIAL_REFRESHED = "_officialRefreshedAt";
export type ContractDataChange = { key: string; from: string | null; to: string | null };
export type ContractRefreshResult = { applied: boolean; status: string; positionId: number | null; changes: ContractDataChange[]; files: number };
export class ContractRefreshError extends Error {
  code: string; extra: Record<string, unknown>;
  // без «parameter properties»: тести ганяють вихідний TS через Node зі зрізанням типів
  constructor(message: string, code: string, extra: Record<string, unknown> = {}) { super(message); this.code = code; this.extra = extra; }
}
const isOfficialKey = (k: string) => OFFICIAL_DATA_KEYS.some(o => k === o || k.startsWith(`${o} język:`));
const REFRESH_DEAD = new Set(["declined", "cancelled", "superseded", "expired"]);

export function refreshContractOfficialData(contractId: number, opts: { positionId?: number | null; adminId?: number | null; dryRun?: boolean } = {}): Promise<ContractRefreshResult> {
  return withCompanySignLock(contractId, () => refreshContractOfficialDataLocked(contractId, opts));
}
async function refreshContractOfficialDataLocked(contractId: number, opts: { positionId?: number | null; adminId?: number | null; dryRun?: boolean }): Promise<ContractRefreshResult> {
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!c) throw new ContractRefreshError("Умову не знайдено", "notFound");
  if (REFRESH_DEAD.has(c.status)) throw new ContractRefreshError(`Умова в термінальному статусі (${c.status}) — дані не актуалізуються`, "dead");
  // підписана обома: перегляд змін (dryRun) — можна, запис — лише після «Зняти підпис фірми» (#67)
  if (c.status === "signed" && !opts.dryRun) throw new ContractRefreshError("Умова підписана обома сторонами — спершу «Зняти підпис фірми», потім актуалізація і підпис фірми знову", "signedByBoth");
  if (c.factoryId == null) throw new ContractRefreshError("Сталий пакет не має даних фабрики — актуалізувати нічого", "noFactory");
  const old = (c.data ?? {}) as Record<string, string>;
  const eventDoc = () => new ContractRefreshError("Подієвий документ (аннекс, zaświadczenie, wypowiedzenie) не актуалізується — згенеруйте його заново", "eventDoc");
  if (old[DATA_SOURCE_CONTRACT] || old[DATA_EXTENDS_CONTRACT] || old[DATA_AUTO_FINALIZE]) throw eventDoc();
  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  const workerSigned = c.status === "worker_signed";
  const sigPath = c.workerSignaturePath ? path.join(UPLOADS_ROOT, c.workerSignaturePath) : null;
  if ((old as Record<string, unknown>).imported === true || !files.length || files.some(f => !f.templateId || !f.unsignedPath)
    || (workerSigned && (!sigPath || !fs.existsSync(sigPath)))) {
    throw new ContractRefreshError("Умова завантажена сканом або без шаблону — перерендерити нема з чого", "scan");
  }
  const tpls = await db.select().from(documentTemplatesTable).where(inArray(documentTemplatesTable.id, files.map(f => f.templateId!)));
  if (tpls.some(t => EVENT_KINDS.has(t.kind))) throw eventDoc();
  if (files.some(f => !tpls.some(t => t.id === f.templateId))) throw new ContractRefreshError("Шаблон документа видалено — перерендерити нема з чого", "scan");
  const [worker] = await db.select({ language: workersTable.language }).from(workersTable).where(eq(workersTable.id, c.workerId));
  const lang = contractLang(c.data, worker?.language);
  const bodiesOf = (templateId: number) => (tpls.find(t => t.id === templateId)!.body ?? {}) as Record<string, string>;
  const bodyOf = (templateId: number) => bodiesOf(templateId)[lang] || bodiesOf(templateId).pl || "";

  // посада: явно обрана для документа → інакше посада людини на фабриці умови; «чужу» посаду з іншої фабрики
  // мовчки не підставляємо — так само, як генерація (positionRequired)
  const choice = await contractPositionChoice(c.workerId, c.factoryId);
  // повторна актуалізація без явної посади бере ту, що обрали для документа минулого разу (а не посаду профілю)
  const evs = await db.select({ event: signatureEventsTable.event, extra: signatureEventsTable.extra }).from(signatureEventsTable)
    .where(and(eq(signatureEventsTable.contractId, contractId), inArray(signatureEventsTable.event, ["data_refreshed", "data_refresh_undone"])))
    .orderBy(desc(signatureEventsTable.id));
  type Ev = { batch?: string; positionId?: number | null } | null;
  const undone = new Set(evs.filter(e => e.event === "data_refresh_undone").map(e => (e.extra as Ev)?.batch));
  const lastEv = evs.find(e => e.event === "data_refreshed" && !undone.has((e.extra as Ev)?.batch));
  const lastPositionId = (lastEv?.extra as Ev)?.positionId ?? null;
  let positionId = opts.positionId ?? lastPositionId;
  if (positionId != null) {
    if (!(await db.select({ id: positionsTable.id }).from(positionsTable).where(eq(positionsTable.id, positionId))).length) throw new ContractRefreshError("Посаду не знайдено", "badPosition");
  } else {
    if (choice.needsChoice) throw new ContractRefreshError("Оберіть посаду людини на фабриці умови — зараз підставилась би посада з іншої фабрики", "positionRequired", { profilePositionId: choice.positionId, factoryId: c.factoryId });
    positionId = choice.positionId;
  }
  const official = await resolveContractOfficial(c.factoryId, positionId);
  const gaps = officialGapsFor(official, files.flatMap(f => Object.values(bodiesOf(f.templateId!))));
  if (gaps.length) {
    const LABEL: Record<ContractGap, string> = { clientName: "офіційна назва клієнта", workplace: "місце виконання роботи", duties: "обовʼязки (Czynności) для посади" };
    throw new ContractRefreshError(`Не заповнено «Дані для умов»: ${gaps.map(g => LABEL[g]).join(", ")}`, "officialDataMissing", { gaps, factoryId: c.factoryId, positionId });
  }

  const fresh = await buildContractData(c.workerId, c.factoryId, { dateFrom: c.dateFrom ? String(c.dateFrom) : null, dateTo: c.dateTo ? String(c.dateTo) : null }, c.contractRateBrutto, c.companyId ?? null, positionId);
  const next: Record<string, string> = { ...old };
  for (const k of OFFICIAL_DATA_KEYS) {
    if ((old[k] ?? "") === (fresh[k] ?? "")) continue;
    next[k] = fresh[k] ?? "";
    for (const t of Object.keys(next)) if (t.startsWith(`${k} język:`)) delete next[t]; // переклад старого значення
  }
  // переклад обовʼязків, збережений офісом у «Дані для умов», сильніший за автопереклад
  for (const [k, v] of Object.entries(fresh)) if (k.startsWith("Czynności język:") && v) next[k] = v;
  const bodies = files.map(f => bodyOf(f.templateId!));
  const merged = await addTranslatedValues(next, bodies);
  // переклади обовʼязків без кінцевої крапки (її ставить шаблон): старі «товаров.» → «товаров..» у документі виправляються
  for (const k of Object.keys(merged)) if (k.startsWith("Czynności język:") && merged[k]) merged[k] = trimEndDot(merged[k]!);
  // переклад був, а новий не вийшов (збій перекладача) — не міняємо перекладений текст на польський мовчки
  const { translateConfigured } = await import("./docTranslate");
  const lostTr = Object.keys(old).filter(k => isOfficialKey(k) && k.includes(" język:") && old[k] && !merged[k]);
  if (lostTr.length && translateConfigured()) throw new ContractRefreshError(`Не вдалося перекласти: ${lostTr.join(", ")} — спробуйте ще раз`, "translationFailed", { keys: lostTr });

  const keys = [...new Set([...Object.keys(old), ...Object.keys(merged)])].filter(isOfficialKey).sort();
  const changes: ContractDataChange[] = keys.filter(k => (old[k] ?? null) !== (merged[k] ?? null)).map(k => ({ key: k, from: old[k] ?? null, to: merged[k] ?? null }));
  const result: ContractRefreshResult = { applied: false, status: c.status, positionId, changes, files: 0 };
  if (!changes.length || opts.dryRun) return result;

  const data: Record<string, string> = { ...merged, [DATA_OFFICIAL_REFRESHED]: warsawDateStr() };
  const changedBase = new Set(changes.map(ch => ch.key.split(" język:")[0]!));
  const workerSignatureDataUrl = workerSigned ? `data:image/png;base64,${(await fs.promises.readFile(sigPath!)).toString("base64")}` : undefined;
  type Out = { file: (typeof files)[number]; unsignedName: string; unsigned: Uint8Array; unsignedSha: string; pageCount: number; signedName?: string; signed?: Uint8Array; signedSha?: string };
  const outs: Out[] = [];
  for (const file of files) {
    const body = bodyOf(file.templateId!);
    const used = extractPlaceholderKeys(body);
    if (!used.some(k => changedBase.has(k))) continue; // документ пакета без цих полів (Regulamin) лишається тим самим файлом
    const missing = missingFields(data, used);
    if (missing.length) throw new ContractRefreshError(`Бракує даних для генерації: ${missing.join(", ")}`, "missingFields", { missing });
    const unsigned = await renderHtmlToPdf(substitutePlaceholders(body, data));
    const out: Out = {
      file, unsigned, unsignedName: makeStoredName(`refreshed-${file.id}.pdf`),
      unsignedSha: crypto.createHash("sha256").update(unsigned).digest("hex"), pageCount: (await PDFDocument.load(unsigned)).getPageCount(),
    };
    if (workerSigned) {
      out.signed = await renderHtmlToPdf(substitutePlaceholders(body, data, { workerSignatureDataUrl }));
      out.signedName = makeStoredName(`signed-${file.id}.pdf`);
      out.signedSha = crypto.createHash("sha256").update(out.signed).digest("hex");
    }
    outs.push(out);
  }

  // нові файли — під новими іменами: попередні лишаються на диску, їх шляхи — в події (undoContractDataRefresh)
  const written: string[] = [];
  try {
    for (const o of outs) {
      await fs.promises.writeFile(path.join(CONTRACTS_DIR, o.unsignedName), o.unsigned); written.push(o.unsignedName);
      if (o.signed) { await fs.promises.writeFile(path.join(CONTRACTS_DIR, o.signedName!), o.signed); written.push(o.signedName!); }
    }
    const batch = crypto.randomUUID();
    await db.transaction(async tx => {
      const [moved] = await tx.update(contractsTable).set({ data, updatedAt: new Date() })
        .where(and(eq(contractsTable.id, contractId), eq(contractsTable.status, c.status))).returning({ id: contractsTable.id });
      if (!moved) throw new ContractRefreshError("Умову щойно змінили — оновіть сторінку", "conflict");
      const base = { batch, by: opts.adminId ?? null, positionId, changes, prevMarker: old[DATA_OFFICIAL_REFRESHED] ?? null, status: c.status };
      for (const o of outs) {
        await tx.update(contractFilesTable).set({
          unsignedPath: path.join("contracts", o.unsignedName), unsignedSha256: o.unsignedSha, pageCount: o.pageCount,
          ...(o.signed ? { signedPath: path.join("contracts", o.signedName!), signedSha256: o.signedSha! } : {}),
        }).where(eq(contractFilesTable.id, o.file.id));
        await tx.insert(signatureEventsTable).values({
          contractId, event: "data_refreshed", docSha256: o.signedSha ?? o.unsignedSha,
          extra: { ...base, fileId: o.file.id, previous: { unsignedPath: o.file.unsignedPath, unsignedSha256: o.file.unsignedSha256, signedPath: o.file.signedPath, signedSha256: o.file.signedSha256, pageCount: o.file.pageCount } },
        });
      }
      if (!outs.length) await tx.insert(signatureEventsTable).values({ contractId, event: "data_refreshed", extra: { ...base, fileId: null } });
    });
  } catch (e) {
    for (const name of written) await fs.promises.unlink(path.join(CONTRACTS_DIR, name)).catch(() => {});
    throw e;
  }
  logger.info({ contractId, status: c.status, positionId, files: outs.length, keys: changes.map(ch => ch.key) }, "contract official data refreshed");
  return { ...result, applied: true, files: outs.length };
}

/** Повернути умову до стану перед ОСТАННЬОЮ актуалізацією: попередні файли й попередні значення полів. */
export function undoContractDataRefresh(contractId: number, adminId: number | null): Promise<{ restoredFiles: number; changes: ContractDataChange[] }> {
  return withCompanySignLock(contractId, async () => {
    const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
    if (!c) throw new ContractRefreshError("Умову не знайдено", "notFound");
    if (REFRESH_DEAD.has(c.status)) throw new ContractRefreshError(`Умова в термінальному статусі (${c.status})`, "dead");
    if (c.status === "signed") throw new ContractRefreshError("Умова вже підписана фірмою з новими даними — спершу «Зняти підпис фірми»", "signedByBoth");
    const events = await db.select().from(signatureEventsTable)
      .where(and(eq(signatureEventsTable.contractId, contractId), inArray(signatureEventsTable.event, ["data_refreshed", "data_refresh_undone"])))
      .orderBy(desc(signatureEventsTable.id));
    // відкат іде кроками: остання актуалізація, яку ще не скасували (події йдуть від нових до старих)
    const undone = new Set(events.filter(e => e.event === "data_refresh_undone").map(e => (e.extra as { batch?: string } | null)?.batch));
    const last = events.find(e => e.event === "data_refreshed" && !undone.has((e.extra as { batch?: string } | null)?.batch));
    if (!last) throw new ContractRefreshError("Немає актуалізації, яку можна скасувати", "nothingToUndo");
    type Extra = { batch: string; fileId: number | null; changes: ContractDataChange[]; prevMarker?: string | null; status?: string; previous?: { unsignedPath: string | null; unsignedSha256: string | null; signedPath: string | null; signedSha256: string | null; pageCount: number | null } };
    const batch = (last.extra as Extra).batch;
    const evs = events.filter(e => e.event === "data_refreshed" && (e.extra as Extra).batch === batch);
    const changes = (last.extra as Extra).changes ?? [];
    const cur = (c.data ?? {}) as Record<string, string>;
    const changed = () => new ContractRefreshError("Після актуалізації умову міняли (дати, підпис) — автоматично повернути не можна", "changedSince");
    // статус змінився (напр., працівник підписав після актуалізації) — підписаний текст уже з новими даними
    if (changes.some(ch => (cur[ch.key] ?? null) !== ch.to) || ((last.extra as Extra).status ?? c.status) !== c.status) throw changed();
    const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
    const restore: { id: number; previous: NonNullable<Extra["previous"]> }[] = [];
    for (const ev of evs) {
      const x = ev.extra as Extra;
      if (x.fileId == null || !x.previous) continue;
      const f = files.find(ff => ff.id === x.fileId);
      if (!f || (f.signedSha256 ?? f.unsignedSha256) !== ev.docSha256) throw changed();
      for (const pth of [x.previous.unsignedPath, x.previous.signedPath]) {
        if (pth && !fs.existsSync(path.join(UPLOADS_ROOT, pth))) throw new ContractRefreshError("Попереднього файла вже немає на диску", "fileGone");
      }
      restore.push({ id: f.id, previous: x.previous });
    }
    const data: Record<string, string> = { ...cur };
    for (const ch of changes) { if (ch.from == null) delete data[ch.key]; else data[ch.key] = ch.from; }
    const prevMarker = (last.extra as Extra).prevMarker;
    if (prevMarker) data[DATA_OFFICIAL_REFRESHED] = prevMarker; else delete data[DATA_OFFICIAL_REFRESHED];
    await db.transaction(async tx => {
      const [moved] = await tx.update(contractsTable).set({ data, updatedAt: new Date() })
        .where(and(eq(contractsTable.id, contractId), eq(contractsTable.status, c.status))).returning({ id: contractsTable.id });
      if (!moved) throw new ContractRefreshError("Умову щойно змінили — оновіть сторінку", "conflict");
      for (const r of restore) {
        await tx.update(contractFilesTable).set({
          unsignedPath: r.previous.unsignedPath, unsignedSha256: r.previous.unsignedSha256, signedPath: r.previous.signedPath,
          signedSha256: r.previous.signedSha256, pageCount: r.previous.pageCount,
        }).where(eq(contractFilesTable.id, r.id));
      }
      await tx.insert(signatureEventsTable).values({ contractId, event: "data_refresh_undone", extra: { batch, by: adminId, changes } });
    });
    logger.info({ contractId, files: restore.length }, "contract official data refresh undone");
    return { restoredFiles: restore.length, changes };
  });
}

// ── Зміна підписанта фірми ────────────────────────────────────────────────────
// 17.12.2026, рішення власника: документи ESO (Euro Support Outsourcing) від фірми підписує Yuriy Sydorchuk
// замість Tetiany Sydorchuk — печатка та сама, новий лише підпис у картинці uploads/company/stamp-<id>.png.
// Уже згенеровані документи приводяться до ЧИННОГО підписанта без зміни статусу й без нового підпису
// працівника: у знімку даних міняється лише «Reprezentant firmy» (на чинного з картки фірми), файли
// перерендерюються — підписаний обома з підписом працівника й чинною печаткою, підписаний працівником — лише
// з його підписом, чернетка з печаткою (zaświadczenie, ZCNA) — з чинною печаткою.
// Це єдиний шлях, що міняє файл, підписаний обома, без «Зняти підпис фірми» (#67): змісту умови він не чіпає,
// і це ПЕРЕВІРЯЄТЬСЯ — текст нового PDF мусить збігтися зі старим (окрім імені представника). Розбіжність
// (шаблон правили після генерації; умова без `_lang`, а мова бота людини вже інша) = відмова `textDrift`.
// Для умови без `_lang` мова добирається за текстом старого файла й записується в знімок.
// Попередні файли з диска не зникають — їхні шляхи лежать у події `company_restamped`.
const REPRESENTATIVE_KEY = "Reprezentant firmy";
export class ContractRestampError extends Error {
  code: string; extra: Record<string, unknown>;
  constructor(message: string, code: string, extra: Record<string, unknown> = {}) { super(message); this.code = code; this.extra = extra; }
}
export type RestampDrift = { fileId: number; title: string; which: "unsigned" | "signed"; old: string; fresh: string };
export type ContractRestampResult = {
  applied: boolean; status: string; lang: Lang; langFixed: boolean;
  representative: { from: string; to: string } | null;
  files: { fileId: number; title: string; unsigned: boolean; signed: boolean }[];
  drift: RestampDrift[];
};
export function restampCompanySignature(contractId: number, opts: { adminId?: number | null; dryRun?: boolean; allowDrift?: boolean } = {}): Promise<ContractRestampResult> {
  return withCompanySignLock(contractId, () => restampCompanySignatureLocked(contractId, opts));
}
async function restampCompanySignatureLocked(contractId: number, opts: { adminId?: number | null; dryRun?: boolean; allowDrift?: boolean }): Promise<ContractRestampResult> {
  const { pdfTextAndImages } = await import("./pdfText");
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!c) throw new ContractRestampError("Умову не знайдено", "notFound");
  if (REFRESH_DEAD.has(c.status)) throw new ContractRestampError(`Умова в термінальному статусі (${c.status})`, "dead");
  const old = (c.data ?? {}) as Record<string, string>;
  const files = (await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId))).filter(f => f.templateId);
  const scan = (why: string) => new ContractRestampError(why, "scan");
  if ((old as Record<string, unknown>).imported === true || !files.length) throw scan("Документ завантажено сканом або без шаблону — перерендерити нема з чого");
  const tpls = await db.select().from(documentTemplatesTable).where(inArray(documentTemplatesTable.id, files.map(f => f.templateId!)));
  if (files.some(f => !tpls.some(t => t.id === f.templateId))) throw scan("Шаблон документа видалено — перерендерити нема з чого");
  const signedByBoth = c.status === "signed";
  const hasSigned = files.some(f => f.signedPath);
  const sigPath = c.workerSignaturePath ? path.join(UPLOADS_ROOT, c.workerSignaturePath) : null;
  // підписаний файл без PNG підпису працівника = підписаний скан поверх згенерованого пакета
  if (hasSigned && (!sigPath || !fs.existsSync(sigPath))) throw scan("Підписаний файл є, а підпису працівника в системі немає (скан) — перерендерити нема з чого");
  const workerSignatureDataUrl = hasSigned ? `data:image/png;base64,${(await fs.promises.readFile(sigPath!)).toString("base64")}` : undefined;
  const stamp = await companyStampDataUrl(c.companyId ?? null);
  // без картинки не відрізнити чернетку з печаткою від чернетки без неї — і підписаний обома файл лишився б без підпису фірми
  if (!stamp) throw new ContractRestampError("Печатка фірми не знайдена (uploads/company/stamp-<companyId>.png або COMPANY_STAMP_PNG)", "noStamp");

  const [company] = c.companyId ? await db.select({ representative: companiesTable.representative }).from(companiesTable).where(eq(companiesTable.id, c.companyId)) : [];
  const newRep = company?.representative?.trim() ?? "";
  const oldRep = (old[REPRESENTATIVE_KEY] ?? "").trim();
  const representative = newRep && oldRep && oldRep !== newRep ? { from: oldRep, to: newRep } : null;
  const data: Record<string, string> = representative ? { ...old, [REPRESENTATIVE_KEY]: representative.to } : old;

  const [worker] = await db.select({ language: workersTable.language }).from(workersTable).where(eq(workersTable.id, c.workerId));
  const primary = contractLang(c.data, worker?.language);
  const explicitLang = typeof (old as Record<string, unknown>)[DATA_LANG] === "string" && (LANGS as string[]).includes(old[DATA_LANG]!);
  const bodiesOf = (templateId: number) => (tpls.find(t => t.id === templateId)!.body ?? {}) as Record<string, string>;
  // без маркера мови документ міг бути зібраний іншою мовою, ніж теперішня мова бота, — перебираємо мови шаблонів
  const langs: Lang[] = explicitLang ? [primary] : [primary, ...LANGS.filter(l => l !== primary && files.some(f => bodiesOf(f.templateId!)[l]))];

  // що саме перезбирати, вирішуємо ОДИН раз для всіх мов-кандидатів: інакше мова, у чиєму тексті шаблону немає
  // представника чи підпису фірми, «збіглась» би лише тому, що файл не перезбирався (ревʼю codex 17.12.2026)
  const needOf = new Map(files.map(f => {
    const bodies = langs.map(l => bodiesOf(f.templateId!)[l] || bodiesOf(f.templateId!).pl || "");
    return [f.id, {
      usesRep: !!representative && bodies.some(b => extractPlaceholderKeys(b).includes(REPRESENTATIVE_KEY)),
      hasCompanySig: bodies.some(b => COMPANY_SIG_RE.test(b)),
    }] as const;
  }));
  const readOld = async (rel: string | null) => {
    const p = rel ? path.join(UPLOADS_ROOT, rel) : null;
    return p && fs.existsSync(p) ? new Uint8Array(await fs.promises.readFile(p)) : null;
  };
  const swapRep = (t: string) => {
    if (!representative) return t;
    const strip = (v: string) => v.normalize("NFC").replace(/\s+/g, "");
    return t.split(strip(representative.from)).join(strip(representative.to));
  };
  type Out = { file: (typeof files)[number]; unsigned?: Uint8Array; unsignedName?: string; unsignedSha?: string; pageCount?: number; signed?: Uint8Array; signedName?: string; signedSha?: string };
  const build = async (lang: Lang) => {
    const outs: Out[] = []; const drift: RestampDrift[] = [];
    const check = async (file: (typeof files)[number], which: "unsigned" | "signed", oldBytes: Uint8Array | null, fresh: Uint8Array, usesRep: boolean) => {
      if (!oldBytes) { drift.push({ fileId: file.id, title: file.title, which, old: "(попереднього файла немає на диску)", fresh: "" }); return; }
      const was = await pdfTextAndImages(oldBytes), now = await pdfTextAndImages(fresh);
      const want = usesRep ? swapRep(was.text) : was.text, got = now.text;
      if (want !== got) {
        let i = 0; while (i < want.length && i < got.length && want[i] === got[i]) i++;
        drift.push({ fileId: file.id, title: file.title, which, old: want.slice(Math.max(0, i - 60), i + 120), fresh: got.slice(Math.max(0, i - 60), i + 120) });
      } else if (was.images !== now.images) {
        // текст той самий, а картинок інша кількість: зник чи зʼявився підпис (шаблон лишився без місця підпису тощо)
        drift.push({ fileId: file.id, title: file.title, which, old: `зображень у файлі: ${was.images}`, fresh: `зображень у файлі: ${now.images}` });
      }
    };
    for (const file of files) {
      const tpl = tpls.find(t => t.id === file.templateId)!;
      const body = bodiesOf(tpl.id)[lang] || bodiesOf(tpl.id).pl || "";
      const { usesRep, hasCompanySig } = needOf.get(file.id)!;
      const oldUnsigned = await readOld(file.unsignedPath);
      // печатка на чернетці (stampDraftWithCompany): у старому превʼю на одне зображення більше, ніж у тому самому
      // документі без печатки
      let stampedDraft = false;
      if (hasCompanySig && oldUnsigned) {
        const bare = await renderHtmlToPdf(substitutePlaceholders(body, data));
        stampedDraft = (await pdfTextAndImages(oldUnsigned)).images > (await pdfTextAndImages(bare)).images;
      }
      const needUnsigned = !!file.unsignedPath && (usesRep || stampedDraft);
      const needSigned = !!file.signedPath && (usesRep || (signedByBoth && hasCompanySig));
      if (!needUnsigned && !needSigned) continue;
      const out: Out = { file };
      if (needUnsigned) {
        out.unsigned = await renderHtmlToPdf(substitutePlaceholders(body, data, stampedDraft ? { companyStampDataUrl: stamp } : {}));
        out.unsignedName = makeStoredName(`restamped-${file.id}.pdf`);
        out.unsignedSha = crypto.createHash("sha256").update(out.unsigned).digest("hex");
        out.pageCount = (await PDFDocument.load(out.unsigned)).getPageCount();
        await check(file, "unsigned", oldUnsigned, out.unsigned, usesRep);
      }
      if (needSigned) {
        // підпис керівника BHP — лише документу, який фірма підписала вже ПРИ ЦЬОМУ файлі підпису: Karta szkolenia,
        // підписана до його появи (06.12.2026), лишається без нього. Файл замінили пізніше — підпису не ставимо, і
        // звірка кількості зображень відмовить, а не підмінить підпис мовчки (ревʼю codex / agy 17.12.2026)
        const supPath = signedByBoth && SUPERVISOR_SIG_RE.test(body) ? supervisorSignaturePath() : null;
        const supervisor = supPath && c.companySignedAt && c.companySignedAt >= (await fs.promises.stat(supPath)).mtime ? await supervisorSignatureDataUrl() : undefined;
        out.signed = await renderHtmlToPdf(substitutePlaceholders(body, data, signedByBoth
          ? { workerSignatureDataUrl, companyStampDataUrl: stamp, supervisorSignatureDataUrl: supervisor } : { workerSignatureDataUrl }));
        const oldSigned = await readOld(file.signedPath);
        out.signedName = makeStoredName(`signed-${file.id}.pdf`);
        out.signedSha = crypto.createHash("sha256").update(out.signed).digest("hex");
        await check(file, "signed", oldSigned, out.signed, usesRep);
      }
      outs.push(out);
    }
    return { lang, outs, drift };
  };
  let plan = await build(langs[0]!);
  for (const lang of langs.slice(1)) {
    if (!plan.drift.length) break;
    const alt = await build(lang);
    if (!alt.drift.length) plan = alt;
  }
  // маркер мови дописуємо лише доведеній: звірено текст КОЖНОГО документа пакета. Мова, якою жоден шаблон пакета
  // не має тексту, насправді дала польський документ — так і записуємо, щоб пізніший переклад шаблону його не змінив
  const provenLang: Lang = files.some(f => bodiesOf(f.templateId!)[plan.lang]) ? plan.lang : "pl";
  const langFixed = !explicitLang && !plan.drift.length && plan.outs.length === files.length
    && plan.outs.every(o => (o.unsigned || !o.file.unsignedPath) && (o.signed || !o.file.signedPath));
  const result: ContractRestampResult = {
    applied: false, status: c.status, lang: langFixed ? provenLang : plan.lang, langFixed, representative, drift: plan.drift,
    files: plan.outs.map(o => ({ fileId: o.file.id, title: o.file.title, unsigned: !!o.unsigned, signed: !!o.signed })),
  };
  if (opts.dryRun || !plan.outs.length) return result;
  // allowDrift — свідоме рішення по конкретній умові; без маркера мови воно не діє: мову не доведено, і документ
  // міг би вийти іншою мовою, ніж підписаний
  if (plan.drift.length && (!opts.allowDrift || !explicitLang)) {
    throw new ContractRestampError("Текст документа після перерендеру відрізняється від підписаного — шаблон міняли після генерації або мова документа інша", "textDrift", { drift: plan.drift });
  }

  const written: string[] = [];
  try {
    for (const o of plan.outs) {
      if (o.unsigned) { await fs.promises.writeFile(path.join(CONTRACTS_DIR, o.unsignedName!), o.unsigned); written.push(o.unsignedName!); }
      if (o.signed) { await fs.promises.writeFile(path.join(CONTRACTS_DIR, o.signedName!), o.signed); written.push(o.signedName!); }
    }
    const batch = crypto.randomUUID();
    // у data дописуємо лише свої ключі (jsonb ||): паралельна зміна дат пише в той самий обʼєкт
    const patch = { ...(representative ? { [REPRESENTATIVE_KEY]: representative.to } : {}), ...(langFixed ? { [DATA_LANG]: provenLang } : {}) };
    await db.transaction(async tx => {
      const [moved] = await tx.update(contractsTable).set({ data: sql`${contractsTable.data} || ${JSON.stringify(patch)}::jsonb`, updatedAt: new Date() })
        .where(and(eq(contractsTable.id, contractId), eq(contractsTable.status, c.status))).returning({ id: contractsTable.id });
      if (!moved) throw new ContractRestampError("Умову щойно змінили — оновіть сторінку", "conflict");
      for (const o of plan.outs) {
        // файл за час рендеру не міняли (печатка на чернетку, дати, підпис працівника йдуть без нашого замка)
        const [same] = await tx.update(contractFilesTable).set({
          ...(o.unsigned ? { unsignedPath: path.join("contracts", o.unsignedName!), unsignedSha256: o.unsignedSha!, pageCount: o.pageCount! } : {}),
          ...(o.signed ? { signedPath: path.join("contracts", o.signedName!), signedSha256: o.signedSha! } : {}),
        }).where(and(eq(contractFilesTable.id, o.file.id),
          sql`${contractFilesTable.unsignedPath} is not distinct from ${o.file.unsignedPath}`, sql`${contractFilesTable.unsignedSha256} is not distinct from ${o.file.unsignedSha256}`,
          sql`${contractFilesTable.signedPath} is not distinct from ${o.file.signedPath}`, sql`${contractFilesTable.signedSha256} is not distinct from ${o.file.signedSha256}`))
          .returning({ id: contractFilesTable.id });
        if (!same) throw new ContractRestampError("Файл умови щойно змінили — оновіть сторінку", "conflict");
        await tx.insert(signatureEventsTable).values({
          contractId, event: "company_restamped", docSha256: o.signedSha ?? o.unsignedSha,
          extra: {
            batch, by: opts.adminId ?? null, fileId: o.file.id, status: c.status, representative, lang: result.lang, langFixed, drift: plan.drift.some(d => d.fileId === o.file.id),
            previous: { unsignedPath: o.file.unsignedPath, unsignedSha256: o.file.unsignedSha256, signedPath: o.file.signedPath, signedSha256: o.file.signedSha256, pageCount: o.file.pageCount },
          },
        });
      }
    });
  } catch (e) {
    for (const name of written) await fs.promises.unlink(path.join(CONTRACTS_DIR, name)).catch(() => {});
    throw e;
  }
  logger.info({ contractId, status: c.status, files: plan.outs.length, representative: !!representative, lang: plan.lang }, "company signer updated — files re-rendered with the current stamp");
  return { ...result, applied: true };
}

// ── Підпис працівника ─────────────────────────────────────────────────────────
// Зберігає PNG на диск (доказова база), перерендерює кожен файл пакета з
// підставленим підписом у місце {%Podpis odręczny pracownik(a)%}. Статус →
// worker_signed (НЕ signed — компанія підписує у відповідь, finalizeContractSignature).
export function applyWorkerSignature(contractId: number, signaturePngBase64: string): Promise<{ signedFiles: number }> {
  return withCompanySignLock(contractId, () => applyWorkerSignatureLocked(contractId, signaturePngBase64));
}
async function applyWorkerSignatureLocked(contractId: number, signaturePngBase64: string): Promise<{ signedFiles: number }> {
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!contract) throw new Error("Пакет не знайдено");
  // офіс повернув попередній підпис, поки людина підписувала за новим лінком, — чинний файл не перезаписуємо
  const lastResign = ((contract.data as { _resigned?: ResignEntry[] } | null)?._resigned ?? []).at(-1);
  if (lastResign?.undoneAt && ["worker_signed", "signed"].includes(contract.status)) throw new Error("Лінк відкликано.");

  const b64 = signaturePngBase64.replace(/^data:image\/png;base64,/, "");
  const sigBytes = Buffer.from(b64, "base64");
  if (sigBytes.length < 8 || sigBytes.toString("latin1", 0, 8) !== "\x89PNG\r\n\x1a\n") {
    throw new Error("Підпис має бути PNG-зображенням");
  }
  const sigStoredName = makeStoredName(`sig-${contractId}.png`);
  const sigPath = path.join("signatures", sigStoredName);
  await fs.promises.writeFile(path.join(SIGNATURES_DIR, sigStoredName), sigBytes);
  const workerSignatureDataUrl = `data:image/png;base64,${sigBytes.toString("base64")}`;

  const [worker] = await db.select().from(workersTable).where(eq(workersTable.id, contract.workerId));
  const lang = contractLang(contract.data, worker?.language);
  const data = contract.data as Record<string, string>;
  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));

  let signedCount = 0;
  for (const file of files) {
    if (!file.templateId) continue;
    const [tpl] = await db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.id, file.templateId));
    if (!tpl) continue;
    const body = (tpl.body as Record<string, string>)[lang] || (tpl.body as Record<string, string>).pl || "";
    const hasWorkerSpot = WORKER_SIG_RE.test(body);
    const pdf = await renderHtmlToPdf(substitutePlaceholders(body, data, { workerSignatureDataUrl }));
    const sha256 = crypto.createHash("sha256").update(pdf).digest("hex");
    const storedName = makeStoredName(`signed-${file.id}.pdf`);
    await fs.promises.writeFile(path.join(CONTRACTS_DIR, storedName), pdf);
    await db.update(contractFilesTable).set({ signedPath: path.join("contracts", storedName), signedSha256: sha256 }).where(eq(contractFilesTable.id, file.id));
    if (hasWorkerSpot) signedCount++;
  }

  await db.update(contractsTable).set({
    status: "worker_signed", signedAt: new Date(), workerSignaturePath: sigPath, updatedAt: new Date(),
  }).where(eq(contractsTable.id, contractId));
  logger.info({ contractId, signedFiles: signedCount }, "worker signature applied (awaiting company countersignature)");
  await contractLegalityChanged(contract.workerId);
  return { signedFiles: signedCount };
}

// Статус умови змінився (підпис працівника / фірми / скасування) → вісь «умова» в кеші легальності
// перераховується одразу, а не нічним кроном (зголошення #54: після підпису фірми профіль ще півдня
// показував «Чекає підпису фірми»). Динамічний імпорт — documentEvents тягне движок, що читає умови.
export async function contractLegalityChanged(workerId: number): Promise<void> {
  try { await (await import("./documentEvents")).workerLegalityChanged(workerId); }
  catch (err) { logger.warn({ err: String(err), workerId }, "legality recompute after contract change failed"); }
}

// ── Фінальний підпис компанії ─────────────────────────────────────────────────
// Лише зі статусу worker_signed. Перерендерює кожен файл ЩЕ РАЗ — тепер з
// ОБОМА підписами (worker з collectedWorkerSignaturePath + печатка компанії з
// COMPANY_STAMP_PNG, best-effort якщо не налаштована — не блокує статус),
// переводить у термінальний signed, супersede-ить попередню версію в
// межах (workerId, factoryId)-ланцюга.
// Печатка+підпис нашої фірми: uploads/company/stamp-<companyId>.png, фолбек COMPANY_STAMP_PNG.
function supervisorSignaturePath(): string | null {
  const own = path.join(UPLOADS_ROOT, "company", "bhp-supervisor.png");
  const p = fs.existsSync(own) ? own : process.env.BHP_SUPERVISOR_SIGNATURE_PNG;
  return p && fs.existsSync(p) ? p : null;
}
async function supervisorSignatureDataUrl(): Promise<string | undefined> {
  const p = supervisorSignaturePath();
  return p ? `data:image/png;base64,${(await fs.promises.readFile(p)).toString("base64")}` : undefined;
}
async function companyStampDataUrl(companyId: number | null): Promise<string | undefined> {
  const perCompany = companyId ? path.join(UPLOADS_ROOT, "company", `stamp-${companyId}.png`) : null;
  const stampPath = perCompany && fs.existsSync(perCompany) ? perCompany : process.env.COMPANY_STAMP_PNG;
  if (!stampPath || !fs.existsSync(stampPath)) return undefined;
  return `data:image/png;base64,${(await fs.promises.readFile(stampPath)).toString("base64")}`;
}

// Печатка фірми на ЧЕРНЕТКУ (до підпису працівника) — для документів, які фірма
// видає першою (zaświadczenie o zatrudnieniu, wypowiedzenie): перерендер unsigned-файлів
// з печаткою + статус approved (готово до відправки на підпис). Best-effort щодо самої
// картинки: без файла печатки статус усе одно просувається.
export async function stampDraftWithCompany(contractId: number, adminId: number | null): Promise<{ stamped: boolean }> {
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!contract) throw new Error("Пакет не знайдено");
  if (!["draft", "pending_approval", "approved"].includes(contract.status)) throw new Error(`Печатку на чернетку можна поставити лише до відправки (поточний статус: ${contract.status})`);
  const stamp = await companyStampDataUrl(contract.companyId ?? null);
  const [worker] = await db.select().from(workersTable).where(eq(workersTable.id, contract.workerId));
  const lang = contractLang(contract.data, worker?.language);
  const data = contract.data as Record<string, string>;
  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  let stamped = 0;
  for (const file of files) {
    if (!file.templateId) continue;
    const [tpl] = await db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.id, file.templateId));
    if (!tpl) continue;
    const body = (tpl.body as Record<string, string>)[lang] || (tpl.body as Record<string, string>).pl || "";
    if (!stamp || !COMPANY_SIG_RE.test(body)) continue;
    const pdf = await renderHtmlToPdf(substitutePlaceholders(body, data, { companyStampDataUrl: stamp }));
    const sha256 = crypto.createHash("sha256").update(pdf).digest("hex");
    const storedName = makeStoredName(`${tpl.kind}-${tpl.id}-stamped.pdf`);
    await fs.promises.writeFile(path.join(CONTRACTS_DIR, storedName), pdf);
    const old = file.unsignedPath;
    await db.update(contractFilesTable).set({ unsignedPath: path.join("contracts", storedName), unsignedSha256: sha256 }).where(eq(contractFilesTable.id, file.id));
    if (old) await fs.promises.unlink(path.join(UPLOADS_ROOT, old)).catch(() => {});
    stamped++;
  }
  // умовно: якщо пакет тим часом уже відправили (sent), статус не відкочуємо
  await db.update(contractsTable).set({ status: "approved", approvedBy: adminId, approvedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(contractsTable.id, contractId), inArray(contractsTable.status, ["draft", "pending_approval", "approved"])));
  return { stamped: stamped > 0 };
}

// Надіслати на підпис (лінк /sign/:token у Telegram): усі sendable пакети тієї ж людини —
// одним токеном. Винесено з routes/contracts.ts, бо те саме робить дія задачі (taskResolve).
// bundle=false (дія задачі для подієвого документа) — лише цей пакет, без «причепу» інших
// чернеток працівника, які офіс ще може редагувати.
// `sent` теж sendable (11.10.2026): повторне надсилання вже відправленого пакета (лінк жив 72 год,
// людина загубила повідомлення) — без перегенерації: старий токен ревокується, новий лінк — у бот.
export const CONTRACT_SENDABLE = ["draft", "pending_approval", "approved", "sent"] as const;
export async function sendContractForSignature(contractId: number, adminId: number | null, opts: { bundle?: boolean } = {}): Promise<{ token: string; link: string | null; notified: boolean; bundledCount: number }> {
  const SENDABLE: readonly string[] = CONTRACT_SENDABLE;
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!contract) throw new Error("Умову не знайдено");
  if (!SENDABLE.includes(contract.status)) throw new Error(`Надіслати на підпис можна лише з draft/pending_approval/approved/sent (поточний: ${contract.status})`);
  const { signatureTokensTable, signatureEventsTable } = await import("@workspace/db");
  const { ne } = await import("drizzle-orm");
  const siblings = opts.bundle === false ? [] : await db.select({ id: contractsTable.id }).from(contractsTable)
    .where(and(eq(contractsTable.workerId, contract.workerId), inArray(contractsTable.status, SENDABLE), ne(contractsTable.id, contractId)));
  const bundle = [contractId, ...siblings.map(s => s.id)];
  await db.update(signatureTokensTable).set({ revokedAt: new Date() }).where(inArray(signatureTokensTable.contractId, bundle));
  const { randomInviteCode } = await import("../lib/invite");
  const token = randomInviteCode(24); // ~120 біт ентропії — токен є єдиною авторизацією /sign/:token
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
  const [tokenRow] = await db.insert(signatureTokensTable).values({
    token, contractId, extraContractIds: siblings.length ? siblings.map(s => s.id) : null, expiresAt, createdBy: adminId,
  }).returning();
  await db.insert(signatureEventsTable).values(bundle.map(cid => ({ contractId: cid, tokenId: tokenRow!.id, event: "token_created" })));
  const [worker] = await db.select({ telegramId: workersTable.telegramId, language: workersTable.language }).from(workersTable).where(eq(workersTable.id, contract.workerId));
  const base = (process.env.WEB_APP_URL ?? "").replace(/\/$/, "");
  const link = base ? `${base}/sign/${token}` : null;
  let notified = false;
  let sent: { messageId: number; at: string } | null = null;
  if (worker?.telegramId && link) { const { sendSignLinkMessage } = await import("../bot/notify"); sent = await sendSignLinkMessage(worker.telegramId, worker.language ?? "uk", link); notified = sent != null; }
  // куди й як пішов лінк — для «рапорту підписання» (21.12.2026). Без Telegram лінк лише повертається
  // офісу (channel=panel) — передав його людині вже офіс; сам лінк (секрет) у журнал не пишемо.
  await db.insert(signatureEventsTable).values(bundle.map(cid => ({
    contractId: cid, tokenId: tokenRow!.id, event: "link_sent",
    extra: {
      // none = лінк не сформовано (на сервері нема WEB_APP_URL) — нікуди не пішов
      channel: !link ? "none" : worker?.telegramId ? "telegram" : "panel",
      delivered: notified, chatId: worker?.telegramId ?? null,
      messageId: sent?.messageId ?? null, telegramAt: sent?.at ?? null,
      expiresAt: expiresAt.toISOString(), by: adminId, bundle,
    },
  }))).catch(err => logger.warn({ err: String(err), contractId }, "link_sent event failed"));
  await db.update(contractsTable).set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
    .where(and(inArray(contractsTable.id, bundle), inArray(contractsTable.status, [...CONTRACT_SENDABLE]))); // поки слали — офіс міг повернути підпис (#102)
  return { token, link, notified, bundledCount: siblings.length };
}

/**
 * Підписати заново (зголошення #43, 13.11.2026): підпис працівника непридатний (крапочки) — підписану умову
 * повертаємо на підпис тим самим документом. Старий підписаний стан не стирається: шляхи підписаних PDF,
 * час і PNG підпису лягають у `data._resigned[]` (файли лишаються на диску), у contract_files підписані
 * шляхи знімаються (знову віддається unsigned PDF), токени попереднього підпису ревокуються, подія
 * `resigned` — у signature_events. Далі — звичайний sendContractForSignature без бандлу.
 */
export function resignContract(contractId: number, adminId: number | null): Promise<{ token: string; link: string | null; notified: boolean; bundledCount: number; previousStatus: string }> {
  return withCompanySignLock(contractId, () => resignContractLocked(contractId, adminId));
}
async function resignContractLocked(contractId: number, adminId: number | null): Promise<{ token: string; link: string | null; notified: boolean; bundledCount: number; previousStatus: string }> {
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!c) throw new Error("Умову не знайдено");
  if (!["worker_signed", "signed"].includes(c.status)) throw new Error(`Підписати заново можна лише підписану умову (поточний статус: ${c.status})`);
  const files = await db.select({ id: contractFilesTable.id, unsignedPath: contractFilesTable.unsignedPath, signedPath: contractFilesTable.signedPath, signedSha256: contractFilesTable.signedSha256 }).from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  // завантажений скан (чи умова з HRappka без файлу) не має непідписаного PDF: «заново» зняло б єдиний файл,
  // і людина отримала б на підпис порожній пакет (зголошення #102 — скан зник з профілю)
  if (!files.length || files.some(f => !f.unsignedPath)) throw new Error("Цю умову підписано не в системі (завантажений скан) — заново підписати її не можна. Згенеруйте нову умову або завантажте новий підписаний скан");
  const data = (c.data ?? {}) as Record<string, unknown>;
  const history = Array.isArray(data._resigned) ? data._resigned as unknown[] : [];
  history.push({
    at: new Date().toISOString(), by: adminId, status: c.status, signedAt: c.signedAt, companySignedAt: c.companySignedAt, companySignedBy: c.companySignedBy,
    workerSignaturePath: c.workerSignaturePath, files: files.filter(f => f.signedPath).map(f => ({ fileId: f.id, signedPath: f.signedPath, signedSha256: f.signedSha256 })),
  });
  // одна транзакція (ревʼю codex): історія, зняття підписаних шляхів і подія — або все, або нічого
  await db.transaction(async tx => {
    await tx.update(contractsTable).set({
      status: "approved", signedAt: null, workerSignaturePath: null, companySignedBy: null, companySignedAt: null,
      data: { ...data, _resigned: history }, updatedAt: new Date(),
    }).where(eq(contractsTable.id, contractId));
    await tx.update(contractFilesTable).set({ signedPath: null, signedSha256: null }).where(eq(contractFilesTable.contractId, contractId));
    await tx.insert(signatureEventsTable).values({ contractId, event: "resigned" });
  });
  await contractLegalityChanged(c.workerId);
  const r = await sendContractForSignature(contractId, adminId, { bundle: false });
  return { ...r, previousStatus: c.status };
}

/**
 * Скасувати «Підписати заново» (зголошення #102): натиснули помилково, а людина ще не підписала — повертаємо
 * попередній підписаний стан з останнього нескасованого запису `data._resigned[]` (статус, час, підписи, файли),
 * новий лінк гасимо. Запис історії лишається з позначкою `undoneAt`.
 */
type ResignEntry = {
  at: string; status: string; signedAt: string | null; companySignedAt: string | null; companySignedBy: number | null;
  workerSignaturePath: string | null; files: { fileId: number; signedPath: string; signedSha256: string | null }[]; undoneAt?: string; undoneBy?: number | null;
};
export function undoResignContract(contractId: number, adminId: number | null): Promise<Contract> {
  return withCompanySignLock(contractId, () => undoResignContractLocked(contractId, adminId));
}
async function undoResignContractLocked(contractId: number, adminId: number | null): Promise<Contract> {
  const { signatureTokensTable } = await import("@workspace/db");
  const updated = await db.transaction(async tx => {
    const [c] = await tx.select().from(contractsTable).where(eq(contractsTable.id, contractId)).for("update");
    if (!c) throw new Error("Умову не знайдено");
    if (!["approved", "sent"].includes(c.status)) throw new Error(`Повернути попередній підпис можна, лише поки умову не підписано заново (поточний статус: ${c.status})`);
    const history = ((c.data as Record<string, unknown> | null)?._resigned ?? []) as ResignEntry[];
    const last = history.at(-1);
    if (!last || last.undoneAt) throw new Error("Цю умову не надсилали на повторний підпис");
    for (const f of last.files) {
      if (!fs.existsSync(path.join(UPLOADS_ROOT, f.signedPath))) throw new Error("Попередній підписаний файл не знайдено на диску");
      await tx.update(contractFilesTable).set({ signedPath: f.signedPath, signedSha256: f.signedSha256 })
        .where(and(eq(contractFilesTable.id, f.fileId), eq(contractFilesTable.contractId, contractId)));
    }
    const marked = [...history.slice(0, -1), { ...last, undoneAt: new Date().toISOString(), undoneBy: adminId }];
    const [row] = await tx.update(contractsTable).set({
      status: last.status as Contract["status"], signedAt: last.signedAt ? new Date(last.signedAt) : null, workerSignaturePath: last.workerSignaturePath,
      companySignedAt: last.companySignedAt ? new Date(last.companySignedAt) : null, companySignedBy: last.companySignedBy,
      data: sql`${contractsTable.data} || ${JSON.stringify({ _resigned: marked })}::jsonb`, updatedAt: new Date(),
    }).where(eq(contractsTable.id, contractId)).returning();
    await tx.update(signatureTokensTable).set({ revokedAt: new Date() })
      .where(and(sql`(${signatureTokensTable.contractId} = ${contractId} or ${signatureTokensTable.extraContractIds} @> ${JSON.stringify([contractId])}::jsonb)`,
        isNull(signatureTokensTable.usedAt), isNull(signatureTokensTable.revokedAt)));
    await tx.insert(signatureEventsTable).values({ contractId, event: "resign_undone", extra: { by: adminId } });
    return row!;
  });
  await contractLegalityChanged(updated.workerId);
  return updated;
}

// «Зняти підпис фірми» (зголошення #67, рішення власника 08.12.2026): умову підписано обома, а дату треба
// виправити. Підписаний обома файл сам не змінюється (updateContractDates пише лише в базу), тож фірма знімає
// СВІЙ підпис: signed → worker_signed, файли перерендерюються з підписом працівника без печатки. Далі офіс
// міняє дати (у worker_signed вони потрапляють і у файл) і підписує від фірми знову. Підпис працівника лишається.
// Лише звичайний пакет, підписаний у системі: подієві документи (аннекс уже подовжив оригінал, zaświadczenie /
// wypowiedzenie з автопідписом) і завантажені скани так не відкриваються. Старі файли з печаткою лишаються на
// диску, їхні шляхи — в історії `data._companyUnsigned`.
export const DATA_COMPANY_UNSIGNED = "_companyUnsigned";
// Зняття підпису фірми й підпис фірми по одній умові — строго по черзі (процес один): зняття рендерить файли
// кілька секунд уже в статусі worker_signed, і підпис фірми, що вклинився б у цей проміжок, лишив би умову
// «підписано» з файлами без печатки (ревʼю codex 08.12.2026).
const companySignLocks = new Map<number, Promise<unknown>>();
async function withCompanySignLock<T>(contractId: number, fn: () => Promise<T>): Promise<T> {
  const run = (companySignLocks.get(contractId) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => undefined);
  companySignLocks.set(contractId, tail);
  try { return await run; } finally { if (companySignLocks.get(contractId) === tail) companySignLocks.delete(contractId); }
}
export function revokeCompanySignature(contractId: number, adminId: number | null): Promise<Contract> {
  return withCompanySignLock(contractId, () => revokeCompanySignatureLocked(contractId, adminId));
}
async function revokeCompanySignatureLocked(contractId: number, adminId: number | null): Promise<Contract> {
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!c) throw new Error("Умову не знайдено");
  if (c.status !== "signed") throw new Error(`Зняти підпис фірми можна лише з умови, підписаної обома сторонами (поточний статус: ${c.status})`);
  const data = (c.data ?? {}) as Record<string, unknown>;
  if (data[DATA_SOURCE_CONTRACT] || data[DATA_EXTENDS_CONTRACT] || data[DATA_AUTO_FINALIZE]) throw new Error("З аннексу, zaświadczenia й wypowiedzenia підпис фірми не знімається — згенеруйте документ заново");
  const files = await db.select({ id: contractFilesTable.id, templateId: contractFilesTable.templateId, unsignedPath: contractFilesTable.unsignedPath, signedPath: contractFilesTable.signedPath, signedSha256: contractFilesTable.signedSha256 })
    .from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));
  const scan = data.imported === true || !c.workerSignaturePath || !files.length || files.some(f => !f.templateId || !f.unsignedPath)
    || !fs.existsSync(path.join(UPLOADS_ROOT, c.workerSignaturePath));
  if (scan) throw new Error("Умова підписана не в системі (завантажений скан) — підпис фірми зняти не можна; завантажте новий підписаний скан");
  const tplIds = files.map(f => f.templateId!);
  const kinds = await db.select({ kind: documentTemplatesTable.kind }).from(documentTemplatesTable).where(inArray(documentTemplatesTable.id, tplIds));
  if (kinds.some(k => EVENT_KINDS.has(k.kind))) throw new Error("З аннексу, zaświadczenia й wypowiedzenia підпис фірми не знімається — згенеруйте документ заново");

  const before = Array.isArray(data[DATA_COMPANY_UNSIGNED]) ? data[DATA_COMPANY_UNSIGNED] as unknown[] : [];
  const history = [...before, {
    at: new Date().toISOString(), by: adminId, companySignedAt: c.companySignedAt, companySignedBy: c.companySignedBy,
    files: files.filter(f => f.signedPath).map(f => ({ fileId: f.id, signedPath: f.signedPath, signedSha256: f.signedSha256 })),
  }];
  // умова на статусі: паралельний другий клік або «Підписати заново» не мають пройти двічі. У data дописуємо
  // лише свій ключ (jsonb ||), а не весь обʼєкт, прочитаний вище: паралельна зміна дат у signed пише в data
  // «Data rozpoczęcia pracy» — цілий обʼєкт її затер би (ревʼю codex 08.12.2026)
  const marker = (h: unknown[]) => sql`${contractsTable.data} || ${JSON.stringify({ [DATA_COMPANY_UNSIGNED]: h })}::jsonb`;
  const [moved] = await db.update(contractsTable).set({
    status: "worker_signed", companySignedBy: null, companySignedAt: null, data: marker(history), updatedAt: new Date(),
  }).where(and(eq(contractsTable.id, contractId), eq(contractsTable.status, "signed"))).returning({ id: contractsTable.id });
  if (!moved) throw new Error("Умову щойно змінили — оновіть сторінку");
  try {
    // перерендер превʼю й підписаних файлів з підписом працівника, без печатки фірми — з ТИМИ САМИМИ датами, що в
    // документі (не з колонок бази: після звільнення там дата звільнення, а підписано було з погодженою датою кінця)
    await updateContractDates(contractId, null, null, null, { keepDocumentDates: true });
  } catch (err) {
    // файли з печаткою ще на місці — повертаємо статус, щоб умова не лишилась «підписана працівником» з печаткою у
    // файлі. Лише якщо умова досі в тому стані, який лишили ми: паралельне «Підписати заново» чи підпис фірми
    // за час рендеру вже перевели її далі, і відкат їх затер би (ревʼю codex 08.12.2026)
    await db.update(contractsTable).set({ status: "signed", companySignedBy: c.companySignedBy, companySignedAt: c.companySignedAt, data: marker(before), updatedAt: new Date() })
      .where(and(eq(contractsTable.id, contractId), eq(contractsTable.status, "worker_signed"), isNull(contractsTable.companySignedAt)));
    throw err;
  }
  await db.insert(signatureEventsTable).values({ contractId, event: "company_unsigned", extra: { by: adminId } })
    .catch(err => logger.warn({ err: String(err), contractId }, "company_unsigned event failed"));
  logger.info({ contractId, adminId }, "company signature revoked (signed → worker_signed, files re-rendered without stamp)");
  await contractLegalityChanged(c.workerId);
  const [updated] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  return updated!;
}

export function finalizeContractSignature(contractId: number, adminId: number | null): Promise<{ stamped: boolean; reason?: string }> {
  return withCompanySignLock(contractId, () => finalizeContractSignatureLocked(contractId, adminId));
}
async function finalizeContractSignatureLocked(contractId: number, adminId: number | null): Promise<{ stamped: boolean; reason?: string }> {
  const [contract] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!contract) throw new Error("Пакет не знайдено");
  if (contract.status !== "worker_signed") {
    throw new Error(`Підписати від компанії можна лише після підпису працівника (поточний статус: ${contract.status})`);
  }

  // Печатка+підпис НАШОЇ фірми умови: uploads/company/stamp-<companyId>.png
  // (ES/ESO/Klinex мають різні печатки; id фірм різняться локально/прод, але
  // й файли лежать per-сервер — імʼя по id безпечне), фолбек — одна на всіх
  // з COMPANY_STAMP_PNG. Best-effort: без файла статус усе одно просувається.
  const perCompany = contract.companyId ? path.join(UPLOADS_ROOT, "company", `stamp-${contract.companyId}.png`) : null;
  const stampPath = perCompany && fs.existsSync(perCompany) ? perCompany : process.env.COMPANY_STAMP_PNG;
  const stampOk = !!stampPath && fs.existsSync(stampPath);
  const companyStampDataUrl = stampOk ? `data:image/png;base64,${(await fs.promises.readFile(stampPath!)).toString("base64")}` : undefined;
  const workerSignatureDataUrl = contract.workerSignaturePath
    ? `data:image/png;base64,${(await fs.promises.readFile(path.join(UPLOADS_ROOT, contract.workerSignaturePath))).toString("base64")}` : undefined;

  const [worker] = await db.select().from(workersTable).where(eq(workersTable.id, contract.workerId));
  const lang = contractLang(contract.data, worker?.language);
  const data = contract.data as Record<string, string>;
  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId));

  let stamped = 0;
  const finalShas = new Map<number, string>();
  const stampedIds = new Set<number>(); // файли, де шаблон має поле підпису фірми і печатка справді є
  for (const file of files) {
    if (!file.templateId) continue;
    const [tpl] = await db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.id, file.templateId));
    if (!tpl) continue;
    const body = (tpl.body as Record<string, string>)[lang] || (tpl.body as Record<string, string>).pl || "";
    const supervisor = SUPERVISOR_SIG_RE.test(body) ? await supervisorSignatureDataUrl() : undefined;
    const pdf = await renderHtmlToPdf(substitutePlaceholders(body, data, { workerSignatureDataUrl, companyStampDataUrl, supervisorSignatureDataUrl: supervisor }));
    const sha256 = crypto.createHash("sha256").update(pdf).digest("hex");
    const storedName = makeStoredName(`signed-${file.id}.pdf`);
    await fs.promises.writeFile(path.join(CONTRACTS_DIR, storedName), pdf);
    await db.update(contractFilesTable).set({ signedPath: path.join("contracts", storedName), signedSha256: sha256 }).where(eq(contractFilesTable.id, file.id));
    finalShas.set(file.id, sha256);
    // поле підпису фірми — лише плейсхолдер {%…%} (так його бачить substitutePlaceholders), не слово «pieczęć» у тексті
    if ([...body.matchAll(/\{%([^%]*)%\}/g)].some(m => COMPANY_SIG_RE.test(m[1]))) { stamped++; if (stampOk) stampedIds.add(file.id); }
  }

  await db.update(contractsTable).set({
    status: "signed", companySignedBy: adminId, companySignedAt: new Date(), updatedAt: new Date(),
  }).where(eq(contractsTable.id, contractId));
  if (contract.supersedesId) {
    await db.update(contractsTable).set({ status: "superseded", supersededAt: new Date(), updatedAt: new Date() }).where(eq(contractsTable.id, contract.supersedesId));
  }
  // аннекс підписано обома → подовжити date_to оригінальної умови (вісь «умова» бачить чинну умову;
  // кандидат contract_end зникає → задача auto_resolved)
  // гарди (ревʼю 10.09): лише вперед (коротший аннекс, підписаний пізніше, не скорочує), лише активному
  // працівнику (звільнення після відправки аннексу не «воскрешає» умову)
  const extendsId = Number(data[DATA_EXTENDS_CONTRACT] ?? 0);
  if (extendsId && contract.dateTo) {
    const [orig] = await db.select({ dateTo: contractsTable.dateTo, workerId: contractsTable.workerId }).from(contractsTable).where(eq(contractsTable.id, extendsId));
    const [wk] = orig ? await db.select({ isActive: workersTable.isActive }).from(workersTable).where(eq(workersTable.id, orig.workerId)) : [];
    const forward = !orig?.dateTo || String(orig.dateTo) < String(contract.dateTo);
    if (orig && wk?.isActive && forward) {
      await db.update(contractsTable).set({
        dateTo: contract.dateTo, updatedAt: new Date(),
        data: sql`${contractsTable.data} || ${JSON.stringify({ "Data zakończenia pracy": String(contract.dateTo) })}::jsonb`,
      }).where(and(eq(contractsTable.id, extendsId), eq(contractsTable.status, "signed")));
      logger.info({ annexId: contractId, contractId: extendsId, dateTo: contract.dateTo }, "contract extended by signed annex");
    } else logger.warn({ annexId: contractId, contractId: extendsId, active: wk?.isActive, forward }, "signed annex NOT applied to contract (fired worker or earlier date)");
  }
  // підпис фірми — подією журналу (рапорт підписання, 21.12.2026): хто/коли і які саме файли вийшли
  await db.insert(signatureEventsTable).values({
    contractId, event: "company_signed",
    extra: {
      by: adminId, auto: adminId == null, stamp: stampOk,
      files: files.map(f => ({ id: f.id, title: f.title, sha256: finalShas.get(f.id) ?? f.signedSha256 ?? null, stamped: stampedIds.has(f.id) })),
    },
  }).catch(err => logger.warn({ err: String(err), contractId }, "company_signed event failed"));
  logger.info({ contractId, stamped: stamped > 0 }, "contract finalized — company countersigned");
  await contractLegalityChanged(contract.workerId);
  // підписано обома сторонами → задача виконавцю ZUS «зголосити» (services/hireRegistration.ts,
  // рішення власника 28.10.2026: не після підпису працівника, а коли умова повністю підписана); best-effort
  // повторний підпис після «Зняти підпис фірми» (#67) — той самий найм, задачу зголошення вдруге не ставимо;
  // так само нова умова з кампанії продовження (#91): людина вже працює й зголошена за попередньою умовою
  if (!Array.isArray((data as Record<string, unknown>)[DATA_COMPANY_UNSIGNED]) && !(data as Record<string, unknown>)[DATA_RENEWS_CONTRACT]) {
    import("./hireRegistration").then(m => m.startHireRegistrationFlow([contractId], adminId))
      .catch(err => logger.warn({ err: String(err), contractId }, "hire registration flow failed"));
  }
  return stampOk ? { stamped: stamped > 0 } : { stamped: false, reason: "Печатка фірми не знайдена (uploads/company/stamp-<companyId>.png або COMPANY_STAMP_PNG)" };
}
