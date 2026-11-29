import { Files, Puzzle, ShieldAlert } from 'lucide-react'

export default function ActivityBar({
  activeView = 'explorer', // 'explorer' | 'extensions'
  isSidebarCollapsed = false,
  onSelectView,
  updatesCount = 0,
  recommendedCount = 0,
  safeMode = false
}) {
  const badgeTotal = updatesCount + recommendedCount

  const handleKeyDown = (e, view) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = view === 'explorer' ? 'extensions' : 'explorer'
      onSelectView(next)
    }
  }

  return (
    <nav className="activity-bar" aria-label="Workspace Views">
      <button
        type="button"
        className={`activity-bar-btn ${!isSidebarCollapsed && activeView === 'explorer' ? 'active' : ''}`}
        onClick={() => onSelectView('explorer')}
        onKeyDown={(e) => handleKeyDown(e, 'explorer')}
        aria-label="Explorer"
        aria-pressed={!isSidebarCollapsed && activeView === 'explorer'}
        title="Explorer (Files)"
      >
        <Files size={19} strokeWidth={1.75} />
      </button>

      <button
        type="button"
        className={`activity-bar-btn ${!isSidebarCollapsed && activeView === 'extensions' ? 'active' : ''}`}
        onClick={() => onSelectView('extensions')}
        onKeyDown={(e) => handleKeyDown(e, 'extensions')}
        aria-label="Extensions"
        aria-pressed={!isSidebarCollapsed && activeView === 'extensions'}
        title={safeMode ? 'Extensions (Safe Mode active — all disabled)' : 'Extensions'}
      >
        <Puzzle size={19} strokeWidth={1.75} />
        {safeMode ? (
          <span className="activity-bar-badge warning" aria-label="Safe mode active">
            <ShieldAlert size={9} />
          </span>
        ) : badgeTotal > 0 ? (
          <span className="activity-bar-badge" aria-label={`${badgeTotal} updates or recommendations`}>
            {badgeTotal}
          </span>
        ) : null}
      </button>
    </nav>
  )
}
