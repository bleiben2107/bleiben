import { InputError, addDays, todayStr } from "../bookings/core.js";
import { config } from "../config.js";
import { ChannexError, createChannexClient } from "./client.js";
import { verifyChannexHmac } from "./model.js";
import {
  createAriOutbox,
  handleChannexWebhookEvent,
  pullAndAckBookingRevisions,
  syncPropertyToChannex,
} from "./service.js";

/**
 * Express controller for Channex API endpoints and signed webhook callbacks.
 */
export function createChannexController(db, services = {}) {
  const fetchImpl = services.fetch ?? fetch;
  const channex = services.channex ?? createChannexClient({ fetchImpl });
  const outbox = services.channexOutbox ?? createAriOutbox(db, channex, services.channexOutboxOptions);

  const handle = (fn) => async (req, res, next) => {
    try {
      if (req.scope?.org_id == null) throw new InputError("Choose an organisation (X-Org-Id) first");
      return await fn(req, res);
    } catch (err) {
      if (err instanceof InputError) return res.status(err.status).json({ detail: err.message, ...err.extra });
      if (err instanceof ChannexError) return res.status(err.status).json({ detail: err.message, code: err.code, errors: err.details });
      return next(err);
    }
  };

  function requireConfigured() {
    if (!channex.configured) throw new InputError("Channex API key is not configured", 503);
  }

  return {
    getStatus: handle(async (_req, res) => {
      if (!channex.configured) {
        return res.json({ configured: false, connected: false, base_url: channex.baseUrl });
      }
      try {
        const whoami = await channex.whoami();
        const attrs = whoami?.data?.attributes ?? {};
        const org = whoami?.data?.relationships?.organization?.data?.attributes ?? {};
        return res.json({
          configured: true,
          connected: true,
          base_url: channex.baseUrl,
          user: { id: attrs.id ?? null, name: attrs.name ?? null, email: attrs.email ?? null },
          organization: { id: org.id ?? null, title: org.title ?? null, role: org.role ?? null },
        });
      } catch (err) {
        const status = err instanceof ChannexError ? err.status : 502;
        return res.status(status).json({ configured: true, connected: false, base_url: channex.baseUrl, detail: err.message });
      }
    }),

    syncProperty: handle(async (req, res) => {
      requireConfigured();
      const property = await db.findDoc("properties", { id: Number(req.params.propertyId), org_id: req.scope.org_id });
      if (!property || property.status === "deleted") throw new InputError("Property not found", 404);

      const synced = await syncPropertyToChannex(db, channex, req.scope.org_id, property.id);
      const from = todayStr();
      const to = addDays(from, 365);
      for (const r of synced.rooms) {
        await outbox.enqueueAri({ orgId: req.scope.org_id, propertyId: property.id, roomId: r.room_id, from, to, kind: "both" });
      }
      const ari = req.body?.flush === false
        ? { flushed: 0, queued: synced.rooms.length, task_ids: [] }
        : await outbox.flushProperty(property.id);
      return res.json({ ...synced, ari });
    }),

    listOutbox: handle(async (req, res) => {
      let jobs = await db.findDocs("channex_outbox", { org_id: req.scope.org_id });
      if (req.query.property_id) jobs = jobs.filter((j) => j.property_id === Number(req.query.property_id));
      if (req.query.status) jobs = jobs.filter((j) => j.status === req.query.status);
      jobs.sort((a, b) => b.id - a.id);
      return res.json(jobs.slice(0, 100));
    }),

    flushOutbox: handle(async (req, res) => {
      requireConfigured();
      if (req.body?.property_id) {
        const property = await db.findDoc("properties", { id: Number(req.body.property_id), org_id: req.scope.org_id });
        if (!property) throw new InputError("Property not found", 404);
        return res.json(await outbox.flushProperty(property.id));
      }
      const pending = await db.findDocs("channex_outbox", { org_id: req.scope.org_id, status: "pending" });
      const propIds = [...new Set(pending.map((j) => j.property_id))];
      const results = [];
      for (const pid of propIds) results.push({ property_id: pid, ...(await outbox.flushProperty(pid)) });
      return res.json({ properties: results });
    }),

    pullBookings: handle(async (req, res) => {
      requireConfigured();
      let channexPropertyId;
      if (req.body?.property_id) {
        const property = await db.findDoc("properties", { id: Number(req.body.property_id), org_id: req.scope.org_id });
        if (!property) throw new InputError("Property not found", 404);
        if (!property.channex_property_id) throw new InputError("Property is not synced to Channex yet");
        channexPropertyId = property.channex_property_id;
      }
      const result = await pullAndAckBookingRevisions(db, channex, services, {
        outbox,
        propertyId: channexPropertyId,
        revisionId: req.body?.revision_id,
      });
      return res.json(result);
    }),

    setupWebhook: handle(async (req, res) => {
      requireConfigured();
      const callbackUrl = String(req.body?.callback_url || `${config.apiBaseUrl}/api/public/webhooks/channex`).trim();
      let billingAccountId = req.body?.billing_account_id;
      if (!billingAccountId) {
        const whoami = await channex.whoami();
        billingAccountId = whoami?.data?.relationships?.organization?.data?.id;
      }
      if (!billingAccountId) throw new InputError("Could not determine Channex billing_account_id");

      const keyRes = await channex.createSigningKey({
        title: String(req.body?.title || "Bleiben Webhook Key").slice(0, 100),
        billing_account_id: billingAccountId,
      });
      const signingKeyId = keyRes?.data?.id ?? keyRes?.data?.attributes?.id;
      const secret = keyRes?.data?.attributes?.secret ?? null;
      const whRes = await channex.createWebhook({
        callback_url: callbackUrl,
        event_mask: String(req.body?.event_mask || "booking"),
        is_global: true,
        property_id: null,
        is_active: true,
        send_data: true,
        is_signed: Boolean(signingKeyId),
        ...(signingKeyId ? { signing_key_id: signingKeyId } : {}),
      });
      return res.status(201).json({
        webhook_id: whRes?.data?.id ?? whRes?.data?.attributes?.id ?? null,
        callback_url: callbackUrl,
        signing_key_id: signingKeyId,
        secret,
      });
    }),

    async receiveWebhook(req, res, next) {
      try {
        const secret = services.channexWebhookSecret ?? config.channex.webhookSecret;
        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}), "utf8");
        if (secret) {
          const valid = verifyChannexHmac({
            rawBody,
            timestamp: req.get("x-hmac-timestamp"),
            signatureHeader: req.get("x-hmac-signature-256"),
            secret,
          });
          if (!valid) return res.status(401).json({ detail: "Invalid Channex signature" });
        }
        let payload;
        try {
          payload = JSON.parse(rawBody.toString("utf8") || "{}");
        } catch {
          return res.status(400).json({ detail: "Invalid JSON payload" });
        }
        const result = await handleChannexWebhookEvent(db, channex, services, payload, { outbox });
        return res.json({ ok: true, ...result });
      } catch (err) {
        return next(err);
      }
    },
  };
}

