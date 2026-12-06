// Журнал дій веб-панелі (06.12.2026): кожен запит до /api від залогіненого адміна лягає рядком у
// `admin_activity` — хто, який маршрут, з якої сторінки, статус і тривалість. Тіл запитів не пишемо
// (лише назви полів). Рядки копляться в памʼяті й пишуться пачкою (lib/batchWriter.ts), щоб не
// додавати запис у БД на кожен запит; збій журналу ніколи не валить сам запит. ACTIVITY_LOG_ENABLED=0 — вимкнути.
import type { RequestHandler } from "express";
import { db, adminActivityTable, adminUiEventsTable, botEventsTable } from "@workspace/db";
import { lt, sql } from "drizzle-orm";
import { logger } from "../lib/logger";
import { makeBatchWriter, clipText } from "../lib/batchWriter";
import type { AuthedRequest } from "../lib/auth";

type Row = typeof adminActivityTable.$inferInsert;

const writer = makeBatchWriter<Row>("admin activity", rows => db.insert(adminActivityTable).values(rows));

const SHELL_POLLS = new Set(["/notifications", "/tasks/counters", "/feedback/mine", "/feedback/admin/counters"]);
const enabled = () => !["0", "false"].includes(String(process.env.ACTIVITY_LOG_ENABLED ?? "").toLowerCase());
const clip = (raw: string, n: number) => clipText(raw, n);

// Параметри запиту: до 12 ключів, значення — короткими рядками (масив → через кому).
// Значення параметрів, схожих на секрет (токен, код, підпис), у журнал не йдуть.
const SECRET_KEY = /token|secret|pass|pwd|code|key|sig|hash|auth|jwt|session|otp|cred/i;
function compactQuery(q: unknown): Record<string, string> | null {
  if (!q || typeof q !== "object") return null;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, v] of Object.entries(q as Record<string, unknown>)) {
    if (n >= 12) break;
    out[clip(k, 40)] = SECRET_KEY.test(k) ? "•"
      : Array.isArray(v) ? clip(v.map(x => (typeof x === "object" && x ? "{…}" : String(x ?? ""))).join(","), 80)
      : typeof v === "object" && v ? "{…}" // вкладені параметри не розгортаємо: всередині може бути що завгодно
      : clip(String(v ?? ""), 80);
    n++;
  }
  return n ? out : null;
}

function bodyKeysOf(body: unknown): string[] | null {
  if (!body || typeof body !== "object" || Array.isArray(body) || ArrayBuffer.isView(body)) return null;
  const keys = Object.keys(body as object).slice(0, 30).map(k => clip(k, 40));
  return keys.length ? keys : null;
}

// Шаблон маршруту: Express знає його лише для запиту, що дійшов до хендлера; інакше (403 гейта,
// 404) — фактичний шлях із числами, заміненими на :id, щоб рядки групувались. Коли відповідь
// формує загальний обробник помилок, Express уже повернув baseUrl і від шаблону лишається хвіст
// («/:id» замість «/bank/statements/:id») — тому шаблон беремо лише з тією ж кількістю сегментів.
const segments = (p: string) => p.split("/").filter(Boolean).length;
function routeOf(req: Parameters<RequestHandler>[0], path: string): string {
  const pattern = req.route?.path;
  if (typeof pattern === "string") {
    const full = (`${req.baseUrl ?? ""}${pattern}`.replace(/^\/api/, "").replace(/(.)\/$/, "$1")) || "/";
    if (segments(full) === segments(path)) return full;
  }
  return path.replace(/\/\d+(?=\/|$)/g, "/:id");
}

export const activityMiddleware: RequestHandler = (req, res, next) => {
  // Не дії людини: пачка дій інтерфейсу і фонові опитування оболонки панелі (дзвіночок, лічильники) —
  // вони йдуть із кожної відкритої вкладки раз на 30–120 с і лише засмічували б журнал.
  // власні пачки журналу (кліки, шматки запису екрана раз на ~20 с) у журнал запитів не пишемо — це шум
  if (!enabled() || req.path === "/activity/ui" || req.path === "/activity/replay" || (req.method === "GET" && SHELL_POLLS.has(req.path))) return next();
  const started = process.hrtime.bigint();
  const path = clip(req.path, 300);
  res.on("finish", () => {
    try {
      const admin = (req as AuthedRequest).admin;
      if (!admin) return; // публічні сторінки (підпис, анкета) і невдалі входи — не дії офісу
      writer.push({
        at: new Date(),
        adminId: admin.adminId,
        sessionId: admin.sessionId ?? null,
        method: req.method,
        route: clip(routeOf(req, path), 200),
        path,
        query: compactQuery(req.query),
        bodyKeys: bodyKeysOf(req.body),
        page: clip(String(req.get("X-Grafik-Page") ?? ""), 200) || null,
        status: res.statusCode,
        ms: Math.round(Number(process.hrtime.bigint() - started) / 1e6),
        reqId: String((req as { id?: unknown }).id ?? "") || null,
      });
    } catch (e) { logger.warn({ err: e }, "admin activity: capture failed"); }
  });
  next();
};

// Нічне прибирання: сирі рядки всіх трьох журналів (запити, дії в інтерфейсі, події бота)
// старші за ACTIVITY_LOG_DAYS (типово 180) видаляються.
export async function pruneActivity(): Promise<number> {
  const raw = Math.floor(Number(process.env.ACTIVITY_LOG_DAYS));
  const days = Number.isFinite(raw) && raw >= 7 ? Math.min(raw, 3650) : 180;
  const r = await db.delete(adminActivityTable).where(lt(adminActivityTable.at, sql`now() - make_interval(days => ${days})`));
  const u = await db.delete(adminUiEventsTable).where(lt(adminUiEventsTable.at, sql`now() - make_interval(days => ${days})`));
  const b = await db.delete(botEventsTable).where(lt(botEventsTable.at, sql`now() - make_interval(days => ${days})`));
  return (r.rowCount ?? 0) + (u.rowCount ?? 0) + (b.rowCount ?? 0);
}
