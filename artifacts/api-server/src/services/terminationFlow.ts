// Ланцюжок звільнення (08.09.2026): після fireWorker() —
//   1) документ при звільненні з шаблону kind='swiadectwo' (świadectwo pracy за pomocniczym
//      wzorem; міграція 2026-09-09-swiadectwo-template) → чернетка пакета (без підпису
//      працівника; анкета може бути непідтверджена — allowUnverified) → задача графіковій
//      «Затвердити документ звільнення» (правило termination_doc) з дією «Надіслати працівнику»
//      (email з анкети або Telegram — services/documentDelivery.ts);
//   2) задача «Виреєструвати з ZUS (ZWUA)» виконавцю правила termination_zus
//      (фолбек правила → головний), строк 7 днів від дати звільнення; закривається сама,
//      коли в профілі зʼявляється документ типу zus_zwua (нічний синк у taskAutoRules).
import { db, tasksTable, documentTemplatesTable, contractsTable, contractFilesTable, factoriesTable, companiesTable, workersTable, documentTypesTable, workerDocumentsTable, type Worker } from "@workspace/db";
import { and, desc, eq, gt, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { addDaysStr } from "../lib/dates";
import { createTask, resolveAssignee, loadTaskSettings, OPEN_STATUSES, claimFiringTaskKey, sameFiringDone } from "./tasks";
import { normalizeChecklist, dateStr } from "./taskUtils";
import { logger } from "../lib/logger";
import { effectiveViewOf } from "./effectiveStatus";
import { isUnder26 } from "./svodniSync";
import { firingCompanies } from "../lib/zwuaCompanies";

const fmtDate = (d: string) => d.split("-").reverse().join(".");

/**
 * Опис задачі ZWUA (прохання власника 28.10.2026): дата звільнення і дата виреєстрування з ZUS
 * (= звільнення + 1 день) одразу в задачі, щоб не заходити в профіль. Студент до 26 без ZUA
 * в профілі — до ZUS не зголошувався, виреєстрування не потрібне.
 */
export async function zwuaTaskDescription(workerId: number, fireDate: string, companyId: number | null): Promise<string> {
  const [raw] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  const lines = [`Дата звільнення: ${fmtDate(fireDate)}`];
  if (!raw) { lines.push(`Дата виреєстрування з ZUS (ZWUA): ${fmtDate(addDaysStr(fireDate, 1))}`); return lines.join("\n"); }
  const w = await effectiveViewOf(raw);
  const bd = dateStr(raw.birthDate);
  const student26 = !!w.isStudent && (bd ? isUnder26(bd) : !!raw.under26);
  // чинне зголошення = ZUA або ZZA, ще не закрите ZWUA (services/zusPairs.ts)
  const { loadZusPairs, openRegistrations } = await import("./zusPairs");
  const hasZua = openRegistrations(await loadZusPairs(workerId), companyId).length > 0;
  // «⚠ » — важливий рядок, веб показує його виділено (зголошення #13)
  if (student26 && !hasZua) lines.push("⚠ Студент до 26 без ZUA/ZZA в профілі — до ZUS не зголошувався, виреєстрування (ZWUA) не потрібне.");
  else lines.push(`Дата виреєстрування з ZUS (ZWUA): ${fmtDate(addDaysStr(fireDate, 1))}${student26 ? " (студент до 26, але ZUA є в профілі)" : ""}`);
  return lines.join("\n");
}


/**
 * Фірми, з яких людину виреєстровує звільнення цією датою (08.12.2026; правила — lib/zwuaCompanies.ts):
 * фірми підписаних УМОВ, що дожили до дати звільнення (сталий пакет ZUS/PIT і подієві документи умовою
 * не є), плюс фірма з чинним зголошенням до ZUS у профілі (ZUA/ZZA з фірмою, не закрите ZWUA) — таку
 * виреєструвати треба, навіть коли її умова скінчилась раніше.
 */
export async function loadFiringCompanies(workerId: number, fireDate: string): Promise<number[]> {
  const rows = await db.select({ id: contractsTable.id, companyId: sql<number | null>`coalesce(${contractsTable.companyId}, ${factoriesTable.companyId})`, dateFrom: contractsTable.dateFrom, dateTo: contractsTable.dateTo, data: contractsTable.data })
    .from(contractsTable).leftJoin(factoriesTable, eq(contractsTable.factoryId, factoriesTable.id))
    .where(and(eq(contractsTable.workerId, workerId), eq(contractsTable.status, "signed")));
  // умова = у пакеті є файл із шаблону umowa або це імпортований скан/HRappka-умова (як legalityRecompute.loadWorkerContracts)
  const withUmowa = new Set(rows.length ? (await db.select({ contractId: contractFilesTable.contractId })
    .from(contractFilesTable).innerJoin(documentTemplatesTable, eq(contractFilesTable.templateId, documentTemplatesTable.id))
    .where(and(inArray(contractFilesTable.contractId, rows.map(r => r.id)), inArray(documentTemplatesTable.kind, ["umowa", "sprzatanie_umowa"])))).map(r => r.contractId) : []);
  const umowy = rows.filter(r => withUmowa.has(r.id) || (r.data as Record<string, unknown> | null)?.imported === true)
    .map(r => ({ companyId: r.companyId, dateFrom: dateStr(r.dateFrom), dateTo: dateStr(r.dateTo) }));
  const { loadZusPairs, openRegistrations } = await import("./zusPairs");
  const registered = openRegistrations(await loadZusPairs(workerId), null).map(r => r.companyId).filter((c): c is number => c != null);
  return firingCompanies(umowy, fireDate, registered);
}

/** Те саме з фолбеком ланцюжка звільнення: жодної фірми з умов і зголошень — фірма профілю (як у startTerminationFlow). */
export async function zwuaCompaniesFor(workerId: number, fireDate: string): Promise<number[]> {
  const cos = await loadFiringCompanies(workerId, fireDate);
  if (cos.length) return cos;
  const [w] = await db.select({ companyId: workersTable.companyId }).from(workersTable).where(eq(workersTable.id, workerId));
  return w?.companyId != null ? [w.companyId] : [];
}

// Дату звільнення виправлено (workerFire.changeFireDate): відкриті задачі ZWUA людини несуть стару
// дату в описі («звільнення / виреєстрування = +1 день»), строку й autoParams — оновлюємо одразу
// (нічний синк це робить лише для задач зі старим ключем zwua:<w>, задачі по фірмі — ніколи).
export async function refreshZwuaTasks(workerId: number, fireDate: string): Promise<number> {
  const open = await db.select().from(tasksTable).where(and(eq(tasksTable.workerId, workerId), eq(tasksTable.source, "auto:termination_zus"), inArray(tasksTable.status, OPEN_STATUSES)));
  let n = 0;
  for (const t of open) {
    const p = (t.autoParams ?? {}) as { fireDate?: string; companyId?: number | null; factoryEnd?: boolean };
    if (p.factoryEnd || p.fireDate === fireDate) continue; // виповідзення по фабриці має власну дату
    const description = await zwuaTaskDescription(workerId, fireDate, p.companyId ?? null);
    await db.update(tasksTable).set({ description, dueAt: addDaysStr(fireDate, 7), autoParams: { ...(t.autoParams ?? {}), fireDate }, updatedAt: new Date() }).where(eq(tasksTable.id, t.id));
    n++;
  }
  return n;
}

export async function startTerminationFlow(worker: Worker, fireDate: string, actorAdminId: number | null, earlyContractIds: number[] = []): Promise<void> {
  // ланцюжок іде після відповіді fireWorker; якщо звільнення за цей час скасували («звільнили помилково»,
  // workerRehire) — задач і документів звільнення активній людині не створюємо
  const stillFired = async () => !(await db.select({ a: workersTable.isActive }).from(workersTable).where(eq(workersTable.id, worker.id)))[0]?.a;
  if (!(await stillFired())) return;
  // 2) ZUS ZWUA — завжди, крім звільнення датою ДО запуску модуля (settings.legacyBefore):
  //    таке заднім числом = історія, нічний скан (taskAutoRules) її теж не бере — інакше
  //    задача зʼявилась би тут і зникла наступної ночі
  //    ПО ФІРМІ (рішення власника 20.09.2026): людина може бути одночасно на двох фірмах —
  //    задача на кожну фірму, умова з якою дожила до дати звільнення (loadFiringCompanies; умова з
  //    іншою фірмою, що скінчилась раніше, задачі не дає — 08.12.2026); без жодної умови — фірма профілю. Ключ zwua:<worker>:<company> (як у startFactoryEndFlow);
  //    старий ключ zwua:<worker> лишається дедуп-гардом для вже відкритих задач.
  const legacyBefore = (await loadTaskSettings()).legacyBefore;
  // кожен крок ланцюжка — окремо: збій ZWUA не скасовує анулювання дозволу й документів (до 21.12.2026
  // вставка задачі падала на повторному звільненні й обривала все, що нижче)
  if (!(legacyBefore && fireDate < legacyBefore)) try {
    const [exOld] = await db.select({ id: tasksTable.id }).from(tasksTable).where(and(eq(tasksTable.sourceKey, `zwua:${worker.id}`), inArray(tasksTable.status, OPEN_STATUSES)));
    const companyIds = new Set(await zwuaCompaniesFor(worker.id, fireDate));
    // одна фірма (або жодної відомої) — одна задача зі старим ключем zwua:<worker> (сумісність з
    // нічним синком/тестами); кілька фірм — по задачі на фірму з ключем zwua:<worker>:<company>
    const list: (number | null)[] = companyIds.size ? [...companyIds] : [null];
    const perCompany = list.length > 1;
    // try на кожну фірму: збій однієї (паралельне звільнення, unique) не лишає без задачі інші
    for (const companyId of list) try {
      const zwuaKey = perCompany ? `zwua:${worker.id}:${companyId}` : `zwua:${worker.id}`;
      // стара задача без фірми покриває лише фірму профілю — інші фірми отримують свою
      if (perCompany && exOld && companyId === worker.companyId) continue;
      // відкрита — уже є; закрита — від попереднього звільнення, її ключ звільняється
      if (await claimFiringTaskKey(zwuaKey, sameFiringDone(fireDate))) continue;
      const [co] = companyId != null ? await db.select({ name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, companyId)) : [undefined];
      const coLabel = companyId != null ? (co?.name ?? `фірма #${companyId}`) : null;
      const assignee = await resolveAssignee({ factoryId: null, ruleCode: "termination_zus" });
      if (!(await stillFired())) return; // звільнення скасували, поки йшов ланцюжок
      const zt = await createTask({
        kind: "task", title: `Виреєструвати з ZUS (ZWUA${coLabel ? `, ${coLabel}` : ""}): ${worker.fullName}`, description: await zwuaTaskDescription(worker.id, fireDate, companyId), priority: "high", dueAt: addDaysStr(fireDate, 7), assigneeAdminId: assignee,
        workerId: worker.id, factoryId: worker.factoryId, source: "auto:termination_zus", sourceKey: zwuaKey,
        autoParams: { workerName: worker.fullName, fireDate, docTypeCode: "zus_zwua", ...(companyId != null ? { companyId } : {}) },
        checklist: normalizeChecklist([{ id: "", text: `Подати ZUS ZWUA (Płatnik / PUE ZUS)${coLabel ? ` — ${coLabel}` : ""}`, done: false }, { id: "", text: "Внести підтвердження ZWUA в профіль", done: false, auto: "entered" }]),
      }, actorAdminId);
      // відкат «звільнили помилково» міг пройти між перевіркою і створенням — прибираємо щойно створену задачу
      if (!(await stillFired())) {
        await db.update(tasksTable).set({ status: "cancelled", completedAt: new Date(), resolutionNote: "звільнення скасовано (помилкове)", sourceKey: sql`${tasksTable.sourceKey} || ':undone:' || ${tasksTable.id}::text`, updatedAt: new Date() }).where(eq(tasksTable.id, zt.id));
        return;
      }
    } catch (e: any) { logger.warn({ err: e?.message, workerId: worker.id, companyId }, "termination ZWUA task failed"); }
  } catch (e: any) { logger.warn({ err: e?.message, workerId: worker.id }, "termination ZWUA tasks failed"); }

  // 3) анулювати oświadczenie / zezwolenie na pracę в уряді — у кого воно є (services/permitEnd.ts, 08.12.2026)
  try {
    if (!(await stillFired())) return;
    const { startPermitEndTasks } = await import("./permitEnd");
    await startPermitEndTasks(worker, fireDate, actorAdminId);
  } catch (e: any) { logger.warn({ err: e?.message, workerId: worker.id }, "permit end tasks failed"); }

  // 1) документи звільнення (рішення власника 10.09.2026: świadectwo pracy НЕ видаємо):
  //    zaświadczenie o zatrudnieniu на кожну умову + wypowiedzenie (від працівника), якщо
  //    звільнення раніше кінця умови — services/contractEndDocs.ts
  try {
    if (!(await stillFired())) return;
    const { issueTerminationDocs } = await import("./contractEndDocs");
    const r = await issueTerminationDocs(worker, fireDate, earlyContractIds, actorAdminId);
    if (r.zaswiadczenie || r.wypowiedzenie) logger.info({ workerId: worker.id, ...r }, "termination documents issued");
  } catch (e: any) { logger.warn({ err: e?.message, workerId: worker.id }, "termination documents failed"); }
}

// Лише задача(-і) ZWUA, без документів звільнення — звільнення «не приступив» (#50), коли людину ВЖЕ зголосили
// до ZUS: умови анульовано, zaświadczenie/wypowiedzenie не потрібні, але виреєструвати треба. По фірмі зголошення.
export async function startZwuaOnly(worker: Worker, fireDate: string, actorAdminId: number | null, companyIds: (number | null)[]): Promise<number> {
  let n = 0;
  // ключ — як у startTerminationFlow: одна фірма → zwua:<worker> (той самий, що в нічного синку — без дубля),
  // кілька → по задачі на фірму
  const perCompany = companyIds.length > 1;
  for (const companyId of companyIds) {
    const zwuaKey = perCompany && companyId != null ? `zwua:${worker.id}:${companyId}` : `zwua:${worker.id}`;
    // закрита задача попереднього звільнення тримає unique source_key — звільняємо його
    if (await claimFiringTaskKey(zwuaKey, sameFiringDone(fireDate))) continue;
    const [co] = companyId != null ? await db.select({ name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, companyId)) : [undefined];
    const coLabel = companyId != null ? (co?.name ?? `фірма #${companyId}`) : null;
    await createTask({
      kind: "task", title: `Виреєструвати з ZUS (ZWUA${coLabel ? `, ${coLabel}` : ""}): ${worker.fullName}`,
      description: `⚠ Не приступив до роботи, але зголошення до ZUS уже внесене — потрібне виреєстрування.\n${await zwuaTaskDescription(worker.id, fireDate, companyId)}`,
      priority: "high", dueAt: addDaysStr(fireDate, 7), assigneeAdminId: await resolveAssignee({ factoryId: null, ruleCode: "termination_zus" }),
      workerId: worker.id, factoryId: worker.factoryId, source: "auto:termination_zus", sourceKey: zwuaKey,
      autoParams: { workerName: worker.fullName, fireDate, docTypeCode: "zus_zwua", notStarted: true, ...(companyId != null ? { companyId } : {}) },
      checklist: normalizeChecklist([{ id: "", text: `Подати ZUS ZWUA (Płatnik / PUE ZUS)${coLabel ? ` — ${coLabel}` : ""}`, done: false }, { id: "", text: "Внести підтвердження ZWUA в профіль", done: false, auto: "entered" }]),
    }, actorAdminId);
    n++;
  }
  return n;
}

// Виповідзення ПО ФАБРИЦІ (11.09.2026, після workerFire.endWorkerAtFactory): людина лишається
// активною на решті фабрик. Документи — лише по умовах цієї фабрики; ZUS ZWUA — по фірмі
// (contracts.company_id ?? фірма фабрики) і лише якщо в людини не лишається чинної підписаної
// умови з тією самою фірмою на інших фабриках (ключ zwua:<worker>:<company>).
export async function startFactoryEndFlow(worker: Worker, factoryId: number, endDate: string, actorAdminId: number | null, earlyContractIds: number[] = [], opts: { continuesCompanyId?: number | null } = {}): Promise<void> {
  const legacyBefore = (await loadTaskSettings()).legacyBefore;
  if (!(legacyBefore && endDate < legacyBefore)) {
    const ended = await db.select({ companyId: sql<number | null>`coalesce(${contractsTable.companyId}, ${factoriesTable.companyId})` })
      .from(contractsTable).leftJoin(factoriesTable, eq(contractsTable.factoryId, factoriesTable.id))
      .where(and(eq(contractsTable.workerId, worker.id), eq(contractsTable.factoryId, factoryId), eq(contractsTable.status, "signed"), sql`${contractsTable.data}->>'_endedAtFactory' = ${endDate}`));
    const { eventContractIds } = await import("./contractEndDocs");
    const leftCompanyIds: number[] = []; // фірми, з якими людина після цього виходу більше не працює
    for (const companyId of new Set(ended.map(r => r.companyId).filter((x): x is number => x != null))) {
      // переведення на іншу фабрику ТІЄЇ Ж фірми (workerTransfer.ts): людина лишається в платника — ZWUA не потрібна,
      // хоча нова умова ще не підписана
      if (opts.continuesCompanyId != null && companyId === opts.continuesCompanyId) continue;
      const remaining = await db.select({ id: contractsTable.id })
        .from(contractsTable).leftJoin(factoriesTable, eq(contractsTable.factoryId, factoriesTable.id))
        // та сама фабрика теж рахується (21.12.2026): закрили одну з двох умов фабрики, а друга тієї ж фірми живе —
        // ZWUA не потрібна. Коли закінчується вся фабрика, її умови вже закриті датою виходу й сюди не потрапляють
        .where(and(eq(contractsTable.workerId, worker.id), eq(contractsTable.status, "signed"),
          sql`coalesce(${contractsTable.companyId}, ${factoriesTable.companyId}) = ${companyId}`, or(isNull(contractsTable.dateTo), gt(contractsTable.dateTo, endDate)),
          or(isNull(contractsTable.dateFrom), lte(contractsTable.dateFrom, endDate)))); // умова, що почнеться пізніше, зараз не «чинна» — ZWUA потрібна
      const events = await eventContractIds(remaining.map(r => r.id));
      if (remaining.some(r => !events.has(r.id))) continue; // з цією фірмою ще працює — ZWUA не потрібна
      leftCompanyIds.push(companyId);
      const zwuaKey = `zwua:${worker.id}:${companyId}`;
      try {
      if (await claimFiringTaskKey(zwuaKey, sameFiringDone(endDate))) continue;
      const [co] = await db.select({ name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, companyId));
      const assignee = await resolveAssignee({ factoryId: null, ruleCode: "termination_zus" });
      await createTask({
        kind: "task", title: `Виреєструвати з ZUS (ZWUA, ${co?.name ?? `фірма #${companyId}`}): ${worker.fullName}`, description: await zwuaTaskDescription(worker.id, endDate, companyId), priority: "high", dueAt: addDaysStr(endDate, 7), assigneeAdminId: assignee,
        workerId: worker.id, factoryId, source: "auto:termination_zus", sourceKey: zwuaKey,
        autoParams: { workerName: worker.fullName, fireDate: endDate, docTypeCode: "zus_zwua", companyId, factoryEnd: true },
        checklist: normalizeChecklist([{ id: "", text: "Подати ZUS ZWUA (Płatnik / PUE ZUS)", done: false }, { id: "", text: "Внести підтвердження ZWUA в профіль", done: false, auto: "entered" }]),
      }, actorAdminId);
      } catch (e: any) { logger.warn({ err: e?.message, workerId: worker.id, factoryId, companyId }, "factory end ZWUA task failed"); }
    }
    // дозвіл на працю, виданий на фірму, з якої людина пішла, — анулювати (services/permitEnd.ts)
    try {
      const { startPermitEndTasks } = await import("./permitEnd");
      await startPermitEndTasks(worker, endDate, actorAdminId, { companyIds: leftCompanyIds, factoryEnd: true });
    } catch (e: any) { logger.warn({ err: e?.message, workerId: worker.id, factoryId }, "permit end tasks failed"); }
  }
  try {
    const { issueTerminationDocs } = await import("./contractEndDocs");
    const r = await issueTerminationDocs(worker, endDate, earlyContractIds, actorAdminId, { factoryId });
    if (r.zaswiadczenie || r.wypowiedzenie) logger.info({ workerId: worker.id, factoryId, ...r }, "factory end documents issued");
  } catch (e: any) { logger.warn({ err: e?.message, workerId: worker.id, factoryId }, "factory end documents failed"); }
}

// Дія задачі termination_doc: надіслати згенерований файл працівнику (email з анкети, інакше Telegram),
// журнал signature_events file_sent, статус пакета → sent (задача закриється нічним синком / одразу через auto-чекліст).
export async function deliverTerminationDoc(contractId: number, actor: { adminId: number; name?: string | null }): Promise<string> {
  const { contractFilesTable, signatureEventsTable } = await import("@workspace/db");
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, contractId));
  if (!c) throw new Error("Пакет не знайдено");
  const [file] = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, contractId)).orderBy(contractFilesTable.sortOrder).limit(1);
  const relPath = file?.signedPath ?? file?.unsignedPath;
  if (!file || !relPath) throw new Error("Файл документа не знайдено");
  const { deliveryTargets, deliverFile, readUploadFile } = await import("./documentDelivery");
  const buf = readUploadFile(relPath);
  if (!buf) throw new Error("Файл документа не знайдено на диску");
  const targets = await deliveryTargets(c.workerId);
  const via = targets?.email ? "email" : targets?.telegram ? "telegram" : null;
  if (!via) throw new Error("У працівника немає ні email в анкеті, ні Telegram — надішли файл вручну з профілю");
  const r = await deliverFile({ workerId: c.workerId, via, buffer: buf, fileName: `${file.title || "swiadectwo"}.pdf`, title: file.title || "Świadectwo pracy" });
  await db.insert(signatureEventsTable).values({
    contractId, event: "file_sent", docSha256: file.signedSha256 ?? file.unsignedSha256 ?? null,
    extra: { fileId: file.id, via, to: r.to, adminId: actor.adminId, signed: !!file.signedPath, source: "task" },
  }).catch(err => logger.warn({ err: String(err), contractId }, "file_sent event failed"));
  await db.update(contractsTable).set({ status: "sent", sentAt: new Date(), updatedAt: new Date() }).where(eq(contractsTable.id, contractId));
  return via === "email" ? `Надіслано на ${r.to}` : "Надіслано в Telegram";
}
