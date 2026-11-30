import { Files, Puzzle, ShieldAlert, Sparkles } from 'lucide-react'

export default function ActivityBar({
  activeView = 'explorer', // 'explorer' | 'extensions'
  isSidebarCollapsed = false,
  onSelectView,
  isAiChatOpen = false,
  onToggleAiChat,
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

      {onToggleAiChat && (
        <button
          type="button"
          className={`activity-bar-btn ${isAiChatOpen ? 'active' : ''}`}
          onClick={onToggleAiChat}
          aria-label="OffCode AI Assistant"
          aria-pressed={isAiChatOpen}
          title="OffCode AI Assistant (Claude / OpenAI / Gemini BYOK)"
        >
          <Sparkles size={19} strokeWidth={1.75} />
        </button>
      )}
    </nav>
  )
}
