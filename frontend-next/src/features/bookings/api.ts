/**
 * Shared models + API for Calendar, Reservations and Dashboard
 * (backend: /api/calendar, /api/bookings). Port of bookings_api.dart.
 */
import type { ApiClient, Json } from "@/lib/api";
import { MONTHS_SHORT } from "@/lib/dates";

export const bookingSources: Record<string, string> = {
  phone: "Phone",
  whatsapp: "WhatsApp",
  walk_in: "Walk-in",
  manual: "Manual",
  direct: "Bleiben Direct",
  airbnb: "Airbnb",
  booking_com: "Booking.com",
  makemytrip: "MakeMyTrip",
  goibibo: "Goibibo",
  agoda: "Agoda",
  vrbo: "Vrbo",
  ical: "Other calendar",
};

export const paymentMethods: Record<string, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  bank_transfer: "Bank transfer",
  payment_link: "Payment link",
  ota: "Paid to OTA",
  online: "Online (gateway)",
};

export const statusLabels: Record<string, string> = {
  inquiry: "Inquiry",
  held: "On hold",
  pending_payment: "Pending payment",
  confirmed: "Confirmed",
  checked_in: "Checked in",
  checked_out: "Checked out",
  cancelled: "Cancelled",
  expired: "Expired",
  no_show: "No-show",
};

export { ymd } from "@/lib/dates";

export function parseYmd(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "12 Nov" / "12 Nov 2026". */
export function prettyDate(s: string, year = false): string {
  const d = parseYmd(s);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}${year ? ` ${d.getFullYear()}` : ""}`;
}

/** ₹ with Indian grouping: ₹12,34,567. */
export function money(v: number): string {
  const neg = v < 0;
  const s = String(Math.round(Math.abs(v)));
  let out: string;
  if (s.length <= 3) out = s;
  else {
    const last3 = s.slice(-3);
    let rest = s.slice(0, -3);
    const parts: string[] = [];
    while (rest.length > 2) {
      parts.unshift(rest.slice(-2));
      rest = rest.slice(0, -2);
    }
    if (rest) parts.unshift(rest);
    out = `${parts.join(",")},${last3}`;
  }
  return `${neg ? "-" : ""}₹${out}`;
}

export interface CalendarCell {
  date: string;
  price: number;
  customPrice: boolean;
  units: number;
  booked: number;
  blocked: boolean;
  blockReason: string | null;
  blockNotes: string | null;
  available: number;
  /** Stay rules; max 0 = no maximum. */
  minStay: number;
  maxStay: number;
  stopSell: boolean;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  customRules: boolean;
}

export interface StayRulesPatch {
  minStay?: number | null;
  maxStay?: number | null;
  stopSell?: boolean;
  closedToArrival?: boolean;
  closedToDeparture?: boolean;
}

/** Short summary of a night's stay rules, e.g. "Min 2 nights · No check-in". Empty when none. */
export function stayRulesText(c: CalendarCell): string {
  return [
    c.stopSell ? "Closed to bookings" : "",
    c.minStay > 1 ? `Min ${c.minStay} nights` : "",
    c.maxStay > 0 ? `Max ${c.maxStay} nights` : "",
    c.closedToArrival ? "No check-in" : "",
    c.closedToDeparture ? "No check-out" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
const cellFromJson = (j: Json): CalendarCell => ({
  date: j.date,
  price: Number(j.price),
  customPrice: j.custom_price ?? false,
  units: Number(j.units),
  booked: Number(j.booked),
  blocked: j.blocked ?? false,
  blockReason: j.block_reason ?? null,
  blockNotes: j.block_notes ?? null,
  available: Number(j.available),
  minStay: Number(j.min_stay ?? 1),
  maxStay: Number(j.max_stay ?? 0),
  stopSell: j.stop_sell ?? false,
  closedToArrival: j.closed_to_arrival ?? false,
  closedToDeparture: j.closed_to_departure ?? false,
  customRules: j.custom_rules ?? false,
});

export interface BookingBar {
  id: number;
  code: string;
  guestName: string;
  guests: number;
  source: string;
  status: string;
  checkIn: string;
  checkOut: string;
  balance: number;
  holdExpiresAt: string | null;
  imported: boolean;
  externalBlock: boolean;
}
const barFromJson = (j: Json): BookingBar => ({
  id: Number(j.id),
  code: j.code ?? "",
  guestName: j.guest_name ?? "",
  guests: j.guests ?? 1,
  source: j.source ?? "manual",
  status: j.status ?? "confirmed",
  checkIn: j.check_in,
  checkOut: j.check_out,
  balance: j.balance ?? 0,
  holdExpiresAt: j.hold_expires_at ?? null,
  imported: j.imported ?? false,
  externalBlock: j.external_block ?? false,
});
/** Covers [date] (check-out exclusive). */
export const barCovers = (b: BookingBar, date: string) => b.checkIn <= date && b.checkOut > date;

export interface CalendarRoom {
  id: number;
  name: string;
  units: number;
  maxGuests: number;
  basePrice: number;
  occupancy: number;
  cells: CalendarCell[];
  bookings: BookingBar[];
}
export interface CalendarProperty {
  id: number;
  serialId: string;
  title: string;
  city: string;
  rooms: CalendarRoom[];
}
export interface CalendarData {
  from: string;
  to: string;
  days: string[];
  totalProperties: number;
  properties: CalendarProperty[];
}
const calendarFromJson = (j: Json): CalendarData => ({
  from: j.from,
  to: j.to,
  days: j.days,
  totalProperties: j.total_properties ?? 0,
  properties: (j.properties as Json[]).map((p) => ({
    id: Number(p.id),
    serialId: p.serial_id ?? "",
    title: p.title ?? "",
    city: p.city ?? "",
    rooms: (p.rooms as Json[]).map((r) => ({
      id: Number(r.id),
      name: r.name ?? "",
      units: r.units ?? 1,
      maxGuests: r.max_guests ?? 2,
      basePrice: r.base_price ?? 0,
      occupancy: r.occupancy ?? 0,
      cells: (r.cells as Json[]).map(cellFromJson),
      bookings: ((r.bookings as Json[]) ?? []).map(barFromJson),
    })),
  })),
});

export interface Payment {
  amount: number;
  method: string;
  kind: string;
  reference: string;
  at: string;
  by: string;
}
export interface BookingEvent {
  at: string;
  by: string;
  action: string;
  detail: string;
}

export interface Booking {
  id: number;
  code: string;
  status: string;
  tripStatus: string;
  source: string;
  sourceLabel: string;
  propertyId: number | null;
  propertyTitle: string;
  roomId: number | null;
  roomName: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  guestName: string;
  guestPhone: string;
  guestEmail: string;
  adults: number;
  children: number;
  total: number;
  paid: number;
  balance: number;
  paymentStatus: string;
  payments: Payment[];
  events: BookingEvent[];
  notes: string;
  holdExpiresAt: string | null;
  cancelReason: string | null;
  bookedAt: string;
  imported: boolean;
  raw: Json;
}
export function bookingFromJson(j: Json): Booking {
  return {
    id: Number(j.id),
    code: j.code ?? "",
    status: j.status ?? "confirmed",
    tripStatus: j.trip_status ?? "upcoming",
    source: j.source ?? "manual",
    sourceLabel: j.source_label ?? "",
    propertyId: j.property?.id ?? null,
    propertyTitle: j.property?.title ?? "",
    roomId: j.room?.id ?? null,
    roomName: j.room?.name ?? "",
    checkIn: j.check_in,
    checkOut: j.check_out,
    nights: j.nights ?? 1,
    guestName: j.guest?.name ?? "",
    guestPhone: j.guest?.phone ?? "",
    guestEmail: j.guest?.email ?? "",
    adults: j.adults ?? 1,
    children: j.children ?? 0,
    total: j.total ?? 0,
    paid: j.paid ?? 0,
    balance: j.balance ?? 0,
    paymentStatus: j.payment_status ?? "pending",
    payments: ((j.payments as Json[]) ?? []).map((p) => ({ amount: Number(p.amount), method: p.method ?? "cash", kind: p.kind ?? "payment", reference: p.reference ?? "", at: p.at ?? "", by: p.by ?? "" })),
    events: ((j.events as Json[]) ?? []).map((e) => ({ at: e.at ?? "", by: e.by ?? "", action: e.action ?? "", detail: e.detail ?? "" })),
    notes: j.notes ?? "",
    holdExpiresAt: j.hold_expires_at ?? null,
    cancelReason: j.cancel_reason ?? null,
    bookedAt: j.booked_at ?? "",
    imported: j.imported ?? false,
    raw: j,
  };
}
export const bookingGuests = (b: Booking) => b.adults + b.children;
export const bookingIsOpen = (b: Booking) => !["cancelled", "expired", "no_show", "checked_out"].includes(b.status);

export interface BookingPage {
  items: Booking[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<string, number>;
}

export interface RoomCatalogEntry {
  id: number;
  title: string;
  rooms: { id: number; name: string; maxGuests: number }[];
}

const qs = (query: Record<string, string>) =>
  Object.entries(query)
    .filter(([, v]) => v !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");

/** Thin typed wrapper; errors surface as ApiException with the API's message. */
export class BookingsApi {
  constructor(public api: ApiClient) {}

  async calendar(o: { from: string; days?: number; search?: string }): Promise<CalendarData> {
    const days = o.days ?? 15;
    const q = `from=${o.from}&days=${days}${o.search ? `&search=${encodeURIComponent(o.search)}` : ""}`;
    return calendarFromJson(await this.api.get(`/api/calendar?${q}`));
  }

  block(roomIds: number[], from: string, to: string, o: { reason?: string; notes?: string; days?: number[] | null } = {}) {
    return this.api.post("/api/calendar/blocks", { room_ids: roomIds, from, to, reason: o.reason ?? "", notes: o.notes ?? "", ...(o.days ? { days_of_week: o.days } : {}) });
  }

  unblock(roomIds: number[], from: string, to: string, o: { days?: number[] | null } = {}) {
    return this.api.post("/api/calendar/unblock", { room_ids: roomIds, from, to, ...(o.days ? { days_of_week: o.days } : {}) });
  }

  updateBlockReason(roomIds: number[], from: string, to: string, o: { reason?: string | null; notes?: string | null }) {
    return this.api.patch("/api/calendar/blocks", { room_ids: roomIds, from, to, ...(o.reason != null ? { reason: o.reason } : {}), ...(o.notes != null ? { notes: o.notes } : {}) });
  }

  async setRates(roomIds: number[], from: string, to: string, o: { price?: number | null; percent?: number | null; days?: number[] | null }): Promise<number> {
    const r = await this.api.put("/api/calendar/rates", {
      room_ids: roomIds,
      from,
      to,
      ...(o.price != null ? { price: o.price } : {}),
      ...(o.percent != null ? { percent: o.percent } : {}),
      ...(o.days ? { days_of_week: o.days } : {}),
    });
    return Number(r.updated);
  }

  /** Stay rules for the nights; send only what changes, or `clear` to remove them all. */
  async setStayRules(roomIds: number[], from: string, to: string, o: StayRulesPatch & { clear?: boolean; days?: number[] | null }): Promise<number> {
    const body: Json = { room_ids: roomIds, from, to, ...(o.days ? { days_of_week: o.days } : {}) };
    if (o.clear) body.clear = true;
    if (o.minStay !== undefined) body.min_stay = o.minStay;
    if (o.maxStay !== undefined) body.max_stay = o.maxStay;
    if (o.stopSell !== undefined) body.stop_sell = o.stopSell;
    if (o.closedToArrival !== undefined) body.closed_to_arrival = o.closedToArrival;
    if (o.closedToDeparture !== undefined) body.closed_to_departure = o.closedToDeparture;
    const r = await this.api.put("/api/calendar/rules", body);
    return Number(r.updated);
  }

  async list(query: Record<string, string>): Promise<BookingPage> {
    const j = await this.api.get(`/api/bookings?${qs(query)}`);
    return {
      items: (j.items as Json[]).map(bookingFromJson),
      total: Number(j.total),
      page: Number(j.page),
      pageSize: Number(j.page_size),
      counts: Object.fromEntries(Object.entries(j.counts ?? {}).map(([k, v]) => [k, Number(v)])),
    };
  }

  async exportCsv(query: Record<string, string>): Promise<string> {
    return String(await this.api.get(`/api/bookings/export?${qs(query)}`));
  }

  async quote(body: Record<string, Json>): Promise<Json> {
    return this.api.post("/api/bookings/quote", body);
  }
  async create(body: Record<string, Json>): Promise<Booking> {
    return bookingFromJson(await this.api.post("/api/bookings", body));
  }
  async get(id: number): Promise<Booking> {
    return bookingFromJson(await this.api.get(`/api/bookings/${id}`));
  }
  async update(id: number, body: Record<string, Json>): Promise<Booking> {
    return bookingFromJson(await this.api.patch(`/api/bookings/${id}`, body));
  }
  /** action: confirm | check-in | check-out | no-show | cancel */
  async action(id: number, action: string, body: Record<string, Json> = {}): Promise<Booking> {
    return bookingFromJson(await this.api.post(`/api/bookings/${id}/${action}`, body));
  }
  async addPayment(id: number, body: Record<string, Json>): Promise<Booking> {
    return bookingFromJson(await this.api.post(`/api/bookings/${id}/payments`, body));
  }

  /** Properties with their active rooms (for pickers). */
  async roomCatalog(): Promise<RoomCatalogEntry[]> {
    const list = (await this.api.get("/api/properties")) as Json[];
    const out: RoomCatalogEntry[] = [];
    for (const m of list) {
      const detail = await this.api.get(`/api/properties/${m.id}`);
      const rooms = ((detail.rooms as Json[]) ?? []).map((r) => ({ id: Number(r.id), name: r.name ?? "", maxGuests: r.max_guests ?? 2 }));
      if (rooms.length) out.push({ id: Number(m.id), title: m.title ? m.title : "Untitled property", rooms });
    }
    return out;
  }
}
