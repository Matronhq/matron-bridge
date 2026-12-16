import { z } from 'zod';

const num = z.number().int().positive();
const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const title = z.string().trim().min(1).max(200);
const body = z.string().max(32768).optional();

export const projectIntakeArgs = {
  source_seq: num.optional().describe("The source user's Journal message sequence. Omit when the current turn has one user message."),
  project: z.union([num, z.object({ title, body })]).describe('An existing project number, or the title and description of a new goal'),
  outcomes: z.array(z.object({
    key,
    title,
    name: z.string().trim().min(1).max(40).optional(),
    body,
    checks: z.array(z.object({ key, title, body })).max(24).optional(),
    depends_on: z.array(z.object({
      outcome: key,
      gate: z.enum(['task_done', 'pr_merged']),
      check: key.optional(),
    })).max(24).optional(),
  })).min(1).max(24).describe('All known outcomes, their acceptance checks, and prerequisites on other outcomes by key'),
};

const prSubject = {
  mission: num,
  pr: z.string().min(1).max(200),
  head: commit,
  base: z.string().min(1).max(200),
};
const mergeEvidence = {
  state: z.literal('MERGED'),
  merged_at: z.iso.datetime(),
  merge_commit: commit,
};
const ack = { generation: num, capacity_wait: z.boolean().optional() };
const owner = { merge_owner_convo_id: z.string().min(1).max(200) };
const launches = z.array(z.object({
  mission: num,
  target_device_id: num,
  workdir: z.string().min(1).max(1024),
  task: z.string().min(1).max(2000),
  topic: z.string().max(200).optional(),
  agent: z.enum(['claude', 'codex']).optional(),
  model: z.string().max(64).optional(),
  effort: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
  link: z.boolean().optional(),
})).min(1).max(24).describe('Exact managed worker launches to show the user, one per mission and target device pair');

export const projectContinuationArgs = {
  num: num.describe('The project number'),
  op: z.enum(['ack', 'bind_pr', 'record_merge', 'propose_launches']),
  generation: ack.generation.optional(),
  capacity_wait: ack.capacity_wait.describe('Defer this generation when ready work has no suitable capacity'),
  mission: prSubject.mission.optional().describe('The upstream mission number for bind_pr or record_merge'),
  pr: prSubject.pr.optional().describe('The exact canonical GitHub pull request URL'),
  head: prSubject.head.optional().describe('The exact PR head commit'),
  base: prSubject.base.optional().describe('The exact PR base branch'),
  merge_owner_convo_id: owner.merge_owner_convo_id.optional().describe('The assigned merge owner conversation for bind_pr'),
  state: mergeEvidence.state.optional(),
  merged_at: mergeEvidence.merged_at.optional(),
  merge_commit: mergeEvidence.merge_commit.optional(),
  launches: launches.optional(),
};

export const projectIntakeSchema = z.object(projectIntakeArgs);
export const projectContinuationSchema = z.discriminatedUnion('op', [
  z.object({ num, op: z.literal('ack'), ...ack }),
  z.object({ num, op: z.literal('bind_pr'), ...prSubject, ...owner }),
  z.object({ num, op: z.literal('record_merge'), ...prSubject, ...mergeEvidence }),
  z.object({ num, op: z.literal('propose_launches'), launches }),
]);
