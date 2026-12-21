/**
 * Вкладка «Dane» профілю (#86, 16.12.2026): усі дані людини групами, з джерелом і історією кожного поля.
 * Самі дані нікуди не переїжджають — це ті самі колонки workers і worker_questionnaires; тут лише читання.
 * Запис — наявними PUT /workers/:id/questionnaire і PATCH /workers/:id (з «діє з» і підставою).
 */
import {
  db, workersTable, workerQuestionnairesTable, workerChangesTable, adminsTable, contractsTable, contractFilesTable,
} from "@workspace/db";
import { and, asc, eq, inArray, like, or, sql } from "drizzle-orm";
import { buildHistory, type DataChange, type DataValue, type DataEvent, type DataPeriod } from "../lib/dataPeriods";
import type { QChangeMeta } from "./questionnaireJournal";
import { houseWithFlat } from "../lib/questionnaireRules";

const ADDR = ["Wojewodztwo", "Powiat", "Gmina", "Miejscowosc", "Ulica", "NumerDomu", "KodPocztowy"] as const;
type AddrPrefix = "zam" | "reg";

/** Поля вкладки: ключ → з яких колонок складається. Дзеркало груп — web/src/components/WorkerData.tsx */
export const DATA_FIELDS: Record<string, readonly string[]> = {
  lastName: ["lastName"], firstName: ["firstName"], middleName: ["middleName"], fullName: ["fullName"],
  sex: ["sex"], birthDate: ["birthDate"], birthPlace: ["birthPlace"], citizenship: ["citizenship"],
  parents: ["motherName", "fatherName"],
  pesel: ["pesel"], passport: ["passportNumber", "passportCountry", "passportIssuedAt", "passportExpiresAt"],
  idCard: ["seriaINumerDowodu"], nip: ["nip"],
  addressZam: [...ADDR.map(k => `zam${k}`), "zamLokal", "addressPl", "postalCode", "city"],
  addressReg: [...ADDR.map(k => `reg${k}`), "regLokal", "addressRegistered"],
  phone: ["phone"], email: ["email"], emergencyContact: ["emergencyContact"],
  bank: ["bankIban", "bankName"],
  taxOffice: ["taxOffice", "taxOfficeAddress"], nfzBranch: ["nfzBranch"], pit0: ["pit0"], waivesTaxAdvance: ["waivesTaxAdvance"],
  declarations: ["ankietaInnyPracodawca", "ankietaEmeryt", "ankietaRencista", "ankietaNiepelnosprawnosc", "ankietaSkladkaChorobowa",
    "hasOtherEmployment", "otherEmploymentNote", "isRegisteredUnemployed"],
  payoutMethod: ["payoutMethod"],
  education: ["isStudent", "schoolName", "schoolUuid"], // schoolUuid — вуз з довідника RAD-on (#86), без власного журналу
  status: ["status"],
};
const PROFILE_FIELDS = new Set(["lastName", "firstName", "middleName", "fullName", "birthDate", "pesel"]);
// це поля скану паспорта: без записів у журналі, але з прочитаним сканом, джерело — скан
const SCANNED = new Set(["passport", "citizenship", "sex"]);

// у якому полі знімка даних умови (contracts.data) стоїть значення → «це значення вже в документах»
const IN_CONTRACT: Record<string, [placeholder: string, part: string]> = {
  lastName: ["Nazwisko", "lastName"], firstName: ["Imię", "firstName"], pesel: ["PESEL pracownika", "pesel"], passport: ["Paszport", "passportNumber"],
  addressZam: ["Pełny adres zamieszkania pracownika", "addressPl"], addressReg: ["Pełny adres pracownika", "addressRegistered"],
  bank: ["Rachunek pracownika", "bankIban"], phone: ["Telefon pracownika", "phone"], email: ["Email pracownika", "email"],
  taxOffice: ["Urząd Skarbowy pracownika", "taxOffice"],
};
const DOC_STATUSES = ["approved", "sent", "viewed", "worker_signed", "signed"];

export interface DataFieldInfo {
  value: DataValue; source: string | null;
  events: DataEvent[];
  periods: (DataPeriod & { docs?: { contractId: number; title: string; date: string | null }[] })[];
}

const str = (v: unknown): string | null => v == null || v === "" ? null : v instanceof Date ? v.toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }) : String(v); // дата — варшавська, не UTC
const squash = (v: unknown) => String(v ?? "").replace(/\s+/g, "").toLowerCase();

export async function loadWorkerData(workerId: number) {
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return null;
  const [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId));
  const rows = await db.select({ c: workerChangesTable, adminName: adminsTable.name, at: sql<string>`${workerChangesTable.createdAt}::text` })
    .from(workerChangesTable).leftJoin(adminsTable, eq(adminsTable.id, workerChangesTable.adminId))
    .where(and(eq(workerChangesTable.workerId, workerId), or(like(workerChangesTable.field, "q.%"), eq(workerChangesTable.field, "birthDate"))))
    .orderBy(asc(workerChangesTable.createdAt), asc(workerChangesTable.id));
  const changes: DataChange[] = rows.map(({ c, adminName, at }) => ({
    field: c.field.replace(/^q\./, ""), oldValue: c.oldValue, newValue: c.newValue, effectiveDate: String(c.effectiveDate),
    createdAt: at, adminName, byAdmin: c.adminId != null, source: c.source, note: c.note,
  }));
  const contracts = await db.select({ id: contractsTable.id, data: contractsTable.data, dateFrom: contractsTable.dateFrom, generatedAt: contractsTable.generatedAt })
    .from(contractsTable).where(and(eq(contractsTable.workerId, workerId), inArray(contractsTable.status, DOC_STATUSES))).orderBy(asc(contractsTable.id));
  const files = contracts.length
    ? await db.select({ contractId: contractFilesTable.contractId, title: contractFilesTable.title }).from(contractFilesTable)
      .where(inArray(contractFilesTable.contractId, contracts.map(c => c.id))).orderBy(asc(contractFilesTable.sortOrder), asc(contractFilesTable.id))
    : [];
  const titleOf = (id: number) => { const f = files.filter(x => x.contractId === id); return f.length ? f[0]!.title + (f.length > 1 ? ` +${f.length - 1}` : "") : `#${id}`; };

  const fields: Record<string, DataFieldInfo> = {};
  for (const [key, parts] of Object.entries(DATA_FIELDS)) {
    const row = (p: string) => (PROFILE_FIELDS.has(p) ? (w as Record<string, unknown>)[p] : (q as Record<string, unknown> | undefined)?.[p]);
    const value: DataValue = Object.fromEntries(parts.map(p => [p, str(row(p))]));
    const { events, periods } = buildHistory(parts, changes, value);
    const filled = Object.values(value).some(v => v != null && v !== "false");
    const lastEvent = events[events.length - 1];
    // останній запис журналу пояснює нинішнє значення → його джерело; інакше — звідки взагалі взялась анкета
    const source = !filled ? null
      : lastEvent && Object.keys(value).every(p => lastEvent.new[p] === value[p]) ? lastEvent.source
      : events.length ? null
      : PROFILE_FIELDS.has(parts[0]!) ? null
      : SCANNED.has(key) && q?.ocrDocId ? "passport"
      : q?.submittedAt ? "worker" : q?.source === "hrappka" ? "import" : null;
    const doc = IN_CONTRACT[key];
    fields[key] = {
      value, source, events,
      periods: !doc || periods.length < 2 ? periods : periods.map(p => {
        const v = squash(p.value[doc[1]]);
        const docs = !v ? [] : contracts.filter(c => squash((c.data as Record<string, unknown> | null)?.[doc[0]]) === v)
          .map(c => ({ contractId: c.id, title: titleOf(c.id), date: str(c.dateFrom) ?? (c.generatedAt ? str(c.generatedAt) : null) }));
        return docs.length ? { ...p, docs } : p;
      }),
    };
  }
  return {
    fields,
    anketa: q ? {
      status: q.status, submittedAt: q.submittedAt, verifiedAt: q.verifiedAt, imported: q.source === "hrappka" ? q.importedAt : null,
      consents: q.consents ? Object.values(q.consents as Record<string, boolean>).filter(Boolean).length : 0,
      consentsAt: q.consentsAt, consentsVersion: q.consentsVersion,
    } : null,
  };
}

/** «Діє з» і підстава зі збереження на вкладці «Dane»; рядок — текст помилки. Значення пишеться одразу, тож дата не може бути майбутньою */
export function changeMeta(body: unknown): QChangeMeta | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const raw = b._effectiveDate, note = typeof b._reason === "string" ? b._reason.trim().slice(0, 300) : "";
  if (raw == null || raw === "") return { note: note || null };
  const d = String(raw);
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== d || d < "1950-01-01") return "Дата «діє з» — справжня дата РРРР-ММ-ДД";
  if (d > new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" })) return "Дата «діє з» не може бути в майбутньому — нове значення діє одразу";
  return { effectiveDate: d, note: note || null };
}

function addressLines(prefix: AddrPrefix, row: Record<string, unknown>): Record<string, string | null> {
  const v = (k: string) => String(row[`${prefix}${k}`] ?? "").trim();
  const line = [[v("Ulica"), houseWithFlat(v("NumerDomu"), v("Lokal"))].filter(Boolean).join(" "), [v("KodPocztowy"), v("Miejscowosc")].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null;
  return prefix === "reg" ? { addressRegistered: line } : { addressPl: line, postalCode: v("KodPocztowy") || null, city: v("Miejscowosc") || null };
}
/**
 * Текстові рядки адреси («Pełny adres …» у шаблонах) з полів — той самий вигляд, що складає веб-анкета.
 * Рядок, вписаний колись вручну, лишається, доки поля не складають адресу (місцевість + номер), — інакше
 * саме лише воєводство стерло б єдину адресу людини.
 */
export function addressText(prefix: AddrPrefix, before: Record<string, unknown> | undefined, after: Record<string, unknown>): Record<string, string | null> {
  const next = addressLines(prefix, after);
  if (String(after[`${prefix}Miejscowosc`] ?? "").trim() && String(after[`${prefix}NumerDomu`] ?? "").trim()) return next;
  const own = addressLines(prefix, before ?? {});
  return Object.keys(own).every(k => (str(before?.[k]) ?? null) === own[k]) ? next : {};
}
