/**
 * Client API helper for OffCode's Open VSX server proxy (/api/extensions/*).
 */

import { getHttpServerUrl } from '../utils/helpers.js'

export const EXTENSION_CATEGORIES = [
  { id: 'All', label: 'All' },
  { id: 'Themes', label: 'Themes', apiValue: 'Themes' },
  { id: 'Snippets', label: 'Snippets', apiValue: 'Snippets' },
  { id: 'Formatters', label: 'Formatters', apiValue: 'Formatters' },
  { id: 'Languages', label: 'Languages', apiValue: 'Programming Languages' },
  { id: 'Keymaps', label: 'Keymaps', apiValue: 'Keymaps' },
  { id: 'Other', label: 'Other', apiValue: 'Other' }
]

export async function searchOpenVsx({
  query = '',
  category = 'All',
  sort = 'relevance',
  offset = 0,
  size = 18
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

export function getProxiedIconUrl(namespace, name, version) {
  if (!namespace || !name || !version) return null
  const base = getHttpServerUrl()
  return `${base}/api/extensions/icon/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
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
      } catch (_) {
        // Offline or rate limited: skip gracefully
      }
    })
  )
  return updates
}
