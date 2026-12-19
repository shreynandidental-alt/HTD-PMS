// PMS -> HT Buddy (WhatsApp 7827913595). Signed-in clinic staff only.
// POST JSON {action, ...}:
//   threads                         latest 150 conversations
//   messages   {phone}              one conversation (last 300 messages)
//   read       {phone}              mark conversation read
//   send_text  {phone, text}        free text (only inside the 24-hour window)
//   send_template {phone, name, params[], language}
//   templates                       approved templates with their body text
//   media      {mediaId}            a photo/document as a data: URL (<= 4 MB)
//   status                          is the inbox receiving? (last webhook)
//   alert_get / alert_save {numbers[], on, gapHours} / alert_test
//                                   WhatsApp alerts to the doctor for new chats

import { templatePayload } from "./_lib/meta.js";
import { HTB_PHONE_ID, HTB_WABA_ID, db, graph, normPhone, saveMessage, verifyStaff, getAlertConfig, sendStaffAlert, buildBriefing, getBriefingConfig, sendBriefing, graphTemplateSend } from "./_lib/htbuddy.js";

const DAY = 24 * 60 * 60 * 1000;

async function sendToMeta(phone, payload) {
  const r = await graph(`${HTB_PHONE_ID()}/messages`, { method: "POST", body: Object.assign({ messaging_product: "whatsapp", recipient_type: "individual", to: phone }, payload) });
  if (!r.ok) {
    const e = r.data.error || {};
    const detail = e.error_data && e.error_data.details ? " - " + e.error_data.details : "";
    let msg = (e.message || "WhatsApp send failed") + detail;
    if (e.code === 131047) msg = "More than 24 hours since this patient's last message - send a template instead.";
    throw Object.assign(new Error(msg), { status: 400, code: e.code });
  }
  return r.data.messages && r.data.messages[0] && r.data.messages[0].id;
}

function countParams(text) {
  const m = String(text || "").match(/\{\{\s*(\d+)\s*\}\}/g) || [];
  return m.reduce((mx, x) => Math.max(mx, Number(x.replace(/\D/g, ""))), 0);
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!process.env.WA_ACCESS_TOKEN) return res.status(503).json({ error: "WA_ACCESS_TOKEN is not set in Vercel" });
  let who;
  try { who = await verifyStaff(req); } catch (e) { return res.status(e.status || 401).json({ error: e.message }); }

  const b = req.body || {};
  const fs = db();
  try {
    switch (b.action) {
      case "threads": {
        // With "since", return only chats that changed after that time: a
        // refresh with no new messages costs 1 read instead of ~150.
        const since = typeof b.since === "string" && b.since ? b.since : "";
        const q = since
          ? fs.collection("waThreads").where("lastAt", ">", since).orderBy("lastAt", "desc").limit(150)
          : fs.collection("waThreads").orderBy("lastAt", "desc").limit(150);
        const snap = await q.get();
        const threads = []; snap.forEach((d) => threads.push(d.data()));
        return res.json({ threads, delta: !!since, phone: "7827913595" });
      }
      case "messages": {
        const phone = normPhone(b.phone);
        // Nothing new in this chat since the caller's copy: answer from the
        // chat summary alone (1 read) instead of re-reading every message.
        if (typeof b.since === "string" && b.since) {
          const t0 = await fs.collection("waThreads").doc(phone).get();
          const td = t0.exists ? t0.data() : null;
          if (td && td.lastAt && String(td.lastAt) <= b.since) return res.json({ unchanged: true, thread: td });
        }
        const snap = await fs.collection("waMessages").where("phone", "==", phone).get();
        const msgs = []; snap.forEach((d) => msgs.push(d.data()));
        msgs.sort((x, y) => String(x.ts).localeCompare(String(y.ts)));
        const t = await fs.collection("waThreads").doc(phone).get();
        return res.json({ messages: msgs.slice(-300), thread: t.exists ? t.data() : { phone } });
      }
      case "sent_log": {
        // Every WhatsApp sent to patients (PMS sends, automations, HT Buddy),
        // newest first, for Communication -> WhatsApp Log.
        const days = Math.min(Math.max(Number(b.days) || 7, 1), 366);
        const since = new Date(Date.now() - days * DAY).toISOString();
        const snap = await fs.collection("waMessages").where("ts", ">=", since).get();
        const out = []; snap.forEach((d) => { const m = d.data(); if (m.dir === "out") out.push(m); });
        out.sort((x, y) => String(y.ts).localeCompare(String(x.ts)));
        // Names: read only the threads of the numbers in this list (one read
        // each), not the whole collection, to stay inside the Firestore quota.
        const phones = Array.from(new Set(out.slice(0, 3000).map((m) => m.phone).filter(Boolean)));
        const names = {};
        for (let i = 0; i < phones.length; i += 100) {
          const docs = await fs.getAll(...phones.slice(i, i + 100).map((p) => fs.collection("waThreads").doc(p)));
          docs.forEach((d) => { if (d.exists) { const t = d.data(); names[d.id] = { patientId: t.patientId || "", name: t.patientName || t.profileName || "" }; } });
        }
        return res.json({ days, messages: out.slice(0, 3000).map((m) => Object.assign({}, m, names[m.phone] ? { patientId: m.patientId || names[m.phone].patientId, patientName: names[m.phone].name } : {})) });
      }
      case "read": {
        const phone = normPhone(b.phone);
        await fs.collection("waThreads").doc(phone).set({ unread: 0 }, { merge: true });
        return res.json({ ok: true });
      }
      case "send_text": {
        const phone = normPhone(b.phone);
        const text = String(b.text || "").trim();
        if (!phone || !text) return res.status(400).json({ error: "Phone and message are required" });
        if (text.length > 4096) return res.status(400).json({ error: "Message is too long (max 4096 characters)" });
        const t = await fs.collection("waThreads").doc(phone).get();
        const lastIn = t.exists && t.data().lastInboundAt ? new Date(t.data().lastInboundAt).getTime() : 0;
        if (!lastIn || Date.now() - lastIn > DAY) return res.status(400).json({ error: "More than 24 hours since this patient's last message - send a template instead.", needTemplate: true });
        const id = await sendToMeta(phone, { type: "text", text: { preview_url: true, body: text } });
        const m = await saveMessage({ id, phone, dir: "out", type: "text", text, ts: new Date().toISOString(), status: "sent", by: who.email });
        return res.json({ ok: true, message: m });
      }
      case "send_template": {
        const phone = normPhone(b.phone);
        if (!phone || !b.name) return res.status(400).json({ error: "Phone and template are required" });
        const params = (b.params || []).map((x) => { const s = String(x == null ? "" : x).replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim(); return { type: "text", text: s || "-" }; });
        const payload = { type: "template", template: await templatePayload(b.name, b.language || "en", params.map((p) => p.text), b.headerValues, b.buttonValues) };
        const id = await sendToMeta(phone, payload);
        const m = await saveMessage({ id, phone, dir: "out", type: "template", template: b.name, text: b.preview || "", ts: new Date().toISOString(), status: "sent", by: who.email, profileName: b.profileName || undefined });
        return res.json({ ok: true, message: m });
      }
      case "templates": {
        const out = [];
        let next = `${HTB_WABA_ID()}/message_templates?fields=name,status,category,language,components&limit=100`;
        for (let i = 0; i < 5 && next; i++) {
          const r = await graph(next);
          if (!r.ok) return res.status(400).json({ error: (r.data.error && r.data.error.message) || "Couldn't load templates" });
          (r.data.data || []).forEach((t) => {
            if (b.all) { out.push({ name: t.name, status: t.status, category: t.category, language: t.language, components: t.components || [] }); return; } // full list incl. buttons/headers (template check)
            if (t.status !== "APPROVED") return;
            const body = (t.components || []).find((c) => c.type === "BODY") || {};
            const head = (t.components || []).find((c) => c.type === "HEADER") || {};
            if (head.format && head.format !== "TEXT") return; // media-header templates need a file; not offered here
            if (countParams(head.text)) return;
            out.push({ name: t.name, category: t.category, language: t.language, body: body.text || "", params: countParams(body.text) });
          });
          next = r.data.paging && r.data.paging.next ? r.data.paging.next : null;
        }
        out.sort((a, b2) => a.name.localeCompare(b2.name));
        return res.json({ templates: out });
      }
      case "media": {
        if (!/^\d+$/.test(String(b.mediaId || ""))) return res.status(400).json({ error: "Bad media id" });
        const info = await graph(String(b.mediaId));
        if (!info.ok || !info.data.url) return res.status(404).json({ error: "Media not available (WhatsApp keeps it for 30 days)" });
        if (info.data.file_size && info.data.file_size > 4 * 1024 * 1024) return res.status(413).json({ error: "File is larger than 4 MB" });
        const r = await graph(info.data.url, { raw: true });
        const buf = Buffer.from(await r.arrayBuffer());
        return res.json({ dataUrl: `data:${info.data.mime_type || "application/octet-stream"};base64,${buf.toString("base64")}`, mime: info.data.mime_type });
      }
      case "alert_get": {
        const c = await getAlertConfig();
        return res.json({ numbers: c.numbers, on: c.raw.on !== false, gapHours: c.gapHours, lastError: c.raw.lastError || "", lastErrorAt: c.raw.lastErrorAt || "", updatedBy: c.raw.updatedBy || "" });
      }
      case "alert_save": {
        const numbers = (Array.isArray(b.numbers) ? b.numbers : String(b.numbers || "").split(/[,\s]+/))
          .map((n) => normPhone(n)).filter((n) => n.length >= 11 && n.length <= 15).slice(0, 5);
        const gap = Math.min(48, Math.max(0.25, Number(b.gapHours) || 3));
        await fs.collection("htbConfig").doc("alerts").set({ numbers, on: b.on !== false, gapHours: gap, updatedBy: who.email, updatedAt: new Date().toISOString(), lastError: "" }, { merge: true });
        return res.json({ ok: true, numbers, gapHours: gap });
      }
      case "alert_test": {
        const c = await getAlertConfig();
        if (!c.numbers.length) throw Object.assign(new Error("Add your WhatsApp number first"), { status: 400 });
        const ids = [];
        for (const n of c.numbers) ids.push(await sendStaffAlert(n, "Test alert", "This is how HT Buddy will tell you about new patient chats.", c.numbers[0], c.template));
        return res.json({ ok: true, sent: ids.length });
      }
      case "briefing_get": {
        const c = await getBriefingConfig();
        const b = await buildBriefing(fs);
        return res.json({ on: c.on, template: c.template, lastSentAt: c.raw.lastSentAt || "", preview: b });
      }
      case "briefing_save": {
        await fs.collection("htbConfig").doc("briefing").set({ on: b.on !== false, updatedBy: who.email, updatedAt: new Date().toISOString() }, { merge: true });
        return res.json({ ok: true });
      }
      case "briefing_send": {
        const brief = await buildBriefing(fs);
        if (b.text) brief.text = String(b.text).slice(0, 900);
        const r = await sendBriefing(brief, graphTemplateSend);
        if (!r.sent) throw Object.assign(new Error(r.error || "Couldn't send the briefing"), { status: 400 });
        await fs.collection("htbConfig").doc("briefing").set({ lastSentAt: new Date().toISOString() }, { merge: true });
        return res.json({ ok: true, sent: r.sent });
      }
      case "status": {
        const snap = await fs.collection("waThreads").orderBy("lastAt", "desc").limit(30).get();
        let lastIn = null; snap.forEach((d) => { const x = d.data().lastInboundAt; if (x && (!lastIn || x > lastIn)) lastIn = x; });
        return res.json({ lastInbound: lastIn, phoneId: HTB_PHONE_ID() });
      }
      default:
        return res.status(400).json({ error: "Unknown action" });
    }
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message || String(e), needTemplate: e.code === 131047 });
  }
}
