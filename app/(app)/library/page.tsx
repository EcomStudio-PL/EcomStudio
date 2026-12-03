import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getDictionary } from "@/lib/i18n/server";
import { makeT } from "@/lib/i18n/t";
import { getCurrentWorkspace } from "@/lib/services/workspace";
import { listJobs } from "@/lib/services/generator";
import { countFavoriteAssets, listGalleryItems } from "@/lib/server/gallery";
import { LIBRARY_PAGE_DEFAULT } from "@/lib/gallery-page";
import { rpcSummary } from "@/lib/server/trial-watermark/rpc";
import { isTrialUuid } from "@/lib/server/trial-watermark/unlock";
import { assetAspect, aspectCss } from "@/lib/asset-ratio";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { AdminTable } from "@/components/ui/admin-table";
import { Badge } from "@/components/ui/badge";
import { LibraryBrowser } from "@/components/library/library-browser";
import { formatDate } from "@/lib/utils";

export const dynamic = "force-dynamic";

/** Page one at the default page size (25); the customer's own choice of
 *  10/25/50/100 is applied by the browser component, page by page. */
const FIRST_PAGE = LIBRARY_PAGE_DEFAULT;

const JOB_TONE = { queued: "neutral", processing: "info", completed: "success", failed: "danger", cancelled: "neutral" } as const;

/**
 * BIBLIOTEKA — everything the account has produced.
 *
 * THE FIRST PAGE IS RENDERED HERE, and only the first page. This route used to
 * read sixty generations with `listAssets`, sign every full-size original in
 * them in one call, and hand the lot to the client — several megabytes of
 * pictures before anything was on screen, on every single visit, whether or
 * not the customer scrolled past the first row.
 *
 * It now asks the SAME projection every other gallery in the product uses
 * (`listGalleryItems`) for one page (default 25 results) with a cursor, and the browser component
 * pages the rest in as they are needed. The projection signs the small
 * derivative beside each original, so a tile downloads ~50KB instead of the
 * full render.
 *
 * `?tab=tools` and `?tab=history` are unchanged — different data, different
 * shape, and both still reachable from the library's own filter sheet.
 *
 * `?unlock=<uuid>` is where the checkout comes back to after a plan bought
 * from the trial-watermark paywall (R17): the grid opens the unlock dialog
 * for that asset. Only the FORMAT is checked here; the dialog's own calls
 * judge whose asset it is and what state it is in.
 */
export default async function LibraryPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; unlock?: string | string[]; open?: string | string[] }>;
}) {
  const { tab: tabParam, unlock: unlockParam, open: openParam } = await searchParams;
  const tab = tabParam === "history" ? "history" : tabParam === "tools" ? "tools" : "assets";
  const supabase = await createClient();
  const { dict, locale } = await getDictionary();
  const t = makeT(dict);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const workspace = await getCurrentWorkspace(supabase, user.id);
  if (!workspace) redirect("/home");

  /* ── the shelves that are not the grid ───────────────────────────────── */

  if (tab === "history") {
    const jobs = await listJobs(supabase, workspace.id);
    return (
      <div>
        <PageHeader overline={t("nav.groups.assets")} title={t("library.history")} sub={t("library.sub")} />
        <BackToLibrary label={t("library.title")} />
        {jobs.length === 0 ? (
          <EmptyState title={t("history.emptyTitle")} body={t("history.emptyBody")} />
        ) : (
          <AdminTable
            headers={[t("history.product"), t("common.type"), t("common.status"), t("history.creditsCol"), t("common.date")]}
            empty={t("history.emptyBody")}
            rows={jobs.map((j) => [
              j.products?.name ?? "—",
              j.material_type ? t(`generator.mt.${j.material_type}`) : "—",
              <Badge key="s" tone={JOB_TONE[j.status as keyof typeof JOB_TONE] ?? "neutral"} dot>{t(`history.st.${j.status}`)}</Badge>,
              <span key="c" className="tabular-nums">{j.credits_charged}</span>,
              <span key="d" className="text-muted">{formatDate(j.created_at, locale)}</span>,
            ])}
          />
        )}
      </div>
    );
  }

  if (tab === "tools") {
    const { data: toolResults } = await supabase.from("tool_results")
      // `metadata` carries the width/height recorded when the result was
      // saved, so a tool output is shown at its own shape rather than boxed.
      .select("id, tool_slug, storage_path, created_at, metadata")
      .eq("workspace_id", workspace.id)
      .order("created_at", { ascending: false })
      .limit(60);
    const rows = toolResults ?? [];
    // Tool outputs have no derivative of their own; they are signed as they
    // always were, and there are at most sixty of them.
    const urlMap = new Map<string, string>();
    if (rows.length > 0) {
      const { data: signed } = await supabase.storage
        .from("generation-assets").createSignedUrls(rows.map((r) => r.storage_path), 3600);
      signed?.forEach((s) => { if (s.signedUrl && s.path) urlMap.set(s.path, s.signedUrl); });
    }
    return (
      <div>
        <PageHeader overline={t("nav.groups.assets")} title={t("library.toolResults")} sub={t("library.sub")} />
        <BackToLibrary label={t("library.title")} />
        {rows.length === 0 ? (
          <EmptyState title={t("library.emptyTitle")} body={t("library.emptyBody")} />
        ) : (
          <div className="grid gap-2 [&>*]:min-w-0" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(210px, 100%), 1fr))" }}>
            {rows.map((r) => {
              const url = urlMap.get(r.storage_path);
              // Results saved before the shape was recorded have no
              // dimensions; `object-contain` means they are letterboxed in a
              // square rather than cropped, which is the honest rendering of
              // "we do not know".
              const meta = (r.metadata ?? {}) as { width?: number; height?: number };
              return url ? (
                <a key={r.id} href={url} target="_blank" rel="noreferrer noopener"
                  className="panel panel-interactive block overflow-hidden rounded-xl">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt="" loading="lazy" decoding="async"
                    style={{ aspectRatio: aspectCss(assetAspect(meta)) }}
                    className="w-full bg-checker object-contain" />
                  <p className="truncate px-2 py-1.5 text-[11px] font-medium">{t(`tools.${r.tool_slug}.name`)}</p>
                </a>
              ) : null;
            })}
          </div>
        )}
      </div>
    );
  }

  /* ── the grid ────────────────────────────────────────────────────────── */

  // `assetType: "image"` is not decoration: the browser adopts this payload
  // verbatim as its default "Zdjęcia" shelf, so the server has to hand back
  // exactly what that shelf asks for — otherwise videos land on the photo
  // shelf on first paint and nothing ever corrects them.
  // The bulk button's count rides along: a failed read is 0 (no button),
  // never a guess.
  const [first, trial, favoriteCount] = await Promise.all([
    listGalleryItems(supabase, workspace.id, { limit: FIRST_PAGE, assetType: "image", library: true }),
    rpcSummary(supabase, workspace.id),
    // Ulubione V2: the counter beside „Tylko ulubione” — the whole shelf.
    countFavoriteAssets(supabase, workspace.id, "image"),
  ]);
  const trialLocked = trial.ok ? trial.data.locked : 0;
  const unlockRaw = Array.isArray(unlockParam) ? unlockParam[0] : unlockParam;
  const unlockAssetId = isTrialUuid(unlockRaw) ? unlockRaw.toLowerCase() : null;
  // `?open=<generation>` — a "ready" notification's link to its result.
  const openRaw = Array.isArray(openParam) ? openParam[0] : openParam;
  const openGenerationId = isTrialUuid(openRaw) ? openRaw.toLowerCase() : null;

  return (
    <div>
      {/*
        NO PAGE HEADER HERE, DELIBERATELY.

        The library is a workspace, not an article. An overline, a display
        headline and a line of prose above the grid pushed the first row of
        thumbnails a third of a screen down on a phone to tell the customer
        the name of the screen they had just tapped to open. The toolbar is
        the top of this page and the grid starts directly under it.

        The HEADING ITSELF STAYS, off-screen. A page with no h1 is a page a
        screen reader cannot announce and a document outline cannot place;
        the brief asked for it gone from VIEW, which is what `sr-only` does.
        The two side shelves (?tab=history, ?tab=tools) keep their visible
        header — they have no toolbar, so it is the only thing naming them.
      */}
      <h1 className="sr-only">{t("library.title")}</h1>
      <LibraryBrowser first={first} locale={locale} trialLocked={trialLocked} unlockAssetId={unlockAssetId}
        openGenerationId={openGenerationId} favoriteCount={favoriteCount} />
    </div>
  );
}

/** The two side shelves are pages of their own; this is the way back. */
function BackToLibrary({ label }: { label: string }) {
  return (
    <Link href="/library"
      className="mb-4 inline-flex h-9 items-center gap-1.5 rounded-xl border border-line bg-sunken/60 px-3 text-[12.5px] font-semibold text-muted transition-colors hover:text-ink">
      <ArrowLeft size={14} aria-hidden />
      {label}
    </Link>
  );
}
