// A question of Claude's that takes several answers: Claude draws a box before
// each option, and a number only ticks it.
export function takesSeveralAnswers(prompt) {
  const options = prompt?.options || [];
  return prompt?.kind === 'numbered' && options.length > 1 && options.every((o) => /^\[.?\]\s/.test(o.label || ''));
}

// The options such a question gets buttons for. Not Claude's free-text row
// while it is empty: a number ticks it without opening it for text, and Claude
// then drops the tick. Typed text goes in that row by itself.
export function tickableOptions(prompt) {
  const { options } = prompt;
  return /^\[.?\]\s*type something\b/i.test(options[options.length - 1].label) ? options.slice(0, -1) : options;
}
