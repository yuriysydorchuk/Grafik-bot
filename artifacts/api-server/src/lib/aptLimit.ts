// Ліміт агенційної праці (#90, рішення власника 15.12.2026): art. 20 ustawy o zatrudnianiu pracowników
// tymczasowych — не більше 18 місяців у 36-місячному вікні в одного клієнта. Рахунок за art. 114 KC: періоди
// сумуються, місяць = 30 днів, ліміт = 540 днів (так само рахує калькулятор HRappka). Чисті функції, без БД:
// дати — рядки YYYY-MM-DD, рахунок у UTC-днях, щоб перехід на літній час не зсував добу.
export const APT_LIMIT_DAYS = 540;
export const APT_WINDOW_MONTHS = 36;
export const APT_SOON_DAYS = 60; // жовте: ліміт вичерпається за стільки днів або менше

/** to = null — без кінця. Обидві межі включно. */
export interface DayRange { from: string; to: string | null }

const DAY = 86_400_000;
const toNum = (d: string) => Math.floor(Date.parse(`${d}T00:00:00Z`) / DAY);
const toStr = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

/** Перший день 36-місячного вікна, що закінчується днем `date` (включно). */
export function windowStart(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const months = y * 12 + (m - 1) - APT_WINDOW_MONTHS;
  const yy = Math.floor(months / 12), mm = months % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate(); // 29.02 → 28.02
  return toStr(toNum(new Date(Date.UTC(yy, mm, Math.min(d, last))).toISOString().slice(0, 10)) + 1);
}

/** Обʼєднання: сортує й зливає перекриті чи суміжні періоди; період з кінцем раніше за початок відкидається. */
export function mergeRanges(ranges: DayRange[]): DayRange[] {
  const out: DayRange[] = [];
  for (const r of ranges.filter(x => x.to == null || x.to >= x.from).sort((a, b) => a.from.localeCompare(b.from))) {
    const last = out[out.length - 1];
    if (last && (last.to == null || toNum(r.from) <= toNum(last.to) + 1)) {
      if (last.to != null && (r.to == null || r.to > last.to)) last.to = r.to;
    } else out.push({ ...r });
  }
  return out;
}

/** Скільки днів відпрацьовано у вікні, що закінчується днем `date` (включно). */
export function usedDays(ranges: DayRange[], date: string): number {
  const lo = toNum(windowStart(date)), hi = toNum(date);
  let n = 0;
  for (const r of mergeRanges(ranges)) {
    const a = Math.max(lo, toNum(r.from)), b = Math.min(hi, r.to == null ? hi : toNum(r.to));
    if (b >= a) n += b - a + 1;
  }
  return n;
}

/** Чи вийде людина за ліміт, якщо працюватиме в день `date` (сам день рахується, навіть без умови на нього). */
export function overLimitOn(ranges: DayRange[], date: string): boolean {
  return usedDays([...ranges, { from: date, to: date }], date) > APT_LIMIT_DAYS;
}

/** Перший день, коли працювати вже не можна, якщо з `from` працювати без перерв. null — лише захисна межа. */
export function firstBlockedDay(ranges: DayRange[], from: string): string | null {
  const start = toNum(from);
  for (let n = start; n <= start + APT_LIMIT_DAYS + 1;) {
    const d = toStr(n), used = usedDays([...ranges, { from, to: d }], d);
    if (used > APT_LIMIT_DAYS) return d;
    n += APT_LIMIT_DAYS - used + 1; // за день додається щонайбільше один — раніше ліміт не вичерпається
  }
  return null;
}

/** 432 → { months: 14, days: 12 } (місяць = 30 днів). */
export const aptMonths = (days: number) => ({ months: Math.floor(days / 30), days: days % 30 });
