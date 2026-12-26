// Lite Kiosk server (used by /kiosk.html).
//
// The full PMS downloads and indexes every record before it can show a
// screen, which takes minutes on old tablets (e.g. iPad mini 2, iOS 12).
// The lite kiosk page instead asks this function for exactly what one
// patient registration needs - a handful of document reads per patient.
//
// Every request carries the kiosk device key (settings.kioskDeviceKey,
// created in the PMS: Settings > Kiosk Mode > Lite kiosk for old iPads).
//
// POST { action, ... }   header X-Kiosk-Key
//   init                  -> clinics (active, one per name) + default clinic
//   lookup   {mobile}     -> patients on that mobile: id, name, age, gender,
//                            and which profile fields are still empty
//   checkin  {patientId}
//   update   {patientId, fields, photo}   fills only fields that are empty
//   register {clinicId, fields, photo}    new patient (same number + same
//                                          name = already registered)
//   pin      {pin}        checks the Kiosk Exit PIN (staff menu)

import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import crypto from "node:crypto";
import { pushRows } from "./_lib/mirror.js";
// Keeps the WhatsApp copy of the patient current; never blocks the kiosk.
const toWa = (id, p) => pushRows([{ s: "patients", i: id, d: p }]).catch(() => {});

const BUCKET = (process.env.FIREBASE_STORAGE_BUCKET || "htd-pms.firebasestorage.app").trim();
export const config = { api: { bodyParser: { sizeLimit: "3mb" } } };

function app() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT is not set on the server");
    const sa = JSON.parse(raw.trim().replace(/^'|'$/g, ""));
    if (sa.private_key) sa.private_key = sa.private_key.replace(/\\n/g, "\n");
    initializeApp({ credential: cert(sa), storageBucket: BUCKET });
  }
}

const clean = (v, n = 200) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const uid = (p) => p + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
const nowIso = () => new Date().toISOString();
const normName = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const mobileKey = (v) => { const d = String(v || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : d; };
const FIELDS = ["name", "email", "gender", "dob", "address", "medicalAlerts", "allergies", "hearAboutUs"];
const empty = (v) => !v || (typeof v === "string" && !v.trim());

function ageOf(dob) {
  if (!dob) return "";
  const d = new Date(dob); if (isNaN(d)) return "";
  const n = new Date(); let a = n.getFullYear() - d.getFullYear();
  if (n.getMonth() < d.getMonth() || (n.getMonth() === d.getMonth() && n.getDate() < d.getDate())) a--;
  return a >= 0 && a < 130 ? a + " yrs" : "";
}

async function settingsDoc(db) {
  const snap = await db.collection("settings").limit(5).get();
  let s = null;
  snap.forEach((d) => { const x = d.data(); if (!s || x.kioskDeviceKey) s = x; });
  return s || {};
}

// Patients whose mobile or WhatsApp number is this 10-digit number in any of
// the formats it is stored in (plain, 0/91/+91 prefixed, spaced).
async function patientsForMobile(db, mobile) {
  const d = mobileKey(mobile);
  if (d.length !== 10) return [];
  const a = d.slice(0, 5), b = d.slice(5);
  const variants = [d, "0" + d, "91" + d, "+91" + d, "+91 " + d, "+91-" + d, a + " " + b, "+91 " + a + " " + b, "0" + a + " " + b, "91 " + d];
  const [m1, m2] = await Promise.all([
    db.collection("patients").where("mobile", "in", variants).get(),
    db.collection("patients").where("whatsappNumber", "in", variants).get(),
  ]);
  const out = new Map();
  [m1, m2].forEach((s) => s.forEach((doc) => { const p = doc.data(); p.id = p.id || doc.id; if (p.status !== "Archived") out.set(p.id, p); }));
  return [...out.values()];
}

async function nextPatientCode(db, s) {
  const prefix = s.patientIdPrefix != null && s.patientIdPrefix !== "" ? String(s.patientIdPrefix) : "HTD-";
  // Codes go up by one per new patient, so the newest patients hold the
  // highest number; check that the chosen code is free before using it.
  let max = 0;
  const recent = await db.collection("patients").orderBy("createdAt", "desc").limit(60).get();
  recent.forEach((doc) => {
    const c = String(doc.data().code || "");
    if (c.startsWith(prefix)) { const n = parseInt(c.slice(prefix.length), 10); if (!isNaN(n) && n > max) max = n; }
  });
  let seq = Math.max(max + 1, Number(s.patientIdStartAt) || 1);
  for (let i = 0; i < 25; i++) {
    const code = prefix + String(seq).padStart(4, "0");
    const hit = await db.collection("patients").where("code", "==", code).limit(1).get();
    if (hit.empty) return code;
    seq++;
  }
  return prefix + String(seq).padStart(4, "0");
}

async function savePhoto(patientId, photo) {
  const b64 = String(photo || "").replace(/^data:[^,]+,/, "").replace(/\s+/g, "");
  if (!b64 || b64.length < 100) return "";
  const bytes = Buffer.from(b64, "base64");
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8) || bytes.length > 1500000) return "";
  try {
    const path = `pms/patients/${patientId}/kiosk_${Date.now()}.jpg`;
    const token = crypto.randomUUID();
    await getStorage().bucket(BUCKET).file(path).save(bytes, {
      contentType: "image/jpeg", resumable: false,
      metadata: { metadata: { firebaseStorageDownloadTokens: token } },
    });
    return `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
  } catch (e) {
    const dataUrl = "data:image/jpeg;base64," + b64;
    return dataUrl.length < 300000 ? dataUrl : "";
  }
}

async function logActivity(db, text, patientId) {
  const id = uid("act");
  await db.collection("activityLog").doc(id).set({ id, text, date: nowIso(), patientId: patientId || "", source: "Lite Kiosk", _ts: FieldValue.serverTimestamp() });
}

function pickFields(f) {
  f = f || {};
  const out = {
    name: clean(f.name, 120), email: clean(f.email, 120), gender: clean(f.gender, 20), dob: clean(f.dob, 10),
    address: clean(f.address, 400), medicalAlerts: clean(f.medicalAlerts, 600), allergies: clean(f.allergies, 400),
    hearAboutUs: clean(f.hearAboutUs, 40),
  };
  if (out.dob && !/^\d{4}-\d{2}-\d{2}$/.test(out.dob)) out.dob = "";
  if (out.gender && !["Male", "Female", "Other"].includes(out.gender)) out.gender = "";
  return out;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.status(200).json({ ok: true, service: "kiosk" });
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const body = req.body || {};
  const key = clean(req.headers["x-kiosk-key"] || "", 100);
  if (!key) return res.status(401).json({ error: "This device isn't set up yet", setup: true });

  let db, s;
  try {
    app();
    db = getFirestore();
    s = await settingsDoc(db);
    if (!s.kioskDeviceKey || !same(String(s.kioskDeviceKey).trim(), key)) {
      return res.status(401).json({ error: "Kiosk key not recognised - create it again in the PMS (Settings > Kiosk Mode)", setup: true });
    }
  } catch (e) {
    return res.status(500).json({ error: "Server setup: " + (e.message || e) });
  }

  const action = String(body.action || "");
  try {
    if (action === "init") {
      const snap = await db.collection("clinics").get();
      const seen = new Set(); const clinics = [];
      const all = []; snap.forEach((d) => { const c = d.data(); c.id = c.id || d.id; if (!c.archived) all.push(c); });
      all.sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0));
      all.forEach((c) => {
        const k = normName(c.name); if (seen.has(k)) return; seen.add(k);
        clinics.push({ id: c.id, name: String(c.name || ""), defaultDoctor: String(c.defaultDoctor || "") });
      });
      clinics.sort((a, b) => a.name.localeCompare(b.name));
      const s45 = clinics.find((c) => /sector\s*45/i.test(c.name) && !/bubbles/i.test(c.name));
      const def = all.find((c) => c.isDefault);
      return res.status(200).json({ ok: true, clinics, defaultClinicId: (s45 && s45.id) || (def && def.id) || (clinics[0] && clinics[0].id) || "", hasPin: !!s.kioskExitPin });
    }

    if (action === "pin") {
      const pin = clean(body.pin, 12);
      const ok = !!s.kioskExitPin && same(String(s.kioskExitPin), pin);
      return res.status(ok ? 200 : 403).json({ ok });
    }

    if (action === "lookup") {
      const list = await patientsForMobile(db, body.mobile);
      return res.status(200).json({
        ok: true,
        patients: list.map((p) => {
          const missing = {}; FIELDS.forEach((f) => { missing[f] = empty(p[f]); }); missing.photo = !p.photo;
          return { id: p.id, name: String(p.name || ""), age: ageOf(p.dob), gender: String(p.gender || ""), missing };
        }),
      });
    }

    if (action === "checkin") {
      const ref = db.collection("patients").doc(clean(body.patientId, 80));
      const doc = await ref.get(); if (!doc.exists) return res.status(404).json({ error: "Patient not found" });
      await logActivity(db, "Patient checked in via Kiosk: " + doc.data().name, doc.id);
      return res.status(200).json({ ok: true, name: doc.data().name });
    }

    if (action === "update") {
      const ref = db.collection("patients").doc(clean(body.patientId, 80));
      const doc = await ref.get(); if (!doc.exists) return res.status(404).json({ error: "Patient not found" });
      const p = doc.data(); const f = pickFields(body.fields); const patch = {};
      FIELDS.forEach((k) => { if (empty(p[k]) && f[k]) patch[k] = f[k]; });
      // The patient may correct the spelling of their own name at the kiosk.
      const renamed = f.name && !empty(p.name) && String(f.name).replace(/\s+/g, " ").trim() !== String(p.name).replace(/\s+/g, " ").trim() ? p.name : ""; // spelling or capitalisation fix
      if (renamed) patch.name = f.name;
      if (!p.photo && body.photo) { const url = await savePhoto(doc.id, body.photo); if (url) patch.photo = url; }
      patch.updatedAt = nowIso(); patch._ts = FieldValue.serverTimestamp();
      await ref.set(patch, { merge: true });
      await toWa(doc.id, { ...p, ...patch });
      await logActivity(db, renamed ? "Patient changed their name via Kiosk: " + renamed + " → " + patch.name : "Patient profile updated via Kiosk: " + (patch.name || p.name), doc.id);
      return res.status(200).json({ ok: true, name: patch.name || p.name });
    }

    if (action === "register") {
      const f = pickFields(body.fields);
      const mobile = clean(body.mobile, 20).replace(/[^\d+ ]/g, "");
      const need = [["name", "your name"], ["dob", "your date of birth"], ["gender", "your gender"], ["address", "your address"], ["medicalAlerts", "your medical history"], ["hearAboutUs", "how you heard about us"]];
      for (const [k, label] of need) if (!f[k]) return res.status(400).json({ error: "Please enter " + label });
      if (mobileKey(mobile).length !== 10) return res.status(400).json({ error: "Please enter a valid 10-digit mobile number" });

      const existing = (await patientsForMobile(db, mobile)).find((p) => normName(p.name) === normName(f.name));
      if (existing) {
        await logActivity(db, "Patient checked in via Kiosk: " + existing.name, existing.id);
        return res.status(200).json({ ok: true, returning: true, name: existing.name });
      }

      const clinicsSnap = await db.collection("clinics").get();
      const clinics = []; clinicsSnap.forEach((d) => { const c = d.data(); c.id = c.id || d.id; clinics.push(c); });
      let clinic = clinics.find((c) => c.id === clean(body.clinicId, 80) && !c.archived);
      if (!clinic) clinic = clinics.find((c) => /sector\s*45/i.test(c.name || "") && !/bubbles/i.test(c.name || "") && !c.archived) || clinics.find((c) => c.isDefault) || clinics[0] || {};

      const id = uid("pat");
      const code = await nextPatientCode(db, s);
      const photo = body.photo ? await savePhoto(id, body.photo) : "";
      const patient = {
        id, code, name: f.name, mobile, whatsappNumber: mobile, altMobile: "",
        email: f.email, dob: f.dob, gender: f.gender, address: f.address,
        city: "", occupation: "", referredBy: "", hearAboutUs: f.hearAboutUs,
        preferredClinicId: clinic.id || "", treatingDoctor: String(clinic.defaultDoctor || ""),
        medicalAlerts: f.medicalAlerts, allergies: f.allergies, photo,
        currentMedications: "", generalNotes: "Registered via Kiosk Mode",
        status: "Active", createdAt: nowIso(), _ts: FieldValue.serverTimestamp(),
      };
      await db.collection("patients").doc(id).set(patient);
      await toWa(id, patient);
      await logActivity(db, "New patient registered via Kiosk: " + patient.name, id);
      return res.status(200).json({ ok: true, returning: false, name: patient.name, code });
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (e) {
    return res.status(500).json({ error: e.message || String(e) });
  }
}
