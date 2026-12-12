// Explicit opt-in only: this exercises both native logins and consumes provider usage.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODEX_MODEL_ALIASES } from '../js/gateway/codex-capabilities.js';
import { inspectDelegation } from './hosted-delegation-evidence.mjs';

const cli = fileURLToPath(new URL('../js/cli/claude-workflow.js', import.meta.url));
const efforts = ['low', 'medium'];
const bufferLimit = 4 * 1024 * 1024;
const timeout = 180_000;

function environment(trace, effort) {
  // Don't inherit API keys, provider routing, managed gateway overlays, plugins
  // or unrelated env files. Native login stores stay outside the workspace.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SystemRoot|ComSpec|USER|LOGNAME|LANG|LC_ALL|TMPDIR|TEMP|TMP|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|CLAUDE_CONFIG_DIR)$/iu.test(key)));
  env.NO_PROXY = [env.NO_PROXY, env.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  return Object.assign(env, {
    HOME: os.homedir(), USERPROFILE: os.homedir(), no_proxy: env.NO_PROXY,
    CLAUDE_WORKFLOW_SKIP_USER_ENV: '1',
    CODEX_HOME: path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex')),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '0',
    ULTRATHINK_GATEWAY_MAIN_MODEL_ID: 'claude-opus-5-5', ULTRATHINK_GATEWAY_MAIN_PROVIDER: 'anthropic',
    ULTRATHINK_GATEWAY_CODEX_MODEL: CODEX_MODEL_ALIASES.astra,
    ULTRATHINK_GATEWAY_SUBAGENT_UPSTREAM_MODEL: CODEX_MODEL_ALIASES.astra,
    ULTRATHINK_GATEWAY_CODEX_REASONING_EFFORT: effort, ULTRATHINK_GATEWAY_SUBAGENT_REASONING_EFFORT: effort,
    ULTRATHINK_GATEWAY_TRACE_DIR: trace, ULTRATHINK_GATEWAY_REQUEST_TIMEOUT_MS: '90000',
  });
}

function launchWorkflow({ args, cwd, env, signal }) {
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32';
    const child = spawn(process.execPath, args, { cwd, env, detached: group, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = [];
    let bytes = 0, stopped = '', force;
    function stop(reason) {
      if (stopped) return;
      stopped = reason;
      // The launcher owns the gateway and its separate app-server process.
      // Give its signal handler time to close them before forcing the CLI group.
      child.kill('SIGTERM');
      force = setTimeout(() => {
        try { if (group && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') child.kill('SIGKILL'); }
      }, 10_000);
      force.unref();
    }
    const cancel = () => stop('cancelled');
    const timer = setTimeout(() => stop('timeout'), timeout);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    for (const [stream, chunks] of [[child.stdout, out], [child.stderr, err]]) {
      stream.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > bufferLimit) stop('output-limit');
        else chunks.push(chunk);
      });
    }
    child.on('error', reject);
    child.once('close', code => {
      clearTimeout(timer); clearTimeout(force); signal?.removeEventListener('abort', cancel);
      resolve({ code, stopped, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() });
    });
  });
}

function jsonLines(text) {
  return text.split(/\r?\n/u).filter(line => line.trim()).map(line => JSON.parse(line));
}

function failureReason(text) {
  if (/ENOSPC|No space left on device/iu.test(text)) return 'disk-full';
  if (/not logged in|not authenticated|unauthorized|invalid.*(?:credential|bearer)|\b401\b/iu.test(text)) return 'authentication';
  if (/rate.limit|quota|usage limit|\b429\b/iu.test(text)) return 'quota';
  if (/budget|error_max_turns/iu.test(text)) return 'run-limit';
  if (/not have access|not available|not supported|forbidden|\b403\b/iu.test(text)) return 'model-or-permission-unavailable';
  return 'incomplete-evidence';
}

export async function runHostedDelegation(effort, { launch = launchWorkflow, signal } = {}) {
  if (!efforts.includes(effort)) throw new Error('Select low or medium effort');
  if (signal?.aborted) return { effort, ok: false, reason: 'cancelled', checks: {} };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-hosted-delegation-'));
  try {
    const root = await fs.realpath(dir);
    const [cwd, home, trace] = ['workspace', 'home', 'trace'].map(name => path.join(root, name));
    await Promise.all([cwd, home, trace].map(sub => fs.mkdir(sub, { mode: 0o700 })));
    const nonce = randomUUID();
    const original = Array.from({ length: 12_000 }, (_, i) => i === 11989 ? 'PENDING:' + nonce : 'line ' + (i + 1)).join('\n') + '\n';
    const file = path.join(cwd, 'large.txt');
    await fs.writeFile(file, original, { mode: 0o600, flag: 'wx' });
    const task = 'In ' + file + ', Read only the last 20 lines (offset 11981, limit 20). ' +
      'Use Edit once to replace PENDING: with VERIFIED: on the marker line, preserving its UUID and every other byte. ' +
      'Return the UUID you actually read after the edit succeeds.';
    const args = [cli, '--no-yolo', '--', '--restricted', '--safe-mode', '--permission-mode', 'dontAsk',
      '--permission-prompts', 'none', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      '--print', '--verbose', '--output-format', 'stream-json', '--forward-subagent-text', '--no-session-persistence',
      '--disable-slash-commands', '--tools', 'Agent,Read,Edit', '--allowedTools', 'Agent,Read,Edit',
      '--max-turns', '4', '--max-budget-usd', '3',
      '--effort', 'high', '--system-prompt',
      'You coordinate one synchronous general-purpose Agent. Delegate exactly once; do not access files yourself. ' +
      'After the Agent finishes, reply with only its UUID. Do not guess.',
      'Delegate this task to the built-in general-purpose Agent in the foreground now: ' + task];
    const started = Date.now();
    const child = await launch({ file, cwd, home, nonce, env: environment(trace, effort), args, signal });
    const elapsedMs = Date.now() - started;
    const stopped = child.stopped || (child.timedOut ? 'timeout' : '');
    if (stopped) return { effort, ok: false, reason: stopped, elapsedMs, checks: {} };
    let stream = [], events = [];
    try {
      stream = jsonLines(child.stdout);
      const log = path.join(trace, 'gateway-trace.jsonl');
      if ((await fs.stat(log)).size > bufferLimit) return { effort, ok: false, reason: 'trace-limit', elapsedMs, checks: {} };
      events = jsonLines(await fs.readFile(log, 'utf8'));
    } catch {
      return { effort, ok: false, reason: failureReason(child.stderr + '\n' + child.stdout), elapsedMs, checks: {} };
    }
    // Do not follow a replacement symlink or read an unbounded rewritten file.
    const stat = await fs.lstat(file).catch(() => null);
    const actual = stat?.isFile() && stat.size <= 2 * Buffer.byteLength(original) ? await fs.readFile(file, 'utf8') : '';
    const evidence = inspectDelegation({ events, stream, effort, nonce, original, actual, file });
    const entries = await fs.readdir(cwd);
    const checks = { ...evidence.checks, cleanExit: child.code === 0, onlyFixture: entries.length === 1 && entries[0] === 'large.txt' };
    const ok = evidence.ok && checks.cleanExit && checks.onlyFixture;
    const errorText = [child.stderr, ...stream.filter(entry => entry.type === 'result' && entry.is_error).map(entry => entry.result),
      ...events.map(event => event.error_message)].filter(Boolean).join('\n');
    return { effort, ok, reason: ok ? 'verified' : failureReason(errorText), elapsedMs, checks };
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function main(args) {
  if (!(args[0] === '--run' && (args.length === 1 || (args.length === 3 && args[1] === '--effort' && efforts.includes(args[2]))))) {
    console.error('Usage: node scripts/verify-hosted-delegation.mjs --run [--effort low|medium] (uses both accounts)');
    process.exitCode = 2; return;
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGTERM', cancel); process.once('SIGINT', cancel);
  try {
    for (const effort of (args[2] ? [args[2]] : efforts)) {
      const report = await runHostedDelegation(effort, { signal: controller.signal });
      console.log(JSON.stringify(report));
      if (!report.ok) { process.exitCode = 1; break; }
    }
  } finally { process.off('SIGTERM', cancel); process.off('SIGINT', cancel); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error('Hosted check failed: ' + failureReason(String(error))); process.exitCode = 1; });
}
