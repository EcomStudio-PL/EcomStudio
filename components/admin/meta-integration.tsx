"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Activity, CircleHelp, Megaphone, PlugZap, Trash2 } from "lucide-react";
import { toast } from "@/lib/notify";
import { useI18n } from "@/lib/i18n/provider";
import {
  clearMetaTokenAction, saveMetaConfigAction, testMetaConnectionAction, type MetaPanel,
} from "@/app/actions/meta-admin";
import { META_TOGGLES, type MetaToggle } from "@/lib/marketing/meta-events";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { SecretInput } from "@/components/ui/modal";
import { Switch } from "@/components/ui/record";
import { cn } from "@/lib/utils";

/**
 * META ADS — PIXEL & CONVERSIONS API (05.12.2026, 0194).
 *
 * One card for the configuration (the switch, Pixel id, write-only token,
 * test mode, per-event switches, save / test) and one for the diagnostics
 * (the last 100 outbox rows: event, time, channel, status, safe error code —
 * never a payload, a person or a token). Everything is saved in the database,
 * so a change needs no redeploy.
 */

type Busy = "save" | "test" | "clear" | null;

const STATUS_TONE: Record<string, string> = {
  sent: "text-success", browser: "text-success", pending: "text-muted", sending: "text-muted",
  awaiting_consent: "text-faint", failed: "text-danger", cancelled: "text-faint", expired: "text-faint",
};

function when(iso: string | null, locale: string): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function MetaIntegration({ panel }: { panel: MetaPanel }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<Busy>(null);
  const [enabled, setEnabled] = useState(panel.enabled);
  const [pixelId, setPixelId] = useState(panel.pixelId);
  const [token, setToken] = useState("");
  const [testMode, setTestMode] = useState(panel.testMode);
  const [testCode, setTestCode] = useState(panel.testEventCode);
  const [events, setEvents] = useState<Record<MetaToggle, boolean>>(panel.events);
  const working = pending || busy !== null;

  const err = (code: string) => {
    const key = `admin.meta.err.${code}`;
    const msg = t(key);
    return msg === key ? t("admin.meta.err.generic") : msg;
  };

  async function persist(): Promise<boolean> {
    const res = await saveMetaConfigAction({
      enabled, pixelId, token: token || undefined, testMode, testEventCode: testCode, events,
    });
    if (!res.ok) { toast.error(err(res.error)); return false; }
    setToken("");
    return true;
  }

  function save() {
    setBusy("save");
    start(async () => {
      const ok = await persist();
      setBusy(null);
      if (ok) { toast.success(t("admin.meta.saved")); router.refresh(); }
    });
  }

  function test() {
    setBusy("test");
    start(async () => {
      if (!(await persist())) { setBusy(null); return; }
      const res = await testMetaConnectionAction();
      setBusy(null);
      if (res.ok) toast.success(res.mode === "test_event" ? t("admin.meta.testEventSent") : t("admin.meta.testOk"));
      else toast.error(`${t("admin.meta.testFailed")} (${res.error})`);
      router.refresh();
    });
  }

  function clearToken() {
    setBusy("clear");
    start(async () => {
      const res = await clearMetaTokenAction();
      setBusy(null);
      if (res.ok) { setEnabled(false); toast.success(t("admin.meta.tokenCleared")); router.refresh(); }
      else toast.error(err(res.error));
    });
  }

  const state = !panel.enabled ? "off" : panel.testMode ? "test" : "on";
  const stateTone = state === "on" ? "bg-[rgb(var(--success)/0.14)] text-success"
    : state === "test" ? "bg-[rgb(var(--warning)/0.14)] text-warning" : "bg-sunken text-muted";

  return (
    <div className="space-y-6">
      <Card data-meta-integration>
        <CardHeader title={t("admin.meta.cardTitle")} sub={t("admin.meta.cardSub")} icon={Megaphone} />
        <div className="space-y-6 p-4 pt-0 sm:p-5 sm:pt-0">
          {/* STATUS */}
          <div className="grid gap-3 rounded-xl border border-line bg-sunken/40 p-3 text-[12.5px] sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0">
              <p className="text-faint">{t("admin.meta.status")}</p>
              <span className={cn("mt-1 inline-flex rounded-full px-2.5 py-0.5 text-[12px] font-semibold", stateTone)}>
                {t(`admin.meta.state.${state}`)}
              </span>
            </div>
            <div className="min-w-0">
              <p className="text-faint">{t("admin.meta.lastSuccess")}</p>
              <p className="mt-1 font-medium text-ink">{when(panel.lastSuccessAt, locale)}</p>
            </div>
            <div className="min-w-0">
              <p className="text-faint">{t("admin.meta.lastError")}</p>
              <p className="mt-1 break-words font-medium text-ink">
                {panel.lastError ? `${panel.lastError} · ${when(panel.lastErrorAt, locale)}` : "—"}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-faint">{t("admin.meta.lastTest")}</p>
              <p className={cn("mt-1 break-words font-medium", panel.lastTest ? (panel.lastTest.ok ? "text-success" : "text-danger") : "text-ink")}>
                {panel.lastTest ? `${panel.lastTest.ok ? "OK" : panel.lastTest.message ?? "—"} · ${when(panel.lastTest.at, locale)}` : "—"}
              </p>
            </div>
          </div>
          {!panel.production && (
            <p className="rounded-xl bg-[rgb(var(--warning)/0.12)] px-3 py-2.5 text-[12px] font-medium leading-relaxed text-warning">
              {t("admin.meta.nonProduction")}
            </p>
          )}

          {/* THE SWITCH */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-ink">{t("admin.meta.enable")}</p>
              <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{t("admin.meta.enableSub")}</p>
            </div>
            <Switch checked={enabled} onChange={setEnabled} label={t("admin.meta.enable")} />
          </div>

          {/* CREDENTIALS */}
          <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
            <div className="min-w-0">
              <Label htmlFor="meta-pixel">{t("admin.meta.pixelId")}</Label>
              <Input id="meta-pixel" inputMode="numeric" autoComplete="off" maxLength={20} value={pixelId}
                onChange={(e) => setPixelId(e.target.value.replace(/\D/g, ""))} placeholder="123456789012345" />
            </div>
            <div className="min-w-0">
              <Label htmlFor="meta-token">{t("admin.meta.token")}</Label>
              <SecretInput id="meta-token" value={token} onChange={setToken}
                placeholder={panel.token.configured ? t("admin.meta.tokenSaved", { last4: panel.token.lastFour ?? "••••" }) : ""} />
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-faint">
                <span>{panel.token.configured ? `${t("admin.meta.tokenUpdated")}: ${when(panel.token.updatedAt, locale)}` : t("admin.meta.tokenMissing")}</span>
                {panel.token.configured && (
                  <button type="button" onClick={clearToken} disabled={working}
                    className="inline-flex items-center gap-1 font-medium text-danger hover:underline disabled:opacity-50">
                    <Trash2 size={12} aria-hidden /> {t("admin.meta.tokenClear")}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* TEST MODE */}
          <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
            <div className="flex items-start justify-between gap-3 sm:col-span-2">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-ink">{t("admin.meta.testMode")}</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{t("admin.meta.testModeSub")}</p>
              </div>
              <Switch checked={testMode} onChange={setTestMode} label={t("admin.meta.testMode")} />
            </div>
            <div className="min-w-0">
              <Label htmlFor="meta-test-code">{t("admin.meta.testCode")}</Label>
              <Input id="meta-test-code" autoComplete="off" maxLength={40} value={testCode}
                onChange={(e) => setTestCode(e.target.value.trim())} placeholder="TEST12345" />
            </div>
          </div>

          {/* EVENTS */}
          <div className="border-t border-line pt-5">
            <p className="text-[13px] font-semibold text-ink">{t("admin.meta.events")}</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{t("admin.meta.eventsSub")}</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {META_TOGGLES.map((k) => (
                <div key={k} className="flex items-start justify-between gap-3 rounded-xl border border-line px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="font-mono text-[12.5px] font-semibold text-ink">{k === "PurchaseRenewal" ? "Purchase · renewal" : k}</p>
                    <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">{t(`admin.meta.ev.${k}`)}</p>
                  </div>
                  <Switch checked={events[k]} label={k}
                    onChange={(v) => setEvents((prev) => ({ ...prev, [k]: v }))} />
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-line pt-5 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={test} disabled={working || !pixelId}>
              <PlugZap size={15} aria-hidden className="mr-1.5" />
              {busy === "test" ? t("admin.meta.testing") : t("admin.meta.test")}
            </Button>
            <Button onClick={save} disabled={working}>{busy === "save" ? t("common.saving") : t("admin.meta.save")}</Button>
          </div>
        </div>
      </Card>

      {/* HOW TO */}
      <Card>
        <CardHeader title={t("admin.meta.howTitle")} icon={CircleHelp} />
        <ol className="list-decimal space-y-2 p-4 pl-9 pt-0 text-[12.5px] leading-relaxed text-muted sm:p-5 sm:pl-10 sm:pt-0">
          {["1", "2", "3", "4", "5", "6"].map((n) => <li key={n}>{t(`admin.meta.how.${n}`)}</li>)}
        </ol>
      </Card>

      {/* DIAGNOSTICS */}
      <Card data-meta-diagnostics>
        <CardHeader title={t("admin.meta.diagTitle")} sub={t("admin.meta.diagSub")} icon={Activity} />
        <div className="p-4 pt-0 sm:p-5 sm:pt-0">
          {panel.recent.length === 0 ? (
            <p className="text-[12.5px] text-muted">{t("admin.meta.diagEmpty")}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-[12.5px]">
                <thead className="text-[11px] uppercase tracking-wide text-faint">
                  <tr>
                    <th className="py-2 pr-3 font-semibold">{t("admin.meta.col.event")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("admin.meta.col.time")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("admin.meta.col.channel")}</th>
                    <th className="py-2 pr-3 font-semibold">{t("admin.meta.col.status")}</th>
                    <th className="py-2 font-semibold">{t("admin.meta.col.error")}</th>
                  </tr>
                </thead>
                <tbody>
                  {panel.recent.map((r) => (
                    <tr key={r.id} className="border-t border-line">
                      <td className="py-2 pr-3 font-mono text-ink">
                        {r.event_name}
                        {r.test && <span className="ml-1.5 rounded bg-[rgb(var(--warning)/0.14)] px-1 text-[10px] font-semibold text-warning">TEST</span>}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-3 text-muted">{when(r.sent_at ?? r.event_time, locale)}</td>
                      <td className="py-2 pr-3 text-muted">{r.channel === "pixel+capi" ? "Pixel + CAPI" : r.channel === "pixel" ? "Pixel" : "CAPI"}</td>
                      <td className={cn("py-2 pr-3 font-medium", STATUS_TONE[r.status] ?? "text-muted")}>
                        {t(`admin.meta.st.${r.status}`)}{r.attempts > 1 ? ` (${r.attempts})` : ""}
                      </td>
                      <td className="py-2 font-mono text-[11.5px] text-muted">{r.last_error ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
