Autonomy report: Slice 4: MCP Stdio &amp; ACP v1 Runner Hardening (GOAL-2026-12-ro-parity-mcp-and-acp-runner)
===============================================================================

> Grant: Description unavailable (AUT-0001) in Slice 4: MCP Stdio &amp; ACP v1 Runner Hardening (GOAL-2026-12-ro-parity-mcp-and-acp-runner) — goal.json authority: no usable description recorded, started 2026-12-03T04:01:00.555Z by Rodney Willis
> Plan: Ro Parity Hardening Batch 1 (.gdd/plans/2026-12-ro-parity-hardening-batch-1.md), approved by Rodney Willis
> Generated from the goal's events and graph at 2026-12-03T14:54:07.296Z. Never edited; regenerated at close and at acceptance.

## Decisions the agent made (0)

_None._

## Waivers (0)

_None._

## Amendments and the reviewer's verdict (0)

_None._

## Escalations to a person (1)

- The certifier listed a scope gap: "\`ro run\` CLI flags (\`--role\`, \`--harness\`, \`--brief\`, \`--brief-file\`, \`--goal\`, \`--node\`, \`--dry-run\`) and \`.ro/models.json\` rung fields (\`model\`, \`reasoning\`, \`brief\_transport\`) are omitted from \`Input forms\` despite being core user inputs in \[commands.rs\](file:///Users/rodneywillis/development/ro-core/crates/ro-cli/src/commands.rs\#L2121-L2161) and \`O-22f913de\`.". Does the scope the goal's Input forms state stand? (DEC-0001) in Slice 4: MCP Stdio &amp; ACP v1 Runner Hardening (GOAL-2026-12-ro-parity-mcp-and-acp-runner) (material_intent_change): The certifier listed a scope gap: "\`ro run\` CLI flags (\`--role\`, \`--harness\`, \`--brief\`, \`--brief-file\`, \`--goal\`, \`--node\`, \`--dry-run\`) and \`.ro/models.json\` rung fields (\`model\`, \`reasoning\`, \`brief\_transport\`) are omitted from \`Input forms\` despite being core user inputs in \[commands.rs\](file:///Users/rodneywillis/development/ro-core/crates/ro-cli/src/commands.rs\#L2121-L2161) and \`O-22f913de\`.". Does the scope the goal's Input forms state stand? — The scope stands as stated, answered by undefined

## Findings (4)

- ACP v1 stdio runner pipes child stderr without draining it during the session, deadlocking whenever an agent writes &gt;64 KiB to stderr. (FIND-0001) in Slice 4: MCP Stdio &amp; ACP v1 Runner Hardening (GOAL-2026-12-ro-parity-mcp-and-acp-runner) resolved: ACP v1 stdio runner pipes child stderr without draining it during the session, deadlocking whenever an agent writes &gt;64 KiB to stderr.
- ACP v1 response loops confuse incoming agent-to-client JSON-RPC requests with responses when id matches expected\_id/prompt\_id while initialize advertises unimplemented clientCapabilities.fs. (FIND-0002) in Slice 4: MCP Stdio &amp; ACP v1 Runner Hardening (GOAL-2026-12-ro-parity-mcp-and-acp-runner) resolved: ACP v1 response loops confuse incoming agent-to-client JSON-RPC requests with responses when id matches expected\_id/prompt\_id while initialize advertises unimplemented clientCapabilities.fs.
- handle\_acp\_request\_permission rejects standard ACP v1 toolCall.kind values "delete" and "move" as unrecognized for writable AgentRole::Coder. (FIND-0003) in Slice 4: MCP Stdio &amp; ACP v1 Runner Hardening (GOAL-2026-12-ro-parity-mcp-and-acp-runner) resolved: handle\_acp\_request\_permission rejects standard ACP v1 toolCall.kind values "delete" and "move" as unrecognized for writable AgentRole::Coder.
- ACP v1 read-only sessions unconditionally send session/set\_config\_option value="plan" whenever session/new advertises category="mode", ignoring configOptions\[\].options and fatally aborting sessions against agents whose mode options do not include "plan". (FIND-0004) in Slice 4: MCP Stdio &amp; ACP v1 Runner Hardening (GOAL-2026-12-ro-parity-mcp-and-acp-runner) resolved: ACP v1 read-only sessions unconditionally send session/set\_config\_option value="plan" whenever session/new advertises category="mode", ignoring configOptions\[\].options and fatally aborting sessions against agents whose mode options do not include "plan".

