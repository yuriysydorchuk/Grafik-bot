// Життєвий цикл працівника (08.09.2026): перший робочий день з явки, звільнення однією
// точкою (workerFire), виповідзення (крон), ланцюжок powiadomienie UA (2 ступені) і ZWUA.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { and, eq, like } from "drizzle-orm";
import {
  hasTestDb, resetDb, closeDb, db, app, seedAdmin, workersTable, factoriesTable, companiesTable, workerDocumentsTable,
  workerChangesTable, scheduleWeeksTable, scheduleEntriesTable, availabilityTable, contractsTable, contractFilesTable, tasksTable, taskAutoRulesTable, workerQuestionnairesTable,
  documentTemplatesTable, signatureEventsTable,
} from "../test/harness.ts";
import { seedLegalizationCatalog } from "./legalizationSeed.ts";
import { ensureDocumentType } from "./workerDocuments.ts";
import { recomputeWorkerLegality } from "./legalityRecompute.ts";
import { fireWorker, setTerminationDate, fireDueTerminations } from "./workerFire.ts";
import { computeFirstWorkDate, ensureFirstWorkDate } from "./firstWorkDate.ts";
import { syncUaNotificationTasks, uaSend, uaCard, uaUploadConfirmation, UA_SOURCE } from "./uaNotification.ts";
import { collectCandidates, ensureAutoRules } from "./taskAutoRules.ts";
import { deliverTerminationDoc } from "./terminationFlow.ts";
import { closeBrowser } from "./contracts.ts";
import { runTaskAction } from "./taskResolve.ts";
import { sent } from "../test/botHarness.ts";
import { ensureUploadDirs } from "../lib/uploads.ts";
import { resetSent } from "../test/botHarness.ts";
import { addDaysStr } from "../lib/dates.ts";
import { dateStr } from "./taskUtils.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
beforeEach(async () => { if (hasTestDb) { await resetDb(); await seedLegalizationCatalog(); await ensureAutoRules(); resetSent(); } });
after(async () => { if (hasTestDb) { await closeBrowser(); await closeDb(); } }); // closeBrowser — headless Chrome генерації PDF, інакше процес не завершується
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" });
const H = { "X-Requested-With": "grafik" };
// понеділок тижня, що містить дату
const mondayOf = (d: string) => { const x = new Date(`${d}T12:00:00Z`); const wd = (x.getUTCDay() + 6) % 7; x.setUTCDate(x.getUTCDate() - wd); return x.toISOString().slice(0, 10); };
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const dayOf = (d: string) => DAYS[((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7)]!;

test("перший робочий день: лише present у ЗАТВЕРДЖЕНОМУ тижні; ручне значення не перезаписується", opts, async () => {
  const [f] = await db.insert(factoriesTable).values({ name: "AGRAM", shiftCount: 2 }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Nowak Jan", factoryId: f!.id, isActive: true }).returning();
  const d1 = addDaysStr(today, -10), d2 = addDaysStr(today, -3);
  const [wkDraft] = await db.insert(scheduleWeeksTable).values({ weekStart: mondayOf(d1), status: "draft" }).returning();
  const [wkAppr] = await db.insert(scheduleWeeksTable).values({ weekStart: mondayOf(d2), status: "approved" }).returning();
  await db.insert(scheduleEntriesTable).values([
    { weekId: wkDraft!.id, workerId: w!.id, factoryId: f!.id, dayOfWeek: dayOf(d1), shift: "1", status: "present" },   // draft — не рахується
    { weekId: wkAppr!.id, workerId: w!.id, factoryId: f!.id, dayOfWeek: dayOf(d2), shift: "1", status: "scheduled" }, // не present
  ]);
  assert.equal(await computeFirstWorkDate(w!.id), null);
  await db.update(scheduleEntriesTable).set({ status: "present" }).where(and(eq(scheduleEntriesTable.weekId, wkAppr!.id), eq(scheduleEntriesTable.workerId, w!.id)));
  assert.equal(await ensureFirstWorkDate(w!.id), d2);
  assert.equal(String((await db.select().from(workersTable).where(eq(workersTable.id, w!.id)))[0]?.firstWorkDate), d2);
  // ручне значення лишається
  await db.update(workersTable).set({ firstWorkDate: addDaysStr(today, -20) }).where(eq(workersTable.id, w!.id));
  assert.equal(await ensureFirstWorkDate(w!.id), null);
  assert.equal(String((await db.select().from(workersTable).where(eq(workersTable.id, w!.id)))[0]?.firstWorkDate), addDaysStr(today, -20));
});

test("fireWorker: журнал, закриття умов датою, нерозісланий графік після дати, звільнений зникає з доступності; повторно — помилка", opts, async () => {
  const { cookie } = await seedAdmin();
  const [f] = await db.insert(factoriesTable).values({ name: "LST", shiftCount: 2 }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Kowal Piotr", factoryId: f!.id, isActive: true }).returning();
  await db.insert(workersTable).values({ fullName: "Active Other", factoryId: f!.id, isActive: true }); // генератор кандидатів іде лише при наявності активних
  const fireDate = addDaysStr(today, -2);
  const [c] = await db.insert(contractsTable).values({ workerId: w!.id, factoryId: f!.id, status: "signed", dateFrom: addDaysStr(today, -60), dateTo: null }).returning();
  const [wk] = await db.insert(scheduleWeeksTable).values({ weekStart: mondayOf(addDaysStr(today, 7)), status: "draft" }).returning();
  const nextWeekDay = addDaysStr(today, 7);
  await db.insert(scheduleEntriesTable).values([
    { weekId: wk!.id, workerId: w!.id, factoryId: f!.id, dayOfWeek: dayOf(nextWeekDay), shift: "1", status: "scheduled" },                    // нерозіслане → геть
    { weekId: wk!.id, workerId: w!.id, factoryId: f!.id, dayOfWeek: dayOf(addDaysStr(nextWeekDay, 1)), shift: "1", status: "scheduled", sentAt: new Date() }, // розіслане — лишається
  ]);
  const ws = mondayOf(today);
  await db.insert(availabilityTable).values({ workerId: w!.id, fullNameRaw: w!.fullName, source: "telegram", weekStart: ws, dayOfWeek: "mon", shift: "1", submittedAt: new Date() });

  const r = await fireWorker({ workerId: w!.id, date: fireDate, adminId: null, source: "web" });
  assert.ok(r.ok); if (!r.ok) return;
  assert.equal(r.removedEntries, 1); assert.equal(r.closedContracts, 1);
  const [w2] = await db.select().from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(w2?.isActive, false); assert.equal(w2?.status, "fired"); assert.equal(w2?.terminationDate, null);
  assert.equal(String((await db.select().from(contractsTable).where(eq(contractsTable.id, c!.id)))[0]?.dateTo), fireDate);
  const j = await db.select().from(workerChangesTable).where(and(eq(workerChangesTable.workerId, w!.id), eq(workerChangesTable.field, "fired")));
  assert.equal(j.length, 1); assert.equal(String(j[0]?.effectiveDate), fireDate);
  assert.equal((await db.select().from(scheduleEntriesTable).where(eq(scheduleEntriesTable.workerId, w!.id))).length, 1);
  // доступність: звільненого в списку немає
  const av = await request(app).get(`/api/availability?weekStart=${ws}`).set("Cookie", cookie);
  assert.equal(av.status, 200);
  assert.ok(!JSON.stringify(av.body).includes("Kowal Piotr"), "звільнений не показується в доступності");
  // ZWUA-задача створена ланцюжком звільнення
  await new Promise(r => setTimeout(r, 150));
  const zw = await db.select().from(tasksTable).where(eq(tasksTable.sourceKey, `zwua:${w!.id}`));
  assert.equal(zw.length, 1); assert.equal(String(zw[0]?.dueAt), addDaysStr(fireDate, 7));
  // повторне звільнення — помилка
  const again = await fireWorker({ workerId: w!.id, adminId: null, source: "bot" });
  assert.ok(!again.ok);
  // кандидат ZWUA живе, доки нема документа; з документом — зникає (auto_resolved у прогоні)
  assert.ok((await collectCandidates(today)).some(c => c.sourceKey === `zwua:${w!.id}`));
  const ty = await ensureDocumentType("zus_zwua");
  // внесення через API профілю закриває задачу одразу (documentChanged), не чекаючи нічного прогону
  const add = await request(app).post(`/api/workers/${w!.id}/documents`).set("Cookie", cookie).set("X-Requested-With", "grafik")
    .send({ docTypeId: ty.id, status: "present", issuedAt: fireDate });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.equal(String(add.body.issuedAt ?? add.body.data?.issuedAt), fireDate, "дата виреєстрування — в issuedAt");
  assert.equal((await db.select().from(tasksTable).where(eq(tasksTable.sourceKey, `zwua:${w!.id}`)))[0]?.status, "auto_resolved");
  assert.ok(!(await collectCandidates(today)).some(c => c.sourceKey === `zwua:${w!.id}`));
});

test("виповідзення: майбутня дата чекає крону, дата ≤ сьогодні звільняє одразу; API /termination", opts, async () => {
  const { cookie } = await seedAdmin();
  const [w] = await db.insert(workersTable).values({ fullName: "Lis Anna", isActive: true }).returning();
  const future = addDaysStr(today, 5);
  const r1 = await setTerminationDate(w!.id, future, null);
  assert.ok(r1.ok && !r1.firedNow);
  assert.equal(String((await db.select().from(workersTable).where(eq(workersTable.id, w!.id)))[0]?.terminationDate), future);
  assert.equal(await fireDueTerminations(today), 0);
  assert.equal(await fireDueTerminations(future), 1);
  const [w2] = await db.select().from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(w2?.isActive, false); assert.equal(w2?.terminationDate, null);
  assert.equal(dateStr(w2?.firedAt), future);

  const [w3] = await db.insert(workersTable).values({ fullName: "Bak Olga", isActive: true }).returning();
  const api = await request(app).post(`/api/workers/${w3!.id}/termination`).set("Cookie", cookie).set(H).send({ date: addDaysStr(today, -1) });
  assert.equal(api.status, 200, JSON.stringify(api.body)); assert.equal(api.body.firedNow, true);
  assert.equal((await db.select().from(workersTable).where(eq(workersTable.id, w3!.id)))[0]?.isActive, false);
  // неактивному дату не ставимо
  assert.equal((await request(app).post(`/api/workers/${w3!.id}/termination`).set("Cookie", cookie).set(H).send({ date: future })).status, 400);
});

test("powiadomienie UA: ступінь 1 на 3-й день графіковій → «вислати» → ступінь 2 → підтвердження закриває", opts, async () => {
  const { adminId: schedulerId } = await seedAdmin({ name: "Grafikowa" });
  const { adminId: vladaId, cookie } = await seedAdmin({ name: "Vlada", isMain: true });
  await db.update(taskAutoRulesTable).set({ params: { stage1Days: 3, stage2AdminId: vladaId } }).where(eq(taskAutoRulesTable.code, "ua_notification"));
  const [es] = await db.insert(companiesTable).values({ name: "ES", nip: "1111111111", regon: "222", pkd: "78.10.Z", street: "Lipowa 1", postalCode: "20-000", city: "Lublin" }).returning();
  // години в картці — з налаштувань фабрики (praca.gov.pl → години, 15.10.2026), не з профілю
  const [f] = await db.insert(factoriesTable).values({ name: "AGRAM", shiftCount: 2, schedulerAdminId: schedulerId, companyId: es!.id, address: "Motycz 1", contractDuties: "pakowanie owoców", legalName: "AGRAM SPÓŁKA AKCYJNA", uaStanowisko: "Pakowacz", uaNotifyHours: 160 }).returning(); // людина без посади: Stanowisko — типова назва фабрики («Дані для умов», 15.12.2026), не текст обовʼязків
  const start = addDaysStr(today, -2); // сьогодні — 3-й день роботи
  const [w] = await db.insert(workersTable).values({ fullName: "Shevchenko Taras", nationality: "ukraine", companyId: es!.id, factoryId: f!.id, isActive: true, firstWorkDate: start, gender: "male", birthDate: "1990-05-05", notifyHours: 160 }).returning();
  const [late] = await db.insert(workersTable).values({ fullName: "Melnyk Oksana", nationality: "ukraine", companyId: es!.id, factoryId: f!.id, isActive: true, firstWorkDate: today }).returning(); // 1-й день — ще рано
  await db.insert(workerDocumentsTable).values([{ workerId: w!.id, docTypeId: (await ensureDocumentType("status_ukr")).id, title: "UKR", status: "present" }, { workerId: late!.id, docTypeId: (await ensureDocumentType("status_ukr")).id, title: "UKR", status: "present" }]);
  await db.insert(workerQuestionnairesTable).values({ workerId: w!.id, status: "verified", passportNumber: "FE123456", citizenship: "UKR", addressPl: "ul. Testowa 5, 20-001 Lublin" });
  const l = await recomputeWorkerLegality(w!.id, today); await recomputeWorkerLegality(late!.id, today);
  assert.equal(l?.obligations[0]?.dueAt, addDaysStr(start, 7), "строк від першого робочого дня");

  const s1 = await syncUaNotificationTasks(today);
  assert.equal(s1.created, 1);
  const [t1] = await db.select().from(tasksTable).where(like(tasksTable.sourceKey, `ua1:${schedulerId}:%`));
  assert.ok(t1); assert.equal(t1!.assigneeAdminId, schedulerId); assert.equal(t1!.source, UA_SOURCE);
  const p1 = t1!.autoParams as any;
  assert.equal(p1.stage, 1); assert.deepEqual(p1.workers.map((x: any) => x.id), [w!.id], "Melnyk ще рано (1-й день)");
  // повторний синк не дублює
  assert.equal((await syncUaNotificationTasks(today)).created, 0);
  // per-worker obligation-задача не створюється (веде ланцюжок)
  assert.ok(!(await collectCandidates(today)).some(c => c.sourceKey === `obl:${w!.id}:obligation.ua_notification`));

  // API: контекст і дія «вислати»
  const g = await request(app).get(`/api/tasks/${t1!.id}`).set("Cookie", cookie);
  assert.equal(g.status, 200); assert.equal(g.body.resolution.context.ua.stage, 1); assert.equal(g.body.resolution.context.ua.rows[0].name, "Shevchenko Taras");
  assert.ok(g.body.resolution.actions.some((a: any) => a.code === "ua_send_all"));
  const msg = await uaSend(t1!, w!.id, { adminId: schedulerId, name: "Grafikowa" });
  assert.match(msg, /Shevchenko/);
  const [t1b] = await db.select().from(tasksTable).where(eq(tasksTable.id, t1!.id));
  assert.equal(t1b?.status, "done", "список спорожнів → готово");
  const [t2] = await db.select().from(tasksTable).where(like(tasksTable.sourceKey, `ua2:${vladaId}:%`));
  assert.ok(t2); assert.equal(t2!.assigneeAdminId, vladaId); assert.equal((t2!.autoParams as any).stage, 2);
  assert.ok((t2!.autoParams as any).workers[0].sentAt);

  // картка PSZ-PPWPU
  const card = await uaCard(w!.id);
  const val = (k: string) => card.groups.flatMap(g => g.fields).find(x => x.key === k)?.value;
  assert.equal(val("nip"), "1111111111"); assert.equal(val("pkd"), "78.10.Z"); assert.equal(val("passport"), "FE123456"); assert.equal(val("sex"), "mężczyzna"); assert.equal(val("start"), start); assert.equal(val("hours"), "160");
  assert.equal(card.missing.length, 0, `бракує: ${card.missing.join(", ")}`);
  const cardApi = await request(app).get(`/api/tasks/${t2!.id}/ua-card/${w!.id}`).set("Cookie", cookie);
  assert.equal(cardApi.status, 200); assert.equal(cardApi.body.name, "Shevchenko Taras");
  assert.equal((await request(app).get(`/api/tasks/${t2!.id}/ua-card/${late!.id}`).set("Cookie", cookie)).status, 400, "не в списку");

  // ступінь 2: кроки — дані ✓, подано ○, внесено ○
  const g2 = await request(app).get(`/api/tasks/${t2!.id}`).set("Cookie", cookie);
  const row = g2.body.resolution.context.ua.rows[0];
  assert.deepEqual(row.steps, { data: true, submitted: false, entered: false });
  const sub = await request(app).post(`/api/tasks/${t2!.id}/action/ua_submitted.${w!.id}`).set("Cookie", cookie).set(H).send({});
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  assert.ok(((await db.select().from(tasksTable).where(eq(tasksTable.id, t2!.id)))[0]?.autoParams as any).workers[0].submittedAt);

  // підтвердження → документ у профілі → перерахунок → людина зникає, задача auto_resolved
  const m2 = await uaUploadConfirmation(t2!, w!.id, { relPath: "worker-documents/x.pdf", fileName: "pow.pdf", mime: "application/pdf" }, today, { adminId: vladaId });
  assert.match(m2, /внесено/);
  const docs = await db.select().from(workerDocumentsTable).where(and(eq(workerDocumentsTable.workerId, w!.id), eq(workerDocumentsTable.docTypeId, (await ensureDocumentType("powiadomienie_ua")).id)));
  assert.equal(docs.length, 1); assert.equal(docs[0]?.status, "present"); assert.equal(String(docs[0]?.submittedAt), today); assert.equal(docs[0]?.employerCompanyId, es!.id);
  // «праця від» — перший робочий день з картки форми, а не дата подання (#71)
  assert.equal(String(docs[0]?.validFrom), start); assert.equal(String(docs[0]?.issuedAt), today);
  const [t2b] = await db.select().from(tasksTable).where(eq(tasksTable.id, t2!.id));
  assert.equal(t2b?.status, "auto_resolved");
  assert.equal((await recomputeWorkerLegality(w!.id, today))?.obligations[0]?.satisfied, true);
});

test("powiadomienie UA: графікова подає сама з задачі ступеня 1 — «подано» + підтвердження закривають задачу без ступеня 2", opts, async () => {
  ensureUploadDirs();
  const { adminId: schedulerId, cookie } = await seedAdmin({ name: "Grafikowa" });
  const { adminId: vladaId } = await seedAdmin({ name: "Vlada", isMain: true });
  await db.update(taskAutoRulesTable).set({ params: { stage1Days: 1, stage2AdminId: vladaId } }).where(eq(taskAutoRulesTable.code, "ua_notification"));
  const [es] = await db.insert(companiesTable).values({ name: "ES", nip: "1111111111", regon: "222", pkd: "78.10.Z", street: "Lipowa 1", postalCode: "20-000", city: "Lublin" }).returning();
  const [f] = await db.insert(factoriesTable).values({ name: "AGRAM", shiftCount: 2, schedulerAdminId: schedulerId, companyId: es!.id, address: "Motycz 1", contractDuties: "pakowanie owoców", legalName: "AGRAM SPÓŁKA AKCYJNA", uaStanowisko: "Pakowacz" }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Bondar Ivan", nationality: "ukraine", companyId: es!.id, factoryId: f!.id, isActive: true, firstWorkDate: addDaysStr(today, -1), gender: "male", birthDate: "1991-03-03", notifyHours: 160 }).returning();
  await db.insert(workerDocumentsTable).values({ workerId: w!.id, docTypeId: (await ensureDocumentType("status_ukr")).id, title: "UKR", status: "present" });
  await db.insert(workerQuestionnairesTable).values({ workerId: w!.id, status: "verified", passportNumber: "FE654321", citizenship: "UKR" });
  await recomputeWorkerLegality(w!.id, today);
  await syncUaNotificationTasks(today);
  const [t1] = await db.select().from(tasksTable).where(and(eq(tasksTable.source, UA_SOURCE), like(tasksTable.sourceKey, `ua1:${schedulerId}%`)));
  assert.ok(t1); assert.equal((t1!.autoParams as any).stage, 1);

  // у ступені 1 — ті самі інструменти, що й у ступені 2: дані зібрано, картка, «подано»
  const g = await request(app).get(`/api/tasks/${t1!.id}`).set("Cookie", cookie);
  assert.equal(g.status, 200);
  const row = g.body.resolution.context.ua.rows[0];
  assert.deepEqual(row.steps, { data: true, submitted: false, entered: false }, `бракує: ${row.missing.join(", ")}`);
  const codes = g.body.resolution.actions.map((a: any) => a.code);
  assert.ok(codes.includes(`ua_card.${w!.id}.${es!.id}`) && codes.includes(`ua_submitted.${w!.id}.${es!.id}`) && codes.includes("ua_send_all"), codes.join(","));
  assert.equal((await request(app).get(`/api/tasks/${t1!.id}/ua-card/${w!.id}`).set("Cookie", cookie)).status, 200);
  const sub = await request(app).post(`/api/tasks/${t1!.id}/action/ua_submitted.${w!.id}.${es!.id}`).set("Cookie", cookie).set(H).send({});
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  // подану самою людину «Вислати всіх» уже не бере (інакше Влада подала б її вдруге)
  const g1 = await request(app).get(`/api/tasks/${t1!.id}`).set("Cookie", cookie);
  assert.ok(!g1.body.resolution.actions.some((a: any) => a.code === "ua_send_all"));
  const [t1s] = await db.select().from(tasksTable).where(eq(tasksTable.id, t1!.id));
  await assert.rejects(uaSend(t1s!, null, { adminId: schedulerId, name: "Grafikowa" }), /вже подано/);

  // підтвердження прямо з задачі ступеня 1 → документ у профілі на фірму рядка → задача закрита, ступінь 2 не створено
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
  const up = await request(app).post(`/api/tasks/${t1!.id}/ua-upload/${w!.id}`).set("Cookie", cookie).set(H)
    .field("submittedAt", today).field("companyId", String(es!.id)).attach("file", pdf, { filename: "pow.pdf", contentType: "application/pdf" });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const docs = await db.select().from(workerDocumentsTable).where(and(eq(workerDocumentsTable.workerId, w!.id), eq(workerDocumentsTable.docTypeId, (await ensureDocumentType("powiadomienie_ua")).id)));
  assert.equal(docs.length, 1); assert.equal(docs[0]?.employerCompanyId, es!.id);
  assert.equal((await db.select().from(tasksTable).where(eq(tasksTable.id, t1!.id)))[0]?.status, "auto_resolved");
  assert.equal((await db.select().from(tasksTable).where(and(eq(tasksTable.source, UA_SOURCE), like(tasksTable.sourceKey, `ua2:%`)))).length, 0, "Владі нічого не пішло");
});

test("powiadomienie UA: людина з фолбеку переїжджає до відповідальної фабрики (#75); «не потрібно» знімає її зі списку й повертає (#74)", opts, async () => {
  const { adminId: fbId } = await seedAdmin({ name: "Fallback" });
  const { adminId: respId } = await seedAdmin({ name: "Odpowiedzialna" });
  const { cookie } = await seedAdmin({ name: "Main", isMain: true });
  await db.update(taskAutoRulesTable).set({ params: { stage1Days: 1, stage2AdminId: null }, fallbackAdminId: fbId }).where(eq(taskAutoRulesTable.code, "ua_notification"));
  const [es] = await db.insert(companiesTable).values({ name: "ESO" }).returning();
  const [f] = await db.insert(factoriesTable).values({ name: "SUSHI", companyId: es!.id }).returning(); // ні графікової, ні відповідальної
  const [w] = await db.insert(workersTable).values({ fullName: "Bulba Iryna", nationality: "ukraine", companyId: es!.id, factoryId: f!.id, isActive: true, firstWorkDate: addDaysStr(today, -1) }).returning();
  await db.insert(workerDocumentsTable).values({ workerId: w!.id, docTypeId: (await ensureDocumentType("status_ukr")).id, title: "UKR", status: "present" });
  await recomputeWorkerLegality(w!.id, today);
  await syncUaNotificationTasks(today);
  const open1 = async (adminId: number) => (await db.select().from(tasksTable).where(and(eq(tasksTable.source, UA_SOURCE), like(tasksTable.sourceKey, `ua1:${adminId}:%`))))
    .filter(t => ["open", "in_progress", "review"].includes(t.status));
  assert.deepEqual((await open1(fbId)).flatMap(t => (t.autoParams as any).workers.map((x: any) => x.id)), [w!.id], "без людей фабрики — фолбек правила");

  // фабриці вказали відповідальну → наступний синк переносить рядок
  await db.update(factoriesTable).set({ responsibleAdminId: respId }).where(eq(factoriesTable.id, f!.id));
  await syncUaNotificationTasks(today);
  assert.equal((await open1(fbId)).length, 0, "у фолбеку більше нікого — задача закрита");
  const moved = await open1(respId);
  assert.deepEqual(moved.flatMap(t => (t.autoParams as any).workers.map((x: any) => x.id)), [w!.id]);

  // «не потрібно» з причиною → людина зникає й не повертається; причина обовʼязкова
  assert.equal((await request(app).post(`/api/workers/${w!.id}/ua-skip`).set("Cookie", cookie).set(H).send({ companyId: es!.id })).status, 400);
  const skip = await request(app).post(`/api/workers/${w!.id}/ua-skip`).set("Cookie", cookie).set(H).send({ companyId: es!.id, reason: "студент денних студій" });
  assert.equal(skip.status, 200, JSON.stringify(skip.body));
  assert.equal((await open1(respId)).length, 0);
  await syncUaNotificationTasks(today);
  assert.equal((await open1(respId)).length, 0, "не повертається нічним синком");
  const leg = await request(app).get(`/api/workers/${w!.id}/legality`).set("Cookie", cookie);
  assert.equal(leg.body.obligations?.[0]?.params?.skipped?.reason ?? leg.body.legality?.obligations?.[0]?.params?.skipped?.reason, "студент денних студій");
  // «Повернути» → знову в списку
  assert.equal((await request(app).delete(`/api/workers/${w!.id}/ua-skip?companyId=${es!.id}`).set("Cookie", cookie).set(H)).status, 200);
  assert.deepEqual((await open1(respId)).flatMap(t => (t.autoParams as any).workers.map((x: any) => x.id)), [w!.id]);
});

test("звільнення: świadectwo НЕ видається навіть з активним шаблоном (рішення 10.09.2026); zaświadczenie на підписану умову → задача send_sign → лінк у Telegram, статус sent", opts, async (t) => {
  ensureUploadDirs();
  const prevUrl = process.env.WEB_APP_URL;
  process.env.WEB_APP_URL = "https://panel.test"; // лінк на підпис будується з адреси панелі
  t.after(() => { if (prevUrl === undefined) delete process.env.WEB_APP_URL; else process.env.WEB_APP_URL = prevUrl; });
  const { adminId: schedulerId, cookie } = await seedAdmin({ name: "Grafikowa" });
  const [es] = await db.insert(companiesTable).values({ name: "ES", legalName: "Eurosupport Group Sp. z o.o.", nip: "1111111111", street: "Lipowa", houseNumber: "1", postalCode: "20-000", city: "Lublin" } as any).returning();
  const [f] = await db.insert(factoriesTable).values({ name: "AGRAM", shiftCount: 2, schedulerAdminId: schedulerId, companyId: es!.id, contractDuties: "pakowanie" }).returning();
  const sig = (k: string) => `<div style="width:200px;height:60px;border:1px dashed #999;">{%${k}%}</div>`;
  await db.insert(documentTemplatesTable).values([
    { kind: "swiadectwo", title: "Świadectwo pracy", isBase: true, scope: "all", body: { pl: "<h1>ŚWIADECTWO</h1><p>{%Imię%}</p>" } },
    { kind: "zaswiadczenie", title: "Zaświadczenie", isBase: true, scope: "all", body: { pl: `<p>Zaświadczenie {%Nazwisko%} {%Data rozpoczęcia pracy%}–{%Data zakończenia pracy%}</p>${sig("Podpis odręczny pracodawcy")}${sig("Podpis odręczny pracownika")}` } },
  ]);
  const [w] = await db.insert(workersTable).values({ fullName: "Bondar Olena", firstName: "Olena", lastName: "Bondar", factoryId: f!.id, companyId: es!.id, isActive: true, telegramId: "77900" } as any).returning();
  await db.insert(contractsTable).values({ workerId: w!.id, factoryId: f!.id, companyId: es!.id, status: "signed", dateFrom: addDaysStr(today, -40), dateTo: addDaysStr(today, 30), data: {} });
  const fireDate = addDaysStr(today, -1);
  const r = await fireWorker({ workerId: w!.id, date: fireDate, adminId: schedulerId, source: "web" });
  assert.ok(r.ok);
  // генерація йде best-effort після відповіді — дочекатись задачі zaświadczenia з документом
  let task: typeof tasksTable.$inferSelect | undefined;
  for (let i = 0; i < 80 && !task?.contractId; i++) { await new Promise(r => setTimeout(r, 250)); task = (await db.select().from(tasksTable)).find(t => t.source === "auto:termination_doc" && (t.autoParams as any)?.docKind === "zaswiadczenie"); }
  assert.ok(task?.contractId, "задача zaświadczenia з документом"); assert.equal(task!.assigneeAdminId, schedulerId);
  assert.ok(!(await db.select().from(tasksTable)).some(t => t.sourceKey?.startsWith("termdoc:")), "świadectwo-задачі нема");
  const [c] = await db.select().from(contractsTable).where(eq(contractsTable.id, task!.contractId!));
  assert.equal(c?.status, "approved"); assert.equal(String(c?.dateTo), fireDate);
  const files = await db.select().from(contractFilesTable).where(eq(contractFilesTable.contractId, c!.id));
  assert.equal(files.length, 1); assert.ok(files[0]?.unsignedPath);
  const g = await request(app).get(`/api/tasks/${task!.id}`).set("Cookie", cookie);
  assert.equal(g.status, 200);
  assert.ok(g.body.resolution.actions.some((a: any) => a.code === "send_sign" && a.primary), JSON.stringify(g.body.resolution.actions));
  assert.ok((await collectCandidates(today)).some(x => x.sourceKey === task!.sourceKey), "поки не надіслано — кандидат живе");
  const before = sent.length;
  const msg = await runTaskAction(task!, "send_sign", { adminId: schedulerId, name: "Grafikowa" });
  assert.match(msg, /Telegram|лінк/i);
  assert.ok(sent.length > before, "лінк пішов у бот");
  const [c2] = await db.select().from(contractsTable).where(eq(contractsTable.id, c!.id));
  assert.equal(c2?.status, "sent"); assert.ok(c2?.sentAt);
  assert.ok(!(await collectCandidates(today)).some(x => x.sourceKey === task!.sourceKey), "надіслано — кандидата нема (нічний прогін закриє)");
  void deliverTerminationDoc;
});
