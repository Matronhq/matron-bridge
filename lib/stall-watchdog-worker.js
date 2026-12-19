// The worker half of lib/stall-watchdog.js: watches the main thread's
// heartbeat counter and kills the process when it stops moving. Kept tiny,
// with no imports beyond Node's own and the pure check, so it starts fast
// and never needs much heap.
import fs from 'node:fs';
import { workerData } from 'node:worker_threads';
import { stallCheck, formatStack } from './stall-watchdog.js';

const { counter, stallMs, checkMs, stackWaitMs } = workerData;
// Longest wait for the log line before the kill goes ahead without it.
const KILL_AFTER_LINE_MS = 500;
let state = null;
let killing = false;

const kill = () => process.kill(process.pid, 'SIGKILL');

// Pauses the main thread through the inspector and hands its stack to
// `done` as one line, or '' when it cannot (no inspector in this Node build,
// or a main thread stuck in a native call that never takes the pause). The
// caller's timer bounds the wait.
async function mainThreadStack(done) {
  let inspector;
  try { inspector = await import('node:inspector'); } catch { done(''); return; }
  try {
    const session = new inspector.Session();
    session.connectToMainThread();
    // A paused frame names its script by id and often leaves the url empty
    // (Node's own modules); the scripts announced on enable fill it in.
    const urls = new Map();
    session.on('Debugger.scriptParsed', (m) => { if (m?.params?.url) urls.set(m.params.scriptId, m.params.url); });
    session.once('Debugger.paused', (m) => {
      let line = '';
      try {
        const frames = (m?.params?.callFrames || []).map((f) => ({ ...f, url: f.url || urls.get(f.location?.scriptId) || '' }));
        line = formatStack(frames);
      } catch { /* the kill matters more */ }
      done(line);
    });
    session.post('Debugger.enable', (err) => {
      if (err) { done(''); return; }
      session.post('Debugger.pause', (err2) => { if (err2) done(''); });
    });
  } catch { done(''); }
}

setInterval(() => {
  if (killing) return;
  const result = stallCheck(state, { beat: Atomics.load(counter, 0), now: Date.now(), checkMs, stallMs, pausedUntil: Atomics.load(counter, 1) * 1000 });
  state = result.state;
  if (!result.kill) return;
  killing = true;
  const stalledS = Math.round(result.stalledMs / 1000);
  // The kill matters more than the line. Armed first, this timer also keeps
  // the worker's event loop alive while the stack is fetched. fs.write, not
  // console (the main thread owns console and is stuck) and not writeSync (a
  // full, undrained stderr pipe would block this thread and the kill with
  // it): the write runs on the thread pool, and the timer kills the bridge
  // whether or not it ever finishes.
  setTimeout(kill, stackWaitMs + KILL_AFTER_LINE_MS);
  let said = false;
  const say = (stack) => {
    if (said) return;
    said = true;
    setTimeout(kill, KILL_AFTER_LINE_MS);
    const where = stack ? `; main thread stack: ${stack}` : '; main thread stack: not available';
    try {
      fs.write(2, `${new Date().toISOString()} [stall-watchdog] the main thread has run no JavaScript for ${stalledS}s (heap exhausted or a call that never returned): killing the bridge so its supervisor restarts it${where}\n`, kill);
    } catch { kill(); }
  };
  setTimeout(() => say(''), stackWaitMs);
  void mainThreadStack(say);
}, checkMs);
