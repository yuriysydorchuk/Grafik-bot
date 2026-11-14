// Доступність працівника в боті (inline-клавіатура по днях × змінах), винесено з bot/index.ts 14.11.2026.
//  • «📋 Заповнити доступність»: наступний тиждень; новий працівник без доступності/графіку — цей тиждень від завтра;
//  • зміни, подані раніше, залочені (можна лише додати); «Вихідний» — явно порожній день;
//  • правило фабрики «мінімум N днів»; після збереження — пінг графіковій про доповнення/пізню подачу;
//  • КВОТИ ДОСТУПНОСТІ (#39, factories.availability_mode): hint — підписи «вільно/усього» для статі працівника;
//    quota — дні/зміни без замовлення сховані, повна зміна — лише «у запас» (⏳, availability.waitlist),
//    при збереженні повторна перевірка (гонка двох людей → другому «записано в запас»), мінімум днів — не більше
//    за кількість відкритих днів. Арифметика — services/availabilityQuotas.ts.
import type { Telegraf, Context } from "telegraf";
import { db, factoriesTable, availabilityTable, scheduleWeeksTable, scheduleEntriesTable, workersTable, type DayOfWeek, type Shift } from "@workspace/db";
import { eq, and, inArray, sql } from "drizzle-orm";
import { logger } from "../../lib/logger";
import { DAYS } from "../../lib/dates";
import { setState, getState, clearState } from "../state";
import { getWorker } from "../roles";
import { t, trAll, asLang, dayShort, type Lang } from "../i18n";
import { DAY_UK, SHIFT_SHORT, mdSafe } from "../display";
import { sendAvailabilityKeyboard, availRangeLabel, type KbQuota } from "../views";
import { notifyRoles } from "../notify";
import { warsawDayName } from "../time";
import { formatWeekStart, getNextMonday, getCurrentMonday } from "../../services/scheduleGenerator";
import { factoryWeekReleaseAt } from "../../services/weeks";
import { quotaMap, type AvailabilityMode } from "../../services/availabilityQuotas";
import { freeFor, type QuotaGender } from "../../lib/availabilityQuota";

type AvailOpts = { shiftCount: number; minDays: number | null; factoryName: string; lang: Lang; mode: AvailabilityMode; factoryId: number | null; gender: QuotaGender };
type Deps = { replyNotRegistered: (ctx: Context, lang: Lang) => Promise<unknown> };

const SHIFTS: Shift[] = ["1", "2", "3", "4", "5", "6"];
const genderOf = (g: string | null | undefined): QuotaGender => (g === "male" || g === "female" ? g : null);

export function registerAvailability(bot: Telegraf, deps: Deps) {
  const wlang = (w?: { language?: string | null } | null): Lang => asLang(w?.language);

  bot.hears(trAll("menu.availability"), async (ctx) => {
    const worker = await getWorker(String(ctx.from.id));
    const lang = wlang(worker);
    if (!worker) return deps.replyNotRegistered(ctx, lang);
    // Manual factories: workers don't fill availability — admins set the schedule
    let shiftCount = 3;
    let minDays: number | null = null; // правило фабрики: мінімум днів доступності на тиждень
    let factoryName = "";
    let mode: AvailabilityMode = "off";
    if (worker.factoryId) {
      const [f] = await db.select({ name: factoriesTable.name, shiftCount: factoriesTable.shiftCount, usesAvailability: factoriesTable.usesAvailability, minDaysPerWeek: factoriesTable.minDaysPerWeek, availabilityMode: factoriesTable.availabilityMode })
        .from(factoriesTable).where(eq(factoriesTable.id, worker.factoryId));
      if (f && f.usesAvailability === false) return ctx.reply(t(lang, "av.manual"));
      if (f) { shiftCount = f.shiftCount; minDays = f.minDaysPerWeek; factoryName = f.name; mode = f.availabilityMode === "hint" || f.availabilityMode === "quota" ? f.availabilityMode : "off"; }
    }
    const nextMon = getNextMonday();
    const opts: AvailOpts = { shiftCount, minDays, factoryName, lang, mode, factoryId: worker.factoryId ?? null, gender: genderOf((worker as { gender?: string | null }).gender) };
    // Новий працівник (прохання графікового 27.10.2026): якщо на ПОТОЧНОМУ тижні людина ще не має
    // ні доступності, ні записів графіку, а до неділі лишаються дні — пропонуємо заповнити цей
    // тиждень від завтра, не чекаючи наступного понеділка. Решті — як раніше, наступний тиждень.
    const curMon = getCurrentMonday();
    const fromIdx = DAYS.indexOf(warsawDayName()) + 1;
    if (fromIdx < DAYS.length) {
      const [hasAv] = await db.select({ id: availabilityTable.id }).from(availabilityTable)
        .where(and(eq(availabilityTable.weekStart, curMon), eq(availabilityTable.workerId, worker.id))).limit(1);
      if (!hasAv) {
        const weeks = await db.select({ id: scheduleWeeksTable.id }).from(scheduleWeeksTable).where(eq(scheduleWeeksTable.weekStart, curMon));
        const [hasEntry] = weeks.length === 0 ? [] : await db.select({ id: scheduleEntriesTable.id }).from(scheduleEntriesTable)
          .where(and(eq(scheduleEntriesTable.workerId, worker.id), inArray(scheduleEntriesTable.weekId, weeks.map(w => w.id)))).limit(1);
        if (!hasEntry) {
          setState(String(ctx.from.id), "avail:period", { ...opts, curMon, nextMon, fromIdx });
          return ctx.reply(t(lang, "av.periodQ"), {
            parse_mode: "Markdown",
            reply_markup: { inline_keyboard: [
              [{ text: t(lang, "av.periodCur", { range: availRangeLabel(curMon, DAYS.slice(fromIdx)) }), callback_data: "avail_period_cur" }],
              [{ text: t(lang, "av.periodNext", { week: formatWeekStart(nextMon) }), callback_data: "avail_period_next" }],
              [{ text: t(lang, "menu.back"), callback_data: "avail_cancel" }],
            ] },
          });
        }
      }
    }
    return beginAvailability(ctx, worker.id, nextMon, opts);
  });

  // Квоти для клавіатури: клітинки з лічильниками для статі працівника (hint/quota), інакше undefined.
  async function kbQuotaFor(opts: AvailOpts, weekStart: string): Promise<KbQuota | undefined> {
    if (opts.mode === "off" || opts.factoryId == null) return undefined;
    const qm = await quotaMap(opts.factoryId, weekStart);
    if (qm.mode === "off") return undefined;
    const cells: KbQuota["cells"] = {};
    for (const [k, c] of Object.entries(qm.cells)) cells[k] = { total: c.total, taken: c.takenTotal, free: freeFor(c, opts.gender) };
    return { mode: qm.mode, cells };
  }

  // Старт заповнення: клавіатура на `days` (повний тиждень або поточний від завтра).
  // Уже подані зміни тижня — залочені (можна лише додати). `editMessageId` — коли стартуємо
  // з інлайн-вибору періоду: питання перетворюється на вступ, клавіатура йде новим повідомленням.
  async function beginAvailability(ctx: Context, workerId: number, weekStart: string, opts: AvailOpts, days: DayOfWeek[] = DAYS, editMessageId?: number) {
    const { shiftCount, minDays, factoryName, lang } = opts;
    const quota = await kbQuotaFor(opts, weekStart);
    if (quota?.mode === "quota") {
      // лише дні, де є хоч одна відкрита клітинка; без замовлення взагалі — заповнювати нічого
      const shifts = SHIFTS.slice(0, Math.min(6, Math.max(1, shiftCount)));
      days = days.filter(d => shifts.some(s => (quota.cells[`${d}-${s}`]?.total ?? 0) > 0));
      if (!days.length) {
        const txt = t(lang, "av.noOrders", { week: formatWeekStart(weekStart) });
        if (editMessageId) { try { await ctx.telegram.editMessageText(ctx.chat!.id, editMessageId, undefined, txt, { parse_mode: "Markdown" }); return; } catch { /* fallthrough */ } }
        return ctx.reply(txt, { parse_mode: "Markdown" });
      }
    }
    const partial = days.length < DAYS.length;
    const responses: Record<string, Shift[] | null> = {};
    const wait: Record<string, Shift[]> = {};
    days.forEach(d => { responses[d] = null; });
    const existing = await db.select({ day: availabilityTable.dayOfWeek, shift: availabilityTable.shift, waitlist: availabilityTable.waitlist })
      .from(availabilityTable)
      .where(and(eq(availabilityTable.weekStart, weekStart), eq(availabilityTable.workerId, workerId)));
    for (const a of existing) {
      if (!days.includes(a.day as DayOfWeek)) continue;
      if (a.waitlist) { const w = (wait[a.day] ??= []); if (!w.includes(a.shift as Shift)) w.push(a.shift as Shift); continue; }
      const arr = (responses[a.day] ??= []) as Shift[];
      if (!arr.includes(a.shift as Shift)) arr.push(a.shift as Shift);
    }
    const alreadyFilled = existing.length > 0;
    // Already-submitted shifts are locked: the worker may ADD more, but can't remove/change these.
    const locked = existing.map(a => `${a.day}-${a.shift}`);
    setState(String(ctx.from!.id), "avail:filling", { weekStart, responses, wait, shiftCount, lang, locked, minDays, factoryName, days, quota, mode: opts.mode, factoryId: opts.factoryId, gender: opts.gender });
    const intro = alreadyFilled ? t(lang, "av.already", { week: formatWeekStart(weekStart) })
      : partial && !quota ? t(lang, "av.introPartial", { range: availRangeLabel(weekStart, days), week: formatWeekStart(weekStart) })
      : t(lang, "av.intro", { week: formatWeekStart(weekStart) });
    if (editMessageId) {
      try { await ctx.telegram.editMessageText(ctx.chat!.id, editMessageId, undefined, intro, { parse_mode: "Markdown" }); }
      catch { await ctx.reply(intro, { parse_mode: "Markdown" }); }
    } else {
      await ctx.reply(intro, { parse_mode: "Markdown" });
    }
    return sendAvailabilityKeyboard(ctx, weekStart, responses, undefined, shiftCount, lang, days, quota, wait);
  }

  // Вибір періоду для нового працівника: цей тиждень від завтра або наступний повністю
  bot.action(/^avail_period_(cur|next)$/, async (ctx) => {
    const tid = String(ctx.from.id);
    const state = getState(tid);
    if (state?.action !== "avail:period") { await ctx.answerCbQuery(); return; }
    await ctx.answerCbQuery();
    const { shiftCount, minDays, factoryName, mode, factoryId, gender } = state.data;
    const opts: AvailOpts = { shiftCount, minDays, factoryName, lang: asLang(state.data.lang), mode: mode ?? "off", factoryId: factoryId ?? null, gender: genderOf(gender) };
    const worker = await getWorker(tid);
    if (!worker) { clearState(tid); return; }
    // Період рахуємо на момент кліку, не зі стану: питання могло провисіти кілька днів —
    // «цей тиждень» тоді починається з сьогоднішнього завтра, а якщо тиждень уже минув
    // (або це неділя) — тихо переходимо на наступний.
    const curMon = getCurrentMonday(), nextMon = getNextMonday();
    const fromIdx = DAYS.indexOf(warsawDayName()) + 1;
    const cur = ctx.match[1] === "cur" && state.data.curMon === curMon && fromIdx < DAYS.length;
    return beginAvailability(ctx, worker.id, cur ? curMon : nextMon, opts, cur ? DAYS.slice(fromIdx) : DAYS, ctx.callbackQuery.message?.message_id);
  });

  const kb = (ctx: Context, state: NonNullable<ReturnType<typeof getState>>, messageId?: number) =>
    sendAvailabilityKeyboard(ctx, state.data.weekStart, state.data.responses, messageId, state.data.shiftCount ?? 3, asLang(state.data.lang), state.data.days ?? DAYS, state.data.quota, state.data.wait ?? {});

  // Availability day selection callback: avail_MON_1 toggles a shift; avail_MON_off = day off
  // (зміни 1–6 — клавіатура малює до shiftCount фабрики, див. views.ts). Повна зміна в режимі quota → «у запас».
  bot.action(/^avail_([a-z]+)_(1|2|3|4|5|6|off)$/, async (ctx) => {
    const tid = String(ctx.from.id);
    const state = getState(tid);
    if (state?.action !== "avail:filling") { await ctx.answerCbQuery(); return; }
    const [, day, shiftRaw] = ctx.match as RegExpMatchArray;
    const { responses } = state.data;
    const wait: Record<string, Shift[]> = state.data.wait ?? {};
    const quota: KbQuota | undefined = state.data.quota;
    const locked: string[] = state.data.locked ?? [];
    const lang = asLang(state.data.lang);
    const days: DayOfWeek[] = state.data.days ?? DAYS;
    if (!days.includes(day as DayOfWeek)) { await ctx.answerCbQuery(); return; } // стара клавіатура з днем поза дозволеними
    if (shiftRaw === "off") {
      // Can't take a whole day off if any shift that day was already confirmed.
      if (locked.some(k => k.startsWith(`${day}-`))) { await ctx.answerCbQuery(t(lang, "av.locked")); return; }
      responses[day!] = []; // explicit day off
      delete wait[day!];
    } else {
      const cur: Shift[] = Array.isArray(responses[day!]) ? responses[day!] : [];
      const curW: Shift[] = wait[day!] ?? [];
      const s = shiftRaw as Shift;
      const isLocked = locked.includes(`${day}-${s}`);
      if ((cur.includes(s) || curW.includes(s)) && isLocked) { await ctx.answerCbQuery(t(lang, "av.locked")); return; } // can't unselect a confirmed shift
      if (curW.includes(s)) wait[day!] = curW.filter(x => x !== s);
      else if (cur.includes(s)) responses[day!] = cur.filter((x: Shift) => x !== s);
      else {
        const cell = quota?.cells[`${day}-${s}`];
        const full = quota?.mode === "quota" && !!cell && cell.free <= 0;
        if (full) wait[day!] = [...curW, s].sort(); // місць нема → у запас
        else responses[day!] = [...cur, s].sort();
      }
      if (wait[day!] && !wait[day!]!.length) delete wait[day!];
    }
    await ctx.answerCbQuery();
    setState(tid, "avail:filling", { ...state.data, responses, wait });
    await kb(ctx, { ...state, data: { ...state.data, responses, wait } }, ctx.callbackQuery.message?.message_id);
  });

  // Availability confirm callback. Days without a single picked shift are saved as
  // days off — before committing, the worker gets an explicit "are you sure about
  // day-off on Mon, Wed…" step with a chance to go back and fix the selection.
  bot.action(/^avail_confirm_(\d{4}-\d{2}-\d{2})$/, async (ctx) => {
    const tid = String(ctx.from.id);
    const state = getState(tid);
    if (state?.action !== "avail:filling") { await ctx.answerCbQuery(); return; }
    const lang = asLang(state.data.lang);
    const responses = state.data.responses as Record<string, Shift[] | null>;
    const wait: Record<string, Shift[]> = state.data.wait ?? {};
    const days: DayOfWeek[] = state.data.days ?? DAYS;
    const offDays = days.filter(d => { const s = responses[d]; return (!Array.isArray(s) || s.length === 0) && !(wait[d] ?? []).length; });
    // Правило фабрики «мінімум N днів на тиждень»: рахуємо дні з хоча б однією зміною
    // (погоджений вихідний не зараховується). Менше — не приймаємо, повертаємо до вибору.
    // Частковий тиждень (новий працівник від завтра) правилом не обмежуємо — днів може бракувати фізично.
    // Квоти (#39): відкритих днів може бути менше за мінімум — тоді мінімум = кількість відкритих.
    const quota: KbQuota | undefined = state.data.quota;
    const minDaysRaw: number | null = quota?.mode === "quota" ? (state.data.minDays == null ? null : Math.min(state.data.minDays, days.length)) : days.length === DAYS.length ? state.data.minDays ?? null : null;
    const minDays = minDaysRaw && minDaysRaw > 0 ? minDaysRaw : null;
    const picked = days.length - offDays.length;
    if (minDays && picked < minDays) {
      await ctx.answerCbQuery();
      const word = (n: number) => t(lang, n === 1 ? "av.days1" : n >= 2 && n <= 4 ? "av.days2" : "av.days5");
      try {
        await ctx.editMessageText(t(lang, "av.minDays", { factory: mdSafe(state.data.factoryName || "—"), min: minDays, minWord: word(minDays), picked }), {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[{ text: t(lang, "av.confirmEdit"), callback_data: "avail_edit" }]] },
        });
      } catch { /* ignore */ }
      return;
    }
    if (offDays.length > 0) {
      await ctx.answerCbQuery();
      const daysTxt = offDays.map(d => dayShort(lang, d)).join(", ");
      try {
        await ctx.editMessageText(t(lang, "av.confirmOff", { days: daysTxt }), {
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [[
            { text: t(lang, "av.confirmYes"), callback_data: `avail_save_${state.data.weekStart}` },
            { text: t(lang, "av.confirmEdit"), callback_data: "avail_edit" },
          ]] },
        });
      } catch { /* ignore */ }
      return;
    }
    await ctx.answerCbQuery("Зберігаю...");
    return saveAvailability(ctx, tid);
  });

  // «Так, зберегти» на екрані підтвердження вихідних
  bot.action(/^avail_save_(\d{4}-\d{2}-\d{2})$/, async (ctx) => {
    await ctx.answerCbQuery("Зберігаю...");
    return saveAvailability(ctx, String(ctx.from.id));
  });

  // «Виправити» — повертає клавіатуру вибору в тому ж повідомленні
  bot.action("avail_edit", async (ctx) => {
    await ctx.answerCbQuery();
    const tid = String(ctx.from.id);
    const state = getState(tid);
    if (state?.action !== "avail:filling") return;
    return kb(ctx, state, ctx.callbackQuery?.message?.message_id);
  });

  async function saveAvailability(ctx: Context, tid: string) {
    const state = getState(tid);
    if (state?.action !== "avail:filling") return;
    const worker = await getWorker(tid);
    if (!worker) return;
    const { weekStart, responses } = state.data;
    const wait: Record<string, Shift[]> = state.data.wait ?? {};
    const locked: string[] = state.data.locked ?? [];
    const days: DayOfWeek[] = state.data.days ?? DAYS;
    const lang = asLang(state.data.lang);
    const quotaMode: AvailabilityMode = state.data.quota?.mode ?? "off";
    clearState(tid);

    // Квоти (#39): «хто перший» — у момент збереження. Перевіряємо місця ще раз: якщо клітинку щойно
    // зайняли (гонка двох людей), пара лягає «у запас», а не поверх квоти. Збереження пари фабрика×тиждень
    // серіалізується advisory-локом (ревʼю codex): два одночасні підтвердження не прочитають одне й те саме
    // вільне місце. Клітинка без замовлення в режимі quota (замовлення прибрали, поки людина думала) — теж у запас.
    const gender = genderOf(state.data.gender ?? (await db.select({ gender: workersTable.gender }).from(workersTable).where(eq(workersTable.id, worker.id)))[0]?.gender);
    const usedHere: Record<string, number> = {};
    const moved: { day: DayOfWeek; shift: Shift }[] = [];

    // Additive only: previously-confirmed shifts stay (locked). We insert just the NEW
    // (day, shift) pairs — never delete — so a worker can top up but not cancel what they
    // already committed to. (Cancelling a confirmed shift goes through "Взяти вихідний".)
    const now = new Date();
    let count = 0;
    const added: { day: DayOfWeek; shift: Shift; waitlist: boolean }[] = [];
    await db.transaction(async tx => {
      let fresh: Awaited<ReturnType<typeof quotaMap>> | null = null;
      if (quotaMode === "quota" && worker.factoryId) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`avail:${worker.factoryId}:${weekStart}`}))`);
        fresh = await quotaMap(worker.factoryId, weekStart); // після лока — бачимо все, що інші вже закомітили
      }
      const insert = async (day: DayOfWeek, shift: Shift, waitlist: boolean) => {
        await tx.insert(availabilityTable).values({ fullNameRaw: worker.fullName, workerId: worker.id, source: "telegram", weekStart, dayOfWeek: day, shift, submittedAt: now, waitlist });
        count++; added.push({ day, shift, waitlist });
      };
      for (const [day, shifts] of Object.entries(responses) as [DayOfWeek, Shift[] | null][]) {
        if (!Array.isArray(shifts)) continue;
        for (const shift of shifts) {
          if (!SHIFTS.includes(shift)) continue;
          if (locked.includes(`${day}-${shift}`)) continue; // already saved earlier
          const key = `${day}-${shift}`;
          const cell = fresh?.cells[key];
          const noPlace = fresh && (!cell || cell.total <= 0 || freeFor(cell, gender) - (usedHere[key] ?? 0) <= 0);
          if (noPlace) { await insert(day, shift, true); moved.push({ day, shift }); continue; }
          usedHere[key] = (usedHere[key] ?? 0) + 1;
          await insert(day, shift, false);
        }
      }
      for (const [day, shifts] of Object.entries(wait) as [DayOfWeek, Shift[]][]) {
        for (const shift of shifts) {
          if (!SHIFTS.includes(shift) || locked.includes(`${day}-${shift}`)) continue;
          await insert(day, shift, true);
        }
      }
    });

    // The scheduler must hear about every change AFTER the first submission — and
    // about any submission once the factory's schedule is already approved/sent
    // (the generator won't pick these up by itself). First-time fills before the
    // schedule is in work stay silent: that's the normal flow.
    if (count > 0) {
      try {
        const releaseAt = await factoryWeekReleaseAt(weekStart, worker.factoryId ?? null);
        if (locked.length > 0 || releaseAt) {
          const pairsTxt = DAYS
            .flatMap(d => added.filter(a => a.day === d).map(a => `${DAY_UK[d]} ${SHIFT_SHORT[a.shift]}${a.waitlist ? " (запас)" : ""}`))
            .join(", ");
          await notifyRoles("scheduler", {
            type: "availability_change",
            title: `📝 Диспозиційність: ${worker.fullName}`,
            body: `${locked.length > 0 ? "Додано зміни" : "Заповнено вперше"} на тиждень ${formatWeekStart(weekStart)}${days.length < DAYS.length && quotaMode !== "quota" ? ` (новий, від ${availRangeLabel(weekStart, days).split(" – ")[0]})` : ""}: ${pairsTxt}`
              + (releaseAt ? "\n⚠️ Графік уже затверджений/розісланий — перевірте призначення." : ""),
          });
        }
      } catch (e) { logger.error({ err: e }, "availability change notify failed"); }
    }

    const movedKeys = new Set(moved.map(m => `${m.day}-${m.shift}`));
    const summary = days.map(d => {
      const s = responses[d] as Shift[] | null;
      const reg = Array.isArray(s) ? s.map(x => (movedKeys.has(`${d}-${x}`) ? `⏳${SHIFT_SHORT[x]}` : SHIFT_SHORT[x])) : [];
      const w = (wait[d] ?? []).map(x => `⏳${SHIFT_SHORT[x]}`);
      const parts = [...reg, ...w];
      const txt = parts.length ? parts.join(", ") : t(lang, "sched.dayOff");
      return `${dayShort(lang, d)}: ${txt}`;
    }).join("\n");
    const movedTxt = moved.length ? t(lang, "av.movedToWaitlist", { pairs: moved.map(m => `${dayShort(lang, m.day)} ${SHIFT_SHORT[m.shift]}`).join(", ") }) : "";
    try {
      await ctx.editMessageText(
        t(lang, "av.saved", { week: availRangeLabel(weekStart, days), summary }) + movedTxt,
        { parse_mode: "Markdown" },
      );
    } catch { /* ignore */ }
  }

  bot.action("avail_cancel", async (ctx) => {
    await ctx.answerCbQuery();
    clearState(String(ctx.from.id));
    try { await ctx.deleteMessage(); } catch { /* ignore */ }
  });
}
