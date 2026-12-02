#!/usr/bin/env node
// Process designer: Rodney Willis
// The runnable entry point. Everything the app does lives in lib/ and
// client/; this file only parses argv and calls serve().
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { openBrowser } from "../lib/browser.mjs";
import { readPort } from "../lib/port.mjs";
import { serve } from "../lib/server.mjs";

// governs: none
function flag(argv, name, fallback) {
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    process.stderr.write(`--${name} requires a value\n`);
    process.exit(1);
  }
  return value;
}

// governs: B-18250656, B-be1c29d8
const rawArgv = process.argv.slice(2);
// governs: B-18250656, B-be1c29d8
const argv = rawArgv[0] === "--workspace" && rawArgv[2] === "--app-subcommand" && rawArgv[3] === "app"
  ? [...rawArgv.slice(0, 2), ...rawArgv.slice(4)]
  : rawArgv[0] === "--app-subcommand" && rawArgv[1] === "app"
    ? rawArgv.slice(2)
    : rawArgv;
// governs: B-18250656
const requested = readPort(argv);
// governs: B-18250656
if (requested.kind === "missing") {
  process.stderr.write("--port requires a value\n");
  process.exit(1);
}
// governs: B-18250656
if (requested.kind === "invalid") {
  process.stderr.write("--port must be a whole number from 0 to 65535\n");
  process.exit(1);
}
// governs: B-18250656, B-8ebe1680
const port = requested.kind === "port" ? requested.port : 4180;
// governs: none
const workspace = resolve(flag(argv, "workspace", process.cwd()));
// governs: none
const open = !argv.includes("--no-open");

// governs: B-13eb338b
if (!existsSync(workspace)) {
  process.stderr.write(`workspace does not exist: ${workspace}\n`);
  process.exit(1);
}
// governs: none
if (!existsSync(resolve(workspace, ".gdd-controller/gdd.mjs"))) {
  process.stderr.write(`${workspace} has no .gdd-controller — this is not a GDD workspace\n`);
  process.exit(1);
}

// governs: B-7fc52f3f
serve(workspace, port, { onListening: open ? (url) => openBrowser(url) : undefined });
