/**
 * PICKING A SCOPE OUT OF THE DICTIONARY, AND LAYERING SCOPES (V4.02).
 *
 * A scope entry (lib/i18n/scopes.ts) is either a whole namespace — `"auth"` —
 * or one subtree of it — `"cms.contact"`. Subtrees exist because a namespace
 * is a filing unit, not a unit of use: the landing page shows a handful of
 * `cms` strings and none of the 50 KB the CMS editor keeps in the same
 * namespace, yet a namespace-level scope serialised all of it into every
 * public document. The entries are generated, never hand-written —
 * scripts/i18n-scope-tests.ts derives them from the import graph and fails if
 * the committed list drifts from what the code uses.
 *
 * Both shapes lookup() (lib/i18n/t.ts) resolves are kept: nested segments AND
 * flat keys that contain dots (`launchAdmin.f["hero.badge"]`). A subtree is
 * whatever lookup() could reach under that path.
 *
 * Nothing here mutates its input: the dictionary objects are module-level JSON
 * shared by every request, so every level on a merged path is a fresh copy.
 */

type Dict = Record<string, unknown>;

const isDict = (v: unknown): v is Dict => !!v && typeof v === "object" && !Array.isArray(v);

/** The part of `node` under the dotted `path`, in both lookup() shapes. */
function pickPath(node: unknown, path: string): unknown {
  if (!path) return node;
  if (!isDict(node)) return undefined;
  const out: Dict = {};
  for (const [k, v] of Object.entries(node)) {
    // the key itself, or a flat key stored below it ("hero.badge" under "hero")
    if (k === path || k.startsWith(`${path}.`)) out[k] = v;
    // a segment (or a flat dotted key) on the way down
    else if (path.startsWith(`${k}.`)) {
      const sub = pickPath(v, path.slice(k.length + 1));
      if (sub !== undefined) out[k] = sub;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * `extra` laid over `base`, recursively: objects merge, anything else — a
 * string — replaces. Disjoint namespaces (how the scopes were split before
 * V4.02) merge exactly like the old `{ ...base, ...extra }`.
 */
export function mergeDict(base: Dict, extra: Dict): Dict {
  const out: Dict = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    const cur = out[k];
    out[k] = isDict(cur) && isDict(v) ? mergeDict(cur, v) : v;
  }
  return out;
}

/** The dictionary a scope serialises: each entry's namespace or subtree. */
export function pickEntries(source: Dict, entries: readonly string[]): Dict {
  let out: Dict = {};
  for (const entry of entries) {
    const dot = entry.indexOf(".");
    const ns = dot < 0 ? entry : entry.slice(0, dot);
    if (!Object.hasOwn(source, ns)) continue;
    const part = dot < 0 ? source[ns] : pickPath(source[ns], entry.slice(dot + 1));
    if (part !== undefined) out = mergeDict(out, { [ns]: part });
  }
  return out;
}
