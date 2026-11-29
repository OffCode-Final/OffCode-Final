/**
 * Curated Built-In OffCode-Native Extensions & Manifest Validator.
 * All built-in extensions carry explicit MIT licenses and attribution.
 */

export const SUPPORTED_PERMISSIONS = [
  'editor:read',
  'editor:edit',
  'statusbar:write',
  'settings:read',
  'commands:register',
  'decorations:write'
]

export function validateNativeManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Invalid offcode-extension.json: expected JSON object')
  }
  const required = ['id', 'name', 'version', 'publisher']
  for (const field of required) {
    if (!manifest[field] || typeof manifest[field] !== 'string') {
      throw new Error(`Invalid offcode-extension.json: missing "${field}"`)
    }
  }
  if (!/^[a-z0-9.-]+$/i.test(manifest.id)) {
    throw new Error('Invalid extension id format')
  }
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : []
  for (const p of perms) {
    if (!SUPPORTED_PERMISSIONS.includes(p)) {
      throw new Error(`Unsupported permission requested: "${p}"`)
    }
  }
  return {
    ...manifest,
    displayName: manifest.displayName || manifest.name,
    permissions: perms,
    contributes: manifest.contributes && typeof manifest.contributes === 'object' ? manifest.contributes : {}
  }
}

export async function sha256Hex(textOrBuffer) {
  const bytes = typeof textOrBuffer === 'string'
    ? new TextEncoder().encode(textOrBuffer)
    : new Uint8Array(textOrBuffer)
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  const { createHash } = await import('node:crypto')
  return createHash('sha256').update(bytes).digest('hex')
}

const PRETTIER_WORKER_CODE = `
// MIT License - Lightweight Prettier-inspired multi-language formatter for OffCode
api.commands.register('prettier-lite.format', 'Format Document (Prettier Lite)', async () => {
  const doc = await api.editor.getText();
  const text = doc.text || '';
  const lang = (doc.language || '').toLowerCase();
  let formatted = text;

  if (lang === 'json') {
    try {
      formatted = JSON.stringify(JSON.parse(text), null, 2) + '\\n';
    } catch (e) {
      await api.statusBar.set({ text: 'Format: Invalid JSON', tone: 'error' });
      return { ok: false, error: 'Invalid JSON syntax' };
    }
  } else {
    // Clean indentation & trailing whitespace formatter for brace-based / general files
    const lines = text.replace(/\\r\\n/g, '\\n').split('\\n');
    let indent = 0;
    const isBraceLang = ['js','jsx','mjs','ts','tsx','css','c','cpp','java','go','rs','php'].includes(lang);
    const out = lines.map((raw) => {
      const trimmed = raw.trimEnd();
      if (!isBraceLang) return trimmed;
      const core = trimmed.trim();
      if (!core) return '';
      if (/^[}\\]\\)]/.test(core)) indent = Math.max(0, indent - 1);
      const line = '  '.repeat(indent) + core;
      const opens = (core.match(/[{([]/g) || []).length;
      const closes = (core.match(/[})\\]]/g) || []).length;
      if (!/^[}\\]\\)]/.test(core)) {
        indent = Math.max(0, indent + opens - closes);
      } else {
        indent = Math.max(0, indent + Math.max(0, opens - (closes - 1)));
      }
      return line;
    });
    formatted = out.join('\\n').replace(/\\n{3,}/g, '\\n\\n').trimEnd() + '\\n';
  }

  if (formatted !== text) {
    await api.editor.applyEdit({ from: 0, to: text.length, insert: formatted });
    await api.statusBar.set({ text: 'Formatted', tone: 'success' });
  } else {
    await api.statusBar.set({ text: 'Already formatted', tone: 'muted' });
  }
  return { ok: true, changed: formatted !== text };
});
api.statusBar.set({ text: 'Prettier Lite', tone: 'muted' });
`;

const EMMET_WORKER_CODE = `
// MIT License - Emmet-style HTML abbreviation expander for OffCode
function expandSegment(seg) {
  const multMatch = seg.match(/^(.+)\\*(\\d+)$/);
  const count = multMatch ? Math.min(20, parseInt(multMatch[2], 10)) : 1;
  const base = multMatch ? multMatch[1] : seg;

  let tag = 'div';
  let id = '';
  const classes = [];
  const rest = base.replace(/^([a-zA-Z][a-zA-Z0-9-]*)/, (_, t) => { tag = t; return ''; });
  rest.replace(/#([a-zA-Z0-9_-]+)/g, (_, i) => { id = i; return ''; });
  rest.replace(/\\.([a-zA-Z0-9_-]+)/g, (_, c) => { classes.push(c); return ''; });

  const attrs = [];
  if (id) attrs.push('id="' + id + '"');
  if (classes.length) attrs.push('class="' + classes.join(' ') + '"');
  const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';
  const voidTags = new Set(['img','input','br','hr','meta','link']);

  return Array.from({ length: count }, () =>
    voidTags.has(tag) ? '<' + tag + attrStr + ' />' : '<' + tag + attrStr + '></' + tag + '>'
  );
}

function expandAbbrev(expr) {
  const parts = String(expr || '').trim().split('>').filter(Boolean);
  if (!parts.length) return null;
  if (!/^[a-zA-Z.#][a-zA-Z0-9.#*_-]*$/.test(parts.join(''))) return null;

  let html = '';
  for (let i = parts.length - 1; i >= 0; i--) {
    const siblings = parts[i].split('+').filter(Boolean);
    const rendered = siblings.flatMap(expandSegment);
    if (i === parts.length - 1) {
      html = rendered.join('\\n');
    } else {
      const parent = rendered[0];
      const idx = parent.indexOf('></');
      if (idx !== -1) {
        const inner = html.split('\\n').map((l) => '  ' + l).join('\\n');
        html = parent.slice(0, idx + 1) + '\\n' + inner + '\\n' + parent.slice(idx + 1);
      }
    }
  }
  return html;
}

api.commands.register('emmet.expand', 'Emmet: Expand Abbreviation', async () => {
  const doc = await api.editor.getText();
  const text = doc.text || '';
  const pos = typeof doc.cursor === 'number' ? doc.cursor : text.length;
  const before = text.slice(0, pos);
  const m = before.match(/([a-zA-Z.#][a-zA-Z0-9.#>+*_-]*)$/);
  if (!m) return { ok: false, error: 'No Emmet abbreviation at cursor' };
  const expanded = expandAbbrev(m[1]);
  if (!expanded) return { ok: false, error: 'Could not expand abbreviation' };
  const from = pos - m[1].length;
  await api.editor.applyEdit({ from, to: pos, insert: expanded });
  await api.statusBar.set({ text: 'Emmet expanded', tone: 'success' });
  return { ok: true };
});
`;

const TODO_WORKER_CODE = `
// MIT License - TODO / FIXME / NOTE highlighter
async function scanTodos() {
  const doc = await api.editor.getText();
  const text = doc.text || '';
  const regex = /\\b(TODO|FIXME|HACK|NOTE):?/g;
  const matches = [];
  let m;
  while ((m = regex.exec(text)) !== null && matches.length < 100) {
    matches.push({
      from: m.index,
      to: m.index + m[0].length,
      tag: m[1]
    });
  }
  await api.decorations.set(matches);
  await api.statusBar.set({
    text: matches.length > 0 ? 'TODOs: ' + matches.length : 'TODOs: 0',
    tone: matches.length > 0 ? 'warning' : 'muted'
  });
  return { count: matches.length };
}

api.commands.register('todo.scan', 'Scan TODO / FIXME Comments', scanTodos);
api.on('documentChanged', scanTodos);
scanTodos();
`;

export const BUILTIN_NATIVE_EXTENSIONS = [
  {
    id: 'offcode.prettier-lite',
    name: 'prettier-lite',
    displayName: 'Prettier Lite Formatter',
    version: '1.0.0',
    publisher: 'OffCode (MIT · Prettier-style)',
    license: 'MIT',
    category: 'Formatters',
    description: 'Formats JS, TS, JSON, CSS, and C-style files inside a sandboxed worker as a local undoable edit.',
    permissions: ['editor:read', 'editor:edit', 'commands:register', 'statusbar:write'],
    workerCode: PRETTIER_WORKER_CODE,
    contributes: {
      commands: [
        { id: 'prettier-lite.format', title: 'Format Document (Prettier Lite)', keybinding: 'Alt-Shift-f' }
      ],
      statusBarItems: [{ id: 'prettier-status', text: 'Prettier Lite' }]
    }
  },
  {
    id: 'offcode.vim-keybindings',
    name: 'vim-keybindings',
    displayName: 'Vim Keybindings (Essential)',
    version: '1.0.0',
    publisher: 'OffCode (MIT)',
    license: 'MIT',
    category: 'Keymaps',
    description: 'Adds Vim-inspired Normal/Insert mode navigation (h/j/k/l, w/b, 0/$, i/a/Esc) per user.',
    permissions: ['commands:register', 'statusbar:write'],
    contributes: {
      keymaps: [
        { id: 'vim-essential', mode: 'vim-lite' }
      ],
      commands: [
        { id: 'vim.toggle', title: 'Vim: Toggle Normal/Insert Mode', keybinding: 'Alt-v' }
      ]
    }
  },
  {
    id: 'offcode.emmet-expand',
    name: 'emmet-expand',
    displayName: 'Emmet HTML Expander',
    version: '1.0.0',
    publisher: 'OffCode (MIT · Emmet syntax)',
    license: 'MIT',
    category: 'Snippets',
    description: 'Expands Emmet abbreviations like ul>li.item*3 into HTML in a sandboxed worker (Alt+E).',
    permissions: ['editor:read', 'editor:edit', 'commands:register', 'statusbar:write'],
    workerCode: EMMET_WORKER_CODE,
    contributes: {
      commands: [
        { id: 'emmet.expand', title: 'Emmet: Expand Abbreviation', keybinding: 'Alt-e' }
      ]
    }
  },
  {
    id: 'offcode.todo-highlighter',
    name: 'todo-highlighter',
    displayName: 'TODO & FIXME Highlighter',
    version: '1.0.0',
    publisher: 'OffCode (MIT)',
    license: 'MIT',
    category: 'Other',
    description: 'Highlights TODO, FIXME, HACK, and NOTE markers inline and counts them in the status bar.',
    permissions: ['editor:read', 'decorations:write', 'statusbar:write', 'commands:register'],
    workerCode: TODO_WORKER_CODE,
    contributes: {
      commands: [
        { id: 'todo.scan', title: 'Refresh TODO Highlights' }
      ]
    }
  },
  {
    id: 'offcode.theme-tokyo-night',
    name: 'theme-tokyo-night',
    displayName: 'Tokyo Night Theme',
    version: '1.0.0',
    publisher: 'enkia / OffCode (MIT)',
    license: 'MIT',
    category: 'Themes',
    description: 'Clean dark blue-indigo theme inspired by Tokyo Night (MIT).',
    permissions: [],
    contributes: {
      themes: [
        {
          id: 'tokyo-night',
          label: 'Tokyo Night',
          uiTheme: 'vs-dark',
          isDark: true,
          colors: {
            'editor.background': '#1a1b26',
            'editor.foreground': '#c0caf5',
            'editor.lineHighlightBackground': '#24283b',
            'editor.selectionBackground': '#33467c',
            'editorCursor.foreground': '#c0caf5',
            'editorGutter.background': '#1a1b26',
            'editorLineNumber.foreground': '#565f89'
          },
          tokenColors: [
            { scope: 'comment', settings: { foreground: '#565f89', fontStyle: 'italic' } },
            { scope: 'keyword', settings: { foreground: '#bb9af7' } },
            { scope: 'string', settings: { foreground: '#9ece6a' } },
            { scope: 'constant.numeric', settings: { foreground: '#ff9e64' } },
            { scope: 'entity.name.function', settings: { foreground: '#7aa2f7' } },
            { scope: 'entity.name.type', settings: { foreground: '#2ac3de' } },
            { scope: 'variable', settings: { foreground: '#c0caf5' } }
          ]
        }
      ]
    }
  },
  {
    id: 'offcode.theme-catppuccin-mocha',
    name: 'theme-catppuccin-mocha',
    displayName: 'Catppuccin Mocha Theme',
    version: '1.0.0',
    publisher: 'Catppuccin / OffCode (MIT)',
    license: 'MIT',
    category: 'Themes',
    description: 'Soothing pastel dark theme from Catppuccin Mocha palette (MIT).',
    permissions: [],
    contributes: {
      themes: [
        {
          id: 'catppuccin-mocha',
          label: 'Catppuccin Mocha',
          uiTheme: 'vs-dark',
          isDark: true,
          colors: {
            'editor.background': '#1e1e2e',
            'editor.foreground': '#cdd6f4',
            'editor.lineHighlightBackground': '#313244',
            'editor.selectionBackground': '#45475a',
            'editorCursor.foreground': '#f5e0dc',
            'editorGutter.background': '#1e1e2e',
            'editorLineNumber.foreground': '#6c7086'
          },
          tokenColors: [
            { scope: 'comment', settings: { foreground: '#6c7086', fontStyle: 'italic' } },
            { scope: 'keyword', settings: { foreground: '#cba6f7' } },
            { scope: 'string', settings: { foreground: '#a6e3a1' } },
            { scope: 'constant.numeric', settings: { foreground: '#fab387' } },
            { scope: 'entity.name.function', settings: { foreground: '#89b4fa' } },
            { scope: 'entity.name.type', settings: { foreground: '#f9e2af' } }
          ]
        }
      ]
    }
  },
  {
    id: 'offcode.theme-solarized-light',
    name: 'theme-solarized-light',
    displayName: 'Solarized Light Theme',
    version: '1.0.0',
    publisher: 'Ethan Schoonover / OffCode (MIT)',
    license: 'MIT',
    category: 'Themes',
    description: 'Classic warm Solarized Light editor theme (MIT).',
    permissions: [],
    contributes: {
      themes: [
        {
          id: 'solarized-light',
          label: 'Solarized Light',
          uiTheme: 'vs',
          isDark: false,
          colors: {
            'editor.background': '#fdf6e3',
            'editor.foreground': '#657b83',
            'editor.lineHighlightBackground': '#eee8d5',
            'editor.selectionBackground': '#d3cbb7',
            'editorCursor.foreground': '#586e75',
            'editorGutter.background': '#eee8d5',
            'editorLineNumber.foreground': '#93a1a1'
          },
          tokenColors: [
            { scope: 'comment', settings: { foreground: '#93a1a1', fontStyle: 'italic' } },
            { scope: 'keyword', settings: { foreground: '#859900' } },
            { scope: 'string', settings: { foreground: '#2aa198' } },
            { scope: 'constant.numeric', settings: { foreground: '#d33682' } },
            { scope: 'entity.name.function', settings: { foreground: '#268bd2' } },
            { scope: 'entity.name.type', settings: { foreground: '#b58900' } }
          ]
        }
      ]
    }
  },
  {
    id: 'offcode.python-snippets-pro',
    name: 'python-snippets-pro',
    displayName: 'Multi-Language Snippets Pack',
    version: '1.0.0',
    publisher: 'OffCode (MIT)',
    license: 'MIT',
    category: 'Snippets',
    description: 'Adds dataclass, FastAPI route, React component, Go HTTP handler, and Rust test snippets.',
    permissions: [],
    contributes: {
      snippets: {
        py: [
          { label: 'dataclass', template: '@dataclass\nclass ${1:Name}:\n    ${2:field}: ${3:str}\n', detail: 'Python dataclass' },
          { label: 'pytest', template: 'def test_${1:feature}():\n    assert ${2:True}\n', detail: 'Pytest test case' }
        ],
        js: [
          { label: 'rfc', template: 'export default function ${1:Component}({ ${2:props} }) {\n  return <div>${3}</div>;\n}\n', detail: 'React component' }
        ],
        go: [
          { label: 'httpfunc', template: 'func ${1:handler}(w http.ResponseWriter, r *http.Request) {\n\tw.WriteHeader(http.StatusOK)\n}\n', detail: 'Go HTTP handler' }
        ],
        rs: [
          { label: 'rtest', template: '#[test]\nfn test_${1:case}() {\n    assert_eq!(${2:1}, ${3:1});\n}\n', detail: 'Rust unit test' }
        ]
      }
    }
  }
]
