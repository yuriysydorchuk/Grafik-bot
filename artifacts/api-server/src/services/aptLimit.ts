// Ліміт агенційної праці 18 з 36 місяців по кожній парі людина × клієнт (#90, рішення власника 15.12.2026).
// Рахунок — lib/aptLimit.ts; тут — звідки беруться періоди:
//   • умови на фабрику, підписані хоча б працівником (worker_signed | signed, і заміщені до дня заміни), з їх
//     фактичним кінцем (звільнення чи виповідзення закривають умову датою). Подієві документи й сталі пакети — ні;
//   • «працює в цього клієнта з» (worker_client_since) — стаж до першої умови в системі, вписує офіс.
// Рахується лише агенційна праця: форма співпраці фабрики (factories.cooperation_form), а без неї — фірма умови
// (номер KRAZ). Клієнт = NIP клієнта: чотири фабрики InPost — один клієнт. «Biuro» — не клієнт.
// Умову ліміт не блокує (попередження), у графік людину з вичерпаним лімітом не ставимо (aptGuard).
import { db, contractsTable, factoriesTable, companiesTable, workersTable, workerFactoriesTable, workerClientSinceTable } from "@workspace/db";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { addDaysStr } from "../lib/dates";
import { APT_LIMIT_DAYS, APT_SOON_DAYS, firstBlockedDay, mergeRanges, overLimitOn, usedDays, type DayRange } from "../lib/aptLimit";
import { warsawToday, dateStr } from "./taskUtils";
// contracts / contractEndDocs — лише динамічно: генератор графіку тягне цей файл у drive → payrollSummaries → svodni,
// і статичний імпорт завів би бота в зарплатні модулі (і коло contracts → svodni → … → contracts)

export type AptLevel = "ok" | "soon" | "over";
export interface AptClient {
  key: string; clientName: string;
  factories: { id: number; name: string; since: string | null }[];
  usedDays: number; limitDays: number;
  /** перший день, коли працювати вже не можна, якщо працювати без перерв */
  blockedFrom: string | null;
  /** найпізніший кінець чинної умови (null — без кінця або чинної немає) */
  contractTo: string | null; hasContract: boolean;
  level: AptLevel;
  /** чинна умова закінчується пізніше, ніж дозволяє ліміт */
  contractExceeds: boolean;
}

type Fac = { id: number; name: string; legalName: string | null; companyId: number | null; multiFirm: boolean; isOffice: boolean; clientNip: string | null; form: string | null };
const clientKey = (f: Fac) => { const nip = (f.clientNip ?? "").replace(/\D/g, ""); return nip.length === 10 ? `nip:${nip}` : `factory:${f.id}`; };
const d10 = (v: unknown): string | null => dateStr(v as never);

async function loadRefs() {
  const { companyKindOf } = await import("./contracts");
  const [facs, cos] = await Promise.all([
    db.select({ id: factoriesTable.id, name: factoriesTable.name, legalName: factoriesTable.legalName, companyId: factoriesTable.companyId, multiFirm: factoriesTable.multiFirm,
      isOffice: factoriesTable.isOffice, clientNip: factoriesTable.clientNip, form: factoriesTable.cooperationForm }).from(factoriesTable),
    db.select({ id: companiesTable.id, kraz: companiesTable.kraz }).from(companiesTable),
  ]);
  const agency = new Set(cos.filter(c => companyKindOf(c) === "agency").map(c => c.id));
  const factory = new Map<number, Fac>(facs.map(f => [f.id, f]));
  /** чи рахується праця на цій фабриці від цієї нашої фірми в ліміт */
  const applies = (f: Fac, companyId: number | null) => !f.isOffice && (f.form ? f.form === "apt" : companyId != null && agency.has(companyId));
  return { factory, applies };
}
type Refs = Awaited<ReturnType<typeof loadRefs>>;

type Ledger = { ranges: DayRange[]; factoryIds: Set<number>; current: { from: string; to: string | null }[] };
type Contract = { workerId: number; factoryId: number; companyId: number | null; from: string; to: string | null };

/** Періоди праці по клієнтах: workerId → ключ клієнта → періоди. */
async function loadLedgers(workerIds: number[], refs: Refs, today: string, excludeContractId: number | null = null) {
  const ledgers = new Map<number, Map<string, Ledger>>();
  const latestCompany = new Map<string, number>(); // людина:фабрика → фірма останньої умови (для мультифірмових)
  const since = new Map<string, string>();
  if (!workerIds.length) return { ledgers, latestCompany, since };
  const [{ DATA_EXTENDS_CONTRACT, DATA_SOURCE_CONTRACT }, { eventContractIds }] = await Promise.all([import("./contracts"), import("./contractEndDocs")]);
  const [rows, sinceRows] = await Promise.all([
    db.select({ id: contractsTable.id, workerId: contractsTable.workerId, factoryId: contractsTable.factoryId, companyId: contractsTable.companyId, status: contractsTable.status,
      dateFrom: contractsTable.dateFrom, dateTo: contractsTable.dateTo, terminationDate: contractsTable.terminationDate, supersededAt: contractsTable.supersededAt, signedAt: contractsTable.signedAt })
      .from(contractsTable).where(and(inArray(contractsTable.workerId, workerIds), isNotNull(contractsTable.factoryId), inArray(contractsTable.status, ["worker_signed", "signed", "superseded"]),
        sql`not (${contractsTable.data} ? ${DATA_SOURCE_CONTRACT}) and not (${contractsTable.data} ? ${DATA_EXTENDS_CONTRACT})`)).orderBy(contractsTable.id),
    db.select().from(workerClientSinceTable).where(inArray(workerClientSinceTable.workerId, workerIds)),
  ]);
  const events = await eventContractIds(rows.map(r => r.id));
  const contracts: Contract[] = [];
  for (const r of rows) {
    if (events.has(r.id) || r.id === excludeContractId || r.factoryId == null || !r.signedAt) continue;
    const f = refs.factory.get(r.factoryId); if (!f) continue;
    const companyId = r.companyId ?? f.companyId;
    if (r.status !== "superseded" && companyId != null) latestCompany.set(`${r.workerId}:${f.id}`, companyId);
    const from = d10(r.dateFrom) ?? d10(r.signedAt)!; // умова без дати початку (старі пакети) — з дня підпису
    const ends = [d10(r.dateTo), d10(r.terminationDate), r.status === "superseded" ? d10(r.supersededAt) ?? from : null].filter((x): x is string => !!x).sort();
    contracts.push({ workerId: r.workerId, factoryId: f.id, companyId, from, to: ends[0] ?? null });
  }
  const ledgerOf = (workerId: number, key: string) => {
    const m = ledgers.get(workerId) ?? new Map<string, Ledger>(); ledgers.set(workerId, m);
    const l = m.get(key) ?? { ranges: [], factoryIds: new Set<number>(), current: [] }; m.set(key, l);
    return l;
  };
  for (const c of contracts) {
    const f = refs.factory.get(c.factoryId)!;
    if (!refs.applies(f, c.companyId) || (c.to != null && c.to < c.from)) continue;
    const l = ledgerOf(c.workerId, clientKey(f));
    l.ranges.push({ from: c.from, to: c.to }); l.factoryIds.add(f.id);
    if (c.to == null || c.to >= today) l.current.push({ from: c.from, to: c.to }); // і підписана наперед — теж не має виходити за ліміт
  }
  // стаж до системи: від вписаної дати до дня перед першою умовою цього клієнта (умов нема — по сьогодні)
  for (const s of sinceRows) {
    const f = refs.factory.get(s.factoryId), from = d10(s.since); if (!f || !from) continue;
    since.set(`${s.workerId}:${s.factoryId}`, from);
    const co = latestCompany.get(`${s.workerId}:${f.id}`) ?? f.companyId; // фірма невідома (мультифірмова) — вписаному віримо
    if (f.isOffice || f.form === "outsourcing" || (co != null && !refs.applies(f, co))) continue;
    const l = ledgerOf(s.workerId, clientKey(f)); l.factoryIds.add(f.id);
    const first = l.ranges.map(r => r.from).sort()[0] ?? null;
    const to = first && first <= today ? addDaysStr(first, -1) : today; // умова лише наперед — майбутню перерву не рахуємо
    if (from <= to) l.ranges.push({ from, to });
  }
  return { ledgers, latestCompany, since };
}

/** Стан ліміту по клієнтах для людей (порожньо — агенційної праці нема). */
export async function loadAptLimits(workerIds: number[], today = warsawToday()): Promise<Map<number, AptClient[]>> {
  const refs = await loadRefs();
  const { ledgers, since } = await loadLedgers(workerIds, refs, today);
  const out = new Map<number, AptClient[]>();
  for (const [workerId, m] of ledgers) {
    const list: AptClient[] = [];
    for (const [key, l] of m) {
      const facs = [...l.factoryIds].map(id => refs.factory.get(id)!);
      const past = mergeRanges(l.ranges).filter(r => r.from <= today).map(r => ({ from: r.from, to: r.to == null || r.to > today ? today : r.to }));
      const hasContract = l.current.length > 0;
      const contractTo = !hasContract || l.current.some(c => c.to == null) ? null : l.current.map(c => c.to!).sort().at(-1)!;
      // чинна лише умова наперед — перерва до її початку не рахується: далі працюють з того дня, а не від сьогодні
      const next = hasContract ? l.current.map(c => c.from).sort()[0]! : today;
      const blockedFrom = firstBlockedDay(past, next > today ? next : today);
      const level: AptLevel = blockedFrom && blockedFrom <= today ? "over" : blockedFrom && blockedFrom <= addDaysStr(today, APT_SOON_DAYS) ? "soon" : "ok";
      list.push({
        key, clientName: facs.map(f => f.legalName?.trim()).find(Boolean) || facs.map(f => f.name).join(", "),
        factories: facs.map(f => ({ id: f.id, name: f.name, since: since.get(`${workerId}:${f.id}`) ?? null })),
        usedDays: usedDays(past, today), limitDays: APT_LIMIT_DAYS, blockedFrom, contractTo, hasContract, level,
        contractExceeds: !!blockedFrom && hasContract && contractTo != null && contractTo >= blockedFrom,
      });
    }
    out.set(workerId, list.sort((a, b) => b.usedDays - a.usedDays));
  }
  return out;
}

/** Для нової умови чи аннексу: до якого дня можна працювати на цій фабриці від цієї фірми, якщо почати `from`.
 *  applies=false — праця не агенційна, ліміту нема. */
export async function aptForContract(workerId: number, factoryId: number, companyId: number | null, from: string | null, today = warsawToday(), excludeContractId: number | null = null): Promise<{ applies: boolean; usedDays: number; blockedFrom: string | null }> {
  const refs = await loadRefs();
  const f = refs.factory.get(factoryId);
  if (!f || !refs.applies(f, companyId ?? f.companyId)) return { applies: false, usedDays: 0, blockedFrom: null };
  const { ledgers } = await loadLedgers([workerId], refs, today, excludeContractId);
  const ranges = ledgers.get(workerId)?.get(clientKey(f))?.ranges ?? [];
  const start = from ?? today;
  // лише відпрацьоване до початку: далі праця й так рахується без перерв
  const before = mergeRanges(ranges).filter(r => r.from < start).map(r => ({ from: r.from, to: r.to == null || r.to >= start ? addDaysStr(start, -1) : r.to }));
  return { applies: true, usedDays: usedDays(before, addDaysStr(start, -1)), blockedFrom: firstBlockedDay(before, start) };
}

/** Фабрики людини (основна ∪ чинні додаткові), де ліміт діє, — щоб вписати стаж ще до першої умови в системі. */
export async function aptFactoriesOf(workerId: number, today = warsawToday()): Promise<{ id: number; name: string }[]> {
  const refs = await loadRefs();
  const [[w], wfs] = await Promise.all([
    db.select({ factoryId: workersTable.factoryId, companyId: workersTable.companyId }).from(workersTable).where(eq(workersTable.id, workerId)),
    db.select({ factoryId: workerFactoriesTable.factoryId, companyId: workerFactoriesTable.companyId, validTo: workerFactoriesTable.validTo }).from(workerFactoriesTable).where(eq(workerFactoriesTable.workerId, workerId)),
  ]);
  const out = new Map<number, string>();
  const add = (id: number | null, companyId: number | null) => {
    const f = id != null ? refs.factory.get(id) : undefined;
    if (f && refs.applies(f, companyId ?? f.companyId)) out.set(f.id, f.name);
  };
  if (w) { const f = w.factoryId != null ? refs.factory.get(w.factoryId) : undefined; add(w.factoryId, f?.multiFirm ? w.companyId : f?.companyId ?? w.companyId); }
  for (const r of wfs) if (!r.validTo || d10(r.validTo)! >= today) add(r.factoryId, r.companyId);
  return [...out].map(([id, name]) => ({ id, name }));
}

/** «Працює в цього клієнта з» — вписує офіс; null прибирає. */
export async function setClientSince(workerId: number, factoryId: number, since: string | null, adminId: number | null): Promise<void> {
  if (since == null) { await db.delete(workerClientSinceTable).where(and(eq(workerClientSinceTable.workerId, workerId), eq(workerClientSinceTable.factoryId, factoryId))); return; }
  await db.insert(workerClientSinceTable).values({ workerId, factoryId, since, updatedBy: adminId })
    .onConflictDoUpdate({ target: [workerClientSinceTable.workerId, workerClientSinceTable.factoryId], set: { since, updatedBy: adminId, updatedAt: new Date() } });
}

/** Предикат «не можна ставити в графік» для людей: (людина, фабрика, день). Рахує й сам день, навіть без умови. */
export async function aptGuard(workerIds: number[], today = warsawToday()): Promise<(workerId: number, factoryId: number, date: string) => boolean> {
  const ids = [...new Set(workerIds)];
  const refs = await loadRefs();
  const { ledgers, latestCompany } = await loadLedgers(ids, refs, today);
  // без записаних періодів ліміт вичерпати неможливо — решту даних тягнемо лише для тих, у кого вони є
  const withWork = [...ledgers.keys()];
  if (!withWork.length) return () => false;
  const [ws, wfs] = await Promise.all([
    db.select({ id: workersTable.id, companyId: workersTable.companyId }).from(workersTable).where(inArray(workersTable.id, withWork)),
    db.select({ workerId: workerFactoriesTable.workerId, factoryId: workerFactoriesTable.factoryId, companyId: workerFactoriesTable.companyId, validTo: workerFactoriesTable.validTo }).from(workerFactoriesTable)
      .where(and(inArray(workerFactoriesTable.workerId, withWork), isNotNull(workerFactoriesTable.companyId))),
  ]);
  const profileCo = new Map(ws.map(w => [w.id, w.companyId])), wfCo = new Map(wfs.map(w => [`${w.workerId}:${w.factoryId}`, { companyId: w.companyId!, to: d10(w.validTo) }]));
  return (workerId, factoryId, date) => {
    const f = refs.factory.get(factoryId), k = `${workerId}:${factoryId}`;
    const ranges = f ? ledgers.get(workerId)?.get(clientKey(f))?.ranges : undefined;
    if (!f || !ranges?.length) return false;
    const wf = wfCo.get(k); // фірма додаткової фабрики — лише поки привʼязка чинна на цей день
    const companyId = (wf && (!wf.to || wf.to >= date) ? wf.companyId : null) ?? latestCompany.get(k) ?? (f.multiFirm ? profileCo.get(workerId) ?? null : f.companyId);
    return refs.applies(f, companyId) && overLimitOn(ranges, date);
  };
}

export const APT_BLOCK_TEXT = "Вичерпано ліміт агенційної праці в цього клієнта (18 місяців з 36) — на цю дату ставити не можна";

/** Кандидати автозадачі: ліміт вичерпається за `lead` днів або вже вичерпаний, а умова ще чинна. */
export async function aptLimitCandidates(workerIds: number[], lead: number, today = warsawToday()): Promise<{ workerId: number; client: AptClient }[]> {
  const until = addDaysStr(today, lead);
  return [...await loadAptLimits(workerIds, today)].flatMap(([workerId, list]) =>
    list.filter(c => c.hasContract && c.blockedFrom && c.blockedFrom <= until).map(client => ({ workerId, client })));
}
