import { OFFLINE_SOURCES, SOURCES, addDays } from "../bookings/core.js";

/**
 * Channel analytics (Channel Manager phase 8).
 *
 * Stay-based: a booking's revenue and commission are spread evenly over its
 * nights, and only nights inside [from, to) count. Booking counts, lead time,
 * stay length and cancellations use bookings whose check-in is inside the range.
 */

const DAY = 86400000;
const nightsBetween = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / DAY));
const LOST = ["cancelled", "no_show", "declined", "expired"];
const round2 = (n) => Math.round(n * 100) / 100;

/** Channel label for a booking: the OTA name, otherwise "Direct" (or the iCal source). */
export function channelOf(b) {
  if (b.channex_ota_name) return b.channex_ota_name;
  if (b.external_block) return null; // iCal blocks carry no revenue or guest
  if (!b.source || b.source === "direct" || OFFLINE_SOURCES.includes(b.source)) return "Direct";
  return SOURCES[b.source] ?? b.source;
}

/**
 * @param {object[]} bookings  org bookings (any status)
 * @param {object[]} rooms     rooms of the properties in scope (for occupancy)
 * @param {{from: string, to: string}} range  YYYY-MM-DD, to exclusive
 */
export function computeChannelAnalytics(bookings, rooms, { from, to }) {
  const days = nightsBetween(from, to);
  const channels = {};
  const months = {};
  const row = (name) =>
    (channels[name] ??= { channel: name, bookings: 0, cancelled: 0, nights: 0, revenue: 0, commission: 0, lead_days: 0, stay_nights: 0 });

  for (const b of bookings) {
    const name = channelOf(b);
    if (!name || !b.check_in || !b.check_out) continue;
    const r = row(name);
    const stay = nightsBetween(b.check_in, b.check_out);
    if (b.check_in >= from && b.check_in < to) {
      r.bookings += 1;
      if (LOST.includes(b.status)) r.cancelled += 1;
      else {
        r.stay_nights += stay;
        r.lead_days += Math.max(0, nightsBetween((b.created_at || b.check_in).slice(0, 10), b.check_in));
      }
    }
    if (LOST.includes(b.status) || stay === 0) continue;
    const perNight = (Number(b.total) || 0) / stay;
    const commPerNight = (Number(b.ota_commission) || 0) / stay;
    const start = b.check_in > from ? b.check_in : from;
    const end = b.check_out < to ? b.check_out : to;
    for (let d = start; d < end; d = addDays(d, 1)) {
      r.nights += 1;
      r.revenue += perNight;
      r.commission += commPerNight;
      const m = (months[d.slice(0, 7)] ??= { month: d.slice(0, 7), nights: 0, revenue: 0, by_channel: {} });
      m.nights += 1;
      m.revenue += perNight;
      m.by_channel[name] = (m.by_channel[name] ?? 0) + perNight;
    }
  }

  const list = Object.values(channels)
    .filter((c) => c.bookings > 0 || c.nights > 0)
    .map((c) => {
      const kept = c.bookings - c.cancelled;
      return {
        channel: c.channel,
        bookings: c.bookings,
        cancelled: c.cancelled,
        cancellation_rate: c.bookings ? round2(c.cancelled / c.bookings) : 0,
        nights: c.nights,
        revenue: round2(c.revenue),
        commission: round2(c.commission),
        net: round2(c.revenue - c.commission),
        adr: c.nights ? round2(c.revenue / c.nights) : 0,
        avg_lead_days: kept ? round2(c.lead_days / kept) : 0,
        avg_stay_nights: kept ? round2(c.stay_nights / kept) : 0,
      };
    })
    .sort((a, b) => b.revenue - a.revenue || b.bookings - a.bookings);

  const unitNights = rooms.filter((r) => r.status !== "deleted").reduce((n, r) => n + Math.max(1, Number(r.unitCount) || 1), 0) * days;
  const nights = list.reduce((n, c) => n + c.nights, 0);
  const revenue = list.reduce((n, c) => n + c.revenue, 0);
  const commission = list.reduce((n, c) => n + c.commission, 0);
  const totalBookings = list.reduce((n, c) => n + c.bookings, 0);
  const totalCancelled = list.reduce((n, c) => n + c.cancelled, 0);

  return {
    from,
    to,
    channels: list.map((c) => ({ ...c, revenue_share: revenue ? round2(c.revenue / revenue) : 0 })),
    totals: {
      bookings: totalBookings,
      cancelled: totalCancelled,
      cancellation_rate: totalBookings ? round2(totalCancelled / totalBookings) : 0,
      nights,
      available_nights: unitNights,
      occupancy: unitNights ? round2(Math.min(1, nights / unitNights)) : 0,
      revenue: round2(revenue),
      commission: round2(commission),
      net: round2(revenue - commission),
      adr: nights ? round2(revenue / nights) : 0,
      revpar: unitNights ? round2(revenue / unitNights) : 0,
    },
    months: Object.values(months)
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((m) => ({ month: m.month, nights: m.nights, revenue: round2(m.revenue), by_channel: Object.fromEntries(Object.entries(m.by_channel).map(([k, v]) => [k, round2(v)])) })),
  };
}
