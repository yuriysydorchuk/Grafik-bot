// Анкета → профіль: поля-двійники (nationality ← citizenship MRZ, gender ← sex) підтягуються
// при збереженні/верифікації анкети; ручне значення профілю не затирається, якщо поле
// анкети не змінювали; is_student анкети НЕ синкається (payroll-інваріант).
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { eq } from "drizzle-orm";
import { app, hasTestDb, resetDb, closeDb, seedAdmin, db, workersTable, workerLegalityTable } from "../test/harness.ts";
import { seedLegalizationCatalog } from "../services/legalizationSeed.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
beforeEach(async () => { if (hasTestDb) { await resetDb(); await seedLegalizationCatalog(); } });
after(async () => { if (hasTestDb) await closeDb(); });
const H = { "X-Requested-With": "grafik" };

test("PUT questionnaire: citizenship P0L (OCR) → nationality poland, sex M → gender male; легальність перерахована", opts, async () => {
  const owner = await seedAdmin({ role: "owner" });
  const [w] = await db.insert(workersTable).values({ fullName: "Sydorchuk Test", isActive: true }).returning();
  const r = await request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send({ citizenship: "P0L", sex: "M" });
  assert.equal(r.status, 200);
  const [after1] = await db.select({ nationality: workersTable.nationality, gender: workersTable.gender, isStudent: workersTable.isStudent }).from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(after1?.nationality, "poland"); assert.equal(after1?.gender, "male");
  const [lg] = await db.select().from(workerLegalityTable).where(eq(workerLegalityTable.workerId, w!.id));
  assert.equal(lg?.stay, "legal"); assert.equal(lg?.work, "legal", "громадянин PL → побут/праця легально одразу після збереження анкети (умова — окрема вісь)");

  // ручна правка профілю живе, поки саме це поле анкети не змінили
  await db.update(workersTable).set({ nationality: "ukraine" }).where(eq(workersTable.id, w!.id));
  await request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send({ birthPlace: "Lublin" });
  const [after2] = await db.select({ nationality: workersTable.nationality }).from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(after2?.nationality, "ukraine", "збереження інших полів анкети не затирає ручну національність");
  await request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send({ citizenship: "UKR" });
  const [after3] = await db.select({ nationality: workersTable.nationality }).from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(after3?.nationality, "ukraine");
  await request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send({ citizenship: "POL" });
  const [after4] = await db.select({ nationality: workersTable.nationality }).from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(after4?.nationality, "poland", "явна зміна громадянства в анкеті виграє");

  // номер і строк паспорта з анкети → рядок документа «Paszport»
  const { documentTypesTable, workerDocumentsTable } = await import("../test/harness.ts");
  const [pt] = await db.select({ id: documentTypesTable.id }).from(documentTypesTable).where(eq(documentTypesTable.code, "passport"));
  const [pdoc] = await db.insert(workerDocumentsTable).values({ workerId: w!.id, docTypeId: pt!.id, title: "Paszport", status: "present" }).returning();
  await request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send({ passportNumber: "FE1234567", passportExpiresAt: "2033-05-11" });
  const [pAfter] = await db.select({ number: workerDocumentsTable.number, expiresAt: workerDocumentsTable.expiresAt }).from(workerDocumentsTable).where(eq(workerDocumentsTable.id, pdoc!.id));
  assert.equal(pAfter?.number, "FE1234567"); assert.equal(pAfter?.expiresAt, "2033-05-11");

  // isStudent анкети не чіпає payroll-поле профілю
  await request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send({ isStudent: true });
  const [after5] = await db.select({ isStudent: workersTable.isStudent }).from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(after5?.isStudent, false);

  // ім'я/прізвище: профіль віддає їх модалці анкети, а порожні з модалки НЕ обнуляють профіль
  // (до 14.10.2026 GET /workers/:id їх не віддавав → «Зберегти» в анкеті стирало ім'я)
  await db.update(workersTable).set({ firstName: "Taras", lastName: "Kowalenko", middleName: "Ivan" }).where(eq(workersTable.id, w!.id));
  const prof = await request(app).get(`/api/workers/${w!.id}`).set("Cookie", owner.cookie);
  assert.equal(prof.body.firstName, "Taras"); assert.equal(prof.body.lastName, "Kowalenko");
  await request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send({ firstName: "", middleName: "", lastName: " " });
  const [after6] = await db.select({ firstName: workersTable.firstName, middleName: workersTable.middleName, lastName: workersTable.lastName }).from(workersTable).where(eq(workersTable.id, w!.id));
  assert.equal(after6?.firstName, "Taras"); assert.equal(after6?.lastName, "Kowalenko");
  assert.equal(after6?.middleName, null, "друге ім'я очистити можна");
});

// #85 (15.12.2026): у профілі — країна громадянства; регіон для правил легальності виводиться з неї
test("#85: країна громадянства — PATCH профілю задає й регіон; зміна регіону знімає чужу країну; анкета підтягує країну", opts, async () => {
  const owner = await seedAdmin({ role: "owner" });
  const [w] = await db.insert(workersTable).values({ fullName: "Moyo Tendai", isActive: true, nationality: "africa" }).returning();
  const patch = (body: object) => request(app).patch(`/api/workers/${w!.id}`).set("Cookie", owner.cookie).set(H).send(body);
  const row = async () => (await db.select({ n: workersTable.nationality, c: workersTable.nationalityCountry, v: workersTable.nationalityVerifiedAt }).from(workersTable).where(eq(workersTable.id, w!.id)))[0]!;

  assert.equal((await patch({ nationalityCountry: "Atlantyda" })).status, 400, "країна — лише з каталогу");
  assert.equal((await patch({ nationalityCountry: "zimbabwe" })).status, 200);
  assert.deepEqual({ n: (await row()).n, c: (await row()).c }, { n: "africa", c: "Zimbabwe" }, "точна назва з каталогу, регіон той самий");

  // країна з іншого регіону міняє регіон і знімає ручне підтвердження громадянства
  await db.update(workersTable).set({ nationalityVerifiedAt: new Date(), nationalityVerifiedBy: owner.id }).where(eq(workersTable.id, w!.id));
  assert.equal((await patch({ nationalityCountry: "Nigeria" })).status, 200);
  assert.ok((await row()).v, "та сама Африка — підтвердження лишається");
  assert.equal((await patch({ nationalityCountry: "Kolumbia" })).status, 200);
  assert.deepEqual({ n: (await row()).n, c: (await row()).c, v: (await row()).v }, { n: "latin_america", c: "Kolumbia", v: null });

  // старий шлях «лише регіон»: інший регіон знімає країну, регіон з однією країною — підставляє її
  assert.equal((await patch({ nationality: "south_asia" })).status, 200);
  assert.deepEqual({ n: (await row()).n, c: (await row()).c }, { n: "south_asia", c: null });
  assert.equal((await patch({ nationality: "ukraine" })).status, 200);
  assert.equal((await row()).c, "Ukraina");
  assert.equal((await patch({ nationality: null, nationalityCountry: null })).status, 200);
  assert.deepEqual({ n: (await row()).n, c: (await row()).c }, { n: null, c: null });

  // анкета: громадянство з паспорта (код MRZ) → країна й регіон у порожній профіль
  const q = await request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send({ citizenship: "NPL" });
  assert.equal(q.status, 200);
  assert.deepEqual({ n: (await row()).n, c: (await row()).c }, { n: "south_asia", c: "Nepal" });
  const prof = await request(app).get(`/api/workers/${w!.id}`).set("Cookie", owner.cookie);
  assert.equal(prof.body.nationalityCountry, "Nepal");

  // ревʼю 15.12: той самий регіон старим шляхом пише й країну — пара не розʼїжджається при одночасній правці
  assert.equal((await patch({ nationality: "south_asia" })).status, 200);
  assert.deepEqual({ n: (await row()).n, c: (await row()).c }, { n: "south_asia", c: "Nepal" });
  // анкета міняє регіон — ручне підтвердження старого громадянства знімається
  await db.update(workersTable).set({ nationalityVerifiedAt: new Date(), nationalityVerifiedBy: owner.id }).where(eq(workersTable.id, w!.id));
  assert.equal((await request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send({ citizenship: "COL" })).status, 200);
  assert.deepEqual({ n: (await row()).n, c: (await row()).c, v: (await row()).v }, { n: "latin_america", c: "Kolumbia", v: null });
  // створення профілю з невідомою країною — відмова, а не тиха підстановка
  const bad = await request(app).post("/api/workers").set("Cookie", owner.cookie).set(H).send({ fullName: "Test Worker", nationality: "poland", nationalityCountry: "Atlantyda" });
  assert.equal(bad.status, 400, bad.text);
  const good = await request(app).post("/api/workers").set("Cookie", owner.cookie).set(H).send({ fullName: "Test Workerowa", nationalityCountry: "Polska" });
  assert.equal(good.status, 200, good.text);
  assert.deepEqual([good.body.nationality, good.body.nationalityCountry], ["poland", "Polska"]);
});
