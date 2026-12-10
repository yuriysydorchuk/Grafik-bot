// Події бота (06.12.2026): рядок у `bot_events` на кожен апдейт приватного чату — хто
// (офіс / водій / працівник), що натиснув і скільки тривала обробка. Потрібно, щоб бачити, де люди
// застрягають у сценаріях бота. Вільний текст людини не зберігається (див. labelOf).
import type { Context, MiddlewareFn } from "telegraf";
import { db, adminsTable, driversTable, workersTable, botEventsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { makeBatchWriter, clipText } from "../lib/batchWriter";
import { isKnownBotText } from "../bot/i18n";

type Row = typeof botEventsTable.$inferInsert;
type Actor = { actor: "admin" | "driver" | "worker" | "unknown"; actorId: number | null; exp: number };

const writer = makeBatchWriter<Row>("bot activity", rows => db.insert(botEventsTable).values(rows));
const enabled = () => !["0", "false"].includes(String(process.env.ACTIVITY_LOG_ENABLED ?? "").toLowerCase());

// Хто це — лише підпис рядка журналу, не гейт доступу (гейти — bot/roles.ts). Кеш на 10 хв:
// привʼязка Telegram міняється рідко, а три запити на кожен апдейт — зайве навантаження.
const ACTOR_TTL = 10 * 60_000;
const actors = new Map<string, Actor>();
async function actorOf(tid: string): Promise<Actor> {
  const hit = actors.get(tid);
  if (hit && hit.exp > Date.now()) return hit;
  const [a] = await db.select({ id: adminsTable.id, role: adminsTable.role }).from(adminsTable).where(eq(adminsTable.telegramId, tid));
  const [d] = await db.select({ id: driversTable.id }).from(driversTable).where(eq(driversTable.telegramId, tid));
  const [w] = d || (a && a.role !== "driver") ? [undefined] : await db.select({ id: workersTable.id }).from(workersTable).where(eq(workersTable.telegramId, tid));
  const res: Actor = a && a.role !== "driver" ? { actor: "admin", actorId: a.id, exp: 0 }
    : d ? { actor: "driver", actorId: d.id, exp: 0 }
    : w ? { actor: "worker", actorId: w.id, exp: 0 }
    : { actor: "unknown", actorId: null, exp: 0 };
  // «невідомого» тримаємо лише 15 с: людина посеред реєстрації за хвилину стає працівником, а з 10-хвилинним
  // кешем її перші натискання меню лягали в журнал як «unknown» і виглядали застряглими (розбір 10.12.2026)
  res.exp = Date.now() + (res.actor === "unknown" ? 15_000 : ACTOR_TTL);
  if (actors.size > 5_000) actors.clear();
  actors.set(tid, res);
  return res;
}

// Підпис рядка — лише те, що не є введеним людиною:
//  • текст — тільки коли він точно збігається зі статичним текстом бота (кнопка меню будь-якою
//    мовою); усе інше — «[текст:N]» / «[число]»;
//  • команда — лише її назва; payload /start (токен привʼязки) не пишеться зовсім;
//  • callback — сегменти з малих літер (дія: tsk:done) як є, решта (id, токени) — «#».
const CB_WORD = /^[a-z]{1,12}$/;
export function labelOf(ctx: Context): { kind: string; label: string | null } {
  if (ctx.callbackQuery) {
    const cb = (ctx.callbackQuery as { data?: string }).data;
    if (!cb) return { kind: "callback", label: null };
    const parts = cb.split(/([:_|])/).map(p => (/^[:_|]$/.test(p) || CB_WORD.test(p) ? p : p ? "#" : ""));
    return { kind: "callback", label: clipText(parts.join(""), 64) };
  }
  const m = ctx.message as Record<string, unknown> | undefined;
  if (!m) return { kind: "other", label: null };
  if (typeof m.text === "string") {
    const text = m.text.trim();
    if (text.startsWith("/")) {
      const cmd = text.split(/\s+/, 1)[0]!;
      return { kind: "command", label: /^\/[a-z_]{1,24}(@\w{1,40})?$/i.test(cmd) ? cmd.split("@")[0]! : "[команда]" };
    }
    if (isKnownBotText(text)) return { kind: "text", label: clipText(text, 60) };
    return { kind: "text", label: /^\d+([.,]\d+)?$/.test(text) ? "[число]" : `[текст:${text.length}]` };
  }
  for (const k of ["photo", "document", "contact", "location", "voice", "video"]) if (m[k]) return { kind: k, label: null };
  return { kind: "other", label: null };
}

export const botActivityMiddleware: MiddlewareFn<Context> = async (ctx, next) => {
  if (!enabled() || !ctx.from || (ctx.chat && ctx.chat.type !== "private")) return next();
  const started = Date.now();
  let ok = true;
  try { await next(); }
  catch (e) { ok = false; throw e; }
  finally {
    // Хто це — зʼясовуємо вже після обробки й не чекаючи: запит журналу не має ні затримувати
    // апдейт, ні потрапляти у виміряний час.
    try {
      const tid = String(ctx.from.id);
      const { kind, label } = labelOf(ctx);
      const ms = Date.now() - started;
      void actorOf(tid).then(who => writer.push({ at: new Date(started), telegramId: tid, actor: who.actor, actorId: who.actorId, kind, label, ms, ok })).catch(() => {});
    } catch { /* журнал ніколи не заважає боту */ }
  }
};
