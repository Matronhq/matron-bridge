// "You could open secrets with Face ID": one tracker notice when a secret
// had to go out as a plain browser link.
//
// With MATRON_SENSITIVE_FACE_ID=1, share_sensitive_data asks whether the
// account has an approval key (lib/sensitive-view.js `required()`). When it
// has none, the value goes out as a one-time viewer link, as it always did.
// The person may not know a key would make the app ask for Face ID or Touch
// ID before showing it, so the bridge also files one notice saying so.
//
// Contract with the Matron apps: an OPEN notice filed by an agent with the
// label `approval-key-setup` (APPROVAL_KEY_SETUP_LABEL) shows a "Set Up
// Approval Key" button that opens the app's approval-key setup. Keep the
// label stable; the apps match it exactly. Agents cannot set it on items of
// their own (lib/reserved-labels.js).
//
// The notice is private: it names the secret and says the account has no
// key, so it must never reach anyone the conversation's mission is shared
// with.
//
// At most one such notice per box per account every NOTICE_INTERVAL_MS. The
// time of the last one is kept in a small JSON file on the box, keyed by
// account, so restarts do not file it again, and in memory too, so a file
// that cannot be written still holds the limit for this run. Until the
// account's name is known nothing is filed: the limit could not be keyed.
// Each attempt carries an Idempotency-Key built from the account and the
// time of the last notice filed, so a retry after a lost response (status 0
// once the journal had stored it) replays that one notice instead of filing
// a second; the journal keeps keys per device, so it is per box as well.
// Nothing here ever throws or rejects: the share that triggered it has
// already succeeded and must not care whether the notice landed.
import realFs from 'node:fs';
import { atomicWriteFileSync } from './atomic-write.js';

export const APPROVAL_KEY_SETUP_LABEL = 'approval-key-setup';
export const NOTICE_TITLE = 'A secret reached you as a browser link';
export const NOTICE_INTERVAL_MS = 7 * 24 * 60 * 60_000;
const LABEL_MAX = 80;

// The agent's label, on one line and short enough to read in a list.
export function clipLabel(label) {
  const s = String(label ?? '').replace(/\s+/g, ' ').trim();
  return s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s;
}

export function noticeBody(label) {
  return `This box shared "${clipLabel(label)}" as a plain one-time link, because your account has no approval key. With a key, secrets open in the Matron app only after Face ID or Touch ID. Set one up in Settings ▸ Approval keys.`;
}

export function createApprovalKeyNotice({
  // lib/items-client.js, or null when there is no journal.
  client,
  // Where the last-filed times live: { [account]: ms }.
  file,
  // The account's name, a string or a function returning one.
  account,
  now = Date.now,
  fs = realFs,
  log = () => {},
} = {}) {
  const inFlight = new Set();
  const filedAt = new Map(); // account -> ms, for when the file cannot be written
  const accountName = () => {
    try { return String((typeof account === 'function' ? account() : account) || ''); } catch { return ''; }
  };

  function readState() {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  }

  function record(name, at) {
    try {
      atomicWriteFileSync(file, JSON.stringify({ ...readState(), [name]: at }, null, 2) + '\n', { fs });
    } catch (e) {
      log(`approval-key notice: could not save when it was filed: ${e?.message ?? e}`);
    }
  }

  return {
    // Call after a plain-link share succeeded because the account has no
    // approval key. Resolves to true when a notice was filed.
    async maybeFile({ convoId, label }) {
      try {
        if (!client || !convoId) return false;
        const name = accountName();
        if (!name || inFlight.has(name)) return false;
        const stored = Number(readState()[name]);
        const last = Math.max(Number.isFinite(stored) ? stored : 0, filedAt.get(name) ?? 0);
        if (last > 0 && now() - last < NOTICE_INTERVAL_MS) return false;
        inFlight.add(name);
        try {
          const res = await client.create({
            kind: 'notice',
            title: NOTICE_TITLE,
            body: noticeBody(label),
            labels: [APPROVAL_KEY_SETUP_LABEL],
            convo_id: convoId,
            private: true,
          }, { idemKey: `${APPROVAL_KEY_SETUP_LABEL}:${name}:${last}` });
          if (res?.status === 200 || res?.status === 201) {
            filedAt.set(name, now());
            record(name, now());
            log(`approval-key notice filed (item #${res?.data?.item?.num ?? '?'})`);
            return true;
          }
          log(`approval-key notice not filed (HTTP ${res?.status ?? '?'})`);
          return false;
        } finally {
          inFlight.delete(name);
        }
      } catch (e) {
        log(`approval-key notice not filed: ${e?.message ?? e}`);
        return false;
      }
    },
  };
}
