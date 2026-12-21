import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Mail } from "lucide-react";
import { get, post } from "../lib/api";
import { useT } from "../lib/i18n";
import { Button, Spinner, Modal, Input, Select, Label, Textarea } from "./ui";

const fmtDocDate = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

// Лист роботодавцю про виповідзення: чернетка з сервера (шаблон + плейсхолдери),
// фабрика — з тих, де людина працює; адреси — отримувачі фабрики (галочки) + довільні.
type TermMailDraft = { date: string; factoryId: number | null; subject: string; body: string; factories: { id: number; name: string; company: string; recipients: { email: string; name: string | null }[] }[] };
export function TerminationEmailModal({ workerId, date, factoryId, onClose }: { workerId: number; date: string; factoryId: number | null; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [fac, setFac] = useState<number | null>(factoryId);
  const q = new URLSearchParams({ date });
  if (fac != null) q.set("factoryId", String(fac));
  const { data, isLoading, error } = useQuery<TermMailDraft>({ queryKey: ["termination-email", workerId, date, fac], queryFn: () => get(`/workers/${workerId}/termination-email?${q}`) });
  const [subject, setSubject] = useState<string | null>(null);
  const [body, setBody] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string> | null>(null);
  const [extra, setExtra] = useState("");
  // зміна фабрики → нова чернетка й адреси
  useEffect(() => { setSubject(null); setBody(null); setChecked(null); }, [fac]);
  const cur = data?.factories.find(f => f.id === (fac ?? data.factoryId));
  const recipients = cur?.recipients ?? [];
  const sel = checked ?? new Set(recipients.map(r => r.email));
  const extraList = extra.split(/[,;]/).map(s => s.trim()).filter(Boolean);
  const to = [...new Set([...recipients.filter(r => sel.has(r.email)).map(r => r.email), ...extraList])];
  const subj = subject ?? data?.subject ?? "";
  const txt = body ?? data?.body ?? "";
  const send = useMutation({
    mutationFn: () => post<{ sent: boolean; to: string }>(`/workers/${workerId}/termination-email`, { factoryId: cur?.id ?? null, to, subject: subj, body: txt }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["worker-changes"] }); toast.success(t("Лист надіслано: {to}", { to: r.to })); onClose(); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <Modal open onClose={onClose} title={t("Лист роботодавцю про виповідзення")} size="lg">
      {isLoading ? <Spinner /> : error ? <p className="text-sm text-rose-600">{(error as Error).message}</p> : data && (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">{t("Працівник повідомив, що закінчує роботу з {date}. Текст із шаблону (Налаштування → Email-шаблони), можна відредагувати перед надсиланням.", { date: fmtDocDate(date) })}</p>
          {data.factories.length > 1 && (
            <div>
              <Label>{t("Фабрика")}</Label>
              <Select value={String(cur?.id ?? "")} onChange={e => setFac(Number(e.target.value))}>
                {data.factories.map(f => <option key={f.id} value={String(f.id)}>{f.name}{f.company ? ` · ${f.company}` : ""}</option>)}
              </Select>
            </div>
          )}
          <div>
            <Label>{t("Кому (адреси фабрики)")}</Label>
            {recipients.length === 0 && <p className="text-xs text-amber-600">{t("У фабрики немає адрес — впишіть адресу нижче або додайте отримувачів у налаштуваннях фабрики.")}</p>}
            <div className="flex flex-wrap gap-2">
              {recipients.map(r => (
                <label key={r.email} className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-xs ${sel.has(r.email) ? "border-red-300 bg-red-50 text-red-700" : "border-slate-200 text-slate-600"}`}>
                  <input type="checkbox" className="accent-red-600" checked={sel.has(r.email)} onChange={() => setChecked(prev => { const n = new Set(prev ?? recipients.map(x => x.email)); n.has(r.email) ? n.delete(r.email) : n.add(r.email); return n; })} />
                  <span>{r.email}{r.name ? <span className="text-slate-400"> · {r.name}</span> : null}</span>
                </label>
              ))}
            </div>
            <Input className="mt-2" value={extra} onChange={e => setExtra(e.target.value)} placeholder={t("інші адреси через кому")} />
          </div>
          <div>
            <Label>{t("Тема листа")}</Label>
            <Input value={subj} onChange={e => setSubject(e.target.value)} />
          </div>
          <div>
            <Label>{t("Текст листа")}</Label>
            <Textarea value={txt} onChange={e => setBody(e.target.value)} rows={10} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{t("Пізніше")}</Button>
            <Button loading={send.isPending} disabled={!to.length || !subj.trim() || !txt.trim()} onClick={() => send.mutate()}><Mail className="h-4 w-4" /> {t("Надіслати")}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
