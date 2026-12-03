import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import localFont from "next/font/local";
import { requireUser } from "@/lib/auth";
import {
  canAccessAppSection,
  isClientPaymentsAccount,
  type AppSection,
} from "@/lib/authorization";
import { getSettingsSummary } from "@/server/settings";
import { SidebarNav, type NavItem } from "@/components/layout/sidebar-nav";
import { Topbar } from "@/components/layout/topbar";
import { AssistantLauncher } from "@/components/assistant/assistant-launcher";
import {
  ThemeProvider,
  type Theme,
} from "@/components/theme/theme-provider";
import { ThemeScript } from "@/components/theme/theme-script";
import { ToastProvider } from "@/components/ui/toast-provider";

const geistMono = localFont({
  variable: "--font-geist-mono",
  display: "swap",
  preload: false,
  src: [
    {
      path: "../fonts/geist-mono/GeistMono-400.ttf",
      weight: "400",
      style: "normal",
    },
    {
      path: "../fonts/geist-mono/GeistMono-500.ttf",
      weight: "500",
      style: "normal",
    },
  ],
});

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Espace administrateur — Application de facturation",
};

const FULL_APP_NAV_ITEMS: NavItem[] = [
  {
    label: "Tableau de bord",
    href: "/tableau-de-bord",
    icon: "dashboard",
  },
  {
    label: "Devis",
    href: "/devis",
    icon: "quotes",
  },
  {
    label: "Factures",
    href: "/factures",
    icon: "invoices",
  },
  {
    label: "Produits",
    href: "/produits",
    icon: "products",
  },
  {
    label: "Site web",
    href: "/site-web",
    icon: "website",
    children: [
      { label: "Vue d’ensemble", href: "/site-web" },
      { label: "Blogs", href: "/site-web/blogs" },
      { label: "Commandes", href: "/site-web/commandes" },
      { label: "Demandes de devis", href: "/site-web/demandes-de-devis" },
      { label: "Messages de contact", href: "/site-web/messages-contact" },
      { label: "Avis du site", href: "/site-web/avis" },
      { label: "Avis produits", href: "/site-web/avis-produits" },
      {
        label: "Personnalisation avancée",
        href: "/site-web/personnalisation-avancee",
      },
    ],
  },
  {
    label: "Produits Digitaux",
    href: "/produits-digitaux",
    icon: "digital",
    children: [
      { label: "Vue d’ensemble", href: "/produits-digitaux" },
      { label: "Kaspersky", href: "/produits-digitaux/kaspersky" },
      { label: "Codes d’activation", href: "/produits-digitaux/kaspersky/codes" },
      { label: "Générer une licence", href: "/produits-digitaux/kaspersky/generer" },
      { label: "Historique", href: "/produits-digitaux/kaspersky/licences" },
      { label: "Windows 11 Pro", href: "/produits-digitaux/windows" },
      { label: "Codes Windows", href: "/produits-digitaux/windows/codes" },
      { label: "Générer (Windows)", href: "/produits-digitaux/windows/generer" },
      { label: "Historique Windows", href: "/produits-digitaux/windows/licences" },
      { label: "IDM", href: "/produits-digitaux/idm" },
      { label: "Codes IDM", href: "/produits-digitaux/idm/codes" },
      { label: "Générer (IDM)", href: "/produits-digitaux/idm/generer" },
      { label: "Historique IDM", href: "/produits-digitaux/idm/licences" },
      { label: "Office Pro Plus 2021", href: "/produits-digitaux/office" },
      { label: "Codes Office", href: "/produits-digitaux/office/codes" },
      { label: "Générer (Office)", href: "/produits-digitaux/office/generer" },
      { label: "Historique Office", href: "/produits-digitaux/office/licences" },
    ],
  },
  {
    label: "Clients",
    href: "/clients",
    icon: "clients",
  },
  {
    label: "Messagerie",
    href: "/messagerie",
    icon: "mail",
    children: [
      { label: "Reçus", href: "/messagerie/recus" },
      { label: "Envoyés", href: "/messagerie/envoyes" },
      { label: "Planifiés", href: "/messagerie/planifies" },
      { label: "Automatisations", href: "/messagerie/automatisations" },
      { label: "Brouillons", href: "/messagerie/brouillons" },
      { label: "Spam", href: "/messagerie/spam" },
      { label: "Corbeille", href: "/messagerie/corbeille" },
      { label: "Nouveau message", href: "/messagerie/nouveau-message" },
      { label: "Paramètres", href: "/messagerie/parametres" },
    ],
  },
  {
    label: "Assistant AI",
    href: "/assistant",
    icon: "assistant",
  },
  {
    label: "Paramètres",
    href: "/parametres",
    icon: "settings",
  },
];

const CLIENT_PAYMENTS_NAV_ITEMS: NavItem[] = [
  {
    label: "Tableau de bord",
    href: "/tableau-de-bord",
    icon: "dashboard",
  },
  {
    label: "Clients",
    href: "/clients",
    icon: "clients",
  },
  {
    label: "Services",
    href: "/services",
    icon: "products",
  },
  {
    label: "Paiements",
    href: "/paiements",
    icon: "invoices",
  },
  {
    label: "Collaborateurs du compte",
    href: "/collaborateurs",
    icon: "clients",
  },
  {
    label: "Paramètres",
    href: "/parametres",
    icon: "settings",
  },
];

const NAV_ITEM_SECTIONS: Record<string, AppSection> = {
  "/tableau-de-bord": "dashboard",
  "/services": "services",
  "/paiements": "payments",
  "/collaborateurs": "collaborators",
  "/devis": "quotes",
  "/factures": "invoices",
  "/produits": "products",
  "/site-web": "website",
  "/produits-digitaux": "digitalProducts",
  "/clients": "clients",
  "/messagerie": "messaging",
  "/assistant": "assistant",
  "/parametres": "settings",
};

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const themeCookie = cookieStore.get("theme")?.value;
  const isTheme = (value: string | undefined): value is Theme =>
    value === "light" || value === "dark" || value === "system";
  const initialTheme: Theme = isTheme(themeCookie) ? themeCookie : "system";
  const user = await requireUser();
  const tenantId = user.activeTenantId ?? user.tenantId ?? user.id;
  const navSource = isClientPaymentsAccount(user)
    ? CLIENT_PAYMENTS_NAV_ITEMS
    : FULL_APP_NAV_ITEMS;
  const navItems = navSource.filter((item) =>
    canAccessAppSection(
      user,
      NAV_ITEM_SECTIONS[item.href] ?? "dashboard",
    ),
  );
  const settings = await getSettingsSummary(tenantId);
  const workspaceLabel = isClientPaymentsAccount(user)
    ? "Espace paiements clients"
    : "Espace d'administration";

  return (
    <ThemeProvider initialTheme={initialTheme}>
      <ToastProvider>
        <ThemeScript nonce={nonce} />
        <div className={`${geistMono.variable} min-h-screen bg-zinc-100 transition-colors dark:bg-zinc-950 lg:h-screen lg:overflow-hidden`}>
          <div className="flex min-h-screen min-w-0 lg:h-full">
            <SidebarNav items={navItems} />
            <div className="flex min-h-screen min-w-0 flex-1 flex-col lg:h-full lg:min-h-0 lg:overflow-hidden">
              <Topbar
                items={navItems}
                companyName={settings.companyName}
                workspaceLabel={workspaceLabel}
                user={{ name: user.name, email: user.email }}
              />
              <main className="flex-1 min-w-0 px-4 py-6 sm:px-6 lg:min-h-0 lg:overflow-y-auto lg:px-8">
                <div className="mx-auto w-full max-w-7xl space-y-6 overflow-x-scroll min-w-0">
                  {children}
                </div>
                {canAccessAppSection(user, "assistant") ? (
                  <AssistantLauncher />
                ) : null}
              </main>
            </div>
          </div>
        </div>
      </ToastProvider>
    </ThemeProvider>
  );
}
