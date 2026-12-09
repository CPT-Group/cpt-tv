#!/usr/bin/env node
// Fails when a tracked file is data, an env file, or holds a secret-shaped string. This repo is PUBLIC.
//
// This repo holds the TV dashboard CODE only. Data exports, audit files and secrets never belong here:
// data stays in the git-ignored local_dev_private folder outside the repo, and secrets live only in the
// Netlify site environment. See README.md "Data never goes in this repo".
//
// Rules (each prints the file and the rule, never the matched value):
//   1. Blocked file types: .csv .tsv .xlsx .xls .xlsm .ods .sql .eps .ai .parquet .db .sqlite .bak .mdb
//      .accdb .dump .pst .har .pem .pfx .p12 .key
//   2. Env files: any path segment starting with ".env"
//   3. JSON: only the allowlisted config files below. Any other .json fails (data exports are JSON too).
//   4. Secret-shaped strings in any text file.
//   5. Private-range IPv4 addresses in any text file (internal hosts do not belong in a public repo).
//   6. Jira account IDs (people's identifiers): they come from the server-only DASHBOARD_ROSTER, not git.
//   7. Staff e-mail addresses at cptgroup.com, except the public role addresses in ROLE_MAILBOXES.
//
// usage: node scripts/check-data-guard.mjs              (scans every tracked file at HEAD)
//        node scripts/check-data-guard.mjs --self-test
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const MAX_BYTES = 25 * 1024 * 1024;

export const BLOCKED_EXTENSIONS =
  /\.(csv|tsv|xlsx|xls|xlsm|ods|sql|eps|ai|parquet|db|sqlite|sqlite3|bak|mdb|accdb|dump|pst|har|pem|pfx|p12|key)$/i;

export const JSON_ALLOWLIST = new Set(['package.json', 'package-lock.json', 'tsconfig.json']);

const BINARY_EXTENSIONS = /\.(png|jpe?g|gif|webp|ico|mp4|webm|woff2?|ttf|otf)$/i;

// Each pattern is assembled from parts so this file does not match its own rules.
const j = (...parts) => new RegExp(parts.join(''));
export const SECRET_PATTERNS = [
  ['GitHub token', j('\\b(gh', '[pousr]_[A-Za-z0-9]{30,}|github', '_pat_[A-Za-z0-9_]{40,})')],
  ['Slack token', j('\\bxo', 'x[abprs]-[A-Za-z0-9-]{10,}')],
  ['AWS access key', j('\\bAK', 'IA[0-9A-Z]{16}\\b')],
  ['Private key block', j('-----BEGIN [A-Z ]*PRIV', 'ATE KEY-----')],
  ['OpenAI-style key', j('\\bsk', '-(proj-)?[A-Za-z0-9_-]{32,}')],
  ['Atlassian API token', j('\\bATA', 'TT[A-Za-z0-9_=-]{60,}')],
  ['Azure storage key', j('Account', 'Key=[A-Za-z0-9+/=]{20,}')],
  ['SAS signature', j('[?&]si', 'g=[A-Za-z0-9%+/=]{20,}')],
  ['Teams / Office webhook URL', j('webhook\\.off', 'ice\\.com/webhookb2/')],
  ['JWT', j('\\beyJ[A-Za-z0-9_-]{10,}\\.eyJ', '[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}')],
  ['Connection-string password', /(?:Password|Pwd)\s*=\s*[^;\s'"`${}<]{4,};/i],
];

// Jira Cloud account IDs: "<5-6 digits>:<uuid>" and the older 24-hex form when quoted.
export const JIRA_ACCOUNT_ID = /\b\d{5,6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|['"`][0-9a-f]{24}['"`]/;

export const ROLE_MAILBOXES = new Set(['info', 'sales', 'support', 'noreply', 'no-reply']);
const STAFF_EMAIL = /\b([A-Za-z0-9._%+-]+)@(?:[A-Za-z0-9-]+\.)*cptgroup\.com\b(?!\.)/;

export const PRIVATE_IPV4 = /\b(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/;

export function inspectPath(file) {
  const reasons = [];
  if (BLOCKED_EXTENSIONS.test(file)) reasons.push('blocked data/key file type');
  if (file.split('/').some((seg) => seg.toLowerCase().startsWith('.env'))) reasons.push('env file');
  const base = file.split('/').pop();
  if (/\.json$/i.test(file) && !JSON_ALLOWLIST.has(file)) reasons.push(`JSON file not on the allowlist (${base})`);
  return reasons;
}

export function inspectText(text) {
  const reasons = [];
  for (const [name, re] of SECRET_PATTERNS) if (re.test(text)) reasons.push(`secret-shaped string: ${name}`);
  if (PRIVATE_IPV4.test(text)) reasons.push('private-range IPv4 address');
  if (JIRA_ACCOUNT_ID.test(text)) reasons.push('Jira account ID');
  for (const m of text.matchAll(new RegExp(STAFF_EMAIL.source, 'gi'))) {
    if (!ROLE_MAILBOXES.has(m[1].toLowerCase())) {
      reasons.push('staff e-mail address');
      break;
    }
  }
  return reasons;
}

function selfTest() {
  let bad = 0;
  const check = (name, got, expected) => {
    const ok = got === expected;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: fails=${got}, expected ${expected}`);
    if (!ok) bad += 1;
  };
  for (const [file, expected] of [
    ['data/export.csv', true],
    ['reports/x.TSV', true],
    ['db/case.sql', true],
    ['art/logo.eps', true],
    ['book.xlsx', true],
    ['.env.local', true],
    ['config/.env', true],
    ['data/cursor-analytics/cursor-analytics-summary.json', true],
    ['src/fixtures/cases.json', true],
    ['package.json', false],
    ['tsconfig.json', false],
    ['src/app/page.tsx', false],
    ['data/cursor-analytics/csv/.gitkeep', false],
  ]) {
    check(`path ${file}`, inspectPath(file).length > 0, expected);
  }
  const fake = (...p) => p.join('');
  for (const [name, text, expected] of [
    ['GitHub classic token', fake('gh', 'p_', 'a'.repeat(36)), true],
    ['GitHub fine-grained token', fake('github', '_pat_', 'B'.repeat(60)), true],
    ['Slack bot token', fake('xo', 'xb-', '1234567890-abcdefghij'), true],
    ['AWS key', fake('AK', 'IA', 'ABCDEFGHIJKLMNOP'), true],
    ['PEM header', fake('-----BEGIN RSA PRIV', 'ATE KEY-----'), true],
    ['Atlassian token', fake('ATA', 'TT', 'x'.repeat(70)), true],
    ['Teams webhook', fake('https://acme.webhook.off', 'ice.com/webhookb2/abc'), true],
    ['Connection string', fake('Server=db;User Id=u;Pass', 'word=hunter22;'), true],
    ['Private IP', fake('host 10.', '1.2.3'), true],
    ['Short fake Atlassian fixture', fake('ATA', 'TT', 'x'.repeat(37)), false],
    ['env var name only', 'process.env.GITHUB_APP_PRIVATE_KEY', false],
    ['password input label', '<Password inputId="pw" value={value} />', false],
    ['public IP-like version', 'version 16.2.7.1', false],
    ['Jira accountId (uuid form)', fake('5570', '58:', '0000aaaa-1111-2222-3333-444455556666'), true],
    ['Jira accountId (24-hex, quoted)', fake("'0123abcd", "0123abcd0123abcd'"), true],
    ['24-hex without quotes (e.g. a hash)', fake('0123abcd', '0123abcd0123abcd'), false],
    ['staff e-mail', fake('first.last', '@cpt', 'group.com'), true],
    ['staff e-mail on a subdomain', fake('someone', '@mail.cpt', 'group.com'), true],
    ['public role mailbox', fake('info', '@cpt', 'group.com'), false],
    ['look-alike domain is not staff', fake('a', '@cpt', 'group.com.evil.org'), false],
  ]) {
    check(`text ${name}`, inspectText(text).length > 0, expected);
  }
  process.exit(bad ? 1 : 0);
}

function main() {
  if (process.argv.includes('--self-test')) return selfTest();
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  if (files.length === 0) {
    // A guard that reads nothing must not report "clean".
    console.error('check-data-guard: git ls-files returned 0 files; cannot check.');
    process.exit(2);
  }
  const failures = [];
  for (const file of files) {
    const reasons = inspectPath(file);
    if (!BINARY_EXTENSIONS.test(file) && file !== 'package-lock.json') {
      const size = statSync(file).size;
      if (size <= MAX_BYTES) reasons.push(...inspectText(readFileSync(file, 'utf8')));
    }
    if (reasons.length) failures.push([file, reasons]);
  }
  console.log(`check-data-guard: scanned ${files.length} tracked files`);
  if (!failures.length) {
    console.log('check-data-guard: ok');
    return;
  }
  for (const [file, reasons] of failures) console.error(`FAIL ${file}: ${reasons.join('; ')}`);
  console.error(
    `\ncheck-data-guard: ${failures.length} file(s) must not be in this public repo.\n` +
      'Move data to local_dev_private (outside the repo) and secrets to the Netlify environment.\n' +
      'Remove the file from the commit; history is public too.',
  );
  process.exit(1);
}

main();
