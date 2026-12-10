// Посада людини ПО ФАБРИЦІ (зголошення #12, рішення власника 03.11.2026). Єдине місце, де резолвиться
// «яка посада в людини на цій фабриці»: рядок worker_factory_positions пари → workers.position_id
// (профільна посада — діє на всіх фабриках без власного значення, як було до 03.11).
// Від посади на фабриці: секція й ставка сводної, ставка в обліку годин/P&L/балансі, {%Stanowisko%}
// і {%Czynności%} в умові, KZiS/Stanowisko powiadomienia, посада в графіку й Excel клієнту.
// Голий w.positionId у таких місцях — регресія для людей з різними посадами на фабриках.
import { db, workerFactoryPositionsTable, workersTable, workerChangesTable, factoryPositionsTable } from "@workspace/db";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { AnyColumn } from "drizzle-orm";

/** factoryId → positionId (лише явно задані для пари) */
export type PositionByFactory = Map<number, number>;

/** workerId → (factoryId → positionId); без аргументу — усі. */
export async function loadFactoryPositions(workerIds?: Iterable<number>): Promise<Map<number, PositionByFactory>> {
  const ids = workerIds ? [...new Set(workerIds)] : null;
  if (ids && !ids.length) return new Map();
  const rows = await db.select({ workerId: workerFactoryPositionsTable.workerId, factoryId: workerFactoryPositionsTable.factoryId, positionId: workerFactoryPositionsTable.positionId })
    .from(workerFactoryPositionsTable).where(ids ? inArray(workerFactoryPositionsTable.workerId, ids) : undefined);
  const out = new Map<number, PositionByFactory>();
  for (const r of rows) (out.get(r.workerId) ?? out.set(r.workerId, new Map()).get(r.workerId)!).set(r.factoryId, r.positionId);
  return out;
}

/** Посада для пари людина × фабрика: свій рядок фабрики → профільна посада. */
export function resolvePositionId(profilePositionId: number | null | undefined, byFactory: PositionByFactory | undefined, factoryId: number | null | undefined): number | null {
  if (factoryId != null && byFactory?.has(factoryId)) return byFactory.get(factoryId)!;
  return profilePositionId ?? null;
}

/** Одна пара (поодинокі місця: генерація умови, payload powiadomienia). */
export async function positionForFactory(workerId: number, profilePositionId: number | null | undefined, factoryId: number | null | undefined): Promise<number | null> {
  if (factoryId == null) return profilePositionId ?? null;
  const [r] = await db.select({ positionId: workerFactoryPositionsTable.positionId }).from(workerFactoryPositionsTable)
    .where(and(eq(workerFactoryPositionsTable.workerId, workerId), eq(workerFactoryPositionsTable.factoryId, factoryId)));
  return r?.positionId ?? profilePositionId ?? null;
}

/** SQL-вираз ефективної посади для запитів з join-ом людини й фабрики (графік, Excel, фінанси, лічильники). */
export function effectivePositionSql(workerIdCol: AnyColumn | SQL, factoryIdCol: AnyColumn | SQL, profilePositionCol: AnyColumn | SQL): SQL<number | null> {
  return sql<number | null>`coalesce((select wfp.position_id from worker_factory_positions wfp where wfp.worker_id = ${workerIdCol} and wfp.factory_id = ${factoryIdCol}), ${profilePositionCol})`;
}

/** Записати посаду людини на фабриці; null = прибрати (назад до профільної). */
export async function setFactoryPosition(workerId: number, factoryId: number, positionId: number | null, adminId: number | null): Promise<void> {
  if (positionId == null) {
    await db.delete(workerFactoryPositionsTable).where(and(eq(workerFactoryPositionsTable.workerId, workerId), eq(workerFactoryPositionsTable.factoryId, factoryId)));
    return;
  }
  const set = { positionId, updatedBy: adminId, updatedAt: new Date() };
  await db.insert(workerFactoryPositionsTable).values({ workerId, factoryId, ...set })
    .onConflictDoUpdate({ target: [workerFactoryPositionsTable.workerId, workerFactoryPositionsTable.factoryId], set });
}

/** Посада для умови на фабриці (#80, 10.12.2026): своя посада пари → профільна. needsChoice — фабрика не основна
 *  і своєї посади на ній немає, а профільної посади немає в переліку посад фабрики умови: вона прийшла з іншої
 *  фабрики (Skoczek із Суші в умові Eurocash), тож офіс обирає посаду для цієї фабрики явно перед генерацією. */
export async function contractPositionChoice(workerId: number, factoryId: number): Promise<{ positionId: number | null; source: "factory" | "profile" | "none"; needsChoice: boolean }> {
  const [w] = await db.select({ positionId: workersTable.positionId, factoryId: workersTable.factoryId }).from(workersTable).where(eq(workersTable.id, workerId));
  const [own] = await db.select({ positionId: workerFactoryPositionsTable.positionId }).from(workerFactoryPositionsTable)
    .where(and(eq(workerFactoryPositionsTable.workerId, workerId), eq(workerFactoryPositionsTable.factoryId, factoryId)));
  if (own) return { positionId: own.positionId, source: "factory", needsChoice: false };
  const profile = w?.positionId ?? null;
  // питаємо лише коли профільна посада справді «чужа»: основна фабрика інша, а в переліку посад фабрики умови
  // такої немає (фабрика без переліку — перевірити нема з чим, не блокуємо; людина без основної — теж)
  let needsChoice = false;
  if (w?.factoryId != null && w.factoryId !== factoryId) {
    const list = await db.select({ positionId: factoryPositionsTable.positionId }).from(factoryPositionsTable).where(eq(factoryPositionsTable.factoryId, factoryId));
    needsChoice = list.length > 0 && (profile == null || !list.some(p => p.positionId === profile));
  }
  return { positionId: profile, source: profile != null ? "profile" : "none", needsChoice };
}

/** Змінити посаду людини на фабриці з журналом (`worker_changes.positionId` по фабриці) і перерахунком
 *  легальності (KZiS/Stanowisko powiadomienia). Спільне для PUT /workers/:id/factory-position і генерації умови. */
export async function changeFactoryPosition(workerId: number, factoryId: number, positionId: number | null, adminId: number | null): Promise<void> {
  const before = (await loadFactoryPositions([workerId])).get(workerId)?.get(factoryId) ?? null;
  await setFactoryPosition(workerId, factoryId, positionId, adminId);
  if (String(before ?? "") === String(positionId ?? "")) return;
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
  await db.insert(workerChangesTable).values({
    workerId, field: "positionId", factoryId,
    oldValue: before == null ? null : String(before), newValue: positionId == null ? null : String(positionId),
    effectiveDate: today, adminId,
  });
  void import("./documentEvents").then(m => m.workerLegalityChanged(workerId)).catch(() => {});
}
