"use server";
import { createClient } from "@/lib/supabase/server";
import {
  getRegistrationConfig, REGISTRATION_DEFAULTS, type RegistrationConfig,
} from "@/lib/server/registration-config";

export type RegistrationFormConfig = {
  /** The PUBLIC Turnstile site key. Empty unless the admin saved BOTH halves,
   *  so a half-configured captcha never demands a token the server cannot
   *  verify — the form simply renders without the widget. */
  captchaSiteKey: string;
  fields: RegistrationConfig;
  /** 0195 (05.12.2026): nothing is granted at signup any more. This is the
   *  welcome survey bonus (app_settings.welcome_bonus — the admin config, the
   *  same row claim_welcome_bonus freezes on the offer), shown as "after
   *  verification and a short survey". 0 when the bonus is off or unreadable. */
  signupCredits: number;
};

/**
 * What the registration form needs and the browser cannot know, fetched when
 * the auth dialog first opens its register mode.
 *
 * The same two values /register's server shell has always read — this is the
 * lazy door to them, not a second source. Nothing secret crosses: the site key
 * is public by definition and the field config is what the form renders.
 * A failed read degrades to "no captcha, default fields", exactly as the page
 * does, rather than blocking signup.
 */
export async function registrationFormConfig(): Promise<RegistrationFormConfig> {
  try {
    const supabase = await createClient();
    const [{ data }, registration, credits] = await Promise.all([
      supabase.rpc("captcha_site_key"),
      getRegistrationConfig(supabase),
      // Publicly readable settings row (RLS settings_select_public); the
      // get_welcome_credits() RPC is not executable by anon/authenticated.
      supabase.from("app_settings").select("value").eq("key", "welcome_bonus").maybeSingle(),
    ]);
    const bonus = (credits.data?.value ?? null) as { active?: unknown; amount?: unknown } | null;
    const granted = !credits.error && bonus?.active === true ? Number(bonus.amount) : 0;
    return {
      captchaSiteKey: data ?? "",
      fields: registration.signup,
      // A number we could not read is not shown at all — better a sentence
      // without a figure than a figure that is wrong.
      signupCredits: Number.isFinite(granted) && granted > 0 ? Math.floor(granted) : 0,
    };
  } catch {
    // No captcha rather than no signup: the server action still enforces
    // everything on submit, so the worst case here is a form the admin
    // configured slightly differently, not an unguarded registration.
    return { captchaSiteKey: "", fields: REGISTRATION_DEFAULTS.signup, signupCredits: 0 };
  }
}
