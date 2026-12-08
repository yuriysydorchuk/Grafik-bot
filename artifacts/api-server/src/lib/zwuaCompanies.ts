// Фірми, з яких людину виреєстровує ЦЕ звільнення (задачі ZWUA по фірмі, 08.12.2026).
// Раніше бралась кожна фірма з будь-якою підписаною умовою людини — і умова з ES, що скінчилась у серпні,
// давала задачу «ZWUA, ES» з датою жовтневого звільнення з Klinex (зголошення графікових: у стопці ES
// люди фабрик інших фірм). Тепер:
//  • фірма рахується, якщо її умова дожила до дати звільнення (fireWorker закриває чинні умови саме цією
//    датою, тож «дожила» = date_to порожнє або ≥ дати) і почалась не пізніше за неї;
//  • умова, що «скінчилась раніше, ніж почалась» (date_to < date_from — анульована/закрита до старту),
//    чинною не була ніколи;
//  • фірма з чинним зголошенням до ZUS у профілі (registered) рахується завжди — її треба виреєструвати;
//  • ні чинної умови, ні чинного зголошення (умова скінчилась сама за кілька днів до звільнення) —
//    останній роботодавець: фірма(-и) умови з найпізнішим кінцем.
// Чисте ядро (без БД); завантаження умов — services/terminationFlow.ts `loadFiringCompanies`.
export interface FiringUmowa { companyId: number | null; dateFrom: string | null; dateTo: string | null }

export function firingCompanies(umowy: FiringUmowa[], fireDate: string, registered: number[] = []): number[] {
  const valid = umowy.filter(u => u.companyId != null && !(u.dateFrom && u.dateTo && u.dateTo < u.dateFrom));
  const live = valid.filter(u => (!u.dateTo || u.dateTo >= fireDate) && (!u.dateFrom || u.dateFrom <= fireDate));
  const known = [...new Set([...live.map(u => u.companyId!), ...registered])];
  if (known.length) return known;
  const ended = valid.filter(u => u.dateTo && u.dateTo < fireDate);
  const last = ended.reduce<string | null>((m, u) => (m == null || u.dateTo! > m ? u.dateTo! : m), null);
  return last == null ? [] : [...new Set(ended.filter(u => u.dateTo === last).map(u => u.companyId!))];
}
