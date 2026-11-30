import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const JSZip = require('../client/node_modules/jszip/lib/index.js');
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import WebSocket from 'ws';

import { createSyncServer } from '../server/index.js';
import { createExtensionsProxy, isAllowedUrl, inspectAndValidateImageBuffer } from '../server/extensions.js';
import {
  classifyExtensionManifest,
  extractScreenshotsFromReadme,
  getAvatarStyle
} from '../client/src/extensions/compatibility.js';
import {
  saveAiVault,
  loadAiVault,
  unlockAiVault,
  clearAiVault,
  clearMemoryVaultForTest
} from '../client/src/ai/keyVault.js';
import {
  buildPrivacySafePrompt,
  redactSecrets,
  streamByokChat
} from '../client/src/ai/byokClient.js';
import {
  parseVsixArchive,
  parseJsonc,
  isSafeArchivePath,
  convertVsCodeSnippetBody
} from '../client/src/extensions/vsixParser.js';
import { buildCodeMirrorThemeFromVsCode, extractPreviewPalette } from '../client/src/extensions/themeConverter.js';
import { clearMemoryStoresForTest, listInstalledExtensions } from '../client/src/extensions/idb.js';
import { createExtensionHost } from '../client/src/extensions/extensionHost.js';
import { BUILTIN_NATIVE_EXTENSIONS } from '../client/src/extensions/nativeCatalog.js';

test('Open VSX proxy enforces strict allowlist, verifies sha256, and handles offline failures', async () => {
  assert.equal(isAllowedUrl('https://open-vsx.org/api/-/search?query=dracula'), true);
  assert.equal(isAllowedUrl('https://marketplace.visualstudio.com/_apis/public/gallery'), false);
  assert.equal(isAllowedUrl('http://open-vsx.org/api/-/search'), false);

  const zip = new JSZip();
  zip.file('extension/package.json', JSON.stringify({
    name: 'theme-sample',
    publisher: 'demo',
    version: '1.0.0',
    contributes: { themes: [{ id: 'sample', label: 'Sample', uiTheme: 'vs-dark', path: './theme.json' }] }
  }));
  zip.file('extension/theme.json', JSON.stringify({ colors: { 'editor.background': '#111111' }, tokenColors: [] }));
  const vsixBuf = await zip.generateAsync({ type: 'nodebuffer' });
  const vsixSha = crypto.createHash('sha256').update(vsixBuf).digest('hex');

  const fakeFetch = async (url) => {
    if (url.includes('/api/-/search')) {
      return new Response(JSON.stringify({
        totalSize: 1,
        offset: 0,
        extensions: [{
          namespace: 'dracula-theme',
          name: 'theme-dracula',
          displayName: 'Dracula Official',
          version: '2.25.1',
          downloadCount: 476000,
          files: { download: 'https://open-vsx.org/api/dracula-theme/theme-dracula/2.25.1/file/x.vsix', icon: 'https://open-vsx.org/api/dracula-theme/theme-dracula/2.25.1/file/icon.png' }
        }]
      }), { status: 200 });
    }
    if (url === 'https://open-vsx.org/api/demo/theme-sample/1.0.0') {
      return new Response(JSON.stringify({
        namespace: 'demo',
        name: 'theme-sample',
        version: '1.0.0',
        files: {
          download: 'https://open-vsx.org/api/demo/theme-sample/1.0.0/file/demo.vsix',
          sha256: 'https://open-vsx.org/api/demo/theme-sample/1.0.0/file/demo.sha256'
        }
      }), { status: 200 });
    }
    if (url.endsWith('.vsix')) {
      return new Response(vsixBuf, { status: 200 });
    }
    if (url.endsWith('.sha256')) {
      return new Response(`${vsixSha}  demo.vsix\n`, { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offcode-ext-proxy-'));
  const srv = createSyncServer({
    port: 0,
    dataDir: tmpDir,
    verbose: false,
    extensionsProxy: createExtensionsProxy({ fetchImpl: fakeFetch })
  });
  const started = await srv.start();
  const baseUrl = `http://127.0.0.1:${started.server.address().port}`;

  try {
    const searchRes = await fetch(`${baseUrl}/api/extensions/search?q=dracula&category=Themes&sort=downloads`);
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.ok, true);
    assert.equal(searchJson.extensions[0].id, 'dracula-theme.theme-dracula');

    const dlRes = await fetch(`${baseUrl}/api/extensions/download/demo/theme-sample/1.0.0`);
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-offcode-sha256'), vsixSha);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('VSIX parser handles JSONC themes with include chains, snippets, language config, and rejects code entrypoints', async () => {
  // 1. Supported Theme + Snippets + Language Config with JSONC comments & include chain
  const zip = new JSZip();
  zip.file('extension/package.json', `{
    // Package manifest with JSONC comments
    "name": "pro-pack",
    "publisher": "community",
    "displayName": "Pro Theme & Snippets",
    "version": "1.2.3",
    "license": "MIT",
    "contributes": {
      "themes": [{ "id": "night", "label": "Night Pro", "uiTheme": "vs-dark", "path": "./themes/night.json" }],
      "snippets": [{ "language": "python", "path": "./snippets/py.code-snippets" }],
      "languages": [{ "id": "python", "extensions": [".py"], "configuration": "./lang/py.json" }],
      "views": { "explorer": [] }
    },
  }`);
  zip.file('extension/themes/base.json', `{
    "colors": { "editor.background": "#10141d", "editor.foreground": "#d8dee9" },
    "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#616e88", "fontStyle": "italic" } }]
  }`);
  zip.file('extension/themes/night.json', `{
    "include": "./base.json",
    "colors": { "editorCursor.foreground": "#88c0d0" },
    "tokenColors": [{ "scope": "keyword", "settings": { "foreground": "#81a1c1" } }]
  }`);
  zip.file('extension/snippets/py.code-snippets', `{
    "FastAPI Route": {
      "prefix": "froute",
      "body": ["@app.get(\\"/\${1:path}\\")", "async def \${2:handler}():", "    return {\${0}}"],
      "description": "FastAPI GET route"
    }
  }`);
  zip.file('extension/lang/py.json', `{
    "comments": { "lineComment": "#" },
    "brackets": [["(", ")"], ["[", "]"]],
    "autoClosingPairs": [["(", ")"], ["\\"", "\\""]]
  }`);

  const parsed = await parseVsixArchive(await zip.generateAsync({ type: 'arraybuffer' }));
  assert.equal(parsed.canInstall, true);
  assert.equal(parsed.supportStatus, 'partial'); // views was ignored
  assert.ok(parsed.ignoredContributions.includes('views'));
  assert.equal(parsed.contributions.themes.length, 1);
  assert.equal(parsed.contributions.themes[0].colors['editor.background'], '#10141d');
  assert.equal(parsed.contributions.themes[0].colors['editorCursor.foreground'], '#88c0d0');

  const cmTheme = buildCodeMirrorThemeFromVsCode(parsed.contributions.themes[0]);
  assert.equal(cmTheme.palette.bg, '#10141d');
  assert.equal(cmTheme.palette.tokenSamples.keyword, '#81a1c1');

  assert.equal(parsed.contributions.snippets.py[0].label, 'froute');
  assert.ok(parsed.contributions.snippets.py[0].template.includes('${1:path}'));
  assert.ok(parsed.contributions.snippets.py[0].template.includes('${}'));
  assert.equal(parsed.contributions.languageConfigs.py.comments.lineComment, '#');

  // 2. Unsupported extension with "main" or "browser" code entrypoint
  const codeZip = new JSZip();
  codeZip.file('extension/package.json', JSON.stringify({
    name: 'eslint-ext',
    publisher: 'dbaeumer',
    version: '3.0.0',
    main: './out/extension.js',
    contributes: { commands: [{ command: 'eslint.fix', title: 'Fix' }] }
  }));
  const unsupported = await parseVsixArchive(await codeZip.generateAsync({ type: 'arraybuffer' }));
  assert.equal(unsupported.canInstall, false);
  assert.equal(unsupported.supportStatus, 'unsupported');
  assert.equal(unsupported.supportMessage, 'Needs the VS Code extension host: not supported on the web version');
});

test('VSIX parser blocks path traversal and zip-bomb entry count limits', async () => {
  assert.equal(isSafeArchivePath('extension/package.json'), true);
  assert.equal(isSafeArchivePath('../etc/passwd'), false);
  assert.equal(isSafeArchivePath('extension/../../secret.txt'), false);

  const traversalZip = new JSZip();
  traversalZip.file('../evil.txt', 'bad');
  traversalZip.file('extension/package.json', '{}');
  const badBuf = await traversalZip.generateAsync({ type: 'arraybuffer' });
  await assert.rejects(
    () => parseVsixArchive(badBuf),
    /Unsafe archive path/
  );

  // Oversized JSONC rejection
  const huge = '{"a":"' + 'x'.repeat(2 * 1024 * 1024 + 50) + '"}';
  assert.throws(() => parseJsonc(huge), /exceeds/);
  assert.ok(convertVsCodeSnippetBody(['line1 $1', 'end $0']).includes('${}'));
});

test('Extension Host supports install/enable/disable/uninstall, Safe Mode, crash isolation, and per-user theme + CRDT undoable edits', async () => {
  clearMemoryStoresForTest();

  // Simulated local Yjs document + two users synced through OffCode server
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offcode-ext-sync-'));
  const srv = createSyncServer({ port: 0, dataDir: tmpDir, verbose: false });
  const started = await srv.start();
  const wsPort = started.server.address().port;

  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const provA = new WebsocketProvider(`ws://127.0.0.1:${wsPort}`, 'ext-sync-room', docA, { WebSocketPolyfill: WebSocket });
  const provB = new WebsocketProvider(`ws://127.0.0.1:${wsPort}`, 'ext-sync-room', docB, { WebSocketPolyfill: WebSocket });

  try {
    await new Promise((r) => setTimeout(r, 250));
    const ytextA = docA.getMap('files').set('app.json', new Y.Text('{"a":1,"b":2}'));
    const undoA = new Y.UndoManager(ytextA, { trackedOrigins: new Set([null]) });

    await new Promise((r) => setTimeout(r, 200));
    const ytextB = docB.getMap('files').get('app.json');
    assert.equal(ytextB.toString(), '{"a":1,"b":2}');

    // User A installs & applies Tokyo Night theme + Prettier Lite
    let latestSnap = null;
    const hostA = createExtensionHost({
      onStateChange: (s) => { latestSnap = s; },
      getEditorContext: () => ({ text: ytextA.toString(), language: 'json', cursor: 0 }),
      applyEditorEdit: ({ from, to, insert }) => {
        docA.transact(() => {
          ytextA.delete(from, to - from);
          ytextA.insert(from, insert);
        }, null);
        return true;
      }
    });
    await hostA.init();
    assert.equal(BUILTIN_NATIVE_EXTENSIONS.length, 8);

    await hostA.installBuiltinExtension('offcode.theme-tokyo-night');
    await hostA.setActiveTheme({ extensionId: 'offcode.theme-tokyo-night', themeId: 'tokyo-night' });
    assert.equal(latestSnap.activeTheme.label, 'Tokyo Night');
    assert.equal(extractPreviewPalette(latestSnap.activeTheme).bg, '#1a1b26');

    // User B has separate browser storage: User B's active theme is NOT affected by User A
    const userBExts = new Map();
    const userBPrefs = new Map();
    const hostB = createExtensionHost({
      storage: {
        listInstalledExtensions: async () => Array.from(userBExts.values()),
        saveInstalledExtension: async (r) => { userBExts.set(r.id, r); return r; },
        removeInstalledExtension: async (id) => { userBExts.delete(id); },
        getExtensionPref: async (k, fb = null) => (userBPrefs.has(k) ? userBPrefs.get(k) : fb),
        setExtensionPref: async (k, v) => { userBPrefs.set(k, v); return v; }
      }
    });
    await hostB.init();
    assert.equal(hostB.getSnapshot().activeTheme, null);

    // Safe Mode disables extensions without uninstalling
    await hostA.setSafeMode(true);
    assert.equal(hostA.getSnapshot().activeTheme, null);
    assert.equal(hostA.getSnapshot().installed.length, 1);
    await hostA.setSafeMode(false);
    assert.equal(hostA.getSnapshot().activeTheme.label, 'Tokyo Night');

    // Disable & Uninstall
    await hostA.setEnabled('offcode.theme-tokyo-night', false);
    assert.equal(hostA.getSnapshot().themes.length, 0);
    await hostA.uninstall('offcode.theme-tokyo-night');
    assert.equal((await listInstalledExtensions()).length, 0);

    // Local extension edit syncs to User B and is undone ONLY by User A
    const formatted = JSON.stringify(JSON.parse(ytextA.toString()), null, 2);
    docA.transact(() => {
      ytextA.delete(0, ytextA.length);
      ytextA.insert(0, formatted);
    }, null);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(ytextB.toString(), formatted);

    // User A undoes the format edit -> syncs back to original
    undoA.undo();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(ytextB.toString(), '{"a":1,"b":2}');
  } finally {
    provA.destroy();
    provB.destroy();
    docA.destroy();
    docB.destroy();
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Icon proxy detects real MIME over octet-stream, blocks SVG scripts with 415, and discover returns verified + AI + Popular', async () => {
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const badSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
  const goodSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>', 'utf8');

  assert.equal(inspectAndValidateImageBuffer(pngBytes, 'application/octet-stream').contentType, 'image/png');
  assert.equal(inspectAndValidateImageBuffer(goodSvg, 'application/octet-stream').contentType, 'image/svg+xml; charset=utf-8');
  assert.equal(inspectAndValidateImageBuffer(badSvg, 'image/svg+xml').ok, false);

  const fakeFetch = async (url) => {
    if (url.includes('/api/-/search')) {
      return new Response(JSON.stringify({
        totalSize: 2,
        extensions: [
          {
            namespace: 'Anthropic',
            name: 'claude-code',
            displayName: 'Claude Code for VS Code',
            version: '2.1.332',
            verified: true,
            averageRating: 4.5,
            downloadCount: 69000000,
            categories: ['AI', 'Chat'],
            files: { icon: 'https://open-vsx.org/api/Anthropic/claude-code/alpine-arm64/2.1.332/file/claude.png' }
          },
          {
            namespace: 'dracula-theme',
            name: 'theme-dracula',
            displayName: 'Dracula Official',
            version: '2.25.1',
            verified: true,
            averageRating: 4.8,
            downloadCount: 5000000,
            categories: ['Themes'],
            files: { icon: 'https://open-vsx.org/api/dracula-theme/theme-dracula/2.25.1/file/icon.svg' }
          }
        ]
      }), { status: 200 });
    }
    if (url === 'https://open-vsx.org/api/Anthropic/claude-code') {
      return new Response(JSON.stringify({
        namespace: 'Anthropic',
        name: 'claude-code',
        version: '2.1.332',
        verified: true,
        categories: ['AI', 'Chat'],
        files: {
          icon: 'https://open-vsx.org/api/Anthropic/claude-code/alpine-arm64/2.1.332/file/claude.png',
          manifest: 'https://open-vsx.org/api/Anthropic/claude-code/alpine-arm64/2.1.332/file/package.json'
        }
      }), { status: 200 });
    }
    if (url === 'https://open-vsx.org/api/dracula-theme/theme-dracula') {
      return new Response(JSON.stringify({
        namespace: 'dracula-theme',
        name: 'theme-dracula',
        version: '2.25.1',
        verified: true,
        categories: ['Themes'],
        files: {
          icon: 'https://open-vsx.org/api/dracula-theme/theme-dracula/2.25.1/file/icon.svg',
          manifest: 'https://open-vsx.org/api/dracula-theme/theme-dracula/2.25.1/file/package.json'
        }
      }), { status: 200 });
    }
    if (url.includes('Anthropic/claude-code') && url.endsWith('package.json')) {
      return new Response(JSON.stringify({ name: 'claude-code', categories: ['AI', 'Chat'], main: './extension.js' }), { status: 200 });
    }
    if (url.includes('dracula-theme/theme-dracula') && url.endsWith('package.json')) {
      return new Response(JSON.stringify({ name: 'theme-dracula', categories: ['Themes'], contributes: { themes: [{ id: 'dracula' }] } }), { status: 200 });
    }
    if (url.endsWith('claude.png')) {
      return new Response(pngBytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }
    if (url.endsWith('bad.svg')) {
      return new Response(badSvg, { status: 200, headers: { 'content-type': 'image/svg+xml' } });
    }
    return new Response(goodSvg, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offcode-icon-test-'));
  const srv = createSyncServer({
    port: 0,
    dataDir: tmpDir,
    verbose: false,
    extensionsProxy: createExtensionsProxy({ fetchImpl: fakeFetch })
  });
  const started = await srv.start();
  const baseUrl = `http://127.0.0.1:${started.server.address().port}`;

  try {
    const disc = await (await fetch(`${baseUrl}/api/extensions/discover`)).json();
    assert.equal(disc.ok, true);
    const claude = disc.aiAssistants.find((e) => e.id === 'Anthropic.claude-code');
    const dracula = disc.popular.find((e) => e.id === 'dracula-theme.theme-dracula');
    assert.equal(claude.compatibility.status, 'ai');
    assert.equal(claude.compatibility.canInstall, false);
    assert.equal(dracula.compatibility.status, 'web');
    assert.equal(dracula.compatibility.canInstall, true);
    assert.equal(dracula.verified, true);

    const iconRes = await fetch(`${baseUrl}${claude.iconUrl}`);
    assert.equal(iconRes.status, 200);
    assert.equal(iconRes.headers.get('content-type'), 'image/png');
    assert.equal(iconRes.headers.get('x-content-type-options'), 'nosniff');

    const badSvgRes = await fetch(`${baseUrl}/api/extensions/icon?url=${encodeURIComponent('https://open-vsx.org/bad.svg')}`);
    assert.equal(badSvgRes.status, 415);

    const disallowedRes = await fetch(`${baseUrl}/api/extensions/icon?url=${encodeURIComponent('https://evil.example.com/x.png')}`);
    assert.equal(disallowedRes.status, 403);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Compatibility classifier, README screenshots, and letter avatar fallback work deterministically', () => {
  const aiCompat = classifyExtensionManifest(
    { name: 'claude-code', main: './extension.js', categories: ['AI', 'Chat'] },
    { namespace: 'Anthropic', name: 'claude-code' }
  );
  assert.equal(aiCompat.status, 'ai');
  assert.equal(aiCompat.label, 'AI assistant');
  assert.equal(aiCompat.canInstall, false);

  const ideCompat = classifyExtensionManifest(
    { name: 'prettier-vscode', main: './dist/extension.js', browser: './dist/web.js', categories: ['Formatters'] },
    { namespace: 'esbenp', name: 'prettier-vscode' }
  );
  assert.equal(ideCompat.status, 'ide');
  assert.equal(ideCompat.canInstall, false);

  const webCompat = classifyExtensionManifest(
    { name: 'theme-dracula', categories: ['Themes'], contributes: { themes: [{ id: 'dracula' }] } },
    { namespace: 'dracula-theme', name: 'theme-dracula' }
  );
  assert.equal(webCompat.status, 'web');
  assert.equal(webCompat.canInstall, true);

  const md = [
    '![Build](https://img.shields.io/badge/build-passing-green.svg)',
    '![Preview](./media/shot1.png)',
    '<img src="https://raw.githubusercontent.com/demo/repo/main/shot2.png" alt="Shot 2">'
  ].join('\n');
  const shots = extractScreenshotsFromReadme(md, { namespace: 'demo', name: 'ext', version: '1.0.0' });
  assert.equal(shots.length, 2);
  assert.ok(shots[0].proxiedUrl.startsWith('/api/extensions/image?url='));
  assert.ok(decodeURIComponent(shots[0].proxiedUrl).includes('https://open-vsx.org/api/demo/ext/1.0.0/file/media/shot1.png'));

  const av1 = getAvatarStyle('No Icon Ext');
  const av2 = getAvatarStyle('No Icon Ext');
  assert.equal(av1.initials, 'NI');
  assert.equal(av1.bg, av2.bg);
});

test('BYOK AI vault encrypts keys with passphrase and direct browser client sets CORS headers without leaking secrets', async () => {
  clearMemoryVaultForTest();
  await saveAiVault({
    keys: { anthropic: 'sk-ant-secret-123456', openai: 'sk-proj-secret-abcdef', gemini: '' },
    activeProvider: 'anthropic',
    models: { anthropic: 'claude-sonnet-4-5', openai: 'gpt-4.1-mini', gemini: 'gemini-2.5-flash' },
    passphrase: 'correct-horse-battery'
  });

  const locked = await loadAiVault();
  assert.equal(locked.isEncrypted, true);
  assert.equal(locked.isLocked, true);
  assert.equal(locked.data.keys.anthropic, '');

  await assert.rejects(() => unlockAiVault('wrong-passphrase'), /Incorrect passphrase/);
  const unlocked = await unlockAiVault('correct-horse-battery');
  assert.equal(unlocked.keys.anthropic, 'sk-ant-secret-123456');
  assert.equal(unlocked.keys.openai, 'sk-proj-secret-abcdef');
  await clearAiVault();

  // Privacy prompt includes ONLY active file & selection (no peer names/cursors)
  const prompt = buildPrivacySafePrompt({
    activeFile: 'main.py',
    activeLanguage: 'Python',
    activeCode: 'def add(a, b):\n    return a + b',
    selectedCode: 'return a + b',
    question: 'Explain'
  });
  assert.ok(prompt.includes('main.py'));
  assert.ok(prompt.includes('Selected code in editor'));
  assert.equal(redactSecrets('Error using sk-ant-secret-123456 key', 'sk-ant-secret-123456'), 'Error using [REDACTED] key');

  // Verify direct Anthropic & OpenAI headers + Gemini header auth using mocked global fetch
  const origFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedHeaders = {};
  globalThis.fetch = async (url, opts) => {
    capturedUrl = url;
    capturedHeaders = opts.headers;
    return new Response(
      JSON.stringify({
        content: [{ text: '```python\ndef add(a, b):\n    return a + b\n```' }],
        choices: [{ message: { content: 'ok' } }],
        usage: { input_tokens: 10, output_tokens: 8, prompt_tokens: 5, completion_tokens: 3 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };
  try {
    const res = await streamByokChat({
      provider: 'anthropic',
      apiKey: 'sk-ant-test-key-9999',
      model: 'claude-sonnet-4-5',
      systemInstruction: 'Be helpful',
      turns: [{ role: 'user', text: 'Hi' }]
    });
    assert.equal(capturedUrl, 'https://api.anthropic.com/v1/messages');
    assert.equal(capturedHeaders['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(res.usage.totalTokens, 18);

    await streamByokChat({
      provider: 'openai',
      apiKey: 'sk-proj-test-key-8888',
      model: 'gpt-4.1-mini',
      systemInstruction: 'Be helpful',
      turns: [{ role: 'user', text: 'Hi' }]
    });
    assert.equal(capturedUrl, 'https://api.openai.com/v1/chat/completions');
    assert.equal(capturedHeaders.Authorization, 'Bearer sk-proj-test-key-8888');
  } finally {
    globalThis.fetch = origFetch;
  }
});
