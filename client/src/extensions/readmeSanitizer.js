/**
 * Markdown README renderer & strict DOMPurify sanitizer.
 *
 * - Converts Markdown via marked.
 * - Sanitizes HTML via DOMPurify.
 * - Blocks scripts, iframes, objects, inline event handlers, and unsafe URLs.
 * - Rewrites allowlisted extension README / screenshot images to the same-origin proxy (/api/extensions/image?url=...).
 */

import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { resolveReadmeAssetUrl } from './compatibility.js'

function isAllowedImageSrc(src) {
  if (!src || typeof src !== 'string') return false
  const trimmed = src.trim()
  if (trimmed.startsWith('data:image/')) return true
  if (trimmed.startsWith('/api/extensions/')) return true
  try {
    if (typeof window !== 'undefined' && window.location) {
      const parsed = new URL(trimmed, window.location.origin)
      if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/extensions/')) {
        return true
      }
    }
  } catch (_) {}
  return false
}

export function renderSanitizedReadme(markdown, ctx = {}) {
  const rawMd = String(markdown || '').trim()
  if (!rawMd) return ''

  const rawHtml = marked.parse(rawMd, {
    gfm: true,
    breaks: true
  })

  if (typeof window === 'undefined' || !DOMPurify || typeof DOMPurify.sanitize !== 'function') {
    return rawHtml.replace(/<script[\s\S]*?<\/script>/gi, '')
  }

  const clean = DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'style'],
    ALLOW_DATA_ATTR: false
  })

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(clean, 'text/html')
      for (const img of Array.from(doc.querySelectorAll('img'))) {
        const src = img.getAttribute('src') || ''
        if (isAllowedImageSrc(src)) {
          img.setAttribute('loading', 'lazy')
          img.setAttribute('decoding', 'async')
          continue
        }

        const resolved = resolveReadmeAssetUrl(src, ctx)
        if (resolved && !resolved.startsWith('data:')) {
          img.setAttribute('src', `/api/extensions/image?url=${encodeURIComponent(resolved)}`)
          img.setAttribute('loading', 'lazy')
          img.setAttribute('decoding', 'async')
        } else {
          const alt = img.getAttribute('alt') || 'External image blocked'
          const badge = doc.createElement('span')
          badge.className = 'ext-blocked-img-note'
          badge.textContent = `[Image blocked: ${alt}]`
          img.replaceWith(badge)
        }
      }
      for (const link of Array.from(doc.querySelectorAll('a'))) {
        const href = link.getAttribute('href') || ''
        if (!/^https?:\/\//i.test(href) && !href.startsWith('#')) {
          link.removeAttribute('href')
        } else {
          link.setAttribute('target', '_blank')
          link.setAttribute('rel', 'noopener noreferrer')
        }
      }
      return doc.body.innerHTML
    } catch (_) {}
  }

  return clean
}
