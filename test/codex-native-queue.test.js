import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { attachQueuedCleanup, runQueuedCleanup, markJournalOrigin, planQueueFlush } from '../lib/queue-flush.js';
import { hasQueuedCompact } from '../lib/compact-priority.js';
import { createJournalInputConsumer } from '../lib/journal-input-router.js';
import { CodexPromptQueue } from '../lib/codex-prompts.js';
import { queueCauses, joinHeldTurn, tagCauses, mergeIntoTurn, userMessageCause } from '../lib/turn-cause.js';
const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
function sourceOf(name) {
  const start = source.indexOf(`function ${name}(`);
  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}
const settle = () => new Promise(resolve => setImmediate(resolve));
function setup() {
  let ack;
  const session = { agent: 'codex', alive: true, busy: true, roomId: 'room', queuedMessages: [], queueNotifications: [], codex: { transport: 'app-server', steer: vi.fn(() => new Promise(resolve => { ack = resolve; })), interrupt: vi.fn() } };
  const context = vm.createContext({ AGENT_CODEX: 'codex', claudeSteerEligible: () => false, hasQueuedCompact, markJournalOrigin, planQueueFlush, runQueuedCleanup, queueCauses, joinHeldTurn, tagCauses, mergeIntoTurn, console,
    sessions: new Map([['room', session]]), pendingMediaMirror: () => [], journalMirrorUserMedia: vi.fn(),
    commitDispatchedUserTurn: vi.fn(), journalPublishUserItem: vi.fn(), finalizeSentQueue: vi.fn(),
    journalPublishNotice: vi.fn(), journalConvoIdFor: () => 'convo', dispatchDeferredCommand: vi.fn(), flushPendingSessionQueue: vi.fn(), maybeFlushRoomDelivery: vi.fn(),
    sendToSession: vi.fn(() => true), recordUserAnswer: vi.fn(),
  });
  vm.runInContext(['restoreQueuedBatch', 'flushQueue', 'submitCodexAsyncAnswer', 'dispatchMergedFlush', 'journalRoutePromptReply'].map(sourceOf).join('\n'), context);
  const batch = [[{ type: 'text', text: 'Also check the test' }]];
  const snapshot = { convoId: 'convo', entries: [{ itemId: 'msg-1' }] };
  return { session, context, batch, snapshot, ack: value => ack(value), flush: () => context.flushQueue(session, batch, snapshot) };
}
describe('bridge send-now steering', () => {
  it.each([true, false])('settles file ownership after replacement with acknowledged=%s', async acknowledged => {
    const h = setup();
    const cleanup = vi.fn();
    attachQueuedCleanup(h.batch[0], cleanup);
    h.flush();
    h.context.sessions.set('room', { alive: true });
    h.ack(acknowledged);
    await settle();
    expect(cleanup).toHaveBeenCalledTimes(acknowledged ? 0 : 1);
  });

  it('retains messages for a parked restart without attempting native steering', () => {
    const h = setup(); h.session._deferredCommandText = '!restart --browser';
    expect(h.flush()).toBe(false);
    expect(h.session.queuedMessages).toEqual(h.batch);
    expect(h.session.codex.steer).not.toHaveBeenCalled();
    expect(h.context.finalizeSentQueue).not.toHaveBeenCalled();
  });
  it('does not interrupt or retire queued cards until Codex acknowledges input', async () => {
    const h = setup(); expect(h.flush()).toBe('deferred');
    expect(h.session.codex.interrupt).not.toHaveBeenCalled(); expect(h.context.finalizeSentQueue).not.toHaveBeenCalled();
    h.ack(true); await settle();
    expect(h.context.commitDispatchedUserTurn).toHaveBeenCalledTimes(1);
    expect(h.context.finalizeSentQueue).toHaveBeenCalledWith('convo', h.snapshot.entries);
    expect(h.session.busy).toBe(true); expect(h.session._codexSteerPending).toBe(false);
  });
  it('retains definitely rejected messages for turn end', async () => {
    const h = setup(); h.flush(); h.ack(false); await settle();
    expect(h.session.queuedMessages).toEqual(h.batch); expect(h.context.finalizeSentQueue).not.toHaveBeenCalled();
    expect(h.session._codexUncertainSteer).toBe(false);
  });
  it('holds unconfirmed messages even if the turn finishes before acknowledgement', async () => {
    const h = setup(); h.flush(); h.session.busy = false; h.session.codex.steerUncertain = true;
    h.ack(false); await settle();
    expect(h.session.queuedMessages).toEqual(h.batch); expect(h.session._codexUncertainSteer).toBe(true);
    expect(h.context.flushPendingSessionQueue).not.toHaveBeenCalled(); expect(h.context.commitDispatchedUserTurn).not.toHaveBeenCalled();
  });
  it('ignores an acknowledgement from a replaced session', async () => {
    const h = setup(); h.flush(); h.context.sessions.set('room', { alive: true }); h.ack(true); await settle();
    expect(h.context.finalizeSentQueue).not.toHaveBeenCalled(); expect(h.context.commitDispatchedUserTurn).not.toHaveBeenCalled();
  });
});

describe('MCP prompt reply routing', () => {
  it('never buffers a live-only card while waiting for a conversation ID', () => {
    const { session, context } = setup();
    Object.assign(context, { JOURNAL_ENABLED: true, journalConvoIdFor: () => null, journalBufferPush: vi.fn() });
    vm.runInContext(sourceOf('journalPublish'), context);
    expect(context.journalPublish(session, 'publishPrompt', {}, { liveOnly: true })).toBe(false);
    expect(context.journalBufferPush).not.toHaveBeenCalled();
    expect(context.journalPublish(session, 'publishPrompt', {})).toBe(true);
    expect(context.journalBufferPush).toHaveBeenCalledOnce();
  });

  it('requires the current card and its opaque choice through the Journal route', async () => {
    const { session, context } = setup();
    const respond = vi.fn(() => true);
    const publish = vi.fn(() => true);
    const notice = vi.fn();
    const retireApproval = vi.fn();
    session.codexPrompts = new CodexPromptQueue({ respond, publish, notice, retireApproval });
    vm.runInContext(['noteQuestionPromptEcho', 'journalHandleInboundEvent', 'journalOnPromptReply'].map(sourceOf).join('\n'), context);
    const log = { warn: vi.fn() };
    Object.assign(context, {
      findSessionByClaudeSessionId: () => session, journalPublisher: { identity: () => ({ deviceId: 7 }), flushCursor: vi.fn() },
      userMessageCause, rearmPreReapHandoff: vi.fn(), releaseReconcilePending: () => false, console: log,
      journalInputConsumer: createJournalInputConsumer({
        isControlConvo: () => false, findSessionByConvoId: () => session,
        routePromptReply: context.journalOnPromptReply, ownerName: () => 'alice', log,
      }),
    });
    let seq = 0;
    const frame = (type, payload, sender = 'user:alice', sender_device_id = 7, convo_id = 'convo') => {
      context.journalHandleInboundEvent({ kind: 'journal', seq: ++seq, convo_id, type, payload, sender, sender_device_id });
      return seq;
    };
    const request = id => ({ id, method: 'mcpServer/elicitation/request', params: {
      mode: 'form', serverName: 'files', requestedSchema: { type: 'object', properties: {} },
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'read', tool_params: { path: 'sample.txt' },
        tool_params_display: [{ name: 'path', value: 'sample.txt' }] },
    } });
    session.codexPrompts.add(request(1));
    session.codexPrompts.add(request(2));
    await settle();
    const first = publish.mock.lastCall[0];
    const tap = { choice: first.options[0].value };
    expect(context.journalRoutePromptReply(session, tap)).toBeNull();
    expect(context.journalRoutePromptReply(session, { ...tap, target_seq: 1 })).toBeNull();
    frame('prompt', first, 'agent:box-a');
    frame('prompt_reply', { target_seq: 1, choice: first.options[1].value, text: null });
    await settle();
    const next = publish.mock.lastCall[0];
    const choice = next.options[0].value;
    frame('prompt_reply', { target_seq: 1, choice });
    frame('prompt', next, 'agent:box-b', 8);
    frame('prompt_reply', { target_seq: 4, choice });
    frame('prompt', { ...next, question: 'Different call' }, 'agent:box-a');
    frame('prompt_reply', { target_seq: 6, choice });
    frame('prompt', next, 'agent:box-a', 7, 'alias');
    expect(session.codexPrompts.active.targetSeq).toBeUndefined();
    const current = frame('prompt', next, 'agent:box-a');
    frame('prompt_reply', { target_seq: current, choice }, 'user:alice', 9, 'alias');
    frame('prompt_reply', { choice });
    frame('prompt_reply', { target_seq: 1, choice });
    frame('prompt_reply', { target_seq: current, choice: first.options[0].value });
    frame('prompt_reply', { target_seq: current, text: '1' });
    frame('prompt_reply', { target_seq: current, choice }, 'user:bob');
    expect(respond.mock.calls).toEqual([[1, { action: 'decline', content: null }]]);
    frame('prompt_reply', { target_seq: current, choice, text: null });
    expect(respond).toHaveBeenLastCalledWith(2, { action: 'accept', content: {} });
    expect(context.recordUserAnswer.mock.calls.map(([, label]) => label)).toEqual(['Deny', 'Allow once']);
    session.codexPrompts.add(request(3));
    await settle();
    const replayed = frame('prompt', publish.mock.lastCall[0], 'agent:box-a', null);
    expect(retireApproval).toHaveBeenCalledExactlyOnceWith(replayed);
    expect(respond).toHaveBeenLastCalledWith(3, expect.objectContaining({ action: 'cancel' }));
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('reconnecting'));
    expect(session.codexPrompts.active).toBeNull();
    session.codexPrompts.add(request(4));
    await settle();
    const pending = publish.mock.lastCall[0];
    session.codexPrompts.clear();
    const late = frame('prompt', pending, 'agent:box-a');
    expect(retireApproval).toHaveBeenLastCalledWith(late);
    expect(respond).toHaveBeenLastCalledWith(4, expect.objectContaining({ action: 'cancel' }));
  });
});

describe('asynchronous question answer delivery', () => {
  function question(h) {
    h.session.codexPrompts = new CodexPromptQueue({ publish: () => true,
      submitAsync: (text, causes) => h.context.submitCodexAsyncAnswer(h.session, text, causes) });
    h.session.codexPrompts.addAsync('question', [{ title: 'Which feature?', options: ['Models', 'Tokens'] }]);
    return (causes = null) => h.context.journalRoutePromptReply(h.session, { choice: h.session.codexPrompts.active.options[1].value }, { causes });
  }
  const reply = [{ kind: 'user_message', ref: 'convo:77', at: 1 }];
  it('an answer after the turn ended starts its turn with the user\'s reply as its cause', () => {
    const h = setup(); h.session.busy = false;
    expect(question(h)(reply)).toBe('Tokens');
    expect(h.context.sendToSession).toHaveBeenCalledWith(h.session, [{ type: 'text', text: 'Which feature?\nTokens' }], { skipJournalMirror: true, causes: reply, queuedEntries: [[{ type: 'text', text: 'Which feature?\nTokens' }]] });
  });
  it('an answer steered into the running turn adds the user\'s reply to its causes', () => {
    const h = setup(); h.session.currentTurn = { causes: [{ kind: 'other', at: 0 }], startedAt: 0 };
    expect(question(h)(reply)).toBe('Tokens');
    expect(h.session.currentTurn.causes.map(c => c.ref)).toEqual([undefined, 'convo:77']);
  });
  it('steers a selected answer without releasing unrelated queued messages or duplicating history', async () => {
    const h = setup(); h.session.queuedMessages = h.batch;
    const notification = { id: 'unrelated' }; h.session.queueNotifications = [notification];
    expect(question(h)()).toBe('Tokens');
    expect(h.session.codex.steer).toHaveBeenCalledWith([{ type: 'text', text: 'Which feature?\nTokens' }]);
    expect(h.context.recordUserAnswer).not.toHaveBeenCalled();
    expect(h.context.commitDispatchedUserTurn).not.toHaveBeenCalled();
    h.ack(true); await settle();
    expect(h.context.commitDispatchedUserTurn).toHaveBeenCalledExactlyOnceWith(h.session, 'Which feature?\nTokens', null);
    expect(h.context.journalPublishUserItem).not.toHaveBeenCalled();
    expect(h.context.finalizeSentQueue).toHaveBeenCalledWith('convo', []);
    expect(h.session.queuedMessages).toBe(h.batch);
    expect(h.session.queueNotifications).toEqual([notification]);
  });
  it('starts a normal user turn for an answer received after the assistant finishes', () => {
    const h = setup(); h.session.busy = false;
    expect(question(h)()).toBe('Tokens');
    expect(h.session.codex.steer).not.toHaveBeenCalled();
    expect(h.context.sendToSession).toHaveBeenCalledWith(h.session, [{ type: 'text', text: 'Which feature?\nTokens' }], { skipJournalMirror: true, causes: null, queuedEntries: [[{ type: 'text', text: 'Which feature?\nTokens' }]] });
    expect(h.context.recordUserAnswer).not.toHaveBeenCalled();
  });
  it('retains rejected answers and keeps queue notification positions aligned', async () => {
    const h = setup(); h.session.queuedMessages = h.batch;
    const notification = { id: 'unrelated' }; h.session.queueNotifications = [notification];
    question(h)(); h.ack(false); await settle();
    expect(h.session.queuedMessages).toEqual([[{ type: 'text', text: 'Which feature?\nTokens' }], ...h.batch]);
    expect(h.session.queueNotifications).toEqual([{}, notification]);
    expect(h.context.recordUserAnswer).not.toHaveBeenCalled();
    expect(h.context.commitDispatchedUserTurn).not.toHaveBeenCalled();
  });
  it('holds new answers without retrying uncertain prior messages', () => {
    const h = setup(); h.session._codexUncertainSteer = true; h.session.queuedMessages = [...h.batch];
    h.session.queueNotifications = [{ id: 'unconfirmed' }];
    expect(question(h)()).toBe('Tokens');
    expect(h.session.codex.steer).not.toHaveBeenCalled();
    expect(h.session._codexUncertainSteer).toBe(true);
    expect(h.session.queuedMessages).toEqual([...h.batch, [{ type: 'text', text: 'Which feature?\nTokens' }]]);
    expect(h.session.queueNotifications).toEqual([{ id: 'unconfirmed' }, {}]);
  });
  it('retains an answer for the replacement when a restart is parked', () => {
    const h = setup(); h.session._deferredCommandText = '!restart --browser';
    expect(question(h)()).toBe('Tokens');
    expect(h.session.codex.steer).not.toHaveBeenCalled();
    expect(h.session.queuedMessages).toEqual([[{ type: 'text', text: 'Which feature?\nTokens' }]]);
    expect(h.session.queueNotifications).toEqual([{}]);
  });
});
