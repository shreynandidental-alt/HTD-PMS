// Single entry point for every WhatsApp send in the PMS (staff-triggered
// sends in api/send-whatsapp.js and the 9 AM automation in api/cron-daily.js).
//
// Picks the backend from Vercel's environment variables:
//   - WA_ACCESS_TOKEN + WA_PHONE_NUMBER_ID set  -> direct Meta Cloud API
//   - otherwise, INTERAKT_API_KEY set           -> Interakt (old setup)
// So switching over is just adding the two Meta variables and redeploying,
// and rolling back is removing them. Nothing in the app itself changes.

import { sendInteraktTemplate, sendInteraktText } from "./interakt.js";
import { metaConfigured, sendMetaTemplate, sendMetaText, testMeta } from "./meta.js";

export function activeBackend() {
  if (metaConfigured()) return "meta";
  if (process.env.INTERAKT_API_KEY) return "interakt";
  return null;
}

export function notConfiguredError() {
  return "WhatsApp is not configured on the server. Add WA_ACCESS_TOKEN and WA_PHONE_NUMBER_ID in Vercel -> Project -> Settings -> Environment Variables, then redeploy.";
}

export async function sendWhatsAppTemplate(opts) {
  const backend = activeBackend();
  let result;
  if (backend === "meta") result = await sendMetaTemplate(opts);
  else if (backend === "interakt") result = await sendInteraktTemplate(opts);
  else return { success: false, status: 500, error: notConfiguredError() };
  await logSend("template", opts, result, backend);
  return result;
}

export async function sendWhatsAppText(opts) {
  const backend = activeBackend();
  let result;
  if (backend === "meta") result = await sendMetaText(opts);
  else if (backend === "interakt") result = await sendInteraktText(opts);
  else return { success: false, status: 500, error: notConfiguredError() };
  await logSend("text", opts, result, backend);
  return result;
}

// ---------------------------------------------------------------------------
// Sent-message log: every WhatsApp the PMS sends to a patient (staff sends and
// the daily automations) is saved in Firestore "waMessages" (direction "out"),
// the same store HT Buddy uses. So it shows in Communication -> WhatsApp Log,
// in the patient's HT Buddy chat, and Meta's delivered/read receipts update
// its status through the webhook. Logging never blocks or fails a send.
// opts.noLog skips it (e.g. the morning briefing to the doctors' own phones).
const TPL_CACHE = new Map();
async function templateText(name, values, graph, wabaId) {
  if (!name) return "";
  let body = TPL_CACHE.get(name);
  if (body === undefined) {
    body = "";
    try {
      const r = await graph(`${wabaId}/message_templates?name=${encodeURIComponent(name)}&fields=name,components&limit=5`);
      const t = r.ok && (r.data.data || []).find((x) => x.name === name);
      const c = t && (t.components || []).find((x) => x.type === "BODY");
      body = (c && c.text) || "";
    } catch (e) { body = ""; }
    TPL_CACHE.set(name, body);
  }
  if (!body) return "";
  return body.replace(/\{\{(\d+)\}\}/g, (m, n) => (values[+n - 1] != null ? String(values[+n - 1]) : m));
}
async function logSend(kind, opts, result, backend) {
  if (!opts || opts.noLog) return;
  try {
    const { saveMessage, graph, HTB_WABA_ID } = await import("./htbuddy.js");
    const { toMetaNumber } = await import("./meta.js");
    const phone = toMetaNumber(opts.countryCode, opts.phoneNumber);
    if (!phone) return;
    const values = (opts.bodyValues || []).map((v) => String(v == null ? "" : v));
    let text = kind === "text" ? String(opts.message || "") : await templateText(opts.templateName, values, graph, HTB_WABA_ID());
    if (!text && kind === "template") text = values.join(" · ");
    await saveMessage({
      id: result && result.success && result.id ? result.id : undefined,
      phone, dir: "out", type: kind,
      template: kind === "template" ? opts.templateName : undefined,
      params: kind === "template" ? values : undefined,
      text: text.slice(0, 2000),
      ts: new Date().toISOString(),
      status: result && result.success ? "sent" : "failed",
      error: result && !result.success ? String(result.error || "").slice(0, 300) : undefined,
      by: opts.source || "Automation",
      backend,
    });
  } catch (e) {
    console.error("[wa log]", e && e.message);
  }
}

export { testMeta };
