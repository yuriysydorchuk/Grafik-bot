/**
 * Періоди дії значень вкладки «Dane» (#86): із журналу змін (worker_changes) і поточного значення
 * відновлюємо «що діяло з … по …» для кожного поля. Чисті функції, без БД.
 *
 * Поле = одне або кілька джерельних полів (адреса — 7 частин, паспорт — 4), тож значення — обʼєкт частин.
 * Рядки журналу, записані одним збереженням (той самий createdAt), — одна подія.
 */
export type DataValue = Record<string, string | null>;
export interface DataChange {
  field: string; oldValue: string | null; newValue: string | null;
  effectiveDate: string; createdAt: string; adminName: string | null; byAdmin: boolean; source: string | null; note: string | null;
}
export interface DataEvent {
  old: DataValue; new: DataValue; effectiveDate: string; createdAt: string;
  adminName: string | null; source: string; note: string | null;
}
/** from = null — від початку або дата невідома (значення вписане повз журнал) */
export interface DataPeriod { from: string | null; value: DataValue }

const same = (a: DataValue, b: DataValue) => Object.keys({ ...a, ...b }).every(k => (a[k] ?? null) === (b[k] ?? null));

export function buildHistory(parts: readonly string[], changes: DataChange[], current: DataValue): { events: DataEvent[]; periods: DataPeriod[] } {
  const own = changes.filter(c => parts.includes(c.field)); // порядок — за часом запису
  // стан до першої відомої зміни: старе значення першого запису поля, а без записів — нинішнє
  const state: DataValue = {};
  for (const p of parts) {
    const first = own.find(c => c.field === p);
    state[p] = first ? first.oldValue : current[p] ?? null;
  }
  // межі рахуються по кожній частині окремо: виправлена заднім числом дата видачі паспорта
  // не переносить у минуле його номер, змінений пізніше
  const lines = new Map(parts.map(p => [p, [{ from: "", value: state[p]! }] as Step[]]));
  const events: DataEvent[] = [];
  for (let i = 0; i < own.length;) {
    const head = own[i]!;
    const old = { ...state };
    for (; i < own.length && own[i]!.createdAt === head.createdAt; i++) {
      const c = own[i]!;
      // між записами значення вписали повз журнал (людина заповнила порожнє поле анкети) — беремо справжнє
      // «було»; порожній проміжок у періодах заповнюємо ним, бо точної дати не знаємо
      if (c.oldValue !== state[c.field]) {
        old[c.field] = c.oldValue;
        const last = lines.get(c.field)!.at(-1)!;
        if (last.value == null) last.value = c.oldValue;
      }
      state[c.field] = c.newValue;
      push(lines.get(c.field)!, c.effectiveDate, c.newValue);
    }
    const next = { ...state };
    if (same(old, next)) continue;
    events.push({
      old, new: next, effectiveDate: head.effectiveDate, createdAt: head.createdAt, adminName: head.adminName,
      source: head.source ?? (head.byAdmin ? "office" : "worker"), note: head.note,
    });
  }
  const periods: DataPeriod[] = [];
  for (const from of [...new Set([...lines.values()].flatMap(l => l.map(x => x.from)))].sort()) {
    const value: DataValue = Object.fromEntries(parts.map(p => [p, lines.get(p)!.filter(x => x.from <= from).at(-1)!.value]));
    if (!periods.length || !same(periods[periods.length - 1]!.value, value)) periods.push({ from: from || null, value });
  }
  // нинішнє значення інше, ніж після останнього запису, — його вписали повз журнал: дати не знаємо
  const now: DataValue = Object.fromEntries(parts.map(p => [p, current[p] ?? null]));
  if (!same(periods[periods.length - 1]!.value, now)) periods.push({ from: null, value: now });
  return { events, periods };
}

// Зміна, записана пізніше, але з ранішою датою, перекриває значення цієї частини, що починались у цю дату чи після неї
type Step = { from: string; value: string | null }; // from "" — від початку
function push(line: Step[], from: string, value: string | null) {
  while (line.length > 1 && line[line.length - 1]!.from >= from) line.pop();
  if (line[line.length - 1]!.value !== value) line.push({ from, value });
}
