"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "@/components/app-provider";
import { pickDate } from "@/components/date-picker";
import { Button, Icon, IconButton, Loading, PopupMenu, TextField, useWidth } from "@/components/ui";
import type { ApiClient, Json } from "@/lib/api";
import type { Membership } from "@/lib/auth";
import { ymd } from "@/lib/dates";
import { BookingsApi, money, prettyDate } from "../bookings/api";
import { errorText, showBookingDetail, StatusPill } from "../bookings/dialogs";
import { Segmented } from "../dashboard/dashboard-screen";

type App = ReturnType<typeof useApp>;

const stages: Record<string, string> = { any: "Any stage", upcoming: "Upcoming", ongoing: "Ongoing", completed: "Completed", cancelled: "Cancelled" };

function ago(iso: string) {
  const t = new Date(iso);
  if (isNaN(t.getTime())) return "";
  const m = Math.floor((Date.now() - t.getTime()) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}
function clock(iso: string) {
  const t = new Date(iso);
  if (isNaN(t.getTime())) return "";
  return `${prettyDate(ymd(t))}, ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}
function mins(m: number | null | undefined) {
  if (m == null) return "—";
  if (m < 60) return `${Math.round(m)} min`;
  if (m < 1440) return `${(m / 60).toFixed(1)} h`;
  return `${(m / 1440).toFixed(1)} d`;
}

/** Picks a date then a time (IST) — the Flutter date picker + showTimePicker. */
async function pickWhen(app: App, initial?: Date | null): Promise<Date | null> {
  const now = new Date();
  const start = initial ?? new Date(now.getTime() + 3600000);
  const d = await pickDate(app, { initial: start, firstDate: now, lastDate: new Date(now.getTime() + 365 * 86400000), help: "Send on (IST)" });
  if (!d) return null;
  const t = await app.openDialog<string>((close) => <TimeDialog initial={`${String(start.getHours()).padStart(2, "0")}:${String(start.getMinutes()).padStart(2, "0")}`} close={close} />, { width: 320, white: true });
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);
}
function TimeDialog({ initial, close }: { initial: string; close: (v?: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <>
      <div className="dialog-title" style={{ fontSize: 16 }}>
        Send at (IST)
      </div>
      <div className="dialog-body">
        <input type="time" value={v} onChange={(e) => setV(e.target.value)} style={{ fontFamily: "var(--font-display)", letterSpacing: "-0.035em", fontSize: 28, padding: 8, border: "1px solid var(--border)", borderRadius: 10, width: "100%", fontWeight: 500 }} />
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Cancel
        </Button>
        <Button kind="text" onClick={() => close(v)} disabled={!v}>
          OK
        </Button>
      </div>
    </>
  );
}

/**
 * Host Control Center → Messages: conversations per booking, reply / log guest
 * message, quick replies with variables, send later, team note, per-user
 * flags, reply times, details panel.
 */
export function InboxScreen({ api, bookings, membership, onUnreadChanged }: { api: ApiClient; bookings: BookingsApi; membership: Membership; onUnreadChanged?: () => void }) {
  const app = useApp();
  const width = useWidth();
  const wide = width >= 1000;
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"all" | "starred" | "archived">("all");
  const [unread, setUnread] = useState(false);
  const [channel, setChannel] = useState("all");
  const [stage, setStage] = useState("any");
  const [list, setList] = useState<Json | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef(search);
  searchRef.current = search;

  const load = useCallback(
    async (quiet = false) => {
      const q: Record<string, string> = { view };
      if (unread) q.unread = "true";
      if (channel !== "all") q.channel = channel;
      if (stage !== "any") q.stage = stage;
      if (searchRef.current.trim().length >= 2) q.q = searchRef.current.trim();
      try {
        setList(await api.get(`/api/messages?${Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`));
        onUnreadChanged?.();
      } catch (e) {
        if (!quiet) setError(errorText(e));
      }
    },
    [api, view, unread, channel, stage, onUnreadChanged],
  );
  useEffect(() => {
    load();
    const t = setInterval(() => load(true), 30000);
    return () => clearInterval(t);
  }, [load]);

  const items = ((list?.items as Json[]) ?? []) as Json[];
  const channels = (list?.channels ?? {}) as Record<string, string>;
  const miniDrop = (value: string, opts: Record<string, string>, set: (v: string) => void) => (
    <select value={opts[value] !== undefined ? value : Object.keys(opts)[0]} onChange={(e) => set(e.target.value)} style={{ border: "none", background: "transparent", fontSize: 13.5, cursor: "pointer", padding: 4 }}>
      {Object.entries(opts).map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </select>
  );

  const tile = (t: Json) => {
    const selected = t.id === openId;
    const last = t.last_message;
    const isUnread = t.unread === true;
    const b = t.booking;
    const name = (t.guest_name as string) ?? "";
    return (
      <button key={t.id} id={`thread-${t.id}`} onClick={() => setOpenId(Number(t.id))} className="row" style={{ width: "100%", padding: 10, gap: 10, alignItems: "flex-start", background: selected ? "var(--sage)" : "transparent", border: "none", borderRadius: 10, cursor: "pointer", textAlign: "left" }}>
        <span className="avatar" style={{ width: 36, height: 36, background: "var(--sand)", color: "var(--ink-soft)" }}>
          {name ? name[0].toUpperCase() : "?"}
        </span>
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="row" style={{ gap: 4 }}>
            {t.priority === true ? <Icon name="flag" fill size={14} color="var(--danger)" /> : null}
            <span className="grow ellipsis" style={{ fontWeight: isUnread ? 800 : 600 }}>
              {name}
            </span>
            {t.starred === true ? <Icon name="star" fill size={14} color="var(--clay)" /> : null}
            <span style={{ fontSize: 12, color: "var(--muted)" }}>{ago(t.last_message_at ?? "")}</span>
          </span>
          <span className="ellipsis" style={{ display: "block", fontSize: 12, color: "var(--muted)" }}>{`${t.channel_label} · ${t.property.title}${b == null ? "" : ` · ${prettyDate(b.check_in)}–${prettyDate(b.check_out)}`}`}</span>
          <span className="ellipsis" style={{ display: "block", marginTop: 2, fontSize: 13, fontWeight: isUnread ? 600 : 400, color: isUnread ? "var(--ink)" : "var(--muted)" }}>
            {last == null ? "No messages yet" : `${last.direction === "out" ? "You: " : ""}${last.body}`}
          </span>
          {t.waiting_since != null ? <span style={{ display: "block", fontSize: 11.5, color: "var(--warning-ink)" }}>{`Waiting ${ago(t.waiting_since)}`}</span> : null}
        </span>
        {isUnread ? <span style={{ marginLeft: 6, marginTop: 6, width: 8, height: 8, borderRadius: 4, background: "var(--clay)", flexShrink: 0 }} /> : null}
      </button>
    );
  };

  const listPane = (
    <div className="col" style={{ height: "100%" }}>
      <div className="row page-head" style={{ marginBottom: 0, paddingBottom: 12 }}>
        <span className="grow" style={{ fontFamily: "var(--font-display)", letterSpacing: "-0.04em", fontSize: 30, fontWeight: 600 }}>
          Messages
        </span>
        <button id="reply-times" className="chip" style={{ cursor: "pointer", border: "1px solid var(--border)" }} onClick={() => app.openDialog<void>((close) => <ReplyTimes api={api} close={close} />, { width: 528 })}>
          <Icon name="timer" size={16} />
          Reply times
        </button>
      </div>
      <div style={{ marginTop: 10 }}>
        <Segmented
          value={view}
          options={[
            ["all", "All"],
            ["starred", "Starred"],
            ["archived", "Archived"],
          ]}
          onChange={setView}
        />
      </div>
      <TextField
        id="inbox-search"
        value={search}
        onChange={(v) => {
          setSearch(v);
          searchRef.current = v;
          if (v.trim().length >= 2 || v === "") load(true);
        }}
        placeholder="Search guest, property or message"
        prefix={<Icon name="search" />}
        dense
        style={{ marginTop: 10 }}
      />
      <div className="wrap" style={{ gap: 8, marginTop: 8 }}>
        <button id="unread-filter" className={`chip choice${unread ? " selected" : ""}`} onClick={() => setUnread(!unread)}>
          {unread ? <Icon name="check" size={15} /> : null}
          Unread
        </button>
        {miniDrop(channel, { all: "All channels", ...channels }, setChannel)}
        {miniDrop(stage, stages, setStage)}
      </div>
      <div style={{ fontSize: 12.5, color: "var(--muted)", padding: "6px 0" }}>{`Waiting on you, most urgent first · ${items.length} result${items.length === 1 ? "" : "s"}`}</div>
      <div className="grow" style={{ overflow: "auto", minHeight: 0 }}>
        {list == null ? (
          error ? (
            <div className="center">{error}</div>
          ) : (
            <Loading />
          )
        ) : items.length === 0 ? (
          <div className="center muted" style={{ padding: 20, textAlign: "center", height: "100%" }}>
            {view === "archived" ? "Nothing archived." : unread ? "No unread conversations. You're all caught up." : channel !== "all" ? `No conversations on ${channels[channel] ?? channel} yet.` : "No conversations yet. Each booking gets a conversation here."}
          </div>
        ) : (
          items.map((t, i) => (
            <div key={t.id} style={{ borderTop: i > 0 ? "1px solid var(--border)" : undefined }}>
              {tile(t)}
            </div>
          ))
        )}
      </div>
      <div style={{ fontSize: 11.5, color: "var(--hint)", paddingTop: 6 }}>Stars, priority and filters are yours alone. Your team sees their own.</div>
    </div>
  );

  const thread =
    openId == null ? (
      <div className="center muted" style={{ height: "100%" }}>
        Choose a conversation
      </div>
    ) : (
      <Thread key={openId} id={openId} api={api} bookings={bookings} membership={membership} wide={width >= 1350} onBack={wide ? undefined : () => setOpenId(null)} onChanged={() => load(true)} />
    );

  return (
    <div style={{ height: "100%", padding: `18px ${wide ? 32 : 12}px 12px` }}>
      {wide ? (
        <div className="row" style={{ height: "100%", alignItems: "stretch", gap: 14 }}>
          <div style={{ width: 380, flexShrink: 0 }}>{listPane}</div>
          <div className="grow" style={{ minHeight: 0 }}>
            {thread}
          </div>
        </div>
      ) : openId == null ? (
        listPane
      ) : (
        thread
      )}
    </div>
  );
}

function Thread({ id, api, bookings, membership, wide, onBack, onChanged }: { id: number; api: ApiClient; bookings: BookingsApi; membership: Membership; wide: boolean; onBack?: () => void; onChanged: () => void }) {
  const app = useApp();
  const [compose, setCompose] = useState("");
  const [note, setNote] = useState("");
  const [t, setT] = useState<Json | null>(null);
  const [qr, setQr] = useState<Json | null>(null);
  const [logGuest, setLogGuest] = useState(false);
  const [sending, setSending] = useState(false);
  const [editingNote, setEditingNote] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const canWrite = membership.can("messages.write");
  const base = `/api/messages/${id}`;

  const load = useCallback(
    async (markRead = false) => {
      try {
        if (markRead && canWrite) await api.post(`${base}/state`, { read: true });
        const r = await api.get(base);
        setT(r);
        setNote(r.note?.text ?? "");
        if (markRead) onChanged();
        setTimeout(() => scroll.current?.scrollTo({ top: scroll.current.scrollHeight }), 0);
      } catch (e) {
        app.snack(errorText(e));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, base, canWrite],
  );
  useEffect(() => {
    load(true);
    api
      .get("/api/messages/quick-replies")
      .then(setQr)
      .catch(() => {});
  }, [api, load]);

  const state = async (body: Record<string, Json>, done: string) => {
    try {
      await api.post(`${base}/state`, body);
      app.snack(done);
      await load();
      onChanged();
    } catch (e) {
      app.snack(errorText(e));
    }
  };
  const send = async () => {
    const text = compose.trim();
    if (!text) return;
    setSending(true);
    try {
      await api.post(`${base}/messages`, { body: text, direction: logGuest ? "in" : "out" });
      setCompose("");
      await load();
      onChanged();
    } catch (e) {
      app.snack(errorText(e));
    } finally {
      setSending(false);
    }
  };
  const sendLater = async () => {
    const text = compose.trim();
    if (!text) return app.snack("Write the message first");
    const when = await pickWhen(app);
    if (!when) return;
    try {
      await api.post(`${base}/scheduled`, { body: text, send_at: when.toISOString() });
      setCompose("");
      app.snack(`Scheduled for ${clock(when.toISOString())}`);
      load();
    } catch (e) {
      app.snack(errorText(e));
    }
  };
  const putInReply = (text: string) => {
    setCompose((cur) => (cur.trim() ? `${cur.trim()}\n${text}` : text));
    setLogGuest(false);
  };
  const quickReplies = async () => {
    if (!qr) return;
    const picked = await app.openDialog<string>((close) => <QuickReplies api={api} initial={qr} close={close} />, { width: 608 });
    setQr(await api.get("/api/messages/quick-replies"));
    if (picked == null) return;
    // Preview with this guest's details filled in.
    const r = await api.post(`${base}/render`, { body: picked });
    putInReply(r.body as string);
  };

  if (t == null) return <Loading style={{ height: "100%" }} />;
  const b = t.booking;
  const header = (
    <div className="row" style={{ padding: 8, gap: 4 }}>
      {onBack ? <IconButton icon="arrow_back" title="Back to conversations" onClick={onBack} /> : null}
      <div className="grow" style={{ marginLeft: 6 }}>
        <div style={{ fontSize: 17, fontWeight: 700 }}>{t.guest_name}</div>
        <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{`${t.channel_label} · ${t.property.title}${b == null ? "" : ` · ${b.code}`}`}</div>
      </div>
      {!wide && b != null ? <IconButton icon="info" title="Conversation details" onClick={() => app.openDialog<void>(() => <Details t={t} onManage={manage} onPut={putInReply} />, { width: 420, white: true })} /> : null}
      <IconButton icon="star" title={t.starred === true ? "Unstar" : "Star"} color="var(--clay)" onClick={() => state({ starred: t.starred !== true }, t.starred === true ? "Unstarred" : "Starred")} fill={t.starred === true} />
      <IconButton icon={t.priority === true ? "flag" : "outlined_flag"} title={t.priority === true ? "Remove priority" : "Mark as priority"} color="var(--danger)" onClick={() => state({ priority: t.priority !== true }, t.priority === true ? "Priority removed" : "Marked as priority")} />
      <PopupMenu
        title="More"
        items={[
          { value: "unread", label: "Mark as unread" },
          { value: "archive", label: t.archived === true ? "Move to inbox" : "Archive" },
        ]}
        onSelect={(v) => (v === "unread" ? state({ read: false }, "Marked as unread") : state({ archived: t.archived !== true }, t.archived === true ? "Moved to inbox" : "Archived"))}
      />
    </div>
  );

  async function manage(bid: number) {
    const changed = await showBookingDetail(app, { api: bookings, bookingId: bid, membership });
    if (changed) load();
  }

  const n = t.note;
  const noteBox = (
    <div style={{ padding: 10, background: "rgba(244,232,214,.6)", borderRadius: 10 }}>
      <div className="row" style={{ gap: 6 }}>
        <Icon name="sticky_note_2" size={16} color="var(--warning-ink)" />
        <span className="grow" style={{ fontWeight: 700, color: "var(--warning-ink)" }}>
          Team note
        </span>
        {canWrite ? (
          <Button
            kind="text"
            small
            onClick={async () => {
              if (editingNote) {
                try {
                  await api.put(`${base}/note`, { text: note });
                  app.snack("Note saved");
                  await load();
                } catch (e) {
                  app.snack(errorText(e));
                }
              }
              setEditingNote(!editingNote);
            }}
          >
            {editingNote ? "Save" : n == null ? "Add" : "Edit"}
          </Button>
        ) : null}
      </div>
      {editingNote ? (
        <TextField id="team-note" value={note} onChange={setNote} multiline rows={3} />
      ) : n != null ? (
        <div>{n.text}</div>
      ) : (
        <div style={{ fontSize: 12.5, color: "var(--warning-ink)" }}>Only your team can see this. It is never sent to the guest.</div>
      )}
      {n != null && !editingNote ? <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{`Last edited by ${n.edited_by} · ${clock(n.edited_at)}`}</div> : null}
    </div>
  );

  const bubble = (m: Json, i: number) => {
    const out = m.direction === "out";
    return (
      <div key={i} className="row" style={{ justifyContent: out ? "flex-end" : "flex-start" }}>
        <div style={{ maxWidth: 480, margin: "4px 0", padding: "8px 12px", background: out ? "var(--forest)" : "var(--paper)", border: out ? undefined : "1px solid var(--border)", borderRadius: 12 }}>
          <div style={{ color: out ? "#fff" : "var(--ink)", whiteSpace: "pre-wrap", userSelect: "text" }}>{m.body}</div>
          <div style={{ marginTop: 3, fontSize: 11, color: out ? "rgba(255,255,255,.7)" : "var(--muted)" }}>
            {`${m.by} · ${clock(m.at)}${m.scheduled === true ? " · scheduled" : ""}${m.logged_by != null ? ` · logged by ${m.logged_by}` : ""}${out ? " · recorded" : ""}`}
          </div>
        </div>
      </div>
    );
  };

  const scheduled = (s: Json) => {
    const held = s.status === "held";
    const sid = Number(s.id);
    const act = async (f: () => Promise<unknown>, done: string) => {
      try {
        await f();
        app.snack(done);
        load();
      } catch (e) {
        app.snack(errorText(e));
      }
    };
    return (
      <div key={`s${sid}`} className="row" style={{ justifyContent: "flex-end" }}>
        <div style={{ maxWidth: 480, margin: "4px 0", padding: 10, border: `1px solid ${held ? "var(--danger)" : "var(--border-strong)"}`, borderRadius: 12 }}>
          <div style={{ whiteSpace: "pre-wrap" }}>{s.body}</div>
          <div style={{ marginTop: 4, fontSize: 12, color: held ? "var(--danger)" : "var(--muted)" }}>{held ? `Held — ${s.held_reason}. Check it, then send or reschedule.` : `Scheduled for ${clock(s.send_at)} · by ${s.by_name}`}</div>
          {canWrite ? (
            <div className="wrap" style={{ gap: 4 }}>
              <Button kind="text" small onClick={() => act(() => api.post(`${base}/scheduled/${sid}/send-now`, {}), "Sent")}>
                Send now
              </Button>
              <Button
                kind="text"
                small
                onClick={async () => {
                  const when = await pickWhen(app, s.send_at ? new Date(s.send_at) : null);
                  if (when) await act(() => api.patch(`${base}/scheduled/${sid}`, { send_at: when.toISOString() }), "Rescheduled");
                }}
              >
                Edit time
              </Button>
              <Button kind="text" small onClick={() => act(() => api.delete(`${base}/scheduled/${sid}`), "Scheduled message cancelled")}>
                Cancel
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  const msgs = (t.messages as Json[]) ?? [];
  const composer = (
    <div style={{ padding: "8px 12px 12px", borderTop: "1px solid var(--border)" }}>
      <div className="wrap" style={{ gap: "4px 6px" }}>
        <button className={`chip choice${!logGuest ? " selected" : ""}`} onClick={() => setLogGuest(false)}>
          {!logGuest ? <Icon name="check" size={15} /> : null}
          Reply
        </button>
        <button id="log-guest" className={`chip choice${logGuest ? " selected" : ""}`} onClick={() => setLogGuest(true)}>
          {logGuest ? <Icon name="check" size={15} /> : null}
          Log guest message
        </button>
        <Button id="quick-replies" kind="text" icon="bolt" small onClick={quickReplies}>
          Quick replies
        </Button>
      </div>
      <div className="field" style={{ marginTop: 6 }}>
        <div className="field-box">
          <textarea
            id="composer"
            value={compose}
            rows={2}
            placeholder={logGuest ? "Paste what the guest sent" : "Write a message — {guest_first_name} and other variables are filled in"}
            onChange={(e) => setCompose(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.ctrlKey) send();
            }}
            style={{ padding: "10px 12px", minHeight: 52, maxHeight: 140 }}
          />
        </div>
      </div>
      <div className="row" style={{ marginTop: 6, gap: 8 }}>
        <span className="grow" style={{ fontSize: 11.5, color: "var(--muted)" }}>
          {logGuest ? "Saved as a message from the guest." : "Replies are recorded here; no guest channel is connected yet, so send it on the guest's channel too."}
        </span>
        {!logGuest ? (
          <Button kind="text" small onClick={sendLater}>
            Send later
          </Button>
        ) : null}
        <Button id="send-message" disabled={sending} onClick={send} style={{ width: 110, minHeight: 40 }}>
          {logGuest ? "Log" : "Send"}
        </Button>
      </div>
    </div>
  );

  const main = (
    <div className="col grow" style={{ height: "100%", background: "#fff", border: "1px solid var(--border)", borderRadius: "var(--r-card)", minWidth: 0 }}>
      {header}
      <hr className="divider" />
      <div ref={scroll} className="grow" style={{ overflow: "auto", padding: 14, minHeight: 0 }}>
        {noteBox}
        <div style={{ height: 10 }} />
        {msgs.length === 0 ? (
          <div className="muted" style={{ padding: 24, textAlign: "center" }}>
            No messages yet. Log what the guest sent you (phone, WhatsApp or the booking channel), or write to them.
          </div>
        ) : null}
        {msgs.map(bubble)}
        {((t.scheduled as Json[]) ?? []).map(scheduled)}
      </div>
      {canWrite ? composer : null}
    </div>
  );
  if (!wide) return main;
  return (
    <div className="row" style={{ height: "100%", alignItems: "stretch", gap: 14 }}>
      {main}
      <div style={{ width: 320, flexShrink: 0 }}>
        <Details t={t} onManage={manage} onPut={putInReply} />
      </div>
    </div>
  );
}

function Details({ t, onManage, onPut }: { t: Json; onManage: (id: number) => void; onPut: (s: string) => void }) {
  const [q, setQ] = useState("");
  const b = t.booking;
  const d = t.details;
  const ql = q.trim().toLowerCase();
  const info = ((t.property_info as Json[]) ?? []).filter((i) => !ql || `${i.label} ${i.value}`.toLowerCase().includes(ql));
  const kv = (k: string, v: string) => (
    <div className="row" style={{ padding: "2px 0" }}>
      <span style={{ width: 90, fontSize: 13, color: "var(--muted)", flexShrink: 0 }}>{k}</span>
      <span style={{ fontSize: 13.5 }}>{v}</span>
    </div>
  );
  return (
    <div style={{ height: "100%", overflow: "auto", padding: 14, background: "#fff", border: "1px solid var(--border)", borderRadius: "var(--r-card)" }}>
      <div style={{ fontWeight: 700, marginBottom: 6 }}>Trip details</div>
      {b == null ? (
        <div className="muted">No booking linked.</div>
      ) : (
        <>
          <StatusPill status={b.status} />
          <div style={{ height: 6 }} />
          {kv("Dates", `${prettyDate(b.check_in)} → ${prettyDate(b.check_out, true)}`)}
          {d != null ? (
            <>
              {kv("Nights", `${d.nights}`)}
              {kv("Guests", `${d.adults} adult(s)${Number(d.children) > 0 ? `, ${d.children} child(ren)` : ""}`)}
              {d.guest?.phone ? kv("Phone", d.guest.phone) : null}
              {d.guest?.email ? kv("Email", d.guest.email) : null}
              <div style={{ fontWeight: 600, marginTop: 6 }}>{`Your payout ${money(Number(d.total))} before taxes`}</div>
              {kv("Paid", money(Number(d.paid)))}
              {kv("Balance", money(Number(d.balance)))}
              {d.payout_note != null ? <div style={{ fontSize: 12, color: "var(--muted)" }}>{d.payout_note}</div> : null}
            </>
          ) : null}
          <div style={{ marginTop: 6 }}>
            <Button kind="outline" small onClick={() => onManage(Number(b.id))}>
              Manage reservation
            </Button>
          </div>
        </>
      )}
      <hr className="divider" style={{ margin: "13px 0" }} />
      <div style={{ fontWeight: 700, marginBottom: 6 }}>Property info</div>
      <TextField value={q} onChange={setQ} placeholder="Search property info" prefix={<Icon name="search" size={18} />} dense />
      <div style={{ height: 6 }} />
      {info.length === 0 ? <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Nothing here yet. Fill in the listing to use it in replies.</div> : null}
      {info.map((i, k) => (
        <div key={k} style={{ padding: "4px 0" }}>
          <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{i.label}</div>
          <div style={{ display: "-webkit-box", WebkitLineClamp: 4, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{i.value}</div>
          <Button kind="text" small style={{ padding: 0, minHeight: 28 }} onClick={() => onPut(`${i.label}: ${i.value}`)}>
            Put in reply
          </Button>
        </div>
      ))}
    </div>
  );
}

/** Quick replies: starters (shared) + your own (editable). Resolves to the body. */
function QuickReplies({ api, initial, close }: { api: ApiClient; initial: Json; close: (v?: string) => void }) {
  const app = useApp();
  const [qr, setQr] = useState<Json>(initial);
  const [q, setQ] = useState("");
  const reload = async () => setQr(await api.get("/api/messages/quick-replies"));
  const edit = async (existing?: Json) => {
    const payload = await app.openDialog<Record<string, string>>((c) => <QuickReplyEditor existing={existing} vars={(qr.variables as string[]) ?? []} close={c} />, { width: 528 });
    if (!payload) return;
    try {
      if (existing == null) await api.post("/api/messages/quick-replies", payload);
      else await api.patch(`/api/messages/quick-replies/${existing.id}`, payload);
      await reload();
    } catch (e) {
      app.snack(errorText(e));
    }
  };
  const ql = q.trim().toLowerCase().replace(/\//g, "");
  const match = (r: Json) => !ql || `${r.shortcut} ${r.title} ${r.body}`.toLowerCase().includes(ql);
  const own = ((qr.own as Json[]) ?? []).filter(match);
  const starter = ((qr.starter as Json[]) ?? []).filter(match);
  const tile = (r: Json, mine = false) => (
    <div key={`${mine ? "o" : "s"}${r.id ?? r.shortcut}`} className="row" style={{ gap: 4 }}>
      <button className="list-tile grow" style={{ padding: "8px 4px" }} onClick={() => close(r.body as string)}>
        <span className="grow" style={{ minWidth: 0 }}>
          <span style={{ display: "block", fontSize: 14 }}>{`${r.title}  ·  /${r.shortcut}`}</span>
          <span style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", fontSize: 12.5, color: "var(--muted)" }}>{r.body}</span>
        </span>
      </button>
      {mine ? (
        <>
          <IconButton icon="edit" title="Edit" size={18} onClick={() => edit(r)} />
          <IconButton
            icon="delete"
            title="Delete"
            size={18}
            onClick={async () => {
              await api.delete(`/api/messages/quick-replies/${r.id}`);
              reload();
            }}
          />
        </>
      ) : null}
    </div>
  );
  return (
    <>
      <div className="dialog-title row">
        <span className="grow">Quick replies</span>
        <Button kind="text" icon="add" onClick={() => edit()}>
          New
        </Button>
      </div>
      <div className="dialog-body col" style={{ height: 480, paddingBottom: 20 }}>
        <TextField value={q} onChange={setQ} autoFocus placeholder="Search or type a shortcut" prefix={<Icon name="search" />} dense />
        <div className="grow" style={{ overflow: "auto" }}>
          {own.length ? <div style={{ fontWeight: 700, paddingTop: 10 }}>Yours</div> : null}
          {own.map((r) => tile(r, true))}
          <div style={{ fontWeight: 700, paddingTop: 10 }}>Starter replies (shared)</div>
          {starter.map((r) => tile(r))}
        </div>
      </div>
    </>
  );
}

function QuickReplyEditor({ existing, vars, close }: { existing?: Json; vars: string[]; close: (v?: Record<string, string>) => void }) {
  const [shortcut, setShortcut] = useState(existing?.shortcut ?? "");
  const [title, setTitle] = useState(existing?.title ?? "");
  const [body, setBody] = useState(existing?.body ?? "");
  return (
    <>
      <div className="dialog-title">{existing == null ? "New quick reply" : "Edit quick reply"}</div>
      <div className="dialog-body col" style={{ gap: 10 }}>
        <TextField label="Shortcut, e.g. wifi" value={shortcut} onChange={setShortcut} />
        <TextField label="Title" value={title} onChange={setTitle} />
        <TextField label="Reply" value={body} onChange={setBody} multiline rows={5} />
        <div className="wrap" style={{ gap: 4 }}>
          {vars.map((v) => (
            <button key={v} className="chip" style={{ cursor: "pointer", fontSize: 11.5, padding: "3px 8px" }} onClick={() => setBody((b: string) => `${b}{${v}}`)}>{`{${v}}`}</button>
          ))}
        </div>
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={() => close()}>
          Cancel
        </Button>
        <Button kind="text" onClick={() => close({ shortcut, title, body })}>
          Save
        </Button>
      </div>
    </>
  );
}

function ReplyTimes({ api, close }: { api: ApiClient; close: () => void }) {
  const [range, setRange] = useState<"today" | "7d" | "30d">("7d");
  const [d, setD] = useState<Json | null>(null);
  useEffect(() => {
    api.get(`/api/messages/reply-times?range=${range}`).then(setD);
  }, [api, range]);
  const stat = (label: string, value: string) => (
    <div key={label} className="grow col" style={{ alignItems: "center" }}>
      <span style={{ fontFamily: "var(--font-display)", letterSpacing: "-0.035em", fontSize: 20, fontWeight: 600 }}>{value}</span>
      <span style={{ fontSize: 12.5, color: "var(--muted)" }}>{label}</span>
    </div>
  );
  return (
    <>
      <div className="dialog-title">Reply times</div>
      <div className="dialog-body">
        <Segmented
          value={range}
          options={[
            ["today", "Today"],
            ["7d", "Last 7 days"],
            ["30d", "Last 30 days"],
          ]}
          onChange={setRange}
        />
        <div style={{ height: 16 }} />
        {d == null ? (
          <Loading />
        ) : (
          <>
            <div className="row">
              {stat("Typical reply", mins(d.typical_minutes))}
              {stat("Average reply", mins(d.average_minutes))}
              {stat("Within 1 hour", d.within_hour == null ? "—" : `${d.within_hour}%`)}
              {stat("Replies", `${d.replies}`)}
            </div>
            <div style={{ fontWeight: 700, marginTop: 14 }}>By agent</div>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>Agent figures are shown to the host and to co-hosts with full access to messages.</div>
            {((d.by_agent as Json[]) ?? []).map((a, i) => (
              <div key={i} className="row" style={{ padding: "6px 0" }}>
                <span className="grow">{a.agent}</span>
                <span>{`${mins(a.typical_minutes)} typical · ${a.replies} replies`}</span>
              </div>
            ))}
            {((d.by_agent as Json[]) ?? []).length === 0 ? <div className="muted">No replies in this range.</div> : null}
          </>
        )}
      </div>
      <div className="dialog-actions">
        <Button kind="text" onClick={close}>
          Close
        </Button>
      </div>
    </>
  );
}
