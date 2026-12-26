// A small copy of just what the 9 AM WhatsApp messages need (today's
// appointments, names and numbers, follow-up dates, ...) in the chat
// database, plus the documents patients open from WhatsApp links. So both
// work even when Firestore's free daily read limit is used up.
//
//   pms/d/{store}/{id}   slim records        pms/w/{store}  copied up to (ms)
//   pms/c/{key}          "already sent" claims (nobody is messaged twice)
//   pub/{store}/{token}  shared documents    pubi/{day}/{store}~{token}
//
// Kept current by (1) the PMS sending each save here straight away and
// (2) a daily catch-up that reads only records changed since the last one.
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { ready, rt, keyOf } from "./chatstore.js";

const DAY = 864e5;
const F = {
  patients: ["name", "mobile", "whatsappNumber", "email", "dob", "status", "marketingOptOut", "preferredClinicId", "registrationDate", "createdAt", "lastBirthdayGreetingYear", "updatedAt"],
  appointments: ["date", "startTime", "status", "patientId", "patientName", "patientMobile", "mobile", "clinicId", "doctor", "reminderSentAt", "emailReminderSentAt", "updatedAt"],
  reminders: ["followupDate", "patientId", "status", "internal", "type", "autoFollowUpSentAt", "updatedAt"],
  treatmentPlans: ["patientId", "items"],
  biannualFollowUpActions: ["patientId", "visitDate"],
  crmAutomations: ["name", "enabled", "templateName", "days", "type", "maxPerDay", "clinicId", "param2"],
  clinics: ["name", "address", "phone", "isDefault"],
  labCases: ["patientPromisedDate", "status", "archivedFromReadyTab"],
  payments: ["date", "amount"],
};
export const MIRROR_STORES = Object.keys(F);
export const PUB_STORES = ["publicReceipts", "publicTreatmentPlans", "publicInstructions"];
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);

// The slim form of one record, or null if the 9 AM job never needs it.
function slim(store, d) {
  if (store === "treatmentPlans") {
    let last = 0;
    if (d.last) last = d.last;
    else (Array.isArray(d.items) ? d.items : []).forEach((i) => { const t = i && i.status === "Completed" && i.treatmentDate ? new Date(i.treatmentDate).getTime() : 0; if (t > last) last = t; });
    return d.patientId && last ? { patientId: d.patientId, last } : null;
  }
  if (store === "appointments" && !(String(d.date || "") >= daysAgo(215))) return null;
  if (store === "payments" && !(String(d.date || "") >= daysAgo(4))) return null;
  if (store === "reminders" && d.status !== "Pending") return null;
  const o = {};
  F[store].forEach((k) => { const v = d[k]; if (v !== undefined && v !== null && typeof v !== "object") o[k] = v; });
  return o;
}
async function patchMany(up) {
  const e = Object.entries(up);
  for (let i = 0; i < e.length; i += 1000) await rt.patch("pms", Object.fromEntries(e.slice(i, i + 1000)));
}

// Records from the PMS. rows: [{s: store, i: id, d: record} | {s, i, x: 1}]
// soft = a computer's own copy: only fills gaps or replaces older records.
export async function pushRows(rows, soft, marks) {
  if (!(await ready())) return { ok: false };
  const up = {}, have = {};
  let n = 0;
  for (const r of rows || []) {
    if (!r || !F[r.s] || !r.i) continue;
    const k = keyOf(r.i);
    if (soft) {
      if (!have[r.s]) have[r.s] = (await rt.get("pms/d/" + r.s)) || {};
      const cur = have[r.s][k];
      if (cur && !(r.d && r.d.updatedAt && String(r.d.updatedAt) > String(cur.updatedAt || ""))) continue;
    }
    up[`d/${r.s}/${k}`] = r.x ? null : slim(r.s, r.d || {}); n++;
  }
  for (const [s, w] of Object.entries(marks || {})) if (F[s] && !(await rt.get("pms/w/" + s))) up["w/" + s] = Math.max(1, Number(w) || 1);
  if (Object.keys(up).length) await patchMany(up);
  return { ok: true, saved: n };
}

// Catch-up from Firestore: only records changed since last time.
export async function sync(fs) {
  if (!(await ready())) return { ok: false, error: "no chat database" };
  const w = (await rt.get("pms/w")) || {}, out = {};
  try {
    for (const s of MIRROR_STORES) {
      const started = Date.now();
      let q = fs.collection(s);
      if (w[s]) q = q.where("_ts", ">", Timestamp.fromMillis(Math.max(0, w[s] - 300000)));
      else if (s === "appointments") q = q.where("date", ">=", daysAgo(215));
      else if (s === "payments") q = q.where("date", ">=", daysAgo(4));
      const snap = await q.select(...F[s], "_ts").get();
      const up = {}; let max = w[s] || 0;
      snap.docs.forEach((d) => { const x = d.data(), t = x._ts && x._ts.toMillis ? x._ts.toMillis() : 0; if (t > max) max = t; up[`d/${s}/${keyOf(d.id)}`] = slim(s, x); });
      up["w/" + s] = max || started;
      await patchMany(up); out[s] = snap.docs.length;
    }
    const gone = await fs.collection("syncDeletes").where("_ts", ">", Timestamp.fromMillis(Math.max(0, (w._del || Date.now() - 30 * DAY) - 300000))).get();
    const up = {}; let max = w._del || 0;
    gone.docs.forEach((d) => { const x = d.data(), t = x._ts && x._ts.toMillis ? x._ts.toMillis() : 0; if (t > max) max = t; if (F[x.store] && x.docId != null) up[`d/${x.store}/${keyOf(x.docId)}`] = null; });
    up["w/_del"] = max || Date.now();
    await patchMany(up);
    await rt.put("pms/syncedAt", new Date().toISOString());
    return { ok: true, read: out };
  } catch (e) { return { ok: false, error: e.message, read: out }; }
}
export async function usable() {
  if (!(await ready())) return false;
  const w = (await rt.get("pms/w")) || {};
  return ["patients", "appointments", "reminders", "treatmentPlans", "biannualFollowUpActions", "crmAutomations"].every((s) => w[s]);
}

// First caller wins; true = go ahead and send.
export async function claimOnce(key) {
  try { await rt.create("pms/c/" + encodeURIComponent(keyOf(key)), new Date().toISOString()); return true; }
  catch (e) { if (e.http === 412) return false; throw e; }
}
const release = (key) => rt.del("pms/c/" + encodeURIComponent(keyOf(key)));

// Stands in for the Firestore object in api/cron-daily.js: reads come from the
// copy; writes go to the copy and to Firestore (writes have their own limit).
export function mirrorDb(fs) {
  const cache = {};
  const load = async (s) => {
    if (!F[s]) throw new Error(s + " is not in the copy");
    if (!cache[s]) {
      const all = (await rt.get("pms/d/" + s)) || {};
      cache[s] = {};
      for (const [k, d] of Object.entries(all)) {
        const id = k.replace(/~([0-9a-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
        cache[s][id] = s === "treatmentPlans" ? { patientId: d.patientId, items: [{ status: "Completed", treatmentDate: new Date(d.last).toISOString() }] } : d;
      }
    }
    return cache[s];
  };
  const live = (p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timed out")), 8000))]).catch((e) => console.warn("[cron] Firestore write:", e.message));
  const plain = (o) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && k !== "_ts" && !(v instanceof FieldValue)));
  const docRef = (s, id) => ({
    id, store: s,
    async get() { const d = (await load(s))[id]; return { id, exists: !!d, data: () => d && { ...d } }; },
    async update(o) {
      const p = plain(o);
      for (const k of Object.keys(p)) if (/Claim$/.test(k) && p[k] === null) await release(`${s}_${id}_${k.slice(0, -5)}_${daysAgo(0)}`);
      if (F[s] && s !== "treatmentPlans") {
        const up = {}; F[s].forEach((k) => { if (k in p) up[`d/${s}/${keyOf(id)}/${k}`] = p[k]; });
        if (Object.keys(up).length) { await rt.patch("pms", up); if (cache[s] && cache[s][id]) Object.assign(cache[s][id], p); }
      }
      await live(fs.collection(s).doc(id).update(o));
    },
    async create(o) { if (!(await claimOnce(`${s}_${id}`))) throw new Error("already exists"); await live(fs.collection(s).doc(id).create(o)); },
    async set(o, opt) { await live(fs.collection(s).doc(id).set(o, opt || {})); },
  });
  const query = (s, tests) => ({
    where: (f, op, v) => query(s, tests.concat((d) => (op === "==" ? d[f] === v : op === ">=" ? d[f] !== undefined && d[f] >= v : op === "<" ? d[f] !== undefined && d[f] < v : d[f] > v))),
    select: () => query(s, tests),
    async get() { const docs = Object.entries(await load(s)).filter(([, d]) => tests.every((t) => t(d))).map(([id, d]) => ({ id, exists: true, data: () => ({ ...d }), ref: docRef(s, id) })); return { docs, size: docs.length, forEach: (fn) => docs.forEach(fn) }; },
    doc: (id) => docRef(s, String(id)),
    async add(o) {
      const id = "auto_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      if (F[s]) await rt.patch("pms", { [`d/${s}/${id}`]: slim(s, plain(o)) });
      await live(fs.collection(s).doc(id).set(o));
    },
  });
  return {
    isMirror: true, collection: (s) => query(s, []),
    async claim(ref, field) { const s = await ref.get(); if (!s.exists || s.data()[field]) return false; return claimOnce(`${ref.store}_${ref.id}_${field}_${daysAgo(0)}`); },
  };
}

// ---- Documents opened from WhatsApp links ----
const okToken = (t) => /^[A-Za-z0-9_-]{16,80}$/.test(String(t || ""));
export async function putPub(store, doc) {
  if (!PUB_STORES.includes(store) || !doc || !okToken(doc.id)) throw Object.assign(new Error("Bad document"), { status: 400 });
  if (!(await ready())) return false;
  await rt.put(`pub/${store}/${doc.id}`, JSON.stringify(doc)); // as text: field names may hold characters the database refuses
  await rt.put(`pubi/${daysAgo(0)}/${store}~${doc.id}`, 1);
  return true;
}
export async function delPub(store, id) {
  if (!PUB_STORES.includes(store) || !okToken(id) || !(await ready())) return false;
  await rt.del(`pub/${store}/${id}`); return true;
}
export async function getPub(store, token) {
  if (!PUB_STORES.includes(store) || !okToken(token) || !(await ready())) return null;
  const s = await rt.get(`pub/${store}/${token}`);
  return s ? JSON.parse(s) : null;
}
// Keeps 21 days here; older links still open from Firestore.
export async function cleanPub() {
  const days = Object.keys((await rt.get("pubi", "shallow=true")) || {}).filter((d) => d < daysAgo(21));
  for (const d of days) {
    for (const k of Object.keys((await rt.get("pubi/" + d)) || {})) await rt.del("pub/" + k.replace("~", "/"));
    await rt.del("pubi/" + d);
  }
  return days.length;
}
