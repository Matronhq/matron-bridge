import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it } from 'vitest';
import WebSocket from 'ws';

const journal = process.env.MATRON_JOURNAL_CHECKOUT;
const bridge = fileURLToPath(new URL('../', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/project-continuation/', import.meta.url));

async function until(read, label, timeout = 10000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < end);
  throw new Error(`Timed out: ${label}`);
}

async function freePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

async function stop(child) {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

async function exerciseLaunchGrant({ call, api, send, frame, rows, readDb, answer, journalOp, restartFixture, coordinator, deviceId, workdir }) {
  const source = 'Prepare the worker launch grant fixture.';
  send({ op: 'send', convo_id: coordinator, type: 'text', payload: { body: source } });
  const sourceSeq = (await frame((f) => f.type === 'text' && f.payload?.body === source, 'grant fixture source')).seq;
  const intake = await call('project_intake', {
    source_seq: sourceSeq,
    project: { title: 'Launch grant fixture' },
    outcomes: [
      { key: 'first', title: 'Prepare worker inputs', checks: [
        { key: 'next', title: 'Release the next worker' },
        { key: 'race', title: 'Release the reservation race' },
        { key: 'manual', title: 'Release the manual worker' },
      ] },
      { key: 'next', title: 'Use prepared inputs', depends_on: [{ outcome: 'first', gate: 'task_done', check: 'next' }] },
      { key: 'race', title: 'Check the revocation race', depends_on: [{ outcome: 'first', gate: 'task_done', check: 'race' }] },
      { key: 'manual', title: 'Run after revoke', depends_on: [{ outcome: 'first', gate: 'task_done', check: 'manual' }] },
    ],
  });
  const num = Number(/project #(\d+)/.exec(intake)?.[1]);
  expect(num, intake).toBeGreaterThan(0);
  const missionNum = (key) => Number(new RegExp(`${key}: mission #(\\d+)`).exec(intake)?.[1]);
  const task = (key) => `Run grant fixture ${key}.  Keep the exact two spaces.\nMake a note.`;
  const keys = ['first', 'next', 'race', 'manual'];
  const args = { num, op: 'propose_launches', launches: keys.map((key) => ({
    mission: missionNum(key), target_device_id: deviceId, workdir, task: task(key), agent: 'codex',
  })) };
  expect(await call('project_continuation', args)).toContain('Saved the worker launch proposals');
  const get = async () => (await api(`/projects/${num}`)).json;
  const state = async (key) => (await get()).continuation.missions.find((row) => row.num === missionNum(key)).state;
  const detail = await call('project_get', { num });
  const proposed = detail.split('\n').filter((line) => line.startsWith('- {')).map((line) => JSON.parse(line.slice(2)));
  const dispatch = (key) => call('agent_session_start', { ...proposed.find((row) => row.mission === missionNum(key)), dispatch_attempt: 1 });
  const release = async (key) => {
    const check = Number(new RegExp(`${key} #(\\d+)`).exec(intake)?.[1]);
    expect(check).toBeGreaterThan(0);
    expect((await api(`/items/${check}/close`, { method: 'POST', body: { resolution: 'done' } })).status).toBe(200);
  };
  const attempts = (key) => readDb('SELECT id,state,child_convo_id FROM agent_spawn_requests WHERE mission_num=?', missionNum(key));
  const eventsFor = (id, type) => readDb("SELECT payload FROM events WHERE type=? AND json_extract(payload,'$.request_id')=?", type, id)
    .map(({ payload }) => JSON.parse(payload));
  const workerTurns = (key) => rows().filter((row) => row.convoId !== coordinator && row.text.includes(task(key)));
  const waitForWorker = async (key) => {
    const row = await until(() => attempts(key).find((attempt) => attempt.state === 'started'), `${key} start receipt`);
    await until(() => workerTurns(key).length, `${key} worker turn`);
    expect(workerTurns(key).map((turn) => turn.convoId)).toEqual([row.child_convo_id]);
    expect(attempts(key)).toHaveLength(1);
    return row;
  };

  expect(proposed).toHaveLength(4);
  expect(await state('next')).toBe('blocked');
  expect(await dispatch('next')).toMatch(/failed/);
  expect(attempts('next')).toEqual([]);
  expect(await dispatch('first')).toContain('awaiting_user');
  const parked = attempts('first')[0];
  expect(workerTurns('first')).toEqual([]);

  const before = await get();
  const writeGrant = (body) => api(`/projects/${before.project.id}/launch-approval`, { method: 'POST', body });
  const create = await writeGrant({
    op: 'create', version: before.launch_approval.version, idempotency_key: 'fixture-grant',
    entries: before.launch_approval.proposals.map(({ mission_id, target_device_id, revision }) => ({ mission_id, target_device_id, revision })),
  });
  expect(create.status, JSON.stringify(create.json)).toBeLessThan(300);
  expect((await waitForWorker('first')).id).toBe(parked.id);
  const grant = (await get()).launch_approval.grant;
  expect(grant.entries).toHaveLength(4);
  expect(workerTurns('next')).toEqual([]);

  call = await restartFixture();
  expect((await get()).launch_approval.grant.id).toBe(grant.id);
  expect(await dispatch('first')).toMatch(/Existing spawn request/);
  await waitForWorker('first');

  await release('next');
  expect(await state('next')).toBe('ready');
  expect(await dispatch('next')).toMatch(/Recorded spawn request/);
  const next = await waitForWorker('next');
  expect(eventsFor(next.id, 'permission_request')).toEqual([]);
  expect(await dispatch('next')).toMatch(/Existing spawn request/);

  await release('race');
  await journalOp('hold-next-managed-join');
  expect(await dispatch('race')).toMatch(/Recorded spawn request/);
  await until(() => journalOp('has-held-managed-join'), 'automatic join reaches the reservation endpoint');
  const racing = attempts('race')[0];
  expect(racing.state).toBe('approved');
  expect(racing.child_convo_id).toBeNull();
  expect(workerTurns('race')).toEqual([]);
  const current = (await get()).launch_approval;
  const revoked = await writeGrant({ op: 'revoke', version: current.version, grant_id: grant.id });
  expect(revoked.status, JSON.stringify(revoked.json)).toBeLessThan(300);
  expect(attempts('race')).toEqual([{ ...racing, state: 'awaiting_user' }]);
  expect((await answer(racing.id)).status).toBe(200);
  expect(await journalOp('release-managed-join')).toBe(409);
  const race = await waitForWorker('race');
  expect(race.id).toBe(racing.id);
  expect(eventsFor(racing.id, 'spawn_outcome')).toEqual([
    expect.objectContaining({ outcome: 'started', child_convo_id: race.child_convo_id }),
  ]);
  expect(eventsFor(racing.id, 'permission_request')).toHaveLength(1);
  expect((await answer(racing.id)).status).toBe(409);

  await release('manual');
  expect(await dispatch('manual')).toContain('awaiting_user');
  const card = await frame((f) => f.type === 'permission_request' && f.payload?.mission_num === missionNum('manual'), 'ordinary card after revoke');
  expect(workerTurns('manual')).toEqual([]);
  expect((await answer(card.payload.request_id)).status).toBe(200);
  await waitForWorker('manual');

  const after = (await get()).launch_approval;
  expect(after.grant).toBeNull();
  for (const key of ['first', 'next']) {
    expect(after.launches).toContainEqual(expect.objectContaining({ spawn_id: attempts(key)[0].id, grant_id: grant.id, state: 'started' }));
  }
  expect(after.launches).not.toContainEqual(expect.objectContaining({ spawn_id: racing.id, state: 'started' }));
  expect(after.launches).not.toContainEqual(expect.objectContaining({ spawn_id: card.payload.request_id }));
  expect(workerTurns('race')).toHaveLength(1);
}

it.skipIf(!journal || !existsSync(path.join(journal, 'src/project-continuation.js')))(
  'runs managed workers through merge, manual consent, grants, revocation and restart across the real Bridge and Journal',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'matron-project-test-'));
    const dbPath = path.join(root, 'test.sqlite');
    const trace = path.join(root, 'turns.jsonl');
    const home = path.join(root, 'home');
    const bin = path.join(root, 'bin');
    mkdirSync(home);
    mkdirSync(bin);
    const codex = path.join(bin, 'codex');
    writeFileSync(codex, '#!/bin/sh\nexec "$MATRON_TEST_NODE" "$MATRON_TEST_CODEX" "$@"\n', { mode: 0o700 });
    // Recent folder discovery accepts the current home as a working directory.
    symlinkSync(process.execPath, path.join(bin, 'node'));
    const env = {
      PATH: bin + path.delimiter + process.env.PATH, HOME: home,
      XDG_CONFIG_HOME: path.join(root, 'config'), XDG_STATE_HOME: path.join(root, 'state'),
      MATRON_TEST_NODE: process.execPath, MATRON_TEST_CODEX: path.join(fixtures, 'codex.mjs'),
      MATRON_FIXTURE_TURNS: trace, SESSION_IDLE_TIMEOUT_MS: '0',
      JOURNAL_CURSOR_FILE: path.join(root, 'cursor'), MATRON_DEFAULT_AGENT: 'codex',
      DEFAULT_WORKDIR: home,
    };
    let journalProcess;
    let bridgeProcess;
    let phone;
    const tools = [];
    let ipcId = 0;
    const port = await freePort();
    const apiPort = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const toolUrl = `http://127.0.0.1:${apiPort}`;
    const frames = [];
    let token;
    const rows = () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
    const jImport = (file) => import(pathToFileURL(path.join(journal, 'src', file)));
    const { openDb } = await jImport('db.js');
    const TestDatabase = createRequire(path.join(journal, 'package.json'))('better-sqlite3');
    function readDb(select, ...args) {
      const db = new TestDatabase(dbPath, { readonly: true, fileMustExist: true });
      try { return db.prepare(select).all(...args); } finally { db.close(); }
    }
    const api = async (route, { method = 'GET', body, auth = token } = {}) => {
      const result = await fetch(url + route, {
        method, headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: result.status, json: await result.json() };
    };
    async function bootJournal(scheduledWake = false) {
      journalProcess = fork(path.join(fixtures, 'journal.mjs'), [journal, dbPath, String(port), String(scheduledWake)], {
        cwd: root, env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
      const process = journalProcess;
      await Promise.race([
        once(process, 'message').then(([message]) => expect(message.port).toBe(port)),
        once(process, 'exit').then(() => { throw new Error('Journal fixture exited during startup'); }),
      ]);
    }
    async function journalOp(op) {
      const id = ++ipcId;
      const child = journalProcess;
      const reply = new Promise((resolve) => {
        function onMessage(message) {
          if (message.id !== id) return;
          child.off('message', onMessage);
          resolve(message.value);
        }
        child.on('message', onMessage);
      });
      child.send({ op, id });
      return reply;
    }
    async function bootBridge(agentToken) {
      bridgeProcess = spawn(process.execPath, [path.join(bridge, 'index.js')], {
        cwd: root,
        env: {
          ...env, MATRON_BRIDGE_API_PORT: String(apiPort), JOURNAL_TOKEN: agentToken,
          JOURNAL_WS_URL: url.replace('http:', 'ws:') + '/ws',
        },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      await until(async () => {
        const res = await api('/devices');
        return res.json?.agents?.length || await fetch(toolUrl).catch(() => null);
      }, 'Bridge loopback API');
    }
    async function connectPhone(cursor = null) {
      frames.length = 0;
      phone = new WebSocket(url.replace('http:', 'ws:') + '/ws');
      phone.on('message', (data) => frames.push(JSON.parse(data)));
      await once(phone, 'open');
      send({ op: 'hello', token, cursor });
      await frame((f) => f.op === 'hello_ok', 'phone hello');
    }
    const send = (value) => phone.send(JSON.stringify(value));
    const frame = (predicate, label) => until(() => frames.find(predicate), label);
    async function mcp(turn) {
      const client = new Client({ name: 'continuation-fixture', version: '1.0.0' });
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [path.join(bridge, 'ask-user.js')],
        cwd: root,
        env: {
          ...env, BRIDGE_API_URL: toolUrl, BRIDGE_ROOM_ID: turn.roomId,
          MATRON_BRIDGE_API_HEADER_FILE: turn.header, BRIDGE_TOOL_ROLE: turn.role || 'worker',
        },
      }));
      tools.push(client);
      return async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        return result.content.map((entry) => entry.text).join('\n');
      };
    }
    const spawnBody = (number, task, device) => ({ mission: number, dispatch_attempt: 1, task, device_id: device, workdir: home });
    const answer = (requestId, decision = 'approve') => api('/agent-spawn/answer', {
      method: 'POST', body: { request_id: requestId, decision },
    });
    try {
      const { createUser, createAgent } = await jImport('auth.js');
      const setup = openDb(dbPath);
      const alice = await createUser(setup, 'alice', 'fixture-password');
      const agent = createAgent(setup, alice.id, 'box-a');
      setup.close();
      await bootJournal();
      const login = await api('/login', {
        method: 'POST', body: { username: 'alice', password: 'fixture-password', device_name: 'phone' },
      });
      expect(login.status).toBe(200);
      token = login.json.token;
      await bootBridge(agent.token);
      await connectPhone();
      // Start the Coordinator through the normal client RPC. The model
      // process is deterministic, but the Bridge owns the session and token.
      await until(() => readDb('SELECT last_seen_at FROM devices WHERE id=?', agent.deviceId)[0]?.last_seen_at, 'agent hello');
      send({ op: 'agent_request', request_id: 'start-coordinator', agent_device_id: agent.deviceId,
        method: 'start', params: { workdir: home, agent: 'codex', prompt: 'Prepare the intake fixture.' } });
      const started = (await frame((f) => f.response?.request_id === 'start-coordinator', 'Coordinator start reply')).response;
      expect(started.ok).toBe(true);
      const coordinator = started.result.convo_id;
      await frame((f) => f.type === 'session_status' && f.convo_id === coordinator, 'Coordinator conversation exists');
      expect((await api('/coordinator', { method: 'PUT', body: { convo_id: coordinator } })).status).toBe(200);
      const coordinatorTurn = await until(() => rows().find((row) => row.role === 'coordinator'), 'Coordinator role and tool token');
      let call = await mcp(coordinatorTurn);

      const source = 'Implement the three outcomes in the fixture.';
      send({ op: 'send', convo_id: coordinator, type: 'text', payload: { body: source } });
      const sourceSeq = (await frame((f) => f.type === 'text' && f.payload?.body === source, 'verified source')).seq;
      const plan = {
        source_seq: sourceSeq, project: { title: 'Continuation fixture' },
        outcomes: [
          { key: 'a', title: 'Prepare upstream' },
          { key: 'b', title: 'Independent check' },
          { key: 'c', title: 'Use upstream', depends_on: [{ outcome: 'a', gate: 'pr_merged' }] },
        ],
      };
      const intake = await call('project_intake', plan);
      const projectNum = Number(/project #(\d+)/.exec(intake)?.[1]);
      expect(projectNum, intake).toBeGreaterThan(0);
      expect(await call('project_intake', plan)).toContain('Already filed');
      const a = Number(/a: mission #(\d+)/.exec(intake)?.[1]);
      const b = Number(/b: mission #(\d+)/.exec(intake)?.[1]);
      const c = Number(/c: mission #(\d+)/.exec(intake)?.[1]);
      const get = () => api(`/projects/${projectNum}`);
      const state = async (num) => (await get()).json.continuation.missions.find((mission) => mission.num === num);
      expect((await state(c)).state).toBe('blocked');
      expect(await call('agent_session_start', spawnBody(a, 'Run fixture outcome A.', agent.deviceId))).toMatch(/await/i);
      const aCard = await frame((f) => f.payload?.kind === 'agent_spawn' && f.payload.mission_num === a, 'A consent card');
      expect((await answer(aCard.payload.request_id)).status).toBe(200);
      const aWorker = await until(async () => (await state(a)).worker_convo_id, 'A mission attachment');
      const aTurn = await until(() => rows().find((row) => row.convoId === aWorker && row.text.includes('Run fixture outcome A.')), 'A worker launch');
      const pr = { mission: a, pr: 'https://github.com/example/project/pull/42', head: 'a'.repeat(40), base: 'main' };
      const binding = await call('project_continuation', { num: projectNum, op: 'bind_pr', ...pr, merge_owner_convo_id: aWorker });
      const approvalNum = Number(/item #(\d+)/.exec(binding)?.[1]);
      expect(approvalNum, binding).toBeGreaterThan(0);
      expect((await state(c)).state).toBe('blocked');
      expect(await call('agent_session_start', spawnBody(b, 'Run fixture outcome B.', agent.deviceId))).toMatch(/await/i);
      const bCard = await frame((f) => f.payload?.kind === 'agent_spawn' && f.payload.mission_num === b, 'B consent card while A waits');
      expect((await answer(bCard.payload.request_id)).status).toBe(200);
      await until(() => rows().find((row) => row.convoId !== coordinator && row.text.includes('Run fixture outcome B.')), 'B worker launch');
      const approval = await api(`/items/${approvalNum}/comments`, { method: 'POST', body: { action: 'Approve merge' } });
      expect(approval.status).toBe(201);
      expect((await state(c)).state).toBe('blocked');
      const ownerCall = await mcp(aTurn);
      const proof = { num: projectNum, op: 'record_merge', ...pr, state: 'MERGED', merged_at: new Date().toISOString(), merge_commit: 'b'.repeat(40) };
      expect(await call('project_continuation', proof)).toMatch(/failed/);
      expect(await ownerCall('project_continuation', proof)).toMatch(/Recorded merge/);
      expect((await state(c)).state).toBe('ready');
      expect(frames.some((f) => f.payload?.kind === 'agent_spawn' && f.payload.mission_num === c)).toBe(false);

      // Crash both processes after the qualifying fact and before its wake.
      phone.terminate();
      await stop(journalProcess);
      await stop(bridgeProcess);
      await bootJournal(true);
      await bootBridge(agent.token);
      await connectPhone();
      const resumed = await until(() => rows().find((row) => row.role === 'coordinator' && row.text.startsWith('[alert from Projects,') && row.text.includes('Continue project work')), 'Coordinator continuation turn after restart');
      call = await mcp(resumed);
      expect(await call('project_continuation_pending')).toContain(`Project #${projectNum}`);
      expect(await call('project_get', { num: projectNum })).toMatch(/ready/i);

      const cArgs = spawnBody(c, 'Run fixture outcome C.', agent.deviceId);
      const earlier = (await get()).json.continuation.generation;
      const asks = () => readDb('SELECT id, state, child_convo_id, item_id FROM agent_spawn_requests WHERE mission_num=?', c);
      await journalOp('fail-tracker-write');
      expect(await call('agent_session_start', cArgs)).toMatch(/failed/);
      expect(asks()).toEqual([]);
      expect((await state(c)).state).toBe('ready');
      await journalOp('restore-tracker-write');

      // Crash Journal at the first fan-out of C's committed card, while
      // the actual Bridge tool request is still in flight.
      await journalOp('crash-before-fanout');
      const pendingCall = call('agent_session_start', cArgs);
      await once(journalProcess, 'exit');
      await pendingCall;
      const [persisted] = asks();
      expect(persisted.state).toBe('awaiting_user');
      expect(rows().filter((row) => row.convoId !== coordinator && row.text.includes(cArgs.task))).toHaveLength(0);

      await bootJournal();
      await connectPhone(0);
      const cCard = await frame((f) => f.payload?.request_id === persisted.id && f.type === 'permission_request', 'committed C card replays');
      expect(cCard.payload.mission_num).toBe(c);
      expect(persisted.item_id).toBeTruthy();
      expect((await api(`/items/${persisted.item_id}`)).json.item.awaiting).toBe('user');
      await until(async () => !(await call('agent_session_start', cArgs)).includes('failed'), 'stable already-filed C request on reconnect');
      expect(asks()).toHaveLength(1);
      expect(rows().filter((row) => row.convoId !== coordinator && row.text.includes(cArgs.task))).toHaveLength(0);
      expect((await answer(persisted.id)).status).toBe(200);
      expect((await answer(persisted.id)).status).toBe(409);
      const child = await until(async () => (await state(c)).worker_convo_id, 'C worker joined its mission');
      expect(child).toBeTruthy();
      await until(() => rows().find((row) => row.convoId === child && row.text.includes(cArgs.task)), 'C worker opening turn');
      expect(rows().filter((row) => row.convoId !== coordinator && row.text.includes(cArgs.task))).toHaveLength(1);
      await until(() => asks()[0]?.state === 'started', 'Journal confirms C’s start receipt');
      expect(asks()).toEqual([{ id: persisted.id, state: 'started', child_convo_id: child, item_id: persisted.item_id }]);
      await call('project_continuation', { num: projectNum, op: 'ack', generation: earlier });
      const { generation, ack_generation: acknowledged } = (await get()).json.continuation;
      expect(generation).toBeGreaterThan(earlier);
      expect(acknowledged).toBeLessThan(generation);
      await until(async () => {
        const { generation: latest } = (await get()).json.continuation;
        await call('project_continuation', { num: projectNum, op: 'ack', generation: latest });
        const current = (await get()).json.continuation;
        return current.generation === current.ack_generation;
      }, 'latest generation acknowledged');
      expect(await call('project_continuation_pending')).toContain('No projects');
      const restartFixture = async () => {
        const traceOffset = rows().length;
        phone.terminate();
        await stop(journalProcess);
        await stop(bridgeProcess);
        await bootJournal(true);
        await bootBridge(agent.token);
        await connectPhone(0);
        const turn = await until(() => rows().slice(traceOffset).find((row) => row.role === 'coordinator'
          && row.text.startsWith('[alert from Projects,') && row.text.includes('Continue project work')), 'Coordinator continuation after grant restart');
        return mcp(turn);
      };
      await exerciseLaunchGrant({ call, api, send, frame, rows, readDb, answer, journalOp, restartFixture, coordinator, deviceId: agent.deviceId, workdir: home });
    } finally {
      phone?.terminate();
      await Promise.all(tools.map((client) => client.close()));
      await Promise.all([stop(journalProcess), stop(bridgeProcess)]);
      rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
);
