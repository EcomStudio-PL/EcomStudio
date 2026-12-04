import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { Builder } from "@/components/admin/cms/builder";
import { ensureLaunchSectionAction } from "@/app/actions/public-pages";
import { getPage, listBlocks, listPages, listSectionTemplates } from "@/lib/services/cms";
import { prelaunchCampaignPanelAction } from "@/app/actions/prelaunch-admin";
import { PrelaunchCampaign } from "@/components/admin/prelaunch-campaign";
import { IceEditButton } from "@/components/admin/cms/visual-editor";
import { getDictionary } from "@/lib/i18n/server";
import { makeT } from "@/lib/i18n/t";

/**
 * THE BUILDER, for one page.
 *
 * Everything the editor needs is fetched here in two queries and handed over
 * as data — the client component never talks to the database directly, which
 * is what keeps RLS the only thing deciding who may edit what.
 */
export default async function AdminWwwPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();

  const page = await getPage(supabase, slug);
  if (!page) notFound();

  // The launch page is one section; the first time it is opened that section
  // is created from the copy that already existed, so consolidating the old
  // editors never shows an admin an empty form where their text used to be.
  if (page.kind === "launch") await ensureLaunchSectionAction(page.id);

  const [blocks, templates, pages, campaign] = await Promise.all([
    listBlocks(supabase, page.id),
    listSectionTemplates(supabase),
    // Only what the CTA picker needs: a name, an address and whether it is
    // live yet. The builder never receives other pages' content.
    listPages(supabase),
    // The launch page's FIGURES (date, credits, approvals) are not copy: they
    // live in the private campaign row and are edited in their own panel,
    // above the builder that edits the words. Any other page has none.
    page.kind === "launch" ? prelaunchCampaignPanelAction() : Promise.resolve(null),
  ]);

  // THE `app` PAGE ("Start — produkt") renders the customer's Start
  // (04.12.2026): its content is edited where /home's is — one door, said
  // plainly here instead of an empty builder that changes nothing.
  const t = page.kind === "app" ? makeT((await getDictionary()).dict) : null;

  return (
    <>
      {campaign && <PrelaunchCampaign panel={campaign} />}
      {t && (
        <div role="note" className="panel mb-4 flex flex-col gap-3 rounded-2xl px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between" data-cms-app-page>
          <div className="min-w-0">
            <p className="text-sm font-semibold">{t("cms.appPage.title")}</p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{t("cms.appPage.body")}</p>
          </div>
          <IceEditButton path="/home" className="shrink-0 self-start sm:self-center" />
        </div>
      )}
      <Builder page={page} blocks={blocks} templates={templates}
        pages={pages.map((p) => ({ slug: p.slug, title: p.title, status: p.status, kind: p.kind }))}
        previewPath={`/podglad/${page.slug}`} />
    </>
  );
}
