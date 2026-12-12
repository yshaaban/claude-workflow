import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { inspectDelegation } from '../scripts/hosted-delegation-evidence.mjs';

// Match stream-json and gateway trace shapes from the installed-CLI tool loop.
function evidence(effort = 'low') {
  const file = path.resolve('fixture', 'large.txt'), nonce = '2b8191e7-private-fixture';
  const before = 'PENDING:' + nonce, after = 'VERIFIED:' + nonce;
  const original = Array.from({ length: 12_000 }, (_, i) => i === 11989 ? before : 'line ' + (i + 1)).join('\n') + '\n';
  const opus = 'claude-opus-5-5', astra = 'gpt-6.3-astra';
  const msg = (type, parent_tool_use_id, block, model) => ({
    type, parent_tool_use_id, session_id: 'claude-session', message: { model, content: [block] },
  });
  const call = (parent, name, id, input) => msg('assistant', parent, { type: 'tool_use', name, id, input }, parent ? 'codex-astra' : opus);
  const result = (parent, id, content) => msg('user', parent, { type: 'tool_result', tool_use_id: id, content });
  const stream = [
    call(null, 'Agent', 'agent', { subagent_type: 'general-purpose', prompt: 'Read the marker, then edit it.' }),
    call('agent', 'Read', 'read', { file_path: file, offset: 11980, limit: 20 }),
    result('agent', 'read', '11990\t' + before),
    call('agent', 'Edit', 'edit', { file_path: file, old_string: before, new_string: after }),
    result('agent', 'edit', 'File updated.'),
    result(null, 'agent', [{ type: 'text', text: 'Changed the marker to ' + after }]),
    msg('assistant', null, { type: 'text', text: nonce }, opus),
    { type: 'result', subtype: 'success', is_error: false, session_id: 'claude-session', result: nonce },
  ];
  function route(request_id, codex, ids) {
    return [
      { event: 'gateway.request.received', request_id, request: { tool_result_ids: ids } },
      { event: 'gateway.route.resolved', request_id, claude_session_id: 'claude-session', claude_agent_id: codex ? 'worker' : null,
        response_model: codex ? 'codex-astra' : opus,
        route: { provider: codex ? 'codex' : 'anthropic', upstream_model: codex ? astra : opus, reasoning_effort: codex ? effort : null } },
    ];
  }
  const log = (event, request_id, fields) => ({ event: 'codex.' + event, request_id, session_key: 'session-key', ...fields });
  const events = [
    ...route('native1', false, []), ...route('a', true, []),
    log('thread.started', 'a', { thread_id: 'thread', thread_source: 'subagent', reported_model: astra, actual_model: astra }),
    log('turn.input_prepared', 'a', { thread_id: 'thread', reasoning_effort: effort }),
    log('tool_call.pending', 'a', { turn_id: 'turn', call_id: 'read', tool_name: 'Read' }),
    ...route('b', true, ['read']),
    log('tool_result.continued', 'b', { call_id: 'read', tool_name: 'Read', is_error: false, read_coverage_verified: true,
      read_page_metadata: { path: file, covered_start: 11980, covered_end: 11999 } }),
    log('tool_call.pending', 'b', { turn_id: 'turn', call_id: 'edit', tool_name: 'Edit' }),
    ...route('c', true, ['read', 'edit']),
    log('tool_result.continued', 'c', { call_id: 'edit', tool_name: 'Edit', is_error: false }),
    log('boundary.completed', 'c', { outcome_type: 'final', turn_id: 'turn' }),
    ...route('native2', false, ['agent']),
  ];
  return { effort, file, nonce, original, actual: original.replace(before, after), stream, events };
}

test('proves hosted Opus delegation without returning transcripts, paths or the nonce', () => {
  for (const effort of ['low', 'medium']) {
    const fixture = evidence(effort);
    const report = inspectDelegation(fixture);
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.deepEqual(Object.values(report.checks).filter(x => x !== true), []);
    assert.ok(!JSON.stringify(report).includes(fixture.nonce));
    assert.ok(!JSON.stringify(report).includes(fixture.file));
  }
});

const trace = (x, type, id) => x.events.find(e => e.event === type && (!id || e.call_id === id));
const block = (x, n) => x.stream[n].message.content[0];
for (const [name, mutate] of [
  ['missing all evidence', x => { x.events = null; x.stream = null; }],
  ['coordinator does the editing', x => { x.stream[3].parent_tool_use_id = null; }],
  ['coordinator uses a different model', x => { x.stream[0].message.model = 'claude-sonnet'; }],
  ['coordinator gives worker the answer', x => { block(x, 0).input.prompt += x.nonce; }],
  ['worker impersonates a successful Agent result', x => { x.stream[5].parent_tool_use_id = 'agent'; }],
  ['wrong Agent receives result', x => { block(x, 5).tool_use_id = 'someone-else'; }],
  ['failed Agent', x => { block(x, 5).is_error = true; }],
  ['result-only receipt with no Opus confirmation', x => { block(x, 6).text = 'done'; }],
  ['resume sent to a different provider', x => { x.events.at(-1).route.provider = 'codex'; }],
  ['resume missing returned Agent ID', x => { x.events.at(-2).request.tool_result_ids = []; }],
  ['resume in different session', x => { x.events.at(-1).claude_session_id += 'x'; }],
  ['CLI returns an error', x => { x.stream.at(-1).is_error = true; }],
  ['receipt says failure but contains UUID', x => { x.stream.at(-1).result = 'Failed to update ' + x.nonce; }],
  ['direct Codex instead of subagent', x => { trace(x, 'codex.thread.started').thread_source = 'user'; }],
  ['reported model is missing, despite synthetic fallback', x => { delete trace(x, 'codex.thread.started').reported_model; }],
  ['app-server reported another model', x => { trace(x, 'codex.thread.started').reported_model = 'gpt-6.2-sol'; }],
  ['previous Astra generation kept behind the same short alias', x => {
    for (const e of x.events) {
      if (e.route?.provider === 'codex') e.route.upstream_model = 'gpt-6.2-astra';
      if (e.event === 'codex.thread.started') e.actual_model = e.reported_model = 'gpt-6.2-astra';
    }
  }],
  ['upstream reroute', x => { x.events.push({ event: 'codex.model.rerouted' }); }],
  ['configured route effort differs', x => { x.events.find(e => e.route?.provider === 'codex').route.reasoning_effort = 'max'; }],
  ['outgoing turn effort differs', x => { trace(x, 'codex.turn.input_prepared').reasoning_effort = 'high'; }],
  ['outgoing effort unrecorded', x => { delete trace(x, 'codex.turn.input_prepared').reasoning_effort; }],
  ['file has an unrelated edit too', x => { x.actual += 'extra\n'; }],
  ['Read did not return the marker', x => { block(x, 2).content = '11990\tmissing'; }],
  ['unbounded Read', x => { delete block(x, 1).input.limit; }],
  ['marker only in an unverified annotation', x => { block(x, 2).content = '11990\tmissing\nannotation: PENDING:' + x.nonce; }],
  ['mismatched worker display model', x => { x.stream[1].message.model = 'some-other-route'; }],
  ['Read skipped in outgoing budget', x => { trace(x, 'codex.tool_result.continued', 'read').read_page_metadata.covered_end = 11989; }],
  ['worker read an unrelated file', x => { block(x, 1).input.file_path += '.other'; }],
  ['successful Edit in a separate worker', x => { trace(x, 'codex.tool_result.continued', 'edit').session_key = 'other'; }],
  ['successful Edit in a separate turn', x => { trace(x, 'codex.tool_call.pending', 'edit').turn_id = 'other'; }],
  ['wrong Read call ID', x => { block(x, 2).tool_use_id = 'unmatched'; }],
  ['Edit tool result missing', x => { x.stream.splice(4, 1); }],
  ['Edit failed on Claude', x => { block(x, 4).is_error = true; }],
  ['Edit failed on Codex', x => { trace(x, 'codex.tool_result.continued', 'edit').is_error = true; }],
  ['duplicate Edit in Claude stream', x => { x.stream.splice(4, 0, structuredClone(x.stream[3])); }],
  ['duplicate Edit in gateway trace', x => { x.events.push(trace(x, 'codex.tool_call.pending', 'edit')); }],
  ['Edit before Read returned', x => { [x.stream[2], x.stream[3]] = [x.stream[3], x.stream[2]]; }],
]) {
  test('rejects incomplete hosted evidence: ' + name, () => {
    const x = evidence(); mutate(x);
    const report = inspectDelegation(x);
    assert.equal(report.ok, false, JSON.stringify(report));
    assert.ok(Object.values(report.checks).every(v => typeof v === 'boolean'));
  });
}
