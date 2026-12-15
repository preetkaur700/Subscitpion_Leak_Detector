const crypto = require("crypto");
const path = require("path");
const XLSX = require("xlsx");
const { PDFParse } = require("pdf-parse");
const {
  mapRebitDepositTransaction,
  extractRebitTransactionDate,
  detectPaymentRail,
  maskUpiReference,
} = require("./bank.normalizer");

const MAX_STATEMENT_SIZE = 5 * 1024 * 1024; // 5 MB
const MAX_PDF_PAGES = 40;
const MAX_STATEMENT_ROWS = 2500;

const ALLOWED_EXTENSION_MAP = {
  ".pdf": "pdf",
  ".csv": "csv",
  ".xls": "xls",
  ".xlsx": "xlsx",
};

const ALLOWED_MIMES_BY_FORMAT = {
  pdf: new Set(["application/pdf"]),
  csv: new Set(["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel"]),
  xls: new Set(["application/vnd.ms-excel", "application/octet-stream"]),
  xlsx: new Set([
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/octet-stream",
  ]),
};

function detectStatementFormat(file = {}) {
  const ext = path.extname(String(file.originalname || "")).toLowerCase();
  const format = ALLOWED_EXTENSION_MAP[ext];
  if (!format) {
    throw new Error("Unsupported file extension. Only PDF, CSV, XLS, and XLSX bank statements are supported.");
  }
  const mime = String(file.mimetype || "").toLowerCase().trim();
  const allowedMimes = ALLOWED_MIMES_BY_FORMAT[format];
  if (mime && !allowedMimes.has(mime)) {
    throw new Error(`File MIME type (${mime}) does not match .${format} statement format.`);
  }
  return format;
}

function validateStatementFile(file) {
  if (!file || !file.buffer || !Buffer.isBuffer(file.buffer) || file.buffer.length < 4) {
    throw new Error("No valid bank statement file was uploaded.");
  }
  if (file.size > MAX_STATEMENT_SIZE) {
    throw new Error(`Statement file size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the 5 MB limit.`);
  }

  const format = detectStatementFormat(file);
  const buf = file.buffer;

  // Reject executable or script payloads regardless of extension
  const isExe = buf[0] === 0x4d && buf[1] === 0x5a; // MZ
  const isElf = buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46; // ELF
  if (isExe || isElf) {
    throw new Error("Rejected potentially unsafe binary file.");
  }

  if (format === "pdf") {
    const isPdf = buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46; // %PDF
    if (!isPdf) {
      throw new Error("Invalid PDF signature. Uploaded file is not a valid PDF bank statement.");
    }
  } else if (format === "xlsx") {
    const isZip = buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
    if (!isZip || !buf.includes(Buffer.from("[Content_Types].xml"))) {
      throw new Error("Invalid XLSX file structure. Please upload a valid Excel (.xlsx) bank statement.");
    }
  } else if (format === "xls") {
    const isOle2 =
      buf.length >= 8 &&
      buf[0] === 0xd0 &&
      buf[1] === 0xcf &&
      buf[2] === 0x11 &&
      buf[3] === 0xe0 &&
      buf[4] === 0xa1 &&
      buf[5] === 0xb1 &&
      buf[6] === 0x1a &&
      buf[7] === 0xe1;
    // Some Indian banks export XML SpreadsheetML or delimited text with .xls extension
    const headText = buf.slice(0, 512).toString("utf8").trim().toLowerCase();
    const isXmlOrDelimited =
      !buf.includes(0x00) &&
      (headText.startsWith("<?xml") || headText.includes("<workbook") || /[,\t|]/.test(headText));
    if (!isOle2 && !isXmlOrDelimited) {
      throw new Error("Invalid XLS file signature. Please upload a valid .xls, .xlsx, .csv, or .pdf bank statement.");
    }
    if (/<script\b|<!doctype\s+html/i.test(headText)) {
      throw new Error("HTML/script content is not allowed inside XLS bank statements.");
    }
  } else if (format === "csv") {
    if (buf.includes(0x00)) {
      throw new Error("Invalid CSV file: binary null bytes detected.");
    }
    const headText = buf.slice(0, 1024).toString("utf8").toLowerCase();
    if (/<script\b|<html\b|<!doctype\s+html/i.test(headText)) {
      throw new Error("Invalid CSV file: HTML or script markup is not allowed.");
    }
  }

  return format;
}

function sanitizeCellText(value) {
  if (value === null || value === undefined) return "";
  let str = String(value).replace(/\u0000/g, "").trim();
  // Neutralize spreadsheet formula injection characters when reading untrusted text cells
  if (/^[=@\t\r]/.test(str) || (/^\+/.test(str) && !/^\+\s*[\d,.\s]+$/.test(str))) {
    str = str.replace(/^[=+\-@\t\r]+/, "").trim();
  }
  return str;
}

function normalizeStatementAmount(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.abs(raw) : null;
  }
  let text = String(raw).trim();
  if (!text || /^[-–—]+$/.test(text)) return null;
  // Strip currency prefixes/suffixes and thousands commas
  text = text
    .replace(/(?:INR|USD|EUR|GBP|RS\.?|₹|\$|€|£)/gi, "")
    .replace(/\b(?:DR|CR)\b/gi, "")
    .replace(/[(),\s]/g, "")
    .trim();
  if (!text) return null;
  const num = Number(text);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round((Math.abs(num) + Number.EPSILON) * 100) / 100;
}

function parseStatementDate(raw) {
  if (raw === null || raw === undefined || raw === "") return "";
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(raw);
  }
  if (typeof raw === "number" && raw > 20000 && raw < 90000) {
    // Excel serial date
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${String(parsed.y).padStart(4, "0")}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
    }
  }
  const str = String(raw).trim();
  const direct = extractRebitTransactionDate({ transactionDate: str });
  if (direct && isValidRealCalendarDate(direct)) return direct;

  // Handle DD/MM/YY, DD-MM-YY, DD MMM YYYY, DD-MMM-YY
  const dmyShort = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:\s.*)?$/);
  if (dmyShort) {
    let yr = Number(dmyShort[3]);
    if (yr < 100) yr += yr >= 70 ? 1900 : 2000;
    const iso = `${String(yr).padStart(4, "0")}-${String(Number(dmyShort[2])).padStart(2, "0")}-${String(
      Number(dmyShort[1])
    ).padStart(2, "0")}`;
    if (isValidRealCalendarDate(iso)) return iso;
  }

  const monthNames = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  };
  const dMonY = str.match(/^(\d{1,2})[\s\-\/]+([a-z]{3})[a-z]*[\s,\-\/]+(\d{2,4})$/i);
  if (dMonY) {
    const mon = monthNames[dMonY[2].toLowerCase()];
    if (mon) {
      let yr = Number(dMonY[3]);
      if (yr < 100) yr += yr >= 70 ? 1900 : 2000;
      const iso = `${String(yr).padStart(4, "0")}-${String(mon).padStart(2, "0")}-${String(
        Number(dMonY[1])
      ).padStart(2, "0")}`;
      if (isValidRealCalendarDate(iso)) return iso;
    }
  }

  return "";
}

function isValidRealCalendarDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

function extractSafeAccountMetadata(textSamples = [], originalFilename = "") {
  const combined = `${originalFilename} ${textSamples.slice(0, 25).join(" ")}`;
  const bankPatterns = [
    [/\bHDFC\b/i, "HDFC Bank"],
    [/\bICICI\b/i, "ICICI Bank"],
    [/\b(?:SBI|STATE\s+BANK\s+OF\s+INDIA)\b/i, "State Bank of India"],
    [/\bAXIS\s*BANK\b/i, "Axis Bank"],
    [/\bKOTAK\b/i, "Kotak Mahindra Bank"],
    [/\bYES\s*BANK\b/i, "Yes Bank"],
    [/\bIDFC\b/i, "IDFC First Bank"],
    [/\bBANK\s+OF\s+BARODA\b|\bBOB\b/i, "Bank of Baroda"],
    [/\bPNB\b|\bPUNJAB\s+NATIONAL\b/i, "Punjab National Bank"],
    [/\bINDUSIND\b/i, "IndusInd Bank"],
  ];

  let bankName = "Bank Statement";
  for (const [re, label] of bankPatterns) {
    if (re.test(combined)) {
      bankName = label;
      break;
    }
  }

  // Strictly extract last 4 digits only; discard full account numbers immediately
  let accountLast4 = null;
  const acctMatch = combined.match(
    /(?:account\s*(?:no|number|#)|a\/c\s*(?:no)?|acct)[^\S\r\n]*[:\-]?[^\S\r\n]*[X*\d\-]{0,16}(\d{4})\b/i
  );
  if (acctMatch?.[1]) {
    accountLast4 = acctMatch[1];
  }

  return { bankName, accountLast4 };
}

function parseCsvMatrix(text) {
  // Choose delimiter based on header/sample lines
  const sampleLines = text.split(/\r?\n/).slice(0, 15).join("\n");
  const commaCnt = (sampleLines.match(/,/g) || []).length;
  const semiCnt = (sampleLines.match(/;/g) || []).length;
  const tabCnt = (sampleLines.match(/\t/g) || []).length;
  const delimiter = tabCnt > commaCnt && tabCnt >= semiCnt ? "\t" : semiCnt > commaCnt ? ";" : ",";

  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      cell = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(cell.trim());
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== "")) rows.push(row);

  return rows;
}

function locateHeaderRow(matrix = []) {
  const limit = Math.min(matrix.length, 35);
  for (let i = 0; i < limit; i++) {
    const cells = matrix[i].map((c) => sanitizeCellText(c).toLowerCase());
    if (cells.length < 3) continue;
    const hasDateCol = cells.some((c) => /\b(txn\s*date|transaction\s*date|tran\s*date|posting\s*date|value\s*date|date)\b/.test(c));
    const hasDescOrAmt = cells.some((c) =>
      /\b(narration|description|particulars|remarks|details|withdrawal|debit|deposit|credit|amount)\b/.test(c)
    );
    if (hasDateCol && hasDescOrAmt) {
      return i;
    }
  }
  return -1;
}

function buildColumnMap(headerRow = []) {
  const cols = headerRow.map((h) => sanitizeCellText(h).toLowerCase());
  const findIdx = (patterns) => {
    for (const pat of patterns) {
      const idx = cols.findIndex((c) => pat.test(c));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  return {
    txDate: findIdx([/\b(txn|transaction|tran|posting)\s*date\b/, /^date$/i, /\bdate\b/]),
    valueDate: findIdx([/\bvalue\s*(?:dt|date)\b/]),
    narration: findIdx([/\b(narration|particulars|description|transaction\s*details|remarks|details)\b/]),
    reference: findIdx([/\b(chq\.?\/?ref\.?\s*no|ref(?:erence)?\s*(?:no|number|id)?|utr|rrn|tran\s*id|txn\s*id)\b/]),
    mode: findIdx([/\b(mode|channel|payment\s*mode)\b/]),
    debit: findIdx([/\b(withdrawal|debit\s*amt|debit\s*amount|paid\s*out)\b/, /^debit$/i, /^dr$/i]),
    credit: findIdx([/\b(deposit|credit\s*amt|credit\s*amount|paid\s*in)\b/, /^credit$/i, /^cr$/i]),
    amount: findIdx([/^amount$/i, /\b(txn\s*amount|transaction\s*amount|amt)\b/]),
    type: findIdx([/\b(dr\s*\/?\s*cr|cr\s*\/?\s*dr|txn\s*type|transaction\s*type)\b/, /^type$/i]),
    balance: findIdx([/\b(closing\s*balance|balance)\b/]),
  };
}

function extractRowsFromMatrix(matrix = []) {
  const warnings = [];
  const headerIdx = locateHeaderRow(matrix);
  if (headerIdx === -1) {
    warnings.push("Could not detect standard statement header row automatically; no rows extracted.");
    return { rows: [], warnings, metaLines: matrix.slice(0, 15).map((r) => r.join(" ")) };
  }

  const colMap = buildColumnMap(matrix[headerIdx]);
  const metaLines = matrix.slice(0, headerIdx + 1).map((r) => r.join(" "));
  const extracted = [];

  for (let i = headerIdx + 1; i < matrix.length; i++) {
    if (extracted.length >= MAX_STATEMENT_ROWS) {
      warnings.push(`Statement truncated at ${MAX_STATEMENT_ROWS} transactions per upload for safety.`);
      break;
    }
    const rawRow = matrix[i];
    if (!Array.isArray(rawRow) || rawRow.every((c) => !String(c || "").trim())) continue;

    const txDateRaw = colMap.txDate >= 0 ? rawRow[colMap.txDate] : "";
    const valDateRaw = colMap.valueDate >= 0 ? rawRow[colMap.valueDate] : "";
    const parsedTxDate = parseStatementDate(txDateRaw) || parseStatementDate(valDateRaw);
    if (!parsedTxDate) continue; // skip opening/closing summary or footer rows cleanly

    const parsedValDate = parseStatementDate(valDateRaw) || parsedTxDate;
    const narrationRaw = colMap.narration >= 0 ? sanitizeCellText(rawRow[colMap.narration]) : "";
    const refRaw = colMap.reference >= 0 ? sanitizeCellText(rawRow[colMap.reference]) : "";
    const modeRaw = colMap.mode >= 0 ? sanitizeCellText(rawRow[colMap.mode]) : "";

    if (/^(?:opening|closing|brought\s+forward|carried\s+forward)\s+balance$/i.test(narrationRaw)) {
      continue;
    }

    let amount = null;
    let type = null;
    const rowWarnings = [];

    const debitAmt = colMap.debit >= 0 ? normalizeStatementAmount(rawRow[colMap.debit]) : null;
    const creditAmt = colMap.credit >= 0 ? normalizeStatementAmount(rawRow[colMap.credit]) : null;

    if (debitAmt && !creditAmt) {
      amount = debitAmt;
      type = "DEBIT";
    } else if (creditAmt && !debitAmt) {
      amount = creditAmt;
      type = "CREDIT";
    } else if (colMap.amount >= 0) {
      const rawAmtStr = String(rawRow[colMap.amount] || "").trim();
      amount = normalizeStatementAmount(rawRow[colMap.amount]);
      const typeCell = colMap.type >= 0 ? String(rawRow[colMap.type] || "").trim().toUpperCase() : "";
      if (/^(CR|CREDIT)$/i.test(typeCell) || /\bCR\b/i.test(rawAmtStr) || /^\+/.test(rawAmtStr)) {
        type = "CREDIT";
      } else if (/^(DR|DEBIT)$/i.test(typeCell) || /\bDR\b/i.test(rawAmtStr) || /^-|\(.+\)/.test(rawAmtStr)) {
        type = "DEBIT";
      } else {
        type = /\b(credit|credited|refund|reversal|salary)\b/i.test(narrationRaw) ? "CREDIT" : "DEBIT";
        rowWarnings.push("Transaction direction inferred; please verify Debit/Credit.");
      }
    }

    if (!amount || amount <= 0) continue;

    extracted.push({
      rowNumber: i + 1,
      txnId: refRaw || `STMT-ROW-${i + 1}-${parsedTxDate}`,
      mode: modeRaw || null,
      type,
      amount,
      currency: "INR",
      transactionDate: parsedTxDate,
      valueDate: parsedValDate,
      reference: refRaw || null,
      narration: narrationRaw || "",
      rowWarnings,
    });
  }

  return { rows: extracted, warnings, metaLines };
}

function parsePdfStatementText(rawText = "") {
  const warnings = [];
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  if (lines.length === 0) {
    warnings.push("No selectable text found in PDF. Scanned image-only PDFs are not supported without OCR.");
    return { rows: [], warnings, metaLines: [] };
  }

  const dateLineStartRe = /^(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2}|\d{1,2}[\s\-]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,\-]+\d{2,4})\s+(.+)$/i;
  const blocks = [];
  let current = null;

  for (const line of lines) {
    if (/^(?:page\s+\d+|statement\s+summary|opening\s+balance|closing\s+balance|end\s+of\s+statement)/i.test(line)) {
      if (current) {
        blocks.push(current);
        current = null;
      }
      continue;
    }
    const m = line.match(dateLineStartRe);
    if (m) {
      if (current) blocks.push(current);
      current = { dateStr: m[1], rest: m[2] };
    } else if (current && blocks.length < MAX_STATEMENT_ROWS) {
      // Stop appending if line looks like another footer/header
      if (!/^(?:date\s+narration|txn\s+date|particulars\s+)/i.test(line)) {
        current.rest = `${current.rest} ${line}`.slice(0, 600);
      }
    }
  }
  if (current) blocks.push(current);

  const rows = [];
  for (let idx = 0; idx < blocks.length; idx++) {
    if (rows.length >= MAX_STATEMENT_ROWS) {
      warnings.push(`PDF statement truncated at ${MAX_STATEMENT_ROWS} rows for safety.`);
      break;
    }
    const block = blocks[idx];
    const txDate = parseStatementDate(block.dateStr);
    if (!txDate) continue;

    let body = block.rest;
    let valueDate = txDate;
    const secondDate = body.match(/^(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2})\s+(.+)$/);
    if (secondDate) {
      const maybeVal = parseStatementDate(secondDate[1]);
      if (maybeVal) {
        valueDate = maybeVal;
        body = secondDate[2];
      }
    }

    // Parse trailing monetary numbers (e.g. amount [optional running balance]) + optional DR/CR tag
    const trailMatch = body.match(
      /^(.+?)\s+(?:INR|Rs\.?|₹)?\s*([0-9]{1,3}(?:,[0-9]{2,3})*\.[0-9]{2}|[0-9]+\.[0-9]{2})\s*(DR|CR|DEBIT|CREDIT)?(?:\s+(?:INR|Rs\.?|₹)?\s*([0-9]{1,3}(?:,[0-9]{2,3})*\.[0-9]{2}|[0-9]+\.[0-9]{2})\s*(DR|CR)?)?$/i
    );
    if (!trailMatch) continue;

    const narrationPart = sanitizeCellText(trailMatch[1]);
    const amount = normalizeStatementAmount(trailMatch[2]);
    if (!amount || !narrationPart) continue;

    const dirToken = (trailMatch[3] || "").toUpperCase();
    const rowWarnings = [];
    let type = "DEBIT";
    if (dirToken === "CR" || dirToken === "CREDIT" || /(?:^|\/|\s)(?:CR|CREDIT|REFUND|REVERSAL)(?:\/|\s|$)/i.test(narrationPart)) {
      type = "CREDIT";
    } else if (dirToken === "DR" || dirToken === "DEBIT" || /(?:^|\/|\s)(?:DR|DEBIT)(?:\/|\s|$)/i.test(narrationPart)) {
      type = "DEBIT";
    } else {
      rowWarnings.push("Direction inferred from PDF text; please confirm Debit/Credit.");
    }

    const refTok = narrationPart.match(/\b((?:UTR|RRN|REF)[:\-\s]*[A-Z0-9]{8,20}|\d{10,16})\b/i);
    rows.push({
      rowNumber: idx + 1,
      txnId: `PDF-ROW-${idx + 1}-${txDate}`,
      mode: null,
      type,
      amount,
      currency: "INR",
      transactionDate: txDate,
      valueDate,
      reference: refTok?.[1] || null,
      narration: narrationPart,
      rowWarnings,
    });
  }

  return { rows, warnings, metaLines: lines.slice(0, 20) };
}

async function parseBankStatementUpload({ file, userId, accountId }) {
  const format = validateStatementFile(file);
  const fileHash = crypto.createHash("sha256").update(file.buffer).digest("hex");
  const warnings = [];
  let rawParsed = { rows: [], warnings: [], metaLines: [] };

  if (format === "csv") {
    const csvText = file.buffer.toString("utf8").replace(/^\uFEFF/, "");
    const matrix = parseCsvMatrix(csvText);
    rawParsed = extractRowsFromMatrix(matrix);
  } else if (format === "xls" || format === "xlsx") {
    let workbook;
    try {
      workbook = XLSX.read(file.buffer, {
        type: "buffer",
        cellDates: true,
        raw: false,
        cellFormula: false,
        cellHTML: false,
        cellStyles: false,
        bookVBA: false,
        sheetRows: MAX_STATEMENT_ROWS + 50,
      });
    } catch {
      throw new Error(`Unable to read .${format} spreadsheet. Ensure the file is not corrupted or password-protected.`);
    }
    const sheetNames = Array.isArray(workbook?.SheetNames) ? workbook.SheetNames.slice(0, 10) : [];
    if (!sheetNames.length) {
      throw new Error("Uploaded Excel statement contains no readable worksheets.");
    }
    let bestResult = null;
    for (const sName of sheetNames) {
      const sheet = workbook.Sheets[sName];
      const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" });
      const res = extractRowsFromMatrix(matrix);
      if (!bestResult || res.rows.length > bestResult.rows.length) {
        bestResult = res;
      }
    }
    rawParsed = bestResult || { rows: [], warnings: ["No statement rows found in workbook."], metaLines: [] };
  } else if (format === "pdf") {
    let parser = null;
    try {
      parser = new PDFParse({ data: file.buffer });
      const pdfRes = await parser.getText();
      const pageCount = Number(pdfRes?.total || pdfRes?.pages?.length || 1);
      if (pageCount > MAX_PDF_PAGES) {
        throw new Error(`PDF statement has ${pageCount} pages, exceeding the ${MAX_PDF_PAGES}-page safety limit.`);
      }
      const cleanText = String(pdfRes?.text || "").replace(/--\s*\d+\s+of\s+\d+\s*--/gi, "").trim();
      rawParsed = parsePdfStatementText(cleanText);
    } catch (pdfErr) {
      if (/password/i.test(String(pdfErr?.name || "") + pdfErr?.message)) {
        throw new Error("Password-protected PDF statements are not supported. Export an unprotected PDF, CSV, or Excel file.");
      }
      if (/exceeding the \d+-page/i.test(pdfErr.message)) throw pdfErr;
      throw new Error("Unable to parse PDF bank statement. Ensure the file is a valid digital PDF.");
    } finally {
      if (parser && typeof parser.destroy === "function") {
        try {
          await parser.destroy();
        } catch {}
      }
    }
  }

  warnings.push(...(rawParsed.warnings || []));
  const { bankName, accountLast4 } = extractSafeAccountMetadata(rawParsed.metaLines, file.originalname);

  const previewRows = [];
  for (let idx = 0; idx < rawParsed.rows.length; idx++) {
    const raw = rawParsed.rows[idx];
    const normalized = mapRebitDepositTransaction(
      {
        accountId: accountId || 1,
        txnId: raw.txnId,
        mode: raw.mode,
        type: raw.type,
        amount: raw.amount,
        currency: raw.currency,
        valueDate: raw.valueDate,
        transactionDate: raw.transactionDate,
        reference: raw.reference,
        narration: raw.narration,
      },
      {
        userId,
        environment: "statement",
        sourceOverride: "BANK_STATEMENT",
      }
    );
    if (!normalized) continue;

    const rowWarnings = [...(raw.rowWarnings || [])];
    if (normalized.merchantNeedsReview) {
      rowWarnings.push("Ambiguous or missing merchant details — verify before importing.");
    }
    if (!raw.reference && normalized.paymentRail === "UPI") {
      rowWarnings.push("No explicit UTR/RRN found; row reference masked from statement ID.");
    }

    previewRows.push({
      previewId: `row_${idx + 1}`,
      rowNumber: raw.rowNumber,
      included: true,
      merchant: normalized.merchant,
      merchantNeedsReview: normalized.merchantNeedsReview,
      extractionConfidence: normalized.extractionConfidence,
      amount: normalized.amount,
      currency: normalized.currency,
      transactionDate: normalized.transactionDate,
      valueDate: raw.valueDate || normalized.transactionDate,
      direction: normalized.direction,
      category: normalized.category,
      paymentRail: normalized.paymentRail,
      paymentStatus: normalized.paymentStatus,
      upiReference: normalized.upiReference || (raw.reference ? maskUpiReference(raw.reference) : null),
      upiVpa: normalized.upiVpa,
      narrationSummary: normalized.narrationSummary,
      // Keep sanitized ReBIT fields to re-run normalizeBankTransaction strictly at confirmation time
      rawTxnForCommit: {
        txnId: normalized.externalTransactionId,
        mode: raw.mode || normalized.paymentRail,
        type: raw.type,
        amount: raw.amount,
        currency: raw.currency,
        transactionDate: normalized.transactionDate,
        valueDate: raw.valueDate || normalized.transactionDate,
        reference: raw.reference || null,
        narration: raw.narration || "",
      },
      warnings: rowWarnings,
    });
  }

  if (previewRows.length === 0) {
    warnings.push("No valid debit or credit transactions could be parsed from this statement.");
  }

  return {
    fileFormat: format,
    fileHash,
    bankName,
    accountLast4,
    totalParsed: previewRows.length,
    warnings: [...new Set(warnings)],
    previewRows,
  };
}

module.exports = {
  MAX_STATEMENT_SIZE,
  MAX_PDF_PAGES,
  MAX_STATEMENT_ROWS,
  validateStatementFile,
  detectStatementFormat,
  parseCsvMatrix,
  parsePdfStatementText,
  parseStatementDate,
  normalizeStatementAmount,
  extractSafeAccountMetadata,
  parseBankStatementUpload,
};
