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
/* نشر الفيديو (ريلز ٢–٣ دقائق) على يوتيوب وإنستغرام وإكس وتيك توك.
   كل منصة خلف مفتاح platform_* في auto_settings، وفشلها لا يؤثر على الباقي.
   يوتيوب وإكس وتيك توك يستلمون البايتات مباشرة؛ إنستغرام يحتاج رابطاً عاماً (تخزين R2 مؤقت). */

import { GRAPH_VERSION, pageId, sleep } from "./config.js";
import { ensureAutoSchema } from "./db.js";
import { truncate, platformEnabled } from "./platforms.js";
import { notify } from "./notify.js";

/* ---------- أدوات إعدادات ---------- */

async function getSetting(env, key) {
 await ensureAutoSchema(env.DB);

 const s = await env.DB.prepare(
  "SELECT value FROM auto_settings WHERE key=?"
 ).bind(key).first();

 return s?.value || "";
}

async function setSetting(env, key, value) {
 await ensureAutoSchema(env.DB);

 await env.DB.prepare(
  "INSERT INTO auto_settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
 ).bind(key, value).run();
}

/* ---------- يوتيوب: OAuth + رفع قابل للاستئناف ---------- */

const ytConfigured = env => !!(env.YT_CLIENT_ID && env.YT_CLIENT_SECRET);

async function ytAccessToken(env, slot = "") {
 /* خانة القناة: "" = أقوال، أو science / techhouse / … */
 const refresh = await getSetting(env, slot ? "yt_refresh_token_" + slot : "yt_refresh_token");

 if (!refresh) throw Error("يوتيوب غير مربوط" + (slot ? " (خانة " + slot + ")" : "") + " — اربطه من لوحة التحكم أولاً");

 const r = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
   client_id: env.YT_CLIENT_ID,
   client_secret: env.YT_CLIENT_SECRET,
   refresh_token: refresh,
   grant_type: "refresh_token"
  })
 });
 const d = await r.json().catch(() => ({}));

 if (!r.ok || !d.access_token) {
  throw Error(d.error_description || d.error || "تعذر تجديد توكن يوتيوب — أعد الربط من لوحة التحكم");
 }

 return d.access_token;
}

/* نشر شورت: العنوان + #Shorts في الوصف، الفيديو عمودي فيُصنّف تلقائياً */
async function publishVideoToYouTube(env, bytes, title, description, tags) {
 if (!ytConfigured(env)) throw Error("يوتيوب غير مضبوط (YT_CLIENT_ID / YT_CLIENT_SECRET)");

 const token = await ytAccessToken(env);
 const desc = (description || title || "").slice(0, 4500) + "\n\n#Shorts";

 /* 1) بدء جلسة الرفع */
 const init = await fetch(
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
  {
   method: "POST",
   headers: {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json; charset=UTF-8",
    "X-Upload-Content-Type": "video/mp4",
    "X-Upload-Content-Length": String(bytes.byteLength)
   },
   body: JSON.stringify({
    snippet: {
     title: truncate(title || "أقوال", 100),
     description: desc,
     categoryId: "27",
     defaultLanguage: "ar",
     ...(Array.isArray(tags) && tags.length ? { tags: tags.slice(0, 30) } : {})
    },
    status: { privacyStatus: "public", selfDeclaredMadeForKids: false }
   })
  }
 );

 if (!init.ok) {
  const d = await init.json().catch(() => ({}));
  throw Error(d.error?.message || "تعذر بدء رفع يوتيوب");
 }

 const uploadUrl = init.headers.get("location");

 if (!uploadUrl) throw Error("يوتيوب لم يرجع رابط الرفع");

 /* 2) رفع البايتات دفعة واحدة */
 const up = await fetch(uploadUrl, {
  method: "PUT",
  headers: { "Content-Type": "video/mp4" },
  body: bytes
 });
 const ud = await up.json().catch(() => ({}));

 if (!up.ok || !ud.id) {
  throw Error(ud.error?.message || "فشل رفع الفيديو إلى يوتيوب");
 }

 return ud.id;
}

/* ---------- إنستغرام: ريلز من رابط عام ---------- */

/* وضع «تسجيل الدخول بإنستغرام»: توكن IG_TOKEN (سر) يُجدَّد تلقائيًا ويُحفظ في D1 (ig_token)
   ويعمل عبر graph.instagram.com بدون صفحة فيسبوك. الوضع القديم (توكن الصفحة) يبقى احتياطًا. */
const IG_HOST = "https://graph.instagram.com";

async function igLoginToken(env) {
 return (await getSetting(env, "ig_token")) || env.IG_TOKEN || "";
}

async function igContext(env) {
 const token = await igLoginToken(env);

 if (token && token.startsWith("EAA")) {
  /* توكن «تسجيل الدخول الموحّد» (System User): يعمل عبر graph.facebook.com مباشرة على حساب إنستغرام */
  const id = (await getSetting(env, "ig_login_user_id")) || env.IG_BUSINESS_ID || "17841480391604387";

  return { base: `https://graph.facebook.com/${GRAPH_VERSION}`, token, id, mode: "unified-login" };
 }

 if (token) {
  let id = await getSetting(env, "ig_login_user_id");

  if (!id) {
   const r = await fetch(`${IG_HOST}/${GRAPH_VERSION}/me?fields=user_id,username,account_type&access_token=${encodeURIComponent(token)}`);
   const d = await r.json().catch(() => ({}));

   if (!r.ok || !(d.user_id || d.id)) {
    throw Error("إنستغرام (" + (d.error?.code || r.status) + "): " + String(d.error?.message || "توكن غير صالح").slice(0, 180));
   }

   id = String(d.user_id || d.id);
   await setSetting(env, "ig_login_user_id", id);
   if (d.username) await setSetting(env, "ig_login_username", d.username);
  }

  return { base: `${IG_HOST}/${GRAPH_VERSION}`, token, id, mode: "instagram-login" };
 }

 if (!env.PAGE_ACCESS_TOKEN) throw Error("لا يوجد توكن إنستغرام (IG_TOKEN) ولا توكن الصفحة");

 return {
  base: `https://graph.facebook.com/${GRAPH_VERSION}`,
  token: env.PAGE_ACCESS_TOKEN,
  id: await igBusinessId(env),
  mode: "facebook-page"
 };
}

/* تجديد التوكن الطويل (60 يومًا) كل ~25 يومًا؛ يُستدعى من فحص الصحة الساعي */
async function refreshIgToken(env, force = false) {
 const token = await igLoginToken(env);

 if (!token || token.startsWith("EAA")) return "none";

 const last = Number(await getSetting(env, "ig_token_refreshed_at")) || 0;

 if (!last) {
  /* أول مرة نرى فيها التوكن: نعتبره حديثًا ونبدأ العد */
  await setSetting(env, "ig_token_refreshed_at", String(Date.now()));
  if (!force) return "started";
 }

 if (!force && Date.now() - last < 25 * 86400000) return "fresh";

 const r = await fetch(`${IG_HOST}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`);
 const d = await r.json().catch(() => ({}));

 if (!r.ok || !d.access_token) {
  throw Error("تجديد توكن إنستغرام فشل: " + String(d.error?.message || r.status).slice(0, 160));
 }

 await setSetting(env, "ig_token", d.access_token);
 await setSetting(env, "ig_token_refreshed_at", String(Date.now()));

 return "refreshed";
}

/* اكتشاف حساب إنستغرام للأعمال المربوط بالصفحة وتخزينه */
async function igBusinessId(env) {
 if (env.IG_BUSINESS_ID) return env.IG_BUSINESS_ID;

 const cached = await getSetting(env, "ig_business_id");

 if (cached) return cached;

 const u = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${pageId(env)}`);

 u.searchParams.set("fields", "instagram_business_account");
 u.searchParams.set("access_token", env.PAGE_ACCESS_TOKEN);

 const r = await fetch(u);
 const d = await r.json().catch(() => ({}));
 const id = d.instagram_business_account?.id;

 if (!id) {
  /* ميّز سبب الفشل: خطأ صلاحيات من Graph مقابل عدم وجود ربط فعلي */
  if (d.error) {
   throw Error(
    "فيسبوك API (" + (d.error.code || "?") + "): " +
    String(d.error.message || "خطأ غير معروف").slice(0, 180)
   );
  }
  throw Error("لا يوجد حساب إنستغرام أعمال مربوط بالصفحة — اربطه من إعدادات الصفحة ← الحسابات المرتبطة");
 }

 await setSetting(env, "ig_business_id", id);

 return id;
}

/* حاوية إنستجرام على مرحلتين: تجهيز (بدون نشر) ثم إطلاق — عشان الفشل في التجهيز ما يسيبش نشر على منصة واحدة */
async function igCreateContainer(env, videoUrl, caption, coverUrl) {
 const { base, token, id: ig } = await igContext(env);

 /* 1) إنشاء حاوية الريلز */
 const mk = await fetch(`${base}/${ig}/media`, {
  method: "POST",
  body: new URLSearchParams({
   media_type: "REELS",
   video_url: videoUrl,
   caption: truncate(caption, 2100),
   share_to_feed: "true",
   ...(coverUrl ? { cover_url: coverUrl } : {}),
   access_token: token
  })
 });
 const md = await mk.json().catch(() => ({}));

 if (!mk.ok || !md.id) {
  throw Error(md.error?.message || "تعذر إنشاء ريل إنستغرام");
 }

 return { creation_id: md.id, base, token };
}

/* كاروسيل إنستجرام: عناصر صور + حاوية كاروسيل (بدون نشر) */
async function igCreateCarousel(env, urls, caption) {
 const { base, token, id: ig } = await igContext(env);
 const children = [];

 for (const u of (urls || []).slice(0, 10)) {
  const r = await fetch(`${base}/${ig}/media`, {
   method: "POST",
   body: new URLSearchParams({ image_url: u, is_carousel_item: "true", access_token: token })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.id) throw Error("تعذر إنشاء عنصر كاروسيل: " + String(d.error?.message || r.status).slice(0, 160));
  children.push(d.id);
 }

 if (children.length < 2) throw Error("الكاروسيل محتاج عنصرين على الأقل");

 const c = await fetch(`${base}/${ig}/media`, {
  method: "POST",
  body: new URLSearchParams({
   media_type: "CAROUSEL",
   children: children.join(","),
   caption: truncate(caption || "", 2200),
   access_token: token
  })
 });
 const cd = await c.json().catch(() => ({}));
 if (!c.ok || !cd.id) throw Error("تعذر إنشاء الكاروسيل: " + String(cd.error?.message || c.status).slice(0, 160));

 return { creation_id: cd.id, children, base, token };
}

async function igWaitReady(env, creationId) {
 const { base, token } = await igContext(env);
 let ready = false;

 /* معالجة ريل إنستغرام ممكن تاخد دقيقتين ونص؛ المهلة القديمة (٦٠ ثانية) كانت بتفشل من غير سبب حقيقي */
 for (let i = 0; i < 50 && !ready; i++) {
  await sleep(3000);

  const st = await fetch(
   `${base}/${creationId}?fields=status_code&access_token=${encodeURIComponent(token)}`
  );
  const sd = await st.json().catch(() => ({}));

  if (sd.status_code === "FINISHED") ready = true;
  if (sd.status_code === "ERROR") throw Error("إنستغرام رفض معالجة الفيديو");
  if (sd.status_code === "EXPIRED") throw Error("انتهت صلاحية حاوية إنستغرام");
 }

 if (!ready) throw Error("انتهت مهلة معالجة فيديو إنستغرام");
 return true;
}

async function igPublishContainer(env, creationId) {
 const { base, token, id: ig } = await igContext(env);
 const pub = await fetch(`${base}/${ig}/media_publish`, {
  method: "POST",
  body: new URLSearchParams({ creation_id: creationId, access_token: token })
 });
 const pd = await pub.json().catch(() => ({}));

 if (!pub.ok || !pd.id) {
  throw Error(pd.error?.message || "فشل نشر الريل على إنستغرام");
 }

 return pd.id;
}

async function publishVideoToInstagram(env, videoUrl, caption, coverUrl) {
 const { creation_id } = await igCreateContainer(env, videoUrl, caption, coverUrl);
 await igWaitReady(env, creation_id);
 return await igPublishContainer(env, creation_id);
}

/* ---------- إكس: رفع فيديو مجزأ ثم تغريدة ---------- */

const xConfigured = env =>
 !!(env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET);

const pct = v => encodeURIComponent(String(v)).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16));

async function hmacSha1Base64(key, msg) {
 const enc = new TextEncoder();
 const k = await crypto.subtle.importKey(
  "raw", enc.encode(key), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]
 );
 const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
 return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

/* توقيع OAuth 1.0a مع إدماج معاملات إضافية (لأوامر الرفع المجزأ) */
async function xAuth(env, method, url, extra = {}) {
 const oauth = {
  oauth_consumer_key: env.X_API_KEY,
  oauth_nonce: crypto.randomUUID().replace(/-/g, ""),
  oauth_signature_method: "HMAC-SHA1",
  oauth_timestamp: Math.floor(Date.now() / 1000),
  oauth_token: env.X_ACCESS_TOKEN,
  oauth_version: "1.0"
 };

 const all = { ...extra, ...oauth };
 const paramString = Object.keys(all).sort()
  .map(k => pct(k) + "=" + pct(all[k])).join("&");

 const base = method.toUpperCase() + "&" + pct(url) + "&" + pct(paramString);
 const key = pct(env.X_API_SECRET) + "&" + pct(env.X_ACCESS_SECRET);

 oauth.oauth_signature = await hmacSha1Base64(key, base);

 return "OAuth " + Object.keys(oauth).sort()
  .map(k => pct(k) + "=\"" + pct(oauth[k]) + "\"").join(", ");
}

async function xVideoCommand(env, url, params, body) {
 const qs = new URLSearchParams(params).toString();
 const full = qs ? url + "?" + qs : url;

 const r = await fetch(full, {
  method: "POST",
  headers: { Authorization: await xAuth(env, "POST", url, params) },
  body
 });

 const text = await r.text();
 let d = {};

 try { d = JSON.parse(text); } catch (e) {}

 if (!r.ok) {
  throw Error(d.error || d.errors?.[0]?.message || text.slice(0, 120) || "خطأ من إكس");
 }

 return d;
}

async function publishVideoToX(env, bytes, text) {
 if (!xConfigured(env)) {
  throw Error("إكس غير مضبوط (X_API_KEY / X_API_SECRET / X_ACCESS_TOKEN / X_ACCESS_SECRET)");
 }

 const up = "https://upload.twitter.com/1.1/media/upload.json";

 /* 1) INIT */
 const init = await xVideoCommand(env, up, {
  command: "INIT",
  total_bytes: String(bytes.byteLength),
  media_type: "video/mp4",
  media_category: "tweet_video"
 });
 const mediaId = init.media_id_string;

 if (!mediaId) throw Error("إكس: فشل INIT لرفع الفيديو");

 /* 2) APPEND على قطع ٤ ميغابايت */
 const CHUNK = 4 * 1024 * 1024;
 let seg = 0;

 for (let off = 0; off < bytes.byteLength; off += CHUNK, seg++) {
  const form = new FormData();

  form.set("command", "APPEND");
  form.set("media_id", mediaId);
  form.set("segment_index", String(seg));
  form.set("media", new Blob([bytes.slice(off, off + CHUNK)], { type: "video/mp4" }), "v.mp4");

  const r = await fetch(up, {
   method: "POST",
   /* معاملات APPEND داخل الجسم multipart فلا تدخل التوقيع */
   headers: { Authorization: await xAuth(env, "POST", up) }
   , body: form
  });

  if (!r.ok) {
   const t = await r.text().catch(() => "");
   throw Error("إكس: فشل APPEND " + seg + " — " + t.slice(0, 120));
  }
 }

 /* 3) FINALIZE */
 const fin = await xVideoCommand(env, up, { command: "FINALIZE", media_id: mediaId });

 /* 4) انتظار المعالجة إن لزم */
 let info = fin.processing_info;

 while (info && info.state !== "succeeded") {
  if (info.state === "failed") {
   throw Error("إكس رفض معالجة الفيديو: " + (info.error?.message || ""));
  }

  await sleep((info.check_after_secs || 5) * 1000);

  const st = await fetch(up + "?command=STATUS&media_id=" + mediaId, {
   headers: { Authorization: await xAuth(env, "GET", up, { command: "STATUS", media_id: mediaId }) }
  });
  const sd = await st.json().catch(() => ({}));

  info = sd.processing_info;
 }

 /* 5) التغريدة */
 const url = "https://api.x.com/2/tweets";

 const r = await fetch(url, {
  method: "POST",
  headers: {
   Authorization: await xAuth(env, "POST", url),
   "Content-Type": "application/json"
  },
  body: JSON.stringify({ text: truncate(text, 270), media: { media_ids: [mediaId] } })
 });
 const d = await r.json().catch(() => ({}));

 if (!r.ok || !d.data?.id) {
  throw Error(d.detail || d.errors?.[0]?.message || d.title || "فشل النشر على إكس");
 }

 return d.data.id;
}

/* ---------- تيك توك: رفع مباشر مجزأ (خاص حتى اعتماد التطبيق) ---------- */

async function ttAccessToken(env) {
 const tok = await getSetting(env, "tt_access_token");
 const exp = Number(await getSetting(env, "tt_access_exp") || 0);

 if (tok && Date.now() < exp - 60000) return tok;

 const refresh = await getSetting(env, "tt_refresh_token");

 if (!refresh) throw Error("تيك توك غير مربوط — اربطه من لوحة التحكم أولاً");

 const r = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
   client_key: env.TT_CLIENT_KEY,
   client_secret: env.TT_CLIENT_SECRET,
   grant_type: "refresh_token",
   refresh_token: refresh
  })
 });
 const d = await r.json().catch(() => ({}));

 if (!r.ok || !d.access_token) {
  throw Error(d.error_description || d.error || "تعذر تجديد توكن تيك توك — أعد الربط");
 }

 await setSetting(env, "tt_access_token", d.access_token);
 await setSetting(env, "tt_access_exp", String(Date.now() + (d.expires_in || 86400) * 1000));

 if (d.refresh_token) {
  await setSetting(env, "tt_refresh_token", d.refresh_token);
  await setSetting(env, "tt_refresh_exp", String(Date.now() + (d.refresh_expires_in || 31536000) * 1000));
 }

 return d.access_token;
}

const ttConfigured = env => !!(env.TT_CLIENT_KEY && env.TT_CLIENT_SECRET);

async function publishVideoToTikTok(env, bytes, title) {
 if (!ttConfigured(env)) throw Error("تيك توك غير مضبوط (TT_CLIENT_KEY / TT_CLIENT_SECRET)");

 const token = await ttAccessToken(env);

 /* مستوى الخصوصية: SELF_ONLY حتى يُعتمد التطبيق من تيك توك */
 const privacy = (await getSetting(env, "tt_privacy")) || "SELF_ONLY";
 const CHUNK = 8 * 1024 * 1024;
 const chunks = Math.max(1, Math.ceil(bytes.byteLength / CHUNK));

 const init = await fetch("https://open.tiktokapis.com/v2/post/publish/video/init/", {
  method: "POST",
  headers: {
   Authorization: "Bearer " + token,
   "Content-Type": "application/json; charset=UTF-8"
  },
  body: JSON.stringify({
   post_info: {
    title: truncate(title || "أقوال", 150),
    privacy_level: privacy,
    disable_duet: false,
    disable_comment: false,
    disable_stitch: false
   },
   source_info: {
    source: "FILE_UPLOAD",
    video_size: bytes.byteLength,
    chunk_size: bytes.byteLength <= CHUNK ? bytes.byteLength : CHUNK,
    total_chunk_count: chunks
   }
  })
 });
 const d = await init.json().catch(() => ({}));

 if (!init.ok || !d.data?.upload_url) {
  throw Error(d.error?.message || "تعذر بدء رفع تيك توك");
 }

 for (let i = 0; i < chunks; i++) {
  const start = i * CHUNK;
  const end = Math.min(start + CHUNK, bytes.byteLength);

  const up = await fetch(d.data.upload_url, {
   method: "PUT",
   headers: {
    "Content-Type": "video/mp4",
    "Content-Range": `bytes ${start}-${end - 1}/${bytes.byteLength}`
   },
   body: bytes.slice(start, end)
  });

  if (!up.ok && up.status !== 201) {
   const t = await up.text().catch(() => "");
   throw Error("تيك توك: فشل رفع القطعة " + (i + 1) + " — " + t.slice(0, 120));
  }
 }

 return d.data.publish_id;
}

/* ---------- التوزيع الموحد للفيديو ---------- */

const VIDEO_NAMES = { youtube: "يوتيوب", instagram: "إنستغرام", x: "إكس", tiktok: "تيك توك" };

/* video = { bytes, url, title, caption } — url مطلوب لإنستغرام فقط */
async function publishVideoPlatforms(env, video) {
 const results = {};
 const funs = {
  youtube: () => publishVideoToYouTube(env, video.bytes, video.title, video.caption),
  instagram: () => {
   if (!video.url) throw Error("إنستغرام يحتاج رابط فيديو عاماً — فعّل تخزين R2 أولاً");
   return publishVideoToInstagram(env, video.url, video.caption);
  },
  x: () => publishVideoToX(env, video.bytes, video.caption || video.title),
  tiktok: () => publishVideoToTikTok(env, video.bytes, video.title || video.caption)
 };

 for (const key of Object.keys(funs)) {
  if (!(await platformEnabled(env, key))) continue;

  try {
   results[key] = { ok: true, id: await funs[key]() };
  } catch (e) {
   results[key] = { ok: false, error: String(e.message || e).slice(0, 300) };
  }
 }

 return results;
}

/* فحص صحة ربط المنصات مع كل دورة ساعية: تنبيه مبكر عند انتهاء التوكن
   (مثلاً انتهاء توكن يوتيوب بعد ٧ أيام في وضع Testing) بدل الفشل الصامت.
   يُنبَّه مرة واحدة لكل عطل حتى يُصلح. */
async function checkVideoPlatformsHealth(env) {

 /* تجديد توكن إنستغرام الطويل قبل انتهائه، مع تنبيه واحد عند الفشل */
 try {
  await refreshIgToken(env);
  await setSetting(env, "health_alerted_instagram", "0");
 } catch (e) {
  if ((await getSetting(env, "health_alerted_instagram")) !== "1") {
   await setSetting(env, "health_alerted_instagram", "1");
   await notify(
    env,
    "⚠️ توكن إنستغرام لم يتجدد\nالسبب: " + String(e.message || e).slice(0, 200) +
    "\nالحل: ولّد توكنًا جديدًا من لوحة مطوري ميتا (API setup with Instagram Login) وأرسله."
   );
  }
 }
 const probes = {
  youtube: {
   name: "يوتيوب",
   ready: async () => ytConfigured(env) && !!(await getSetting(env, "yt_refresh_token")),
   probe: () => ytAccessToken(env)
  },
  tiktok: {
   name: "تيك توك",
   ready: async () => ttConfigured(env) && !!(await getSetting(env, "tt_refresh_token")),
   probe: () => ttAccessToken(env)
  }
 };

 for (const [key, p] of Object.entries(probes)) {
  try {
   if (!(await platformEnabled(env, key)) || !(await p.ready())) continue;

   const flag = "health_alerted_" + key;

   try {
    await p.probe();
    await setSetting(env, flag, "0");
   } catch (e) {
    if ((await getSetting(env, flag)) !== "1") {
     await setSetting(env, flag, "1");
     await notify(
      env,
      "⚠️ ربط " + p.name + " توقف عن العمل\n" +
      "السبب: " + String(e.message || e).slice(0, 200) + "\n" +
      "الحل: لوحة التحكم ← الإعدادات ← رابط «ربط " + p.name + "» من جديد."
     );
    }
   }
  } catch (e) {
   console.log("health " + key + ":", e.message);
  }
 }
}

/* حالة الربط للوحة التحكم */
async function videoPlatformsStatus(env) {
 return {
  youtube: {
   enabled: await platformEnabled(env, "youtube"),
   configured: ytConfigured(env) && !!(await getSetting(env, "yt_refresh_token"))
  },
  instagram: await (async () => {
   const base = { enabled: await platformEnabled(env, "instagram") };
   if (!env.PAGE_ACCESS_TOKEN && !env.IG_TOKEN && !(await getSetting(env, "ig_token"))) {
    return { ...base, configured: false };
   }
   /* اكتشاف الحساب فعليًا حتى تظهر حالة الربط الحقيقية في اللوحة */
   try {
    await igContext(env);
    return { ...base, configured: true };
   } catch (e) {
    return { ...base, configured: false, error: String(e.message || e).slice(0, 160) };
   }
  })(),
  x: { enabled: await platformEnabled(env, "x"), configured: xConfigured(env) },
  tiktok: {
   enabled: await platformEnabled(env, "tiktok"),
   configured: ttConfigured(env) && !!(await getSetting(env, "tt_refresh_token"))
  }
 };
}

export {
 publishVideoPlatforms, videoPlatformsStatus, checkVideoPlatformsHealth,
 publishVideoToYouTube, publishVideoToInstagram, publishVideoToX, publishVideoToTikTok,
 igCreateContainer, igWaitReady, igPublishContainer, igCreateCarousel,
 ytAccessToken, getSetting, setSetting, ytConfigured, ttConfigured, igContext, refreshIgToken
};
