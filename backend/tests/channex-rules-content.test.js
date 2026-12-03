import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { createApp } from "../src/app.js";
import { addDays, todayStr } from "../src/bookings/core.js";
import { createChannexClient } from "../src/channex/client.js";
import { matchAmenities, reconcileDueProperties, resetFacilityCache } from "../src/channex/manage.js";
import { createDb } from "../src/db.js";

function memoryDb(t) {
  const filePath = `./data/test-rules-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`;
  t.after(() => fs.rmSync(filePath, { force: true }));
  return createDb(filePath);
}

/** Fake channel API with channels, rate plans, availability rules, content and ARI reads. */
function fakeChannex() {
  const requests = [];
  let seq = 1;
  const state = { channels: [], ari: { availability: {}, restrictions: {} }, deleted: [] };
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api\/v1/, "");
    const body = init.body ? JSON.parse(init.body) : null;
    const q = Object.fromEntries(u.searchParams);
    requests.push({ method: init.method, path, query: q, body });
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (init.method === "POST" && path === "/properties") {
      const id = `prop-${seq++}`;
      state.channels.push({ id: `ch-abb-${id}`, attributes: { channel: "ABB", title: "Airbnb", is_active: true, properties: [id], rate_plans: [] } });
      return json({ data: { id } }, 201);
    }
    if (init.method === "GET" && path === "/channels") {
      return json({ data: state.channels.filter((c) => !q["filter[property_id]"] || c.attributes.properties.includes(q["filter[property_id]"])) });
    }
    if (init.method === "POST" && ["/groups", "/room_types", "/rate_plans", "/channel_availability_rules", "/photos", "/hotel_policies", "/taxes", "/tax_sets"].includes(path)) {
      return json({ data: { id: `${path.slice(1, 4)}-${seq++}` } }, 201);
    }
    if (init.method === "POST" && path === "/auth/one_time_token") return json({ data: { token: "ott" } });
    if (init.method === "GET" && path === "/property_facilities/options") {
      return json({ data: [{ id: "f-wifi", type: "facility", attributes: { id: "f-wifi", category: "general", title: "Free WiFi" } }, { id: "f-pool", type: "facility", attributes: { id: "f-pool", category: "pool", title: "Swimming pool" } }] });
    }
    if (init.method === "GET" && path === "/availability") return json({ data: state.ari.availability });
    if (init.method === "GET" && path === "/restrictions") return json({ data: state.ari.restrictions });
    if (init.method === "DELETE") {
      state.deleted.push(path);
      return json({ meta: { message: "Success" } });
    }
    if (init.method === "GET" && path === "/booking_revisions/feed") return json({ data: [] });
    return json({ data: { id: path.split("/").pop() } });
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
  const email = `r-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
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
  return { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}`, "X-Org-Id": String(session.memberships[0].org_id) };
}

test("amenities match channel facilities by name", () => {
  const facilities = [{ id: "a", title: "Free WiFi" }, { id: "b", title: "Swimming pool" }, { id: "c", title: "Flat-screen TV" }];
  const out = matchAmenities(["Wifi", "Private Pool", "TV", "Castle moat"], facilities);
  assert.deepEqual(out.matched.map((m) => m.facility_id), ["a", "b", "c"]);
  assert.deepEqual(out.unmatched, ["Castle moat"]);
});

test("Rules, Content and the channel check", async (t) => {
  resetFacilityCache();
  const fake = fakeChannex();
  const channex = createChannexClient({ baseUrl: "https://staging.channex.io/api/v1", apiKey: "k", fetchImpl: fake.fetchImpl });
  const db = memoryDb(t);
  await withServer(db, { channex, channexOutboxOptions: { debounceMs: -1, minIntervalMs: 0 } }, async (base, mail) => {
    const host = await signUp(base, mail);
    const other = await signUp(base, mail);
    const call = async (auth, method, p, body) => {
      const r = await fetch(`${base}/api/channels/channex${p}`, { method, headers: auth, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json() };
    };
    const prop = await (await fetch(`${base}/api/properties`, {
      method: "POST",
      headers: host,
      body: JSON.stringify({ title: "Hill Hut", propertyType: "cottage", basePrice: 5000, capacity: { guests: 4 }, amenities: ["Wifi", "Private Pool", "Castle moat"], checkInTime: "2:00 PM", checkOutTime: "10:30", houseRules: { petsAllowed: true, smokingAllowed: false, childFriendly: true }, photos: ["/media/p/a.jpg", "/media/p/b.jpg"], coverPhoto: "/media/p/b.jpg" }),
    })).json();
    await fetch(`${base}/api/properties/${prop.id}/publish`, { method: "POST", headers: host, body: "{}" });
    await call(host, "POST", "/connect-session", { property_id: prop.id });
    const p = await db.findDoc("properties", { id: prop.id });
    assert.ok(p.channex_property_id);
    const [room] = (await db.findDocs("rooms", { property_id: prop.id }));
    assert.ok(room.channex_rate_plan_id);

    // ── Rules
    const rules = await call(host, "GET", `/rules?property_id=${prop.id}`);
    assert.equal(rules.status, 200, JSON.stringify(rules.body));
    assert.equal(rules.body.channels[0].name, "Airbnb");
    const chId = rules.body.channels[0].id;

    const bad = await call(host, "POST", "/rules", { property_id: prop.id, kind: "channel_plan", channel_id: chId, markup_percent: 500 });
    assert.equal(bad.status, 400);

    const plan = await call(host, "POST", "/rules", { property_id: prop.id, kind: "channel_plan", channel_id: chId, markup_percent: 15, extra_min_stay: 1 });
    assert.equal(plan.status, 201, JSON.stringify(plan.body));
    assert.equal(plan.body.status, "sent");
    assert.equal(plan.body.rate_plans.length, 1);
    assert.equal(plan.body.rate_plans[0].title, `${room.name} - Airbnb`);
    const derived = fake.requests.filter((r) => r.method === "POST" && r.path === "/rate_plans").at(-1).body.rate_plan;
    assert.equal(derived.parent_rate_plan_id, room.channex_rate_plan_id);
    assert.equal(derived.rate_mode, "derived");
    assert.deepEqual(derived.options[0].derived_option, { rate: [["increase_by_percent", "15"]], min_stay_arrival: [["increase_by_amount", "1"]] });

    const dup = await call(host, "POST", "/rules", { property_id: prop.id, kind: "channel_plan", channel_id: chId, markup_percent: 5 });
    assert.equal(dup.status, 409);

    const edit = await call(host, "PUT", `/rules/${plan.body.id}`, { markup_percent: -10, extra_min_stay: 0 });
    assert.equal(edit.status, 200);
    const put = fake.requests.filter((r) => r.method === "PUT" && r.path.startsWith("/rate_plans/")).at(-1);
    assert.equal(put.path, `/rate_plans/${plan.body.rate_plans[0].id}`);
    assert.deepEqual(put.body.rate_plan.options[0].derived_option, { rate: [["decrease_by_percent", "10"]] });

    const start = addDays(todayStr(), 5);
    const close = await call(host, "POST", "/rules", { property_id: prop.id, kind: "close_out", channel_id: chId, start_date: start, end_date: addDays(start, 3), days: ["sa", "su"] });
    assert.equal(close.status, 201, JSON.stringify(close.body));
    const ar = fake.requests.find((r) => r.path === "/channel_availability_rules").body.channel_availability_rule;
    assert.deepEqual(ar.affected_channels, [chId]);
    assert.deepEqual(ar.affected_room_types, [room.channex_room_type_id]);
    assert.deepEqual(ar.days, ["sa", "su"]);
    assert.equal(ar.type, "close_out");

    const cap = await call(host, "POST", "/rules", { property_id: prop.id, kind: "max_availability", channel_id: chId, value: 1, start_date: start });
    assert.equal(cap.status, 201);
    assert.equal(fake.requests.filter((r) => r.path === "/channel_availability_rules").at(-1).body.channel_availability_rule.value, 1);

    // Other hosts can't see or touch these.
    assert.equal((await call(other, "GET", `/rules?property_id=${prop.id}`)).status, 404);
    assert.equal((await call(other, "DELETE", `/rules/${close.body.id}`)).status, 404);
    assert.equal((await call(other, "PUT", `/rules/${plan.body.id}`, { markup_percent: 1 })).status, 404);

    assert.equal((await call(host, "DELETE", `/rules/${plan.body.id}`)).status, 200);
    assert.ok(fake.state.deleted.includes(`/rate_plans/${plan.body.rate_plans[0].id}`));
    assert.equal((await call(host, "DELETE", `/rules/${close.body.id}`)).status, 200);
    assert.ok(fake.state.deleted.some((d) => d.startsWith("/channel_availability_rules/")));
    assert.equal((await call(host, "GET", `/rules?property_id=${prop.id}`)).body.rules.length, 1);

    // ── Content
    const content = await call(host, "GET", `/content?property_id=${prop.id}`);
    assert.equal(content.status, 200, JSON.stringify(content.body));
    assert.deepEqual(content.body.photos.items, ["/media/p/b.jpg", "/media/p/a.jpg"]);
    assert.deepEqual(content.body.amenities.unmatched, ["Castle moat"]);
    assert.equal(content.body.policy.values.checkin_time, "14:00");
    assert.equal(content.body.policy.values.checkout_time, "10:30");
    assert.equal(content.body.policy.values.pets_policy, "allowed");
    assert.equal(content.body.policy.values.internet_access_type, "wifi");

    assert.equal((await call(host, "PUT", "/content/taxes", { property_id: prop.id, taxes: [{ title: "GST", type: "tax", logic: "percent", rate: 150 }] })).status, 400);
    const taxes = await call(host, "PUT", "/content/taxes", { property_id: prop.id, taxes: [{ title: "GST", type: "tax", logic: "percent", rate: 12, is_inclusive: false }, { title: "Cleaning", type: "fee", logic: "per_booking", rate: 500 }] });
    assert.equal(taxes.status, 200);

    const push = await call(host, "POST", "/content/push", { property_id: prop.id });
    assert.equal(push.status, 200, JSON.stringify(push.body));
    for (const s of ["photos", "amenities", "policy", "taxes"]) assert.equal(push.body.results[s].ok, true, s);
    const photos = fake.requests.filter((r) => r.path === "/photos");
    assert.equal(photos.length, 2);
    assert.match(photos[0].body.photo.url, /^http.*\/media\/p\/b\.jpg$/);
    assert.equal(photos[0].body.photo.position, 0);
    const facilities = fake.requests.find((r) => r.method === "PUT" && r.path === `/properties/${p.channex_property_id}` && r.body.property.facilities);
    assert.deepEqual(facilities.body.property.facilities, ["f-wifi", "f-pool"]);
    const set = fake.requests.find((r) => r.path === "/tax_sets").body.tax_set;
    assert.equal(set.taxes.length, 2);
    assert.deepEqual(set.associated_rate_plan_ids, [room.channex_rate_plan_id]);
    assert.equal(fake.requests.find((r) => r.path === "/taxes" && r.body.tax.title === "Cleaning").body.tax.currency, "INR");

    // A removed photo is deleted on the channel; taxes cleared drop the set.
    await db.updateDoc("properties", { id: prop.id }, { photos: ["/media/p/b.jpg"] });
    await call(host, "PUT", "/content/taxes", { property_id: prop.id, taxes: [] });
    const again = await call(host, "POST", "/content/push", { property_id: prop.id, sections: ["photos", "taxes"] });
    assert.equal(again.body.results.photos.ok, true);
    assert.equal(again.body.results.taxes.ok, true);
    assert.ok(fake.state.deleted.some((d) => d.startsWith("/photos/")));
    assert.ok(fake.state.deleted.some((d) => d.startsWith("/tax_sets/")));
    assert.equal(fake.state.deleted.filter((d) => d.startsWith("/taxes/")).length, 2);
    const after = await call(host, "GET", `/content?property_id=${prop.id}`);
    assert.ok(after.body.photos.status.sent_at);
    assert.equal(after.body.taxes.status.summary, "No taxes");
    assert.equal((await call(other, "GET", `/content?property_id=${prop.id}`)).status, 404);
    assert.equal((await call(other, "POST", "/content/push", { property_id: prop.id })).status, 404);

    // ── Channel check: channels hold a different price on one night.
    const today = todayStr();
    const nights = {};
    const restr = {};
    for (let i = 0; i < 365; i += 1) {
      const d = addDays(today, i);
      nights[d] = 1;
      restr[d] = { rate: "5000.00", min_stay_arrival: 1, max_stay: 0, stop_sell: false, closed_to_arrival: false, closed_to_departure: false };
    }
    restr[addDays(today, 2)].rate = "4200.00";
    restr[addDays(today, 3)].stop_sell = true;
    fake.state.ari.availability = { [room.channex_room_type_id]: nights };
    fake.state.ari.restrictions = { [room.channex_rate_plan_id]: restr };

    const run = await call(host, "POST", "/reconcile", { property_id: prop.id });
    assert.equal(run.status, 200, JSON.stringify(run.body));
    assert.equal(run.body.result.error, null);
    assert.equal(run.body.result.total, 2, JSON.stringify(run.body.result.rooms));
    assert.deepEqual(run.body.result.rooms[0].fields.sort(), ["Closed", "Price"]);
    assert.equal(run.body.result.rooms[0].from, addDays(today, 2));
    const alerts = await db.findDocs("channex_alerts", { key: `reconcile:${prop.id}` });
    assert.equal(alerts.length, 1);

    const before = fake.requests.length;
    const fix = await call(host, "POST", "/reconcile/fix", { property_id: prop.id });
    assert.equal(fix.status, 200, JSON.stringify(fix.body));
    const sent = fake.requests.slice(before).find((r) => r.path === "/restrictions" && r.method === "POST");
    assert.ok(sent, "restrictions resent");
    assert.equal(sent.body.values[0].date_from, addDays(today, 2));
    assert.equal((await db.findDoc("channex_alerts", { key: `reconcile:${prop.id}` })).status, "resolved");
    assert.ok((await call(host, "GET", `/reconcile?property_id=${prop.id}`)).body.result.fixed_at);
    assert.equal((await call(other, "POST", "/reconcile", { property_id: prop.id })).status, 404);

    // Nightly run skips properties checked recently.
    assert.equal((await reconcileDueProperties(db, channex)).checked, 0);
  });
});
