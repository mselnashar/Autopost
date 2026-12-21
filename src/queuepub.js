/* نشر طابور الفيديو بإيصالات لكل منصة (يمنع التكرار)
 * مفتاح خاص PUBLISH_KEY يعمل على هذين المسارين فقط:
 *   POST /api/queue/publish   (x-number, x-description مشفّر، جسم الطلب = mp4)
 *   GET  /api/queue/receipts  (?number= اختياري)
 * كل منصة لها صف في video_receipts: started | ok | failed. صف started بلا نتيجة = غير مؤكد، لا يُعاد النشر تلقائيًا. */
import { json, MAX_REEL_BYTES, GRAPH_VERSION, pageId, stripMd, topicFromContent } from "./config.js";
import { publishReel, publishStagedReel, fbPermalink } from "./facebook.js";
import { publishVideoToYouTube, publishVideoToInstagram, igCreateContainer, igWaitReady, igPublishContainer } from "./video.js";
import { platformEnabled } from "./platforms.js";
import { getGoogleToken, buildBlogHtml, publishBlogPost } from "./blog.js";
import { generateArticle, generateAutoContent } from "./generation.js";
import { findTopicImage, findWorkingImage } from "./images.js";
import { getSetting } from "./video.js";
import { stageVideo, stageImage, deleteMedia } from "./media.js";
import { ensureAutoSchema } from "./db.js";
import { notify, notifyChannel } from "./notify.js";

let ready = false;

async function ensureReceipts(DB) {
 if (ready) return;
 await DB.prepare(
  `CREATE TABLE IF NOT EXISTS video_receipts (
   number INTEGER NOT NULL, platform TEXT NOT NULL, status TEXT NOT NULL,
   remote_id TEXT, error TEXT, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
   PRIMARY KEY (number, platform))`
 ).run();
 await DB.prepare(
  `CREATE TABLE IF NOT EXISTS ig_retries (
   number INTEGER PRIMARY KEY, media_key TEXT, media_url TEXT, description TEXT,
   attempts INTEGER DEFAULT 0, next_at DATETIME, status TEXT DEFAULT 'pending', last_error TEXT, cover_url TEXT)`
 ).run();
 try { await DB.prepare("ALTER TABLE ig_retries ADD COLUMN cover_url TEXT").run(); } catch (e) {}
 /* سجل الطيار: الفيديوهات اللي اترفعت خاصة على أقوال + بصمة الكوفر المقصود */
 await DB.prepare(
  `CREATE TABLE IF NOT EXISTS pilot_uploads (
   video_id TEXT PRIMARY KEY, slot TEXT, cover_sha256 TEXT, cover_set_at DATETIME,
   publish_at DATETIME, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`
 ).run();
 ready = true;
}

/* إعادة محاولة نشر إنستجرام لوحده: الفيديو بيفضل في R2، والكرون كل ١٠ دقايق بيعيد المحاولة
   (٣ محاولات متباعدة: +١٠ و+٢٠ دقيقة بعد الأولى). لو نجحت بيتحدّث الإيصال، ولو فشلت الثلاثة بيوصل إشعار. */
async function queueIgRetry(env, number, staged, description, error, coverUrl) {
 await env.DB.prepare(
  `INSERT INTO ig_retries (number, media_key, media_url, description, attempts, next_at, status, last_error, cover_url)
   VALUES (?,?,?,?,0, datetime('now','+10 minutes'), 'pending', ?, ?)
   ON CONFLICT(number) DO UPDATE SET media_key=excluded.media_key, media_url=excluded.media_url,
   description=excluded.description, next_at=excluded.next_at, status='pending', last_error=excluded.last_error,
   cover_url=excluded.cover_url`
 ).bind(number, staged.key, staged.url, description, String(error || '').slice(0, 300), coverUrl || null).run();
}

export async function processIgRetries(env) {
 await ensureReceipts(env.DB);
 const due = (await env.DB.prepare(
  `SELECT number, media_key, media_url, description, attempts, cover_url FROM ig_retries
   WHERE status='pending' AND next_at <= datetime('now') ORDER BY next_at LIMIT 3`
 ).all()).results || [];

 for (const row of due) {
  try {
   const id = await publishVideoToInstagram(env, row.media_url, row.description || "", row.cover_url || "");
   await env.DB.prepare("UPDATE ig_retries SET status='done', last_error=NULL WHERE number=?").bind(row.number).run();
   await env.DB.prepare("UPDATE video_receipts SET status='ok', remote_id=?, error=NULL, updated_at=CURRENT_TIMESTAMP WHERE number=? AND platform='instagram'").bind(String(id), row.number).run();
   await deleteMedia(env, row.media_key).catch(() => {});
   await notify(env, "✅ إنستجرام: نجحت إعادة المحاولة لفيديو رقم " + row.number).catch(() => {});
  } catch (e) {
   const msg = String(e.message || e).slice(0, 300);
   const attempts = Number(row.attempts || 0) + 1;
   if (attempts >= 3) {
    await env.DB.prepare("UPDATE ig_retries SET status='exhausted', attempts=?, last_error=? WHERE number=?").bind(attempts, msg, row.number).run();
    await env.DB.prepare("UPDATE video_receipts SET status='failed', error=?, updated_at=CURRENT_TIMESTAMP WHERE number=? AND platform='instagram'").bind(msg, row.number).run();
    await deleteMedia(env, row.media_key).catch(() => {});
    await notify(env, "⚠️ إنستجرام: فشلت ٣ محاولات لفيديو رقم " + row.number + " — " + msg.slice(0, 120)).catch(() => {});
   } else {
    await env.DB.prepare("UPDATE ig_retries SET attempts=?, last_error=?, next_at=datetime('now','+20 minutes') WHERE number=?").bind(attempts, msg, row.number).run();
   }
  }
 }
}

function parseJsonLoose(raw) {
 let t = String(raw || "").trim();
 t = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "").trim();
 const i = t.indexOf("{"), j = t.lastIndexOf("}");
 if (i >= 0 && j > i) t = t.slice(i, j + 1);
 return JSON.parse(t);
}

export function queueAuthorized(request, env) {
 const h = request.headers.get("Authorization") || "";
 return !!env.PUBLISH_KEY && h === "Bearer " + env.PUBLISH_KEY;
}

async function receipts(env, number) {
 const q = number
  ? env.DB.prepare("SELECT number,platform,status,remote_id,error,updated_at FROM video_receipts WHERE number=?").bind(number)
  : env.DB.prepare("SELECT number,platform,status,remote_id,error,updated_at FROM video_receipts ORDER BY updated_at DESC LIMIT 100");
 return (await q.all()).results;
}

export async function handleQueue(request, env, url) {
 await ensureReceipts(env.DB);

 if (url.pathname === "/api/queue/receipts" && request.method === "GET") {
  return json({ ok: true, receipts: await receipts(env, Number(url.searchParams.get("number")) || 0) });
 }

 /* تعليق صوتي عربي بجملة واحدة عبر Gemini TTS — بيرجّع WAV جاهز (بيستخدم سر GEMINI_API_KEY الموجود) */
 if (url.pathname === "/api/queue/tts" && request.method === "POST") {
  const body = await request.json().catch(() => ({}));
  const text = String(body.text || "").trim();
  const voice = String(body.voice || "Charon");
  const instructions = String(body.instructions || "").trim().slice(0, 300);
  if (!text || text.length > 600) return json({ ok: false, error: "text مطلوب (٦٠٠ حرف كحد أقصى)" }, 400);
  /* instructions = نبرة الراوي (style prompt) — بتتقدم على النص في نفس الـprompt */
  const prompt = instructions ? instructions + "\n\n" + text : text;
  if (!env.GEMINI_API_KEY) return json({ ok: false, error: "GEMINI_API_KEY غير مضبوط" }, 500);

  const models = ["gemini-2.5-flash-preview-tts", "gemini-2.0-flash-preview-tts", "gemini-2.5-pro-preview-tts"];
  let lastErr = "تعذر التوليد";
  for (const model of models) {
   try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`, {
     method: "POST", headers: { "Content-Type": "application/json" },
     body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } }
     })
    });
    const d = await r.json();
    if (!r.ok) { lastErr = d?.error?.message || ("HTTP " + r.status); continue; }
    const inline = d?.candidates?.[0]?.content?.parts?.find(p => p.inlineData)?.inlineData;
    if (!inline?.data) { lastErr = "مفيش صوت في الرد"; continue; }
    const rate = Number((/rate=(\d+)/.exec(inline.mimeType || "") || [])[1] || 24000);
    const pcm = Uint8Array.from(atob(inline.data), c => c.charCodeAt(0));
    /* لفّ الـPCM في WAV 16-bit mono */
    const header = new ArrayBuffer(44);
    const dv = new DataView(header);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); dv.setUint32(4, 36 + pcm.length, true); w(8, "WAVE"); w(12, "fmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true); w(36, "data"); dv.setUint32(40, pcm.length, true);
    const out = new Uint8Array(44 + pcm.length);
    out.set(new Uint8Array(header), 0); out.set(pcm, 44);
    return new Response(out, { headers: { "Content-Type": "audio/wav", "X-Model": model, "X-Rate": String(rate) } });
   } catch (e) {
    lastErr = String(e.message || e).slice(0, 200);
   }
  }
  return json({ ok: false, error: lastErr }, 502);
 }

 /* فحص حقيقي لأرقام صفحة الإحصائيات: بيرجّع نفس الـJSON اللي الصفحة بتشوفه */
 if (url.pathname === "/api/queue/stats-probe" && request.method === "GET") {
  const { channelStats } = await import("./stats.js");
  try {
   const d = await channelStats(env);
   return json({ ok: true, ...d });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 500);
  }
 }

 /* حذف فيديو من قناة (خانة توكن) — للتنظيف فقط: x-slot, x-video */
 if (url.pathname === "/api/queue/yt-delete" && request.method === "POST") {
  let slot = String(request.headers.get("x-slot") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  const vid = String(request.headers.get("x-video") || "").trim();
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid)) return json({ ok: false, error: "x-video مطلوب" }, 400);
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const r = await fetch("https://www.googleapis.com/youtube/v3/videos?id=" + encodeURIComponent(vid), {
    method: "DELETE", headers: { Authorization: "Bearer " + token } });
   if (r.status === 204) return json({ ok: true, deleted: vid, slot: slot || "main" });
   return json({ ok: false, status: r.status, error: (await r.text()).slice(0, 300) }, 502);
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* رفع فيديو لقناة محددة (خانة توكن): x-slot, x-title, x-description, الجسم = mp4 */
/* تاجات يوتيوب: JSON أو مفصولة بفواصل، بحد ٥٠٠ حرف إجمالي (حد يوتيوب) */
function parseTags(raw) {
 let arr = [];
 const s = String(raw || "").trim();
 if (!s) return arr;
 try { const j = JSON.parse(s); if (Array.isArray(j)) arr = j; } catch (e) { arr = s.split(","); }
 const out = [];
 let total = 0;
 for (let x of arr) {
  const tag = String(x || "").trim().replace(/\s+/g, " ").slice(0, 60);
  if (!tag) continue;
  if (total + tag.length + 1 > 500) break;
  total += tag.length + 1;
  out.push(tag);
 }
 return out.slice(0, 30);
}

 /* ميتاداتا فيديو موجود: POST /api/queue/yt-meta  {videoId, title, description, tags, categoryId, slot} */
 if (url.pathname === "/api/queue/yt-meta" && request.method === "POST") {
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const vid = String(b.videoId || "").trim();
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid)) return json({ ok: false, error: "videoId غير صحيح" }, 400);
  let slot = String(b.slot || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  const tags = Array.isArray(b.tags) ? parseTags(JSON.stringify(b.tags)) : parseTags(b.tags || "");
  const snippet = {};
  if (b.title) snippet.title = String(b.title).slice(0, 100);
  if (b.description != null) snippet.description = String(b.description).slice(0, 4900);
  if (tags.length) snippet.tags = tags;
  if (b.categoryId) snippet.categoryId = String(b.categoryId);
  if (!Object.keys(snippet).length) return json({ ok: false, error: "مفيش تغيير" }, 400);
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const r = await fetch("https://www.googleapis.com/youtube/v3/videos?part=snippet", {
    method: "PUT",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ id: vid, snippet })
   });
   const d = await r.json().catch(() => ({}));
   if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message || "فشل التحديث" }, 502);
   return json({ ok: true, video_id: vid, title: d.snippet?.title, tags: d.snippet?.tags || [] });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* قوائم التشغيل: GET للقراءة، POST للإنشاء، POST /yt-playlist-add للإضافة */
 if (url.pathname === "/api/queue/yt-playlists" && request.method === "GET") {
  let slot = String(url.searchParams.get("slot") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const r = await fetch("https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=50", {
    headers: { Authorization: "Bearer " + token } });
   const d = await r.json().catch(() => ({}));
   if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message }, 502);
   return json({ ok: true, items: (d.items || []).map(x => ({ id: x.id, title: x.snippet?.title, count: x.contentDetails?.itemCount })) });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 if (url.pathname === "/api/queue/yt-playlist" && request.method === "POST") {
  let b = {};
  try { b = await request.json(); } catch (e) {}
  let slot = String(b.slot || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  if (!b.title) return json({ ok: false, error: "title مطلوب" }, 400);
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const r = await fetch("https://www.googleapis.com/youtube/v3/playlists?part=snippet,status", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { title: String(b.title).slice(0, 150), description: String(b.description || "").slice(0, 5000) },
                           status: { privacyStatus: b.privacyStatus || "public" } })
   });
   const d = await r.json().catch(() => ({}));
   if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message || "فشل إنشاء القائمة" }, 502);
   return json({ ok: true, id: d.id, title: d.snippet?.title });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 if (url.pathname === "/api/queue/yt-playlist-add" && request.method === "POST") {
  let b = {};
  try { b = await request.json(); } catch (e) {}
  let slot = String(b.slot || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  if (!b.playlistId || !b.videoId) return json({ ok: false, error: "playlistId و videoId مطلوبين" }, 400);
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const r = await fetch("https://www.googleapis.com/youtube/v3/playlistItems?part=snippet", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { playlistId: b.playlistId, resourceId: { kind: "youtube#video", videoId: b.videoId } } })
   });
   const d = await r.json().catch(() => ({}));
   if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message || "فشلت الإضافة" }, 502);
   return json({ ok: true, item: d.id, playlist: b.playlistId, video: b.videoId });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* قائمة فيديوهات صفحة أقوال (تشخيص): GET /api/queue/fb-videos?limit=100 */
 if (url.pathname === "/api/queue/fb-videos" && request.method === "GET") {
  if (!env.PAGE_ACCESS_TOKEN) return json({ ok: false, error: "PAGE_ACCESS_TOKEN غير مضبوط" }, 500);
  const token = env.PAGE_ACCESS_TOKEN;
  const page = pageId(env);
  const lim = Math.min(Number(url.searchParams.get("limit") || 100), 200);
  const out = [];
  for (const ep of ["videos", "video_reels"]) {
   const u = `https://graph.facebook.com/${GRAPH_VERSION}/${page}/${ep}?fields=id,title,description,created_time&limit=${lim}&access_token=${token}`;
   const d = await fetch(u).then(r => r.json()).catch(() => ({}));
   for (const v of (d.data || [])) out.push({ id: v.id, kind: ep, created: v.created_time,
    text: (String(v.title || "") + " | " + String(v.description || "")).replace(/\s+/g, " ").slice(0, 160) });
  }
  return json({ ok: true, count: out.length, items: out });
 }

 /* مصغرة فيديو على صفحة أقوال: POST /api/queue/fb-thumb
    x-match = جزء من عنوان/وصف الفيديو، الجسم = صورة JPEG */
 if (url.pathname === "/api/queue/fb-thumb" && request.method === "POST") {
  let match = "";
  try { match = decodeURIComponent(request.headers.get("x-match") || ""); } catch (e) { match = String(request.headers.get("x-match") || ""); }
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ ok: false, error: "صورة فاضية" }, 400);
  if (!env.PAGE_ACCESS_TOKEN) return json({ ok: false, error: "PAGE_ACCESS_TOKEN غير مضبوط" }, 500);
  const token = env.PAGE_ACCESS_TOKEN;
  const page = pageId(env);
  const norm = s => String(s || "").replace(/\s+/g, " ").trim();
  const directId = String(request.headers.get("x-video-id") || "").trim();
  let hits = [];
  if (directId) hits = [{ id: directId, kind: "direct", title: "", created: "" }];
  try {
   for (const ep of ["videos", "video_reels"]) {
    const u = `https://graph.facebook.com/${GRAPH_VERSION}/${page}/${ep}?fields=id,title,description,created_time&limit=100&access_token=${token}`;
    const d = await fetch(u).then(r => r.json()).catch(() => ({}));
    for (const v of (d.data || [])) {
     const txt = norm(v.title) + " " + norm(v.description);
     if (match && txt.includes(match)) hits.push({ id: v.id, kind: ep, title: norm(v.title).slice(0, 60), created: v.created_time });
    }
   }
  } catch (e) {
   if (!directId) return json({ ok: false, error: "list: " + String(e.message || e).slice(0, 200) }, 502);
  }
  if (!hits.length) return json({ ok: false, error: "مش لاقي فيديو مطابق على الصفحة", match }, 404);
  const out = [];
  for (const h of hits.slice(0, 3)) {
   const form = new FormData();
   form.append("source", new Blob([bytes], { type: "image/jpeg" }), "thumb.jpg");
   form.append("is_preferred", "true");
   form.append("access_token", token);
   const r = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${h.id}/thumbnails`, { method: "POST", body: form });
   const d = await r.json().catch(() => ({}));
   out.push({ id: h.id, kind: h.kind, title: h.title, ok: r.ok && !d.error, http: r.status, error: d.error?.message });
  }
  return json({ ok: out.some(x => x.ok), tried: out.length, results: out });
 }

 /* شيل فيديو من قائمة: POST /api/queue/yt-playlist-remove {playlistId, videoId} */
 if (url.pathname === "/api/queue/yt-playlist-remove" && request.method === "POST") {
  let b = {};
  try { b = await request.json(); } catch (e) {}
  let slot = String(b.slot || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  if (!b.playlistId || !b.videoId) return json({ ok: false, error: "playlistId و videoId مطلوبين" }, 400);
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const lr = await fetch("https://www.googleapis.com/youtube/v3/playlistItems?part=id&playlistId=" +
    encodeURIComponent(b.playlistId) + "&videoId=" + encodeURIComponent(b.videoId), { headers: { Authorization: "Bearer " + token } });
   const ld = await lr.json().catch(() => ({}));
   const item = (ld.items || [])[0];
   if (!item) return json({ ok: true, note: "الفيديو مش في القائمة", playlist: b.playlistId, video: b.videoId });
   const r = await fetch("https://www.googleapis.com/youtube/v3/playlistItems?id=" + encodeURIComponent(item.id),
    { method: "DELETE", headers: { Authorization: "Bearer " + token } });
   if (r.status === 204) return json({ ok: true, removed: b.videoId, playlist: b.playlistId });
   return json({ ok: false, http: r.status, error: (await r.text()).slice(0, 200) }, 502);
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* قراءة حالة فيديوهات كاملة (خصوصية/معالجة/صور مصغّرة): GET /api/queue/yt-info?ids=a,b */
 /* نشر فيديو عادي على الصفحة (مش ريل) — POST /api/queue/fb-video
    الجسم = mp4. الهيدرز: x-number (إلزامي)، x-description (مشفّر)، x-cover-url أو x-cover-key.
    بيستخدمه مسار بديل لما فيسبوك يرفض الريل. بيسجل الإيصال بنفسه. */
 if (url.pathname === "/api/queue/fb-video" && request.method === "POST") {
  const number = Number(request.headers.get("x-number"));
  if (!Number.isInteger(number) || number < 1) return json({ ok: false, error: "x-number مطلوب" }, 400);
  let description = "";
  try { description = decodeURIComponent(request.headers.get("x-description") || ""); } catch (e) { description = String(request.headers.get("x-description") || ""); }
  const coverUrl = String(request.headers.get("x-cover-url") || "").trim();
  const coverKey = String(request.headers.get("x-cover-key") || "").trim();
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_REEL_BYTES) return json({ ok: false, error: "حجم الفيديو غير صالح" }, 400);
  if (!env.PAGE_ACCESS_TOKEN) return json({ ok: false, error: "PAGE_ACCESS_TOKEN غير مضبوط" }, 500);

  /* x-kind: reel-first — نجرّب الريل الأول، ولو فيسبوك رفضه ننزل فيديو عادي على الصفحة.
     القاعدة (الأب ١٩ ديسمبر): ممنوع سلوت يعدي فاضي وممنوع الفيديو يضيع. */
  let reelError = null;

  if (String(request.headers.get("x-kind") || "") === "reel-first") {
   try {
    const { publishReel } = await import("./facebook.js");
    const reelId = await publishReel(env, bytes, description.slice(0, 800), coverUrl, coverKey ? { coverKey } : undefined);
    await env.DB.prepare("INSERT INTO video_receipts (number,platform,status,remote_id) VALUES (?,?, 'ok', ?) ON CONFLICT(number,platform) DO UPDATE SET status='ok', remote_id=excluded.remote_id, error=NULL, updated_at=CURRENT_TIMESTAMP").bind(number, "facebook", String(reelId)).run().catch(() => {});
    return json({ ok: true, id: String(reelId), number, kind: "reel", url: "https://www.facebook.com/reel/" + String(reelId) });
   } catch (e) {
    reelError = String(e.message || e).slice(0, 300);
    console.log("reel rejected, falling back to page video:", reelError);
   }
  }

  try {
   const form = new FormData();
   form.append("description", description.slice(0, 800));
   form.append("access_token", env.PAGE_ACCESS_TOKEN);
   form.append("source", new Blob([bytes], { type: "video/mp4" }), "video.mp4");
   if (coverKey && env.MEDIA) {
    const obj = await env.MEDIA.get(coverKey);
    if (obj) form.append("thumb", new Blob([await obj.arrayBuffer()], { type: obj.httpMetadata?.contentType || "image/jpeg" }), "thumb.jpg");
   } else if (coverUrl) {
    const img = await fetch(coverUrl);
    if (img.ok) form.append("thumb", await img.blob(), "thumb.jpg");
   }
   const r = await fetch(`https://graph-video.facebook.com/${GRAPH_VERSION}/${pageId(env)}/videos`, { method: "POST", body: form });
   const d = await r.json().catch(() => ({}));
   if (!r.ok || !d.id) return json({ ok: false, http: r.status, error: (d.error?.message || JSON.stringify(d)).slice(0, 300) }, 502);
   await env.DB.prepare("INSERT INTO video_receipts (number,platform,status,remote_id) VALUES (?,?, 'ok', ?) ON CONFLICT(number,platform) DO UPDATE SET status='ok', remote_id=excluded.remote_id, error=NULL, updated_at=CURRENT_TIMESTAMP").bind(number, "facebook", String(d.id)).run().catch(() => {});
   return json({ ok: true, id: String(d.id), number, kind: "video", reel_error: reelError, permalink: "https://www.facebook.com/" + String(d.id) });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 if (url.pathname === "/api/queue/yt-info" && request.method === "GET") {
  const ids = String(url.searchParams.get("ids") || "").split(",").map(s => s.trim()).filter(Boolean).slice(0, 50);
  if (!ids.length) return json({ ok: false, error: "ids مطلوب" }, 400);
  let slot = String(url.searchParams.get("slot") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const r = await fetch("https://www.googleapis.com/youtube/v3/videos?part=snippet,status,contentDetails,processingDetails,fileDetails&id=" + encodeURIComponent(ids.join(",")), { headers: { Authorization: "Bearer " + token } });
   const d = await r.json().catch(() => ({}));
   if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message }, 502);
   return json({ ok: true, items: (d.items || []).map(x => ({
    id: x.id, title: x.snippet?.title, publishedAt: x.snippet?.publishedAt,
    channelId: x.snippet?.channelId || null, channelTitle: x.snippet?.channelTitle || null,
    privacy: x.status?.privacyStatus, uploadStatus: x.status?.uploadStatus,
    publishAt: x.status?.publishAt || null, rejectionReason: x.status?.rejectionReason || null,
    failureReason: x.status?.failureReason || null, license: x.status?.license,
    embeddable: x.status?.embeddable, madeForKids: x.status?.madeForKids,
    duration: x.contentDetails?.duration, licensedContent: x.contentDetails?.licensedContent,
    definition: x.contentDetails?.definition || null, dimension: x.contentDetails?.dimension || null,
    caption: x.contentDetails?.caption || null,
    fileDetails: x.fileDetails ? { durationMs: x.fileDetails.durationMs, size: x.fileDetails.fileSize, container: x.fileDetails.container,
      videoStreams: (x.fileDetails.videoStreams || []).map(v => ({ w: v.widthPixels, h: v.heightPixels, fps: v.frameRate, bitrate: v.bitrateBps, codec: v.codec, rotation: v.rotation })),
      audioStreams: (x.fileDetails.audioStreams || []).map(a => ({ channels: a.channelCount, bitrate: a.bitrateBps, codec: a.codec, sampleRate: a.sampleRateHertz })) } : null,
    processingStatus: x.processingDetails?.processingStatus || null,
    processingProgress: x.processingDetails?.processingProgress || null,
    regionRestriction: x.contentDetails?.regionRestriction || null,
    thumbnails: Object.fromEntries(Object.entries(x.snippet?.thumbnails || {}).map(([k, v]) => [k, { url: v.url, w: v.width, h: v.height }]))
   })) });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* قراءة فيديوهات (نسخة احتياطية للميتاداتا): GET /api/queue/yt-videos?ids=a,b,c */
 if (url.pathname === "/api/queue/yt-videos" && request.method === "GET") {
  const ids = String(url.searchParams.get("ids") || "").split(",").map(s => s.trim()).filter(Boolean).slice(0, 50);
  if (!ids.length) return json({ ok: false, error: "ids مطلوب" }, 400);
  let slot = String(url.searchParams.get("slot") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const r = await fetch("https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=" + encodeURIComponent(ids.join(",")), {
    headers: { Authorization: "Bearer " + token } });
   const d = await r.json().catch(() => ({}));
   if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message }, 502);
   return json({ ok: true, items: (d.items || []).map(x => ({
    id: x.id, title: x.snippet?.title, description: x.snippet?.description, tags: x.snippet?.tags || [],
    categoryId: x.snippet?.categoryId, publishedAt: x.snippet?.publishedAt,
    views: Number(x.statistics?.viewCount || 0), likes: Number(x.statistics?.likeCount || 0) })) });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* حاوية إنستجرام: POST /api/queue/ig-container — تجهيز بدون نشر (الجسم mp4، الهيدرز: x-description, x-cover-url) */
 if (url.pathname === "/api/queue/ig-container" && request.method === "POST") {
  let desc = "";
  try { desc = decodeURIComponent(String(request.headers.get("x-description") || "")); } catch (e) { desc = String(request.headers.get("x-description") || ""); }
  const cover = String(request.headers.get("x-cover-url") || "").trim();
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_REEL_BYTES) return json({ ok: false, error: "حجم الفيديو غير صالح" }, 400);
  try {
   const staged = await stageVideo(env, url.origin, bytes, "mp4");
   const { creation_id } = await igCreateContainer(env, staged.url, desc, cover);
   await igWaitReady(env, creation_id);
   return json({ ok: true, ready: true, creation_id, media_key: staged.key, media_url: staged.url });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* إطلاق حاوية إنستجرام جاهزة: POST /api/queue/ig-release (x-creation-id, x-number اختياري, x-media-key اختياري) */
 if (url.pathname === "/api/queue/ig-release" && request.method === "POST") {
  const cid = String(request.headers.get("x-creation-id") || "").trim();
  if (!/^[0-9]+$/.test(cid)) return json({ ok: false, error: "x-creation-id مطلوب" }, 400);
  const num = Number(request.headers.get("x-number") || 0);
  const mkey = String(request.headers.get("x-media-key") || "").trim();
  try {
   const id = await igPublishContainer(env, cid);
   if (Number.isInteger(num) && num > 0) {
    await env.DB.prepare("UPDATE video_receipts SET status='ok',remote_id=?,error=NULL,updated_at=CURRENT_TIMESTAMP WHERE number=? AND platform='instagram'").bind(String(id), num).run().catch(() => {});
   }
   if (mkey) await deleteMedia(env, mkey).catch(() => {});
   return json({ ok: true, media_id: id });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* تحديث وصف مسودة (قبل النشر فقط): POST /api/queue/fb-video-desc (x-video-id, x-description) */
 if (url.pathname === "/api/queue/fb-video-desc" && request.method === "POST") {
  const vid = String(request.headers.get("x-video-id") || "").trim();
  if (!/^[0-9]+$/.test(vid)) return json({ ok: false, error: "x-video-id مطلوب" }, 400);
  if (!env.PAGE_ACCESS_TOKEN) return json({ ok: false, error: "لا يوجد توكن صفحة" }, 500);
  let desc = "";
  try { desc = decodeURIComponent(String(request.headers.get("x-description") || "")); } catch (e) { desc = String(request.headers.get("x-description") || ""); }
  const tok = encodeURIComponent(env.PAGE_ACCESS_TOKEN);
  const w = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${vid}`, {
   method: "POST",
   body: new URLSearchParams({ description: desc, access_token: env.PAGE_ACCESS_TOKEN })
  });
  const wd = await w.json().catch(() => ({}));
  const r = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${vid}?fields=description,thumbnails{uri,is_preferred}&access_token=${tok}`);
  const d = await r.json().catch(() => ({}));
  const th = (d.thumbnails && d.thumbnails.data) || [];
  const now = String(d.description || "");
  return json({
   ok: !d.error && now.trim() === desc.trim(),
   write_error: wd.error ? String(wd.error.message || "").slice(0, 200) : undefined,
   read_error: d.error ? String(d.error.message || "").slice(0, 200) : undefined,
   description: now.slice(0, 400),
   matches: now.trim() === desc.trim(),
   preferred_thumb: (th.find(x => x.is_preferred) || {}).uri
  });
 }

 /* مسودات فيسبوك (بدون تعديل): GET /api/queue/fb-drafts */
 if (url.pathname === "/api/queue/fb-drafts" && request.method === "GET") {
  if (!env.PAGE_ACCESS_TOKEN) return json({ ok: false, error: "لا يوجد توكن صفحة" }, 500);
  const pid = pageId(env);
  const tok = encodeURIComponent(env.PAGE_ACCESS_TOKEN);
  const out = {};
  for (const [k, q] of Object.entries({
   unpublished: `https://graph.facebook.com/${GRAPH_VERSION}/${pid}/videos?published=false&fields=id,created_time,status,description&limit=25&access_token=${tok}`,
   recent: `https://graph.facebook.com/${GRAPH_VERSION}/${pid}/videos?fields=id,created_time,status&limit=5&access_token=${tok}`
  })) {
   try {
    const r = await fetch(q);
    const d = await r.json();
    out[k] = d.error ? { error: String(d.error.message || "").slice(0, 200) } : { count: (d.data || []).length, items: (d.data || []).map(v => ({ id: v.id, created: v.created_time, status: v.status && v.status.video_status })) };
   } catch (e) { out[k] = { error: String(e.message || e).slice(0, 200) }; }
  }
  return json({ ok: true, ...out });
 }

 /* نشر مسودة ريل جاهزة: POST /api/queue/fb-reel-publish (x-video-id) */
 if (url.pathname === "/api/queue/fb-reel-publish" && request.method === "POST") {
  const vid = String(request.headers.get("x-video-id") || "").trim();
  if (!/^[0-9]+$/.test(vid)) return json({ ok: false, error: "x-video-id مطلوب" }, 400);
  const desc = decodeURIComponent(String(request.headers.get("x-description") || "")).slice(0, 800);
  try {
   const id = await publishStagedReel(env, vid, desc);
   const num = Number(request.headers.get("x-number") || 0);
   if (Number.isInteger(num) && num > 0) {
    await env.DB.prepare("UPDATE video_receipts SET status='ok',remote_id=?,error=NULL,updated_at=CURRENT_TIMESTAMP WHERE number=? AND platform='facebook'").bind(id, num).run().catch(() => {});
   }
   return json({ ok: true, video_id: id, url: "https://www.facebook.com/reel/" + id });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* كوفر الريلز: POST /api/queue/cover — الجسم صورة JPEG/PNG، بيرجّع رابط عام */
 if (url.pathname === "/api/queue/cover" && request.method === "POST") {
  const mime = String(request.headers.get("content-type") || "image/jpeg").split(";")[0];
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ ok: false, error: "صورة فاضية" }, 400);
  if (bytes.byteLength > 8388608) return json({ ok: false, error: "الصورة أكبر من 8MB" }, 400);
  if (!/^image\/(jpeg|png)$/.test(mime)) return json({ ok: false, error: "لازم JPEG أو PNG" }, 400);
  try {
   const staged = await stageImage(env, url.origin, bytes, mime === "image/png" ? "png" : "jpg");
   return json({ ok: true, key: staged.key, url: staged.url });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 if (url.pathname === "/api/queue/yt-upload" && request.method === "POST") {
  let slot = String(request.headers.get("x-slot") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  let title = "", description = "";
  try { title = decodeURIComponent(request.headers.get("x-title") || ""); } catch (e) {}
  try { description = decodeURIComponent(request.headers.get("x-description") || ""); } catch (e) {}
  let tagsRaw = "";
  try { tagsRaw = decodeURIComponent(request.headers.get("x-tags") || ""); } catch (e) { tagsRaw = String(request.headers.get("x-tags") || ""); }
  const tags = parseTags(tagsRaw);
  /* pilot: رفع خاص اختياري — مسموح لقناة أقوال بس، والافتراضي زي ما هو (عام) */
  const privacyReq = String(request.headers.get("x-privacy") || "").toLowerCase().trim();
  if (privacyReq && privacyReq !== "private") return json({ ok: false, error: "x-privacy المسموح: private فقط" }, 400);
  /* الرفع الخاص مسموح لأقوال وخانة techhouse (سلسلة تيك هاوس الجديدة بتتجدول) */
  if (privacyReq === "private" && slot !== "" && slot !== "techhouse") return json({ ok: false, error: "الرفع الخاص مقصور على قناة أقوال وخانة techhouse" }, 400);
  const coverSha = String(request.headers.get("x-cover-sha256") || "").toLowerCase().trim();
  if (privacyReq === "private" && !/^[0-9a-f]{64}$/.test(coverSha)) {
   return json({ ok: false, error: "الرفع الخاص لازم x-cover-sha256 (بصمة الكوفر المقصود)" }, 400);
  }
  /* حارس القناة (قرار ١٩ ديسمبر) — صارم/fail-closed:
     كل رفع لازم يعلن ID القناة المتوقعة. قناة مختلفة = وقف. مش قادر أقرأ القناة = وقف كمان.
     الاستثناء الوحيد: رفع private مسموح يعدي وهو مش متأكد، ويتسجل، وما ينشرش قبل التأكيد. */
  const expectedChannel = String(request.headers.get("x-expected-channel") || "").trim();
  if (!/^UC[A-Za-z0-9_-]{20,26}$/.test(expectedChannel)) {
   return json({ ok: false, code: "channel-not-declared",
                 error: "x-expected-channel مطلوب (ID القناة المتوقعة) — مفيش رفع من غير تأكيد قناة" }, 400);
  }
  let chActual = null, chActualName = "", chErr = "";
  try {
   const { ytAccessToken } = await import("./video.js");
   const t0 = await ytAccessToken(env, slot);
   const cr = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { Authorization: "Bearer " + t0 } });
   const cd = await cr.json().catch(() => ({}));
   chActual = cd.items?.[0]?.id || null;
   chActualName = cd.items?.[0]?.snippet?.title || "";
   if (!chActual) chErr = cd.error?.message || ("http " + cr.status);
  } catch (e) { chErr = String(e.message || e).slice(0, 200); }
  try {
   await env.DB.prepare("CREATE TABLE IF NOT EXISTS channel_checks (id INTEGER PRIMARY KEY AUTOINCREMENT, video_id TEXT, slot TEXT, expected TEXT, actual TEXT, actual_name TEXT, action TEXT, at TEXT)").run();
   await env.DB.prepare("INSERT INTO channel_checks (video_id, slot, expected, actual, actual_name, action, at) VALUES (?,?,?,?,?,?,?)")
    .bind(null, slot || "main", expectedChannel, chActual, chActualName || chErr,
          chActual ? (chActual === expectedChannel ? "confirmed" : "mismatch") : (privacyReq === "private" ? "private-unverified" : "unreadable"),
          new Date().toISOString()).run();
  } catch (e) { /* اللوج مش بيمنع الرفع */ }
  if (chActual && chActual !== expectedChannel) {
   return json({ ok: false, code: "channel-mismatch", actual: chActual, actual_name: chActualName,
                 error: "القناة غلط: الخانة «" + (slot || "main") + "» على «" + chActualName + "» (" + chActual + ") والمطلوب " + expectedChannel + " — وقفت من غير رفع" }, 409);
  }
  if (!chActual && privacyReq !== "private") {
   return json({ ok: false, code: "channel-unreadable",
                 error: "مش قادر أتأكد من القناة (" + chErr + ") — وقفت من غير رفع" }, 409);
  }
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ ok: false, error: "ملف فاضي" }, 400);
  if (!title) return json({ ok: false, error: "x-title مطلوب" }, 400);
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const meta = {
    snippet: { title: title.slice(0, 100), description: description.slice(0, 4900), categoryId: "27", defaultLanguage: "ar",
               ...(tags.length ? { tags } : {}) },
    status: { privacyStatus: privacyReq === "private" ? "private" : "public", selfDeclaredMadeForKids: false }
   };
   const init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": "video/mp4", "X-Upload-Content-Length": String(bytes.byteLength) },
    body: JSON.stringify(meta)
   });
   if (!init.ok) return json({ ok: false, error: "init " + init.status + ": " + (await init.text()).slice(0, 200) }, 502);
   const uploadUrl = init.headers.get("location");
   const up = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Length": String(bytes.byteLength) }, body: bytes });
   const ud = await up.json().catch(() => ({}));
   if (!up.ok || !ud.id) return json({ ok: false, error: "upload " + up.status + ": " + JSON.stringify(ud).slice(0, 300) }, 502);
   if (privacyReq === "private") {
    try {
     await env.DB.prepare("INSERT INTO pilot_uploads (video_id, slot, cover_sha256) VALUES (?,?,?)").bind(ud.id, slot || "main", coverSha).run();
    } catch (e) {
     return json({ ok: false, error: "الفيديو اترفع خاص بس التسجيل في سجل الطيار فشل — مش هيتجدول: " + String(e.message || e).slice(0, 120), video_id: ud.id }, 502);
    }
   }
   return json({ ok: true, slot: slot || "main", video_id: ud.id, url: "https://youtu.be/" + ud.id, title, privacy: privacyReq || "public" });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* pilot: حالة فيديو موجود — POST /api/queue/yt-status {videoId, publishAt?} أو {videoId, privacy:"public"}
    أقوال فقط، على فيديو موجود بالفعل (مفيش رفع)، ومحتاج x-confirm-video-id مطابق */
 if (url.pathname === "/api/queue/yt-status" && request.method === "POST") {
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const vid = String(b.videoId || "").trim();
  const confirm = String(request.headers.get("x-confirm-video-id") || "").trim();
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid)) return json({ ok: false, error: "videoId غير صحيح" }, 400);
  if (confirm !== vid) return json({ ok: false, error: "x-confirm-video-id لازم يطابق videoId" }, 400);
  const slot = String(b.slot || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot !== "" && slot !== "main" && slot !== "techhouse") return json({ ok: false, error: "تغيير الحالة مقصور على قناتي أقوال وtechhouse" }, 400);
  /* لازم يكون فيديو مسجّل من الرفع الخاص للطيار، والكوفر المقصود اتثبت عليه بالفعل */
  let pilot = null;
  try {
   pilot = await env.DB.prepare("SELECT video_id, slot, cover_sha256, cover_set_at, publish_at FROM pilot_uploads WHERE video_id=?").bind(vid).first();
  } catch (e) { pilot = null; }
  if (!pilot) return json({ ok: false, error: "الفيديو ده مش من رفع الطيار الخاص على أقوال — مرفوض" }, 403);
  if (!pilot.cover_set_at) return json({ ok: false, error: "الكوفر المقصود ما اتثبتش على الفيديو ده — وقف" }, 409);
  /* إعادة جدولة: مسموحة بس بطلب صريح x-allow-reschedule: 1 على فيديو طيار كوڤره متثبت وprivate،
     وبتنقل الموعد لفترة تانية (مش بتنشر عام). من غير الهيدر ده السلوك القديم زي ما هو. */
  const allowReschedule = String(request.headers.get("x-allow-reschedule") || "").trim() === "1";
  if (pilot.publish_at && !allowReschedule) return json({ ok: false, error: "الفيديو ده اتجدول خلاص — مفيش تغيير تاني", publish_at: pilot.publish_at }, 409);
  const publishAt = String(b.publishAt || "").trim();
  const toPublic = String(b.privacy || "").toLowerCase() === "public";
  if (!publishAt && !toPublic) return json({ ok: false, error: "مطلوب publishAt أو privacy=public" }, 400);
  if (publishAt && toPublic) return json({ ok: false, error: "اختار واحد: جدولة أو نشر فوري" }, 400);
  if (pilot.publish_at && !publishAt) return json({ ok: false, error: "إعادة الجدولة لازم publishAt — مفيش نشر فوري على فيديو متجدول" }, 400);
  if (publishAt) {
   const when = Date.parse(publishAt);
   if (!Number.isFinite(when)) return json({ ok: false, error: "publishAt مش تاريخ صحيح" }, 400);
   if (when < Date.now() + 60 * 1000) return json({ ok: false, error: "publishAt لازم يكون في المستقبل" }, 400);
  }
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot === "main" ? "" : slot);
   const cur = await fetch("https://www.googleapis.com/youtube/v3/videos?part=status,snippet&id=" + encodeURIComponent(vid), { headers: { Authorization: "Bearer " + token } });
   const cd = await cur.json().catch(() => ({}));
   const item = (cd.items || [])[0];
   if (!item) return json({ ok: false, error: "الفيديو مش موجود على قناة أقوال: " + vid }, 404);
   const cs = item.status || {};
   if (cs.privacyStatus !== "private") return json({ ok: false, error: "الفيديو مش private (" + cs.privacyStatus + ") — مش هنغيّر حالته" }, 409);
   const status = {
    privacyStatus: publishAt ? "private" : "public",
    selfDeclaredMadeForKids: !!cs.selfDeclaredMadeForKids,
    embeddable: cs.embeddable !== false,
    license: cs.license || "youtube",
    publicStatsViewable: cs.publicStatsViewable !== false
   };
   if (publishAt) status.publishAt = new Date(publishAt).toISOString();
   if (typeof b.containsSyntheticMedia === "boolean") status.containsSyntheticMedia = b.containsSyntheticMedia;
   const r = await fetch("https://www.googleapis.com/youtube/v3/videos?part=status", {
    method: "PUT",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ id: vid, status })
   });
   const d = await r.json().catch(() => ({}));
   if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message || "فشل التحديث" }, 502);
   await env.DB.prepare("UPDATE pilot_uploads SET publish_at=? WHERE video_id=?").bind(d.status?.publishAt || new Date().toISOString(), vid).run().catch(() => {});
   return json({ ok: true, video_id: vid, privacy: d.status?.privacyStatus, publish_at: d.status?.publishAt || null });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* صورة مصغرة ليوتيوب — POST /api/queue/yt-thumb (x-video-id, x-slot، الجسم = صورة JPEG/PNG) */
 if (url.pathname === "/api/queue/yt-thumb" && request.method === "POST") {
  let slot = String(request.headers.get("x-slot") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  const videoId = String(request.headers.get("x-video-id") || "").trim();
  const mime = String(request.headers.get("content-type") || "image/jpeg").split(";")[0];
  const bytes = await request.arrayBuffer();
  if (!videoId) return json({ ok: false, error: "x-video-id مطلوب" }, 400);
  if (!bytes.byteLength) return json({ ok: false, error: "صورة فاضية" }, 400);
  if (bytes.byteLength > 2097152) return json({ ok: false, error: "الصورة أكبر من 2MB (حد يوتيوب)" }, 400);
  /* لو الفيديو من رفع الطيار: الكوفر لازم يطابق البصمة المسجلة قبل أي إرسال ليوتيوب */
  let pilotRow = null;
  try {
   pilotRow = await env.DB.prepare("SELECT video_id, cover_sha256, cover_set_at FROM pilot_uploads WHERE video_id=?").bind(videoId).first();
  } catch (e) { pilotRow = null; }
  if (pilotRow) {
   const digest = await crypto.subtle.digest("SHA-256", bytes);
   const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
   if (!pilotRow.cover_sha256 || hex !== pilotRow.cover_sha256) {
    return json({ ok: false, error: "كوفر مختلف عن الكوفر المسجّل للطيار — مرفوض قبل الإرسال" }, 409);
   }
  }
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const r = await fetch(
    "https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=" + encodeURIComponent(videoId) + "&uploadType=media",
    { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": mime }, body: bytes }
   );
   const text = await r.text();
   let parsed = null;
   try { parsed = JSON.parse(text); } catch (e) {}
   if (r.ok && pilotRow) {
    await env.DB.prepare("UPDATE pilot_uploads SET cover_set_at=CURRENT_TIMESTAMP WHERE video_id=?").bind(videoId).run().catch(() => {});
   }
   return json({ ok: r.ok, http: r.status, slot: slot || "main", video_id: videoId, pilot: !!pilotRow, google: parsed, raw: String(text).slice(0, 1200) }, r.ok ? 200 : 502);
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* استعلامات صور إنجليزية لكل جملة (Gemini) — عشان الصورة تعبّر عن معنى الجملة */
 if (url.pathname === "/api/queue/image-queries" && request.method === "POST") {
  const body = await request.json().catch(() => ({}));
  const sentences = Array.isArray(body.sentences) ? body.sentences.map(x => String(x)).slice(0, 20) : [];
  if (!sentences.length) return json({ ok: false, error: "sentences مطلوبة" }, 400);
  try {
   const { geminiText } = await import("./gemini.js");
   const system =
    "You pick photo search queries for a short Arabic history video. For each sentence give ONE short English " +
    "Wikimedia Commons search query (2-4 words) that depicts what the sentence SAYS: a concrete scene, object, " +
    "person or place. Never an abstract concept, never a map, never a logo, never a flag.";
   const prompt =
    "Topic: " + String(body.topic || "") + "\nSentences:\n" +
    sentences.map((x, i) => (i + 1) + ". " + x).join("\n") +
    "\n\nReturn strict JSON only: {\"queries\":[\"...\"]} with exactly " + sentences.length + " items, same order.";
   const raw = await geminiText(env, system, prompt, 900, 0.4);
   const parsed = parseJsonLoose(raw);
   const queries = (parsed.queries || []).map(q => String(q).slice(0, 80));
   if (queries.length !== sentences.length) throw Error("عدد الاستعلامات مش مطابق");
   return json({ ok: true, queries });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 200) }, 502);
  }
 }

 /* إعادة صياغة الجمل لقواعد النشر: أول جملة تفصيلة ملموسة بدون تمهيد + الأرقام بالحروف */
 if (url.pathname === "/api/queue/rewrite-sentences" && request.method === "POST") {
  const body = await request.json().catch(() => ({}));
  const sentences = Array.isArray(body.sentences) ? body.sentences.map(x => String(x)).slice(0, 12) : [];
  if (!sentences.length) return json({ ok: false, error: "sentences مطلوبة" }, 400);
  try {
   const { geminiText } = await import("./gemini.js");
   const system =
    "أنت محرر فيديوهات تاريخية عربية. بتعيد صياغة جمل فيديو قصير بشرطين صارمين: " +
    "(١) الجملة الأولى تبدأ بتفصيلة ملموسة أو غريبة (رقم محسوس، مشهد، شيء غريب) بدون أي تمهيد أو تعريف أو مقدمة — " +
    "ممنوع تبدأ بـ«في مثل هذا اليوم» أو «هل تعلم» أو «في عام» أو «يعتبر» أو «تعد». " +
    "(٢) كل الأرقام مكتوبة بالحروف العربية. حافظ على نفس المعنى ونفس عدد الجمل ونفس الترتيب، وخلي كل جملة قصيرة (٨–١٨ كلمة).";
   const prompt = "الموضوع: " + String(body.topic || "") + "\nالجمل:\n" +
    sentences.map((x, i) => (i + 1) + ". " + x).join("\n") +
    "\n\nأرجع JSON فقط: {\"sentences\":[\"...\"]} بنفس العدد والترتيب.";
   let lastErr = "تعذرت الصياغة";
   for (let attempt = 0; attempt < 3; attempt++) {
    try {
     const raw = await geminiText(env, system, prompt, 1200, 0.5);
     const parsed = parseJsonLoose(raw);
     const out = (parsed.sentences || []).map(x => String(x).trim()).filter(Boolean);
     if (out.length === sentences.length) return json({ ok: true, sentences: out, attempts: attempt + 1 });
     lastErr = "عدد الجمل مش مطابق (" + out.length + "/" + sentences.length + ")";
    } catch (e) {
     lastErr = String(e.message || e).slice(0, 160);
    }
   }
   throw Error(lastErr);
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 200) }, 502);
  }
 }

 if (url.pathname === "/api/queue/health" && request.method === "GET") {
  const out = {};
  try {
   const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({
    client_id: env.YT_CLIENT_ID, client_secret: env.YT_CLIENT_SECRET, refresh_token: (await getSetting(env, "yt_refresh_token")) || "", grant_type: "refresh_token" }) });
   const d = await r.json();
   out.youtube = { ok: !!d.access_token, error: d.error || null };
  } catch (e) { out.youtube = { ok: false, error: String(e.message).slice(0, 120) }; }
  try { await getGoogleToken(env); out.blogger = { ok: true }; } catch (e) { out.blogger = { ok: false, error: String(e.message).slice(0, 160) }; }
  return json({ ok: true, health: out });
 }

 /* اختبار إشعار تيليجرام (يرجع سبب الرفض الحقيقي بدون كشف التوكن) */
 /* اختبار النشر على القناة العامة: رسالة واحدة فقط عند الطلب */
 if (url.pathname === "/api/queue/channel-test" && request.method === "POST") {
  const r = await notifyChannel(env, "✅ قناة أقوال: هتنزل هنا مقالاتنا وفيديوهاتنا الجديدة أول بأول.\nالمدونة: https://aqwwaal.blogspot.com", false);
  return json(r, r.ok ? 200 : 400);
 }

 if (url.pathname === "/api/queue/fb-link" && request.method === "GET") {
  const id = url.searchParams.get("id") || "";
  if (!/^[\d_]+$/.test(id)) return json({ ok: false, error: "id غير صحيح" }, 400);
  return json({ ok: true, id, link: await fbPermalink(env, id) });
 }

 if (url.pathname === "/api/queue/channel-send" && request.method === "POST") {
  const b = await request.json().catch(() => ({}));
  if (typeof b.text !== "string" || b.text.trim().length < 5) return json({ ok: false, error: "text مطلوب" }, 400);
  const r = await notifyChannel(env, b.text, /https?:\/\//.test(b.text));
  return json(r, r.ok ? 200 : 400);
 }

 /* نشر مسودة فشلت صورتها: يستبدل الصورة بصورة صالحة (أو مولّدة) ثم ينشر. x-post-id */
 if (url.pathname === "/api/queue/publish-draft" && request.method === "POST") {
  const pid = Number(request.headers.get("x-post-id")) || 0;
  const p = await env.DB.prepare("SELECT id,status,content,image_url,topic FROM posts WHERE id=?").bind(pid).first();
  if (!p || p.status !== "draft") return json({ ok: false, error: "مش مسودة" }, 404);
  const { findWorkingImage, saveImageToPost } = await import("./images.js");
  const { publishStoredPost } = await import("./auto.js");
  const { topicFromContent } = await import("./config.js");
  let keep = false;
  if (p.image_url && url.searchParams.get("keep") === "1") {
   try { const r0 = await (await import("./images.js")).fetchWikiImage(p.image_url); try { await r0.body?.cancel(); } catch (e) {} keep = true; } catch (e) {}
  }
  const t0 = Date.now();
  if (!keep) {
  const img = await findWorkingImage(env, String(p.topic || topicFromContent(p.content)), { postId: pid, context: p.content, skip: p.image_url ? [p.image_url] : [] });
  await saveImageToPost(env, pid, img);
  }
  const img = { url: (await env.DB.prepare("SELECT image_url FROM posts WHERE id=?").bind(pid).first())?.image_url, generated: false };
  const fb = await publishStoredPost(env, pid, "draft");
  return json({ ok: true, post_id: pid, fb, image: img.url, kept: keep, ms: Date.now() - t0, link: await fbPermalink(env, fb) });
 }

 /* فحص صحة من غير نشر فعلي — سيناريو واحد لكل طلب (?scenario=live|bad-image|all-fail|text-only)
    لا ينشر أي منشور ولا يغيّر حالة أي مسودة. ?upload=1 يجرّب رفع صورة غير منشورة لفيسبوك. */
 if (url.pathname === "/api/queue/selftest" && request.method === "POST") {
  const { publishWithFallbacks } = await import("./auto.js");
  const { withCard, withLogo } = await import("./cardgen.js");
  const { uploadPhoto } = await import("./facebook.js");

  const broken = "https://upload.wikimedia.org/wikipedia/commons/thumb/0/00/no-such-file-aqwal.jpg/1280px-no-such-file-aqwal.jpg";
  const scenario = url.searchParams.get("scenario") || "live";
  const t0 = Date.now();
  let r = { ok: false, error: "سيناريو غير معروف" };

  try {
   if (scenario === "bad-image") {
    /* صورة محفوظة بايظة (404) وقت النشر → لازم يعيد المحاولة بصورة جديدة وينجح */
    let calls = 0;
    const publisher = async img => {
     calls++;
     if (calls === 1) throw Error("تعذر تحميل الصورة (404) [محاكاة]");
     return { fb: "mock-" + calls, image: img };
    };
    const res = await publishWithFallbacks(env, "اختبار داخلي — لا يُنشر", { url: broken, page: "", author: "", license: "" }, { topic: "سفينة الكارباتيا", title: "اختبار", publisher });
    r = { ok: res.attempts.length === 1 && !!res.image?.url && res.image.url !== broken && (res.image.bytes?.length || 0) > 1000, attempts: res.attempts, image: res.image?.url || null, bytes: res.image?.bytes?.length || 0 };
   } else if (scenario === "all-fail") {
    /* كل المسارات فاشلة (نشر + بحث + توليد) → لازم يجرّب الثلاثة ويرمي سبب مجمع */
    const always = async () => { throw Error("محاكاة فشل النشر"); };
    try {
     await publishWithFallbacks(env, "اختبار", { url: broken }, { topic: "موضوع غير موجود إطلاقا", publisher: always, textPublisher: always, noGenerate: true, title: "اختبار" });
     r = { ok: false, error: "متوقع خطأ ولم يحدث" };
    } catch (e) {
     const m = String(e.message || e);
     r = { ok: /المحاولة الأولى/.test(m) && /صورة جديدة/.test(m) && /من غير صورة/.test(m), error: m.slice(0, 400) };
    }
   } else if (scenario === "text-only") {
    /* آخر حل: منشور نصي من غير صورة */
    const failImg = async () => { throw Error("محاكاة فشل نشر الصورة"); };
    const okText = async () => ({ fb: "mock-text", image: null });
    const res = await publishWithFallbacks(env, "اختبار", { url: broken }, { topic: "سفينة الكارباتيا", publisher: failImg, textPublisher: okText, title: "اختبار" });
    r = { ok: res.label === "من غير صورة" && res.attempts.length >= 2, label: res.label, attempts: res.attempts };
   } else if (scenario === "live") {
    /* فحص حقيقي من غير نشر: صورة الموضوع المجدول القادم + البطاقة والشعار + المفاتيح */
    const nxt = await env.DB.prepare("SELECT id, topic, content FROM posts WHERE status='scheduled' ORDER BY scheduled_at LIMIT 1").first();
    const topic = nxt?.topic || "حفر قناة السويس";
    const img = await findWorkingImage(env, topic, { context: nxt?.content || "" });
    const card = await withCard(env, img, { title: topic, content: nxt?.content || "", category: "الثقافة والعلوم" });
    const logo = await withLogo(env, img);

    let fbUpload = null;
    if (url.searchParams.get("upload") === "1") {
     try { fbUpload = { ok: !!await uploadPhoto(env, "فحص داخلي — صورة غير منشورة", { ...card, unpublished: true }) }; }
     catch (e) { fbUpload = { ok: false, error: String(e.message || e).slice(0, 200) }; }
    }

    let fb = { ok: false, error: "لم يُفحص" };
    try {
     const rr = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${pageId(env)}?fields=id,name&access_token=${encodeURIComponent(env.PAGE_ACCESS_TOKEN)}`);
     const d = await rr.json().catch(() => ({}));
     fb = { ok: !!d.id, page: d.name || null, error: d.error?.message || null };
    } catch (e) { fb = { ok: false, error: String(e.message || e).slice(0, 200) }; }

    let tg = { ok: false, error: "لم يُفحص" };
    try {
     const rr = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`);
     const d = await rr.json().catch(() => ({}));
     tg = { ok: !!d.ok, bot: d.result?.username || null };
    } catch (e) { tg = { ok: false, error: String(e.message || e).slice(0, 200) }; }

    const prepare = { ok: !!(img?.url && card?.url && logo?.url && card.bytes?.length), topic, source: img?.generated ? "generated" : (img?.fallback ? "fallback" : "commons"), card: !!card?.card, logo: !!logo?.logoOnly, bytes: card?.bytes?.length || 0 };
    const parts = [prepare, fb, tg, ...(fbUpload ? [fbUpload] : [])];
    r = { ok: parts.every(x => x.ok), prepare, fb, telegram: tg, ...(fbUpload ? { fbUpload } : {}) };
   }
  } catch (e) {
   r = { ok: false, error: String(e.message || e).slice(0, 400) };
  }

  return json({ scenario, ms: Date.now() - t0, ...r }, r.ok ? 200 : 500);
 }

 /* تشغيل منشور تلقائي الآن (اختبار) — ?dry=1 يرجّع النص بدون نشر */
 /* رابط إنستجرام (permalink/shortcode) لإيصال: GET /api/queue/ig-permalink?number=N أو ?all=1 */
 if (url.pathname === "/api/queue/ig-permalink" && request.method === "GET") {
  try {
   await env.DB.prepare("ALTER TABLE video_receipts ADD COLUMN permalink TEXT").run().catch(() => {});
   const number = Number(url.searchParams.get("number") || 0);
   const all = url.searchParams.get("all") === "1";

   const rows = all
    ? (await env.DB.prepare("SELECT number,remote_id FROM video_receipts WHERE platform='instagram' AND remote_id IS NOT NULL AND (permalink IS NULL OR permalink='') ORDER BY number DESC LIMIT 40").all()).results || []
    : number
     ? (await env.DB.prepare("SELECT number,remote_id FROM video_receipts WHERE platform='instagram' AND number=? AND remote_id IS NOT NULL").bind(number).all()).results || []
     : [];

   if (!rows.length) return json({ ok: true, updated: 0 });

   const { igContext } = await import("./video.js");
   const { base, token } = await igContext(env);
   const out = [];

   for (const r of rows) {
    const res = await fetch(`${base}/${r.remote_id}?fields=permalink,shortcode&access_token=${encodeURIComponent(token)}`);
    const d = await res.json().catch(() => ({}));
    if (res.ok && d.permalink) {
     await env.DB.prepare("UPDATE video_receipts SET permalink=? WHERE number=? AND platform='instagram'").bind(d.permalink, r.number).run().catch(() => {});
     out.push({ number: r.number, permalink: d.permalink });
    } else {
     out.push({ number: r.number, error: String(d.error?.message || res.status).slice(0, 120) });
    }
   }

   return json({ ok: true, updated: out.filter(x => x.permalink).length, results: out });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* ستوري إنستجرام بسؤال: POST /api/queue/ig-story {question, kicker?, footer?, publish?} */
 if (url.pathname === "/api/queue/ig-story" && request.method === "POST") {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const question = String(body.question || "").trim();
  if (!question) return json({ ok: false, error: "question مطلوب" }, 400);

  try {
   const [{ renderStory }, ig] = await Promise.all([import("./storycard.js"), import("./video.js")]);
   const png = await renderStory({ question, kicker: body.kicker, footer: body.footer,
    brand: body.brand, logo: body.logo, tagline: body.tagline });

   const key = "card-" + crypto.randomUUID() + ".png";
   await env.MEDIA.put(key, png, { httpMetadata: { contentType: "image/png" } });
   const url = "https://aqwal-bot.mselnashar.workers.dev/media/" + key;

   if (body.publish !== true) return json({ ok: true, published: false, image: url });

   const { base, token, id } = await ig.igContext(env);
   const mk = await fetch(`${base}/${id}/media`, {
    method: "POST",
    body: new URLSearchParams({ media_type: "STORIES", image_url: url, access_token: token })
   });
   const md = await mk.json().catch(() => ({}));
   if (!mk.ok || !md.id) return json({ ok: false, image: url, error: String(md.error?.message || mk.status).slice(0, 200) }, 502);

   await ig.igWaitReady(env, md.id).catch(() => {});
   const mediaId = await ig.igPublishContainer(env, md.id);
   await env.DB.prepare("INSERT OR REPLACE INTO auto_settings (key,value) VALUES ('ig_story_last',?)")
    .bind(new Date().toISOString() + " | " + question.slice(0, 120) + " | " + mediaId).run().catch(() => {});

   return json({ ok: true, published: true, media_id: mediaId, image: url });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* كاروسيل إنستجرام: POST /api/queue/ig-carousel {urls:[...], caption, publish?:bool} */
 if (url.pathname === "/api/queue/ig-carousel" && request.method === "POST") {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const urls = Array.isArray(body.urls) ? body.urls.filter(u => /^https:\/\//.test(String(u))) : [];
  if (urls.length < 2) return json({ ok: false, error: "urls مطلوبة (٢ على الأقل)" }, 400);
  try {
   const { igCreateCarousel, igWaitReady, igPublishContainer } = await import("./video.js");
   const made = await igCreateCarousel(env, urls, String(body.caption || ""));
   if (body.publish === true) {
    await igWaitReady(env, made.creation_id);
    const mediaId = await igPublishContainer(env, made.creation_id);
    return json({ ok: true, published: true, media_id: mediaId, children: made.children.length });
   }
   return json({ ok: true, published: false, creation_id: made.creation_id, children: made.children.length });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* كارت كاروسيل (هوية أقوال) بدون صورة: x-title, x-summary, x-category — بيرجّع رابط PNG */
 if (url.pathname === "/api/queue/carousel-card" && request.method === "POST") {
  let title = "", summary = "", category = "";
  try {
   title = decodeURIComponent(request.headers.get("x-title") || "");
   summary = decodeURIComponent(request.headers.get("x-summary") || "");
   category = decodeURIComponent(request.headers.get("x-category") || "");
  } catch (e) {}
  if (!title) return json({ ok: false, error: "x-title مطلوب" }, 400);

  const [{ renderCard }, wasmMod, amiri, tajawalReg, tajawalBold, logoMod] = await Promise.all([
   import("./card.js"),
   import("@resvg/resvg-wasm/index_bg.wasm"),
   import("./assets/amiri-bold.ttf"),
   import("./assets/tajawal-regular.ttf"),
   import("./assets/tajawal-bold.ttf"),
   import("./assets/logo.png")
  ]);

  const png = await renderCard(
   { wasm: wasmMod.default, fonts: [amiri.default, tajawalReg.default, tajawalBold.default], logo: logoMod.default },
   { title: title.slice(0, 110), summary: summary.slice(0, 220), category: category || "الثقافة والعلوم" }
  );

  const key = "card-" + crypto.randomUUID() + ".png";
  await env.MEDIA.put(key, png, { httpMetadata: { contentType: "image/png" } });
  return json({ ok: true, url: "https://aqwal-bot.mselnashar.workers.dev/media/" + key, key, bytes: png.byteLength });
 }

 /* اختبار مولّد مقالات Tech-House: ?dry=1 يرجّع المقال بدون نشر، بدونه ينشر مقال واحد الآن */
 if (url.pathname === "/api/queue/th-test" && request.method === "POST") {
  const dry = url.searchParams.get("dry") === "1";
  let topic = "";
  try { topic = decodeURIComponent(request.headers.get("x-topic") || ""); } catch (e) {}
  const th = await import("./th.js");
  await th.ensureThSchema(env);
  if (!topic) {
   const row = await env.DB.prepare("SELECT topic FROM th_topics ORDER BY used_at NULLS FIRST, id LIMIT 1").first();
   topic = row?.topic || "إزاي كابل الشحن بيعرف إنه موصول صح؟";
  }
  const category = "الهواتف والأجهزة";
  if (url.searchParams.get("cover") === "1") {
   let title = topic;
   try { title = decodeURIComponent(request.headers.get("x-title") || ""); } catch (e) {}
   const cover = await th.generateThCover(env, topic, title || topic, category);
   return json({ ok: true, topic, cover: cover.url });
  }
  if (dry) {
   const art = await th.generateThArticle(env, topic, category);
   return json({ ok: true, dry: true, topic, title: art.title, words: art.words, bodyHead: art.body.slice(0, 400) });
  }
  const res = await th.publishThSlot(env, { id: 0, topic, category });
  return json({ ok: true, topic, ...res });
 }

 if (url.pathname === "/api/queue/auto-now" && request.method === "POST") {
  const dry = url.searchParams.get("dry") === "1";
  let topic = "", category = "";
  try { topic = decodeURIComponent(request.headers.get("x-topic") || ""); category = decodeURIComponent(request.headers.get("x-category") || ""); } catch (e) {}

  if (dry) {
   const auto = await import("./auto.js");
   if (!topic) { const picked = await auto.pickTopic(env, new Set()); category = picked[0]; topic = picked[1]; }
   if (!category) category = "عام";
   const { generateAutoContent } = await import("./generation.js");
   const content = await generateAutoContent(env, topic, category);
   return json({ ok: true, dry: true, topic, category, chars: content.length, content });
  }

  const auto = await import("./auto.js");
  const fbOnly = request.headers.get("x-fb-only") === "1";
  await auto.runAutomaticPost(env, Date.now(), true, fbOnly);
  return json({ ok: true, forced: true, fbOnly });
 }

 if (url.pathname === "/api/queue/gen-test" && request.method === "POST") {
  const { generateTopicImage } = await import("./images.js");
  try { const i = await generateTopicImage(env, url.searchParams.get("topic") || "حفر قناة السويس"); return json({ ok: true, url: i.url }); }
  catch (e) { return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 500); }
 }

 if (url.pathname === "/api/queue/notify-test" && request.method === "POST") {
  if (!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID)) return json({ ok: false, error: "TELEGRAM_BOT_TOKEN أو TELEGRAM_CHAT_ID غير مضبوط" }, 400);
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
   method: "POST", headers: { "Content-Type": "application/json" },
   body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: "✅ إشعارات النشر شغالة: هتوصلك رسالة هنا مع كل نشر (منشور، مقال، ريل أو شورت)." })
  });
  const d = await r.json().catch(() => ({}));
  return json({ ok: !!(r.ok && d.ok), http: r.status, description: d.description || null });
 }

 /* معلومات اتصال تيليجرام (قراءة فقط، لا ترسل رسائل ولا تكشف التوكن) */
 if (url.pathname === "/api/queue/notify-info" && request.method === "GET") {
  const base = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}`;
  const me = await (await fetch(base + "/getMe")).json().catch(() => ({}));
  const chat = await (await fetch(base + "/getChat?chat_id=" + encodeURIComponent(env.TELEGRAM_CHAT_ID))).json().catch(() => ({}));
  const wh = await (await fetch(base + "/getWebhookInfo")).json().catch(() => ({}));
  const c = chat.result || {};
  return json({
   bot: me.ok ? { username: me.result.username, name: me.result.first_name, is_bot: me.result.is_bot } : { error: me.description },
   chat: chat.ok ? { type: c.type, username: c.username || null, first_name: c.first_name || null, title: c.title || null, id_is_negative: String(env.TELEGRAM_CHAT_ID).startsWith("-") } : { error: chat.description },
   webhook_set: !!wh.result?.url, pending: wh.result?.pending_update_count ?? null
  });
 }

 /* صفحات المدونة الثابتة (قراءة فقط) */
 if (url.pathname === "/api/queue/blog-pages" && request.method === "GET") {
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/pages?status=live&status=draft&fetchBodies=true&view=ADMIN&maxResults=50`, { headers: { Authorization: "Bearer " + t } });
  const d = await r.json();
  return json({ http: r.status, items: (d.items || []).map(x => ({ id: x.id, title: x.title, url: x.url, status: x.status, content: url.searchParams.get("full") === "1" ? String(x.content || "") : String(x.content || "").slice(0, 1500) })), error: d.error?.message });
 }

 /* إنشاء/تحديث صفحة ثابتة في المدونة. الجسم JSON: {id?, title, content}. بدون id تُنشأ صفحة جديدة (x-draft: 1 لمسودة) */
 if (url.pathname === "/api/queue/blog-page" && request.method === "POST") {
  const b = await request.json();
  if (typeof b.title !== "string" || !b.title.trim() || typeof b.content !== "string" || b.content.length < 20) return json({ ok: false, error: "title/content غير صحيحة" }, 400);
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const base = `https://www.googleapis.com/blogger/v3/blogs/${bid}/pages`;
  const hdr = { Authorization: "Bearer " + t, "Content-Type": "application/json" };
  let r;
  if (b.id) {
   if (!/^\d+$/.test(String(b.id))) return json({ ok: false, error: "id غير صحيح" }, 400);
   r = await fetch(`${base}/${b.id}`, { method: "PATCH", headers: hdr, body: JSON.stringify({ title: b.title, content: b.content }) });
  } else {
   const draft = request.headers.get("x-draft") === "1" ? "?isDraft=true" : "";
   r = await fetch(base + draft, { method: "POST", headers: hdr, body: JSON.stringify({ kind: "blogger#page", title: b.title, content: b.content }) });
  }
  const d = await r.json();
  return json({ http: r.status, id: d.id, url: d.url, status: d.status, title: d.title, error: d.error?.message });
 }

 /* قناة يوتيوب (قراءة فقط) */
 if (url.pathname === "/api/queue/yt-channel" && request.method === "GET") {
  /* ?slot= : القناة اللي توكن الخانة دي مربوط بيها (قراءة فقط) — بيستخدمها تأكيد القناة قبل الرفع */
  const { ytAccessToken } = await import("./video.js");
  let slot = String(url.searchParams.get("slot") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  let t;
  try { t = await ytAccessToken(env, slot); }
  catch (e) { return json({ ok: false, slot: slot || "main", items: [], error: String(e.message || e).slice(0, 300) }, 400); }
  const r = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { Authorization: "Bearer " + t } });
  const d = await r.json();
  return json({ ok: r.ok, http: r.status, slot: slot || "main", items: (d.items || []).map(x => ({ id: x.id, title: x.snippet?.title, customUrl: x.snippet?.customUrl })), error: d.error?.message });
 }

 /* قائمة كل فيديوهات القناة وحالتها (قراءة فقط) — GET /api/queue/yt-list?slot=&max= */
 if (url.pathname === "/api/queue/yt-list" && request.method === "GET") {
  let slot = String(url.searchParams.get("slot") || "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (slot === "main") slot = "";
  try {
   const { ytAccessToken } = await import("./video.js");
   const token = await ytAccessToken(env, slot);
   const ch = await fetch("https://www.googleapis.com/youtube/v3/channels?part=contentDetails&mine=true", { headers: { Authorization: "Bearer " + token } });
   const cd = await ch.json().catch(() => ({}));
   const uploads = cd.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
   if (!uploads) return json({ ok: false, http: ch.status, error: cd.error?.message || "مفيش uploads playlist" }, 502);
   const max = Math.min(Number(url.searchParams.get("max") || 50), 200);
   const ids = [];
   let pageToken = "";
   while (ids.length < max) {
    const u = "https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=50&playlistId=" + uploads + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
    const r = await fetch(u, { headers: { Authorization: "Bearer " + token } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message }, 502);
    for (const it of d.items || []) { const v = it.contentDetails?.videoId; if (v) ids.push(v); }
    pageToken = d.nextPageToken || "";
    if (!pageToken) break;
   }
   const out = [];
   for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const r = await fetch("https://www.googleapis.com/youtube/v3/videos?part=snippet,status,contentDetails&id=" + batch.join(","), { headers: { Authorization: "Bearer " + token } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message }, 502);
    for (const x of d.items || []) out.push({ id: x.id, title: x.snippet?.title, publishedAt: x.snippet?.publishedAt,
      privacy: x.status?.privacyStatus, publishAt: x.status?.publishAt || null, uploadStatus: x.status?.uploadStatus,
      duration: x.contentDetails?.duration, definition: x.contentDetails?.definition });
   }
   return json({ ok: true, slot: slot || "main", count: out.length, items: out });
  } catch (e) {
   return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 502);
  }
 }

 /* قائمة المقالات مع التسميات (قراءة فقط) */
 if (url.pathname === "/api/queue/blog-list" && request.method === "GET") {
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts?maxResults=500&fetchBodies=false&fetchImages=false&status=live&status=draft&status=scheduled&view=ADMIN`, { headers: { Authorization: "Bearer " + t } });
  const d = await r.json();
  return json({ http: r.status, count: (d.items || []).length, items: (d.items || []).map(x => ({ id: x.id, title: x.title, url: x.url, status: x.status, published: x.published, labels: x.labels || [] })), error: d.error?.message });
 }

 /* ضبط تسميات مقال (التسميات فقط) */
 if (url.pathname === "/api/queue/blog-labels" && request.method === "POST") {
  const id = request.headers.get("x-id") || "";
  if (!/^\d+$/.test(id)) return json({ ok: false, error: "x-id غير صحيح" }, 400);
  const labels = (await request.json()).labels;
  if (!Array.isArray(labels) || labels.some(l => typeof l !== "string" || !l.trim())) return json({ ok: false, error: "labels غير صحيحة" }, 400);
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const base = `https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${id}`;
  const before = await (await fetch(base + "?fetchBody=false", { headers: { Authorization: "Bearer " + t } })).json();
  const r = await fetch(base, { method: "PATCH", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ labels }) });
  const d = await r.json();
  return json({ http: r.status, id, title: d.title, before: before.labels || [], after: d.labels || [], error: d.error?.message });
 }

 /* قراءة مقال من بلوجر (للتشخيص) */
 if (url.pathname === "/api/queue/blog-get" && request.method === "GET") {
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const path = url.searchParams.get("path") || "";
  const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/bypath?path=${encodeURIComponent(path)}`, { headers: { Authorization: "Bearer " + t } });
  const d = await r.json();
  return json({ http: r.status, id: d.id, status: d.status, title: d.title, url: d.url, labels: d.labels, contentLen: (d.content || "").length, head: (d.content || "").slice(0, 400), error: d.error?.message });
 }

 /* تصحيح عنوان مقال التجربة فقط */
 if (url.pathname === "/api/queue/blog-title" && request.method === "POST") {
  const id = request.headers.get("x-id") || "";
  let title = "";
  try { title = decodeURIComponent(request.headers.get("x-title") || ""); } catch (e) {}
  if (id !== "7480549929146934400" || !title) return json({ ok: false, error: "مسموح فقط بمقال التجربة" }, 403);
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${id}`, { method: "PATCH", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ title }) });
  const d = await r.json();
  return json({ http: r.status, title: d.title, url: d.url, error: d.error?.message });
 }

 /* توليد بدون نشر لفحص الجودة */
 if (url.pathname === "/api/queue/blog-dry" && request.method === "POST") {
  let topic = "";
  try { topic = decodeURIComponent(request.headers.get("x-topic") || ""); } catch (e) {}
  const a = await generateArticle(env, topic.slice(0, 120), "عام");
  return json({ ok: true, words: a.body.replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean).length, h2: (a.body.match(/<h2>/g) || []).length, title: a.title, proofread: a.proofread, lead: a.body.replace(/<[^>]*>/g, " ").slice(0, 300) });
 }

 /* وصف SEO (Search Description) لكل مقال عبر Blogger API.
    GET  ?list=1  => قائمة المقالات (id, title, published, وصف موجود؟)
    POST {ids:[...], dry?:true} => يبني وصفًا من نص المقال (حتى 150 حرفًا) ويضبط customMetaData */
 if (url.pathname === "/api/queue/blog-meta") {
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const api = `https://www.googleapis.com/blogger/v3/blogs/${bid}`;
  const plain = (h) => (h || "")
   .replace(/<div style="text-align:center">[\s\S]*?<\/div>/g, " ")
   .replace(/<p><small>📷[\s\S]*?<\/small><\/p>/g, " ")
   .replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/g, " ")
   .replace(/<[^>]+>/g, " ")
   .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
   .replace(/\s+/g, " ").trim();
  const build = (content, title) => {
   let txt = plain(content).replace(/^[\s:،.-]+/, "");
   if (txt.length <= 150) return txt;
   let cut = txt.slice(0, 150);
   const sp = cut.lastIndexOf(" ");
   if (sp > 110) cut = cut.slice(0, sp);
   return cut.replace(/[،,.\s]+$/, "");
  };
  if (request.method === "GET") {
   const out = [];
   let pageToken = "";
   for (let i = 0; i < 6; i++) {
    const u = new URL(api + "/posts");
    u.searchParams.set("maxResults", "50");
    u.searchParams.set("fields", "items(id,title,published,customMetaData),nextPageToken");
    if (pageToken) u.searchParams.set("pageToken", pageToken);
    const r = await fetch(u.toString(), { headers: { Authorization: "Bearer " + t } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return json({ ok: false, http: r.status, error: d.error?.message }, 500);
    for (const it of d.items || []) out.push({ id: it.id, title: it.title, published: it.published, hasMeta: !!it.customMetaData, meta: it.customMetaData || "" });
    pageToken = d.nextPageToken || "";
    if (!pageToken) break;
   }
   return json({ ok: true, count: out.length, posts: out });
  }
  if (request.method === "POST") {
   let body = {};
   try { body = await request.json(); } catch (e) {}
   const ids = Array.isArray(body.ids) ? body.ids.filter((x) => /^\d+$/.test(String(x))) : [];
   if (!ids.length) return json({ ok: false, error: "ids مطلوبة" }, 400);
   const dry = !!body.dry;
   const results = [];
   for (const id of ids) {
    const g = await fetch(`${api}/posts/${id}`, { headers: { Authorization: "Bearer " + t } });
    const post = await g.json().catch(() => ({}));
    if (!g.ok || !post.id) { results.push({ id, http: g.status, error: post.error?.message || "غير موجود" }); continue; }
    const desc = build(post.content, post.title);
    if (dry) { results.push({ id, title: post.title, desc, len: desc.length, dry: true }); continue; }
    const r = await fetch(`${api}/posts/${id}`, { method: "PATCH", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ id, customMetaData: desc }) });
    const d = await r.json().catch(() => ({}));
    results.push({ id, http: r.status, ok: r.ok, len: desc.length, saved: d.customMetaData || "", error: d.error?.message });
    await new Promise((res) => setTimeout(res, 350));
   }
   return json({ ok: results.every((x) => x.ok !== false), count: results.length, results });
  }
 }

 /* تشخيص وصف SEO: GET ?id=..&debug=1 يرجع حالة المقال كما يراها API */
 if (url.pathname === "/api/queue/blog-meta-debug") {
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!/^\d+$/.test(id)) return json({ ok: false, error: "id مطلوب" }, 400);
  const base = `https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${id}`;
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const mode = body.mode || "";
  if (mode === "patch" || mode === "put") {
   const cur = await (await fetch(base, { headers: { Authorization: "Bearer " + t } })).json();
   if (!cur.id) return json({ ok: false, error: "المقال غير موجود" }, 404);
   const desc = (body.desc || "").toString().slice(0, 150);
   let r;
   if (mode === "patch") {
    r = await fetch(base, { method: "PATCH", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ id, customMetaData: desc }) });
   } else {
    r = await fetch(base, { method: "PUT", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "blogger#post", id, title: cur.title, content: cur.content, labels: cur.labels || [], customMetaData: desc }) });
   }
   const d = await r.json().catch(() => ({}));
   const after = await (await fetch(base, { headers: { Authorization: "Bearer " + t } })).json().catch(() => ({}));
   return json({ ok: r.ok, mode, http: r.status, sent: desc, respMeta: d.customMetaData ?? null, afterMeta: after.customMetaData ?? null, contentSame: (after.content || "") === (cur.content || ""), titleSame: after.title === cur.title, error: d.error?.message });
  }
  const r = await fetch(base, { headers: { Authorization: "Bearer " + t } });
  const d = await r.json().catch(() => ({}));
  return json({ http: r.status, keys: Object.keys(d), id: d.id, title: d.title, customMetaData: d.customMetaData ?? null, labels: d.labels, error: d.error?.message });
 }

 /* إعدادات المدونة (الاسم والوصف): GET للقراءة، POST لتحديث الاسم/الوصف. جسم JSON {name, description} */
 if (url.pathname === "/api/queue/blog-settings") {
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const base = `https://www.googleapis.com/blogger/v3/blogs/${bid}`;
  if (request.method === "GET") {
   const r = await fetch(base, { headers: { Authorization: "Bearer " + t } });
   const d = await r.json().catch(() => ({}));
   return json({ http: r.status, id: d.id, name: d.name, description: d.description, url: d.url, updated: d.updated, error: d.error?.message });
  }
  if (request.method === "POST") {
   let body = {};
   try { body = await request.json(); } catch (e) {}
   const name = (body.name || "").toString().trim();
   const description = (body.description || "").toString().trim();
   if (!name) return json({ ok: false, error: "name مطلوب" }, 400);
   const r = await fetch(base, { method: "PUT", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ id: bid, name, description }) });
   const d = await r.json().catch(() => ({}));
   return json({ ok: r.ok, http: r.status, id: d.id, name: d.name, description: d.description, error: d.error?.message });
  }
 }

 /* استبدال صورة مقال موجود فقط (الصورة والمصدر) */
 if (url.pathname === "/api/queue/blog-reimage" && request.method === "POST") {
  const id = request.headers.get("x-id") || "";
  if (!/^\d+$/.test(id)) return json({ ok: false, error: "x-id غير صحيح" }, 400);
  let topic = "", hint = "";
  try { topic = decodeURIComponent(request.headers.get("x-topic") || ""); hint = decodeURIComponent(request.headers.get("x-hint") || ""); } catch (e) {}
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const base = `https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${id}`;
  const old = await (await fetch(base, { headers: { Authorization: "Bearer " + t } })).json();
  if (!old.id) return json({ ok: false, error: "المقال غير موجود" }, 404);
  const draw = request.headers.get("x-draw") === "1";
  const image = draw
   ? await (await import("./images.js")).drawTopicCover(env, topic || old.title, request.headers.get("x-cat") ? decodeURIComponent(request.headers.get("x-cat")) : "الثقافة والعلوم")
   : await findTopicImage(env, topic || old.title, { hint });
  const c0 = old.content || "";
  const stripped = c0.replace(/^\s*<div style="text-align:center"><img [^>]*><\/div>\s*/, "").replace(/\s*<p><small>📷[\s\S]*?<\/small><\/p>/, "");
  const html = buildBlogHtml(stripped.replace(/\s*(?:<h3>شاهد على يوتيوب<\/h3>[\s\S]*?)?<p>تابعنا على فيسبوك:[\s\S]*$/, ""), image);
  const r = await fetch(base, { method: "PATCH", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ content: html }) });
  const d = await r.json();
  return json({ http: r.status, id, title: old.title, hadImage: c0.includes("<img"), image: image.url.split("/").pop().slice(0, 90), page: image.page, error: d.error?.message });
 }

 /* اختبار البطاقة: يرسم بطاقة لموضوع ويحفظها في R2 ويرجع رابطها (بلا نشر) */
 if (url.pathname === "/api/queue/card-test" && request.method === "POST") {
  let topic = "", category = "", summary = "";
  try { topic = decodeURIComponent(request.headers.get("x-topic") || ""); category = decodeURIComponent(request.headers.get("x-category") || ""); summary = decodeURIComponent(request.headers.get("x-summary") || ""); } catch (e) {}
  const image = await findTopicImage(env, topic);
  const { withCard, withLogo } = await import("./cardgen.js");
  const out = request.headers.get("x-logo") === "1"
   ? await withLogo(env, image)
   : await withCard(env, image, { title: topic, content: summary, category });
  let fb = null;
  if (request.headers.get("x-fbtest") === "1" && out.card) {
   try { const { uploadPhoto } = await import("./facebook.js"); fb = await uploadPhoto(env, "اختبار بطاقة (غير منشور)", { ...out, unpublished: true }); } catch (e) { fb = "ERR: " + e.message; }
  }
  return json({ ok: true, card: !!out.card, url: out.url, page: image.page, fb });
 }

 /* استبدال صورة مقال بصورة يحددها المستخدم (https فقط) مع سطر مصدر */
 if (url.pathname === "/api/queue/blog-setimage" && request.method === "POST") {
  const id = request.headers.get("x-id") || "";
  let img = "", src = "";
  try { img = decodeURIComponent(request.headers.get("x-image") || ""); src = decodeURIComponent(request.headers.get("x-source") || ""); } catch (e) {}
  if (!/^\d+$/.test(id) || !/^https:\/\/[^\s"<>]+$/.test(img)) return json({ ok: false, error: "x-id أو x-image غير صحيح" }, 400);
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const base = `https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${id}`;
  const old = await (await fetch(base, { headers: { Authorization: "Bearer " + t } })).json();
  if (!old.id) return json({ ok: false, error: "المقال غير موجود" }, 404);
  const esc = s => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  let c = (old.content || "").replace(/^\s*<div style="text-align:center"><img [^>]*><\/div>\s*/, "").replace(/\s*<p><small>📷[\s\S]*?<\/small><\/p>/, "");
  const pic = `<div style="text-align:center"><img src="${esc(img)}" alt="" style="max-width:100%;height:auto;border-radius:8px"></div>\n`;
  const credit = `\n<p><small>📷 مصدر الصورة: ${esc(src || new URL(img).hostname)}</small></p>`;
  const fb = c.indexOf("<p>تابعنا على فيسبوك:");
  c = fb >= 0 ? pic + c.slice(0, fb).trimEnd() + credit + "\n" + c.slice(fb) : pic + c + credit;
  const r = await fetch(base, { method: "PATCH", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ content: c }) });
  const d = await r.json();
  return json({ http: r.status, id, error: d.error?.message });
 }

 /* إعادة كتابة مقال قديم في مكانه (نفس الرابط والتسميات) مع حفظ نسخة قديمة في D1 */
 /* إصلاح تضمين يوتيوب اللي بيخرّب صورة الكارت: يستبدل رابط الفيديوهات المضمّن بنسخة قائمة تشغيل
    ما Bloggerش بيستخرج منها thumbnail وهمي، فالكارت بيرجع لصورة المقال. x-id */
 if (url.pathname === "/api/queue/blog-fixembed" && request.method === "POST") {
  const id = request.headers.get("x-id") || "";
  if (!/^\d+$/.test(id)) return json({ ok: false, error: "x-id غير صحيح" }, 400);
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const base = `https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${id}`;
  const old = await (await fetch(base, { headers: { Authorization: "Bearer " + t } })).json();
  if (!old.id) return json({ ok: false, error: old.error?.message || "المقال غير موجود" }, 404);
  const c0 = old.content || "";
  const c1 = c0.replace(/https:\/\/www\.youtube\.com\/embed\/videoseries\?list=([A-Za-z0-9_-]+)/g, "https://www.youtube.com/embed?listType=playlist&list=$1");
  if (c1 === c0) return json({ ok: true, id, changed: false, note: "مفيش iframe من نوع videoseries" });
  const r = await fetch(base, { method: "PATCH", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ content: c1 }) });
  const d = await r.json().catch(() => ({}));
  return json({ ok: r.ok, http: r.status, id, changed: true, error: d.error?.message });
 }

 if (url.pathname === "/api/queue/blog-rewrite" && request.method === "POST") {
  const id = request.headers.get("x-id") || "";
  if (!/^\d+$/.test(id)) return json({ ok: false, error: "x-id غير صحيح" }, 400);
  let topic = "";
  try { topic = decodeURIComponent(request.headers.get("x-topic") || ""); } catch (e) {}
  topic = topic.slice(0, 120);
  if (!topic) return json({ ok: false, error: "x-topic مطلوب" }, 400);
  const t = await getGoogleToken(env);
  const bid = await (await import("./blog.js")).getBlogId(env);
  const base = `https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${id}`;
  const old = await (await fetch(base, { headers: { Authorization: "Bearer " + t } })).json();
  if (!old.id) return json({ ok: false, error: old.error?.message || "المقال غير موجود" }, 404);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS blog_backups (id TEXT, title TEXT, labels TEXT, content TEXT, saved_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const had = await env.DB.prepare("SELECT 1 x FROM blog_backups WHERE id=?").bind(id).first();
  if (!had) await env.DB.prepare("INSERT INTO blog_backups (id,title,labels,content) VALUES (?,?,?,?)").bind(id, old.title || "", JSON.stringify(old.labels || []), old.content || "").run();
  const category = (old.labels || [])[0] || "الثقافة والعلوم";
  const article = await generateArticle(env, topic, category);
  let image = null;
  try { image = await findTopicImage(env, topic); } catch (e) {}
  const r = await fetch(base, { method: "PATCH", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ title: article.title, content: buildBlogHtml(article.body, image) }) });
  const d = await r.json();
  return json({ http: r.status, id, url: d.url, title: d.title, labels: d.labels || [], words: article.body.replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean).length, image: !!image, error: d.error?.message });
 }

 /* نشر مقال موسّع على المدونة فقط (بدون فيسبوك). x-labels اختياري (مفصولة بفاصلة)، x-published اختياري، الجسم JSON {source} اختياري */
 if (url.pathname === "/api/queue/blog-publish" && request.method === "POST") {
  let topic = "", category = "", labelsH = "", published = "";
  try { topic = decodeURIComponent(request.headers.get("x-topic") || ""); category = decodeURIComponent(request.headers.get("x-category") || ""); labelsH = decodeURIComponent(request.headers.get("x-labels") || ""); published = request.headers.get("x-published") || ""; } catch (e) {}
  topic = topic.slice(0, 120);
  if (!topic || !category) return json({ ok: false, error: "x-topic و x-category مطلوبان" }, 400);
  let source = "", hint = "";
  try { const b = await request.json(); source = b.source || ""; hint = b.hint || ""; } catch (e) {}
  const article = await generateArticle(env, topic, category, source);
  let image = null;
  try { image = await findWorkingImage(env, topic, { hint }); } catch (e) {}
  const labels = labelsH ? labelsH.split(",").map(x => x.trim()).filter(Boolean) : [category];
  const blog = await publishBlogPost(env, { title: article.title, html: buildBlogHtml(article.body, image), labels, published: published || undefined });
  return json({ ok: true, title: article.title, url: blog.url, labels, words: article.body.replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean).length, image: image ? image.url.split("/").pop().split("?")[0].slice(0, 80) : null });
 }

 /* نشر مقال جاهز على مدونة Tech-House كما هو (العنوان والـHTML والتسميات من المتصل).
    الجسم JSON: {title, html, labels?, draft?} — بيرجع id والرابط. */
 if (url.pathname === "/api/queue/blog-th-publish" && request.method === "POST") {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const title = String(body.title || "").trim().slice(0, 150);
  const html = String(body.html || "").trim();
  const labels = Array.isArray(body.labels) ? body.labels.map(x => String(x).trim()).filter(Boolean).slice(0, 8) : [];

  const { getGoogleToken, getBlogId } = await import("./blog.js");
  const t = await getGoogleToken(env, "th");
  const bid = await getBlogId(env, "th");
  if (!bid) return json({ ok: false, error: "معرّف مدونة Tech-House غير معروف" }, 500);

  /* استبدال صورة الغلاف في مقال موجود: {id, replaceImage: "https://..."} */
  if (body.id && body.replaceImage) {
   const img = String(body.replaceImage).trim();
   if (!/^https:\/\/[^\s"<>]+$/.test(img)) return json({ ok: false, error: "replaceImage لازم رابط https" }, 400);
   const cur = await (await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${body.id}`, { headers: { Authorization: "Bearer " + t } })).json();
   if (!cur.id) return json({ ok: false, error: "المقال غير موجود" }, 404);
   const next = String(cur.content || "").replace(/<img[^>]*src="[^"]*"[^>]*>/i, '<img src="' + img + '" alt="" style="max-width:100%;height:auto;border-radius:8px">');
   const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${body.id}`, {
    method: "PATCH",
    headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
    body: JSON.stringify({ content: next })
   });
   const d = await r.json().catch(() => ({}));
   return json({ ok: r.ok, http: r.status, id: d.id, url: d.url, changed: next !== cur.content, error: d.error?.message });
  }

  /* حذف مسودة: {id, del: true} */
  if (body.id && body.del) {
   const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${body.id}`, { method: "DELETE", headers: { Authorization: "Bearer " + t } });
   return json({ ok: r.ok, http: r.status });
  }

  /* إرجاع مقال منشور لمسودة: {id, revert: true} */
  if (body.id && body.revert) {
   const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${body.id}/revert`, {
    method: "POST",
    headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }
   });
   const d = await r.json().catch(() => ({}));
   return json({ ok: r.ok, http: r.status, id: d.id, url: d.url, status: d.status, error: d.error?.message });
  }

  /* نشر مسودة: {id, publish: true} — بلوجر بيستخدم POST /posts/{id}/publish (تحديث status مش بيشتغل) */
  if (body.id && body.publish) {
   const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${body.id}/publish`, {
    method: "POST",
    headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }
   });
   const d = await r.json().catch(() => ({}));
   return json({ ok: r.ok && !!d.url, http: r.status, id: d.id, url: d.url, status: d.status, published: d.published, error: d.error?.message });
  }

  /* تعديل مقال موجود: {id, labels} للتسميات، أو {id, html} للمحتوى */
  if (body.id && (!html || body.patch)) {
   if (!labels.length && !html) return json({ ok: false, error: "labels أو html مطلوبة" }, 400);
   const patch = {};
   if (labels.length) patch.labels = labels;
   if (html) patch.content = html;
   const newUrl = String(body.url || "").trim();
   if (newUrl && /^https:\/\/[^\s"<>]+$/.test(newUrl)) patch.url = newUrl;
   if (body.published) patch.published = String(body.published);
   if (body.status === "live" || body.status === "draft" || body.status === "scheduled") patch.status = body.status;
   if (body.title) patch.title = String(body.title).slice(0, 150);
   const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${body.id}`, {
    method: "PATCH",
    headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
    body: JSON.stringify(patch)
   });
   const d = await r.json().catch(() => ({}));
   return json({ ok: r.ok, http: r.status, id: d.id, labels: d.labels || [], url: d.url, error: d.error?.message });
  }

  if (!title || !html) return json({ ok: false, error: "title و html مطلوبان" }, 400);
  if (!/<img[\s>]/i.test(html)) return json({ ok: false, error: "ممنوع نشر مقال بدون صورة: ضيف <img> الغلاف أول المقال" }, 400);

  /* permalink مخصص: بلوجر بياخده من حقل url لو انكتب (وإلا بيولّده من العنوان) */
  const customUrl = String(body.url || "").trim();
  if (customUrl && !/^https:\/\/[^\s"<>]+$/.test(customUrl)) return json({ ok: false, error: "url لازم يبدأ بـ https" }, 400);

  /* قاعدة إلزامية: كل إنشاء بوست مسودة من أول لحظة (isDraft=true).
     النشر بيحصل بعد كده بخطوة صريحة {id, patch:true, status:"live"} وبعد التأكد من الحالة. */
  const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts?isDraft=true`, {
   method: "POST",
   headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
   body: JSON.stringify({ kind: "blogger#post", title, content: html, labels, ...(customUrl ? { url: customUrl } : {}), ...(body.draft ? { status: "draft" } : {}) })
  });
  const d = await r.json().catch(() => ({}));
  /* تأكيد الحالة من بلوجر بعد الإنشاء قبل أي خطوة تانية */
  let verified = d.status || null;
  if (d.id) {
   try {
    const g = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts/${d.id}`, { headers: { Authorization: "Bearer " + t } });
    const gd = await g.json();
    if (gd.status) verified = gd.status;
   } catch (e) {}
  }
  return json({ ok: r.ok && !!d.url, http: r.status, id: d.id, url: d.url, title: d.title, status: verified, draft_confirmed: verified === "DRAFT", error: d.error?.message });
 }

 /* قراءة مقالات مدونة Tech-House (تشخيص) */
 if (url.pathname === "/api/queue/blog-th-list" && request.method === "GET") {
  const { getGoogleToken, getBlogId } = await import("./blog.js");
  const t = await getGoogleToken(env, "th");
  const bid = await getBlogId(env, "th");
  const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${bid}/posts?maxResults=20&fetchBodies=false&status=live&status=draft&status=scheduled&view=ADMIN`, { headers: { Authorization: "Bearer " + t } });
  const d = await r.json().catch(() => ({}));
  return json({ ok: r.ok, http: r.status, blogId: bid, count: (d.items || []).length, items: (d.items || []).map(x => ({ id: x.id, title: x.title, status: x.status, published: x.published, url: x.url })), error: d.error?.message });
 }

 /* مقال تجريبي واحد فقط على بلوجر (لا مشاركة على فيسبوك) */
 if (url.pathname === "/api/queue/blog-test" && request.method === "POST") {
  const done = await env.DB.prepare("SELECT value FROM auto_settings WHERE key='blog_test_done'").first();
  if (done?.value) return json({ ok: false, error: "تم نشر المقال التجريبي مسبقًا: " + done.value }, 409);
  let topic = "";
  try { topic = decodeURIComponent(request.headers.get("x-topic") || ""); } catch (e) {}
  topic = topic.slice(0, 120);
  if (!topic) return json({ ok: false, error: "x-topic مطلوب" }, 400);
  const category = "عام";
  const article = await generateArticle(env, topic, category);
  let image = null;
  try { image = await findTopicImage(env, topic); } catch (e) {}
  const blog = await publishBlogPost(env, { title: article.title, html: buildBlogHtml(article.body, image), labels: ["ALL", category] });
  await env.DB.prepare("INSERT INTO auto_settings (key,value) VALUES ('blog_test_done',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(blog.url).run();
  return json({ ok: true, title: article.title, url: blog.url, image: image ? { page: image.page, author: image.author, license: image.license } : null });
 }

 /* نشر يدوي على إنستجرام فقط (تجربة الشكل الجديد): تيزر عن موضوع + صورة المقال الأصلية بالشعار فقط.
    x-topic مطلوب، x-category و x-link (رابط مقال المدونة) اختياريان. */
 if (url.pathname === "/api/queue/ig-share" && request.method === "POST") {
  let topic = "", category = "", link = "";
  try { topic = decodeURIComponent(request.headers.get("x-topic") || ""); category = decodeURIComponent(request.headers.get("x-category") || ""); link = decodeURIComponent(request.headers.get("x-link") || ""); } catch (e) {}
  topic = topic.slice(0, 120);
  if (!topic) return json({ ok: false, error: "x-topic مطلوب" }, 400);
  if (!category) category = "الثقافة والعلوم";

  let content = await generateAutoContent(env, topic, category);
  if (link) content += "\n\n📖 اقرأ المقال كاملاً: " + link;

  const image = await findTopicImage(env, topic);
  const { withLogo } = await import("./cardgen.js");
  const logoImage = await withLogo(env, image);
  const { publishToInstagram } = await import("./platforms.js");
  const igId = await publishToInstagram(env, content, logoImage);

  const out = { ok: true, id: igId, image: logoImage.url, logoOnly: !!logoImage.logoOnly, caption_start: content.slice(0, 140) };

  try {
   const { igContext } = await import("./video.js");
   const c = await igContext(env);
   const pr = await fetch(`${c.base}/${igId}?fields=permalink&access_token=${encodeURIComponent(c.token)}`);
   const pd = await pr.json().catch(() => ({}));
   if (pd.permalink) out.url = pd.permalink;
  } catch (e) {}

  const saved = await env.DB.prepare(
   "INSERT INTO posts (content,post_type,status,published_at,image_url,image_page,image_author,image_license) VALUES (?,?,'published',CURRENT_TIMESTAMP,?,?,?,?)"
  ).bind(content, category, image?.url || null, image?.page || null, image?.author || null, image?.license || null).run();
  await env.DB.prepare("INSERT OR IGNORE INTO auto_topics (topic,category) VALUES (?,?)").bind(topic, category).run();
  await env.DB.prepare(
   "INSERT INTO publish_logs (post_id,result,message,platforms) VALUES (?,'success',?,?)"
  ).bind(saved.meta.last_row_id, "ig-share: " + igId, JSON.stringify({ instagram: { ok: true, id: igId } })).run();

  return json(out);
 }

 /* تشخيص إنستغرام: ينشئ حاوية وسيط (بدون نشر) بصورة عامة ويرجع رد Graph كاملاً بلا توكنات */
 if (url.pathname === "/api/queue/ig-debug" && request.method === "GET") {
  const out = {};
  try {
   const { igContext } = await import("./video.js");
   const c = await igContext(env);
   out.mode = c.mode;
   out.ig_id = c.id;
   out.host = new URL(c.base).host;
   const img = url.searchParams.get("image") || "https://upload.wikimedia.org/wikipedia/commons/thumb/2/21/Transistorer_%28cropped%29.jpg/640px-Transistorer_%28cropped%29.jpg";
   const mid = url.searchParams.get("media");
   if (mid && /^\d+$/.test(mid)) {
    const mr = await fetch(`${c.base}/${mid}?fields=id,media_type,timestamp,permalink,caption,media_url&access_token=${encodeURIComponent(c.token)}`);
    const md = await mr.json().catch(() => ({}));
    out.media = md.error ? undefined : { id: md.id, type: md.media_type, at: md.timestamp, url: md.permalink, media_url: md.media_url, caption: String(md.caption || "").slice(0, 120) };
    out.media_error = md.error ? String(md.error.message || "").slice(0, 160) : undefined;
    return json(out);
   }
   if (url.searchParams.get("list") === "1") {
    const lim = Math.min(Number(url.searchParams.get("limit")) || 15, 50);
    const lr = await fetch(`${c.base}/${c.id}/media?fields=id,media_type,timestamp,caption,permalink&limit=${lim}&access_token=${encodeURIComponent(c.token)}`);
    const ld = await lr.json().catch(() => ({}));
    out.recent = (ld.data || []).map(m => ({ id: m.id, type: m.media_type, at: m.timestamp, url: m.permalink, caption: String(m.caption || "").slice(0, 80) }));
    out.recent_error = ld.error ? String(ld.error.message || "").slice(0, 160) : undefined;
    return json(out);
   }
   const r = await fetch(`${c.base}/${c.id}/media`, {
    method: "POST",
    body: new URLSearchParams({ image_url: img, caption: "اختبار", access_token: c.token })
   });
   const d = await r.json().catch(() => ({}));
   out.container = {
    http: r.status,
    id: d.id || null,
    error: d.error ? { code: d.error.code, subcode: d.error.error_subcode, type: d.error.type, message: String(d.error.message || "").slice(0, 200) } : null
   };
  } catch (e) { out.error = String(e.message || e).slice(0, 240); }
  return json(out);
 }

 /* إصلاح منشور منشور بالفعل: إزالة الماركداون من نص فيسبوك (تعديل في مكانه) + نشره على إنستغرام ببطاقة نظيفة.
    x-post-id اختياري؛ بدونه يُصلح آخر منشور منشور. */
 if (url.pathname === "/api/queue/post-fix" && request.method === "POST") {
  await ensureAutoSchema(env.DB);
  const pid = Number(request.headers.get("x-post-id")) || 0;
  const cols = "id,content,post_type,image_url,image_page,image_author,image_license,facebook_post_id";
  const p = pid
   ? await env.DB.prepare(`SELECT ${cols} FROM posts WHERE id=?`).bind(pid).first()
   : await env.DB.prepare(`SELECT ${cols} FROM posts WHERE status='published' ORDER BY id DESC LIMIT 1`).first();
  if (!p) return json({ ok: false, error: "المنشور غير موجود" }, 404);

  const clean = stripMd(p.content);
  const out = { ok: true, post_id: p.id, changed: clean !== String(p.content || "") };

  /* 1) تعديل نص منشور فيسبوك في مكانه ثم قراءته للتحقق */
  if (p.facebook_post_id) {
   const r = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${p.facebook_post_id}`, {
    method: "POST",
    body: new URLSearchParams({ message: clean, access_token: env.PAGE_ACCESS_TOKEN })
   });
   const d = await r.json().catch(() => ({}));
   out.fb_edit = r.ok && d.success !== false ? "ok" : "ERR: " + String(d.error?.message || r.status).slice(0, 160);

   const chk = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${p.facebook_post_id}?fields=message,attachments{media{image}}&access_token=${encodeURIComponent(env.PAGE_ACCESS_TOKEN)}`
   );
   const cd = await chk.json().catch(() => ({}));
   out.fb_now_starts = String(cd.message || "").slice(0, 120);
   out.fb_still_has_md = /\*\*/.test(cd.message || "");
   out.fb_image = cd.attachments?.data?.[0]?.media?.image?.src || null;
  }

  if (out.changed) {
   await env.DB.prepare("UPDATE posts SET content=? WHERE id=?").bind(clean, p.id).run();
  }

  /* 2) نشره على إنستغرام (نفس النص النظيف وبطاقة بعنوان نظيف) */
  try {
   const image = p.image_url
    ? { url: p.image_url, page: p.image_page, author: p.image_author, license: p.image_license }
    : null;
   const { withCard } = await import("./cardgen.js");
   const pubImage = await withCard(env, image, { title: topicFromContent(clean), content: clean, category: p.post_type });
   const { publishToInstagram } = await import("./platforms.js");
   const igId = await publishToInstagram(env, clean, pubImage);
   out.instagram = { ok: true, id: igId, card: !!pubImage?.card, image: pubImage?.url || null };

   try {
    const { igContext } = await import("./video.js");
    const c = await igContext(env);
    const pr = await fetch(`${c.base}/${igId}?fields=permalink&access_token=${encodeURIComponent(c.token)}`);
    const pd = await pr.json().catch(() => ({}));
    if (pd.permalink) out.instagram.url = pd.permalink;
   } catch (e) { out.instagram.permalink_error = String(e.message || e).slice(0, 120); }

   await env.DB.prepare(
    "INSERT INTO publish_logs (post_id,result,message,platforms) VALUES (?,'success',?,?)"
   ).bind(p.id, "post-fix: instagram " + igId, JSON.stringify({ instagram: { ok: true, id: igId } })).run();
  } catch (e) {
   out.instagram = { ok: false, error: String(e.message || e).slice(0, 220) };
  }

  return json(out);
 }

 /* فيسبوك: قراءة/مسح عنصر فيديو برقمه (توكن الصفحة سري في الوركر) */
 if (url.pathname === "/api/queue/fb-debug" && (request.method === "GET" || request.method === "DELETE")) {
  const fid = url.searchParams.get("id") || "";
  if (!/^\d+$/.test(fid)) return json({ ok: false, error: "id غير صحيح" }, 400);
  if (!env.PAGE_ACCESS_TOKEN) return json({ ok: false, error: "لا يوجد توكن صفحة" }, 500);
  if (request.method === "DELETE") {
   const r = await fetch(`https://graph.facebook.com/v21.0/${fid}?access_token=${encodeURIComponent(env.PAGE_ACCESS_TOKEN)}`, { method: "DELETE" });
   const d = await r.json().catch(() => ({}));
   return json({ ok: !!d.success, deleted: d.success === true, error: d.error ? String(d.error.message || "").slice(0, 200) : undefined });
  }
  const r = await fetch(`https://graph.facebook.com/v21.0/${fid}?fields=id,description,created_time,length,permalink_url,status,thumbnails{uri,is_preferred,width,height}&access_token=${encodeURIComponent(env.PAGE_ACCESS_TOKEN)}`);
  const d = await r.json().catch(() => ({}));
  const th = (d.thumbnails && d.thumbnails.data) || [];
  let pub = null;
  try {
   const pr = await fetch(`https://graph.facebook.com/v21.0/${fid}?fields=status{publishing_phase{publish_status,publish_time},video_status}&access_token=${encodeURIComponent(env.PAGE_ACCESS_TOKEN)}`);
   const pd = await pr.json();
   pub = pd.error ? { error: String(pd.error.message || "").slice(0, 200) } : pd;
  } catch (e) { pub = { error: String(e.message || e).slice(0, 160) }; }
  return json({ ok: !d.error, video: d.error ? undefined : { id: d.id, description: String(d.description || "").slice(0, 120), created_time: d.created_time, length: d.length, permalink_url: d.permalink_url, status: d.status && d.status.video_status, publishing_phase: (d.status && d.status.publishing_phase) || null, processing_phase: (d.status && d.status.processing_phase) || null, preferred_thumb: (th.find(x => x.is_preferred) || {}).uri, thumbs: th.map(x => ({ uri: x.uri, is_preferred: !!x.is_preferred, w: x.width, h: x.height })) }, pub, error: d.error ? String(d.error.message || "").slice(0, 200) : undefined });
 }

 if (url.pathname === "/api/queue/fb-about" && (request.method === "GET" || request.method === "POST")) {
  if (!env.PAGE_ACCESS_TOKEN) return json({ ok: false, error: "لا يوجد توكن صفحة" }, 500);
  const pid = env.FB_PAGE_ID || "282216368809712";
  const tok = encodeURIComponent(env.PAGE_ACCESS_TOKEN);
  if (request.method === "POST") {
   const b = await request.json().catch(() => ({}));
   const p = new URLSearchParams({ access_token: env.PAGE_ACCESS_TOKEN });
   if (b.website) p.set("website", String(b.website).slice(0, 200));
   if (b.about) p.set("about", String(b.about).slice(0, 255));
   const r = await fetch(`https://graph.facebook.com/v21.0/${pid}`, { method: "POST", body: p });
   const d = await r.json().catch(() => ({}));
   return json({ ok: !!d.success, error: d.error ? String(d.error.message || "").slice(0, 200) : undefined });
  }
  const r = await fetch(`https://graph.facebook.com/v21.0/${pid}?fields=about,website,description,link&access_token=${tok}`);
  const d = await r.json().catch(() => ({}));
  return json({ ok: !d.error, page: d.error ? undefined : { about: d.about, website: d.website, description: d.description, link: d.link }, error: d.error ? String(d.error.message || "").slice(0, 200) : undefined });
 }

 if (url.pathname !== "/api/queue/publish" || request.method !== "POST") return json({ ok: false, error: "غير موجود" }, 404);

 const number = Number(request.headers.get("x-number"));
 if (!Number.isInteger(number) || number < 1) return json({ ok: false, error: "x-number مطلوب" }, 400);

 let description = "";
 try { description = decodeURIComponent(request.headers.get("x-description") || ""); } catch (e) {}
 description = description.slice(0, 800);
 const title = description.split("\n")[0].trim() || "أقوال";
 const coverUrl = String(request.headers.get("x-cover-url") || "").trim();
 const coverKey = String(request.headers.get("x-cover-key") || "").trim();
 const stageOnly = String(request.headers.get("x-stage") || "") === "1";
 let pubTagsRaw = "";
 try { pubTagsRaw = decodeURIComponent(request.headers.get("x-tags") || ""); } catch (e) { pubTagsRaw = String(request.headers.get("x-tags") || ""); }
 const pubTags = parseTags(pubTagsRaw);

 const bytes = await request.arrayBuffer();
 if (!bytes.byteLength || bytes.byteLength > MAX_REEL_BYTES) return json({ ok: false, error: "حجم الفيديو غير صالح" }, 400);

 const existing = Object.fromEntries((await receipts(env, number)).map(r => [r.platform, r]));
 await notify(env, "⏳ بدأ نشر فيديو رقم " + number + " — " + title + "\n(هتوصل رسالة نتيجة بعد ما ينتهي؛ لو ما وصلتش يبقى النشر اتقطع)").catch(() => {});
 const out = {};
 const only = (request.headers.get("x-platforms") || "").split(",").map(s => s.trim()).filter(Boolean);
 const want = p => !only.length || only.includes(p);

 const run = async (platform, fn) => {
  const prev = existing[platform];
  if (prev?.status === "ok") { out[platform] = { status: "ok", id: prev.remote_id, skipped: true }; return; }
  if (prev?.status === "started") { out[platform] = { status: "unverified", note: "محاولة سابقة بلا نتيجة مؤكدة — تحقّق يدويًا قبل أي إعادة" }; return; }

  await env.DB.prepare(
   "INSERT INTO video_receipts (number,platform,status) VALUES (?,?,'started') ON CONFLICT(number,platform) DO UPDATE SET status='started',error=NULL,updated_at=CURRENT_TIMESTAMP"
  ).bind(number, platform).run();

  try {
   const id = String(await fn());
   await env.DB.prepare("UPDATE video_receipts SET status='ok',remote_id=?,updated_at=CURRENT_TIMESTAMP WHERE number=? AND platform=?").bind(id, number, platform).run();
   out[platform] = { status: "ok", id };
  } catch (e) {
   const msg = String(e.message || e).slice(0, 300);
   await env.DB.prepare("UPDATE video_receipts SET status='failed',error=?,updated_at=CURRENT_TIMESTAMP WHERE number=? AND platform=?").bind(msg, number, platform).run();
   out[platform] = { status: "failed", error: msg };
  }
 };

 if (want("facebook")) await run("facebook", async () => {
  const preFinish = String(request.headers.get("x-cover-mode") || "") === "prefinish";
  const r = await publishReel(env, bytes, description, coverUrl, { stageOnly, coverKey, preFinishThumb: preFinish });
  if (r && r.staged) {
   out.facebook = { status: "staged", id: r.video_id, thumb_uri: r.thumb_uri };
   await env.DB.prepare("UPDATE video_receipts SET status='staged',remote_id=?,updated_at=CURRENT_TIMESTAMP WHERE number=? AND platform='facebook'").bind(r.video_id, number).run().catch(() => {});
   return r.video_id;
  }
  return r;
 });

 if (want("instagram") && await platformEnabled(env, "instagram") && existing.instagram?.status !== "ok") {
  let staged = null;
  await run("instagram", async () => {
   if (!env.MEDIA) throw Error("تخزين R2 غير مفعّل");
   staged = await stageVideo(env, url.origin, bytes);
   return await publishVideoToInstagram(env, staged.url, description, coverUrl);
  });
  if (staged) {
   /* فشل → الفيديو بيفضل متخزّن لحد ما إعادة المحاولة التلقائية تخلص */
   if (out.instagram?.status === "failed") await queueIgRetry(env, number, staged, description, out.instagram.error, coverUrl).catch(e => console.log("ig retry queue:", e.message));
   else await deleteMedia(env, staged.key).catch(() => {});
  }
 }

 if (want("youtube") && await platformEnabled(env, "youtube")) {
  await run("youtube", () => publishVideoToYouTube(env, bytes, title, description, pubTags));
 }

 try {
  const links = {
   facebook: id => fbLinks[id] || ("https://www.facebook.com/reel/" + id),
   youtube: id => "https://youtu.be/" + id,
   instagram: () => "(إنستغرام)"
  };
  const fbLinks = {};
  if (out.facebook?.status === "ok") fbLinks[out.facebook.id] = await fbPermalink(env, out.facebook.id);
  const lines = [];
  for (const [pf, r] of Object.entries(out)) {
   if (r.skipped) continue;
   if (r.status === "ok") lines.push("✅ " + pf + ": " + (links[pf] ? links[pf](r.id) : r.id));
   else lines.push("⚠️ " + pf + ": " + (r.status === "failed" ? "فشل - " + String(r.error || "").slice(0, 120) : "غير مؤكد"));
  }
  if (out.youtube?.status === "ok" && number < 900) {
   await notifyChannel(env, "🎬 " + title + "\n\n▶️ شاهد: https://youtu.be/" + out.youtube.id + "\n📖 المزيد على المدونة: https://aqwwaal.blogspot.com", true);
  }
  if (lines.length) await notify(env, "🎬 فيديو رقم " + number + " — " + title + "\n" + lines.join("\n"));
 } catch (e) { console.log("notify video:", e.message); }

 return json({ ok: true, number, results: out });
}
