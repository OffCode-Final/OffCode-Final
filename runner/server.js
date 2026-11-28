/**
 * Isolated Code Execution Runner Service for OffCode.
 *
 * Designed to run inside a non-root Docker container (Dockerfile.runner) as a separate
 * service from the Yjs collaboration server so untrusted code and heavy compilers
 * never destabilize real-time editing/sync.
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const DEFAULT_CONFIG_PATH = path.join(ROOT_DIR, 'runtimes', 'runtimes.config.json');
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024; // 1 MB
export const DEFAULT_TIMEOUT_MS = 10000; // 10s
export const DEFAULT_MAX_CONCURRENT_RUNS = 4;
export const DEFAULT_RATE_LIMIT_MAX = 15;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 1000;
export const DEFAULT_MAX_CODE_BYTES = 256 * 1024; // 256 KB

const IS_LINUX = process.platform === 'linux';
const SAFE_PATH = process.env.RUNNER_PATH || process.env.PATH || '/usr/local/bin:/usr/bin:/bin';

/**
 * Parses a compiler/interpreter --version output into a clean version string.
 */
export function extractInstalledVersion(langId, rawOutput) {
  const text = String(rawOutput || '').trim();
  if (!text) return null;

  switch (langId) {
    case 'python': {
      const m = text.match(/Python\s+(\d+\.\d+\.\d+)/i);
      return m ? m[1] : null;
    }
    case 'nodejs': {
      const m = text.match(/v?(\d+\.\d+\.\d+)/);
      return m ? m[1] : null;
    }
    case 'typescript': {
      const m = text.match(/Version\s+(\d+\.\d+\.\d+)/i) || text.match(/(\d+\.\d+\.\d+)/);
      return m ? m[1] : null;
    }
    case 'go': {
      const m = text.match(/go(\d+\.\d+(?:\.\d+)?)/i);
      return m ? m[1] : null;
    }
    case 'rust': {
      const m = text.match(/rustc\s+(\d+\.\d+\.\d+)/i);
      return m ? m[1] : null;
    }
    case 'php': {
      const m = text.match(/PHP\s+(\d+\.\d+\.\d+)/i);
      return m ? m[1] : null;
    }
    case 'ruby': {
      const m = text.match(/ruby\s+(\d+\.\d+\.\d+)/i);
      return m ? m[1] : null;
    }
    case 'java': {
      // Matches openjdk version "27.0.1" or java version "27.0.1+4"
      const m = text.match(/(?:openjdk|java)\s+version\s+"([^"]+)"/i) || text.match(/(\d+\.\d+\.\d+(?:\+\d+)?)/);
      return m ? m[1] : null;
    }
    case 'c':
    case 'cpp': {
      const m = text.match(/\b(\d+\.\d+\.\d+)\b/);
      return m ? m[1] : null;
    }
    default: {
      const m = text.match(/(\d+\.\d+\.\d+)/);
      return m ? m[1] : null;
    }
  }
}

/**
 * Kills a child process and its process group cleanly across platforms.
 */
function killProcessTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      });
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (_) {
        child.kill('SIGKILL');
      }
    }
  } catch (_) {}
}

/**
 * Runs a single command with strict timeout, output limit, minimal environment, and optional Linux rlimits.
 */
export function runSandboxedCommand(cmd, args, {
  cwd,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  memoryLimitKb = 524288,
  maxProcesses = 64,
  applyLinuxLimits = IS_LINUX
} = {}) {
  return new Promise((resolve) => {
    const start = performance.now();
    const minimalEnv = {
      PATH: SAFE_PATH,
      HOME: cwd,
      TMPDIR: cwd,
      TMP: cwd,
      TEMP: cwd,
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      GOCACHE: path.join(cwd, '.gocache'),
      GOPATH: path.join(cwd, '.gopath'),
      PYTHONDONTWRITEBYTECODE: '1',
      NO_COLOR: '1'
    };

    let spawnCmd = cmd;
    let spawnArgs = args;

    // On Linux, enforce memory, fork-bomb (max user procs), file size, and core dump limits via ulimit
    if (applyLinuxLimits) {
      const escaped = [cmd, ...args]
        .map((part) => `'${String(part).replace(/'/g, `'\\''`)}'`)
        .join(' ');
      const ulimitPrefix = [
        `ulimit -c 0`,
        `ulimit -f 10240`,
        `ulimit -u ${maxProcesses} 2>/dev/null || true`,
        `ulimit -v ${memoryLimitKb} 2>/dev/null || true`
      ].join('; ');
      spawnCmd = '/bin/sh';
      spawnArgs = ['-c', `${ulimitPrefix}; exec ${escaped}`];
    }

    let child;
    try {
      child = spawn(spawnCmd, spawnArgs, {
        cwd,
        env: minimalEnv,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (err) {
      resolve({
        stdout: '',
        stderr: err.message,
        exitCode: 1,
        timedOut: false,
        truncated: false,
        durationMs: Math.round(performance.now() - start)
      });
      return;
    }

    const stdoutChunks = [];
    const stderrChunks = [];
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let stdout = Buffer.concat(stdoutChunks).toString('utf8');
      let stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (truncated) {
        stderr += (stderr && !stderr.endsWith('\n') ? '\n' : '') +
          `[Output truncated: exceeded ${Math.round(maxOutputBytes / 1024)} KB limit]`;
      }
      if (timedOut) {
        stderr += (stderr && !stderr.endsWith('\n') ? '\n' : '') +
          `[Execution timed out after ${(timeoutMs / 1000).toFixed(1)}s]`;
      }
      resolve({
        stdout,
        stderr,
        exitCode: code ?? (timedOut || truncated ? 124 : 1),
        timedOut,
        truncated,
        durationMs: Math.round(performance.now() - start)
      });
    };

    const appendChunk = (targetChunks, chunk) => {
      if (truncated || timedOut) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxOutputBytes - totalBytes;
      if (remaining <= 0) {
        truncated = true;
        killProcessTree(child);
        return;
      }
      if (buf.length > remaining) {
        targetChunks.push(buf.subarray(0, remaining));
        totalBytes += remaining;
        truncated = true;
        killProcessTree(child);
      } else {
        targetChunks.push(buf);
        totalBytes += buf.length;
      }
    };

    child.stdout?.on('data', (chunk) => appendChunk(stdoutChunks, chunk));
    child.stderr?.on('data', (chunk) => appendChunk(stderrChunks, chunk));

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      setTimeout(() => finish(124), 100);
    }, timeoutMs);

    child.on('error', (err) => {
      stderrChunks.push(Buffer.from(err.message));
      finish(1);
    });

    child.on('close', (code) => {
      finish(code);
    });
  });
}

/**
 * Probes the real installed compiler/interpreter versions using --version.
 */
export async function detectInstalledVersions(config, { timeoutMs = 4000 } = {}) {
  const results = {};
  const cache = new Map();

  for (const lang of config.languages || []) {
    const cmdArr = lang.versionCommand;
    if (!Array.isArray(cmdArr) || cmdArr.length === 0) {
      results[lang.id] = { available: false, installedVersion: null, raw: null };
      continue;
    }

    const cacheKey = cmdArr.join(' ');
    if (cache.has(cacheKey)) {
      const cached = cache.get(cacheKey);
      results[lang.id] = {
        available: cached.available,
        installedVersion: extractInstalledVersion(lang.id, cached.raw),
        raw: cached.raw
      };
      continue;
    }

    const res = await runSandboxedCommand(cmdArr[0], cmdArr.slice(1), {
      cwd: os.tmpdir(),
      timeoutMs,
      maxOutputBytes: 65536,
      applyLinuxLimits: false
    });

    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const installedVersion = res.exitCode === 0 ? extractInstalledVersion(lang.id, combined) : null;
    const available = res.exitCode === 0 && Boolean(installedVersion);
    cache.set(cacheKey, { available, raw: combined });

    results[lang.id] = {
      available,
      installedVersion,
      raw: combined || null
    };
  }

  return results;
}

/**
 * Determines Java main class name from source code or filename.
 */
function resolveJavaClassName(code, fallback = 'Main') {
  const publicMatch = String(code).match(/\bpublic\s+(?:final\s+|abstract\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)/);
  if (publicMatch) return publicMatch[1];
  const anyMatch = String(code).match(/\bclass\s+([A-Za-z_][A-Za-z0-9_]*)/);
  return anyMatch ? anyMatch[1] : fallback;
}

/**
 * Resolves a language definition from config by id or filename extension.
 */
export function findLanguageConfig(config, languageOrExt) {
  const key = String(languageOrExt || '').trim().toLowerCase().replace(/^\./, '');
  return (config.languages || []).find(
    (l) => l.id === key || (l.extensions || []).includes(key)
  ) || null;
}

/**
 * Executes source code for a configured language in an isolated temp workspace.
 */
export async function executeLanguageCode({
  config,
  language,
  filename,
  code,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  installedVersions = null
}) {
  const ext = filename && filename.includes('.') ? filename.split('.').pop().toLowerCase() : '';
  const lang = findLanguageConfig(config, language) || findLanguageConfig(config, ext);
  if (!lang) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `Unsupported language: ${language || ext || 'unknown'}`,
      durationMs: 0,
      timedOut: false,
      truncated: false,
      stage: 'validate',
      version: null
    };
  }

  const versionsMap = installedVersions || (await detectInstalledVersions(config));
  const versionInfo = versionsMap[lang.id];
  if (!versionInfo?.available) {
    return {
      ok: false,
      unavailable: true,
      exitCode: 1,
      stdout: '',
      stderr: `${lang.name} runtime is not installed in this runner environment.`,
      durationMs: 0,
      timedOut: false,
      truncated: false,
      stage: 'validate',
      version: null
    };
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offcode-run-'));
  try {
    const outDir = path.join(workDir, 'out');
    fs.mkdirSync(outDir, { recursive: true });

    let chosenExt = ext && (lang.extensions || []).includes(ext) ? ext : lang.extensions[0];
    let baseName = 'main';
    let mainClass = 'Main';

    if (lang.id === 'java') {
      mainClass = resolveJavaClassName(code, 'Main');
      baseName = mainClass;
    }

    const srcFileName = `${baseName}.${chosenExt}`;
    const srcPath = path.join(workDir, srcFileName);
    const outBin = path.join(outDir, process.platform === 'win32' ? 'program.exe' : 'program');
    const outJs = path.join(outDir, `${baseName}.js`);

    fs.writeFileSync(srcPath, String(code ?? ''), 'utf8');

    const vars = {
      '{file}': srcPath,
      '{out}': outBin,
      '{outDir}': outDir,
      '{outJs}': outJs,
      '{mainClass}': mainClass,
      '{dir}': workDir
    };

    const substitute = (arr) => arr.map((token) => vars[token] ?? token);

    let totalDuration = 0;
    const isHeavy = Boolean(lang.heavy) || lang.id === 'go';
    const compileMemKb = isHeavy ? 1572864 : 786432;
    const runMemKb = lang.id === 'java' ? 1048576 : 524288;

    if (Array.isArray(lang.compileCommand) && lang.compileCommand.length > 0) {
      const compileParts = substitute(lang.compileCommand);
      const compileRes = await runSandboxedCommand(compileParts[0], compileParts.slice(1), {
        cwd: workDir,
        timeoutMs: Math.max(timeoutMs, 15000),
        maxOutputBytes,
        memoryLimitKb: compileMemKb,
        maxProcesses: 64
      });
      totalDuration += compileRes.durationMs;

      if (compileRes.exitCode !== 0 || compileRes.timedOut || compileRes.truncated) {
        return {
          ok: false,
          language: lang.id,
          version: versionInfo.installedVersion,
          stdout: compileRes.stdout,
          stderr: compileRes.stderr,
          exitCode: compileRes.exitCode,
          durationMs: totalDuration,
          timedOut: compileRes.timedOut,
          truncated: compileRes.truncated,
          stage: 'compile'
        };
      }
    }

    const runParts = substitute(lang.runCommand);
    const runRes = await runSandboxedCommand(runParts[0], runParts.slice(1), {
      cwd: workDir,
      timeoutMs,
      maxOutputBytes,
      memoryLimitKb: runMemKb,
      maxProcesses: 64
    });
    totalDuration += runRes.durationMs;

    return {
      ok: runRes.exitCode === 0 && !runRes.timedOut && !runRes.truncated,
      language: lang.id,
      version: versionInfo.installedVersion,
      stdout: runRes.stdout,
      stderr: runRes.stderr,
      exitCode: runRes.exitCode,
      durationMs: totalDuration,
      timedOut: runRes.timedOut,
      truncated: runRes.truncated,
      stage: 'run'
    };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch (_) {}
  }
}

/**
 * Creates the HTTP runner server with concurrency limits and per-user rate limiting.
 */
export function createRunnerServer({
  port = parseInt(process.env.PORT || '8080', 10),
  host = process.env.HOST || '0.0.0.0',
  configPath = process.env.RUNTIMES_CONFIG || DEFAULT_CONFIG_PATH,
  maxConcurrentRuns = DEFAULT_MAX_CONCURRENT_RUNS,
  rateLimitMax = DEFAULT_RATE_LIMIT_MAX,
  rateLimitWindowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES
} = {}) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  let cachedVersions = null;
  let versionsCheckedAt = null;
  let activeRuns = 0;
  const rateBuckets = new Map();

  const refreshVersions = async () => {
    cachedVersions = await detectInstalledVersions(config);
    versionsCheckedAt = new Date().toISOString();
    return cachedVersions;
  };

  const checkRateLimit = (key) => {
    const now = Date.now();
    const bucket = rateBuckets.get(key) || [];
    const recent = bucket.filter((ts) => now - ts < rateLimitWindowMs);
    if (recent.length >= rateLimitMax) {
      rateBuckets.set(key, recent);
      return false;
    }
    recent.push(now);
    rateBuckets.set(key, recent);
    return true;
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      if (!cachedVersions) await refreshVersions();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        service: 'offcode-runner',
        activeRuns,
        maxConcurrentRuns,
        checkedAt: versionsCheckedAt,
        availableLanguages: Object.entries(cachedVersions)
          .filter(([, v]) => v.available)
          .map(([id]) => id)
      }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/versions') {
      if (!cachedVersions || url.searchParams.get('refresh') === '1') {
        await refreshVersions();
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        checkedAt: versionsCheckedAt,
        versions: cachedVersions
      }, null, 2));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/run') {
      const clientKey = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || 'anon';
      const bodyChunks = [];
      let totalBody = 0;

      req.on('data', (chunk) => {
        totalBody += chunk.length;
        if (totalBody > DEFAULT_MAX_CODE_BYTES + 16384) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Payload exceeds 256 KB limit' }));
          req.destroy();
          return;
        }
        bodyChunks.push(chunk);
      });

      req.on('end', async () => {
        if (res.writableEnded) return;
        let payload;
        try {
          payload = JSON.parse(Buffer.concat(bodyChunks).toString('utf8') || '{}');
        } catch (_) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid JSON request body' }));
          return;
        }

        const rateKey = String(payload.userId || clientKey);
        if (!checkRateLimit(rateKey)) {
          res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '10' });
          res.end(JSON.stringify({ ok: false, error: 'Rate limit exceeded. Please wait a few seconds before running again.' }));
          return;
        }

        if (activeRuns >= maxConcurrentRuns) {
          res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '2' });
          res.end(JSON.stringify({ ok: false, error: 'Runner busy (max concurrent runs reached). Try again shortly.' }));
          return;
        }

        if (!cachedVersions) await refreshVersions();
        activeRuns += 1;
        try {
          const reqTimeout = Math.min(Math.max(Number(payload.timeoutMs) || timeoutMs, 1000), 15000);
          const result = await executeLanguageCode({
            config,
            language: payload.language,
            filename: payload.filename,
            code: payload.code,
            timeoutMs: reqTimeout,
            maxOutputBytes,
            installedVersions: cachedVersions
          });
          res.writeHead(result.unavailable ? 503 : 200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        } finally {
          activeRuns = Math.max(0, activeRuns - 1);
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
  });

  const start = () => new Promise((resolve, reject) => {
    server.once('error', reject);
    refreshVersions()
      .catch(() => {})
      .finally(() => {
        server.listen(port, host, () => resolve({ server, port, host }));
      });
  });

  const stop = () => new Promise((resolve) => {
    server.close(() => resolve());
  });

  return { server, start, stop, refreshVersions };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  const runner = createRunnerServer();
  runner.start().then(({ port }) => {
    console.log(`[offcode-runner] Listening on port ${port}`);
  });
}
