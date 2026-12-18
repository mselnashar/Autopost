/* أقوال — لوحتا «فيسبوك» و«إنستجرام»: جدول النشر لكل الصفحات + التفاعل الحقيقي
 *
 * الأرقام الحقيقية بس. أي رقم ماوصلناش له بيتعرض «غير متاح» في الواجهة، مش صفر ولا رقم مخترع.
 *  - فيسبوك: الجدول من D1 (posts / fb_posts / yt_slots)، والتفاعل من Graph
 *    لصفحة أقوال بس، لأنها الصفحة الوحيدة اللي توكنها موجود في الوركر.
 *  - إنستجرام: المنشور من ig_posts، والتفاعل من Graph بالـmedia_id.
 *  - الجدول: آخر ٣ أيام + الـ٣ الجايين، زي تاب يوتيوب.
 */

import { GRAPH_VERSION } from "./config.js";
import { igContext } from "./video.js";

const DAY_MS = 86400000;
const BACK_DAYS = 3;
const FWD_DAYS = 3;

const AQWAL_PAGE = "282216368809712";
const TH_PAGE = "623293621140761";
const HADATH_PAGE = "828268430608236";

export const FB_PAGES = [
 { id: AQWAL_PAGE, name: "أقوال" },
 { id: TH_PAGE, name: "Tech house" },
 { id: HADATH_PAGE, name: "حدث في مثل هذا اليوم" }
];

const iso = ms => new Date(ms).toISOString();

/* تواريخ D1 بتيجي بأكتر من شكل: «2026-12-17 19:02:05» (UTC)، أو ISO بـ+0000.
 * من غير توحيد الشكل المقارنة بتغلط، فبنحوّل كل حاجة لمللي ثانية. */
function parseTs(value) {
 if (!value) return NaN;
 let s = String(value).trim().replace(" ", "T");
 if (!/(Z|[+-]\d\d:?\d\d)$/.test(s)) s += "Z";
 return Date.parse(s);
}

const firstLine = text => String(text || "").split("\n")[0].trim().slice(0, 140);

const fbLink = postId => "https://www.facebook.com/" + String(postId).replace("_", "/posts/");

async function graphJson(url) {
 try {
  const r = await fetch(url, { headers: { "User-Agent": "AqwalDashboard/1.0" } });
  return await r.json();
 } catch (e) {
  return { error: { message: e.message } };
 }

}

/* تفاعل بوست فيسبوك. كل رقم لوحده، عشان صلاحية ناقصة في حاجة ما تمنعش الباقي. */
async function fbEngagement(token, postId) {
 const out = { likes: null, comments: null, shares: null };
 if (!token) return out;
 const base = `https://graph.facebook.com/${GRAPH_VERSION}/${postId}`;
 const q = fields => `${base}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;

 const likes = await graphJson(q("likes.summary(true).limit(0)"));
 if (!likes.error) out.likes = likes.likes?.summary?.total_count ?? null;

 const comments = await graphJson(q("comments.summary(true).limit(0)"));
 if (!comments.error) out.comments = comments.comments?.summary?.total_count ?? null;

 const shares = await graphJson(q("shares"));
 if (!shares.error) out.shares = shares.shares?.count ?? null;

 return out;
}

async function igEngagement(env, mediaId) {
 const out = { likes: null, comments: null };
 if (!mediaId) return out;
 try {
  const ctx = await igContext(env);
  const d = await graphJson(`${ctx.base}/${mediaId}?fields=like_count,comments_count&access_token=${encodeURIComponent(ctx.token)}`);
  if (d.error) return out;
  out.likes = d.like_count ?? null;
  out.comments = d.comments_count ?? null;
 } catch (e) {
  /* مفيش توكن إنستجرام = غير متاح، مش خطأ في اللوحة */
 }
 return out;
}

async function table(env, sql, params = []) {
 try {
  const r = await env.DB.prepare(sql).bind(...params).all();
  return r.results || [];
 } catch (e) {
  return [];
 }
}

async function facebookRows(env, from, to, now) {
 const rows = [];
 const push = r => rows.push(r);

 /* (١) المنشور فعلًا: من posts (أقوال وحدث) */
 const published = await table(
  env,
  "SELECT id, content, facebook_post_id, published_at FROM posts " +
  "WHERE facebook_post_id IS NOT NULL AND facebook_post_id <> '' AND published_at IS NOT NULL " +
  "ORDER BY id DESC LIMIT 60"
 );
 for (const p of published) {
  const at = parseTs(p.published_at);
  if (!(at >= from && at <= now)) continue;
  const page = FB_PAGES.find(x => p.facebook_post_id.startsWith(x.id + "_"));
  if (!page) continue;
  push({
   page: page.id,
   pageName: page.name,
   at: iso(at),
   title: firstLine(p.content),
   status: "published",
   link: fbLink(p.facebook_post_id),
   postId: p.facebook_post_id,
   likes: null,
   comments: null,
   shares: null
  });
 }

 /* (٢) المجدول على أقوال: posts status=scheduled */
 const planned = await table(
  env,
  "SELECT id, content, scheduled_at FROM posts WHERE status='scheduled' AND scheduled_at IS NOT NULL " +
  "ORDER BY scheduled_at LIMIT 60"
 );
 for (const p of planned) {
  const at = parseTs(p.scheduled_at);
  if (!(at >= from && at <= to)) continue;
  push({
   page: AQWAL_PAGE,
   pageName: "أقوال",
   at: iso(at),
   title: firstLine(p.content),
   status: at < now ? "failed" : "scheduled",
   link: "",
   postId: "",
   likes: null,
   comments: null,
   shares: null
  });
 }

 /* (٣) المجدول على حدث: fb_posts */
 const hadathPlanned = await table(
  env,
  "SELECT id, topic, caption, scheduled_at, status, fb_post_id, permalink FROM fb_posts " +
  "WHERE page_id=? AND status='scheduled' AND scheduled_at IS NOT NULL ORDER BY scheduled_at LIMIT 30",
  [HADATH_PAGE]
 );
 for (const p of hadathPlanned) {
  const at = parseTs(p.scheduled_at);
  if (!(at >= from && at <= to)) continue;
  push({
   page: HADATH_PAGE,
   pageName: "حدث في مثل هذا اليوم",
   at: iso(at),
   title: firstLine(p.topic || p.caption),
   status: at < now ? "failed" : "scheduled",
   link: p.permalink || "",
   postId: p.fb_post_id || "",
   likes: null,
   comments: null,
   shares: null
  });
 }

 /* (٤) Tech house: مفيش جدول بوستات في D1 — البوستات بتتنشر مع مواعيد يوتيوب
  *      بنفس العنوان، فالجدول من yt_slots، والتفاعل «غير متاح» لأن توكن الصفحة
  *      مش في الوركر. */
 const thSlots = await table(
  env,
  "SELECT slot_at, title, video_id FROM yt_slots WHERE channel='Tech-House' AND slot_at >= ? AND slot_at <= ? ORDER BY slot_at",
  [iso(from), iso(to)]
 );
 for (const s of thSlots) {
  const at = parseTs(s.slot_at);
  if (Number.isNaN(at)) continue;
  push({
   page: TH_PAGE,
   pageName: "Tech house",
   at: iso(at),
   title: s.title || "",
   status: "published",
   link: "",
   postId: "",
   likes: null,
   comments: null,
   shares: null,
   note: "التفاعل غير متاح — توكن الصفحة مش في الوركر"
  });
 }

 /* (٥) التفاعل: أقوال بس، لأن توكنها هو الموجود */
 const token = env.PAGE_ACCESS_TOKEN;
 if (token) {
  const targets = rows.filter(r => r.page === AQWAL_PAGE && r.postId && r.status === "published").slice(0, 12);
  await Promise.all(targets.map(async r => {
   Object.assign(r, await fbEngagement(token, r.postId));
  }));
 }

 rows.sort((a, b) => parseTs(b.at) - parseTs(a.at));

 const totals = { posts: 0, likes: 0, comments: 0, shares: 0 };
 let likesKnown = 0, commentsKnown = 0, sharesKnown = 0;
 for (const r of rows) {
  if (r.status === "published") totals.posts += 1;
  if (typeof r.likes === "number") { totals.likes += r.likes; likesKnown += 1; }
  if (typeof r.comments === "number") { totals.comments += r.comments; commentsKnown += 1; }
  if (typeof r.shares === "number") { totals.shares += r.shares; sharesKnown += 1; }
 }

 return {
  rows,
  totals: {
   posts: totals.posts,
   likes: likesKnown ? totals.likes : null,
   comments: commentsKnown ? totals.comments : null,
   shares: sharesKnown ? totals.shares : null
  }
 };
}

async function instagramRows(env, from, to, now) {
 const rows = [];

 const seen = new Set();

 /* (١) المنشور فعلًا: publish_logs فيها نتيجة إنستجرام لكل بوست اتوزّع عليه */
 const logs = await table(
  env,
  "SELECT l.id, l.post_id, l.created_at, l.platforms, p.content FROM publish_logs l " +
  "LEFT JOIN posts p ON p.id = l.post_id " +
  "WHERE l.platforms LIKE '%instagram%' ORDER BY l.id DESC LIMIT 60"
 );
 for (const l of logs) {
  let parsed;
  try { parsed = JSON.parse(l.platforms || "{}"); } catch (e) { continue; }
  const ig = parsed.instagram;
  if (!ig || !ig.ok || !ig.id) continue;
  const at = parseTs(l.created_at);
  if (!(at >= from && at <= now)) continue;
  seen.add(String(ig.id));
  rows.push({
   page: "instagram",
   pageName: "إنستجرام",
   at: iso(at),
   title: firstLine(l.content) || "منشور",
   status: "published",
   link: "",
   postId: String(ig.id),
   kind: "",
   likes: null,
   comments: null
  });
 }

 /* (٢) مصدر تاني: ig_posts (ريلز وصور منشورة من مسار تاني) */
 const published = await table(
  env,
  "SELECT id, kind, title, media_id, published_at FROM ig_posts WHERE published_at IS NOT NULL " +
  "ORDER BY id DESC LIMIT 40"
 );
 for (const p of published) {
  const at = parseTs(p.published_at);
  if (!(at >= from && at <= now)) continue;
  if (p.media_id && seen.has(String(p.media_id))) continue;
  rows.push({
   page: "instagram",
   pageName: "إنستجرام",
   at: iso(at),
   title: firstLine(p.title) || (p.kind === "reel" ? "ريل" : "صورة"),
   status: "published",
   link: "",
   postId: p.media_id || "",
   kind: p.kind || "",
   likes: null,
   comments: null
  });
 }

 /* المجدول على إنستجرام = نفس خطة منشورات أقوال */
 const planned = await table(
  env,
  "SELECT id, content, scheduled_at FROM posts WHERE status='scheduled' AND scheduled_at IS NOT NULL " +
  "ORDER BY scheduled_at LIMIT 60"
 );
 for (const p of planned) {
  const at = parseTs(p.scheduled_at);
  if (!(at >= from && at <= to)) continue;
  rows.push({
   page: "instagram",
   pageName: "إنستجرام",
   at: iso(at),
   title: firstLine(p.content),
   status: at < now ? "failed" : "scheduled",
   link: "",
   postId: "",
   kind: "",
   likes: null,
   comments: null
  });
 }

 const targets = rows.filter(r => r.status === "published" && r.postId).slice(0, 12);
 await Promise.all(targets.map(async r => {
  Object.assign(r, await igEngagement(env, r.postId));
 }));

 rows.sort((a, b) => parseTs(b.at) - parseTs(a.at));

 const totals = { posts: 0, likes: 0, comments: 0 };
 let likesKnown = 0, commentsKnown = 0;
 for (const r of rows) {
  if (r.status === "published") totals.posts += 1;
  if (typeof r.likes === "number") { totals.likes += r.likes; likesKnown += 1; }
  if (typeof r.comments === "number") { totals.comments += r.comments; commentsKnown += 1; }
 }

 return {
  rows,
  totals: {
   posts: totals.posts,
   likes: likesKnown ? totals.likes : null,
   comments: commentsKnown ? totals.comments : null
  }
 };
}

export async function socialTable(env) {
 if (!env.DB) throw Error("DB غير مربوطة");
 const now = Date.now();
 const from = now - BACK_DAYS * DAY_MS;
 const to = now + FWD_DAYS * DAY_MS;
 const [facebook, instagram] = await Promise.all([
  facebookRows(env, from, to, now),
  instagramRows(env, from, to, now)
 ]);
 return { ok: true, facebook, instagram, updated: iso(now) };
}
