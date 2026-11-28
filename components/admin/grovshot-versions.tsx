"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "@/lib/notify";
import { useI18n } from "@/lib/i18n/provider";
import { formatDate } from "@/lib/utils";
import { createEngineVersionAction, setEngineVersionAction } from "@/app/actions/grovshot-versions";
import type { VersionsAdmin, VersionRow } from "@/lib/server/grovshot-shot/versions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";

/**
 * GROVSHOT → Wersje silnika (28.11.2026). Every release is an immutable
 * snapshot (settings, knowledge version, models, prompt variant, reference
 * mode) bound to one implementation of the code. Produkcyjna = customers'
 * NEW orders; Testowa = admins' own new orders; an order always ends on the
 * release it started on (regenerations and replays keep the source's).
 * "Opublikuj" asks for the version number as confirmation; "Przywróć" is the
 * same publication of an earlier version (the rollback).
 */

type Pending = { v: VersionRow; action: "publish" } | null;

export function EngineVersionsPanel({ data }: { data: VersionsAdmin }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [impl, setImpl] = useState(data.implementations[0]?.id ?? "");
  const [confirm, setConfirm] = useState<Pending>(null);
  const [typed, setTyped] = useState("");
  const [note, setNote] = useState("");
  const production = data.versions.find((v) => v.status === "production") ?? null;
  const test = data.versions.find((v) => v.status === "test") ?? null;
  const byId = new Map(data.versions.map((v) => [v.id, v]));

  const err = (code: string) => {
    const k = `gsver.err.${code}`;
    const text = t(k);
    return text === k ? t("gsver.err.generic") : text;
  };

  const create = () => start(async () => {
    const r = await createEngineVersionAction({ name, description: desc, engineImpl: impl });
    if (!r.ok) { toast.error(err(r.error)); return; }
    toast.success(t("gsver.created", { n: r.number }));
    setName(""); setDesc("");
    router.refresh();
  });
  const act = (v: VersionRow, action: "test" | "archive" | "publish", confirmNumber?: number) => start(async () => {
    const r = await setEngineVersionAction({ id: v.id, action, confirm: confirmNumber ?? null, note });
    if (!r.ok) { toast.error(err(r.error)); return; }
    toast.success(t(`gsver.done.${r.action}`, { n: r.number }));
    setConfirm(null); setTyped(""); setNote("");
    router.refresh();
  });

  return (
    <div className="space-y-5" data-gsver>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-line p-3" data-gsver-production>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{t("gsver.status.production")}</p>
          <p className="mt-1 font-display text-lg font-semibold">{production ? `v${production.number} · ${production.name}` : "—"}</p>
          <p className="text-[12px] text-muted">{t("gsver.forCustomers")}</p>
        </div>
        <div className="rounded-xl border border-line p-3" data-gsver-test>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{t("gsver.status.test")}</p>
          <p className="mt-1 font-display text-lg font-semibold">{test ? `v${test.number} · ${test.name}` : t("gsver.none")}</p>
          <p className="text-[12px] text-muted">{t("gsver.forAdmins")}</p>
        </div>
        <div className="rounded-xl border border-line p-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{t("gsver.unpinnedTitle")}</p>
          <p className="mt-1 font-display text-lg font-semibold tabular-nums">{data.unpinnedOrders}</p>
          <p className="text-[12px] text-muted">{t("gsver.unpinnedBody")}</p>
        </div>
      </div>

      {data.drift && (data.drift.settings || data.drift.knowledge) && (
        <p className="flex items-start gap-2 rounded-xl border border-warning/40 bg-[rgb(var(--warning)/0.08)] p-3 text-[12.5px]" data-gsver-drift>
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden />
          <span>{t("gsver.drift", {
            what: [data.drift.settings ? t("gsver.driftSettings") : "", data.drift.knowledge ? t("gsver.driftKnowledge") : ""].filter(Boolean).join(", "),
          })}</span>
        </p>
      )}
      {data.stale.length > 0 && (
        <p className="flex items-start gap-2 rounded-xl border border-danger/40 bg-[rgb(var(--danger)/0.06)] p-3 text-[12.5px]" data-gsver-stale>
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-danger" aria-hidden />
          <span>{t("gsver.stale", { n: data.stale.length })} {data.stale.map((s) => s.id.slice(0, 8)).join(", ")}</span>
        </p>
      )}

      <div className="rounded-xl border border-line p-3 sm:p-4" data-gsver-create>
        <p className="text-sm font-semibold">{t("gsver.createTitle")}</p>
        <p className="mt-0.5 text-[12px] text-muted">{t("gsver.createBody")}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="gsver-name">{t("gsver.name")}</Label>
            <Input id="gsver-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={t("gsver.namePh")} />
          </div>
          <div>
            <Label htmlFor="gsver-impl">{t("gsver.impl")}</Label>
            <Select id="gsver-impl" value={impl} onChange={(e) => setImpl(e.target.value)}>
              {data.implementations.map((i) => <option key={i.id} value={i.id}>{i.id} — {i.label}</option>)}
            </Select>
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="gsver-desc">{t("gsver.desc")}</Label>
            <Textarea id="gsver-desc" value={desc} maxLength={4000} rows={3} onChange={(e) => setDesc(e.target.value)} />
          </div>
        </div>
        <div className="mt-3">
          <Button onClick={create} disabled={busy || name.trim().length < 1} data-gsver-create-btn>
            {busy && <Loader2 size={14} className="animate-spin" aria-hidden />} {t("gsver.create")}
          </Button>
        </div>
      </div>

      <div className="space-y-2" data-gsver-list>
        {data.versions.map((v) => (
          <div key={v.id} className="rounded-xl border border-line p-3" data-gsver-row={v.number} data-status={v.status}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-display text-[15px] font-semibold">v{v.number}</span>
              <span className="text-sm font-medium">{v.name}</span>
              <Badge tone={v.status === "production" ? "success" : v.status === "test" ? "info" : "neutral"} dot>{t(`gsver.status.${v.status}`)}</Badge>
              {!v.runnable && <Badge tone="danger">{t("gsver.notRunnable")}</Badge>}
              <span className="ml-auto text-[11.5px] text-muted">{formatDate(v.created_at, locale)}</span>
            </div>
            {v.description && <p className="mt-1 whitespace-pre-line text-[12.5px] text-muted">{v.description}</p>}
            <dl className="mt-2 grid gap-x-4 gap-y-1 text-[11.5px] sm:grid-cols-2 lg:grid-cols-3">
              <div><dt className="inline text-muted">{t("gsver.f.impl")}: </dt><dd className="inline font-mono">{v.engine_impl}</dd></div>
              <div><dt className="inline text-muted">{t("gsver.f.kb")}: </dt><dd className="inline">v{v.kb_version} · <span className="font-mono">{v.kb_sha256.slice(0, 10)}</span></dd></div>
              <div><dt className="inline text-muted">{t("gsver.f.models")}: </dt><dd className="inline">{modelsText(v)}</dd></div>
              <div><dt className="inline text-muted">{t("gsver.f.variant")}: </dt><dd className="inline">{v.prompt_variant}</dd></div>
              <div><dt className="inline text-muted">{t("gsver.f.refs")}: </dt><dd className="inline">{v.reference_mode}</dd></div>
              <div><dt className="inline text-muted">{t("gsver.f.compat")}: </dt><dd className="inline font-mono">{v.compat.join(", ") || "—"}</dd></div>
              <div><dt className="inline text-muted">{t("gsver.f.config")}: </dt><dd className="inline font-mono">{v.config_sha256.slice(0, 12)}</dd></div>
              <div><dt className="inline text-muted">{t("gsver.f.orders")}: </dt><dd className="inline tabular-nums">{v.orders}</dd></div>
              {v.published_at && <div><dt className="inline text-muted">{t("gsver.f.published")}: </dt><dd className="inline">{formatDate(v.published_at, locale)}</dd></div>}
            </dl>
            <div className="mt-2 flex flex-wrap gap-2">
              {v.status !== "production" && v.runnable && (
                <Button size="sm" onClick={() => { setConfirm({ v, action: "publish" }); setTyped(""); }} disabled={busy} data-gsver-publish={v.number}>
                  {v.published_at ? t("gsver.rollback") : t("gsver.publish")}
                </Button>
              )}
              {v.status === "archived" && v.runnable && (
                <Button size="sm" variant="ghost" onClick={() => act(v, "test")} disabled={busy} data-gsver-set-test={v.number}>{t("gsver.setTest")}</Button>
              )}
              {v.status === "test" && (
                <Button size="sm" variant="ghost" onClick={() => act(v, "archive")} disabled={busy} data-gsver-archive={v.number}>{t("gsver.archive")}</Button>
              )}
            </div>
          </div>
        ))}
      </div>

      <div data-gsver-history>
        <p className="text-sm font-semibold">{t("gsver.history")}</p>
        <ul className="mt-2 space-y-1 text-[12px]">
          {data.events.length === 0 && <li className="text-muted">—</li>}
          {data.events.map((e) => (
            <li key={e.id} className="flex flex-wrap gap-x-2">
              <span className="text-muted">{formatDate(e.at, locale)}</span>
              <span className="font-medium">{t(`gsver.event.${e.action}${e.from_version_id || (e.action !== "published" && e.action !== "rolled_back") ? "" : "First"}`, { n: byId.get(e.version_id)?.number ?? "?", from: e.from_version_id ? byId.get(e.from_version_id)?.number ?? "?" : "—" })}</span>
              {e.actor && <span className="text-muted">· {e.actor}</span>}
              {e.note && <span className="text-muted">· {e.note}</span>}
            </li>
          ))}
        </ul>
      </div>

      <Modal portal open={confirm !== null} onClose={() => setConfirm(null)} title={t("gsver.confirmTitle")}>
        {confirm && (
          <div data-gsver-confirm>
            <p className="text-sm leading-relaxed text-muted">
              {t("gsver.confirmBody", { n: confirm.v.number, name: confirm.v.name, from: production ? production.number : "—" })}
            </p>
            <div className="mt-3" /><Label htmlFor="gsver-typed">{t("gsver.confirmType", { n: confirm.v.number })}</Label>
            <Input id="gsver-typed" inputMode="numeric" value={typed} onChange={(e) => setTyped(e.target.value.replace(/\D/g, ""))} data-gsver-typed />
            <div className="mt-3" /><Label htmlFor="gsver-note">{t("gsver.note")}</Label>
            <Input id="gsver-note" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
              <Button onClick={() => act(confirm.v, "publish", Number(typed))} disabled={busy || Number(typed) !== confirm.v.number} data-gsver-confirm-btn>
                {busy && <Loader2 size={14} className="animate-spin" aria-hidden />} {t("gsver.confirmBtn", { n: confirm.v.number })}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function modelsText(v: VersionRow): string {
  const m = v.models as Record<string, { model?: string; effort?: string; identifier?: string } | undefined>;
  const text = (["card", "plan", "prompt"] as const).map((k) => `${k}: ${m[k]?.model ?? "?"}${m[k]?.effort ? ` (${m[k]!.effort})` : ""}`).join(", ");
  return `${text}; image: ${m.image?.identifier ?? "?"}`;
}
