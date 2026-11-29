import { useEffect } from 'react'
import { X, RefreshCw, CheckCircle2, Clock, AlertTriangle, Cpu } from 'lucide-react'
import { formatCheckedTime } from '../utils/runtimes'

export default function RuntimesPanel({
  isOpen,
  onClose,
  runtimesInfo,
  isLoading,
  onRefresh,
  extensionSummary = null
}) {
  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen, onClose])

  if (!isOpen) return null

  const runtimes = runtimesInfo?.runtimes || []
  const checkedAt = formatCheckedTime(runtimesInfo?.checkedAt)

  return (
    <div
      className="modal-overlay runtimes-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="runtimes-modal-title"
    >
      <div className="modal-content runtimes-modal">
        <div className="runtimes-modal-header">
          <div className="runtimes-title-wrap">
            <Cpu size={16} />
            <h2 id="runtimes-modal-title">Language Runtimes &amp; Versions</h2>
          </div>
          <div className="runtimes-header-actions">
            <button
              type="button"
              className="btn-flat btn-secondary btn-xs"
              onClick={onRefresh}
              disabled={isLoading}
              title="Re-check official upstream versions"
            >
              <RefreshCw size={12} className={isLoading ? 'spin-icon' : ''} />
              <span>{isLoading ? 'Checking...' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              className="btn-icon-subtle"
              onClick={onClose}
              aria-label="Close Runtimes panel"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="runtimes-meta-bar">
          <span>
            Last checked: <strong>{checkedAt}</strong>
          </span>
          <span className={`runtimes-runner-chip ${runtimesInfo?.runnerHealthy ? 'online' : 'offline'}`}>
            {runtimesInfo?.runnerHealthy
              ? 'Remote Runner: Connected'
              : runtimesInfo?.runnerConfigured
              ? 'Remote Runner: Offline (Browser Python/JS/HTML active)'
              : 'Remote Runner: Not attached (Browser Python/JS/HTML active)'}
          </span>
        </div>

        <div className="runtimes-table-wrap">
          {runtimes.length === 0 ? (
            <div className="runtimes-empty">
              {isLoading
                ? 'Loading runtime version info...'
                : 'Runtime metadata unavailable while offline.'}
            </div>
          ) : (
            <table className="runtimes-table">
              <thead>
                <tr>
                  <th>Language</th>
                  <th>Installed</th>
                  <th>Latest Stable</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {runtimes.map((rt) => {
                  const isNumericInstalled = Boolean(rt.installedVersion && /^\d/.test(rt.installedVersion))
                  const modeLabel =
                    rt.executionMode === 'offline-wasm'
                      ? 'Offline WASM'
                      : rt.executionMode === 'offline-worker'
                      ? 'Browser Worker'
                      : rt.executionMode === 'remote'
                      ? 'Docker Runner'
                      : 'Remote Runner'

                  let statusNode
                  if (rt.available && isNumericInstalled && rt.upToDate) {
                    statusNode = (
                      <span className="runtime-badge runtime-badge-latest">
                        <CheckCircle2 size={11} /> Latest
                      </span>
                    )
                  } else if (rt.available && isNumericInstalled && !rt.upToDate) {
                    statusNode = (
                      <span className="runtime-badge runtime-badge-scheduled">
                        <Clock size={11} /> Update scheduled
                      </span>
                    )
                  } else if (rt.available) {
                    statusNode = (
                      <span className="runtime-badge runtime-badge-offline-ok">
                        <CheckCircle2 size={11} /> Browser ready
                      </span>
                    )
                  } else {
                    statusNode = (
                      <span className="runtime-badge runtime-badge-unavailable">
                        <AlertTriangle size={11} /> Runner needed
                      </span>
                    )
                  }

                  return (
                    <tr key={rt.id}>
                      <td>
                        <div className="runtime-lang-name">{rt.name}</div>
                        <div className="runtime-lang-sub">
                          {(rt.extensions || []).map((e) => `.${e}`).join(', ')} · {modeLabel}
                        </div>
                      </td>
                      <td className="runtime-ver-cell">
                        {rt.installedVersion ? (
                          <code>{rt.installedVersion}</code>
                        ) : (
                          <span className="runtime-ver-none">—</span>
                        )}
                      </td>
                      <td className="runtime-ver-cell">
                        {rt.latestVersion ? (
                          <code>{rt.latestVersion}</code>
                        ) : (
                          <span className="runtime-ver-none">—</span>
                        )}
                      </td>
                      <td>{statusNode}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
        {extensionSummary && (
          <div className="runtimes-meta-bar" style={{ borderTop: '1px solid var(--border-color)', borderBottom: 'none' }}>
            <span>
              Extensions: <strong>{extensionSummary.enabledCount}</strong> active / {extensionSummary.installedCount} installed
              {extensionSummary.activeThemeLabel ? ` · Theme: ${extensionSummary.activeThemeLabel}` : ''}
            </span>
            <span className={`runtimes-runner-chip ${extensionSummary.safeMode ? 'offline' : 'online'}`}>
              {extensionSummary.safeMode ? 'Safe Mode: ON' : 'Extensions: Active'}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
