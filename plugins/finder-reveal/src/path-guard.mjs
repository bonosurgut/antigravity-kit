import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SAFE_OPEN_EXTENSIONS = new Set([
  '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.pdf',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg',
  '.mp4', '.mov', '.mkv', '.webm', '.mp3', '.wav', '.m4a',
  '.md', '.txt', '.csv', '.json', '.yaml', '.yml', '.html', '.htm',
  '.zip', '.tar', '.gz',
]);

export const BLOCKED_OPEN_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.ps1', '.vbs', '.msi',
  '.com', '.scr', '.pif', '.reg', '.hta', '.wsf', '.wsh', '.lnk', '.sh',
]);

function toComparablePath(filePath, platform = process.platform) {
  const slashed = String(filePath || '').replace(/\\/g, '/');
  const trimmed =
    slashed.length > 1 && !/^[A-Za-z]:\/$/.test(slashed)
      ? slashed.replace(/\/+$/, '')
      : slashed;
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} КБ`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} МБ`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

export function shortenHome(absPath, homeDir = os.homedir(), { platform = process.platform } = {}) {
  const normAbs = path.resolve(String(absPath || ''));
  const normHome = path.resolve(String(homeDir || os.homedir()));
  const cmpAbs = toComparablePath(normAbs, platform);
  const cmpHome = toComparablePath(normHome, platform);
  if (cmpAbs === cmpHome) return '~';
  const homePrefix = cmpHome.endsWith('/') ? cmpHome : `${cmpHome}/`;
  if (cmpAbs.startsWith(homePrefix)) {
    const absSlashed = normAbs.replace(/\\/g, '/');
    const rel = absSlashed.slice(homePrefix.length);
    return `~/${rel}`;
  }
  return normAbs;
}

/**
 * Validates that targetPath is a real existing file or directory inside homeDir
 * (resolving symlinks so a symlink inside ~ cannot escape outside ~).
 * On Windows (win32), comparison is case-insensitive and handles both `/` and `\`.
 */
export function validateSafeUserPath(
  targetPath,
  { homeDir = os.homedir(), platform = process.platform } = {},
) {
  const raw = String(targetPath || '').trim();
  if (!raw) {
    return { ok: false, error: 'Путь к файлу не указан.' };
  }

  let expanded = raw;
  if (expanded === '~' || expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    expanded = path.join(homeDir, expanded.slice(2));
  }
  const normalizedExpanded = platform === 'win32' ? expanded.replace(/\//g, '\\') : expanded;
  const isAbs =
    platform === 'win32'
      ? path.win32.isAbsolute(normalizedExpanded) || path.isAbsolute(expanded)
      : path.isAbsolute(expanded);
  if (!isAbs) {
    return { ok: false, error: 'Нужен абсолютный путь к файлу.' };
  }

  const resolvedExpanded = path.resolve(expanded);
  if (!fs.existsSync(resolvedExpanded)) {
    return { ok: false, error: `Файл или папка не найдены: ${raw}` };
  }

  let realTarget;
  let realHome;
  try {
    realTarget = fs.realpathSync(resolvedExpanded);
    realHome = fs.realpathSync(path.resolve(homeDir));
  } catch (err) {
    return { ok: false, error: `Не удалось проверить путь: ${err?.message || String(err)}` };
  }

  const cmpTarget = toComparablePath(realTarget, platform);
  const cmpHome = toComparablePath(realHome, platform);
  const homePrefix = cmpHome.endsWith('/') ? cmpHome : `${cmpHome}/`;
  const isInsideHome = cmpTarget === cmpHome || cmpTarget.startsWith(homePrefix);
  if (!isInsideHome) {
    return { ok: false, error: 'Разрешено открывать только файлы внутри домашней папки пользователя.' };
  }

  const stat = fs.statSync(realTarget);
  const isDirectory = stat.isDirectory();
  const ext = isDirectory ? '' : path.extname(realTarget).toLowerCase();
  const canOpen = isDirectory || (SAFE_OPEN_EXTENSIONS.has(ext) && !BLOCKED_OPEN_EXTENSIONS.has(ext));

  return {
    ok: true,
    path: realTarget,
    name: path.basename(realTarget),
    dir: path.dirname(realTarget),
    shortDir: shortenHome(path.dirname(realTarget), realHome, { platform }),
    sizeBytes: isDirectory ? null : stat.size,
    sizeText: isDirectory ? 'папка' : formatBytes(stat.size),
    isDirectory,
    ext,
    canOpen,
  };
}
