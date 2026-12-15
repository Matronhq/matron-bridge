import { createPublishRedactor } from './redact.js';
import { formatSubagentToolBody, subagentToolStep } from './subagent-tool-format.js';

export const PENDING_REDACTION_TEXT = 'Output will appear when complete, after checking for secrets.';
export const CLAUDE_PUBLISH_MAX_BYTES = 256 * 1024;
const WITHHELD = '[Output withheld: secret redaction unavailable]';
const INCOMPLETE = '[Output withheld: the complete log was not available for secret redaction]';

// Keep the original event/tool inputs for execution and accounting. Only the
// copies destined for publication pass through this boundary. Redact BEFORE
// splitting or truncating: otherwise a PEM block, quoted value or operator
// pattern can cross the cut and lose the context that identifies it.
export function createClaudePublishGuard({ redact = createPublishRedactor({ oversizePolicy: 'drop' }) } = {}) {
  const text = value => {
    if (Buffer.byteLength(String(value), 'utf8') > CLAUDE_PUBLISH_MAX_BYTES) return INCOMPLETE;
    try { return redact(String(value)); }
    catch { return WITHHELD; }
  };
  const diffSource = value => {
    // A substitute marker is useful for text/log output, but diffing it
    // would invent changes and line counts. Suppress that optional card.
    if (Buffer.byteLength(value, 'utf8') > CLAUDE_PUBLISH_MAX_BYTES) throw new Error('diff source exceeds publication limit');
    const safe = redact(value);
    if (safe.includes('[REDACTED-OVERSIZE:')) throw new Error('diff source was withheld');
    return safe;
  };
  const fields = value => {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(fields);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, fields(field)]));
    }
    return value;
  };
  return {
    text,
    diffSource,
    fields,
    tool(toolName, input) {
      const safeInput = fields(input);
      return { body: formatSubagentToolBody(text(toolName), safeInput), step: subagentToolStep(text(toolName), safeInput) };
    },
    log(bytes, { complete = true } = {}) {
      if (!complete) return INCOMPLETE;
      return text(bytes.toString('utf8'));
    },
  };
}
