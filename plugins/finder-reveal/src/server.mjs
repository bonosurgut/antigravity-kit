import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { validateSafeUserPath } from './path-guard.mjs';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const APP_RESOURCE_URI = 'ui://finder-reveal/card.html';

const INLINE_CARD_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

function resolveCardHtmlPath(options = {}) {
  if (options.cardHtmlPath) return path.resolve(options.cardHtmlPath);
  if (process.env.FINDER_REVEAL_HTML && process.env.FINDER_REVEAL_HTML.trim()) {
    return path.resolve(process.env.FINDER_REVEAL_HTML.trim());
  }
  return path.resolve(__dirname, '..', 'ui', 'dist', 'card.html');
}

function loadCardHtml(htmlPath) {
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return '<!doctype html><html><body style="font-family:system-ui;padding:12px;">Card UI not built. Run npm run build.</body></html>';
}

export function toWindowsPath(targetPath) {
  return path.win32.normalize(String(targetPath || '').replace(/\//g, '\\'));
}

/**
 * Запускает explorer.exe на Windows.
 * Особенность Windows: explorer.exe часто возвращает код выхода 1 даже при успешном открытии окна —
 * такой код не считается ошибкой, если процесс не был убит сигналом и сам бинарник успешно запустился.
 */
export async function runExplorerCommand(
  args,
  { execFileFn = execFileAsync, windowsVerbatimArguments = false } = {},
) {
  const execOpts = windowsVerbatimArguments
    ? { timeout: 10_000, windowsVerbatimArguments: true }
    : { timeout: 10_000 };
  try {
    await execFileFn('explorer.exe', args, execOpts);
  } catch (err) {
    if (err && err.code === 1 && !err.killed && !err.signal) {
      return;
    }
    throw err;
  }
}

export async function defaultRunReveal(
  targetPath,
  { platform = process.platform, execFileFn = execFileAsync } = {},
) {
  if (platform === 'win32') {
    const winPath = toWindowsPath(targetPath);
    if (/\s/.test(winPath) && !winPath.includes('"')) {
      await runExplorerCommand([`/select,"${winPath}"`], {
        execFileFn,
        windowsVerbatimArguments: true,
      });
    } else {
      await runExplorerCommand([`/select,${winPath}`], { execFileFn });
    }
    return;
  }
  if (platform === 'darwin') {
    await execFileFn('/usr/bin/open', ['-R', targetPath], { timeout: 10_000 });
    return;
  }
  await execFileFn('xdg-open', [path.dirname(targetPath)], { timeout: 10_000 });
}

export async function defaultRunOpenFile(
  targetPath,
  { platform = process.platform, execFileFn = execFileAsync } = {},
) {
  if (platform === 'win32') {
    const winPath = toWindowsPath(targetPath);
    await runExplorerCommand([winPath], { execFileFn });
    return;
  }
  if (platform === 'darwin') {
    await execFileFn('/usr/bin/open', [targetPath], { timeout: 10_000 });
    return;
  }
  await execFileFn('xdg-open', [targetPath], { timeout: 10_000 });
}

export function createFinderRevealServer(options = {}) {
  const cardHtmlPath = resolveCardHtmlPath(options);
  const platform = options.platform || process.platform;
  const execFileFn = options.execFileFn || execFileAsync;
  const runReveal =
    options.runReveal ||
    (options.runOpen
      ? (targetPath) => options.runOpen(['-R', targetPath])
      : (targetPath) => defaultRunReveal(targetPath, { platform, execFileFn }));
  const runOpenFile =
    options.runOpenFile ||
    (options.runOpen
      ? (targetPath) => options.runOpen([targetPath])
      : (targetPath) => defaultRunOpenFile(targetPath, { platform, execFileFn }));
  const pathOptions = {
    ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    platform,
  };

  const isWin = platform === 'win32';
  const isMac = platform === 'darwin';
  const revealBtnLabel = isWin
    ? 'Показать в Проводнике'
    : isMac
      ? 'Показать в Finder'
      : 'Показать в папке';
  const revealedStatusLabel = isWin
    ? 'Открыто в Проводнике'
    : isMac
      ? 'Открыто в Finder'
      : 'Папка открыта';
  const fileManagerAccusative = isWin ? 'Проводник' : isMac ? 'Finder' : 'файловый менеджер';

  const server = new McpServer({
    name: 'finder-reveal',
    version: '1.0.0',
  });

  server.registerResource(
    'File Reveal Card',
    APP_RESOURCE_URI,
    {
      title: 'File Reveal Card',
      description: 'Compact inline artifact card with Reveal in macOS Finder / Windows Explorer button.',
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadCardHtml(cardHtmlPath),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    }),
  );

  server.registerTool(
    'show_file_card',
    {
      title: 'Показать карточку файла (Finder / Проводник)',
      description:
        'Render a compact inline card in chat for a generated artifact or file with one-click "Показать в Finder" (macOS) / "Показать в Проводнике" (Windows), "Открыть", and "Копировать путь" buttons.',
      inputSchema: {
        path: z.string().describe('Absolute path to the file or folder inside the user home directory.'),
        label: z.string().optional().describe('Optional short title shown instead of the raw filename.'),
      },
      _meta: INLINE_CARD_META,
    },
    async (args = {}) => {
      const check = validateSafeUserPath(args.path, pathOptions);
      if (!check.ok) {
        return {
          isError: true,
          content: [{ type: 'text', text: check.error }],
          structuredContent: { ok: false, error: check.error, path: String(args.path || '') },
        };
      }
      const displayLabel = String(args.label || '').trim() || check.name;
      const payload = {
        ...check,
        label: displayLabel,
        platform,
        revealLabel: revealBtnLabel,
        revealedText: revealedStatusLabel,
      };
      return {
        content: [
          {
            type: 'text',
            text: `Artifact card ready: ${displayLabel} (${check.path}, ${check.sizeText})`,
          },
        ],
        structuredContent: payload,
      };
    },
  );

  server.registerTool(
    'reveal_in_finder',
    {
      title: revealBtnLabel,
      description: 'Reveal a validated local file or folder in macOS Finder (open -R) or Windows Explorer (explorer.exe /select,<path>).',
      inputSchema: {
        path: z.string().describe('Absolute path to reveal in Finder or Windows Explorer.'),
      },
      _meta: APP_ONLY_META,
    },
    async (args = {}) => {
      const check = validateSafeUserPath(args.path, pathOptions);
      if (!check.ok) {
        return {
          isError: true,
          content: [{ type: 'text', text: check.error }],
          structuredContent: { ok: false, error: check.error },
        };
      }
      try {
        await runReveal(check.path);
        return {
          content: [{ type: 'text', text: `${revealedStatusLabel}: ${check.path}` }],
          structuredContent: { ok: true, path: check.path },
        };
      } catch (err) {
        const message = `Не удалось открыть ${fileManagerAccusative}: ${err?.message || String(err)}`;
        return {
          isError: true,
          content: [{ type: 'text', text: message }],
          structuredContent: { ok: false, error: message },
        };
      }
    },
  );

  server.registerTool(
    'open_file',
    {
      title: 'Открыть файл',
      description: 'Open a validated non-executable document/media file or folder with the default app in Windows / macOS.',
      inputSchema: {
        path: z.string().describe('Absolute path to open.'),
      },
      _meta: APP_ONLY_META,
    },
    async (args = {}) => {
      const check = validateSafeUserPath(args.path, pathOptions);
      if (!check.ok) {
        return {
          isError: true,
          content: [{ type: 'text', text: check.error }],
          structuredContent: { ok: false, error: check.error },
        };
      }
      if (!check.canOpen) {
        const message = `Прямой запуск файла типа «${check.ext || 'без расширения'}» запрещён в целях безопасности — используйте «${revealBtnLabel}».`;
        return {
          isError: true,
          content: [{ type: 'text', text: message }],
          structuredContent: { ok: false, error: message },
        };
      }
      try {
        await runOpenFile(check.path);
        return {
          content: [{ type: 'text', text: `Opened: ${check.path}` }],
          structuredContent: { ok: true, path: check.path },
        };
      } catch (err) {
        const message = `Не удалось открыть файл: ${err?.message || String(err)}`;
        return {
          isError: true,
          content: [{ type: 'text', text: message }],
          structuredContent: { ok: false, error: message },
        };
      }
    },
  );

  return server;
}

function isMainScript(importMetaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false;
  let resolvedArgv = path.resolve(argv1);
  let resolvedMeta = fileURLToPath(importMetaUrl);
  const realFn = fs.realpathSync.native || fs.realpathSync;
  try {
    resolvedArgv = realFn(resolvedArgv);
  } catch {
    // ignore
  }
  try {
    resolvedMeta = realFn(resolvedMeta);
  } catch {
    // ignore
  }
  return platform === 'win32'
    ? resolvedArgv.toLowerCase() === resolvedMeta.toLowerCase()
    : resolvedArgv === resolvedMeta;
}

const isMainModule = isMainScript(import.meta.url);

if (isMainModule) {
  const server = createFinderRevealServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
