/* أقوال — قسم يوتيوب
 * جدول نشر الفيديوهات على كل قنوات يوتيوب: الموعد، الحالة، المشاهدات والتفاعل.
 *
 * المصادر:
 *  - المواعيد: إعداد ثابت لكل قناة (أيام وأوقات بتوقيت القاهرة) — YT_CHANNELS.slots
 *  - العناوين: من جدول yt_slots لو السكريبت معروف قبل النشر، وإلا "—" لحد ما ينشر
 *  - الأرقام: YouTube Data API v3 (videos.list) بتوكن يوتيوب الموجود في الإعدادات
 *
 * الجداول:
 *  yt_videos(video_id PK, channel, title, published_at, views, likes, comments, updated_at)
 *  yt_slots(channel, slot_at, title, video_id, PRIMARY KEY(channel, slot_at))
 */

import { ytAccessToken, getSetting, setSetting, ytConfigured } from "./video.js";

/* كل الأوقات بتوقيت القاهرة (UTC+2 بدون توقيت صيفي) */
const CAIRO_OFFSET_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 3;

const YT_CHANNELS = [
 { key: "aqwal", id: "UC9BlY3wJMZQLBI72DlVGsHw", name: "أقوال", slots: [[14, 0], [20, 0]] },
 { key: "techhouse", id: "UCMJq-1hAlJI633QY1lkCiZQ", name: "Tech House", slots: [[11, 0], [15, 0], [19, 0]] },
 { key: "hadath", id: "UC_fSPyrd__yTfleJEn7dyzQ", name: "حدث في مثل هذا اليوم", slots: [[9, 0]] },
 { key: "everyday", id: "UC3bOh6PR0uL6UTyWspD2abA", name: "Everyday Tech Lab", slots: [[16, 0]] },
 { key: "wisdom", id: "UCd6jAG7keJFsapHN3CCPcOA", name: "Wisdom Echo", slots: [[21, 0]] }
];

const channelByKey = key => YT_CHANNELS.find(c => c.key === key) || null;
const channelById = id => YT_CHANNELS.find(c => c.id === id) || null;

async function ensureYtSchema(db) {
 await db.prepare(`CREATE TABLE IF NOT EXISTS yt_videos (
  video_id TEXT PRIMARY KEY,
  channel TEXT,
  title TEXT,
  published_at TEXT,
  views INTEGER DEFAULT 0,
  likes INTEGER DEFAULT 0,
  comments INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
 )`).run();

 await db.prepare(`CREATE TABLE IF NOT EXISTS yt_slots (
  channel TEXT NOT NULL,
  slot_at TEXT NOT NULL,
  title TEXT,
  video_id TEXT,
  PRIMARY KEY (channel, slot_at)
 )`).run();
}

/* تحويل لحظة إلى يوم/ساعة القاهرة */
function cairoParts(ms) {
 const d = new Date(ms + CAIRO_OFFSET_MS);
 return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}

function cairoSlotMs(dayStartMs, hour, minute) {
 const p = cairoParts(dayStartMs);
 return Date.UTC(p.y, p.m, p.d, hour, minute) - CAIRO_OFFSET_MS;
}

function cairoDayStartMs(ms) {
 const p = cairoParts(ms);
 return Date.UTC(p.y, p.m, p.d) - CAIRO_OFFSET_MS;
}

const iso = ms => new Date(ms).toISOString();

/* ---------- قراءة الأرقام من يوتيوب ---------- */

async function ytGet(env, token, path, params) {
 const u = new URL("https://www.googleapis.com/youtube/v3/" + path);
 for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, v);
 const r = await fetch(u.toString(), { headers: { Authorization: "Bearer " + token } });
 const d = await r.json().catch(() => ({}));
 if (!r.ok) throw Error(d?.error?.message || "تعذر قراءة بيانات يوتيوب");
 return d;
}

async function uploadsPlaylistId(env, token, channel) {
 const cached = await getSetting(env, "yt_uploads_" + channel.key);
 if (cached) return cached;
 const d = await ytGet(env, token, "channels", { part: "contentDetails", id: channel.id });
 const pl = d?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
 if (pl) await setSetting(env, "yt_uploads_" + channel.key, pl);
 return pl || "";
}

/* يقرأ آخر فيديوهات كل قناة ويحدّث الأرقام في yt_videos */
async function refreshYoutube(env) {
 if (!env.DB) throw Error("DB غير مربوطة");
 if (!ytConfigured(env)) throw Error("يوتيوب غير مضبوط (YT_CLIENT_ID / YT_CLIENT_SECRET)");

 await ensureYtSchema(env.DB);

 const token = await ytAccessToken(env);
 const now = Date.now();
 const horizon = now - 10 * DAY_MS;
 const ids = new Set();

 for (const channel of YT_CHANNELS) {
  let playlist = "";
  try {
   playlist = await uploadsPlaylistId(env, token, channel);
  } catch (e) {
   console.log("yt uploads", channel.key, e.message);
   continue;
  }
  if (!playlist) continue;

  let items = [];
  try {
   const d = await ytGet(env, token, "playlistItems", {
    part: "contentDetails", playlistId: playlist, maxResults: "10"
   });
   items = d?.items || [];
  } catch (e) {
   console.log("yt playlistItems", channel.key, e.message);
   continue;
  }

  for (const it of items) {
   const vid = it?.contentDetails?.videoId;
   const pub = it?.contentDetails?.videoPublishedAt;
   if (!vid) continue;
   if (pub && Date.parse(pub) < horizon) continue;
   ids.add(vid);
  }
 }

 let updated = 0;
 const list = [...ids];
 for (let i = 0; i < list.length; i += 50) {
  const chunk = list.slice(i, i + 50);
  const d = await ytGet(env, token, "videos", {
   part: "snippet,statistics", id: chunk.join(","), maxResults: "50"
  });
  for (const v of d?.items || []) {
   const ch = channelById(v.snippet?.channelId);
   if (!ch) continue;
   await env.DB.prepare(`INSERT INTO yt_videos (video_id, channel, title, published_at, views, likes, comments, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(video_id) DO UPDATE SET
     title=excluded.title, published_at=excluded.published_at,
     views=excluded.views, likes=excluded.likes, comments=excluded.comments,
     updated_at=CURRENT_TIMESTAMP`)
    .bind(v.id, ch.key, v.snippet?.title || "", v.snippet?.publishedAt || null,
     Number(v.statistics?.viewCount || 0), Number(v.statistics?.likeCount || 0),
     Number(v.statistics?.commentCount || 0)).run();
   updated++;
  }
 }

 /* تنظيف: لا نحتفظ بأكثر من 30 يوماً */
 await env.DB.prepare("DELETE FROM yt_videos WHERE published_at IS NOT NULL AND published_at < ?")
  .bind(iso(now - 30 * DAY_MS)).run();

 await setSetting(env, "yt_last_refresh", iso(now));
 return { updated, channels: YT_CHANNELS.length };
}

/* ---------- بناء الجدول ---------- */

/* صف واحد لكل موعد نشر في النافذة + كل فيديو اتنشر برّه المواعيد */
async function ytTable(env, nowMs) {
 if (!env.DB) throw Error("DB غير مربوطة");
 await ensureYtSchema(env.DB);

 const now = nowMs || Date.now();
 const from = now - WINDOW_DAYS * DAY_MS;
 const to = now + WINDOW_DAYS * DAY_MS;

 const vids = (await env.DB.prepare(
  "SELECT video_id, channel, title, published_at, views, likes, comments FROM yt_videos WHERE published_at >= ? ORDER BY published_at DESC"
 ).bind(iso(from)).all()).results || [];

 const slotRows = (await env.DB.prepare(
  "SELECT channel, slot_at, title, video_id FROM yt_slots WHERE slot_at >= ? AND slot_at <= ?"
 ).bind(iso(from), iso(to)).all()).results || [];

 /* أسماء القنوات في yt_slots بتيجي بشكلين: مفتاح اللوحة (techhouse/aqwal)
  * أو اسم القناة زي ما هو ("Tech-House"/"اقوال")، والتواريخ بأشكال مختلفة.
  * المطابقة بالمفتاح الموحّد + الدقيقة، عشان خطة العناوين توصل للصف المجدول. */
 const CHANNEL_ALIAS = {
  "Tech-House": "techhouse", "Tech House": "techhouse", "tech house": "techhouse",
  "اقوال": "aqwal", "أقوال": "aqwal",
  "حدث في مثل هذا اليوم": "hadath", "Everyday Tech Lab": "everyday", "Wisdom Echo": "wisdom"
 };
 const slotKey = (channel, at) => {
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return "";
  return (CHANNEL_ALIAS[channel] || channel) + "|" + Math.floor(ms / 60000);
 };
 const slotByKey = new Map(slotRows.map(r => [slotKey(r.channel, r.slot_at), r]));
 const usedVideos = new Set(slotRows.map(r => r.video_id).filter(Boolean));
 const rows = [];

 /* 1) مواعيد الجدول: من أول يوم في النافذة لآخر يوم فيها */
 const firstDay = cairoDayStartMs(from);
 for (let day = 0; day <= WINDOW_DAYS + 1; day++) {
  const dayStart = firstDay + day * DAY_MS;
  for (const channel of YT_CHANNELS) {
   for (const [h, mi] of channel.slots) {
    const at = cairoSlotMs(dayStart, h, mi);
    if (at < from || at > to) continue;

    const key = slotKey(channel.key, iso(at));
    const stored = slotByKey.get(key);

    /* مطابقة تلقائية: فيديو منشور على نفس القناة في نفس اليوم وفرقه أقل من ٣ ساعات */
    let match = stored?.video_id ? vids.find(v => v.video_id === stored.video_id) : null;
    if (!match) {
     match = vids.find(v => v.channel === channel.key && !usedVideos.has(v.video_id) &&
      Math.abs(Date.parse(v.published_at) - at) < 3 * 60 * 60 * 1000);
    }
    if (match) usedVideos.add(match.video_id);

    let status;
    if (match) status = "published";
    else if (at > now) status = "scheduled";
    else status = "late";

    /* "متأخر" لليوم الحالي فقط — المواعيد القديمة اللي فاتت من غير فيديو لا تُعرض */
    if (status === "late" && at < cairoDayStartMs(now)) continue;

    rows.push({
     channel: channel.key,
     channelName: channel.name,
     slotAt: iso(at),
     title: match?.title || stored?.title || "",
     videoId: match?.video_id || stored?.video_id || "",
     status,
     views: match ? Number(match.views || 0) : null,
     likes: match ? Number(match.likes || 0) : null,
     comments: match ? Number(match.comments || 0) : null
    });
   }
  }
 }

 /* 2) فيديوهات اتنشرت برّه المواعيد (رفع يدوي مثلاً) */
 for (const v of vids) {
  if (usedVideos.has(v.video_id)) continue;
  const ch = channelByKey(v.channel);
  rows.push({
   channel: v.channel,
   channelName: ch?.name || v.channel,
   slotAt: v.published_at,
   title: v.title,
   videoId: v.video_id,
   status: "published",
   views: Number(v.views || 0),
   likes: Number(v.likes || 0),
   comments: Number(v.comments || 0),
   offSchedule: true
  });
 }

 /* ترتيب زمني تصاعدي: من أقدم يوم في النافذة لأبعد يوم — فيبقى كل يوم مجموعة واحدة */
 rows.sort((a, b) => Date.parse(a.slotAt) - Date.parse(b.slotAt));

 const published = rows.filter(r => r.status === "published");
 const totals = published.reduce((acc, r) => {
  acc.views += r.views || 0; acc.likes += r.likes || 0; acc.comments += r.comments || 0; return acc;
 }, { views: 0, likes: 0, comments: 0 });

 return {
  ok: true,
  now: iso(now),
  windowDays: WINDOW_DAYS,
  lastRefresh: (await getSetting(env, "yt_last_refresh")) || null,
  totals: { videos: published.length, ...totals },
  channels: YT_CHANNELS.map(c => ({ key: c.key, id: c.id, name: c.name })),
  rows
 };
}

/* تسجيل فيديو مخطط (يستخدمه خط النشر قبل النشر) */
async function recordYtSlot(env, channelKey, slotIso, title, videoId) {
 await ensureYtSchema(env.DB);
 await env.DB.prepare(`INSERT INTO yt_slots (channel, slot_at, title, video_id) VALUES (?, ?, ?, ?)
  ON CONFLICT(channel, slot_at) DO UPDATE SET title=excluded.title, video_id=COALESCE(excluded.video_id, yt_slots.video_id)`)
  .bind(channelKey, slotIso, title || null, videoId || null).run();
}

export { YT_CHANNELS, ensureYtSchema, refreshYoutube, ytTable, recordYtSlot };
