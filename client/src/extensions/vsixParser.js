/**
 * Safe Data-Only .vsix (ZIP) Extension Parser for OffCode.
 *
 * Runs inside a Web Worker (or directly in unit tests).
 * Enforces strict zip-bomb, path-traversal, JSON size, and entry-point safety checks.
 */

import JSZip from 'jszip'

export const MAX_VSIX_ARCHIVE_BYTES = 20 * 1024 * 1024 // 20 MB
export const MAX_VSIX_ENTRIES = 1500
export const MAX_VSIX_UNCOMPRESSED_BYTES = 40 * 1024 * 1024 // 40 MB
export const MAX_JSON_FILE_BYTES = 2 * 1024 * 1024 // 2 MB
export const MAX_INCLUDE_DEPTH = 5

const SUPPORTED_CONTRIBUTE_KEYS = new Set([
  'themes',
  'snippets',
  'languages',
  'iconThemes'
])

/**
 * Strips // line comments, /* block comments * /, and trailing commas from JSONC safely.
 */
export function parseJsonc(rawText) {
  if (typeof rawText !== 'string') throw new Error('Expected JSONC string')
  if (rawText.length > MAX_JSON_FILE_BYTES) {
    throw new Error(`JSON file exceeds ${MAX_JSON_FILE_BYTES} byte limit`)
  }

  let out = ''
  let inString = false
  let escapeNext = false
  let i = 0
  const len = rawText.length

  while (i < len) {
    const ch = rawText[i]
    const next = rawText[i + 1]

    if (inString) {
      out += ch
      if (escapeNext) {
        escapeNext = false
      } else if (ch === '\\') {
        escapeNext = true
      } else if (ch === '"') {
        inString = false
      }
      i += 1
      continue
    }

    if (ch === '"') {
      inString = true
      out += ch
      i += 1
      continue
    }

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2
      while (i < len && rawText[i] !== '\n' && rawText[i] !== '\r') i += 1
      continue
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(rawText[i] === '*' && rawText[i + 1] === '/')) i += 1
      i += 2
      continue
    }

    out += ch
    i += 1
  }

  // Remove trailing commas outside strings
  let cleaned = ''
  inString = false
  escapeNext = false
  for (let j = 0; j < out.length; j += 1) {
    const ch = out[j]
    if (inString) {
      cleaned += ch
      if (escapeNext) escapeNext = false
      else if (ch === '\\') escapeNext = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      cleaned += ch
      continue
    }
    if (ch === ',') {
      let k = j + 1
      while (k < out.length && /\s/.test(out[k])) k += 1
      if (out[k] === '}' || out[k] === ']') {
        continue
      }
    }
    cleaned += ch
  }

  return JSON.parse(cleaned)
}

/**
 * Validates and normalizes an archive entry path against path-traversal attacks.
 */
export function isSafeArchivePath(entryName) {
  if (!entryName || typeof entryName !== 'string') return false
  if (entryName.includes('\0') || entryName.includes('\\')) return false
  if (entryName.startsWith('/')) return false
  const parts = entryName.split('/')
  if (parts.some((p) => p === '..')) return false
  return true
}

/**
 * Resolves a relative path from a base directory inside the zip archive.
 */
export function resolveArchiveRelativePath(baseFile, relPath) {
  const cleanRel = String(relPath || '').replace(/\\/g, '/').trim()
  if (!cleanRel || cleanRel.includes('\0') || cleanRel.startsWith('/')) return null
  const baseDir = baseFile.includes('/') ? baseFile.slice(0, baseFile.lastIndexOf('/')) : ''
  const stack = baseDir ? baseDir.split('/').filter(Boolean) : []
  for (const part of cleanRel.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length === 0) return null
      stack.pop()
    } else {
      stack.push(part)
    }
  }
  return stack.join('/')
}

/**
 * Converts a VS Code snippet body (array or string) to CodeMirror 6 snippet template syntax.
 */
export function convertVsCodeSnippetBody(body) {
  const raw = Array.isArray(body) ? body.join('\n') : String(body || '')
  // Convert ${1|opt1,opt2|} choices to ${1:opt1}
  let converted = raw.replace(/\$\{(\d+)\|([^|}]+)[^}]*\}/g, '${$1:$2}')
  // Convert $0 final cursor marker to CodeMirror ${}
  converted = converted.replace(/\$0\b|\$\{0\}/g, '${}')
  // Convert bare $1, $2 to ${1}, ${2} so CodeMirror handles them consistently
  converted = converted.replace(/\$(\d+)(?!\d)/g, '${$1}')
  // Replace common VS Code variables with sensible static placeholders
  converted = converted
    .replace(/\$\{?TM_FILENAME_BASE\}?/g, '${file}')
    .replace(/\$\{?TM_FILENAME\}?/g, '${file}')
    .replace(/\$\{?CLIPBOARD\}?/g, '')
  return converted
}

/**
 * Normalizes VS Code language IDs to OffCode extensions/language IDs.
 */
export function normalizeLanguageId(vsLang) {
  const key = String(vsLang || '').trim().toLowerCase()
  const aliases = {
    javascriptreact: 'jsx',
    typescriptreact: 'tsx',
    javascript: 'js',
    typescript: 'ts',
    python: 'py',
    csharp: 'cs',
    'c++': 'cpp',
    golang: 'go',
    shellscript: 'sh'
  }
  return aliases[key] || key
}

/**
 * Loads a theme JSON file recursively resolving "include" chains (cycle & depth guarded).
 */
async function loadThemeWithIncludes(zip, entryPath, depth = 0, visited = new Set()) {
  if (depth > MAX_INCLUDE_DEPTH) {
    throw new Error(`Theme include chain exceeded max depth (${MAX_INCLUDE_DEPTH})`)
  }
  if (visited.has(entryPath)) {
    throw new Error(`Circular theme include detected at ${entryPath}`)
  }
  visited.add(entryPath)

  const file = zip.file(entryPath)
  if (!file) throw new Error(`Missing theme file: ${entryPath}`)
  const text = await file.async('string')
  const parsed = parseJsonc(text)

  let mergedColors = {}
  let mergedTokenColors = []

  if (typeof parsed.include === 'string' && parsed.include.trim()) {
    const parentPath = resolveArchiveRelativePath(entryPath, parsed.include)
    if (parentPath && zip.file(parentPath)) {
      const parentTheme = await loadThemeWithIncludes(zip, parentPath, depth + 1, visited)
      mergedColors = { ...parentTheme.colors }
      mergedTokenColors = [...parentTheme.tokenColors]
    }
  }

  if (parsed.colors && typeof parsed.colors === 'object') {
    mergedColors = { ...mergedColors, ...parsed.colors }
  }
  if (Array.isArray(parsed.tokenColors)) {
    mergedTokenColors = [...mergedTokenColors, ...parsed.tokenColors]
  }

  return {
    type: parsed.type || null,
    colors: mergedColors,
    tokenColors: mergedTokenColors
  }
}

/**
 * Parses and validates a .vsix ArrayBuffer into data-only OffCode contributions.
 */
export async function parseVsixArchive(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength === 0) {
    throw new Error('Empty .vsix archive')
  }
  if (arrayBuffer.byteLength > MAX_VSIX_ARCHIVE_BYTES) {
    throw new Error(`Archive exceeds ${Math.round(MAX_VSIX_ARCHIVE_BYTES / (1024 * 1024))} MB limit`)
  }

  const zip = await JSZip.loadAsync(arrayBuffer)
  const allFiles = Object.values(zip.files)

  if (allFiles.length > MAX_VSIX_ENTRIES) {
    throw new Error(`Archive has too many entries (${allFiles.length} > ${MAX_VSIX_ENTRIES})`)
  }

  let totalUncompressed = 0
  for (const entry of allFiles) {
    if (!isSafeArchivePath(entry.name)) {
      throw new Error(`Unsafe archive path rejected: ${entry.name}`)
    }
    const uncompressedSize = entry._data?.uncompressedSize || 0
    totalUncompressed += uncompressedSize
    if (totalUncompressed > MAX_VSIX_UNCOMPRESSED_BYTES) {
      throw new Error('Archive rejected: uncompressed size exceeds 40 MB safety limit')
    }
  }

  const manifestEntry = zip.file('extension/package.json') || zip.file('package.json')
  if (!manifestEntry) {
    throw new Error('Invalid .vsix: missing extension/package.json')
  }
  const rootPrefix = manifestEntry.name.startsWith('extension/') ? 'extension/' : ''
  const pkgText = await manifestEntry.async('string')
  const pkg = parseJsonc(pkgText)

  const hasCodeEntryPoint = Boolean(pkg.main || pkg.browser)
  const contributes = pkg.contributes && typeof pkg.contributes === 'object' ? pkg.contributes : {}
  const contributeKeys = Object.keys(contributes)
  const ignoredContributions = contributeKeys.filter((k) => !SUPPORTED_CONTRIBUTE_KEYS.has(k))
  if (pkg.main) ignoredContributions.unshift('main (VS Code Node extension host)')
  if (pkg.browser) ignoredContributions.unshift('browser (VS Code Web extension host)')

  const themes = []
  const snippets = {}
  const languageConfigs = {}
  const iconThemes = []

  // Parse themes
  if (Array.isArray(contributes.themes)) {
    for (const themeDecl of contributes.themes) {
      if (!themeDecl?.path) continue
      const resolvedPath = resolveArchiveRelativePath(`${rootPrefix}package.json`, themeDecl.path)
      if (!resolvedPath || !zip.file(resolvedPath)) continue
      try {
        const themeData = await loadThemeWithIncludes(zip, resolvedPath)
        const uiTheme = themeDecl.uiTheme || (themeData.type === 'light' ? 'vs' : 'vs-dark')
        themes.push({
          id: themeDecl.id || themeDecl.label || resolvedPath,
          label: themeDecl.label || themeDecl.id || 'Custom Theme',
          uiTheme,
          isDark: uiTheme !== 'vs',
          colors: themeData.colors,
          tokenColors: themeData.tokenColors
        })
      } catch (_) {
        // Skip malformed single theme without crashing the rest
      }
    }
  }

  // Parse snippets
  if (Array.isArray(contributes.snippets)) {
    for (const snipDecl of contributes.snippets) {
      if (!snipDecl?.path || !snipDecl?.language) continue
      const resolvedPath = resolveArchiveRelativePath(`${rootPrefix}package.json`, snipDecl.path)
      const file = resolvedPath ? zip.file(resolvedPath) : null
      if (!file) continue
      try {
        const snipJson = parseJsonc(await file.async('string'))
        const langId = normalizeLanguageId(snipDecl.language)
        if (!snippets[langId]) snippets[langId] = []

        for (const [name, def] of Object.entries(snipJson || {})) {
          if (!def || !def.prefix || !def.body) continue
          const prefixes = Array.isArray(def.prefix) ? def.prefix : [def.prefix]
          const template = convertVsCodeSnippetBody(def.body)
          for (const prefix of prefixes) {
            if (typeof prefix !== 'string' || !prefix.trim()) continue
            snippets[langId].push({
              label: prefix.trim(),
              template,
              detail: def.description || name,
              name
            })
          }
        }
      } catch (_) {}
    }
  }

  // Parse language configurations
  if (Array.isArray(contributes.languages)) {
    for (const langDecl of contributes.languages) {
      if (!langDecl?.id || !langDecl?.configuration) continue
      const resolvedPath = resolveArchiveRelativePath(`${rootPrefix}package.json`, langDecl.configuration)
      const file = resolvedPath ? zip.file(resolvedPath) : null
      if (!file) continue
      try {
        const cfg = parseJsonc(await file.async('string'))
        const langId = normalizeLanguageId(langDecl.id)
        languageConfigs[langId] = {
          extensions: (langDecl.extensions || []).map((e) => String(e).replace(/^\./, '').toLowerCase()),
          comments: cfg.comments || null,
          brackets: Array.isArray(cfg.brackets) ? cfg.brackets : [],
          autoClosingPairs: Array.isArray(cfg.autoClosingPairs) ? cfg.autoClosingPairs : [],
          surroundingPairs: Array.isArray(cfg.surroundingPairs) ? cfg.surroundingPairs : []
        }
      } catch (_) {}
    }
  }

  // Parse file icon themes (lightweight)
  if (Array.isArray(contributes.iconThemes)) {
    for (const iconDecl of contributes.iconThemes) {
      if (!iconDecl?.path) continue
      const resolvedPath = resolveArchiveRelativePath(`${rootPrefix}package.json`, iconDecl.path)
      const file = resolvedPath ? zip.file(resolvedPath) : null
      if (!file) continue
      try {
        const iconJson = parseJsonc(await file.async('string'))
        iconThemes.push({
          id: iconDecl.id || iconDecl.label || 'icon-theme',
          label: iconDecl.label || iconDecl.id || 'Icon Theme',
          fileExtensions: iconJson.fileExtensions || {},
          fileNames: iconJson.fileNames || {},
          iconDefinitionsCount: Object.keys(iconJson.iconDefinitions || {}).length
        })
      } catch (_) {}
    }
  }

  // Optional local README & PNG icon inside .vsix
  let readmeMarkdown = null
  const readmeEntry = zip.file(`${rootPrefix}README.md`) || zip.file(`${rootPrefix}readme.md`)
  if (readmeEntry) {
    try {
      const txt = await readmeEntry.async('string')
      readmeMarkdown = txt.slice(0, 200000)
    } catch (_) {}
  }

  const hasDataContributions =
    themes.length > 0 ||
    Object.keys(snippets).length > 0 ||
    Object.keys(languageConfigs).length > 0 ||
    iconThemes.length > 0

  const supported = !hasCodeEntryPoint && hasDataContributions
  const supportStatus = hasCodeEntryPoint
    ? 'unsupported'
    : hasDataContributions && ignoredContributions.length > 0
    ? 'partial'
    : hasDataContributions
    ? 'supported'
    : 'unsupported'

  const supportMessage = hasCodeEntryPoint
    ? 'Needs the VS Code extension host: not supported on the web version'
    : hasDataContributions
    ? ignoredContributions.length > 0
      ? `Partially supported (data-only). Ignored: ${ignoredContributions.join(', ')}`
      : 'Fully supported (data-only)'
    : 'No supported web data contributions found (themes, snippets, or language configurations)'

  return {
    id: `${pkg.publisher || 'local'}.${pkg.name}`,
    name: pkg.name || 'unknown',
    displayName: pkg.displayName || pkg.name || 'Unknown Extension',
    publisher: pkg.publisher || 'unknown',
    version: pkg.version || '0.0.0',
    description: pkg.description || '',
    license: typeof pkg.license === 'string' ? pkg.license : 'Unknown',
    hasCodeEntryPoint,
    supported,
    canInstall: supported,
    supportStatus,
    supportMessage,
    ignoredContributions,
    readmeMarkdown,
    contributions: {
      themes,
      snippets,
      languageConfigs,
      iconThemes
    }
  }
}
