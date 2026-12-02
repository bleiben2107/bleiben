"use client";

import { useState } from "react";
import { useApp } from "@/components/app-provider";
import { Button, Icon, TextField, useWidth } from "@/components/ui";

export const SUPPORT_EMAIL = "team@bleiben.co.in";

const guides: [string, string, [string, string][]][] = [
  [
    "Getting started",
    "flag",
    [
      ["What should I set up first?", "Create your property (Properties → Create new listing), add rooms with unit counts and prices, publish it, then share your booking link. Connect Airbnb/Booking.com calendars in Channel Manager so dates never double-book."],
      ["How does the free trial work?", "You get 14 days with every feature and no card. Choose a plan in Subscription & Billing before it ends. If it lapses, your account becomes read-only for 7 days, then your booking page closes until you renew."],
    ],
  ],
  [
    "Property setup",
    "holiday_village",
    [
      ["Rooms vs units", 'A room is a type you sell (e.g. "Deluxe"). Units are how many identical ones you have. A room with 3 units can take 3 bookings on the same night.'],
      ["How do I change prices for some dates?", "Open Calendar, tap the first and last date in the room's row, then use Pricing → Set price or Adjust by % (optionally only on chosen weekdays)."],
      ["Why can't I publish?", "Publishing needs a title, a property type and at least one room (or a nightly price for entire-place listings)."],
    ],
  ],
  [
    "Bookings",
    "event_available",
    [
      ["Adding a phone or walk-in booking", "Use Create booking in Reservations, Calendar or the Dashboard. Record any advance; the rest shows as balance due."],
      ["What is a 15-minute hold?", "When a guest starts paying on your booking page we hold the room for 15 minutes so nobody else can take it. Unpaid holds are released automatically."],
      ["What is an enquiry?", "An enquiry records interest without blocking the room. Confirm it when the guest commits — we re-check availability first."],
    ],
  ],
  [
    "Payments",
    "payments",
    [
      ["How do guests pay online?", "Connect your Razorpay account in Settings → Payments. Money goes straight to you; Bleiben confirms the booking once Razorpay verifies the payment."],
      ["A guest paid but the booking isn't confirmed", 'Check Inbox → Notifications for a "Payment failed" or "refund needed" alert. Adding the webhook secret in Settings → Payments makes confirmations reliable even if the guest closes the page.'],
    ],
  ],
  [
    "Channel Manager",
    "sync_alt",
    [
      ["How often do calendars sync?", "Every 30 minutes, or immediately with Sync now. iCal is never instant, so a short double-booking window is possible — keep an eye on Channel Manager → Conflicts."],
      ["Which link goes where?", "Paste the Airbnb/Booking.com export link into Connect calendar. Paste our export link (Channel Manager → Export links) into Airbnb/Booking.com."],
    ],
  ],
];

/** Host Control Center → Support: help centre with guides and FAQs, plus a contact route. */
export function SupportScreen() {
  const app = useApp();
  const wide = useWidth() >= 900;
  const [q, setQ] = useState("");
  const ql = q.trim().toLowerCase();
  const match = (x: [string, string]) => `${x[0]} ${x[1]}`.toLowerCase().includes(ql);
  return (
    <div style={{ padding: `20px ${wide ? 32 : 12}px` }}>
      <div className="page-head" style={{ fontFamily: "var(--font-display)", letterSpacing: "-0.04em", fontSize: 30, fontWeight: 600 }}>Help centre</div>
      <TextField id="help-search" value={q} onChange={setQ} placeholder="Search help" prefix={<Icon name="search" />} dense style={{ maxWidth: 520 }} />
      <div style={{ height: 16 }} />
      {guides
        .filter((g) => !ql || g[2].some(match))
        .map((g) => (
          <div key={g[0]} className="card" style={{ marginBottom: 12, padding: "6px 0" }}>
            <div className="row" style={{ gap: 16, padding: "12px 16px" }}>
              <Icon name={g[1]} color="var(--forest)" />
              <div style={{ fontWeight: 700, fontSize: 16 }}>{g[0]}</div>
            </div>
            {g[2]
              .filter((x) => !ql || match(x))
              .map((item) => (
                <details key={item[0]} className="expansion">
                  <summary className="row" style={{ padding: "12px 16px", gap: 8 }}>
                    <span className="grow" style={{ fontSize: 15 }}>
                      {item[0]}
                    </span>
                    <Icon name="expand_more" />
                  </summary>
                  <div style={{ padding: "0 16px 14px", lineHeight: 1.5 }}>{item[1]}</div>
                </details>
              ))}
          </div>
        ))}
      <div style={{ height: 10 }} />
      <div className="row wrap" style={{ padding: 18, background: "var(--sage)", borderRadius: "var(--r-card)", gap: 14 }}>
        <Icon name="support_agent" color="var(--forest)" size={32} />
        <div className="grow" style={{ minWidth: 220 }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>Still stuck? Write to us</div>
          <div>Email {SUPPORT_EMAIL} with your property name and what happened. We reply within one working day.</div>
        </div>
        <Button
          kind="outline"
          icon="content_copy"
          onClick={async () => {
            await navigator.clipboard?.writeText(SUPPORT_EMAIL).catch(() => {});
            app.snack("Support email copied");
          }}
        >
          Copy email
        </Button>
      </div>
    </div>
  );
}
