/**
 * The shape the admin generation inspector (V4.05) receives — shared by the
 * server module (lib/server/admin-generation.ts) and the client dialog, which
 * may not import a server-only module. Types only: no storage path and no
 * provider data ever appears here; the only engine prompts are those of the
 * V4.06 automation section below (an owner decision, admins only).
 */
export type AdminGenTool = "generator" | "grovshot" | "retouch" | "thumbnail" | "other";
export type AdminGenRefKind = "product" | "inspiration" | "marked" | "retouched";

export type AdminGenFile = { token: string; width: number | null; height: number | null };
export type AdminGenOutput = AdminGenFile & { shot: number | null; current: boolean };
export type AdminGenReference = AdminGenFile & { kind: AdminGenRefKind };

export type AdminGenerationDetails = {
  id: string;
  tool: AdminGenTool;
  status: string;
  credits: number | null;
  createdAt: string;
  workspace: string | null;
  product: string | null;
  outputs: AdminGenOutput[];
  /** A GrovShot set: how many jobs the run/session has and how many of them delivered nothing. */
  set: { kind: "run" | "session"; jobs: number; withoutResult: number } | null;
  /** `known: false` = the job predates recording its photos and nothing is recoverable. */
  references: { known: boolean; items: AdminGenReference[] };
  /** null = not „Stwórz zdjęcie” (section not shown); text null = not saved. */
  prompt: { text: string | null } | null;
};

/**
 * V4.06 — „Przebieg automatyzacji” of a GrovShot job, loaded on demand by its
 * own admin route. The run in the format the existing admin previews read
 * (lifestyle engine: RunView; early V2 template pipeline: GsV2RunCard). By
 * the owner's decision it carries the engine's analysis, scenes and final
 * prompts (admins only); never a storage path, a signed URL or the network
 * boundary record (lib/server/admin-generation-automation.ts removes them).
 * Type imports only — nothing from the server side ships to the browser.
 */
export type AdminGenAutomation =
  | { kind: "lifestyle"; run: import("@/lib/server/grovshot-shot/admin").ShotRunView }
  | { kind: "v2"; run: import("@/lib/server/grovshot-v2/admin").V2RunView }
  | { kind: "none" };

