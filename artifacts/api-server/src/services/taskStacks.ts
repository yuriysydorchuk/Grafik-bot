// «Стопки» задач (06.12.2026): однотипні автозадачі «по одній людині» — виреєстрування з ZUS (ZWUA),
// зголошення до ZUS, документи звільнення — у списках, «Моєму дні», на дошці й у бот-дайджесті згортаються
// в один рядок на фірму (ZUS) чи фабрику (документи звільнення) зі списком людей усередині.
// Це ЛИШЕ подання: самі задачі лишаються по людині — на них тримаються ланцюжки звільнення/зголошення
// (refreshZwuaTasks, zwuaCoversFiring, undoFiringEffects, підтвердження wypowiedzenia по людині), тож
// закриття, строки й журнал працюють як раніше. Нове правило «по одній людині» = рядок у STACK_RULES.
import { db, tasksTable, companiesTable, factoriesTable } from "@workspace/db";
import { inArray, sql } from "drizzle-orm";

export const STACK_RULES: Record<string, { by: "company" | "factory"; label: string }> = {
  "auto:termination_zus": { by: "company", label: "Виреєструвати з ZUS (ZWUA)" },
  "auto:hire_zus": { by: "company", label: "Зголосити до ZUS" },
  "auto:termination_doc": { by: "factory", label: "Документи звільнення" },
  "auto:permit_end": { by: "company", label: "Анулювати дозвіл на працю" },
  "auto:cash_payout_scan": { by: "company", label: "Скани Dowodów wypłaty" },
};
// менше — показуємо поодинці: дві-три задачі зручніше бачити одразу
export const STACK_MIN = 3;

// Фірма задачі (фільтр «Фірма» і стопки): з автопараметрів (powiadomienie/умова по фірмі) → фірма умови →
// роботодавець пари людина×фабрика (як loadWorkerEmployers: worker_factories → фірма фабрики) → фірма людини.
// NULL — «без фірми» (ручні/групові задачі без працівника й фабрики).
export const taskCompanySql = () => sql`coalesce(
  case when ${tasksTable.autoParams}->>'companyId' ~ '^[0-9]+$' then (${tasksTable.autoParams}->>'companyId')::int end,
  (select c.company_id from contracts c where c.id = ${tasksTable.contractId}),
  (select wf.company_id from worker_factories wf where wf.worker_id = ${tasksTable.workerId} and wf.factory_id = ${tasksTable.factoryId} and wf.company_id is not null order by wf.valid_from desc nulls last limit 1),
  (select f.company_id from factories f where f.id = ${tasksTable.factoryId}),
  (select w.company_id from workers w where w.id = ${tasksTable.workerId})
)`;

export interface TaskStack { key: string; label: string }

// Стопка кожної задачі зі списку (лише правила STACK_RULES); решта задач у мапу не потрапляє.
export async function loadTaskStacks(tasks: { id: number; source: string; factoryId: number | null }[]): Promise<Map<number, TaskStack>> {
  const out = new Map<number, TaskStack>();
  const mine = tasks.filter(t => STACK_RULES[t.source]);
  if (!mine.length) return out;
  const byCompany = mine.filter(t => STACK_RULES[t.source]!.by === "company");
  const cOf = new Map((byCompany.length ? await db.select({ id: tasksTable.id, cid: sql<number | null>`${taskCompanySql()}` }).from(tasksTable).where(inArray(tasksTable.id, byCompany.map(t => t.id))) : []).map(r => [r.id, r.cid]));
  const cIds = [...new Set([...cOf.values()].filter((x): x is number => x != null))];
  const cName = new Map((cIds.length ? await db.select({ id: companiesTable.id, name: companiesTable.name }).from(companiesTable).where(inArray(companiesTable.id, cIds)) : []).map(c => [c.id, c.name]));
  const fIds = [...new Set(mine.filter(t => STACK_RULES[t.source]!.by === "factory").map(t => t.factoryId).filter((x): x is number => x != null))];
  const fName = new Map((fIds.length ? await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable).where(inArray(factoriesTable.id, fIds)) : []).map(f => [f.id, f.name]));
  for (const t of mine) {
    const rule = STACK_RULES[t.source]!;
    if (rule.by === "company") {
      const cid = cOf.get(t.id) ?? null;
      out.set(t.id, { key: `${t.source}:c${cid ?? 0}`, label: `${rule.label}: ${cid != null ? cName.get(cid) ?? "фірма?" : "без фірми"}` });
    } else {
      out.set(t.id, { key: `${t.source}:f${t.factoryId ?? 0}`, label: `${rule.label}: ${t.factoryId != null ? fName.get(t.factoryId) ?? "фабрика?" : "без фабрики"}` });
    }
  }
  return out;
}

// Згортання впорядкованого списку: стопка стає на місце першої своєї задачі; менші за STACK_MIN — поодинці.
export type Folded<T> = { stack: null; task: T } | { stack: TaskStack; tasks: T[] };
export function foldStacks<T extends { id: number }>(rows: T[], stacks: Map<number, TaskStack>, min = STACK_MIN): Folded<T>[] {
  const size = new Map<string, number>();
  for (const r of rows) { const s = stacks.get(r.id); if (s) size.set(s.key, (size.get(s.key) ?? 0) + 1); }
  const out: Folded<T>[] = [];
  const at = new Map<string, { stack: TaskStack; tasks: T[] }>();
  for (const r of rows) {
    const s = stacks.get(r.id);
    if (!s || (size.get(s.key) ?? 0) < min) { out.push({ stack: null, task: r }); continue; }
    let g = at.get(s.key);
    if (!g) { g = { stack: s, tasks: [] }; at.set(s.key, g); out.push(g); }
    g.tasks.push(r);
  }
  return out;
}

// Скільки людей у стопці (документів звільнення на людину буває кілька) і найстаріший строк.
export function stackSummary(tasks: { workerId: number | null; due?: string | null }[]): { people: number; oldest: string | null } {
  const ids = new Set(tasks.map((t, i) => t.workerId ?? `t${i}`)); // задача без людини рахується окремо (як у вебі)
  const dues = tasks.map(t => t.due ?? null).filter((x): x is string => !!x).sort();
  return { people: ids.size, oldest: dues[0] ?? null };
}
