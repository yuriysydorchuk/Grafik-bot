// Вкладка «Dane» (#86): GET /workers/:id/data — значення, джерело, періоди; «діє з» і підстава при збереженні;
// адреса правиться по полях, текстові рядки для шаблонів збираються з них; PESEL — в історії, але поза журналом сводної.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { eq } from "drizzle-orm";
import { app, hasTestDb, resetDb, closeDb, seedAdmin, db, workersTable, workerChangesTable, workerQuestionnairesTable, rolesTable } from "../test/harness.ts";
import { contractsTable, contractFilesTable } from "@workspace/db";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });
const H = { "X-Requested-With": "grafik" };
const mk = async () => {
  const owner = await seedAdmin({ role: "owner" });
  const [w] = await db.insert(workersTable).values({ fullName: "TESTOWSKA OKSANA", firstName: "OKSANA", lastName: "TESTOWSKA", isActive: true }).returning();
  const put = (b: object) => request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", owner.cookie).set(H).send(b);
  const patch = (b: object) => request(app).patch(`/api/workers/${w!.id}`).set("Cookie", owner.cookie).set(H).send(b);
  const data = async () => (await request(app).get(`/api/workers/${w!.id}/data`).set("Cookie", owner.cookie)).body;
  return { owner, id: w!.id, put, patch, data };
};

test("зміна прізвища з датою й підставою: період, джерело, «стоїть в умові»", opts, async () => {
  const { id, put, data } = await mk();
  const [c] = await db.insert(contractsTable).values({ workerId: id, status: "signed", dateFrom: "2026-09-12", data: { Nazwisko: "Testowska" } }).returning();
  await db.insert(contractFilesTable).values({ contractId: c!.id, title: "Umowa zlecenie", sortOrder: 0 } as any);

  assert.equal((await put({ lastName: "TESTOWA", _effectiveDate: "2026-10-28", _reason: "новий паспорт" })).status, 200);
  const f = (await data()).fields.lastName;
  assert.equal(f.value.lastName, "TESTOWA");
  assert.equal(f.source, "office");
  assert.deepEqual(f.events.map((e: any) => [e.old.lastName, e.new.lastName, e.effectiveDate, e.note]), [["TESTOWSKA", "TESTOWA", "2026-10-28", "новий паспорт"]]);
  assert.deepEqual(f.periods.map((p: any) => [p.from, p.value.lastName]), [[null, "TESTOWSKA"], ["2026-10-28", "TESTOWA"]]);
  assert.deepEqual(f.periods[0].docs, [{ contractId: c!.id, title: "Umowa zlecenie", date: "2026-09-12" }]);
  assert.equal(f.periods[1].docs, undefined);
});

test("«діє з» у майбутньому чи неіснуюча — 400, і нічого не записано", opts, async () => {
  const { id, put, patch } = await mk();
  for (const d of ["2199-01-01", "2026-02-31", "wczoraj"]) {
    assert.equal((await put({ phone: "+48 500", _effectiveDate: d })).status, 400, d);
    assert.equal((await patch({ pesel: "01251400000", _effectiveDate: d })).status, 400, d);
  }
  assert.equal((await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, id))).length, 0);
});

test("адреса по полях: текстові рядки збираються самі, одна подія; друга адреса не чіпається", opts, async () => {
  const { id, put, data } = await mk();
  await put({ addressPl: "Narutowicza 5 lublin", addressRegistered: "Riwne" });
  await put({ zamUlica: "ul. Lipowa", zamNumerDomu: "10 m. 4", zamKodPocztowy: "20-020", zamMiejscowosc: "Lublin", _address: ["zam"], _effectiveDate: "2026-10-15" });
  const [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, id));
  assert.equal(q!.addressPl, "ul. Lipowa 10 m. 4, 20-020 Lublin");
  assert.equal(q!.city, "Lublin"); assert.equal(q!.postalCode, "20-020");
  assert.equal(q!.addressRegistered, "Riwne");
  const f = (await data()).fields;
  assert.equal(f.addressZam.events.length, 2);
  assert.equal(f.addressZam.events[1].old.addressPl, "Narutowicza 5 lublin");
  assert.equal(f.addressReg.events.length, 1);
  // лише будинок: решта частин береться з бази
  await put({ zamNumerDomu: "12", _address: ["zam"] });
  const [q2] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, id));
  assert.equal(q2!.addressPl, "ul. Lipowa 12, 20-020 Lublin");
  // стара адреса одним рядком: саме воєводство її не стирає, повна по полях — замінює
  await put({ regWojewodztwo: "lubelskie", _address: ["reg"] });
  const [q3] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, id));
  assert.equal(q3!.addressRegistered, "Riwne");
  await put({ regNumerDomu: "7", regMiejscowosc: "Równe", _address: ["reg"] });
  const [q4] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, id));
  assert.equal(q4!.addressRegistered, "7, Równe");
});

test("PESEL, друге імʼя й імʼя в списках — в історії під q.*; джерело без журналу — з анкети", opts, async () => {
  const { id, patch, data } = await mk();
  assert.equal((await patch({ pesel: "01251400000", _reason: "zaświadczenie" })).status, 200);
  assert.equal((await patch({ fullName: "TESTOWA OKSANA" })).status, 200);
  const rows = await db.select().from(workerChangesTable).where(eq(workerChangesTable.workerId, id));
  assert.deepEqual(rows.map(r => r.field).sort(), ["q.fullName", "q.pesel"]);
  await db.insert(workerQuestionnairesTable).values({ workerId: id, phone: "+48 1", submittedAt: new Date() });
  const d = await data();
  assert.equal(d.fields.pesel.source, "office");
  assert.equal(d.fields.phone.source, "worker");
  assert.equal(d.fields.email.source, null); // порожнє поле джерела не має
});

test("без права «документи працівників» вкладка закрита; роль «основні дані» може передати «діє з»", opts, async () => {
  const { id } = await mk();
  await db.insert(rolesTable).values({ key: "profil", label: "Profil", pages: ["/workers"], caps: ["viewWorkers", "workerProfile"] } as any);
  const a = await seedAdmin({ role: "profil" } as any);
  assert.equal((await request(app).get(`/api/workers/${id}/data`).set("Cookie", a.cookie)).status, 403);
  const send = (b: object) => request(app).patch(`/api/workers/${id}`).set("Cookie", a.cookie).set(H).send(b);
  assert.equal((await send({ pesel: "01251400000", _effectiveDate: "2026-10-01", _reason: "x" })).status, 200);
  assert.equal((await send({ hourlyRate: 40, _reason: "x" })).status, 403);
});
