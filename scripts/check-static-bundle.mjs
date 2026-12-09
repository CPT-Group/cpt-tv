#!/usr/bin/env node
// check-static-bundle: fails when people's identifiers reach the PUBLIC browser bundle (.next/static).
//
// Everything under .next/static is downloadable by anyone, with or without a TV session: the pairing gate protects pages and APIs,
// not JavaScript chunks. The team roster (Jira account IDs and display names) is server-only (DASHBOARD_ROSTER, read at runtime and
// served by the session-checked /api/roster). This guard proves it stays that way:
//
//   1. No Jira account-ID-shaped string in any .next/static file (the same shapes check-data-guard.mjs blocks in git).
//   2. When DASHBOARD_ROSTER is set for the build (CI sets a canary roster), none of its account IDs or display names appear.
//
// usage: node scripts/check-static-bundle.mjs [dir]   (default .next/static; run after `npm run build`)
//        node scripts/check-static-bundle.mjs --self-test
// exit:  0 clean, 1 found something, 2 could not check (no build output: never read as "clean")

import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ACCOUNT_ID_SHAPES = [
  /\b\d{5,6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/,
  // Quoted or not: a bundle can carry an ID inside a longer string or a template. \b still lets longer hex runs (hashes) through.
  /\b[0-9a-f]{24}\b/,
];
/** Display names shorter than this are too likely to appear by accident (e.g. "Al" inside code). */
const MIN_NAME_LENGTH = 4;

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

/** The literal values that must not appear: every account ID and display name in the roster JSON. */
export function rosterNeedles(raw) {
  if (!raw || !raw.trim()) return [];
  let roster;
  try {
    roster = JSON.parse(raw);
  } catch {
    return [];
  }
  const values = new Set();
  const add = (v) => {
    if (typeof v === 'string' && v.trim().length >= MIN_NAME_LENGTH) values.add(v.trim());
  };
  for (const m of Array.isArray(roster.team) ? roster.team : []) {
    add(m?.accountId);
    add(m?.displayName);
  }
  for (const key of ['coreOrder', 'coreExcluded', 'excluded', 'aliases']) for (const v of Array.isArray(roster[key]) ? roster[key] : []) add(v);
  for (const v of Object.values(roster.offices ?? {})) add(v);
  for (const card of Object.values(roster.officeCards ?? {})) {
    add(card?.label);
    add(card?.name);
    add(card?.title);
  }
  return [...values];
}

/** Returns findings as "file: reason" strings, or null when the directory holds no files (cannot check). */
export function scan(dir, needles) {
  let files;
  try {
    files = walk(dir);
  } catch {
    return null;
  }
  if (files.length === 0) return null;
  const findings = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const shape of ACCOUNT_ID_SHAPES) if (shape.test(text)) findings.push(`${file}: Jira account-ID-shaped string`);
    // Report which roster entry (by position) matched, never the value itself: the CI log is public too.
    needles.forEach((needle, i) => {
      if (text.includes(needle)) findings.push(`${file}: roster value #${String(i + 1)}`);
    });
  }
  return { files: files.length, findings };
}

function selfTest() {
  const root = mkdtempSync(path.join(tmpdir(), 'static-bundle-'));
  const fixture = (name, files) => {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
    return dir;
  };
  const canary = JSON.stringify({ team: [{ accountId: 'canary-account-0001', displayName: 'Canary Roster Person' }], aliases: ['canary nickname'], officeCards: { finance: { label: 'Canary Office Label', name: 'Canary Office Holder', title: 'Canary Office Title' } } });
  const needles = rosterNeedles(canary);
  const cases = [
    ['clean chunk passes', fixture('clean', { 'a.js': 'export const x = "hello";' }), 0],
    ['canary display name fails', fixture('name', { 'a.js': 'const n="Canary Roster Person";' }), 1],
    ['canary account id fails', fixture('id', { 'a.js': 'const n="canary-account-0001";' }), 1],
    // Built at runtime so this file does not itself hold an account-ID-shaped literal (check-data-guard.mjs would flag it).
    ['uuid-style account id fails', fixture('shape1', { 'a.js': `x="${'1'.repeat(6)}:${['0a1b2c3d', '0a1b', '0a1b', '0a1b', '0a1b2c3d4e5f'].join('-')}"` }), 1],
    ['24-hex account id fails', fixture('shape2', { 'a.js': `x='${'0a1b2c3d4e5f'.repeat(2)}'` }), 1],
    ['unquoted 24-hex account id fails', fixture('shape3', { 'a.js': `x="assignee=${'0a1b2c3d4e5f'.repeat(2)}"` }), 1],
    ['a longer hex run (a hash) passes', fixture('hash', { 'a.js': `x='${'0a1b2c3d'.repeat(5)}'` }), 0],
    ['canary office menu label fails', fixture('cardLabel', { 'a.js': 'const n="Canary Office Label";' }), 1],
    ['canary office card name fails', fixture('card', { 'a.js': 'const n="Canary Office Holder";' }), 1],
    ['canary office card title fails', fixture('cardTitle', { 'a.js': 'const n="Canary Office Title";' }), 1],
    ['canary alias fails', fixture('alias', { 'a.js': 'const n="canary nickname";' }), 1],
    ['empty directory cannot be checked', fixture('empty', {}), 2],
  ];
  let failed = 0;
  for (const [name, dir, expected] of cases) {
    const result = scan(dir, needles);
    const code = result === null ? 2 : result.findings.length > 0 ? 1 : 0;
    const ok = code === expected;
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok' : 'FAIL'} ${name} (exit ${String(code)}, expected ${String(expected)})`);
  }
  if (rosterNeedles('not json').length !== 0 || rosterNeedles('').length !== 0) {
    failed += 1;
    console.log('FAIL malformed roster yields needles');
  }
  rmSync(root, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
  console.log('check-static-bundle self-test: ok');
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  const dir = process.argv[2] ?? path.join('.next', 'static');
  const needles = rosterNeedles(process.env.DASHBOARD_ROSTER);
  const result = scan(dir, needles);
  if (result === null) {
    console.error(`check-static-bundle: no files under ${dir}. Run \`npm run build\` first. Could not check (this is not a pass).`);
    process.exit(2);
  }
  console.log(`check-static-bundle: scanned ${String(result.files)} files, ${String(needles.length)} roster values`);
  if (result.findings.length > 0) {
    for (const f of result.findings) console.error(`  ${f}`);
    console.error('check-static-bundle: people\'s identifiers reached the public browser bundle.');
    process.exit(1);
  }
  console.log('check-static-bundle: ok');
}
