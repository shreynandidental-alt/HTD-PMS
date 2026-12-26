// HT Buddy / HT Chat storage in Firebase REALTIME DATABASE (same project, same
// service account). The PMS's Firestore has a free daily read limit; when the
// PMS used it up, WhatsApp chats stopped loading and delivery ticks were lost.
// Realtime Database has no read count (free: 1 GB stored, 10 GB/month
// downloaded), so chats keep working whatever Firestore's quota is.
//
//   wa/t/{phone}         conversation row (same fields as Firestore waThreads)
//   wa/m/{phone}/{key}   every message; key = Meta id made path-safe
//   wa/s/{day}/{key}     copy of each SENT message by day (Sent messages log)
//   wa/i/{key}           "phone|day" - finds a sent message for a status update
//   wa/x/{key}           status that arrived before its message was saved
//   wa/v                 changes whenever any conversation changes (cheap poll)
//   wa/last              newest lastAt
//   wa/p                 patient names + numbers (daily copy, for search)
//   wa/cfg/alerts        copy of htbConfig/alerts
//   waf/{token}          files sent as links
//
// Uses the REST API: nothing to keep open between serverless calls.
// Until the database is created in the Firebase console, store() returns null
// and callers keep using Firestore as before.
import { getApps } from "firebase-admin/app";
import { db } from "./htbuddy.js";

const URLS = () => process.env.FIREBASE_DATABASE_URL ? [process.env.FIREBASE_DATABASE_URL.trim().replace(/\/+$/, "")]
  : ["https://htd-pms-default-rtdb.asia-southeast1.firebasedatabase.app", "https://htd-pms-default-rtdb.firebaseio.com", "https://htd-pms-default-rtdb.europe-west1.firebasedatabase.app"];
let base = "", missUntil = 0;

async function token() { db(); return (await getApps()[0].options.credential.getAccessToken()).access_token; }
async function call(url, method, path, body, query, extra) {
  const r = await fetch(`${url}/${path}.json${query ? "?" + query : ""}`, {
    method, headers: Object.assign({ Authorization: "Bearer " + await token() }, body === undefined ? {} : { "Content-Type": "application/json" }, extra),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw Object.assign(new Error("Chat database error " + r.status), { status: 502, http: r.status });
  return r.json();
}
export const rt = {
  get: (p, q) => call(base, "GET", p, undefined, q),
  put: (p, v) => call(base, "PUT", p, v, "print=silent").catch(silent),
  patch: (p, v) => call(base, "PATCH", p, v, "print=silent").catch(silent),
  // Saves only if nothing is there yet; otherwise fails with http 412.
  create: (p, v) => call(base, "PUT", p, v, "", { "if-match": "null_etag" }),
  del: (p) => call(base, "DELETE", p, undefined, "print=silent").catch(silent),
};
// print=silent answers 204 with no body, which r.json() rejects: that is success.
function silent(e) { if (e instanceof SyntaxError) return null; throw e; }

export async function ready() {
  if (base) return true;
  if (Date.now() < missUntil) return false;
  for (const u of URLS()) {
    try { await call(u, "GET", "wa/v"); base = u; return true; } catch (e) { /* not this region / not created */ }
  }
  missUntil = Date.now() + 60000;
  return false;
}

export const keyOf = (id) => String(id).replace(/[.$#[\]\/\x00-\x1f\x7f]/g, (c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0")).replace(/%/g, "~");
const seg = encodeURIComponent;
const RANK = { sent: 1, delivered: 2, read: 3 };
const dayOf = (ts) => String(ts || new Date().toISOString()).slice(0, 10);
const byTs = (a, b) => String(a.ts).localeCompare(String(b.ts));

export async function thread(phone) { return (await rt.get("wa/t/" + phone)) || null; }
export async function setThread(phone, patch) { return rt.patch("wa", Object.fromEntries(Object.entries(patch).map(([k, v]) => [`t/${phone}/${k}`, v]).concat([["v", Date.now() + Math.random()]]))); }
export async function messages(phone) { return Object.values((await rt.get("wa/m/" + phone)) || {}).sort(byTs); }

export async function putMessage(doc, t) {
  const k = keyOf(doc.id), up = {};
  if (doc.dir === "out" && !String(doc.id).startsWith("local_")) {
    const early = await rt.get("wa/x/" + seg(k));
    if (early) { Object.assign(doc, early); up["x/" + k] = null; }
  }
  const day = dayOf(doc.ts);
  up[`m/${doc.phone}/${k}`] = doc;
  if (doc.dir === "out") { up[`s/${day}/${k}`] = doc; up["i/" + k] = doc.phone + "|" + day; }
  up["t/" + doc.phone] = t; up.v = Date.now() + Math.random();
  const last = await rt.get("wa/last");
  if (!last || String(t.lastAt) > String(last)) up.last = t.lastAt;
  await rt.patch("wa", up);
}
export async function setStatus(id, upd) {
  const k = keyOf(id), at = await rt.get("wa/i/" + seg(k));
  if (!at) { await rt.put("wa/x/" + seg(k), upd); return; }
  const [phone, day] = at.split("|"), cur = await rt.get(`wa/m/${phone}/${seg(k)}/status`);
  if (upd.status !== "failed" && (RANK[cur] || 0) > (RANK[upd.status] || 0)) return; // late "delivered" after "read"
  const up = {};
  for (const [f, v] of Object.entries(upd)) { up[`m/${phone}/${k}/${f}`] = v; up[`s/${day}/${k}/${f}`] = v; }
  await rt.patch("wa", up);
}
export async function threads(since, v) {
  const now = await rt.get("wa/v");
  if (v && String(now) === String(v)) return { threads: [], delta: true, v: now };
  if (since && !v) { const last = await rt.get("wa/last"); if (last && String(last) <= since) return { threads: [], delta: true, v: now }; }
  const all = Object.values((await rt.get("wa/t")) || {}).sort((a, b) => String(b.lastAt || "").localeCompare(String(a.lastAt || "")));
  if (since && !v) return { threads: all.filter((t) => String(t.lastAt || "") > since), delta: true, v: now };
  return { threads: all.slice(0, 500), delta: false, v: now };
}
export async function sentSince(iso) {
  const days = (await rt.get("wa/s", `orderBy=${seg('"$key"')}&startAt=${seg('"' + dayOf(iso) + '"')}`)) || {};
  const out = []; Object.values(days).forEach((d) => Object.values(d).forEach((m) => { if (String(m.ts) >= iso) out.push(m); }));
  return out.sort((a, b) => byTs(b, a));
}

// One-time copy of the chats already in Firestore. Rebuilds the conversation
// row from the messages where Firestore's row is missing or behind (messages
// saved while the quota was used up never reached the chat list).
export async function migrate(previewOf) {
  const st = (await rt.get("wa/migrated")) || {};
  if (st.done || (st.triedAt && Date.now() - st.triedAt < 600000)) return st;
  await rt.put("wa/migrated", { triedAt: Date.now() });
  try {
    const fs = db();
    const [ms, ts, have] = [await fs.collection("waMessages").get(), await fs.collection("waThreads").get(), (await rt.get("wa/i", "shallow=true")) || {}];
    const T = (await rt.get("wa/t")) || {}, old = {};
    ts.forEach((d) => { old[d.id] = d.data(); });
    const list = []; ms.forEach((d) => { const m = d.data(); if (m.phone) list.push(Object.assign({ id: d.id }, m)); });
    list.sort(byTs);
    const up = {}, rows = {};
    for (const m of list) {
      const k = keyOf(m.id), day = dayOf(m.ts);
      if (!have[k]) {
        up[`m/${m.phone}/${k}`] = m;
        if (m.dir === "out") { up[`s/${day}/${k}`] = m; up["i/" + k] = m.phone + "|" + day; }
      }
      const r = rows[m.phone] || (rows[m.phone] = Object.assign({ phone: m.phone, unread: 0, createdAt: m.ts }, old[m.phone]));
      if (!r.lastAt || m.ts > r.lastAt) {
        r.lastAt = m.ts; r.lastDir = m.dir; r.lastPreview = previewOf(m);
        if (m.dir === "in") r.unread = (r.unread || 0) + 1;
      }
      if (m.dir === "in" && (!r.lastInboundAt || m.ts > r.lastInboundAt)) r.lastInboundAt = m.ts;
      if (m.profileName && !r.profileName) r.profileName = m.profileName;
    }
    for (const p of Object.keys(old)) if (!rows[p]) rows[p] = Object.assign({ phone: p }, old[p]);
    let last = String((await rt.get("wa/last")) || "");
    for (const [p, r] of Object.entries(rows)) {
      const cur = T[p];
      const row = cur ? Object.assign({}, r, cur) : r; // rows already written here are newer
      if (cur && String(r.lastInboundAt || "") > String(cur.lastInboundAt || "")) row.lastInboundAt = r.lastInboundAt;
      up["t/" + p] = row; if (String(row.lastAt || "") > last) last = row.lastAt;
    }
    const ent = Object.entries(up);
    for (let i = 0; i < ent.length; i += 800) await rt.patch("wa", Object.fromEntries(ent.slice(i, i + 800)));
    await rt.patch("wa", { v: Date.now() + Math.random(), last });
    const done = { done: true, at: new Date().toISOString(), messages: list.length, threads: Object.keys(rows).length };
    await rt.put("wa/migrated", done);
    return done;
  } catch (e) { console.error("[chat migrate]", e.message); return { error: e.message }; }
}
