import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runHostedDelegation } from '../scripts/verify-hosted-delegation.mjs';

const cli = fileURLToPath(new URL('../scripts/verify-hosted-delegation.mjs', import.meta.url));
test('the direct Astra check also requires explicit opt-in and rejects unknown flags', () => {
  const direct = fileURLToPath(new URL('../scripts/verify-hosted-codex.mjs', import.meta.url));
  for (const args of [[], ['--astra-only'], ['--run', '--typo'], ['--run', '--astra-only', 'extra']]) {
    const result = spawnSync(process.execPath, [direct, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--run \[--astra-only\]/u);
  }
});

test('direct probe setup failures do not print private paths or start a model', () => {
  const direct = fileURLToPath(new URL('../scripts/verify-hosted-codex.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [direct, '--run', '--astra-only'], {
    encoding: 'utf8', env: { ...process.env, TMPDIR: path.join(direct, 'private-example') },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unable to validate isolated run/u);
  assert.doesNotMatch(result.stderr, /private-example/u);
});

test('hosted verification requires explicit opt-in; invalid profiles cannot launch', async () => {
  for (const args of [[], ['--effort', 'low'], ['--run', '--effort', 'max'], ['--run', 'extra']]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /uses both accounts/u);
  }
  await assert.rejects(runHostedDelegation('high', { launch: () => assert.fail('unexpected launch') }), /low or medium/u);
  const stopped = await runHostedDelegation('low', { signal: AbortSignal.abort(), launch: () => assert.fail('unexpected launch') });
  assert.equal(stopped.reason, 'cancelled');
});

test('an unavailable login is reported without exposing transcripts, credentials or fixture data', async () => {
  let root;
  const result = await runHostedDelegation('medium', { launch: async ({ cwd, file, env, args, nonce }) => {
    root = path.dirname(cwd);
    assert.equal(env.CLAUDE_WORKFLOW_SKIP_USER_ENV, '1');
    assert.equal(env.ULTRATHINK_GATEWAY_CODEX_MODEL, 'gpt-6.3-astra');
    assert.equal(env.ULTRATHINK_GATEWAY_SUBAGENT_UPSTREAM_MODEL, 'gpt-6.3-astra');
    assert.equal(env.ULTRATHINK_GATEWAY_SUBAGENT_REASONING_EFFORT, 'medium');
    assert.equal(env.ULTRATHINK_GATEWAY_MAIN_MODEL_ID, 'claude-opus-5-5');
    assert.ok(!Object.keys(env).some(key => /API_KEY|AUTH_TOKEN|OAUTH_TOKEN|BASE_URL/u.test(key)));
    assert.ok(!args.join(' ').includes(nonce));
    assert.ok(args.includes('--restricted') && args.includes('--safe-mode') && args.includes('--no-yolo'));
    assert.equal((await fs.readFile(file, 'utf8')).split('\n')[11989], 'PENDING:' + nonce);
    return { code: 1, stdout: 'not json', stderr: 'not logged in: private-example ' + nonce };
  } });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'authentication');
  assert.doesNotMatch(JSON.stringify(result), /private-example|not logged in/u);
  await assert.rejects(fs.stat(root), { code: 'ENOENT' });
});

test('timeout and output-limit stop the probe and remove its temporary files', async () => {
  for (const stopped of ['timeout', 'output-limit']) {
    let root;
    const report = await runHostedDelegation('low', { launch: async ({ cwd }) => {
      root = path.dirname(cwd);
      return { stopped, code: null, stdout: '', stderr: '' };
    } });
    assert.equal(report.reason, stopped);
    assert.equal(report.ok, false);
    await assert.rejects(fs.stat(root), { code: 'ENOENT' });
  }
});
