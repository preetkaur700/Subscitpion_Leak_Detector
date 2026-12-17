const express = require("express");
const authMiddleware = require("../../middleware/middleware");
const statementRoutes = require("./bankStatementRoutes");
const { detectBankRecurringSummary } = require("./bank.sync.service");

const router = express.Router();

// Bank statement import and user-scoped transaction analysis remain available.
router.use("/statements", statementRoutes);
router.get("/transactions", authMiddleware, async (req, res) => {
  try {
    const data = await detectBankRecurringSummary(req.user.id);
    return res.json({
      transactions: data.txns,
      recurringCandidates: data.recurringCandidates,
      rejectedPatterns: data.rejectedPatterns || [],
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: err.message || "Unable to load bank transactions.",
    });
  }
});

module.exports = router;
