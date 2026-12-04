import { createClient } from "@/lib/supabase/server";
import { getDictionary, getScopedDictionary } from "@/lib/i18n/server";
import { I18nScope } from "@/lib/i18n/provider";
import { makeT } from "@/lib/i18n/t";
import { loadPublicSellerHome } from "@/lib/server/seller-home";
import { guestReadClient } from "@/lib/server/public-tools";
import { GuestShell } from "@/components/public-tools/guest-shell";
import { SellerHomeView } from "./seller-home";

/**
 * THE PUBLIC FRONT DOOR (04.12.2026) — "/" when the CMS `app` page is the
 * homepage, and /start. It IS the customer's Start: the same SellerHomeView,
 * the same stored layout (home_layout), the same section media (global /
 * sellerHome, homeMedia.*) and tool-card slots — one page edited once in
 * Admin → Strony WWW → Edytor wizualny → „Strona główna / Pulpit”, so a
 * banner swapped there changes "/" and /home together, with no deploy.
 *
 * Around it, the app's guest shell (Public Tools): the same top bar with
 * „Zaloguj się” / „Załóż konto” in place of a wallet, an avatar and a bell,
 * the phone's dock, a footer. Nothing of an account is read or shown
 * (loadPublicSellerHome). `preview` is an admin's „Podgląd jako gość”: the
 * admin's session exists and is not used.
 *
 * Replaces components/home/product-surface.tsx (the older ProductHome) for
 * the `app` page; that file is no longer rendered by any route.
 */
export async function PublicSellerHome({ preview = false }: { preview?: boolean }) {
  const supabase = await createClient();
  const [{ dict, locale }, { dict: appDict }, data] = await Promise.all([
    getDictionary(),
    // The app's namespaces (the bar, the dock, the tiles' client parts) on a
    // public route, scoped to this subtree — once: GuestShell is told not to
    // add its own copy. scripts/i18n-scope-tests.ts lists this file as an
    // app-scoped surface.
    getScopedDictionary("app"),
    loadPublicSellerHome(supabase, guestReadClient()),
  ]);
  const t = makeT(dict);
  return (
    <I18nScope dict={appDict}>
      <GuestShell preview={preview} scoped={false}>
        <SellerHomeView data={data} t={t} locale={locale} />
      </GuestShell>
    </I18nScope>
  );
}
