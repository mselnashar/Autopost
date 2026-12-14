/* أقوال — صفحة الإحصائيات: أرقام كل قناة على كل منصة
 *
 * الأرقام الحقيقية بس. أي منصة مش مربوطة أو مالها API إحصائيات بتظهر «غير متاح» مع سبب قصير.
 *  - يوتيوب: المشتركون ومشاهدات القناة من YouTube Data API، والتفاعل = لايكات + تعليقات آخر ٧ أيام
 *  - فيسبوك: متابعو الصفحة + تفاعل آخر فيديوهاتها (لازم توكن الصفحة)
 *  - إنستجرام: المتابعون + تفاعل آخر ٢٥ وسيط، والوصول لو ميتا سمحت
 *  - تيليجرام: عدد المشتركين من Bot API (البوت لازم يكون عضو/أدمن في القناة)
 *  - بلوجر: مفيش API إحصائيات
 *  - تيك توك / إكس: الحساب مش مربوط
 *
 * النتائج بتتخزن ١٥ دقيقة في stats_cache عشان ما نضربش حدود الـAPI مع كل فتحة للصفحة.
 */

import { GRAPH_VERSION, pageId } from "./config.js";
import { ytAccessToken, igContext } from "./video.js";
import { YT_CHANNELS } from "./youtube.js";

const CACHE_MS = 15 * 60 * 1000;

export const PLATFORM_ORDER = ["يوتيوب", "فيسبوك", "إنستجرام", "تيليجرام", "بلوجر", "تيك توك", "إكس"];

const NOT_LINKED = "الحساب مش مربوط";
const NO_API = "بلوجر مفيش إحصائيات API";

const num = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));

async function ensureCache(DB) {
 await DB.prepare(`CREATE TABLE IF NOT EXISTS stats_cache (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)`).run();
}

async function readCache(env, key, valid) {
 try {
  await ensureCache(env.DB);
  const row = await env.DB.prepare("SELECT value,updated_at FROM stats_cache WHERE key=?").bind(key).first();
  if (!row) return null;
  if (Date.now() - Number(row.updated_at) > CACHE_MS) return null;
  const parsed = JSON.parse(row.value);
  /* شكل قديم أو ناقص = نتجاهله ونعيد الحساب بدل ما نرجّع صفحة فاضية */
  if (typeof valid === "function" && !valid(parsed)) return null;
  return parsed;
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

const row = (platform, extra = {}) => ({
 platform,
 followers: extra.followers ?? null,
 views: extra.views ?? null,
 engagement: extra.engagement ?? null,
 note: extra.note ?? null
});

/* ---------- يوتيوب ---------- */

async function youtubeByChannel(env) {
 const map = {};
 try {
  const token = await ytAccessToken(env);
  const ids = YT_CHANNELS.map(c => c.id).join(",");
  const r = await fetch(`https://www.googleapis.com/youtube/v3/channels?part=statistics&id=${encodeURIComponent(ids)}&access_token=${encodeURIComponent(token)}`);
  const d = await r.json();
  for (const item of d.items || []) map[item.id] = item.statistics || {};
 } catch (e) {
  for (const c of YT_CHANNELS) map[c.id] = null;
 }

 const engage = {};
 try {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const rows = await env.DB.prepare(
   "SELECT channel, SUM(COALESCE(likes,0)) likes, SUM(COALESCE(comments,0)) comments FROM yt_videos WHERE published_at >= ? GROUP BY channel"
  ).bind(since).all();
  for (const r of rows.results || []) engage[r.channel] = (num(r.likes) || 0) + (num(r.comments) || 0);
 } catch (e) {}

 const out = {};
 for (const c of YT_CHANNELS) {
  const s = map[c.id];
  out[c.key] = row("يوتيوب", s === null
   ? { note: "تعذر القراءة" }
   : {
    followers: s ? num(s.subscriberCount) : null,
    views: s ? num(s.viewCount) : null,
    engagement: engage[c.key] ?? 0
   });
 }
 return out;
}

/* ---------- فيسبوك ---------- */

async function facebookPage(env, page) {
 const token = env.PAGE_ACCESS_TOKEN;
 if (!token) return row("فيسبوك", { note: "الصفحة مش مربوطة بالتطبيق" });
 const out = row("فيسبوك");
 try {
  const r = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${page}?fields=name,followers_count,fan_count&access_token=${encodeURIComponent(token)}`);
  const d = await r.json();
  if (d.error) return row("فيسبوك", { note: "غير متاح" });
  out.followers = num(d.followers_count ?? d.fan_count);
 } catch (e) {
  return row("فيسبوك", { note: "تعذر القراءة" });
 }
 try {
  const since = Math.floor((Date.now() - 7 * 24 * 60 * 60 * 1000) / 1000);
  const r = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${page}/videos?fields=likes.summary(true),comments.summary(true)&since=${since}&limit=50&access_token=${encodeURIComponent(token)}`);
  const d = await r.json();
  if (!d.error) {
   let eng = 0;
   for (const v of d.data || []) {
    eng += num(v.likes?.summary?.total_count) || 0;
    eng += num(v.comments?.summary?.total_count) || 0;
   }
   out.engagement = eng;
  }
 } catch (e) {}
 return out;
}

/* ---------- إنستجرام ---------- */

async function instagramRow(env) {
 try {
  const { base, token, id } = await igContext(env);
  const r = await fetch(`${base}/${id}?fields=username,followers_count&access_token=${encodeURIComponent(token)}`);
  const d = await r.json();
  if (d.error) return row("إنستجرام", { note: "غير متاح" });
  const out = row("إنستجرام", { followers: num(d.followers_count) });
  try {
   const m = await fetch(`${base}/${id}/media?fields=like_count,comments_count&limit=25&access_token=${encodeURIComponent(token)}`);
   const md = await m.json();
   if (!md.error) {
    let eng = 0;
    for (const x of md.data || []) eng += (num(x.like_count) || 0) + (num(x.comments_count) || 0);
    out.engagement = eng;
   }
  } catch (e) {}
  return out;
 } catch (e) {
  return row("إنستجرام", { note: "غير متاح" });
 }
}

/* ---------- تيليجرام ---------- */

async function telegramRow(env) {
 if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return row("تيليجرام", { note: "البوت مش مضبوط" });
 try {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getChatMemberCount?chat_id=${encodeURIComponent(env.TELEGRAM_CHAT_ID)}`);
  const d = await r.json();
  if (!d.ok) return row("تيليجرام", { note: "البوت مش أدمن في القناة" });
  return row("تيليجرام", { followers: num(d.result) });
 } catch (e) {
  return row("تيليجرام", { note: "تعذر القراءة" });
 }
}

export async function channelStats(env) {
 const CACHE_KEY = "channels:v2";
 const cached = await readCache(env, CACHE_KEY, v => Array.isArray(v?.channels) && v.channels.length > 0);
 if (cached) return cached;

 const [yt, fbAqwal, ig, tg] = await Promise.all([
  youtubeByChannel(env).catch(() => ({})),
  facebookPage(env, pageId(env)).catch(() => row("فيسبوك", { note: "غير متاح" })),
  instagramRow(env).catch(() => row("إنستجرام", { note: "غير متاح" })),
  telegramRow(env).catch(() => row("تيليجرام", { note: "غير متاح" }))
 ]);

 const channels = [
  {
   key: "aqwal", name: "أقوال",
   platforms: [yt.aqwal, fbAqwal, ig, tg, row("بلوجر", { note: NO_API }), row("تيك توك", { note: NOT_LINKED }), row("إكس", { note: NOT_LINKED })]
  },
  {
   key: "techhouse", name: "Tech House",
   platforms: [yt.techhouse, row("بلوجر", { note: NO_API }), row("إكس", { note: NOT_LINKED })]
  },
  {
   key: "hadath", name: "حدث في مثل هذا اليوم",
   platforms: [yt.hadath, row("فيسبوك", { note: "الصفحة مش مربوطة بالتطبيق" })]
  },
  { key: "everyday", name: "Everyday Tech Lab", platforms: [yt.everyday] },
  { key: "wisdom", name: "Wisdom Echo", platforms: [yt.wisdom] }
 ];

 for (const ch of channels) {
  ch.platforms = ch.platforms
   .filter(Boolean)
   .sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform));
 }

 const payload = { channels, updated: new Date().toISOString() };
 await writeCache(env, CACHE_KEY, payload);
 return payload;
}
