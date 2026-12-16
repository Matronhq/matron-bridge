// Kick the test server through the same HTTP and WS handlers as the service.
// IPC controls lifecycle, failure before fan-out, and reservation ordering.
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const [checkout, dbPath, port, scheduledWake] = process.argv.slice(2);
const { startServer } = await import(pathToFileURL(path.join(checkout, 'src/server.js')));
const server = await startServer({
  dbPath, port: Number(port), bind: '127.0.0.1', continuationWake: scheduledWake === 'true', continuationWakeIntervalMs: 200, routinesSweep: false,
  embedder: null, summariser: null, transcriber: null, github: null, tts: null,
  securityLog: { out: () => {}, file: null }, sessionControlTimeoutMs: 2000,
});
let crashBeforeFanOut = false;
let holdNextJoin = false;
let heldJoin;
const [handleRequest] = server.server.listeners('request');
server.server.off('request', handleRequest);
server.server.on('request', (req, res) => {
  if (holdNextJoin && req.method === 'POST' && req.url.endsWith('/join-spawn')) {
    holdNextJoin = false;
    heldJoin = { req, res };
    return;
  }
  handleRequest(req, res);
});
const broadcastJournal = server.hub.broadcastJournal.bind(server.hub);
server.hub.broadcastJournal = (userId, frame, ...args) => {
  if (crashBeforeFanOut && frame.type === 'permission_request' && frame.payload?.kind === 'agent_spawn') {
    process.kill(process.pid, 'SIGKILL');
  }
  return broadcastJournal(userId, frame, ...args);
};
process.on('message', async ({ op, id }) => {
  if (op === 'fail-tracker-write') {
    server.db.exec(`CREATE TEMP TRIGGER fail_tracker_write BEFORE INSERT ON items
      WHEN NEW.consent='spawn' BEGIN SELECT RAISE(ABORT, 'fixture tracker failure'); END`);
  }
  if (op === 'restore-tracker-write') server.db.exec('DROP TRIGGER fail_tracker_write');
  if (op === 'crash-before-fanout') crashBeforeFanOut = true;
  if (op === 'hold-next-managed-join') holdNextJoin = true;
  if (op === 'has-held-managed-join') return process.send({ id, value: Boolean(heldJoin) });
  if (op === 'release-managed-join') {
    const { req, res } = heldJoin;
    heldJoin = null;
    res.once('finish', () => process.send({ id, value: res.statusCode }));
    handleRequest(req, res);
    return;
  }
  process.send({ id });
});
process.send({ port: server.port });
