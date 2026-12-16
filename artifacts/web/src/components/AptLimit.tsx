// Ліміт агенційної праці 18 з 36 місяців (#90, рішення власника 15.12.2026): рядок стану в профілі з датою
// «працює в цього клієнта з» і підказка біля дат умови/аннексу. Рахує сервер (services/aptLimit.ts); умову
// ліміт не блокує — лише попереджає, у графік людину з вичерпаним лімітом сервер не пускає.
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { get, put, type AptClient, type AptContract, type WorkerAptLimit } from "../lib/api";
import { Button, Input } from "./ui";
import { useT, type TFn } from "../lib/i18n";

const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
/** 432 → «14 міс. 12 дн.» (місяць = 30 днів, art. 114 KC) */
export const aptSpan = (t: TFn, days: number) => {
  const m = Math.floor(days / 30), d = days % 30;
  return [m > 0 || d === 0 ? t("{n} міс.", { n: m }) : null, d > 0 ? t("{n} дн.", { n: d }) : null].filter(Boolean).join(" ");
};
const TONE = {
  ok: { bar: "bg-emerald-500", text: "text-slate-500" },
  soon: { bar: "bg-amber-500", text: "text-amber-700" },
  over: { bar: "bg-rose-500", text: "text-rose-700" },
} as const;

/** place: попередження — над умовами («top»), спокійний стан — під ними («bottom»). */
export function AptLimitBlock({ workerId, place }: { workerId: number; place: "top" | "bottom" }) {
  const t = useT();
  const { data } = useQuery<WorkerAptLimit>({ queryKey: ["worker-docs", workerId, "apt-limit"], queryFn: () => get(`/workers/${workerId}/apt-limit`) });
  const [adding, setAdding] = useState(false);
  if (!data || (!data.clients.length && !data.addable.length)) return null;
  if (data.clients.some(c => c.level !== "ok" || c.contractExceeds) !== (place === "top")) return null;
  return (
    <div className="space-y-2 px-5 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
        <span className="font-semibold text-slate-700">{t("Ліміт агенційної праці")}</span>
        <span className="text-slate-400">{t("18 місяців з 36 в одного клієнта")}</span>
        {data.canEdit && data.addable.length > 0 && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="ml-auto inline-flex items-center gap-1 text-slate-500 hover:text-red-600"><Plus className="h-3 w-3" /> {t("працював там раніше")}</button>
        )}
      </div>
      {data.clients.map(c => <ClientRow key={c.key} c={c} workerId={workerId} t={t} />)}
      {adding && data.addable.map(f => (
        <div key={f.id} className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span className="font-medium">{f.name}</span>
          <SinceEdit workerId={workerId} factoryId={f.id} value={null} t={t} onClose={() => setAdding(false)} />
        </div>
      ))}
    </div>
  );
}

function ClientRow({ c, workerId, t }: { c: AptClient; workerId: number; t: TFn }) {
  const [edit, setEdit] = useState(false);
  const tone = TONE[c.level];
  // дата вже вписана — правимо саме її; інакше — першу фабрику клієнта зі свого доступу
  const withSince = c.factories.find(f => f.since) ?? c.factories.find(f => f.editable) ?? c.factories[0]!;
  return (
    <div className="text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium text-slate-700">{c.clientName}</span>
        <div className="h-1.5 w-28 overflow-hidden rounded-full bg-slate-100"><div className={`h-full ${tone.bar}`} style={{ width: `${Math.min(100, Math.round(100 * c.usedDays / c.limitDays))}%` }} /></div>
        <span className={tone.text}>
          {t("використано {u} з 18", { u: aptSpan(t, c.usedDays) })}
          {c.level === "over" ? <b> · {t("ліміт вичерпано — у графік не ставимо")}</b>
            : c.blockedFrom && <> · {t("працювати можна до {d}", { d: dmy(dayBefore(c.blockedFrom)) })}</>}
        </span>
      </div>
      {c.contractExceeds && c.contractTo && c.blockedFrom && (
        <div className="mt-1 font-medium text-rose-700">⚠ {t("Умова діє до {to} — довше, ніж дозволяє ліміт ({d})", { to: dmy(c.contractTo), d: dmy(dayBefore(c.blockedFrom)) })}</div>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-slate-400">
        {edit ? <SinceEdit workerId={workerId} factoryId={withSince.id} value={withSince.since} t={t} onClose={() => setEdit(false)} /> : <>
          <span>{t("працює в цього клієнта з")}: {withSince.since ? <b className="font-medium text-slate-600">{dmy(withSince.since)}</b> : t("з першої умови в системі")}</span>
          {withSince.editable && <button type="button" onClick={() => setEdit(true)} className="rounded p-0.5 hover:text-red-600" title={t("Вписати, з якого дня людина працює в цього клієнта (стаж до системи)")}><Pencil className="h-3 w-3" /></button>}
        </>}
      </div>
    </div>
  );
}

function SinceEdit({ workerId, factoryId, value, t, onClose }: { workerId: number; factoryId: number; value: string | null; t: TFn; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState(value ?? "");
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  const save = useMutation({
    mutationFn: (since: string | null) => put(`/workers/${workerId}/apt-since`, { factoryId, since }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["worker-docs", workerId, "apt-limit"] }); qc.invalidateQueries({ queryKey: ["apt-contract", workerId] }); toast.success(t("Збережено")); onClose(); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className="text-slate-500">{t("працює в цього клієнта з")}</span>
      <Input type="date" value={v} max={today} onChange={e => setV(e.target.value)} className="h-7 w-32 text-xs" autoFocus />
      <Button className="px-2 py-1 text-xs" disabled={!v || v === value || save.isPending} onClick={() => save.mutate(v)}>{t("Зберегти")}</Button>
      {value && <Button variant="secondary" className="px-2 py-1 text-xs" disabled={save.isPending} onClick={() => save.mutate(null)}>{t("Прибрати")}</Button>}
      <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600">{t("Скасувати")}</button>
    </span>
  );
}

const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Підказка біля дати кінця: до якого дня умова вкладається в ліміт; червона — якщо вибрана дата пізніша. */
export function AptHint({ workerId, factoryId, companyId, from, to, excludeContractId, onPick }: { workerId: number; factoryId: number | null; companyId: number | null; from: string | null; to: string | null; excludeContractId?: number; onPick?: (d: string) => void }) {
  const t = useT();
  const { data } = useQuery<{ contract: AptContract | null }>({
    queryKey: ["apt-contract", workerId, factoryId, companyId, from, excludeContractId ?? null], enabled: factoryId != null,
    queryFn: () => get(`/workers/${workerId}/apt-limit?factoryId=${factoryId}${companyId ? `&companyId=${companyId}` : ""}${from ? `&from=${from}` : ""}${excludeContractId ? `&excludeContractId=${excludeContractId}` : ""}`),
  });
  const c = data?.contract;
  if (factoryId == null || !c?.applies || !c.blockedFrom) return null;
  const last = dayBefore(c.blockedFrom);
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  const none = last < (from ?? today); // ліміт вичерпано ще до початку
  const bad = none || !to || to > last;
  return (
    <div className={`text-xs ${bad ? "font-medium text-rose-600" : "text-slate-400"}`}>
      {bad && "⚠ "}
      {none ? t("Ліміт агенційної праці в цього клієнта вичерпано (18 місяців з 36).")
        : t("Ліміт агенційної праці: у цього клієнта можна працювати до {d}{u}.", { d: dmy(last), u: c.usedDays > 0 ? ` (${t("використано {u} з 18", { u: aptSpan(t, c.usedDays) })})` : "" })}
      {bad && !none && onPick && <button type="button" onClick={() => onPick(last)} className="ml-1 underline">{t("Поставити {d}", { d: dmy(last) })}</button>}
    </div>
  );
}
