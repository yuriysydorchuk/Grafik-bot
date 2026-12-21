// «Закінчити роботу» (21.12.2026, скарга Антона: звільнити можна було з трьох місць профілю, і документи то
// були, то ні) — ЄДИНА дія завершення роботи в профілі. Модалка показує живі умови людини по фабриках; офіс
// вибирає, які закінчити (одну, кілька чи всі), дату й ініціатора. Рішення власника 21.12.2026:
//  - звільнення робиться біля умови, по кожній умові окремо;
//  - умова, підписана лише працівником, спершу отримує підпис фірми, далі — шлях «підписана обома»;
//  - той, хто звільняє, ще ДО дії бачить, які документи будуть і чому якихось не буде (превʼю нижче).
// Що робиться (executeEndWork):
//  - на кожну вибрану умову, яку закрито раніше її кінця, — виповідзення (markContractTermination: дата +
//    wypowiedzenie на підпис); умова, що й так закінчується в цей день, wypowiedzenia не отримує;
//  - закрито все → звільнення з усіх (setTerminationDate: сьогодні/минуле — одразу, майбутнє — крон 00:10);
//  - закрито всі умови фабрики → робота на фабриці закінчується (одразу або в дату — крон по умовах);
//  - закрито не всі умови фабрики → закривається лише умова (ZWUA/zaświadczenie по її фірмі — як раніше);
//  - фабрика без підписаної умови → закінчити можна, але документів звільнення не буде.
// Далі все йде звичними ланцюжками (fireWorker / endWorkerAtFactory → terminationFlow), тож ZWUA,
// zaświadczenie й анулювання дозволів ті самі, що й раніше.
import { db, contractsTable, factoriesTable, companiesTable, workersTable, workerChangesTable } from "@workspace/db";
import { and, eq, gte, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import { dateStr, warsawToday } from "./tasks";
import { eventContractIds, pickEventTemplate, ZASW_KIND, WYPOW_KIND, WYPOW_FIRMA_KIND } from "./contractEndDocs";
import { markContractTermination, closeContractByTermination, afterContractOnlyClose, type TerminationBy } from "./contractTermination";
import { liveFactoriesOf, setTerminationDate, endWorkerAtFactory, fireWorker } from "./workerFire";
import { logger } from "../lib/logger";

const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const DEAD = ["cancelled", "superseded", "declined", "expired"];
const SIGNED_LIKE = ["signed", "worker_signed"];

/** Чому по умові буде чи не буде документів — коди; текст і переклад — у вебі (EndWorkModal). */
export type EndWorkNote =
  | "needsCompanySign"   // підписав лише працівник — фірма підпише перед виповідзенням
  | "noSignPermission"   // …але в цієї ролі нема права підписувати від фірми
  | "alreadyTerminated"  // на умові вже є виповідзення
  | "notSignedByWorker"  // працівник не підписав — документів звільнення по ній не буде
  | "startsLater"        // умова починається пізніше за дату
  | "endsSameDay"        // умова й так закінчується в цей день — wypowiedzenie не потрібне
  | "noWypowTemplate"    // немає шаблону wypowiedzenia для фірми/фабрики
  | "noZaswTemplate";    // немає шаблону zaświadczenia для фірми/фабрики

export type EndWorkContract = {
  id: number; factoryId: number; companyId: number | null; companyName: string | null; status: string;
  dateFrom: string | null; dateTo: string | null; terminationDate: string | null;
  selectable: boolean; needsCompanySign: boolean;
  wypowiedzenie: boolean;  // буде wypowiedzenie (умову закрито раніше кінця й шаблон є)
  zaswiadczenie: boolean;  // буде zaświadczenie (шаблон є; ставить ланцюжок після закриття)
  notes: EndWorkNote[];
};
export type EndWorkFactory = {
  factoryId: number; factoryName: string; primary: boolean;
  live: boolean;           // людина працює на фабриці станом на дату (основна / чинна додаткова)
  noContract: boolean;     // немає умови, підписаної хоча б працівником, — документів не буде
  unsigned: number;        // умови, які працівник ще не підписав (лишаться як є)
  contracts: EndWorkContract[];
};
export type EndWorkPreview = {
  workerId: number; date: string; by: TerminationBy; isActive: boolean; canSign: boolean;
  planned: { date: string; factoryId: number | null } | null; // профільне виповідзення, якщо вже стоїть
  factories: EndWorkFactory[];
};

export async function previewEndWork(workerId: number, date: string, by: TerminationBy, canSign: boolean): Promise<EndWorkPreview | null> {
  const [w] = await db.select().from(workersTable).where(eq(workersTable.id, workerId));
  if (!w) return null;
  const live = w.isActive ? await liveFactoriesOf(w, date) : [];
  const rows = await db.select({ c: contractsTable, companyName: companiesTable.name }).from(contractsTable)
    .leftJoin(companiesTable, eq(contractsTable.companyId, companiesTable.id))
    .where(and(eq(contractsTable.workerId, workerId), isNotNull(contractsTable.factoryId), notInArray(contractsTable.status, DEAD),
      or(isNull(contractsTable.dateTo), gte(contractsTable.dateTo, date))));
  const events = await eventContractIds(rows.map(r => r.c.id));
  const contracts = rows.filter(r => !events.has(r.c.id));
  const factoryIds = [...new Set([...live.map(f => f.factoryId), ...contracts.map(r => r.c.factoryId!)])];
  const names = new Map((factoryIds.length ? await db.select({ id: factoriesTable.id, name: factoriesTable.name }).from(factoriesTable) : [])
    .filter(f => factoryIds.includes(f.id)).map(f => [f.id, f.name]));
  const tplCache = new Map<string, boolean>();
  const hasTpl = async (kind: string, factoryId: number, companyId: number | null) => {
    const k = `${kind}:${factoryId}:${companyId}`;
    if (!tplCache.has(k)) tplCache.set(k, !!(await pickEventTemplate(kind, factoryId, companyId)));
    return tplCache.get(k)!;
  };
  const wypowKind = by === "company" ? WYPOW_FIRMA_KIND : WYPOW_KIND;

  const byFactory = new Map<number, EndWorkFactory>();
  const group = (fid: number) => {
    let g = byFactory.get(fid);
    if (!g) {
      const lf = live.find(f => f.factoryId === fid);
      g = { factoryId: fid, factoryName: names.get(fid) ?? `#${fid}`, primary: !!lf?.primary, live: !!lf, noContract: true, unsigned: 0, contracts: [] };
      byFactory.set(fid, g);
    }
    return g;
  };
  for (const f of live) group(f.factoryId);
  for (const { c, companyName } of contracts.sort((a, b) => (dateStr(a.c.dateFrom) ?? "").localeCompare(dateStr(b.c.dateFrom) ?? "") || a.c.id - b.c.id)) {
    const g = group(c.factoryId!);
    const from = dateStr(c.dateFrom), to = dateStr(c.dateTo), term = dateStr(c.terminationDate);
    const signedLike = SIGNED_LIKE.includes(c.status);
    const notes: EndWorkNote[] = [];
    let selectable = w.isActive && signedLike;
    if (!signedLike) { notes.push("notSignedByWorker"); g.unsigned++; }
    else {
      g.noContract = false;
      if (term) { selectable = false; notes.push("alreadyTerminated"); }
      if (from && date < from) { selectable = false; notes.push("startsLater"); }
      if (c.status === "worker_signed") { notes.push("needsCompanySign"); if (!canSign) { selectable = false; notes.push("noSignPermission"); } }
    }
    const early = signedLike && (!to || to > date);
    if (signedLike && !early) notes.push("endsSameDay");
    const wypowiedzenie = early && await hasTpl(wypowKind, c.factoryId!, c.companyId ?? null);
    if (early && !wypowiedzenie) notes.push("noWypowTemplate");
    const zaswiadczenie = signedLike && await hasTpl(ZASW_KIND, c.factoryId!, c.companyId ?? null);
    if (signedLike && !zaswiadczenie) notes.push("noZaswTemplate");
    g.contracts.push({
      id: c.id, factoryId: c.factoryId!, companyId: c.companyId ?? null, companyName: companyName ?? null, status: c.status,
      dateFrom: from, dateTo: to, terminationDate: term, selectable, needsCompanySign: c.status === "worker_signed",
      wypowiedzenie, zaswiadczenie, notes,
    });
  }
  // живі фабрики першими (основна — на початку), далі умови на фабриках, де людина вже не працює
  const factories = [...byFactory.values()].sort((a, b) => Number(b.live) - Number(a.live) || Number(b.primary) - Number(a.primary) || a.factoryName.localeCompare(b.factoryName, "pl"));
  return {
    workerId, date, by, isActive: w.isActive, canSign,
    planned: w.terminationDate ? { date: dateStr(w.terminationDate)!, factoryId: w.terminationFactoryId ?? null } : null,
    factories,
  };
}

export type EndWorkInput = { date: string; by: TerminationBy; contractIds: number[]; factoryIds: number[]; note?: string | null; notStarted?: boolean };
export type EndWorkPlan = {
  preview: EndWorkPreview; input: EndWorkInput;
  whole: boolean;                 // закінчується все → звільнення
  endFactories: number[];         // фабрики, де закриваються всі умови (чи фабрика без умови) — робота там закінчується
  touchedFactories: number[];     // для скоупу: фабрики вибраних умов і фабрик
  slot: { date: string; factoryId: number | null } | null; // профільне виповідзення, яке треба поставити
  toSign: number[];               // умови, які спершу підписує фірма
};

/** Перевірка вибору ДО будь-яких змін: або план, або зрозуміла відмова. */
export async function planEndWork(workerId: number, raw: Partial<EndWorkInput>, canSign: boolean): Promise<{ ok: true; plan: EndWorkPlan } | { ok: false; status: number; error: string }> {
  const date = raw.date;
  if (!isDate(date)) return { ok: false, status: 400, error: "Вкажіть останній робочий день" };
  const by: TerminationBy = raw.by === "company" ? "company" : "worker";
  const contractIds = [...new Set((Array.isArray(raw.contractIds) ? raw.contractIds : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  const factoryIds = [...new Set((Array.isArray(raw.factoryIds) ? raw.factoryIds : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  const note = typeof raw.note === "string" ? raw.note.trim().slice(0, 500) : "";
  const input: EndWorkInput = { date, by, contractIds, factoryIds, note: note || null, notStarted: raw.notStarted === true };
  const preview = await previewEndWork(workerId, date, by, canSign);
  if (!preview) return { ok: false, status: 404, error: "Працівника не знайдено" };
  if (!preview.isActive) return { ok: false, status: 400, error: "Працівник уже звільнений" };

  const all = preview.factories.flatMap(f => f.contracts);
  for (const id of contractIds) {
    const c = all.find(x => x.id === id);
    if (!c) return { ok: false, status: 400, error: `Умова #${id} не діє на цю дату або не належить людині` };
    if (!c.selectable) return { ok: false, status: c.notes.includes("noSignPermission") ? 403 : 400, error: c.notes.includes("noSignPermission") ? "Умову підписав лише працівник — підписати від фірми може роль з правом на документи" : `Умову #${id} не можна закрити: ${c.notes.join(", ")}` };
  }
  for (const fid of factoryIds) {
    const g = preview.factories.find(f => f.factoryId === fid);
    if (!g?.live) return { ok: false, status: 400, error: "Людина не працює на цій фабриці" };
    if (!g.noContract) return { ok: false, status: 400, error: `На ${g.factoryName} є умова — закрийте саму умову` };
  }
  const liveGroups = preview.factories.filter(f => f.live);
  if (!input.notStarted && !contractIds.length && !factoryIds.length && (liveGroups.length || all.some(c => SIGNED_LIKE.includes(c.status)))) return { ok: false, status: 400, error: "Виберіть умову або фабрику" };

  const picked = new Set(contractIds);
  // «не приступив» анулює й умову, що ще не почалась (fireWorker notStarted) — вона не заважає «з усіх»
  const covers = (c: EndWorkContract) => picked.has(c.id) || (!!c.terminationDate && c.terminationDate <= date) || (!!input.notStarted && c.notes.includes("startsLater"));
  const signedOf = (g: EndWorkFactory) => g.contracts.filter(c => SIGNED_LIKE.includes(c.status));
  const covered = (g: EndWorkFactory) => g.noContract ? factoryIds.includes(g.factoryId) : signedOf(g).every(covers);
  const acted = (g: EndWorkFactory) => factoryIds.includes(g.factoryId) || g.contracts.some(c => picked.has(c.id));
  const whole = liveGroups.every(covered);
  if (whole) {
    // звільнення закриває ВСІ підписані умови, також на фабриках, де людина вже не працює, — хай їх буде видно у виборі
    const stray = preview.factories.filter(g => !g.live).flatMap(g => signedOf(g).filter(c => !covers(c)).map(c => ({ c, g })));
    if (stray.length) return { ok: false, status: 400, error: `Звільнення закриє й умову на ${stray[0]!.g.factoryName} (#${stray[0]!.c.id}) — позначте її теж` };
  }
  if (input.notStarted) {
    if (!whole) return { ok: false, status: 400, error: "«Не приступив» — лише коли закінчуються всі умови й фабрики людини" };
    if (!note) return { ok: false, status: 400, error: "Для «не приступив» потрібна нотатка — що сталося" };
  }
  const endFactories = whole ? liveGroups.map(g => g.factoryId) : liveGroups.filter(g => acted(g) && covered(g)).map(g => g.factoryId);

  // профільне виповідзення (один слот на людину): «з усіх» або фабрика без виповідзення на умові в майбутню дату
  let slot: EndWorkPlan["slot"] = null;
  const future = date > warsawToday();
  if (whole && !input.notStarted) slot = { date, factoryId: null };
  else if (!whole && future) {
    // фабрика, де жодна вибрана умова не отримує виповідзення (без умови або всі закінчуються в цей день), — у дату
    // її закінчить лише профільне виповідзення; решту закриє крон по умовах
    const needSlot = endFactories.filter(fid => !preview.factories.find(g => g.factoryId === fid)!.contracts.some(c => picked.has(c.id) && (!c.dateTo || c.dateTo > date)));
    if (needSlot.length > 1) return { ok: false, status: 400, error: "У майбутню дату без виповідзення на умові можна закінчити лише одну фабрику за раз — решту зробіть окремо" };
    if (needSlot.length) slot = { date, factoryId: needSlot[0]! };
  }
  const p = preview.planned;
  if (slot && p && !(p.date === slot.date && p.factoryId === slot.factoryId)) {
    return { ok: false, status: 409, error: `У профілі вже заплановано закінчення роботи ${p.date} — спершу скасуйте його` };
  }

  const touched = new Set<number>(factoryIds);
  for (const c of all) if (picked.has(c.id)) touched.add(c.factoryId);
  if (whole) for (const g of liveGroups) touched.add(g.factoryId);
  const toSign = all.filter(c => picked.has(c.id) && c.needsCompanySign).map(c => c.id);
  return { ok: true, plan: { preview, input, whole, endFactories, touchedFactories: [...touched], slot, toSign } };
}

export type EndWorkResult = {
  whole: boolean; firedNow: boolean; planned: boolean; notStarted: boolean;
  contracts: { id: number; signedNow: boolean; wypowiedzenieDocId: number | null; error?: string }[];
  factories: { factoryId: number; endedNow: boolean; error?: string }[];
  errors: string[];
};

export async function executeEndWork(workerId: number, plan: EndWorkPlan, adminId: number | null): Promise<EndWorkResult> {
  const { input, preview } = plan;
  const date = input.date;
  const today = warsawToday();
  const res: EndWorkResult = { whole: plan.whole, firedNow: false, planned: date > today, notStarted: !!input.notStarted, contracts: [], factories: [], errors: [] };
  const all = preview.factories.flatMap(f => f.contracts);
  const picked = all.filter(c => input.contractIds.includes(c.id));

  if (input.notStarted) {
    const r = await fireWorker({ workerId, date, adminId, source: "web", note: input.note, notStarted: true });
    if (!r.ok) res.errors.push(r.error); else { res.firedNow = true; res.planned = false; }
    return res;
  }

  // 1) підпис фірми на умовах, які підписав лише працівник (рішення власника: «дописати підпис і видати»)
  const { finalizeContractSignature } = await import("./contracts");
  const signed = new Set<number>();
  for (const id of plan.toSign) {
    try { await finalizeContractSignature(id, adminId); signed.add(id); }
    catch (e: any) {
      res.errors.push(`#${id}: ${e?.message ?? "не вдалося підписати від фірми"}`);
      res.contracts.push({ id, signedNow: false, wypowiedzenieDocId: null, error: e?.message ?? "sign failed" });
    }
  }
  if (res.errors.length) return res; // без підпису фірми закривати не можна — нічого далі не міняємо

  // 2) виповідзення на кожній вибраній умові, яку закрито раніше її кінця
  const marked = new Set<number>();
  for (const c of picked) {
    const early = !c.dateTo || c.dateTo > date;
    if (!early) { res.contracts.push({ id: c.id, signedNow: signed.has(c.id), wypowiedzenieDocId: null }); continue; }
    try {
      const { docId } = await markContractTermination(c.id, { date, by: input.by }, adminId);
      marked.add(c.id);
      res.contracts.push({ id: c.id, signedNow: signed.has(c.id), wypowiedzenieDocId: docId });
    } catch (e: any) {
      res.errors.push(`#${c.id}: ${e?.message ?? "виповідзення не поставлено"}`);
      res.contracts.push({ id: c.id, signedNow: signed.has(c.id), wypowiedzenieDocId: null, error: e?.message ?? "termination failed" });
    }
  }

  // виповідзення хоч на одній умові не поставилось — далі не йдемо (ревʼю agy 21.12.2026): інакше людину звільнили б
  // без зафіксованого кінця цієї умови; уже поставлені виповідзення видно в рядках умов і їх можна скасувати
  if (res.errors.length) return res;

  // 3) робота: усе → звільнення; фабрика → закінчення на фабриці; решта умов — лише умова
  if (plan.whole) {
    const r = await setTerminationDate(workerId, date, adminId, null);
    if (!r.ok) res.errors.push(r.error); else res.firedNow = r.firedNow;
  } else {
    if (date <= today) {
      for (const fid of plan.endFactories) {
        const r = await endWorkerAtFactory({ workerId, factoryId: fid, date, adminId, source: "web" });
        if (!r.ok) { res.errors.push(r.error); res.factories.push({ factoryId: fid, endedNow: false, error: r.error }); }
        else { res.factories.push({ factoryId: fid, endedNow: true }); if (r.firedWhole) res.firedNow = true; }
      }
      for (const c of picked) {
        if (plan.endFactories.includes(c.factoryId)) continue;
        if (marked.has(c.id)) {
          await closeContractByTermination(c.id, date);
          await afterContractOnlyClose(workerId, c.factoryId, date, adminId, c.id);
        } else if (c.dateTo && c.dateTo <= date) {
          // умова й так закінчується в цей день (ревʼю codex 21.12.2026): без виповідзення, але документи
          // звільнення (zaświadczenie) — інакше вибір «закінчити» не давав нічого, а нічна задача «кінець умови»
          // не ставиться, бо на фабриці лишається інша умова
          // маркер «робота за умовою закінчилась» (як ставить closeContractByTermination): за ним ланцюжок бере
          // фірму умови для ZWUA / анулювання дозволу, а нічне «кінець умови» не питає вдруге (ревʼю agy)
          await db.update(contractsTable).set({ data: sql`coalesce(${contractsTable.data}, '{}'::jsonb) || ${JSON.stringify({ _endedAtFactory: date })}::jsonb`, updatedAt: new Date() })
            .where(eq(contractsTable.id, c.id));
          await afterContractOnlyClose(workerId, c.factoryId, date, adminId, c.id, false);
        }
      }
    } else {
      // майбутня дата: умови з виповідзенням закриє крон (applyDueContractTerminations), фабрику без нього — профільне
      for (const fid of plan.endFactories) res.factories.push({ factoryId: fid, endedNow: false });
      if (plan.slot) {
        const r = await setTerminationDate(workerId, plan.slot.date, adminId, plan.slot.factoryId);
        if (!r.ok) res.errors.push(r.error);
      }
    }
  }

  if (input.note) await db.insert(workerChangesTable).values({ workerId, field: "fireNote", oldValue: null, newValue: input.note, effectiveDate: date, adminId })
    .catch(err => logger.error({ err }, "worker change journal failed"));
  logger.info({ workerId, date, whole: plan.whole, contracts: input.contractIds, factories: input.factoryIds, signed: [...signed], errors: res.errors.length, adminId }, "end work");
  return res;
}
