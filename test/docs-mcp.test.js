import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const askUser = fileURLToPath(new URL('../ask-user.js', import.meta.url));
const names = ['docs_create', 'docs_edit', 'docs_read'];
let bridge, client, dir;

afterEach(async () => {
  await client?.close();
  if (bridge) await new Promise((resolve) => bridge.close(resolve));
  if (dir) await fs.rm(dir, { recursive: true, force: true });
  client = bridge = dir = null;
});

async function start({ available }) {
  const calls = vi.fn();
  bridge = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls(req.url, req.headers['x-matron-session-token'], JSON.parse(Buffer.concat(chunks).toString()));
    if (req.url === '/docs/available') {
      res.writeHead(available ? 204 : 404).end();
    } else if (req.url === '/docs/read') {
      res.writeHead(200).end(JSON.stringify({
        doc: { id: 'doc_sample', version: 1 }, markdown: 'Sample text', next_cursor: null,
      }));
    } else {
      res.writeHead(409).end(JSON.stringify({ error: 'This doc changed. Read the latest version and try again.' }));
    }
  });
  await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve));
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docs-mcp-'));
  const header = path.join(dir, 'session.header');
  await fs.writeFile(header, 'X-Matron-Session-Token: sample-token\n', { mode: 0o600 });
  client = new Client({ name: 'docs-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [askUser], stderr: 'pipe',
    env: { MATRON_BRIDGE_API_HEADER_FILE: header, MATRON_BRIDGE_API_PORT: String(bridge.address().port) },
  }));
  return calls;
}

describe('Docs MCP discovery and calls', () => {
  it('only offers Docs after an authenticated availability check', async () => {
    const calls = await start({ available: false });
    expect((await client.listTools()).tools.filter((tool) => tool.name.startsWith('docs_'))).toEqual([]);
    expect(calls.mock.calls).toEqual([['/docs/available', 'sample-token', {}]]);
  });

  it('sends only Docs arguments and returns a chunk or the stale-version error', async () => {
    const calls = await start({ available: true });
    const discovered = (await client.listTools()).tools.filter((tool) => tool.name.startsWith('docs_'));
    expect(discovered.map((tool) => tool.name).sort()).toEqual(names);
    for (const tool of discovered) expect(tool.inputSchema.properties).not.toHaveProperty('roomId');

    const read = await client.callTool({ name: 'docs_read', arguments: { doc_id: 'doc_sample' } });
    expect(read.content).toEqual([
      { type: 'text', text: '{"doc":{"id":"doc_sample","version":1},"next_cursor":null}' },
      { type: 'text', text: 'Sample text' },
    ]);
    const args = { doc_id: 'doc_sample', base_version: 1, markdown: 'Revised' };
    const edit = await client.callTool({ name: 'docs_edit', arguments: args });
    expect(edit).toMatchObject({
      isError: true, content: [{ type: 'text', text: 'This doc changed. Read the latest version and try again.' }],
    });
    const rename = { doc_id: 'doc_sample', base_version: 1, title: 'Revised title' };
    const renamed = await client.callTool({ name: 'docs_edit', arguments: rename });
    expect(renamed).toEqual(edit);
    const empty = await client.callTool({ name: 'docs_edit', arguments: { doc_id: 'doc_sample', base_version: 1 } });
    expect(empty.isError).toBe(true);
    const injected = await client.callTool({ name: 'docs_edit', arguments: { ...args, roomId: 'other-chat' } });
    expect(injected.isError).toBe(true);
    expect(calls.mock.calls).toEqual([
      ['/docs/available', 'sample-token', {}],
      ['/docs/read', 'sample-token', { doc_id: 'doc_sample' }],
      ['/docs/edit', 'sample-token', args],
      ['/docs/edit', 'sample-token', rename],
    ]);
  });
});
