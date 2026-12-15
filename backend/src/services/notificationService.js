const { pool: db } = require("../config/db");
const { mergeDuplicatePayments } = require("../utils/paymentDeduplication");
const { groupSubscriptions, canonicalServiceName } = require("../utils/subscriptionGroups");
const { getAccountPaymentFilter } = require("../utils/accountFilter");
const { sendPushToUser } = require("./webPushService");
const { parseCalendarDate, formatCalendarDate } = require("../utils/dateUtils");

/**
 * Inserts a notification while preventing duplicates via the unique (user_id, dedup_key) index.
 */
async function createNotification({
  userId,
  type,
  title,
  message,
  severity = "info",
  relatedPaymentId = null,
  subscriptionRef = null,
  dedupKey = null,
  accountScope = null,
}) {
  if (!userId || !type || !title || !message) {
    throw new Error("Missing required notification fields");
  }

  const [result] = await db.query(
    `INSERT IGNORE INTO notifications
      (user_id, type, title, message, severity, related_payment_id, subscription_ref, dedup_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      type,
      title,
      message,
      severity,
      relatedPaymentId,
      subscriptionRef,
      dedupKey && accountScope ? `${accountScope}:${dedupKey}` : dedupKey,
    ]
  );

  const inserted = result.affectedRows > 0;
  if (inserted) {
    let url = "/notifications";
    if (type === "renewal_approaching" || type === "price_increase" || type === "new_subscription") {
      url = "/subscriptions";
    } else if (type === "leak_detected") {
      url = "/insights";
    }

    sendPushToUser(userId, {
      title,
      message,
      severity,
      type,
      url,
    }).catch((err) => {
      console.warn("[notificationService] Web push delivery error:", err.message);
    });
  }

  return inserted;
}

/**
 * Analyzes the user's latest payment records, subscriptions, and sync state
 * to evaluate and trigger appropriate notifications (with duplicate protection).
 */
async function evaluateUserNotifications(userId, requestedAccount = null) {
  if (!userId) return;

  try {
    const accountFilter = await getAccountPaymentFilter(userId, requestedAccount);
    const accountScope = accountFilter.selectedConnection?.id ||
      (accountFilter.effectiveAccount === "all" ? "all" : "non-gmail");
    const notify = (notification) => createNotification({ ...notification, accountScope });

    // 1. Fetch user's active completed payments scoped to active Gmail account or manual
    const [paymentRows] = await db.query(
      `SELECT id, payment_type, service_name, amount, currency, billing_cycle,
              next_billing_date, payment_date, payment_id, created_at, confidence, subscription_status
       FROM payments
       WHERE ${accountFilter.whereClause}
         AND payment_status = 'completed'
         AND category NOT IN ('NEEDS_REVIEW', 'FAILED', 'PENDING', 'UNPAID', 'TRIAL', 'REFUNDED', 'CANCELLED')
       ORDER BY created_at DESC`,
      accountFilter.params
    );

    // 2. Fetch user's Gmail sync telemetry
    const [userRows] = await db.query(
      `SELECT gmail_sync_status, gmail_last_error, gmail_email
       FROM users
       WHERE id = ?`,
      [userId]
    );
    const user = userRows[0];

    const deduplicatedPayments = mergeDuplicatePayments(paymentRows);
    const subscriptionGroups = groupSubscriptions(deduplicatedPayments);
    const now = new Date();
    const todayCalUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const nowMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

    // ----------------------------------------------------------------
    // Rule 1: Subscription Renewal Approaching (<= 7 days remaining)
    // ----------------------------------------------------------------
    for (const sub of subscriptionGroups) {
      if (!sub.next_billing_date) continue;
      const cal = parseCalendarDate(sub.next_billing_date) ||
        (sub.next_billing_date instanceof Date ? parseCalendarDate(formatCalendarDate(sub.next_billing_date, true)) : null);
      if (!cal) continue;

      const billingUtc = Date.UTC(cal.year, cal.month - 1, cal.day);
      const daysUntil = Math.round((billingUtc - todayCalUtc) / 86400000);
      const billingDateStr = cal.iso;

      if (daysUntil >= 0 && daysUntil <= 7) {
        const isUrgent = daysUntil <= 2;
        const formattedAmount = `${sub.currency || "₹"}${Number(sub.amount).toFixed(2)}`;
        const timeText = daysUntil === 0 ? "today" : `in ${daysUntil} day${daysUntil === 1 ? "" : "s"}`;

        await notify({
          userId,
          type: "renewal_approaching",
          title: `Renewal Approaching: ${sub.service_name}`,
          message: `Your ${sub.service_name} subscription is scheduled to renew ${timeText} (${billingDateStr}) for ${formattedAmount}. Review your plan to avoid unwanted charges.`,
          severity: isUrgent ? "danger" : "warning",
          relatedPaymentId: sub.id,
          subscriptionRef: sub.service_name,
          dedupKey: `renewal:${canonicalServiceName(sub.service_name)}:${billingDateStr}`,
        });
      }
    }

    // ----------------------------------------------------------------
    // Rule 2: New Subscription Detected (recently first seen)
    // ----------------------------------------------------------------
    for (const sub of subscriptionGroups) {
      const history = sub.history || [];
      const firstDate = new Date(sub.first_detected || sub.created_at);
      const ageInDays = Math.round((now - firstDate) / 86400000);

      // Trigger for newly detected subscriptions within the last 14 days or single first detection
      if (history.length === 1 || ageInDays <= 14) {
        const formattedAmount = `${sub.currency || "₹"}${Number(sub.amount).toFixed(2)}`;
        await notify({
          userId,
          type: "new_subscription",
          title: `New Subscription Detected: ${sub.service_name}`,
          message: `SubSense identified a new recurring ${sub.billing_cycle || "monthly"} subscription for ${sub.service_name} at ${formattedAmount}.`,
          severity: "info",
          relatedPaymentId: sub.id,
          subscriptionRef: sub.service_name,
          dedupKey: `new_sub:${canonicalServiceName(sub.service_name)}:${sub.id}`,
        });
      }
    }

function formatCur(code, amount) {
  const c = String(code || "INR").toUpperCase().trim();
  const symbol = c === "INR" ? "₹" : c === "USD" ? "$" : c === "EUR" ? "€" : c === "GBP" ? "£" : `${code} `;
  return `${symbol}${Number(amount || 0).toFixed(2)}`;
}

    // ----------------------------------------------------------------
    // Rule 3: Subscription Price Increased
    // ----------------------------------------------------------------
    for (const sub of subscriptionGroups) {
      if ((sub.has_price_increase || sub.price_change > 0) && sub.previous_amount !== null) {
        const prev = formatCur(sub.currency, sub.previous_amount);
        const current = formatCur(sub.currency, sub.amount);
        const hike = formatCur(sub.currency, sub.price_change);
        const pctText = sub.price_change_pct ? ` (+${sub.price_change_pct}%)` : "";
        const dateContext = sub.previous_date ? ` compared to ${new Date(sub.previous_date).toISOString().slice(0, 10)}` : "";
        const impact = formatCur(sub.currency, sub.yearly_increase_impact || 0);

        await notify({
          userId,
          type: "price_increase",
          title: `Price Hike: ${sub.service_name}`,
          message: `${sub.service_name} increased in price from ${prev} to ${current}${pctText}${dateContext} (+${hike}/${sub.billing_cycle || "cycle"}). Estimated yearly impact: +${impact}.`,
          severity: "danger",
          relatedPaymentId: sub.id,
          subscriptionRef: sub.service_name,
          dedupKey: `price_increase:${canonicalServiceName(sub.service_name)}:${sub.previous_amount}:${sub.amount}`,
        });
      }
    }

    // ----------------------------------------------------------------
    // Rule 4: Potential Subscription Leak Detected
    // ----------------------------------------------------------------
    for (const sub of subscriptionGroups) {
      if (sub.needs_review) {
        const cur = sub.currency || "₹";
        const monthly = `${cur}${Number(sub.amount).toFixed(2)}`;
        const months = sub.recurring_months || 6;

        await notify({
          userId,
          type: "leak_detected",
          title: `Potential Subscription Leak: ${sub.service_name}`,
          message: `${sub.service_name} has recurring payment evidence spanning ${months} months (${monthly}/mo). Verify whether you are still actively utilizing this service.`,
          severity: "danger",
          relatedPaymentId: sub.id,
          subscriptionRef: sub.service_name,
          dedupKey: `leak:${canonicalServiceName(sub.service_name)}:${nowMonth}`,
        });
      }
    }

    // ----------------------------------------------------------------
    // Rule 5: Unusual Payment Detected (> 1.5x average for that vendor)
    // & Vendor-level Recurring Price Increase / Leaks
    // ----------------------------------------------------------------
    const paymentsByVendor = new Map();
    for (const payment of deduplicatedPayments) {
      const key = canonicalServiceName(payment.service_name) || "unknown";
      if (!paymentsByVendor.has(key)) paymentsByVendor.set(key, []);
      paymentsByVendor.get(key).push(payment);
    }

    for (const [vendorKey, history] of paymentsByVendor.entries()) {
      if (history.length < 2) continue;
      const sorted = [...history].sort(
        (a, b) => new Date(a.payment_date || a.created_at) - new Date(b.payment_date || b.created_at)
      );
      const latest = sorted[sorted.length - 1];
      const previous = sorted[sorted.length - 2];
      const latestAmount = Number(latest.amount) || 0;
      const prevAmount = Number(previous.amount) || 0;
      const cur = latest.currency || "₹";

      const latestCur = String(latest.currency || "").toUpperCase().trim();
      const prevCur = String(previous.currency || "").toUpperCase().trim();
      const latestCyc = String(latest.billing_cycle || "").toLowerCase().trim();
      const prevCyc = String(previous.billing_cycle || "").toLowerCase().trim();
      const sameCurrency = latestCur === prevCur;
      const sameCycle = (!latestCyc && !prevCyc) || (latestCyc === prevCyc);

      // 5a. Price increase on recurring bills (if same currency and cycle, and not already triggered)
      if (sameCurrency && sameCycle && latestAmount > prevAmount && latestAmount - prevAmount >= 5) {
        const diff = (latestAmount - prevAmount).toFixed(2);
        const pct = prevAmount > 0 ? ` (+${Math.round(((latestAmount - prevAmount) / prevAmount) * 10000) / 100}%)` : "";
        await notify({
          userId,
          type: "price_increase",
          title: `Price Hike: ${latest.service_name}`,
          message: `${latest.service_name} increased from ${cur}${prevAmount.toFixed(2)} to ${cur}${latestAmount.toFixed(2)}${pct} (+${cur}${diff}). Check your latest invoice for rate updates.`,
          severity: "danger",
          relatedPaymentId: latest.id,
          subscriptionRef: latest.service_name,
          dedupKey: `price_increase:${vendorKey}:${prevAmount.toFixed(2)}:${latestAmount.toFixed(2)}`,
        });
      }

      // 5b. Recurring payments across multiple months without cancellation
      if (history.length >= 4) {
        const first = sorted[0];
        const firstDate = new Date(first.payment_date || first.created_at);
        const latestDate = new Date(latest.payment_date || latest.created_at);
        const monthsSpan = Math.max(1, Math.round((latestDate - firstDate) / (30 * 86400000)));

        if (monthsSpan >= 3) {
          await notify({
            userId,
            type: "leak_detected",
            title: `Potential Subscription Leak: ${latest.service_name}`,
            message: `${latest.service_name} has recurring payment evidence spanning ${monthsSpan} months (${cur}${latestAmount.toFixed(2)}/mo). Confirm whether this service is still actively needed.`,
            severity: "danger",
            relatedPaymentId: latest.id,
            subscriptionRef: latest.service_name,
            dedupKey: `leak:${vendorKey}:${nowMonth}`,
          });
        }
      }

      // 5c. Unusual spike (> 1.5x previous average with baseline)
      if (history.length >= 3) {
        const baseline = sorted.slice(0, sorted.length - 1);
        const avgPrevious = baseline.reduce((acc, p) => acc + (Number(p.amount) || 0), 0) / baseline.length;

        if (avgPrevious > 0 && latestAmount > avgPrevious * 1.5 && latestAmount - avgPrevious >= 100) {
          const diff = `${cur}${(latestAmount - avgPrevious).toFixed(2)}`;
          await notify({
            userId,
            type: "unusual_payment",
            title: `Unusual Payment: ${latest.service_name}`,
            message: `Charge of ${cur}${latestAmount.toFixed(2)} to ${latest.service_name} is ${diff} higher than your typical average (${cur}${avgPrevious.toFixed(2)}).`,
            severity: "warning",
            relatedPaymentId: latest.id,
            subscriptionRef: latest.service_name,
            dedupKey: `unusual_payment:${latest.id}`,
          });
        }
      }
    }

    // ----------------------------------------------------------------
    // Rule 6: Gmail Synchronization Failure
    // ----------------------------------------------------------------
    if (user?.gmail_sync_status === "auth_expired") {
      await notify({
        userId,
        type: "sync_failure",
        title: "Gmail Sync Authorization Expired",
        message: "Google access expired or was revoked. Please reconnect your Gmail account in Settings to keep detecting subscriptions.",
        severity: "danger",
        relatedPaymentId: null,
        subscriptionRef: null,
        dedupKey: `sync_failure:auth_expired:${todayStr}`,
      });
    } else if (user?.gmail_sync_status === "rate_limited") {
      await notify({
        userId,
        type: "sync_failure",
        title: "Gmail Sync Rate Limited",
        message: "Google API rate limits temporarily reached. Synchronization will automatically retry in the next cycle.",
        severity: "warning",
        relatedPaymentId: null,
        subscriptionRef: null,
        dedupKey: `sync_failure:rate_limited:${todayStr}`,
      });
    } else if (user?.gmail_sync_status === "error" && user?.gmail_last_error) {
      await notify({
        userId,
        type: "sync_failure",
        title: "Gmail Synchronization Failed",
        message: `Background scan failed: ${user.gmail_last_error}. Reconnecting in Settings may resolve the issue.`,
        severity: "danger",
        relatedPaymentId: null,
        subscriptionRef: null,
        dedupKey: `sync_failure:error:${todayStr}`,
      });
    }

    return {
      success: true,
      evaluated_groups: subscriptionGroups.length,
    };
  } catch (error) {
    console.error(`[notificationService] Error evaluating notifications for user ${userId}:`, error.message);
    return { success: false, error: error.message, evaluated_groups: 0 };
  }
}

/**
 * Retrieves notifications for a given user with unread counter.
 */
async function getNotifications(userId, { limit = 50, unreadOnly = false, evaluate = true, account = null } = {}) {
  if (evaluate) {
    await evaluateUserNotifications(userId, account);
  }

  const accountFilter = await getAccountPaymentFilter(userId, account);
  const scopedSql = accountFilter.sourceScopeSql.replace(
    /\b(source|gmail_connection_id|gmail_account_email)\b/g,
    "p.$1"
  );
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 100));

  let query = `
    SELECT n.id, n.user_id, n.type, n.title, n.message, n.severity, n.related_payment_id,
           n.subscription_ref, n.is_read, n.dedup_key, n.created_at
    FROM notifications n
    WHERE n.user_id = ?
      AND (n.related_payment_id IS NULL OR EXISTS (
        SELECT 1 FROM payments p
        WHERE p.id = n.related_payment_id AND p.user_id = n.user_id AND (${scopedSql})
      ))
  `;
  const params = [userId, ...accountFilter.sourceScopeParams];

  if (unreadOnly) {
    query += ` AND n.is_read = 0`;
  }

  query += ` ORDER BY n.created_at DESC LIMIT ?`;
  params.push(safeLimit);

  const [notifications] = await db.query(query, params);

  const [[unreadResult]] = await db.query(
    `SELECT COUNT(*) AS unread_count FROM notifications n
     WHERE n.user_id = ? AND n.is_read = 0
       AND (n.related_payment_id IS NULL OR EXISTS (
         SELECT 1 FROM payments p
         WHERE p.id = n.related_payment_id AND p.user_id = n.user_id AND (${scopedSql})
       ))`,
    [userId, ...accountFilter.sourceScopeParams]
  );

  return {
    notifications,
    unread_count: Number(unreadResult?.unread_count || 0),
  };
}

/**
 * Marks an individual notification as read.
 */
async function markAsRead(userId, notificationId) {
  const [result] = await db.query(
    `UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?`,
    [notificationId, userId]
  );
  return result.affectedRows > 0;
}

/**
 * Marks all notifications as read for a user.
 */
async function markAllAsRead(userId) {
  const [result] = await db.query(
    `UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0`,
    [userId]
  );
  return result.affectedRows;
}

/**
 * Deletes an individual notification.
 */
async function deleteNotification(userId, notificationId) {
  const [result] = await db.query(
    `DELETE FROM notifications WHERE id = ? AND user_id = ?`,
    [notificationId, userId]
  );
  return result.affectedRows > 0;
}

module.exports = {
  createNotification,
  evaluateUserNotifications,
  getNotifications,
  markAsRead,
  markAllAsRead,
  deleteNotification,
};
