import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isStableVersion,
  compareVersions,
  resolveLanguage,
  resolveAllRuntimes,
  RESOLVERS
} from '../scripts/resolve-versions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../runtimes/runtimes.config.json'), 'utf8')
);

function makeMockResponse(body, { status = 200, json = true } = {}) {
  const text = json ? JSON.stringify(body) : String(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return text;
    },
    async json() {
      return JSON.parse(text);
    }
  };
}

function createFixtureFetch(map) {
  return async (url) => {
    for (const [pattern, handler] of Object.entries(map)) {
      if (url.includes(pattern)) {
        if (typeof handler === 'function') return handler(url);
        return handler;
      }
    }
    return makeMockResponse({ error: 'Not mocked: ' + url }, { status: 404 });
  };
}

const RECORDED_FIXTURES = {
  'python.org/api/v2/downloads/release': makeMockResponse([
    { name: 'Python 3.16.0a1' },
    { name: 'Python 3.15.3rc1' },
    { name: 'Python 3.15.2' },
    { name: 'Python 3.14.10' },
    { name: 'Python 3.15.0b2' }
  ]),
  'endoflife.date/api/python.json': makeMockResponse([
    { cycle: '3.15', latest: '3.15.2' },
    { cycle: '3.14', latest: '3.14.10' }
  ]),
  'nodejs.org/dist/index.json': makeMockResponse([
    { version: 'v27.0.0-alpha.0.2.0', lts: false },
    { version: 'v27.0.0-rc.1', lts: false },
    { version: 'v26.13.1', lts: 'Lithium' },
    { version: 'v24.11.0', lts: 'Krypton' }
  ]),
  'SHASUMS256.txt': makeMockResponse(
    '5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864  node-v26.13.1-linux-x64.tar.xz\n',
    { json: false }
  ),
  'endoflife.date/api/nodejs.json': makeMockResponse([
    { cycle: '26', latest: '26.13.1', lts: '2026-10-27' }
  ]),
  'registry.npmjs.org/typescript/latest': makeMockResponse({
    version: '7.0.2',
    dist: {
      tarball: 'https://registry.npmjs.org/typescript/-/typescript-7.0.2.tgz',
      integrity: 'sha512-fakehash=='
    }
  }),
  'repos/microsoft/TypeScript/releases': makeMockResponse([
    { tag_name: 'v7.1.0-beta', prerelease: true, draft: false },
    { tag_name: 'v7.0.2', prerelease: false, draft: false }
  ]),
  'go.dev/dl/?mode=json': makeMockResponse([
    { version: 'go1.28rc1', stable: false, files: [] },
    {
      version: 'go1.27.4',
      stable: true,
      files: [
        { os: 'linux', arch: 'amd64', kind: 'archive', filename: 'go1.27.4.linux-amd64.tar.gz', sha256: 'abc123' }
      ]
    },
    { version: 'go1.26.11', stable: true, files: [] }
  ]),
  'endoflife.date/api/go.json': makeMockResponse([
    { cycle: '1.27', latest: '1.27.4' }
  ]),
  'channel-rust-stable.toml': makeMockResponse(
    `manifest-version = "2"
[pkg.rust]
version = "1.100.1 (20ddd0171 2026-11-25)"

[pkg.rust.target.x86_64-unknown-linux-gnu]
available = true
xz_url = "https://static.rust-lang.org/dist/2026-11-27/rust-1.100.1-x86_64-unknown-linux-gnu.tar.xz"
xz_hash = "rustsha256"
`,
    { json: false }
  ),
  'repos/rust-lang/rust/releases': makeMockResponse([
    { tag_name: '1.101.0-beta.1', prerelease: true, draft: false },
    { tag_name: '1.100.1', prerelease: false, draft: false }
  ]),
  'php.net/releases/?json': makeMockResponse({
    '8': {
      version: '8.6.0',
      source: [{ filename: 'php-8.6.0.tar.xz', sha256: 'phpsha256' }]
    },
    '7': { version: '7.4.33', source: [] }
  }),
  'endoflife.date/api/php.json': makeMockResponse([
    { cycle: '8.6', latest: '8.6.0' }
  ]),
  'ruby-lang.org/en/downloads/releases': makeMockResponse(
    `<table>
      <tr><td>Ruby 4.1.0-preview1</td><td><a href="#">download</a></td></tr>
      <tr><td>Ruby 4.0.10</td><td><a href="#">download</a></td></tr>
      <tr><td>Ruby 3.4.13</td><td><a href="#">download</a></td></tr>
    </table>`,
    { json: false }
  ),
  'endoflife.date/api/ruby.json': makeMockResponse([
    { cycle: '4.0', latest: '4.0.10' }
  ]),
  'api.adoptium.net/v3/info/available_releases': makeMockResponse({
    most_recent_feature_release: 27,
    most_recent_lts: 25
  }),
  'api.adoptium.net/v3/assets/latest/27/hotspot': makeMockResponse([
    {
      version: { semver: '27.0.1+100000004' },
      binary: { package: { link: 'https://adoptium.example/jdk27.tar.gz', checksum: 'javasha256' } }
    }
  ]),
  'endoflife.date/api/eclipse-temurin.json': makeMockResponse([
    { cycle: '27', latest: '27.0.1+4', lts: false }
  ]),
  'ftp.gnu.org/gnu/gcc/': makeMockResponse(
    `<a href="gcc-15.3.0/">gcc-15.3.0/</a><a href="gcc-16.2.0/">gcc-16.2.0/</a><a href="gcc-17.0.0-alpha/">gcc-17.0.0-alpha/</a>`,
    { json: false }
  ),
  'gcc.gnu.org/releases.html': makeMockResponse(
    `<td>GCC 16.2.0</td><td>GCC 16.1.0</td><td>GCC 17.0.0-rc1</td>`,
    { json: false }
  )
};

test('isStableVersion rejects pre-releases and compareVersions orders numerically', () => {
  assert.equal(isStableVersion('3.15.2'), true);
  assert.equal(isStableVersion('v26.13.1'), true);
  assert.equal(isStableVersion('27.0.1+100000004'), true);
  assert.equal(isStableVersion('3.15.0rc1'), false);
  assert.equal(isStableVersion('3.16.0a1'), false);
  assert.equal(isStableVersion('4.1.0-preview1'), false);
  assert.equal(isStableVersion('27.0.0-alpha.0.2.0'), false);
  assert.equal(isStableVersion('1.100.0-nightly'), false);

  assert.ok(compareVersions('3.15.2', '3.14.10') > 0);
  assert.ok(compareVersions('16.2.0', '16.10.0') < 0);
  assert.equal(compareVersions('v26.13.1', '26.13.1'), 0);
});

test('all resolvers resolve highest stable versions and skip pre-releases from recorded fixtures', async () => {
  const fetchImpl = createFixtureFetch(RECORDED_FIXTURES);
  const { lock, failures, updates } = await resolveAllRuntimes({
    config: CONFIG,
    previousLock: { schemaVersion: 1, runtimes: {} },
    fetchImpl,
    retryDelayMs: 1
  });

  assert.equal(failures.length, 0);
  assert.equal(updates.length, 10);
  assert.equal(lock.runtimes.python.version, '3.15.2');
  assert.equal(lock.runtimes.nodejs.version, '26.13.1');
  assert.equal(lock.runtimes.nodejs.checksum, '5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864');
  assert.equal(lock.runtimes.typescript.version, '7.0.2');
  assert.equal(lock.runtimes.go.version, '1.27.4');
  assert.equal(lock.runtimes.go.checksum, 'abc123');
  assert.equal(lock.runtimes.rust.version, '1.100.1');
  assert.equal(lock.runtimes.rust.checksum, 'rustsha256');
  assert.equal(lock.runtimes.php.version, '8.6.0');
  assert.equal(lock.runtimes.php.checksum, 'phpsha256');
  assert.equal(lock.runtimes.ruby.version, '4.0.10');
  assert.equal(lock.runtimes.java.version, '27.0.1+100000004');
  assert.equal(lock.runtimes.c.version, '16.2.0');
  assert.equal(lock.runtimes.cpp.version, '16.2.0');
});

test('every fallback resolver also works independently on recorded fixtures', async () => {
  const fetchImpl = createFixtureFetch(RECORDED_FIXTURES);
  const ctx = { fetchImpl, timeoutMs: 2000, retries: 0 };

  assert.equal((await RESOLVERS['endoflife-python']({}, ctx)).version, '3.15.2');
  assert.equal((await RESOLVERS['endoflife-nodejs']({}, ctx)).version, '26.13.1');
  assert.equal((await RESOLVERS['github-typescript']({}, ctx)).version, '7.0.2');
  assert.equal((await RESOLVERS['endoflife-go']({}, ctx)).version, '1.27.4');
  assert.equal((await RESOLVERS['github-rust']({}, ctx)).version, '1.100.1');
  assert.equal((await RESOLVERS['endoflife-php']({}, ctx)).version, '8.6.0');
  assert.equal((await RESOLVERS['endoflife-ruby']({}, ctx)).version, '4.0.10');
  assert.equal((await RESOLVERS['endoflife-java']({}, ctx)).version, '27.0.1+4');
  assert.equal((await RESOLVERS['gcc-releases-html']({}, ctx)).version, '16.2.0');
});

test('resolvers handle timeouts, bad JSON, and HTTP 429 rate limits without crashing and fall back cleanly', async () => {
  const pythonLang = CONFIG.languages.find((l) => l.id === 'python');

  // 1. Primary returns HTTP 429 rate limit -> falls back to endoflife-python
  const rateLimitedFetch = createFixtureFetch({
    'python.org': () => makeMockResponse({ error: 'rate limit' }, { status: 429 }),
    'endoflife.date/api/python.json': RECORDED_FIXTURES['endoflife.date/api/python.json']
  });
  const res1 = await resolveLanguage(pythonLang, {
    fetchImpl: rateLimitedFetch,
    retries: 1,
    retryDelayMs: 1
  });
  assert.equal(res1.version, '3.15.2');
  assert.ok(res1.source.includes('endoflife.date'));

  // 2. Primary returns bad JSON, fallback times out -> preserves previous lock entry without throwing
  const brokenFetch = async (url, opts) => {
    if (url.includes('python.org')) {
      return makeMockResponse('{not-valid-json', { json: false });
    }
    return new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => reject(new Error('Aborted due to timeout')));
    });
  };
  const res2 = await resolveLanguage(pythonLang, {
    previousEntry: { version: '3.14.10', source: 'prev' },
    fetchImpl: brokenFetch,
    timeoutMs: 25,
    retries: 0,
    retryDelayMs: 1
  });
  assert.equal(res2.version, '3.14.10');
  assert.equal(res2.updated, false);
  assert.ok(res2.error);
});

test('pinnedVersion skips updates and never-downgrade rejects older candidate versions', async () => {
  const goLang = CONFIG.languages.find((l) => l.id === 'go');
  const pinnedLang = { ...goLang, pinnedVersion: '1.26.11' };

  const pinnedRes = await resolveLanguage(pinnedLang, {
    previousEntry: { version: '1.26.11' },
    fetchImpl: createFixtureFetch(RECORDED_FIXTURES)
  });
  assert.equal(pinnedRes.version, '1.26.11');
  assert.equal(pinnedRes.pinned, true);
  assert.equal(pinnedRes.updated, false);

  const downgradeRes = await resolveLanguage(goLang, {
    previousEntry: { version: '1.99.0', source: 'prev' },
    fetchImpl: createFixtureFetch(RECORDED_FIXTURES),
    retries: 0
  });
  assert.equal(downgradeRes.version, '1.99.0');
  assert.equal(downgradeRes.downgradePrevented, true);
  assert.equal(downgradeRes.updated, false);
});
