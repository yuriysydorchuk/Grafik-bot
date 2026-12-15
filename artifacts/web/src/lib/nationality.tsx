// Національності працівників: прапорець біля імені (профіль, довози, сводна).
// Регіони позначаються репрезентативним прапором (рішення 12.08.2026).
// Дзеркало серверного списку NATIONALITIES в routes/admin-api.ts.
// З 15.12.2026 (#85) у профілі обирають КРАЇНУ (workers.nationality_country, польська назва з lib/countries.ts);
// регіон лишається для правил легальності й фільтрів і виводиться з країни. Назва країни показується мовою
// інтерфейсу (Intl.DisplayNames за кодом ISO), прапорець — справжній.
import { COUNTRY_NAMES, COUNTRY_NAMES_TOP, countryA2 } from "./countries";
import { useLang, useT } from "./i18n";
export const NATIONALITIES: { value: string; label: string; flag: string }[] = [
  { value: "ukraine", label: "Україна", flag: "🇺🇦" },
  { value: "belarus", label: "Білорусь", flag: "🇧🇾" },
  { value: "poland", label: "Польща", flag: "🇵🇱" },
  { value: "moldova", label: "Молдова", flag: "🇲🇩" },
  { value: "romania", label: "Румунія", flag: "🇷🇴" },
  { value: "georgia", label: "Грузія", flag: "🇬🇪" },
  { value: "azerbaijan", label: "Азербайджан", flag: "🇦🇿" },
  { value: "turkey", label: "Туреччина", flag: "🇹🇷" },
  // eu_other/other — 02.09.2026, для правил легальності (EU-група = poland | romania | eu_other)
  { value: "eu_other", label: "Інша країна ЄС/ЄЕЗ", flag: "🇪🇺" },
  { value: "africa", label: "Африка", flag: "🇿🇼" },
  { value: "latin_america", label: "Латинська Америка", flag: "🇨🇴" },
  { value: "central_asia", label: "Центральна Азія", flag: "🇰🇿" },
  { value: "south_asia", label: "Південна Азія", flag: "🇮🇳" },
  { value: "other", label: "Інша (поза ЄС)", flag: "🌍" },
];

export const natLabel = (v?: string | null): string | null =>
  NATIONALITIES.find(n => n.value === v)?.label ?? null;

export function countryFlag(country?: string | null): string {
  const a2 = countryA2(country);
  return a2 ? String.fromCodePoint(...[...a2].map(c => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";
}
const names = new Map<string, Intl.DisplayNames | null>();
/** Назва країни мовою інтерфейсу; без коду ISO чи підтримки в браузері — польська назва з каталогу */
export function countryLabel(country: string, lang: string): string {
  const a2 = countryA2(country);
  if (!a2) return country;
  if (!names.has(lang)) { try { names.set(lang, new Intl.DisplayNames([lang], { type: "region" })); } catch { names.set(lang, null); } }
  try { return names.get(lang)?.of(a2) ?? country; } catch { return country; }
}

// Прапорець з підказкою; null-національність не рендериться зовсім. З країною — її прапор і назва.
export function NatFlag({ value, country, className }: { value?: string | null; country?: string | null; className?: string }) {
  const { lang } = useLang();
  const n = NATIONALITIES.find(x => x.value === value);
  const flag = countryFlag(country);
  if (country && flag) return <span title={countryLabel(country, lang)} className={className ?? "cursor-default"}>{flag}</span>;
  if (!n) return null;
  return <span title={n.label} className={className ?? "cursor-default"}>{n.flag}</span>;
}

/** Громадянство текстом (режим «лише перегляд»): країна мовою інтерфейсу, без країни — регіон */
export function NatText({ country, region, className }: { country?: string | null; region?: string | null; className?: string }) {
  const t = useT();
  const { lang } = useLang();
  const n = NATIONALITIES.find(x => x.value === region);
  return <span className={className}>{country ? `${countryFlag(country)} ${countryLabel(country, lang)}`.trim() : n ? `${n.flag} ${t(n.label)}` : "—"}</span>;
}

/** Значення вибору «лише регіон, країну ще не вказано» (профілі до #85) */
export const REGION_ONLY = "__region";
// Вибір країни громадянства: найчастіші згори, далі всі за абеткою мови інтерфейсу. Профіль, де стоїть лише
// регіон, показує його окремим рядком — щоб значення не зникало, поки країну не обрали.
export function CountrySelect({ value, region, onChange, className, disabled }: {
  value: string; region?: string | null; onChange: (country: string) => void; className?: string; disabled?: boolean;
}) {
  const t = useT();
  const { lang } = useLang();
  const opt = (c: string) => ({ value: c, label: `${countryFlag(c)} ${countryLabel(c, lang)}`.trim(), sort: countryLabel(c, lang) });
  const all = COUNTRY_NAMES.map(opt).sort((a, b) => a.sort.localeCompare(b.sort, lang));
  const n = NATIONALITIES.find(x => x.value === region);
  const regionOnly = !value && n;
  return (
    <select value={value || (regionOnly ? REGION_ONLY : "")} disabled={disabled} className={className}
      onChange={e => { if (e.target.value !== REGION_ONLY) onChange(e.target.value); }}>
      <option value="">{t("— не вказано —")}</option>
      {regionOnly && <option value={REGION_ONLY}>{n.flag} {t(n.label)} — {t("країну не вказано")}</option>}
      <optgroup label={t("Найчастіші")}>{COUNTRY_NAMES_TOP.map(opt).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>
      <optgroup label={t("Усі країни")}>{all.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>
    </select>
  );
}
