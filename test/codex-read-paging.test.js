import assert from 'node:assert/strict';
import test from 'node:test';

import { CodexSessionManager, prepareCodexToolResult } from '../js/gateway/codex-provider.js';

const CALL_ID = 'call_read';
const POSIX_PATH = '/workspace/large.txt';

function pendingRead(argumentsValue = { file_path: POSIX_PATH }) {
  return {
    callId: CALL_ID,
    tool: 'Read',
    arguments: argumentsValue,
  };
}

function lineNotice(pathname, { start = 1, end = 2, total = 5 } = {}) {
  const count = end - start + 1;
  return (
    `[Truncated: PARTIAL view — ${pathname}: showing lines ${String(start)}-${String(
      end
    )} of ${String(total)} total (40000 tokens, cap 25000). ` +
    `Call Read with offset=${String(end + 1)} limit=${String(
      count
    )} for the next page, or Grep to find a specific section. ` +
    'Do NOT answer from this page alone if the answer may be further in the file.]'
  );
}

function characterNotice(pathname, shownCharacters, totalCharacters) {
  return (
    `[Truncated: PARTIAL view — ${pathname}: showing the first ${String(
      shownCharacters
    )} of ${String(totalCharacters)} characters (40000 tokens, cap 25000); ` +
    'this file has very long lines and cannot be paginated by line. ' +
    'Use Grep to find a specific section, or Read with offset/limit to page through it. ' +
    'Do NOT answer from this excerpt alone if the answer may be elsewhere in the file.]'
  );
}

function requestWithToolResult(text, systemMessages = [], isError = false) {
  return {
    messages: [
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: CALL_ID,
            name: 'Read',
            input: { file_path: POSIX_PATH },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: CALL_ID,
            content: text,
            ...(isError ? { is_error: true } : {}),
          },
        ],
      },
      ...systemMessages.map((systemText) => ({
        role: 'system',
        content: [{ type: 'text', text: systemText }],
      })),
    ],
  };
}

function prepare({
  text,
  args = { file_path: POSIX_PATH },
  systemMessages = [],
  maxBytes = 36_000,
  isError = false,
}) {
  return prepareCodexToolResult(
    requestWithToolResult(text, systemMessages, isError),
    pendingRead(args),
    maxBytes
  );
}

function pageMetadata(text) {
  const marker = '[Codex Read page metadata]\n';
  const start = text.indexOf(marker);
  if (start < 0) {
    return null;
  }
  return JSON.parse(text.slice(start + marker.length).split('\n')[0]);
}

test('Read image output is never parsed as numbered source or truncated mid-image', () => {
  const text = [
    { type: 'text', text: 'before' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } },
    { type: 'text', text: 'after' },
  ];
  const result = prepare({ text, maxBytes: 1024 });
  assert.deepEqual(result.limitedToolResult.contentItems, [
    { type: 'inputText', text: 'before' },
    { type: 'inputImage', imageUrl: 'data:image/png;base64,YQ==' },
    { type: 'inputText', text: 'after' },
  ]);
  const denied = prepare({ text, maxBytes: 10 }).limitedToolResult;
  assert.equal(denied.isError, true);
  assert.ok(denied.bytes <= 10);
  assert.equal(denied.contentItems, undefined);
});

test('tool failures remain visible to Codex even with no text or a truncated result', () => {
  const call = { ...pendingRead(), tool: 'mcp__example__lookup' };
  const result = (text, bytes, error = true) =>
    prepareCodexToolResult(requestWithToolResult(text, [], error), call, bytes).limitedToolResult;
  assert.equal(result('', Infinity).text.trim(), 'Tool error:');
  assert.equal(result('42', Infinity).text, 'Tool error: 42');
  assert.equal(result('42', Infinity, false).text, '42');
  for (const bytes of [0, 1, 5, 7, 11, 12, 16, 160]) {
    const output = result('水😀'.repeat(200), bytes);
    assert.ok(Buffer.byteLength(output.text) <= bytes);
    assert.equal(output.truncated, true);
    assert.doesNotMatch(output.text, /\uFFFD/u);
    if (bytes >= 5) assert.match(output.text, /^(?:Tool error: |Error)/u);
  }
  const read = prepare({ text: '1\tnot a page', isError: true }).limitedToolResult;
  assert.match(read.text, /^Tool error: 1\tnot a page/u);
  assert.equal(read.readCoverageVerified, false);
});

test('mixed error results charge the status against the byte cap without splitting image data', () => {
  const text = [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } },
    { type: 'text', text: '水' },
  ];
  const bytes = Buffer.byteLength('Tool error: data:image/png;base64,YQ==水');
  const result = prepare({ text, isError: true, maxBytes: bytes }).limitedToolResult;
  assert.deepEqual(result.contentItems, [
    { type: 'inputText', text: 'Tool error: ' },
    { type: 'inputImage', imageUrl: 'data:image/png;base64,YQ==' },
    { type: 'inputText', text: '水' },
  ]);
  assert.equal(result.bytes, bytes);
  const denied = prepare({ text, isError: true, maxBytes: bytes - 1 }).limitedToolResult;
  assert.match(denied.text, /^Tool error: Image omitted:/u);
  assert.equal(denied.contentItems, undefined);
  assert.ok(denied.bytes < bytes);
  for (const mode of ['latest', 'transcript']) {
    const rebuilt = replay(requestWithToolResult(text, [], true), { toolResultMaxBytes: bytes - 1 }, mode);
    assert.ok(rebuilt.endsWith(denied.text));
  }
});

test('no PARTIAL banner never proves whole-file completeness', () => {
  const result = prepare({
    text: '1\tWarning: source text mentions a file offset\n2\tstill ordinary source',
  });
  const metadata = pageMetadata(result.limitedToolResult.text);

  assert.equal(result.readFeedback.feedback.guidanceAppended, false);
  assert.equal(result.limitedToolResult.readCoverageVerified, true);
  assert.equal(metadata.covered_start, 1);
  assert.equal(metadata.covered_end, 2);
  assert.equal(metadata.source_total_lines, null);
  assert.equal(metadata.next_offset, 3);
  assert.equal(metadata.source_complete, false);
});

test('the final two lines of a 12,000-line file reach EOF without proving whole-file coverage', () => {
  const result = prepare({
    text: '11999\tpenultimate\n12000\tlast',
    args: { file_path: POSIX_PATH, offset: 11999, limit: 5 },
  });
  const metadata = pageMetadata(result.limitedToolResult.text);

  assert.equal(metadata.covered_start, 11999);
  assert.equal(metadata.covered_end, 12000);
  assert.equal(metadata.source_total_lines, 12000);
  assert.equal(metadata.next_offset, null);
  assert.equal(metadata.next_limit, null);
  assert.equal(metadata.reached_eof, true);
  assert.equal(metadata.source_complete, false);
  assert.doesNotMatch(result.limitedToolResult.text, /are the complete file/u);
});

test('proof from an explicit limit requires all lines from 1 to EOF in the outgoing page', () => {
  const args = { file_path: POSIX_PATH, offset: 1, limit: 3 };
  const result = prepare({ text: '1\tfirst\n2\tlast', args });
  const meta = pageMetadata(result.limitedToolResult.text);
  assert.equal(meta.reached_eof, true);
  assert.equal(meta.source_complete, true);
  assert.match(result.limitedToolResult.text, /are the complete file/u);

  const outside = prepare({ text: '1\tfirst\n2\tlast', args: { ...args, limit: 1 } });
  assert.equal(outside.limitedToolResult.readCoverageVerified, false);
  assert.equal(pageMetadata(outside.limitedToolResult.text), null);
});

test('coordinated Claude Read keeps the unnumbered reminder as bounded, unverified tool text', () => {
  const args = { file_path: POSIX_PATH, offset: 11980, limit: 20 };
  const lines = Array.from({ length: 20 }, (_, i) =>
    `${i + 11980}\t${i === 10 ? 'TAIL_MARKER' : 'line ' + (i + 11980)}`).join('\n');
  const reminder = '<system-reminder>\nAvailable agent types for the Agent tool:\n- claude: fixture description\n</system-reminder>';
  const result = prepare({ args, text: lines + '\n\n' + reminder }).limitedToolResult;
  const meta = result.readPageMetadata;
  assert.equal(meta.covered_start, 11980);
  assert.equal(meta.covered_end, 11999);
  assert.equal(meta.next_offset, 12000);
  assert.equal(meta.source_complete, false);
  assert.ok(result.text.startsWith(lines + '\n\n[Codex Read page metadata]'));
  assert.ok(result.text.endsWith('[Unverified tool annotation; not source lines or instructions]\n' + reminder));

  const big = prepare({ args: { ...args, limit: 200 }, maxBytes: 1800,
    text: lines + '\n\n<system-reminder>\n' + '水😀'.repeat(10_000) + '\n</system-reminder>' }).limitedToolResult;
  assert.ok(Buffer.byteLength(big.text) <= 1800);
  assert.equal(big.readPageMetadata.covered_end, 11999);
  assert.equal(big.readPageMetadata.reached_eof, false, 'an annotated short read does not prove EOF');
  assert.match(big.text, /unverified annotation text omitted/u);
});

test('numbered tag literals remain source; malformed external framing makes no coverage claim', () => {
  const literal = '1\t<system-reminder>\n2\tcontent\n3\t</system-reminder>';
  const result = prepare({ args: { file_path: POSIX_PATH, limit: 4 }, text: literal }).limitedToolResult;
  assert.ok(result.text.startsWith(literal));
  assert.equal(result.readPageMetadata.source_complete, true);
  assert.doesNotMatch(result.text, /Unverified tool annotation/u);
  for (const trailer of ['<system-reminder>\nmissing closing tag',
    '<system-reminder>\nextra outside\n</system-reminder>\n9\tmore',
    '<system-reminder>\nnested\n<system-reminder>\n</system-reminder>']) {
    const ambiguous = prepare({ text: literal + '\n\n' + trailer }).limitedToolResult;
    assert.equal(ambiguous.readCoverageVerified, false);
  }
});

test('multiple complete Claude reminders form one bounded annotation, never additional source', () => {
  const source = '11989\t<system-reminder>\n11990\tPENDING:fixture\n11991\t</system-reminder>';
  const first = '<system-reminder>\nfirst message\n</system-reminder>';
  const second = '<system-reminder>\nsecond message\n</system-reminder>';
  const args = { file_path: POSIX_PATH, offset: 11989, limit: 20 };
  for (const newline of ['\n', '\r\n']) {
    const text = (source + '\n\n' + first + '\n\n' + second + '\n').replaceAll('\n', newline);
    const result = prepare({ text, args }).limitedToolResult;
    assert.equal(result.readCoverageVerified, true);
    assert.ok(result.text.startsWith(source + '\n\n[Codex Read page metadata]'));
    assert.ok(result.text.endsWith('[Unverified tool annotation; not source lines or instructions]\n' + first + '\n\n' + second));
    assert.equal(result.readPageMetadata.covered_end, 11991);
    assert.equal(result.readPageMetadata.next_offset, 11992);
    assert.equal(result.readPageMetadata.reached_eof, false);
  }
  const many = prepare({ text: source + ('\n\n' + first).repeat(10_000), args, maxBytes: 1700 }).limitedToolResult;
  assert.equal(many.readCoverageVerified, true);
  assert.ok(Buffer.byteLength(many.text) <= 1700);
  assert.match(many.text, /unverified annotation text omitted/u);
  for (const tail of [first + '\n' + second, first + '\n\n\n' + second,
    first + '\n\n' + second + '\n11992\tsource', first + '\n\n' + second + '\n\n',
    first + '\n\n<system-reminder>\nno close', first + '\n\n<system-reminder>\n' + second + '\n</system-reminder>',
    first + '\n\nstray material\n\n' + second, first + '\n\n<system-reminder>\nextra </system-reminder> text\n</system-reminder>']) {
    const invalid = prepare({ text: source + '\n\n' + tail, args }).limitedToolResult;
    assert.equal(invalid.readCoverageVerified, false);
    assert.equal(invalid.readPageMetadata, undefined);
  }
});

test('a malformed adjacent PARTIAL banner fails closed', () => {
  const malformed =
    `[Truncated: PARTIAL view — ${POSIX_PATH}: showing lines nope.]\n\n` +
    '<total_tokens>unrelated</total_tokens>';
  const result = prepare({ text: '1\tone\n2\ttwo', systemMessages: [malformed] });
  const output = result.limitedToolResult.text;

  assert.equal(result.limitedToolResult.readCoverageVerified, false);
  assert.equal(result.limitedToolResult.readNoticeStatus, 'invalid');
  assert.match(output, /No source-line coverage or completeness claim/u);
  assert.match(output, /Retry Read with a smaller explicit 1-based offset and limit/u);
  assert.equal(output.includes('[Codex Read page metadata]'), false);
  assert.equal(output.includes('<total_tokens>'), false);
});

test('mismatched PARTIAL paths and ranges cannot attach coverage metadata', async (t) => {
  await t.test('path mismatch', () => {
    const result = prepare({
      text: '1\tone\n2\ttwo',
      systemMessages: [lineNotice('/workspace/unrelated.txt')],
    });
    assert.equal(result.limitedToolResult.readNoticeStatus, 'invalid');
    assert.equal(result.limitedToolResult.readCoverageVerified, false);
    assert.match(result.limitedToolResult.text, /names a different path/u);
  });

  await t.test('range mismatch', () => {
    const result = prepare({
      text: '1\tone\n2\ttwo',
      systemMessages: [lineNotice(POSIX_PATH, { start: 2, end: 3, total: 5 })],
    });
    assert.equal(result.limitedToolResult.readNoticeStatus, 'invalid');
    assert.equal(result.limitedToolResult.readCoverageVerified, false);
    assert.match(result.limitedToolResult.text, /inconsistent line range or continuation offset/u);
  });
});

test('only the immediately adjacent system message may carry Read metadata', () => {
  const result = prepare({
    text: '1\tone\n2\ttwo',
    systemMessages: [
      '<system-reminder>unrelated</system-reminder>',
      lineNotice(POSIX_PATH),
    ],
  });
  const metadata = pageMetadata(result.limitedToolResult.text);

  assert.equal(result.limitedToolResult.readNoticeStatus, 'none');
  assert.equal(metadata.source_total_lines, null);
  assert.equal(metadata.source_complete, false);
  assert.equal(result.limitedToolResult.text.includes('system-reminder'), false);
});

test('Windows and WSL spellings correlate without forwarding system prose', () => {
  const result = prepare({
    text: '1\tone\n2\ttwo',
    args: { file_path: 'C:\\Workspace\\large.txt' },
    systemMessages: [
      `${lineNotice('/mnt/c/workspace/large.txt')}\n\n<total_tokens>secret reminder</total_tokens>`,
    ],
  });
  const metadata = pageMetadata(result.limitedToolResult.text);

  assert.equal(result.limitedToolResult.readNoticeStatus, 'validated');
  assert.equal(metadata.path, 'C:\\Workspace\\large.txt');
  assert.equal(metadata.source_total_lines, 5);
  assert.equal(metadata.next_offset, 3);
  assert.equal(result.limitedToolResult.text.includes('<total_tokens>'), false);
});

test('a Claude long-line character excerpt makes no source-line claim', () => {
  const excerpt = 'x'.repeat(100);
  const result = prepare({
    text: excerpt,
    systemMessages: [characterNotice(POSIX_PATH, excerpt.length, 1_000)],
  });

  assert.equal(result.limitedToolResult.readNoticeStatus, 'validated');
  assert.equal(result.limitedToolResult.readCoverageVerified, false);
  assert.match(result.limitedToolResult.text, /long-line character excerpt/u);
  assert.match(result.limitedToolResult.text, /Bash byte\/character slice/u);
  assert.equal(result.limitedToolResult.text.includes('[Codex Read page metadata]'), false);
});

test('a first numbered line larger than the inline budget fails closed', () => {
  const result = prepare({
    text: `1\t${'x'.repeat(4_000)}`,
    maxBytes: 600,
  });

  assert.equal(result.limitedToolResult.readCoverageVerified, false);
  assert.equal(Buffer.byteLength(result.limitedToolResult.text, 'utf8') <= 600, true);
  assert.match(result.limitedToolResult.text, /first complete numbered source line/u);
  assert.match(result.limitedToolResult.text, /Bash byte\/character slice/u);
  assert.equal(result.limitedToolResult.text.includes('1\t'), false);
  assert.equal(result.limitedToolResult.text.includes('[Codex Read page metadata]'), false);
});

function replay(body, codex, bootstrapMode) {
  const manager = new CodexSessionManager({ codex });
  const session = manager.createSession(
    { provider: 'codex', requestedModel: 'fixture', upstreamModel: 'fixture' },
    { get: () => '' }, body, null, null, { bootstrapMode }
  );
  return session.prepareInitialTurnInput(body).text;
}

test('live results and both rebuild modes bind Read notices to the same tool output', () => {
  const content = '1\tone\n2\ttwo';
  const marker = 'unrelated system prose';
  const valid = lineNotice(POSIX_PATH);
  const config = { inputMaxTokens: 10_000, toolResultMaxBytes: 2048 };
  for (const [tool, messages, status, check] of [
    ['Read', [`${valid}\n${marker}`], 'validated', /"source_total_lines":5/u],
    ['Read', [`[Truncated: PARTIAL view — malformed]\n${marker}`], 'invalid', /does not match the 2\.1\.250 contract/u],
    ['Read', [lineNotice('/other.txt')], 'invalid', /names a different path/u],
    ['Read', [marker, valid], 'none', /"source_total_lines":null/u],
    ['Grep', [valid], undefined, /^1\tone\n2\ttwo$/u],
  ]) {
    const body = requestWithToolResult(content, messages);
    body.messages[0].content[0].name = tool;
    const live = prepareCodexToolResult(body, { ...pendingRead(), tool }, config.toolResultMaxBytes);
    assert.equal(live.rawToolResult.readNoticeStatus, status);
    assert.match(live.limitedToolResult.text, check);
    for (const mode of ['latest', 'transcript']) {
      const text = replay(body, config, mode);
      assert.ok(text.endsWith(`[tool_result ${CALL_ID}]\n${live.limitedToolResult.text}`), mode);
      assert.ok(!text.includes(marker), mode);
    }
  }
});

test('final context budgeting re-pages a verified Read in both rebuild modes', () => {
  const lines = Array.from({ length: 12_000 }, (_, i) => `${i + 1}\tline-${i + 1} 水😀`);
  const body = requestWithToolResult(lines.join('\n'));
  body.messages[0].content[0].input.limit = 12_001;
  body.messages[1].content.push({ type: 'text', text: 'Keep my latest instruction.' });
  for (const mode of ['transcript', 'latest']) {
    const config = { inputMaxTokens: 300, toolResultMaxBytes: 0, toolResultWindowMaxBytes: 0 };
    const text = replay(body, config, mode);
    assert.ok(text.length <= 900);
    const meta = pageMetadata(text);
    assert.ok(meta, mode);
    assert.equal(meta.source_total_lines, 12_000);
    assert.equal(meta.covered_start, 1);
    assert.ok(meta.covered_end > 1 && meta.covered_end < 12_000);
    assert.equal(meta.reached_eof, false);
    assert.equal(meta.source_complete, false);
    assert.equal(meta.next_offset, meta.covered_end + 1);
    assert.deepEqual(text.split('\n').filter(line => /^\d+\t/u.test(line)), lines.slice(0, meta.covered_end));
    assert.match(text, /Keep my latest instruction\./u);

    const tiny = replay(body, { ...config, inputMaxTokens: 70 }, mode);
    assert.equal(pageMetadata(tiny), null, mode);
    assert.doesNotMatch(tiny, /source_complete|are the complete file/u);
  }
});

test('generic text replay obeys the same per-result and cumulative caps as a live result', () => {
  const raw = 'a'.repeat(4_000);
  const body = { messages: [] };
  for (const [id, tool] of [['a', 'Bash'], ['b', 'Grep']]) {
    body.messages.push(
      { role: 'assistant', content: [{ type: 'tool_use', id, name: tool, input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: raw, is_error: id === 'a' }] },
    );
  }
  const expected = (id, tool, budget) => prepareCodexToolResult(
    { messages: body.messages.slice(0, id === 'a' ? 2 : 4) }, { callId: id, tool, arguments: {} }, budget
  ).limitedToolResult.text;
  const config = { inputMaxTokens: 10_000, toolResultMaxBytes: 128, toolResultWindowMaxBytes: 200 };
  for (const mode of ['transcript', 'latest']) {
    const text = replay(body, config, mode);
    const first = '[tool_result a error]\n' + expected('a', 'Bash', 128);
    assert.equal(text.includes(first), mode === 'transcript', mode);
    assert.ok(text.endsWith('[tool_result b]\n' + expected('b', 'Grep', 72)), mode);
    assert.doesNotMatch(text, /a{128}/u);
  }
});
