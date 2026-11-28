/**
 * Server-side Runtime Version Tracker & Remote Execution Proxy for OffCode.
 *
 * - Periodically checks official upstream sources (startup + every 6 hours) with caching & timeouts.
 * - Never crashes the Yjs sync server if upstream APIs or RUNNER_URL are offline/slow.
 * - Exposes GET /api/runtimes and POST /api/run.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareVersions,
  loadJsonIfExists,
  resolveAllRuntimes
} from '../scripts/resolve-versions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const RUNNER_PROBE_TTL_MS = 60 * 1000;
const UPSTREAM_CACHE_TTL_MS = 10 * 60 * 1000;

export function readPyodidePythonVersion(pyodideLockPath) {
  const lock = loadJsonIfExists(pyodideLockPath, null);
  return lock?.info?.python || null;
}

export function createRuntimesManager({
  configPath = process.env.RUNTIMES_CONFIG || path.join(ROOT_DIR, 'runtimes', 'runtimes.config.json'),
  lockPath = process.env.RUNTIMES_LOCK || path.join(ROOT_DIR, 'runtimes', 'runtimes.lock.json'),
  pyodideLockPath = path.join(ROOT_DIR, 'client', 'public', 'pyodide', 'pyodide-lock.json'),
  runnerUrl = process.env.RUNNER_URL || '',
  checkIntervalMs = SIX_HOURS_MS,
  resolveAllFn = resolveAllRuntimes,
  fetchImpl = globalThis.fetch,
  autoStartJob = true
} = {}) {
  const config = loadJsonIfExists(configPath, { languages: [] });
  let lockData = loadJsonIfExists(lockPath, { schemaVersion: 1, runtimes: {} });

  let latestSnapshot = null; // { checkedAt, runtimes: { [id]: entry }, failures }
  let latestCheckedAtMs = 0;
  let refreshPromise = null;

  let runnerSnapshot = null; // { healthy, checkedAt, versions }
  let runnerCheckedAtMs = 0;
  let intervalHandle = null;

  const normalizedRunnerUrl = String(runnerUrl || '').trim().replace(/\/+$/, '');

  async function refreshLatestVersions({ force = false } = {}) {
    const nowMs = Date.now();
    if (!force && latestSnapshot && nowMs - latestCheckedAtMs < UPSTREAM_CACHE_TTL_MS) {
      return latestSnapshot;
    }
    if (refreshPromise) return refreshPromise;

    refreshPromise = (async () => {
      try {
        lockData = loadJsonIfExists(lockPath, lockData);
        const result = await resolveAllFn({
          config,
          previousLock: lockData,
          fetchImpl,
          timeoutMs: 8000,
          retries: 1
        });
        latestSnapshot = {
          checkedAt: result.lock.generatedAt,
          runtimes: result.lock.runtimes,
          failures: result.failures || []
        };
        latestCheckedAtMs = Date.now();
        return latestSnapshot;
      } catch (err) {
        console.warn('[Runtimes] Background version check failed:', err?.message || err);
        if (!latestSnapshot) {
          latestSnapshot = {
            checkedAt: lockData?.generatedAt || null,
            runtimes: lockData?.runtimes || {},
            failures: [{ id: 'all', error: err?.message || String(err) }]
          };
        }
        return latestSnapshot;
      } finally {
        refreshPromise = null;
      }
    })();

    return refreshPromise;
  }

  async function probeRunner({ force = false } = {}) {
    if (!normalizedRunnerUrl) {
      return { configured: false, healthy: false, checkedAt: null, versions: {} };
    }

    const nowMs = Date.now();
    if (!force && runnerSnapshot && nowMs - runnerCheckedAtMs < RUNNER_PROBE_TTL_MS) {
      return { configured: true, ...runnerSnapshot };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Runner probe timeout')), 2500);
    try {
      const res = await fetchImpl(`${normalizedRunnerUrl}/versions`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      runnerSnapshot = {
        healthy: true,
        checkedAt: data.checkedAt || new Date().toISOString(),
        versions: data.versions || {}
      };
      runnerCheckedAtMs = Date.now();
    } catch (err) {
      runnerSnapshot = {
        healthy: false,
        checkedAt: new Date().toISOString(),
        versions: {},
        error: err?.message || String(err)
      };
      runnerCheckedAtMs = Date.now();
    } finally {
      clearTimeout(timer);
    }

    return { configured: true, ...runnerSnapshot };
  }

  async function getRuntimesPayload({ refresh = false } = {}) {
    lockData = loadJsonIfExists(lockPath, lockData);
    const [latest, runner] = await Promise.all([
      refreshLatestVersions({ force: refresh }),
      probeRunner({ force: refresh })
    ]);

    const pyodidePython = readPyodidePythonVersion(pyodideLockPath);
    const checkedAt = latest?.checkedAt || lockData?.generatedAt || new Date().toISOString();

    const runtimes = (config.languages || []).map((lang) => {
      const lockEntry = lockData?.runtimes?.[lang.id] || {};
      const latestEntry = latest?.runtimes?.[lang.id] || lockEntry;
      const runnerEntry = runner.healthy ? runner.versions?.[lang.id] : null;

      let installedVersion = null;
      let available = false;
      let executionMode = lang.runnerMode || 'remote';

      if (runnerEntry?.available && runnerEntry.installedVersion) {
        installedVersion = runnerEntry.installedVersion;
        available = true;
        executionMode = 'remote';
      } else if (lang.id === 'python' && pyodidePython) {
        installedVersion = pyodidePython;
        available = true;
        executionMode = 'offline-wasm';
      } else if (lang.id === 'nodejs') {
        installedVersion = 'Browser JS';
        available = true;
        executionMode = 'offline-worker';
      } else {
        installedVersion = null;
        available = false;
        executionMode = runner.configured ? 'remote-offline' : 'remote-unconfigured';
      }

      const latestVersion = latestEntry?.version || lockEntry?.version || null;
      const lockedVersion = lockEntry?.version || null;

      let upToDate = false;
      if (installedVersion && latestVersion && /^\d/.test(installedVersion)) {
        upToDate = compareVersions(installedVersion, latestVersion) >= 0;
      }

      return {
        id: lang.id,
        name: lang.name,
        extensions: lang.extensions || [],
        installedVersion,
        browserVersion: lang.id === 'python' ? pyodidePython : (lang.id === 'nodejs' ? 'Browser JS' : null),
        lockedVersion,
        latestVersion,
        upToDate,
        checkedAt: latestEntry?.checkedAt || checkedAt,
        source: latestEntry?.source || lockEntry?.source || null,
        available,
        executionMode,
        heavy: Boolean(lang.heavy),
        policy: lang.policy || 'stable',
        pinnedVersion: lang.pinnedVersion || null
      };
    });

    return {
      checkedAt,
      runnerConfigured: runner.configured,
      runnerHealthy: runner.healthy,
      runtimes
    };
  }

  function startBackgroundJob() {
    if (intervalHandle) return;
    // Non-blocking initial check
    refreshLatestVersions({ force: true }).catch(() => {});
    intervalHandle = setInterval(() => {
      refreshLatestVersions({ force: true }).catch(() => {});
    }, checkIntervalMs);
    if (typeof intervalHandle.unref === 'function') {
      intervalHandle.unref();
    }
  }

  function stopBackgroundJob() {
    if (intervalHandle) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
  }

  if (autoStartJob) {
    startBackgroundJob();
  }

  // Rate limit bucket for /api/run proxy
  const runRateBuckets = new Map();
  const RATE_MAX = 15;
  const RATE_WINDOW_MS = 60 * 1000;

  async function proxyRunRequest(req, res) {
    const chunks = [];
    let bodyBytes = 0;
    const maxBodyBytes = 280 * 1024;

    req.on('data', (chunk) => {
      bodyBytes += chunk.length;
      if (bodyBytes > maxBodyBytes) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Code payload exceeds 256 KB limit.' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', async () => {
      if (res.writableEnded) return;
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid JSON request body' }));
        return;
      }

      const clientKey = String(
        payload.userId || req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || 'anon'
      );
      const now = Date.now();
      const recent = (runRateBuckets.get(clientKey) || []).filter((t) => now - t < RATE_WINDOW_MS);
      if (recent.length >= RATE_MAX) {
        runRateBuckets.set(clientKey, recent);
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '10' });
        res.end(JSON.stringify({ ok: false, error: 'Rate limit exceeded. Please wait before running again.' }));
        return;
      }
      recent.push(now);
      runRateBuckets.set(clientKey, recent);

      if (!normalizedRunnerUrl) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: false,
          unavailable: true,
          error: 'Remote runner service is not configured (RUNNER_URL not set). Python, JS, and HTML continue to run offline in your browser.'
        }));
        return;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('Remote runner timed out')), 20000);
      try {
        const upstreamRes = await fetchImpl(`${normalizedRunnerUrl}/run`, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            language: payload.language,
            filename: payload.filename,
            code: payload.code,
            userId: clientKey,
            timeoutMs: payload.timeoutMs
          })
        });
        const text = await upstreamRes.text();
        res.writeHead(upstreamRes.status, { 'Content-Type': 'application/json' });
        res.end(text);
      } catch (err) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: false,
          unavailable: true,
          error: `Remote runner is unreachable (${err?.message || 'network error'}). Offline Python, JS, and HTML remain available.`
        }));
      } finally {
        clearTimeout(timer);
      }
    });
  }

  return {
    getRuntimesPayload,
    refreshLatestVersions,
    probeRunner,
    proxyRunRequest,
    startBackgroundJob,
    stopBackgroundJob
  };
}
