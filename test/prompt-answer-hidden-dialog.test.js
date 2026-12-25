// A permission dialog hidden from the chat owns the terminal: a late answer to
// an OLDER question must not be typed into it, and must not be lost either.
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InteractiveSession } from '../lib/interactive-session.js';
import { promptButtons, promptResponseForButton, resolveInteractivePromptChoice, INCOMPLETE_PROMPT_NOTICE } from '../lib/prompt-buttons.js';
import { parseOptionReply } from '../lib/prompt-reply.js';
import { sendDelayedPromptAnswer } from '../lib/prompt-answer-delivery.js';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
function sourceOf(name) {
  const start = source.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  if (start === -1) throw new Error(`function ${name} not found in index.js`);
  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}
const notices = source.match(/^const (PERMISSION_(CARD_WAITING|ANSWER_PENDING)|PROMPT_(OFF_SCREEN|SCREEN_CHANGING))_NOTICE = .*$/gm).join('\n');

const numbered = {
  id: 'older', kind: 'numbered', question: 'Which one?', questionComplete: true,
  options: [{ key: '1', label: 'First' }, { key: '2', label: 'Second' }],
};
const arrowMenu = { ...numbered, kind: 'arrow-menu' };
const yesNo = {
  id: 'older', kind: 'yes-no', question: 'Carry on?', questionComplete: true,
  options: [{ key: 'y', label: 'Yes' }, { key: 'n', label: 'No' }],
};
const DOWN = '\x1b[B';

function makeTerminal() {
  const writes = [];
  const tail = new EventEmitter();
  tail.stop = () => Promise.resolve();
  const pty = { onData() {}, onExit() {}, write: (d) => writes.push(d) };
  const iv = new InteractiveSession({ roomId: 'room', workdir: '/tmp', sessionId: 'session', ptyHandle: pty, tail });
  iv.alive = true;
  iv.pty = pty;
  iv.detector.reset = vi.fn();
  return { iv, writes };
}

function setup(prompt) {
  const { iv, writes } = makeTerminal();
  const dialog = { hidden: true, unanswered: 1 };
  iv.inputGuard = () => dialog.hidden;
  const session = { alive: true, roomId: 'room', iv, pendingInteractivePrompt: prompt, sendCallback: vi.fn() };
  const explicit = {
    console: { log() {}, warn() {} },
    promptButtons, promptResponseForButton, resolveInteractivePromptChoice, parseOptionReply, INCOMPLETE_PROMPT_NOTICE,
    permissionDialogHidden: () => dialog.hidden,
    permissionRegistry: { pendingFor: () => dialog.unanswered },
    dispatchJournalBridgeCommand: async () => false,
    dispatchPlanBuild: async () => false,
    dispatchJournalRescueKeystroke: async () => false,
    effortFlowHoldsInput: () => false,
    noteEffortConfirmationAnswer: () => false,
    sendTextToSession: vi.fn(() => true),
    journalPublishNotice: vi.fn(),
    journalConvoIdFor: () => 'convo',
    journalPublisher: { flushCursor: vi.fn() },
    journalInputConsumer: { queueRelease: { classifyBySeq: () => ({ state: 'unknown' }) } },
  };
  const lifted = ['permissionDialogNotice', 'promptLeftScreen', 'refusePromptOffScreen', 'journalRouteTextToSession', 'maybeResolveInteractivePrompt', 'journalRoutePromptReply', 'journalOnPromptReply']
    .map(sourceOf).join('\n');
  const context = { ...explicit };
  for (const [, name] of lifted.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'await'].includes(name)) continue;
    if (!(name in context) && !(name in globalThis) && !lifted.includes(`function ${name}(`)) context[name] = vi.fn();
  }
  vm.createContext(context);
  vm.runInContext(`${notices}\n${lifted}`, context);
  const told = () => [...session.sendCallback.mock.calls, ...context.journalPublishNotice.mock.calls.map((c) => c.slice(1))]
    .map((c) => String(c[0]));
  return { session, context, writes, dialog, told };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('an older prompt answered while a hidden permission dialog is up', () => {
  it.each([
    ['numbered', numbered, '2', ['2', '\r']],
    ['arrow menu', arrowMenu, '2', [DOWN, '\r']],
    ['yes-no', yesNo, 'yes', ['y', '\r']],
  ])('keeps a typed reply to a %s prompt off the terminal, then accepts it', async (_, prompt, reply, keys) => {
    const h = setup(prompt);
    expect(await h.context.journalRouteTextToSession(h.session, reply)).toBe(false);
    vi.runAllTimers();
    expect(h.writes).toEqual([]);
    expect(h.session.pendingInteractivePrompt).toBe(prompt);
    expect(h.context.sendTextToSession).not.toHaveBeenCalled();
    expect(h.told()).toEqual([expect.stringContaining('Answer the card first')]);

    h.dialog.hidden = false;
    await h.context.journalRouteTextToSession(h.session, reply);
    vi.runAllTimers();
    expect(h.writes).toEqual(keys);
    expect(h.session.pendingInteractivePrompt).toBeNull();
  });

  it('neither drops the prompt nor forwards a reply that names no option', async () => {
    const h = setup(yesNo);
    await h.context.journalRouteTextToSession(h.session, 'what does this do?');
    expect(h.session.pendingInteractivePrompt).toBe(yesNo);
    expect(h.context.sendTextToSession).not.toHaveBeenCalled();
    expect(h.told()).toEqual([expect.stringContaining('Answer the card first')]);
  });

  it('asks for a moment, not for the card, once the card is answered but not collected', async () => {
    const h = setup(numbered);
    h.dialog.unanswered = 0;
    await h.context.journalRouteTextToSession(h.session, '2');
    h.context.journalOnPromptReply(h.session, { choice: promptButtons(numbered).buttons[1].value }, { seq: 1, convoId: 'convo' });
    vi.runAllTimers();
    expect(h.writes).toEqual([]);
    expect(h.session.pendingInteractivePrompt).toBe(numbered);
    expect(h.told()).toHaveLength(2);
    for (const text of h.told()) {
      expect(text).toContain('Try again in a few seconds');
      expect(text).not.toContain('Answer the card');
    }
  });

  // What an ordinary message meets: with Claude marked busy it waits in the
  // queue as usual, so the guard costs it nothing.
  it('queues an ordinary message while Claude is busy instead of refusing it', async () => {
    const h = setup(null);
    h.session.busy = true;
    Object.assign(h.context, {
      journalSessionCommandCtx: () => ({ sendReply: h.session.sendCallback }),
      tagCauses: (entry) => entry, markJournalOrigin: (entry) => entry,
      formatQueueSummary() {}, flushQueue() {}, clearQueueNotifications() {}, emitRelease() {}, QUEUE_EDIT_HOLD_MS: 0, AGENT_CODEX: 'codex',
    });
    await h.context.journalRouteTextToSession(h.session, 'and then run the tests');
    expect(h.context.sendTextToSession).not.toHaveBeenCalled();
    expect(h.told()).toEqual([]);
    expect(h.session.queuedMessages).toEqual([[{ type: 'text', text: 'and then run the tests' }]]);
  });

  it('still lets !esc through to the rescue keystrokes', () => {
    const h = setup(numbered);
    expect(h.context.maybeResolveInteractivePrompt(h.session, '!esc')).toBe(false);
    expect(h.session.pendingInteractivePrompt).toBe(numbered);
  });

  it('does not accept a tapped button, then accepts it once the card is answered', () => {
    const h = setup(numbered);
    const tap = { choice: promptButtons(numbered).buttons[1].value };
    h.context.journalOnPromptReply(h.session, tap, { seq: 1, convoId: 'convo' });
    vi.runAllTimers();
    expect(h.writes).toEqual([]);
    expect(h.session.pendingInteractivePrompt).toBe(numbered);
    expect(h.context.recordUserAnswer).not.toHaveBeenCalled();
    expect(h.context.joinHeldTurn).not.toHaveBeenCalled();
    expect(h.told()).toEqual([expect.stringContaining('Answer the card first')]);

    h.dialog.hidden = false;
    h.context.journalOnPromptReply(h.session, tap, { seq: 2, convoId: 'convo' });
    vi.runAllTimers();
    expect(h.writes).toEqual(['2', '\r']);
    expect(h.context.recordUserAnswer).toHaveBeenCalledWith(h.session, 'Second');
  });
});

describe('InteractiveSession.respondToPrompt and the input guard', () => {
  it.each([
    ['numbered', { kind: 'numbered', key: '12' }, ['1', '2']],
    ['arrow-menu', { kind: 'arrow-menu', key: '2' }, [DOWN, DOWN]],
  ])('types nothing for a %s answer while the guard is up', (_, response) => {
    const { iv, writes } = makeTerminal();
    iv.inputGuard = () => true;
    expect(iv.respondToPrompt(response)).toBe(false);
    vi.runAllTimers();
    expect(writes).toEqual([]);
    expect(iv.detector.reset).not.toHaveBeenCalled();
  });

  it.each([
    ['numbered', { kind: 'numbered', key: '12' }, ['1', '2']],
    ['arrow-menu', { kind: 'arrow-menu', key: '2' }, [DOWN, DOWN]],
  ])('sends no Enter for a %s answer when the guard comes up after the keys', (_, response, keys) => {
    const { iv, writes } = makeTerminal();
    let hidden = false;
    iv.inputGuard = () => hidden;
    expect(iv.respondToPrompt(response)).toBe(true);
    hidden = true;
    vi.runAllTimers();
    expect(writes).toEqual(keys);
  });
});

// A digit alone picks an option in Claude's permission dialogs ("2" may allow
// more than this one call), so an answer must not reach a dialog that is on
// screen before the hook has put it on a card.
describe('an answer to a prompt the screen no longer shows', () => {
  const MENU = 'Which one?\r\n\x1b[36m❯ 1. First\x1b[39m\r\n  2. Second\r\n';
  const HALF_DRAWN = '\x1b[2J\x1b[HBash command\r\n\r\n  rm -rf build\r\n\r\nDo\x1b[1Cyou\x1b[1Cwant\x1b[1Cto\x1b[1Cproceed?\r\n';
  const DIALOG = `${HALF_DRAWN}\x1b[36m❯ 1. Yes\x1b[39m\r\n  2. Yes, and always allow access to build/ from this project\r\n  3. No\r\n`;

  function shown({ gated = true } = {}) {
    const h = setup(null);
    h.dialog.hidden = false;
    h.session.iv.permissionDialogs = gated;
    h.session.iv.detector.reset = Object.getPrototypeOf(h.session.iv.detector).reset;
    h.session.iv.detector.on('prompt', (p) => { h.session.pendingInteractivePrompt = p; });
    const draw = (raw, settle = 300) => { h.session.iv.detector.feed(raw); vi.advanceTimersByTime(settle); };
    draw(MENU);
    expect(h.session.pendingInteractivePrompt).toMatchObject({ kind: 'numbered', question: 'Which one?' });
    return { ...h, draw };
  }
  const tapSecond = (h) => h.context.journalOnPromptReply(h.session,
    { choice: promptButtons(h.session.pendingInteractivePrompt).buttons[1].value }, { seq: 1, convoId: 'convo' });

  it('types it while the prompt is still up, with other output drawn since', async () => {
    const h = shown();
    h.draw('\x1b[1A✻ Working… (3s)\r\n', 0);
    expect(await h.context.journalRouteTextToSession(h.session, '2')).not.toBe(false);
    vi.advanceTimersByTime(50);
    expect(h.writes).toEqual(['2', '\r']);
  });

  it.each([['half-drawn', HALF_DRAWN], ['whole', DIALOG], ['question garbled by a partial repaint', '\x1b[36m❯ 1. Yes\x1b[39m\r\n  2. No']])(
    'types nothing once a permission dialog is being drawn (%s)', async (_, raw) => {
      for (const answer of [(h) => h.context.journalRouteTextToSession(h.session, '2'), tapSecond]) {
        const h = shown();
        h.draw(raw, 10);
        // A transcript update resets the detector while the dialog is drawn.
        h.session.iv.detector.reset();
        await answer(h);
        vi.advanceTimersByTime(60);
        expect(h.writes).toEqual([]);
        expect(h.context.sendTextToSession).not.toHaveBeenCalled();
        expect(h.told()).toEqual([expect.stringContaining('not typed')]);
      }
    });

  it('types nothing once another prompt has been read off the screen', async () => {
    const h = shown();
    const older = h.session.pendingInteractivePrompt;
    h.draw(DIALOG);
    h.session.pendingInteractivePrompt = older;
    await h.context.journalRouteTextToSession(h.session, '2');
    vi.advanceTimersByTime(60);
    expect(h.writes).toEqual([]);
  });

  it('shows the question again when Claude draws it again, and lets the next message through', async () => {
    const h = shown();
    const older = h.session.pendingInteractivePrompt;
    h.draw(HALF_DRAWN);
    await h.context.journalRouteTextToSession(h.session, '2');
    expect(h.writes).toEqual([]);
    expect(h.session.pendingInteractivePrompt).toBeNull();
    h.draw(`\x1b[2J\x1b[H${MENU}`);
    expect(h.session.pendingInteractivePrompt.question).toContain('Which one?');
    expect(h.session.pendingInteractivePrompt.options.map((o) => o.label)).toEqual(['First', 'Second']);
    expect(h.session.pendingInteractivePrompt.id).not.toBe(older.id);
    await h.context.journalRouteTextToSession(h.session, '2');
    vi.advanceTimersByTime(50);
    expect(h.writes).toEqual(['2', '\r']);
  });

  it('keeps the question while the screen is still changing', async () => {
    const h = shown();
    const own = 'Do you want to use the cache?\r\n❯ 1. Yes, use it\r\n  2. Skip this time\r\n';
    h.draw(own);
    const asked = h.session.pendingInteractivePrompt;
    h.draw(DIALOG, 10);
    await h.context.journalRouteTextToSession(h.session, '2');
    expect(h.writes).toEqual([]);
    expect(h.session.pendingInteractivePrompt).toBe(asked);
    // Closed again before the detector read it: the question is back.
    h.draw(`\x1b[2J\x1b[H${own}`, 10);
    await h.context.journalRouteTextToSession(h.session, '2');
    vi.advanceTimersByTime(50);
    expect(h.writes).toEqual(['2', '\r']);
  });

  it('is not misled by the question being repainted in two parts', async () => {
    const h = shown();
    h.draw('Do you want to use the cache?\r\n❯ 1. Yes, use it\r\n  2. Skip this time\r\n');
    h.draw('Do you want to', 10);
    await h.context.journalRouteTextToSession(h.session, '2');
    vi.advanceTimersByTime(50);
    expect(h.writes).toEqual(['2', '\r']);
  });

  it('notices a dialog drawn in the same burst as a repaint of the question', async () => {
    const h = shown();
    h.draw(MENU + HALF_DRAWN);
    await h.context.journalRouteTextToSession(h.session, '1');
    vi.advanceTimersByTime(60);
    expect(h.writes).toEqual([]);
  });

  it('notices a dialog that shares the question and its first option', async () => {
    const h = shown();
    h.draw('Do you want to proceed?\r\n❯ 1. Yes\r\n  2. Skip this time\r\n');
    h.draw(DIALOG, 10);
    await h.context.journalRouteTextToSession(h.session, '2');
    vi.advanceTimersByTime(60);
    expect(h.writes).toEqual([]);
  });

  it('notices a dialog that asks the same question with other options', async () => {
    const h = shown();
    h.draw('Do you want to proceed?\r\n❯ 1. Yes, use cache\r\n  2. Skip this time\r\n');
    h.draw('Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n', 10);
    await h.context.journalRouteTextToSession(h.session, '1');
    vi.advanceTimersByTime(60);
    expect(h.writes).toEqual([]);
  });

  it.each([
    ['numbered', 'Which one?\r\n❯ 1. First\r\n  2. Second\r\n', ['2', '\r']],
    ['a label the terminal wrapped', 'Which one?\r\n❯ 1. First\r\n     and foremost\r\n  2. Second\r\n', ['2', '\r']],
    ['arrow menu', 'Which one?\r\n❯ First\r\n  Second\r\n', [DOWN, '\r']],
  ])('answers a prompt under prose that says "do you want to" (%s)', async (_, menu, keys) => {
    const h = shown();
    h.draw(`\x1b[2J\x1b[HWhat do you want to do about the cache? Both work.\r\n\r\n${menu}`);
    await h.context.journalRouteTextToSession(h.session, '2');
    vi.advanceTimersByTime(50);
    expect(h.writes).toEqual(keys);
  });

  it('still lets !esc through', () => {
    const h = shown();
    h.draw(DIALOG, 10);
    expect(h.context.maybeResolveInteractivePrompt(h.session, '!esc')).toBe(false);
    expect(h.session.pendingInteractivePrompt).not.toBeNull();
  });

  it('answers a prompt that itself asks "Do you want to…", repaints included', async () => {
    const h = shown();
    const own = 'Do you want to use the cache?\r\n❯ 1. Yes\r\n  2. No thanks\r\n';
    h.draw(own);
    h.draw(own, 10);
    await h.context.journalRouteTextToSession(h.session, '2');
    vi.advanceTimersByTime(50);
    expect(h.writes).toEqual(['2', '\r']);
  });

  it('leaves a bypassed session, which shows no permission dialogs, as before', async () => {
    const h = shown({ gated: false });
    h.draw(HALF_DRAWN, 10);
    await h.context.journalRouteTextToSession(h.session, '2');
    vi.advanceTimersByTime(50);
    expect(h.writes).toEqual(['2', '\r']);
  });

  it('sends no Enter, and no free text, into a dialog drawn right after the keys', () => {
    const h = shown();
    expect(h.session.iv.respondToPrompt({ kind: 'numbered', key: '2' })).toBe(true);
    h.draw(HALF_DRAWN, 60);
    expect(h.writes).toEqual(['2']);

    const f = shown();
    const onError = vi.fn();
    expect(sendDelayedPromptAnswer(f.session, { response: { kind: 'numbered', key: '2' }, text: 'use both', onError })).toBe(true);
    vi.advanceTimersByTime(60);
    f.draw(HALF_DRAWN, 250);
    expect(f.writes).toEqual(['2', '\r']);
    expect(onError).toHaveBeenCalled();

    // Drawn after the text went in: the text stays unsent, no Enter follows it,
    // also once the detector has read the dialog.
    const t = shown();
    sendDelayedPromptAnswer(t.session, { response: { kind: 'numbered', key: '2' }, text: 'use both' });
    vi.advanceTimersByTime(260);
    expect(t.writes).toHaveLength(3);
    t.draw(DIALOG, 1000);
    expect(t.writes).toHaveLength(3);
  });
});
