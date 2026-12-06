// Pure helpers for assembling per-session MCP configuration. Kept separate
// from index.js so they're side-effect-free and testable.
//
// Two-section layout on disk (`mcp-config.json`):
//   `mcpServers` — always-on servers (e.g. ask-user)
//   `mcpExtras`  — opt-in groups keyed by name (e.g. `browser`)
//
// `buildMcpServers` merges the base set with whichever extras were requested
// for a session, optionally applying the macOS xvfb-run unwrapper.
// `extractMcpExtraFlags` strips recognised `--<name>` flags from a tokenised
// command line and returns both the extras and the remaining positional
// tokens, so callers can keep their existing positional-arg handling.

import { macifyMcpServers } from './mcp-config-mac.js';
import { withNamedNodeCommands } from './named-node.js';
import { fileURLToPath } from 'node:url';
import { isSecretRef, secretEnvVar, serverSecretRefs } from './mcp-secrets.js';

const SECRET_EXEC = fileURLToPath(new URL('../bin/mcp-secret-exec.js', import.meta.url));

// An extra is a map of server name -> server definition, plus an optional
// `_meta` entry that describes the extra for a catalogue and is not a server:
//   description: string, ram: rough MB per session, needsSecret: boolean.
// With no `_meta` the group is returned as it is.
function extraServers(group) {
  if (!group || typeof group !== 'object' || !('_meta' in group)) return group || {};
  const { _meta: _ignored, ...servers } = group;
  return servers;
}

// What a later apps page can show for each extra. `needsSecret` is true when
// declared or when any server in the group refers to a secret.
export function mcpExtrasCatalogue(baseConfig) {
  return Object.entries(baseConfig?.mcpExtras || {}).map(([name, group]) => {
    const meta = group && typeof group === 'object' && group._meta && typeof group._meta === 'object' ? group._meta : {};
    const refs = Object.values(extraServers(group)).flatMap(serverSecretRefs);
    return {
      name,
      description: typeof meta.description === 'string' ? meta.description : null,
      ram: Number.isFinite(meta.ram) && meta.ram >= 0 ? meta.ram : null,
      needsSecret: meta.needsSecret === true || refs.length > 0,
    };
  });
}

// Replace secret refs with something that carries no value. stdio: the server
// starts through bin/mcp-secret-exec.js, which reads each secret's file when
// the server starts. HTTP: the bearer token becomes an Authorization header
// that names an environment variable (Claude expands it) or, for Codex, a
// `bearerTokenEnvVar` the Codex mapping turns into bearer_token_env_var.
// Returns the servers and { VAR: secretName } for the bearer variables the
// caller must put in the agent process's environment.
function materializeSecretRefs(servers, secrets, agent) {
  const bearerEnv = {};
  let out = servers;
  for (const [name, srv] of Object.entries(servers)) {
    if (serverSecretRefs(srv).length === 0) continue;
    if (out === servers) out = { ...servers };
    let next = { ...srv };
    if (isSecretRef(srv.bearerToken)) {
      const variable = secretEnvVar(srv.bearerToken.secret);
      bearerEnv[variable] = srv.bearerToken.secret;
      delete next.bearerToken;
      if (agent === 'codex') next.bearerTokenEnvVar = variable;
      else next.headers = { ...(srv.headers || {}), Authorization: `Bearer \${${variable}}` };
    }
    const pairs = [];
    const env = {};
    for (const [k, v] of Object.entries(srv.env || {})) {
      if (isSecretRef(v)) pairs.push('--env', `${k}=${secrets.fileFor(v.secret)}`);
      else env[k] = v;
    }
    if (srv.env) next.env = env;
    if (pairs.length) {
      next = { ...next, command: 'node', args: [SECRET_EXEC, ...pairs, '--', srv.command, ...(srv.args || [])] };
      if (Object.keys(env).length === 0) delete next.env;
    }
    out[name] = next;
  }
  return { servers: out, bearerEnv };
}

// The set of valid extra names is derived from the merged config's
// `mcpExtras` keys (committed mcp-config.json + the gitignored
// mcp-config.local.json overlay), so adding an extra block automatically
// enables its `--<name>` flag. Callers pass the result to
// extractMcpExtraFlags.
export function knownMcpExtras(baseConfig) {
  return Object.keys(baseConfig?.mcpExtras || {});
}

// Shallow-merge a gitignored machine-local overlay into the committed config.
// Always returns a fresh object (overlay may be null) so callers can never
// mutate the input. Overlay `mcpServers`/`mcpExtras` entries win key-by-key.
export function mergeMcpConfigs(base, overlay) {
  return {
    ...base,
    mcpServers: { ...(base?.mcpServers || {}), ...(overlay?.mcpServers || {}) },
    mcpExtras: { ...(base?.mcpExtras || {}), ...(overlay?.mcpExtras || {}) },
  };
}

// Parse the comma-separated MCP_DEFAULT_EXTRAS env value into a clean list.
// Validation against the known names happens in index.js, where the merged
// config is available, so a typo is warned about once at boot.
export function parseDefaultExtras(value) {
  if (!value) return [];
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

// `share` is opt-in: OFF by default, ON only when SHOW_FILE_DEFAULT_ON=1 is
// set in the session's environment. The per-session `--share` flag
// (EXTRA_FLAG_TO_NAME above) still forces it on regardless of this default.
export function resolveDefaultExtras(envVal) {
  return envVal === '1' ? ['share'] : [];
}

export function effectiveExtras(resolvedExtras, defaultExtras) {
  return Array.from(new Set([...resolvedExtras, ...defaultExtras]));
}

// Mobile clients frequently auto-correct a leading `--` into a single
// em-dash (—) or en-dash (–), so a user typing `--browser` actually sends
// `—browser`. Normalise any run of leading unicode dashes back to `--` before
// matching, so the auto-corrected forms are still recognised. The ORIGINAL
// token is preserved in `rest` when it isn't a flag, so positional args are
// untouched.
const LEADING_UNICODE_DASHES = /^[‐‑‒–—―]+/;

// Strip recognised `--<name>` flags from a tokenised command line. `knownNames`
// is the list from knownMcpExtras(). A Set membership test (not object lookup)
// keeps prototype names like `__proto__`/`constructor` from matching. The
// ORIGINAL token is preserved in `rest` when it isn't a flag.
export function extractMcpExtraFlags(tokens, knownNames = []) {
  const known = new Set(knownNames);
  const extras = [];
  const rest = [];
  for (const tok of tokens) {
    const m = /^--(.+)$/.exec(tok.replace(LEADING_UNICODE_DASHES, '--'));
    if (m && known.has(m[1])) extras.push(m[1]);
    else rest.push(tok);
  }
  return { extras, rest };
}

// Per-session permission-mode flag (spec 2026-08-10-auto-permission-mode):
// `--bypass` restores the old --dangerously-skip-permissions spawn for this
// session; `--auto` explicitly returns to the default auto-permission spawn
// (needed so /restart can undo a persisted bypass). Neither present → null,
// so callers can fall back to the carried/persisted bypassMode. A Map is not
// needed here (two fixed flags), but unicode-dash normalization is — same
// mobile-autocorrect problem as --browser.
export function extractBypassFlag(tokens) {
  let bypass = null;
  const rest = [];
  for (const tok of tokens) {
    const normalised = tok.replace(LEADING_UNICODE_DASHES, '--');
    if (normalised === '--bypass') bypass = true;
    else if (normalised === '--auto') bypass = false;
    else rest.push(tok);
  }
  return { bypass, rest };
}

// Resolve the `ask-user` server's relative arg against the supplied directory
// so the generated config is portable; callers pass the bridge install dir.
function resolveAskUser(servers, askUserBaseDir) {
  // servers is always the caller's `{ ...base }` spread, never null.
  if (!servers['ask-user'] || !askUserBaseDir) return servers;
  const out = { ...servers };
  const src = out['ask-user'];
  out['ask-user'] = {
    ...src,
    args: (src.args || []).map((a, i) =>
      i === 0 && a === './ask-user.js' ? `${askUserBaseDir}/ask-user.js` : a,
    ),
  };
  return out;
}

function resolveShowFile(servers, askUserBaseDir) {
  if (!servers['show-file'] || !askUserBaseDir) return servers;
  const out = { ...servers };
  const src = out['show-file'];
  out['show-file'] = {
    ...src,
    args: (src.args || []).map((a, i) =>
      i === 0 && a === './show-file-mcp.js' ? `${askUserBaseDir}/show-file-mcp.js` : a,
    ),
  };
  return out;
}

// Resolve `./`-relative server commands (e.g. ./hooks/xvfb-wrap.sh) against
// the bridge install dir. claude is spawned with the SESSION workdir as its
// cwd, so a relative command left in the generated config would ENOENT for
// every session outside the repo.
//
// Args that point into the bridge's own `./node_modules/` are resolved the
// same way. The browser extra runs chrome-devtools-mcp from the copy the
// bridge installed from its lockfile (an exact, reviewed version), not one
// fetched by name when the session starts, so its script path must reach the
// bridge's node_modules wherever the session runs.
const BRIDGE_NODE_MODULES = './node_modules/';

function resolveRelativeCommands(servers, baseDir) {
  if (!baseDir) return servers;
  const out = {};
  for (const [name, srv] of Object.entries(servers)) {
    if (!srv || typeof srv !== 'object') { out[name] = srv; continue; }
    let next = srv;
    if (typeof srv.command === 'string' && srv.command.startsWith('./')) {
      next = { ...next, command: `${baseDir}/${srv.command.slice(2)}` };
    }
    if (Array.isArray(srv.args) && srv.args.some(a => typeof a === 'string' && a.startsWith(BRIDGE_NODE_MODULES))) {
      next = {
        ...next,
        args: srv.args.map(a => (typeof a === 'string' && a.startsWith(BRIDGE_NODE_MODULES)) ? `${baseDir}/${a.slice(2)}` : a),
      };
    }
    out[name] = next;
  }
  return out;
}

export function buildMcpServers({
  baseConfig,
  extras = [],
  platform = process.platform,
  askUserBaseDir = null,
  execPath = process.execPath,
  // { has(name), fileFor(name) } from lib/mcp-secrets.js. Without it, an extra
  // that names a secret counts as missing it.
  secrets = null,
  agent = 'claude',
} = {}) {
  const base = baseConfig?.mcpServers || {};
  const extrasMap = baseConfig?.mcpExtras || {};
  // A secret ref outside an extra has nothing to resolve it: drop the server
  // rather than hand the agent a ref object as if it were a value.
  let servers = Object.fromEntries(Object.entries(base).filter(([, s]) => serverSecretRefs(s).length === 0));
  const requested = [...new Set(extras)].filter(e => Object.prototype.hasOwnProperty.call(extrasMap, e)).sort();
  const sorted = [];
  // Extras left out because a secret they name has not been stored yet.
  const skipped = [];
  for (const ex of requested) {
    const group = extraServers(extrasMap[ex]);
    const missing = [...new Set(Object.values(group).flatMap(serverSecretRefs))].filter(n => !secrets?.has(n));
    if (missing.length) { skipped.push({ extra: ex, missing }); continue; }
    sorted.push(ex);
    Object.assign(servers, group);
  }
  servers = resolveAskUser(servers, askUserBaseDir);
  servers = resolveShowFile(servers, askUserBaseDir);
  servers = resolveRelativeCommands(servers, askUserBaseDir);
  const materialized = materializeSecretRefs(servers, secrets, agent);
  servers = materialized.servers;
  let out = { mcpServers: servers };
  // No virtual framebuffer on macOS or Windows: unwrap the Xvfb launcher.
  if (platform === 'darwin' || platform === 'win32') out = macifyMcpServers(out);
  // Under a macOS named node copy (bin/run-named-node), `node` servers run
  // with that copy so a per-app firewall shows them under the bridge's name.
  // This runs after the unwrap so a server that was wrapped (the browser
  // extra runs `node <script>`) gets the named copy too.
  out = { ...out, mcpServers: withNamedNodeCommands(out.mcpServers, { execPath, platform }) };
  return { config: out, extras: sorted, skipped, bearerEnv: materialized.bearerEnv };
}
