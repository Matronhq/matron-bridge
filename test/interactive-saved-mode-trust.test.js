import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { interactiveAllowed, INTERACTIVE_REFUSED_NOTICE } from '../lib/session-mode.js';

// Interactive Claude sessions run with permissions bypassed, and the
// interactive choice is saved in the sessions file, which the sessions can
// write. A saved interactive flag must not bring an auto session back
// bypassed unless the user chose interactive mode in this bridge process.
describe('interactiveAllowed', () => {
  it('leaves print mode alone', () => {
    expect(interactiveAllowed({ interactive: false, bypass: false })).toEqual({ interactive: false, refused: false });
    expect(interactiveAllowed({ interactive: false, bypass: true, chosenLive: true, boxDefault: true })).toEqual({ interactive: false, refused: false });
  });

  it('allows interactive mode for a bypass session (no permissions to lose)', () => {
    expect(interactiveAllowed({ interactive: true, bypass: true })).toEqual({ interactive: true, refused: false });
  });

  it('allows interactive mode for an auto session the user switched in this process', () => {
    expect(interactiveAllowed({ interactive: true, bypass: false, chosenLive: true })).toEqual({ interactive: true, refused: false });
  });

  it('allows interactive mode when the box default is interactive', () => {
    expect(interactiveAllowed({ interactive: true, bypass: false, boxDefault: true })).toEqual({ interactive: true, refused: false });
  });

  it('refuses a saved interactive flag for an auto session nobody chose it for', () => {
    expect(interactiveAllowed({ interactive: true, bypass: false })).toEqual({ interactive: false, refused: true });
    expect(interactiveAllowed({ interactive: true, bypass: false, chosenLive: false, boxDefault: false })).toEqual({ interactive: false, refused: true });
  });

  it('allows interactive mode when the interactive screen cannot bypass either (root, managed policy)', () => {
    expect(interactiveAllowed({ interactive: true, bypass: false, ivBypasses: false })).toEqual({ interactive: true, refused: false });
    expect(interactiveAllowed({ interactive: true, bypass: false, ivBypasses: true })).toEqual({ interactive: false, refused: true });
  });

  it('only a real true counts as a choice', () => {
    expect(interactiveAllowed({ interactive: true, bypass: 'true', chosenLive: 1, boxDefault: 'yes', ivBypasses: 0 })).toEqual({ interactive: false, refused: true });
  });

  it('tells the room what happened and how to switch back', () => {
    expect(INTERACTIVE_REFUSED_NOTICE).toMatch(/auto mode/);
    expect(INTERACTIVE_REFUSED_NOTICE).toMatch(/print mode/);
    expect(INTERACTIVE_REFUSED_NOTICE).toMatch(/\/mode interactive/);
  });
});

// Source-text assertions on index.js (index.js has no unit harness).
describe('index.js wiring', () => {
  const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const createSession = index.slice(index.indexOf('function createSession('), index.indexOf('function reportInteractiveFallback('));
  const refused = index.slice(index.indexOf('function reportInteractiveRefused('), index.indexOf('// --- Codex programmatic sessions ---'));
  const modeSwitch = index.slice(index.indexOf('function applyModeSwitch('), index.indexOf('function recreateSession('));
  const restart = index.slice(index.indexOf('const { bypass: restartBypass'), index.indexOf('const { bypass: resumeBypass'));

  it('keeps the set of chosen rooms in memory only', () => {
    expect(index).toMatch(/^const interactiveRoomsThisRun = new Set\(\);$/m);
    // Nothing reads it from, or writes it to, the sessions file.
    expect(index).not.toMatch(/persistSession\([^;]*interactiveRoomsThisRun/);
    expect(index).not.toMatch(/interactiveRoomsThisRun\s*=\s*new Set\(\s*[^)\s]/);
  });

  it('createSession gates interactive mode on the spawn\'s own permission mode', () => {
    expect(createSession).toMatch(/const bypassChoice = resolveBypassMode\(options\.bypass, persistedMode\?\.bypassMode, DEFAULT_BYPASS_MODE\);\s*const \{ interactive, refused: interactiveRefused \} = interactiveAllowed\(\{\s*interactive: resolveInteractive\(\{[\s\S]*?\}\),\s*bypass: bypassChoice,\s*chosenLive: interactiveRoomsThisRun\.has\(roomId\),\s*boxDefault: INTERACTIVE_MODE,\s*ivBypasses: guardSpawnBypass\(true\)\.bypass,\s*\}\);/);
    // The gate sits before the interactive spawn.
    expect(createSession.indexOf('interactiveAllowed(')).toBeLessThan(createSession.indexOf('createInteractiveSessionForRoom('));
  });

  it('a successful interactive spawn does not add the room by itself, but carries the session\'s own choice', () => {
    expect(createSession).not.toMatch(/interactiveRoomsThisRun\.add/);
    expect(createSession).toMatch(/if \(ivSession\) \{[\s\S]*?ivSession\.bypassMode = bypassChoice;[\s\S]*?return ivSession;/);
  });

  it('interactive sessions get no permission badge (their screen runs bypassed)', () => {
    expect(index).toMatch(/function permissionNote\(session\) \{\s*if \(session\?\.iv \|\| /);
  });

  it('a print spawn and a Codex spawn clear the room', () => {
    const del = createSession.lastIndexOf('interactiveRoomsThisRun.delete(roomId);');
    expect(del).toBeGreaterThan(createSession.indexOf('return ivSession;'));
    expect(del).toBeLessThan(createSession.indexOf('const cwd = expandHome('));
    expect(createSession).toMatch(/if \(agent === AGENT_CODEX\) \{[\s\S]*?interactiveRoomsThisRun\.delete\(roomId\);\s*const codexSession = createCodexSessionForRoom\(/);
  });

  it('reports a refusal on the print session without saving over the resumed state', () => {
    expect(createSession).toMatch(/sessions\.set\(roomId, session\);[\s\S]*if \(interactiveRefused\) reportInteractiveRefused\(session\);/);
    expect(refused).not.toMatch(/persistSession\(/);
    expect(refused).toMatch(/sendToRoom\(session\.roomId, INTERACTIVE_REFUSED_NOTICE\)/);
  });

  it('the user\'s mode switch marks or clears the room before the respawn', () => {
    expect(modeSwitch).toMatch(/const wasChosen = interactiveRoomsThisRun\.has\(roomId\);\s*if \(wantInteractive\) interactiveRoomsThisRun\.add\(roomId\);\s*else interactiveRoomsThisRun\.delete\(roomId\);/);
    expect(modeSwitch.indexOf('interactiveRoomsThisRun.add(roomId)')).toBeLessThan(modeSwitch.indexOf('recreateSession(roomId, { interactive: wantInteractive }'));
    // The live switch still bypasses an auto session, so the heads-up stays.
    expect(modeSwitch).toMatch(/Heads-up: interactive mode currently runs with permissions bypassed/);
  });

  it('a refused respawn puts back the mark and the saved mode', () => {
    expect(modeSwitch).toMatch(/const next = recreateSession\(roomId, \{ interactive: wantInteractive \}, \{ sendReply \}\);\s*if \(!next\) \{[\s\S]*?if \(wasChosen\) interactiveRoomsThisRun\.add\(roomId\);\s*else interactiveRoomsThisRun\.delete\(roomId\);\s*persistSession\(roomId, session\.claudeSessionId, session\.workdir, session\.originRoomId, \{ interactiveMode: !!session\.iv \}\);\s*return null;\s*\}/);
  });

  it('/restart --auto withdraws the choice before the respawn', () => {
    expect(restart).toMatch(/if \(restartBypass === false\) interactiveRoomsThisRun\.delete\(roomId\);\s*const restarted = recreateSession\(/);
  });

  it('only createSession, applyModeSwitch and /restart touch the set', () => {
    const uses = [...index.matchAll(/interactiveRoomsThisRun\.(add|delete|has|clear)\(/g)].map((m) => m[1]);
    expect(uses.sort()).toEqual(['add', 'add', 'delete', 'delete', 'delete', 'delete', 'delete', 'has', 'has']);
  });
});
