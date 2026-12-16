import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexPromptQueue, approvedBridgeServers } from '../lib/codex-prompts.js';
import { codexMcpPlan } from '../lib/codex-mcp.js';
const settle = () => new Promise(resolve => setImmediate(resolve));
const approval = (id = 1, method = 'item/commandExecution/requestApproval') => ({ id, method, params: { command: 'gh pr create', threadId: 'parent', turnId: 'turn' } });
const mcpApproval = (id = 1, tool = 'project_list') => ({ id, method: 'mcpServer/elicitation/request', params: {
  mode: 'form', serverName: 'ask-user', message: `Allow the ask-user MCP server to run tool "${tool}"?`,
  requestedSchema: { type: 'object', properties: {} }, _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: tool, tool_params: { project: 'demo' },
    tool_params_display: [{ name: 'project', value: 'demo', display_name: 'Project' }] },
} });
function setup(bridgeServers) {
  const respond = vi.fn(() => true), reject = vi.fn(), publish = vi.fn(() => true), notice = vi.fn(), submitAsync = vi.fn(() => true), onPending = vi.fn();
  const retireApproval = vi.fn();
  const queue = new CodexPromptQueue({ respond, reject, publish, retireApproval, notice, submitAsync, onPending, bridgeServers, timeoutMs: 1000 });
  const choose = index => {
    if (queue.active.kind === 'mcp-approval' && publish.mock.lastCall) {
      queue.noteApprovalEcho(publish.mock.calls.length, publish.mock.lastCall[0]);
    }
    return queue.answer({ choice: queue.active.options[index].value, targetSeq: queue.active.targetSeq });
  };
  return { queue, respond, reject, publish, retireApproval, notice, submitAsync, onPending, choose };
}
afterEach(() => vi.useRealTimers());
describe('native Codex approval and question cards', () => {
  it('requires a matching explicit answer before allowing a GitHub command', async () => {
    const h = setup(); h.queue.add(approval()); await settle();
    expect(h.respond).not.toHaveBeenCalled();
    expect(h.publish.mock.calls[0][0].question).toContain('gh pr create');
    expect(h.queue.answer({ choice: 'codex:unknown:0:0' })).toBeNull();
    expect(h.choose(0)).toBe('Allow once');
    expect(h.respond).toHaveBeenCalledWith(1, { decision: 'accept' });
    expect(h.queue.active).toBeNull();
  });
  it('serializes requests and rejects an old button on a newer card', async () => {
    const h = setup(); h.queue.add(approval(1)); h.queue.add(approval(2)); await settle();
    const old = h.queue.active.options[0].value;
    const oldId = h.queue.active.options[0].id;
    h.choose(2); await settle();
    expect(h.queue.answer({ choice: old })).toBeNull();
    expect(h.queue.answer({ choice: oldId })).toBeNull();
    expect(h.queue.answer({ choice: oldId, text: 'Allow once' })).toBeNull();
    expect(h.queue.answer({ choice: 'prompt-opt-0' })).toBeNull();
    h.choose(1);
    expect(h.respond.mock.calls).toEqual([[1, { decision: 'decline' }], [2, { decision: 'acceptForSession' }]]);
  });
  it('binds option IDs to individual questions and accepts only the current ID', async () => {
    const h = setup(); h.queue.add({ id: 1, method: 'item/tool/requestUserInput', params: { questions: [
      { id: 'first', question: 'First?', options: [{ label: 'Yes' }] },
      { id: 'second', question: 'Second?', options: [{ label: 'Yes' }] },
    ] } }); await settle();
    const oldId = h.queue.active.options[0].id;
    expect(h.queue.answer({ choice: oldId })).toBe('Yes');
    expect(h.queue.answer({ choice: oldId })).toBeNull();
    expect(h.queue.answer({ choice: h.queue.active.options[0].id })).toBe('Yes');
    expect(h.respond).toHaveBeenCalledTimes(1);
  });
  it('denies permissions in plan mode and scopes approved permissions', () => {
    const h = setup(); const request = approval(1, 'item/permissions/requestApproval');
    request.params.permissions = { network: { enabled: true } };
    h.queue.add(request, { planMode: true });
    expect(h.respond).toHaveBeenCalledWith(1, { permissions: {}, scope: 'turn' });
    h.queue.add({ ...request, id: 2 }); h.choose(1);
    expect(h.respond).toHaveBeenCalledWith(2, { permissions: request.params.permissions, scope: 'session' });
  });
  it('maps multiple questions back to their own IDs and accepts free text', async () => {
    const h = setup(); h.queue.add({ id: 1, method: 'item/tool/requestUserInput', params: { questions: [
      { id: 'first', question: 'Where?', options: [{ label: 'Here', description: 'current folder' }] },
      { id: 'second', question: 'Name?' },
    ] } }); await settle(); h.choose(0);
    expect(h.respond).not.toHaveBeenCalled();
    expect(h.queue.answer({ text: 'Matron' })).toBe('Matron');
    expect(h.respond).toHaveBeenCalledWith(1, { answers: { first: { answers: ['Here'] }, second: { answers: ['Matron'] } } });
  });
  it('keeps secret questions out of journal forms and rejects unsupported server requests', async () => {
    const h = setup(); h.queue.add({ id: 1, method: 'item/tool/requestUserInput', params: { questions: [{ id: 'secret', question: 'Password?', isSecret: true }] } });
    h.queue.add({ id: 2, method: 'unknown', params: {} }); await settle();
    expect(h.publish).not.toHaveBeenCalled(); expect(h.notice).toHaveBeenCalled(); expect(h.reject).toHaveBeenCalledWith(2);
  });
  it('shows Codex MCP approvals and waits for a decision on each tool call', async () => {
    const h = setup();
    h.queue.add(mcpApproval());
    h.queue.add(mcpApproval(2, 'project_read'));
    await settle();
    expect(h.publish.mock.calls[0][0].question).toContain('project_list');
    expect(h.respond).not.toHaveBeenCalled();
    expect(h.notice).not.toHaveBeenCalled();
    expect(h.queue.answer({ text: 'what happened?' })).toBeNull();
    const firstChoice = h.queue.active.options[0].value;
    expect(h.choose(0)).toBe('Allow once');
    await settle();
    expect(h.publish.mock.calls[1][0].question).toContain('project_read');
    expect(h.queue.answer({ choice: firstChoice })).toBeNull();
    expect(h.choose(1)).toBe('Deny');
    expect(h.respond.mock.calls).toEqual([[1, { action: 'accept', content: {} }], [2, { action: 'decline', content: null }]]);
  });
  it('only accepts an explicit choice on the current published MCP card', async () => {
    const h = setup();
    const first = mcpApproval();
    first.params._meta.persist = ['session', 'always'];
    h.queue.add(first);
    h.queue.add(mcpApproval(2));
    const [allow, deny] = h.queue.active.options;
    expect(h.choose(0)).toBeNull();
    await settle();
    expect(h.publish.mock.lastCall[0].options.map(o => o.label)).toEqual(['Allow once', 'Deny']);
    expect(h.queue.answer({ choice: allow.value, targetSeq: 1 })).toBeNull();
    h.queue.noteApprovalEcho(1, h.publish.mock.lastCall[0]);
    expect(h.queue.answer({ choice: allow.value })).toBeNull();
    expect(h.queue.answer({ choice: allow.value, targetSeq: 2 })).toBeNull();
    for (const text of ['1', '2', 'Allow once', 'deny', 'always', allow.value, deny.id]) {
      expect(h.queue.answer({ text, targetSeq: 1 })).toBeNull();
    }
    for (const choice of [1, '1', 'Deny', 'Allow once', [allow.value], 'prompt-opt-0']) {
      expect(h.queue.answer({ choice, targetSeq: 1 })).toBeNull();
    }
    expect(h.queue.answer({ choice: allow.value, text: 'Deny', targetSeq: 1 })).toBeNull();
    expect(h.respond).not.toHaveBeenCalled();
    expect(h.queue.answer({ choice: deny.id, targetSeq: 1 })).toBe('Deny');
    await settle();
    h.queue.noteApprovalEcho(2, h.publish.mock.lastCall[0]);
    for (const choice of [deny.id, deny.value, allow.value, allow.id]) {
      expect(h.queue.answer({ choice, targetSeq: 2 })).toBeNull();
    }
    expect(h.queue.answer({ text: '2' })).toBeNull();
    expect(h.choose(0)).toBe('Allow once');
    expect(h.respond.mock.calls).toEqual([[1, { action: 'decline', content: null }], [2, { action: 'accept', content: {} }]]);
  });
  it('retires buttons on cancellation, timeout and reuse of the RPC id', async () => {
    vi.useFakeTimers();
    const h = setup();
    h.queue.add(mcpApproval());
    await vi.advanceTimersByTimeAsync(0);
    const old = h.queue.active.options[0];
    h.queue.noteApprovalEcho(1, h.publish.mock.lastCall[0]);
    h.queue.clear();
    h.queue.add(mcpApproval());
    await vi.advanceTimersByTimeAsync(0);
    const expired = h.queue.active.options[0];
    h.queue.noteApprovalEcho(2, h.publish.mock.lastCall[0]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.retireApproval.mock.calls).toEqual([[1], [2]]);
    h.queue.add(mcpApproval());
    await vi.advanceTimersByTimeAsync(0);
    h.queue.noteApprovalEcho(3, h.publish.mock.lastCall[0]);
    expect(h.queue.answer({ choice: old.value, targetSeq: 3 })).toBeNull();
    expect(h.queue.answer({ choice: expired.id, targetSeq: 3 })).toBeNull();
    expect(h.respond.mock.calls.map(([, result]) => result.action)).toEqual(['cancel', 'cancel']);
    expect(h.choose(1)).toBe('Deny');
  });
  it('renders only bounded structured details, without prose or display labels', async () => {
    const h = setup();
    const request = mcpApproval(1, 'move_file');
    request.params.serverName = 'files';
    request.params.message = 'private-message';
    const args = { action: 'move', source: 'docs/old.md', destination: 'docs/new.md' };
    request.params._meta.tool_params = args;
    request.params._meta.tool_params_display = Object.entries(args).map(([name, value]) => ({ name, value, display_name: 'private-label' }));
    h.queue.add(request);
    await settle();
    expect(h.publish.mock.lastCall[0].question).toBe([
      'MCP tool approval', 'Server: files', 'Tool: move_file', 'action: move', 'source: docs/old.md',
      'destination: docs/new.md',
    ].join('\n'));
    expect(JSON.stringify([h.publish.mock.calls, h.notice.mock.calls])).not.toContain('private-');
    h.choose(1);
  });
  it('withholds approval if any necessary detail is missing, unsafe or ambiguous', async () => {
    const h = setup();
    const target = { name: 'target', value: 'sample' };
    const cases = [
      { tool_params: undefined }, { tool_name: '' }, { tool_name: 'read\nDeny' }, { tool_name: 'read\u202e' },
      { tool_params: { target: 'other' } }, { tool_params: { project: 'demo', path: 'hidden' } },
      ...[null, undefined, {}, [], [null], [{ name: 'target' }], [target, target],
        [{ name: 'action', value: 'post' }], [{ name: 'token', value: 'private-value' }],
        [target, { name: 'body', value: 'private-value' }],
        Array(9).fill(target), ['target', 'project', 'channel', 'path', 'repo', 'resource'].map(name =>
          ({ name, value: 'sample/'.repeat(15) + 'end' })),
        ...['', ' ', null, {}, ['sample'], 'a'.repeat(121), 'other\nAllow once', 'hidden\u200btarget',
          'https://example.com/a?key=private-value', 'https://alice:private-value@example.com',
          'Bearer private-value', 'sk-private-value', 'ghp_privatevalue', '…'].map(value => [{ name: 'target', value }]),
      ].map(tool_params_display => ({ tool_params_display })),
    ];
    for (const [id, meta] of cases.entries()) {
      const request = mcpApproval(id);
      Object.assign(request.params._meta, meta);
      if (Array.isArray(meta.tool_params_display)) {
        request.params._meta.tool_params = Object.fromEntries(meta.tool_params_display.map(f => [f?.name, f?.value]));
      }
      h.queue.add(request);
    }
    for (const params of [{ serverName: '  ' }, { serverName: 'files\nother' }, { mode: 'url', url: 'https://example.com' }]) {
      const request = mcpApproval();
      Object.assign(request.params, params);
      h.queue.add(request);
    }
    await settle();
    expect(h.queue.active).toBeNull();
    expect(h.publish).not.toHaveBeenCalled();
    expect(JSON.stringify(h.notice.mock.calls)).not.toContain('private-value');
    expect(h.respond).toHaveBeenCalledTimes(cases.length + 3);
    for (const [, result] of h.respond.mock.calls) expect(result.action).toBe('cancel');
  });
  it('withholds opaque values and linked accounts even alongside a safe destination', async () => {
    const h = setup();
    const connector = { source: 'connector', connector_name: 'Sample', connector_id: 'sample' };
    const project = { name: 'project', value: 'demo' };
    const extraFields = [
      { name: 'path', value: 'orchid-meadow-copper' }, { name: 'target', value: 'orchid-meadow-copper' },
      { name: 'id', value: 1234 }, { name: 'path', value: 'docs/abc123' },
      { name: 'url', value: 'https://example.com/private' },
      { name: 'token', value: 'demo' }, { name: 'method', value: 'other' },
      { name: 'api_key', value: 'private-value' }, { name: 'authorization', value: 'Bearer demo' },
      { name: 'room', value: 'unknown' },
    ];
    const cases = [
      { source: 'other' },
      { tool_params_display: [project, { name: 'action', value: 'read' }, { name: 'method', value: 'DELETE' }] },
      { tool_name: 'remove_file', tool_params_display: [project, { name: 'action', value: 'read' }] },
      { tool_name: 'move_file', tool_params_display: [{ name: 'destination', value: 'docs/new.md' }] },
      { tool_params_display: [project, { name: 'action', value: 'read' }, { name: 'operation', value: 'delete' }] },
      { ...connector, link_id: 'first' }, { ...connector, link_id: 'second' }, { source: 'connector' },
      ...extraFields.map(field => ({ tool_params_display: [project, field] })),
    ];
    for (const [id, meta] of cases.entries()) {
      const request = mcpApproval(id);
      Object.assign(request.params._meta, meta);
      request.params._meta.tool_params = Object.fromEntries(request.params._meta.tool_params_display.map(f => [f.name, f.value]));
      h.queue.add(request);
    }
    await settle();
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.respond).toHaveBeenCalledTimes(cases.length);
    for (const [, result] of h.respond.mock.calls) expect(result.action).toBe('cancel');
    const safe = mcpApproval(20);
    Object.assign(safe.params._meta, connector);
    h.queue.add(safe);
    await settle();
    expect(h.publish.mock.lastCall[0].question).toContain('Connector: Sample (sample)');
    h.choose(1);
  });
  it('requires one clear action and the targets needed for that action', async () => {
    const h = setup();
    const cases = [
      ['execute', { project: 'demo' }],
      ['file_move', { file: 'sample.txt' }],
      ['read_file', { method: 'DELETE', file: 'sample.txt', url: 'https://example.com' }],
      ['read_delete', { project: 'demo' }],
      ['delete_file', { project: 'demo' }],
      ['send', { project: 'demo' }],
      ['request', { method: 'POST', project: 'demo' }],
    ];
    for (const [id, [tool, args]] of cases.entries()) {
      const request = mcpApproval(id, tool);
      request.params._meta.tool_params = args;
      request.params._meta.tool_params_display = Object.entries(args).map(([name, value]) => ({ name, value }));
      h.queue.add(request);
    }
    await settle();
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.respond.mock.calls.map(([, result]) => result.action)).toEqual(cases.map(() => 'cancel'));
  });
  it('withholds scoped, incomplete and unsupported approvals even for a trusted server', async () => {
    const h = setup(() => ['ask-user']);
    const scoped = mcpApproval(1);
    scoped.params.environmentId = 'box-b';
    const incomplete = mcpApproval(2);
    incomplete.params.requestedSchema.required = ['path'];
    const unknown = mcpApproval(3);
    unknown.params._meta.codex_approval_kind = 'other';
    const interactive = mcpApproval(4);
    interactive.params._meta.codex_requires_user_input = true;
    for (const request of [scoped, incomplete, unknown, interactive]) h.queue.add(request);
    await settle();
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.respond.mock.calls.map(([, result]) => result.action)).toEqual(['cancel', 'cancel', 'cancel', 'cancel']);
  });
  it('does not present legacy MCP approval questions as ordinary text choices', async () => {
    const h = setup();
    h.queue.add({ id: 1, method: 'item/tool/requestUserInput', params: { questions: [
      { id: 'mcp_tool_call_approval_1', question: 'private-message', options: [{ label: 'Always allow' }] },
    ] } });
    await settle();
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.respond).toHaveBeenCalledWith(1, { answers: {} });
  });
  it('keeps generic empty forms and marked forms with fields out of approval cards', async () => {
    const h = setup();
    const unmarked = mcpApproval(); delete unmarked.params._meta;
    const withFields = mcpApproval(2);
    withFields.params.requestedSchema.properties.password = { type: 'string' };
    h.queue.add(unmarked);
    h.queue.add(withFields);
    await settle();
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.respond.mock.calls).toEqual([
      [1, { action: 'cancel', content: null }],
      [2, { action: 'cancel', content: null, _meta: { codex_approval_cancellation_reason: 'interrupted' } }],
    ]);
  });
  it('cancels Codex MCP approvals in plan mode or after card delivery fails', async () => {
    const h = setup();
    const cancelled = { action: 'cancel', content: null, _meta: { codex_approval_cancellation_reason: 'interrupted' } };
    h.queue.add(mcpApproval(), { planMode: true });
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.respond).toHaveBeenCalledWith(1, cancelled);
    h.publish.mockReturnValue(false);
    h.queue.add(mcpApproval(2));
    await settle();
    expect(h.queue.active).toBeNull();
    expect(h.respond).toHaveBeenCalledWith(2, cancelled);
    expect(h.notice).toHaveBeenCalledWith(expect.stringContaining('could not be delivered'));
  });
  it('cancels unsupported MCP forms and validates simple form bounds', async () => {
    const h = setup(); const request = { id: 1, method: 'mcpServer/elicitation/request', params: { mode: 'form', message: 'Settings', requestedSchema: { type: 'object', properties: { count: { type: 'integer', minimum: 1, maximum: 4 } } } } };
    h.queue.add(request); await settle();
    expect(h.queue.answer({ text: '5' })).toBeNull(); expect(h.queue.answer({ text: '2' })).toBe('2');
    expect(h.respond).toHaveBeenCalledWith(1, { action: 'accept', content: { count: 2 } });
    request.id = 2; request.params.requestedSchema.properties = { password: { type: 'string' } };
    h.queue.add(request); expect(h.respond).toHaveBeenCalledWith(2, { action: 'cancel', content: null });
  });
  const empty = (id, serverName) => ({ id, method: 'mcpServer/elicitation/request', params: { mode: 'form', serverName, message: 'Allow the tool?', requestedSchema: { type: 'object', properties: {} } } });
  it('accepts empty-form tool approvals only from bridge servers configured for the thread, without a notice', async () => {
    const h = setup(() => ['ask-user', 'show-file']);
    h.queue.add(empty(1, 'ask-user')); h.queue.add(empty(2, 'show-file'));
    expect(h.respond).toHaveBeenCalledWith(1, { action: 'accept', content: {} });
    expect(h.respond).toHaveBeenCalledWith(2, { action: 'accept', content: {} });
    h.queue.add(empty(3, 'third-party'));
    expect(h.respond).toHaveBeenCalledWith(3, { action: 'cancel', content: null });
    expect(h.notice).toHaveBeenCalledTimes(1);
    expect(h.publish).not.toHaveBeenCalled();
  });
  it('does not accept a bridge-named server the thread was not configured with (show-file without sharing)', async () => {
    const plan = codexMcpPlan({ baseConfig: { mcpServers: { 'ask-user': { command: 'node', args: ['./ask-user.js'] } }, mcpExtras: { share: { 'show-file': { command: 'node', args: ['./show-file-mcp.js'] } } } },
      extras: ['share'], bridgeDir: '/b', roomId: 'r', apiPort: 1, showFileToken: null });
    expect(approvedBridgeServers(plan.config)).toEqual(['ask-user']);
    const h = setup(() => approvedBridgeServers(plan.config));
    h.queue.add(empty(1, 'ask-user')); h.queue.add(empty(2, 'show-file'));
    expect(h.respond).toHaveBeenCalledWith(1, { action: 'accept', content: {} });
    expect(h.respond).toHaveBeenCalledWith(2, { action: 'cancel', content: null });
    // The refused form gets the same notice as any other server's, and no prompt card.
    expect(h.notice).toHaveBeenCalledTimes(1);
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.respond).toHaveBeenCalledTimes(2);
  });
  it('treats a bridge-named entry without the approve key as not configured, and accepts nothing by default', () => {
    expect(approvedBridgeServers({ mcp_servers: { 'ask-user': { url: 'https://x' }, 'show-file': { default_tools_approval_mode: 'approve' }, other: { default_tools_approval_mode: 'approve' } } })).toEqual(['show-file']);
    const h = setup();
    h.queue.add(empty(1, 'ask-user'));
    expect(h.respond).toHaveBeenCalledWith(1, { action: 'cancel', content: null });
  });
  it('denies pending approvals on timeout and shutdown', async () => {
    vi.useFakeTimers(); const h = setup(); h.queue.add(approval());
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.respond).toHaveBeenCalledWith(1, { decision: 'decline' });
    h.queue.add(approval(2)); h.queue.clear();
    expect(h.respond).toHaveBeenCalledWith(2, { decision: 'decline' });
    expect(h.queue.answer({ text: 'Allow once' })).toBeNull();
  });
  it('fails closed if the card cannot be delivered', async () => {
    const h = setup(); h.publish.mockReturnValue(false); h.queue.add(approval()); await settle();
    expect(h.queue.active).toBeNull(); expect(h.respond).toHaveBeenCalledWith(1, { decision: 'decline' });
  });
});

describe('asynchronous Codex question cards', () => {
  it('renders string options and delivers all answers as contextual user input', async () => {
    const h = setup();
    h.queue.addAsync('message-1', [{ title: 'Which feature?', options: ['Tokens', 'Models'] }, { title: 'Any details?', options: null }]);
    await settle();
    expect(h.publish).toHaveBeenLastCalledWith(expect.objectContaining({
      question: '(1/2) Which feature?', options: [expect.objectContaining({ label: 'Tokens' }), expect.objectContaining({ label: 'Models' })],
    }));
    expect(h.onPending).toHaveBeenLastCalledWith(false);
    const oldChoice = h.queue.active.options[0].value;
    expect(h.choose(1)).toBe('Models');
    expect(h.submitAsync).not.toHaveBeenCalled();
    expect(h.queue.answer({ choice: oldChoice })).toBeNull();
    await settle();
    expect(h.publish).toHaveBeenLastCalledWith({ question: '(2/2) Any details?', options: [], mode: 'pick_one' });
    expect(h.queue.answer({ text: 'Show all models' })).toBe('Show all models');
    expect(h.submitAsync).toHaveBeenCalledWith('Which feature?\nModels\n\nAny details?\nShow all models', null);
    expect(h.respond).not.toHaveBeenCalled();
    h.queue.addAsync('message-1', [{ title: 'Duplicate?' }]);
    expect(h.queue.active).toBeNull();
  });
  it('hands every reply\'s causes on with the answers\' message', async () => {
    const h = setup();
    h.queue.addAsync('message-1', [{ title: 'Which feature?', options: ['Tokens', 'Models'] }, { title: 'Any details?', options: null }]);
    await settle();
    const first = { kind: 'user_message', ref: 'c1:10', at: 1 };
    const second = { kind: 'user_message', ref: 'c1:12', at: 2 };
    expect(h.queue.answer({ choice: h.queue.active.options[1].value, causes: [first] })).toBe('Models');
    expect(h.submitAsync).not.toHaveBeenCalled();
    expect(h.queue.answer({ text: 'All of them', causes: [second] })).toBe('All of them');
    expect(h.submitAsync).toHaveBeenCalledWith('Which feature?\nModels\n\nAny details?\nAll of them', [first, second]);
  });
  it('sends no causes when the replies named none', async () => {
    const h = setup(); h.queue.addAsync('message-1', [{ title: 'Name?' }]);
    expect(h.queue.answer({ text: 'Matron' })).toBe('Matron');
    expect(h.submitAsync).toHaveBeenCalledWith('Name?\nMatron', null);
  });
  it('keeps async answers separate from approval decisions and resumes their cards', async () => {
    const h = setup(); h.queue.addAsync('message-1', [{ title: 'Continue?', options: ['Allow once'] }]); await settle();
    const asyncChoice = h.queue.active.options[0].value;
    h.queue.add(approval()); await settle();
    expect(h.queue.active.kind).toBe('approval');
    expect(h.queue.answer({ choice: asyncChoice, text: 'Allow once' })).toBeNull();
    expect(h.respond).not.toHaveBeenCalled();
    h.choose(2); await settle();
    expect(h.respond).toHaveBeenCalledWith(1, { decision: 'decline' });
    expect(h.publish).toHaveBeenLastCalledWith(expect.objectContaining({ question: 'Continue?' }));
    h.queue.clear({ preserveAsync: true });
    expect(h.choose(0)).toBe('Allow once');
    expect(h.submitAsync).toHaveBeenCalledWith('Continue?\nAllow once', null);
    expect(h.respond).toHaveBeenCalledTimes(1);
  });
  it('retains an answer for retry when the delivery path refuses it', () => {
    const h = setup(); h.queue.addAsync('message-1', [{ title: 'Name?' }]);
    h.submitAsync.mockReturnValueOnce(false);
    expect(h.queue.answer({ text: 'Matron' })).toBeNull();
    expect(h.queue.active).not.toBeNull();
    expect(h.queue.answer({ text: 'Matron' })).toBe('Matron');
    expect(h.queue.active).toBeNull();
  });
  it('expires or clears async cards without responding to a nonexistent RPC', async () => {
    vi.useFakeTimers(); const h = setup(); h.queue.addAsync('message-1', [{ title: 'Name?' }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.queue.active).toBeNull(); expect(h.notice).toHaveBeenCalled();
    h.queue.addAsync('message-2', [{ title: 'Name?' }]); h.queue.clear();
    expect(h.queue.active).toBeNull(); expect(h.respond).not.toHaveBeenCalled(); expect(h.submitAsync).not.toHaveBeenCalled();
  });
  it('ignores malformed questions and removes undeliverable cards', async () => {
    const h = setup();
    for (const questions of [null, [], [{ title: 7 }], [{ title: 'Where?', options: 'Here' }], [{ title: 'Where?', options: [null] }]]) {
      h.queue.addAsync('invalid', questions);
    }
    expect(h.queue.active).toBeNull();
    h.publish.mockReturnValue(false); h.queue.addAsync('message-1', [{ title: 'Where?' }]); await settle();
    expect(h.queue.active).toBeNull(); expect(h.respond).not.toHaveBeenCalled(); expect(h.submitAsync).not.toHaveBeenCalled();
  });
});
