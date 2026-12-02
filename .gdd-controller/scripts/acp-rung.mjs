#!/usr/bin/env node
// Process designer: Rodney Willis
// Thin ACP v1 stdio runner entrypoint invoked by rung.sh using NODE_BIN.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createAcpAdapter, createDescribedAcpAdapter, readAcpRungEnv } from "../lib/acp-adapters.mjs";
import { runAcpTurn } from "../lib/acp.mjs";

// governs: B-bdadafc5, B-9eb0f797, B-6f8ed47f, B-26ab1999, B-351761cb, B-c6d58b95, B-dbffe079
async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const cfg = readAcpRungEnv(null, { dryRun });
  const adapter = cfg.description
    ? createDescribedAcpAdapter(cfg.provider, cfg.description)
    : createAcpAdapter(cfg.provider);
  if (dryRun) {
    const out = await runAcpTurn({
      adapter,
      command: cfg.command,
      workspace: cfg.workspace,
      briefDir: cfg.briefDir ?? "",
      model: cfg.model,
      reasoning: cfg.reasoning,
      role: cfg.role,
      sandbox: cfg.sandbox,
      controllerEnabled: cfg.controllerEnabled,
      dryRun: true,
      runnerInvocation: [process.execPath, fileURLToPath(import.meta.url)],
    });
    process.stdout.write(`${out.commandLine}\n`);
    return;
  }
  const prompt = readFileSync(cfg.promptFile, "utf8");
  await runAcpTurn({
    adapter,
    command: cfg.command,
    workspace: cfg.workspace,
    briefDir: cfg.briefDir ?? "",
    prompt,
    model: cfg.model,
    reasoning: cfg.reasoning,
    role: cfg.role,
    sandbox: cfg.sandbox,
    controllerEnabled: cfg.controllerEnabled,
    metaFile: cfg.metaFile,
    onStdout: (chunk) => process.stdout.write(chunk),
    onStderr: (chunk) => process.stderr.write(chunk),
  });
}

// governs: B-bdadafc5
main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`acp-rung.mjs: ${message}\n`);
  process.exitCode = 1;
});
