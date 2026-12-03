import { nowIso } from "../bookings/core.js";
import { notify, orgPrefs } from "../notify.js";
export { raiseChannelAlert, resolveChannelAlert } from "./service.js";

/**
 * Channel alerts and the daily channel digest (Channel Manager phase 9).
 *
 * - `raiseChannelAlert` records a Channel Manager alert and, the first time it
 *   opens, sends the host a notification (in-app + owner email, as their
 *   notification settings allow).
 * - `sendChannelDigests` runs hourly and sends each organisation with
 *   properties on channels one summary a day, at the hour they picked.
 */

export const DIGEST_TZ = "Asia/Kolkata";
export const DEFAULT_CHANNEL_ALERTS = { digest_hour: 8, digest_skip_quiet: true };

/** Notification kinds a host can switch on/off from Channel Manager → Alerts. */
export const CHANNEL_ALERT_KINDS = [
  ["channel_sync_failed", "Updates to channels failed"],
  ["channel_mismatch", "Channels differ from Bleiben (nightly check)"],
  ["sync_error", "A channel rejected an update or a booking needs a room match"],
  ["channel_request", "Booking requests from channels"],
  ["channel_message", "Guest messages from channels"],
  ["channel_review", "New guest reviews"],
  ["channel_digest", "Daily channel summary"],
];

export async function channelAlertPrefs(db, orgId) {
  const prefs = await orgPrefs(db, orgId);
  const ch = { ...DEFAULT_CHANNEL_ALERTS, ...(prefs.channel ?? {}) };
  return {
    owner_email: prefs.owner_email !== false,
    digest_hour: ch.digest_hour,
    digest_skip_quiet: ch.digest_skip_quiet,
    kinds: CHANNEL_ALERT_KINDS.map(([key, label]) => ({ key, label, on: prefs.events[key] !== false })),
  };
}

/** Local date (YYYY-MM-DD) and hour in the digest timezone. */
export function localNow(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: DIGEST_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

const rupees = (n) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What happened on channels in the 24 hours before `now`, plus what needs
 * attention right now. `quiet` is true when there is nothing to report.
 */
export async function buildChannelDigest(db, orgId, { now = new Date() } = {}) {
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const { date: today } = localNow(now);
  const props = (await db.findDocs("properties", { org_id: orgId })).filter((p) => p.status !== "deleted");
  const connected = props.filter((p) => p.channex_property_id);
  const title = new Map(props.map((p) => [p.id, p.title]));
  const ota = (await db.findDocs("bookings", { org_id: orgId })).filter((b) => b.channex_unique_id || b.channex_ota_name);

  const created = ota.filter((b) => (b.created_at ?? "") >= since);
  const modified = ota.filter((b) => (b.created_at ?? "") < since && (b.events ?? []).some((e) => e.action === "modified" && e.at >= since));
  const cancelled = ota.filter((b) => b.status === "cancelled" && (b.events ?? []).some((e) => e.action === "cancelled" && e.at >= since));
  const kept = created.filter((b) => b.status !== "cancelled");
  const arrivals = ota.filter((b) => b.status !== "cancelled" && b.check_in === today);
  const alerts = (await db.findDocs("channex_alerts", { org_id: orgId })).filter((a) => a.status === "open");
  const jobs = await db.findDocs("channex_outbox", { org_id: orgId });
  const failed = jobs.filter((j) => j.status === "failed").length;
  const sentToday = jobs.filter((j) => j.status === "sent" && (j.sent_at ?? "") >= since).length;

  const byChannel = {};
  for (const b of kept) byChannel[b.channex_ota_name || "Channel"] = (byChannel[b.channex_ota_name || "Channel"] ?? 0) + 1;

  const lines = [];
  if (kept.length) {
    lines.push(`New bookings: ${kept.length} (${Object.entries(byChannel).map(([k, v]) => `${k} ${v}`).join(", ")}) · ${rupees(kept.reduce((n, b) => n + (Number(b.total) || 0), 0))}`);
    for (const b of kept.slice(0, 10)) lines.push(`  • ${b.channex_ota_name || "Channel"} · ${b.guest?.name ?? "Guest"} · ${title.get(b.property_id) ?? ""} · ${b.check_in} → ${b.check_out} · ${rupees(b.total)}`);
  }
  if (modified.length) lines.push(`Changed bookings: ${modified.length}`);
  if (cancelled.length) {
    lines.push(`Cancelled: ${cancelled.length}`);
    for (const b of cancelled.slice(0, 10)) lines.push(`  • ${b.channex_ota_name || "Channel"} · ${b.guest?.name ?? "Guest"} · ${b.check_in} → ${b.check_out}`);
  }
  if (arrivals.length) lines.push(`Arriving today from channels: ${arrivals.map((b) => b.guest?.name ?? "Guest").join(", ")}`);
  if (alerts.length) {
    lines.push(`Needs attention: ${plural(alerts.length, "item")}`);
    for (const a of alerts.slice(0, 10)) lines.push(`  • ${a.title}`);
  }
  if (failed) lines.push(`Updates that failed: ${failed}. Retry them in Channel Manager → Sync log.`);
  lines.push(`Updates sent to channels in the last 24 hours: ${sentToday}`);

  const quiet = !kept.length && !modified.length && !cancelled.length && !arrivals.length && !alerts.length && !failed;
  const headline = quiet
    ? "All quiet on your channels"
    : [kept.length ? plural(kept.length, "new booking") : null, cancelled.length ? plural(cancelled.length, "cancellation") : null, alerts.length || failed ? `${plural(alerts.length + (failed ? 1 : 0), "thing")} to check` : null]
        .filter(Boolean)
        .join(" · ") || "Channel activity";
  return {
    date: today,
    connected: connected.length,
    quiet,
    title: `Channel summary · ${headline}`,
    body: lines.join("\n"),
    counts: { new: kept.length, modified: modified.length, cancelled: cancelled.length, arrivals: arrivals.length, alerts: alerts.length, failed, sent: sentToday },
  };
}

/** Hourly: send today's digest to each org whose chosen hour has come. */
export async function sendChannelDigests(db, services, { now = new Date() } = {}) {
  const { date, hour } = localNow(now);
  const orgIds = new Set((await db.findDocs("properties", {})).filter((p) => p.channex_property_id && p.status !== "deleted").map((p) => p.org_id));
  const out = [];
  for (const orgId of orgIds) {
    const prefs = await orgPrefs(db, orgId);
    if (prefs.events.channel_digest === false) continue;
    const ch = { ...DEFAULT_CHANNEL_ALERTS, ...(prefs.channel ?? {}) };
    if (hour < ch.digest_hour) continue;
    const state = await db.findDoc("channex_state", { name: `digest:${orgId}` });
    if (state?.sent_on === date) continue;
    const digest = await buildChannelDigest(db, orgId, { now });
    const at = nowIso();
    const patch = { sent_on: date, quiet: digest.quiet, updated_at: at };
    if (state) await db.updateDoc("channex_state", { id: state.id }, patch);
    else await db.insertDoc("channex_state", { name: `digest:${orgId}`, ...patch });
    if (digest.quiet && ch.digest_skip_quiet) {
      out.push({ org_id: orgId, sent: false, quiet: true });
      continue;
    }
    await notify(db, services, { orgId, kind: "channel_digest", guest: false, extra: { title: digest.title, body: digest.body, counts: digest.counts } });
    out.push({ org_id: orgId, sent: true, quiet: digest.quiet });
  }
  return out;
}

