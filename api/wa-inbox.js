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
//   patients_index                  names + numbers for the chat app's search
//   find_patient {q}                look up one patient by name start / number
// POST raw file (Content-Type application/octet-stream) = send a photo or
//   document; details in X-File (URI-encoded JSON {phone,name,mime,caption,
//   patientName}). Inside the 24-hour window it goes as a real attachment;
//   outside it the file is saved and sent as a link on "document_message".
// GET ?f=<token>                    the saved file (public, unguessable link;
//                                   vercel.json maps /f/<token>/<name> here)
//   alert_get / alert_save {numbers[], on, gapHours} / alert_test
//                                   WhatsApp alerts to the doctor for new chats

import crypto from "node:crypto";
import { templatePayload } from "./_lib/meta.js";
import * as chat from "./_lib/chatstore.js";
import * as mirror from "./_lib/mirror.js";
import { getThread, patchThread, patientsIndex, setAlertConfig, previewOf, HTB_PHONE_ID, HTB_WABA_ID, db, graph, normPhone, saveMessage, verifyStaff, getAlertConfig, sendStaffAlert, buildBriefing, getBriefingConfig, sendBriefing, graphTemplateSend } from "./_lib/htbuddy.js";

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

// What WhatsApp accepts as an attachment, by type.
const FILE_KINDS = {
  "image/jpeg": "image", "image/png": "image", "video/mp4": "video",
  "application/pdf": "document", "text/plain": "document",
  "application/msword": "document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "document",
  "application/vnd.ms-excel": "document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "document",
  "application/vnd.ms-powerpoint": "document", "application/vnd.openxmlformats-officedocument.presentationml.presentation": "document",
};
const MAX_FILE = 4.3 * 1024 * 1024; // Vercel's request limit is 4.5 MB
const CHUNK = 900 * 1024;           // Firestore documents hold up to 1 MB
const SITE = "https://htd-pms.vercel.app";
const safeName = (n) => String(n || "file").replace(/[^\w.\- ]+/g, "").replace(/\s+/g, " ").trim().slice(-80) || "file";

async function storeFile(fs, buf, info) {
  const token = crypto.randomBytes(18).toString("base64url");
  const link = `${SITE}/f/${token}/${encodeURIComponent(info.name.replace(/ /g, "_"))}`;
  if (await chat.ready()) {
    await chat.rt.put("waf/" + token, { name: info.name, mime: info.mime, size: buf.length, phone: info.phone, by: info.by, createdAt: new Date().toISOString(), data: buf.toString("base64") });
    return link;
  }
  const parts = Math.ceil(buf.length / CHUNK);
  const ref = fs.collection("waFiles").doc(token);
  for (let i = 0; i < parts; i++) await ref.collection("parts").doc(String(i)).set({ d: buf.subarray(i * CHUNK, (i + 1) * CHUNK) });
  await ref.set({ name: info.name, mime: info.mime, size: buf.length, parts, phone: info.phone, by: info.by, createdAt: new Date().toISOString() });
  return link;
}
async function serveFile(req, res) {
  const token = String((req.query && req.query.f) || "");
  if (!/^[\w-]{24}$/.test(token)) return res.status(404).send("This link isn't valid. Please contact Healing Touch Dental.");
  let f = (await chat.ready()) ? await chat.rt.get("waf/" + token) : null, data;
  if (f) data = Buffer.from(f.data, "base64");
  else {
    const ref = db().collection("waFiles").doc(token), snap = await ref.get(), bufs = [];
    if (!snap.exists) return res.status(404).send("We couldn't find this file. Please contact Healing Touch Dental.");
    f = snap.data();
    for (let i = 0; i < f.parts; i++) { const p = await ref.collection("parts").doc(String(i)).get(); bufs.push(Buffer.from(p.data().d)); }
    data = Buffer.concat(bufs);
  }
  const inline = f.mime === "application/pdf" || /^image\//.test(f.mime) || f.mime === "video/mp4";
  res.setHeader("Content-Type", FILE_KINDS[f.mime] ? f.mime : "application/octet-stream");
  res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${safeName(f.name)}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  return res.status(200).send(data);
}
async function sendFile(req, res, who) {
  const buf = Buffer.isBuffer(req.body) ? req.body : null;
  if (!buf || !buf.length) return res.status(400).json({ error: "The file is empty" });
  if (buf.length > MAX_FILE) return res.status(413).json({ error: "File is larger than 4 MB" });
  let x; try { x = JSON.parse(decodeURIComponent(String(req.headers["x-file"] || ""))); } catch { return res.status(400).json({ error: "File details are missing" }); }
  const phone = normPhone(x.phone), kind = FILE_KINDS[x.mime], name = safeName(x.name), caption = String(x.caption || "").trim().slice(0, 1000);
  if (phone.length < 11) return res.status(400).json({ error: "Phone number is required" });
  if (!kind) return res.status(400).json({ error: "WhatsApp doesn't accept this file type. Use a photo, PDF, Word, Excel, PowerPoint, text or MP4 file." });
  const fs = db();
  const t = await getThread(phone);
  const open = t.lastInboundAt && Date.now() - new Date(t.lastInboundAt).getTime() < DAY;
  if (open) {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", x.mime);
    form.append("file", new Blob([buf], { type: x.mime }), name);
    const u = await fetch(`https://graph.facebook.com/${(process.env.WA_API_VERSION || "v25.0").trim()}/${HTB_PHONE_ID()}/media`, { method: "POST", headers: { Authorization: `Bearer ${process.env.WA_ACCESS_TOKEN.trim()}` }, body: form });
    const uj = await u.json().catch(() => ({}));
    if (!u.ok || !uj.id) return res.status(400).json({ error: (uj.error && uj.error.message) || "WhatsApp didn't accept the file" });
    const part = { id: uj.id };
    if (caption) part.caption = caption;
    if (kind === "document") part.filename = name;
    const id = await sendToMeta(phone, { type: kind, [kind]: part });
    const m = await saveMessage({ id, phone, dir: "out", type: kind, mediaId: uj.id, mime: x.mime, filename: name, caption: caption || undefined, ts: new Date().toISOString(), status: "sent", by: who.email });
    return res.json({ ok: true, how: "attachment", message: m });
  }
  const link = await storeFile(fs, buf, { name, mime: x.mime, phone, by: who.email });
  const params = [String(x.patientName || t.patientName || t.profileName || "Patient").replace(/\s+/g, " ").trim() || "Patient", link];
  const id = await sendToMeta(phone, { type: "template", template: await templatePayload("document_message", "en", params) });
  const m = await saveMessage({ id, phone, dir: "out", type: "template", template: "document_message", params, text: "📄 " + name + "\n" + link, fileUrl: link, filename: name, mime: x.mime, ts: new Date().toISOString(), status: "sent", by: who.email });
  return res.json({ ok: true, how: "link", message: m });
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET" && req.query && req.query.f) {
    try { return await serveFile(req, res); } catch (e) { console.error("[wa file]", e); return res.status(503).send("This file can't be opened right now. Please try again later."); }
  }
  // A document opened from a WhatsApp link (used when Firestore is over its limit).
  if (req.method === "GET" && req.query && req.query.pub) {
    try { const d = await mirror.getPub(String(req.query.pub), String(req.query.t || "")); return d ? res.status(200).json(d) : res.status(404).json({ error: "Not found" }); }
    catch (e) { return res.status(503).json({ error: "Try again shortly" }); }
  }
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!process.env.WA_ACCESS_TOKEN) return res.status(503).json({ error: "WA_ACCESS_TOKEN is not set in Vercel" });
  let who;
  try { who = await verifyStaff(req); } catch (e) { return res.status(e.status || 401).json({ error: e.message }); }

  if (String(req.headers["content-type"] || "").startsWith("application/octet-stream")) {
    try { return await sendFile(req, res, who); } catch (e) { return res.status(e.status || 500).json({ error: e.message || String(e) }); }
  }
  const b = req.body || {};
  const fs = db();
  try {
    const has = await chat.ready();
    switch (b.action) {
      case "threads": {
        // With "since", return only chats that changed after that time: a
        // refresh with no new messages costs 1 read instead of ~150.
        const since = typeof b.since === "string" && b.since ? b.since : "";
        if (has) {
          const st = !since && !b.v ? await chat.migrate(previewOf) : { done: true };
          return res.json(Object.assign(await chat.threads(since, b.v), { phone: "7827913595", copying: !st.done }));
        }
        const q = since
          ? fs.collection("waThreads").where("lastAt", ">", since).orderBy("lastAt", "desc").limit(150)
          : fs.collection("waThreads").orderBy("lastAt", "desc").limit(150);
        const snap = await q.get();
        const threads = []; snap.forEach((d) => threads.push(d.data()));
        return res.json({ threads, delta: !!since, phone: "7827913595" });
      }
      case "messages": {
        const phone = normPhone(b.phone);
        if (has) {
          const t = (await chat.thread(phone)) || { phone };
          if (typeof b.since === "string" && b.since && String(t.lastAt || "") <= b.since) return res.json({ unchanged: true, thread: t });
          return res.json({ messages: (await chat.messages(phone)).slice(-300), thread: t });
        }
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
        if (has) {
          const T = (await chat.rt.get("wa/t")) || {};
          return res.json({ days, messages: (await chat.sentSince(since)).slice(0, 3000).map((m) => { const t = T[m.phone] || {}; return Object.assign({}, m, { patientId: m.patientId || t.patientId || "", patientName: t.patientName || t.profileName || "" }); }) });
        }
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
        await patchThread(phone, { unread: 0 });
        return res.json({ ok: true });
      }
      case "send_text": {
        const phone = normPhone(b.phone);
        const text = String(b.text || "").trim();
        if (!phone || !text) return res.status(400).json({ error: "Phone and message are required" });
        if (text.length > 4096) return res.status(400).json({ error: "Message is too long (max 4096 characters)" });
        const t = await getThread(phone);
        const lastIn = t.lastInboundAt ? new Date(t.lastInboundAt).getTime() : 0;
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
      // The PMS sends each save here so the 9 AM messages always have it.
      case "mirror": return res.json(await mirror.pushRows((b.rows || []).slice(0, 3000), !!b.soft, b.marks));
      case "pub_put": return res.json({ ok: await mirror.putPub(String(b.store || ""), b.doc) });
      case "pub_del": return res.json({ ok: await mirror.delPub(String(b.store || ""), String(b.id || "")) });
      case "patients_index": {
        const patients = await patientsIndex(b.fresh ? 36e5 : 864e5);
        return res.json({ patients });
      }
      case "find_patient": {
        const q = String(b.q || "").trim(), d = q.replace(/\D/g, "");
        const found = {};
        const add = (snap) => snap.forEach((x) => { const p = x.data(); if (p.status !== "Archived" && (p.whatsappNumber || p.mobile)) found[x.id] = { id: x.id, n: p.name || "", m: String(p.whatsappNumber || p.mobile), c: p.code || "" }; });
        if (d.length >= 5) add(await fs.collection("patients").where("mobile", ">=", d).where("mobile", "<", d + "\uf8ff").limit(10).get());
        else if (q.length >= 2) {
          const title = q.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
          for (const v of new Set([q, title, q.toUpperCase()])) add(await fs.collection("patients").where("name", ">=", v).where("name", "<", v + "\uf8ff").limit(10).get());
        }
        return res.json({ patients: Object.values(found) });
      }
      case "media": {
        if (!/^\d+$/.test(String(b.mediaId || ""))) return res.status(400).json({ error: "Bad media id" });
        const info = await graph(String(b.mediaId));
        if (!info.ok || !info.data.url) return res.status(404).json({ error: "Media not available (WhatsApp keeps it for 30 days)" });
        if (info.data.file_size && info.data.file_size > 4 * 1024 * 1024) return res.status(413).json({ error: "File is larger than 4 MB" });
        const r = await graph(info.data.url, { raw: true });
        const buf = Buffer.from(await r.arrayBuffer());
        if (b.raw) { res.setHeader("Content-Type", info.data.mime_type || "application/octet-stream"); return res.status(200).send(buf); }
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
        await setAlertConfig({ numbers, on: b.on !== false, gapHours: gap, updatedBy: who.email, updatedAt: new Date().toISOString(), lastError: "" });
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
        const rows = [];
        if (has) rows.push(...Object.values((await chat.rt.get("wa/t")) || {}));
        else (await fs.collection("waThreads").orderBy("lastAt", "desc").limit(30).get()).forEach((d) => rows.push(d.data()));
        let lastIn = null; rows.forEach((d) => { const x = d.lastInboundAt; if (x && (!lastIn || x > lastIn)) lastIn = x; });
        return res.json({ lastInbound: lastIn, phoneId: HTB_PHONE_ID() });
      }
      default:
        return res.status(400).json({ error: "Unknown action" });
    }
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message || String(e), needTemplate: e.code === 131047 });
  }
}
