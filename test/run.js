'use strict';
// Plain Node tests. Run with: npm test

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saakshi-test-'));
let fileCount = 0;
const tempFile = () => path.join(tempDir, `file-${(fileCount += 1)}.json`);
const TODAY = '2026-11-20';

module.exports = { test, tempDir, tempFile, TODAY };

require('./ledger.test');
for (const file of ['language.test', 'app.test']) {
  if (fs.existsSync(path.join(__dirname, `${file}.js`))) require(`./${file}`);
}

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ok    ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  FAIL  ${name}\n        ${error.stack.split('\n').slice(0, 14).join('\n        ')}`);
    }
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
  console.log(`\n${tests.length - failed} passed, ${failed} failed`);
  assert.ok(tests.length > 0);
  process.exit(failed ? 1 : 0);
})();
