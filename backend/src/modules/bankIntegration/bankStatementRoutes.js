const express = require("express");
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const authMiddleware = require("../../middleware/middleware");
const { parsePositiveInt } = require("./bank.validation");
const { MAX_STATEMENT_SIZE } = require("./bankStatementParser");
const statementService = require("./bankStatementService");

const router = express.Router();

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.BANK_STATEMENT_RATE_LIMIT || 25),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many statement upload requests. Please try again shortly." },
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_STATEMENT_SIZE,
    files: 1,
  },
});

router.get("/", authMiddleware, async (req, res) => {
  try {
    const imports = await statementService.listStatementImports(req.user.id);
    return res.json({ imports });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Unable to fetch statement import history." });
  }
});

router.post(
  "/upload",
  authMiddleware,
  uploadLimiter,
  (req, res, next) => {
    upload.single("statement")(req, res, (err) => {
      if (err) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({ error: "Statement file exceeds the 5 MB maximum limit." });
        }
        return res.status(400).json({ error: err.message || "Failed to read uploaded statement file." });
      }
      next();
    });
  },
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "Please select a PDF, CSV, XLS, or XLSX bank statement to upload." });
      }
      const result = await statementService.createPendingStatementImport({
        userId: req.user.id,
        file: req.file,
      });
      return res.status(201).json(result);
    } catch (err) {
      return res.status(err.statusCode || 400).json({
        error: err.message || "Failed to parse bank statement.",
      });
    }
  }
);

router.get("/:id", authMiddleware, async (req, res) => {
  try {
    const importId = parsePositiveInt(req.params.id);
    if (!importId) {
      return res.status(400).json({ error: "Invalid statement import ID." });
    }
    const result = await statementService.getPendingStatementImport(req.user.id, importId);
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Unable to retrieve statement preview." });
  }
});

router.post("/:id/confirm", authMiddleware, async (req, res) => {
  try {
    const importId = parsePositiveInt(req.params.id);
    if (!importId) {
      return res.status(400).json({ error: "Invalid statement import ID." });
    }
    const result = await statementService.confirmStatementImport({
      userId: req.user.id,
      importId,
      reviewedRows: req.body?.transactions || req.body?.rows || null,
      bankName: req.body?.bankName || null,
      accountLast4: req.body?.accountLast4 || null,
    });
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Failed to confirm bank statement import." });
  }
});

router.delete("/:id", authMiddleware, async (req, res) => {
  try {
    const importId = parsePositiveInt(req.params.id);
    if (!importId) {
      return res.status(400).json({ error: "Invalid statement import ID." });
    }
    const result = await statementService.cancelStatementImport({
      userId: req.user.id,
      importId,
    });
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Failed to cancel statement import." });
  }
});

module.exports = router;
