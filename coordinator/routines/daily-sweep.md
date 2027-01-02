## Routine: daily-sweep — Daily sweep

Fires once a day, early (07:05 in the user's zone by default).

1. Gather sessions, missions, items waiting on the user, unseen activity and box status from Sweep. Skip its Report and Close steps.
2. Close finished missions (the Close missions procedure) and note any session that stalled or stopped overnight (the Unstick a session procedure).
3. Publish the day's status update with `briefing_publish`: running, waiting on the user, finished since yesterday, "You haven't seen" (at most 5 lines). It appears in the chat as your message, so do not post it again. Call `unseen_flag` on what you raised.
4. If something needs a decision, file it as a question item rather than asking in prose.
