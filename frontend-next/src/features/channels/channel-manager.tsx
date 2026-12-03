"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useApp } from "@/components/app-provider";
import { Button, Chip, Empty, ErrorBox, Icon, IconButton, Loading, SelectField, SwitchTile, TextField, useWidth } from "@/components/ui";
import type { ApiClient, Json } from "@/lib/api";
import type { Membership } from "@/lib/auth";
import { addDays, ymd } from "@/lib/dates";
import { BookingsApi, money, parseYmd, prettyDate } from "../bookings/api";
import { mediaUrl } from "@/lib/config";
import { errorText } from "../bookings/dialogs";
import { downloadText } from "@/lib/download";
import { IcalChannels } from "./channels-screen";

const BASE = "/api/channels/channex";

type TabKey = "overview" | "channels" | "mapping" | "rooms" | "inventory" | "bookings" | "messages" | "reviews" | "rules" | "content" | "sync" | "ical" | "analytics" | "alerts";
type TabDef = { key: TabKey; label: string; icon: string; soon?: boolean };

/** Every section of the channel manager, in one module (docs/channex/architecture.md §4). */
const GROUPS: { title: string; tabs: TabDef[] }[] = [
  {
    title: "Channels",
    tabs: [
      { key: "overview", label: "Overview", icon: "space_dashboard" },
      { key: "channels", label: "Channels", icon: "hub" },
      { key: "mapping", label: "Mapping", icon: "account_tree" },
    ],
  },
  {
    title: "Distribution",
    tabs: [
      { key: "rooms", label: "Rooms & rates", icon: "bed" },
      { key: "inventory", label: "Inventory", icon: "calendar_view_month" },
      { key: "rules", label: "Rules", icon: "tune" },
      { key: "content", label: "Content", icon: "photo_library" },
    ],
  },
  {
    title: "Guests",
    tabs: [
      { key: "bookings", label: "Bookings", icon: "luggage" },
      { key: "messages", label: "Messages", icon: "forum" },
      { key: "reviews", label: "Reviews", icon: "reviews" },
    ],
  },
  {
    title: "Health",
    tabs: [
      { key: "analytics", label: "Analytics", icon: "insights" },
      { key: "sync", label: "Sync log", icon: "sync_alt" },
      { key: "alerts", label: "Alerts", icon: "notifications_active" },
      { key: "ical", label: "iCal links", icon: "link" },
    ],
  },
];
const ALL_TABS = GROUPS.flatMap((g) => g.tabs);

function ago(iso: string | null | undefined) {
  if (!iso) return "never";
  const t = new Date(iso);
  if (isNaN(t.getTime())) return "";
  const m = Math.floor((Date.now() - t.getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ago`;
  return prettyDate(iso.slice(0, 10));
}

function Pill({ tone, children }: { tone: "ok" | "warn" | "bad" | "idle"; children: React.ReactNode }) {
  return <span className={`cm-pill ${tone}`}>{children}</span>;
}

function NotConfigured() {
  return (
    <div className="cm-banner">
      <Icon name="cloud_off" color="var(--warning-ink)" />
      <div>
        <div style={{ fontWeight: 600 }}>OTA connections aren&apos;t switched on for this workspace yet</div>
        <div className="muted" style={{ fontSize: 13.5 }}>Airbnb, Booking.com and other channels appear here once your channel connection is set up. iCal links keep working meanwhile.</div>
      </div>
    </div>
  );
}

/** Channel Manager — the single home for every OTA connection and sync section. */
export function ChannelsScreen({ api, bookings, membership }: { api: ApiClient; bookings: BookingsApi; membership: Membership }) {
  const wide = useWidth() >= 980;
  const [tab, setTab] = useState<TabKey>("overview");
  const [properties, setProperties] = useState<Json[] | null>(null);
  const [propertyId, setPropertyId] = useState<number>(0);
  const canWrite = membership.can("channels.write");

  const loadProperties = useCallback(async () => {
    try {
      const list = (await api.get(`${BASE}/properties`)) as Json[];
      setProperties(list);
      setPropertyId((cur) => (cur && list.some((p) => p.id === cur) ? cur : Number(list.find((p) => p.status === "activated")?.id ?? list[0]?.id ?? 0)));
    } catch {
      setProperties([]);
    }
  }, [api]);
  useEffect(() => {
    loadProperties();
  }, [loadProperties]);

  const current = ALL_TABS.find((t) => t.key === tab)!;
  const property = properties?.find((p) => p.id === propertyId) ?? null;
  const needsProperty = !["overview", "sync", "ical", "analytics", "alerts"].includes(tab);

  // One tab bar for every screen size; groups are separated by a thin divider.
  const tabBar = (
    <div className="cm-tabs" role="tablist" aria-label="Channel Manager sections">
      {GROUPS.map((g, gi) => (
        <React.Fragment key={g.title}>
          {gi > 0 ? <span className="cm-tabs-sep" aria-hidden /> : null}
          {g.tabs.map((t) => (
            <button key={t.key} id={`cm-tab-${t.key}`} role="tab" aria-selected={tab === t.key} className={`cm-tab${tab === t.key ? " active" : ""}`} onClick={() => setTab(t.key)}>
              <Icon name={t.icon} size={18} />
              <span>{t.label}</span>
              {t.soon ? <span className="cm-soon">Soon</span> : null}
            </button>
          ))}
        </React.Fragment>
      ))}
    </div>
  );

  let body: React.ReactNode;
  if (tab === "ical") body = <IcalChannels api={api} bookings={bookings} membership={membership} embedded />;
  else if (properties == null) body = <Loading />;
  else if (needsProperty && !property) body = <Empty icon="holiday_village" title="No properties yet" subtitle="Create and publish a property, then connect it to your channels here." />;
  else if (current.soon) body = <ComingSoon tab={current} />;
  else if (tab === "overview") body = <Overview api={api} onOpen={setTab} />;
  else if (tab === "alerts") body = <Alerts api={api} canWrite={canWrite} />;
  else if (tab === "analytics") body = <Analytics api={api} properties={properties} />;
  else if (tab === "channels") body = <Channels api={api} property={property!} canWrite={canWrite} onChanged={loadProperties} />;
  else if (tab === "mapping") body = <Mapping api={api} property={property!} canWrite={canWrite} onConnect={() => setTab("channels")} />;
  else if (tab === "rooms") body = <RoomsRates api={api} property={property!} canWrite={canWrite} onConnect={() => setTab("channels")} />;
  else if (tab === "inventory") body = <Inventory api={api} property={property!} canWrite={canWrite} />;
  else if (tab === "rules") body = <Rules api={api} property={property!} canWrite={canWrite} onConnect={() => setTab("channels")} />;
  else if (tab === "content") body = <Content api={api} property={property!} canWrite={canWrite} onConnect={() => setTab("channels")} />;
  else if (tab === "bookings") body = <ChannelBookings api={api} property={property!} canWrite={canWrite} />;
  else if (tab === "messages") body = <Messages api={api} property={property!} canWrite={canWrite} />;
  else if (tab === "reviews") body = <Reviews api={api} property={property!} canWrite={canWrite} />;
  else body = <SyncLog api={api} propertyId={null} canWrite={canWrite} />;

  return (
    <div className="col" style={{ height: "100%", padding: `18px ${wide ? 32 : 12}px 0` }}>
      <div className="row page-head" style={{ gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <div className="grow" style={{ minWidth: 240 }}>
          <div style={{ fontFamily: "var(--font-display)", letterSpacing: "-0.04em", fontSize: 30, fontWeight: 600 }}>Channel Manager</div>
          <div className="muted">Connect Airbnb, Booking.com and more. Prices, availability and bookings stay in sync automatically.</div>
        </div>
        {needsProperty && (properties?.length ?? 0) > 0 ? (
          <div style={{ width: 260 }}>
            <SelectField
              label="Property"
              value={propertyId}
              options={(properties ?? []).map((p) => ({ value: Number(p.id), label: `${p.title}${p.status === "activated" ? "" : " (draft)"}` }))}
              onChange={setPropertyId}
            />
          </div>
        ) : null}
      </div>
      {tabBar}
      <div className="cm-content" key={`${tab}-${propertyId}`}>
        {body}
      </div>
    </div>
  );
}

function ComingSoon({ tab }: { tab: TabDef }) {
  const text: Partial<Record<TabKey, string>> = {
    rooms: "Room types and rate plans each channel receives, with their sync state.",
    rules: "Per-channel price markups, stricter minimum stays and availability limits.",
    content: "Photos, amenities, house rules and taxes as your channels show them.",
    bookings: "Channel bookings with their full change history, plus Airbnb booking requests to accept or decline.",
    reviews: "Guest reviews from every channel, with replies.",
  };
  return <Empty icon={tab.icon} title={`${tab.label} is coming next`} subtitle={text[tab.key]} />;
}

function useLoad<T>(fn: () => Promise<T>, deps: React.DependencyList) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await fn());
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, load };
}

// ── Alerts ──────────────────────────────────────────────────────────────────
const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: h, label: `${h === 0 ? 12 : h > 12 ? h - 12 : h}:00 ${h < 12 ? "am" : "pm"}` }));

function DigestDialog({ digest, close }: { digest: Json; close: () => void }) {
  return (
    <>
      <div className="dialog-title">{digest.title}</div>
      <div className="dialog-body">
        <pre id="cm-digest-preview" style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: 14, margin: 0, lineHeight: 1.6 }}>
          {digest.body}
        </pre>
        {digest.quiet ? <div className="muted" style={{ marginTop: 10, fontSize: 13 }}>Nothing happened, so with &ldquo;Skip quiet days&rdquo; on this one wouldn&apos;t be sent.</div> : null}
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Close
        </Button>
      </div>
    </>
  );
}

function Alerts({ api, canWrite }: { api: ApiClient; canWrite: boolean }) {
  const app = useApp();
  const { data, error, load } = useLoad(() => api.get(`${BASE}/alert-settings`), [api]);
  const [saving, setSaving] = useState(false);
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  const save = async (body: Json) => {
    setSaving(true);
    try {
      await api.patch(`${BASE}/alert-settings`, body);
      await load();
      app.snack("Saved");
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const preview = async () => {
    try {
      const d = await api.get(`${BASE}/digest-preview`);
      await app.openDialog((c) => <DigestDialog digest={d} close={c} />, { width: 560 });
    } catch (e) {
      app.snack(errorText(e));
    }
  };
  const kinds = (data.kinds as Json[]) ?? [];
  const digestOn = kinds.find((k) => k.key === "channel_digest")?.on !== false;
  const off = !canWrite || saving;
  return (
    <div id="cm-alerts" className="cm-two">
      <div className="card cm-card">
        <div className="cm-card-title">Tell me when</div>
        <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>Alerts appear in Notifications and are emailed to owners and managers.</div>
        {kinds
          .filter((k) => k.key !== "channel_digest")
          .map((k) => (
            <SwitchTile key={k.key} title={k.label} checked={k.on !== false} disabled={off} onChange={(v) => save({ kinds: { [k.key]: v } })} />
          ))}
        <div style={{ borderTop: "1px solid var(--border)", marginTop: 6, paddingTop: 6 }}>
          <SwitchTile title="Email these alerts" subtitle="Off: they still appear in Notifications." checked={data.owner_email !== false} disabled={off} onChange={(v) => save({ owner_email: v })} />
        </div>
      </div>
      <div className="card cm-card">
        <div className="cm-card-title">Daily summary</div>
        <SwitchTile
          title="Send a daily channel summary"
          subtitle="New, changed and cancelled channel bookings, today's arrivals, and anything that needs attention."
          checked={digestOn}
          disabled={off}
          onChange={(v) => save({ kinds: { channel_digest: v } })}
        />
        <div style={{ width: 200, margin: "8px 0" }}>
          <SelectField label="Send at (India time)" value={Number(data.digest_hour)} options={HOURS} disabled={off || !digestOn} onChange={(v) => save({ digest_hour: v })} />
        </div>
        <SwitchTile title="Skip quiet days" subtitle="Don't send it when nothing happened." checked={data.digest_skip_quiet !== false} disabled={off || !digestOn} onChange={(v) => save({ digest_skip_quiet: v })} />
        <div style={{ marginTop: 10 }}>
          <Button small kind="outline" icon="visibility" id="cm-digest-preview-btn" onClick={preview}>
            Preview today&apos;s summary
          </Button>
        </div>
      </div>
    </div>
  );
}

// ── Analytics ───────────────────────────────────────────────────────────────
const RANGES: { key: string; label: string; range: () => [string, string] }[] = [
  { key: "30", label: "Last 30 days", range: () => [ymd(addDays(new Date(), -29)), ymd(addDays(new Date(), 1))] },
  { key: "90", label: "Last 90 days", range: () => [ymd(addDays(new Date(), -89)), ymd(addDays(new Date(), 1))] },
  { key: "365", label: "Last 12 months", range: () => [ymd(addDays(new Date(), -364)), ymd(addDays(new Date(), 1))] },
  { key: "next90", label: "Next 90 days (on the books)", range: () => [ymd(new Date()), ymd(addDays(new Date(), 90))] },
];
const CH_COLORS = ["#2f5d50", "#c8794a", "#4a7fc8", "#9a6bc0", "#c0a03a", "#5aa58a", "#b55a6a", "#777777"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pct = (n: unknown) => `${Math.round(Number(n) * 100)}%`;

function Analytics({ api, properties }: { api: ApiClient; properties: Json[] }) {
  const [rangeKey, setRangeKey] = useState("90");
  const [pid, setPid] = useState(0);
  const [from, to] = RANGES.find((r) => r.key === rangeKey)!.range();
  const { data, error, load } = useLoad(
    () => api.get(`${BASE}/analytics?from=${from}&to=${to}${pid ? `&property_id=${pid}` : ""}`),
    [api, from, to, pid],
  );
  const filters = (
    <div className="row" style={{ gap: 10, flexWrap: "wrap", marginBottom: 12, paddingTop: 8, alignItems: "flex-end" }}>
      <div style={{ width: 230 }}>
        <SelectField label="Period" value={rangeKey} options={RANGES.map((r) => ({ value: r.key, label: r.label }))} onChange={setRangeKey} />
      </div>
      <div style={{ width: 260 }}>
        <SelectField
          label="Property"
          value={pid}
          options={[{ value: 0, label: "All properties" }, ...properties.map((p) => ({ value: Number(p.id), label: String(p.title) }))]}
          onChange={setPid}
        />
      </div>
      <div className="grow" />
      {data && (data.channels as Json[]).length ? (
        <Button small kind="outline" icon="download" onClick={() => exportCsv(data)}>
          Export CSV
        </Button>
      ) : null}
    </div>
  );
  if (error)
    return (
      <>
        {filters}
        <ErrorBox message={error} onRetry={load} />
      </>
    );
  if (!data)
    return (
      <>
        {filters}
        <Loading />
      </>
    );
  const t = data.totals as Json;
  const channels = data.channels as Json[];
  const months = data.months as Json[];
  const color = (name: string) => CH_COLORS[Math.max(0, channels.findIndex((c) => c.channel === name)) % CH_COLORS.length];
  const maxMonth = Math.max(1, ...months.map((m) => Number(m.revenue)));
  return (
    <div id="cm-analytics">
      {filters}
      <div className="cm-stats">
        <Stat label="Revenue" value={money(Number(t.revenue))} icon="payments" />
        <Stat label="After commission" value={money(Number(t.net))} icon="account_balance_wallet" />
        <Stat label="Occupancy" value={pct(t.occupancy)} icon="hotel" />
        <Stat label="Average nightly rate" value={money(Number(t.adr))} icon="sell" />
        <Stat label="Cancellations" value={`${t.cancelled} of ${t.bookings}`} icon="event_busy" tone={Number(t.cancellation_rate) > 0.2 ? "warn" : undefined} />
      </div>
      {channels.length === 0 ? (
        <Empty icon="insights" title="No stays in this period" subtitle="Bookings from your channels and direct bookings show here once guests stay." />
      ) : (
        <>
          <div className="card cm-card" style={{ overflowX: "auto" }}>
            <div className="cm-card-title">By channel</div>
            <table className="cm-table" id="cm-analytics-table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Bookings</th>
                  <th>Cancelled</th>
                  <th>Nights</th>
                  <th style={{ textAlign: "right" }}>Revenue</th>
                  <th style={{ textAlign: "right" }}>Commission</th>
                  <th style={{ textAlign: "right" }}>After commission</th>
                  <th style={{ textAlign: "right" }}>Avg nightly</th>
                  <th>Booked ahead</th>
                  <th>Avg stay</th>
                  <th>Share</th>
                </tr>
              </thead>
              <tbody>
                {channels.map((c) => (
                  <tr key={c.channel}>
                    <td style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                      <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: color(c.channel), marginRight: 8 }} />
                      {c.channel}
                    </td>
                    <td>{c.bookings}</td>
                    <td>{c.cancelled ? `${c.cancelled} (${pct(c.cancellation_rate)})` : "0"}</td>
                    <td>{c.nights}</td>
                    <td style={{ textAlign: "right" }}>{money(Number(c.revenue))}</td>
                    <td style={{ textAlign: "right" }}>{Number(c.commission) ? money(Number(c.commission)) : "—"}</td>
                    <td style={{ textAlign: "right", fontWeight: 600 }}>{money(Number(c.net))}</td>
                    <td style={{ textAlign: "right" }}>{money(Number(c.adr))}</td>
                    <td>{`${Math.round(Number(c.avg_lead_days))} days`}</td>
                    <td>{`${Number(c.avg_stay_nights).toFixed(1)} nights`}</td>
                    <td>{pct(c.revenue_share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>
              Revenue and nights count stays inside the period. Commission is what the channel reports; direct bookings have none.
            </div>
          </div>
          {months.length > 1 ? (
            <div className="card cm-card" style={{ marginTop: 12 }}>
              <div className="cm-card-title">Revenue by month</div>
              <div style={{ display: "flex", alignItems: "flex-end", gap: 10, height: 180, padding: "8px 0" }}>
                {months.map((m) => (
                  <div
                    key={m.month}
                    style={{ flex: 1, minWidth: 28, display: "flex", flexDirection: "column", alignItems: "center", gap: 4, height: "100%" }}
                    title={`${m.month}: ${money(Number(m.revenue))}`}
                  >
                    <div style={{ flex: 1, width: "100%", display: "flex", flexDirection: "column-reverse" }}>
                      {Object.entries(m.by_channel as Record<string, number>).map(([ch, v]) => (
                        <div key={ch} style={{ height: `${(v / maxMonth) * 100}%`, background: color(ch), borderRadius: 2 }} />
                      ))}
                    </div>
                    <div className="muted" style={{ fontSize: 11.5 }}>{MONTHS[Number(String(m.month).slice(5, 7)) - 1]}</div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

function exportCsv(data: Json) {
  const head = ["Channel", "Bookings", "Cancelled", "Cancellation rate", "Nights", "Revenue", "Commission", "After commission", "Avg nightly rate", "Avg days booked ahead", "Avg stay (nights)", "Revenue share"];
  const rows: unknown[][] = (data.channels as Json[]).map((c) => [c.channel, c.bookings, c.cancelled, c.cancellation_rate, c.nights, c.revenue, c.commission, c.net, c.adr, c.avg_lead_days, c.avg_stay_nights, c.revenue_share]);
  const t = data.totals as Json;
  rows.push(["Total", t.bookings, t.cancelled, t.cancellation_rate, t.nights, t.revenue, t.commission, t.net, t.adr, "", "", 1]);
  const csv = [head, ...rows].map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
  downloadText(`bleiben-channel-analytics-${data.from}-to-${data.to}.csv`, csv);
}


// ── Overview ────────────────────────────────────────────────────────────────
function Overview({ api, onOpen }: { api: ApiClient; onOpen: (t: TabKey) => void }) {
  const app = useApp();
  const router = useRouter();
  const { data, error, load } = useLoad(() => api.get(`${BASE}/overview`), [api]);
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  const sync = data.sync as Json;
  const alerts = (data.alerts as Json[]) ?? [];
  const byChannel = (data.bookings_30d as Json[]) ?? [];
  const syncTone = Number(sync.failed) > 0 ? "bad" : Number(sync.pending) > 0 ? "warn" : "ok";
  const cu = (data.channel_units as Json | undefined) ?? null;
  const resolve = async (a: Json) => {
    try {
      await api.post(`${BASE}/alerts/${a.id}/resolve`, {});
      load();
    } catch (e) {
      app.snack(errorText(e));
    }
  };
  return (
    <div className="col" style={{ gap: 16 }}>
      {data.configured ? null : <NotConfigured />}
      {cu?.over ? (
        <div className="cm-banner" id="cm-units-over">
          <Icon name="warning" color="var(--warning-ink)" />
          <div className="grow">{`You have ${cu.used} units on channels and your plan covers ${cu.limit}. Everything keeps syncing, but you can't connect more until you add channel units.`}</div>
          <Button small kind="outline" onClick={() => router.push("/host/billing")}>
            Add channel units
          </Button>
        </div>
      ) : null}
      <div className="cm-stats">
        <Stat label="Properties on channels" value={`${data.properties.connected} / ${data.properties.total}`} icon="holiday_village" onClick={() => onOpen("channels")} />
        <Stat label="Channel bookings · 30 days" value={`${data.totals_30d.bookings}`} icon="luggage" />
        <Stat label="Channel revenue · 30 days" value={money(Number(data.totals_30d.revenue))} icon="payments" />
        <Stat
          label="Sync"
          value={Number(sync.failed) > 0 ? `${sync.failed} failed` : Number(sync.pending) > 0 ? `${sync.pending} sending` : "Up to date"}
          icon="sync"
          tone={syncTone}
          onClick={() => onOpen("sync")}
        />
      </div>
      <div className="cm-two">
        <div className="card cm-card">
          <div className="cm-card-title">Bookings by channel · last 30 days</div>
          {byChannel.length === 0 ? (
            <div className="muted" style={{ padding: "12px 0" }}>No channel bookings yet.</div>
          ) : (
            <table className="cm-table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Bookings</th>
                  <th>Cancelled</th>
                  <th style={{ textAlign: "right" }}>Revenue</th>
                </tr>
              </thead>
              <tbody>
                {byChannel.map((c) => (
                  <tr key={c.channel}>
                    <td style={{ fontWeight: 600 }}>{c.channel}</td>
                    <td>{c.bookings}</td>
                    <td>{c.cancelled}</td>
                    <td style={{ textAlign: "right" }}>{money(Number(c.revenue))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="card cm-card">
          <div className="cm-card-title">Sync health</div>
          <HealthRow label="Last update sent" value={ago(sync.last_sent_at)} />
          <HealthRow label="Bookings checked" value={ago(sync.feed_polled_at)} tone={sync.feed_ok === false ? "bad" : undefined} />
          <HealthRow label="Bookings waiting to import" value={`${sync.bookings_waiting ?? 0}`} tone={Number(sync.bookings_waiting) > 0 ? "warn" : undefined} />
          <HealthRow label="Double-booking conflicts" value={`${data.open_conflicts}`} tone={Number(data.open_conflicts) > 0 ? "warn" : undefined} />
          {cu ? (
            <HealthRow
              label={cu.trial ? "Units on channels (free trial)" : "Units on channels"}
              value={cu.limit == null ? `${cu.used}` : `${cu.used} of ${cu.limit}`}
              tone={cu.over ? "bad" : cu.limit != null && cu.used >= cu.limit ? "warn" : undefined}
            />
          ) : null}
        </div>
      </div>
      <div className="card cm-card">
        <div className="cm-card-title">Needs attention</div>
        {alerts.length === 0 ? (
          <div className="row muted" style={{ gap: 8, padding: "8px 0" }}>
            <Icon name="check_circle" color="var(--success)" /> Nothing needs your attention.
          </div>
        ) : (
          alerts.map((a) => (
            <div key={a.id} className="cm-alert">
              <Icon name="warning" color="var(--warning-ink)" />
              <div className="grow" style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{a.title}</div>
                {a.body ? <div className="muted" style={{ fontSize: 13.5 }}>{a.body}</div> : null}
                <div className="muted" style={{ fontSize: 12.5 }}>{ago(a.created_at)}</div>
              </div>
              <Button kind="text" small onClick={() => resolve(a)}>
                Mark done
              </Button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, icon, tone, onClick }: { label: string; value: string; icon: string; tone?: "ok" | "warn" | "bad"; onClick?: () => void }) {
  return (
    <button className={`card cm-stat${onClick ? " clickable" : ""}`} onClick={onClick} disabled={!onClick}>
      <div className="row" style={{ gap: 8, color: "var(--muted)", fontSize: 13 }}>
        <Icon name={icon} size={18} />
        {label}
      </div>
      <div className={`cm-stat-value ${tone ?? ""}`}>{value}</div>
    </button>
  );
}

function HealthRow({ label, value, tone }: { label: string; value: string; tone?: "warn" | "bad" }) {
  return (
    <div className="row" style={{ justifyContent: "space-between", padding: "9px 0", borderBottom: "1px solid var(--line)" }}>
      <span className="muted">{label}</span>
      <span style={{ fontWeight: 600, color: tone === "bad" ? "var(--danger)" : tone === "warn" ? "var(--warning-ink)" : undefined }}>{value}</span>
    </div>
  );
}

// ── Channels ────────────────────────────────────────────────────────────────
function Channels({ api, property, canWrite, onChanged }: { api: ApiClient; property: Json; canWrite: boolean; onChanged: () => void }) {
  const app = useApp();
  const { data, error, load } = useLoad(() => api.get(`${BASE}/channels?property_id=${property.id}`), [api, property.id]);
  const [busy, setBusy] = useState<string | null>(null);
  const [frame, setFrame] = useState<string | null>(null);

  const openConnect = async () => {
    setBusy("connect");
    try {
      const r = await api.post(`${BASE}/connect-session`, { property_id: Number(property.id), screen: "channels" });
      setFrame(String(r.url));
      if (r.synced) onChanged();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const toggle = async (c: Json) => {
    if (c.active) {
      const ok = await app.confirm({ title: `Pause ${c.name}?`, message: "This channel stops receiving prices and availability, and guests can't book it until you resume.", confirm: "Pause", danger: true });
      if (!ok) return;
    }
    setBusy(String(c.id));
    try {
      await api.post(`${BASE}/channels/${c.id}/${c.active ? "deactivate" : "activate"}`, {});
      app.snack(c.active ? `${c.name} paused` : `${c.name} is live`);
      load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  if (!data.configured) return <NotConfigured />;

  if (frame)
    return (
      <div className="col" style={{ gap: 10, height: "100%" }}>
        <div className="row" style={{ gap: 8 }}>
          <Button
            kind="outline"
            icon="arrow_back"
            small
            onClick={() => {
              setFrame(null);
              load();
              onChanged();
            }}
          >
            Done
          </Button>
          <span className="muted" style={{ fontSize: 13.5 }}>{`Connecting ${property.title}. Sign in to the channel, then match each of your rooms.`}</span>
        </div>
        <iframe className="cm-frame" src={frame} title="Connect a channel" />
      </div>
    );

  const channels = (data.channels as Json[]) ?? [];
  const offered = (data.offered as Json[]) ?? [];
  const connectedCodes = new Set(channels.map((c) => c.code));
  const draft = property.status !== "activated";

  return (
    <div className="col" style={{ gap: 16 }}>
      {draft ? (
        <div className="cm-banner">
          <Icon name="info" color="var(--warning-ink)" />
          <div>Publish this property first. Channels can only sell published properties.</div>
        </div>
      ) : null}
      <div className="cm-grid">
        {channels.map((c) => (
          <div key={c.id} className="card cm-channel">
            <div className="row" style={{ gap: 10 }}>
              <ChannelMark code={c.code} />
              <div className="grow" style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{c.name}</div>
                <div className="muted ellipsis" style={{ fontSize: 12.5 }}>{c.title && c.title !== c.name ? c.title : `Updated ${ago(c.updated_at)}`}</div>
              </div>
              <Pill tone={c.active ? "ok" : "idle"}>{c.active ? "Live" : "Paused"}</Pill>
            </div>
            <div className="row" style={{ gap: 4, marginTop: 10 }}>
              {canWrite ? (
                <Button kind="text" small disabled={busy != null || draft} onClick={() => toggle(c)}>
                  {c.active ? "Pause" : "Resume"}
                </Button>
              ) : null}
              {canWrite ? (
                <Button kind="text" small disabled={busy != null || draft} onClick={openConnect}>
                  Settings
                </Button>
              ) : null}
            </div>
          </div>
        ))}
        {offered
          .filter((o) => !connectedCodes.has(o.code))
          .map((o) => (
            <div key={o.code} className="card cm-channel cm-channel-new">
              <div className="row" style={{ gap: 10 }}>
                <ChannelMark code={o.code} />
                <div className="grow" style={{ fontWeight: 700 }}>{o.name}</div>
                <Pill tone="idle">Not connected</Pill>
              </div>
              {canWrite ? (
                <Button kind="outline" small icon="add_link" disabled={busy != null || draft} busy={busy === "connect"} onClick={openConnect} style={{ marginTop: 10, alignSelf: "flex-start" }}>
                  Connect
                </Button>
              ) : null}
            </div>
          ))}
      </div>
      <div className="muted" style={{ fontSize: 13 }}>
        After you connect a channel, its bookings import into Reservations and every price, block and booking in Bleiben updates it within a minute.
      </div>
    </div>
  );
}

const MARKS: Record<string, [string, string]> = {
  ABB: ["#FF5A5F", "A"],
  BDC: ["#003580", "B."],
  EXP: ["#FFC72C", "E"],
  AGO: ["#5C2D91", "a"],
  VRB: ["#1C4695", "V"],
  GHA: ["#4285F4", "G"],
};
function ChannelMark({ code }: { code: string }) {
  const [bg, letter] = MARKS[code] ?? ["var(--forest)", String(code ?? "?").slice(0, 1)];
  return (
    <span className="cm-mark" style={{ background: bg, color: code === "EXP" ? "#1a1a1a" : "#fff" }}>
      {letter}
    </span>
  );
}

// ── Mapping ─────────────────────────────────────────────────────────────────
function Mapping({ api, property, canWrite, onConnect }: { api: ApiClient; property: Json; canWrite: boolean; onConnect: () => void }) {
  const { data, error, load } = useLoad(() => api.get(`${BASE}/mapping?property_id=${property.id}`), [api, property.id]);
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  if (!data.configured) return <NotConfigured />;
  const channels = (data.channels as Json[]) ?? [];
  const rooms = (data.rooms as Json[]) ?? [];
  if (!data.property.connected)
    return <Empty icon="account_tree" title="Not on any channel yet" subtitle="Connect a channel first. Your rooms appear here so you can check each one is matched." action={canWrite ? <Button onClick={onConnect}>Go to Channels</Button> : undefined} />;
  const unmapped = rooms.reduce((n, r) => n + ((r.channels as Json[]) ?? []).filter((c) => !c.mapped).length, 0);
  return (
    <div className="col" style={{ gap: 12 }}>
      {data.channels_error ? <div className="cm-banner">{`Couldn't load channels: ${data.channels_error}`}</div> : null}
      {unmapped > 0 ? (
        <div className="cm-banner">
          <Icon name="link_off" color="var(--warning-ink)" />
          <div>{`${unmapped} room ${unmapped === 1 ? "match is" : "matches are"} missing. Bookings for unmatched rooms wait until you match them in the channel's settings.`}</div>
        </div>
      ) : null}
      <div className="card" style={{ overflowX: "auto" }}>
        <table className="cm-table">
          <thead>
            <tr>
              <th>Room</th>
              <th>Units</th>
              <th>Sent to channels</th>
              {channels.map((c) => (
                <th key={c.id}>{c.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rooms.map((r) => (
              <tr key={r.id}>
                <td style={{ fontWeight: 600 }}>{r.name}</td>
                <td>{r.units}</td>
                <td>{r.synced ? <Pill tone="ok">{`Yes · ${ago(r.synced_at)}`}</Pill> : <Pill tone="warn">Not yet</Pill>}</td>
                {((r.channels as Json[]) ?? []).map((c) => (
                  <td key={c.channel_id}>{c.mapped ? <Pill tone="ok">Matched</Pill> : <Pill tone="bad">Not matched</Pill>}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {channels.length === 0 ? <div className="muted" style={{ padding: 14 }}>No channels connected to this property yet.</div> : null}
      </div>
      {canWrite && channels.length > 0 ? (
        <div>
          <Button kind="outline" small icon="edit" onClick={onConnect}>
            Fix matches in channel settings
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const nightsText = (n: number) => `${n} night${n === 1 ? "" : "s"}`;

// ── Rooms & rates ───────────────────────────────────────────────────────────
function RoomsRates({ api, property, canWrite, onConnect }: { api: ApiClient; property: Json; canWrite: boolean; onConnect: () => void }) {
  const app = useApp();
  const router = useRouter();
  const [busy, setBusy] = useState<number | null>(null);
  const { data, error, load } = useLoad(() => api.get(`${BASE}/rooms-rates?property_id=${property.id}`), [api, property.id]);
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  if (!data.configured) return <NotConfigured />;
  const rooms = (data.rooms as Json[]) ?? [];
  const connected = !!data.property.connected;

  const fullSync = async () => {
    if (!(await app.confirm({ title: "Send everything again?", message: "Every room's next 500 days of availability, prices and stay rules go to your channels in one go. You can do this once a day.", confirm: "Send everything" }))) return;
    setBusy(-1);
    try {
      const r = await api.post(`${BASE}/properties/${property.id}/full-sync`, {});
      app.snack(`Sent ${r.rooms} room${r.rooms === 1 ? "" : "s"} · 500 days`);
      load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const resend = async (room: Json) => {
    setBusy(room.id);
    try {
      await api.post(`${BASE}/rooms/${room.id}/resend`, {});
      app.snack(`${room.name}: next 12 months sent to your channels`);
      load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="col" style={{ gap: 12 }}>
      {!connected ? (
        <div className="cm-banner">
          <Icon name="info" color="var(--warning-ink)" />
          <div className="grow">These rooms aren&apos;t on any channel yet. Connect a channel and they&apos;re sent automatically.</div>
          {canWrite ? (
            <Button small kind="outline" onClick={onConnect}>
              Go to Channels
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="cm-rooms">
        {rooms.map((r) => {
          const n = r.next_30 as Json;
          const range = n.min_price === n.max_price ? money(n.min_price) : `${money(n.min_price)} – ${money(n.max_price)}`;
          const status = !connected ? <Pill tone="idle">Not connected</Pill> : r.failed > 0 ? <Pill tone="bad">{`${r.failed} failed`}</Pill> : r.pending > 0 ? <Pill tone="warn">Sending</Pill> : r.synced ? <Pill tone="ok">In sync</Pill> : <Pill tone="warn">Not sent yet</Pill>;
          return (
            <div key={r.id} className="card cm-room">
              <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{r.name}</div>
                  <div className="muted" style={{ fontSize: 13 }}>{`${r.units} unit${r.units === 1 ? "" : "s"} · up to ${r.max_guests} guests · rate plan “${r.rate_plan}”`}</div>
                </div>
                {status}
              </div>
              <div className="cm-room-grid">
                <div>
                  <div className="cm-k">Base price</div>
                  <div className="cm-v">{`${money(r.base_price)} / night`}</div>
                </div>
                <div>
                  <div className="cm-k">Next 30 days</div>
                  <div className="cm-v">{range}</div>
                </div>
                <div>
                  <div className="cm-k">Custom prices</div>
                  <div className="cm-v">{nightsText(n.custom_price_nights)}</div>
                </div>
                <div>
                  <div className="cm-k">Stay rules</div>
                  <div className="cm-v">{n.rule_nights ? `${nightsText(n.rule_nights)}${n.stop_sell_nights ? ` · ${n.stop_sell_nights} closed` : ""}` : "None"}</div>
                </div>
                <div>
                  <div className="cm-k">Blocked / sold out</div>
                  <div className="cm-v">{`${n.blocked_nights} / ${n.sold_out_nights} nights`}</div>
                </div>
                <div>
                  <div className="cm-k">Last sent</div>
                  <div className="cm-v">{ago(r.last_sent_at)}</div>
                </div>
              </div>
              <div className="row" style={{ gap: 8, marginTop: 12 }}>
                <Button small kind="outline" icon="edit_calendar" onClick={() => router.push("/host/calendar")}>
                  Edit in Calendar
                </Button>
                {canWrite && connected ? (
                  <Button small kind="text" icon="sync" disabled={busy != null} onClick={() => resend(r)}>
                    {busy === r.id ? "Sending…" : "Send again"}
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      {rooms.length === 0 ? <Empty icon="bed" title="No rooms yet" subtitle="Add rooms to this property and they appear here." /> : null}
      <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <div className="muted grow" style={{ fontSize: 13, minWidth: 240 }}>
          Prices, blocks and stay rules are set in Calendar. Changes are sent within half a minute, several edits together in one update.
        </div>
        {connected ? (
          <span className="muted" style={{ fontSize: 13 }}>
            {data.property.full_sync_at ? `Full sync ${ago(data.property.full_sync_at)}` : "No full sync yet"}
          </span>
        ) : null}
        {canWrite && connected ? (
          <Button small kind="outline" icon="cloud_sync" id="full-sync" busy={busy === -1} disabled={busy != null} onClick={fullSync}>
            Full sync
          </Button>
        ) : null}
      </div>
    </div>
  );
}

// ── Rules: per-channel prices, stricter stays, close-outs and caps ──────────
const RULE_KIND_LABEL: Record<string, string> = {
  channel_plan: "Price & minimum stay",
  close_out: "Close dates",
  max_availability: "Limit rooms",
  availability_offset: "Hold rooms back",
};
const WEEKDAYS: [string, string][] = [
  ["mo", "Mon"],
  ["tu", "Tue"],
  ["we", "Wed"],
  ["th", "Thu"],
  ["fr", "Fri"],
  ["sa", "Sat"],
  ["su", "Sun"],
];

function ruleSummary(r: Json) {
  if (r.kind === "channel_plan") {
    const parts = [];
    if (r.markup_percent) parts.push(`Prices ${r.markup_percent > 0 ? "+" : ""}${r.markup_percent}%`);
    if (r.extra_min_stay) parts.push(`+${nightsText(r.extra_min_stay)} minimum stay`);
    return parts.join(" · ");
  }
  const what = r.kind === "close_out" ? "Closed" : r.kind === "max_availability" ? `At most ${r.value} room${r.value === 1 ? "" : "s"} for sale` : `${r.value} room${r.value === 1 ? "" : "s"} held back`;
  const days = (r.days as string[]).length && (r.days as string[]).length < 7 ? ` · ${(r.days as string[]).map((d) => WEEKDAYS.find((w) => w[0] === d)?.[1]).join(", ")}` : "";
  const dates = r.end_date ? `${prettyDate(r.start_date)} → ${prettyDate(r.end_date)}` : `From ${prettyDate(r.start_date)}`;
  return `${what} · ${dates}${days}`;
}

function RuleDialog({ channels, rooms, rule, close }: { channels: Json[]; rooms: Json[]; rule: Json | null; close: (v?: Json) => void }) {
  const [kind, setKind] = useState<string>(rule?.kind ?? "channel_plan");
  const [channel, setChannel] = useState<string>(rule?.channel_id ?? channels[0]?.id ?? "");
  const [markup, setMarkup] = useState(rule?.markup_percent != null ? String(rule.markup_percent) : "");
  const [extra, setExtra] = useState(rule?.extra_min_stay ? String(rule.extra_min_stay) : "");
  const [value, setValue] = useState(rule?.value != null ? String(rule.value) : "1");
  const [start, setStart] = useState<string>(rule?.start_date ?? ymd(new Date()));
  const [end, setEnd] = useState<string>(rule?.end_date ?? "");
  const [days, setDays] = useState<string[]>(rule?.days ?? []);
  const [roomIds, setRoomIds] = useState<number[]>(rule?.room_ids ?? []);
  const plan = kind === "channel_plan";
  const submit = () => {
    const body: Json = { kind, channel_id: channel };
    if (plan) Object.assign(body, { markup_percent: Number(markup || 0), extra_min_stay: Number(extra || 0) });
    else Object.assign(body, { start_date: start, end_date: end || null, days, room_ids: roomIds, ...(kind === "close_out" ? {} : { value: Number(value) }) });
    close(body);
  };
  return (
    <>
      <div className="dialog-title">{rule ? "Edit rule" : "New channel rule"}</div>
      <div className="dialog-body col" style={{ gap: 12 }}>
        {rule ? null : (
          <SelectField label="Rule" value={kind} options={Object.entries(RULE_KIND_LABEL).map(([v, l]) => ({ value: v, label: l }))} onChange={setKind} />
        )}
        <SelectField label="Channel" value={channel} options={channels.map((c) => ({ value: String(c.id), label: c.name }))} onChange={setChannel} />
        {plan ? (
          <>
            <TextField id="rule-markup" label="Change prices by (%)" value={markup} onChange={setMarkup} inputMode="decimal" helper="For example 15 to charge 15% more on this channel, or -10 for 10% less." />
            <TextField id="rule-extra" label="Extra nights on minimum stay" value={extra} onChange={setExtra} inputMode="numeric" helper="Added to the minimum stay you set in Calendar, for this channel only." />
          </>
        ) : (
          <>
            {kind === "close_out" ? null : (
              <TextField id="rule-value" label={kind === "max_availability" ? "Most rooms to sell on this channel" : "Rooms to hold back from this channel"} value={value} onChange={setValue} inputMode="numeric" />
            )}
            <div className="row" style={{ gap: 10 }}>
              <TextField id="rule-start" label="From" type="date" value={start} onChange={setStart} style={{ flex: 1 }} />
              <TextField id="rule-end" label="Until (optional)" type="date" value={end} onChange={setEnd} style={{ flex: 1 }} />
            </div>
            <div>
              <div className="cm-k" style={{ marginBottom: 6 }}>Days (none picked = every day)</div>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {WEEKDAYS.map(([k, l]) => (
                  <Chip key={k} selected={days.includes(k)} onClick={() => setDays((d) => (d.includes(k) ? d.filter((x) => x !== k) : [...d, k]))}>
                    {l}
                  </Chip>
                ))}
              </div>
            </div>
            {rooms.length > 1 ? (
              <div>
                <div className="cm-k" style={{ marginBottom: 6 }}>Rooms (none picked = all rooms)</div>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  {rooms.map((r) => (
                    <Chip key={r.id} selected={roomIds.includes(r.id)} onClick={() => setRoomIds((ids) => (ids.includes(r.id) ? ids.filter((x) => x !== r.id) : [...ids, r.id]))}>
                      {r.name}
                    </Chip>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Cancel
        </Button>
        <Button kind="text" id="rule-save" onClick={submit} disabled={!channel}>
          {rule ? "Save" : "Add rule"}
        </Button>
      </div>
    </>
  );
}

function Rules({ api, property, canWrite, onConnect }: { api: ApiClient; property: Json; canWrite: boolean; onConnect: () => void }) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const { data, error, load } = useLoad(() => api.get(`${BASE}/rules?property_id=${property.id}`), [api, property.id]);
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  if (!data.configured) return <NotConfigured />;
  const rules = (data.rules as Json[]) ?? [];
  const channels = (data.channels as Json[]) ?? [];
  const rooms = (data.rooms as Json[]) ?? [];

  const edit = async (rule: Json | null) => {
    const body = await app.openDialog<Json>((c) => <RuleDialog channels={channels} rooms={rooms} rule={rule} close={c} />, { width: 500 });
    if (!body) return;
    setBusy(true);
    try {
      const saved = rule ? await api.put(`${BASE}/rules/${rule.id}`, body) : await api.post(`${BASE}/rules`, { ...body, property_id: property.id });
      app.snack(saved.status === "sent" ? `Sent to ${saved.channel}` : `Saved, but ${saved.channel} didn't accept it yet`);
      load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (rule: Json) => {
    if (!(await app.confirm({ title: "Remove this rule?", message: `${rule.channel} goes back to your normal prices and availability.`, confirm: "Remove", danger: true }))) return;
    setBusy(true);
    try {
      await api.delete(`${BASE}/rules/${rule.id}`);
      app.snack("Rule removed");
      load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!data.connected || channels.length === 0) {
    return (
      <Empty
        icon="tune"
        title="Connect a channel first"
        subtitle="Rules change prices, minimum stays and availability on one channel without touching the others."
        action={
          canWrite ? (
            <Button kind="outline" onClick={onConnect}>
              Go to Channels
            </Button>
          ) : null
        }
      />
    );
  }
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
        <div className="muted grow" style={{ minWidth: 240 }}>
          Rules apply to one channel only. Your Calendar prices and rules stay the base for every channel.
        </div>
        {canWrite ? (
          <Button icon="add" id="rule-new" onClick={() => edit(null)} disabled={busy}>
            New rule
          </Button>
        ) : null}
      </div>
      {rules.length === 0 ? (
        <Empty icon="tune" title="No channel rules yet" subtitle="For example: Airbnb prices 15% higher, two extra nights on Booking.com, or close Expedia over a festival weekend." />
      ) : (
        <div className="cm-rules">
          {rules.map((r) => (
            <div key={r.id} className="card cm-rule">
              <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
                <ChannelMark code={r.channel_code ?? ""} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700 }}>{`${r.channel} · ${RULE_KIND_LABEL[r.kind] ?? r.kind}`}</div>
                  <div className="muted" style={{ fontSize: 13.5 }}>{ruleSummary(r)}</div>
                  {r.kind !== "channel_plan" && (r.rooms as string[]).length < rooms.length ? <div className="muted" style={{ fontSize: 12.5 }}>{(r.rooms as string[]).join(", ")}</div> : null}
                </div>
                {r.status === "sent" ? <Pill tone="ok">Live</Pill> : r.status === "failed" ? <Pill tone="bad">Not sent</Pill> : <Pill tone="warn">Sending</Pill>}
              </div>
              {r.error && r.status !== "sent" ? <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{r.error}</div> : null}
              {r.kind === "channel_plan" && (r.rate_plans as Json[]).length ? (
                <div className="cm-note">
                  <Icon name="info" size={16} />
                  <span>{`In ${r.channel}'s settings (Channels tab), map your rooms to: ${(r.rate_plans as Json[]).map((p) => `“${p.title}”`).join(", ")}.`}</span>
                </div>
              ) : null}
              {canWrite ? (
                <div className="row" style={{ gap: 6, marginTop: 10 }}>
                  <Button small kind="outline" icon="edit" onClick={() => edit(r)} disabled={busy}>
                    {r.status === "failed" ? "Edit & send again" : "Edit"}
                  </Button>
                  <Button small kind="text-danger" onClick={() => remove(r)} disabled={busy}>
                    Remove
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Content: what channels show on the listing ──────────────────────────────
const CONTENT_LABEL: Record<string, string> = { photos: "Photos", amenities: "Amenities", policy: "House rules & policy", taxes: "Taxes & fees" };
const TAX_TYPE: { value: string; label: string }[] = [
  { value: "tax", label: "Tax" },
  { value: "fee", label: "Fee" },
  { value: "city_tax", label: "City tax" },
];
const TAX_LOGIC: { value: string; label: string }[] = [
  { value: "percent", label: "% of the price" },
  { value: "per_night", label: "Per night" },
  { value: "per_booking", label: "Per booking" },
  { value: "per_person_per_night", label: "Per guest per night" },
  { value: "per_person", label: "Per guest" },
];

function TaxesDialog({ initial, close }: { initial: Json[]; close: (v?: Json[]) => void }) {
  const [rows, setRows] = useState<Json[]>(initial.length ? initial.map((t) => ({ ...t, rate: String(t.rate) })) : []);
  const set = (i: number, patch: Json) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <>
      <div className="dialog-title">Taxes & fees</div>
      <div className="dialog-body col" style={{ gap: 12 }}>
        {rows.length === 0 ? <div className="muted">No taxes or fees. Add one if your channels should charge it.</div> : null}
        {rows.map((t, i) => (
          <div key={i} className="cm-tax-row">
            <TextField label="Name" value={t.title} onChange={(v) => set(i, { title: v })} style={{ flex: 2, minWidth: 110 }} />
            <SelectField label="Type" value={t.type} options={TAX_TYPE} onChange={(v) => set(i, { type: v })} style={{ flex: 1, minWidth: 90 }} />
            <SelectField label="Charged" value={t.logic} options={TAX_LOGIC} onChange={(v) => set(i, { logic: v })} style={{ flex: 1.4, minWidth: 130 }} />
            <TextField label={t.logic === "percent" ? "%" : "Amount"} value={t.rate} onChange={(v) => set(i, { rate: v })} inputMode="decimal" style={{ width: 80 }} />
            <label className="row" style={{ gap: 6, fontSize: 13 }}>
              <input type="checkbox" className="cb" checked={!!t.is_inclusive} onChange={(e) => set(i, { is_inclusive: e.target.checked })} />
              In the price
            </label>
            <IconButton icon="delete" title="Remove" onClick={() => setRows((r) => r.filter((_, j) => j !== i))} />
          </div>
        ))}
        <div>
          <Button small kind="outline" icon="add" onClick={() => setRows((r) => [...r, { title: "", type: "tax", logic: "percent", rate: "", is_inclusive: false }])}>
            Add tax or fee
          </Button>
        </div>
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Cancel
        </Button>
        <Button kind="text" id="taxes-save" onClick={() => close(rows.map((t) => ({ ...t, rate: Number(t.rate) })))}>
          Save
        </Button>
      </div>
    </>
  );
}

function SectionStatus({ s }: { s: Json | null }) {
  if (!s) return <Pill tone="idle">Not sent yet</Pill>;
  if (s.error && (!s.sent_at || s.failed_at > s.sent_at)) return <Pill tone="bad">Not sent</Pill>;
  return <Pill tone="ok">{`Sent ${ago(s.sent_at)}`}</Pill>;
}

function Content({ api, property, canWrite, onConnect }: { api: ApiClient; property: Json; canWrite: boolean; onConnect: () => void }) {
  const app = useApp();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const { data, error, load } = useLoad(() => api.get(`${BASE}/content?property_id=${property.id}`), [api, property.id]);
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  if (!data.configured) return <NotConfigured />;
  const connected = !!data.connected;

  const push = async (sections: string[]) => {
    setBusy(sections.length > 1 ? "all" : sections[0]);
    try {
      const r = await api.post(`${BASE}/content/push`, { property_id: property.id, sections });
      const failed = Object.entries(r.results as Json).filter(([, v]) => !(v as Json).ok);
      app.snack(failed.length ? `Couldn't send ${failed.map(([k]) => CONTENT_LABEL[k].toLowerCase()).join(", ")}` : "Sent to your channels");
      load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const editTaxes = async () => {
    const rows = await app.openDialog<Json[]>((c) => <TaxesDialog initial={data.taxes.items} close={c} />, { width: 780 });
    if (!rows) return;
    try {
      await api.put(`${BASE}/content/taxes`, { property_id: property.id, taxes: rows });
      app.snack("Taxes saved. Send them to update your channels.");
      load();
    } catch (e) {
      app.snack(errorText(e));
    }
  };

  const section = (key: string, children: React.ReactNode, extra?: React.ReactNode) => {
    const s = data[key].status as Json | null;
    return (
      <div className="card cm-section">
        <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <div className="grow" style={{ fontWeight: 700, fontSize: 16 }}>{CONTENT_LABEL[key]}</div>
          <SectionStatus s={s} />
          {extra}
          {canWrite && connected ? (
            <Button small kind="text" icon="sync" disabled={busy != null} onClick={() => push([key])}>
              {busy === key ? "Sending…" : "Send"}
            </Button>
          ) : null}
        </div>
        {s?.error && (!s.sent_at || s.failed_at > s.sent_at) ? <div style={{ color: "var(--danger)", fontSize: 13, marginTop: 6 }}>{s.error}</div> : null}
        <div style={{ marginTop: 10 }}>{children}</div>
      </div>
    );
  };

  const policy = data.policy.values as Json;
  const photos = data.photos.items as string[];
  return (
    <div className="col" style={{ gap: 12 }}>
      {!connected ? (
        <div className="cm-banner">
          <Icon name="info" color="var(--warning-ink)" />
          <div className="grow">This is what channels will show once you connect one.</div>
          {canWrite ? (
            <Button small kind="outline" onClick={onConnect}>
              Go to Channels
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
        <div className="muted grow" style={{ minWidth: 240 }}>
          Your listing details come from the property itself. Edit them there, then send them here.
        </div>
        <Button kind="outline" icon="edit" onClick={() => router.push("/host/properties")}>
          Edit property
        </Button>
        {canWrite && connected ? (
          <Button icon="cloud_upload" id="content-send-all" busy={busy === "all"} disabled={busy != null} onClick={() => push(["photos", "amenities", "policy", "taxes"])}>
            Send everything
          </Button>
        ) : null}
      </div>
      {section(
        "photos",
        photos.length === 0 ? (
          <div className="muted">No photos yet. Add some to the property; channels need at least a few.</div>
        ) : (
          <>
            <div className="cm-photos">
              {photos.map((p, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={p} src={mediaUrl(p)} alt={i === 0 ? "Cover photo" : `Photo ${i + 1}`} className={i === 0 ? "cover" : ""} />
              ))}
            </div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
              {`${photos.length} photo${photos.length === 1 ? "" : "s"}, cover first${data.photos.total > data.photos.limit ? ` · channels take the first ${data.photos.limit}` : ""}`}
            </div>
          </>
        ),
      )}
      {section(
        "amenities",
        <>
          {data.amenities.error ? <div style={{ color: "var(--danger)", fontSize: 13 }}>{`Couldn't load the channel amenity list: ${data.amenities.error}`}</div> : null}
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            {(data.amenities.matched as Json[]).map((m) => (
              <Chip key={m.name} icon="check">
                {m.name}
              </Chip>
            ))}
            {(data.amenities.matched as Json[]).length === 0 && (data.amenities.unmatched as string[]).length === 0 ? <span className="muted">No amenities on this property yet.</span> : null}
          </div>
          {(data.amenities.unmatched as string[]).length ? (
            <div className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>{`Channels have no match for: ${(data.amenities.unmatched as string[]).join(", ")}. Mention these in your description instead.`}</div>
          ) : null}
        </>,
      )}
      {section(
        "policy",
        <div className="cm-room-grid">
          <div>
            <div className="cm-k">Check-in / out</div>
            <div className="cm-v">{`${policy.checkin_time} / ${policy.checkout_time}`}</div>
          </div>
          <div>
            <div className="cm-k">Most guests</div>
            <div className="cm-v">{policy.max_count_of_guests}</div>
          </div>
          <div>
            <div className="cm-k">Pets</div>
            <div className="cm-v">{policy.pets_policy === "allowed" ? "Allowed" : "Not allowed"}</div>
          </div>
          <div>
            <div className="cm-k">Smoking</div>
            <div className="cm-v">{policy.smoking_policy === "allowed" ? "Allowed" : "Not allowed"}</div>
          </div>
          <div>
            <div className="cm-k">Children</div>
            <div className="cm-v">{policy.is_adults_only ? "Adults only" : "Welcome"}</div>
          </div>
          <div>
            <div className="cm-k">Wi-Fi / parking</div>
            <div className="cm-v">{`${policy.internet_access_type === "wifi" ? "Free Wi-Fi" : "No Wi-Fi"} · ${policy.parking_type === "on_site" ? "Free parking" : "No parking"}`}</div>
          </div>
        </div>,
      )}
      {section(
        "taxes",
        (data.taxes.items as Json[]).length === 0 ? (
          <div className="muted">No taxes or fees. Channels show your prices as they are.</div>
        ) : (
          <div className="col" style={{ gap: 4 }}>
            {(data.taxes.items as Json[]).map((t, i) => (
              <div key={i} className="row" style={{ gap: 8 }}>
                <span style={{ fontWeight: 600 }}>{t.title}</span>
                <span className="muted">
                  {`${t.logic === "percent" ? `${t.rate}%` : `${money(t.rate)} ${TAX_LOGIC.find((l) => l.value === t.logic)?.label.toLowerCase() ?? ""}`} · ${t.is_inclusive ? "included in the price" : "added on top"}`}
                </span>
              </div>
            ))}
          </div>
        ),
        canWrite ? (
          <Button small kind="outline" icon="edit" id="taxes-edit" onClick={editTaxes}>
            Edit
          </Button>
        ) : null,
      )}
    </div>
  );
}

// ── Channel check: do channels hold what Bleiben holds? ─────────────────────
function ChannelCheck({ api, property, canWrite }: { api: ApiClient; property: Json; canWrite: boolean }) {
  const app = useApp();
  const [busy, setBusy] = useState<"run" | "fix" | null>(null);
  const [open, setOpen] = useState(false);
  const { data, load } = useLoad(() => api.get(`${BASE}/reconcile?property_id=${property.id}`), [api, property.id]);
  if (!data || !data.configured || !data.connected) return null;
  const r = data.result as Json | null;
  const run = async () => {
    setBusy("run");
    try {
      const res = await api.post(`${BASE}/reconcile`, { property_id: property.id });
      app.snack(res.result.error ? "Couldn't reach your channels" : res.result.total ? `Channels differ on ${nightsText(res.result.total)}` : "Channels match Bleiben");
      load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const fix = async () => {
    setBusy("fix");
    try {
      await api.post(`${BASE}/reconcile/fix`, { property_id: property.id });
      app.snack("Bleiben's values sent again");
      load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const fixed = r?.fixed_at && r.fixed_at > r.checked_at;
  const tone = !r ? "idle" : r.error ? "bad" : r.total && !fixed ? "warn" : "ok";
  const text = !r
    ? "Not checked yet. It runs every night."
    : r.error
      ? `Last check failed: ${r.error}`
      : r.total === 0
        ? `Channels match Bleiben for the next 12 months · checked ${ago(r.checked_at)}`
        : fixed
          ? `${nightsText(r.total)} were different; Bleiben's values were sent again ${ago(r.fixed_at)}`
          : `Channels differ on ${nightsText(r.total)} · checked ${ago(r.checked_at)}`;
  return (
    <div className={`card cm-check ${tone}`}>
      <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <Icon name={tone === "ok" ? "verified" : tone === "idle" ? "fact_check" : "report"} color={tone === "ok" ? "var(--forest)" : tone === "bad" ? "var(--danger)" : "var(--warning-ink)"} />
        <div className="grow" style={{ minWidth: 200 }}>
          <div style={{ fontWeight: 700 }}>Channel check</div>
          <div className="muted" style={{ fontSize: 13.5 }}>{text}</div>
        </div>
        {r?.total && !fixed ? (
          <Button small kind="text" onClick={() => setOpen((o) => !o)}>
            {open ? "Hide" : "Details"}
          </Button>
        ) : null}
        {canWrite && r?.total && !fixed ? (
          <Button small id="check-fix" busy={busy === "fix"} disabled={busy != null} onClick={fix}>
            Send Bleiben&apos;s values
          </Button>
        ) : null}
        {canWrite ? (
          <Button small kind="outline" icon="fact_check" id="check-run" busy={busy === "run"} disabled={busy != null} onClick={run}>
            Check now
          </Button>
        ) : null}
      </div>
      {open && r?.total ? (
        <table className="cm-table" style={{ marginTop: 10 }}>
          <thead>
            <tr>
              <th>Room</th>
              <th>Nights</th>
              <th>What differs</th>
              <th>Examples</th>
            </tr>
          </thead>
          <tbody>
            {(r.rooms as Json[])
              .filter((x) => x.mismatched_nights > 0)
              .map((x) => (
                <tr key={x.room_id}>
                  <td>{x.name}</td>
                  <td>{`${x.mismatched_nights} (${prettyDate(x.from)} → ${prettyDate(x.to)})`}</td>
                  <td>{(x.fields as string[]).join(", ")}</td>
                  <td className="muted" style={{ fontSize: 12.5 }}>
                    {(x.examples as Json[])
                      .slice(0, 3)
                      .map((e) => `${prettyDate(e.date)} ${e.label.toLowerCase()}: Bleiben ${fmtVal(e.field, e.ours)}, channel ${fmtVal(e.field, e.theirs)}`)
                      .join(" · ")}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

function fmtVal(field: string, v: unknown) {
  if (v == null) return "—";
  if (field === "rate") return money(Number(v));
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v);
}

// ── Inventory: what channels receive, night by night ────────────────────────
function Inventory({ api, property, canWrite }: { api: ApiClient; property: Json; canWrite: boolean }) {
  const today = ymd(new Date());
  const [from, setFrom] = useState(today);
  const days = 14;
  const { data, error, load } = useLoad(() => api.get(`${BASE}/inventory?property_id=${property.id}&from=${from}&days=${days}`), [api, property.id, from]);
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  if (!data.configured) return <NotConfigured />;
  const rooms = (data.rooms as Json[]) ?? [];
  const dates: string[] = rooms[0] ? (rooms[0].cells as Json[]).map((c) => c.date) : [];
  const shift = (n: number) => {
    const next = ymd(addDays(parseYmd(from), n));
    setFrom(next < today ? today : next);
  };
  const flags = (c: Json) => [c.closed_to_arrival ? "No in" : "", c.closed_to_departure ? "No out" : "", c.max_stay > 0 ? `Max ${c.max_stay}` : ""].filter(Boolean).join(" · ");

  return (
    <div className="col" style={{ gap: 12 }}>
      <ChannelCheck api={api} property={property} canWrite={canWrite} />
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <IconButton icon="chevron_left" title="Earlier" onClick={() => shift(-days)} disabled={from <= today} />
        <div style={{ fontWeight: 600 }}>{dates.length ? `${prettyDate(dates[0])} – ${prettyDate(dates[dates.length - 1])}` : ""}</div>
        <IconButton icon="chevron_right" title="Later" onClick={() => shift(days)} />
        {from !== today ? (
          <Button small kind="text" onClick={() => setFrom(today)}>
            Today
          </Button>
        ) : null}
        <div className="grow" />
        {!data.property.connected ? <Pill tone="idle">Not on any channel yet</Pill> : null}
      </div>
      <div className="card" style={{ overflowX: "auto" }}>
        <table className="cm-table cm-inv">
          <thead>
            <tr>
              <th className="cm-inv-label">Room</th>
              {dates.map((d) => {
                const dt = parseYmd(d);
                return (
                  <th key={d} className={dt.getDay() === 0 || dt.getDay() === 6 ? "we" : ""}>
                    <div>{dt.toLocaleDateString("en-IN", { weekday: "short" })}</div>
                    <div style={{ fontSize: 13, color: "var(--ink)" }}>{dt.getDate()}</div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rooms.map((r) => (
              <React.Fragment key={r.id}>
                <tr className="cm-inv-room">
                  <td colSpan={dates.length + 1}>{r.name}</td>
                </tr>
                <tr>
                  <td className="cm-inv-label">Available</td>
                  {(r.cells as Json[]).map((c) => (
                    <td key={c.date} className={c.stop_sell || c.available === 0 ? "closed" : ""}>
                      {c.stop_sell ? "Closed" : c.blocked ? "0" : c.available}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="cm-inv-label">Price</td>
                  {(r.cells as Json[]).map((c) => (
                    <td key={c.date}>{money(c.price)}</td>
                  ))}
                </tr>
                <tr>
                  <td className="cm-inv-label">Min stay</td>
                  {(r.cells as Json[]).map((c) => (
                    <td key={c.date} className={c.min_stay > 1 ? "ruled" : "muted"}>
                      {c.min_stay}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="cm-inv-label">Rules</td>
                  {(r.cells as Json[]).map((c) => (
                    <td key={c.date} className="ruled" style={{ fontSize: 11.5 }}>
                      {flags(c)}
                    </td>
                  ))}
                </tr>
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <div className="muted" style={{ fontSize: 13 }}>Exactly what your channels receive for each night. Change it in Calendar; updates reach every channel within a minute.</div>
    </div>
  );
}

// ── Bookings: requests waiting for an answer + channel bookings ─────────────
const REQUEST_LABEL: Record<string, string> = {
  reservation_request: "Booking request",
  inquiry: "Inquiry",
  alteration_request: "Change request",
};
const DECLINE_REASONS: { value: string; label: string }[] = [
  { value: "dates_not_available", label: "Dates aren't available" },
  { value: "not_a_good_fit", label: "Not a good fit for the space" },
  { value: "waiting_for_better_reservation", label: "Waiting for a better match" },
  { value: "not_comfortable", label: "Not comfortable with this request" },
  { value: "other", label: "Other" },
];

function stayText(r: Json) {
  if (!r.check_in || !r.check_out) return "";
  const n = Math.round((Date.parse(r.check_out) - Date.parse(r.check_in)) / 86400000);
  return `${prettyDate(r.check_in)} → ${prettyDate(r.check_out)} · ${n} night${n === 1 ? "" : "s"}`;
}

function DeclineDialog({ close }: { close: (v?: Json) => void }) {
  const [reason, setReason] = useState(DECLINE_REASONS[0].value);
  const [message, setMessage] = useState("");
  return (
    <>
      <div className="dialog-title">Decline request</div>
      <div className="dialog-body col" style={{ gap: 12 }}>
        <SelectField label="Reason" value={reason} options={DECLINE_REASONS} onChange={setReason} />
        <TextField id="decline-message" label="Message to the guest" value={message} onChange={setMessage} multiline rows={3} />
        <div className="muted" style={{ fontSize: 12.5 }}>Declining can&apos;t be undone.</div>
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Back
        </Button>
        <Button kind="text" id="decline-send" onClick={() => (message.trim() ? close({ reason, message_to_guest: message.trim() }) : undefined)} disabled={!message.trim()}>
          Decline
        </Button>
      </div>
    </>
  );
}

function OfferDialog({ suggested, close }: { suggested: number | null; close: (v?: number) => void }) {
  const [price, setPrice] = useState(suggested ? String(Math.round(suggested)) : "");
  return (
    <>
      <div className="dialog-title">Send a special offer</div>
      <div className="dialog-body col" style={{ gap: 12 }}>
        <TextField id="offer-price" label="Total price for the stay" value={price} onChange={setPrice} inputMode="decimal" />
        <div className="muted" style={{ fontSize: 12.5 }}>The guest can book at this price for these dates.</div>
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Back
        </Button>
        <Button kind="text" id="offer-send" onClick={() => (parseFloat(price) > 0 ? close(parseFloat(price)) : undefined)}>
          Send offer
        </Button>
      </div>
    </>
  );
}

function RequestCard({ r, canWrite, busy, onResolve }: { r: Json; canWrite: boolean; busy: boolean; onResolve: (r: Json, action: string) => void }) {
  return (
    <div className="card cm-request">
      <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
        <ChannelMark code="ABB" />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontWeight: 700 }}>{r.guest_name}</span>
            <Pill tone={r.kind === "reservation_request" ? "warn" : "idle"}>{REQUEST_LABEL[r.kind] ?? r.kind}</Pill>
          </div>
          <div className="muted" style={{ fontSize: 13.5 }}>
            {[stayText(r), r.guests ? `${r.guests} guest${r.guests === 1 ? "" : "s"}` : "", r.amount ? `${money(r.amount)}${r.currency && r.currency !== "INR" ? ` ${r.currency}` : ""}` : ""].filter(Boolean).join(" · ")}
          </div>
          {r.reply_by ? <div style={{ fontSize: 12.5, color: "var(--warning-ink)", marginTop: 2 }}>{`Reply by ${new Date(r.reply_by).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}`}</div> : null}
        </div>
      </div>
      {canWrite ? (
        <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          {r.kind === "inquiry" ? (
            <>
              <Button small disabled={busy} onClick={() => onResolve(r, "preapprove")}>
                Pre-approve
              </Button>
              <Button small kind="outline" disabled={busy} onClick={() => onResolve(r, "special_offer")}>
                Special offer
              </Button>
            </>
          ) : (
            <>
              <Button small disabled={busy} onClick={() => onResolve(r, "accept")}>
                Accept
              </Button>
              <Button small kind="outline" disabled={busy} onClick={() => onResolve(r, "decline")}>
                Decline
              </Button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ChannelBookings({ api, property, canWrite }: { api: ApiClient; property: Json; canWrite: boolean }) {
  const app = useApp();
  const [status, setStatus] = useState("upcoming");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const requests = useLoad(() => api.get(`${BASE}/requests?property_id=${property.id}`), [api, property.id]);
  const list = useLoad(() => api.get(`${BASE}/bookings?property_id=${property.id}&status=${status}&q=${encodeURIComponent(q.trim())}`), [api, property.id, status, q]);

  const resolve = async (r: Json, action: string) => {
    let body: Json = { action };
    if (action === "decline") {
      const v = await app.openDialog<Json>((c) => <DeclineDialog close={c} />, { width: 480 });
      if (!v) return;
      body = { ...body, ...v };
    } else if (action === "special_offer") {
      const v = await app.openDialog<number>((c) => <OfferDialog suggested={r.amount} close={c} />, { width: 420 });
      if (!v) return;
      body.total_price = v;
    } else if (action === "accept") {
      const ok = await app.confirm({ title: `Accept ${r.guest_name}'s request?`, message: `${stayText(r)}. The booking is confirmed on the channel and added to Reservations.`, confirm: "Accept" });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await api.post(`${BASE}/requests/${r.id}/resolve`, body);
      app.snack({ accept: "Request accepted", decline: "Request declined", preapprove: "Guest pre-approved", special_offer: "Offer sent" }[action] ?? "Done");
      requests.load();
      list.load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const reqData = requests.data;
  const pending = (reqData?.requests as Json[]) ?? [];
  const rows = (list.data?.bookings as Json[]) ?? [];
  return (
    <div className="col" style={{ gap: 16 }}>
      {reqData && reqData.configured === false ? <NotConfigured /> : null}
      {requests.error ? <ErrorBox message={requests.error} onRetry={requests.load} /> : null}
      {pending.length ? (
        <div className="col" style={{ gap: 10 }}>
          <div style={{ fontWeight: 700 }}>{`Waiting for your answer (${pending.length})`}</div>
          <div className="cm-requests">
            {pending.map((r) => (
              <RequestCard key={r.id} r={r} canWrite={canWrite} busy={busy} onResolve={resolve} />
            ))}
          </div>
        </div>
      ) : null}
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        {[
          ["upcoming", "Upcoming"],
          ["past", "Past"],
          ["cancelled", "Cancelled"],
          ["", "All"],
        ].map(([k, label]) => (
          <Chip key={k} selected={status === k} onClick={() => setStatus(k)}>
            {label}
          </Chip>
        ))}
        <div className="grow" />
        <div style={{ width: 260 }}>
          <TextField dense label="Search guest or code" value={q} onChange={setQ} />
        </div>
      </div>
      {list.error ? (
        <ErrorBox message={list.error} onRetry={list.load} />
      ) : !list.data ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty icon="luggage" title="No channel bookings here" subtitle="Bookings from Airbnb, Booking.com and other channels appear here, with every change they've had." />
      ) : (
        <div className="card" style={{ overflowX: "auto" }}>
          <table className="cm-table">
            <thead>
              <tr>
                <th>Guest</th>
                <th>Channel</th>
                <th>Stay</th>
                <th>Room</th>
                <th>Total</th>
                <th>Status</th>
                <th>Changes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => (
                <React.Fragment key={b.id}>
                  <tr className="cm-click" onClick={() => setOpen(open === b.id ? null : b.id)}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{b.guest_name || "Guest"}</div>
                      <div className="muted" style={{ fontSize: 12.5 }}>{[b.ota_code, b.code].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td>{b.channel}</td>
                    <td>{`${prettyDate(b.check_in)} → ${prettyDate(b.check_out)}`}</td>
                    <td>{b.room}</td>
                    <td>{money(b.total)}</td>
                    <td>{b.status === "cancelled" ? <Pill tone="bad">Cancelled</Pill> : b.check_out < ymd(new Date()) ? <Pill tone="idle">Stayed</Pill> : <Pill tone="ok">Confirmed</Pill>}</td>
                    <td>
                      <span className="row" style={{ gap: 4 }}>
                        {b.changes}
                        <Icon name={open === b.id ? "expand_less" : "expand_more"} size={18} color="var(--muted)" />
                      </span>
                    </td>
                  </tr>
                  {open === b.id ? (
                    <tr>
                      <td colSpan={7} style={{ background: "var(--canvas)" }}>
                        <div className="cm-history">
                          {((b.history as Json[]) ?? []).map((e, i) => (
                            <div key={i} className="cm-history-item">
                              <span className="cm-history-dot" />
                              <div>
                                <div style={{ fontWeight: 600, textTransform: "capitalize" }}>{`${e.action} · ${e.by}`}</div>
                                <div className="muted" style={{ fontSize: 12.5 }}>{[e.detail, ago(e.at)].filter(Boolean).join(" · ")}</div>
                              </div>
                            </div>
                          ))}
                          {((b.history as Json[]) ?? []).length === 0 ? <div className="muted">No changes recorded.</div> : null}
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Messages: guest conversations from every channel ────────────────────────
function Messages({ api, property, canWrite }: { api: ApiClient; property: Json; canWrite: boolean }) {
  const app = useApp();
  const wide = useWidth() >= 900;
  const [active, setActive] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const threads = useLoad(() => api.get(`${BASE}/threads?property_id=${property.id}`), [api, property.id]);
  const convo = useLoad(() => (active ? api.get(`${BASE}/threads/${active}/messages`) : Promise.resolve(null)), [api, active]);

  useEffect(() => {
    const el = document.getElementById("cm-convo-end");
    el?.scrollIntoView({ block: "end" });
  }, [convo.data]);

  if (threads.error) return <ErrorBox message={threads.error} onRetry={threads.load} />;
  if (!threads.data) return <Loading />;
  if (threads.data.configured === false) return <NotConfigured />;
  if (threads.data.connected === false) return <Empty icon="forum" title="Not on any channel yet" subtitle="Connect a channel in the Channels tab. Guest messages from Airbnb and Booking.com then appear here." />;
  const list = (threads.data.threads as Json[]) ?? [];
  if (list.length === 0) return <Empty icon="forum" title="No guest messages yet" subtitle="Messages from your channel guests appear here, and your replies go back to the same channel." />;

  const send = async () => {
    if (!active || !text.trim()) return;
    setSending(true);
    try {
      await api.post(`${BASE}/threads/${active}/messages`, { text: text.trim() });
      setText("");
      convo.load();
      threads.load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setSending(false);
    }
  };
  const closeThread = async () => {
    if (!active) return;
    if (!(await app.confirm({ title: "Close this conversation?", message: "It moves out of your open conversations. The guest can still write again.", confirm: "Close" }))) return;
    try {
      await api.post(`${BASE}/threads/${active}/close`, {});
      app.snack("Conversation closed");
      threads.load();
      convo.load();
    } catch (e) {
      app.snack(errorText(e));
    }
  };

  const listPane = (
    <div className="cm-threads">
      {list.map((t) => (
        <button key={t.id} className={`cm-thread${active === t.id ? " active" : ""}`} onClick={() => setActive(t.id)}>
          <div className="row" style={{ gap: 8 }}>
            <span className="grow ellipsis" style={{ fontWeight: 600 }}>{t.title}</span>
            <span className="muted" style={{ fontSize: 12 }}>{ago(t.last_message_at)}</span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <span className="grow ellipsis muted" style={{ fontSize: 13 }}>{t.last_message || "—"}</span>
            {t.closed ? <Pill tone="idle">Closed</Pill> : null}
          </div>
          <div style={{ fontSize: 12, color: "var(--hint)" }}>{[t.channel, t.booking ? `${prettyDate(t.booking.check_in)} → ${prettyDate(t.booking.check_out)}` : ""].filter(Boolean).join(" · ")}</div>
        </button>
      ))}
    </div>
  );

  const thread = convo.data?.thread as Json | undefined;
  const messages = (convo.data?.messages as Json[]) ?? [];
  const convoPane = !active ? (
    <Empty icon="chat" title="Pick a conversation" subtitle="Replies go back to the guest on the channel they wrote from." />
  ) : convo.error ? (
    <ErrorBox message={convo.error} onRetry={convo.load} />
  ) : !convo.data ? (
    <Loading />
  ) : (
    <div className="col" style={{ height: "100%", minHeight: 0 }}>
      <div className="row cm-convo-head" style={{ gap: 8 }}>
        {!wide ? <IconButton icon="arrow_back" title="Back" onClick={() => setActive(null)} /> : null}
        <div className="grow" style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700 }}>{thread?.title}</div>
          <div className="muted" style={{ fontSize: 12.5 }}>{[thread?.channel, thread?.booking ? `Booking ${thread.booking.code}` : ""].filter(Boolean).join(" · ")}</div>
        </div>
        {canWrite && !thread?.closed ? (
          <Button small kind="text" onClick={closeThread}>
            Close
          </Button>
        ) : null}
      </div>
      <div className="cm-convo">
        {messages.map((m) => (
          <div key={m.id} className={`cm-bubble ${m.sender}`}>
            {m.text ? <div style={{ whiteSpace: "pre-wrap" }}>{m.text}</div> : null}
            {((m.attachments as string[]) ?? []).map((u) => (
              <a key={u} href={u} target="_blank" rel="noreferrer" className="row" style={{ gap: 4, fontSize: 13 }}>
                <Icon name="attach_file" size={16} />
                Attachment
              </a>
            ))}
            <div className="cm-bubble-time">{m.at ? new Date(m.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : ""}</div>
          </div>
        ))}
        <div id="cm-convo-end" />
      </div>
      {canWrite ? (
        <div className="row cm-compose" style={{ gap: 8, alignItems: "flex-end" }}>
          <div className="grow">
            <TextField id="cm-reply" label="Write a reply" value={text} onChange={setText} multiline rows={2} />
          </div>
          <Button icon="send" disabled={sending || !text.trim()} onClick={send}>
            Send
          </Button>
        </div>
      ) : null}
    </div>
  );

  return wide ? (
    <div className="card cm-inbox">
      {listPane}
      <div className="cm-inbox-main">{convoPane}</div>
    </div>
  ) : (
    <div className="card cm-inbox narrow">{active ? convoPane : listPane}</div>
  );
}

// ── Reviews ─────────────────────────────────────────────────────────────────
function Stars({ value, onChange }: { value: number; onChange?: (v: number) => void }) {
  return (
    <span className="row" style={{ gap: 2 }}>
      {[1, 2, 3, 4, 5].map((i) => (
        <button key={i} type="button" className="cm-star" disabled={!onChange} onClick={() => onChange?.(i)} aria-label={`${i} star${i === 1 ? "" : "s"}`}>
          <Icon name="star" size={22} fill={i <= value} color={i <= value ? "#E0A32E" : "var(--hint)"} />
        </button>
      ))}
    </span>
  );
}

function GuestReviewDialog({ guest, close }: { guest: string; close: (v?: Json) => void }) {
  const [scores, setScores] = useState({ cleanliness: 5, communication: 5, respect_house_rules: 5 });
  const [text, setText] = useState("");
  const [priv, setPriv] = useState("");
  const [recommend, setRecommend] = useState(true);
  return (
    <>
      <div className="dialog-title">{`Review ${guest}`}</div>
      <div className="dialog-body col" style={{ gap: 12 }}>
        {(
          [
            ["cleanliness", "Cleanliness"],
            ["communication", "Communication"],
            ["respect_house_rules", "Followed house rules"],
          ] as const
        ).map(([k, label]) => (
          <div key={k} className="row" style={{ gap: 10 }}>
            <span className="grow">{label}</span>
            <Stars value={scores[k]} onChange={(v) => setScores((s) => ({ ...s, [k]: v }))} />
          </div>
        ))}
        <TextField id="guest-review-text" label="Public review" value={text} onChange={setText} multiline rows={3} />
        <TextField label="Private note to the guest (optional)" value={priv} onChange={setPriv} multiline rows={2} />
        <label className="row" style={{ gap: 8, fontSize: 14 }}>
          <input type="checkbox" checked={recommend} onChange={(e) => setRecommend(e.target.checked)} style={{ width: 16, height: 16, accentColor: "var(--forest)" }} />
          I&apos;d host this guest again
        </label>
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Back
        </Button>
        <Button kind="text" id="guest-review-send" disabled={!text.trim()} onClick={() => close({ scores, public_review: text.trim(), private_review: priv.trim() || undefined, recommend })}>
          Send review
        </Button>
      </div>
    </>
  );
}

function Reviews({ api, property, canWrite }: { api: ApiClient; property: Json; canWrite: boolean }) {
  const app = useApp();
  const [replying, setReplying] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const { data, error, load } = useLoad(() => api.get(`${BASE}/reviews?property_id=${property.id}`), [api, property.id]);
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  if (data.configured === false) return <NotConfigured />;
  if (data.connected === false) return <Empty icon="reviews" title="Not on any channel yet" subtitle="Connect a channel in the Channels tab. Guest reviews then appear here." />;
  const reviews = (data.reviews as Json[]) ?? [];

  const sendReply = async (rv: Json) => {
    setBusy(true);
    try {
      await api.post(`${BASE}/reviews/${rv.id}/reply`, { text: text.trim() });
      app.snack("Reply posted");
      setReplying(null);
      setText("");
      load();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const reviewGuest = async (rv: Json) => {
    const v = await app.openDialog<Json>((c) => <GuestReviewDialog guest={rv.guest_name} close={c} />, { width: 480 });
    if (!v) return;
    try {
      await api.post(`${BASE}/reviews/${rv.id}/guest-review`, v);
      app.snack(`Review of ${rv.guest_name} sent`);
    } catch (e) {
      app.snack(errorText(e));
    }
  };

  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
        <Stat label="Average score" value={data.average != null ? `${data.average} / 10` : "—"} icon="star" />
        <Stat label="Reviews" value={String(data.total ?? reviews.length)} icon="reviews" />
        <Stat label="Waiting for a reply" value={String(data.unanswered ?? 0)} icon="rate_review" tone={data.unanswered ? "warn" : "ok"} />
      </div>
      {reviews.length === 0 ? <Empty icon="reviews" title="No reviews yet" subtitle="Reviews guests leave on your channels appear here, and you can reply to them." /> : null}
      {reviews.map((rv) => (
        <div key={rv.id} className="card cm-review">
          <div className="row" style={{ gap: 10, alignItems: "flex-start" }}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700 }}>{rv.guest_name}</span>
                <span className="muted" style={{ fontSize: 13 }}>{[rv.channel, rv.received_at ? prettyDate(String(rv.received_at).slice(0, 10)) : ""].filter(Boolean).join(" · ")}</span>
              </div>
              {((rv.scores as Json[]) ?? []).length ? (
                <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{(rv.scores as Json[]).map((sc) => `${String(sc.category).replace(/_/g, " ")} ${sc.score}`).join(" · ")}</div>
              ) : null}
            </div>
            {rv.score != null ? <div className="cm-score">{rv.score}</div> : null}
          </div>
          {rv.content ? <div style={{ marginTop: 10, whiteSpace: "pre-wrap" }}>{rv.content}</div> : null}
          {rv.reply ? (
            <div className="cm-reply">
              <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--forest)" }}>Your reply</div>
              <div style={{ whiteSpace: "pre-wrap" }}>{rv.reply}</div>
            </div>
          ) : null}
          {canWrite && replying === rv.id ? (
            <div className="col" style={{ gap: 8, marginTop: 10 }}>
              <TextField id={`reply-${rv.id}`} label="Your public reply" value={text} onChange={setText} multiline rows={3} />
              <div className="row" style={{ gap: 8 }}>
                <Button small disabled={busy || !text.trim()} onClick={() => sendReply(rv)}>
                  Post reply
                </Button>
                <Button small kind="text" onClick={() => setReplying(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : canWrite ? (
            <div className="row" style={{ gap: 8, marginTop: 10 }}>
              {!rv.replied ? (
                <Button
                  small
                  kind="outline"
                  icon="reply"
                  onClick={() => {
                    setReplying(rv.id);
                    setText("");
                  }}
                >
                  Reply
                </Button>
              ) : null}
              {rv.can_review_guest ? (
                <Button small kind="text" icon="person_check" onClick={() => reviewGuest(rv)}>
                  Review guest
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

// ── Sync log ────────────────────────────────────────────────────────────────
const KIND_LABEL: Record<string, string> = { availability: "Availability", restrictions: "Prices", both: "Prices + availability" };
const EVENT_LABEL: Record<string, string> = {
  booking: "Booking update",
  booking_new: "New booking",
  booking_modification: "Booking changed",
  booking_cancellation: "Booking cancelled",
  booking_unmapped_room: "Booking for unmatched room",
  booking_unmapped_rate: "Booking for unmatched rate",
  non_acked_booking: "Booking waiting",
  sync_error: "Channel error",
  sync_warning: "Channel warning",
  rate_error: "Price rejected",
  message: "Guest message",
  ari: "Inventory change",
};

function SyncLog({ api, propertyId, canWrite }: { api: ApiClient; propertyId: number | null; canWrite: boolean }) {
  const app = useApp();
  const { data, error, load } = useLoad(() => api.get(`${BASE}/sync-log${propertyId ? `?property_id=${propertyId}` : ""}`), [api, propertyId]);
  const [view, setView] = useState<"out" | "in">("out");
  const [busy, setBusy] = useState<number | null>(null);
  const retry = async (j: Json) => {
    setBusy(Number(j.id));
    try {
      const r = await api.post(`${BASE}/outbox/${j.id}/retry`, {});
      app.snack(r.job?.status === "sent" ? "Sent" : "Still failing — we'll keep trying");
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(null);
      load();
    }
  };
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  const jobs = (data.jobs as Json[]) ?? [];
  const events = (data.events as Json[]) ?? [];
  const feed = data.feed as Json | null;
  const tone = (s: string) => (s === "sent" || s === "processed" ? "ok" : s === "failed" || s === "error" ? "bad" : s === "skipped" ? "idle" : "warn");
  const label: Record<string, string> = { sent: "Sent", pending: "Waiting", sending: "Sending", failed: "Failed", skipped: "Skipped", processed: "Done", received: "Received", error: "Error" };
  return (
    <div className="col" style={{ gap: 12 }}>
      {data.configured ? null : <NotConfigured />}
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <div className="cm-seg">
          <button className={view === "out" ? "on" : ""} onClick={() => setView("out")}>{`Sent to channels (${jobs.length})`}</button>
          <button className={view === "in" ? "on" : ""} onClick={() => setView("in")}>{`From channels (${events.length})`}</button>
        </div>
        <span className="grow" />
        <span className="muted" style={{ fontSize: 13 }}>
          {feed ? `Bookings checked ${ago(feed.last_poll_at)}${feed.ok === false ? ` · ${feed.last_error}` : ""}` : "Bookings not checked yet"}
        </span>
        <IconButton icon="refresh" title="Refresh" onClick={load} />
      </div>
      <div className="card" style={{ overflowX: "auto" }}>
        {view === "out" ? (
          jobs.length === 0 ? (
            <div className="muted" style={{ padding: 16 }}>Nothing sent yet. Changes to prices, blocks and bookings show up here.</div>
          ) : (
            <table className="cm-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Property · room</th>
                  <th>What</th>
                  <th>Dates</th>
                  <th>When</th>
                  <th>Task</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td>
                      <Pill tone={tone(j.status)}>{label[j.status] ?? j.status}</Pill>
                    </td>
                    <td>{`${j.property} · ${j.room}`}</td>
                    <td>{j.full_sync ? "Full sync" : KIND_LABEL[j.kind] ?? j.kind}</td>
                    <td>{String(j.from).slice(0, 4) === String(j.to).slice(0, 4) ? `${prettyDate(j.from)} → ${prettyDate(j.to)}` : `${prettyDate(j.from, true)} → ${prettyDate(j.to, true)}`}</td>
                    <td>
                      <div>{ago(j.sent_at ?? j.updated_at)}</div>
                      {j.last_error && j.status !== "sent" ? <div style={{ color: "var(--danger)", fontSize: 12.5 }}>{`${j.last_error}${j.attempts ? ` · try ${j.attempts}` : ""}`}</div> : null}
                    </td>
                    <td className="cm-task">
                      {(j.task_ids as string[] | undefined)?.map((t) => (
                        <div key={t} title="Channel task ID">
                          {t}
                        </div>
                      ))}
                    </td>
                    <td style={{ textAlign: "right" }}>
                      {canWrite && (j.status === "failed" || (j.status === "pending" && j.attempts > 0)) ? (
                        <Button kind="text" small busy={busy === j.id} onClick={() => retry(j)}>
                          Retry
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : events.length === 0 ? (
          <div className="muted" style={{ padding: 16 }}>No messages from channels yet. New bookings, changes and channel errors show up here.</div>
        ) : (
          <table className="cm-table">
            <thead>
              <tr>
                <th>Status</th>
                <th>Event</th>
                <th>Received</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td>
                    <Pill tone={tone(e.status)}>{label[e.status] ?? e.status}</Pill>
                  </td>
                  <td>{EVENT_LABEL[e.event] ?? e.event}</td>
                  <td>{ago(e.received_at)}</td>
                  <td className="muted">{e.error ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
