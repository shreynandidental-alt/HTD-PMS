// Vercel Cron Job - runs automatically once a day (see vercel.json for the
// schedule) with NO browser or person needing to have the PMS open. This
// is what actually sends:
//   1. Appointment reminders - every patient with an appointment today
//   2. Birthday greetings - every patient whose date of birth is today
//   3. 6-month follow-ups - every patient whose last completed visit was
//      about 6 months ago (same ~172-193 day window, and the same
//      dedup records, as the existing manual "Biannual Checkup Reminder"
//      widget on Home - so the two never double-send to the same patient)
//   4. Case/procedure follow-ups due today - the "Next Follow-up Date" /
//      "Follow-up (Next Coating)" fields in the Aligner Case, Braces
//      Case, Fluoride Varnish, and every other clinical case form that
//      sets a follow-up date (Trauma, Space Maintainer, Pulp Therapy
//      Review, Caries Risk Recall, Endodontics, Oral Medicine, etc. all
//      use this same mechanism already) - sent on the exact date set,
//      without removing the existing "shows as a reminder 7 days before"
//      behavior on Home, which still works exactly as it did.
//
//   5. Marketing automations set up in Loyalty & CRM -> Automations.
//
// Everything else in the PMS's WhatsApp features stays exactly as it was
// - manual, staff-triggered sends. This file only adds these three
// specific automated ones.
//
// REQUIRED SETUP (both are new, one-time steps):
// 1. CRON_SECRET - any random string you choose, added as a Vercel
//    environment variable. Vercel automatically sends this as a Bearer
//    token when it calls this endpoint on schedule - without it set
//    correctly, this function refuses to run at all, so nobody else who
//    finds this URL can trigger real messages to your patients.
// 2. FIREBASE_SERVICE_ACCOUNT - your Firebase project's service account
//    key (JSON), as a single-line string, added as a Vercel environment
//    variable. This is what lets this server-side function read your
//    Firestore data directly, without anyone's browser needing to be
//    open. Get it from Firebase Console -> Project Settings -> Service
//    Accounts -> Generate New Private Key - that downloads a JSON file;
//    paste its entire contents as the value of this variable.
//
// Both are documented step by step in the message Claude gave you
// alongside this file.

import { activeBackend, notConfiguredError, sendWhatsAppTemplate } from "./_lib/whatsapp.js";
import { emailConfigured, sendEmail } from "./_lib/email.js";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
// Every change is stamped with the server time (_ts) so the PMS computers,
// which only download records changed since their last sync, pick it up.
const TS = () => ({ _ts: FieldValue.serverTimestamp() });
import { getAuth } from "firebase-admin/auth";
import * as mirror from "./_lib/mirror.js";
import * as chat from "./_lib/chatstore.js";

function getDb() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT is not set");
    let serviceAccount;
    try {
      // Tolerates the value being pasted with surrounding quotes or
      // whitespace, which Vercel's env editor makes easy to do by accident.
      serviceAccount = JSON.parse(raw.trim().replace(/^'|'$/g, ""));
    } catch (e) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT is not valid JSON - paste the entire contents of the downloaded key file, from the first { to the last } (" + e.message + ")");
    }
    // The private key's line breaks often arrive as literal "\n" text
    // rather than real newlines, which makes cert() reject the key.
    if (serviceAccount.private_key) serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
    if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT is missing project_id, client_email or private_key - make sure it's the service account key file, not the web app config");
    }
    initializeApp({ credential: cert(serviceAccount) });
  }
  return getFirestore();
}

// Uses Intl.DateTimeFormat with an explicit Asia/Kolkata timezone to read
// the correct IST date components, rather than manual millisecond math -
// that approach only gives the right answer if the server process itself
// happens to be running in UTC, which Vercel currently does but doesn't
// contractually guarantee, so this is the more robust choice for
// something that decides who an automated WhatsApp message goes to.
const IST_PARTS_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
function istDateParts(d) {
  // en-CA formats as YYYY-MM-DD, parsed back into numbers.
  const [y, m, day] = IST_PARTS_FMT.format(d).split("-").map(Number);
  return { year: y, month: m, day };
}
function todayIST() {
  // A Date constructed FROM the IST calendar date (at UTC midnight) -
  // only its y/m/d parts are meaningful here, used for day-count maths
  // and for istDateParts() again elsewhere; never read its hours/minutes.
  const p = istDateParts(new Date());
  return new Date(Date.UTC(p.year, p.month - 1, p.day));
}
function dateKeyIST(d) {
  const p = istDateParts(d);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
function formatDateLong(d) {
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" }).format(d);
}
function formatTime12h(hhmm) {
  if (!hhmm) return "";
  const [h, m] = hhmm.split(":").map(Number);
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

async function getAllDocs(db, collectionName) {
  const snap = await db.collection(collectionName).get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// WhatsApp rejects a template if any variable is empty.
function v(x) { const s = x == null ? "" : String(x).trim(); return s || "-"; }

// Claims a record before sending, inside a transaction, so that if the
// scheduled run and the PMS's back-up trigger ever run at the same moment,
// a patient still only gets ONE message.
async function claim(db, ref, sentField) {
  if (db.isMirror) return db.claim(ref, sentField);
  return db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    if (!snap.exists) return false;
    const d = snap.data();
    if (d[sentField]) return false;
    const c = d[sentField + "Claim"];
    if (c && Date.now() - new Date(c).getTime() < 10 * 60 * 1000) return false;
    t.update(ref, { [sentField + "Claim"]: new Date().toISOString(), ...TS() });
    return true;
  });
}

async function verifyStaff(req) {
  const authz = req.headers.authorization || "";
  if (!authz.startsWith("Bearer ")) return false;
  const tok = authz.slice(7);
  if (process.env.CRON_SECRET && tok === process.env.CRON_SECRET) return "cron";
  try { getDb(); await getAuth().verifyIdToken(tok); return "app"; } catch (e) { return false; }
}

export default async function handler(req, res) {
  // Two callers are allowed:
  //  - Vercel's scheduler at 9 AM IST (sends CRON_SECRET), and
  //  - the PMS itself, as a back-up, when a signed-in staff member opens it
  //    and the 9 AM run hasn't happened (sends their Firebase login token).
  // Nobody else can trigger real messages to patients.
  let db;
  try { db = getDb(); } catch (err) {
    console.error("[cron-daily] ABORTED: Firebase Admin setup failed - " + err.message);
    return res.status(500).json({ error: "Firebase Admin setup failed: " + err.message });
  }
  const todayKey = dateKeyIST(new Date());
  const runRef = db.collection("cronRuns").doc(todayKey);
  const logRun = (data) => runRef.set({ istDate: todayKey, updatedAt: new Date().toISOString(), ...data }, { merge: true }).catch(() => {});

  const caller = await verifyStaff(req);
  if (!caller) {
    const why = !process.env.CRON_SECRET ? "CRON_SECRET is not set in Vercel" : (req.headers.authorization ? "wrong secret/login token" : "no authorization sent");
    console.error("[cron-daily] ABORTED: unauthorized (" + why + ")");
    if (!process.env.CRON_SECRET) await logRun({ status: "error", error: "CRON_SECRET is not set in Vercel environment variables" });
    return res.status(401).json({ error: "Unauthorized" });
  }
  // Afternoon run (just after Firestore's daily limit resets): refresh the
  // copies that chats and the 9 AM messages use. Sends nothing.
  if (req.query && req.query.sync === "1") {
    const out = { mirror: await mirror.sync(db) };
    try {
      if (await chat.ready()) {
        const { previewOf, patientsIndex, getAlertConfig, getBriefingConfig } = await import("./_lib/htbuddy.js");
        await getAlertConfig(); await getBriefingConfig();
        out.chats = await chat.migrate(previewOf);
        out.patients = (await patientsIndex(36e5)).length;
        out.cleaned = await mirror.cleanPub();
      }
    } catch (e) { out.error = e.message; }
    console.log("[cron-daily] sync " + JSON.stringify(out));
    return res.status(200).json(out);
  }
  if (!activeBackend()) {
    console.error("[cron-daily] ABORTED: WhatsApp is not configured.");
    await logRun({ status: "error", error: "WA_ACCESS_TOKEN / WA_PHONE_NUMBER_ID are not set in Vercel environment variables" });
    return res.status(500).json({ error: notConfiguredError() });
  }

  const summary = { appointmentReminders: { sent: 0, skipped: 0, failed: 0 }, birthdays: { sent: 0, skipped: 0, failed: 0 }, sixMonthFollowUps: { sent: 0, skipped: 0, failed: 0 }, caseFollowUps: { sent: 0, skipped: 0, failed: 0 }, emailReminders: { sent: 0, skipped: 0, failed: 0 }, errors: [] };
  await logRun({ status: "running", startedAt: new Date().toISOString(), trigger: caller, backend: activeBackend() });

  // Work from the copy, so a used-up Firestore limit can't stop the messages.
  // The catch-up is tried first; if Firestore refuses, the copy is still
  // current because the PMS sends every save to it straight away.
  let source = "firestore", caughtUp = null;
  try {
    caughtUp = await mirror.sync(db);
    if (await mirror.usable()) { db = mirror.mirrorDb(db); source = "copy"; }
  } catch (e) { console.warn("[cron-daily] copy not available: " + e.message); }
  summary.source = source; summary.caughtUp = !!(caughtUp && caughtUp.ok);

  const today = todayIST();
  const todayParts = istDateParts(new Date());
  const patientCache = {};
  async function getPatient(id) {
    if (!id) return null;
    if (patientCache[id] !== undefined) return patientCache[id];
    try { const d = await db.collection("patients").doc(String(id)).get(); patientCache[id] = d.exists ? { id: d.id, ...d.data() } : null; }
    catch (e) { patientCache[id] = null; }
    return patientCache[id];
  }

  // ---------- 1. Appointment reminders - done FIRST and with a targeted
  // query (only today's appointments), so nothing else can slow it down or
  // stop it. ----------
  try {
    const snap = await db.collection("appointments").where("date", "==", todayKey).get();
    const allToday = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    console.log("[cron-daily] IST " + todayKey + ": " + allToday.length + " appointments today");
    const due = allToday.filter(a => !["Cancelled", "NoShow", "Completed", "Reserved", "Rescheduled"].includes(a.status) && !a.reminderSentAt);
    for (const appt of due) {
      try {
        const patient = await getPatient(appt.patientId);
        const phone = (patient && (patient.whatsappNumber || patient.mobile)) || appt.patientMobile || appt.mobile;
        if (!phone) { summary.appointmentReminders.skipped++; continue; }
        const ref = db.collection("appointments").doc(appt.id);
        if (!(await claim(db, ref, "reminderSentAt"))) { summary.appointmentReminders.skipped++; continue; }
        const result = await sendWhatsAppTemplate({
          phoneNumber: phone,
          templateName: "appointment_reminder",
          bodyValues: [v(appt.patientName || (patient && patient.name)), v(formatDateLong(today) + " at " + formatTime12h(appt.startTime))] // template: "...on {{2}}" = "date at time"
        });
        if (result.success) {
          await ref.update({ reminderSentAt: new Date().toISOString(), reminderSentBy: "auto-9am", ...TS() });
          summary.appointmentReminders.sent++;
        } else {
          await ref.update({ reminderSentAtClaim: null, ...TS() }).catch(() => {});
          summary.appointmentReminders.failed++;
          summary.errors.push("Appointment reminder for " + (appt.patientName || appt.id) + ": " + result.error);
        }
      } catch (e) {
        summary.appointmentReminders.failed++;
        summary.errors.push("Appointment reminder for " + (appt.patientName || appt.id) + ": " + e.message);
      }
    }
  } catch (err) {
    summary.errors.push("Appointment reminders crashed: " + err.message);
    console.error("[cron-daily] appointment reminders crashed: " + (err.stack || err));
  }
  // ---------- 1b. Appointment reminders by EMAIL - for patients who have an
  // email address saved. Runs alongside WhatsApp (not instead of it) and has
  // its own "sent" stamp, so neither channel blocks or repeats the other.
  if (emailConfigured()) {
    try {
      const snap = await db.collection("appointments").where("date", "==", todayKey).get();
      const due = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .filter(a => !["Cancelled", "NoShow", "Completed", "Reserved", "Rescheduled"].includes(a.status) && !a.emailReminderSentAt);
      let clinics = null;
      for (const appt of due) {
        try {
          const patient = await getPatient(appt.patientId);
          const to = String((patient && patient.email) || "").trim();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { summary.emailReminders.skipped++; continue; }
          const ref = db.collection("appointments").doc(appt.id);
          if (!(await claim(db, ref, "emailReminderSentAt"))) { summary.emailReminders.skipped++; continue; }
          if (!clinics) clinics = await getAllDocs(db, "clinics").catch(() => []);
          const clinic = clinics.find(c => c.id === appt.clinicId) || clinics.find(c => c.id === (patient && patient.preferredClinicId)) || null;
          const name = (patient && patient.name) || appt.patientName || "";
          const time = formatTime12h(appt.startTime);
          const lines = [
            "Dear " + (name || "Patient") + ",",
            "",
            "This is a reminder of your dental appointment today, " + formatDateLong(today) + (time ? ", at " + time : "") + ".",
            ""
          ];
          if (clinic) {
            lines.push("Clinic: " + (clinic.name || "Healing Touch Dental"));
            if (clinic.address) lines.push("Address: " + clinic.address);
            if (clinic.phone) lines.push("Phone: " + clinic.phone);
            if (clinic.address || clinic.name) lines.push("Directions: https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(clinic.address || clinic.name));
            lines.push("");
          }
          lines.push("If you need to reschedule, please call or WhatsApp us.", "", "Warm regards,", "Healing Touch Dental");
          const result = await sendEmail({
            to,
            subject: "Appointment reminder - today" + (time ? " at " + time : "") + " | Healing Touch Dental",
            text: lines.join("\n")
          });
          if (result.success) {
            await ref.update({ emailReminderSentAt: new Date().toISOString(), ...TS() });
            summary.emailReminders.sent++;
          } else {
            await ref.update({ emailReminderSentAtClaim: null, ...TS() }).catch(() => {});
            summary.emailReminders.failed++;
            summary.errors.push("Email reminder for " + (name || appt.id) + ": " + result.error);
          }
        } catch (e) {
          summary.emailReminders.failed++;
          summary.errors.push("Email reminder for " + (appt.patientName || appt.id) + ": " + e.message);
        }
      }
    } catch (err) {
      summary.errors.push("Email reminders crashed: " + err.message);
    }
  }
  await logRun({ remindersDoneAt: new Date().toISOString(), summary });

  // ---------- 4. Case/procedure follow-ups due today ----------
  try {
    const allReminders = await getAllDocs(db, "reminders");
    // Lab case reminders are for the clinic (check the crown/cap is back
    // from the lab before the patient's date) - they show in the PMS and
    // must never be sent to the patient.
    const INTERNAL_TYPES = new Set(["Lab Case", "Insurance"]);
    const dueFollowUps = allReminders.filter(r =>
      r.followupDate && r.patientId && r.status === "Pending" && !r.internal && !INTERNAL_TYPES.has(r.type) &&
      dateKeyIST(new Date(r.followupDate)) === todayKey && !r.autoFollowUpSentAt
    );
    for (const rem of dueFollowUps) {
      const patient = await getPatient(rem.patientId);
      const phone = patient && (patient.whatsappNumber || patient.mobile);
      if (!phone) { summary.caseFollowUps.skipped++; continue; }
      const ref = db.collection("reminders").doc(rem.id);
      if (!(await claim(db, ref, "autoFollowUpSentAt"))) { summary.caseFollowUps.skipped++; continue; }
      const result = await sendWhatsAppTemplate({ phoneNumber: phone, templateName: "follow_up", bodyValues: [v(patient.name), v(rem.type || "your treatment")] });
      if (result.success) { await ref.update({ autoFollowUpSentAt: new Date().toISOString(), ...TS() }); summary.caseFollowUps.sent++; }
      else { summary.caseFollowUps.failed++; summary.errors.push("Case follow-up (" + (rem.type || "") + ") for " + (patient.name || rem.patientId) + ": " + result.error); }
    }
  } catch (err) {
    summary.errors.push("Case follow-ups crashed: " + err.message);
  }

  // ---------- 2 & 3. Birthdays and 6-month follow-ups (need all patients) ----------
  try {
    const [patients, appointments, plans, biannualActions] = await Promise.all([
      getAllDocs(db, "patients"),
      // Only appointments from the last ~7 months onward are needed here
      // (last visit 172-193 days ago, or a future booking) - reading all of
      // them every day wasted thousands of reads.
      db.collection("appointments").where("date", ">=", dateKeyIST(new Date(Date.now() - 215 * 86400000))).get().then(s => s.docs.map(d => ({ id: d.id, ...d.data() }))),
      getAllDocs(db, "treatmentPlans"), getAllDocs(db, "biannualFollowUpActions")
    ]);
    const todayMonth = todayParts.month - 1, todayDate = todayParts.day, currentYear = todayParts.year;

    for (const patient of patients) {
      if (!patient.dob || patient.lastBirthdayGreetingYear === currentYear) continue;
      const d = new Date(patient.dob + "T00:00:00");
      if (isNaN(d.getTime()) || d.getMonth() !== todayMonth || d.getDate() !== todayDate) continue;
      const phone = patient.whatsappNumber || patient.mobile;
      if (!phone) { summary.birthdays.skipped++; continue; }
      const result = await sendWhatsAppTemplate({ phoneNumber: phone, templateName: "birthday_greeting", bodyValues: [v(patient.name)] });
      if (result.success) { await db.collection("patients").doc(patient.id).update({ lastBirthdayGreetingYear: currentYear, ...TS() }); summary.birthdays.sent++; }
      else { summary.birthdays.failed++; summary.errors.push("Birthday greeting for " + (patient.name || patient.id) + ": " + result.error); }
    }

    const MIN_DAYS = 172, MAX_DAYS = 193;
    const nowMs = today.getTime();
    const actionedKeys = new Set(biannualActions.map(a => a.patientId + "|" + a.visitDate));
    const lastVisitByPatient = {};
    for (const pl of plans) {
      if (!pl.patientId || !Array.isArray(pl.items)) continue;
      for (const item of pl.items) {
        if (item.status !== "Completed" || !item.treatmentDate) continue;
        const t = new Date(item.treatmentDate).getTime();
        if (!lastVisitByPatient[pl.patientId] || t > lastVisitByPatient[pl.patientId]) lastVisitByPatient[pl.patientId] = t;
      }
    }
    for (const a of appointments) {
      if (a.status !== "Completed" || !a.patientId || !a.date) continue;
      const t = new Date(a.date).getTime();
      if (!lastVisitByPatient[a.patientId] || t > lastVisitByPatient[a.patientId]) lastVisitByPatient[a.patientId] = t;
    }
    const hasFutureAppt = new Set(appointments.filter(a => a.patientId && a.date && new Date(a.date).getTime() > nowMs && !["Cancelled", "NoShow"].includes(a.status)).map(a => a.patientId));
    for (const patient of patients) {
      const lastVisit = lastVisitByPatient[patient.id];
      if (!lastVisit) continue;
      const daysAgo = (nowMs - lastVisit) / 86400000;
      if (daysAgo < MIN_DAYS || daysAgo > MAX_DAYS || hasFutureAppt.has(patient.id)) continue;
      const visitDateKey = dateKeyIST(new Date(lastVisit));
      if (actionedKeys.has(patient.id + "|" + visitDateKey)) continue;
      const phone = patient.whatsappNumber || patient.mobile;
      if (!phone) { summary.sixMonthFollowUps.skipped++; continue; }
      const result = await sendWhatsAppTemplate({ phoneNumber: phone, templateName: "lead_qualification_checkup_reminder", bodyValues: [v(patient.name)] });
      if (result.success) {
        await db.collection("biannualFollowUpActions").add({ patientId: patient.id, visitDate: visitDateKey, action: "Reminded", source: "auto-cron", createdAt: new Date().toISOString(), ...TS() });
        summary.sixMonthFollowUps.sent++;
      } else { summary.sixMonthFollowUps.failed++; summary.errors.push("6-month follow-up for " + (patient.name || patient.id) + ": " + result.error); }
    }

    // ---------- 5. Marketing automations (PMS -> Loyalty & CRM -> Automations) ----------
    // Each rule fires on an exact day (e.g. 365 days after the last visit),
    // so a patient is messaged once per visit; the automationLog record is
    // created first with a fixed id, so a second run the same day can never
    // send twice. Patients marked "No marketing messages" are skipped.
    try {
      const rules = (await getAllDocs(db, "crmAutomations")).filter(r => r.enabled && r.templateName && Number(r.days) > 0);
      if (rules.length) {
        summary.automations = { sent: 0, skipped: 0, failed: 0 };
        const keyOf = (t) => dateKeyIST(new Date(t));
        const daysBetween = (a, b) => Math.round((new Date(b + "T00:00:00Z") - new Date(a + "T00:00:00Z")) / 86400000);
        const byId = {}; patients.forEach(p => { byId[p.id] = p; });
        for (const rule of rules) {
          const N = Math.round(Number(rule.days));
          const targets = new Map();
          if (rule.type === "recall") {
            for (const p of patients) {
              const lv = lastVisitByPatient[p.id];
              if (!lv || hasFutureAppt.has(p.id)) continue;
              const k = keyOf(lv);
              if (daysBetween(k, todayKey) === N) targets.set(p.id, k);
            }
          } else if (rule.type === "post_visit" || rule.type === "no_show") {
            const want = rule.type === "post_visit" ? ["Completed"] : ["NoShow", "No-Show"];
            for (const a of appointments) {
              if (!a.patientId || !a.date || !want.includes(a.status)) continue;
              const k = String(a.date).slice(0, 10);
              if (daysBetween(k, todayKey) !== N) continue;
              if (rule.type === "no_show" && hasFutureAppt.has(a.patientId)) continue;
              targets.set(a.patientId, k);
            }
          } else if (rule.type === "unconverted") {
            for (const p of patients) {
              const reg = p.registrationDate || p.createdAt;
              if (!reg || lastVisitByPatient[p.id] || hasFutureAppt.has(p.id)) continue;
              const k = keyOf(reg);
              if (daysBetween(k, todayKey) === N) targets.set(p.id, k);
            }
          }
          const cap = Math.max(1, Number(rule.maxPerDay) || 100);
          let sentForRule = 0;
          for (const [pid, ref] of targets) {
            const p = byId[pid];
            if (!p || p.status === "Archived") continue;
            if (rule.clinicId && (p.preferredClinicId || "") !== rule.clinicId) continue;
            if (p.marketingOptOut) { summary.automations.skipped++; continue; }
            const phone = p.whatsappNumber || p.mobile;
            if (!phone || sentForRule >= cap) { summary.automations.skipped++; continue; }
            const logRef = db.collection("automationLog").doc(String(rule.id + "_" + pid + "_" + ref).replace(/[\/\s]/g, "-"));
            try {
              await logRef.create({ ruleId: rule.id, ruleName: rule.name || "", patientId: pid, patientName: p.name || "", ref, status: "sending", createdAt: new Date().toISOString(), ...TS() });
            } catch (e) { summary.automations.skipped++; continue; }
            const result = await sendWhatsAppTemplate({ phoneNumber: phone, templateName: rule.templateName, bodyValues: [v(p.name)].concat(rule.param2 ? [v(rule.param2)] : []) });
            await logRef.update({ status: result.success ? "sent" : "failed", error: result.success ? null : String(result.error || ""), ...TS() }).catch(() => {});
            if (result.success) { sentForRule++; summary.automations.sent++; }
            else { summary.automations.failed++; summary.errors.push("Automation " + (rule.name || rule.id) + " for " + (p.name || pid) + ": " + result.error); }
          }
        }
      }
    } catch (err) {
      summary.errors.push("Automations crashed: " + err.message);
    }
  } catch (err) {
    summary.errors.push("Birthdays/6-month follow-ups crashed: " + err.message);
  }

  // ---------- Neo AI morning briefing to the doctors' WhatsApp ----------
  try {
    const { buildBriefing, sendBriefing, getBriefingConfig } = await import("./_lib/htbuddy.js");
    const bc = await getBriefingConfig();
    if (bc.on) {
      const ref = db.collection("htbConfig").doc("briefing");
      const done = db.isMirror ? !(await mirror.claimOnce("briefing_" + todayKey)) : await db.runTransaction(async (tx) => {
        const cur = (await tx.get(ref)).data() || {};
        if (cur.lastCronDate === todayKey) return true;
        tx.set(ref, { lastCronDate: todayKey }, { merge: true });
        return false;
      });
      if (!done) {
        const brief = await buildBriefing(db);
        const r = await sendBriefing(brief, (to, templateName, bodyValues) => sendWhatsAppTemplate({ phoneNumber: to, templateName, bodyValues, noLog: true }));
        summary.morningBriefing = { sent: r.sent, error: r.error || null };
        await ref.set({ lastSentAt: new Date().toISOString() }, { merge: true });
      }
    }
  } catch (err) {
    summary.errors.push("Morning briefing: " + err.message);
  }

  summary.errors = summary.errors.slice(0, 30);
  console.log("[cron-daily] DONE " + JSON.stringify(summary));
  await logRun({ status: "done", finishedAt: new Date().toISOString(), summary });
  return res.status(200).json({ success: true, istDate: todayKey, summary });
}
