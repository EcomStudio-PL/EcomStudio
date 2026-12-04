import "server-only";
import { cookies } from "next/headers";
import { revalidatePath, revalidateTag } from "next/cache";
import { logAudit } from "@/lib/services/audit";
import { usageCounts, mediaUsage } from "@/lib/services/media-slots";
import { MEDIA_SLOT_TAG } from "@/lib/server/media-slots";
import { CMS_TAG, getPublicSite, toBlocks } from "@/lib/server/public-site";
import { faqTargetsOf, getFaqPages } from "@/lib/server/faq";
import { CONTACT_TOKENS, isContactPageType, linkValueOk, type ContactTextKey } from "@/lib/contact-page";
import { isObjectFit, isObjectPosition } from "@/lib/media-slots";
import { lookup } from "@/lib/i18n/t";
import pl from "@/lib/i18n/dictionaries/pl.json";
import en from "@/lib/i18n/dictionaries/en.json";
import de from "@/lib/i18n/dictionaries/de.json";
import {
  ICE_PAGES, ICE_TEXT_KEYS, allElements, homePage, icePageFor, isDeniedKey, pageTextKeys, pagesOfText, slotSpec, textSpec,
} from "@/lib/ice/registry";
import { readHomeLayout } from "@/lib/server/home-layout";
import { altProblem, normaliseText, textProblem } from "@/lib/ice/validate";
import { hasInvisible } from "@/lib/ice/stega";
import { ICE_GIF_MIME, gifName, isIceUploadMime, safeName, sniffUpload, uploadKindOf, uploadMaxBytes } from "@/lib/ice/sniff";
import { slotCrop } from "@/lib/media-slots";
import { disallowedTokens } from "@/lib/launch/fields";
import { isLegalSlug } from "@/lib/legal/docs";
import {
  ICE_LOCALES,
  type IceAsset, type IceCmsMoveInput, type IceCmsPage, type IceCmsVisibilityInput, type IceCrop, type IceFrame, type IceLocale, type IcePageInfo, type IceResult,
  type IceSlotState, type IceSlotWrite, type IceTextInfo, type IceTextState, type IceUsage, type IceVersion,
} from "@/lib/ice/types";
import { CONTENT_TAG } from "./overrides";
import { blockFields, blockSlots, blockToggles, isUuid, valueAt } from "./cms";
import { ICE_HINT_COOKIE, editCookieName, editCookieValue, newNonce } from "./session";
import {
  ASSET_COLUMNS, IceRefusal, authorNames, checkAsset, cleanPath, cmsPageAt, dbCode, iceRefusesPath, isLocale, requireIceAdmin, run,
  toAsset, type AssetFacts, type AssetRow, type Client, type CmsPageRow,
} from "./core";

// The launch page's PRZED/PO galleries (draft → publish) have their own
// module; they are exported from here so the "use server" wrappers in
// app/actions/ice.ts reach every editor action through this one file.
export { galleryDiscard, galleryPublish, galleryRestore, gallerySave, galleryState, galleryVersions } from "./gallery";
export { homeLayoutSave, homeLayoutState } from "./home";
// Plany V3: the plan cards' feature lines on /plany and /plan (0179).
export { pricingCardsRestore, pricingCardsSave, pricingCardsState } from "./pricing-cards";

/**
 * EVERY WRITE (AND ADMIN READ) THE VISUAL EDITOR MAKES.
 *
 * Each function: who is asking (an admin, on a verified device), what exactly
 * may be changed (the registry, the CMS field list — never a key or a path the
 * browser made up), the write itself through one database function that
 * re-checks the role and compares-and-sets, an audit row, and the one cache
 * tag the change makes stale. No redeploy, no global invalidation.
 *
 * Wrapped by app/actions/ice.ts ("use server"); kept here so the wrappers
 * hold no logic and no keys.
 */

type Dict = Record<string, unknown>;
const SHIPPED: Record<IceLocale, Dict> = { pl: pl as Dict, en: en as Dict, de: de as Dict };

/* ── pages ───────────────────────────────────────────────────────────────── */

/** Every path the editor can open: the registry's pages and the published
 *  CMS pages — never a legal document (core.ts iceRefusesPath). For the
 *  launcher, so the button shows only where it works. */
export async function iceSupportedPaths(supabase: Client): Promise<string[]> {
  const out = new Set<string>(ICE_PAGES.map((p) => p.path));
  out.add("/plan");
  const { data } = await supabase.from("cms_pages").select("slug, kind, status, is_homepage").eq("status", "published");
  for (const p of data ?? []) {
    if (p.kind === "app" || isLegalSlug(p.slug)) continue;
    out.add(p.is_homepage ? "/" : `/${p.slug}`);
  }
  return [...out].filter((path) => !iceRefusesPath(path)).sort();
}

async function cmsPageInfo(supabase: Client, row: CmsPageRow, path: string): Promise<IceCmsPage> {
  const blocks = toBlocks(row.published_snapshot);
  const { data: drafts } = await supabase.from("cms_blocks").select("id, updated_at").eq("page_id", row.id);
  const base = new Map((drafts ?? []).map((b) => [b.id as string, b.updated_at as string]));
  // Kontakt V2: a channel without its own link may use the site's profile;
  // a FAQ link is configured once its question is shown (FAQ V1).
  const site = blocks.some((b) => isContactPageType(b.type))
    ? { ...(await getPublicSite(supabase)), faq: faqTargetsOf(await getFaqPages("pl")) }
    : {};
  return {
    pageId: row.id,
    slug: row.slug,
    path,
    title: row.title,
    launch: row.kind === "launch",
    fields: blocks.flatMap((b) => blockFields(b, b.id ? base.get(b.id) ?? null : null)),
    slots: blocks.flatMap((b) => blockSlots(b)),
    toggles: blocks.flatMap((b) => blockToggles(b, b.id ? base.get(b.id) ?? null : null, site)),
  };
}

/**
 * WHETHER THE DATABASE HAS THE EDITOR (0141). The code can be live before the
 * migration is: until then nobody is offered the editor — no launcher, no edit
 * session — and every page renders exactly as it did. Only "the function does
 * not exist" counts as not ready; any other failure is left to the editor's
 * own error handling. Turns on by itself once 0141 lands, no redeploy.
 */
export async function iceDbReady(supabase: Client): Promise<boolean> {
  // A handful of rows at most (one per edited text and language).
  const { error } = await supabase.rpc("content_overrides_published");
  return !(error && (error.code === "PGRST202" || error.code === "42883"));
}

export function setEdit(on: boolean, rawPath: string): Promise<IceResult<{ nonce: string | null }>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    const path = cleanPath(rawPath);
    if (!path) throw new IceRefusal("unsupported");
    const store = await cookies();
    const name = editCookieName(path);
    if (!on) {
      store.set(name, "", { path, maxAge: 0, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
      return { nonce: null };
    }
    // Before anything else is asked: a legal document gets no edit session,
    // whatever the registry or the CMS would say about its path.
    if (iceRefusesPath(path)) throw new IceRefusal("unsupported");
    if (!(await iceDbReady(supabase))) throw new IceRefusal("unavailable");
    if (!icePageFor(path) && !(await cmsPageAt(supabase, path))) throw new IceRefusal("unsupported");
    const nonce = newNonce();
    // No Max-Age: a session cookie, gone when the browser closes. Path-scoped:
    // sent only with this page, so edit mode cannot leak into other routes.
    store.set(name, editCookieValue({ nonce, path }), {
      path, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
    });
    setHint(store);
    return { nonce };
  });
}

type CookieStore = Awaited<ReturnType<typeof cookies>>;
function setHint(store: CookieStore) {
  store.set(ICE_HINT_COOKIE, "1", {
    path: "/", maxAge: 60 * 60 * 24 * 30, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
  });
}

/** Called once by the admin panel: "this browser belongs to an admin". */
export function rememberAdmin(): Promise<IceResult<undefined>> {
  return run(async () => {
    await requireIceAdmin();
    setHint(await cookies());
    return undefined;
  });
}

/** The registry page for a path — /home built from the layout stored now
 *  (its tiles, pairs and photos), every other page as registered. */
async function registryPage(supabase: Client, path: string) {
  const page = icePageFor(path);
  if (!page || path !== "/home") return page;
  return homePage((await readHomeLayout(supabase)).layout);
}

export function pageInfo(rawPath: string): Promise<IceResult<IcePageInfo>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    const path = cleanPath(rawPath);
    if (!path) throw new IceRefusal("unsupported");
    const page = await registryPage(supabase, path);
    if (page) return { kind: "registry", page, textKeys: pageTextKeys(page) };
    const row = await cmsPageAt(supabase, path);
    if (!row) throw new IceRefusal("unsupported");
    return { kind: "cms", cms: await cmsPageInfo(supabase, row, path) };
  });
}

export function cmsMap(rawPath: string): Promise<IceResult<IceCmsPage>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    const path = cleanPath(rawPath);
    const row = path ? await cmsPageAt(supabase, path) : null;
    if (!path || !row) throw new IceRefusal("unsupported");
    return cmsPageInfo(supabase, row, path);
  });
}

/* ── texts ───────────────────────────────────────────────────────────────── */

function shippedText(key: string, locale: IceLocale): string | null {
  const v = lookup(SHIPPED[locale], key);
  return typeof v === "string" ? v : null;
}

/** The key, if the editor may touch it at all. */
function editableKey(key: unknown): { key: string; maxLength: number } {
  if (typeof key !== "string" || !ICE_TEXT_KEYS.has(key)) throw new IceRefusal("unknown_key");
  const spec = textSpec(key)?.text;
  const pl = shippedText(key, "pl");
  if (!spec || pl === null || isDeniedKey(key, pl)) throw new IceRefusal("denied");
  return { key, maxLength: spec.maxLength };
}

async function readTextStates(supabase: Client, key: string): Promise<IceTextState[]> {
  const { data, error } = await supabase.from("content_overrides").select("locale, value, updated_at").eq("key", key);
  if (error) throw new Error(error.message);
  const rows = new Map((data ?? []).map((r) => [r.locale, r]));
  return ICE_LOCALES.map((locale) => {
    const row = rows.get(locale);
    return {
      key, locale,
      defaultValue: shippedText(key, locale) ?? "",
      override: row?.value ?? null,
      updatedAt: row?.updated_at ?? null,
    };
  });
}

export function textState(rawKey: string): Promise<IceResult<IceTextInfo>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    const { key, maxLength } = editableKey(rawKey);
    return { states: await readTextStates(supabase, key), pages: pagesOfText(key), maxLength };
  });
}

export function textSave(input: {
  key: string; locale: IceLocale; value: string | null; base: string | null; action?: "save" | "reset" | "restore";
}): Promise<IceResult<{ updatedAt: string | null }>> {
  return run(async () => {
    const { supabase, adminId } = await requireIceAdmin();
    const { key, maxLength } = editableKey(input?.key);
    if (!isLocale(input.locale)) throw new IceRefusal("locale");
    const action = input.action ?? "save";
    if (!["save", "reset", "restore"].includes(action)) throw new IceRefusal("bad_action");
    const fallback = shippedText(key, input.locale);
    if (fallback === null || isDeniedKey(key, fallback)) throw new IceRefusal("denied");
    const base = typeof input.base === "string" && input.base ? input.base : null;

    let value: string | null = null;
    if (input.value !== null) {
      if (typeof input.value !== "string") throw new IceRefusal("text_invalid");
      const v = normaliseText(input.value);
      // Only what differs from the shipped text is stored: typing the default
      // back is the same as restoring it.
      if (v !== fallback) {
        const problem = textProblem(key, v, fallback, maxLength);
        if (problem) throw new IceRefusal(`text_${problem}`);
        value = v;
      }
    }
    const before = (await readTextStates(supabase, key)).find((s) => s.locale === input.locale)!;
    if (value === null && before.override === null) return { updatedAt: null };

    const { data, error } = await supabase.rpc("content_override_write", {
      p_key: key, p_locale: input.locale, p_value: value, p_base: base,
      p_action: value === null && action === "save" ? "reset" : action,
    });
    if (error) {
      const code = dbCode(error.message);
      if (code === "noop") return { updatedAt: before.updatedAt };
      if (code === "conflict") throw new IceRefusal("conflict", await readTextStates(supabase, key));
      throw new IceRefusal(code === "generic" ? "generic" : code);
    }
    await logAudit(supabase, {
      actorId: adminId, action: "ice.text.saved", entityType: "content_override", entityId: `${key}:${input.locale}`,
      before: { value: before.override }, after: { value, action },
    });
    revalidateTag(CONTENT_TAG);
    return { updatedAt: (data as string | null) ?? null };
  });
}

/* ── media ───────────────────────────────────────────────────────────────── */

async function readAssets(supabase: Client, ids: string[]): Promise<Map<string, AssetRow>> {
  const unique = [...new Set(ids.filter(isUuid))];
  if (unique.length === 0) return new Map();
  const { data, error } = await supabase.from("media_assets").select(ASSET_COLUMNS).in("id", unique);
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((a) => [a.id, a as AssetRow]));
}

/** The same reader the page uses (lib/media-slots.ts slotCrop). */
function readCrop(v: unknown): IceFrame | null {
  return slotCrop(v) ?? null;
}

function readAltI18n(v: unknown): Partial<Record<IceLocale, string>> {
  const out: Partial<Record<IceLocale, string>> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const l of ICE_LOCALES) {
    const s = (v as Record<string, unknown>)[l];
    if (typeof s === "string") out[l] = s;
  }
  return out;
}

const SLOT_COLUMNS = "slot_key, media_type, media_id, tablet_media_id, mobile_media_id, poster_media_id, alt_text, alt_i18n, object_fit, object_position, crop, enabled, updated_at";
type SlotRowRaw = {
  slot_key: string; media_type: string; media_id: string | null; tablet_media_id: string | null;
  mobile_media_id: string | null; poster_media_id: string | null; alt_text: string | null; alt_i18n: unknown;
  object_fit: string; object_position: string; crop: unknown; enabled: boolean; updated_at: string;
};

async function readSlotRows(supabase: Client, keys: string[]): Promise<Map<string, SlotRowRaw>> {
  const { data, error } = await supabase.from("media_slots").select(SLOT_COLUMNS).in("slot_key", keys);
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((r) => [r.slot_key, r as SlotRowRaw]));
}

function registeredSlots(keys: unknown, max = 60): string[] {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > max) throw new IceRefusal("bad_keys");
  const out = [...new Set(keys)];
  for (const k of out) if (typeof k !== "string" || !slotSpec(k)) throw new IceRefusal("unknown_slot");
  return out as string[];
}

async function slotStates(supabase: Client, keys: string[]): Promise<IceSlotState[]> {
  const rows = await readSlotRows(supabase, keys);
  const assets = await readAssets(supabase, [...rows.values()].flatMap((r) => [r.media_id, r.mobile_media_id, r.tablet_media_id, r.poster_media_id].filter((x): x is string => Boolean(x))));
  const asset = (id: string | null) => (id && assets.has(id) ? toAsset(supabase, assets.get(id)!) : null);
  return keys.map((key) => {
    const r = rows.get(key);
    return {
      key,
      exists: Boolean(r),
      enabled: r?.enabled ?? true,
      mediaType: r?.media_type === "video" ? "video" : "image",
      media: asset(r?.media_id ?? null),
      mobile: asset(r?.mobile_media_id ?? null),
      tablet: asset(r?.tablet_media_id ?? null),
      poster: asset(r?.poster_media_id ?? null),
      alt: r?.alt_text ?? null,
      altI18n: readAltI18n(r?.alt_i18n),
      fit: r?.object_fit === "contain" ? "contain" : "cover",
      position: r?.object_position ?? "center center",
      crop: readCrop(r?.crop),
      updatedAt: r?.updated_at ?? null,
    };
  });
}

export function slotState(rawKeys: string[]): Promise<IceResult<IceSlotState[]>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    return slotStates(supabase, registeredSlots(rawKeys));
  });
}

/** The editor's frame of one write — refused, never quietly trimmed, when it
 *  carries a part the slot does not have: a phone frame without a phone file,
 *  a tablet frame without a tablet file, a phone shape or a dimming on a slot
 *  that is not a banner (0186). */
function checkCrop(c: unknown, allow: { mobile: boolean; tablet: boolean; banner: boolean }): IceFrame | null {
  if (c === null || c === undefined) return null;
  const crop = readCrop(c);
  if (!crop) throw new IceRefusal("crop");
  const o = c as Record<string, unknown>;
  if (Object.keys(o).some((k) => !["x", "y", "zoom", "m", "t", "pr", "tr", "ov"].includes(k))) throw new IceRefusal("crop");
  if (o.m !== undefined && (!crop.m || !allow.mobile)) throw new IceRefusal("crop");
  if (o.t !== undefined && (!crop.t || !allow.tablet)) throw new IceRefusal("crop");
  if (o.pr !== undefined && (!crop.pr || !allow.banner)) throw new IceRefusal("crop");
  if (o.tr !== undefined && (!crop.tr || !allow.banner)) throw new IceRefusal("crop");
  if (o.ov !== undefined && (crop.ov === undefined || !allow.banner)) throw new IceRefusal("crop");
  const round = (v: IceCrop): IceCrop => ({ x: Math.round(v.x * 100) / 100, y: Math.round(v.y * 100) / 100, zoom: Math.round(v.zoom * 1000) / 1000 });
  return {
    ...round(crop),
    ...(crop.m ? { m: round(crop.m) } : {}),
    ...(crop.t ? { t: round(crop.t) } : {}),
    ...(crop.pr ? { pr: crop.pr } : {}),
    ...(crop.tr ? { tr: crop.tr } : {}),
    ...(crop.ov !== undefined ? { ov: crop.ov } : {}),
  };
}

export function slotSave(input: { writes: IceSlotWrite[]; action: "save" | "restore" | "clear" | "bulk" }): Promise<IceResult<{ updatedAt: Record<string, string> }>> {
  return run(async () => {
    const { supabase, adminId } = await requireIceAdmin();
    if (!input || !["save", "restore", "clear", "bulk"].includes(input.action)) throw new IceRefusal("bad_action");
    const writes = Array.isArray(input.writes) ? input.writes : [];
    const keys = registeredSlots(writes.map((w) => w?.key));
    if (keys.length !== writes.length) throw new IceRefusal("bad_keys");

    const current = await readSlotRows(supabase, keys);
    const assets = await readAssets(supabase, writes.flatMap((w) => [w.mediaId, w.mobileMediaId, w.tabletMediaId, w.posterMediaId].filter((x): x is string => typeof x === "string")));

    const payload = writes.map((w) => {
      const spec = slotSpec(w.key)!;
      const mediaType = w.mediaType === "video" ? "video" : "image";
      if (w.mediaType !== "image" && w.mediaType !== "video") throw new IceRefusal("media_type");
      if (mediaType === "video" && (!spec.video || spec.sample)) throw new IceRefusal("no_video_here");
      if (!isObjectFit(w.fit)) throw new IceRefusal("fit");
      if (!isObjectPosition(w.position)) throw new IceRefusal("position");
      const clear = input.action === "clear" || w.mediaId === null;
      const mediaId = clear ? null : w.mediaId;
      // A slot the editor frames without a phone file (a shared tool card)
      // may still have one from Admin → Media, and a tablet file: both are
      // kept while the main file stays the same (a frame or alt edit) —
      // they were made for THAT picture — and dropped with it. A restore
      // puts back the snapshot's own phone file.
      const cur = current.get(w.key);
      const sameMain = Boolean(cur) && cur?.media_id === mediaId;
      const mobileId = clear ? null
        : spec.mobile || input.action === "restore" ? w.mobileMediaId ?? null
        : sameMain ? cur?.mobile_media_id ?? null : null;
      // A banner's tablet file (27.11.2026) is the editor's to set: the write
      // names it (null = none). Everywhere else — and from an older editor
      // that does not send it — the rule stays: kept with its picture.
      const tabletId = clear ? null
        : spec.tablet && w.tabletMediaId !== undefined ? w.tabletMediaId ?? null
        : sameMain ? cur?.tablet_media_id ?? null : null;
      const posterId = clear ? null : w.posterMediaId ?? null;
      const gif = Boolean(spec.gif);
      if (mediaId !== null) checkAsset(assets.get(mediaId), mediaType, Boolean(spec.sample), { gif });
      if (mobileId !== null && (spec.mobile || input.action === "restore")) checkAsset(assets.get(mobileId), mediaType, false);
      if (tabletId !== null && spec.tablet && w.tabletMediaId !== undefined) checkAsset(assets.get(tabletId), mediaType, false);
      if (posterId !== null) {
        // A clip's still — or an animated GIF's first frame, shown instead of
        // the animation to someone who asked for less motion (a `gif` slot).
        const gifStill = mediaType === "image" && gif && mediaId !== null && assets.get(mediaId)?.mime === ICE_GIF_MIME;
        if (mediaType !== "video" && !gifStill) throw new IceRefusal("poster");
        checkAsset(assets.get(posterId), "image", false);
      }
      const crop = clear || spec.positionOnly ? null : checkCrop(w.crop, {
        mobile: Boolean(spec.mobile) && mobileId !== null,
        tablet: Boolean(spec.tablet) && tabletId !== null,
        banner: Boolean(spec.banner),
      });
      const altI18n: Partial<Record<IceLocale, string>> = {};
      for (const [l, v] of Object.entries(w.altI18n ?? {})) {
        if (!isLocale(l) || typeof v !== "string") throw new IceRefusal("alt");
        const t = normaliseText(v);
        if (altProblem(t)) throw new IceRefusal(`alt_${altProblem(t)}`);
        if (t) altI18n[l] = t;
      }
      const base = typeof w.base === "string" && w.base ? w.base : null;
      return {
        key: w.key,
        entity_type: spec.entityType,
        entity_id: spec.entityId,
        slot_name: spec.slotName,
        media_type: mediaType,
        media_id: mediaId,
        tablet_media_id: tabletId,
        mobile_media_id: mobileId,
        poster_media_id: posterId,
        // The single alt the shared renderers read: the Polish one.
        alt_text: altI18n.pl ?? null,
        alt_i18n: Object.keys(altI18n).length ? altI18n : null,
        object_fit: w.fit,
        object_position: w.position,
        crop,
        base,
      };
    });

    const { data, error } = await supabase.rpc("media_slots_write", { p_writes: payload, p_action: input.action });
    if (error) {
      const code = dbCode(error.message);
      if (code === "conflict") {
        const key = /conflict:(\S+)/.exec(error.message)?.[1] ?? null;
        throw new IceRefusal("conflict", { key, states: await slotStates(supabase, keys) });
      }
      throw new IceRefusal(code);
    }
    await logAudit(supabase, {
      actorId: adminId, action: "ice.slot.saved", entityType: "media_slot", entityId: keys.join(",").slice(0, 300),
      after: { action: input.action, slots: payload.map((p) => ({ key: p.key, media: p.media_id, mobile: p.mobile_media_id, tablet: p.tablet_media_id, poster: p.poster_media_id, crop: p.crop })) },
    });
    revalidateTag(MEDIA_SLOT_TAG);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries((data ?? {}) as Record<string, unknown>)) if (typeof v === "string") out[k] = v;
    return { updatedAt: out };
  });
}

/* ── history ─────────────────────────────────────────────────────────────── */

type VersionRow = { id: string; target: string; key: string; action: string; locale: string | null; before: unknown; after: unknown; created_at: string; created_by: string | null };

async function withAuthors(supabase: Client, rows: VersionRow[]): Promise<(IceVersion & { target: string; key: string })[]> {
  const names = await authorNames(supabase, rows.map((r) => r.created_by));
  return rows.map((r) => ({
    id: r.id,
    target: r.target,
    key: r.key,
    action: r.action,
    locale: isLocale(r.locale) ? r.locale : null,
    before: r.before,
    after: r.after,
    createdAt: r.created_at,
    author: r.created_by ? names.get(r.created_by) ?? null : null,
  }));
}

const CMS_KEY = /^[0-9a-f-]{36}:[0-9a-f-]{36}:[a-zA-Z0-9_.]{1,200}$/;

export function history(input: { target: "text" | "slot" | "cms"; key: string; locale?: IceLocale | null; limit?: number }): Promise<IceResult<IceVersion[]>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    if (input?.target === "text") editableKey(input.key);
    else if (input?.target === "slot") registeredSlots([input.key]);
    else if (input?.target !== "cms" || typeof input.key !== "string" || !CMS_KEY.test(input.key)) throw new IceRefusal("unknown_key");
    let q = supabase.from("content_versions").select("id, target, key, action, locale, before, after, created_at, created_by")
      .eq("target", input.target).eq("key", input.key)
      .order("created_at", { ascending: false }).limit(Math.min(Math.max(input.limit ?? 20, 1), 50));
    if (input.locale && isLocale(input.locale)) q = q.eq("locale", input.locale);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return withAuthors(supabase, (data ?? []) as VersionRow[]);
  });
}

export function pageHistory(rawPath: string): Promise<IceResult<(IceVersion & { target: string; key: string })[]>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    const path = cleanPath(rawPath);
    if (!path) throw new IceRefusal("unsupported");
    const cols = "id, target, key, action, locale, before, after, created_at, created_by";
    const page = await registryPage(supabase, path);
    let rows: VersionRow[] = [];
    if (page) {
      const texts = pageTextKeys(page);
      const slots = [...new Set(allElements(page).flatMap((e) => (e.slots ?? []).map((s) => s.key)))];
      const [a, b, c] = await Promise.all([
        supabase.from("content_versions").select(cols).eq("target", "text").in("key", texts).order("created_at", { ascending: false }).limit(40),
        slots.length
          ? supabase.from("content_versions").select(cols).eq("target", "slot").in("key", slots).order("created_at", { ascending: false }).limit(40)
          : Promise.resolve({ data: [], error: null }),
        // /home: the layout's own changes (sections, lists) — 0170.
        path === "/home"
          ? supabase.from("content_versions").select(cols).eq("target", "layout").eq("key", "home").order("created_at", { ascending: false }).limit(40)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (a.error) throw new Error(a.error.message);
      if (b.error) throw new Error(b.error.message);
      rows = [...(a.data ?? []), ...(b.data ?? []), ...(c.error ? [] : c.data ?? [])] as VersionRow[];
    } else {
      const row = await cmsPageAt(supabase, path);
      if (!row) throw new IceRefusal("unsupported");
      // The page's own picture slots (O nas) are media_slots rows: their
      // changes are "slot" versions, listed with the page's.
      const slots = [...new Set(toBlocks(row.published_snapshot).flatMap((b) => blockSlots(b).map((x) => x.element.id)))];
      const [a, b] = await Promise.all([
        supabase.from("content_versions").select(cols).eq("target", "cms")
          .like("key", `${row.id}:%`).order("created_at", { ascending: false }).limit(40),
        slots.length
          ? supabase.from("content_versions").select(cols).eq("target", "slot").in("key", slots).order("created_at", { ascending: false }).limit(40)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (a.error) throw new Error(a.error.message);
      if (b.error) throw new Error(b.error.message);
      rows = [...(a.data ?? []), ...(b.data ?? [])] as VersionRow[];
    }
    rows.sort((x, y) => (x.created_at < y.created_at ? 1 : -1));
    return withAuthors(supabase, rows.slice(0, 40));
  });
}

/* ── the library ─────────────────────────────────────────────────────────── */

export function library(input: { kind?: "image" | "video"; q?: string; offset?: number }): Promise<IceResult<IceAsset[]>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    const offset = Math.max(0, Math.min(Number(input?.offset ?? 0) || 0, 5000));
    let q = supabase.from("media_assets").select(ASSET_COLUMNS).in("kind", ["image", "video"])
      .order("created_at", { ascending: false }).range(offset, offset + 59);
    if (input?.kind === "image" || input?.kind === "video") q = q.eq("kind", input.kind);
    const term = typeof input?.q === "string" ? input.q.replace(/[^a-zA-Z0-9 _.-]/g, "").trim().slice(0, 60) : "";
    if (term) q = q.or(`title.ilike.%${term}%,storage_path.ilike.%${term}%`);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as AssetRow[];
    const counts = await usageCounts(supabase, rows.map((r) => r.id));
    return rows.map((r) => toAsset(supabase, r, counts.get(r.id) ?? 0));
  });
}

export function assets(ids: string[]): Promise<IceResult<IceAsset[]>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    if (!Array.isArray(ids) || ids.length > 60) throw new IceRefusal("bad_keys");
    const rows = await readAssets(supabase, ids.filter((x): x is string => typeof x === "string"));
    return [...rows.values()].map((r) => toAsset(supabase, r));
  });
}

export function usage(mediaId: string): Promise<IceResult<IceUsage[]>> {
  return run(async () => {
    const { supabase } = await requireIceAdmin();
    if (!isUuid(mediaId)) throw new IceRefusal("asset_missing");
    return mediaUsage(supabase, mediaId);
  });
}

/* ── uploads ─────────────────────────────────────────────────────────────── */

const UPLOAD_PATH = /^ice\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

/** Where the browser may put one file — checked again, from the bytes, when
 *  it is registered. */
export function uploadTicket(input: { name: string; size: number; type: string }): Promise<IceResult<{ path: string }>> {
  return run(async () => {
    await requireIceAdmin();
    if (!input || !isIceUploadMime(input.type)) throw new IceRefusal("format");
    if (typeof input.size !== "number" || input.size <= 0 || input.size > uploadMaxBytes(input.type)) throw new IceRefusal("too_large");
    // A GIF's object always ends in .gif (registerUpload holds it to that).
    const name = input.type === ICE_GIF_MIME ? gifName(String(input.name ?? "")) : safeName(String(input.name ?? ""));
    return { path: `ice/${crypto.randomUUID()}/${name}` };
  });
}

/**
 * A file the browser uploaded becomes a library asset — only after its first
 * bytes say it is one of the six formats and the stored size is within the
 * limit for that format. A file that fails is removed (it is ours, minutes
 * old, at a path nothing references) and refused.
 */
export function registerUpload(input: { path: string; name: string }): Promise<IceResult<IceAsset>> {
  return run(async () => {
    const { supabase, adminId } = await requireIceAdmin();
    if (!input || typeof input.path !== "string" || !UPLOAD_PATH.test(input.path)) throw new IceRefusal("bad_path");
    const path = input.path;
    const { data: existing } = await supabase.from("media_assets").select("id").eq("storage_path", path).maybeSingle();
    if (existing) throw new IceRefusal("already_registered");

    const url = supabase.storage.from("media").getPublicUrl(path).data.publicUrl;
    const res = await fetch(url, { headers: { Range: "bytes=0-63" }, cache: "no-store" });
    if (!res.ok) throw new IceRefusal("upload_missing");
    const head = new Uint8Array(await res.arrayBuffer()).subarray(0, 64);
    // The stored size: a 206's Content-Range total, a 200's (Range ignored)
    // Content-Length, else Storage's own record of the object. Never a 206's
    // Content-Length — that is the length of the range.
    let total = res.status === 206
      ? Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1] ?? NaN)
      : Number(res.headers.get("content-length") ?? NaN);
    if (!Number.isFinite(total) || total <= 0) {
      try {
        const { data: info } = await supabase.storage.from("media").info(path);
        total = Number(info?.size ?? NaN);
      } catch {
        total = NaN;
      }
    }
    const mime = sniffUpload(head);

    const refuse = async (code: string): Promise<never> => {
      await supabase.storage.from("media").remove([path]);
      throw new IceRefusal(code);
    };
    if (!mime) return refuse("format");
    // A GIF only under a .gif name (and nothing else under one): the page keeps
    // a .gif animated — no still derivatives in its srcset.
    if ((mime === ICE_GIF_MIME) !== /\.gif$/i.test(path)) return refuse("format");
    if (!Number.isFinite(total) || total <= 0) return refuse("upload_missing");
    if (total > uploadMaxBytes(mime)) return refuse("too_large");

    const title = safeName(String(input.name ?? path.split("/").pop() ?? "")).slice(0, 120);
    const { data, error } = await supabase.from("media_assets").insert({
      kind: uploadKindOf(mime), storage_path: path, title, mime, size_bytes: total, created_by: adminId, folder: "edytor-wizualny",
    }).select(ASSET_COLUMNS).single();
    if (error || !data) throw new Error(error?.message ?? "insert failed");
    await logAudit(supabase, {
      actorId: adminId, action: "ice.media.uploaded", entityType: "media_asset", entityId: data.id,
      after: { path, mime, size: total },
    });
    revalidatePath("/admin/media");
    return toAsset(supabase, data as AssetRow);
  });
}

/* ── CMS pages ───────────────────────────────────────────────────────────── */

const SEG = /^[a-zA-Z0-9_.]{1,60}$/;

export function cmsSave(input: {
  blockId: string; path: string[]; locale: IceLocale | null; value: string; expected: string | null; base: string | null;
  action?: "save" | "restore";
}): Promise<IceResult<{ updatedAt: string }>> {
  return run(async () => {
    const { supabase, adminId } = await requireIceAdmin();
    if (!input || !isUuid(input.blockId)) throw new IceRefusal("block_missing");
    if (!Array.isArray(input.path) || input.path.length === 0 || input.path.length > 5 || !input.path.every((s) => typeof s === "string" && SEG.test(s))) {
      throw new IceRefusal("bad_path");
    }
    const action = input.action ?? "save";
    if (action !== "save" && action !== "restore") throw new IceRefusal("bad_action");

    const { data: block } = await supabase.from("cms_blocks").select("id, page_id").eq("id", input.blockId).maybeSingle();
    if (!block) throw new IceRefusal("block_missing");
    const { data: page } = await supabase.from("cms_pages")
      .select("id, slug, title, kind, status, is_homepage, published_snapshot").eq("id", block.page_id).maybeSingle();
    if (!page || page.status !== "published" || page.kind === "app") throw new IceRefusal("not_published");
    // A block id is a way in that names no path: a legal document's sections
    // are refused here too, not only at the edit session (core.ts).
    if (isLegalSlug(page.slug)) throw new IceRefusal("unsupported");
    const live = toBlocks(page.published_snapshot).find((b) => b.id === input.blockId);
    if (!live) throw new IceRefusal("not_in_snapshot");
    const field = blockFields(live, null).find((f) => f.path.join("|") === input.path.join("|"));
    if (!field) throw new IceRefusal("not_editable");

    let value: string;
    let fullPath: string[];
    if (field.kind === "text") {
      if (!isLocale(input.locale)) throw new IceRefusal("locale");
      fullPath = [...field.path, input.locale];
      if (typeof input.value !== "string") throw new IceRefusal("text_invalid");
      value = field.multiline
        ? input.value.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[\t ]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim()
        : normaliseText(input.value);
      if (!value) throw new IceRefusal("text_empty");
      if (value.length > 2000) throw new IceRefusal("text_too_long");
      if (hasInvisible(value)) throw new IceRefusal("text_invisible");
      if (/[<>]/.test(value)) throw new IceRefusal("text_markup");
      if (!field.multiline && /\n/.test(value)) throw new IceRefusal("text_newline");
      // A launch line may carry only the `{tokens}` its key is built for
      // (lib/launch/fields.ts): "{premiera}" in the headline would hide the
      // headline, and a value token in the wrong line would publish a promise
      // nobody approved. The same rule the builder's save applies.
      if (live.type === "launch" && field.path[0] === "fields") {
        const tokens = disallowedTokens(field.path[1], value);
        if (tokens.length > 0) throw new IceRefusal("text_token", { tokens });
      }
      // Kontakt V2: {czas} and {numer} only where the page fills them in.
      if (isContactPageType(live.type)) {
        const key = (field.path[0] === "fields" ? field.path[1] : field.path.join(".")) as ContactTextKey | "subtitle";
        const allowed = CONTACT_TOKENS[key] ?? [];
        const tokens = [...value.matchAll(/\{([a-zA-Z_]+)\}/g)].map((m) => m[1]).filter((tk) => !allowed.includes(tk));
        if (tokens.length > 0) throw new IceRefusal("text_token", { tokens });
      }
    } else if (field.kind === "link") {
      // An address: no language, may be emptied (the element then leaves
      // the page), and must be what its format says — a channel's link is
      // judged by that channel's own kind.
      fullPath = field.path;
      if (typeof input.value !== "string") throw new IceRefusal("link_invalid");
      value = input.value.trim();
      const kind = field.format === "channel" ? valueAt(live.content, [field.path[0], field.path[1], "value"]) : undefined;
      if (!field.format || !linkValueOk(field.format, value, typeof kind === "string" ? kind : undefined)) {
        throw new IceRefusal("link_invalid");
      }
    } else {
      fullPath = field.path;
      if (typeof input.value !== "string") throw new IceRefusal("asset_missing");
      value = input.value;
      // Only a picture from the library: its public URL, never an address
      // typed in a browser.
      const prefix = supabase.storage.from("media").getPublicUrl("").data.publicUrl;
      const stored = value.startsWith(prefix) ? decodeURIComponent(value.slice(prefix.length)) : null;
      const { data: asset } = stored
        ? await supabase.from("media_assets").select("id, kind, mime, size_bytes, storage_path, external_url").eq("storage_path", stored).maybeSingle()
        : await supabase.from("media_assets").select("id, kind, mime, size_bytes, storage_path, external_url").eq("external_url", value).maybeSingle();
      checkAsset(asset as AssetFacts | null, "image", false);
    }
    const shownNow = valueAt(live.content, fullPath);
    const liveValue = typeof shownNow === "string" ? shownNow : null;
    // An address never written and one cleared read the same in the editor.
    const expected = typeof input.expected === "string" ? input.expected : null;
    const same = field.kind === "link" ? (liveValue ?? "") === (expected ?? "") : liveValue === expected;
    if (!same) throw new IceRefusal("conflict", { value: liveValue });

    const label = `Edytor wizualny · ${field.path.join(".")}${field.kind === "text" ? ` (${input.locale})` : ""}`;
    const { data, error } = await supabase.rpc("cms_inline_patch", {
      p_block_id: input.blockId, p_path: fullPath, p_value: value, p_expected: liveValue, p_label: label,
      p_base: typeof input.base === "string" && input.base ? input.base : null, p_action: action,
    });
    if (error) {
      const code = dbCode(error.message);
      if (code === "noop") return { updatedAt: input.base ?? "" };
      throw new IceRefusal(code);
    }
    await logAudit(supabase, {
      actorId: adminId, action: "ice.cms.saved", entityType: "cms_block", entityId: input.blockId,
      before: { path: fullPath, value: liveValue }, after: { path: fullPath, value, action },
    });
    revalidateTag(CMS_TAG);
    revalidatePath(page.is_homepage ? "/" : `/${page.slug}`);
    return { updatedAt: data as string };
  });
}

/**
 * Kontakt V2: one channel card or FAQ link moved to another place in its
 * list, live — cms_inline_move (0153), the same contract as cmsSave. Only a
 * list the page offers (blockToggles' `move`), only the contact section.
 */
export function cmsMove(input: IceCmsMoveInput): Promise<IceResult<{ updatedAt: string }>> {
  return run(async () => {
    const { supabase, adminId } = await requireIceAdmin();
    if (!input || !isUuid(input.blockId)) throw new IceRefusal("block_missing");
    if ((input.list !== "items" && input.list !== "tiles") || !Number.isInteger(input.from) || !Number.isInteger(input.to)
        || input.from < 0 || input.to < 0 || input.from > 999 || input.to > 999) {
      throw new IceRefusal("bad_path");
    }
    if (input.from === input.to) return { updatedAt: input.base ?? "" };
    const { data: block } = await supabase.from("cms_blocks").select("id, page_id").eq("id", input.blockId).maybeSingle();
    if (!block) throw new IceRefusal("block_missing");
    const { data: page } = await supabase.from("cms_pages")
      .select("id, slug, title, kind, status, is_homepage, published_snapshot").eq("id", block.page_id).maybeSingle();
    if (!page || page.status !== "published" || page.kind === "app") throw new IceRefusal("not_published");
    if (isLegalSlug(page.slug)) throw new IceRefusal("unsupported");
    const live = toBlocks(page.published_snapshot).find((b) => b.id === input.blockId);
    if (!live) throw new IceRefusal("not_in_snapshot");
    const row = blockToggles(live, null).find((x) => x.move?.list === input.list && x.move.index === input.from);
    if (!row?.move || input.to >= row.move.count) throw new IceRefusal("not_editable");

    const label = `Edytor wizualny · kolejność · ${input.list} ${input.from + 1} → ${input.to + 1}`;
    const { data, error } = await supabase.rpc("cms_inline_move", {
      p_block_id: input.blockId, p_list: input.list, p_from: input.from, p_to: input.to, p_label: label,
      p_base: typeof input.base === "string" && input.base ? input.base : null,
    });
    if (error) {
      const code = dbCode(error.message);
      if (code === "noop") return { updatedAt: input.base ?? "" };
      throw new IceRefusal(code);
    }
    await logAudit(supabase, {
      actorId: adminId, action: "ice.cms.moved", entityType: "cms_block", entityId: input.blockId,
      before: { list: input.list, position: input.from }, after: { list: input.list, position: input.to },
    });
    revalidateTag(CMS_TAG);
    revalidatePath(page.is_homepage ? "/" : `/${page.slug}`);
    return { updatedAt: data as string };
  });
}

/**
 * "Widoczność": one section, item or point of a published CMS page switched
 * on or off, live — the same contract as cmsSave (cms_inline_visibility,
 * 0150). Only a switch the page offers (blockToggles: the O nas sections);
 * any other path is refused before the database is asked.
 */
export function cmsVisibility(input: IceCmsVisibilityInput): Promise<IceResult<{ updatedAt: string }>> {
  return run(async () => {
    const { supabase, adminId } = await requireIceAdmin();
    if (!input || !isUuid(input.blockId)) throw new IceRefusal("block_missing");
    if (typeof input.hidden !== "boolean") throw new IceRefusal("bad_input");
    if (!Array.isArray(input.path) || input.path.length > 4 || !input.path.every((x) => typeof x === "string" && SEG.test(x))) {
      throw new IceRefusal("bad_path");
    }
    const { data: block } = await supabase.from("cms_blocks").select("id, page_id").eq("id", input.blockId).maybeSingle();
    if (!block) throw new IceRefusal("block_missing");
    const { data: page } = await supabase.from("cms_pages")
      .select("id, slug, title, kind, status, is_homepage, published_snapshot").eq("id", block.page_id).maybeSingle();
    if (!page || page.status !== "published" || page.kind === "app") throw new IceRefusal("not_published");
    if (isLegalSlug(page.slug)) throw new IceRefusal("unsupported");
    const live = toBlocks(page.published_snapshot).find((b) => b.id === input.blockId);
    if (!live) throw new IceRefusal("not_in_snapshot");
    const toggle = blockToggles(live, null).find((x) => x.path.join("|") === input.path.join("|"));
    if (!toggle) throw new IceRefusal("not_editable");
    if (toggle.hidden === input.hidden) return { updatedAt: input.base ?? "" };

    const where = input.path.length === 0 ? "sekcja" : input.path.join(".");
    const label = `Edytor wizualny · ${input.hidden ? "ukryto" : "pokazano"} · ${live.type} · ${where}`;
    const { data, error } = await supabase.rpc("cms_inline_visibility", {
      p_block_id: input.blockId, p_path: input.path, p_hidden: input.hidden, p_label: label,
      p_base: typeof input.base === "string" && input.base ? input.base : null,
    });
    if (error) {
      const code = dbCode(error.message);
      if (code === "noop") return { updatedAt: input.base ?? "" };
      throw new IceRefusal(code);
    }
    await logAudit(supabase, {
      actorId: adminId, action: "ice.cms.visibility", entityType: "cms_block", entityId: input.blockId,
      before: { path: input.path, hidden: toggle.hidden }, after: { path: input.path, hidden: input.hidden },
    });
    revalidateTag(CMS_TAG);
    revalidatePath(page.is_homepage ? "/" : `/${page.slug}`);
    return { updatedAt: data as string };
  });
}
