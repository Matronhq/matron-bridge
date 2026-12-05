// Pure pieces of the `box_status` report: the Codex rate-limit cache that
// feeds extra `limits.lines`, the wire-line validator, and the re-publish
// cadence. index.js owns the live state and the timer; everything
// here is injectable so it unit-tests without a bridge.

// matron-journal sanitizeSpawnLimits: at most 12 lines survive, and ONE bad
// line rejects the whole limits block — so the bridge validates the Codex
// lines it appends and drops (never truncates) any the journal would refuse.
export const BOX_LIMIT_LINES_MAX = 12;
const LIMIT_STR_CAP = 100;
const RESETS_AT_CAP = 40;

// Re-publish box_status this often while connected, so the journal's copy
// (and the vitals in it) is never more than ~5 min stale.
export const BOX_STATUS_REPUBLISH_MS = 5 * 60 * 1000;

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const capStr = (v, cap) => typeof v === 'string' && v.length > 0 && v.length <= cap;

// Would matron-journal accept this limits line? Mirrors sanitizeSpawnLimits
// (id/label non-empty ≤100, integer percent, optional resets ≤100 /
// resets_at ≤40), narrowed to 0..100 which is all codexLimitLines emits.
export function isWireLimitLine(l) {
  if (!isPlainObject(l)) return false;
  if (!capStr(l.id, LIMIT_STR_CAP) || !capStr(l.label, LIMIT_STR_CAP)) return false;
  if (!Number.isInteger(l.percent) || l.percent < 0 || l.percent > 100) return false;
  if (l.resets !== undefined && !capStr(l.resets, LIMIT_STR_CAP)) return false;
  if (l.resets_at !== undefined && !capStr(l.resets_at, RESETS_AT_CAP)) return false;
  return true;
}

// Account-scoped Codex rate-limit lines for box_status. `read` is
// () => codexAccountReader.read(DEFAULT_WORKDIR) (lib/codex-account.js, which
// runs `account/rateLimits/read` and `account/read` through
// withCodexAppServer); `available` is detectCodexBinary. Same throttle
// discipline as index.js's usageLimitsCache — at most one read per
// refreshMs, a failure counts as an attempt (no spawn storm during an
// outage), concurrent callers share one in-flight read — but the two times
// are kept apart: `attemptedAt` drives the throttle, `fetchedAt` is when the
// held lines were actually measured (buildLimits reports it as
// limits.codex.as_of), so a failed read keeps the previous lines WITHOUT
// making them look freshly sampled. onFresh fires only when new lines landed
// (index.js re-publishes box_status there).
//
// `cache.account` is the Codex login the lines belong to ({id?, email?,
// plan?}, see codexAccountIdentity). A read that names a different account
// but returns no limits drops the held lines: they were the old account's.
export function createCodexLimitsRefresher({ read, available, refreshMs, now = Date.now, onFresh = () => {} }) {
  const cache = { lines: null, fetchedAt: 0, attemptedAt: 0, inflight: null, account: null };
  function refresh() {
    if (cache.inflight) return cache.inflight;
    let can;
    try { can = available() === true; } catch { can = false; }
    if (!can) {
      cache.lines = null;
      cache.account = null;
      return null;
    }
    if (now() - cache.attemptedAt < refreshMs) return null;
    cache.attemptedAt = now();
    cache.inflight = Promise.resolve()
      .then(() => read())
      .then((value) => {
        if (!isPlainObject(value)) return false;
        const account = isPlainObject(value.account) ? value.account : null;
        if (account && cache.account && accountKey(account) !== accountKey(cache.account)) {
          cache.lines = null;
          cache.fetchedAt = 0;
        }
        if (account) cache.account = account;
        if (value.limitsError || !Array.isArray(value.limits)) return false;
        cache.lines = value.limits;
        cache.fetchedAt = now();
        try { onFresh(); } catch { /* a publish failure must not poison the cache */ }
        return true;
      }, () => false)
      .finally(() => { cache.inflight = null; });
    return cache.inflight;
  }
  return { cache, refresh };
}

// One string per login, for "is this still the same account?". Fields that
// are absent compare as empty, so a login that gains an org id on a later
// read (an older CLI wrote none) counts as a change only when one was known.
export function accountKey(identity) {
  if (!isPlainObject(identity)) return '';
  const part = (v) => (typeof v === 'string' ? v.toLowerCase() : '');
  return [part(identity.id), part(identity.email), part(identity.org_id)].join('|');
}

// Drops the cached Claude lines when the login they were read under is not
// the current one (a re-login, a logout, a switch of organisation): until a
// fresh read lands, the box has no Claude reading rather than the previous
// account's numbers under the new account's name. Also clears the throttle
// so the next refresh runs at once. `cache.identityKey` is stamped by the
// refresh that filled the lines (accountKey of the login at read time);
// undefined means the cache was never filled. Returns true when it cleared.
export function reconcileLimitsIdentity(cache, identity) {
  if (!cache || cache.identityKey === undefined) return false;
  const key = accountKey(identity);
  if (cache.identityKey === key) return false;
  cache.lines = null;
  cache.fetchedAt = 0;
  cache.okAt = 0;
  cache.attemptedAt = 0;
  cache.identityKey = undefined;
  return true;
}
