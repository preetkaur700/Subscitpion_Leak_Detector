const fs = require('fs');
const path = require('path');

const docDir = path.join(__dirname, '..', 'documentation');
if (!fs.existsSync(docDir)) {
  fs.mkdirSync(docDir, { recursive: true });
}

console.log('Compiling Master Project Documentation Markdown...');

const meta = require('./doc_generator/metadata_and_intro');
const arch = require('./doc_generator/architecture_deep_dive');
const engines = require('./doc_generator/core_engines_deep_dive');
const api = require('./doc_generator/api_reference');
const security = require('./doc_generator/security_testing_future');
const codeWorkflows = require('./doc_generator/code_and_workflows');
const questions = require('./doc_generator/interview_questions');

const sections = [
  meta, 
  arch,
  engines,
  api,
  security,
  codeWorkflows,
  questions
];

const fullMarkdown = sections.join('\n\n---\n\n');

const outputPath = path.join(docDir, 'SubSense_AI_Complete_Project_Documentation.md');
fs.writeFileSync(outputPath, fullMarkdown, 'utf8');

console.log(`Successfully compiled master documentation!`);
console.log(`Output: ${outputPath}`);
console.log(`Total Length: ${fullMarkdown.length} characters`);
