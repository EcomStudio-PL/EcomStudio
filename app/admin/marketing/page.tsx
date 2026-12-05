import { getDictionary } from "@/lib/i18n/server";
import { makeT } from "@/lib/i18n/t";
import { PageHeader } from "@/components/ui/page-header";
import { MetaIntegration } from "@/components/admin/meta-integration";
import { metaPanelAction } from "@/app/actions/meta-admin";

export const dynamic = "force-dynamic";

/**
 * INTEGRACJE MARKETINGOWE — Meta Ads (Pixel & Conversions API), 05.12.2026.
 * The admin layout above gates on role; every action re-checks it, and the
 * token never reaches this page (only "configured" + its last four).
 */
export default async function AdminMarketingIntegrations() {
  const { dict } = await getDictionary();
  const t = makeT(dict);
  const panel = await metaPanelAction();
  return (
    <div>
      <PageHeader
        overline={t("admin.navGroups.marketing")}
        title={t("admin.nav.marketingIntegrations")}
        sub={t("admin.meta.cardSub")}
      />
      {panel ? <MetaIntegration panel={panel} /> : <p className="text-sm text-muted">{t("common.error")}</p>}
    </div>
  );
}
