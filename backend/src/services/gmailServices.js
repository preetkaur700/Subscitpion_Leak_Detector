const { google } = require("googleapis");
const { createOAuthClient } = require("../config/googleOAuth");
const cheerio = require("cheerio");
const { isQuotaError, isAuthRevokedError, isNetworkError, delay } = require("../utils/gmailErrors");
const { extractLabeledDates } = require("../utils/dateUtils");
const {
  extractAmountAndCurrency,
  detectBillingCycle: sharedDetectBillingCycle,
  extractPaymentId: sharedExtractPaymentId,
} = require("./subscriptionDetector");

function htmlToText(html) {
  if (!html || typeof html !== "string") return "";

  try {
    // Preserve word & line boundaries across block tags and HTML table cells before parsing text
    const spacedHtml = html
      .replace(/<\s*(?:br|hr)\b[^>]*\/?>/gi, "\n")
      .replace(/<\/\s*(?:p|div|tr|li|h[1-6]|section|article|blockquote)\s*>/gi, "\n")
      .replace(/<\/\s*(?:td|th)\s*>/gi, " ");

    const $ = cheerio.load(spacedHtml);
    $("style, script, head, img, svg, noscript").remove();

    const rootText = $("body").length ? $("body").text() : $.root().text();
    return rootText
      .replace(/\u00A0/g, " ")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t\f\v]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{2,}/g, "\n")
      .trim();
  } catch {
    return String(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }
}

async function fetchSubscriptionEmails(refreshToken, maxResults = 50, afterDate = null, existingEmailIds = null) {
  const oauth2Client = createOAuthClient();

  oauth2Client.setCredentials({
    refresh_token: refreshToken
  });

  const gmail = google.gmail({
    version: "v1",
    auth: oauth2Client
  });

  let query = `
  (
    subject:(receipt OR invoice OR "payment receipt" OR "tax invoice" OR "billing statement" OR "subscription renewed" OR "payment successful" OR "paid successfully" OR "successful transaction" OR "transaction successful" OR "order confirmation" OR "payment confirmation" OR "payment received" OR "subscription payment" OR "refund" OR "your receipt" OR "receipt from" OR "invoice from" OR "plan upgraded" OR "subscription canceled" OR "subscription cancelled" OR "order receipt" OR "subscription confirmed" OR "welcome to chatgpt" OR "chatgpt go" OR "chatgpt plus" OR "claude pro" OR "cursor pro")
    OR
    "payment receipt"
    OR
    "tax invoice"
    OR
    "paid successfully"
    OR
    "payment successful"
    OR
    "payment status"
    OR
    "amount paid"
    OR
    "total paid"
    OR
    "payment received"
    OR
    "payment confirmation"
    OR
    "successful transaction"
    OR
    "transaction successful"
    OR
    "subscription renewed"
    OR
    "recurring payment"
    OR
    "your receipt"
    OR
    "receipt from"
    OR
    "invoice from"
    OR
    "auto-renewal"
    OR
    "next billing date"
    OR
    "plan upgraded"
    OR
    "successfully subscribed"
    OR
    "subscription confirmed"
    OR
    "subscription confirmation"
    OR
    "thank you for subscribing"
    OR
    "automatically renew"
    OR
    "plan renewal"
    OR
    "subscription invoice"
    OR
    (from:(tm.openai.com OR openai.com OR chatgpt.com OR mail.anthropic.com OR anthropic.com OR perplexity.ai OR cursor.com OR cursor.sh OR midjourney.com OR elevenlabs.io OR jasper.ai OR grammarly.com OR notion.so OR makenotion.com OR canva.com OR runwayml.com OR huggingface.co OR deepseek.com OR github.com OR microsoft.com OR google.com OR stripe.com OR paddle.com OR lemonsqueezy.com OR razorpay.com) (receipt OR invoice OR payment OR subscription OR subscribed OR plan OR renew OR renewal OR order OR billed OR charged))
  )
  -subject:("SubSense AI")
  -subject:("password")
  -subject:("Verify your")
  -subject:("verification code")
  -subject:("login code")
  -subject:("sign-in link")
`;

  if (afterDate) {
    const d = new Date(afterDate);
    if (!Number.isNaN(d.getTime())) {
      // 2-hour buffer (7200 seconds) to guard against delivery delay or clock drift
      const epochSeconds = Math.max(0, Math.floor(d.getTime() / 1000) - 7200);
      query = `(${query.trim()}) after:${epochSeconds}`;
    }
  }

  // Paginate through matching messages up to maxResults (avoiding unbound memory consumption)
  let pageToken = null;
  const messages = [];
  const targetMax = Math.min(Math.max(maxResults || 50, 1), 300);
  const pageSize = Math.min(targetMax, 100); // 100 is maximum Gmail page size

  do {
    const listParams = {
      userId: "me",
      q: query.trim(),
      maxResults: pageSize,
    };
    if (pageToken) {
      listParams.pageToken = pageToken;
    }

    const listRes = await gmail.users.messages.list(listParams);
    const batch = listRes.data.messages || [];
    messages.push(...batch);
    pageToken = listRes.data.nextPageToken;

    if (messages.length >= targetMax) {
      break;
    }
  } while (pageToken);
  const emails = [];

  // If a set of already known email IDs is provided, skip re-fetching full message payloads
  const candidateMessages = existingEmailIds instanceof Set
    ? messages.filter((msg) => !existingEmailIds.has(msg.id))
    : messages;

  for (const msg of candidateMessages) {
    try {
      const full = await gmail.users.messages.get({
        userId: "me",
        id: msg.id,
        format: "full"
      });

      if (full?.data) {
        emails.push(parseEmail(full.data));
      }

      // Adaptive pacing delay (80ms) between calls to prevent bursting user quota
      await delay(80);
    } catch (msgErr) {
      if (isQuotaError(msgErr)) {
        console.warn(`[gmailServices] Quota exceeded during message fetch for msg ${msg.id}. Halting batch to prevent cascade.`);
        const quotaErr = new Error(`Gmail API Quota exceeded: ${msgErr.message}`);
        quotaErr.code = "QUOTA_EXCEEDED";
        quotaErr.originalError = msgErr;
        quotaErr.fetchedCount = emails.length;
        throw quotaErr;
      }
      if (isAuthRevokedError(msgErr)) {
        throw msgErr;
      }
      console.warn(`Failed to fetch email payload for msg ${msg.id}:`, msgErr.message);
      // Skip individual corrupt/deleted email and proceed with remaining batch
    }
  }

  return emails;
}

/**
 * Fetches recent messages explicitly tagged for SMS forwarding. This uses the
 * user's already-authorized Gmail read-only connection; it is not an inbound
 * SubSense email address or a provider webhook.
 */
async function fetchSmsForwardingEmails(refreshToken, afterDate, maxResults = 50) {
  const oauth2Client = createOAuthClient();
  oauth2Client.setCredentials({ refresh_token: refreshToken });
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });
  const parsedAfter = new Date(afterDate);
  const afterEpoch = Number.isNaN(parsedAfter.getTime())
    ? Math.floor(Date.now() / 1000) - 86400
    : Math.max(0, Math.floor(parsedAfter.getTime() / 1000));
  const result = await gmail.users.messages.list({
    userId: "me",
    q: `after:${afterEpoch} subject:\"SubSense SMS\" -in:spam -in:trash`,
    maxResults: Math.min(Math.max(Number(maxResults) || 50, 1), 50),
  });
  const messages = result.data.messages || [];
  const emails = [];
  for (const message of messages) {
    const full = await gmail.users.messages.get({ userId: "me", id: message.id, format: "full" });
    if (!full?.data) continue;
    const parsed = parseEmail(full.data);
    const receivedAt = Number(full.data.internalDate) || null;
    if (/\bsubsense\s+sms\b/i.test(parsed.subject || "") && (!Number.isNaN(parsedAfter.getTime()) ? receivedAt >= parsedAfter.getTime() : true)) {
      emails.push({ ...parsed, receivedAt });
    }
    await delay(80);
  }
  return emails;
}

function parseEmail(message) {
  if (!message || typeof message !== "object") {
    return {
      gmailMessageId: null,
      from: null,
      subject: null,
      date: null,
      snippet: "",
      body: "",
      amount: null,
      currency: "INR",
      billingCycle: "unknown",
      nextBillingDate: null,
      paymentId: null,
    };
  }

  const headers = Array.isArray(message.payload?.headers) ? message.payload.headers : [];

  const getHeader = (name) => {
    return headers.find(
      h => h?.name && String(h.name).toLowerCase() === name.toLowerCase()
    )?.value || null;
  };

  // Extract full email body safely
  const subject = getHeader("Subject");
  const from = getHeader("From");
  const date = getHeader("Date");
  const rawBody = extractBody(message.payload) || "";
  const isHtml =
    /<(?:html|body|div|table|p|span|tr|td)\b/i.test(rawBody);
  const bodyText = isHtml ? htmlToText(rawBody) : rawBody;

  const emailObj = {
    gmailMessageId: message.id || null,
    from,
    subject,
    date,
    snippet: message.snippet || "",
    body: bodyText,
  };

  const fullText = [bodyText, subject, from, message.snippet].filter(Boolean).join("\n");
  const { amount, currency } = extractAmountAndCurrency(emailObj);

  return {
    ...emailObj,
    amount,
    currency,
    billingCycle: sharedDetectBillingCycle(emailObj),
    nextBillingDate: extractNextBillingDate(fullText),
    paymentId: sharedExtractPaymentId(fullText),
  };
}

// Recursively extract all plain and html text parts across nested MIME boundaries
function extractBodyParts(payload) {
  let plain = "";
  let html = "";
  if (!payload) return { plain, html };

  if (payload.mimeType === "text/plain" && payload.body?.data) {
    plain += decodeBase64(payload.body.data) + "\n";
  } else if (payload.mimeType === "text/html" && payload.body?.data) {
    html += decodeBase64(payload.body.data) + "\n";
  }

  if (payload.parts && Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      const sub = extractBodyParts(part);
      if (sub.plain) plain += sub.plain + "\n";
      if (sub.html) html += sub.html + "\n";
    }
  }

  return { plain, html };
}

// Extract text from Gmail body, falling back or combining HTML when plain text omits billing tables
function extractBody(payload) {
  const { plain, html } = extractBodyParts(payload);
  const cleanPlain = (plain || "").trim();
  const cleanHtml = (html || "").trim();

  if (cleanPlain && cleanHtml) {
    const plainHasDetails =
      cleanPlain.length >= 120 &&
      /(?:[₹$€£]|\b(?:INR|USD|EUR|GBP)\b)/i.test(cleanPlain) &&
      /\b(?:subscribed|subscription|receipt|invoice|paid|amount|total)\b/i.test(cleanPlain);
    if (plainHasDetails) {
      return plain;
    }
    // Combine plain + HTML text when plain part is stripped/incomplete
    const renderedHtml = htmlToText(cleanHtml);
    return renderedHtml ? `${cleanPlain}\n${renderedHtml}` : plain;
  }

  if (cleanPlain) {
    return plain;
  }
  return html || "";
}

// Gmail uses Base64 URL encoding
function decodeBase64(data) {
  return Buffer
    .from(
      data
        .replace(/-/g, "+")
        .replace(/_/g, "/"),
      "base64"
    )
    .toString("utf-8");
}

// Shared extractors (backwards-compatible exports)
function extractAmount(text) {
  return extractAmountAndCurrency({ body: text }).amount;
}

function detectCurrency(text) {
  return extractAmountAndCurrency({ body: text }).currency;
}

const { pool: db } = require("../config/db");
const { encrypt } = require("../utils/encryption");

async function getConnectedGmailEmail(refreshToken) {
  const oauth2Client = createOAuthClient();
  oauth2Client.setCredentials({ refresh_token: refreshToken });
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });
  const { data } = await gmail.users.getProfile({ userId: "me" });
  return data.emailAddress ? data.emailAddress.trim().toLowerCase() : null;
}

/**
 * Processes a completed Gmail OAuth authorization code and creates/updates
 * a connection in gmail_connections isolated strictly to the authenticated SubSense user.
 *
 * @param {string} code - Authorization code from Google
 * @param {number|string} userId - Authenticated SubSense user ID (owner)
 * @param {string} redirectUri - OAuth redirect URI used during authorization
 * @returns {Promise<{ success: boolean, connectionId: number, email: string }>}
 */
async function handleGmailOAuthConnection(code, userId, redirectUri) {
  const oauth2Client = createOAuthClient(redirectUri);
  let tokens;
  try {
    const tokenRes = await oauth2Client.getToken(code);
    tokens = tokenRes.tokens;
  } catch (tokenErr) {
    const errorDetails = tokenErr.response?.data?.error_description || tokenErr.message;
    console.error(`[OAuth Safe Diagnostic] Google token exchange failed for userId ${userId}: ${errorDetails} (code: ${tokenErr.code || tokenErr.response?.data?.error || "unknown"})`);
    throw tokenErr;
  }

  oauth2Client.setCredentials(tokens);
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });
  const { data: profile } = await gmail.users.getProfile({ userId: "me" });

  const gmailEmail = profile.emailAddress ? profile.emailAddress.trim().toLowerCase() : null;
  if (!gmailEmail) {
    throw new Error("Could not determine connected Gmail email address from Google profile.");
  }

  // Diagnostic logging (Step 16) - Never log tokens or secrets
  console.log(`[AUTH] SubSense userId: ${userId}`);
  console.log(`[GMAIL CONNECTION] Connected Gmail: ${gmailEmail}`);

  let encryptedToken = tokens.refresh_token ? encrypt(tokens.refresh_token) : null;
  if (!encryptedToken) {
    const [existingConn] = await db.query(
      "SELECT refresh_token_encrypted FROM gmail_connections WHERE user_id = ? AND email = ? LIMIT 1",
      [userId, gmailEmail]
    );
    if (existingConn[0]?.refresh_token_encrypted) {
      encryptedToken = existingConn[0].refresh_token_encrypted;
    } else {
      const err = new Error("No Gmail refresh token returned by Google and no prior token found. Please re-authenticate.");
      err.code = "CONSENT_REQUIRED";
      throw err;
    }
  }

  // 1. Deactivate other connections for this user so the newly connected one is active
  await db.query("UPDATE gmail_connections SET is_active = 0 WHERE user_id = ?", [userId]);

  // 2. Upsert connection record in gmail_connections - NEVER overwrite valid token with NULL/empty
  await db.query(
    `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, last_error, retry_after, sync_attempts)
     VALUES (?, ?, ?, 1, 'active', NULL, NULL, 0)
     ON DUPLICATE KEY UPDATE
       refresh_token_encrypted = COALESCE(VALUES(refresh_token_encrypted), refresh_token_encrypted),
       is_active = 1,
       sync_status = 'active',
       last_error = NULL,
       retry_after = NULL,
       sync_attempts = 0`,
    [userId, gmailEmail, encryptedToken]
  );

  // 3. Get connection ID
  const [[conn]] = await db.query(
    "SELECT id FROM gmail_connections WHERE user_id = ? AND email = ? LIMIT 1",
    [userId, gmailEmail]
  );

  // 4. Update users table cache
  await db.query(
    `UPDATE users
     SET refresh_token_encrypted = ?,
         gmail_email = ?,
         gmail_sync_status = 'active',
         gmail_last_error = NULL
     WHERE id = ?`,
    [encryptedToken, gmailEmail, userId]
  );

  // 5. Register Gmail watch immediately upon connection if Pub/Sub topic is configured
  let watchRegistered = false;
  let watchInfo = null;
  if (process.env.GOOGLE_PUBSUB_TOPIC && conn?.id) {
    try {
      const { decrypt } = require("../utils/encryption");
      const rawRefreshToken = decrypt(encryptedToken);
      watchInfo = await setupGmailWatch(rawRefreshToken);
      if (watchInfo) {
        await db.query(
          `UPDATE gmail_connections
           SET history_id = COALESCE(?, history_id),
               watch_expiration = COALESCE(?, watch_expiration)
           WHERE id = ?`,
          [watchInfo.historyId || null, watchInfo.expiration || null, conn.id]
        );
        watchRegistered = true;
        console.log(`[AUTH] Registered live Gmail push watch on connection ${conn.id} (${gmailEmail}). Expires: ${watchInfo.expiration?.toISOString()}`);
      }
    } catch (watchErr) {
      console.warn(`[AUTH] Initial watch registration failed for connection ${conn.id}:`, watchErr.message);
    }
  }

  return {
    success: true,
    connectionId: conn?.id || null,
    email: gmailEmail,
    watchRegistered,
    watchExpiration: watchInfo?.expiration || null,
  };
}

// Detect billing cycle
function detectBillingCycle(text) {
  return sharedDetectBillingCycle(text || "");
}

// Extract next billing date (timezone-safe across all formats)
function extractNextBillingDate(text) {
  return extractLabeledDates(text || "").renewalDate;
}

function extractPaymentId(text) {
  return sharedExtractPaymentId(text || "");
}

/**
 * Validates Google Cloud Pub/Sub topic name for Gmail watch registration.
 * Google Cloud requires topic in format: projects/{project_id}/topics/{topic_name}
 * Returns { valid: true, topicName, projectId, topic } or { valid: false, reason, error }.
 */
function validatePubSubTopic(topicName) {
  if (!topicName || typeof topicName !== "string") {
    return {
      valid: false,
      reason: "MISSING_TOPIC",
      error: "Pub/Sub topic name is not configured or not a string.",
    };
  }

  const trimmed = topicName.trim();
  if (!trimmed) {
    return {
      valid: false,
      reason: "EMPTY_TOPIC",
      error: "Pub/Sub topic name is empty.",
    };
  }

  // Reject wildcards (e.g., projects/my-project/topics/* or ?)
  if (trimmed.includes("*") || trimmed.includes("?")) {
    return {
      valid: false,
      reason: "WILDCARD_NOT_ALLOWED",
      error: `Pub/Sub topic name cannot contain wildcards: "${trimmed}".`,
    };
  }

  // Strict format matching Google Cloud resource name: projects/{project-id}/topics/{topic-id}
  const topicRegex = /^projects\/([a-z0-9][a-z0-9-_.:]*)\/topics\/([a-zA-Z0-9-_.~+%]+)$/;
  const match = trimmed.match(topicRegex);
  if (!match) {
    return {
      valid: false,
      reason: "MALFORMED_FORMAT",
      error: `Invalid Pub/Sub topic format: "${trimmed}". Expected "projects/{project_id}/topics/{topic_name}".`,
    };
  }

  const projectId = match[1];
  const topic = match[2];

  // Reject placeholder values commonly seen in sample/template files
  const placeholderPatterns = [
    "your-project",
    "your_project",
    "your-gcp-project",
    "my-project",
    "project-id",
    "subsense-ai",
    "subsense-prod",
    "placeholder",
    "el-gato",
    "example",
  ];

  const lowerProject = projectId.toLowerCase();
  const lowerTopic = topic.toLowerCase();
  for (const p of placeholderPatterns) {
    if (lowerProject.includes(p) || lowerTopic.includes(p)) {
      return {
        valid: false,
        reason: "PLACEHOLDER_TOPIC",
        error: `Pub/Sub topic contains placeholder or unconfigured project/topic value: "${trimmed}".`,
      };
    }
  }

  return {
    valid: true,
    topicName: trimmed,
    projectId,
    topic,
  };
}

/**
 * Registers a Pub/Sub watch on the authenticated user's Gmail mailbox.
 * Returns { historyId, expiration } or null if topic is not configured.
 */
async function setupGmailWatch(refreshToken, topicName = process.env.GOOGLE_PUBSUB_TOPIC) {
  if (!topicName) {
    console.log("[gmailServices] GOOGLE_PUBSUB_TOPIC not configured; skipping watch registration.");
    return null;
  }

  const validation = validatePubSubTopic(topicName);
  if (!validation.valid) {
    console.warn(`[gmailServices] Pub/Sub topic validation rejected: ${validation.error}`);
    const error = new Error(`Pub/Sub topic validation failed: ${validation.error}`);
    error.code = "INVALID_PUBSUB_TOPIC";
    error.validationReason = validation.reason;
    throw error;
  }

  const oauth2Client = createOAuthClient();
  oauth2Client.setCredentials({ refresh_token: refreshToken });
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });

  try {
    const watchRes = await gmail.users.watch({
      userId: "me",
      requestBody: {
        topicName: validation.topicName,
        labelIds: ["INBOX"],
        labelFilterBehavior: "include",
      },
    });

    return {
      historyId: watchRes.data.historyId,
      expiration: watchRes.data.expiration ? new Date(Number(watchRes.data.expiration)) : null,
    };
  } catch (watchErr) {
    if (isQuotaError(watchErr)) {
      const qErr = new Error(`Gmail Watch quota exceeded: ${watchErr.message}`);
      qErr.code = "WATCH_QUOTA_EXCEEDED";
      qErr.isQuota = true;
      qErr.originalError = watchErr;
      throw qErr;
    }
    throw watchErr;
  }
}

/**
 * Stops an active Pub/Sub watch on the authenticated user's mailbox.
 */
async function stopGmailWatch(refreshToken) {
  try {
    const oauth2Client = createOAuthClient();
    oauth2Client.setCredentials({ refresh_token: refreshToken });
    const gmail = google.gmail({ version: "v1", auth: oauth2Client });
    await gmail.users.stop({ userId: "me" });
    return true;
  } catch (err) {
    console.warn("[gmailServices] Failed to stop Gmail watch:", err.message);
    return false;
  }
}

/**
 * Fetches incremental messages added to the mailbox since startHistoryId with pagination and 404 detection.
 */
async function fetchGmailHistoryMessages(refreshToken, startHistoryId, maxPages = 5) {
  const oauth2Client = createOAuthClient();
  oauth2Client.setCredentials({ refresh_token: refreshToken });
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });

  const addedMessageIds = new Set();
  let latestHistoryId = startHistoryId;
  let pageToken = null;
  let pageCount = 0;

  try {
    do {
      const historyParams = {
        userId: "me",
        startHistoryId: String(startHistoryId),
        historyTypes: ["messageAdded"],
        maxResults: 100,
      };
      if (pageToken) {
        historyParams.pageToken = pageToken;
      }

      const historyRes = await gmail.users.history.list(historyParams);
      const histories = historyRes.data.history || [];
      if (historyRes.data.historyId) {
        latestHistoryId = historyRes.data.historyId;
      }

      for (const record of histories) {
        if (record.messagesAdded) {
          for (const m of record.messagesAdded) {
            if (m.message && m.message.id) {
              addedMessageIds.add(m.message.id);
            }
          }
        }
      }

      pageToken = historyRes.data.nextPageToken;
      pageCount++;
    } while (pageToken && pageCount < maxPages);
  } catch (histErr) {
    // Detect HTTP 404 / stale historyId
    const is404 =
      histErr.code === 404 ||
      histErr.status === 404 ||
      String(histErr.message || "").toLowerCase().includes("history id") ||
      String(histErr.message || "").toLowerCase().includes("not found");

    if (is404) {
      const expiredErr = new Error(`Gmail History ID ${startHistoryId} has expired or was not found (HTTP 404).`);
      expiredErr.code = "HISTORY_EXPIRED";
      expiredErr.status = 404;
      expiredErr.isHistoryExpired = true;
      throw expiredErr;
    }
    throw histErr;
  }

  const emails = [];
  for (const id of addedMessageIds) {
    try {
      const full = await gmail.users.messages.get({
        userId: "me",
        id,
        format: "full",
      });
      if (full?.data) {
        emails.push(parseEmail(full.data));
      }
      // Pacing delay between gets
      await delay(80);
    } catch (msgErr) {
      if (isQuotaError(msgErr)) {
        console.warn(`[gmailServices] Quota exceeded during history message fetch for msg ${id}. Halting.`);
        const quotaErr = new Error(`Gmail API Quota exceeded during history sync: ${msgErr.message}`);
        quotaErr.code = "QUOTA_EXCEEDED";
        quotaErr.originalError = msgErr;
        throw quotaErr;
      }
      if (isAuthRevokedError(msgErr)) {
        throw msgErr;
      }
      console.warn(`[gmailServices] Failed to fetch message ${id}:`, msgErr.message);
    }
  }

  return {
    emails,
    latestHistoryId: latestHistoryId || startHistoryId,
  };
}

/**
 * Executes a Gmail API call with bounded exponential backoff on transient rate/network errors.
 */
async function callGmailWithRetry(fn, maxRetries = 2) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (isAuthRevokedError(err)) throw err;
      const transient = isNetworkError(err) || (isQuotaError(err) && attempt < maxRetries);
      if (!transient || attempt >= maxRetries) {
        throw err;
      }
      attempt += 1;
      const backoffMs = 600 * Math.pow(2, attempt);
      await delay(backoffMs);
    }
  }
}

/**
 * Historical Gmail scanner covering configurable lookback windows (e.g., 12-24+ months).
 * Searches for subscription lifecycle events (activations, renewals, trials, failures, pauses,
 * cancellations, and expiries) with pagination, pacing, retry handling, and progress callbacks.
 */
async function fetchHistoricalSubscriptionEmails(refreshToken, options = {}) {
  const oauth2Client = createOAuthClient();
  oauth2Client.setCredentials({ refresh_token: refreshToken });
  const gmail = google.gmail({ version: "v1", auth: oauth2Client });

  const lookbackMonths = Math.min(Math.max(Number(options.lookbackMonths || 24), 1), 60);
  const maxResults = Math.min(Math.max(Number(options.maxResults || 350), 1), 600);
  const existingEmailIds = options.existingEmailIds instanceof Set ? options.existingEmailIds : null;
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;

  let afterEpoch = null;
  if (options.afterDate) {
    const parsedAfter = new Date(options.afterDate);
    if (!Number.isNaN(parsedAfter.getTime())) {
      afterEpoch = Math.max(0, Math.floor(parsedAfter.getTime() / 1000) - 7200);
    }
  }
  if (afterEpoch === null) {
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() - lookbackMonths);
    afterEpoch = Math.max(0, Math.floor(d.getTime() / 1000) - 7200);
  }

  let beforeEpoch = null;
  if (options.beforeDate) {
    const parsedBefore = new Date(options.beforeDate);
    if (!Number.isNaN(parsedBefore.getTime())) {
      beforeEpoch = Math.floor(parsedBefore.getTime() / 1000) + 86400;
    }
  }

  let query = `
  (
    subject:(receipt OR invoice OR "subscription confirmation" OR "payment successful" OR "recurring payment" OR "auto-renewal" OR "subscription renewed" OR "subscription cancelled" OR "subscription canceled" OR "subscription expired" OR "trial started" OR "trial ending" OR "membership renewal" OR "payment failed" OR "subscription paused" OR "order confirmation" OR "billing statement")
    OR "subscription confirmation"
    OR "payment successful"
    OR "paid successfully"
    OR "recurring payment"
    OR "auto-renewal"
    OR "automatically renew"
    OR "subscription renewed"
    OR "subscription cancelled"
    OR "subscription canceled"
    OR "subscription expired"
    OR "subscription paused"
    OR "trial started"
    OR "trial ending"
    OR "free trial"
    OR "membership renewal"
    OR "membership expired"
    OR "payment failed"
    OR "payment receipt"
    OR "tax invoice"
  )
  -subject:("SubSense AI")
  -subject:("password")
  -subject:("Verify your")
  -subject:("verification code")
  -subject:("login code")
  -subject:("sign-in link")
  -category:social
  `;

  let dateScopedQuery = `(${query.trim()}) after:${afterEpoch}`;
  if (beforeEpoch) {
    dateScopedQuery += ` before:${beforeEpoch}`;
  }

  let pageToken = null;
  const messages = [];
  const pageSize = Math.min(maxResults, 100);

  do {
    const listParams = {
      userId: "me",
      q: dateScopedQuery,
      maxResults: pageSize,
    };
    if (pageToken) listParams.pageToken = pageToken;

    const listRes = await callGmailWithRetry(() => gmail.users.messages.list(listParams));
    const batch = listRes.data.messages || [];
    messages.push(...batch);
    pageToken = listRes.data.nextPageToken;

    if (messages.length >= maxResults) {
      break;
    }
    await delay(50);
  } while (pageToken);

  const candidateMessages = existingEmailIds
    ? messages.filter((msg) => !existingEmailIds.has(msg.id))
    : messages;

  if (onProgress) {
    await onProgress({
      phase: "listed",
      totalDiscovered: messages.length,
      totalCandidates: candidateMessages.length,
      scannedCount: 0,
    });
  }

  const emails = [];
  let scannedCount = 0;

  for (const msg of candidateMessages) {
    try {
      const full = await callGmailWithRetry(() =>
        gmail.users.messages.get({
          userId: "me",
          id: msg.id,
          format: "full",
        })
      );
      if (full?.data) {
        emails.push(parseEmail(full.data));
      }
      scannedCount += 1;
      if (onProgress && (scannedCount % 10 === 0 || scannedCount === candidateMessages.length)) {
        await onProgress({
          phase: "scanning",
          totalDiscovered: messages.length,
          totalCandidates: candidateMessages.length,
          scannedCount,
        });
      }
      await delay(85);
    } catch (msgErr) {
      if (isQuotaError(msgErr)) {
        const quotaErr = new Error(`Gmail API Quota exceeded during historical scan: ${msgErr.message}`);
        quotaErr.code = "QUOTA_EXCEEDED";
        quotaErr.originalError = msgErr;
        quotaErr.fetchedCount = emails.length;
        throw quotaErr;
      }
      if (isAuthRevokedError(msgErr)) {
        throw msgErr;
      }
      console.warn(`[gmailServices] Historical fetch skipped msg ${msg.id}:`, msgErr.message);
    }
  }

  return {
    emails,
    totalDiscovered: messages.length,
    totalCandidates: candidateMessages.length,
    skippedExistingCount: Math.max(0, messages.length - candidateMessages.length),
  };
}

module.exports = {
  fetchSubscriptionEmails,
  fetchSmsForwardingEmails,
  fetchHistoricalSubscriptionEmails,
  parseEmail,
  extractBody,
  getConnectedGmailEmail,
  handleGmailOAuthConnection,
  extractAmount,
  detectCurrency,
  detectBillingCycle,
  extractNextBillingDate,
  extractPaymentId,
  setupGmailWatch,
  stopGmailWatch,
  fetchGmailHistoryMessages,
  validatePubSubTopic,
  isQuotaError,
  isAuthRevokedError,
  isNetworkError,
};
