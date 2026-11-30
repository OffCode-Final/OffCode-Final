/**
 * Direct-from-browser BYOK AI client supporting Anthropic Claude, OpenAI, and Google Gemini (plus Groq).
 *
 * Security & privacy guarantees:
 * - Requests go directly from the user's browser over HTTPS to the chosen provider (never via OffCode servers).
 * - Never sends collaborator names, userIds, cursors, awareness states, or room chat history.
 * - Redacts potential API key substrings before surfacing errors or diagnostic messages.
 * - Works only when online; refuses requests cleanly when offline.
 */

import { streamChatWithGemini, buildChatFileContext } from './gemini.js'
import { DEFAULT_MODELS } from './keyVault.js'

export const PROVIDER_CATALOG = {
  anthropic: {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    endpoint: 'https://api.anthropic.com/v1/messages',
    keyPlaceholder: 'sk-ant-api03-...',
    docsUrl: 'https://console.anthropic.com/settings/keys',
    corsNote: 'Sends direct HTTPS request with anthropic-dangerous-direct-browser-access: true header.',
    presetModels: [
      'claude-sonnet-4-5',
      'claude-sonnet-5-5',
      'claude-haiku-4-5',
      'claude-opus-5-5'
    ]
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (GPT / Codex)',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    keyPlaceholder: 'sk-proj-... or sk-...',
    docsUrl: 'https://platform.openai.com/api-keys',
    corsNote: 'Sends direct HTTPS request to api.openai.com/v1/chat/completions with Bearer authorization.',
    presetModels: [
      'gpt-4.1-mini',
      'gpt-4.1',
      'gpt-4o-mini',
      'gpt-5-mini'
    ]
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
    keyPlaceholder: 'AIza... (or Groq gsk_...)',
    docsUrl: 'https://aistudio.google.com/app/apikey',
    corsNote: 'Sends direct HTTPS request using x-goog-api-key header (key never in URL).',
    presetModels: [
      'gemini-2.5-flash',
      'gemini-2.5-pro',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite'
    ]
  }
}

export function redactSecrets(text, secret = '') {
  let out = String(text || '')
  if (secret && secret.length >= 8) {
    out = out.split(secret).join('[REDACTED]')
  }
  return out
    .replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/sk-(?:proj-)?[A-Za-z0-9_-]{12,}/g, '[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
    .replace(/gsk_[A-Za-z0-9]{12,}/g, '[REDACTED]')
}

/**
 * Builds private, single-user prompt context: ONLY the active open file + user's selected/quoted code.
 * Never includes collaborators, room members, peer cursors, or room chat messages.
 */
export function buildPrivacySafePrompt({
  activeFile = null,
  activeLanguage = '',
  activeCode = '',
  aroundLine = 1,
  includeCurrentFile = true,
  quote = null,
  selectedCode = '',
  question = ''
}) {
  const ctxLines = []
  if (activeFile) {
    ctxLines.push(`Active file: ${activeFile} (${activeLanguage || 'Plain Text'})`)
  }
  if (includeCurrentFile && activeFile && activeCode) {
    const sliced = buildChatFileContext(activeCode, aroundLine)
    const rangeNote = sliced.truncated ? ` (lines ${sliced.startLine}-${sliced.endLine})` : ''
    ctxLines.push(`Open file${rangeNote}:\n\`\`\`${activeLanguage || ''}\n${sliced.text}\n\`\`\``)
  }
  if (quote?.text) {
    ctxLines.push(`Quoted snippet:\n\`\`\`\n${quote.text}\n\`\`\``)
  } else if (selectedCode && selectedCode.trim()) {
    ctxLines.push(`Selected code in editor:\n\`\`\`${activeLanguage || ''}\n${selectedCode}\n\`\`\``)
  }

  return ctxLines.length > 0 ? `${ctxLines.join('\n\n')}\n\nRequest:\n${question}` : question
}

function mapProviderError(provider, status, errMsg = '', apiKey = '') {
  const safeMsg = redactSecrets(errMsg, apiKey)
  if (status === 401 || status === 403 || /api[_ -]?key|authentication|unauthorized|invalid_x_api_key/i.test(safeMsg)) {
    const err = new Error(`Invalid ${PROVIDER_CATALOG[provider]?.label || provider} API key. Check your key in settings.`)
    err.isKeyError = true
    return err
  }
  if (status === 429) {
    return new Error(`${PROVIDER_CATALOG[provider]?.label || provider} rate limit or quota reached (429). Please wait or check billing.`)
  }
  if (status === 404) {
    return new Error(safeMsg || `Selected model was not found or is unavailable for your ${provider} key.`)
  }
  return new Error(safeMsg ? `${provider} error (${status}): ${safeMsg}` : `${provider} request failed (${status}).`)
}

export async function fetchProviderModels(provider, apiKey) {
  const key = String(apiKey || '').trim()
  if (!key) throw new Error('Enter an API key first to list available models.')
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Offline — reconnect to fetch models.')
  }

  if (provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/models', {
      method: 'GET',
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      }
    })
    if (!res.ok) {
      const b = await res.json().catch(() => ({}))
      throw mapProviderError('anthropic', res.status, b?.error?.message, key)
    }
    const data = await res.json()
    return (data.data || []).map((m) => m.id).filter(Boolean)
  }

  if (provider === 'openai') {
    const res = await fetch('https://api.openai.com/v1/models', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`
      }
    })
    if (!res.ok) {
      const b = await res.json().catch(() => ({}))
      throw mapProviderError('openai', res.status, b?.error?.message, key)
    }
    const data = await res.json()
    return (data.data || [])
      .map((m) => m.id)
      .filter((id) => /^(gpt-|o1|o3|o4|codex)/i.test(id))
      .slice(0, 25)
  }

  if (provider === 'gemini') {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      method: 'GET',
      headers: {
        'x-goog-api-key': key
      }
    })
    if (!res.ok) {
      const b = await res.json().catch(() => ({}))
      throw mapProviderError('gemini', res.status, b?.error?.message, key)
    }
    const data = await res.json()
    return (data.models || [])
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean)
      .slice(0, 20)
  }

  return PROVIDER_CATALOG[provider]?.presetModels || []
}

async function streamAnthropicChat({ apiKey, model, systemInstruction, messages, signal, onChunk }) {
  const controller = new AbortController()
  let timedOut = false
  let timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, 25000)

  const onOuterAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onOuterAbort, { once: true })
  }

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: model || DEFAULT_MODELS.anthropic,
        max_tokens: 4096,
        stream: true,
        system: systemInstruction,
        messages
      }),
      signal: controller.signal
    })

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}))
      throw mapProviderError('anthropic', res.status, errBody?.error?.message || '', apiKey)
    }

    const contentType = res.headers?.get?.('content-type') || ''
    if (!res.body || contentType.includes('application/json')) {
      const data = await res.json()
      const text = (data.content || []).map((c) => c.text || '').join('')
      const promptTokens = Number(data.usage?.input_tokens) || 0
      const outputTokens = Number(data.usage?.output_tokens) || 0
      if (onChunk && text) onChunk(text)
      return {
        text,
        usage: { promptTokens, outputTokens, totalTokens: promptTokens + outputTokens, approx: false }
      }
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let text = ''
    let inputTokens = 0
    let outputTokens = 0

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      clearTimeout(timer)
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 25000)

      buf += decoder.decode(value, { stream: true })
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() || ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        try {
          const ev = JSON.parse(payload)
          if (ev.type === 'message_start' && ev.message?.usage?.input_tokens) {
            inputTokens = Number(ev.message.usage.input_tokens) || 0
          } else if (ev.type === 'content_block_delta' && ev.delta?.text) {
            text += ev.delta.text
            if (onChunk) onChunk(text)
          } else if (ev.type === 'message_delta' && ev.usage?.output_tokens) {
            outputTokens = Number(ev.usage.output_tokens) || outputTokens
          }
        } catch (_) {}
      }
    }

    const approx = inputTokens === 0 && outputTokens === 0
    const p = inputTokens || Math.max(1, Math.ceil(JSON.stringify(messages).length / 4))
    const o = outputTokens || Math.ceil(text.length / 4)
    return {
      text,
      usage: { promptTokens: p, outputTokens: o, totalTokens: p + o, approx }
    }
  } catch (err) {
    if (signal?.aborted) {
      const abortErr = new Error('Stopped.')
      abortErr.isAbort = true
      throw abortErr
    }
    if (timedOut) {
      throw new Error('Claude request timed out after 25 seconds.')
    }
    throw err
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onOuterAbort)
  }
}

async function streamOpenAiChat({ apiKey, model, systemInstruction, messages, signal, onChunk }) {
  const controller = new AbortController()
  let timedOut = false
  let timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, 25000)

  const onOuterAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onOuterAbort, { once: true })
  }

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: model || DEFAULT_MODELS.openai,
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'system', content: systemInstruction }, ...messages]
      }),
      signal: controller.signal
    })

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}))
      throw mapProviderError('openai', res.status, errBody?.error?.message || '', apiKey)
    }

    const contentType = res.headers?.get?.('content-type') || ''
    if (!res.body || contentType.includes('application/json')) {
      const data = await res.json()
      const text = data?.choices?.[0]?.message?.content || ''
      const p = Number(data?.usage?.prompt_tokens) || 0
      const o = Number(data?.usage?.completion_tokens) || 0
      if (onChunk && text) onChunk(text)
      return {
        text,
        usage: { promptTokens: p, outputTokens: o, totalTokens: p + o, approx: false }
      }
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let text = ''
    let promptTokens = 0
    let outputTokens = 0

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      clearTimeout(timer)
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 25000)

      buf += decoder.decode(value, { stream: true })
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() || ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        try {
          const ev = JSON.parse(payload)
          const delta = ev?.choices?.[0]?.delta?.content || ''
          if (delta) {
            text += delta
            if (onChunk) onChunk(text)
          }
          if (ev.usage) {
            promptTokens = Number(ev.usage.prompt_tokens) || promptTokens
            outputTokens = Number(ev.usage.completion_tokens) || outputTokens
          }
        } catch (_) {}
      }
    }

    const approx = promptTokens === 0 && outputTokens === 0
    const p = promptTokens || Math.max(1, Math.ceil(JSON.stringify(messages).length / 4))
    const o = outputTokens || Math.ceil(text.length / 4)
    return {
      text,
      usage: { promptTokens: p, outputTokens: o, totalTokens: p + o, approx }
    }
  } catch (err) {
    if (signal?.aborted) {
      const abortErr = new Error('Stopped.')
      abortErr.isAbort = true
      throw abortErr
    }
    if (timedOut) {
      throw new Error('OpenAI request timed out after 25 seconds.')
    }
    throw err
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onOuterAbort)
  }
}

export async function streamByokChat({
  provider = 'gemini',
  apiKey,
  model,
  systemInstruction,
  turns = [],
  signal,
  onChunk
}) {
  const trimmedKey = String(apiKey || '').trim()
  if (!trimmedKey) {
    const err = new Error(`No API key added for ${PROVIDER_CATALOG[provider]?.label || provider}.`)
    err.isKeyError = true
    throw err
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('You are offline. AI Assistant requires an active internet connection.')
  }

  if (provider === 'anthropic') {
    const messages = turns.map((t) => ({
      role: t.role === 'assistant' ? 'assistant' : 'user',
      content: t.text
    }))
    return streamAnthropicChat({ apiKey: trimmedKey, model, systemInstruction, messages, signal, onChunk })
  }

  if (provider === 'openai') {
    const messages = turns.map((t) => ({
      role: t.role === 'assistant' ? 'assistant' : 'user',
      content: t.text
    }))
    return streamOpenAiChat({ apiKey: trimmedKey, model, systemInstruction, messages, signal, onChunk })
  }

  // Default: Google Gemini (or Groq gsk_ handled inside streamChatWithGemini)
  const contents = turns.map((t) => ({
    role: t.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: t.text }]
  }))
  return streamChatWithGemini({
    apiKey: trimmedKey,
    model: model || DEFAULT_MODELS.gemini,
    systemInstruction,
    contents,
    signal,
    onChunk
  })
}
