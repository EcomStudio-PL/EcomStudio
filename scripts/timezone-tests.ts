/**
 * Hotfix 05.12.2026 — Europe/Warsaw as the presentation zone.
 * Run with TZ=UTC (the Vercel server) and any other TZ: results must not change.
 */
import { formatDate, formatInstant } from "@/lib/utils";
import { startOfWarsawDay, startOfWarsawMonth, warsawDayKey, warsawOffsetMs, warsawParts } from "@/lib/timezone";
import { relativeParts } from "@/lib/relative-time";
import { formatWarsaw } from "@/lib/server/event-context";
import { readFileSync } from "node:fs";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) pass += 1; else fail += 1;
  console.log(`${cond ? "  ✓" : "  ✗"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
};
const hm = (iso: string) => { const p = warsawParts(new Date(iso)); return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`; };

console.log(`T. timezone (process TZ=${process.env.TZ ?? "(unset)"})`);
// Winter (CET, UTC+1) and summer (CEST, UTC+2).
ok("2026-12-05 15:00 UTC → 16:00", hm("2026-12-05T15:00:00Z") === "16:00", hm("2026-12-05T15:00:00Z"));
ok("2026-07-05 15:00 UTC → 17:00", hm("2026-07-05T15:00:00Z") === "17:00", hm("2026-07-05T15:00:00Z"));
ok("formatDate (pl) shows 16:00", formatDate("2026-12-05T15:00:00Z", "pl").includes("16:00"), formatDate("2026-12-05T15:00:00Z", "pl"));
ok("formatDate (en) shows 17:00 in July", formatDate("2026-07-05T15:00:00Z", "en").includes("17:00"), formatDate("2026-07-05T15:00:00Z", "en"));
ok("formatDate (de) shows 16:00", formatDate("2026-12-05T15:00:00Z", "de").includes("16:00"));
ok("formatInstant = formatDate (one conversion)", formatInstant("2026-12-05T15:00:00Z", "pl") === formatDate("2026-12-05T15:00:00Z", "pl"));
// Telegram / e-mail formatter and the panel agree.
ok("Telegram/e-mail formatWarsaw = 05.12.2026 • 16:00", formatWarsaw(new Date("2026-12-05T15:00:00Z")) === "05.12.2026 • 16:00", formatWarsaw(new Date("2026-12-05T15:00:00Z")));
// Midnight: 23:30 UTC is already the next day in Warsaw.
ok("2026-12-05 23:30 UTC → 06.12 00:30", warsawDayKey("2026-12-05T23:30:00Z") === "2026-12-06" && hm("2026-12-05T23:30:00Z") === "00:30");
ok("2026-07-05 22:30 UTC → 06.07 00:30", warsawDayKey("2026-07-05T22:30:00Z") === "2026-07-06" && hm("2026-07-05T22:30:00Z") === "00:30");
ok("midnight prints 00, not 24", formatWarsaw(new Date("2026-12-05T23:05:00Z")) === "06.12.2026 • 00:05", formatWarsaw(new Date("2026-12-05T23:05:00Z")));
// DST change-overs 2026: 29.03 (01:00 UTC → 03:00 CEST) and 25.10 (01:00 UTC → 02:00 CET).
ok("29.03.2026 00:59 UTC → 01:59 CET", hm("2026-03-29T00:59:00Z") === "01:59");
ok("29.03.2026 01:00 UTC → 03:00 CEST", hm("2026-03-29T01:00:00Z") === "03:00");
ok("25.10.2026 00:59 UTC → 02:59 CEST", hm("2026-10-25T00:59:00Z") === "02:59");
ok("25.10.2026 01:00 UTC → 02:00 CET", hm("2026-10-25T01:00:00Z") === "02:00");
ok("offset winter 1 h / summer 2 h", warsawOffsetMs(new Date("2026-12-05T15:00:00Z")) === 3_600_000 && warsawOffsetMs(new Date("2026-07-05T15:00:00Z")) === 7_200_000);
// Day / month boundaries are Warsaw midnights.
ok("start of 05.12 = 04.12 23:00 UTC", startOfWarsawDay(new Date("2026-12-05T15:00:00Z")).toISOString() === "2026-12-04T23:00:00.000Z");
ok("start of 05.07 = 04.07 22:00 UTC", startOfWarsawDay(new Date("2026-07-05T15:00:00Z")).toISOString() === "2026-07-04T22:00:00.000Z");
ok("23:30 UTC belongs to the next Warsaw day", startOfWarsawDay(new Date("2026-12-05T23:30:00Z")).toISOString() === "2026-12-05T23:00:00.000Z");
ok("start of DST day 29.03 = 28.03 23:00 UTC", startOfWarsawDay(new Date("2026-03-29T12:00:00Z")).toISOString() === "2026-03-28T23:00:00.000Z");
ok("start of DST day 25.10 = 24.10 22:00 UTC", startOfWarsawDay(new Date("2026-10-25T12:00:00Z")).toISOString() === "2026-10-24T22:00:00.000Z");
ok("start of December = 30.11 23:00 UTC", startOfWarsawMonth(new Date("2026-12-05T15:00:00Z")).toISOString() === "2026-11-30T23:00:00.000Z");
ok("31.10 23:30 UTC is already November", startOfWarsawMonth(new Date("2026-10-31T23:30:00Z")).toISOString() === "2026-10-31T23:00:00.000Z");
// Today / yesterday by Warsaw calendar.
ok("05.12 22:30 UTC (23:30 Warsaw) seen 07.12 01:30 Warsaw → 2 days, not yesterday", relativeParts("2026-12-05T22:30:00Z", new Date("2026-12-07T00:30:00Z")).unit === "days");
ok("23:30 UTC 05.12 (=06.12 Warsaw) vs 07.12 08:00 → yesterday (after 24 h)", relativeParts("2026-12-05T23:30:00Z", new Date("2026-12-07T08:00:00Z")).unit === "yesterday");
// No hard-coded offset anywhere in the helper.
const src = readFileSync("lib/timezone.ts", "utf8");
ok("helper uses the zone name, no fixed +1/+2", !/3_?600_?000\s*[*+]|\+01:00|\+02:00|getTimezoneOffset/.test(src.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
