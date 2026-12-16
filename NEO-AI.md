# Neo AI — AI command center (Dec 2026)

Files
- `neo.js` — all 10 tools (readable source; split copies in `neo-src/` are not deployed). Loaded by index.html with `defer`; ES2017 only (old iPads).
- `neo.css` — the green/black "Neo" look + Neo AI component styles. Body class `neo` (switch: Neo AI page → Look: Classic; stored in localStorage `htdClassicUI`).
- `explain.html` — patient-facing treatment explainer (`/explain.html?t=<publicTreatmentPlans token>`).

Server (no new functions — Vercel Hobby limit is 12)
- `api/ai.js` tasks: `neo_command`, `neo_scribe`, `neo_briefing`, `neo_xray` (vision: Claude if set up, else Cloudflare `@cf/meta/llama-3.2-11b-vision-instruct`, override with env `CF_VISION_MODEL`).
- `api/consent.js` `kind: "plan_event"` — view counter + Accept on explain.html; Accept alerts the numbers in HT Buddy → Alerts.
- `api/wa-inbox.js` `briefing_get / briefing_save / briefing_send`.
- `api/cron-daily.js` — 9 AM IST morning briefing to the alert numbers (once a day, `htbConfig/briefing.lastCronDate`).
- `api/wa-admin.js` `create_briefing_template` — submits `daily_briefing`; until approved the `staff_alert` template is used.

Data written
- `settings.neo` (radarDone, recallValue, chairs, kits, explainers), `htbConfig/briefing`, fields `neo*` on `publicTreatmentPlans/<token>`, `appointments.neoConfirmSentAt`, new `examinations` from the scribe.
