import { createPublishRedactor, PublishRedactionLimitError } from './redact.js';

// This mode is only for agent-authored text sent outside its own chat.
export function createOutboundRedactor(options = {}) {
  return createPublishRedactor({ ...options, roomText: true, throwOnOversize: true });
}

export const OUTBOUND_MASKED = 'Secret text was masked before sending.';
export const OUTBOUND_BLOCKED = 'Nothing sent: secret redaction is unavailable. Fix the redaction policy before retrying.';
export const OUTBOUND_TOO_LONG = 'Nothing sent: the text is too long for secret checking. Shorten it and retry.';
export const ROOM_METADATA_BLOCKED = 'Room message withheld: secret redaction of saved room metadata is unavailable.';
export function withOutboundNotice(text, data) {
  return data?.redacted && !text.includes(OUTBOUND_MASKED) ? `${text}\n${OUTBOUND_MASKED}` : text;
}

// Replayed room events can pick up a title saved by an older bridge. Keep
// the original registry intact and guard the copy about to be displayed.
export function createRoomMetadataGuard({ redact = createOutboundRedactor() } = {}) {
  return (room, body, { scrubBody = false, label } = {}) => {
    const guard = outboundRedaction(redact);
    try {
      const title = guard.text(room?.title || room?.topic || null);
      const safeLabel = guard.text(label);
      if (scrubBody) body = guard.text(body);
      return { title, ...(label !== undefined ? { label: safeLabel } : {}), body: guard.masked ? `${body}\n[Bridge: ${OUTBOUND_MASKED}]` : body, masked: guard.masked };
    } catch { return { title: null, body: ROOM_METADATA_BLOCKED, blocked: true }; }
  };
}

// Invite fields must be checked before their display formatters truncate
// them. Routing identifiers are copied unchanged.
export function createRoomInviteGuard({ redact = createOutboundRedactor() } = {}) {
  return (room, frame) => {
    const guard = outboundRedaction(redact);
    try {
      const safeRoom = { ...room, title: guard.text(room?.title), topic: guard.text(room?.topic) };
      const safeFrame = { ...frame };
      for (const key of ['topic', 'justification', 'from_name']) safeFrame[key] = guard.text(frame[key]);
      return { room: safeRoom, frame: { ...safeFrame, redacted: guard.masked } };
    } catch { return { blocked: true }; }
  };
}

class OutboundRedactionError extends Error {
  constructor(oversize = false) {
    super(oversize ? OUTBOUND_TOO_LONG : OUTBOUND_BLOCKED);
    this.status = oversize ? 413 : 503;
  }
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
    } catch (error) { throw new OutboundRedactionError(error instanceof PublishRedactionLimitError); }
    masked ||= safe !== value;
    cache.set(value, safe);
    cache.set(safe, safe);
    return safe;
  }
  function scrubStrings(input) {
    if (typeof input === 'string') return text(input);
    if (Array.isArray(input)) return input.map(scrubStrings);
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).map(([k, v]) => [text(k), scrubStrings(v)]));
    return input;
  }
  function value(input) {
    if (Array.isArray(input)) return input.map(value);
    if (input && typeof input === 'object') {
      // Scrub multiline strings before serializing, then preserve key/value
      // context for inputs such as {password: "..."}. A policy that makes
      // the JSON invalid blocks the operation, never falls back to raw text.
      try { return JSON.parse(text(JSON.stringify(scrubStrings(input)))); }
      catch (error) { throw error instanceof OutboundRedactionError ? error : new OutboundRedactionError(); }
    }
    return scrubStrings(input);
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
  redact = createOutboundRedactor(), dataIndex = 0, exactFields = {},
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
        return { status: error.status, body: { error: error.message } };
      }
    };
  }
  return protectedHandlers;
}
