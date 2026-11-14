// Квоти доступності (#39, 14.11.2026) — чиста арифметика однієї клітинки день×зміна, без БД.
// Замовлення = рядки «посада × стать × кількість»; місце квоти — стать (any = спільний пул для обох).
// Правило «жорстко по статі, any — спільний»: жінка займає спершу жіночі місця, потім спільні; переливу
// між жіночими й чоловічими немає. Працівник без статі в профілі — лише спільний пул.
// `extra` (factories.availability_extra) — додаткові спільні місця понад замовлення (запас на пропуски).
export type QuotaGender = "male" | "female" | null;
export type OrderLine = { gender: "any" | "male" | "female"; count: number };
export interface CellQuota {
  ordered: { any: number; male: number; female: number }; // замовлено (any уже включає extra)
  taken: { any: number; male: number; female: number };   // зайнято зі звичайної доступності (any = без статі в профілі)
  waitlist: number;                                        // записались «у запас» (повна зміна)
  total: number;                                           // усього місць (any+male+female)
  takenTotal: number;
  free: { male: number; female: number; any: number };    // вільно для жінки / чоловіка / без статі
}

export const cellKey = (day: string, shift: string | number) => `${day}-${shift}`;

export function cellQuota(lines: OrderLine[], takers: QuotaGender[], extra = 0, waitlist = 0): CellQuota {
  const ordered = { any: Math.max(0, extra), male: 0, female: 0 };
  for (const l of lines) { const n = Math.max(0, Number(l.count) || 0); if (l.gender === "male" || l.gender === "female") ordered[l.gender] += n; else ordered.any += n; }
  const taken = { any: 0, male: 0, female: 0 };
  for (const g of takers) taken[g ?? "any"]++;
  const overflow = (g: "male" | "female") => Math.max(0, taken[g] - ordered[g]);
  const sharedLeft = Math.max(0, ordered.any - overflow("male") - overflow("female") - taken.any);
  const ownLeft = (g: "male" | "female") => Math.max(0, ordered[g] - taken[g]);
  const total = ordered.any + ordered.male + ordered.female;
  return {
    ordered, taken, waitlist, total, takenTotal: taken.any + taken.male + taken.female,
    free: { male: ownLeft("male") + sharedLeft, female: ownLeft("female") + sharedLeft, any: sharedLeft },
  };
}

export const freeFor = (q: CellQuota, g: QuotaGender) => (g ? q.free[g] : q.free.any);
/** Клітинка «відкрита» для вибору — на неї є хоч одне місце (замовлення або запас). */
export const cellOpen = (q: CellQuota | undefined) => !!q && q.total > 0;
