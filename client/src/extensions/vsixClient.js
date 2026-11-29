/**
 * Off-main-thread .vsix archive parser client using vsix-worker.js,
 * with a clean fallback to direct parsing when Web Workers are unavailable.
 */

import { parseVsixArchive } from './vsixParser.js'

let workerSeq = 0

export async function parseVsixInWorker(arrayBuffer) {
  if (typeof Worker === 'undefined') {
    return parseVsixArchive(arrayBuffer)
  }

  return new Promise((resolve, reject) => {
    let worker
    try {
      worker = new Worker(new URL('../workers/vsix-worker.js', import.meta.url), {
        type: 'module'
      })
    } catch (_) {
      parseVsixArchive(arrayBuffer).then(resolve, reject)
      return
    }

    const reqId = ++workerSeq
    const timer = setTimeout(() => {
      try {
        worker.terminate()
      } catch (_) {}
      reject(new Error('Timed out parsing .vsix archive'))
    }, 15000)

    worker.onmessage = (e) => {
      const msg = e.data || {}
      if (msg.id !== reqId) return
      clearTimeout(timer)
      try {
        worker.terminate()
      } catch (_) {}
      if (msg.ok) resolve(msg.result)
      else reject(new Error(msg.error || 'Failed to parse .vsix archive'))
    }

    worker.onerror = (err) => {
      clearTimeout(timer)
      try {
        worker.terminate()
      } catch (_) {}
      reject(new Error(err?.message || 'VSIX worker crashed'))
    }

    // Transfer a copy so caller buffer stays intact if needed
    const copy = arrayBuffer.slice(0)
    worker.postMessage({ id: reqId, arrayBuffer: copy }, [copy])
  })
}
