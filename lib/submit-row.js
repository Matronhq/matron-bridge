// The row below the options of a question that takes several answers. It has
// no number. It reads "Submit", or "Next" when another question follows, and
// the Down key stops on it.
import { compactScreenText } from './prompt-detector.js';
import { withoutBox } from './several-answers.js';

// Claude starts the row's word in column 8, three columns after the cursor
// glyph's. An option's label starts further right, so one that reads "Submit"
// or "Next" does not count.
// eslint-disable-next-line no-control-regex
const SUBMIT_AT_CURSOR_RE = /^❯(?:\x1b\[[0-9;]*m)*(?:\x1b\[8G|\x1b\[4C| {4})(?:\x1b\[[0-9;]*m)*(?:Submit|Next)(?=[\r\n\x1b]|$)/;

// The screen or a row cleared, or another screen put in its place. (Clearing the
// rest of a row is part of how Claude draws the hints.)
// eslint-disable-next-line no-control-regex
const SCREEN_CLEARED_RE = /\x1b\[(?:[0-3]?J|[12]K)|\x1b\[\?(?:47|1047|1049)[hl]|\x1bc/;

// Whether the menu cursor Claude drew last is on that row, and still there.
// `raw` is terminal output.
export function cursorOnSubmitRow(raw) {
  const at = raw.lastIndexOf('❯');
  return at >= 0 && SUBMIT_AT_CURSOR_RE.test(raw.slice(at)) && !SCREEN_CLEARED_RE.test(raw.slice(at));
}

// The same for a question the detector has read: `shownCursor` is the compact
// text from its cursor on. An option starts with its number there.
export const readOnSubmitRow = (shownCursor) => /^❯(?:submit|next)/.test(shownCursor || '');

// Whether the cursor Claude drew last is on this option. Claude draws the label
// again there, but not its number or its box. `rows` are compact screen text.
export function cursorOnOption(rows, option) {
  return rows.filter((row) => row.includes('❯')).at(-1) === `❯${compactScreenText(withoutBox(option.label))}`;
}

// The parts of the menu's key hints. Claude redraws only the characters that
// changed, so a part may arrive with some of them missing.
const HINTS = ['↑/↓tonavigate', '←/→toswitch', '←togoback', 'spacetotoggle', 'entertoconfirm', 'entertoselect', 'esctocancel'];

function isPartOf(text, whole) {
  let at = 0;
  for (const c of text) {
    at = whole.indexOf(c, at) + 1;
    if (!at) return false;
  }
  return true;
}

// "ctrl+g to edit in <editor>" names whichever editor is set.
const isHint = (text) => text.includes('rl+g') || HINTS.some((hint) => isPartOf(text, hint));
const isHintRow = (row) => row.split('·').every(isHint);

// Whether every drawn row is one of the menu's own: an option, the row below
// them, or the key hints. `rows` are compact screen text.
export function onlyMenuRows(rows, options) {
  const labels = options.map((o) => compactScreenText(o.label));
  const words = [...labels, ...labels.map((l) => l.replace(/^\[.?\]/, ''))]
    .filter(Boolean).sort((a, b) => b.length - a.length);
  const withoutLabels = (row) => words.reduce((rest, word) => rest.replaceAll(word, ''), row);
  const withoutMarks = (row) => row.replace(/❯|\d+\.|\[.?\]|submit|next/g, '');
  // In either order: a label such as "R" takes letters out of the hints, and
  // "MIT" out of "submit".
  return rows.every((row) => [row, withoutMarks(withoutLabels(row)), withoutLabels(withoutMarks(row))].some(isHintRow));
}

// Whether every drawn row belongs to this question: as above, or the question
// itself, an option's description, or the border. So it is still open.
export function onlyQuestionRows(rows, { question, options }) {
  const own = [question, ...options.map((o) => o.description || '')].map(compactScreenText);
  return onlyMenuRows(rows.filter((row) => !/^─+$/.test(row) && !own.some((text) => text.includes(row))), options);
}
