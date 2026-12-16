// «Дані для умов» (Налаштування, 15.12.2026): офіційна частина фабрики й посади, яка йде в умову,
// powiadomienie й документи звільнення, — окремо від внутрішніх назв і ставок сводної.
// Вузький API з білими списками полів: людина з правом `contractData` (без `editData`) веде лише ці
// поля; скоуп-адмін — лише фабрики свого доступу (SCOPE_RULES + фільтр списку тут). Ставка «в умові» —
// фінансове поле: лише viewFinance | factoryRates. Реквізити наших фірм лишаються за `PATCH /companies/:id`.
import { Router, type IRouter } from "express";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, companiesTable, factoriesTable, factoryPositionsTable, positionsTable, documentTemplatesTable } from "@workspace/db";
import { requireAnyCap, type AuthedRequest } from "../lib/auth";
import { hasCap } from "../lib/roles";
import { factoryInScope } from "../lib/scope";
import { parseKzis } from "../lib/kzis";
import { cleanDutiesI18n, companyKindOf, extractPlaceholderKeys, CONTRACT_GAP_PLACEHOLDERS, DUTY_LANGS, type ContractGap, type DutiesI18n } from "../services/contracts";
import { translateConfigured, translateText } from "../services/docTranslate";
import { cleanNip, lookupCompanyByNip, RegistryUnavailable } from "../services/companyRegistry";
import { logger } from "../lib/logger";

const router: IRouter = Router();
router.use("/contract-data", requireAnyCap("editData", "contractData"));

const fail = (res: any, code: number, error: string, extra: Record<string, unknown> = {}) => res.status(code).json({ error, ...extra });
const txt = (v: unknown, max = 4000) => String(v ?? "").trim().slice(0, max) || null;
const idOf = (v: string | string[]): number | null => { const n = Number(Array.isArray(v) ? v[0] : v); return Number.isInteger(n) && n > 0 ? n : null; };
const canRates = (req: AuthedRequest) => hasCap(req.admin!.role, req.admin!.caps, "viewFinance") || hasCap(req.admin!.role, req.admin!.caps, "factoryRates");
const rateOf = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n <= 0 || n > 1000) throw new Error("Ставка — число більше нуля");
  return Math.round(n * 100) / 100;
};

type Tpl = typeof documentTemplatesTable.$inferSelect;
// Шаблон умови, який дістанеться фабриці (фабрика > фірма > усі — як у resolveDocumentSet), і офіційні
// поля, яких вимагають його плейсхолдери: агенційна умова називає клієнта, аутсорсингова — ні.
function umowaTemplateFor(all: Tpl[], factoryId: number, companyId: number | null): Tpl | null {
  let best: Tpl | null = null, bestSpec = 0;
  for (const t of all) {
    if (t.kind !== "umowa") continue;
    const spec = t.scope === "factory" && (t.scopeFactoryIds as number[]).includes(factoryId) ? 3
      : t.scope === "company" && companyId != null && (t.scopeCompanyIds as number[]).includes(companyId) ? 2
      : t.scope === "all" ? 1 : 0;
    if (spec > bestSpec) { best = t; bestSpec = spec; }
  }
  return best;
}
function needsOf(t: Tpl | null): ContractGap[] {
  if (!t) return [];
  const used = new Set(Object.values((t.body ?? {}) as Record<string, string>).flatMap(b => extractPlaceholderKeys(b ?? "")));
  return (Object.keys(CONTRACT_GAP_PLACEHOLDERS) as ContractGap[]).filter(g => CONTRACT_GAP_PLACEHOLDERS[g].some(k => used.has(k)));
}

// Переклад обовʼязків зберігається поруч із польським текстом. Польський текст змінили, а переклад не
// надіслали — старий переклад уже не про те: перекладаємо заново (якщо сервіс налаштований) або чистимо.
async function dutiesPatch(body: any, current: { duties: string | null; i18n: unknown }): Promise<{ contractDuties?: string | null; contractDutiesI18n?: DutiesI18n | null }> {
  const out: { contractDuties?: string | null; contractDutiesI18n?: DutiesI18n | null } = {};
  const textGiven = body.contractDuties !== undefined, i18nGiven = body.contractDutiesI18n !== undefined;
  const text = textGiven ? txt(body.contractDuties) : current.duties;
  if (textGiven) out.contractDuties = text;
  if (i18nGiven) out.contractDutiesI18n = text ? cleanDutiesI18n(body.contractDutiesI18n) : null;
  else if (textGiven && text !== (current.duties ?? null)) out.contractDutiesI18n = text ? await autoTranslate(text) : null;
  return out;
}
async function autoTranslate(text: string): Promise<DutiesI18n | null> {
  if (!translateConfigured()) return null;
  const out: DutiesI18n = {};
  await Promise.all(DUTY_LANGS.map(async l => {
    try { out[l] = await translateText(text, l); } catch (e: any) { logger.warn({ err: String(e?.message ?? e), lang: l }, "contract duties translation failed"); }
  }));
  return cleanDutiesI18n(out);
}

router.get("/contract-data", async (req: AuthedRequest, res) => {
  const scope = req.admin!.scope, rates = canRates(req);
  const canCompanies = !scope && hasCap(req.admin!.role, req.admin!.caps, "editData"); // реквізити наших фірм — спільні, не «свого міста»
  const [cos, fas, fps, tpls, people] = await Promise.all([
    db.select().from(companiesTable).orderBy(asc(companiesTable.id)),
    db.select().from(factoriesTable).orderBy(asc(factoriesTable.name)),
    db.select({
      factoryId: factoryPositionsTable.factoryId, positionId: factoryPositionsTable.positionId, name: positionsTable.name, color: positionsTable.color,
      contractName: factoryPositionsTable.contractName, contractDuties: factoryPositionsTable.contractDuties, contractDutiesI18n: factoryPositionsTable.contractDutiesI18n,
      kzisCode: factoryPositionsTable.kzisCode, catalogKzis: positionsTable.kzisCode, contractRateBrutto: factoryPositionsTable.contractRateBrutto,
    }).from(factoryPositionsTable).leftJoin(positionsTable, eq(factoryPositionsTable.positionId, positionsTable.id)).orderBy(factoryPositionsTable.sortOrder, factoryPositionsTable.id),
    db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.isActive, true)).orderBy(asc(documentTemplatesTable.id)),
    // активні люди фабрики (основна ∪ чинна додаткова) за посадою НА ЦІЙ фабриці — щоб бачити, що заповнювати першим
    db.execute<{ factory_id: number; position_id: number | null; n: number }>(sql`
      select x.factory_id, coalesce((select wfp.position_id from worker_factory_positions wfp where wfp.worker_id = w.id and wfp.factory_id = x.factory_id), w.position_id) as position_id, count(*)::int as n
      from workers w
      join lateral (
        select w.factory_id as factory_id where w.factory_id is not null
        union
        select wf.factory_id from worker_factories wf where wf.worker_id = w.id and (wf.valid_to is null or wf.valid_to >= current_date)
      ) x on true
      where w.is_active group by 1, 2`),
  ]);
  const coById = new Map(cos.map(c => [c.id, c]));
  const count = new Map<string, number>(), countFactory = new Map<number, number>();
  for (const r of people.rows) { count.set(`${r.factory_id}:${r.position_id ?? 0}`, r.n); countFactory.set(r.factory_id, (countFactory.get(r.factory_id) ?? 0) + r.n); }
  const employing = cos.filter(c => c.employsWorkers !== false && c.isActive !== false);
  const factories = fas.filter(f => factoryInScope(scope, f.id)).map(f => {
    const co = f.companyId != null ? coById.get(f.companyId) ?? null : null;
    // фабрика кількох наших фірм (або «Biuro» без фірми): вимоги — обʼєднання по всіх фірмах, що укладають умови
    const firms = f.multiFirm || !co ? employing : [co];
    const tplsHere = firms.map(c => umowaTemplateFor(tpls, f.id, c.id)).filter((t): t is Tpl => !!t);
    const tpl = umowaTemplateFor(tpls, f.id, co?.id ?? null) ?? tplsHere[0] ?? null;
    const needs = [...new Set(tplsHere.flatMap(needsOf))];
    return {
      id: f.id, name: f.name, city: f.city, isOffice: f.isOffice, address: f.address,
      companyId: f.companyId, companyName: co?.name ?? null, kind: co ? companyKindOf(co) : null, multiFirm: f.multiFirm,
      legalName: f.legalName, contractWorkplace: f.contractWorkplace, contractDuties: f.contractDuties, contractDutiesI18n: cleanDutiesI18n(f.contractDutiesI18n),
      cooperationForm: f.cooperationForm ?? null, // форма співпраці для ліміту 18 з 36 місяців (#90): null — за фірмою (KRAZ)
      uaStanowisko: f.uaStanowisko, uaKzisCode: f.uaKzisCode, // для людини без посади на фабриці: Stanowisko й KZiS powiadomienia
      // NIP клієнта видно й можна виправити тут (рішення власника 15.12.2026: «щоб показувався і можна було міняти
      // в випадку помилки»). Це той самий factories.client_nip, за яким звіряються фактури клієнта, — зміну пишемо в лог
      // і повідомляємо тим, хто отримує фінансові сповіщення.
      hasClientNip: !!cleanNip(f.clientNip), clientNip: f.clientNip ?? null,
      template: tpl ? { id: tpl.id, title: tpl.title } : null, needs, workers: countFactory.get(f.id) ?? 0,
      ...(rates ? { contractRateBrutto: f.contractRateBrutto } : {}),
      positions: fps.filter(p => p.factoryId === f.id).map(({ contractRateBrutto, factoryId: _f, contractDutiesI18n, ...p }) => ({
        ...p, contractDutiesI18n: cleanDutiesI18n(contractDutiesI18n), workers: count.get(`${f.id}:${p.positionId}`) ?? 0, ...(rates ? { contractRateBrutto } : {}),
      })),
    };
  });
  res.json({
    canRates: rates, canCompanies, translate: translateConfigured(), langs: DUTY_LANGS,
    companies: canCompanies ? employing.map(c => ({
      id: c.id, name: c.name, legalName: c.legalName, nip: c.nip, krs: c.krs, regon: c.regon, street: c.street, houseNumber: c.houseNumber,
      postalCode: c.postalCode, city: c.city, representative: c.representative, kind: companyKindOf(c),
    })) : [],
    factories,
  });
});

const FACTORY_FIELDS = new Set(["legalName", "contractWorkplace", "contractDuties", "contractDutiesI18n", "contractRateBrutto", "uaStanowisko", "uaKzisCode", "clientNip", "cooperationForm"]);
router.patch("/contract-data/factories/:id", async (req: AuthedRequest, res) => {
  const id = idOf(req.params.id); if (!id) return fail(res, 400, "Невірний id");
  const b = req.body ?? {};
  const extra = Object.keys(b).filter(k => !FACTORY_FIELDS.has(k));
  if (extra.length) return fail(res, 400, `Поле «${extra[0]}» тут не редагується`);
  if (b.contractRateBrutto !== undefined && !canRates(req)) return fail(res, 403, "Ставку в умові править лише роль з доступом до ставок");
  const [cur] = await db.select({ duties: factoriesTable.contractDuties, i18n: factoriesTable.contractDutiesI18n, kzis: factoriesTable.uaKzisCode, nip: factoriesTable.clientNip, name: factoriesTable.name }).from(factoriesTable).where(eq(factoriesTable.id, id));
  if (!cur) return fail(res, 404, "Фабрику не знайдено");
  const patch: Record<string, unknown> = {};
  let nipChange: { from: string | null; to: string | null } | null = null;
  if (b.clientNip !== undefined) {
    const rawNip = String(b.clientNip ?? "").trim();
    const digits = rawNip.replace(/\D/g, "");
    // непорожнє без жодної цифри («abc») — помилка вводу, а не «прибрати NIP»: прибирає лише порожнє поле
    if (rawNip && (!digits || !cleanNip(digits))) return fail(res, 400, "NIP клієнта — 10 цифр з правильною контрольною сумою; перевірте номер", { code: "badNip" });
    const from = (cur.nip ?? "").replace(/\D/g, "") || null, to = digits || null;
    if (from !== to) { patch.clientNip = to; nipChange = { from, to }; }
  }
  if (b.cooperationForm !== undefined) {
    if (b.cooperationForm !== null && b.cooperationForm !== "apt" && b.cooperationForm !== "outsourcing") return fail(res, 400, "Форма співпраці: apt, outsourcing або порожньо (за фірмою)");
    patch.cooperationForm = b.cooperationForm;
  }
  if (b.legalName !== undefined) patch.legalName = txt(b.legalName, 300);
  if (b.contractWorkplace !== undefined) patch.contractWorkplace = txt(b.contractWorkplace, 500);
  if (b.uaStanowisko !== undefined) patch.uaStanowisko = txt(b.uaStanowisko, 300);
  try {
    if (b.contractRateBrutto !== undefined) patch.contractRateBrutto = rateOf(b.contractRateBrutto);
    if (b.uaKzisCode !== undefined) patch.uaKzisCode = parseKzis(b.uaKzisCode, cur.kzis);
  } catch (e: any) { return fail(res, 400, e.message); }
  Object.assign(patch, await dutiesPatch(b, cur));
  if (!Object.keys(patch).length) return b.clientNip !== undefined ? res.json({ ok: true }) : fail(res, 400, "Нема полів"); // той самий NIP — не помилка
  await db.update(factoriesTable).set(patch).where(eq(factoriesTable.id, id));
  if (nipChange) {
    // client_nip — ще й ключ звірки фактур клієнта (KSeF → P&L): зміна не з фінансової ролі не має пройти непоміченою
    logger.info({ factoryId: id, adminId: req.admin!.adminId, from: nipChange.from, to: nipChange.to }, "contract-data: client NIP changed");
    if (process.env.FINANCE_ALERTS_ENABLED !== "0" && process.env.FINANCE_ALERTS_ENABLED !== "false") {
      void (async () => {
        const [{ mainAdminId }, { notifyAdminById }] = await Promise.all([import("../services/tasks"), import("../bot/notify")]);
        const mainId = await mainAdminId();
        if (mainId && mainId !== req.admin!.adminId) {
          await notifyAdminById(mainId, "finance_alerts", `ℹ️ NIP клієнта фабрики «${cur.name}» змінено у «Дані для умов»: ${nipChange!.from ?? "—"} → ${nipChange!.to ?? "—"} (${req.admin!.name ?? "адмін"}). За цим NIP звіряються фактури клієнта.`);
        }
      })().catch(err => logger.warn({ err }, "client NIP change notify failed"));
    }
  }
  res.json({ ok: true, contractDutiesI18n: patch.contractDutiesI18n });
});

const POSITION_FIELDS = new Set(["contractName", "contractDuties", "contractDutiesI18n", "kzisCode", "contractRateBrutto"]);
router.put("/contract-data/factories/:id/positions/:positionId", async (req: AuthedRequest, res) => {
  const fid = idOf(req.params.id), pid = idOf(req.params.positionId); if (!fid || !pid) return fail(res, 400, "Невірний id");
  const b = req.body ?? {};
  const extra = Object.keys(b).filter(k => !POSITION_FIELDS.has(k));
  if (extra.length) return fail(res, 400, `Поле «${extra[0]}» тут не редагується`);
  if (b.contractRateBrutto !== undefined && !canRates(req)) return fail(res, 403, "Ставку в умові править лише роль з доступом до ставок");
  const where = and(eq(factoryPositionsTable.factoryId, fid), eq(factoryPositionsTable.positionId, pid));
  const [cur] = await db.select({ duties: factoryPositionsTable.contractDuties, i18n: factoryPositionsTable.contractDutiesI18n, kzis: factoryPositionsTable.kzisCode }).from(factoryPositionsTable).where(where);
  if (!cur) return fail(res, 404, "Посада не привʼязана до фабрики — додайте її у вкладці «Посади»"); // додати/прибрати посаду — не тут
  const patch: Record<string, unknown> = {};
  if (b.contractName !== undefined) patch.contractName = txt(b.contractName, 300);
  try {
    if (b.kzisCode !== undefined) patch.kzisCode = parseKzis(b.kzisCode, cur.kzis);
    if (b.contractRateBrutto !== undefined) patch.contractRateBrutto = rateOf(b.contractRateBrutto);
  } catch (e: any) { return fail(res, 400, e.message); }
  Object.assign(patch, await dutiesPatch(b, cur));
  if (!Object.keys(patch).length) return fail(res, 400, "Нема полів");
  await db.update(factoryPositionsTable).set(patch).where(where);
  res.json({ ok: true, contractDutiesI18n: patch.contractDutiesI18n });
});

// Назва клієнта з реєстру за NIP: або NIP, який уже стоїть у фабриці, або вписаний зараз (?nip=; сам пошук
// у фабрику нічого не пише — NIP зберігається окремо, кнопкою «Зберегти», через PATCH вище).
router.get("/contract-data/factories/:id/registry", async (req: AuthedRequest, res) => {
  const id = idOf(req.params.id); if (!id) return fail(res, 400, "Невірний id");
  const [f] = await db.select({ nip: factoriesTable.clientNip }).from(factoriesTable).where(eq(factoriesTable.id, id));
  if (!f) return fail(res, 404, "Фабрику не знайдено");
  const typed = String(req.query.nip ?? "").trim();
  const nip = cleanNip(typed || f.nip);
  if (!nip) return fail(res, 400, typed ? "NIP — 10 цифр; перевірте номер" : "У фабрики не вказано NIP клієнта — впишіть його", { code: typed ? "badNip" : "noNip" });
  try {
    const found = await lookupCompanyByNip(nip);
    if (!found) return fail(res, 404, "У реєстрі платників VAT такого NIP немає — впишіть назву вручну", { code: "notFound" });
    res.json({ name: found.name, address: found.address });
  } catch (e) {
    if (e instanceof RegistryUnavailable) return fail(res, 503, e.message, { code: "registryDown" });
    throw e;
  }
});

// Чернетка перекладу обовʼязків для кнопки «Перекласти» (нічого не зберігає)
router.post("/contract-data/translate", async (req: AuthedRequest, res) => {
  const text = txt(req.body?.text);
  if (!text) return fail(res, 400, "Нема тексту");
  if (!translateConfigured()) return fail(res, 501, "Автопереклад не налаштований на цьому сервері", { code: "notConfigured" });
  res.json({ i18n: (await autoTranslate(text)) ?? {} });
});

export default router;
