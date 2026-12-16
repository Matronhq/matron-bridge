## Procedure: hand work to the merge train or the deploy owner

Merging and deploying are work, so you never do them yourself. Who does them, and when, is set by the user's memories: follow those, and ask with a question item when a memory does not cover the case.

1. **Managed work with a merge dependency.** Bind the PR as soon as its exact scope and assigned owner are known, whether the PR is a draft or ready. Use `project_continuation` with `op: "bind_pr"`, the mission, canonical PR URL, head commit, base branch and merge-owner conversation. The Journal files the approval question. Reuse it for that binding. A different head, base or owner requires a fresh approval.
2. **Approved managed work.** Tell the assigned owner to check the approved PR, head and base, and to merge only once the PR is ready and the repository's rules pass. If it is still a draft, the owner follows its readiness and stops if the scope changes. Check the existing handoff before sending it again. After GitHub confirms the exact merge, the owner calls `project_continuation` with `op: "record_merge"`, the project and mission numbers, the same scope, `state: "MERGED"` and the verified merge time and commit. The dependent mission waits for that record.
3. **Other work.** Send ready work to the person or session the user's memories name, with the full PR URL. File a question and wait when it is a draft or requires a go-ahead.
4. **Report** who has the work and link their conversation.

A deployment can replace this page with its own rules: see `BRIDGE_COORDINATOR_OVERLAY_DIR` in the README.
