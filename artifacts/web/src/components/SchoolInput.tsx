// Поле «Навчальний заклад» з довідником вузів RAD-on (#86, 21.12.2026; сервер — services/radon.ts).
// Вибір зі списку дає назву з реєстру + uuid; вписаний текст без вибору лишається як є (школа, policealna,
// закордонний вуз — їх у RAD-on нема), лише без привʼязки. Під полем — вердикт: «Działająca» рахується,
// решта статусів — попередження (рішення Антона в зголошенні #86). Пошук — у браузері, довідник ~540 рядків.
// Список — у порталі з position: fixed (поле стоїть у модалках з overflow), як у KzisInput.
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { get } from "../lib/api";
import { cn } from "./ui";

// [uuid, назва, місто, статус, чинний 0/1, попередні назви]
export type SchoolCompact = [string, string, string | null, string | null, 0 | 1, string[]];
export type SchoolsRef = { refreshedAt: string | null; schools: SchoolCompact[] };

export function useSchools(enabled = true) {
  return useQuery<SchoolsRef>({ queryKey: ["ref-schools"], queryFn: () => get("/reference/schools"), staleTime: 3_600_000, enabled });
}

export interface SchoolInputText {
  placeholder: string;
  ok: string;            // «RAD-on: Działająca»
  bad: string;           // «RAD-on: {status} — заклад не рахується»; {status} підставляється
  free: string;          // текст без вибору зі списку
  formerly: string;      // «раніше: {name}»
}

const norm = (s: string) => s.toLocaleLowerCase("pl-PL").replace(/ł/g, "l").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const MAX = 30;
const LIST_MAX_H = 288;

export function SchoolInput({ name, uuid, onChange, schools, text, className, disabled, invalid }: {
  name: string; uuid: string | null;
  onChange: (name: string, uuid: string | null) => void;
  schools: SchoolCompact[] | undefined;
  text: SchoolInputText;
  className?: string; disabled?: boolean; invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [rect, setRect] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number } | null>(null);
  const ref = useRef<HTMLInputElement>(null);

  const index = useMemo(() => (schools ?? []).map(s => ({ s, n: norm(s[1]), f: s[5].map(x => ({ name: x, n: norm(x) })) })), [schools]);
  const byUuid = useMemo(() => new Map((schools ?? []).map(s => [s[0], s])), [schools]);
  const matches = useMemo(() => {
    const words = norm(name).split(" ").filter(w => w.length >= 2);
    if (!words.length) return [];
    const out: { s: SchoolCompact; former: string | null }[] = [];
    for (const x of index) {
      if (words.every(w => x.n.includes(w))) out.push({ s: x.s, former: null });
      else { const f = x.f.find(ff => words.every(w => ff.n.includes(w))); if (f) out.push({ s: x.s, former: f.name }); }
    }
    return out.sort((a, b) => b.s[4] - a.s[4]).slice(0, MAX);
  }, [name, index]);
  useEffect(() => { setHi(0); }, [name]);

  const place = () => {
    const r = ref.current?.getBoundingClientRect(); if (!r) return;
    const width = Math.min(Math.max(r.width, 320), window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const below = window.innerHeight - r.bottom - 10, above = r.top - 10;
    if (below < LIST_MAX_H && above > below) setRect({ left, bottom: window.innerHeight - r.top + 2, width, maxHeight: Math.min(LIST_MAX_H, above) });
    else setRect({ left, top: r.bottom + 2, width, maxHeight: Math.min(LIST_MAX_H, Math.max(below, 120)) });
  };
  useEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("scroll", place, true); window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [open]);

  const pick = (s: SchoolCompact) => { setOpen(false); onChange(s[1], s[0]); };
  const cur = uuid ? byUuid.get(uuid) : undefined;
  return (
    <span className="flex min-w-0 flex-col">
      <input ref={ref} value={name} disabled={disabled} placeholder={text.placeholder}
        onChange={e => { onChange(e.target.value, null); setOpen(true); }}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={e => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setHi(h => Math.min(h + 1, matches.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi(h => Math.max(h - 1, 0)); }
          else if (e.key === "Enter" && open && matches[hi]) { e.preventDefault(); pick(matches[hi]!.s); }
          else if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); }
        }}
        className={cn(className ?? "w-full rounded-md border bg-white px-3 py-2 text-sm outline-none focus:border-red-400", invalid ? "border-red-400" : "border-slate-200")} />
      {uuid && cur && (cur[4]
        ? <span className="mt-0.5 text-[11px] font-medium text-emerald-700">✓ {text.ok}{cur[2] ? ` · ${cur[2]}` : ""}</span>
        : <span className="mt-0.5 text-[11px] font-medium text-amber-700">⚠ {text.bad.replace("{status}", cur[3] ?? "?")}</span>)}
      {!uuid && name.trim() && schools && <span className="mt-0.5 text-[11px] text-slate-400">{text.free}</span>}
      {open && rect && matches.length > 0 && createPortal(
        <ul className="fixed z-[90] overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-xl" style={{ left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width, maxHeight: rect.maxHeight }}>
          {matches.map((m, i) => (
            <li key={m.s[0]}>
              {/* onMouseDown — раніше за blur поля, інакше вибір губиться */}
              <button type="button" onMouseDown={e => { e.preventDefault(); pick(m.s); }} onMouseEnter={() => setHi(i)}
                className={cn("flex w-full flex-col px-2.5 py-1 text-left", i === hi ? "bg-red-50" : "hover:bg-slate-50")}>
                <span className={cn(m.s[4] ? "text-slate-800" : "text-slate-400 line-through")}>{m.s[1]}</span>
                <span className="text-[11px] text-slate-500">
                  {[m.s[2], m.s[4] ? null : m.s[3], m.former ? text.formerly.replace("{name}", m.former) : null].filter(Boolean).join(" · ")}
                </span>
              </button>
            </li>
          ))}
        </ul>, document.body)}
    </span>
  );
}
