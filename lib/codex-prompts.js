import { randomUUID } from 'node:crypto';
import { resolvePermissionTimeoutMs } from './permission-prompt.js';

const clean = value => String(value ?? '').replace(/[؜‎‏‪-‮⁦-⁩]/g, '');
// Servers the bridge defines itself. An empty-form elicitation from one of
// these is Codex's per-call tool approval, not a question for the user.
const BRIDGE_MCP_SERVERS = new Set(['ask-user', 'show-file']);

// The bridge servers this thread was actually configured with pre-approval
// (the config codexMcpPlan emitted). A same-named server that only exists in the
// user's own Codex config, such as show-file in a session without file sharing,
// is not in this set.
export function approvedBridgeServers(config) {
  return Object.entries(config?.mcp_servers || {})
    .filter(([name, server]) => BRIDGE_MCP_SERVERS.has(name) && server?.default_tools_approval_mode === 'approve')
    .map(([name]) => name);
}
const APPROVALS = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval']);

// Codex display values can be copies of the raw arguments. Only show short,
// structured destinations and actions. Never copy prose, display labels or
// unknown fields into the journal, or truncate a target into a different one.
const TARGET = /^(?:target|destination|recipient|to|channel|room|path|file|url|host|project|repo|repository|branch|calendar|folder|workspace)$/;
const ACTION = /^(?:read|list|create|update|delete|move|copy|rename|send|post|share|add|remove|publish|archive)$/;
function safeIdentifier(value) {
  return typeof value === 'string' && value.length <= 80 && /^[a-z][a-z0-9_.-]*$/i.test(value)
    && !/(?:^|[_.-])(?:sk-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|AKIA|eyJ|bearer|password|secret|token|redacted|hidden|masked|unknown|undefined)|[a-z0-9]{24}/i.test(value);
}

// Restrict each field to its purpose. In particular, never show opaque IDs,
// numeric codes, URL paths, query strings, message bodies or arbitrary JSON.
function safeArgument(name, value) {
  if (typeof value !== 'string' || value.length > 100) return false;
  if (name === 'action' || name === 'operation') {
    return ACTION.test(value);
  }
  if (name === 'method') return /^(?:GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(value);
  if (!TARGET.test(name) && name !== 'source' && name !== 'from') return false;
  const slug = s => /^[a-z]{1,20}$/.test(s) && safeIdentifier(s);
  const domain = s => s.includes('.') && s.split('.').every(slug);
  if (name === 'host') return domain(value);
  if (name === 'url' || name === 'target') return value.startsWith('https://') && domain(value.slice(8));
  if (['recipient', 'to', 'from'].includes(name)) {
    const parts = value.split('@');
    return parts.length === 2 && parts[0].split('.').every(slug) && domain(parts[1]);
  }
  if (name === 'channel') return slug(value.replace(/^#/, ''));
  if (name === 'repo' || name === 'repository') {
    const parts = value.split('/');
    return parts.length === 2 && parts.every(slug);
  }
  if (['path', 'file', 'source', 'destination'].includes(name)) {
    const parts = value.split('/');
    const file = parts.pop();
    return parts.length <= 3 && parts.every(slug) && /^(?:[a-z]{1,20})\.(?:txt|md|csv|json|pdf)$/.test(file)
      && safeIdentifier(file);
  }
  return slug(value);
}

// An explicit action must agree with the tool, regardless of word order.
// Only accept HTTP methods as the sole action on a visible endpoint.
function hasClearAction(tool, args) {
  const words = tool.toLowerCase().split(/[_.-]/);
  const actions = new Set(words.filter(word => ACTION.test(word)));
  if (args.action) actions.add(args.action);
  if (args.operation) actions.add(args.operation);
  const endpoint = args.url || args.host || args.target;
  if (args.method) return !actions.size && Boolean(endpoint);
  if (actions.size !== 1) return false;
  const [action] = actions;
  if (['move', 'copy', 'rename'].includes(action)) return Boolean(args.source && args.destination);
  if (words.includes('file') && !args.path && !args.file) return false;
  if (['send', 'share', 'post', 'publish'].includes(action)) {
    return Boolean(args.recipient || args.to || args.channel || args.room || endpoint);
  }
  return true;
}

function mcpApprovalQuestion({ serverName, _meta }) {
  const { tool_name: tool, tool_params_display: display, tool_params: raw } = _meta;
  if (!safeIdentifier(serverName) || !safeIdentifier(tool)
      || !Array.isArray(display) || !display.length || display.length > 8) return null;
  // The display alone cannot establish that Codex showed every argument.
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== display.length) return null;
  const lines = ['MCP tool approval', `Server: ${serverName}`, `Tool: ${tool}`];
  // A hidden account or credential could make calls on different accounts
  // look identical. Reject linked accounts and allow no credential fields.
  if (_meta.link_id != null || _meta.link_is_implicit != null || _meta.connected_account_email != null) return null;
  if (_meta.source != null && _meta.source !== 'connector') return null;
  if (serverName === 'codex_apps' || _meta.source === 'connector' || _meta.connector_id != null || _meta.connector_name != null) {
    if (!safeIdentifier(_meta.connector_name) || !safeIdentifier(_meta.connector_id)) return null;
    lines.push(`Connector: ${_meta.connector_name} (${_meta.connector_id})`);
  }
  const seen = new Set();
  let hasTarget = false;
  for (const field of display) {
    const { name, value } = field ?? {};
    if (typeof name !== 'string' || name.length > 32 || seen.has(name) || value == null
        || !Object.hasOwn(raw, name) || raw[name] !== value) return null;
    seen.add(name);
    if (!safeArgument(name, value)) return null;
    hasTarget ||= TARGET.test(name);
    lines.push(`${name}: ${value}`);
  }
  const question = lines.join('\n');
  if (!hasTarget || !hasClearAction(tool, raw) || question.length > 600) return null;
  return question;
}

// Serial presentation binds each answer to one server request and one question.
// Opaque values also prevent old buttons answering a newer prompt with the same
// option labels. The journal router separately checks target_seq provenance.
export class CodexPromptQueue {
  constructor({ respond, reject, publish, retireApproval, submitAsync, notice = () => {}, onPending = () => {}, bridgeServers = () => [], timeoutMs } = {}) {
    Object.assign(this, { respond, reject, publish, retireApproval, submitAsync, notice, onPending, bridgeServers });
    this.timeoutMs = resolvePermissionTimeoutMs(timeoutMs);
    this.entries = [];
    this.asyncSeen = new Set();
    this.expiredApprovals = new Set();
  }

  get active() { return this.entries[0] || null; }

  add(request, { planMode = false, guestMode = false } = {}) {
    if (this.entries.some(entry => entry.request.id === request.id)) return;
    if (this.entries.length >= 32) { this.reject(request.id, 'Too many pending requests.'); return; }
    const { method, params = {} } = request;
    const entry = { request, nonce: randomUUID(), index: 0, answers: {}, content: {} };
    if (APPROVALS.has(method)) {
      entry.kind = 'approval';
      if (planMode) { this.respond(request.id, this.denial(entry)); return; }
      entry.questions = [{ question: [
        'Codex requests permission', params.command, params.reason,
        params.cwd ? `Directory: ${params.cwd}` : '',
        params.networkApprovalContext ? JSON.stringify(params.networkApprovalContext) : '',
        params.fileChanges ? JSON.stringify(params.fileChanges, null, 2) : '',
        params.permissions ? JSON.stringify(params.permissions, null, 2) : '',
        params.grantRoot ? `Allow changes under: ${params.grantRoot}` : '',
      ].filter(Boolean).join('\n'), options: [{ label: 'Allow once' }, { label: 'Allow for session' }, { label: 'Deny' }] }];
    } else if (method === 'item/tool/requestUserInput' || method === 'tool/requestUserInput') {
      entry.kind = 'question';
      entry.questions = params.questions;
      if (!Array.isArray(entry.questions) || !entry.questions.length || entry.questions.length > 10
          || entry.questions.some(q => !q || typeof q.id !== 'string' || typeof q.question !== 'string')) {
        this.respond(request.id, { answers: {} }); return;
      }
      // Legacy Codex MCP approvals arrive as ordinary questions without
      // structured call details. Never offer their text or remember options.
      if (entry.questions.some(q => /^(?:mcp_tool_call_approval_|codex-mcp-conversation-grant-)/.test(q.id))) {
        this.respond(request.id, { answers: {} });
        this.notice('MCP approval withheld because the call details are unavailable.');
        return;
      }
      // Secrets use Matron's dedicated secure web forms, never journal text.
      if (entry.questions.some(q => q.isSecret)) {
        this.respond(request.id, { answers: {} });
        this.notice('Codex requested sensitive input. Use Matron’s request_secret tool to open the secure form.');
        return;
      }
    } else if (method === 'mcpServer/elicitation/request') {
      entry.kind = 'elicitation';
      const schema = params.requestedSchema;
      const emptyForm = params.mode === 'form' && schema?.type === 'object'
        && schema.properties && typeof schema.properties === 'object'
        && !Array.isArray(schema.properties) && Object.keys(schema.properties).length === 0
        && (schema.required == null || (Array.isArray(schema.required) && !schema.required.length));
      const kind = params._meta?.codex_approval_kind;
      if (kind === 'mcp_tool_call') entry.kind = 'mcp-approval';
      // A server scoped to another environment can share a local server's name.
      // Other privileged requests must not fall through to a typed form.
      if ((kind != null && entry.kind !== 'mcp-approval')
          || (params.environmentId != null && (emptyForm || entry.kind === 'mcp-approval'))
          || (emptyForm && params._meta?.codex_requires_user_input)) {
        this.respond(request.id, this.denial(entry));
        return;
      }
      // A guest has a separate thread. Its gate controls ask-user even when
      // the owner's thread is in Plan mode.
      if (emptyForm && (guestMode ? params.serverName === 'ask-user' : !planMode)
          && this.bridgeServers().includes(params.serverName)) {
        this.respond(request.id, { action: 'accept', content: {} }); return;
      }
      if (entry.kind === 'mcp-approval') {
        const question = !planMode && !guestMode && emptyForm && mcpApprovalQuestion(params);
        if (!question) {
          this.respond(request.id, this.denial(entry));
          if (!planMode && !guestMode) this.notice('MCP approval withheld because the call details cannot be shown safely.');
          return;
        }
        entry.questions = [{ question, options: [{ label: 'Allow once' }, { label: 'Deny' }] }];
      } else if (params.mode === 'url') {
        let url;
        try { url = new URL(params.url); } catch { this.respond(request.id, this.denial(entry)); return; }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
          this.respond(request.id, this.denial(entry)); return;
        }
        entry.questions = [{ question: `${params.message}\n${url.href}`, options: [{ label: 'Done' }, { label: 'Cancel' }] }];
      } else {
        if (!schema || schema.type !== 'object' || !schema.properties || Object.keys(schema.properties).length > 10) {
          this.respond(request.id, this.denial(entry));
          this.notice('This tool requested a form Matron cannot display.'); return;
        }
        entry.questions = Object.entries(schema.properties).map(([id, field]) => ({
          id, question: `${params.message}\n${field?.title || id}${field?.description ? ` — ${field.description}` : ''}`,
          field, required: schema.required?.includes(id),
          options: field?.type === 'boolean' ? [{ label: 'Yes' }, { label: 'No' }]
            : Array.isArray(field?.enum) ? field.enum.map(value => ({ label: String(value) })) : [],
        }));
        if (!entry.questions.length || entry.questions.some(q => !q.field || !['string', 'number', 'integer', 'boolean'].includes(q.field.type)
            || q.field.oneOf || q.field.anyOf || q.field.pattern || q.field.format
            || /password|secret|token|credential/i.test(q.id) || q.field.format === 'password')) {
          this.respond(request.id, this.denial(entry));
          this.notice('This form needs a secure or richer input interface. Use Matron’s secure-input tools for secrets.'); return;
        }
      }
    } else {
      this.reject(request.id);
      return;
    }
    // Blocking requests take priority over optional async questions, otherwise
    // an unanswered preference could hide a permission request indefinitely.
    const firstAsync = this.entries.findIndex(e => e.kind === 'async-question');
    this.enqueue(entry, firstAsync < 0 ? this.entries.length : firstAsync);
  }

  addAsync(id, questions) {
    if (this.asyncSeen.has(id) || this.entries.length >= 32) return;
    if (!Array.isArray(questions) || !questions.length || questions.length > 10
        || questions.some(q => !q || typeof q.title !== 'string' || !q.title.trim()
          || (q.options != null && (!Array.isArray(q.options) || q.options.some(o => typeof o !== 'string'))))) return;
    if (this.asyncSeen.size >= 128) this.asyncSeen.delete(this.asyncSeen.values().next().value);
    this.asyncSeen.add(id);
    this.enqueue({ kind: 'async-question', request: { id, params: {} }, nonce: randomUUID(), index: 0, answers: {},
      questions: questions.map((q, index) => ({ id: String(index), question: q.title,
        options: (q.options || []).map(label => ({ label })) })),
    }, this.entries.length);
  }

  cancel(entry) {
    if (entry.kind !== 'async-question') this.respond(entry.request.id, this.denial(entry));
  }

  enqueue(entry, index) {
    entry.timer = setTimeout(() => {
      this.cancel(entry);
      this.remove(entry.request.id);
      this.notice('Codex’s pending request expired.');
    }, this.timeoutMs);
    entry.timer.unref?.();
    this.entries.splice(index, 0, entry);
    if (index === 0) this.show();
  }

  denial(entry) {
    if (entry.request.method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
    if (entry.kind === 'approval') return { decision: 'decline' };
    if (entry.kind === 'mcp-approval') return { action: 'cancel', content: null, _meta: { codex_approval_cancellation_reason: 'interrupted' } };
    if (entry.kind === 'elicitation') return { action: 'cancel', content: null };
    return { answers: {} };
  }

  show() {
    const entry = this.active;
    this.onPending(Boolean(entry && entry.kind !== 'async-question'));
    if (!entry) return;
    const q = entry.questions[entry.index];
    const questionIndex = entry.index;
    const options = (q.options || []).map((o, index) => ({ id: `prompt-opt-${entry.nonce}-${entry.index}-${index}`,
      label: clean(o.label), value: `codex:${entry.nonce}:${entry.index}:${index}` }));
    entry.options = options;
    const question = clean(`${entry.questions.length > 1 ? `(${entry.index + 1}/${entry.questions.length}) ` : ''}${q.question}`);
    const descriptions = (q.options || []).map((o, i) => o.description ? `${i + 1}. ${clean(o.description)}` : '').filter(Boolean);
    Promise.resolve().then(() => this.active === entry && entry.index === questionIndex
      ? this.publish({ question: [question, ...descriptions].join('\n'), options, mode: 'pick_one' }) : true)
      .then(sent => {
        if (sent === false || sent === null || (entry.kind === 'mcp-approval' && sent !== true)) throw new Error('Prompt delivery failed');
        entry.published = true;
      })
      .catch(() => {
        if (!this.entries.includes(entry)) return;
        this.cancel(entry);
        this.remove(entry.request.id);
        if (entry.kind === 'mcp-approval') this.notice('MCP approval cancelled because the card could not be delivered.');
      });
  }

  retireCard(entry) {
    if (entry.kind !== 'mcp-approval') return;
    if (entry.targetSeq != null) {
      this.retireApproval?.(entry.targetSeq);
    } else if (entry.published) {
      // Cancellation can beat the Journal echo. Keep just the random ID.
      if (this.expiredApprovals.size >= 32) this.expiredApprovals.delete(this.expiredApprovals.values().next().value);
      this.expiredApprovals.add(entry.options[0].id);
    }
  }

  noteApprovalEcho(seq, payload, { replay = false } = {}) {
    if (!Number.isSafeInteger(seq) || seq <= 0) return;
    if (this.expiredApprovals.delete(payload?.options?.[0]?.id)) {
      this.retireApproval?.(seq);
      return;
    }
    const entry = this.active;
    if (entry?.kind !== 'mcp-approval' || entry.targetSeq != null || payload?.mode !== 'pick_one'
        || payload.question !== entry.questions[0].question || !Array.isArray(payload.options)
        || payload.options.length !== entry.options.length) return;
    if (!entry.options.every(({ id, value, label }, i) => payload.options[i]?.id === id
        && payload.options[i].value === value && payload.options[i].label === label)) return;
    entry.targetSeq = seq;
    if (replay) {
      this.cancel(entry);
      this.remove(entry.request.id);
      this.notice('MCP approval cancelled because the card could not be verified after reconnecting.');
    }
  }

  // `causes`: what the bridge knows of the user's reply (its journal row),
  // kept per async question and handed on with the answers' message.
  answer({ choice, text, targetSeq, causes = null } = {}) {
    const entry = this.active;
    if (!entry) return null;
    const q = entry.questions[entry.index];
    // MCP approvals require a tap on this exact card, even for Deny.
    if (entry.kind === 'mcp-approval' && (!entry.published || entry.targetSeq == null || targetSeq !== entry.targetSeq
        || typeof choice !== 'string' || text != null)) return null;
    let selected = -1;
    let answer = null;
    if (choice != null) {
      selected = entry.options.findIndex(o => o.value === String(choice) || o.id === String(choice));
      if (selected < 0) return null; // never turn an unrelated button into a typed approval
    }
    const typed = typeof text === 'string' ? text.trim() : '';
    if (selected < 0 && typed) {
      if (/^[1-9]\d*$/.test(typed) && Number(typed) <= entry.options.length) selected = Number(typed) - 1;
      else selected = entry.options.findIndex(o => o.label.toLowerCase() === typed.toLowerCase());
    }
    if (selected >= 0) answer = q.options[selected].label;
    else if (typed && entry.kind !== 'approval' && entry.kind !== 'mcp-approval' && entry.request.params.mode !== 'url') answer = typed;
    if (answer === null) return null;
    if (entry.kind === 'async-question') {
      entry.answers[q.id] = answer;
      if (Array.isArray(causes)) (entry.causes ||= []).push(...causes);
      if (entry.index + 1 < entry.questions.length) {
        entry.index++;
        this.show();
        return String(answer);
      }
      // Async questions have no RPC to resolve. Return their answers as normal
      // user input, with question context, through the bridge's delivery queue.
      const body = entry.questions.map(question => `${question.question}\n${entry.answers[question.id]}`).join('\n\n');
      if (this.submitAsync?.(body, entry.causes?.length ? entry.causes : null) !== true) return null;
      this.remove(entry.request.id);
      return String(answer);
    }
    let result;
    if (entry.kind === 'approval') {
      const approved = selected === 0 || selected === 1;
      result = entry.request.method === 'item/permissions/requestApproval'
        ? { permissions: approved ? entry.request.params.permissions || {} : {}, scope: selected === 1 ? 'session' : 'turn' }
        : { decision: ['accept', 'acceptForSession', 'decline'][selected] };
    } else if (entry.kind === 'mcp-approval') {
      result = selected === 0 ? { action: 'accept', content: {} } : { action: 'decline', content: null };
    } else if (entry.kind === 'elicitation' && entry.request.params.mode === 'url') {
      result = { action: selected === 0 ? 'accept' : 'cancel', content: null };
    } else {
      if (entry.kind === 'question') entry.answers[q.id] = { answers: [answer] };
      else {
        let value = answer;
        if (q.field.type === 'boolean') value = selected === 0 ? true : selected === 1 ? false : null;
        if (q.field.type === 'number' || q.field.type === 'integer') {
          value = Number(answer);
          if (!Number.isFinite(value) || (q.field.type === 'integer' && !Number.isInteger(value))) return null;
        }
        if (value === null || (q.field.enum && !q.field.enum.includes(value))) return null;
        if (typeof value === 'number' && ((q.field.minimum != null && value < q.field.minimum)
          || (q.field.maximum != null && value > q.field.maximum))) return null;
        if (typeof value === 'string' && ((q.field.minLength != null && value.length < q.field.minLength)
          || (q.field.maxLength != null && value.length > q.field.maxLength))) return null;
        entry.content[q.id] = value;
      }
      entry.index++;
      if (entry.index < entry.questions.length) { this.show(); return String(answer); }
      result = entry.kind === 'question' ? { answers: entry.answers } : { action: 'accept', content: entry.content };
    }
    const sent = this.respond(entry.request.id, result);
    this.remove(entry.request.id, { answered: true });
    return sent ? String(answer) : null;
  }

  remove(id, { answered = false } = {}) {
    const index = this.entries.findIndex(entry => entry.request.id === id);
    if (index < 0) return;
    const [entry] = this.entries.splice(index, 1);
    clearTimeout(entry.timer);
    // A user tap already retired the card in the Journal.
    if (!answered) this.retireCard(entry);
    if (index === 0) this.show();
  }

  clear({ preserveAsync = false } = {}) {
    const entries = this.entries.filter(entry => !preserveAsync || entry.kind !== 'async-question');
    const previous = this.active;
    this.entries = this.entries.filter(entry => !entries.includes(entry));
    for (const entry of entries) {
      clearTimeout(entry.timer);
      this.cancel(entry);
      this.retireCard(entry);
    }
    if (!preserveAsync) this.asyncSeen.clear();
    if (this.active !== previous) this.show();
    else this.onPending(Boolean(this.active && this.active.kind !== 'async-question'));
  }
}
