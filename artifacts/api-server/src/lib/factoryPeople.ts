import { workersTable } from "@workspace/db";
import { sql } from "drizzle-orm";

// «Люди фабрики» = основна в профілі ∪ чинна додаткова (worker_factories). SQL-предикат по workersTable
// для WHERE — єдине місце для списків «хто працює на фабриці» (06.12.2026: списки графіку, бота й
// розсилка дивились лише на основну, і людину з кількома фабриками знаходило по одній). from..to —
// день або тиждень: рядок чинний, якщо valid_from ≤ to і valid_to > from (порожні межі — без обмеження).
// Доступність/квоти сюди НЕ переводимо (рішення власника 06.12.2026): доступність людина подає лише
// на основну фабрику, на додаткову її ставить графікова вручну.
export const worksAtFactorySql = (factoryId: number, from: string, to: string = from) => sql`(${workersTable.factoryId} = ${factoryId} or exists (
  select 1 from worker_factories wf where wf.worker_id = ${workersTable.id} and wf.factory_id = ${factoryId}
    and (wf.valid_from is null or wf.valid_from <= ${to}::date) and (wf.valid_to is null or wf.valid_to > ${from}::date)))`;
