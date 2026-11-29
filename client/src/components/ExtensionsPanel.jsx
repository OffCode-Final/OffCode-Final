import { useState, useEffect, useCallback, useRef } from 'react'
import {
  Search,
  Puzzle,
  Download,
  Trash2,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Shield,
  ShieldAlert,
  ArrowLeft,
  Eye,
  Upload,
  Sparkles,
  WifiOff,
  ChevronLeft,
  ChevronRight,
  Play,
  Package
} from 'lucide-react'
import {
  EXTENSION_CATEGORIES,
  searchOpenVsx,
  fetchOpenVsxMeta,
  fetchOpenVsxReadme,
  getProxiedIconUrl,
  downloadOpenVsxVsix,
  checkForOpenVsxUpdates
} from '../extensions/openvsxClient'
import { parseVsixInWorker } from '../extensions/vsixClient'
import { BUILTIN_NATIVE_EXTENSIONS, validateNativeManifest, sha256Hex } from '../extensions/nativeCatalog'
import { extractPreviewPalette } from '../extensions/themeConverter'
import { renderSanitizedReadme } from '../extensions/readmeSanitizer'

const PAGE_SIZE = 12

export default function ExtensionsPanel({
  extState,
  extHost,
  isOffline = false,
  isHost = false,
  recommendedExtensions = [],
  ignoredRecommendations = [],
  onRecommendForRoom,
  onIgnoreRecommendation,
  onPreviewTheme,
  onClearPreviewTheme,
  onShowToast,
  onRunCommand
}) {
  const [activeTab, setActiveTab] = useState('installed') // 'installed' | 'browse' | 'updates'
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('All')
  const [sort, setSort] = useState('relevance')
  const [offset, setOffset] = useState(0)

  const [browseResults, setBrowseResults] = useState([])
  const [browseTotal, setBrowseTotal] = useState(0)
  const [browseLoading, setBrowseLoading] = useState(false)
  const [browseError, setBrowseError] = useState('')

  const [updatesMap, setUpdatesMap] = useState({})
  const [checkingUpdates, setCheckingUpdates] = useState(false)

  const [selectedExt, setSelectedExt] = useState(null)
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [detailsReadme, setDetailsReadme] = useState('')
  const [busyId, setBusyId] = useState(null)

  const [pendingPermissionPrompt, setPendingPermissionPrompt] = useState(null)
  const [pendingFileWarning, setPendingFileWarning] = useState(null)
  const fileInputRef = useRef(null)

  const installed = extState?.installed || []
  const safeMode = Boolean(extState?.safeMode)
  const activeThemeSelection = extState?.activeThemeSelection || null

  const installedById = new Map(installed.map((e) => [e.id, e]))

  // Load Open VSX browse results when on Browse tab
  const loadBrowse = useCallback(async (opts = {}) => {
    const q = opts.query ?? query
    const cat = opts.category ?? category
    const srt = opts.sort ?? sort
    const off = opts.offset ?? offset

    if (isOffline) {
      setBrowseError('You are offline. Browsing Open VSX requires internet; installed extensions still work offline.')
      setBrowseResults([])
      return
    }

    setBrowseLoading(true)
    setBrowseError('')
    try {
      const data = await searchOpenVsx({
        query: q,
        category: cat,
        sort: srt,
        offset: off,
        size: PAGE_SIZE
      })
      setBrowseResults(data.extensions || [])
      setBrowseTotal(data.totalSize || 0)
    } catch (err) {
      setBrowseError(err?.message || 'Failed to load extensions from Open VSX.')
      setBrowseResults([])
    } finally {
      setBrowseLoading(false)
    }
  }, [query, category, sort, offset, isOffline])

  useEffect(() => {
    if (activeTab !== 'browse') return
    const timer = setTimeout(() => {
      loadBrowse()
    }, 220)
    return () => clearTimeout(timer)
  }, [activeTab, query, category, sort, offset, loadBrowse])

  const handleCheckUpdates = useCallback(async () => {
    if (isOffline || !extHost) return
    setCheckingUpdates(true)
    try {
      const found = await checkForOpenVsxUpdates(installed)
      setUpdatesMap(found)
    } finally {
      setCheckingUpdates(false)
    }
  }, [installed, isOffline, extHost])

  useEffect(() => {
    if (activeTab === 'updates') {
      handleCheckUpdates()
    }
  }, [activeTab, handleCheckUpdates])

  const openDetails = async (item) => {
    setSelectedExt(item)
    setDetailsReadme(item.readmeMarkdown || '')
    if (item.source === 'openvsx' || (!item.source && item.namespace && item.name)) {
      if (isOffline) return
      setDetailsLoading(true)
      try {
        const meta = await fetchOpenVsxMeta(item.namespace, item.name)
        const readme = await fetchOpenVsxReadme(meta.namespace, meta.name, meta.version)
        setSelectedExt((prev) => ({ ...prev, ...meta, source: 'openvsx' }))
        setDetailsReadme(readme)
      } catch (_) {
        // Keep existing summary fields if offline or meta fails
      } finally {
        setDetailsLoading(false)
      }
    }
  }

  const installOpenVsxExtension = async (item, versionOverride = null) => {
    if (!extHost) return
    setBusyId(item.id)
    try {
      const meta = versionOverride ? item : await fetchOpenVsxMeta(item.namespace, item.name)
      const targetVersion = versionOverride || meta.version
      const { arrayBuffer, sha256 } = await downloadOpenVsxVsix(item.namespace, item.name, targetVersion)
      const parsed = await parseVsixInWorker(arrayBuffer)

      if (!parsed.canInstall) {
        onShowToast?.(parsed.supportMessage || 'Needs the VS Code extension host: not supported on the web version', 'error')
        setSelectedExt((prev) =>
          prev?.id === item.id ? { ...prev, ...parsed, version: targetVersion, supportCheckDone: true } : prev
        )
        return
      }

      const readme = parsed.readmeMarkdown || (await fetchOpenVsxReadme(item.namespace, item.name, targetVersion))
      const saved = await extHost.installExtension({
        id: item.id,
        source: 'openvsx',
        namespace: item.namespace,
        name: item.name,
        displayName: parsed.displayName || meta.displayName || item.name,
        publisher: parsed.publisher || meta.publisher || item.namespace,
        version: targetVersion,
        description: parsed.description || meta.description || '',
        license: parsed.license || meta.license || 'Unknown',
        downloadCount: meta.downloadCount || item.downloadCount || 0,
        iconUrl: getProxiedIconUrl(item.namespace, item.name, targetVersion),
        readmeMarkdown: readme,
        checksum: sha256,
        supported: parsed.supported,
        supportStatus: parsed.supportStatus,
        supportMessage: parsed.supportMessage,
        ignoredContributions: parsed.ignoredContributions,
        contributions: parsed.contributions,
        enabled: true
      })

      setUpdatesMap((prev) => {
        const copy = { ...prev }
        delete copy[item.id]
        return copy
      })
      onShowToast?.(`Installed ${saved.displayName} v${saved.version}`, 'success')
      if (selectedExt?.id === item.id) {
        setSelectedExt(saved)
        setDetailsReadme(readme)
      }
    } catch (err) {
      onShowToast?.(err?.message || 'Failed to install extension', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const handleInstallBuiltin = async (builtin) => {
    if (!extHost) return
    if (builtin.permissions?.length > 0) {
      setPendingPermissionPrompt({
        extension: builtin,
        onApprove: async () => {
          setPendingPermissionPrompt(null)
          setBusyId(builtin.id)
          try {
            const saved = await extHost.installBuiltinExtension(builtin.id)
            onShowToast?.(`Installed ${saved.displayName}`, 'success')
          } catch (err) {
            onShowToast?.(err?.message || 'Install failed', 'error')
          } finally {
            setBusyId(null)
          }
        }
      })
      return
    }
    setBusyId(builtin.id)
    try {
      const saved = await extHost.installBuiltinExtension(builtin.id)
      onShowToast?.(`Installed ${saved.displayName}`, 'success')
    } catch (err) {
      onShowToast?.(err?.message || 'Install failed', 'error')
    } finally {
      setBusyId(null)
    }
  }

  const handleLocalFileSelected = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setPendingFileWarning({
      file,
      onConfirm: async () => {
        setPendingFileWarning(null)
        setBusyId('local-file')
        try {
          if (file.name.endsWith('.vsix')) {
            const buf = await file.arrayBuffer()
            const sha = await sha256Hex(buf)
            const parsed = await parseVsixInWorker(buf)
            if (!parsed.canInstall) {
              onShowToast?.(parsed.supportMessage, 'error')
              return
            }
            const saved = await extHost.installExtension({
              ...parsed,
              source: 'file',
              checksum: sha,
              enabled: true
            })
            onShowToast?.(`Installed ${saved.displayName} from .vsix file`, 'success')
          } else {
            const text = await file.text()
            const manifest = validateNativeManifest(JSON.parse(text))
            const sha = await sha256Hex(text)
            const saved = await extHost.installExtension({
              ...manifest,
              source: 'file',
              checksum: sha,
              supported: true,
              canInstall: true,
              supportStatus: 'supported',
              supportMessage: 'Local offcode-extension.json',
              enabled: true,
              trusted: true
            })
            onShowToast?.(`Installed ${saved.displayName} from file`, 'success')
          }
        } catch (err) {
          onShowToast?.(err?.message || 'Failed to install local extension file', 'error')
        } finally {
          setBusyId(null)
        }
      }
    })
  }

  // Filter built-ins + installed for Installed / Browse views
  const filteredInstalled = installed.filter((ext) => {
    const q = query.trim().toLowerCase()
    if (!q) return true
    return (
      ext.displayName?.toLowerCase().includes(q) ||
      ext.name?.toLowerCase().includes(q) ||
      ext.publisher?.toLowerCase().includes(q) ||
      ext.description?.toLowerCase().includes(q)
    )
  })

  const filteredBuiltins = BUILTIN_NATIVE_EXTENSIONS.filter((b) => {
    if (category !== 'All' && b.category !== category) return false
    const q = query.trim().toLowerCase()
    if (!q) return true
    return (
      b.displayName.toLowerCase().includes(q) ||
      b.description.toLowerCase().includes(q) ||
      b.category.toLowerCase().includes(q)
    )
  })

  const activeRecs = recommendedExtensions.filter(
    (rec) => !installedById.has(rec.id) && !ignoredRecommendations.includes(rec.id)
  )

  const updatesList = Object.entries(updatesMap).map(([id, info]) => ({
    installed: installedById.get(id),
    latestVersion: info.latestVersion,
    meta: info.meta
  })).filter((u) => u.installed)

  // Details view
  if (selectedExt) {
    const installedRecord = installedById.get(selectedExt.id)
    const activeRecord = installedRecord || selectedExt
    const themes = activeRecord.contributions?.themes || []
    const snippets = activeRecord.contributions?.snippets || {}
    const commands = activeRecord.contributions?.commands || []
    const isUnsupported = activeRecord.supportCheckDone && activeRecord.canInstall === false

    return (
      <aside className="extensions-panel" aria-label="Extension Details">
        <div className="ext-details-header">
          <button
            type="button"
            className="btn-icon-subtle"
            onClick={() => {
              onClearPreviewTheme?.()
              setSelectedExt(null)
            }}
            aria-label="Back to Extensions list"
          >
            <ArrowLeft size={14} />
            <span>Back</span>
          </button>
        </div>

        <div className="ext-details-body">
          <div className="ext-details-hero">
            <div className="ext-icon-box large">
              {activeRecord.iconUrl || (activeRecord.namespace && activeRecord.name && activeRecord.version) ? (
                <img
                  src={activeRecord.iconUrl || getProxiedIconUrl(activeRecord.namespace, activeRecord.name, activeRecord.version)}
                  alt=""
                  onError={(e) => { e.currentTarget.style.display = 'none' }}
                />
              ) : (
                <Puzzle size={24} />
              )}
            </div>
            <div className="ext-hero-meta">
              <h3>{activeRecord.displayName || activeRecord.name}</h3>
              <div className="ext-subline">
                {activeRecord.publisher || activeRecord.namespace} · v{activeRecord.version}
              </div>
              <div className="ext-stats-row">
                {activeRecord.license && <span className="ext-chip">{activeRecord.license}</span>}
                {typeof activeRecord.downloadCount === 'number' && activeRecord.downloadCount > 0 && (
                  <span className="ext-chip">{activeRecord.downloadCount.toLocaleString()} downloads</span>
                )}
                {activeRecord.supportStatus && (
                  <span className={`ext-support-badge ${activeRecord.supportStatus}`}>
                    {activeRecord.supportStatus === 'supported'
                      ? 'Supported'
                      : activeRecord.supportStatus === 'partial'
                      ? 'Partially Supported'
                      : 'Unsupported on Web'}
                  </span>
                )}
              </div>
            </div>
          </div>

          <p className="ext-desc">{activeRecord.description}</p>

          {activeRecord.supportMessage && (
            <div className={`ext-notice ${isUnsupported ? 'danger' : activeRecord.supportStatus === 'partial' ? 'warning' : 'info'}`}>
              {activeRecord.supportMessage}
            </div>
          )}

          {Array.isArray(activeRecord.ignoredContributions) && activeRecord.ignoredContributions.length > 0 && (
            <div className="ext-ignored-list">
              <strong>Ignored in Web mode:</strong> {activeRecord.ignoredContributions.join(', ')}
            </div>
          )}

          {Array.isArray(activeRecord.permissions) && activeRecord.permissions.length > 0 && (
            <div className="ext-ignored-list">
              <strong>Sandbox permissions:</strong> {activeRecord.permissions.join(', ')}
            </div>
          )}

          <div className="ext-actions-row">
            {!installedRecord ? (
              <button
                type="button"
                className="btn-flat btn-primary btn-xs"
                disabled={isUnsupported || busyId === activeRecord.id}
                onClick={() => {
                  const builtin = BUILTIN_NATIVE_EXTENSIONS.find((b) => b.id === activeRecord.id)
                  if (builtin) handleInstallBuiltin(builtin)
                  else installOpenVsxExtension(activeRecord)
                }}
              >
                <Download size={12} />
                <span>{busyId === activeRecord.id ? 'Installing...' : isUnsupported ? 'Unsupported' : 'Install'}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn-flat btn-secondary btn-xs"
                  onClick={() => extHost.setEnabled(installedRecord.id, !installedRecord.enabled)}
                >
                  <span>{installedRecord.enabled ? 'Disable' : 'Enable'}</span>
                </button>
                {updatesMap[installedRecord.id] && (
                  <button
                    type="button"
                    className="btn-flat btn-primary btn-xs"
                    disabled={busyId === installedRecord.id}
                    onClick={() => installOpenVsxExtension(installedRecord, updatesMap[installedRecord.id].latestVersion)}
                  >
                    <RefreshCw size={12} />
                    <span>Update to {updatesMap[installedRecord.id].latestVersion}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn-flat btn-danger btn-xs"
                  onClick={() => extHost.uninstall(installedRecord.id)}
                >
                  <Trash2 size={12} />
                  <span>Uninstall</span>
                </button>
              </>
            )}

            {isHost && onRecommendForRoom && (
              <button
                type="button"
                className="btn-flat btn-secondary btn-xs"
                onClick={() => onRecommendForRoom(activeRecord)}
                title="Recommend this extension to everyone in the room"
              >
                <Sparkles size={12} />
                <span>Recommend</span>
              </button>
            )}
          </div>

          {themes.length > 0 && (
            <div className="ext-section">
              <h4>Included Themes (Approximate CodeMirror 6 mapping)</h4>
              <div className="ext-theme-list">
                {themes.map((th) => {
                  const pal = extractPreviewPalette(th)
                  const isApplied =
                    activeThemeSelection?.extensionId === activeRecord.id &&
                    activeThemeSelection?.themeId === th.id
                  return (
                    <div key={th.id} className="ext-theme-card">
                      <div className="ext-theme-swatch" style={{ background: pal.bg, color: pal.fg }}>
                        <span style={{ color: pal.tokenSamples.keyword }}>const</span>{' '}
                        <span style={{ color: pal.tokenSamples.func }}>hi</span>{' '}
                        <span style={{ color: pal.tokenSamples.string }}>"ok"</span>
                      </div>
                      <div className="ext-theme-info">
                        <span>{th.label}</span>
                        <div className="ext-theme-btns">
                          <button
                            type="button"
                            className="btn-flat btn-secondary btn-xs"
                            onClick={() => onPreviewTheme?.({ ...th, extensionId: activeRecord.id })}
                          >
                            <Eye size={11} /> Preview
                          </button>
                          {installedRecord && (
                            <button
                              type="button"
                              className="btn-flat btn-primary btn-xs"
                              onClick={() =>
                                extHost.setActiveTheme(
                                  isApplied ? null : { extensionId: activeRecord.id, themeId: th.id }
                                )
                              }
                            >
                              {isApplied ? 'Unapply' : 'Apply'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {commands.length > 0 && installedRecord?.enabled && (
            <div className="ext-section">
              <h4>Extension Commands</h4>
              <div className="ext-cmd-list">
                {commands.map((cmd) => (
                  <button
                    key={cmd.id}
                    type="button"
                    className="btn-flat btn-secondary btn-xs"
                    onClick={() => onRunCommand?.(cmd.id)}
                  >
                    <Play size={11} /> {cmd.title} {cmd.keybinding ? `(${cmd.keybinding})` : ''}
                  </button>
                ))}
              </div>
            </div>
          )}

          {Object.keys(snippets).length > 0 && (
            <div className="ext-section">
              <h4>Snippets Contributed</h4>
              <div className="ext-subline">
                {Object.entries(snippets).map(([lang, list]) => `${lang}: ${list.length}`).join(' · ')}
              </div>
            </div>
          )}

          <div className="ext-section">
            <h4>README</h4>
            {detailsLoading ? (
              <div className="ext-empty">Loading README...</div>
            ) : detailsReadme ? (
              <div
                className="ext-readme"
                dangerouslySetInnerHTML={{ __html: renderSanitizedReadme(detailsReadme) }}
              />
            ) : (
              <div className="ext-empty">No README available.</div>
            )}
          </div>
        </div>
      </aside>
    )
  }

  return (
    <aside className="extensions-panel" aria-label="Extensions Panel">
      <div className="sidebar-header">
        <span className="sidebar-title">EXTENSIONS</span>
        <div className="ext-header-controls">
          <button
            type="button"
            className={`btn-icon-subtle ${safeMode ? 'active-danger' : ''}`}
            onClick={() => extHost?.setSafeMode(!safeMode)}
            title={safeMode ? 'Safe Mode ON (click to re-enable extensions)' : 'Safe Mode (temporarily disable all extensions)'}
            aria-pressed={safeMode}
            aria-label="Toggle Safe Mode"
          >
            {safeMode ? <ShieldAlert size={14} /> : <Shield size={14} />}
          </button>
          <button
            type="button"
            className="btn-icon-subtle"
            onClick={() => fileInputRef.current?.click()}
            title="Install from .vsix or offcode-extension.json file"
            aria-label="Install from file"
          >
            <Upload size={14} />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".vsix,.json"
            style={{ display: 'none' }}
            onChange={handleLocalFileSelected}
          />
        </div>
      </div>

      {safeMode && (
        <div className="ext-safe-banner">
          Safe Mode active — all extensions are paused.
        </div>
      )}

      {activeRecs.length > 0 && (
        <div className="ext-rec-banner">
          <div className="ext-rec-title">
            <Sparkles size={12} /> Host recommended for this room:
          </div>
          {activeRecs.map((rec) => (
            <div key={rec.id} className="ext-rec-row">
              <span>{rec.displayName || rec.id}</span>
              <div className="ext-rec-actions">
                <button
                  type="button"
                  className="btn-flat btn-primary btn-xs"
                  onClick={() => {
                    const builtin = BUILTIN_NATIVE_EXTENSIONS.find((b) => b.id === rec.id)
                    if (builtin) handleInstallBuiltin(builtin)
                    else installOpenVsxExtension(rec)
                  }}
                >
                  Accept
                </button>
                <button
                  type="button"
                  className="btn-flat btn-secondary btn-xs"
                  onClick={() => onIgnoreRecommendation?.(rec.id)}
                >
                  Ignore
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="ext-tabs" role="tablist" aria-label="Extensions sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'installed'}
          className={`ext-tab ${activeTab === 'installed' ? 'active' : ''}`}
          onClick={() => setActiveTab('installed')}
        >
          Installed ({installed.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'browse'}
          className={`ext-tab ${activeTab === 'browse' ? 'active' : ''}`}
          onClick={() => setActiveTab('browse')}
        >
          Browse
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'updates'}
          className={`ext-tab ${activeTab === 'updates' ? 'active' : ''}`}
          onClick={() => setActiveTab('updates')}
        >
          Updates ({updatesList.length})
        </button>
      </div>

      <div className="ext-search-wrap">
        <Search size={13} className="ext-search-icon" />
        <input
          type="search"
          className="ext-search-input"
          placeholder={activeTab === 'browse' ? 'Search Open VSX & OffCode...' : 'Filter installed extensions...'}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setOffset(0)
          }}
          aria-label="Search extensions"
        />
      </div>

      {activeTab === 'browse' && (
        <div className="ext-filters">
          <div className="ext-chips" role="group" aria-label="Categories">
            {EXTENSION_CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`ext-chip-btn ${category === c.id ? 'active' : ''}`}
                onClick={() => {
                  setCategory(c.id)
                  setOffset(0)
                }}
              >
                {c.label}
              </button>
            ))}
          </div>
          <div className="ext-sort-row">
            <label htmlFor="ext-sort-select">Sort:</label>
            <select
              id="ext-sort-select"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value)
                setOffset(0)
              }}
            >
              <option value="relevance">Relevance</option>
              <option value="downloads">Downloads</option>
              <option value="newest">Newest</option>
            </select>
          </div>
        </div>
      )}

      <div className="ext-list">
        {activeTab === 'installed' && (
          <>
            {filteredInstalled.length === 0 ? (
              <div className="ext-empty">
                <Package size={24} />
                <p>No extensions installed yet.</p>
                <button
                  type="button"
                  className="btn-flat btn-primary btn-xs"
                  onClick={() => setActiveTab('browse')}
                >
                  Browse Extensions
                </button>
              </div>
            ) : (
              filteredInstalled.map((ext) => (
                <div
                  key={ext.id}
                  className="ext-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => openDetails(ext)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      openDetails(ext)
                    }
                  }}
                >
                  <div className="ext-icon-box">
                    {ext.iconUrl ? (
                      <img src={ext.iconUrl} alt="" onError={(e) => { e.currentTarget.style.display = 'none' }} />
                    ) : (
                      <Puzzle size={16} />
                    )}
                  </div>
                  <div className="ext-card-main">
                    <div className="ext-card-title-row">
                      <span className="ext-card-name">{ext.displayName || ext.name}</span>
                      <span className={`ext-status-dot ${ext.enabled && !safeMode ? 'on' : 'off'}`} />
                    </div>
                    <div className="ext-card-desc">{ext.description}</div>
                    <div className="ext-card-foot">
                      <span>{ext.publisher} · v{ext.version}</span>
                      {ext.lastError && <span className="ext-err-tag">Crashed &amp; disabled</span>}
                    </div>
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {activeTab === 'browse' && (
          <>
            {/* Curated Built-in OffCode-Native Extensions (always work offline!) */}
            <div className="ext-group-label">OffCode Curated Built-ins (Offline Ready · MIT)</div>
            {filteredBuiltins.map((b) => {
              const isInst = installedById.has(b.id)
              return (
                <div
                  key={b.id}
                  className="ext-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => openDetails({ ...b, source: 'native', supported: true, supportStatus: 'supported' })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      openDetails({ ...b, source: 'native', supported: true, supportStatus: 'supported' })
                    }
                  }}
                >
                  <div className="ext-icon-box native">
                    <Sparkles size={15} />
                  </div>
                  <div className="ext-card-main">
                    <div className="ext-card-title-row">
                      <span className="ext-card-name">{b.displayName}</span>
                      <button
                        type="button"
                        className={`btn-flat btn-xs ${isInst ? 'btn-secondary' : 'btn-primary'}`}
                        disabled={busyId === b.id}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (isInst) extHost?.uninstall(b.id)
                          else handleInstallBuiltin(b)
                        }}
                      >
                        {isInst ? 'Installed' : busyId === b.id ? '...' : 'Install'}
                      </button>
                    </div>
                    <div className="ext-card-desc">{b.description}</div>
                    <div className="ext-card-foot">
                      <span>{b.category} · {b.license}</span>
                    </div>
                  </div>
                </div>
              )
            })}

            <div className="ext-group-label">Open VSX Registry (Data-only Themes, Snippets, Configs)</div>
            {isOffline ? (
              <div className="ext-empty">
                <WifiOff size={22} />
                <p>You are offline. Connect to browse Open VSX; installed extensions above still work offline.</p>
              </div>
            ) : browseLoading ? (
              <div className="ext-empty">Searching Open VSX...</div>
            ) : browseError ? (
              <div className="ext-empty">
                <AlertTriangle size={20} />
                <p>{browseError}</p>
                <button type="button" className="btn-flat btn-secondary btn-xs" onClick={() => loadBrowse()}>
                  Retry
                </button>
              </div>
            ) : browseResults.length === 0 ? (
              <div className="ext-empty">No matching Open VSX extensions found.</div>
            ) : (
              <>
                {browseResults.map((ext) => {
                  const isInst = installedById.has(ext.id)
                  return (
                    <div
                      key={ext.id}
                      className="ext-card"
                      role="button"
                      tabIndex={0}
                      onClick={() => openDetails({ ...ext, source: 'openvsx' })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          openDetails({ ...ext, source: 'openvsx' })
                        }
                      }}
                    >
                      <div className="ext-icon-box">
                        {ext.hasIcon ? (
                          <img
                            src={getProxiedIconUrl(ext.namespace, ext.name, ext.version)}
                            alt=""
                            onError={(e) => { e.currentTarget.style.display = 'none' }}
                          />
                        ) : (
                          <Puzzle size={16} />
                        )}
                      </div>
                      <div className="ext-card-main">
                        <div className="ext-card-title-row">
                          <span className="ext-card-name">{ext.displayName}</span>
                          <button
                            type="button"
                            className={`btn-flat btn-xs ${isInst ? 'btn-secondary' : 'btn-primary'}`}
                            disabled={busyId === ext.id}
                            onClick={(e) => {
                              e.stopPropagation()
                              if (isInst) openDetails({ ...ext, source: 'openvsx' })
                              else installOpenVsxExtension(ext)
                            }}
                          >
                            {isInst ? 'Installed' : busyId === ext.id ? '...' : 'Install'}
                          </button>
                        </div>
                        <div className="ext-card-desc">{ext.description}</div>
                        <div className="ext-card-foot">
                          <span>{ext.publisher} · {ext.downloadCount.toLocaleString()} ↓</span>
                        </div>
                      </div>
                    </div>
                  )
                })}
                <div className="ext-pagination">
                  <button
                    type="button"
                    className="btn-flat btn-secondary btn-xs"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  >
                    <ChevronLeft size={12} /> Prev
                  </button>
                  <span>
                    Page {Math.floor(offset / PAGE_SIZE) + 1}
                    {browseTotal > 0 ? ` of ${Math.max(1, Math.ceil(browseTotal / PAGE_SIZE))}` : ''}
                  </span>
                  <button
                    type="button"
                    className="btn-flat btn-secondary btn-xs"
                    disabled={browseResults.length < PAGE_SIZE}
                    onClick={() => setOffset(offset + PAGE_SIZE)}
                  >
                    Next <ChevronRight size={12} />
                  </button>
                </div>
              </>
            )}
          </>
        )}

        {activeTab === 'updates' && (
          <>
            <div className="ext-updates-bar">
              <button
                type="button"
                className="btn-flat btn-secondary btn-xs"
                disabled={checkingUpdates || isOffline}
                onClick={handleCheckUpdates}
              >
                <RefreshCw size={12} className={checkingUpdates ? 'spin-icon' : ''} />
                <span>{checkingUpdates ? 'Checking...' : 'Check Updates'}</span>
              </button>
            </div>
            {isOffline ? (
              <div className="ext-empty">Offline — update checking requires internet.</div>
            ) : updatesList.length === 0 ? (
              <div className="ext-empty">
                <CheckCircle2 size={22} />
                <p>All installed extensions are up to date.</p>
              </div>
            ) : (
              updatesList.map((u) => (
                <div key={u.installed.id} className="ext-card">
                  <div className="ext-card-main">
                    <div className="ext-card-title-row">
                      <span className="ext-card-name">{u.installed.displayName}</span>
                      <button
                        type="button"
                        className="btn-flat btn-primary btn-xs"
                        disabled={busyId === u.installed.id}
                        onClick={() => installOpenVsxExtension(u.installed, u.latestVersion)}
                      >
                        Update ({u.installed.version} → {u.latestVersion})
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </>
        )}
      </div>

      {/* Permission Prompt Modal */}
      {pendingPermissionPrompt && (
        <div className="modal-overlay runtimes-overlay" role="dialog" aria-modal="true">
          <div className="modal-content ext-confirm-modal">
            <h3>Extension Permissions Request</h3>
            <p>
              <strong>{pendingPermissionPrompt.extension.displayName}</strong> requests the following sandboxed permissions:
            </p>
            <ul className="ext-perm-list">
              {pendingPermissionPrompt.extension.permissions.map((p) => (
                <li key={p}><code>{p}</code></li>
              ))}
            </ul>
            <p className="ext-subline">
              Code runs inside a restricted Web Worker with no DOM, no network, and a 2.5s call timeout.
            </p>
            <div className="ext-actions-row">
              <button
                type="button"
                className="btn-flat btn-secondary btn-xs"
                onClick={() => setPendingPermissionPrompt(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-flat btn-primary btn-xs"
                onClick={pendingPermissionPrompt.onApprove}
              >
                Allow &amp; Install
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Strong Warning for Installing from Local File */}
      {pendingFileWarning && (
        <div className="modal-overlay runtimes-overlay" role="dialog" aria-modal="true">
          <div className="modal-content ext-confirm-modal">
            <h3><AlertTriangle size={16} /> Untrusted Local File Warning</h3>
            <p>
              You are about to install <strong>{pendingFileWarning.file.name}</strong> from your computer.
              Only install extension files from authors you trust.
            </p>
            <div className="ext-actions-row">
              <button
                type="button"
                className="btn-flat btn-secondary btn-xs"
                onClick={() => setPendingFileWarning(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-flat btn-danger btn-xs"
                onClick={pendingFileWarning.onConfirm}
              >
                Install Anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}
