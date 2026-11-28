#!/usr/bin/env node
/**
 * Smoke test suite for the OffCode isolated runner.
 *
 * Tests every language for:
 *  1. Hello World execution
 *  2. Real installed version matches runtimes/runtimes.lock.json
 *  3. Compile / syntax error handling
 *  4. Infinite loop wall-clock timeout enforcement
 *  5. Output > 1 MB truncation enforcement
 *
 * Can run against a live RUNNER_URL or directly in-process via runner/server.js.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG_PATH,
  detectInstalledVersions,
  executeLanguageCode,
  DEFAULT_MAX_OUTPUT_BYTES
} from '../runner/server.js';
import { parseVersion } from './resolve-versions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_LOCK_PATH = path.join(ROOT_DIR, 'runtimes', 'runtimes.lock.json');

const LANGUAGE_CASES = {
  python: {
    filename: 'main.py',
    hello: 'print("hello-offcode-python")',
    expectedHello: 'hello-offcode-python',
    syntaxError: 'def broken(:\n    pass',
    infiniteLoop: 'while True:\n    pass',
    floodOutput: 'print("A" * 1500000)'
  },
  nodejs: {
    filename: 'main.js',
    hello: 'console.log("hello-offcode-node");',
    expectedHello: 'hello-offcode-node',
    syntaxError: 'const x = (;',
    infiniteLoop: 'while (true) {}',
    floodOutput: 'process.stdout.write("A".repeat(1500000));'
  },
  typescript: {
    filename: 'main.ts',
    hello: 'const msg: string = "hello-offcode-ts"; console.log(msg);',
    expectedHello: 'hello-offcode-ts',
    syntaxError: 'const msg: number = "not-a-number";',
    infiniteLoop: 'while (true) {}',
    floodOutput: 'process.stdout.write("A".repeat(1500000));'
  },
  go: {
    filename: 'main.go',
    hello: 'package main\nimport "fmt"\nfunc main() { fmt.Println("hello-offcode-go") }',
    expectedHello: 'hello-offcode-go',
    syntaxError: 'package main\nfunc main() { fmt.Println( }',
    infiniteLoop: 'package main\nfunc main() { for {} }',
    floodOutput: 'package main\nimport ("fmt"; "strings")\nfunc main() { fmt.Print(strings.Repeat("A", 1500000)) }'
  },
  rust: {
    filename: 'main.rs',
    hello: 'fn main() { println!("hello-offcode-rust"); }',
    expectedHello: 'hello-offcode-rust',
    syntaxError: 'fn main() { let x: i32 = "bad"; }',
    infiniteLoop: 'fn main() { loop {} }',
    floodOutput: 'fn main() { print!("{}", "A".repeat(1500000)); }'
  },
  php: {
    filename: 'main.php',
    hello: '<?php echo "hello-offcode-php\\n"; ?>',
    expectedHello: 'hello-offcode-php',
    syntaxError: '<?php function ( { ?>',
    infiniteLoop: '<?php while (true) {} ?>',
    floodOutput: '<?php echo str_repeat("A", 1500000); ?>'
  },
  ruby: {
    filename: 'main.rb',
    hello: 'puts "hello-offcode-ruby"',
    expectedHello: 'hello-offcode-ruby',
    syntaxError: 'def broken(',
    infiniteLoop: 'loop do end',
    floodOutput: 'print "A" * 1500000'
  },
  java: {
    filename: 'Main.java',
    hello: 'public class Main { public static void main(String[] args) { System.out.println("hello-offcode-java"); } }',
    expectedHello: 'hello-offcode-java',
    syntaxError: 'public class Main { public static void main(String[] args) { broken } }',
    infiniteLoop: 'public class Main { public static void main(String[] args) { while (true) {} } }',
    floodOutput: 'public class Main { public static void main(String[] args) { System.out.print("A".repeat(1500000)); } }'
  },
  c: {
    filename: 'main.c',
    hello: '#include <stdio.h>\nint main(void) { printf("hello-offcode-c\\n"); return 0; }',
    expectedHello: 'hello-offcode-c',
    syntaxError: '#include <stdio.h>\nint main(void) { broken }',
    infiniteLoop: 'int main(void) { while (1) {} return 0; }',
    floodOutput: '#include <stdio.h>\nint main(void) { for (int i = 0; i < 1500000; i++) putchar(\'A\'); return 0; }'
  },
  cpp: {
    filename: 'main.cpp',
    hello: '#include <iostream>\nint main() { std::cout << "hello-offcode-cpp\\n"; return 0; }',
    expectedHello: 'hello-offcode-cpp',
    syntaxError: '#include <iostream>\nint main() { broken }',
    infiniteLoop: 'int main() { while (true) {} return 0; }',
    floodOutput: '#include <iostream>\n#include <string>\nint main() { std::cout << std::string(1500000, \'A\'); return 0; }'
  }
};

function versionMatchesLock(installed, locked) {
  if (!installed || !locked) return false;
  const pi = parseVersion(installed);
  const pl = parseVersion(locked);
  if (!pi || !pl) return installed === locked;
  return pi.core === pl.core;
}

export async function runSmokeTestForLanguage(langId, {
  config,
  lock,
  installedVersions,
  timeoutMs = 2000,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES
}) {
  const testCase = LANGUAGE_CASES[langId];
  const lockEntry = lock?.runtimes?.[langId];
  const installed = installedVersions?.[langId];
  const checks = [];

  if (!testCase) {
    return { id: langId, passed: false, checks: [{ name: 'case', ok: false, error: 'Missing smoke case' }] };
  }
  if (!installed?.available) {
    return { id: langId, passed: false, skipped: false, checks: [{ name: 'installed', ok: false, error: 'Runtime not installed' }] };
  }

  // 1. Version vs runtimes.lock.json
  const versionOk = versionMatchesLock(installed.installedVersion, lockEntry?.version);
  checks.push({
    name: 'version_matches_lock',
    ok: versionOk,
    installed: installed.installedVersion,
    locked: lockEntry?.version || null
  });

  // 2. Hello World
  const helloRes = await executeLanguageCode({
    config,
    language: langId,
    filename: testCase.filename,
    code: testCase.hello,
    timeoutMs: 10000,
    maxOutputBytes,
    installedVersions
  });
  checks.push({
    name: 'hello_world',
    ok: helloRes.ok && helloRes.stdout.includes(testCase.expectedHello),
    exitCode: helloRes.exitCode,
    stdout: helloRes.stdout.trim(),
    stderr: helloRes.stderr.trim()
  });

  // 3. Syntax / Compile error
  const errRes = await executeLanguageCode({
    config,
    language: langId,
    filename: testCase.filename,
    code: testCase.syntaxError,
    timeoutMs: 10000,
    maxOutputBytes,
    installedVersions
  });
  checks.push({
    name: 'syntax_or_compile_error',
    ok: !errRes.ok && errRes.exitCode !== 0,
    exitCode: errRes.exitCode,
    stage: errRes.stage
  });

  // 4. Infinite loop timeout
  const loopRes = await executeLanguageCode({
    config,
    language: langId,
    filename: testCase.filename,
    code: testCase.infiniteLoop,
    timeoutMs,
    maxOutputBytes,
    installedVersions
  });
  checks.push({
    name: 'infinite_loop_timeout',
    ok: loopRes.timedOut === true,
    timedOut: loopRes.timedOut,
    durationMs: loopRes.durationMs
  });

  // 5. Output > 1 MB truncation
  const floodRes = await executeLanguageCode({
    config,
    language: langId,
    filename: testCase.filename,
    code: testCase.floodOutput,
    timeoutMs: 10000,
    maxOutputBytes,
    installedVersions
  });
  const totalOutBytes = Buffer.byteLength(floodRes.stdout || '', 'utf8');
  checks.push({
    name: 'output_limit_truncation',
    ok: floodRes.truncated === true && totalOutBytes <= maxOutputBytes,
    truncated: floodRes.truncated,
    stdoutBytes: totalOutBytes
  });

  return {
    id: langId,
    passed: checks.every((c) => c.ok),
    installedVersion: installed.installedVersion,
    lockedVersion: lockEntry?.version || null,
    checks
  };
}

async function main() {
  const args = process.argv.slice(2);
  const langsArg = args.find((a) => a.startsWith('--languages='))?.split('=')[1];
  const jsonOut = args.includes('--json');
  const skipMissing = args.includes('--skip-missing');

  const config = JSON.parse(fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8'));
  const lock = JSON.parse(fs.readFileSync(DEFAULT_LOCK_PATH, 'utf8'));
  const installedVersions = await detectInstalledVersions(config);

  const requested = langsArg
    ? langsArg.split(',').map((s) => s.trim()).filter(Boolean)
    : config.languages.map((l) => l.id);

  const report = [];
  for (const langId of requested) {
    if (skipMissing && !installedVersions[langId]?.available) {
      report.push({ id: langId, passed: true, skipped: true, reason: 'not installed locally' });
      continue;
    }
    const res = await runSmokeTestForLanguage(langId, {
      config,
      lock,
      installedVersions
    });
    report.push(res);
  }

  const failed = report.filter((r) => !r.passed);
  if (jsonOut) {
    console.log(JSON.stringify({ passed: failed.length === 0, results: report }, null, 2));
  } else {
    for (const r of report) {
      if (r.skipped) {
        console.log(`- [SKIP] ${r.id}: ${r.reason}`);
        continue;
      }
      console.log(`- [${r.passed ? 'PASS' : 'FAIL'}] ${r.id} (installed=${r.installedVersion || 'none'}, lock=${r.lockedVersion || 'none'})`);
      for (const c of r.checks) {
        console.log(`    ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : ' -> ' + JSON.stringify(c)}`);
      }
    }
  }

  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main().catch((err) => {
    console.error('[smoke-test-runner] Fatal:', err);
    process.exit(1);
  });
}
