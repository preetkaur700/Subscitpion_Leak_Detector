const fs = require('fs');
const path = require('path');
const { jsPDF } = require('../frontend/node_modules/jspdf');
const autoTable = require('../frontend/node_modules/jspdf-autotable').default || require('../frontend/node_modules/jspdf-autotable');

const docDir = path.join(__dirname, '..', 'documentation');
if (!fs.existsSync(docDir)) {
  fs.mkdirSync(docDir, { recursive: true });
}

const rawText = require('./doc_generator/interview_questions');

const doc = new jsPDF({
  orientation: 'portrait',
  unit: 'mm',
  format: 'a4',
});

// Palette
const NAVY = [15, 23, 42];          // #0f172a
const INDIGO = [99, 102, 241];      // #6366f1
const PURPLE = [124, 58, 237];      // #7c3aed
const GREEN = [16, 185, 129];       // #10b981
const AMBER = [217, 119, 6];        // #d97706
const GRAY_BG = [248, 250, 252];    // #f8fafc
const GRAY_BORDER = [226, 232, 240];// #e2e8f0
const TEXT_DARK = [30, 41, 59];     // #1e293b
const TEXT_MUTED = [100, 116, 139]; // #64748b
const CARD_BG = [255, 255, 255];

let currentY = 20;

function checkPage(needed = 20) {
  if (currentY + needed > 275) {
    doc.addPage();
    currentY = 20;
    return true;
  }
  return false;
}

// ============================================================================
// PAGE 1: COVER PAGE
// ============================================================================
doc.setFillColor(...NAVY);
doc.rect(0, 0, 210, 95, 'F');
doc.setFillColor(...INDIGO);
doc.rect(0, 95, 210, 3, 'F');

doc.setFont('helvetica', 'bold');
doc.setFontSize(26);
doc.setTextColor(255, 255, 255);
doc.text('SUBSENSE AI', 14, 30);

doc.setFont('helvetica', 'normal');
doc.setFontSize(12);
doc.setTextColor(199, 210, 254);
doc.text('Placement Interview Master Question Bank (115 Questions)', 14, 40);

doc.setFont('helvetica', 'bold');
doc.setFontSize(14);
doc.setTextColor(255, 255, 255);
doc.text('TECHNICAL INTERVIEW CRACKING GUIDE & REPO-GROUNDED Q&A', 14, 56);

doc.setFont('helvetica', 'normal');
doc.setFontSize(8.5);
doc.setTextColor(148, 163, 184);
doc.text('Target Roles: Full-Stack Engineer | Backend Developer | Frontend React Specialist | Software Engineer', 14, 65);
doc.text('Format: Simple Answer + Deep Technical Explanation + Code Reference + Follow-Up Defense', 14, 72);
doc.text('Coverage: React 18, ES6+, Node.js, Express, MySQL 8, OAuth 2.0, JWT, Gemini AI, System Design', 14, 79);
doc.text('Placement Season: 2026 - 2027 | Verified Against SubSense AI Live Repository', 14, 86);

currentY = 106;

// Overview Callout
doc.setFillColor(...GRAY_BG);
doc.setDrawColor(...INDIGO);
doc.setLineWidth(0.4);
doc.roundedRect(14, currentY, 182, 34, 1.5, 1.5, 'FD');

doc.setFont('helvetica', 'bold');
doc.setFontSize(8.5);
doc.setTextColor(...INDIGO);
doc.text('ABOUT THIS PLACEMENT GUIDE', 18, currentY + 6.5);

doc.setFont('helvetica', 'normal');
doc.setFontSize(7.5);
doc.setTextColor(...TEXT_DARK);
const guideIntro = 
  'This document is designed to help you ace software engineering interviews by providing 115 rigorously structured questions grounded directly in the SubSense AI codebase. Rather than giving generic textbook definitions, every single question provides the exact file, class, method, or architectural decision from your real project. When an interviewer asks "Explain your project" or "How does your refresh token mechanism work?", you will be able to answer with authoritative depth and reference real implementation files.';
const splitIntro = doc.splitTextToSize(guideIntro, 174);
doc.text(splitIntro, 18, currentY + 11.5);

currentY += 40;

// Category Grid Summary Cards
const catsSummary = [
  { cat: 'Cat A: Project Overview', count: '10 Qs', topic: 'Architecture, Problem, Ingestion, Leak Score' },
  { cat: 'Cat B: React & Frontend', count: '12 Qs', topic: 'V-DOM, Hooks, Context, Render Optimizations' },
  { cat: 'Cat C: JavaScript & Async', count: '10 Qs', topic: 'Event Loop, Promises, Closures, Prototypes' },
  { cat: 'Cat D: Node.js Core', count: '10 Qs', topic: 'Libuv, Streams, Clustering, Worker Threads' },
  { cat: 'Cat E: Express & Middleware', count: '10 Qs', topic: 'Pipeline, Error Handlers, Rate Limiters, CORS' },
  { cat: 'Cat F: REST API Design', count: '10 Qs', topic: 'Idempotency, Status Codes, Caching, Pagination' },
  { cat: 'Cat G: MySQL & DBMS', count: '10 Qs', topic: 'Indexes, ACID, BCNF Normalization, Deadlocks' },
  { cat: 'Cat H: Auth & Security', count: '12 Qs', topic: 'JWT Rotation, HttpOnly, AES-256-GCM, OWASP' },
  { cat: 'Cat I: Gmail API & OAuth', count: '10 Qs', topic: 'Consent, Pub/Sub, HistoryID, Rate Limits' },
  { cat: 'Cat J: AI & Prompt Eng.', count: '10 Qs', topic: 'Gemini 2.5 Flash, Structured JSON, Fallback' },
  { cat: 'Cat K: System Design', count: '11 Qs', topic: 'Scale, Concurrency, Zero-Downtime, Monitoring' }
];

const catCardW = 88;
const catCardH = 17.5;

catsSummary.forEach((c, idx) => {
  const col = idx % 2;
  const row = Math.floor(idx / 2);
  const x = 14 + col * (catCardW + 6);
  const y = currentY + row * (catCardH + 3.5);
  
  doc.setFillColor(...GRAY_BG);
  doc.setDrawColor(...GRAY_BORDER);
  doc.roundedRect(x, y, catCardW, catCardH, 1.2, 1.2, 'FD');
  
  doc.setFillColor(...INDIGO);
  doc.rect(x, y, 2.5, catCardH, 'F');
  
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.setTextColor(...NAVY);
  doc.text(c.cat, x + 5, y + 5.5);
  
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.setTextColor(...PURPLE);
  doc.text(c.count, x + catCardW - 4, y + 5.5, { align: 'right' });
  
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(...TEXT_MUTED);
  doc.text(c.topic, x + 5, y + 11.5);
});

// ============================================================================
// PARSE & RENDER QUESTIONS
// ============================================================================
console.log('Parsing and rendering questions...');

// Parse categories and questions
const rawCategories = rawText.split(/^## CATEGORY /m).slice(1);

rawCategories.forEach((catBlock, catIdx) => {
  doc.addPage();
  currentY = 20;
  
  const firstLineEnd = catBlock.indexOf('\n');
  const catTitle = 'CATEGORY ' + catBlock.slice(0, firstLineEnd).trim();
  const catBody = catBlock.slice(firstLineEnd).trim();
  
  // Category Banner
  doc.setFillColor(...NAVY);
  doc.roundedRect(14, currentY, 182, 12, 1.5, 1.5, 'F');
  doc.setFillColor(...INDIGO);
  doc.rect(14, currentY, 3.5, 12, 'F');
  
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(255, 255, 255);
  doc.text(catTitle, 21, currentY + 7.5);
  currentY += 17;
  
  // Split questions by "#### Q"
  const qBlocks = catBody.split(/^#### Q/m).slice(1);
  
  qBlocks.forEach((qBlock) => {
    const qLines = qBlock.trim().split('\n');
    const qHeader = 'Q' + qLines[0].trim();
    
    // Parse parts
    let simpleAns = '';
    let techAns = '';
    let projectEx = '';
    let followUp = '';
    
    let currentPart = null;
    
    for (let i = 1; i < qLines.length; i++) {
      const line = qLines[i].trim();
      if (line.startsWith('- **Simple Answer:**')) {
        currentPart = 'simple';
        simpleAns = line.replace('- **Simple Answer:**', '').trim();
      } else if (line.startsWith('- **Detailed Technical Explanation:**')) {
        currentPart = 'tech';
        techAns = line.replace('- **Detailed Technical Explanation:**', '').trim();
      } else if (line.startsWith('- **SubSense AI Example:**')) {
        currentPart = 'project';
        projectEx = line.replace('- **SubSense AI Example:**', '').trim();
      } else if (line.startsWith('- **Follow-Up Question:**')) {
        currentPart = 'followup';
        followUp = line.replace('- **Follow-Up Question:**', '').trim();
      } else if (line.length > 0) {
        if (currentPart === 'simple') simpleAns += ' ' + line;
        else if (currentPart === 'tech') techAns += ' ' + line;
        else if (currentPart === 'project') projectEx += ' ' + line;
        else if (currentPart === 'followup') followUp += ' ' + line;
      }
    }
    
    checkPage(30);
    
    // Render Question Header Bar
    doc.setFillColor(...GRAY_BG);
    doc.setDrawColor(...GRAY_BORDER);
    doc.setLineWidth(0.3);
    doc.rect(14, currentY, 182, 7.5, 'FD');
    doc.setFillColor(...INDIGO);
    doc.rect(14, currentY, 2.5, 7.5, 'F');
    
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(...NAVY);
    
    // Wrap question header if long
    const wrappedQHeader = doc.splitTextToSize(qHeader, 172);
    if (wrappedQHeader.length > 1) {
      doc.text(wrappedQHeader[0], 19, currentY + 5.2);
      currentY += 8.5;
      doc.text(wrappedQHeader.slice(1), 19, currentY + 3.5);
      currentY += (wrappedQHeader.length - 1) * 3.8 + 2;
    } else {
      doc.text(qHeader, 19, currentY + 5.2);
      currentY += 10.5;
    }
    
    // 1. Simple Answer
    if (simpleAns) {
      checkPage(12);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(...GREEN);
      doc.text('Simple Answer:', 16, currentY);
      
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.0);
      doc.setTextColor(...TEXT_DARK);
      const splitSimple = doc.splitTextToSize(simpleAns, 155);
      doc.text(splitSimple, 38, currentY);
      currentY += splitSimple.length * 3.3 + 3;
    }
    
    // 2. Technical Explanation
    if (techAns) {
      checkPage(15);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(...PURPLE);
      doc.text('Technical Depth:', 16, currentY);
      
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.0);
      doc.setTextColor(...TEXT_DARK);
      const splitTech = doc.splitTextToSize(techAns, 155);
      doc.text(splitTech, 38, currentY);
      currentY += splitTech.length * 3.3 + 3;
    }
    
    // 3. Project Example
    if (projectEx) {
      checkPage(12);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(...INDIGO);
      doc.text('SubSense AI:', 16, currentY);
      
      doc.setFont('courier', 'normal');
      doc.setFontSize(6.7);
      doc.setTextColor(30, 41, 59);
      const splitProj = doc.splitTextToSize(projectEx, 155);
      doc.text(splitProj, 38, currentY);
      currentY += splitProj.length * 3.1 + 3;
    }
    
    // 4. Follow-up Question
    if (followUp) {
      checkPage(12);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(...AMBER);
      doc.text('Follow-Up Q&A:', 16, currentY);
      
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(6.8);
      doc.setTextColor(71, 85, 105);
      const splitFollow = doc.splitTextToSize(followUp, 155);
      doc.text(splitFollow, 38, currentY);
      currentY += splitFollow.length * 3.2 + 3;
    }
    
    // Divider line between questions
    doc.setDrawColor(...GRAY_BORDER);
    doc.setLineWidth(0.2);
    doc.line(14, currentY, 196, currentY);
    currentY += 4.5;
  });
});

// ============================================================================
// FOOTERS AND RUNNING HEADERS (ALL PAGES)
// ============================================================================
console.log('Rendering running headers and footers...');
const pageCount = doc.internal.getNumberOfPages();
for (let i = 1; i <= pageCount; i++) {
  doc.setPage(i);
  
  if (i > 1) {
    // Running Header
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(...TEXT_MUTED);
    doc.text('SubSense AI · Placement Interview Master Question Bank (115 Questions)', 14, 10);
    doc.text('Placement Preparation Manual', 196, 10, { align: 'right' });
    doc.setDrawColor(...GRAY_BORDER);
    doc.setLineWidth(0.2);
    doc.line(14, 12, 196, 12);
  }
  
  // Running Footer
  doc.setDrawColor(...GRAY_BORDER);
  doc.setLineWidth(0.3);
  doc.line(14, 285, 196, 285);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(...TEXT_MUTED);
  doc.text('SubSense AI · Confidential Placement Preparation Material', 14, 290);
  doc.text(`Page ${i} of ${pageCount}`, 196, 290, { align: 'right' });
}

const outputPath = path.join(docDir, 'SubSense_AI_Placement_Interview_Questions.pdf');
doc.save(outputPath);

console.log('Successfully generated Placement Interview Questions PDF!');
console.log('Output Path:', outputPath);
console.log('Total Pages:', pageCount);
