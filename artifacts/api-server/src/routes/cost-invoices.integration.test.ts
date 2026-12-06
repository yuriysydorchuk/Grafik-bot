import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app, hasTestDb, resetDb, closeDb, seedAdmin, seedRole, db, companiesTable } from "../test/harness.ts";
import { invoicesTable, ksefInvoicesTable, invoiceSellerPrefsTable, bankTransactionsTable, counterpartiesTable, counterpartyAccountsTable, invoiceAuditTable } from "@workspace/db";
import { sql, eq } from "drizzle-orm";
import { matchKsefPayments, numberAnchored } from "../services/ksef.ts";

// Фактури коштові: спосіб оплати (переказ/готівка, ручний ?? авто), «рапорт
// готівковий», термін оплати KSeF-рядків, протерміновані в підсумках, гейт
// costInvoices, «хто вніс» на локальних рядках.
const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" } as const;
const MONTH = "2026-08";
const PAST_DUE = "2026-08-01"; // раніше за будь-яке «сьогодні» цих тестів

let buch = "";
let companyId = 0;
beforeEach(async () => {
  if (!hasTestDb) return;
  await resetDb();
  // invoices/ksef_invoices/invoice_audit не входять у стандартний resetDb — чистимо самі
  await db.delete(invoiceSellerPrefsTable);
  await db.execute(sql.raw("TRUNCATE invoices, ksef_invoices, invoice_audit, bank_transactions, counterparty_accounts, counterparties RESTART IDENTITY CASCADE"));
  await seedRole("buch", ["costInvoices"], ["/cost-invoices"]);
  buch = (await seedAdmin({ role: "buch", name: "Кшєнгова" })).cookie;
  const [co] = await db.insert(companiesTable).values({ name: "ES" }).returning({ id: companiesTable.id });
  companyId = co!.id;
});
after(async () => { if (hasTestDb) await closeDb(); });

async function insertKsef(over: Partial<typeof ksefInvoicesTable.$inferInsert> = {}): Promise<number> {
  const [row] = await db.insert(ksefInvoicesTable).values({
    companyId, kind: "purchase", ksefNumber: `KSEF-${Math.random().toString(36).slice(2)}`,
    invoiceNumber: "FZ 7/08/2026", issueDate: "2026-08-05", net: 100, vat: 23, gross: 123,
    revenueMonth: MONTH, ...over,
  }).returning({ id: ksefInvoicesTable.id });
  return row!.id;
}

test("GET: термін/прострочення KSeF-рядка, авто-метод з XML, addedBy на локальних", opts, async () => {
  await insertKsef({ dueDate: PAST_DUE, paymentMethodXml: "przelew" });
  const created = await request(app).post("/api/cost-invoices").set("Cookie", buch).set(H)
    .send({ companyId, issueDate: "2026-08-06", number: "FV 1/08/2026", amount: "200", dueDate: PAST_DUE });
  assert.equal(created.status, 200);

  const r = await request(app).get(`/api/cost-invoices?month=${MONTH}`).set("Cookie", buch);
  assert.equal(r.status, 200);
  const ksefRow = r.body.rows.find((x: any) => x.origin === "ksef");
  const localRow = r.body.rows.find((x: any) => x.origin === "local");
  assert.equal(ksefRow.dueDate, PAST_DUE);
  assert.equal(ksefRow.overdue, true, "неоплачена з минулим терміном — прострочена");
  assert.equal(ksefRow.paymentMethod, "przelew");
  assert.equal(ksefRow.paymentMethodSource, "auto", "метод з XML — авто, не ручний");
  assert.equal(localRow.addedBy, "Кшєнгова");
  assert.ok(localRow.addedAt, "час внесення віддається");
  assert.equal(localRow.overdue, true);
  // підсумки: обидві протерміновані; переказ — лише KSeF-рядок (123)
  assert.equal(r.body.totals.overdueCount, 2);
  assert.equal(r.body.totals.overdueGross, 323);
  assert.equal(r.body.totals.przelewGross, 123);
  assert.equal(r.body.totals.gotowkaCount, 0);
  assert.ok("ksefSync" in r.body, "статус останнього синку присутній у відповіді");
});

test("PATCH: ручний метод/рапорт на обох типах рядків, термін KSeF правиться", opts, async () => {
  const kid = await insertKsef({ paymentMethodXml: "przelew" });
  const created = await request(app).post("/api/cost-invoices").set("Cookie", buch).set(H)
    .send({ companyId, issueDate: "2026-08-06", number: "FV 2/08/2026", amount: "50" });

  // локальний: готівка + рапорт готівковий
  const lp = await request(app).patch(`/api/cost-invoices/${created.body.id}`).set("Cookie", buch).set(H)
    .send({ paymentMethod: "gotowka", cashReport: true });
  assert.equal(lp.status, 200);
  // ksef: ручний метод перекриває XML; термін оплати вписується
  const kp = await request(app).patch(`/api/cost-invoices/ksef/${kid}`).set("Cookie", buch).set(H)
    .send({ paymentMethod: "gotowka", cashReport: true, dueDate: "2026-12-30" });
  assert.equal(kp.status, 200);

  const r = await request(app).get(`/api/cost-invoices?month=${MONTH}`).set("Cookie", buch);
  const ksefRow = r.body.rows.find((x: any) => x.origin === "ksef");
  const localRow = r.body.rows.find((x: any) => x.origin === "local");
  assert.equal(ksefRow.paymentMethod, "gotowka");
  assert.equal(ksefRow.paymentMethodSource, "manual");
  assert.equal(ksefRow.cashReport, true);
  assert.equal(ksefRow.dueDate, "2026-12-30");
  assert.equal(ksefRow.overdue, false, "термін у майбутньому — не прострочена");
  assert.equal(localRow.paymentMethod, "gotowka");
  assert.equal(localRow.cashReport, true);
  assert.equal(r.body.totals.gotowkaGross, 173);

  // скидання на авто: null повертає метод з XML
  await request(app).patch(`/api/cost-invoices/ksef/${kid}`).set("Cookie", buch).set(H).send({ paymentMethod: null });
  const r2 = await request(app).get(`/api/cost-invoices?month=${MONTH}`).set("Cookie", buch);
  const k2 = r2.body.rows.find((x: any) => x.origin === "ksef");
  assert.equal(k2.paymentMethod, "przelew");
  assert.equal(k2.paymentMethodSource, "auto");
});

test("проформа: чекбокс на ручній фактурі, нотатка на обох типах рядків (KSeF+local)", opts, async () => {
  const created = await request(app).post("/api/cost-invoices").set("Cookie", buch).set(H)
    .send({ companyId, issueDate: "2026-08-06", number: "PF 1/08/2026", amount: "150", isProforma: true, note: "чекаємо оригінал" });
  assert.equal(created.status, 200);

  const kid = await insertKsef({});
  await request(app).patch(`/api/cost-invoices/ksef/${kid}`).set("Cookie", buch).set(H).send({ note: "уточнити суму з бухгалтерією" });

  const r = await request(app).get(`/api/cost-invoices?month=${MONTH}`).set("Cookie", buch);
  const localRow = r.body.rows.find((x: any) => x.id === created.body.id && x.origin === "local");
  assert.equal(localRow.isProforma, true);
  assert.equal(localRow.note, "чекаємо оригінал");
  const ksefRow = r.body.rows.find((x: any) => x.origin === "ksef");
  assert.equal(ksefRow.note, "уточнити суму з бухгалтерією");
  assert.equal(ksefRow.isProforma, false, "проформа — лише для ручних/скан рядків");

  // зняти позначку проформи
  await request(app).patch(`/api/cost-invoices/${created.body.id}`).set("Cookie", buch).set(H).send({ isProforma: false });
  const r2 = await request(app).get(`/api/cost-invoices?month=${MONTH}`).set("Cookie", buch);
  assert.equal(r2.body.rows.find((x: any) => x.id === created.body.id).isProforma, false);
});

test("гейт: роль без costInvoices не бачить модуль; хибний метод — 400", opts, async () => {
  await seedRole("plain", [], ["/"]);
  const plain = (await seedAdmin({ role: "plain" })).cookie;
  const denied = await request(app).get(`/api/cost-invoices?month=${MONTH}`).set("Cookie", plain);
  assert.equal(denied.status, 403);

  const kid = await insertKsef();
  const bad = await request(app).patch(`/api/cost-invoices/ksef/${kid}`).set("Cookie", buch).set(H)
    .send({ paymentMethod: "karta" });
  assert.equal(bad.status, 400);
});

test("аудит: PATCH пише історію з іменем адміна, GET /cost-invoices/audit віддає", opts, async () => {
  const kid = await insertKsef({});
  await request(app).patch(`/api/cost-invoices/ksef/${kid}`).set("Cookie", buch).set(H)
    .send({ paymentMethod: "gotowka", cashReport: true });
  const created = await request(app).post("/api/cost-invoices").set("Cookie", buch).set(H)
    .send({ companyId, issueDate: "2026-08-06", number: "FV 9/08/2026", amount: "10" });

  const ka = await request(app).get(`/api/cost-invoices/audit?origin=ksef&id=${kid}`).set("Cookie", buch);
  assert.equal(ka.status, 200);
  assert.equal(ka.body.entries.length, 1);
  assert.equal(ka.body.entries[0].action, "updated");
  assert.equal(ka.body.entries[0].adminName, "Кшєнгова");
  const fields = ka.body.entries[0].changes.map((c: any) => c.field).sort();
  assert.deepEqual(fields, ["cashReport", "paymentMethod"]);

  const la = await request(app).get(`/api/cost-invoices/audit?origin=local&id=${created.body.id}`).set("Cookie", buch);
  assert.equal(la.body.entries.length, 1);
  assert.equal(la.body.entries[0].action, "created");
  assert.equal(la.body.entries[0].adminName, "Кшєнгова");
});

test("запамʼятаний спосіб постачальника: дає авто-спосіб без ручного й без банку, забувається", opts, async () => {
  const plain = await insertKsef({ sellerNip: "521-000-11-22", paymentMethodXml: "przelew", invoiceNumber: "A1" });
  const manual = await insertKsef({ sellerNip: "5210001122", paymentMethod: "przelew", invoiceNumber: "A2" });
  const banked = await insertKsef({ sellerNip: "5210001122", paidVia: "bank", paidTxnId: 77, paidDate: "2026-08-20", invoiceNumber: "A3" });
  const other = await insertKsef({ sellerNip: "7770002233", paymentMethodXml: "przelew", invoiceNumber: "A4" });

  for (const nip of ["12", {}, null]) {
    const bad = await request(app).put("/api/cost-invoices/seller-prefs").set("Cookie", buch).set(H).send({ nip, paymentMethod: "gotowka" });
    assert.equal(bad.status, 400);
  }
  // з префіксом країни й дефісами — той самий ключ, що й «голий» NIP у фактурі
  const put = await request(app).put("/api/cost-invoices/seller-prefs").set("Cookie", buch).set(H).send({ nip: "PL 521-000-11-22", paymentMethod: "gotowka" });
  assert.equal(put.status, 200);
  assert.equal(put.body.nip, "5210001122");

  let r = await request(app).get(`/api/cost-invoices?month=${MONTH}`).set("Cookie", buch);
  const byId = (id: number) => r.body.rows.find((x: any) => x.origin === "ksef" && x.id === id);
  assert.equal(byId(plain).paymentMethod, "gotowka", "запамʼятане сильніше за XML");
  assert.equal(byId(plain).paymentMethodSource, "auto");
  assert.equal(byId(plain).methodBySeller, true);
  assert.equal(byId(manual).paymentMethod, "przelew", "ручний вибір у рядку не перебивається");
  assert.equal(byId(manual).methodBySeller, false);
  assert.equal(byId(banked).paymentMethod, "przelew", "банківський матч — факт, сильніший за запамʼятане");
  assert.equal(byId(banked).methodBySeller, false);
  assert.equal(byId(other).paymentMethod, "przelew", "інший постачальник не зачеплений");
  assert.deepEqual(r.body.sellerMethods, { "5210001122": "gotowka" });

  const del = await request(app).put("/api/cost-invoices/seller-prefs").set("Cookie", buch).set(H).send({ nip: "5210001122", paymentMethod: null });
  assert.equal(del.status, 200);
  r = await request(app).get(`/api/cost-invoices?month=${MONTH}`).set("Cookie", buch);
  assert.equal(byId(plain).paymentMethod, "przelew", "після «забути» — знову з XML");
  assert.deepEqual(r.body.sellerMethods, {});
});

// ── підказки оплати («схоже на цю оплату») і матч номера без пробілів ─────────
let txnSeq = 0;
async function outgoing(over: Partial<typeof bankTransactionsTable.$inferInsert> = {}): Promise<number> {
  const [row] = await db.insert(bankTransactionsTable).values({
    companyId, valueDate: "2026-08-20", direction: "out", amount: 123, title: "przelew", source: "mt940", dedupHash: `ci${++txnSeq}`, ...over,
  }).returning({ id: bankTransactionsTable.id });
  return row!.id;
}
const IBAN = "PL61109010140000071219812874";
async function supplier(nip: string): Promise<void> {
  const [c] = await db.insert(counterpartiesTable).values({ name: "Постачальник", kind: "supplier", nip }).returning({ id: counterpartiesTable.id });
  await db.insert(counterpartyAccountsTable).values({ counterpartyId: c!.id, iban: IBAN });
}
const suggestions = async () => (await request(app).get(`/api/cost-invoices/pay-suggestions?month=${MONTH}`).set("Cookie", buch)).body.suggestions as Record<string, { txnId: number; why: string }[]>;
const ksefState = async (id: number) => (await db.select({ paidDate: ksefInvoicesTable.paidDate, paidVia: ksefInvoicesTable.paidVia, paidTxnId: ksefInvoicesTable.paidTxnId, manualStatus: ksefInvoicesTable.manualStatus }).from(ksefInvoicesTable).where(eq(ksefInvoicesTable.id, id)))[0]!;

test("матчер: номер фактури збігається без огляду на пробіли («FV385/26 - TH» ↔ «FV385/26-TH»)", opts, async () => {
  const a = await insertKsef({ invoiceNumber: "FV385/26 - TH", gross: 13920.01 });
  const b = await insertKsef({ invoiceNumber: "FV/24/2026", gross: 4489.5 });
  const other = await insertKsef({ invoiceNumber: "FV 999/26", gross: 50 });
  const ta = await outgoing({ title: "FV385/26-TH", amount: 13920.01 });
  const tb = await outgoing({ title: "ZAPLATA FV /24/2026", amount: 4489.5 });
  await outgoing({ title: "FV999/26", amount: 51 }); // сума інша — авто не закриває
  await matchKsefPayments();
  assert.deepEqual(await ksefState(a), { paidDate: "2026-08-20", paidVia: "bank", paidTxnId: ta, manualStatus: null });
  assert.equal((await ksefState(b)).paidTxnId, tb);
  assert.equal((await ksefState(other)).paidDate, null);
});

test("матчер: склеєні пробіли не дають чужого номера — пробіл між цифрами й межі цифр", opts, async () => {
  // «FV1 385/26» — це не «1385/26»: пробіл між двома цифрами лишається роздільником
  const a = await insertKsef({ invoiceNumber: "1385/26", gross: 80 });
  await outgoing({ title: "FV1 385/26", amount: 80 });
  // «FV1» не знаходиться у «FV 10»: цифра номера не продовжується цифрою призначення
  const b = await insertKsef({ invoiceNumber: "FV1", gross: 90 });
  await outgoing({ title: "oplata FV 10", amount: 90 });
  // спецсимволи номера — літерали, а не регулярний вираз (неекранований «[1]+» зламав би запит)
  const d = await insertKsef({ invoiceNumber: "A[1]+2/26", gross: 96 });
  const td = await outgoing({ title: "zapl. A [1]+2/26", amount: 96 });
  await matchKsefPayments();
  for (const id of [a, b]) assert.equal((await ksefState(id)).paidDate, null, `авто не закриває ${id}`);
  assert.equal((await ksefState(d)).paidTxnId, td);
});

test("підказки: зайнятий переказ не пропонується вдруге, пакетний ділиться в межах суми, одночасні підтвердження — одне", opts, async () => {
  const [other] = await db.insert(companiesTable).values({ name: "ESO" }).returning({ id: companiesTable.id });
  await supplier("5210001122");
  // однаковий номер і сума у двох постачальників, переказ з рахунку іншої фірми: після підтвердження першої — другій не пропонується
  const a1 = await insertKsef({ invoiceNumber: "FA/7/2026", gross: 300, sellerNip: "1111111111" });
  const a2 = await insertKsef({ invoiceNumber: "FA/7/2026", gross: 300, sellerNip: "2222222222" });
  const ta = await outgoing({ companyId: other!.id, title: "FA/7/2026", amount: 300 });
  let sg = await suggestions();
  assert.deepEqual(sg[`k${a1}`]?.map(x => x.why), ["number"]);
  assert.equal((await request(app).post(`/api/cost-invoices/ksef/${a1}/match`).set("Cookie", buch).set(H).send({ txnId: ta })).status, 200);
  assert.equal((await suggestions())[`k${a2}`], undefined);
  assert.equal((await request(app).post(`/api/cost-invoices/ksef/${a2}/match`).set("Cookie", buch).set(H).send({ txnId: ta })).status, 409);
  // пакетний переказ 1000 на дві фактури по 500: третя на 500 уже не вміщається
  const p = await Promise.all(["P/1/2026", "P/2/2026", "P/3/2026"].map(n => insertKsef({ invoiceNumber: n, gross: 500, sellerNip: "5210001122" })));
  const tp = await outgoing({ title: "P/1/2026, P/2/2026, P/3/2026", amount: 1000, counterpartyAccount: IBAN });
  for (const id of p.slice(0, 2)) assert.equal((await request(app).post(`/api/cost-invoices/ksef/${id}/match`).set("Cookie", buch).set(H).send({ txnId: tp })).status, 200);
  assert.equal((await suggestions())[`k${p[2]}`], undefined, "сума переказу вже розподілена");
  assert.equal((await request(app).post(`/api/cost-invoices/ksef/${p[2]}/match`).set("Cookie", buch).set(H).send({ txnId: tp })).status, 409);
  // дві однакові фактури постачальника й один переказ: одночасні підтвердження — проходить рівно одне
  const r1 = await insertKsef({ invoiceNumber: "R/1", gross: 700, sellerNip: "5210001122" });
  const r2 = await insertKsef({ invoiceNumber: "R/2", gross: 700, sellerNip: "5210001122" });
  const tr = await outgoing({ title: "oplata", amount: 700, counterpartyAccount: IBAN });
  const both = await Promise.all([r1, r2].map(id => request(app).post(`/api/cost-invoices/ksef/${id}/match`).set("Cookie", buch).set(H).send({ txnId: tr })));
  assert.deepEqual(both.map(x => x.status).sort(), [200, 409]);
  assert.equal((await db.select().from(ksefInvoicesTable).where(eq(ksefInvoicesTable.paidTxnId, tr))).length, 1);
});

test("numberAnchored: номер не має бути шматком довшого числа", () => {
  assert.equal(numberAnchored("FV125/2026", "25/2026"), false);
  assert.equal(numberAnchored("ZA25/2026ORAZ125/2026", "25/2026"), true);
  assert.equal(numberAnchored("FV25/20261", "25/2026"), false);
  assert.equal(numberAnchored("ZAPLATAFV385/26-TH", "FV385/26-TH"), true);
  assert.equal(numberAnchored("1/26", "1/2"), false, "закороткий номер — не якір");
});

test("підказки: лише з якорем (номер або рахунок постачальника), ніколи за самою сумою; підтвердження й зняття", opts, async () => {
  const [other] = await db.insert(companiesTable).values({ name: "ESO" }).returning({ id: companiesTable.id });
  await supplier("5210001122");
  // A: номер + точна сума, але переказ з рахунку іншої нашої фірми
  const a = await insertKsef({ invoiceNumber: "FA/100/08", gross: 500 });
  const ta = await outgoing({ companyId: other!.id, title: "FA/100/08", amount: 500 });
  // B: номер у призначенні, сума інша: без постачальника — ні, з рахунком постачальника — так
  const b1 = await insertKsef({ invoiceNumber: "12/08/2026", gross: 900, sellerNip: "1111111111" });
  await outgoing({ title: "zaplata 12/08/2026", amount: 450 });
  const b2 = await insertKsef({ invoiceNumber: "77/08/2026", gross: 900, sellerNip: "5210001122" });
  const tb2 = await outgoing({ title: "czesc 77/08/2026", amount: 450, counterpartyAccount: "PL61 1090 1014 0000 0712 1981 2874" });
  // C: та сама сума без номера й без рахунку постачальника — підказки НЕМАЄ
  const c = await insertKsef({ invoiceNumber: "ZZ/9", gross: 321.55, sellerNip: "2222222222" });
  await outgoing({ title: "platnosc karta", amount: 321.55 });
  // D: рахунок постачальника + точна сума, дві однакові фактури (неоднозначно → авто не бере)
  const d1 = await insertKsef({ invoiceNumber: "D/1", gross: 700, sellerNip: "5210001122" });
  const d2 = await insertKsef({ invoiceNumber: "D/2", gross: 700, sellerNip: "5210001122" });
  const td = await outgoing({ title: "oplata", amount: 700, counterpartyAccount: IBAN });
  // E: «25/2026» всередині «125/2026» при точній сумі — не якір
  const e = await insertKsef({ invoiceNumber: "25/2026", gross: 60 });
  await outgoing({ companyId: other!.id, title: "FV 125/2026", amount: 60 });

  await matchKsefPayments();
  for (const id of [a, b1, b2, c, d1, d2, e]) assert.equal((await ksefState(id)).paidDate, null, `авто не закриває ${id}`);

  let sg = await suggestions();
  assert.deepEqual(sg[`k${a}`]?.map(x => [x.txnId, x.why]), [[ta, "number"]]);
  assert.equal(sg[`k${b1}`], undefined);
  assert.deepEqual(sg[`k${b2}`]?.map(x => [x.txnId, x.why]), [[tb2, "number_amount"]]);
  assert.equal(sg[`k${c}`], undefined, "сама сума — не підказка");
  assert.deepEqual(sg[`k${d1}`]?.map(x => [x.txnId, x.why]), [[td, "supplier"]]);
  assert.deepEqual(sg[`k${d2}`]?.map(x => [x.txnId, x.why]), [[td, "supplier"]]);
  assert.equal(sg[`k${e}`], undefined);

  // чужий/вигаданий переказ не підтверджується
  assert.equal((await request(app).post(`/api/cost-invoices/ksef/${c}/match`).set("Cookie", buch).set(H).send({ txnId: td })).status, 409);
  // підтвердження: фактура закрита датою переказу, у журналі — хто
  const ok1 = await request(app).post(`/api/cost-invoices/ksef/${d1}/match`).set("Cookie", buch).set(H).send({ txnId: td });
  assert.equal(ok1.status, 200);
  assert.deepEqual(await ksefState(d1), { paidDate: "2026-08-20", paidVia: "confirmed", paidTxnId: td, manualStatus: null });
  const audit = await db.select().from(invoiceAuditTable).where(eq(invoiceAuditTable.invoiceId, d1));
  assert.equal(audit.at(-1)?.adminName, "Кшєнгова");
  assert.ok(JSON.stringify(audit.at(-1)?.changes).includes("paidMatch"));
  // переказ зайнятий → друга фактура підказки вже не має, повторне підтвердження — 409
  sg = await suggestions();
  assert.equal(sg[`k${d2}`], undefined);
  assert.equal(sg[`k${d1}`], undefined, "оплачена — без підказок");
  assert.equal((await request(app).post(`/api/cost-invoices/ksef/${d2}/match`).set("Cookie", buch).set(H).send({ txnId: td })).status, 409);
  // у списку — оплачена «confirmed», авто-спосіб «переказ»
  const row = (await request(app).get(`/api/cost-invoices?month=${MONTH}`).set("Cookie", buch)).body.rows.find((x: any) => x.key === `k${d1}`);
  assert.equal(row.paid, true); assert.equal(row.paidSource, "confirmed"); assert.equal(row.paymentMethod, "przelew");
  // «не оплачено» знімає саму привʼязку — переказ знову вільний
  assert.equal((await request(app).patch(`/api/cost-invoices/ksef/${d1}`).set("Cookie", buch).set(H).send({ paid: false })).status, 200);
  assert.deepEqual(await ksefState(d1), { paidDate: null, paidVia: null, paidTxnId: null, manualStatus: null });
  assert.deepEqual((await suggestions())[`k${d2}`]?.map(x => x.txnId), [td]);
});

test("підказки: гейт — без costInvoices ні списку підказок, ні підтвердження", opts, async () => {
  await seedRole("plain", [], ["/workers"]);
  const plain = (await seedAdmin({ role: "plain" })).cookie;
  assert.equal((await request(app).get(`/api/cost-invoices/pay-suggestions?month=${MONTH}`).set("Cookie", plain)).status, 403);
  assert.equal((await request(app).post(`/api/cost-invoices/ksef/1/match`).set("Cookie", plain).set(H).send({ txnId: 1 })).status, 403);
});
