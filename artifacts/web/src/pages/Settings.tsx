import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { KzisInput } from "../components/KzisInput";
import { Percent, Plus, Trash2, GripVertical, ChevronUp, ChevronDown, Landmark, Scale, Check, ShieldQuestion, History } from "lucide-react";
import { toast } from "sonner";
import { get, put, post, patch, del, upload, type Funnel, type FunnelStage, type Company, type DocumentType, type Position, type Me, type Factory, type DocCategory, type LegalRule, type LegalStatusMap, type EmailTemplate } from "../lib/api";
import { LEGAL_LABEL, type LegalStatus } from "../lib/legalStatus";
import { Card, Spinner, Input, Label, Button, Select, Badge, Empty, Modal, Textarea } from "../components/ui";
import { useConfirm } from "../components/confirm";
import { useMe } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { dotClass, badgeClass } from "../lib/colors";
import { StageColorPicker } from "../components/StageColorPicker";
import { DOC_TYPE_ICONS, DOC_TYPE_ICON_KEYS, docTypeIcon } from "../lib/docTypeIcons";
import { WORKER_FIELD_KEYS, WORKER_FIELD_LABEL } from "../lib/documentFields";
import { DOC_CATEGORY_LABEL, NAT_GROUP_LABEL } from "../lib/legality";
import { NATIONALITIES } from "../lib/nationality";
import { can } from "../lib/roles";
import Factories from "./Factories";
import Admins from "./Admins";
import { LegalRulesSettings } from "./LegalRulesSettings";
import { TasksSettings } from "./TasksSettings";
import { PracaGovSettings } from "./PracaGovSettings";
import { FeedbackSettings } from "./FeedbackSettings";
import { canAccessPage } from "../lib/roles";

type TabId = "general" | "companies" | "factories" | "positions" | "documents" | "legalRules" | "pracaGov" | "tasks" | "funnels" | "email" | "gratyfikant" | "feedback" | "users";
// scoped — вкладка працює для адміна з доступом по містах/фабриках (lib/scope.ts SCOPE_RULES); решту такому
// адміну не показуємо: їхні ендпойнти для скоупу закриті (403 на кожен запит)
const TABS: { id: TabId; label: string; show: (me: Me) => boolean; scoped?: boolean }[] = [
  { id: "general", label: "Фінанси / ставки", show: m => can(m, "viewFinance") },
  { id: "companies", label: "Фірми", show: m => can(m, "editData") },
  { id: "factories", label: "Фабрики", show: m => can(m, "editData"), scoped: true },
  { id: "positions", label: "Посади", show: m => can(m, "editData"), scoped: true },
  { id: "documents", label: "Документи", show: m => can(m, "editData") },
  { id: "legalRules", label: "Правила легальності", show: m => can(m, "legalization") },
  { id: "pracaGov", label: "praca.gov.pl", show: m => can(m, "legalization") },
  { id: "tasks", label: "Задачі", show: m => canAccessPage(m, "/tasks") },
  { id: "funnels", label: "Воронки рекрутації", show: m => can(m, "editData") },
  { id: "email", label: "Email-шаблони", show: m => can(m, "editData"), scoped: true },
  { id: "gratyfikant", label: "Gratyfikant", show: m => can(m, "svodniSensitive") },
  { id: "feedback", label: "Зголошення", show: m => m.isMain },
  { id: "users", label: "Користувачі та ролі", show: m => m.isMain },
];

export default function Settings() {
  const t = useT();
  const me = useMe();
  const tabs = me ? TABS.filter(tab => tab.show(me) && (!me.scope || tab.scoped)) : [];
  // ?tab=… — дип-лінк із загального пошуку (Ctrl+K «Налаштування → …»)
  const [tab, setTab] = useState<TabId>(() => (new URLSearchParams(window.location.search).get("tab") as TabId | null) || tabs[0]?.id || "factories");
  const active = tabs.some(t => t.id === tab) ? tab : tabs[0]?.id; // жодної доступної вкладки — нічого не рендеримо

  return (
    <>
      <div className="mb-5">
        <h1 className="text-xl font-bold tracking-tight text-slate-800">{t("Налаштування")}</h1>
        <p className="mt-0.5 text-sm text-slate-500">{t("Оберіть розділ, який хочете налаштувати")}</p>
      </div>

      <div className="mb-6 flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map(tab => (
          <button key={tab.id} onClick={() => setTab(tab.id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium transition ${
              active === tab.id ? "border-red-600 text-red-700" : "border-transparent text-slate-500 hover:text-slate-700"}`}>
            {t(tab.label)}
          </button>
        ))}
      </div>

      {me && !tabs.length && <Empty>{t("Немає доступних розділів налаштувань")}</Empty>}
      {active === "general" && <div className="space-y-4"><FinanceRates /><SvodniMinRates /></div>}
      {active === "companies" && <CompaniesSettings />}
      {active === "factories" && <Factories />}
      {active === "positions" && <PositionsSettings />}
      {active === "documents" && <DocTypesSettings />}
      {active === "legalRules" && <LegalRulesSettings />}
      {active === "pracaGov" && <PracaGovSettings />}
      {active === "funnels" && <FunnelsSettings />}
      {active === "email" && <><EmailTemplatesSettings />{!me?.scope && <TerminationEmailSettings />}</>}
      {active === "gratyfikant" && <GratyfikantSettings />}
      {active === "tasks" && <TasksSettings />}
      {active === "feedback" && <FeedbackSettings />}
      {active === "users" && me && <Admins me={me} />}
    </>
  );
}

// ─── Finance rates (umowa zlecenie) ───────────────────────────────────────────────
interface Rates {
  vat: number; eePension: number; eeDisability: number; eeSickness: number; eeHealth: number;
  erPension: number; erDisability: number; erAccident: number; erFp: number; erFgsp: number; defaultRate: number;
}
const RATE_FIELDS: { key: keyof Rates; label: string; group: string }[] = [
  { key: "vat", label: "ВАТ (%)", group: "Фактура" },
  { key: "defaultRate", label: "Ставка за замовч. (zł/год брутто)", group: "Фактура" },
  { key: "eePension", label: "Емеритальне (%)", group: "Працівник (утримання)" },
  { key: "eeDisability", label: "Рентове (%)", group: "Працівник (утримання)" },
  { key: "eeSickness", label: "Хворобове (%)", group: "Працівник (утримання)" },
  { key: "eeHealth", label: "Здоровотне (%)", group: "Працівник (утримання)" },
  { key: "erPension", label: "Емеритальне (%)", group: "Роботодавець" },
  { key: "erDisability", label: "Рентове (%)", group: "Роботодавець" },
  { key: "erAccident", label: "Wypadkowe (%)", group: "Роботодавець" },
  { key: "erFp", label: "Fundusz Pracy (%)", group: "Роботодавець" },
  { key: "erFgsp", label: "FGŚP (%)", group: "Роботодавець" },
];
const GROUPS = ["Фактура", "Працівник (утримання)", "Роботодавець"];

function FinanceRates() {
  const t = useT();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<Rates>({ queryKey: ["finance-settings"], queryFn: () => get("/finance/settings") });
  const [v, setV] = useState<Partial<Rates>>({});
  const val = (k: keyof Rates) => (v[k] ?? data?.[k] ?? 0);
  const dirty = Object.keys(v).length > 0;
  const save = useMutation({
    mutationFn: () => put("/finance/settings", { ...data, ...v }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["finance"] });
      qc.invalidateQueries({ queryKey: ["finance-compare"] });
      qc.invalidateQueries({ queryKey: ["finance-settings"] });
      qc.invalidateQueries({ queryKey: ["hours"] });
      setV({});
      toast.success(t("Ставки збережено"));
    },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <Card className="p-5">
      <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-slate-700"><Percent className="h-4 w-4 text-slate-400" /> {t("Ставки ZUS / ВАТ (umowa zlecenie)")}</div>
      <p className="mb-4 text-xs text-slate-400">{t("Студент до 26 років — завжди без внесків (нетто = брутто). ПІТ не утримується (0). Зміни одразу впливають на «Облік годин» і «Фінанси».")}</p>
      {isLoading ? <Spinner /> : (
        <div className="space-y-4">
          {GROUPS.map(g => (
            <div key={g}>
              <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">{t(g)}</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {RATE_FIELDS.filter(f => f.group === g).map(f => (
                  <div key={f.key}>
                    <Label>{t(f.label)}</Label>
                    <Input value={String(val(f.key))} inputMode="decimal"
                      onChange={e => setV(prev => ({ ...prev, [f.key]: Number(e.target.value.replace(",", ".")) || 0 }))} />
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div className="flex justify-end pt-1">
            <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>{t("Зберегти")}</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

// ─── Сводні: мінімальна ставка року (księgowa пара) ──────────────────────────
function SvodniMinRates() {
  const t = useT();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<{ minNetto: number; minBrutto: number }>({
    queryKey: ["svodni-settings"], queryFn: () => get("/svodni/settings"),
  });
  const [v, setV] = useState<{ minNetto?: string; minBrutto?: string }>({});
  const dirty = Object.keys(v).length > 0;
  const save = useMutation({
    mutationFn: () => put("/svodni/settings", {
      minNetto: v.minNetto ?? data?.minNetto, minBrutto: v.minBrutto ?? data?.minBrutto,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["svodni-settings"] });
      qc.invalidateQueries({ queryKey: ["svodni"] });
      setV({});
      toast.success(t("Мінімальні ставки збережено"));
    },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <Card className="p-5">
      <div className="mb-1 text-sm font-semibold text-slate-700">{t("Сводні: мінімальна ставка року")}</div>
      <p className="mb-4 text-xs text-slate-400">{t("Księgowa пара: конто декларується по цій ставці нетто (зараз 25,35/31,40). Зміна одразу впливає на розклад конто/готівки у сводних.")}</p>
      {isLoading ? <Spinner /> : (
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label>{t("Мін. ставка нетто (zł/год)")}</Label>
            <Input className="w-36" inputMode="decimal" value={v.minNetto ?? String(data?.minNetto ?? "")}
              onChange={e => setV(p => ({ ...p, minNetto: e.target.value }))} />
          </div>
          <div>
            <Label>{t("Мін. ставка брутто (zł/год)")}</Label>
            <Input className="w-36" inputMode="decimal" value={v.minBrutto ?? String(data?.minBrutto ?? "")}
              onChange={e => setV(p => ({ ...p, minBrutto: e.target.value }))} />
          </div>
          <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>{t("Зберегти")}</Button>
        </div>
      )}
    </Card>
  );
}


// ─── Recruitment funnels ──────────────────────────────────────────────────────

function FunnelsSettings() {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: funnels = [], isLoading } = useQuery<Funnel[]>({ queryKey: ["funnels"], queryFn: () => get("/funnels") });
  const inv = () => qc.invalidateQueries({ queryKey: ["funnels"] });
  const create = useMutation({
    mutationFn: () => post("/funnels", { name: t("Нова воронка") }),
    onSuccess: () => { inv(); toast.success(t("Воронку створено")); }, onError: (e: any) => toast.error(e.message),
  });
  if (isLoading) return <Spinner />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-500">{t("Створюйте власні воронки рекрутації з потрібними етапами. «Реферали» — вбудована.")}</p>
        <Button onClick={() => create.mutate()} loading={create.isPending}><Plus className="h-4 w-4" /> {t("Нова воронка")}</Button>
      </div>
      {!funnels.length && <Empty>{t("Немає воронок")}</Empty>}
      {funnels.map(f => <FunnelEditor key={f.id} funnel={f} onChanged={inv} confirm={confirm} />)}
    </div>
  );
}

function FunnelEditor({ funnel, onChanged, confirm }: { funnel: Funnel; onChanged: () => void; confirm: ReturnType<typeof useConfirm> }) {
  const t = useT();
  const isReferral = funnel.kind === "referral";
  const [name, setName] = useState(funnel.name);
  const [stages, setStages] = useState<FunnelStage[]>(funnel.stages);
  const dirty = name !== funnel.name || JSON.stringify(stages) !== JSON.stringify(funnel.stages);
  const save = useMutation({
    mutationFn: () => patch(`/funnels/${funnel.id}`, { name, stages }),
    onSuccess: () => { onChanged(); toast.success(t("Збережено")); }, onError: (e: any) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => del(`/funnels/${funnel.id}`),
    onSuccess: () => { onChanged(); toast.success(t("Видалено")); }, onError: (e: any) => toast.error(e.message),
  });
  const setStage = (i: number, p: Partial<FunnelStage>) => setStages(prev => prev.map((s, j) => j === i ? { ...s, ...p } : s));
  const addStage = () => setStages(prev => [...prev, { key: "", label: "", color: "slate" }]);
  const removeStage = (i: number) => setStages(prev => prev.filter((_, j) => j !== i));
  const move = (i: number, dir: number) => setStages(prev => {
    const n = [...prev]; const j = i + dir; if (j < 0 || j >= n.length) return prev;
    [n[i], n[j]] = [n[j]!, n[i]!]; return n;
  });

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2">
        <Input value={name} onChange={e => setName(e.target.value)} className="flex-1 font-medium" />
        <Badge color={isReferral ? "red" : "slate"}>{isReferral ? t("вбудована") : t("власна")}</Badge>
        {!isReferral && (
          <button onClick={async () => { if (await confirm({ title: t("Видалити воронку «{name}»?", { name: funnel.name }), message: t("Воронку без кандидатів буде видалено."), danger: true, confirmText: t("Видалити") })) remove.mutate(); }}
            className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title={t("Видалити")}><Trash2 className="h-4 w-4" /></button>
        )}
      </div>
      <div className="space-y-1.5">
        {stages.map((s, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotClass(s.color)}`} />
            <Input value={s.label} onChange={e => setStage(i, { label: e.target.value })} placeholder={t("Назва етапу")} className="flex-1" />
            <StageColorPicker value={s.color} onChange={c => setStage(i, { color: c })} />
            <div className="flex shrink-0">
              <button onClick={() => move(i, -1)} disabled={i === 0} className="rounded p-1 text-slate-400 hover:bg-slate-100 disabled:opacity-30"><ChevronUp className="h-4 w-4" /></button>
              <button onClick={() => move(i, 1)} disabled={i === stages.length - 1} className="rounded p-1 text-slate-400 hover:bg-slate-100 disabled:opacity-30"><ChevronDown className="h-4 w-4" /></button>
            </div>
            {!isReferral && <button onClick={() => removeStage(i)} className="shrink-0 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>}
            {isReferral && <GripVertical className="h-3.5 w-3.5 shrink-0 text-transparent" />}
          </div>
        ))}
      </div>
      {isReferral && <p className="mt-1.5 text-xs text-slate-400">{t("Етапи рефералів фіксовані (від них залежать бонуси) — можна змінювати назви й кольори.")}</p>}
      <div className="mt-3 flex items-center justify-between">
        {!isReferral
          ? <button onClick={addStage} className="flex items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-red-600 hover:bg-red-50"><Plus className="h-4 w-4" /> {t("Додати етап")}</button>
          : <span />}
        <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>{t("Зберегти")}</Button>
      </div>
    </Card>
  );
}

// ─── Companies (our agencies) ─────────────────────────────────────────────────
function CompaniesSettings() {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: companies = [], isLoading } = useQuery<Company[]>({ queryKey: ["companies"], queryFn: () => get("/companies") });
  const [name, setName] = useState("");
  const inv = () => { qc.invalidateQueries({ queryKey: ["companies"] }); qc.invalidateQueries({ queryKey: ["factories"] }); qc.invalidateQueries({ queryKey: ["workers"] }); };
  const create = useMutation({ mutationFn: () => post("/companies", { name: name.trim() }), onSuccess: () => { setName(""); inv(); toast.success(t("Додано")); }, onError: (e: any) => toast.error(e.message) });
  const rename = useMutation({ mutationFn: (v: { id: number; name: string }) => patch(`/companies/${v.id}`, { name: v.name }), onSuccess: () => { inv(); toast.success(t("Збережено")); }, onError: (e: any) => toast.error(e.message) });
  const setEmploys = useMutation({ mutationFn: (v: { id: number; employsWorkers: boolean }) => patch(`/companies/${v.id}`, { employsWorkers: v.employsWorkers }), onSuccess: inv, onError: (e: any) => toast.error(e.message) });
  const remove = useMutation({ mutationFn: (id: number) => del(`/companies/${id}`), onSuccess: () => { inv(); toast.success(t("Видалено")); }, onError: (e: any) => toast.error(e.message) });
  if (isLoading) return <Spinner />;
  return (
    <Card className="p-5">
      <div className="mb-1 text-sm font-semibold text-slate-700">{t("Наші фірми")}</div>
      <p className="mb-4 text-xs text-slate-400">{t("Фірми, від яких ваші працівники працюють у клієнтів (напр. ES, ESO, Klinex). До фірми прив'язуються фабрики та працівники.")}</p>
      <div className="mb-4 flex gap-2">
        <Input value={name} onChange={e => setName(e.target.value)} placeholder={t("Назва фірми")} onKeyDown={e => { if (e.key === "Enter" && name.trim()) create.mutate(); }} className="max-w-xs" />
        <Button onClick={() => create.mutate()} loading={create.isPending} disabled={!name.trim()}><Plus className="h-4 w-4" /> {t("Додати")}</Button>
      </div>
      {!companies.length ? <Empty>{t("Немає фірм")}</Empty> : (
        <div className="space-y-1.5">
          {companies.map(co => <CompanyRow key={co.id} co={co} onRename={(n) => rename.mutate({ id: co.id, name: n })} onEmploys={v => setEmploys.mutate({ id: co.id, employsWorkers: v })}
            onDelete={async () => { if (await confirm({ title: t("Видалити фірму «{name}»?", { name: co.name }), danger: true, confirmText: t("Видалити") })) remove.mutate(co.id); }} />)}
        </div>
      )}
    </Card>
  );
}

function CompanyRow({ co, onRename, onDelete, onEmploys }: { co: Company; onRename: (n: string) => void; onDelete: () => void; onEmploys: (v: boolean) => void }) {
  const t = useT();
  const [name, setName] = useState(co.name);
  const [showRegistry, setShowRegistry] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-slate-200 px-2 py-1.5">
      <Input value={name} onChange={e => setName(e.target.value)} className="flex-1" />
      <Badge color="slate">{co.workerCount ?? 0} {t("прац.")}</Badge>
      <label className="flex shrink-0 items-center gap-1 text-xs text-slate-500" title={t("Зняти для приватних підприємців власників (RS/TS): вони не укладають умов і не показуються як роботодавець")}>
        <input type="checkbox" checked={co.employsWorkers !== false} onChange={e => onEmploys(e.target.checked)} /> {t("роботодавець")}
      </label>
      {name.trim() && name !== co.name && <Button variant="secondary" onClick={() => onRename(name.trim())}>{t("Зберегти")}</Button>}
      <button onClick={() => setShowRegistry(true)} className="shrink-0 rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Реквізити (KRS/REGON/адреса) — для документів")}><Landmark className="h-4 w-4" /></button>
      <button onClick={onDelete} className="shrink-0 rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title={t("Видалити")}><Trash2 className="h-4 w-4" /></button>
      {showRegistry && <CompanyRegistryModal co={co} onClose={() => setShowRegistry(false)} />}
    </div>
  );
}

// Реквізити KRS — {%Nazwa firmy%}/{%NIP firmy%}/{%KRS firmy%}/{%REGON firmy%}/
// адреса/{%Reprezentant firmy%} у шаблонах Umowa (worker-docs-signing). Дані
// беруться з офіційного реєстру KRS, не вигадуються.
function CompanyRegistryModal({ co, onClose }: { co: Company; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [f, setF] = useState({
    legalName: co.legalName ?? "", nip: co.nip ?? "", krs: co.krs ?? "", regon: co.regon ?? "",
    street: co.street ?? "", houseNumber: co.houseNumber ?? "", postalCode: co.postalCode ?? "", city: co.city ?? "",
    representative: co.representative ?? "",
    pkd: co.pkd ?? "",
    contactEmail: co.contactEmail ?? "", contactPhone: co.contactPhone ?? "",
    kraz: co.kraz ?? "", headcountEmployment: co.headcountEmployment != null ? String(co.headcountEmployment) : "", headcountCivil: co.headcountCivil != null ? String(co.headcountCivil) : "",
  });
  const save = useMutation({
    mutationFn: () => patch(`/companies/${co.id}`, f),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["companies"] }); toast.success(t("Збережено")); onClose(); },
    onError: (e: any) => toast.error(e.message),
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(v => ({ ...v, [k]: e.target.value }));
  return (
    <Modal open onClose={onClose} title={t("Реквізити — {name}", { name: co.name })}>
      <div className="space-y-3">
        <p className="text-xs text-slate-400">{t("Підставляються в Umowa та інші документи (бібліотека шаблонів). Джерело — офіційний реєстр KRS.")}</p>
        <div><Label>{t("Повна юридична назва")}</Label><Input value={f.legalName} onChange={set("legalName")} placeholder="Eurosupport Group Sp. z o.o." /></div>
        <div className="grid grid-cols-3 gap-2">
          <div><Label>NIP</Label><Input value={f.nip} onChange={set("nip")} /></div>
          <div><Label>KRS</Label><Input value={f.krs} onChange={set("krs")} /></div>
          <div><Label>REGON</Label><Input value={f.regon} onChange={set("regon")} /></div>
        </div>
        <div className="grid grid-cols-[2fr_1fr] gap-2">
          <div><Label>{t("Вулиця")}</Label><Input value={f.street} onChange={set("street")} /></div>
          <div><Label>{t("Номер")}</Label><Input value={f.houseNumber} onChange={set("houseNumber")} /></div>
        </div>
        <div className="grid grid-cols-[1fr_2fr] gap-2">
          <div><Label>{t("Індекс")}</Label><Input value={f.postalCode} onChange={set("postalCode")} placeholder="20-076" /></div>
          <div><Label>{t("Місто")}</Label><Input value={f.city} onChange={set("city")} /></div>
        </div>
        <div><Label>{t("Представник (ПІБ + посада)")}</Label><Input value={f.representative} onChange={set("representative")} placeholder="Alona Kovalchuk – Prezes Zarządu" /></div>
        <div><Label>{t("PKD (переважна діяльність) — для powiadomienia UA")}</Label><Input value={f.pkd} onChange={set("pkd")} placeholder="78.10.Z" /></div>
        <div className="grid grid-cols-2 gap-2">
          <div><Label>{t("E-mail фірми (powiadomienie 1.2)")}</Label><Input type="email" value={f.contactEmail} onChange={set("contactEmail")} placeholder="biuro@…" /></div>
          <div><Label>{t("Телефон фірми (powiadomienie 1.3)")}</Label><Input value={f.contactPhone} onChange={set("contactPhone")} placeholder="+48 …" /></div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div><Label>{t("Numer KRAZ")}</Label><Input value={f.kraz} onChange={set("kraz")} placeholder="12345" /></div>
          <div><Label>{t("Осіб за umową o pracę")}</Label><Input type="number" min={0} value={f.headcountEmployment} onChange={set("headcountEmployment")} /></div>
          <div><Label>{t("Осіб за umowami cywilnoprawnymi")}</Label><Input type="number" min={0} value={f.headcountCivil} onChange={set("headcountCivil")} /></div>
        </div>
        <p className="text-xs text-slate-400">{t("KRAZ і чисельність — секції 1 і 4 форми PSZ-PPWPU (powiadomienie на praca.gov.pl); чисельність «на день подачі», 0 якщо нема.")}</p>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>{t("Зберегти")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Document types (required-docs catalogue) ─────────────────────────────────
function DocTypesSettings() {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: types = [], isLoading } = useQuery<DocumentType[]>({ queryKey: ["document-types"], queryFn: () => get("/document-types") });
  const [name, setName] = useState("");
  const inv = () => qc.invalidateQueries({ queryKey: ["document-types"] });
  const create = useMutation({ mutationFn: () => post("/document-types", { name: name.trim() }), onSuccess: () => { setName(""); inv(); toast.success(t("Додано")); }, onError: (e: any) => toast.error(e.message) });
  const upd = useMutation({ mutationFn: (v: { id: number; patch: any }) => patch(`/document-types/${v.id}`, v.patch), onSuccess: inv, onError: (e: any) => toast.error(e.message) });
  const remove = useMutation({ mutationFn: (id: number) => del(`/document-types/${id}`), onSuccess: () => { inv(); toast.success(t("Видалено")); }, onError: (e: any) => toast.error(e.message) });
  if (isLoading) return <Spinner />;
  return (
    <Card className="p-5">
      <div className="mb-1 text-sm font-semibold text-slate-700">{t("Обов'язкові документи")}</div>
      <p className="mb-4 text-xs text-slate-400">{t("Список документів, які мають бути у працівників. Редагуйте за змін у законодавстві — він відображається в картці кожного працівника.")}</p>
      <div className="mb-4 flex gap-2">
        <Input value={name} onChange={e => setName(e.target.value)} placeholder={t("Назва документа")} onKeyDown={e => { if (e.key === "Enter" && name.trim()) create.mutate(); }} className="max-w-xs" />
        <Button onClick={() => create.mutate()} loading={create.isPending} disabled={!name.trim()}><Plus className="h-4 w-4" /> {t("Додати")}</Button>
      </div>
      {!types.length ? <Empty>{t("Немає документів")}</Empty> : (
        <div className="space-y-1.5">
          {types.map(d => <DocTypeRow key={d.id} d={d} onSave={p => upd.mutate({ id: d.id, patch: p })}
            onDelete={async () => { if (await confirm({ title: t("Видалити документ «{name}»?", { name: d.name }), danger: true, confirmText: t("Видалити") })) remove.mutate(d.id); }} />)}
        </div>
      )}
    </Card>
  );
}

function DocTypeRow({ d, onSave, onDelete }: { d: DocumentType; onSave: (p: any) => void; onDelete: () => void }) {
  const t = useT();
  const [name, setName] = useState(d.name);
  const Icon = docTypeIcon(d.icon);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 px-2 py-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Icon className="h-4 w-4 shrink-0 text-slate-400" />
        <Input value={name} onChange={e => setName(e.target.value)} className="min-w-40 flex-1" />
        <Select value={d.icon ?? ""} onChange={e => onSave({ icon: e.target.value || null })} className="w-40" title={t("Іконка")}>
          <option value="">{t("— без іконки —")}</option>
          {DOC_TYPE_ICON_KEYS.map(k => <option key={k} value={k}>{t(DOC_TYPE_ICONS[k]!.label)}</option>)}
        </Select>
        <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={d.required} onChange={e => onSave({ required: e.target.checked })} /> {t("обов'язковий")}</label>
        <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={d.hasExpiry} onChange={e => onSave({ hasExpiry: e.target.checked })} /> {t("має термін дії")}</label>
        {name.trim() && name !== d.name && <Button variant="secondary" onClick={() => onSave({ name: name.trim() })}>{t("Зберегти")}</Button>}
        {!d.isSystem && <button onClick={onDelete} className="shrink-0 rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title={t("Видалити")}><Trash2 className="h-4 w-4" /></button>}
      </div>
      {/* Легалізація (02.09.2026): що документ «дає» + строки + для кого. code — стабільний ключ сіду, не правиться. */}
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
        {d.code && <span className="rounded bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-400" title={t("Стабільний ключ (не редагується)")}>{d.code}</span>}
        <Select value={d.category} onChange={e => onSave({ category: e.target.value })} className="w-36" title={t("Категорія")}>
          {(Object.keys(DOC_CATEGORY_LABEL) as DocCategory[]).map(c => <option key={c} value={c}>{t(DOC_CATEGORY_LABEL[c])}</option>)}
        </Select>
        <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={d.grantsStay} onChange={e => onSave({ grantsStay: e.target.checked })} /> {t("підстава перебування")}</label>
        <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={d.grantsWork} onChange={e => onSave({ grantsWork: e.target.checked })} /> {t("підстава праці")}</label>
        <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={d.requiresEmployerMatch} onChange={e => onSave({ requiresEmployerMatch: e.target.checked })} /> {t("на роботодавця")}</label>
        <label className="flex items-center gap-1.5 text-xs text-slate-500">
          {t("нагадувати за")}
          <Input type="number" min={0} value={d.renewalLeadDays ?? ""} placeholder="—"
            onChange={e => onSave({ renewalLeadDays: e.target.value === "" ? null : Number(e.target.value) })} className="w-16 py-1 text-center" />
          {t("дн.")}
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-500">
          {t("типовий строк")}
          <Input type="number" min={0} value={d.defaultValidityDays ?? ""} placeholder="—"
            onChange={e => onSave({ defaultValidityDays: e.target.value === "" ? null : Number(e.target.value) })} className="w-16 py-1 text-center" />
          {t("дн.")}
        </label>
        <NatMultiSelect value={d.appliesToNationalities} onChange={v => onSave({ appliesToNationalities: v })} />
        <label className="flex items-center gap-1.5 text-xs text-slate-600" title={t("Система сама просить цей документ у бот перед кінцем строку і нагадує; офіс отримує задачу лише перевірити файл або звʼязатись")}>
          <input type="checkbox" checked={d.selfService} onChange={e => onSave({ selfService: e.target.checked })} /> {t("працівник надсилає сам")}
        </label>
        <label className="ml-auto flex items-center gap-1.5 text-xs font-medium text-slate-600">
          <input type="checkbox" checked={d.isActive} onChange={e => onSave({ isActive: e.target.checked })} /> {t("активний")}
        </label>
      </div>
      {/* 11.10.2026: що працівник вписує сам при завантаженні на /docs/:token (усі відмічені — обовʼязкові) */}
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2 text-xs text-slate-500">
        <span title={t("Поля, які працівник заповнює на сторінці завантаження разом із файлом; офіс потім перевіряє й може виправити")}>{t("працівник вписує при завантаженні:")}</span>
        {WORKER_FIELD_KEYS.map(k => {
          const on = (d.workerFields ?? []).includes(k);
          return (
            <label key={k} className="flex items-center gap-1 text-slate-600">
              <input type="checkbox" checked={on} onChange={e => { const next = WORKER_FIELD_KEYS.filter(x => (x === k ? e.target.checked : (d.workerFields ?? []).includes(x))); onSave({ workerFields: next }); }} />
              {t(WORKER_FIELD_LABEL[k])}
            </label>
          );
        })}
        {!(d.workerFields?.length) && <span className="text-slate-400">— {t("лише файл")}</span>}
      </div>
    </div>
  );
}

// Мультивибір національностей (групи ua/eu/non_eu + каталог) для appliesToNationalities.
// Порожньо = застосовується до всіх. Компактний dropdown у стилі SearchableSelect.
function NatMultiSelect({ value, onChange }: { value: string[] | null; onChange: (v: string[] | null) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);
  const sel = new Set(value ?? []);
  const toggle = (v: string) => {
    const n = new Set(sel);
    n.has(v) ? n.delete(v) : n.add(v);
    onChange(n.size === 0 ? null : [...n]);
  };
  const label = !value || value.length === 0 ? t("усі") : `${value.length} ${t("обрано")}`;
  return (
    <div ref={boxRef} className="relative">
      <button type="button" onClick={() => setOpen(v => !v)}
        className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-600 hover:border-slate-400">
        {t("Громадянство")}: {label}
      </button>
      {open && (
        <div className="absolute z-20 mt-1 max-h-72 w-56 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{t("Групи")}</div>
          {Object.entries(NAT_GROUP_LABEL).map(([g, lbl]) => (
            <label key={g} className="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs text-slate-600 hover:bg-slate-50">
              <input type="checkbox" checked={sel.has(g)} onChange={() => toggle(g)} /> {t(lbl)}
            </label>
          ))}
          <div className="mb-1 mt-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{t("Каталог")}</div>
          {NATIONALITIES.map(n => (
            <label key={n.value} className="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs text-slate-600 hover:bg-slate-50">
              <input type="checkbox" checked={sel.has(n.value)} onChange={() => toggle(n.value)} /> {n.flag} {t(n.label)}
            </label>
          ))}
          <button type="button" onClick={() => onChange(null)} className="mt-1 w-full rounded px-1.5 py-1 text-left text-xs text-red-600 hover:bg-red-50">{t("Скинути (= усі)")}</button>
        </div>
      )}
    </div>
  );
}

// ─── Work positions (roles catalogue) ─────────────────────────────────────────
function PositionsSettings() {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: positions = [], isLoading } = useQuery<Position[]>({ queryKey: ["positions"], queryFn: () => get("/positions") });
  const [name, setName] = useState("");
  const [color, setColor] = useState("slate");
  const inv = () => { qc.invalidateQueries({ queryKey: ["positions"] }); qc.invalidateQueries({ queryKey: ["workers"] }); };
  const create = useMutation({ mutationFn: () => post("/positions", { name: name.trim(), color }), onSuccess: () => { setName(""); inv(); toast.success(t("Додано")); }, onError: (e: any) => toast.error(e.message) });
  const upd = useMutation({ mutationFn: (v: { id: number; patch: any }) => patch(`/positions/${v.id}`, v.patch), onSuccess: inv, onError: (e: any) => toast.error(e.message) });
  const remove = useMutation({ mutationFn: (id: number) => del(`/positions/${id}`), onSuccess: () => { inv(); toast.success(t("Видалено")); }, onError: (e: any) => toast.error(e.message) });
  const scoped = !!useMe()?.scope; // доступ по містах: лише посади своїх фабрик; спільний довідник не править
  if (isLoading) return <Spinner />;
  if (scoped) return <FactoryPositionsCard positions={positions} />;
  return (
    <div className="space-y-4">
    <FactoryPositionsCard positions={positions} />
    <Card className="p-5">
      <div className="mb-1 text-sm font-semibold text-slate-700">{t("Посади (становіска праці)")}</div>
      <p className="mb-4 text-xs text-slate-400">{t("Ролі, які можуть мати працівники (напр. Pracownik produkcji, Wózkowy, Brygadista). Вони відображаються у графіках і замовленнях. Нові ролі можна додавати будь-коли.")}</p>
      <div className="mb-4 flex flex-wrap gap-2">
        <Input value={name} onChange={e => setName(e.target.value)} placeholder={t("Назва посади")} onKeyDown={e => { if (e.key === "Enter" && name.trim()) create.mutate(); }} className="max-w-xs" />
        <StageColorPicker value={color} onChange={setColor} />
        <Button onClick={() => create.mutate()} loading={create.isPending} disabled={!name.trim()}><Plus className="h-4 w-4" /> {t("Додати")}</Button>
      </div>
      {!positions.length ? <Empty>{t("Немає посад")}</Empty> : (
        <div className="space-y-1.5">
          {positions.map(p => <PositionRow key={p.id} p={p} onSave={patch => upd.mutate({ id: p.id, patch })}
            onDelete={async () => { if (await confirm({ title: t("Видалити посаду «{name}»?", { name: p.name }), danger: true, confirmText: t("Видалити") })) remove.mutate(p.id); }} />)}
        </div>
      )}
    </Card>
    </div>
  );
}

// Посади ВСЕРЕДИНІ фабрики (зголошення #12, 03.11.2026): обрав фабрику → її посади з усім, що посада на ній
// визначає — ставки (лише viewFinance/factoryRates), обовʼязки в умові (Czynności), Stanowisko і KZiS для
// powiadomienia. Той самий рядок factory_positions, що й «Розрізняти посади» у фабриці та praca.gov → Фабрики.
type FacPosRow = { positionId: number; name: string | null; color: string | null; isActive: boolean | null; contractDuties: string | null; uaStanowisko: string | null; kzisCode: string | null; catalogKzis: string | null; workers: number; rate?: number | null; rateNetto?: number | null; invoiceRate?: number | null };
function FactoryPositionsCard({ positions }: { positions: Position[] }) {
  const t = useT();
  const qc = useQueryClient();
  const me = useMe();
  const canRates = can(me, "viewFinance") || can(me, "factoryRates");
  const { data: factories = [] } = useQuery<Factory[]>({ queryKey: ["factories"], queryFn: () => get("/factories") });
  const [factoryId, setFactoryId] = useState<string>(() => { try { return localStorage.getItem("settings.facpos.factory") ?? ""; } catch { return ""; } });
  const pick = (v: string) => { setFactoryId(v); try { localStorage.setItem("settings.facpos.factory", v); } catch { /* ignore */ } };
  const fid = factories.some(f => f.id === Number(factoryId)) ? Number(factoryId) : null; // запамʼятана фабрика мусить бути в моєму списку
  const key = ["factory-positions", fid];
  const { data: rows = [], isLoading } = useQuery<FacPosRow[]>({ queryKey: key, queryFn: () => get(`/factories/${fid}/positions`), enabled: !!fid });
  const inv = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["factories"] }); };
  const save = useMutation({ mutationFn: (v: { positionId: number; patch: Record<string, unknown> }) => put(`/factories/${fid}/positions/${v.positionId}`, v.patch), onSuccess: inv, onError: (e: any) => toast.error(e.message) });
  const remove = useMutation({ mutationFn: (positionId: number) => del(`/factories/${fid}/positions/${positionId}`), onSuccess: () => { inv(); toast.success(t("Прибрано з фабрики")); }, onError: (e: any) => toast.error(e.message) });
  const [addId, setAddId] = useState("");
  const [newName, setNewName] = useState("");
  const createAndAdd = useMutation({
    mutationFn: async () => { const p = await post<Position>("/positions", { name: newName.trim(), color: "slate" }); await put(`/factories/${fid}/positions/${p.id}`, {}); },
    onSuccess: () => { setNewName(""); inv(); qc.invalidateQueries({ queryKey: ["positions"] }); toast.success(t("Додано")); }, onError: (e: any) => toast.error(e.message),
  });
  const onFactory = new Set(rows.map(r => r.positionId));
  const free = positions.filter(p => !onFactory.has(p.id) && p.isActive !== false);
  const fac = factories.find(f => f.id === fid);
  return (
    <Card className="p-5">
      <div className="mb-1 text-sm font-semibold text-slate-700">{t("Посади на фабриці")}</div>
      <p className="mb-3 text-xs text-slate-400">{t("Які посади є на фабриці і що вони на ній означають: ставки, обовʼязки в умові, Stanowisko й kod KZiS для powiadomienia. Посада без фабрики не діє — тут вона «живе».")}</p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select value={factoryId} onChange={e => pick(e.target.value)} className="w-64">
          <option value="">{t("Оберіть фабрику")}</option>
          {[...factories].sort((a, b) => a.name.localeCompare(b.name, "pl")).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </Select>
        {fac && !fac.usesPositions && rows.length === 0 && <span className="text-xs text-slate-400">{t("На фабриці посади не розрізняються — додайте першу, і це ввімкнеться")}</span>}
      </div>
      {fid && (isLoading ? <Spinner /> : (
        <div className="space-y-2">
          {!rows.length && <Empty>{t("На цій фабриці ще немає посад")}</Empty>}
          {rows.map(r => <FactoryPositionRow key={`${fid}-${r.positionId}`} r={r} canRates={canRates}
            onSave={patch => save.mutateAsync({ positionId: r.positionId, patch })} onRemove={() => remove.mutate(r.positionId)} />)}
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <Select value={addId} onChange={e => setAddId(e.target.value)} className="w-56">
              <option value="">{t("Додати посаду з каталогу…")}</option>
              {free.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            <Button variant="secondary" disabled={!addId || save.isPending} onClick={() => { save.mutate({ positionId: Number(addId), patch: {} }); setAddId(""); }}><Plus className="h-4 w-4" /> {t("Додати")}</Button>
            <span className="text-xs text-slate-400">{t("або")}</span>
            <Input value={newName} onChange={e => setNewName(e.target.value)} placeholder={t("Нова посада (лише для цієї фабрики)")} className="w-56" onKeyDown={e => { if (e.key === "Enter" && newName.trim()) createAndAdd.mutate(); }} />
            <Button variant="secondary" disabled={!newName.trim() || createAndAdd.isPending} onClick={() => createAndAdd.mutate()}><Plus className="h-4 w-4" /> {t("Створити")}</Button>
          </div>
        </div>
      ))}
    </Card>
  );
}

function FactoryPositionRow({ r, canRates, onSave, onRemove }: { r: FacPosRow; canRates: boolean; onSave: (patch: Record<string, unknown>) => Promise<unknown>; onRemove: () => void }) {
  const t = useT();
  const confirm = useConfirm();
  const num = (v: number | null | undefined) => (v == null ? "" : String(v));
  const orig = { rate: num(r.rate), rateNetto: num(r.rateNetto), invoiceRate: num(r.invoiceRate), contractDuties: r.contractDuties ?? "", uaStanowisko: r.uaStanowisko ?? "", kzisCode: r.kzisCode ?? "" };
  const [f, setF] = useState(orig);
  // Поля зберігаються при виході з поля; явна кнопка й позначка — щоб було видно, що збережено (зголошення #81)
  const [saved, setSaved] = useState(false);
  const dirty = (Object.keys(f) as (keyof typeof f)[]).filter(k => k !== "kzisCode" && f[k] !== orig[k]);
  const commit = (patch: Record<string, unknown>) => onSave(patch).then(() => { setSaved(true); window.setTimeout(() => setSaved(false), 2500); }).catch(() => { /* тост — у мутації */ });
  const blur = (k: keyof typeof f, o: string) => () => { if (f[k] !== o) void commit({ [k]: f[k] }); };
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${badgeClass(r.color ?? "slate")}`}><span className={`h-2 w-2 rounded-full ${dotClass(r.color ?? "slate")}`} />{r.name}</span>
        <span className="text-xs text-slate-400">{t("людей: {n}", { n: r.workers })}</span>
        {dirty.length > 0 && <Button variant="secondary" className="px-2 py-0.5 text-xs" onClick={() => void commit(Object.fromEntries(dirty.map(k => [k, f[k]])))}>{t("Зберегти")}</Button>}
        {saved && !dirty.length && <span className="text-xs font-medium text-emerald-600">✓ {t("Збережено")}</span>}
        {canRates && (
          <span className="ml-auto flex items-center gap-1.5 text-xs text-slate-500">
            {t("Платимо")}<Input value={f.rate} onChange={e => setF({ ...f, rate: e.target.value })} onBlur={blur("rate", num(r.rate))} inputMode="decimal" placeholder={t("zł/год")} className="w-16 px-1 text-center" />
            {t("Нетто")}<Input value={f.rateNetto} onChange={e => setF({ ...f, rateNetto: e.target.value })} onBlur={blur("rateNetto", num(r.rateNetto))} inputMode="decimal" placeholder={t("zł/год")} className="w-16 px-1 text-center" />
            {t("Клієнт")}<Input value={f.invoiceRate} onChange={e => setF({ ...f, invoiceRate: e.target.value })} onBlur={blur("invoiceRate", num(r.invoiceRate))} inputMode="decimal" placeholder={t("zł/год")} className="w-16 px-1 text-center" />
          </span>
        )}
        <button onClick={async () => { if (await confirm({ title: t("Прибрати посаду «{name}» з фабрики?", { name: r.name ?? "" }), danger: true, confirmText: t("Прибрати") })) onRemove(); }}
          className={`${canRates ? "" : "ml-auto "}shrink-0 rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600`} title={t("Прибрати з фабрики")}><Trash2 className="h-4 w-4" /></button>
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_8rem]">
        <Input value={f.contractDuties} onChange={e => setF({ ...f, contractDuties: e.target.value })} onBlur={blur("contractDuties", r.contractDuties ?? "")} placeholder={t("Обов'язки в умові (Czynności) для цієї посади")} className="text-xs" />
        <Input value={f.uaStanowisko} onChange={e => setF({ ...f, uaStanowisko: e.target.value })} onBlur={blur("uaStanowisko", r.uaStanowisko ?? "")} placeholder={t("Stanowisko для powiadomienia (порожньо — з обовʼязків/назви)")} className="text-xs" />
        <KzisInput value={r.kzisCode ?? ""} onCommit={v => void commit({ kzisCode: v })} placeholder={r.catalogKzis ? `KZiS ${r.catalogKzis}` : t("код KZiS")} className="w-full text-xs" />
      </div>
    </div>
  );
}

function PositionRow({ p, onSave, onDelete }: { p: Position; onSave: (patch: any) => void; onDelete: () => void }) {
  const t = useT();
  const [name, setName] = useState(p.name);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-2 py-1.5">
      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${badgeClass(p.color)}`}><span className={`h-2 w-2 rounded-full ${dotClass(p.color)}`} />{p.name}</span>
      <Input value={name} onChange={e => setName(e.target.value)} className="min-w-32 flex-1" />
      <KzisInput value={p.kzisCode ?? ""} onCommit={v => onSave({ kzisCode: v })} placeholder={t("код KZiS")} className="w-28" showName={false} />
      <StageColorPicker value={p.color} onChange={c => onSave({ color: c })} />
      {name.trim() && name !== p.name && <Button variant="secondary" onClick={() => onSave({ name: name.trim() })}>{t("Зберегти")}</Button>}
      <button onClick={onDelete} className="shrink-0 rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title={t("Видалити")}><Trash2 className="h-4 w-4" /></button>
    </div>
  );
}

// ─── Email templates (client-facing letters) ─────────────────────────────────
// Глобальний список шаблонів листа з графіком; кожному отримувачу фабрики можна
// призначити свій (Фабрики → Email клієнта). isDefault — для отримувачів без шаблону.
type EmailTpl = { subject: string; body: string };

function EmailTemplatesSettings() {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const me = useMe();
  const { data, isLoading } = useQuery<{ templates: EmailTemplate[]; defaults: EmailTpl }>({
    queryKey: ["email-templates"], queryFn: () => get("/email-templates"),
  });
  const templates = data?.templates ?? [];
  const [selId, setSelId] = useState<number | "new" | null>(null);
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const inv = () => qc.invalidateQueries({ queryKey: ["email-templates"] });
  const pick = (tp: EmailTemplate | "new") => {
    if (tp === "new") { setSelId("new"); setName(""); setSubject(data?.defaults.subject ?? ""); setBody(data?.defaults.body ?? ""); return; }
    setSelId(tp.id); setName(tp.name); setSubject(tp.subject); setBody(tp.body);
  };
  // перший шаблон обирається автоматично після завантаження
  useEffect(() => {
    if (selId === null && templates.length) pick(templates.find(x => x.isDefault) ?? templates[0]!);
  }, [templates, selId]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => selId === "new"
      ? post<EmailTemplate>("/email-templates", { name, subject, body })
      : put<EmailTemplate>(`/email-templates/${selId}`, { name, subject, body }),
    onSuccess: (row) => { inv(); setSelId(row.id); toast.success(t("Збережено")); },
    onError: (e: any) => toast.error(e.message),
  });
  const makeDefault = useMutation({
    mutationFn: (id: number) => post(`/email-templates/${id}/default`),
    onSuccess: () => { inv(); toast.success(t("Стандартний шаблон змінено")); },
    onError: (e: any) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/email-templates/${id}`),
    onSuccess: () => { inv(); setSelId(null); toast.success(t("Видалено")); },
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading || !data) return <Spinner />;
  const current = typeof selId === "number" ? templates.find(x => x.id === selId) : undefined;
  const scoped = !!me?.scope;                       // доступ по містах: правити можна лише власні шаблони
  const locked = !!current && current.editable === false;
  return (
    <div className="flex max-w-4xl flex-col gap-3 md:flex-row">
      <Card className="p-3 md:w-64 md:shrink-0">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-700">{t("Шаблони")}</h3>
          <button type="button" onClick={() => pick("new")} className="flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium text-red-600 hover:bg-red-50"><Plus className="h-3.5 w-3.5" /> {t("Новий")}</button>
        </div>
        <div className="space-y-1">
          {templates.map(tp => (
            <button key={tp.id} type="button" onClick={() => pick(tp)}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-sm ${selId === tp.id ? "bg-red-50 text-red-700" : "text-slate-700 hover:bg-slate-50"}`}>
              <span className="truncate">{tp.name}</span>
              {tp.isDefault ? <Badge color="slate">{t("стандартний")}</Badge> : scoped && tp.mine && <Badge color="green">{t("мій")}</Badge>}
            </button>
          ))}
          {selId === "new" && <div className="rounded-lg bg-red-50 px-2.5 py-1.5 text-sm text-red-700">{t("Новий шаблон")}</div>}
        </div>
      </Card>
      <Card className="flex-1 p-4">
        <p className="mb-3 text-xs text-slate-500">{t("Використовується при надсиланні графіку на фабрику (день або тиждень). Лист — польською; графік додається Excel-файлом. Кожному отримувачу фабрики можна призначити свій шаблон.")}</p>
        {selId === null ? <p className="text-sm text-slate-400">{t("Оберіть шаблон або створіть новий.")}</p> : (
          <div className="space-y-3">
            <div>
              <Label>{t("Назва шаблону")}</Label>
              <Input value={name} onChange={e => setName(e.target.value)} readOnly={locked} placeholder={t("напр. Standardowy / Dla kierownika zmiany")} />
            </div>
            <div>
              <Label>{t("Тема листа")}</Label>
              <Input value={subject} onChange={e => setSubject(e.target.value)} readOnly={locked} />
            </div>
            <div>
              <Label>{t("Текст листа")}</Label>
              <textarea value={body} onChange={e => setBody(e.target.value)} rows={13} readOnly={locked}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-red-300 focus:outline-none" />
            </div>
            <p className="text-xs text-slate-400">{t("Плейсхолдери: {data} — дата дня або період тижня, {fabryka} — назва фабрики.")}</p>
            {locked ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-slate-500">{t("Це спільний шаблон — його можна лише переглядати. Щоб змінити текст, створіть власний на його основі.")}</p>
                <Button onClick={() => { setSelId("new"); setName(""); }}><Plus className="h-4 w-4" /> {t("Створити свій на основі цього")}</Button>
              </div>
            ) : (
            <div className="flex flex-wrap gap-2">
              <Button loading={save.isPending} disabled={!name.trim() || !subject.trim() || !body.trim()} onClick={() => save.mutate()}>{t("Зберегти")}</Button>
              <Button variant="secondary" onClick={() => { setSubject(data.defaults.subject); setBody(data.defaults.body); }}>{t("Скинути до стандартного")}</Button>
              {current && !current.isDefault && !scoped && <Button variant="secondary" onClick={() => makeDefault.mutate(current.id)}>{t("Зробити стандартним")}</Button>}
              {current && !current.isDefault && (
                <Button variant="secondary" onClick={async () => {
                  if (await confirm({ title: t("Видалити шаблон «{name}»?", { name: current.name }), message: t("Отримувачі з цим шаблоном перейдуть на стандартний."), danger: true, confirmText: t("Видалити") })) remove.mutate(current.id);
                }}><Trash2 className="h-4 w-4" /> {t("Видалити")}</Button>
              )}
            </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

// Лист роботодавцю про виповідзення працівника — один шаблон у settings
// (GET/PUT /termination-email-template); надсилається з профілю після внесення дати.
function TerminationEmailSettings() {
  const t = useT();
  const qc = useQueryClient();
  const { data } = useQuery<{ template: EmailTpl; defaults: EmailTpl }>({ queryKey: ["termination-email-template"], queryFn: () => get("/termination-email-template") });
  const [subject, setSubject] = useState<string | null>(null);
  const [body, setBody] = useState<string | null>(null);
  const subj = subject ?? data?.template.subject ?? "";
  const txt = body ?? data?.template.body ?? "";
  const save = useMutation({
    mutationFn: () => put<EmailTpl>("/termination-email-template", { subject: subj, body: txt }),
    onSuccess: (saved) => {
      // спершу кеш, потім скидання локального стану — інакше поля на мить показують старий текст
      qc.setQueryData<{ template: EmailTpl; defaults: EmailTpl }>(["termination-email-template"], (old) => old ? { ...old, template: saved } : old);
      setSubject(null); setBody(null); toast.success(t("Збережено"));
    },
    onError: (e: any) => toast.error(e.message),
  });
  if (!data) return null;
  return (
    <Card className="mt-3 max-w-4xl p-4">
      <h3 className="mb-1 text-sm font-semibold text-slate-700">{t("Лист роботодавцю про виповідзення")}</h3>
      <p className="mb-3 text-xs text-slate-500">{t("Пропонується одразу після внесення дати виповідзення в профілі (і кнопкою «Лист роботодавцю» біля дати). Адреса обирається зі списку отримувачів фабрики. Лист — польською.")}</p>
      <div className="space-y-3">
        <div>
          <Label>{t("Тема листа")}</Label>
          <Input value={subj} onChange={e => setSubject(e.target.value)} />
        </div>
        <div>
          <Label>{t("Текст листа")}</Label>
          <textarea value={txt} onChange={e => setBody(e.target.value)} rows={9}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-red-300 focus:outline-none" />
        </div>
        <p className="text-xs text-slate-400">{t("Плейсхолдери: {pracownik} — імʼя працівника, {data} — дата, з якої вже не працює, {ostatni_dzien} — останній робочий день, {fabryka} — фабрика, {firma} — фірма-роботодавець.")}</p>
        <div className="flex flex-wrap gap-2">
          <Button loading={save.isPending} disabled={!subj.trim() || !txt.trim()} onClick={() => save.mutate()}>{t("Зберегти")}</Button>
          <Button variant="secondary" onClick={() => { setSubject(data.defaults.subject); setBody(data.defaults.body); }}>{t("Скинути до стандартного")}</Button>
        </div>
      </div>
    </Card>
  );
}

// ─── Gratyfikant nexo: імпорт вивантажень (умови / картотека з PESEL) ─────────
// «Перевірити» = dry-run: бекенд віддає КОЖНУ зміну окремо (ключ + стара→нова +
// спосіб матчу). Точні збіги відзначені одразу, нечіткі (fuzzy) — зняті й чекають
// ручного підтвердження. «Застосувати» шле лише схвалені ключі.
type GratChange = { key: string; kind: "pesel" | "name"; workerId: number; our: string; to: string; method: string };
type GratLink = { key: string; nexoName: string; workerId: number; workerName: string; method: string };
function GratyfikantSettings() {
  const t = useT();
  const qc = useQueryClient();
  const { data: status } = useQuery<{
    firms: Record<string, { umowy: number; linked: number; importedAt: string | null }>;
    activeWorkers: number; withPesel: number;
  }>({ queryKey: ["gratyfikant-status"], queryFn: () => get("/gratyfikant/status") });
  const [firm, setFirm] = useState("ES");
  const [file, setFile] = useState<File | null>(null);
  const [report, setReport] = useState<any>(null);
  const [approved, setApproved] = useState<Set<string>>(new Set());
  const items: (GratChange | GratLink)[] = report?.kind === "kartoteka" ? (report.changes ?? []) : (report?.links ?? []);
  const run = useMutation({
    mutationFn: async (dry: boolean) => {
      const form = new FormData();
      form.append("file", file!);
      form.append("firm", firm);
      if (dry) form.append("dry", "1");
      else form.append("approved", JSON.stringify([...approved]));
      return upload(`/gratyfikant/import${dry ? "?dry=1" : ""}`, form);
    },
    onSuccess: (r: any, dry) => {
      setReport(r);
      if (dry) {
        // дефолт: точні збіги схвалені, нечіткі — ні (підтверджуєш руками)
        const list: (GratChange | GratLink)[] = r.kind === "kartoteka" ? (r.changes ?? []) : (r.links ?? []);
        setApproved(new Set(list.filter(i => i.method !== "fuzzy").map(i => i.key)));
      } else {
        toast.success(t("Імпортовано"));
        qc.invalidateQueries({ queryKey: ["gratyfikant-status"] });
      }
    },
    onError: (e: any) => toast.error(e.message),
  });
  const toggle = (key: string) => setApproved(prev => {
    const n = new Set(prev);
    n.has(key) ? n.delete(key) : n.add(key);
    return n;
  });
  const descr = (i: GratChange | GratLink) =>
    "our" in i
      ? `${i.our} → ${i.kind === "pesel" ? "PESEL " : ""}${i.to}`
      : `${i.nexoName} → ${t("профіль")} ${i.workerName}`;
  return (
    <div className="max-w-3xl space-y-4">
      <Card className="p-4">
        <h3 className="mb-1 text-sm font-semibold text-slate-700">{t("Імпорт з Gratyfikant nexo")}</h3>
        <p className="mb-3 text-xs text-slate-500">
          {t("Завантаж вивантаження з nexo: список умов (Pracownik / Nr umowy / Od–Do dnia) або картотеку працівників з PESEL. Тип файлу визначається автоматично; матчинг з профілями — по іменах з усіма запобіжниками. Ручні значення не перетираються.")}
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label>{t("Фірма (podmiot)")}</Label>
            <Select value={firm} onChange={e => setFirm(e.target.value)}>
              {["ES", "ESO", "Klinex"].map(f => <option key={f} value={f}>{f}</option>)}
            </Select>
          </div>
          <div>
            <Label>{t("Файл (xlsx)")}</Label>
            <input type="file" accept=".xlsx" onChange={e => { setFile(e.target.files?.[0] ?? null); setReport(null); setApproved(new Set()); }}
              className="block text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-slate-200" />
          </div>
          <Button variant="secondary" disabled={!file} loading={run.isPending} onClick={() => run.mutate(true)}>{t("Перевірити")}</Button>
          <Button disabled={!file || !report || report.applied || (items.length > 0 && approved.size === 0)}
            loading={run.isPending} onClick={() => run.mutate(false)}>
            {t("Застосувати")}{items.length ? ` (${approved.size})` : ""}
          </Button>
        </div>
        {report && (
          <div className="mt-4 space-y-2">
            <div className="text-sm font-medium text-slate-700">
              {report.kind === "umowy" ? t("Список умов") : t("Картотека з PESEL")} · {report.firm} · {report.inFile} {t("рядків")}
              {report.applied ? ` · ✅ ${t("застосовано")}: ${report.appliedCount ?? report.linkedToWorkers}` : ` · ${t("превʼю (нічого не записано)")}`}
            </div>
            {report.conflicts?.length > 0 && (
              <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{t("Конфлікти PESEL")}: {report.conflicts.join("; ")}</div>
            )}
            {report.kind === "umowy" && (
              <div className="text-xs text-slate-500">{t("Знімок умов буде замінено")}: {report.inFile} {t("умов")} · {t("нижче — привʼязки до профілів (не схвалена = умова без привʼязки)")} · {t("без збігу")}: {report.unlinked}</div>
            )}
            {report.kind === "kartoteka" && (
              <div className="text-xs text-slate-500">{t("Змін до запису")}: {items.length} · {t("не знайдені в наших профілях")}: {report.unmatchedInFile}</div>
            )}
            {!report.applied && items.length > 0 && (
              <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-200">
                <table className="w-full text-sm">
                  <tbody>
                    {items.map(i => (
                      <tr key={i.key} className={`border-b border-slate-100 last:border-0 ${approved.has(i.key) ? "" : "opacity-60"} ${i.method === "fuzzy" ? "bg-amber-50/60" : ""}`}>
                        <td className="w-8 px-2 py-1.5"><input type="checkbox" checked={approved.has(i.key)} onChange={() => toggle(i.key)} /></td>
                        <td className="px-2 py-1.5">{descr(i)}</td>
                        <td className="px-2 py-1.5 text-right">
                          {i.method === "fuzzy"
                            ? <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">{t("нечіткий збіг — підтверди")}</span>
                            : <span className="text-[10px] text-slate-400">{i.method === "exact" ? t("точний") : t("перестановка/скорочення")}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!report.applied && items.length === 0 && (
              <div className="text-sm text-slate-500">{t("Змін немає — все вже актуальне.")}</div>
            )}
          </div>
        )}
      </Card>
      <Card className="p-4">
        <h3 className="mb-2 text-sm font-semibold text-slate-700">{t("Стан даних")}</h3>
        {status ? (
          <div className="space-y-1 text-sm text-slate-600">
            <div>{t("Активних працівників")}: {status.activeWorkers} · {t("з PESEL")}: <b>{status.withPesel}</b></div>
            {Object.entries(status.firms).map(([f, s]) => (
              <div key={f}>
                {f}: {s.umowy ? `${s.umowy} ${t("умов")}, ${t("привʼязано")} ${s.linked}` : t("умови ще не завантажені")}
                {s.importedAt ? ` · ${new Date(s.importedAt).toLocaleDateString()}` : ""}
              </div>
            ))}
          </div>
        ) : <Spinner />}
      </Card>
    </div>
  );
}
