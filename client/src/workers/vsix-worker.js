/**
 * Web Worker for unpacking and parsing .vsix (ZIP) archives off the main thread.
 */
import { parseVsixArchive } from '../extensions/vsixParser.js'

self.onmessage = async (e) => {
  const { id, arrayBuffer } = e.data || {}
  try {
    const parsed = await parseVsixArchive(arrayBuffer)
    self.postMessage({ id, ok: true, result: parsed })
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) })
  }
}
