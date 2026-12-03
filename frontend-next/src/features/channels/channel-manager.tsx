"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useApp } from "@/components/app-provider";
import { Button, Empty, ErrorBox, Icon, IconButton, Loading, SelectField, useWidth } from "@/components/ui";
import type { ApiClient, Json } from "@/lib/api";
import type { Membership } from "@/lib/auth";
import { addDays, ymd } from "@/lib/dates";
import { BookingsApi, money, parseYmd, prettyDate } from "../bookings/api";
import { errorText } from "../bookings/dialogs";
import { IcalChannels } from "./channels-screen";

const BASE = "/api/channels/channex";

type TabKey = "overview" | "channels" | "mapping" | "rooms" | "inventory" | "bookings" | "messages" | "reviews" | "rules" | "content" | "sync" | "ical";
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
      { key: "rules", label: "Rules", icon: "tune", soon: true },
      { key: "content", label: "Content", icon: "photo_library", soon: true },
    ],
  },
  {
    title: "Guests",
    tabs: [
      { key: "bookings", label: "Bookings", icon: "luggage", soon: true },
      { key: "messages", label: "Messages", icon: "forum" },
      { key: "reviews", label: "Reviews", icon: "reviews", soon: true },
    ],
  },
  {
    title: "Health",
    tabs: [
      { key: "sync", label: "Sync log", icon: "sync_alt" },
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
  const needsProperty = !["overview", "sync", "ical"].includes(tab);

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
  else if (tab === "channels") body = <Channels api={api} property={property!} canWrite={canWrite} onChanged={loadProperties} />;
  else if (tab === "mapping") body = <Mapping api={api} property={property!} canWrite={canWrite} onConnect={() => setTab("channels")} />;
  else if (tab === "rooms") body = <RoomsRates api={api} property={property!} canWrite={canWrite} onConnect={() => setTab("channels")} />;
  else if (tab === "inventory") body = <Inventory api={api} property={property!} />;
  else if (tab === "messages") body = <Embedded api={api} property={property!} screen="messages" canWrite={canWrite} title="Guest messages from your channels" text="Chat with Airbnb and Booking.com guests without leaving Bleiben." />;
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

// ── Overview ────────────────────────────────────────────────────────────────
function Overview({ api, onOpen }: { api: ApiClient; onOpen: (t: TabKey) => void }) {
  const app = useApp();
  const { data, error, load } = useLoad(() => api.get(`${BASE}/overview`), [api]);
  if (error) return <ErrorBox message={error} onRetry={load} />;
  if (!data) return <Loading />;
  const sync = data.sync as Json;
  const alerts = (data.alerts as Json[]) ?? [];
  const byChannel = (data.bookings_30d as Json[]) ?? [];
  const syncTone = Number(sync.failed) > 0 ? "bad" : Number(sync.pending) > 0 ? "warn" : "ok";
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
      <div className="muted" style={{ fontSize: 13 }}>Prices, blocks and stay rules are set in Calendar. Every change reaches your channels within a minute.</div>
    </div>
  );
}

// ── Inventory: what channels receive, night by night ────────────────────────
function Inventory({ api, property }: { api: ApiClient; property: Json }) {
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

// ── Embedded screens (Messages) ─────────────────────────────────────────────
function Embedded({ api, property, screen, title, text, canWrite }: { api: ApiClient; property: Json; screen: "inventory" | "messages"; title: string; text: string; canWrite: boolean }) {
  const app = useApp();
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [configured, setConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    api.get(`${BASE}/overview`).then((o) => setConfigured(Boolean(o.configured))).catch(() => setConfigured(false));
  }, [api]);
  const open = async () => {
    setBusy(true);
    try {
      const r = await api.post(`${BASE}/connect-session`, { property_id: Number(property.id), screen });
      setUrl(String(r.url));
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (configured == null) return <Loading />;
  if (!configured) return <NotConfigured />;
  if (url) return <iframe className="cm-frame" src={url} title={title} />;
  if (!property.connected)
    return <Empty icon={screen === "inventory" ? "calendar_view_month" : "forum"} title="Not on any channel yet" subtitle="Connect a channel in the Channels tab first." />;
  return (
    <Empty
      icon={screen === "inventory" ? "calendar_view_month" : "forum"}
      title={title}
      subtitle={text}
      action={
        canWrite || screen === "inventory" ? (
          <Button busy={busy} onClick={open}>
            {screen === "inventory" ? "Open inventory" : "Open messages"}
          </Button>
        ) : undefined
      }
    />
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
                    <td>{KIND_LABEL[j.kind] ?? j.kind}</td>
                    <td>{String(j.from).slice(0, 4) === String(j.to).slice(0, 4) ? `${prettyDate(j.from)} → ${prettyDate(j.to)}` : `${prettyDate(j.from, true)} → ${prettyDate(j.to, true)}`}</td>
                    <td>
                      <div>{ago(j.sent_at ?? j.updated_at)}</div>
                      {j.last_error && j.status !== "sent" ? <div style={{ color: "var(--danger)", fontSize: 12.5 }}>{`${j.last_error}${j.attempts ? ` · try ${j.attempts}` : ""}`}</div> : null}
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
