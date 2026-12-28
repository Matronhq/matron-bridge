import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';
import { createRoomMetadataGuard, createRoomInviteGuard, ROOM_METADATA_BLOCKED, OUTBOUND_MASKED } from '../lib/outbound-redaction.js';
import { formatInviteRequestNotice, formatAutoJoinedRequest, selectJoinBacklog } from '../lib/agent-invites.js';

// Run the actual delivery functions without booting the bridge. The mocks
// stop at its external seams: notices, injected turns and journal calls.
const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
function extract(name) {
  const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
  if (start < 0) throw new Error(`Missing function ${name}`);
  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}
const value = 'fixture-only-value';
const secret = `password=${value}`;
function setup({ broken = false } = {}) {
  const session = { roomId: 'session-a', alive: true };
  const room = { title: secret, topic: secret, sessionRoomId: session.roomId };
  const redact = broken ? () => { throw new Error('policy unavailable'); } : createPublishRedactor({ env: {}, throwOnOversize: true });
  const env = {
    Date, console, OUTBOUND_MASKED, ROOM_METADATA_BLOCKED,
    sessions: new Map([[session.roomId, session]]),
    journalConvoIdFor: () => 'convo-a', sleepingConvoIdFor: () => 'convo-a',
    journalPublishNotice: vi.fn(), noticeMeta: () => ({}),
    roomDelivery: { deliver: vi.fn() }, roomReplyWaiters: { resolve: vi.fn() },
    guardRoomMetadata: createRoomMetadataGuard({ redact }), guardRoomInvite: createRoomInviteGuard({ redact }),
    personOfSender: () => null, journalPublisher: { identity: () => ({ name: 'local' }), fetchMessages: vi.fn(async () => ({ events: [] })) },
    accountLock: { isLocked: () => false }, agentRooms: { get: () => room, record: vi.fn(), setState: vi.fn() },
    resolveInviteTargetSession: () => ({ session, addressed: true }),
    sessionOccupiedForRoomDelivery: () => false, CODEX_FOREIGN_TURNS: true,
    pendingJoinRequests: new Map(), agentInvites: { onInviteFrame: vi.fn(), ack: vi.fn(), answerAwait: vi.fn(async () => ({ kind: 'answered' })) },
    formatInviteRequestNotice, formatAutoJoinedRequest, selectJoinBacklog, JOIN_BACKLOG_LIMIT: 20,
  };
  vm.createContext(env);
  vm.runInContext(['notifyRoomRedactionFailure', 'deliverRoomFrameTo', 'journalNotifyRoomEvent', 'journalInjectInviteRequest', 'publishInviteRequestNotice', 'deliverInviteAsk', 'deliverAutoJoinedRequestHeld'].map(extract).join('\n'), env);
  env.deliverAutoJoinedRequest = vi.fn(async (...args) => env.deliverAutoJoinedRequestHeld(...args));
  return { env, session, room };
}

describe('saved room metadata delivery', () => {
  it('reports a local error without consuming or attributing it to a peer reply', () => {
    const { env, room } = setup({ broken: true });
    env.deliverRoomFrameTo(room, { convo_id: 'room-a', sender: 'agent:peer', type: 'text', payload: { body: 'Actual peer reply' } });
    expect(env.roomReplyWaiters.resolve).not.toHaveBeenCalled();
    expect(env.journalPublishNotice).toHaveBeenCalledWith('convo-a', ROOM_METADATA_BLOCKED);
    expect(env.roomDelivery.deliver.mock.calls[0][2]).toMatchObject({ from: 'bridge', body: ROOM_METADATA_BLOCKED, roomTitle: null });
    expect(JSON.stringify(env.roomDelivery.deliver.mock.calls)).not.toContain('Actual peer reply');
  });
  it.each([false, true])('guards lifecycle metadata (failure=%s)', (broken) => {
    const { env } = setup({ broken });
    env.journalNotifyRoomEvent('room-a', secret);
    const event = env.roomDelivery.deliver.mock.calls[0][2];
    expect(JSON.stringify(event)).not.toContain(value);
    expect(event.body).toContain(broken ? ROOM_METADATA_BLOCKED : OUTBOUND_MASKED);
    expect(event.from).toBe('bridge');
  });
  it.each(['local', 'join', 'auto'])('scrubs %s invites before notices and injected turns', async (route) => {
    const { env } = setup();
    env.journalInjectInviteRequest({ room_id: 'room-a', event: route === 'join' ? 'join_request' : 'request', local: route === 'local', topic: secret, justification: secret, from_name: 'peer', from_device_id: 'device-a' });
    if (route === 'auto') await env.deliverAutoJoinedRequest.mock.results[0].value;
    const delivered = [env.journalPublishNotice.mock.calls, env.roomDelivery.deliver.mock.calls];
    expect(JSON.stringify(delivered)).not.toContain(value);
    expect(JSON.stringify(delivered)).toContain('[REDACTED:');
    expect(JSON.stringify(delivered)).toContain(OUTBOUND_MASKED);
    expect(env.roomDelivery.deliver).toHaveBeenCalledOnce();
  });
  it.each(['local', 'join', 'auto'])('blocks %s invites before joining or publishing their text', (route) => {
    const { env } = setup({ broken: true });
    env.journalInjectInviteRequest({ room_id: 'room-a', event: route === 'join' ? 'join_request' : 'request', local: route === 'local', topic: secret, justification: secret });
    expect(env.agentRooms.record).not.toHaveBeenCalled();
    expect(env.agentInvites.answerAwait).not.toHaveBeenCalled();
    expect(env.agentInvites.ack).not.toHaveBeenCalled();
    expect(env.deliverAutoJoinedRequest).not.toHaveBeenCalled();
    expect(env.journalPublishNotice).toHaveBeenCalledWith('convo-a', ROOM_METADATA_BLOCKED);
    expect(env.roomDelivery.deliver.mock.calls[0][2]).toMatchObject({ from: 'bridge', body: ROOM_METADATA_BLOCKED });
  });
});
