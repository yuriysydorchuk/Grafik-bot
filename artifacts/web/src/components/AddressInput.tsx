// Поле адреси з реєстру адрес PRG (#86, 21.12.2026; сервер — services/addressRegistry.ts).
// Порядок: місцевість або поштовий індекс → вулиця → номер будинку + квартира → індекс підставляється сам
// (один на вулиці — одразу; кілька — за номером будинку, інакше вибір зі списку індексів вулиці).
// Воєводство/повіт/гміна беруться з довідника — людина їх не вписує. «Немає в списку / закордонна адреса»
// → 7 полів вручну (`manual`). Стара адреса без привʼязки показується полями з закликом вибрати з довідника.
// Пошук іде запитами (довідник — сотні тисяч вулиць), список — у порталі з position: fixed, як у SchoolInput.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "./ui";
import { get } from "../lib/api";
import type { TFn } from "../lib/i18n";

export type AddrParts = { wojewodztwo: string; powiat: string; gmina: string; miejscowosc: string; ulica: string; numerDomu: string; kodPocztowy: string };
export type AddrValue = AddrParts & { lokal: string; simc: string | null; ulic: string | null; manual: boolean };
export type AddrKind = "places" | "streets" | "code" | "tax-offices";
export type AddrLookup = (kind: AddrKind, params: Record<string, string>) => Promise<any>;

export interface PlaceHit { simc: string; name: string; gmina: string; powiat: string; voivodeship: string; codes?: string[] }
interface StreetHit { ulic: string; name: string; codes: string[] }

export interface AddressInputText {
  place: string; placePh: string; street: string; streetPh: string; noStreetName: string;
  house: string; flat: string; code: string; codePick: string;
  manual: string; backToList: string; notFound: string; unlinked: string;
  fields: Record<keyof AddrParts, string>;
}
export type AddrWrap = (p: { label: string; field: string; hint?: string; required?: boolean; children: ReactNode }) => ReactNode;

const ADDR_KEYS: (keyof AddrParts)[] = ["wojewodztwo", "powiat", "gmina", "miejscowosc", "ulica", "numerDomu", "kodPocztowy"];

/** Значення з рядка анкети (camelCase-колонки з префіксом reg/zam) */
export function addrFromRow(row: Record<string, unknown> | null | undefined, prefix: "reg" | "zam"): AddrValue {
  const s = (k: string) => { const v = row?.[`${prefix}${k}`]; return typeof v === "string" ? v : ""; };
  return {
    wojewodztwo: s("Wojewodztwo"), powiat: s("Powiat"), gmina: s("Gmina"), miejscowosc: s("Miejscowosc"),
    ulica: s("Ulica"), numerDomu: s("NumerDomu"), kodPocztowy: s("KodPocztowy"), lokal: s("Lokal"),
    simc: s("Simc") || null, ulic: typeof row?.[`${prefix}Ulic`] === "string" ? String(row[`${prefix}Ulic`]) : null, manual: !!row?.[`${prefix}Manual`],
  };
}
/** Тіло запиту для сервера (ті самі ключі, що й колонки анкети) */
export function addrBody(prefix: "reg" | "zam", a: AddrValue): Record<string, unknown> {
  return {
    [`${prefix}Wojewodztwo`]: a.wojewodztwo, [`${prefix}Powiat`]: a.powiat, [`${prefix}Gmina`]: a.gmina, [`${prefix}Miejscowosc`]: a.miejscowosc,
    [`${prefix}Ulica`]: a.ulica, [`${prefix}NumerDomu`]: a.numerDomu, [`${prefix}KodPocztowy`]: a.kodPocztowy, [`${prefix}Lokal`]: a.lokal,
    [`${prefix}Simc`]: a.manual ? null : a.simc, [`${prefix}Ulic`]: a.manual ? null : a.ulic, [`${prefix}Manual`]: a.manual,
  };
}

const inputBase = "w-full rounded-md border bg-white px-3 py-2 text-sm outline-none focus:border-red-400";

function useDebounced<T>(v: T, ms = 250): T {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

// Текстове поле зі списком підказок у порталі
function Suggest<T>({ value, onText, options, render, keyOf, onPick, placeholder, className, invalid, inputMode }: {
  value: string; onText: (s: string) => void; options: T[]; render: (o: T) => ReactNode; keyOf: (o: T) => string;
  onPick: (o: T) => void; placeholder?: string; className?: string; invalid?: boolean; inputMode?: "numeric" | "text";
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [rect, setRect] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number } | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { setHi(0); }, [options]);
  const place = () => {
    const r = ref.current?.getBoundingClientRect(); if (!r) return;
    const width = Math.min(Math.max(r.width, 280), window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const below = window.innerHeight - r.bottom - 10, above = r.top - 10;
    if (below < 260 && above > below) setRect({ left, bottom: window.innerHeight - r.top + 2, width, maxHeight: Math.min(260, above) });
    else setRect({ left, top: r.bottom + 2, width, maxHeight: Math.min(260, Math.max(below, 120)) });
  };
  useEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("scroll", place, true); window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [open]);
  const pick = (o: T) => { setOpen(false); onPick(o); };
  return (
    <>
      <input ref={ref} value={value} placeholder={placeholder} inputMode={inputMode} autoComplete="off" spellCheck={false}
        onChange={e => { onText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={e => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setHi(h => Math.min(h + 1, options.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi(h => Math.max(h - 1, 0)); }
          else if (e.key === "Enter" && open && options[hi]) { e.preventDefault(); pick(options[hi]!); }
          else if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); }
        }}
        className={cn(className ?? inputBase, invalid ? "border-red-400" : "border-slate-200")} />
      {open && rect && options.length > 0 && createPortal(
        <ul className="fixed z-[90] overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-xl" style={{ left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width, maxHeight: rect.maxHeight }}>
          {options.map((o, i) => (
            <li key={keyOf(o)}>
              <button type="button" onMouseDown={e => { e.preventDefault(); pick(o); }} onMouseEnter={() => setHi(i)}
                className={cn("flex w-full flex-col px-2.5 py-1 text-left", i === hi ? "bg-red-50" : "hover:bg-slate-50")}>{render(o)}</button>
            </li>
          ))}
        </ul>, document.body)}
    </>
  );
}

const placeLine = (p: { gmina: string; powiat: string; voivodeship?: string; wojewodztwo?: string }) =>
  [p.gmina && `gm. ${p.gmina}`, p.powiat && `pow. ${p.powiat}`, (p.voivodeship ?? p.wojewodztwo) && `woj. ${p.voivodeship ?? p.wojewodztwo}`].filter(Boolean).join(", ");

export function AddressInput({ value, onChange, lookup, text, wrap, errors = {}, onTouch, inputClass, invalidClass }: {
  value: AddrValue; onChange: (v: AddrValue) => void; lookup: AddrLookup; text: AddressInputText; wrap: AddrWrap;
  errors?: Partial<Record<keyof AddrValue, string>>; onTouch?: (field: keyof AddrValue) => void;
  /** класи поля (анкета має свої) */ inputClass?: string; invalidClass?: string;
}) {
  const [listMode, setListMode] = useState(!value.manual && (!!value.simc || !ADDR_KEYS.some(k => value[k].trim())));
  const [placeQ, setPlaceQ] = useState(value.simc ? value.miejscowosc : "");
  const [places, setPlaces] = useState<PlaceHit[]>([]);
  const [streetQ, setStreetQ] = useState(value.ulic ? value.ulica : "");
  const [streets, setStreets] = useState<StreetHit[]>([]);
  const [noStreets, setNoStreets] = useState(value.simc != null && value.ulic === "");
  const [codes, setCodes] = useState<string[]>([]);
  const [notFound, setNotFound] = useState(false);
  const cur = useRef(value); cur.current = value;
  const set = (patch: Partial<AddrValue>, touched?: keyof AddrValue) => { cur.current = { ...cur.current, ...patch }; onChange(cur.current); if (touched) onTouch?.(touched); };
  const cls = (bad?: string) => cn(inputClass ?? inputBase, bad ? (invalidClass ?? "border-red-400") : inputClass ? "" : "border-slate-200");

  // місцевість / індекс
  const dq = useDebounced(placeQ);
  useEffect(() => {
    if (!listMode || value.simc || dq.trim().length < 2) { setPlaces([]); setNotFound(false); return; }
    let live = true;
    lookup("places", { q: dq }).then((r: { places: PlaceHit[] }) => { if (live) { setPlaces(r.places); setNotFound(!r.places.length); } }).catch(() => {});
    return () => { live = false; };
  }, [dq, listMode, value.simc]);
  // вулиці вибраної місцевості
  const dsq = useDebounced(streetQ);
  useEffect(() => {
    if (!listMode || !value.simc || noStreets) { setStreets([]); return; }
    let live = true;
    lookup("streets", { simc: value.simc, q: value.ulic != null ? "" : dsq }).then((r: { streets: StreetHit[] }) => {
      if (!live) return;
      if (value.ulic != null) return;
      setStreets(r.streets);
    }).catch(() => {});
    return () => { live = false; };
  }, [dsq, listMode, value.simc, value.ulic, noStreets]);
  // індекси вибраної вулиці та індекс за номером будинку
  const dnr = useDebounced(value.numerDomu, 400);
  useEffect(() => {
    if (!listMode || !value.simc || value.ulic == null) { setCodes([]); return; }
    let live = true;
    lookup("code", { simc: value.simc, ulic: value.ulic, nr: dnr }).then((r: { codes: string[]; code: string | null }) => {
      if (!live) return;
      setCodes(r.codes);
      const c = r.code ?? (r.codes.length === 1 ? r.codes[0]! : null);
      if (c && c !== cur.current.kodPocztowy) set({ kodPocztowy: c });
    }).catch(() => {});
    return () => { live = false; };
  }, [listMode, value.simc, value.ulic, dnr]);

  const pickPlace = async (p: PlaceHit) => {
    setPlaceQ(p.name); setPlaces([]); setStreetQ("");
    const pc = p.codes?.length === 1 ? p.codes[0]! : "";
    set({ simc: p.simc, miejscowosc: p.name, gmina: p.gmina, powiat: p.powiat, wojewodztwo: p.voivodeship, ulic: null, ulica: "", kodPocztowy: pc, manual: false }, "miejscowosc");
    // місцевість без вулиць: адреса «Kolonia 12» — вулиця = назва місцевості
    const r: { streets: StreetHit[] } = await lookup("streets", { simc: p.simc, q: "" }).catch(() => ({ streets: [] }));
    if (cur.current.simc !== p.simc) return; // за час запиту вибрали іншу місцевість — відповідь застаріла
    const only = r.streets.length === 1 && r.streets[0]!.ulic === "";
    setNoStreets(only);
    if (only) set({ ulic: "", ulica: p.name });
  };
  const pickStreet = (s: StreetHit) => {
    setStreetQ(s.ulic ? s.name : text.noStreetName); setStreets([]);
    // кілька індексів на вулиці — індекс попередньої вулиці не лишається невидимо (його обирають зі списку)
    const kod = s.codes.length === 1 ? s.codes[0]! : s.codes.includes(cur.current.kodPocztowy) ? cur.current.kodPocztowy : "";
    set({ ulic: s.ulic, ulica: s.ulic ? s.name : cur.current.miejscowosc, kodPocztowy: kod }, "ulica");
  };

  // до довідника: назви, набрані вручну, не лишаються невидимо в тілі — місцевість іде в пошук, номер будинку й квартира лишаються
  const toList = () => {
    setListMode(true); setPlaceQ(cur.current.miejscowosc.trim()); setStreetQ("");
    set({ manual: false, simc: null, ulic: null, wojewodztwo: "", powiat: "", gmina: "", miejscowosc: "", ulica: "", kodPocztowy: "" });
  };

  if (!listMode) {
    return (
      <>
        {!value.manual && (
          <p className="rounded-md bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
            {text.unlinked} <button type="button" className="font-medium underline" onClick={toList}>{text.backToList}</button>
          </p>
        )}
        {ADDR_KEYS.map(k => (
          <div key={k}>{wrap({
            label: text.fields[k], field: k, required: true,
            children: <input value={value[k]} onChange={e => set({ [k]: e.target.value } as Partial<AddrValue>, k)} className={cls(errors[k])}
              {...(k === "kodPocztowy" ? { autoCapitalize: "characters", autoComplete: "postal-code" } : {})} />,
          })}</div>
        ))}
        {wrap({ label: text.flat, field: "lokal", children: <input value={value.lokal} onChange={e => set({ lokal: e.target.value }, "lokal")} className={cls(errors.lokal)} /> })}
        {value.manual && <button type="button" className="text-xs font-medium text-red-600 underline" onClick={toList}>{text.backToList}</button>}
      </>
    );
  }

  const placeErr = errors.miejscowosc ?? errors.wojewodztwo ?? errors.powiat ?? errors.gmina;
  return (
    <>
      {wrap({
        label: text.place, field: "miejscowosc", required: true,
        children: (
          <span className="flex min-w-0 flex-col">
            <Suggest value={placeQ} options={places} keyOf={p => p.simc} invalid={!!placeErr} className={inputClass} placeholder={text.placePh}
              onText={q => { setPlaceQ(q); if (cur.current.simc) { setNoStreets(false); setStreetQ(""); set({ simc: null, ulic: null, miejscowosc: "", gmina: "", powiat: "", wojewodztwo: "", ulica: "" }); } }}
              onPick={pickPlace}
              render={p => <><span className="text-slate-800">{p.name}{p.codes?.length ? <span className="ml-1.5 text-xs text-slate-400">{p.codes.slice(0, 3).join(", ")}{p.codes.length > 3 ? "…" : ""}</span> : null}</span><span className="text-[11px] text-slate-500">{placeLine(p)}</span></>} />
            {value.simc && <span className="mt-0.5 text-[11px] text-emerald-700">✓ {placeLine(value)}</span>}
            {notFound && !value.simc && <span className="mt-0.5 text-[11px] text-slate-500">{text.notFound}</span>}
          </span>
        ),
      })}
      {value.simc && !noStreets && wrap({
        label: text.street, field: "ulica", required: true,
        children: <Suggest value={streetQ} options={streets} keyOf={s => s.ulic || "-"} invalid={!!errors.ulica} className={inputClass} placeholder={text.streetPh}
          onText={q => { setStreetQ(q); if (cur.current.ulic != null) set({ ulic: null, ulica: "" }); }}
          onPick={pickStreet} render={s => <span className="text-slate-800">{s.ulic ? s.name : text.noStreetName}{s.codes.length ? <span className="ml-1.5 text-xs text-slate-400">{s.codes.slice(0, 3).join(", ")}{s.codes.length > 3 ? "…" : ""}</span> : null}</span>} />,
      })}
      {value.simc && value.ulic != null && (
        <div className="grid grid-cols-2 gap-2">
          {wrap({ label: text.house, field: "numerDomu", required: true, children: <input value={value.numerDomu} onChange={e => set({ numerDomu: e.target.value.toUpperCase() }, "numerDomu")} className={cls(errors.numerDomu)} autoCapitalize="characters" /> })}
          {wrap({ label: text.flat, field: "lokal", children: <input value={value.lokal} onChange={e => set({ lokal: e.target.value }, "lokal")} className={cls(errors.lokal)} /> })}
        </div>
      )}
      {value.simc && value.ulic != null && wrap({
        label: text.code, field: "kodPocztowy", required: true, hint: codes.length > 1 && !codes.includes(value.kodPocztowy) ? text.codePick : undefined,
        children: codes.length > 1
          ? <select value={codes.includes(value.kodPocztowy) ? value.kodPocztowy : ""} onChange={e => set({ kodPocztowy: e.target.value }, "kodPocztowy")} className={cls(errors.kodPocztowy)}>
              <option value="">—</option>{codes.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          : <input value={value.kodPocztowy} readOnly={codes.length === 1} onChange={e => set({ kodPocztowy: e.target.value }, "kodPocztowy")} className={cls(errors.kodPocztowy)} />,
      })}
      <button type="button" className="text-left text-xs font-medium text-slate-500 underline" onClick={() => { setListMode(false); set({ manual: true, simc: null, ulic: null, ...(!cur.current.simc && !cur.current.miejscowosc.trim() && placeQ.trim() ? { miejscowosc: placeQ.trim() } : {}) }); }}>{text.manual}</button>
    </>
  );
}

/** Urzędy skarbowe за адресою (лише для вибраної з довідника): exact — рівно один, його можна підставити */
export function useTaxOfficeHint(lookup: AddrLookup, simc: string | null, ulic: string | null): { offices: string[]; exact: boolean } {
  const [r, setR] = useState<{ offices: string[]; exact: boolean }>({ offices: [], exact: false });
  useEffect(() => {
    setR({ offices: [], exact: false }); // підказка попередньої адреси не лишається, поки йде запит (чи якщо він впав)
    if (!simc) return;
    let live = true;
    lookup("tax-offices", { simc, ulic: ulic ?? "" }).then((x: { offices: string[]; exact: boolean }) => { if (live) setR(x); }).catch(() => {});
    return () => { live = false; };
  }, [simc, ulic]);
  return r;
}

/** Пошук для панелі (GET /reference/address/:kind) */
export const panelAddrLookup: AddrLookup = (kind, params) => get(`/reference/address/${kind}?${new URLSearchParams(params)}`);

/** Підписи поля для панелі (uk-ключі словника веб-панелі) */
export function useAddressText(t: TFn): AddressInputText {
  return {
    place: t("Місцевість або поштовий індекс"), placePh: t("почніть вводити, напр. Lublin або 20-0"),
    street: "Ulica", streetPh: t("почніть вводити назву вулиці"), noStreetName: t("(без назви вулиці)"),
    house: "Numer domu", flat: "Numer lokalu", code: "Kod pocztowy", codePick: t("На вулиці кілька індексів — виберіть за номером будинку"),
    manual: t("Немає в довіднику або адреса не в Польщі — ввести вручну"), backToList: t("вибрати з довідника адрес"),
    notFound: t("Нічого не знайдено — перевірте написання або введіть вручну"), unlinked: t("Адресу не привʼязано до довідника адрес."),
    fields: { wojewodztwo: "Województwo", powiat: "Powiat", gmina: "Gmina", miejscowosc: "Miejscowość", ulica: "Ulica", numerDomu: "Numer domu", kodPocztowy: "Kod pocztowy" },
  };
}
