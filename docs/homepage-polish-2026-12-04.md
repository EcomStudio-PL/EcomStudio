# Homepage polish — CTA links, visual editor, light theme, tablet banners (04.12.2026)

Scope: the shared homepage (`SellerHomeView`, "/" for guests and /home for customers). There is no redesign. Section order, media, visibility and order settings are unchanged, except for the bindings listed below.

Not touched: AI engines, models, prompts, Product Lock, Exact References, Pricing V3, Stripe, credits, library, regeneration, GrovNews, FeedbackCTA and admin permissions.

## 1. Tool IDs

| Name | Item | Route |
|---|---|---|
| Packshot | `retouch` | `/narzedzia/packshot` |
| GrovShot | `generator` | `/prompts` |
| Miniaturka | `ecommerce.thumbnail` | `/k/ecommerce/thumbnail` |

Notes:
- `ecommerce.packshot` is a historical item. The editor shows it as „historyczne”.
- `ecommerce.set` is Zestaw.
- **`/generator` is Własny prompt (`custom`), not GrovShot.** GrovShot lives at `/prompts`. Banner 2 („Własny prompt”) correctly links to `/generator`.

## 2. Bindings before and after

| Place | Before | After |
|---|---|---|
| Before/after ba-1 | `ecommerce.thumbnail` | unchanged |
| Before/after ba-2 | `retouch` | unchanged |
| Before/after ba-3 „Packshot” | `ecommerce.context` (hidden → tile not drawn) | `retouch` |
| Before/after ba-4 „Miniaturka” | `ecommerce.packshot` (historical, hidden → not drawn) | `ecommerce.thumbnail` |
| Before/after ba-5 | `generator` | unchanged |
| Before/after ba-6 „Packshot” | `white_bg` (hidden → not drawn) | `retouch` |
| Banner 3 (promo3) | `ecommerce.set` (hidden → banner not drawn) | `retouch`, CTA „Zrób packshot” / "Make a packshot" / "Packshot erstellen" |
| Showcase „Wypróbuj narzędzie” | `retouch` | `generator` (GrovShot, `/prompts`) |
| Banner 2 | `custom` (`/generator`) | unchanged |
| Miniaturki | `ecommerce.thumbnail` | unchanged |
| Sessions studio / outdoor | `generator` / `moda.street` | unchanged (section hidden on PROD) |

All 6 before/after tiles are now drawn for guests and customers.

Clicking a before/after image opens its tool. Dragging, the handle and a swipe never navigate (4 px slop). Ctrl/⌘/Shift-click opens a new tab. In „Edytuj stronę” a click edits instead of navigating.

## 3. Editing CTAs (admin)

Path: **Edytuj stronę → Układ strony → „Przyciski”**. The per-section „Przyciski” button opens the same view filtered to that section.

Each button can be edited as follows:
- **Text:** PL/EN/DE, up to 40 characters. An empty field uses the dictionary default.
- **Link:**
  - a **tool**: searchable list, current and historical items shown separately, each with its customer visibility;
  - or a **custom URL**: an internal path or `https://` only, so `javascript:`/`data:` are refused. A URL of a tool route is recognised as that tool.
- **„Widoczny dla klientów”:** hiding a button never hides its section.
- **Zapisz / Cofnij / Przywróć domyślny.**
- **Hidden tool:** if the target tool is hidden for customers, the editor warns „To narzędzie jest obecnie ukryte dla klientów. Przycisk nie będzie wyświetlany.” and the button is drawn dimmed in edit mode only.

Button IDs (stable): `promo1`, `promo2`, `promo3`, `showcase`, `thumbnails.head`, `thumbnails.gallery`, `sessions.studio`, `sessions.outdoor`.

Storage and safety:
- Buttons are stored in `home_layout.doc.ctas`, written through the existing `home_layout_write`, with history kept in `content_versions`.
- The server normalises and resolves every button: unknown IDs and bad URLs are dropped.
- There is no second editing system and no new anon write.

Before/after tiles can also get their own link: Element → „Link”.

## 4. Theme

- Light is the default and `enableSystem={false}`. The OS colour scheme has no effect.
- A stored `system` or invalid value reads as light and is rewritten to light (`ThemeColorSync`). Nothing writes dark on its own. A user's explicit dark choice is kept.
- `theme-color` meta follows the theme: `#FFF8FD` light, `#0F1015` dark.
- Ustawienia offers Jasny/Ciemny only.
- The launch page no longer forces dark: its palette applies under `.dark`, and `forceDark` was removed from Brand and SiteFooter.

## 5. Banners

| Width | Ratio | Source |
|---|---|---|
| phone <768 | unchanged | phone slot |
| tablet 768–1023 | **5:4** (1350×1080) by default | tablet slot → else the phone slot (cropped 5:4) → else desktop |
| tablet, option | **80:17** per banner | „Proporcja na tablecie” in the media editor (`IceFrame.tr = "80:17"`) |
| desktop ≥1024 | 80:17 | fluid `clamp()` and container-query (`cqw`) text |

`BANNER_BREAKPOINTS = {tablet: 768, desktop: 1024}`. The global Tailwind breakpoints are unchanged.

`tr` goes through the whole save/read path: editor draft → `checkCrop` → `slotCrop` → SQL `media_crop_ok` (migration 0192).

**„3 kroki” tile on tablet (report only):** it was not changed in this task and was not inspected in detail at 768–1023. Recommended: a manual look at 820/834 px.

## 6. Migrations (PROD)

- **0191_home_layout_tool_bindings** — fixes the stored layout precisely: ba-3, ba-4 and ba-6 change only when both the ID and the old value match. promo3=`ecommerce.set` and showcase=`retouch` are dropped so the new defaults apply. The migration is idempotent and a second run is a no-op. It writes one `content_versions` row (`after.migration = '0191'`).
  - Rollback: Historia in the editor, or the SQL in the file header.
- **0192_banner_tablet_ratio** — `media_crop_ok` also accepts `tr` in (`5:4`, `80:17`). It is additive.

## 7. Tests

New regressions:
- `test:homelayout`, section H: bindings, routes, migration text, the before/after click, CTA model/normalisation/resolver, the editor, the visibility map, theme and the launch page;
- `test:homelayout:sql`: 0191 is precise, idempotent and recorded in history; 0192 accepts and refuses the right values;
- `test:sellerhome`: tablet ratio, stand-in and `tr`;
- `test:settings` SET3: light/dark only.

Probe on a local production build:
- 12 widths (360–1920) × light/dark × PL/EN/DE × 3 banner variants;
- no horizontal scroll, text inside frames, correct ratios and sources.

No paid generations were made.

Known pre-existing failure: `test:sellerhome` globals.css hash. It already fails on clean main and is unrelated.

## 8. Manual checks

- Admin: open Edytuj stronę → Przyciski. Edit, save, undo and restore one button, then restore the default.
- Admin: set „Proporcja na tablecie” to 80:17 on a banner, preview it, and set it back.
- A visual look at the launch page in light theme. It is not the current homepage.
- The „3 kroki” tile at 820/834 px.
