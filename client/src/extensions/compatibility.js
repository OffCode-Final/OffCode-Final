/**
 * Honest manifest compatibility classification, README screenshot extraction,
 * and deterministic colored letter avatars for OffCode Extensions.
 */

const AI_PUBLISHERS = new Set(['anthropic', 'openai', 'continue', 'kilocode', 'saoudrizwan', 'codeium', 'sourcegraph'])
const AI_KEYWORD_REGEX = /(claude[\s-]?code|codex|copilot|continue\.dev|kilo[\s-]?code|cline|chatgpt|coding\s*(agent|assistant)|ai\s*(assistant|coding|chat|copilot)|\bllm\b)/i

const WEB_DATA_CONTRIB_KEYS = ['themes', 'snippets', 'languages', 'iconThemes', 'grammars']

export function isAiExtensionMeta(manifest = null, meta = {}) {
  const categories = [
    ...(Array.isArray(meta?.categories) ? meta.categories : []),
    ...(Array.isArray(manifest?.categories) ? manifest.categories : [])
  ].map((c) => String(c || '').trim())

  const ns = String(meta?.namespace || manifest?.publisher || '').trim().toLowerCase()
  const name = String(meta?.name || manifest?.name || '').trim().toLowerCase()
  const displayName = String(meta?.displayName || manifest?.displayName || '').trim()
  const description = String(meta?.description || manifest?.description || '').trim()

  const contribs = manifest?.contributes || {}
  if (contribs.chatParticipants || contribs.languageModelTools) {
    return true
  }

  if (AI_PUBLISHERS.has(ns) && (categories.includes('AI') || categories.includes('Chat') || AI_KEYWORD_REGEX.test(`${name} ${displayName} ${description}`))) {
    return true
  }

  if (categories.includes('AI') && !['Programming Languages', 'Linters', 'Debuggers', 'Formatters'].includes(categories[0])) {
    return true
  }

  if (AI_KEYWORD_REGEX.test(`${displayName} ${name}`)) {
    return true
  }

  return false
}

/**
 * Classifies an extension strictly from its manifest & registry metadata into:
 * - 'web' ("Works on web"): Data-only (themes, snippets, language config, iconThemes); no main/browser JS entry points
 * - 'ai' ("AI assistant"): AI coding assistant requiring IDE host/Node/account
 * - 'ide' ("Needs desktop IDE"): Executable VS Code extension (main/browser/dependencies/tools)
 * - 'unverified' ("Inspect details"): Manifest not yet inspected; Install stays disabled
 */
export function classifyExtensionManifest(manifest = null, meta = {}) {
  const isAi = isAiExtensionMeta(manifest, meta)

  if (manifest && typeof manifest === 'object') {
    const hasMain = Boolean(manifest.main && String(manifest.main).trim())
    const hasBrowser = Boolean(manifest.browser && String(manifest.browser).trim())
    const hasDeps = Boolean(manifest.dependencies && Object.keys(manifest.dependencies).length > 0)
    const contributesKeys = Array.isArray(manifest.contributesKeys)
      ? manifest.contributesKeys
      : Object.keys(manifest.contributes || {})

    const hasWebData = contributesKeys.some((k) => WEB_DATA_CONTRIB_KEYS.includes(k))

    if (!hasMain && !hasBrowser && hasWebData) {
      return {
        status: 'web',
        label: 'Works on web',
        badgeVariant: 'web',
        canInstall: true,
        reason: 'Data-only extension (themes, snippets, language config, or icon themes). Safely runs inside OffCode with zero server code execution.'
      }
    }

    if (isAi) {
      return {
        status: 'ai',
        label: 'AI assistant',
        badgeVariant: 'ai',
        canInstall: false,
        reason: "This extension runs inside VS Code's own engine on your computer and needs its own account. It cannot run in a web page."
      }
    }

    if (hasMain || hasBrowser || hasDeps) {
      return {
        status: 'ide',
        label: 'Needs desktop IDE',
        badgeVariant: 'ide',
        canInstall: false,
        reason: "This extension runs JavaScript, language servers, or native binaries inside VS Code's engine on your computer. It cannot run in a web page."
      }
    }

    return {
      status: 'ide',
      label: 'Needs desktop IDE',
      badgeVariant: 'ide',
      canInstall: false,
      reason: 'Does not declare web-supported themes, snippets, or language configurations in package.json.'
    }
  }

  if (isAi) {
    return {
      status: 'ai',
      label: 'AI assistant',
      badgeVariant: 'ai',
      canInstall: false,
      reason: "This extension runs inside VS Code's own engine on your computer and needs its own account. It cannot run in a web page."
    }
  }

  return {
    status: 'unverified',
    label: 'Inspect details',
    badgeVariant: 'unverified',
    canInstall: false,
    reason: 'Open extension details to inspect package.json compatibility before installing.'
  }
}

export const ALLOWED_README_IMAGE_HOSTS = new Set([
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
])

export function resolveReadmeAssetUrl(rawUrl, ctx = {}) {
  const src = String(rawUrl || '').trim()
  if (!src) return null
  if (src.startsWith('data:image/')) return src
  if (/^(javascript|vbscript|data:text|file):/i.test(src)) return null

  if (/^https:\/\//i.test(src)) {
    try {
      const u = new URL(src)
      return ALLOWED_README_IMAGE_HOSTS.has(u.hostname.toLowerCase()) ? u.toString() : null
    } catch (_) {
      return null
    }
  }

  if (/^http:\/\//i.test(src)) return null

  // Relative image path inside the published extension on Open VSX
  if (ctx?.namespace && ctx?.name && ctx?.version) {
    const cleaned = src.replace(/^\.\//, '').replace(/^\/+/, '')
    if (!cleaned || cleaned.includes('..')) return null
    const targetPlatformSeg = ctx.targetPlatform ? `${encodeURIComponent(ctx.targetPlatform)}/` : ''
    return `https://open-vsx.org/api/${encodeURIComponent(ctx.namespace)}/${encodeURIComponent(ctx.name)}/${targetPlatformSeg}${encodeURIComponent(ctx.version)}/file/${cleaned}`
  }

  return null
}

export function extractScreenshotsFromReadme(markdown, ctx = {}) {
  const text = String(markdown || '')
  if (!text) return []

  const results = []
  const seen = new Set()
  const mdRegex = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  const htmlRegex = /<img[^>]+src=["']([^"']+)["'](?:[^>]*alt=["']([^"']*)["'])?/gi

  const pushUrl = (rawUrl, altText) => {
    if (results.length >= 6) return
    const resolved = resolveReadmeAssetUrl(rawUrl, ctx)
    if (!resolved || resolved.startsWith('data:')) return
    const lower = resolved.toLowerCase()
    if (
      lower.includes('img.shields.io') ||
      lower.includes('badgen.net') ||
      lower.includes('badge.') ||
      lower.includes('coveralls.io') ||
      lower.includes('travis-ci.')
    ) {
      return
    }
    if (seen.has(resolved)) return
    seen.add(resolved)
    results.push({
      url: resolved,
      proxiedUrl: `/api/extensions/image?url=${encodeURIComponent(resolved)}`,
      alt: String(altText || 'Extension screenshot').trim() || 'Extension screenshot'
    })
  }

  let match
  while ((match = mdRegex.exec(text)) !== null) {
    pushUrl(match[2], match[1])
  }
  while ((match = htmlRegex.exec(text)) !== null) {
    pushUrl(match[1], match[2])
  }

  return results
}

const AVATAR_PALETTE = [
  { bg: '#1d4ed8', fg: '#ffffff' },
  { bg: '#6d28d9', fg: '#ffffff' },
  { bg: '#0f766e', fg: '#ffffff' },
  { bg: '#b45309', fg: '#ffffff' },
  { bg: '#be185d', fg: '#ffffff' },
  { bg: '#0369a1', fg: '#ffffff' },
  { bg: '#4338ca', fg: '#ffffff' },
  { bg: '#15803d', fg: '#ffffff' }
]

export function getAvatarStyle(label = '') {
  const raw = String(label || 'EX').trim()
  const words = raw.split(/[\s._-]+/).filter(Boolean)
  const initials = words.length >= 2
    ? `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase()
    : raw.slice(0, 2).toUpperCase() || 'EX'

  let hash = 0
  for (let i = 0; i < raw.length; i++) {
    hash = ((hash << 5) - hash + raw.charCodeAt(i)) | 0
  }
  const color = AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length]
  return { initials, ...color }
}

export function formatDownloadCount(count = 0) {
  const n = Number(count) || 0
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return String(n)
}
