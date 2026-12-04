"use client";
import { useEffect } from "react";
import { useTheme } from "next-themes";

/** The browser bar's colour per theme (app/layout.tsx starts it light). */
const COLOR = { light: "#FFF8FD", dark: "#0F1015" } as const;

/**
 * Two jobs, no UI (04.12.2026):
 *  - A legacy or unknown stored theme ("system", from when the system's
 *    setting applied) is already PAINTED light before hydration (the
 *    provider's `value` map); here it is also STORED as "light", so every
 *    reader of `resolvedTheme` (the toggle, Stripe's and Turnstile's styling)
 *    agrees with the page instead of reading the system's setting. A saved
 *    "light" or "dark" is never touched, and nothing ever writes "dark".
 *  - The `theme-color` meta follows the theme the visitor chose.
 */
export function ThemeColorSync() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  useEffect(() => {
    if (theme !== undefined && theme !== "light" && theme !== "dark") setTheme("light");
  }, [theme, setTheme]);
  useEffect(() => {
    const color = resolvedTheme === "dark" ? COLOR.dark : COLOR.light;
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", color));
  }, [resolvedTheme]);
  return null;
}
