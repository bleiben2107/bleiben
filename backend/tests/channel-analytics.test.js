import assert from "node:assert/strict";
import test from "node:test";

import { channelOf, computeChannelAnalytics } from "../src/channex/analytics.js";

const bk = (o) => ({ status: "confirmed", created_at: "2026-05-01T10:00:00Z", ...o });

test("channel analytics: stay-based revenue, commission, ADR, occupancy, cancellations", () => {
  const rooms = [{ id: 1, unitCount: 2 }, { id: 2, unitCount: 1, status: "deleted" }];
  const bookings = [
    // Airbnb: 4 nights inside June
    bk({ channex_ota_name: "Airbnb", check_in: "2026-06-10", check_out: "2026-06-14", total: 8000, ota_commission: 1200 }),
    // Straddles the end of the range: 2 of 4 nights count
    bk({ channex_ota_name: "Airbnb", check_in: "2026-06-29", check_out: "2026-07-03", total: 4000, ota_commission: 400 }),
    bk({ channex_ota_name: "Booking.com", check_in: "2026-06-05", check_out: "2026-06-07", total: 5000, ota_commission: 750 }),
    bk({ channex_ota_name: "Booking.com", check_in: "2026-06-20", check_out: "2026-06-22", total: 5000, status: "cancelled" }),
    bk({ source: "direct", check_in: "2026-06-01", check_out: "2026-06-04", total: 6000, created_at: "2026-05-22T00:00:00Z" }),
    bk({ source: "phone", check_in: "2026-06-15", check_out: "2026-06-16", total: 1000, created_at: "2026-06-15T08:00:00Z" }),
    bk({ source: "ical", external_block: true, check_in: "2026-06-16", check_out: "2026-06-18" }),
  ];
  const a = computeChannelAnalytics(bookings, rooms, { from: "2026-06-01", to: "2026-07-01" });
  const by = Object.fromEntries(a.channels.map((c) => [c.channel, c]));

  assert.deepEqual(Object.keys(by).sort(), ["Airbnb", "Booking.com", "Direct"]);
  assert.equal(by.Airbnb.nights, 6);
  assert.equal(by.Airbnb.revenue, 10000);
  assert.equal(by.Airbnb.commission, 1400);
  assert.equal(by.Airbnb.net, 8600);
  assert.equal(by.Airbnb.adr, 1666.67);
  assert.equal(by["Booking.com"].bookings, 2);
  assert.equal(by["Booking.com"].cancelled, 1);
  assert.equal(by["Booking.com"].cancellation_rate, 0.5);
  assert.equal(by["Booking.com"].revenue, 5000);
  assert.equal(by.Direct.bookings, 2);
  assert.equal(by.Direct.revenue, 7000);
  assert.equal(by.Direct.commission, 0);
  assert.equal(by.Direct.avg_stay_nights, 2);
  assert.equal(by.Direct.avg_lead_days, 5); // (10 + 0) / 2

  assert.equal(a.totals.available_nights, 60); // 2 live units × 30 nights
  assert.equal(a.totals.nights, 6 + 2 + 4);
  assert.equal(a.totals.occupancy, 0.2);
  assert.equal(a.totals.revenue, 22000);
  assert.equal(a.totals.revpar, 366.67);
  assert.equal(a.channels[0].channel, "Airbnb"); // sorted by revenue
  assert.equal(a.channels.reduce((n, c) => n + c.revenue_share, 0).toFixed(2), "1.00");
  assert.deepEqual(a.months.map((m) => m.month), ["2026-06"]);
  assert.equal(a.months[0].by_channel.Airbnb, 10000);

  assert.equal(channelOf({ source: "airbnb" }), "Airbnb");
  assert.equal(channelOf({ source: "walk_in" }), "Direct");
  assert.equal(channelOf({ external_block: true, source: "ical" }), null);
});
