# WhatsApp sending — which number the PMS uses

The PMS picks the WhatsApp backend from Vercel environment variables
(see api/_lib/whatsapp.js):

- **Meta Cloud API, 78279 13595** — used when both `WA_ACCESS_TOKEN` and
  `WA_PHONE_NUMBER_ID` are set. `WA_PHONE_NUMBER_ID` = 1475794725608484
  (added 16 Dec 2026). Billed by Meta from the prepaid balance of the
  "Healing Touch Dental" WhatsApp account (business 104051772368715,
  account 1413283470522382) — top it up in Meta Billing & payments.
- **Interakt, 78271 68138** — used when `WA_PHONE_NUMBER_ID` is removed and
  `INTERAKT_API_KEY` is set.

To switch back to Interakt: delete `WA_PHONE_NUMBER_ID` in Vercel and redeploy.

All PMS templates exist and are approved on 78279 13595 (the four missing ones
were copied from Interakt's account on 14 Dec 2026 with Meta's template
migration, via /api/wa-admin action "migrate_templates").

Settings > WhatsApp > Test Connection (/api/test-whatsapp, routed to
/api/send-whatsapp?__test=1 in vercel.json) shows which backend is active.
