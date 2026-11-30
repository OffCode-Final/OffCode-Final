/**
 * IndexedDB persistence for OffCode Extensions & Per-User Extension Settings.
 *
 * - Stores installed extensions (metadata, version, checksum, installDate, enabled,
 *   parsed data-only contributions, or native manifest/code).
 * - Extension settings, Safe Mode, and active extension theme are STRICTLY PER-USER
 *   (stored locally in IndexedDB/localStorage and never synced via Yjs).
 * - Gracefully falls back to in-memory storage when indexedDB is unavailable (e.g. Node tests).
 */

const DB_NAME = 'offcode-extensions'
const DB_VERSION = 2
const EXT_STORE = 'extensions'
const PREF_STORE = 'preferences'
const ICON_STORE = 'icons'

const memoryExtensions = new Map()
const memoryPrefs = new Map()
const memoryIcons = new Map()

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null
}

function openDb() {
  if (!hasIndexedDb()) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(EXT_STORE)) {
        db.createObjectStore(EXT_STORE, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(PREF_STORE)) {
        db.createObjectStore(PREF_STORE, { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains(ICON_STORE)) {
        db.createObjectStore(ICON_STORE, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function idbReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export async function listInstalledExtensions() {
  const db = await openDb()
  if (!db) {
    return Array.from(memoryExtensions.values())
  }
  try {
    const tx = db.transaction(EXT_STORE, 'readonly')
    const store = tx.objectStore(EXT_STORE)
    const items = await idbReq(store.getAll())
    return Array.isArray(items) ? items : []
  } finally {
    db.close()
  }
}

export async function getInstalledExtension(id) {
  const db = await openDb()
  if (!db) {
    return memoryExtensions.get(id) || null
  }
  try {
    const tx = db.transaction(EXT_STORE, 'readonly')
    const item = await idbReq(tx.objectStore(EXT_STORE).get(id))
    return item || null
  } finally {
    db.close()
  }
}

export async function saveInstalledExtension(record) {
  if (!record || !record.id) throw new Error('Extension record requires an id')
  const normalized = {
    enabled: true,
    installedAt: new Date().toISOString(),
    ...record,
    updatedAt: new Date().toISOString()
  }

  const db = await openDb()
  if (!db) {
    memoryExtensions.set(normalized.id, normalized)
    return normalized
  }
  try {
    const tx = db.transaction(EXT_STORE, 'readwrite')
    await idbReq(tx.objectStore(EXT_STORE).put(normalized))
    return normalized
  } finally {
    db.close()
  }
}

export async function removeInstalledExtension(id) {
  const db = await openDb()
  if (!db) {
    memoryExtensions.delete(id)
    return true
  }
  try {
    const tx = db.transaction(EXT_STORE, 'readwrite')
    await idbReq(tx.objectStore(EXT_STORE).delete(id))
    return true
  } finally {
    db.close()
  }
}

export async function getExtensionPref(key, fallback = null) {
  const db = await openDb()
  if (!db) {
    return memoryPrefs.has(key) ? memoryPrefs.get(key) : fallback
  }
  try {
    const tx = db.transaction(PREF_STORE, 'readonly')
    const row = await idbReq(tx.objectStore(PREF_STORE).get(key))
    return row ? row.value : fallback
  } finally {
    db.close()
  }
}

export async function setExtensionPref(key, value) {
  const db = await openDb()
  if (!db) {
    memoryPrefs.set(key, value)
    return value
  }
  try {
    const tx = db.transaction(PREF_STORE, 'readwrite')
    await idbReq(tx.objectStore(PREF_STORE).put({ key, value }))
    return value
  } finally {
    db.close()
  }
}

export async function getCachedIcon(id) {
  if (!id) return null
  const db = await openDb()
  if (!db) {
    return memoryIcons.get(id) || null
  }
  try {
    const tx = db.transaction(ICON_STORE, 'readonly')
    const row = await idbReq(tx.objectStore(ICON_STORE).get(id))
    return row?.dataUrl || null
  } finally {
    db.close()
  }
}

export async function saveCachedIcon(id, dataUrl) {
  if (!id || !dataUrl || !String(dataUrl).startsWith('data:image/')) return null
  const db = await openDb()
  if (!db) {
    memoryIcons.set(id, dataUrl)
    return dataUrl
  }
  try {
    const tx = db.transaction(ICON_STORE, 'readwrite')
    await idbReq(tx.objectStore(ICON_STORE).put({ id, dataUrl, cachedAt: Date.now() }))
    return dataUrl
  } finally {
    db.close()
  }
}

export function clearMemoryStoresForTest() {
  memoryExtensions.clear()
  memoryPrefs.clear()
  memoryIcons.clear()
}
