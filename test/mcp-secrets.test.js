import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildMcpServers, mcpExtrasCatalogue } from '../lib/mcp-config.js';
import { codexMcpConfig, codexMcpPlan } from '../lib/codex-mcp.js';
import { buildClaudeSpawnEnv } from '../lib/spawn-env.js';
import {
  createMcpSecretStore, isValidSecretName, referencedSecretNames, secretEnvVar, validateMcpExtras,
} from '../lib/mcp-secrets.js';

const EXEC = fileURLToPath(new URL('../bin/mcp-secret-exec.js', import.meta.url));
// The only value any test handles; not a real credential.
const DUMMY = 'dummy-token-value-123';

const CONFIG = Object.freeze({
  mcpServers: { 'ask-user': { command: 'node', args: ['./ask-user.js'] } },
  mcpExtras: {
    ci: {
      _meta: { description: 'CI helper', ram: 90, needsSecret: true },
      ci: { command: 'node', args: ['/srv/ci/server.js'], env: { CI_TOKEN: { secret: 'ci-token' }, REGION: 'eu' } },
    },
    remote: {
      docs: { type: 'http', url: 'https://mcp.example.test/mcp', bearerToken: { secret: 'docs-token' } },
    },
    plain: { tool: { command: 'node', args: ['./tool.js'] } },
  },
});

const storeWith = (...names) => ({ has: (n) => names.includes(n), fileFor: (n) => `/store/${n}` });

describe('secret refs in extras', () => {
  it('stdio: starts through the wrapper with file paths, and no value or ref object reaches the config', () => {
    const { config, extras, skipped } = buildMcpServers({ baseConfig: CONFIG, extras: ['ci'], secrets: storeWith('ci-token'), askUserBaseDir: '/b' });
    expect(extras).toEqual(['ci']);
    expect(skipped).toEqual([]);
    const ci = config.mcpServers.ci;
    expect(ci.command).toBe('node');
    expect(ci.args).toEqual([expect.stringMatching(/bin\/mcp-secret-exec\.js$/), '--env', 'CI_TOKEN=/store/ci-token', '--', 'node', '/srv/ci/server.js']);
    expect(ci.env).toEqual({ REGION: 'eu' });
    expect(JSON.stringify(config)).not.toContain('"secret"');
  });

  it('a missing secret skips the whole extra and reports it, without dropping the others', () => {
    const { config, extras, skipped } = buildMcpServers({ baseConfig: CONFIG, extras: ['ci', 'plain'], secrets: storeWith(), askUserBaseDir: '/b' });
    expect(extras).toEqual(['plain']);
    expect(skipped).toEqual([{ extra: 'ci', missing: ['ci-token'] }]);
    expect(Object.keys(config.mcpServers).sort()).toEqual(['ask-user', 'tool']);
  });

  it('with no secret store at all, an extra that names a secret is skipped', () => {
    const { skipped } = buildMcpServers({ baseConfig: CONFIG, extras: ['remote'] });
    expect(skipped).toEqual([{ extra: 'remote', missing: ['docs-token'] }]);
  });

  it('Claude HTTP: the bearer token is a header naming an environment variable', () => {
    const { config, bearerEnv } = buildMcpServers({ baseConfig: CONFIG, extras: ['remote'], secrets: storeWith('docs-token') });
    expect(config.mcpServers.docs.headers).toEqual({ Authorization: `Bearer \${${secretEnvVar('docs-token')}}` });
    expect(config.mcpServers.docs.bearerToken).toBeUndefined();
    expect(bearerEnv).toEqual({ MATRON_MCP_SECRET_DOCS_TOKEN: 'docs-token' });
  });

  it('the value only ever reaches the child environment, never argv', () => {
    const env = buildClaudeSpawnEnv({ roomId: 'r', apiPort: 1, extraEnv: { MATRON_MCP_SECRET_DOCS_TOKEN: DUMMY } });
    expect(env.MATRON_MCP_SECRET_DOCS_TOKEN).toBe(DUMMY);
    expect(buildClaudeSpawnEnv({ roomId: 'r', apiPort: 1 })).not.toHaveProperty('MATRON_MCP_SECRET_DOCS_TOKEN');
  });

  it('a ref outside an extra is dropped, not passed on as an object', () => {
    const cfg = { mcpServers: { 'ask-user': CONFIG.mcpServers['ask-user'], bad: { command: 'x', env: { T: { secret: 'a' } } } }, mcpExtras: {} };
    expect(Object.keys(buildMcpServers({ baseConfig: cfg, secrets: storeWith('a') }).config.mcpServers)).toEqual(['ask-user']);
  });
});

describe('unchanged by default', () => {
  const NO_REFS = { mcpServers: CONFIG.mcpServers, mcpExtras: { plain: CONFIG.mcpExtras.plain } };
  it('a config without refs or metadata builds exactly what it did', () => {
    const { config, extras, skipped, bearerEnv } = buildMcpServers({ baseConfig: NO_REFS, extras: ['plain'], askUserBaseDir: '/b' });
    expect(config).toEqual({ mcpServers: { 'ask-user': { command: 'node', args: ['/b/ask-user.js'] }, tool: { command: 'node', args: ['./tool.js'] } } });
    expect(extras).toEqual(['plain']);
    expect(skipped).toEqual([]);
    expect(bearerEnv).toEqual({});
  });
  it('a store passed with nothing to resolve changes nothing', () => {
    const a = buildMcpServers({ baseConfig: NO_REFS, extras: ['plain'], askUserBaseDir: '/b' });
    const b = buildMcpServers({ baseConfig: NO_REFS, extras: ['plain'], askUserBaseDir: '/b', secrets: storeWith() });
    expect(b.config).toEqual(a.config);
  });
});

describe('Codex', () => {
  const opts = { baseConfig: CONFIG, bridgeDir: '/bridge', roomId: 'r', apiPort: 9802, nodePath: '/node/bin/node' };
  it('stdio: same wrapper, run with the node binary, file paths only', () => {
    const { mcp_servers } = codexMcpConfig({ ...opts, extras: ['ci'], secrets: storeWith('ci-token') });
    expect(mcp_servers.ci.command).toBe('/node/bin/node');
    expect(mcp_servers.ci.args).toContain('CI_TOKEN=/store/ci-token');
    expect(mcp_servers.ci.env).toEqual({ REGION: 'eu' });
    expect(JSON.stringify(mcp_servers)).not.toContain('"secret"');
  });
  it('HTTP: bearer_token_env_var, with the variable to fill reported', () => {
    const plan = codexMcpPlan({ ...opts, extras: ['remote'], secrets: storeWith('docs-token') });
    expect(plan.config.mcp_servers.docs.bearer_token_env_var).toBe('MATRON_MCP_SECRET_DOCS_TOKEN');
    expect(plan.config.mcp_servers.docs.http_headers).toEqual({});
    expect(plan.env).toEqual({ MATRON_MCP_SECRET_DOCS_TOKEN: 'docs-token' });
  });
  it('a missing secret skips the extra', () => {
    const plan = codexMcpPlan({ ...opts, extras: ['remote', 'plain'], secrets: storeWith() });
    expect(plan.skipped).toEqual([{ extra: 'remote', missing: ['docs-token'] }]);
    expect(Object.keys(plan.config.mcp_servers).sort()).toEqual(['ask-user', 'tool']);
  });
  it('default output is the same shape as before', () => {
    const r = codexMcpConfig({ ...opts, extras: ['plain'] });
    expect(Object.keys(r)).toEqual(['mcp_servers']);
  });
});

describe('catalogue metadata', () => {
  it('_meta is not a server, and is exposed with needsSecret derived from refs', () => {
    expect(Object.keys(buildMcpServers({ baseConfig: CONFIG, extras: ['ci'], secrets: storeWith('ci-token') }).config.mcpServers)).not.toContain('_meta');
    expect(mcpExtrasCatalogue(CONFIG)).toEqual([
      { name: 'ci', description: 'CI helper', ram: 90, needsSecret: true },
      { name: 'remote', description: null, ram: null, needsSecret: true },
      { name: 'plain', description: null, ram: null, needsSecret: false },
    ]);
  });
  it('validates metadata and refs', () => {
    const bad = { mcpServers: {}, mcpExtras: {
      a: { _meta: { description: 3, ram: -1, needsSecret: 'yes' } },
      b: { s: { url: 'u', bearerToken: 'literal' } },
      c: { s: { command: 'x', env: { T: { secret: 'Bad_Name' } } } },
    } };
    expect(validateMcpExtras(bad)).toHaveLength(5);
    expect(validateMcpExtras(CONFIG)).toEqual([]);
  });
  it('lists the names a store_as may take', () => {
    expect(referencedSecretNames(CONFIG).sort()).toEqual(['ci-token', 'docs-token']);
  });
});

describe('secret store', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-secrets-')), 'store');
  it('writes a 0600 file in a 0700 directory and reads it back', () => {
    const store = createMcpSecretStore({ dir });
    expect(store.has('ci-token')).toBe(false);
    const p = store.write('ci-token', `${DUMMY}\n`);
    expect(fs.statSync(p).mode & 0o777).toBe(0o600);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(store.has('ci-token')).toBe(true);
    expect(store.read('ci-token')).toBe(DUMMY);
  });
  it('refuses names that could leave the directory', () => {
    const store = createMcpSecretStore({ dir });
    for (const n of ['../x', 'a/b', '', 'A', 'a_b', '.hidden']) {
      expect(isValidSecretName(n)).toBe(false);
      expect(() => store.write(n, 'v')).toThrow();
      expect(store.has(n)).toBe(false);
    }
  });
});

describe('bin/mcp-secret-exec.js', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-exec-'));
  const file = path.join(tmp, 'tok');
  fs.writeFileSync(file, `${DUMMY}\n`, { mode: 0o600 });
  const printEnv = ['-e', 'process.stdout.write(process.env.CI_TOKEN || "unset")'];

  it('hands the value to the server environment only, trailing newline removed', () => {
    const argv = [EXEC, '--env', `CI_TOKEN=${file}`, '--', 'node', ...printEnv];
    expect(argv.join(' ')).not.toContain(DUMMY);
    const r = spawnSync(process.execPath, argv, { encoding: 'utf-8' });
    expect(r.stdout).toBe(DUMMY);
    expect(r.status).toBe(0);
  });
  it('does not start the server with a missing or empty secret', () => {
    const r = spawnSync(process.execPath, [EXEC, '--env', `CI_TOKEN=${path.join(tmp, 'none')}`, '--', 'node', ...printEnv], { encoding: 'utf-8' });
    expect(r.status).toBe(3);
    expect(r.stdout).toBe('');
    expect(r.stderr).not.toContain(DUMMY);
  });
});
