#!/usr/bin/env node
/**
 * Official-source version resolver for OffCode runtimes.
 *
 * Rules:
 * - Never hardcodes version numbers.
 * - Ignores alpha, beta, rc, dev, nightly, snapshot, ea, preview builds.
 * - Uses semver-style numeric comparisons and never downgrades.
 * - Uses timeouts, retries with backoff, and fallback official sources.
 * - Extracts download URLs and checksums where provided by official sources.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const DEFAULT_CONFIG_PATH = path.join(ROOT_DIR, 'runtimes', 'runtimes.config.json');
export const DEFAULT_LOCK_PATH = path.join(ROOT_DIR, 'runtimes', 'runtimes.lock.json');

const PRE_RELEASE_RE = /(?:^|[-._+])(alpha|beta|rc|dev|nightly|snapshot|pre|preview|ea|canary|next|a\d+|b\d+)(?:$|[-._+\d])/i;
const SHORT_PY_PRE_RE = /\d+(a|b|rc)\d+/i;

/**
 * Returns true if a version string represents a stable release (no pre-release markers).
 */
export function isStableVersion(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (PRE_RELEASE_RE.test(trimmed)) return false;
  if (SHORT_PY_PRE_RE.test(trimmed.split('+')[0])) return false;
  // Must start with optional v/go and at least major.minor or major
  return /^(?:v|go)?\d+(?:\.\d+){0,3}(?:\+\d+.*)?$/i.test(trimmed);
}

/**
 * Normalizes a version string into numeric core parts + optional build number.
 */
export function parseVersion(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^Python\s+/i, '');
  cleaned = cleaned.replace(/^go(?=\d)/i, '');
  cleaned = cleaned.replace(/^v(?=\d)/i, '');
  // Strip trailing commit info like "1.100.1 (20ddd0171 2026-11-25)"
  cleaned = cleaned.split(/\s+/)[0];

  const [corePart, buildPart] = cleaned.split('+');
  if (!/^\d+(?:\.\d+)*$/.test(corePart)) return null;

  const parts = corePart.split('.').map((n) => parseInt(n, 10));
  while (parts.length < 3) parts.push(0);

  let buildNum = 0;
  if (buildPart) {
    const m = buildPart.match(/^(\d+)/);
    if (m) buildNum = parseInt(m[1], 10);
  }

  return {
    normalized: corePart + (buildPart ? `+${buildPart}` : ''),
    core: corePart,
    parts,
    buildNum
  };
}

/**
 * Compares two version strings numerically.
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;

  const maxLen = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < maxLen; i++) {
    const va = pa.parts[i] ?? 0;
    const vb = pb.parts[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return pa.buildNum - pb.buildNum;
}

/**
 * Fetch wrapper with timeout, retries, and rate-limit awareness.
 */
export async function fetchWithRetry(url, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  retries = 2,
  retryDelayMs = 350,
  expect = 'json',
  headers = {}
} = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'OffCode-Runtime-Resolver/1.0',
          Accept: expect === 'json' ? 'application/json, text/plain;q=0.9, */*;q=0.8' : 'text/plain, text/html, */*',
          ...headers
        }
      });

      if (res.status === 429 || res.status >= 500) {
        const err = new Error(`HTTP ${res.status} from ${url}`);
        err.status = res.status;
        throw err;
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${url}`);
        err.status = res.status;
        err.fatal = res.status >= 400 && res.status < 500 && res.status !== 429;
        throw err;
      }

      if (expect === 'json') {
        const text = await res.text();
        try {
          return JSON.parse(text);
        } catch (parseErr) {
          throw new Error(`Invalid JSON from ${url}: ${parseErr.message}`);
        }
      }
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (err?.fatal || attempt === retries) break;
      const delay = retryDelayMs * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, delay));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/**
 * Individual official resolver implementations.
 * Each returns: { version, url, checksum, source }
 */
export const RESOLVERS = {
  'python-org': async (_lang, ctx) => {
    const apiUrl = 'https://www.python.org/api/v2/downloads/release/?is_published=true';
    const releases = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(releases)) throw new Error('Unexpected python.org response');

    const stable = releases
      .map((r) => {
        const m = String(r?.name || '').match(/^Python\s+(\d+\.\d+\.\d+)$/);
        return m ? { version: m[1], release: r } : null;
      })
      .filter((x) => x && isStableVersion(x.version))
      .sort((a, b) => compareVersions(b.version, a.version));

    if (stable.length === 0) throw new Error('No stable Python release found on python.org');
    const top = stable[0].version;
    const tarballUrl = `https://www.python.org/ftp/python/${top}/Python-${top}.tar.xz`;
    return {
      version: top,
      url: tarballUrl,
      checksum: null,
      source: apiUrl
    };
  },

  'endoflife-python': async (_lang, ctx) => {
    const apiUrl = 'https://endoflife.date/api/python.json';
    const cycles = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(cycles)) throw new Error('Unexpected endoflife.date python response');

    const stable = cycles
      .map((c) => String(c?.latest || '').trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (stable.length === 0) throw new Error('No stable Python release in endoflife.date');
    const top = stable[0];
    return {
      version: top,
      url: `https://www.python.org/ftp/python/${top}/Python-${top}.tar.xz`,
      checksum: null,
      source: apiUrl
    };
  },

  'nodejs-dist': async (lang, ctx) => {
    const apiUrl = 'https://nodejs.org/dist/index.json';
    const list = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(list)) throw new Error('Unexpected nodejs.org/dist/index.json');

    const policy = lang?.policy || 'stable';
    const candidates = list
      .filter((entry) => {
        const raw = String(entry?.version || '').replace(/^v/, '');
        if (!isStableVersion(raw)) return false;
        if (policy === 'lts') return Boolean(entry?.lts);
        return true;
      })
      .map((entry) => String(entry.version).replace(/^v/, ''))
      .sort((a, b) => compareVersions(b, a));

    if (candidates.length === 0) throw new Error('No matching Node.js release found');
    const top = candidates[0];
    const filename = `node-v${top}-linux-x64.tar.xz`;
    let checksum = null;
    try {
      const shasums = await fetchWithRetry(`https://nodejs.org/dist/v${top}/SHASUMS256.txt`, {
        ...ctx,
        expect: 'text'
      });
      const line = shasums.split(/\r?\n/).find((l) => l.endsWith(` ${filename}`));
      if (line) checksum = line.trim().split(/\s+/)[0];
    } catch (_) {
      // Checksum fetch is best-effort if SHASUMS256.txt fails transiently
    }

    return {
      version: top,
      url: `https://nodejs.org/dist/v${top}/${filename}`,
      checksum,
      source: apiUrl
    };
  },

  'endoflife-nodejs': async (lang, ctx) => {
    const apiUrl = 'https://endoflife.date/api/nodejs.json';
    const cycles = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(cycles)) throw new Error('Unexpected endoflife.date nodejs response');

    const policy = lang?.policy || 'stable';
    const stable = cycles
      .filter((c) => (policy === 'lts' ? Boolean(c?.lts) : true))
      .map((c) => String(c?.latest || '').trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (stable.length === 0) throw new Error('No Node.js release in endoflife.date');
    const top = stable[0];
    return {
      version: top,
      url: `https://nodejs.org/dist/v${top}/node-v${top}-linux-x64.tar.xz`,
      checksum: null,
      source: apiUrl
    };
  },

  'npm-typescript': async (_lang, ctx) => {
    const apiUrl = 'https://registry.npmjs.org/typescript/latest';
    const pkg = await fetchWithRetry(apiUrl, ctx);
    const version = String(pkg?.version || '').trim();
    if (!isStableVersion(version)) {
      throw new Error(`Invalid or pre-release TypeScript version: ${version}`);
    }
    return {
      version,
      url: pkg?.dist?.tarball || `https://registry.npmjs.org/typescript/-/typescript-${version}.tgz`,
      checksum: pkg?.dist?.integrity || pkg?.dist?.shasum || null,
      source: apiUrl
    };
  },

  'github-typescript': async (_lang, ctx) => {
    const apiUrl = 'https://api.github.com/repos/microsoft/TypeScript/releases?per_page=15';
    const releases = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(releases)) throw new Error('Unexpected GitHub TypeScript releases response');

    const stable = releases
      .filter((r) => !r.draft && !r.prerelease)
      .map((r) => String(r.tag_name || '').replace(/^v/, '').trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (stable.length === 0) throw new Error('No stable TypeScript release on GitHub');
    const top = stable[0];
    return {
      version: top,
      url: `https://registry.npmjs.org/typescript/-/typescript-${top}.tgz`,
      checksum: null,
      source: apiUrl
    };
  },

  'go-dev': async (_lang, ctx) => {
    const apiUrl = 'https://go.dev/dl/?mode=json';
    const releases = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(releases)) throw new Error('Unexpected go.dev response');

    const stableReleases = releases
      .filter((r) => r?.stable === true)
      .map((r) => ({
        version: String(r.version || '').replace(/^go/, '').trim(),
        raw: r
      }))
      .filter((x) => isStableVersion(x.version))
      .sort((a, b) => compareVersions(b.version, a.version));

    if (stableReleases.length === 0) throw new Error('No stable Go release on go.dev');
    const chosen = stableReleases[0];
    const linuxFile = (chosen.raw.files || []).find(
      (f) => f.os === 'linux' && f.arch === 'amd64' && f.kind === 'archive'
    );

    return {
      version: chosen.version,
      url: linuxFile ? `https://go.dev/dl/${linuxFile.filename}` : `https://go.dev/dl/go${chosen.version}.linux-amd64.tar.gz`,
      checksum: linuxFile?.sha256 || null,
      source: apiUrl
    };
  },

  'endoflife-go': async (_lang, ctx) => {
    const apiUrl = 'https://endoflife.date/api/go.json';
    const cycles = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(cycles)) throw new Error('Unexpected endoflife.date go response');

    const stable = cycles
      .map((c) => String(c?.latest || '').trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (stable.length === 0) throw new Error('No stable Go release in endoflife.date');
    const top = stable[0];
    return {
      version: top,
      url: `https://go.dev/dl/go${top}.linux-amd64.tar.gz`,
      checksum: null,
      source: apiUrl
    };
  },

  'rust-channel': async (_lang, ctx) => {
    const tomlUrl = 'https://static.rust-lang.org/dist/channel-rust-stable.toml';
    const toml = await fetchWithRetry(tomlUrl, { ...ctx, expect: 'text' });

    const pkgMatch = toml.match(/\[pkg\.rust\]\s+version\s*=\s*"([^"]+)"/);
    if (!pkgMatch) throw new Error('Could not parse [pkg.rust] version from channel-rust-stable.toml');
    const rawVer = pkgMatch[1].split(/\s+/)[0].trim();
    if (!isStableVersion(rawVer)) throw new Error(`Invalid Rust stable version: ${rawVer}`);

    const targetBlock = toml.match(
      /\[pkg\.rust\.target\.x86_64-unknown-linux-gnu\]([\s\S]*?)(?=\n\[|$)/
    );
    let url = `https://static.rust-lang.org/dist/rust-${rawVer}-x86_64-unknown-linux-gnu.tar.xz`;
    let checksum = null;
    if (targetBlock) {
      const xzUrl = targetBlock[1].match(/xz_url\s*=\s*"([^"]+)"/);
      const xzHash = targetBlock[1].match(/xz_hash\s*=\s*"([^"]+)"/);
      const gzUrl = targetBlock[1].match(/(?:^|\n)url\s*=\s*"([^"]+)"/);
      const gzHash = targetBlock[1].match(/(?:^|\n)hash\s*=\s*"([^"]+)"/);
      url = xzUrl?.[1] || gzUrl?.[1] || url;
      checksum = xzHash?.[1] || gzHash?.[1] || null;
    }

    return {
      version: rawVer,
      url,
      checksum,
      source: tomlUrl
    };
  },

  'github-rust': async (_lang, ctx) => {
    const apiUrl = 'https://api.github.com/repos/rust-lang/rust/releases?per_page=15';
    const releases = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(releases)) throw new Error('Unexpected GitHub Rust releases response');

    const stable = releases
      .filter((r) => !r.draft && !r.prerelease)
      .map((r) => String(r.tag_name || '').trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (stable.length === 0) throw new Error('No stable Rust release on GitHub');
    const top = stable[0];
    return {
      version: top,
      url: `https://static.rust-lang.org/dist/rust-${top}-x86_64-unknown-linux-gnu.tar.xz`,
      checksum: null,
      source: apiUrl
    };
  },

  'php-net': async (_lang, ctx) => {
    const apiUrl = 'https://www.php.net/releases/?json';
    const data = await fetchWithRetry(apiUrl, ctx);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Unexpected php.net releases JSON');
    }

    const candidates = Object.values(data)
      .map((entry) => ({
        version: String(entry?.version || '').trim(),
        entry
      }))
      .filter((x) => isStableVersion(x.version))
      .sort((a, b) => compareVersions(b.version, a.version));

    if (candidates.length === 0) throw new Error('No stable PHP release on php.net');
    const chosen = candidates[0];
    const sources = Array.isArray(chosen.entry.source) ? chosen.entry.source : [];
    const xz = sources.find((s) => String(s.filename || '').endsWith('.tar.xz')) || sources[0];

    return {
      version: chosen.version,
      url: xz?.filename
        ? `https://www.php.net/distributions/${xz.filename}`
        : `https://www.php.net/distributions/php-${chosen.version}.tar.xz`,
      checksum: xz?.sha256 || null,
      source: apiUrl
    };
  },

  'endoflife-php': async (_lang, ctx) => {
    const apiUrl = 'https://endoflife.date/api/php.json';
    const cycles = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(cycles)) throw new Error('Unexpected endoflife.date php response');

    const stable = cycles
      .map((c) => String(c?.latest || '').trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (stable.length === 0) throw new Error('No stable PHP release in endoflife.date');
    const top = stable[0];
    return {
      version: top,
      url: `https://www.php.net/distributions/php-${top}.tar.xz`,
      checksum: null,
      source: apiUrl
    };
  },

  'ruby-lang': async (_lang, ctx) => {
    const pageUrl = 'https://www.ruby-lang.org/en/downloads/releases/';
    const html = await fetchWithRetry(pageUrl, { ...ctx, expect: 'text' });

    const matches = [...html.matchAll(/<td>\s*Ruby\s+([^\s<]+)\s*<\/td>/gi)]
      .map((m) => m[1].trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (matches.length === 0) throw new Error('No stable Ruby release found on ruby-lang.org');
    const top = matches[0];
    const minor = top.split('.').slice(0, 2).join('.');
    return {
      version: top,
      url: `https://cache.ruby-lang.org/pub/ruby/${minor}/ruby-${top}.tar.xz`,
      checksum: null,
      source: pageUrl
    };
  },

  'endoflife-ruby': async (_lang, ctx) => {
    const apiUrl = 'https://endoflife.date/api/ruby.json';
    const cycles = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(cycles)) throw new Error('Unexpected endoflife.date ruby response');

    const stable = cycles
      .map((c) => String(c?.latest || '').trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (stable.length === 0) throw new Error('No stable Ruby release in endoflife.date');
    const top = stable[0];
    const minor = top.split('.').slice(0, 2).join('.');
    return {
      version: top,
      url: `https://cache.ruby-lang.org/pub/ruby/${minor}/ruby-${top}.tar.xz`,
      checksum: null,
      source: apiUrl
    };
  },

  'adoptium-ga': async (lang, ctx) => {
    const infoUrl = 'https://api.adoptium.net/v3/info/available_releases';
    const info = await fetchWithRetry(infoUrl, ctx);
    const policy = lang?.policy || 'stable';
    const featureVersion = policy === 'lts'
      ? info?.most_recent_lts
      : (info?.most_recent_feature_release ?? info?.most_recent_lts);

    if (!featureVersion) throw new Error('Missing release number from Adoptium available_releases');

    const assetsUrl = `https://api.adoptium.net/v3/assets/latest/${featureVersion}/hotspot?os=linux&architecture=x64&image_type=jdk`;
    const assets = await fetchWithRetry(assetsUrl, ctx);
    if (!Array.isArray(assets) || assets.length === 0) {
      throw new Error(`No Adoptium GA JDK assets for Java ${featureVersion}`);
    }

    const asset = assets[0];
    const ver = String(asset?.version?.semver || '').trim();
    if (!isStableVersion(ver)) throw new Error(`Non-stable Java version: ${ver}`);

    return {
      version: ver,
      url: asset?.binary?.package?.link || null,
      checksum: asset?.binary?.package?.checksum || null,
      source: assetsUrl
    };
  },

  'endoflife-java': async (lang, ctx) => {
    const apiUrl = 'https://endoflife.date/api/eclipse-temurin.json';
    const cycles = await fetchWithRetry(apiUrl, ctx);
    if (!Array.isArray(cycles)) throw new Error('Unexpected endoflife.date eclipse-temurin response');

    const policy = lang?.policy || 'stable';
    const stable = cycles
      .filter((c) => (policy === 'lts' ? Boolean(c?.lts) : true))
      .map((c) => String(c?.latest || '').trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (stable.length === 0) throw new Error('No Java release in endoflife.date');
    const top = stable[0];
    return {
      version: top,
      url: null,
      checksum: null,
      source: apiUrl
    };
  },

  'gnu-gcc-ftp': async (_lang, ctx) => {
    const ftpUrl = 'https://ftp.gnu.org/gnu/gcc/';
    const html = await fetchWithRetry(ftpUrl, { ...ctx, expect: 'text' });
    const matches = [...html.matchAll(/gcc-(\d+\.\d+\.\d+)\//g)]
      .map((m) => m[1])
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (matches.length === 0) throw new Error('No GCC releases found on ftp.gnu.org');
    const top = matches[0];
    return {
      version: top,
      url: `https://ftp.gnu.org/gnu/gcc/gcc-${top}/gcc-${top}.tar.xz`,
      checksum: null,
      source: ftpUrl
    };
  },

  'gcc-releases-html': async (_lang, ctx) => {
    const pageUrl = 'https://gcc.gnu.org/releases.html';
    const html = await fetchWithRetry(pageUrl, { ...ctx, expect: 'text' });
    const matches = [...html.matchAll(/GCC\s+([^\s<,;:)]+)/g)]
      .map((m) => m[1].trim())
      .filter(isStableVersion)
      .sort((a, b) => compareVersions(b, a));

    if (matches.length === 0) throw new Error('No GCC releases found on gcc.gnu.org');
    const top = matches[0];
    return {
      version: top,
      url: `https://ftp.gnu.org/gnu/gcc/gcc-${top}/gcc-${top}.tar.xz`,
      checksum: null,
      source: pageUrl
    };
  }
};

/**
 * Resolves a single language entry using primary -> fallback, obeying pinnedVersion & never-downgrade.
 */
export async function resolveLanguage(lang, {
  previousEntry = null,
  resolvers = RESOLVERS,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  retries = 2,
  retryDelayMs = 350,
  allowDowngrade = false,
  now = () => new Date().toISOString()
} = {}) {
  const checkedAt = now();

  if (lang.pinnedVersion) {
    return {
      version: lang.pinnedVersion,
      url: previousEntry?.url || null,
      checksum: previousEntry?.checksum || null,
      source: 'pinnedVersion',
      checkedAt,
      pinned: true,
      updated: previousEntry ? previousEntry.version !== lang.pinnedVersion : true,
      previousVersion: previousEntry?.version || null
    };
  }

  const ctx = { fetchImpl, timeoutMs, retries, retryDelayMs };
  const attempts = [lang.resolver?.primary, lang.resolver?.fallback].filter(Boolean);
  const errors = [];

  for (const resolverName of attempts) {
    const fn = resolvers[resolverName];
    if (!fn) {
      errors.push(`Unknown resolver "${resolverName}"`);
      continue;
    }
    try {
      const resolved = await fn(lang, ctx);
      if (!resolved?.version || !isStableVersion(resolved.version)) {
        throw new Error(`Resolver "${resolverName}" returned non-stable version "${resolved?.version}"`);
      }

      // Never downgrade unless explicitly requested
      if (!allowDowngrade && previousEntry?.version && compareVersions(resolved.version, previousEntry.version) < 0) {
        return {
          version: previousEntry.version,
          url: previousEntry.url || resolved.url || null,
          checksum: previousEntry.checksum || resolved.checksum || null,
          source: previousEntry.source || resolved.source,
          checkedAt,
          pinned: false,
          updated: false,
          downgradePrevented: true,
          candidateRejected: resolved.version,
          previousVersion: previousEntry.version
        };
      }

      const changed = !previousEntry || compareVersions(resolved.version, previousEntry.version) !== 0;
      return {
        version: resolved.version,
        url: resolved.url || null,
        checksum: resolved.checksum || null,
        source: resolved.source,
        checkedAt,
        pinned: false,
        updated: changed,
        previousVersion: previousEntry?.version || null
      };
    } catch (err) {
      errors.push(`${resolverName}: ${err.message}`);
    }
  }

  // Graceful fallback to previous lock entry if both primary and fallback failed
  if (previousEntry?.version) {
    return {
      ...previousEntry,
      checkedAt,
      updated: false,
      previousVersion: previousEntry.version,
      error: errors.join('; ')
    };
  }

  return {
    version: null,
    url: null,
    checksum: null,
    source: null,
    checkedAt,
    updated: false,
    previousVersion: null,
    error: errors.join('; ')
  };
}

/**
 * Resolves all languages from config against an existing lock object.
 */
export async function resolveAllRuntimes({
  config,
  previousLock = { schemaVersion: 1, runtimes: {} },
  resolvers = RESOLVERS,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  retries = 2,
  retryDelayMs = 350,
  allowDowngrade = false,
  now = () => new Date().toISOString()
} = {}) {
  const prevRuntimes = previousLock?.runtimes || {};
  const nextRuntimes = {};
  const updates = [];
  const failures = [];

  const results = await Promise.all(
    (config.languages || []).map(async (lang) => {
      const prev = prevRuntimes[lang.id] || null;
      const resolved = await resolveLanguage(lang, {
        previousEntry: prev,
        resolvers,
        fetchImpl,
        timeoutMs,
        retries,
        retryDelayMs,
        allowDowngrade,
        now
      });
      return { lang, prev, resolved };
    })
  );

  for (const { lang, prev, resolved } of results) {
    nextRuntimes[lang.id] = {
      id: lang.id,
      version: resolved.version,
      url: resolved.url,
      checksum: resolved.checksum,
      source: resolved.source,
      checkedAt: resolved.checkedAt,
      pinned: Boolean(resolved.pinned)
    };

    if (resolved.error) {
      failures.push({ id: lang.id, name: lang.name, error: resolved.error });
    }
    if (resolved.updated && resolved.version) {
      updates.push({
        id: lang.id,
        name: lang.name,
        from: prev?.version || null,
        to: resolved.version,
        source: resolved.source
      });
    }
  }

  return {
    lock: {
      schemaVersion: 1,
      generatedAt: now(),
      runtimes: nextRuntimes
    },
    updates,
    failures
  };
}

export function loadJsonIfExists(filePath, fallback = null) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) {}
  return fallback;
}

/**
 * CLI entrypoint
 */
async function main() {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const jsonOut = args.includes('--json');
  const configPathArg = args.find((a) => a.startsWith('--config='))?.split('=')[1] || DEFAULT_CONFIG_PATH;
  const lockPathArg = args.find((a) => a.startsWith('--lock='))?.split('=')[1] || DEFAULT_LOCK_PATH;

  const config = JSON.parse(fs.readFileSync(configPathArg, 'utf8'));
  const previousLock = loadJsonIfExists(lockPathArg, { schemaVersion: 1, runtimes: {} });

  const { lock, updates, failures } = await resolveAllRuntimes({ config, previousLock });

  if (write) {
    fs.mkdirSync(path.dirname(lockPathArg), { recursive: true });
    fs.writeFileSync(lockPathArg, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  }

  if (jsonOut) {
    console.log(JSON.stringify({ lock, updates, failures }, null, 2));
  } else {
    console.log(`Checked ${Object.keys(lock.runtimes).length} runtimes at ${lock.generatedAt}`);
    for (const [id, entry] of Object.entries(lock.runtimes)) {
      const upd = updates.find((u) => u.id === id);
      const fail = failures.find((f) => f.id === id);
      const tag = upd ? `UPDATED (${upd.from || 'none'} -> ${upd.to})` : fail ? `FAILED (${fail.error})` : 'up-to-date';
      console.log(`  - ${id.padEnd(11)} ${String(entry.version || 'N/A').padEnd(20)} [${tag}] (${entry.source || 'none'})`);
    }
    if (write) {
      console.log(`\nWrote lockfile: ${lockPathArg}`);
    }
  }

  if (failures.length > 0 && updates.length === 0 && Object.values(lock.runtimes).every((r) => !r.version)) {
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main().catch((err) => {
    console.error('[resolve-versions] Fatal error:', err);
    process.exit(1);
  });
}
