// Input still being delivered into a session: a message or a media frame that
// has arrived but has not yet set `busy` or reached a queue. A restart that
// ignores it drops the input. The counter lives on the session and the
// restart hold reads `hasInflightInput` next to the queued-input signal.
//
// begin() returns an idempotent release; call it in a finally.
export function beginInflightInput(session) {
  if (!session || typeof session !== 'object') return () => {};
  session._inflightInputs = (session._inflightInputs || 0) + 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    session._inflightInputs = Math.max(0, (session._inflightInputs || 0) - 1);
  };
}

export function hasInflightInput(session) {
  return (session?._inflightInputs || 0) > 0;
}
