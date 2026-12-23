import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  STEER_HOLD_BACKSTOP_MS, applySteerLifecycle, beginSteerHold, buildSteerLine, canSteerClaude, canSteerCodexItem, queueBlocksSteer,
  claudeSteerEnabled, claudeItemSteerEnabled, steerCauseKinds, endSteerHold, noteSteerWritten, takeUnstartedSteers, resetClaudeSteer, steerOriginFromCauses, steerPendingTurn,
} from '../lib/claude-steer.js';
import { markBridgeOrigin } from '../lib/queue-flush.js';

function steerable(overrides = {}) {
  return {
    agent: 'claude', alive: true, busy: true, _turnInitSeen: true,
    proc: { stdin: { write: vi.fn(), writable: true } }, queuedMessages: null,
    ...overrides,
  };
}
const ctx = (overrides = {}) => ({ enabled: true, origin: 'user', text: 'also check the tests', ...overrides });

describe('claudeSteerEnabled', () => {
  it('queues in Matron by default and steers only when queueing is turned off', () => {
    expect(claudeSteerEnabled({})).toBe(false);
    expect(claudeSteerEnabled({ MATRON_CLAUDE_QUEUE_IN_MATRON: '' })).toBe(false);
    expect(claudeSteerEnabled({ MATRON_CLAUDE_QUEUE_IN_MATRON: 'no' })).toBe(false);
    for (const v of ['1', 'true', 'on']) {
      expect(claudeSteerEnabled({ MATRON_CLAUDE_QUEUE_IN_MATRON: v })).toBe(false);
    }
    for (const v of ['0', 'false', 'off', 'OFF', ' False ']) {
      expect(claudeSteerEnabled({ MATRON_CLAUDE_QUEUE_IN_MATRON: v })).toBe(true);
    }
  });
});

describe('claudeItemSteerEnabled', () => {
  it('steers item replies by default and queues them only when asked to', () => {
    expect(claudeItemSteerEnabled({})).toBe(true);
    expect(claudeItemSteerEnabled({ MATRON_CLAUDE_QUEUE_ITEM_REPLIES: '' })).toBe(true);
    for (const v of ['0', 'false', 'off', 'no']) {
      expect(claudeItemSteerEnabled({ MATRON_CLAUDE_QUEUE_ITEM_REPLIES: v })).toBe(true);
    }
    for (const v of ['1', 'true', 'on', 'ON', ' True ']) {
      expect(claudeItemSteerEnabled({ MATRON_CLAUDE_QUEUE_ITEM_REPLIES: v })).toBe(false);
    }
  });
  it('does not depend on the typed-message switch', () => {
    expect(claudeItemSteerEnabled({ MATRON_CLAUDE_QUEUE_IN_MATRON: '1' })).toBe(true);
    expect(claudeItemSteerEnabled({ MATRON_CLAUDE_QUEUE_IN_MATRON: '0', MATRON_CLAUDE_QUEUE_ITEM_REPLIES: '1' })).toBe(false);
  });
});

describe('steerOriginFromCauses', () => {
  const entry = (...kinds) => Object.assign([{ type: 'text', text: 'x' }], { cause: kinds.map(kind => ({ kind })) });
  it('is user only when every entry carries only user message, item reply or item tap causes', () => {
    expect(steerOriginFromCauses([entry('user_message')])).toBe('user');
    expect(steerOriginFromCauses([entry('user_message'), entry('item_reply')])).toBe('user');
    expect(steerOriginFromCauses([entry('item_tap')])).toBe('user');
    expect(steerOriginFromCauses([entry('item_reply', 'item_tap')])).toBe('user');
  });
  it('limits the kinds to the switches that are on', () => {
    const items = steerCauseKinds({ items: true });
    expect(steerOriginFromCauses([entry('item_reply')], items)).toBe('user');
    expect(steerOriginFromCauses([entry('item_tap')], items)).toBe('user');
    expect(steerOriginFromCauses([entry('user_message')], items)).toBeNull();
    expect(steerOriginFromCauses([entry('item_reply'), entry('user_message')], items)).toBeNull();
    const chat = steerCauseKinds({ chat: true });
    expect(steerOriginFromCauses([entry('user_message')], chat)).toBe('user');
    expect(steerOriginFromCauses([entry('item_tap')], chat)).toBeNull();
    expect(steerOriginFromCauses([entry('item_tap')], steerCauseKinds())).toBeNull();
    // An unknown kind never steers, whatever set is passed.
    expect(steerOriginFromCauses([entry('reminder')], new Set(['reminder']))).toBeNull();
  });
  it('is null for reminders, carry-ons, mixed or cause-less entries', () => {
    expect(steerOriginFromCauses([entry('reminder')])).toBeNull();
    expect(steerOriginFromCauses([entry('carry_on')])).toBeNull();
    expect(steerOriginFromCauses([entry('user_message'), entry('room_message')])).toBeNull();
    expect(steerOriginFromCauses([entry('user_message', 'other')])).toBeNull();
    expect(steerOriginFromCauses([[{ type: 'text', text: 'x' }]])).toBeNull();
    expect(steerOriginFromCauses([])).toBeNull();
  });
});

describe('queueBlocksSteer', () => {
  const typed = (text) => [{ type: 'text', text }];
  const bridge = (text) => markBridgeOrigin([{ type: 'text', text }]);

  it('lets a reply overtake entries the bridge wrote', () => {
    expect(queueBlocksSteer({ queuedMessages: [bridge('reminder'), bridge('room update')] })).toBe(false);
    expect(canSteerClaude(steerable({ queuedMessages: [bridge('reminder')] }), ctx())).toEqual({ ok: true });
  });

  it("never overtakes the user's own waiting message, alone or among bridge entries", () => {
    expect(queueBlocksSteer({ queuedMessages: [typed('earlier')] })).toBe(true);
    expect(queueBlocksSteer({ queuedMessages: [bridge('reminder'), typed('earlier')] })).toBe(true);
  });

  it('never overtakes a waiting /compact, even one the bridge queued', () => {
    expect(queueBlocksSteer({ queuedMessages: [bridge('/compact')] })).toBe(true);
  });

  it('is false for an empty queue and for the batch being flushed', () => {
    const queue = [typed('now')];
    expect(queueBlocksSteer({ queuedMessages: null })).toBe(false);
    expect(queueBlocksSteer({ queuedMessages: [] })).toBe(false);
    expect(queueBlocksSteer({ queuedMessages: queue }, queue)).toBe(false);
  });
});

describe('canSteerCodexItem', () => {
  const codex = (overrides = {}) => ({
    agent: 'codex', alive: true, busy: true, codex: { transport: 'app-server' }, queuedMessages: null, ...overrides,
  });
  const cctx = (overrides = {}) => ({ enabled: true, origin: 'user', text: 'Yes, ship it', ...overrides });

  it('accepts an item reply into a running app-server turn', () => {
    expect(canSteerCodexItem(codex(), cctx())).toEqual({ ok: true });
  });

  it.each([
    ['disabled', s => s, { enabled: false }],
    ['not-user-text', s => s, { origin: null }],
    ['codex-exec', s => { s.codex = { transport: 'exec' }; }, {}],
    ['codex-exec', s => { s.codex = null; }, {}],
    ['idle', s => { s.busy = false; }, {}],
    ['no-process', s => { s.alive = false; }, {}],
    ['foreign-turn', s => { s.codex.guestActive = true; }, {}],
    ['foreign-turn', s => { s.foreignTurn = { person: 'someone' }; }, {}],
    ['steer-pending', s => { s._codexSteerPending = { queued: [] }; }, {}],
    ['steer-unconfirmed', s => { s._codexUncertainSteer = true; }, {}],
    ['account-flow', s => { s._codexLoginId = 'login'; }, {}],
    ['deferred-command', s => { s._deferredCommandText = '!restart'; }, {}],
    ['deferred-control', s => { s._deferredControls = { compact: { id: 'x' } }; }, {}],
    ['restart-pending', s => { s._selfRestartPending = true; }, {}],
    ['awaiting-answer', s => { s.pendingQuestions = [{ question: 'q' }]; }, {}],
    ['queue-not-empty', s => { s.queuedMessages = [[{ type: 'text', text: 'earlier' }]]; }, {}],
    ['empty', s => s, { text: '  ' }],
    ['command', s => s, { text: '/compact' }],
    ['magic-word', s => s, { text: 'send' }],
  ])('refuses with %s', (reason, mutate, overrides) => {
    const session = codex();
    mutate(session);
    expect(canSteerCodexItem(session, cctx(overrides))).toEqual({ ok: false, reason });
  });
});

describe('canSteerClaude', () => {
  it('accepts plain user text into a running, initialised print-mode turn', () => {
    expect(canSteerClaude(steerable(), ctx())).toEqual({ ok: true });
  });

  it('accepts the session queue itself as the batch being flushed', () => {
    const queue = [[{ type: 'text', text: 'now' }]];
    expect(canSteerClaude(steerable({ queuedMessages: queue }), ctx({ batch: queue }))).toEqual({ ok: true });
  });

  const cases = [
    ['disabled', s => s, { enabled: false }],
    ['not-user-text', s => s, { origin: 'reminder' }],
    ['not-user-text', s => s, { origin: undefined }],
    ['codex', s => { s.agent = 'codex'; }, {}],
    ['codex', s => { s.codex = { transport: 'app-server' }; }, {}],
    ['interactive', s => { s.iv = { alive: true }; }, {}],
    ['idle', s => { s.busy = false; }, {}],
    ['no-process', s => { s.alive = false; }, {}],
    ['no-process', s => { s.proc = null; }, {}],
    ['no-process', s => { s.proc.stdin.destroyed = true; }, {}],
    ['no-process', s => { s.proc.stdin.writable = false; }, {}],
    ['no-process', s => { s._autoStopped = true; }, {}],
    ['input-held', s => s, { inputHeld: true }],
    ['pre-init', s => { s._turnInitSeen = false; }, {}],
    ['pre-init', s => { delete s._turnInitSeen; }, {}],
    ['interrupt-pending', s => { s.pendingInterrupt = { cancel() {} }; }, {}],
    ['compact-running', s => { s._operatorCompactPending = true; }, {}],
    ['deferred-command', s => { s._deferredCommandText = '!restart'; }, {}],
    ['deferred-control', s => { s._deferredControls = { turn: { id: 'x' } }; }, {}],
    ['restart-pending', s => { s._selfRestartPending = true; }, {}],
    ['foreign-turn', s => { s.foreignTurn = { person: 'someone' }; }, {}],
    ['awaiting-answer', s => { s.waitingForAnswer = true; }, {}],
    ['awaiting-answer', s => { s.pendingQuestions = [{ question: 'q' }]; }, {}],
    ['awaiting-answer', s => { s.pendingPlan = 'plan'; }, {}],
    ['queue-not-empty', s => { s.queuedMessages = [[{ type: 'text', text: 'earlier' }]]; }, {}],
    ['queue-not-empty', s => { s.queuedMessages = [[{ type: 'text', text: '/compact' }]]; }, {}],
    ['queue-not-empty', s => { s.queuedMessages = [[{ type: 'text', text: 'later' }]]; }, { batch: [[{ type: 'text', text: 'this one' }]] }],
    ['empty', s => s, { text: '   ' }],
    ['command', s => s, { text: '/compact' }],
    ['command', s => s, { text: '//literal' }],
    ['command', s => s, { text: '!esc' }],
    ['magic-word', s => s, { text: 'send' }],
    ['magic-word', s => s, { text: 'Cancel' }],
    ['magic-word', s => s, { text: 'interrupt' }],
  ];
  it.each(cases)('refuses with %s', (reason, mutate, ctxOverrides) => {
    const session = steerable();
    mutate(session);
    expect(canSteerClaude(session, ctx(ctxOverrides))).toEqual({ ok: false, reason });
  });

  it('treats an empty parked-controls object as nothing parked', () => {
    expect(canSteerClaude(steerable({ _deferredControls: {} }), ctx())).toEqual({ ok: true });
  });
});

describe('buildSteerLine', () => {
  it('writes the normal user message plus the lifecycle fields', () => {
    const line = buildSteerLine([{ type: 'text', text: 'hi' }], 'u-1');
    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual({
      type: 'user', uuid: 'u-1', session_id: '', parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    });
  });
});

describe('lifecycle bookkeeping', () => {
  afterEach(() => vi.useRealTimers());

  it('tracks state per uuid, never backwards, and deletes on completed', () => {
    const s = {};
    noteSteerWritten(s, 'a', 1);
    expect(steerPendingTurn(s)).toBe(true);
    expect(applySteerLifecycle(s, { type: 'command_lifecycle', command_uuid: 'a', state: 'queued' })).toBe(true);
    expect(s._steered.get('a').state).toBe('queued');
    expect(steerPendingTurn(s)).toBe(true);
    applySteerLifecycle(s, { type: 'command_lifecycle', command_uuid: 'a', state: 'started' });
    applySteerLifecycle(s, { type: 'command_lifecycle', command_uuid: 'a', state: 'queued' });
    expect(s._steered.get('a').state).toBe('started');
    expect(steerPendingTurn(s)).toBe(false);
    applySteerLifecycle(s, { type: 'command_lifecycle', command_uuid: 'a', state: 'completed' });
    expect(s._steered.has('a')).toBe(false);
  });

  it('ignores unknown uuids and non-lifecycle events', () => {
    const s = {};
    noteSteerWritten(s, 'a');
    expect(applySteerLifecycle(s, { type: 'command_lifecycle', command_uuid: 'other', state: 'started' })).toBe(true);
    expect(s._steered.get('a').state).toBe('written');
    expect(applySteerLifecycle({}, { type: 'command_lifecycle', command_uuid: 'x', state: 'queued' })).toBe(true);
    expect(applySteerLifecycle(s, { type: 'assistant' })).toBe(false);
  });

  it('a started event ends an armed hold before the backstop', () => {
    vi.useFakeTimers();
    const s = {};
    noteSteerWritten(s, 'a');
    const onBackstop = vi.fn();
    beginSteerHold(s, { onBackstop });
    applySteerLifecycle(s, { type: 'command_lifecycle', command_uuid: 'a', state: 'started' });
    expect(s._steerHold).toBeNull();
    vi.advanceTimersByTime(STEER_HOLD_BACKSTOP_MS * 2);
    expect(onBackstop).not.toHaveBeenCalled();
  });

  it('the backstop drops unstarted entries and then calls back', () => {
    vi.useFakeTimers();
    const s = {};
    noteSteerWritten(s, 'a');
    noteSteerWritten(s, 'b');
    s._steered.get('b').state = 'started';
    const onBackstop = vi.fn(() => {
      expect(steerPendingTurn(s)).toBe(false);
    });
    beginSteerHold(s, { onBackstop });
    vi.advanceTimersByTime(STEER_HOLD_BACKSTOP_MS - 1);
    expect(onBackstop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onBackstop).toHaveBeenCalledTimes(1);
    expect(s._steered.has('a')).toBe(false);
    expect(s._steered.has('b')).toBe(true);
    expect(s._steerHold).toBeNull();
  });

  it('endSteerHold and resetClaudeSteer cancel the timer', () => {
    vi.useFakeTimers();
    const s = {};
    const onBackstop = vi.fn();
    beginSteerHold(s, { onBackstop });
    endSteerHold(s);
    beginSteerHold(s, { onBackstop });
    noteSteerWritten(s, 'a');
    resetClaudeSteer(s);
    expect(s._steered).toBeNull();
    expect(s._steerHold).toBeNull();
    vi.advanceTimersByTime(STEER_HOLD_BACKSTOP_MS * 2);
    expect(onBackstop).not.toHaveBeenCalled();
  });

  it('takeUnstartedSteers keeps started entries', () => {
    const s = {};
    noteSteerWritten(s, 'a');
    noteSteerWritten(s, 'b');
    s._steered.get('b').state = 'started';
    takeUnstartedSteers(s);
    expect([...s._steered.keys()]).toEqual(['b']);
  });
});
