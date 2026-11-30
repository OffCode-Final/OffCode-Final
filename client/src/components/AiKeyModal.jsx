import { useState, useEffect, useRef } from 'react'
import { Key, X, ExternalLink, Lock, Unlock, ShieldAlert, RefreshCw, Trash2, Eye, EyeOff } from 'lucide-react'
import { PROVIDER_CATALOG, fetchProviderModels } from '../ai/byokClient'
import { DEFAULT_MODELS } from '../ai/keyVault'

const PROVIDER_ORDER = ['anthropic', 'openai', 'gemini']

export default function AiKeyModal({
  isOpen,
  onClose,
  onSaveKey,
  initialKey = '',
  vaultState = null,
  onSaveVault,
  onUnlockVault,
  onClearVault
}) {
  const [activeTab, setActiveTab] = useState('anthropic')
  const [keys, setKeys] = useState({ anthropic: '', openai: '', gemini: '' })
  const [models, setModels] = useState({ ...DEFAULT_MODELS })
  const [passphrase, setPassphrase] = useState('')
  const [unlockInput, setUnlockInput] = useState('')
  const [unlockError, setUnlockError] = useState('')
  const [showKeyText, setShowKeyText] = useState(false)
  const [fetchedModels, setFetchedModels] = useState({})
  const [loadingModels, setLoadingModels] = useState(false)
  const [modelError, setModelError] = useState('')
  const [saving, setSaving] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => {
    if (!isOpen) return
    const vData = vaultState?.data || {}
    setActiveTab(vData.activeProvider || 'anthropic')
    setKeys({
      anthropic: vData.keys?.anthropic || '',
      openai: vData.keys?.openai || '',
      gemini: vData.keys?.gemini || initialKey || ''
    })
    setModels({ ...DEFAULT_MODELS, ...(vData.models || {}) })
    setPassphrase('')
    setUnlockInput('')
    setUnlockError('')
    setModelError('')
    setTimeout(() => inputRef.current?.focus(), 50)
  }, [isOpen, initialKey, vaultState])

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  if (!isOpen) return null

  const currentInfo = PROVIDER_CATALOG[activeTab] || PROVIDER_CATALOG.anthropic
  const currentKeyVal = keys[activeTab] || ''
  const availableModels = Array.from(
    new Set([
      ...(fetchedModels[activeTab] || []),
      ...(currentInfo.presetModels || []),
      models[activeTab] || ''
    ].filter(Boolean))
  )

  const handleFetchModels = async () => {
    if (!currentKeyVal.trim()) {
      setModelError(`Enter your ${currentInfo.label} key first.`)
      return
    }
    setLoadingModels(true)
    setModelError('')
    try {
      const list = await fetchProviderModels(activeTab, currentKeyVal)
      if (list.length > 0) {
        setFetchedModels((prev) => ({ ...prev, [activeTab]: list }))
      } else {
        setModelError('No models returned for this key; preset list kept.')
      }
    } catch (err) {
      setModelError(err?.message || 'Failed to load models')
    } finally {
      setLoadingModels(false)
    }
  }

  const handleUnlock = async (e) => {
    e.preventDefault()
    if (!unlockInput.trim() || !onUnlockVault) return
    setUnlockError('')
    try {
      const unlocked = await onUnlockVault(unlockInput.trim())
      setKeys({
        anthropic: unlocked.keys?.anthropic || '',
        openai: unlocked.keys?.openai || '',
        gemini: unlocked.keys?.gemini || ''
      })
      setModels({ ...DEFAULT_MODELS, ...(unlocked.models || {}) })
      setPassphrase(unlockInput.trim())
      setUnlockInput('')
    } catch (err) {
      setUnlockError(err?.message || 'Failed to unlock')
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      if (onSaveVault) {
        await onSaveVault({
          keys,
          activeProvider: activeTab,
          models,
          passphrase
        })
      } else if (onSaveKey) {
        onSaveKey((keys[activeTab] || keys.gemini || '').trim())
      }
      onClose()
    } finally {
      setSaving(false)
    }
  }

  const handleClear = async () => {
    if (onClearVault) await onClearVault()
    setKeys({ anthropic: '', openai: '', gemini: '' })
    setPassphrase('')
    onClose()
  }

  const isLocked = Boolean(vaultState?.isEncrypted && vaultState?.isLocked)

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card ai-key-modal-card" style={{ maxWidth: '500px', width: '94%' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Key size={16} style={{ color: 'var(--accent-primary)' }} />
            <h3 className="modal-title">OffCode AI Assistant Keys (Browser-Only)</h3>
          </div>
          <button type="button" className="btn-icon-bar" onClick={onClose} title="Cancel" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="ai-disclaimer-banner" role="note">
          OffCode AI Assistant is not the official Claude Code or Codex extension.
        </div>

        {isLocked ? (
          <form onSubmit={handleUnlock} className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div className="ai-security-warning">
              <Lock size={14} />
              <span>Your stored API keys are encrypted in this browser&apos;s IndexedDB. Enter your passphrase to unlock them for this session.</span>
            </div>
            <input
              type="password"
              className="modal-input"
              value={unlockInput}
              onChange={(e) => setUnlockInput(e.target.value)}
              placeholder="Enter vault passphrase..."
              aria-label="Vault passphrase"
              required
            />
            {unlockError && <div className="ai-inline-error">{unlockError}</div>}
            <div className="modal-footer" style={{ display: 'flex', justifyContent: 'space-between', marginTop: '8px' }}>
              <button type="button" className="btn-flat btn-danger" onClick={handleClear}>
                <Trash2 size={13} /> Clear Stored Vault
              </button>
              <button type="submit" className="btn-flat btn-primary">
                <Unlock size={13} /> Unlock Keys
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleSubmit}>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div className="ai-security-warning">
                <ShieldAlert size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  <strong>Key safety:</strong> Keys stay strictly inside this browser (IndexedDB, optionally encrypted with AES-GCM) and are sent directly to your chosen provider. They are never sent to OffCode servers, never synced to collaborators, and never logged. Clear them on shared devices.
                </span>
              </div>

              <div className="ai-provider-tabs" role="tablist" aria-label="AI Provider">
                {PROVIDER_ORDER.map((pid) => {
                  const p = PROVIDER_CATALOG[pid]
                  const configured = Boolean(keys[pid]?.trim())
                  return (
                    <button
                      key={pid}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === pid}
                      className={`ai-provider-tab ${activeTab === pid ? 'active' : ''}`}
                      onClick={() => {
                        setActiveTab(pid)
                        setModelError('')
                      }}
                    >
                      <span>{p.label.split(' ')[0]}</span>
                      {configured && <span className="ai-provider-dot" title="Key saved" />}
                    </button>
                  )
                })}
              </div>

              <div>
                <label className="ai-field-label" htmlFor="byok-api-key">
                  {currentInfo.label} API Key
                </label>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input
                    id="byok-api-key"
                    ref={inputRef}
                    type={showKeyText ? 'text' : 'password'}
                    className="modal-input"
                    value={currentKeyVal}
                    onChange={(e) => setKeys((prev) => ({ ...prev, [activeTab]: e.target.value }))}
                    placeholder={currentInfo.keyPlaceholder}
                    autoComplete="off"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn-flat btn-secondary"
                    onClick={() => setShowKeyText((v) => !v)}
                    aria-label={showKeyText ? 'Hide API key' : 'Show API key'}
                    title={showKeyText ? 'Hide key' : 'Reveal key'}
                  >
                    {showKeyText ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
                <p className="ai-field-help">{currentInfo.corsNote}</p>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <label className="ai-field-label" htmlFor="byok-model-select" style={{ marginBottom: 0 }}>
                    Model ID
                  </label>
                  <button
                    type="button"
                    className="btn-flat btn-secondary btn-xs"
                    disabled={loadingModels || !currentKeyVal.trim()}
                    onClick={handleFetchModels}
                  >
                    <RefreshCw size={11} className={loadingModels ? 'spin-icon' : ''} />
                    <span>Load live models</span>
                  </button>
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <select
                    id="byok-model-select"
                    className="modal-input"
                    value={availableModels.includes(models[activeTab]) ? models[activeTab] : '__custom__'}
                    onChange={(e) => {
                      if (e.target.value !== '__custom__') {
                        setModels((prev) => ({ ...prev, [activeTab]: e.target.value }))
                      }
                    }}
                    style={{ flex: 1 }}
                  >
                    {availableModels.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                    <option value="__custom__">Custom model ID...</option>
                  </select>
                  <input
                    type="text"
                    className="modal-input"
                    value={models[activeTab] || ''}
                    onChange={(e) => setModels((prev) => ({ ...prev, [activeTab]: e.target.value }))}
                    placeholder="Or type custom model ID"
                    aria-label="Custom model identifier"
                    style={{ flex: 1 }}
                  />
                </div>
                {modelError && <div className="ai-inline-error" style={{ marginTop: 4 }}>{modelError}</div>}
              </div>

              <div>
                <label className="ai-field-label" htmlFor="byok-passphrase">
                  Optional Passphrase Encryption (AES-GCM 256 in IndexedDB)
                </label>
                <input
                  id="byok-passphrase"
                  type="password"
                  className="modal-input"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Leave blank for browser-local storage, or enter passphrase to encrypt"
                  autoComplete="new-password"
                  style={{ width: '100%', boxSizing: 'border-box' }}
                />
              </div>

              <a
                href={currentInfo.docsUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  color: 'var(--accent-link)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '11.5px',
                  textDecoration: 'none'
                }}
              >
                <span>Create or manage your {currentInfo.label} key</span>
                <ExternalLink size={11} />
              </a>
            </div>

            <div className="modal-footer" style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', marginTop: '16px' }}>
              <button type="button" className="btn-flat btn-secondary" onClick={handleClear} title="Remove saved keys from IndexedDB">
                <Trash2 size={13} /> Clear keys
              </button>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" className="btn-flat btn-secondary" onClick={onClose}>
                  Cancel
                </button>
                <button type="submit" className="btn-flat btn-primary" disabled={saving}>
                  {saving ? 'Saving...' : 'Save locally'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
