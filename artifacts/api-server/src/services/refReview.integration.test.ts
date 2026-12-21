// «До розбору» довідників (#86): автопривʼязка точних збігів, «Це він» для всіх рядків з тим самим написанням,
// «Лишити як є», текст анкет і документів не міняється, доступ до /registries.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { eq } from "drizzle-orm";
import { hasTestDb, resetDb, closeDb, seedAdmin, db, app, workersTable } from "../test/harness.ts";
import { refSchoolsTable, refReviewLogTable, workerQuestionnairesTable, workerDocumentsTable } from "@workspace/db";
import { newAgg, addPoint, saveVoivodeship } from "./addressRegistry.ts";
import { normSchool } from "./radon.ts";
import { ensureDocumentType } from "./workerDocuments.ts";
import { autoLinkAddresses, autoLinkSchools, reviewAddresses, reviewSchools, reviewCounts, bindAddress, bindSchool, addressKey } from "./refReview.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" };

beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });

const LUBLIN = "0950463";
async function seedRegistry() {
  const agg = newAgg();
  const pt = (nr: string, kod: string, ulic: string, ulica: string) =>
    addPoint(agg, { ID_SIMC: LUBLIN, NAZWA_MSC: "Lublin", TERYT_GMI: "0663011", NAZWA_GMI: "Lublin", ID_ULIC: ulic, NAZWA_ULC: ulica, NUMER_PORZ: nr, KOD_POCZT: kod });
  pt("13", "20-020", "11139", "Lipowa"); pt("15", "20-024", "11139", "Lipowa"); pt("1", "20-002", "09925", "Krakowskie Przedmieście");
  await saveVoivodeship("06", agg);
  const school = (uuid: string, name: string) => ({ uuid, name, names: [name], kind: "Uczelnia publiczna", status: "Działająca", city: "Lublin", voivodeship: "lubelskie", search: normSchool(name) });
  await db.insert(refSchoolsTable).values([school("umcs", "Uniwersytet Marii Curie-Skłodowskiej w Lublinie"), school("pl", "Politechnika Lubelska")]);
}
async function worker(name: string, q: Partial<typeof workerQuestionnairesTable.$inferInsert>) {
  const [w] = await db.insert(workersTable).values({ fullName: name, firstName: name, lastName: "X" }).returning();
  await db.insert(workerQuestionnairesTable).values({ workerId: w!.id, ...q });
  return w!.id;
}
const qOf = async (workerId: number) => (await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, workerId)))[0]!;

test("адреси: точний збіг привʼязується сам (текст не міняється), решта — групою в розборі; «Це він» і «Лишити як є»", opts, async () => {
  await seedRegistry();
  const exact = await worker("A", { zamMiejscowosc: "LUBLIN", zamUlica: "ul. Lipowa", zamNumerDomu: "13", zamKodPocztowy: "20020" });
  const typo1 = await worker("B", { zamMiejscowosc: "Lubln", zamUlica: "Lipowa", zamNumerDomu: "15", zamKodPocztowy: "20-024" });
  const typo2 = await worker("C", { regMiejscowosc: "lubln", regUlica: "ul Lipowa", regNumerDomu: "3", regKodPocztowy: "20-024" });
  const abroad = await worker("D", { regMiejscowosc: "Lviv", regUlica: "Shevchenka", regNumerDomu: "1", regKodPocztowy: "79000" });

  assert.equal(await autoLinkAddresses(), 1);
  const a = await qOf(exact);
  assert.deepEqual([a.zamSimc, a.zamUlic, a.zamUlica, a.zamMiejscowosc], [LUBLIN, "11139", "ul. Lipowa", "LUBLIN"], "текст анкети лишився");

  const groups = await reviewAddresses();
  const typoGroup = groups.find(g => g.key === addressKey("Lubln", "Lipowa", "20-024"))!;
  assert.equal(typoGroup.rows, 2, "«Lubln / ul Lipowa» і «lubln / Lipowa» — одне написання");
  assert.equal(typoGroup.suggestions[0]!.simc, LUBLIN, "підказка — за індексом");
  assert.equal((await reviewCounts()).addresses, 3);

  const r = await bindAddress(typoGroup.key, { simc: LUBLIN, ulic: "11139" }, (await seedAdmin()).adminId);
  assert.deepEqual(r, { rows: 2 });
  assert.equal((await qOf(typo1)).zamSimc, LUBLIN);
  assert.equal((await qOf(typo2)).regUlic, "11139");
  assert.equal((await qOf(typo2)).regMiejscowosc, "lubln");

  const bad = await bindAddress(addressKey("Lviv", "Shevchenka", "79000"), { simc: LUBLIN, ulic: "99999" }, (await seedAdmin()).adminId);
  assert.ok("error" in bad);
  await bindAddress(addressKey("Lviv", "Shevchenka", "79000"), null, (await seedAdmin()).adminId);
  assert.equal((await qOf(abroad)).regManual, true, "«лишити як є» = вручну");
  assert.equal((await reviewCounts()).addresses, 0);
  const log = await db.select().from(refReviewLogTable);
  assert.equal(log.filter(l => l.kind === "address").length, 3, "автопривʼязка + «Це він» + «лишити як є»");
});

test("вузи: точна назва привʼязується сама (анкета й документ), решта — «Це він» / «Лишити як є»", opts, async () => {
  await seedRegistry();
  const certType = await ensureDocumentType("student_cert");
  const w1 = await worker("A", { isStudent: true, schoolName: "Politechnika Lubelska" });
  const w2 = await worker("B", { isStudent: true, schoolName: "UMCS Lublin" });
  const w3 = await worker("C", { isStudent: true, schoolName: "Lviv Polytechnic" });
  const [doc] = await db.insert(workerDocumentsTable).values({ workerId: w2, docTypeId: certType.id, title: "Legitymacja", issuer: "umcs  lublin", attrs: { note: "x" } }).returning();

  assert.equal(await autoLinkSchools(), 1);
  assert.equal((await qOf(w1)).schoolUuid, "pl");

  const groups = await reviewSchools();
  const umcs = groups.find(g => g.sample.toLowerCase().includes("umcs"))!;
  assert.equal(umcs.rows, 2, "анкета і документ з тим самим написанням");
  await bindSchool(umcs.key, "umcs", (await seedAdmin()).adminId);
  assert.equal((await qOf(w2)).schoolUuid, "umcs");
  const [d] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, doc!.id));
  assert.deepEqual(d!.attrs, { note: "x", schoolUuid: "umcs" });
  assert.equal(d!.issuer, "umcs  lublin", "текст документа не міняється");

  const lviv = (await reviewSchools()).find(g => g.sample === "Lviv Polytechnic")!;
  assert.ok("error" in await bindSchool(lviv.key, "nope", (await seedAdmin()).adminId));
  await bindSchool(lviv.key, null, (await seedAdmin()).adminId);
  assert.equal((await reviewCounts()).schools, 0, "«лишити як є» — з розбору зникає");
  assert.equal((await qOf(w3)).schoolUuid, null);
});

test("/registries: editData бачить зведення й розбір; ручний синк — лише головний", opts, async () => {
  const main = await seedAdmin({ role: "owner", name: "Main", isMain: true });
  const owner = await seedAdmin({ role: "owner", name: "Owner" });
  const g = await request(app).get("/api/registries").set("Cookie", owner.cookie);
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.deepEqual(g.body.review, { schools: 0, addresses: 0 });
  assert.equal((await request(app).get("/api/registries/review/addresses").set("Cookie", owner.cookie)).status, 200);
  assert.equal((await request(app).post("/api/registries/sync/autolink").set("Cookie", owner.cookie).set(H)).status, 403);
  const ok = await request(app).post("/api/registries/sync/autolink").set("Cookie", main.cookie).set(H);
  assert.equal(ok.status, 202);
  assert.equal((await request(app).post("/api/registries/review/addresses").set("Cookie", owner.cookie).set(H).send({ key: "x", simc: "abc" })).status, 400);
  await new Promise(r => setTimeout(r, 200)); // фонова автопривʼязка завершується до наступного тесту
});
