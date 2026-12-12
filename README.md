# Claude Workflow

Claude Workflow lets you delegate work to GPT-6.3 Astra from Claude Code.
By default, Fable 5.2 coordinates the session and Astra runs delegated tasks
with max reasoning and long context. You can also [use Opus 5.5](#opus-coordinator-with-astra-runners)
or [run the main session](#choose-a-main-route) on Codex, Kimi K3, Alibaba
Qwen 3.8 Max, or DeepSeek V4.1 Flash.

Claude Code manages your session and runs the tools. A local gateway translates
requests and responses without making an extra model call. Third-party and
dedicated gateway credentials stay in the gateway process and are removed from
Claude, Codex, and prerequisite-check child processes. Normal loopback
Anthropic passthrough uses Claude's own credential; shared-secret Anthropic
routes require a separate gateway-side key. See
[Known boundaries](SUPPORT.md#known-boundaries) for features that cannot be
represented safely across providers.

> [!WARNING]
> Claude Workflow deliberately starts Claude Code with
> `--dangerously-skip-permissions`. Run it only in repositories and machine
> environments you trust. Use `--no-yolo` or configure
> `--permissions prompt` to restore Claude Code's permission prompts.

## Requirements

- Node.js 22 or newer recommended, with npm (the gateway also runs on Node 20)
- Git
- [Claude Code](https://code.claude.com/docs/en/setup) 2.1.325 or newer
- [Codex CLI](https://developers.openai.com/codex/cli) 0.177.3 or newer
  recommended for GPT-6.3 Astra; 0.171.0 minimum for compatible routes
- macOS, Linux, or WSL 2

The default Fable/Codex route requires both `claude auth login` and `codex login`,
with access to Fable 5.2 and GPT-6.3 Astra on the respective accounts.
A direct Codex main route does not require Anthropic authentication. Kimi,
Qwen, and DeepSeek use their own provider keys. Delegated Codex agents still
require a Codex login.

Native Windows is not supported. See [Linux and WSL](#linux-and-wsl) before
installing under WSL.

## Getting started

Install the [supported release](https://github.com/yshaaban/claude-workflow/releases/latest)
from GitHub. With npm 12, `--allow-git=root` permits this Git package without
allowing Git dependencies throughout the dependency tree:

```bash
npm install --global --allow-git=root \
  git+https://github.com/yshaaban/claude-workflow.git#v0.7.2
```

Use a user-owned npm prefix, nvm, Volta, or another Node version manager if a
global install would otherwise require `sudo`. Do not run this package as root.

Authenticate and verify the default route:

```bash
claude auth login
codex login
claude-workflow setup
```

Start Claude Workflow from a trusted repository:

```bash
cd /path/to/your/repository
claude-workflow
```

`setup` checks the platform, CLI versions, authentication, WSL paths, and
effective routing. It makes no model request and does not modify your Claude
settings. When Bash is available, it also removes historical shell routing and
refreshes an owned running shared daemon after an upgrade; it never starts a
stopped shared daemon unless you pass `--shared`. Run `claude-workflow doctor`
later to repeat the read-only checks.

Each launch checks the Codex version and the configured models before Claude
receives your prompt. If a model is missing, [choose a compatible runner](#upgrade-and-uninstall)
or update Codex. A catalog entry doesn't guarantee access on your account.

Already installed? See [Upgrade and uninstall](#upgrade-and-uninstall).
For a source checkout, see [Development](#development).

For a direct Codex main session, select the route before setup; Anthropic login
is not required:

```bash
codex login
claude-workflow config --main codex --agents astra --effort max --context long
claude-workflow setup
```

Kimi, Qwen, and DeepSeek also skip Anthropic login. Configure the route and provider key
first, then run setup. Delegated Codex agents still require `codex login`.

## Default routing

| Traffic | Claude-facing ID | Upstream | Context |
| --- | --- | --- | ---: |
| Main session | `claude-fable-5-2` | Anthropic Fable 5.2 | Native 1M |
| Delegated agents | `codex-astra` | Codex `gpt-6.3-astra`, max reasoning | 828,400 usable |

To select GPT-6.3 Astra after upgrading, run
`claude-workflow config --agents astra`, then `claude-workflow doctor`.
This keeps your coordinator and reasoning effort. The command saves the
exact model ID. To stay on GPT-6.2 Astra, use `--agents gpt-6.2-astra`.
The same settings apply to a direct Codex main session.

Canonical Anthropic model IDs keep their native maximum, so the default Fable 5.2
main session remains 1M. Claude's proactive compaction threshold is shared,
however: with default Astra agents, Fable 5.2 and Opus 5.5 compact at 784,800.
Non-Anthropic IDs also share Claude's custom-model maximum. The launcher sets
that maximum to the smallest truthful window across the custom main route, when
present, and the delegated Codex route. With default agents, `codex-astra`,
Kimi, Qwen, and DeepSeek get an 828,400-token client maximum and compact at 784,800, even
when the main provider accepts more.

The concise `codex-astra` ID is intentional. Claude Code receives its display
name, description, context limit, and supported capabilities through documented
custom-model settings. Codex receives the exact upstream model and context
values from its installed model catalog. Custom Codex models use the same short
form—for example, `gpt-5.4` appears as `codex-gpt-5.4` rather than an encoded
provider/effort routing string.

The `/model` picker contains one row for each distinct selected main or
delegated route. Direct Codex main and agent traffic therefore share one row
when they use the same ID. The picker and its metadata live in an owner-only
temporary settings file; they do not modify Claude Code's user or project
settings and do not require gateway model discovery.

Claude decides how to handle a refusal. When Fable 5.2 or Opus 5.5 selects
a native fallback, its Opus 5 and Opus 4.8 targets stay on Anthropic. The
gateway does not retry the request or send it to Codex. A custom route that
would redirect one of these targets fails at startup.

The launcher forces ordinary subagents to the selected Codex model using
`CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`. Claude's native forks and skill subagents
that explicitly inherit the main model remain exceptions. See
[Claude's subagent model rules](https://code.claude.com/docs/en/sub-agents#run-every-subagent-on-one-model).

### Opus coordinator with Astra runners

Use Opus 5.5 to plan the work and GPT-6.3 Astra to run delegated tasks:

```bash
claude-workflow config --main opus --agents astra --effort medium
claude-workflow doctor
claude-workflow
```

For shorter reasoning on routine tasks, run `claude-workflow config --effort low`
before starting the next session. Use `medium` for a larger reasoning budget.
Both settings keep the runner on Astra. They do not change Opus's native
effort, which you can set with `/effort` inside Claude Code.

Astra is the only supported runner for GPT-6.2 and GPT-6.3. A saved Sol runner pin stops
the launch with migration instructions. Run
`claude-workflow config --agents astra --effort low` to replace it. This leaves
an Anthropic coordinator unchanged. Older families remain selectable, including
`terra` for `gpt-6.1-terra` and
`luna` for `gpt-6-luna`. Explicit direct-main Sol routes can use a separate
Astra runner.

GPT-6.3 Astra supports `low`, `medium`, `high`, `xhigh`, `max`, `ultra`,
and `persistent` in the Codex 0.177.3 catalog. [Persistent mode](docs/UPSTREAM_COMPATIBILITY.md#codex-effort)
is for longer tasks, not a higher reasoning budget. It does not extend
gateway timeouts or keep work running after the session closes.

### Native Ultracode mode

With Fable as coordinator, run `/effort ultracode` inside Claude Code to
enable dynamic workflows for the session. On Claude Code 2.1.284 or later,
this leaves the coordinator's effort unchanged. Use `/effort ultracode off`
to turn it off. If Ultracode is unavailable, check that workflows are enabled
and that the coordinator supports `xhigh`.

To launch with both Ultracode and `xhigh`, use
`claude-workflow -- --effort ultracode`. Codex agents keep the effort you
set with `claude-workflow config --effort`.

Workflow clears stale `CLAUDE_CODE_EFFORT_LEVEL` overrides for Anthropic and
Codex routes without editing persistent Claude settings. Kimi and Qwen retain
their required provider-specific client effort. See
[native effort and Ultracode](docs/UPSTREAM_COMPATIBILITY.md#native-effort-and-ultracode).

### Codex context profiles

Claude Workflow reads the selected model's limits from
`codex debug models --bundled` instead of assigning every custom model a 1M
window. It refreshes the online catalog only when the selected model is absent
from the installed binary's catalog.

The Codex CLI 0.177.3 catalog lists these limits:

| Model and profile | Raw Codex window | Usable window exposed to Claude | Native compaction point |
| --- | ---: | ---: | ---: |
| GPT-6.3 or GPT-6.2 Astra, standard | 272,000 | 258,400 | 244,800 |
| GPT-6.2 Sol, standard (direct main only) | 500,000 | 475,000 | 450,000 |
| All three models, long | 872,000 | 828,400 | 784,800 |

`long` is the Claude Workflow default. These values make Codex a long-context
option without misreporting its exact window as 1,000,000 tokens.
If a future Codex release changes the catalog, the gateway follows the installed
catalog and clamps explicit overrides to the model's advertised maximum.

For example, if your catalog advertises a 1,000,000-token raw window with a
95% usable allowance, `--context long` exposes 950,000 tokens. A `[1m]` label
does not enlarge a catalog window. Run `codex debug models` to check your
account's catalog.

## Choose a main route

```bash
claude-workflow config --main fable  # default Fable 5.2 coordinator
claude-workflow config --main opus   # Anthropic Opus 5.5
claude-workflow config --main codex  # direct Codex response
claude-workflow config --main kimi   # Kimi K3, 1,048,576-token plan
claude-workflow config --main k3     # Kimi K3, 262,144-token plan
claude-workflow config --main qwen   # Qwen 3.8 Max, 1M context / 983,616 max input
claude-workflow config --main deepseek # DeepSeek V4.1 Flash, max reasoning
```

Start a new Claude Code session after changing routes. `claude-workflow config`
prints the effective model, provider, effort, and Codex context.

Fable 5.2 uses adaptive thinking and does not accept forced tool selection
(`tool_choice: any` or a named tool). The gateway forwards its requests,
thinking blocks, tool schemas, and errors without rewriting them. Keep
Claude Code current and start a new session when changing model families:
Fable 5.2 binds thinking to the preceding conversation, and older models
cannot reuse its thinking blocks. See Anthropic's
[Fable 5.2 migration guide](https://platform.claude.com/docs/en/models/fable-5-2/migration-guide).

### DeepSeek V4.1 Flash

Select the preset, then add `DEEPSEEK_API_KEY=your_deepseek_api_key` to
the private configuration file when your editor opens:

```bash
codex login
claude-workflow config --main deepseek
${EDITOR:-vi} ~/.claude-workflow.env
chmod 600 ~/.claude-workflow.env
claude-workflow setup
claude-workflow
```

The model appears as `deepseek-flash` with max thinking by default. Remove any
saved or exported `ULTRATHINK_THINKING_LEVEL=OFF` to enable thinking. Codex
agent effort remains separate; no Claude session effort override is required.

Streaming, thinking-history replay,
file tools, and images use the existing local protocol adapter. No extra model
call rewrites the answer. The profile supports DeepSeek's documented 1M window;
Claude's shared custom-model limit remains bounded by the selected Codex agents.
Incomplete streams and invalid tool calls fail explicitly. See
[DeepSeek setup, limits, and tests](docs/DEEPSEEK.md).

### Direct Codex

Direct mode removes the Anthropic coordinator from the main response path:

```bash
codex login
claude-workflow config --main codex --agents astra --effort max --context long
claude-workflow
```

For a plain prompt with no tool use, Claude Workflow sends one request to Codex
and returns that response directly. It disables Claude Code's auxiliary
terminal-title request, and the local Anthropic conversion adds no inference.

Tool use still requires a real continuation: Codex requests a tool, Claude Code
executes it, then Codex receives the tool result. Delegation also resumes the
parent after an agent finishes. Those turns are part of Claude Code's normal
orchestration, not response-rewriting overhead.

Return to the default coordinator with:

```bash
claude-workflow config --main fable
```

### Kimi K3

The Kimi route uses the Kimi Code Anthropic-compatible API with adaptive
thinking and max reasoning. `kimi` selects the 1,048,576-token plan;
`k3` selects the 262,144-token plan.

Create a key in the [Kimi Code Console](https://www.kimi.com/code/console) and
confirm model and plan availability in Kimi's
[model reference](https://www.kimi.com/code/docs/en/kimi-code/models.html).

```bash
claude-workflow config --main kimi
${EDITOR:-vi} ~/.claude-workflow.env
chmod 600 ~/.claude-workflow.env
claude-workflow setup
claude-workflow
```

Add the provider key to the user configuration:

```dotenv
ULTRATHINK_GATEWAY_KIMI_API_KEY=replace_with_your_kimi_code_key
```

The built-in endpoint is `https://api.kimi.com/coding/`. Kimi Code and Kimi
Open Platform credentials are not interchangeable. Custom remote endpoints
must use HTTPS; plain HTTP is accepted only for a loopback development service.

The 1,048,576-token value is Kimi's provider capacity. When Codex agents are
enabled, Claude Code uses the smaller common custom-model limit described in
[Default routing](#default-routing).

### Qwen 3.8 Max

The Qwen route uses Alibaba's exact `qwen3.8-max` model through the Singapore
Token Plan OpenAI-compatible endpoint. Alibaba documents a 1,000,000-token
context window, a 983,616-token maximum input in thinking mode, a 131,072-token
maximum output, and a 262,144-token maximum chain of thought. Claude Workflow
uses 983,616 as the route's safe input ceiling and selects `xhigh` reasoning.

See Alibaba's
[qwen3.8-max model reference](https://www.alibabacloud.com/help/en/model-studio/qwen3-8-max)
for the limits and the
[Token Plan quick start](https://www.alibabacloud.com/help/en/model-studio/token-plan-team-quickstart)
for key and endpoint pairing.

```bash
claude-workflow config --main qwen
${EDITOR:-vi} ~/.claude-workflow.env
chmod 600 ~/.claude-workflow.env
claude-workflow setup
claude-workflow
```

Add the Token Plan key to the user configuration:

```dotenv
ULTRATHINK_GATEWAY_QWEN_API_KEY=replace_with_your_token_plan_key
```

The built-in endpoint is:

```text
https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1
```

Token Plan and standard DashScope credentials are different products. A
`DASHSCOPE_API_KEY` is accepted only when an explicit `QWEN_BASE_URL` or
`ULTRATHINK_GATEWAY_QWEN_BASE_URL` selects the matching endpoint. Custom remote
endpoints must use HTTPS; plain HTTP is accepted only for a loopback service.

Qwen's provider context window is 1,000,000 tokens; 983,616 is Alibaba's maximum
input in thinking mode and Claude Workflow's safe route ceiling. When Codex
agents are enabled, Claude Code uses the smaller common custom-model limit
described in [Default routing](#default-routing). With Astra agents in the long
profile, the client maximum is 828,400 and compaction begins at 784,800.

Qwen reasoning is preserved across tool continuations. Deep-thinking mode
supports `tool_choice` values `auto` and `none`; required or named choices fail
locally instead of being silently weakened. Count-token responses use a
conservative ceiling of one estimated token per UTF-8 byte for Claude Code
compaction. They are not tokenizer or billing counts and do not call the model.

## How requests are handled

```text
Claude Code
    │ Anthropic Messages
    ▼
per-launch loopback gateway
    ├── Anthropic
    ├── Codex app-server
    ├── Kimi Anthropic-compatible API
    └── Qwen and DeepSeek Chat Completions APIs
```

By default, each launcher gets a gateway on an operating-system-assigned
loopback port. The launcher builds an owner-only temporary Claude settings layer
and removes it at exit. Provider keys are never written to that file. Loopback
is not an OS-user security boundary; see
[Security boundaries](#security-boundaries).

Codex sessions use the installed app-server protocol and keep one process alive
across genuine continuations. Cancelling the original request interrupts
the turn and releases its thread subscription. If cleanup cannot be confirmed,
the gateway retires the process. A full session pool returns a retryable
overload response. An exact retry can rejoin the current response and
disconnect without cancelling the original request. Once the turn
advances, the gateway rejects retries of earlier tool calls. After a timeout,
check what the tool did before repeating the request. See
[continuations and retries](docs/UPSTREAM_COMPATIBILITY.md#continuation-retries-and-output-contracts).

Claude supplies the tool catalog and executes calls. Codex sees the schemas Claude
advertises for that session, including its built-in tools and configured MCP
tools. The gateway maps each call back to Claude's original tool name and sends
the result to the waiting Codex turn. No model call rewrites the response.
Claude's selected permission mode still governs tool execution.

In both per-session and shared mode, the gateway starts Codex with a private
model catalog in direct tool mode. Codex's own patch, shell, MCP, and code-mode
tools are disabled. Restart a shared gateway after an upstream update. Use the
`codex` provider for GPT-6.3 and GPT-6.2 tool calls. A direct OpenAI Chat Completions
route cannot carry those calls.

Codex registers tools when a thread starts. In sessions with a Codex route,
Claude Workflow asks Claude to connect MCP servers and send their schemas up
front. Disable unused MCP servers to save context. If you add a server during
a session, start a new session to give Codex the updated catalog.

## Large files and diffs

A large context window does not make a 12,000-line review complete by itself.
Claude Code, a tool result, the HTTP transport, and the provider each have
independent limits. Claude Workflow correlates Claude Code's partial `Read`
notice with the matching pending call, then gives Codex only a verified
contiguous prefix of numbered source lines plus an exact next offset. It never
presents a head-and-tail preview as complete source. A page that reaches EOF
is not evidence that earlier lines were read.

Codex 0.177.3 lists a 10,000-token tool-output limit for GPT-6.3 Astra.
The Read guard stays below that history threshold with a page no larger than
36,000 UTF-8 bytes. Malformed notices, mismatched paths or ranges, and dense
single-line output fail closed without a coverage claim. Generic tool results
still use the installed app-server's token-aware policy.

For reliable coverage:

1. Inventory every file and diff hunk before reading.
2. Inspect bounded source ranges around each hunk.
3. Record reviewed ranges and every unresolved omission.
4. Re-inventory after edits and review the new hunks.

See [Reviewing large files and diffs](docs/LARGE_FILES_AND_DIFFS.md) for the
complete procedure, including dense single-line files and session handoffs.

## Everyday commands

```bash
# Interactive session
claude-workflow

# One prompt and exit
claude-workflow "Review the current diff and delegate focused checks."

# Resume Claude Code state
claude-workflow --resume <session-id>
claude-workflow --continue

# Configuration and diagnostics
claude-workflow config
claude-workflow config --json
claude-workflow doctor

# Restore Claude Code permission prompts
claude-workflow config --permissions prompt
claude-workflow --no-yolo
```

Use `run` when prompt text begins with a reserved command name:

```bash
claude-workflow run "setup the repository and verify the result"
```

Pass native Claude options after `--`:

```bash
claude-workflow -- --add-dir ../shared --permission-mode plan
claude-workflow "Review the diff." -- --output-format json
```

The launcher owns `--model`; overriding it would make Claude's selected model
disagree with gateway routing. Run `claude-workflow --help` for the complete
command reference.

## Configuration

Prefer `claude-workflow config` for model, effort, context, and permission
settings. It writes `~/.claude-workflow.env` atomically with owner-only
permissions. Exported parent variables take precedence, and
`~/.ultrathink.env` remains a legacy fallback. Keep any blank compatibility
aliases written by `config`: they deliberately shadow stale values with the same
name in the legacy file.

Workflow entrypoints ignore a repository `.env` by default. A trusted
per-session launch may opt in by exporting
`CLAUDE_WORKFLOW_LOAD_PROJECT_ENV=true` in its parent shell. Shared mode rejects
that option because its daemon is user-wide.

Common advanced settings:

```dotenv
ULTRATHINK_GATEWAY_CODEX_CONTEXT=long
# ULTRATHINK_GATEWAY_CODEX_CONTEXT_WINDOW=872000
# ULTRATHINK_GATEWAY_CODEX_INPUT_MAX_TOKENS=0
# ULTRATHINK_GATEWAY_CODEX_COMMAND=/absolute/path/to/codex
```

Port `0` is a launcher setting that asks the operating system for an isolated
port. A raw long-running gateway must use a positive port (4319 by default).

`ULTRATHINK_GATEWAY_CODEX_CONTEXT_WINDOW` is an exact raw-window request and is
clamped to the installed model's catalog maximum. The input limit is only a
gateway ceiling; `0` uses the capability-derived safe budget. See
[`.env.example`](.env.example) for the full reference.

## Shared gateway

The per-session launcher is the normal mode. Shared mode is an API-integration
primitive for an explicit client that needs a stable gateway URL:

```bash
claude-workflow setup --shared
claude-workflow-gateway status
```

The daemon binds to `127.0.0.1:4318` by default. Its state, generated
environment, logs, and traces are owner-only. Codex model-catalog probes and
app-server processes run from that managed state directory. `setup --shared`
checks that the configured Codex working directory and the daemon's state
directory resolve the same Codex executable and login directory. If they
differ, set `ULTRATHINK_GATEWAY_CODEX_COMMAND` to an absolute path and either
unset `CODEX_HOME` or use an absolute path for it.

The manager derives the runtime revision from installed sources, effective user
configuration, and the selected Node.js and Codex executables. An unused
`PATH` entry or a comment-only configuration edit does not make the daemon
stale; selecting a different executable or effective setting does. After
changing a provider, credential, endpoint, model, or executable, run
`claude-workflow-gateway reconcile` or rerun setup. Reconciliation replaces a
stale running daemon but leaves a stopped daemon stopped.

Plain `claude` sessions do not use the shared gateway automatically. To connect
a client, load the daemon's owner-only environment file in a subshell. It
contains the gateway URL, credential, model IDs, and context settings. Do not
print it, copy it, or load it from a shell startup file.

```bash
(
  state_dir="${CLAUDE_WORKFLOW_GATEWAY_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.cache}/claude-workflow}"
  . "$state_dir/claude-workflow-gateway.env" && exec claude
)
```

If your daemon still uses the legacy `~/.cache/ultrathink` directory, use that
path for `state_dir`. Check logs with `claude-workflow-gateway log 100`. Run
`claude-workflow-gateway stop` when you want to shut it down. Shared mode
requires Bash. The per-session launcher does not.

## Linux and WSL

Linux is supported directly. Under WSL, install Node.js, npm, Claude Code,
Codex, and Claude Workflow inside the same Linux distribution. Keep all of the
following on the Linux filesystem under `/home`, not `/mnt` or another DrvFS
mount:

- the repository and `node_modules`;
- your home directory and `~/.claude-workflow.env`;
- any custom `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and the active temporary
  directory (`TMPDIR`, then `TMP`, then `TEMP`, or `/tmp` by default);
- npm's cache and global prefix; and
- shared-gateway state and traces.

Verify that the toolchain resolves to Linux executables:

```bash
command -v node npm claude codex claude-workflow
npm config get cache
npm config get prefix
```

The Claude Code npm package uses the filename `claude.exe` even on Linux.
Use `file -L "$(command -v claude)"` to check the binary behind the link.
A Linux ELF executable on native storage is fine. If you see a Windows PE
executable, install Claude Code inside WSL and check your `PATH`.

Launch, setup, doctor, and config check the working directory, executable
paths, configuration roots, and temporary directory before probing the CLIs.
Use `claude-workflow config --path` to locate your configuration without a probe.
Executable scripts use LF line endings and the test suite covers Bash, zsh,
Linux path handling, Unicode paths, and spaces in installation paths.

## Security boundaries

- Permission bypass is deliberate and is not a sandbox.
- The gateway binds to loopback by default. Non-loopback binds require a shared
  secret.
- A non-Anthropic main route uses a random per-launch gateway credential.
- Missing or incorrect `/v1` credentials, and incorrect credentials supplied
  to `/healthz`, are rate-limited per direct socket peer. Anonymous health
  polling and valid or no-secret loopback traffic do not consume that quota.
  Model and token-count requests instead share a
  configurable process-wide concurrency cap held through complete streaming
  responses; valid requests have no rolling quota.
- Keep provider keys only in the owner-only user configuration. Do not put them
  in repositories, shell history, command arguments, traces, or issue reports.
- Third-party and dedicated gateway credentials are removed from Claude,
  Codex, and native preflight child environments. Anthropic passthrough uses
  Claude's own Anthropic credential.
- Shared-daemon Codex threads receive no native repository workspace or optional
  integrations. The app-server and its threads use the managed state directory
  as a deterministic working directory; repository work goes through Claude
  Code's dynamic tools.

See [SECURITY.md](SECURITY.md) for reporting and the full security model.

## Troubleshooting

Check which versions and routes your shell uses:

```bash
claude-workflow --version
claude --version
codex --version
claude-workflow doctor
claude-workflow config
```

- **Claude reports an effort override:** start a fresh session on the current
  launcher, or run `claude-workflow-gateway reconcile` if you use shared mode.
  Run `/effort status` to see the active effort. A Codex agent's `max` setting
  should not override your Anthropic coordinator.
- **Claude reports `[claude-code:unrecognized_model]`:** check `/model` or
  `/status`. If each distinct selected route still appears by its exact ID and
  requests succeed, the diagnostic is cosmetic: Claude Code accepts only one
  explicit custom-model metadata profile. If a row is absent or requests fail,
  inspect organization-managed `availableModels` and other policy settings.
  Claude Workflow does not bypass organization policy or disguise Codex as an
  Anthropic model.
- **Codex appears to pause for a safety review:** the interactive Codex TUI can
  show a “keep waiting” prompt while an upstream review is buffered. Claude
  Workflow uses `codex app-server`, so that TUI prompt is not rendered. There
  is no supported client setting that bypasses the provider-side review delay.
- **Claude shows an old model or context:** close the session, run
  `claude-workflow config`, and start a new one. Run
  `claude-workflow-gateway reconcile` if you use shared mode.
- **Codex setup fails:** run `claude-workflow doctor`. If the model is absent
  from the catalog, check its spelling against `codex debug models` and update
  the route. If the catalog could not be checked, verify the Codex installation
  and login, then retry. Catalog presence alone does not prove account access.
- **A large review is incomplete:** follow the bounded coverage process in
  `docs/LARGE_FILES_AND_DIFFS.md`; do not infer the contents of a truncated gap.
- **WSL path validation fails:** move the checkout, home, npm cache/prefix, and
  CLI installations to the Linux filesystem.
- **A provider returns 401 or 403:** confirm that the credential belongs to the
  selected product, endpoint, account, and region. Setup deliberately does not
  spend tokens to probe plan entitlement.

Never attach an unredacted environment file, trace, prompt, or API key to an
issue.

## Development

```bash
git clone https://github.com/yshaaban/claude-workflow.git
cd claude-workflow
npm ci
npm run check
npm test
npm run test:package
```

To install your checkout as a standalone global command, run
`npm install --global --install-links .` from that directory.

The tests cover protocol lifecycle, context discovery, cancellation, overload,
streaming, one-call passthrough, large tool results, provider contracts,
installed Claude clean-home flows, WSL safety, packaging, and self-contained
GitHub-tag global installation. Live provider calls are excluded from CI.

CI tests Claude Code 2.1.325 and 2.1.346 with Codex CLI 0.177.3. It also
checks GPT-6.2 tool calls on Claude Code 2.1.325 and Codex CLI 0.171.0.
A separate daily or manually triggered workflow
tests current upstream releases and clean installs from the latest matching
canonical and mirror tags. Its failures report compatibility drift; they do
not change the minimum supported versions. A Windows 2025 job installs Ubuntu
24.04 under WSL 2 and runs the WSL safety contract on its native Linux
filesystem. The hosted Linux matrix is not used as a substitute for WSL.

See [SUPPORT.md](SUPPORT.md) for supported environments and known boundaries.
See [Upstream compatibility](docs/UPSTREAM_COMPATIBILITY.md) for the model,
context, and tool-isolation contracts and their upstream sources.
To test your own accounts, run the [hosted Opus → Astra delegation check](docs/UPSTREAM_COMPATIBILITY.md#verify-hosted-delegation).
It verifies that a worker can read and edit a 12,000-line fixture and return
the result to Opus. It is opt-in and consumes both accounts' usage.

## Upgrade and uninstall

Install the supported GitHub tag and check the version:

```bash
npm install --global --allow-git=root \
  git+https://github.com/yshaaban/claude-workflow.git#v0.7.2
claude-workflow --version
```

Upgrading keeps your saved settings. Before running setup, choose the row
that applies to you:

| Goal | Command |
| --- | --- |
| Keep a supported runner, including a saved GPT-6.2 Astra pin | No change needed |
| Switch to GPT-6.3 Astra and keep your current effort | `claude-workflow config --agents astra` |
| Replace a Sol runner with Astra at low effort | `claude-workflow config --agents astra --effort low` |
| Return to GPT-6.2 Astra if your account lacks GPT-6.3 access | `claude-workflow config --agents gpt-6.2-astra --effort medium` |

If your shell or custom route map selects Sol for agents, change that override
too. The `--agents` option also sets the model for a direct Codex main session.
It leaves an Anthropic coordinator unchanged.

Check the selected route, then start a new session:

```bash
claude-workflow setup
claude-workflow config
```

If setup reports an unsupported CLI, update that CLI using its installation
method and rerun setup. For later configuration changes in shared mode, run
`claude-workflow-gateway reconcile` to refresh a running daemon.

Remove Claude Workflow with:

```bash
claude-workflow-gateway stop
npm uninstall --global @onetool/claude-workflow
```

Uninstalling leaves your user configuration and existing logs in place.

## Project links

[`yshaaban/claude-workflow`](https://github.com/yshaaban/claude-workflow) is the
canonical public repository for releases, issues, pull requests, and private
security reports.
[`soar-capital-systems/claude-workflow`](https://github.com/soar-capital-systems/claude-workflow)
is a synchronized mirror.

- [Releases](https://github.com/yshaaban/claude-workflow/releases)
- [Changelog](CHANGELOG.md)
- [Support policy](SUPPORT.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [MIT License](LICENSE)
