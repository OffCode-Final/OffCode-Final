/**
 * Client-side runtime metadata & badge formatting helpers.
 * All versions come dynamically from /api/runtimes (backed by runtimes.lock.json and official resolvers).
 */

import { getFileExtension } from './helpers.js'

const EXT_TO_RUNTIME_ID = {
  py: 'python',
  js: 'nodejs',
  jsx: 'nodejs',
  mjs: 'nodejs',
  ts: 'typescript',
  tsx: 'typescript',
  go: 'go',
  rs: 'rust',
  php: 'php',
  rb: 'ruby',
  java: 'java',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp'
}

export const RUNNABLE_EXTENSIONS = [
  'py',
  'js',
  'jsx',
  'mjs',
  'ts',
  'tsx',
  'html',
  'htm',
  'c',
  'cpp',
  'cc',
  'cxx',
  'java',
  'go',
  'rs',
  'php',
  'rb'
]

export function getRuntimeIdForFile(filename) {
  const ext = getFileExtension(filename)
  return EXT_TO_RUNTIME_ID[ext] || null
}

export function isRunnableFile(filename) {
  const ext = getFileExtension(filename)
  return RUNNABLE_EXTENSIONS.includes(ext)
}

export function formatCheckedTime(isoString) {
  if (!isoString) return 'Not checked yet'
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return 'Not checked yet'
  return date.toLocaleString()
}

export function getRuntimeBadgeModel(activeFile, runtimesInfo) {
  const runtimeId = getRuntimeIdForFile(activeFile)
  if (!runtimeId || !runtimesInfo || !Array.isArray(runtimesInfo.runtimes)) {
    return null
  }

  const runtime = runtimesInfo.runtimes.find((r) => r.id === runtimeId)
  if (!runtime) return null

  const shortName = runtime.id === 'nodejs'
    ? 'JS'
    : runtime.id === 'c'
    ? 'C'
    : runtime.id === 'cpp'
    ? 'C++'
    : runtime.name

  const hasSemverInstalled = Boolean(runtime.installedVersion && /^\d/.test(runtime.installedVersion))

  if (hasSemverInstalled) {
    const isLatest = Boolean(runtime.upToDate)
    return {
      id: runtime.id,
      name: runtime.name,
      label: `${shortName} ${runtime.installedVersion}`,
      badgeText: isLatest ? 'Latest' : 'Update scheduled',
      badgeVariant: isLatest ? 'latest' : 'scheduled',
      available: Boolean(runtime.available),
      title: isLatest
        ? `${runtime.name} ${runtime.installedVersion} (Latest stable)`
        : `${runtime.name} ${runtime.installedVersion} installed · Latest stable: ${runtime.latestVersion || 'unknown'} (Update scheduled)`
    }
  }

  if (runtime.available && runtime.installedVersion) {
    return {
      id: runtime.id,
      name: runtime.name,
      label: `${shortName} (${runtime.installedVersion})`,
      badgeText: 'Offline',
      badgeVariant: 'offline-ok',
      available: true,
      title: `${runtime.name} runs offline via ${runtime.installedVersion}. Remote Node.js target: ${runtime.latestVersion || 'checking...'}`
    }
  }

  return {
    id: runtime.id,
    name: runtime.name,
    label: runtime.latestVersion ? `${shortName} ${runtime.latestVersion}` : shortName,
    badgeText: 'Runner needed',
    badgeVariant: 'unavailable',
    available: false,
    title: `${runtime.name} requires the remote runner service (target latest: ${runtime.latestVersion || 'unknown'}). Click to inspect runtimes.`
  }
}
