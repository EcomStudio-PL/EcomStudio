/**
 * GROVSHOT ENGINE VERSIONS (28.11.2026) — which CODE runs an order.
 *
 * Two things carry a version:
 *   · the IMPLEMENTATION — the code that turns an order into images
 *     (`lib/server/grovshot-v2/lifestyle.ts` and the prompt / plan / reference
 *     modules it uses). Its id is what an order stores as `engine_version`;
 *   · the RELEASE (Admin → GrovShot → Wersje silnika, table
 *     grovshot_engine_versions) — an immutable snapshot of the settings, the
 *     knowledge version and the models, bound to ONE implementation id.
 *
 * The mapping is EXPLICIT: an order's `engine_version` is run only by the
 * implementation that lists it in `replays`; anything else is refused
 * (`engine_unavailable`, before any paid call) — never a silent fallback to
 * whatever code is deployed.
 *
 * THE RULE FOR FUTURE WORK: an implementation's files are frozen by their
 * SHA-256 below (`npm run test:grovshot-stability` fails on any change). A new
 * engine is a NEW implementation (new module files, a new id here, its own
 * `replays`), released as a Testowa version and published by an admin. The
 * accepted one keeps running its own orders, regenerations and replays.
 */

export type EngineImplementation = {
  label: string;
  /** The image model the implementation is written for (Nano Banana Pro). */
  imageModel: string;
  /** The `engine_version` values of stored orders this code runs exactly as they were started. */
  replays: readonly string[];
  /** The quality-bearing files of this implementation and their SHA-256 at acceptance. */
  frozen: Readonly<Record<string, string>>;
};

export const ENGINE_IMPLEMENTATIONS = {
  "grovshot-lifestyle-1.1": {
    label: "GrovShot lifestyle 1.1 — zaakceptowany (28.11.2026)",
    imageModel: "gemini-3-pro-image",
    // 1.0 orders still open when 1.1 shipped were finished by this code (that
    // is what ran on PROD); a 1.0 order's regeneration / replay copies its
    // STORED prompt text and references, which this code sends unchanged.
    replays: ["grovshot-lifestyle-1.0", "grovshot-lifestyle-1.1"],
    frozen: {
      "lib/server/grovshot-v2/lifestyle.ts": "f12997d02e41c23a2e7fad9527ebfd3c7318a9179fec30522fadc2ef6b1dd121",
      "lib/grovshot-shot/card.ts": "758b31c690221a0c9325e1cd0167f2704f86d12dedfc1327c520a79ebe940570",
      "lib/grovshot-shot/contract.ts": "e034139a3f46c6ee2a477e328708ca377c97dfc4938f167f135dedc77bf3b914",
      "lib/grovshot-shot/image-rules.ts": "84294e67f374f342cae3b44eed3004694765c17662290a2028eeff677ac87097",
      "lib/grovshot-shot/kb.ts": "a22f4ada76a46c2faf3440ade0f06189d3f32fd120a5488a6699f359b0ebbbef",
      "lib/grovshot-shot/plan.ts": "2f87cc8b0974e483a9210fba7f09baeb02d12ff672f87ac70be086bae344d089",
      "lib/grovshot-shot/prompt-b.ts": "f14e5f6f04bd8dc104669ab450ccd221bddaa7d8145690def687e559fb8f4a85",
      "lib/grovshot-shot/prompt.ts": "82a5aca9a11e654f8e3cdb0af8ce4dea7d6a695813b648189ce0065901594221",
      "lib/grovshot-shot/quality.ts": "526d6e3e30fd44307a49e796e41efe4e5659d28dd0b3dba25b33e0d293fdb1ca",
      "lib/grovshot-shot/refs.ts": "3ee651bab41f934fa8354fd07a13116a0ce3fab19c8f3855392a9cccd241e75d",
      "lib/grovshot-shot/settings.ts": "cf53b8e4d3cd38d4fc74c758081bd4a3318f079faac575c5a58696dda88f1d58",
      "lib/ai/providers/google-request.ts": "ebec5219ae0f40e51071c4305115c430f818573235f38737cfe71829d69a88d1",
      "lib/ai/product-lock.ts": "e47dcaf58eddf6fa2b6db3d698e2e4586ef8393131564e4f901c867c96c87779",
    },
  },
} as const satisfies Record<string, EngineImplementation>;

export type EngineImplId = keyof typeof ENGINE_IMPLEMENTATIONS;

export function isEngineImpl(id: unknown): id is EngineImplId {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(ENGINE_IMPLEMENTATIONS, id);
}

/** The implementation that runs a stored order's `engine_version`, or null (refuse — never guess). */
export function implementationFor(engineVersion: unknown): EngineImplId | null {
  if (typeof engineVersion !== "string") return null;
  for (const [id, impl] of Object.entries(ENGINE_IMPLEMENTATIONS) as [EngineImplId, EngineImplementation][]) {
    if (impl.replays.includes(engineVersion)) return id;
  }
  return null;
}

/** A release row (grovshot_engine_versions) as the server reads it. */
export type EngineRelease = {
  id: string; number: number; name: string; status: "production" | "test" | "archived";
  engine_impl: string; settings: unknown; kb_version_id: string; kb_version: number; kb_sha256: string;
  models: { image?: { identifier?: string } } & Record<string, unknown>;
  prompt_variant: string; reference_mode: string; compat: string[]; config_sha256: string;
};

export function parseRelease(raw: unknown): EngineRelease | null {
  const r = raw as Partial<EngineRelease> | null;
  if (!r || typeof r !== "object" || typeof r.id !== "string" || typeof r.number !== "number" || typeof r.engine_impl !== "string"
    || typeof r.kb_version_id !== "string" || typeof r.kb_sha256 !== "string" || !r.models || typeof r.models !== "object"
    || (r.status !== "production" && r.status !== "test" && r.status !== "archived")) return null;
  return { ...r, compat: Array.isArray(r.compat) ? r.compat.filter((x): x is string => typeof x === "string") : [] } as EngineRelease;
}

/** Can THIS deployment run a release? Its implementation must be present and
 *  written for the release's image model. */
export function releaseRunnable(r: EngineRelease): { ok: true; impl: EngineImplId } | { ok: false; reason: "implementation_missing" | "image_model_mismatch" } {
  if (!isEngineImpl(r.engine_impl)) return { ok: false, reason: "implementation_missing" };
  if (r.models.image?.identifier !== ENGINE_IMPLEMENTATIONS[r.engine_impl].imageModel) return { ok: false, reason: "image_model_mismatch" };
  return { ok: true, impl: r.engine_impl };
}

/** What an order records about its release (input.release). */
export type ReleasePin = { id: string; number: number; config_sha256: string; status: EngineRelease["status"] };
export const releasePin = (r: EngineRelease): ReleasePin => ({ id: r.id, number: r.number, config_sha256: r.config_sha256, status: r.status });
