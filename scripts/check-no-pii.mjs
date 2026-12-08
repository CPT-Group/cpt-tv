#!/usr/bin/env node
// Fails when a tracked file looks like a personal-data export. This repo is PUBLIC.
//
// A file fails when it holds 10 or more distinct e-mail addresses outside cptgroup.com, or any
// SSN-shaped value (ddd-dd-dddd). It prints the file, the counts and the rule, never the values.
//
// Why: this repo is public, so a personal-data export must never be committed. Data files belong in
// the git-ignored local_dev_private folder outside the repo (see README.md). scripts/check-data-guard.mjs
// blocks data file types outright; this guard catches personal data hidden in any other text file.
//
// usage: node scripts/check-no-pii.mjs          (scans every tracked file at HEAD)
//        node scripts/check-no-pii.mjs --self-test
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const EMAIL_THRESHOLD = 10;
const MAX_BYTES = 25 * 1024 * 1024;
const ALLOWED_DOMAIN = /(^|\.)cptgroup\.com$/i;
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const SSN = /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g;

// The content scan reads text. These file types are zipped or binary, so it cannot see inside them,
// and they are a common way personal data reaches a repo. A tracked file of these types fails outright.
const BLOCKED_EXTENSIONS = /\.(xlsx|xls|eps|ai)$/i;

export function inspect(text) {
  const outside = new Set();
  for (const m of text.matchAll(EMAIL)) {
    if (!ALLOWED_DOMAIN.test(m[1])) outside.add(m[0].toLowerCase());
  }
  const ssnShaped = (text.match(SSN) || []).length;
  return { outsideEmails: outside.size, ssnShaped, fails: outside.size >= EMAIL_THRESHOLD || ssnShaped > 0 };
}

function selfTest() {
  // Counts are literal on purpose: a test built from EMAIL_THRESHOLD would still pass if the threshold moved.
  const addresses = (n, domain) => Array.from({ length: n }, (_, i) => `person${i}@${domain}`).join('\n');
  const cases = [
    ['10 outside addresses', addresses(10, 'example.org'), true],
    ['9 outside addresses', addresses(9, 'example.org'), false],
    ['30 staff addresses', addresses(30, 'cptgroup.com'), false],
    ['30 staff subdomain addresses', addresses(30, 'mail.cptgroup.com'), false],
    ['10 look-alike suffix addresses', addresses(10, 'cptgroup.com.evil.org'), true],
    ['10 look-alike prefix addresses', addresses(10, 'notcptgroup.com'), true],
    // Built at runtime so this file does not trip its own SSN rule.
    ['SSN-shaped value', `id,ssn\n1,${['123', '45', '6789'].join('-')}\n`, true],
    ['ISO date is not SSN-shaped', 'released 2026-12-03 and 1234-56-7890', false],
  ];
  let bad = 0;
  for (const [name, text, expected] of cases) {
    const got = inspect(text).fails;
    console.log(`${got === expected ? 'ok  ' : 'FAIL'} ${name}: fails=${got}, expected ${expected}`);
    if (got !== expected) bad += 1;
  }
  for (const [file, expected] of [['data/export.xlsx', true], ['public/art/logo.EPS', true], ['docs/plan.md', false]]) {
    const got = BLOCKED_EXTENSIONS.test(file);
    console.log(`${got === expected ? 'ok  ' : 'FAIL'} blocked type ${file}: ${got}, expected ${expected}`);
    if (got !== expected) bad += 1;
  }
  process.exit(bad ? 1 : 0);
}

function main() {
  if (process.argv.includes('--self-test')) return selfTest();
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  if (files.length === 0) {
    console.error('check-no-pii: CANNOT CHECK - git ls-files returned no files.');
    process.exit(2);
  }
  const failures = [];
  let scanned = 0;
  for (const file of files) {
    if (BLOCKED_EXTENSIONS.test(file)) {
      failures.push({ file, blockedType: true });
      continue;
    }
    let size;
    try {
      size = statSync(file).size;
    } catch {
      continue; // deleted in the working tree
    }
    if (size > MAX_BYTES) continue;
    scanned += 1;
    const result = inspect(readFileSync(file).toString('latin1'));
    if (result.fails) failures.push({ file, ...result });
  }
  console.log(`check-no-pii: scanned ${scanned} of ${files.length} tracked files.`);
  if (failures.length === 0) {
    console.log('check-no-pii: no personal-data export found.');
    return;
  }
  for (const f of failures) {
    console.error(
      f.blockedType
        ? `FAIL ${f.file}: .xlsx/.xls/.eps/.ai files are not allowed (the scan cannot read inside them)`
        : `FAIL ${f.file}: ${f.outsideEmails} outside e-mail addresses, ${f.ssnShaped} SSN-shaped values`,
    );
  }
  console.error(
    `\ncheck-no-pii: ${failures.length} file(s) look like a personal-data export. This repo is public.\n` +
      'Remove the file from the commit (do not just delete it in a later commit: history is public too).\n' +
      'See README.md "Data never goes in this repo".',
  );
  process.exit(1);
}

main();
