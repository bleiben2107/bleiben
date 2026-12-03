"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useApp } from "@/components/app-provider";
import { Button, Icon, IconButton, SelectField, Tabs, TextField, useWidth } from "@/components/ui";
import type { ApiClient, Json } from "@/lib/api";
import type { Membership } from "@/lib/auth";
import { ymd } from "@/lib/dates";
import { BookingsApi, bookingSources, prettyDate } from "../bookings/api";
import { errorText, showBookingDetail, StatusPill } from "../bookings/dialogs";

function when(iso: string | null | undefined) {
  if (iso == null) return "never";
  const t = new Date(iso);
  if (isNaN(t.getTime())) return "";
  const m = Math.floor((Date.now() - t.getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ago`;
  return `${prettyDate(ymd(t))}, ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}

/** iCal sync (Channel Manager → iCal links tab): connected calendars, connect/map/disconnect, export links, sync history/errors and conflicts. */
export function IcalChannels({ api, bookings, membership, embedded = false }: { api: ApiClient; bookings: BookingsApi; membership: Membership; embedded?: boolean }) {
  const app = useApp();
  const wide = useWidth() >= 900;
  const [data, setData] = useState<Json | null>(null);
  const [conflicts, setConflicts] = useState<Json[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState(0);
  const canWrite = membership.can("channels.write");

  const load = useCallback(async () => {
    try {
      const r = await api.get("/api/channels");
      const c = await api.get("/api/channels/conflicts/list?status=all");
      setData(r);
      setConflicts(c as Json[]);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [api]);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setBusy(false);
      load();
    }
  };

  const connect = async (existing?: Json) => {
    const rooms = ((data?.exports as Json[]) ?? []) as Json[];
    if (rooms.length === 0) return app.snack("Add a property with rooms first.");
    const r = await app.openDialog<Record<string, Json>>((close) => <ConnectDialog channels={data!.channels} rooms={rooms} existing={existing} close={close} />, { width: 528 });
    if (!r) return;
    await run(async () => {
      const res = existing == null ? await api.post("/api/channels", r) : await api.patch(`/api/channels/${existing.id}`, r);
      const first = res?.first_sync;
      app.snack(
        existing != null
          ? "Calendar updated"
          : first?.ok === true
            ? `Connected · ${first.added} imported, ${first.skipped_echo} already in Bleiben${Number(first.conflicts) > 0 ? `, ${first.conflicts} conflict(s) to review` : ""}`
            : `Connected, but the first sync failed: ${first?.error}`,
      );
    });
  };
  const sync = (c: Json) =>
    run(async () => {
      const r = await api.post(`/api/channels/${c.id}/sync`, {});
      app.snack(r.ok === true ? `Synced · ${r.added} new, ${r.updated} changed, ${r.removed} removed` : `Sync failed: ${r.error}`);
    });
  const disconnect = async (c: Json) => {
    const ok = await app.confirm({ title: `Disconnect ${c.name}?`, message: "Syncing stops and future dates imported from this calendar are released in Bleiben. Remove our export link in the other site too.", confirm: "Disconnect", cancel: "Keep", danger: true });
    if (!ok) return;
    await run(async () => {
      await api.delete(`/api/channels/${c.id}`);
      app.snack("Disconnected · future imported stays released");
    });
  };
  const history = async (c: Json) => {
    const runs = (await api.get(`/api/channels/${c.id}/history`)) as Json[];
    await app.openDialog<void>(
      (close) => (
        <>
          <div className="dialog-title">{`Sync history · ${c.name}`}</div>
          <div className="dialog-body" style={{ height: 400, overflow: "auto" }}>
            {runs.length === 0 ? (
              <div>No syncs yet.</div>
            ) : (
              runs.map((r, i) => (
                <div key={i} className="row" style={{ gap: 12, padding: "6px 0" }}>
                  <Icon name={r.status === "ok" ? "check_circle" : "error"} color={r.status === "ok" ? "var(--success)" : "var(--danger)"} />
                  <div>
                    <div style={{ fontSize: 14 }}>{r.status === "ok" ? `${r.events} events · ${r.added} new · ${r.updated} changed · ${r.removed} removed${Number(r.conflicts) > 0 ? ` · ${r.conflicts} conflict(s)` : ""}` : `${r.error}`}</div>
                    <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{`${when(r.at)} · ${r.duration_ms} ms`}</div>
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="dialog-actions">
            <Button kind="text" onClick={() => close()}>
              Close
            </Button>
          </div>
        </>
      ),
      { width: 568 },
    );
  };
  const resolve = async (c: Json) => {
    const note = await app.openDialog<string>((close) => <ResolveDialog close={close} />, { width: 508 });
    if (note != null) await run(() => api.post(`/api/channels/conflicts/${c.id}/resolve`, { note }));
  };

  const d = data;
  if (d == null)
    return (
      <div className="center" style={{ height: "100%", minHeight: 300 }}>
        {error ? error : <div className="spinner" />}
      </div>
    );
  const conns = (d.connections as Json[]) ?? [];
  const exports = (d.exports as Json[]) ?? [];
  const open = (conflicts ?? []).filter((c) => c.status === "open");

  const connections =
    conns.length === 0 ? (
      <div className="center" style={{ padding: 40 }}>
        <div style={{ maxWidth: 520, color: "var(--muted)", lineHeight: 1.5, whiteSpace: "pre-line" }}>
          {"No calendars connected yet.\n\n1. In Airbnb (Calendar → Availability → Connect calendars) or Booking.com (Calendar → Sync calendars), copy the export link.\n2. Click Connect calendar, paste it and pick the room.\n3. Paste our export link for that room back into the other site."}
        </div>
      </div>
    ) : (
      <div style={{ paddingTop: 12 }}>
        {conns.map((c) => (
          <div key={c.id} className="card" style={{ marginBottom: 10, padding: 14 }}>
            <div className="row" style={{ gap: 8 }}>
              <Icon name={c.status === "error" ? "sync_problem" : "sync"} color={c.status === "error" ? "var(--danger)" : "var(--forest)"} />
              <span className="grow" style={{ fontSize: 16, fontWeight: 700 }}>{`${c.name}`}</span>
              <StatusPill status={c.status === "error" ? "cancelled" : "confirmed"} label={c.status === "error" ? "Error" : "Syncing"} />
            </div>
            <div style={{ color: "var(--muted)", fontSize: 13.5, marginTop: 4 }}>{`${c.channel_label} → ${c.property} · ${c.room} · ${c.url_masked}`}</div>
            <div style={{ fontSize: 13 }}>{`Last synced ${when(c.last_sync_at)} · last success ${when(c.last_success_at)}`}</div>
            {c.last_error != null ? <div style={{ color: "var(--danger)", fontSize: 13, paddingTop: 4 }}>{`${c.last_error} · retrying ${when(c.next_sync_at).replace(" ago", "")}`}</div> : null}
            <div className="wrap" style={{ gap: 4 }}>
              {canWrite ? (
                <Button kind="text" icon="refresh" small disabled={busy} onClick={() => sync(c)}>
                  {c.status === "error" ? "Retry now" : "Sync now"}
                </Button>
              ) : null}
              <Button kind="text" small onClick={() => history(c)}>
                History
              </Button>
              {canWrite ? (
                <Button kind="text" small onClick={() => connect(c)}>
                  Edit mapping
                </Button>
              ) : null}
              {canWrite ? (
                <Button kind="text-danger" small onClick={() => disconnect(c)}>
                  Disconnect
                </Button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    );

  const exportsTab = (
    <div style={{ paddingTop: 12 }}>
      <div className="muted">Paste a room&apos;s link into Airbnb / Booking.com so they close dates when the room is sold out or blocked in Bleiben. Keep links private.</div>
      <div style={{ height: 8 }} />
      {exports.length === 0 ? <div className="muted">No rooms yet.</div> : null}
      {exports.map((e) => (
        <div key={e.room_id} className="card row" style={{ marginBottom: 8, padding: "12px 16px", gap: 8 }}>
          <div className="grow" style={{ minWidth: 0 }}>
            <div>{`${e.property} · ${e.room}`}</div>
            <div style={{ fontSize: 12.5, color: "var(--muted)", wordBreak: "break-all", userSelect: "all" }}>{`${e.url}`}</div>
          </div>
          <IconButton
            icon="content_copy"
            title="Copy link"
            onClick={async () => {
              await navigator.clipboard?.writeText(`${e.url}`).catch(() => {});
              app.snack("Link copied");
            }}
          />
          {canWrite ? <IconButton icon="autorenew" title="Reset link (the old one stops working)" onClick={() => run(() => api.post(`/api/channels/exports/${e.room_id}/regenerate`, {}))} /> : null}
        </div>
      ))}
    </div>
  );

  const list = conflicts ?? [];
  const conflictsTab =
    list.length === 0 ? (
      <div className="center muted" style={{ padding: 40 }}>
        No conflicts. Overlapping stays from synced calendars appear here.
      </div>
    ) : (
      <div style={{ paddingTop: 12 }}>
        {list.map((c) => (
          <div key={c.id} className="card" style={{ marginBottom: 10, padding: 14 }}>
            <div className="row" style={{ gap: 8 }}>
              <Icon name={c.status === "open" ? "warning" : "check_circle"} color={c.status === "open" ? "var(--warning-ink)" : "var(--success)"} />
              <span className="grow" style={{ fontWeight: 700 }}>{`${c.property} · ${c.room} · ${((c.dates as string[]) ?? []).map((x) => prettyDate(`${x}`)).join(", ")}`}</span>
            </div>
            <div style={{ height: 4 }} />
            {c.booking != null ? <div>{`${c.channel_label}: ${c.booking.guest} (${c.booking.code}) · ${prettyDate(c.booking.check_in)} → ${prettyDate(c.booking.check_out)}`}</div> : null}
            {((c.overlapping as Json[]) ?? []).map((o, i) => (
              <div key={i}>{`Already booked: ${o.guest} (${o.code}) · ${bookingSources[o.source] ?? o.source} · ${prettyDate(o.check_in)} → ${prettyDate(o.check_out)}`}</div>
            ))}
            {c.status !== "open" ? <div className="muted">{`Resolved by ${c.resolved_by}: ${c.resolution}`}</div> : null}
            {c.status === "open" ? (
              <div className="wrap" style={{ gap: 4 }}>
                {c.booking != null ? (
                  <Button kind="text" small onClick={() => showBookingDetail(app, { api: bookings, bookingId: Number(c.booking.id), membership }).then(() => load())}>
                    Open imported stay
                  </Button>
                ) : null}
                {canWrite ? (
                  <Button id={`resolve-${c.id}`} kind="text" small onClick={() => resolve(c)}>
                    Mark resolved
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    );

  return (
    <div className="col" style={{ height: "100%", padding: embedded ? 0 : `18px ${wide ? 32 : 12}px 0` }}>
      <div className={`row${embedded ? "" : " page-head"}`} style={{ gap: 12, flexWrap: "wrap", marginBottom: 6 }}>
        <div className="grow" style={{ minWidth: 240 }}>
          {embedded ? null : <div style={{ fontFamily: "var(--font-display)", letterSpacing: "-0.04em", fontSize: 30, fontWeight: 600 }}>Channel Manager</div>}
          <div className="muted">{`For sites not connected directly: sync calendars with iCal links. iCal isn't instant — calendars refresh every ${d.sync_every_minutes} minutes.`}</div>
        </div>
        {canWrite ? (
          <Button id="connect-calendar" icon="add_link" disabled={busy} onClick={() => connect()} style={{ width: 200 }}>
            Connect calendar
          </Button>
        ) : null}
      </div>
      {busy ? (
        <div className="progress" style={{ height: 2 }}>
          <div style={{ width: "40%" }} />
        </div>
      ) : null}
      <div style={{ height: 8 }} />
      <Tabs tabs={[`Connected (${conns.length})`, "Export links", `Conflicts${open.length === 0 ? "" : ` (${open.length})`}`]} index={tab} onChange={setTab} />
      <div className="grow" style={{ overflow: "auto", minHeight: 0 }}>
        {tab === 0 ? connections : tab === 1 ? exportsTab : conflictsTab}
      </div>
    </div>
  );
}

function ResolveDialog({ close }: { close: (v?: string) => void }) {
  const [note, setNote] = useState("");
  return (
    <>
      <div className="dialog-title">Resolve conflict</div>
      <div className="dialog-body">
        <div>Sort it out with the guests first (move one stay, or cancel on one site), then note what you did.</div>
        <div style={{ height: 10 }} />
        <TextField id="resolve-note" label="How was it resolved?" value={note} onChange={setNote} multiline rows={2} />
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Back
        </Button>
        <Button id="resolve-save" kind="text" onClick={() => close(note)}>
          Mark resolved
        </Button>
      </div>
    </>
  );
}

function ConnectDialog({ channels, rooms, existing, close }: { channels: Record<string, string>; rooms: Json[]; existing?: Json; close: (v?: Record<string, Json>) => void }) {
  const editing = existing != null;
  const [channel, setChannel] = useState<string>(existing?.channel ?? "airbnb");
  const [room, setRoom] = useState<number>(Number(existing?.room_id ?? rooms[0].room_id));
  const [name, setName] = useState<string>(existing?.name ?? "");
  const [url, setUrl] = useState("");
  return (
    <>
      <div className="dialog-title">{editing ? "Edit calendar" : "Connect a calendar"}</div>
      <div className="dialog-body col" style={{ gap: 12 }}>
        <SelectField label="Channel" value={channel} options={Object.entries(channels).map(([v, l]) => ({ value: v, label: `${l}` }))} onChange={setChannel} />
        <SelectField label="Bleiben room" value={room} options={rooms.map((r) => ({ value: Number(r.room_id), label: `${r.property} · ${r.room}` }))} onChange={setRoom} />
        <TextField id="channel-url" label={editing ? "New iCal link (leave empty to keep)" : "iCal export link (https://…ics)"} value={url} onChange={setUrl} />
        <TextField label="Name (optional)" value={name} onChange={setName} />
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Cancel
        </Button>
        <Button
          id="channel-save"
          kind="text"
          onClick={() => {
            if (!editing && !url.trim()) return;
            close({ channel, room_id: room, ...(url.trim() ? { url: url.trim() } : {}), ...(name.trim() ? { name: name.trim() } : {}) });
          }}
        >
          {editing ? "Save" : "Connect"}
        </Button>
      </div>
    </>
  );
}


