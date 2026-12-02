import { addDays, bookingCode, nowIso, occupies, roomNights, todayStr, withLocks } from "../bookings/core.js";
import { notify } from "../notify.js";
import {
  buildPropertyPayload,
  buildRatePlanPayload,
  buildRevisionGuest,
  buildRoomTypePayload,
  channexTimelineEvent,
  compressRanges,
  extractTaskIds,
  formatRate,
  mapOtaSource,
  parseRevisionAmount,
  recordChannexOverbooking,
} from "./model.js";

const DEFAULT_SYNC_DAYS = 365;
const ARI_MIN_INTERVAL_MS = 6_500;

/** Ensures an organization has a Channex Group and returns its UUID. */
export async function ensureChannexGroup(db, channex, orgId) {
  const org = await db.findDoc("organizations", { id: orgId });
  if (!org) throw new Error(`Organization ${orgId} not found`);
  if (org.channex_group_id) return org.channex_group_id;
  const res = await channex.createGroup({ title: String(org.name || `Org ${org.id}`).slice(0, 255) });
  const groupId = res?.data?.id ?? res?.data?.attributes?.id;
  if (!groupId) throw new Error("Channex did not return a group id");
  await db.updateDoc("organizations", { id: org.id }, { channex_group_id: groupId, channex_synced_at: nowIso() });
  return groupId;
}

/**
 * Creates or updates a Bleiben property and all active rooms/rate plans
 * in Channex, persisting the returned Channex UUIDs on local docs.
 */
export async function syncPropertyToChannex(db, channex, orgId, propertyId) {
  const property = await db.findDoc("properties", { id: Number(propertyId), org_id: orgId });
  if (!property || property.status === "deleted") throw new Error("Property not found");

  const groupId = await ensureChannexGroup(db, channex, orgId);
  const propPayload = buildPropertyPayload(property, groupId);
  let channexPropertyId = property.channex_property_id || null;

  if (channexPropertyId) {
    await channex.updateProperty(channexPropertyId, propPayload);
  } else {
    const createdProp = await channex.createProperty(propPayload);
    channexPropertyId = createdProp?.data?.id ?? createdProp?.data?.attributes?.id;
    if (!channexPropertyId) throw new Error("Channex did not return a property id");
  }
  await db.updateDoc("properties", { id: property.id }, {
    channex_group_id: groupId,
    channex_property_id: channexPropertyId,
    channex_synced_at: nowIso(),
  });

  const rooms = (await db.findDocs("rooms", { property_id: property.id })).filter((r) => r.status !== "archived");
  const syncedRooms = [];
  for (const room of rooms) {
    const rtPayload = buildRoomTypePayload(room, channexPropertyId);
    let channexRoomTypeId = room.channex_room_type_id || null;
    if (channexRoomTypeId) {
      await channex.updateRoomType(channexRoomTypeId, rtPayload);
    } else {
      const createdRt = await channex.createRoomType(rtPayload);
      channexRoomTypeId = createdRt?.data?.id ?? createdRt?.data?.attributes?.id;
      if (!channexRoomTypeId) throw new Error("Channex did not return a room_type id");
    }

    let channexRatePlanId = room.channex_rate_plan_id || null;
    if (channexRatePlanId) {
      await channex.updateRatePlan(channexRatePlanId, buildRatePlanPayload(room, property, channexPropertyId, channexRoomTypeId, { isUpdate: true }));
    } else {
      const createdRp = await channex.createRatePlan(buildRatePlanPayload(room, property, channexPropertyId, channexRoomTypeId, { isUpdate: false }));
      channexRatePlanId = createdRp?.data?.id ?? createdRp?.data?.attributes?.id;
      if (!channexRatePlanId) throw new Error("Channex did not return a rate_plan id");
    }

    await db.updateDoc("rooms", { id: room.id }, {
      channex_room_type_id: channexRoomTypeId,
      channex_rate_plan_id: channexRatePlanId,
      channex_synced_at: nowIso(),
    });
    syncedRooms.push({
      room_id: room.id,
      name: room.name,
      channex_room_type_id: channexRoomTypeId,
      channex_rate_plan_id: channexRatePlanId,
    });
  }

  return {
    property_id: property.id,
    channex_group_id: groupId,
    channex_property_id: channexPropertyId,
    rooms: syncedRooms,
  };
}

/**
 * Event-driven, coalescing ARI outbox queue.
 * Rapid mutations for the same room merge into one date window and flush
 * in a single batched `POST /availability` and/or `POST /restrictions` call.
 */
export function createAriOutbox(db, channex, {
  debounceMs = 1500,
  minIntervalMs = ARI_MIN_INTERVAL_MS,
} = {}) {
  const timers = new Map();
  const inFlight = new Map();
  const lastPushAt = new Map();

  async function pace(propertyId, kind) {
    if (minIntervalMs <= 0) return;
    const key = `${propertyId}:${kind}`;
    const prev = lastPushAt.get(key) || 0;
    const wait = prev + minIntervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastPushAt.set(key, Date.now());
  }

  function scheduleProperty(propertyId) {
    if (debounceMs < 0) return;
    const existing = timers.get(propertyId);
    if (existing) clearTimeout(existing);
    const t = setTimeout(() => {
      timers.delete(propertyId);
      flushProperty(propertyId).catch((err) => console.error(`[channex-ari] property ${propertyId}:`, err.message));
    }, debounceMs);
    if (typeof t.unref === "function") t.unref();
    timers.set(propertyId, t);
  }

  async function enqueueAri({ orgId, propertyId, roomId, from, to, kind = "both" }) {
    if (!channex?.configured || !roomId || !propertyId) return null;
    const room = await db.findDoc("rooms", { id: Number(roomId) });
    if (!room || room.status === "archived" || !room.channex_room_type_id) return null;
    const property = await db.findDoc("properties", { id: Number(propertyId) });
    if (!property || !property.channex_property_id) return null;

    const today = todayStr();
    const start = !from || from < today ? today : from;
    const end = !to || to <= start ? addDays(start, DEFAULT_SYNC_DAYS) : to;

    const existing = (await db.findDocs("channex_outbox", {
      property_id: property.id,
      room_id: room.id,
      status: "pending",
    }))[0];

    const now = nowIso();
    const job = existing
      ? await db.updateDoc("channex_outbox", { id: existing.id }, {
        from: existing.from < start ? existing.from : start,
        to: existing.to > end ? existing.to : end,
        kind: existing.kind === kind ? kind : "both",
        updated_at: now,
      })
      : await db.insertDoc("channex_outbox", {
        org_id: orgId ?? property.org_id ?? null,
        property_id: property.id,
        room_id: room.id,
        from: start,
        to: end,
        kind,
        status: "pending",
        attempts: 0,
        last_error: null,
        task_ids: [],
        created_at: now,
        updated_at: now,
      });

    scheduleProperty(property.id);
    return job;
  }

  async function runFlushProperty(propertyId) {
    if (!channex?.configured) return { flushed: 0, task_ids: [] };
    const jobs = (await db.findDocs("channex_outbox", { property_id: Number(propertyId), status: "pending" }))
      .sort((a, b) => a.id - b.id);
    if (!jobs.length) return { flushed: 0, task_ids: [] };

    const property = await db.findDoc("properties", { id: Number(propertyId) });
    if (!property?.channex_property_id) return { flushed: 0, task_ids: [] };

    const today = todayStr();
    const availValues = [];
    const restrValues = [];
    const activeJobs = [];

    for (const job of jobs) {
      const room = await db.findDoc("rooms", { id: job.room_id });
      if (!room || room.status === "archived" || !room.channex_room_type_id) {
        await db.updateDoc("channex_outbox", { id: job.id }, { status: "skipped", updated_at: nowIso() });
        continue;
      }
      const from = job.from < today ? today : job.from;
      const to = job.to > from ? job.to : addDays(from, 1);
      const snap = await roomNights(db, room, property, from, to);

      if (job.kind === "availability" || job.kind === "both") {
        for (const r of compressRanges(snap, (n) => String(n.available))) {
          availValues.push({
            property_id: property.channex_property_id,
            room_type_id: room.channex_room_type_id,
            date_from: r.date_from,
            date_to: r.date_to,
            availability: r.sample.available,
          });
        }
      }

      if ((job.kind === "restrictions" || job.kind === "both") && room.channex_rate_plan_id) {
        for (const r of compressRanges(snap, (n) => (n.price > 0 ? formatRate(n.price) : null))) {
          restrValues.push({
            property_id: property.channex_property_id,
            rate_plan_id: room.channex_rate_plan_id,
            date_from: r.date_from,
            date_to: r.date_to,
            rate: formatRate(r.sample.price),
          });
        }
      }
      activeJobs.push(job);
    }

    if (!activeJobs.length) return { flushed: 0, task_ids: [] };

    const taskIds = [];
    try {
      if (availValues.length) {
        await pace(property.id, "availability");
        taskIds.push(...extractTaskIds(await channex.updateAvailability(availValues)));
      }
      if (restrValues.length) {
        await pace(property.id, "restrictions");
        taskIds.push(...extractTaskIds(await channex.updateRestrictions(restrValues)));
      }
      const at = nowIso();
      for (const job of activeJobs) {
        await db.updateDoc("channex_outbox", { id: job.id }, {
          status: "sent",
          attempts: (job.attempts ?? 0) + 1,
          last_error: null,
          task_ids: taskIds,
          sent_at: at,
          updated_at: at,
        });
      }
      return { flushed: activeJobs.length, availability_ranges: availValues.length, restriction_ranges: restrValues.length, task_ids: taskIds };
    } catch (err) {
      const at = nowIso();
      for (const job of activeJobs) {
        await db.updateDoc("channex_outbox", { id: job.id }, {
          attempts: (job.attempts ?? 0) + 1,
          last_error: String(err?.message ?? err).slice(0, 300),
          updated_at: at,
        });
      }
      throw err;
    }
  }

  async function flushProperty(propertyId) {
    const key = Number(propertyId);
    const pending = inFlight.get(key) || Promise.resolve();
    const run = pending.catch(() => {}).then(() => runFlushProperty(key));
    inFlight.set(key, run);
    try {
      return await run;
    } finally {
      if (inFlight.get(key) === run) inFlight.delete(key);
    }
  }

  async function flushAll() {
    const pending = await db.findDocs("channex_outbox", { status: "pending" });
    const propIds = [...new Set(pending.map((j) => j.property_id))];
    const results = [];
    for (const pid of propIds) results.push({ property_id: pid, ...(await flushProperty(pid)) });
    return results;
  }

  return { enqueueAri, flushProperty, flushAll };
}

/**
 * Applies a Channex Booking Revision (`new` | `modified` | `cancelled`) to Bleiben.
 * Returns `{ ok, ack }` so callers only ack revisions that were safely persisted.
 */
export async function processBookingRevision(db, services, revision, { outbox } = {}) {
  const attrs = revision?.attributes ?? revision ?? {};
  const revId = revision?.id ?? attrs.id;
  if (!revId || !attrs.property_id) return { ok: false, ack: false, reason: "invalid_revision" };

  const property = await db.findDoc("properties", { channex_property_id: attrs.property_id });
  if (!property || property.status === "deleted") {
    return { ok: false, ack: false, reason: "unknown_property", channex_property_id: attrs.property_id };
  }

  const orgRooms = (await db.findDocs("rooms", { property_id: property.id })).filter((r) => r.status !== "archived");
  const roomByChannexId = new Map(orgRooms.filter((r) => r.channex_room_type_id).map((r) => [r.channex_room_type_id, r]));
  const revRooms = Array.isArray(attrs.rooms) && attrs.rooms.length ? attrs.rooms : [{
    booking_room_id: null,
    room_type_id: null,
    checkin_date: attrs.arrival_date,
    checkout_date: attrs.departure_date,
    occupancy: attrs.occupancy,
    amount: attrs.amount,
    is_cancelled: attrs.status === "cancelled",
  }];

  const otaLabel = attrs.ota_name || "OTA";
  const source = mapOtaSource(attrs.ota_name);
  const uniqueId = attrs.unique_id || attrs.ota_reservation_code || attrs.booking_id || revId;
  const guest = buildRevisionGuest(attrs);

  const resolvedItems = [];
  const lockKeys = new Set();
  for (const rr of revRooms) {
    const mappedRoom = rr.room_type_id ? roomByChannexId.get(rr.room_type_id) : null;
    if (!mappedRoom && attrs.status !== "cancelled" && !rr.is_cancelled) {
      await notify(db, services, {
        orgId: property.org_id,
        kind: "sync_error",
        guest: false,
        extra: {
          title: `Unmapped ${otaLabel} room`,
          body: `Reservation ${attrs.ota_reservation_code || uniqueId} references unmapped Channex room ${rr.room_type_id || "(missing)"}.`,
        },
      });
      return { ok: false, ack: false, reason: "unmapped_room", room_type_id: rr.room_type_id ?? null };
    }
    if (mappedRoom) lockKeys.add(`room:${mappedRoom.id}`);
    resolvedItems.push({ rr, mappedRoom });
  }

  const existingForUnique = (await db.findDocs("bookings", { org_id: property.org_id })).filter(
    (b) => b.channex_unique_id === uniqueId || (attrs.booking_id && b.channex_booking_id === attrs.booking_id),
  );
  for (const ex of existingForUnique) lockKeys.add(`room:${ex.room_id}`);

  const results = [];
  const ariUpdates = [];

  await withLocks([...lockKeys], async () => {
    for (let idx = 0; idx < resolvedItems.length; idx++) {
      const { rr, mappedRoom } = resolvedItems[idx];
      const bookingRoomId = rr.booking_room_id || null;
      const existing = existingForUnique.find((b) =>
        bookingRoomId ? b.channex_booking_room_id === bookingRoomId : existingForUnique.length === 1 || idx === 0,
      );

      if (existing && (existing.channex_last_revision_id === revId || (attrs.system_id && existing.channex_system_id === attrs.system_id))) {
        results.push({ action: "duplicate_skipped", booking_id: existing.id });
        continue;
      }

      const isCancelled = attrs.status === "cancelled" || rr.is_cancelled === true;
      if (isCancelled) {
        if (!existing) {
          results.push({ action: "cancel_no_local_booking" });
          continue;
        }
        if (occupies(existing)) {
          const now = nowIso();
          const updated = await db.updateDoc("bookings", { id: existing.id }, {
            status: "cancelled",
            cancel_reason: `Cancelled on ${otaLabel}`,
            cancelled_at: now,
            channex_last_revision_id: revId,
            channex_system_id: attrs.system_id ?? existing.channex_system_id ?? null,
            events: [...(existing.events ?? []), channexTimelineEvent(otaLabel, "cancelled", `${attrs.ota_reservation_code || uniqueId}`)],
            updated_at: now,
          });
          await notify(db, services, { orgId: property.org_id, kind: "booking_cancelled", booking: updated, guest: false });
          ariUpdates.push({ orgId: property.org_id, propertyId: property.id, roomId: existing.room_id, from: existing.check_in, to: existing.check_out, kind: "availability" });
          results.push({ action: "cancelled", booking_id: updated.id });
        } else {
          await db.updateDoc("bookings", { id: existing.id }, { channex_last_revision_id: revId, updated_at: nowIso() });
          results.push({ action: "already_cancelled", booking_id: existing.id });
        }
        continue;
      }

      const room = mappedRoom;
      const checkIn = rr.checkin_date || attrs.arrival_date;
      const checkOut = rr.checkout_date || attrs.departure_date;
      const occ = rr.occupancy ?? attrs.occupancy ?? {};
      const adults = Math.max(1, Number(occ.adults ?? 1));
      const children = Math.max(0, Number(occ.children ?? 0));
      const total = parseRevisionAmount(rr.amount ?? (resolvedItems.length === 1 ? attrs.amount : 0));
      const now = nowIso();

      const snap = await roomNights(db, room, property, checkIn, checkOut);
      const conflictDates = snap.filter((n) => {
        const selfCount = existing && occupies(existing) && existing.room_id === room.id && existing.check_in <= n.date && existing.check_out > n.date ? 1 : 0;
        return n.blocked || (n.units - n.booked + selfCount) < 1;
      }).map((n) => n.date);

      if (existing) {
        const oldRoomId = existing.room_id;
        const oldIn = existing.check_in;
        const oldOut = existing.check_out;
        const updated = await db.updateDoc("bookings", { id: existing.id }, {
          room_id: room.id,
          property_id: property.id,
          status: "confirmed",
          cancel_reason: null,
          source,
          check_in: checkIn,
          check_out: checkOut,
          guest,
          adults,
          children,
          total,
          notes: String(attrs.notes ?? existing.notes ?? "").slice(0, 1000),
          channex_booking_id: attrs.booking_id ?? existing.channex_booking_id ?? null,
          channex_unique_id: uniqueId,
          channex_booking_room_id: bookingRoomId,
          channex_last_revision_id: revId,
          channex_system_id: attrs.system_id ?? null,
          channex_ota_name: otaLabel,
          ota_reservation_code: attrs.ota_reservation_code ?? existing.ota_reservation_code ?? null,
          events: [...(existing.events ?? []), channexTimelineEvent(otaLabel, "modified", `${checkIn} → ${checkOut}`)],
          updated_at: now,
        });
        if (conflictDates.length) await recordChannexOverbooking(db, services, property, room, updated, conflictDates);
        if (oldRoomId !== room.id || oldIn !== checkIn || oldOut !== checkOut) {
          ariUpdates.push({ orgId: property.org_id, propertyId: property.id, roomId: oldRoomId, from: oldIn, to: oldOut, kind: "availability" });
          ariUpdates.push({ orgId: property.org_id, propertyId: property.id, roomId: room.id, from: checkIn, to: checkOut, kind: "availability" });
        }
        results.push({ action: "modified", booking_id: updated.id });
      } else {
        const created = await db.insertDoc("bookings", {
          org_id: property.org_id,
          property_id: property.id,
          room_id: room.id,
          code: bookingCode(),
          status: "confirmed",
          source,
          imported: true,
          external_block: false,
          channex_booking_id: attrs.booking_id ?? null,
          channex_unique_id: uniqueId,
          channex_booking_room_id: bookingRoomId,
          channex_last_revision_id: revId,
          channex_system_id: attrs.system_id ?? null,
          channex_ota_name: otaLabel,
          ota_reservation_code: attrs.ota_reservation_code ?? null,
          check_in: checkIn,
          check_out: checkOut,
          guest,
          adults,
          children,
          quote: null,
          total,
          payments: [],
          paid: 0,
          notes: String(attrs.notes ?? "").slice(0, 1000),
          created_by: null,
          created_at: now,
          updated_at: now,
          events: [channexTimelineEvent(otaLabel, "imported", `${attrs.ota_reservation_code || uniqueId} · ${checkIn} → ${checkOut}`)],
        });
        if (conflictDates.length) await recordChannexOverbooking(db, services, property, room, created, conflictDates);
        await notify(db, services, { orgId: property.org_id, kind: "booking_confirmed", booking: created, guest: false });
        ariUpdates.push({ orgId: property.org_id, propertyId: property.id, roomId: room.id, from: checkIn, to: checkOut, kind: "availability" });
        results.push({ action: "created", booking_id: created.id });
      }
    }
  });

  for (const job of ariUpdates) await outbox?.enqueueAri(job);
  return { ok: true, ack: true, revision_id: revId, results };
}

/** Pulls unacknowledged revisions (or one revisionId) and acks each persisted item. */
export async function pullAndAckBookingRevisions(db, channex, services, { outbox, propertyId, revisionId } = {}) {
  const revisions = [];
  if (revisionId) {
    const res = await channex.getBookingRevision(revisionId);
    if (res?.data) revisions.push(res.data);
  } else {
    const query = { "order[inserted_at]": "asc", "pagination[limit]": 100 };
    if (propertyId) query["filter[property_id]"] = propertyId;
    const feed = await channex.getBookingRevisionsFeed(query);
    if (Array.isArray(feed?.data)) revisions.push(...feed.data);
  }

  const processed = [];
  for (const rev of revisions) {
    const outcome = await processBookingRevision(db, services, rev, { outbox });
    if (outcome.ack) {
      await channex.ackBookingRevision(outcome.revision_id);
      outcome.acked = true;
    } else {
      outcome.acked = false;
    }
    processed.push(outcome);
  }
  return { fetched: revisions.length, acked: processed.filter((p) => p.acked).length, revisions: processed };
}

/** Dispatches a verified Channex webhook event. */
export async function handleChannexWebhookEvent(db, channex, services, body, { outbox } = {}) {
  const event = String(body?.event || "");
  const payload = body?.payload ?? body ?? {};
  const bookingEvents = new Set(["booking", "booking_new", "booking_modification", "booking_cancellation"]);

  if (bookingEvents.has(event) || payload.booking_revision_id) {
    if (!channex?.configured) return { handled: false, reason: "channex_not_configured" };
    const result = await pullAndAckBookingRevisions(db, channex, services, {
      outbox,
      propertyId: body?.property_id || payload.property_id || undefined,
      revisionId: payload.booking_revision_id || null,
    });
    return { handled: true, event, ...result };
  }

  if (["sync_error", "booking_unmapped_room", "booking_unmapped_rate"].includes(event)) {
    const channexPropId = body?.property_id || payload.property_id;
    const property = channexPropId ? await db.findDoc("properties", { channex_property_id: channexPropId }) : null;
    if (property) {
      await notify(db, services, {
        orgId: property.org_id,
        kind: "sync_error",
        guest: false,
        extra: {
          title: `Channex alert · ${property.title || "Property"}`,
          body: `${event}: ${payload.error || payload.message || payload.booking_id || "Check Channex channel mapping"}`,
        },
      });
    }
    return { handled: true, event, alerted: Boolean(property) };
  }

  return { handled: true, event, ignored: true };
}

