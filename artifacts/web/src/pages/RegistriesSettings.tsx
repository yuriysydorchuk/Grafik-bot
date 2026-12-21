// Налаштування → «Довідники» (#86, 21.12.2026; сервер — routes/registries.ts, services/refReview.ts).
// Стан довідників (вузи RAD-on, адреси PRG, банки NBP, TERC, urzędy skarbowe) і «до розбору»: старі
// вільнотекстові вузи й адреси, що не привʼязались самі. «Це він» привʼязує всі рядки з тим самим написанням;
// текст в анкетах і документах не міняється. «Лишити як є» — адреса стає «вручну», вуз зникає з розбору.
import { useRef, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { get, post } from "../lib/api";
import { Badge, Button, Card, Spinner, cn } from "../components/ui";
import { SchoolInput, useSchools } from "../components/SchoolInput";
import { panelAddrLookup, type PlaceHit } from "../components/AddressInput";
import { useMe } from "../lib/hooks";
import { useT } from "../lib/i18n";

interface RegState { key: string; refreshedAt: string | null; rows: number | null; error: string | null }
interface Summary {
  schools: { total: number; active: number; missing: number; refreshedAt: string | null };
  addresses: { places: number; streets: number; states: RegState[] };
  review: { schools: number; addresses: number };
  log: { id: number; kind: string; sample: string | null; target: string | null; targetLabel: string | null; rows: number; adminName: string | null; createdAt: string }[];
  running: string | null;
  versions: { banks: string; terc: string; taxOffices: string };
}
interface SchoolSug { uuid: string; name: string; city: string | null; status: string | null; ok: boolean }
interface Group<S> { key: string; sample: string; rows: number; workers: { id: number; name: string }[]; suggestions: S[] }

const dt = (s: string | null) => (s ? s.slice(0, 16).replace("T", " ") : "—");
const VOIV: Record<string, string> = { "02": "dolnośląskie", "04": "kujawsko-pomorskie", "06": "lubelskie", "08": "lubuskie", "10": "łódzkie", "12": "małopolskie", "14": "mazowieckie", "16": "opolskie", "18": "podkarpackie", "20": "podlaskie", "22": "pomorskie", "24": "śląskie", "26": "świętokrzyskie", "28": "warmińsko-mazurskie", "30": "wielkopolskie", "32": "zachodniopomorskie" };

export default function RegistriesSettings() {
  const t = useT();
  const me = useMe();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<Summary>({ queryKey: ["registries"], queryFn: () => get("/registries"), refetchInterval: d => (d.state.data?.running ? 10_000 : false) });
  const [tab, setTab] = useState<"schools" | "addresses">("schools");
  const sync = useMutation({
    mutationFn: (which: string) => post(`/registries/sync/${which}`),
    onSuccess: () => { toast.success(t("Оновлення запущено — займе кілька хвилин")); qc.invalidateQueries({ queryKey: ["registries"] }); },
    onError: (e: any) => toast.error(e.message),
  });
  if (isLoading || !data) return <Spinner />;
  const prgStates = data.addresses.states.filter(s => s.key.startsWith("prg:"));
  const prgErr = data.addresses.states.find(s => s.key === "prg")?.error;
  const syncBtn = (which: string, label: string) => me?.isMain && (
    <Button variant="secondary" className="px-2 py-1 text-xs" loading={sync.isPending && sync.variables === which} disabled={!!data.running} onClick={() => sync.mutate(which)}>
      <RefreshCw className="h-3.5 w-3.5" /> {t(label)}
    </Button>);

  return (
    <div className="space-y-4">
      {data.running && <p className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-800">{t("Оновлюється")}: {data.running}…</p>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold text-slate-800">{t("Вузи (RAD-on)")}</h3>{syncBtn("radon", "Оновити")}</div>
          <p className="text-sm text-slate-600">{t("Усього {n}, діючих {a}, зниклих з реєстру {m}", { n: data.schools.total, a: data.schools.active, m: data.schools.missing })}</p>
          <p className="text-xs text-slate-500">{t("Оновлено")}: {dt(data.schools.refreshedAt)} · {t("щоночі о 04:00")}</p>
        </Card>
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold text-slate-800">{t("Адреси (реєстр PRG, GUGiK)")}</h3>{syncBtn("prg", "Оновити")}</div>
          <p className="text-sm text-slate-600">{t("Місцевостей {p}, вулиць {s}", { p: data.addresses.places, s: data.addresses.streets })}</p>
          <p className="text-xs text-slate-500">{t("щомісяця, 3-го числа")}</p>
          {prgErr && <p className="mt-1 text-xs text-rose-700">{prgErr}</p>}
          <div className="mt-2 grid grid-cols-2 gap-x-3 text-xs sm:grid-cols-4">
            {Object.entries(VOIV).map(([code, name]) => {
              const st = prgStates.find(s => s.key === `prg:${code}`);
              return <span key={code} className={cn("truncate", st?.error ? "text-rose-700" : st?.refreshedAt ? "text-slate-600" : "text-slate-400")} title={st?.error ?? dt(st?.refreshedAt ?? null)}>
                {st?.error ? "⚠" : st?.refreshedAt ? "✓" : "·"} {name}</span>;
            })}
          </div>
        </Card>
      </div>
      <Card className="p-4 text-xs text-slate-500">
        {t("Вбудовані в код (оновлюються з новою версією)")}: {t("банки за номером рахунку — перелік NBP від {v}", { v: data.versions.banks })} · {t("воєводства й повіти — TERC від {v}", { v: data.versions.terc })} · {t("urzędy skarbowe за гміною — розпорядження MF, стан {v}", { v: data.versions.taxOffices })}
      </Card>

      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h3 className="mr-2 font-semibold text-slate-800">{t("До розбору")}</h3>
          {(["schools", "addresses"] as const).map(k => (
            <button key={k} onClick={() => setTab(k)} className={cn("rounded-full px-3 py-1 text-xs font-medium", tab === k ? "bg-red-50 text-red-700 ring-1 ring-red-200" : "text-slate-500 hover:bg-slate-50")}>
              {t(k === "schools" ? "Вузи" : "Адреси")} <Badge color={data.review[k] ? "amber" : "slate"}>{data.review[k]}</Badge>
            </button>))}
          <span className="ml-auto">{syncBtn("autolink", "Привʼязати точні збіги")}</span>
        </div>
        <p className="mb-3 text-xs text-slate-500">{t("Написання, яке не привʼязалось само. «Це він» привʼязує всі анкети й документи з таким самим написанням; текст у них не міняється.")}</p>
        {tab === "schools" ? <SchoolReview /> : <AddressReview />}
      </Card>

      <Card className="p-4">
        <h3 className="mb-2 font-semibold text-slate-800">{t("Історія привʼязок")}</h3>
        {!data.log.length ? <p className="text-sm text-slate-400">{t("Ще нічого")}</p> : (
          <ul className="space-y-1 text-xs text-slate-600">
            {data.log.map(l => (
              <li key={l.id}><span className="text-slate-400">{dt(l.createdAt)}</span> · {l.adminName ?? t("автоматично")} · {t(l.kind === "school" ? "вуз" : "адреса")}: {l.sample === "auto" ? t("точні збіги") : <b className="font-medium">{l.sample}</b>}
                {l.sample !== "auto" && <> → {l.target ? l.targetLabel : t("лишити як є")}</>} · {t("{n} рядк.", { n: l.rows })}</li>))}
          </ul>)}
      </Card>
    </div>
  );
}

function Workers({ g }: { g: Group<unknown> }) {
  const t = useT();
  return (
    <span className="text-xs text-slate-500">
      {g.workers.map((w, i) => <span key={w.id}>{i > 0 && ", "}<Link href={`/workers/${w.id}`} className="text-sky-700 hover:underline">{w.name}</Link></span>)}
      {g.rows > g.workers.length && ` ${t("та ін.")}`}
    </span>);
}

function useBind(kind: "schools" | "addresses") {
  const t = useT();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => post<{ rows: number }>(`/registries/review/${kind}`, body),
    onSuccess: r => { toast.success(t("Привʼязано рядків: {n}", { n: r.rows })); for (const k of [["registries"], ["registries-review", kind], ["registries-count"]]) qc.invalidateQueries({ queryKey: k }); },
    onError: (e: any) => toast.error(e.message),
  });
}

function SchoolReview() {
  const t = useT();
  const { data, isLoading } = useQuery<{ groups: Group<SchoolSug>[] }>({ queryKey: ["registries-review", "schools"], queryFn: () => get("/registries/review/schools") });
  const { data: list } = useSchools();
  const bind = useBind("schools");
  const [pick, setPick] = useState<Record<string, { name: string; uuid: string | null }>>({});
  if (isLoading || !data) return <Spinner />;
  if (!data.groups.length) return <p className="text-sm text-emerald-700">{t("Усе привʼязано")}</p>;
  return (
    <ul className="divide-y divide-slate-100">
      {data.groups.map(g => {
        const p = pick[g.key] ?? { name: "", uuid: null };
        return (
          <li key={g.key} className="space-y-1.5 py-2.5">
            <div className="flex flex-wrap items-baseline gap-2"><b className="text-sm font-medium text-slate-800">{g.sample}</b><Badge color="slate">{g.rows}</Badge><Workers g={g} /></div>
            <div className="flex flex-wrap items-center gap-1.5">
              {g.suggestions.map(s => (
                <Button key={s.uuid} variant="secondary" className="px-2 py-1 text-xs" disabled={bind.isPending} onClick={() => bind.mutate({ key: g.key, uuid: s.uuid })}>
                  {t("Це він")}: {s.name}{s.city ? ` · ${s.city}` : ""}{!s.ok && ` (${s.status ?? "?"})`}</Button>))}
              <span className="w-72"><SchoolInput name={p.name} uuid={p.uuid} schools={list?.schools} onChange={(name, uuid) => setPick(x => ({ ...x, [g.key]: { name, uuid } }))}
                text={{ placeholder: t("інший — почніть вводити назву"), ok: t("RAD-on: Działająca"), bad: t("RAD-on: {status} — заклад не рахується"), free: "", formerly: t("раніше: {name}") }} /></span>
              {p.uuid && <Button className="px-2 py-1 text-xs" disabled={bind.isPending} onClick={() => bind.mutate({ key: g.key, uuid: p.uuid })}>{t("Це він")}</Button>}
              <Button variant="ghost" className="px-2 py-1 text-xs text-slate-500" disabled={bind.isPending} onClick={() => bind.mutate({ key: g.key, uuid: null })}>{t("Лишити як є")}</Button>
            </div>
          </li>);
      })}
    </ul>);
}

function AddressReview() {
  const t = useT();
  const { data, isLoading } = useQuery<{ groups: Group<PlaceHit>[] }>({ queryKey: ["registries-review", "addresses"], queryFn: () => get("/registries/review/addresses") });
  const bind = useBind("addresses");
  if (isLoading || !data) return <Spinner />;
  if (!data.groups.length) return <p className="text-sm text-emerald-700">{t("Усе привʼязано")}</p>;
  return (
    <ul className="divide-y divide-slate-100">
      {data.groups.map(g => <AddressGroup key={g.key} g={g} busy={bind.isPending} onBind={(simc, ulic) => bind.mutate({ key: g.key, simc, ulic })} />)}
    </ul>);
}

// Група адрес: вибрати місцевість (підказки або пошук), потім вулицю — «Це він»
function AddressGroup({ g, busy, onBind }: { g: Group<PlaceHit>; busy: boolean; onBind: (simc: string | null, ulic: string | null) => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [places, setPlaces] = useState<PlaceHit[]>(g.suggestions);
  const [place, setPlace] = useState<PlaceHit | null>(null);
  const [streets, setStreets] = useState<{ ulic: string; name: string; codes: string[] }[] | null>(null);
  const [sq, setSq] = useState("");
  // відповіді запитів можуть прийти не в тому порядку — застосовується лише остання (інакше вулиці місцевості А
  // показались би під місцевістю Б, і «Це він» привʼязав би чужу пару)
  const placeSeq = useRef(0), streetSeq = useRef(0);
  const search = async (v: string) => {
    setQ(v); const my = ++placeSeq.current;
    if (v.trim().length >= 2) { const r = await panelAddrLookup("places", { q: v }); if (my === placeSeq.current) setPlaces(r.places); }
  };
  const loadStreets = async (simc: string, v: string) => {
    const my = ++streetSeq.current;
    const r = await panelAddrLookup("streets", { simc, q: v });
    if (my === streetSeq.current) setStreets(r.streets);
  };
  const choose = async (p: PlaceHit) => { setPlace(p); setStreets(null); await loadStreets(p.simc, ""); };
  const findStreet = async (v: string) => { setSq(v); if (place) await loadStreets(place.simc, v); };
  return (
    <li className="space-y-1.5 py-2.5">
      <div className="flex flex-wrap items-baseline gap-2"><b className="text-sm font-medium text-slate-800">{g.sample}</b><Badge color="slate">{g.rows}</Badge><Workers g={g} /></div>
      {!place ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {places.slice(0, 6).map(p => <Button key={p.simc} variant="secondary" className="px-2 py-1 text-xs" onClick={() => void choose(p)}>{p.name} · gm. {p.gmina}, woj. {p.voivodeship}</Button>)}
          <input value={q} onChange={e => void search(e.target.value)} placeholder={t("інша місцевість або індекс")} className="w-56 rounded-md border border-slate-200 px-2 py-1 text-xs" />
          <Button variant="ghost" className="px-2 py-1 text-xs text-slate-500" disabled={busy} onClick={() => onBind(null, null)}>{t("Лишити як є (вручну)")}</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-slate-600">{place.name}, gm. {place.gmina} →</span>
          {streets && streets.length === 1 && streets[0]!.ulic === ""
            ? <Button className="px-2 py-1 text-xs" disabled={busy} onClick={() => onBind(place.simc, "")}>{t("Це він")} ({t("без вулиць")})</Button>
            : <>
              <input value={sq} onChange={e => void findStreet(e.target.value)} placeholder={t("вулиця")} className="w-44 rounded-md border border-slate-200 px-2 py-1 text-xs" />
              {(streets ?? []).slice(0, 8).map(s => (
                <Button key={s.ulic || "-"} variant="secondary" className="px-2 py-1 text-xs" disabled={busy} onClick={() => onBind(place.simc, s.ulic)}>
                  {t("Це він")}: {s.ulic ? s.name : t("(без назви вулиці)")} <span className="text-slate-400">{s.codes.slice(0, 2).join(", ")}</span></Button>))}
            </>}
          <button type="button" className="text-xs text-slate-500 underline" onClick={() => { streetSeq.current++; setPlace(null); setStreets(null); setSq(""); }}>{t("інша місцевість")}</button>
        </div>
      )}
    </li>);
}
