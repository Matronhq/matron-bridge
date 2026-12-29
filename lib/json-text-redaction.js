const JSON_TOKEN = /"(?:\\[\s\S]|[^"\\])*"|[{}[\]:,]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g;

// Decode verified JSON strings before checking their contents. Replacing only
// source tokens preserves whitespace, duplicate keys and exact number literals.
// An explicit stack and a total parsing budget bound deeply encoded input.
export function redactJsonText(text, { redactText, redactProperty }) {
  let remaining = text.length * 8;
  const frames = [];
  const makeFrame = (source, done) => {
    remaining -= source.length;
    if (remaining < 0) throw new Error('Nested JSON exceeds the secret-checking work limit');
    if (!/^\s*[[{"]/.test(source)) return null;
    try { JSON.parse(source); } catch { return null; }
    const tokens = Array.from(source.matchAll(JSON_TOKEN), match => ({
      raw: match[0], start: match.index, end: match.index + match[0].length,
    }));
    const stack = [];
    const ends = new Map();
    for (let index = 0; index < tokens.length; index++) {
      const raw = tokens[index].raw;
      if (raw === '{' || raw === '[') stack.push(index);
      else if (raw === '}' || raw === ']') ends.set(stack.pop(), index);
    }
    return { source, tokens, ends, index: 0, through: 0, parts: [], done };
  };
  let output;
  const root = makeFrame(text, value => { output = value; });
  if (!root) return null;
  frames.push(root);
  while (frames.length) {
    const frame = frames.at(-1);
    const { source, tokens } = frame;
    if (frame.index === tokens.length) {
      frames.pop();
      frame.done(frame.parts.join('') + source.slice(frame.through));
      continue;
    }
    const token = tokens[frame.index++];
    const replace = (end, value) => {
      frame.parts.push(source.slice(frame.through, token.start), value);
      frame.through = end;
    };
    if (!token.raw.startsWith('"')) continue;
    const decoded = JSON.parse(token.raw);
    if (tokens[frame.index]?.raw === ':') {
      const valueIndex = frame.index + 1;
      const valueEnd = frame.ends.get(valueIndex) ?? valueIndex;
      const valueToken = tokens[valueIndex];
      const end = tokens[valueEnd].end;
      const replacement = redactProperty(decoded, valueToken.raw, () => source.slice(valueToken.start, end));
      if (replacement !== null) {
        frame.parts.push(source.slice(frame.through, valueToken.start), replacement);
        frame.through = end;
        frame.index = valueEnd + 1;
      }
      continue;
    }
    const done = checked => {
      if (checked !== decoded) replace(token.end, JSON.stringify(checked));
    };
    const child = makeFrame(decoded, done);
    if (child) frames.push(child);
    else done(redactText(decoded));
  }
  return output;
}
