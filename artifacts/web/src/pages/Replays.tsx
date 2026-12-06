// «Записи екрана» (06.12.2026) — лише головний адмін. Список записів вкладок по днях і людях
// (GET /activity/replays) і відтворення (rrweb-player): запис — це зміни сторінки, а не відео, тож
// гортається й прискорюється миттєво, а «паузи без дій» можна пропускати. Файл з архіву на Drive
// (старший за строк зберігання на сервері) відкривається кнопкою «Відкрити файл з диска».
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { FolderOpen, MonitorPlay } from "lucide-react";
import Player from "rrweb-player";
import "rrweb-player/dist/style.css";
import { get } from "../lib/api";
import { Card, Spinner, Select, Empty, cn } from "../components/ui";
import { PageHeader } from "../components/Layout";
import { useT } from "../lib/i18n";

interface Item { day: string; adminId: number; adminName: string | null; file: string; startedAt: string; endedAt: string; bytes: number }
interface Resp { enabled: boolean; keepDays: number; days: string[]; day: string; items: Item[] }
type Ev = { type: number; timestamp: number; data: unknown };

const hm = (iso: string) => new Date(iso).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
const mb = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`;
const durMin = (a: string, b: string) => Math.max(1, Math.round((Date.parse(b) - Date.parse(a)) / 60000));

function parseEvents(text: string): Ev[] {
  const rows: { e: Ev; raw: string }[] = [];
  for (const raw of text.split("\n")) {
    if (!raw) continue;
    try { const e = JSON.parse(raw) as Ev; if (e && typeof e.timestamp === "number") rows.push({ e, raw }); } catch { /* обірваний рядок наприкінці шматка */ }
  }
  rows.sort((a, b) => a.e.timestamp - b.e.timestamp);
  // шматок, повторно надісланий після обриву мережі, лежить у файлі двічі — однакові рядки з тим самим часом лишаємо раз
  const out: Ev[] = [];
  let ts = NaN, seen = new Set<string>();
  for (const r of rows) {
    if (r.e.timestamp !== ts) { ts = r.e.timestamp; seen = new Set(); }
    if (seen.has(r.raw)) continue;
    seen.add(r.raw); out.push(r.e);
  }
  return out;
}

export default function Replays() {
  const t = useT();
  const [day, setDay] = useState("");
  const { data, isLoading } = useQuery<Resp>({ queryKey: ["replays", day], queryFn: () => get(`/activity/replays${day ? `?day=${day}` : ""}`) });
  const [current, setCurrent] = useState<{ key: string; label: string } | null>(null);
  const [events, setEvents] = useState<Ev[] | null>(null);
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const byAdmin = useMemo(() => {
    const m = new Map<number, { name: string; items: Item[] }>();
    for (const it of data?.items ?? []) {
      const g = m.get(it.adminId) ?? { name: it.adminName ?? `#${it.adminId}`, items: [] };
      g.items.push(it); m.set(it.adminId, g);
    }
    return [...m.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, "uk"));
  }, [data]);

  const show = (label: string, key: string, evs: Ev[]) => {
    // для відтворення потрібен повний знімок сторінки (type 2) і хоч одна подія після нього
    // Файл може початися посеред потоку (вкладка, відкрита кілька днів) — зміни до першого знімка нема на що накласти.
    const snap = evs.findIndex(e => e.type === 2);
    const from = snap > 0 && evs[snap - 1].type === 4 ? snap - 1 : snap; // Meta (розмір вікна) іде прямо перед знімком
    if (snap < 0 || evs.length - from < 2) { toast.error(t("У записі немає що відтворити (вкладку закрили одразу)")); return; }
    setCurrent({ key, label }); setEvents(from > 0 ? evs.slice(from) : evs);
  };
  const open = async (it: Item) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/activity/replays/${it.day}/${it.adminId}/${it.file}`, { credentials: "include" });
      if (!r.ok) throw new Error(String(r.status));
      show(`${it.adminName ?? `#${it.adminId}`} · ${it.day} ${hm(it.startedAt)}–${hm(it.endedAt)}`, `${it.day}/${it.adminId}/${it.file}`, parseEvents(await r.text()));
    } catch (e: any) { toast.error(`${t("Не вдалося завантажити запис")}: ${e?.message ?? e}`); }
    finally { setLoading(false); }
  };
  // файл з архіву на Drive: один gzip — розпаковує браузер
  const openFile = async (f: File) => {
    setLoading(true);
    try {
      const text = f.name.endsWith(".gz") ? await new Response(f.stream().pipeThrough(new DecompressionStream("gzip"))).text() : await f.text();
      show(f.name, `file:${f.name}:${f.size}`, parseEvents(text));
    } catch (e: any) { toast.error(`${t("Не вдалося прочитати файл")}: ${e?.message ?? e}`); }
    finally { setLoading(false); if (fileInput.current) fileInput.current.value = ""; }
  };

  // плеєр — Svelte-компонент: монтуємо в div і знімаємо при зміні запису
  useEffect(() => {
    const el = box.current;
    if (!el || !events) return;
    const width = Math.max(480, el.clientWidth);
    const player = new Player({ target: el, props: { events: events as never, width, height: Math.round(width * 0.56), autoPlay: true, skipInactive: true, speedOption: [1, 2, 4, 8] } });
    return () => { try { (player as unknown as { $destroy: () => void }).$destroy(); } catch { /* ignore */ } el.innerHTML = ""; };
  }, [events]);

  return (
    <>
      <PageHeader title={t("Записи екрана")}
        subtitle={data ? (data.enabled ? t("Запис роботи в панелі: усі, крім тебе. На сервері зберігається {n} дн., далі — в архіві на Google Drive.", { n: data.keepDays }) : t("Запис вимкнено (REPLAY_ENABLED=0).")) : undefined} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[20rem_1fr]">
        <Card className="p-3">
          <div className="mb-2 flex items-center gap-2">
            <Select value={data?.day ?? ""} onChange={e => setDay(e.target.value)} className="flex-1">
              {(data?.days ?? []).map(d => <option key={d} value={d}>{d}</option>)}
              {data && !data.days.includes(data.day) && <option value={data.day}>{data.day}</option>}
            </Select>
            <input ref={fileInput} type="file" accept=".gz,.ndjson" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) void openFile(f); }} />
            <button type="button" disabled={loading} onClick={() => fileInput.current?.click()} title={t("Відкрити файл з диска (архів з Google Drive)")}
              className="rounded-lg border border-slate-200 bg-white p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-700 disabled:opacity-60"><FolderOpen className="h-4 w-4" /></button>
          </div>
          {isLoading ? <Spinner /> : !byAdmin.length ? <Empty>{t("За цей день записів немає")}</Empty> : (
            <div className="max-h-[70vh] space-y-3 overflow-y-auto">
              {byAdmin.map(([id, g]) => (
                <div key={id}>
                  <div className="mb-1 text-xs font-semibold text-slate-700">{g.name} <span className="font-normal text-slate-400">· {g.items.length}</span></div>
                  <div className="space-y-1">
                    {g.items.map(it => {
                      const key = `${it.day}/${it.adminId}/${it.file}`;
                      return (
                        <button key={key} type="button" disabled={loading} onClick={() => void open(it)}
                          className={cn("flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition disabled:opacity-60",
                            current?.key === key ? "border-red-300 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50")}>
                          <span className="tabular-nums">{hm(it.startedAt)}–{hm(it.endedAt)} <span className="text-slate-400">· {durMin(it.startedAt, it.endedAt)} {t("хв")}</span></span>
                          <span className="text-slate-400">{mb(it.bytes)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card className="min-w-0 p-3">
          {loading ? <Spinner /> : !events ? (
            <div className="flex min-h-[20rem] flex-col items-center justify-center gap-2 text-sm text-slate-400">
              <MonitorPlay className="h-8 w-8" />
              {t("Вибери запис зліва")}
            </div>
          ) : <div className="mb-2 text-xs font-semibold text-slate-600">{current?.label}</div>}
          {/* тека плеєра існує завжди — щоб розмір брався з реальної ширини картки */}
          <div ref={box} className={cn("replay-player overflow-hidden rounded-lg", (!events || loading) && "hidden")} />
        </Card>
      </div>
    </>
  );
}
