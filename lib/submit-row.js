// The row below the options of a question that takes several answers. It has
// no number. It reads "Submit", or "Next" when another question follows, and
// the Down key stops on it.
import { compactScreenText } from './prompt-detector.js';

// Claude starts the row's word in column 8, three columns after the cursor
// glyph's. An option's label starts further right, so one that reads "Submit"
// or "Next" does not count.
// eslint-disable-next-line no-control-regex
const SUBMIT_AT_CURSOR_RE = /^❯(?:\x1b\[[0-9;]*m)*(?:\x1b\[8G|\x1b\[4C| {4})(?:\x1b\[[0-9;]*m)*(?:Submit|Next)(?=[\r\n\x1b]|$)/;

// The screen cleared, or another one put in its place.
// eslint-disable-next-line no-control-regex
const SCREEN_CLEARED_RE = /\x1b\[[0-3]?J|\x1b\[\?(?:47|1047|1049)[hl]|\x1bc/;

// Whether the menu cursor Claude drew last is on that row, and still there.
// `raw` is terminal output.
export function cursorOnSubmitRow(raw) {
  const at = raw.lastIndexOf('❯');
  return at >= 0 && SUBMIT_AT_CURSOR_RE.test(raw.slice(at)) && !SCREEN_CLEARED_RE.test(raw.slice(at));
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
  // The hints first: a label as short as "R" would take letters out of them.
  return rows.every((row) => isHintRow(row) || isHintRow(words.reduce((rest, word) => rest.replaceAll(word, ''), row)
    .replace(/❯|\d+\.|\[.?\]|submit|next/g, '')));
}

// Whether every drawn row belongs to this question: as above, or the question
// itself, an option's description, or the border. So it is still open.
export function onlyQuestionRows(rows, { question, options }) {
  const own = [question, ...options.map((o) => o.description || '')].map(compactScreenText);
  return onlyMenuRows(rows.filter((row) => !/^─+$/.test(row) && !own.some((text) => text.includes(row))), options);
}
