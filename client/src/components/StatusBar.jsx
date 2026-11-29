import { Wifi, WifiOff, Users, Code, Crown, Cpu } from 'lucide-react'

export default function StatusBar({
  status,
  onToggleOnline,
  usersCount,
  activeLanguage,
  cursorPos,
  isHost,
  mode,
  theme,
  onToggleTheme,
  aiInlineStatus = null,
  runtimeBadge,
  onOpenRuntimes,
  extensionStatusItems = [],
  vimModeActive = false
}) {
  const getStatusColor = () => {
    switch (status) {
      case 'online':
        return 'var(--color-success)'
      case 'connecting':
        return 'var(--color-warning)'
      case 'offline':
      default:
        return 'var(--color-danger)'
    }
  }

  const getStatusText = () => {
    switch (status) {
      case 'online':
        return 'Online'
      case 'connecting':
        return 'Connecting…'
      case 'offline':
      default:
        return 'Offline'
    }
  }

  return (
    <footer className="status-bar">
      <div className={`status-bar-left ${status === 'offline' ? 'offline' : ''}`}>
        <button
          type="button"
          className="status-bar-item status-bar-btn"
          onClick={onToggleOnline}
          title={status === 'offline' ? 'Click to connect and sync' : 'Click to go offline'}
        >
          <span
            className={`status-indicator-dot ${status === 'connecting' ? 'pulse' : ''}`}
            style={{ backgroundColor: getStatusColor() }}
          />
          {status === 'offline' ? (
            <WifiOff size={12} className="status-icon" />
          ) : (
            <Wifi size={12} className="status-icon" />
          )}
          <span>{getStatusText()}</span>
        </button>

        {isHost && (
          <span className="status-bar-item status-bar-host-badge" title="You are the room host">
            <Crown size={11} className="status-icon" />
            <span>Host</span>
          </span>
        )}

        <span className="status-bar-item" title="Collaboration Mode">
          <span>Mode: {mode === 'review' ? 'Review' : 'Live'}</span>
        </span>
      </div>

      <div className="status-bar-right">
        {vimModeActive && (
          <span className="status-bar-item status-ai-chip" title="Vim Normal mode active (press i for Insert, Alt+V to toggle)">
            <span>VIM: NORMAL</span>
          </span>
        )}
        {extensionStatusItems.map((item) => (
          <span key={item.extensionId} className="status-bar-item" title={`Extension: ${item.extensionId}`}>
            <span>{item.text}</span>
          </span>
        ))}
        {aiInlineStatus === 'suggesting' && (
          <span className="status-bar-item status-ai-chip" title="Fetching AI inline suggestion">
            <span>AI suggesting...</span>
          </span>
        )}
        {aiInlineStatus === 'active' && (
          <span
            className="status-bar-item status-ai-chip status-ai-hint"
            title="Tab: Accept full | Ctrl+Right: Accept word | Ctrl+Shift+Right: Accept line | Alt+]: Next option | Esc: Hide"
          >
            <span>Tab accept · Ctrl+→ word · Alt+] next</span>
          </span>
        )}
        {aiInlineStatus === 'paused' && (
          <span className="status-bar-item status-ai-chip status-ai-paused" title="Rate limited (429) — paused for 30s">
            <span>AI paused</span>
          </span>
        )}
        {aiInlineStatus === 'no-key' && (
          <span className="status-bar-item status-ai-chip status-ai-paused" title="Add your Gemini or Groq API key in AI Assistant to enable AI inline suggestions">
            <span>AI: set key</span>
          </span>
        )}

        {cursorPos && (
          <span className="status-bar-item" title="Cursor position">
            <span>Ln {cursorPos.line}, Col {cursorPos.col}</span>
          </span>
        )}

        {activeLanguage && (
          <span className="status-bar-item" title="Language mode">
            <Code size={12} className="status-icon" />
            <span>{activeLanguage}</span>
          </span>
        )}

        {onOpenRuntimes && (
          <button
            type="button"
            className="status-bar-item status-bar-btn"
            onClick={onOpenRuntimes}
            title={runtimeBadge ? runtimeBadge.title : 'Open Runtimes & Versions panel'}
          >
            <Cpu size={12} className="status-icon" />
            <span>{runtimeBadge ? `${runtimeBadge.label} (${runtimeBadge.badgeText})` : 'Runtimes'}</span>
          </button>
        )}

        <span className="status-bar-item" title="Collaborators currently connected">
          <Users size={12} className="status-icon" />
          <span>{usersCount} {usersCount === 1 ? 'collaborator' : 'collaborators'}</span>
        </span>

        {theme && (
          <button
            type="button"
            className="status-bar-item status-bar-btn"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Theme: Dark (click to switch)' : 'Theme: Light (click to switch)'}
          >
            <span>{theme === 'dark' ? 'Dark' : 'Light'}</span>
          </button>
        )}
      </div>
    </footer>
  )
}
