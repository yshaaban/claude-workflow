# Upstream compatibility

Claude Code owns the session, permissions, and tool execution. Codex supplies
GPT inference through its app-server. The gateway translates messages and
tool events locally. It never sends a model response to another model to
convert it into a tool call. A coordinator can still take a new turn after an
agent returns. That turn is Claude deciding what to do next.

Claude Workflow is a third-party integration. [Anthropic's gateway documentation](https://code.claude.com/docs/en/llm-gateway)
excludes routing to non-Claude models from its support policy. Codex exposes
dynamic tools through an [experimental app-server API](https://developers.openai.com/codex/app-server/).
The checks below test the specific CLI combinations and behaviors we rely on.

## Supported baseline

Use Claude Code 2.1.325 or newer. Codex CLI 0.177.3 includes GPT-6.3 Astra
in its bundled catalog. The runtime minimum is 0.171.0 for compatible routes.
CI tests Claude Code 2.1.325 and 2.1.346 with Codex 0.177.3. It also exercises
GPT-6.2 tool calls with Claude Code 2.1.325 and Codex 0.171.0. A daily job
checks the latest releases. These checks don't establish account access.

| Setting | Current selection |
| --- | --- |
| Main coordinator | Anthropic `claude-fable-5-2` |
| `--main opus` | Anthropic `claude-opus-5-5` |
| `--agents astra` (default) | `gpt-6.3-astra`, exposed as `codex-astra` |
| `--agents terra` | `gpt-6.1-terra` |
| `--agents luna` | `gpt-6-luna` |

Upgrades preserve saved model IDs, including `gpt-6.2-astra`. To select
GPT-6.3 Astra without changing your coordinator, effort, or context profile,
run `claude-workflow config --agents astra`, then `claude-workflow setup` and
start a new session. The command saves the exact ID. It also selects the model
for a direct Codex main session.

For Opus 5.5 orchestration, run `claude-workflow config --main opus --agents astra --effort medium`.
Choose `low` for less runner reasoning without changing models. For GPT-6.2
and GPT-6.3, only Astra can run delegated tasks. A direct
Codex main route can still use `gpt-6.2-sol` with a separate Astra runner.
This check governs the model the gateway requests. It does not override
provider-side safety routing.

## Context belongs to the selected runtime

Claude Workflow reads context and supported effort from the installed Codex
catalog. It requests the raw context on thread creation and exposes the usable
window to Claude. The bundled Codex 0.177.3 catalog reports these values:

| Model and profile | Raw context | Usable | Proactive compaction |
| --- | ---: | ---: | ---: |
| GPT-6.3 or GPT-6.2 Astra, standard | 272,000 | 258,400 | 244,800 |
| GPT-6.2 Sol direct main, standard | 500,000 | 475,000 | 450,000 |
| All three models, long (default) | 872,000 | 828,400 | 784,800 |

A raw override cannot exceed the selected model's maximum. A `[1m]` suffix
does not change that limit. `ULTRATHINK_GATEWAY_CODEX_INPUT_MAX_TOKENS` can
reduce the input budget but cannot increase it. Set it to `0` to use the
model budget. Individual tool results have separate limits. For a large
review, use [bounded reads and diff hunks](LARGE_FILES_AND_DIFFS.md).

Launch, setup, and doctor check both the delegated runner and any direct
Codex main route before sending a prompt. On WSL, path checks come before
catalog discovery or login checks. Use `claude-workflow config` to inspect or
repair a route even when the model is unavailable.

Check `codex debug models --bundled` for the installed catalog. If the model
is missing, Workflow also checks the online catalog (`codex debug models`).
If neither lists GPT-6.3 Astra, update Codex or select an available model,
for example `claude-workflow config --agents gpt-6.2-astra --effort medium`.
The selected ID must appear once and report a positive context window.
An explicit effort must be representable by the gateway and supported by
the model when the catalog lists efforts. Catalog presence does not
guarantee hosted access.

For `setup --shared`, use an absolute `CODEX_HOME` or leave it unset.
Setup checks that the daemon will use the same executable and login
directory it tested. A direct daemon start rejects a missing or malformed
model entry. If catalog discovery is temporarily unavailable, the daemon
logs a warning and can serve other providers. A Codex connection still
requires a valid catalog.

## Codex effort

GPT-6.3 Astra on Codex 0.177.3 lists `low`, `medium`, `high`, `xhigh`, `max`,
`ultra`, and `persistent`. Workflow defaults to `max`. GPT-6.2 Astra tops
out at `ultra`. For Claude tools, use the `codex` provider and its app-server,
not a direct OpenAI Chat Completions route.

`persistent` is a Codex mode for longer tasks, not a higher reasoning budget.
Workflow passes it to `turn/start`. [Codex 0.177.3](https://github.com/openai/codex/blob/58a34cdec07973026e933ce8ee6d436df11d22b9/codex-rs/protocol/src/openai_models/reasoning_effort.rs#L36)
records `persistent` in the turn metadata and sends `disabled` as the Responses
effort. The gateway's timeouts still apply, and closing the session stops work.

## Native effort and Ultracode

Use `/effort` inside Claude Code to set the Anthropic coordinator's reasoning
level. On Claude Code 2.1.330, `/effort ultracode` toggles dynamic workflows
independently of that level. The selected model, account, and organization
determine availability. Workflow does not enable Ultracode automatically.

The launcher clears a stale `CLAUDE_CODE_EFFORT_LEVEL` for native Anthropic
sessions without editing persistent Claude settings. The workflow config
option `--effort` controls Codex. Kimi and Qwen retain their provider-specific
effort requirements. See [Claude model configuration](https://code.claude.com/docs/en/model-config).

## Tools and native Anthropic requests

Claude advertises the tools available to the current session. The gateway
passes their schemas to Codex and maps each selected name and its arguments
back to Claude. Claude runs the tool under the session's permission mode.
The result goes back to the pending call on the same Codex turn. Claude-owned
MCP servers work through the same path. The gateway does not grant tools that
Claude has excluded.

The gateway rejects calls to unregistered tools, unexpected namespaces and
non-object arguments. It ignores events for a different thread or turn. Each
outstanding tool request needs its own RPC ID. If Codex reuses one before
the gateway has replied, the gateway closes the connection because it can't
tell which call would receive the result.
When Claude reports a failed tool, the gateway keeps the failure flag and
labels the output within the same byte budget. This matters for MCP servers
that return identical text on success and failure: [Codex sends only the
output body to the model](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/protocol/src/models.rs#L2458-L2467).

Inline images stay typed image inputs, including images returned by Read.
Codex does not accept a whole PDF as a dynamic tool result. Request a bounded
page range so Read can return page images. The gateway does not fetch URLs or
claim to have read an attachment that Codex cannot receive.

Workflow registers dynamic tools when it creates a Codex thread. On a
Codex-enabled launch, Workflow asks Claude to connect its MCP servers and send
their schemas up front. This uses more context when many servers are enabled,
but tools remain callable throughout the turn. Disable unneeded servers in
Claude. Native-only launches keep Claude's discovery settings. For an
independent client, set `ENABLE_TOOL_SEARCH=false` before starting Claude.
Codex chooses whether to call a tool. A named choice restricts the tool set,
but app-server has no equivalent of Anthropic's forced invocation.

Each isolated app-server uses a temporary, owner-only model catalog. It sets
direct tool mode, clears experimental native tools, and disables the native
patch handler. Claude remains the only tool executor in both per-session and
shared mode. If `config/read` cannot supply the layers needed to disable
Codex-side MCP servers and plugins, the gateway stops before starting a
thread. Check the Codex version and configuration, then restart the shared
gateway if you use one.

Native Anthropic routes forward thinking, signatures, tool choices, refusals,
and errors. Claude decides whether to continue, use an available native
fallback, or show a refusal. The gateway does not retry or classify it. Start
a new session when changing model families. Ordinary delegated agents use the
configured Codex model. Native forks and skill agents that explicitly inherit
the main model follow Claude's own rules.

### Continuation, retries, and output contracts

For native Anthropic Messages and token counts, the gateway preserves the
upstream response body and status. It forwards retry hints and converts HTTP
dates to whole seconds as required by the [Claude Code gateway protocol](https://code.claude.com/docs/en/llm-gateway-protocol#response-headers).
Generated streams send pings during quiet turns. A ping keeps the connection
alive but doesn't extend the request timeout.
If the client stops reading and the output buffer is still full at the
deadline, the gateway closes the connection to free its request slot.

For Chat Completions routes, the gateway checks the whole tool batch before
returning any call to Claude. Calls need distinct IDs, available tool names
and JSON object arguments. A streamed batch also needs a `tool_calls`
finish reason and a `[DONE]` marker. A partial batch is never executable.

Codex RPC retries are limited to explicit admission rejections (`-32001`).
If the app-server stops or returns malformed frames, the pending request
fails. A disconnected turn is not evidence that a tool never ran.

After a completed turn, Codex can reuse a thread when the transcript
matches and Claude appends one user message containing text or images.
If Claude supplies intervening history, the gateway starts a new thread
with the bounded transcript. If Codex contradicts text already streamed
to Claude, the gateway reports an error instead of a successful completion.

A user correction beside a tool result is user input, not output from that
tool. The Codex adapter keeps these roles separate. It passes a requested
JSON output schema to the Codex turn. A format change while a tool is pending
requires a new turn.

Claude can omit the tool list when returning a result. If it supplies one,
the gateway checks that the tools already available to Codex still have
the same inputs. Reordering them or updating their descriptions is fine.
Withdrawing a tool, selecting `tool_choice: none`, changing an input
schema or replacing the thread's system instructions stops the pending
turn before another queued call reaches Claude.
Check the effects of the previous call before starting a new request.

Codex cannot replay Anthropic's signed compaction blocks or change its
tool registry halfway through a turn. The gateway rejects these requests
instead of silently dropping context or advertising withdrawn tools. For
an ordinary mid-conversation system reminder, Claude Code can retry with the
reminder in user content. Native Anthropic routes pass these messages through.

A client can retry a rate limit before any tool was handed to Claude. After
tool delivery, a terminal error (including overflow or a lost connection)
does not trigger a model retry. Check what the tool did before starting a
different request. The gateway does not treat successful answer text as an
overflow error.

During a live turn, an exact retry can rejoin the current response. Once
the turn advances, the gateway rejects requests and results for earlier
tool calls. A retrying client can disconnect without cancelling the original
request. After success, rewinding the conversation can repeat an action.

After a failed tool turn, the gateway rejects delayed duplicates from the
same Claude session and agent even if the Codex process has been replaced.
This is a bounded, in-memory safeguard, not an exactly-once guarantee: it
retains only request and call-ID digests and error status/type, for up to
30 minutes, 1,024 keys per identity and 256 identities. Restarting the
gateway clears it; reaching a limit evicts the oldest entries. After a
restart or long delay, inspect the actual effect rather than resending the
original request. One Codex turn can admit at most 256 dynamic calls.

## Verification

To isolate a gateway failure before running the full CLI loop, start with the
contract that owns the decision:

| Symptom | What to check | Focused test |
| --- | --- | --- |
| Claude advertises the wrong context or rejects an effort | Resolve the model, profile and effort for the affected route. Two routes can use the same model at different efforts. | `node --test test/codex-capabilities.test.js` |
| A rebuilt Read reports different source lines than the live call | Check the matching tool call, adjacent Claude notice and outgoing byte budget. A final transcript budget can shorten the page. | `node --test test/codex-read-paging.test.js` |
| A tool result arrives after its Codex turn ended | Check the turn ID and whether Claude had already received the call. A retry warning is not a terminal error. | `node test/codex-provider-hardening.test.js` |
| A retry appears to repeat a tool | Check the session, agent, current request and delivered call IDs. | `node --test test/codex-appserver-protocol-hardening.test.js` |
| A Chat route returns a partial batch or the gateway stops accepting requests | Check the finish reason, event framing and downstream timeout. | `node --test test/claude-gateway-http-contract.test.js` |

Run `npm run test:upstream-compatibility` with both CLIs installed. It fails
if either executable is missing. It checks actual tool advertisements on the
model request, exercises Claude's coordinator and effort behavior, and runs a
complete Claude–Codex loop for both Astra and Sol. Each loop reads and edits a
marker near the end of a 12,000-line file, calls an MCP server, and checks the
result and number of upstream requests. Coordinated cases start Astra from
Fable 5.2 or Opus 5.5 and verify a single coordinator resume. The Opus cases
check the upstream model and effort on every request: Opus stays at high
while Astra runs at low or medium.

These tests use real CLIs and controlled provider responses. They test protocol
compatibility without sending project files or using provider credits. They do
not benchmark model quality or prove that an account is entitled to a model.
The [DeepSeek live verification harness](DEEPSEEK.md#verification) is optional.
To check hosted GPT-6.3 Astra access, run
`node scripts/verify-hosted-codex.mjs --run --astra-only`. This uses your
Codex account and verifies that Astra can retrieve a random value through
Claude's Read tool. Omit `--astra-only` to test GPT-6.2 Sol as a direct main
route as well.

### Verify hosted delegation

From the checkout, with Claude Code and Codex logged in, run:

```bash
npm run test:hosted:delegation -- --run
# To run only one profile:
npm run test:hosted:delegation -- --run --effort medium
```

This consumes **both** accounts' usage. It is never part of CI. The default
runs low first, then medium, stopping on the first failure. Each profile gets
a fresh 12,000-line fixture and an unpredictable marker near the end. Opus 5.5
delegates to the built-in general-purpose agent. Astra must read the marker
through Claude's Read tool, edit it once, and return its UUID through Opus.
The check compares the entire file, not just the marker.

The report contains pass/fail checks and elapsed time, not prompts, paths,
tokens, or transcripts. A pass requires the model name reported by the Codex
app-server and the effort sent on its turn, plus matching tool calls and
results. It doesn't measure the provider's internal reasoning or establish a
success rate from two examples. Use the native upstreams for a hosted check:
if your Codex configuration or network proxy substitutes another endpoint,
the check verifies the endpoint you configured, not its identity.

The probe uses restricted Claude tools, safe mode, an empty MCP configuration,
and a temporary working directory. It keeps the native login stores in place
and ignores saved Workflow env files (`CLAUDE_WORKFLOW_SKIP_USER_ENV=1`).
It stops a profile after three minutes and does not automatically rerun it.
Claude's turn and dollar limits apply to the coordinator; they are not a
combined billing cap for both providers. On an authentication or quota error,
restore access before explicitly retrying the failed effort.
