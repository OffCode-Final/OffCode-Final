/**
 * Sandboxed Web Worker for OffCode-Native Extensions.
 *
 * - No DOM access (runs in Web Worker).
 * - Network & storage globals shadowed/disabled unless explicitly permitted.
 * - Exposes versioned message-passing API v1:
 *   commands.register, editor.getText, editor.applyEdit, statusBar.set, settings.get, decorations.set
 */

let currentToken = 0
const commandHandlers = new Map()
const eventHandlers = new Map()
const pendingRpc = new Map()

function rpcCall(method, params) {
  const callId = ++currentToken
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRpc.delete(callId)
      reject(new Error(`RPC timeout calling ${method}`))
    }, 2000)
    pendingRpc.set(callId, {
      resolve: (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      reject: (e) => {
        clearTimeout(timer)
        reject(e)
      }
    })
    self.postMessage({ type: 'rpc', callId, method, params })
  })
}

const api = {
  apiVersion: 1,
  commands: {
    register(id, title, fn) {
      commandHandlers.set(id, fn)
      self.postMessage({ type: 'register_command', id, title })
    }
  },
  editor: {
    getText() {
      return rpcCall('editor.getText', {})
    },
    applyEdit(edit) {
      return rpcCall('editor.applyEdit', edit)
    }
  },
  statusBar: {
    set(item) {
      return rpcCall('statusBar.set', item)
    }
  },
  settings: {
    get(key) {
      return rpcCall('settings.get', { key })
    }
  },
  decorations: {
    set(ranges) {
      return rpcCall('decorations.set', { ranges })
    }
  },
  on(eventName, fn) {
    if (!eventHandlers.has(eventName)) eventHandlers.set(eventName, [])
    eventHandlers.get(eventName).push(fn)
  }
}

// Block unpermitted network & storage surfaces inside the worker
function lockDownSandbox(permissions = []) {
  const blockFn = (name) => () => {
    throw new Error(`Permission denied inside extension sandbox: "${name}" is blocked`)
  }
  try {
    Object.defineProperty(self, 'fetch', { value: blockFn('network:fetch'), configurable: false })
    Object.defineProperty(self, 'XMLHttpRequest', { value: blockFn('network:xhr'), configurable: false })
    Object.defineProperty(self, 'WebSocket', { value: blockFn('network:ws'), configurable: false })
    Object.defineProperty(self, 'EventSource', { value: blockFn('network:sse'), configurable: false })
    Object.defineProperty(self, 'importScripts', { value: blockFn('importScripts'), configurable: false })
    if (!permissions.includes('storage:local')) {
      Object.defineProperty(self, 'indexedDB', { value: undefined, configurable: false })
    }
  } catch (_) {}
}

self.onmessage = async (e) => {
  const msg = e.data || {}

  if (msg.type === 'rpc_result') {
    const entry = pendingRpc.get(msg.callId)
    if (!entry) return
    pendingRpc.delete(msg.callId)
    if (msg.ok) entry.resolve(msg.result)
    else entry.reject(new Error(msg.error || 'RPC failed'))
    return
  }

  if (msg.type === 'init') {
    try {
      lockDownSandbox(msg.permissions || [])
      const runner = new Function('api', `'use strict';\n${msg.code || ''}`)
      await runner(api)
      self.postMessage({ type: 'ready' })
    } catch (err) {
      self.postMessage({ type: 'fatal', error: err?.message || String(err) })
    }
    return
  }

  if (msg.type === 'invoke_command') {
    const fn = commandHandlers.get(msg.commandId)
    if (!fn) {
      self.postMessage({ type: 'command_done', reqId: msg.reqId, ok: false, error: `Unknown command: ${msg.commandId}` })
      return
    }
    try {
      const result = await fn(msg.args)
      self.postMessage({ type: 'command_done', reqId: msg.reqId, ok: true, result })
    } catch (err) {
      self.postMessage({ type: 'command_done', reqId: msg.reqId, ok: false, error: err?.message || String(err) })
    }
    return
  }

  if (msg.type === 'emit_event') {
    const handlers = eventHandlers.get(msg.eventName) || []
    try {
      for (const h of handlers) {
        await h(msg.payload)
      }
      self.postMessage({ type: 'event_done', reqId: msg.reqId, ok: true })
    } catch (err) {
      self.postMessage({ type: 'event_done', reqId: msg.reqId, ok: false, error: err?.message || String(err) })
    }
  }
}
