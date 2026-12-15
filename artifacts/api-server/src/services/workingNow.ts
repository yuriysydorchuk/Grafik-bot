// «Працює зараз» (15.12.2026, зголошення #89): активний профіль ≠ людина, яка справді працює — на «Легалізації»
// з 163 «Без підстави» 145 не мали жодного сліду роботи понад місяць. Працює зараз = слід роботи за останні
// WORKING_NOW_DAYS днів (явка / день у файлі годин фабрики / рапорт — services/lastActivity.ts), або зміна в
// графіку від сьогодні й далі, або новий найм (профіль створено чи повернено після звільнення за ці ж дні —
// у нього ще не може бути сліду). Сюди дивляться сторінка «Легалізація» і плитка дашборду; нова поверхня
// «хто зараз працює» бере цей хелпер, а не `workers.is_active`.
import { db, workersTable, workerChangesTable, scheduleEntriesTable, scheduleWeeksTable } from "@workspace/db";
import { and, eq, gte, inArray, ne } from "drizzle-orm";
import { addDaysStr, entryDateStr } from "../lib/dates";
import { warsawToday } from "./legalityRecompute";
import { accountingWeekSql } from "./weeks";
import { loadLastActivity, type ActivitySource } from "./lastActivity";

export const WORKING_NOW_DAYS = 20;

export interface WorkNow {
  now: boolean;
  last: string | null; lastSource: ActivitySource | null; lastExact: boolean; // останній слід роботи
  next: string | null;   // найближча зміна в графіку (сьогодні або пізніше)
  hired: string | null;  // новий найм у вікні: дата створення профілю або повернення
}

const dayOf = (d: Date | string): string => typeof d === "string" ? d.slice(0, 10)
  : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export async function loadWorkNow(workerIds: number[], today: string = warsawToday()): Promise<Map<number, WorkNow>> {
  const out = new Map<number, WorkNow>();
  const ids = [...new Set(workerIds.filter(Boolean))];
  if (!ids.length) return out;
  const cutoff = addDaysStr(today, -WORKING_NOW_DAYS);
  const last = await loadLastActivity(ids);

  // найближча зміна від сьогодні: тиждень обліку (затверджений або найновіший draft), запис не «відсутній»
  const next = new Map<number, string>();
  const ents = await db.select({ workerId: scheduleEntriesTable.workerId, day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
    .from(scheduleEntriesTable)
    .innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(accountingWeekSql, gte(scheduleWeeksTable.weekStart, addDaysStr(today, -6)), ne(scheduleEntriesTable.status, "absent"), inArray(scheduleEntriesTable.workerId, ids)));
  for (const e of ents) {
    const d = entryDateStr(String(e.weekStart), e.day);
    if (d >= today && (!next.has(e.workerId) || d < next.get(e.workerId)!)) next.set(e.workerId, d);
  }

  const hired = new Map<number, string>();
  for (const w of await db.select({ id: workersTable.id, createdAt: workersTable.createdAt }).from(workersTable).where(inArray(workersTable.id, ids))) {
    const d = dayOf(w.createdAt);
    if (d >= cutoff) hired.set(w.id, d);
  }
  for (const c of await db.select({ workerId: workerChangesTable.workerId, date: workerChangesTable.effectiveDate }).from(workerChangesTable)
    .where(and(eq(workerChangesTable.field, "restored"), gte(workerChangesTable.effectiveDate, cutoff), inArray(workerChangesTable.workerId, ids)))) {
    const d = dayOf(c.date);
    if (!hired.has(c.workerId) || d > hired.get(c.workerId)!) hired.set(c.workerId, d);
  }

  for (const id of ids) {
    const l = last.get(id) ?? null;
    const n = next.get(id) ?? null, h = hired.get(id) ?? null;
    out.set(id, {
      now: (!!l && l.date >= cutoff) || !!n || !!h,
      last: l?.date ?? null, lastSource: l?.source ?? null, lastExact: l?.exact ?? false, next: n, hired: h,
    });
  }
  return out;
}
