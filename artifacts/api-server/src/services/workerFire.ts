// Звільнення працівника — ЄДИНА точка (веб POST /workers/:id/fire, бот «🔥 Звільнити
// працівника», крон виповідзення). Дзеркало workerRehire.ts (відновлення).
// Що робить: is_active=false/status=fired/fired_at, знімає termination_date, журнал
// worker_changes (field=fired, effective_date = дата звільнення), закриває чинні умови
// датою звільнення (date_to), прибирає НЕРОЗІСЛАНІ записи графіку після дати (розіслані
// й явки не чіпає — сводна позначає години після fired_at як «не оформлений»), запускає
// шаблони задач «при звільненні» і ланцюжок звільнення (документ → затвердження → ZUS).
// Виповідзення: workers.termination_date (запланована дата звільнення) — крон 00:10
// fireDueTerminations() звільняє всіх, у кого дата настала. З 11.09.2026 виповідзення може
// бути ПО ФАБРИЦІ (workers.termination_factory_id): людина йде з однієї фабрики/фірми, а на
// решті лишається активною — endWorkerAtFactory() нижче (умови/графік/документи лише цієї фабрики).
import { db, workersTable, workerChangesTable, contractsTable, scheduleEntriesTable, scheduleWeeksTable, workerFactoriesTable, factoriesTable } from "@workspace/db";
import type { Worker } from "@workspace/db";
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { entryDateStr, addDaysStr } from "../lib/dates";
import { logger } from "../lib/logger";

const warsawToday = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export type FireOpts = {
  workerId: number;
  date?: string | null;          // YYYY-MM-DD, дозволено минулим числом; без дати — сьогодні
  adminId: number | null;        // хто звільнив (журнал); null = крон
  source: "web" | "bot" | "cron" | "hours";
  note?: string | null;          // нотатка до звільнення → журнал `fireNote` (зголошення #50)
  // «Не приступив до роботи» (#50): людина оформилась, але не вийшла жодного дня. Умови цього найму
  // АНУЛЮЮТЬСЯ (cancelled), а не закриваються датою; задачі «зголосити до ZUS» скасовуються; документи
  // звільнення (zaświadczenie / wypowiedzenie) не створюються; ZWUA — лише якщо людину вже зголосили.
  notStarted?: boolean;
};
export type FireResult =
  | { ok: true; worker: Worker; removedEntries: number; closedContracts: number; annulledContracts?: number; cancelledHireTasks?: number; zwuaNeeded?: boolean }
  | { ok: false; error: string };

const NOT_STARTED_LIVE = ["draft", "pending_approval", "approved", "sent", "viewed", "worker_signed", "signed"];

// Підтверджена робота в межах поточного найму (після останнього повернення): явка present або день >0 год
// у файлі фабрики. Розіслана минула зміна без відмітки — ще не факт (людина могла не прийти).
async function confirmedWorkDate(workerId: number): Promise<string | null> {
  const { restoredSince } = await import("./firstWorkDate");
  const { factoryHoursTable } = await import("@workspace/db");
  const floor = (await restoredSince([workerId])).get(workerId) ?? null;
  let min: string | null = null;
  const take = (d: string) => { if (floor && d < floor) return; if (!min || d < min) min = d; };
  const present = await db.select({ day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
    .from(scheduleEntriesTable).innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(eq(scheduleEntriesTable.workerId, workerId), eq(scheduleEntriesTable.status, "present")));
  for (const r of present) take(entryDateStr(String(r.weekStart), r.day));
  const hours = await db.select({ days: factoryHoursTable.days }).from(factoryHoursTable).where(eq(factoryHoursTable.workerId, workerId));
  for (const h of hours) for (const [d, v] of Object.entries((h.days ?? {}) as Record<string, number | Record<string, number>>)) {
    const sum = typeof v === "object" && v ? Object.values(v).reduce((a, x) => a + (Number(x) || 0), 0) : Number(v);
    if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(d) && sum > 0) take(d);
  }
  return min;
}

// Дата звільнення ВЖЕ звільненого (22.10.2026, власник: «останній робочий день — це і є день
// звільнення»; раніше дату можна було задати лише в момент звільнення — Okafor звільнили
// «сьогодні» 21.08, а реально останній день 13.08). Правиться запис журналу `fired` (його
// effective_date читає календар), fired_at і умови, закриті ЦИМ звільненням (date_to = стара дата).
// Подія — рядок журналу `fireDate` (було → стало) в «Історії змін».
export type FireDateResult = { ok: true; from: string | null; to: string; contracts: number; zwuaTasks: number; docsRegenerated: number; staleDocs: { contractId: number; kind: string; status: string }[] } | { ok: false; error: string };
export async function changeFireDate(workerId: number, date: string, adminId: number | null): Promise<FireDateResult> {
  if (!isDate(date)) return { ok: false, error: "Невірна дата" };
  if (date > warsawToday()) return { ok: false, error: "Дата звільнення не може бути в майбутньому" };
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return { ok: false, error: "Працівника не знайдено" };
  if (w.isActive || w.status !== "fired") return { ok: false, error: "Працівник не звільнений — дату ставить «Звільнити» або «Виповідзення»" };
  const [fj] = await db.select().from(workerChangesTable)
    .where(and(eq(workerChangesTable.workerId, workerId), eq(workerChangesTable.field, "fired"))).orderBy(desc(workerChangesTable.id)).limit(1);
  const from = fj?.effectiveDate ? String(fj.effectiveDate) : (w.firedAt ? w.firedAt.toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }) : null);
  // та сама дата — основне вже на місці, але похідне (ZWUA, документи) дооновлюємо: попередній виклик
  // міг упасти на ньому, і повтор з тією ж датою інакше нічого б не виправив (ревʼю codex 05.11.2026)
  if (from === date) {
    const { eventContractIds } = await import("./contractEndDocs");
    const same = await db.select({ id: contractsTable.id }).from(contractsTable).where(and(eq(contractsTable.workerId, workerId), eq(contractsTable.status, "signed"), eq(contractsTable.dateTo, date)));
    const ev = await eventContractIds(same.map(c => c.id));
    const d = await refreshFireDateDerived({ id: w.id, fullName: w.fullName }, same.map(c => c.id).filter(id => !ev.has(id)), date, adminId);
    return { ok: true, from, to: date, contracts: 0, ...d };
  }
  if (fj) await db.update(workerChangesTable).set({ effectiveDate: date }).where(eq(workerChangesTable.id, fj.id));
  else await db.insert(workerChangesTable).values({ workerId, field: "fired", oldValue: "active", newValue: "fired", effectiveDate: date, adminId });
  await db.update(workersTable).set({ firedAt: new Date(`${date}T12:00:00`) }).where(eq(workersTable.id, workerId));
  // умови, які закрило саме звільнення (date_to = стара дата), — на нову дату. Подієві документи
  // (zaświadczenie/wypowiedzenie — теж рядки contracts зі статусом signed) сюди НЕ входять: їхній
  // PDF несе стару дату, тож і поле лишається чесним; ними займається refreshTerminationDocs
  let moved: { id: number }[] = [];
  if (from) {
    const { eventContractIds } = await import("./contractEndDocs");
    const cand = await db.select({ id: contractsTable.id }).from(contractsTable)
      .where(and(eq(contractsTable.workerId, workerId), eq(contractsTable.status, "signed"), eq(contractsTable.dateTo, from)));
    const ev = await eventContractIds(cand.map(c => c.id));
    const ids = cand.map(c => c.id).filter(id => !ev.has(id));
    if (ids.length) moved = await db.update(contractsTable).set({ dateTo: date, updatedAt: new Date() }).where(inArray(contractsTable.id, ids)).returning({ id: contractsTable.id });
  }
  // той самий інваріант, що й у fireWorker: нерозіслані записи графіку після (нової) дати — геть (ревʼю codex 29.10.2026)
  const future = await db.select({ id: scheduleEntriesTable.id, day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
    .from(scheduleEntriesTable).innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(eq(scheduleEntriesTable.workerId, workerId), eq(scheduleEntriesTable.status, "scheduled"), isNull(scheduleEntriesTable.sentAt), sql`${scheduleWeeksTable.weekStart} >= ${date}::date - interval '6 days'`));
  const toRemove = future.filter(e => entryDateStr(String(e.weekStart), e.day) > date).map(e => e.id);
  if (toRemove.length) await db.delete(scheduleEntriesTable).where(inArray(scheduleEntriesTable.id, toRemove));
  await db.insert(workerChangesTable).values({ workerId, field: "fireDate", oldValue: from, newValue: date, effectiveDate: date, adminId })
    .catch(err => logger.error({ err }, "worker change journal failed"));
  try { const { workerLegalityChanged } = await import("./documentEvents"); await workerLegalityChanged(workerId); }
  catch (e) { logger.warn({ err: String(e), workerId }, "fire date: legality recompute failed"); }
  // похідне від дати звільнення (05.11.2026: раніше лишалось зі старою датою): задачі ZWUA — опис
  // «дата звільнення / виреєстрування = +1 день» і строк; документи звільнення умов, закритих цим
  // звільненням, — ще не надіслані перегенеровуються, надіслані/підписані повертаються списком
  const d = await refreshFireDateDerived({ id: w.id, fullName: w.fullName }, moved.map(c => c.id), date, adminId);
  logger.info({ workerId, from, to: date, contracts: moved.length, zwuaTasks: d.zwuaTasks, docsRegenerated: d.docsRegenerated, staleDocs: d.staleDocs.length, adminId }, "fire date changed");
  return { ok: true, from, to: date, contracts: moved.length, ...d };
}

type FireDateDerived = { zwuaTasks: number; docsRegenerated: number; staleDocs: { contractId: number; kind: string; status: string }[] };
// Ідемпотентно: задача ZWUA з уже правильною датою і документ з уже правильною датою пропускаються.
async function refreshFireDateDerived(worker: { id: number; fullName: string }, contractIds: number[], date: string, adminId: number | null): Promise<FireDateDerived> {
  const out: FireDateDerived = { zwuaTasks: 0, docsRegenerated: 0, staleDocs: [] };
  try {
    const { refreshZwuaTasks } = await import("./terminationFlow");
    out.zwuaTasks = await refreshZwuaTasks(worker.id, date);
    await (await import("./permitEnd")).refreshPermitEndTasks(worker.id, date);
  } catch (e) { logger.warn({ err: String(e), workerId: worker.id }, "fire date: zwua tasks refresh failed"); }
  try {
    const { refreshTerminationDocs } = await import("./contractEndDocs");
    const r = await refreshTerminationDocs(worker, contractIds, date, adminId);
    out.docsRegenerated = r.regenerated; out.staleDocs = r.stale;
  } catch (e) { logger.warn({ err: String(e), workerId: worker.id }, "fire date: termination docs refresh failed"); }
  return out;
}

export async function fireWorker(opts: FireOpts): Promise<FireResult> {
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, opts.workerId));
  if (!w) return { ok: false, error: "Працівника не знайдено" };
  if (!w.isActive) return { ok: false, error: "Профіль уже неактивний" };
  const fireDate = isDate(opts.date) ? opts.date : warsawToday();
  const firedAt = new Date(`${fireDate}T12:00:00`);
  const note = typeof opts.note === "string" ? opts.note.trim().slice(0, 500) : "";
  const notStarted = !!opts.notStarted;
  if (notStarted) {
    if (!note) return { ok: false, error: "Для «не приступив» потрібна нотатка — що сталося" };
    const worked = await confirmedWorkDate(w.id);
    if (worked) return { ok: false, error: `У людини є підтверджена робота (перший день ${worked}) — «не приступив» не підходить, звільніть звичайним способом` };
  }

  const [fired] = await db.update(workersTable)
    // не приступив → «перший робочий день» (міг стати з розісланої, але невідпрацьованої зміни) знімається:
    // від нього рахуються обовʼязки роботодавця (powiadomienie), яких тут не виникло
    .set({ isActive: false, status: "fired", firedAt, terminationDate: null, terminationFactoryId: null, ...(notStarted ? { firstWorkDate: null } : {}) })
    .where(eq(workersTable.id, w.id)).returning();
  await db.insert(workerChangesTable).values({
    workerId: w.id, field: "fired", oldValue: "active", newValue: "fired", effectiveDate: fireDate, adminId: opts.adminId,
  }).catch(err => logger.error({ err }, "worker change journal failed"));
  if (note || notStarted) await db.insert(workerChangesTable).values({
    workerId: w.id, field: "fireNote", oldValue: notStarted ? "notStarted" : null, newValue: note || null, effectiveDate: fireDate, adminId: opts.adminId,
  }).catch(err => logger.error({ err }, "worker change journal failed"));

  if (notStarted) return fireNotStarted(fired!, fireDate, note, opts);

  // чинні умови закриваються датою звільнення (date_to порожнє або пізніше за дату) — саме вони
  // «раніше кінця» → wypowiedzenie від працівника (terminationFlow → contractEndDocs)
  // _closedByFire / _dateToBeforeFire — щоб «звільнили помилково» (workerRehire, зголошення #19) могло
  // повернути умові її справжній кінець, а не лишити її закритою датою звільнення
  const closed = await db.update(contractsTable)
    .set({
      dateTo: fireDate, updatedAt: new Date(),
      data: sql`coalesce(${contractsTable.data}, '{}'::jsonb) || jsonb_build_object('_closedByFire', ${fireDate}::text, '_dateToBeforeFire', ${contractsTable.dateTo}::text)`,
    })
    .where(and(eq(contractsTable.workerId, w.id), eq(contractsTable.status, "signed"), or(isNull(contractsTable.dateTo), gt(contractsTable.dateTo, fireDate))))
    .returning({ id: contractsTable.id });

  // нерозіслані записи графіку після дати звільнення — геть (розіслані/явки лишаються)
  const future = await db.select({ id: scheduleEntriesTable.id, day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
    .from(scheduleEntriesTable).innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(eq(scheduleEntriesTable.workerId, w.id), eq(scheduleEntriesTable.status, "scheduled"), isNull(scheduleEntriesTable.sentAt), sql`${scheduleWeeksTable.weekStart} >= ${fireDate}::date - interval '6 days'`));
  const toRemove = future.filter(e => entryDateStr(String(e.weekStart), e.day) > fireDate).map(e => e.id);
  if (toRemove.length) await db.delete(scheduleEntriesTable).where(inArray(scheduleEntriesTable.id, toRemove));

  // шаблони «при звільненні» + ланцюжок звільнення (best-effort, не блокує відповідь)
  import("./tasks").then(m => m.workerTrigger("worker_fired", fired!)).catch(() => {});
  import("./terminationFlow").then(m => m.startTerminationFlow(fired!, fireDate, opts.adminId, closed.map(c => c.id))).catch(err => logger.warn({ err: String(err), workerId: w.id }, "termination flow failed"));
  logger.info({ workerId: w.id, fireDate, source: opts.source, adminId: opts.adminId, removedEntries: toRemove.length, closedContracts: closed.length }, "worker fired");
  return { ok: true, worker: fired!, removedEntries: toRemove.length, closedContracts: closed.length };
}

// Хвіст звільнення «не приступив» (#50): анулювати умови цього найму, прибрати нерозісланий графік, скасувати
// задачі «зголосити до ZUS»; ZWUA — лише якщо зголошення вже внесене (тоді людину треба виреєструвати).
async function fireNotStarted(fired: Worker, fireDate: string, note: string, opts: FireOpts): Promise<FireResult> {
  const { tasksTable } = await import("@workspace/db");
  const { restoredSince } = await import("./firstWorkDate");
  const floor = (await restoredSince([fired.id])).get(fired.id) ?? null; // умови попереднього найму не чіпаємо
  const annulled = await db.update(contractsTable)
    .set({
      status: "cancelled", declineReason: `не приступив до роботи: ${note}`, updatedAt: new Date(),
      data: sql`coalesce(${contractsTable.data}, '{}'::jsonb) || jsonb_build_object('_annulledNotStarted', ${fireDate}::text, '_statusBeforeAnnul', ${contractsTable.status}::text)`,
    })
    .where(and(eq(contractsTable.workerId, fired.id), inArray(contractsTable.status, NOT_STARTED_LIVE),
      or(isNull(contractsTable.dateTo), sql`${contractsTable.dateTo} >= ${fireDate}::date`),
      // ДУЖКИ обовʼязкові: and() drizzle не бере сирий sql у дужки, і «… or …» без них розірвав би весь WHERE
      // (зачепив би умови ІНШИХ працівників) — ревʼю codex/agy 04.12.2026
      floor ? sql`(coalesce(${contractsTable.generatedAt}, ${contractsTable.signedAt}) is null or coalesce(${contractsTable.generatedAt}, ${contractsTable.signedAt}) >= ${floor}::date)` : undefined))
    .returning({ id: contractsTable.id });

  const future = await db.select({ id: scheduleEntriesTable.id, day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
    .from(scheduleEntriesTable).innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(eq(scheduleEntriesTable.workerId, fired.id), eq(scheduleEntriesTable.status, "scheduled"), isNull(scheduleEntriesTable.sentAt), sql`${scheduleWeeksTable.weekStart} >= ${fireDate}::date - interval '6 days'`));
  const toRemove = future.filter(e => entryDateStr(String(e.weekStart), e.day) > fireDate).map(e => e.id);
  if (toRemove.length) await db.delete(scheduleEntriesTable).where(inArray(scheduleEntriesTable.id, toRemove));

  // задачі «зголосити нового працівника» — зголошувати нікого; ключ звільняємо суфіксом (source_key unique)
  const hire = await db.update(tasksTable)
    .set({ status: "cancelled", completedAt: new Date(), completedById: opts.adminId, resolutionNote: `не приступив до роботи: ${note}`, sourceKey: sql`${tasksTable.sourceKey} || ':ns:' || ${tasksTable.id}::text`, updatedAt: new Date() })
    .where(and(eq(tasksTable.workerId, fired.id), eq(tasksTable.source, "auto:hire_zus"), inArray(tasksTable.status, ["open", "in_progress", "review"])))
    .returning({ id: tasksTable.id });

  // уже зголошений до ZUS (є чинне зголошення) → виреєструвати все одно треба
  let zwuaNeeded = false;
  try {
    const { loadZusPairs, openRegistrations } = await import("./zusPairs");
    const open = openRegistrations(await loadZusPairs(fired.id), null);
    if (open.length) {
      zwuaNeeded = true;
      const { startZwuaOnly } = await import("./terminationFlow");
      await startZwuaOnly(fired, fireDate, opts.adminId, [...new Set(open.map(r => r.companyId))]);
    }
  } catch (err) { logger.warn({ err: String(err), workerId: fired.id }, "not-started ZWUA check failed"); }
  // oświadczenie / zezwolenie на людину, яка не приступила, — анулювати (niepodjęcie pracy)
  import("./permitEnd").then(m => m.startPermitEndTasks(fired, fireDate, opts.adminId, { notStarted: true })).catch(err => logger.warn({ err: String(err), workerId: fired.id }, "not-started permit end tasks failed"));

  import("./tasks").then(m => m.workerTrigger("worker_fired", fired)).catch(() => {});
  import("./documentEvents").then(m => m.workerLegalityChanged(fired.id)).catch(() => {});
  logger.info({ workerId: fired.id, fireDate, source: opts.source, adminId: opts.adminId, annulled: annulled.length, hireTasks: hire.length, zwuaNeeded }, "worker fired — not started");
  return { ok: true, worker: fired, removedEntries: toRemove.length, closedContracts: 0, annulledContracts: annulled.length, cancelledHireTasks: hire.length, zwuaNeeded };
}

// Фабрики, де людина працює станом на дату: основна (workers.factory_id) + додаткові
// (worker_factories без valid_to або з valid_to після дати; ще не почата теж рахується).
export type LiveFactory = { factoryId: number; primary: boolean; rowId: number | null; companyId: number | null; validFrom: string | null; validTo: string | null };
export async function liveFactoriesOf(w: Pick<Worker, "id" | "factoryId">, date: string): Promise<LiveFactory[]> {
  const out: LiveFactory[] = [];
  if (w.factoryId != null) out.push({ factoryId: w.factoryId, primary: true, rowId: null, companyId: null, validFrom: null, validTo: null });
  const rows = await db.select({ id: workerFactoriesTable.id, factoryId: workerFactoriesTable.factoryId, companyId: workerFactoriesTable.companyId, validFrom: workerFactoriesTable.validFrom, validTo: workerFactoriesTable.validTo })
    .from(workerFactoriesTable).where(eq(workerFactoriesTable.workerId, w.id)).orderBy(asc(workerFactoriesTable.validFrom), asc(workerFactoriesTable.id));
  for (const r of rows) {
    if (r.validTo && String(r.validTo) <= date) continue;
    if (out.some(x => x.factoryId === r.factoryId)) continue;
    out.push({ factoryId: r.factoryId, primary: false, rowId: r.id, companyId: r.companyId, validFrom: r.validFrom ? String(r.validFrom) : null, validTo: r.validTo ? String(r.validTo) : null });
  }
  return out;
}

export type FactoryEndOpts = { workerId: number; factoryId: number; date?: string | null; adminId: number | null; source: FireOpts["source"] };
export type FactoryEndResult =
  | { ok: true; worker: Worker; firedWhole: boolean; removedEntries: number; closedContracts: number; promotedFactoryId: number | null }
  | { ok: false; error: string };

// Закінчення роботи на ОДНІЙ фабриці (виповідзення по фабриці). Якщо це єдина фабрика людини —
// звичайне звільнення (fireWorker). Інакше: умови цієї фабрики закриваються датою (+ маркер
// _endedAtFactory, щоб правило contract_end не просило «звільнити або аннекс»), нерозісланий
// графік цієї фабрики після дати — геть, додаткова фабрика дістає valid_to, а якщо йде з
// ОСНОВНОЇ — основною стає перша чинна додаткова (журнал factoryId). Документи (zaświadczenie +
// wypowiedzenie) і ZUS ZWUA (лише якщо не лишається умови з тією ж фірмою) — terminationFlow.
export async function endWorkerAtFactory(opts: FactoryEndOpts): Promise<FactoryEndResult> {
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, opts.workerId));
  if (!w) return { ok: false, error: "Працівника не знайдено" };
  if (!w.isActive) return { ok: false, error: "Профіль уже неактивний" };
  const endDate = isDate(opts.date) ? opts.date : warsawToday();
  const live = await liveFactoriesOf(w, endDate);
  const me = live.find(f => f.factoryId === opts.factoryId);
  if (!me) return { ok: false, error: "Працівник не працює на цій фабриці" };
  const others = live.filter(f => f.factoryId !== opts.factoryId);
  if (!others.length) {
    const r = await fireWorker({ workerId: w.id, date: endDate, adminId: opts.adminId, source: opts.source });
    return r.ok ? { ok: true, worker: r.worker, firedWhole: true, removedEntries: r.removedEntries, closedContracts: r.closedContracts, promotedFactoryId: null } : r;
  }

  // Переведення (services/workerTransfer.ts): журнал `transfer` з цієї фабрики, де перший день на новій —
  // наступний після endDate. Нова фабрика стає основною (якщо йде з основної), а ZWUA по її фірмі не
  // потрібна — людина лишається в того самого платника. Маркер у журналі, бо планове переведення
  // закінчує стару фабрику крон (fireDueTerminations), без параметрів.
  const [tr] = await db.select({ to: workerChangesTable.newValue }).from(workerChangesTable)
    .where(and(eq(workerChangesTable.workerId, w.id), eq(workerChangesTable.field, "transfer"), eq(workerChangesTable.oldValue, String(opts.factoryId)), eq(workerChangesTable.effectiveDate, addDaysStr(endDate, 1))))
    .orderBy(desc(workerChangesTable.id)).limit(1);
  const transferTo = tr ? others.find(f => String(f.factoryId) === tr.to) ?? null : null;
  let continuesCompanyId: number | null = null;
  if (transferTo) {
    const [tf] = await db.select({ companyId: factoriesTable.companyId }).from(factoriesTable).where(eq(factoriesTable.id, transferTo.factoryId));
    continuesCompanyId = transferTo.companyId ?? tf?.companyId ?? null;
  }

  // умови ЦІЄЇ фабрики: відкриті/довші за дату → закрити датою (це «раніше кінця» → wypowiedzenie);
  // маркер на всіх підписаних умовах фабрики — кінець вирішено, contract_end мовчить
  const closed = await db.update(contractsTable)
    .set({ dateTo: endDate, updatedAt: new Date() })
    .where(and(eq(contractsTable.workerId, w.id), eq(contractsTable.factoryId, opts.factoryId), eq(contractsTable.status, "signed"), or(isNull(contractsTable.dateTo), gt(contractsTable.dateTo, endDate))))
    .returning({ id: contractsTable.id });
  await db.update(contractsTable)
    .set({ data: sql`${contractsTable.data} || ${JSON.stringify({ _endedAtFactory: endDate })}::jsonb` })
    .where(and(eq(contractsTable.workerId, w.id), eq(contractsTable.factoryId, opts.factoryId), eq(contractsTable.status, "signed")));

  // нерозіслані записи графіку цієї фабрики після дати
  const future = await db.select({ id: scheduleEntriesTable.id, day: scheduleEntriesTable.dayOfWeek, weekStart: scheduleWeeksTable.weekStart })
    .from(scheduleEntriesTable).innerJoin(scheduleWeeksTable, eq(scheduleEntriesTable.weekId, scheduleWeeksTable.id))
    .where(and(eq(scheduleEntriesTable.workerId, w.id), eq(scheduleEntriesTable.factoryId, opts.factoryId), eq(scheduleEntriesTable.status, "scheduled"), isNull(scheduleEntriesTable.sentAt), sql`${scheduleWeeksTable.weekStart} >= ${endDate}::date - interval '6 days'`));
  const toRemove = future.filter(e => entryDateStr(String(e.weekStart), e.day) > endDate).map(e => e.id);
  if (toRemove.length) await db.delete(scheduleEntriesTable).where(inArray(scheduleEntriesTable.id, toRemove));

  // привʼязка до фабрики
  let promotedFactoryId: number | null = null;
  const patch: Partial<typeof workersTable.$inferInsert> = {};
  if (w.terminationFactoryId === opts.factoryId) { patch.terminationDate = null; patch.terminationFactoryId = null; }
  if (me.primary) {
    // основною стає перша чинна додаткова: уже почата — пріоритет, серед них — без дати «до», далі за valid_from/id
    const started = others.filter(f => !f.validFrom || f.validFrom <= endDate);
    // переведення — основною стає саме фабрика, на яку перевели
    const next = transferTo ?? started.find(f => !f.validTo) ?? started[0] ?? others.find(f => !f.validTo) ?? others[0]!;
    const [nf] = await db.select({ companyId: factoriesTable.companyId }).from(factoriesTable).where(eq(factoriesTable.id, next.factoryId));
    patch.factoryId = next.factoryId;
    patch.companyId = next.companyId ?? nf?.companyId ?? null;
    if (next.rowId != null) await db.delete(workerFactoriesTable).where(eq(workerFactoriesTable.id, next.rowId));
    // у додаткової був строк «до» — в основної такого поля нема, тож він стає запланованим виповідзенням
    // по цій фабриці (якщо слот вільний або звільнився щойно)
    const slotFree = patch.terminationFactoryId === null || (w.terminationDate == null && w.terminationFactoryId == null);
    if (next.validTo && slotFree) { patch.terminationDate = next.validTo; patch.terminationFactoryId = next.factoryId; }
    else if (next.validTo) logger.warn({ workerId: w.id, factoryId: next.factoryId, validTo: next.validTo }, "promoted factory had valid_to but termination slot is taken");
    promotedFactoryId = next.factoryId;
    await db.insert(workerChangesTable).values({ workerId: w.id, field: "factoryId", oldValue: String(opts.factoryId), newValue: String(next.factoryId), effectiveDate: endDate, adminId: opts.adminId }).catch(() => {});
  } else if (me.rowId != null) {
    // ще не почата додаткова — прибрати; чинна — закрити датою (легальність/календар читають valid_to)
    if (me.validFrom && me.validFrom > endDate) await db.delete(workerFactoriesTable).where(eq(workerFactoriesTable.id, me.rowId));
    else await db.update(workerFactoriesTable).set({ validTo: endDate }).where(eq(workerFactoriesTable.id, me.rowId));
  }
  const [updated] = Object.keys(patch).length
    ? await db.update(workersTable).set(patch).where(eq(workersTable.id, w.id)).returning()
    : [w];
  await db.insert(workerChangesTable).values({ workerId: w.id, field: "factoryEnded", oldValue: String(opts.factoryId), newValue: endDate, effectiveDate: endDate, adminId: opts.adminId }).catch(err => logger.error({ err }, "worker change journal failed"));

  import("./documentEvents").then(m => m.workerLegalityChanged(w.id)).catch(() => {});
  import("./terminationFlow").then(m => m.startFactoryEndFlow(updated!, opts.factoryId, endDate, opts.adminId, closed.map(c => c.id), { continuesCompanyId })).catch(err => logger.warn({ err: String(err), workerId: w.id }, "factory end flow failed"));
  logger.info({ workerId: w.id, factoryId: opts.factoryId, endDate, source: opts.source, adminId: opts.adminId, removedEntries: toRemove.length, closedContracts: closed.length, promotedFactoryId }, "worker ended at factory");
  return { ok: true, worker: updated!, firedWhole: false, removedEntries: toRemove.length, closedContracts: closed.length, promotedFactoryId };
}

// Виповідзення: запланована дата звільнення. Пишеться з профілю (гейт editData), журнал —
// field=terminationDate (значення «дата» або «дата @фабрика»). Дата може бути й сьогоднішньою/
// минулою — тоді крон (або виклик одразу нижче) звільняє негайно. factoryId: лише з цієї
// фабрики (endWorkerAtFactory), null = з усіх (fireWorker).
export async function setTerminationDate(workerId: number, date: string | null, adminId: number | null, factoryId: number | null = null): Promise<{ ok: true; worker: Worker; firedNow: boolean } | { ok: false; error: string }> {
  if (date != null && !isDate(date)) return { ok: false, error: "Дата звільнення — формат YYYY-MM-DD" };
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return { ok: false, error: "Працівника не знайдено" };
  if (!w.isActive) return { ok: false, error: "Профіль неактивний — дата звільнення вже не потрібна" };
  if (date == null) factoryId = null;
  if (factoryId != null && !(await liveFactoriesOf(w, date!)).some(f => f.factoryId === factoryId)) return { ok: false, error: "Працівник не працює на цій фабриці" };
  const fmt = (d: string | null, f: number | null) => d == null ? null : f == null ? d : `${d} @${f}`;
  const prev = fmt(w.terminationDate ? String(w.terminationDate) : null, w.terminationFactoryId ?? null);
  const next = fmt(date, factoryId);
  if (prev === next) return { ok: true, worker: w, firedNow: false };
  const [row] = await db.update(workersTable).set({ terminationDate: date, terminationFactoryId: factoryId }).where(eq(workersTable.id, workerId)).returning();
  await db.insert(workerChangesTable).values({ workerId, field: "terminationDate", oldValue: prev, newValue: next, effectiveDate: warsawToday(), adminId }).catch(() => {});
  // виповідзення на умовах (contractTermination.ts), що несли попередню профільну дату, — слідом (зняти разом з документом / перенести дату)
  await import("./contractTermination").then(m => m.syncContractTerminationsFromProfile(workerId, { date: w.terminationDate ? String(w.terminationDate) : null, factoryId: w.terminationFactoryId ?? null }, { date, factoryId }, adminId)).catch(err => logger.warn({ err: String(err), workerId }, "contract terminations sync failed"));
  if (date && date <= warsawToday()) {
    const r = factoryId != null
      ? await endWorkerAtFactory({ workerId, factoryId, date, adminId, source: "web" })
      : await fireWorker({ workerId, date, adminId, source: "web" });
    if (r.ok) return { ok: true, worker: r.worker, firedNow: true };
  }
  return { ok: true, worker: row!, firedNow: false };
}

// Крон 00:10: усі активні з termination_date ≤ сьогодні — звільнити цією датою
// (з усіх фабрик або лише з termination_factory_id).
export async function fireDueTerminations(today = warsawToday()): Promise<number> {
  const due = await db.select({ id: workersTable.id, date: workersTable.terminationDate, factoryId: workersTable.terminationFactoryId }).from(workersTable)
    .where(and(eq(workersTable.isActive, true), lte(workersTable.terminationDate, today)));
  let n = 0;
  for (const w of due) {
    const r = w.factoryId != null
      ? await endWorkerAtFactory({ workerId: w.id, factoryId: w.factoryId, date: String(w.date), adminId: null, source: "cron" })
      : await fireWorker({ workerId: w.id, date: String(w.date), adminId: null, source: "cron" });
    if (r.ok) n++; else logger.warn({ workerId: w.id, factoryId: w.factoryId, error: r.error }, "termination cron: fire failed");
  }
  return n;
}
