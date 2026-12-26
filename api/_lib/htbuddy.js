// HT Buddy - the PMS's WhatsApp chat for 7827913595 (Meta Cloud API, direct).
// Shared helpers for api/wa-webhook.js (Meta -> PMS) and api/wa-inbox.js
// (PMS screen -> Meta). Conversations are stored in Realtime Database (see
// _lib/chatstore.js); if that database does not exist, in Firestore:
//   waThreads/{phone}   one row per patient number: name, last message,
//                       unread count, lastInboundAt (24-hour reply window)
//   waMessages/{wamid}  every message in or out (text, media id, status)
// Env (Vercel): WA_ACCESS_TOKEN (system user token, already set)
//               HTB_PHONE_ID (optional, default 1475794725608484 = 7827913595)
//               HTB_WABA_ID  (optional, default 1413283470522382)
//               WA_APP_SECRET (optional, checks Meta's webhook signature)

import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import * as chat from "./chatstore.js";

export const HTB_PHONE_ID = () => (process.env.HTB_PHONE_ID || "1475794725608484").trim();
export const HTB_WABA_ID = () => (process.env.HTB_WABA_ID || "1413283470522382").trim();
const V = () => (process.env.WA_API_VERSION || "v25.0").trim();

export function db() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT is not set on the server");
    const sa = JSON.parse(raw.trim().replace(/^'|'$/g, ""));
    if (sa.private_key) sa.private_key = sa.private_key.replace(/\\n/g, "\n");
    initializeApp({ credential: cert(sa) });
  }
  return getFirestore();
}
export { FieldValue };

export async function verifyStaff(req) {
  const authz = req.headers.authorization || "";
  const idToken = authz.startsWith("Bearer ") ? authz.slice(7) : "";
  if (!idToken) throw Object.assign(new Error("Please sign in again"), { status: 401 });
  db();
  try {
    const d = await getAuth().verifyIdToken(idToken);
    return { email: String(d.email || "").toLowerCase(), uid: d.uid };
  } catch (e) {
    throw Object.assign(new Error("Session couldn't be verified - sign out and in again"), { status: 401 });
  }
}

export async function graph(path, opts = {}) {
  const tok = (process.env.WA_ACCESS_TOKEN || "").trim();
  const r = await fetch(path.startsWith("http") ? path : `https://graph.facebook.com/${V()}/${path}`, {
    method: opts.method || "GET",
    headers: Object.assign({ Authorization: `Bearer ${tok}` }, opts.body ? { "Content-Type": "application/json" } : {}),
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (opts.raw) return r;
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data };
}

// Indian numbers -> 91XXXXXXXXXX; anything else keeps its digits.
export function normPhone(p) {
  let d = String(p || "").replace(/\D/g, "");
  if (d.length === 10) d = "91" + d;
  if (d.length === 11 && d.startsWith("0")) d = "91" + d.slice(1);
  return d;
}
export const last10 = (p) => String(p || "").replace(/\D/g, "").slice(-10);

// Find a PMS patient for this number (only when a thread is first created).
// Find the patient for a WhatsApp number with indexed lookups (a few
// document reads), never by reading the whole patients collection - that
// full scan on every logged send used up the daily Firestore read quota.
const MATCH_CACHE = new Map();
export async function matchPatient(phone) {
  const want = last10(phone);
  if (want.length !== 10) return null;
  if (MATCH_CACHE.has(want)) return MATCH_CACHE.get(want);
  const forms = [want, "91" + want, "+91" + want, "0" + want, "+91 " + want, "+91-" + want, want.slice(0, 5) + " " + want.slice(5), "+91 " + want.slice(0, 5) + " " + want.slice(5)];
  let hit = null;
  for (const field of ["mobile", "whatsappNumber"]) {
    const snap = await db().collection("patients").where(field, "in", forms).limit(5).get();
    snap.forEach((doc) => { const p = doc.data(); if (!hit && p.status !== "Archived") hit = { id: doc.id, name: p.name || "" }; });
    if (hit) break;
  }
  MATCH_CACHE.set(want, hit);
  return hit;
}

export function previewOf(m) {
  if (m.text) return String(m.text).slice(0, 120);
  if (m.type === "image") return "📷 Photo" + (m.caption ? ": " + m.caption.slice(0, 80) : "");
  if (m.type === "document") return "📄 " + (m.filename || "Document");
  if (m.type === "audio") return "🎤 Voice note";
  if (m.type === "video") return "🎬 Video";
  if (m.type === "sticker") return "Sticker";
  if (m.type === "location") return "📍 Location";
  if (m.type === "template") return "📋 " + (m.template || "Template");
  return m.type || "Message";
}

// Save one message and update its thread.
export async function saveMessage(m) {
  const fs = db();
  const phone = normPhone(m.phone);
  const id = m.id || ("local_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8));
  const doc = Object.assign({}, m, { id, phone, savedAt: new Date().toISOString() });
  Object.keys(doc).forEach((k) => doc[k] === undefined && delete doc[k]);
  if (await chat.ready()) {
    const cur = await chat.thread(phone);
    // The same Meta id can be saved twice (webhook retry): don't count it as new.
    const t = cur || { phone, createdAt: doc.ts, unread: 0 };
    if (!t.patientId && !t.matchTried) {
      try { const p = await findPatient(phone); t.matchTried = true; if (p) { t.patientId = p.id; t.patientName = p.name; } } catch (e) { /* try again on the next message */ }
    }
    rowUpdate(t, doc, m);
    await chat.putMessage(doc, t);
    return doc;
  }
  await fs.collection("waMessages").doc(id).set(doc, { merge: true });

  const tRef = fs.collection("waThreads").doc(phone);
  const tSnap = await tRef.get();
  const t = tSnap.exists ? tSnap.data() : { phone, createdAt: doc.ts, unread: 0 };
  if (!tSnap.exists || (!t.patientId && !t.matchTried)) {
    t.matchTried = true;
    const p = await matchPatient(phone).catch(() => null);
    if (p) { t.patientId = p.id; t.patientName = p.name; }
  }
  rowUpdate(t, doc, m);
  await tRef.set(t, { merge: true });
  return doc;
}
function rowUpdate(t, doc, m) {
  if (m.profileName) t.profileName = m.profileName;
  if (!t.lastAt || doc.ts >= t.lastAt) { t.lastAt = doc.ts; t.lastPreview = previewOf(doc); t.lastDir = doc.dir; }
  if (doc.dir === "in") { t.unread = (t.unread || 0) + 1; t.lastInboundAt = doc.ts; }
  t.phone = doc.phone;
}

// One conversation row / delivery status, wherever chats are stored.
export async function getThread(phone) {
  if (await chat.ready()) return (await chat.thread(phone)) || {};
  const s = await db().collection("waThreads").doc(phone).get(); return s.exists ? s.data() : {};
}
export async function patchThread(phone, patch) {
  if (await chat.ready()) return chat.setThread(phone, patch);
  return db().collection("waThreads").doc(phone).set(patch, { merge: true });
}
export async function setMessageStatus(id, upd) {
  if (await chat.ready()) return chat.setStatus(id, upd);
  const ref = db().collection("waMessages").doc(id);
  if ((await ref.get()).exists) await ref.set(upd, { merge: true });
}

// Patient names + numbers: one Firestore read of the patients a day at most,
// kept in the chat database, so search works when Firestore's quota is used up.
export async function patientsIndex(maxAgeMs = 864e5) {
  const has = await chat.ready();
  const c = has ? await chat.rt.get("wa/p") : null;
  if (c && Date.now() - c.at < maxAgeMs) return c.list || [];
  try {
    const snap = await db().collection("patients").select("name", "mobile", "whatsappNumber", "code", "status").get();
    const list = []; snap.forEach((d) => { const p = d.data(); if (p.status !== "Archived" && (p.whatsappNumber || p.mobile)) list.push({ id: d.id, n: p.name || "", m: String(p.whatsappNumber || p.mobile), c: p.code || "" }); });
    if (has) await chat.rt.put("wa/p", { at: Date.now(), list });
    return list;
  } catch (e) { if (c) return c.list || []; throw e; }
}
async function findPatient(phone) {
  const c = await chat.rt.get("wa/p");
  const p = c && (c.list || []).find((x) => last10(x.m) === last10(phone));
  if (p) return { id: p.id, name: p.n };
  return matchPatient(phone);
}

// ---------------------------------------------------------------------------
// Staff alerts: when a patient messages 7827913595, WhatsApp the doctor/staff
// numbers saved in HT Buddy > Alerts (Firestore htbConfig/alerts), using the
// approved "staff_alert" template:
//   {{1}} patient  {{2}} details (their message)  {{3}} link to the chat.
// Only for a new chat, or when the patient writes again after `gapHours`
// (default 3) of silence - not for every line of one conversation.
export async function getAlertConfig() {
  const has = await chat.ready();
  let c = has ? await chat.rt.get("wa/cfg/alerts") : null;
  if (!c) {
    const snap = await db().collection("htbConfig").doc("alerts").get();
    c = snap.exists ? snap.data() : {};
    if (has && snap.exists) await chat.rt.put("wa/cfg/alerts", c);
  }
  return {
    on: c.on !== false && !!(c.numbers && c.numbers.length),
    numbers: Array.isArray(c.numbers) ? c.numbers : [],
    gapHours: Number(c.gapHours) > 0 ? Number(c.gapHours) : 3,
    template: c.template || "staff_alert",
    raw: c,
  };
}

export async function setAlertConfig(patch) {
  const has = await chat.ready();
  if (has) { await getAlertConfig(); await chat.rt.patch("wa/cfg/alerts", patch); }
  try { await db().collection("htbConfig").doc("alerts").set(patch, { merge: true }); } catch (e) { if (!has) throw e; }
}

const oneLine = (s, n) => String(s || "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, n) || "-";

export async function sendStaffAlert(to, patientLabel, details, phone, template) {
  return sendStaffAlertLink(to, patientLabel, details, "https://htd-pms.vercel.app/?htb=" + normPhone(phone), template);
}
// Same alert with any link as {{3}} (Neo AI: plan accepted, morning briefing).
export async function sendStaffAlertLink(to, patientLabel, details, link, template) {
  const r = await graph(`${HTB_PHONE_ID()}/messages`, {
    method: "POST",
    body: {
      messaging_product: "whatsapp", recipient_type: "individual", to: normPhone(to), type: "template",
      template: {
        name: template || "staff_alert", language: { code: "en" },
        components: [{ type: "body", parameters: [
          { type: "text", text: oneLine(patientLabel, 120) },
          { type: "text", text: oneLine(details, 300) },
          { type: "text", text: link },
        ] }],
      },
    },
  });
  if (!r.ok) {
    const e = r.data.error || {};
    throw new Error((e.message || "Alert send failed") + (e.error_data && e.error_data.details ? " - " + e.error_data.details : ""));
  }
  return r.data.messages && r.data.messages[0] && r.data.messages[0].id;
}

// Called by the webhook after an incoming message is saved.
// prevInboundAt = the thread's lastInboundAt BEFORE this message.
export async function maybeAlertStaff(msg, prevInboundAt) {
  try {
    const cfg = await getAlertConfig();
    if (!cfg.on) return;
    const from = normPhone(msg.phone);
    if (cfg.numbers.some((n) => normPhone(n) === from)) return; // the doctor replying to the alert itself
    const gapMs = cfg.gapHours * 3600 * 1000;
    if (prevInboundAt && new Date(msg.ts || Date.now()) - new Date(prevInboundAt) < gapMs) return;
    const t = await getThread(from);
    const who = (t.patientName || t.profileName || msg.profileName || "New contact") + " (+" + from + ")" + (t.patientId ? "" : " - not yet linked to a patient");
    const details = previewOf(msg);
    for (const n of cfg.numbers) {
      try { await sendStaffAlert(n, who, details, from, cfg.template); }
      catch (e) { console.error("[htb alert]", n, e.message); await setAlertConfig({ lastError: e.message, lastErrorAt: new Date().toISOString() }); }
    }
    await patchThread(from, { lastAlertAt: new Date().toISOString() });
  } catch (e) {
    console.error("[htb alert]", e.message);
  }
}

// Every number saved in HT Buddy > Alerts gets this alert (Neo AI events).
export async function alertAllStaff(label, details, link) {
  const cfg = await getAlertConfig();
  if (!cfg.on) return 0;
  let n = 0;
  for (const to of cfg.numbers) { try { await sendStaffAlertLink(to, label, details, link, cfg.template); n++; } catch (e) { console.error("[neo alert]", e.message); } }
  return n;
}

// ---------------------------------------------------------------------------
// Neo AI morning briefing: a short summary of the day, sent at 9 AM (daily
// job) to the numbers in HT Buddy > Alerts. Settings: htbConfig/briefing.
// Uses the "daily_briefing" template if Meta has approved it, else the
// already-approved "staff_alert" template.
const IST_KEY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
const istKey = (d) => IST_KEY.format(d);
const t12 = (hm) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(hm || "")); if (!m) return ""; let h = +m[1]; const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12; return h + ":" + m[2] + " " + ap; };
const rs = (n) => "Rs " + Math.round(Number(n) || 0).toLocaleString("en-IN");

export async function buildBriefing(fs) {
  const now = new Date();
  const today = istKey(now), yday = istKey(new Date(now.getTime() - 86400000));
  const label = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" }).format(now);
  const parts = [];
  const apSnap = await fs.collection("appointments").where("date", "==", today).get();
  const appts = apSnap.docs.map((d) => d.data()).filter((a) => !["Cancelled", "Rescheduled", "Reserved", "NoShow"].includes(a.status));
  if (appts.length) {
    appts.sort((a, b) => String(a.startTime || "").localeCompare(String(b.startTime || "")));
    const byDoc = {}; appts.forEach((a) => { const k = a.doctor || "Unassigned"; byDoc[k] = (byDoc[k] || 0) + 1; });
    parts.push(appts.length + " appointment" + (appts.length === 1 ? "" : "s") + " today, first at " + t12(appts[0].startTime) + " (" + Object.entries(byDoc).sort((a, b) => b[1] - a[1]).map(([k, v]) => "Dr. " + String(k).replace(/^Dr\.?\s*/i, "").split(" ")[0] + " " + v).join(", ") + ")");
  } else parts.push("No appointments booked for today yet");
  try {
    const labs = (await fs.collection("labCases").get()).docs.map((d) => d.data());
    const due = labs.filter((l) => l.patientPromisedDate && l.patientPromisedDate <= today && !/deliver/i.test(String(l.status || "")) && !l.archivedFromReadyTab);
    if (due.length) parts.push(due.length + " lab case" + (due.length === 1 ? "" : "s") + " due or overdue for patients");
  } catch (e) {}
  try {
    const md = today.slice(5);
    const pts = (await fs.collection("patients").select("dob", "status").get()).docs.map((d) => d.data());
    const b = pts.filter((p) => p.status !== "Archived" && p.dob && String(p.dob).slice(5, 10) === md).length;
    if (b) parts.push(b + " patient birthday" + (b === 1 ? "" : "s"));
  } catch (e) {}
  try {
    const pay = (await fs.collection("payments").where("date", ">=", yday).where("date", "<", today).get()).docs.map((d) => d.data());
    const sum = pay.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    parts.push("Yesterday's receipts " + rs(sum) + " from " + pay.length + " payment" + (pay.length === 1 ? "" : "s"));
  } catch (e) {}
  try {
    const acc = (await fs.collection("publicTreatmentPlans").where("neoAcceptedAt", ">=", yday).get()).docs.map((d) => d.data());
    if (acc.length) parts.push(acc.length + " treatment plan" + (acc.length === 1 ? "" : "s") + " accepted online - call to book");
  } catch (e) {}
  return { label, text: parts.join(". ") + ".", link: "https://htd-pms.vercel.app/?neo=briefing" };
}

export async function getBriefingConfig() {
  const has = await chat.ready();
  let c;
  try {
    const snap = await db().collection("htbConfig").doc("briefing").get();
    c = snap.exists ? snap.data() : {};
    if (has) await chat.rt.put("wa/cfg/briefing", { on: c.on !== false, template: c.template || null });
  } catch (e) { if (!has) throw e; c = (await chat.rt.get("wa/cfg/briefing")) || {}; }
  return { on: c.on !== false, template: c.template || "daily_briefing", raw: c };
}

// Sends one briefing to every alert number. sendFn(to, templateName, [values]) -> {success, error}
export async function sendBriefing(b, sendFn) {
  const alerts = await getAlertConfig();
  const cfg = await getBriefingConfig();
  if (!alerts.numbers.length) return { sent: 0, error: "No numbers in HT Buddy > Alerts" };
  let sent = 0, lastErr = "";
  for (const to of alerts.numbers) {
    let r = await sendFn(to, cfg.template, [b.label, oneLine(b.text, 900), b.link]);
    if (!r || !r.success) r = await sendFn(to, "staff_alert", ["Morning briefing - " + b.label, oneLine(b.text, 900), b.link]);
    if (r && r.success) sent++; else lastErr = (r && r.error) || "send failed";
  }
  return { sent, error: lastErr };
}

// HT Buddy's own sender, for the PMS's "Send to my WhatsApp now" button.
export async function graphTemplateSend(to, name, values) {
  const r = await graph(`${HTB_PHONE_ID()}/messages`, { method: "POST", body: {
    messaging_product: "whatsapp", recipient_type: "individual", to: normPhone(to), type: "template",
    template: { name, language: { code: "en" }, components: [{ type: "body", parameters: values.map((v) => ({ type: "text", text: oneLine(v, 900) })) }] } } });
  return r.ok ? { success: true } : { success: false, error: (r.data.error && r.data.error.message) || "HTTP " + r.status };
}
