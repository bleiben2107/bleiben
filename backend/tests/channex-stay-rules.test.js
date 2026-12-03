import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { createApp } from "../src/app.js";
import { addDays, assertStayRules, roomNights, todayStr } from "../src/bookings/core.js";
import { createChannexClient } from "../src/channex/client.js";
import { createDb } from "../src/db.js";

function memoryDb(t) {
  const filePath = `./data/test-rules-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`;
  t.after(() => fs.rmSync(filePath, { force: true }));
  return createDb(filePath);
}

function fakeChannex() {
  const requests = [];
  let seq = 1;
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ method: init.method, path, body });
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (init.method === "POST" && ["/groups", "/properties", "/room_types", "/rate_plans"].includes(path)) return json({ data: { id: `x-${seq++}` } }, 201);
    if (init.method === "POST" && (path === "/availability" || path === "/restrictions")) return json({ data: [{ id: `task-${seq++}` }] });
    if (init.method === "POST" && path === "/auth/one_time_token") return json({ data: { token: "ott" } });
    if (init.method === "GET" && path === "/channels") return json({ data: [] });
    return json({ data: {} });
  };
  return { requests, fetchImpl };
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
  const email = `rules-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  await fetch(`${base}/api/auth/signup/request-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Host", email, phone: "9876543210", country_code: "+91" }),
  });
  const code = (mail.at(-1).text.match(/\d{6}/) ?? [])[0];
  const session = await (await fetch(`${base}/api/auth/signup/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, code }),
  })).json();
  return { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}`, "X-Org-Id": String(session.memberships[0].org_id) };
}

test("guest stay rules: stop-sell, arrival/departure closures, min and max stay", async (t) => {
  const db = memoryDb(t);
  const room = { id: 7, name: "Suite" };
  const d = (n) => addDays(todayStr(), n);
  const rule = (date, r) => db.insertDoc("stay_rules", { room_id: 7, date, ...r });

  await assertStayRules(db, room, d(1), d(2)); // nothing set: anything goes

  await rule(d(10), { min_stay: 3, max_stay: 5 });
  await assert.rejects(assertStayRules(db, room, d(10), d(12)), /at least 3 nights/);
  await assertStayRules(db, room, d(10), d(13));
  await assert.rejects(assertStayRules(db, room, d(10), d(16)), /at most 5 nights/);
  await assertStayRules(db, room, d(9), d(11)); // min stay applies on arrival only

  await rule(d(20), { closed_to_arrival: true });
  await assert.rejects(assertStayRules(db, room, d(20), d(21)), /Check-in isn't possible/);
  await rule(d(25), { closed_to_departure: true });
  await assert.rejects(assertStayRules(db, room, d(23), d(25)), /Check-out isn't possible/);
  await assertStayRules(db, room, d(23), d(26)); // staying through is fine

  await rule(d(30), { stop_sell: true });
  await assert.rejects(assertStayRules(db, room, d(29), d(31)), (err) => err.status === 409 && err.extra.rule === "stop_sell");
});

test("calendar stay rules reach Channex with the price, and show in Rooms & rates and Inventory", async (t) => {
  const fake = fakeChannex();
  const channex = createChannexClient({ baseUrl: "https://staging.channex.io/api/v1", apiKey: "k", fetchImpl: fake.fetchImpl });
  const db = memoryDb(t);
  await withServer(db, { channex, channexOutboxOptions: { debounceMs: -1, minIntervalMs: 0 } }, async (base, mail) => {
    const auth = await signUp(base, mail);
    const call = async (method, p, body) => {
      const r = await fetch(`${base}${p}`, { method, headers: auth, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json() };
    };
    const prop = (await call("POST", "/api/properties", { title: "Lake House", propertyType: "cottage", basePrice: 6000, capacity: { guests: 4 } })).body;
    assert.equal((await call("POST", `/api/properties/${prop.id}/publish`, {})).status, 200);
    assert.equal((await call("POST", "/api/channels/channex/connect-session", { property_id: prop.id })).status, 200);
    const [room] = await db.findDocs("rooms", { property_id: prop.id });

    const from = addDays(todayStr(), 5);
    const to = addDays(from, 2);
    // Max below min is refused and changes nothing.
    const bad = await call("PUT", "/api/calendar/rules", { room_ids: [room.id], from, to, min_stay: 4, max_stay: 2 });
    assert.equal(bad.status, 400);
    assert.equal((await db.findDocs("stay_rules", { room_id: room.id })).length, 0);

    const before = fake.requests.filter((r) => r.path === "/restrictions").length;
    const set = await call("PUT", "/api/calendar/rules", { room_ids: [room.id], from, to, min_stay: 2, closed_to_arrival: true });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.equal(set.body.updated, 3);
    await call("POST", "/api/channels/channex/outbox/flush", { property_id: prop.id });

    const pushes = fake.requests.filter((r) => r.path === "/restrictions").slice(before);
    assert.ok(pushes.length >= 1, "rules were sent");
    const values = pushes.at(-1).body.values;
    const ruled = values.find((v) => v.date_from === from);
    assert.equal(ruled.date_to, to);
    assert.equal(ruled.min_stay_arrival, 2);
    assert.equal(ruled.closed_to_arrival, true);
    assert.equal(ruled.stop_sell, false);
    assert.equal(ruled.rate, "6000.00");

    const nights = await roomNights(db, room, prop, from, addDays(to, 1));
    assert.deepEqual(nights.map((n) => n.min_stay), [2, 2, 2]);

    // Partial edits keep the other rules; clear removes them.
    await call("PUT", "/api/calendar/rules", { room_ids: [room.id], from, to: from, stop_sell: true });
    const [first] = await roomNights(db, room, prop, from, addDays(from, 1));
    assert.equal(first.min_stay, 2);
    assert.equal(first.stop_sell, true);

    const rr = await call("GET", `/api/channels/channex/rooms-rates?property_id=${prop.id}`);
    assert.equal(rr.status, 200);
    assert.equal(rr.body.rooms[0].synced, true);
    assert.equal(rr.body.rooms[0].next_30.rule_nights, 3);
    assert.equal(rr.body.rooms[0].next_30.stop_sell_nights, 1);

    const inv = await call("GET", `/api/channels/channex/inventory?property_id=${prop.id}&from=${from}&days=3`);
    assert.equal(inv.status, 200);
    assert.equal(inv.body.rooms[0].cells.length, 3);
    assert.equal(inv.body.rooms[0].cells[0].stop_sell, true);
    assert.equal(inv.body.rooms[0].cells[0].closed_to_arrival, true);

    const cleared = await call("PUT", "/api/calendar/rules", { room_ids: [room.id], from, to, clear: true });
    assert.equal(cleared.body.updated, 3);
    assert.equal((await db.findDocs("stay_rules", { room_id: room.id })).length, 0);

    const resend = await call("POST", `/api/channels/channex/rooms/${room.id}/resend`, {});
    assert.equal(resend.status, 200, JSON.stringify(resend.body));
    const last = fake.requests.filter((r) => r.path === "/restrictions").at(-1).body.values;
    assert.ok(last.every((v) => v.min_stay_arrival === 1 && v.stop_sell === false), "cleared rules reset on the channel");
  });
});
