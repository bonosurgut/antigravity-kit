import { execFileSync } from 'node:child_process';

const WIN32_PS_SCRIPT =
  '$b64 = [Console]::In.ReadToEnd().Trim(); ' +
  '$txt = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64)); ' +
  'Set-Clipboard -Value $txt';

/**
 * Кроссплатформенное копирование строки в системный буфер обмена:
 * - Windows: PowerShell Set-Clipboard с передачей UTF-8 через Base64 по stdin (без порчи кириллицы);
 * - macOS: /usr/bin/pbcopy;
 * - Linux: wl-copy / xclip / xsel.
 */
export function copyTextToClipboard(
  text,
  { execFn = execFileSync, platform = process.platform } = {},
) {
  const value = String(text ?? '');
  if (!value) return { ok: false, error: 'Empty text' };
  try {
    if (platform === 'win32') {
      const b64 = Buffer.from(value, 'utf8').toString('base64');
      execFn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WIN32_PS_SCRIPT],
        {
          input: b64,
          encoding: 'utf8',
          timeout: 5000,
          windowsHide: true,
        },
      );
      return { ok: true };
    }
    if (platform === 'darwin') {
      execFn('/usr/bin/pbcopy', [], {
        input: value,
        encoding: 'utf8',
        timeout: 3000,
      });
      return { ok: true };
    }
    // Linux fallback
    const candidates = [
      ['wl-copy', []],
      ['xclip', ['-selection', 'clipboard']],
      ['xsel', ['--clipboard', '--input']],
    ];
    let lastErr = null;
    for (const [cmd, args] of candidates) {
      try {
        execFn(cmd, args, { input: value, encoding: 'utf8', timeout: 3000 });
        return { ok: true };
      } catch (err) {
        lastErr = err;
      }
    }
    return { ok: false, error: lastErr?.message || 'Clipboard tool not available' };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}
