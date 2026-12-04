// Переведення працівника на іншу фабрику (зголошення #58/#63/#55, 04.12.2026) — одна дія замість трьох
// ручних («додати фабрику» + «виповідзення по фабриці» + «змінити основну»). Перший день на новій
// фабриці = `date`, останній на старій = день перед ним.
// Що робить: нова фабрика стає рядком worker_factories з valid_from = date (фірма — фірма фабрики,
// для мультифірмової — вибрана), журнал `factoryAdded` + `transfer` (стара → нова, effective_date = date).
// Стара фабрика закінчується звичайним endWorkerAtFactory (умови закриваються датою, нерозісланий графік
// після дати — геть, документи звільнення по фабриці — задачею): одразу, якщо останній день уже настав,
// інакше — плановим виповідзенням по фабриці (крон 00:10 у останній день). Журнал `transfer` — маркер
// для endWorkerAtFactory: основною стає саме нова фабрика, а ZWUA по фірмі, в якій людина лишається,
// не створюється. Нову умову ця дія НЕ генерує — веб одразу відкриває модалку генерації на нову фабрику.
import { db, workersTable, workerChangesTable, workerFactoriesTable, factoriesTable, companiesTable } from "@workspace/db";
import type { Worker } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { addDaysStr } from "../lib/dates";
import { logger } from "../lib/logger";
import { endWorkerAtFactory, liveFactoriesOf, setTerminationDate } from "./workerFire";

const warsawToday = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export type TransferOpts = { workerId: number; fromFactoryId: number; toFactoryId: number; companyId?: number | null; date: string; adminId: number | null };
export type TransferResult =
  | { ok: true; worker: Worker; planned: boolean; date: string; lastDay: string; toFactoryId: number; companyId: number | null; closedContracts: number; removedEntries: number }
  | { ok: false; error: string };

// Один процес — один замок на працівника: подвійний клік / двоє адмінів одночасно не роблять два переведення
// (між перевіркою «вже на цій фабриці» і записом є await-и). Кілька залежних записів без транзакції, тож
// невдале закінчення старої фабрики відкочує додану нову й рядки журналу (ревʼю codex/agy 04.12.2026).
const inFlight = new Set<number>();
export async function transferWorker(opts: TransferOpts): Promise<TransferResult> {
  if (inFlight.has(opts.workerId)) return { ok: false, error: "Переведення цього працівника вже виконується — оновіть сторінку" };
  inFlight.add(opts.workerId);
  try { return await doTransfer(opts); } finally { inFlight.delete(opts.workerId); }
}

async function doTransfer(opts: TransferOpts): Promise<TransferResult> {
  if (!isDate(opts.date)) return { ok: false, error: "Дата переведення — формат YYYY-MM-DD" };
  if (opts.fromFactoryId === opts.toFactoryId) return { ok: false, error: "Виберіть іншу фабрику" };
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, opts.workerId));
  if (!w) return { ok: false, error: "Працівника не знайдено" };
  if (!w.isActive) return { ok: false, error: "Профіль неактивний" };
  const today = warsawToday();
  const lastDay = addDaysStr(opts.date, -1);
  // розумні межі: не далі року назад/вперед (одрук у році закрив би умову «десять років тому»)
  if (opts.date < addDaysStr(today, -366) || opts.date > addDaysStr(today, 366)) return { ok: false, error: "Дата переведення надто далека від сьогодні" };
  const live = await liveFactoriesOf(w, lastDay);
  if (!live.some(f => f.factoryId === opts.fromFactoryId)) return { ok: false, error: "Працівник не працює на цій фабриці" };
  if (live.some(f => f.factoryId === opts.toFactoryId)) return { ok: false, error: "Працівник уже працює на цій фабриці — стару приберіть виповідзенням по фабриці" };
  const [to] = await db.select({ id: factoriesTable.id, companyId: factoriesTable.companyId, multiFirm: factoriesTable.multiFirm }).from(factoriesTable).where(eq(factoriesTable.id, opts.toFactoryId));
  if (!to) return { ok: false, error: "Фабрику не знайдено" };
  let rowCompanyId: number | null = null; // worker_factories.company_id — лише для мультифірмової
  if (to.multiFirm) {
    if (opts.companyId == null || !Number.isInteger(opts.companyId)) return { ok: false, error: "Мультифірмова фабрика — вкажіть, яка наша фірма є роботодавцем на ній" };
    const [co] = await db.select({ id: companiesTable.id }).from(companiesTable).where(eq(companiesTable.id, opts.companyId));
    if (!co) return { ok: false, error: "Фірму не знайдено" };
    rowCompanyId = co.id;
  }
  const planned = lastDay > today;
  // у профілі один слот виповідзення, і планове переведення займає його під стару фабрику. Будь-яке вже
  // заплановане виповідзення (вкл. попереднє планове переведення з цієї ж фабрики) — спершу зняти: інакше
  // друге переведення лишило б людину ще й на фабриці першого
  if (w.terminationDate) return { ok: false, error: "У профілі вже є заплановане виповідзення (або переведення) — спершу зніміть його" };

  const note = `переведення ${opts.date}`;
  const [prevRow] = await db.select().from(workerFactoriesTable).where(and(eq(workerFactoriesTable.workerId, w.id), eq(workerFactoriesTable.factoryId, to.id)));
  await db.insert(workerFactoriesTable).values({ workerId: w.id, factoryId: to.id, companyId: rowCompanyId, validFrom: opts.date, validTo: null, note })
    .onConflictDoUpdate({ target: [workerFactoriesTable.workerId, workerFactoriesTable.factoryId], set: { companyId: rowCompanyId, validFrom: opts.date, validTo: null, note } });
  let journalIds: number[] = [];
  // стару фабрику закінчити не вдалось → прибрати щойно додане (інакше повтор упирається в «вже працює на цій фабриці»)
  const rollback = async () => {
    if (journalIds.length) await db.delete(workerChangesTable).where(inArray(workerChangesTable.id, journalIds)).catch(() => {});
    if (prevRow) await db.update(workerFactoriesTable).set({ companyId: prevRow.companyId, validFrom: prevRow.validFrom, validTo: prevRow.validTo, note: prevRow.note }).where(eq(workerFactoriesTable.id, prevRow.id)).catch(() => {});
    else await db.delete(workerFactoriesTable).where(and(eq(workerFactoriesTable.workerId, w.id), eq(workerFactoriesTable.factoryId, to.id))).catch(() => {});
  };
  try {
    journalIds = (await db.insert(workerChangesTable).values([
      { workerId: w.id, field: "factoryAdded", oldValue: null, newValue: String(to.id), effectiveDate: opts.date, adminId: opts.adminId },
      { workerId: w.id, field: "transfer", oldValue: String(opts.fromFactoryId), newValue: String(to.id), effectiveDate: opts.date, adminId: opts.adminId },
    ]).returning({ id: workerChangesTable.id })).map(r => r.id);
  } catch (err) { await rollback(); throw err; }

  let worker: Worker = w, closedContracts = 0, removedEntries = 0;
  if (planned) {
    const r = await setTerminationDate(w.id, lastDay, opts.adminId, opts.fromFactoryId).catch(async err => { await rollback(); throw err; });
    if (!r.ok) { await rollback(); return r; }
    worker = r.worker;
    await import("./documentEvents").then(m => m.workerLegalityChanged(w.id)).catch(() => {});
  } else {
    const r = await endWorkerAtFactory({ workerId: w.id, factoryId: opts.fromFactoryId, date: lastDay, adminId: opts.adminId, source: "web" }).catch(async err => { await rollback(); throw err; });
    if (!r.ok) { await rollback(); return r; }
    worker = r.worker; closedContracts = r.closedContracts; removedEntries = r.removedEntries;
  }
  logger.info({ workerId: w.id, from: opts.fromFactoryId, to: to.id, date: opts.date, planned, adminId: opts.adminId }, "worker transferred to another factory");
  return { ok: true, worker, planned, date: opts.date, lastDay, toFactoryId: to.id, companyId: rowCompanyId ?? to.companyId ?? null, closedContracts, removedEntries };
}
