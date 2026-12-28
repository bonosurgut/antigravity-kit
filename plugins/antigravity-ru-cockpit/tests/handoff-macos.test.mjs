import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { handlePostInvocation } from '../hooks/post-invocation.mjs';
import { handlePreInvocation } from '../hooks/pre-invocation.mjs';
import { handlePreToolUse } from '../hooks/pre-tool-guard.mjs';
import { handleSessionStart } from '../hooks/session-start.mjs';
import { handleJsonRpcMessage } from '../src/mcp-server.mjs';
import {
  extractNewConversationId,
  fileUriToLocalPath,
  resolveTargetProjectId,
} from '../src/handoffs/project-resolver.mjs';
import {
  discoverWindowsLanguageServer,
} from '../src/ls/client.mjs';
import {
  isMainScript,
  resolveHomeDir,
  writeJsonAtomic,
} from '../src/state/atomic-json.mjs';
import {
  copyTextToClipboard,
} from '../src/state/clipboard.mjs';
import {
  buildHandoffRestorePrompt,
  detectWrittenHandoffInTranscript,
  listProjectHandoffs,
  parseHandoffHeader,
  registerPendingHandoffChecked,
} from '../src/handoffs/relay.mjs';
import { TranscriptReader } from '../src/telemetry/reader.mjs';
import {
  claimPendingHandoffForLaunch,
  getActivePendingHandoff,
  getPendingHandoffsPath,
  getSessionState,
  loadPendingHandoffs,
  markPendingHandoffLaunchingByUi,
  releasePendingHandoffLaunch,
  sameProjectRoot,
  updateSessionState,
} from '../src/state/sessions.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSampleHandoffContent(title = 'Implement macOS auto-handoff') {
  return [
    `# ${title}`,
    '',
    '**Date:** 2026-12-06',
    '**Status:** IN PROGRESS',
    '**Chain:** `cockpit-macos` seq `2`',
    '**Parent:** `HANDOFF_cockpit-macos_init_2026-12-05.md`',
    '**Prior chain:** `HANDOFF_cockpit-macos_init_2026-12-05.md` > this',
    '',
    '## The Goal',
    'Enable one-click auto-handoff on macOS without a Windows Russifier.',
    '',
    '## Where We Are',
    '- Implemented relay, resolver, MCP server, hooks, and English sidecar UI.',
    '',
    '## Where We\'re Going',
    '1. Verify end-to-end launch in a live Antigravity workspace.',
    '',
    '## Quick Start',
    '- **Must-read (≤3):** `/Users/demo/.gemini/config/plugins/antigravity-ru-cockpit/sidecars/cockpit/main.mjs`',
    '- **Verify first:** `node --test tests/handoff-macos.test.mjs`',
    '- **Next action:** Click Handoff Now in the Session Cockpit side panel.',
    '',
  ].join('\n');
}

describe('Session Cockpit macOS Auto-Handoff', () => {
  it('parseHandoffHeader & buildHandoffRestorePrompt match handoffnew format', () => {
    const content = makeSampleHandoffContent();
    const meta = parseHandoffHeader(content, 'HANDOFF_cockpit-macos_relay_2026-12-06.md');
    assert.equal(meta.title, 'Implement macOS auto-handoff');
    assert.equal(meta.status, 'IN PROGRESS');
    assert.equal(meta.date, '2026-12-06');
    assert.equal(meta.chainTag, 'cockpit-macos');
    assert.equal(meta.seq, 2);

    const prompt = buildHandoffRestorePrompt('/Users/test/proj/plans/handoffs/HANDOFF_cockpit-macos_relay_2026-12-06.md', {
      chainTag: meta.chainTag,
      seq: meta.seq,
    });
    assert.match(prompt, /Read `\/Users\/test\/proj\/plans\/handoffs\/HANDOFF_cockpit-macos_relay_2026-12-06\.md` \(seq 2, cockpit-macos\) and continue from "Where We're Going"\./);
    assert.match(prompt, /Summarize in 5-8 lines/);
    assert.match(prompt, /Read ONLY the "Must-read" files from Quick Start/);
    assert.match(prompt, /Then wait for my go-ahead\./);
  });

  it('MCP server (src/mcp-server.mjs) runs over stdio, validates file size, and registers handoff', () => {
    const tmp = makeTempDir('cockpit-mcp-');
    try {
      const dataDir = path.join(tmp, 'data');
      const projDir = path.join(tmp, 'my-project');
      const handoffDir = path.join(projDir, 'plans', 'handoffs');
      fs.mkdirSync(handoffDir, { recursive: true });

      const tinyFile = path.join(handoffDir, 'HANDOFF_tiny.md');
      fs.writeFileSync(tinyFile, '# too short\n', 'utf8');

      const goodFile = path.join(handoffDir, 'HANDOFF_cockpit-macos_relay_2026-12-06.md');
      fs.writeFileSync(goodFile, makeSampleHandoffContent(), 'utf8');

      const requests = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'cockpit_register_handoff', arguments: { handoffPath: tinyFile } },
        },
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'cockpit_register_handoff',
            arguments: { handoffPath: goodFile, projectRoot: projDir, sourceConversationId: 'conv-src-1' },
          },
        },
      ];

      const proc = spawnSync(
        process.execPath,
        [path.join(PLUGIN_ROOT, 'src', 'mcp-server.mjs'), `--data-dir=${dataDir}`],
        {
          input: `${requests.map((r) => JSON.stringify(r)).join('\n')}\n`,
          encoding: 'utf8',
          timeout: 5000,
        },
      );
      assert.equal(proc.status, 0, proc.stderr);

      const responses = proc.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      assert.equal(responses.length, 4);
      assert.equal(responses[0].result.serverInfo.name, 'antigravity-cockpit-handoff');
      assert.equal(responses[1].result.tools[0].name, 'cockpit_register_handoff');
      assert.equal(responses[2].result.isError, true);
      assert.equal(responses[3].result.isError, undefined);

      const pending = getActivePendingHandoff(dataDir, projDir);
      assert.ok(pending, 'Pending handoff should be registered');
      assert.equal(pending.chainTag, 'cockpit-macos');
      assert.equal(pending.seq, 2);
      assert.equal(pending.sourceConversationId, 'conv-src-1');

      const list = listProjectHandoffs(projDir);
      assert.equal(list.length, 1);
      assert.equal(list[0].title, 'Implement macOS auto-handoff');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('resolveTargetProjectId handles gitFolder & plain folderUri, rejects sidecar and outside-of-project', async () => {
    const tmp = makeTempDir('cockpit-proj-');
    try {
      const projectsDir = path.join(tmp, 'projects');
      const repoA = path.join(tmp, 'WorkspaceA');
      const repoB = path.join(tmp, 'WorkspaceB');
      const handoffFile = path.join(repoB, 'plans', 'handoffs', 'HANDOFF_test_2026-12-06.md');
      fs.mkdirSync(projectsDir, { recursive: true });
      fs.mkdirSync(repoA, { recursive: true });
      fs.mkdirSync(path.dirname(handoffFile), { recursive: true });
      fs.writeFileSync(handoffFile, makeSampleHandoffContent(), 'utf8');

      fs.writeFileSync(
        path.join(projectsDir, 'sidecar-1.json'),
        JSON.stringify({
          id: 'sidecar-1',
          name: 'antigravity-ru-cockpit/cockpit',
          projectResources: {},
          sidecar: { sidecarId: 'antigravity-ru-cockpit/cockpit' },
        }),
      );
      fs.writeFileSync(
        path.join(projectsDir, 'proj-a.json'),
        JSON.stringify({
          id: 'proj-a',
          name: 'WorkspaceA',
          projectResources: {
            resources: [{ gitFolder: { folderUri: pathToFileURL(repoA).href, defaultBranch: 'main' } }],
          },
        }),
      );
      fs.writeFileSync(
        path.join(projectsDir, 'proj-b.json'),
        JSON.stringify({
          id: 'proj-b',
          name: 'WorkspaceB',
          projectResources: {
            resources: [{ folderUri: pathToFileURL(repoB).href }],
          },
        }),
      );

      // 1. Metadata returns sidecar-1 -> rejected, resolved via handoffPath -> proj-b
      const res1 = await resolveTargetProjectId({
        sourceConversationId: 'conv-1',
        handoffPath: handoffFile,
        projectsDir,
        getConversationMetadata: () => ({
          response: { conversationMetadata: { metadata: { projectId: 'sidecar-1' } } },
        }),
      });
      assert.equal(res1, 'proj-b');

      // 2. Metadata returns outside-of-project -> resolved via workspaceUris -> proj-a
      const res2 = await resolveTargetProjectId({
        sourceConversationId: 'conv-2',
        workspaceUris: [pathToFileURL(repoA).href],
        projectsDir,
        getConversationMetadata: () => ({
          response: { conversationMetadata: { metadata: { projectId: 'outside-of-project' } } },
        }),
      });
      assert.equal(res2, 'proj-a');

      // 3. No matching paths + outside-of-project -> returns empty string (never pseudo-ID)
      const res3 = await resolveTargetProjectId({
        sourceConversationId: 'conv-3',
        projectsDir,
        getConversationMetadata: () => ({
          response: { conversationMetadata: { metadata: { projectId: 'outside-of-project' } } },
        }),
      });
      assert.equal(res3, '');

      assert.equal(
        extractNewConversationId({ response: { newConversation: { conversationId: 'conv-new-1' } } }),
        'conv-new-1',
      );
      assert.equal(
        extractNewConversationId({ response: { new_conversation: { conversation_id: 'conv-new-2' } } }),
        'conv-new-2',
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('SessionStart hook picks up fallback relay once, skips duplicate when UI launched < 15s ago, isolates projects', () => {
    const tmp = makeTempDir('cockpit-ss-');
    try {
      const dataDir = path.join(tmp, 'data');
      const projA = path.join(tmp, 'ProjA');
      const projB = path.join(tmp, 'ProjB');
      fs.mkdirSync(path.join(projA, 'plans', 'handoffs'), { recursive: true });
      fs.mkdirSync(projB, { recursive: true });

      const handoffFile = path.join(projA, 'plans', 'handoffs', 'HANDOFF_cockpit-macos_test_2026-12-06.md');
      fs.writeFileSync(handoffFile, makeSampleHandoffContent(), 'utf8');

      const reg = registerPendingHandoffChecked(dataDir, {
        handoffPath: handoffFile,
        projectRoot: projA,
        sourceConversationId: 'conv-old',
      });
      assert.equal(reg.ok, true);

      // Другой проект не должен захватить эстафету
      const otherOut = handleSessionStart(
        { conversationId: 'conv-b', workspacePaths: [projB] },
        { dataDir },
      );
      assert.deepEqual(otherOut, {});

      // Исходная сессия не должна захватить свою же эстафету
      const sameOut = handleSessionStart(
        { conversationId: 'conv-old', workspacePaths: [projA] },
        { dataDir },
      );
      assert.deepEqual(sameOut, {});

      // Новая сессия в ProjA захватывает эстафету (без metadata — обход паники ScrubInternalFields)
      const newOut = handleSessionStart(
        { conversationId: 'conv-new', workspacePaths: [projA] },
        { dataDir },
      );
      assert.equal(newOut.injectSteps.length, 1);
      assert.equal(newOut.injectSteps[0].systemMessage.metadata, undefined);
      assert.match(newOut.injectSteps[0].systemMessage.systemMessage, /PENDING PROJECT HANDOFF DETECTED/);
      assert.match(newOut.injectSteps[0].systemMessage.systemMessage, /seq 2, cockpit-macos/);

      // Повторное открытие в ProjA уже не получает дубль
      const secondOut = handleSessionStart(
        { conversationId: 'conv-new-2', workspacePaths: [projA] },
        { dataDir },
      );
      assert.deepEqual(secondOut, {});

      // Проверка защиты от дубля при запуске через UI (launchingByUiAtMs < 15s)
      const handoffFile2 = path.join(projA, 'plans', 'handoffs', 'HANDOFF_cockpit-macos_test2_2026-12-06.md');
      fs.writeFileSync(handoffFile2, makeSampleHandoffContent('Second handoff'), 'utf8');
      const reg2 = registerPendingHandoffChecked(dataDir, {
        handoffPath: handoffFile2,
        projectRoot: projA,
        sourceConversationId: 'conv-old-2',
      });
      markPendingHandoffLaunchingByUi(dataDir, reg2.item.id);

      const uiLaunchedOut = handleSessionStart(
        { conversationId: 'conv-from-ui', workspacePaths: [projA] },
        { dataDir },
      );
      assert.deepEqual(uiLaunchedOut, {}); // skipInject сработал
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('PreToolUse, PostInvocation (interrupt + auto-detect fallback + threshold), and PreInvocation duplicate suppressor work', () => {
    const tmp = makeTempDir('cockpit-hooks-');
    try {
      const dataDir = path.join(tmp, 'data');
      const brainDir = path.join(tmp, 'brain');
      const convId = 'conv-active-1';
      const projDir = path.join(tmp, 'MyApp');
      const handoffDir = path.join(projDir, 'plans', 'handoffs');
      fs.mkdirSync(handoffDir, { recursive: true });

      const logDir = path.join(brainDir, convId, '.system_generated', 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const transcriptPath = path.join(logDir, 'transcript.jsonl');

      const stepUser = {
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        user_input: 'Keep working',
        created_at: new Date().toISOString(),
      };
      const stepPlanner = {
        type: 'PLANNER_RESPONSE',
        usage: { input_tokens: 380_000, output_tokens: 2000 },
        model: 'gemini-4-neon-high',
        created_at: new Date().toISOString(),
      };
      fs.writeFileSync(transcriptPath, `${JSON.stringify(stepUser)}\n${JSON.stringify(stepPlanner)}\n`, 'utf8');

      // 1. В норме PreToolUse пропускает субагентов (поле decision: 'allow' обязательно по контракту PreToolUse)
      assert.deepEqual(handlePreToolUse({ conversationId: convId }, { dataDir }), { decision: 'allow' });
      assert.deepEqual(handlePreToolUse({}, { dataDir }), { decision: 'allow' });

      // 2. При нажатии кнопки Handoff Now PreToolUse блокирует субагентов, а PostInvocation впрыскивает экстренную остановку
      const nowMs = Date.now();
      updateSessionState(dataDir, convId, { handoffInterruptAtMs: nowMs, workspacePath: projDir });

      const deny = handlePreToolUse({ conversationId: convId }, { dataDir, nowMs });
      assert.equal(deny.decision, 'deny');

      const postInterrupt = handlePostInvocation(
        { conversationId: convId, transcriptPath, workspacePaths: [projDir], lastUserInput: 'Keep working' },
        { dataDir, brainDir, nowMs },
      );
      assert.equal(postInterrupt.injectSteps?.length, 1);
      assert.equal(postInterrupt.injectSteps[0].systemMessage.metadata, undefined);
      assert.match(postInterrupt.injectSteps[0].systemMessage.systemMessage, /EMERGENCY STOP FROM COCKPIT HANDOFF BUTTON/);

      // 3. Страховочный авто-регистратор: агент записал HANDOFF_*.md, но не вызвал MCP
      const fallbackHandoff = path.join(handoffDir, 'HANDOFF_cockpit-macos_fallback_2026-12-06.md');
      fs.writeFileSync(fallbackHandoff, makeSampleHandoffContent('Fallback auto-detected'), 'utf8');
      fs.appendFileSync(
        transcriptPath,
        `${JSON.stringify({ type: 'TOOL_CALL', tool: 'write_file', args: { Path: fallbackHandoff } })}\n`,
        'utf8',
      );

      handlePostInvocation(
        { conversationId: convId, transcriptPath, workspacePaths: [projDir], lastUserInput: 'STOP CURRENT WORK' },
        { dataDir, brainDir, nowMs: nowMs + 1000 },
      );

      const autoRegistered = getActivePendingHandoff(dataDir, projDir);
      assert.ok(autoRegistered, 'PostInvocation fallback should auto-register written handoff');
      assert.equal(autoRegistered.handoffPath, fs.realpathSync(fallbackHandoff));

      // 4. После завершения эстафеты PreInvocation гасит запоздавшее сообщение кнопки за 0 токенов
      const stateAfter = getSessionState(dataDir, convId);
      assert.ok(stateAfter.handoffCompletedAtMs > 0);
      const suppressed = handlePreInvocation(
        { conversationId: convId, lastUserInput: 'STOP CURRENT WORK. Immediately stop...' },
        { dataDir, nowMs: nowMs + 5000 },
      );
      assert.equal(suppressed.terminationBehavior, 'terminate');
      assert.equal(suppressed.injectSteps?.[0]?.systemMessage?.metadata, undefined);

      // 5. Проверка порога 70% и авто-откладывания (+10% -> 80%) в отдельной беседе
      const convId2 = 'conv-threshold-1';
      const logDir2 = path.join(brainDir, convId2, '.system_generated', 'logs');
      fs.mkdirSync(logDir2, { recursive: true });
      const tp2 = path.join(logDir2, 'transcript.jsonl');
      fs.writeFileSync(
        tp2,
        `${JSON.stringify(stepUser)}\n${JSON.stringify({
          type: 'PLANNER_RESPONSE',
          usage: { input_tokens: 370_000, output_tokens: 2000 },
          model: 'gemini-4-neon-high',
          created_at: new Date().toISOString(),
        })}\n`,
        'utf8',
      );
      const thOut = handlePostInvocation(
        { conversationId: convId2, transcriptPath: tp2, workspacePaths: [projDir], lastUserInput: 'Keep going' },
        { dataDir, brainDir, nowMs },
      );
      assert.equal(thOut.injectSteps?.length, 1);
      assert.equal(thOut.injectSteps[0].systemMessage.metadata, undefined);
      assert.match(thOut.injectSteps[0].systemMessage.systemMessage, /SESSION CONTEXT THRESHOLD REACHED/);

      // Следующая обычная реплика без слов хэндоффа сдвигает порог с 70% до 80%
      const snoozeOut = handlePostInvocation(
        { conversationId: convId2, transcriptPath: tp2, workspacePaths: [projDir], lastUserInput: 'Fix the CSS next' },
        { dataDir, brainDir, nowMs: nowMs + 2000 },
      );
      assert.deepEqual(snoozeOut, {});
      assert.equal(getSessionState(dataDir, convId2).effectiveThresholdPct, 80);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('atomic launch claim prevents duplicate new conversations when multiple panels race, and auto-detects sourceConversationId', () => {
    const tmp = makeTempDir('cockpit-race-');
    try {
      const dataDir = path.join(tmp, 'data');
      const projDir = path.join(tmp, 'ProjectX');
      const handoffDir = path.join(projDir, 'plans', 'handoffs');
      fs.mkdirSync(handoffDir, { recursive: true });
      const handoffFile = path.join(handoffDir, 'HANDOFF_race-test_demo_2026-12-07.md');
      fs.writeFileSync(handoffFile, makeSampleHandoffContent('Race test'), 'utf8');

      // Исходная вкладка нажала Handoff Now (записан handoffInterruptAtMs)
      const nowMs = Date.now();
      updateSessionState(dataDir, 'conv-source-1', {
        workspacePath: projDir,
        handoffInterruptAtMs: nowMs,
      });

      // MCP-вызов пришёл без sourceConversationId — должен сам определить conv-source-1 и погасить прерывание
      const reg = registerPendingHandoffChecked(dataDir, {
        handoffPath: handoffFile,
        projectRoot: projDir,
      });
      assert.equal(reg.ok, true);
      assert.equal(reg.item.sourceConversationId, 'conv-source-1');
      assert.equal(getSessionState(dataDir, 'conv-source-1').handoffInterruptAtMs, 0);

      // Две панели Cockpit одновременно пытаются запустить новую сессию: выигрывает ровно одна
      const claim1 = claimPendingHandoffForLaunch(dataDir, { handoffId: reg.item.id, nowMs });
      const claim2 = claimPendingHandoffForLaunch(dataDir, { handoffId: reg.item.id, nowMs: nowMs + 50 });
      const claimByPath = claimPendingHandoffForLaunch(dataDir, { handoffPath: handoffFile, nowMs: nowMs + 100 });
      assert.equal(claim1.claimed, true);
      assert.equal(claim2.claimed, false);
      assert.equal(claim2.reason, 'already_launching');
      assert.equal(claimByPath.claimed, false);
      assert.equal(claimByPath.reason, 'already_launching');

      // При сбое запуска release освобождает блокировку для повтора
      releasePendingHandoffLaunch(dataDir, reg.item.id);
      const claimRetry = claimPendingHandoffForLaunch(dataDir, { handoffId: reg.item.id, nowMs: nowMs + 200 });
      assert.equal(claimRetry.claimed, true);

      // После успешного создания чата повторный захват навсегда запрещён
      markPendingHandoffLaunchingByUi(dataDir, reg.item.id, 'conv-created-99');
      const claimAfterDone = claimPendingHandoffForLaunch(dataDir, { handoffId: reg.item.id, nowMs: nowMs + 999_999 });
      assert.equal(claimAfterDone.claimed, false);
      assert.equal(claimAfterDone.reason, 'already_consumed');
      assert.equal(claimAfterDone.item?.launchedConversationId, 'conv-created-99');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('prevents duplicate session launch when PostInvocation auto-registers before MCP cockpit_register_handoff', () => {
    const tmp = makeTempDir('cockpit-dup-post-mcp-');
    try {
      const dataDir = path.join(tmp, 'data');
      const brainDir = path.join(tmp, 'brain');
      const projDir = path.join(tmp, 'Video');
      const convId = 'conv-src-handoff';
      const handoffFile = path.join(projDir, 'HANDOFF_standalone-dup_demo_2026-12-14.md');
      const logDir = path.join(brainDir, convId, '.system_generated', 'logs');
      fs.mkdirSync(projDir, { recursive: true });
      fs.mkdirSync(logDir, { recursive: true });

      const t0 = Date.now();
      updateSessionState(dataDir, convId, { handoffInterruptAtMs: t0, workspacePath: projDir });
      fs.writeFileSync(handoffFile, makeSampleHandoffContent('Full H1 Title From File'), 'utf8');

      const transcriptPath = path.join(logDir, 'transcript.jsonl');
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', user_input: 'STOP CURRENT WORK', created_at: new Date(t0).toISOString() }),
          JSON.stringify({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'write_file', args: { Path: handoffFile } }], created_at: new Date(t0 + 2000).toISOString() }),
          JSON.stringify({ type: 'GENERIC', content: `Created file ${handoffFile}`, created_at: new Date(t0 + 3000).toISOString() }),
        ].join('\n') + '\n',
        'utf8',
      );

      // 1. PostInvocation срабатывает сразу после write_file и регистрирует эстафету
      handlePostInvocation(
        { conversationId: convId, transcriptPath, workspacePaths: [projDir], lastUserInput: 'STOP CURRENT WORK' },
        { dataDir, brainDir, nowMs: t0 + 4000 },
      );

      // 2. Панель Cockpit подхватывает запись и запускает первую новую сессию (consumed = true)
      const firstPending = getActivePendingHandoff(dataDir, projDir, undefined, t0 + 5000);
      assert.ok(firstPending, 'First pending handoff must exist after PostInvocation');
      const firstClaim = claimPendingHandoffForLaunch(dataDir, {
        handoffId: firstPending.id,
        handoffPath: firstPending.handoffPath,
        nowMs: t0 + 5000,
      });
      assert.equal(firstClaim.claimed, true);
      markPendingHandoffLaunchingByUi(dataDir, firstPending.id, 'conv-new-first');

      // 3. Спустя 45 секунд агент на следующем ходе вызывает MCP cockpit_register_handoff для того же файла
      const mcpResp = handleJsonRpcMessage(
        {
          jsonrpc: '2.0',
          id: 42,
          method: 'tools/call',
          params: {
            name: 'cockpit_register_handoff',
            arguments: {
              handoffPath: handoffFile,
              projectRoot: projDir,
              title: 'Short MCP Title',
              sourceConversationId: convId,
            },
          },
        },
        { dataDir },
      );
      const mcpPayload = JSON.parse(mcpResp.result.content[0].text);
      assert.equal(mcpPayload.ok, true);
      assert.equal(mcpPayload.alreadyRegistered, true);
      assert.equal(mcpPayload.handoffId, firstPending.id);
      assert.equal(mcpPayload.launchedConversationId, 'conv-new-first');

      // Очередь НЕ должна получить вторую запись и НЕ должна запускать вторую сессию
      assert.equal(getActivePendingHandoff(dataDir, projDir, undefined, t0 + 50_000), null);
      const store = loadPendingHandoffs(dataDir);
      assert.equal(store.items.length, 1);

      // 4. Защита второго эшелона: даже если в pending_handoffs.json вручную оказался дубль по тому же пути,
      // claimPendingHandoffForLaunch обязан отказать с already_consumed
      const rogueId = 'rogue-dup-id';
      store.items.unshift({
        ...store.items[0],
        id: rogueId,
        consumed: false,
        launchingByUiAtMs: 0,
        launchedConversationId: '',
        createdAtEpochMs: t0 + 51_000,
      });
      fs.writeFileSync(getPendingHandoffsPath(dataDir), JSON.stringify(store, null, 2), 'utf8');

      const rogueClaim = claimPendingHandoffForLaunch(dataDir, {
        handoffId: rogueId,
        handoffPath: handoffFile,
        nowMs: t0 + 120_000,
      });
      assert.equal(rogueClaim.claimed, false);
      assert.equal(rogueClaim.reason, 'already_consumed');
      assert.equal(rogueClaim.item?.launchedConversationId, 'conv-new-first');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('all JSON manifests are valid and source files pass syntax check', () => {
    const jsonFiles = ['plugin.json', 'hooks.json', 'mcp_config.json', 'sidecars/cockpit/sidecar.json'];
    for (const rel of jsonFiles) {
      const full = path.join(PLUGIN_ROOT, rel);
      assert.doesNotThrow(() => JSON.parse(fs.readFileSync(full, 'utf8')), `Invalid JSON: ${rel}`);
    }

    const sidecarJson = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'sidecars/cockpit/sidecar.json'), 'utf8'));
    assert.equal(sidecarJson.agent_permissions.allows_user_interactions, true);

    const pluginJson = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
    const mcpJson = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'mcp_config.json'), 'utf8'));
    const toolsList = handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    for (const serverKey of Object.keys(mcpJson.mcpServers || {})) {
      for (const tool of toolsList.result.tools) {
        const fullName = `mcp_${pluginJson.name}_${serverKey}_${tool.name}`;
        assert.match(
          fullName,
          /^[a-zA-Z0-9_-]{1,64}$/,
          `Full MCP tool name exceeds Antigravity 64-char limit (${fullName.length}): ${fullName}`,
        );
      }
    }

    const checkFiles = [
      'src/state/atomic-json.mjs',
      'src/state/settings.mjs',
      'src/state/sessions.mjs',
      'src/state/clipboard.mjs',
      'src/ls/client.mjs',
      'src/handoffs/relay.mjs',
      'src/handoffs/project-resolver.mjs',
      'src/mcp-server.mjs',
      'hooks/session-start.mjs',
      'hooks/pre-invocation.mjs',
      'hooks/post-invocation.mjs',
      'hooks/pre-tool-guard.mjs',
      'sidecars/cockpit/main.mjs',
      'sidecars/cockpit/app.html',
    ];
    for (const rel of checkFiles) {
      const text = fs.readFileSync(path.join(PLUGIN_ROOT, rel), 'utf8');
      assert.equal(/[A-Za-z]:\\Users\\/i.test(text), false, `Found hardcoded Windows user path in ${rel}`);
      if (rel.startsWith('hooks/')) {
        assert.equal(
          /\buser_markdown\s*:/.test(text),
          false,
          `Hook ${rel} must not emit systemMessage.metadata.user_markdown (triggers Antigravity ScrubInternalFields panic)`,
        );
      }
      if (rel.endsWith('.mjs')) {
        execFileSync(process.execPath, ['--check', path.join(PLUGIN_ROOT, rel)], { encoding: 'utf8' });
      }
    }
  });

  it('Windows port: atomic-json USERPROFILE/retry, UTF-8 clipboard, PowerShell LS discovery, and case-insensitive Windows paths', async () => {
    const tmp = makeTempDir('cockpit-win-');
    try {
      // 1. resolveHomeDir respects USERPROFILE before HOME
      assert.equal(
        resolveHomeDir({ USERPROFILE: 'C:\\Users\\Alice', HOME: '/home/alice' }),
        'C:\\Users\\Alice',
      );
      assert.equal(resolveHomeDir({ HOME: '/home/bob' }), '/home/bob');

      // 2. writeJsonAtomic retries on transient Windows EPERM/EBUSY
      const targetJson = path.join(tmp, 'state.json');
      let renameCalls = 0;
      writeJsonAtomic(
        targetJson,
        { ok: true, count: 42 },
        {
          renameSync: (src, dst) => {
            renameCalls += 1;
            if (renameCalls <= 2) {
              const e = new Error('transient lock');
              e.code = renameCalls === 1 ? 'EPERM' : 'EBUSY';
              throw e;
            }
            fs.renameSync(src, dst);
          },
        },
      );
      assert.equal(renameCalls, 3);
      assert.deepEqual(JSON.parse(fs.readFileSync(targetJson, 'utf8')), { ok: true, count: 42 });

      // 3. copyTextToClipboard on win32 sends UTF-8 Base64 to PowerShell Set-Clipboard without mangling Cyrillic
      const cyrillicText = 'Привет, Windows! Кириллица и пути: C:\\Users\\Test\\файл.md';
      let capturedClip = null;
      const clipRes = copyTextToClipboard(cyrillicText, {
        platform: 'win32',
        execFn: (cmd, args, opts) => {
          capturedClip = { cmd, args, opts };
          return '';
        },
      });
      assert.equal(clipRes.ok, true);
      assert.equal(capturedClip.cmd, 'powershell.exe');
      assert.ok(capturedClip.args.some((a) => /Set-Clipboard/i.test(a)));
      const decoded = Buffer.from(capturedClip.opts.input, 'base64').toString('utf8');
      assert.equal(decoded, cyrillicText);

      // 4. fileUriToLocalPath converts file:///C:/... and percent-encoded drive colon
      assert.equal(
        fileUriToLocalPath('file:///C:/Users/Demo/My%20App', { platform: 'win32' }),
        'C:\\Users\\Demo\\My App',
      );
      assert.equal(
        fileUriToLocalPath('file:///c%3A/Users/Demo/Proj', { platform: 'win32' }),
        'c:\\Users\\Demo\\Proj',
      );

      // 5. Case-insensitive Windows project path matching (exact & nested folder)
      const projDir = path.join(tmp, 'MyWinProject');
      const subHandoff = path.join(projDir, 'plans', 'handoffs', 'HANDOFF_win_test_2026-12-21.md');
      fs.mkdirSync(path.dirname(subHandoff), { recursive: true });
      fs.writeFileSync(subHandoff, makeSampleHandoffContent('Windows path test'), 'utf8');

      assert.equal(
        sameProjectRoot(projDir.toLowerCase(), projDir.toUpperCase(), { platform: 'win32' }),
        true,
      );

      const projectsDir = path.join(tmp, 'projects');
      fs.mkdirSync(projectsDir, { recursive: true });
      fs.writeFileSync(
        path.join(projectsDir, 'win-proj.json'),
        JSON.stringify({
          id: 'win-proj',
          name: 'MyWinProject',
          projectResources: {
            resources: [{ folderUri: pathToFileURL(projDir).href }],
          },
        }),
      );
      const resolvedId = await resolveTargetProjectId({
        workspacePath: path.join(projDir, 'subdir').toLowerCase(),
        projectsDir,
      });
      assert.equal(resolvedId, 'win-proj');

      // 6. discoverWindowsLanguageServer parses Get-CimInstance + Get-NetTCPConnection
      const discovered = await discoverWindowsLanguageServer({
        platform: 'win32',
        execFn: (cmd, args) => {
          assert.equal(cmd, 'powershell.exe');
          const script = args.join(' ');
          if (script.includes('Win32_Process')) {
            return JSON.stringify({
              ProcessId: 4321,
              CommandLine: 'language_server_windows_x64.exe --csrf_token=win-secret-token-123',
            });
          }
          if (script.includes('Get-NetTCPConnection')) {
            return JSON.stringify([51234, 51235]);
          }
          return '';
        },
        fetchFn: async (url, opts) => {
          if (url === 'http://127.0.0.1:51235/healthz' && opts.headers['x-codeium-csrf-token'] === 'win-secret-token-123') {
            return { ok: true, status: 200 };
          }
          throw new Error('refused');
        },
      });
      assert.deepEqual(discovered, {
        address: '127.0.0.1:51235',
        csrfToken: 'win-secret-token-123',
        pid: 4321,
        source: 'win32_powershell',
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Windows Cyrillic & spaces: UTF-8 PowerShell encoding, handoff & scratch detection, and isMainScript', async () => {
    const tmp = makeTempDir('cockpit-cyr-');
    try {
      const cyrHome = path.join(tmp, 'Иван Петров');
      const handoffDir = path.join(cyrHome, 'Мой Проект', 'plans', 'handoffs');
      fs.mkdirSync(handoffDir, { recursive: true });
      const handoffFile = path.join(handoffDir, 'HANDOFF_cyr_2026-12-22.md');
      fs.writeFileSync(
        handoffFile,
        `# Handoff Cyrillic Test\n**Date:** 2026-12-22 17:00\n**Chain:** \`cyr\` seq \`1\`\n\n${'Detail line.\n'.repeat(20)}`,
        'utf8',
      );

      // 1) detectWrittenHandoffInTranscript handles Windows paths with Cyrillic + spaces
      const transcriptPath = path.join(tmp, 'transcript.jsonl');
      fs.writeFileSync(
        transcriptPath,
        `${JSON.stringify({ type: 'tool_call', name: 'write_file', args: { Path: handoffFile } })}\n`,
        'utf8',
      );
      const detected = detectWrittenHandoffInTranscript(transcriptPath, 0);
      assert.equal(detected, handoffFile);

      // 2) discoverWindowsLanguageServer forces UTF-8 OutputEncoding in PowerShell commands
      const psCommands = [];
      const foundLs = await discoverWindowsLanguageServer({
        platform: 'win32',
        execFn: (cmd, args) => {
          psCommands.push(args.join(' '));
          if (args.join(' ').includes('Win32_Process')) {
            return JSON.stringify({
              ProcessId: 9999,
              CommandLine: `language_server.exe --app_data_dir "${cyrHome}\\.gemini" --csrf_token=tok-cyr-1`,
            });
          }
          return JSON.stringify([54321]);
        },
        fetchFn: async () => ({ ok: true, status: 200 }),
      });
      assert.equal(foundLs?.csrfToken, 'tok-cyr-1');
      assert.ok(psCommands.length >= 2);
      assert.ok(psCommands.every((s) => s.includes('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8')));

      // 3) TranscriptReader detects scratch project from quoted run_command with Cyrillic + spaces
      const brainDir = path.join(cyrHome, '.gemini', 'antigravity', 'brain');
      const scratchProj = path.join(cyrHome, '.gemini', 'antigravity', 'scratch', 'demo-app');
      fs.mkdirSync(path.join(brainDir, 'conv-cyr', '.system_generated', 'logs'), { recursive: true });
      fs.mkdirSync(scratchProj, { recursive: true });
      fs.writeFileSync(
        path.join(brainDir, 'conv-cyr', '.system_generated', 'logs', 'transcript.jsonl'),
        `${JSON.stringify({
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'run_command', args: { CommandLine: `cd "${scratchProj}"; dir` } }],
        })}\n`,
        'utf8',
      );
      const reader = new TranscriptReader({
        scratchRoot: path.join(cyrHome, '.gemini', 'antigravity', 'scratch'),
      });
      const entry = reader.readIncremental(brainDir, 'conv-cyr');
      assert.equal(entry.suggestedProjectPath.toLowerCase(), scratchProj.toLowerCase());

      // 4) isMainScript handles Cyrillic + spaces path cleanly
      const scriptFile = path.join(cyrHome, 'test-entry.mjs');
      fs.writeFileSync(scriptFile, '// test\n', 'utf8');
      assert.equal(isMainScript(pathToFileURL(scriptFile).href, scriptFile, 'win32'), true);
      assert.equal(isMainScript(pathToFileURL(scriptFile).href, scriptFile.toUpperCase(), 'win32'), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
