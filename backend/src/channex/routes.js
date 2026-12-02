import { Router } from "express";

import { createChannexController } from "./controller.js";

/**
 * Org-scoped Channex routes (mounted at `/api/channels/channex`).
 */
export function channexRouter(db, services = {}) {
  const router = Router();
  const ctrl = createChannexController(db, services);

  router.get("/status", ctrl.getStatus);
  router.post("/properties/:propertyId/sync", ctrl.syncProperty);
  router.get("/outbox", ctrl.listOutbox);
  router.post("/outbox/flush", ctrl.flushOutbox);
  router.post("/bookings/pull", ctrl.pullBookings);
  router.post("/webhooks/setup", ctrl.setupWebhook);

  return router;
}

/**
 * Public Channex webhook receiver (mounted with `express.raw` at `/api/public/webhooks/channex`).
 */
export function channexWebhookRouter(db, services = {}) {
  const router = Router();
  const ctrl = createChannexController(db, services);

  router.post("/", ctrl.receiveWebhook);

  return router;
}

