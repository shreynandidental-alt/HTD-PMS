// Direct WhatsApp Cloud API (Meta) sending - replaces Interakt.
//
// Your approved templates belong to your WhatsApp Business Account (WABA),
// not to Interakt, so the SAME template names, variables and language codes
// the PMS already uses keep working here unchanged.
//
// Vercel environment variables (Settings -> Environment Variables):
//   WA_ACCESS_TOKEN      Permanent System User access token (Meta Business
//                        Settings -> Users -> System users -> Generate token,
//                        with whatsapp_business_messaging +
//                        whatsapp_business_management permissions)
//   WA_PHONE_NUMBER_ID   "Phone number ID" from Meta App Dashboard ->
//                        WhatsApp -> API Setup (NOT the phone number itself)
//   WA_API_VERSION       optional, defaults to v25.0
//   WA_DEFAULT_COUNTRY   optional, defaults to 91 (used when the PMS sends a
//                        bare 10-digit Indian number)
//
// Same return shape as the old Interakt helper: {success:true, id, data} or
// {success:false, status, error}. Never throws.

import { sanitizeInteraktPhone } from "./interakt.js";

const API_VERSION = () => (process.env.WA_API_VERSION || "v25.0").trim();

export function metaConfigured() {
  return !!(process.env.WA_ACCESS_TOKEN && process.env.WA_PHONE_NUMBER_ID);
}

// Meta wants the full international number, digits only, no "+":
// 919876543210. The PMS passes a country code (e.g. "+91") plus a number
// that may contain a leading 0, +91, spaces or dashes.
export function toMetaNumber(countryCode, phoneNumber) {
  const national = sanitizeInteraktPhone(phoneNumber);
  if (!national) return "";
  const cc = String(countryCode || process.env.WA_DEFAULT_COUNTRY || "91").replace(/[^\d]/g, "") || "91";
  // Already carries a country code (e.g. a foreign patient saved as +44...)
  if (national.length > 10 && !national.startsWith("0")) return national;
  return cc + national;
}

// Meta rejects template variables that are empty, or that contain new
// lines, tabs or more than 4 consecutive spaces (error 132018).
function cleanParam(x) {
  let s = x == null ? "" : String(x);
  s = s.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim();
  return s || "-";
}

function headerComponent(headerValues) {
  if (!headerValues || !headerValues.length) return null;
  const val = String(headerValues[0] || "").trim();
  if (/^https?:\/\//i.test(val)) {
    const path = val.split("?")[0].toLowerCase();
    if (/\.(jpe?g|png|webp)$/.test(path)) return { type: "header", parameters: [{ type: "image", image: { link: val } }] };
    if (/\.(mp4|3gp)$/.test(path)) return { type: "header", parameters: [{ type: "video", video: { link: val } }] };
    return { type: "header", parameters: [{ type: "document", document: { link: val, filename: decodeURIComponent(path.split("/").pop() || "document.pdf") } }] };
  }
  return { type: "header", parameters: headerValues.map(h => ({ type: "text", text: cleanParam(h) })) };
}

async function postMessage(body) {
  const url = `https://graph.facebook.com/${API_VERSION()}/${process.env.WA_PHONE_NUMBER_ID.trim()}/messages`;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.WA_ACCESS_TOKEN.trim()}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const e = (data && data.error) || {};
      const detail = (e.error_data && e.error_data.details) ? " - " + e.error_data.details : "";
      return {
        success: false,
        status: response.status === 429 ? 429 : (response.status || 500),
        code: e.code,
        error: (e.message || ("Meta request failed (HTTP " + response.status + ")")) + detail + (e.code ? " [code " + e.code + "]" : "")
      };
    }
    const id = data && data.messages && data.messages[0] && data.messages[0].id;
    return { success: true, id, data };
  } catch (err) {
    return { success: false, status: 500, error: err.message || "Network error calling Meta WhatsApp API" };
  }
}

// ---------------------------------------------------------------------------
// Templates with a dynamic button (a "Visit website" / "Get directions" link
// ending in {{1}}, or a copy-code button) need that value sent too, or Meta
// rejects the send with error 131008 "Button at index 0 of type Url requires a
// parameter". We read the approved template from the WhatsApp Business
// Account and fill each such button with, in order of preference:
//   1. buttonValues[i] passed by the caller, or
//   2. the example value the template was approved with.
const TPL_DEF = new Map();
const WABA_ID = () => (process.env.WA_WABA_ID || process.env.HTB_WABA_ID || "1413283470522382").trim();
async function templateDef(name, lang) {
  const key = name + "|" + lang;
  if (TPL_DEF.has(key)) return TPL_DEF.get(key);
  let def = null;
  try {
    const r = await fetch(`https://graph.facebook.com/${API_VERSION()}/${WABA_ID()}/message_templates?name=${encodeURIComponent(name)}&fields=name,language,status,components&limit=20`, {
      headers: { Authorization: `Bearer ${process.env.WA_ACCESS_TOKEN.trim()}` }
    });
    const d = await r.json().catch(() => ({}));
    const list = (d && d.data || []).filter(t => t.name === name);
    def = list.find(t => t.language === lang) || list.find(t => t.status === "APPROVED") || list[0] || null;
  } catch (e) { def = null; }
  TPL_DEF.set(key, def);
  return def;
}
function buttonComponents(def, buttonValues) {
  const out = [];
  const comp = def && (def.components || []).find(c => c.type === "BUTTONS");
  if (!comp) return out;
  (comp.buttons || []).forEach((b, i) => {
    const given = buttonValues && buttonValues[i] != null && String(buttonValues[i]).trim() !== "" ? String(buttonValues[i]).trim() : "";
    if (b.type === "URL" && /\{\{\s*1\s*\}\}/.test(b.url || "")) {
      const base = String(b.url).split(/\{\{/)[0];
      const ex = Array.isArray(b.example) ? String(b.example[0] || "") : String(b.example || "");
      let val = given || (ex && ex.indexOf(base) === 0 ? ex.slice(base.length) : ex.replace(/^https?:\/\/[^/]+\/?/, ""));
      if (given && /^https?:\/\//i.test(given) && given.indexOf(base) === 0) val = given.slice(base.length);
      out.push({ type: "button", sub_type: "url", index: String(i), parameters: [{ type: "text", text: val || "-" }] });
    } else if (b.type === "COPY_CODE") {
      const ex = Array.isArray(b.example) ? String(b.example[0] || "") : String(b.example || "");
      out.push({ type: "button", sub_type: "copy_code", index: String(i), parameters: [{ type: "coupon_code", coupon_code: given || ex || "-" }] });
    }
  });
  return out;
}

// Shape the header / body / button parameters to exactly what the approved
// template expects, so a template edited in Meta (a variable added or removed,
// a media header, a link button) never makes the send fail with
// 132000 (wrong number of parameters), 131008 (missing parameter) or
// 132012 (parameter format mismatch). Without a definition (lookup failed)
// the caller's values are sent as before.
const varCount = (t) => { const m = String(t || "").match(/\{\{\s*\d+\s*\}\}/g); return m ? new Set(m.map(x => x.replace(/\D/g, ""))).size : 0; };
function exampleOf(c, key) {
  const e = c && c.example && c.example[key];
  if (!e) return [];
  return Array.isArray(e[0]) ? e[0] : e;
}
function fitToTemplate(def, headerValues, bodyValues, buttonValues) {
  const hv = (headerValues || []).filter(v => v != null && String(v).trim() !== "");
  const bv = bodyValues || [];
  if (!def) {
    const comps = [];
    const h = headerComponent(hv); if (h) comps.push(h);
    if (bv.length) comps.push({ type: "body", parameters: bv.map(x => ({ type: "text", text: cleanParam(x) })) });
    return comps;
  }
  const comps = [];
  const cs = def.components || [];
  const head = cs.find(c => c.type === "HEADER");
  if (head) {
    const fmt = String(head.format || "TEXT").toUpperCase();
    if (fmt === "TEXT") {
      const n = varCount(head.text);
      if (n) {
        const ex = exampleOf(head, "header_text");
        const vals = []; for (let i = 0; i < n; i++) vals.push(cleanParam(hv[i] != null ? hv[i] : (ex[i] || "-")));
        comps.push({ type: "header", parameters: vals.map(t => ({ type: "text", text: t })) });
      }
    } else if (fmt === "IMAGE" || fmt === "VIDEO" || fmt === "DOCUMENT") {
      let link = hv.find(v => /^https?:\/\//i.test(String(v))) || exampleOf(head, "header_handle")[0] || "";
      if (link) {
        const k = fmt.toLowerCase();
        const p = { type: k }; p[k] = { link: String(link) };
        if (k === "document") p.document.filename = decodeURIComponent(String(link).split("?")[0].split("/").pop() || "document.pdf");
        comps.push({ type: "header", parameters: [p] });
      }
    }
  }
  const body = cs.find(c => c.type === "BODY");
  const nb = varCount(body && body.text);
  if (nb) {
    const ex = exampleOf(body, "body_text");
    const vals = []; for (let i = 0; i < nb; i++) vals.push(cleanParam(bv[i] != null && String(bv[i]).trim() !== "" ? bv[i] : (ex[i] || "-")));
    comps.push({ type: "body", parameters: vals.map(t => ({ type: "text", text: t })) });
  }
  comps.push(...buttonComponents(def, buttonValues));
  return comps;
}

export async function sendMetaTemplate({ countryCode, phoneNumber, templateName, languageCode, headerValues, bodyValues, buttonValues }) {
  if (!metaConfigured()) {
    return { success: false, status: 500, error: "WA_ACCESS_TOKEN / WA_PHONE_NUMBER_ID are not set on the server." };
  }
  const to = toMetaNumber(countryCode, phoneNumber);
  if (!to) return { success: false, status: 400, error: "A valid phoneNumber is required" };
  if (!templateName) return { success: false, status: 400, error: "templateName is required" };

  const lang0 = (languageCode || "en").trim();
  const def = await templateDef(templateName, lang0);
  // Use the language the template was actually approved in (en / en_US / hi ...).
  const lang = def && def.language ? def.language : lang0;
  const components = fitToTemplate(def, headerValues, bodyValues, buttonValues);

  const build = (lang) => ({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: { name: templateName, language: { code: lang }, ...(components.length ? { components } : {}) }
  });

  let result = await postMessage(build(lang));
  // Templates made in Interakt are usually approved as "en", but some are
  // "en_US". Meta needs the exact code (error 132001 = template not found in
  // that language), so try the other English variant once before failing.
  if (!result.success && result.code === 132001 && (lang === "en" || lang === "en_US")) {
    const retry = await postMessage(build(lang === "en" ? "en_US" : "en"));
    if (retry.success) result = retry;
  }
  return result;
}

// Free-form text. Meta only delivers this inside the 24-hour window after
// the patient last messaged you; outside it, use a template.
export async function sendMetaText({ countryCode, phoneNumber, message }) {
  if (!metaConfigured()) {
    return { success: false, status: 500, error: "WA_ACCESS_TOKEN / WA_PHONE_NUMBER_ID are not set on the server." };
  }
  const to = toMetaNumber(countryCode, phoneNumber);
  if (!to) return { success: false, status: 400, error: "A valid phoneNumber is required" };
  const result = await postMessage({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body: message || "" } });
  if (!result.success && result.code === 131047) {
    result.error += " (plain text only works within 24 hours of the patient's last message - use an approved template instead)";
  }
  return result;
}

// Side-effect-free check used by Test Connection: reads the number's details.
export async function testMeta() {
  if (!metaConfigured()) return { success: false, configured: false, error: "WA_ACCESS_TOKEN and WA_PHONE_NUMBER_ID are not set in Vercel yet." };
  try {
    const url = `https://graph.facebook.com/${API_VERSION()}/${process.env.WA_PHONE_NUMBER_ID.trim()}?fields=display_phone_number,verified_name,quality_rating`;
    const response = await fetch(url, { headers: { Authorization: `Bearer ${process.env.WA_ACCESS_TOKEN.trim()}` } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { success: false, configured: true, error: (data.error && data.error.message) || ("Meta returned HTTP " + response.status) };
    }
    return { success: true, configured: true, number: data.display_phone_number, name: data.verified_name, quality: data.quality_rating };
  } catch (err) {
    return { success: false, configured: true, error: err.message || "Network error reaching Meta" };
  }
}

// For other senders (HT Buddy): the template's approved language plus
// components shaped to it. Never throws; falls back to the plain body.
export async function templatePayload(name, languageCode, bodyValues, headerValues, buttonValues) {
  const lang0 = (languageCode || "en").trim();
  let def = null;
  try { if (process.env.WA_ACCESS_TOKEN) def = await templateDef(name, lang0); } catch (e) { def = null; }
  const components = fitToTemplate(def, headerValues, bodyValues, buttonValues);
  return { name, language: { code: def && def.language ? def.language : lang0 }, ...(components.length ? { components } : {}) };
}
