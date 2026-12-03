# Bleiben × Channex — three-layer channel manager

Status: phases 0–5 and 7–9 built (Dec 2026). Phase 6, certification and pilot, is described in [certification.md](certification.md).

## 1. The three layers

```
┌──────────────────────────────── Layer 1 · Bleiben (what hosts see) ───────────────────────────────┐
│ Web (Next.js) + App (Flutter)  →  Bleiben API (Express)  →  Bleiben DB  (source of truth)          │
│                                     │  channex adapter (backend/src/channex)                       │
│                                     │  outbox (ARI out)      inbox (webhooks in)   reconciler       │
└─────────────────────────────────────┼──────────────────────────────▲───────────────────────────────┘
                                      │ REST, user-api-key (server only)│ signed webhooks + revision feed
┌─────────────────────────────── Layer 2 · Channex (hidden, white-label) ───────────────────────────┐
│ Groups · Properties · Room types · Rate plans · ARI · Booking revisions · Channels · Messages ...  │
└─────────────────────────────────────┬──────────────────────────────▲───────────────────────────────┘
                                      │ ARI                          │ reservations, messages, reviews
┌──────────────────────────────── Layer 3 · OTAs ───────────────────────────────────────────────────┐
│ Airbnb · Booking.com · Expedia · Agoda · MakeMyTrip/Goibibo · Vrbo · ...                          │
└───────────────────────────────────────────────────────────────────────────────────────────────────┘
```

Rules that make it work:

1. **Bleiben owns the data.** Properties, rooms, prices, blocks and bookings live in Bleiben. Channex gets a copy so it can distribute it. A host never edits anything in Channex.
2. **Channex is invisible.** The browser and the app only ever call the Bleiben API. The Channex key lives in backend env (`CHANNEX_API_KEY`), never in a client, never in git.
3. **Out = outbox, in = feed.** Changes go out through the ARI outbox. Bookings come in only from the Channex booking-revision feed; webhooks just say "go read the feed". We ack a revision only after saving it.
4. **We reuse Bleiben screens.** Channex data shows up in the Bleiben screen where it naturally belongs (calendar, reservations, inbox). We don't copy Channex's dashboard.

## 2. Tenancy and identity mapping

| Bleiben | Channex | Stored on |
|---|---|---|
| Organisation | Group | `organizations.channex_group_id` ✅ exists |
| Property | Property | `properties.channex_property_id` ✅ |
| Room (unit type) | Room type | `rooms.channex_room_type_id` ✅ |
| Room's price plan | Rate plan | `rooms.channex_rate_plan_id` ✅ (one plan per room today) |
| Booking | Booking + booking revisions | `bookings.channex_*` ✅ |
| OTA connection | Channel | new `channex_channels` collection |
| Guest thread | Message thread | new fields on `message_threads` |
| Review | Review | new `reviews` collection |

One Channex white-label account (one API key) serves every Bleiben customer. Each organisation is its own Channex Group, so customers never see each other's data.

## 3. Channex feature → Bleiben module map

| Channex area (API) | What it does | Bleiben module it lands in | Status |
|---|---|---|---|
| Groups | Tenant container | Organisation (hidden) | ✅ built |
| Properties, Room types, Rate plans | Inventory setup | **Properties** → "Distribution" step; synced on publish/edit | ✅ built (needs UI status) |
| Photos, Facilities, Hotel policy, Taxes | Listing content OTAs show | **Properties** wizard (photos, amenities, house rules, cancellation, tax) | ❌ not synced |
| Availability (`/availability`) | Units free per date | **Calendar** (blocks, bookings) | ✅ built |
| Restrictions (`/restrictions`): rate, min stay, max stay, stop-sell, CTA, CTD | Price and rules per date | **Calendar** price editor + new restriction controls | ⚠️ only rate today |
| Availability rules | Per-channel availability offset / cap | **Channel Manager** → channel settings | ❌ |
| Channels API + Channel iframe | Connect & map Airbnb, Booking.com, ... | **Channel Manager** | ❌ (biggest gap) |
| Channel derived options | +X% or stricter rules per OTA | **Channel Manager** → channel settings ("Airbnb price +15%") | ❌ |
| Booking revisions feed + ack | New / modified / cancelled OTA bookings | **Reservations** (source badge = OTA) | ✅ built (needs polling fallback) |
| Booking CRS | Push Bleiben direct bookings into Channex | **Reservations** (optional; we push availability instead) | ⏸ skip |
| Airbnb API: booking requests, alterations, promotions | Accept/decline requests, Airbnb promos | **Reservations** "Requests" tab; **Channel Manager** → Airbnb | ❌ |
| Messages | OTA guest chat | **Inbox** (existing threads, OTA tab) | ❌ |
| Reviews | OTA reviews + replies | **Dashboard** card + new **Reviews** tab under Reservations or Inbox | ❌ |
| Webhooks + HMAC signing | Push notifications | Backend only (`/api/public/webhooks/channex`) | ✅ built |
| Tasks | Status of each ARI push | **Channel Manager** → Sync log | ❌ |
| Property users, Group users | Channex logins | Not used — Bleiben team & roles stay the source | ⏸ skip |
| Applications, Stripe tokenisation, Payment app | Channex add-ons | Not needed now (Razorpay stays) | ⏸ skip |
| Shopping / Open Channel API | For OTAs, not PMSs | Not applicable | — |

Nothing in Bleiben's main sidebar changes. **Channel Manager is the single home for every Channex section** (decision, 2 Dec 2026). Where a Channex section overlaps an existing Bleiben screen (Calendar, Reservations, Inbox), Channel Manager shows the **OTA side** of it, and the existing screen keeps working as today and links across.

## 4. Channel Manager — every Channex section inside one module

Main sidebar: **Channel Manager** (unchanged). Inside it, a second-level menu (left rail on desktop, tab strip on mobile) with a property picker at the top:

| # | Tab | Channex section it covers | What the host sees / does | Data from | Built as |
|---|---|---|---|---|---|
| 1 | **Overview** | Dashboard | Connected channels, sync health, OTA bookings + revenue by channel (30 days), open alerts (unmapped, failed sync, overbooking, un-acked booking) | Bleiben DB + Channex tasks | Native |
| 2 | **Channels** | Channels | One card per OTA: status, last sync, Connect / Pause / Disconnect, per-channel settings | Channels API | Native list; **connect + mapping via iframe** (`redirect_to=/channels`) first |
| 3 | **Mapping** | Channel mapping | Bleiben room/rate ↔ OTA room/rate; unmapped in red; "Fix" opens the channel | Channels API (`mapping_details`) | Native (read) + iframe (edit) |
| 4 | **Rooms & rates** | Room types, Rate plans | What Channex holds for each property: room types, units, occupancy, rate plans, sync state; "Push again" | Room types / Rate plans API | Native |
| 5 | **Inventory** | Inventory (ARI grid) | Per-date availability, price, min/max stay, stop-sell, CTA/CTD **as the OTAs see it**; edits are saved in Bleiben then pushed (never written to Channex directly) | `GET /availability`, `GET /restrictions` | Native (iframe `/inventory` with `read_only_availability=true` as stop-gap) |
| 6 | **Bookings** | Bookings | OTA bookings with revision history (new → modified → cancelled), OTA code, payout/commission; Airbnb requests to Accept / Decline | Booking revisions + Airbnb API | Native; opens the same booking in Reservations |
| 7 | **Messages** | Messages | OTA guest chat threads per booking; reply goes back to the OTA | Messages API + `message` webhook | Native (iframe `/messages` as stop-gap) |
| 8 | **Reviews** | Reviews | OTA reviews, score per channel, reply | Reviews API | Native |
| 9 | **Rules** | Availability rules, derived options | Per-channel price markup (e.g. Airbnb +15%), stricter min stay, close a channel on some dates, availability offset / max | Availability rules + channel settings | Native |
| 10 | **Content** | Photos, Facilities, Hotel policy, Taxes | What OTAs receive: photos, amenities, house rules, cancellation, taxes; push status per item | Photos / Facilities / Policy / Taxes APIs | Native (source = Properties wizard) |
| 11 | **Sync log** | Tasks, webhooks | Every push and incoming event: pending / sent / failed + Retry; booking-feed age, un-acked count, webhook health | Bleiben outbox + Tasks API | Native |
| 12 | **iCal** | — (Bleiben) | Existing iCal links for channels Channex doesn't cover; blocked when the same OTA is on Channex | Bleiben | Existing |

Channex sections deliberately **not** shown, with reason:

- **Users, Groups, Property users** — Bleiben's own team and roles control access. Channex logins stay internal.
- **Applications, Stripe tokenisation, Payment app** — Channex add-ons; Razorpay stays our payment layer.
- **Billing, API keys, Webhook setup** — our white-label account settings, never customer-facing.

Rules for every tab:
- Bleiben look and words only — no Channex name, logo, or link.
- Every write goes Bleiben API → Bleiben DB → outbox → Channex. The UI never calls Channex.
- Iframes are a temporary bridge only for Channels connect/mapping, Inventory and Messages (the three screens Channex can embed). Each is replaced by a native screen; Channels connect stays iframe longest because of Airbnb sign-in.
- Roles: Owner/Manager full access; Front desk sees Bookings + Messages; Viewer read-only.

**Connect flow — two options:**

| | A. Channex iframe (recommended first) | B. Native, via Channels API |
|---|---|---|
| How | Backend gets a one-time token (`POST /auth/one_time_token`), web shows `.../auth/exchange?...&app_mode=headless&redirect_to=/channels&property_id=...&channels=ABB,BDC` inside a Bleiben modal | Bleiben builds its own forms using `channels/adapter`, `test_connection`, `mapping_details`, `POST /channels`, `check_readiness`, `activate` |
| Effort | ~3 days | ~3–4 weeks, per-OTA quirks |
| Branding | Channex screens inside our modal; with the white-label plan they run on our domain without Channex logo | Fully ours |
| Covers | Every channel Channex supports, Airbnb OAuth included | Only what we build |

Plan: ship A for all channels, then replace it with B for Airbnb and Booking.com (most-used) once the pilot works. Flutter opens the same iframe URL in a WebView.

## 5. Sync design

**Bleiben → Channex (ARI)**
- Every change that affects a date (booking create/edit/cancel, block, price, unit count, restriction) enqueues an outbox job ✅.
- Flush: batch into ranges, ≤10 availability + ≤10 restriction calls per property per minute (Channex limit) ✅.
- Fix: a change arriving mid-flush must not be marked sent (bug #2 of the review).
- Fix: failed jobs get backoff (1, 2, 4 ... 60 min), `failed` after 10 tries, shown in Sync log with Retry (bug #3).
- Add: restrictions beyond rate — min stay, max stay, stop-sell, CTA, CTD.
- Record the Channex task ID per job; poll task status to show "synced" vs "sent".

**Channex → Bleiben (bookings)**
- Webhook `booking*` → store in a `channex_inbox` row, answer 200 fast, then process.
- Poll the revision feed every minute as a fallback (bug #1) ✅ code exists, needs the timer.
- `non_acked_booking` webhook → alert in Sync log.
- `booking_unmapped_room/rate` → alert + show in Mapping tab.
- Airbnb `reservation_request` / `alteration_request` → Reservations "Requests" with Accept / Decline.
- `message` → Inbox. `sync_error`, `sync_warning`, `rate_error` → Sync log + notification.

**Reconciliation**
- Every 15 min: bookings changed in last 48 h, Bleiben vs Channex.
- Nightly: next 365 days of availability and rates (`GET /availability`, `GET /restrictions`) vs Bleiben; mismatches listed, one-click "push Bleiben values".

## 6. Bleiben changes, by module

| Module | Change |
|---|---|
| Properties | "Distribution" card: Channex sync status, "Sync now"; content sync (photos, amenities, policies, taxes) |
| Calendar | Restriction controls (min/max stay, stop-sell, CTA, CTD); per-date sync dot (pending / synced / failed) |
| Reservations | OTA badge + OTA code; Airbnb Requests tab; overbooking conflict banner (data exists) |
| Inbox | OTA message threads, reply goes back through Channex |
| Dashboard | Channel health card; reviews card |
| Channel Manager | All 12 tabs from §4 |
| Settings → Notifications | OTA booking, sync failure, unmapped room alerts |
| Backend | Inbox collection, feed poll timer, outbox fixes, restrictions, channels/messages/reviews endpoints, reconciler |

Nothing existing is removed. iCal, direct bookings, Razorpay, roles and billing stay as they are.

## 7. Build order

| Phase | Scope | Est. |
|---|---|---|
| 0 | Channex staging key in backend `.env`; run `/status`; set global webhook with HMAC | 0.5 day |
| 1 ✅ | Backend reliability: feed poll, outbox race fix, backoff/failed state, webhook inbox | 2–3 days |
| 2 ✅ | Channel Manager shell (tab bar + property picker) + **Overview**, **Channels** (iframe connect), **Mapping**, **Sync log** — web + Flutter | 1.5 weeks |
| 3 ✅ | **Rooms & rates**, **Inventory** (OTA view) + Calendar restrictions (min/max stay, stop-sell, CTA, CTD) | 1.5 weeks |
| 4 ✅ | **Bookings** (revisions, Airbnb requests), **Messages**, **Reviews** | 2 weeks |
| 5 ✅ | **Rules** (markups, per-channel min stay, availability rules), **Content** (photos, facilities, policies, taxes), reconciliation jobs | 1.5 weeks |
| 6 🟡 | Airbnb + Booking.com test accounts, Channex certification, pilot (code ready; runbook in [certification.md](certification.md)) | 1–2 weeks |
| 7 ✅ | Billing for channel units: units on connected properties are a paid add-on (placeholder ₹99/month, ₹990/year per unit; 5 free in the trial). Connecting a property or adding units to a connected one is blocked past the limit (402 `channel_units`). Over the limit after a downgrade, sync continues with a warning. Plans bought before this have no channel limit until renewal | done |
| 8 ✅ | **Analytics** tab (Health group): per channel bookings, cancellations, nights, revenue, OTA commission, net, average nightly rate, days booked ahead, stay length and revenue share; totals with occupancy and RevPAR; revenue by month; CSV export. Stay-based (revenue spread over nights in the period); direct bookings shown for comparison. OTA commission is now saved on imported bookings (`ota_commission`). `GET /api/channels/channex/analytics?from&to&property_id` (`backend/src/channex/analytics.js`) | done |
| 9 ✅ | **Alerts** tab (Health group) + daily channel summary. Updates that fail for good (`channel_sync_failed`) and nightly Channel check mismatches (`channel_mismatch`) now notify the host once per problem (in-app + owner email); a failed-update alert closes itself when a later update goes through. Hosts switch each channel alert on/off, choose whether alerts are emailed, and set the summary hour (India time) and "skip quiet days"; a preview shows today's summary. Summary job runs every 15 min, sends once a day per organisation (`backend/src/channex/alerts.js`; `GET/PATCH /api/channels/channex/alert-settings`, `GET /digest-preview`) | done |

Total ≈ 8–10 weeks for one developer (≈ 5–6 weeks with two: one backend, one web + Flutter).

## 8. Open items

- **API key**: none in the repo yet. Put the staging key in `backend/.env` as `CHANNEX_API_KEY` (not in chat, not committed).
- **White-label plan**: confirm with Channex that the iframe can run on our domain without their branding.
- **Billing**: done in phase 7 (`backend/src/billing/subscription.js`). Prices are placeholders; set them before launch.
- **Property type values**: confirm `chalet`, `holiday_home` etc. against `GET /properties/options` in staging.
