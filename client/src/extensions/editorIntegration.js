/**
 * CodeMirror 6 adapters for OffCode extensions:
 * - Snippets -> snippetCompletion source
 * - Language configuration -> commentTokens / closeBrackets
 * - TODO/FIXME decorations -> Decoration.mark
 * - Extension commands & Vim-lite keymaps -> keymap.of([...])
 */

import { Decoration, EditorView, keymap } from '@codemirror/view'
import { EditorSelection, EditorState, Prec } from '@codemirror/state'
import { snippetCompletion } from '@codemirror/autocomplete'
import { getFileExtension } from '../utils/helpers'

export function buildExtensionSnippetsSource(activeFile, extensionState) {
  const ext = getFileExtension(activeFile)
  const map = extensionState?.snippetsByLang || {}
  const items = map[ext] || []
  if (!items.length) return null

  const completions = items.map((s) =>
    snippetCompletion(s.template, {
      label: s.label,
      type: 'snippet',
      detail: s.detail || 'extension snippet'
    })
  )

  return (context) => {
    const word = context.matchBefore(/[\w.$]+/)
    if (!word && !context.explicit) return null
    return {
      from: word ? word.from : context.pos,
      options: completions,
      validFor: /^[\w.$]*$/
    }
  }
}

export function buildExtensionLanguageData(activeFile, extensionState) {
  const ext = getFileExtension(activeFile)
  const cfg = extensionState?.languageConfigs?.[ext]
  if (!cfg) return []
  const langData = {}
  if (cfg.comments) {
    langData.commentTokens = {
      ...(cfg.comments.lineComment ? { line: cfg.comments.lineComment } : {}),
      ...(Array.isArray(cfg.comments.blockComment) && cfg.comments.blockComment.length === 2
        ? { block: { open: cfg.comments.blockComment[0], close: cfg.comments.blockComment[1] } }
        : {})
    }
  }
  if (Array.isArray(cfg.autoClosingPairs) && cfg.autoClosingPairs.length > 0) {
    langData.closeBrackets = {
      brackets: cfg.autoClosingPairs.map((p) => (Array.isArray(p) ? p[0] : p.open)).filter(Boolean)
    }
  }
  return EditorState.languageData.of(() => [langData])
}

export function buildExtensionDecorations(decorations = []) {
  if (!Array.isArray(decorations) || decorations.length === 0) return []
  return EditorView.decorations.compute(['doc'], (state) => {
    const docLen = state.doc.length
    const marks = []
    for (const d of decorations) {
      if (typeof d?.from !== 'number' || typeof d?.to !== 'number') continue
      if (d.from < 0 || d.to > docLen || d.from >= d.to) continue
      const cls = d.tag === 'FIXME' || d.tag === 'HACK'
        ? 'cm-ext-todo-badge fixme'
        : 'cm-ext-todo-badge todo'
      marks.push(Decoration.mark({ class: cls }).range(d.from, d.to))
    }
    return Decoration.set(marks, true)
  })
}

export function buildExtensionKeymaps(extensionState, onRunCommand) {
  const bindings = []
  const commands = extensionState?.commands || []
  for (const cmd of commands) {
    if (!cmd.keybinding || !cmd.id) continue
    bindings.push({
      key: cmd.keybinding,
      run: () => {
        onRunCommand?.(cmd.id)
        return true
      }
    })
  }

  // Essential Vim-lite Normal mode bindings when Vim extension is active & in Normal mode
  if (extensionState?.vimModeActive) {
    const move = (colDelta, lineDelta) => (view) => {
      const head = view.state.selection.main.head
      const line = view.state.doc.lineAt(head)
      if (lineDelta !== 0) {
        const targetLineNo = Math.max(1, Math.min(view.state.doc.lines, line.number + lineDelta))
        const targetLine = view.state.doc.line(targetLineNo)
        const offset = Math.min(head - line.from, targetLine.length)
        view.dispatch({ selection: EditorSelection.cursor(targetLine.from + offset), scrollIntoView: true })
      } else {
        const nextPos = Math.max(line.from, Math.min(line.to, head + colDelta))
        view.dispatch({ selection: EditorSelection.cursor(nextPos) })
      }
      return true
    }

    bindings.push(
      { key: 'h', run: move(-1, 0) },
      { key: 'l', run: move(1, 0) },
      { key: 'j', run: move(0, 1) },
      { key: 'k', run: move(0, -1) },
      {
        key: '0',
        run: (view) => {
          const line = view.state.doc.lineAt(view.state.selection.main.head)
          view.dispatch({ selection: EditorSelection.cursor(line.from) })
          return true
        }
      },
      {
        key: '$',
        run: (view) => {
          const line = view.state.doc.lineAt(view.state.selection.main.head)
          view.dispatch({ selection: EditorSelection.cursor(line.to) })
          return true
        }
      },
      {
        key: 'i',
        run: () => {
          onRunCommand?.('vim.toggle')
          return true
        }
      }
    )
  }

  if (bindings.length === 0) return []
  return Prec.high(keymap.of(bindings))
}
