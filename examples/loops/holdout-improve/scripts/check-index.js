'use strict';

const fs = require('fs');
const path = require('path');

const indexPath = path.join('holdout', 'public', 'index.json');
const data = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
const cases = Array.isArray(data.cases) ? data.cases : [];
if (cases.length < 2) {
  console.error('need at least 2 cases');
  process.exit(1);
}
const controls = cases.filter((c) => c.control).length;
if (controls < 1) {
  console.error('need at least 1 control case');
  process.exit(1);
}
process.stdout.write(JSON.stringify({ ok: true, cases: cases.length, controls }) + '\n');