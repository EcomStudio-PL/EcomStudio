/**
 * The shape the admin generation inspector (V4.05) receives — shared by the
 * server module (lib/server/admin-generation.ts) and the client dialog, which
 * may not import a server-only module. Types only: no storage path, no
 * prompt other than the customer's own, no provider data ever appears here.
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

