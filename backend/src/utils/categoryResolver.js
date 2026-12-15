const {
  SPENDING_CATEGORIES,
  TRANSACTION_TYPES,
  resolveSpendingCategory,
  resolveTransactionType,
} = require("../services/categoryService");

function resolvePaymentCategory(payment = {}) {
  return resolveSpendingCategory(payment);
}

module.exports = {
  SPENDING_CATEGORIES,
  TRANSACTION_TYPES,
  resolvePaymentCategory,
  resolveSpendingCategory,
  resolveTransactionType,
};
