// Довідник вузів RAD-on (#86, 21.12.2026): синк (лише вузи, зниклі — missing_since, захист від малої відповіді),
// пошук за попередньою назвою без діакритики, привʼязка документа й анкети, автозадача school_check.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { eq } from "drizzle-orm";
import { hasTestDb, resetDb, closeDb, seedAdmin, db, app, workersTable, factoriesTable } from "../test/harness.ts";
import { refSchoolsTable, workerDocumentsTable, workerQuestionnairesTable } from "@workspace/db";
import { syncRadonSchools, searchSchools, exactSchoolMatch, schoolsCompact, type RadonInstitution } from "./radon.ts";
import { ensureAutoRules, collectCandidates } from "./taskAutoRules.ts";
import { ensureDocumentType } from "./workerDocuments.ts";

const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" };

beforeEach(async () => { if (hasTestDb) { await resetDb(); await ensureAutoRules(); } });
after(async () => { if (hasTestDb) await closeDb(); });

const uni = (uuid: string, name: string, status = "Działająca", extra: Partial<RadonInstitution> = {}): RadonInstitution =>
  ({ institutionUuid: uuid, name, names: [{ name, dateFrom: "2000-01-01" }], iKindName: "Uczelnia publiczna", status, city: "Łódź", voivodeship: "łódzkie", ...extra });

// фальшивий RAD-on: сторінки по 100, токен — номер наступної сторінки
function fakeRadon(items: RadonInstitution[]): typeof fetch {
  return (async (url: string) => {
    const u = new URL(url);
    const page = Number(u.searchParams.get("token") ?? 0);
    const results = items.slice(page * 100, page * 100 + 100);
    return new Response(JSON.stringify({ results, pagination: { maxCount: items.length, token: String(page + 1) } }), { status: 200 });
  }) as unknown as typeof fetch;
}

function many(n: number, prefix = "Uczelnia"): RadonInstitution[] {
  return Array.from({ length: n }, (_, i) => uni(`u-${i}`, `${prefix} ${i} w Łodzi`));
}

test("синк: лише вузи, усі сторінки, зниклий — missing_since, мала відповідь нікого не «гасить»", opts, async () => {
  const items = [
    ...many(150),
    uni("lodz", "Uniwersytet Łódzki"),
    { ...uni("inst", "Instytut Chemii PAN"), iKindName: "Instytucja naukowa" },
    uni("old", "Akademia Nauk Stosowanych w Łodzi", "W likwidacji", { names: [{ name: "Wyższa Szkoła Ekonomiczna w Łodzi", dateFrom: "1995-01-01" }, { name: "Akademia Nauk Stosowanych w Łodzi", dateFrom: "2020-01-01" }] }),
  ];
  const s1 = await syncRadonSchools(fakeRadon(items));
  assert.equal(s1.fetched, 153);
  assert.equal(s1.universities, 152, "наукові інститути не беремо");
  const all = await db.select().from(refSchoolsTable);
  assert.equal(all.length, 152);

  // зник один вуз (відповідь повна) — позначка missing_since, рядок лишається
  const s2 = await syncRadonSchools(fakeRadon(items.filter(i => i.institutionUuid !== "lodz")));
  assert.equal(s2.missing, 1);
  const [lodz] = await db.select().from(refSchoolsTable).where(eq(refSchoolsTable.uuid, "lodz"));
  assert.ok(lodz?.missingSince, "зниклий з RAD-on позначений");
  // повернувся — позначку знято
  await syncRadonSchools(fakeRadon(items));
  const [back] = await db.select().from(refSchoolsTable).where(eq(refSchoolsTable.uuid, "lodz"));
  assert.equal(back?.missingSince, null);

  // поламана відповідь (менше 80 % відомих) — нікого не позначаємо зниклим
  const s3 = await syncRadonSchools(fakeRadon(items.slice(0, 10)));
  assert.equal(s3.missing, 0);
  assert.equal(s3.skippedMissing, true);
});

test("пошук: без діакритики, за попередньою назвою; чинні першими; точний збіг", opts, async () => {
  await syncRadonSchools(fakeRadon([
    uni("lodz", "Uniwersytet Łódzki"),
    uni("old", "Akademia Nauk Stosowanych w Łodzi", "W likwidacji", { names: [{ name: "Wyższa Szkoła Ekonomiczna w Łodzi", dateFrom: "1995-01-01" }] }),
    uni("pl", "Politechnika Łódzka"),
  ]));
  const r1 = await searchSchools("uniwersytet lodzki");
  assert.deepEqual(r1.map(x => x.uuid), ["lodz"]);
  assert.equal(r1[0]!.ok, true);
  const r2 = await searchSchools("wyzsza szkola ekonomiczna");
  assert.equal(r2[0]!.uuid, "old");
  assert.equal(r2[0]!.formerName, "Wyższa Szkoła Ekonomiczna w Łodzi");
  assert.equal(r2[0]!.ok, false, "«W likwidacji» не рахується");
  const r3 = await searchSchools("lodz");
  assert.equal(r3.at(-1)!.uuid, "old", "неактивний — в кінці");
  assert.equal(await exactSchoolMatch("UNIWERSYTET ŁÓDZKI"), "lodz");
  assert.equal(await exactSchoolMatch("Wyższa Szkoła Ekonomiczna w Łodzi"), "old");
  assert.equal(await exactSchoolMatch("Uniwersytet"), null);
  const c = await schoolsCompact();
  assert.equal(c.schools.length, 3);
  assert.deepEqual(c.schools.find(s => s[0] === "old")!.slice(3, 6), ["W likwidacji", 0, ["Wyższa Szkoła Ekonomiczna w Łodzi"]]);
});

test("документ: schoolUuid лише з довідника, ручна перевірка — печаткою, інший вуз її знімає; автозадача school_check", opts, async () => {
  await syncRadonSchools(fakeRadon([uni("lodz", "Uniwersytet Łódzki"), uni("old", "Akademia X", "W likwidacji")]));
  const { cookie, adminId } = await seedAdmin({ role: "owner", name: "Main", isMain: true });
  const [f] = await db.insert(factoriesTable).values({ name: "AGRAM" }).returning();
  const [w] = await db.insert(workersTable).values({ fullName: "Anna Nowak", factoryId: f!.id, isActive: true, nationality: "ukraine" } as any).returning();
  const ty = await ensureDocumentType("student_cert");
  const [d] = await db.insert(workerDocumentsTable).values({ workerId: w!.id, docTypeId: ty.id, title: ty.name, status: "present", expiresAt: "2099-01-01" }).returning();
  const legal = (attrs: Record<string, unknown>) => request(app).patch(`/api/worker-documents/${d!.id}/legal`).set("Cookie", cookie).set(H).send({ issuer: "X", attrs });

  assert.equal((await legal({ schoolUuid: "nope" })).status, 400);
  assert.equal((await legal({ schoolUuid: "old", studyMode: "stationary" })).status, 200);
  let cands = (await collectCandidates()).filter(c => c.rule === "school_check");
  assert.equal(cands.length, 1);
  assert.equal(cands[0]!.documentId, d!.id);
  assert.match(cands[0]!.description ?? "", /W likwidacji/);

  assert.equal((await legal({ schoolManualOk: true })).status, 200);
  let [row] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, d!.id));
  const stamp = (row!.attrs as any).schoolManualOk;
  assert.equal(stamp.by, adminId);
  assert.match(stamp.at, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal((row!.attrs as any).studyMode, "stationary", "інші атрибути лишились");
  cands = (await collectCandidates()).filter(c => c.rule === "school_check");
  assert.equal(cands.length, 0, "перевірено вручну — задачі нема");

  // інший вуз — давня перевірка знімається
  assert.equal((await legal({ schoolUuid: "lodz" })).status, 200);
  [row] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, d!.id));
  assert.equal((row!.attrs as any).schoolManualOk, undefined);
  assert.equal((row!.attrs as any).schoolUuid, "lodz");
  cands = (await collectCandidates()).filter(c => c.rule === "school_check");
  assert.equal(cands.length, 0, "«Działająca» — задачі нема");

  // заклад без довідника: перевірка вручну стосується вписаного тексту — інша назва (без attrs у запиті) її знімає
  const plain = (body: Record<string, unknown>) => request(app).patch(`/api/worker-documents/${d!.id}/legal`).set("Cookie", cookie).set(H).send(body);
  assert.equal((await plain({ issuer: "Szkoła Y", attrs: { schoolUuid: null, schoolManualOk: true } })).status, 200);
  [row] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, d!.id));
  assert.ok((row!.attrs as any).schoolManualOk, "печатка стоїть");
  assert.equal((await plain({ issuer: "Szkoła Y" })).status, 200);
  [row] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, d!.id));
  assert.ok((row!.attrs as any).schoolManualOk, "та сама назва — печатка лишається");
  assert.equal((await plain({ issuer: "Szkoła Z" })).status, 200);
  [row] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, d!.id));
  assert.equal((row!.attrs as any).schoolManualOk, undefined, "інша назва — печатку знято");
  assert.equal((row!.attrs as any).studyMode, "stationary", "інші атрибути лишились");

  // привʼязаний до довідника, а назву змінили без нового uuid — привʼязка знімається (документ піде «до розбору»)
  assert.equal((await plain({ issuer: "Uniwersytet Łódzki", attrs: { schoolUuid: "lodz" } })).status, 200);
  assert.equal((await plain({ issuer: "Szkoła B" })).status, 200);
  [row] = await db.select().from(workerDocumentsTable).where(eq(workerDocumentsTable.id, d!.id));
  assert.equal((row!.attrs as any).schoolUuid, undefined, "інша назва — стара привʼязка знята");
  assert.equal((row!.attrs as any).studyMode, "stationary");
});

test("анкета: schoolUuid з довідника ставить назву, зміна назви без uuid знімає привʼязку", opts, async () => {
  await syncRadonSchools(fakeRadon([uni("lodz", "Uniwersytet Łódzki")]));
  const { cookie } = await seedAdmin({ role: "owner", name: "Main", isMain: true });
  const [w] = await db.insert(workersTable).values({ fullName: "Anna Nowak", isActive: true } as any).returning();
  const put = (body: Record<string, unknown>) => request(app).put(`/api/workers/${w!.id}/questionnaire`).set("Cookie", cookie).set(H).send(body);
  assert.equal((await put({ isStudent: true, schoolUuid: "bad" })).status, 400);
  assert.equal((await put({ isStudent: true, schoolUuid: "lodz" })).status, 200);
  let [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, w!.id));
  assert.equal(q!.schoolUuid, "lodz");
  assert.equal(q!.schoolName, "Uniwersytet Łódzki");
  assert.equal((await put({ schoolName: "Liceum nr 5" })).status, 200);
  [q] = await db.select().from(workerQuestionnairesTable).where(eq(workerQuestionnairesTable.workerId, w!.id));
  assert.equal(q!.schoolUuid, null);
  assert.equal(q!.schoolName, "Liceum nr 5");
  // довідник у панелі
  const r = await request(app).get("/api/reference/schools").set("Cookie", cookie);
  assert.equal(r.status, 200);
  assert.equal(r.body.schools.length, 1);
});
