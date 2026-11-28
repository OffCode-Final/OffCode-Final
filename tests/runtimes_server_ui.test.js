import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyncServer } from '../server/index.js';
import { createRuntimesManager } from '../server/runtimes.js';
import {
  createRunnerServer,
  executeLanguageCode,
  detectInstalledVersions
} from '../runner/server.js';
import { runUpdateDryRun } from '../scripts/update-runtimes.js';
import { getRuntimeBadgeModel, isRunnableFile } from '../client/src/utils/runtimes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'runtimes', 'runtimes.config.json'), 'utf8')
);

test('Runner sandbox strips host secrets, deletes temp dir, enforces timeout and 1 MB output cap', async () => {
  process.env.OFFCODE_TEST_SECRET_DO_NOT_LEAK = 'super-secret-value-123';
  const versions = await detectInstalledVersions(CONFIG);
  assert.equal(versions.nodejs.available, true);

  // 1. Secret env isolation + temp dir cleanup check
  const tmpBefore = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('offcode-run-')));
  const envRes = await executeLanguageCode({
    config: CONFIG,
    language: 'nodejs',
    filename: 'env.js',
    code: 'console.log(JSON.stringify({ secret: process.env.OFFCODE_TEST_SECRET_DO_NOT_LEAK || null, cwd: process.cwd() }));',
    installedVersions: versions
  });
  const tmpAfter = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('offcode-run-')));
  delete process.env.OFFCODE_TEST_SECRET_DO_NOT_LEAK;

  assert.equal(envRes.ok, true);
  const parsed = JSON.parse(envRes.stdout.trim());
  assert.equal(parsed.secret, null);
  assert.equal(tmpAfter.size, tmpBefore.size);

  // 2. Infinite loop timeout enforcement
  const loopRes = await executeLanguageCode({
    config: CONFIG,
    language: 'nodejs',
    filename: 'loop.js',
    code: 'while (true) {}',
    timeoutMs: 600,
    installedVersions: versions
  });
  assert.equal(loopRes.ok, false);
  assert.equal(loopRes.timedOut, true);

  // 3. Output limit truncation (set small limit 4 KB to test quickly, same code path as 1 MB)
  const floodRes = await executeLanguageCode({
    config: CONFIG,
    language: 'nodejs',
    filename: 'flood.js',
    code: 'process.stdout.write("X".repeat(20000));',
    maxOutputBytes: 4096,
    installedVersions: versions
  });
  assert.equal(floodRes.ok, false);
  assert.equal(floodRes.truncated, true);
  assert.ok(Buffer.byteLength(floodRes.stdout, 'utf8') <= 4096);
});

test('GET /api/runtimes and POST /api/run handle unconfigured runner and live runner', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offcode-srv-test-'));

  // A. Without RUNNER_URL configured -> graceful offline/unconfigured mode
  const fakeResolveAll = async ({ config }) => ({
    lock: {
      schemaVersion: 1,
      generatedAt: '2026-11-28T20:00:00.000Z',
      runtimes: Object.fromEntries(
        config.languages.map((l) => [l.id, { id: l.id, version: l.id === 'python' ? '3.15.2' : '1.0.0', source: 'mock' }])
      )
    },
    updates: [],
    failures: []
  });

  const mgrOffline = createRuntimesManager({
    runnerUrl: '',
    resolveAllFn: fakeResolveAll,
    autoStartJob: false
  });
  const srvOffline = createSyncServer({
    port: 0,
    dataDir: tmpDir,
    verbose: false,
    runtimesManager: mgrOffline
  });
  const startedOffline = await srvOffline.start();
  const baseUrl1 = `http://127.0.0.1:${startedOffline.server.address().port}`;

  try {
    const rtRes = await fetch(`${baseUrl1}/api/runtimes`);
    assert.equal(rtRes.status, 200);
    const rtJson = await rtRes.json();
    assert.equal(rtJson.runnerConfigured, false);
    assert.equal(rtJson.runnerHealthy, false);
    const py = rtJson.runtimes.find((r) => r.id === 'python');
    assert.equal(py.available, true);
    assert.equal(py.installedVersion, '3.14.2');
    assert.equal(py.latestVersion, '3.15.2');
    assert.equal(py.upToDate, false);

    // UI badge helper checks against live /api/runtimes payload
    const pyBadge = getRuntimeBadgeModel('main.py', rtJson);
    assert.equal(pyBadge.label, 'Python 3.14.2');
    assert.equal(pyBadge.badgeText, 'Update scheduled');

    const goBadge = getRuntimeBadgeModel('main.go', rtJson);
    assert.equal(goBadge.badgeText, 'Runner needed');
    assert.equal(isRunnableFile('main.rs'), true);

    // POST /api/run returns 503 gracefully when runner is not configured
    const runRes = await fetch(`${baseUrl1}/api/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'go', filename: 'main.go', code: 'package main' })
    });
    assert.equal(runRes.status, 503);
    const runJson = await runRes.json();
    assert.equal(runJson.unavailable, true);
  } finally {
    await srvOffline.stop();
  }

  // B. With live runner server connected -> /api/runtimes reports real version & /api/run executes code
  const runner = createRunnerServer({ port: 0, rateLimitMax: 20 });
  const startedRunner = await runner.start();
  const runnerPort = startedRunner.server.address().port;
  const runnerBase = `http://127.0.0.1:${runnerPort}`;

  const mgrOnline = createRuntimesManager({
    runnerUrl: runnerBase,
    resolveAllFn: async ({ config }) => ({
      lock: {
        schemaVersion: 1,
        generatedAt: '2026-11-28T20:00:00.000Z',
        runtimes: Object.fromEntries(
          config.languages.map((l) => [
            l.id,
            {
              id: l.id,
              version: l.id === 'nodejs' ? process.version.replace(/^v/, '') : '1.0.0',
              source: 'mock'
            }
          ])
        )
      },
      updates: [],
      failures: []
    }),
    autoStartJob: false
  });
  const srvOnline = createSyncServer({
    port: 0,
    dataDir: tmpDir,
    verbose: false,
    runtimesManager: mgrOnline
  });
  const startedOnline = await srvOnline.start();
  const baseUrl2 = `http://127.0.0.1:${startedOnline.server.address().port}`;

  try {
    const rtRes = await fetch(`${baseUrl2}/api/runtimes?refresh=1`);
    assert.equal(rtRes.status, 200);
    const rtJson = await rtRes.json();
    assert.equal(rtJson.runnerHealthy, true);
    const nodeRt = rtJson.runtimes.find((r) => r.id === 'nodejs');
    assert.equal(nodeRt.installedVersion, process.version.replace(/^v/, ''));
    assert.equal(nodeRt.upToDate, true);

    const nodeBadge = getRuntimeBadgeModel('app.js', rtJson);
    assert.equal(nodeBadge.badgeText, 'Latest');

    const runRes = await fetch(`${baseUrl2}/api/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'nodejs',
        filename: 'hello.js',
        code: 'console.log("hi-from-runner");',
        userId: 'test-user'
      })
    });
    assert.equal(runRes.status, 200);
    const runJson = await runRes.json();
    assert.equal(runJson.ok, true);
    assert.ok(runJson.stdout.includes('hi-from-runner'));
  } finally {
    await srvOnline.stop();
    await runner.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Auto-update dry run with fake newer version handles full pass and partial smoke failure', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offcode-upd-test-'));
  const lockPath = path.join(tmpDir, 'runtimes.lock.json');
  const prevLock = {
    schemaVersion: 1,
    generatedAt: '2026-11-27T00:00:00.000Z',
    runtimes: {
      python: { id: 'python', version: '3.15.1', url: 'https://python.org/3.15.1', source: 'test' },
      nodejs: { id: 'nodejs', version: '26.13.0', url: 'https://nodejs.org/26.13.0', source: 'test' },
      typescript: { id: 'typescript', version: '7.0.2', url: 'https://npmjs.org/7.0.2', source: 'test' },
      go: { id: 'go', version: '1.27.4', url: 'https://go.dev/1.27.4', source: 'test' },
      rust: { id: 'rust', version: '1.100.0', url: 'https://rust-lang.org/1.100.0', source: 'test' },
      php: { id: 'php', version: '8.6.0', url: 'https://php.net/8.6.0', source: 'test' },
      ruby: { id: 'ruby', version: '4.0.10', url: 'https://ruby-lang.org/4.0.10', source: 'test' },
      java: { id: 'java', version: '27.0.1+100000004', url: 'https://adoptium.net/27', source: 'test' },
      c: { id: 'c', version: '16.2.0', url: 'https://gnu.org/16.2.0', source: 'test' },
      cpp: { id: 'cpp', version: '16.2.0', url: 'https://gnu.org/16.2.0', source: 'test' }
    }
  };
  fs.writeFileSync(lockPath, JSON.stringify(prevLock, null, 2));

  const fakeNewerFetch = async (url) => {
    const ok = (body, json = true) => ({
      ok: true,
      status: 200,
      async text() {
        return json ? JSON.stringify(body) : String(body);
      }
    });
    if (url.includes('python.org')) return ok([{ name: 'Python 3.15.9' }]);
    if (url.includes('nodejs.org/dist/index.json')) return ok([{ version: 'v26.13.1', lts: 'Lithium' }]);
    if (url.includes('SHASUMS256.txt')) return ok('deadbeef  node-v26.13.1-linux-x64.tar.xz', false);
    if (url.includes('registry.npmjs.org/typescript')) return ok({ version: '7.0.2', dist: {} });
    if (url.includes('go.dev/dl')) return ok([{ version: 'go1.27.4', stable: true, files: [] }]);
    if (url.includes('channel-rust-stable.toml')) return ok('[pkg.rust]\nversion = "1.101.0 (abc 2026-11-29)"', false);
    if (url.includes('php.net')) return ok({ '8': { version: '8.6.0', source: [] } });
    if (url.includes('ruby-lang.org')) return ok('<td>Ruby 4.0.10</td>', false);
    if (url.includes('available_releases')) return ok({ most_recent_feature_release: 27 });
    if (url.includes('assets/latest/27')) return ok([{ version: { semver: '27.0.1+100000004' }, binary: { package: {} } }]);
    if (url.includes('ftp.gnu.org')) return ok('<a href="gcc-16.2.0/">gcc-16.2.0/</a>', false);
    return { ok: false, status: 404, async text() { return ''; } };
  };

  try {
    // Dry run where python & nodejs pass, but rust fails smoke test
    const dryRun = await runUpdateDryRun({
      lockPath,
      fixtureFetch: fakeNewerFetch,
      simulateSmokeReport: {
        results: [
          { id: 'python', passed: true, checks: [] },
          { id: 'nodejs', passed: true, checks: [] },
          { id: 'rust', passed: false, checks: [{ name: 'hello_world', ok: false, exitCode: 1 }] }
        ]
      },
      writeLock: true
    });

    assert.equal(dryRun.hasUpdates, true);
    assert.equal(dryRun.partialDeploy, true);
    assert.equal(dryRun.shouldDeploy, false);
    assert.deepEqual(
      dryRun.acceptedUpdates.map((u) => `${u.id}:${u.from}->${u.to}`),
      ['python:3.15.1->3.15.9', 'nodejs:26.13.0->26.13.1']
    );
    assert.equal(dryRun.rejectedUpdates.length, 1);
    assert.equal(dryRun.rejectedUpdates[0].id, 'rust');
    assert.equal(dryRun.rejectedUpdates[0].kept, '1.100.0');
    assert.equal(dryRun.finalLock.runtimes.rust.version, '1.100.0');
    assert.equal(dryRun.finalLock.runtimes.python.version, '3.15.9');
    assert.match(dryRun.commitMessage, /^chore\(runtimes\): python 3\.15\.1 -> 3\.15\.9, nodejs 26\.13\.0 -> 26\.13\.1$/);
    assert.match(dryRun.summary, /Failed Updates/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
