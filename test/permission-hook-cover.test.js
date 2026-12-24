import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  looksLikePermissionDialog,
  permissionHookActive,
  routeInteractivePrompt,
  screenPermissionPrompt,
  PERMISSION_HOOK_GRACE_MS,
} from '../lib/permission-hook-cover.js';
import { PromptDetector } from '../lib/prompt-detector.js';

const opts = (...labels) => labels.map((label, i) => ({ key: String(i + 1), label }));
// As read off a live Claude Code 2.1 screen in auto mode.
const bashDialog = {
  kind: 'numbered',
  questionComplete: false,
  question: '│ Hook PreToolUse:Bash requires confirmation for this command: │ live check [settings] settings.json to update hooks Do you want to proceed?',
  options: opts('Yes', 'No'),
};
const editDialog = {
  kind: 'numbered', questionComplete: true,
  question: 'Edit file src/a.js Do you want to make this edit to a.js?',
  options: opts('Yes', 'Yes, allow all edits during this session (shift+tab)', 'No, and tell Claude what to do differently (esc)'),
};
const planDialog = {
  kind: 'numbered', questionComplete: true,
  question: 'Here is Claude\'s plan: … Would you like to proceed?',
  options: opts('Yes, and auto-accept edits', 'Yes, and manually approve edits', 'No, keep planning'),
};
const askQuestion = {
  kind: 'numbered', questionComplete: true,
  question: 'Which database should the tests use?',
  options: opts('SQLite', 'Postgres'),
};

describe('looksLikePermissionDialog', () => {
  it('matches Claude\'s permission dialogs', () => {
    expect(looksLikePermissionDialog(bashDialog)).toBe(true);
    expect(looksLikePermissionDialog(editDialog)).toBe(true);
  });

  it('leaves plan approval and questions alone', () => {
    expect(looksLikePermissionDialog(planDialog)).toBe(false);
    expect(looksLikePermissionDialog(askQuestion)).toBe(false);
    expect(looksLikePermissionDialog({ ...bashDialog, options: opts('Yes') })).toBe(false);
    expect(looksLikePermissionDialog({ ...bashDialog, options: opts('No', 'Yes') })).toBe(false);
    expect(looksLikePermissionDialog(null)).toBe(false);
  });
});

describe('permissionHookActive', () => {
  it('is true only within the grace window after the hook\'s last call', () => {
    expect(permissionHookActive(undefined, 1000)).toBe(false);
    expect(permissionHookActive(0, 1000)).toBe(false);
    expect(permissionHookActive(1000, 1000)).toBe(true);
    expect(permissionHookActive(1000, 1000 + PERMISSION_HOOK_GRACE_MS - 1)).toBe(true);
    expect(permissionHookActive(1000, 1000 + PERMISSION_HOOK_GRACE_MS)).toBe(false);
    expect(permissionHookActive(2000, 1000)).toBe(false);
  });
});

describe('routeInteractivePrompt', () => {
  const now = 50_000;
  it('surfaces everything in a bypassed session, and anything that is not a permission dialog', () => {
    expect(routeInteractivePrompt({ prompt: bashDialog, gated: false, lastHookAt: now, now })).toBe('surface');
    expect(routeInteractivePrompt({ prompt: askQuestion, gated: true, lastHookAt: now, now })).toBe('surface');
    expect(routeInteractivePrompt({ prompt: planDialog, gated: true, lastHookAt: now, now })).toBe('surface');
  });

  it('hides a permission dialog the hook is handling', () => {
    expect(routeInteractivePrompt({ prompt: bashDialog, gated: true, lastHookAt: now - 500, now })).toBe('drop');
    expect(routeInteractivePrompt({ prompt: bashDialog, gated: true, lastHookAt: now - 500, now, held: true })).toBe('drop');
  });

  it('waits once for a hook that has not called yet, then surfaces', () => {
    expect(routeInteractivePrompt({ prompt: bashDialog, gated: true, lastHookAt: undefined, now })).toBe('hold');
    expect(routeInteractivePrompt({ prompt: bashDialog, gated: true, lastHookAt: undefined, now, held: true })).toBe('surface');
  });
});

describe('screenPermissionPrompt', () => {
  it('never lets the screen copy of a permission dialog approve in a gated session', () => {
    expect(screenPermissionPrompt({ ...editDialog }, true).questionComplete).toBe(false);
    expect(screenPermissionPrompt(editDialog, false)).toBe(editDialog);
    expect(screenPermissionPrompt(askQuestion, true)).toBe(askQuestion);
  });
});

describe('PromptDetector.forgetPrompt', () => {
  it('clears the incomplete mark and the dedupe so the next prompt is judged on its own', () => {
    const d = new PromptDetector();
    d.promptIncomplete = true;
    d.lastEmitted = 'sig';
    d.buf = 'stale';
    d.forgetPrompt();
    expect(d.promptIncomplete).toBe(false);
    expect(d.lastEmitted).toBeNull();
    expect(d.buf).toBe('');
  });
});

// Source-text assertions on index.js (it has no unit harness).
describe('index.js wiring', () => {
  const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const ivFrom = index.indexOf('function createInteractiveSessionForRoom(');
  const iv = index.slice(ivFrom, index.indexOf('\n}\n', ivFrom));

  it('adds the PermissionRequest hook only to a gated interactive spawn', () => {
    expect(iv).toMatch(/\.\.\.\(ivBypass \? \{\} : \{\s*PermissionRequest: \[permissionRequestEntry\(\{\s*hooksDir: path\.join\(__dirname, 'hooks'\), apiPort: API_PORT, roomId, apiHeaderFile: apiHeaderFileFor\(roomId\),\s*timeoutMs: resolvePermissionTimeoutMs\(process\.env\.PERMISSION_PROMPT_TIMEOUT_MS\),\s*\}\)\],\s*\}\),/);
    expect(iv).toContain('permissionGated: !ivBypass,');
  });

  it('routes every detector prompt through the hook rules before surfacing it', () => {
    expect(iv).toContain("iv.on('prompt', (prompt) => routeIvPrompt(prompt));");
    expect(iv).toMatch(/if \(route === 'drop'\) \{[\s\S]*?session\.iv\.detector\.forgetPrompt\(\);\s*return;\s*\}/);
    expect(iv).toMatch(/if \(route === 'hold'\) \{[\s\S]*?setTimeout\([\s\S]*?routeIvPrompt\(prompt, true\);[\s\S]*?PERMISSION_HOOK_RACE_MS\);/);
    expect(iv).toContain('surfaceIvPrompt(screenPermissionPrompt(prompt, session.permissionGated === true));');
    // Nothing else surfaces a detector prompt.
    expect([...iv.matchAll(/iv\.on\('prompt'/g)]).toHaveLength(1);
  });

  it('hides a half-drawn dialog the hook is handling, and drops a held prompt on exit', () => {
    expect(iv).toMatch(/iv\.on\('unclassified-prompt', update => \{\s*\/\/[^\n]*\n\s*if \(session\.permissionGated === true && permissionHookActive\(session\._permHookSeenAt, Date\.now\(\)\)\) \{/);
    expect(iv).toMatch(/iv\.on\('exit', exitCode => \{\s*session\.alive = false;\s*clearTimeout\(session\._permHoldTimer\);/);
  });

  it('notes the hook\'s calls on both permission routes, for interactive sessions only', () => {
    expect(index).toMatch(/function notePermissionHook\(roomId\) \{\s*const s = roomId \? sessions\.get\(roomId\) : null;\s*if \(s\?\.iv\) s\._permHookSeenAt = Date\.now\(\);\s*\}/);
    expect(index).toMatch(/const permId = url\.pathname\.split\('\/'\)\[2\];\s*notePermissionHook\(permissionRegistry\.roomOf\(permId\)\);\s*const entry = permissionRegistry\.read\(permId\);/);
    const post = index.slice(index.indexOf("url.pathname === '/permission-request'"));
    expect(post.slice(0, 800)).toMatch(/notePermissionHook\(roomId\);/);
  });
});
