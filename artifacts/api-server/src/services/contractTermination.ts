// Виповідзення на умові (29.10.2026, рішення власника): дія в модулі умов — кнопка «Виповідзення» у рядку
// підписаної umowy. Ставить на умові останній робочий день та ініціатора (типово працівник, можна фірму),
// одразу генерує wypowiedzenie цієї умови на підпис (від працівника — без печатки, підписує працівник; від
// фірми — з печаткою, працівник підписує отримання) і, якщо це остання жива умова на фабриці, виставляє
// профільне виповідзення (workers.termination_* → крон 00:10 закриває фабрику/звільняє як раніше).
// Якщо на фабриці є інші живі умови (друга фірма на Sushi), у дату закривається лише ця умова
// (applyDueContractTerminations, перед fireDueTerminations у кроні); коли після цього живих умов
// на фабриці не лишилось — endWorkerAtFactory.
import { db, contractsTable, workersTable, workerChangesTable, tasksTable } from "@workspace/db";
import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { warsawToday, dateStr, OPEN_STATUSES } from "./tasks";
import { issueEventDocId, eventContractIds, WYPOW_KIND, WYPOW_FIRMA_KIND } from "./contractEndDocs";
import { setTerminationDate, endWorkerAtFactory } from "./workerFire";
import { logger } from "../lib/logger";

export type TerminationBy = "worker" | "company";
const LIVE = ["signed"]; // лише повністю підписана: fireWorker/endWorkerAtFactory закривають датою тільки signed (ревʼю codex)
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
export const DATA_TERMINATED_BY_CONTRACT = "_terminatedByContract"; // маркер на умові, закритій виповідзенням на умові

/** Інші живі umowy людини на тій самій фабриці (крім цієї), що діють на дату. */
async function otherLiveOnFactory(c: typeof contractsTable.$inferSelect, date: string): Promise<number[]> {
  const rows = await db.select({ id: contractsTable.id }).from(contractsTable).where(and(
    eq(contractsTable.workerId, c.workerId), eq(contractsTable.factoryId, c.factoryId!), ne(contractsTable.id, c.id),
    inArray(contractsTable.status, LIVE), or(isNull(contractsTable.dateTo), gt(contractsTable.dateTo, date)),
  ));
  const events = await eventContractIds(rows.map(r => r.id));
  return rows.map(r => r.id).filter(id => !events.has(id));
}

/**
 * Поставити виповідзення на саму умову: дата + ініціатор + журнал + wypowiedzenie на підпис (dedup — ключ
 * задачі `<kind>:<contractId>`). Робота на фабриці тут НЕ закінчується — це робить виклик зверху
 * (setContractTermination або «Закінчити роботу», services/endWork.ts).
 */
export async function markContractTermination(contractId: number, input: { date: string; by: TerminationBy }, adminId: number | null) {
  if (!isDate(input.date)) throw new Error("Дата — формат YYYY-MM-DD");
  const by: TerminationBy = input.by === "company" ? "company" : "worker";
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!c) throw new Error("Умову не знайдено");
  if (c.factoryId == null) throw new Error("Виповідзення — лише для умови на фабрику (не сталий пакет)");
  if (!LIVE.includes(c.status)) throw new Error(`Виповідзення можна поставити лише на підписану обома умову (поточний статус: ${c.status})`);
  if ((await eventContractIds([c.id])).has(c.id)) throw new Error("Це подієвий документ, а не умова");
  if (c.terminationDate) throw new Error(`На умові вже є виповідзення ${dateStr(c.terminationDate)} — спершу скасуйте його`); // інакше документ лишився б зі старою датою/стороною
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, c.workerId));
  if (!w?.isActive) throw new Error("Працівник уже звільнений");
  const from = dateStr(c.dateFrom), to = dateStr(c.dateTo);
  if (from && input.date < from) throw new Error(`Дата раніше початку умови (${from})`);
  if (to && input.date > to) throw new Error(`Умова й так закінчується ${to} — виповідзення має бути не пізніше`);

  await db.update(contractsTable).set({ terminationDate: input.date, terminationBy: by, terminationSetAt: new Date(), terminationSetBy: adminId, updatedAt: new Date() })
    .where(eq(contractsTable.id, c.id));
  await db.insert(workerChangesTable).values({ workerId: c.workerId, field: "contractTermination", oldValue: null, newValue: `${input.date} (${by}) #${c.id}`, effectiveDate: warsawToday(), adminId }).catch(() => {});

  // wypowiedzenie одразу на підпис (той самий механізм, що при звільненні)
  const kind = by === "company" ? WYPOW_FIRMA_KIND : WYPOW_KIND;
  const docId = await issueEventDocId({
    kind, contract: c, worker: { id: w.id, fullName: w.fullName }, dateTo: input.date, stamp: by === "company", actorAdminId: adminId,
    title: by === "company" ? `Wypowiedzenie umowy zlecenia (від фірми) — надіслати на підпис: ${w.fullName}` : `Wypowiedzenie umowy zlecenia (від працівника) — надіслати на підпис: ${w.fullName}`,
    checklistFirst: by === "company" ? "Переглянути wypowiedzenie (PDF у задачі; печатка фірми вже стоїть, працівник підписує отримання)" : "Переглянути wypowiedzenie (PDF у задачі; підписує працівник)",
  });
  if (docId != null) await db.update(contractsTable).set({ terminationDocId: docId }).where(eq(contractsTable.id, c.id));
  return { contract: { ...c, terminationDate: input.date, terminationBy: by }, docId };
}

export async function setContractTermination(contractId: number, input: { date: string; by: TerminationBy }, adminId: number | null) {
  const { contract: c, docId } = await markContractTermination(contractId, input, adminId);

  // остання жива умова на фабриці → профільне виповідзення по фабриці (крон/негайно — як раніше)
  const others = await otherLiveOnFactory(c, input.date);
  let firedNow = false, factoryLevel = false;
  if (!others.length) {
    const r = await setTerminationDate(c.workerId, input.date, adminId, c.factoryId);
    if (!r.ok) logger.warn({ contractId: c.id, error: r.error }, "contract termination: worker-level termination not set");
    else { factoryLevel = true; firedNow = r.firedNow; }
  } else if (input.date <= warsawToday()) {
    await closeContractByTermination(c.id, input.date);
    await afterContractOnlyClose(c.workerId, c.factoryId!, input.date, adminId, c.id);
  }
  return { ok: true as const, docId, factoryLevel, firedNow, othersOnFactory: others.length };
}

export async function clearContractTermination(contractId: number, adminId: number | null) {
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!c) throw new Error("Умову не знайдено");
  if (!c.terminationDate) return { ok: true as const };
  const date = dateStr(c.terminationDate)!;
  await db.update(contractsTable).set({ terminationDate: null, terminationBy: null, terminationDocId: null, terminationSetAt: null, terminationSetBy: null, updatedAt: new Date() }).where(eq(contractsTable.id, c.id));
  await db.insert(workerChangesTable).values({ workerId: c.workerId, field: "contractTermination", oldValue: `${date} (${c.terminationBy ?? "worker"}) #${c.id}`, newValue: null, effectiveDate: warsawToday(), adminId }).catch(() => {});
  // непідписаний пакет wypowiedzenia — скасувати разом із задачею; ключ задачі звільнити суфіксом,
  // інакше повторне виповідзення того самого виду не згенерує документ (дедуп по source_key; ревʼю codex)
  if (c.terminationDocId != null) {
    const [d] = await db.select({ status: contractsTable.status }).from(contractsTable).where(eq(contractsTable.id, c.terminationDocId));
    if (d && !["signed", "cancelled", "superseded", "declined", "expired"].includes(d.status)) {
      await db.update(contractsTable).set({ status: "cancelled", updatedAt: new Date() }).where(eq(contractsTable.id, c.terminationDocId));
      await db.update(tasksTable).set({ status: "cancelled", completedAt: new Date(), resolutionNote: "виповідзення скасовано", sourceKey: sql`${tasksTable.sourceKey} || ':' || ${tasksTable.id}::text`, updatedAt: new Date() })
        .where(and(eq(tasksTable.contractId, c.terminationDocId), inArray(tasksTable.status, OPEN_STATUSES)));
    }
  }
  // профільне виповідзення, що походило з цієї умови (та сама фабрика й дата) — зняти
  const [w] = await db.select({ td: workersTable.terminationDate, tf: workersTable.terminationFactoryId }).from(workersTable).where(eq(workersTable.id, c.workerId));
  if (w?.td && dateStr(w.td) === date && w.tf === c.factoryId) {
    const [sibling] = await db.select({ id: contractsTable.id }).from(contractsTable).where(and(eq(contractsTable.workerId, c.workerId), eq(contractsTable.factoryId, c.factoryId!), eq(contractsTable.terminationDate, date), ne(contractsTable.id, c.id))).limit(1);
    if (!sibling) await setTerminationDate(c.workerId, null, adminId, null);
  }
  return { ok: true as const };
}

/** Закрити умову датою виповідзення (без звільнення з фабрики). */
export async function closeContractByTermination(contractId: number, date: string): Promise<void> {
  await db.update(contractsTable).set({
    dateTo: date, updatedAt: new Date(),
    data: sql`coalesce(${contractsTable.data}, '{}'::jsonb) || ${JSON.stringify({ [DATA_TERMINATED_BY_CONTRACT]: date, _endedAtFactory: date })}::jsonb`,
  }).where(and(eq(contractsTable.id, contractId), or(isNull(contractsTable.dateTo), gt(contractsTable.dateTo, date))));
}

/**
 * Крон 00:10 (перед fireDueTerminations): умови з termination_date ≤ сьогодні, ще не закриті цією датою —
 * закрити; якщо після цього на фабриці не лишилось живих умов, а профільного виповідзення по ній нема —
 * endWorkerAtFactory (звільнення з фабрики / повне, якщо остання).
 */
export async function applyDueContractTerminations(today = warsawToday()): Promise<number> {
  const due = await db.select().from(contractsTable).where(and(
    sql`${contractsTable.terminationDate} <= ${today}::date`, inArray(contractsTable.status, LIVE),
    or(isNull(contractsTable.dateTo), gt(contractsTable.dateTo, contractsTable.terminationDate)),
  ));
  let n = 0;
  for (const c of due) {
    const date = dateStr(c.terminationDate)!;
    const [w] = await db.select({ isActive: workersTable.isActive, td: workersTable.terminationDate, tf: workersTable.terminationFactoryId }).from(workersTable).where(eq(workersTable.id, c.workerId));
    if (!w?.isActive || c.factoryId == null) continue;
    const others = await otherLiveOnFactory(c, date);
    const profileSame = !!w.td && dateStr(w.td) === date && (w.tf == null || w.tf === c.factoryId);
    // профільне виповідзення на ту саму дату — fireDueTerminations закриє умови й фабрику сам; «з усіх» (tf null)
    // закриває всі умови разом, тож і другу умову на тій самій фабриці не чіпаємо (інакше вона закрилась би
    // «лише умовою» без маркера звільнення, і «звільнили помилково» не повернуло б їй кінець)
    if (profileSame && (!others.length || w.tf == null)) continue;
    if (profileSame && others.length && w.tf === c.factoryId) {
      // після планування на фабриці зʼявилась інша жива умова — фабрику не закриваємо, лише цю умову (ревʼю codex)
      const r = await setTerminationDate(c.workerId, null, null, null);
      if (!r.ok) logger.warn({ contractId: c.id, error: r.error }, "contract termination cron: profile termination not cleared");
    }
    await closeContractByTermination(c.id, date);
    n++;
    if (!others.length) {
      const r = await endWorkerAtFactory({ workerId: c.workerId, factoryId: c.factoryId, date, adminId: null, source: "cron" });
      if (!r.ok) {
        logger.warn({ contractId: c.id, error: r.error }, "contract termination cron: factory end failed");
        // фабрику вже закінчили раніше (умова пережила привʼязку) — лише документи по цій умові
        if (r.error === "Працівник не працює на цій фабриці") await afterContractOnlyClose(c.workerId, c.factoryId, date, null, c.id);
      }
    } else await afterContractOnlyClose(c.workerId, c.factoryId, date, null, c.id);
  }
  return n;
}

/** Умову закрито без виходу з фабрики (інша жива умова лишилась): ZWUA по фірмі цієї умови, якщо з нею
 *  більше не працює, + zaświadczenie — той самий ланцюжок, що по фабриці (маркер _endedAtFactory уже стоїть). */
export async function afterContractOnlyClose(workerId: number, factoryId: number, date: string, adminId: number | null, contractId: number, early = true): Promise<void> {
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return;
  const { startFactoryEndFlow } = await import("./terminationFlow");
  await startFactoryEndFlow(w, factoryId, date, adminId, early ? [contractId] : []).catch(err => logger.warn({ err: String(err), contractId }, "contract-only close: end flow failed"));
}

/**
 * Профільне виповідзення змінили/зняли вручну (workerFire.setTerminationDate): синхронізувати умови, що
 * несли ту саму дату (бекфіл або поставлені звідси) — нова дата або зняття разом із документом (ревʼю codex).
 */
export async function syncContractTerminationsFromProfile(workerId: number, prev: { date: string | null; factoryId: number | null }, next: { date: string | null; factoryId: number | null }, adminId: number | null): Promise<void> {
  if (!prev.date) return;
  const rows = await db.select({ id: contractsTable.id }).from(contractsTable).where(and(
    eq(contractsTable.workerId, workerId), eq(contractsTable.terminationDate, prev.date),
    prev.factoryId != null ? eq(contractsTable.factoryId, prev.factoryId) : sql`true`,
  ));
  for (const r of rows) {
    if (!next.date) await clearContractTermination(r.id, adminId).catch(err => logger.warn({ err: String(err), contractId: r.id }, "profile termination clear: contract not cleared"));
    else if (next.date !== prev.date && (next.factoryId == null || next.factoryId === prev.factoryId)) await db.update(contractsTable).set({ terminationDate: next.date, updatedAt: new Date() }).where(eq(contractsTable.id, r.id));
  }
}
