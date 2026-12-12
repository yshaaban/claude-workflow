import path from 'node:path';
import { CODEX_MODEL_ALIASES } from '../js/gateway/codex-capabilities.js';

const OPUS = 'claude-opus-5-5';
const ASTRA = CODEX_MODEL_ALIASES.astra;
const nonempty = value => typeof value === 'string' && value.length > 0;

function contentText(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter(b => b?.type === 'text').map(b => b.text).join('\n') : '';
}

// No provider output, paths, call IDs or fixture secrets belong in the report.
// Correlate the CLI (who executed a tool) with the trace (what Codex received)
// and with the independent on-disk result. None of these alone is sufficient.
export function inspectDelegation({ events = [], stream = [], effort, nonce, original, actual, file } = {}) {
  if (!Array.isArray(events)) events = [];
  if (!Array.isArray(stream)) stream = [];
  const before = 'PENDING:' + nonce;
  const after = 'VERIFIED:' + nonce;
  const lines = typeof original === 'string' ? original.split('\n') : [];
  if (lines.at(-1) === '') lines.pop();
  const targetLine = lines.findIndex(line => line.includes(before)) + 1;
  const sameFile = candidate => nonempty(candidate) && nonempty(file) &&
    path.resolve(path.dirname(file), candidate) === path.resolve(file);
  const fixture = nonempty(nonce) && nonempty(file) && lines.length === 12_000 &&
    targetLine > 11_900 && original.indexOf(before) === original.lastIndexOf(before) && !original.includes(after);

  const root = e => e?.parent_tool_use_id == null;
  const blocks = stream.flatMap((entry, index) =>
    Array.isArray(entry?.message?.content) ? entry.message.content.map(block => ({ entry, block, index })) : []);
  const uses = blocks.filter(x => x.entry.type === 'assistant' && x.block?.type === 'tool_use');
  const results = blocks.filter(x => x.entry.type === 'user' && x.block?.type === 'tool_result');
  const topUses = uses.filter(x => root(x.entry));
  const agent = topUses.length === 1 && topUses[0].block.name === 'Agent' ? topUses[0] : null;
  const agentId = agent?.block.id;
  const session = agent?.entry.session_id;
  const inWorker = x => nonempty(agentId) && x.entry.parent_tool_use_id === agentId && x.entry.session_id === session;
  const childUses = uses.filter(inWorker);
  const workerResults = results.filter(inWorker);
  const agentResults = results.filter(x => root(x.entry) && x.entry.session_id === session && x.block.tool_use_id === agentId);
  const agentResult = agentResults.length === 1 ? agentResults[0] : null;
  const terminal = stream.filter(e => e?.type === 'result');
  const receipt = terminal.length === 1 ? terminal[0] : null;
  const opusAnswer = blocks.some(x => x.index > agentResult?.index && x.index < stream.indexOf(receipt) &&
    x.entry.type === 'assistant' && root(x.entry) && x.entry.session_id === session && x.entry.message.model === OPUS &&
    x.block?.type === 'text' && x.block.text?.trim() === nonce);

  const of = type => events.filter(e => e?.event === type);
  const routeEvents = of('gateway.route.resolved');
  const routes = new Map(routeEvents.map(e => [e.request_id, e]));
  const received = new Map(of('gateway.request.received').map(e => [e.request_id, e.request]));
  const threads = of('codex.thread.started');
  const thread = threads.length === 1 ? threads[0] : null;
  const worker = routes.get(thread?.request_id)?.claude_agent_id;
  const correctRoute = e => e?.route?.provider === 'codex' && e.route.upstream_model === ASTRA &&
    e.route.reasoning_effort === effort && e.claude_session_id === session && e.claude_agent_id === worker;
  const native = routeEvents.filter(e => e.claude_session_id === session && !e.claude_agent_id &&
    e.route?.provider === 'anthropic' && e.route.upstream_model === OPUS);
  const key = thread?.session_key;
  const pending = of('codex.tool_call.pending');
  const continued = of('codex.tool_result.continued');
  const final = of('codex.boundary.completed').filter(e => e.outcome_type === 'final' && e.session_key === key).at(-1);
  const turns = of('codex.turn.input_prepared');
  const allTraceCalls = [...pending, ...continued];
  const afterWorker = native.some(e => final && events.indexOf(e) > events.indexOf(final) &&
    received.get(e.request_id)?.tool_result_ids?.includes(agentId));
  const links = childUses.map(use => {
    const { id, name } = use.block;
    const calls = pending.filter(e => e.call_id === id && e.tool_name === name);
    const resumes = continued.filter(e => e.call_id === id && e.tool_name === name);
    const outputs = workerResults.filter(x => x.block.tool_use_id === id);
    if (!nonempty(id) || calls.length !== 1 || resumes.length !== 1 || outputs.length !== 1) return null;
    const [call] = calls, [resume] = resumes, [output] = outputs;
    if (resume.is_error !== false || output.block.is_error === true || !sameFile(use.block.input?.file_path) ||
        !nonempty(use.entry.message.model) || routes.get(call.request_id)?.response_model !== use.entry.message.model ||
        !nonempty(call.turn_id) || final?.turn_id !== call.turn_id ||
        events.indexOf(call) >= events.indexOf(resume) || events.indexOf(resume) >= events.indexOf(final) ||
        use.index >= output.index || output.index >= agentResult?.index) return null;
    return { use, call, resume, output };
  });
  const read = links.find(x => {
    if (x?.use.block.name !== 'Read' || x.resume.read_coverage_verified !== true) return false;
    const { offset, limit } = x.use.block.input, page = x.resume.read_page_metadata;
    return Number.isSafeInteger(offset) && offset >= 1 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 20 &&
      sameFile(page?.path) && page.covered_start === offset && Number.isSafeInteger(page.covered_end) &&
      page.covered_start <= targetLine && page.covered_end >= targetLine && page.covered_end < offset + limit &&
      contentText(x.output.block.content).split(/\r?\n/u).some(line =>
        line === targetLine + '\t' + lines[targetLine - 1] || line === targetLine + ':' + lines[targetLine - 1]);
  });
  const edits = links.filter(x => x?.use.block.name === 'Edit');
  const edit = edits.length === 1 ? edits[0] : null;

  const checks = {
    exactFixtureEdit: fixture && actual === original.replace(before, after),
    opusDelegated: !!agent && nonempty(agentId) && nonempty(session) && agent.entry.message.model === OPUS &&
      !JSON.stringify(agent.block.input ?? {}).includes(nonce),
    astraThread: !!thread && nonempty(key) && nonempty(thread.thread_id) && thread.thread_source === 'subagent' &&
      thread.reported_model === ASTRA && thread.actual_model === ASTRA && of('codex.model.rerouted').length === 0,
    runnerEffort: ['low', 'medium'].includes(effort) && nonempty(worker) && correctRoute(routes.get(thread?.request_id)) &&
      routeEvents.filter(e => e.route?.provider === 'codex').every(correctRoute) && turns.length > 0 &&
      turns.every(e => e.reasoning_effort === effort && e.session_key === key && e.thread_id === thread?.thread_id &&
        events.indexOf(e) > events.indexOf(thread) && correctRoute(routes.get(e.request_id))) &&
      pending.every(e => events.indexOf(e) > events.indexOf(turns[0])),
    workerTools: childUses.length > 0 && childUses.length === uses.length - 1 &&
      new Set(childUses.map(x => x.block.id)).size === childUses.length &&
      childUses.every(x => ['Read', 'Edit'].includes(x.block.name) && x.index > agent.index) &&
      links.every(Boolean) && pending.length === childUses.length && continued.length === childUses.length &&
      allTraceCalls.every(e => e.session_key === key && correctRoute(routes.get(e.request_id))),
    readReachedRunner: !!read,
    oneEditAfterRead: !!read && !!edit && read.output.index < edit.use.index &&
      events.indexOf(read.resume) < events.indexOf(edit.call),
    opusResumed: !!agentResult && agentResult.block.is_error !== true && contentText(agentResult.block.content).includes(nonce) &&
      !!final && correctRoute(routes.get(final.request_id)) && native.some(e => events.indexOf(e) < events.indexOf(thread)) &&
      afterWorker && opusAnswer && receipt?.session_id === session && receipt?.subtype === 'success' &&
      receipt?.is_error === false && typeof receipt.result === 'string' && receipt.result.trim() === nonce,
  };
  return { ok: Object.values(checks).every(Boolean), checks };
}
