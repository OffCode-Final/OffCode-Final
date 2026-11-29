/**
 * Extension Host Runtime for OffCode (Client-side, Per-User, Sandboxed).
 *
 * Responsibilities:
 * - Loads installed extensions from IndexedDB (zero network required offline).
 * - Aggregates active themes, snippets, languageConfigs, keymaps, commands, statusBarItems, decorations.
 * - Spawns & enforces time budgets + kill switches on sandboxed native extension workers.
 * - Isolates crashing extensions: automatically disables them with a user-visible message.
 * - Respects Safe Mode (disables all extensions cleanly without deleting them).
 */

import {
  listInstalledExtensions,
  saveInstalledExtension,
  removeInstalledExtension,
  getExtensionPref,
  setExtensionPref
} from './idb.js'
import { BUILTIN_NATIVE_EXTENSIONS, sha256Hex, validateNativeManifest } from './nativeCatalog.js'

const WORKER_CALL_TIMEOUT_MS = 2500

export function createExtensionHost({
  onStateChange = () => {},
  onError = () => {},
  getEditorContext = () => ({ text: '', language: '', cursor: 0 }),
  applyEditorEdit = () => false,
  storage = {
    listInstalledExtensions,
    saveInstalledExtension,
    removeInstalledExtension,
    getExtensionPref,
    setExtensionPref
  }
} = {}) {
  let installed = []
  let safeMode = false
  let activeThemeExtensionId = null // { extensionId, themeId } | null
  let activeDecorations = new Map() // extensionId -> ranges[]
  let activeStatusItems = new Map() // extensionId -> { text, tone }
  let workerPool = new Map() // extensionId -> { worker, commands: Map }
  let vimModeActive = false

  function hasPermission(ext, perm) {
    return Array.isArray(ext?.permissions) && ext.permissions.includes(perm)
  }

  function terminateWorker(extensionId) {
    const entry = workerPool.get(extensionId)
    if (entry?.worker) {
      try {
        entry.worker.terminate()
      } catch (_) {}
    }
    workerPool.delete(extensionId)
    activeDecorations.delete(extensionId)
    activeStatusItems.delete(extensionId)
  }

  function terminateAllWorkers() {
    for (const id of Array.from(workerPool.keys())) {
      terminateWorker(id)
    }
  }

  async function disableCrashedExtension(extId, reason) {
    terminateWorker(extId)
    const target = installed.find((e) => e.id === extId)
    if (target) {
      const updated = await storage.saveInstalledExtension({
        ...target,
        enabled: false,
        lastError: reason
      })
      installed = installed.map((e) => (e.id === extId ? updated : e))
    }
    onError(extId, reason)
    emitAggregate()
  }

  function startNativeWorker(ext) {
    if (!ext?.workerCode || typeof Worker === 'undefined') return
    terminateWorker(ext.id)

    try {
      const worker = new Worker(new URL('../workers/native-extension-worker.js', import.meta.url), {
        type: 'module'
      })
      const entry = { worker, commands: new Map(), pending: new Map(), seq: 0 }
      workerPool.set(ext.id, entry)

      worker.onmessage = async (e) => {
        const msg = e.data || {}
        if (msg.type === 'register_command') {
          entry.commands.set(msg.id, { id: msg.id, title: msg.title, extensionId: ext.id })
          emitAggregate()
          return
        }
        if (msg.type === 'rpc') {
          try {
            let result = null
            if (msg.method === 'editor.getText') {
              if (!hasPermission(ext, 'editor:read')) throw new Error('Missing permission: editor:read')
              result = getEditorContext()
            } else if (msg.method === 'editor.applyEdit') {
              if (!hasPermission(ext, 'editor:edit')) throw new Error('Missing permission: editor:edit')
              result = applyEditorEdit(msg.params)
            } else if (msg.method === 'statusBar.set') {
              if (!hasPermission(ext, 'statusbar:write')) throw new Error('Missing permission: statusbar:write')
              activeStatusItems.set(ext.id, msg.params)
              emitAggregate()
              result = true
            } else if (msg.method === 'decorations.set') {
              if (!hasPermission(ext, 'decorations:write')) throw new Error('Missing permission: decorations:write')
              activeDecorations.set(ext.id, Array.isArray(msg.params?.ranges) ? msg.params.ranges : [])
              emitAggregate()
              result = true
            } else if (msg.method === 'settings.get') {
              if (!hasPermission(ext, 'settings:read')) throw new Error('Missing permission: settings:read')
              result = await storage.getExtensionPref(`ext:${ext.id}:${msg.params?.key}`, null)
            } else {
              throw new Error(`Unknown API method: ${msg.method}`)
            }
            worker.postMessage({ type: 'rpc_result', callId: msg.callId, ok: true, result })
          } catch (err) {
            worker.postMessage({ type: 'rpc_result', callId: msg.callId, ok: false, error: err?.message || String(err) })
          }
          return
        }
        if (msg.type === 'command_done' || msg.type === 'event_done') {
          const pending = entry.pending.get(msg.reqId)
          if (pending) {
            entry.pending.delete(msg.reqId)
            if (msg.ok) pending.resolve(msg.result)
            else pending.reject(new Error(msg.error || 'Extension error'))
          }
          return
        }
        if (msg.type === 'fatal') {
          disableCrashedExtension(ext.id, msg.error || 'Extension worker crashed during startup')
        }
      }

      worker.onerror = (err) => {
        disableCrashedExtension(ext.id, err?.message || 'Uncaught worker error')
      }

      worker.postMessage({
        type: 'init',
        permissions: ext.permissions || [],
        code: ext.workerCode
      })
    } catch (err) {
      disableCrashedExtension(ext.id, err?.message || 'Failed to launch worker')
    }
  }

  function getSnapshot() {
    const active = safeMode ? [] : installed.filter((e) => e.enabled && !e.lastError)

    const themes = []
    const snippetsByLang = {}
    const languageConfigs = {}
    const commands = []
    let vimEnabled = false

    for (const ext of active) {
      const contrib = ext.contributions || ext.contributes || {}
      if (Array.isArray(contrib.themes)) {
        for (const th of contrib.themes) {
          themes.push({ ...th, extensionId: ext.id, extensionName: ext.displayName || ext.name })
        }
      }
      if (contrib.snippets && typeof contrib.snippets === 'object') {
        for (const [lang, list] of Object.entries(contrib.snippets)) {
          if (!snippetsByLang[lang]) snippetsByLang[lang] = []
          for (const item of list || []) {
            snippetsByLang[lang].push({ ...item, extensionId: ext.id })
          }
        }
      }
      if (contrib.languageConfigs && typeof contrib.languageConfigs === 'object') {
        for (const [lang, cfg] of Object.entries(contrib.languageConfigs)) {
          languageConfigs[lang] = cfg
        }
      }
      if (Array.isArray(contrib.keymaps) && contrib.keymaps.some((k) => k.mode === 'vim-lite')) {
        vimEnabled = true
      }
      if (Array.isArray(contrib.commands)) {
        for (const cmd of contrib.commands) {
          commands.push({ ...cmd, extensionId: ext.id })
        }
      }
    }

    const activeTheme =
      !safeMode && activeThemeExtensionId
        ? themes.find(
            (t) =>
              t.extensionId === activeThemeExtensionId.extensionId &&
              t.id === activeThemeExtensionId.themeId
          ) || null
        : null

    const decorations = safeMode
      ? []
      : Array.from(activeDecorations.values()).flat()

    const statusBarItems = safeMode
      ? []
      : Array.from(activeStatusItems.entries()).map(([extensionId, item]) => ({
          extensionId,
          ...item
        }))

    return {
      installed,
      safeMode,
      activeTheme,
      activeThemeSelection: activeThemeExtensionId,
      themes,
      snippetsByLang,
      languageConfigs,
      commands,
      vimEnabled,
      vimModeActive: vimEnabled && vimModeActive,
      decorations,
      statusBarItems
    }
  }

  function emitAggregate() {
    onStateChange(getSnapshot())
  }

  function syncWorkers() {
    if (safeMode) {
      terminateAllWorkers()
      return
    }
    const activeIds = new Set(installed.filter((e) => e.enabled && e.workerCode).map((e) => e.id))
    for (const id of Array.from(workerPool.keys())) {
      if (!activeIds.has(id)) terminateWorker(id)
    }
    for (const ext of installed) {
      if (ext.enabled && ext.workerCode && !workerPool.has(ext.id)) {
        startNativeWorker(ext)
      }
    }
  }

  async function init() {
    installed = await storage.listInstalledExtensions()
    safeMode = Boolean(await storage.getExtensionPref('safeMode', false))
    activeThemeExtensionId = await storage.getExtensionPref('activeTheme', null)
    syncWorkers()
    emitAggregate()
    return getSnapshot()
  }

  async function installExtension(record) {
    const saved = await storage.saveInstalledExtension({ ...record, lastError: null })
    const exists = installed.some((e) => e.id === saved.id)
    installed = exists ? installed.map((e) => (e.id === saved.id ? saved : e)) : [...installed, saved]
    syncWorkers()
    emitAggregate()
    return saved
  }

  async function installBuiltinExtension(builtinId) {
    const raw = BUILTIN_NATIVE_EXTENSIONS.find((b) => b.id === builtinId)
    if (!raw) throw new Error(`Unknown built-in extension: ${builtinId}`)
    const manifest = validateNativeManifest(raw)
    const checksum = await sha256Hex(JSON.stringify({ id: manifest.id, version: manifest.version, workerCode: raw.workerCode || '' }))
    return installExtension({
      ...manifest,
      source: 'native',
      checksum,
      supported: true,
      canInstall: true,
      supportStatus: 'supported',
      supportMessage: 'Built-in OffCode extension (MIT)',
      contributions: manifest.contributes || {},
      workerCode: raw.workerCode || null,
      enabled: true,
      trusted: true
    })
  }

  async function setEnabled(id, enabled) {
    const target = installed.find((e) => e.id === id)
    if (!target) return null
    const updated = await storage.saveInstalledExtension({
      ...target,
      enabled: Boolean(enabled),
      lastError: enabled ? null : target.lastError
    })
    installed = installed.map((e) => (e.id === id ? updated : e))
    syncWorkers()
    emitAggregate()
    return updated
  }

  async function uninstall(id) {
    terminateWorker(id)
    await storage.removeInstalledExtension(id)
    installed = installed.filter((e) => e.id !== id)
    if (activeThemeExtensionId?.extensionId === id) {
      activeThemeExtensionId = null
      await storage.setExtensionPref('activeTheme', null)
    }
    emitAggregate()
  }

  async function setSafeMode(next) {
    safeMode = Boolean(next)
    await storage.setExtensionPref('safeMode', safeMode)
    syncWorkers()
    emitAggregate()
  }

  async function setActiveTheme(selection) {
    activeThemeExtensionId = selection
    await storage.setExtensionPref('activeTheme', selection)
    emitAggregate()
  }

  async function runCommand(commandId, args = {}) {
    if (safeMode) throw new Error('Extensions are disabled in Safe Mode')
    if (commandId === 'vim.toggle') {
      vimModeActive = !vimModeActive
      emitAggregate()
      return { ok: true, vimModeActive }
    }

    for (const [extId, entry] of workerPool.entries()) {
      const ext = installed.find((e) => e.id === extId)
      const hasStaticCmd = ext?.contributes?.commands?.some((c) => c.id === commandId) || ext?.contributions?.commands?.some((c) => c.id === commandId)
      if (!entry.commands.has(commandId) && !hasStaticCmd) continue

      const reqId = ++entry.seq
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          entry.pending.delete(reqId)
          disableCrashedExtension(extId, `Killed: command "${commandId}" exceeded ${WORKER_CALL_TIMEOUT_MS}ms budget`)
          reject(new Error(`Extension "${extId}" timed out and was stopped`))
        }, WORKER_CALL_TIMEOUT_MS)

        entry.pending.set(reqId, {
          resolve: (res) => {
            clearTimeout(timer)
            resolve(res)
          },
          reject: (err) => {
            clearTimeout(timer)
            reject(err)
          }
        })
        entry.worker.postMessage({ type: 'invoke_command', reqId, commandId, args })
      })
    }
    throw new Error(`Command not available: ${commandId}`)
  }

  function notifyDocumentChanged() {
    if (safeMode) return
    for (const [extId, entry] of workerPool.entries()) {
      const reqId = ++entry.seq
      try {
        entry.worker.postMessage({ type: 'emit_event', reqId, eventName: 'documentChanged' })
      } catch (err) {
        disableCrashedExtension(extId, err?.message || 'Worker postMessage failed')
      }
    }
  }

  return {
    init,
    getSnapshot,
    installExtension,
    installBuiltinExtension,
    setEnabled,
    uninstall,
    setSafeMode,
    setActiveTheme,
    runCommand,
    notifyDocumentChanged,
    killSwitch: terminateAllWorkers,
    killExtension: terminateWorker
  }
}
