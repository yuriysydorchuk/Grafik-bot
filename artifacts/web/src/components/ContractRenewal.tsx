// Сторінка «Продовження умов» /contract-renewal (#91, рішення власника 15–16.12.2026): усі умови, що кінчаються до
// вибраної дати, одним списком по фабриках; типово вибрані всі, кого можна продовжити, — зайвих знімають
// галочкою й запускають одним натиском. Підписана обома згенерована → аннекс (кінець + ставка з дати); підписана
// лише працівником → спершу підпис фірми, потім аннекс; скан → нова умова. Лінк на підпис — звичайні 72 год.
// Прогін іде у фоні на сервері (services/contractRenewal.ts) — сторінка опитує стан і показує результат по рядку.
// Скоуп-адмін бачить лише фабрики свого доступу. Скан без підтвердженої анкети не вибирається — для таких одна
// задача офісу «підтвердити анкети» з чеклістом людей (виконавця обирає той, хто ставить; рішення власника — Антон).
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Send } from "lucide-react";
import { toast } from "sonner";
import { get, post, type RenewalList, type RenewalRow, type RenewalJob, type RenewalResult } from "../lib/api";
import { Card, Spinner, Input, Select, Empty, Button } from "./ui";
import { useT, type TFn } from "../lib/i18n";

const dmy = (d: string | null) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : "—");
const zl = (n: number | null) => (n == null ? "—" : `${n.toFixed(2).replace(".", ",")} zł`);
const live = (r: RenewalRow) => !r.renewal && !r.laterContractId && !r.siblingOf;
const selectable = (r: RenewalRow) => r.action !== "waitSignature" && live(r) && r.questionnaireOk !== false;
const needsQuestionnaire = (r: RenewalRow) => live(r) && r.questionnaireOk === false;
const ACTION_LABEL: Record<RenewalRow["action"], string> = {
  annex: "Аннекс",
  companySignThenAnnex: "Підпис фірми + аннекс",
  newContract: "Нова умова (скан)",
  waitSignature: "Не підписана працівником",
};
const STATUS_SHORT: Record<string, string> = { signed: "підписано", worker_signed: "підписав працівник", sent: "надіслано", viewed: "відкрито", approved: "затверджено", draft: "чернетка" };

export default function ContractRenewal() {
  const t = useT();
  const qc = useQueryClient();
  const [endBy, setEndBy] = useState("");
  const { data, isLoading, isFetching } = useQuery<RenewalList>({
    queryKey: ["contract-renewal", endBy],
    queryFn: () => get(`/contract-renewal${endBy ? `?endBy=${endBy}` : ""}`),
  });
  const [params, setParams] = useState<{ dateTo: string; rate: string; rateFrom: string } | null>(null);
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const [workingOnly, setWorkingOnly] = useState(true);
  const [factory, setFactory] = useState("");
  const [q, setQ] = useState("");
  const [jobRunning, setJobRunning] = useState(false);
  const [assignee, setAssignee] = useState("");
  const seen = useRef<Set<number>>(new Set()); // рядки, які офіс уже бачив: їхній вибір не перезаписуємо

  // параметри кампанії — з типових значень сервера (раз), вибір — усі, кого можна продовжити (при кожному новому списку)
  useEffect(() => {
    if (!data) return;
    setParams(p => p ?? { dateTo: data.defaults.dateTo, rate: data.defaults.rate != null ? data.defaults.rate.toFixed(2).replace(".", ",") : "", rateFrom: data.defaults.rateFrom });
    // новий рядок — вибраний типово; уже бачений — лишається як офіс поставив (оновлення списку після прогону
    // не повертає галочки, які зняли вручну)
    setSelected(prev => {
      const next = new Set<number>();
      for (const r of data.rows.filter(selectable)) if (!seen.current.has(r.contractId) || prev?.has(r.contractId)) next.add(r.contractId);
      for (const r of data.rows) seen.current.add(r.contractId);
      return next;
    });
    if (data.job && !data.job.finishedAt) setJobRunning(true);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data: job } = useQuery<RenewalJob | null>({
    queryKey: ["contract-renewal-job"],
    queryFn: () => get("/contract-renewal/job"),
    refetchInterval: jobRunning ? 2000 : false,
  });
  useEffect(() => {
    if (jobRunning && job?.finishedAt) {
      setJobRunning(false);
      qc.invalidateQueries({ queryKey: ["contract-renewal"] });
      const okN = job.results.filter(r => r.ok).length;
      toast.success(t("Продовження завершено: {ok} з {n}", { ok: okN, n: job.total }), { description: okN < job.total ? t("Причини відмов — у колонці «Результат».") : undefined });
    }
  }, [job, jobRunning]); // eslint-disable-line react-hooks/exhaustive-deps
  const results = useMemo(() => new Map<number, RenewalResult>((job?.results ?? []).map(r => [r.contractId, r])), [job]);

  const all = data?.rows ?? [];
  const rows = useMemo(() => {
    const query = q.trim().toLowerCase();
    return all.filter(r => (!workingOnly || r.workingNow) && (!factory || String(r.factoryId) === factory)
      && (!query || r.workerName.toLowerCase().includes(query) || (r.workerCode ?? "").toLowerCase().includes(query)));
  }, [all, workingOnly, factory, q]);
  const idleHidden = all.filter(r => !r.workingNow).length;
  const factories = useMemo(() => [...new Map(all.map(r => [r.factoryId, r.factoryName])).entries()].sort((a, b) => a[1].localeCompare(b[1], "pl")), [all]);
  const groups = useMemo(() => {
    const m = new Map<number, RenewalRow[]>();
    for (const r of rows) m.set(r.factoryId, [...(m.get(r.factoryId) ?? []), r]);
    return [...m.values()];
  }, [rows]);
  // запускаємо лише вибраних, що видно на екрані (фільтр «працює зараз» ховає — значить, не шлемо)
  const toRun = rows.filter(r => selectable(r) && selected?.has(r.contractId));
  const canPick = rows.filter(selectable);
  const allPicked = canPick.length > 0 && canPick.every(r => selected?.has(r.contractId));
  const toggle = (ids: number[], on: boolean) => setSelected(prev => { const n = new Set(prev ?? []); ids.forEach(id => (on ? n.add(id) : n.delete(id))); return n; });

  const rate = Number((params?.rate ?? "").replace(",", "."));
  const paramsOk = !!params && /^\d{4}-\d{2}-\d{2}$/.test(params.dateTo) && /^\d{4}-\d{2}-\d{2}$/.test(params.rateFrom) && Number.isFinite(rate) && rate >= 10 && rate <= 200;
  const counts = useMemo(() => {
    const c = { annex: 0, companySignThenAnnex: 0, newContract: 0, noTg: 0 };
    for (const r of toRun) { c[r.action as keyof typeof c]++; if (!r.telegram) c.noTg++; }
    return c;
  }, [toRun]);

  const run = useMutation({
    mutationFn: () => post<RenewalJob>("/contract-renewal/run", { contractIds: toRun.map(r => r.contractId), dateTo: params!.dateTo, rate, rateFrom: params!.rateFrom }),
    onSuccess: j => { qc.setQueryData(["contract-renewal-job"], j); setJobRunning(true); },
    onError: (e: any) => toast.error(e.message),
  });
  const start = () => {
    const msg = t("Надіслати на підпис {n} документів?\n\nАннекс: {a}\nПідпис фірми + аннекс: {c}\nНова умова (скан): {s}\n\nКінець умови: {to}; ставка {rate} брутто/год з {from}.\nБез Telegram: {noTg} — їм лінки треба буде передати вручну.", {
      n: toRun.length, a: counts.annex, c: counts.companySignThenAnnex, s: counts.newContract,
      to: dmy(params!.dateTo), rate: zl(rate), from: dmy(params!.rateFrom), noTg: counts.noTg,
    });
    const over = toRun.filter(r => r.aptBlockedFrom && params!.dateTo >= r.aptBlockedFrom).length; // #90: не блокуємо, але кажемо
    if (window.confirm(over ? `${msg}\n\n${t("⚠ Довше, ніж дозволяє ліміт агенційної праці 18 місяців: {n}", { n: over })}` : msg)) run.mutate();
  };
  const noQuest = rows.filter(needsQuestionnaire);
  const qTask = useMutation({
    mutationFn: () => post<{ taskId: number; people: number }>("/contract-renewal/questionnaire-task", { contractIds: noQuest.map(r => r.contractId), assigneeAdminId: Number(assignee) }),
    onSuccess: r => toast.success(t("Задачу створено: підтвердити анкети ({n})", { n: r.people }), { action: { label: t("Відкрити"), onClick: () => { window.location.href = `/tasks?task=${r.taskId}`; } } }),
    onError: (e: any) => toast.error(e.message),
  });
  const manualLinks = (job?.results ?? []).filter(r => r.ok && !r.notified && r.link);
  const copyLinks = () => {
    const byId = new Map(all.map(r => [r.contractId, r]));
    const text = manualLinks.map(r => `${byId.get(r.contractId)?.workerName ?? `#${r.contractId}`} — ${r.link}`).join("\n");
    navigator.clipboard?.writeText(text).then(() => toast.success(t("Скопійовано {n} лінків", { n: manualLinks.length })), () => toast.error(t("Не вдалося скопіювати")));
  };

  if (isLoading || !data || !params || !selected) return <Spinner />;
  const busy = jobRunning || run.isPending;
  return (
    <div>
      <Card className="mb-3 flex flex-wrap items-end gap-3 px-4 py-3">
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          {t("Умови, що кінчаються до")}
          <Input type="date" value={endBy || data.endBy} onChange={e => e.target.value && setEndBy(e.target.value)} className="w-40" />
        </label>
        <span className="pb-2 text-slate-300">→</span>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          {t("Новий кінець умови")}
          <Input type="date" value={params.dateTo} onChange={e => setParams({ ...params, dateTo: e.target.value })} className="w-40" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          {t("Ставка брутто/год")}
          <Input value={params.rate} onChange={e => setParams({ ...params, rate: e.target.value })} className="w-24" inputMode="decimal" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          {t("Ставка діє з")}
          <Input type="date" value={params.rateFrom} onChange={e => setParams({ ...params, rateFrom: e.target.value })} className="w-40" />
        </label>
        <div className="ml-auto flex flex-col items-end gap-1">
          <Button onClick={start} disabled={!toRun.length || !paramsOk || busy} loading={busy}>
            <Send className="h-4 w-4" /> {t("Надіслати на підпис ({n})", { n: toRun.length })}
          </Button>
          {!paramsOk && <span className="text-xs text-rose-600">{t("Перевірте дати й ставку (10–200 zł)")}</span>}
        </div>
        <p className="basis-full text-xs text-slate-400">
          {t("Ставка нижча за вказану піднімається до неї, вища — лишається. Скан, підписаний поза системою, отримує нову умову з дня після кінця старої. Лінк на підпис діє 72 години.")}
        </p>
      </Card>

      {job && (
        <Card className="mb-3 flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
          {!job.finishedAt
            ? <span className="flex items-center gap-2 text-slate-600"><span className="h-2 w-2 animate-pulse rounded-full bg-blue-500" />{t("Іде продовження: {d} з {n}", { d: job.done, n: job.total })}</span>
            : <span className="text-slate-600">{t("Останній прогін: успішно {ok}, відмов {bad} з {n}", { ok: job.results.filter(r => r.ok).length, bad: job.results.filter(r => !r.ok).length, n: job.total })}</span>}
          <div className="h-1.5 w-40 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-blue-500 transition-all" style={{ width: `${job.total ? Math.round(100 * job.done / job.total) : 0}%` }} /></div>
          {manualLinks.length > 0 && (
            <Button variant="secondary" className="ml-auto" onClick={copyLinks}><Copy className="h-4 w-4" /> {t("Скопіювати лінки без Telegram ({n})", { n: manualLinks.length })}</Button>
          )}
        </Card>
      )}

      {noQuest.length > 0 && (
        <Card className="mb-3 flex flex-wrap items-center gap-3 border-amber-200 bg-amber-50 px-4 py-2.5 text-sm">
          <span className="text-amber-800">{t("Анкета не підтверджена: {n} — нову умову замість скана без неї не згенерувати.", { n: new Set(noQuest.map(r => r.workerId)).size })}</span>
          <div className="ml-auto flex items-center gap-2">
            <Select value={assignee} onChange={e => setAssignee(e.target.value)} className="w-48">
              <option value="">{t("Кому дати задачу…")}</option>
              {data.admins.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
            <Button variant="secondary" disabled={!assignee || qTask.isPending} loading={qTask.isPending}
              onClick={() => window.confirm(t("Створити задачу «підтвердити анкети» на {n} людей?", { n: new Set(noQuest.map(r => r.workerId)).size })) && qTask.mutate()}>
              {t("Задача: підтвердити анкети")}
            </Button>
          </div>
        </Card>
      )}

      <Card className="mb-3 flex flex-wrap items-center gap-3 px-4 py-2.5">
        <Input value={q} onChange={e => setQ(e.target.value)} placeholder={t("Пошук за іменем або кодом")} className="w-56" />
        <Select value={factory} onChange={e => setFactory(e.target.value)} className="w-48">
          <option value="">{t("Усі фабрики")}</option>
          {factories.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select>
        <label className="flex items-center gap-1.5 text-sm text-slate-600">
          <input type="checkbox" checked={workingOnly} onChange={e => setWorkingOnly(e.target.checked)} /> {t("лише ті, хто працює зараз")}
          {idleHidden > 0 && <span className="text-xs text-slate-400">· {workingOnly ? t("приховано {n} без роботи", { n: idleHidden }) : t("з них {n} без роботи", { n: idleHidden })}</span>}
        </label>
        <span className="ml-auto text-sm text-slate-500">{isFetching ? "…" : t("{n} умов, вибрано {s}", { n: rows.length, s: toRun.length })}</span>
      </Card>

      <Card className="overflow-hidden">
        {rows.length === 0 ? <Empty>{t("Немає умов, що кінчаються до цієї дати.")}</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-400">
                <tr>
                  <th className="w-8 px-3 py-2"><input type="checkbox" checked={allPicked} disabled={busy || !canPick.length} onChange={e => toggle(canPick.map(r => r.contractId), e.target.checked)} title={t("Вибрати всіх")} /></th>
                  <th className="px-3 py-2 whitespace-nowrap">{t("Працівник")}</th>
                  <th className="px-3 py-2 whitespace-nowrap">{t("Фірма")}</th>
                  <th className="px-3 py-2 whitespace-nowrap">{t("Умова")}</th>
                  <th className="px-3 py-2 whitespace-nowrap">{t("Що буде")}</th>
                  <th className="px-3 py-2 whitespace-nowrap">{t("Ставка")}</th>
                  <th className="px-3 py-2 whitespace-nowrap">{t("Результат")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {groups.map(g => {
                  const pick = g.filter(selectable);
                  const on = pick.length > 0 && pick.every(r => selected.has(r.contractId));
                  return (
                    <Fragment key={g[0]!.factoryId}>
                      <tr className="bg-slate-50/80">
                        <td className="px-3 py-1.5"><input type="checkbox" checked={on} disabled={busy || !pick.length} onChange={e => toggle(pick.map(r => r.contractId), e.target.checked)} /></td>
                        <td colSpan={6} className="px-3 py-1.5 text-xs font-semibold text-slate-600">
                          {g[0]!.factoryName} <span className="font-normal text-slate-400">· {t("{n} умов, вибрано {s}", { n: g.length, s: pick.filter(r => selected.has(r.contractId)).length })}</span>
                        </td>
                      </tr>
                      {g.map(r => <Row key={r.contractId} r={r} t={t} picked={selected.has(r.contractId)} busy={busy} onPick={v => toggle([r.contractId], v)}
                        rate={paramsOk ? rate : null} rateFrom={params.rateFrom} dateTo={params.dateTo} res={results.get(r.contractId)} />)}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function Row({ r, t, picked, busy, onPick, rate, rateFrom, dateTo, res }: {
  r: RenewalRow; t: TFn; picked: boolean; busy: boolean; onPick: (v: boolean) => void; rate: number | null; rateFrom: string; dateTo: string; res?: RenewalResult;
}) {
  const can = selectable(r);
  const what = r.renewal
    ? <span className="text-emerald-700">{t(r.renewal.kind === "annex" ? "Аннекс уже є" : "Нова умова вже є")} · {t(STATUS_SHORT[r.renewal.status] ?? r.renewal.status)}</span>
    : r.laterContractId ? <span className="text-slate-500">{t("Є наступна умова")}</span>
    : r.siblingOf ? <span className="text-slate-500" title={`#${r.siblingOf}`}>{t("Продовжується інша умова цієї фабрики")}</span>
    : r.questionnaireOk === false ? <span className="text-amber-700">{t(ACTION_LABEL[r.action])} · {t("анкета не підтверджена")}</span>
    : <span className={r.action === "waitSignature" ? "text-amber-700" : "text-slate-700"}>{t(ACTION_LABEL[r.action])}</span>;
  const raise = can && rate != null && (r.currentRate == null || r.currentRate < rate);
  return (
    <tr className={can ? "" : "bg-slate-50/40 text-slate-400"}>
      <td className="px-3 py-1.5"><input type="checkbox" checked={can && picked} disabled={!can || busy} onChange={e => onPick(e.target.checked)} /></td>
      <td className="px-3 py-1.5">
        <Link href={`/workers/${r.workerId}`} className="font-medium text-slate-700 hover:text-red-600 hover:underline">{r.workerName}</Link>
        {r.workerCode && <span className="ml-1 text-xs text-slate-400">#{r.workerCode}</span>}
        {!r.telegram && <span className="ml-1.5 rounded bg-amber-100 px-1 text-[10px] font-medium text-amber-700" title={t("Без Telegram — лінк на підпис треба передати вручну")}>{t("без TG")}</span>}
        {!r.workingNow && <span className="ml-1.5 text-[10px] text-slate-400">{t("не працює")}</span>}
      </td>
      <td className="px-3 py-1.5 text-slate-500">{r.companyName ?? "—"}</td>
      <td className="px-3 py-1.5 whitespace-nowrap text-slate-600">
        {dmy(r.dateFrom)} – <span className="font-medium">{dmy(r.dateTo)}</span>
        {r.scan && <span className="ml-1.5 text-xs text-slate-400">{t("скан")}</span>}
        {can && r.aptBlockedFrom && dateTo >= r.aptBlockedFrom && (
          <div className="text-xs font-medium text-rose-600" title={t("Ліміт агенційної праці: 18 місяців з 36 в одного клієнта")}>⚠ {t("ліміт 18 міс. вичерпається {d}", { d: dmy(r.aptBlockedFrom) })}</div>
        )}
      </td>
      <td className="px-3 py-1.5 text-xs">{what}</td>
      <td className="px-3 py-1.5 whitespace-nowrap text-xs">
        <span className="text-slate-500">{zl(r.currentRate)}</span>
        {can && rate != null && (raise
          ? <span className="text-slate-700"> → <span className="font-medium">{zl(rate)}</span> {t("з")} {dmy(rateFrom)}</span>
          : <span className="text-slate-400"> · {t("без змін")}</span>)}
      </td>
      <td className="px-3 py-1.5 text-xs"><ResultCell res={res} t={t} /></td>
    </tr>
  );
}

function ResultCell({ res, t }: { res?: RenewalResult; t: TFn }) {
  if (!res) return <span className="text-slate-300">—</span>;
  if (!res.ok) return <span className="text-rose-600" title={res.code}>{res.error ?? t("Помилка")}</span>;
  if (res.notified) return <span className="text-emerald-700">✓ {t("надіслано в Telegram")}</span>;
  return (
    <button className="inline-flex items-center gap-1 text-amber-700 hover:underline" title={res.link ?? ""}
      onClick={() => res.link && navigator.clipboard?.writeText(res.link).then(() => toast.success(t("Лінк скопійовано")), () => toast.error(t("Не вдалося скопіювати")))}>
      <Copy className="h-3 w-3" /> {t("створено, скопіювати лінк")}
    </button>
  );
}
