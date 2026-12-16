// «Легалізація» (/legalization, cap `legalization`) — дашборд світлофорів по
// документах: зведення-чипи, фільтри, таблиця з причинами (розгортання рядка),
// Excel-експорт, перерахунок усіх. Фаза 2 плану worker-docs-signing (D6).
// #89 (15.12.2026): дві вкладки — «Перебування і праця» (статус без осі «умова») та «Умови й документи»
// (умови нема / закінчилась / не підписана, бракує обовʼязкових документів); типово — лише ті, хто
// працює зараз (r.work.now: слід роботи за 20 днів, зміна в графіку наперед або новий найм).
import { Fragment, useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, FileSpreadsheet, ChevronDown, ChevronUp } from "lucide-react";
import { toast } from "sonner";
import { get, post, type LegalizationDashboard, type LegalizationRow, type LegalityStatus } from "../lib/api";
import { Card, Spinner, Select, Input, Empty, Button } from "../components/ui";
import { PageHeader } from "../components/Layout";
import { useT, type TFn } from "../lib/i18n";
import {
  LEGALITY_STATUSES, LEGALITY_LABEL, LEGALITY_BADGE, LEGALITY_DOT, LEGALITY_ROW,
  AXIS_LABEL, AXIS_RED_LABEL, MISMATCH_LABEL, reasonText, daysUntil, stayWorkStatus, axisStatusLabel,
} from "../lib/legality";
import { NatFlag } from "../lib/nationality";
import { LEGAL_LABEL, type LegalStatus } from "../lib/legalStatus";
import { useLeadDays, expiryTone, expiryTextCls } from "../lib/leadDays";
const TASK_STATUS_SHORT: Record<string, string> = { open: "нова", in_progress: "в роботі", review: "на перевірці" };

type SortKey = "expiry" | "name" | "status";
type View = "legal" | "contracts";
const MISSING_DOCS = "Бракує документів";
// вкладка «Умови й документи»: що саме не так — причина осі «умова», а коли умова в порядку — брак документів
const contractIssue = (r: LegalizationRow): string | null => {
  const lg = r.legality;
  if (!lg) return null;
  if (lg.contract !== "legal") return axisStatusLabel("contract", lg);
  return lg.requiredMissing.length ? MISSING_DOCS : r.aptLimit ? APT_LIMIT : null;
};
// #90: ліміт агенційної праці 18 з 36 місяців близько / вичерпано / умова довша за нього — поряд з іншою причиною теж
const APT_LIMIT = "Ліміт APT (18 міс.)";
const hasIssue = (r: LegalizationRow, k: string) => contractIssue(r) === k || (k === APT_LIMIT && !!r.aptLimit);
// статус рядка в поточній вкладці: «Перебування і праця» — без осі «умова»
const rowStatus = (r: LegalizationRow, view: View): LegalityStatus | null => {
  const lg = r.legality;
  if (!lg) return null;
  return view === "legal" ? stayWorkStatus(lg) : lg.contract !== "legal" ? lg.contract : "unknown";
};
const OWN_LABEL = new Set([MISSING_DOCS, APT_LIMIT, "Без фабрики", "Чекає підпису фірми"]); // решта причин — про умову: чип «Умова: відсутня»
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const fmtDay = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const NOT_COMPUTED_BADGE = "bg-slate-100 text-slate-500 ring-slate-200";

// Плитки дашборду ведуть сюди з початковим фільтром: /legalization?status=illegal,
// ?soon=1 (строк ≤30 днів), ?review=1 (потребують перевірки).
function initialFilters() {
  const p = new URLSearchParams(window.location.search);
  return { status: p.get("status") ?? "", soon: p.get("soon") === "1", review: p.get("review") === "1", view: (p.get("view") === "contracts" ? "contracts" : "legal") as View, q: p.get("q") ?? "", all: p.get("all") === "1" || !!p.get("q") };
}

export default function Legalization() {
  const t = useT();
  const qc = useQueryClient();
  const ld = useLeadDays(); // жовта/червона зона з правила «Строки та нагадування»
  const init = useMemo(initialFilters, []);
  const { data, isLoading } = useQuery<LegalizationDashboard>({ queryKey: ["legalization"], queryFn: () => get("/legalization") });

  const [q, setQ] = useState(init.q);
  const [factory, setFactory] = useState("");
  const [company, setCompany] = useState("");
  const [status, setStatus] = useState(init.status);
  const [soon, setSoon] = useState(init.soon);
  const [reviewOnly, setReviewOnly] = useState(init.review);
  const [view, setView] = useState<View>(init.view);
  const [workingOnly, setWorkingOnly] = useState(!init.all); // #89: типово лише ті, хто працює зараз
  const [sort, setSort] = useState<SortKey>("expiry");
  const [sortDir, setSortDir] = useState<1 | -1>(1);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const recompute = useMutation({
    mutationFn: () => post<{ total: number; byOverall: Record<string, number>; reviewRequired: number }>("/legalization/recompute-all"),
    onSuccess: r => {
      qc.invalidateQueries({ queryKey: ["legalization"] });
      toast.success(t("Перераховано {n}", { n: r.total }), { description: t("Потребують перевірки: {n}", { n: r.reviewRequired }) });
    },
    onError: (e: any) => toast.error(e.message),
  });

  const allRows = data?.rows ?? [];
  // рядки вкладки: «Умови й документи» — лише ті, де є що виправляти; далі — «працює зараз»
  const inView = useMemo(() => (view === "legal" ? allRows : allRows.filter(r => contractIssue(r) || r.aptLimit)), [allRows, view]);
  const idleHidden = useMemo(() => inView.filter(r => !r.work?.now).length, [inView]);
  const rows = useMemo(() => (workingOnly ? inView.filter(r => r.work?.now) : inView), [inView, workingOnly]);
  // чипи рахуються з того, що на екрані (вкладка + «працює зараз»), а не з усіх активних
  const chips = useMemo(() => {
    const byStatus: Record<string, number> = {}; let notComputed = 0, review = 0, pendingDocs = 0;
    for (const r of rows) {
      if (!r.legality) notComputed++;
      else { const k = view === "legal" ? stayWorkStatus(r.legality) : contractIssue(r); if (k) byStatus[k] = (byStatus[k] ?? 0) + 1; }
      if (view === "contracts" && r.aptLimit && (!r.legality || contractIssue(r) !== APT_LIMIT)) byStatus[APT_LIMIT] = (byStatus[APT_LIMIT] ?? 0) + 1; // людина з двома причинами — в обох чипах
      if (r.legality?.reviewRequired || r.pendingDocs > 0) review++;
      pendingDocs += r.pendingDocs;
    }
    return { byStatus, notComputed, review, pendingDocs };
  }, [rows, view]);
  const issueKeys = useMemo(() => Object.keys(chips.byStatus).sort((a, b) => chips.byStatus[b]! - chips.byStatus[a]!), [chips]);
  const switchView = (v: View) => { setView(v); setStatus(""); };
  const factories = useMemo(
    () => [...new Map(rows.filter(r => r.factoryId).map(r => [r.factoryId!, r.factoryName ?? ""])).entries()].sort((a, b) => a[1].localeCompare(b[1], "uk")),
    [rows],
  );
  const companies = useMemo(
    () => [...new Map(rows.filter(r => r.companyId).map(r => [r.companyId!, r.companyName ?? ""])).entries()].sort((a, b) => a[1].localeCompare(b[1], "uk")),
    [rows],
  );

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    let list = rows.filter(r => {
      if (query && !r.fullName.toLowerCase().includes(query) && !(r.workerCode ?? "").toLowerCase().includes(query)) return false;
      if (factory && String(r.factoryId ?? "") !== factory) return false;
      if (company && String(r.companyId ?? "") !== company) return false;
      if (status) {
        if (status === "notComputed") { if (r.legality) return false; }
        else if (view === "legal" ? rowStatus(r, view) !== status : !hasIssue(r, status)) return false;
      }
      if (soon) { const d = daysUntil(r.legality?.nextExpiryAt); if (d === null || d > ld.warn) return false; }
      // «потребують перевірки» = або движок питає підтвердження, або є аплоуд з бота, що
      // чекає офіс (той самий query-параметр ?review=1 веде сюди з плитки «на перевірці»)
      if (reviewOnly && !r.legality?.reviewRequired && r.pendingDocs === 0) return false;
      return true;
    });
    const cmp: Record<SortKey, (a: LegalizationRow, b: LegalizationRow) => number> = {
      expiry: (a, b) => {
        const da = daysUntil(a.legality?.nextExpiryAt), db_ = daysUntil(b.legality?.nextExpiryAt);
        if (da === null && db_ === null) return 0;
        if (da === null) return 1;
        if (db_ === null) return -1;
        return da - db_;
      },
      name: (a, b) => a.fullName.localeCompare(b.fullName, "pl"),
      status: (a, b) => (rowStatus(a, view) ?? "zzz").localeCompare(rowStatus(b, view) ?? "zzz"),
    };
    return [...list].sort((a, b) => sortDir * cmp[sort](a, b));
  }, [rows, q, factory, company, status, soon, reviewOnly, view, sort, sortDir]);

  const toggleRow = (id: number) => setExpanded(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const clickSort = (k: SortKey) => { if (sort === k) setSortDir(d => (d === 1 ? -1 : 1)); else { setSort(k); setSortDir(1); } };
  const sortIcon = (k: SortKey) => sort !== k ? null : (sortDir === 1 ? <ChevronUp className="inline h-3 w-3" /> : <ChevronDown className="inline h-3 w-3" />);
  const resetFilters = () => { setQ(""); setFactory(""); setCompany(""); setStatus(""); setSoon(false); setReviewOnly(false); };
  const filtersActive = !!(q || factory || company || status || soon || reviewOnly);
  const chipCls = (on: boolean, tone: "red" | "amber" = "red") => `flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition ${
    on ? (tone === "red" ? "border-red-300 bg-red-50 text-red-700" : "border-amber-300 bg-amber-50 text-amber-700") : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`;

  return (
    <div>
      <PageHeader
        title={t("Легалізація")}
        subtitle={data ? t("{n} активних, з них працюють зараз {w}; розраховано {today}", { n: data.summary.total, w: allRows.filter(r => r.work?.now).length, today: data.today }) : ""}
        action={
          <div className="flex gap-2">
            <Button variant="secondary" loading={recompute.isPending} onClick={() => recompute.mutate()}>
              <RefreshCw className="h-4 w-4" /> {t("Перерахувати всіх")}
            </Button>
            <a href="/api/legalization/excel"><Button variant="secondary"><FileSpreadsheet className="h-4 w-4" /> Excel</Button></a>
          </div>
        }
      />

      {isLoading || !data ? <Spinner /> : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex w-fit gap-1 rounded-lg bg-slate-100 p-0.5 text-sm font-medium">
              {([["legal", t("Перебування і праця")], ["contracts", t("Умови й документи")]] as const).map(([k, label]) => (
                <button key={k} onClick={() => switchView(k)}
                  className={`rounded-md px-3 py-1.5 ${view === k ? "bg-white text-slate-800 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}>
                  {label}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1.5 text-sm text-slate-600"
              title={t("Працює зараз: зміна, години фабрики або рапорт за останні {n} днів, зміна в графіку наперед або прийнятий за ці дні.", { n: data.workingDays })}>
              <input type="checkbox" checked={workingOnly} onChange={e => setWorkingOnly(e.target.checked)} /> {t("лише ті, хто працює зараз")}
              {idleHidden > 0 && <span className="text-xs text-slate-400">· {workingOnly ? t("приховано {n} без роботи за {d} днів", { n: idleHidden, d: data.workingDays }) : t("з них {n} без роботи за {d} днів", { n: idleHidden, d: data.workingDays })}</span>}
            </label>
          </div>

          <div className="mb-4 flex flex-wrap gap-2">
            {view === "legal" ? LEGALITY_STATUSES.map(s => (
              <button key={s} onClick={() => setStatus(v => (v === s ? "" : s))} className={chipCls(status === s)}>
                <span className={`h-2 w-2 rounded-full ${LEGALITY_DOT[s]}`} /> {t(LEGALITY_LABEL[s])} <span className="font-semibold">{chips.byStatus[s] ?? 0}</span>
              </button>
            )) : issueKeys.length === 0 ? <span className="px-1 py-1.5 text-sm text-slate-400">{t("Усі умови й документи в порядку.")}</span> : issueKeys.map(k => (
              <button key={k} onClick={() => setStatus(v => (v === k ? "" : k))} className={chipCls(status === k)}>
                {OWN_LABEL.has(k) ? t(k) : `${t(AXIS_LABEL.contract)}: ${t(k).toLowerCase()}`} <span className="font-semibold">{chips.byStatus[k]}</span>
              </button>
            ))}
            {view === "legal" && (
              <button onClick={() => setStatus(v => (v === "notComputed" ? "" : "notComputed"))} className={chipCls(status === "notComputed")}>
                {t("ще не рахувалось")} <span className="font-semibold">{chips.notComputed}</span>
              </button>
            )}
            <button onClick={() => setReviewOnly(v => !v)} className={chipCls(reviewOnly, "amber")}>
              {t("потребують перевірки")} <span className="font-semibold">{chips.review}</span>
            </button>
            <span className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-500">
              {t("на перевірці з бота")} <span className="font-semibold">{chips.pendingDocs}</span>
            </span>
          </div>

          <Card className="mb-4 flex flex-wrap items-center gap-2 px-4 py-2.5">
            <Input value={q} onChange={e => setQ(e.target.value)} placeholder={t("Пошук за іменем або кодом")} className="w-56" />
            <Select value={factory} onChange={e => setFactory(e.target.value)} className="w-48">
              <option value="">{t("Усі фабрики")}</option>
              {factories.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </Select>
            <Select value={company} onChange={e => setCompany(e.target.value)} className="w-40">
              <option value="">{t("Усі фірми")}</option>
              {companies.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </Select>
            <label className="flex items-center gap-1.5 text-sm text-slate-600">
              <input type="checkbox" checked={soon} onChange={e => setSoon(e.target.checked)} /> {t("строк ≤ {n} днів", { n: ld.warn })}
            </label>
            <label className="flex items-center gap-1.5 text-sm text-slate-600">
              <input type="checkbox" checked={reviewOnly} onChange={e => setReviewOnly(e.target.checked)} /> {t("потребують перевірки")}
            </label>
            {filtersActive &&<button onClick={resetFilters} className="ml-auto text-xs text-slate-400 hover:text-slate-600">{t("Скинути фільтри")}</button>}
          </Card>

          <Card className="overflow-hidden">
            {filtered.length === 0 ? <Empty>{t("Немає працівників за цим фільтром.")}</Empty> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs uppercase text-slate-400">
                    <tr>
                      <th className="cursor-pointer select-none px-3 py-2 whitespace-nowrap" onClick={() => clickSort("name")}>{t("Працівник")} {sortIcon("name")}</th>
                      <th className="px-3 py-2 whitespace-nowrap">{t("Фірма")}</th>
                      <th className="px-3 py-2 whitespace-nowrap">{t("Фабрика")}</th>
                      <th className="px-3 py-2 whitespace-nowrap">{t("Працює")}</th>
                      {view === "legal" ? <>
                        <th className="px-3 py-2 whitespace-nowrap">{t(AXIS_LABEL.stay)}</th>
                        <th className="px-3 py-2 whitespace-nowrap">{t(AXIS_LABEL.work)}</th>
                      </> : <th className="px-3 py-2 whitespace-nowrap">{t(AXIS_LABEL.contract)}</th>}
                      <th className="cursor-pointer select-none px-3 py-2 whitespace-nowrap" onClick={() => clickSort("status")}>{view === "legal" ? t("Статус") : t("Що не так")} {sortIcon("status")}</th>
                      <th className="cursor-pointer select-none px-3 py-2 whitespace-nowrap" onClick={() => clickSort("expiry")}>{t("Наступний термін")} {sortIcon("expiry")}</th>
                      <th className="px-3 py-2 whitespace-nowrap">{t("Форма легалізації")}</th>
                      <th className="px-3 py-2 whitespace-nowrap">{t("Перевірка")}</th>
                      <th className="px-3 py-2 whitespace-nowrap">{t("Відповідальний")}</th>
                      <th className="px-3 py-2 whitespace-nowrap">{t("Задача")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filtered.map(r => (
                      <RowGroup key={r.id} r={r} view={view} open={expanded.has(r.id)} onToggle={() => toggleRow(r.id)} t={t} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

function RowGroup({ r, view, open, onToggle, t }: { r: LegalizationRow; view: View; open: boolean; onToggle: () => void; t: TFn }) {
  const lg = r.legality;
  const st = rowStatus(r, view);
  // «Перебування і праця»: червоне — конкретно, якої осі бракує; «Умови й документи» — причина
  const stLabel = !lg || !st ? "" : view === "contracts" ? contractIssue(r) ?? LEGALITY_LABEL[st]
    : st === "illegal" ? (["stay", "work"] as const).filter(a => lg[a] === "illegal").map(a => t(AXIS_RED_LABEL[a])).join(" · ") : LEGALITY_LABEL[st];
  const ld = useLeadDays();
  const d = daysUntil(lg?.nextExpiryAt);
  return (
    <Fragment>
      <tr className={`cursor-pointer ${st ? LEGALITY_ROW[st] : "bg-slate-50/50"} hover:brightness-95`} onClick={onToggle}>
        <td className="px-3 py-2">
          <Link href={`/workers/${r.id}`} onClick={e => e.stopPropagation()} className="inline-flex items-center gap-1 font-medium text-slate-700 hover:text-red-600 hover:underline">
            <NatFlag value={r.nationality} />{r.fullName}
          </Link>
          {r.workerCode && <span className="ml-1 text-xs text-slate-400">#{r.workerCode}</span>}
        </td>
        <td className="px-3 py-2 text-slate-500">{r.companyName ?? "—"}</td>
        <td className="px-3 py-2 text-slate-500">{r.factoryName ?? "—"}</td>
        <td className="px-3 py-2 whitespace-nowrap"><WorkCell w={r.work} t={t} /></td>
        {view === "legal" ? <>
          <td className="px-3 py-2"><AxisCell status={lg?.stay} basis={r.stayBasis} t={t} /></td>
          <td className="px-3 py-2"><AxisCell status={lg?.work} basis={r.workBasis} t={t} /></td>
        </> : <td className="px-3 py-2"><AxisCell status={lg?.contract} basis={r.contractBasis} t={t} /></td>}
        <td className="px-3 py-2">
          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${st ? LEGALITY_BADGE[st] : NOT_COMPUTED_BADGE}`}>
            {st ? t(stLabel) : t("не рахувалось")}
          </span>
          {view === "contracts" && r.aptLimit && (
            <div className={`mt-0.5 whitespace-nowrap text-xs ${r.aptLimit.level === "over" || r.aptLimit.contractExceeds ? "text-rose-600" : "text-amber-700"}`} title={r.aptLimit.clientName}>
              {r.aptLimit.level === "over" ? t("ліміт 18 міс. вичерпано") : t("ліміт 18 міс. вичерпається {d}", { d: r.aptLimit.blockedFrom ? dmy(r.aptLimit.blockedFrom) : "—" })}
              {r.aptLimit.contractExceeds && r.aptLimit.contractTo ? ` · ${t("умова до {d}", { d: dmy(r.aptLimit.contractTo) })}` : ""}
            </div>
          )}
        </td>
        <td className="px-3 py-2">
          {lg?.nextExpiryAt ? (
            <span className={expiryTextCls(expiryTone(d, ld), "text-slate-600")}>
              {lg.nextExpiryAt}{d !== null ? ` (${d} ${t("дн.")})` : ""}
            </span>
          ) : <span className="text-slate-300">—</span>}
        </td>
        <td className="px-3 py-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-slate-600">{r.legalStatus ? t(LEGAL_LABEL[r.legalStatus as LegalStatus] ?? r.legalStatus) : "—"}</span>
            {lg?.derivedLegalStatus && lg.legacyMismatchKind === "cross_class" && (
              <span className="text-xs font-medium text-rose-600">{t(MISMATCH_LABEL.cross_class!)}</span>
            )}
          </div>
        </td>
        <td className="px-3 py-2">
          <div className="flex flex-col gap-0.5">
            {lg?.reviewRequired && <span className="text-xs font-medium text-amber-600">{t("потребує перевірки")}</span>}
            {r.pendingDocs > 0 && <span className="text-xs text-slate-400">{t("{n} на перевірці", { n: r.pendingDocs })}</span>}
          </div>
        </td>
        <td className="px-3 py-2 text-slate-500">{r.responsibleName ?? <span className="text-slate-300">—</span>}</td>
        <td className="px-3 py-2">
          {r.task ? (
            <Link href={`/tasks?task=${r.task.id}`} onClick={e => e.stopPropagation()} className="inline-flex items-center gap-1 text-xs hover:text-red-600" title={r.task.title}>
              <span className={`rounded-full px-1.5 py-0.5 ${r.task.status === "in_progress" ? "bg-blue-100 text-blue-700" : r.task.status === "review" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-600"}`}>{t(TASK_STATUS_SHORT[r.task.status] ?? r.task.status)}</span>
              <span className="text-slate-500">#{r.task.id}{r.task.count > 1 ? ` +${r.task.count - 1}` : ""}</span>
              {r.task.assigneeName && <span className="text-slate-400">· {r.task.assigneeName}</span>}
            </Link>
          ) : <span className="text-slate-300">—</span>}
        </td>
      </tr>
      {open && (
        <tr className="bg-slate-50/70">
          <td colSpan={13} className="px-4 py-3 text-xs text-slate-600">
            {lg && lg.reasons.length > 0
              ? <ul className="list-disc space-y-0.5 pl-4">{lg.reasons.map((rs, i) => <li key={i}>{reasonText(t, rs)}</li>)}</ul>
              : <span className="text-slate-400">{t("Причин немає — усе гаразд.")}</span>}
          </td>
        </tr>
      )}
    </Fragment>
  );
}

// Колонка «Працює» (#89): останній слід роботи / найближча зміна / новий найм; сірим — хто не працює
function WorkCell({ w, t }: { w: LegalizationRow["work"]; t: TFn }) {
  if (!w) return <span className="text-slate-300">—</span>;
  const last = w.last ? `${w.lastExact ? "" : "≈ "}${fmtDay(w.last)}` : null;
  if (!w.now) return <span className="text-xs text-slate-400" title={w.lastSource ? t(w.lastSource) : undefined}>{last ? t("не працює з {d}", { d: `${last}.${w.last!.slice(0, 4)}` }) : t("слідів роботи нема")}</span>;
  return (
    <div className="flex flex-col text-xs leading-tight">
      {last && <span className="text-slate-600" title={w.lastSource ? t(w.lastSource) : undefined}>{t("остання зміна {d}", { d: last })}</span>}
      {w.next && <span className="text-slate-400">{t("у графіку {d}", { d: fmtDay(w.next) })}</span>}
      {!last && !w.next && w.hired && <span className="text-blue-600">{t("новий, з {d}", { d: fmtDay(w.hired) })}</span>}
    </div>
  );
}

function AxisCell({ status, basis, t }: { status?: LegalityStatus; basis: { label: string | null; until: string | null; docId: number | null } | null; t: TFn }) {
  if (!status) return <span className="text-slate-300">—</span>;
  return (
    <div className="flex items-center gap-1.5">
      <span className={`h-2 w-2 shrink-0 rounded-full ${LEGALITY_DOT[status]}`} />
      <div className="min-w-0 max-w-[230px]">
        <div className="text-slate-700">{t(LEGALITY_LABEL[status])}</div>
        {basis?.label && <div className="truncate text-xs text-slate-400" title={`${basis.label}${basis.until ? ` · ${basis.until}` : ""}`}>{basis.label}{basis.until ? ` · ${t("до")} ${basis.until}` : ""}</div>}
      </div>
    </div>
  );
}
