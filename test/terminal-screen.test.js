import { describe, it, expect } from 'vitest';
import { TerminalScreen, screenBlock, screenFingerprint, screenTextForChat } from '../lib/terminal-screen.js';

describe('TerminalScreen', () => {
  it('holds what the terminal shows, however it was drawn', async () => {
    const screen = new TerminalScreen({ cols: 40, rows: 6 });
    // A menu drawn top down, then its cursor moved by redrawing two rows only.
    screen.write('Pick one:\r\n❯ 1. First\r\n  2. Second\r\n');
    screen.write('\x1b[2A\x1b[2K  1. First\r\n\x1b[2K❯ 2. Second\r\n');
    const rows = await screen.rows();
    expect(rows).toHaveLength(6);
    expect(rows.slice(0, 3)).toEqual(['Pick one:', '  1. First', '❯ 2. Second']);
  });

  it('follows the size of the terminal', async () => {
    const screen = new TerminalScreen({ cols: 10, rows: 3 });
    screen.resize(20, 4);
    screen.write('0123456789abcdef');
    const rows = await screen.rows();
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBe('0123456789abcdef');
  });

  it('reads nothing without an emulator, and after it is disposed of', async () => {
    const none = new TerminalScreen({ TerminalImpl: null });
    expect(none.available).toBe(false);
    none.write('text');
    expect(await none.rows()).toBeNull();
    const screen = new TerminalScreen();
    screen.dispose();
    expect(await screen.rows()).toBeNull();
  });
});

describe('screenTextForChat', () => {
  it('drops blank rows above and below, and trailing spaces', () => {
    expect(screenTextForChat(['', '  ', ' Login   ', '', ' esc to cancel', '', ''])).toBe(' Login\n\n esc to cancel');
  });

  it('shortens a rule as wide as the terminal', () => {
    expect(screenTextForChat(['─'.repeat(120)])).toBe('─'.repeat(40));
    expect(screenTextForChat(['a ' + '─'.repeat(60)])).toBe('a ' + '─'.repeat(60));
  });

  it('leaves out a row that looks like it holds a secret', () => {
    const text = screenTextForChat(['token:', `ghp_${'a'.repeat(36)}`, 'done']);
    expect(text).toBe('token:\n[row hidden: it looks like it holds a secret]\ndone');
  });
});

describe('screenBlock', () => {
  it('fences the capture past any backticks on the screen', () => {
    expect(screenBlock(['run ```this```'])).toBe('````text\nrun ```this```\n````');
    expect(screenBlock(['plain'])).toBe('```text\nplain\n```');
  });

  it('says so when the terminal is blank', () => {
    expect(screenBlock(['', ''])).toBe('(the terminal is blank)');
  });
});

describe('screenFingerprint', () => {
  it('changes with what is on the screen, not with trailing spaces', () => {
    expect(screenFingerprint(['a', 'b  '])).toBe(screenFingerprint(['a', 'b']));
    expect(screenFingerprint(['a', 'b'])).not.toBe(screenFingerprint(['a', 'c']));
  });
});
