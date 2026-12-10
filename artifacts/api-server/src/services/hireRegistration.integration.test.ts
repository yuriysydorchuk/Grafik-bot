// Зголошення нового працівника (services/hireRegistration.ts): імпорт підписаної умови →
// задача виконавцю ZUS; студент до 26 → варіант «лише Gratyfikant» без ZUS; внесення ZUA
// через API → задача закривається одразу (documentEvents); нічний синк не плодить дублів.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { app, hasTestDb, resetDb, closeDb, seedAdmin, db, workersTable, factoriesTable, companiesTable, documentTypesTable, tasksTable } from "../test/harness.ts";
import { ensureUploadDirs } from "../lib/uploads.ts";
import { startHireRegistrationFlow, openHireTasksStillPending, resolveHireTasksNow, HIRE_SOURCE } from "./hireRegistration.ts";
import { workerDocumentsTable, contractsTable, taskAutoRulesTable } from "../test/harness.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" } as const;
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "latin1");

let owner = "";
beforeEach(async () => { if (!hasTestDb) return; await resetDb(); ensureUploadDirs(); owner = (await seedAdmin({ role: "owner", isMain: true })).cookie; });
after(async () => { if (hasTestDb) await closeDb(); });

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const hireTasks = (workerId: number) => db.select().from(tasksTable).where(and(eq(tasksTable.source, HIRE_SOURCE), eq(tasksTable.workerId, workerId)));

// force=1 — друга умова тієї ж фірми/фабрики/періоду поруч із підписаною з файлом (з 29.10.2026 імпорт
// без force прикріплює скан до наявної й не створює дубля, routes/contracts.ts)
async function importContract(workerId: number, factoryId: number, companyId: number, force = false) {
  let q = request(app).post(`/api/workers/${workerId}/contracts/import`).set("Cookie", owner).set(H)
    .field("factoryId", String(factoryId)).field("companyId", String(companyId)).field("dateFrom", "2026-10-05");
  if (force) q = q.field("force", "1");
  const r = await q.attach("file", PDF, "umowa.pdf");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await wait(300); // хук best-effort, після відповіді
  return r.body.id as number;
}

test("підписана умова → задача «зголосити» з ZUA; ZUA в профілі закриває її одразу; синк без дублів", opts, async () => {
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: co!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Erik A", factoryId: fa!.id, companyId: co!.id, isActive: true, nationality: "ukraine", birthDate: "1990-05-05" }).returning();
  const [zua] = await db.insert(documentTypesTable).values({ code: "zus_zua", name: "ZUS ZUA", required: false, hasExpiry: false }).returning();

  const contractId = await importContract(w!.id, fa!.id, co!.id);
  let tasks = await hireTasks(w!.id);
  assert.equal(tasks.length, 1, "одна задача на працівник×фірма");
  const t = tasks[0]!;
  assert.match(t.title, /Зголосити нового працівника \(ZUS ZUA, ES\)/);
  assert.equal(t.status, "open"); assert.equal(t.contractId, contractId); assert.equal(t.sourceKey, `hire:${w!.id}:${co!.id}`);
  const p = t.autoParams as Record<string, unknown>;
  assert.equal(p.companyId, co!.id); assert.equal(p.student26, false); assert.equal(p.docTypeCode, "zus_zua");
  const steps = (t.checklist as { text: string; auto?: string }[]).map(s => s.text);
  assert.ok(steps.some(s => /Зголосити до ZUS \(ZUA, ES\)/.test(s)), steps.join(" | "));
  assert.ok(steps.some(s => /Gratyfikant/.test(s)));
  assert.ok((t.checklist as { auto?: string }[]).some(s => s.auto === "entered"));

  // повторний виклик по тій самій умові — дубля нема; нічний синк тримає задачу відкритою
  assert.equal(await startHireRegistrationFlow([contractId], null), 0);
  assert.equal((await openHireTasksStillPending()).length, 1);

  // ZUA внесено (API → documentChanged → resolveHireTasksNow) → auto_resolved
  const d = await request(app).post(`/api/workers/${w!.id}/documents`).set("Cookie", owner).set(H).send({ docTypeId: zua!.id, issuedAt: "2026-10-06" });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  tasks = await hireTasks(w!.id);
  assert.equal(tasks[0]!.status, "auto_resolved", "ZUA в профілі закриває задачу");
  assert.match(tasks[0]!.resolutionNote ?? "", /ZUA/);
  assert.equal((await openHireTasksStillPending()).length, 0);
});

test("студент до 26 → задача «лише Gratyfikant», без кроку ZUS і без авто-закриття документом", opts, async () => {
  const [co] = await db.insert(companiesTable).values({ name: "ESO" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "Andros", companyId: co!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Stud B", factoryId: fa!.id, companyId: co!.id, isActive: true, nationality: "ukraine", isStudent: true, birthDate: "2004-01-15" }).returning();
  const [zua] = await db.insert(documentTypesTable).values({ code: "zus_zua", name: "ZUS ZUA", required: false, hasExpiry: false }).returning();

  await importContract(w!.id, fa!.id, co!.id);
  const [t] = await hireTasks(w!.id);
  assert.ok(t, "задача створена");
  assert.match(t!.title, /студент до 26, лише Gratyfikant \(ESO\)/);
  const p = t!.autoParams as Record<string, unknown>;
  assert.equal(p.student26, true); assert.equal(p.docTypeCode, undefined);
  const steps = (t!.checklist as { text: string; auto?: string }[]);
  assert.ok(steps.some(s => /до ZUS НЕ зголошувати/.test(s.text)));
  assert.ok(!steps.some(s => /Зголосити до ZUS/.test(s.text)));
  assert.ok(!steps.some(s => s.auto), "без auto-кроку — закриває офіс вручну");
  assert.match(t!.description ?? "", /Студент до 26: ТАК/);
  assert.match(t!.description ?? "", /⚠ Студент до 26 — до ZUS не зголошувати/);

  // документ ZUA студенту задачу не закриває (вона про Gratyfikant)
  await request(app).post(`/api/workers/${w!.id}/documents`).set("Cookie", owner).set(H).send({ docTypeId: zua!.id, issuedAt: "2026-10-06" });
  assert.equal((await hireTasks(w!.id))[0]!.status, "open");
  assert.equal((await openHireTasksStillPending()).length, 1);
});

test("ZUA цієї фірми вже в профілі до підпису → крок «перевірити», без повторної подачі", opts, async () => {
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: co!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Old C", factoryId: fa!.id, companyId: co!.id, isActive: true, nationality: "ukraine", birthDate: "1988-02-02" }).returning();
  const [zua] = await db.insert(documentTypesTable).values({ code: "zus_zua", name: "ZUS ZUA", required: false, hasExpiry: false }).returning();
  await request(app).post(`/api/workers/${w!.id}/documents`).set("Cookie", owner).set(H).send({ docTypeId: zua!.id, issuedAt: "2026-01-10" });

  await importContract(w!.id, fa!.id, co!.id);
  const [t] = await hireTasks(w!.id);
  assert.ok(t);
  const steps = (t!.checklist as { text: string; auto?: string }[]);
  assert.ok(steps.some(s => /Зголошення \(ZUA\/ZZA\) вже в профілі \(10\.01\.2026\)/.test(s.text)), steps.map(s => s.text).join(" | "));
  assert.ok(!steps.some(s => s.auto));
  assert.equal((t!.autoParams as Record<string, unknown>).docTypeCode, undefined);
});

test("ревʼю codex: missing-рядок ZUA, заповнений після задачі, закриває її; вимкнене правило — без задачі; скасована умова A при чинній B — задача лишається", opts, async () => {
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: co!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Miss D", factoryId: fa!.id, companyId: co!.id, isActive: true, nationality: "ukraine", birthDate: "1991-03-03" }).returning();
  const [zua] = await db.insert(documentTypesTable).values({ code: "zus_zua", name: "ZUS ZUA", required: false, hasExpiry: false }).returning();
  // запрошений раніше порожній рядок (missing) — створений ДО задачі
  const [miss] = await db.insert(workerDocumentsTable).values({ workerId: w!.id, docTypeId: zua!.id, title: "ZUS ZUA", status: "missing" }).returning();
  await wait(50);
  const a = await importContract(w!.id, fa!.id, co!.id);
  const b = await importContract(w!.id, fa!.id, co!.id, true);
  let tasks = await hireTasks(w!.id);
  assert.equal(tasks.length, 1, "дві умови однієї фірми — одна задача"); assert.equal(tasks[0]!.contractId, a);
  // умову A скасовано → задача перепривʼязується до чинної B, не закривається
  await db.update(contractsTable).set({ status: "cancelled" }).where(eq(contractsTable.id, a));
  const pending = await openHireTasksStillPending();
  assert.equal(pending.length, 1); assert.equal((await hireTasks(w!.id))[0]!.contractId, b);
  // missing-рядок заповнили після задачі → закривається (критерій без часових міток)
  await db.update(workerDocumentsTable).set({ status: "present", issuedAt: "2026-10-07", updatedAt: new Date() }).where(eq(workerDocumentsTable.id, miss!.id));
  assert.equal(await resolveHireTasksNow(w!.id), 1);
  assert.equal((await hireTasks(w!.id))[0]!.status, "auto_resolved");
  // закрита задача звільняє ключ: нова умова → нова задача з тим самим ключем
  const c = await importContract(w!.id, fa!.id, co!.id, true);
  tasks = await hireTasks(w!.id);
  assert.equal(tasks.length, 2); assert.equal(tasks.find(t => t.status === "open")?.contractId, c);
  assert.equal(tasks.find(t => t.status === "open")?.sourceKey, `hire:${w!.id}:${co!.id}`);
  // вимкнене правило — задача не створюється
  await db.insert(taskAutoRulesTable).values({ code: "hire_zus", enabled: false, leadDays: 7, params: {} });
  const [w2] = await db.insert(workersTable).values({ fullName: "Off E", factoryId: fa!.id, companyId: co!.id, isActive: true, nationality: "ukraine", birthDate: "1991-03-03" }).returning();
  await importContract(w2!.id, fa!.id, co!.id);
  assert.equal((await hireTasks(w2!.id)).length, 0);
});

test("ZZA (лише zdrowotne) закриває задачу зголошення так само, як ZUA (зголошення #13)", opts, async () => {
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: co!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Zza Tylko", factoryId: fa!.id, companyId: co!.id, isActive: true, nationality: "ukraine", birthDate: "1990-05-05" }).returning();
  await db.insert(documentTypesTable).values({ code: "zus_zua", name: "ZUS ZUA", required: false, hasExpiry: false });
  const [zza] = await db.insert(documentTypesTable).values({ code: "zus_zza", name: "ZUS ZZA", required: false, hasExpiry: false }).returning();
  await importContract(w!.id, fa!.id, co!.id);
  assert.equal((await hireTasks(w!.id))[0]!.status, "open");
  const d = await request(app).post(`/api/workers/${w!.id}/documents`).set("Cookie", owner).set(H).send({ docTypeId: zza!.id, issuedAt: "2026-10-06" });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal((await hireTasks(w!.id))[0]!.status, "auto_resolved", "ZZA в профілі закриває задачу");
});

test("PATCH /workers/:id: зміна фабрики тягне фірму фабрики; multi-firm і явна фірма — без автозміни (зголошення #28)", opts, async () => {
  const [es] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [eso] = await db.insert(companiesTable).values({ name: "ESO" }).returning();
  const [a] = await db.insert(factoriesTable).values({ name: "A-ES", companyId: es!.id }).returning();
  const [b] = await db.insert(factoriesTable).values({ name: "B-ESO", companyId: eso!.id }).returning();
  const [multi] = await db.insert(factoriesTable).values({ name: "SUSHI", companyId: es!.id, multiFirm: true } as any).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Firma Za Fabryka", factoryId: a!.id, companyId: es!.id, isActive: true }).returning();
  const patch = (body: object) => request(app).patch(`/api/workers/${w!.id}`).set("Cookie", owner).set(H).send(body);

  const r1 = await patch({ factoryId: b!.id });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.deepEqual([r1.body.companyId, r1.body.autoCompany], [eso!.id, { id: eso!.id, name: "ESO" }], "фірма нової фабрики");
  // та сама фабрика ще раз — нічого не міняємо
  assert.equal((await patch({ factoryId: b!.id })).body.autoCompany, null);
  // multi-firm фабрика — фірму вибирають самі
  const r3 = await patch({ factoryId: multi!.id });
  assert.deepEqual([r3.body.companyId, r3.body.autoCompany], [eso!.id, null]);
  // явно вказана інша фірма в тому ж збереженні — поважаємо її
  const r4 = await patch({ factoryId: a!.id, companyId: eso!.id });
  assert.deepEqual([r4.body.companyId, r4.body.autoCompany], [eso!.id, null], "фірму передано явно (форма редагування) — лишається вибрана");
});

test("пари ZUS (#16): звільняли й узяли знову — стара ZUA, закрита ZWUA, не рахується зголошенням; старий ZWUA не гасить нову задачу виреєстрування", opts, async () => {
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: co!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Powrot Jan", factoryId: fa!.id, companyId: co!.id, isActive: true, nationality: "ukraine", birthDate: "1990-05-05" }).returning();
  const [zua] = await db.insert(documentTypesTable).values({ code: "zus_zua", name: "ZUS ZUA", required: false, hasExpiry: false }).returning();
  const [zwua] = await db.insert(documentTypesTable).values({ code: "zus_zwua", name: "ZUS ZWUA", required: false, hasExpiry: false }).returning();
  const addDoc = async (docTypeId: number, issuedAt: string) => {
    const r = await request(app).post(`/api/workers/${w!.id}/documents`).set("Cookie", owner).set(H).send({ docTypeId, issuedAt, employerCompanyId: co!.id });
    assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id as number;
  };
  // перший найм: зголошений 01.03, виреєстрований 11.06
  const oldZua = await addDoc(zua!.id, "2026-03-01");
  const oldZwua = await addDoc(zwua!.id, "2026-06-11");

  // нова умова після повернення → задача вимагає НОВОГО зголошення (а не «ZUA вже є — перевірити»)
  await importContract(w!.id, fa!.id, co!.id);
  let [t] = await hireTasks(w!.id);
  assert.ok(t, "задача зголошення");
  assert.equal((t!.autoParams as Record<string, unknown>).docTypeCode, "zus_zua", "стара ZUA закрита ZWUA — потрібне нове зголошення");
  assert.equal(t!.status, "open");

  const newZua = await addDoc(zua!.id, "2026-10-05");
  [t] = await hireTasks(w!.id);
  assert.equal(t!.status, "auto_resolved", "нове зголошення закриває задачу");

  // профіль: кожен документ зі своїм станом пари
  const docs = (await request(app).get(`/api/workers/${w!.id}/documents`).set("Cookie", owner)).body as any[];
  const z = (id: number) => docs.find(d => d.id === id).zus;
  assert.deepEqual([z(oldZua).status, z(oldZua).until], ["closed", "2026-06-11"]);
  assert.deepEqual([z(oldZwua).kind, z(oldZwua).closesId, z(oldZwua).regDate], ["dereg", oldZua, "2026-03-01"]);
  assert.deepEqual([z(newZua).status, z(newZua).needsDereg], ["open", false]);

  // друге звільнення: старий ZWUA (11.06) задачу виреєстрування НЕ закриває; чинне зголошення → «потрібна ZWUA»
  const { fireWorker } = await import("./workerFire.ts");
  assert.equal((await fireWorker({ workerId: w!.id, date: "2026-10-20", adminId: null, source: "web" })).ok, true);
  await wait(500);
  const zwuaTasks = () => db.select().from(tasksTable).where(and(eq(tasksTable.source, "auto:termination_zus"), eq(tasksTable.workerId, w!.id)));
  assert.equal((await zwuaTasks())[0]?.status, "open");
  const { runAutoTasks } = await import("./taskAutoRules.ts");
  await runAutoTasks("2026-10-21");
  assert.equal((await zwuaTasks())[0]!.status, "open", "нічний синк не закриває задачу старим ZWUA");
  const docs2 = (await request(app).get(`/api/workers/${w!.id}/documents`).set("Cookie", owner)).body as any[];
  assert.equal(docs2.find(d => d.id === newZua).zus.needsDereg, true);
  // новий ZWUA (21.10) закриває і зголошення, і задачу
  await addDoc(zwua!.id, "2026-10-21");
  assert.equal((await zwuaTasks())[0]!.status, "auto_resolved");
  const docs3 = (await request(app).get(`/api/workers/${w!.id}/documents`).set("Cookie", owner)).body as any[];
  assert.deepEqual([docs3.find(d => d.id === newZua).zus.status, docs3.find(d => d.id === newZua).zus.until], ["closed", "2026-10-21"]);
});

test("звірка дат (#25): умова ≠ powiadomienie ≠ ZUA → start_mismatch; ZWUA не наступним днем після звільнення → zwua_mismatch; узгоджені дати — без попереджень", opts, async () => {
  const { workerDateWarnings } = await import("./dateChecks.ts");
  const { workerDocumentsTable, contractsTable } = await import("@workspace/db");
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning();
  const [fa] = await db.insert(factoriesTable).values({ name: "LST", companyId: co!.id }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Daty Jan", factoryId: fa!.id, companyId: co!.id, isActive: true, nationality: "ukraine" }).returning();
  const [zua] = await db.insert(documentTypesTable).values({ code: "zus_zua", name: "ZUS ZUA", required: false, hasExpiry: false }).returning();
  const [zwua] = await db.insert(documentTypesTable).values({ code: "zus_zwua", name: "ZUS ZWUA", required: false, hasExpiry: false }).returning();
  const [pow] = await db.insert(documentTypesTable).values({ code: "powiadomienie_ua", name: "Powiadomienie", required: false, hasExpiry: false }).returning();
  await db.insert(contractsTable).values({ workerId: w!.id, factoryId: fa!.id, companyId: co!.id, status: "signed", dateFrom: "2026-10-21", data: {} });
  const doc = (docTypeId: number, extra: Record<string, unknown>) => db.insert(workerDocumentsTable).values({ workerId: w!.id, docTypeId, title: "x", status: "present", employerCompanyId: co!.id, ...extra } as any).returning();
  const [zuaDoc] = await doc(zua!.id, { issuedAt: "2026-10-21" });
  assert.deepEqual(await workerDateWarnings(w!.id), [], "умова і ZUA з 21.10 — узгоджено");
  const [powDoc] = await doc(pow!.id, { attrs: { dateFromActual: "2026-10-23" } });
  const w1 = await workerDateWarnings(w!.id);
  assert.deepEqual(w1.map(x => x.code), ["start_mismatch"]);
  assert.deepEqual([(w1[0] as any).umowa, (w1[0] as any).powiadomienie, (w1[0] as any).zua, w1[0]!.companyName], ["2026-10-21", "2026-10-23", "2026-10-21", "ES"]);
  await db.update(workerDocumentsTable).set({ attrs: { dateFromActual: "2026-10-21" } } as any).where(eq(workerDocumentsTable.id, powDoc!.id));
  assert.deepEqual(await workerDateWarnings(w!.id), []);
  // сталий пакет (без фабрики), підписаний ДО першого дня, — не «умова» для звірки (#82)
  await db.insert(contractsTable).values({ workerId: w!.id, factoryId: null, companyId: co!.id, status: "signed", dateFrom: "2026-10-20", data: {} });
  assert.deepEqual(await workerDateWarnings(w!.id), [], "пакет 20.10 при умові й powiadomieniu з 21.10 — без попередження");

  // звільнено 30.10, ZWUA внесли з 05.11 → має бути 31.10
  await db.update(workersTable).set({ isActive: false, status: "fired", firedAt: new Date("2026-10-30T12:00:00") } as any).where(eq(workersTable.id, w!.id));
  const [zwuaDoc] = await doc(zwua!.id, { issuedAt: "2026-11-05" });
  const w2 = await workerDateWarnings(w!.id);
  assert.deepEqual(w2.map(x => x.code), ["zwua_mismatch"]);
  assert.deepEqual([(w2[0] as any).zwua, (w2[0] as any).expected], ["2026-11-05", "2026-10-31"]);
  await db.update(workerDocumentsTable).set({ issuedAt: "2026-10-31" } as any).where(eq(workerDocumentsTable.id, zwuaDoc!.id));
  assert.deepEqual(await workerDateWarnings(w!.id), []);
  void zuaDoc;
  const api = await request(app).get(`/api/workers/${w!.id}/date-checks`).set("Cookie", owner);
  assert.equal(api.status, 200); assert.deepEqual(api.body.warnings, []);
});
