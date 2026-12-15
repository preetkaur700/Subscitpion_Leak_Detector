const fs = require("fs");
const path = require("path");
const { jsPDF } = require("./frontend/node_modules/jspdf");
const autoTable = require("./frontend/node_modules/jspdf-autotable").default || require("./frontend/node_modules/jspdf-autotable");

const root = __dirname;
const sourcePath = path.join(root, "SUBSENSE_AI_AUDIT_REPORT_2026-12-15.md");
const outputPath = path.join(root, "SUBSENSE_AI_AUDIT_REPORT_2026-12-15.pdf");
const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
const pageW = 210;
const margin = 15;
const contentW = pageW - margin * 2;
const colors = {
  navy: [32, 28, 68],
  purple: [111, 76, 190],
  lavender: [237, 232, 250],
  ink: [42, 43, 54],
  muted: [100, 102, 118],
  rule: [222, 219, 232],
  light: [249, 248, 252],
};

const regularFontPath = "C:\\Windows\\Fonts\\arial.ttf";
const boldFontPath = "C:\\Windows\\Fonts\\arialbd.ttf";
if (fs.existsSync(regularFontPath) && fs.existsSync(boldFontPath)) {
  doc.addFileToVFS("AuditArial.ttf", fs.readFileSync(regularFontPath).toString("base64"));
  doc.addFont("AuditArial.ttf", "AuditArial", "normal");
  doc.addFileToVFS("AuditArial-Bold.ttf", fs.readFileSync(boldFontPath).toString("base64"));
  doc.addFont("AuditArial-Bold.ttf", "AuditArial", "bold");
}
const font = fs.existsSync(regularFontPath) ? "AuditArial" : "helvetica";

function cleanInline(value) {
  return String(value)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/\*(.*?)\*/g, "$1")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/\\\|/g, "|")
    .trim();
}

let y = 22;
function newPage() {
  doc.addPage();
  y = 21;
}
function ensureSpace(height) {
  if (y + height > 276) newPage();
}
function drawTextBlock(text, { size = 9, color = colors.ink, indent = 0, leading = 4.35, fontStyle = "normal", after = 3 } = {}) {
  const plain = cleanInline(text);
  if (!plain) return;
  doc.setFont(font, fontStyle);
  doc.setFontSize(size);
  doc.setTextColor(...color);
  const lines = doc.splitTextToSize(plain, contentW - indent);
  ensureSpace(lines.length * leading + after);
  doc.text(lines, margin + indent, y, { baseline: "top" });
  y += lines.length * leading + after;
}

function drawSectionTitle(title, level) {
  const size = level === 2 ? 16 : level === 3 ? 12 : 10;
  const topGap = level === 2 ? 8 : 5;
  ensureSpace(size * 0.55 + topGap + 7);
  y += topGap;
  if (level === 2) {
    doc.setFillColor(...colors.purple);
    doc.roundedRect(margin, y, 2, 8, 0.8, 0.8, "F");
    doc.setTextColor(...colors.navy);
  } else {
    doc.setTextColor(...(level === 3 ? colors.purple : colors.ink));
  }
  doc.setFont(font, "bold");
  doc.setFontSize(size);
  doc.text(cleanInline(title), margin + (level === 2 ? 6 : 0), y, { baseline: "top" });
  y += level === 2 ? 11 : level === 3 ? 8 : 7;
}

function drawTable(rows) {
  const filtered = rows.filter((row, index) => !(index === 1 && row.every((cell) => /^:?-{2,}:?$/.test(cell.trim()))));
  if (!filtered.length) return;
  const head = filtered[0].map(cleanInline);
  const body = filtered.slice(1).map((row) => row.map(cleanInline));
  ensureSpace(15);
  autoTable(doc, {
    head: [head],
    body,
    startY: y,
    margin: { left: margin, right: margin },
    theme: "grid",
    styles: {
      font,
      fontSize: 7.3,
      cellPadding: 2,
      overflow: "linebreak",
      textColor: colors.ink,
      lineColor: colors.rule,
      lineWidth: 0.15,
      valign: "top",
    },
    headStyles: { fillColor: colors.navy, textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: colors.light },
    rowPageBreak: "avoid",
  });
  y = doc.lastAutoTable.finalY + 5;
}

function drawArchitectureDiagram() {
  if (y > 190) newPage();
  y += 2;
  const startY = y;
  const box = (x, yy, w, h, text, fill = colors.lavender) => {
    doc.setFillColor(...fill);
    doc.setDrawColor(...colors.rule);
    doc.roundedRect(x, yy, w, h, 2, 2, "FD");
    doc.setFont(font, "bold");
    doc.setFontSize(7.4);
    doc.setTextColor(...colors.navy);
    const lines = doc.splitTextToSize(text, w - 4);
    doc.text(lines, x + w / 2, yy + h / 2, { align: "center", baseline: "middle" });
  };
  const arrow = (x1, yy, x2) => {
    doc.setDrawColor(...colors.purple);
    doc.setLineWidth(0.45);
    doc.line(x1, yy, x2, yy);
    const dir = x2 > x1 ? 1 : -1;
    doc.line(x2, yy, x2 - dir * 1.7, yy - 1.1);
    doc.line(x2, yy, x2 - dir * 1.7, yy + 1.1);
  };

  box(18, startY, 37, 12, "User", [255, 255, 255]);
  box(82, startY, 48, 12, "React / Vite", colors.lavender);
  box(155, startY, 39, 12, "Express API", colors.lavender);
  arrow(56, startY + 6, 80);
  arrow(131, startY + 6, 153);

  const labels = ["Gmail", "Bank statement", "SMS", "Receipt", "Manual"];
  const bx = 16;
  const gap = 2.5;
  const bw = (contentW - gap * (labels.length - 1)) / labels.length;
  labels.forEach((label, i) => box(bx + i * (bw + gap), startY + 25, bw, 14, label, [255, 255, 255]));
  box(61, startY + 52, 88, 15, "Normalize → match → classify", [237, 232, 250]);
  labels.forEach((_, i) => {
    const cx = bx + i * (bw + gap) + bw / 2;
    doc.setDrawColor(...colors.purple);
    doc.line(cx, startY + 39, 105, startY + 51);
  });
  box(17, startY + 82, 49, 14, "payments", [255, 255, 255]);
  box(80, startY + 82, 50, 14, "subscriptions", [255, 255, 255]);
  box(144, startY + 82, 50, 14, "bank_transactions", [255, 255, 255]);
  [41.5, 105, 169].forEach((cx) => {
    doc.setDrawColor(...colors.purple);
    doc.line(105, startY + 67, cx, startY + 81);
  });
  y = startY + 103;
  drawTextBlock("Evidence stays source-aware. Bank statement entries remain in the separate bank ledger; they are not copied into payments.", { size: 8, color: colors.muted, after: 5 });
}

function drawRelationshipsDiagram(mermaid) {
  const relations = [...mermaid.matchAll(/^\s*([A-Za-z0-9_]+)\s+[^\s]+\s+([A-Za-z0-9_]+)\s*:/gm)]
    .map((m) => [m[1], m[2], cleanInline(m[0].split(":").slice(1).join(":"))]);
  if (!relations.length) return;
  drawTextBlock("Logical ownership and foreign-key paths (payment/subscription reconciliation is application-level):", { size: 8.5, color: colors.muted });
  drawTable([["Parent", "Child", "Relationship"], ...relations]);
}

function drawCover() {
  doc.setFillColor(...colors.navy);
  doc.rect(0, 0, pageW, 67, "F");
  doc.setFillColor(...colors.purple);
  doc.rect(0, 67, pageW, 2, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont(font, "bold");
  doc.setFontSize(25);
  doc.text("SUBSENSE AI", margin, 25);
  doc.setFont(font, "normal");
  doc.setFontSize(13);
  doc.text("Project Audit & Technical Report", margin, 36);
  doc.setFontSize(9);
  doc.setTextColor(221, 216, 239);
  doc.text("Repository implementation review • 15 December 2026", margin, 46);
  doc.text("Architecture · Detection · Database · Security · Verification", margin, 54);

  y = 84;
  drawSectionTitle("Audit status", 2);
  drawTextBlock("Feature-rich application in active development. Core ingestion and detection capabilities are present; this audit does not certify production readiness.", { size: 11, color: colors.ink, leading: 5.4, after: 7 });
  drawTable([
    ["Area", "Observed result"],
    ["Phase 1 detection regressions", "16 passed / 0 failed"],
    ["Database safety tests", "6 passed / 0 failed"],
    ["Phase 2 MySQL persistence", "Not run in this environment; test-only variables unavailable"],
    ["Frontend production build", "Succeeded; Vite reports a large JS chunk"],
    ["Production access", "No production DB, credentials or records accessed"],
  ]);
  drawTextBlock("Prepared from source and schema review. Live Gmail, AA/FIU and other provider services were not called.", { size: 8.5, color: colors.muted, after: 2 });
  newPage();
}

function renderMarkdown(markdown) {
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r?\n/);
  let inFence = false;
  let fenceType = "";
  let fenceLines = [];
  let tableLines = [];
  let skippedInitialTitle = false;

  const flushTable = () => {
    if (tableLines.length) {
      const rows = tableLines.map((line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim()));
      drawTable(rows);
      tableLines = [];
    }
  };
  const flushFence = () => {
    if (!fenceLines.length) return;
    if (fenceType.toLowerCase().includes("mermaid")) {
      if (fenceLines.some((line) => line.includes("flowchart"))) drawArchitectureDiagram();
      else drawRelationshipsDiagram(fenceLines.join("\n"));
    } else {
      drawTextBlock(fenceLines.join(" "), { size: 7.5, color: colors.muted, indent: 4, leading: 3.5 });
    }
    fenceLines = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line.startsWith("```")) {
      flushTable();
      if (!inFence) {
        inFence = true;
        fenceType = line.slice(3).trim();
        fenceLines = [];
      } else {
        inFence = false;
        flushFence();
      }
      continue;
    }
    if (inFence) {
      fenceLines.push(line);
      continue;
    }
    if (line.trim().startsWith("|") && line.trim().endsWith("|")) {
      tableLines.push(line.trim());
      continue;
    }
    flushTable();
    if (!line.trim() || /^\s*---+\s*$/.test(line)) continue;

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      if (!skippedInitialTitle && heading[1].length === 1) {
        skippedInitialTitle = true;
        continue;
      }
      drawSectionTitle(heading[2], heading[1].length);
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      drawTextBlock(`• ${bullet[1]}`, { size: 8.6, indent: 4, leading: 4.2, after: 1.3 });
      continue;
    }
    const numbered = line.match(/^\s*(\d+)\.\s+(.*)$/);
    if (numbered) {
      drawTextBlock(`${numbered[1]}. ${numbered[2]}`, { size: 8.6, indent: 2, leading: 4.2, after: 1.3 });
      continue;
    }
    if (line.startsWith(">")) {
      drawTextBlock(line.replace(/^>\s?/, ""), { size: 8.5, indent: 5, color: colors.muted, after: 3 });
      continue;
    }
    drawTextBlock(line, { size: 8.6, leading: 4.25, after: 3 });
  }
  flushTable();
  if (inFence) flushFence();
}

function addPageNumbers() {
  const count = doc.getNumberOfPages();
  for (let page = 1; page <= count; page++) {
    doc.setPage(page);
    if (page > 1) {
      doc.setDrawColor(...colors.rule);
      doc.line(margin, 12, pageW - margin, 12);
      doc.setFont(font, "normal");
      doc.setFontSize(7.3);
      doc.setTextColor(...colors.muted);
      doc.text("SUBSENSE AI  |  PROJECT AUDIT", margin, 9);
    }
    doc.setDrawColor(...colors.rule);
    doc.line(margin, 284, pageW - margin, 284);
    doc.setFont(font, "normal");
    doc.setFontSize(7.3);
    doc.setTextColor(...colors.muted);
    doc.text("15 December 2026", margin, 289);
    doc.text(`${page} / ${count}`, pageW - margin, 289, { align: "right" });
  }
}

const markdown = fs.readFileSync(sourcePath, "utf8");
drawCover();
renderMarkdown(markdown);
addPageNumbers();
fs.writeFileSync(outputPath, Buffer.from(doc.output("arraybuffer")));
console.log(`Generated ${path.basename(outputPath)} (${doc.getNumberOfPages()} pages).`);
