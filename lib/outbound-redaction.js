import { createPublishRedactor } from './redact.js';

export const OUTBOUND_MASKED = 'Secret text was masked before sending.';
export const OUTBOUND_BLOCKED = 'Nothing sent: secret redaction is unavailable. Fix the redaction policy before retrying.';
export function withOutboundNotice(text, data) {
  return data?.redacted && !text.includes(OUTBOUND_MASKED) ? `${text}\n${OUTBOUND_MASKED}` : text;
}

class OutboundRedactionError extends Error {
  constructor() { super(OUTBOUND_BLOCKED); }
}

// One context per call: concurrent sends must not share their masking notice.
// Never include the input or a redactor exception in an error or log message.
export function outboundRedaction(redact) {
  let masked = false;
  const cache = new Map();
  function text(value) {
    if (typeof value !== 'string') return value;
    if (cache.has(value)) return cache.get(value);
    let safe;
    try {
      safe = redact(value);
      if (typeof safe !== 'string') throw new Error();
    } catch { throw new OutboundRedactionError(); }
    masked ||= safe !== value;
    cache.set(value, safe);
    cache.set(safe, safe);
    return safe;
  }
  function value(input) {
    if (typeof input === 'string') return text(input);
    if (Array.isArray(input)) return input.map(value);
    if (input && typeof input === 'object') {
      // Scrub multiline strings before serializing, then preserve key/value
      // context for inputs such as {password: "..."}. A policy that makes
      // the JSON invalid blocks the operation, never falls back to raw text.
      const strings = Object.fromEntries(Object.entries(input).map(([k, v]) => [text(k), value(v)]));
      try { return JSON.parse(text(JSON.stringify(strings))); }
      catch { throw new OutboundRedactionError(); }
    }
    return input;
  }
  return {
    text, value,
    get masked() { return masked; },
    result(result) {
      if (!masked) return result;
      return { ...result, body: { ...result.body, redacted: true,
        ...(result.body?.error ? { error: `${result.body.error} ${OUTBOUND_MASKED}` } : {}),
        note: [result.body?.note, OUTBOUND_MASKED].filter(Boolean).join(' ') } };
    },
  };
}

// Only text fields are selected: routing ids, file paths and consent flags
// must retain their meaning. Preflight every selected field before invoking
// the handler, including fields it would otherwise truncate or quote.
export function protectOutboundHandlers(handlers, fields, {
  redact = createPublishRedactor({ throwOnOversize: true }), dataIndex = 0, exactFields = {},
} = {}) {
  const protectedHandlers = { ...handlers };
  for (const [name, names] of Object.entries(fields)) {
    const handler = handlers[name];
    protectedHandlers[name] = async (...args) => {
      const guard = outboundRedaction(redact);
      try {
        const data = args[dataIndex];
        const safe = { ...data };
        for (const key of names) {
          if (Object.hasOwn(safe, key)) safe[key] = guard.value(safe[key]);
        }
        // An approval must describe exactly the call that will run. Never
        // keep raw executable input behind a scrubbed card, or silently
        // authorize a different command containing replacement markers.
        if ((exactFields[name] || []).some((key) => JSON.stringify(safe[key]) !== JSON.stringify(data?.[key]))) {
          return guard.result({ status: 400, body: { error: 'Nothing sent: the exact tool call contains secret text. Remove secrets from the call and request approval again.' } });
        }
        args[dataIndex] = safe;
        return guard.result(await handler(...args, guard));
      } catch (error) {
        if (!(error instanceof OutboundRedactionError)) throw error;
        return { status: 503, body: { error: OUTBOUND_BLOCKED } };
      }
    };
  }
  return protectedHandlers;
}
