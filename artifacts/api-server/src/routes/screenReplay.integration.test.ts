import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import request from "supertest";
import { app, hasTestDb, resetDb, seedAdmin, seedRole, closeDb } from "../test/harness.ts";
import { REPLAY_DIR, appendReplayChunk } from "../services/screenReplay.ts";

// Запис екрана (06.12.2026): шматки пише будь-який залогінений, крім головного; дивиться лише головний.
const opts = { skip: hasTestDb ? false : "set TEST_DATABASE_URL to run integration tests" };
const H = { "X-Requested-With": "grafik", "Content-Type": "application/octet-stream" } as const;
const chunk = (...events: object[]) => zlib.gzipSync(events.map(e => JSON.stringify(e)).join("\n") + "\n");
const files = (adminId: number) => fs.existsSync(REPLAY_DIR)
  ? fs.readdirSync(REPLAY_DIR).flatMap(day => { const d = path.join(REPLAY_DIR, day, String(adminId)); return fs.existsSync(d) ? fs.readdirSync(d).map(n => path.join(d, n)) : []; })
  : [];
// test-hooks вимикає журнали спільним вимикачем; запис екрана вмикаємо лише на час запиту
// (POST /activity/replay журнал дій і так пропускає)
async function on<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.ACTIVITY_LOG_ENABLED;
  process.env.ACTIVITY_LOG_ENABLED = "1";
  try { return await fn(); } finally { process.env.ACTIVITY_LOG_ENABLED = prev; }
}
const post = (cookie: string, tab: string, body: Buffer) => on(() => request(app).post(`/api/activity/replay?tab=${tab}`).set("Cookie", cookie).set(H).send(body));

beforeEach(async () => { if (hasTestDb) { await resetDb(); fs.rmSync(REPLAY_DIR, { recursive: true, force: true }); } });
after(async () => { if (hasTestDb) { fs.rmSync(REPLAY_DIR, { recursive: true, force: true }); await closeDb(); } });

test("шматки вкладки дописуються в один файл; список і відтворення — лише головному", opts, async () => {
  await seedRole("editor", ["editData"], ["/workers"]);
  const main = await seedAdmin({ role: "owner", isMain: true, name: "Main" });
  const office = await seedAdmin({ role: "editor", name: "Office" });

  assert.equal((await post(office.cookie, "tabaaa111", chunk({ type: 4, timestamp: 1 }, { type: 2, timestamp: 2 }))).status, 200);
  assert.equal((await post(office.cookie, "tabaaa111", chunk({ type: 3, timestamp: 3 }))).status, 200);
  assert.equal((await post(office.cookie, "tabbbb222", chunk({ type: 4, timestamp: 9 }))).status, 200);
  assert.equal(files(office.adminId).length, 2, "файл на вкладку, не на шматок");

  const list = await request(app).get("/api/activity/replays").set("Cookie", main.cookie);
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 2);
  const it = list.body.items.find((x: { file: string }) => x.file.endsWith("-tabaaa111"));
  assert.equal(it.adminId, office.adminId);
  assert.equal(it.adminName, "Office");

  const play = await request(app).get(`/api/activity/replays/${it.day}/${it.adminId}/${it.file}`).set("Cookie", main.cookie).buffer(true).parse((res, cb) => {
    const parts: Buffer[] = []; res.on("data", (c: Buffer) => parts.push(c)); res.on("end", () => cb(null, Buffer.concat(parts).toString("utf8")));
  });
  assert.equal(play.status, 200);
  assert.deepEqual((play.body as string).trim().split("\n").map(l => JSON.parse(l).timestamp), [1, 2, 3], "обидва шматки, у порядку надходження");

  // не головний (навіть сам автор запису) не бачить ні списку, ні файла
  assert.equal((await request(app).get("/api/activity/replays").set("Cookie", office.cookie)).status, 403);
  assert.equal((await request(app).get(`/api/activity/replays/${it.day}/${it.adminId}/${it.file}`).set("Cookie", office.cookie)).status, 403);
  // чужі шляхи з теки записів не дістати
  for (const bad of [`${it.day}/${it.adminId}/..%2F..%2F..%2Fx`, `${it.day}/${it.adminId}/${it.file}.ndjson.gz`, `..%2F${it.day}/${it.adminId}/${it.file}`, `${it.day}/0/${it.file}`])
    assert.equal((await request(app).get(`/api/activity/replays/${bad}`).set("Cookie", main.cookie)).status, 404, bad);
});

test("головного не пишемо; вимкнений запис і битий шматок файлів не лишають", opts, async () => {
  await seedRole("editor", ["editData"], ["/workers"]);
  const main = await seedAdmin({ role: "owner", isMain: true });
  const office = await seedAdmin({ role: "editor" });
  const ok = chunk({ type: 4, timestamp: 1 });

  const m = await post(main.cookie, "tabmain001", ok);
  assert.equal(m.status, 200);
  assert.equal(m.body.off, true);
  assert.equal(files(main.adminId).length, 0);

  // вимкнено (у тестах — спільним вимикачем журналів): відповідь ок, файла нема
  const offRes = await request(app).post("/api/activity/replay?tab=taboff0001").set("Cookie", office.cookie).set(H).send(ok);
  assert.equal(offRes.body.off, true);

  assert.equal((await post(office.cookie, "tabbad0001", Buffer.from("це не gzip, а просто довгий текст для перевірки"))).status, 400);
  const torn = ok.subarray(0, ok.length - 6); // обірваний gzip зіпсував би читання всього файла
  assert.equal((await post(office.cookie, "tabbad0002", torn)).status, 400);
  assert.equal((await post(office.cookie, "../../etc", ok)).status, 400, "id вкладки — лише за шаблоном");
  assert.equal(files(office.adminId).length, 0);

  // без CSRF-заголовка шматок не приймається
  const noCsrf = await on(() => request(app).post("/api/activity/replay?tab=tabcsrf001").set("Cookie", office.cookie).set("Content-Type", "application/octet-stream").send(ok));
  assert.equal(noCsrf.status, 403);

  // /auth/me: прапорець запису лише не головному й лише коли ввімкнено
  assert.equal((await on(() => request(app).get("/api/auth/me").set("Cookie", office.cookie))).body.replay, true);
  assert.equal((await on(() => request(app).get("/api/auth/me").set("Cookie", main.cookie))).body.replay, false);
  assert.equal((await request(app).get("/api/auth/me").set("Cookie", office.cookie)).body.replay, false);
});

test("роль «лише перегляд» теж пишеться (маршрут у READ_ONLY_ALLOWED_PATHS)", opts, async () => {
  await seedRole("owner_view", ["readOnly", "viewFinance"], ["/finance"]);
  const ro = await seedAdmin({ role: "owner_view" });
  assert.equal((await post(ro.cookie, "tabro00001", chunk({ type: 4, timestamp: 1 }))).status, 200);
  assert.equal(files(ro.adminId).length, 1);
});

test("денна квота рахується по людині, а не по вкладці — паралельні вкладки її не обходять", opts, async () => {
  await seedRole("editor", ["editData"], ["/workers"]);
  const office = await seedAdmin({ role: "editor" });
  const other = await seedAdmin({ role: "editor" });
  // шматок, що майже не стискається (випадкові байти в base64): ~1,2 МБ gzip — під стелею одного шматка (3 МБ)
  const big = zlib.gzipSync(JSON.stringify({ type: 3, timestamp: 1, data: (await import("node:crypto")).randomBytes(1_200_000).toString("base64") }) + "\n");
  assert.ok(big.length > 1_000_000 && big.length < 3 * 1024 * 1024);
  const prev = process.env.REPLAY_DAILY_MB;
  process.env.REPLAY_DAILY_MB = "10"; // найменша дозволена стеля — 10 МБ
  try {
    // 8 вкладок одночасно (більше — «busy»): у 10 МБ влазить не більше ніж floor(10 МБ / розмір шматка)
    const fit = Math.floor(10 * 1024 * 1024 / big.length);
    const res = await Promise.all(Array.from({ length: 8 }, (_, i) => appendReplayChunk(office.adminId, `quotatab${i}0`, big)));
    assert.equal(res.filter(r => r === null).length, Math.min(8, fit));
    assert.equal(res.filter(r => r === "quota").length, 8 - Math.min(8, fit));
    const used = files(office.adminId).reduce((a, f) => a + fs.statSync(f).size, 0);
    assert.ok(used <= 10 * 1024 * 1024, `записано ${used}`);
    // дев'ятий одночасний запит тієї самої людини — відмова «busy», інша людина пише вільно
    const many = await Promise.all(Array.from({ length: 9 }, (_, i) => appendReplayChunk(office.adminId, `busytab00${i}`, chunk({ type: 4, timestamp: i }))));
    assert.equal(many.filter(r => r === "busy").length, 1);
    assert.equal(await appendReplayChunk(other.adminId, "othertab01", chunk({ type: 4, timestamp: 1 })), null);
  } finally { if (prev === undefined) delete process.env.REPLAY_DAILY_MB; else process.env.REPLAY_DAILY_MB = prev; }
});
