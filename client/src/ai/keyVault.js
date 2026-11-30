/**
 * Browser-only IndexedDB Key Vault for OffCode AI Assistant (BYOK).
 *
 * - Keys are stored exclusively in browser IndexedDB (never sent to OffCode servers, never synced over Yjs).
 * - Optional Web Crypto AES-GCM 256-bit encryption using PBKDF2-SHA256 when user provides a passphrase.
 */

const VAULT_DB = 'offcode-ai-vault'
const VAULT_STORE = 'vault'
const VAULT_RECORD_ID = 'byok-v1'
const PBKDF2_ITERATIONS = 200000

const memoryVault = new Map()

export const DEFAULT_MODELS = {
  anthropic: 'claude-sonnet-4-5',
  openai: 'gpt-4.1-mini',
  gemini: 'gemini-2.5-flash'
}

export const DEFAULT_VAULT_DATA = {
  activeProvider: 'anthropic',
  models: { ...DEFAULT_MODELS },
  keys: {
    anthropic: '',
    openai: '',
    gemini: ''
  }
}

function hasIdb() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null
}

function hasSubtleCrypto() {
  return typeof globalThis !== 'undefined' && Boolean(globalThis.crypto?.subtle)
}

function toBase64(bytes) {
  let binary = ''
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i])
  }
  return btoa(binary)
}

function fromBase64(b64) {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function openVaultDb() {
  if (!hasIdb()) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(VAULT_DB, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(VAULT_STORE)) {
        db.createObjectStore(VAULT_STORE, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function readRawRecord() {
  const db = await openVaultDb()
  if (!db) return memoryVault.get(VAULT_RECORD_ID) || null
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE, 'readonly')
      const req = tx.objectStore(VAULT_STORE).get(VAULT_RECORD_ID)
      req.onsuccess = () => resolve(req.result || null)
      req.onerror = () => reject(req.error)
    })
  } finally {
    db.close()
  }
}

async function writeRawRecord(record) {
  const db = await openVaultDb()
  if (!db) {
    memoryVault.set(VAULT_RECORD_ID, record)
    return
  }
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE, 'readwrite')
      const req = tx.objectStore(VAULT_STORE).put(record)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } finally {
    db.close()
  }
}

async function deleteRawRecord() {
  const db = await openVaultDb()
  if (!db) {
    memoryVault.delete(VAULT_RECORD_ID)
    return
  }
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(VAULT_STORE, 'readwrite')
      const req = tx.objectStore(VAULT_STORE).delete(VAULT_RECORD_ID)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } finally {
    db.close()
  }
}

async function deriveAesKey(passphrase, saltBytes) {
  const subtle = globalThis.crypto.subtle
  const enc = new TextEncoder()
  const baseKey = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

export async function encryptPayloadWithPassphrase(plainObj, passphrase) {
  if (!hasSubtleCrypto()) {
    throw new Error('Web Crypto API is unavailable in this environment for passphrase encryption')
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16))
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const aesKey = await deriveAesKey(passphrase, salt)
  const encoded = new TextEncoder().encode(JSON.stringify(plainObj))
  const cipherBuf = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded)
  return {
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(cipherBuf)
  }
}

export async function decryptPayloadWithPassphrase(encObj, passphrase) {
  if (!hasSubtleCrypto()) {
    throw new Error('Web Crypto API is unavailable to decrypt vault')
  }
  const salt = fromBase64(encObj.salt)
  const iv = fromBase64(encObj.iv)
  const ciphertext = fromBase64(encObj.ciphertext)
  const aesKey = await deriveAesKey(passphrase, salt)
  const plainBuf = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ciphertext)
  return JSON.parse(new TextDecoder().decode(plainBuf))
}

function sanitizeVaultData(data = {}) {
  return {
    activeProvider: ['anthropic', 'openai', 'gemini'].includes(data.activeProvider) ? data.activeProvider : 'anthropic',
    models: {
      ...DEFAULT_MODELS,
      ...(data.models || {})
    },
    keys: {
      anthropic: String(data.keys?.anthropic || '').trim(),
      openai: String(data.keys?.openai || '').trim(),
      gemini: String(data.keys?.gemini || '').trim()
    }
  }
}

export async function loadAiVault() {
  const rec = await readRawRecord()
  if (!rec) {
    // Seamless check for legacy localStorage Gemini key if user already added one
    let legacyGemini = ''
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        legacyGemini = (window.localStorage.getItem('offcode-gemini-key') || '').trim()
      }
    } catch (_) {}

    if (legacyGemini) {
      return {
        hasRecord: false,
        isEncrypted: false,
        isLocked: false,
        data: sanitizeVaultData({
          activeProvider: 'gemini',
          keys: { gemini: legacyGemini }
        })
      }
    }

    return {
      hasRecord: false,
      isEncrypted: false,
      isLocked: false,
      data: sanitizeVaultData(DEFAULT_VAULT_DATA)
    }
  }

  if (rec.encrypted) {
    return {
      hasRecord: true,
      isEncrypted: true,
      isLocked: true,
      activeProvider: rec.activeProvider || 'anthropic',
      models: { ...DEFAULT_MODELS, ...(rec.models || {}) },
      configuredProviders: Array.isArray(rec.configuredProviders) ? rec.configuredProviders : [],
      data: sanitizeVaultData({
        activeProvider: rec.activeProvider || 'anthropic',
        models: rec.models
      })
    }
  }

  return {
    hasRecord: true,
    isEncrypted: false,
    isLocked: false,
    data: sanitizeVaultData(rec.data || {})
  }
}

export async function unlockAiVault(passphrase) {
  const rec = await readRawRecord()
  if (!rec || !rec.encrypted) {
    const loaded = await loadAiVault()
    return loaded.data
  }
  try {
    const plain = await decryptPayloadWithPassphrase(rec.payload, String(passphrase || ''))
    return sanitizeVaultData(plain)
  } catch (_) {
    throw new Error('Incorrect passphrase. Could not decrypt your local API keys.')
  }
}

export async function saveAiVault({ keys, activeProvider, models, passphrase = '' }) {
  const clean = sanitizeVaultData({ keys, activeProvider, models })
  const configuredProviders = Object.entries(clean.keys)
    .filter(([, val]) => Boolean(val))
    .map(([k]) => k)

  // Keep legacy Gemini localStorage key synced only when unencrypted & Gemini key exists
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (!passphrase && clean.keys.gemini) {
        window.localStorage.setItem('offcode-gemini-key', clean.keys.gemini)
      } else {
        window.localStorage.removeItem('offcode-gemini-key')
      }
    }
  } catch (_) {}

  if (passphrase && String(passphrase).trim()) {
    const payload = await encryptPayloadWithPassphrase(clean, String(passphrase).trim())
    await writeRawRecord({
      id: VAULT_RECORD_ID,
      encrypted: true,
      activeProvider: clean.activeProvider,
      models: clean.models,
      configuredProviders,
      payload,
      updatedAt: Date.now()
    })
    return {
      hasRecord: true,
      isEncrypted: true,
      isLocked: false,
      data: clean
    }
  }

  await writeRawRecord({
    id: VAULT_RECORD_ID,
    encrypted: false,
    data: clean,
    updatedAt: Date.now()
  })
  return {
    hasRecord: true,
    isEncrypted: false,
    isLocked: false,
    data: clean
  }
}

export async function clearAiVault() {
  await deleteRawRecord()
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem('offcode-gemini-key')
    }
  } catch (_) {}
}

export function clearMemoryVaultForTest() {
  memoryVault.clear()
}
