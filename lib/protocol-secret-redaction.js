const HEADERS = /(?<![A-Za-z0-9_.-])(["']?)(authorization|proxy-authorization|cookie|set-cookie)\1[ \t]*:[ \t]*/gi;
const COOKIE_PAIR = /^[\w.!#$%&*+^|~-]+[ \t]*=/;

function closingQuote(text, start, end, quote) {
  for (let index = start; index < end; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === quote) return index;
  }
  return end;
}

function shellWords(line, startAt = 0, firstOnly = false) {
  const words = [];
  let index = startAt;
  while (index < line.length) {
    if (/\s/.test(line[index])) { index++; continue; }
    const start = index;
    let quote = '';
    let value = '';
    while (index < line.length) {
      const ch = line[index];
      if (!quote && /\s/.test(ch)) break;
      if (ch === '\\' && quote !== "'" && index + 1 < line.length) {
        if (line[index + 1] === '\n') { index += 2; continue; }
        if (line[index + 1] === '\r' && line[index + 2] === '\n') { index += 3; continue; }
        value += line[index + 1]; index += 2; continue;
      }
      if (ch === quote) quote = '';
      else if (!quote && (ch === '"' || ch === "'")) quote = ch;
      else value += ch;
      index++;
    }
    words.push({ start, end: index, raw: line.slice(start, index), value });
    if (firstOnly) break;
  }
  return words;
}

function headerOptionBefore(text, quoteStart) {
  let end = quoteStart;
  while (end > 0) {
    const whitespaceEnd = end;
    while (end > 0 && /\s/.test(text[end - 1])) end--;
    if (text[end - 1] !== '\\' || !/[\r\n]/.test(text.slice(end, whitespaceEnd))) break;
    end--;
  }
  let start = end;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  // Decode only the immediately preceding option. Earlier prose quotes must
  // not change its meaning; shell quoting can split even the option itself.
  const option = shellWords(text.slice(start, end))[0]?.value ?? '';
  return /^(?:-[A-Za-z]*H|--header=?)$/.test(option);
}

// These formats declare credentials independently of how random their values
// look. Check them before generic assignments split on commas or semicolons.
export function redactProtocolSecrets(text, secretMarker, generatedMarkers) {
  const ranges = [];
  let lineEnd = 0;
  let words;
  const allWords = () => words ??= shellWords(text);
  HEADERS.lastIndex = 0;
  for (let match = HEADERS.exec(text); match; match = HEADERS.exec(text)) {
    let start = HEADERS.lastIndex;
    if (start >= lineEnd) {
      const tail = /[\r\n\0]|$/g;
      tail.lastIndex = start;
      lineEnd = tail.exec(text).index;
    }
    const quote = !match[1] && /["']/.test(text[match.index - 1] ?? '') ? text[match.index - 1] : '';
    // Preserve ordinary prose using Cookie as a label. An actual cookie
    // header starts with a name=value pair, including short or all-letter values.
    if (/cookie$/i.test(match[2]) && !COOKIE_PAIR.test(text.slice(start, Math.min(lineEnd, start + 256)).replace(/^["']/, ''))) continue;
    let end = quote ? closingQuote(text, start, text.length, quote) : lineEnd;
    let suffix = '';
    if (quote && end < text.length) {
      // Begin at this header's opening quote. A quote in earlier prose must
      // not shift the shell segments used to bound this credential.
      const word = shellWords(text, match.index - 1, true)[0];
      const headerArgument = headerOptionBefore(text, match.index - 1);
      // An empty quoted label is prose unless it is an actual header option.
      // Replacing its closing quote would hide the label from later checks.
      if (word && word.end > end + 1 && (text.slice(start, end).trim() || headerArgument)) {
        // A shell joins adjacent quoted and unquoted pieces. Mask the entire
        // argument while retaining a closing delimiter for the initial quote.
        end = word.end;
        if (text[end - 1] === quote) end--;
        else suffix = quote;
      }
    }
    while (end > start && /\s/.test(text[end - 1])) end--;
    if (end > start) ranges.push({ start, end, suffix });
    HEADERS.lastIndex = Math.max(HEADERS.lastIndex, end);
  }
  if (/(?:^|[\s/])curl\b/.test(text)) {
    const words = allWords();
    let curl = false;
    let previousEnd = 0;
    for (let index = 0; index < words.length; index++) {
      const word = words[index];
      if (/[\r\n]/.test(text.slice(previousEnd, word.start))) curl = false;
      previousEnd = word.end;
      if (word.value === 'curl' || word.value.endsWith('/curl')) { curl = true; continue; }
      if (/^(?:;|&&|\|\|?)$/.test(word.value)) { curl = false; continue; }
      if (!curl) continue;
      let argument;
      let start;
      if (word.value === '--user' || word.value === '--proxy-user') {
        argument = words[++index];
        if (argument) start = argument.start;
      } else if (/^--(?:proxy-)?user=/.test(word.value)) {
        argument = word;
        start = word.start + word.raw.indexOf('=') + 1;
      } else {
        const option = /^(-[A-Za-z]*?u)(.*)$/.exec(word.value);
        if (!option) continue;
        if (option[2]) { argument = word; start = word.start + option[1].length; }
        else { argument = words[++index]; if (argument) start = argument.start; }
      }
      if (!argument || !argument.value.includes(':')) continue;
      previousEnd = argument.end;
      let end = argument.end;
      const quote = text[start];
      if (quote === '"' || quote === "'") {
        start++;
        if (text[end - 1] === quote) end--;
      }
      ranges.push({ start, end });
    }
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      if (range.end > last.end) { last.end = range.end; last.suffix = range.suffix; }
    }
    else merged.push({ ...range });
  }
  let through = 0;
  const parts = [];
  for (const { start, end, suffix = '' } of merged) {
    const marker = `[REDACTED:secret-key:${secretMarker(text.slice(start, end))}]`;
    generatedMarkers?.add(marker);
    parts.push(text.slice(through, start), marker, suffix);
    through = end;
  }
  return parts.join('') + text.slice(through);
}
