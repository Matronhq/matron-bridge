import { createPublishRedactor } from './redact.js';
import { formatSubagentToolBody, subagentToolStep } from './subagent-tool-format.js';

export const PENDING_REDACTION_TEXT = 'Output will appear when complete, after checking for secrets.';
const WITHHELD = '[Output withheld: secret redaction unavailable]';
const INCOMPLETE = '[Output withheld: the complete log was not available for secret redaction]';

// Keep the original event/tool inputs for execution and accounting. Only the
// copies destined for publication pass through this boundary. Redact BEFORE
// splitting or truncating: otherwise a PEM block, quoted value or operator
// pattern can cross the cut and lose the context that identifies it.
export function createClaudePublishGuard({ redact = createPublishRedactor() } = {}) {
  const text = value => {
    try { return redact(String(value)); }
    catch { return WITHHELD; }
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
