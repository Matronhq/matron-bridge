import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CONNECTORS_EXTRA,
  connectorGateDecision,
  connectorServerId,
  connectorSettingsFragment,
  decodeGatePolicy,
  discoverLocalMcpServerNames,
  encodeGatePolicy,
  hasEnabledConnectors,
  parseConnectorPolicy,
  splitMcpToolName,
  withAlwaysLoad,
} from '../lib/claudeai-connectors.js';
import { buildPrintSessionSettings, connectorGateEntry } from '../lib/permission-prompt.js';
import { buildClaudeSpawnEnv } from '../lib/spawn-env.js';
import { mergeMcpConfigs } from '../lib/mcp-config.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(HERE, '..', 'hooks', 'connector-gate.mjs');
const indexSource = fs.readFileSync(path.join(HERE, '..', 'index.js'), 'utf-8');

const POLICY = { own: ['ask-user', 'show-file'], servers: { claude_ai_Notion: ['notion-fetch', 'notion-search'], claude_ai_Gmail: [] } };

describe('connector names', () => {
  it('maps a display name to the server id Claude Code uses', () => {
    expect(connectorServerId('Notion')).toBe('claude_ai_Notion');
    expect(connectorServerId('Claude Docs')).toBe('claude_ai_Claude_Docs');
    expect(connectorServerId('claude.ai Claude Docs')).toBe('claude_ai_Claude_Docs');
    expect(connectorServerId('claude_ai_Notion')).toBe('claude_ai_Notion');
    expect(connectorServerId('Google Drive')).toBe('claude_ai_Google_Drive');
  });

  it('splits mcp tool names at the first double underscore', () => {
    expect(splitMcpToolName('mcp__claude_ai_Notion__notion-search')).toEqual({ server: 'claude_ai_Notion', tool: 'notion-search' });
    expect(splitMcpToolName('mcp__ask-user__item_create')).toEqual({ server: 'ask-user', tool: 'item_create' });
    expect(splitMcpToolName('Bash')).toBeNull();
    expect(splitMcpToolName(undefined)).toBeNull();
  });
});

describe('parseConnectorPolicy', () => {
  it('turns the config block into per-server tool lists', () => {
    const { servers, warnings } = parseConnectorPolicy({ Notion: { allow: ['notion-search', 'notion-fetch'] }, 'Claude Docs': { allow: ['read'] } });
    expect(servers).toEqual({ claude_ai_Notion: ['notion-fetch', 'notion-search'], claude_ai_Claude_Docs: ['read'] });
    expect(warnings).toEqual([]);
    expect(hasEnabledConnectors({ servers })).toBe(true);
  });

  it('is empty, and not enabled, without a block', () => {
    expect(parseConnectorPolicy(undefined)).toEqual({ servers: {}, warnings: [] });
    expect(hasEnabledConnectors(parseConnectorPolicy({}))).toBe(false);
  });

  it('enables nothing for a connector without an allow list', () => {
    const { servers, warnings } = parseConnectorPolicy({ Gmail: {} });
    expect(servers).toEqual({ claude_ai_Gmail: [] });
    expect(warnings[0]).toMatch(/no "allow" list/);
    expect(hasEnabledConnectors({ servers })).toBe(false);
  });

  it('refuses prefixed and wildcard tool names instead of silently allowing or ignoring them', () => {
    const { servers, warnings } = parseConnectorPolicy({ Notion: { allow: ['mcp__claude_ai_Notion__notion-search', 'notion-*', 'notion-fetch'] } });
    expect(servers.claude_ai_Notion).toEqual(['notion-fetch']);
    expect(warnings).toHaveLength(2);
  });

  it('rejects a block that is not an object', () => {
    expect(parseConnectorPolicy(['Notion']).warnings[0]).toMatch(/must be an object/);
  });
});

describe('connectorGateDecision', () => {
  it('has no opinion on non-MCP tools and the bridge\'s own servers', () => {
    expect(connectorGateDecision('Bash', POLICY)).toBeNull();
    expect(connectorGateDecision('mcp__ask-user__item_create', POLICY)).toBeNull();
    expect(connectorGateDecision('mcp__show-file__show_file', POLICY)).toBeNull();
  });

  it('passes only the listed tools of a listed connector', () => {
    expect(connectorGateDecision('mcp__claude_ai_Notion__notion-search', POLICY)).toBeNull();
    expect(connectorGateDecision('mcp__claude_ai_Notion__notion-fetch', POLICY)).toBeNull();
  });

  it('denies a tool the provider added later, a listed-but-empty connector, and an unlisted connector', () => {
    for (const name of ['mcp__claude_ai_Notion__notion-create-pages', 'mcp__claude_ai_Gmail__send_email', 'mcp__claude_ai_Slack__post']) {
      expect(connectorGateDecision(name, POLICY)).toMatchObject({ decision: 'deny' });
    }
  });

  it('denies any other MCP server, including one from the user\'s own config', () => {
    expect(connectorGateDecision('mcp__webflow__designer_tool', POLICY)).toMatchObject({ decision: 'deny' });
    expect(connectorGateDecision('mcp__plugin_x_y__z', POLICY)).toMatchObject({ decision: 'deny' });
  });

  it('does not let a name that merely starts like an allowed tool through', () => {
    expect(connectorGateDecision('mcp__claude_ai_Notion__notion-search-and-delete', POLICY)).toMatchObject({ decision: 'deny' });
    expect(connectorGateDecision('mcp__claude_ai_Notion', POLICY)).toMatchObject({ decision: 'deny' });
    expect(connectorGateDecision('mcp__claude_ai_Notion__', POLICY)).toMatchObject({ decision: 'deny' });
  });

  it('denies with an unreadable policy (fail closed)', () => {
    expect(connectorGateDecision('mcp__claude_ai_Notion__notion-search', {})).toMatchObject({ decision: 'deny' });
    expect(connectorGateDecision('mcp__claude_ai_Notion__notion-search', null)).toMatchObject({ decision: 'deny' });
  });
});

describe('discoverLocalMcpServerNames', () => {
  it('finds user-scope, project-scope and .mcp.json servers from the workdir up', () => {
    const files = {
      '/home/u/.claude.json': JSON.stringify({ mcpServers: { a: {} }, projects: { '/w/app': { mcpServers: { b: {} } }, '/other': { mcpServers: { nope: {} } } } }),
      '/w/.mcp.json': JSON.stringify({ mcpServers: { c: {} } }),
    };
    const names = discoverLocalMcpServerNames({ cwd: '/w/app', home: '/home/u', readFile: (p) => { if (p in files) return files[p]; throw new Error('ENOENT'); } });
    expect(names).toEqual(['a', 'b', 'c']);
  });

  it('survives missing and malformed files', () => {
    expect(discoverLocalMcpServerNames({ cwd: '/w', home: '/h', readFile: () => '{not json' })).toEqual([]);
  });
});

describe('connectorSettingsFragment', () => {
  it('denies local servers by name but never the bridge\'s own or a connector', () => {
    const f = connectorSettingsFragment({ own: ['ask-user'], policy: POLICY.servers, localNames: ['webflow', 'ask-user', 'claude_ai_Notion'] });
    expect(f.deniedMcpServers).toEqual([{ serverName: 'webflow' }]);
    expect(f.gatePolicy).toEqual({ own: ['ask-user'], servers: POLICY.servers });
  });

  it('round-trips the policy through the hook argument', () => {
    expect(decodeGatePolicy(encodeGatePolicy(POLICY))).toEqual(POLICY);
  });
});

describe('withAlwaysLoad', () => {
  it('marks only the named servers and leaves the input alone', () => {
    const input = { mcpServers: { 'ask-user': { command: 'node' }, browser: { command: 'x' } } };
    const out = withAlwaysLoad(input, ['ask-user', 'show-file']);
    expect(out.mcpServers['ask-user']).toEqual({ command: 'node', alwaysLoad: true });
    expect(out.mcpServers.browser).toEqual({ command: 'x' });
    expect(input.mcpServers['ask-user']).toEqual({ command: 'node' });
  });
});

describe('inline settings', () => {
  const base = { bypass: true, hooksDir: '/h', apiPort: 9802, roomId: 'r1', foreignFlag: '/tmp/f', platform: 'linux' };

  it('is unchanged without connectors', () => {
    const s = buildPrintSessionSettings(base);
    expect(s).not.toHaveProperty('deniedMcpServers');
    expect(JSON.stringify(s)).not.toContain('connector-gate');
    expect(s.hooks.PreToolUse.map((e) => e.matcher)).toEqual(['.*', 'Bash']);
    // Bypass without the foreign gate still adds nothing (the old shape).
    expect(buildPrintSessionSettings({ ...base, foreignFlag: null })).not.toHaveProperty('disableAllHooks');
  });

  it('adds the deny fence and the gate hook, after the foreign gate, in bypass too', () => {
    const fence = connectorSettingsFragment({ own: ['ask-user'], policy: POLICY.servers, localNames: ['webflow'] });
    const s = buildPrintSessionSettings({ ...base, connectors: fence });
    expect(s.deniedMcpServers).toEqual([{ serverName: 'webflow' }]);
    expect(s.hooks.PreToolUse.map((e) => e.matcher)).toEqual(['.*', 'mcp__.*', 'Bash']);
    expect(s.hooks.PreToolUse[1].hooks[0].command).toContain('connector-gate.mjs');
    expect(s.disableAllHooks).toBe(false);
  });

  it('keeps the gate on a session without the foreign flag, and pins hooks on', () => {
    const fence = connectorSettingsFragment({ own: [], policy: {}, localNames: [] });
    const s = buildPrintSessionSettings({ ...base, foreignFlag: null, connectors: fence });
    expect(s.hooks.PreToolUse[0].matcher).toBe('mcp__.*');
    expect(s.disableAllHooks).toBe(false);
    expect(s).not.toHaveProperty('deniedMcpServers');
  });

  it('builds the hook entry in exec form on Windows', () => {
    const e = connectorGateEntry({ hooksDir: 'C:\\h', gatePolicy: POLICY, platform: 'win32', execPath: 'node.exe' });
    expect(e.hooks[0]).toMatchObject({ command: 'node.exe', args: ['C:\\h\\connector-gate.mjs', '--policy', encodeGatePolicy(POLICY)] });
  });
});

describe('tool search', () => {
  const env = (extra = {}, baseEnv = {}) => buildClaudeSpawnEnv({ baseEnv: { PATH: '/usr/bin', ...baseEnv }, roomId: 'r', convoId: 'c', apiPort: 9802, pluginCacheDir: '/p', ...extra });

  it('stays off by default', () => {
    expect(env().ENABLE_TOOL_SEARCH).toBe('false');
  });

  it('is forced on for a connectors session, whatever the operator set', () => {
    expect(env({ claudeaiConnectors: true }).ENABLE_TOOL_SEARCH).toBe('true');
    expect(env({ claudeaiConnectors: true }, { ENABLE_TOOL_SEARCH: 'false' }).ENABLE_TOOL_SEARCH).toBe('true');
    expect(env({ claudeaiConnectors: true }, { ENABLE_TOOL_SEARCH: 'auto:10' }).ENABLE_TOOL_SEARCH).toBe('true');
  });
});

describe('mergeMcpConfigs', () => {
  it('carries no connectors key unless a config has one', () => {
    expect(mergeMcpConfigs({ mcpServers: {} }, null)).not.toHaveProperty('connectors');
  });

  it('merges connectors key by key, overlay winning', () => {
    const m = mergeMcpConfigs({ connectors: { Notion: { allow: ['a'] }, Docs: { allow: ['b'] } } }, { connectors: { Notion: { allow: ['c'] } } });
    expect(m.connectors).toEqual({ Notion: { allow: ['c'] }, Docs: { allow: ['b'] } });
  });
});

describe('index.js wiring (source inspection)', () => {
  const body = (name) => {
    const start = indexSource.indexOf(`function ${name}(`);
    expect(start).toBeGreaterThan(-1);
    return indexSource.slice(start, indexSource.indexOf('\nfunction ', start + 1));
  };

  it('drops --strict-mcp-config only when the session opted in, in both spawn paths', () => {
    expect(indexSource.match(/'--strict-mcp-config'/g)).toHaveLength(2);
    for (const fn of ['createSession', 'createInteractiveSessionForRoom']) {
      const src = body(fn);
      expect(src).toContain("...(connectorsOn ? [] : ['--strict-mcp-config'])");
      expect(src).toContain('claudeaiConnectors: connectorsOn');
      expect(src).toContain('const connectorsOn = CONNECTORS_AVAILABLE && effectiveMcpExtras.includes(CONNECTORS_EXTRA)');
    }
  });

  it('offers the --connectors flag only when a connector lists a tool', () => {
    expect(indexSource).toContain('const KNOWN_MCP_EXTRAS = [...knownMcpExtras(RAW_MCP_CONFIG), ...(CONNECTORS_AVAILABLE ? [CONNECTORS_EXTRA] : [])]');
    expect(CONNECTORS_EXTRA).toBe('connectors');
  });

  it('turns the machine default on from BRIDGE_CLAUDEAI_CONNECTORS=1 only', () => {
    expect(indexSource).toContain("process.env.BRIDGE_CLAUDEAI_CONNECTORS === '1' ? [CONNECTORS_EXTRA] : []");
  });

  it('does not report the Claude-only connectors flag as an active extra of a Codex session', () => {
    expect(indexSource).toContain("(extra !== 'connectors' || !isCodex)");
  });

  it('the spawned config marks the bridge servers alwaysLoad for connectors sessions', () => {
    expect(indexSource).toContain('connectors ? withAlwaysLoad(config, INFRA_ALWAYS_LOAD_SERVERS) : config');
    expect(indexSource).toContain("const INFRA_ALWAYS_LOAD_SERVERS = ['ask-user', 'show-file']");
  });
});

describe('hooks/connector-gate.mjs', () => {
  const run = (toolName, policy = POLICY, args) => {
    const r = spawnSync(process.execPath, [HOOK, ...(args ?? ['--policy', encodeGatePolicy(policy)])], { input: JSON.stringify({ tool_name: toolName }), encoding: 'utf-8' });
    return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null };
  };

  it('stays silent for allowed calls', () => {
    expect(run('mcp__claude_ai_Notion__notion-search').out).toBeNull();
    expect(run('mcp__ask-user__item_create').out).toBeNull();
    expect(run('Read').out).toBeNull();
  });

  it('denies everything else, exit 0', () => {
    for (const name of ['mcp__claude_ai_Notion__notion-create-pages', 'mcp__claude_ai_Gmail__send_email', 'mcp__webflow__x']) {
      const r = run(name);
      expect(r.status).toBe(0);
      expect(r.out.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
    }
  });

  it('fails closed on a missing or corrupt policy, but only for MCP calls', () => {
    expect(run('mcp__claude_ai_Notion__notion-search', null, []).out.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(run('mcp__claude_ai_Notion__notion-search', null, ['--policy', '!!notbase64json']).out.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(run('Read', null, []).out).toBeNull();
  });

  it('denies when its input is unreadable', () => {
    const r = spawnSync(process.execPath, [HOOK, '--policy', encodeGatePolicy(POLICY)], { input: 'not json', encoding: 'utf-8' });
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });
});
