// Налаштування → «Довідники» (#86, 21.12.2026): стан довідників (вузи RAD-on, адреси PRG, банки NBP, TERC,
// urzędy skarbowe) і «до розбору» — старі вільнотекстові вузи й адреси, які не привʼязались самі
// (services/refReview.ts). Дані містять імена й адреси людей → editData | workerDocs, скоуп-адміну закрито
// (у SCOPE_RULES правила нема). Ручний синк — лише головному адміну (качає ~600 МБ архівів PRG).
import { Router, type IRouter } from "express";
import { requireAnyCap, type AuthedRequest } from "../lib/auth";
import { schoolsSummary, syncRadonSchools } from "../services/radon";
import { addressRegistrySummary, syncAddressRegistry } from "../services/addressRegistry";
import { autoLinkAll, autoLinkAddresses, autoLinkSchools, bindAddress, bindSchool, reviewAddresses, reviewCounts, reviewLog, reviewSchools } from "../services/refReview";
import { BANK_CODES_VERSION } from "../lib/bankCodes";
import { TERC_VERSION } from "../lib/tercNames";
import { TAX_OFFICE_BY_GMINA_VERSION } from "../lib/taxOfficeByGmina";
import { logger } from "../lib/logger";

const router: IRouter = Router();
router.use("/registries", requireAnyCap("editData", "workerDocs"));

const fail = (res: any, code: number, error: string) => res.status(code).json({ error });
const adminOf = (req: AuthedRequest) => req.admin!;
let running: string | null = null; // один ручний синк за раз

router.get("/registries", async (_req, res) => {
  const [schools, addresses, review, log] = await Promise.all([schoolsSummary(), addressRegistrySummary(), reviewCounts(), reviewLog()]);
  res.json({ schools, addresses, review, log, running, versions: { banks: BANK_CODES_VERSION, terc: TERC_VERSION, taxOffices: TAX_OFFICE_BY_GMINA_VERSION } });
});

// лише лічильник — для плитки дашборду
router.get("/registries/review-count", async (_req, res) => { res.json(await reviewCounts()); });

router.get("/registries/review/:kind", async (req, res) => {
  if (req.params.kind === "schools") return res.json({ groups: await reviewSchools() });
  if (req.params.kind === "addresses") return res.json({ groups: await reviewAddresses() });
  return fail(res, 404, "Не знайдено");
});

// «Це він» (uuid / simc+ulic) або «Лишити як є» (null) — для всіх рядків з таким самим написанням
router.post("/registries/review/schools", async (req: AuthedRequest, res) => {
  const { key, uuid } = req.body ?? {};
  if (typeof key !== "string" || !key || (uuid !== null && (typeof uuid !== "string" || !uuid))) return fail(res, 400, "key і uuid (або null)");
  const r = await bindSchool(key, uuid, adminOf(req).adminId);
  if ("error" in r) return fail(res, 409, r.error);
  res.json(r);
});
router.post("/registries/review/addresses", async (req: AuthedRequest, res) => {
  const { key, simc, ulic } = req.body ?? {};
  if (typeof key !== "string" || !key) return fail(res, 400, "key");
  const link = simc === null ? null : typeof simc === "string" && /^\d{7}$/.test(simc) && typeof ulic === "string" && /^(\d{5})?$/.test(ulic) ? { simc, ulic } : undefined;
  if (link === undefined) return fail(res, 400, "simc (7 цифр) і ulic (5 цифр або порожньо), або simc: null");
  const r = await bindAddress(key, link, adminOf(req).adminId);
  if ("error" in r) return fail(res, 409, r.error);
  res.json(r);
});

// Ручне оновлення — у фоні; стан видно з GET /registries (running, ref_registry_state)
router.post("/registries/sync/:which", async (req: AuthedRequest, res) => {
  if (!adminOf(req).isMain) return fail(res, 403, "Лише головний адміністратор");
  const which = String(req.params.which);
  const jobs: Record<string, () => Promise<unknown>> = {
    radon: async () => { await syncRadonSchools(); await autoLinkSchools(); },
    prg: async () => { const r = await syncAddressRegistry(); if (r.ok.length) await autoLinkAddresses(); },
    autolink: () => autoLinkAll(),
  };
  const job = jobs[which];
  if (!job) return fail(res, 404, "Не знайдено");
  if (running) return fail(res, 409, `Уже оновлюється: ${running}`);
  running = which;
  void job().catch(err => logger.warn({ err, which }, "registry sync failed")).finally(() => { running = null; });
  res.status(202).json({ started: which });
});

export default router;
