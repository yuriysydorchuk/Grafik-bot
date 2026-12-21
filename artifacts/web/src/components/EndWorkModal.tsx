// «Закінчити роботу» (21.12.2026) — єдина дія завершення роботи людини: кнопка в шапці профілю (усі умови
// вибрано), кнопка в рядку умови (вибрано цю умову) і рядок списку працівників — та сама модалка й той самий
// результат (services/endWork.ts). До дії показує по кожній умові, які документи будуть і чому якихось не буде.
import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, FileText, Mail, UserX, X } from "lucide-react";
import { get, post, del } from "../lib/api";
import { useT } from "../lib/i18n";
import { Button, Spinner, Modal, Select, Label } from "./ui";
import { TerminationEmailModal } from "./TerminationEmailModal";

type Note = "needsCompanySign" | "noSignPermission" | "alreadyTerminated" | "notSignedByWorker" | "startsLater" | "endsSameDay" | "noWypowTemplate" | "noZaswTemplate";
type EwContract = {
  id: number; factoryId: number; companyId: number | null; companyName: string | null; status: string;
  dateFrom: string | null; dateTo: string | null; terminationDate: string | null;
  selectable: boolean; needsCompanySign: boolean; wypowiedzenie: boolean; zaswiadczenie: boolean; notes: Note[];
};
type EwFactory = { factoryId: number; factoryName: string; primary: boolean; live: boolean; noContract: boolean; unsigned: number; inScope: boolean; contracts: EwContract[] };
type EwPreview = { workerId: number; date: string; isActive: boolean; canSign: boolean; planned: { date: string; factoryId: number | null } | null; factories: EwFactory[] };
type EwResult = {
  whole: boolean; firedNow: boolean; planned: boolean; notStarted: boolean; reportOffered?: boolean;
  contracts: { id: number; signedNow: boolean; wypowiedzenieDocId: number | null; error?: string }[];
  factories: { factoryId: number; endedNow: boolean; error?: string }[];
  errors: string[];
};

const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const fmt = (d: string | null) => d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : "…";
const SIGNED_LIKE = ["signed", "worker_signed"];

export function EndWorkModal({ worker, contractId, onClose }: {
  worker: { id: number; fullName: string; telegramId?: string | null };
  contractId?: number;   // відкрито з рядка умови — вибрана лише вона
  onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [date, setDate] = useState(today());
  const [by, setBy] = useState<"worker" | "company">("worker");
  const [picked, setPicked] = useState<Set<number> | null>(null);       // умови
  const [pickedF, setPickedF] = useState<Set<number> | null>(null);     // фабрики без умови
  const [notStarted, setNotStarted] = useState(false);
  const [note, setNote] = useState("");
  const [offerReport, setOfferReport] = useState(!!worker.telegramId);
  const [result, setResult] = useState<EwResult | null>(null);
  const [mail, setMail] = useState<{ date: string; factoryId: number | null } | null>(null);
  const [doneDate, setDoneDate] = useState(""); // дата, з якою справді виконано (поле могли змінити, поки йшов запит)

  const q = useQuery<EwPreview>({
    queryKey: ["end-work", worker.id, date, by],
    queryFn: () => get(`/workers/${worker.id}/end-work?date=${date}&by=${by}`),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
    placeholderData: prev => prev,
  });
  const p = q.data;

  // перший вибір: з рядка умови — лише вона; з шапки/списку — усе, що можна вибрати у своєму доступі
  useEffect(() => {
    if (!p || picked) return;
    const all = p.factories.filter(f => f.inScope).flatMap(f => f.contracts);
    setPicked(new Set(contractId != null ? all.filter(c => c.id === contractId && c.selectable).map(c => c.id) : all.filter(c => c.selectable).map(c => c.id)));
    setPickedF(new Set(contractId != null ? [] : p.factories.filter(f => f.live && f.noContract && f.inScope).map(f => f.factoryId)));
  }, [p, picked, contractId]);
  // після зміни дати умова могла стати недоступною — зняти її з вибору
  useEffect(() => {
    if (!p || !picked) return;
    const ok = new Set(p.factories.flatMap(f => f.contracts).filter(c => c.selectable).map(c => c.id));
    if ([...picked].some(id => !ok.has(id))) setPicked(new Set([...picked].filter(id => ok.has(id))));
  }, [p, picked]);

  const sel = picked ?? new Set<number>();
  const selF = pickedF ?? new Set<number>();
  const summary = useMemo(() => {
    if (!p) return null;
    // «не приступив» анулює й умову, що ще не почалась, — як на сервері (planEndWork)
    const coversNs = (ns: boolean) => (c: EwContract) => sel.has(c.id) || (!!c.terminationDate && c.terminationDate <= date) || (ns && c.notes.includes("startsLater"));
    const covers = coversNs(notStarted);
    const signed = (f: EwFactory) => f.contracts.filter(c => SIGNED_LIKE.includes(c.status));
    const coveredBy = (cv: (c: EwContract) => boolean) => (f: EwFactory) => f.noContract ? selF.has(f.factoryId) : signed(f).every(cv);
    const covered = coveredBy(covers);
    const acted = (f: EwFactory) => selF.has(f.factoryId) || f.contracts.some(c => sel.has(c.id));
    const live = p.factories.filter(f => f.live);
    const whole = live.every(covered);
    return {
      whole,
      wholeNs: live.every(coveredBy(coversNs(true))),
      ends: live.filter(f => acted(f) && covered(f)).map(f => f.factoryName),
      stays: live.filter(f => !covered(f)).map(f => f.factoryName),
      toSign: p.factories.flatMap(f => f.contracts).filter(c => sel.has(c.id) && c.needsCompanySign).length,
      noDocs: p.factories.filter(f => selF.has(f.factoryId)).map(f => f.factoryName),
      empty: !sel.size && !selF.size,
    };
  }, [p, sel, selF, date, notStarted]);
  useEffect(() => { if (summary && !summary.wholeNs && notStarted) setNotStarted(false); }, [summary, notStarted]);

  const invalidate = () => {
    for (const k of [["worker"], ["workers"], ["worker-changes"], ["worker-contracts", worker.id], ["worker-factories", worker.id], ["worker-legality", worker.id], ["tasks"], ["end-work", worker.id]]) qc.invalidateQueries({ queryKey: k });
  };
  const run = useMutation({
    mutationFn: (date: string) => post<EwResult>(`/workers/${worker.id}/end-work`, {
      date, by, contractIds: [...sel], factoryIds: [...selF], note: note.trim() || undefined,
      notStarted: notStarted || undefined, offerReport: offerReport && summary?.whole && !notStarted ? true : undefined,
    }),
    onSuccess: (r, sentDate) => { invalidate(); setDoneDate(sentDate); setResult(r); if (!r.errors.length) toast.success(r.whole ? (r.firedNow ? t("Працівника звільнено") : t("Звільнення заплановано")) : t("Збережено")); },
    onError: (e: any) => toast.error(e.message),
  });
  const cancelPlanned = useMutation({
    mutationFn: () => post(`/workers/${worker.id}/termination`, { date: null }),
    onSuccess: () => { invalidate(); toast.success(t("Виповідзення скасовано")); },
    onError: (e: any) => toast.error(e.message),
  });
  const cancelContract = useMutation({
    mutationFn: (id: number) => del(`/contracts/${id}/termination`),
    onSuccess: () => { invalidate(); toast.success(t("Виповідзення скасовано")); },
    onError: (e: any) => toast.error(e.message),
  });

  const noteText = (n: Note): string => ({
    needsCompanySign: t("підписав лише працівник — фірма підпише перед виповідзенням"),
    noSignPermission: t("підписати від фірми може лише роль з правом на документи"),
    alreadyTerminated: t("на умові вже є виповідзення"),
    notSignedByWorker: t("працівник не підписав — документів звільнення по ній не буде"),
    startsLater: t("умова починається пізніше за цю дату"),
    endsSameDay: t("умова й так закінчується в цей день — wypowiedzenie не потрібне"),
    noWypowTemplate: t("немає шаблону wypowiedzenia для цієї фірми — документа не буде"),
    noZaswTemplate: t("немає шаблону zaświadczenia для цієї фірми — документа не буде"),
  })[n];
  const toggle = (id: number) => setPicked(prev => { const n = new Set(prev ?? []); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleF = (id: number) => setPickedF(prev => { const n = new Set(prev ?? []); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const factoryName = (id: number | null) => id == null ? null : p?.factories.find(f => f.factoryId === id)?.factoryName ?? `#${id}`;

  if (mail) return <TerminationEmailModal workerId={worker.id} date={mail.date} factoryId={mail.factoryId} onClose={() => { setMail(null); onClose(); }} />;

  if (result) {
    const ended = result.factories.filter(f => f.endedNow || result.planned);
    return (
      <Modal open onClose={onClose} title={t("Закінчити роботу — {name}", { name: worker.fullName })} size="lg">
        <div className="space-y-3 text-sm">
          <p className={`font-medium ${result.errors.length && !result.firedNow ? "text-rose-700" : "text-slate-700"}`}>
            {result.errors.length && !result.firedNow
              ? t("Не все зроблено: людину не звільнено й нічого не заплановано далі за місцем помилки. Виправте причину й повторіть — уже поставлені виповідзення видно в рядках умов.")
              : result.whole
              ? (result.firedNow ? t("Працівника звільнено {date}.", { date: fmt(doneDate) }) : t("Звільнення заплановано на {date}: у цей день система закриє все сама.", { date: fmt(doneDate) }))
              : result.planned ? t("Заплановано на {date}.", { date: fmt(doneDate) }) : t("Зроблено.")}
          </p>
          {!!ended.length && !result.whole && <p className="text-xs text-slate-500">{t("Робота закінчується на")}: {ended.map(f => factoryName(f.factoryId)).join(", ")}</p>}
          <ul className="space-y-1">
            {result.contracts.map(c => (
              <li key={c.id} className="flex items-start gap-2 text-xs">
                {c.error ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" /> : <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />}
                <span>
                  {t("Умова")} #{c.id}
                  {c.signedNow && <> · {t("підпис фірми додано")}</>}
                  {c.wypowiedzenieDocId ? <> · {t("wypowiedzenie згенеровано — задача «надіслати на підпис» у виконавця")}</> : !c.error && <> · {t("без wypowiedzenia")}</>}
                  {c.error && <span className="text-rose-600"> · {c.error}</span>}
                </span>
              </li>
            ))}
          </ul>
          {!result.notStarted && <p className="text-xs text-slate-500">{t("Zaświadczenie й задачі ZUS (ZWUA) ставить ланцюжок звільнення в день закриття умови — вони зʼявляться в задачах.")}</p>}
          {result.notStarted && <p className="text-xs text-slate-500">{t("Не приступив: умови анульовано, документів звільнення немає; ZWUA — лише якщо людину вже зголосили.")}</p>}
          {result.reportOffered && <p className="text-xs text-emerald-700">{t("Пропозицію здати рапорт надіслано в бот")}</p>}
          {!!result.errors.length && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {result.errors.map((e, i) => <div key={i}>{e}</div>)}
            </div>
          )}
          <div className="flex justify-end gap-2">
            {!result.notStarted && !result.errors.length && (
              <Button variant="secondary" onClick={() => setMail({ date: doneDate, factoryId: result.whole ? null : result.factories[0]?.factoryId ?? null })}><Mail className="h-4 w-4" /> {t("лист роботодавцю")}</Button>
            )}
            <Button onClick={onClose}>{t("Закрити")}</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open onClose={onClose} title={t("Закінчити роботу — {name}", { name: worker.fullName })} size="lg">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[11rem_1fr]">
          <div><Label>{t("Останній робочий день")}</Label><input type="date" value={date} disabled={run.isPending} onChange={e => setDate(e.target.value)} className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm" /></div>
          <div>
            <Label>{t("Ініціатор")}</Label>
            <Select value={by} onChange={e => setBy(e.target.value as "worker" | "company")}>
              <option value="worker">{t("працівник (wypowiedzenie od zleceniobiorcy)")}</option>
              <option value="company">{t("фірма (wypowiedzenie od zleceniodawcy, з печаткою)")}</option>
            </Select>
          </div>
        </div>

        {!p ? <Spinner /> : (
          <>
            {p.planned && (
              <div className="flex items-start justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                <span>{p.planned.factoryId != null ? t("Уже заплановано: йде з {factory} {date}", { factory: factoryName(p.planned.factoryId) ?? "", date: fmt(p.planned.date) }) : t("Уже заплановано звільнення з {date}", { date: fmt(p.planned.date) })}</span>
                <button type="button" className="shrink-0 font-medium hover:text-rose-600" disabled={cancelPlanned.isPending} onClick={() => cancelPlanned.mutate()}>{t("скасувати")}</button>
              </div>
            )}
            <div className="space-y-3">
              <p className="text-xs text-slate-500">{t("Позначте умови, які закінчуються. Закриєте всі умови фабрики — робота на ній закінчиться; усі фабрики — людину буде звільнено.")}</p>
              {!p.factories.length && <p className="text-sm text-slate-500">{t("У людини немає фабрики й умов — буде просто звільнення.")}</p>}
              {p.factories.map(f => (
                <div key={f.factoryId} className={`rounded-xl border p-3 ${f.live ? "border-slate-200" : "border-dashed border-slate-200 bg-slate-50"}`}>
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-700">
                    {f.factoryName}
                    {f.primary && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">{t("основна")}</span>}
                    {!f.live && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">{t("людина тут уже не працює")}</span>}
                    {!f.inScope && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">{t("поза вашим доступом")}</span>}
                  </div>
                  <div className="space-y-2">
                    {f.contracts.filter(c => SIGNED_LIKE.includes(c.status)).map(c => (
                      <label key={c.id} className={`flex items-start gap-2 rounded-lg px-2 py-1.5 text-sm ${c.selectable && f.inScope ? "cursor-pointer hover:bg-slate-50" : "opacity-80"}`}>
                        <input type="checkbox" className="mt-1 accent-red-600" disabled={!c.selectable || !f.inScope} checked={sel.has(c.id)} onChange={() => toggle(c.id)} />
                        <span className="min-w-0 flex-1">
                          <span className="text-slate-700">{t("Умова")} #{c.id}{c.companyName ? ` · ${c.companyName}` : ""} · {fmt(c.dateFrom)} – {c.dateTo ? fmt(c.dateTo) : t("безстрокова")}</span>
                          {c.terminationDate && (
                            <span className="ml-2 inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 text-xs text-amber-800">
                              {t("виповідзення")} {fmt(c.terminationDate)}
                              {f.inScope && <button type="button" title={t("Скасувати виповідзення")} onClick={e => { e.preventDefault(); cancelContract.mutate(c.id); }} className="hover:text-rose-600"><X className="h-3 w-3" /></button>}
                            </span>
                          )}
                          <span className="mt-0.5 block text-xs">
                            {(c.wypowiedzenie || c.zaswiadczenie) && (
                              <span className="mr-2 inline-flex items-center gap-1 text-emerald-700"><FileText className="h-3 w-3" />
                                {t("буде")}: {[c.wypowiedzenie && (by === "company" ? t("wypowiedzenie від фірми") : t("wypowiedzenie від працівника")), c.zaswiadczenie && "zaświadczenie"].filter(Boolean).join(", ")}
                              </span>
                            )}
                            {c.notes.map(n => <span key={n} className={`mr-2 ${n === "endsSameDay" || n === "needsCompanySign" ? "text-slate-500" : "text-amber-700"}`}>· {noteText(n)}</span>)}
                          </span>
                        </span>
                      </label>
                    ))}
                    {f.live && f.noContract && (
                      <label className={`flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-sm ${f.inScope ? "cursor-pointer" : ""}`}>
                        <input type="checkbox" className="mt-1 accent-red-600" disabled={!f.inScope} checked={selF.has(f.factoryId)} onChange={() => toggleF(f.factoryId)} />
                        <span>
                          <span className="font-medium text-amber-900">{t("Закінчити роботу без умови")}</span>
                          <span className="block text-xs text-amber-800">{t("Людина працює тут без підписаної умови — документів звільнення не буде. Якщо умова мала бути, спершу згенеруйте її.")}</span>
                        </span>
                      </label>
                    )}
                    {f.unsigned > 0 && <p className="text-xs text-slate-500">{t("Непідписаних умов: {n} — вони лишаться як є; якщо людина йде, скасуйте їх у рядку умови.", { n: f.unsigned })}</p>}
                  </div>
                </div>
              ))}
            </div>

            {summary && !summary.empty && (
              <div className={`rounded-lg border px-3 py-2 text-xs ${summary.whole ? "border-rose-200 bg-rose-50 text-rose-800" : "border-slate-200 bg-slate-50 text-slate-700"}`}>
                {summary.whole
                  ? (date <= today() ? t("Людину буде звільнено одразу ({date}).", { date: fmt(date) }) : t("Людину буде звільнено {date} (система зробить це сама).", { date: fmt(date) }))
                  : <>{summary.ends.length ? <>{t("Робота закінчиться на")}: <b>{summary.ends.join(", ")}</b>. </> : <>{t("Закриються лише вибрані умови.")} </>}
                    {!!summary.stays.length && <>{t("Людина лишається на")}: {summary.stays.join(", ")}.</>}</>}
                {summary.toSign > 0 && <div className="mt-1">{t("Спершу фірма підпише умов: {n}.", { n: summary.toSign })}</div>}
                {!!summary.noDocs.length && <div className="mt-1 text-amber-800">{t("Без документів звільнення")}: {summary.noDocs.join(", ")}</div>}
              </div>
            )}

            <label className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${!summary?.wholeNs ? "border-slate-100 bg-slate-50 opacity-60" : notStarted ? "border-amber-300 bg-amber-50" : "border-slate-200"}`}>
              <input type="checkbox" className="mt-0.5" disabled={!summary?.wholeNs} checked={notStarted} onChange={e => setNotStarted(e.target.checked)} />
              <span>
                <span className="font-medium text-slate-700">{t("Не приступив до роботи")}</span>
                <span className="block text-xs text-slate-500">{summary?.wholeNs ? t("Людина оформилась, але не вийшла жодного дня: умови анулюються, задачі зголошення до ZUS скасовуються, документи звільнення не створюються") : t("лише коли закінчуються всі умови й фабрики")}</span>
              </span>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-xs text-slate-500">{notStarted ? t("Нотатка — що сталося (обовʼязково)") : t("Нотатка до звільнення (необовʼязково)")}</span>
              <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={500} className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm" />
            </label>
            {summary?.whole && !notStarted && date <= today() && (
              <label className={`flex items-start gap-2 text-sm ${worker.telegramId ? "" : "opacity-60"}`}>
                <input type="checkbox" className="mt-0.5" disabled={!worker.telegramId} checked={offerReport && !!worker.telegramId} onChange={e => setOfferReport(e.target.checked)} />
                <span className="text-slate-700">{t("Запропонувати здати рапорт у боті")}{!worker.telegramId && <span className="text-xs text-slate-500"> · {t("працівник не підключений до бота")}</span>}</span>
              </label>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>{t("Скасувати")}</Button>
              <Button variant="danger" loading={run.isPending} disabled={!summary || (summary.empty && !(notStarted && summary.whole) && p.factories.some(f => f.live)) || (notStarted && !note.trim())} onClick={() => run.mutate(date)}>
                <UserX className="h-4 w-4" /> {summary?.whole ? t("Звільнити") : t("Закінчити роботу")}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
