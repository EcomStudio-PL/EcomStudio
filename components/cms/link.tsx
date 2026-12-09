import Link from "next/link";
import type { ComponentProps } from "react";

/**
 * next/link for CMS content — with one difference (V4.02).
 *
 * A CMS button that points at /register or /login no longer navigates: the
 * auth dialog intercepts the click and opens in place
 * (components/auth/auth-dialog-context.tsx). Prefetching those two routes
 * (server redirects to `/?auth=…`) in the viewport was a request for nothing,
 * so they are never prefetched. Every other link is next/link, unchanged.
 */
export function CmsLink({ prefetch, ...props }: ComponentProps<typeof Link>) {
  const href = typeof props.href === "string" ? props.href : "";
  const authRoute = /^\/(?:register|login)(?:[/?#]|$)/.test(href);
  return <Link {...props} prefetch={authRoute ? false : prefetch} />;
}
