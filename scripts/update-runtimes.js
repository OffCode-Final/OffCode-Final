#!/usr/bin/env node
/**
 * Auto-update orchestration logic for OffCode runtimes.
 *
 * Used by .github/workflows/update-runtimes.yml and tested in dry-run tests:
 *  - Compares candidate lock vs previous lock
 *  - Applies smoke-test results: keeps working previous version for any failed language
 *  - Generates clean commit message like "chore(runtimes): python 3.14.2 -> 3.15.2"
 *  - Generates Markdown summary for GitHub Actions Summary & Issue body
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG_PATH,
  DEFAULT_LOCK_PATH,
  loadJsonIfExists,
  resolveAllRuntimes
} from './resolve-versions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function formatUpdateCommitMessage(updates) {
  if (!updates || updates.length === 0) {
    return 'chore(runtimes): refresh metadata';
  }
  if (updates.length <= 3) {
    const parts = updates.map((u) => `${u.id} ${u.from || 'none'} -> ${u.to}`);
    return `chore(runtimes): ${parts.join(', ')}`;
  }
  const firstTwo = updates.slice(0, 2).map((u) => `${u.id} ${u.from || 'none'} -> ${u.to}`).join(', ');
  return `chore(runtimes): ${firstTwo} (+${updates.length - 2} more)`;
}

/**
 * Merges candidate lock with previous lock based on smoke test results.
 * Any language whose smoke test failed is rolled back to its previous working lock entry.
 */
export function reconcileLockWithSmokeResults({
  previousLock,
  candidateLock,
  smokeReport
}) {
  const prevRuntimes = previousLock?.runtimes || {};
  const candRuntimes = candidateLock?.runtimes || {};
  const smokeMap = new Map((smokeReport?.results || []).map((r) => [r.id, r]));

  const finalRuntimes = {};
  const acceptedUpdates = [];
  const rejectedUpdates = [];

  for (const [id, candEntry] of Object.entries(candRuntimes)) {
    const prevEntry = prevRuntimes[id] || null;
    const smoke = smokeMap.get(id);
    const versionChanged = !prevEntry || prevEntry.version !== candEntry.version;

    if (smoke && !smoke.passed) {
      // Keep previous working version if available
      finalRuntimes[id] = prevEntry ? { ...prevEntry } : { ...candEntry };
      rejectedUpdates.push({
        id,
        attempted: candEntry.version,
        kept: prevEntry?.version || null,
        checks: smoke.checks || []
      });
    } else {
      finalRuntimes[id] = { ...candEntry };
      if (versionChanged && candEntry.version) {
        acceptedUpdates.push({
          id,
          from: prevEntry?.version || null,
          to: candEntry.version,
          source: candEntry.source
        });
      }
    }
  }

  return {
    finalLock: {
      schemaVersion: candidateLock?.schemaVersion || 1,
      generatedAt: candidateLock?.generatedAt || new Date().toISOString(),
      runtimes: finalRuntimes
    },
    acceptedUpdates,
    rejectedUpdates,
    shouldDeploy: acceptedUpdates.length > 0 && rejectedUpdates.length === 0,
    partialDeploy: acceptedUpdates.length > 0 && rejectedUpdates.length > 0
  };
}

export function formatMarkdownSummary({ acceptedUpdates, rejectedUpdates, resolverFailures = [] }) {
  const lines = ['## OffCode Runtime Auto-Update Report', ''];

  if (acceptedUpdates.length > 0) {
    lines.push('### Updated Runtimes (Smoke Tests Passed)');
    for (const u of acceptedUpdates) {
      lines.push(`- **${u.id}**: \`${u.from || 'none'}\` -> \`${u.to}\` ([source](${u.source || '#'}))`);
    }
    lines.push('');
  } else {
    lines.push('No runtime updates were applied.', '');
  }

  if (rejectedUpdates.length > 0) {
    lines.push('### Failed Updates (Rolled Back to Previous Working Version)');
    for (const r of rejectedUpdates) {
      const failedChecks = (r.checks || [])
        .filter((c) => !c.ok)
        .map((c) => `${c.name}: ${JSON.stringify(c)}`)
        .join('; ');
      lines.push(`- **${r.id}**: attempted \`${r.attempted}\`, kept \`${r.kept || 'none'}\` — ${failedChecks || 'smoke test failed'}`);
    }
    lines.push('');
  }

  if (resolverFailures.length > 0) {
    lines.push('### Upstream Resolver Warnings');
    for (const f of resolverFailures) {
      lines.push(`- **${f.id}**: ${f.error}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export async function runUpdateDryRun({
  configPath = DEFAULT_CONFIG_PATH,
  lockPath = DEFAULT_LOCK_PATH,
  fixtureFetch = null,
  simulateSmokeReport = null,
  writeLock = false
} = {}) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const previousLock = loadJsonIfExists(lockPath, { schemaVersion: 1, runtimes: {} });

  const resolved = await resolveAllRuntimes({
    config,
    previousLock,
    ...(fixtureFetch ? { fetchImpl: fixtureFetch } : {})
  });

  if (resolved.updates.length === 0) {
    return {
      hasUpdates: false,
      updates: [],
      failures: resolved.failures,
      previousLock,
      candidateLock: resolved.lock
    };
  }

  if (writeLock && !simulateSmokeReport) {
    fs.writeFileSync(lockPath, JSON.stringify(resolved.lock, null, 2) + '\n', 'utf8');
  }

  if (simulateSmokeReport) {
    const reconciled = reconcileLockWithSmokeResults({
      previousLock,
      candidateLock: resolved.lock,
      smokeReport: simulateSmokeReport
    });
    if (writeLock && (reconciled.shouldDeploy || reconciled.partialDeploy)) {
      fs.writeFileSync(lockPath, JSON.stringify(reconciled.finalLock, null, 2) + '\n', 'utf8');
    }
    return {
      hasUpdates: true,
      ...reconciled,
      commitMessage: formatUpdateCommitMessage(reconciled.acceptedUpdates),
      summary: formatMarkdownSummary({
        acceptedUpdates: reconciled.acceptedUpdates,
        rejectedUpdates: reconciled.rejectedUpdates,
        resolverFailures: resolved.failures
      }),
      failures: resolved.failures
    };
  }

  return {
    hasUpdates: true,
    updates: resolved.updates,
    failures: resolved.failures,
    previousLock,
    candidateLock: resolved.lock,
    commitMessage: formatUpdateCommitMessage(resolved.updates)
  };
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.find((a) => a.startsWith('--mode='))?.split('=')[1] || 'plan';
  const lockPath = args.find((a) => a.startsWith('--lock='))?.split('=')[1] || DEFAULT_LOCK_PATH;
  const prevLockPath = args.find((a) => a.startsWith('--prev-lock='))?.split('=')[1];
  const smokePath = args.find((a) => a.startsWith('--smoke='))?.split('=')[1];
  const summaryPath = args.find((a) => a.startsWith('--summary='))?.split('=')[1];

  if (mode === 'plan') {
    const out = await runUpdateDryRun({ lockPath, writeLock: args.includes('--write') });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (mode === 'reconcile') {
    const previousLock = loadJsonIfExists(prevLockPath || lockPath, { schemaVersion: 1, runtimes: {} });
    const candidateLock = loadJsonIfExists(lockPath, { schemaVersion: 1, runtimes: {} });
    const smokeReport = loadJsonIfExists(smokePath, { results: [] });

    const reconciled = reconcileLockWithSmokeResults({
      previousLock,
      candidateLock,
      smokeReport
    });

    if (args.includes('--write')) {
      fs.writeFileSync(lockPath, JSON.stringify(reconciled.finalLock, null, 2) + '\n', 'utf8');
    }

    const summary = formatMarkdownSummary({
      acceptedUpdates: reconciled.acceptedUpdates,
      rejectedUpdates: reconciled.rejectedUpdates
    });
    if (summaryPath) {
      fs.writeFileSync(summaryPath, summary + '\n', 'utf8');
    }

    console.log(JSON.stringify({
      ...reconciled,
      commitMessage: formatUpdateCommitMessage(reconciled.acceptedUpdates),
      summary
    }, null, 2));
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main().catch((err) => {
    console.error('[update-runtimes] Fatal:', err);
    process.exit(1);
  });
}
