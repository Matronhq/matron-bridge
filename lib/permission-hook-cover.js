// Interactive Claude sessions in auto mode answer permission requests through
// Claude's PermissionRequest hook (hooks/permission-request.mjs), which gives
// the bridge the exact tool input for a Matron card. Claude still draws its
// own dialog while the hook waits, and the prompt detector reads that from
// the screen, where the command may be cut short. These rules keep the
// screen copy off the chat while the hook is handling it, and never let the
// screen copy approve anything.

// The hook polls the bridge every 500 ms while its card is open, so a gap
// this long means it has finished (Claude closes its dialog at once).
export const PERMISSION_HOOK_GRACE_MS = 4000;
// How long a dialog the hook has not reached yet waits for it: Claude starts
// the hook as it draws the dialog, and the hook's first call to the bridge
// can land after the detector has read the screen.
export const PERMISSION_HOOK_RACE_MS = 2000;

const DIALOG_QUESTION_RE = /\bDo you want to\b[^?]*\?\s*$/i;

// Claude's permission dialogs ask "Do you want to proceed?" (or "… make this
// edit to x?", "… create x?") with a first option of Yes and a No option.
export function looksLikePermissionDialog(prompt) {
  const options = Array.isArray(prompt?.options) ? prompt.options : [];
  if (options.length < 2) return false;
  if (!/^yes\b/i.test(String(options[0]?.label || ''))) return false;
  if (!options.some((o) => /^no\b/i.test(String(o?.label || '')))) return false;
  return DIALOG_QUESTION_RE.test(String(prompt?.question || ''));
}

export function permissionHookActive(lastHookAt, now, graceMs = PERMISSION_HOOK_GRACE_MS) {
  if (!Number.isFinite(lastHookAt) || lastHookAt <= 0) return false;
  const age = now - lastHookAt;
  return age >= 0 && age < graceMs;
}

// What to do with a detector prompt in an interactive session:
//   'surface': show it as today;
//   'drop': the hook is handling this dialog; hide the screen copy;
//   'hold': a permission dialog the hook has not reached yet: check again
//           after PERMISSION_HOOK_RACE_MS (then `held` is true).
// `gated` is false for bypassed sessions, which show no permission dialogs.
export function routeInteractivePrompt({ prompt, gated, lastHookAt, now, held = false }) {
  if (!gated || !looksLikePermissionDialog(prompt)) return 'surface';
  if (permissionHookActive(lastHookAt, now)) return 'drop';
  return held ? 'surface' : 'hold';
}

// A permission dialog read off the screen in a gated session is surfaced only
// so the user can cancel it: approvals go through the hook's card, which
// shows the exact input. (Without the hook, the screen copy is the only way
// to see that Claude is waiting at all.)
export function screenPermissionPrompt(prompt, gated) {
  return gated && looksLikePermissionDialog(prompt) ? { ...prompt, questionComplete: false } : prompt;
}
