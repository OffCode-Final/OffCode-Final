/**
 * Client API helper for OffCode's Open VSX server proxy (/api/extensions/*).
 */

import { getHttpServerUrl } from '../utils/helpers.js'
import { getCachedIcon, saveCachedIcon } from './idb.js'

export const EXTENSION_CATEGORIES = [
  { id: 'All', label: 'All' },
  { id: 'AI', label: 'AI', apiValue: 'AI' },
  { id: 'Languages', label: 'Languages', apiValue: 'Programming Languages' },
  { id: 'Linters', label: 'Linters', apiValue: 'Linters' },
  { id: 'Formatters', label: 'Formatters', apiValue: 'Formatters' },
  { id: 'Debuggers', label: 'Debuggers', apiValue: 'Debuggers' },
  { id: 'Themes', label: 'Themes', apiValue: 'Themes' },
  { id: 'Snippets', label: 'Snippets', apiValue: 'Snippets' },
  { id: 'SCM', label: 'SCM', apiValue: 'SCM' },
  { id: 'Other', label: 'Other', apiValue: 'Other' }
]

export async function searchOpenVsx({
  query = '',
  category = 'All',
  sort = 'relevance',
  offset = 0,
  size = 20
} = {}) {
  const base = getHttpServerUrl()
  const catObj = EXTENSION_CATEGORIES.find((c) => c.id === category)
  const params = new URLSearchParams()
  if (query.trim()) params.set('q', query.trim())
  if (catObj?.apiValue) params.set('category', catObj.apiValue)
  params.set('sort', sort)
  params.set('offset', String(offset))
  params.set('size', String(size))

  const res = await fetch(`${base}/api/extensions/search?${params.toString()}`)
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Registry request failed (HTTP ${res.status})`)
  }
  return data
}

export async function discoverOpenVsx() {
  const base = getHttpServerUrl()
  const res = await fetch(`${base}/api/extensions/discover`)
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Registry discover failed (HTTP ${res.status})`)
  }
  return data
}

export async function fetchOpenVsxMeta(namespace, name) {
  const base = getHttpServerUrl()
  const res = await fetch(`${base}/api/extensions/meta/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`)
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Failed to load extension details (HTTP ${res.status})`)
  }
  return data
}

export async function fetchOpenVsxReadme(namespace, name, version) {
  const base = getHttpServerUrl()
  const res = await fetch(
    `${base}/api/extensions/readme/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
  )
  if (!res.ok) return ''
  const data = await res.json().catch(() => ({}))
  return data.markdown || ''
}

export function getProxiedIconUrl(namespace, name, version, directUrl = null) {
  const base = getHttpServerUrl()
  if (directUrl && String(directUrl).startsWith('/api/extensions/icon')) {
    return `${base}${directUrl}`
  }
  if (!namespace || !name || !version) return null
  if (directUrl) {
    return `${base}/api/extensions/icon?ns=${encodeURIComponent(namespace)}&name=${encodeURIComponent(name)}&version=${encodeURIComponent(version)}&url=${encodeURIComponent(directUrl)}`
  }
  return `${base}/api/extensions/icon/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
}

export async function fetchAndCacheIconDataUrl(extensionId, proxiedUrl) {
  if (!proxiedUrl || !extensionId) return null
  try {
    const existing = await getCachedIcon(extensionId)
    if (existing) return existing

    const res = await fetch(proxiedUrl)
    if (!res.ok) return null
    const blob = await res.blob()
    if (!blob || blob.size === 0 || blob.size > 512 * 1024) return null

    const dataUrl = await new Promise((resolve) => {
      const reader = new FileReader()
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(blob)
    })

    if (dataUrl && dataUrl.startsWith('data:image/')) {
      await saveCachedIcon(extensionId, dataUrl)
      return dataUrl
    }
  } catch (_) {}
  return null
}

export async function downloadOpenVsxVsix(namespace, name, version) {
  const base = getHttpServerUrl()
  const res = await fetch(
    `${base}/api/extensions/download/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
  )
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}))
    throw new Error(errData.error || `Download failed (HTTP ${res.status})`)
  }
  const sha256 = res.headers.get('X-OffCode-Sha256') || null
  const arrayBuffer = await res.arrayBuffer()
  return { arrayBuffer, sha256 }
}

/**
 * Checks Open VSX for updates on installed Open VSX extensions.
 */
export async function checkForOpenVsxUpdates(installedList = []) {
  const updates = {}
  const openvsxExts = installedList.filter((e) => e.source === 'openvsx' && e.namespace && e.name)
  await Promise.all(
    openvsxExts.map(async (ext) => {
      try {
        const meta = await fetchOpenVsxMeta(ext.namespace, ext.name)
        if (meta?.version && meta.version !== ext.version) {
          updates[ext.id] = {
            latestVersion: meta.version,
            meta
          }
        }
      } catch (_) {}
    })
  )
  return updates
}
