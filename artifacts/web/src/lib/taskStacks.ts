// «Стопки» задач: однотипні автозадачі «по одній людині» (ZWUA, зголошення ZUS, документи звільнення)
// згортаються в один рядок на фірму/фабрику. Ключ і підпис стопки дає сервер (TaskRow.stack,
// api-server/src/services/taskStacks.ts); самі задачі лишаються окремими — це лише подання.
import type { TaskRow } from "./tasksApi";

export const STACK_MIN = 3; // менше — показуємо поодинці (дзеркало серверного STACK_MIN)
export type Folded = { stack: null; task: TaskRow } | { stack: { key: string; label: string }; tasks: TaskRow[] };

// стопка стає на місце першої своєї задачі в уже впорядкованому списку
export function foldStacks(rows: TaskRow[], min = STACK_MIN): Folded[] {
  const size = new Map<string, number>();
  for (const r of rows) if (r.stack) size.set(r.stack.key, (size.get(r.stack.key) ?? 0) + 1);
  const out: Folded[] = [];
  const at = new Map<string, { stack: { key: string; label: string }; tasks: TaskRow[] }>();
  for (const r of rows) {
    if (!r.stack || (size.get(r.stack.key) ?? 0) < min) { out.push({ stack: null, task: r }); continue; }
    let g = at.get(r.stack.key);
    if (!g) { g = { stack: r.stack, tasks: [] }; at.set(r.stack.key, g); out.push(g); }
    g.tasks.push(r);
  }
  return out;
}
