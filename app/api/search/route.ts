import { NextResponse } from "next/server";
import { customerPrompt, type PromptOriginRow } from "@/lib/generation-prompt";
import { createClient } from "@/lib/supabase/server";
import { getCurrentWorkspace, getProfile } from "@/lib/services/workspace";

export const dynamic = "force-dynamic";

export type SearchHit = {
  kind: "session" | "prompt" | "generation" | "user";
  id: string;
  title: string;
  sub: string | null;
  href: string;
};

/** Search across the resources the caller may actually see. RLS does the
 *  authorisation work — the workspace filter only narrows, it never widens —
 *  and admin-only entities are gated on the server-side role check. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (q.length < 2) return NextResponse.json({ hits: [] });
  const like = `%${q.replace(/[%_,]/g, " ")}%`;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ hits: [] }, { status: 401 });
  const [workspace, profile] = await Promise.all([
    getCurrentWorkspace(supabase, user.id),
    getProfile(supabase, user.id),
  ]);
  if (!workspace) return NextResponse.json({ hits: [] });

  const [sessions, prompts, jobs] = await Promise.all([
    supabase.from("prompt_sessions").select("id, product_name, status")
      .eq("workspace_id", workspace.id).ilike("product_name", like).limit(5),
    supabase.from("generated_prompts").select("id, concept_name, session_id, scene_type")
      .eq("workspace_id", workspace.id).ilike("concept_name", like).limit(5),
    // Only the customer's OWN prompts are searchable and shown as a title:
    // a job with any other origin may hold engine text (older rows).
    supabase.from("generation_jobs").select("id, prompt_text, prompt_origin, settings, status, created_at")
      .eq("workspace_id", workspace.id).eq("status", "completed").eq("prompt_origin", "custom").ilike("prompt_text", like)
      .order("created_at", { ascending: false }).limit(4),
  ]);

  const hits: SearchHit[] = [
    ...(sessions.data ?? []).map((s) => ({
      kind: "session" as const, id: s.id, title: s.product_name, sub: s.status, href: `/prompts/${s.id}`,
    })),
    ...(prompts.data ?? []).map((p) => ({
      kind: "prompt" as const, id: p.id, title: p.concept_name, sub: p.scene_type,
      href: `/generator?prompt=${p.id}`,
    })),
    ...(jobs.data ?? []).map((j) => ({
      kind: "generation" as const, id: j.id,
      title: (customerPrompt(j as PromptOriginRow) ?? "").split("\n")[0].slice(0, 70) || "—",
      sub: new Date(j.created_at).toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" }), href: "/library",
    })),
  ];

  // Admin-only: customer lookup, gated on the server-side role.
  if (profile?.role === "admin") {
    const { data: users } = await supabase.from("profiles")
      .select("id, full_name, email").or(`email.ilike.${like},full_name.ilike.${like}`).limit(5);
    for (const u of users ?? []) {
      hits.push({
        kind: "user", id: u.id, title: u.full_name ?? u.email, sub: u.email,
        href: `/admin/users/${u.id}`,
      });
    }
  }

  // Search analytics (spec §2.2): best-effort, never blocks the response.
  void supabase.from("search_queries").insert({
    user_id: user.id, workspace_id: workspace.id, query: q.slice(0, 200),
    media_type: "image", result_count: hits.length,
  }).then(() => {});
  return NextResponse.json({ hits });
}
