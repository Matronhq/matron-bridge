// The Submit button on a question that takes several answers. The bytes in
// fixtures/submit-row.json are what Claude Code 2.1.358 drew for each arrow key
// in such a question: three options, the free-text row, then the Submit row.
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InteractiveSession } from '../lib/interactive-session.js';
import { promptButtons, promptResponseForButton, resolveInteractivePromptChoice, INCOMPLETE_PROMPT_NOTICE } from '../lib/prompt-buttons.js';
import { promptCardQuestion, SEVERAL_ANSWERS_NOTE } from '../lib/button-card-text.js';
import { sendPromptSubmit } from '../lib/prompt-answer-delivery.js';
import { cursorOnSubmitRow, onlyMenuRows } from '../lib/submit-row.js';

const real = JSON.parse(readFileSync(new URL('./fixtures/submit-row.json', import.meta.url), 'utf8'));
const DOWN = '\x1b[B';
const UP = '\x1b[A';
const SUBMIT_KEYS = [DOWN, DOWN, DOWN, DOWN, '\r'];
const LABELS = ['[ ] SQLite', '[ ] Postgres', '[ ] MySQL', '[ ] Type something else'];
const MENU = `Which database should the tests use?\r\n❯ 1. ${LABELS[0]}\r\n  2. ${LABELS[1]}\r\n  3. ${LABELS[2]}\r\n  4. ${LABELS[3]}\r\n     Submit\r\n`;

// A terminal that answers the arrow keys as the real Claude did. Row 5 is the
// Submit row, which the cursor does not move past.
function makeTerminal() {
  const writes = [];
  const tail = new EventEmitter();
  tail.stop = () => Promise.resolve();
  let feed;
  const claude = { row: 1, rows: 5, takesEnter: true, after: {} };
  const pty = {
    cols: 120, rows: 40,
    resize: vi.fn(),
    onData(cb) { feed = cb; }, onExit() {},
    write(d) {
      writes.push(d);
      let drawn = null;
      if (d === DOWN && claude.row < claude.rows) drawn = real.downFromRow[claude.row++];
      else if (d === UP) { claude.row -= 1; drawn = real.upFromSubmit; }
      else if (d === '\r' && claude.takesEnter) drawn = '\x1b[2K● Answered';
      if (drawn) setTimeout(() => feed(drawn), 10);
      const then = claude.after[writes.length];
      if (then) setTimeout(then, 20);
    },
  };
  const iv = new InteractiveSession({ roomId: 'room', workdir: '/tmp', sessionId: 'session', ptyHandle: pty, tail });
  const events = [];
  for (const name of ['submit-not-pressed', 'answer-not-taken', 'answer-settled']) {
    iv.on(name, (value) => events.push(value === undefined ? name : `${name} ${value}`));
  }
  const draw = (out, settle = 300) => { feed(out); vi.advanceTimersByTime(settle); };
  draw(MENU);
  return { iv, writes, events, draw, pty, claude, prompt: iv.detector.shown };
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the Submit button', () => {
  it('is added to a question that takes several answers, and to no other', () => {
    const { prompt } = makeTerminal();
    const built = promptButtons(prompt);
    expect(built.buttons.map((b) => b.label)).toEqual([...LABELS.slice(0, 3), 'Submit']);
    expect(resolveInteractivePromptChoice(prompt, built.buttons[3].value)).toMatchObject({ submit: true });
    expect(resolveInteractivePromptChoice(prompt, built.buttons[2].value)).toMatchObject({ index: 2, submit: false });
    const single = { ...prompt, options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }] };
    expect(promptButtons(single).buttons.map((b) => b.label)).toEqual(['Yes', 'No']);
  });

  it('is described on the card, and not listed as an option', () => {
    const { prompt } = makeTerminal();
    const described = { ...prompt, options: prompt.options.map((o) => ({ ...o, description: 'A database' })) };
    const text = promptCardQuestion(described, promptButtons(described).buttons);
    expect(text).toContain(SEVERAL_ANSWERS_NOTE);
    expect(SEVERAL_ANSWERS_NOTE).toContain('Tap Submit');
    expect(text).toContain('3. [ ] MySQL: A database');
    expect(text).not.toContain('4.');
  });

  // Ticking Claude's free-text row without typing in it adds no answer.
  it('comes without a button for the free-text row, until that row holds an answer', () => {
    const { prompt } = makeTerminal();
    expect(promptButtons(prompt).buttons.map((b) => b.label)).not.toContain('[ ] Type something else');
    expect(SEVERAL_ANSWERS_NOTE).toContain('type it');
    const typed = { ...prompt, options: [...prompt.options.slice(0, 3), { key: '4', label: '[✔] DuckDB' }] };
    const built = promptButtons(typed);
    expect(built.buttons.map((b) => b.label)).toEqual([...LABELS.slice(0, 3), '[✔] DuckDB', 'Submit']);
    expect(resolveInteractivePromptChoice(typed, built.buttons[3].value)).toMatchObject({ index: 3, submit: false });
  });
});

describe('finding the Submit row', () => {
  it('sees the cursor on it, reading "Submit" or "Next"', () => {
    expect(cursorOnSubmitRow(real.downFromRow[4])).toBe(true);
    expect(cursorOnSubmitRow(real.downToNext)).toBe(true);
    expect(cursorOnSubmitRow('  ❯    Submit\r\n')).toBe(true);
  });

  it.each([
    ['the second option', real.downFromRow[1]],
    ['the free-text row', real.downFromRow[3]],
    ['the free-text row again, coming back up', real.upFromSubmit],
    ['an option that reads "Submit"', '\r\x1b[2C\x1b[38;5;153m❯\x1b[12GSubmit\x1b[39m\r\n'],
    ['the "Submit answers" menu', '❯ 1. Submit answers\r\n  2. Cancel\r\n'],
    ['a row that only starts with the word', '❯\x1b[8GSubmit anyway\r\n'],
    ['a later cursor elsewhere', `${real.downFromRow[4]}\r\n❯ 1. Yes`],
  ])('does not see it on %s', (_, raw) => {
    expect(cursorOnSubmitRow(raw)).toBe(false);
  });

  it('counts only rows of the menu itself', () => {
    const { prompt, iv, draw } = makeTerminal();
    for (const bytes of [...Object.values(real.downFromRow), real.upFromSubmit]) draw(bytes);
    expect(onlyMenuRows(iv.detector.drawnRowsSince(), prompt.options)).toBe(true);
    for (const other of ['doyouwanttoproceed?', 'whichrunnershouldthetestsuse?', '[]vitest', 'runningtests…']) {
      expect(onlyMenuRows(['❯submit', other], prompt.options)).toBe(false);
    }
  });
});

describe('pressing Submit', () => {
  it('moves down to the Submit row, presses Enter there and has the screen drawn again', () => {
    const t = makeTerminal();
    expect(t.iv.pressSubmit()).toBe(true);
    vi.advanceTimersByTime(3000);
    expect(t.writes).toEqual(SUBMIT_KEYS);
    expect(t.events).toEqual(['answer-settled true']);
    expect(t.pty.resize).toHaveBeenCalled();
    expect(t.iv.detector.answering).toBe(false);
  });

  it('steps off the row and back when the cursor is on it already', () => {
    const t = makeTerminal();
    t.claude.row = 5;
    expect(t.iv.pressSubmit()).toBe(true);
    vi.advanceTimersByTime(3000);
    expect(t.writes).toEqual([DOWN, DOWN, DOWN, DOWN, UP, DOWN, '\r']);
    expect(t.events).toEqual(['answer-settled true']);
  });

  it('presses no Enter when the Submit row cannot be seen', () => {
    const t = makeTerminal();
    t.claude.rows = 4;
    expect(t.iv.pressSubmit()).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(t.writes).not.toContain('\r');
    expect(t.events).toEqual(['submit-not-pressed', 'answer-settled false']);
  });

  it.each([
    ['something else was drawn', (t) => t.draw('\r\nWhich runner should the tests use?\r\n', 0)],
    ['a hidden permission dialog went up', (t) => { t.iv.inputGuard = () => true; }],
    ['a permission dialog was drawn', (t) => {
      t.iv.permissionDialogs = true;
      t.draw('\r\nDo you want to proceed?\r\n  1. Yes\r\n', 0);
    }],
  ])('presses no Enter when, with the cursor on the row, %s', (_, happen) => {
    const t = makeTerminal();
    t.claude.after[4] = () => happen(t);
    expect(t.iv.pressSubmit()).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(t.writes).toEqual([DOWN, DOWN, DOWN, DOWN]);
    expect(t.events).toEqual(['submit-not-pressed', 'answer-settled false']);
  });

  it('waits for the screen to settle before Enter', () => {
    const t = makeTerminal();
    t.iv.pressSubmit();
    vi.advanceTimersByTime(200);
    expect(t.writes).not.toContain('\r');
  });

  it.each([
    ['a permission dialog is up', (t) => { t.iv.inputGuard = () => true; }],
    ['the screen has moved on', (t) => t.draw('\r\nsomething new')],
    ['the screen is still changing', (t) => t.draw(' ', 0)],
    ['another answer is going in', (t) => { t.iv.detector.answering = true; }],
  ])('types nothing while %s', (_, happen) => {
    const t = makeTerminal();
    happen(t);
    expect(t.iv.pressSubmit()).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(t.writes).toEqual([]);
  });

  it('submits once for two taps', () => {
    const t = makeTerminal();
    expect(t.iv.pressSubmit()).toBe(true);
    expect(t.iv.pressSubmit()).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(t.writes).toEqual(SUBMIT_KEYS);
  });

  it('is cancelled by Esc', () => {
    const t = makeTerminal();
    t.iv.pressSubmit();
    t.iv.sendKeystroke('esc');
    vi.advanceTimersByTime(5000);
    expect(t.writes).not.toContain('\r');
    expect(t.events).toEqual(['answer-settled false']);
  });

  it('says so when Claude draws nothing after Enter', () => {
    const t = makeTerminal();
    t.claude.takesEnter = false;
    t.iv.pressSubmit();
    vi.advanceTimersByTime(5000);
    expect(t.events).toEqual(['answer-not-taken', 'answer-settled false']);
    expect(t.pty.resize).not.toHaveBeenCalled();
  });

  it('counts as delivered only once Enter is in', async () => {
    const t = makeTerminal();
    const session = { iv: t.iv };
    const delivered = vi.fn();
    expect(sendPromptSubmit(session, delivered)).toBe(true);
    const { outcome } = session._pendingPromptAnswerDelivery;
    expect(delivered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(delivered).toHaveBeenCalledOnce();
    await expect(outcome).resolves.toBe(true);
    expect(session._pendingPromptAnswerDelivery).toBeNull();
  });
});

describe('a tap on the Submit button', () => {
  const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const sourceOf = (name) => {
    const start = source.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
    return source.slice(start, source.indexOf('\n}\n', start) + 2);
  };

  function setup() {
    const t = makeTerminal();
    const session = { alive: true, roomId: 'room', iv: t.iv, pendingInteractivePrompt: t.prompt };
    const context = {
      promptButtons, promptResponseForButton, resolveInteractivePromptChoice, INCOMPLETE_PROMPT_NOTICE, sendPromptSubmit,
      sendPromptPick: vi.fn(), recordUserAnswer: vi.fn(), joinHeldTurn: vi.fn(),
    };
    vm.createContext(context);
    vm.runInContext(sourceOf('journalRoutePromptReply'), context);
    const tap = (value) => context.journalRoutePromptReply(session, { choice: value });
    return { ...t, session, context, tap };
  }

  it('submits, and records the answer once it is in', () => {
    const t = setup();
    const { value } = promptButtons(t.prompt).buttons.at(-1);
    expect(t.tap(value)).toBe('Submit');
    expect(t.session.pendingInteractivePrompt).toBeNull();
    expect(t.context.recordUserAnswer).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(t.writes).toEqual(SUBMIT_KEYS);
    expect(t.context.recordUserAnswer).toHaveBeenCalledWith(t.session, 'Submit');
    expect(t.context.sendPromptPick).not.toHaveBeenCalled();
    // The second of two taps finds no question.
    expect(t.tap(value)).toBeNull();
  });

  it('does nothing from the card of an earlier question', () => {
    const t = setup();
    const { value } = promptButtons(t.prompt).buttons.at(-1);
    // A tick shows the question again, under a new id.
    t.iv.detector.allowRepeat();
    t.draw(MENU.replace('[ ] Postgres', '[✔] Postgres'));
    t.session.pendingInteractivePrompt = t.iv.detector.shown;
    expect(t.iv.detector.shown.id).not.toBe(t.prompt.id);
    expect(t.tap(value)).toBeNull();
    vi.advanceTimersByTime(3000);
    expect(t.writes).toEqual([]);
    expect(t.session.pendingInteractivePrompt).toBe(t.iv.detector.shown);
  });

  it('that is not pressed tells the user and shows the question again', () => {
    expect(source).toMatch(/iv\.on\('submit-not-pressed', \(\) => \{\s*iv\.redraw\(\);\s*session\.sendCallback\?\.\(SUBMIT_NOT_PRESSED_NOTICE\);/);
  });
});
