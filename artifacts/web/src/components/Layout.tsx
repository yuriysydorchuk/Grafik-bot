import { type ReactNode, useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  LayoutDashboard, CalendarRange, ClipboardList, CheckSquare, ListTodo, CalendarDays,
  Users, Truck, LogOut, Menu, X,
  FolderOpen, Activity, Route, Clock, CalendarX, Wallet, Landmark, Vault, TrendingUp, FileText, PiggyBank, BarChart3, Banknote, HandCoins, UserPlus, Megaphone, Settings as SettingsIcon, Gauge,
  PanelLeftClose, PanelLeftOpen, ShieldCheck, CalendarClock, Home, Gavel, Sun, Moon, Fuel, CarFront, Bus, Shirt, Fish, Citrus, Sparkles, FileStack, type LucideIcon,
  MessageSquareText, Maximize2, Minimize2, QrCode, MessageSquareWarning, MonitorPlay,
} from "lucide-react";
import { cn, Logo } from "./ui";
import { useNavTracking } from "../lib/nav";
import { startActivity, stopActivity } from "../lib/activity";
import { startReplay, stopReplay } from "../lib/replay";
import { FeedbackWidget } from "./FeedbackWidget";
import { NewVersionBanner } from "./NewVersionBanner";
import { useQuery } from "@tanstack/react-query";
import { get, post, type Me } from "../lib/api";
import { canAccessPage, isReadOnly } from "../lib/roles";
import { NotificationBell } from "./NotificationBell";
import { GlobalSearch } from "./GlobalSearch";
import { useT, useLang } from "../lib/i18n";
import { useTheme } from "../lib/theme";

function LangToggle() {
  const { lang, setLang } = useLang();
  return (
    <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-semibold">
      {(["uk", "en", "ru"] as const).map(l => (
        <button key={l} onClick={() => setLang(l)}
          className={cn("rounded-md px-2 py-1 transition", lang === l ? "bg-red-50 text-red-700" : "text-slate-400 hover:text-slate-600")}>
          {l === "uk" ? "УКР" : l === "en" ? "EN" : "РУС"}
        </button>
      ))}
    </div>
  );
}

// Flips the RESOLVED theme, so every click visibly changes it (cycling through
// "system" felt like a dead click). System stays the default until first use;
// the icon shows what you'll get.
function ThemeToggle() {
  const t = useT();
  const { dark, setPref } = useTheme();
  return (
    <button onClick={() => setPref(dark ? "light" : "dark")} title={dark ? t("Тема: світла") : t("Тема: темна")}
      className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 transition hover:text-slate-700">
      {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}

type NavItem = { href: string; label: string; icon: LucideIcon };
type NavGroup = { title?: string; items: NavItem[] };

const NAV: NavGroup[] = [
  { items: [{ href: "/", label: "Огляд", icon: LayoutDashboard }, { href: "/tasks", label: "Задачі", icon: ListTodo }] },
  {
    title: "Планування",
    items: [
      { href: "/schedule", label: "Графіки", icon: CalendarRange },
      { href: "/driver-shifts", label: "Призначення водіїв", icon: Truck },
      { href: "/orders", label: "Замовлення", icon: ClipboardList },
      { href: "/availability", label: "Доступність", icon: CheckSquare },
    ],
  },
  {
    title: "Персонал",
    items: [
      { href: "/workers", label: "Працівники", icon: Users },
      { href: "/workers-calendar", label: "Календар працівників", icon: CalendarDays },
      { href: "/contracts", label: "Документи й умови", icon: FileText },
      { href: "/legalization", label: "Легалізація", icon: ShieldCheck },
      { href: "/contract-renewal", label: "Продовження умов", icon: CalendarClock },
      { href: "/document-templates", label: "Шаблони документів", icon: FileStack },
      { href: "/drivers", label: "Водії", icon: Truck },
      { href: "/fleet", label: "Автопарк", icon: CarFront },
      { href: "/transport", label: "Транспорт", icon: Bus },
      { href: "/clothing", label: "Одяг", icon: Shirt },
      { href: "/recruitment", label: "Рекрутація", icon: UserPlus },
      { href: "/signup-links", label: "Лінки реєстрації", icon: QrCode },
      { href: "/broadcast", label: "Розсилка", icon: Megaphone },
      { href: "/sms-campaigns", label: "SMS-кампанії", icon: MessageSquareText },
    ],
  },
  {
    title: "Аналітика",
    items: [
      { href: "/reliability", label: "Надійність", icon: Activity },
      { href: "/hours", label: "Облік годин", icon: Clock },
      { href: "/absences", label: "Відсутності", icon: CalendarX },
      { href: "/advances", label: "Аванси", icon: HandCoins },
      { href: "/trips", label: "Поїздки", icon: Route },
      { href: "/mileage", label: "Звіт по пробігу", icon: Gauge },
      { href: "/reports", label: "Звіти / Drive", icon: FolderOpen },
    ],
  },
  {
    title: "Фінанси",
    items: [
      { href: "/finance", label: "Фінанси", icon: Wallet },
      { href: "/bank", label: "Витяги", icon: Landmark },
      { href: "/cash", label: "Каса", icon: Vault },
      { href: "/cashflow", label: "Кешфлоу", icon: TrendingUp },
      { href: "/cfo", label: "CFO", icon: TrendingUp },
      { href: "/analytics", label: "Аналітика", icon: BarChart3 },
      { href: "/balance", label: "Баланс", icon: PiggyBank },
      { href: "/cost-invoices", label: "Фактури", icon: FileText },
      { href: "/pnl", label: "P&L", icon: BarChart3 },
      { href: "/payroll", label: "Зарплати", icon: Banknote },
      { href: "/svodni", label: "Сводні", icon: Banknote },
      { href: "/hostels", label: "Хостели", icon: Home },
      { href: "/penalties", label: "Штрафи", icon: Gavel },
      { href: "/fuel", label: "Пальне", icon: Fuel },
    ],
  },
  {
    title: "Проєкти",
    items: [
      { href: "/sushi", label: "Суші", icon: Fish },
      { href: "/andros", label: "Андрос", icon: Citrus },
      { href: "/cleaning", label: "Прибирання", icon: Sparkles },
    ],
  },
  {
    items: [
      { href: "/settings", label: "Налаштування", icon: SettingsIcon },
      { href: "/admins", label: "Користувачі та запрошення", icon: UserPlus },
      { href: "/security", label: "Безпека / Сесії", icon: ShieldCheck },
      { href: "/feedback", label: "Зголошення", icon: MessageSquareWarning },
      { href: "/replays", label: "Записи екрана", icon: MonitorPlay },
    ],
  },
];

const ALL_ITEMS = NAV.flatMap(g => g.items);
// segment-boundary match, otherwise /cash lights up on /cashflow too
const isUnder = (loc: string, href: string) => href === "/" ? loc === "/" : loc === href || loc.startsWith(href + "/");
const titleFor = (loc: string) => {
  const match = ALL_ITEMS
    .filter(i => isUnder(loc, i.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return match?.label ?? "Euro Support";
};

function Brand({ rail = false }: { rail?: boolean }) {
  const t = useT();
  return (
    <div className="flex items-center gap-3 px-5 py-5">
      <Logo className="h-10 w-10 shrink-0" />
      <div className={cn("leading-tight", rail && "hidden group-hover/nav:block")}>
        <div className="text-sm font-bold tracking-tight text-slate-800">Euro Support</div>
        <div className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{t("Панель графіків")}</div>
      </div>
    </div>
  );
}

export function Layout({ me, children }: { me: Me; children: ReactNode }) {
  const [loc] = useLocation();
  useNavTracking(); // стек «назад» + відновлення скролу при поверненні (lib/nav.ts)
  useEffect(() => { startActivity(); return stopActivity; }, []); // постійний запис дій у панелі (lib/activity.ts) — лише для залогінених
  // запис екрана вкладки (lib/replay.ts) — вмикає сервер (/auth/me replay); головного адміна не пишемо
  useEffect(() => { if (!me.replay) return; void startReplay(); return stopReplay; }, [me.replay]);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem("navCollapsed") === "1"; } catch { return false; }
  });
  // контент на всю ширину екрана замість max-w-6xl (широкі монітори, відгук 01.10.2026)
  const [wide, setWide] = useState(() => {
    try { return localStorage.getItem("wideLayout") === "1"; } catch { return false; }
  });
  const toggleWide = () => setWide(w => { const n = !w; try { localStorage.setItem("wideLayout", n ? "1" : "0"); } catch { /* ignore */ } return n; });
  const toggleCollapsed = () => setCollapsed(c => { const n = !c; try { localStorage.setItem("navCollapsed", n ? "1" : "0"); } catch { /* ignore */ } return n; });
  const t = useT();

  async function logout() {
    await post("/auth/logout");
    location.href = "/login";
  }

  const groups = NAV
    .map(g => ({ ...g, items: g.items.filter(i => canAccessPage(me, i.href)) }))
    .filter(g => g.items.length > 0);
  // Бейдж біля «Задачі» (23.10.2026): усього моїх відкритих + червоним нові з останнього відкриття
  // сторінки (той самий ключ кешу, що й на /tasks — відкриття сторінки обнуляє «нові»)
  const { data: taskCounters } = useQuery<{ total: number; fresh: number; byStatus?: { open: number; in_progress: number; review: number; group: number } }>({
    queryKey: ["task-counters"], queryFn: () => get("/tasks/counters"), enabled: canAccessPage(me, "/tasks"), refetchInterval: 60000,
  });
  // бейдж «Зголошення» головному: нові (не переглянуті) зголошення з панелі
  const { data: fbCounters } = useQuery<{ new: number; blocks: number }>({
    queryKey: ["feedback-counters"], queryFn: () => get("/feedback/admin/counters"), enabled: !!me.isMain, refetchInterval: 120000,
  });

  // `rail` = collapsed icon-only mode (labels appear on hover via the group/nav peer)
  const renderSidebar = (rail: boolean) => (
    <>
      <Brand rail={rail} />
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        {groups.map((group, gi) => (
          <div key={gi}>
            {group.title && (
              <div className={cn("mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400", rail && "hidden group-hover/nav:block")}>
                {t(group.title)}
              </div>
            )}
            <div className="space-y-0.5">
              {group.items.map(({ href, label, icon: Icon }) => {
                const active = isUnder(loc, href);
                return (
                  <Link key={href} href={href} onClick={() => setOpen(false)} title={rail ? t(label) : undefined}
                    className={cn(
                      "group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition",
                      active ? "bg-red-50 text-red-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
                    )}>
                    {active && <span className="absolute left-0 h-5 w-1 rounded-r-full bg-red-600" />}
                    <Icon className={cn("h-[18px] w-[18px] shrink-0 transition", active ? "text-red-600" : "text-slate-400 group-hover:text-slate-600")} />
                    <span className={cn("truncate", rail && "hidden group-hover/nav:inline")}>{t(label)}</span>
                    {href === "/feedback" && fbCounters && fbCounters.new > 0 && (
                      <span className={cn("ml-auto rounded-full px-1.5 text-[10px] font-semibold leading-4 text-white", fbCounters.blocks > 0 ? "bg-rose-600" : "bg-red-600", rail && "hidden group-hover/nav:inline")} title={t("нових зголошень")}>{fbCounters.new}</span>
                    )}
                    {href === "/tasks" && taskCounters && taskCounters.total > 0 && (
                      <>
                        <span className={cn("ml-auto flex shrink-0 items-center gap-1", rail && "hidden group-hover/nav:flex")}>
                          {taskCounters.fresh > 0 && <span className="rounded-full bg-red-600 px-1.5 text-[10px] font-semibold leading-4 text-white" title={t("нових")}>{taskCounters.fresh}</span>}
                          <span className="rounded-full bg-slate-200 px-1.5 text-[10px] font-semibold leading-4 text-slate-600" title={taskCounters.byStatus
                            ? t("Усього відкритих моїх: {total}\nнові — {open}, в роботі — {work}, на перевірці — {review}, групові й зустрічі — {group}", { total: taskCounters.total, open: taskCounters.byStatus.open, work: taskCounters.byStatus.in_progress, review: taskCounters.byStatus.review, group: taskCounters.byStatus.group })
                            : t("усього відкритих")}>{taskCounters.total}</span>
                        </span>
                        {/* згорнуте меню — лише червона крапка на іконці, коли є нові */}
                        {rail && taskCounters.fresh > 0 && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-600 group-hover/nav:hidden" />}
                      </>
                    )}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
      <div className="border-t border-slate-100 p-3">
        <div className="mb-2 flex items-center gap-2 px-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-red-500 to-red-700 text-sm font-semibold text-white shadow-sm">
            {me.name?.[0]?.toUpperCase() ?? "?"}
          </div>
          <div className={cn("min-w-0 leading-tight", rail && "hidden group-hover/nav:block")}>
            <div className="truncate text-sm font-medium text-slate-700">{me.name}{me.isMain && " 👑"}</div>
            <div className="text-[11px] text-slate-400">{t(me.roleLabel ?? "Користувач")}</div>
          </div>
        </div>
        <button onClick={logout} title={rail ? t("Вийти") : undefined} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-500 transition hover:bg-rose-50 hover:text-rose-600">
          <LogOut className="h-4 w-4 shrink-0" /> <span className={cn(rail && "hidden group-hover/nav:inline")}>{t("Вийти")}</span>
        </button>
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen">
      {/* desktop sidebar: when collapsed it's a slim rail that floats open (w-64) on hover */}
      <div className={cn("relative hidden shrink-0 md:block", collapsed ? "w-16" : "w-64")}>
        <aside className={cn(
          "group/nav fixed inset-y-0 left-0 z-[41] flex flex-col border-r border-slate-200 bg-white transition-[width] duration-200", // z-[41]: розкрите при наведенні меню — над закріпленими смугами сторінок (z-40, «Доступність»; зголошення #5, 01.11.2026)
          collapsed ? "w-16 hover:w-64 hover:shadow-xl" : "w-64",
        )}>
          {renderSidebar(collapsed)}
        </aside>
      </div>

      {/* mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={() => setOpen(false)} />
          <aside className="absolute left-0 top-0 flex h-full w-64 flex-col bg-white shadow-xl">{renderSidebar(false)}</aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* mobile header */}
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-slate-200 bg-white/80 px-4 py-3 shadow-[0_1px_3px_rgb(15_23_42/0.04)] backdrop-blur md:hidden">
          <button onClick={() => setOpen(!open)} className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100">
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
          <Logo className="h-7 w-7" />
          <span className="font-semibold text-slate-800">{t(titleFor(loc))}</span>
          <div className="ml-auto flex items-center gap-2"><GlobalSearch compact /><ThemeToggle /><LangToggle /><NotificationBell /></div>
        </header>
        {/* desktop top bar */}
        <header className="sticky top-0 z-30 hidden items-center gap-2 border-b border-slate-200 bg-white/80 px-8 py-2.5 shadow-[0_1px_3px_rgb(15_23_42/0.04)] backdrop-blur md:flex">
          <button onClick={toggleCollapsed} title={t("Згорнути меню")} className="-ml-2 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700">
            {collapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
          </button>
          <span className="text-sm font-semibold text-slate-700">{t(titleFor(loc))}</span>
          <div className="ml-auto flex items-center gap-2"><GlobalSearch />
            <button onClick={toggleWide} title={wide ? t("Звичайна ширина") : t("На всю ширину екрана")}
              className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 transition hover:text-slate-700">
              {wide ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
            <ThemeToggle /><LangToggle /><NotificationBell /></div>
        </header>
        <NewVersionBanner serverVersion={me.buildVersion} />
        {isReadOnly(me) && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-center text-xs font-medium text-amber-800 md:px-8">
            🔒 {t("Режим перегляду: ви бачите дані, але не можете вносити змін")}
          </div>
        )}
        <main className={cn("mx-auto w-full flex-1 p-4 md:p-8", wide ? "md:max-w-none" : "max-w-6xl")}>{children}</main>
      </div>
      <FeedbackWidget me={me} />
    </div>
  );
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-800">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}
