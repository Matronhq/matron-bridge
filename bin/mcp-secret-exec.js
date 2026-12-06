#!/usr/bin/env node
// Start an MCP server with stored secrets in its environment:
//   node bin/mcp-secret-exec.js --env NAME=/path/to/secret-file [--env ...] -- <command> [args...]
// Each secret is read from its file here, at server start, and handed to the
// child's environment only. The config and argv carry file paths, never
// values. A missing or empty file is a hard failure: the server does not
// start with an empty credential.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const secrets = {};
let i = 0;
while (i < argv.length && argv[i] !== '--') {
  if (argv[i] !== '--env' || !/^[A-Za-z_][A-Za-z0-9_]*=.+$/.test(argv[i + 1] || '')) {
    console.error('mcp-secret-exec: usage: --env NAME=FILE ... -- command [args...]');
    process.exit(2);
  }
  const eq = argv[i + 1].indexOf('=');
  secrets[argv[i + 1].slice(0, eq)] = argv[i + 1].slice(eq + 1);
  i += 2;
}
const [command, ...args] = argv.slice(i + 1);
if (!command) {
  console.error('mcp-secret-exec: no command given');
  process.exit(2);
}

const env = { ...process.env };
for (const [name, file] of Object.entries(secrets)) {
  let value = '';
  try { value = fs.readFileSync(file, 'utf-8').replace(/[\r\n]+$/, ''); } catch { /* reported below */ }
  if (!value) {
    console.error(`mcp-secret-exec: the secret for ${name} is missing or empty`);
    process.exit(3);
  }
  env[name] = value;
}

// `node` means the node running this wrapper: a launcher with a bare PATH may
// not have it.
const child = spawn(command === 'node' ? process.execPath : command, args, { env, stdio: 'inherit' });
child.on('error', (e) => { console.error(`mcp-secret-exec: could not start ${command}: ${e.code || e.message}`); process.exit(127); });
child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 1));
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => child.kill(sig));
