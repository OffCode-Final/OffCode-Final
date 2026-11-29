/**
 * Converts VS Code Color Theme JSON (colors + TextMate tokenColors)
 * to CodeMirror 6 EditorView.theme + HighlightStyle + preview palette.
 *
 * Note: CodeMirror 6 uses Lezer syntax trees (not TextMate regex grammars),
 * so TextMate scopes map approximately to semantic @lezer/highlight tags.
 */

import { EditorView } from '@codemirror/view'
import { HighlightStyle } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'

const SCOPE_TO_TAG = [
  ['comment', t.comment],
  ['string.regexp', t.regexp],
  ['string', t.string],
  ['constant.numeric', t.number],
  ['constant.language', [t.atom, t.bool]],
  ['constant', t.constant(t.name)],
  ['keyword.operator', t.operatorKeyword],
  ['keyword', t.keyword],
  ['storage.type', t.typeName],
  ['storage', t.modifier],
  ['entity.name.function', t.function(t.variableName)],
  ['support.function', t.function(t.variableName)],
  ['entity.name.class', t.className],
  ['entity.name.type', t.typeName],
  ['support.type', t.typeName],
  ['entity.name.tag', t.tagName],
  ['entity.other.attribute-name', t.attributeName],
  ['variable.parameter', t.variableName],
  ['variable.other.property', t.propertyName],
  ['variable', t.variableName],
  ['punctuation', t.punctuation],
  ['invalid', t.invalid],
  ['markup.heading', t.heading],
  ['markup.bold', t.strong],
  ['markup.italic', t.emphasis],
  ['markup.underline', t.link]
]

function normalizeColor(c) {
  if (!c || typeof c !== 'string') return null
  const trimmed = c.trim()
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return trimmed
  return null
}

function matchTagForScope(scopeStr) {
  const s = String(scopeStr || '').trim().toLowerCase()
  for (const [prefix, tag] of SCOPE_TO_TAG) {
    if (s === prefix || s.startsWith(prefix + '.')) {
      return tag
    }
  }
  return null
}

export function extractPreviewPalette(vsCodeTheme) {
  const colors = vsCodeTheme?.colors || {}
  const isDark = vsCodeTheme?.isDark !== false
  const bg = normalizeColor(colors['editor.background']) || (isDark ? '#1e1e1e' : '#ffffff')
  const fg = normalizeColor(colors['editor.foreground']) || (isDark ? '#d4d4d4' : '#24292f')
  const selection = normalizeColor(colors['editor.selectionBackground']) || (isDark ? 'rgba(59, 130, 246, 0.3)' : 'rgba(37, 99, 235, 0.2)')
  const activeLine = normalizeColor(colors['editor.lineHighlightBackground']) || (isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)')
  const gutterBg = normalizeColor(colors['editorGutter.background']) || bg
  const gutterFg = normalizeColor(colors['editorLineNumber.foreground']) || (isDark ? '#858585' : '#6e7781')
  const cursor = normalizeColor(colors['editorCursor.foreground']) || fg

  const tokenSamples = {
    keyword: isDark ? '#c678dd' : '#cf222e',
    string: isDark ? '#98c379' : '#0a3069',
    comment: isDark ? '#6a9955' : '#6e7781',
    func: isDark ? '#61afef' : '#8250df',
    number: isDark ? '#d19a66' : '#0550ae',
    type: isDark ? '#e5c07b' : '#953800'
  }

  for (const rule of vsCodeTheme?.tokenColors || []) {
    const fgColor = normalizeColor(rule?.settings?.foreground)
    if (!fgColor) continue
    const scopes = Array.isArray(rule.scope)
      ? rule.scope
      : String(rule.scope || '').split(',')
    for (const rawScope of scopes) {
      const sc = rawScope.trim().toLowerCase()
      if (sc.startsWith('keyword')) tokenSamples.keyword = fgColor
      else if (sc.startsWith('string')) tokenSamples.string = fgColor
      else if (sc.startsWith('comment')) tokenSamples.comment = fgColor
      else if (sc.startsWith('entity.name.function') || sc.startsWith('support.function')) tokenSamples.func = fgColor
      else if (sc.startsWith('constant.numeric')) tokenSamples.number = fgColor
      else if (sc.startsWith('entity.name.type') || sc.startsWith('support.type')) tokenSamples.type = fgColor
    }
  }

  return {
    isDark,
    bg,
    fg,
    selection,
    activeLine,
    gutterBg,
    gutterFg,
    cursor,
    tokenSamples
  }
}

export function buildCodeMirrorThemeFromVsCode(vsCodeTheme) {
  const palette = extractPreviewPalette(vsCodeTheme)

  const editorTheme = EditorView.theme(
    {
      '&': {
        backgroundColor: `${palette.bg} !important`,
        color: `${palette.fg} !important`
      },
      '.cm-scroller': {
        backgroundColor: palette.bg
      },
      '.cm-content': {
        color: palette.fg
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: `${palette.selection} !important`
      },
      '.cm-activeLine': {
        backgroundColor: `${palette.activeLine} !important`
      },
      '.cm-gutters': {
        backgroundColor: `${palette.gutterBg} !important`,
        color: `${palette.gutterFg} !important`,
        borderRight: '1px solid var(--border-color)'
      },
      '.cm-activeLineGutter': {
        backgroundColor: `${palette.activeLine} !important`,
        color: `${palette.fg} !important`
      }
    },
    { dark: palette.isDark }
  )

  const styleRules = []
  const seenTag = new Set()

  for (const rule of vsCodeTheme?.tokenColors || []) {
    const settings = rule?.settings || {}
    const color = normalizeColor(settings.foreground)
    const fontStyle = String(settings.fontStyle || '')
    if (!color && !fontStyle) continue

    const scopes = Array.isArray(rule.scope)
      ? rule.scope
      : String(rule.scope || '').split(',')

    for (const rawScope of scopes) {
      const tag = matchTagForScope(rawScope)
      if (!tag) continue
      const key = String(rawScope).trim().split('.')[0]
      if (seenTag.has(key)) continue
      seenTag.add(key)

      const spec = { tag }
      if (color) spec.color = color
      if (fontStyle.includes('italic')) spec.fontStyle = 'italic'
      if (fontStyle.includes('bold')) spec.fontWeight = 'bold'
      if (fontStyle.includes('underline')) spec.textDecoration = 'underline'
      styleRules.push(spec)
    }
  }

  if (styleRules.length === 0) {
    styleRules.push(
      { tag: t.keyword, color: palette.tokenSamples.keyword },
      { tag: t.string, color: palette.tokenSamples.string },
      { tag: t.comment, color: palette.tokenSamples.comment, fontStyle: 'italic' },
      { tag: t.function(t.variableName), color: palette.tokenSamples.func },
      { tag: t.number, color: palette.tokenSamples.number },
      { tag: t.typeName, color: palette.tokenSamples.type }
    )
  }

  return {
    palette,
    editorTheme,
    highlightStyle: HighlightStyle.define(styleRules)
  }
}
