import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getDictionary } from "@/lib/i18n/server";
import { makeT } from "@/lib/i18n/t";
import { getCurrentWorkspace } from "@/lib/services/workspace";
import { getWallet, getTransactions } from "@/lib/services/credits";
import { startOfWarsawMonth } from "@/lib/timezone";
import { PageHeader } from "@/components/ui/page-header";
import { SectionHeader } from "@/components/ui/section-header";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Diamond } from "@/components/layout/credits-control";
import { creditLevel, CREDIT_METER_CLASS, CREDIT_REFERENCE } from "@/lib/credit-level";
import { formatCredits, formatDate } from "@/lib/utils";
import { cn } from "@/lib/utils";
import { paymentsEnabled } from "@/lib/stripe/config";
import { CheckoutNotice } from "@/components/plan/checkout-notice";
import { BillingPortalButton } from "@/components/plan/billing-portal-button";

export const dynamic = "force-dynamic";

export default async function CreditsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Stripe sends the customer back here with ?checkout=success|cancelled. It
  // is a HINT for the copy and nothing else — see components/plan/checkout-notice.
  const params = await searchParams;
  const checkout = params.checkout === "success" ? "success"
    : params.checkout === "cancelled" ? "cancelled" : null;
  const supabase = await createClient();
  const { dict, locale } = await getDictionary();
  const t = makeT(dict);
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const workspace = await getCurrentWorkspace(supabase, user.id);
  if (!workspace) redirect("/home");
  const wallet = await getWallet(supabase, workspace.id);
  const txs = wallet ? await getTransactions(supabase, wallet.id) : [];
  const monthStart = startOfWarsawMonth();
  const usedThisMonth = txs
    .filter((tx) => tx.amount < 0 && new Date(tx.created_at) >= monthStart)
    .reduce((s, tx) => s + Math.abs(tx.amount), 0);
  const byType = txs.reduce<Record<string, number>>((acc, tx) => {
    if (tx.amount < 0) acc[tx.type] = (acc[tx.type] ?? 0) + Math.abs(tx.amount);
    return acc;
  }, {});

  const balance = wallet?.balance ?? 0;
  const level = creditLevel(balance);
  return (
    <div>
      <PageHeader overline={t("nav.groups.account")} title={t("credits.title")} sub={t("credits.sub")} />
      {checkout && <CheckoutNotice status={checkout} />}

      {/* BALANCE — one wide panel with the meter, then the two usage facts. */}
      <div className="grid gap-3.5 [&>*]:min-w-0 lg:grid-cols-[1.6fr_1fr_1fr]">
        <Card className="relative overflow-hidden p-5 sm:p-6">
          <span aria-hidden className="pointer-events-none absolute inset-0"
            style={{ background: "radial-gradient(24rem 12rem at 8% -20%, rgb(var(--accent) / 0.20), transparent 70%)" }} />
          <p className="overline relative">{t("credits.balance")}</p>
          <p className="metric relative mt-2 text-[clamp(2.1rem,1.4rem+1.6vw,3rem)] leading-none text-accent">
            {formatCredits(balance)}
          </p>
          <span className="relative mt-4 block h-[5px] w-full max-w-md overflow-hidden rounded-full bg-[rgb(var(--ink)/0.12)]">
            <span className={cn("block h-full rounded-full transition-[width] duration-300", CREDIT_METER_CLASS[level])}
              style={{ width: `${Math.max(4, Math.min(1, balance / CREDIT_REFERENCE) * 100)}%` }} />
          </span>
        </Card>
        <Card className="px-5 py-4">
          <p className="overline">{t("credits.usedThisMonth")}</p>
          <p className="metric mt-2 text-[1.6rem] leading-none">{formatCredits(usedThisMonth)}</p>
        </Card>
        <Card className="px-5 py-4">
          <p className="overline">{t("credits.usageBreakdown")}</p>
          {Object.keys(byType).length === 0 ? (
            <p className="mt-2 text-sm text-muted">—</p>
          ) : (
            <ul className="mt-2 space-y-1 text-sm">
              {Object.entries(byType).map(([type, amount]) => (
                <li key={type} className="flex justify-between gap-2">
                  <span className="truncate text-muted">{t(`credits.tt.${type}`)}</span>
                  <span className="shrink-0 font-medium tabular-nums">{formatCredits(amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* The packs themselves live on the pricing page now, next to the plans
          and the custom-amount slider — one place where every price is stated,
          rather than a second grid here that has to be kept in step. This is
          the WALLET: what you have, what you spent, and the way to get more. */}
      <section className="mt-7">
        <SectionHeader overline={t("nav.groups.account")} title={t("packs.title")} sub={t("packs.sub")} className="mb-4" />
        <Card className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:gap-4">
          <span aria-hidden
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft/60 text-accent">
            <Diamond size={17} />
          </span>
          <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-muted">{t("packs.onPricing")}</p>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Link href="/plan"
              className="cta inline-flex h-10 items-center justify-center gap-2 rounded-xl px-4 text-[13.5px] font-semibold">
              {t("packs.topUpTitle")}
              <ArrowRight size={15} aria-hidden />
            </Link>
            {/* Stripe's own screen, and only once this deployment can charge
                at all — a portal button on a site with no Stripe key opens
                nothing. */}
            {paymentsEnabled() && <BillingPortalButton />}
          </div>
        </Card>
      </section>

      <Card className="mt-7">
        <CardHeader title={t("credits.historyTitle")} />
        {txs.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-muted">{t("credits.emptyTitle")}</p>
        ) : (
          <ul className="divide-y divide-line">
            {txs.map((tx) => (
              <li key={tx.id} className="flex items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{t(`credits.tt.${tx.type}`)}</p>
                  <p className="truncate text-xs text-muted">
                    {tx.description ?? ""} · {formatDate(tx.created_at, locale)}
                  </p>
                </div>
                <Badge tone={tx.amount >= 0 ? "success" : "danger"}>
                  {tx.amount >= 0 ? "+" : ""}{tx.amount}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
