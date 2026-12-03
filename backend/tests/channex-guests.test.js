import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { createApp } from "../src/app.js";
import { addDays, todayStr } from "../src/bookings/core.js";
import { createChannexClient } from "../src/channex/client.js";
import { createDb } from "../src/db.js";

function memoryDb(t) {
  const filePath = `./data/test-guests-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`;
  t.after(() => fs.rmSync(filePath, { force: true }));
  return createDb(filePath);
}

/** Fake channel API: properties get ids, plus a live feed, threads and reviews per property. */
function fakeChannex() {
  const requests = [];
  let seq = 1;
  const state = { feed: [], threads: [], messages: {}, reviews: [], properties: [] };
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api\/v1/, "");
    const body = init.body ? JSON.parse(init.body) : null;
    const q = Object.fromEntries(u.searchParams);
    requests.push({ method: init.method, path, query: q, body });
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (init.method === "POST" && path === "/properties") {
      const id = `prop-${seq++}`;
      state.properties.push(id);
      return json({ data: { id } }, 201);
    }
    if (init.method === "POST" && ["/groups", "/room_types", "/rate_plans"].includes(path)) return json({ data: { id: `x-${seq++}` } }, 201);
    if (init.method === "POST" && path === "/auth/one_time_token") return json({ data: { token: "ott" } });
    if (path === "/live_feed" && init.method === "GET") {
      return json({ data: state.feed.filter((e) => e.attributes.event === q["filter[event]"] && e.attributes.property_id === q["filter[property_id]"]) });
    }
    let m = path.match(/^\/live_feed\/([^/]+)(\/resolve)?$/);
    if (m) {
      const ev = state.feed.find((e) => e.id === m[1]);
      if (!ev) return json({ errors: { code: "resource_not_found" } }, 404);
      if (m[2]) {
        ev.attributes.payload.resolved = true;
        ev.attributes.payload.resolution = body.resolution.accept === true ? "accepted" : "declined";
      }
      return json({ data: ev });
    }
    if (path === "/message_threads" && init.method === "GET") return json({ data: state.threads.filter((t) => t.relationships.property.data.id === q["filter[property_id]"]), meta: { total: 1 } });
    m = path.match(/^\/message_threads\/([^/]+)(\/messages|\/close)?$/);
    if (m) {
      const t = state.threads.find((x) => x.id === m[1]);
      if (!t) return json({ errors: { code: "resource_not_found" } }, 404);
      if (m[2] === "/messages" && init.method === "POST") {
        const msg = { id: `msg-${seq++}`, attributes: { message: body.message.message, sender: "property", inserted_at: new Date().toISOString(), attachments: [] } };
        state.messages[t.id].push(msg);
        return json({ data: msg });
      }
      if (m[2] === "/messages") return json({ data: state.messages[t.id] });
      if (m[2] === "/close") t.attributes.is_closed = true;
      return json({ data: t });
    }
    if (path === "/reviews" && init.method === "GET") return json({ data: state.reviews.filter((r) => r.relationships.property.data.id === q["filter[property_id]"]), meta: { total: 1 } });
    m = path.match(/^\/reviews\/([^/]+)(\/reply|\/guest_review)?$/);
    if (m) {
      const rv = state.reviews.find((x) => x.id === m[1]);
      if (!rv) return json({ errors: { code: "resource_not_found" } }, 404);
      if (m[2] === "/reply") Object.assign(rv.attributes, { reply: body.reply.reply, is_replied: true });
      if (m[2] === "/guest_review") return json({ success: true });
      return json({ data: rv });
    }
    if (init.method === "GET" && path === "/booking_revisions/feed") return json({ data: [] });
    return json({ data: [] });
  };
  return { requests, state, fetchImpl };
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
  const email = `g-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  await fetch(`${base}/api/auth/signup/request-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Host", email, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`, country_code: "+91" }),
  });
  const code = (mail.at(-1).text.match(/\d{6}/) ?? [])[0];
  const session = await (await fetch(`${base}/api/auth/signup/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, code }),
  })).json();
  return { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}`, "X-Org-Id": String(session.memberships[0].org_id) };
}

test("Bookings, requests, messages and reviews tabs, scoped to the host's own properties", async (t) => {
  const fake = fakeChannex();
  const channex = createChannexClient({ baseUrl: "https://staging.channex.io/api/v1", apiKey: "k", fetchImpl: fake.fetchImpl });
  const db = memoryDb(t);
  await withServer(db, { channex, channexOutboxOptions: { debounceMs: -1, minIntervalMs: 0 } }, async (base, mail) => {
    const host = await signUp(base, mail);
    const other = await signUp(base, mail);
    const call = async (auth, method, p, body) => {
      const r = await fetch(`${base}${p}`, { method, headers: auth, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json() };
    };
    const prop = (await call(host, "POST", "/api/properties", { title: "Sea Shack", propertyType: "cottage", basePrice: 4000, capacity: { guests: 2 } })).body;
    await call(host, "POST", `/api/properties/${prop.id}/publish`, {});
    await call(host, "POST", "/api/channels/channex/connect-session", { property_id: prop.id });
    const cxId = (await db.findDoc("properties", { id: prop.id })).channex_property_id;
    assert.ok(cxId);

    const checkIn = addDays(todayStr(), 10);
    fake.state.feed.push(
      { id: "ev-req", attributes: { event: "reservation_request", property_id: cxId, inserted_at: "2026-12-01T10:00:00", payload: { resolved: false, message_thread_id: "th-1", bms: { ota_name: "Airbnb", arrival_date: checkIn, departure_date: addDays(checkIn, 3), amount: "12000.00", currency: "INR", customer: { name: "Asha", surname: "Rao" }, occupancy: { adults: 2, children: 0 } } } } },
      { id: "ev-inq", attributes: { event: "inquiry", property_id: cxId, inserted_at: "2026-12-01T11:00:00", payload: { resolved: false, booking_details: { guest_name: "Ben", checkin_date: checkIn, checkout_date: addDays(checkIn, 2), number_of_guests: 3, payout_amount: 8000, currency: "INR", non_response_at: "2026-12-02T11:00:00" } } } },
    );
    fake.state.threads.push({ id: "th-1", attributes: { title: "Asha Rao", provider: "AirBNB", message_count: 1, last_message: "Is parking free?", last_message_received_at: "2026-12-01T10:00:00", is_closed: false }, relationships: { property: { data: { id: cxId } }, booking: { data: null } } });
    fake.state.messages["th-1"] = [{ id: "m-1", attributes: { message: "Is parking free?", sender: "guest", inserted_at: "2026-12-01T10:00:00", attachments: ["/files/photo.jpg"] } }];
    fake.state.reviews.push({ id: "rv-1", attributes: { ota: "AirBNB", guest_name: "Chen", overall_score: 9, content: "Lovely stay", is_replied: false, reply: null, scores: [{ category: "clean", score: 10 }], received_at: "2026-11-20T09:00:00" }, relationships: { property: { data: { id: cxId } } } });

    // Requests
    const reqs = await call(host, "GET", `/api/channels/channex/requests?property_id=${prop.id}`);
    assert.equal(reqs.status, 200, JSON.stringify(reqs.body));
    assert.equal(reqs.body.requests.length, 2);
    const resReq = reqs.body.requests.find((r) => r.kind === "reservation_request");
    assert.equal(resReq.guest_name, "Asha Rao");
    assert.equal(resReq.guests, 2);
    assert.equal(resReq.amount, 12000);
    const inq = reqs.body.requests.find((r) => r.kind === "inquiry");
    assert.equal(inq.reply_by, "2026-12-02T11:00:00");

    // Another host can't see or answer them.
    const otherProp = (await call(other, "POST", "/api/properties", { title: "Other", propertyType: "cottage", basePrice: 1000, capacity: { guests: 2 } })).body;
    assert.equal((await call(other, "GET", `/api/channels/channex/requests?property_id=${prop.id}`)).status, 404);
    assert.equal((await call(other, "POST", "/api/channels/channex/requests/ev-req/resolve", { action: "accept" })).status, 404);
    assert.equal((await call(other, "GET", "/api/channels/channex/threads/th-1/messages")).status, 404);
    assert.equal((await call(other, "POST", "/api/channels/channex/reviews/rv-1/reply", { text: "hi" })).status, 404);
    assert.ok(otherProp.id);

    const badDecline = await call(host, "POST", "/api/channels/channex/requests/ev-req/resolve", { action: "decline" });
    assert.equal(badDecline.status, 400, "decline needs a message to the guest");
    const wrongAction = await call(host, "POST", "/api/channels/channex/requests/ev-inq/resolve", { action: "accept" });
    assert.equal(wrongAction.status, 400);
    const accepted = await call(host, "POST", "/api/channels/channex/requests/ev-req/resolve", { action: "accept" });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.request.resolved, true);
    assert.deepEqual(fake.requests.find((r) => r.path === "/live_feed/ev-req/resolve").body, { resolution: { accept: true } });
    assert.equal((await call(host, "POST", "/api/channels/channex/requests/ev-req/resolve", { action: "accept" })).status, 409);
    const pre = await call(host, "POST", "/api/channels/channex/requests/ev-inq/resolve", { action: "preapprove" });
    assert.equal(pre.status, 200);
    assert.deepEqual(fake.requests.find((r) => r.path === "/live_feed/ev-inq/resolve").body, { resolution: { type: "preapproval", block_instant_booking: true } });
    const after = await call(host, "GET", `/api/channels/channex/requests?property_id=${prop.id}`);
    assert.equal(after.body.requests.length, 0);
    assert.equal(after.body.recent.length, 2);

    // Messages
    const threads = await call(host, "GET", `/api/channels/channex/threads?property_id=${prop.id}`);
    assert.equal(threads.body.threads[0].title, "Asha Rao");
    assert.equal(threads.body.threads[0].last_message, "Is parking free?");
    const msgs = await call(host, "GET", "/api/channels/channex/threads/th-1/messages");
    assert.equal(msgs.body.messages[0].sender, "guest");
    assert.equal(msgs.body.messages[0].attachments[0], "https://staging.channex.io/files/photo.jpg");
    assert.equal((await call(host, "POST", "/api/channels/channex/threads/th-1/messages", { text: "  " })).status, 400);
    const reply = await call(host, "POST", "/api/channels/channex/threads/th-1/messages", { text: "Yes, free parking." });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.message.sender, "host");
    assert.equal(fake.state.messages["th-1"].length, 2);
    assert.equal((await call(host, "POST", "/api/channels/channex/threads/th-1/close", {})).body.closed, true);

    // Reviews
    const reviews = await call(host, "GET", `/api/channels/channex/reviews?property_id=${prop.id}`);
    assert.equal(reviews.body.average, 9);
    assert.equal(reviews.body.unanswered, 1);
    assert.equal(reviews.body.reviews[0].can_review_guest, true);
    const replied = await call(host, "POST", "/api/channels/channex/reviews/rv-1/reply", { text: "Thank you, Chen!" });
    assert.equal(replied.status, 200);
    assert.equal(replied.body.review.replied, true);
    const badGuest = await call(host, "POST", "/api/channels/channex/reviews/rv-1/guest-review", { scores: { cleanliness: 6 }, public_review: "Great" });
    assert.equal(badGuest.status, 400);
    const guestReview = await call(host, "POST", "/api/channels/channex/reviews/rv-1/guest-review", {
      scores: { cleanliness: 5, communication: 5, respect_house_rules: 4 },
      public_review: "Great guest",
    });
    assert.equal(guestReview.status, 200, JSON.stringify(guestReview.body));

    // Bookings tab: channel bookings only, with history and no provider branding.
    const [room] = await db.findDocs("rooms", { property_id: prop.id });
    await db.insertDoc("bookings", {
      org_id: (await db.findDoc("properties", { id: prop.id })).org_id, property_id: prop.id, room_id: room.id, code: "BLB-1", status: "confirmed",
      source: "airbnb", channex_ota_name: "Airbnb", channex_booking_id: "bk-1", ota_reservation_code: "HMABC", check_in: checkIn, check_out: addDays(checkIn, 2),
      guest: { name: "Dev" }, adults: 2, children: 0, total: 9000,
      events: [{ at: "2026-12-01T00:00:00Z", by: "Airbnb (Channex)", action: "imported", detail: "HMABC" }],
    });
    await db.insertDoc("bookings", { org_id: 999, property_id: prop.id, room_id: room.id, code: "DIRECT", status: "confirmed", source: "direct", check_in: checkIn, check_out: addDays(checkIn, 1), guest: { name: "X" } });
    const bk = await call(host, "GET", `/api/channels/channex/bookings?property_id=${prop.id}`);
    assert.equal(bk.status, 200);
    assert.equal(bk.body.bookings.length, 1);
    assert.equal(bk.body.bookings[0].ota_code, "HMABC");
    assert.equal(bk.body.bookings[0].history[0].by, "Airbnb");
    assert.equal((await call(host, "GET", "/api/channels/channex/bookings?q=hmabc")).body.bookings.length, 1);
    assert.equal((await call(host, "GET", "/api/channels/channex/bookings?status=cancelled")).body.bookings.length, 0);
  });
});
