// Вкладка «Dane» профілю (#86, крок 1, 16.12.2026): усі дані людини групами в одному місці. Кожне поле
// правиться на місці («діє з» + підстава), показує, звідки значення, і має історію по періодах.
// Дані ті самі, що в профілі й анкеті: читає GET /workers/:id/data (services/workerData.ts), пише
// наявними PUT /workers/:id/questionnaire і PATCH /workers/:id. Ключі груп — дзеркало DATA_FIELDS сервера.
import { SchoolInput, useSchools } from "./SchoolInput";
import { AddressInput, addrBody, addrFromRow, panelAddrLookup, useAddressText, type AddrValue } from "./AddressInput";
import { useBankAutofill } from "../lib/bankAutofill";
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, History, Pencil } from "lucide-react";
import { get, patch, post, put, type DocumentType, type WorkerDocument } from "../lib/api";
import { Badge, Button, Card, Input, Label, SearchableSelect, Select, Spinner, cn } from "./ui";
import { CopyBtn } from "./CopyField";
import { CountrySelect, countryFlag, countryLabel } from "../lib/nationality";
import { canonicalCountry } from "../lib/countries";
import { fmtIban } from "../lib/iban";
import { peselCheck } from "../lib/pesel";
import { houseWithFlat, isLatin, nipOk, normalizeNrb, normalizePhone } from "../lib/questionnaireRules";
import { TAX_OFFICES } from "../lib/taxOffices";
import { NFZ_BRANCHES } from "../lib/nfzBranches";
import { linkNotSentToast } from "../lib/clipboard";
import { useLang, useT, type TFn } from "../lib/i18n";

type Val = Record<string, string | null>;
type Period = { from: string | null; value: Val; docs?: { contractId: number; title: string; date: string | null }[] };
type Event = { old: Val; new: Val; effectiveDate: string; createdAt: string; adminName: string | null; source: string; note: string | null };
type Field = { value: Val; source: string | null; events: Event[]; periods: Period[] };
interface WorkerDataResponse {
  fields: Record<string, Field>;
  anketa: { status: string; submittedAt: string | null; verifiedAt: string | null; imported: string | null; consents: number; consentsAt: string | null; consentsVersion: string | null } | null;
}

type Editor = { part: string; label: string; type?: "date" | "country" | "bool" | "taxOffice" | "nfz" | "sex" | "payout" | "school"; hint?: string; wide?: boolean };
interface RowDef {
  key: string; label: string; edit: Editor[];
  /** яким документам потрібне поле; порожнє обовʼязкове — жовтий рядок */
  needs?: string; required?: (v: Record<string, Val>) => boolean;
  /** профільне поле — пишеться PATCH /workers/:id (право «основні дані»), решта — анкета */
  profile?: boolean; undated?: boolean; mono?: boolean;
}

const always = () => true;
const addr = (p: "zam" | "reg"): Editor[] => [
  { part: `${p}Ulica`, label: "Ulica" }, { part: `${p}NumerDomu`, label: "Numer domu / lokalu" },
  { part: `${p}KodPocztowy`, label: "Kod pocztowy" }, { part: `${p}Miejscowosc`, label: "Miejscowość" },
  { part: `${p}Gmina`, label: "Gmina" }, { part: `${p}Powiat`, label: "Powiat" }, { part: `${p}Wojewodztwo`, label: "Województwo" },
];
const GROUPS: { key: string; title: string; rows: RowDef[] }[] = [
  { key: "main", title: "Основні дані", rows: [
    { key: "lastName", label: "Прізвище", edit: [{ part: "lastName", label: "Прізвище" }], needs: "umowa", required: always },
    { key: "firstName", label: "Ім'я", edit: [{ part: "firstName", label: "Ім'я" }], needs: "umowa", required: always },
    { key: "middleName", label: "Друге ім'я", edit: [{ part: "middleName", label: "Друге ім'я" }], undated: true },
    { key: "fullName", label: "Імʼя в списках", edit: [{ part: "fullName", label: "Імʼя в списках" }], profile: true, undated: true },
    { key: "sex", label: "Стать", edit: [{ part: "sex", label: "Стать", type: "sex" }], undated: true },
    { key: "birthDate", label: "Дата народження", edit: [{ part: "birthDate", label: "Дата народження", type: "date" }], needs: "ZUS, PIT", required: always, undated: true },
    { key: "birthPlace", label: "Місце народження", edit: [{ part: "birthPlace", label: "Місце народження" }], needs: "PIT", required: always, undated: true },
    { key: "citizenship", label: "Громадянство", edit: [{ part: "citizenship", label: "Громадянство", type: "country" }], needs: "ZUS, PIT", required: always },
    { key: "parents", label: "Імʼя мами · тата", edit: [{ part: "motherName", label: "Імʼя мами" }, { part: "fatherName", label: "Імʼя тата" }], needs: "PIT", required: always, undated: true },
  ] },
  { key: "ids", title: "Ідентифікатори", rows: [
    { key: "pesel", label: "PESEL", edit: [{ part: "pesel", label: "PESEL" }], needs: "umowa, ZUS, PIT", required: always, profile: true, mono: true },
    { key: "passport", label: "Паспорт", mono: true, needs: "umowa, powiadomienie", required: always, edit: [
      { part: "passportNumber", label: "Номер паспорта" }, { part: "passportCountry", label: "Країна паспорта", type: "country" },
      { part: "passportIssuedAt", label: "Паспорт видано", type: "date" }, { part: "passportExpiresAt", label: "Паспорт дійсний до", type: "date" }] },
    { key: "idCard", label: "Seria i numer dowodu", edit: [{ part: "seriaINumerDowodu", label: "Seria i numer dowodu" }], mono: true },
    { key: "nip", label: "NIP", edit: [{ part: "nip", label: "NIP" }], undated: true, mono: true },
  ] },
  { key: "addresses", title: "Адреси", rows: [
    { key: "addressZam", label: "Проживання в Польщі", edit: addr("zam"), needs: "umowa, ZUS, PIT", required: always },
    { key: "addressReg", label: "Замельдування", edit: addr("reg"), needs: "PIT, wypowiedzenie", required: always },
  ] },
  { key: "contact", title: "Контакт", rows: [
    { key: "phone", label: "Телефон", edit: [{ part: "phone", label: "Телефон" }], needs: "ZUS", required: always },
    { key: "email", label: "Email", edit: [{ part: "email", label: "Email" }], needs: "ZUS", required: always },
    { key: "emergencyContact", label: "Контакт для екстрених випадків", edit: [{ part: "emergencyContact", label: "Контакт для екстрених випадків", wide: true }], undated: true },
  ] },
  { key: "bank", title: "Банк", rows: [
    { key: "bank", label: "Рахунок", mono: true, needs: "ZUS, wniosek o wypłatę na konto", required: v => v.payoutMethod?.payoutMethod !== "reka",
      edit: [{ part: "bankIban", label: "Номер рахунку", wide: true }, { part: "bankName", label: "Банк" }] },
  ] },
  { key: "tax", title: "Податки й ZUS", rows: [
    { key: "taxOffice", label: "Urząd skarbowy", needs: "PIT", required: always, edit: [
      { part: "taxOffice", label: "Urząd skarbowy", type: "taxOffice", wide: true },
      { part: "taxOfficeAddress", label: "Адреса Urzędu Skarbowego", hint: "порожньо — з реєстру KAS", wide: true }] },
    { key: "nfzBranch", label: "NFZ", needs: "ZUS", required: always, edit: [{ part: "nfzBranch", label: "NFZ", type: "nfz", wide: true }] },
    { key: "pit0", label: "Ulga dla młodych (PIT-0)", edit: [{ part: "pit0", label: "Ulga dla młodych — 0% PIT (до 26 років)", type: "bool", wide: true }], undated: true },
    { key: "declarations", label: "Декларації для ZUS", undated: true, edit: [
      { part: "ankietaInnyPracodawca", label: "Інший роботодавець (ZUS)", type: "bool" }, { part: "ankietaEmeryt", label: "Емерит", type: "bool" },
      { part: "ankietaRencista", label: "Рецист (інвалідність — пенсія)", type: "bool" }, { part: "ankietaNiepelnosprawnosc", label: "Інвалідність", type: "bool" },
      { part: "ankietaSkladkaChorobowa", label: "Хоче хворобову складку (добровільно)", type: "bool" }, { part: "isRegisteredUnemployed", label: "Зареєстрований(а) як безробітний(а) в PL", type: "bool" },
      { part: "hasOtherEmployment", label: "Є інша робота", type: "bool" }, { part: "otherEmploymentNote", label: "Деталі іншої зайнятості" }] },
    { key: "payoutMethod", label: "Спосіб виплати у wniosku", edit: [{ part: "payoutMethod", label: "Спосіб виплати у wniosku", type: "payout" }], undated: true },
  ] },
  { key: "education", title: "Освіта", rows: [
    { key: "education", label: "Студент", undated: true, edit: [{ part: "isStudent", label: "Студент", type: "bool" }, { part: "schoolName", label: "Навчальний заклад", type: "school", wide: true }] },
  ] },
];
const ROW_BY_KEY = new Map(GROUPS.flatMap(g => g.rows.map(r => [r.key, { row: r, group: g.key }] as const)));

const SOURCE: Record<string, { label: string; cls: string; hint: string }> = {
  passport: { label: "скан паспорта", cls: "bg-violet-100 text-violet-700", hint: "Значення зі скану паспорта" },
  worker: { label: "працівник", cls: "bg-sky-100 text-sky-700", hint: "Вписав сам працівник у веб-анкеті" },
  office: { label: "офіс", cls: "bg-slate-100 text-slate-600", hint: "Вписав офіс" },
  import: { label: "імпорт HRappka", cls: "bg-amber-100 text-amber-700", hint: "Перенесено з HRappka, людина ще не підтверджувала" },
};
const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap";

const todayWarsaw = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const dmy = (d: string | null | undefined) => d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : "";
const dayBefore = (d: string) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
const on = (v: string | null | undefined) => v === "true";

/** Значення рядка: головний текст + дрібний рядок під ним; порожнє — null */
function show(key: string, v: Val, t: TFn, lang: string): { main: ReactNode; text: string; sub?: string } | null {
  const plain = (s: string | null | undefined, sub?: string) => s ? { main: s, text: s, sub } : null;
  switch (key) {
    case "sex": return plain(v.sex === "M" ? t("Чоловіча") : v.sex === "F" ? t("Жіноча") : null);
    case "birthDate": return plain(dmy(v.birthDate));
    case "citizenship": {
      const c = canonicalCountry(v.citizenship);
      return plain(c ? `${countryFlag(c)} ${countryLabel(c, lang)}`.trim() : v.citizenship);
    }
    case "parents": return plain([v.motherName, v.fatherName].some(Boolean) ? `${v.motherName ?? "—"} · ${v.fatherName ?? "—"}` : null);
    case "passport": {
      if (!v.passportNumber) return null;
      const c = canonicalCountry(v.passportCountry);
      const sub = [v.passportIssuedAt && `${t("виданий")} ${dmy(v.passportIssuedAt)}`, v.passportExpiresAt && `${t("дійсний до")} ${dmy(v.passportExpiresAt)}`].filter(Boolean).join(" · ");
      return { main: `${v.passportNumber}${c ? ` · ${countryLabel(c, lang)}` : ""}`, text: v.passportNumber, sub: sub || undefined };
    }
    case "addressZam": case "addressReg": {
      const p = key === "addressZam" ? "zam" : "reg", g = (k: string) => v[`${p}${k}`];
      const line = [[g("Ulica"), houseWithFlat(g("NumerDomu"), g("Lokal"))].filter(Boolean).join(" "), [g("KodPocztowy"), g("Miejscowosc")].filter(Boolean).join(" ")].filter(Boolean).join(", ");
      if (line) return plain(line, [g("Gmina") && `gm. ${g("Gmina")}`, g("Powiat") && `pow. ${g("Powiat")}`, g("Wojewodztwo") && `woj. ${g("Wojewodztwo")}`].filter(Boolean).join(" · ") || undefined);
      const legacy = p === "zam" ? [v.addressPl, [v.postalCode, v.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") : v.addressRegistered;
      return plain(legacy, t("вписана одним рядком — розкладіть по полях"));
    }
    case "bank": {
      const s = v.bankIban ? fmtIban(v.bankIban) : null;
      return s ? { main: s, text: s, sub: v.bankName ?? undefined } : plain(v.bankName);
    }
    case "taxOffice": return plain(v.taxOffice, v.taxOfficeAddress ?? t("адреса urzędu — з реєстру KAS"));
    case "pit0": case "waivesTaxAdvance": return plain(on(v[key]) ? t("так") : t("ні"));
    case "declarations": {
      const bits = ROW_BY_KEY.get(key)!.row.edit.filter(e => e.type === "bool" && on(v[e.part])).map(e => t(e.label));
      const text = bits.length ? bits.join(" · ") : t("нічого не відмічено");
      return plain(text, v.otherEmploymentNote ?? undefined);
    }
    case "payoutMethod": return plain(v.payoutMethod === "reka" ? t("готівкою (do rąk własnych)") : v.payoutMethod === "konto" ? t("на рахунок (na konto)") : null);
    case "education": return plain(on(v.isStudent) ? t("так") : t("ні"), v.schoolName ? `${v.schoolName}${v.schoolUuid ? ` · ${t("з довідника RAD-on")}` : ""}` : undefined);
    case "status": return plain(({ draft: t("чернетка"), submitted: t("подано"), verified: t("перевірено") } as Record<string, string>)[v.status ?? ""] ?? v.status);
    default: return plain(v[Object.keys(v)[0]!]);
  }
}

/** Перевірки, які видно одразу: зелений — збіглось, червоний — помилка */
function checksOf(key: string, f: Record<string, Field>): { ok: boolean; label: string }[] {
  const pesel = f.pesel?.value.pesel ?? null;
  const p = peselCheck(pesel, f.birthDate?.value.birthDate, f.sex?.value.sex);
  if (key === "pesel" && pesel) return [p.present && !p.invalid ? { ok: true, label: "контрольна сума" } : { ok: false, label: "PESEL з помилкою" }];
  if (key === "birthDate" && p.birthDate && f.birthDate?.value.birthDate) return [{ ok: !p.birthMismatch, label: p.birthMismatch ? "не збігається з PESEL" : "збігається з PESEL" }];
  if (key === "sex" && p.sex && f.sex?.value.sex) return [{ ok: !p.genderMismatch, label: p.genderMismatch ? "не збігається з PESEL" : "збігається з PESEL" }];
  if (key === "nip" && f.nip?.value.nip) return [nipOk(f.nip.value.nip) ? { ok: true, label: "контрольна сума" } : { ok: false, label: "NIP з помилкою" }];
  if (key === "bank" && f.bank?.value.bankIban) return [normalizeNrb(f.bank.value.bankIban) ? { ok: true, label: "контрольна сума" } : { ok: false, label: "номер рахунку з помилкою" }];
  if (key === "phone" && f.phone?.value.phone && !normalizePhone(f.phone.value.phone)) return [{ ok: false, label: "номер з помилкою" }];
  if (key === "passport" && f.passport?.value.passportExpiresAt && f.passport.value.passportExpiresAt < todayWarsaw()) return [{ ok: false, label: "паспорт прострочений" }];
  return [];
}
// «OKSANA TESTOWA - B» проти імені й прізвища: усі їхні слова мають бути в імені зі списків
const fold = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/[łŁ]/g, "l").toLowerCase();
const nameDiffers = (f: Record<string, Field>) => {
  const words = new Set(fold(f.fullName?.value.fullName).split(/[^a-z0-9]+/));
  return `${fold(f.lastName?.value.lastName)} ${fold(f.firstName?.value.firstName)}`.split(/[^a-z0-9]+/).filter(Boolean).some(w => !words.has(w));
};

export function WorkerDataTab({ workerId, telegram, profileCountry, canProfile, canEdit, canAnketa, onBirthDate, onOpenAnketa, onOpenDocs }: {
  workerId: number; telegram: { id: string | null; username?: string | null }; profileCountry: string | null;
  canProfile: boolean; canEdit: boolean; canAnketa: boolean;
  /** дата народження впливає на сводну — для тих, хто її веде, зміна йде через вікно «Діє з» */
  onBirthDate?: (value: string | null) => void;
  onOpenAnketa: () => void; onOpenDocs: () => void;
}) {
  const t = useT();
  const { lang } = useLang();
  const qc = useQueryClient();
  const { data, isLoading, isError } = useQuery<WorkerDataResponse>({ queryKey: ["worker-changes", workerId, "data"], queryFn: () => get(`/workers/${workerId}/data`) });
  const { data: docs = [] } = useQuery<WorkerDocument[]>({ queryKey: ["worker-docs", workerId], queryFn: () => get(`/workers/${workerId}/documents`) });
  const { data: types = [] } = useQuery<DocumentType[]>({ queryKey: ["document-types"], queryFn: () => get("/document-types") });
  const [editing, setEditing] = useState<string | null>(null);
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const [asOf, setAsOf] = useState("");
  const [group, setGroup] = useState("all");
  const invite = useMutation({
    mutationFn: () => post<{ notified: boolean; link: string }>(`/workers/${workerId}/docs-invite`),
    onSuccess: r => { if (r.notified) toast.success(t("Надіслано працівнику в Telegram")); else linkNotSentToast(r.link, t); },
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading) return <Spinner />;
  if (isError || !data) return <Card className="p-5 text-sm text-slate-500">{t("Не вдалося завантажити дані")}</Card>;
  const f = data.fields;
  const past = !!asOf && asOf < todayWarsaw();
  const valueAt = (key: string): Val => {
    const periods = f[key]!.periods;
    if (!past) return f[key]!.value;
    let v = periods[0]!.value;
    for (const p of periods) if (p.from && p.from <= asOf) v = p.value;
    return v;
  };
  const values = Object.fromEntries(Object.keys(f).map(k => [k, valueAt(k)]));
  const shown = (r: RowDef) => show(r.key, values[r.key]!, t, lang);
  const missing = (r: RowDef) => !past && !!r.required?.(values) && !shown(r);
  const allMissing = GROUPS.flatMap(g => g.rows).filter(missing);
  const editable = (r: RowDef) => !past && (r.key === "birthDate" ? canEdit : r.profile ? canProfile : canAnketa);

  const docsOf = (codes: string[]) => docs.filter(d => d.status === "present" && codes.includes(types.find(x => x.id === d.docTypeId)?.code ?? ""))
    .sort((a, b) => (b.expiresAt ?? "9999").localeCompare(a.expiresAt ?? "9999"))[0];
  const stay = docsOf(["trc", "karta_stalego_pobytu", "rezydent_ue", "zezwolenie_jednolite"]);
  const cert = docsOf(["student_cert"]);
  const toDoc = <button type="button" onClick={onOpenDocs} className="text-xs text-sky-700 hover:underline">{t("до документа")}</button>;

  const saved = () => {
    setEditing(null);
    for (const k of [["worker", String(workerId)], ["worker-questionnaire", workerId], ["worker-changes"], ["workers"], ["worker-bank-accounts", workerId], ["worker-legality", workerId]]) qc.invalidateQueries({ queryKey: k });
    toast.success(t("Збережено"));
  };
  const events = Object.entries(f).flatMap(([key, x]) => x.events.map(e => ({ key, e })))
    .filter(x => group === "all" || (ROW_BY_KEY.get(x.key)?.group ?? "anketa") === group)
    .sort((a, b) => b.e.createdAt.localeCompare(a.e.createdAt));
  const total = Object.values(f).reduce((n, x) => n + x.events.length, 0);
  const label = (key: string) => key === "status" ? t("Статус анкети") : key === "waivesTaxAdvance" ? t("Відмова від авансу податку") : t(ROW_BY_KEY.get(key)?.row.label ?? key);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        {!past && (allMissing.length
          ? <button type="button" onClick={() => document.getElementById(`dane-${allMissing[0]!.key}`)?.scrollIntoView({ block: "center", behavior: "smooth" })}
              className={cn(chip, "gap-1 bg-amber-100 px-2.5 py-1 text-xs text-amber-700 hover:bg-amber-200")}>
              <AlertTriangle className="h-3.5 w-3.5" /> {t("бракує для документів: {n}", { n: allMissing.length })}
            </button>
          : <span className={cn(chip, "gap-1 bg-emerald-100 px-2.5 py-1 text-xs text-emerald-700")}><CheckCircle2 className="h-3.5 w-3.5" /> {t("усе потрібне для документів заповнено")}</span>)}
        <label className="ml-auto flex items-center gap-2 text-xs text-slate-500">{t("Показати дані станом на")}
          <Input type="date" value={asOf} max={todayWarsaw()} onChange={e => { setAsOf(e.target.value); setEditing(null); }} className="w-36 px-2 py-1 text-xs" />
        </label>
        {asOf && <button type="button" onClick={() => setAsOf("")} className="text-xs text-sky-700 hover:underline">{t("показати нинішні")}</button>}
      </div>
      {past && <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-700">{t("Так дані виглядали {d}. Правити можна лише нинішні. Історія анкети ведеться з 20.10.2026 — раніших змін тут може не бути.", { d: dmy(asOf) })}</div>}

      {GROUPS.map(g => {
        const filled = g.rows.filter(r => shown(r)).length, need = filled + g.rows.filter(missing).length;
        return (
          <Card key={g.key} className="overflow-hidden p-0">
            <div className="flex items-center gap-3 border-b border-slate-100 bg-slate-50 px-5 py-2.5">
              <h3 className="text-sm font-semibold text-slate-700">{t(g.title)}</h3>
              {!past && <><div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-200"><div className={cn("h-full", filled === need ? "bg-emerald-500" : "bg-amber-500")} style={{ width: `${need ? Math.round(100 * filled / need) : 100}%` }} /></div>
              <span className="text-xs text-slate-400">{t("{a} з {b}", { a: filled, b: need })}</span></>}
            </div>
            <div className="divide-y divide-slate-100">
              {g.rows.map(r => {
                const s = shown(r), x = f[r.key]!, miss = missing(r);
                const src = s && !past && x.source ? SOURCE[x.source] : null;
                const prev = !past && ["lastName", "firstName"].includes(r.key) && x.periods.length > 1 ? x.periods[x.periods.length - 2] : null;
                const cur = x.periods[x.periods.length - 1]!;
                return (
                  <div key={r.key} id={`dane-${r.key}`} className={cn("px-5 py-2", miss && "bg-amber-50")}>
                    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                      <div className="w-full shrink-0 text-xs text-slate-500 sm:w-52">{t(r.label)}</div>
                      <div className="min-w-0 flex-1 basis-48">
                        {s ? <span className={cn("group inline-flex max-w-full items-center gap-1 break-words text-sm font-medium text-slate-800", r.mono && "font-mono text-[13px]")}>
                            {s.main}{!["pit0", "declarations", "education", "payoutMethod", "sex"].includes(r.key) && <CopyBtn value={s.text} className="p-0.5 opacity-0 focus:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100" />}
                          </span>
                          : <span className={cn("text-sm", miss ? "font-medium text-amber-700" : "text-slate-400")}>{miss ? t("не вказано — потрібне для: {d}", { d: r.needs ?? "" }) : t("немає")}</span>}
                        {s?.sub && <div className="text-xs text-slate-500">{s.sub}</div>}
                        {prev && cur.from && show(r.key, prev.value, t, lang) && <div className="text-xs text-slate-500">{t("до {d}", { d: dmy(dayBefore(cur.from)) })}: {show(r.key, prev.value, t, lang)!.text}</div>}
                        {r.key === "fullName" && !past && nameDiffers(f) && <div className="text-xs text-amber-700">{t("Не збігається з іменем і прізвищем — у графіку й сводній людина під цим іменем")}</div>}
                        {r.key === "citizenship" && !past && s && profileCountry && canonicalCountry(x.value.citizenship) !== profileCountry && (
                          <div className="text-xs text-amber-700">{t("У шапці профілю інша країна: {c}", { c: countryLabel(profileCountry, lang) })}</div>)}
                        {r.key === "education" && !past && !on(values.education!.isStudent) && cert && (!cert.expiresAt || cert.expiresAt >= todayWarsaw()) &&
                          <div className="text-xs text-amber-700">{t("є чинна довідка студента, а тут «ні»")}</div>}
                        {r.key === "education" && on(values.education!.isStudent) && !past && (cert
                          ? <div className="text-xs text-slate-500">{t("довідка")}: {[dmy(cert.validFrom), dmy(cert.expiresAt)].filter(Boolean).join(" – ") || cert.title}</div>
                          : <div className="text-xs text-amber-700">{t("довідки студента немає")}</div>)}
                      </div>
                      <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                        {!past && checksOf(r.key, f).map(c => <span key={c.label} className={cn(chip, c.ok ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700")}>{t(c.label)}</span>)}
                        {src && <span className={cn(chip, src.cls)} title={t(src.hint)}>{t(src.label)}</span>}
                        {r.key === "education" && cert && toDoc}
                        {x.events.length > 0 && (
                          <button type="button" onClick={() => setHistoryOf(h => h === r.key ? null : r.key)} className="text-xs text-sky-700 hover:underline">{t("історія · {n}", { n: x.events.length })}</button>)}
                        {editable(r) && editing !== r.key && (
                          <button type="button" onClick={() => { setEditing(r.key); setHistoryOf(null); }} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-red-600">
                            <Pencil className="h-3 w-3" /> {s ? t("змінити") : t("додати")}
                          </button>)}
                      </div>
                    </div>
                    {historyOf === r.key && <FieldHistory field={x} rowKey={r.key} t={t} lang={lang} />}
                    {editing === r.key && <RowEditor row={r} values={f} workerId={workerId} t={t} onClose={() => setEditing(null)} onSaved={saved} onBirthDate={onBirthDate} />}
                  </div>
                );
              })}
              {g.key === "ids" && !past && stay && <InfoLine label={t("Karta pobytu, №")} extra={toDoc}><span className="font-mono text-[13px]">{stay.number || "—"}</span>{stay.expiresAt && <span className="ml-2 text-xs font-normal text-slate-500">{t("дійсний до")} {dmy(stay.expiresAt)}</span>}</InfoLine>}
              {g.key === "contact" && !past && <InfoLine label="Telegram" extra={telegram.id ? <span className={cn(chip, "bg-cyan-100 text-cyan-700")} title={t("Нік оновлює бот")}>{t("автоматично")}</span> : null}>
                {telegram.username ? `@${telegram.username}` : telegram.id ? t("привʼязаний") : <span className="font-normal text-slate-400">{t("не приєднаний")}</span>}</InfoLine>}
            </div>
          </Card>
        );
      })}

      <Card className="overflow-hidden p-0">
        <div className="border-b border-slate-100 bg-slate-50 px-5 py-2.5"><h3 className="text-sm font-semibold text-slate-700">{t("Згоди й анкета")}</h3></div>
        <div className="divide-y divide-slate-100">
          <InfoLine label={t("Анкета")} extra={<>
            {canAnketa && <Button variant="secondary" className="px-2 py-1 text-xs" loading={invite.isPending} onClick={() => invite.mutate()}>{t("Надіслати лінк на анкету")}</Button>}
            <Button variant="secondary" className="px-2 py-1 text-xs" onClick={onOpenAnketa}>{t("Відкрити анкету")}</Button></>}>
            {data.anketa ? <Badge color={data.anketa.status === "verified" ? "green" : data.anketa.status === "submitted" ? "blue" : "slate"}>{show("status", { status: data.anketa.status }, t, lang)?.text}</Badge> : <span className="font-normal text-slate-400">{t("ще не заповнена")}</span>}
            <div className="text-xs font-normal text-slate-500">{[
              data.anketa?.submittedAt && t("заповнена {d}", { d: dmy(data.anketa.submittedAt) }), data.anketa?.verifiedAt && t("перевірена {d}", { d: dmy(data.anketa.verifiedAt) }),
              data.anketa?.imported && t("імпорт HRappka")].filter(Boolean).join(" · ")}</div>
          </InfoLine>
          <InfoLine label={t("Згоди RODO")}>{data.anketa?.consents ? `${t("{a} з {b}", { a: data.anketa.consents, b: 5 })}${data.anketa.consentsAt ? ` · ${dmy(data.anketa.consentsAt)}` : ""}` : <span className="font-normal text-amber-700">{t("не відмічені")}</span>}</InfoLine>
        </div>
      </Card>

      <Card className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50 px-5 py-2.5">
          <History className="h-4 w-4 text-slate-400" /><h3 className="text-sm font-semibold text-slate-700">{t("Історія змін")}</h3><span className="text-xs text-slate-400">{total}</span>
          {total > 0 && <div className="ml-auto flex flex-wrap gap-1">
            {[{ key: "all", title: "усі групи" }, ...GROUPS].map(g => (
              <button key={g.key} type="button" onClick={() => setGroup(g.key)} className={cn("rounded-full border px-2 py-0.5 text-xs", group === g.key ? "border-red-300 bg-red-50 text-red-700" : "border-slate-200 text-slate-500 hover:bg-slate-100")}>{t(g.title)}</button>))}
          </div>}
        </div>
        {!events.length ? <div className="px-5 py-3 text-sm text-slate-400">{t("Змін ще немає")}</div> : (
          <div className="max-h-[32rem] overflow-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase text-slate-400"><tr>
                {["Коли", "Поле", "Було", "Стало", "Діє з", "Хто"].map(h => <th key={h} className="px-3 py-2 first:pl-5">{t(h)}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {events.map(({ key, e }, i) => (
                  <tr key={i} className="align-top">
                    <td className="whitespace-nowrap px-3 py-1.5 pl-5 text-xs text-slate-500">{dmy(e.createdAt)} {e.createdAt.slice(11, 16)}</td>
                    <td className="px-3 py-1.5 font-medium text-slate-700">{label(key)}</td>
                    <td className="max-w-64 break-words px-3 py-1.5 text-slate-500"><Diff k={key} v={e.old} t={t} lang={lang} /></td>
                    <td className="max-w-64 break-words px-3 py-1.5 text-slate-800"><Diff k={key} v={e.new} t={t} lang={lang} /></td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-slate-500">{dmy(e.effectiveDate)}</td>
                    <td className="px-3 py-1.5 text-xs text-slate-500">{e.adminName ?? t("працівник")}{e.source === "passport" && ` · ${t("скан паспорта")}`}{e.note && <div className="text-slate-600">{e.note}</div>}</td>
                  </tr>))}
              </tbody>
            </table>
          </div>)}
      </Card>
    </div>
  );
}

function Diff({ k, v, t, lang }: { k: string; v: Val; t: TFn; lang: string }) {
  const s = show(k, v, t, lang);
  return s ? <>{s.main}{s.sub && k !== "taxOffice" && !k.startsWith("address") && <div className="text-xs text-slate-400">{s.sub}</div>}</> : <span className="text-slate-400">—</span>;
}

function InfoLine({ label, extra, children }: { label: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-2">
      <div className="w-full shrink-0 text-xs text-slate-500 sm:w-52">{label}</div>
      <div className="min-w-0 flex-1 basis-48 text-sm font-medium text-slate-800">{children}</div>
      {extra && <div className="ml-auto flex items-center gap-2">{extra}</div>}
    </div>
  );
}

// Значення по періодах, найновіше згори, і документи, в яких старе значення вже стоїть
function FieldHistory({ field, rowKey, t, lang }: { field: Field; rowKey: string; t: TFn; lang: string }) {
  const rows = field.periods.map((p, i) => ({ p, next: field.periods[i + 1] })).reverse();
  return (
    <div className="my-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2">
      <div className="divide-y divide-slate-100">
        {rows.map(({ p, next }, i) => (
          <div key={i} className="flex flex-wrap gap-x-4 gap-y-0.5 py-1.5 text-sm">
            <span className="w-44 shrink-0 text-xs text-slate-500">
              {i === 0 ? (p.from ? t("з {d}", { d: dmy(p.from) }) : t("дата невідома")) : next?.from ? (p.from ? `${dmy(p.from)} – ${dmy(dayBefore(next.from))}` : t("до {d}", { d: dmy(dayBefore(next.from)) })) : p.from ? t("з {d}", { d: dmy(p.from) }) : "—"}
            </span>
            <span className="min-w-0 flex-1">
              <span className={i === 0 ? "font-medium text-slate-800" : "text-slate-600"}><Diff k={rowKey} v={p.value} t={t} lang={lang} /></span>
              {i === 0 && <span className={cn(chip, "ml-2 bg-emerald-100 text-emerald-700")}>{t("чинне")}</span>}
              {!!p.docs?.length && <span className="block text-xs text-slate-500">{t("стоїть у документах")}: {p.docs.map(d => `${d.title}${d.date ? ` (${dmy(d.date)})` : ""}`).join(", ")}</span>}
            </span>
          </div>))}
      </div>
    </div>
  );
}

function RowEditor({ row, values, workerId, t, onClose, onSaved, onBirthDate }: {
  row: RowDef; values: Record<string, Field>; workerId: number; t: TFn; onClose: () => void; onSaved: () => void; onBirthDate?: (v: string | null) => void;
}) {
  // знімок на момент відкриття: якщо тим часом збережуть анкету, незаймані тут поля не перезапишуть нове
  const [before] = useState(() => values[row.key]!.value);
  const initial = (e: Editor) => e.type === "country" ? canonicalCountry(before[e.part]) || "" : before[e.part] ?? "";
  const [form, setForm] = useState<Record<string, string>>(() => Object.fromEntries(row.edit.map(e => [e.part, initial(e)])));
  // вуз з довідника RAD-on (#86): uuid іде поруч із назвою; вписаний текст без вибору — без привʼязки
  const hasSchool = row.edit.some(e => e.type === "school");
  const [schoolUuid, setSchoolUuid] = useState<string | null>(before.schoolUuid ?? null);
  const { data: schoolList } = useSchools(hasSchool);
  useBankAutofill(row.key === "bank" ? form.bankIban : null, before.bankIban, n => set("bankName", n));
  const [from, setFrom] = useState(todayWarsaw());
  const [reason, setReason] = useState("");
  const set = (k: string, v: string) => setForm(x => ({ ...x, [k]: v }));
  const prefix = row.key === "addressZam" ? "zam" : row.key === "addressReg" ? "reg" : null;
  const legacy = prefix && !row.edit.some(e => before[e.part]) ? (prefix === "zam" ? [before.addressPl, before.postalCode, before.city].filter(Boolean).join(", ") : before.addressRegistered) : null;
  // адреса — полем з довідника адрес PRG (#86); привʼязку (simc/ulic/«вручну») бере з анкети
  const { data: qRow } = useQuery<Record<string, unknown> | null>({ queryKey: ["worker-questionnaire", workerId], queryFn: () => get(`/workers/${workerId}/questionnaire`), enabled: !!prefix });
  const [addrV, setAddrV] = useState<AddrValue | null>(null);
  const [addrKey, setAddrKey] = useState(0); // «така сама, як проживання» — нове значення ззовні, поле перебудовується
  const addrStart = prefix && qRow !== undefined ? addrFromRow({ ...(qRow ?? {}), ...before }, prefix) : null;
  const addrCur = addrV ?? addrStart;
  const addrText = useAddressText(t);
  const addrChanged = !!(prefix && addrCur && addrStart) && JSON.stringify(addrBody(prefix, addrCur)) !== JSON.stringify(addrBody(prefix, addrStart));

  const schoolChanged = hasSchool && (schoolUuid ?? null) !== (before.schoolUuid ?? null);
  const changed = prefix ? (addrChanged ? row.edit : []) : row.edit.filter(e => (form[e.part] ?? "").trim() !== initial(e) || (e.type === "school" && schoolChanged));
  // адреса живе в addrCur (поле довідника), не в form — латиницю перевіряємо там
  const valueOf = (part: string) => prefix && addrCur ? String((addrCur as Record<string, unknown>)[part.slice(3, 4).toLowerCase() + part.slice(4)] ?? "") : form[part] ?? "";
  const bad = [
    ...changed.filter(e => (!e.type || e.type === "school") && !isLatin(valueOf(e.part))),
    ...(prefix && addrChanged && addrCur && !isLatin(addrCur.lokal) ? [{ part: `${prefix}Lokal`, label: "Numer lokalu" }] : []),
  ];
  const empty = changed.length > 0 && ["lastName", "firstName", "fullName"].includes(row.key) && !form[row.edit[0]!.part]!.trim();
  const err = bad.length ? t("Лише латиницею: {f}", { f: bad.map(e => t(e.label)).join(", ") })
    : empty ? t("Поле не може бути порожнім")
    : row.key === "pesel" && form.pesel && !/^\d{11}$/.test(form.pesel.trim()) ? t("PESEL — 11 цифр")
    : legacy && addrCur && changed.length && ([...(prefix === "zam" ? ["kodPocztowy" as const] : []), "numerDomu" as const, "miejscowosc" as const]).some(k => !addrCur[k].trim()) ? t("Впишіть адресу повністю: номер будинку, код і місцевість")
    : !row.undated && !from ? t("Вкажіть дату «діє з»") : null;
  const warn = row.key === "pesel" && form.pesel && peselCheck(form.pesel, null, null).invalid ? t("Контрольна сума PESEL не сходиться — перевірте цифри")
    : row.key === "bank" && form.bankIban && !normalizeNrb(form.bankIban) ? t("Номер рахунку не проходить перевірку — перевірте цифри")
    : row.key === "nip" && form.nip && !nipOk(form.nip) ? t("Контрольна сума NIP не сходиться — перевірте цифри") : null;

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = Object.fromEntries(changed.map(e => [e.part, e.type === "bool" ? form[e.part] === "true" : (form[e.part] ?? "").trim()]));
      const meta = row.undated ? {} : { _effectiveDate: from, _reason: reason.trim() };
      // новий urząd — стара вписана вручну адреса йому не належить; порожня = з реєстру KAS
      if (body.taxOffice !== undefined && body.taxOfficeAddress === undefined) body.taxOfficeAddress = "";
      if (body.schoolName !== undefined) body.schoolUuid = schoolUuid;
      if (prefix && addrCur) Object.assign(body, addrBody(prefix, addrCur));
      if (row.profile || row.key === "birthDate") return patch(`/workers/${workerId}`, { ...body, ...meta });
      return put(`/workers/${workerId}/questionnaire`, { ...body, ...meta, ...(prefix ? { _address: [prefix] } : {}) });
    },
    onSuccess: onSaved,
    onError: (e: any) => toast.error(e.message),
  });
  const submit = () => {
    if (!changed.length) return onClose();
    if (err) return;
    if (row.key === "birthDate" && onBirthDate) { onClose(); return onBirthDate(form.birthDate || null); }
    save.mutate();
  };
  const copyFrom = prefix === "reg" ? "zam" : null;
  const other = values.addressZam!.value;

  return (
    <form className="my-2 rounded-lg border border-slate-200 bg-slate-50 p-3" onSubmit={e => { e.preventDefault(); submit(); }} onKeyDown={e => { if (e.key === "Escape") onClose(); }}>
      {legacy && <p className="mb-2 text-xs text-slate-500">{t("Зараз одним рядком")}: <b className="font-medium text-slate-700">{legacy}</b></p>}
      {copyFrom && other.zamMiejscowosc && qRow !== undefined && (
        <button type="button" className="mb-2 text-xs text-sky-700 hover:underline" onClick={() => { setAddrV(addrFromRow({ ...(qRow ?? {}), ...other }, "zam")); setAddrKey(k => k + 1); }}>{t("така сама, як проживання в Польщі")}</button>)}
      {prefix && !addrCur && <Spinner />}
      {prefix && addrCur && (
        <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <AddressInput key={addrKey} value={addrCur} onChange={setAddrV} lookup={panelAddrLookup} text={addrText}
            wrap={({ label, hint, children }) => <div><Label>{label}</Label>{children}{hint && <p className="mt-0.5 text-[11px] text-slate-500">{hint}</p>}</div>} />
        </div>)}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {!prefix && row.edit.map((e, i) => (
          <div key={e.part} className={cn(e.wide && "sm:col-span-2")}>
            {e.type === "bool"
              ? <label className="flex h-full items-center gap-2 pt-1 text-sm text-slate-600"><input type="checkbox" checked={form[e.part] === "true"} onChange={x => set(e.part, String(x.target.checked))} /> {t(e.label)}</label>
              : <><Label>{t(e.label)}</Label>
                {e.type === "country" ? <CountrySelect value={form[e.part]!} onChange={v => set(e.part, v)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                  : e.type === "taxOffice" ? <SearchableSelect value={form[e.part]!} onChange={v => set(e.part, v)} options={TAX_OFFICES} />
                  : e.type === "nfz" ? <SearchableSelect value={form[e.part]!} onChange={v => set(e.part, v)} options={NFZ_BRANCHES} />
                  : e.type === "school" ? <SchoolInput name={form[e.part]!} uuid={schoolUuid} schools={schoolList?.schools} onChange={(n, u) => { set(e.part, n); setSchoolUuid(u); }}
                      text={{ placeholder: t("почніть вводити назву вузу"), ok: t("RAD-on: Działająca"), bad: t("RAD-on: {status} — заклад не рахується"), free: t("Не з довідника RAD-on — виберіть зі списку, якщо заклад там є"), formerly: t("раніше: {name}") }} />
                  : e.type === "sex" ? <Select value={form[e.part]!} onChange={x => set(e.part, x.target.value)}><option value="">—</option><option value="M">{t("Чоловіча")}</option><option value="F">{t("Жіноча")}</option></Select>
                  : e.type === "payout" ? <Select value={form[e.part]!} onChange={x => set(e.part, x.target.value)}>{!before[e.part] && <option value="">—</option>}<option value="konto">{t("на рахунок (na konto)")}</option><option value="reka">{t("готівкою (do rąk własnych)")}</option></Select>
                  : <Input autoFocus={i === 0} type={e.type === "date" ? "date" : "text"} value={form[e.part]} placeholder={e.hint ? t(e.hint) : undefined} onChange={x => set(e.part, x.target.value)} />}</>}
          </div>))}
        {!row.undated && <>
          <div><Label>{t("Діє з")}</Label><Input type="date" value={from} max={todayWarsaw()} onChange={e => setFrom(e.target.value)} /></div>
          <div className="sm:col-span-2"><Label>{t("Підстава (необовʼязково)")}</Label><Input value={reason} maxLength={300} placeholder={t("напр. новий паспорт")} onChange={e => setReason(e.target.value)} /></div></>}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="submit" className="px-3 py-1.5 text-xs" loading={save.isPending} disabled={!!err}>{t("Зберегти")}</Button>
        <Button type="button" variant="secondary" className="px-3 py-1.5 text-xs" onClick={onClose}>{t("Скасувати")}</Button>
        {err ? <span className="text-xs text-rose-700">{err}</span> : warn ? <span className="text-xs text-amber-700">{warn}</span>
          : !row.undated && <span className="text-xs text-slate-500">{t("Підписані документи не міняються — нове значення піде в наступні.")}</span>}
      </div>
    </form>
  );
}
