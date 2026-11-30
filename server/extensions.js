/**
 * Open VSX Registry Proxy & Image Gateway for OffCode.
 *
 * - Strictly allowlists Open VSX hosts for API/VSIX/icons (never contacts Microsoft Visual Studio Marketplace).
 * - Proxies extension icons with magic-byte content-type detection (fixes Open VSX's application/octet-stream
 *   response header), strict SVG script blocking (HTTP 415 on executable tags/attrs), cache headers, and
 *   cached URL lookup to prevent 404/429 upstream bursts.
 * - Classifies manifest compatibility accurately from package.json (Works on web / AI assistant / Needs desktop IDE).
 * - Exposes live Open VSX Discover endpoint (AI coding assistants + Popular) with zero hardcoded catalog fakes.
 */

import crypto from 'node:crypto';

export const ALLOWED_OPEN_VSX_HOSTS = new Set([
  'open-vsx.org',
  'www.open-vsx.org'
]);

export const ALLOWED_ICON_HOSTS = new Set([
  'open-vsx.org',
  'www.open-vsx.org',
  'openvsx.eclipsecontent.org',
  'openvsxorg.blob.core.windows.net'
]);

export const ALLOWED_ASSET_HOSTS = new Set([
  'open-vsx.org',
  'www.open-vsx.org',
  'openvsx.eclipsecontent.org',
  'openvsxorg.blob.core.windows.net',
  'github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com',
  'user-images.githubusercontent.com',
  'private-user-images.githubusercontent.com',
  'camo.githubusercontent.com',
  'gitlab.com',
  'img.shields.io'
]);

const MAX_VSIX_BYTES = 20 * 1024 * 1024; // 20 MB hard cap
const MAX_TEXT_BYTES = 512 * 1024; // 512 KB README/manifest cap
const MAX_ICON_BYTES = 512 * 1024; // 512 KB icon cap
const MAX_README_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB screenshot cap
const CACHE_MAX_ENTRIES = 600;

const AI_PUBLISHERS = new Set(['anthropic', 'openai', 'continue', 'kilocode', 'saoudrizwan', 'codeium', 'sourcegraph']);
const AI_KEYWORD_REGEX = /(claude[\s-]?code|codex|copilot|continue\.dev|kilo[\s-]?code|cline|chatgpt|coding\s*(agent|assistant)|ai\s*(assistant|coding|chat|copilot)|\bllm\b)/i;
const WEB_DATA_CONTRIB_KEYS = ['themes', 'snippets', 'languages', 'iconThemes', 'grammars'];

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

/**
 * Validates image binary/SVG bytes and infers the real MIME type.
 * Rejects non-image payloads or SVGs containing scripts / event handlers / foreignObject.
 */
export function inspectAndValidateImageBuffer(buffer, declaredContentType = '', sourceUrl = '') {
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: 'Empty image payload' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { ok: true, contentType: 'image/png' };
  }

  // JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ok: true, contentType: 'image/jpeg' };
  }

  // GIF: GIF87a / GIF89a
  if (buffer.length >= 6) {
    const head6 = buffer.subarray(0, 6).toString('ascii');
    if (head6 === 'GIF87a' || head6 === 'GIF89a') {
      return { ok: true, contentType: 'image/gif' };
    }
  }

  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ok: true, contentType: 'image/webp' };
  }

  // ICO: 00 00 01 00
  if (buffer.length >= 4 && buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0x01 && buffer[3] === 0x00) {
    return { ok: true, contentType: 'image/x-icon' };
  }

  // BMP: BM
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return { ok: true, contentType: 'image/bmp' };
  }

  // SVG check (textual XML/SVG)
  const headText = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('utf8').trimStart();
  const looksLikeSvg =
    /^<\?xml[\s\S]*<svg[\s>]/i.test(headText) ||
    /^<!--[\s\S]*-->\s*<svg[\s>]/i.test(headText) ||
    /^<svg[\s>]/i.test(headText) ||
    /image\/svg\+xml/i.test(declaredContentType) ||
    /\.svg(?:$|\?)/i.test(sourceUrl);

  if (looksLikeSvg && /<svg[\s>]/i.test(headText)) {
    const fullSvg = buffer.toString('utf8');
    if (
      /<script\b/i.test(fullSvg) ||
      /<foreignObject\b/i.test(fullSvg) ||
      /<iframe\b/i.test(fullSvg) ||
      /<object\b/i.test(fullSvg) ||
      /\bon[a-z]+\s*=/i.test(fullSvg) ||
      /(?:javascript|vbscript|data:text\/html)\s*:/i.test(fullSvg)
    ) {
      return { ok: false, error: 'Blocked SVG image containing active script or event handler' };
    }
    return { ok: true, contentType: 'image/svg+xml; charset=utf-8' };
  }

  return { ok: false, error: 'Upstream response is not a supported image format' };
}

export function classifyServerCompatibility(manifest = null, meta = {}) {
  const categories = [
    ...(Array.isArray(meta?.categories) ? meta.categories : []),
    ...(Array.isArray(manifest?.categories) ? manifest.categories : [])
  ].map((c) => String(c || '').trim());

  const ns = String(meta?.namespace || manifest?.publisher || '').trim().toLowerCase();
  const name = String(meta?.name || manifest?.name || '').trim().toLowerCase();
  const displayName = String(meta?.displayName || manifest?.displayName || '').trim();
  const description = String(meta?.description || manifest?.description || '').trim();
  const contribs = manifest?.contributes || {};

  const isAi =
    Boolean(contribs.chatParticipants || contribs.languageModelTools) ||
    (AI_PUBLISHERS.has(ns) &&
      (categories.includes('AI') ||
        categories.includes('Chat') ||
        AI_KEYWORD_REGEX.test(`${name} ${displayName} ${description}`))) ||
    (categories.includes('AI') && !['Programming Languages', 'Linters', 'Debuggers', 'Formatters'].includes(categories[0])) ||
    AI_KEYWORD_REGEX.test(`${displayName} ${name}`);

  if (manifest && typeof manifest === 'object') {
    const hasMain = Boolean(manifest.main && String(manifest.main).trim());
    const hasBrowser = Boolean(manifest.browser && String(manifest.browser).trim());
    const hasDeps = Boolean(manifest.dependencies && Object.keys(manifest.dependencies).length > 0);
    const contributesKeys = Object.keys(contribs);
    const hasWebData = contributesKeys.some((k) => WEB_DATA_CONTRIB_KEYS.includes(k));

    if (!hasMain && !hasBrowser && hasWebData) {
      return {
        status: 'web',
        label: 'Works on web',
        badgeVariant: 'web',
        canInstall: true,
        reason: 'Data-only extension (themes, snippets, language config, or icon themes). Safely runs inside OffCode.'
      };
    }

    if (isAi) {
      return {
        status: 'ai',
        label: 'AI assistant',
        badgeVariant: 'ai',
        canInstall: false,
        reason: "This extension runs inside VS Code's own engine on your computer and needs its own account. It cannot run in a web page."
      };
    }

    if (hasMain || hasBrowser || hasDeps) {
      return {
        status: 'ide',
        label: 'Needs desktop IDE',
        badgeVariant: 'ide',
        canInstall: false,
        reason: "This extension runs JavaScript, language servers, or native tools inside VS Code's engine on your computer. It cannot run in a web page."
      };
    }

    return {
      status: 'ide',
      label: 'Needs desktop IDE',
      badgeVariant: 'ide',
      canInstall: false,
      reason: 'Requires VS Code desktop capabilities (no web data contribution found).'
    };
  }

  if (isAi) {
    return {
      status: 'ai',
      label: 'AI assistant',
      badgeVariant: 'ai',
      canInstall: false,
      reason: "This extension runs inside VS Code's own engine on your computer and needs its own account. It cannot run in a web page."
    };
  }

  return {
    status: 'unverified',
    label: 'Inspect details',
    badgeVariant: 'unverified',
    canInstall: false,
    reason: 'Open extension details to inspect manifest compatibility before installing.'
  };
}

export function createExtensionsProxy({
  fetchImpl = globalThis.fetch,
  cacheTtlMs = 5 * 60 * 1000,
  rateLimitMax = 90,
  assetRateLimitMax = 360,
  rateLimitWindowMs = 60 * 1000
} = {}) {
  const cache = new Map();
  const rateBuckets = new Map();
  const assetBuckets = new Map();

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

  function checkBucket(buckets, req, max) {
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'anon';
    const now = Date.now();
    const recent = (buckets.get(ip) || []).filter((t) => now - t < rateLimitWindowMs);
    if (recent.length >= max) {
      buckets.set(ip, recent);
      return false;
    }
    recent.push(now);
    buckets.set(ip, recent);
    return true;
  }

  async function safeFetch(url, { timeoutMs = 10000, allowSet = ALLOWED_OPEN_VSX_HOSTS, redirectAllowSet = ALLOWED_ASSET_HOSTS, maxBytes = MAX_TEXT_BYTES } = {}) {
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
          'User-Agent': 'OffCode-Extensions-Proxy/2.0',
          Accept: '*/*'
        }
      });

      if (res.url && !isAllowedUrl(res.url, redirectAllowSet)) {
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
        finalUrl: res.url || url,
        contentType: res.headers?.get?.('content-type') || 'application/octet-stream'
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function inspectManifestForItem(ext) {
    const ns = ext.namespace;
    const name = ext.name;
    const ver = ext.version || 'latest';
    const cacheKey = `compat:${ns}.${name}@${ver}`;
    const cached = getCached(cacheKey);
    if (cached) return cached;

    try {
      let meta = null;
      const cachedMeta = getCached(`rawmeta:${ns}.${name}`);
      if (cachedMeta) {
        meta = cachedMeta;
      } else {
        const mRes = await safeFetch(`https://open-vsx.org/api/${ns}/${name}`, { timeoutMs: 3500 });
        meta = JSON.parse(mRes.buffer.toString('utf8'));
        setCached(`rawmeta:${ns}.${name}`, meta, 15 * 60 * 1000);
      }

      let manifestJson = null;
      if (meta?.files?.manifest && isAllowedUrl(meta.files.manifest, ALLOWED_ASSET_HOSTS)) {
        const pRes = await safeFetch(meta.files.manifest, {
          timeoutMs: 3500,
          allowSet: ALLOWED_ASSET_HOSTS,
          maxBytes: MAX_TEXT_BYTES
        });
        manifestJson = JSON.parse(pRes.buffer.toString('utf8'));
      }

      const mergedMeta = {
        ...ext,
        categories: meta?.categories || ext.categories || [],
        tags: meta?.tags || []
      };
      const compatibility = classifyServerCompatibility(manifestJson, mergedMeta);
      const summary = {
        compatibility,
        categories: mergedMeta.categories,
        verified: typeof meta?.verified === 'boolean' ? meta.verified : Boolean(ext.verified),
        averageRating: typeof meta?.averageRating === 'number' ? meta.averageRating : ext.averageRating ?? null,
        reviewCount: meta?.reviewCount ?? ext.reviewCount ?? 0,
        publisher: meta?.namespaceDisplayName || ext.namespace,
        manifest: manifestJson
          ? {
              main: manifestJson.main || null,
              browser: manifestJson.browser || null,
              categories: manifestJson.categories || [],
              contributesKeys: Object.keys(manifestJson.contributes || {}),
              dependenciesCount: Object.keys(manifestJson.dependencies || {}).length
            }
          : null
      };

      setCached(cacheKey, summary, 30 * 60 * 1000);
      return summary;
    } catch (_) {
      return {
        compatibility: classifyServerCompatibility(null, ext),
        categories: ext.categories || [],
        verified: Boolean(ext.verified),
        averageRating: ext.averageRating ?? null,
        reviewCount: ext.reviewCount ?? 0,
        publisher: ext.namespaceDisplayName || ext.namespace,
        manifest: null
      };
    }
  }

  function mapSearchExtension(ext, inspected = null) {
    const id = `${ext.namespace}.${ext.name}`;
    const ver = ext.version || '';
    const directIcon = ext.files?.icon || null;
    if (directIcon) {
      setCached(`iconUrl:${id}@${ver}`, directIcon, 30 * 60 * 1000);
      setCached(`iconUrl:${id}@latest`, directIcon, 30 * 60 * 1000);
    }

    const categories = inspected?.categories || ext.categories || [];
    const verified = inspected ? inspected.verified : Boolean(ext.verified);
    const publisher = inspected?.publisher || ext.namespaceDisplayName || ext.namespace;
    const compatibility = inspected?.compatibility || classifyServerCompatibility(null, { ...ext, categories });

    return {
      id,
      namespace: ext.namespace,
      name: ext.name,
      displayName: ext.displayName || ext.name,
      description: ext.description || '',
      version: ver,
      publisher,
      verified,
      downloadCount: ext.downloadCount || 0,
      averageRating: inspected?.averageRating ?? (typeof ext.averageRating === 'number' ? ext.averageRating : null),
      reviewCount: inspected?.reviewCount ?? ext.reviewCount ?? 0,
      timestamp: ext.timestamp || null,
      categories,
      targetPlatform: ext.targetPlatform || null,
      openVsxUrl: `https://open-vsx.org/extension/${encodeURIComponent(ext.namespace)}/${encodeURIComponent(ext.name)}`,
      hasIcon: Boolean(directIcon),
      iconUrl: directIcon
        ? `/api/extensions/icon?ns=${encodeURIComponent(ext.namespace)}&name=${encodeURIComponent(ext.name)}&version=${encodeURIComponent(ver)}&url=${encodeURIComponent(directIcon)}`
        : null,
      hasDownload: Boolean(ext.files?.download),
      compatibility
    };
  }

  async function enrichSearchItems(rawList = [], { budgetMs = 2600, concurrency = 6 } = {}) {
    const deadline = Date.now() + budgetMs;
    const inspectedMap = new Map();

    for (let i = 0; i < rawList.length; i += concurrency) {
      if (Date.now() >= deadline) break;
      const slice = rawList.slice(i, i + concurrency);
      const results = await Promise.all(
        slice.map(async (ext) => {
          const info = await inspectManifestForItem(ext);
          return [`${ext.namespace}.${ext.name}@${ext.version}`, info];
        })
      );
      for (const [k, v] of results) inspectedMap.set(k, v);
    }

    return rawList.map((ext) => mapSearchExtension(ext, inspectedMap.get(`${ext.namespace}.${ext.name}@${ext.version}`)));
  }

  function sendJson(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  }

  async function proxyValidatedImage({ upstreamUrl, maxBytes, allowSet, cacheKey, res }) {
    const cached = cacheKey ? getCached(cacheKey) : null;
    if (cached) {
      res.writeHead(200, {
        'Content-Type': cached.contentType,
        'Cache-Control': 'public, max-age=86400, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox"
      });
      res.end(cached.buffer);
      return true;
    }

    try {
      const imgRes = await safeFetch(upstreamUrl, {
        timeoutMs: 9000,
        allowSet,
        redirectAllowSet: allowSet,
        maxBytes
      });

      const checked = inspectAndValidateImageBuffer(imgRes.buffer, imgRes.contentType, upstreamUrl);
      if (!checked.ok) {
        sendJson(res, 415, { ok: false, error: checked.error });
        return true;
      }

      const cachedVal = { buffer: imgRes.buffer, contentType: checked.contentType };
      if (cacheKey) setCached(cacheKey, cachedVal, 30 * 60 * 1000);

      res.writeHead(200, {
        'Content-Type': checked.contentType,
        'Cache-Control': 'public, max-age=86400, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox"
      });
      res.end(imgRes.buffer);
      return true;
    } catch (err) {
      const status = err.status === 403 || err.status === 413 || err.status === 415 ? err.status : 404;
      sendJson(res, status, { ok: false, error: `Image unavailable: ${err.message}` });
      return true;
    }
  }

  async function handleRequest(req, res, parsedUrl) {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      return true;
    }

    const pathname = parsedUrl.pathname;
    const isAssetRoute =
      pathname === '/api/extensions/icon' ||
      pathname.startsWith('/api/extensions/icon/') ||
      pathname === '/api/extensions/image';

    const allowedByLimit = isAssetRoute
      ? checkBucket(assetBuckets, req, assetRateLimitMax)
      : checkBucket(rateBuckets, req, rateLimitMax);

    if (!allowedByLimit) {
      res.setHeader('Retry-After', '10');
      sendJson(res, 429, { ok: false, error: 'Too many registry requests. Please wait a few seconds.' });
      return true;
    }

    // 1. Search: GET /api/extensions/search?q=...&category=...&sort=...&offset=0&size=20
    if (pathname === '/api/extensions/search') {
      const q = (parsedUrl.searchParams.get('q') || '').trim();
      const category = (parsedUrl.searchParams.get('category') || '').trim();
      const sortRaw = (parsedUrl.searchParams.get('sort') || 'relevance').trim();
      const offset = Math.max(0, Math.min(500, parseInt(parsedUrl.searchParams.get('offset') || '0', 10) || 0));
      const size = Math.max(1, Math.min(36, parseInt(parsedUrl.searchParams.get('size') || '20', 10) || 20));
      const skipInspect = parsedUrl.searchParams.get('fast') === '1';

      const sortMap = {
        relevance: 'relevance',
        downloads: 'downloadCount',
        downloadCount: 'downloadCount',
        rating: 'rating',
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

      const cacheKey = `search:${upstream.toString()}:fast=${skipInspect ? '1' : '0'}`;
      const cached = getCached(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return true;
      }

      try {
        const { buffer } = await safeFetch(upstream.toString(), { timeoutMs: 10000 });
        const data = JSON.parse(buffer.toString('utf8'));
        const rawExts = data.extensions || [];
        const mapped = skipInspect
          ? rawExts.map((e) => mapSearchExtension(e, null))
          : await enrichSearchItems(rawExts, { budgetMs: 2600, concurrency: 6 });

        const payload = {
          ok: true,
          totalSize: data.totalSize ?? mapped.length,
          offset: data.offset ?? offset,
          extensions: mapped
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

    // 1b. Discover: GET /api/extensions/discover -> live Popular + AI coding assistants sections
    if (pathname === '/api/extensions/discover') {
      const cacheKey = 'discover:v1';
      const cached = getCached(cacheKey);
      if (cached) {
        sendJson(res, 200, cached);
        return true;
      }

      try {
        const [popularRes, aiCatRes, claudeRes, codexRes, continueRes, kiloRes, copilotRes] = await Promise.allSettled([
          safeFetch('https://open-vsx.org/api/-/search?size=20&sortBy=downloadCount&sortOrder=desc', { timeoutMs: 10000 }),
          safeFetch('https://open-vsx.org/api/-/search?category=AI&size=12&sortBy=downloadCount&sortOrder=desc', { timeoutMs: 9000 }),
          safeFetch('https://open-vsx.org/api/-/search?query=Claude+Code&size=3&sortBy=relevance&sortOrder=desc', { timeoutMs: 8000 }),
          safeFetch('https://open-vsx.org/api/-/search?query=Codex&size=3&sortBy=relevance&sortOrder=desc', { timeoutMs: 8000 }),
          safeFetch('https://open-vsx.org/api/-/search?query=Continue&size=2&sortBy=relevance&sortOrder=desc', { timeoutMs: 8000 }),
          safeFetch('https://open-vsx.org/api/-/search?query=Kilo+Code&size=2&sortBy=relevance&sortOrder=desc', { timeoutMs: 8000 }),
          safeFetch('https://open-vsx.org/api/-/search?query=Copilot&size=3&sortBy=downloadCount&sortOrder=desc', { timeoutMs: 8000 })
        ]);

        if (popularRes.status !== 'fulfilled') {
          throw popularRes.reason || new Error('Open VSX unavailable');
        }

        const popularData = JSON.parse(popularRes.value.buffer.toString('utf8'));
        const popularRaw = popularData.extensions || [];

        const aiSeen = new Set();
        const aiRaw = [];
        for (const resPromise of [claudeRes, codexRes, continueRes, kiloRes, copilotRes, aiCatRes]) {
          if (resPromise.status !== 'fulfilled') continue;
          const parsed = JSON.parse(resPromise.value.buffer.toString('utf8'));
          for (const item of parsed.extensions || []) {
            const id = `${item.namespace}.${item.name}`;
            if (!aiSeen.has(id)) {
              aiSeen.add(id);
              aiRaw.push(item);
            }
          }
        }

        const aiTop = aiRaw.slice(0, 12);
        const [aiAssistants, popular] = await Promise.all([
          enrichSearchItems(aiTop, { budgetMs: 2500, concurrency: 6 }),
          enrichSearchItems(popularRaw, { budgetMs: 2500, concurrency: 6 })
        ]);

        const payload = {
          ok: true,
          totalSize: popularData.totalSize ?? popular.length,
          aiAssistants,
          popular
        };
        setCached(cacheKey, payload);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, err.status || 503, {
          ok: false,
          offline: true,
          error: `Open VSX discover unavailable: ${err.message}`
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
        setCached(`rawmeta:${ns}.${name}`, ext, 15 * 60 * 1000);

        let manifestJson = null;
        if (ext.files?.manifest && isAllowedUrl(ext.files.manifest, ALLOWED_ASSET_HOSTS)) {
          try {
            const mRes = await safeFetch(ext.files.manifest, {
              timeoutMs: 6000,
              allowSet: ALLOWED_ASSET_HOSTS,
              maxBytes: MAX_TEXT_BYTES
            });
            manifestJson = JSON.parse(mRes.buffer.toString('utf8'));
          } catch (_) {}
        }

        const compatibility = classifyServerCompatibility(manifestJson, ext);
        const directIcon = ext.files?.icon || null;
        if (directIcon) {
          setCached(`iconUrl:${ns}.${name}@${ext.version}`, directIcon, 30 * 60 * 1000);
          setCached(`iconUrl:${ns}.${name}@latest`, directIcon, 30 * 60 * 1000);
        }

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
          verified: Boolean(ext.verified),
          downloadCount: ext.downloadCount || 0,
          averageRating: typeof ext.averageRating === 'number' ? ext.averageRating : null,
          reviewCount: ext.reviewCount || 0,
          categories: ext.categories || [],
          tags: ext.tags || [],
          timestamp: ext.timestamp || null,
          targetPlatform: ext.targetPlatform || null,
          homepage: ext.homepage || null,
          repository: ext.repository || null,
          openVsxUrl: `https://open-vsx.org/extension/${encodeURIComponent(ext.namespace)}/${encodeURIComponent(ext.name)}`,
          iconUrl: directIcon
            ? `/api/extensions/icon?ns=${encodeURIComponent(ext.namespace)}&name=${encodeURIComponent(ext.name)}&version=${encodeURIComponent(ext.version)}&url=${encodeURIComponent(directIcon)}`
            : null,
          compatibility,
          manifest: manifestJson
            ? {
                main: manifestJson.main || null,
                browser: manifestJson.browser || null,
                categories: manifestJson.categories || [],
                contributesKeys: Object.keys(manifestJson.contributes || {}),
                dependenciesCount: Object.keys(manifestJson.dependencies || {}).length,
                engines: manifestJson.engines || {}
              }
            : null,
          files: {
            download: ext.files?.download || null,
            readme: ext.files?.readme || null,
            icon: directIcon,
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
        // Resolve readme URL via metadata first so platform-targeted packages (e.g. alpine-x64) don't 404
        let readmeUrl = `https://open-vsx.org/api/${ns}/${name}/${ver}/file/README.md`;
        let rawMeta = getCached(`rawmeta:${ns}.${name}`);
        if (!rawMeta) {
          try {
            const mRes = await safeFetch(`https://open-vsx.org/api/${ns}/${name}`, { timeoutMs: 8000 });
            rawMeta = JSON.parse(mRes.buffer.toString('utf8'));
            setCached(`rawmeta:${ns}.${name}`, rawMeta, 15 * 60 * 1000);
          } catch (_) {}
        }
        if (rawMeta?.files?.readme && isAllowedUrl(rawMeta.files.readme, ALLOWED_ASSET_HOSTS)) {
          readmeUrl = rawMeta.files.readme;
        }

        const { buffer } = await safeFetch(readmeUrl, {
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

    // 4. Icon Proxy: GET /api/extensions/icon?url=...&ns=... OR /api/extensions/icon/:namespace/:name/:version
    if (pathname === '/api/extensions/icon') {
      const rawUrl = parsedUrl.searchParams.get('url');
      const ns = sanitizeSegment(parsedUrl.searchParams.get('ns'));
      const name = sanitizeSegment(parsedUrl.searchParams.get('name'));
      const ver = sanitizeSegment(parsedUrl.searchParams.get('version') || 'latest');

      if (rawUrl) {
        if (!isAllowedUrl(rawUrl, ALLOWED_ICON_HOSTS)) {
          sendJson(res, 403, { ok: false, error: 'Icon host not allowed' });
          return true;
        }
        return proxyValidatedImage({
          upstreamUrl: rawUrl,
          maxBytes: MAX_ICON_BYTES,
          allowSet: ALLOWED_ICON_HOSTS,
          cacheKey: `icon:${rawUrl}`,
          res
        });
      }

      if (!ns || !name) {
        sendJson(res, 400, { ok: false, error: 'Missing icon url or extension identifier' });
        return true;
      }

      const knownUrl =
        getCached(`iconUrl:${ns}.${name}@${ver}`) ||
        getCached(`iconUrl:${ns}.${name}@latest`);

      if (knownUrl && isAllowedUrl(knownUrl, ALLOWED_ICON_HOSTS)) {
        return proxyValidatedImage({
          upstreamUrl: knownUrl,
          maxBytes: MAX_ICON_BYTES,
          allowSet: ALLOWED_ICON_HOSTS,
          cacheKey: `icon:${knownUrl}`,
          res
        });
      }

      try {
        const metaRes = await safeFetch(`https://open-vsx.org/api/${ns}/${name}`, { timeoutMs: 8000 });
        const meta = JSON.parse(metaRes.buffer.toString('utf8'));
        const iconUrl = meta?.files?.icon;
        if (!iconUrl || !isAllowedUrl(iconUrl, ALLOWED_ICON_HOSTS)) {
          sendJson(res, 404, { ok: false, error: 'No icon available for this extension' });
          return true;
        }
        setCached(`iconUrl:${ns}.${name}@${ver}`, iconUrl, 30 * 60 * 1000);
        return proxyValidatedImage({
          upstreamUrl: iconUrl,
          maxBytes: MAX_ICON_BYTES,
          allowSet: ALLOWED_ICON_HOSTS,
          cacheKey: `icon:${iconUrl}`,
          res
        });
      } catch (err) {
        sendJson(res, err.status || 404, { ok: false, error: 'Icon lookup failed' });
        return true;
      }
    }

    const iconMatch = pathname.match(/^\/api\/extensions\/icon\/([^/]+)\/([^/]+)\/([^/]+)$/);
    if (iconMatch) {
      const ns = sanitizeSegment(iconMatch[1]);
      const name = sanitizeSegment(iconMatch[2]);
      const ver = sanitizeSegment(iconMatch[3]);
      if (!ns || !name || !ver) {
        sendJson(res, 400, { ok: false, error: 'Invalid parameters' });
        return true;
      }

      const knownUrl =
        getCached(`iconUrl:${ns}.${name}@${ver}`) ||
        getCached(`iconUrl:${ns}.${name}@latest`);

      if (knownUrl && isAllowedUrl(knownUrl, ALLOWED_ICON_HOSTS)) {
        return proxyValidatedImage({
          upstreamUrl: knownUrl,
          maxBytes: MAX_ICON_BYTES,
          allowSet: ALLOWED_ICON_HOSTS,
          cacheKey: `icon:${knownUrl}`,
          res
        });
      }

      try {
        // Query /:ns/:name instead of /:ns/:name/:ver so targetPlatform extensions resolve cleanly
        const metaRes = await safeFetch(`https://open-vsx.org/api/${ns}/${name}`, { timeoutMs: 8000 });
        const meta = JSON.parse(metaRes.buffer.toString('utf8'));
        const iconUrl = meta?.files?.icon;
        if (!iconUrl || !isAllowedUrl(iconUrl, ALLOWED_ICON_HOSTS)) {
          sendJson(res, 404, { ok: false, error: 'No icon found' });
          return true;
        }
        setCached(`iconUrl:${ns}.${name}@${ver}`, iconUrl, 30 * 60 * 1000);
        return proxyValidatedImage({
          upstreamUrl: iconUrl,
          maxBytes: MAX_ICON_BYTES,
          allowSet: ALLOWED_ICON_HOSTS,
          cacheKey: `icon:${iconUrl}`,
          res
        });
      } catch (err) {
        sendJson(res, err.status === 403 ? 403 : 404, { ok: false, error: 'Icon unavailable' });
        return true;
      }
    }

    // 4b. README Screenshots / Inline Images Proxy: GET /api/extensions/image?url=...
    if (pathname === '/api/extensions/image') {
      const rawUrl = parsedUrl.searchParams.get('url');
      if (!rawUrl || !isAllowedUrl(rawUrl, ALLOWED_ASSET_HOSTS)) {
        sendJson(res, 403, { ok: false, error: 'Image URL not allowlisted' });
        return true;
      }
      return proxyValidatedImage({
        upstreamUrl: rawUrl,
        maxBytes: MAX_README_IMAGE_BYTES,
        allowSet: ALLOWED_ASSET_HOSTS,
        cacheKey: `readmeimg:${rawUrl}`,
        res
      });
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
        let meta = null;
        try {
          const metaVerRes = await safeFetch(`https://open-vsx.org/api/${ns}/${name}/${ver}`, { timeoutMs: 10000 });
          meta = JSON.parse(metaVerRes.buffer.toString('utf8'));
        } catch (_) {
          const metaLatestRes = await safeFetch(`https://open-vsx.org/api/${ns}/${name}`, { timeoutMs: 10000 });
          meta = JSON.parse(metaLatestRes.buffer.toString('utf8'));
        }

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
          } catch (_) {}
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
