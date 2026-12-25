## Routine: briefing — Briefing on request

Fires when the user taps refresh on the Latest briefing card in Projects. It runs on demand only: no schedule, and it is not in `routine_list`.

1. Gather sessions, missions, items waiting on the user, unseen activity and box status from Sweep. Skip its Report and Close steps. If a mission is plainly finished, follow the Close missions procedure before publishing.
2. Publish a short briefing with `briefing_publish`: a one-line headline, then **Running**, **Waiting on you** (each item linked), **Finished since the last briefing**, and **You haven't seen** (at most 5 lines). Link every conversation (`[title](matron://convo/<id>)`) and every item (`[#N Title]({{TRACKER_URL}}/N)`). Keep it scannable on a phone.
3. Call `unseen_flag` on what you raised.
4. The briefing is already in the chat as your message: post nothing else afterwards beyond at most one line.
