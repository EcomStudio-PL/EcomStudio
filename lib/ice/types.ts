import type { GalleryItem, GalleryKey } from "@/lib/launch/gallery";
import type { HomeLayout } from "@/lib/home-layout";

/**
 * THE INLINE CONTENT EDITOR'S SHARED VOCABULARY — types only, no values, so
 * any side (server layer, editor chunk, tests) can import it for free.
 */

export type IceLocale = "pl" | "en" | "de";
export const ICE_LOCALES: readonly IceLocale[] = ["pl", "en", "de"];

/** A crop: the focal point (percent of the file) and a zoom ≥ 1. Applied at
 *  render time; the file in the library is never changed. */
export type IceCrop = { x: number; y: number; zoom: number };

/** A /home banner's phone frame: square (default) or 5:4 (27.11.2026). */
export type IcePhoneRatio = "1:1" | "5:4";
export const ICE_PHONE_RATIOS: readonly IcePhoneRatio[] = ["1:1", "5:4"];
/** A /home banner's tablet frame (768–1023 px): 5:4 (default, 1350 × 1080)
 *  or the desktop's 80:17 (1600 × 340) — 04.12.2026. */
export type IceTabletRatio = "5:4" | "80:17";
export const ICE_TABLET_RATIOS: readonly IceTabletRatio[] = ["5:4", "80:17"];

/**
 * Everything the editor frames on a slot, stored in media_slots.crop (0141,
 * widened by 0186 — the column is "how the slot is framed"):
 *   x/y/zoom  the main (desktop) file's frame;
 *   m         the phone file's frame (only with a phone file);
 *   t         the tablet file's frame (only with a tablet file — banners);
 *   pr        a banner's phone shape (absent = 1:1);
 *   tr        a banner's tablet shape (absent = 5:4; "80:17" = the desktop's);
 *   ov        a banner's background dimming, 0–100 % of the shipped
 *             gradient (absent = 100, the banner as it always was).
 */
export type IceFrame = IceCrop & { m?: IceCrop; t?: IceCrop; pr?: IcePhoneRatio; tr?: IceTabletRatio; ov?: number };

/** How a slot is framed on the page. */
export type IceSlotSpec = {
  /** media_slots.slot_key. */
  key: string;
  /** CSS aspect-ratio of the frame the page paints ("1/1", "2336/1744"). */
  ratio: string;
  /** Recommended file size in px. */
  width: number;
  height: number;
  /** Video allowed here. */
  video: boolean;
  /** Images only, ≤ 10 MiB, jpeg/png/webp/avif — handed to a tool as a photo. */
  sample?: boolean;
  /** Rendered by the shared tool-card frame: position (9 cells) only, no zoom. */
  positionOnly?: boolean;
  /** Shared with another page (the tool's card on /tools). */
  sharedWith?: string;
  /** Extra frames the same slot is painted in (banners, showcase). */
  frames?: { label: "wide" | "tablet" | "phone" | "tools"; ratio: string }[];
  /** A separate phone file is allowed (mobile_media_id). */
  mobile?: boolean;
  /** A separate tablet file is allowed (tablet_media_id) — the /home banners. */
  tablet?: boolean;
  /** A /home banner: three device frames, the phone shape and the dimming. */
  banner?: boolean;
  /** An animated GIF may fill it (the /home carousel tiles only). */
  gif?: boolean;
  /** The slot this one falls back to while empty (a /home carousel tile →
   *  its tool's card picture on /tools). */
  inherits?: string;
  /** Entity columns for a first write. `section` = a CMS page's own
   *  pictures (O nas: entity `about`). */
  entityType: "tool" | "workflow" | "category" | "global" | "section";
  entityId: string;
  slotName: string;
};

export type IceTextSpec = {
  /** The i18n key (also the element id). */
  key: string;
  /** Hard cap; the panel warns earlier, at about 1.5× the default length. */
  maxLength: number;
};

export type IceElementKind = "text" | "media" | "pair" | "samples";

export type IceElement = {
  /** Stable id: the i18n key for text, the slot key for media, `pair:<n>`,
   *  `samples:<tool>`. */
  id: string;
  kind: IceElementKind;
  /** ice.role.<role> */
  role: string;
  index?: number;
  text?: IceTextSpec;
  /** media: one slot; pair: [before, after]; samples: the tool's five. */
  slots?: IceSlotSpec[];
  /** How the editor finds a media element on the page (CSS selector). */
  dom?: string;
};

export type IceSection = { key: string; elements: IceElement[] };

export type IcePageType = "app" | "public" | "tool" | "cms";

export type IcePage = {
  key: string;
  /** Exact path (no trailing slash). */
  path: string;
  type: IcePageType;
  sections: IceSection[];
  /** Media groups that accept "Wgraj wiele". */
  bulk?: { key: string; slots: string[]; pairs?: boolean; refs?: boolean }[];
};

/* ── what the server hands the editor ─────────────────────────────────── */

export type IceTextState = {
  key: string;
  locale: IceLocale;
  defaultValue: string;
  override: string | null;
  updatedAt: string | null;
};

export type IceAsset = {
  id: string;
  kind: "image" | "video" | "file";
  url: string;
  posterUrl: string | null;
  title: string | null;
  alt: string | null;
  mime: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  variants: Record<string, string>;
  createdAt: string;
  usage: number;
};

export type IceSlotState = {
  key: string;
  exists: boolean;
  enabled: boolean;
  mediaType: "image" | "video";
  media: IceAsset | null;
  mobile: IceAsset | null;
  /** The tablet file (a banner's; elsewhere Admin → Media's). */
  tablet: IceAsset | null;
  poster: IceAsset | null;
  alt: string | null;
  altI18n: Partial<Record<IceLocale, string>>;
  fit: "cover" | "contain";
  position: string;
  crop: IceFrame | null;
  updatedAt: string | null;
};

export type IceVersion = {
  id: string;
  action: string;
  locale: IceLocale | null;
  before: unknown;
  after: unknown;
  createdAt: string;
  author: string | null;
};

export type IceCmsField = {
  /** `<blockId>|<path>` — the element id on a CMS page. */
  id: string;
  blockId: string;
  blockType: string;
  /** The field's number inside its block — what the page's marker carries. */
  n: number;
  /** Path inside the block's content, without the locale: ["title"],
   *  ["items", "2", "description"], ["fields", "hero.h1"], ["mediaUrl"]. */
  path: string[];
  /** `link` (Kontakt V2): a plain, unlocalised address — a channel's URL, a
   *  FAQ link, the company's NIP or e-mail — never painted as text, edited
   *  from "Widoczność i kolejność" and checked by `format`. */
  kind: "text" | "media" | "link";
  format?: IceLinkFormat;
  /** A channel's link: which channel (email, instagram, …) it belongs to. */
  channel?: string;
  /** Split into paragraphs on blank lines when painted. */
  multiline: boolean;
  /** Text: the published value per language (absent = not written). */
  values: Partial<Record<IceLocale, string>>;
  /** Media: the published URL. */
  url?: string;
  /** The block's draft updated_at, for compare-and-set. */
  base: string | null;
};

/** What a `link` field must be (lib/contact-page.ts): a channel's profile
 *  (its host decided by the channel's kind), a Messenger link, a FAQ link
 *  (/plany#faq-<existing question>, a page of the site or https), a NIP or an
 *  e-mail address. */
export type IceLinkFormat = "channel" | "messenger" | "faq" | "nip" | "email" | "page";

/** A picture slot a CMS section paints (the O nas page): a media_slots row,
 *  edited with the same panel as /home's — library, crop, phone file, clip. */
export type IceCmsSlot = { blockId: string; blockType: string; element: IceElement };

/**
 * One switch of a CMS page ("Widoczność"): a whole section, one item of it
 * (a tile, a card, a question) or one point of an item. Only the sections
 * built for it have switches (lib/about-page.ts).
 */
export type IceCmsToggle = {
  /** `<blockId>|<path joined by |>`; a section's own is `<blockId>|`. */
  id: string;
  blockId: string;
  blockType: string;
  /** [] = the section; ["items", "2"]; ["items", "0", "points", "1"]. */
  path: string[];
  /** What the list calls it: the item's title (or the section's heading) per
   *  language, as published. */
  label: Partial<Record<IceLocale, string>>;
  hidden: boolean;
  /** A text of it still holds a "[…]" placeholder: switched on, the page
   *  still leaves it out until the text is written. */
  placeholder: boolean;
  /** Kontakt V2: why a switched-on element is still not on the page — a
   *  channel without a valid link, a FAQ link to no existing question
   *  ("wymaga konfiguracji"), the company tile without a name. */
  note?: "no_link" | "needs_config" | "no_name";
  /** Kontakt V2: its place in a list that can be reordered (cmsMove). */
  move?: { list: "items" | "tiles"; index: number; count: number };
  /** The block's draft updated_at, for compare-and-set. */
  base: string | null;
};

export type IceCmsPage = {
  pageId: string;
  slug: string;
  path: string;
  title: string;
  launch: boolean;
  fields: IceCmsField[];
  /** Picture slots the page's sections paint (none on most CMS pages). */
  slots: IceCmsSlot[];
  /** Switches of the page's sections and items (none on most CMS pages). */
  toggles: IceCmsToggle[];
};

export type IceResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string; current?: unknown };

/** What the editor needs to know about the page it is on. */
export type IcePageInfo =
  | { kind: "registry"; page: IcePage; textKeys: string[] }
  | { kind: "cms"; cms: IceCmsPage };

export type IceTextInfo = {
  states: IceTextState[];
  /** Pages the same key renders on (a shared label changes everywhere). */
  pages: string[];
  maxLength: number;
};

export type IceUsage = { kind: string; key: string; label: string };

/* ── the launch page's PRZED/PO galleries (lib/server/ice/gallery.ts) ──── */

/**
 * One gallery as the panel edits it. Unlike every other ICE element it has a
 * DRAFT: the pairs live in a `launch_gallery` CMS block, so a save changes the
 * draft and only "Opublikuj" makes it public — the CMS's own publish, with a
 * version in the page history.
 */
export type IceGallery = {
  key: GalleryKey;
  /** The draft block, or null while the gallery was never saved. */
  blockId: string | null;
  /** The draft's section switch (cms_blocks.visible); true for a new one. */
  visible: boolean;
  draft: GalleryItem[];
  /** What visitors are shown now (the published snapshot's block). */
  published: GalleryItem[];
  /** The published section switch; null = never published. */
  publishedVisible: boolean | null;
  /** The draft differs from what is published (pairs or switch). */
  diverged: boolean;
  /** The draft block's updated_at — the compare-and-set base of a save. */
  updatedAt: string | null;
};

export type IceGalleryState = {
  pageId: string;
  galleries: IceGallery[];
  /** The launch block itself (the page's copy) has an unpublished builder
   *  draft: publishing the galleries would publish it too. */
  unpublishedLaunchDraft: boolean;
  /** Library facts of every picture the galleries use, by the URL a pair
   *  stores — thumbnails, sizes, zoom limits. A URL with no entry is a file
   *  the library no longer knows. */
  assets: Record<string, IceAsset>;
};

/** One distinct earlier state of a gallery, from the page's version history. */
export type IceGalleryVersion = {
  /** cms_page_versions.id — what "Przywróć do szkicu" names. */
  id: string;
  version: number;
  reason: string;
  label: string | null;
  createdAt: string;
  author: string | null;
  visible: boolean;
  items: GalleryItem[];
  /** sha256 of the state (switch + pairs); identical states are listed once. */
  fingerprint: string;
  /** The same state as the current draft / as what is published now. */
  isDraft: boolean;
  isPublished: boolean;
};

export type IceGallerySaveInput = { key: GalleryKey; items: GalleryItem[]; visible: boolean; base: string | null };

/** The server actions the editor calls — passed in, so a probe can swap them. */
export type IceTransport = {
  setEdit: (on: boolean, path: string) => Promise<IceResult<{ nonce: string | null }>>;
  page: (path: string) => Promise<IceResult<IcePageInfo>>;
  textState: (key: string) => Promise<IceResult<IceTextInfo>>;
  textSave: (input: { key: string; locale: IceLocale; value: string | null; base: string | null; action?: "save" | "reset" | "restore" }) => Promise<IceResult<{ updatedAt: string | null }>>;
  slotState: (keys: string[]) => Promise<IceResult<IceSlotState[]>>;
  slotSave: (input: { writes: IceSlotWrite[]; action: "save" | "restore" | "clear" | "bulk" }) => Promise<IceResult<{ updatedAt: Record<string, string> }>>;
  history: (input: { target: "text" | "slot" | "cms"; key: string; locale?: IceLocale | null; limit?: number }) => Promise<IceResult<IceVersion[]>>;
  pageHistory: (path: string) => Promise<IceResult<(IceVersion & { target: string; key: string })[]>>;
  library: (input: { kind?: "image" | "video"; q?: string; offset?: number }) => Promise<IceResult<IceAsset[]>>;
  usage: (mediaId: string) => Promise<IceResult<IceUsage[]>>;
  assets: (ids: string[]) => Promise<IceResult<IceAsset[]>>;
  uploadTicket: (input: { name: string; size: number; type: string }) => Promise<IceResult<{ path: string }>>;
  registerUpload: (input: { path: string; name: string }) => Promise<IceResult<IceAsset>>;
  cmsMap: (path: string) => Promise<IceResult<IceCmsPage>>;
  cmsSave: (input: { blockId: string; path: string[]; locale: IceLocale | null; value: string; expected: string | null; base: string | null; action?: "save" | "restore" }) => Promise<IceResult<{ updatedAt: string }>>;
  /** Switch a section, an item or a point of a CMS page on or off — live,
   *  with a page version, like cmsSave. */
  cmsVisibility: (input: IceCmsVisibilityInput) => Promise<IceResult<{ updatedAt: string }>>;
  /** Kontakt V2: one channel card or FAQ link moved to another place, live,
   *  with a page version (cms_inline_move, 0153). */
  cmsMove: (input: IceCmsMoveInput) => Promise<IceResult<{ updatedAt: string }>>;
  /* The launch page's galleries: draft → publish, with a history. */
  galleryState: (path: string) => Promise<IceResult<IceGalleryState>>;
  gallerySave: (input: IceGallerySaveInput) => Promise<IceResult<{ blockId: string; updatedAt: string }>>;
  /** Publishes the WHOLE launch page (every gallery and the page's copy). */
  galleryPublish: (input: { confirmLaunchDraft?: boolean }) => Promise<IceResult<{ version: number; publishedAt: string }>>;
  galleryDiscard: (input: { key: GalleryKey; base: string | null }) => Promise<IceResult<{ updatedAt: string }>>;
  galleryVersions: (input: { key: GalleryKey }) => Promise<IceResult<{ versions: IceGalleryVersion[]; assets: Record<string, IceAsset> }>>;
  galleryRestore: (input: { key: GalleryKey; version: string; base: string | null }) => Promise<IceResult<{ blockId: string; updatedAt: string }>>;
  /* /home's layout (0170): sections, lists, their order and visibility —
     one document, written whole with compare-and-set, with a history. */
  homeLayoutState: () => Promise<IceResult<IceHomeLayout>>;
  homeLayoutSave: (input: { doc: unknown; base: string | null; action?: "save" | "restore" }) => Promise<IceResult<IceHomeLayout>>;
  /** Where the browser puts an uploaded file. Absent = Supabase Storage (the
   *  real editor); a probe passes its own so nothing leaves the page. */
  putFile?: (path: string, file: File) => Promise<boolean>;
};

/** /home's layout as stored, with the updated_at a save must name. */
export type IceHomeLayout = { layout: HomeLayout; updatedAt: string | null };

export type IceCmsVisibilityInput = { blockId: string; path: string[]; hidden: boolean; base: string | null };

export type IceCmsMoveInput = { blockId: string; list: "items" | "tiles"; from: number; to: number; base: string | null };

export type IceSlotWrite = {
  key: string;
  mediaType: "image" | "video";
  mediaId: string | null;
  mobileMediaId: string | null;
  /** Only for a slot with `tablet` (a banner). Absent = the server keeps the
   *  tablet file as before (with its picture). */
  tabletMediaId?: string | null;
  posterMediaId: string | null;
  alt: string | null;
  altI18n: Partial<Record<IceLocale, string>>;
  fit: "cover" | "contain";
  position: string;
  crop: IceFrame | null;
  base: string | null;
};
