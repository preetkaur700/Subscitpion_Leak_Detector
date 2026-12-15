const express = require("express");
const authMiddleware = require("../../middleware/middleware");
const service = require("./upiProviderService");

const router = express.Router();
router.use(authMiddleware);

router.get("/providers", (req, res) => res.json({ success: true, providers: service.listProviders() }));
router.get("/connections/:providerId", (req, res) => {
  const result = service.pendingResult(req.params.providerId, req.user?.id, "status");
  if (result.code === "UNKNOWN_UPI_PROVIDER") return res.status(404).json({ success: false, ...result });
  return res.json({ success: true, ...result });
});

router.post("/connections/:providerId", (req, res) => {
  const result = service.pendingResult(req.params.providerId, req.user?.id, "connect");
  if (result.code === "UNKNOWN_UPI_PROVIDER") return res.status(404).json({ success: false, ...result });
  return res.status(202).json({ success: false, ...result });
});

router.post("/connections/:providerId/historical-sync", (req, res) => {
  const result = service.pendingResult(req.params.providerId, req.user?.id, "historical_sync");
  if (result.code === "UNKNOWN_UPI_PROVIDER") return res.status(404).json({ success: false, ...result });
  return res.status(202).json({ success: false, ...result });
});

router.post("/connections/:providerId/sync", (req, res) => {
  const result = service.pendingResult(req.params.providerId, req.user?.id, "incremental_sync");
  if (result.code === "UNKNOWN_UPI_PROVIDER") return res.status(404).json({ success: false, ...result });
  return res.status(202).json({ success: false, ...result });
});

router.delete("/connections/:providerId", (req, res) => {
  const result = service.pendingResult(req.params.providerId, req.user?.id, "revoke");
  if (result.code === "UNKNOWN_UPI_PROVIDER") return res.status(404).json({ success: false, ...result });
  return res.status(202).json({ success: false, ...result });
});

module.exports = router;
