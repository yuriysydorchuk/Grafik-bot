// Налаштування → «Дані для умов» (15.12.2026, зголошення #88, рішення власника): усе, що з фірми, фабрики й
// посади потрапляє В ДОКУМЕНТ (умова, powiadomienie, документи звільнення), — окремо від внутрішніх налаштувань.
// Назва фабрики й посади в сводній/графіку («AGRAM MOTYCZ», «Pracownik produkcji») — внутрішні; тут — офіційні
// відповідники. Сервер: routes/contractData.ts (вузький API, cap editData | contractData, скоуп по фабриках) і
// services/contracts.ts resolveContractOfficial (та сама черга полів).
import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Languages, Search } from "lucide-react";
import { toast } from "sonner";
import { get, patch, post, put } from "../lib/api";
import { Button, Input, Label, Card, Spinner, Empty, Badge, Textarea, Select } from "../components/ui";
import { KzisInput } from "../components/KzisInput";
import { SearchBox, matchesQuery } from "../components/SearchBox";
import { useT } from "../lib/i18n";
import { badgeClass, dotClass } from "../lib/colors";

type GapKey = "clientName" | "workplace" | "duties";
type DutyLang = "uk" | "ru" | "en" | "es";
type DutiesI18n = Partial<Record<DutyLang, string>>;
const LANGS: { id: DutyLang; label: string }[] = [{ id: "uk", label: "Українська" }, { id: "ru", label: "Русский" }, { id: "en", label: "English" }, { id: "es", label: "Español" }];
type Company = { id: number; name: string; legalName: string | null; nip: string | null; krs: string | null; regon: string | null; street: string | null; houseNumber: string | null; postalCode: string | null; city: string | null; representative: string | null; kind: "agency" | "outsourcing" };
type CdPosition = { positionId: number; name: string | null; color: string | null; contractName: string | null; contractDuties: string | null; contractDutiesI18n: DutiesI18n | null; kzisCode: string | null; catalogKzis: string | null; workers: number; contractRateBrutto?: number | null };
type CdFactory = {
  id: number; name: string; city: string | null; isOffice: boolean; address: string | null; companyId: number | null; companyName: string | null;
  kind: "agency" | "outsourcing" | null; multiFirm: boolean; legalName: string | null; contractWorkplace: string | null; contractDuties: string | null;
  contractDutiesI18n: DutiesI18n | null; uaStanowisko: string | null; uaKzisCode: string | null; cooperationForm: "apt" | "outsourcing" | null; clientNip: string | null; hasClientNip: boolean; template: { id: number; title: string } | null; needs: GapKey[]; workers: number;
  contractRateBrutto?: number | null; positions: CdPosition[];
};
// Як сервер збереже поле: текст без країв, ставка числом («31,50» → «31.5»). Після збереження поле форми
// приводиться до цього вигляду — інакше воно лишалося б «зміненим», а переклад обовʼязків — схованим.
const normText = (s: string) => s.trim();
const normRate = (s: string) => { const x = s.trim().replace(",", "."); return x === "" || !Number.isFinite(Number(x)) ? x : String(Number(x)); };
type CdData = { canRates: boolean; canCompanies: boolean; translate: boolean; companies: Company[]; factories: CdFactory[] };
const KEY = ["contract-data"];

export default function ContractDataSettings() {
  const t = useT();
  const { data, isLoading } = useQuery<CdData>({ queryKey: KEY, queryFn: () => get("/contract-data") });
  return (
    <div className="space-y-4">
      <Card className="p-5">
        <div className="mb-1 text-sm font-semibold text-slate-700">{t("Що йде в документи")}</div>
        <p className="text-xs text-slate-500">{t("Назви фабрик і посад у сводній та графіку — внутрішні: їх називають так, як зручно в роботі. В умову, powiadomienie й документи звільнення йдуть лише дані з цього розділу: реквізити нашої фірми, офіційна назва клієнта, місце виконання роботи, назва посади, обовʼязки (Czynności) і ставка. Агенція праці тимчасової називає в умові клієнта, аутсорсинг — ні; що саме потрібне фабриці, видно з її шаблону умови. Поки потрібного не заповнено — умова на неї не генерується.")}</p>
      </Card>
      {isLoading || !data ? <Spinner /> : <>
        {/* реквізити наших фірм — спільні на всю компанію: лише editData без обмеження по містах */}
        {data.canCompanies && <CompaniesContractCard companies={data.companies} />}
        <FactoriesContractCard data={data} />
      </>}
    </div>
  );
}

// ─── Наші фірми: реквізити в умові ──────────────────────────────────────────────
const COMPANY_FIELDS = ["legalName", "nip", "krs", "regon", "street", "houseNumber", "postalCode", "city", "representative"] as const;
type CompanyField = (typeof COMPANY_FIELDS)[number];
// без чого умова виходить з порожнім місцем у шапці (KRS/REGON є не в кожної фірми — не вимагаємо)
const COMPANY_REQUIRED: CompanyField[] = ["legalName", "nip", "street", "houseNumber", "postalCode", "city", "representative"];

function CompaniesContractCard({ companies: list }: { companies: Company[] }) {
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  return (
    <Card className="p-5">
      <div className="mb-1 text-sm font-semibold text-slate-700">{t("Наші фірми — реквізити в умові")}</div>
      <p className="mb-3 text-xs text-slate-400">{t("Шапка умови: повна назва фірми, NIP, KRS, REGON, адреса, представник, місце укладення (місто фірми). Джерело — офіційний реєстр KRS. Коротка назва фірми, «роботодавець» і дані для powiadomienia — у вкладці «Фірми».")}</p>
      {!list.length ? <Empty>{t("Немає фірм")}</Empty> : (
        <div className="space-y-1.5">
          {list.map(co => {
            const missing = COMPANY_REQUIRED.filter(k => !String(co[k] ?? "").trim()).length;
            const isOpen = open === co.id;
            return (
              <div key={co.id} className="rounded-lg border border-slate-200">
                <button type="button" onClick={() => setOpen(isOpen ? null : co.id)} className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left">
                  {isOpen ? <ChevronDown className="h-4 w-4 text-slate-400" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
                  <span className="text-sm font-medium text-slate-800">{co.name}</span>
                  <KindBadge kind={co.kind} />
                  <span className="min-w-0 flex-1 truncate text-xs text-slate-500">{co.legalName || "—"}</span>
                  {missing ? <Badge color="amber">{t("не заповнено: {n}", { n: missing })}</Badge> : <Badge color="green">{t("заповнено")}</Badge>}
                </button>
                {isOpen && <CompanyContractForm co={co} />}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function CompanyContractForm({ co }: { co: Company }) {
  const t = useT();
  const qc = useQueryClient();
  const orig = Object.fromEntries(COMPANY_FIELDS.map(k => [k, co[k] ?? ""])) as Record<CompanyField, string>;
  const [f, setF] = useState(orig);
  const dirty = COMPANY_FIELDS.some(k => f[k] !== orig[k]);
  const save = useMutation({
    mutationFn: () => patch(`/companies/${co.id}`, f),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["companies"] }); qc.invalidateQueries({ queryKey: KEY }); toast.success(t("Збережено")); },
    onError: (e: any) => toast.error(e.message),
  });
  const set = (k: CompanyField) => (e: { target: { value: string } }) => setF(v => ({ ...v, [k]: e.target.value }));
  return (
    <div className="space-y-3 border-t border-slate-100 px-3 py-3">
      <div><Label>{t("Повна юридична назва")}</Label><Input value={f.legalName} onChange={set("legalName")} placeholder="Eurosupport Group Sp. z o.o." /></div>
      <div className="grid grid-cols-3 gap-2">
        <div><Label>NIP</Label><Input value={f.nip} onChange={set("nip")} /></div>
        <div><Label>KRS</Label><Input value={f.krs} onChange={set("krs")} /></div>
        <div><Label>REGON</Label><Input value={f.regon} onChange={set("regon")} /></div>
      </div>
      <div className="grid grid-cols-[2fr_1fr_1fr_2fr] gap-2">
        <div><Label>{t("Вулиця")}</Label><Input value={f.street} onChange={set("street")} /></div>
        <div><Label>{t("Номер")}</Label><Input value={f.houseNumber} onChange={set("houseNumber")} /></div>
        <div><Label>{t("Індекс")}</Label><Input value={f.postalCode} onChange={set("postalCode")} placeholder="20-076" /></div>
        <div><Label>{t("Місто (і місце укладення умови)")}</Label><Input value={f.city} onChange={set("city")} /></div>
      </div>
      <div><Label>{t("Представник (ПІБ + посада)")}</Label><Input value={f.representative} onChange={set("representative")} placeholder="Alona Kovalchuk – Prezes Zarządu" /></div>
      <div className="flex justify-end">
        <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty}>{t("Зберегти")}</Button>
      </div>
    </div>
  );
}

// ─── Фабрики (клієнти): дані в документах ───────────────────────────────────────
function KindBadge({ kind }: { kind: "agency" | "outsourcing" | null }) {
  const t = useT();
  if (!kind) return null;
  return kind === "agency"
    ? <span className="inline-flex items-center rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-700 ring-1 ring-inset ring-violet-200">{t("агенція (APT)")}</span>
    : <Badge color="slate">{t("аутсорсинг")}</Badge>;
}

// Що фабриці справді потрібно: поля, яких вимагає її шаблон умови; агенції — ще й назва клієнта
// (zaświadczenie «z klientem» і powiadomienie називають pracodawcę użytkownika).
function needsClient(f: CdFactory): boolean { return f.needs.includes("clientName") || (f.kind === "agency" && !f.isOffice); }
function factoryGaps(f: CdFactory): { key: GapKey; n?: number }[] {
  const out: { key: GapKey; n?: number }[] = [];
  if (needsClient(f) && !f.legalName?.trim()) out.push({ key: "clientName" });
  if (f.needs.includes("workplace") && !f.contractWorkplace?.trim()) out.push({ key: "workplace" });
  if (f.needs.includes("duties") && !f.contractDuties?.trim()) {
    const without = f.positions.filter(p => !p.contractDuties?.trim()).length;
    if (!f.positions.length) out.push({ key: "duties" });
    else if (without) out.push({ key: "duties", n: without });
  }
  return out;
}

function FactoriesContractCard({ data }: { data: CdData }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [onlyGaps, setOnlyGaps] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const rows = [...data.factories].sort((a, b) => a.name.localeCompare(b.name, "pl")).map(f => ({ f, gaps: factoryGaps(f) }));
  const withGaps = rows.filter(r => r.gaps.length).length;
  const shown = rows.filter(r => matchesQuery(q, r.f.name, r.f.legalName, r.f.city) && (!onlyGaps || r.gaps.length));
  const gapLabel = (g: { key: GapKey; n?: number }) => g.key === "clientName" ? t("назва клієнта") : g.key === "workplace" ? t("місце роботи")
    : g.n ? t("обовʼязки: {n} посад", { n: g.n }) : t("обовʼязки");
  return (
    <Card className="p-5">
      <div className="mb-1 text-sm font-semibold text-slate-700">{t("Фабрики — дані клієнта в документах")}</div>
      <p className="mb-3 text-xs text-slate-400">{t("Зліва — внутрішня назва фабрики (сводна, графік), вона в документи не йде. Розгорніть фабрику, щоб вписати офіційну назву клієнта, місце роботи й офіційну частину кожної посади.")}</p>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <SearchBox value={q} onChange={setQ} placeholder={t("Пошук: фабрика, клієнт, місто")} />
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={onlyGaps} onChange={e => setOnlyGaps(e.target.checked)} /> {t("лише незаповнені ({n})", { n: withGaps })}
        </label>
      </div>
      {!shown.length ? <Empty>{t("Немає фабрик")}</Empty> : (
        <div className="space-y-1.5">
          {shown.map(({ f, gaps }) => {
            const isOpen = open === f.id;
            return (
              <div key={f.id} className="rounded-lg border border-slate-200">
                <button type="button" onClick={() => setOpen(isOpen ? null : f.id)} className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left">
                  {isOpen ? <ChevronDown className="h-4 w-4 text-slate-400" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
                  <span className="text-sm font-medium text-slate-800">{f.name}</span>
                  {f.companyName && <Badge color="blue">{f.companyName}</Badge>}
                  <KindBadge kind={f.kind} />
                  <span className="min-w-0 flex-1 truncate text-xs text-slate-500">{f.legalName ? `→ ${f.legalName}` : ""}</span>
                  {!f.template && <Badge color="rose">{t("немає шаблону умови")}</Badge>}
                  {gaps.length ? gaps.map(g => <Badge key={g.key} color="amber">{gapLabel(g)}</Badge>) : f.template ? <Badge color="green">{t("заповнено")}</Badge> : null}
                </button>
                {isOpen && <FactoryContractForm f={f} data={data} />}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// Переклад обовʼязків для двомовної умови: офіс бачить, що саме піде в колонку мовою працівника, і може виправити.
// Порожня мова — автопереклад при генерації. Після зміни польського тексту сервер перекладає заново.
function DutiesTranslations({ value, text, canTranslate, onSave }: { value: DutiesI18n | null; text: string; canTranslate: boolean; onSave: (v: DutiesI18n) => Promise<unknown> }) {
  const t = useT();
  const serverKey = JSON.stringify(value ?? {});
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<DutiesI18n>(value ?? {});
  useEffect(() => { setV(JSON.parse(serverKey)); }, [serverKey]);
  const dirty = JSON.stringify(v) !== serverKey;
  const tr = useMutation({
    mutationFn: () => post<{ i18n: DutiesI18n }>("/contract-data/translate", { text }),
    onSuccess: r => setV(r.i18n ?? {}),
    onError: (e: any) => toast.error(e.message),
  });
  if (!text.trim()) return null;
  const filled = LANGS.filter(l => (value ?? {})[l.id]?.trim()).length;
  return (
    <div className="mt-1">
      <button type="button" onClick={() => setOpen(o => !o)} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700">
        <Languages className="h-3.5 w-3.5" />
        {filled === LANGS.length ? t("Переклад для умови: усі мови") : filled ? t("Переклад для умови: {n} з {m} мов", { n: filled, m: LANGS.length }) : t("Переклад для умови: автоматичний при генерації")}
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
      </button>
      {open && (
        <div className="mt-2 space-y-2 rounded-lg bg-slate-50 p-2">
          <p className="text-xs text-slate-500">{t("У двомовній умові обовʼязки стоять польською і мовою документа. Тут видно й можна виправити переклад; порожню мову система перекладе сама під час генерації.")}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {LANGS.map(l => (
              <div key={l.id}>
                <Label>{l.label}</Label>
                <Textarea value={v[l.id] ?? ""} onChange={e => setV({ ...v, [l.id]: e.target.value })} rows={2} className="text-xs" placeholder={t("автопереклад")} />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {canTranslate && <Button variant="secondary" className="px-2 py-1 text-xs" loading={tr.isPending} onClick={() => tr.mutate()}>{t("Перекласти автоматично")}</Button>}
            <Button className="px-2 py-1 text-xs" disabled={!dirty} onClick={() => void onSave(v).then(() => toast.success(t("Переклад збережено"))).catch(() => { /* тост — у мутації */ })}>{t("Зберегти переклад")}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function FactoryContractForm({ f, data }: { f: CdFactory; data: CdData }) {
  const t = useT();
  const qc = useQueryClient();
  const canRates = data.canRates;
  const rateStr = (n: number | null | undefined) => (n == null ? "" : String(n));
  const nipDigits = (s: string) => s.replace(/\D/g, "");
  const orig = { legalName: f.legalName ?? "", contractWorkplace: f.contractWorkplace ?? "", contractDuties: f.contractDuties ?? "", contractRateBrutto: rateStr(f.contractRateBrutto), clientNip: nipDigits(f.clientNip ?? ""), cooperationForm: f.cooperationForm ?? "" };
  const [v, setV] = useState(orig);
  const nip = v.clientNip;
  const [registry, setRegistry] = useState<{ name: string; address: string | null } | null>(null);
  // NIP порівнюємо цифрами: той самий номер з дефісами чи пробілами — не зміна (інакше «Зберегти» слало порожнє тіло)
  const dirty = (Object.keys(v) as (keyof typeof v)[]).some(k => (k === "clientNip" ? nipDigits(v[k]) : v[k]) !== orig[k]);
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const save = useMutation({
    mutationFn: () => {
      const rate = v.contractRateBrutto.trim() === "" ? null : Number(v.contractRateBrutto.replace(",", "."));
      if (rate != null && !(Number.isFinite(rate) && rate > 0)) throw new Error(t("Ставка має бути додатним числом"));
      const body: Record<string, unknown> = {};
      if (v.legalName !== orig.legalName) body.legalName = v.legalName;
      if (v.contractWorkplace !== orig.contractWorkplace) body.contractWorkplace = v.contractWorkplace;
      if (v.contractDuties !== orig.contractDuties) body.contractDuties = v.contractDuties;
      if (canRates && v.contractRateBrutto !== orig.contractRateBrutto) body.contractRateBrutto = rate;
      if (nipDigits(v.clientNip) !== orig.clientNip) body.clientNip = nipDigits(v.clientNip);
      if (v.cooperationForm !== orig.cooperationForm) body.cooperationForm = v.cooperationForm || null;
      return patch(`/contract-data/factories/${f.id}`, body);
    },
    onSuccess: () => {
      setV(c => ({ legalName: normText(c.legalName), contractWorkplace: normText(c.contractWorkplace), contractDuties: normText(c.contractDuties), contractRateBrutto: normRate(c.contractRateBrutto), clientNip: nipDigits(c.clientNip), cooperationForm: c.cooperationForm }));
      refresh(); toast.success(t("Збережено"));
    },
    onError: (e: any) => toast.error(e.message),
  });
  const saveI18n = useMutation({
    mutationFn: (i18n: DutiesI18n) => patch(`/contract-data/factories/${f.id}`, { contractDutiesI18n: i18n }),
    onSuccess: refresh, onError: (e: any) => toast.error(e.message),
  });
  // назва клієнта з реєстру платників VAT за NIP з поля (ще не збережений — теж можна перевірити)
  const lookup = useMutation({
    mutationFn: () => get<{ name: string; address: string | null }>(`/contract-data/factories/${f.id}/registry?nip=${encodeURIComponent(nipDigits(nip))}`),
    onSuccess: r => { setRegistry(r); setV(x => ({ ...x, legalName: r.name })); },
    onError: (e: any) => toast.error(e.message),
  });
  const clientNeeded = needsClient(f);
  const fromAddr = f.address?.trim() ?? "";
  return (
    <div className="space-y-3 border-t border-slate-100 px-3 py-3">
      <p className="text-xs text-slate-500">
        {f.template ? t("Шаблон умови: {title}.", { title: f.template.title }) : t("Для цієї фабрики немає шаблону умови — його додають у «Шаблонах документів».")}{" "}
        {f.kind === "agency" ? t("Фірма — агенція праці тимчасової: документи називають клієнта (pracodawca użytkownik).")
          : f.kind === "outsourcing" ? t("Фірма працює як аутсорсинг: в умові — місце й обовʼязки, клієнт не називається.") : ""}
      </p>
      {!f.isOffice && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-500">{t("Форма співпраці")}</span>
          <Select value={v.cooperationForm} onChange={e => setV({ ...v, cooperationForm: e.target.value as typeof v.cooperationForm })} className="w-64 text-xs">
            <option value="">{t("За фірмою")}{f.kind ? ` (${f.kind === "agency" ? "APT" : "outsourcing"})` : ""}</option>
            <option value="apt">{t("Агенційна праця (APT)")}</option>
            <option value="outsourcing">{t("Аутсорсинг")}</option>
          </Select>
          <span className="text-xs text-slate-400">{t("Від цього залежить ліміт 18 місяців з 36: аутсорсинг у нього не рахується. Текст умови не міняється.")}</span>
          {nipDigits(nip).length !== 10 && (v.cooperationForm ? v.cooperationForm === "apt" : f.kind === "agency") && (
            <span className="basis-full text-xs text-amber-700">{t("Без NIP клієнта ліміт рахується лише по цій фабриці. Якщо в клієнта їх кілька — впишіть той самий NIP у кожній.")}</span>
          )}
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <Label>{t("Офіційна назва клієнта (Nazwa Klienta)")}{!clientNeeded && <span className="ml-1 font-normal text-slate-400">· {t("необовʼязково")}</span>}</Label>
          <Input value={v.legalName} onChange={e => setV({ ...v, legalName: e.target.value })} placeholder="np. AGRAM SPÓŁKA AKCYJNA" />
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500">{t("NIP клієнта")}</span>
            <Input value={nip} onChange={e => setV({ ...v, clientNip: e.target.value })} placeholder="0000000000" inputMode="numeric" maxLength={13} className="w-36 text-xs" />
            <Button variant="secondary" className="px-2 py-1 text-xs" loading={lookup.isPending} disabled={nipDigits(nip).length !== 10} onClick={() => lookup.mutate()}>
              <Search className="mr-1 h-3.5 w-3.5" />{t("Знайти в реєстрі")}
            </Button>
          </div>
          {nipDigits(nip) !== orig.clientNip && <p className="mt-1 text-xs text-amber-700">{t("NIP змінено — збережеться кнопкою «Зберегти». За цим NIP звіряються й фактури клієнта: міняйте, лише коли номер помилковий.")}</p>}
          {registry && <p className="mt-1 text-xs text-emerald-700">{t("Реєстр: {name}", { name: registry.name })}{registry.address ? ` · ${t("сідзіба: {a}", { a: registry.address })}` : ""}</p>}
          <p className="mt-1 text-xs text-slate-400">{clientNeeded
            ? t("Як у реєстрі. Кілька внутрішніх фабрик одного клієнта (AGRAM LUBLIN, AGRAM MOTYCZ) мають ту саму офіційну назву.")
            : t("У шаблоні умови цієї фабрики клієнта немає — назва потрібна лише для довідки.")}</p>
        </div>
        <div>
          <Label>{t("Місце виконання роботи (Miejsce wykonywania pracy)")}</Label>
          <Input value={v.contractWorkplace} onChange={e => setV({ ...v, contractWorkplace: e.target.value })} placeholder="np. ul. Mełgiewska 104, 20-234 Lublin" />
          <p className="mt-1 text-xs text-slate-400">
            {t("Адреса, де людина фактично працює (не сідзіба клієнта) — як має стояти в умові й powiadomieniu.")}{" "}
            {fromAddr && fromAddr !== v.contractWorkplace && (
              <button type="button" className="text-blue-600 hover:underline" onClick={() => setV({ ...v, contractWorkplace: fromAddr })}>{t("Взяти з адреси фабрики: {a}", { a: fromAddr })}</button>
            )}
          </p>
        </div>
      </div>
      <div className={canRates ? "grid gap-3 md:grid-cols-[1fr_14rem]" : ""}>
        <div>
          <Label>{t("Обовʼязки за замовчуванням (Czynności)")}</Label>
          <Textarea value={v.contractDuties} onChange={e => setV({ ...v, contractDuties: e.target.value })} rows={2} placeholder={t("напр. prace porządkowe i pomocnicze")} />
          <p className="mt-1 text-xs text-slate-400">{t("Підставляються, коли для посади людини нижче не розписано свої. Назва посади замість обовʼязків в умову не йде.")}</p>
          {!dirty && <DutiesTranslations value={f.contractDutiesI18n} text={f.contractDuties ?? ""} canTranslate={data.translate} onSave={i => saveI18n.mutateAsync(i)} />}
        </div>
        {canRates && (
          <div>
            <Label>{t("Ставка в умові (zł/год брутто)")}</Label>
            <Input value={v.contractRateBrutto} onChange={e => setV({ ...v, contractRateBrutto: e.target.value })} placeholder={t("порожньо = мінімальна крайова")} inputMode="decimal" />
            <p className="mt-1 text-xs text-slate-400">{t("Wynagrodzenie в умові — окремо від ставок сводної й фактури.")}</p>
          </div>
        )}
      </div>
      <div className="flex justify-end">
        <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty}>{t("Зберегти")}</Button>
      </div>
      <FactoryOfficialPositions f={f} data={data} />
    </div>
  );
}

// Офіційна частина посад фабрики: рядок factory_positions (той самий, що в «Посадах» зі ставками сводної)
function FactoryOfficialPositions({ f, data }: { f: CdFactory; data: CdData }) {
  const t = useT();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (x: { positionId: number; patch: Record<string, unknown> }) => put(`/contract-data/factories/${f.id}/positions/${x.positionId}`, x.patch),
    onSuccess: () => { qc.invalidateQueries({ queryKey: KEY }); qc.invalidateQueries({ queryKey: ["factory-positions", f.id] }); qc.invalidateQueries({ queryKey: ["praca-gov-reference"] }); },
    onError: (e: any) => toast.error(e.message),
  });
  // людина без посади на фабриці: Stanowisko й KZiS powiadomienia беруться з фабрики (раніше — вкладка praca.gov.pl)
  const [def, setDef] = useState(f.uaStanowisko ?? "");
  const saveDef = useMutation({
    mutationFn: (p: Record<string, unknown>) => patch(`/contract-data/factories/${f.id}`, p),
    onSuccess: () => { setDef(d => d.trim()); qc.invalidateQueries({ queryKey: KEY }); qc.invalidateQueries({ queryKey: ["praca-gov-reference"] }); toast.success(t("Збережено")); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <div className="border-t border-slate-100 pt-3">
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("Посади на фабриці — офіційна частина")}</div>
      <p className="mb-2 text-xs text-slate-400">{t("Внутрішня назва посади (кольорова позначка) і ставки сводної в документи не йдуть. Назва посади в умові — вона ж Stanowisko в powiadomieniu. Додати чи прибрати посаду на фабриці — вкладка «Посади».")}</p>
      {!f.positions.length
        ? <p className="text-xs text-slate-500">{t("На фабриці посади не розрізняються: в умову піде назва основної посади людини й обовʼязки за замовчуванням.")}</p>
        : <div className="space-y-2">{f.positions.map(r => <OfficialPositionRow key={`${f.id}-${r.positionId}`} r={r} canRates={data.canRates} canTranslate={data.translate} onSave={p => save.mutateAsync({ positionId: r.positionId, patch: p })} />)}</div>}
      <div className="mt-2 rounded-lg border border-dashed border-slate-200 p-3">
        <div className="mb-1 text-xs text-slate-500">{t("Людина без посади на цій фабриці — що піде в powiadomienie")}</div>
        <div className="grid gap-2 sm:grid-cols-[1fr_10rem]">
          <div>
            <Label>{t("Stanowisko за замовчуванням")}</Label>
            <Input value={def} onChange={e => setDef(e.target.value)} onBlur={() => { if (def !== (f.uaStanowisko ?? "")) saveDef.mutate({ uaStanowisko: def }); }} placeholder={t("напр. Pracownik produkcji")} className="text-xs" />
          </div>
          <div>
            <Label>{t("Kod zawodu (KZiS)")}</Label>
            <KzisInput value={f.uaKzisCode ?? ""} onCommit={code => saveDef.mutate({ uaKzisCode: code })} placeholder={t("код KZiS")} className="w-full text-xs" />
          </div>
        </div>
      </div>
    </div>
  );
}

function OfficialPositionRow({ r, canRates, canTranslate, onSave }: { r: CdPosition; canRates: boolean; canTranslate: boolean; onSave: (patch: Record<string, unknown>) => Promise<unknown> }) {
  const t = useT();
  const orig = { contractName: r.contractName ?? "", contractDuties: r.contractDuties ?? "", contractRateBrutto: r.contractRateBrutto == null ? "" : String(r.contractRateBrutto) };
  const [f, setF] = useState(orig);
  const [saved, setSaved] = useState(false);
  // поля зберігаються при виході з поля; кнопка й позначка — щоб було видно, що збережено (як у «Посадах», #81)
  const dirty = (Object.keys(f) as (keyof typeof f)[]).filter(k => f[k] !== orig[k]);
  const value = (k: keyof typeof f) => k === "contractRateBrutto" ? (f[k].trim() === "" ? null : f[k].replace(",", ".")) : f[k];
  const commit = (patch: Record<string, unknown>) => onSave(patch).then(() => {
    // збережені поля — до вигляду, в якому їх зберіг сервер (лише якщо людина тим часом не дописала ще)
    const sent = { ...f };
    setF(c => ({ ...c, ...Object.fromEntries((Object.keys(patch) as (keyof typeof f)[]).filter(k => k in c && c[k] === sent[k]).map(k => [k, k === "contractRateBrutto" ? normRate(c[k]) : normText(c[k])])) }));
    setSaved(true); window.setTimeout(() => setSaved(false), 2500);
  }).catch(() => { /* тост — у мутації */ });
  const blur = (k: keyof typeof f) => () => { if (f[k] !== orig[k]) void commit({ [k]: value(k) }); };
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${badgeClass(r.color ?? "slate")}`}><span className={`h-2 w-2 rounded-full ${dotClass(r.color ?? "slate")}`} />{r.name}</span>
        <span className="text-xs text-slate-400">{t("внутрішня назва")} · {t("людей: {n}", { n: r.workers })}</span>
        {!r.contractDuties?.trim() && <Badge color="amber">{t("обовʼязки не розписано")}</Badge>}
        {dirty.length > 0 && <Button variant="secondary" className="px-2 py-0.5 text-xs" onClick={() => void commit(Object.fromEntries(dirty.map(k => [k, value(k)])))}>{t("Зберегти")}</Button>}
        {saved && !dirty.length && <span className="text-xs font-medium text-emerald-600">✓ {t("Збережено")}</span>}
      </div>
      <div className={`grid gap-2 ${canRates ? "sm:grid-cols-[1fr_8rem_10rem]" : "sm:grid-cols-[1fr_10rem]"}`}>
        <div>
          <Label>{t("Назва посади в умові й powiadomieniu (Stanowisko)")}</Label>
          <Input value={f.contractName} onChange={e => setF({ ...f, contractName: e.target.value })} onBlur={blur("contractName")} placeholder={t("порожньо — «{name}»", { name: r.name ?? "" })} className="text-xs" />
        </div>
        {canRates && (
          <div>
            <Label>{t("Ставка в умові")}</Label>
            <Input value={f.contractRateBrutto} onChange={e => setF({ ...f, contractRateBrutto: e.target.value })} onBlur={blur("contractRateBrutto")} inputMode="decimal" placeholder={t("як у фабрики")} className="text-xs" />
          </div>
        )}
        <div>
          <Label>{t("Kod zawodu (KZiS)")}</Label>
          <KzisInput value={r.kzisCode ?? ""} onCommit={code => void commit({ kzisCode: code })} placeholder={r.catalogKzis ? `KZiS ${r.catalogKzis}` : t("код KZiS")} className="w-full text-xs" />
        </div>
      </div>
      <div>
        <Label>{t("Обовʼязки в умові (Czynności)")}</Label>
        <Textarea value={f.contractDuties} onChange={e => setF({ ...f, contractDuties: e.target.value })} onBlur={blur("contractDuties")} rows={2} placeholder={t("що людина робить на цій посаді — як має стояти в умові")} className="text-xs" />
        {!dirty.includes("contractDuties") && <DutiesTranslations value={r.contractDutiesI18n} text={r.contractDuties ?? ""} canTranslate={canTranslate} onSave={i => onSave({ contractDutiesI18n: i })} />}
      </div>
    </div>
  );
}
