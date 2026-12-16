import { lazy, Suspense, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Route, Switch, Redirect, useLocation } from "wouter";
import { get, type Me } from "./lib/api";
import { isTelegramWebApp, telegramLogin } from "./lib/telegram";
import { canAccessPage } from "./lib/roles";
import { useT, useLang } from "./lib/i18n";
import { Spinner } from "./components/ui";
import { Layout } from "./components/Layout";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import Tasks from "./pages/Tasks";
import WorkersCalendar from "./pages/WorkersCalendar";
import Workers from "./pages/Workers";
import WorkerDetail from "./pages/WorkerDetail";
import Recruitment from "./pages/Recruitment";
import SignupLinks from "./pages/SignupLinks";
import Broadcast from "./pages/Broadcast";
import Drivers from "./pages/Drivers";
import Factories from "./pages/Factories";
import Orders from "./pages/Orders";
import Schedule from "./pages/Schedule";
import DriverShifts from "./pages/DriverShifts";
import Availability from "./pages/Availability";
import Reports from "./pages/Reports";
import Reliability from "./pages/Reliability";
import Hours from "./pages/Hours";
import Absences from "./pages/Absences";
import Advances from "./pages/Advances";
import Trips from "./pages/Trips";
import Mileage from "./pages/Mileage";
import Fleet from "./pages/Fleet";
import Transport from "./pages/Transport";
import Clothing from "./pages/Clothing";
import Finance from "./pages/Finance";
import BankStatements from "./pages/BankStatements";
import CashRegister from "./pages/CashRegister";
import Cashflow from "./pages/Cashflow";
import Balance from "./pages/Balance";
import Obligations from "./pages/Obligations";
import CostInvoices from "./pages/CostInvoices";
import Cfo from "./pages/Cfo";
import Analytics from "./pages/Analytics";
import Pnl from "./pages/Pnl";
import Payroll from "./pages/Payroll";
import Svodni from "./pages/Svodni";
import Hostels from "./pages/Hostels";
import Penalties from "./pages/Penalties";
import Fuel from "./pages/Fuel";
import Cleaning from "./pages/Cleaning";
import Sushi from "./pages/Sushi";
import Andros from "./pages/Andros";
import Contracts from "./pages/Contracts";
import Legalization from "./pages/Legalization";
import ContractRenewalPage from "./pages/ContractRenewalPage";
import DocumentTemplates from "./pages/DocumentTemplates";
import Sign from "./pages/Sign";
import PassportScan from "./pages/PassportScan";
import DocUpload from "./pages/DocUpload";
import ZcnaForm from "./pages/ZcnaForm";
import SmsLanding from "./pages/SmsLanding";
import SmsCampaigns from "./pages/SmsCampaigns";
import SmsCampaignCard from "./pages/SmsCampaignCard";
import Settings from "./pages/Settings";
import Admins from "./pages/Admins";
import Security from "./pages/Security";
const Replays = lazy(() => import("./pages/Replays")); // плеєр rrweb — окремим чанком, потрібен лише головному
import Feedback from "./pages/Feedback";
import { ErrorBoundary } from "./components/ErrorBoundary";

// Compact УКР/EN/РУС switcher for the Telegram Mini App (the full Layout with its own
// toggle is hidden there). Mirrors LangToggle in components/Layout.tsx.
function TgLangToggle() {
  const { lang, setLang } = useLang();
  return (
    <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-semibold">
      {(["uk", "en", "ru"] as const).map(l => (
        <button key={l} onClick={() => setLang(l)}
          className={`rounded-md px-2 py-1 transition ${lang === l ? "bg-red-50 text-red-700" : "text-slate-400"}`}>
          {l === "uk" ? "УКР" : l === "en" ? "EN" : "РУС"}
        </button>
      ))}
    </div>
  );
}

export default function App() {
  const [loc] = useLocation();
  const t = useT();
  const { applyLang } = useLang();
  const onLogin = location.pathname.startsWith("/login");
  // /sign/:token — публічна сторінка онлайн-підписання (§5 плану worker-docs-signing),
  // токен у URL — єдина авторизація. Нема сесії й НЕ МАЄ бути запиту /auth/me
  // (інакше 401 повернув би сюди working-employee на /login і зламав лінк).
  const onSign = location.pathname.startsWith("/sign/");
  // /passport-scan/:token — публічна сторінка сканування паспорта (камера в
  // браузері замість фото в Telegram), той самий підхід: токен-авторизація,
  // без /auth/me.
  const onPassportScan = location.pathname.startsWith("/passport-scan/");
  // /docs/:token — публічна сторінка завантаження запитаного документа (автозапит з бота)
  const onDocs = location.pathname.startsWith("/docs/");
  // /zcna/:token — публічна анкета членів родини для ZUS ZCNA (лінк з бота на прохання працівника)
  const onZcna = location.pathname.startsWith("/zcna/");
  // /r/:token — публічна продажна сторінка персонального SMS-лінка (SMS-кампанії)
  const onSmsLink = location.pathname.startsWith("/r/");
  // Inside Telegram (Mini App) the launch hash carries initData — trade it for a session
  // BEFORE the me-query runs, otherwise its 401 bounces us to /login and drops the hash.
  // Публічні токен-сторінки теж відкриваються з Telegram (web_app-кнопка
  // «Підписати» в боті працівника) — там initData ПРАЦІВНИКА, не адміна:
  // спроба telegramLogin дала б лише 401 і зайву невдалу подію в /security.
  const onPublicToken = onSign || onPassportScan || onDocs || onZcna || onSmsLink;
  const [tgReady, setTgReady] = useState(!isTelegramWebApp || onPublicToken);
  useEffect(() => {
    if (!isTelegramWebApp || onPublicToken) return;
    telegramLogin().finally(() => setTgReady(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { data: me, isLoading, isError } = useQuery<Me>({
    queryKey: ["me"], queryFn: () => get("/auth/me"), enabled: !onLogin && !onSign && !onPassportScan && !onDocs && !onZcna && !onSmsLink && tgReady,
  });
  // Server-stored language wins: the TG webview forgets localStorage between openings.
  const serverLang = me?.lang;
  useEffect(() => { if (serverLang) applyLang(serverLang); }, [serverLang]); // eslint-disable-line react-hooks/exhaustive-deps

  if (onSign) return <Sign />;
  if (onPassportScan) return <PassportScan />;
  if (onDocs) return <DocUpload />;
  if (onZcna) return <ZcnaForm />;
  if (onSmsLink) return <SmsLanding />;
  if (onLogin) return <Login />;
  if (!tgReady || isLoading) return <div className="flex min-h-screen items-center justify-center"><Spinner /></div>;
  if (isError || !me) return <Login />;

  // Inside Telegram the panel is a single-purpose Mini App: driver assignments only,
  // no site chrome and no other pages — regardless of the user's web role.
  if (isTelegramWebApp) {
    return (
      <div className="min-h-dvh bg-slate-50 px-3 py-4 sm:px-6">
        <div className="mx-auto max-w-6xl">
          <div className="mb-3 flex justify-end"><TgLangToggle /></div>
          {canAccessPage(me, "/driver-shifts")
            ? <DriverShifts />
            : <div className="py-10 text-center text-sm text-slate-500">{t("Ваша роль не має доступу до призначень водіїв.")}</div>}
        </div>
      </div>
    );
  }

  const guard = (path: string, el: React.ReactNode) =>
    canAccessPage(me, path) ? el : <Redirect to="/" />;

  return (
    <Layout me={me}>
      {/* межа помилок рендеру: картка «Щось зламалось» + «Зголосити» (віджет з прикріпленою помилкою); key — скидання при зміні маршруту */}
      <ErrorBoundary key={loc} labels={{ title: t("Щось зламалось на цій сторінці."), sub: t("Помилка й ваші останні дії вже зібрані."), report: t("Зголосити"), reload: t("Оновити сторінку") }}
        onReport={e => window.dispatchEvent(new CustomEvent("grafik:feedback-open", { detail: { origin: "error", clientError: e } }))}>
      <Switch>
        <Route path="/" component={Dashboard} />
        <Route path="/tasks">{() => guard("/tasks", <Tasks />)}</Route>
        <Route path="/workers-calendar">{() => guard("/workers-calendar", <WorkersCalendar />)}</Route>
        <Route path="/schedule" component={Schedule} />
        <Route path="/driver-shifts">{() => guard("/driver-shifts", <DriverShifts />)}</Route>
        <Route path="/orders">{() => guard("/orders", <Orders />)}</Route>
        <Route path="/availability">{() => guard("/availability", <Availability />)}</Route>
        <Route path="/reliability">{() => guard("/reliability", <Reliability />)}</Route>
        <Route path="/hours">{() => guard("/hours", <Hours />)}</Route>
        <Route path="/absences">{() => guard("/absences", <Absences />)}</Route>
        <Route path="/advances">{() => guard("/advances", <Advances />)}</Route>
        <Route path="/reports">{() => guard("/reports", <Reports />)}</Route>
        <Route path="/trips">{() => guard("/trips", <Trips />)}</Route>
        <Route path="/mileage">{() => guard("/mileage", <Mileage />)}</Route>
        <Route path="/fleet">{() => guard("/fleet", <Fleet />)}</Route>
        <Route path="/transport">{() => guard("/transport", <Transport />)}</Route>
        <Route path="/clothing">{() => guard("/clothing", <Clothing />)}</Route>
        <Route path="/finance">{() => guard("/finance", <Finance />)}</Route>
        <Route path="/bank">{() => guard("/bank", <BankStatements />)}</Route>
        <Route path="/cash">{() => guard("/cash", <CashRegister />)}</Route>
        <Route path="/cashflow">{() => guard("/cashflow", <Cashflow />)}</Route>
        <Route path="/balance">{() => guard("/balance", <Balance />)}</Route>
        <Route path="/obligations">{() => guard("/obligations", <Obligations />)}</Route>
        {/* старі сторінки злиті в /cost-invoices (26.08.2026) — закладки редіректимо */}
        <Route path="/invoices">{() => <Redirect to="/cost-invoices" />}</Route>
        <Route path="/cost-invoices">{() => guard("/cost-invoices", <CostInvoices />)}</Route>
        <Route path="/cfo">{() => guard("/cfo", <Cfo />)}</Route>
        <Route path="/analytics">{() => guard("/analytics", <Analytics />)}</Route>
        <Route path="/pnl">{() => guard("/pnl", <Pnl />)}</Route>
        <Route path="/payroll">{() => guard("/payroll", <Payroll />)}</Route>
        <Route path="/svodni">{() => guard("/svodni", <Svodni />)}</Route>
        <Route path="/hostels">{() => guard("/hostels", <Hostels />)}</Route>
        <Route path="/penalties">{() => guard("/penalties", <Penalties />)}</Route>
        <Route path="/ksef">{() => <Redirect to="/cost-invoices" />}</Route>
        <Route path="/fuel">{() => guard("/fuel", <Fuel />)}</Route>
        <Route path="/cleaning">{() => guard("/cleaning", <Cleaning />)}</Route>
        <Route path="/sushi">{() => guard("/sushi", <Sushi />)}</Route>
        <Route path="/andros">{() => guard("/andros", <Andros />)}</Route>
        <Route path="/contracts">{() => guard("/contracts", <Contracts />)}</Route>
        <Route path="/legalization">{() => guard("/legalization", <Legalization />)}</Route>
        <Route path="/contract-renewal">{() => guard("/contract-renewal", <ContractRenewalPage />)}</Route>
        <Route path="/document-templates">{() => guard("/document-templates", <DocumentTemplates />)}</Route>
        <Route path="/workers/:id">{() => guard("/workers", <WorkerDetail />)}</Route>
        <Route path="/workers">{() => guard("/workers", <Workers />)}</Route>
        <Route path="/recruitment">{() => guard("/recruitment", <Recruitment />)}</Route>
        <Route path="/signup-links">{() => guard("/signup-links", <SignupLinks />)}</Route>
        <Route path="/broadcast">{() => guard("/broadcast", <Broadcast />)}</Route>
        <Route path="/sms-campaigns">{() => guard("/sms-campaigns", <SmsCampaigns />)}</Route>
        <Route path="/sms-campaigns/:id">{() => guard("/sms-campaigns", <SmsCampaignCard />)}</Route>
        <Route path="/drivers">{() => guard("/drivers", <Drivers />)}</Route>
        <Route path="/factories">{() => guard("/factories", <Factories />)}</Route>
        <Route path="/settings">{() => guard("/settings", <Settings />)}</Route>
        <Route path="/admins">{() => guard("/admins", <Admins me={me} />)}</Route>
        <Route path="/security">{() => guard("/security", <Security />)}</Route>
        <Route path="/feedback">{() => guard("/feedback", <Feedback />)}</Route>
        <Route path="/replays">{() => guard("/replays", <Suspense fallback={null}><Replays /></Suspense>)}</Route>
        <Route><Redirect to="/" /></Route>
      </Switch>
      </ErrorBoundary>
    </Layout>
  );
}
