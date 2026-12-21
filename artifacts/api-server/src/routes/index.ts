import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import adminApiRouter from "./admin-api";
import bankRouter from "./bank";
import cashRouter from "./cash";
import cashflowRouter from "./cashflow";
import cfoRouter from "./cfo";
import obligationsRouter from "./obligations";
import invoicesRouter from "./invoices";
import costInvoicesRouter from "./costInvoices";
import agreementsRouter from "./agreements";
import pnlRouter from "./pnl";
import analyticsRouter from "./analytics";
import payrollRouter from "./payroll";
import svodniRouter from "./svodni";
import hostelsRouter from "./hostels";
import penaltiesRouter from "./penalties";
import ksefRouter from "./ksef";
import cleaningRouter from "./cleaning";
import fuelRouter from "./fuel";
import securityRouter from "./security";
import fleetRouter from "./fleet";
import transportRouter from "./transport";
import clothingRouter from "./clothing";
import gratyfikantRouter from "./gratyfikant";
import referralCampaignRouter from "./referralCampaign";
import contractsRouter from "./contracts";
import documentTemplatesRouter from "./documentTemplates";
import legalizationRouter from "./legalization";
import documentDeliveryRouter from "./documentDelivery";
import residenceCardScanRouter from "./residenceCardScan";
import signRouter from "./sign";
import passportScanRouter from "./passportScan";
import docRequestsRouter from "./docRequests";
import zcnaPublicRouter from "./zcnaPublic";
import taskIcalRouter from "./taskIcal";
import smsPublicRouter from "./smsPublic";
import smsCampaignsRouter from "./smsCampaigns";
import tasksRouter from "./tasks";
import hoursWeeklyRouter from "./hoursWeekly";
import workersExportRouter from "./workersExport";
import workersCalendarRouter from "./workersCalendar";
import searchRouter from "./search";
import workerPayRouter from "./workerPay";
import signupLinksRouter from "./signupLinks";
import pracaGovRouter from "./pracaGov";
import pracaGovReferenceRouter from "./pracaGovReference";
import feedbackRouter from "./feedback";
import activityRouter from "./activity";
import contractDataRouter from "./contractData";
import cashPayoutsRouter from "./cashPayouts";
import registriesRouter from "./registries";

const router: IRouter = Router();

router.use(healthRouter);
// Публічні токен-роути підписання — БЕЗ authRequired (§5 плану worker-docs-
// signing), свій rate-limit у sign.ts. МУСИТЬ монтуватись РАНІШЕ за будь-який
// роутер з неупакованим router.use(authRequired)/requireCap(...) (fleet,
// transport, svodni, contracts, …) — інакше їхній блоковий гейт перехоплює
// /sign/* запити раніше, ніж вони дістануться сюди, і 401-ить публічну
// сторінку (саме так і сталося при першому підключенні — фіксовано тестом).
router.use(signRouter);
router.use(passportScanRouter);
router.use(docRequestsRouter);
router.use(zcnaPublicRouter);
router.use(taskIcalRouter);
router.use(smsPublicRouter); // /r/:token — публічна сторінка SMS-лінка, до auth
router.use(authRouter);
router.use(adminApiRouter);
router.use(searchRouter);
router.use(workerPayRouter); // /workers/:id/pay — зарплата по фабриках у профілі (svodni|workerPay)
router.use(signupLinksRouter); // /signup-links — персональні лінки реєстрації рекрутерів (cap signupLinks)
router.use(pracaGovRouter); // /praca-gov — робот подачі powiadomienia PSZ-PPWPU (cap legalization)
router.use(pracaGovReferenceRouter); // /praca-gov/reference — довідкові дані форми (фірми/фабрики/посади), cap legalization
router.use(cashPayoutsRouter); // /cash-payouts — Dowód wypłaty (#87): видачі готівки з документом
router.use(registriesRouter); // /registries — Налаштування → «Довідники» і «до розбору» (#86; editData | workerDocs)
router.use(contractDataRouter); // /contract-data — «Дані для умов»: офіційна частина фабрики й посади (editData | contractData)
router.use(fleetRouter);
router.use(transportRouter);
router.use(clothingRouter);
router.use(gratyfikantRouter);
router.use(referralCampaignRouter);
router.use(smsCampaignsRouter);
// Авторизаційні use-гейти фінансових роутерів скоуплені по префіксах шляхів
// (напр. router.use("/bank", requireCap(...))) — неупакований router.use() в Express
// зачіпав би і прохідні запити до всіх роутерів, змонтованих нижче (латентний баг
// до 12.08.2026: роль без viewFinance не діставалась до /cash, /cost-invoices, /fuel)
router.use(svodniRouter);
router.use(hostelsRouter);
router.use(penaltiesRouter);
router.use(bankRouter);
router.use(cashRouter);
router.use(cashflowRouter);
router.use(cfoRouter);
router.use(obligationsRouter);
router.use(invoicesRouter);
router.use(costInvoicesRouter);
router.use(agreementsRouter);
router.use(pnlRouter);
router.use(analyticsRouter);
router.use(payrollRouter);
router.use(ksefRouter);
router.use(cleaningRouter);
router.use(fuelRouter);
router.use(securityRouter);
router.use(activityRouter); // /activity/ui — запис дій в інтерфейсі панелі (усі залогінені)
router.use(feedbackRouter); // /feedback — зголошення проблем/побажань з панелі (усі ролі; /feedback/admin — головний)
router.use(contractsRouter);
router.use(documentTemplatesRouter);
router.use(tasksRouter);
router.use(hoursWeeklyRouter); // /hours/weeks, /hours/shift-logs — тижневий облік годин (editData)
router.use(workersExportRouter); // /workers/export/* — Excel-список, CSV Gratyfikant, ZIP документів (28.10.2026)
router.use(workersCalendarRouter);
router.use(legalizationRouter);
router.use(documentDeliveryRouter);
router.use(residenceCardScanRouter);

export default router;
