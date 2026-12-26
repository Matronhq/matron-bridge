import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

if (process.argv.includes('--version')) {
  console.log('codex-cli 0.1.0');
  process.exit(0);
}

const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\n');
let threadId;
let role;
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id == null) continue;
  let result = {};
  if (request.method === 'config/read') result = { config: {} };
  if (request.method === 'model/list') result = { data: [] };
  if (request.method === 'thread/start' || request.method === 'thread/resume') {
    threadId = request.params.threadId || randomUUID();
    role = request.params.config?.mcp_servers?.['ask-user']?.env?.BRIDGE_TOOL_ROLE;
    result = { thread: { id: threadId, turns: [], status: { type: 'idle' } } };
  }
  if (request.method === 'turn/start') {
    const id = randomUUID();
    const text = request.params.input.map((input) => input.text ?? '').join('\n');
    appendFileSync(process.env.MATRON_FIXTURE_TURNS, JSON.stringify({
      threadId, turnId: id, text, convoId: process.env.MATRON_CONVO_ID, roomId: process.env.BRIDGE_ROOM_ID, header: process.env.MATRON_BRIDGE_API_HEADER_FILE,
      role,
    }) + '\n');
    send({ id: request.id, result: { turn: { id, status: 'inProgress', items: [] } } });
    const complete = () => send({ method: 'turn/completed', params: { threadId, turn: { id, status: 'completed', items: [] } } });
    // The test drives tools during the actual user or scheduled turn. The
    // opening turn on each worker remains short, as do unrelated turns.
    const hold = (!existsSync(process.env.MATRON_FIXTURE_HOLD) && text.includes('Prepare the verified project consent fixture.'))
      || (existsSync(process.env.MATRON_FIXTURE_HOLD) && text.startsWith('[alert from Projects,'));
    if (hold) {
      const release = path.join(path.dirname(process.env.MATRON_FIXTURE_HOLD), `release-${id}`);
      const check = setInterval(() => {
        if (existsSync(release)) {
          clearInterval(check);
          complete();
          writeFileSync(`${release}.completed`, "");
        }
      }, 20);
      check.unref();
    } else {
      setTimeout(complete, 20);
    }
  } else {
    send({ id: request.id, result });
  }
}
