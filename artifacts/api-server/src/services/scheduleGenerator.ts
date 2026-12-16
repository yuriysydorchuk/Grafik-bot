import { db } from "@workspace/db";
import {
  workersTable, factoryOrdersTable, availabilityTable,
  scheduleWeeksTable, scheduleEntriesTable, factoriesTable, absenceRequestsTable,
  type DayOfWeek, type Shift, type OrderRequirement,
} from "@workspace/db";
import { eq, and, desc, inArray } from "drizzle-orm";
import { DAYS } from "./sheets";
import { matchWorker } from "../bot/workerMatch";
import { factoryShifts, nowWarsaw } from "../bot/time";
import { loadWeekShiftOverrides, overrideFor, shiftDurationHours } from "./shiftOverrides";
import { loadFactoryPositions, resolvePositionId } from "./workerPositions";
import { entryDateStr } from "../lib/dates";
import { terminatedOn } from "../lib/termination";
import { aptGuard } from "./aptLimit";
import { fixedShiftForWeek } from "../lib/fixedShift";

export interface ShortageInfo {
  factoryName: string;
  day: DayOfWeek;
  shift: Shift;
  needed: number;
  available: number;
  shortage: number;
}

export interface ScheduleGenerationResult {
  weekId: number;
  totalAssigned: number;
  shortages: ShortageInfo[];
  warnings: string[];
}

export async function generateSchedule(
  weekStart: string, factoryId?: number, opts: { augment?: boolean } = {},
): Promise<ScheduleGenerationResult> {
  // augment («доповнити»): existing entries are NEVER deleted — they all count as
  // locked, and order-driven generation skips cells that already have people. Used
  // e.g. after adding a 3rd shift: fill the new shift without touching shifts 1–2.
  const augment = !!opts.augment;
  // If generating for a specific factory, don't delete/recreate the whole week draft
  // A (day,shift) slot is "locked" once its shift start time has passed — already-worked
  // shifts must NOT be wiped/regenerated. Default (full regen of a fresh week): nothing locked.
  let slotLocked: (day: DayOfWeek, shift: Shift) => boolean = () => false;
  let lockedEntries: { workerId: number; dayOfWeek: DayOfWeek; shift: Shift }[] = [];
  // Cells that already have people (`${factoryId}-${day}-${shift}`) — augment skips them.
  const existingCells = new Set<string>();
  // All writes are deferred: the plan is computed in memory first, then applied in ONE
  // transaction at the end — a crash mid-generation must not leave a half-wiped week.
  let existingWeek: { id: number } | undefined; // week row to reuse (per-factory/augment mode)
  let draftToReuse: number | null = null;       // draft week id whose entries are wiped (full regen)
  let entryIdsToDelete: number[] = [];
  if (factoryId || augment) {
    // Use the SAME week row the panel displays (approved preferred, else latest) so a
    // per-factory regeneration shows up immediately — never spawn a parallel draft.
    const candidates = await db.select().from(scheduleWeeksTable)
      .where(eq(scheduleWeeksTable.weekStart, weekStart)).orderBy(desc(scheduleWeeksTable.id));
    existingWeek = candidates.find(w => w.status === "approved") ?? candidates[0];
    if (factoryId) {
      // Build the lock predicate from this factory's shift times
      const fac = (await db.select().from(factoriesTable).where(eq(factoriesTable.id, factoryId)))[0];
      const fShifts = factoryShifts(fac);
      const now = nowWarsaw().getTime();
      slotLocked = (day, shift) => {
        const idx = Math.max(0, DAYS.indexOf(day));
        const d = new Date(weekStart + "T00:00:00"); d.setDate(d.getDate() + idx);
        const start = fShifts[Number(shift) - 1]?.start ?? "06:00";
        const [hh, mm] = start.split(":").map(Number);
        d.setHours(hh || 6, mm || 0, 0, 0);
        return d.getTime() <= now;
      };
    }
    if (existingWeek) {
      const existing = await db.select().from(scheduleEntriesTable)
        .where(factoryId
          ? and(eq(scheduleEntriesTable.weekId, existingWeek.id), eq(scheduleEntriesTable.factoryId, factoryId))
          : eq(scheduleEntriesTable.weekId, existingWeek.id));
      if (augment) {
        // Nothing is deleted: every existing entry constrains the plan, its cell is off-limits.
        lockedEntries = existing.map(e => ({ workerId: e.workerId, dayOfWeek: e.dayOfWeek as DayOfWeek, shift: e.shift as Shift }));
        for (const e of existing) existingCells.add(`${e.factoryId}-${e.dayOfWeek}-${e.shift}`);
      } else {
        // Keep already-worked entries; delete only the future (unlocked) ones.
        lockedEntries = existing.filter(e => slotLocked(e.dayOfWeek as DayOfWeek, e.shift as Shift))
          .map(e => ({ workerId: e.workerId, dayOfWeek: e.dayOfWeek as DayOfWeek, shift: e.shift as Shift }));
        entryIdsToDelete = existing.filter(e => !slotLocked(e.dayOfWeek as DayOfWeek, e.shift as Shift)).map(e => e.id);
      }
    }
  } else {
    // Full regeneration — the existing draft's ENTRIES are replaced inside the final
    // transaction, but the week ROW is kept: driver assignments / cancellations made
    // ahead reference it by id, and deleting it would fail on FK (or orphan them).
    const existingWeeks = await db.select().from(scheduleWeeksTable)
      .where(and(eq(scheduleWeeksTable.weekStart, weekStart), eq(scheduleWeeksTable.status, "draft")))
      .orderBy(desc(scheduleWeeksTable.id));
    draftToReuse = existingWeeks[0]?.id ?? null;
  }

  // Фабрики без планування (uses_scheduling=false, зарплатні Лодзь/Познань):
  // їхні замовлення і працівники в генерацію не потрапляють взагалі
  const schedOff = new Set(
    (await db.select({ id: factoriesTable.id }).from(factoriesTable).where(eq(factoriesTable.usesScheduling, false))).map(f => f.id));
  if (factoryId && schedOff.has(factoryId)) {
    return { weekId: existingWeek?.id ?? 0, totalAssigned: 0, shortages: [], warnings: ["Фабрика без планування графіків (вимкнено в налаштуваннях)"] };
  }

  // Load all active workers
  const allWorkers = (await db.select().from(workersTable).where(eq(workersTable.isActive, true)))
    .filter(w => w.factoryId == null || !schedOff.has(w.factoryId));

  // Load all availability for this week
  const allAvailability = await db.select().from(availabilityTable)
    .where(eq(availabilityTable.weekStart, weekStart));

  // Load factory orders — filtered by factoryId if provided
  const ordersQuery = db
    .select({ id: factoryOrdersTable.id, factoryId: factoryOrdersTable.factoryId, factoryName: factoriesTable.name, day: factoryOrdersTable.dayOfWeek, shift: factoryOrdersTable.shift, needed: factoryOrdersTable.workersNeeded, requirements: factoryOrdersTable.requirements })
    .from(factoryOrdersTable)
    .leftJoin(factoriesTable, eq(factoryOrdersTable.factoryId, factoriesTable.id));

  const allOrders = (factoryId
    ? await ordersQuery.where(and(eq(factoryOrdersTable.weekStart, weekStart), eq(factoryOrdersTable.factoryId, factoryId)))
    : await ordersQuery.where(eq(factoryOrdersTable.weekStart, weekStart)))
    .filter(o => !schedOff.has(o.factoryId));

  const shortages: ShortageInfo[] = [];
  const warnings: string[] = [];

  // Track per worker: days assigned this week, shifts per day
  const workerDaysAssigned: Map<number, Set<DayOfWeek>> = new Map();
  const workerDayShifts: Map<string, Shift> = new Map(); // key: workerId-day
  // The shift a worker is already settled into this week — used to keep someone on the
  // SAME shift for the whole week when possible (less disruption).
  const workerWeekShift: Map<number, Shift> = new Map();

  allWorkers.forEach(w => workerDaysAssigned.set(w.id, new Set()));
  // Respect already-worked (locked) shifts: count them so workers aren't double-booked
  for (const e of lockedEntries) {
    workerDaysAssigned.get(e.workerId)?.add(e.dayOfWeek);
    workerDayShifts.set(`${e.workerId}-${e.dayOfWeek}`, e.shift);
    if (!workerWeekShift.has(e.workerId)) workerWeekShift.set(e.workerId, e.shift);
  }

  // Match availability entries to worker IDs (legacy sheet rows without workerId).
  // Fuzzy matcher from the bot; only a CONFIDENT match may auto-assign a person.
  function findWorkerByName(fullNameRaw: string): typeof allWorkers[0] | undefined {
    return matchWorker(fullNameRaw, allWorkers).confident ?? undefined;
  }

  // Factory settings (shift count + generation mode)
  const factoryRows = await db.select({ id: factoriesTable.id, usesAvailability: factoriesTable.usesAvailability, genMode: factoriesTable.genMode, shiftCount: factoriesTable.shiftCount }).from(factoriesTable);
  const factorySettings = new Map<number, typeof factoryRows[number]>(factoryRows.map(f => [f.id, f]));

  // Workers who reported an absence (not rejected) → never schedule them for that
  // day+shift; a whole-day request (shift NULL) blocks EVERY shift of the day.
  const absenceRows = await db.select({ workerId: absenceRequestsTable.workerId, day: absenceRequestsTable.dayOfWeek, shift: absenceRequestsTable.shift, status: absenceRequestsTable.status })
    .from(absenceRequestsTable).where(eq(absenceRequestsTable.weekStart, weekStart));
  const absentSet = new Set<string>();    // `${workerId}-${day}-${shift}`
  const absentDaySet = new Set<string>(); // `${workerId}-${day}` — whole day off
  for (const a of absenceRows) {
    if (a.status === "rejected") continue;
    if (a.shift == null) absentDaySet.add(`${a.workerId}-${a.day}`);
    else absentSet.add(`${a.workerId}-${a.day}-${a.shift}`);
  }
  // Виповідзення: з дати звільнення (з усіх фабрик або саме з цієї) людину не ставимо
  // (lib/termination.ts). До дати — працює як звичайно.
  const workerRowById = new Map(allWorkers.map(w => [w.id, w]));
  // Ліміт агенційної праці 18 з 36 місяців (#90): з дня вичерпання — так само не ставимо.
  const aptBlocked = await aptGuard(allWorkers.map(w => w.id));
  const isGone = (workerId: number, fId: number, day: string) => {
    const w = workerRowById.get(workerId), date = entryDateStr(weekStart, day);
    return !!w && (terminatedOn(w, fId, date) || aptBlocked(workerId, fId, date));
  };
  const isAbsent = (workerId: number, day: string, shift: string) =>
    absentSet.has(`${workerId}-${day}-${shift}`) || absentDaySet.has(`${workerId}-${day}`);

  // Build the candidate pool PER FACTORY: factoryId → ("day-shift" → set of worker IDs).
  //  • usesAvailability: workers of that factory who reported availability for that day+shift
  //    (prefer resolved workerId; fall back to name matching for legacy rows; deduped).
  //  • manual factory: ALL active workers of the factory, for every day and every active shift.
  const workerById = new Map(allWorkers.map(w => [w.id, w]));
  const posByWorker = await loadFactoryPositions(allWorkers.map(w => w.id)); // посада на фабриці замовлення (#12)
  const availByFactory: Map<number, Map<string, Set<number>>> = new Map();
  const poolFor = (fId: number, key: string) => {
    let m = availByFactory.get(fId);
    if (!m) { m = new Map(); availByFactory.set(fId, m); }
    let s = m.get(key);
    if (!s) { s = new Set(); m.set(key, s); }
    return s;
  };

  // Which factories do we need pools for? (the ones with orders this run)
  const targetFactoryIds = new Set<number>(allOrders.map(o => o.factoryId as number));
  for (const fId of targetFactoryIds) {
    const settings = factorySettings.get(fId);
    if (settings && settings.usesAvailability === false) {
      // manual factory → all active workers of this factory. A worker with a `fixedShift`
      // is only offered to that shift (handles "give everyone, split across shifts"); a
      // flexible worker (no fixedShift) is offered to every active shift.
      // Зміна тижня — через fixedShiftForWeek (чергування тиждень через тиждень, 23.10.2026).
      const count = settings.shiftCount ?? 3;
      const active = allWorkers.filter(w => w.factoryId === fId);
      for (const day of DAYS) {
        for (let s = 1; s <= count; s++) {
          const set = poolFor(fId, `${day}-${s}`);
          for (const w of active) {
            const fs = fixedShiftForWeek(w, weekStart);
            if (fs && Number(fs) !== s) continue;
            set.add(w.id);
          }
        }
      }
    }
  }
  // availability-based pools
  // «у запас» (квоти доступності, #39): теж кандидат, але після звичайних — waitlistKeys «фабрика|день-зміна|працівник»
  const waitlistKeys = new Set<string>();
  for (const av of allAvailability) {
    const worker = (av.workerId != null ? workerById.get(av.workerId) : undefined) ?? findWorkerByName(av.fullNameRaw);
    if (!worker || !worker.factoryId) continue;
    if (factorySettings.get(worker.factoryId)?.usesAvailability === false) continue; // manual factory ignores availability
    poolFor(worker.factoryId, `${av.dayOfWeek}-${av.shift}`).add(worker.id);
    if (av.waitlist) waitlistKeys.add(`${worker.factoryId}|${av.dayOfWeek}-${av.shift}|${worker.id}`);
  }

  let totalAssigned = 0;
  // Planned entries — batch-inserted inside the final transaction (weekId added there).
  const pending: { workerId: number; factoryId: number; dayOfWeek: DayOfWeek; shift: Shift }[] = [];

  // Process orders day by day, shift by shift — pool is resolved per factory order
  for (const day of DAYS) {
    for (const shift of ["1", "2", "3", "4", "5", "6"] as Shift[]) {
      // Never (re)generate a slot whose shift has already started — it's locked/worked.
      if (slotLocked(day, shift)) continue;
      const dayOrders = allOrders.filter(o => o.day === day && o.shift === shift && o.needed > 0);
      if (dayOrders.length === 0) continue;

      for (const order of dayOrders) {
        if (order.needed === 0) continue;
        // augment: a cell that already has people is left exactly as it is
        if (augment && existingCells.has(`${order.factoryId}-${day}-${shift}`)) continue;

        // Split the order into requirement lines. No breakdown → one generic line for the
        // whole headcount. Process most-specific lines first (position, then gender) so
        // specialists are reserved for their slots before generic lines take "anyone".
        const lines: OrderRequirement[] = (order.requirements ?? []).length
          ? [...order.requirements!]
          : [{ positionId: null, gender: "any", count: order.needed }];
        const specificity = (l: OrderRequirement) => (l.positionId != null ? 2 : 0) + (l.gender !== "any" ? 1 : 0);
        lines.sort((a, b) => specificity(b) - specificity(a));

        const usedThisShift = new Set<number>(); // a worker fills at most one line in this shift
        let assignedHere = 0;

        for (const line of lines) {
          if (line.count <= 0) continue;
          const candidates = [...(availByFactory.get(order.factoryId)?.get(`${day}-${shift}`) ?? [])]
            .filter(wid => {
              if (usedThisShift.has(wid)) return false;
              if (isAbsent(wid, day, shift)) return false; // reported absent (shift or whole day)
              if (isGone(wid, order.factoryId, day)) return false; // виповідзення настало
              const days = workerDaysAssigned.get(wid);
              if (!days) return false;
              if (days.size >= 6) return false;            // max 6 days
              if (workerDayShifts.has(`${wid}-${day}`)) return false; // no 2 shifts same day
              const w = workerById.get(wid);
              if (line.positionId != null && resolvePositionId(w?.positionId, posByWorker.get(wid), order.factoryId) !== line.positionId) return false; // role must match (посада на ЦІЙ фабриці)
              if (line.gender !== "any" && w?.gender !== line.gender) return false;            // gender split
              return true;
            })
            // Prefer keeping someone on the shift they're already on this week (continuity),
            // then fairness (fewest days assigned so far).
            .sort((a, b) => {
              // звичайна доступність перед «у запас» (#39)
              const wa = waitlistKeys.has(`${order.factoryId}|${day}-${shift}|${a}`) ? 1 : 0, wb = waitlistKeys.has(`${order.factoryId}|${day}-${shift}|${b}`) ? 1 : 0;
              if (wa !== wb) return wa - wb;
              const ca = workerWeekShift.has(a) ? (workerWeekShift.get(a) === shift ? 0 : 2) : 1;
              const cb = workerWeekShift.has(b) ? (workerWeekShift.get(b) === shift ? 0 : 2) : 1;
              if (ca !== cb) return ca - cb;
              return (workerDaysAssigned.get(a)?.size ?? 0) - (workerDaysAssigned.get(b)?.size ?? 0);
            });

          const toAssign = candidates.slice(0, line.count);
          for (const workerId of toAssign) {
            pending.push({ workerId, factoryId: order.factoryId, dayOfWeek: day, shift });
            workerDaysAssigned.get(workerId)!.add(day);
            workerDayShifts.set(`${workerId}-${day}`, shift);
            if (!workerWeekShift.has(workerId)) workerWeekShift.set(workerId, shift);
            usedThisShift.add(workerId);
            assignedHere++;
            totalAssigned++;
          }
        }

        if (assignedHere < order.needed) {
          shortages.push({
            factoryName: order.factoryName ?? "Unknown",
            day, shift,
            needed: order.needed,
            available: assignedHere,
            shortage: order.needed - assignedHere,
          });
        }
      }
    }
  }

  // ── "all" mode: release EVERYONE (no orders) ───────────────────────────────────
  // Bound (fixedShift) workers go to their shift; the rest are spread to keep shifts as
  // even as possible. Absences are respected. Generates the standard Mon–Sat week.
  const ALL_DAYS: DayOfWeek[] = ["mon", "tue", "wed", "thu", "fri", "sat"];
  const allModeFactories = factoryRows.filter(f =>
    f.genMode === "all" && (factoryId == null || f.id === factoryId));
  for (const fac of allModeFactories) {
    const count = Math.min(6, Math.max(1, fac.shiftCount ?? 3));
    const active = allWorkers.filter(w => w.factoryId === fac.id);
    // закріплена зміна ЦЬОГО тижня (0 = гнучкий); чергування — lib/fixedShift.ts
    const boundShift = (w: typeof active[number]) => { const s = fixedShiftForWeek(w, weekStart); return s ? Number(s) : 0; };
    for (const day of ALL_DAYS) {
      // current load per shift (1-based), seeded from already-locked/worked entries
      const load = Array.from({ length: count }, () => 0);
      for (const e of lockedEntries) {
        if (e.dayOfWeek === day) { const i = Number(e.shift) - 1; if (i >= 0 && i < count) load[i]!++; }
      }

      // 1) bound workers → their fixed shift
      for (const w of active) {
        if (workerDayShifts.has(`${w.id}-${day}`)) continue;       // already placed today
        if ((workerDaysAssigned.get(w.id)?.size ?? 0) >= 6) continue;
        const fs = boundShift(w);
        if (!fs || fs < 1 || fs > count) continue;                 // unbound — handled below
        const shift = String(fs) as Shift;
        if (slotLocked(day, shift)) continue;
        if (isAbsent(w.id, day, shift)) continue;    // absent that shift or whole day
        if (isGone(w.id, fac.id, day)) continue;     // виповідзення настало
        pending.push({ workerId: w.id, factoryId: fac.id, dayOfWeek: day, shift });
        load[fs - 1]!++;
        workerDaysAssigned.get(w.id)!.add(day);
        workerDayShifts.set(`${w.id}-${day}`, shift);
        if (!workerWeekShift.has(w.id)) workerWeekShift.set(w.id, shift);
        totalAssigned++;
      }
      // 2) unbound workers → the least-loaded shift they're not absent for (prefer continuity)
      const unbound = active.filter(w =>
        !(boundShift(w) >= 1 && boundShift(w) <= count) &&
        !workerDayShifts.has(`${w.id}-${day}`) &&
        (workerDaysAssigned.get(w.id)?.size ?? 0) < 6);
      for (const w of unbound) {
        if (isGone(w.id, fac.id, day)) continue;     // виповідзення настало
        // candidate shifts: not locked, not absent
        const opts = Array.from({ length: count }, (_, i) => i)
          .filter(i => !slotLocked(day, String(i + 1) as Shift) && !isAbsent(w.id, day, String(i + 1)));
        if (!opts.length) continue;
        const minLoad = Math.min(...opts.map(i => load[i]!));
        const wk = workerWeekShift.get(w.id);
        const wkIdx = wk ? Number(wk) - 1 : -1;
        // keep them on their week shift if it's still among the lightest (±0); else the lightest
        let pick = (wkIdx >= 0 && opts.includes(wkIdx) && load[wkIdx]! <= minLoad) ? wkIdx
          : opts.find(i => load[i]! === minLoad)!;
        const shift = String(pick + 1) as Shift;
        pending.push({ workerId: w.id, factoryId: fac.id, dayOfWeek: day, shift });
        load[pick]!++;
        workerDaysAssigned.get(w.id)!.add(day);
        workerDayShifts.set(`${w.id}-${day}`, shift);
        if (!workerWeekShift.has(w.id)) workerWeekShift.set(w.id, shift);
        totalAssigned++;
      }
    }
  }

  // Разові зміни тижня: запис у клітинку з override часу отримує hoursOverride =
  // фактична тривалість (інакше облік годин візьме конфіг фабрики / дефолтні 8).
  const ovMap = await loadWeekShiftOverrides(weekStart, factoryId);

  // Apply the plan atomically: reuse/create the week row, wipe replaced entries,
  // batch-insert the new ones. Nothing is written if any step fails.
  const weekId = await db.transaction(async (tx) => {
    let wid: number;
    if (factoryId || augment) {
      if (existingWeek) {
        wid = existingWeek.id;
      } else {
        const [w] = await tx.insert(scheduleWeeksTable).values({ weekStart, status: "draft" }).returning();
        wid = w!.id;
      }
      if (entryIdsToDelete.length) {
        await tx.delete(scheduleEntriesTable).where(inArray(scheduleEntriesTable.id, entryIdsToDelete));
      }
    } else {
      if (draftToReuse != null) {
        await tx.delete(scheduleEntriesTable).where(eq(scheduleEntriesTable.weekId, draftToReuse));
        wid = draftToReuse;
      } else {
        const [w] = await tx.insert(scheduleWeeksTable).values({ weekStart, status: "draft" }).returning();
        wid = w!.id;
      }
    }
    if (pending.length) {
      await tx.insert(scheduleEntriesTable).values(
        pending.map(p => {
          const ov = overrideFor(ovMap, p.factoryId, weekStart, p.dayOfWeek, p.shift);
          return { ...p, weekId: wid, status: "scheduled" as const, hoursOverride: ov ? shiftDurationHours(ov.start, ov.end) : null };
        }),
      );
    }
    return wid;
  });

  return { weekId, totalAssigned, shortages, warnings };
}

// Add a manual worker to a schedule entry
export async function addManualEntry(weekId: number, workerId: number, factoryId: number, day: DayOfWeek, shift: Shift) {
  await db.insert(scheduleEntriesTable).values({
    weekId, workerId, factoryId, dayOfWeek: day, shift, status: "scheduled",
  });
}

export function formatWeekStart(weekStart: string): string {
  const d = new Date(weekStart + "T00:00:00");
  const end = new Date(d);
  end.setDate(d.getDate() + 6);
  const fmt = (date: Date) => date.toLocaleDateString("uk-UA", { day: "numeric", month: "numeric" });
  return `${fmt(d)} – ${fmt(end)}`;
}

// Local YYYY-MM-DD (never UTC — avoids off-by-one near midnight / across timezones)
function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function getNextMonday(): string {
  const today = nowWarsaw();
  const day = today.getDay();
  const diff = day === 0 ? 1 : 8 - day;
  const next = new Date(today);
  next.setDate(today.getDate() + diff);
  return ymd(next);
}

export function getCurrentMonday(): string {
  const today = nowWarsaw();
  const day = today.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const mon = new Date(today);
  mon.setDate(today.getDate() + diff);
  return ymd(mon);
}
