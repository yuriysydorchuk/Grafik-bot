// «Видачі готівки» у профілі (#87, рішення власника 15.12.2026): кожна видача з документом Dowód wypłaty —
// номер, за що, сума, хто видав, скан підписаного. Видно «високим посадам і тим, хто бачить готівку»
// (viewFinance | svodniSensitive, GET /workers/:id/cash-payouts); без видач картка не показується.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Banknote, FileText, Upload, Ban } from "lucide-react";
import { toast } from "sonner";
import { get, post, upload, type CashPayoutRow } from "../lib/api";
import { useT } from "../lib/i18n";
import { Card } from "./ui";

const zl = (v: number) => `${v.toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

export function CashPayoutsCard({ workerId, canEdit }: { workerId: number; canEdit: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { data = [] } = useQuery<CashPayoutRow[]>({ queryKey: ["cash-payouts", workerId], queryFn: () => get(`/workers/${workerId}/cash-payouts`) });
  if (!data.length) return null;
  const inv = () => { qc.invalidateQueries({ queryKey: ["cash-payouts", workerId] }); qc.invalidateQueries({ queryKey: ["advances"] }); };
  const uploadScan = async (id: number, files: FileList | null) => {
    if (!files?.length) return;
    const fd = new FormData();
    for (const f of Array.from(files)) fd.append("files", f);
    try { await upload(`/cash-payouts/${id}/signed`, fd); inv(); toast.success(t("Скан додано")); }
    catch (e: any) { toast.error(e.message); }
  };
  const cancel = async (p: CashPayoutRow) => {
    const reason = window.prompt(t("Причина скасування {number} (номер лишиться зайнятим):", { number: p.number }));
    if (!reason?.trim()) return;
    try { await post(`/cash-payouts/${p.id}/cancel`, { reason }); inv(); toast.success(t("Видачу скасовано")); }
    catch (e: any) { toast.error(e.message); }
  };
  const live = data.filter(p => !p.cancelledAt);
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-2 border-b border-slate-100 px-5 py-2.5">
        <Banknote className="h-4 w-4 text-slate-400" />
        <h3 className="text-sm font-semibold text-slate-700">{t("Видачі готівки")}</h3>
        <span className="ml-auto text-xs text-slate-400">{live.length} · {zl(live.reduce((a, p) => a + p.amount, 0))}</span>
      </div>
      <div className="divide-y divide-slate-100">
        {data.map(p => (
          <div key={p.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 text-sm ${p.cancelledAt ? "opacity-60" : ""}`}>
            <a href={`/api/cash-payouts/${p.id}/file`} target="_blank" rel="noreferrer"
              className={`inline-flex items-center gap-1 font-medium text-slate-700 hover:underline ${p.cancelledAt ? "line-through" : ""}`}>
              <FileText className="h-3.5 w-3.5 text-slate-400" /> {p.number}
            </a>
            <span className="text-slate-500">{dmy(p.payoutDate)}</span>
            <span className="min-w-0 flex-1 truncate text-slate-500" title={p.title}>{p.title}</span>
            <span className="font-semibold tabular-nums text-slate-700">{zl(p.amount)}</span>
            <div className="flex w-full items-center gap-2 text-xs text-slate-400">
              {p.issuedByName && <span>{t("видав")}: {p.issuedByName}</span>}
              {p.cancelledAt ? <span className="text-rose-600">⛔ {t("скасовано")}{p.cancelReason ? `: ${p.cancelReason}` : ""}</span>
                : p.signedAt ? <a href={`/api/cash-payouts/${p.id}/signed`} target="_blank" rel="noreferrer" className="text-emerald-600 hover:underline">✓ {t("скан підписаного")}</a>
                : !canEdit ? <span className="text-amber-600">{t("скану ще немає")}</span>
                : <label className="inline-flex cursor-pointer items-center gap-1 text-amber-600 hover:underline">
                    <Upload className="h-3 w-3" /> {t("Завантажити скан підписаного")}
                    <input type="file" multiple accept="image/*,application/pdf" className="hidden" onChange={e => { void uploadScan(p.id, e.target.files); e.target.value = ""; }} />
                  </label>}
              {canEdit && !p.cancelledAt && (
                <button onClick={() => void cancel(p)} className="ml-auto inline-flex items-center gap-1 hover:text-rose-600"><Ban className="h-3 w-3" /> {t("Скасувати")}</button>
              )}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
