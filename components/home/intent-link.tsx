"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useRef, type ComponentProps } from "react";

/**
 * V4.02 — A VISITOR'S LINKS WARM ON INTENT, NOT ON SIGHT.
 *
 * next/link prefetches every link that scrolls into view. On the visitor's
 * front door that meant the tool tiles, the carousel and the before/after
 * captions all fetched their routes — the Miniaturka page among them, with the
 * account client and the tool's own modules — while the hero was still
 * loading on a phone. A visitor has not chosen anything yet, so their links
 * now wait for a sign of intent (pointer over, a finger down, keyboard focus)
 * and then warm the same route the viewport prefetch used to fetch; the tap
 * that follows is as quick as before, and nothing competes with the first
 * screen.
 *
 * Signed in (no provider above): exactly next/link with its default prefetch,
 * as before — /home is unchanged.
 */
const GuestIntent = createContext(false);

export function GuestIntentPrefetch({ children }: { children: React.ReactNode }) {
  return <GuestIntent.Provider value>{children}</GuestIntent.Provider>;
}

/** True under a visitor's page (see GuestIntentPrefetch). */
export function useGuestIntentPrefetch(): boolean {
  return useContext(GuestIntent);
}

/** Warm `href` once, on the first sign of intent. */
export function useIntentWarm(href: string, enabled: boolean) {
  const router = useRouter();
  const warmed = useRef(false);
  return useCallback(() => {
    if (!enabled || warmed.current || !href.startsWith("/")) return;
    warmed.current = true;
    try { router.prefetch(href); } catch { /* a failed warm-up only costs the tap its head start */ }
  }, [enabled, href, router]);
}

type LinkProps = ComponentProps<typeof Link>;

export function IntentLink({ href, prefetch, onPointerEnter, onTouchStart, onFocus, ...rest }: LinkProps) {
  const guest = useContext(GuestIntent);
  const target = typeof href === "string" ? href : "";
  const warm = useIntentWarm(target, guest && Boolean(target));
  if (!guest) return <Link href={href} prefetch={prefetch} onPointerEnter={onPointerEnter} onTouchStart={onTouchStart} onFocus={onFocus} {...rest} />;
  return (
    <Link
      href={href}
      prefetch={false}
      onPointerEnter={(e) => { onPointerEnter?.(e); warm(); }}
      onTouchStart={(e) => { onTouchStart?.(e); warm(); }}
      onFocus={(e) => { onFocus?.(e); warm(); }}
      {...rest}
    />
  );
}
