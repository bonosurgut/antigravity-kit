import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatBytes, validateSafeUserPath } from '../src/path-guard.mjs';
import { defaultRunOpenFile, defaultRunReveal, runExplorerCommand } from '../src/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');

describe('finder-reveal MCP App plugin', () => {
  it('formatBytes formats bytes, KB and MB cleanly', () => {
    assert.equal(formatBytes(512), '512 Б');
    assert.equal(formatBytes(2048), '2 КБ');
    assert.equal(formatBytes(39626), '38.7 КБ');
    assert.equal(formatBytes(2 * 1024 * 1024), '2 МБ');
  });

  it('validateSafeUserPath allows existing files inside homeDir and blocks outside / symlink escape / executables', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-reveal-test-'));
    try {
      const fakeHome = path.join(tmpRoot, 'home');
      const outside = path.join(tmpRoot, 'outside');
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(outside, { recursive: true });

      const docFile = path.join(fakeHome, 'report.docx');
      fs.writeFileSync(docFile, 'hello world');
      const shFile = path.join(fakeHome, 'script.sh');
      fs.writeFileSync(shFile, '#!/bin/sh\necho hi\n');
      const secretOutside = path.join(outside, 'secret.txt');
      fs.writeFileSync(secretOutside, 'nope');

      // On Windows without Developer Mode/Admin, file symlinks throw EPERM — use a directory junction instead
      let escapeTarget = path.join(fakeHome, 'escape.txt');
      try {
        fs.symlinkSync(secretOutside, escapeTarget);
      } catch (err) {
        if (process.platform === 'win32' && err?.code === 'EPERM') {
          const escapeDir = path.join(fakeHome, 'escape-dir');
          fs.symlinkSync(outside, escapeDir, 'junction');
          escapeTarget = path.join(escapeDir, 'secret.txt');
        } else {
          throw err;
        }
      }

      const okDoc = validateSafeUserPath(docFile, { homeDir: fakeHome });
      assert.equal(okDoc.ok, true);
      assert.equal(okDoc.name, 'report.docx');
      assert.equal(okDoc.canOpen, true);
      assert.equal(okDoc.shortDir, '~');

      const okSh = validateSafeUserPath(shFile, { homeDir: fakeHome });
      assert.equal(okSh.ok, true);
      assert.equal(okSh.canOpen, false); // executable cannot be opened directly

      // Windows dangerous executables must also be blocked from direct open
      for (const dangerousName of ['app.exe', 'run.bat', 'run.cmd', 'run.ps1', 'run.vbs', 'setup.msi']) {
        const f = path.join(fakeHome, dangerousName);
        fs.writeFileSync(f, 'test');
        const res = validateSafeUserPath(f, { homeDir: fakeHome });
        assert.equal(res.ok, true, `${dangerousName} should be revealable`);
        assert.equal(res.canOpen, false, `${dangerousName} must not be directly openable`);
      }

      const badOutside = validateSafeUserPath(secretOutside, { homeDir: fakeHome });
      assert.equal(badOutside.ok, false);

      const badSymlink = validateSafeUserPath(escapeTarget, { homeDir: fakeHome });
      assert.equal(badSymlink.ok, false);

      const badMissing = validateSafeUserPath(path.join(fakeHome, 'nope.docx'), { homeDir: fakeHome });
      assert.equal(badMissing.ok, false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Windows path-guard is case-insensitive and accepts mixed slashes', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-reveal-win-'));
    try {
      const fakeHome = path.join(tmpRoot, 'UserHome');
      const subDir = path.join(fakeHome, 'Docs');
      fs.mkdirSync(subDir, { recursive: true });
      const file = path.join(subDir, 'summary.pdf');
      fs.writeFileSync(file, '%PDF-1.4');

      // Flip drive/path casing and replace backslashes with forward slashes
      const mixedPath = file.replace(/\\/g, '/').toLowerCase();
      const upperHome = fakeHome.toUpperCase();

      const res = validateSafeUserPath(mixedPath, { homeDir: upperHome, platform: 'win32' });
      assert.equal(res.ok, true, res.error);
      assert.equal(res.canOpen, true);
      assert.equal(res.shortDir.toLowerCase(), '~/docs');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Windows explorer.exe runner uses /select,<winPath> and tolerates exit code 1', async () => {
    const calls = [];
    const mockExecExit1 = async (cmd, args) => {
      calls.push({ cmd, args });
      const err = new Error('explorer exited with code 1');
      err.code = 1;
      throw err;
    };

    await defaultRunReveal('C:/Users/Demo/Docs/report.docx', {
      platform: 'win32',
      execFileFn: mockExecExit1,
    });
    assert.deepEqual(calls[0], {
      cmd: 'explorer.exe',
      args: ['/select,C:\\Users\\Demo\\Docs\\report.docx'],
    });

    await defaultRunOpenFile('C:/Users/Demo/Docs/report.docx', {
      platform: 'win32',
      execFileFn: mockExecExit1,
    });
    assert.deepEqual(calls[1], {
      cmd: 'explorer.exe',
      args: ['C:\\Users\\Demo\\Docs\\report.docx'],
    });

    // Cyrillic + spaces in Windows user profile: explorer.exe receives /select,"<path>" verbatim
    const verbatimCalls = [];
    await defaultRunReveal('C:/Users/Иван Петров/Docs/отчет.docx', {
      platform: 'win32',
      execFileFn: async (cmd, args, opts) => {
        verbatimCalls.push({ cmd, args, opts });
      },
    });
    assert.equal(verbatimCalls[0].cmd, 'explorer.exe');
    assert.deepEqual(verbatimCalls[0].args, ['/select,"C:\\Users\\Иван Петров\\Docs\\отчет.docx"']);
    assert.equal(verbatimCalls[0].opts.windowsVerbatimArguments, true);

    // Real errors (e.g. ENOENT or code 2) must still reject
    await assert.rejects(
      runExplorerCommand(['/select,C:\\Users\\Demo\\x.txt'], {
        execFileFn: async () => {
          const err = new Error('spawn explorer.exe ENOENT');
          err.code = 'ENOENT';
          throw err;
        },
      }),
      /ENOENT/,
    );
  });

  it('MCP stdio server lists tools within 64-char limit, serves ui:// resource with OS-adaptive labels, and executes show_file_card', () => {
    const pluginJson = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
    const mcpJson = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'mcp_config.json'), 'utf8'));
    const serverKey = Object.keys(mcpJson.mcpServers)[0];
    const existingFile = path.join(PLUGIN_ROOT, 'plugin.json');

    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '1.0.0' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'ui://finder-reveal/card.html' } },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'show_file_card', arguments: { path: existingFile, label: 'Test plugin.json' } },
      },
    ];

    const res = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'src', 'server.mjs')], {
      input: `${messages.map((m) => JSON.stringify(m)).join('\n')}\n`,
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);

    const responses = res.stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    const byId = new Map(responses.map((r) => [r.id, r]));
    const tools = byId.get(2)?.result?.tools || [];
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['open_file', 'reveal_in_finder', 'show_file_card']);

    for (const tool of tools) {
      const fullName = `mcp_${pluginJson.name}_${serverKey}_${tool.name}`;
      assert.match(fullName, /^[a-zA-Z0-9_-]{1,64}$/, `Tool name too long (${fullName.length}): ${fullName}`);
    }

    const showTool = tools.find((t) => t.name === 'show_file_card');
    assert.equal(showTool._meta?.ui?.resourceUri, 'ui://finder-reveal/card.html');
    const revealTool = tools.find((t) => t.name === 'reveal_in_finder');
    assert.deepEqual(revealTool._meta?.ui?.visibility, ['app']);

    const resource = byId.get(3)?.result?.contents?.[0];
    assert.equal(resource?.mimeType, 'text/html;profile=mcp-app');
    assert.ok(resource?.text?.includes('<!doctype html>'));
    assert.ok(resource?.text?.includes('Показать в Проводнике'), 'card.html should include Windows Explorer button label');
    assert.ok(resource?.text?.includes('Открыто в Проводнике'), 'card.html should include Windows Explorer status label');
    assert.ok(resource?.text?.includes('Показать в Finder'), 'card.html should include macOS Finder button label');
    assert.ok(resource?.text?.includes('Открыто в Finder'), 'card.html should include macOS Finder status label');

    const callRes = byId.get(4)?.result;
    assert.equal(callRes?.isError, undefined);
    assert.equal(callRes?.structuredContent?.ok, true);
    assert.equal(callRes?.structuredContent?.label, 'Test plugin.json');
    assert.equal(callRes?.structuredContent?.path, fs.realpathSync(existingFile));
    const expectedRevealLabel =
      process.platform === 'win32'
        ? 'Показать в Проводнике'
        : process.platform === 'darwin'
          ? 'Показать в Finder'
          : 'Показать в папке';
    assert.equal(callRes?.structuredContent?.revealLabel, expectedRevealLabel);
  });
});
