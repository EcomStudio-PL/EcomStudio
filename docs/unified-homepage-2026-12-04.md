# Unified homepage — 04.12.2026

One front door for visitors and customers, one banner editor, public tool browsing.

## What changed

- **"/" (the CMS `app` page „Start — produkt”, `is_homepage`) and /start render the customer's Start.**
  - They use the SAME `SellerHomeView` as /home, with the same `home_layout`, `global/sellerHome`, `homeMedia.*` and tool-card slots.
  - The visitor gets it inside the app's `GuestShell`: the same top bar with „Zaloguj się” / „Załóż konto”, the phone dock and a footer.
  - Files: `components/seller-home/public-home.tsx`, `app/page.tsx`, `app/[slug]/page.tsx`.
  - `ProductSurface` / `ProductHome` are no longer rendered by any route. They were left in place, not deleted.
- **A signed-in customer at "/" (or /start) is sent to /home (307).** /home is the same page with their account in it.
  - An admin previewing as a guest („Podgląd jako gość” cookie, or `?preview=`) sees the visitor's page with the preview strip.
- **The loader is split** (`lib/server/seller-home.ts`).
  - `loadHomeCatalogue` covers the tools' states and prices, the layout and the slots. /home and "/" share it.
  - `loadSellerHome` adds the account (wallet, plan offer, interests, channel question, campaigns), as before.
  - `loadPublicSellerHome` reads no account. It uses the server's guest reader (0157) for model and price reads, no admin pass and no edit mode. A failed read renders the layout with nothing offered, never an error page.
- **Visitor behaviour in the shared view.**
  - The upload tile never checks a balance or opens the no-credits dialog. The photo is handed to the tool's own screen, which keeps it in the browser (Public Tools) and asks for an account on Generate.
  - „Powiadom mnie” opens the existing sign-up dialog (`next=/home`), with no server call.
  - The channel question and the no-credits dialog are never mounted for a visitor.
- **Migration 0190**: `grant execute on function home_layout_published() to anon`.
  - A visitor now reads the published layout the admin arranged. Before, they got the default arrangement.
  - The table RLS is unchanged (admins only), and there is no new write path.
- **Visual editor.**
  - The /home entry is now „Strona główna / Pulpit” — „Wspólna zawartość strony publicznej i pulpitu klienta” (PL/EN/DE).
  - The `app` page in Strony WWW shows a note with „Edytuj wizualnie” that opens the same editor, instead of an empty block builder that changed nothing.

## Why banners could not be swapped

"/" rendered the older `ProductSurface → ProductHome`, which paints different slots from /home. The visual editor skips `kind = 'app'` CMS pages, and its „Strona startowa” entry edits /home (`homeMedia.*`) only.

So every banner an admin replaced landed on /home and never on the public "/", and "/" itself offered nothing to edit. Now "/" renders /home's view, so one replacement updates both. Slots go through `MEDIA_SLOT_TAG`, the layout is uncached and "/" is dynamic, so no deploy is needed.

## Not changed

GrovShot and every generator, prompts, models, Product Lock, pricing V3, plans, Stripe, credits, the library, regeneration, FeedbackCTA, the GrovNews blog and the signup bonus are untouched. The `public_tools` flag was already ON on PROD. No setting was changed.

## Rollback

- Code: revert the merge commit.
- DB (optional; harmless to keep): `revoke execute on function public.home_layout_published() from anon;`. Visitors then get the default layout.
