import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { app, hasTestDb, resetDb, seedAdmin, seedRole, closeDb, db, adminsTable, factoriesTable } from "../test/harness.ts";
import { documentTemplatesTable } from "@workspace/db";
import { eq } from "drizzle-orm";

// Шаблони документів зі скоупом (#93, 15.12.2026): регіональний директор читає всю бібліотеку, а створює
// й править лише шаблони СВОЇХ фабрик — спільні, стандартні й шаблони чужих міст для нього лише перегляд.
const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik" } as const;

beforeEach(async () => { if (hasTestDb) await resetDb(); });
after(async () => { if (hasTestDb) await closeDb(); });

async function world() {
  await seedAdmin({ role: "owner", isMain: true, name: "Main" });
  await seedRole("dyr", ["viewWorkers", "editData", "workerDocs"], ["/workers", "/settings", "/document-templates"]);
  await seedRole("dyr_nopage", ["viewWorkers", "editData", "workerDocs"], ["/workers"]);
  const [poz] = await db.insert(factoriesTable).values({ name: "POZ FAB", city: "Познань" }).returning();
  const [lub] = await db.insert(factoriesTable).values({ name: "LUB FAB", city: "Люблін" }).returning();
  const tpl = (v: Partial<typeof documentTemplatesTable.$inferInsert>) => db.insert(documentTemplatesTable).values({ kind: "umowa", title: "T", body: { pl: "<p>x</p>" }, ...v }).returning().then(r => r[0]!);
  const shared = await tpl({ title: "Спільний", scope: "all" });
  const base = await tpl({ title: "Стандартний своєї фабрики", scope: "factory", scopeFactoryIds: [poz!.id], isBase: true });
  const mine = await tpl({ title: "Познань", scope: "factory", scopeFactoryIds: [poz!.id] });
  const foreign = await tpl({ title: "Люблін", scope: "factory", scopeFactoryIds: [lub!.id] });
  const mixed = await tpl({ title: "Обидва міста", scope: "factory", scopeFactoryIds: [poz!.id, lub!.id] });
  const unbound = await tpl({ title: "Нічий, чужий автор", scope: "factory", scopeFactoryIds: [] });
  const dyr = await seedAdmin({ role: "dyr", name: "Dyrektor" });
  const nopage = await seedAdmin({ role: "dyr_nopage", name: "No page" });
  for (const a of [dyr, nopage]) await db.update(adminsTable).set({ scopeCities: ["Познань"] }).where(eq(adminsTable.id, a.adminId));
  return { dyr, nopage, poz: poz!, lub: lub!, shared, base, mine, foreign, mixed, unbound };
}
const put = (cookie: string, id: number, body: object) => request(app).put(`/api/document-templates/${id}`).set("Cookie", cookie).set(H).send(body);

test("скоуп-адмін править лише шаблон своїх фабрик; спільний, стандартний, чужий, змішаний і нічий — 403", opts, async () => {
  const w = await world();
  assert.equal((await put(w.dyr.cookie, w.mine.id, { body: { pl: "<p>нове</p>" } })).status, 200);
  for (const t of [w.shared, w.base, w.foreign, w.mixed, w.unbound]) {
    assert.equal((await put(w.dyr.cookie, t.id, { body: { pl: "<p>зламав</p>" } })).status, 403, t.title);
    assert.equal((await request(app).delete(`/api/document-templates/${t.id}`).set("Cookie", w.dyr.cookie).set(H)).status, 403, t.title);
    assert.equal((await request(app).post(`/api/document-templates/${t.id}/translate`).set("Cookie", w.dyr.cookie).set(H).send({})).status, 403, t.title);
  }
  const [still] = await db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.id, w.shared.id));
  assert.equal((still!.body as Record<string, string>).pl, "<p>x</p>");
  // читати може все
  assert.equal((await request(app).get(`/api/document-templates/${w.shared.id}`).set("Cookie", w.dyr.cookie)).status, 200);
});

test("свій шаблон не можна розширити на чужу фабрику, «скрізь», фірму чи зробити стандартним", opts, async () => {
  const w = await world();
  assert.equal((await put(w.dyr.cookie, w.mine.id, { scopeFactoryIds: [w.poz.id, w.lub.id] })).status, 403);
  assert.equal((await put(w.dyr.cookie, w.mine.id, { scope: "all" })).status, 403);
  assert.equal((await put(w.dyr.cookie, w.mine.id, { scope: "company", scopeCompanyIds: [1] })).status, 403);
  assert.equal((await put(w.dyr.cookie, w.mine.id, { isBase: true })).status, 403);
  // обробник читає `!!isBase` — рядок і число теж не проходять
  assert.equal((await put(w.dyr.cookie, w.mine.id, { isBase: "true" })).status, 403);
  assert.equal((await put(w.dyr.cookie, w.mine.id, { isBase: 1 })).status, 403);
  const [row] = await db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.id, w.mine.id));
  assert.deepEqual(row!.scopeFactoryIds, [w.poz.id]); assert.equal(row!.scope, "factory"); assert.equal(row!.isBase, false);
});

test("новий шаблон і клон: лише на свої фабрики; клон спільного стає власним і правиться", opts, async () => {
  const w = await world();
  const mk = (body: object) => request(app).post("/api/document-templates").set("Cookie", w.dyr.cookie).set(H).send({ kind: "umowa", title: "Новий", body: { pl: "<p>n</p>" }, ...body });
  assert.equal((await mk({ scope: "all" })).status, 403);
  assert.equal((await mk({ scope: "factory", scopeFactoryIds: [w.lub.id] })).status, 403);
  assert.equal((await mk({ scope: "factory", scopeFactoryIds: [w.poz.id], isBase: true })).status, 403);
  const created = await mk({ scope: "factory", scopeFactoryIds: [w.poz.id] });
  assert.equal(created.status, 200);
  const clone = await request(app).post(`/api/document-templates/${w.shared.id}/clone`).set("Cookie", w.dyr.cookie).set(H).send({ title: "Копія" });
  assert.equal(clone.status, 200);
  assert.deepEqual(clone.body.scopeFactoryIds, []); assert.equal(clone.body.isBase, false);
  assert.equal((await put(w.dyr.cookie, clone.body.id, { scopeFactoryIds: [w.poz.id], body: { pl: "<p>для Познані</p>" } })).status, 200);
  assert.equal((await put(w.dyr.cookie, clone.body.id, { scopeFactoryIds: [w.lub.id] })).status, 403);
});

test("без сторінки «Шаблони документів» скоуп-адмін шаблонів не править і не створює", opts, async () => {
  const w = await world();
  assert.equal((await put(w.nopage.cookie, w.mine.id, { title: "x" })).status, 403);
  assert.equal((await request(app).post(`/api/document-templates/${w.shared.id}/clone`).set("Cookie", w.nopage.cookie).set(H).send({})).status, 403);
});
