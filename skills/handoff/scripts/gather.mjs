#!/usr/bin/env node
// Cross-platform handoff state gatherer (Windows / macOS / Linux): everything Step 1 needs in ONE call.
// Usage: node gather.mjs [chain_tag]

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TAG = String(process.argv[2] || '').trim();

function runGit(args, cwd) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
  } catch {
    return null;
  }
}

const rawRoot = runGit(['rev-parse', '--show-toplevel']);
const isGit = Boolean(rawRoot && rawRoot.trim());
const ROOT = isGit ? path.resolve(rawRoot.trim()) : process.cwd();

if (!isGit) {
  console.log(`ROOT: ${ROOT}`);
  console.log('NOT_GIT: yes — ask the user where the handoff should live before writing');
} else {
  console.log(`ROOT: ${ROOT}`);
  const branch = (runGit(['-C', ROOT, 'branch', '--show-current']) || '').trim();
  console.log(`BRANCH: ${branch}`);

  const tagsRaw = runGit(['-C', ROOT, 'tag', '--sort=-creatordate']) || '';
  const latestVTag =
    tagsRaw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => /^v[0-9]/.test(s)) || '';
  console.log(`LATEST_V_TAG: ${latestVTag}`);

  console.log('--- recent commits');
  const commits = (runGit(['-C', ROOT, 'log', '--oneline', '-15']) || '').trimEnd();
  if (commits) console.log(commits);

  console.log('--- uncommitted (first 30)');
  const statusLines = (runGit(['-C', ROOT, 'status', '-s']) || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(0, 30);
  if (statusLines.length > 0) console.log(statusLines.join('\n'));

  console.log('--- diff stat');
  const diffLines = (runGit(['-C', ROOT, 'diff', '--stat']) || '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (diffLines.length > 0) console.log(diffLines[diffLines.length - 1]);
}

const candidateDirs = [
  'docs/superpowers/handoffs',
  'plans/handoffs',
  'docs/handoffs',
  '.agents/handoffs',
  '.claude/handoffs',
];

let handoffDir = '';
for (const rel of candidateDirs) {
  const full = path.join(ROOT, rel);
  if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
    handoffDir = full;
    break;
  }
}

if (!handoffDir) {
  const spDir = path.join(ROOT, 'docs', 'superpowers');
  handoffDir =
    fs.existsSync(spDir) && fs.statSync(spDir).isDirectory()
      ? path.join(spDir, 'handoffs')
      : path.join(ROOT, 'plans', 'handoffs');
  console.log(`HANDOFF_DIR: ${handoffDir} (does not exist yet — create it)`);
} else {
  console.log(`HANDOFF_DIR: ${handoffDir}`);
}

const randHex = crypto.randomBytes(4).toString('hex');
console.log(`FRESH_STANDALONE_TAG: standalone-${randHex}`);

function listHandoffFiles(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && /^HANDOFF_.*\.md$/i.test(d.name))
      .map((d) => {
        const full = path.join(dir, d.name);
        return { name: d.name, full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return [];
  }
}

function readFirstMatch(content, re) {
  const m = content.match(re);
  return m ? m[1].trim() : '';
}

if (fs.existsSync(handoffDir) && fs.statSync(handoffDir).isDirectory()) {
  const files = listHandoffFiles(handoffDir);
  console.log('--- newest handoffs (max 5): file | chain | status');
  for (const f of files.slice(0, 5)) {
    try {
      const txt = fs.readFileSync(f.full, 'utf8');
      const ch = readFirstMatch(txt, /^\*\*Chain:\*\*\s*(.+)$/m);
      const st = readFirstMatch(txt, /^\*\*Status:\*\*\s*(.+)$/m);
      console.log(`${f.name} | ${ch} | ${st}`);
    } catch {
      // skip unreadable file
    }
  }

  const indexPath = path.join(handoffDir, 'INDEX.md');
  if (fs.existsSync(indexPath)) {
    const idxTxt = fs.readFileSync(indexPath, 'utf8');
    const count = idxTxt.split(/\r?\n/).filter((l) => /^- \[/.test(l)).length;
    console.log(`INDEX: ${indexPath} (${count} entries)`);
  } else {
    console.log('INDEX: none');
  }

  if (TAG) {
    console.log(`--- chain candidates for '${TAG}' (auto-handoffs excluded), by seq ascending`);
    const candidates = [];
    for (const f of files) {
      try {
        const txt = fs.readFileSync(f.full, 'utf8');
        const ch = readFirstMatch(txt, /^\*\*Chain:\*\*\s*(.+)$/m);
        if (!ch || !ch.includes(TAG)) continue;
        if (/^\*\*Auto:\*\*\s*true\b/m.test(txt)) continue;
        const seqMatch = ch.match(/seq\s+`?(\d+)`?/i);
        const seq = seqMatch ? Number(seqMatch[1]) : 0;
        candidates.push({ ...f, chain: ch, seq, txt });
      } catch {
        // skip
      }
    }
    candidates.sort((a, b) => a.seq - b.seq);
    if (candidates.length === 0) {
      console.log('none');
    } else {
      for (const c of candidates) {
        console.log(`${c.name} | ${c.chain}`);
      }
      const last = candidates[candidates.length - 1];
      console.log(`--- newest candidate's 'Where We're Going' (max 15 lines): ${last.name}`);
      const lines = last.txt.split(/\r?\n/);
      let inSection = false;
      const excerpt = [];
      for (const line of lines) {
        if (/^## Where We.re Going/.test(line)) {
          inSection = true;
          continue;
        }
        if (inSection && /^## /.test(line)) break;
        if (inSection && line.trim().length > 0) {
          excerpt.push(line);
          if (excerpt.length >= 15) break;
        }
      }
      if (excerpt.length > 0) console.log(excerpt.join('\n'));
    }
  }
}
