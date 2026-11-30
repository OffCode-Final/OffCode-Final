import { useState, useEffect, useCallback, useRef } from 'react'
import {
  Search,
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
  ChevronDown,
  Play,
  Package,
  BadgeCheck,
  ExternalLink,
  Copy,
  Check,
  Star,
  Bot,
  Laptop,
  Globe
} from 'lucide-react'
import {
  EXTENSION_CATEGORIES,
  searchOpenVsx,
  discoverOpenVsx,
  fetchOpenVsxMeta,
  fetchOpenVsxReadme,
  getProxiedIconUrl,
  fetchAndCacheIconDataUrl,
  downloadOpenVsxVsix,
  checkForOpenVsxUpdates
} from '../extensions/openvsxClient'
import { getCachedIcon } from '../extensions/idb'
import {
  classifyExtensionManifest,
  extractScreenshotsFromReadme,
  getAvatarStyle,
  formatDownloadCount
} from '../extensions/compatibility'
import { parseVsixInWorker } from '../extensions/vsixClient'
import { BUILTIN_NATIVE_EXTENSIONS, validateNativeManifest, sha256Hex } from '../extensions/nativeCatalog'
import { extractPreviewPalette } from '../extensions/themeConverter'
import { renderSanitizedReadme } from '../extensions/readmeSanitizer'
import { copyToClipboard } from '../utils/helpers'

const PAGE_SIZE = 20

function ExtensionIcon({ ext, isOffline = false, size = 32 }) {
  const [cachedDataUrl, setCachedDataUrl] = useState(ext?.cachedIconDataUrl || null)
  const [imgFailed, setImgFailed] = useState(false)

  useEffect(() => {
    setImgFailed(false)
    setCachedDataUrl(ext?.cachedIconDataUrl || null)
    let cancelled = false
    if (!ext?.cachedIconDataUrl && ext?.id) {
      getCachedIcon(ext.id)
        .then((hit) => {
          if (!cancelled && hit) setCachedDataUrl(hit)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [ext?.id, ext?.version, ext?.cachedIconDataUrl])

  const proxiedSrc =
    cachedDataUrl ||
    (!isOffline && (ext?.iconUrl || (ext?.hasIcon !== false && ext?.namespace && ext?.name && ext?.version))
      ? getProxiedIconUrl(ext.namespace, ext.name, ext.version, ext.iconUrl)
      : null)

  const avatar = getAvatarStyle(ext?.displayName || ext?.name || ext?.id || 'EX')

  return (
    <div
      className={`ext-icon-box ${size >= 40 ? 'large' : ''} ${ext?.source === 'native' ? 'native' : ''}`}
      style={{ width: size, height: size, minWidth: size, minHeight: size }}
    >
      {proxiedSrc && !imgFailed ? (
        <img
          src={proxiedSrc}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span
          className="ext-letter-avatar"
          style={{ backgroundColor: avatar.bg, color: avatar.fg }}
          aria-hidden="true"
        >
          {avatar.initials}
        </span>
      )}
    </div>
  )
}

function getEffectiveCompatibility(item, installedRecord) {
  if (installedRecord || item?.source === 'native') {
    return {
      status: 'web',
      label: 'Works on web',
      badgeVariant: 'web',
      canInstall: true,
      reason: 'Runs inside OffCode in your browser with zero server execution.'
    }
  }
  if (item?.compatibility && item.compatibility.status) {
    return item.compatibility
  }
  if (item?.manifest || item?.categories) {
    return classifyExtensionManifest(item.manifest || null, item)
  }
  return {
    status: 'unverified',
    label: 'Inspect details',
    badgeVariant: 'unverified',
    canInstall: false,
    reason: 'Open extension details to inspect package.json compatibility.'
  }
}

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
  onRunCommand,
  onOpenAiAssistant
}) {
  const installed = extState?.installed || []
  const [activeTab, setActiveTab] = useState(() => (installed.length > 0 ? 'installed' : 'browse'))
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('All')
  const [sort, setSort] = useState('relevance')
  const [offset, setOffset] = useState(0)

  const [discoverData, setDiscoverData] = useState(null)
  const [browseResults, setBrowseResults] = useState([])
  const [browseTotal, setBrowseTotal] = useState(0)
  const [browseLoading, setBrowseLoading] = useState(false)
  const [browseError, setBrowseError] = useState('')
  const [showBuiltins, setShowBuiltins] = useState(false)

  const [updatesMap, setUpdatesMap] = useState({})
  const [checkingUpdates, setCheckingUpdates] = useState(false)

  const [selectedExt, setSelectedExt] = useState(null)
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [detailsReadme, setDetailsReadme] = useState('')
  const [brokenScreenshots, setBrokenScreenshots] = useState({})
  const [copiedLinkId, setCopiedLinkId] = useState(null)
  const [busyId, setBusyId] = useState(null)

  const [pendingPermissionPrompt, setPendingPermissionPrompt] = useState(null)
  const [pendingFileWarning, setPendingFileWarning] = useState(null)
  const fileInputRef = useRef(null)

  const safeMode = Boolean(extState?.safeMode)
  const activeThemeSelection = extState?.activeThemeSelection || null
  const installedById = new Map(installed.map((e) => [e.id, e]))

  const isDiscoverView = activeTab === 'browse' && !query.trim() && category === 'All' && offset === 0

  const loadBrowse = useCallback(async (opts = {}) => {
    const q = opts.query ?? query
    const cat = opts.category ?? category
    const srt = opts.sort ?? sort
    const off = opts.offset ?? offset

    if (isOffline) {
      setBrowseError('You are offline. Browsing Open VSX requires internet; installed extensions still work offline.')
      setBrowseResults([])
      setDiscoverData(null)
      return
    }

    setBrowseLoading(true)
    setBrowseError('')
    try {
      if (!q.trim() && cat === 'All' && off === 0 && srt === 'relevance') {
        const disc = await discoverOpenVsx()
        setDiscoverData(disc)
        setBrowseResults(disc.popular || [])
        setBrowseTotal(disc.totalSize || (disc.popular?.length || 0))
      } else {
        setDiscoverData(null)
        const data = await searchOpenVsx({
          query: q,
          category: cat,
          sort: srt,
          offset: off,
          size: PAGE_SIZE
        })
        setBrowseResults(data.extensions || [])
        setBrowseTotal(data.totalSize || 0)
      }
    } catch (err) {
      setBrowseError(err?.message || 'Failed to load extensions from Open VSX.')
      setBrowseResults([])
      setDiscoverData(null)
    } finally {
      setBrowseLoading(false)
    }
  }, [query, category, sort, offset, isOffline])

  useEffect(() => {
    if (activeTab !== 'browse') return
    const timer = setTimeout(() => {
      loadBrowse()
    }, 200)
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
    setBrokenScreenshots({})
    if (item.source === 'openvsx' || (!item.source && item.namespace && item.name)) {
      if (isOffline) return
      setDetailsLoading(true)
      try {
        const meta = await fetchOpenVsxMeta(item.namespace, item.name)
        const readme = await fetchOpenVsxReadme(meta.namespace, meta.name, meta.version)
        setSelectedExt((prev) => ({ ...prev, ...meta, source: 'openvsx' }))
        setDetailsReadme(readme)
      } catch (_) {
        // Keep summary metadata if details fetch fails
      } finally {
        setDetailsLoading(false)
      }
    }
  }

  const installOpenVsxExtension = async (item, versionOverride = null) => {
    if (!extHost) return
    const compat = getEffectiveCompatibility(item, installedById.get(item.id))
    if (!compat.canInstall) {
      onShowToast?.(compat.reason, 'info')
      openDetails({ ...item, source: 'openvsx' })
      return
    }

    setBusyId(item.id)
    try {
      const meta = versionOverride ? item : await fetchOpenVsxMeta(item.namespace, item.name)
      const verifiedCompat = getEffectiveCompatibility(meta, null)
      if (!verifiedCompat.canInstall) {
        onShowToast?.(verifiedCompat.reason, 'info')
        setSelectedExt((prev) => (prev?.id === item.id ? { ...prev, ...meta } : prev))
        return
      }

      const targetVersion = versionOverride || meta.version
      const { arrayBuffer, sha256 } = await downloadOpenVsxVsix(item.namespace, item.name, targetVersion)
      const parsed = await parseVsixInWorker(arrayBuffer)

      if (!parsed.canInstall) {
        onShowToast?.(parsed.supportMessage || 'Needs the VS Code extension API — cannot run on the web', 'error')
        setSelectedExt((prev) =>
          prev?.id === item.id
            ? {
                ...prev,
                ...parsed,
                version: targetVersion,
                compatibility: {
                  status: verifiedCompat.status === 'ai' ? 'ai' : 'ide',
                  label: verifiedCompat.status === 'ai' ? 'AI assistant' : 'Needs desktop IDE',
                  badgeVariant: verifiedCompat.status === 'ai' ? 'ai' : 'ide',
                  canInstall: false,
                  reason: parsed.supportMessage
                }
              }
            : prev
        )
        return
      }

      const readme = parsed.readmeMarkdown || (await fetchOpenVsxReadme(item.namespace, item.name, targetVersion))
      const proxiedIcon = getProxiedIconUrl(item.namespace, item.name, targetVersion, meta.iconUrl || item.iconUrl)
      const cachedIconDataUrl = proxiedIcon ? await fetchAndCacheIconDataUrl(item.id, proxiedIcon) : null

      const saved = await extHost.installExtension({
        id: item.id,
        source: 'openvsx',
        namespace: item.namespace,
        name: item.name,
        displayName: parsed.displayName || meta.displayName || item.name,
        publisher: parsed.publisher || meta.publisher || item.namespace,
        verified: Boolean(meta.verified ?? item.verified),
        version: targetVersion,
        description: parsed.description || meta.description || '',
        license: parsed.license || meta.license || 'Unknown',
        downloadCount: meta.downloadCount || item.downloadCount || 0,
        averageRating: meta.averageRating ?? item.averageRating ?? null,
        openVsxUrl: meta.openVsxUrl || item.openVsxUrl || null,
        iconUrl: proxiedIcon,
        cachedIconDataUrl,
        readmeMarkdown: readme,
        checksum: sha256,
        supported: parsed.supported,
        supportStatus: parsed.supportStatus,
        supportMessage: parsed.supportMessage,
        compatibility: {
          status: 'web',
          label: 'Works on web',
          badgeVariant: 'web',
          canInstall: true,
          reason: 'Data-only extension running locally in OffCode.'
        },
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

  const handleCopyVsCodeUri = async (id) => {
    const uri = `vscode:extension/${id}`
    const ok = await copyToClipboard(uri)
    if (ok) {
      setCopiedLinkId(id)
      onShowToast?.(`Copied ${uri}`, 'success')
      setTimeout(() => setCopiedLinkId(null), 1800)
    }
  }

  const filteredInstalled = installed.filter((ext) => {
    const q = query.trim().toLowerCase()
    if (!q) return true
    return (
      (ext.displayName || '').toLowerCase().includes(q) ||
      (ext.name || '').toLowerCase().includes(q) ||
      (ext.description || '').toLowerCase().includes(q)
    )
  })

  const filteredBuiltins = BUILTIN_NATIVE_EXTENSIONS.filter((b) => {
    const matchesCat =
      category === 'All' ||
      b.category.toLowerCase() === category.toLowerCase() ||
      (category === 'Languages' && b.category === 'Snippets')
    if (!matchesCat) return false
    const q = query.trim().toLowerCase()
    if (!q) return true
    return (
      b.displayName.toLowerCase().includes(q) ||
      b.description.toLowerCase().includes(q) ||
      b.category.toLowerCase().includes(q)
    )
  })

  const activeRecs = recommendedExtensions.filter(
    (r) => !installedById.has(r.id) && !ignoredRecommendations.includes(r.id)
  )

  const updatesList = Object.entries(updatesMap)
    .map(([id, info]) => ({ installed: installedById.get(id), ...info }))
    .filter((u) => u.installed)

  const renderOpenVsxCard = (ext) => {
    const installedRecord = installedById.get(ext.id)
    const isInst = Boolean(installedRecord)
    const compat = getEffectiveCompatibility(ext, installedRecord)
    const openDetailsItem = { ...ext, source: 'openvsx' }

    return (
      <div
        key={ext.id}
        className="ext-card"
        role="button"
        tabIndex={0}
        onClick={() => openDetails(openDetailsItem)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            openDetails(openDetailsItem)
          }
        }}
      >
        <ExtensionIcon ext={ext} isOffline={isOffline} size={32} />
        <div className="ext-card-main">
          <div className="ext-card-title-row">
            <span className="ext-card-name" title={ext.displayName || ext.name}>
              {ext.displayName || ext.name}
            </span>
            {isInst ? (
              <span className="ext-compat-pill web">Installed</span>
            ) : compat.status === 'web' ? (
              <button
                type="button"
                className="btn-flat btn-xs btn-primary"
                disabled={busyId === ext.id}
                onClick={(e) => {
                  e.stopPropagation()
                  installOpenVsxExtension(ext)
                }}
              >
                {busyId === ext.id ? '...' : 'Install'}
              </button>
            ) : (
              <span className={`ext-compat-pill ${compat.badgeVariant}`} title={compat.reason}>
                {compat.label}
              </span>
            )}
          </div>
          <div className="ext-card-desc">{ext.description || 'No description provided.'}</div>
          <div className="ext-card-foot">
            <span className="ext-publisher-line">
              <span>{ext.publisher || ext.namespace}</span>
              {ext.verified && (
                <BadgeCheck size={12} className="ext-verified-icon" title="Verified publisher" aria-label="Verified publisher" />
              )}
              {ext.version ? <span>· v{ext.version}</span> : null}
            </span>
            <span className="ext-card-metrics">
              {typeof ext.downloadCount === 'number' && (
                <span>{formatDownloadCount(ext.downloadCount)} ↓</span>
              )}
              {typeof ext.averageRating === 'number' && (
                <span className="ext-rating-mini">
                  <Star size={10} fill="currentColor" /> {ext.averageRating.toFixed(1)}
                </span>
              )}
            </span>
          </div>
        </div>
      </div>
    )
  }

  // Details Page View
  if (selectedExt) {
    const installedRecord = installedById.get(selectedExt.id)
    const activeRecord = installedRecord || selectedExt
    const isNative = activeRecord.source === 'native' || activeRecord.source === 'file'
    const compat = getEffectiveCompatibility(activeRecord, installedRecord)
    const openVsxHref =
      activeRecord.openVsxUrl ||
      (activeRecord.namespace && activeRecord.name
        ? `https://open-vsx.org/extension/${encodeURIComponent(activeRecord.namespace)}/${encodeURIComponent(activeRecord.name)}`
        : null)

    const themes = activeRecord.contributions?.themes || activeRecord.contributes?.themes || []
    const commands = activeRecord.contributions?.commands || activeRecord.contributes?.commands || []
    const snippets = activeRecord.contributions?.snippets || {}
    const builtinMatch = BUILTIN_NATIVE_EXTENSIONS.find((b) => b.id === activeRecord.id)
    const screenshots = !isOffline ? extractScreenshotsFromReadme(detailsReadme, activeRecord) : []

    return (
      <aside className="extensions-panel" aria-label="Extension details">
        <div className="ext-details-header">
          <button
            type="button"
            className="btn-icon-subtle ext-back-btn"
            onClick={() => {
              onClearPreviewTheme?.()
              setSelectedExt(null)
            }}
            aria-label="Back to extensions list"
          >
            <ArrowLeft size={14} />
            <span>Back</span>
          </button>
        </div>

        <div className="ext-details-body">
          <div className="ext-details-hero">
            <ExtensionIcon ext={activeRecord} isOffline={isOffline} size={44} />
            <div className="ext-hero-meta">
              <h3>{activeRecord.displayName || activeRecord.name}</h3>
              <div className="ext-subline ext-publisher-line">
                <span>{activeRecord.publisher || activeRecord.namespace || 'Community'}</span>
                {activeRecord.verified && (
                  <BadgeCheck size={13} className="ext-verified-icon" title="Verified publisher on Open VSX" />
                )}
                <span>· v{activeRecord.version || '1.0.0'}</span>
              </div>
              <div className="ext-stats-row">
                <span className={`ext-compat-pill ${compat.badgeVariant}`}>
                  {compat.status === 'web' && <Globe size={10} />}
                  {compat.status === 'ai' && <Bot size={10} />}
                  {compat.status === 'ide' && <Laptop size={10} />}
                  <span>{compat.label}</span>
                </span>
                {activeRecord.license && <span className="ext-chip">{activeRecord.license}</span>}
                {typeof activeRecord.downloadCount === 'number' && activeRecord.downloadCount > 0 && (
                  <span className="ext-chip">{formatDownloadCount(activeRecord.downloadCount)} downloads</span>
                )}
                {typeof activeRecord.averageRating === 'number' && (
                  <span className="ext-chip">
                    ★ {activeRecord.averageRating.toFixed(1)}
                    {activeRecord.reviewCount ? ` (${activeRecord.reviewCount})` : ''}
                  </span>
                )}
              </div>
              {Array.isArray(activeRecord.categories) && activeRecord.categories.length > 0 && (
                <div className="ext-stats-row">
                  {activeRecord.categories.slice(0, 4).map((c) => (
                    <span key={c} className="ext-chip">{c}</span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <p className="ext-desc">{activeRecord.description}</p>

          <div className={`ext-notice ${compat.status === 'web' ? 'info' : 'warning'}`}>
            {compat.reason}
          </div>

          {installedRecord?.lastError && (
            <div className="ext-notice danger">
              Automatically disabled after worker error: {installedRecord.lastError}
            </div>
          )}

          <div className="ext-actions-row">
            {!installedRecord ? (
              compat.canInstall ? (
                <button
                  type="button"
                  className="btn-flat btn-primary btn-xs"
                  disabled={busyId === activeRecord.id || detailsLoading}
                  onClick={() => {
                    if (builtinMatch) handleInstallBuiltin(builtinMatch)
                    else installOpenVsxExtension(activeRecord)
                  }}
                >
                  <Download size={12} />
                  <span>{busyId === activeRecord.id ? 'Installing...' : 'Install'}</span>
                </button>
              ) : (
                <>
                  {openVsxHref && (
                    <a
                      href={openVsxHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-flat btn-primary btn-xs"
                      style={{ textDecoration: 'none' }}
                    >
                      <ExternalLink size={12} />
                      <span>Open on Open VSX</span>
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn-flat btn-secondary btn-xs"
                    onClick={() => handleCopyVsCodeUri(activeRecord.id)}
                  >
                    {copiedLinkId === activeRecord.id ? <Check size={12} /> : <Copy size={12} />}
                    <span>Copy VS Code install link</span>
                  </button>
                  {compat.status === 'ai' && onOpenAiAssistant && (
                    <button
                      type="button"
                      className="btn-flat btn-secondary btn-xs"
                      onClick={onOpenAiAssistant}
                    >
                      <Sparkles size={12} />
                      <span>Open OffCode AI Assistant</span>
                    </button>
                  )}
                </>
              )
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

            {isHost && onRecommendForRoom && compat.canInstall && (
              <button
                type="button"
                className="btn-flat btn-secondary btn-xs"
                onClick={() => onRecommendForRoom(activeRecord)}
                title="Recommend this web-compatible extension to everyone in the room"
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
                        <span style={{ color: pal.tokenSamples.string }}>&quot;ok&quot;</span>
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

          {screenshots.filter((s) => !brokenScreenshots[s.url]).length > 0 && (
            <div className="ext-section">
              <h4>Screenshots</h4>
              <div className="ext-screenshots-grid">
                {screenshots
                  .filter((s) => !brokenScreenshots[s.url])
                  .map((s) => (
                    <a
                      key={s.url}
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ext-screenshot-card"
                      title={s.alt}
                    >
                      <img
                        src={s.proxiedUrl}
                        alt={s.alt}
                        loading="lazy"
                        decoding="async"
                        onError={() => setBrokenScreenshots((prev) => ({ ...prev, [s.url]: true }))}
                      />
                    </a>
                  ))}
              </div>
            </div>
          )}

          <div className="ext-section">
            <h4>README</h4>
            {detailsLoading ? (
              <div className="ext-empty">Loading README &amp; manifest...</div>
            ) : detailsReadme ? (
              <div
                className="ext-readme"
                dangerouslySetInnerHTML={{
                  __html: renderSanitizedReadme(detailsReadme, activeRecord)
                }}
              />
            ) : (
              <div className="ext-empty">
                {isNative ? 'Built-in OffCode MIT extension.' : 'No README provided by publisher.'}
              </div>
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
          placeholder={
            activeTab === 'browse'
              ? 'Search Open VSX (AI, Python, themes, linters...)'
              : 'Filter installed extensions...'
          }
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
              <option value="rating">Rating</option>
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
                  <ExtensionIcon ext={ext} isOffline={isOffline} size={32} />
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
            {/* Compact OffCode Web Built-ins Drawer (expands automatically when searching for built-ins) */}
            {(filteredBuiltins.length > 0 && (query.trim() || showBuiltins)) && (
              <>
                <div className="ext-group-label-row">
                  <span className="ext-group-label">OffCode Web Built-ins (Run in Browser · MIT)</span>
                  {!query.trim() && (
                    <button
                      type="button"
                      className="ext-inline-toggle"
                      onClick={() => setShowBuiltins(false)}
                    >
                      Hide
                    </button>
                  )}
                </div>
                {filteredBuiltins.map((b) => {
                  const isInst = installedById.has(b.id)
                  return (
                    <div
                      key={b.id}
                      className="ext-card"
                      role="button"
                      tabIndex={0}
                      onClick={() => openDetails({ ...b, source: 'native', supported: true })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          openDetails({ ...b, source: 'native', supported: true })
                        }
                      }}
                    >
                      <ExtensionIcon ext={{ ...b, source: 'native' }} isOffline={isOffline} size={32} />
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
                          <span>{b.category} · {b.license} · Works on web</span>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </>
            )}

            {!query.trim() && !showBuiltins && (
              <button
                type="button"
                className="ext-builtins-disclosure"
                onClick={() => setShowBuiltins(true)}
              >
                <Sparkles size={12} />
                <span>OffCode Browser Built-ins ({BUILTIN_NATIVE_EXTENSIONS.length} themes, Prettier, Vim, Emmet)</span>
                <ChevronDown size={12} />
              </button>
            )}

            {isOffline ? (
              <div className="ext-empty">
                <WifiOff size={22} />
                <p>You are offline. Reconnect to browse Open VSX; installed extensions above continue working offline.</p>
              </div>
            ) : browseLoading ? (
              <div className="ext-empty">Searching Open VSX catalog...</div>
            ) : browseError ? (
              <div className="ext-empty">
                <AlertTriangle size={20} />
                <p>{browseError}</p>
                <button type="button" className="btn-flat btn-secondary btn-xs" onClick={() => loadBrowse()}>
                  Retry
                </button>
              </div>
            ) : isDiscoverView && discoverData ? (
              <>
                <div className="ext-group-label-row">
                  <span className="ext-group-label">AI Coding Assistants (Open VSX)</span>
                  {onOpenAiAssistant && (
                    <button
                      type="button"
                      className="ext-inline-toggle"
                      onClick={onOpenAiAssistant}
                      title="Open OffCode's built-in BYOK AI Assistant"
                    >
                      Use Web AI Key
                    </button>
                  )}
                </div>
                {(discoverData.aiAssistants || []).map(renderOpenVsxCard)}

                <div className="ext-group-label" style={{ marginTop: 6 }}>
                  Popular on Open VSX ({formatDownloadCount(browseTotal)} extensions)
                </div>
                {(discoverData.popular || []).map(renderOpenVsxCard)}

                <div className="ext-pagination">
                  <span>Showing top {discoverData.popular?.length || 0} of {browseTotal.toLocaleString()}</span>
                  <button
                    type="button"
                    className="btn-flat btn-secondary btn-xs"
                    disabled={(discoverData.popular?.length || 0) < PAGE_SIZE}
                    onClick={() => {
                      setSort('downloads')
                      setOffset(PAGE_SIZE)
                    }}
                  >
                    Next <ChevronRight size={12} />
                  </button>
                </div>
              </>
            ) : browseResults.length === 0 ? (
              <div className="ext-empty">No matching Open VSX extensions found.</div>
            ) : (
              <>
                <div className="ext-group-label">
                  Open VSX Catalog ({browseTotal.toLocaleString()} results)
                </div>
                {browseResults.map(renderOpenVsxCard)}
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
                  <ExtensionIcon ext={u.installed} isOffline={isOffline} size={32} />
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
        <div className="modal-backdrop" onClick={() => setPendingPermissionPrompt(null)}>
          <div className="modal-card ext-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <h3>Permission Request</h3>
            <p>
              <strong>{pendingPermissionPrompt.extension.displayName}</strong> requests these sandbox permissions:
            </p>
            <ul className="ext-perm-list">
              {pendingPermissionPrompt.extension.permissions.map((perm) => (
                <li key={perm}><code>{perm}</code></li>
              ))}
            </ul>
            <p className="ext-subline">
              Runs inside a network-blocked Web Worker. No server access, cookies, or peer data is exposed.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-flat btn-secondary"
                onClick={() => setPendingPermissionPrompt(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-flat btn-primary"
                onClick={pendingPermissionPrompt.onApprove}
              >
                Install &amp; Grant
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Local File Install Warning */}
      {pendingFileWarning && (
        <div className="modal-backdrop" onClick={() => setPendingFileWarning(null)}>
          <div className="modal-card ext-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <h3><AlertTriangle size={16} /> Review Local Extension File</h3>
            <p>
              Installing <strong>{pendingFileWarning.file.name}</strong> from your disk.
              Data-only `.vsix` themes/snippets never execute code; `.json` manifests run inside a sandboxed worker.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-flat btn-secondary"
                onClick={() => setPendingFileWarning(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-flat btn-primary"
                onClick={pendingFileWarning.onConfirm}
              >
                Continue Install
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}
