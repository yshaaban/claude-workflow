import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { runHostedDelegation } from '../scripts/verify-hosted-delegation.mjs';
import { installedClaudePolicy, installedCodexPolicy } from './helpers/installed-cli-policy.js';

// Exercise the *hosted* probe's actual launcher flags, filesystem fixture and
// pass/fail oracle, with synthetic credentials and no hosted model responses.
const skip = installedClaudePolicy().skip || installedCodexPolicy().skip;
const agentId = 'toolu_probe';
const frame = (type, fields) => 'event: ' + type + '\ndata: ' +
  JSON.stringify({ type, ...fields }) + '\n\n';

function coordinator(res, body, file, answer) {
  const delegate = answer === null;
  const content = delegate ? { type: 'tool_use', id: agentId, name: 'Agent', input: {} }
    : { type: 'text', text: '' };
  const delta = delegate ? { type: 'input_json_delta', partial_json: JSON.stringify({
    subagent_type: 'general-purpose', description: 'Verify the tail marker',
    prompt: 'Read and verify the marker near the end of ' + file + ', edit it as requested, and return the UUID.',
    run_in_background: false,
  }) } : { type: 'text_delta', text: answer };
  res.end(frame('message_start', { message: {
    id: delegate ? 'msg_delegate' : 'msg_resume', type: 'message', role: 'assistant',
    model: body.model, content: [], stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 0 },
  } }) + frame('content_block_start', { index: 0, content_block: content }) +
    frame('content_block_delta', { index: 0, delta }) + frame('content_block_stop', { index: 0 }) +
    frame('message_delta', { delta: { stop_reason: delegate ? 'tool_use' : 'end_turn',
      stop_sequence: null }, usage: { output_tokens: 12 } }) + frame('message_stop', {}));
}

function toolName(value, original) {
  if (!value || typeof value !== 'object') return;
  if (value.description?.startsWith?.('Claude Code tool name: ' + original + '.')) return value.name;
  for (const child of Object.values(value)) {
    const name = toolName(child, original);
    if (name) return name;
  }
}

async function launchLocal(args, cwd, env) {
  return new Promise(resolve => {
    const child = execFile(process.execPath, args, { cwd, env, timeout: 35_000, maxBuffer: 2_097_152 },
      (err, stdout, stderr) => resolve({ stdout, stderr, code: err ? (err.code || 1) : 0, timedOut: !!err?.killed }));
    child.stdin.end();
  });
}

for (const effort of ['low', 'medium']) {
  test('hosted probe verifies isolated Opus delegation to Astra/' + effort + ' on loopback',
    { skip, timeout: 45_000 }, async () => {
      const events = [];
      let verifiedNonce, fixtureError;
      const result = await runHostedDelegation(effort, { launch: async ({ file, cwd, env, args, home, nonce }) => {
        const server = http.createServer(async (req, res) => {
          try {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const raw = Buffer.concat(chunks);
            const decode = { br: brotliDecompressSync, gzip: gunzipSync }[req.headers['content-encoding']];
            const body = JSON.parse(decode ? decode(raw) : raw);
            res.setHeader('content-type', 'text/event-stream');
            if (/^\/v1\/messages(?:\?|$)/u.test(req.url)) {
              assert.equal(body.model, 'claude-opus-5-5');
              if (!events.length) {
                assert.ok(body.tools?.some(tool => tool.name === 'Agent'), 'Agent not advertised');
                for (const tool of body.tools) {
                  assert.ok(['Agent', 'Read', 'Edit'].includes(tool.name), 'unexpected coordinator tool: ' + tool.name);
                }
                assert.ok(!JSON.stringify(body.messages).includes(nonce), 'initial prompt exposed the fixture nonce');
                events.push('delegate');
                return coordinator(res, body, file, null);
              }
              const result = body.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
                .find(b => b.type === 'tool_result' && b.tool_use_id === agentId);
              if (result?.is_error) {
                const hint = JSON.stringify(result.content);
                const reason = /not found|unknown agent|available agents|agent type/iu.test(hint) ? 'agent-unavailable' :
                  /denied|permission|refused|allow/iu.test(hint) ? 'permission-denied' : 'unclassified';
                assert.fail('Agent returned an error: ' + reason);
              }
              assert.ok(verifiedNonce && result && !result.is_error && JSON.stringify(result.content).includes(verifiedNonce),
                'coordinator did not receive the worker result');
              events.push('resume');
              return coordinator(res, body, file, verifiedNonce);
            }
            assert.match(req.url, /\/responses(?:\?|$)/u);
            assert.equal(body.model, 'gpt-6.3-astra');
            assert.equal(body.reasoning?.effort, effort);
            const getResult = id => body.input.find(i => i.type === 'function_call_output' && i.call_id === id);
            let item;
            if (events.length === 1) {
              for (const forbidden of ['Bash', 'PowerShell', 'WebFetch', 'Write']) {
                assert.equal(toolName(body, forbidden), undefined, 'worker received ' + forbidden);
              }
              const name = toolName(body, 'Read');
              assert.ok(name, 'worker was not given Read');
              item = { type: 'function_call', namespace: 'functions', name, call_id: 'call_read',
                arguments: JSON.stringify({ file_path: file, offset: 11981, limit: 20 }) };
              events.push('Read');
            } else if (events.length === 2) {
              const text = JSON.stringify(getResult('call_read')?.output || '');
              verifiedNonce = /PENDING:([a-zA-Z0-9_-]+)/u.exec(text)?.[1];
              assert.ok(verifiedNonce === nonce, 'bounded Read did not supply the nonce: ' +
                (/permission|denied|allow|restrict/iu.test(text) ? 'permission-denied' :
                  /not found|does not exist/iu.test(text) ? 'file-not-found' : !text || text === '""' ? 'output-missing' :
                    (text.match(/not a contiguous numbered page at source line (\d+)/u)?.[0] || 'unclassified')));
              const name = toolName(body, 'Edit');
              assert.ok(name, 'worker was not given Edit');
              item = { type: 'function_call', namespace: 'functions', name, call_id: 'call_edit',
                arguments: JSON.stringify({ file_path: file, old_string: 'PENDING:' + verifiedNonce,
                  new_string: 'VERIFIED:' + verifiedNonce }) };
              events.push('Edit');
            } else {
              assert.equal(events.length, 3, 'unexpected duplicate inference');
              assert.ok(getResult('call_edit'), 'Edit result missing');
              item = { type: 'message', id: 'worker_final', role: 'assistant', phase: 'final_answer',
                content: [{ type: 'output_text', text: verifiedNonce }] };
              events.push('worker answer');
            }
            const id = 'response_' + events.length;
            res.end(frame('response.created', { response: { id, status: 'in_progress' } }) +
              frame('response.output_item.done', { output_index: 0, item }) +
              frame('response.completed', { response: { id, status: 'completed', output: [item],
                usage: { input_tokens: 100, output_tokens: 12, total_tokens: 112 } } }));
          } catch (err) {
            fixtureError ||= err;
            res.writeHead(400);
            res.end('{"error":{"message":"unexpected fixture request"}}');
          }
        });
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
        try {
          const base = 'http://127.0.0.1:' + server.address().port;
          const codexHome = path.join(home, 'loopback-codex');
          await fs.mkdir(codexHome, { mode: 0o700 });
          await fs.writeFile(path.join(codexHome, 'config.toml'),
            'model_provider = "fixture"\n[model_providers.fixture]\nname = "Loopback"\nbase_url = ' +
              JSON.stringify(base + '/v1') + '\nenv_key = "WORKFLOW_FIXTURE_KEY"\nwire_api = "responses"\nsupports_websockets = false\n');
          await fs.writeFile(path.join(codexHome, 'auth.json'), '{"OPENAI_API_KEY":"synthetic-loopback"}', { mode: 0o600 });
          // The injected launcher must not borrow the account credentials (or
          // provider endpoints) a maintainer might use for a real smoke run.
          const clean = Object.fromEntries(Object.entries(env).filter(([k]) =>
            !/^(?:ANTHROPIC_|OPENAI_|CODEX_|CLAUDE_CODE_OAUTH_TOKEN|ULTRATHINK_GATEWAY_ANTHROPIC_(?:API_KEY|BASE_URL))/iu.test(k)));
          return await launchLocal(args, cwd, { ...clean, HOME: home, USERPROFILE: home, CODEX_HOME: codexHome,
            CLAUDE_CONFIG_DIR: path.join(home, 'loopback-claude'), WORKFLOW_FIXTURE_KEY: 'synthetic',
            ULTRATHINK_GATEWAY_ANTHROPIC_BASE_URL: base, ULTRATHINK_GATEWAY_ANTHROPIC_API_KEY: 'synthetic',
            ULTRATHINK_GATEWAY_SHARED_SECRET: 'synthetic-gateway', CLAUDE_CODE_OAUTH_TOKEN: '',
            NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1',
            HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1',
            http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1', all_proxy: 'http://127.0.0.1:1' });
        } finally {
          server.closeAllConnections();
          await new Promise(resolve => server.close(resolve));
        }
      } });
      if (fixtureError) throw fixtureError;
      assert.deepEqual(events, ['delegate', 'Read', 'Edit', 'worker answer', 'resume']);
      assert.ok(result.ok, JSON.stringify(result.checks));
    });
}
