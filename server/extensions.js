/**
 * Open VSX Registry Proxy for OffCode.
 *
 * - Strictly allowlists Open VSX hosts (never contacts Microsoft Visual Studio Marketplace).
 * - Enforces timeouts, response size limits, TTL caching, and per-IP rate limiting.
 * - Verifies .vsix SHA-256 checksum when provided by Open VSX.
 */

import crypto from 'node:crypto';

export const ALLOWED_OPEN_VSX_HOSTS = new Set([
  'open-vsx.org',
  'www.open-vsx.org'
]);

export const ALLOWED_ASSET_HOSTS = new Set([
  'open-vsx.org',
  'www.open-vsx.org',
  'openvsxorg.blob.core.windows.net',
  'github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com'
]);

const MAX_VSIX_BYTES = 20 * 1024 * 1024; // 20 MB hard cap
const MAX_TEXT_BYTES = 512 * 1024; // 512 KB README/manifest cap
const MAX_ICON_BYTES = 512 * 1024; // 512 KB icon cap
const CACHE_MAX_ENTRIES = 200;

export function isAllowedUrl(rawUrl, allowSet = ALLOWED_OPEN_VSX_HOSTS) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return allowSet.has(parsed.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

export function sanitizeSegment(val) {
  const s = String(val || '').trim();
  if (!/^[A-Za-z0-9._-]+$/.test(s)) return null;
  return s;
}

export function createExtensionsProxy({
  fetchImpl = globalThis.fetch,
  cacheTtlMs = 5 * 60 * 1000,
  rateLimitMax = 60,
  rateLimitWindowMs = 60 * 1000
} = {}) {
  const cache = new Map();
  const rateBuckets = new Map();

  function getCached(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      cache.delete(key);
      return null;
    }
    return entry.value;
  }

  function setCached(key, value, ttlMs = cacheTtlMs) {
    if (cache.size >= CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
    cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  function checkRateLimit(req) {
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'anon';
    const now = Date.now();
    const recent = (rateBuckets.get(ip) || []).filter((t) => now - t < rateLimitWindowMs);
    if (recent.length >= rateLimitMax) {
      rateBuckets.set(ip, recent);
      return false;
    }
    recent.push(now);
    rateBuckets.set(ip, recent);
    return true;
  }

  async function safeFetch(url, { timeoutMs = 10000, allowSet = ALLOWED_OPEN_VSX_HOSTS, maxBytes = MAX_TEXT_BYTES } = {}) {
    if (!isAllowedUrl(url, allowSet)) {
      const err = new Error(`Blocked non-allowlisted URL: ${url}`);
      err.status = 403;
      throw err;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);

    try {
      const res = await fetchImpl(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': 'OffCode-Extensions-Proxy/1.0',
          Accept: '*/*'
        }
      });

      // Verify final URL after redirects is still allowlisted
      if (res.url && !isAllowedUrl(res.url, ALLOWED_ASSET_HOSTS)) {
        const err = new Error(`Redirected to disallowed host: ${res.url}`);
        err.status = 403;
        throw err;
      }

      if (!res.ok) {
        const err = new Error(`Open VSX returned HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }

      const contentLen = Number(res.headers?.get?.('content-length') || 0);
      if (contentLen > maxBytes) {
        const err = new Error(`Response exceeds size limit (${contentLen} > ${maxBytes})`);
        err.status = 413;
        throw err;
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) {
        const err = new Error(`Payload exceeds size limit (${buf.length} > ${maxBytes})`);
        err.status = 413;
        throw err;
      }

      return {
        buffer: buf,
        contentType: res.headers?.get?.('content-type') || 'application/octet-stream'
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function sendJson(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }

  async function handleRequest(req, res, parsedUrl) {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      return true;
    }

    if (!checkRateLimit(req)) {
      res.setHeader('Retry-After', '10');
      sendJson(res, 429, { ok: false, error: 'Too many registry requests. Please wait a few seconds.' });
      return true;
    }

    const pathname = parsedUrl.pathname;

    // 1. Search: GET /api/extensions/search?q=...&category=...&sort=...&offset=0&size=18
    if (pathname === '/api/extensions/search') {
      const q = (parsedUrl.searchParams.get('q') || '').trim();
      const category = (parsedUrl.searchParams.get('category') || '').trim();
      const sortRaw = (parsedUrl.searchParams.get('sort') || 'relevance').trim();
      const offset = Math.max(0, Math.min(500, parseInt(parsedUrl.searchParams.get('offset') || '0', 10) || 0));
      const size = Math.max(1, Math.min(36, parseInt(parsedUrl.searchParams.get('size') || '18', 10) || 18));

      const sortMap = {
        relevance: 'relevance',
        downloads: 'downloadCount',
        downloadCount: 'downloadCount',
        newest: 'timestamp',
        timestamp: 'timestamp'
      };
      const sortBy = sortMap[sortRaw] || 'relevance';

      const upstream = new URL('https://open-vsx.org/api/-/search');
      if (q) upstream.searchParams.set('query', q);
      if (category && category !== 'All') upstream.searchParams.set('category', category);
      upstream.searchParams.set('sortBy', sortBy);
      upstream.searchParams.set('sortOrder', 'desc');
      upstream.searchParams.set('offset', String(offset));
      upstream.searchParams.set('size', String(size));

      const cacheKey = `search:${upstream.toString()}`;
      const cached = getCached(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return true;
      }

      try {
        const { buffer } = await safeFetch(upstream.toString(), { timeoutMs: 10000 });
        const data = JSON.parse(buffer.toString('utf8'));
        const payload = {
          ok: true,
          totalSize: data.totalSize ?? (data.extensions?.length || 0),
          offset: data.offset ?? offset,
          extensions: (data.extensions || []).map((ext) => ({
            id: `${ext.namespace}.${ext.name}`,
            namespace: ext.namespace,
            name: ext.name,
            displayName: ext.displayName || ext.name,
            description: ext.description || '',
            version: ext.version || '',
            publisher: ext.namespace,
            downloadCount: ext.downloadCount || 0,
            averageRating: ext.averageRating || null,
            timestamp: ext.timestamp || null,
            hasIcon: Boolean(ext.files?.icon),
            hasDownload: Boolean(ext.files?.download)
          }))
        };
        setCached(cacheKey, payload);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, err.status || 503, {
          ok: false,
          offline: true,
          error: `Open VSX search unavailable: ${err.message}`
        });
      }
      return true;
    }

    // 2. Metadata: GET /api/extensions/meta/:namespace/:name
    const metaMatch = pathname.match(/^\/api\/extensions\/meta\/([^/]+)\/([^/]+)$/);
    if (metaMatch) {
      const ns = sanitizeSegment(metaMatch[1]);
      const name = sanitizeSegment(metaMatch[2]);
      if (!ns || !name) {
        sendJson(res, 400, { ok: false, error: 'Invalid extension identifier' });
        return true;
      }

      const upstream = `https://open-vsx.org/api/${ns}/${name}`;
      const cacheKey = `meta:${ns}.${name}`;
      const cached = getCached(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return true;
      }

      try {
        const { buffer } = await safeFetch(upstream, { timeoutMs: 10000 });
        const ext = JSON.parse(buffer.toString('utf8'));
        const payload = {
          ok: true,
          id: `${ext.namespace}.${ext.name}`,
          namespace: ext.namespace,
          name: ext.name,
          displayName: ext.displayName || ext.name,
          description: ext.description || '',
          version: ext.version,
          license: ext.license || 'Unknown',
          publisher: ext.namespaceDisplayName || ext.namespace,
          downloadCount: ext.downloadCount || 0,
          categories: ext.categories || [],
          tags: ext.tags || [],
          timestamp: ext.timestamp || null,
          homepage: ext.homepage || null,
          repository: ext.repository || null,
          files: {
            download: ext.files?.download || null,
            readme: ext.files?.readme || null,
            icon: ext.files?.icon || null,
            sha256: ext.files?.sha256 || null,
            manifest: ext.files?.manifest || null
          }
        };
        setCached(cacheKey, payload);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, err.status || 503, {
          ok: false,
          offline: true,
          error: `Open VSX metadata unavailable: ${err.message}`
        });
      }
      return true;
    }

    // 3. README: GET /api/extensions/readme/:namespace/:name/:version
    const readmeMatch = pathname.match(/^\/api\/extensions\/readme\/([^/]+)\/([^/]+)\/([^/]+)$/);
    if (readmeMatch) {
      const ns = sanitizeSegment(readmeMatch[1]);
      const name = sanitizeSegment(readmeMatch[2]);
      const ver = sanitizeSegment(readmeMatch[3]);
      if (!ns || !name || !ver) {
        sendJson(res, 400, { ok: false, error: 'Invalid parameters' });
        return true;
      }

      const cacheKey = `readme:${ns}.${name}@${ver}`;
      const cached = getCached(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return true;
      }

      try {
        const { buffer } = await safeFetch(`https://open-vsx.org/api/${ns}/${name}/${ver}/file/README.md`, {
          timeoutMs: 10000,
          allowSet: ALLOWED_ASSET_HOSTS,
          maxBytes: MAX_TEXT_BYTES
        });
        const payload = { ok: true, markdown: buffer.toString('utf8') };
        setCached(cacheKey, payload, 15 * 60 * 1000);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, err.status === 404 ? 404 : (err.status || 503), {
          ok: false,
          markdown: '',
          error: err.message
        });
      }
      return true;
    }

    // 4. Icon: GET /api/extensions/icon/:namespace/:name/:version
    const iconMatch = pathname.match(/^\/api\/extensions\/icon\/([^/]+)\/([^/]+)\/([^/]+)$/);
    if (iconMatch) {
      const ns = sanitizeSegment(iconMatch[1]);
      const name = sanitizeSegment(iconMatch[2]);
      const ver = sanitizeSegment(iconMatch[3]);
      if (!ns || !name || !ver) {
        sendJson(res, 400, { ok: false, error: 'Invalid parameters' });
        return true;
      }

      const cacheKey = `icon:${ns}.${name}@${ver}`;
      const cached = getCached(cacheKey);
      if (cached) {
        res.writeHead(200, {
          'Content-Type': cached.contentType,
          'Cache-Control': 'public, max-age=86400'
        });
        res.end(cached.buffer);
        return true;
      }

      try {
        // Check metadata first to get exact icon filename (icon.png, icon.svg, etc.)
        const metaRes = await safeFetch(`https://open-vsx.org/api/${ns}/${name}/${ver}`, { timeoutMs: 8000 });
        const meta = JSON.parse(metaRes.buffer.toString('utf8'));
        const iconUrl = meta?.files?.icon;
        if (!iconUrl) {
          res.writeHead(404);
          res.end();
          return true;
        }
        const iconRes = await safeFetch(iconUrl, {
          timeoutMs: 10000,
          allowSet: ALLOWED_ASSET_HOSTS,
          maxBytes: MAX_ICON_BYTES
        });
        setCached(cacheKey, iconRes, 15 * 60 * 1000);
        res.writeHead(200, {
          'Content-Type': iconRes.contentType,
          'Cache-Control': 'public, max-age=86400'
        });
        res.end(iconRes.buffer);
      } catch (_) {
        res.writeHead(404);
        res.end();
      }
      return true;
    }

    // 5. VSIX Download: GET /api/extensions/download/:namespace/:name/:version
    const dlMatch = pathname.match(/^\/api\/extensions\/download\/([^/]+)\/([^/]+)\/([^/]+)$/);
    if (dlMatch) {
      const ns = sanitizeSegment(dlMatch[1]);
      const name = sanitizeSegment(dlMatch[2]);
      const ver = sanitizeSegment(dlMatch[3]);
      if (!ns || !name || !ver) {
        sendJson(res, 400, { ok: false, error: 'Invalid parameters' });
        return true;
      }

      try {
        const metaRes = await safeFetch(`https://open-vsx.org/api/${ns}/${name}/${ver}`, { timeoutMs: 10000 });
        const meta = JSON.parse(metaRes.buffer.toString('utf8'));
        const vsixUrl = meta?.files?.download;
        if (!vsixUrl) {
          sendJson(res, 404, { ok: false, error: 'No .vsix download URL found for this version' });
          return true;
        }

        const vsixRes = await safeFetch(vsixUrl, {
          timeoutMs: 25000,
          allowSet: ALLOWED_ASSET_HOSTS,
          maxBytes: MAX_VSIX_BYTES
        });

        const computedSha = crypto.createHash('sha256').update(vsixRes.buffer).digest('hex');

        // Verify official sha256 file if Open VSX provides it
        if (meta?.files?.sha256) {
          try {
            const shaRes = await safeFetch(meta.files.sha256, {
              timeoutMs: 8000,
              allowSet: ALLOWED_ASSET_HOSTS,
              maxBytes: 4096
            });
            const expectedSha = shaRes.buffer.toString('utf8').trim().split(/\s+/)[0].toLowerCase();
            if (/^[0-9a-f]{64}$/.test(expectedSha) && expectedSha !== computedSha) {
              sendJson(res, 502, {
                ok: false,
                error: 'Downloaded .vsix failed SHA-256 integrity verification.'
              });
              return true;
            }
          } catch (_) {
            // Best-effort if sha256 sidecar is temporarily unavailable
          }
        }

        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': String(vsixRes.buffer.length),
          'X-OffCode-Sha256': computedSha
        });
        res.end(vsixRes.buffer);
      } catch (err) {
        sendJson(res, err.status || 503, {
          ok: false,
          offline: true,
          error: `Failed to download .vsix: ${err.message}`
        });
      }
      return true;
    }

    return false;
  }

  return { handleRequest };
}
