#!/usr/bin/env node
// PreToolUse hook the bridge adds (inline --settings) to Claude sessions that
// use claude.ai connectors, on every `mcp__` call. Fail CLOSED: it denies
// anything that is not one of the bridge's own servers or a connector tool
// listed in the bridge's "connectors" config, and prints nothing for allowed
// calls so the other gates still run. An unreadable policy denies every MCP
// call that is not provably the bridge's own.
//
// The policy is baked into the hook command at spawn (`--policy <base64url>`),
// never read from the environment or a file the session can edit.
import { connectorGateDecision, decodeGatePolicy, splitMcpToolName } from '../lib/claudeai-connectors.js';
import { readStdinText } from './hook-util.mjs';

function policyFromArgv(argv) {
  const i = argv.indexOf('--policy');
  if (i < 0 || !argv[i + 1]) return null;
  try { return decodeGatePolicy(argv[i + 1]); } catch { return null; }
}

function deny(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

async function main() {
  let toolName;
  try {
    toolName = JSON.parse(await readStdinText())?.tool_name;
  } catch {
    return deny('The bridge could not read this tool call, so it was not allowed.');
  }
  if (!splitMcpToolName(toolName)) return null;
  const policy = policyFromArgv(process.argv.slice(2));
  if (!policy) return deny('The bridge connector policy could not be read, so this MCP call was not allowed.');
  const verdict = connectorGateDecision(toolName, policy);
  return verdict ? deny(verdict.reason) : null;
}

let output;
try {
  output = await main();
} catch {
  output = deny('The bridge connector gate failed, so this MCP call was not allowed.');
}
if (output) process.stdout.write(JSON.stringify(output));
process.exit(0);
