import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app, hasTestDb, resetDb, seedAdmin, seedRole, closeDb, db, adminsTable, factoriesTable, workersTable } from "../test/harness.ts";
import { companiesTable, positionsTable, factoryPositionsTable, documentTemplatesTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { resolveContractOfficial, buildContractData } from "../services/contracts";

// «Дані для умов» (15.12.2026): вузький API офіційної частини фабрики й посади — право contractData без
// editData, скоуп по містах, білі списки полів, ставка лише з доступом до ставок; назва посади одна на умову
// й powiadomienie; збережений переклад обовʼязків іде в умову замість автоперекладу.
const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" } as const;

beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });

async function world() {
  const main = await seedAdmin({ role: "owner", isMain: true, name: "Main" });
  await seedRole("om_profile", ["viewWorkers", "contractData"], ["/workers", "/settings"]);
  await seedRole("om_plain", ["viewWorkers"], ["/workers", "/settings"]);
  const [agency] = await db.insert(companiesTable).values({ name: "ES", legalName: "Eurosupport Group Sp. z o.o.", kraz: "24734" }).returning();
  const [outs] = await db.insert(companiesTable).values({ name: "ESO", legalName: "Eurosupport Outsourcing Sp. z o.o." }).returning();
  const [poz] = await db.insert(factoriesTable).values({ name: "POZ FAB", city: "Познань", companyId: agency!.id, clientNip: "7791906082", uaStanowisko: "Pracownik fizyczny" }).returning();
  const [lodz] = await db.insert(factoriesTable).values({ name: "LDZ FAB", city: "Лодзь", companyId: outs!.id }).returning();
  const [pos] = await db.insert(positionsTable).values({ name: "Pakowacz" }).returning();
  await db.insert(factoryPositionsTable).values({ factoryId: poz!.id, positionId: pos!.id });
  // агенційний шаблон називає клієнта, аутсорсинговий — ні
  await db.insert(documentTemplatesTable).values([
    { kind: "umowa", title: "Umowa — APT", scope: "company", scopeCompanyIds: [agency!.id], body: { pl: "<p>{%Nazwa Klienta%} {%Miejsce lub miejsca wykonywania pracy%} {%Czynności%}</p>" } },
    { kind: "umowa", title: "Umowa — OUTSOURCING", scope: "company", scopeCompanyIds: [outs!.id], body: { pl: "<p>{%Miejsce lub miejsca wykonywania pracy%} {%Czynności%}</p>" } },
  ]);
  const om = await seedAdmin({ role: "om_profile", name: "OM Poznan" });
  await db.update(adminsTable).set({ scopeCities: ["Познань"] }).where(eq(adminsTable.id, om.adminId));
  const plain = await seedAdmin({ role: "om_plain", name: "No cap" });
  return { main, om, plain, poz: poz!, lodz: lodz!, pos: pos!, agency: agency!, outs: outs! };
}

test("GET /contract-data: скоуп — лише свої фабрики й без фірм; вимоги — з шаблону умови; без права — 403", opts, async () => {
  const { main, om, plain, poz, lodz } = await world();
  assert.equal((await request(app).get("/api/contract-data").set("Cookie", plain.cookie)).status, 403);
  const mine = await request(app).get("/api/contract-data").set("Cookie", om.cookie);
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body.factories.map((f: any) => f.id), [poz.id]);
  assert.deepEqual(mine.body.companies, []);
  assert.equal(mine.body.canRates, false);
  const f = mine.body.factories[0];
  assert.equal(f.kind, "agency");
  assert.deepEqual([...f.needs].sort(), ["clientName", "duties", "workplace"]);
  assert.equal(f.hasClientNip, true);
  assert.equal(typeof f.clientNip, "string", "NIP клієнта видно у вкладці (рішення власника 15.12.2026)");
  assert.equal("contractRateBrutto" in f, false);
  const all = await request(app).get("/api/contract-data").set("Cookie", main.cookie);
  assert.equal(all.body.companies.length, 2);
  const other = all.body.factories.find((x: any) => x.id === lodz.id);
  assert.equal(other.kind, "outsourcing");
  assert.deepEqual([...other.needs].sort(), ["duties", "workplace"], "аутсорсингова умова клієнта не називає");
  assert.equal(other.template.title, "Umowa — OUTSOURCING");
});

test("право contractData: править лише офіційні поля своєї фабрики; чужа фабрика, чуже поле й ставка — відмова", opts, async () => {
  const { om, poz, lodz, pos } = await world();
  const ok1 = await request(app).patch(`/api/contract-data/factories/${poz.id}`).set("Cookie", om.cookie).set(H).send({ legalName: " EUROCASH SPÓŁKA AKCYJNA ", contractWorkplace: "ul. Wiśniowa 11, 62-052 Komorniki" });
  assert.equal(ok1.status, 200);
  const [f] = await db.select().from(factoriesTable).where(eq(factoriesTable.id, poz.id));
  assert.equal(f!.legalName, "EUROCASH SPÓŁKA AKCYJNA");
  assert.equal(f!.contractWorkplace, "ul. Wiśniowa 11, 62-052 Komorniki");
  assert.equal((await request(app).patch(`/api/contract-data/factories/${lodz.id}`).set("Cookie", om.cookie).set(H).send({ legalName: "X" })).status, 403, "фабрика поза скоупом");
  assert.equal((await request(app).patch(`/api/contract-data/factories/${poz.id}`).set("Cookie", om.cookie).set(H).send({ name: "Нова назва" })).status, 400, "внутрішня назва тут не редагується");
  assert.equal((await request(app).patch(`/api/contract-data/factories/${poz.id}`).set("Cookie", om.cookie).set(H).send({ contractRateBrutto: 40 })).status, 403, "ставка — фінансове поле");
  // загальний PATCH фабрики такій ролі як був закритий, так і лишився
  assert.equal((await request(app).patch(`/api/factories/${poz.id}`).set("Cookie", om.cookie).set(H).send({ legalName: "Y" })).status, 403);

  const p1 = await request(app).put(`/api/contract-data/factories/${poz.id}/positions/${pos.id}`).set("Cookie", om.cookie).set(H)
    .send({ contractName: "Pakowacz ręczny", contractDuties: "pakowanie towaru", contractDutiesI18n: { uk: "пакування товару", xx: "зайве" } });
  assert.equal(p1.status, 200);
  const [fp] = await db.select().from(factoryPositionsTable).where(and(eq(factoryPositionsTable.factoryId, poz.id), eq(factoryPositionsTable.positionId, pos.id)));
  assert.equal(fp!.contractName, "Pakowacz ręczny");
  assert.deepEqual(fp!.contractDutiesI18n, { uk: "пакування товару" });
  assert.equal((await request(app).put(`/api/contract-data/factories/${poz.id}/positions/${pos.id}`).set("Cookie", om.cookie).set(H).send({ rate: 30 })).status, 400, "ставка сводної тут не редагується");
  assert.equal((await request(app).put(`/api/contract-data/factories/${poz.id}/positions/999999`).set("Cookie", om.cookie).set(H).send({ contractName: "Z" })).status, 404, "додати посаду на фабрику — не тут");

  // польський текст змінили без нового перекладу — старий переклад уже не про те, він знімається
  await request(app).put(`/api/contract-data/factories/${poz.id}/positions/${pos.id}`).set("Cookie", om.cookie).set(H).send({ contractDuties: "sortowanie owoców" }).expect(200);
  const [fp2] = await db.select().from(factoryPositionsTable).where(and(eq(factoryPositionsTable.factoryId, poz.id), eq(factoryPositionsTable.positionId, pos.id)));
  if (!process.env.GOOGLE_DOCAI_KEY_FILE) assert.equal(fp2!.contractDutiesI18n, null);
  else assert.notEqual(fp2!.contractDutiesI18n?.uk, "пакування товару");
});

test("назва посади — одна на умову й powiadomienie; збережений переклад обовʼязків іде в дані умови", opts, async () => {
  const { main, poz, pos } = await world();
  // без офіційної назви — назва з каталогу; людина без посади — типова назва фабрики
  assert.deepEqual((await resolveContractOfficial(poz.id, pos.id)).stanowisko, { text: "Pakowacz", source: "position_name" });
  assert.deepEqual((await resolveContractOfficial(poz.id, null)).stanowisko, { text: "Pracownik fizyczny", source: "factory_default" });
  await request(app).put(`/api/contract-data/factories/${poz.id}/positions/${pos.id}`).set("Cookie", main.cookie).set(H)
    .send({ contractName: "Pakowacz ręczny", contractDuties: "pakowanie towaru", contractDutiesI18n: { uk: "пакування товару" }, contractRateBrutto: "33,5" }).expect(200);
  const official = await resolveContractOfficial(poz.id, pos.id);
  assert.deepEqual(official.stanowisko, { text: "Pakowacz ręczny", source: "contract" });
  assert.deepEqual(official.rate, { value: 33.5, source: "position" });

  const [w] = await db.insert(workersTable).values({ fullName: "Kowalska Anna", factoryId: poz.id, positionId: pos.id }).returning();
  const data = await buildContractData(w!.id, poz.id);
  assert.equal(data["Stanowisko"], "Pakowacz ręczny");
  assert.equal(data["Czynności"], "pakowanie towaru");
  assert.equal(data["Czynności język:uk"], "пакування товару");
  assert.equal(data["Czynności język:ru"], undefined, "мова без збереженого перекладу лишається автоперекладу");

  // powiadomienie: той самий Stanowisko й та сама ставка; агенція називає клієнта офіційною назвою, не внутрішньою
  await request(app).patch(`/api/contract-data/factories/${poz.id}`).set("Cookie", main.cookie).set(H).send({ legalName: "EUROCASH SPÓŁKA AKCYJNA", contractWorkplace: "ul. Wiśniowa 11, 62-052 Komorniki" }).expect(200);
  const { buildUaFormPayload } = await import("../services/pracaGov/payload");
  const { payload } = await buildUaFormPayload(w!.id, null);
  assert.equal(payload.praca.stanowisko, "Pakowacz ręczny");
  assert.equal(payload.praca.stawkaGodz, "33,50");
  assert.equal(payload.praca.infoDodatkowe, "EUROCASH SPÓŁKA AKCYJNA — ul. Wiśniowa 11, 62-052 Komorniki");
  assert.equal(payload.factoryName, "POZ FAB");
});

test("powiadomienie аутсорсингової фірми теж називає клієнта; без офіційної назви — прохання вписати, внутрішня назва не йде", opts, async () => {
  const { main, lodz } = await world();
  await request(app).patch(`/api/contract-data/factories/${lodz.id}`).set("Cookie", main.cookie).set(H).send({ legalName: "NOWOPAK SP. Z O.O.", contractWorkplace: "ul. Armii Krajowej 1, 95-035 Ozorków" }).expect(200);
  const [w] = await db.insert(workersTable).values({ fullName: "Nowak Jan", factoryId: lodz.id }).returning();
  const { buildUaFormPayload } = await import("../services/pracaGov/payload");
  const { payload } = await buildUaFormPayload(w!.id, null);
  assert.equal(payload.praca.infoDodatkowe, "NOWOPAK SP. Z O.O. — ul. Armii Krajowej 1, 95-035 Ozorków");
  await request(app).patch(`/api/contract-data/factories/${lodz.id}`).set("Cookie", main.cookie).set(H).send({ legalName: "" }).expect(200);
  const bare = await buildUaFormPayload(w!.id, null);
  assert.equal(bare.payload.praca.infoDodatkowe, "", "внутрішня назва фабрики в powiadomienie не підставляється");
  assert.ok(bare.missing.some(m => m.includes("офіційна назва клієнта")));
  const { uaCard } = await import("../services/uaNotification");
  assert.ok((await uaCard(w!.id)).missing.some(m => m.includes("klient")), "картка для ручної подачі теж просить назву клієнта");
});

test("реєстр за NIP: без NIP у фабриці й без вписаного — 400 noNip; кривий NIP — 400 badNip; чужа фабрика — 403", opts, async () => {
  const { om, main, poz, lodz } = await world();
  const noNip = await request(app).get(`/api/contract-data/factories/${lodz.id}/registry`).set("Cookie", main.cookie);
  assert.equal(noNip.status, 400); assert.equal(noNip.body.code, "noNip");
  const bad = await request(app).get(`/api/contract-data/factories/${poz.id}/registry?nip=1234567890`).set("Cookie", om.cookie);
  assert.equal(bad.status, 400); assert.equal(bad.body.code, "badNip");
  assert.equal((await request(app).get(`/api/contract-data/factories/${lodz.id}/registry?nip=7791906082`).set("Cookie", om.cookie)).status, 403);
});

test("збережений переклад обовʼязків переживає звичайне збереження фабрики й знімається, коли польський текст змінили старим шляхом", opts, async () => {
  const { main, poz, pos } = await world();
  const where = and(eq(factoryPositionsTable.factoryId, poz.id), eq(factoryPositionsTable.positionId, pos.id));
  await db.update(factoryPositionsTable).set({ contractDuties: "pakowanie towaru", contractDutiesI18n: { uk: "пакування товару" }, contractName: "Pakowacz ręczny" }).where(where);
  // модалка фабрики шле перелік посад без обовʼязків — рядки перестворюються, офіційна частина лишається
  await request(app).patch(`/api/factories/${poz.id}`).set("Cookie", main.cookie).set(H).send({ positions: [{ positionId: pos.id, rate: 31 }] }).expect(200);
  let [fp] = await db.select().from(factoryPositionsTable).where(where);
  assert.deepEqual(fp!.contractDutiesI18n, { uk: "пакування товару" });
  assert.equal(fp!.contractName, "Pakowacz ręczny");
  // той самий текст старим шляхом — переклад на місці; інший текст — переклад знято
  await request(app).put(`/api/factories/${poz.id}/positions/${pos.id}`).set("Cookie", main.cookie).set(H).send({ contractDuties: "pakowanie towaru" }).expect(200);
  [fp] = await db.select().from(factoryPositionsTable).where(where);
  assert.deepEqual(fp!.contractDutiesI18n, { uk: "пакування товару" });
  await request(app).put(`/api/factories/${poz.id}/positions/${pos.id}`).set("Cookie", main.cookie).set(H).send({ contractDuties: "sortowanie owoców" }).expect(200);
  [fp] = await db.select().from(factoryPositionsTable).where(where);
  assert.equal(fp!.contractDutiesI18n, null);
  // фабрика: обовʼязки за замовчуванням
  await db.update(factoriesTable).set({ contractDuties: "prace pomocnicze", contractDutiesI18n: { uk: "допоміжні роботи" } }).where(eq(factoriesTable.id, poz.id));
  await request(app).patch(`/api/factories/${poz.id}`).set("Cookie", main.cookie).set(H).send({ contractDuties: "prace porządkowe" }).expect(200);
  const [f] = await db.select().from(factoriesTable).where(eq(factoriesTable.id, poz.id));
  assert.equal(f!.contractDutiesI18n, null);
});

test("NIP клієнта у вкладці: видно, виправляється з перевіркою контрольної суми; чужа фабрика — ні", opts, async () => {
  const { main, om, poz, lodz } = await world();
  const H2 = { "X-Requested-With": "grafik" };
  const patchNip = (who: { cookie: string }, fid: number, clientNip: unknown) =>
    request(app).patch(`/api/contract-data/factories/${fid}`).set("Cookie", who.cookie).set(H2).send({ clientNip });
  const nipOf = async (fid: number) => (await db.select({ n: factoriesTable.clientNip }).from(factoriesTable).where(eq(factoriesTable.id, fid)))[0]!.n;
  const before = await nipOf(poz.id);
  const bad = await patchNip(om, poz.id, "1234567890");
  assert.equal(bad.status, 400); assert.equal(bad.body.code, "badNip");
  assert.equal(await nipOf(poz.id), before, "невірний номер нічого не міняє");
  assert.equal((await patchNip(om, poz.id, "abc")).body.code, "badNip", "непорожнє без цифр — помилка, а не «прибрати NIP»");
  assert.equal(await nipOf(poz.id), before);
  assert.equal((await patchNip(om, poz.id, "779-190-60-82")).status, 200);
  assert.equal(await nipOf(poz.id), "7791906082", "зберігаються лише цифри");
  assert.equal((await patchNip(om, poz.id, "7791906082")).status, 200, "той самий номер — не помилка");
  assert.equal((await patchNip(om, lodz.id, "7791906082")).status, 403, "фабрика поза доступом");
  assert.equal((await patchNip(main, poz.id, "")).status, 200);
  assert.equal(await nipOf(poz.id), null, "порожньо — прибрати");
  const list = await request(app).get("/api/contract-data").set("Cookie", main.cookie);
  assert.equal(list.body.factories.find((x: any) => x.id === poz.id).clientNip, null);
});
