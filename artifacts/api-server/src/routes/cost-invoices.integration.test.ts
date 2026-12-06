import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app, hasTestDb, resetDb, closeDb, seedAdmin, seedRole, db, companiesTable } from "../test/harness.ts";
import { invoicesTable, ksefInvoicesTable, invoiceSellerPrefsTable } from "@workspace/db";
import { sql } from "drizzle-orm";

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
  await db.execute(sql.raw("TRUNCATE invoices, ksef_invoices, invoice_audit RESTART IDENTITY CASCADE"));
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
