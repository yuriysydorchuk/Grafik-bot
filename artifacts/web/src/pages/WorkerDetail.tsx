import { Fragment, useEffect, useRef, useState } from "react";
import { WorkerPayCard } from "../components/WorkerPayCard";
import { CashPayoutsCard } from "../components/CashPayoutsCard";
import { AptLimitBlock, AptHint } from "../components/AptLimit";
import { WorkerDataTab } from "../components/WorkerData";
import { ZoomImage } from "../components/ZoomImage";
import { InstallmentPicker, defaultPlan } from "../components/InstallmentPicker";
import { fmtMonthShort } from "../lib/installments";
import { useRoute, Link } from "wouter";
import { useBack } from "../lib/nav";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowLeft, ArrowRightLeft, Factory as FactoryIcon, Send, Clock, CalendarCheck, UserX, Activity, Gift, X,
  FileText, Plus, Pencil, Trash2, ExternalLink, AlertTriangle, Briefcase, Users, Upload, Car, Cake, IdCard, Wallet, BadgePlus, History, Home, KeyRound, Shirt, ShieldCheck, FileSignature, ChevronDown, ChevronUp, ChevronRight, Ban, Eye, Scale, RefreshCw, XCircle,
  Download, Printer, Mail, ScanLine, UserCheck, Phone, Link2, GitMerge, RotateCcw, RotateCw, Copy, Languages } from "lucide-react";
import { fmtIban } from "../lib/iban";
import { SendFileModal, printFile } from "../components/SendFileModal";
import { PdfPreview } from "../components/PdfPreview";
import { ResidenceCardScanModal } from "../components/ResidenceCardScanModal";
import { ProfileChangeModal, CHANGE_FIELD_LABEL, PAYOUT_PREF_LABEL, fmtVal, type RequestChange } from "../components/ProfileChangeModal";
import { DocumentAuditModal } from "../components/DocumentAuditModal";
import { UaSubmitFlow, type UaQueueItem } from "../components/UaSubmitFlow";
import { HoursCell, EntryFactorySelect } from "../components/DetailModals";
import { can, isReadOnly } from "../lib/roles";
import { LEGAL_STATUSES, LEGAL_LABEL, LEGAL_BADGE, type LegalStatus } from "../lib/legalStatus";
import {
  get, post, put, patch, del, upload,
  type DocumentType, type WorkerDocument, type Worker, type Factory, type Company, type Gender,
  type WorkerLegality, type LegalityReason, type CaseStatus, type LegalizationGlobals, type WorkerFactory,
} from "../lib/api";
import {
  LEGALITY_LABEL, LEGALITY_BADGE, LEGALITY_DOT, AXIS_LABEL, axisStatusLabel, CASE_STATUS_LABEL, CASE_STATUS_HINT, DOC_CATEGORY_LABEL,
  MISMATCH_LABEL, REQUIRED_MISSING_LABEL, NAT_GROUP_LABEL, reasonText, daysUntil,
} from "../lib/legality";
import { KzisInput } from "../components/KzisInput";
import { SchoolInput, useSchools } from "../components/SchoolInput";
import { useBankAutofill } from "../lib/bankAutofill";
import { RestoreKindChoice, fireUndoText, type RestoreKind, type FireUndo } from "../components/RestoreKind";
import { fieldsFor, typeMatchesNationality, isEuNationality, type DocField, type DocFieldKey } from "../lib/documentFields";
import { stayArticleOf } from "../lib/stayArticles";
import { Button, Card, Spinner, Badge, Empty, Modal, Input, Select, Label, SearchableSelect, Textarea } from "../components/ui";
import { AbsenceFiles } from "../components/AbsenceFiles";
import { WorkerTasksBlock, WorkerUpcomingEvents } from "../components/TasksWidgets";
import { WorkerModal } from "../components/WorkerModal";
import { MergeWorkerModal } from "../components/MergeWorkerModal";
import { PassportAnketaSyncModal, type PassportDiff } from "../components/PassportAnketaSyncModal";
import { EndWorkModal } from "../components/EndWorkModal";
import { TerminationEmailModal } from "../components/TerminationEmailModal";
import { copyText, dateForCopy, linkNotSentToast } from "../lib/clipboard";
import { CopyBtn, CopyInput } from "../components/CopyField";
import { AddressInput, addrBody, addrFromRow, panelAddrLookup, useAddressText, useTaxOfficeHint } from "../components/AddressInput";
import { useConfirm } from "../components/confirm";
import { useMe } from "../lib/hooks";
import { useLeadDays, expiryTone, expiryTextCls, leadDaysCache } from "../lib/leadDays";
import { useT } from "../lib/i18n";
import { badgeClass, dotClass, genderIcon, genderClass } from "../lib/colors";
import { NatFlag, CountrySelect, NatText, natLabel } from "../lib/nationality";
import { useClothingTypes } from "../lib/clothingTypes";
import { docTypeIcon } from "../lib/docTypeIcons";
import { TAX_OFFICES } from "../lib/taxOffices";
import { NFZ_BRANCHES } from "../lib/nfzBranches";
import { peselCheck, fmtPeselDate } from "../lib/pesel";

type BadaniaEntry = { id: number; amount: number; enteredAt: string; deducted: boolean; deductedAt: string | null; note: string | null; dueMonth?: string | null; partNo?: number | null; partsTotal?: number | null };

interface WorkerProfile {
  id: number; fullName: string; workerCode: string | null; telegramId: string | null; telegramUsername?: string | null;
  signupLink?: { linkId: number; adminId: number; adminName: string; factoryId: number; factoryName: string } | null; // «хто привів» — персональний лінк рекрутера
  factoryId: number | null; factoryName: string | null; companyId: number | null; companyName: string | null;
  positionId: number | null; positionName: string | null; positionColor: string | null;
  gender: string | null; fixedShift: string | null; selfTransport: boolean;
  fixedShiftAlt?: string | null; fixedShiftAnchor?: string | null; fixedShiftThisWeek?: string | null; // чергування змін
  selfTransportSince?: string | null;
  // «доїжджає сам» — по фабриці й поденно: інтервали [since, until) пари
  selfTransportRows?: { id: number; factoryId: number; factoryName: string | null; since: string; until: string | null }[];
  gratyfikantName?: string | null; pesel?: string | null; middleName?: string | null; firstName?: string | null; lastName?: string | null;
  badania?: BadaniaEntry[];
  nationality?: string | null; nationalityCountry?: string | null;
  status: string; isActive: boolean; createdAt: string; firedAt: string | null; language: string | null;
  hourlyRate?: number; hourlyRateNetto?: number | null; positionRate?: number | null; effectiveRate?: number; isStudent?: boolean; under26?: boolean;
  birthDate?: string | null; legalStatus?: string | null; notifyHours?: number | null;
  notifyHoursByFactory?: NotifyFactoryRow[]; // години в повідомленні по фабриці (15.10.2026)
  positionsByFactory?: FactoryPositionRow[]; // посада по фабриці (#12, 03.11.2026)
  doNotHire?: boolean; doNotHireReason?: string | null; doNotHireAt?: string | null; // чорний список
  employmentStartDate?: string | null;
  firstWorkDate?: string | null;   // перший робочий день (авто з першої явки / графікова)
  firstWorkDates?: { factoryId: number; factoryName: string | null; date: string }[]; // по фабриках (той самий хелпер, що календар)
  phone?: string | null; phoneSource?: "questionnaire" | "candidate" | null; // з анкети (канон) або з картки кандидата
  terminationDate?: string | null; // запланована дата звільнення (виповідзення)
  terminationFactoryId?: number | null; // з якої фабрики йде (null = з усіх)
  factoryCodes?: { factoryId: number; factoryName: string | null; code: string }[]; // ключі фабрик (Nr Osobowy); ведуться в Обліку годин → «🔑 Ключі»
  agramFactory?: boolean; agramStazBonus?: boolean; agramCashBonus?: boolean;
  cashBonusFactory?: boolean; // не-Agram бонусна фабрика (LST): лише нал-бонус
  note?: string | null; payoutPrefKind?: string | null; payoutPrefValue?: number | null;
  stats: { month: string; monthShifts: number; monthHours: number; monthAbsent: number; totalShifts: number; totalHours: number; totalAbsent: number; reliability: number | null; referralCount: number };
  factoryHistory: { factoryId: number | null; factoryName: string | null; shifts: number; hours: number; absent: number; firstDate: string; lastDate: string }[];
  recent: { id: number; date: string | null; factoryId: number | null; factoryName: string | null; shift: string; status: string; hoursOverride: number | null; computedHours: number; hours: number }[];
}

// Компактний стат-тайл: сітка з gap-px на слейт-фоні дає волосяні розділювачі
// при будь-якому переносі рядів (divide-x/y ламаються на брейкпойнтах)
// Вкладки профілю (#86, 21.12.2026). Посилання задач (?open=…) ведуть на вкладку, де живе їхня модалка.
const PROFILE_TABS = ["overview", "dane", "docs", "contracts", "history"] as const;
type ProfileTab = typeof PROFILE_TABS[number];
const PROFILE_TAB_LABEL: Record<ProfileTab, string> = { overview: "Огляд", dane: "Dane", docs: "Легалізація й документи", contracts: "Умови", history: "Історія" };
function initialProfileTab(): ProfileTab {
  const q = new URLSearchParams(window.location.search);
  const tabQ = q.get("tab");
  if (tabQ && (PROFILE_TABS as readonly string[]).includes(tabQ)) return tabQ as ProfileTab;
  if (tabQ === "profile") return "overview"; // старе посилання першої версії вкладок
  const o = q.get("open") ?? "";
  if (/^(contracts|generate:|annex:)/.test(o)) return "contracts";
  if (/^(docs|family|scan-card|add-doc)/.test(o)) return "docs";
  if (o === "anketa") return "dane";
  return "overview";
}

function Stat({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: string; tone?: "rose" | "emerald" }) {
  return (
    <div className="min-w-0 bg-white px-3.5 py-2.5">
      <div className="truncate text-[11px] text-slate-400" title={label}>{label}</div>
      <div className={`mt-0.5 text-lg font-bold leading-6 tabular-nums ${tone === "rose" ? "text-rose-600" : tone === "emerald" ? "text-emerald-600" : "text-slate-800"}`}>
        {value}{sub && <span className="ml-1 text-xs font-normal text-slate-400">{sub}</span>}
      </div>
    </div>
  );
}

// Секція профілю: тонкий заголовок; без даних — один рядок тексту замість
// повнорозмірної заглушки (сторінка з порожніми блоками лишається компактною).
// Розгорнуто за замовчуванням (стара поведінка — 02.09.2026 власник відкотив
// суцільний акордеон, «виглядає по дибільному»; акордеон лишається доступним
// per-секційно через defaultOpen/шеврон, якщо колись знадобиться вибірково).
function Section({ icon: Icon, title, extra, action, empty, children, defaultOpen = true, summary }: {
  icon?: any; title: string; extra?: React.ReactNode; action?: React.ReactNode; empty?: string; children: React.ReactNode | null;
  defaultOpen?: boolean; summary?: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Card className="overflow-hidden">
      <div className={`flex flex-wrap items-center gap-2 px-5 py-2.5 ${open ? "border-b border-slate-100" : ""}`}>
        <button type="button" onClick={() => setOpen(o => !o)} className="flex min-w-0 items-center gap-1.5 text-left">
          {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
          {Icon && <Icon className="h-4 w-4 shrink-0 text-slate-400" />}
          <h3 className="text-sm font-semibold text-slate-700">{title}</h3>
        </button>
        {extra}
        {!open && summary && <span className="truncate text-xs text-slate-400">{summary}</span>}
        {action && <div className="ml-auto flex shrink-0 items-center gap-2">{action}</div>}
      </div>
      {open && (children ?? <div className="px-5 py-2 text-sm text-slate-400">{empty}</div>)}
    </Card>
  );
}

// Група полів інфо-картки з підзаголовком
function InfoGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 px-5 py-3">
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{title}</div>
      <div className="divide-y divide-slate-50">{children}</div>
    </div>
  );
}

export default function WorkerDetail() {
  const t = useT();
  const qc = useQueryClient();
  const me = useMe();
  const isOwner = me?.role === "owner";
  const [, params] = useRoute("/workers/:id");
  // «назад»: попередня сторінка панелі; без історії — ?from=/schedule… (лише внутрішній шлях) або список працівників
  const fromParam = new URLSearchParams(window.location.search).get("from") ?? "";
  const goBack = useBack(fromParam.startsWith("/") ? fromParam : "/workers");
  const id = params?.id;
  // Шапка синхронна з документами: після скану/завантаження (у т.ч. з бота, поки сторінка відкрита)
  // підтягуємо профіль при поверненні у вкладку й раз на 30 с (рішення 20.09.2026)
  const { data: w, isLoading, isError } = useQuery<WorkerProfile>({ queryKey: ["worker", id], queryFn: () => get(`/workers/${id}`), enabled: !!id, refetchOnWindowFocus: true, refetchInterval: 30_000 });
  const { data: factories = [] } = useQuery<Factory[]>({ queryKey: ["factories"], queryFn: () => get("/factories") });
  const { data: companies = [] } = useQuery<Company[]>({ queryKey: ["companies"], queryFn: () => get("/companies") });
  const { data: positions = [] } = useQuery<{ id: number; name: string }[]>({ queryKey: ["positions"], queryFn: () => get("/positions") });
  const [editing, setEditing] = useState(false);
  // інлайн-редагування прямо з профілю (без модалки «Редагувати»)
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const wpatch = useMutation({
    mutationFn: (p: Record<string, unknown>) => patch<{ autoCompany?: { id: number; name: string } | null }>(`/workers/${id}`, p),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["worker", id] }); qc.invalidateQueries({ queryKey: ["workers"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] });
      // нова фабрика належить іншій фірмі — сервер перевів і фірму (зголошення #28)
      if (r?.autoCompany) toast.info(t("Фірму змінено на {name} — це фірма нової фабрики", { name: r.autoCompany.name }));
    },
    onError: (e: any) => toast.error(e.message),
  });
  const assignFactory = useMutation({
    mutationFn: (factoryId: number) => post(`/workers/${id}/assign-factory`, { factoryId }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker", id] }); qc.invalidateQueries({ queryKey: ["workers"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); toast.success(t("Фабрику призначено")); },
    onError: (e: any) => toast.error(e.message),
  });
  // повернення звільненого прямо з профілю (той самий POST, що й у списку)
  const confirmDlg = useConfirm();
  const [firing, setFiring] = useState(false);
  const [transferring, setTransferring] = useState(false); // «Перевести на іншу фабрику» (#58/#63)
  // «Запросити в бот» (19.10.2026): той самий одноразовий лінк ?start=emp…, що іконка 🔗 у списку
  // працівників; показуємо у вікні, а не тостом
  const [botInviteLink, setBotInviteLink] = useState<string | null>(null);
  // «Останні зміни» правляться на місці: години / фабрика / статус (той самий PATCH, що й модалка /hours)
  const editEntry = useMutation({
    mutationFn: (v: { id: number; hoursOverride?: number | null; status?: string; factoryId?: number }) => patch(`/worker-days/entry/${v.id}`, v),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker", id] }); qc.invalidateQueries({ queryKey: ["worker-days"] }); qc.invalidateQueries({ queryKey: ["hours"] }); toast.success(t("Збережено")); },
    onError: (e: any) => toast.error(e.message),
  });
  // чорний список (21.09.2026): лише cap deleteWorkers (власник); причина — в модалці нижче
  const canDeleteWorkers = can(me, "deleteWorkers");
  const canBlacklist = canDeleteWorkers || can(me, "blacklist"); // внести і зняти (cap blacklist або deleteWorkers)
  const [blacklisting, setBlacklisting] = useState(false);
  const [merging, setMerging] = useState(false); // «Обʼєднати з дублем»
  const [blReason, setBlReason] = useState("");
  const blacklistOn = useMutation({
    mutationFn: () => post(`/workers/${id}/do-not-hire`, { reason: blReason.trim() || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker", id] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); setBlacklisting(false); setBlReason(""); toast.success(t("Додано в чорний список")); },
    onError: (e: any) => toast.error(e.message),
  });
  const blacklistOff = useMutation({
    mutationFn: () => del(`/workers/${id}/do-not-hire`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker", id] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); toast.success(t("Прибрано з чорного списку")); },
    onError: (e: any) => toast.error(e.message),
  });
  // з правом редагування — голий лінк привʼязки; без нього — лінк «скан + анкета», який у кінці сам веде в бот (#23)
  const botInvite = useMutation({
    mutationFn: () => canEdit ? get<{ link: string }>(`/workers/${id}/invite`) : post<{ link: string }>(`/workers/${id}/docs-invite`),
    onSuccess: (d) => { navigator.clipboard?.writeText(d.link).catch(() => {}); setBotInviteLink(d.link); },
    onError: (e: any) => toast.error(e.message),
  });
  const [restoring, setRestoring] = useState(false);
  const restore = useMutation({
    mutationFn: (p: { factoryId: number | null; force: boolean; mistaken: boolean }) => post<{ undo?: FireUndo | null; undoFailed?: boolean }>(`/workers/${id}/restore`, p),
    onSuccess: (r) => {
      { const u = fireUndoText(t, r?.undo, r?.undoFailed); if (u.ok) toast.success(u.ok); if (u.warn) toast.warning(u.warn, { duration: 12000 }); qc.invalidateQueries({ queryKey: ["worker-contracts"] }); qc.invalidateQueries({ queryKey: ["tasks"] }); } qc.invalidateQueries({ queryKey: ["worker", id] }); qc.invalidateQueries({ queryKey: ["workers"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); qc.invalidateQueries({ queryKey: ["worker-factories", id] }); setRestoring(false); toast.success(t("Відновлено")); },
    onError: (e: any) => toast.error(e.message),
  });
  // зміна з датою набуття: свод-релевантні поля відкривають модалку «від коли +
  // що зачепить» замість прямого PATCH (лише для користувачів з cap svodni)
  const canSvodni = can(me, "svodni");
  // viewWorkers-only (напр. бухгалтерія): бачить картку, інлайн-поля — нередаговані
  const canEdit = can(me, "editData");
  const canLifecycle = canEdit || can(me, "workerLifecycle"); // звільнити / виповідзення / відновити (офіс-менеджер)
  // основні дані профілю (імʼя, PESEL, стать, посада, фабрика, фірма) — і без editData (cap workerProfile)
  const canProfile = canEdit || can(me, "workerProfile");
  // телефон живе лише в анкеті → правка тим самим PUT, що й модалка анкети (cap workerDocs)
  const canEditPhone = can(me, "workerDocs");
  // вкладки профілю (#86 + звільнення 21.12.2026): Огляд | Dane | Легалізація й документи | Умови | Історія.
  // ?tab=<ключ> — пряме посилання; посилання задач (?open=…) відкривають вкладку, де живе їхня модалка
  const canData = can(me, "workerDocs");
  const tabs = PROFILE_TABS.filter(k => canData || (k !== "dane" && k !== "contracts"));
  const [tabRaw, setTabState] = useState<ProfileTab>(() => initialProfileTab());
  const tab: ProfileTab = tabs.includes(tabRaw) ? tabRaw : "overview";
  const setTab = (v: ProfileTab) => {
    setTabState(v);
    const u = new URL(window.location.href);
    if (v !== "overview") u.searchParams.set("tab", v); else u.searchParams.delete("tab");
    u.searchParams.delete("open"); // модалку з посилання вже відкрито — при поверненні на вкладку не відкривати знову
    window.history.replaceState(window.history.state, "", u);
  };
  const dane = tab === "dane";
  const overview = tab === "overview";
  // посилання задачі ?open=anketa — одразу модалка анкети (лише з правом на анкету)
  const [anketaOpen, setAnketaOpen] = useState(() => canData && new URLSearchParams(window.location.search).get("open") === "anketa");
  const phoneSave = useMutation({
    mutationFn: (phone: string) => put(`/workers/${id}/questionnaire`, { phone }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker", id] }); qc.invalidateQueries({ queryKey: ["worker-questionnaire", Number(id)] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); toast.success(t("Збережено")); },
    onError: (e: any) => toast.error(e.message),
  });
  const [pendingChange, setPendingChange] = useState<{ changes: Record<string, unknown>; title: string; from?: string } | null>(null);
  const requestChange = canSvodni ? (changes: Record<string, unknown>, title: string, from?: string) => setPendingChange({ changes, title, from }) : undefined;

  if (isLoading) return <Spinner />;
  if (isError || !w) return <Empty>{t("Працівника не знайдено")}</Empty>;

  // Shape the profile into the Worker form the shared modal expects.
  const workerForEdit: Worker = {
    id: w.id, fullName: w.fullName, workerCode: w.workerCode, telegramId: w.telegramId,
    factoryId: w.factoryId, factoryName: w.factoryName, companyId: w.companyId, companyName: w.companyName,
    positionId: w.positionId, positionName: w.positionName, positionColor: w.positionColor,
    gender: (w.gender as Gender | null) ?? null, fixedShift: w.fixedShift, fixedShiftAlt: w.fixedShiftAlt ?? null, fixedShiftAnchor: w.fixedShiftAnchor ?? null, selfTransport: w.selfTransport,
    selfTransportSince: w.selfTransportSince ?? null, nationality: w.nationality ?? null, nationalityCountry: w.nationalityCountry ?? null,
    gratyfikantName: w.gratyfikantName ?? null, pesel: w.pesel ?? null, middleName: w.middleName ?? null,
    status: w.status, isActive: w.isActive, language: w.language,
    hourlyRate: w.hourlyRate, isStudent: w.isStudent, under26: w.under26,
  };

  const st = w.stats;
  // опції посад для інлайн-селекта: фабрика з посадами → її список, інакше каталог
  const selFactory = factories.find(f => f.id === w.factoryId);
  // у посад фабрики ключ — positionId (FactoryPositionConf), у каталогу — id; читати лише
  // p.id давало value="undefined" → NaN → null у PATCH (посада стиралась при виборі, 09.2026)
  const posOptions = (selFactory?.usesPositions && (selFactory.positions?.length ?? 0) > 0
    ? selFactory!.positions!.map(p => ({ value: String(p.positionId), label: p.name ?? String(p.positionId) }))
    : positions.map(p => ({ value: String(p.id), label: p.name })));
  const statusBadge = (s: string) =>
    s === "present" ? <Badge color="green">{t("вийшов")}</Badge>
    : s === "absent" ? <Badge color="rose">{t("не вийшов")}</Badge>
    : <Badge color="slate">{t("заплановано")}</Badge>;

  return (
    <>
      {/* ?from=/schedule?week=… — повернення у графік, звідки клікнули по імені
          (тільки внутрішні шляхи, без відкритого редиректу) */}
      {(() => {
        const from = new URLSearchParams(window.location.search).get("from") ?? "";
        const isSchedule = from.startsWith("/schedule");
        const isHours = from.startsWith("/hours"); // з обліку годин (модалка днів працівника відкриється знову: ?w=&wn=)
        // «назад» — у те саме місце, звідки прийшли (history.back + відновлений скрол, lib/nav.ts); без історії — fallback
        return (
          <button type="button" onClick={goBack} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700">
            <ArrowLeft className="h-4 w-4" /> {isSchedule ? t("До графіку") : isHours ? t("До обліку годин") : t("Назад")}
          </button>
        );
      })()}

      {/* Єдина шапка-картка: ідентичність + лічильники текстом + групи полів.
          Всі поля редагуються інлайн; свод-релевантні (посада/ставка/студент,
          як у WorkerModal) для користувачів з cap svodni ідуть через модалку «Діє з» */}
      <Card className="mb-5 overflow-hidden p-0">
        <div className="flex flex-wrap items-start gap-3 px-5 py-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-red-100 text-lg font-bold text-red-700">
            {w.fullName?.[0]?.toUpperCase() ?? "?"}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold tracking-tight text-slate-800">
              {renaming ? (
                <span className="flex items-center gap-1.5">
                  <input autoFocus value={nameDraft} onChange={e => setNameDraft(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === "Enter") { const v = nameDraft.trim(); if (v && v !== w.fullName) wpatch.mutate({ fullName: v }); setRenaming(false); }
                      if (e.key === "Escape") setRenaming(false);
                    }}
                    className="rounded-lg border border-slate-300 px-2 py-0.5 text-lg font-semibold text-slate-800 focus:border-red-400 focus:outline-none" />
                  <button className="text-xs font-medium text-emerald-600" onClick={() => { const v = nameDraft.trim(); if (v && v !== w.fullName) wpatch.mutate({ fullName: v }); setRenaming(false); }}>{t("Зберегти")}</button>
                  <button className="text-xs text-slate-400" onClick={() => setRenaming(false)}>{t("Скасувати")}</button>
                </span>
              ) : (
                <span className="group inline-flex items-center gap-1.5">
                  <button className="text-left hover:text-sky-700" title={t("Клік — копіювати")} onClick={e => { if (e.detail <= 1) void copyText(w.fullName, t); }}
                    onDoubleClick={() => { if (canProfile) { setNameDraft(w.fullName); setRenaming(true); } }}>{w.fullName}</button>
                  {canProfile && (
                    <button onClick={() => { setNameDraft(w.fullName); setRenaming(true); }} title={t("Перейменувати")} aria-label={t("Перейменувати")}
                      className="rounded p-0.5 text-slate-300 opacity-0 transition hover:text-red-600 focus:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                </span>
              )}
              <NatFlag value={w.nationality} country={w.nationalityCountry} className="cursor-default text-lg" />
              <span className={`text-lg font-semibold ${genderClass(w.gender)} ${peselCheck(w.pesel, null, w.gender).genderMismatch ? "rounded bg-red-100 ring-1 ring-red-400" : ""}`} title={t("Стать")}>
                <select value={w.gender ?? ""} onChange={e => wpatch.mutate({ gender: e.target.value || null })} disabled={!canProfile}
                  className="w-6 cursor-pointer appearance-none border-0 bg-transparent text-center font-semibold focus:outline-none disabled:cursor-default disabled:opacity-100">
                  <option value="">—</option>
                  <option value="male">{genderIcon("male")}</option>
                  <option value="female">{genderIcon("female")}</option>
                </select>
              </span>
              {peselCheck(w.pesel, null, w.gender).genderMismatch && <PeselMismatch what={peselCheck(w.pesel, null, w.gender).sex === "M" ? t("Чоловіча") : t("Жіноча")} />}
              {!w.isActive && <Badge color="rose">{t("звільнений")}</Badge>}
              {w.doNotHire && <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-xs font-semibold text-white" title={w.doNotHireReason ?? ""}><Ban className="h-3 w-3" /> {t("Чорний список")}{w.doNotHireReason ? `: ${w.doNotHireReason}` : ""}</span>}
              {w.isActive && w.terminationDate && <Badge color="amber">{w.terminationFactoryId != null ? `${t("йде з")} ${factories.find(f => f.id === w.terminationFactoryId)?.name ?? `#${w.terminationFactoryId}`} ` : `${t("звільнення з")} `}{fmtDocDate(w.terminationDate)}</Badge>}
              {w.isActive && canLifecycle && (
                <button type="button" onClick={() => setFiring(true)} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700 hover:bg-rose-100" title={t("Закінчити роботу: усі умови й фабрики людини в одному вікні — документи по кожній умові, звільнення або лише фабрика")}>
                  <UserX className="h-3.5 w-3.5" /> {t("Закінчити роботу")}
                </button>
              )}
              {w.isActive && canLifecycle && w.factoryId != null && (
                <button type="button" onClick={() => setTransferring(true)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100" title={t("Перевести на іншу фабрику: стара закінчується, нова стає основною, далі — нова умова")}>
                  <ArrowRightLeft className="h-3.5 w-3.5" /> {t("Перевести")}
                </button>
              )}
              {!w.isActive && canLifecycle && (!w.doNotHire || canDeleteWorkers) && (
                <button type="button" onClick={() => setRestoring(true)} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100" disabled={restore.isPending}>
                  <UserCheck className="h-3.5 w-3.5" /> {t("Відновити")}
                </button>
              )}
              {canBlacklist && (w.doNotHire
                ? <button type="button" onClick={() => blacklistOff.mutate()} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100" disabled={blacklistOff.isPending}>{t("Прибрати з чорного списку")}</button>
                : <button type="button" onClick={() => setBlacklisting(true)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100"><Ban className="h-3.5 w-3.5" /> {t("У чорний список")}</button>)}
              {(canEdit || can(me, "mergeWorkers")) && (
                <button type="button" onClick={() => setMerging(true)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100" title={t("Обʼєднати з дублем")}>
                  <GitMerge className="h-3.5 w-3.5" /> {t("Дубль?")}
                </button>
              )}
            </h1>
            {/* Фірма/фабрика/посада — редаговані прямо тут (badge-select), щоб
                не дублювати те саме ще й рядками в групі «Робота» нижче. */}
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-slate-500">
              {w.workerCode && <span className="font-mono">{w.workerCode}</span>}
              {w.positionName && <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${badgeClass(w.positionColor ?? "slate")}`}><span className={`h-1.5 w-1.5 rounded-full ${dotClass(w.positionColor ?? "slate")}`} />{w.positionName}</span>}
              <InlineBadgeSelect value={w.companyId != null ? String(w.companyId) : ""} color="blue" none={t("— без фірми —")}
                onChange={v => wpatch.mutate({ companyId: v ? Number(v) : null })} disabled={!canProfile} fallback={w.companyName}
                options={companies.map(c => ({ value: String(c.id), label: c.name }))} />
              <InlineBadgeSelect value={w.factoryId != null ? String(w.factoryId) : ""} color="red" none={t("— без фабрики —")}
                onChange={v => wpatch.mutate({ factoryId: v ? Number(v) : null })} disabled={!canProfile} fallback={w.factoryName} allowNone={canEdit}
                options={factories.map(f => ({ value: String(f.id), label: f.name }))} />
              {/* профіль без фабрики: призначити може й роль без права редагування (workerLifecycle), скоуп-адмін — зі своїх фабрик (#20) */}
              {w.isActive && w.factoryId == null && canLifecycle && !canProfile && (
                <select value="" onChange={e => { const v = Number(e.target.value); if (v) assignFactory.mutate(v); }} disabled={assignFactory.isPending}
                  className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800" title={t("У профілю немає фабрики — призначте, щоб людину можна було оформити")}>
                  <option value="">{t("Призначити фабрику…")}</option>
                  {[...factories].sort((a, b) => a.name.localeCompare(b.name, "pl")).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              )}
              <WorkerFactoriesChips workerId={w.id} factories={factories} companies={companies} primaryFactoryId={w.factoryId} />
              {w.signupLink && <span className="text-xs text-slate-500" title={t("Зареєструвався за персональним лінком реєстрації")}>{t("Привів(ла)")}: <b>{w.signupLink.adminName}</b> · {w.signupLink.factoryName}</span>}
            </div>
            {/* лічильники — текстовим рядком замість окремої стрічки тайлів */}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
              <span>{t("цей місяць")}: <b className="font-semibold text-slate-700">{st.monthShifts}</b> {t("зм")} · <b className="font-semibold text-slate-700">{st.monthHours}</b> {t("год")}</span>
              <span className="text-slate-300">|</span>
              <span>{t("всього")}: <b className="font-semibold text-slate-700">{st.totalShifts}</b> {t("зм")} · <b className="font-semibold text-slate-700">{st.totalHours}</b> {t("год")}</span>
              <span className="text-slate-300">|</span>
              <span>{t("надійність")} <b className={`font-semibold ${st.reliability != null && st.reliability >= 90 ? "text-emerald-600" : "text-slate-700"}`}>{st.reliability != null ? `${st.reliability}%` : "—"}</b></span>
              <span className="text-slate-300">|</span>
              <span>{t("невиходи")} <b className={`font-semibold ${st.totalAbsent > 0 ? "text-rose-600" : "text-slate-700"}`}>{st.totalAbsent}</b></span>
              <span className="text-slate-300">|</span>
              <span>{t("запросив друзів")}: <b className="font-semibold text-slate-700">{st.referralCount}</b></span>
            </div>
          </div>
          {canEdit && <Button variant="secondary" className="ml-auto shrink-0" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> {t("Редагувати")}</Button>}
        </div>

        <div className="flex gap-1 overflow-x-auto border-t border-slate-100 px-4" role="tablist">
          {tabs.map(k => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm ${tab === k ? "border-red-600 font-semibold text-red-700" : "border-transparent text-slate-500 hover:text-slate-700"}`}>{t(PROFILE_TAB_LABEL[k])}</button>
          ))}
        </div>
        {overview && <div className="grid grid-cols-1 divide-y divide-slate-100 border-t border-slate-100 md:grid-cols-3 md:divide-x md:divide-y-0">
          <InfoGroup title={t("Робота")}>
            {/* Фірма/фабрика/стать — у шапці профілю (badge-select), не дублюємо рядками (редизайн 09.2026) */}
            <InfoRow icon={Briefcase} label={(w.positionsByFactory?.length ?? 0) > 1 ? t("Посада (основна)") : t("Посада")}>
              <InlineSelect value={w.positionId != null ? String(w.positionId) : ""}
                onChange={v => { const p = v ? Number(v) : null; if (p != null && !Number.isFinite(p)) return; if (requestChange) requestChange({ positionId: p }, t("Посада")); else wpatch.mutate({ positionId: p }); }}
                options={posOptions} disabled={!canProfile} />
            </InfoRow>
            <FactoryPositionRows workerId={w.id} mainFactoryId={w.factoryId ?? null} profilePositionId={w.positionId ?? null} rows={w.positionsByFactory ?? []}
              factories={factories} positions={positions} canEdit={canProfile} onRequest={requestChange} />
            <InfoRow icon={CalendarCheck} label={t("Закріплена зміна")}>
              {/* чергування тиждень через тиждень (23.10.2026): друга зміна + «цього тижня — N»; якір ставить сервер
                  (увімкнули → цього тижня закріплена, наступного друга); ⇄ міняє їх місцями, не чіпаючи якір */}
              <span className="flex flex-wrap items-center gap-1">
                <InlineSelect value={w.fixedShift ?? ""} none={t("— немає —")} onChange={v => wpatch.mutate({ fixedShift: v || null })}
                  options={["1", "2", "3"].map(s => ({ value: s, label: t("{n} зміна", { n: s }) }))} disabled={!canEdit} />
                {w.fixedShift && (canEdit || w.fixedShiftAlt) && (
                  <>
                    <span className="text-xs text-slate-400">{t("через тиждень —")}</span>
                    <InlineSelect value={w.fixedShiftAlt ?? ""} none={t("— ні —")} onChange={v => wpatch.mutate({ fixedShiftAlt: v || null })}
                      options={["1", "2", "3"].filter(s => s !== w.fixedShift).map(s => ({ value: s, label: t("{n} зміна", { n: s }) }))} disabled={!canEdit} />
                  </>
                )}
                {w.fixedShift && w.fixedShiftAlt && w.fixedShiftThisWeek && (
                  <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-xs font-medium text-emerald-700">
                    {t("цього тижня — {n}, наступного — {m}", { n: w.fixedShiftThisWeek, m: w.fixedShiftThisWeek === w.fixedShift ? w.fixedShiftAlt : w.fixedShift })}
                    {canEdit && <button type="button" className="rounded px-0.5 hover:bg-emerald-100" title={t("Поміняти: цього тижня — {n}", { n: w.fixedShiftThisWeek === w.fixedShift ? w.fixedShiftAlt : w.fixedShift })}
                      onClick={() => wpatch.mutate({ fixedShift: w.fixedShiftAlt, fixedShiftAlt: w.fixedShift })}>⇄</button>}
                  </span>
                )}
              </span>
            </InfoRow>
            <InfoRow icon={Car} label={t("Транспорт")} title={t("Режим «доїжджає сам» — окремо на кожну фабрику; зміна фабрики його не переносить")}>
              <SelfTransportRows workerId={w.id} mainFactoryId={w.factoryId} rows={w.selfTransportRows ?? []}
                historyFactoryIds={(w.factoryHistory ?? []).map(f => f.factoryId).filter((x): x is number => x != null)}
                factories={factories} canEdit={canEdit} />
            </InfoRow>
            {(w.factoryCodes ?? []).length > 0 && (
              <Info icon={KeyRound} label={t("Ключі фабрики")}
                value={w.factoryCodes!.map(c => `${c.code}${c.factoryName ? ` (${c.factoryName})` : ""}`).join(", ")} />
            )}
            {/* Дата працевлаштування й поріг «нагадати про години» — про роботу
                й графік, не про гроші; перенесено з «Фінанси» для балансу колонок. */}
            <EmploymentDateRow workerId={w.id} date={w.employmentStartDate ?? null} readOnly={w.payoutPrefKind === undefined} onRequest={requestChange} />
            <FirstWorkDateRow workerId={w.id} date={w.firstWorkDate ?? null} byFactory={w.firstWorkDates ?? []} readOnly={!canEdit} />
            {w.isActive && w.terminationDate && <TerminationRow workerId={w.id} date={w.terminationDate} factoryId={w.terminationFactoryId ?? null} factories={factories} readOnly={!canLifecycle} />}
            {!w.isActive && w.status === "fired" && <FireDateRow workerId={w.id} firedAt={w.firedAt} readOnly={!canLifecycle} />}
            <NotifyHoursRows workerId={w.id} rows={w.notifyHoursByFactory ?? []} shared={w.notifyHours ?? null} onRequest={requestChange} />
          </InfoGroup>
          <InfoGroup title={t("Особисте")}>
            <BirthDateRow workerId={w.id} birthDate={w.birthDate ?? null} pesel={w.pesel ?? null} under26Fallback={w.under26 ?? null} onRequest={requestChange} canEdit={canEdit} />
            {/* Порожні PESEL/друге ім'я — не показуємо рядок (менше інфи в профілі);
                заповнити все одно можна через «Редагувати» (WorkerModal). Роль лише з workerProfile модалки
                не має — їй порожній PESEL показуємо, щоб було куди вписати. */}
            {(w.pesel || (canProfile && !canEdit)) && (
              <InfoRow icon={KeyRound} label="PESEL">
                <InlineText value={w.pesel ?? ""} placeholder={t("вказати")} width="w-32" onSave={v => wpatch.mutate({ pesel: v.trim() || null })} disabled={!canProfile} />
                {peselCheck(w.pesel, null, null).invalid && <span className="rounded bg-red-100 px-1 text-[10px] font-semibold text-red-700 ring-1 ring-red-300">{t("Невалідний PESEL (контрольна сума)")}</span>}
              </InfoRow>
            )}
            {(w.middleName || (canProfile && !canEdit)) && (
              <InfoRow icon={IdCard} label={t("Друге ім'я")}>
                <InlineText value={w.middleName ?? ""} placeholder={t("необов'язково")} width="w-32" onSave={v => wpatch.mutate({ middleName: v.trim() || null })} disabled={!canProfile} />
              </InfoRow>
            )}
            <LegalStatusRow workerId={w.id} legalStatus={(w.legalStatus as LegalStatus | null) ?? null} onRequest={requestChange} disabled={!canEdit} />
            <InfoRow icon={Users} label={t("Національність")}>
              {/* країна зі списку (#85); регіон для правил легальності сервер виводить із неї */}
              {!canEdit ? <NatText country={w.nationalityCountry} region={w.nationality} className="max-w-full truncate text-sm font-medium text-slate-700" /> : <CountrySelect value={w.nationalityCountry ?? ""} region={w.nationality ?? null}
                onChange={c => wpatch.mutate(c ? { nationalityCountry: c } : { nationality: null, nationalityCountry: null })}
                className="max-w-full rounded border border-transparent bg-transparent py-0.5 pr-5 text-sm font-medium text-slate-700 hover:border-slate-300 focus:border-red-400 focus:outline-none" />}
            </InfoRow>
            {/* Мова бота = мова документів умови (#69): ролі з «даними профілю» великої форми «Редагувати» не мають */}
            <InfoRow icon={Languages} label={t("Мова бота й документів")}>
              <InlineSelect value={w.language ?? ""} onChange={v => wpatch.mutate({ language: v || null })} none={t("— не обрано —")}
                options={WORKER_LANGUAGES} disabled={!canProfile} />
            </InfoRow>
            <InfoRow icon={Send} label="Telegram">
              <span className="flex flex-wrap items-center gap-2">
                <InlineText value={w.telegramId ?? ""} placeholder={t("не приєднаний")} width="w-32" onSave={v => wpatch.mutate({ telegramId: v.trim() || null })} disabled={!canEdit} />
                {/* @нік з бота (#48) — одразу відкриває чат з людиною; зʼявляється після її наступної дії в боті */}
                {w.telegramId && w.telegramUsername && (
                  <a href={`https://t.me/${w.telegramUsername}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700 hover:bg-sky-100" title={t("Відкрити чат у Telegram")}>
                    <Send className="h-3 w-3" /> @{w.telegramUsername}
                  </a>
                )}
                {w.isActive && !w.telegramId && canLifecycle && (
                  <button type="button" onClick={() => botInvite.mutate()} disabled={botInvite.isPending}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100">
                    <Link2 className="h-3.5 w-3.5" /> {t("Запросити в бот")}
                  </button>
                )}
              </span>
            </InfoRow>
            {/* Телефон (20.09.2026): читається з анкети працівника (у workers колонки немає); фолбек —
                картка кандидата. З 20.10.2026 редагується й тут — пишеться в анкету (одне джерело) */}
            <InfoRow icon={Phone} label={t("Телефон")}>
              <span className="flex flex-wrap items-center gap-2">
                {canEditPhone ? (
                  <>
                    <InlineText value={w.phone ?? ""} placeholder={t("немає в анкеті")} width="w-36" onSave={v => phoneSave.mutate(v.trim())} />
                    {w.phone && <span className="text-xs text-slate-400">{w.phoneSource === "candidate" ? t("з картки кандидата") : t("з анкети")}</span>}
                  </>
                ) : w.phone ? (
                  <>
                    <a href={`tel:${w.phone.replace(/[^\d+]/g, "")}`} className="font-medium text-slate-700 hover:text-red-600">{w.phone}</a>
                    <span className="text-xs text-slate-400">{w.phoneSource === "candidate" ? t("з картки кандидата") : t("з анкети")}</span>
                  </>
                ) : <span className="text-slate-400">{t("немає в анкеті")}</span>}
              </span>
            </InfoRow>
            <Info icon={CalendarCheck} label={t("Додано")} value={new Date(w.createdAt).toLocaleDateString("uk-UA")} />
          </InfoGroup>
          <InfoGroup title={t("Фінанси й облік")}>
            {isOwner ? (
              <>
                <InfoRow icon={Clock} label={t("Ставка")}>
                  <InlineText value={w.hourlyRate != null ? String(w.hourlyRate) : ""} placeholder={t("авто")} width="w-20"
                    onSave={v => {
                      const r = v.trim() === "" ? null : Number(v.replace(",", "."));
                      // підняття/зміна ставки — через «Діє з» (як WorkerModal); очищення до «авто» двигун не приймає → голий PATCH
                      if (requestChange && r != null && r !== (w.hourlyRate ?? null)) requestChange({ hourlyRate: r }, t("Ставка брутто"));
                      else wpatch.mutate({ hourlyRate: r });
                    }} />
                  <span className="text-xs font-normal text-slate-400">
                    {w.hourlyRate == null && `${t("авто")}${w.effectiveRate != null ? ` ${w.effectiveRate}` : ""} `}
                    zł/{t("год")}{w.positionRate != null ? ` · ${t("за посадою")}` : ""}{w.under26 ? " · <26" : ""}
                  </span>
                </InfoRow>
                <InfoRow icon={IdCard} label={t("Студент")}>
                  <input type="checkbox" checked={!!w.isStudent}
                    onChange={e => { if (requestChange) requestChange({ isStudent: e.target.checked }, t("Студент")); else wpatch.mutate({ isStudent: e.target.checked }); }} />
                </InfoRow>
              </>
            ) : (
              (w.hourlyRate != null || w.effectiveRate != null) && <Info icon={Clock} label={t("Ставка")} value={`${w.effectiveRate ?? w.hourlyRate} zł/${t("год")}${w.hourlyRate == null ? " · " + t("авто") : ""}${w.positionRate != null ? " · " + t("за посадою") : ""}${w.isStudent ? " · " + t("Студент") : ""}${w.under26 ? " · <26" : ""}`} />
            )}
            {w.payoutPrefKind !== undefined && (
              <PayoutPrefRow workerId={w.id} kind={w.payoutPrefKind ?? null} value={w.payoutPrefValue ?? null} onRequest={requestChange} />
            )}
            {(w.agramFactory || w.cashBonusFactory) && (
              <AgramBonusRow workerId={w.id} staz={!!w.agramStazBonus} cash={!!w.agramCashBonus} startDate={w.employmentStartDate ?? null} cashOnly={!w.agramFactory} onRequest={requestChange} />
            )}
            <BadaniaRow workerId={w.id} entries={w.badania ?? []} />
            {w.gratyfikantName && (
              <InfoRow icon={Briefcase} label={t("Імʼя в Gratyfikancie")}>
                <InlineText value={w.gratyfikantName} placeholder={t("вказати")} width="w-44" onSave={v => wpatch.mutate({ gratyfikantName: v.trim() || null })} disabled={!canEdit} />
              </InfoRow>
            )}
          </InfoGroup>
        </div>}
        {overview && w.note !== undefined && <NoteBlock workerId={w.id} note={w.note ?? null} />}
      </Card>

      {dane && <WorkerDataTab key={w.id} workerId={w.id} telegram={{ id: w.telegramId, username: w.telegramUsername }} profileCountry={w.nationalityCountry ?? null}
        canProfile={canProfile && !isReadOnly(me)} canEdit={canEdit && !isReadOnly(me)} canAnketa={!isReadOnly(me)}
        onBirthDate={requestChange ? v => requestChange({ birthDate: v }, t("Дата народження")) : undefined}
        onOpenAnketa={() => setAnketaOpen(true)} onOpenDocs={() => { setTab("docs"); window.scrollTo({ top: 0 }); }} />}
      {anketaOpen && <QuestionnaireModal workerId={w.id} onClose={() => setAnketaOpen(false)} />}
      {tab === "docs" && (
        <div className="mb-5 space-y-5">
          <WorkerDocuments workerId={w.id} workerName={w.fullName} companies={companies} nationality={w.nationality ?? null} factoryId={w.factoryId} companyId={w.companyId ?? null}
            onOpenContracts={canData ? () => setTab("contracts") : undefined} />
          {canData && <WorkerFamily workerId={w.id} />}
        </div>
      )}
      {tab === "contracts" && (
        <div className="mb-5 space-y-5">
          <WorkerContracts workerId={w.id} factoryId={w.factoryId} factories={factories} />
        </div>
      )}
      {tab === "history" && (
        <div className="mb-5 space-y-5">
          {/* Історія змін профілю (журнал з датами набуття) + видалення зміни */}
          <ChangesTimeline workerId={w.id} canUndo={canSvodni} />
        </div>
      )}
      {overview && <>
      {/* Секції у дві колонки на широких екранах: ліворуч — активність, праворуч — облікові блоки */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
        <div className="min-w-0 space-y-5">
          {/* Зарплата по фабриках — першою: офіс відповідає на «чому стільки» (svodni | workerPay) */}
          {(canSvodni || can(me, "workerPay")) && <WorkerPayCard workerId={w.id} />}
          {/* Видачі готівки з Dowodem wypłaty (#87) — «високі посади й ті, хто бачить готівку» */}
          {(can(me, "viewFinance") || can(me, "svodniSensitive")) && <CashPayoutsCard workerId={w.id} canEdit={can(me, "editData") || can(me, "advances")} />}
          {/* Employment history per factory (transfers / re-hires keep old factories visible) */}
          {(w.factoryHistory?.length ?? 0) > 0 && (
            <Section icon={FactoryIcon} title={t("Історія по фабриках")} summary={t("{n} фабрик", { n: w.factoryHistory.length })}>
              <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-slate-400">
                  <tr><th className="px-4 py-2">{t("Фабрика")}</th><th className="px-4 py-2">{t("Період")}</th><th className="px-4 py-2 text-center">{t("Зміни")}</th><th className="px-4 py-2 text-right">{t("Години")}</th><th className="px-4 py-2 text-right">{t("Невиходи")}</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {w.factoryHistory.map((f, i) => (
                    <tr key={i} className="hover:bg-slate-50">
                      <td className="px-4 py-1.5 font-medium text-slate-700">
                        {f.factoryName ?? t("Без фабрики")}
                        {f.factoryId != null && f.factoryId === w.factoryId && <span className="ml-2"><Badge color="green">{t("поточна")}</Badge></span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-1.5 text-slate-500">{f.firstDate} — {f.lastDate}</td>
                      <td className="px-4 py-1.5 text-center text-slate-600">{f.shifts}</td>
                      <td className="px-4 py-1.5 text-right font-medium text-emerald-700">{f.hours} {t("год")}</td>
                      <td className="px-4 py-1.5 text-right text-slate-600">{f.absent || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </Section>
          )}

          {/* Recent shifts */}
          <Section icon={CalendarCheck} title={t("Останні зміни")} empty={t("Немає відпрацьованих змін")}
            summary={w.recent[0]?.date ? t("останнє {d}", { d: w.recent[0].date }) : undefined}>
            {!w.recent.length ? null : (
              <div className="max-h-96 overflow-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase text-slate-400">
                    <tr><th className="px-2.5 py-2">{t("Дата")}</th><th className="px-2.5 py-2">{t("Фабрика")}</th><th className="px-2.5 py-2">{t("Зміна")}</th><th className="px-2.5 py-2">{t("Статус")}</th><th className="px-2.5 py-2 text-right">{t("Години")}</th>{canEdit && <th className="px-1.5 py-2"></th>}</tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {w.recent.map((r, i) => (
                      <tr key={r.id ?? i} className="hover:bg-slate-50">
                        <td className="whitespace-nowrap px-2.5 py-1.5 font-medium text-slate-700">{r.date}</td>
                        <td className="px-2.5 py-1.5 text-slate-500">
                          {canEdit ? <EntryFactorySelect value={r.factoryId} factories={factories} onChange={fid => editEntry.mutate({ id: r.id, factoryId: fid })} /> : (r.factoryName ?? "—")}
                        </td>
                        <td className="px-2.5 py-1.5 text-slate-500">{r.shift} {t("зм")}</td>
                        <td className="px-2.5 py-1.5">{statusBadge(r.status)}</td>
                        <td className="px-2.5 py-1.5 text-right text-slate-600">
                          {canEdit && r.status === "present"
                            ? <HoursCell key={`${r.id}-${r.hoursOverride ?? r.computedHours}`} value={r.hoursOverride ?? r.computedHours} overridden={r.hoursOverride != null}
                                onSave={(h) => editEntry.mutate({ id: r.id, hoursOverride: h })} />
                            : (r.hours || "—")}
                        </td>
                        {canEdit && (
                          <td className="px-1.5 py-1.5 text-right">
                            {r.status === "present"
                              ? <button onClick={() => editEntry.mutate({ id: r.id, status: "scheduled" })} title={t("Прибрати зміну (не зараховувати)")} className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button>
                              : <button onClick={() => editEntry.mutate({ id: r.id, status: "present" })} title={t("Зарахувати як відпрацьовану")} className="rounded-lg p-1.5 text-slate-400 hover:bg-emerald-50 hover:text-emerald-600"><UserCheck className="h-4 w-4" /></button>}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {canEdit && <p className="px-2.5 py-1.5 text-xs text-slate-400">{t("Фабрику й години можна змінити на місці (години — натисніть на число, з'явиться ✓). Повний місяць — у «Облік годин».")}</p>}
              </div>
            )}
          </Section>

          {/* Сводна по місяцях (cap svodni; konto/готівка приходять лише з svodniSensitive) */}
          {canSvodni && <WorkerSvodni workerId={w.id} />}
        </div>

        <div className="min-w-0 space-y-5">
          <WorkerUpcomingEvents workerId={w.id} factoryId={w.factoryId} />
          <WorkerTasksBlock workerId={w.id} factoryId={w.factoryId} />
          <WorkerBankAccounts workerId={w.id} />
          <WorkerAdvances workerId={w.id} />
          <WorkerAbsences workerId={w.id} />
          {/* Хостел: де живе і скільки платить (довідник — сторінка /hostels) */}
          {(canSvodni || can(me, "workerPay")) && <WorkerHostel workerId={w.id} />}
          {/* Одяг: видане зі складу магазину, вартість/зняття, повернення */}
          <WorkerClothing workerId={w.id} />
        </div>
      </div>
      </>}

      {botInviteLink && (
        <Modal open onClose={() => setBotInviteLink(null)} title={t("Запросити в бот")}>
          <div className="space-y-3">
            <p className="text-sm text-slate-600">{t("Надішліть цей лінк")} <b>{w.fullName}</b> {canEdit
              ? t("(SMS, WhatsApp). Відкривши його й натиснувши Start, людина привʼяже свій Telegram до цього профілю. Лінк одноразовий.")
              : t("(SMS, WhatsApp). Людина зісканує паспорт і заповнить анкету, а в кінці сторінка сама відкриє бот і привʼяже її Telegram до цього профілю.")}</p>
            <div className="flex gap-2">
              <Input readOnly value={botInviteLink} onFocus={e => e.currentTarget.select()} className="flex-1 font-mono text-xs" />
              <Button variant="secondary" onClick={() => { navigator.clipboard?.writeText(botInviteLink).then(() => toast.success(t("Скопійовано"))).catch(() => {}); }}>{t("Копіювати")}</Button>
            </div>
            <div className="flex justify-end pt-1"><Button onClick={() => setBotInviteLink(null)}>{t("Готово")}</Button></div>
          </div>
        </Modal>
      )}
      {transferring && <TransferModal worker={{ id: w.id, fullName: w.fullName, factoryId: w.factoryId }} factories={factories} companies={companies} canGenerate={can(me, "workerDocs")} onClose={() => setTransferring(false)} />}
      {firing && <EndWorkModal worker={{ id: w.id, fullName: w.fullName, telegramId: w.telegramId }} onClose={() => setFiring(false)} />}
      {restoring && <RestoreWorkerModal worker={w} factories={factories} loading={restore.isPending} onClose={() => setRestoring(false)} onRestore={(factoryId, force, mistaken) => restore.mutate({ factoryId, force, mistaken })} />}
      {merging && <MergeWorkerModal worker={{ id: w.id, fullName: w.fullName }} onClose={() => setMerging(false)} />}
      {blacklisting && (
        <Modal open onClose={() => setBlacklisting(false)} title={t("У чорний список")}>
          <div className="space-y-3">
            <p className="text-sm text-slate-600">{t("Людина лишиться в базі з історією, але зʼявиться лише у вкладці «Чорний список». Прибрати з нього можна тут же, у профілі.")}</p>
            <div><Label>{t("Причина")}</Label><Textarea value={blReason} onChange={e => setBlReason(e.target.value)} rows={3} placeholder={t("напр. не вийшов на зміну без попередження, крадіжка, конфлікт")} /></div>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setBlacklisting(false)}>{t("Скасувати")}</Button>
              <Button onClick={() => blacklistOn.mutate()} loading={blacklistOn.isPending}><Ban className="h-4 w-4" /> {t("У чорний список")}</Button>
            </div>
          </div>
        </Modal>
      )}
      {editing && (
        <WorkerModal worker={workerForEdit} factories={factories} companies={companies} isOwner={isOwner}
          onClose={() => setEditing(false)}
          onSaved={() => { qc.invalidateQueries({ queryKey: ["worker", id] }); qc.invalidateQueries({ queryKey: ["workers"] }); setEditing(false); }} />
      )}
      {pendingChange && (
        <ProfileChangeModal workerId={w.id} changes={pendingChange.changes} title={pendingChange.title}
          initialFrom={pendingChange.from} onClose={() => setPendingChange(null)} />
      )}
    </>
  );
}

// Рядок інфо-картки: підпис ліворуч, значення (текст або редактор) праворуч.
// flex-wrap: широкий редактор (select, чекбокси) переноситься ПІД підпис цілим
// рядком, а не налазить на нього (переповнення justify-end вилазить уліво)
function InfoRow({ icon: Icon, label, children, title }: { icon: any; label: string; children: React.ReactNode; title?: string }) {
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-1 text-sm">
      <span className="flex shrink-0 items-center gap-1.5 text-slate-400"><Icon className="h-3.5 w-3.5 shrink-0" />{label}</span>
      <span className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-right font-medium text-slate-700" title={title}>{children}</span>
    </div>
  );
}
function Info({ icon, label, value }: { icon: any; label: string; value: string }) {
  return <InfoRow icon={icon} label={label} title={value}><span className="truncate">{value}</span></InfoRow>;
}
// Червона позначка «не збігається з PESEL» (рішення власника 21.09.2026): PESEL кодує
// дату народження і стать, тож рядок профілю/анкети з іншим значенням підсвічується,
// а підказка каже, що саме зашито в PESEL. Формули — lib/pesel.ts.
function PeselMismatch({ what }: { what: string }) {
  const t = useT();
  return (
    <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-red-100 px-1 text-[10px] font-semibold text-red-700 ring-1 ring-red-300"
      title={`${t("Не збігається з PESEL")}. ${t("за PESEL")}: ${what}`}>
      <AlertTriangle className="h-3 w-3" />≠ PESEL: {what}
    </span>
  );
}

// Текстове значення «клік → інпут» для інлайн-редагування рядка інфо-картки
// мови бота працівника (дзеркало bot/i18n.ts і WorkerModal) — ними ж генеруються документи умови
const WORKER_LANGUAGES: { value: string; label: string }[] = [
  { value: "uk", label: "🇺🇦 Українська" }, { value: "pl", label: "🇵🇱 Polski" }, { value: "en", label: "🇬🇧 English" },
  { value: "es", label: "🇪🇸 Español" }, { value: "ru", label: "🇷🇺 Русский" },
];

function InlineText({ value, placeholder, width = "w-40", onSave, disabled }: { value: string; placeholder: string; width?: string; onSave: (v: string) => void; disabled?: boolean }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const commit = () => { onSave(draft); setEditing(false); };
  const startEdit = () => { setDraft(value); setEditing(true); };
  // клік по значенню — копіює (раніше одразу відкривав редагування — дані стирали випадково, #14 03.11.2026);
  // редагування — олівцем (на тач-екранах видно завжди) або подвійним кліком
  if (!editing) {
    if (!value) return disabled
      ? <span className="font-normal text-slate-400">{placeholder}</span>
      : <button className="font-normal text-slate-400 hover:text-red-600" onClick={startEdit}>{placeholder}</button>;
    return (
      <span className="group inline-flex max-w-full items-center gap-1">
        <button className="max-w-full truncate font-medium text-slate-700 hover:text-sky-700" title={disabled ? t("Клік — копіювати") : t("Клік — копіювати, подвійний клік — редагувати")}
          onClick={e => { if (e.detail <= 1) void copyText(value, t); }} onDoubleClick={() => { if (!disabled) startEdit(); }}>
          {value}
        </button>
        {!disabled && (
          <button onClick={startEdit} title={t("Редагувати")} aria-label={t("Редагувати")}
            className="shrink-0 rounded p-0.5 text-slate-400 opacity-0 transition hover:text-red-600 focus:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
            <Pencil className="h-3 w-3" />
          </button>
        )}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1">
      <input autoFocus value={draft} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditing(false); }}
        className={`${width} rounded border border-slate-300 px-1 py-0.5 text-xs`} />
      <button className="text-xs font-medium text-emerald-600" onClick={commit}>{t("Зберегти")}</button>
      <button className="text-xs text-slate-400" onClick={() => setEditing(false)}>{t("Скасувати")}</button>
    </span>
  );
}

// Borderless-select для інлайн-редагування (стиль — як рядок форми легалізації)
// «Доїжджає сам» по фабриках: рядок на кожну фабрику, де людина працює (основна +
// історія + фабрики з інтервалами), перемикач режиму й дата «з» чинного
// інтервалу. Дані — worker_self_transport через /workers/:id/self-transport.
type SelfRow = { id: number; factoryId: number; factoryName: string | null; since: string; until: string | null };
const prevDay = (iso: string) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
const dmy = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("uk-UA");
// «Доїжджає сам» — події «з дати: сам / возить фірма» по фабриці (власник 13.10.2026: форма
// «режим + фабрика + від коли + Підтвердити», нижче — терміни списком). Під капотом —
// інтервали worker_self_transport: початок = подія «сам», until = подія «возить фірма».
function SelfTransportRows({ workerId, mainFactoryId, rows: initialRows, historyFactoryIds, factories, canEdit }: {
  workerId: number; mainFactoryId: number | null;
  rows: SelfRow[]; historyFactoryIds: number[]; factories: Factory[]; canEdit: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  // повний список періодів + місяці з уже розрахованими зняттями за довіз (попередження при правці минулого)
  const { data } = useQuery<{ rows: SelfRow[]; deductedMonths: { month: string; factoryId: number | null }[] }>({
    queryKey: ["worker-self-transport", workerId], queryFn: () => get(`/workers/${workerId}/self-transport`),
  });
  const rows = data?.rows ?? initialRows;
  const deducted = data?.deductedMonths ?? [];
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  // фабрики людини: основна + з періодами + історія змін; решта — у кінці списку форми
  const facIds = [...new Set([mainFactoryId, ...rows.map(r => r.factoryId), ...historyFactoryIds].filter((x): x is number => x != null))];
  const facName = (id: number) => factories.find(f => f.id === id)?.name ?? rows.find(r => r.factoryId === id)?.factoryName ?? `#${id}`;
  const others = factories.filter(f => !facIds.includes(f.id));
  const [form, setForm] = useState<{ factoryId: string; self: "self" | "firma"; date: string }>({ factoryId: String(mainFactoryId ?? facIds[0] ?? ""), self: "self", date: today });
  const inv = () => {
    qc.invalidateQueries({ queryKey: ["worker-self-transport", workerId] }); qc.invalidateQueries({ queryKey: ["worker", String(workerId)] });
    qc.invalidateQueries({ queryKey: ["workers"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] });
  };
  const onError = (e: any) => toast.error(e.message);
  const apply = useMutation({
    mutationFn: (v: { factoryId: number; self: boolean; since: string }) => put(`/workers/${workerId}/self-transport`, v),
    onSuccess: () => { inv(); toast.success(t("Збережено")); }, onError,
  });
  // прибрати термін: подія «сам» = весь період (разом з його кінцем), подія «возить фірма» = лише кінець
  const remove = useMutation({ mutationFn: (v: { rowId: number; part?: "end" }) => del(`/workers/${workerId}/self-transport/${v.rowId}${v.part ? "?part=end" : ""}`), onSuccess: inv, onError });
  // місяці з розрахованими зняттями, яких торкається період [since, until)
  const touched = (factoryId: number, since: string, until: string | null) => {
    const last = until ? prevDay(until).slice(0, 7) : "9999-12";
    return deducted.filter(d => (d.factoryId == null || d.factoryId === factoryId) && d.month >= since.slice(0, 7) && d.month <= last).map(d => d.month);
  };
  // кінець періоду = подія «возить фірма», але не на стику з наступним періодом тієї ж фабрики
  // (там режим не змінюється); її попередження — місяці, які стануть «сам», якщо кінець прибрати
  const events = rows.flatMap(r => {
    const next = rows.filter(o => o.factoryId === r.factoryId && o.since > r.since).sort((a, b) => a.since.localeCompare(b.since))[0];
    const endShown = !!r.until && next?.since !== r.until;
    return [
      { key: `s${r.id}`, rowId: r.id, factoryId: r.factoryId, date: r.since, self: true, warn: touched(r.factoryId, r.since, r.until) },
      ...(endShown ? [{ key: `e${r.id}`, rowId: r.id, factoryId: r.factoryId, date: r.until!, self: false, warn: touched(r.factoryId, r.until!, next?.since ?? null) }] : []),
    ];
  }).sort((a, b) => b.date.localeCompare(a.date) || a.factoryId - b.factoryId);
  const current = facIds.map(fid => ({ fid, cur: rows.find(r => r.factoryId === fid && r.since <= today && (r.until == null || r.until > today)) }));
  const ctl = "rounded border border-slate-200 bg-white px-1.5 py-0.5 text-xs text-slate-700";
  if (!facIds.length && !canEdit) return <span className="text-sm text-slate-400">—</span>;
  return (
    <div className="flex w-full flex-col gap-1.5">
      {/* стан на сьогодні по фабриках людини */}
      <div className="flex flex-wrap gap-1">
        {current.map(({ fid, cur }) => (
          <span key={fid} className={`rounded px-1.5 py-0.5 text-xs ${cur ? "bg-sky-100 text-sky-700" : "bg-slate-100 text-slate-600"}`} title={facName(fid)}>
            <span className="font-medium">{facName(fid)}</span>: {cur ? `${t("сам")} ${t("з")} ${dmy(cur.since)}` : t("возить фірма")}
          </span>
        ))}
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-1">
          <select value={form.self} onChange={e => setForm({ ...form, self: e.target.value as "self" | "firma" })} className={ctl}>
            <option value="self">{t("Доїжджає сам")}</option>
            <option value="firma">{t("Возить фірма")}</option>
          </select>
          <select value={form.factoryId} onChange={e => setForm({ ...form, factoryId: e.target.value })} className={`${ctl} max-w-[10rem]`} title={t("Фабрика")}>
            {!form.factoryId && <option value="">{t("— фабрика —")}</option>}
            {facIds.map(fid => <option key={fid} value={fid}>{facName(fid)}</option>)}
            {others.length > 0 && facIds.length > 0 && <option disabled>──</option>}
            {others.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <input type="date" value={form.date} title={t("Від коли")} onChange={e => setForm({ ...form, date: e.target.value })} className={`${ctl} w-[7.6rem]`} />
          <button type="button" disabled={!form.date || !form.factoryId || apply.isPending}
            onClick={() => apply.mutate({ factoryId: Number(form.factoryId), self: form.self === "self", since: form.date })}
            className="rounded bg-red-600 px-2 py-0.5 text-xs font-medium text-white disabled:opacity-50">{t("Підтвердити")}</button>
        </div>
      )}
      {events.length > 0 && (
        <div className="flex flex-col gap-0.5 border-l border-slate-200 pl-2">
          {events.map(ev => (
            <div key={ev.key} className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500">
              <span>{t("з")} {dmy(ev.date)}</span>
              <span className={`font-medium ${ev.self ? "text-sky-700" : "text-slate-700"}`}>{ev.self ? t("Доїжджає сам") : t("Возить фірма")}</span>
              <span className="text-slate-400">· {facName(ev.factoryId)}</span>
              {ev.warn.length > 0 && (
                <span className="rounded bg-amber-50 px-1.5 text-[11px] text-amber-700" title={t("За ці місяці вже розраховано зняття за довіз — після правки перерахуй на вкладці «Зняття за довіз»")}>
                  ⚠ {ev.warn.join(", ")}
                </span>
              )}
              {canEdit && (
                <button type="button" title={t("Прибрати термін")} className="rounded p-0.5 text-slate-300 hover:bg-rose-50 hover:text-rose-600"
                  onClick={async () => {
                    if (await confirm({
                      title: t("Прибрати термін?"),
                      message: `${t("з")} ${dmy(ev.date)} — ${ev.self ? t("Доїжджає сам") : t("Возить фірма")} · ${facName(ev.factoryId)}${ev.self ? `. ${t("Разом з ним зникне і дата повернення «возить фірма» цього періоду, якщо була.")}` : ""}`,
                      confirmText: t("Прибрати"),
                    })) remove.mutate({ rowId: ev.rowId, part: ev.self ? undefined : "end" });
                  }}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function InlineSelect({ value, options, onChange, none = "—", disabled }: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; none?: string; disabled?: boolean }) {
  if (disabled) return (
    <span className="max-w-full truncate text-sm font-medium text-slate-700">{options.find(o => o.value === value)?.label ?? none}</span>
  );
  return (
    <select value={value} onChange={e => onChange(e.target.value)}
      className="max-w-full rounded border border-transparent bg-transparent py-0.5 pr-5 text-sm font-medium text-slate-700 hover:border-slate-300 focus:border-red-400 focus:outline-none">
      <option value="">{none}</option>
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

// Той самий <select>, стилізований під бейдж — щоб фірма/фабрика/стать в
// шапці-ідентичності лишались редаговані, не дублюючись ще й рядком у
// «Робота» нижче (власник 03.09.2026: бейдж уже показує значення, другий
// рядок з тим самим — зайвий).
function InlineBadgeSelect({ value, options, onChange, color, none, disabled, fallback, allowNone = true }: {
  value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; color: "blue" | "red" | "slate"; none: string; disabled?: boolean; fallback?: string | null; allowNone?: boolean;
}) {
  // значення поза списком (фабрика поза скоупом адміна) — показуємо назвою, а не «без фабрики»
  const missing = !!value && !options.some(o => o.value === value);
  // без права правки — той самий бейдж, але не список: щоб вибір не закінчувався відмовою сервера
  if (disabled) return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${badgeClass(color)}`}>{options.find(o => o.value === value)?.label ?? (value && fallback ? fallback : none)}</span>;
  return (
    <select value={value} onChange={e => onChange(e.target.value)}
      className={`rounded-full border-0 px-2 py-0.5 text-xs font-medium ${badgeClass(color)} cursor-pointer focus:outline-none focus:ring-2 focus:ring-red-300`}>
      {(allowNone || !value) && <option value="">{none}</option>}
      {missing && <option value={value}>{fallback ?? value}</option>}
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

// ─── Documents ────────────────────────────────────────────────────────────────
const DOC_STATUS: Record<string, { label: string; color: "green" | "rose" | "amber" | "slate" }> = {
  present: { label: "наявний", color: "green" },
  missing: { label: "відсутній", color: "rose" },
  expired: { label: "прострочений", color: "amber" },
  pending: { label: "очікується", color: "slate" },
};
const isExpired = (iso?: string | null) => !!iso && new Date(iso + "T00:00:00").getTime() < Date.now();

// «Навчальний заклад» анкети з довідником RAD-on (#86) — офісна модалка анкети
function QSchool({ name, uuid, onChange }: { name: string; uuid: string | null; onChange: (name: string, uuid: string | null) => void }) {
  const t = useT();
  const { data } = useSchools();
  return <SchoolInput name={name} uuid={uuid} schools={data?.schools} onChange={onChange}
    text={{ placeholder: t("почніть вводити назву вузу"), ok: t("RAD-on: Działająca"), bad: t("RAD-on: {status} — заклад не рахується"), free: t("Не з довідника RAD-on — виберіть зі списку, якщо заклад там є"), formerly: t("раніше: {name}") }} />;
}

type Questionnaire = {
  id: number; workerId: number; status: string;
  passportNumber: string | null; passportCountry: string | null;
  passportIssuedAt: string | null; passportExpiresAt: string | null;
  birthPlace: string | null; sex: string | null; citizenship: string | null;
  addressRegistered: string | null; addressPl: string | null; postalCode: string | null; city: string | null;
  motherName: string | null; fatherName: string | null;
  bankName: string | null; bankIban: string | null; phone: string | null; email: string | null;
  taxOffice: string | null; nfzBranch: string | null;
  isStudent: boolean; schoolName: string | null; schoolUuid?: string | null;
  hasOtherEmployment: boolean; otherEmploymentNote: string | null;
  isRegisteredUnemployed: boolean;
  emergencyContact: string | null;
  nip: string | null; pit0: boolean;
  ankietaInnyPracodawca: boolean; ankietaEmeryt: boolean; ankietaRencista: boolean;
  ankietaNiepelnosprawnosc: boolean; ankietaSkladkaChorobowa: boolean;
  taxOfficeAddress: string | null;
  regWojewodztwo: string | null; regPowiat: string | null; regGmina: string | null; regMiejscowosc: string | null;
  regUlica: string | null; regNumerDomu: string | null; regKodPocztowy: string | null;
  zamWojewodztwo: string | null; zamPowiat: string | null; zamGmina: string | null; zamMiejscowosc: string | null;
  zamUlica: string | null; zamNumerDomu: string | null; zamKodPocztowy: string | null;
  submittedAt: string | null; verifiedAt: string | null;
  consents: Record<string, boolean> | null; consentsAt: string | null; consentsIp: string | null; consentsVersion: string | null;
};
const QUESTIONNAIRE_STATUS: Record<string, { label: string; color: "slate" | "blue" | "green" }> = {
  draft: { label: "чернетка", color: "slate" },
  submitted: { label: "подано", color: "blue" },
  verified: { label: "перевірено", color: "green" },
};

// Анкета працівника (паспорт + адмін-дані umowa zlecenie) — модуль
// «Документи й підписання». Це ІНСТРУМЕНТ ЗБОРУ ДАНИХ для генератора
// документів (здебільшого заповнює сам працівник лінком з бота), не окрема
// «сторінка профілю» — тому на самому профілі лише компактний рядок зі
// статусом і кнопкою, повна форма — в модалці (рішення власника 02.09.2026).
function WorkerQuestionnaire({ workerId }: { workerId: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { data: q, isLoading } = useQuery<Questionnaire | null>({ queryKey: ["worker-questionnaire", workerId], queryFn: () => get(`/workers/${workerId}/questionnaire`) });
  const st = QUESTIONNAIRE_STATUS[q?.status ?? "draft"]!;

  return (
    <>
      <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setOpen(true)}>
        <IdCard className="h-3.5 w-3.5" /> {t("Анкета")} {!isLoading && <Badge color={st.color}>{t(st.label)}</Badge>}
      </Button>
      {open && <QuestionnaireModal workerId={workerId} onClose={() => setOpen(false)} />}
    </>
  );
}

function QuestionnaireModal({ workerId, onClose }: { workerId: number; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { data: q, isLoading } = useQuery<Questionnaire | null>({ queryKey: ["worker-questionnaire", workerId], queryFn: () => get(`/workers/${workerId}/questionnaire`) });
  // Ім'я/по-батькові/прізвище — поля workersTable (той самий поділ, що в
  // routes/passportScan.ts), не анкети; той самий "worker" кеш, що на сторінці
  // профілю ["worker", id] — React Query дедублює запит.
  const { data: worker } = useQuery<{ firstName?: string | null; middleName?: string | null; lastName?: string | null; pesel?: string | null }>({ queryKey: ["worker", String(workerId)], queryFn: () => get(`/workers/${workerId}`) });
  const [form, setForm] = useState<Record<string, any>>({});
  const [name, setName] = useState({ firstName: "", middleName: "", lastName: "" });
  const [addrKey, setAddrKey] = useState(0); // нова анкета з сервера — поля адреси перебудовуються з неї
  useEffect(() => { setForm(q ?? {}); setAddrKey(k => k + 1); }, [q]);
  const addrText = useAddressText(t);
  const taxHint = useTaxOfficeHint(panelAddrLookup, form.zamManual ? null : form.zamSimc ?? null, form.zamUlic ?? null);
  useEffect(() => { if (worker) setName({ firstName: worker.firstName ?? "", middleName: worker.middleName ?? "", lastName: worker.lastName ?? "" }); }, [worker]);
  const inv = () => qc.invalidateQueries({ queryKey: ["worker-questionnaire", workerId] });
  // status не шлемо: форма — це весь рядок з GET, а сервер приймає лише draft|submitted
  // (verified — через /verify) → перевірену анкету не можна було зберегти (400), а
  // «submitted» щоразу переписував submittedAt (20.10.2026)
  const save = useMutation({
    mutationFn: () => {
      const { status: _status, ...fields } = form;
      // змінились поля адреси (вкл. квартиру), а рядок «Адреса в Польщі / замельдування» руками не чіпали —
      // сервер складає рядок із полів заново, як у вкладці «Dane» (інакше нова квартира не дійшла б до документів)
      const same = (k: string) => String(form[k] ?? "") === String(q?.[k as keyof Questionnaire] ?? "");
      const lineKeys = { zam: ["addressPl", "postalCode", "city"], reg: ["addressRegistered"] } as const;
      const derive = (["zam", "reg"] as const).filter(p => Object.keys(addrBody(p, addrFromRow(form, p))).some(k => !same(k)) && lineKeys[p].every(same));
      return put(`/workers/${workerId}/questionnaire`, { ...fields, ...name, ...(derive.length ? { _address: derive } : {}) });
    },
    onSuccess: () => { inv(); qc.invalidateQueries({ queryKey: ["worker", String(workerId)] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); toast.success(t("Анкету збережено")); },
    onError: (e: any) => toast.error(e.message),
  });
  const verify = useMutation({
    mutationFn: () => post(`/workers/${workerId}/questionnaire/verify`),
    onSuccess: () => { inv(); qc.invalidateQueries({ queryKey: ["worker-changes"] }); toast.success(t("Анкету підтверджено")); },
    onError: (e: any) => toast.error(e.message),
  });
  // OCR паспорта (Document AI): фото/скан → чернетка полів анкети. Не чіпає
  // вже підтверджені (verified) дані — сервер лише додає ocrRaw для довідки.
  const scanInputRef = useRef<HTMLInputElement>(null);
  const scan = useMutation({
    mutationFn: (file: File) => { const fd = new FormData(); fd.append("file", file); return upload<{ nameDraft?: { firstName: string | null; middleName: string | null; lastName: string | null }; passportConflict?: { questionnaire: string; scan: string } | null }>(`/workers/${workerId}/passport-scan`, fd); },
    onSuccess: (r) => {
      inv(); qc.invalidateQueries({ queryKey: ["worker-changes"] });
      // Не перезаписуємо те, що вже вписано в цій сесії — лише добираємо порожнє.
      if (r.nameDraft) setName(n => ({
        firstName: n.firstName || r.nameDraft!.firstName || "",
        middleName: n.middleName || r.nameDraft!.middleName || "",
        lastName: n.lastName || r.nameDraft!.lastName || "",
      }));
      toast.success(t("Паспорт розпізнано — перевір поля анкети"));
      // перевірену анкету OCR не перезаписує — розбіжність номера показуємо явно (Koshmak Kira, 21.10.2026)
      if (r.passportConflict) toast.warning(t("Номер у скані ({scan}) не збігається з підтвердженою анкетою ({q}) — анкету не змінено, виправте вручну", { scan: r.passportConflict.scan, q: r.passportConflict.questionnaire }), { duration: 15000 });
    },
    onError: (e: any) => toast.error(e.message),
  });
  const set = (k: string, v: any) => setForm(f => ({ ...f, [k]: v }));
  useBankAutofill(form.bankIban, q?.bankIban, n => set("bankName", n)); // назва банку з номера рахунку (перелік NBP, #86)
  const setNameField = (k: keyof typeof name) => (v: string) => setName(n => ({ ...n, [k]: v }));
  // «Скопіювати все» (зголошення #14, 03.11.2026): основні дані одним блоком «поле: значення», дати — ДД.ММ.РРРР
  const copyAll = () => {
    const rows: [string, string | null | undefined][] = [
      [t("Прізвище"), name.lastName], [t("Ім'я"), name.firstName], [t("Друге ім'я"), name.middleName], ["PESEL", worker?.pesel],
      [t("Номер паспорта"), form.passportNumber], [t("Паспорт дійсний до"), form.passportExpiresAt ? dateForCopy(form.passportExpiresAt) : null],
      [t("Громадянство"), form.citizenship], [t("Місце народження"), form.birthPlace],
      [t("Адреса в Польщі"), [form.addressPl, [form.postalCode, form.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")],
      [t("Адреса замельдування"), form.addressRegistered], [t("Банк"), form.bankName], ["IBAN", form.bankIban],
      [t("Телефон"), form.phone], ["Email", form.email], ["NIP", form.nip], ["Urząd skarbowy", form.taxOffice], ["NFZ", form.nfzBranch],
    ];
    const text = rows.filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}: ${String(v).trim()}`).join("\n");
    if (!text) { toast(t("Анкета порожня — нічого копіювати")); return; }
    void copyText(text, t);
  };
  const st = QUESTIONNAIRE_STATUS[q?.status ?? "draft"]!;

  return (
    <Modal open onClose={onClose} title={t("Анкета")} size="lg">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Badge color={st.color}>{t(st.label)}</Badge>
        {/* Згоди RODO з веб-анкети (08.09.2026): скільки з 5 відмічено, коли, з якої IP */}
        {q && (q.consents && Object.values(q.consents).filter(Boolean).length === 5
          ? <span className="text-xs text-emerald-600" title={`${q.consentsAt ? new Date(q.consentsAt).toLocaleString("uk-UA") : ""} · ${q.consentsIp ?? ""} · v${q.consentsVersion ?? ""}`}>
              ✓ {t("Згоди RODO")} 5/5{q.consentsAt ? ` · ${new Date(q.consentsAt).toLocaleDateString("uk-UA")}` : ""}
            </span>
          : <span className="text-xs text-amber-600">{t("Згоди RODO")}: {t("не відмічені")}</span>)}
        <input ref={scanInputRef} type="file" accept="image/*,application/pdf" capture="environment" className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) scan.mutate(f); e.target.value = ""; }} />
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button variant="secondary" className="px-2 py-1 text-xs" onClick={copyAll} title={t("Основні дані анкети одним текстом: «поле: значення»")}>
            <Copy className="h-3.5 w-3.5" /> {t("Скопіювати все")}
          </Button>
          <Button variant="secondary" className="px-2 py-1 text-xs" disabled={scan.isPending} onClick={() => scanInputRef.current?.click()}>
            <Upload className="h-3.5 w-3.5" /> {t("Сканувати паспорт")}
          </Button>
          <Button variant="secondary" className="px-2 py-1 text-xs" disabled={save.isPending} onClick={() => save.mutate()}>{t("Зберегти")}</Button>
          {q && q.status !== "verified" && (
            <Button className="px-2 py-1 text-xs" disabled={verify.isPending} onClick={() => verify.mutate()}><ShieldCheck className="h-3.5 w-3.5" /> {t("Підтвердити")}</Button>
          )}
        </div>
      </div>
      {isLoading ? <Spinner /> : (
        <div className="grid max-h-[70vh] grid-cols-1 gap-3 overflow-y-auto pb-1 sm:grid-cols-2">
          <div><Label>{t("Ім'я")}</Label><CopyInput value={name.firstName} onChange={e => setNameField("firstName")(e.target.value)} /></div>
          <div><Label>{t("Прізвище")}</Label><CopyInput value={name.lastName} onChange={e => setNameField("lastName")(e.target.value)} /></div>
          <div><Label>{t("Друге ім'я")}</Label><CopyInput value={name.middleName} onChange={e => setNameField("middleName")(e.target.value)} /></div>
          <div><Label>{t("Номер паспорта")}</Label><CopyInput value={form.passportNumber ?? ""} onChange={e => set("passportNumber", e.target.value)} /></div>
          <div><Label>{t("Країна паспорта")}</Label><CopyInput value={form.passportCountry ?? ""} onChange={e => set("passportCountry", e.target.value)} /></div>
          <div><Label>{t("Паспорт видано")}</Label><CopyInput type="date" value={form.passportIssuedAt ?? ""} onChange={e => set("passportIssuedAt", e.target.value)} /></div>
          <div><Label>{t("Паспорт дійсний до")}</Label><CopyInput type="date" value={form.passportExpiresAt ?? ""} onChange={e => set("passportExpiresAt", e.target.value)} /></div>
          <div><Label>{t("Місце народження")}</Label><CopyInput value={form.birthPlace ?? ""} onChange={e => set("birthPlace", e.target.value)} /></div>
          <div>
            <Label>{t("Стать (документ)")}{peselCheck(worker?.pesel, null, form.sex).genderMismatch && <PeselMismatch what={peselCheck(worker?.pesel, null, form.sex).sex === "M" ? t("Чоловіча") : t("Жіноча")} />}</Label>
            <Select value={form.sex ?? ""} onChange={e => set("sex", e.target.value)} className={peselCheck(worker?.pesel, null, form.sex).genderMismatch ? "border-red-400 bg-red-50" : undefined}>
              <option value="">—</option><option value="M">{t("Чоловіча")}</option><option value="F">{t("Жіноча")}</option>
            </Select>
          </div>
          <div><Label>{t("Громадянство")}</Label><CopyInput value={form.citizenship ?? ""} onChange={e => set("citizenship", e.target.value)} /></div>
          <div><Label>{t("Адреса в Польщі")}</Label><CopyInput value={form.addressPl ?? ""} onChange={e => set("addressPl", e.target.value)} /></div>
          <div><Label>{t("Поштовий індекс")}</Label><CopyInput value={form.postalCode ?? ""} onChange={e => set("postalCode", e.target.value)} placeholder="00-000" /></div>
          <div><Label>{t("Місто/gmina")}</Label><CopyInput value={form.city ?? ""} onChange={e => set("city", e.target.value)} /></div>
          <div>
            <Label>{t("Адреса замельдування")}</Label>
            <div className="flex gap-1.5">
              <CopyInput value={form.addressRegistered ?? ""} onChange={e => set("addressRegistered", e.target.value)} />
              <button type="button" title={t("= адреса в Польщі")} onClick={() => set("addressRegistered", form.addressPl ?? "")}
                className="shrink-0 rounded-lg border border-slate-300 px-2 text-xs text-slate-500 hover:bg-slate-50">=PL</button>
            </div>
          </div>
          <div><Label>{t("Імʼя мами")}</Label><CopyInput value={form.motherName ?? ""} onChange={e => set("motherName", e.target.value)} /></div>
          <div><Label>{t("Імʼя тата")}</Label><CopyInput value={form.fatherName ?? ""} onChange={e => set("fatherName", e.target.value)} /></div>
          <div><Label>{t("Банк")}</Label><CopyInput value={form.bankName ?? ""} onChange={e => set("bankName", e.target.value)} /></div>
          <div><Label>IBAN</Label><CopyInput value={form.bankIban ?? ""} onChange={e => set("bankIban", e.target.value)} /></div>
          <div><Label>{t("Телефон")}</Label><CopyInput value={form.phone ?? ""} onChange={e => set("phone", e.target.value)} /></div>
          <div><Label>Email</Label><CopyInput value={form.email ?? ""} onChange={e => set("email", e.target.value)} /></div>
          <div><Label><span className="flex items-center justify-between">{t("Urząd skarbowy")}<CopyBtn value={form.taxOffice} /></span></Label><SearchableSelect value={form.taxOffice ?? ""} onChange={v => set("taxOffice", v)} options={TAX_OFFICES} />
            {taxHint.offices.length > 0 && !taxHint.offices.includes(form.taxOffice ?? "") && (
              <p className="mt-0.5 text-[11px] text-amber-700">{t("За адресою проживання")}: {taxHint.offices.map(o => (
                <button key={o} type="button" className="mr-1.5 underline" onClick={() => set("taxOffice", o)}>{o}</button>))}</p>)}</div>
          <div><Label><span className="flex items-center justify-between">NFZ<CopyBtn value={form.nfzBranch} /></span></Label><SearchableSelect value={form.nfzBranch ?? ""} onChange={v => set("nfzBranch", v)} options={NFZ_BRANCHES} /></div>
          <div className="sm:col-span-2"><Label>{t("Контакт для екстрених випадків")}</Label><CopyInput value={form.emergencyContact ?? ""} onChange={e => set("emergencyContact", e.target.value)} /></div>
          <div className="flex items-center gap-2">
            <input type="checkbox" checked={!!form.isStudent} onChange={e => set("isStudent", e.target.checked)} id={`q-student-${workerId}`} />
            <label htmlFor={`q-student-${workerId}`} className="text-sm text-slate-600">{t("Студент")}</label>
          </div>
          {form.isStudent && (
            <div><Label>{t("Навчальний заклад")}</Label><QSchool name={form.schoolName ?? ""} uuid={form.schoolUuid ?? null} onChange={(n, u) => { set("schoolName", n); set("schoolUuid", u); }} /></div>
          )}
          <div className="flex items-center gap-2">
            <input type="checkbox" checked={!!form.hasOtherEmployment} onChange={e => set("hasOtherEmployment", e.target.checked)} id={`q-otherjob-${workerId}`} />
            <label htmlFor={`q-otherjob-${workerId}`} className="text-sm text-slate-600">{t("Є інша робота")}</label>
          </div>
          {form.hasOtherEmployment && (
            <div className="sm:col-span-2"><Label>{t("Деталі іншої зайнятості")}</Label><CopyInput value={form.otherEmploymentNote ?? ""} onChange={e => set("otherEmploymentNote", e.target.value)} /></div>
          )}
          <div className="flex items-center gap-2">
            <input type="checkbox" checked={!!form.isRegisteredUnemployed} onChange={e => set("isRegisteredUnemployed", e.target.checked)} id={`q-unemployed-${workerId}`} />
            <label htmlFor={`q-unemployed-${workerId}`} className="text-sm text-slate-600">{t("Зареєстрований(а) як безробітний(а) в PL")}</label>
          </div>

          <div className="sm:col-span-2 mt-2 border-t border-slate-100 pt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
            {t("Для ZUS / podatkowe")}
          </div>
          <div><Label>{t("NIP (необов'язково)")}</Label><CopyInput value={form.nip ?? ""} onChange={e => set("nip", e.target.value)} /></div>
          <div><Label>{t("Адреса Urzędu Skarbowego")}</Label><CopyInput value={form.taxOfficeAddress ?? ""} onChange={e => set("taxOfficeAddress", e.target.value)} /></div>
          <div className="flex items-center gap-2">
            <input type="checkbox" checked={!!form.pit0} onChange={e => set("pit0", e.target.checked)} id={`q-pit0-${workerId}`} />
            <label htmlFor={`q-pit0-${workerId}`} className="text-sm text-slate-600">{t("Ulga dla młodych — 0% PIT (до 26 років)")}</label>
          </div>
          <div className="sm:col-span-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {([
              ["ankietaInnyPracodawca", "Інший роботодавець (ZUS)"],
              ["ankietaEmeryt", "Емерит"],
              ["ankietaRencista", "Рецист (інвалідність — пенсія)"],
              ["ankietaNiepelnosprawnosc", "Інвалідність"],
              ["ankietaSkladkaChorobowa", "Хоче хворобову складку (добровільно)"],
            ] as const).map(([k, label]) => (
              <div key={k} className="flex items-center gap-2">
                <input type="checkbox" checked={!!form[k]} onChange={e => set(k, e.target.checked)} id={`q-${k}-${workerId}`} />
                <label htmlFor={`q-${k}-${workerId}`} className="text-sm text-slate-600">{t(label)}</label>
              </div>
            ))}
          </div>

          {/* адреси — полем з довідника адрес PRG (#86); біля кожного поля — копіювання значення */}
          {(["reg", "zam"] as const).map(p => (
            <Fragment key={p}>
              <div className="sm:col-span-2 text-xs font-semibold uppercase tracking-wide text-slate-400">{t(p === "reg" ? "Адреса замельдування (гранульно)" : "Адреса проживання (гранульно)")}</div>
              <AddressInput key={`${p}:${addrKey}`} value={addrFromRow(form, p)} onChange={v => setForm(f => ({ ...f, ...addrBody(p, v) }))} lookup={panelAddrLookup} text={addrText}
                wrap={({ label, field, hint, children }) => (
                  <div><Label><span className="flex items-center justify-between">{label}<CopyBtn value={form[`${p}${field[0]!.toUpperCase()}${field.slice(1)}`]} /></span></Label>{children}
                    {hint && <p className="mt-0.5 text-[11px] text-slate-500">{hint}</p>}</div>)} />
            </Fragment>
          ))}
        </div>
      )}
    </Modal>
  );
}

type ContractSummary = {
  id: number; workerId: number; factoryId: number | null; status: string;
  dateFrom: string | null; dateTo: string | null; generatedAt: string | null;
  approvedAt: string | null; sentAt: string | null; signedAt: string | null;
  companySignedAt: string | null; supersedesId: number | null;
  companyId: number | null; factoryName: string | null; companyName: string | null;
  files: { id: number; title: string; signed: boolean }[];
  data?: Record<string, string> | null; // _forContractId / _extendsContractId — подієвий документ, не умова
  // виповідзення на умові (29.10.2026): останній робочий день, ініціатор, пакет wypowiedzenia
  terminationDate?: string | null; terminationBy?: "worker" | "company" | null; terminationDocId?: number | null;
};
type ContractFileRow = { id: number; title: string; sortOrder: number; unsignedSha256: string | null; signedSha256: string | null };
type DocSetItem = { id: number; kind: string; title: string };
const KIND_LABEL: Record<string, string> = {
  umowa: "Umowa", regulamin: "Regulamin", zus: "ZUS", tax: "Podatkowe", ppk: "PPK", bhp: "BHP",
  wniosek_konto: "Wniosek — konto", wniosek_reka: "Wniosek — do rąk", wniosek_zaliczki: "Wniosek — zaliczki", wniosek_chorobowe: "Wniosek — chorobowe", zaswiadczenie: "Zaświadczenie o zatrudnieniu", wypowiedzenie: "Wypowiedzenie umowy", wypowiedzenie_firma: "Wypowiedzenie umowy (od firmy)", aneks: "Aneks — przedłużenie", aneks_stawka: "Aneks — przedłużenie i stawka", zcna: "ZUS ZCNA (rodzina)",
  andros_extra: "Andros — додатковий", sprzatanie_umowa: "Sprzątanie", custom: "Інше",
};

// Компанія підписує ЛИШЕ після працівника (бізнес-правило) — worker_signed
// між "sent" і фінальним "signed".
const CONTRACT_STATUS: Record<string, { label: string; color: "slate" | "blue" | "green" | "amber" | "rose" }> = {
  draft: { label: "чернетка", color: "slate" },
  pending_approval: { label: "на розгляді", color: "amber" },
  approved: { label: "затверджено", color: "blue" },
  sent: { label: "надіслано", color: "blue" },
  viewed: { label: "переглянуто", color: "blue" },
  worker_signed: { label: "підписав працівник", color: "amber" },
  signed: { label: "підписано", color: "green" },
  declined: { label: "відхилено", color: "rose" },
  cancelled: { label: "скасовано", color: "slate" },
  superseded: { label: "замінено", color: "slate" },
  expired: { label: "прострочено", color: "rose" },
};

// Умови (umowa zlecenie + załączniki) — модуль «Документи й підписання»
// (/contracts) у розробці. Генерація вимагає підтверджену (verified) анкету
// (WorkerQuestionnaire вище) і набір шаблонів; workflow: draft → (одна кнопка
// «Надіслати на підпис») → sent → працівник підписує на /sign/:token →
// worker_signed → (finalize, компанія) → signed. submit/pending_approval/
// approve лишились на бекенді (окремі ендпоінти), але «Надіслати на підпис»
// працює прямо з draft — без обов'язкових проміжних кліків. Компанія НЕ може
// підписати раніше за працівника — «Підписати від компанії» з'являється лише
// в статусі worker_signed.
// Блок «Умови» (перероблено 05.09.2026 за зауваженням власника: «чинні й архів
// окремо, вигляд як в аналогічних системах»). Патерн Personio/BambooHR/HRappka:
// одна картка на роботодавця (фабрика · фірма) з ЧИННОЮ умовою, статусом,
// періодом, підписами і документами пакета; усе скасоване/замінене/прострочене —
// згорнутий «Архів» з лічильником. Фабрики працівника без чинної умови теж
// показуються карткою-заглушкою «немає чинної умови → Згенерувати», бо саме
// це підсвічує вісь «умова» движка легальності.
const CONTRACT_ARCHIVE_STATUSES = new Set(["declined", "cancelled", "superseded", "expired"]);
const CONTRACT_IN_PROGRESS = new Set(["draft", "pending_approval", "approved", "sent", "viewed", "worker_signed"]);
const isCurrentContract = (c: ContractSummary, today: string) =>
  !CONTRACT_ARCHIVE_STATUSES.has(c.status) && !(c.status === "signed" && !!c.dateTo && c.dateTo < today);
const fmtTs = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fmtPeriod = (c: { dateFrom: string | null; dateTo: string | null }) =>
  c.dateFrom ? `${fmtDocDate(c.dateFrom)} – ${c.dateTo ? fmtDocDate(c.dateTo) : "∞"}` : null;

type EmployerRef = { factoryId: number; factoryName: string; companyId: number | null; companyName: string | null; primary: boolean };

// Значення селекта «фабрика · фірма» одним кроком: звичайна фабрика — "12",
// мультифірмова (Sushi) — "21:3" (по рядку на кожну нашу фірму). Один список
// замість двох послідовних селектів (зауваження власника 05.09.2026).
type EmployerOption = { value: string; label: string; factoryId: number; companyId: number | null };
function employerOptions(factories: Factory[], allCompanies: Company[]): EmployerOption[] {
  const out: EmployerOption[] = [];
  const companies = allCompanies.filter(c => c.employsWorkers !== false); // RS/TS (JDG власників) умов не укладають
  for (const f of factories) {
    if (f.multiFirm) {
      for (const c of companies) out.push({ value: `${f.id}:${c.id}`, label: `${f.name} · ${c.name}`, factoryId: f.id, companyId: c.id });
    } else {
      const cn = f.companyName ?? companies.find(c => c.id === f.companyId)?.name ?? null;
      out.push({ value: String(f.id), label: cn ? `${f.name} · ${cn}` : f.name, factoryId: f.id, companyId: f.companyId ?? null });
    }
  }
  return out;
}
const employerValue = (factoryId: number | null, companyId: number | null, factories: Factory[]) => {
  if (factoryId == null) return "";
  const f = factories.find(x => x.id === factoryId);
  return f?.multiFirm && companyId != null ? `${factoryId}:${companyId}` : String(factoryId);
};

function WorkerContracts({ workerId, factoryId, factories }: { workerId: number; factoryId: number | null; factories: Factory[] }) {
  const t = useT();
  const qc = useQueryClient();
  const { data: contracts = [], isLoading } = useQuery<ContractSummary[]>({ queryKey: ["worker-contracts", workerId], queryFn: () => get(`/workers/${workerId}/contracts`) });
  const { data: companies = [] } = useQuery<Company[]>({ queryKey: ["companies"], queryFn: () => get("/companies") });
  const { data: profile } = useQuery<{ companyId: number | null; companyName: string | null; factoryName: string | null }>({ queryKey: ["worker", String(workerId)], queryFn: () => get(`/workers/${workerId}`) });
  const { data: extraFactories = [] } = useQuery<WorkerFactory[]>({ queryKey: ["worker-factories", workerId], queryFn: () => get(`/workers/${workerId}/factories`) });
  // Вісь «умова» движка каже, на яку фабрику умови бракує — пропонуємо її в модалці генерації першою
  const { data: lgForSuggest } = useQuery<WorkerLegality | null>({ queryKey: ["worker-legality", workerId], queryFn: () => get(`/workers/${workerId}/legality`) });
  const suggestedFactoryId = (() => {
    const r = lgForSuggest?.reasons.find(x => (x.code === "contract_missing" || x.code === "contract_expired") && typeof x.params?.factoryId === "number");
    return r ? (r.params!.factoryId as number) : undefined;
  })();
  const [newFor, setNewFor] = useState<{ factoryId: number | null; companyId: number | null; dateFrom?: string } | null>(null);
  // після «Перевести» (TransferModal) — одразу модалка нової умови на нову фабрику з дати переведення
  useEffect(() => {
    const h = (e: Event) => { const d = (e as CustomEvent<{ workerId: number; factoryId: number; companyId: number | null; dateFrom: string }>).detail; if (d?.workerId === workerId) setNewFor({ factoryId: d.factoryId, companyId: d.companyId, dateFrom: d.dateFrom }); };
    window.addEventListener(GENERATE_CONTRACT_EVENT, h);
    return () => window.removeEventListener(GENERATE_CONTRACT_EVENT, h);
  }, [workerId]);
  const [importOpen, setImportOpen] = useState(false); // скан уже підписаної умови (бекфіл, 10.09.2026)
  const [importStdOpen, setImportStdOpen] = useState(false); // скани підписаного сталого пакета (весь або подокументно, 02.10.2026)
  const [annexFor, setAnnexFor] = useState<number | null>(null); // аннекс на продовження (з задачі «кінець умови»: ?open=annex:<contractId>)
  const [archiveOpen, setArchiveOpen] = useState(false);
  // deep-link з задачі («Як вирішити» → Згенерувати умову): /workers/:id?open=generate:<factoryId>
  useEffect(() => {
    const o = new URLSearchParams(window.location.search).get("open") ?? "";
    const m = o.match(/^generate:(\d+)$/);
    if (m) setNewFor({ factoryId: Number(m[1]) || null, companyId: null });
    const a = o.match(/^annex:(\d+)$/);
    if (a) setAnnexFor(Number(a[1]));
  }, []);
  const inv = () => qc.invalidateQueries({ queryKey: ["worker-contracts", workerId] });

  const today = new Date().toLocaleDateString("sv-SE");
  const current = contracts.filter(c => isCurrentContract(c, today));
  const archive = contracts.filter(c => !isCurrentContract(c, today));
  // архів (#68): подієві документи — під свою умову, якщо вона теж в архіві; решта — окремими рядками, як були
  const archiveGroups = (() => {
    const roots = new Map<number, { root: ContractSummary; docs: ContractSummary[] }>();
    const isChild = (c: ContractSummary) => { const p = contractParentId(c); const parent = p ? archive.find(x => x.id === p) : undefined; return !!parent && !contractParentId(parent); };
    for (const c of archive) if (!isChild(c)) roots.set(c.id, { root: c, docs: [] });
    for (const c of archive) if (isChild(c)) roots.get(contractParentId(c)!)!.docs.push(c);
    return [...roots.values()];
  })();
  const standard = current.filter(c => c.factoryId == null);
  // підписані сталі пакети з фірмою — модалка генерації звіряє з фірмою обраної умови (26.10.2026)
  const standardSigned = standard.filter(c => c.status === "worker_signed" || c.status === "signed").map(c => ({ companyId: c.companyId, dateTo: c.dateTo }));
  const byFactory = new Map<number, ContractSummary[]>();
  for (const c of current) if (c.factoryId != null) { const arr = byFactory.get(c.factoryId) ?? []; arr.push(c); byFactory.set(c.factoryId, arr); }

  // Роботодавці працівника: основна фабрика (фірма — з профілю) + активні додаткові
  const employers: EmployerRef[] = [];
  if (factoryId != null) {
    const f = factories.find(x => x.id === factoryId);
    const cid = f?.multiFirm ? (profile?.companyId ?? null) : (f?.companyId ?? profile?.companyId ?? null);
    employers.push({ factoryId, factoryName: f?.name ?? profile?.factoryName ?? `#${factoryId}`, companyId: cid, companyName: companies.find(c => c.id === cid)?.name ?? null, primary: true });
  }
  for (const r of extraFactories) {
    const inactive = (r.validFrom && r.validFrom > today) || (r.validTo && r.validTo < today);
    if (inactive || employers.some(e => e.factoryId === r.factoryId)) continue;
    employers.push({ factoryId: r.factoryId, factoryName: r.factoryName ?? `#${r.factoryId}`, companyId: r.companyId, companyName: r.companyName, primary: false });
  }
  const factoryIdsShown = new Set<number>([...employers.map(e => e.factoryId), ...byFactory.keys()]);
  const inProgressCount = current.filter(c => CONTRACT_IN_PROGRESS.has(c.status)).length;
  const signedCount = current.filter(c => c.status === "signed").length;
  const summary = [`${t("чинних")} ${signedCount}`, inProgressCount ? `${t("в роботі")} ${inProgressCount}` : null, archive.length ? `${t("архів")} ${archive.length}` : null].filter(Boolean).join(" · ");

  const openNew = (fid: number | null, cid: number | null) => setNewFor({ factoryId: fid, companyId: cid });
  const employerOf = (fid: number) => employers.find(e => e.factoryId === fid);

  return (
    <>
      <Section icon={FileSignature} title={t("Умови (Umowa)")} summary={summary}
        action={<>
          <WorkerQuestionnaire workerId={workerId} />
          <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setImportOpen(true)} title={t("Умова, підписана поза системою: скан PDF одразу як чинна")}><Upload className="h-3.5 w-3.5" /> {t("Завантажити підписану")}</Button>
          <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => openNew(suggestedFactoryId ?? factoryId, null)}><Plus className="h-3.5 w-3.5" /> {t("Згенерувати документи")}</Button>
        </>}>
        {isLoading ? <div className="px-5 py-3"><Spinner /></div> : (
          <div className="divide-y divide-slate-100">
            <AptLimitBlock workerId={workerId} place="top" />
            {/* Сталий пакет — один рядок «підписаний / ні», деталі за розгортанням (підписується раз, спільний) */}
            <StandardPackageRow workerId={workerId} list={standard} onSaved={inv} onGenerate={() => openNew(null, null)} onImport={() => setImportStdOpen(true)} />
            {[...factoryIdsShown].map(fid => {
              const list = byFactory.get(fid) ?? [];
              const emp = employerOf(fid);
              const f = factories.find(x => x.id === fid);
              const companyName = emp?.companyName ?? list[0]?.companyName ?? null;
              return (
                <ContractChain key={fid} workerId={workerId}
                  title={f?.name ?? list[0]?.factoryName ?? `#${fid}`} companyName={companyName}
                  badge={emp?.primary ? t("основна") : emp ? t("додаткова") : t("не в списку фабрик")}
                  list={list} onSaved={inv}
                  emptyText={t("немає чинної умови")} emptyTone="warn"
                  onGenerate={() => openNew(fid, emp?.companyId ?? null)} />
              );
            })}
            {contracts.length === 0 && employers.length === 0 && (
              <div className="px-5 py-3 text-sm text-slate-400">{t("Документів ще немає.")}</div>
            )}
            <AptLimitBlock workerId={workerId} place="bottom" />
            {archive.length > 0 && (
              <div>
                <button type="button" onClick={() => setArchiveOpen(o => !o)} className="flex w-full items-center gap-1.5 px-5 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-400 hover:bg-slate-50">
                  {archiveOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  {t("Архів")} <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold normal-case text-slate-500">{archive.length}</span>
                  <span className="font-normal normal-case tracking-normal">· {t("скасовані, замінені, прострочені")}</span>
                </button>
                {archiveOpen && (
                  <div className="divide-y divide-slate-50 border-t border-slate-100 bg-slate-50/40">
                    {archiveGroups.map(g => g.docs.length
                      ? <ArchiveGroup key={g.root.id} root={g.root} docs={g.docs} workerId={workerId} onSaved={inv} />
                      : <ContractRow key={g.root.id} c={g.root} workerId={workerId} onSaved={inv} archived showTarget />)}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Section>
      {annexFor != null && <AnnexModal contractId={annexFor} workerId={workerId} current={contracts.find(c => c.id === annexFor) ?? null} onClose={() => setAnnexFor(null)} onSaved={() => { inv(); setAnnexFor(null); }} />}
      {importStdOpen && (
        <ImportStandardPackageModal workerId={workerId} companies={companies.filter(c => c.employsWorkers !== false)} defaultCompanyId={employers[0]?.companyId ?? profile?.companyId ?? null}
          onClose={() => setImportStdOpen(false)} onSaved={() => { inv(); setImportStdOpen(false); }} />
      )}
      {importOpen && (
        <ImportSignedContractModal workerId={workerId} factories={factories} companies={companies} employers={employers}
          defaultFactoryId={suggestedFactoryId ?? factoryId} onClose={() => setImportOpen(false)} onSaved={() => { inv(); setImportOpen(false); }} />
      )}
      {newFor && (
        <GenerateDocumentsModal workerId={workerId} defaultFactoryId={newFor.factoryId} defaultCompanyId={newFor.companyId} defaultDateFrom={newFor.dateFrom}
          factories={factories} employers={employers}
          standardSigned={standardSigned}
          onClose={() => setNewFor(null)} onSaved={() => { inv(); setNewFor(null); }} />
      )}
    </>
  );
}

// Стандартний пакет (ZUS/PIT/PPK/BHP/wniosek) підписується за раз — тому один
// рядок: підписаний чи ні, коли, скільки документів; повні рядки з чипами і
// файлами — лише за розгортанням (зауваження власника 05.09.2026).
function StandardPackageRow({ workerId, list, onSaved, onGenerate, onImport }: { workerId: number; list: ContractSummary[]; onSaved: () => void; onGenerate: () => void; onImport: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const main = list.find(c => c.status === "signed") ?? list.find(c => c.status === "worker_signed") ?? [...list].sort((a, b) => b.id - a.id)[0] ?? null;
  const st = main ? (CONTRACT_STATUS[main.status] ?? CONTRACT_STATUS.draft!) : null;
  // пакети кількох фірм-роботодавців (26.10.2026) — згорнуто по рядку на фірму, а не лише «головний»
  const signedList = list.filter(c => c.status === "signed" || c.status === "worker_signed");
  const multiCompany = new Set(list.map(c => c.companyId)).size > 1;
  const summary = multiCompany && signedList.length > 1 ? signedList.map(c =>
    `${c.companyName ?? "—"}: ${c.signedAt ? `${t("підписано")} ${fmtDocDate(c.signedAt.slice(0, 10))}` : t((CONTRACT_STATUS[c.status] ?? CONTRACT_STATUS.draft!).label)}, ${c.dateTo ? `${t("дійсний до")} ${fmtDocDate(c.dateTo)}` : t("безстроково")}, ${c.files.length} ${t("док.")}`,
  ).join(" · ") : main ? [
    main.signedAt ? `${t("підписано")} ${fmtDocDate(main.signedAt.slice(0, 10))}` : main.sentAt ? `${t("надіслано")} ${fmtDocDate(main.sentAt.slice(0, 10))}` : main.generatedAt ? `${t("згенеровано")} ${fmtDocDate(main.generatedAt.slice(0, 10))}` : null,
    main.status === "signed" || main.status === "worker_signed" ? (main.dateTo ? `${t("дійсний до")} ${fmtDocDate(main.dateTo)}` : t("безстроково")) : null,
    `${main.files.length} ${t("док.")}`,
    list.length > 1 ? t("ще {n} у роботі", { n: list.length - 1 }) : null,
  ].filter(Boolean).join(" · ") : null;
  return (
    <div className="bg-slate-50/50 px-5 py-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <button type="button" onClick={() => main && setOpen(o => !o)} className={`flex items-center gap-1.5 text-left ${main ? "" : "cursor-default"}`}>
          {main ? (open ? <ChevronDown className="h-3.5 w-3.5 text-slate-400" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-400" />) : <FileText className="h-4 w-4 text-slate-400" />}
          <span className="font-semibold text-slate-600">{t("Стандартний пакет")}</span>
        </button>
        <span className="text-xs text-slate-400">ZUS · PIT · PPK · BHP · wniosek</span>
        {st && main && <Badge color={st.color}>{t(st.label)}</Badge>}
        {summary && <span className="text-xs text-slate-500">{summary}</span>}
        <span className="ml-auto flex flex-wrap items-center gap-2 text-xs text-slate-400">
          {!main && <>
            {t("ще не підписаний — додається до першої умови")}
            <button type="button" onClick={onGenerate} className="rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200">{t("Згенерувати")}</button>
          </>}
          {/* скани підписаного поза системою пакета — весь або подокументно (02.10.2026) */}
          <button type="button" onClick={onImport} title={t("Скани вже підписаного сталого пакета: весь пакет одним файлом або кожен документ окремо")}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">
            <Upload className="h-3 w-3" /> {t("Завантажити підписаний")}
          </button>
        </span>
      </div>
      {open && main && (
        <div className="mt-2 space-y-2">
          {[...list].sort((a, b) => (a.status === "signed" ? -1 : b.status === "signed" ? 1 : b.id - a.id)).map(c => <ContractRow key={c.id} c={c} workerId={workerId} onSaved={onSaved} showTarget={multiCompany} />)}
        </div>
      )}
    </div>
  );
}

// Картка одного роботодавця: шапка «фабрика · фірма» +
// рядки чинних умов. Підписана чинна + нова версія в роботі — обидві в тій самій
// картці (нова позначена «нова версія»).
// Повернення звільненого з профілю. Фабрика обирається явно: якщо людину звільнили з основної,
// а нову вже додали як «додаткову» (worker_factories), саме вона пропонується типово — інакше
// стара фабрика мовчки лишалась основною (Nina Hryhorian 29.10.2026). Сервер прибирає обраний
// рядок додаткової, щоб основна й додаткова не збігались.
function RestoreWorkerModal({ worker, factories, loading, onClose, onRestore }: {
  worker: { id: number; fullName: string; factoryId: number | null; doNotHire?: boolean; doNotHireReason?: string | null };
  factories: Factory[]; loading: boolean; onClose: () => void; onRestore: (factoryId: number | null, force: boolean, mistaken: boolean) => void;
}) {
  const t = useT();
  const [kind, setKind] = useState<RestoreKind | null>(null); // новий найм / звільнили помилково — питаємо щоразу (#19)
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  const { data: extra = [], isLoading } = useQuery<WorkerFactory[]>({ queryKey: ["worker-factories", worker.id], queryFn: () => get(`/workers/${worker.id}/factories`) });
  const live = extra.filter(r => !r.validTo || r.validTo >= today);
  const suggested = live.find(r => (!r.validFrom || r.validFrom <= today) && !r.validTo) ?? live[0] ?? null;
  const [factoryId, setFactoryId] = useState<string>("");
  useEffect(() => { if (!isLoading) setFactoryId(String(suggested?.factoryId ?? worker.factoryId ?? "")); }, [isLoading, suggested?.factoryId, worker.factoryId]);
  const oldName = factories.find(f => f.id === worker.factoryId)?.name ?? null;
  const sorted = [...factories].sort((a, b) => a.name.localeCompare(b.name, "pl"));
  return (
    <Modal open onClose={onClose} title={worker.doNotHire ? t("Людина в чорному списку. Повернути?") : t("Відновити працівника?")}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">
          {worker.doNotHire ? `${worker.doNotHireReason ?? t("без причини")}. ${t("Прапорець буде знято, профіль знову стане активним.")}` : t("Профіль знову стане активним, історія і документи збережуться.")}
        </p>
        <div>
          <Label>{t("Основна фабрика після повернення")}</Label>
          <Select value={factoryId} onChange={e => setFactoryId(e.target.value)} disabled={isLoading}>
            <option value="">—</option>
            {sorted.map(f => <option key={f.id} value={f.id}>{f.name}{f.id === worker.factoryId ? ` · ${t("була основною")}` : live.some(r => r.factoryId === f.id) ? ` · ${t("додаткова")}` : ""}</option>)}
          </Select>
          {suggested && suggested.factoryId !== worker.factoryId && (
            <p className="mt-1 text-xs text-slate-500">{t("Звільнено з {old}; у профілі вже є додаткова фабрика — пропонуємо її основною.", { old: oldName ?? "—" })}</p>
          )}
        </div>
        <RestoreKindChoice value={kind} onChange={setKind} />
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button variant={worker.doNotHire ? "danger" : "primary"} loading={loading} disabled={isLoading || !kind} onClick={() => onRestore(factoryId ? Number(factoryId) : null, !!worker.doNotHire, kind === "mistaken")}>
            <UserCheck className="h-4 w-4" /> {worker.doNotHire ? t("Повернути") : t("Відновити")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// Скан уже підписаної умови → POST /workers/:id/contracts/import (одразу signed, чинна для
// осі «умова»). Для старих умов, підписаних до запуску модуля; нові — через генерацію.
function ImportSignedContractModal({ workerId, factories, companies, employers, defaultFactoryId, onClose, onSaved }: {
  workerId: number; factories: Factory[]; companies: Company[]; employers: EmployerRef[]; defaultFactoryId: number | null; onClose: () => void; onSaved: () => void;
}) {
  const t = useT();
  const workerFired = useQueryClient().getQueryData<{ isActive?: boolean }>(["worker", String(workerId)])?.isActive === false; // #83
  const [factoryId, setFactoryId] = useState<string>(defaultFactoryId != null ? String(defaultFactoryId) : "");
  const defaultCompany = employers.find(e => String(e.factoryId) === (defaultFactoryId != null ? String(defaultFactoryId) : ""))?.companyId ?? null;
  const [companyId, setCompanyId] = useState<string>(defaultCompany != null ? String(defaultCompany) : "");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [signedAt, setSignedAt] = useState("");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [duplicate, setDuplicate] = useState<string | null>(null); // 409: така умова вже є з файлом — створити окрему лише свідомо
  // фабрика змінилась → підставити її фірму (мультифірмова — лишити вибір людині)
  const pickFactory = (v: string) => {
    setFactoryId(v);
    const emp = employers.find(e => String(e.factoryId) === v);
    const f = factories.find(x => String(x.id) === v);
    const cid = emp?.companyId ?? (f && !f.multiFirm ? f.companyId ?? null : null);
    setCompanyId(cid != null ? String(cid) : ""); // невідома фірма → очистити, не успадковувати від попередньої фабрики
  };
  const [blank, setBlank] = useState<string | null>(null); // 409: у PDF білі сторінки — завантажити лише свідомо
  const save = useMutation({
    mutationFn: async ({ force, allowBlank }: { force?: boolean; allowBlank?: boolean }) => {
      if (!file) throw new Error(t("Оберіть PDF-файл підписаної умови"));
      if (!factoryId) throw new Error(t("Вкажіть фабрику умови"));
      if (!companyId) throw new Error(t("Вкажіть нашу фірму в умові"));
      if (!dateFrom) throw new Error(t("Вкажіть дату початку умови"));
      const fd = new FormData();
      fd.append("file", file); fd.append("factoryId", factoryId); fd.append("companyId", companyId);
      fd.append("dateFrom", dateFrom); if (dateTo) fd.append("dateTo", dateTo); if (signedAt) fd.append("signedAt", signedAt); if (note.trim()) fd.append("note", note.trim());
      if (force) fd.append("force", "1");
      if (allowBlank) fd.append("allowBlank", "1");
      return upload<{ attachedTo?: number }>(`/workers/${workerId}/contracts/import`, fd);
    },
    onSuccess: (r) => { toast.success(r?.attachedTo ? t("Скан прикріплено до наявної умови №{id}", { id: r.attachedTo }) : t("Умову додано як підписану")); onSaved(); },
    onError: (e: any) => {
      if (e?.status === 409 && e?.data?.code === "duplicate") setDuplicate(e.message);
      else if (e?.status === 409 && e?.data?.code === "blankPages") setBlank(e.message);
      else toast.error(e.message);
    },
  });
  const sortedFactories = [...factories].sort((a, b) => (employers.some(e => e.factoryId === b.id) ? 1 : 0) - (employers.some(e => e.factoryId === a.id) ? 1 : 0) || a.name.localeCompare(b.name, "pl"));
  return (
    <Modal open onClose={onClose} title={t("Підписана умова (скан)")}>
      <div className="space-y-3">
        <p className="text-xs text-slate-500">{t("Для умов, підписаних поза системою. Файл стає чинною умовою одразу, без ланцюжка підпису.")}</p>
        {workerFired && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            ⚠ {t("Працівник звільнений. Умова збережеться в історії, але людина не стане працюючою, а виповідзення на такій умові не ставиться. Якщо людина працює — спершу «Відновити» в шапці профілю.")}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div><Label>{t("Фабрика")}</Label>
            <Select value={factoryId} onChange={e => pickFactory(e.target.value)}>
              <option value="">—</option>
              {sortedFactories.map(f => <option key={f.id} value={f.id}>{f.name}{employers.some(e => e.factoryId === f.id) ? ` · ${t("роботодавець")}` : ""}</option>)}
            </Select>
          </div>
          <div><Label>{t("Фірма")}</Label>
            <Select value={companyId} onChange={e => setCompanyId(e.target.value)}>
              <option value="">—</option>
              {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          <div><Label>{t("Початок")}</Label><Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} /></div>
          <div><Label>{t("Кінець")} <span className="font-normal text-slate-400">({t("порожньо = безстрокова")})</span></Label><Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} /></div>
          <div><Label>{t("Дата підпису")} <span className="font-normal text-slate-400">({t("порожньо = дата початку")})</span></Label><Input type="date" value={signedAt} onChange={e => setSignedAt(e.target.value)} /></div>
          <div><Label>{t("Файл PDF")}</Label><input type="file" accept="application/pdf,.pdf" onChange={e => setFile(e.target.files?.[0] ?? null)} className="block w-full text-xs text-slate-600" /></div>
        </div>
        <div><Label>{t("Нотатка")}</Label><Input value={note} onChange={e => setNote(e.target.value)} placeholder={t("напр. звідки скан")} /></div>
        {duplicate && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            <div>{duplicate}</div>
            <button type="button" className="mt-1 font-medium underline" onClick={() => save.mutate({ force: true, allowBlank: !!blank })} disabled={save.isPending}>{t("Усе одно створити окрему умову")}</button>
          </div>
        )}
        {blank && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            <div>{blank}</div>
            <button type="button" className="mt-1 font-medium underline" onClick={() => { setDuplicate(null); save.mutate({ allowBlank: true }); }} disabled={save.isPending}>{t("Усе одно завантажити цей файл")}</button>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button onClick={() => { setDuplicate(null); setBlank(null); save.mutate({}); }} disabled={save.isPending}>{save.isPending ? <Spinner /> : t("Завантажити")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// Скани ВЖЕ підписаного сталого пакета → POST /workers/:id/standard-package/import
// (запит власника 02.10.2026). Два режими: весь пакет одним файлом (або кількома без
// типів) чи окремі документи — кожен файл тегається шаблоном з бібліотеки (ZUS, PIT,
// PPK, BHP, wniosek…), щоб у рядку пакета було видно, що саме є. Файли лягають у
// чинний підписаний сталий пакет; нема — створюється новий одразу signed.
function ImportStandardPackageModal({ workerId, companies, defaultCompanyId, onClose, onSaved }: { workerId: number; companies: Company[]; defaultCompanyId: number | null; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [mode, setMode] = useState<"whole" | "separate">("whole");
  // пакет — по фірмі-роботодавцю (26.10.2026): комплект іншої фірми — окремий рядок, не заміна
  const [companyId, setCompanyId] = useState<string>(defaultCompanyId != null ? String(defaultCompanyId) : "");
  const [signedAt, setSignedAt] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<{ uid: number; file: File; templateId: string }[]>([]);
  const seq = useRef(0); // стабільний key рядка — індекс зсувається при «Прибрати» і перемонтовує селекти (ревʼю agy)
  const { data: allTemplates = [] } = useQuery<{ id: number; kind: string; title: string; isActive: boolean }[]>({
    queryKey: ["document-templates-all"], queryFn: () => get("/document-templates"),
  });
  const { data: autoSet = [] } = useQuery<DocSetItem[]>({
    queryKey: ["document-set", workerId, "standard"], queryFn: () => get(`/workers/${workerId}/document-set`),
  });
  // умова й подієві документи — не частина пакета (бекенд їх і так відхилить)
  const notPackage = new Set(["umowa", "regulamin", "andros_extra", "sprzatanie_umowa", "swiadectwo", "zaswiadczenie", "wypowiedzenie", "aneks", "aneks_stawka", "zcna"]);
  const autoIds = new Set(autoSet.map(x => x.id));
  const candidates = allTemplates.filter(tp => tp.isActive && !notPackage.has(tp.kind))
    .sort((a, b) => (autoIds.has(b.id) ? 1 : 0) - (autoIds.has(a.id) ? 1 : 0) || a.title.localeCompare(b.title, "pl"));
  const addFiles = (list: FileList | null) => {
    if (!list) return;
    // FileList «живий» — читаємо одразу, бо input.value="" нижче спорожнить його до запуску updater-а
    const picked = Array.from(list).map(file => ({ uid: ++seq.current, file, templateId: "" }));
    setRows(r => [...r, ...picked]);
  };
  const save = useMutation({
    mutationFn: async () => {
      if (!rows.length) throw new Error(t("Оберіть PDF-файли"));
      if (mode === "separate" && rows.some(r => !r.templateId)) throw new Error(t("Вкажіть тип для кожного документа"));
      if (!companyId) throw new Error(t("Вкажіть фірму пакета"));
      const fd = new FormData();
      fd.append("companyId", companyId);
      for (const r of rows) fd.append("files", r.file);
      const items = rows.map(r => mode === "separate"
        ? (r.templateId === "other" ? { templateId: null, title: r.file.name.replace(/\.pdf$/i, "") } : { templateId: Number(r.templateId) })
        : { templateId: null, title: rows.length === 1 ? "Pakiet standardowy (skan podpisany)" : `Pakiet standardowy — ${r.file.name.replace(/\.pdf$/i, "")}` });
      fd.append("items", JSON.stringify(items));
      if (signedAt) fd.append("signedAt", signedAt); if (dateTo) fd.append("dateTo", dateTo); if (note.trim()) fd.append("note", note.trim());
      return upload<{ created: boolean; added: number; replaced: number }>(`/workers/${workerId}/standard-package/import`, fd);
    },
    onSuccess: r => {
      toast.success((r.created ? t("Сталий пакет додано як підписаний") : t("Файли додано до сталого пакета")) + (r.replaced ? ` · ${t("замінено")} ${r.replaced}` : ""));
      onSaved();
    },
    onError: (e: any) => toast.error(e.message),
  });
  // сегментований перемикач без hex/темних заливок — у дарку шкала slate перемаплюється сама
  const modeBtn = (m: "whole" | "separate", label: string) => (
    <button type="button" onClick={() => setMode(m)}
      className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${mode === m ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200" : "text-slate-500 hover:text-slate-800"}`}>{label}</button>
  );
  return (
    <Modal open onClose={onClose} title={t("Підписаний сталий пакет (скан)")}>
      <div className="space-y-3">
        <p className="text-xs text-slate-500">{t("Для пакетів, підписаних поза системою. Файли одразу стають частиною чинного сталого пакета цієї фірми; якщо його ще нема — створюється підписаний.")}</p>
        <div className="inline-flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5">{modeBtn("whole", t("Весь пакет одним файлом"))}{modeBtn("separate", t("Окремі документи"))}</div>
        <div>
          <Label>{t("Фірма пакета")} <span className="font-normal text-slate-400">({t("oświadczenia ZUS/PIT — по фірмі-роботодавцю")})</span></Label>
          <Select value={companyId} onChange={e => setCompanyId(e.target.value)}>
            <option value="">— {t("Фірма")} —</option>
            {companies.map(c => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><Label>{t("Дата підпису")} <span className="font-normal text-slate-400">({t("порожньо = сьогодні")})</span></Label><Input type="date" value={signedAt} onChange={e => setSignedAt(e.target.value)} /></div>
          <div><Label>{t("Дійсний до")} <span className="font-normal text-slate-400">({t("порожньо = безстроково")})</span></Label><Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} /></div>
        </div>
        <div>
          <Label>{t("Файли PDF")}</Label>
          <input type="file" accept="application/pdf,.pdf" multiple onChange={e => { addFiles(e.target.files); e.target.value = ""; }} className="block w-full text-xs text-slate-600" />
          {rows.length === 0 && <div className="mt-1 text-xs text-slate-400">{t("Файлів ще немає")}</div>}
          {rows.length > 0 && (
            <div className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {rows.map((r, i) => (
                <div key={r.uid} className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-sm">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1 truncate text-xs text-slate-700" title={r.file.name}>{r.file.name}</span>
                  {mode === "separate" && (
                    <Select value={r.templateId} onChange={e => setRows(rs => rs.map((x, j) => j === i ? { ...x, templateId: e.target.value } : x))} className="w-56 text-xs">
                      <option value="">— {t("Тип документа")} —</option>
                      {candidates.map(tp => <option key={tp.id} value={tp.id}>{tp.title}{autoIds.has(tp.id) ? ` · ${t("автокомплект")}` : ""}</option>)}
                      <option value="other">{t("інший документ (назва з файлу)")}</option>
                    </Select>
                  )}
                  <button type="button" onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} title={t("Прибрати")} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-rose-600"><XCircle className="h-4 w-4" /></button>
                </div>
              ))}
            </div>
          )}
          {mode === "separate" && <p className="mt-1 text-[11px] text-slate-400">{t("Повторний скан документа того самого типу замінить попередній (лише в імпортованому пакеті).")}</p>}
        </div>
        <div><Label>{t("Нотатка")}</Label><Input value={note} onChange={e => setNote(e.target.value)} placeholder={t("напр. звідки скан")} /></div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || rows.length === 0}>{save.isPending ? <Spinner /> : t("Завантажити")}</Button>
        </div>
      </div>
    </Modal>
  );
}

function ContractChain({ workerId, title, subtitle, companyName, badge, list, muted, emptyText, emptyTone, onGenerate, onSaved }: {
  workerId: number; title: string; subtitle?: string; companyName?: string | null; badge?: string;
  list: ContractSummary[]; muted?: boolean; emptyText: string; emptyTone?: "warn"; onGenerate: () => void; onSaved: () => void;
}) {
  const t = useT();
  const [showOlder, setShowOlder] = useState(false);
  // картка умови (21.12.2026): її документи (wypowiedzenie, zaświadczenie, аннекс) — під нею, а не окремими рядками
  // ланцюжок глибший за один рівень (умова ← аннекс ← документ до аннексу) — усе під верхньою умовою
  const byId = new Map(list.map(c => [c.id, c]));
  const topOf = (c: ContractSummary): ContractSummary => {
    let cur = c;
    for (let i = 0; i < 10; i++) { const p = contractParentId(cur); const parent = p != null ? byId.get(p) : undefined; if (!parent || parent.id === c.id) break; cur = parent; }
    return cur;
  };
  const childrenOf = new Map<number, ContractSummary[]>();
  for (const c of list) { const top = topOf(c); if (top.id !== c.id) childrenOf.set(top.id, [...(childrenOf.get(top.id) ?? []), c]); }
  const roots = list.filter(c => topOf(c).id === c.id);
  const signed = roots.filter(c => c.status === "signed");
  const rest = roots.filter(c => c.status !== "signed").sort((a, b) => b.id - a.id);
  // є підписана чинна + кілька версій у роботі — показуємо лише найновішу, решту за кліком
  const olderHidden = signed.length > 0 && !showOlder ? rest.slice(1) : [];
  const ordered = [...signed, ...(olderHidden.length ? rest.slice(0, 1) : rest)];
  const empty = list.length === 0;
  return (
    <div className={`px-5 py-3 ${muted ? "bg-slate-50/50" : ""}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {muted ? <FileText className="h-4 w-4 shrink-0 text-slate-400" /> : <FactoryIcon className="h-4 w-4 shrink-0 text-slate-400" />}
        <span className={`text-sm font-semibold ${muted ? "text-slate-600" : "text-slate-800"}`}>{title}</span>
        {companyName && <Badge color="blue">{companyName}</Badge>}
        {badge && <span className="text-xs text-slate-400">{badge}</span>}
        {subtitle && <span className="text-xs text-slate-400">{subtitle}</span>}
        {empty && (
          <span className={`ml-auto flex items-center gap-2 text-xs ${emptyTone === "warn" ? "text-amber-600" : "text-slate-400"}`}>
            {emptyTone === "warn" && <AlertTriangle className="h-3.5 w-3.5" />}
            {emptyText}
            <button type="button" onClick={onGenerate} className="rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200">{t("Згенерувати")}</button>
          </span>
        )}
      </div>
      {!empty && (
        <div className="mt-2 space-y-2">
          {ordered.map(c => (
            <Fragment key={c.id}>
              <ContractRow c={c} workerId={workerId} onSaved={onSaved} newVersion={signed.length > 0 && c.status !== "signed"} />
              {(childrenOf.get(c.id) ?? []).length > 0 && (
                <div className="ml-5 space-y-2 border-l-2 border-slate-100 pl-3">
                  {childrenOf.get(c.id)!.map(d => <ContractRow key={d.id} c={d} workerId={workerId} onSaved={onSaved} />)}
                </div>
              )}
              {c.factoryId != null && (c.status === "signed" || c.status === "worker_signed") && c.dateFrom && !EVENT_DOC_ROOT(c) && (
                <ContractSvodni workerId={workerId} contract={c} siblings={roots.filter(x => x.id !== c.id && (x.status === "signed" || x.status === "worker_signed"))} />
              )}
            </Fragment>
          ))}
          {olderHidden.length > 0 && (
            <button type="button" onClick={() => setShowOlder(true)} className="text-xs text-slate-500 hover:text-slate-700 hover:underline">
              {t("ще {n} у роботі", { n: olderHidden.length })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// Один рядок умови: статус · період (або «дати не вказані · вказати») · дії;
// нижче — підписи і документи пакета (чипи), «файли» розгортає перегляд/скачати/
// друк/надіслати. В архіві той самий рядок компактніший і з назвою фабрики.
// Короткі назви документів пакета: «Umowa — APT (дефолт ES)» → «Umowa», «Regulamin — ES» → «Regulamin»
const contractDocNames = (c: ContractSummary): string[] => [...new Set((c.files ?? []).map(f => f.title.split(" — ")[0]!.trim()).filter(Boolean))];
// Подієвий документ (wypowiedzenie, zaświadczenie, аннекс) → id умови, до якої його згенеровано
const contractParentId = (c: ContractSummary): number | null => Number(c.data?._forContractId ?? c.data?._extendsContractId ?? 0) || null;
const EVENT_DOC_ROOT = (c: ContractSummary) => contractParentId(c) != null;

// Сводна умови (рішення власника 21.12.2026): рядки сводної цієї людини на фабриці умови за місяці її дії —
// лише подання, сводна ведеться по фабриці. Місяць, який покриває й інша умова тієї ж фабрики, — з позначкою.
const monthOf = (d: string) => d.slice(0, 7);
function ContractSvodni({ workerId, contract: c, siblings }: { workerId: number; contract: ContractSummary; siblings: ContractSummary[] }) {
  const t = useT();
  const me = useMe();
  const allowed = can(me, "svodni");
  const [open, setOpen] = useState(false);
  type Row = { id: number; month: string; factoryId: number | null; factoryLabel: string; hours: number | null; rateNetto: number | null; doWyplaty: number | null; premia: number | null; zaliczka: number | null; kara: number | null };
  const { data: rows = [] } = useQuery<Row[]>({ queryKey: ["worker-svodni", workerId], queryFn: () => get(`/workers/${workerId}/svodni`), enabled: allowed });
  if (!allowed || !c.dateFrom) return null;
  const today = new Date().toLocaleDateString("sv-SE");
  const from = monthOf(c.dateFrom), to = monthOf(c.dateTo && c.dateTo < today ? c.dateTo : today);
  const mine = rows.filter(r => r.factoryId === c.factoryId && r.month >= from && r.month <= to);
  const shared = (m: string) => siblings.some(x => x.dateFrom && monthOf(x.dateFrom) <= m && (!x.dateTo || monthOf(x.dateTo) >= m));
  const hours = mine.reduce((a, r) => a + (r.hours ?? 0), 0);
  const num = (v: number | null | undefined) => v == null || v === 0 ? <span className="text-slate-300">—</span> : <span className="tabular-nums">{Math.round(v * 100) / 100}</span>;
  return (
    <div className="ml-5 rounded-lg border border-slate-100">
      <button type="button" onClick={() => setOpen(o => !o)} className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs text-slate-500 hover:bg-slate-50">
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        <Activity className="h-3.5 w-3.5 text-slate-400" />
        <span className="font-medium text-slate-600">{t("Сводна за час дії умови")}</span>
        <span>· {mine.length ? t("{n} міс., {h} год", { n: mine.length, h: Math.round(hours * 100) / 100 }) : t("рядків немає")}</span>
      </button>
      {open && mine.length > 0 && (
        <div className="overflow-x-auto border-t border-slate-100">
          <table className="w-full min-w-120 text-xs">
            <thead className="bg-slate-50 text-left uppercase text-slate-400">
              <tr><th className="px-3 py-1.5">{t("Місяць")}</th><th className="px-3 py-1.5 text-right">{t("Год")}</th><th className="px-3 py-1.5 text-right">{t("Ставка")}</th><th className="px-3 py-1.5 text-right">{t("До виплати")}</th><th className="px-3 py-1.5 text-right">Premia</th><th className="px-3 py-1.5 text-right">Zaliczka</th><th className="px-3 py-1.5 text-right">Kara</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {mine.map(r => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap px-3 py-1 font-medium text-slate-700">{r.month}{shared(r.month) && <span className="ml-1.5 rounded bg-amber-50 px-1 text-[10px] font-normal text-amber-700" title={t("Цей місяць покриває й інша умова на цій фабриці — рядок сводної один на фабрику")}>{t("спільний з іншою умовою")}</span>}</td>
                  <td className="px-3 py-1 text-right text-slate-600">{num(r.hours)}</td>
                  <td className="px-3 py-1 text-right text-slate-600">{num(r.rateNetto)}</td>
                  <td className="px-3 py-1 text-right font-medium text-emerald-700">{num(r.doWyplaty)}</td>
                  <td className="px-3 py-1 text-right text-slate-600">{num(r.premia)}</td>
                  <td className="px-3 py-1 text-right text-slate-600">{num(r.zaliczka)}</td>
                  <td className="px-3 py-1 text-right text-slate-600">{num(r.kara)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Архів (#68): документи одного періоду роботи — умова та її wypowiedzenie / zaświadczenie / аннекс — одним
// рядком «фабрика · період» зі списком документів; розгортається в ті самі рядки, що й раніше.
function ArchiveGroup({ root, docs, workerId, onSaved }: { root: ContractSummary; docs: ContractSummary[]; workerId: number; onSaved: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const all = [root, ...docs];
  return (
    <div>
      <button type="button" onClick={() => setOpen(o => !o)} className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-5 py-2 text-left text-sm hover:bg-slate-50">
        {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
        <span className="font-medium text-slate-700">{root.factoryId == null ? t("Стандартний пакет") : (root.factoryName ?? `#${root.factoryId}`)}{root.companyName ? ` · ${root.companyName}` : ""}</span>
        {fmtPeriod(root) && <span className="tabular-nums text-slate-600">{fmtPeriod(root)}</span>}
        <span className="flex flex-wrap items-center gap-1">
          {all.map(c => {
            const st = CONTRACT_STATUS[c.status] ?? CONTRACT_STATUS.draft!;
            return <span key={c.id} className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-xs text-slate-600" title={t(st.label)}>{contractDocNames(c).join(" + ") || `#${c.id}`}</span>;
          })}
        </span>
        <span className="ml-auto text-xs text-slate-400">{t("документів: {n}", { n: all.length })}</span>
      </button>
      {open && (
        <div className="divide-y divide-slate-50 border-l-2 border-slate-200 pl-3">
          {all.map(c => <ContractRow key={c.id} c={c} workerId={workerId} onSaved={onSaved} archived showTarget />)}
        </div>
      )}
    </div>
  );
}

function ContractRow({ c, workerId, onSaved, newVersion, archived, showTarget }: {
  c: ContractSummary; workerId: number; onSaved: () => void; newVersion?: boolean; archived?: boolean; showTarget?: boolean;
}) {
  const t = useT();
  const confirm = useConfirm();
  // звільненому «Виповідзення» вже не поставити (сервер: 400 «Працівник уже звільнений», зголошення #10) — кнопку ховаємо
  const cachedWorker = useQueryClient().getQueryData<{ isActive?: boolean; fullName?: string; telegramId?: string | null }>(["worker", String(workerId)]); // ключ профілю — рядковий params.id
  const workerFired = cachedWorker?.isActive === false;
  const [expanded, setExpanded] = useState(false);
  const [editDates, setEditDates] = useState(false);
  const st = CONTRACT_STATUS[c.status] ?? CONTRACT_STATUS.draft!;
  const terminal = ["signed", "cancelled", "superseded", "expired", "declined"].includes(c.status);
  // дати можна дописати/змінити на будь-якому «живому» статусі, включно з підписаною умовою (бекенд: DEAD = declined/cancelled/superseded/expired)
  // В архіві дати правляться лише в ПІДПИСАНОЇ умови (зголошення #25: умова звільненого одразу в архіві, і
  // неправильну дату початку/кінця вже не можна було виправити, хоча сервер це дозволяє); подієві
  // документи архіву (zaświadczenie, аннекс) не чіпаємо — їхня дата зашита в PDF.
  const isEvent = !!(c.data?._forContractId || c.data?._extendsContractId);
  const canEditDates = (!archived || (c.status === "signed" && !isEvent)) && !["cancelled", "superseded", "expired", "declined"].includes(c.status);
  // дата укладення пізніша за початок праці (умови до 10.12.2026 брали день генерації) — правиться олівцем дат
  const concludedLate = canEditDates && !isEvent && !!c.dateFrom && (c.data?.["Data zawarcia umowy"] ?? "") > c.dateFrom;
  const cancelMut = useMutation({ mutationFn: (id: number) => post(`/contracts/${id}/cancel`), onSuccess: () => { onSaved(); toast.success(t("Скасовано")); }, onError: (e: any) => toast.error(e.message) });
  const [annexOpen, setAnnexOpen] = useState(false);
  const [termOpen, setTermOpen] = useState(false); // виповідзення на умові
  const isEventDoc = isEvent;
  const clearTerm = useMutation({ mutationFn: () => del(`/contracts/${c.id}/termination`), onSuccess: () => { onSaved(); toast.success(t("Виповідзення скасовано")); }, onError: (e: any) => toast.error(e.message) });
  // #67: умова підписана обома В СИСТЕМІ (не скан, не подієвий документ) — фірма може зняти свій підпис,
  // виправити дати (вони потраплять і у файл) і підписати знову; підпис працівника лишається
  const canUnsignCompany = !archived && c.status === "signed" && !isEvent && !!c.companySignedAt && !c.data?.imported;
  const unsignCompany = useMutation({
    mutationFn: (id: number) => post(`/contracts/${id}/company-unsign`),
    onSuccess: () => { onSaved(); toast.success(t("Підпис фірми знято — змініть дати й натисніть «Підписати від компанії»")); },
    onError: (e: any) => toast.error(e.message),
  });
  const finalize = useMutation({ mutationFn: (id: number) => post(`/contracts/${id}/finalize`), onSuccess: () => { onSaved(); toast.success(t("Підписано від компанії — пакет завершено")); }, onError: (e: any) => toast.error(e.message) });
  // підписати заново (#43): підписану умову анулюємо й шлемо той самий документ на підпис знову
  const resign = useMutation({
    mutationFn: (id: number) => post<{ notified: boolean; link: string | null }>(`/contracts/${id}/resign`),
    onSuccess: r => { onSaved(); toast.success(r.notified ? t("Попередній підпис анульовано — новий лінк надіслано в Telegram") : t("Попередній підпис анульовано — лінк створено"), { description: !r.notified && r.link ? r.link : undefined }); },
    onError: (e: any) => toast.error(e.message),
  });
  // «Підписати заново» натиснули помилково (#102): поки людина не підписала, попередній підпис і файли можна повернути
  const lastResign = (c.data as { _resigned?: { undoneAt?: string }[] } | null)?._resigned?.at(-1);
  const canUndoResign = ["approved", "sent"].includes(c.status) && !!lastResign && !lastResign.undoneAt;
  const undoResign = useMutation({
    mutationFn: (id: number) => post(`/contracts/${id}/resign-undo`),
    onSuccess: () => { onSaved(); toast.success(t("Попередній підпис повернуто, новий лінк більше не діє")); },
    onError: (e: any) => toast.error(e.message),
  });
  const send = useMutation({
    mutationFn: (id: number) => post<{ notified: boolean; link: string | null; bundledCount: number }>(`/contracts/${id}/send`),
    onSuccess: r => {
      onSaved();
      // bundledCount>0 — разом надіслано й інші sendable пакети цієї людини
      // (одна сесія підписання на весь комплект, не окремі лінки).
      const bundleNote = r.bundledCount > 0 ? ` (${t("разом з {n} іншим пакетом", { n: r.bundledCount })})` : "";
      if (r.notified) toast.success(t("Надіслано працівнику в Telegram") + bundleNote); else linkNotSentToast(r.link, t, bundleNote);
    },
    onError: (e: any) => toast.error(e.message),
  });
  const period = fmtPeriod(c);
  const signLine = [
    c.signedAt ? `${t("працівник підписав")} ${fmtTs(c.signedAt)}` : null,
    c.companySignedAt ? `${t("компанія")} ${fmtTs(c.companySignedAt)}` : null,
    !c.signedAt && c.sentAt ? `${t("надіслано")} ${fmtTs(c.sentAt)}` : null,
    !c.signedAt && !c.sentAt && c.generatedAt ? `${t("згенеровано")} ${fmtTs(c.generatedAt)}` : null,
  ].filter(Boolean).join(" · ");
  const files = c.files ?? [];
  const cls = archived ? "px-5 py-2" : `rounded-lg border px-3 py-2 ${c.status === "signed" ? "border-emerald-200 bg-emerald-50/40" : newVersion ? "border-dashed border-slate-300 bg-white" : "border-slate-200 bg-white"}`;
  return (
    <div className={cls}>
      {annexOpen && <AnnexModal contractId={c.id} workerId={workerId} current={c} onClose={() => setAnnexOpen(false)} onSaved={() => { setAnnexOpen(false); onSaved(); }} />}
      {termOpen && <EndWorkModal worker={{ id: workerId, fullName: cachedWorker?.fullName ?? "", telegramId: cachedWorker?.telegramId ?? null }} contractId={c.id} onClose={() => { setTermOpen(false); onSaved(); }} />}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Badge color={st.color}>{t(st.label)}</Badge>
        {newVersion && <span className="text-xs text-slate-500">{t("нова версія")}</span>}
        {showTarget && <span className="text-xs text-slate-600">{c.factoryId == null ? t("Стандартний пакет") : (c.factoryName ?? `#${c.factoryId}`)}{c.companyName ? ` · ${c.companyName}` : ""}</span>}
        {/* в архіві одразу видно, ЩО це за документ (#68) — раніше лише після «файли» */}
        {archived && contractDocNames(c).length > 0 && <span className="text-xs font-medium text-slate-700">{contractDocNames(c).join(" + ")}</span>}
        {editDates ? (
          <EditContractDates contractId={c.id} apt={c.factoryId != null ? { workerId, factoryId: c.factoryId, companyId: c.companyId ?? null } : undefined} initialFrom={c.dateFrom} initialTo={c.dateTo} initialConcluded={c.data?.["Data zawarcia umowy"] ?? null} signed={c.status === "signed"} canUnsign={canUnsignCompany} onSaved={() => { setEditDates(false); onSaved(); }} onRefresh={onSaved} onCancel={() => setEditDates(false)} />
        ) : period ? (
          <span className="tabular-nums text-slate-700">{period}{canEditDates && <button type="button" onClick={() => setEditDates(true)} className="ml-1 text-xs text-slate-400 hover:text-red-600" title={t("Змінити дати")}><Pencil className="inline h-3 w-3" /></button>}
            {concludedLate && <span className="ml-1.5 text-xs text-rose-600">{t("укладено {d} — пізніше за початок праці", { d: fmtDocDate(c.data!["Data zawarcia umowy"]!) })}</span>}</span>
        ) : archived ? (
          <span className="text-xs text-slate-400">{t("без дат")}</span>
        ) : (
          <span className="text-xs text-slate-400">
            {t("дати не вказані")}
            {canEditDates && <> · <button type="button" onClick={() => setEditDates(true)} className="text-red-600 hover:underline">{t("вказати")}</button></>}
          </span>
        )}
        {c.supersedesId && <span className="text-xs text-slate-400" title={t("Замінює попередній пакет")}>↺ #{c.supersedesId}</span>}
        {c.terminationDate && (
          <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800" title={t("Виповідзення на цій умові: у цю дату умова закриється; якщо це остання умова на фабриці — робота на фабриці закінчиться")}>
            <UserX className="h-3 w-3" /> {t("виповідзення")} {new Date(c.terminationDate + "T00:00:00").toLocaleDateString("uk-UA")} · {c.terminationBy === "company" ? t("від фірми") : t("від працівника")}
            {c.terminationDocId && <span className="text-amber-600">· wypowiedzenie #{c.terminationDocId}</span>}
            {!archived && <button type="button" onClick={async () => { if (await confirm({ title: t("Скасувати виповідзення?"), message: t("Дата зніметься з умови (і з профілю, якщо походила звідси); непідписане wypowiedzenie скасується."), danger: true, confirmText: t("Скасувати виповідзення") })) clearTerm.mutate(); }} className="ml-1 text-amber-700 hover:text-rose-600" title={t("Скасувати виповідзення")}><X className="h-3 w-3" /></button>}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {!archived && c.status === "signed" && c.factoryId != null && (
            <button type="button" onClick={() => setAnnexOpen(true)} className="rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200" title={t("Аннекс на продовження умови — документ одразу на підпис працівнику")}>{t("Аннекс")}</button>
          )}
          {!archived && !workerFired && (c.status === "signed" || c.status === "worker_signed") && c.factoryId != null && !isEventDoc && !c.terminationDate && (
            <button type="button" onClick={() => setTermOpen(true)} className="rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100" title={t("Закінчити роботу за цією умовою: дата останнього дня + ініціатор → wypowiedzenie одразу на підпис; у дату умова закриється")}>{t("Закінчити")}</button>
          )}
          {/* звільненому виповідзення не ставиться — кажемо чому, а не ховаємо кнопку мовчки (зголошення #83) */}
          {!archived && workerFired && c.status === "signed" && c.factoryId != null && !isEventDoc && !c.terminationDate && (
            <span className="rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-500" title={t("Виповідзення ставиться лише працюючій людині. Якщо людина працює на цій фабриці — спершу «Відновити» в шапці профілю.")}>{t("працівник звільнений")}</span>
          )}
          {!archived && ["draft", "pending_approval", "approved"].includes(c.status) && (
            <button onClick={() => { if (!c.dateFrom && !window.confirm(t("Дата початку умови не вказана — надіслати на підпис без дати? Дописати її можна буде пізніше."))) return; send.mutate(c.id); }} disabled={send.isPending} className="rounded-md bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100">{t("Надіслати на підпис")}</button>
          )}
          {/* 11.10.2026: уже надіслано, але ще не підписано — новий лінк тим самим пакетом (без перегенерації; старий лінк гасне) */}
          {!archived && c.status === "sent" && (
            <button onClick={() => send.mutate(c.id)} disabled={send.isPending} className="rounded-md bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100" title={t("Надіслати той самий пакет ще раз: новий лінк у Telegram, попередній перестає діяти")}>{t("Надіслати ще раз")}</button>
          )}
          {!archived && c.status === "worker_signed" && (
            <button onClick={() => finalize.mutate(c.id)} disabled={finalize.isPending} className="rounded-md bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100">{t("Підписати від компанії")}</button>
          )}
          {canUnsignCompany && (
            <button disabled={unsignCompany.isPending}
              onClick={async () => { if (await confirm({ title: t("Зняти підпис фірми?"), message: t("Умова повернеться у стан «підписав працівник»: печатка й підпис фірми зникнуть з файлів, підпис працівника лишиться. Після цього можна змінити дати — вони потраплять у документ — і підписати від компанії ще раз."), confirmText: t("Зняти підпис фірми") })) unsignCompany.mutate(c.id); }}
              className="rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200" title={t("Зняти підпис фірми, щоб виправити дати в документі й підписати знову")}>{t("Зняти підпис фірми")}</button>
          )}
          {canUndoResign && (
            <button disabled={undoResign.isPending}
              onClick={async () => { if (await confirm({ title: t("Повернути попередній підпис?"), message: t("Умова знову стане підписаною, як була до «Підписати заново», з попереднім файлом. Новий лінк на підпис перестане діяти."), confirmText: t("Повернути підпис") })) undoResign.mutate(c.id); }}
              className="rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200" title={t("«Підписати заново» натиснули помилково — повернути попередній підписаний файл")}>{t("Повернути підпис")}</button>
          )}
          {!archived && !c.data?.imported && ["worker_signed", "signed"].includes(c.status) && (
            <button disabled={resign.isPending}
              onClick={async () => { if (await confirm({ title: t("Підписати заново?"), message: t("Поточний підпис (і підпис фірми) анулюється, старий підписаний файл лишається в історії умови. Працівник отримає новий лінк на той самий документ; після його підпису фірма підписує, як і раніше."), danger: true, confirmText: t("Надіслати на новий підпис") })) resign.mutate(c.id); }}
              className="rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100" title={t("Підпис непридатний (крапочки, не та людина) — анулювати й підписати ще раз")}>{t("Підписати заново")}</button>
          )}
          {!archived && !terminal && (
            <button onClick={async () => { if (await confirm({ title: t("Скасувати пакет?"), danger: true, confirmText: t("Скасувати") })) cancelMut.mutate(c.id); }}
              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title={t("Скасувати")}><Ban className="h-3.5 w-3.5" /></button>
          )}
          <button onClick={() => setExpanded(x => !x)} className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-700" title={t("Файли пакета: перегляд, скачати, друк, надіслати")}>
            <FileText className="h-3.5 w-3.5" /> {t("файли")}
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
      {(signLine || files.length > 0) && !archived && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
          {signLine && <span>{signLine}</span>}
          {files.length > 0 && (
            <span className="flex flex-wrap items-center gap-1">
              {files.map(f => (
                <span key={f.id} className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 ${f.signed ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-slate-50 text-slate-500"}`} title={f.signed ? t("підписано") : t("без підпису")}>
                  {f.signed && <ShieldCheck className="h-3 w-3" />}{f.title}
                </span>
              ))}
            </span>
          )}
        </div>
      )}
      {expanded && <div className="-mx-3 mt-1"><ContractFilesList contractId={c.id} workerId={workerId} /></div>}
    </div>
  );
}

// Умову можна згенерувати й підписати без дат (дозвіл на роботу часто
// оформлюють УЖЕ маючи підписану умову — дата стає відома постфактум) — тут
// дописуємо, щойно з'явиться, на будь-якому нетермінальному статусі. У draft
// це ще й перегенеровує PDF-файли; після — лише дані в БД, підписаний файл не
// чіпається (services/contracts.ts:updateContractDates).

// ── Родина для ZUS ZCNA (рішення власника 10.09.2026): лише на прохання працівника ─────────────
// «Запросити анкету» → лінк у бот (працівник вписує членів сам), офіс може правити вручну;
// «Згенерувати ZCNA» → документ з печаткою на підпис + задача виконавцю ZUS.
type FamilyMember = { id?: number; action: "zgloszenie" | "wyrejestrowanie"; rightsDate: string | null; pesel: string | null; docKind: string | null; docNumber: string | null; lastName: string; firstName: string; birthDate: string | null; relationCode: string; sharedHousehold: boolean; disabilityCode: string | null; addressDiffers: boolean; postalCode: string | null; city: string | null; gmina: string | null; street: string | null; houseNo: string | null; flatNo: string | null; phone: string | null; countryCode: string | null; foreignPostal: string | null; source?: string };
type FamilyInfo = { members: FamilyMember[]; zcna?: { contractId: number; fileId: number; status: string; signedAt: string | null; createdAt: string } | null; relationCodes: { code: string; pl: string }[]; disabilityCodes: { code: string; pl: string }[] };
const blankMember = (): FamilyMember => ({ action: "zgloszenie", rightsDate: new Date().toLocaleDateString("sv-SE"), pesel: "", docKind: "", docNumber: "", lastName: "", firstName: "", birthDate: "", relationCode: "11", sharedHousehold: true, disabilityCode: "", addressDiffers: false, postalCode: "", city: "", gmina: "", street: "", houseNo: "", flatNo: "", phone: "", countryCode: "", foreignPostal: "" });

function WorkerFamily({ workerId }: { workerId: number }) {
  const t = useT();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<FamilyInfo>({ queryKey: ["worker-family", workerId], queryFn: () => get(`/workers/${workerId}/family`) });
  const inv = () => { qc.invalidateQueries({ queryKey: ["worker-family", workerId] }); qc.invalidateQueries({ queryKey: ["worker-contracts", workerId] }); };
  const [edit, setEdit] = useState<FamilyMember[] | null>(null);
  const invite = useMutation({ mutationFn: () => post(`/workers/${workerId}/zcna/invite`), onSuccess: (r: any) => toast.success(r?.notified ? t("Анкету ZCNA надіслано в бот") : r?.link ? `${t("Telegram недоступний — лінк")}: ${r.link}` : t("Лінк створено")), onError: (e: any) => toast.error(e.message) });
  const generate = useMutation({ mutationFn: () => post(`/workers/${workerId}/zcna/generate`), onSuccess: (r: any) => { toast.success(r?.notified ? t("ZCNA згенеровано і надіслано на підпис") : t("ZCNA згенеровано")); inv(); }, onError: (e: any) => toast.error(e.message) });
  const save = useMutation({ mutationFn: (members: FamilyMember[]) => put(`/workers/${workerId}/family`, { members }), onSuccess: () => { toast.success(t("Збережено")); setEdit(null); inv(); }, onError: (e: any) => toast.error(e?.data?.index != null ? `${e.message}` : e.message) });
  const members = data?.members ?? [];
  const rel = (code: string) => data?.relationCodes.find(r => r.code === code)?.pl ?? code;
  // документ ZCNA (умова kind zcna) — один файл на всіх членів родини; показуємо в блоці й у кожному рядку (#35)
  const z = data?.zcna ?? null;
  const zUrl = z ? `/api/contracts/${z.contractId}/files/${z.fileId}` : null;
  const zLabel = z ? (z.status === "signed" ? t("підписано") : z.status === "worker_signed" ? t("підписав працівник") : z.status === "sent" ? t("на підписі") : z.status === "cancelled" ? t("скасовано") : z.status) : "";
  const zDate = z ? new Date(z.signedAt ?? z.createdAt).toLocaleDateString("uk-UA") : "";
  return (
    <>
    <Section icon={Users} title={t("Родина (ZUS ZCNA)")} summary={members.length ? `${members.length}` : undefined} defaultOpen={members.length > 0}
      action={<>
        <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => invite.mutate()} disabled={invite.isPending} title={t("Працівник сам впише членів родини за лінком у боті")}><Send className="h-3.5 w-3.5" /> {t("Запросити анкету ZCNA")}</Button>
        <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setEdit(members.length ? members.map(m => ({ ...m })) : [blankMember()])}><Pencil className="h-3.5 w-3.5" /> {t("Редагувати")}</Button>
        <Button className="px-2 py-1 text-xs" onClick={() => generate.mutate()} disabled={!members.length || generate.isPending} title={t("Документ ZCNA з печаткою фірми одразу на підпис працівнику; задача виконавцю ZUS")}><FileSignature className="h-3.5 w-3.5" /> {t("Згенерувати ZCNA")}</Button>
      </>}>
      {isLoading ? <div className="px-5 py-3"><Spinner /></div> : members.length === 0 ? (
        <div className="px-5 py-3 text-sm text-slate-400">{t("Членів родини не вказано. Зголошення до ZUS робиться лише на прохання працівника — запросіть анкету або впишіть вручну.")}</div>
      ) : (
        <div className="overflow-x-auto px-5 py-2">
          {z && zUrl && (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-xs text-slate-600">
              <FileSignature className="h-3.5 w-3.5 text-slate-400" />
              <span className="font-medium text-slate-700">{t("Документ ZCNA")}:</span>
              <Badge color={z.status === "signed" ? "green" : z.status === "cancelled" ? "slate" : "amber"}>{zLabel}</Badge>
              <span>{zDate}</span>
              <a href={zUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-red-700 underline-offset-2 hover:underline"><ExternalLink className="h-3 w-3" /> {t("відкрити")}</a>
              <span className="text-slate-400">· {t("один файл на всіх членів родини; подати до ZUS — задача виконавцю")}</span>
            </div>
          )}
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs uppercase tracking-wide text-slate-400"><th className="py-1 pr-3">{t("Прізвище, імʼя")}</th><th className="py-1 pr-3">{t("Спорідненість")}</th><th className="py-1 pr-3">PESEL / {t("документ")}</th><th className="py-1 pr-3">{t("Дата нар.")}</th><th className="py-1 pr-3">{t("Дія")}</th><th className="py-1 pr-3">{t("Джерело")}</th><th className="py-1 pr-3">ZCNA</th></tr></thead>
            <tbody>
              {members.map(m => (
                <tr key={m.id} className="border-t border-slate-100">
                  <td className="py-1.5 pr-3 font-medium text-slate-800">{m.lastName} {m.firstName}{m.addressDiffers && <span className="ml-1 text-xs text-slate-400" title={t("Адреса інша, ніж у працівника")}>📍</span>}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{m.relationCode} · {rel(m.relationCode)}</td>
                  <td className="py-1.5 pr-3 tabular-nums text-slate-600">{m.pesel || `${m.docKind === "1" ? "dowód" : "paszport"} ${m.docNumber ?? ""}`}</td>
                  <td className="py-1.5 pr-3 tabular-nums text-slate-600">{m.birthDate ?? "—"}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{m.action === "wyrejestrowanie" ? t("виреєструвати") : t("зголосити")}{m.rightsDate ? ` · ${m.rightsDate}` : ""}</td>
                  <td className="py-1.5 pr-3 text-xs text-slate-400">{m.source === "office" ? t("офіс") : t("анкета")}</td>
                  <td className="py-1.5 pr-3 text-xs">{z && zUrl ? <a href={zUrl} target="_blank" rel="noreferrer" title={`${t("Документ ZCNA")}: ${zLabel} · ${zDate}`} className={`inline-flex items-center gap-1 ${z.status === "signed" ? "text-emerald-700" : "text-amber-700"} underline-offset-2 hover:underline`}><FileSignature className="h-3.5 w-3.5" /> {zLabel}</a> : <span className="text-slate-300">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
      {/* модалка ПОЗА секцією: згорнута секція не рендерить children (інакше «Редагувати» нічого не показує) */}
      {edit && (
        <Modal open onClose={() => setEdit(null)} title={t("Члени родини (ZUS ZCNA)")} size="xl">
          <div className="space-y-3">
            {edit.map((m, i) => {
              const upd = (patch: Partial<FamilyMember>) => setEdit(ms => ms!.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              return (
                <div key={i} className="rounded-lg border border-slate-200 p-3">
                  <div className="mb-2 flex items-center justify-between text-sm font-semibold text-slate-700">{t("Член родини")} {i + 1}<button type="button" onClick={() => setEdit(ms => ms!.filter((_, j) => j !== i))} className="text-xs font-normal text-rose-600 hover:underline">{t("Прибрати")}</button></div>
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                    <div><Label>{t("Дія")}</Label><Select value={m.action} onChange={e => upd({ action: e.target.value as FamilyMember["action"] })}><option value="zgloszenie">{t("зголосити")}</option><option value="wyrejestrowanie">{t("виреєструвати")}</option></Select></div>
                    <div><Label>{t("Спорідненість")}</Label><Select value={m.relationCode} onChange={e => upd({ relationCode: e.target.value })}>{data?.relationCodes.map(r => <option key={r.code} value={r.code}>{r.code} — {r.pl}</option>)}</Select></div>
                    <div><Label>{t("Прізвище")}</Label><Input value={m.lastName} onChange={e => upd({ lastName: e.target.value })} /></div>
                    <div><Label>{t("Імʼя")}</Label><Input value={m.firstName} onChange={e => upd({ firstName: e.target.value })} /></div>
                    <div><Label>{t("Дата народження")}</Label><Input type="date" value={m.birthDate ?? ""} onChange={e => upd({ birthDate: e.target.value })} /></div>
                    <div><Label>PESEL</Label><Input value={m.pesel ?? ""} maxLength={11} onChange={e => upd({ pesel: e.target.value.replace(/\D/g, "") })} /></div>
                    {!m.pesel && <><div><Label>{t("Документ (без PESEL)")}</Label><Select value={m.docKind ?? ""} onChange={e => upd({ docKind: e.target.value })}><option value="">—</option><option value="1">dowód osobisty</option><option value="2">paszport</option></Select></div>
                    <div><Label>{t("Серія і номер")}</Label><Input value={m.docNumber ?? ""} onChange={e => upd({ docNumber: e.target.value })} /></div></>}
                    <div><Label>{t("Дата права")}</Label><Input type="date" value={m.rightsDate ?? ""} onChange={e => upd({ rightsDate: e.target.value })} /></div>
                    <div><Label>{t("Інвалідність")}</Label><Select value={m.disabilityCode ?? ""} onChange={e => upd({ disabilityCode: e.target.value })}>{data?.disabilityCodes.map(d => <option key={d.code} value={d.code}>{d.code ? `${d.code} — ` : ""}{d.pl}</option>)}</Select></div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-4 text-sm text-slate-700">
                    <label className="flex items-center gap-1.5"><input type="checkbox" checked={m.sharedHousehold} onChange={e => upd({ sharedHousehold: e.target.checked })} /> {t("спільне господарство")}</label>
                    <label className="flex items-center gap-1.5"><input type="checkbox" checked={m.addressDiffers} onChange={e => upd({ addressDiffers: e.target.checked })} /> {t("адреса інша, ніж у працівника")}</label>
                  </div>
                  {m.addressDiffers && (
                    <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
                      <div><Label>{t("Індекс")}</Label><Input value={m.postalCode ?? ""} onChange={e => upd({ postalCode: e.target.value })} /></div>
                      <div><Label>{t("Місто")}</Label><Input value={m.city ?? ""} onChange={e => upd({ city: e.target.value })} /></div>
                      <div><Label>Gmina</Label><Input value={m.gmina ?? ""} onChange={e => upd({ gmina: e.target.value })} /></div>
                      <div><Label>{t("Вулиця")}</Label><Input value={m.street ?? ""} onChange={e => upd({ street: e.target.value })} /></div>
                      <div><Label>{t("Будинок")}</Label><Input value={m.houseNo ?? ""} onChange={e => upd({ houseNo: e.target.value })} /></div>
                      <div><Label>{t("Квартира")}</Label><Input value={m.flatNo ?? ""} onChange={e => upd({ flatNo: e.target.value })} /></div>
                      <div><Label>{t("Телефон")}</Label><Input value={m.phone ?? ""} onChange={e => upd({ phone: e.target.value })} /></div>
                      <div><Label>{t("Країна / закордонний індекс")}</Label><div className="flex gap-1"><Input value={m.countryCode ?? ""} placeholder="PL" className="w-16" onChange={e => upd({ countryCode: e.target.value.toUpperCase() })} /><Input value={m.foreignPostal ?? ""} onChange={e => upd({ foreignPostal: e.target.value })} /></div></div>
                    </div>
                  )}
                </div>
              );
            })}
            <div className="flex items-center justify-between">
              <Button variant="secondary" onClick={() => setEdit(ms => [...(ms ?? []), blankMember()])} disabled={edit.length >= 10}><Plus className="h-3.5 w-3.5" /> {t("Додати члена родини")}</Button>
              <div className="flex gap-2"><Button variant="secondary" onClick={() => setEdit(null)}>{t("Скасувати")}</Button><Button onClick={() => save.mutate(edit)} disabled={save.isPending}>{save.isPending ? <Spinner /> : t("Зберегти")}</Button></div>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

// Аннекс на продовження умови (рішення власника 10.09.2026): нова дата → POST /contracts/:id/annex →
// документ kind=aneks одразу на підпис працівнику; після підпису date_to умови подовжується.
function AnnexModal({ contractId, workerId, current, onClose, onSaved }: { contractId: number; workerId: number; current: ContractSummary | null; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [dateTo, setDateTo] = useState("");
  const save = useMutation({
    mutationFn: () => post(`/contracts/${contractId}/annex`, { dateTo }),
    onSuccess: (r: any) => { toast.success(r?.notified ? t("Аннекс надіслано на підпис у Telegram") : r?.link ? `${t("Аннекс створено, Telegram недоступний — лінк")}: ${r.link}` : t("Аннекс створено")); onSaved(); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <Modal open onClose={onClose} title={t("Аннекс до умови")}>
      <div className="space-y-3">
        <p className="text-xs text-slate-500">
          {current ? `${current.factoryName ?? ""}${current.companyName ? ` · ${current.companyName}` : ""} · ${current.dateFrom ?? "…"} → ${current.dateTo ?? "…"}` : ""}
        </p>
        <p className="text-xs text-slate-500">{t("Документ надішлеться працівнику на підпис одразу; після підпису дата кінця умови подовжиться.")}</p>
        <div><Label>{t("Нова дата кінця умови")}</Label><Input type="date" value={dateTo} min={current?.dateTo ?? undefined} onChange={e => setDateTo(e.target.value)} autoFocus />
          {current && <AptHint workerId={workerId} factoryId={current.factoryId} companyId={current.companyId} from={null} to={dateTo} />}</div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button onClick={() => { if (!dateTo) { toast.error(t("Вкажіть нову дату кінця умови")); return; } save.mutate(); }} disabled={save.isPending}>{save.isPending ? <Spinner /> : t("Створити й надіслати на підпис")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// signed — умова підписана обома: сервер пише нові дати лише в базу, підписаний файл не змінюється (#67).
// canUnsign — підписана в системі: пропонуємо зняти підпис фірми, тоді дати потраплять і у файл.
function EditContractDates({ contractId, apt, initialFrom, initialTo, initialConcluded, signed, canUnsign, onSaved, onRefresh, onCancel }: { contractId: number; apt?: { workerId: number; factoryId: number; companyId: number | null }; initialFrom?: string | null; initialTo?: string | null; initialConcluded?: string | null; signed?: boolean; canUnsign?: boolean; onSaved: () => void; onRefresh?: () => void; onCancel?: () => void }) {
  const t = useT();
  const confirm = useConfirm();
  const [dateFrom, setDateFrom] = useState(initialFrom ?? "");
  const [dateTo, setDateTo] = useState(initialTo ?? "");
  // дата укладення (15.12.2026): не пізніша за початок праці й не в майбутньому; пізніша за новий початок — підтягуємо до нього
  const [concludedAt, setConcludedAt] = useState(initialConcluded ?? "");
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  // порожнє «від» сервер не стирає (лишає старий початок) — межу рахуємо від нього ж
  const effFrom = dateFrom || initialFrom || "";
  const concludedMax = effFrom && effFrom < today ? effFrom : today;
  // перевіряємо лише змінену руками: незмінену, пізнішу за новий початок, сервер підтягне до нього сам
  const concludedChanged = !!concludedAt && concludedAt !== (initialConcluded ?? "");
  const concludedBad = concludedChanged && concludedAt > concludedMax;
  const save = useMutation({
    // unsigned — підпис фірми щойно знято цим самим кроком (дати потрапляють і у файл)
    mutationFn: async (unsigned: boolean) => {
      // підписана обома без зняття підпису — дата укладення лишається (вона в підписаному тексті)
      await patch(`/contracts/${contractId}/dates`, { dateFrom: dateFrom || null, dateTo: dateTo || null, concludedAt: concludedChanged && (unsigned || !signed) ? concludedAt : null });
      return unsigned;
    },
    onSuccess: unsigned => {
      if (unsigned) toast.success(t("Підпис фірми знято, дати змінено в документі — натисніть «Підписати від компанії»"));
      else if (signed) toast.warning(t("Дати збережено в системі. У підписаному файлі вони не змінились."));
      else toast.success(t("Дати збережено"));
      onSaved();
    },
    // підпис уже знято, а дати не зберіглись — редактор лишається відкритим, рядок оновлюємо (видно справжній стан)
    onError: (e: any, unsigned) => { toast.error(e.message); if (unsigned) onRefresh?.(); },
  });
  const [unsigning, setUnsigning] = useState(false);
  const submit = async () => {
    if (!canUnsign) { save.mutate(false); return; }
    if (!(await confirm({ title: t("Умова підписана обома сторонами"), message: t("Щоб нові дати були й у документі, підпис фірми буде знято, дати змінено у файлах (підпис працівника лишається). Після цього натисніть «Підписати від компанії»."), confirmText: t("Зняти підпис і змінити дати") }))) return;
    setUnsigning(true);
    try { await post(`/contracts/${contractId}/company-unsign`); }
    catch (e: any) {
      // підпис не знімається (старий скан без позначки, бракує файла підпису) — дати все одно можна зберегти в системі
      setUnsigning(false);
      if (await confirm({ title: t("Підпис фірми зняти не вдалося"), message: `${e.message} ${t("Зберегти дати лише в системі? У підписаному файлі вони не зміняться.")}`, confirmText: t("Зберегти лише в системі") })) save.mutate(false);
      return;
    }
    setUnsigning(false);
    save.mutate(true);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input type="date" autoFocus value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="h-7 w-32 text-xs" />
      <span className="text-slate-400">→</span>
      <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="h-7 w-32 text-xs" />
      {initialConcluded != null && <>
        <span className="text-xs text-slate-500">{t("укладено")}</span>
        <Input type="date" value={concludedAt} max={concludedMax} onChange={e => setConcludedAt(e.target.value)} title={t("Дата укладення (Data zawarcia)")}
          className={`h-7 w-32 text-xs ${concludedBad ? "border-rose-400 text-rose-600" : ""}`} />
      </>}
      <button onClick={() => {
        if (!dateFrom && !dateTo && !concludedChanged) { toast.error(t("Вкажіть хоча б одну дату")); return; }
        if (concludedBad) { toast.error(t("Дата укладення не може бути пізнішою за початок праці чи сьогоднішній день.")); return; }
        if (dateFrom && dateTo && dateTo < dateFrom) { toast.error(t("Дата кінця раніше за дату початку")); return; }
        void submit();
      }} disabled={save.isPending || unsigning}
        className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50">
        {t("Зберегти дати")}
      </button>
      {onCancel && <button type="button" onClick={onCancel} className="rounded p-1 text-slate-400 hover:text-slate-600" title={t("Скасувати")}><XCircle className="h-3.5 w-3.5" /></button>}
      {apt && <div className="basis-full"><AptHint {...apt} excludeContractId={contractId} from={effFrom || null} to={dateTo || null} onPick={setDateTo} /></div>}
    </div>
  );
}

// Клік по файлу розгортає PDF просто в рядку (canvas через pdf.js, як на
// /sign/:token) — без нової вкладки/скачування, щоб офіс міг перевірити
// зміст, не виходячи зі сторінки.
// Праворуч у рядку файла — скачати / друк / надіслати працівнику (Telegram або
// email; рішення власника 03.09.2026).
function ContractFilesList({ contractId, workerId }: { contractId: number; workerId: number }) {
  const t = useT();
  const { data, isLoading } = useQuery<{ files: ContractFileRow[]; status?: string }>({ queryKey: ["contract-detail", contractId], queryFn: () => get(`/contracts/${contractId}`) });
  const me = useMe();
  const [openFile, setOpenFile] = useState<number | null>(null);
  const [sendFor, setSendFor] = useState<ContractFileRow | null>(null);
  if (isLoading) return <div className="px-4 py-2"><Spinner /></div>;
  const files = data?.files ?? [];
  if (!files.length) return <div className="px-4 pb-2 text-xs text-slate-400">{t("Файлів ще немає.")}</div>;
  const fileUrl = (f: ContractFileRow) => `/api/contracts/${contractId}/files/${f.id}`;
  return (
    <div className="space-y-1 bg-slate-50/60 px-4 py-2">
      {files.map(f => (
        <div key={f.id}>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => setOpenFile(x => x === f.id ? null : f.id)}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-red-600 hover:underline">
              <Eye className="h-3 w-3 shrink-0" /> <span className="truncate">{f.title}</span> {f.signedSha256 && <Badge color="green">{t("підписано")}</Badge>}
              {openFile === f.id ? <ChevronUp className="h-3 w-3 shrink-0 text-slate-400" /> : <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />}
            </button>
            <span className="flex shrink-0 items-center gap-0.5">
              <a href={fileUrl(f)} target="_blank" rel="noopener" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Відкрити")}><ExternalLink className="h-3.5 w-3.5" /></a>
              <a href={`${fileUrl(f)}?download=1`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Скачати")}><Download className="h-3.5 w-3.5" /></a>
              <button type="button" onClick={() => printFile(fileUrl(f), "application/pdf")} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Друк")}><Printer className="h-3.5 w-3.5" /></button>
              <button type="button" onClick={() => setSendFor(f)} className="rounded p-1 text-slate-400 hover:bg-sky-50 hover:text-sky-600" title={t("Надіслати працівнику")}><Mail className="h-3.5 w-3.5" /></button>
            </span>
          </div>
          {openFile === f.id && <ContractPdfPreview url={fileUrl(f)} />}
        </div>
      ))}
      {/* рапорт підписання (21.12.2026): доставка лінка, перегляди, підпис працівника й фірми — PDF польською */}
      {data?.status && !["draft", "pending_approval", "approved"].includes(data.status) && (
        <div className="flex items-center gap-1.5 border-t border-slate-200 pt-1.5 text-xs">
          <FileText className="h-3 w-3 shrink-0 text-slate-500" />
          <span className="text-slate-600">{t("Рапорт підписання")}</span>
          <a href={`/api/contracts/${contractId}/signature-report`} target="_blank" rel="noopener" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Відкрити")}><ExternalLink className="h-3.5 w-3.5" /></a>
          <a href={`/api/contracts/${contractId}/signature-report?download=1`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Скачати")}><Download className="h-3.5 w-3.5" /></a>
          <span className="text-slate-400">{t("куди й коли пішов лінк, перегляди, підпис працівника (час, IP, пристрій) і фірми")}</span>
          {/* повна версія з історією змін після підпису — лише головному (рішення власника 21.12.2026) */}
          {me?.isMain && (
            <a href={`/api/contracts/${contractId}/signature-report?full=1&download=1`} className="ml-auto rounded px-1.5 py-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700" title={t("Рапорт підписання + історія змін після підпису (дати, дані, печатки) з хешами до/після")}>
              <Download className="mr-0.5 inline h-3 w-3" />{t("повний, зі змінами")}
            </a>
          )}
        </div>
      )}
      {sendFor && <SendFileModal workerId={workerId} title={sendFor.title} endpoint={`/contracts/${contractId}/files/${sendFor.id}/send`} onClose={() => setSendFor(null)} />}
    </div>
  );
}

// PDF рендеримо самі через pdf.js (спільний PdfPreview: чіткий на Retina, ліниві
// сторінки) — вбудований переглядач браузера може бути налаштований «скачувати
// PDF», і превʼю тоді не показується взагалі. Кнопка «Відкрити» поруч дає
// нативний переглядач у новій вкладці (100 % якість, зум, пошук по тексту).
function ContractPdfPreview({ url }: { url: string }) {
  const t = useT();
  return <PdfPreview src={url} className="max-h-[70vh] overflow-y-auto px-1 py-2" errorLabel={t("Не вдалося показати PDF.")} errorClassName="px-1 py-2 text-xs text-rose-500" />;
}

// Фабрика обирається тут, не обов'язково worker.factoryId (§7 плану —
// декілька одночасно активних факторі-пакетів на працівника). "" у Select =
// сталий пакет (factoryId=null): ZUS/tax/PPK/BHP/wniosek. Чекліст авторезолвиться
// (factory > company > all), кожен пункт можна вручну зняти/додати перед генерацією.
const todayIso = () => new Date().toISOString().slice(0, 10);
// кінець умови/комплекту типово = кінець поточного року (рішення власника 29.10.2026; іншу дату правлять руками)
const endOfYearIso = (from?: string) => `${(from && /^\d{4}/.test(from) ? from.slice(0, 4) : String(new Date().getFullYear()))}-12-31`;

// мови, якими існують шаблони документів (ті самі, що мови бота працівника)
const DOC_LANGUAGES: { value: string; label: string }[] = [
  { value: "pl", label: "🇵🇱 Polski" },
  { value: "uk", label: "🇺🇦 Українська" },
  { value: "en", label: "🇬🇧 English" },
  { value: "es", label: "🇪🇸 Español" },
  { value: "ru", label: "🇷🇺 Русский" },
];

function GenerateDocumentsModal({ workerId, defaultFactoryId, defaultCompanyId, defaultDateFrom, factories, employers, standardSigned, onClose, onSaved }: {
  workerId: number; defaultFactoryId: number | null; defaultCompanyId?: number | null; defaultDateFrom?: string; factories: Factory[]; employers: EmployerRef[];
  standardSigned: { companyId: number | null; dateTo: string | null }[];
  onClose: () => void; onSaved: () => void;
}) {
  const t = useT();
  // Фабрика і фірма умови — один селект (05.09.2026): звичайна фабрика — рядок
  // «Фабрика · фірма фабрики», мультифірмова (Sushi) — по рядку на кожну нашу
  // фірму. Фабрики працівника — зверху окремою групою.
  const { data: companies = [] } = useQuery<Company[]>({ queryKey: ["companies"], queryFn: () => get("/companies") });
  const { data: allPositions = [] } = useQuery<{ id: number; name: string }[]>({ queryKey: ["positions"], queryFn: () => get("/positions") });
  const { data: profile } = useQuery<{ companyId: number | null; firstWorkDate?: string | null; employmentStartDate?: string | null; language?: string | null; nationality?: string | null }>({ queryKey: ["worker", String(workerId)], queryFn: () => get(`/workers/${workerId}`) });
  // Мова документів (08.12.2026): типово мова бота працівника; бота ще не відкривав — українцю українська,
  // решті польська. Офіс може обрати іншу — вона фіксується в пакеті й не міняється при підписі
  const [docLang, setDocLang] = useState("");
  const botLang = DOC_LANGUAGES.find(l => l.value === profile?.language)?.value ?? null;
  const lang = docLang || botLang || (profile?.nationality === "ukraine" ? "uk" : "pl");
  const allOptions = employerOptions(factories, companies);
  const mineValues = new Set(employers.map(e => employerValue(e.factoryId, e.companyId, factories)));
  const mineOptions = allOptions.filter(o => mineValues.has(o.value));
  const otherOptions = allOptions.filter(o => !mineValues.has(o.value));
  const defaultFactory = factories.find(f => f.id === defaultFactoryId);
  const defaultCid = defaultCompanyId ?? employers.find(e => e.factoryId === defaultFactoryId)?.companyId ?? (defaultFactory?.multiFirm ? profile?.companyId : defaultFactory?.companyId) ?? null;
  const [sel, setSel] = useState<string>(employerValue(defaultFactoryId, defaultCid, factories));
  // мультифірмова фабрика без обраної фірми у профілі — дефолт підтягується, щойно профіль завантажився
  useEffect(() => {
    if (sel === "" || sel.includes(":")) return;
    const f = factories.find(x => String(x.id) === sel);
    // чекаємо профіль (інакше перша фірма списку вигравала гонку), далі: фірма профілю → фірма САМОЇ фабрики →
    // лише тоді перша зі списку (зголошення #60: умова на фабрику ESO вийшла на першу фірму списку)
    if (f?.multiFirm && profile) setSel(employerValue(f.id, defaultCid ?? profile.companyId ?? f.companyId ?? companies[0]?.id ?? null, factories));
  }, [sel, profile, companies.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const selOption = allOptions.find(o => o.value === sel);
  const factoryId = selOption ? String(selOption.factoryId) : "";
  const companyId = selOption?.companyId != null ? String(selOption.companyId) : "";
  const [showAllFactory, setShowAllFactory] = useState(false);
  const [showAllStandard, setShowAllStandard] = useState(false);
  // Рік-наперед за замовчуванням — лише для сталого пакету (ZUS/tax/PPK/BHP/
  // wniosek): факторі-пакет (Umowa, іноді разом з Regulamin) цілком легально
  // йде БЕЗ дат (дата роботи невідома заздалегідь) — не форсувати тут дефолт.
  const [dateFrom, setDateFrom] = useState(defaultDateFrom ?? (defaultFactoryId ? "" : todayIso()));
  const [dateTo, setDateTo] = useState(endOfYearIso());
  // факторі-пакет: «Діє від» підставляється з першого робочого дня / дати працевлаштування (рішення 08.09.2026) — порожнє лишається дозволеним
  const [dateTouched, setDateTouched] = useState(!!defaultDateFrom); // дата з переведення — не перебивати першим робочим днем
  useEffect(() => {
    if (dateTouched || !defaultFactoryId) return;
    const d = profile?.firstWorkDate ?? profile?.employmentStartDate ?? null;
    if (d && !dateFrom) setDateFrom(d);
  }, [profile?.firstWorkDate, profile?.employmentStartDate]); // eslint-disable-line react-hooks/exhaustive-deps
  const [rateOverride, setRateOverride] = useState("");
  // Дата укладення (#80, 10.12.2026): порожньо — сервер ставить сьогодні, а якщо праця вже почалась — дату початку
  const [concludedAt, setConcludedAt] = useState("");
  // Посада на фабриці умови (#80): "" — не обрано, "keep" — лишити профільну, інакше id посади (зберігається людині на фабриці)
  const [posChoice, setPosChoice] = useState<{ factoryId: string; value: string }>({ factoryId: "", value: "" });
  // фабрика, для якої ставку правили руками: зміна фабрики знову бере ставку з її превʼю (ревʼю codex 15.10.2026 —
  // інакше до завантаження превʼю нової фабрики пішла б ставка попередньої)
  const [rateTouchedFor, setRateTouchedFor] = useState<string | null>(null);
  const [payoutCash, setPayoutCash] = useState(false);
  const [checkedFactory, setCheckedFactory] = useState<Set<number>>(new Set());
  const [checkedStandard, setCheckedStandard] = useState<Set<number>>(new Set());
  const isStandard = factoryId === "";
  // Сталий пакет (ZUS/tax/PPK/BHP/wniosek) — спільний для всіх фабрик ОДНІЄЇ фірми-роботодавця
  // (26.10.2026: oświadczenia — по płatniku); має зʼявлятись у комплекті кожного разу, коли для
  // фірми обраної умови ще нема чинного підписаного пакета, а не лише коли адмін явно обрав
  // "— Стандартний пакет —". Пакет без фірми (старі імпорти) фірму НЕ покриває (ревʼю codex 26.10.2026) —
  // такий рядок привʼязується до фірми вручну, інакше пакет запропонується ще раз (офіс може зняти галочки).
  const selCid = companyId ? Number(companyId) : null;
  const validStd = standardSigned.find(s => s.companyId === selCid) ?? null;
  const standardValid = !!validStd, standardValidUntil = validStd?.dateTo ?? null;
  const needsStandardToo = !isStandard && !standardValid;
  const showStandardSection = isStandard || needsStandardToo;

  const { data: allTemplates = [] } = useQuery<{ id: number; kind: string; title: string; isActive: boolean }[]>({
    queryKey: ["document-templates-all"], queryFn: () => get("/document-templates"),
  });
  const factoryKinds = new Set(["umowa", "regulamin", "andros_extra", "sprzatanie_umowa"]);
  const factoryCandidates = allTemplates.filter(tp => tp.isActive && factoryKinds.has(tp.kind));
  const standardCandidates = allTemplates.filter(tp => tp.isActive && !factoryKinds.has(tp.kind));

  // Посада, обрана в цій модалці для фабрики умови (15.12.2026): id посади або null — «як зараз у людини».
  // Іде в превʼю (чекліст, ставка, обовʼязки), а зберігається людині на фабриці лише разом із генерацією.
  const pickedPos = posChoice.factoryId === factoryId && /^\d+$/.test(posChoice.value) ? Number(posChoice.value) : null;
  const posQ = pickedPos != null ? `&positionId=${pickedPos}` : "";
  // фірма умови й посада йдуть у чекліст (#92): без фірми сервер підбирав шаблони за фірмою ПРОФІЛЮ —
  // пакет на ES виходив з «Regulamin — KLINEX»
  const { data: autoSetFactory = [], isFetching: autoFactoryLoading } = useQuery<DocSetItem[]>({
    queryKey: ["document-set", workerId, factoryId, companyId, pickedPos],
    queryFn: () => get(`/workers/${workerId}/document-set?factoryId=${factoryId}${companyId ? `&companyId=${companyId}` : ""}${posQ}`),
    enabled: !isStandard,
  });
  const { data: autoSetStandard = [], isFetching: autoStandardLoading } = useQuery<DocSetItem[]>({
    queryKey: ["document-set", workerId, "standard", companyId],
    queryFn: () => get(`/workers/${workerId}/document-set${companyId ? `?companyId=${companyId}` : ""}`),
    enabled: showStandardSection,
  });
  // Ставка в умові видна одразу (15.10.2026): поле заповнене ставкою, яка піде в {%Wynagrodzenie%}
  // (фабрики «в умові» → мінімальна року); перекриття шлемо лише коли її змінили
  const { data: rateInfo } = useQuery<{ defaultRate: number; source: "position" | "factory" | "minimum"; lastRate: number | null }>({
    queryKey: ["contract-rate", workerId, factoryId, pickedPos],
    queryFn: () => get(`/workers/${workerId}/contract-rate?factoryId=${factoryId}${posQ}`),
    enabled: !isStandard,
  });
  const fmtRate = (n: number) => String(n).replace(".", ",");
  const rateTouched = rateTouchedFor === factoryId;
  useEffect(() => {
    if (!rateTouched) setRateOverride(rateInfo ? fmtRate(rateInfo.defaultRate) : "");
  }, [rateInfo?.defaultRate, factoryId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Превʼю {%Czynności%}: звідки візьметься текст обов'язків (посада на фабриці / фабрика / назва посади)
  // + офіційні дані умови (#88): клієнт, місце роботи, назва посади; blocking — чого бракує для обраних шаблонів
  type ContractGap = "clientName" | "workplace" | "duties";
  const checkedFactoryKey = [...checkedFactory].sort((a, b) => a - b).join(",");
  const { data: duties } = useQuery<{
    text: string; source: "position" | "factory" | "position_name" | "none";
    position: { positionId: number | null; source: "factory" | "profile" | "none"; needsChoice: boolean } | null;
    official?: { clientName: string | null; workplace: string | null; stanowisko: { text: string; source: "contract" | "position_name" | "factory_default" | "none" } };
    blocking?: ContractGap[]; uses?: ContractGap[]; i18n?: Partial<Record<string, string>> | null;
  }>({
    queryKey: ["contract-duties", workerId, factoryId, pickedPos, checkedFactoryKey],
    queryFn: () => get(`/workers/${workerId}/contract-duties?factoryId=${factoryId}${posQ}${checkedFactoryKey ? `&templateIds=${checkedFactoryKey}` : ""}`),
    enabled: !isStandard,
    // прогалину заповнюють у сусідній вкладці («Дані для умов») — після повернення превʼю має оновитись само
    refetchOnWindowFocus: "always",
    // зміна галочок/посади не має блимати блоком превʼю; дані ІНШОЇ фабрики не показуємо
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === factoryId ? prev : undefined),
  });

  // Перше завантаження чекліста для обраної фабрики — попередньо відмічаємо
  // авторезолвлені пункти; повторні зміни адмін керує сам (не перезаписуємо
  // його ручний вибір при кожному рефетчі). Факторі- і стандартний чекліст
  // відмічаються незалежно (сталий може лишатись відміченим, поки перемикаєш
  // фабрики, факторі — перевідмічається щоразу під нову фабрику).
  const lastAutoFactoryKey = useRef<string | null>(null);
  const autoFactoryKey = `${factoryId}|${companyId}|${pickedPos ?? ""}`; // інша фірма чи посада = інший авто-набір (#92)
  if (!isStandard && lastAutoFactoryKey.current !== autoFactoryKey && !autoFactoryLoading) {
    lastAutoFactoryKey.current = autoFactoryKey;
    setCheckedFactory(new Set(autoSetFactory.map(x => x.id)));
  }
  const lastAutoStandardKey = useRef<string | null>(null);
  const standardKey = showStandardSection ? `on|${companyId}` : "off"; // інша фірма — інший сталий набір (#92): галочки старої фірми не лишаються
  if (showStandardSection && lastAutoStandardKey.current !== standardKey && !autoStandardLoading) {
    lastAutoStandardKey.current = standardKey;
    setCheckedStandard(new Set(autoSetStandard.map(x => x.id)));
  }

  const toggleIn = (setFn: (fn: (prev: Set<number>) => Set<number>) => void, list: typeof factoryCandidates) => (id: number, kind: string) => {
    setFn(prev => {
      const next = new Set(prev);
      if (next.has(id)) { next.delete(id); return next; }
      next.add(id);
      // konto/reka взаємовиключні — галочка на одному знімає інший
      if (kind === "wniosek_konto" || kind === "wniosek_reka") {
        const other = list.find(c => c.id !== id && (c.kind === "wniosek_konto" || c.kind === "wniosek_reka"));
        if (other) next.delete(other.id);
      }
      return next;
    });
  };
  const toggleFactory = toggleIn(setCheckedFactory, factoryCandidates);
  const toggleStandard = toggleIn(setCheckedStandard, standardCandidates);

  const qc = useQueryClient();
  const setPayoutMethod = useMutation({
    mutationFn: (method: "konto" | "reka") => put(`/workers/${workerId}/questionnaire`, { payoutMethod: method }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["worker-changes"] }),
  });
  const onTogglePayout = (cash: boolean) => {
    setPayoutCash(cash);
    setPayoutMethod.mutate(cash ? "reka" : "konto");
    setCheckedStandard(prev => {
      const next = new Set(prev);
      const konto = standardCandidates.find(c => c.kind === "wniosek_konto");
      const reka = standardCandidates.find(c => c.kind === "wniosek_reka");
      if (cash) { if (konto) next.delete(konto.id); if (reka) next.add(reka.id); }
      else { if (reka) next.delete(reka.id); if (konto) next.add(konto.id); }
      return next;
    });
  };

  // Факторі- і сталий пакет — окремі ланцюги (contracts.factory_id відрізняється),
  // тож коли треба обидва разом — це два послідовні POST в одній дії адміна.
  const save = useMutation({
    mutationFn: async () => {
      if (!isStandard && checkedFactory.size > 0) {
        // перекриття — лише ставка, яку змінили руками для ЦІЄЇ фабрики; інакше сервер бере ставку фабрики сам
        const rate = !rateTouched || rateOverride.trim() === "" ? null : Number(rateOverride.replace(",", "."));
        if (rate != null && !(Number.isFinite(rate) && rate > 0)) throw new Error(t("Ставка має бути додатним числом"));
        if (needsPosition && !posValue) throw new Error(t("Оберіть посаду людини на цій фабриці"));
        if (blocking.length) throw new Error(t("Не заповнено дані для умови: {list}", { list: blocking.map(gapLabel).join(", ") }));
        await post(`/workers/${workerId}/contracts`, {
          factoryId: Number(factoryId), templateIds: [...checkedFactory],
          dateFrom: dateFrom || null, dateTo: dateTo || null,
          contractRateBrutto: rate == null || rate === rateInfo?.defaultRate ? null : rate,
          companyId: companyId ? Number(companyId) : null, lang, concludedAt: concludedAt || null,
          ...(needsPosition && posValue === "keep" ? { keepProfilePosition: true } : {}),
          // посада йде лише коли її справді змінили (сервер зберігає її людині на цій фабриці)
          // (або коли своєї посади на фабриці немає й офіс обрав явно — навіть ту саму, що в профілі, #80)
          ...(pickedPos != null && (pickedPos !== effPosId || needsPosition) ? { positionId: pickedPos } : {}),
        });
      }
      if (showStandardSection && checkedStandard.size > 0) {
        // Фірма сталого пакета = фірма обраного роботодавця (та сама, що в умові); без
        // вибору сервер бере роботодавця основної фабрики → профіль (01.10.2026: раніше
        // лише профіль — порожня фірма давала wniosek без реквізитів і дату без міста)
        await post(`/workers/${workerId}/contracts`, {
          factoryId: null, templateIds: [...checkedStandard],
          dateFrom: dateFrom || null, dateTo: dateTo || null,
          companyId: companyId ? Number(companyId) : null, lang, concludedAt: concludedAt || null,
        });
      }
    },
    onSuccess: () => { toast.success(t("Документи згенеровано")); onSaved(); },
    onError: (e: any) => toast.error(e.message),
  });

  const totalChecked = (!isStandard ? checkedFactory.size : 0) + (showStandardSection ? checkedStandard.size : 0);
  // посада з іншої фабрики (#80): питаємо лише коли йде умова фабрики
  const needsPosition = !isStandard && checkedFactory.size > 0 && !!duties?.position?.needsChoice;
  const meGen = useMe();
  // посаду в умові обирає той, хто генерує (16.12.2026: офіс-менеджер має workerDocs, але не workerProfile) — сервер пускає так само
  const canSetPosition = can(meGen, "editData") || can(meGen, "workerProfile") || can(meGen, "workerDocs");
  const posValue = posChoice.factoryId === factoryId ? posChoice.value : "";
  const targetFactory = factories.find(f => String(f.id) === factoryId);
  const effPosId = duties?.position?.positionId ?? null; // посада, що діє на фабриці зараз (своя → профільна)
  const posName = (id: number) => allPositions.find(p => p.id === id)?.name ?? `#${id}`;
  const profilePosName = effPosId != null ? posName(effPosId) : null;
  // Вибір посади в умові (15.12.2026): посади фабрики (без переліку — увесь каталог) + чинна посада людини,
  // якщо її в переліку немає; needsChoice (#80) — чинна прийшла з іншої фабрики, тоді лише явний вибір
  const factoryPosIds = (targetFactory?.positions ?? []).map(p => p.positionId);
  const posOptions = factoryPosIds.length ? factoryPosIds : allPositions.map(p => p.id);
  const posSelectValue = posValue || (needsPosition ? "" : effPosId != null ? String(effPosId) : "");
  const posChanged = pickedPos != null && pickedPos !== effPosId;
  const blocking = !isStandard && checkedFactory.size > 0 ? (duties?.blocking ?? []) : [];
  const gapLabel = (g: ContractGap) => g === "clientName" ? t("офіційна назва клієнта") : g === "workplace" ? t("місце виконання роботи") : t("обовʼязки (Czynności) для посади");
  const today = todayIso();
  const concludedHint = dateFrom && dateFrom < today ? dateFrom : today;
  const concludedBad = !!concludedAt && ((!!dateFrom && concludedAt > dateFrom) || concludedAt > today);
  // Сервер не генерує документи з непідтвердженої анкети. Раніше про це казав лише тост після натискання —
  // за 4 дні 20 відмов у 7 людей, дехто тиснув «Згенерувати» по 3–4 рази (журнал дій, 12.2026).
  const { data: anketa, isSuccess: anketaLoaded } = useQuery<Questionnaire | null>({ queryKey: ["worker-questionnaire", workerId], queryFn: () => get(`/workers/${workerId}/questionnaire`) });
  // блокуємо лише за відомого статусу: збій завантаження анкети кнопку не вимикає — тоді відповість сервер
  const anketaBlocked = anketaLoaded && anketa?.status !== "verified";
  const [anketaOpen, setAnketaOpen] = useState(false);

  return (
    <Modal open onClose={onClose} title={t("Згенерувати документи")} size="lg">
      <div className="space-y-3">
        {anketaBlocked && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <span className="min-w-0 flex-1">⚠ {t("Анкета працівника ще не підтверджена — документи не згенеруються. Відкрийте анкету, перевірте дані й натисніть «Підтвердити».")}</span>
            <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setAnketaOpen(true)}><IdCard className="h-3.5 w-3.5" /> {t("Відкрити анкету")}</Button>
          </div>
        )}
        {anketaOpen && <QuestionnaireModal workerId={workerId} onClose={() => setAnketaOpen(false)} />}
        <div>
          <Label>{t("Фабрика · фірма в умові")}</Label>
          <Select value={sel} onChange={e => setSel(e.target.value)}>
            <option value="">{t("— Стандартний пакет (без фабрики) —")}</option>
            {mineOptions.length > 0 && (
              <optgroup label={t("Фабрики працівника")}>
                {mineOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </optgroup>
            )}
            <optgroup label={mineOptions.length > 0 ? t("Інші фабрики") : t("Фабрики")}>
              {otherOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </optgroup>
          </Select>
          {selOption && (
            <div className="pt-0.5 text-xs text-slate-400">
              {t("Реквізити в умові")}: <b className="font-medium text-slate-600">{companies.find(c => String(c.id) === companyId)?.name ?? "—"}</b>
              {factories.find(f => String(f.id) === factoryId)?.multiFirm && ` · ${t("мультифірмова фабрика — фірму обрано в списку вище")}`}
            </div>
          )}
        </div>

        <div>
          <Label>{t("Мова документів")}</Label>
          <Select value={lang} onChange={e => setDocLang(e.target.value)} className="w-56">
            {DOC_LANGUAGES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
          </Select>
          <div className="pt-0.5 text-xs text-slate-400">
            {botLang
              ? t("Мова бота працівника: {lang}.", { lang: DOC_LANGUAGES.find(l => l.value === botLang)!.label })
              : t("Працівник ще не обрав мову в боті.")}{" "}
            {t("Шаблон без перекладу цією мовою генерується польською.")}
          </div>
        </div>

        {showStandardSection && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={payoutCash} onChange={e => onTogglePayout(e.target.checked)} />
            {t("Виплата готівкою (замість «на konto»)")}
          </label>
        )}

        <div className="grid grid-cols-2 gap-2">
          <div><Label>{t("Діє від")}</Label><Input type="date" value={dateFrom} onChange={e => { setDateTouched(true); setDateFrom(e.target.value); }} /></div>
          <div><Label>{t("Діє до")}</Label><Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} /></div>
        </div>
        {!isStandard && <AptHint workerId={workerId} factoryId={Number(factoryId)} companyId={companyId ? Number(companyId) : null} from={dateFrom || null} to={dateTo || null} onPick={setDateTo} />}
        <div className="text-xs text-slate-400">
          {isStandard
            ? t("За замовчуванням — кінець поточного року (31.12), іншу дату правте вручну.")
            : t("Для умови дати можна лишити порожніми й дописати пізніше, коли вони стануть відомі.")}
        </div>
        <div>
          <Label>{t("Дата укладення (Data zawarcia)")}</Label>
          <Input type="date" value={concludedAt} max={dateFrom && dateFrom < today ? dateFrom : today} onChange={e => setConcludedAt(e.target.value)} className="w-48" />
          <div className={`pt-0.5 text-xs ${concludedBad ? "text-rose-600" : "text-slate-400"}`}>
            {concludedBad
              ? t("Дата укладення не може бути пізнішою за початок праці чи сьогоднішній день.")
              : t("Порожньо — {d}: сьогодні, а якщо праця вже почалась — дата початку.", { d: concludedHint })}
          </div>
        </div>

        {!isStandard && duties && (
          <div className={needsPosition ? "rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800" : ""}>
            {needsPosition
              ? <div className="mb-1">⚠ {t("На фабриці «{f}» у людини немає своєї посади — в умову пішла б посада з іншої фабрики ({p}). Оберіть посаду на цій фабриці:", { f: targetFactory?.name ?? "", p: profilePosName ?? t("без посади") })}</div>
              : <Label>{t("Посада в умові")}</Label>}
            <Select value={posSelectValue} onChange={e => setPosChoice({ factoryId, value: e.target.value })} className="w-72" disabled={!canSetPosition && !needsPosition}>
              {needsPosition ? <option value="">{t("— оберіть посаду —")}</option> : effPosId == null && <option value="">{t("— без посади —")}</option>}
              {!needsPosition && effPosId != null && !posOptions.includes(effPosId) && <option value={String(effPosId)}>{posName(effPosId)}</option>}
              {canSetPosition && posOptions.map(id => <option key={id} value={String(id)}>{posName(id)}</option>)}
              {!canSetPosition && !needsPosition && effPosId != null && posOptions.includes(effPosId) && <option value={String(effPosId)}>{posName(effPosId)}</option>}
              {needsPosition && <option value="keep">{t("лишити {p}", { p: profilePosName ?? t("без посади") })}</option>}
            </Select>
            <div className={`pt-0.5 text-xs ${needsPosition ? "text-amber-700" : posChanged ? "text-amber-600" : "text-slate-400"}`}>
              {needsPosition || posChanged
                ? t("Обрана посада збережеться людині на цій фабриці (профіль → «Посада · фабрика»).")
                : t("Посада людини на цій фабриці. Змініть, якщо умова має бути на іншу посаду, — вона збережеться людині на цій фабриці.")}
            </div>
          </div>
        )}

        {!isStandard && (
          <div>
            <Label>{t("Ставка в умові для цього працівника (zł/год брутто)")}</Label>
            <Input value={rateOverride} onChange={e => { setRateTouchedFor(factoryId); setRateOverride(e.target.value); }} placeholder={t("порожньо = ставка фабрики")} inputMode="decimal" className="w-40" />
            {rateInfo && (
              <p className="mt-1 text-xs text-slate-500">
                {rateInfo.source === "position"
                  ? t("Ставка посади на фабриці «в умові»: {rate} zł", { rate: fmtRate(rateInfo.defaultRate) })
                  : rateInfo.source === "factory"
                  ? t("Ставка фабрики «в умові»: {rate} zł", { rate: fmtRate(rateInfo.defaultRate) })
                  : t("У фабрики ставка «в умові» не задана — мінімальна ставка року: {rate} zł", { rate: fmtRate(rateInfo.defaultRate) })}
                {rateInfo.lastRate != null && rateInfo.lastRate !== rateInfo.defaultRate && (
                  <> · {t("у попередній умові: {rate} zł", { rate: fmtRate(rateInfo.lastRate) })}{" "}
                    <button type="button" className="text-blue-600 hover:underline" onClick={() => { setRateTouchedFor(factoryId); setRateOverride(fmtRate(rateInfo.lastRate!)); }}>{t("взяти")}</button></>
                )}
              </p>
            )}
            <p className="mt-1 text-xs text-slate-400">{t("Перекриває ставку «в умові» з налаштувань фабрики лише для цієї людини й цього пакета.")}</p>
          </div>
        )}

        {/* Що піде в умову (#88, 15.12.2026): офіційні дані фабрики й посади, не внутрішні назви зі сводної */}
        {!isStandard && duties && (
          <div className={`space-y-0.5 rounded-lg border px-3 py-2 text-xs ${blocking.length ? "border-rose-200 bg-rose-50 text-rose-700" : "border-slate-200 bg-slate-50 text-slate-600"}`}>
            <div className="font-medium">{t("В умову піде")}:</div>
            {duties.official && <>
              {/* клієнта називає лише агенційна умова; в аутсорсинговій плейсхолдера немає — рядок не показуємо */}
              {(duties.uses ?? ["clientName"]).includes("clientName") && <div>{t("Клієнт")}: {duties.official.clientName ?? <b>{t("не заповнено")}</b>}</div>}
              {(duties.uses ?? ["workplace"]).includes("workplace") && <div>{t("Місце роботи")}: {duties.official.workplace ?? <b>{t("не заповнено")}</b>}</div>}
              <div>{t("Посада (Stanowisko)")}: {duties.official.stanowisko.text || "—"}
                {duties.official.stanowisko.source === "position_name" && <span className="ml-1 opacity-70">· {t("внутрішня назва — офіційну для цієї посади не задано")}</span>}
              </div>
            </>}
            <div>{t("Обов'язки (Czynności)")}: {duties.source === "position" || duties.source === "factory" ? duties.text : <b>{t("не розписано")}</b>}
              {(duties.source === "position" || duties.source === "factory") && <span className="ml-1 opacity-70">· {duties.source === "position" ? t("з посади на фабриці") : t("із загального поля фабрики")}</span>}
            </div>
            {/* переклад обовʼязків мовою документа: збережений у «Дані для умов» або автоматичний */}
            {lang !== "pl" && (duties.source === "position" || duties.source === "factory") && (
              <div>{t("Переклад обовʼязків")}: {duties.i18n?.[lang] ?? <span className="opacity-70">{t("автоматичний під час генерації")}</span>}</div>
            )}
            {blocking.length > 0 && (
              <div className="pt-1 font-medium">
                ⚠ {t("Умова не згенерується: не заповнено {list}.", { list: blocking.map(gapLabel).join(", ") })}{" "}
                <a href="/settings?tab=contractData" target="_blank" rel="noreferrer" className="underline">{t("Налаштування → Дані для умов")}</a>
              </div>
            )}
          </div>
        )}

        {!isStandard && (
          <div>
            <Label>{t("Комплект документів фабрики")} {autoFactoryLoading && <Spinner />}</Label>
            <TemplateChecklist candidates={factoryCandidates} auto={autoSetFactory} checked={checkedFactory} onToggle={toggleFactory}
              showAll={showAllFactory} onShowAll={() => setShowAllFactory(true)} loading={autoFactoryLoading} />
          </div>
        )}

        {showStandardSection && (
          <div>
            <Label>
              {t("Стандартний пакет")} <span className="font-normal text-slate-400">({t("по фірмі-роботодавцю, спільний для її фабрик")})</span>
              {needsStandardToo && <span className="ml-1 font-normal text-amber-600">— {t("ще не підписаний, додається разом")}</span>}
              {" "}{autoStandardLoading && <Spinner />}
            </Label>
            <TemplateChecklist candidates={standardCandidates} auto={autoSetStandard} checked={checkedStandard} onToggle={toggleStandard}
              showAll={showAllStandard} onShowAll={() => setShowAllStandard(true)} loading={autoStandardLoading} />
          </div>
        )}

        {!isStandard && !needsStandardToo && (
          <p className="text-xs text-emerald-600">
            ✓ {t("Стандартний пакет уже підписаний")}{standardValidUntil ? ` — ${t("дійсний до")} ${standardValidUntil}` : ` (${t("безстроково")})`}.
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button disabled={totalChecked === 0 || save.isPending || anketaBlocked || concludedBad || (needsPosition && !posValue) || blocking.length > 0} title={anketaBlocked ? t("Спершу підтвердіть анкету працівника") : blocking.length ? t("Спершу заповніть дані для умови цієї фабрики") : needsPosition && !posValue ? t("Оберіть посаду людини на цій фабриці") : undefined} onClick={() => save.mutate()}>{t("Згенерувати")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// Чекліст шаблонів: за замовчуванням лише підібраний комплект (авто) і те, що
// адмін уже відмітив; решта бібліотеки — за «додати інший шаблон» (інакше для
// Sushi у списку висіли всі 8 інструктажів Andros без галочок — зауваження 05.09.2026).
function TemplateChecklist({ candidates, auto, checked, onToggle, showAll, onShowAll, loading }: {
  candidates: { id: number; kind: string; title: string }[]; auto: DocSetItem[]; checked: Set<number>;
  onToggle: (id: number, kind: string) => void; showAll: boolean; onShowAll: () => void; loading: boolean;
}) {
  const t = useT();
  const isAuto = (id: number) => auto.some(a => a.id === id);
  const visible = showAll ? candidates : candidates.filter(c => isAuto(c.id) || checked.has(c.id));
  const hidden = candidates.length - visible.length;
  return (
    <div className="max-h-56 divide-y divide-slate-50 overflow-y-auto rounded-lg border border-slate-200">
      {candidates.length === 0 && <div className="px-3 py-3 text-sm text-slate-400">{t("Немає шаблонів цього типу в бібліотеці.")}</div>}
      {candidates.length > 0 && visible.length === 0 && !loading && <div className="px-3 py-3 text-sm text-slate-400">{t("Для цієї фабрики шаблон не підібрано — додай вручну.")}</div>}
      {visible.map(c => (
        <label key={c.id} className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-slate-50">
          <input type="checkbox" checked={checked.has(c.id)} onChange={() => onToggle(c.id, c.kind)} />
          <Badge color="slate">{KIND_LABEL[c.kind] ?? c.kind}</Badge>
          <span className="truncate text-slate-700">{c.title}</span>
          {isAuto(c.id) && <span className="ml-auto shrink-0 text-xs text-emerald-600">{t("авто")}</span>}
        </label>
      ))}
      {!showAll && hidden > 0 && (
        <button type="button" onClick={onShowAll} className="flex w-full items-center gap-1 px-3 py-2 text-left text-xs text-slate-500 hover:bg-slate-50 hover:text-slate-700">
          <Plus className="h-3 w-3" /> {t("додати інший шаблон")} <span className="text-slate-400">({hidden})</span>
        </button>
      )}
    </div>
  );
}

// Легалізація за документами (движок worker_legality) — три світлофори
// (перебування/праця/загалом), причини движка, найближчий термін, обов'язки
// (напр. powiadomienie), та підказка до старого поля «Форма легалізації»
// (LegalStatusRow нижче лишається окремим — легасі-поле НЕ автозаповнюється).
// Доступно на перегляд усім ролям (як GET .../legality); «Перерахувати» — cap legalization.
// Додаткові фабрики працівника (worker_factories) — чипи поруч з основною фабрикою
// в шапці профілю. Умова потрібна на кожну активну (вісь «умова» движка); зміни в
// графіку на фабриці поза списком — попередження в блоці легалізації.
function WorkerFactoriesChips({ workerId, factories, companies, primaryFactoryId }: { workerId: number; factories: Factory[]; companies: Company[]; primaryFactoryId: number | null }) {
  const t = useT();
  const qc = useQueryClient();
  const me = useMe();
  const canEdit = can(me, "editData") || can(me, "legalization");
  const { data: rows = [] } = useQuery<WorkerFactory[]>({ queryKey: ["worker-factories", workerId], queryFn: () => get(`/workers/${workerId}/factories`) });
  const [adding, setAdding] = useState(false);
  const inv = () => { qc.invalidateQueries({ queryKey: ["worker-factories", workerId] }); qc.invalidateQueries({ queryKey: ["worker-legality", workerId] }); };
  const add = useMutation({
    mutationFn: (v: { factoryId: number; companyId?: number }) => post(`/workers/${workerId}/factories`, v),
    onSuccess: () => { inv(); setAdding(false); }, onError: (e: any) => toast.error(e.message),
  });
  const remove = useMutation({ mutationFn: (id: number) => del(`/worker-factories/${id}`), onSuccess: inv, onError: (e: any) => toast.error(e.message) });
  const today = new Date().toLocaleDateString("sv-SE");
  // Один крок: мультифірмова фабрика розкладена на «Фабрика · Фірма» по рядку
  // на кожну нашу фірму, звичайна — з фірмою фабрики в тому ж рядку.
  const options = employerOptions(factories.filter(f => f.id !== primaryFactoryId && !rows.some(r => r.factoryId === f.id)), companies);
  return (
    <>
      {rows.map(r => {
        const inactive = (r.validFrom && r.validFrom > today) || (r.validTo && r.validTo < today);
        return (
          <span key={r.id} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${inactive ? "bg-slate-100 text-slate-400" : "bg-red-50 text-red-700"}`}
            title={[r.companyName ? `${t("роботодавець")}: ${r.companyName}` : null, r.validFrom ? `${t("від")} ${r.validFrom}` : null, r.validTo ? `${t("до")} ${r.validTo}` : null, r.note].filter(Boolean).join(" · ") || t("додаткова фабрика")}>
            +{r.factoryName ?? `#${r.factoryId}`}{r.companyName && <span className="font-normal opacity-70">· {r.companyName}</span>}
            {canEdit && <button type="button" onClick={() => remove.mutate(r.id)} className="text-red-300 hover:text-rose-600" title={t("Прибрати фабрику")}>×</button>}
          </span>
        );
      })}
      {canEdit && (adding ? (
        <Select autoFocus value="" onChange={e => {
          const o = options.find(x => x.value === e.target.value);
          if (o) add.mutate({ factoryId: o.factoryId, companyId: o.companyId ?? undefined }); else setAdding(false);
        }} onBlur={() => setAdding(false)} className="h-6 w-56 py-0 text-xs" title={t("Ще одна фабрика: умова потрібна на кожну")}>
          <option value="">{t("— фабрика · фірма —")}</option>
          {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-xs text-slate-400 hover:border-slate-400 hover:text-slate-600" title={t("Ще одна фабрика: умова потрібна на кожну")}>
          + {t("фабрика")}
        </button>
      ))}
    </>
  );
}

// Шапка блоку «Легалізація і документи» (один блок із списком документів —
// рішення власника 03.09.2026: «легалізація док і легалізація — одне й те саме»).
// Світлофори побут/праця/разом, причини, наступний строк, обовʼязки. Без власної
// картки — рендериться всередині Section у WorkerDocuments.
// Статус для виплат (резолвер 06.09.2026): що реально йде у сводну і звідки —
// за документами (повністю оформлений) або ручне поле; плюс банер відкритої зміни
// за документами: «вплине на сводну» → Прийняти (превʼю ProfileChangeModal) / Відхилити.
function EffectiveStatusLine({ workerId, legality }: { workerId: number; legality: WorkerLegality }) {
  const t = useT();
  const qc = useQueryClient();
  const [review, setReview] = useState(false);
  const eff = legality.effectiveLegalStatus ?? null;
  const src = legality.effectiveSource ?? (eff ? "manual" : "none");
  const pending = legality.pendingEffectiveChange ?? null;
  const dismiss = useMutation({
    mutationFn: (id: number) => post(`/svodni/profile-change/${id}/dismiss`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker-legality", workerId] }); toast.success(t("Зміну відхилено — сводна без змін")); },
    onError: (e: any) => toast.error(e.message),
  });
  const recent = legality.recentEffectiveChange ?? null;
  const restore = useMutation({
    mutationFn: (id: number) => post<{ applied: number; skippedLocked: number }>(`/svodni/profile-change/${id}/restore`),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["worker-legality", workerId] }); toast.success(t("Зміну повернуто: застосовано до {n} рядків, {m} чекають розлоку", { n: r.applied, m: r.skippedLocked })); },
    onError: (e: any) => toast.error(e.message),
  });
  const label = (s: string | null) => s ? t(LEGAL_LABEL[s as LegalStatus] ?? s) : t("не зголошений");
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <span className="font-semibold uppercase tracking-wide text-slate-400">{t("Для виплат")}</span>
        <span className={`rounded px-1.5 py-0.5 font-medium ${eff && LEGAL_BADGE[eff as LegalStatus] ? LEGAL_BADGE[eff as LegalStatus]!.cls : "bg-rose-50 text-rose-700"}`}>{label(eff)}</span>
        <span className="text-slate-400">
          · {src === "documents" ? t("за документами") : src === "manual" ? t("за ручним полем «Форма легалізації»") : t("без статусу і без повного комплекту документів")}
          {legality.effectiveSince && src === "documents" ? ` · ${t("з")} ${fmtDocDate(legality.effectiveSince)}` : ""}
        </span>
      </div>
      {/* Кілька роботодавців (01.10.2026): сводна бере статус ПО ФАБРИЦІ рядка — показуємо кожну */}
      {!!legality.payrollByFactory?.length && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
          {legality.payrollByFactory.map(f => (
            <span key={f.factoryId}>
              <span className="font-medium text-slate-600">{f.factoryName ?? `#${f.factoryId}`}</span>
              {f.companyName ? <span className="text-slate-400"> ({f.companyName})</span> : null}: <span className={`rounded px-1 py-0.5 ${f.status && LEGAL_BADGE[f.status as LegalStatus] ? LEGAL_BADGE[f.status as LegalStatus]!.cls : "bg-rose-50 text-rose-700"}`}>{label(f.status)}</span>
              <span className="text-slate-400"> · {f.source === "documents" ? t("за документами") : f.source === "manual" ? t("вручну") : t("без статусу")}{f.contract !== "legal" && f.contract !== "expiring" ? ` · ${t("умова")}: ${t(axisStatusLabel("contract", { ...legality, contract: f.contract as any, reasons: [] }))}` : ""}</span>
            </span>
          ))}
        </div>
      )}
      {/* Чому документи «не зараховуються» (кейс Svyrydiuk 16.09.2026: документи є, а умова
          закінчилась → статус з ручного поля/порожній): назвати червоні осі прямо */}
      {src !== "documents" && legality.overall !== "legal" && legality.overall !== "expiring" && (() => {
        const red = (["stay", "work", "contract"] as const).filter(a => legality[a] !== "legal" && legality[a] !== "expiring");
        if (!red.length) return null;
        return (
          <p className="text-[11px] text-amber-700">
            {t("Документи не зараховуються для виплат, поки не зелені всі осі:")} {red.map(a => `${t(AXIS_LABEL[a])} — ${t(axisStatusLabel(a, legality))}`).join(" · ")}
          </p>
        );
      })()}
      {pending && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            {t("Статус для виплат змінився за документами")}: <b>{label(pending.oldValue)}</b> → <b>{label(pending.newValue)}</b> {t("з")} {fmtDocDate(pending.effectiveDate)}.
            {" "}{t("Це вплине на сводну від цієї дати — переглянь і прийми або відхили.")}
          </span>
          <span className="ml-auto flex shrink-0 gap-1.5">
            <button type="button" onClick={() => setReview(true)} className="rounded-md bg-amber-600 px-2 py-1 font-medium text-white hover:bg-amber-700">{t("Переглянути й прийняти")}</button>
            <button type="button" onClick={() => dismiss.mutate(pending.id)} disabled={dismiss.isPending} className="rounded-md border border-amber-300 bg-white px-2 py-1 font-medium text-amber-700 hover:bg-amber-100">{t("Відхилити")}</button>
          </span>
        </div>
      )}
      {/* авто-застосування (29.09.2026): незалочені рядки вже отримали статус; відхилену при розлоку можна повернути */}
      {!pending && recent && recent.state === "applied" && (
        <p className="text-[11px] text-slate-500">
          {t("Статус за документами")}: {label(recent.oldValue)} → <b>{label(recent.newValue)}</b> {t("з")} {fmtDocDate(recent.effectiveDate)} — {recent.byAdmin ? t("прийнято офісом") : t("застосовано до сводної автоматично")}
          {" "}({t("рядків")}: {recent.appliedCount}{recent.lockedCount ? `, ${t("чекають розлоку")}: ${recent.lockedCount}` : ""}). {t("Відкат — «Видалити зміну» в журналі профілю.")}
        </p>
      )}
      {!pending && recent && recent.state === "dismissed" && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <span>
            {t("Зміну за документами")} {label(recent.oldValue)} → <b>{label(recent.newValue)}</b> {t("відхилено")} {recent.dismissedAt ? fmtDocDate(recent.dismissedAt) : ""}. {t("Сводна лишається за старим статусом.")}
          </span>
          <button type="button" onClick={() => restore.mutate(recent.id)} disabled={restore.isPending} className="ml-auto rounded-md border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-100">{t("Повернути")}</button>
        </div>
      )}
      {review && pending && (
        <ProfileChangeModal workerId={workerId} changes={{ effectiveLegalStatus: pending.newValue }} title={t("Статус для виплат за документами → сводна")}
          initialFrom={pending.effectiveDate} onClose={() => { setReview(false); qc.invalidateQueries({ queryKey: ["worker-legality", workerId] }); }} />
      )}
    </div>
  );
}

function LegalitySummary({ workerId }: { workerId: number }) {
  const t = useT();
  const { data: legality, isLoading } = useQuery<WorkerLegality | null>({
    queryKey: ["worker-legality", workerId], queryFn: () => get(`/workers/${workerId}/legality`),
    refetchOnWindowFocus: true, refetchInterval: 30_000, // синхронно з документами/шапкою
  });
  const ld = useLeadDays(); // хук — до умовних return (порядок хуків)
  const { data: wk } = useQuery<{ isActive: boolean }>({ queryKey: ["worker", String(workerId)], queryFn: () => get(`/workers/${workerId}`) });
  const me = useMe();
  const canLegalization = can(me, "legalization");
  const qc = useQueryClient();
  // #74: «powiadomienie не потрібне» по фірмі — знімає обовʼязок движка; reason null = повернути.
  const canUaSkip = can(me, "legalization") || can(me, "editData");
  const uaSkip = useMutation({
    mutationFn: (v: { companyId: number | null; reason: string | null }) => v.reason
      ? post(`/workers/${workerId}/ua-skip`, { companyId: v.companyId, reason: v.reason })
      : del(`/workers/${workerId}/ua-skip${v.companyId != null ? `?companyId=${v.companyId}` : ""}`),
    onSuccess: (_r, v) => { qc.invalidateQueries({ queryKey: ["worker-legality", workerId] }); toast.success(v.reason ? t("Позначено: не потрібно") : t("Обовʼязок повернуто")); },
    onError: (e: Error) => toast.error(e.message),
  });
  const natVerify = useMutation({
    mutationFn: (v: boolean) => v ? post(`/workers/${workerId}/nationality/verify`) : del(`/workers/${workerId}/nationality/verify`),
    onSuccess: (_r, v) => { qc.invalidateQueries({ queryKey: ["worker-legality", workerId] }); qc.invalidateQueries({ queryKey: ["worker", String(workerId)] }); toast.success(v ? t("Громадянство підтверджено — правило PL/ЄС знову діє") : t("Підтвердження знято")); },
    onError: (e: any) => toast.error(e.message),
  });
  const fired = wk ? wk.isActive === false : false; // звільнений — стан на момент звільнення, не «нелегально»

  if (isLoading) return <div className="px-4 py-3"><Spinner /></div>;
  if (!legality) return <div className="px-4 py-2 text-sm text-slate-400">{t("Легальність ще не рахувалась")}</div>;

  const reasonsByAxis: Record<string, LegalityReason[]> = {};
  for (const r of legality.reasons) (reasonsByAxis[r.axis] ??= []).push(r);
  const severityCls = (sev: LegalityReason["severity"]) => sev === "block" ? "text-rose-600" : sev === "warn" ? "text-amber-600" : "text-slate-500";
  const dLeft = daysUntil(legality.nextExpiryAt);
  const ph = legality.payrollHints;
  const hints: string[] = [];
  if (ph) {
    // studentCertMissingOrExpired лише має сенс разом з studentByProfile — інакше «студент без zaświadczenia» вводить в оману нестудента
    if (ph.studentByProfile && ph.studentCertMissingOrExpired) hints.push(t("студент за профілем без чинного zaświadczenia"));
    if (ph.notifyHoursWithoutBasis) hints.push(t("години повідомлення без документа"));
    if (ph.hoursExceedNotify === true) hints.push(t("години > повідомлення"));
    if (ph.workBasisMissing) hints.push(t("оформлений без документа праці"));
  }

  return (
      <div className="space-y-3 bg-slate-50/60 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {(["stay", "work", "contract", "overall"] as const).map(axis => (
            <div key={axis} className="flex items-center gap-1.5 rounded-lg border border-slate-100 bg-white px-2.5 py-1.5 text-sm">
              <span className={`h-2 w-2 shrink-0 rounded-full ${LEGALITY_DOT[legality[axis]]}`} />
              <span className="text-xs text-slate-400">{t(AXIS_LABEL[axis])}</span>
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${LEGALITY_BADGE[legality[axis]]}`}>{t(axisStatusLabel(axis, legality))}</span>
            </div>
          ))}
          {fired && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 ring-1 ring-inset ring-slate-200" title={t("Профіль звільнений — стан на момент звільнення")}>{t("Звільнений")}</span>}
          {legality.reviewRequired && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-600">
              <AlertTriangle className="h-3 w-3" /> {t("потребує перевірки")}
            </span>
          )}
        </div>

        <EffectiveStatusLine workerId={workerId} legality={legality} />

        {legality.reasons.length > 0 && (
          <div className="space-y-1.5">
            {(["stay", "work", "contract", "overall"] as const).filter(ax => reasonsByAxis[ax]?.length).map(ax => (
              <div key={ax}>
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{t(AXIS_LABEL[ax])}</div>
                {reasonsByAxis[ax]!.map((r, i) => (
                  <div key={i} className={`text-xs ${severityCls(r.severity)}`}>
                    • {reasonText(t, r)}
                    {/* ручне підтвердження громадянства: «поляк/ЄС» з документами іноземця (29.09.2026) */}
                    {canLegalization && r.code === "nationality_doc_conflict" && (
                      <button type="button" onClick={() => natVerify.mutate(true)} disabled={natVerify.isPending}
                        className="ml-2 rounded-md bg-amber-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-amber-700">{t("Підтвердити громадянство")}</button>
                    )}
                    {canLegalization && r.code === "nationality_verified" && r.params?.by === "manual" && (
                      <button type="button" onClick={() => natVerify.mutate(false)} disabled={natVerify.isPending}
                        className="ml-2 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100">{t("Скасувати підтвердження громадянства")}</button>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        {(legality.nextExpiryAt || legality.requiredMissing.length > 0) && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {legality.nextExpiryAt && (
              <span className={expiryTextCls(expiryTone(dLeft, ld))}>
                {t("Наступний термін: {date} ({n} дн.)", { date: legality.nextExpiryAt, n: dLeft ?? "—" })}
              </span>
            )}
            {legality.requiredMissing.length > 0 && (
              <span className="font-medium text-rose-600">
                {t("Бракує: {list}", { list: legality.requiredMissing.map(m => t(REQUIRED_MISSING_LABEL[m] ?? m)).join(", ") })}
              </span>
            )}
          </div>
        )}

        {legality.obligations.length > 0 && (
          <div className="space-y-0.5">
            {legality.obligations.map((o, i) => {
              const company = typeof o.params?.company === "string" ? ` · ${o.params.company}` : "";
              const label = (o.params?.docCode === "powiadomienie_ua" ? t("Powiadomienie о працю UA: термін {dueAt}", { dueAt: o.dueAt }) : o.code) + company;
              const skipped = o.params?.skipped as { reason?: string; at?: string; companyId?: number | null } | undefined;
              const exempt = o.params?.exempt === "student_stationary";
              const isUa = o.params?.docCode === "powiadomienie_ua";
              const companyId = typeof o.params?.companyId === "number" ? o.params.companyId : null;
              const stTxt = skipped ? t("не потрібно") : exempt ? t("не потрібно — студент денних студій") : o.satisfied ? t("подано") : o.overdue ? t("прострочено") : t("очікує");
              const cls = skipped || exempt ? "text-slate-500" : o.satisfied ? "text-emerald-600" : o.overdue ? "text-rose-600" : "text-amber-600";
              return (
                <div key={i} className="flex flex-wrap items-center gap-x-2 text-xs text-slate-600">
                  <span>{label} — <span className={`font-medium ${cls}`}>{stTxt}</span>{skipped?.reason && <span className="text-slate-500">: {skipped.reason}</span>}</span>
                  {isUa && canUaSkip && skipped && <button disabled={uaSkip.isPending} onClick={() => uaSkip.mutate({ companyId: skipped.companyId !== undefined ? skipped.companyId : companyId, reason: null })} className="text-[11px] text-blue-600 hover:underline">{t("Повернути")}</button>}
                  {isUa && canUaSkip && !o.satisfied && <button disabled={uaSkip.isPending} onClick={() => { const r = window.prompt(t("Чому powiadomienie не потрібне? (причину видно в профілі)"))?.trim(); if (r) uaSkip.mutate({ companyId, reason: r }); }} className="text-[11px] text-slate-500 hover:underline">{t("Не потрібно")}</button>}
                </div>
              );
            })}
          </div>
        )}

        {legality.derivedLegalStatus && (
          <div className={`rounded-lg border px-2.5 py-1.5 text-xs ${legality.legacyMismatchKind === "cross_class" ? "border-rose-200 bg-rose-50 text-rose-700" : "border-slate-100 bg-slate-50 text-slate-500"}`}>
            {t("За документами: {status} — {mismatch}", {
              status: t(LEGAL_LABEL[legality.derivedLegalStatus as LegalStatus] ?? legality.derivedLegalStatus),
              mismatch: t(MISMATCH_LABEL[legality.legacyMismatchKind] ?? legality.legacyMismatchKind),
            })}
            {legality.legacyMappingRequiresReview && (
              <span className="ml-2 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">{t("потребує перевірки")}</span>
            )}
          </div>
        )}

        {hints.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {hints.map((h, i) => <span key={i} className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">{h}</span>)}
          </div>
        )}
      </div>
  );
}

// ── Список документів: один слот = один рядок ───────────────────────────────
// Відгук власника 03.09.2026: «бачу і плитки, і список — має бути щось одне,
// легке, зрозуміле» — плитки прибрані, лишився єдиний список рядків. «Karta
// pobytu», «Wiza» і «Zezwolenie/Oświadczenie» — не фіксований тип, а «найкращий»
// (найпізніший строк) present-документ серед кількох кодів каталогу (людина
// могла мати кілька підстав одночасно, або підстава змінилась).
// 15.10.2026 (запит власника): візи, Status UKR, PESEL і decyzja більше не в слоті карти —
// кожен має своє місце, «+» у слоті пропонує лише свої типи.
const KARTA_POBYTU_CODES = ["trc", "zezwolenie_jednolite", "karta_stalego_pobytu", "rezydent_ue",
  "refugee_status", "subsidiary_protection", "humanitarian_stay", "tolerated_stay", "eu_family_member_card"];
const KARTA_POBYTU_SHORT: Record<string, string> = {
  trc: "TRC", zezwolenie_jednolite: "Zezwolenie jednolite", karta_stalego_pobytu: "Karta stałego pobytu",
  rezydent_ue: "Rezydent UE", refugee_status: "Status uchodźcy", subsidiary_protection: "Ochrona uzupełniająca",
  humanitarian_stay: "Pobyt humanitarny", tolerated_stay: "Pobyt tolerowany", eu_family_member_card: "Rodzina obywatela UE",
};
const WIZA_CODES = ["visa_d", "visa_c", "visa_free", "humanitarian_visa"];
const WIZA_SHORT: Record<string, string> = { visa_d: "Wiza D", visa_c: "Wiza C", visa_free: "Ruch bezwizowy", humanitarian_visa: "Wiza humanitarna" };
const DECYZJA_CODES = ["decyzja_pobyt"];
// Паспорт і карти побиту — через скан (рішення власника 04.09.2026): у загальному «+ інший документ»
// цих типів немає. Карту можна додати й вручну «+» у слоті Karta pobytu (16.10.2026: сканер не прочитав
// PDF карти — додати її не було як). Редагування вже доданого документа — як завжди.
const SCAN_ONLY_CODES = new Set<string>(["passport", "trc", "karta_stalego_pobytu", "rezydent_ue", "refugee_status", "subsidiary_protection", "humanitarian_stay", "tolerated_stay", "eu_family_member_card"]);
const ZEZWOLENIE_CODES = ["oswiadczenie", "zezwolenie_a", "zezwolenie_jednolite"];
const ZEZWOLENIE_SHORT: Record<string, string> = { oswiadczenie: "Oświadczenie", zezwolenie_a: "Zezwolenie A", zezwolenie_jednolite: "Zezwolenie jednolite" };
// Коди всіх слотів — решта документів людини йде окремим списком «інші» нижче.
// ZUS-зголошення і виреєстрування — документи по фірмі-платнику (вкладка фірми в «Легалізації й документах»)
const ZUS_DOC_CODES = new Set<string>(["zus_zua", "zus_zza", "zus_zwua"]);
const SLOT_CODES = new Set<string>(["passport", "pesel", ...WIZA_CODES, ...KARTA_POBYTU_CODES, ...DECYZJA_CODES, "status_ukr", "student_cert", "powiadomienie_ua", ...ZEZWOLENIE_CODES, "medical_exam", "sanepid"]);

type DocRowState =
  | { kind: "notneeded" }
  | { kind: "empty"; requestedDoc: WorkerDocument | null }
  // requested — рядок «запитано в працівника», файлу ще немає (status=missing): це не документ, а очікування
  | { kind: "doc"; doc: WorkerDocument; type: DocumentType | null; expiresAt: string | null; indefinite: boolean; expired: boolean; pending: boolean; requested?: boolean };

// Найкращий документ слоту серед кодів: чинний (найпізніший строк) > прострочений
// (найпізніший) > на перевірці > запрошений (status=missing з POST .../request,
// лишає requestedAt) > немає. status_ukr рахує ефективний строк лише з
// globals.ukrStatusEnd (збережена дата документа ігнорується, див. docExpiry).
function resolveDocSlot(items: { doc: WorkerDocument; type: DocumentType }[], codes: string[], globals?: LegalizationGlobals | null): DocRowState {
  const cands = items.filter(it => it.type.code && codes.includes(it.type.code));
  const real = cands.filter(it => it.doc.status !== "missing");
  if (real.length) {
    const withMeta = real.map(it => {
      const expiresAt = docExpiry(it.type.code, it.doc, globals);
      const pending = it.doc.status === "pending";
      const expired = !pending && (it.doc.status === "expired" || isExpired(expiresAt));
      const indefinite = !it.type.hasExpiry && !expiresAt;
      return { ...it, expiresAt, pending, expired, indefinite };
    });
    const valid = withMeta.filter(m => !m.pending && !m.expired);
    if (valid.length) {
      valid.sort((a, b) => (a.indefinite !== b.indefinite ? (a.indefinite ? -1 : 1) : (b.expiresAt ?? "").localeCompare(a.expiresAt ?? "")));
      const best = valid[0]!;
      return { kind: "doc", doc: best.doc, type: best.type, expiresAt: best.expiresAt, indefinite: best.indefinite, expired: false, pending: false };
    }
    const expiredOnes = withMeta.filter(m => !m.pending && m.expired);
    if (expiredOnes.length) {
      expiredOnes.sort((a, b) => (b.expiresAt ?? "").localeCompare(a.expiresAt ?? ""));
      const best = expiredOnes[0]!;
      return { kind: "doc", doc: best.doc, type: best.type, expiresAt: best.expiresAt, indefinite: false, expired: true, pending: false };
    }
    const pendingOnes = withMeta.filter(m => m.pending);
    if (pendingOnes.length) {
      const best = pendingOnes[0]!;
      return { kind: "doc", doc: best.doc, type: best.type, expiresAt: best.expiresAt, indefinite: false, expired: false, pending: true };
    }
  }
  // немає реального документа — можливо, є «запрошений» (порожній рядок з /request, status=missing)
  const requested = cands.filter(it => it.doc.status === "missing" && it.doc.requestedAt).sort((a, b) => (b.doc.requestedAt ?? "").localeCompare(a.doc.requestedAt ?? ""));
  return { kind: "empty", requestedDoc: requested[0]?.doc ?? null };
}

// Ефективний строк дії: status_ukr — ЛИШЕ з globals.ukrStatusEnd: у модалці ця дата
// заблокована й показує правило, тож збережена expires_at (імпорт HRappka приніс старий
// кінець спецустави 04.03.2026 → хибне «прострочено», кейс 23.10.2026) не враховується;
// дзеркало — effExpiry у services/legality.ts. ZWUA строку не має (дата в
// ранніх записах стояла в expiresAt як «дата виреєстрування» — не рахуємо її простроченням).
// Zaświadczenie o złożeniu wniosku (справа) строку теж не має: перебування законне до рішення, а
// дата в записі лишається від попереднього типу (karta pobytu → справа, кейс 02.10.2026).
// Дзеркало — NO_EXPIRY_DOC_CODES у services/taskAutoRules.ts.
function docExpiry(code: string | null | undefined, doc: WorkerDocument, globals?: LegalizationGlobals | null): string | null {
  if (code === "status_ukr") return globals?.ukrStatusEnd ?? null;
  if (code === "zus_zwua" || code === "stay_case_certificate") return null;
  if (code === "zus_zua" || code === "zus_zza") return null; // зголошення чинне до ZWUA (28.10.2026)
  return doc.expiresAt;
}

// Документ поза слотами — рядок уже реально існує, навіть якщо статус missing
// (напр. відхилений скан з бота лишає reviewNote — важливо не ховати причину).
function otherDocState(doc: WorkerDocument, type: DocumentType | null, globals?: LegalizationGlobals | null): DocRowState {
  const expiresAt = docExpiry(type?.code ?? null, doc, globals);
  const pending = doc.status === "pending";
  const expired = !pending && (doc.status === "expired" || isExpired(expiresAt));
  const indefinite = !!type && !type.hasExpiry && !expiresAt;
  // запит без файлу (зголошення #18): раніше такий рядок світився зеленим «безстроково / справа в toku»,
  // ніби документ уже є — тепер жовтий «немає · запитано»
  const requested = doc.status === "missing" && !doc.fileName && !doc.fileUrl;
  return { kind: "doc", doc, type, expiresAt, indefinite, expired, pending, requested };
}

const fmtDocDate = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

// Звірка дат умови / powiadomienia / ZUA / ZWUA (GET /workers/:id/date-checks, зголошення #25): жовті
// попередження над документами. Нічого не блокують і на статус легальності не впливають — лише
// підсвічують, що дати розповідають різні історії. Ключ запиту під ["worker-docs", id] — оновлюється
// разом з документами.
type DateWarning =
  | { code: "start_mismatch"; companyName: string | null; umowa: string | null; powiadomienie: string | null; zua: string | null }
  | { code: "zua_before_permit"; companyName: string | null; zua: string; permitFrom: string; permitName: string }
  | { code: "zwua_mismatch"; companyName: string | null; zwua: string; expected: string; fireDate: string };
function DateWarnings({ workerId }: { workerId: number }) {
  const t = useT();
  const { data } = useQuery<{ warnings: DateWarning[] }>({ queryKey: ["worker-docs", workerId, "date-checks"], queryFn: () => get(`/workers/${workerId}/date-checks`) });
  const list = data?.warnings ?? [];
  if (!list.length) return null;
  const text = (w: DateWarning) => {
    if (w.code === "start_mismatch") return t("Дати початку не збігаються: {parts}", { parts: [w.umowa && `${t("умова")} ${fmtDocDate(w.umowa)}`, w.powiadomienie && `powiadomienie ${fmtDocDate(w.powiadomienie)}`, w.zua && `ZUA ${fmtDocDate(w.zua)}`].filter(Boolean).join(" · ") });
    if (w.code === "zua_before_permit") return t("ZUA {zua} раніше, ніж почав діяти дозвіл на працю ({name} з {from})", { zua: fmtDocDate(w.zua), name: w.permitName, from: fmtDocDate(w.permitFrom) });
    return t("ZWUA {zwua}, а звільнення {fire} — виреєстрування має бути наступним днем ({expected})", { zwua: fmtDocDate(w.zwua), fire: fmtDocDate(w.fireDate), expected: fmtDocDate(w.expected) });
  };
  return (
    <div className="mx-4 mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
      <div className="mb-0.5 font-semibold">⚠ {t("Перевірте дати")}</div>
      <ul className="space-y-0.5">{list.map((w, i) => <li key={i}>{w.companyName ? <b>{w.companyName}: </b> : null}{text(w)}</li>)}</ul>
    </div>
  );
}
const fmtShortDate = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const DOC_TONE_CLS = { ok: "text-green-600", soon: "text-yellow-600", urgent: "text-rose-600", expired: "text-rose-600", pending: "text-blue-600", muted: "text-slate-400", warn: "text-amber-600", requested: "text-amber-600" } as const;
// «запитано, чекаємо файл» — жовта плашка (і в порожніх слотах, і в рядках інших типів)
const REQUESTED_PILL = "rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700";

function docTone(s: Extract<DocRowState, { kind: "doc" }>): keyof typeof DOC_TONE_CLS {
  if (s.requested) return "requested";
  if (s.pending) return "pending";
  if (s.expired) return "expired";
  // ZUS: чинне зголошення — зелене; закрите ZWUA / замінене — сіре (історія); чинне при звільненні — червоне «потрібна ZWUA»
  const z = s.doc.zus;
  if (z?.kind === "reg") return z.status === "open" ? (z.needsDereg ? "urgent" : "ok") : "muted";
  if (s.indefinite) return "ok"; // безстроковий і підтверджений — зелений, як чинний паспорт (23.10.2026)
  if (!s.expiresAt) return "warn";
  const tone = expiryTone(daysUntil(s.expiresAt), leadDaysCache); // жовта/червона зона з правила легальності
  return tone === "rose" ? "urgent" : tone === "amber" ? "soon" : "ok";
}

// Кнопка «Запросити» рядка: один тип-кандидат — надсилає одразу; кілька
// (Karta pobytu/Zezwolenie без визначеного типу) — маленький inline-вибір.
function SlotSendButton({ candidates, onPick, title }: { candidates: DocumentType[]; onPick: (docTypeId: number) => void; title: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<number | null>(candidates[0]?.id ?? null);
  if (!candidates.length) return null;
  if (candidates.length === 1 || !open) {
    return <button type="button" onClick={() => (candidates.length === 1 ? onPick(candidates[0]!.id) : setOpen(true))} className="rounded p-1 text-slate-400 hover:bg-blue-50 hover:text-blue-600" title={title}><Send className="h-3.5 w-3.5" /></button>;
  }
  return (
    <span className="inline-flex items-center gap-1">
      <Select value={pick ?? ""} onChange={e => setPick(Number(e.target.value))} className="w-auto rounded px-1.5 py-0.5 text-xs">
        {candidates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </Select>
      <button type="button" onClick={() => { if (pick) { onPick(pick); setOpen(false); } }} className="rounded p-1 text-blue-600 hover:bg-blue-50" title={title}><Send className="h-3.5 w-3.5" /></button>
      <button type="button" onClick={() => setOpen(false)} className="rounded p-1 text-slate-400 hover:bg-slate-100" title={t("Скасувати")}><XCircle className="h-3.5 w-3.5" /></button>
    </span>
  );
}

// Один рядок документа: слот каталогу (кілька можливих типів) або вже наявний
// документ поза слотами — один макет на все.
// «+» слоту з двома діями (Powiadomienie): завантажити файл руками або подати роботом praca.gov.pl
function SlotAddMenu({ onAdd, onAuto }: { onAdd: () => void; onAuto: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Додати")}><Plus className="h-3.5 w-3.5" /></button>;
  return (
    <span className="inline-flex items-center gap-1">
      <button type="button" onClick={() => { setOpen(false); onAdd(); }} className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-50">{t("Завантажити файл")}</button>
      <button type="button" onClick={() => { setOpen(false); onAuto(); }} className="rounded-md border border-sky-300 bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-800 hover:bg-sky-100" title={t("Переглянути анкету й заповнити форму PSZ-PPWPU на praca.gov.pl роботом")}>🤖 {t("Автоматична подача")}</button>
      <button type="button" onClick={() => setOpen(false)} className="rounded p-1 text-slate-400 hover:bg-slate-100" title={t("Скасувати")}><XCircle className="h-3.5 w-3.5" /></button>
    </span>
  );
}

// Дата початку праці з powiadomienia — та, що вписана у форму подачі («Data podjęcia pracy» = «Праця від»,
// рішення власника 08.12.2026: саме її звіряють з датою умови). Фактичний перший день (attrs.dateFromActual)
// буває іншим, коли подали із запізненням і портал прийняв лише пізнішу дату, — його показуємо поруч.
function uaWorkDates(doc: { validFrom?: string | null; attrs?: Record<string, unknown> | null }): { from: string | null; actual: string | null } {
  const day = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 10) : null);
  const actual = day(doc.attrs?.dateFromActual);
  const from = day(doc.validFrom) ?? day(doc.attrs?.dateFrom) ?? actual;
  return { from, actual: actual && actual !== from ? actual : null };
}

function DocRow({ icon: Icon, label, subLabel, state, canLegal, companies, requestCandidates, requestTitle, onAdd, onAuto, onEdit, onRequest, onHistory, onDelete, onVerify, onReject, onPreview, onSend, onScan, scanTitle }: {
  icon: any; label: string; subLabel?: string | null; state: DocRowState; canLegal: boolean; companies: Company[];
  requestCandidates?: DocumentType[]; requestTitle?: string;
  onAdd?: () => void; onAuto?: () => void; onEdit?: (doc: WorkerDocument) => void; onRequest?: (docTypeId: number) => void;
  onHistory?: (doc: WorkerDocument) => void; onDelete?: (doc: WorkerDocument) => void;
  onVerify?: (doc: WorkerDocument) => void; onReject?: (doc: WorkerDocument) => void; onPreview?: (doc: WorkerDocument) => void;
  onSend?: (doc: WorkerDocument) => void;
  onScan?: () => void; // «Сканувати» — слоти Paszport і Karta pobytu
  scanTitle?: string;
}) {
  const t = useT();
  if (state.kind === "notneeded") {
    return (
      <div className="flex items-center gap-2 border-b border-slate-50 px-4 py-2 text-sm text-slate-400 last:border-0">
        <Icon className="h-4 w-4 shrink-0 text-slate-300" />
        <span>{label}</span>
        <span className="ml-auto text-xs">{t("не потрібно")}</span>
      </div>
    );
  }
  if (state.kind === "empty") {
    const requestedAt = state.requestedDoc?.requestedAt ?? null;
    const reviewNote = state.requestedDoc?.reviewNote ?? null;
    return (
      <div className="border-b border-slate-50 px-4 py-2 text-sm last:border-0">
        <div className="flex items-center gap-2">
          <Icon className={`h-4 w-4 shrink-0 ${requestedAt ? "text-amber-500" : "text-slate-300"}`} />
          <span className="font-medium text-slate-500">{label}</span>
          <span className="ml-auto flex items-center gap-2">
            <span className="text-xs text-slate-400">{t("немає")}</span>
            {requestedAt && <span className={REQUESTED_PILL} title={state.requestedDoc?.requestedBy == null ? t("автозапит системи в бот") : t("запит офісу")}>{t("запрошено {date}", { date: fmtShortDate(requestedAt) })}{state.requestedDoc?.requestedBy == null ? " 🤖" : ""}{(state.requestedDoc?.requestRemindCount ?? 0) > 0 ? ` · ${t("нагад.")} ${state.requestedDoc!.requestRemindCount}` : ""}</span>}
            <span className="flex items-center gap-0.5">
              {onScan && <button type="button" onClick={onScan} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={scanTitle ?? t("Сканувати карту")}><ScanLine className="h-3.5 w-3.5" /></button>}
              {onAdd && onAuto ? <SlotAddMenu onAdd={onAdd} onAuto={onAuto} />
                : onAdd && <button type="button" onClick={onAdd} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Додати")}><Plus className="h-3.5 w-3.5" /></button>}
              {requestCandidates && onRequest && <SlotSendButton candidates={requestCandidates} onPick={onRequest} title={requestTitle ?? t("Попросити подати")} />}
            </span>
          </span>
        </div>
        {reviewNote && <div className="pl-6 pt-0.5 text-xs text-rose-500">📝 {reviewNote}</div>}
      </div>
    );
  }
  const { doc, type } = state;
  const tone = docTone(state);
  const toneCls = DOC_TONE_CLS[tone];
  const dLeft = state.expiresAt ? daysUntil(state.expiresAt) : null;
  const ua = uaWorkDates(doc);
  const stateText = state.requested ? (doc.requestedAt ? `${t("немає")} · ${t("запрошено {date}", { date: fmtShortDate(doc.requestedAt) })}${doc.requestedBy == null ? " 🤖" : ""}${(doc.requestRemindCount ?? 0) > 0 ? ` · ${t("нагад.")} ${doc.requestRemindCount}` : ""}` : t("немає файлу"))
    : state.pending ? t("⏳ на перевірці")
    : state.expired ? (state.expiresAt ? t("прострочено {date}", { date: fmtDocDate(state.expiresAt) }) : t("прострочено")) // статус expired без дати (справа/ZWUA) — без null.slice
    // ZUS — пари за датами (зголошення #16): кожне зголошення показує СВІЙ стан, а не однакове «чинне до ZWUA»
    : doc.zus?.kind === "dereg" ? (doc.zus.regDate ? t("виреєстровано {date} · закрило зголошення від {reg}", { date: fmtDocDate(doc.zus.date), reg: fmtDocDate(doc.zus.regDate) }) : t("виреєстровано {date}", { date: fmtDocDate(doc.zus.date) }))
    : doc.zus?.kind === "reg" ? (doc.zus.status === "closed" ? t("зголошено {date} · діяло до {until}", { date: fmtDocDate(doc.zus.date), until: fmtDocDate(doc.zus.until) })
        : doc.zus.status === "replaced" ? t("зголошено {date} · замінене новішим зголошенням", { date: fmtDocDate(doc.zus.date) })
        : doc.zus.needsDereg ? t("зголошено {date} · потрібна ZWUA", { date: fmtDocDate(doc.zus.date) })
        : t("зголошено {date} · чинне", { date: fmtDocDate(doc.zus.date) }))
    : state.indefinite && type?.code === "zus_zwua" ? ((doc.issuedAt ?? doc.expiresAt) ? t("виреєстровано {date}", { date: fmtDocDate((doc.issuedAt ?? doc.expiresAt)!) }) : t("дата не вказана"))
    : state.indefinite && (type?.code === "zus_zua" || type?.code === "zus_zza") ? ((doc.issuedAt ?? doc.expiresAt) ? t("зголошено {date} · чинне до ZWUA", { date: fmtDocDate((doc.issuedAt ?? doc.expiresAt)!) }) : t("дата не вказана"))
    : type?.code === "stay_case_certificate" ? (doc.caseStatus === "submitted" || doc.caseStatus === "in_progress" || !doc.caseStatus
        ? (doc.submittedAt ? t("подано {date}", { date: fmtDocDate(doc.submittedAt) }) : t("справа в toku"))
        : t(CASE_STATUS_LABEL[doc.caseStatus]))
    // Powiadomienie (#66, #70): у рядку — дата початку праці з форми подачі (її звіряють з датою умови) і дата
    // подання, коли вона відома. «Праця від» як «подано» не показуємо — це різні дати
    : state.indefinite && type?.code === "powiadomienie_ua" && (ua.from || doc.submittedAt)
      ? [ua.from ? t("праця від {date}", { date: fmtDocDate(ua.from) }) + (ua.actual ? ` (${t("фактично {date}", { date: fmtDocDate(ua.actual) })})` : "") : null,
          doc.submittedAt ? t("подано {date}", { date: fmtDocDate(doc.submittedAt) }) : null, t("безстроково")].filter(Boolean).join(" · ")
    : state.indefinite ? t("безстроково")
    : state.expiresAt ? (expiryTone(dLeft, leadDaysCache) ? t("до {date} · {n} дн.", { date: fmtDocDate(state.expiresAt), n: dLeft ?? "" }) : t("до {date}", { date: fmtDocDate(state.expiresAt) }))
    : t("дата не вказана");
  const hasFile = !!doc.fileName;
  const employerName = doc.employerCompanyId != null ? (companies.find(c => c.id === doc.employerCompanyId)?.name ?? `#${doc.employerCompanyId}`) : null;
  return (
    <div className="border-b border-slate-50 px-4 py-2 text-sm last:border-0">
      <div className="flex flex-wrap items-center gap-2">
        {hasFile ? (
          <button type="button" onClick={() => onPreview?.(doc)} className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-red-600" title={t("Відкрити")}>
            <Icon className={`h-4 w-4 ${toneCls}`} />
          </button>
        ) : <Icon className={`h-4 w-4 shrink-0 ${toneCls}`} />}
        {hasFile ? (
          <button type="button" onClick={() => onPreview?.(doc)} className="font-medium text-slate-700 hover:text-red-600 hover:underline">{label}</button>
        ) : <span className="font-medium text-slate-700">{label}</span>}
        {subLabel && subLabel !== label && <span className="text-xs text-slate-400">{subLabel}</span>}
        {doc.source === "worker_bot" && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">{t("з бота")}</span>}
        {doc.caseStatus && <span title={t(CASE_STATUS_HINT[doc.caseStatus])} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">{t(CASE_STATUS_LABEL[doc.caseStatus])}</span>}
        {employerName && <span className="text-xs text-slate-400">{employerName}</span>}
        {doc.number && <span className="text-xs text-slate-400">№ {doc.number}</span>}
        {doc.fileUrl && <a href={doc.fileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-xs text-red-600 hover:underline">{t("посилання")} <ExternalLink className="h-3 w-3" /></a>}
        {doc.note && <span className="truncate text-xs text-slate-400" title={doc.note}>📝 {doc.note}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <span className={state.requested ? REQUESTED_PILL : `text-xs font-medium ${toneCls}`}>{stateText}</span>
          <span className="flex items-center gap-0.5">
            {canLegal && doc.status === "pending" && onVerify && onReject && (
              <>
                <button onClick={() => onVerify(doc)} className="rounded p-1 text-slate-400 hover:bg-emerald-50 hover:text-emerald-600" title={t("Підтвердити")}><ShieldCheck className="h-3.5 w-3.5" /></button>
                <button onClick={() => onReject(doc)} className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title={t("Відхилити")}><XCircle className="h-3.5 w-3.5" /></button>
              </>
            )}
            {onScan && <button type="button" onClick={onScan} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={scanTitle ?? t("Сканувати карту")}><ScanLine className="h-3.5 w-3.5" /></button>}
            {hasFile && (
              <>
                <a href={`/api/worker-documents/${doc.id}/file?download=1`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Скачати")}><Download className="h-3.5 w-3.5" /></a>
                <button onClick={() => printFile(`/api/worker-documents/${doc.id}/file`, doc.fileMime)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Друк")}><Printer className="h-3.5 w-3.5" /></button>
                {onSend && <button onClick={() => onSend(doc)} className="rounded p-1 text-slate-400 hover:bg-sky-50 hover:text-sky-600" title={t("Надіслати працівнику")}><Mail className="h-3.5 w-3.5" /></button>}
              </>
            )}
            {onEdit && <button onClick={() => onEdit(doc)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Редагувати")}><Pencil className="h-3.5 w-3.5" /></button>}
            {canLegal && onHistory && <button onClick={() => onHistory(doc)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={t("Історія")}><History className="h-3.5 w-3.5" /></button>}
            {onDelete && <button onClick={() => onDelete(doc)} className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title={t("Видалити")}><Trash2 className="h-3.5 w-3.5" /></button>}
            {requestCandidates && onRequest && <SlotSendButton candidates={requestCandidates} onPick={onRequest} title={requestTitle ?? t("Попросити подати")} />}
          </span>
        </span>
      </div>
      {doc.reviewNote && <div className="pl-6 pt-0.5 text-xs text-rose-500">📝 {doc.reviewNote}</div>}
    </div>
  );
}

// Попередні документи того самого слоту (зголошення #46): слот показує один «найкращий» документ, решта
// (старі powiadomienia, попередні візи/карти, минулі бадання) раніше не було видно взагалі — тепер за розгортанням.
function SlotOlder({ count, children }: { count: number; children: React.ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-slate-50 last:border-0">
      <button type="button" onClick={() => setOpen(o => !o)} className="flex w-full items-center gap-1 py-1 pl-10 pr-4 text-left text-xs text-slate-400 hover:text-slate-600">
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />} {t("ще {n} того самого типу", { n: count })}
      </button>
      {open && <div className="bg-slate-50/60 pl-6">{children}</div>}
    </div>
  );
}

// Секція «Документи»: фіксовані слоти + решта документів людини, що в слоти не потрапили;
// один макет рядка на все. Порядок — паспорт, потім за станом (підтверджені вгорі), див. rank().
function DocSlotList({ workerId, types, docs, companies, employers, obligations, nationality, requiresSanepid, globals, canLegal, onOpenDoc, onOpenEmpty, onAutoSubmit, onRequest, onHistory, onDelete, onVerify, onReject, onPreview, onSend, onScanCard, onScanPassport, onOpenContracts }: {
  workerId: number; types: DocumentType[]; docs: WorkerDocument[]; companies: Company[]; employers: DocEmployer[]; nationality: string | null; requiresSanepid: boolean;
  obligations?: WorkerLegality["obligations"]; onOpenContracts?: () => void;
  globals: LegalizationGlobals | undefined; canLegal: boolean;
  onOpenDoc: (doc: WorkerDocument) => void; onOpenEmpty: (type: DocumentType | null, restrictCodes?: string[], employerCompanyId?: number | null) => void;
  onAutoSubmit?: (companyId: number | null) => void; // Powiadomienie: «Автоматична подача» роботом praca.gov.pl (cap legalization)
  onRequest: (docTypeId: number) => void; onHistory: (doc: WorkerDocument) => void; onDelete: (doc: WorkerDocument) => void;
  onVerify: (doc: WorkerDocument) => void; onReject: (doc: WorkerDocument) => void; onPreview: (doc: WorkerDocument) => void;
  onSend: (doc: WorkerDocument) => void;
  onScanCard: () => void;
  onScanPassport: () => void;
}) {
  const t = useT();
  const items = docs
    .map(d => ({ doc: d, type: types.find(ty => ty.id === d.docTypeId) }))
    .filter((it): it is { doc: WorkerDocument; type: DocumentType } => !!it.type);
  const byCode = (code: string) => types.find(ty => ty.code === code) ?? null;
  const hasCode = (code: string) => items.some(it => it.type.code === code);
  const notNeeded = isEuNationality(nationality);
  const requestTitle = t("Попросити подати");

  // решта справжніх документів слоту (крім показаного) — рядками під ним за розгортанням (#46)
  const withOlder = (key: string, pool: typeof items, codes: string[], state: DocRowState, label: string, row: React.ReactNode) => {
    const shown = state.kind === "doc" ? state.doc.id : null;
    const rest = pool.filter(it => it.type.code && codes.includes(it.type.code) && it.doc.status !== "missing" && it.doc.id !== shown)
      .sort((a, b) => (b.doc.issuedAt ?? b.doc.expiresAt ?? "").localeCompare(a.doc.issuedAt ?? a.doc.expiresAt ?? "") || b.doc.id - a.doc.id);
    if (!rest.length) return row;
    return (
      <Fragment key={key}>
        {row}
        <SlotOlder count={rest.length}>
          {rest.map(it => (
            <DocRow key={it.doc.id} icon={docTypeIcon(it.type.icon)} label={label} subLabel={it.type.name !== label ? it.type.name : undefined} state={otherDocState(it.doc, it.type, globals)}
              canLegal={canLegal} companies={companies}
              onEdit={onOpenDoc} onHistory={onHistory} onDelete={onDelete} onVerify={onVerify} onReject={onReject} onPreview={onPreview} onSend={onSend} />
          ))}
        </SlotOlder>
      </Fragment>
    );
  };

  // Слот з фіксованим типом (Paszport/Student/Powiadomienie/Badania/Sanepid):
  // «Запросити» завжди пропонує саме цей тип (і коли документ уже є — «попросити
  // свіжий скан»); «Додати» редагує наявний missing-рядок запиту, якщо такий є,
  // інакше створює новий документ.
  const fixedSlot = (code: string, label: string, onScan?: () => void, scanTitle?: string) => {
    const type = byCode(code);
    if (!type) return null;
    const state = resolveDocSlot(items, [code], globals);
    const scanOnly = SCAN_ONLY_CODES.has(code) && !!onScan;
    // Powiadomienie з одним роботодавцем: «+» = завантажити (фірма профілю вже вибрана) АБО подати роботом
    const uaCompany = code === "powiadomienie_ua" ? employers[0]?.companyId ?? null : undefined;
    const onAdd = () => (state.kind === "empty" && state.requestedDoc && !scanOnly) ? onOpenDoc(state.requestedDoc) : onOpenEmpty(type, undefined, uaCompany);
    const onAuto = code === "powiadomienie_ua" && onAutoSubmit ? () => onAutoSubmit(uaCompany ?? null) : undefined;
    return { state, node: withOlder(code, items, [code], state, label, (
      <DocRow key={code} icon={docTypeIcon(type.icon)} label={label} state={state} canLegal={canLegal} companies={companies}
        requestCandidates={[type]} requestTitle={requestTitle}
        onAdd={scanOnly ? undefined : onAdd} onAuto={onAuto} onEdit={onOpenDoc} onRequest={onRequest} onHistory={onHistory} onDelete={onDelete}
        onVerify={onVerify} onReject={onReject} onPreview={onPreview} onSend={onSend} onScan={onScan} scanTitle={scanTitle} />
    )) };
  };

  // Слот ПО ФІРМІ (powiadomienie, рішення 20.09.2026): людина на двох фірмах має два документи —
  // окремий рядок на роботодавця; документ без фірми показуємо в рядку основної. «Додати»
  // відкриває модалку з уже вибраним роботодавцем, щоб движок зарахував документ саме цій фірмі.
  const employerSlot = (code: string, label: string, e: DocEmployer, inCompanyTab = false) => {
    const type = byCode(code);
    if (!type) return null;
    const own = items.filter(it => it.doc.employerCompanyId === e.companyId || (e.primary && it.doc.employerCompanyId == null));
    const state = resolveDocSlot(own, [code], globals);
    const onAdd = () => (state.kind === "empty" && state.requestedDoc) ? onOpenDoc(state.requestedDoc) : onOpenEmpty(type, undefined, e.companyId);
    return { state, node: withOlder(`${code}-${e.companyId}`, own, [code], state, label, (
      <DocRow key={`${code}-${e.companyId}`} icon={docTypeIcon(type.icon)} label={label} subLabel={inCompanyTab ? (e.source === "shift" ? t("з явок") : e.source === "contract" ? t("з умови") : undefined)
        : e.source === "shift" ? `${e.companyName} · ${t("з явок")}` : e.source === "contract" ? `${e.companyName} · ${t("з умови")}` : e.companyName} state={state} canLegal={canLegal} companies={companies}
        requestCandidates={[type]} requestTitle={requestTitle}
        onAdd={onAdd} onAuto={onAutoSubmit ? () => onAutoSubmit(e.companyId) : undefined} onEdit={onOpenDoc} onRequest={onRequest} onHistory={onHistory} onDelete={onDelete}
        onVerify={onVerify} onReject={onReject} onPreview={onPreview} onSend={onSend} />
   )) };
  };

  // Слот з кількома можливими типами (Karta pobytu/Zezwolenie): тип не
  // фіксований — обирається серед кодів слоту (за замовчуванням ті, що
  // підходять громадянству) або береться з наявного/раніше запрошеного.
  const multiSlot = (key: string, label: string, codes: string[], shortNames: Record<string, string>, fallbackIcon: any, onScan?: () => void,
    pool: typeof items = items, employerCompanyId?: number) => {
    const state: DocRowState = notNeeded ? { kind: "notneeded" } : resolveDocSlot(pool, codes, globals);
    const icon = state.kind === "doc" ? docTypeIcon(state.type?.icon) : fallbackIcon;
    const subLabel = state.kind === "doc" && state.type?.code
      ? (state.type.code === "decyzja_pobyt" ? (stayArticleOf(state.doc.attrs?.article)?.label.split(" — ")[0] ?? null) : (shortNames[state.type.code] ?? state.type.name)) : null;
    // «+» — вибір серед типів слоту (вкл. карти: сканер лишається швидким шляхом, ручне додавання — запасним);
    // слот з одним типом (Decyzja) — тип одразу обраний
    const onAdd = () => (state.kind === "empty" && state.requestedDoc)
      ? onOpenDoc(state.requestedDoc) : onOpenEmpty(codes.length === 1 ? byCode(codes[0]!) : null, codes, employerCompanyId);
    const slotTypes = types.filter(ty => ty.code && codes.includes(ty.code) && ty.isActive !== false);
    let candidates: DocumentType[] = [];
    if (state.kind === "doc" && state.type) candidates = [state.type];
    else if (state.kind === "empty" && state.requestedDoc?.docTypeId != null) candidates = slotTypes.filter(ty => ty.id === state.requestedDoc!.docTypeId);
    else if (state.kind === "empty") {
      const matching = slotTypes.filter(ty => typeMatchesNationality(ty, nationality));
      candidates = matching.length ? matching : slotTypes;
    }
    return { state, node: withOlder(employerCompanyId != null ? `${key}-${employerCompanyId}` : key, pool, state.kind === "notneeded" ? [] : codes, state, label, (
      <DocRow key={employerCompanyId != null ? `${key}-${employerCompanyId}` : key} icon={icon} label={label} subLabel={subLabel} state={state} canLegal={canLegal} companies={companies}
        requestCandidates={candidates} requestTitle={requestTitle}
        onAdd={state.kind !== "notneeded" ? onAdd : undefined} onEdit={onOpenDoc} onRequest={onRequest} onHistory={onHistory} onDelete={onDelete}
        onVerify={onVerify} onReject={onReject} onPreview={onPreview} onSend={onSend} onScan={state.kind !== "notneeded" ? onScan : undefined} />
   )) };
  };

  const otherDocsAll = [...docs]
    .filter(d => { const ty = d.docTypeId != null ? types.find(x => x.id === d.docTypeId) : null; return !ty?.code || !SLOT_CODES.has(ty.code); })
    .sort((a, b) => {
      const sa = types.find(ty => ty.id === a.docTypeId)?.sortOrder ?? 9999;
      const sb = types.find(ty => ty.id === b.docTypeId)?.sortOrder ?? 9999;
      return sa - sb || a.id - b.id;
    });
  const codeOf = (d: WorkerDocument) => (d.docTypeId != null ? types.find(x => x.id === d.docTypeId)?.code : null) ?? null;

  // Вкладки (21.12.2026, рішення власника — разом з макетом #86): «Загальні» — документи людини
  // (паспорт, віза, карта, PESEL, студент, badania); по вкладці на фірму — powiadomienie, дозволи,
  // ZUS і будь-який документ з цією фірмою-роботодавцем. Документ ZUS без фірми — до основної.
  const companyTabs: DocEmployer[] = [...employers];
  for (const d of docs) {
    const cid = d.employerCompanyId;
    if (cid == null || companyTabs.some(e => e.companyId === cid)) continue;
    companyTabs.push({ companyId: cid, companyName: companies.find(c => c.id === cid)?.name ?? `#${cid}`, primary: false });
  }
  const primaryCid = companyTabs.find(e => e.primary)?.companyId ?? companyTabs[0]?.companyId ?? null;
  const passport = fixedSlot("passport", t("Paszport"), onScanPassport, t("Сканувати паспорт"));
  const ownerOf = (d: WorkerDocument): number | null => d.employerCompanyId ?? (ZUS_DOC_CODES.has(codeOf(d) ?? "") ? primaryCid : null);
  const split = companyTabs.length > 0;

  // Порядок рядків (23.10.2026, прохання власника): Paszport завжди перший, далі — завантажені й
  // підтверджені документи (чинні), потім на перевірці, прострочені, порожні слоти, «не потрібно».
  // Усередині групи — сталий порядок слотів (sort стабільний).
  type SlotRow = { state: DocRowState; node: React.ReactNode };
  const rank = (st: DocRowState) => st.kind === "doc" ? (st.requested ? 3 : st.pending ? 1 : st.expired ? 2 : 0) : st.kind === "empty" ? 3 : 4;
  const otherRow = (doc: WorkerDocument): SlotRow => {
    const type = doc.docTypeId != null ? types.find(ty => ty.id === doc.docTypeId) ?? null : null;
    const state = otherDocState(doc, type, globals);
    // Тип «Inny» / без типу: назва документа — та, що вписав офіс (а не «Inny» на кожному рядку);
    // назва типу — дрібним підписом (прохання власника 27.10.2026)
    const custom = (!type || type.code === "other") && doc.title.trim() && doc.title.trim() !== type?.name;
    return { state, node: (
      <DocRow key={doc.id} icon={docTypeIcon(type?.icon)} label={custom ? doc.title : (type?.name ?? doc.title)} subLabel={custom ? type?.name : undefined} state={state}
        canLegal={canLegal} companies={companies}
        requestCandidates={type && type.isActive !== false ? [type] : undefined} requestTitle={requestTitle}
        onEdit={onOpenDoc} onHistory={onHistory} onDelete={onDelete} onVerify={onVerify} onReject={onReject} onPreview={onPreview} onSend={onSend} onRequest={type ? onRequest : undefined} />
    ) };
  };
  const general = (): SlotRow[] => {
    const rows: SlotRow[] = [];
    const add = (r: SlotRow | null | false) => { if (r) rows.push(r); };
    // PESEL файлом — іноземцям (у поляків він у dowodzie); показуємо й тоді, коли документ уже є
    add((nationality !== "poland" || hasCode("pesel")) && fixedSlot("pesel", t("PESEL")));
    add(multiSlot("wiza", t("Wiza"), WIZA_CODES, WIZA_SHORT, docTypeIcon("residence_card")));
    add(multiSlot("karta", t("Karta pobytu"), KARTA_POBYTU_CODES, KARTA_POBYTU_SHORT, IdCard, onScanCard));
    add(multiSlot("decyzja", t("Decyzja (pobyt)"), DECYZJA_CODES, {}, docTypeIcon("decision")));
    add((nationality === "ukraine" || hasCode("status_ukr")) && fixedSlot("status_ukr", t("Status UKR")));
    add(fixedSlot("student_cert", t("Student")));
    if (!split) {
      if (nationality === "ukraine") {
        if (employers.length > 1) employers.forEach(e => add(employerSlot("powiadomienie_ua", t("Powiadomienie"), e)));
        else add(fixedSlot("powiadomienie_ua", t("Powiadomienie")));
      }
      add(multiSlot("zezwolenie", t("Zezwolenie / Oświadczenie"), ZEZWOLENIE_CODES, ZEZWOLENIE_SHORT, FileSignature));
    }
    add(fixedSlot("medical_exam", t("Badania")));
    add(requiresSanepid && fixedSlot("sanepid", t("Sanepid")));
    for (const doc of otherDocsAll) if (!split || ownerOf(doc) == null) rows.push(otherRow(doc));
    return rows.sort((a, b) => rank(a.state) - rank(b.state));
  };
  const ofCompany = (e: DocEmployer): SlotRow[] => {
    const rows: SlotRow[] = [];
    const add = (r: SlotRow | null | false) => { if (r) rows.push(r); };
    if (nationality === "ukraine") add(employerSlot("powiadomienie_ua", t("Powiadomienie"), { ...e, primary: e.companyId === primaryCid }, true));
    // дозвіл на працю привʼязаний до роботодавця: документ цієї фірми (без фірми — до основної)
    const permitItems = items.filter(it => (it.doc.employerCompanyId ?? primaryCid) === e.companyId);
    const permit = notNeeded ? { kind: "notneeded" } as DocRowState : resolveDocSlot(permitItems, ZEZWOLENIE_CODES, globals);
    if (permit.kind !== "notneeded") {
      const ps = multiSlot("zezwolenie", t("Zezwolenie / Oświadczenie"), ZEZWOLENIE_CODES, ZEZWOLENIE_SHORT, FileSignature, undefined, permitItems, e.companyId);
      add(ps);
    }
    for (const doc of otherDocsAll) if (ownerOf(doc) === e.companyId) rows.push(otherRow(doc));
    return rows.sort((a, b) => rank(a.state) - rank(b.state));
  };
  // лічильник вкладки: що треба зробити (прострочене / терміново / на перевірці / запитано) і
  // обовʼязок движка по фірмі (powiadomienie), ще не виконаний
  const attention = (rows: SlotRow[], cid: number | null) => {
    let n = 0, red = false;
    for (const r of rows) {
      if (r.state.kind !== "doc") continue;
      const tone = docTone(r.state);
      if (tone === "expired" || tone === "urgent") { n++; red = true; } else if (tone === "pending" || tone === "requested") n++;
    }
    for (const o of obligations ?? []) {
      if (o.satisfied || (o.params?.companyId ?? null) !== cid || cid == null) continue;
      n++; if (o.overdue) red = true;
    }
    return { n, red };
  };

  const [scope, setScope] = useState<number | "general">("general");
  const generalRows = general();
  const companyRows = companyTabs.map(e => ({ e, rows: ofCompany(e) }));
  const active = scope === "general" ? null : companyRows.find(c => c.e.companyId === scope) ?? null;
  const shownRows = active ? active.rows : generalRows;
  const tabBtn = (key: number | "general", label: string, a: { n: number; red: boolean }) => (
    <button key={String(key)} type="button" role="tab" aria-selected={scope === key} onClick={() => setScope(key)}
      className={`-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-1.5 text-xs ${scope === key ? "border-slate-700 font-semibold text-slate-800" : "border-transparent text-slate-500 hover:text-slate-700"}`}>
      {label}
      {a.n > 0 && <span className={`rounded-full px-1.5 text-[10px] font-semibold ${a.red ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-700"}`}>{a.n}</span>}
    </button>
  );

  return (
    <div>
      {split && (
        <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-2" role="tablist">
          {tabBtn("general", t("Загальні"), attention([...(passport ? [passport] : []), ...generalRows], null))}
          {companyRows.map(({ e, rows }) => tabBtn(e.companyId, e.companyName, attention(rows, e.companyId)))}
        </div>
      )}
      {!active && passport?.node}
      {active && <CompanyPackageLine workerId={workerId} companyId={active.e.companyId} onOpenContracts={onOpenContracts} />}
      {shownRows.map(r => r.node)}
      {active && !shownRows.length && <div className="px-4 py-2 text-xs text-slate-400">{t("Документів цієї фірми ще немає")}</div>}
      <div className="flex items-center">
        <button type="button" onClick={() => onOpenEmpty(null, undefined, active?.e.companyId ?? null)} className="flex-1 px-4 py-1.5 text-left text-xs text-slate-400 hover:text-slate-600">
          {active ? t("+ документ фірми {name}", { name: active.e.companyName }) : t("+ інший документ")}
        </button>
        {/* 11.10.2026: попросити у працівника БУДЬ-ЯКИЙ активний тип каталогу (вкл. нові з Налаштувань), не лише слоти */}
        {canLegal && <RequestAnyDocButton types={types.filter(ty => ty.isActive !== false && !(ty.code && SLOT_CODES.has(ty.code)) && !docs.some(d => d.docTypeId === ty.id))} onPick={onRequest} />}
      </div>
    </div>
  );
}

// Сталий пакет фірми на її вкладці документів: лише статус і перехід на «Умови», де він живе
function CompanyPackageLine({ workerId, companyId, onOpenContracts }: { workerId: number; companyId: number; onOpenContracts?: () => void }) {
  const t = useT();
  const { data: contracts = [] } = useQuery<ContractSummary[]>({ queryKey: ["worker-contracts", workerId], queryFn: () => get(`/workers/${workerId}/contracts`), enabled: !!onOpenContracts });
  if (!onOpenContracts) return null;
  const today = new Date().toLocaleDateString("sv-SE");
  const pkgs = contracts.filter(c => c.factoryId == null && c.companyId === companyId && isCurrentContract(c, today));
  const main = pkgs.find(c => c.status === "signed") ?? pkgs.find(c => c.status === "worker_signed") ?? pkgs[0] ?? null;
  const st = main ? (CONTRACT_STATUS[main.status] ?? CONTRACT_STATUS.draft!) : null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-50 bg-slate-50/50 px-4 py-2 text-sm">
      <FileText className="h-4 w-4 text-slate-400" />
      <span className="font-medium text-slate-600">{t("Стандартний пакет")}</span>
      <span className="text-xs text-slate-400">ZUS · PIT · PPK · BHP · wniosek</span>
      {st ? <Badge color={st.color}>{t(st.label)}</Badge> : <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700">{t("немає")}</span>}
      <button type="button" onClick={onOpenContracts} className="ml-auto text-xs text-sky-700 hover:underline">{t("до умов")} →</button>
    </div>
  );
}

// «Попросити інший документ»: вибір типу з каталогу (активні, без слотів і без уже наявних рядків) →
// той самий запит у бот, що й у слотах (POST /workers/:id/documents/request → /docs/:token).
// «Запросити кілька документів» (22.10.2026): чекбокси по активних типах каталогу → по запиту на
// кожен тип ТИМ САМИМ ендпойнтом, що й один (послідовно, щоб повідомлення в бот ішли по черзі):
// працівник отримує окреме повідомлення на кожен документ (services/docRequests.ts).
function RequestDocsModal({ workerId, types, docs, onClose }: { workerId: number; types: DocumentType[]; docs: WorkerDocument[]; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const docByType = new Map<number, WorkerDocument>();
  for (const d of docs) if (d.docTypeId != null) docByType.set(d.docTypeId, d);
  const list = types.filter(ty => ty.isActive !== false).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const toggle = (id: number) => setPicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const send = useMutation({
    mutationFn: async () => {
      let sent = 0, notSent = 0;
      for (const ty of list) {
        if (!picked.has(ty.id)) continue;
        const r = await post<{ sent?: boolean }>(`/workers/${workerId}/documents/request`, { docTypeId: ty.id });
        if (r?.sent) sent++; else notSent++;
      }
      return { sent, notSent };
    },
    onSuccess: ({ sent, notSent }) => {
      qc.invalidateQueries({ queryKey: ["worker-docs", workerId] });
      if (notSent && !sent) toast.warning(t("Запити позначено, але в бот не надіслано — працівник не привʼязаний до Telegram"));
      else toast.success(t("Надіслано запитів у бот: {n}", { n: sent }) + (notSent ? ` · ${t("не надіслано: {n}", { n: notSent })}` : ""));
      onClose();
    },
    onError: (e: any) => { qc.invalidateQueries({ queryKey: ["worker-docs", workerId] }); toast.error(e.message); },
  });
  const stateOf = (d: WorkerDocument | undefined): string | null =>
    !d ? null
    : d.status === "pending" ? t("на перевірці")
    : d.status === "present" ? t("є в профілі")
    : d.requestedAt ? `${t("запитано")} ${new Date(d.requestedAt).toLocaleDateString("uk-UA")}`
    : null;
  return (
    <Modal open onClose={onClose} title={t("Запросити кілька документів")}>
      <p className="mb-3 text-sm text-slate-500">{t("Працівник отримає в бот окреме повідомлення на кожен обраний документ.")}</p>
      <div className="max-h-[55vh] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
        {list.map(ty => {
          const st = stateOf(docByType.get(ty.id));
          return (
            <label key={ty.id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-slate-50">
              <input type="checkbox" checked={picked.has(ty.id)} onChange={() => toggle(ty.id)} />
              <span className="flex-1 text-slate-700">{ty.name}</span>
              {st && <span className="text-xs text-slate-400">{st}</span>}
            </label>
          );
        })}
      </div>
      <div className="mt-4 flex items-center justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
        <Button disabled={!picked.size} loading={send.isPending} onClick={() => send.mutate()}>
          <Send className="h-3.5 w-3.5" /> {t("Запросити ({n})", { n: picked.size })}
        </Button>
      </div>
    </Modal>
  );
}

function RequestAnyDocButton({ types, onPick }: { types: DocumentType[]; onPick: (docTypeId: number) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<number | "">("");
  if (!types.length) return null;
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1 px-4 py-1.5 text-xs text-slate-400 hover:text-blue-600" title={t("Попросити у працівника документ, якого ще нема в профілі")}><Send className="h-3 w-3" /> {t("попросити інший документ")}</button>;
  return (
    <span className="inline-flex items-center gap-1 px-2">
      <Select value={pick} onChange={e => setPick(e.target.value ? Number(e.target.value) : "")} className="w-auto max-w-56 rounded px-1.5 py-0.5 text-xs">
        <option value="">{t("— тип документа —")}</option>
        {[...types].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id).map(ty => <option key={ty.id} value={ty.id}>{ty.name}</option>)}
      </Select>
      <button type="button" disabled={pick === ""} onClick={() => { if (pick !== "") { onPick(pick); setOpen(false); setPick(""); } }} className="rounded p-1 text-blue-600 hover:bg-blue-50 disabled:opacity-40" title={t("Попросити подати")}><Send className="h-3.5 w-3.5" /></button>
      <button type="button" onClick={() => { setOpen(false); setPick(""); }} className="rounded p-1 text-slate-400 hover:bg-slate-100" title={t("Скасувати")}><XCircle className="h-3.5 w-3.5" /></button>
    </span>
  );
}

// Модалка додавання/редагування: або редагуємо конкретний документ, або
// додаємо новий — з фіксованим типом (клік по плитці фіксованого слоту) або
// з обмеженим списком типів (клік по «Karta pobytu»/«Zezwolenie» — тип не
// фіксований, обирається серед кодів слоту, restrictCodes).
type DocModalState =
  | { mode: "add"; type: DocumentType | null; restrictCodes?: string[]; employerCompanyId?: number | null } // employerCompanyId — слот «по фірмі»
  | { mode: "edit"; doc: WorkerDocument };

// Роботодавець для слотів документів «по фірмі» (powiadomienie): фірма + чи основна
type DocEmployer = { companyId: number; companyName: string; primary: boolean; source?: "profile" | "contract" | "shift" };

function WorkerDocuments({ workerId, workerName, companies, nationality, factoryId, companyId, onOpenContracts }: { workerId: number; workerName: string; companies: Company[]; nationality: string | null; factoryId: number | null; companyId: number | null; onOpenContracts?: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const me = useMe();
  const canLegal = can(me, "legalization");
  const confirm = useConfirm();
  const { data: types = [] } = useQuery<DocumentType[]>({ queryKey: ["document-types"], queryFn: () => get("/document-types") });
  // Роботодавці людини (основна фабрика + чинні додаткові з worker_factories) — для
  // слота Powiadomienie ПО ФІРМІ (рішення 20.09.2026: Bimiz і Agram — два окремі документи)
  const { data: extraFactories = [] } = useQuery<WorkerFactory[]>({ queryKey: ["worker-factories", workerId], queryFn: () => get(`/workers/${workerId}/factories`) });
  const { data: docs = [], isLoading } = useQuery<WorkerDocument[]>({ queryKey: ["worker-docs", workerId], queryFn: () => get(`/workers/${workerId}/documents`), refetchOnWindowFocus: true, refetchInterval: 30_000 });
  const { data: factories = [] } = useQuery<Factory[]>({ queryKey: ["factories"], queryFn: () => get("/factories") });
  const { data: globals } = useQuery<LegalizationGlobals>({ queryKey: ["legalization-globals"], queryFn: () => get("/legalization/globals") });
  const { data: lgEmployers } = useQuery<WorkerLegality | null>({ queryKey: ["worker-legality", workerId], queryFn: () => get(`/workers/${workerId}/legality`) });
  const requiresSanepid = !!factories.find(f => f.id === factoryId)?.requiresSanepid;
  const employers: DocEmployer[] = (() => {
    const out: DocEmployer[] = [];
    const nameOf = (cid: number) => companies.find(c => c.id === cid)?.name ?? `#${cid}`;
    const mainF = factoryId != null ? factories.find(f => f.id === factoryId) : undefined;
    const primaryCid = mainF?.multiFirm ? companyId : (mainF?.companyId ?? companyId);
    if (primaryCid != null) out.push({ companyId: primaryCid, companyName: nameOf(primaryCid), primary: true });
    const today = new Date().toLocaleDateString("sv-SE");
    for (const r of extraFactories) {
      if ((r.validFrom && r.validFrom > today) || (r.validTo && r.validTo < today) || r.companyId == null) continue;
      if (out.some(e => e.companyId === r.companyId)) continue;
      out.push({ companyId: r.companyId, companyName: r.companyName ?? nameOf(r.companyId), primary: false });
    }
    // фірми з умов/явок поза профілем (#44) — окремий слот powiadomienia з позначкою джерела
    for (const e of lgEmployers?.employers ?? []) {
      if (e.companyId == null || (e.source ?? "profile") === "profile" || out.some(x => x.companyId === e.companyId)) continue;
      out.push({ companyId: e.companyId, companyName: e.companyName ?? nameOf(e.companyId), primary: false, source: e.source });
    }
    return out;
  })();
  const [docModal, setDocModal] = useState<DocModalState | null>(null);
  const [uaQueue, setUaQueue] = useState<UaQueueItem[] | null>(null);
  const [preview, setPreview] = useState<WorkerDocument | null>(null);
  const [auditFor, setAuditFor] = useState<WorkerDocument | null>(null);
  const [rejecting, setRejecting] = useState<WorkerDocument | null>(null);
  const [requestMany, setRequestMany] = useState(false);
  const [sendFor, setSendFor] = useState<WorkerDocument | null>(null);
  const [scanCard, setScanCard] = useState(false);
  const passportInputRef = useRef<HTMLInputElement>(null);
  // deep-link з задачі («Як вирішити»): ?open=scan-card | add-doc | add-doc:<typeId>
  useEffect(() => {
    const o = new URLSearchParams(window.location.search).get("open");
    if (!o) return;
    if (o === "scan-card") setScanCard(true);
    const m = o.match(/^add-doc(?::(\d+))?$/);
    if (m && (types.length || !m[1])) setDocModal({ mode: "add", type: m[1] ? types.find(x => x.id === Number(m[1])) ?? null : null });
  }, [types.length]);
  const passportScan = useMutation({
    mutationFn: (file: File) => { const fd = new FormData(); fd.append("file", file); return upload(`/workers/${workerId}/passport-scan`, fd); },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["worker-docs", workerId] }); qc.invalidateQueries({ queryKey: ["worker-legality", workerId] });
      qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-questionnaire", workerId] });
      toast.success(t("Паспорт розпізнано — документ і анкета оновлені"));
    },
    onError: (e: any) => toast.error(e.message),
  });
  // «Легалізація» на профілі рахує на льоту з кешу — будь-яка зміна документа
  // (нова, дата, статус, верифікація, відхилення) мусить скинути й цей кеш.
  // будь-яка зміна документів оновлює і шапку профілю (національність/дата нар./статус), не лише список
  const inv = () => { qc.invalidateQueries({ queryKey: ["worker-docs", workerId] }); qc.invalidateQueries({ queryKey: ["worker-legality", workerId] }); qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); };
  const remove = useMutation({ mutationFn: (id: number) => del(`/worker-documents/${id}`), onSuccess: () => { inv(); toast.success(t("Видалено")); }, onError: (e: any) => toast.error(e.message) });
  // підтверджено паспорт, що розходиться з анкетою → модалка «оновити анкету?» (services/passportSync.ts)
  const [passportDiff, setPassportDiff] = useState<PassportDiff | null>(null);
  const verify = useMutation({
    mutationFn: (id: number) => post<{ questionnaireDiff?: PassportDiff | null }>(`/worker-documents/${id}/verify`),
    onSuccess: (d) => { inv(); toast.success(t("Підтверджено")); if (d?.questionnaireDiff) setPassportDiff(d.questionnaireDiff); },
    onError: (e: any) => toast.error(e.message),
  });
  const applyPassport = useMutation({
    mutationFn: (docId: number) => post(`/worker-documents/${docId}/apply-to-questionnaire`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["worker-questionnaire", workerId] }); qc.invalidateQueries({ queryKey: ["worker-changes"] });
      toast.success(t("Анкету оновлено даними нового паспорта")); setPassportDiff(null);
    },
    onError: (e: any) => toast.error(e.message),
  });
  const reject = useMutation({
    mutationFn: (v: { id: number; note: string }) => post(`/worker-documents/${v.id}/reject`, { note: v.note }),
    onSuccess: () => { inv(); setRejecting(null); toast.success(t("Відхилено")); },
    onError: (e: any) => toast.error(e.message),
  });
  const request = useMutation({
    mutationFn: (docTypeId: number) => post(`/workers/${workerId}/documents/request`, { docTypeId }),
    onSuccess: () => { inv(); toast.success(t("Запит на подання надіслано")); },
    onError: (e: any) => toast.error(e.message),
  });
  // Запросити на скан паспорта (якщо ще нема) + анкету — anketa-токен,
  // routes/passportScan.ts сам вирішує чи показувати крок сканування.
  // Той самий best-effort патерн, що «Надіслати на підпис» у WorkerContracts.
  const docsInvite = useMutation({
    mutationFn: () => post<{ notified: boolean; link: string }>(`/workers/${workerId}/docs-invite`),
    onSuccess: r => {
      if (r.notified) toast.success(t("Надіслано працівнику в Telegram")); else linkNotSentToast(r.link, t);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const recompute = useMutation({
    mutationFn: () => post<WorkerLegality>(`/workers/${workerId}/legality/recompute`),
    onSuccess: (data) => { qc.setQueryData(["worker-legality", workerId], data); toast.success(t("Перераховано")); },
    onError: (e: any) => toast.error(e.message),
  });

  const docByType = new Map<number, WorkerDocument>();
  for (const d of docs) if (d.docTypeId != null) docByType.set(d.docTypeId, d);
  const missingRequired = types.filter(ty => ty.required && !docByType.has(ty.id)).length;

  return (
    <>
      <Section icon={Scale} title={t("Легалізація і документи")}
        extra={missingRequired > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-600"><AlertTriangle className="h-3 w-3" /> {t("бракує {n}", { n: missingRequired })}</span>}
        action={
          <div className="flex items-center gap-1.5">
            {canLegal && (
              <Button variant="secondary" className="px-2 py-1 text-xs" loading={recompute.isPending} onClick={() => recompute.mutate()}>
                <RefreshCw className="h-3.5 w-3.5" /> {t("Перерахувати")}
              </Button>
            )}
            {canLegal && (
              <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setRequestMany(true)}>
                <Send className="h-3.5 w-3.5" /> {t("Запросити кілька документів")}
              </Button>
            )}
            <Button variant="secondary" className="px-2 py-1 text-xs" loading={docsInvite.isPending} onClick={() => docsInvite.mutate()}>{t("Запросити на скан+анкету")}</Button>
            <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setDocModal({ mode: "add", type: null })}><Plus className="h-3.5 w-3.5" /> {t("Документ")}</Button>
          </div>
        }
        empty={t("Немає документів. Додайте типи в Налаштуваннях → Документи.")}>
        <LegalitySummary workerId={workerId} />
        <DateWarnings workerId={workerId} />
        <div className="border-t border-slate-100" />
        {isLoading ? <Spinner /> : (
          <DocSlotList workerId={workerId} types={types} docs={docs} companies={companies} employers={employers} obligations={lgEmployers?.obligations} onOpenContracts={onOpenContracts} nationality={nationality} requiresSanepid={requiresSanepid} globals={globals} canLegal={canLegal}
            onOpenDoc={doc => setDocModal({ mode: "edit", doc })}
            onOpenEmpty={(type, restrictCodes, employerCompanyId) => setDocModal({ mode: "add", type, restrictCodes, employerCompanyId })}
            onAutoSubmit={canLegal ? companyId => setUaQueue([{ workerId, companyId, name: workerName }]) : undefined}
            onRequest={docTypeId => request.mutate(docTypeId)}
            onHistory={doc => setAuditFor(doc)}
            onDelete={async doc => { if (await confirm({ title: t("Видалити документ?"), danger: true, confirmText: t("Видалити") })) remove.mutate(doc.id); }}
            onVerify={doc => verify.mutate(doc.id)}
            onReject={doc => setRejecting(doc)}
            onPreview={doc => setPreview(doc)}
            onSend={doc => setSendFor(doc)}
            onScanCard={() => setScanCard(true)}
            onScanPassport={() => passportInputRef.current?.click()} />
        )}
        {/* скан паспорта зі слоту — той самий POST /workers/:id/passport-scan, що в анкеті (OCR → документ + анкета + профіль) */}
        <input ref={passportInputRef} type="file" accept="image/*,application/pdf" capture="environment" className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) passportScan.mutate(f); e.target.value = ""; }} />
      </Section>
      {sendFor && <SendFileModal workerId={workerId} title={sendFor.title} endpoint={`/worker-documents/${sendFor.id}/send`} onClose={() => setSendFor(null)} />}
      {scanCard && <ResidenceCardScanModal workerId={workerId} types={types} onClose={() => setScanCard(false)} onSaved={() => { inv(); setScanCard(false); }} />}
      {docModal && (
        <DocModal workerId={workerId}
          doc={docModal.mode === "edit" ? docModal.doc : null}
          type={docModal.mode === "add" ? docModal.type : null}
          restrictCodes={docModal.mode === "add" ? docModal.restrictCodes ?? null : null}
          defaultEmployerCompanyId={docModal.mode === "add" ? docModal.employerCompanyId ?? null : null}
          types={types} companies={companies} factories={factories} allDocs={docs} canLegal={canLegal} nationality={nationality} globals={globals}
          onClose={() => setDocModal(null)} onSaved={() => { inv(); setDocModal(null); }} />
      )}
      {/* «Автоматична подача» з плюсика Powiadomienie — робот praca.gov.pl без задачі ступеня 2 (14.10.2026) */}
      {uaQueue && <UaSubmitFlow taskId={null} queue={uaQueue} onClose={() => setUaQueue(null)} onDone={() => { inv(); qc.invalidateQueries({ queryKey: ["worker-legality"] }); }} />}
      {preview && <DocPreviewModal doc={preview} onClose={() => setPreview(null)} canRotate={canLegal || can(me, "editData") || can(me, "workerDocs")} />}
      {requestMany && <RequestDocsModal workerId={workerId} types={types} docs={docs} onClose={() => setRequestMany(false)} />}
      {passportDiff && <PassportAnketaSyncModal diff={passportDiff} applying={applyPassport.isPending} onApply={() => applyPassport.mutate(passportDiff.documentId)} onClose={() => setPassportDiff(null)} />}
      {rejecting && (
        <RejectDocModal doc={rejecting} loading={reject.isPending} onClose={() => setRejecting(null)}
          onReject={note => reject.mutate({ id: rejecting.id, note })} />
      )}
      {auditFor && <DocumentAuditModal documentId={auditFor.id} title={auditFor.title} onClose={() => setAuditFor(null)} />}
    </>
  );
}

// Відхилення документа на перевірці — причина обов'язкова (services/*: reject
// вимагає note, статус повертається на missing, щоб рядок знову засвітився).
function RejectDocModal({ doc, loading, onClose, onReject }: { doc: WorkerDocument; loading: boolean; onClose: () => void; onReject: (note: string) => void }) {
  const t = useT();
  const [note, setNote] = useState("");
  return (
    <Modal open onClose={onClose} title={t("Відхилити документ")}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">{doc.title}</p>
        <div><Label>{t("Причина відхилення")}</Label><Textarea value={note} onChange={e => setNote(e.target.value)} rows={3} placeholder={t("Що не так із документом")} /></div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button variant="danger" loading={loading} disabled={!note.trim()} onClick={() => onReject(note.trim())}>{t("Відхилити")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// Клік по іконці/назві документа — перегляд одразу на сайті (фото/PDF —
// вбудовано, без переходу в нову вкладку). filePath уже віддається сервером з
// Content-Disposition: inline (routes/admin-api.ts), тож просте <img>/<iframe>
// на цей самий URL не тригерить завантаження.
// Перегляд файлу документа: «Скачати» завжди; фото — поворот у вигляді + «Зберегти поворот»,
// PDF — поворот сторінки (POST /worker-documents/:id/rotate, 22.10.2026). ver — обхід кешу
// перегляду після повороту (файл той самий URL).
function DocPreviewModal({ doc, onClose, canRotate }: { doc: WorkerDocument; onClose: () => void; canRotate?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [ver, setVer] = useState(0);
  const [page, setPage] = useState("1");
  const base = `/api/worker-documents/${doc.id}/file`;
  const url = ver ? `${base}?v=${ver}` : base;
  const isImage = !!doc.fileMime?.startsWith("image/");
  const isPdf = doc.fileMime === "application/pdf";
  const prevFiles = (Array.isArray(doc.attrs?.previousFiles) ? doc.attrs!.previousFiles : []) as { fileName: string | null; replacedAt: string }[];
  const rotate = async (degrees: 90 | 180 | 270, pg?: number) => {
    try {
      await post(`/worker-documents/${doc.id}/rotate`, { degrees, page: pg ?? null });
      setVer(Date.now()); qc.invalidateQueries({ queryKey: ["worker-docs", doc.workerId] });
      toast.success(t("Поворот збережено"));
      return true;
    } catch (e: any) { toast.error(e.message); return false; }
  };
  return (
    <Modal open onClose={onClose} title={doc.title} size="xl">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {isPdf && canRotate && (
          <span className="inline-flex items-center gap-1 text-xs text-slate-500">
            {t("Повернути сторінку №")}
            <input type="number" min={1} value={page} onChange={e => setPage(e.target.value)} className="w-14 rounded border border-slate-300 px-1 py-0.5 text-xs" />
            <button type="button" onClick={() => void rotate(270, Number(page) || 1)} className="rounded p-1 hover:bg-slate-100" title={t("Повернути вліво")}><RotateCcw className="h-3.5 w-3.5" /></button>
            <button type="button" onClick={() => void rotate(90, Number(page) || 1)} className="rounded p-1 hover:bg-slate-100" title={t("Повернути вправо")}><RotateCw className="h-3.5 w-3.5" /></button>
          </span>
        )}
        <a href={`${base}?download=1`} className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100">
          <Download className="h-3.5 w-3.5" /> {t("Скачати")}
        </a>
      </div>
      {/* попередні версії файлу (attrs.previousFiles) — замінений файл не зникає (26.10.2026) */}
      {prevFiles.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
          <span>{t("Попередні версії файлу")}:</span>
          {prevFiles.map((p, i) => (
            <a key={i} href={`${base}/prev/${i}?download=1`} className="inline-flex items-center gap-1 text-slate-600 hover:text-red-600 hover:underline" title={p.fileName ?? ""}>
              <Download className="h-3 w-3" /> {fmtDocDate(p.replacedAt.slice(0, 10))}{p.fileName ? ` · ${p.fileName}` : ""}
            </a>
          ))}
        </div>
      )}
      {isImage ? (
        <ZoomImage src={url} alt={doc.title} className="h-[78vh]" downloadUrl={`${base}?download=1`} onSaveRotation={canRotate ? (d) => rotate(d) : undefined} />
      ) : isPdf ? (
        <iframe key={ver} src={url} title={doc.title} className="h-[78vh] w-full rounded-lg border border-slate-200" />
      ) : (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <p className="text-sm text-slate-500">{t("Перегляд неможливий для цього типу файлу.")}</p>
          <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-red-600 hover:underline">
            {t("Відкрити в новій вкладці")} <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      )}
    </Modal>
  );
}

// Банківські рахунки працівника: перекази на ці IBAN-и класифікуються у витягах
// як ЗП/аванси навіть без ключових слів у призначенні. Більшість підтягується
// автоматично з зарплатних переказів; тут — перегляд і ручні правки.
// «Основний» рахунок показується в авансах і піде у файл виплат онлайн-банкінгу.
function WorkerBankAccounts({ workerId }: { workerId: number }) {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [iban, setIban] = useState("");
  const me = useMe();
  const canManage = can(me, "editData") || can(me, "advances") || can(me, "workerPay"); // як BANK_RW на сервері (#53)
  const { data: rows = [], isLoading } = useQuery<{ id: number; iban: string; source: string; isPrimary: boolean }[]>({
    queryKey: ["worker-bank-accounts", workerId], queryFn: () => get(`/workers/${workerId}/bank-accounts`),
  });
  const inv = () => qc.invalidateQueries({ queryKey: ["worker-bank-accounts", workerId] });
  const add = useMutation({
    mutationFn: () => post(`/workers/${workerId}/bank-accounts`, { iban }),
    onSuccess: () => { inv(); setIban(""); toast.success(t("Рахунок додано")); },
    onError: (e: any) => toast.error(e.message),
  });
  const setPrimary = useMutation({
    mutationFn: (id: number) => post(`/worker-bank-accounts/${id}/primary`),
    onSuccess: inv, onError: (e: any) => toast.error(e.message),
  });
  const remove = useMutation({ mutationFn: (id: number) => del(`/worker-bank-accounts/${id}`), onSuccess: inv, onError: (e: any) => toast.error(e.message) });

  return (
    <Section icon={Wallet} title={t("Банківські рахунки (для ЗП/авансів)")}>
      {isLoading ? <Spinner /> : (
        <div>
          {rows.map(r => (
            <div key={r.id} className="flex items-center gap-2 border-b border-slate-50 px-4 py-1.5 text-sm last:border-0">
              <span className="tabular-nums text-slate-700">{fmtIban(r.iban)}</span>
              <span className="text-[10px] uppercase text-slate-400">{r.source === "auto" ? t("авто") : r.source === "questionnaire" ? t("з анкети") : t("ручна")}</span>
              {r.isPrimary ? (
                <Badge color="green">{t("основний")}</Badge>
              ) : canManage && (
                <button className="rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-emerald-50 hover:text-emerald-700"
                  onClick={() => setPrimary.mutate(r.id)} disabled={setPrimary.isPending}>
                  {t("зробити основним")}
                </button>
              )}
              {canManage && <button className="ml-auto rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                onClick={async () => { if (await confirm({ title: t("Видалити рахунок?"), danger: true, confirmText: t("Видалити") })) remove.mutate(r.id); }}>
                <Trash2 className="h-3.5 w-3.5" />
              </button>}
            </div>
          ))}
          {!rows.length && <div className="px-4 pt-2 text-sm text-slate-400">{t("Рахунків ще немає — підтягнуться з зарплатних переказів або додай вручну.")}</div>}
          {canManage && <div className="flex items-center gap-2 px-4 py-2">
            <Input value={iban} onChange={e => setIban(e.target.value)} placeholder="PL00 0000…" className="w-72" />
            <Button variant="secondary" className="px-2 py-1 text-xs" disabled={iban.replace(/\W/g, "").length < 15 || add.isPending} onClick={() => add.mutate()}>
              <Plus className="h-3.5 w-3.5" /> {t("Додати")}
            </Button>
          </div>}
        </div>
      )}
    </Section>
  );
}

// код.status_ukr + деякі legal-поля (validFrom/issuedAt/.../laborMarketAccess) —
// шляються окремим PATCH .../legal і доступні лише canLegal; number/expiresAt/
// title/status — базові поля документа, редагує будь-хто з доступом до профілю.
const LEGAL_FIELD_KEYS = new Set<DocFieldKey>(["validFrom", "issuedAt", "issuer", "employerCompanyId", "caseStatus", "submittedAt", "caseNumber", "decisionAt", "laborMarketAccess",
  "factory", "dateFromActual", "hoursPerMonth", "hourlyRate", "position", "kzis"]); // UA-поля йдуть лише через /legal — без cap вимкнені, а не губляться мовчки

// Чиста календарна арифметика через UTC-якір (без toISOString() від "зараз" —
// тут дата вже рядок, зсуву TZ немає; те саме, що daysUntil у lib/legality.ts).
function addDaysStr(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

// Поспарувати текст/дата-поля по 2 в рядок для компактності; company/caseStatus/
// boolean завжди на весь рядок (не пасують до вузької колонки).
function pairFields(fields: DocField[]): DocField[][] {
  const rows: DocField[][] = [];
  let buf: DocField[] = [];
  for (const f of fields) {
    if ((f.kind === "text" || f.kind === "date" || f.kind === "number") && !f.school) {
      buf.push(f);
      if (buf.length === 2) { rows.push(buf); buf = []; }
    } else {
      if (buf.length) { rows.push(buf); buf = []; }
      rows.push([f]);
    }
  }
  if (buf.length) rows.push(buf);
  return rows;
}

function DocModal({ workerId, doc, type, restrictCodes, defaultEmployerCompanyId = null, types, companies, factories = [], canLegal, nationality, globals, onClose, onSaved }: {
  workerId: number; doc: WorkerDocument | null; type: DocumentType | null; restrictCodes: string[] | null; defaultEmployerCompanyId?: number | null;
  types: DocumentType[]; companies: Company[]; factories?: Factory[]; allDocs: WorkerDocument[]; canLegal: boolean;
  nationality: string | null; globals: LegalizationGlobals | undefined; onClose: () => void; onSaved: () => void;
}) {
  const t = useT();
  const isEdit = !!doc;
  const [docTypeId, setDocTypeId] = useState(doc?.docTypeId != null ? String(doc.docTypeId) : (type ? String(type.id) : ""));
  const [title, setTitle] = useState(doc?.title ?? "");
  const [status, setStatus] = useState(doc?.status ?? "present");
  const [number, setNumber] = useState(doc?.number ?? "");
  // ZWUA: дата виреєстрування живе в issuedAt; ранні записи мали її в expiresAt — переносимо при редагуванні
  const zwuaDoc = !!doc && ["zus_zwua", "zus_zua", "zus_zza"].includes(types.find(ty => ty.id === doc.docTypeId)?.code ?? ""); // ZUA/ZZA — та сама логіка (дата зголошення в issuedAt, 28.10.2026)
  // status_ukr: строк — лише з правила (поле заблоковане), стару імпортну дату в стейт не беремо,
  // щоб збереження її не повертало в базу
  const ukrDoc = !!doc && types.find(ty => ty.id === doc.docTypeId)?.code === "status_ukr";
  const [expiresAt, setExpiresAt] = useState(zwuaDoc || ukrDoc ? "" : doc?.expiresAt ?? "");
  const [fileUrl, setFileUrl] = useState(doc?.fileUrl ?? "");
  const [note, setNote] = useState(doc?.note ?? "");
  const [files, setFiles] = useState<File[]>([]); // кілька фото/PDF → один PDF на сервері (22.10.2026)
  const [appendPages, setAppendPages] = useState(false); // дописати сторінки до наявного файлу замість заміни
  // Легалізація: строки/справа/роботодавець — окремий PATCH .../legal (cap legalization).
  const [validFrom, setValidFrom] = useState(doc?.validFrom ?? "");
  const [issuedAt, setIssuedAt] = useState(doc?.issuedAt ?? (zwuaDoc ? doc?.expiresAt ?? "" : ""));
  const [issuer, setIssuer] = useState(doc?.issuer ?? "");
  const [employerCompanyId, setEmployerCompanyId] = useState(doc?.employerCompanyId != null ? String(doc.employerCompanyId) : defaultEmployerCompanyId != null ? String(defaultEmployerCompanyId) : "");
  // caseStatus за замовчуванням "submitted" — лише для stay_case_certificate
  // (єдиний тип із цим полем у каталозі), не для решти типів документа.
  const [caseStatus, setCaseStatus] = useState<CaseStatus | "">(doc?.caseStatus ?? (!doc && type?.code === "stay_case_certificate" ? "submitted" : ""));
  const [submittedAt, setSubmittedAt] = useState(doc?.submittedAt ?? "");
  const [caseNumber, setCaseNumber] = useState(doc?.caseNumber ?? "");
  const [decisionAt, setDecisionAt] = useState(doc?.decisionAt ?? "");
  const [replacesDocumentId] = useState(doc?.replacesDocumentId != null ? String(doc.replacesDocumentId) : "");
  const [laborMarketAccess, setLaborMarketAccess] = useState<boolean>(!!(doc?.attrs?.laborMarketAccess));
  // Тип навчання (student_cert, attrs.studyMode) — select-поле, читається/пишеться
  // через getStr/setStr нижче, як звичайне текстове поле (щоб потрапляти в required-перевірку).
  const [studyMode, setStudyMode] = useState<string>((doc?.attrs?.studyMode as string | undefined) ?? "");
  const [purpose, setPurpose] = useState<string>((doc?.attrs?.purpose as string | undefined) ?? ""); // мета TRC (attrs.purpose)
  const [article, setArticle] = useState<string>((doc?.attrs?.article as string | undefined) ?? ""); // стаття decyzji (attrs.article, lib/stayArticles.ts)
  // заклад довідки студента / диплома з RAD-on (#86): attrs.schoolUuid + ручна перевірка офісу attrs.schoolManualOk {by, at}
  const [schoolUuid, setSchoolUuid] = useState<string | null>((doc?.attrs?.schoolUuid as string | undefined) ?? null);
  const [schoolManualOk, setSchoolManualOk] = useState<boolean>(!!doc?.attrs?.schoolManualOk);
  // powiadomienie_ua: фабрика/фактичний перший день/години/ставка/посада/KZiS — attrs, як пише робот praca.gov.pl
  const UA_ATTR_KEYS = ["factory", "dateFromActual", "hoursPerMonth", "hourlyRate", "position", "kzis"] as const;
  type UaAttrKey = typeof UA_ATTR_KEYS[number];
  const isUaAttr = (k: DocFieldKey): k is UaAttrKey => (UA_ATTR_KEYS as readonly string[]).includes(k);
  const [uaAttrs, setUaAttrs] = useState<Record<UaAttrKey, string>>(() => Object.fromEntries(UA_ATTR_KEYS.map(k => [k, doc?.attrs?.[k] == null ? "" : String(doc.attrs[k])])) as Record<UaAttrKey, string>);
  const robotSub = doc?.attrs?.source === "praca_gov_robot" ? Number(doc.attrs.submissionId) || null : null;
  const [showAllTypes, setShowAllTypes] = useState(false);
  const selectedType = types.find(ty => String(ty.id) === docTypeId) ?? type ?? null;
  const fields = fieldsFor(selectedType);
  const { data: schoolList } = useSchools(fields.some(f => f.school));
  // «Власний» документ без каталожного типу або тип other — редагована назва
  // й ручний статус (present/missing/expired/pending); для каталожних типів
  // статус визначають дати й верифікація, поле ховаємо (відгук власника 03.09.2026).
  const isCustomType = !selectedType || selectedType.code === "other";
  const effectiveTitle = isCustomType ? title : selectedType!.name;
  const hasNumberField = fields.some(f => f.key === "number");

  // Список типів: обмежений слотом (restrictCodes), активний АБО вже обраний,
  // і — за замовчуванням — той, що підходить громадянству (перемикач знімає фільтр).
  const restrictSet = restrictCodes?.length ? new Set(restrictCodes) : null;
  const typeOptions = types.filter(ty => {
    if (String(ty.id) === docTypeId) return true;
    if (ty.isActive === false) return false;
    if (!doc && !restrictSet && SCAN_ONLY_CODES.has(ty.code ?? "")) return false; // новий паспорт/карта — сканом; з «+» слоту Karta pobytu — і вручну
    if (restrictSet && !restrictSet.has(ty.code ?? "")) return false;
    if (!showAllTypes && !typeMatchesNationality(ty, nationality)) return false;
    return true;
  });
  const CATEGORY_ORDER = Object.keys(DOC_CATEGORY_LABEL) as (keyof typeof DOC_CATEGORY_LABEL)[];
  const groupedTypes = CATEGORY_ORDER.map(cat => ({ cat, list: typeOptions.filter(ty => ty.category === cat) })).filter(g => g.list.length > 0);
  // «+» слоту з кількома типами (Karta pobytu, Wiza): «власного» пункту нема — одразу перший тип слоту;
  // інакше select показував перший пункт, а зберігався документ без типу (16.10.2026)
  const firstSlotTypeId = restrictSet ? groupedTypes[0]?.list[0]?.id ?? null : null;
  useEffect(() => {
    if (!docTypeId && firstSlotTypeId != null) setDocTypeId(String(firstSlotTypeId));
  }, [firstSlotTypeId]); // eslint-disable-line react-hooks/exhaustive-deps
  const natsText = (ty: DocumentType) => ty.appliesToNationalities?.length
    ? ty.appliesToNationalities.map(g => t(NAT_GROUP_LABEL[g] ?? natLabel(g) ?? g)).join(", ")
    : t("усіх");
  const typeOptionLabel = (ty: DocumentType) => {
    const marks = `${ty.grantsStay ? "🏠" : ""}${ty.grantsWork ? "💼" : ""}`;
    return `${ty.name}${marks ? " " + marks : ""} — ${t("для")}: ${natsText(ty)}`;
  };

  const getStr = (key: DocFieldKey): string => {
    switch (key) {
      case "number": return number;
      case "validFrom": return validFrom ?? "";
      case "expiresAt": return expiresAt ?? "";
      case "issuedAt": return issuedAt ?? "";
      case "issuer": return issuer;
      case "caseNumber": return caseNumber;
      case "submittedAt": return submittedAt ?? "";
      case "decisionAt": return decisionAt ?? "";
      case "employerCompanyId": return employerCompanyId;
      case "caseStatus": return caseStatus; // без цього required-перевірка не бачила обраний статус справи (баг 10.09.2026)
      case "studyMode": return studyMode;
      case "purpose": return purpose;
      case "article": return article;
      default: return isUaAttr(key) ? uaAttrs[key] : "";
    }
  };
  const setStr = (key: DocFieldKey, v: string) => {
    switch (key) {
      case "number": setNumber(v); break;
      case "issuedAt": setIssuedAt(v); break;
      case "issuer": setIssuer(v); break;
      case "caseNumber": setCaseNumber(v); break;
      case "submittedAt": setSubmittedAt(v); break;
      case "decisionAt": setDecisionAt(v); break;
      case "employerCompanyId": setEmployerCompanyId(v); break;
      case "studyMode": setStudyMode(v); break;
      case "purpose": setPurpose(v); break;
      case "article": { setArticle(v); const a = stayArticleOf(v); if (a) setPurpose(a.purpose); break; } // мета — зі статті
      case "expiresAt": setExpiresAt(v); break;
      case "validFrom": {
        setValidFrom(v);
        // oświadczenie: порожній «До» автопідставляється як «Від» + 730 днів.
        const expField = fields.find(f => f.key === "expiresAt");
        if (expField?.auto === "plus730" && !expiresAt && v) setExpiresAt(addDaysStr(v, 730));
        break;
      }
      default: if (isUaAttr(key)) setUaAttrs(a => ({ ...a, [key]: v }));
    }
  };
  const fieldDisabled = (f: DocField) => LEGAL_FIELD_KEYS.has(f.key) && !f.open && !canLegal;

  const renderField = (f: DocField) => {
    const req = f.required && <span className="ml-1 text-rose-500">*</span>;
    if (f.auto === "ukrEnd") {
      return (
        <div key={f.key}>
          <Label>{t(f.label)}</Label>
          <Input value={globals?.ukrStatusEnd ?? ""} disabled />
          {f.hint && <p className="mt-0.5 text-[11px] text-slate-400">{t(f.hint)}: {globals?.ukrStatusEnd ?? "—"}</p>}
        </div>
      );
    }
    if (f.kind === "boolean") {
      return (
        <label key={f.key} className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={laborMarketAccess} disabled={fieldDisabled(f)} onChange={e => setLaborMarketAccess(e.target.checked)} />
          {t(f.label)}
        </label>
      );
    }
    if (f.kind === "select") {
      return (
        <div key={f.key}><Label>{t(f.label)}{req}</Label>
          <Select value={getStr(f.key)} disabled={fieldDisabled(f)} onChange={e => setStr(f.key, e.target.value)}>
            <option value="">—</option>
            {f.options?.map(o => <option key={o.value} value={o.value}>{t(o.label)}</option>)}
          </Select>
          {f.hint && <p className="mt-0.5 text-[11px] text-slate-400">{t(f.hint)}</p>}
          {/* стаття decyzji: що вона дає для праці (lib/stayArticles.ts) */}
          {f.key === "article" && (() => { const a = stayArticleOf(article); return a ? (
            <p className={`mt-0.5 text-[11px] ${a.grantsWork === true ? "text-emerald-700" : a.grantsWork === false ? "text-rose-700" : "text-amber-700"}`}>
              {a.grantsWork === true ? t("Дає право на працю без zezwolenia") : a.grantsWork === false ? t("Права на працю не дає") : t("Право на працю — за анотацією карти")}{!a.verified ? ` · ${t("не підтверджено юристом")}` : ""}. {a.note}
            </p>
          ) : null; })()}
        </div>
      );
    }
    if (f.kind === "company") {
      return (
        <div key={f.key}><Label>{t(f.label)}{req}</Label>
          <Select value={employerCompanyId} disabled={fieldDisabled(f)} onChange={e => setEmployerCompanyId(e.target.value)}>
            <option value="">—</option>
            {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </div>
      );
    }
    if (f.kind === "caseStatus") {
      return (
        <div key={f.key}><Label>{t(f.label)}{req}</Label>
          <Select value={caseStatus} disabled={fieldDisabled(f)} onChange={e => setCaseStatus(e.target.value as CaseStatus | "")}>
            <option value="">—</option>
            {(Object.keys(CASE_STATUS_LABEL) as CaseStatus[]).map(cs => <option key={cs} value={cs}>{t(CASE_STATUS_LABEL[cs])} — {t(CASE_STATUS_HINT[cs])}</option>)}
          </Select>
          {caseStatus && <p className="mt-1 text-xs text-slate-400">{t(CASE_STATUS_HINT[caseStatus])}</p>}
        </div>
      );
    }
    if (f.school) {
      const sc = schoolUuid ? schoolList?.schools.find(x => x[0] === schoolUuid) : undefined;
      const needsManual = !!issuer.trim() && !!schoolList && (!schoolUuid || (!!sc && !sc[4]));
      const stamp = doc?.attrs?.schoolManualOk as { by?: number | null; at?: string } | undefined;
      return (
        <div key={f.key}><Label>{t(f.label)}{req}</Label>
          <SchoolInput name={issuer} uuid={schoolUuid} schools={schoolList?.schools} disabled={fieldDisabled(f)}
            onChange={(n, u) => { setIssuer(n); setSchoolUuid(u); if (u !== schoolUuid || n.trim() !== issuer.trim()) setSchoolManualOk(false); }}
            text={{ placeholder: t("почніть вводити назву вузу"), ok: t("RAD-on: Działająca"), bad: t("RAD-on: {status} — заклад не рахується"), free: t("Не з довідника RAD-on — виберіть зі списку, якщо заклад там є"), formerly: t("раніше: {name}") }} />
          {needsManual && (
            <label className="mt-1 flex items-start gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={schoolManualOk} disabled={!canLegal} onChange={e => setSchoolManualOk(e.target.checked)} className="mt-0.5" />
              <span>{t("Перевірено вручну — заклад справжній (закордонний вуз, школа тощо)")}{schoolManualOk && stamp?.at ? ` · ${fmtDocDate(stamp.at)}` : ""}</span>
            </label>
          )}
        </div>
      );
    }
    if (f.key === "kzis" && !fieldDisabled(f)) {
      return (
        <div key={f.key}><Label>{t(f.label)}{req}</Label>
          <KzisInput value={getStr(f.key)} onCommit={v => setStr(f.key, v)} className="w-full py-2" />
        </div>
      );
    }
    return (
      <div key={f.key}><Label>{t(f.label)}{req}</Label>
        <Input type={f.kind === "date" ? "date" : f.kind === "number" ? "number" : "text"} value={getStr(f.key)} disabled={fieldDisabled(f)} onChange={e => setStr(f.key, e.target.value)}
          list={f.key === "factory" ? "doc-factory-names" : undefined} />
        {f.key === "factory" && <datalist id="doc-factory-names">{factories.map(fa => <option key={fa.id} value={fa.name} />)}</datalist>}
        {f.hint && <p className="mt-0.5 text-[11px] text-slate-400">{t(f.hint)}</p>}
      </div>
    );
  };

  // number — лише для типів, де це поле є в DOC_FIELD_SPEC (відгук власника
  // 03.09.2026: «не показувати й не надсилати» там, де його нема в специ).
  // Статус для каталожних типів не редагується вручну (поле сховане) — але
  // «запрошений» рядок (status=missing з /request), заповнений і збережений
  // тут, автоматично стає present; pending/expired/present лишаються як є.
  // status_ukr (поле строку auto ukrEnd): дату в базі очищаємо, а імпортний «expired»
  // (HRappka ставив його за старим кінцем спецустави) збереження повертає в present
  const ukrEndType = fields.some(f => f.key === "expiresAt" && f.auto === "ukrEnd");
  const body = () => ({
    docTypeId: docTypeId ? Number(docTypeId) : null, title: effectiveTitle.trim(),
    status: !isCustomType && status === "missing" ? "present" : ukrEndType && status === "expired" ? "present" : status,
    ...(hasNumberField ? { number } : {}),
    expiresAt: ukrEndType ? null : expiresAt || null, fileUrl, note,
    ...(fields.some(f => f.key === "issuedAt" && f.open) ? { issuedAt: issuedAt || null } : {}),
  });
  const legalBody = () => ({
    validFrom: validFrom || null, issuedAt: issuedAt || null, submittedAt: submittedAt || null, decisionAt: decisionAt || null, expiresAt: ukrEndType ? null : expiresAt || null,
    issuer: issuer.trim() || null, caseNumber: caseNumber.trim() || null,
    employerCompanyId: employerCompanyId ? Number(employerCompanyId) : null,
    caseStatus: caseStatus || null,
    replacesDocumentId: replacesDocumentId ? Number(replacesDocumentId) : null,
    // усі типоспецифічні атрибути — одним обʼєктом (окремі spread-и затирали б один одного)
    ...(fields.some(f => f.key === "laborMarketAccess" || f.key === "studyMode" || f.key === "purpose" || f.key === "article" || f.school || isUaAttr(f.key)) ? {
      attrs: {
        ...(fields.some(f => f.key === "laborMarketAccess") ? { laborMarketAccess } : {}),
        ...(fields.some(f => f.key === "studyMode") ? { studyMode: studyMode || null } : {}),
        ...(fields.some(f => f.key === "purpose") ? { purpose: purpose || null } : {}),
        ...(fields.some(f => f.key === "article") ? { article: article || null } : {}),
        ...(fields.some(f => f.school) ? { schoolUuid: schoolUuid || null, ...(schoolList ? { schoolManualOk } : {}) } : {}), // список не довантажився — позначку не чіпаємо
        // сервер зливає з наявними attrs (службові ключі робота лишаються); порожнє = прибрати ключ
        ...Object.fromEntries(fields.filter(f => isUaAttr(f.key)).map(f => { const k = f.key as UaAttrKey; const v = uaAttrs[k].trim(); return [k, !v ? null : k === "hoursPerMonth" ? Number(v) : v]; })),
      },
    } : {}),
  });
  const save = useMutation({
    mutationFn: async () => {
      const missing = fields
        .filter(f => f.required && f.auto !== "ukrEnd" && f.kind !== "boolean" && !fieldDisabled(f) && !getStr(f.key).trim())
        .map(f => t(f.label));
      if (missing.length) throw new Error(t("Заповніть обов'язкові поля: {list}", { list: missing.join(", ") }));
      const saved: WorkerDocument = isEdit ? await patch(`/worker-documents/${doc!.id}`, body()) : await post(`/workers/${workerId}/documents`, body());
      if (files.length) {
        const fd = new FormData();
        for (const f of files) fd.append("files", f);
        if (appendPages && doc?.fileName) fd.append("append", "1");
        await upload(`/worker-documents/${saved.id}/file`, fd);
      }
      if (canLegal) await patch(`/worker-documents/${saved.id}/legal`, legalBody());
      return saved;
    },
    onSuccess: () => { toast.success(isEdit ? t("Збережено") : t("Додано")); onSaved(); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <Modal open onClose={onClose} title={isEdit ? t("Редагувати документ") : t("Новий документ")}>
      <div className="space-y-3">
        <div><Label>{t("Тип документа")}</Label>
          <Select value={docTypeId} onChange={e => {
            const val = e.target.value;
            setDocTypeId(val);
            if (!isEdit && !caseStatus) {
              const ty = types.find(x => String(x.id) === val);
              if (ty?.code === "stay_case_certificate") setCaseStatus("submitted");
            }
          }}>
            {!restrictSet && <option value="">{t("— власний —")}</option>}
            {groupedTypes.map(g => (
              <optgroup key={g.cat} label={t(DOC_CATEGORY_LABEL[g.cat])}>
                {g.list.map(ty => <option key={ty.id} value={ty.id}>{typeOptionLabel(ty)}</option>)}
              </optgroup>
            ))}
          </Select>
          {selectedType && (
            <p className="mt-1 text-xs text-slate-400">
              {t("Дає: {grants} · для: {nats}", {
                grants: [selectedType.grantsStay && t(AXIS_LABEL.stay), selectedType.grantsWork && t(AXIS_LABEL.work)].filter(Boolean).join(" / ") || "—",
                nats: natsText(selectedType),
              })}
            </p>
          )}
          <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
            <input type="checkbox" checked={showAllTypes} onChange={e => setShowAllTypes(e.target.checked)} /> {t("Показати всі типи")}
          </label>
        </div>
        {isCustomType && (
          <>
            <div><Label>{t("Назва")}</Label><Input value={title} onChange={e => setTitle(e.target.value)} placeholder={t("Назва документа")} /></div>
            <div><Label>{t("Статус")}</Label>
              <Select value={status} onChange={e => setStatus(e.target.value)}>
                {Object.entries(DOC_STATUS).map(([k, v]) => <option key={k} value={k}>{t(v.label)}</option>)}
              </Select>
            </div>
          </>
        )}

        {robotSub && <p className="rounded-md bg-sky-50 px-2 py-1 text-xs text-sky-800">🤖 {t("Подано роботом praca.gov.pl")} · <Link href="/settings?tab=pracaGov" className="underline">{t("подача")} #{robotSub}</Link></p>}
        {pairFields(fields).map((row, i) => (
          <div key={i} className={row.length === 2 ? "grid grid-cols-2 gap-2" : ""}>
            {row.map(renderField)}
          </div>
        ))}

        <div>
          <Label>{t("Файл")}</Label>
          <label className="flex cursor-pointer items-center gap-2 rounded-md border border-dashed border-slate-300 px-3 py-2 text-sm text-slate-500 hover:bg-slate-50">
            <Upload className="h-4 w-4 shrink-0" />
            <span className="truncate">{files.length > 1 ? t("Обрано файлів: {n} — склеяться в один PDF", { n: files.length }) : files[0] ? files[0].name
              : (doc?.fileName ? (appendPages ? t("Обрати сторінки для дописування") : t("Замінити: {name}", { name: doc.fileName })) : t("Обрати файл (PDF, фото, docx) — можна кілька"))}</span>
            <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx" className="hidden" onChange={e => setFiles(Array.from(e.target.files ?? []))} />
          </label>
          {doc?.fileName && (
            <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
              <input type="checkbox" checked={appendPages} onChange={e => setAppendPages(e.target.checked)} />
              {t("Додати сторінки до наявного файлу (не замінювати)")}
            </label>
          )}
        </div>
        <div><Label>{t("Посилання на файл")}</Label><Input value={fileUrl} onChange={e => setFileUrl(e.target.value)} placeholder="https://drive…" /></div>
        <div><Label>{t("Нотатка")}</Label><Input value={note} onChange={e => setNote(e.target.value)} /></div>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button loading={save.isPending} onClick={() => effectiveTitle.trim() && save.mutate()}>{isEdit ? t("Зберегти") : t("Додати")}</Button>
        </div>
      </div>
    </Modal>
  );
}


// Побажання по виплаті (лише svodniSensitive): найвищий пріоритет у розкладі
// konto/готівка — понад статус і год. oświadczenia (менше заробив → менша сума)
function PayoutPrefRow({ workerId, kind, value, onRequest }: { workerId: number; kind: string | null; value: number | null; onRequest?: RequestChange }) {
  const t = useT();
  const qc = useQueryClient();
  const [draft, setDraft] = useState(value == null ? "" : String(value));
  // вибір типу з сумою (год/сума на конто) НЕ сабмітиться одразу: чекаємо суму
  // і шлемо тип+суму ОДНІЄЮ зміною (одна модалка «від коли», не дві)
  const [kindDraft, setKindDraft] = useState<string | null>(null);
  // ресинк із пропом: після скасування модалки/збереження інпут не має
  // показувати незастосоване значення як «збережене»
  useEffect(() => { setDraft(value == null ? "" : String(value)); setKindDraft(null); }, [value, kind]);
  const save = useMutation({
    mutationFn: (p: { payoutPrefKind?: string | null; payoutPrefValue?: number | null }) => patch(`/workers/${workerId}`, p),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); },
    onError: (e: any) => toast.error(e.message),
  });
  const submit = (p: { payoutPrefKind?: string | null; payoutPrefValue?: number | null }) =>
    onRequest ? onRequest(p, t("Побажання по виплаті")) : save.mutate(p);
  const effKind = kindDraft ?? kind ?? "";
  const pickKind = (v: string) => {
    if (v === "hours" || v === "amount") {
      if (v === kind) { setKindDraft(null); return; } // без зміни
      setKindDraft(v); setDraft(""); // сума обовʼязкова — модалка після її вводу
    } else {
      setKindDraft(null);
      submit({ payoutPrefKind: v || null });
    }
  };
  const commitValue = () => {
    const v = draft === "" ? null : Number(draft);
    if (kindDraft) {
      // новий тип чекає суму: порожньо/розфокус без суми = скасування вибору
      if (v == null) { setKindDraft(null); setDraft(value == null ? "" : String(value)); return; }
      submit({ payoutPrefKind: kindDraft, payoutPrefValue: v });
      setKindDraft(null);
      if (onRequest) setDraft(value == null ? "" : String(value));
    } else if (v !== value) {
      submit({ payoutPrefValue: v });
      if (onRequest) setDraft(value == null ? "" : String(value));
    }
  };
  return (
    <InfoRow icon={Wallet} label={t("Побажання по виплаті")}>
      <select value={effKind} onChange={e => pickKind(e.target.value)}
        className="max-w-full rounded border border-transparent bg-transparent py-0.5 pr-5 text-sm font-medium text-slate-700 hover:border-slate-300 focus:border-red-400 focus:outline-none">
        <option value="">{t("— за правилами —")}</option>
        {Object.entries(PAYOUT_PREF_LABEL).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
      </select>
      {(effKind === "hours" || effKind === "amount") && (
        <input type="number" min={0} value={draft} autoFocus={!!kindDraft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") commitValue(); }}
          onBlur={commitValue}
          placeholder={effKind === "hours" ? t("год") : "zł"}
          className="w-24 rounded border border-slate-300 px-1 py-0.5 text-sm" />
      )}
      {kindDraft && <span className="text-xs text-slate-400">{t("впиши суму — далі одне підтвердження")}</span>}
    </InfoRow>
  );
}

// Примітка (лише svodniSensitive)
function NoteBlock({ workerId, note }: { workerId: number; note: string | null }) {
  const t = useT();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const save = useMutation({
    mutationFn: () => patch(`/workers/${workerId}`, { note: draft.trim() || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); setEditing(false); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <div className="border-t border-slate-100 px-5 py-3">
      <div className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-600">
        <FileText className="h-3.5 w-3.5" /> {t("Примітка (закритий доступ)")}
      </div>
      {editing ? (
        <div className="space-y-2">
          <textarea autoFocus value={draft} onChange={e => setDraft(e.target.value)} rows={3}
            className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm focus:border-red-400 focus:outline-none" />
          <div className="flex gap-2">
            <button className="text-xs font-medium text-emerald-600" onClick={() => save.mutate()}>{t("Зберегти")}</button>
            <button className="text-xs text-slate-400" onClick={() => setEditing(false)}>{t("Скасувати")}</button>
          </div>
        </div>
      ) : (
        <button className="w-full rounded-lg bg-amber-50/60 px-3 py-2 text-left text-sm text-slate-700 hover:bg-amber-50"
          onClick={() => { setDraft(note ?? ""); setEditing(true); }}>
          {note || <span className="text-slate-400">{t("додати примітку…")}</span>}
        </button>
      )}
    </div>
  );
}

// Форма легалізації: select із канонічних статусів (двосторонній синк зі сводними)
function LegalStatusRow({ workerId, legalStatus, onRequest, disabled }: { workerId: number; legalStatus: LegalStatus | null; onRequest?: RequestChange; disabled?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (v: string) => patch(`/workers/${workerId}`, { legalStatus: v || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); },
    onError: (e: any) => toast.error(e.message),
  });
  const submit = (v: string) => onRequest ? onRequest({ legalStatus: v || null }, t("Форма легалізації")) : save.mutate(v);
  const badge = legalStatus ? LEGAL_BADGE[legalStatus] : null;
  // коли виплати йдуть за документами, ручне поле на гроші не впливає — підказка
  const { data: lg } = useQuery<WorkerLegality | null>({ queryKey: ["worker-legality", workerId], queryFn: () => get(`/workers/${workerId}/legality`) });
  const byDocs = lg?.effectiveSource === "documents";
  return (
    <InfoRow icon={IdCard} label={t("Форма легалізації")} title={byDocs ? t("Виплати зараз ідуть за документами — це поле на гроші не впливає, поки людина повністю оформлена") : undefined}>
      {/* без editData сервер відмовляє (403) — показуємо значення текстом, а не списком, що виглядає редагованим */}
      {disabled ? <span className="text-sm font-medium text-slate-700">{legalStatus ? t(LEGAL_LABEL[legalStatus]) : "—"}</span> : (
        <select value={legalStatus ?? ""} onChange={e => submit(e.target.value)}
          className="max-w-full rounded border border-transparent bg-transparent py-0.5 pr-5 text-sm font-medium text-slate-700 hover:border-slate-300 focus:border-red-400 focus:outline-none">
          <option value="">—</option>
          {LEGAL_STATUSES.map(s => <option key={s} value={s}>{t(LEGAL_LABEL[s])}</option>)}
        </select>
      )}
      {badge && <span className={`rounded px-1 text-[10px] font-medium ${badge.cls}`}>{badge.short}</span>}
      {byDocs && <span className="rounded bg-emerald-50 px-1 text-[10px] font-medium text-emerald-700" title={t("виплати за документами")}>{t("док.")}</span>}
    </InfoRow>
  );
}

// Посада ПО ФАБРИЦІ (#12, 03.11.2026): людина може бути Wózkowy на одній фабриці і Pracownik на іншій.
// «Посада (основна)» вище діє на всіх фабриках без власного значення; тут — інші фабрики людини (і основна,
// якщо для неї задано окремо). Від посади фабрики — секція/ставка сводної, Stanowisko в умові, powiadomienie.
type FactoryPositionRow = { factoryId: number; factoryName: string | null; positionId: number | null; own: boolean };
function FactoryPositionRows({ workerId, mainFactoryId, profilePositionId, rows, factories, positions, canEdit, onRequest }: {
  workerId: number; mainFactoryId: number | null; profilePositionId: number | null; rows: FactoryPositionRow[];
  factories: Factory[]; positions: { id: number; name: string }[]; canEdit: boolean; onRequest?: RequestChange;
}) {
  const t = useT();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (v: { factoryId: number; positionId: number | null }) => put(`/workers/${workerId}/factory-position`, v),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); },
    onError: (e: any) => toast.error(e.message),
  });
  const shown = rows.filter(r => r.factoryId !== mainFactoryId || r.own);
  if (rows.length < 2 && !shown.length) return null;
  const profileName = positions.find(p => p.id === profilePositionId)?.name ?? t("без посади");
  return (
    <>
      {shown.map(r => {
        const fac = factories.find(f => f.id === r.factoryId);
        const opts = fac?.usesPositions && (fac.positions?.length ?? 0) > 0
          ? fac.positions!.map(p => ({ value: String(p.positionId), label: p.name ?? String(p.positionId) }))
          : positions.map(p => ({ value: String(p.id), label: p.name }));
        const name = r.factoryName ?? `#${r.factoryId}`;
        return (
          <InfoRow key={r.factoryId} icon={Briefcase} label={`${t("Посада")} · ${name}`}>
            <InlineSelect value={r.own && r.positionId != null ? String(r.positionId) : ""}
              onChange={v => {
                const p = v ? Number(v) : null;
                if (p != null && !Number.isFinite(p)) return;
                if (onRequest) onRequest({ positionByFactory: { [r.factoryId]: p } }, `${t("Посада")} — ${name}`);
                else save.mutate({ factoryId: r.factoryId, positionId: p });
              }}
              options={opts} none={`${t("як основна")} (${profileName})`} disabled={!canEdit} />
          </InfoRow>
        );
      })}
    </>
  );
}

// Години в повідомленні ПО ФАБРИЦІ (15.10.2026): ліміт konto у рядку сводної цієї фабрики.
// Джерело: «з повідомлення» (документ Powiadomienie) / «вручну» / «спільне» (старе значення для
// всіх фабрик). Правка рядка = вручну для цієї фабрики (повідомлення його вже не перезапише).
type NotifyFactoryRow = { factoryId: number; factoryName: string | null; hours: number | null; source: "manual" | "powiadomienie" | "shared" | null; documentId: number | null; updatedAt: string | null };
const NOTIFY_SOURCE_LABEL: Record<string, string> = { manual: "вручну", powiadomienie: "з повідомлення", shared: "спільне" };
function NotifyHoursRows({ workerId, rows, shared, onRequest }: { workerId: number; rows: NotifyFactoryRow[]; shared: number | null; onRequest?: RequestChange }) {
  // людина без фабрик — лише старе спільне поле; спільне значення показуємо окремо, поки воно є
  if (!rows.length) return <NotifyHoursRow workerId={workerId} notifyHours={shared} onRequest={onRequest} />;
  return (
    <>
      {rows.map(r => <NotifyHoursFactoryRow key={r.factoryId} workerId={workerId} row={r} onRequest={onRequest} />)}
      {shared != null && <NotifyHoursRow workerId={workerId} notifyHours={shared} onRequest={onRequest} sharedLabel />}
    </>
  );
}
function NotifyHoursFactoryRow({ workerId, row, onRequest }: { workerId: number; row: NotifyFactoryRow; onRequest?: RequestChange }) {
  const t = useT();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const name = row.factoryName ?? `#${row.factoryId}`;
  const value = () => draft === "" ? null : Number(draft);
  const save = useMutation({
    mutationFn: () => put(`/workers/${workerId}/notify-hours`, { factoryId: row.factoryId, hours: value() }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); setEditing(false); },
    onError: (e: any) => toast.error(e.message),
  });
  const submit = () => {
    if (onRequest) { onRequest({ notifyHours: value(), notifyHoursFactoryId: row.factoryId }, `${t("Год. у повідомленні")} — ${name}`); setEditing(false); }
    else save.mutate();
  };
  return (
    <InfoRow icon={Clock} label={`${t("Год. у повідомленні")} · ${name}`}>
      {editing ? (
        <span className="flex items-center gap-1">
          <input type="number" min={0} value={draft} onChange={e => setDraft(e.target.value)}
            className="w-20 rounded border border-slate-300 px-1 py-0.5 text-xs" />
          <button className="text-xs font-medium text-emerald-600" onClick={submit}>{t("Зберегти")}</button>
          <button className="text-xs text-slate-400" onClick={() => setEditing(false)}>{t("Скасувати")}</button>
        </span>
      ) : (
        <button className="font-medium text-slate-700 hover:text-red-600"
          onClick={() => { setDraft(row.hours == null || row.source === "shared" ? "" : String(row.hours)); setEditing(true); }}>
          {row.hours != null ? `${row.hours} ${t("год")}` : t("вказати")}
          {row.source && <span className="ml-1.5 text-[11px] font-normal text-slate-400">{t(NOTIFY_SOURCE_LABEL[row.source] ?? row.source)}</span>}
        </button>
      )}
    </InfoRow>
  );
}

// Старе спільне поле (workers.notify_hours, «для всіх фабрик») — для людей без фабрик і поки воно задане
function NotifyHoursRow({ workerId, notifyHours, onRequest, sharedLabel }: { workerId: number; notifyHours: number | null; onRequest?: RequestChange; sharedLabel?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const save = useMutation({
    mutationFn: () => patch(`/workers/${workerId}`, { notifyHours: draft === "" ? null : Number(draft) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); setEditing(false); },
    onError: (e: any) => toast.error(e.message),
  });
  const submit = () => {
    if (onRequest) { onRequest({ notifyHours: draft === "" ? null : Number(draft) }, t("Год. у повідомленні")); setEditing(false); }
    else save.mutate();
  };
  return (
    <InfoRow icon={Clock} label={sharedLabel ? `${t("Год. у повідомленні")} · ${t("усі фабрики (спільне)")}` : t("Год. у повідомленні")}>
      {editing ? (
        <span className="flex items-center gap-1">
          <input type="number" min={0} value={draft} onChange={e => setDraft(e.target.value)}
            className="w-20 rounded border border-slate-300 px-1 py-0.5 text-xs" />
          <button className="text-xs font-medium text-emerald-600" onClick={submit}>{t("Зберегти")}</button>
          <button className="text-xs text-slate-400" onClick={() => setEditing(false)}>{t("Скасувати")}</button>
        </span>
      ) : (
        <button className="font-medium text-slate-700 hover:text-red-600"
          onClick={() => { setDraft(notifyHours == null ? "" : String(notifyHours)); setEditing(true); }}>
          {notifyHours != null ? `${notifyHours} ${t("год")}` : t("вказати")}
        </button>
      )}
    </InfoRow>
  );
}

// Залічки за бадання (медогляд): СПИСОК записів — кожен зі своєю сумою,
// датою «вписано» і статусом/датою «знято з ЗП». Додається нова, стара
// видаляється; позначка зняття перемикається кліком по бейджу.
function BadaniaRow({ workerId, entries }: { workerId: number; entries: BadaniaEntry[] }) {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [plan, setPlan] = useState(defaultPlan()); // зразу / 2–3 місяці / N частин
  const inv = () => qc.invalidateQueries({ queryKey: ["worker"] });
  const add = useMutation({
    mutationFn: () => post(`/workers/${workerId}/badania`, { amount: Number(draft), parts: plan.parts, firstMonth: plan.firstMonth }),
    onSuccess: () => { inv(); setAdding(false); setDraft(""); setPlan(defaultPlan()); },
    onError: (e: any) => toast.error(e.message),
  });
  const toggle = useMutation({
    mutationFn: (b: BadaniaEntry) => patch(`/worker-badania/${b.id}`, { deducted: !b.deducted }),
    onSuccess: inv, onError: (e: any) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/worker-badania/${id}`),
    onSuccess: inv, onError: (e: any) => toast.error(e.message),
  });
  const fmtD = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
  return (
    <InfoRow icon={IdCard} label={t("Залічки за бадання")}>
      {entries.map(b => (
        <span key={b.id} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-1.5 py-0.5">
          <span className="font-medium text-slate-700">{b.amount} zł</span>
          {b.partNo != null && b.partsTotal != null && (
            <span className="text-xs text-slate-500" title={b.dueMonth ? `${t("частина")} ${b.partNo}/${b.partsTotal} · ${t("з")} ${b.dueMonth}` : undefined}>
              {b.partNo}/{b.partsTotal}{b.dueMonth && !b.deducted ? ` · ${t("з")} ${fmtMonthShort(b.dueMonth)}` : ""}
            </span>
          )}
          <span className="text-xs text-slate-400" title={`${t("вписано")} ${b.enteredAt}`}>{fmtD(b.enteredAt)}</span>
          <button title={t("Клікни, щоб перемкнути")} onClick={() => toggle.mutate(b)}>
            {b.deducted
              ? <Badge color="green">{t("знято")}{b.deductedAt ? ` ${fmtD(b.deductedAt)}` : ""}</Badge>
              : <Badge color="rose">{t("ще ні")}</Badge>}
          </button>
          <button title={t("Видалити")} className="text-slate-300 hover:text-rose-500"
            onClick={async () => { if (await confirm({ title: t("Видалити залічку за бадання?"), message: `${b.amount} zł · ${b.enteredAt}`, danger: true, confirmText: t("Видалити") })) remove.mutate(b.id); }}>✕</button>
        </span>
      ))}
      {adding ? (
        <span className="flex flex-wrap items-center gap-1">
          <input type="number" min={0} value={draft} onChange={e => setDraft(e.target.value)} autoFocus
            onKeyDown={e => { if (e.key === "Enter" && Number(draft) > 0) add.mutate(); }}
            className="w-20 rounded border border-slate-300 px-1 py-0.5 text-xs" placeholder={t("сума")} />
          <InstallmentPicker compact value={plan} onChange={setPlan} amount={Number(draft) || 0} />
          <button className="text-xs font-medium text-emerald-600" onClick={() => Number(draft) > 0 && add.mutate()}>{t("Зберегти")}</button>
          <button className="text-xs text-slate-400" onClick={() => { setAdding(false); setDraft(""); setPlan(defaultPlan()); }}>{t("Скасувати")}</button>
        </span>
      ) : (
        <button className="text-xs font-medium text-slate-400 hover:text-red-600" onClick={() => setAdding(true)}>+ {t("додати")}</button>
      )}
    </InfoRow>
  );
}

function BirthDateRow({ workerId, birthDate, pesel, under26Fallback, onRequest, canEdit = true }: { workerId: number; birthDate: string | null; pesel?: string | null; under26Fallback?: boolean | null; onRequest?: RequestChange; canEdit?: boolean }) {
  const t = useT();
  const pc = peselCheck(pesel, birthDate, null);
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(birthDate ?? "");
  const save = useMutation({
    mutationFn: () => patch(`/workers/${workerId}`, { birthDate: draft || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); setEditing(false); },
    onError: (e: any) => toast.error(e.message),
  });
  // Дата народження впливає на сводні (пільга «до 26»: нетто студента = брутто),
  // тож іде через модалку превʼю — без неї рядки сводної лишались зі старим
  // under26, і студента до 26 система «не бачила» до пересейву статусу.
  // Дату набуття модалка НЕ питає: дата народження — факт, діє по всіх місяцях.
  const submit = () => {
    if (onRequest) { onRequest({ birthDate: draft || null }, t("Дата народження")); setEditing(false); }
    else save.mutate();
  };
  // вік — окрема властивість (не форма легалізації): з дати, без дати — з профілю
  const under26 = birthDate ? new Date(birthDate + "T00:00:00").getTime() > Date.now() - 26 * 365.25 * 86400000 : under26Fallback ?? null;
  return (
    <InfoRow icon={Cake} label={t("Дата народження")}>
      {editing ? (
        <span className="flex items-center gap-1">
          <input type="date" value={draft} onChange={e => setDraft(e.target.value)}
            className="rounded border border-slate-300 px-1 py-0.5 text-xs" />
          <button className="text-xs font-medium text-emerald-600" onClick={submit}>{t("Зберегти")}</button>
          <button className="text-xs text-slate-400" onClick={() => setEditing(false)}>{t("Скасувати")}</button>
        </span>
      ) : (
        // клік — копіює ДД.ММ.РРРР, олівець / подвійний клік — редагує (лише з editData; #14 03.11.2026)
        <span className="group inline-flex items-center gap-1">
        <button className={`font-medium hover:text-sky-700 ${pc.birthMismatch ? "rounded bg-red-100 px-1 text-red-700 ring-1 ring-red-400" : "text-slate-700"}`}
          title={canEdit ? t("Клік — копіювати, подвійний клік — редагувати") : t("Клік — копіювати")}
          onClick={e => { if (e.detail > 1) return; if (birthDate) void copyText(dateForCopy(birthDate), t); else if (canEdit) { setDraft(""); setEditing(true); } }}
          onDoubleClick={() => { if (canEdit) { setDraft(birthDate ?? ""); setEditing(true); } }}>
          {birthDate ? new Date(birthDate + "T00:00:00").toLocaleDateString("uk-UA") : t("вказати")}
          {under26 != null && <span className={under26 ? "ml-1 rounded bg-emerald-50 px-1 text-[10px] font-medium text-emerald-700" : "ml-1 rounded bg-slate-100 px-1 text-[10px] font-medium text-slate-500"}>{under26 ? "<26" : "26+"}</span>}
        </button>
        {canEdit && birthDate && (
          <button onClick={() => { setDraft(birthDate ?? ""); setEditing(true); }} title={t("Редагувати")} aria-label={t("Редагувати")}
            className="shrink-0 rounded p-0.5 text-slate-400 opacity-0 transition hover:text-red-600 focus:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
            <Pencil className="h-3 w-3" />
          </button>
        )}
        </span>
      )}
      {!editing && pc.birthMismatch && <PeselMismatch what={fmtPeselDate(pc.birthDate)} />}
    </InfoRow>
  );
}

// Перший робочий день: система ставить сама з першої явки «присутній» у затвердженому
// тижні; графікова може вписати/виправити (editData). Від нього — powiadomienie UA (7 днів).
function FirstWorkDateRow({ workerId, date, byFactory, readOnly }: { workerId: number; date: string | null; byFactory: { factoryId: number; factoryName: string | null; date: string }[]; readOnly?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(date ?? "");
  const save = useMutation({
    mutationFn: (d: string | null) => patch(`/workers/${workerId}`, { firstWorkDate: d }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); qc.invalidateQueries({ queryKey: ["worker-legality"] }); setEditing(false); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <InfoRow icon={CalendarCheck} label={t("Перший робочий день")}>
      {editing ? (
        <span className="flex items-center gap-1">
          <input type="date" value={draft} autoFocus onChange={e => { setDraft(e.target.value); if (e.target.value) save.mutate(e.target.value); }} className="rounded border border-slate-300 px-1 py-0.5 text-xs" />
          {date && <button className="text-xs text-rose-500" onClick={() => save.mutate(null)}>{t("очистити")}</button>}
          <button className="text-xs text-slate-400" onClick={() => setEditing(false)}>{t("Скасувати")}</button>
        </span>
      ) : readOnly ? (
        <span className="font-medium text-slate-700">{date ? new Date(date + "T00:00:00").toLocaleDateString("uk-UA") : "—"}</span>
      ) : (
        <button className="font-medium text-slate-700 hover:text-red-600" title={t("Ставиться сам з першої явки «присутній» у затвердженому графіку; можна вписати руками")} onClick={() => { setDraft(date ?? ""); setEditing(true); }}>
          {date ? new Date(date + "T00:00:00").toLocaleDateString("uk-UA") : t("ще не було явки — вказати")}
        </button>
      )}
      {/* По фабриках — коли людина на кількох або перший день на поточній фабриці ≠ загальному */}
      {(byFactory.length > 1 || (byFactory.length === 1 && byFactory[0]!.date !== date)) && (
        <span className="flex basis-full flex-wrap justify-end gap-x-2 text-[11px] font-normal text-slate-500" title={t("Перший робочий день на кожній фабриці (як у календарі працівників)")}>
          {byFactory.map(f => <span key={f.factoryId}>{f.factoryName ?? `#${f.factoryId}`}: <span className="tabular-nums text-slate-600">{new Date(f.date + "T00:00:00").toLocaleDateString("uk-UA")}</span></span>)}
        </span>
      )}
    </InfoRow>
  );
}

// Виповідзення: запланована дата звільнення — крон звільняє в цю дату (дата ≤ сьогодні — одразу).
// Дата звільнення вже звільненого (22.10.2026): «останній робочий день — це і є день звільнення»
// (власник). Раніше її задавали лише в «Звільнити»; тепер правиться тут — журнал (було → стало),
// календар і кінець умов, закритих звільненням (PUT /workers/:id/fire-date, services/workerFire.ts).
function FireDateRow({ workerId, firedAt, readOnly }: { workerId: number; firedAt: string | null; readOnly?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const confirmDlg = useConfirm();
  const current = firedAt ? new Date(firedAt).toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }) : "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(current);
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  const save = useMutation({
    mutationFn: (date: string) => put<{ contracts: number; zwuaTasks?: number; docsRegenerated?: number; staleDocs?: { contractId: number }[] }>(`/workers/${workerId}/fire-date`, { date }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); qc.invalidateQueries({ queryKey: ["worker-contracts"] });
      qc.invalidateQueries({ queryKey: ["tasks"] }); qc.invalidateQueries({ queryKey: ["task"] });
      setEditing(false);
      toast.success(r.contracts ? t("Дату звільнення змінено; умов з новою датою закінчення: {n}", { n: r.contracts }) : t("Дату звільнення змінено"));
      // похідне від дати (05.11.2026): задача ZWUA й ненадіслані документи оновлюються самі; надіслані/підписані — ні
      if (r.zwuaTasks || r.docsRegenerated) toast.success(t("Оновлено слідом: задач ZWUA — {z}, документів звільнення — {d}", { z: r.zwuaTasks ?? 0, d: r.docsRegenerated ?? 0 }));
      if (r.staleDocs?.length) toast.warning(t("Документи звільнення зі старою датою вже надіслані або підписані ({n}) — перевірте їх в умовах профілю", { n: r.staleDocs.length }), { duration: 12000 });
    },
    onError: (e: any) => toast.error(e.message),
  });
  const submit = async () => {
    if (!draft || draft === current) { setEditing(false); return; }
    if (await confirmDlg({
      title: t("Змінити дату звільнення?"),
      message: t("{from} → {to}. Умови, закриті звільненням, отримають нову дату закінчення; задача ZWUA і ще не надіслані документи звільнення оновляться; зміна буде в «Історії змін».", { from: current ? new Date(current + "T00:00:00").toLocaleDateString("uk-UA") : "—", to: new Date(draft + "T00:00:00").toLocaleDateString("uk-UA") }),
      confirmText: t("Змінити"),
    })) save.mutate(draft);
  };
  const shown = current ? new Date(current + "T00:00:00").toLocaleDateString("uk-UA") : t("не вказано");
  return (
    <InfoRow icon={UserX} label={t("Дата звільнення")}>
      {editing ? (
        <span className="flex flex-wrap items-center justify-end gap-1">
          <input type="date" value={draft} max={today} autoFocus onChange={e => setDraft(e.target.value)} className="rounded border border-slate-300 px-1 py-0.5 text-xs" />
          <button className="text-xs font-medium text-red-600" disabled={!draft || save.isPending} onClick={() => void submit()}>{t("Зберегти")}</button>
          <button className="text-xs text-slate-400" onClick={() => { setEditing(false); setDraft(current); }}>{t("Скасувати")}</button>
        </span>
      ) : readOnly ? <span className="font-medium text-slate-700">{shown}</span> : (
        <button className="font-medium text-slate-700 hover:text-red-600" title={t("Останній робочий день — змінити дату звільнення")} onClick={() => { setDraft(current); setEditing(true); }}>{shown}</button>
      )}
    </InfoRow>
  );
}

// «Перевести на іншу фабрику» (#58/#63/#55, 04.12.2026): POST /workers/:id/transfer — нова фабрика з дати,
// стара закінчується днем раніше (умови закриваються, документи звільнення по фабриці — задачею). Після
// успіху відкривається модалка генерації нової умови (подія GENERATE_CONTRACT_EVENT → блок «Умови»).
const GENERATE_CONTRACT_EVENT = "grafik:generate-contract";
type TransferResponse = { transfer: { planned: boolean; date: string; lastDay: string; toFactoryId: number; companyId: number | null; closedContracts: number; removedEntries: number } };
function TransferModal({ worker, factories, companies, canGenerate, onClose }: { worker: { id: number; fullName: string; factoryId: number | null }; factories: Factory[]; companies: Company[]; canGenerate: boolean; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  const { data: extra = [] } = useQuery<WorkerFactory[]>({ queryKey: ["worker-factories", worker.id], queryFn: () => get(`/workers/${worker.id}/factories`) });
  const nameOf = (id: number) => factories.find(f => f.id === id)?.name ?? extra.find(r => r.factoryId === id)?.factoryName ?? `#${id}`;
  // звідки: фабрики, де людина працює зараз (основна + чинні додаткові)
  const fromOptions: { id: number; name: string }[] = [
    ...(worker.factoryId != null ? [{ id: worker.factoryId, name: nameOf(worker.factoryId) }] : []),
    ...extra.filter(r => r.factoryId !== worker.factoryId && !(r.validTo && r.validTo < today)).map(r => ({ id: r.factoryId, name: `${r.factoryName ?? `#${r.factoryId}`}${r.companyName ? ` · ${r.companyName}` : ""}` })),
  ];
  const [from, setFrom] = useState<string>(worker.factoryId != null ? String(worker.factoryId) : "");
  const mine = new Set(fromOptions.map(o => o.id));
  // куди: «Фабрика · фірма» одним рядком (мультифірмова — по рядку на кожну нашу фірму), без фабрик, де людина вже є
  const toOptions = employerOptions([...factories].filter(f => !mine.has(f.id)).sort((a, b) => a.name.localeCompare(b.name, "pl")), companies);
  const [to, setTo] = useState("");
  const [date, setDate] = useState(today);
  const target = toOptions.find(o => o.value === to);
  const lastDay = date ? new Date(new Date(`${date}T12:00:00`).getTime() - 86400000).toLocaleDateString("sv-SE") : "";
  const save = useMutation({
    mutationFn: () => post<TransferResponse>(`/workers/${worker.id}/transfer`, { fromFactoryId: Number(from), toFactoryId: target!.factoryId, companyId: target!.companyId, date }),
    onSuccess: r => {
      for (const k of ["worker", "workers", "worker-changes", "worker-contracts", "worker-legality", "tasks"]) qc.invalidateQueries({ queryKey: [k] });
      qc.invalidateQueries({ queryKey: ["worker-factories", worker.id] });
      const tr = r.transfer;
      toast.success(tr.planned ? t("Переведення заплановано: остання зміна на старій фабриці — {d}", { d: fmtDocDate(tr.lastDay) }) : t("Переведено на {name}", { name: nameOf(tr.toFactoryId) }),
        { description: tr.planned ? undefined : t("Закрито умов: {c} · прибрано нерозісланих змін: {e}", { c: tr.closedContracts, e: tr.removedEntries }) });
      onClose();
      if (canGenerate) window.dispatchEvent(new CustomEvent(GENERATE_CONTRACT_EVENT, { detail: { workerId: worker.id, factoryId: tr.toFactoryId, companyId: tr.companyId, dateFrom: tr.date } }));
    },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <Modal open onClose={onClose} title={t("Перевести {name} на іншу фабрику", { name: worker.fullName })}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm"><span className="mb-1 block text-xs text-slate-500">{t("З фабрики")}</span>
            <Select value={from} onChange={e => setFrom(e.target.value)}>
              {fromOptions.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </label>
          <label className="block text-sm"><span className="mb-1 block text-xs text-slate-500">{t("На фабрику · фірма")}</span>
            <Select value={to} onChange={e => setTo(e.target.value)}>
              <option value="">{t("— виберіть —")}</option>
              {toOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </label>
        </div>
        <label className="block text-sm"><span className="mb-1 block text-xs text-slate-500">{t("Перший день на новій фабриці")}</span>
          <input type="date" value={date} onChange={e => setDate(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm" />
        </label>
        <ul className="list-disc space-y-1 rounded-lg border border-slate-200 bg-slate-50 py-2 pl-7 pr-3 text-xs text-slate-600">
          <li>{t("Остання зміна на старій фабриці — {d}; її умови закриються цією датою, нерозісланий графік після неї прибереться", { d: lastDay ? fmtDocDate(lastDay) : "—" })}</li>
          <li>{t("Нова фабрика стане основною (якщо переводите з основної), фірма — за новою фабрикою")}</li>
          <li>{t("Документи по старій умові (zaświadczenie, wypowiedzenie) прийдуть задачею — нічого не надсилається само")}</li>
          <li>{t("ZUS: виреєстрування (ZWUA) — лише якщо змінюється фірма")}</li>
          <li>{canGenerate ? t("Одразу після збереження відкриється вікно нової умови на нову фабрику") : t("Нову умову на нову фабрику генерує той, хто має право на документи")}</li>
        </ul>
        {date > today && <p className="text-xs text-amber-700">{t("Дата в майбутньому: до неї людина лишається на старій фабриці, переведення спрацює автоматично")}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button loading={save.isPending} disabled={!from || !target || !date} onClick={() => save.mutate()}><ArrowRightLeft className="h-4 w-4" /> {t("Перевести")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// Заплановане закінчення роботи (профільне виповідзення). Ставиться й скасовується лише в модалці «Закінчити
// роботу» (21.12.2026: одне місце замість трьох) — тут дата видна, і з неї можна надіслати лист роботодавцю.
function TerminationRow({ workerId, date, factoryId, factories, readOnly }: { workerId: number; date: string; factoryId: number | null; factories: Factory[]; readOnly?: boolean }) {
  const t = useT();
  const [mail, setMail] = useState(false);
  const label = `${factoryId != null ? `${t("йде з")} ${factories.find(f => f.id === factoryId)?.name ?? `#${factoryId}`}` : t("звільнення з")} ${new Date(date + "T00:00:00").toLocaleDateString("uk-UA")}`;
  return (
    <InfoRow icon={UserX} label={t("Виповідзення")}>
      {mail && <TerminationEmailModal workerId={workerId} date={date} factoryId={factoryId} onClose={() => setMail(false)} />}
      <span className="flex flex-wrap items-center justify-end gap-2">
        <span className="font-medium text-amber-700" title={t("Змінити чи скасувати — «Закінчити роботу» в шапці профілю")}>{label}</span>
        {!readOnly && <button className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-red-600" title={t("Надіслати роботодавцю лист про виповідзення (шаблон — у Налаштуваннях → Email-шаблони)")} onClick={() => setMail(true)}><Mail className="h-3.5 w-3.5" /> {t("лист роботодавцю")}</button>}
      </span>
    </InfoRow>
  );
}

// Дата працевлаштування (усі працівники); на фабриках Agram від неї
// автоматично рахується стаж-бонус до ставки нетто
// readOnly: без доступу до кшєнгових даних (svodniSensitive) дата видима, але не редагується
function EmploymentDateRow({ workerId, date, readOnly, onRequest }: { workerId: number; date: string | null; readOnly?: boolean; onRequest?: RequestChange }) {
  const t = useT();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(date ?? "");
  const save = useMutation({
    mutationFn: () => patch(`/workers/${workerId}`, { employmentStartDate: draft || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); setEditing(false); },
    onError: (e: any) => toast.error(e.message),
  });
  const submit = () => {
    if (onRequest) { onRequest({ employmentStartDate: draft || null }, t("Дата працевлаштування")); setEditing(false); }
    else save.mutate();
  };
  return (
    <InfoRow icon={Briefcase} label={t("Дата працевлаштування")}>
      {editing ? (
        <span className="flex items-center gap-1">
          <input type="date" value={draft} onChange={e => setDraft(e.target.value)}
            className="rounded border border-slate-300 px-1 py-0.5 text-xs" />
          <button className="text-xs font-medium text-emerald-600" onClick={submit}>{t("Зберегти")}</button>
          <button className="text-xs text-slate-400" onClick={() => setEditing(false)}>{t("Скасувати")}</button>
        </span>
      ) : readOnly ? (
        <span className="font-medium text-slate-700">
          {date ? new Date(date + "T00:00:00").toLocaleDateString("uk-UA") : "—"}
        </span>
      ) : (
        <button className="font-medium text-slate-700 hover:text-red-600" onClick={() => { setDraft(date ?? ""); setEditing(true); }}>
          {date ? new Date(date + "T00:00:00").toLocaleDateString("uk-UA") : t("вказати")}
        </button>
      )}
    </InfoRow>
  );
}

// Бонуси Agram (лише працівники фабрик Agram): галочки профілю. Сума стажу
// рахується автоматично від дати працевлаштування (+1 від 1 міс, +1.5 від 6;
// без дати — +1); нал — фіксований +1 зл/год до ставки нетто.
function AgramBonusRow({ workerId, staz, cash, startDate, cashOnly, onRequest }: { workerId: number; staz: boolean; cash: boolean; startDate: string | null; cashOnly?: boolean; onRequest?: RequestChange }) {
  const t = useT();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (p: { agramStazBonus?: boolean; agramCashBonus?: boolean }) => patch(`/workers/${workerId}`, p),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker"] }); qc.invalidateQueries({ queryKey: ["worker-changes"] }); },
    onError: (e: any) => toast.error(e.message),
  });
  const groupLabel = cashOnly ? t("Бонус фабрики") : t("Бонуси Agram");
  const submit = (p: { agramStazBonus?: boolean; agramCashBonus?: boolean }) =>
    onRequest ? onRequest(p, groupLabel) : save.mutate(p);
  // поточний ярус стажу — на кінець поточного місяця (як рахує сводна)
  const stazRate = (() => {
    if (!startDate) return 1;
    // дзеркало серверного правила: дні стажу на кінець поточного місяця
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 12);
    const days = Math.round((end.getTime() - new Date(startDate + "T12:00:00").getTime()) / 86400000);
    return days >= 60 ? 1.5 : days >= 30 ? 1 : 0;
  })();
  return (
    <InfoRow icon={BadgePlus} label={groupLabel}>
      {!cashOnly && (
        <label className="flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
          <input type="checkbox" checked={staz} onChange={e => submit({ agramStazBonus: e.target.checked })} />
          {t("Стаж")}
          <span className="text-xs text-slate-400" title={t("Стаж авто від дати: +1 зл/год від 30 днів, +1.5 від 60 (лише при 160+ год у місяці); без дати — +1")}>
            {staz ? `+${stazRate} zł/${t("год")}` : "+1…1.5"}{staz && !startDate ? ` · ${t("без дати")}` : ""}
          </span>
        </label>
      )}
      <label className="flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
        <input type="checkbox" checked={cash} onChange={e => submit({ agramCashBonus: e.target.checked })} />
        {t("Частина ЗП налом")}
        <span className="text-xs text-slate-400">+1 zł/{t("год")}</span>
      </label>
    </InfoRow>
  );
}

// ─── Зміни з датою набуття: модалка превʼю + словники — components/ProfileChangeModal ──
// Хостел: історія проживань (hostel_stays) — де живе, з якої дати, скільки платить.
// Керування — на сторінці /hostels; тут лише перегляд (cap svodni).
function WorkerHostel({ workerId }: { workerId: number }) {
  const t = useT();
  const { data: stays } = useQuery<{
    stayId: number; hostelId: number; hostelName: string; city: string;
    fromDate: string; toDate: string | null; monthlyRate: number | null; note: string | null;
  }[]>({ queryKey: ["worker-hostel", workerId], queryFn: () => get(`/hostels/worker/${workerId}`) });
  if (!stays?.length) return null;
  const fmtD = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
  return (
    <Section icon={Home} title={t("Хостел")}
      action={<Link href="/hostels" className="text-xs text-slate-400 hover:text-red-600 hover:underline">{t("до хостелів")} →</Link>}>
      <table className="w-full text-sm">
        <tbody className="divide-y divide-slate-100">
          {[...stays].reverse().map(s => (
            <tr key={s.stayId} className="hover:bg-slate-50">
              <td className="px-4 py-1.5 font-medium text-slate-700">
                {s.hostelName} <span className="font-normal text-slate-400">· {t(s.city)}</span>
                {!s.toDate && <span className="ml-2"><Badge color="green">{t("живе")}</Badge></span>}
              </td>
              <td className="px-4 py-1.5 text-slate-500">{fmtD(s.fromDate)} — {s.toDate ? fmtD(s.toDate) : "…"}</td>
              <td className="px-4 py-1.5 text-right tabular-nums text-slate-600">{s.monthlyRate != null ? `${s.monthlyRate.toFixed(2)} zł/${t("міс")}` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

// Одяг: видане (з магазину або вручну), вартість «маємо зняти» / фактично
// знято (місяць сводної), повернення на склад. Магазин і склад — сторінка /clothing.
type WorkerClothingItem = {
  id: number; itemType: string; size: string | null; condition: string | null; ownership: string | null;
  price: number | null; deducted: boolean; deductedAmount: number | null; deductedMonth: string | null;
  writtenOff: boolean; issuedAt: string | null; returnedAt: string | null; periodMonth: string | null; note: string | null;
  dueMonth?: string | null; partNo?: number | null; partsTotal?: number | null; partOf?: number | null;
};
type ClothingStockRow = { id: number; itemType: string; name: string | null; size: string | null; condition: string; price: number | null; qty: number; isActive: boolean };

function WorkerClothing({ workerId }: { workerId: number }) {
  const t = useT();
  const qc = useQueryClient();
  const { labelOf } = useClothingTypes();
  const [issuing, setIssuing] = useState(false);
  const [returning, setReturning] = useState<WorkerClothingItem | null>(null);
  const { data } = useQuery<{ rows: WorkerClothingItem[] }>({
    queryKey: ["worker-clothing", workerId], queryFn: () => get(`/clothing?workerId=${workerId}`),
  });
  const inv = () => { qc.invalidateQueries({ queryKey: ["worker-clothing", workerId] }); qc.invalidateQueries({ queryKey: ["clothing-stock"] }); };
  const rows = data?.rows ?? [];
  const fmtD = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
  // Нічого не видавалось — секція взагалі не рендериться (менше інфи в
  // профілі); видати перший одяг усе одно можна зі сторінки /clothing.
  if (!rows.length) return null;
  return (
    <>
    <Section icon={Shirt} title={t("Одяг")} empty={t("Одяг не видавався")}
      action={<>
        <Link href="/clothing" className="text-xs text-slate-400 hover:text-red-600 hover:underline">{t("до магазину")} →</Link>
        <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setIssuing(true)}><Plus className="h-3.5 w-3.5" /> {t("Видати")}</Button>
      </>}>
      {!rows.length ? null : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-130 text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th className="px-4 py-2">{t("Що")}</th><th className="px-3 py-2">{t("Видано")}</th>
                <th className="px-3 py-2">{t("Повернуто")}</th><th className="px-3 py-2 text-right">{t("Маємо зняти")}</th>
                <th className="px-3 py-2">{t("Фактично знято")}</th><th className="px-2 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(i => (
                <tr key={i.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2 font-medium text-slate-700">
                    {t(labelOf(i.itemType))}
                    {i.size && <span className="ml-1 text-slate-400">· {i.size}</span>}
                    {i.partNo != null && i.partsTotal != null && <span className="ml-1 text-xs text-slate-500">({t("частина")} {i.partNo}/{i.partsTotal})</span>}
                    {i.condition && <span className="ml-1.5 align-middle">{i.condition === "new" ? <Badge color="blue">{t("новий")}</Badge> : <Badge color="slate">{t("БУ")}</Badge>}</span>}
                    {i.writtenOff && <span className="ml-1.5 align-middle"><Badge color="slate">{t("списано")}</Badge></span>}
                  </td>
                  <td className="px-3 py-2 text-slate-500">{i.issuedAt ? fmtD(i.issuedAt) : i.periodMonth ?? "—"}</td>
                  <td className="px-3 py-2 text-slate-500">{i.returnedAt ? fmtD(i.returnedAt) : "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-600">{i.price != null ? `${i.price.toFixed(2)} zł` : "—"}</td>
                  <td className="px-3 py-2">
                    {i.deducted
                      ? <Badge color="green">{(i.deductedAmount ?? i.price)?.toFixed(2)} zł{i.deductedMonth ? ` · ${i.deductedMonth}` : ""}</Badge>
                      : i.returnedAt ? <span className="text-xs text-slate-400">{t("повернуто без зняття")}</span>
                      : i.price != null ? <Badge color="rose">{t("ще ні")}{i.dueMonth ? ` · ${t("з")} ${fmtMonthShort(i.dueMonth)}` : ""}</Badge> : "—"}
                  </td>
                  <td className="px-2 py-2 text-right">
                    {!i.returnedAt && i.partOf == null && (
                      <button className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        onClick={() => setReturning(i)}>
                        ↩ {t("Повернення")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
    {issuing && <IssueClothingModal workerId={workerId} onClose={() => setIssuing(false)} onSaved={() => { inv(); setIssuing(false); }} />}
    {returning && (
      <ReturnClothingModal itemId={returning.id} label={`${t(labelOf(returning.itemType))}${returning.size ? ` · ${returning.size}` : ""}`}
        onClose={() => setReturning(null)} onSaved={() => { inv(); setReturning(null); }} />
    )}
  </>
  );
}

// Повернення на склад: дата + стан, у якому річ вертається (нове чи БУ).
// Типово БУ — ношене нове стає вживаним; нерозпаковане можна повернути новим.
export function ReturnClothingModal({ itemId, label, onClose, onSaved }: {
  itemId: number; label: string; onClose: () => void; onSaved: () => void;
}) {
  const t = useT();
  const [date, setDate] = useState(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }));
  const [condition, setCondition] = useState<"used" | "new">("used");
  const save = useMutation({
    mutationFn: () => post(`/clothing/${itemId}/return`, { date, condition }),
    onSuccess: () => { toast.success(t("Повернуто на склад")); onSaved(); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <Modal open onClose={onClose} title={t("Прийняти повернення?")}>
      <div className="space-y-3">
        <div className="text-sm text-slate-600">{label}</div>
        <div className="grid grid-cols-2 gap-3">
          <div><Label>{t("Дата повернення")}</Label><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
          <div><Label>{t("Повертається як")}</Label>
            <Select value={condition} onChange={e => setCondition(e.target.value as "used" | "new")}>
              <option value="used">{t("БУ")}</option>
              <option value="new">{t("новий")}</option>
            </Select>
          </div>
        </div>
        <p className="text-xs text-slate-400">{t("Річ додасться на склад у вибраному стані. Незняту вартість більше не буде видно у «до зняття».")}</p>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>{t("Повернути")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// Видача зі складу: з фіксованим працівником (профіль) або з вибором (сторінка «Одяг»)
export function IssueClothingModal({ workerId, onClose, onSaved }: { workerId?: number; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const { data: stock = [] } = useQuery<ClothingStockRow[]>({ queryKey: ["clothing-stock"], queryFn: () => get("/clothing/stock") });
  const available = stock.filter(s => s.isActive && s.qty > 0);
  const [stockId, setStockId] = useState("");
  const [price, setPrice] = useState("");
  const [date, setDate] = useState(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }));
  const [note, setNote] = useState("");
  const [plan, setPlan] = useState(defaultPlan()); // як знімати: зразу / 2–3 місяці / N частин
  const [pickedWorker, setPickedWorker] = useState("");
  const { data: workers = [] } = useQuery<{ id: number; fullName: string }[]>({
    queryKey: ["workers-light"], queryFn: () => get("/workers"), enabled: workerId == null,
  });
  const targetWorkerId = workerId ?? (pickedWorker ? Number(pickedWorker) : null);
  const { labelOf } = useClothingTypes();
  const sel = available.find(s => String(s.id) === stockId);
  const stockLabel = (s: ClothingStockRow) =>
    `${t(labelOf(s.itemType))}${s.name ? ` ${s.name}` : ""}${s.size ? ` · ${s.size}` : ""} · ${s.condition === "new" ? t("новий") : t("БУ")}${s.price != null ? ` · ${s.price.toFixed(2)} zł` : ""} · ${s.qty} ${t("шт")}`;
  const save = useMutation({
    mutationFn: () => post("/clothing/issue", {
      stockId: Number(stockId), workerId: targetWorkerId,
      ...(price.trim() !== "" ? { price: Number(price) } : {}), date, note,
      parts: plan.parts, firstMonth: plan.firstMonth,
    }),
    onSuccess: () => { toast.success(t("Видано")); onSaved(); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <Modal open onClose={onClose} title={t("Видати одяг зі складу")}>
      <div className="space-y-3">
        {workerId == null && (
          <div><Label>{t("Працівник")}</Label>
            <Select value={pickedWorker} onChange={e => setPickedWorker(e.target.value)}>
              <option value="">—</option>
              {workers.map(w => <option key={w.id} value={w.id}>{w.fullName}</option>)}
            </Select></div>
        )}
        <div><Label>{t("Позиція складу")}</Label>
          <Select value={stockId} onChange={e => { setStockId(e.target.value); setPrice(""); }}>
            <option value="">—</option>
            {available.map(s => <option key={s.id} value={s.id}>{stockLabel(s)}</option>)}
          </Select>
          {!available.length && <p className="mt-1 text-xs text-amber-600">{t("Склад порожній — додай позиції на сторінці «Одяг» → «Магазин».")}</p>}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><Label>{t("Ціна зняття, зл")}</Label>
            <Input type="number" value={price} onChange={e => setPrice(e.target.value)} placeholder={sel?.price != null ? String(sel.price) : "0"} />
          </div>
          <div><Label>{t("Дата видачі")}</Label><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
        </div>
        {(price.trim() !== "" ? Number(price) : sel?.price ?? 0) > 0 && (
          <InstallmentPicker value={plan} onChange={setPlan} amount={price.trim() !== "" ? Number(price) : sel?.price ?? 0} />
        )}
        <div><Label>{t("Нотатка")}</Label><Input value={note} onChange={e => setNote(e.target.value)} /></div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
          <Button loading={save.isPending} onClick={() => stockId && targetWorkerId != null && save.mutate()}>{t("Видати")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// Історія змін профілю: журнал worker_changes (хто/що/коли, з якої дати діє)
// Історія анкети — записи worker_changes `q.<поле>` (services/questionnaireJournal.ts, 20.10.2026):
// підписи — ті самі, що в модалці анкети; гранульні адреси — «Адреса …: Województwo» тощо
const Q_FIELD_LABEL: Record<string, string> = {
  status: "Статус анкети", payoutMethod: "Спосіб виплати",
  firstName: "Ім'я", middleName: "Друге ім'я", lastName: "Прізвище", fullName: "Імʼя в списках", pesel: "PESEL",
  passportNumber: "Номер паспорта", passportCountry: "Країна паспорта", passportIssuedAt: "Паспорт видано", passportExpiresAt: "Паспорт дійсний до",
  birthPlace: "Місце народження", sex: "Стать (документ)", citizenship: "Громадянство",
  addressPl: "Адреса в Польщі", postalCode: "Поштовий індекс", city: "Місто/gmina", addressRegistered: "Адреса замельдування",
  motherName: "Імʼя мами", fatherName: "Імʼя тата", bankName: "Банк", bankIban: "IBAN", phone: "Телефон", email: "Email",
  taxOffice: "Urząd skarbowy", nfzBranch: "NFZ", emergencyContact: "Контакт для екстрених випадків",
  isStudent: "Студент", schoolName: "Навчальний заклад", hasOtherEmployment: "Є інша робота", otherEmploymentNote: "Деталі іншої зайнятості",
  isRegisteredUnemployed: "Зареєстрований(а) як безробітний(а) в PL", nip: "NIP", taxOfficeAddress: "Адреса Urzędu Skarbowego",
  pit0: "Ulga dla młodych — 0% PIT (до 26 років)", seriaINumerDowodu: "Seria i numer dowodu", waivesTaxAdvance: "Відмова від авансу податку",
  ankietaInnyPracodawca: "Інший роботодавець (ZUS)", ankietaEmeryt: "Емерит", ankietaRencista: "Рецист (інвалідність — пенсія)",
  ankietaNiepelnosprawnosc: "Інвалідність", ankietaSkladkaChorobowa: "Хоче хворобову складку (добровільно)",
};
const Q_ADDR_PART: Record<string, string> = {
  Wojewodztwo: "Województwo", Powiat: "Powiat", Gmina: "Gmina", Miejscowosc: "Miejscowość", Ulica: "Ulica", NumerDomu: "Numer domu", KodPocztowy: "Kod pocztowy",
};
const isQField = (field: string) => field.startsWith("q.");
function qFieldLabel(field: string, t: (s: string) => string): string {
  const key = field.slice(2);
  const m = key.match(/^(reg|zam)([A-Z]\w*)$/);
  const label = m ? `${t(m[1] === "reg" ? "Адреса замельдування" : "Адреса проживання")}: ${Q_ADDR_PART[m[2]!] ?? m[2]}` : t(Q_FIELD_LABEL[key] ?? key);
  return `${t("Анкета")} · ${label}`;
}

function ChangesTimeline({ workerId, canUndo }: { workerId: number; canUndo?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const confirm = useConfirm();
  // «видалити зміну»: сервер повертає попереднє значення, перераховує зачеплені
  // сводні від дати набуття і зносить запис із журналу
  const removeChange = useMutation({
    mutationFn: (id: number) => del(`/svodni/profile-change/${id}`),
    onSuccess: (r: any) => {
      qc.invalidateQueries({ queryKey: ["worker"] });
      qc.invalidateQueries({ queryKey: ["worker-changes"] });
      qc.invalidateQueries({ queryKey: ["svodni"] });
      toast.success(r?.skippedLocked?.length
        ? t("Зміну видалено; затверджені місяці не чіпались: {m}", { m: r.skippedLocked.map((x: any) => x.month).join(", ") })
        : t("Зміну видалено, значення повернуто"));
    },
    onError: (e: any) => toast.error(e.message),
  });
  const { data: changes = [] } = useQuery<{
    id: number; field: string; oldValue: string | null; newValue: string | null;
    effectiveDate: string; appliedRows: { month: string }[] | null;
    skippedLocked: { month: string }[] | null; adminName: string | null; createdAt: string;
    factoryName?: string | null; // зміна по фабриці (години в повідомленні)
  }[]>({ queryKey: ["worker-changes", workerId], queryFn: () => get(`/workers/${workerId}/changes`) });
  // журнал зберігає id — для показу підтягуємо назви фабрик/посад
  const { data: factories = [] } = useQuery<Factory[]>({ queryKey: ["factories"], queryFn: () => get("/factories") });
  const { data: positions = [] } = useQuery<{ id: number; name: string }[]>({ queryKey: ["positions"], queryFn: () => get("/positions") });
  const showVal = (field: string, v: string | null, withDates = false): string => {
    if (v == null || v === "") return "—";
    if (isQField(field)) {
      const k = field.slice(2);
      if (k === "status") return t(QUESTIONNAIRE_STATUS[v]?.label ?? v);
      if (k === "sex") return v === "M" ? t("Чоловіча") : v === "F" ? t("Жіноча") : v;
      if (k === "payoutMethod") return v === "reka" ? t("Готівка") : v;
      return fmtVal(v, t);
    }
    if (field === "fireNote") return v === "notStarted" ? t("Не приступив до роботи") : v; // нотатка — вільний текст, як є
    if (field === "factoryId" || field === "factoryEnded" || field === "factoryAdded" || field === "transfer") return factories.find(f => String(f.id) === v)?.name ?? v;
    if (field === "terminationDate") return v.replace(/ @(\d+)$/, (_m, id) => ` · ${factories.find(f => String(f.id) === id)?.name ?? `#${id}`}`);
    if (field === "positionId") return positions.find(p => String(p.id) === v)?.name ?? v;
    // «self 2026-08-20..2026-09-03 @13» / «firma @13» (services/selfTransport.ts journalSelfTransport):
    // показуємо режим · фабрика; дата події — у бейджі «діє з». Межі періоду додаємо
    // лише коли обидві сторони «сам» (правка/відкриття періоду), інакше вони дублюють бейдж.
    if (field === "selfTransport") {
      const m = v.match(/^(self|firma)(?: (\S+)\.\.(\S*))? @(\d+)$/);
      if (!m) return v;
      const fac = factories.find(f => String(f.id) === m[4])?.name ?? `#${m[4]}`;
      const dates = withDates && m[2] ? ` ${m[2]} → ${m[3] || t("досі")}` : "";
      return `${m[1] === "self" ? t("Доїжджає сам") : t("Возить фірма")}${dates} · ${fac}`;
    }
    return fmtVal(v, t);
  };
  // на вкладці «Історія» порожній журнал — явний рядок, а не порожня сторінка
  if (!changes.length) return <Section icon={History} title={t("Історія змін")} empty={t("Змін у профілі ще не було")}>{null}</Section>;
  return (
    <Section icon={History} title={t("Історія змін")}>
      <div className="max-h-80 divide-y divide-slate-100 overflow-auto">
        {changes.map(c => (
          <div key={c.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-5 py-2 text-sm">
            <span className="font-medium text-slate-700">{isQField(c.field) ? qFieldLabel(c.field, t) : t(CHANGE_FIELD_LABEL[c.field] ?? c.field)}{c.factoryName ? ` · ${c.factoryName}` : ""}:</span>
            {(() => { const wd = c.field === "selfTransport" && !!c.oldValue?.startsWith("self") && !!c.newValue?.startsWith("self"); return (
              <span className="text-slate-500">{showVal(c.field, c.oldValue, wd)} → <span className="font-medium text-slate-700">{showVal(c.field, c.newValue, wd)}</span></span>
            ); })()}
            {!isQField(c.field) && <span className="rounded bg-sky-50 px-1.5 text-xs font-medium text-sky-700">{t("діє з")} {c.effectiveDate}</span>}
            {!!c.appliedRows?.length && <span className="rounded bg-emerald-50 px-1.5 text-xs text-emerald-700">{t("сводні: {n}", { n: c.appliedRows.length })}</span>}
            {!!c.skippedLocked?.length && <span className="rounded bg-amber-50 px-1.5 text-xs text-amber-700">🔒 {c.skippedLocked.map(s => s.month).join(", ")}</span>}
            <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-slate-400">
              {c.adminName ?? (isQField(c.field) ? t("працівник") : "—")} · {new Date(c.createdAt).toLocaleDateString("uk-UA")}
              {canUndo && !isQField(c.field) && !["fired", "restored", "fireUndone", "selfTransport", "merged", "fireDate", "fireNote", "transfer"].includes(c.field) && (
                <button type="button"
                  title={t("Видалити зміну: значення повернеться до попереднього, сводні перерахуються, запис зникне з історії")}
                  onClick={async () => {
                    if (await confirm({
                      title: t("Видалити зміну?"),
                      message: `${t(CHANGE_FIELD_LABEL[c.field] ?? c.field)}: ${showVal(c.field, c.newValue)} → ${showVal(c.field, c.oldValue)}. ${t("Профіль і зачеплені сводні повернуться до попереднього стану.")}`,
                      confirmText: t("Видалити"),
                    })) removeChange.mutate(c.id);
                  }}
                  className="rounded p-0.5 text-slate-300 transition hover:bg-rose-50 hover:text-rose-600">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </span>
          </div>
        ))}
      </div>
    </Section>
  );
}

// ─── Аванси працівника (гейт editData — як /advances) ─────────────────────────
function WorkerAdvances({ workerId }: { workerId: number }) {
  const t = useT();
  const { data } = useQuery<{
    paidTotal: number;
    rows: { id: number; amount: number; status: string; comment: string | null; factory: string | null; payoutMonth: string | null; payoutGroup: string | null; paidAt: string | null; paidMethod: string | null; svodniMonth: string | null; createdAt: string }[];
  }>({ queryKey: ["worker-advances", workerId], queryFn: () => get(`/workers/${workerId}/advances`) });
  const rows = data?.rows ?? [];
  const STATUS: Record<string, { label: string; color: "amber" | "blue" | "rose" | "green" }> = {
    pending: { label: t("На розгляді"), color: "amber" }, approved: { label: t("Передано до виплати"), color: "blue" },
    rejected: { label: t("Відхилено"), color: "rose" }, paid: { label: t("Виплачено"), color: "green" },
  };
  const fmtD = (iso: string) => new Date(iso).toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit", year: "2-digit" });
  // Авансів не було — секція взагалі не рендериться (менше інфи в профілі).
  if (!rows.length) return null;
  return (
    <Section icon={Wallet} title={t("Аванси")} empty={t("Авансів ще не було")}
      extra={data != null && data.paidTotal > 0 ? <span className="text-xs text-slate-400">{t("виплачено разом")} <b className="text-slate-600">{data.paidTotal} zł</b></span> : undefined}
      action={<Link href="/advances" className="text-xs text-slate-400 hover:text-red-600 hover:underline">{t("до авансів")} →</Link>}>
      {!rows.length ? null : (
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {rows.map(r => {
                const s = STATUS[r.paidAt ? "paid" : r.status] ?? STATUS.pending;
                return (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="whitespace-nowrap px-4 py-1.5 text-slate-500">{fmtD(r.paidAt ?? r.createdAt)}</td>
                    <td className="px-3 py-1.5 text-right font-medium tabular-nums text-slate-700">{r.amount} zł</td>
                    <td className="px-3 py-1.5 text-slate-500" title={r.comment ?? undefined}>{r.factory ?? "—"}</td>
                    <td className="px-3 py-1.5"><Badge color={s!.color}>{s!.label}</Badge></td>
                    <td className="px-3 py-1.5 text-right text-xs text-slate-400">
                      {r.svodniMonth ? `${t("у сводній")} ${r.svodniMonth}` : r.payoutMonth ? `${t("група")} ${r.payoutGroup ?? "—"} · ${r.payoutMonth}` : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

// ─── Пропуски і штрафи працівника (всі затверджені тижні) ─────────────────────
function WorkerAbsences({ workerId }: { workerId: number }) {
  const t = useT();
  const { data } = useQuery<{
    total: number; justified: number; penaltyTotal: number;
    absences: { entryId: number; factory: string | null; date: string; shift: string; reason: string | null; explainedAt?: string | null; attachments?: { id: number; fileName: string | null; fileMime: string | null }[]; excused: boolean; justified: boolean; penalty: number; deductedMonth: string | null; deductedAmount: number | null; officeNote?: string | null }[];
  }>({ queryKey: ["worker-absences", workerId], queryFn: () => get(`/workers/${workerId}/absences`) });
  const rows = data?.absences ?? [];
  return (
    <Section icon={UserX} title={t("Пропуски і штрафи")} empty={t("Пропусків немає")}
      extra={data != null && rows.length > 0 ? (
        <span className="text-xs text-slate-400">
          {data.total}{data.justified > 0 ? ` (+${data.justified} ${t("виправд.")})` : ""} · {t("штрафи")} <b className="text-slate-600">{data.penaltyTotal} zł</b>
        </span>
      ) : undefined}
      action={<Link href="/absences" className="text-xs text-slate-400 hover:text-red-600 hover:underline">{t("до відсутностей")} →</Link>}>
      {!rows.length ? null : (
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {rows.map(a => (
                <tr key={a.entryId} className="hover:bg-slate-50">
                  <td className="whitespace-nowrap px-4 py-1.5 text-slate-500">{a.date}</td>
                  <td className="px-3 py-1.5 text-slate-500">{a.factory ?? "—"} · {a.shift} {t("зм")}</td>
                  <td className="px-3 py-1.5">
                    {a.justified ? <Badge color="green">{t("виправдано")}</Badge>
                      : a.excused ? <Badge color="amber">{t("відпросився")}</Badge>
                      : <Badge color="rose">{t("не вийшов")}</Badge>}
                    {a.reason && <span className="ml-1.5 text-xs text-slate-400" title={a.explainedAt ? `${a.reason} (${t("пояснено")} ${new Date(a.explainedAt).toLocaleDateString("uk-UA")})` : a.reason}>{a.reason.length > 24 ? a.reason.slice(0, 24) + "…" : a.reason}{a.explainedAt && <span className="ml-1 text-slate-300">({new Date(a.explainedAt).toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit" })})</span>}</span>}
                    {!!a.attachments?.length && <span className="ml-1"><AbsenceFiles files={a.attachments} compact /></span>}
                    {a.officeNote && <span className="ml-1.5 text-xs text-amber-700" title={`${t("Нотатка офісу")}: ${a.officeNote}`}>📌</span>}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {a.penalty > 0 ? <span className="font-medium text-rose-600">−{a.penalty} zł</span> : <span className="text-slate-300">—</span>}
                  </td>
                  <td className="px-3 py-1.5 text-right text-xs text-slate-400">{a.deductedMonth ? `${t("у сводній")} ${a.deductedMonth}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

// ─── Сводна по місяцях (cap svodni; konto/готівка є в відповіді лише з svodniSensitive) ──
function WorkerSvodni({ workerId }: { workerId: number }) {
  const t = useT();
  type Row = { id: number; month: string; city: string; firm: string | null; factoryLabel: string; hours: number | null; shifts: number | null; rateNetto: number | null; premia: number | null; zaliczka: number | null; kara: number | null; doWyplaty: number | null; gotowka?: number | null; konto?: number | null };
  const { data: rows = [] } = useQuery<Row[]>({ queryKey: ["worker-svodni", workerId], queryFn: () => get(`/workers/${workerId}/svodni`) });
  const sensitive = rows.length > 0 && "konto" in rows[0]!;
  const num = (v: number | null | undefined) => v == null || v === 0 ? <span className="text-slate-300">—</span> : <span className="tabular-nums">{Math.round(v * 100) / 100}</span>;
  return (
    <Section icon={Activity} title={t("Сводна по місяцях")} empty={t("Рядків сводної ще немає")}
      action={<Link href="/svodni" className="text-xs text-slate-400 hover:text-red-600 hover:underline">{t("до сводних")} →</Link>}>
      {!rows.length ? null : (
        <div className="max-h-96 overflow-auto">
          <table className="w-full min-w-130 text-sm">
            <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th className="px-4 py-2">{t("Місяць")}</th><th className="px-3 py-2">{t("Фабрика")}</th>
                <th className="px-3 py-2 text-right">{t("Год")}</th><th className="px-3 py-2 text-right">{t("Ставка")}</th>
                <th className="px-3 py-2 text-right">{t("До виплати")}</th>
                <th className="px-3 py-2 text-right">Premia</th><th className="px-3 py-2 text-right">Zaliczka</th>
                <th className="px-3 py-2 text-right">Kara</th>
                {sensitive && <th className="px-3 py-2 text-right">Konto</th>}
                {sensitive && <th className="px-3 py-2 text-right">{t("Готівка")}</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(r => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="whitespace-nowrap px-4 py-1.5 font-medium text-slate-700">{r.month}</td>
                  <td className="px-3 py-1.5 text-slate-500" title={`${r.city}${r.firm ? ` · ${r.firm}` : ""}`}>{r.factoryLabel}</td>
                  <td className="px-3 py-1.5 text-right text-slate-600">{num(r.hours)}</td>
                  <td className="px-3 py-1.5 text-right text-slate-600">{num(r.rateNetto)}</td>
                  <td className="px-3 py-1.5 text-right font-medium text-emerald-700">{num(r.doWyplaty)}</td>
                  <td className="px-3 py-1.5 text-right text-slate-600">{num(r.premia)}</td>
                  <td className="px-3 py-1.5 text-right text-slate-600">{num(r.zaliczka)}</td>
                  <td className="px-3 py-1.5 text-right text-slate-600">{num(r.kara)}</td>
                  {sensitive && <td className="px-3 py-1.5 text-right text-slate-600">{num(r.konto)}</td>}
                  {sensitive && <td className="px-3 py-1.5 text-right text-slate-600">{num(r.gotowka)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
