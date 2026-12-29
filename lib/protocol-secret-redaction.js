const HEADERS = /(?<![A-Za-z0-9_.-])(["']?)(authorization|proxy-authorization|cookie|set-cookie)\1[ \t]*:[ \t]*/gi;
const COOKIE_PAIR = /^[\w.!#$%&*+^|~-]+[ \t]*=/;

function closingQuote(text, start, end, quote) {
  for (let index = start; index < end; index++) {
    if (text[index] === '\\') index++;
    else if (text[index] === quote) return index;
  }
  return end;
}

function shellWords(line) {
  const words = [];
  let index = 0;
  while (index < line.length) {
    if (/\s/.test(line[index])) { index++; continue; }
    const start = index;
    let quote = '';
    let value = '';
    while (index < line.length) {
      const ch = line[index];
      if (!quote && /\s/.test(ch)) break;
      if (ch === '\\' && quote !== "'" && index + 1 < line.length) {
        value += line[index + 1]; index += 2; continue;
      }
      if (ch === quote) quote = '';
      else if (!quote && (ch === '"' || ch === "'")) quote = ch;
      else value += ch;
      index++;
    }
    words.push({ start, end: index, raw: line.slice(start, index), value });
  }
  return words;
}

// These formats declare credentials independently of how random their values
// look. Check them before generic assignments split on commas or semicolons.
export function redactProtocolSecrets(text, secretMarker, generatedMarkers) {
  const ranges = [];
  let lineEnd = 0;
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
    let end = quote ? closingQuote(text, start, lineEnd, quote) : lineEnd;
    while (end > start && /\s/.test(text[end - 1])) end--;
    if (end > start) ranges.push({ start, end });
    HEADERS.lastIndex = Math.max(HEADERS.lastIndex, end);
  }
  let continuedCurl = false;
  for (const row of text.matchAll(/[^\r\n]+/g)) {
    const line = row[0];
    let curl = continuedCurl;
    continuedCurl = false;
    if (!curl && !/(?:^|[\s/])curl\b/.test(line)) continue;
    const words = shellWords(line);
    for (let index = 0; index < words.length; index++) {
      const word = words[index];
      if (word.value === 'curl' || word.value.endsWith('/curl')) { curl = true; continue; }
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
      let end = argument.end;
      const quote = line[start];
      if (quote === '"' || quote === "'") {
        start++;
        if (line[end - 1] === quote) end--;
      }
      ranges.push({ start: row.index + start, end: row.index + end });
    }
    continuedCurl = curl && /\\[ \t]*$/.test(line);
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  let through = 0;
  const parts = [];
  for (const { start, end } of merged) {
    const marker = `[REDACTED:secret-key:${secretMarker(text.slice(start, end))}]`;
    generatedMarkers?.add(marker);
    parts.push(text.slice(through, start), marker);
    through = end;
  }
  return parts.join('') + text.slice(through);
}
