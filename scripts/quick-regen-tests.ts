/**
 * "WYGENERUJ PONOWNIE" — the plain two-step retake (pre-launch, 03.12.2026).
 * The price comes from the model the backend delivered (never hardcoded), an
 * unavailable model is a message (never a silent swap), two steps like
 * GrovShot's ShotRegenButton, the existing endpoint with the generation id
 * alone, the editor kept for corrections, the tools' own galleries untouched,
 * and the phone's bottom bar laid out as four one-line cells.
 */
import { readFileSync } from "node:fs";
import { quickRegenPrice } from "../components/genv3/quick-regen";
import type { GalleryItem, GenModel } from "../components/genv3/types";

let failed = 0, passed = 0;
const check = (name: string, ok: boolean) => { if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.log(`  ✗ ${name}`); } };
const read = (p: string) => readFileSync(p, "utf8");

const model = (over: Partial<GenModel>): GenModel => ({
  id: "m1", resolutions: ["1K", "2K", "4K"], pricing: { "1K": 1, "2K": 1, "4K": 2 }, qualities: [], ...over,
} as unknown as GenModel);
const item = (over: Partial<GalleryItem>): GalleryItem => ({ modelId: "m1", resolution: "2K", origin: "custom", quality: null, ...over } as unknown as GalleryItem);

console.log("A. price (from the backend's model pricing)");
check("2K → the model's 2K price", quickRegenPrice(item({}), [model({})]) === 1);
check("4K → the model's 4K price", quickRegenPrice(item({ resolution: "4K" }), [model({})]) === 2);
check("another price table is followed (nothing hardcoded)", quickRegenPrice(item({ resolution: "4K" }), [model({ pricing: { "1K": 3, "2K": 4, "4K": 7.5 } })]) === 7.5);
check("per-quality pricing wins when the model has it",
  quickRegenPrice(item({ quality: "high" }), [model({ qualities: ["medium", "high"], qualityPricing: { high: { "2K": 5 } } } as Partial<GenModel>)]) === 5);
check("the image's model is gone → null (no silent swap to another model)", quickRegenPrice(item({ modelId: "gone" }), [model({})]) === null);
check("no price → null (never a free or invented retake)", quickRegenPrice(item({}), [model({ pricing: {} })]) === null);

console.log("B. the button");
const qr = read("components/genv3/quick-regen.tsx");
check("two steps: first click arms, second sends; disarms after 5 s", /if \(!armed\) \{[\s\S]{0,200}setArmed\(true\);\s*return;\s*\}\s*void send\(\);/.test(qr) && /ARM_MS = 5_000/.test(qr));
check("armed label = „Potwierdź · N kr.” (gsv2.sets.regenArm)", /t\("gsv2\.sets\.regenArm", \{ n: price \?\? 0 \}\)/.test(qr));
check("double click guarded (busy + ref)", /if \(sending\.current \|\| price === null\) return;/.test(qr) && /disabled=\{busy\}/.test(qr));
check("the EXISTING endpoint, the generation id alone (server owns price, prompt, refs, model, quality)",
  /fetch\("\/api\/generations\/regenerate"/.test(qr) && /body: JSON\.stringify\(\{ generationId: item\.generationId \}\)/.test(qr));
check("not enough credits is said before arming; server 402 is said too",
  /price > regen\.balance\) \{ toast\.error\(t\("studio\.err\.insufficient_credits"\)\)/.test(qr) && /json\.error === "insufficient_credits"/.test(qr));
check("a second live retake is refused by the server and said (already_running)", /json\.error === "already_running"/.test(qr));
check("unavailable model → a clear message, nothing sent", /if \(price === null\) \{ toast\.error\(t\("genv3\.regenModelUnavailable"\)\); return; \}/.test(qr));

console.log("C. wiring");
const det = read("components/genv3/image-details.tsx");
const gal = read("components/genv3/gallery.tsx");
check("image view: GrovShot keeps ShotRegenButton; others get the two-step CTA",
  /item\.grovshot \? <ShotRegenButton item=\{item\} compact=\{false\} variant="cta" \/> : canRegenerate && quickRegen/.test(det) && /<QuickRegenButton item=\{item\} regen=\{quickRegen\} variant="cta" \/>/.test(det));
check("the correction editor is kept, reached on purpose (desktop + phone „Więcej”)", /data-regen-edit/.test(det) && /data-more-regen-edit/.test(det) && /<RegenerateModal/.test(gal));
check("gallery tile: the same pill as GrovShot for other images", /!item\.grovshot && canRegenerate && <QuickRegenButton item=\{item\} regen=\{quickRegen\} variant="tile" \/>/.test(gal));
check("the balance drops by the accepted price, the new image arrives as a tile (original untouched)",
  /onBalance\(\(b\) => Math\.max\(0, b - credits\)\);\s*await onAbsorb\(1\);/.test(gal));
for (const f of ["components/retouch/workspace.tsx", "components/thumbnail/workspace.tsx", "components/fashion/tool-workspace.tsx"]) {
  check(`${f}: no retake models handed to its gallery (own mechanism kept)`, /models=\{\[\]\}/.test(read(f)));
}
check("the library offers no plain retake (canRegenerate false, no quickRegen)", /canRegenerate=\{false\}/.test(read("components/library/library-browser.tsx")) && !/quickRegen/.test(read("components/library/library-browser.tsx")));

console.log("D. phone bottom bar");
check("four equal-height cells (retake 1.5×), three without a retake", /grid-cols-\[minmax\(0,1fr\)_minmax\(0,1fr\)_minmax\(0,1\.5fr\)_minmax\(0,1fr\)\]/.test(det) && /: "grid-cols-3"/.test(det));
check("labels one line, truncated, never wrapped", (det.match(/max-w-full truncate whitespace-nowrap/g) ?? []).length >= 3);
check("safe areas: bottom, left, right", /env\(safe-area-inset-bottom\)/.test(det) && /env\(safe-area-inset-left\)/.test(det) && /env\(safe-area-inset-right\)/.test(det));
check("GrovShot's bar cell: short label „Ponów · N kr.” → „Potwierdź · N kr.”", /<ShotRegenButton item=\{item\} compact variant="bar" \/>/.test(det)
  && /t\("genv3\.regenShortPrice", \{ n: price \}\)/.test(read("components/genv3/grovshot-regen.tsx")));
check("GrovShot keeps its own endpoint", /\/api\/grovshot\/runs\/\$\{shot\.runId\}\/regenerate/.test(read("components/genv3/grovshot-regen.tsx")));

console.log("E. languages");
for (const loc of ["pl", "en", "de"]) {
  const d = JSON.parse(read(`lib/i18n/dictionaries/${loc}.json`));
  const g = d.genv3 as Record<string, string>;
  check(`${loc}: short labels, unavailable message, editor label`, ["regenShort", "regenShortPrice", "regenModelUnavailable", "regenEdit"].every((k) => typeof g[k] === "string" && g[k].length > 0)
    && g.regenShortPrice.includes("{n}") && d.gsv2.sets.regenArm.includes("{n}"));
}
check("PL wording as specified", (() => { const d = JSON.parse(read("lib/i18n/dictionaries/pl.json")); return d.genv3.regenShortPrice === "Ponów · {n} kr." && d.gsv2.sets.regenArm === "Potwierdź · {n} kr."; })());

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
