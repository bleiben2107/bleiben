import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { createApp } from "../src/app.js";
import { buildChannelDigest, localNow, sendChannelDigests } from "../src/channex/alerts.js";
import { createChannexClient } from "../src/channex/client.js";
import { ARI_MAX_ATTEMPTS } from "../src/channex/service.js";
import { createDb } from "../src/db.js";

function memoryDb(t) {
  const filePath = `./data/test-alerts-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`;
  t.after(() => fs.rmSync(filePath, { force: true }));
  return createDb(filePath);
}

function fakeChannex() {
  let seq = 1;
  const state = { failAri: false };
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (init.method === "POST" && ["/properties", "/groups", "/room_types", "/rate_plans"].includes(path)) return json({ data: { id: `${path.slice(1, 4)}-${seq++}` } }, 201);
    if (init.method === "POST" && (path === "/availability" || path === "/restrictions")) {
      return state.failAri ? json({ errors: { code: "validation_error", title: "Rate plan not found" } }, 422) : json({ data: [{ id: `task-${seq++}` }] });
    }
    if (init.method === "POST" && path === "/auth/one_time_token") return json({ data: { token: "ott" } });
    return json({ data: [] });
  };
  return { state, fetchImpl };
}

async function withServer(db, services, run) {
  const mail = [];
  const app = createApp(db, { mailer: { configured: true, send: async (m) => mail.push(m) }, ...services });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    await run(`http://127.0.0.1:${server.address().port}`, mail);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

async function signUp(base, mail) {
  const email = `a-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  await fetch(`${base}/api/auth/signup/request-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Host", email, phone: `97${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`, country_code: "+91" }),
  });
  const code = (mail.at(-1).text.match(/\d{6}/) ?? [])[0];
  const session = await (await fetch(`${base}/api/auth/signup/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, code }),
  })).json();
  const orgId = session.memberships[0].org_id;
  return { email, orgId, headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}`, "X-Org-Id": String(orgId) } };
}

test("failed channel updates raise one alert + notification, and clear when an update goes through", async (t) => {
  const fake = fakeChannex();
  const channex = createChannexClient({ baseUrl: "https://staging.channex.io/api/v1", apiKey: "k", fetchImpl: fake.fetchImpl });
  const db = memoryDb(t);
  await withServer(db, { channex, channexOutboxOptions: { debounceMs: -1, minIntervalMs: 0 } }, async (base, mail) => {
    const { email, orgId, headers } = await signUp(base, mail);
    const call = async (method, p, body) => {
      const r = await fetch(`${base}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json() };
    };
    const prop = (await call("POST", "/api/properties", { title: "Lake House", propertyType: "cottage", basePrice: 3000, capacity: { guests: 2 } })).body;
    await call("POST", `/api/properties/${prop.id}/publish`, {});
    assert.equal((await call("POST", "/api/channels/channex/connect-session", { property_id: prop.id })).status, 200);
    const [room] = await db.findDocs("rooms", { property_id: prop.id });

    fake.state.failAri = true;
    const failingJob = async () => {
      const job = await db.insertDoc("channex_outbox", {
        org_id: orgId, property_id: prop.id, room_id: room.id, kind: "availability", from: "2027-01-01", to: "2027-01-05",
        status: "pending", attempts: ARI_MAX_ATTEMPTS - 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      });
      await call("POST", "/api/channels/channex/outbox/flush", { property_id: prop.id });
      return db.findDoc("channex_outbox", { id: job.id });
    };
    assert.equal((await failingJob()).status, "failed");
    await failingJob(); // still broken: no second notification

    const alerts = (await db.findDocs("channex_alerts", { org_id: orgId })).filter((a) => a.key === `sync_failed:${prop.id}`);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].status, "open");
    const notes = await db.findDocs("notifications", { org_id: orgId, kind: "channel_sync_failed" });
    assert.equal(notes.length, 1);
    assert.match(notes[0].title, /Updates to channels failed · Lake House/);
    assert.ok(mail.some((m) => m.to === email && /Updates to channels failed/.test(m.subject)));

    // Switched off in alert settings → recorded in-app but muted (no email).
    const saved = await call("PATCH", "/api/channels/channex/alert-settings", { digest_hour: 7, kinds: { channel_mismatch: false, bogus: false } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.digest_hour, 7);
    assert.equal(saved.body.kinds.find((k) => k.key === "channel_mismatch").on, false);
    assert.equal(saved.body.kinds.find((k) => k.key === "channel_sync_failed").on, true);
    assert.equal((await call("PATCH", "/api/channels/channex/alert-settings", { digest_hour: 24 })).status, 400);

    // The next update goes through: the alert closes by itself.
    fake.state.failAri = false;
    await db.insertDoc("channex_outbox", {
      org_id: orgId, property_id: prop.id, room_id: room.id, kind: "availability", from: "2027-01-01", to: "2027-01-02",
      status: "pending", attempts: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    });
    await call("POST", "/api/channels/channex/outbox/flush", { property_id: prop.id });
    assert.equal((await db.findDoc("channex_alerts", { id: alerts[0].id })).status, "resolved");

    const preview = await call("GET", "/api/channels/channex/digest-preview");
    assert.equal(preview.status, 200);
    assert.match(preview.body.title, /^Channel summary/);
    assert.equal(preview.body.counts.failed, 2);
  });
});

test("daily digest: once a day after the chosen hour, quiet days skipped", async (t) => {
  const db = memoryDb(t);
  const sent = [];
  const services = { mailer: { configured: true, send: async (m) => sent.push(m) } };
  const org = await db.insertDoc("organizations", { name: "Hosts" });
  const user = await db.insertDoc("users", { email: "owner@example.com", name: "Owner" });
  await db.insertDoc("memberships", { org_id: org.id, user_id: user.id, role: "owner", status: "active" });
  const prop = await db.insertDoc("properties", { org_id: org.id, title: "Hill Hut", status: "activated", channex_property_id: "p-1" });
  await db.insertDoc("org_settings", { org_id: org.id, notifications: { channel: { digest_hour: 8 } } });

  // 07:30 IST = 02:00 UTC: too early.
  const early = new Date("2026-12-03T02:00:00Z");
  assert.equal(localNow(early).hour, 7);
  assert.deepEqual(await sendChannelDigests(db, services, { now: early }), []);

  // 08:30 IST, nothing happened: quiet, skipped, but marked done for the day.
  const t1 = new Date("2026-12-03T03:00:00Z");
  assert.deepEqual(await sendChannelDigests(db, services, { now: t1 }), [{ org_id: org.id, sent: false, quiet: true }]);
  assert.deepEqual(await sendChannelDigests(db, services, { now: new Date("2026-12-03T05:00:00Z") }), []);

  // Next day: a new Airbnb booking and a cancellation.
  const now = new Date("2026-12-04T04:00:00Z");
  const recent = new Date(now.getTime() - 3600_000).toISOString();
  await db.insertDoc("bookings", { org_id: org.id, property_id: prop.id, channex_ota_name: "Airbnb", channex_unique_id: "u1", status: "confirmed", guest: { name: "Asha" }, check_in: "2026-12-04", check_out: "2026-12-06", total: 9000, created_at: recent, events: [] });
  await db.insertDoc("bookings", {
    org_id: org.id, property_id: prop.id, channex_ota_name: "Booking.com", channex_unique_id: "u2", status: "cancelled", guest: { name: "Ravi" },
    check_in: "2026-12-20", check_out: "2026-12-22", total: 5000, created_at: "2026-11-01T00:00:00Z", events: [{ at: recent, action: "cancelled", by: "Booking.com" }],
  });
  const d = await buildChannelDigest(db, org.id, { now });
  assert.equal(d.quiet, false);
  assert.deepEqual([d.counts.new, d.counts.cancelled, d.counts.arrivals], [1, 1, 1]);
  assert.match(d.title, /1 new booking · 1 cancellation/);
  assert.match(d.body, /Airbnb · Asha · Hill Hut · 2026-12-04 → 2026-12-06 · ₹9,000/);

  assert.deepEqual(await sendChannelDigests(db, services, { now }), [{ org_id: org.id, sent: true, quiet: false }]);
  assert.deepEqual(await sendChannelDigests(db, services, { now: new Date(now.getTime() + 3600_000) }), []);
  const [note] = await db.findDocs("notifications", { org_id: org.id, kind: "channel_digest" });
  assert.ok(note);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "owner@example.com");
  assert.match(sent[0].subject, /Channel summary/);

  // Switched off: nothing sent.
  const s = await db.findDoc("org_settings", { org_id: org.id });
  await db.updateDoc("org_settings", { id: s.id }, { notifications: { events: { channel_digest: false } } });
  assert.deepEqual(await sendChannelDigests(db, services, { now: new Date("2026-12-05T04:00:00Z") }), []);
});
