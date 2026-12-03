// Channel Manager phase 5: per-channel Rules, listing Content, and the
// reconciliation check (what channels hold vs what Bleiben holds).
import { InputError, addDays, nowIso, roomNights, todayStr, toDate } from "../bookings/core.js";
import { config } from "../config.js";
import { ChannexError } from "./client.js";
import { formatRate } from "./model.js";
import { raiseChannelAlert } from "./service.js";

const CHANNEL_NAMES = {
  ABB: "Airbnb",
  BDC: "Booking.com",
  EXP: "Expedia",
  AGO: "Agoda",
  VRB: "Vrbo",
  GHA: "Google",
};
const channelLabel = (code, title) => CHANNEL_NAMES[String(code || "").toUpperCase()] || title || code || "Channel";
const idOf = (res) => res?.data?.id ?? res?.data?.attributes?.id ?? null;

// ── Rules ───────────────────────────────────────────────────────────────────
export const RULE_KINDS = ["channel_plan", "close_out", "max_availability", "availability_offset"];
const DAYS = ["mo", "tu", "we", "th", "fr", "sa", "su"];

function int(v, label, min, max) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new InputError(`${label} must be a whole number between ${min} and ${max}`);
  return n;
}

/** Validates a rule body into the stored shape (channel and rooms resolved by the caller). */
export function cleanRule(body, existing = {}) {
  const b = { ...existing, ...body };
  const kind = String(b.kind || "");
  if (!RULE_KINDS.includes(kind)) throw new InputError("Pick a rule type");
  const out = { kind };
  if (kind === "channel_plan") {
    const markup = Number(b.markup_percent ?? 0);
    if (!Number.isFinite(markup) || markup < -50 || markup > 200) throw new InputError("Price change must be between -50% and +200%");
    out.markup_percent = Math.round(markup * 100) / 100;
    out.extra_min_stay = int(b.extra_min_stay ?? 0, "Extra nights", 0, 30);
    if (out.markup_percent === 0 && out.extra_min_stay === 0) throw new InputError("Set a price change or extra nights");
    return out;
  }
  if (kind !== "close_out") out.value = int(b.value, kind === "max_availability" ? "Maximum rooms" : "Rooms held back", 0, 999);
  const start = toDate(b.start_date) ? b.start_date : null;
  if (!start) throw new InputError("Enter a start date (YYYY-MM-DD)");
  const end = b.end_date ? (toDate(b.end_date) ? b.end_date : null) : null;
  if (b.end_date && !end) throw new InputError("Enter a valid end date (YYYY-MM-DD)");
  if (end && end < start) throw new InputError("End date must be on or after the start date");
  const days = Array.isArray(b.days) ? [...new Set(b.days.map((d) => String(d).toLowerCase()))] : [];
  if (days.some((d) => !DAYS.includes(d))) throw new InputError("Unknown weekday");
  Object.assign(out, { start_date: start, end_date: end, days: DAYS.filter((d) => days.includes(d)) });
  return out;
}

export function publicRule(r, rooms = []) {
  const names = new Map(rooms.map((x) => [x.id, x.name]));
  return {
    id: r.id,
    kind: r.kind,
    channel_id: r.channel_id ?? null,
    channel_code: r.channel_code ?? null,
    channel: r.channel_name ?? channelLabel(r.channel_code),
    markup_percent: r.markup_percent ?? null,
    extra_min_stay: r.extra_min_stay ?? null,
    value: r.value ?? null,
    start_date: r.start_date ?? null,
    end_date: r.end_date ?? null,
    days: r.days ?? [],
    room_ids: r.room_ids ?? [],
    rooms: (r.room_ids?.length ? r.room_ids : [...names.keys()]).map((id) => names.get(id)).filter(Boolean),
    rate_plans: Object.entries(r.rate_plans ?? {}).map(([roomId, id]) => ({ room_id: Number(roomId), title: `${names.get(Number(roomId)) ?? "Room"} - ${r.channel_name ?? channelLabel(r.channel_code)}`, id })),
    status: r.status ?? "pending",
    error: r.error ?? null,
    sent_at: r.sent_at ?? null,
    updated_at: r.updated_at ?? null,
  };
}

function derivedOption(rule) {
  const opt = {};
  const pct = Number(rule.markup_percent || 0);
  if (pct) opt.rate = [[pct > 0 ? "increase_by_percent" : "decrease_by_percent", String(Math.abs(pct))]];
  if (rule.extra_min_stay) opt.min_stay_arrival = [["increase_by_amount", String(rule.extra_min_stay)]];
  return opt;
}

export function buildDerivedRatePlan(rule, room, property, { isUpdate = false } = {}) {
  const occ = Math.max(1, Number(room.maxAdults ?? 2));
  const plan = {
    title: `${String(room.name || "Standard").slice(0, 200)} - ${rule.channel_name ?? channelLabel(rule.channel_code)}`,
    rate_mode: "derived",
    inherit_rate: true,
    inherit_min_stay_arrival: true,
    inherit_max_stay: true,
    inherit_stop_sell: true,
    inherit_closed_to_arrival: true,
    inherit_closed_to_departure: true,
    options: [{ occupancy: occ, is_primary: true, rate: 0, derived_option: derivedOption(rule) }],
  };
  if (!isUpdate) {
    Object.assign(plan, {
      property_id: property.channex_property_id,
      room_type_id: room.channex_room_type_id,
      parent_rate_plan_id: room.channex_rate_plan_id,
      currency: (property.currency || "INR").toUpperCase(),
      sell_mode: "per_room",
    });
  }
  return plan;
}

export function buildAvailabilityRule(rule, property, rooms) {
  const roomTypes = rooms.filter((r) => !rule.room_ids?.length || rule.room_ids.includes(r.id)).map((r) => r.channex_room_type_id).filter(Boolean);
  const label = { close_out: "Closed", max_availability: `At most ${rule.value}`, availability_offset: `Hold back ${rule.value}` }[rule.kind];
  return {
    title: `${label} · ${rule.channel_name ?? channelLabel(rule.channel_code)}`.slice(0, 255),
    type: rule.kind,
    ...(rule.kind === "close_out" ? {} : { value: rule.value }),
    affected_channels: [rule.channel_id],
    affected_room_types: roomTypes,
    days: rule.days?.length ? rule.days : DAYS,
    start_date: rule.start_date,
    end_date: rule.end_date ?? null,
    property_id: property.channex_property_id,
  };
}

/** Sends one rule to the channel side; returns the fields to store. */
export async function pushRule(channex, rule, property, rooms) {
  if (rule.kind === "channel_plan") {
    const plans = { ...(rule.rate_plans ?? {}) };
    const skipped = [];
    for (const room of rooms) {
      if (!room.channex_rate_plan_id || !room.channex_room_type_id) {
        skipped.push(room.name);
        continue;
      }
      const existing = plans[room.id];
      if (existing) await channex.updateRatePlan(existing, buildDerivedRatePlan(rule, room, property, { isUpdate: true }));
      else {
        const created = idOf(await channex.createRatePlan(buildDerivedRatePlan(rule, room, property)));
        if (!created) throw new Error("The channel did not return a rate plan id");
        plans[room.id] = created;
      }
    }
    return { rate_plans: plans, skipped_rooms: skipped };
  }
  const payload = buildAvailabilityRule(rule, property, rooms);
  if (!payload.affected_room_types.length) throw new InputError("Send the rooms to the channel first (Rooms & rates)", 409);
  if (rule.channex_rule_id) {
    await channex.updateAvailabilityRule(rule.channex_rule_id, payload);
    return { channex_rule_id: rule.channex_rule_id };
  }
  const id = idOf(await channex.createAvailabilityRule(payload));
  if (!id) throw new Error("The channel did not return a rule id");
  return { channex_rule_id: id };
}

const ignore404 = (p) => p.catch((err) => {
  if (err instanceof ChannexError && err.status === 404) return null;
  throw err;
});

export async function removeRule(channex, rule) {
  if (rule.kind === "channel_plan") {
    for (const id of Object.values(rule.rate_plans ?? {})) await ignore404(channex.deleteRatePlan(id));
  } else if (rule.channex_rule_id) {
    await ignore404(channex.deleteAvailabilityRule(rule.channex_rule_id));
  }
}

// ── Content ─────────────────────────────────────────────────────────────────
export const CONTENT_SECTIONS = ["photos", "amenities", "policy", "taxes"];
export const PHOTO_LIMIT = 30;
const TAX_TYPES = ["tax", "fee", "city_tax"];
const TAX_LOGIC = ["percent", "per_night", "per_booking", "per_person", "per_person_per_night", "per_room", "per_room_per_night"];

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const AMENITY_ALIASES = {
  wifi: ["wifi", "free wifi", "wi fi", "internet", "internet services"],
  "private pool": ["private pool", "swimming pool", "outdoor swimming pool", "outdoor pool"],
  "air conditioning": ["air conditioning"],
  kitchen: ["kitchen", "shared kitchen", "kitchenette"],
  "free parking": ["free parking", "parking", "private parking"],
  tv: ["tv", "flat screen tv", "television"],
  "washing machine": ["washing machine", "laundry"],
  gym: ["fitness centre", "fitness center", "gym", "fitness"],
  "hot tub jacuzzi": ["hot tub jacuzzi", "hot tub", "jacuzzi", "spa tub"],
  "beach access": ["beachfront", "beach access", "private beach area", "beach"],
  "garden backyard": ["garden", "backyard"],
  "first aid kit": ["first aid kit"],
};

/** Matches the host's amenities to the channel facility list by name. */
export function matchAmenities(amenities, facilities) {
  const byTitle = new Map(facilities.map((f) => [norm(f.title), f]));
  const matched = [];
  const unmatched = [];
  for (const name of amenities ?? []) {
    const key = norm(name);
    const options = AMENITY_ALIASES[key] ?? [key];
    let hit = null;
    for (const o of options) if ((hit = byTitle.get(o))) break;
    if (!hit) hit = facilities.find((f) => options.some((o) => norm(f.title).includes(o)));
    if (hit) matched.push({ name, facility_id: hit.id, facility: hit.title });
    else unmatched.push(name);
  }
  return { matched, unmatched };
}

function hhmm(v, fallback) {
  const m = String(v || "").trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!m) return fallback;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3]) h = (h % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0);
  if (h > 23 || min > 59) return fallback;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** The hotel policy channels get, built from the property's own settings. */
export function buildPolicy(property) {
  const rules = property.houseRules ?? property.house_rules ?? {};
  const amen = (property.amenities ?? []).map(norm);
  const wifi = amen.some((a) => a === "wifi" || a === "wi fi" || a.includes("internet"));
  const parking = amen.some((a) => a.includes("parking"));
  return {
    title: `${property.title || "Property"} policy`.slice(0, 255),
    currency: (property.currency || "INR").toUpperCase(),
    is_adults_only: rules.childFriendly === false,
    max_count_of_guests: Math.max(1, Number(property.capacity?.guests ?? property.guests ?? 1)),
    checkin_time: hhmm(property.checkInTime ?? property.check_in, "14:00"),
    checkout_time: hhmm(property.checkOutTime ?? property.check_out, "11:00"),
    internet_access_type: wifi ? "wifi" : "none",
    internet_access_coverage: "entire_property",
    internet_access_cost: null,
    parking_type: parking ? "on_site" : "none",
    parking_reservation: parking ? "not_needed" : "not_available",
    parking_is_private: parking,
    pets_policy: rules.petsAllowed ? "allowed" : "not_allowed",
    pets_non_refundable_fee: "0.00",
    pets_refundable_deposit: "0.00",
    smoking_policy: rules.smokingAllowed ? "allowed" : "no_smoking",
  };
}

export function cleanTaxes(list) {
  if (!Array.isArray(list)) throw new InputError("Send a list of taxes");
  if (list.length > 10) throw new InputError("Up to 10 taxes and fees");
  return list.map((t, i) => {
    const title = String(t?.title ?? "").trim();
    if (!title) throw new InputError(`Name tax ${i + 1}`);
    const type = TAX_TYPES.includes(t.type) ? t.type : "tax";
    const logic = TAX_LOGIC.includes(t.logic) ? t.logic : "percent";
    const rate = Number(t.rate);
    if (!Number.isFinite(rate) || rate < 0 || (logic === "percent" && rate > 100) || rate > 1e7) throw new InputError(`Check the amount for ${title}`);
    return { title: title.slice(0, 120), type, logic, rate: Math.round(rate * 100) / 100, is_inclusive: Boolean(t.is_inclusive), channex_tax_id: t.channex_tax_id ?? null };
  });
}

const absoluteUrl = (u) => (/^https?:\/\//i.test(String(u)) ? String(u) : `${config.apiBaseUrl}${String(u).startsWith("/") ? "" : "/"}${u}`);

/** Photos in the order channels show them: cover first. */
export function orderedPhotos(property) {
  const cover = property.coverPhoto ?? property.cover_photo ?? null;
  const list = [cover, ...(property.photos ?? []).filter((p) => p !== cover)].filter(Boolean);
  return [...new Set(list)].slice(0, PHOTO_LIMIT);
}

let facilityCache = null;
export async function facilityOptions(channex) {
  if (facilityCache && facilityCache.at > Date.now() - 6 * 3600_000) return facilityCache.list;
  const res = await channex.listPropertyFacilityOptions();
  const list = (Array.isArray(res?.data) ? res.data : []).map((f) => ({ id: f.id ?? f.attributes?.id, title: f.attributes?.title ?? f.title, category: f.attributes?.category ?? null })).filter((f) => f.id && f.title);
  facilityCache = { at: Date.now(), list };
  return list;
}
export function resetFacilityCache() {
  facilityCache = null;
}

async function pushPhotos(channex, property) {
  const wanted = orderedPhotos(property);
  const map = { ...(property.channex_photos ?? {}) };
  for (const [url, id] of Object.entries(map)) {
    if (!wanted.includes(url)) {
      await ignore404(channex.deletePhoto(id));
      delete map[url];
    }
  }
  for (const [position, url] of wanted.entries()) {
    if (map[url]) await channex.updatePhoto(map[url], { position, kind: "photo" });
    else map[url] = idOf(await channex.createPhoto({ property_id: property.channex_property_id, url: absoluteUrl(url), position, kind: "photo" }));
  }
  return { set: { channex_photos: map }, summary: `${wanted.length} photo${wanted.length === 1 ? "" : "s"}` };
}

async function pushAmenities(channex, property) {
  const { matched } = matchAmenities(property.amenities, await facilityOptions(channex));
  await channex.updateProperty(property.channex_property_id, { facilities: [...new Set(matched.map((m) => m.facility_id))] });
  return { set: {}, summary: `${matched.length} amenit${matched.length === 1 ? "y" : "ies"}` };
}

async function pushPolicy(channex, property) {
  const policy = { ...buildPolicy(property), property_id: property.channex_property_id };
  let id = property.channex_policy_id ?? null;
  if (id) {
    try {
      await channex.updateHotelPolicy(id, policy);
    } catch (err) {
      if (!(err instanceof ChannexError && err.status === 404)) throw err;
      id = null;
    }
  }
  if (!id) id = idOf(await channex.createHotelPolicy(policy));
  return { set: { channex_policy_id: id }, summary: `Check-in ${policy.checkin_time}, check-out ${policy.checkout_time}` };
}

async function pushTaxes(channex, property, rooms) {
  const taxes = (property.channel_taxes ?? []).map((t) => ({ ...t }));
  const currency = (property.currency || "INR").toUpperCase();
  const keep = new Set();
  for (const t of taxes) {
    const body = { title: t.title, type: t.type, logic: t.logic, rate: formatRate(t.rate), is_inclusive: t.is_inclusive, property_id: property.channex_property_id, ...(t.logic === "percent" ? {} : { currency }) };
    if (t.channex_tax_id) await channex.updateTax(t.channex_tax_id, body);
    else t.channex_tax_id = idOf(await channex.createTax(body));
    keep.add(t.channex_tax_id);
  }
  for (const id of property.channex_tax_ids ?? []) if (!keep.has(id)) await ignore404(channex.deleteTax(id));
  let setId = property.channex_tax_set_id ?? null;
  if (!taxes.length) {
    if (setId) await ignore404(channex.deleteTaxSet(setId));
    setId = null;
  } else {
    const set = {
      title: `${property.title || "Property"} taxes`.slice(0, 255),
      property_id: property.channex_property_id,
      currency,
      taxes: taxes.map((t, i) => ({ id: t.channex_tax_id, level: taxes.length - 1 - i })),
      associated_rate_plan_ids: rooms.map((r) => r.channex_rate_plan_id).filter(Boolean),
    };
    if (setId) await channex.updateTaxSet(setId, set);
    else setId = idOf(await channex.createTaxSet(set));
  }
  return {
    set: { channel_taxes: taxes, channex_tax_ids: [...keep], channex_tax_set_id: setId },
    summary: taxes.length ? `${taxes.length} tax${taxes.length === 1 ? "" : "es"} and fees` : "No taxes",
  };
}

/** Pushes the chosen content sections; each section succeeds or fails on its own. */
export async function pushContent(db, channex, property, sections = CONTENT_SECTIONS) {
  const rooms = (await db.findDocs("rooms", { property_id: property.id })).filter((r) => r.status !== "archived");
  const status = { ...(property.channex_content ?? {}) };
  const results = {};
  let current = property;
  for (const section of sections) {
    try {
      const fn = { photos: pushPhotos, amenities: pushAmenities, policy: pushPolicy, taxes: pushTaxes }[section];
      const { set, summary } = await fn(channex, current, rooms);
      status[section] = { sent_at: nowIso(), error: null, summary };
      current = { ...current, ...set };
      await db.updateDoc("properties", { id: property.id }, { ...set, channex_content: status });
      results[section] = { ok: true, summary };
    } catch (err) {
      status[section] = { ...(status[section] ?? {}), error: String(err.message || err).slice(0, 300), failed_at: nowIso() };
      await db.updateDoc("properties", { id: property.id }, { channex_content: status });
      results[section] = { ok: false, error: status[section].error };
    }
  }
  return results;
}

// ── Reconciliation ──────────────────────────────────────────────────────────
const FIELDS = ["availability", "rate", "min_stay", "max_stay", "stop_sell", "closed_to_arrival", "closed_to_departure"];
const FIELD_LABEL = {
  availability: "Rooms available",
  rate: "Price",
  min_stay: "Minimum stay",
  max_stay: "Maximum stay",
  stop_sell: "Closed",
  closed_to_arrival: "No arrivals",
  closed_to_departure: "No departures",
};

function sameValue(field, ours, theirs) {
  if (field === "rate") return Math.abs(Number(ours || 0) - Number(theirs || 0)) < 0.01;
  if (field === "min_stay") return Math.max(1, Number(ours || 1)) === Math.max(1, Number(theirs || 1));
  if (field === "max_stay" || field === "availability") return Number(ours || 0) === Number(theirs || 0);
  return Boolean(ours) === Boolean(theirs);
}

/** Reads a date-keyed map out of the channel response for one room/rate plan. */
function pick(res, id) {
  const d = res?.data ?? {};
  if (d[id]) return d[id];
  if (Array.isArray(d)) {
    const out = {};
    for (const row of d) {
      const a = row?.attributes ?? row;
      if ((a.room_type_id ?? a.rate_plan_id) === id && a.date) out[a.date] = a;
    }
    return out;
  }
  return {};
}

/**
 * Compares the next `days` nights of prices, availability and stay rules
 * that channels hold with Bleiben's own values, and stores the result.
 */
export async function reconcileProperty(db, channex, property, { days = 365, services = {} } = {}) {
  const from = todayStr();
  const to = addDays(from, days);
  const last = addDays(to, -1);
  const rooms = (await db.findDocs("rooms", { property_id: property.id })).filter((r) => r.status !== "archived" && r.channex_room_type_id);
  const base = { org_id: property.org_id, property_id: property.id, checked_at: nowIso(), from, to: last, days };
  let rooms_out = [];
  try {
    const q = { "filter[property_id]": property.channex_property_id, "filter[date][gte]": from, "filter[date][lte]": last };
    const avail = rooms.length ? await channex.getAvailability(q) : null;
    const restr = rooms.length
      ? await channex.getRestrictions({ ...q, "filter[restrictions]": "rate,min_stay_arrival,max_stay,stop_sell,closed_to_arrival,closed_to_departure" })
      : null;
    for (const room of rooms) {
      const snap = await roomNights(db, room, property, from, to);
      const a = pick(avail, room.channex_room_type_id);
      const r = room.channex_rate_plan_id ? pick(restr, room.channex_rate_plan_id) : {};
      const diffs = [];
      for (const n of snap) {
        const ra = r[n.date] ?? {};
        const av = a[n.date];
        const theirs = {
          availability: typeof av === "object" && av !== null ? av.availability : av,
          rate: ra.rate,
          min_stay: ra.min_stay_arrival ?? ra.min_stay,
          max_stay: ra.max_stay,
          stop_sell: ra.stop_sell,
          closed_to_arrival: ra.closed_to_arrival,
          closed_to_departure: ra.closed_to_departure,
        };
        const ours = { availability: n.available, rate: n.price, min_stay: n.min_stay, max_stay: n.max_stay, stop_sell: n.stop_sell, closed_to_arrival: n.closed_to_arrival, closed_to_departure: n.closed_to_departure };
        for (const f of FIELDS) {
          if (f !== "availability" && !room.channex_rate_plan_id) continue;
          if (f === "rate" && !(n.price > 0)) continue;
          if (!sameValue(f, ours[f], theirs[f])) diffs.push({ date: n.date, field: f, label: FIELD_LABEL[f], ours: ours[f] ?? null, theirs: theirs[f] ?? null });
        }
      }
      const dates = [...new Set(diffs.map((d) => d.date))].sort();
      rooms_out.push({
        room_id: room.id,
        name: room.name,
        mismatched_nights: dates.length,
        fields: [...new Set(diffs.map((d) => d.label))],
        from: dates[0] ?? null,
        to: dates.at(-1) ?? null,
        examples: diffs.slice(0, 8),
      });
    }
  } catch (err) {
    const doc = { ...base, rooms: [], total: 0, error: String(err.message || err).slice(0, 300) };
    await saveReconcile(db, doc);
    return doc;
  }
  rooms_out = rooms_out.sort((x, y) => y.mismatched_nights - x.mismatched_nights);
  const total = rooms_out.reduce((s, r) => s + r.mismatched_nights, 0);
  const doc = { ...base, rooms: rooms_out, total, error: null };
  await saveReconcile(db, doc);
  if (total > 0) {
    await raiseChannelAlert(db, services, {
      orgId: property.org_id,
      propertyId: property.id,
      kind: "reconcile_mismatch",
      title: `Channels differ on ${total} night${total === 1 ? "" : "s"} · ${property.title || "Property"}`,
      body: "Open Channel Manager → Inventory → Channel check to send Bleiben's values again.",
      key: `reconcile:${property.id}`,
    }, "channel_mismatch");
  }
  return doc;
}

async function saveReconcile(db, doc) {
  const existing = await db.findDoc("channex_reconcile", { property_id: doc.property_id });
  if (existing) await db.updateDoc("channex_reconcile", { id: existing.id }, doc);
  else await db.insertDoc("channex_reconcile", doc);
}

/** Nightly check for every connected property not checked in the last 20 hours. */
export async function reconcileDueProperties(db, channex, { maxAgeMs = 20 * 3600_000, services = {} } = {}) {
  if (!channex?.configured) return { checked: 0 };
  const props = (await db.findDocs("properties", {})).filter((p) => p.channex_property_id && p.status !== "deleted");
  let checked = 0;
  for (const p of props) {
    const prev = await db.findDoc("channex_reconcile", { property_id: p.id });
    if (prev?.checked_at && Date.parse(prev.checked_at) > Date.now() - maxAgeMs) continue;
    await reconcileProperty(db, channex, p, { services });
    checked += 1;
  }
  return { checked };
}

export function publicReconcile(doc) {
  if (!doc) return null;
  return {
    checked_at: doc.checked_at,
    from: doc.from,
    to: doc.to,
    total: doc.total ?? 0,
    error: doc.error ?? null,
    fixed_at: doc.fixed_at ?? null,
    rooms: doc.rooms ?? [],
  };
}
