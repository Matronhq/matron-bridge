import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import {
  apiBodyLimit, createApiBodyCap,
  API_BODY_MAX_BYTES, SHOW_FILE_BODY_MAX_BYTES, SECRET_BODY_MAX_BYTES, TOOL_INPUT_BODY_MAX_BYTES,
} from '../lib/api-body-limit.js';

describe('apiBodyLimit', () => {
  it('caps an ordinary route at 1 MB', () => {
    for (const p of ['/send', '/message', '/agent-chat-send', '/items/create', '/memory/save', '/turn-end', '/secret', '/nope']) {
      expect(apiBodyLimit(p)).toBe(API_BODY_MAX_BYTES);
    }
    expect(API_BODY_MAX_BYTES).toBe(1024 * 1024);
  });

  it('keeps /show-file at 64 KB', () => {
    expect(apiBodyLimit('/show-file')).toBe(SHOW_FILE_BODY_MAX_BYTES);
    expect(SHOW_FILE_BODY_MAX_BYTES).toBe(64 * 1024);
  });

  it('gives the secure-input submit and share_sensitive_data room for a pasted key file', () => {
    expect(apiBodyLimit('/secret/abc-123/submit')).toBe(SECRET_BODY_MAX_BYTES);
    expect(apiBodyLimit('/share-sensitive')).toBe(SECRET_BODY_MAX_BYTES);
    expect(SECRET_BODY_MAX_BYTES).toBeGreaterThan(2 * 512 * 1024);
    // Not a prefix match.
    expect(apiBodyLimit('/secret/a/b/submit')).toBe(API_BODY_MAX_BYTES);
  });

  it('lets routes that carry a whole tool input take a big one', () => {
    for (const p of ['/foreign-check', '/permission-request', '/foreign-action-request']) {
      expect(apiBodyLimit(p)).toBe(TOOL_INPUT_BODY_MAX_BYTES);
    }
  });
});

// A real loopback server reading bodies the way index.js's API server does.
let server;
afterEach(async () => {
  if (server) await new Promise((r) => server.close(r));
  server = null;
});

async function serve(limit, onTooLarge = () => {}) {
  server = http.createServer((req, res) => {
    let body = '';
    const cap = createApiBodyCap({ req, res, limit, onTooLarge });
    if (!cap.check()) return;
    req.on('data', (chunk) => { if (cap.accept(chunk)) body += chunk; });
    req.on('end', () => {
      if (cap.tooLarge) return;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ got: body.length }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}/route`;
}

// Streams the body in chunks with no Content-Length, so the cap has to
// count bytes as they arrive.
function postChunked(url, total, chunkSize = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    let sent = 0;
    const pump = () => {
      while (sent < total) {
        const n = Math.min(chunkSize, total - sent);
        sent += n;
        if (!req.write(Buffer.alloc(n, 'a'))) { req.once('drain', pump); return; }
      }
      req.end();
    };
    pump();
  });
}

describe('createApiBodyCap', () => {
  it('passes a body within the limit', async () => {
    const url = await serve(1024);
    const res = await fetch(url, { method: 'POST', body: 'x'.repeat(1024) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ got: 1024 });
  });

  it('answers 413 to a declared Content-Length over the limit, before reading it', async () => {
    let refused = 0;
    const url = await serve(1024, () => { refused += 1; });
    const res = await fetch(url, { method: 'POST', body: 'x'.repeat(4096) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'request body too large' });
    expect(refused).toBe(1);
  });

  it('answers 413 to a streamed body once it passes the limit', async () => {
    let refused = 0;
    const url = await serve(64 * 1024, () => { refused += 1; });
    const res = await postChunked(url, 256 * 1024);
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body)).toEqual({ error: 'request body too large' });
    expect(refused).toBe(1);
  });
});

describe('index.js wiring', () => {
  it('reads every POST body through the per-route cap', async () => {
    const { readFileSync } = await import('node:fs');
    const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    expect(index).toMatch(/createApiBodyCap\(\{\s*req,\s*res,\s*limit: apiBodyLimit\(url\.pathname\),/);
    expect(index).toMatch(/if \(!bodyCap\.check\(\)\) return;/);
    expect(index).toMatch(/if \(!bodyCap\.accept\(chunk\)\) return;/);
    expect(index).toMatch(/if \(bodyCap\.tooLarge\) return;/);
  });
});
