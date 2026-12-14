/* أقوال — صفحة الإحصائيات: أرقام كل قناة على كل منصة
 * يوتيوب: مشتركون + مشاهدات القناة + تفاعل آخر ٧ أيام من جدول yt_videos
 * فيسبوك: متابعون + تفاعل آخر المنشورات (لو الصفحة مربوطة بتوكن النشر)
 * إنستجرام: متابعون + تفاعل آخر الوسائط، والـinsights لو مرفوضة بترجع null (تظهر «غير متاح»)
 *
 * النتائج بتتخزن ١٥ دقيقة في stats_cache عشان ما نضربش حدود الـAPI مع كل فتحة للصفحة.
 */

import { GRAPH_VERSION, pageId } from "./config.js";
import { ytAccessToken, igContext } from "./video.js";
import { YT_CHANNELS } from "./youtube.js";

const CACHE_MS = 15 * 60 * 1000;

async function ensureCache(DB) {
 await DB.prepare(
  `CREATE TABLE IF NOT EXISTS stats_cache (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)`
 ).run();
}

async function readCache(env, key) {
 try {
  await ensureCache(env.DB);
  const row = await env.DB.prepare("SELECT value,updated_at FROM stats_cache WHERE key=?").bind(key).first();
  if (!row) return null;
  if (Date.now() - Number(row.updated_at) > CACHE_MS) return null;
  return JSON.parse(row.value);
 } catch (e) {
  return null;
 }
}

async function writeCache(env, key, value) {
 try {
  await ensureCache(env.DB);
  await env.DB.prepare(
   "INSERT INTO stats_cache (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at"
  ).bind(key, JSON.stringify(value), Date.now()).run();
 } catch (e) {
  console.log("stats cache:", e.message);
 }
}

const num = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));

/* ---------- يوتيوب ---------- */

async function youtubeStats(env) {
 const out = YT_CHANNELS.map(c => ({
  channel: c.name, platform: "يوتيوب", key: c.key,
  followers: null, views: null, engagement: null, note: null
 }));

 try {
  const token = await ytAccessToken(env);
  const ids = YT_CHANNELS.map(c => c.id).join(",");
  const r = await fetch(`https://www.googleapis.com/youtube/v3/channels?part=statistics&id=${encodeURIComponent(ids)}&access_token=${encodeURIComponent(token)}`);
  const d = await r.json();
  const byId = {};
  for (const item of d.items || []) byId[item.id] = item.statistics || {};
  for (const row of out) {
   const c = YT_CHANNELS.find(x => x.key === row.key);
   const s = byId[c.id] || {};
   row.followers = num(s.subscriberCount);
   row.views = num(s.viewCount);
   row.videos = num(s.videoCount);
   row.hiddenSubs = !!s.hiddenSubscriberCount;
  }
 } catch (e) {
  for (const row of out) row.note = "تعذر القراءة";
 }

 /* تفاعل آخر ٧ أيام من الفيديوهات المسجلة */
 try {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const rows = await env.DB.prepare(
   "SELECT channel, SUM(COALESCE(likes,0)) likes, SUM(COALESCE(comments,0)) comments FROM yt_videos WHERE published_at >= ? GROUP BY channel"
  ).bind(since).all();
  const agg = {};
  for (const r of rows.results || []) agg[r.channel] = r;
  for (const row of out) {
   const a = agg[row.key];
   row.engagement = a ? num(a.likes) + num(a.comments) : 0;
  }
 } catch (e) {
  for (const row of out) if (row.engagement === null) row.engagement = null;
 }

 return out;
}

/* ---------- فيسبوك ---------- */

async function facebookStats(env) {
 if (!env.PAGE_ACCESS_TOKEN) {
  return [{ channel: "صفحة أقوال", platform: "فيسبوك", followers: null, views: null, engagement: null, note: "غير متاح" }];
 }
 const token = env.PAGE_ACCESS_TOKEN;
 const page = pageId(env);
 const out = { channel: "", platform: "فيسبوك", followers: null, views: null, engagement: null, note: null };

 try {
  const r = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${page}?fields=name,followers_count,fan_count&access_token=${encodeURIComponent(token)}`);
  const d = await r.json();
  out.channel = d.name || "صفحة أقوال";
  out.followers = num(d.followers_count ?? d.fan_count);
 } catch (e) {
  out.channel = "صفحة أقوال";
  out.note = "تعذر القراءة";
 }

 /* مشاهدات فيديو الصفحة آخر ٧ أيام + تفاعل آخر المنشورات */
 try {
  const since = Math.floor((Date.now() - 7 * 24 * 60 * 60 * 1000) / 1000);
  const r = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${page}/videos?fields=id,created_time,likes.summary(true),comments.summary(true)&since=${since}&limit=50&access_token=${encodeURIComponent(token)}`);
  const d = await r.json();
  let eng = 0;
  for (const v of d.data || []) {
   eng += num(v.likes?.summary?.total_count) || 0;
   eng += num(v.comments?.summary?.total_count) || 0;
  }
  out.engagement = eng;
 } catch (e) {
  out.engagement = null;
 }

 return [out];
}

/* ---------- إنستجرام ---------- */

async function instagramStats(env) {
 const out = { channel: "إنستجرام", platform: "إنستجرام", followers: null, views: null, engagement: null, note: null };
 try {
  const { base, token, id } = await igContext(env);
  const r = await fetch(`${base}/${id}?fields=username,followers_count,media_count&access_token=${encodeURIComponent(token)}`);
  const d = await r.json();
  if (d.error) throw Error(d.error.message);
  out.channel = d.username ? "@" + d.username : "إنستجرام";
  out.followers = num(d.followers_count);
  out.videos = num(d.media_count);

  /* تفاعل آخر ٢٥ وسيط */
  try {
   const m = await fetch(`${base}/${id}/media?fields=like_count,comments_count&limit=25&access_token=${encodeURIComponent(token)}`);
   const md = await m.json();
   if (!md.error) {
    let eng = 0;
    for (const x of md.data || []) eng += (num(x.like_count) || 0) + (num(x.comments_count) || 0);
    out.engagement = eng;
   }
  } catch (e) {}

  /* الوصول والانطباعات: لو ميتا رافضة الصلاحية تفضل «غير متاح» */
  try {
   const i = await fetch(`${base}/${id}/insights?metric=reach&period=day&access_token=${encodeURIComponent(token)}`);
   const id2 = await i.json();
   const v = id2?.data?.[0]?.values?.slice(-1)?.[0]?.value;
   if (!id2.error && v !== undefined) out.views = num(v);
  } catch (e) {}
 } catch (e) {
  out.channel = "إنستجرام";
  out.note = "غير متاح";
 }
 return [out];
}

export async function channelStats(env) {
 const cached = await readCache(env, "channels");
 if (cached) return cached;

 const [yt, fb, ig] = await Promise.all([
  youtubeStats(env).catch(() => []),
  facebookStats(env).catch(() => []),
  instagramStats(env).catch(() => [])
 ]);

 const rows = [...yt, ...fb, ...ig];
 const payload = { rows, updated: new Date().toISOString() };
 await writeCache(env, "channels", payload);
 return payload;
}
