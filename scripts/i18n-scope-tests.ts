/**
 * WHICH TRANSLATIONS EACH SURFACE ACTUALLY NEEDS — computed, then enforced.
 *
 * THE PROBLEM. `app/layout.tsx` handed the ENTIRE dictionary to a client
 * component, so every document GrovBase serves — the landing page included —
 * carried all 87 namespaces inlined in its HTML. A visitor reading the terms of
 * service downloaded the newsletter campaign builder's labels, the CRM's, the
 * AI cost table's. Not as a cached file that a second page could reuse: inline,
 * in the RSC payload, again on every navigation that re-renders the root.
 *
 * THE FIX (lib/i18n/scopes.ts) splits that payload three ways — what the public
 * pages need, what the signed-in app adds, what /admin adds — and each layout
 * serialises only its own share.
 *
 * WHY THIS FILE EXISTS. Sending less is only safe if "less" is still
 * everything that surface renders. A namespace left out does not throw: `t()`
 * falls back to humanizeKey and a Polish label quietly turns into an English
 * word. That is a visible regression that no type check can catch and that
 * nobody notices until a customer does.
 *
 * So the split is not hand-maintained. This script re-derives it from the
 * import graph — every route file, everything it imports, transitively — and
 * fails if the committed manifest is not EXACTLY what the code needs.
 *
 *   npm run test:i18n:scopes            check
 *   npm run test:i18n:scopes -- --write regenerate lib/i18n/scopes.ts
 *
 * IT LOOKS FOR KEYS, NOT FOR `t(` CALLS, AND THAT DISTINCTION IS THE WHOLE
 * POINT. The first version of this script matched `t("ns.key")` and nothing
 * else. This codebase passes translation keys around as values constantly —
 * `lib/features.ts` stores `nameKey: "topnav.home"` in a registry,
 * `lib/tool-search.ts` builds `` `toolsearch.${f.key}.desc` `` into an object,
 * `lib/relative-time.ts` returns `"time.minutes"`, `lib/roles.ts` maps roles to
 * `"roles.admin"` — and the component at the other end just calls `t(entry.x)`.
 * There are well over a hundred such sites. Matching call syntax found none of
 * them and produced a manifest that was green while four surfaces rendered
 * humanised English. So the scan now takes EVERY string or template literal in
 * the file whose first dotted segment names a real namespace.
 *
 * That over-includes: a notification type like "credits.purchased" is not a
 * translation key but looks exactly like one. Over-including costs bytes.
 * Under-including costs correctness. The trade is deliberate and one-way.
 *
 * Server components are also not the risk here — they render with the full
 * dictionary and never serialise it — so the analysis is a superset twice over.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "fs";
import { gzipSync } from "zlib";
import { join, dirname, resolve, relative } from "path";
import { SCOPES as COMMITTED } from "../lib/i18n/scopes";
import { pickEntries, mergeDict } from "../lib/i18n/scope-pick";

const ROOT = process.cwd();
const WRITE = process.argv.includes("--write");

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ ${name}${detail ? `\n      ${detail}` : ""}`); }
}

/* ── reading a source file the way JavaScript reads it ─────────────────────
 * Comments are not code. `lib/i18n/t.ts` explains itself with an example key
 * from the admin panel; taking that prose literally put 19 KB of admin
 * translations onto the landing page. So the scan walks the file tracking
 * string, template and comment state instead of running a regex over the raw
 * text. `//` and `/*` outside a string are always comments in valid
 * JavaScript, which is what makes this tractable — the only thing that could
 * fool it is a regex literal containing one, and there is none in this tree
 * (the fixtures below pin the behaviour either way). */
function stripComments(src: string): string {
  let out = "";
  // Template literals nest: `a ${cond ? "x" : `y`} b`. A stack, not a flag.
  const stack: string[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    const next = src[i + 1];
    const top = stack[stack.length - 1];

    if (top === "//") {
      if (c === "\n") { stack.pop(); out += c; }
      continue;
    }
    if (top === "/*") {
      if (c === "*" && next === "/") { stack.pop(); i++; }
      else if (c === "\n") out += c; // keep line numbers honest
      continue;
    }
    if (top === "'" || top === '"' || top === "`") {
      out += c;
      if (c === "\\") { out += src[i + 1] ?? ""; i++; continue; }
      if (c === top) stack.pop();
      else if (top === "`" && c === "$" && next === "{") { out += next; i++; stack.push("${"); }
      continue;
    }
    // Ordinary code, or inside a template's ${ … } hole.
    if (c === "/" && next === "/") { stack.push("//"); i++; continue; }
    if (c === "/" && next === "*") { stack.push("/*"); i++; continue; }
    out += c;
    if (c === "'" || c === '"' || c === "`") stack.push(c);
    else if (c === "}" && top === "${") stack.pop();
    else if (c === "{" && top === "${") stack.push("{");
    else if (c === "}" && top === "{") stack.pop();
  }
  return out;
}

/* ── the import graph ──────────────────────────────────────────────────── */

const IMPORT = /(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g;
/** Any string or template whose first dotted segment could be a namespace.
 *  `${` is allowed after the dot so `` `toolsearch.${key}.desc` `` counts. */
const KEY_LIKE = /["'`]([A-Za-z0-9_]+)\.[A-Za-z0-9_${]/g;
/** `t(`${prefix}.${o}`)` — the namespace itself is a variable, so NOTHING can
 *  see it statically. Rare, and each one has to be justified by hand. */
const T_INTERPOLATED = /\bt\(\s*`\$\{/;

/** Files that build a key from a namespace this script cannot read, and why
 *  that is safe anyway. A new entry here is a decision, not a formality. */
const INTERPOLATED_ALLOWED = new Map([
  // Every `prefix` passed to its <Choice> is a literal "cms.*" string prop
  // (lines 37-138), so the scan above sees `cms` regardless, and `cms` is in
  // the root scope because the public page renderer needs it.
  ["components/admin/cms/style-panel.tsx", "all prefixes are literal cms.* props"],
]);

function resolveImport(spec: string, from: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null; // a package, not ours
  for (const c of [`${base}.tsx`, `${base}.ts`, join(base, "index.tsx"), join(base, "index.ts")]) {
    try { if (statSync(c).isFile()) return c; } catch { /* next candidate */ }
  }
  return null;
}

const stripped = new Map<string, string>();
function source(file: string): string {
  let s = stripped.get(file);
  if (s === undefined) { s = stripComments(readFileSync(file, "utf8")); stripped.set(file, s); }
  return s;
}

type Scanned = { namespaces: Set<string>; deps: string[]; interpolated: boolean };
const scanned = new Map<string, Scanned>();
function scan(file: string): Scanned {
  const hit = scanned.get(file);
  if (hit) return hit;
  const src = source(file);
  const namespaces = new Set<string>();
  KEY_LIKE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = KEY_LIKE.exec(src)) !== null) {
    // Back up one character: a match consumes the delimiter of the NEXT
    // literal in `"a.b" + "c.d"`, which would skip every other key.
    KEY_LIKE.lastIndex -= 1;
    if (known(m[1]!)) namespaces.add(m[1]!);
  }
  const deps: string[] = [];
  // TYPE-ONLY IMPORTS SHIP NOTHING. `import type` is erased by the compiler,
  // so following it would charge a client surface with namespaces it never
  // loads (the public landing reuses the before/after slider, whose file
  // imports server types for its props).
  const runtime = src.replace(/(^|\n)\s*(?:import|export)\s+type\s[^;]*?from\s+["'][^"']+["'];?/g, "$1");
  IMPORT.lastIndex = 0;
  while ((m = IMPORT.exec(runtime)) !== null) {
    const r = resolveImport(m[1]!, file);
    if (r) deps.push(r);
  }
  const out = { namespaces, deps, interpolated: T_INTERPOLATED.test(src) };
  scanned.set(file, out);
  return out;
}

function closure(
  entries: string[],
  /**
   * Files the walk must NOT enter.
   *
   * A subtree that serves a different scope than the route that renders it is
   * not part of that route's payload — it wraps itself in <I18nScope> and asks
   * for its own dictionary. Walking into it anyway would charge the public
   * surface for namespaces only that subtree receives, which is how a correct
   * page ends up demanding seventeen namespaces on every other page.
   */
  stopAt: ReadonlySet<string> = new Set(),
): { namespaces: Set<string>; files: Set<string>; interpolated: string[] } {
  const files = new Set<string>();
  const namespaces = new Set<string>();
  const interpolated: string[] = [];
  const stack = [...entries];
  while (stack.length) {
    const f = stack.pop()!;
    if (files.has(f) || stopAt.has(f)) continue;
    files.add(f);
    const s = scan(f);
    for (const n of s.namespaces) namespaces.add(n);
    if (s.interpolated) interpolated.push(relative(ROOT, f));
    stack.push(...s.deps);
  }
  return { namespaces, files, interpolated };
}

/* ── the three surfaces ────────────────────────────────────────────────── */

const ROUTE_FILE = /^(page|layout|template|error|global-error|loading|not-found|default)\.tsx$/;
/** Route handlers and server actions render no UI and never see the provider;
 *  they translate with the full server-side dictionary. Anchored to the two
 *  top-level directories on purpose — a future app/admin/actions/page.tsx is a
 *  screen, not a server-action folder, and must not be skipped. */
const NOT_A_ROUTE = new Set(["app/api", "app/actions"]);

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      if (!NOT_A_ROUTE.has(relative(ROOT, p))) routeFiles(p, out);
    } else if (ROUTE_FILE.test(entry)) out.push(p);
  }
  return out;
}

const dict = JSON.parse(readFileSync(join(ROOT, "lib/i18n/dictionaries/pl.json"), "utf8")) as Record<string, unknown>;
function known(n: string) { return Object.hasOwn(dict, n); }
const bytes = (names: Iterable<string>) =>
  [...names].reduce((s, n) => s + JSON.stringify(dict[n]).length, 0);
/** What the browser actually pulls down. Measured, not assumed: this
 *  dictionary compresses about 2.9x, not the "roughly a fifth" that gets
 *  quoted for prose. Reporting the decoded figure as "transfer" overstates
 *  the saving by three times. */
const wire = (names: Iterable<string>) =>
  gzipSync(Buffer.from(JSON.stringify(Object.fromEntries([...names].map((n) => [n, dict[n]]))), "utf8"), { level: 9 }).length;

const all = routeFiles(join(ROOT, "app"));
const isAdmin = (f: string) => relative(ROOT, f).startsWith("app/admin");
const isApp = (f: string) => relative(ROOT, f).startsWith("app/(app)");

/** The root layout wraps everything, so its own namespaces belong to the root
 *  scope no matter which surface is rendering. */
const rootEntries = all.filter((f) => !isAdmin(f) && !isApp(f));
const appEntries = all.filter(isApp);
const adminEntries = all.filter(isAdmin);

/**
 * APP-SCOPED SUBTREES RENDERED FROM A PUBLIC ROUTE.
 *
 * "/" can be the product itself (cms_pages.kind = 'app', migration 0116), and
 * the product wears the application's own top bar. That bar speaks the `app`
 * scope, so the subtree asks for it with <I18nScope> exactly the way
 * app/(app)/layout.tsx does — and therefore belongs to the APP surface for
 * accounting, even though a public route file imports it.
 *
 * Each entry is a boundary in both directions: the root walk stops there, and
 * the app walk starts there. Miss the first half and every public page pays
 * for the bar; miss the second and the namespaces it needs are in no scope at
 * all, which renders humanised English keys into the product's front door.
 *
 * Section D below proves each one really does wrap itself.
 */
const APP_SCOPED_SUBTREES = [
  join(ROOT, "components/home/product-surface.tsx"),
  // The public cennik (/plany) wears the same bar and speaks the same scope.
  join(ROOT, "components/plan/pricing-surface.tsx"),
  // THE CUSTOMER APP'S CHROME: app/(app)/layout.tsx renders it for every
  // customer screen, and the informational pages (O nas, FAQ, Kontakt, the
  // legal documents) render it around their own content for a signed-in
  // customer. It requests the `app` scope and wraps itself in <I18nScope>.
  join(ROOT, "components/layout/app-chrome.tsx"),
];

/**
 * SERVER-ONLY MODULES THAT HOLD KEYS AS DATA, NOT AS COPY TO SEND.
 *
 * lib/i18n/server.ts lays the visual editor's overrides over the dictionary
 * (lib/server/ice/dictionary.ts), and that layer reads the editor's registry —
 * hundreds of key literals that decide which keys may be overridden, not which
 * namespaces any client receives. A server-only module renders nothing and
 * ships nothing, so the walk stops at it; section G proves each entry really
 * is server-only, so this list cannot become a way to hide a component.
 */
const SERVER_ONLY_BOUNDARIES = [
  ...readdirSync(join(ROOT, "lib/server/ice"))
    .filter((f) => f.endsWith(".ts"))
    .sort()
    .map((f) => join(ROOT, "lib/server/ice", f)),
  // The media-slot loader (O nas V2 reads the about page's pictures through
  // it): behind it sits the slot registry, whose Admin → Media labels and
  // tool-card names are keys as DATA — a public page receives resolved file
  // URLs from it, never a label.
  join(ROOT, "lib/server/media-slots.ts"),
];

/**
 * THE VISUAL EDITOR'S OWN SUBTREE.
 *
 * The root layout mounts the editor's gate for admins only; the gate wraps its
 * subtree in <I18nScope> with the `ice` scope, and the editor itself is a lazy
 * chunk below it. Its namespaces therefore belong to no customer surface: the
 * root, app and admin walks all stop at the gate, and the ice walk starts
 * there. Section D proves the gate wraps itself.
 */
const ICE_SCOPED_SUBTREES = [
  join(ROOT, "components/ice/ice-gate.tsx"),
  // FAQ V1: the FAQ editor in Strony WWW → FAQ is the same component as the
  // editor's "FAQ" panel, and wraps itself in the same scope.
  join(ROOT, "components/admin/faq/faq-editor-scope.tsx"),
];

/**
 * THE PUBLIC FRONT DOOR'S OWN SCOPE (V4.02).
 *
 * "/" (and /start) is the customer's Start in the guest shell. Until V4.02 it
 * asked for the whole `app` scope — the signed-in app's 54 namespaces, 170 KB
 * inline in every landing-page document — although its client parts (the bar,
 * the dock, the tiles, the search) render a small share of them. It now asks
 * for `home`: what THIS file's import graph uses, as key paths, on top of the
 * root scope. Same rules as APP_SCOPED_SUBTREES: the root walk stops here, the
 * home walk starts here, and section D proves the file wraps itself.
 */
const HOME_SCOPED_SUBTREES = [
  join(ROOT, "components/seller-home/public-home.tsx"),
];

/**
 * THE MANIFEST ITSELF (V4.02). lib/i18n/scopes.ts lists key paths
 * ("cms.contact") — key-shaped literals that are a list of what to send, not
 * copy anyone renders. Walking into it would make every surface need every
 * path every other surface needs. Only the server-only lib/i18n/server.ts
 * imports it (section G checks), so it reaches no client.
 */
const MANIFEST = join(ROOT, "lib/i18n/scopes.ts");

const BOUNDARIES = new Set([...SERVER_ONLY_BOUNDARIES, ...ICE_SCOPED_SUBTREES, MANIFEST]);
const rootClosure = closure(rootEntries, new Set([...APP_SCOPED_SUBTREES, ...HOME_SCOPED_SUBTREES, ...BOUNDARIES]));
const appClosure = closure([...appEntries, ...APP_SCOPED_SUBTREES, join(ROOT, "app/layout.tsx")], BOUNDARIES);
const adminClosure = closure([...adminEntries, join(ROOT, "app/layout.tsx")], BOUNDARIES);
const iceClosure = closure([...ICE_SCOPED_SUBTREES], new Set([...SERVER_ONLY_BOUNDARIES, MANIFEST]));
const homeClosure = closure([...HOME_SCOPED_SUBTREES], BOUNDARIES);

/* ── key paths, not just namespaces (V4.02) ─────────────────────────────
 * A namespace is a filing unit: `cms` holds the four strings a public page
 * shows next to the CMS editor's 50 KB, `admin` the command palette's two
 * next to the whole panel's. So for the surfaces a visitor downloads (root,
 * home) each namespace is narrowed to the key paths the walked files spell
 * out — with the same literal scan as above, and the same one-way trade:
 *
 *   "cms.contact.title"      → the key itself
 *   "cms.blocks." + x        → the whole `cms.blocks` subtree
 *   `cms.blocks.${x}.title`  → the whole `cms.blocks` subtree
 *   `cms.block${n}`          → the segment is computed: everything above it
 *   `cms.${x}`, "cms." + x   → nothing is literal: the WHOLE namespace
 *
 * So a key is dropped only when no walked file spells any part of it below
 * the namespace — and then the namespace-level scan would have had nothing to
 * go on either; section H checks every spelled key resolves to the same
 * string it does in the full dictionary. The signed-in surfaces (app, admin,
 * ice) keep whole namespaces for everything the root does not carry, exactly
 * as before; for a namespace the root carries only in part they add the
 * whole namespace on top: their payload is what it was before V4.02.
 */
function usedPaths(files: Iterable<string>, ns: string): Set<string> | null {
  const out = new Set<string>();
  const re = new RegExp(`["'\`]${ns}((?:\\.[A-Za-z0-9_-]+)*)(\\.?)(\\$\\{)?`, "g");
  for (const f of files) {
    const src = source(f);
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const path = (m[1] ?? "").slice(1);
      const dot = m[2] === ".";
      const hole = m[3] === "${";
      if (!path) {
        if (dot || hole) return null; // `ns.${x}`, "ns." + x, `ns${x}` — nothing literal below the namespace
        continue; // the bare word, e.g. "tools" — not a key
      }
      if (hole && !dot) {
        // `ns.a.b${x}` — the last segment is computed; keep everything above it
        const segs = path.split(".");
        segs.pop();
        if (segs.length === 0) return null;
        out.add(segs.join("."));
      } else {
        out.add(path); // a key, or a literal prefix ("ns.a." + x, `ns.a.${x}`)
      }
    }
  }
  return out;
}
/** Drops a path already inside a shorter one ("a.b" under "a"). */
function collapse(paths: Iterable<string>): string[] {
  const sorted = [...new Set(paths)].sort();
  return sorted.filter((p) => !sorted.some((q) => q !== p && p.startsWith(`${q}.`)));
}
/** What a surface needs: "ns" (all of it) or "ns.path" entries. */
function needs(cl: { namespaces: Set<string>; files: Set<string> }): string[] {
  const out: string[] = [];
  for (const ns of [...cl.namespaces].sort()) {
    const paths = usedPaths(cl.files, ns);
    if (paths === null || paths.size === 0) out.push(ns);
    else for (const p of collapse(paths)) out.push(`${ns}.${p}`);
  }
  return out;
}
/** Is `want` ("ns" or "ns.path") inside one of `entries`? */
const covered = (entries: readonly string[], want: string) =>
  entries.some((e) => want === e || want.startsWith(`${e}.`));
const nsOf = (e: string) => e.split(".")[0]!;

const needRoot = needs(rootClosure);
const rootWhole = new Set(needRoot.filter((e) => !e.includes(".")));
const rootNs = new Set(needRoot.map(nsOf));
/** A delta on top of the root: what the surface needs that the root lacks.
 *  `project` = narrow the surface's own namespaces to key paths too (home);
 *  otherwise they stay whole (app, admin, ice — unchanged by V4.02). */
function delta(cl: { namespaces: Set<string>; files: Set<string> }, project: boolean): string[] {
  const out: string[] = [];
  for (const want of needs(cl)) {
    const ns = nsOf(want);
    if (rootWhole.has(ns)) continue;
    // The signed-in surfaces keep WHOLE namespaces, exactly as before V4.02 —
    // also the ones the root now sends only in part: their dictionary is what
    // it was, only the visitor's pages are narrowed.
    if (!project) { if (!out.includes(ns)) out.push(ns); continue; }
    if (!covered(needRoot, want) && !covered(out, want)) out.push(want);
  }
  return collapse(out);
}
const needApp = delta(appClosure, false);
const needAdmin = delta(adminClosure, false);
const needIce = delta(iceClosure, false);
const needHome = delta(homeClosure, true);

/* ── report, then enforce ──────────────────────────────────────────────── */

const total = bytes(Object.keys(dict));
/** Entries ("ns" or "ns.path") measured as they are serialised. */
const sizeOf = (entries: readonly string[]) => JSON.stringify(pickEntries(dict, entries)).length;
const wireOf = (entries: readonly string[]) =>
  gzipSync(Buffer.from(JSON.stringify(pickEntries(dict, entries)), "utf8"), { level: 9 }).length;
console.log("MEASURED DICTIONARY PAYLOAD (pl). Three different numbers, kept apart");
console.log("on purpose: WIRE is what is transferred, DECODED is what the browser");
console.log("holds and what React must parse. Neither is the other.\n");
console.log(`  ${"".padEnd(34)} ${"decoded".padStart(8)} ${"gzip".padStart(7)}   share`);
const row = (label: string, entries: string[]) =>
  console.log(`  ${label.padEnd(34)} ${String(sizeOf(entries)).padStart(8)} ${String(wireOf(entries)).padStart(7)}` +
    `   ${((100 * sizeOf(entries)) / total).toFixed(0).padStart(3)}%  (${String(entries.length).padStart(3)} entries)`);
row("whole dictionary (before)", Object.keys(dict));
row("public pages carry", needRoot);
row("+ the front door (/, /start) adds", needHome);
row("+ signed-in app adds", needApp);
row("+ /admin adds", needAdmin);
row("+ visual editor (admins) adds", needIce);
row("front door total", [...needRoot, ...needHome]);
row("app surface total", [...needRoot, ...needApp]);
row("admin surface total", [...needRoot, ...needAdmin]);

console.log("\nA. THE SCANNER READS THE FILE THE WAY JAVASCRIPT DOES");
/** Fixtures, because everything below depends on this one function and a
 *  tokenizer that quietly ate code would make every check a lie. */
const FIXTURES: Array<[string, string, string]> = [
  ["a line comment is not code", `// see "nav.home"\nconst a = "cms.x";`, "cms"],
  ["a block comment is not code", `/* t("admin.y") */ const a = "cms.x";`, "cms"],
  ["a comment marker inside a string is not a comment", `const u = "https://x"; const a = "cms.x";`, "cms"],
  ["a template hole does not end the file", "const a = `tpl.${x}`; const b = \"cms.x\";", "tpl,cms"],
  ["a nested template is tracked", "const a = `${cond ? `nav.a` : \"cms.b\"}`;", "nav,cms"],
  ["adjacent literals are both seen", `const a = "nav.a" + "cms.b";`, "nav,cms"],
];
for (const [label, src, expected] of FIXTURES) {
  const found: string[] = [];
  const clean = stripComments(src);
  KEY_LIKE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = KEY_LIKE.exec(clean)) !== null) { KEY_LIKE.lastIndex -= 1; if (known(m[1]!)) found.push(m[1]!); }
  check(label, found.join(",") === expected, `expected ${expected}, found ${found.join(",") || "nothing"}`);
}

console.log("\nB. THE COMMITTED MANIFEST IS WHAT THE CODE NEEDS");

if (WRITE) {
  writeFileSync(join(ROOT, "lib/i18n/scopes.ts"), render(needRoot, needApp, needAdmin, needIce, needHome));
  console.log("  (rewrote lib/i18n/scopes.ts — re-run without --write to verify)");
}

// The EXPORTED value, not the file's text. A manifest that reads correctly but
// exports `{ root, app: root, admin }` would pass any regex over the source
// while the app surface silently lost 40 namespaces.
const exported = {
  root: [...COMMITTED.root] as string[],
  app: [...COMMITTED.app] as string[],
  admin: [...COMMITTED.admin] as string[],
  ice: [...(COMMITTED as { ice?: readonly string[] }).ice ?? []] as string[],
  home: [...(COMMITTED as { home?: readonly string[] }).home ?? []] as string[],
};
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const diff = (want: string[], got: string[]) => {
  const missing = want.filter((n) => !got.includes(n));
  const extra = got.filter((n) => !want.includes(n));
  return [missing.length ? `MISSING (these render as humanised English): ${missing.join(", ")}` : "",
    extra.length ? `unused: ${extra.join(", ")}` : ""]
    .filter(Boolean).join("  |  ") || "order differs";
};

check("root scope matches the public surface", same(needRoot, exported.root), diff(needRoot, exported.root));
check("app scope matches the signed-in surface", same(needApp, exported.app), diff(needApp, exported.app));
check("admin scope matches the admin surface", same(needAdmin, exported.admin), diff(needAdmin, exported.admin));
check("ice scope matches the visual editor's subtree", same(needIce, exported.ice), diff(needIce, exported.ice));
check("home scope matches the front door's subtree", same(needHome, exported.home), diff(needHome, exported.home));

const coverage = (surface: string, need: string[], scope: string[]) => {
  const uncovered = need.filter((n) => !covered(exported.root, n) && !covered(scope, n));
  check(`every key path the ${surface} renders reaches it`, uncovered.length === 0, uncovered.join(", "));
};
coverage("public surface", needs(rootClosure), []);
coverage("front door", needs(homeClosure), exported.home);
coverage("signed-in app", needs(appClosure), exported.app);
coverage("/admin", needs(adminClosure), exported.admin);
coverage("visual editor", needs(iceClosure), exported.ice);

console.log("\nC. NOTHING IS SENT TWICE, AND NOTHING NAMED IS IMAGINARY");
const dup = [...exported.app, ...exported.admin, ...exported.ice, ...exported.home].filter((n) => covered(exported.root, n));
check("nothing the root already sends is sent again by a delta", dup.length === 0, dup.join(", "));
const ghosts = [...exported.root, ...exported.app, ...exported.admin, ...exported.ice, ...exported.home]
  .filter((n) => !known(nsOf(n)));
check("every namespace in the manifest exists in the dictionary", ghosts.length === 0, ghosts.join(", "));

console.log("\nD. EACH LAYOUT ASKS FOR ITS OWN SCOPE AND WRAPS ITS OWN SUBTREE");
/** None of this is type-checked: swapping two scope names, or deleting a
 *  wrapper, compiles cleanly and silently drops a surface to the root scope. */
const WIRING: Array<[string, string, string]> = [
  ["app/layout.tsx", "root", "I18nProvider"],
  // app/(app)/layout.tsx asks for the `app` scope through its chrome
  // (components/layout/app-chrome.tsx — in APP_SCOPED_SUBTREES, checked below).
  ["app/admin/layout.tsx", "admin", "I18nScope"],
  // THE OTHER HALF OF APP_SCOPED_SUBTREES. The accounting above stops the root
  // walk at this file on the strength of a promise that it serves the `app`
  // scope itself. If that promise is ever broken — the wrapper deleted, the
  // scope name changed — the namespaces it needs would be in NO scope and the
  // product's front door would render humanised English keys, silently. This
  // is the check that makes the promise enforceable.
  ...APP_SCOPED_SUBTREES.map((f): [string, string, string] =>
    [relative(ROOT, f), "app", "I18nScope"]),
  ...ICE_SCOPED_SUBTREES.map((f): [string, string, string] =>
    [relative(ROOT, f), "ice", "I18nScope"]),
  ...HOME_SCOPED_SUBTREES.map((f): [string, string, string] =>
    [relative(ROOT, f), "home", "I18nScope"]),
];
for (const [file, scope, component] of WIRING) {
  let src = "";
  try { src = readFileSync(join(ROOT, file), "utf8"); } catch { /* reported */ }
  check(`${file} requests the "${scope}" scope`,
    new RegExp(`getScopedDictionary\\(\\s*["']${scope}["']`).test(src),
    "the scope name is a plain string — nothing else would catch a swap");
  check(`${file} wraps its subtree in <${component}>`,
    new RegExp(`<${component}[\\s>]`).test(src) && new RegExp(`</${component}>`).test(src),
    "without the wrapper this surface silently falls back to the root scope");
}

console.log("\nE. EVERY KEY'S NAMESPACE IS STILL VISIBLE TO THIS ANALYSIS");
const interpolated = [...new Set([...rootClosure.interpolated, ...appClosure.interpolated, ...adminClosure.interpolated, ...iceClosure.interpolated, ...homeClosure.interpolated])].sort();
const unexpected = interpolated.filter((f) => !INTERPOLATED_ALLOWED.has(f));
check("no new file builds a key from a namespace held in a variable",
  unexpected.length === 0,
  `${unexpected.join(", ")}\n      A key like t(\`\${prefix}.x\`) cannot be traced. Either make the\n      namespace literal, or add the file to INTERPOLATED_ALLOWED with the\n      reason its namespace is covered anyway.`);

console.log("\nF. THE KEYS THAT ARE PASSED AROUND AS VALUES STILL RESOLVE");
/** Every one of these reached its component as a variable, so the first
 *  version of this script could not see any of them and shipped a manifest
 *  that rendered them as English. They are pinned here by hand, against the
 *  dictionary each surface actually receives, so the claim is about the
 *  product and not about the analysis that produced the manifest. */
const VALUE_KEYS: Array<[string, "root" | "app" | "admin" | "home", string, string]> = [
  // V4.02 — the front door's own scope: the search, the menus, the category
  // names all reach the guest's bar as values.
  ["toolsearch.image_moda.desc", "home", "lib/tool-search.ts -> command-palette", "the guest's search subtitles"],
  ["cats.moda", "home", "lib/features.ts -> mega menu", "category names on the front door"],
  ["mega.engine", "home", "lib/features.ts -> mega menu", "tool names in the guest's menu"],
  ["topnav.home", "home", "lib/features.ts -> topbar", "module names in the guest's bar"],
  ["toolsearch.image_moda.desc", "app", "lib/tool-search.ts -> command-palette", "the search modal's subtitles"],
  ["toolsearch.image_moda.words", "app", "lib/tool-search.ts -> command-palette", "what the search matches Polish queries against"],
  ["models.badge.recommended", "app", "lib/model-badge.ts -> model-select", "the badge on an AI model chip"],
  ["cats.moda", "app", "lib/features.ts -> feature gates", "category names"],
  ["topnav.home", "admin", "lib/features.ts -> tool-registry", "module names in Admin → Narzędzia i silniki"],
  ["mega.engine", "admin", "lib/features.ts -> tool-registry", "tool names in Admin → AI"],
  ["video.title", "admin", "lib/features.ts -> tool-registry", "the Wideo row"],
  ["time.minutes", "admin", "lib/relative-time.ts -> RelativeTime", "every relative timestamp in /admin"],
  ["roles.admin", "admin", "lib/roles.ts -> admin-sidebar", "the role badge"],
  ["tpl.credits", "admin", "lib/server/message-templates.ts", "message template labels"],
];
/** The same walk lib/i18n/t.ts does, over the same merged dictionary the
 *  surface's providers produce. */
const lookup = (d: Record<string, unknown>, key: string): string | undefined => {
  const parts = key.split(".");
  let node: unknown = d;
  for (let i = 0; i < parts.length; i++) {
    if (!node || typeof node !== "object") return undefined;
    const obj = node as Record<string, unknown>;
    const rest = parts.slice(i).join(".");
    if (typeof obj[rest] === "string") return obj[rest] as string;
    node = obj[parts[i]!];
  }
  return typeof node === "string" ? node : undefined;
};
/** Exactly what the providers produce: the root, deep-merged with a delta. */
const scopedDict = (scope: "root" | "app" | "admin" | "ice" | "home") =>
  scope === "root"
    ? pickEntries(dict, exported.root)
    : mergeDict(pickEntries(dict, exported.root), pickEntries(dict, exported[scope]));
for (const [key, scope, where, what] of VALUE_KEYS) {
  const full = lookup(dict as Record<string, unknown>, key);
  const scoped = lookup(scopedDict(scope), key);
  check(`${key} resolves on the ${scope} surface — ${what}`,
    scoped !== undefined && scoped === full,
    `${where}: the full dictionary says ${JSON.stringify(full)}, this surface gets ` +
    `${scoped === undefined ? "nothing (t() would humanise the key)" : JSON.stringify(scoped)}`);
}

console.log("\nG. A SERVER-ONLY BOUNDARY IS REALLY SERVER-ONLY");
for (const f of SERVER_ONLY_BOUNDARIES) {
  const src = readFileSync(f, "utf8");
  check(`${relative(ROOT, f)} imports "server-only"`, /^import "server-only";/m.test(src));
  // A `.ts` file cannot hold JSX at all (the compiler refuses it), so the
  // extension is the proof that it renders nothing; a markup regex would
  // mistake TypeScript generics (`Promise<X>`) for elements.
  check(`${relative(ROOT, f)} is not a client module and renders nothing`,
    !/["']use client["']/.test(src) && f.endsWith(".ts") && !f.endsWith(".d.ts"));
}

console.log("\nH. EVERY KEY A SURFACE SPELLS OUT RESOLVES THERE EXACTLY AS IN THE FULL DICTIONARY");
/** The key-path narrowing (V4.02) is only safe if nothing it kept out is
 *  reachable: every literal key and every literal prefix in each surface's
 *  files must resolve, leaf by leaf, to the same string the full dictionary
 *  holds. */
const leaves = (node: unknown, prefix: string, out: string[]) => {
  if (typeof node === "string") out.push(prefix);
  else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) leaves(v, `${prefix}.${k}`, out);
};
for (const [surface, cl] of [["root", rootClosure], ["home", homeClosure], ["app", appClosure], ["admin", adminClosure], ["ice", iceClosure]] as const) {
  const scoped = scopedDict(surface);
  let keys = 0;
  const wrong: string[] = [];
  for (const want of needs(cl)) {
    const ns = nsOf(want);
    const fullNode = want.includes(".") ? undefined : dict[ns];
    const list: string[] = [];
    if (fullNode !== undefined) leaves(fullNode, ns, list);
    else if (lookup(dict, want) !== undefined) list.push(want);
    else {
      // a prefix: every leaf under it, in both lookup() shapes
      const prefix = want.slice(ns.length + 1);
      const all: string[] = [];
      leaves(dict[ns], ns, all);
      for (const k of all) if (k.slice(ns.length + 1) === prefix || k.slice(ns.length + 1).startsWith(`${prefix}.`)) list.push(k);
    }
    for (const k of list) {
      keys++;
      if (lookup(scoped, k) !== lookup(dict, k)) wrong.push(k);
    }
  }
  check(`${surface}: ${keys} spelled-out key(s) resolve to the full dictionary's string`,
    wrong.length === 0, wrong.slice(0, 12).join(", "));
}

console.log("\nI. THE MANIFEST IS READ ON THE SERVER ONLY");
{
  const importers = [...scanned.entries()].filter(([, v]) => v.deps.includes(MANIFEST)).map(([f]) => relative(ROOT, f));
  check("lib/i18n/scopes.ts is imported only by lib/i18n/server.ts", importers.every((f) => f === "lib/i18n/server.ts"), importers.join(", "));
  check("lib/i18n/server.ts is server-only", /^import "server-only";/m.test(readFileSync(join(ROOT, "lib/i18n/server.ts"), "utf8")));
}

function render(rootNs: string[], appNs: string[], adminNs: string[], iceNs: string[], homeNs: string[]): string {
  const list = (ns: string[]) => ns.map((n) => `  "${n}",`).join("\n");
  return `// GENERATED — npm run test:i18n:scopes -- --write
//
// WHICH TRANSLATIONS EACH SURFACE SERIALISES INTO ITS HTML.
//
// The root layout used to hand every client page the whole dictionary: 87
// namespaces, inline, on every document including the landing page. These three
// lists are the same dictionary split by who actually renders it, derived from
// the import graph rather than by hand — scripts/i18n-scope-tests.ts re-derives
// them on every run and fails if this file has drifted from the code.
//
// DO NOT EDIT BY HAND, and in particular do not trim a namespace that looks
// unused. The lists are deliberately a superset: this codebase passes
// translation keys around as values (lib/features.ts, lib/tool-search.ts,
// lib/relative-time.ts, lib/roles.ts), so "no t(\\"ns.\\" in this file" means
// nothing. A namespace removed here does not raise — it renders an English
// word where Polish should be.
//
// Server components are unaffected: getDictionary() still returns everything,
// because a server render never ships the dictionary anywhere.
//
// \`app\`, \`admin\`, \`ice\` and \`home\` are DELTAS on top of \`root\`. The root
// layout wraps every surface, so anything listed there is already on the page;
// repeating it would serialise it twice. I18nScope merges a delta DEEPLY.
//
// V4.02: an entry is a namespace ("auth") or one subtree of it ("cms.contact")
// — see lib/i18n/scope-pick.ts. The root and the front door (\`home\`) are
// narrowed to the key paths their files spell out; a key computed below the
// namespace (\`cats.\${key}\`) keeps the whole namespace.

/** Public pages — landing, legal, CMS pages, unsubscribe, the auth dialog. */
const root = [
${list(rootNs)}
] as const;

/** Added by app/(app)/layout.tsx for a signed-in customer. */
const app = [
${list(appNs)}
] as const;

/** Added by app/admin/layout.tsx. */
const admin = [
${list(adminNs)}
] as const;

/** Added by components/ice/ice-gate.tsx — the visual editor, admins only. */
const ice = [
${list(iceNs)}
] as const;

/** Added by components/seller-home/public-home.tsx — "/" and /start (V4.02). */
const home = [
${list(homeNs)}
] as const;

export const SCOPES = { root, app, admin, ice, home };
export type Scope = keyof typeof SCOPES;
`;
}

console.log(failures === 0 ? "\nAll i18n scope tests passed." : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
