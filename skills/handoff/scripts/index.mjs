#!/usr/bin/env node
// Cross-platform INDEX.md appender (<=200 chars) + handoff line counter (Node.js equivalent of index.py).
// Usage: node index.mjs HANDOFF_PATH CHAIN_TAG SEQ DATE STATUS "TOPIC" "NEXT"

import fs from 'node:fs';
import path from 'node:path';

const LIMIT = 200;

function clip(s, n) {
  const clean = String(s || '').trim().replace(/\s+/g, ' ');
  if (clean.length <= n) return clean;
  return `${clean.slice(0, Math.max(n - 1, 0)).trimEnd()}…`;
}

const args = process.argv.slice(2);
if (args.length !== 7) {
  console.error('Usage: node index.mjs HANDOFF_PATH CHAIN_TAG SEQ DATE STATUS "TOPIC" "NEXT"');
  process.exit(1);
}

const [handoffPath, tag, seq, date, status, topic, nxt] = args;
if (!fs.existsSync(handoffPath) || !fs.statSync(handoffPath).isFile()) {
  console.error(`ERROR: handoff file not found: ${handoffPath}`);
  process.exit(1);
}

const name = path.basename(handoffPath);
const indexPath = path.join(path.dirname(handoffPath), 'INDEX.md');
const build = (t, x) => `- [${tag} seq ${seq} — ${t}](${name}) — ${date}; ${status}; next: ${x}`;

const fixed = build('', '').length;
const room = Math.max(LIMIT - fixed, 20);
const tLen = Math.min(topic.length, Math.max(Math.floor(room / 2), room - nxt.length));
const clippedTopic = clip(topic, tLen);
const line = build(clippedTopic, clip(nxt, room - clippedTopic.length));

const isNew = !fs.existsSync(indexPath);
const prefix = isNew ? '# Handoff Index\n\n' : '';
fs.appendFileSync(indexPath, `${prefix}${line}\n`, 'utf8');

const raw = fs.readFileSync(handoffPath, 'utf8');
const lines = raw.length === 0 ? 0 : raw.split(/\r?\n/).length - (raw.endsWith('\n') ? 1 : 0);

console.log(`INDEX: ${isNew ? 'created ' : ''}${indexPath}`);
console.log(`APPENDED (${line.length} chars): ${line}`);
console.log(`HANDOFF_LINES: ${lines}`);
