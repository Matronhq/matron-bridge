// claude.ai connectors in bridge Claude sessions: opt-in, allow-list only.
//
// The bridge spawns Claude with --strict-mcp-config, which also blocks the
// account's claude.ai connectors (Notion, Gmail, ...). A session that opts in
// drops that flag and instead fences MCP in two layers (both pinned in the
// inline `--settings`, which outranks the on-disk settings):
//
//   1. `deniedMcpServers` for every local server Claude would otherwise load
//      from ~/.claude.json or a .mcp.json (best effort: names found on disk).
//   2. A PreToolUse hook (hooks/connector-gate.mjs) on every `mcp__` call.
//      It is the enforcement layer, fail-closed: only the bridge's own
//      servers and the tools listed in the `connectors` config pass.
//
// Why a hook and not permission rules: deny always beats allow, so "allow
// these two tools" cannot be written as rules without first knowing every
// other tool name; `allowedMcpServers` cannot admit connectors by name at all
// (see the PR description). The hook sees each call and needs no discovery,
// so a tool a provider adds later stays off until it is listed.
//
// Claude only. Codex threads are not touched: Codex names its tools differently
// and maps apps by opaque ids, so this list cannot drive them (see the PR text).
//
// Config (mcp-config.json / mcp-config.local.json), keyed by the connector's
// name as claude.ai shows it:
//   "connectors": { "Notion": { "allow": ["notion-search", "notion-fetch"] } }

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The pseudo extra that switches the feature on for a session
// (`/start --connectors`, or BRIDGE_CLAUDEAI_CONNECTORS=1 for every session).
export const CONNECTORS_EXTRA = 'connectors';
export const CONNECTOR_SERVER_PREFIX = 'claude_ai_';

// Claude Code names a connector's MCP server `claude_ai_<Name>`, with every
// character outside [A-Za-z0-9_-] in the display name turned into `_`
// ("claude.ai Claude Docs" -> claude_ai_Claude_Docs). Accepts the bare name
// ("Notion"), the display form, or the server id.
export function connectorServerId(name) {
  const bare = String(name ?? '').trim().replace(/^claude(?:\.|_)ai[ _]+/i, '');
  return `${CONNECTOR_SERVER_PREFIX}${bare.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

// Normalise the `connectors` config block to { servers: {id: [tool, ...]},
// warnings }. Tools are bare names; a prefixed `mcp__...` name is dropped with
// a warning (it would never match, and silently ignoring it would read as
// "allowed").
export function parseConnectorPolicy(raw) {
  const servers = {};
  const warnings = [];
  if (raw === undefined || raw === null) return { servers, warnings };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { servers, warnings: ['"connectors" must be an object keyed by connector name; ignoring it'] };
  }
  for (const [name, entry] of Object.entries(raw)) {
    if (name.startsWith('_')) continue; // _comment keys
    const id = connectorServerId(name);
    if (id === CONNECTOR_SERVER_PREFIX) { warnings.push(`connector "${name}" has no usable name; ignoring it`); continue; }
    const allow = entry && typeof entry === 'object' ? entry.allow : undefined;
    if (!Array.isArray(allow)) {
      warnings.push(`connector "${name}" has no "allow" list; none of its tools are enabled`);
      servers[id] = servers[id] || [];
      continue;
    }
    const tools = new Set(servers[id] || []);
    for (const t of allow) {
      if (typeof t !== 'string' || !t.trim() || t.startsWith('mcp__') || t.includes('*')) {
        warnings.push(`connector "${name}": "${t}" is not a bare tool name; ignoring it`);
        continue;
      }
      tools.add(t.trim());
    }
    servers[id] = [...tools].sort();
  }
  return { servers, warnings };
}

// True when at least one connector lists at least one tool.
export function hasEnabledConnectors(policy) {
  return Object.values(policy?.servers || {}).some((tools) => tools.length > 0);
}

// Split `mcp__<server>__<tool>`; null for anything else.
export function splitMcpToolName(toolName) {
  if (typeof toolName !== 'string' || !toolName.startsWith('mcp__')) return null;
  const rest = toolName.slice('mcp__'.length);
  const i = rest.indexOf('__');
  if (i <= 0 || i + 2 >= rest.length) return { server: rest, tool: '' };
  return { server: rest.slice(0, i), tool: rest.slice(i + 2) };
}

// The gate's verdict for one tool call. null = no opinion (the bridge's own
// servers, non-MCP tools, listed connector tools: other gates still apply).
// Otherwise { decision: 'deny', reason }.
export function connectorGateDecision(toolName, policy) {
  const parts = splitMcpToolName(toolName);
  if (!parts) return null;
  const own = new Set(policy?.own || []);
  if (own.has(parts.server)) return null;
  const allowed = policy?.servers && Object.prototype.hasOwnProperty.call(policy.servers, parts.server)
    ? policy.servers[parts.server] : null;
  if (parts.server.startsWith(CONNECTOR_SERVER_PREFIX)) {
    if (allowed && parts.tool && allowed.includes(parts.tool)) return null;
    return { decision: 'deny', reason: `The bridge does not enable ${parts.server}${parts.tool ? `'s ${parts.tool}` : ''} for this session. Only connector tools listed in the bridge's "connectors" config are allowed.` };
  }
  return { decision: 'deny', reason: `The bridge does not enable the MCP server ${parts.server} in sessions that use claude.ai connectors. Only the bridge's own servers and listed connector tools are allowed.` };
}

// Server names Claude Code would load on its own from user and project
// config, found on disk. Best effort, used only to keep them from loading
// (the hook still blocks their calls). Reads the user-scope and per-project
// entries of ~/.claude.json and .mcp.json in the workdir and its parents.
export function discoverLocalMcpServerNames({ cwd, home = os.homedir(), readFile = (p) => fs.readFileSync(p, 'utf-8') } = {}) {
  const names = new Set();
  const read = (p) => { try { return JSON.parse(readFile(p)); } catch { return null; } };
  const take = (obj) => {
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) for (const n of Object.keys(obj)) names.add(n);
  };
  const dirs = [];
  for (let d = cwd ? path.resolve(cwd) : null; d; ) {
    dirs.push(d);
    const up = path.dirname(d);
    d = up === d ? null : up;
  }
  const user = read(path.join(home, '.claude.json'));
  take(user?.mcpServers);
  for (const d of dirs) {
    take(user?.projects?.[d]?.mcpServers);
    take(read(path.join(d, '.mcp.json'))?.mcpServers);
  }
  return [...names].sort();
}

// The pieces a connectors session adds to its inline `--settings`.
//   own:        the bridge's own server names (generated mcp config)
//   policy:     parseConnectorPolicy(...).servers
//   localNames: discoverLocalMcpServerNames(...)
// Returns { deniedMcpServers, gateArgs }; gateArgs is the single `--policy`
// value for hooks/connector-gate.mjs.
export function connectorSettingsFragment({ own = [], policy = {}, localNames = [] } = {}) {
  const ownSet = new Set(own);
  const denied = localNames.filter((n) => !ownSet.has(n) && !n.startsWith(CONNECTOR_SERVER_PREFIX));
  return {
    deniedMcpServers: denied.map((serverName) => ({ serverName })),
    gatePolicy: { own: [...ownSet].sort(), servers: policy },
  };
}

// Encode/decode the policy for the hook's command line (one shell-safe token).
export function encodeGatePolicy(policy) {
  return Buffer.from(JSON.stringify(policy), 'utf-8').toString('base64url');
}
export function decodeGatePolicy(token) {
  return JSON.parse(Buffer.from(String(token), 'base64url').toString('utf-8'));
}

// The bridge's own servers stay fully loaded under tool search: `alwaysLoad`
// is Claude Code's per-server switch for that. Applied only to connector
// sessions' generated config; the default config is untouched.
export function withAlwaysLoad(config, names) {
  const want = new Set(names);
  const servers = {};
  for (const [name, srv] of Object.entries(config?.mcpServers || {})) {
    servers[name] = want.has(name) && srv && typeof srv === 'object' ? { ...srv, alwaysLoad: true } : srv;
  }
  return { ...config, mcpServers: servers };
}
