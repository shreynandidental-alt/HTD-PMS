// Receives X-rays / intraoral photos from the operatory PC.
//
// "HTD X-ray Uploader" (a small helper on the operatory PC) picks up every
// image RVG Imaging marks "Export to PMS" and posts it here. This saves the
// image to Firebase Storage and leaves a note in the "rvgInbox" list; any
// open copy of the PMS then files it into the right patient's Files tab
// (X-Rays / IOPA, or Documents for photos) - so the X-ray is visible on every
// device, and the PMS doesn't need to be open on the operatory PC.
//
// Security: the request must carry the clinic's X-ray upload key, created in
// the PMS (patient > Files > RVG Imaging > "Operatory PC upload") and kept in
// the settings record. Nothing else can be read or changed through here.

import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import crypto from "node:crypto";

const BUCKET = (process.env.FIREBASE_STORAGE_BUCKET || "htd-pms.firebasestorage.app").trim();
const MAX_INLINE = 900000; // chars; Firestore documents are capped at 1 MB

export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

function app() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT is not set on the server");
    const sa = JSON.parse(raw.trim().replace(/^'|'$/g, ""));
    if (sa.private_key) sa.private_key = sa.private_key.replace(/\\n/g, "\n");
    initializeApp({ credential: cert(sa), storageBucket: BUCKET });
  }
}

const clean = (v, n = 200) => String(v == null ? "" : v).slice(0, n);
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.status(200).json({ ok: true, service: "rvg-upload" });
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const body = req.body || {};
  const key = clean(req.headers["x-upload-key"] || body.key, 100).trim();
  if (!key) return res.status(401).json({ error: "Missing upload key" });

  let db;
  try {
    app();
    db = getFirestore();
    const snap = await db.collection("settings").limit(5).get();
    let ok = false;
    snap.forEach((d) => { const s = d.data(); if (s.rvgUploadKey && same(String(s.rvgUploadKey).trim(), key)) ok = true; });
    if (!ok) return res.status(401).json({ error: "Upload key not recognised - create it again in the PMS (patient > Files > RVG Imaging > Operatory PC upload)" });
  } catch (e) {
    return res.status(500).json({ error: "Server setup: " + (e.message || e) });
  }

  const it = body.item || {};
  const b64 = String(body.image || "").replace(/^data:[^,]+,/, "").replace(/\s+/g, "");
  if (!b64 || b64.length < 100) return res.status(400).json({ error: "No image" });
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length < 50 || !(bytes[0] === 0xff && bytes[1] === 0xd8)) return res.status(400).json({ error: "Image must be a JPEG" });

  const rvgImageId = clean(it.imageId || it.id, 80) + (/\[display-adjusted copy\]/.test(String(it.notes || "")) ? "-adj" : "");
  const docId = ("rvg_" + rvgImageId + "_" + clean(it.id, 40)).replace(/[^\w-]/g, "_").slice(0, 140);

  try {
    const ref = db.collection("rvgInbox").doc(docId);
    const prev = await ref.get();
    if (prev.exists) return res.status(200).json({ ok: true, duplicate: true, id: docId });

    let imageUrl = "", imageData = "";
    try {
      const path = `pms/rvgInbox/${docId}/${Date.now()}.jpg`;
      const token = crypto.randomUUID();
      await getStorage().bucket(BUCKET).file(path).save(bytes, {
        contentType: "image/jpeg", resumable: false,
        metadata: { metadata: { firebaseStorageDownloadTokens: token } }
      });
      imageUrl = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
    } catch (e) {
      // Storage not available: keep the picture inside the note if it fits.
      const dataUrl = "data:image/jpeg;base64," + b64;
      if (dataUrl.length > MAX_INLINE) return res.status(507).json({ error: "Storage unavailable and the image is too large to keep in the database (" + (e.message || e) + ")" });
      imageData = dataUrl;
    }

    await ref.set({
      id: docId,
      rvgImageId,
      outboxId: clean(it.id, 60),
      patientName: clean(it.patientName),
      mobile: clean(it.mobile, 30),
      tooth: clean(it.tooth, 40),
      examDate: clean(it.examDate, 30),
      acquiredAt: clean(it.acquiredAt, 40),
      modality: clean(it.modality, 20) || "XRAY",
      notes: clean(it.notes, 500),
      source: clean(it.source, 80),
      pcName: clean(body.pcName, 80),
      imageUrl, imageData,
      createdAt: new Date().toISOString(),
      _ts: FieldValue.serverTimestamp()
    });
    return res.status(200).json({ ok: true, id: docId, stored: imageUrl ? "storage" : "inline" });
  } catch (e) {
    return res.status(500).json({ error: e.message || String(e) });
  }
}
