// Квоти доступності (#39): одна точка правди для бота, сторінки замовлень і генератора —
// клітинка день×зміна фабрики на тиждень → замовлено / зайнято / вільно по статі (lib/availabilityQuota.ts).
// Режим фабрики: factories.availability_mode off|hint|quota, запас — availability_extra.
// «Зайнято» = звичайна доступність (не waitlist) працівників, чия ОСНОВНА фабрика — ця (як у генераторі/резерві).
import { db, factoriesTable, factoryOrdersTable, availabilityTable, workersTable } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { cellQuota, cellKey, type CellQuota, type QuotaGender, type OrderLine } from "../lib/availabilityQuota";

export type AvailabilityMode = "off" | "hint" | "quota";
export const normAvailabilityMode = (v: unknown): AvailabilityMode => (v === "hint" || v === "quota" ? v : "off");

export interface QuotaMap { mode: AvailabilityMode; extra: number; cells: Record<string, CellQuota> }

export async function quotaMap(factoryId: number, weekStart: string): Promise<QuotaMap> {
  const [fac] = await db.select({ mode: factoriesTable.availabilityMode, extra: factoriesTable.availabilityExtra }).from(factoriesTable).where(eq(factoriesTable.id, factoryId));
  const mode = normAvailabilityMode(fac?.mode);
  const extra = Math.max(0, fac?.extra ?? 0);
  const cells: Record<string, CellQuota> = {};
  if (mode === "off") return { mode, extra, cells };
  const orders = await db.select({ day: factoryOrdersTable.dayOfWeek, shift: factoryOrdersTable.shift, needed: factoryOrdersTable.workersNeeded, req: factoryOrdersTable.requirements })
    .from(factoryOrdersTable).where(and(eq(factoryOrdersTable.factoryId, factoryId), eq(factoryOrdersTable.weekStart, weekStart)));
  const av = await db.select({ day: availabilityTable.dayOfWeek, shift: availabilityTable.shift, waitlist: availabilityTable.waitlist, gender: workersTable.gender })
    .from(availabilityTable).innerJoin(workersTable, eq(availabilityTable.workerId, workersTable.id))
    .where(and(eq(availabilityTable.weekStart, weekStart), eq(workersTable.factoryId, factoryId), eq(workersTable.isActive, true)));
  const takers = new Map<string, QuotaGender[]>(), wait = new Map<string, number>();
  for (const a of av) {
    const k = cellKey(a.day, a.shift);
    if (a.waitlist) wait.set(k, (wait.get(k) ?? 0) + 1);
    else takers.set(k, [...(takers.get(k) ?? []), a.gender === "male" || a.gender === "female" ? a.gender : null]);
  }
  const keys = new Set<string>([...orders.map(o => cellKey(o.day, o.shift)), ...takers.keys(), ...wait.keys()]);
  for (const k of keys) {
    const o = orders.filter(x => cellKey(x.day, x.shift) === k);
    const lines: OrderLine[] = o.flatMap(x => (x.req ?? []).length ? x.req!.map(l => ({ gender: l.gender, count: l.count })) : (x.needed > 0 ? [{ gender: "any" as const, count: x.needed }] : []));
    cells[k] = cellQuota(lines, takers.get(k) ?? [], lines.length ? extra : 0, wait.get(k) ?? 0); // запас — лише понад наявне замовлення
  }
  return { mode, extra, cells };
}

/** Режими кількох фабрик разом (сторінки/генератор). */
export async function availabilityModes(factoryIds: number[]): Promise<Map<number, AvailabilityMode>> {
  if (!factoryIds.length) return new Map();
  const rows = await db.select({ id: factoriesTable.id, mode: factoriesTable.availabilityMode }).from(factoriesTable).where(inArray(factoriesTable.id, factoryIds));
  return new Map(rows.map(r => [r.id, normAvailabilityMode(r.mode)]));
}
