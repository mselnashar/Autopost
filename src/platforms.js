/* أقوال — بوت النشر التلقائي على صفحة فيسبوك
 * Cloudflare Worker + D1 + Gemini + Wikimedia Commons
 *
 * المتغيرات المطلوبة (wrangler secret put):
 *   ADMIN_KEY           مفتاح لوحة التحكم
 *   GEMINI_API_KEY      مفتاح Gemini
 *   PAGE_ACCESS_TOKEN   توكن صفحة فيسبوك
 * المتغيرات الاختيارية:
 *   FB_PAGE_ID          رقم الصفحة (الافتراضي: القيمة القديمة أدناه)
 *   GEMINI_MODEL        نموذج Gemini (الافتراضي: gemini-3.5-flash-lite)
 * إعدادات في جدول auto_settings:
 *   require_image       (الافتراضي 1) لا يُنشر أي منشور بدون صورة
 */
/* الإعدادات والثوابت والأدوات العامة المشتركة */

const DEFAULT_PAGE_ID = "282216368809712";

/* ---------- النشر على منصات إضافية: إنستغرام، قناة تيليجرام، إكس ---------- */
/* كل منصة خلف مفتاح تفعيل في auto_settings (platform_*) ومفاتيحها السرية في Cloudflare.
   فشل أي منصة إضافية لا يؤثر على نشر فيسبوك أبداً. */

import { GRAPH_VERSION, pageId, sleep } from "./config.js";
import { ensureAutoSchema } from "./db.js";
import { fetchWikiImage } from "./images.js";
import { stageImage, deleteMedia } from "./media.js";
import { instagramJpeg } from "./ig-photo-format.js";
const IG_MEDIA_ORIGIN = "https://aqwal-bot.mselnashar.workers.dev";

/* قطع النص عند حد الكلمات */
function truncate(text, max) {
 const t = String(text || "").trim();

 if (t.length <= max) return t;

 const cut = t.slice(0, max - 1);
 const sp = cut.lastIndexOf(" ");

 return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd() + "…";
}

async function platformEnabled(env, key) {
 await ensureAutoSchema(env.DB);

 const s = await env.DB.prepare(
  "SELECT value FROM auto_settings WHERE key=?"
 ).bind("platform_" + key).first();

 return s?.value === "1";
}

const igConfigured = env => !!(env.PAGE_ACCESS_TOKEN || env.IG_TOKEN);
const tgChannelConfigured = env => !!env.TELEGRAM_BOT_TOKEN;   /* القناة الافتراضية @aqwwaal إن لم يُضبط TELEGRAM_CHANNEL_ID */
const tgChatId = env => env.TELEGRAM_CHANNEL_ID || "@aqwwaal";
const xConfigured = env =>
 !!(env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET);

/* حالة المنصات للوحة التحكم */
async function platformsStatus(env) {
 return {
  instagram: { enabled: await platformEnabled(env, "instagram"), configured: igConfigured(env) },
  telegram: { enabled: await platformEnabled(env, "telegram"), configured: tgChannelConfigured(env) },
  x: { enabled: await platformEnabled(env, "x"), configured: xConfigured(env) }
 };
}

/* ---------- إنستغرام (نفس حل بيانات الدخول في video.js: توكن IG أو توكن الصفحة مع اكتشاف الحساب تلقائياً؛ يتطلب صورة) ---------- */

/* Bound untrusted image downloads before decoding or staging a photo. */
const MAX_IG_PHOTO_BYTES = 8 * 1024 * 1024;
async function readIgImage(url) {
 const r = await fetch(url, { headers: { "User-Agent": "curl/8.5.0" }, signal: AbortSignal.timeout(10_000) });
 const contentType = r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
 if (!r.ok || !["image/jpeg", "image/png"].includes(contentType) || !r.body || Number(r.headers.get("content-length") || 0) > MAX_IG_PHOTO_BYTES) {
  await r.body?.cancel();
  throw Error("Instagram photo source is not an accepted image");
 }
 const reader = r.body.getReader();
 const chunks = [];
 let size = 0;
 try {
  while (true) {
   const { done, value } = await reader.read();
   if (done) break;
   size += value.byteLength;
   if (size > MAX_IG_PHOTO_BYTES) { await reader.cancel(); throw Error("Instagram photo source is too large"); }
   chunks.push(value);
  }
 } finally { reader.releaseLock(); }
 const bytes = new Uint8Array(size);
 let offset = 0;
 for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
 return bytes;
}

async function isImageUrl(url) {
 if (!url) return false;
 try { return (await readIgImage(url)).byteLength > 1000; }
 catch { return false; }
}

/* صورة افتراضية بديلة: من جدول fallback_images، وإلا غلاف مرسوم بالكود (بتاعنا) */
async function defaultIgImage(env, topic) {
 try {
  const rs = await env.DB.prepare(
   "SELECT url FROM fallback_images WHERE url IS NOT NULL ORDER BY COALESCE(last_used_at,'') ASC LIMIT 5"
  ).all();

  for (const r of rs.results || []) {
   if (await isImageUrl(r.url)) {
    await env.DB.prepare(
     "UPDATE fallback_images SET last_used_at=CURRENT_TIMESTAMP WHERE url=?"
    ).bind(r.url).run();

    return r.url;
   }
  }
 } catch (e) {
  console.log("defaultIgImage/fallback:", e.message);
 }

 try {
  const { drawTopicCover } = await import("./images.js");
  const cov = await drawTopicCover(env, topic || "أقوال", "التاريخ");

  if (await isImageUrl(cov.url)) return cov.url;
 } catch (e) {
  console.log("defaultIgImage/draw:", e.message);
 }

 return null;
}

/* Keep only Meta's safe numeric diagnostics, plus a redacted message. */
function igError(phase, payload, http, token = "", fallback = "Instagram request failed") {
 const raw = payload?.error || {};
 let message = String(raw.error_user_msg || raw.message || fallback);
 if (token) message = message.split(token).join("[redacted]");
 message = message.replace(/https?:\/\/\S+/gi, "[url redacted]")
  .replace(/(?:Bearer\s+|access_token\s*[=:]\s*)[^\s,;]+/gi, "[credential redacted]")
  .slice(0, 200);
 const e = new Error(message);
 e.instagram = { phase, http: Number.isInteger(http) ? http : null,
  code: Number.isInteger(raw.code) ? raw.code : null,
  subcode: Number.isInteger(raw.error_subcode) ? raw.error_subcode : null };
 return e;
}

async function igImageRequest(url, { phase, token, params }) {
 let res;
 try {
  const headers = { Authorization: "Bearer " + token };
  res = await fetch(url, params ? { method: "POST", body: params, headers } : { headers });
 } catch {
  throw igError(phase, null, null, "", "Instagram network request failed");
 }
 const data = await res.json().catch(() => null);
 if (!res.ok || !data || data.error) throw igError(phase, data, res.status, token);
 return { data, http: res.status };
}

async function igPost(url, params, phase, token) {
 const { data, http } = await igImageRequest(url, { phase, token, params });
 if (!data.id) throw igError(phase, data, http, token, "Instagram response has no media ID");
 return data;
}

async function publishToInstagram(env, content, image) {
 const imageUrl = image?.url && await isImageUrl(image.url)
  ? image.url : await defaultIgImage(env, image?.topic || image?.title || String(content || "").split("\n")[0]);
 if (!imageUrl) throw igError("prepare", null, null, "", "إنستغرام: مفيش صورة صالحة ولا صورة افتراضية");

 const { igContext } = await import("./video.js");
 let ctx;
 try { ctx = await igContext(env); }
 catch { throw igError("auth", null, null, "", "Instagram login or account lookup failed"); }
 const { base, token, id: ig } = ctx;
 let staged;
 try {
  const bytes = (imageUrl === image?.url ? image.bytes : null) || await readIgImage(imageUrl);
  staged = await stageImage(env, IG_MEDIA_ORIGIN, instagramJpeg(bytes), "jpg");
 } catch {
  throw igError("prepare", null, null, "", "Instagram photo could not be prepared as a JPEG");
 }
 const params = new URLSearchParams({ image_url: staged.url, caption: truncate(content, 2100) });
 try {
  // One request per write stage. A rate limit, account restriction or ambiguous
  // transport error must not cause another creation or publish request.
  const md = await igPost(`${base}/${ig}/media`, params, "create", token);
  let ready = false;
  for (let i = 0; i < 10 && !ready; i++) {
   await sleep(3000);
   const { data, http } = await igImageRequest(`${base}/${md.id}?fields=status_code`, { phase: "process", token });
   if (data.status_code === "FINISHED") ready = true;
   if (["ERROR", "EXPIRED"].includes(data.status_code)) {
    throw igError("process", data, http, token, "Instagram processing status: " + data.status_code);
   }
  }
  if (!ready) throw igError("process", null, null, "", "Instagram processing timed out before FINISHED");
  const pd = await igPost(`${base}/${ig}/media_publish`, new URLSearchParams({ creation_id: md.id }), "publish", token);
  return String(pd.id);
 } finally { await deleteMedia(env, staged.key); }
}

/* ---------- قناة تيليجرام ---------- */
async function publishToTelegramChannel(env, content, image) {
 if (!tgChannelConfigured(env)) {
  throw Error("قناة تيليجرام غير مضبوطة (TELEGRAM_BOT_TOKEN / TELEGRAM_CHANNEL_ID)");
 }

 const base = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}`;
 content = String(content || "").replace(/\n*📢 قناتنا على تليجرام:.*$/s, "").trim();

 /* التسمية المصاحبة للصورة محدودة بـ 1024 حرفاً */
 const endpoint = image?.url ? "/sendPhoto" : "/sendMessage";
 const body = image?.url
  ? {
    chat_id: tgChatId(env),
    photo: image.url,
    caption: truncate(content, 1000)
   }
  : {
    chat_id: tgChatId(env),
    text: truncate(content, 4000),
    disable_web_page_preview: false
   };

 const r = await fetch(base + endpoint, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
 });
 const d = await r.json();

 if (!r.ok || !d.ok) throw Error(d.description || "فشل النشر على تيليجرام");

 return String(d.result?.message_id || "");
}

/* ---------- إكس (OAuth 1.0a) ---------- */
const pct = v => encodeURIComponent(String(v)).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16));

async function hmacSha1Base64(key, msg) {
 const enc = new TextEncoder();
 const k = await crypto.subtle.importKey(
  "raw", enc.encode(key), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]
 );
 const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
 return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

async function xAuthHeader(env, method, url) {
 const oauth = {
  oauth_consumer_key: env.X_API_KEY,
  oauth_nonce: crypto.randomUUID().replace(/-/g, ""),
  oauth_signature_method: "HMAC-SHA1",
  oauth_timestamp: Math.floor(Date.now() / 1000),
  oauth_token: env.X_ACCESS_TOKEN,
  oauth_version: "1.0"
 };

 const paramString = Object.keys(oauth).sort()
  .map(k => pct(k) + "=" + pct(oauth[k])).join("&");

 const base = method.toUpperCase() + "&" + pct(url) + "&" + pct(paramString);
 const key = pct(env.X_API_SECRET) + "&" + pct(env.X_ACCESS_SECRET);

 oauth.oauth_signature = await hmacSha1Base64(key, base);

 return "OAuth " + Object.keys(oauth).sort()
  .map(k => pct(k) + "=\"" + pct(oauth[k]) + "\"").join(", ");
}

async function xUploadMedia(env, blob) {
 const url = "https://upload.twitter.com/1.1/media/upload.json";
 const form = new FormData();

 form.set("media", blob, "image." + (blob.type === "image/png" ? "png" : "jpg"));

 const r = await fetch(url, {
  method: "POST",
  headers: { Authorization: await xAuthHeader(env, "POST", url) },
  body: form
 });
 const d = await r.json().catch(() => ({}));

 if (!r.ok || !d.media_id_string) {
  throw Error(d.error || d.errors?.[0]?.message || "فشل رفع الصورة إلى إكس");
 }

 return d.media_id_string;
}

async function publishToX(env, content, image) {
 if (!xConfigured(env)) {
  throw Error("إكس غير مضبوط (X_API_KEY / X_API_SECRET / X_ACCESS_TOKEN / X_ACCESS_SECRET)");
 }

 /* الوسائط اختيارية: فشل رفعها لا يمنع التغريدة النصية */
 let mediaId = null;

 if (image?.url) {
  try {
   const blob = image.bytes ? new Blob([image.bytes], { type: (image.bytes[0] === 0x89 && image.bytes[1] === 0x50) ? "image/png" : "image/jpeg" }) : await (await fetchWikiImage(image.url)).blob();

   if (blob.type.startsWith("image/") && blob.size <= 5 * 1024 * 1024) {
    mediaId = await xUploadMedia(env, blob);
   }
  } catch (e) {
   console.log("X media:", e.message);
  }
 }

 const tweet = { text: truncate(content, 270) };

 if (mediaId) tweet.media = { media_ids: [mediaId] };

 const url = "https://api.x.com/2/tweets";

 const r = await fetch(url, {
  method: "POST",
  headers: {
   Authorization: await xAuthHeader(env, "POST", url),
   "Content-Type": "application/json"
  },
  body: JSON.stringify(tweet)
 });
 const d = await r.json().catch(() => ({}));

 if (!r.ok || !d.data?.id) {
  throw Error(d.detail || d.errors?.[0]?.message || d.title || "فشل النشر على إكس");
 }

 return d.data.id;
}

/* ---------- التوزيع الموحد: ينشر على المنصات المفعّلة ويجمع النتائج ---------- */
const PLATFORM_NAMES = { instagram: "إنستغرام", telegram: "تيليجرام", x: "إكس" };
const PLATFORM_FUNS = { instagram: publishToInstagram, telegram: publishToTelegramChannel, x: publishToX };

async function publishExtraPlatforms(env, content, image, { skipInstagram = false } = {}) {
 const results = {};

 for (const key of Object.keys(PLATFORM_FUNS)) {
  if (key === "instagram" && skipInstagram) continue;
  if (!(await platformEnabled(env, key))) continue;

  if (key === "instagram" && !image?.url) {
   results[key] = { ok: false, error: "اتخطى: مفيش صورة (إنستغرام يتطلب صورة)", phase: "prepare", http: null, code: null, subcode: null };
   continue;
  }

  try {
   results[key] = { ok: true, id: await PLATFORM_FUNS[key](env, content, image) };
  } catch (e) {
   results[key] = { ok: false, error: String(e.message || e).slice(0, 200), ...(key === "instagram" ? (e.instagram || { phase: "internal", http: null, code: null, subcode: null }) : {}) };
  }
 }

 const okNames = Object.keys(results).filter(k => results[k].ok).map(k => PLATFORM_NAMES[k]);
 const badNames = Object.keys(results).filter(k => !results[k].ok).map(k => PLATFORM_NAMES[k]);

 let note = "";

 if (okNames.length) note += " + " + okNames.join(" و");
 if (badNames.length) note += " (فشل: " + badNames.join("، ") + ")";

 return { results, note };
}

export {
 truncate, platformEnabled, platformsStatus, publishExtraPlatforms,
 publishToInstagram, publishToTelegramChannel, publishToX,
 isImageUrl, defaultIgImage, igPost
};
