import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard, Package, Sparkles, PenLine, Images, History as HistoryIcon,
  Coins, Landmark, Rocket, LifeBuoy, Settings, Shield, Users, Building2, Cpu, Wrench,
  ScrollText, SlidersHorizontal, Wand2, BarChart3, Layers, Globe,
  FolderOpen, Lightbulb, MessageSquare, Mail, Send,
  Gift, DoorOpen, ClipboardList, Megaphone,
} from "lucide-react";

/** Single source of truth for app navigation. Client drawer, desktop
 *  sidebars, admin drawer and both bottom bars all render from this config,
 *  so future modules (video, marketplace, CRM, messaging) are added here
 *  once — filtered by role where needed, not re-declared per component. */

export type NavItem = {
  href: string;
  key: string;
  icon: LucideIcon;
  /** Short label key for the mobile bottom bar, where one line must fit. */
  shortKey?: string;
  /** Former names (keys under `admin.nav`) the search still answers to — a
   *  screen merged into this one stays findable by what it used to be called. */
  aliasKeys?: readonly string[];
};
export type NavGroup = { key: string; items: readonly NavItem[] };

export const CLIENT_NAV: readonly NavGroup[] = [
  { key: "overview", items: [
    { href: "/home", key: "dashboard", icon: LayoutDashboard },
  ]},
  { key: "work", items: [
    { href: "/generator", key: "generator", icon: Sparkles },
    { href: "/prompts", key: "prompts", icon: PenLine },
    { href: "/tools", key: "tools", icon: Wrench },
    { href: "/inspirations", key: "inspirations", icon: Lightbulb },
    { href: "/library", key: "library", icon: Images },
    { href: "/library?tab=history", key: "history", icon: HistoryIcon },
  ]},
  { key: "account", items: [
    { href: "/plan", key: "plan", icon: Rocket },
    { href: "/credits", key: "credits", icon: Coins },
    { href: "/settings", key: "settings", icon: Settings },
  ]},
] as const;

/** Bottom bar: Pulpit · Prompty · AI Studio · Biblioteka (+ "Więcej" opens
 *  the drawer). Products stay reachable via the drawer/search — the primary
 *  flow starts at Prompty or AI Studio, no prior product required. */
export const CLIENT_BOTTOM: readonly NavItem[] = [
  { href: "/dashboard", key: "dashboard", icon: LayoutDashboard },
  { href: "/prompts", key: "prompts", icon: PenLine, shortKey: "promptsShort" },
  { href: "/generator", key: "generator", icon: Sparkles },
  { href: "/library", key: "library", icon: Images },
] as const;

/**
 * ADMIN MENU — six groups, named after the job rather than the table.
 *
 * The previous menu had eight groups and thirty entries, four of which
 * ("Poczta", "Powiadomienia", "E-mail", "Szablony wiadomości", "Integracje")
 * were one job split across two of them, and two of which — Workspaces and
 * Produkty — were read-only lists of rows an operator never acts on from here.
 * The tables stay; the menu entries do not, and both routes redirect.
 *
 * Everything raw or rarely touched sits at the bottom of SYSTEM behind
 * "Zaawansowane", so the daily surface is short enough to read at a glance.
 */
export const ADMIN_NAV: readonly NavGroup[] = [
  { key: "overview", items: [
    { href: "/admin", key: "dashboard", icon: LayoutDashboard },
    { href: "/admin/analytics", key: "analytics", icon: BarChart3 },
  ]},
  // Who the customers are and everything said to them, in one group: the CRM,
  // the one communication module, and the support desk.
  { key: "clients", items: [
    { href: "/admin/users", key: "users", icon: Users },
    { href: "/admin/communication", key: "comm", icon: Mail },
    { href: "/admin/support", key: "support", icon: MessageSquare },
  ]},
  { key: "finance", items: [
    { href: "/admin/finance", key: "financeView", icon: Landmark },
    { href: "/admin/credits", key: "credits", icon: Coins },
    { href: "/admin/plans", key: "plans", icon: Rocket },
    { href: "/admin/services", key: "services", icon: Layers },
  ]},
  // What the product generates and everything that decides how — in TWO
  // entries, not eight: what each tool does, and what it all runs on and
  // costs. Modele AI, Dostawcy AI, AI Engine, Silnik ujęć, Szablony promptów
  // and Image Tools were six menu entries for parts of those two jobs; they
  // are tabs and sub-pages now, and every old route redirects (see
  // docs/ai-control-center.md). Generacje stays: it is the output log, not
  // configuration.
  { key: "ai", items: [
    // "Dostępność funkcji" lives here now; its old name still finds it.
    { href: "/admin/ai", key: "aiTools", icon: Sparkles, aliasKeys: ["features"] },
    { href: "/admin/ai/modele", key: "aiModels", icon: Cpu },
    { href: "/admin/generations", key: "generations", icon: Wand2 },
  ]},
  // The public website, in the three places an operator actually goes: the
  // list of pages, the header/footer shared by all of them, and the media
  // every one of them draws from. Everything else about a page — its sections,
  // its SEO, its history — is inside the page, where it belongs.
  { key: "marketing", items: [
    { href: "/admin/www", key: "www", icon: Globe },
    { href: "/admin/www/sekcje-globalne", key: "globalSections", icon: Layers },
    // NEWSLETTER IS NOT POCZTA, and it is deliberately not in the "clients"
    // group next to it. Poczta is the inbox and the messages the app sends
    // because something happened; this is campaigns written to a list. They
    // share a transport and nothing else — putting them side by side is how
    // an operator ends up sending a campaign from the mailbox screen.
    { href: "/admin/newsletter", key: "newsletter", icon: Send },
    { href: "/admin/media", key: "media", icon: FolderOpen },
    // "Lista oczekujących" stood here. It was a second contact list with its
    // own screen, its own counters and its own idea of who the customers are,
    // and it has been folded into the Newsletter: the launch page still writes
    // waitlist_subscribers, but every signup is now also a newsletter contact
    // with source = LP Powitalna (migration 0097). One list, one place to read
    // it. /admin/waitlist redirects to that list, pre-filtered.
    { href: "/admin/inspirations", key: "inspirations", icon: Lightbulb },
    // Meta Pixel & Conversions API (05.12.2026, 0194) — off until an admin configures it.
    { href: "/admin/marketing", key: "marketingIntegrations", icon: Megaphone },
  ]},
  { key: "system", items: [
    { href: "/admin/settings/access", key: "access", icon: DoorOpen },
    // "Dostępność funkcji" stood here. Status and visibility are now edited on
    // the same row as each tool's model and credits — AI i generowanie →
    // Narzędzia i silniki — and /admin/settings/features redirects there. The
    // table and its actions are unchanged; only the screen moved.
    { href: "/admin/settings/security", key: "loginSecurity", icon: Shield },
    { href: "/admin/settings/onboarding", key: "onboarding", icon: Gift },
    // Reachable at last: this page has existed and worked since 0055, and no
    // menu anywhere linked to it.
    { href: "/admin/settings/registration", key: "registration", icon: ClipboardList },
    { href: "/admin/logs", key: "logs", icon: ScrollText },
    { href: "/admin/system", key: "advanced", icon: SlidersHorizontal },
  ]},
] as const;

/** Four admin destinations for the dock; everything else lives behind
 *  "More", which opens the admin drawer. Labels are the short forms so a
 *  five-slot dock never squeezes them. */
export const ADMIN_BOTTOM: readonly NavItem[] = [
  { href: "/admin", key: "dashboard", icon: LayoutDashboard },
  { href: "/admin/users", key: "users", shortKey: "usersShort", icon: Users },
  { href: "/admin/generations", key: "generations", shortKey: "generationsShort", icon: Wand2 },
  { href: "/admin/credits", key: "credits", icon: Coins },
] as const;

export const ADMIN_ICON = Shield;
