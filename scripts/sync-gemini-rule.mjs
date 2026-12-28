#!/usr/bin/env node
// Cross-platform idempotent updater/remover for the antigravity-kit rule block in GEMINI.md.
// Usage:
//   node scripts/sync-gemini-rule.mjs install <geminiMdPath> <ruleFilePath>
//   node scripts/sync-gemini-rule.mjs uninstall <geminiMdPath>

import fs from 'node:fs';
import path from 'node:path';

const MARKER_PAIRS = [
  ['<!-- antigravity-kit:finder-reveal:start -->', '<!-- antigravity-kit:finder-reveal:end -->'],
  ['<!-- antigravity-macos-kit:finder-reveal:start -->', '<!-- antigravity-macos-kit:finder-reveal:end -->'],
];

const [mode, geminiPath, rulePath] = process.argv.slice(2);

if (!mode || !geminiPath || (mode === 'install' && !rulePath)) {
  console.error('Usage: sync-gemini-rule.mjs <install|uninstall> <geminiMdPath> [ruleFilePath]');
  process.exit(1);
}

if (mode === 'install') {
  const block = fs.readFileSync(rulePath, 'utf8').trim();
  const existing = fs.existsSync(geminiPath) ? fs.readFileSync(geminiPath, 'utf8') : '';

  let updated = null;
  for (const [startTag, endTag] of MARKER_PAIRS) {
    const sIdx = existing.indexOf(startTag);
    const eIdx = existing.indexOf(endTag);
    if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
      updated = `${existing.slice(0, sIdx)}${block}${existing.slice(eIdx + endTag.length)}`;
      break;
    }
  }

  if (updated === null) {
    if (existing.includes('show_file_card') && existing.includes('finder-reveal_ui')) {
      console.log('Правило для show_file_card уже присутствует в GEMINI.md — оставлено без изменений.');
      process.exit(0);
    }
    updated =
      existing.trim().length > 0
        ? `${existing.replace(/\s*$/, '')}\n\n---\n\n${block}\n`
        : `${block}\n`;
  }

  fs.mkdirSync(path.dirname(geminiPath), { recursive: true });
  fs.writeFileSync(geminiPath, updated, 'utf8');
  console.log(`Обновлён ${geminiPath}`);
  process.exit(0);
}

if (mode === 'uninstall') {
  if (!fs.existsSync(geminiPath)) {
    process.exit(0);
  }
  let text = fs.readFileSync(geminiPath, 'utf8');
  let changed = false;

  for (const [startTag, endTag] of MARKER_PAIRS) {
    const sIdx = text.indexOf(startTag);
    const eIdx = text.indexOf(endTag);
    if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
      const before = text.slice(0, sIdx).replace(/\r?\n---\s*$/, '').replace(/\s*$/, '');
      const after = text.slice(eIdx + endTag.length).replace(/^\s*/, '');
      text = [before, after].filter(Boolean).join('\n\n') + (before || after ? '\n' : '');
      changed = true;
    }
  }

  if (changed) {
    fs.writeFileSync(geminiPath, text, 'utf8');
    console.log(`Удалён блок правила из ${geminiPath}`);
  }
  process.exit(0);
}

console.error(`Unknown mode: ${mode}`);
process.exit(1);
