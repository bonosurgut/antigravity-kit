import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveHomeDir } from '../state/atomic-json.mjs';

const LS_SERVICE_PREFIX = '/exa.language_server_pb.LanguageServerService/';

export function parseCsrfFromCommandLine(commandLine) {
  if (typeof commandLine !== 'string' || !commandLine) return '';
  const match = commandLine.match(/--csrf_token(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"']+))/i);
  return ((match && (match[1] || match[2] || match[3])) || '').trim();
}

/**
 * 1) Быстрый поиск живого LanguageServerService по файлам ~/.gemini/antigravity/daemon/hub_*.json (~2 мс).
 */
export async function discoverFromDaemonFiles({
  daemonDir,
  fetchFn = globalThis.fetch,
  pingTimeoutMs = 800,
  env = process.env,
} = {}) {
  const dir = daemonDir || path.join(resolveHomeDir(env), '.gemini', 'antigravity', 'daemon');
  let entries;
  try {
    if (!fs.existsSync(dir)) return null;
    entries = fs
      .readdirSync(dir)
      .filter((name) => /^hub_\d+\.json$/i.test(name))
      .map((name) => {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        return { full, mtimeMs: st.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 8);
  } catch {
    return null;
  }

  for (const item of entries) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(item.full, 'utf8'));
    } catch {
      continue;
    }
    const port = Number(parsed?.httpPort || parsed?.port);
    const csrfToken = String(parsed?.csrfToken || '').trim();
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || !csrfToken) {
      continue;
    }
    const address = `127.0.0.1:${port}`;
    try {
      const res = await fetchFn(`http://${address}/healthz`, {
        method: 'GET',
        headers: { 'x-codeium-csrf-token': csrfToken },
        signal: AbortSignal.timeout(pingTimeoutMs),
      });
      if (res && res.ok) {
        return {
          address,
          csrfToken,
          pid: Number(parsed?.pid) || 0,
          source: 'daemon_file',
        };
      }
    } catch {
      // проверяем следующий файл hub_*.json
    }
  }

  return null;
}

/**
 * 2a) Резервный поиск процесса language_server на Windows через PowerShell:
 * Get-CimInstance Win32_Process (извлечение --csrf_token) + Get-NetTCPConnection -State Listen (порты).
 */
export async function discoverWindowsLanguageServer({
  execFn = execFileSync,
  fetchFn = globalThis.fetch,
  pingTimeoutMs = 800,
  env = process.env,
  platform = process.platform,
} = {}) {
  if (platform !== 'win32') return null;

  let procOut = '';
  try {
    const psProcCmd =
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Where-Object { $_.Name -like '*language_server*' -or $_.CommandLine -like '*language_server*' } | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress";
    procOut = execFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psProcCmd],
      { encoding: 'utf8', timeout: 4000, windowsHide: true },
    );
  } catch {
    return null;
  }

  const trimmedOut = String(procOut || '').trim();
  if (!trimmedOut) return null;

  let parsedProcs;
  try {
    parsedProcs = JSON.parse(trimmedOut);
  } catch {
    return null;
  }
  const procs = Array.isArray(parsedProcs) ? parsedProcs : parsedProcs ? [parsedProcs] : [];
  const fallbackEnvToken = String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim();

  for (const proc of procs) {
    const pid = Number(proc?.ProcessId || proc?.pid || 0);
    const cmd = String(proc?.CommandLine || proc?.commandLine || '');
    const csrfToken = parseCsrfFromCommandLine(cmd) || fallbackEnvToken;
    if (!Number.isInteger(pid) || pid <= 0 || !csrfToken) continue;

    let portsOut = '';
    try {
      const psPortCmd =
        `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-NetTCPConnection -State Listen -OwningProcess ${pid} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort | ConvertTo-Json -Compress`;
      portsOut = execFn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psPortCmd],
        { encoding: 'utf8', timeout: 4000, windowsHide: true },
      );
    } catch {
      continue;
    }

    const ports = new Set();
    const rawPorts = String(portsOut || '').trim();
    if (rawPorts) {
      try {
        const parsedPorts = JSON.parse(rawPorts);
        const portList = Array.isArray(parsedPorts) ? parsedPorts : [parsedPorts];
        for (const p of portList) {
          const port = Number(p);
          if (Number.isInteger(port) && port > 0 && port <= 65535) ports.add(port);
        }
      } catch {
        for (const line of rawPorts.split(/\r?\n/)) {
          const port = Number(line.trim());
          if (Number.isInteger(port) && port > 0 && port <= 65535) ports.add(port);
        }
      }
    }

    for (const port of ports) {
      const address = `127.0.0.1:${port}`;
      try {
        const res = await fetchFn(`http://${address}/healthz`, {
          method: 'GET',
          headers: { 'x-codeium-csrf-token': csrfToken },
          signal: AbortSignal.timeout(pingTimeoutMs),
        });
        if (res && res.ok) {
          return { address, csrfToken, pid, source: 'win32_powershell' };
        }
      } catch {
        // пробуем следующий порт
      }
    }
  }

  return null;
}

/**
 * 2b) Резервный поиск процесса language_server на macOS / Linux через ps + lsof.
 */
export async function discoverPosixLanguageServer({
  execFn = execFileSync,
  fetchFn = globalThis.fetch,
  pingTimeoutMs = 800,
  env = process.env,
  platform = process.platform,
} = {}) {
  if (platform === 'win32') return null;

  let psOut = '';
  try {
    const uid = typeof process.getuid === 'function' ? String(process.getuid()) : '';
    const args = uid ? ['-u', uid, '-o', 'pid=,command='] : ['-axo', 'pid=,command='];
    psOut = execFn('/bin/ps', args, { encoding: 'utf8', timeout: 2500 });
  } catch {
    return null;
  }

  const fallbackEnvToken = String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  const lines = String(psOut || '').split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || !/language_server/i.test(trimmed)) continue;
    const m = trimmed.match(/^(\d+)\s+([\s\S]+)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const cmd = m[2];
    const csrfToken = parseCsrfFromCommandLine(cmd) || fallbackEnvToken;
    if (!pid || !csrfToken) continue;

    let lsofOut = '';
    try {
      lsofOut = execFn('/usr/sbin/lsof', ['-Pan', '-p', String(pid), '-iTCP', '-sTCP:LISTEN'], {
        encoding: 'utf8',
        timeout: 2500,
      });
    } catch {
      continue;
    }

    const ports = new Set();
    for (const lLine of String(lsofOut || '').split(/\r?\n/)) {
      const pm = lLine.match(/:(\d+)\s+\(LISTEN\)/i);
      if (pm) {
        const port = Number(pm[1]);
        if (Number.isInteger(port) && port > 0 && port <= 65535) {
          ports.add(port);
        }
      }
    }

    for (const port of ports) {
      const address = `127.0.0.1:${port}`;
      try {
        const res = await fetchFn(`http://${address}/healthz`, {
          method: 'GET',
          headers: { 'x-codeium-csrf-token': csrfToken },
          signal: AbortSignal.timeout(pingTimeoutMs),
        });
        if (res && res.ok) {
          return { address, csrfToken, pid, source: 'posix_ps_lsof' };
        }
      } catch {
        // пробуем следующий порт
      }
    }
  }

  return null;
}

export async function discoverLanguageServer(options = {}) {
  const fromDaemon = await discoverFromDaemonFiles(options);
  if (fromDaemon) return fromDaemon;
  const platform = options.platform || process.platform;
  if (platform === 'win32') {
    return discoverWindowsLanguageServer({ ...options, platform });
  }
  return discoverPosixLanguageServer({ ...options, platform });
}

export class LanguageServerClient {
  constructor(options = {}) {
    this.env = options.env || process.env;
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.discoverFn = options.discoverFn || discoverLanguageServer;
    this.timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 2000;
    this.rediscoverCooldownMs =
      Number(options.rediscoverCooldownMs) >= 0 ? Number(options.rediscoverCooldownMs) : 10_000;
    this.nowFn = options.nowFn || (() => Date.now());

    this.cachedEndpoint = null;
    this.lastDiscoveryAttemptMs = 0;
    this.discoveryPromise = null;
  }

  invalidateEndpoint() {
    this.cachedEndpoint = null;
  }

  async resolveEndpoint() {
    if (this.cachedEndpoint) {
      return this.cachedEndpoint;
    }

    const envAddr = String(this.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
    const envToken = String(this.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
    if (envAddr && envToken) {
      this.cachedEndpoint = {
        address: envAddr.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
        csrfToken: envToken,
        source: 'env',
      };
      return this.cachedEndpoint;
    }

    if (this.discoveryPromise) {
      return this.discoveryPromise;
    }

    const now = this.nowFn();
    if (this.lastDiscoveryAttemptMs > 0 && now - this.lastDiscoveryAttemptMs < this.rediscoverCooldownMs) {
      return null;
    }

    this.lastDiscoveryAttemptMs = now;
    this.discoveryPromise = (async () => {
      try {
        const discovered = await this.discoverFn({ fetchFn: this.fetchFn, env: this.env });
        if (discovered && discovered.address && discovered.csrfToken) {
          this.cachedEndpoint = {
            address: String(discovered.address).replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
            csrfToken: String(discovered.csrfToken),
            source: discovered.source || 'discovery',
          };
          return this.cachedEndpoint;
        }
      } catch {
        // ignore discovery error
      } finally {
        this.discoveryPromise = null;
      }
      return null;
    })();

    return this.discoveryPromise;
  }

  async callRpc(methodName, body = {}, options = {}) {
    const endpoint = await this.resolveEndpoint();
    if (!endpoint) {
      return {
        ok: false,
        errorCode: 'LS_UNAVAILABLE',
        error: 'Local Antigravity server not found.',
      };
    }

    const url = `http://${endpoint.address}${LS_SERVICE_PREFIX}${methodName}`;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : this.timeoutMs;

    try {
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': endpoint.csrfToken,
        },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res || !res.ok) {
        if (endpoint.source !== 'env' || (res && (res.status === 401 || res.status === 403 || res.status >= 500))) {
          this.invalidateEndpoint();
        }
        return {
          ok: false,
          errorCode: 'HTTP_ERROR',
          status: res ? res.status : 0,
          error: `HTTP ${res ? res.status : 'unknown'} calling ${methodName}`,
        };
      }

      const data = await res.json();
      return { ok: true, data };
    } catch (err) {
      this.invalidateEndpoint();
      return {
        ok: false,
        errorCode: 'NETWORK_OR_TIMEOUT',
        error: err?.message || String(err),
      };
    }
  }
}
