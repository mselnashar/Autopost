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
import { TOPICS, topicFromContent, stripMd } from "./config.js";
import { ensureAutoSchema } from "./db.js";
import { cairoSlot, getHours } from "./time.js";
import { generateAutoContent, generateArticle } from "./generation.js";
import { findWorkingImage, findBlogImage, requireImage, isCreditFree, saveImageToPost, fetchWikiImage, drawTopicCover } from "./images.js";
import { getBlogHours, buildBlogHtml, publishBlogPost } from "./blog.js";
import { publishPost, publishToFacebook, publishStoryFromUrl, autoStoryEnabled } from "./facebook.js";
import { notify, notifyChannel, TG_CHANNEL_LINK } from "./notify.js";
import { callGemini } from "./gemini.js";
import { publishExtraPlatforms } from "./platforms.js";
import { withCard, withLogo } from "./cardgen.js";

/* ---------- اختيار موضوع النشر التلقائي ---------- */

/* أوزان التصنيفات من متوسط نقاط التفاعل — التصنيف الناجح يُختار أكثر */
async function categoryWeights(env) {
 try {
  const rows = (await env.DB.prepare(
   `SELECT p.post_type AS category,AVG(a.score) AS avg_score
    FROM post_analytics a JOIN posts p ON p.id=a.post_id
    WHERE p.post_type IS NOT NULL GROUP BY p.post_type`
  ).all()).results || [];

  const scored = rows.filter(r => r.avg_score > 0);

  if (!scored.length) return null;

  const overall = scored.reduce((t, r) => t + r.avg_score, 0) / scored.length;

  return new Map(scored.map(r => [
   r.category,
   1 + Math.min(2, Math.max(0, (r.avg_score - overall) / (overall || 1)))
  ]));
 } catch (e) {
  console.log("categoryWeights:", e.message);
  return null;
 }
}

/* مواضيعك أولاً، ثم القائمة المدمجة (إن كانت مفعّلة) */
async function pickTopic(env, used) {
 await ensureAutoSchema(env.DB);

 const custom = ((await env.DB.prepare(
  "SELECT category,topic FROM custom_topics ORDER BY id"
 ).all()).results || []).map(r => [r.category, r.topic]);

 const setting = await env.DB.prepare(
  "SELECT value FROM auto_settings WHERE key='use_builtin'"
 ).first();

 const all = [...custom, ...(setting?.value === "0" ? [] : TOPICS)];

 if (!all.length) {
  throw Error("لا توجد مواضيع: أضف مواضيع من الإعدادات أو فعّل القائمة المدمجة");
 }

 const fresh = x => !used.has(x[1]);
 const freshCustom = custom.filter(fresh);
 const freshAll = all.filter(fresh);

 const pool = freshCustom.length ? freshCustom : (freshAll.length ? freshAll : all);

 /* اختيار موزون: التصنيفات الأعلى تفاعلاً ترجّح دون احتكار */
 const weights = await categoryWeights(env);

 if (weights) {
  const w = pool.map(x => weights.get(x[0]) || 1);
  const total = w.reduce((t, x) => t + x, 0);
  let roll = Math.random() * total;

  for (let i = 0; i < pool.length; i++) {
   roll -= w[i];
   if (roll <= 0) return pool[i];
  }
 }

 return pool[Math.floor(Math.random() * pool.length)];
}

/* ---------- تشغيل النشر التلقائي ---------- */

/* وضع المسودات التلقائية (اختياري): AUTO_DRAFT=1 يحفظ المنشور المولّد كمسودة للمراجعة اليدوية بدل النشر المباشر */
function autoDraftEnabled(env) {
 const v = String(env.AUTO_DRAFT || "").trim().toLowerCase();
 return v === "1" || v === "true" || v === "yes";
}

async function runAutomaticPost(env, scheduledTime, force = false, fbOnly = false) {
 await ensureAutoSchema(env.DB);

 const setting = await env.DB.prepare(
  "SELECT value FROM auto_settings WHERE key='enabled'"
 ).first();

 if (setting?.value !== "1") return;

 const slot = cairoSlot(new Date(scheduledTime));

 const hours = await getHours(env);

 /* ساعات بتشتغل عند الدقيقة ٣٠ بدل :٠٠ (مثال: بوست المساء ٨:٣٠) */
 const HALF_HOUR_SLOTS = { 20: 30 };
 const wantMinute = HALF_HOUR_SLOTS[slot.hour] ?? 0;

 if (!force && (slot.minute !== wantMinute || !hours.includes(slot.hour))) return;

 try {
  await env.DB.prepare(
   "INSERT INTO auto_runs (slot_key,status,message) VALUES (?,'running','بدأ تجهيز المنشور')"
  ).bind(slot.key).run();
 } catch (e) {
  if (String(e.message || e).toLowerCase().includes("unique")) return;
  throw e;
 }

 let topic = null;
 let category = null;
 let postId = null;

 try {
  const old = await env.DB.prepare(
   "SELECT topic FROM auto_topics WHERE created_at >= datetime('now','-30 days')"
  ).all();

  const used = new Set((old.results || []).map(x => x.topic));

 /* استبعاد أي موضوع ليه بوست مجدول لسه ما اتنشرش */
 try {
  const sched = (await env.DB.prepare(
   "SELECT topic FROM posts WHERE status='scheduled' AND topic IS NOT NULL AND topic<>''"
  ).all()).results || [];

  sched.forEach(r => used.add(r.topic));
 } catch (e) {
  console.log("scheduledTopics:", e.message);
 }

  [category, topic] = await pickTopic(env, used);

  /* الصورة أولاً: إن لم توجد وكان require_image مفعّلاً يتوقف التشغيل ويُسجَّل السبب */
  let image = null;
  try {
   image = await findWorkingImage(env, topic);
  } catch (e) {
   if (await requireImage(env)) throw e;
   console.log("Image search:", e.message);
  }

  /* إنشاء المحتوى */
  /* مقال المدونة في الساعات المخصصة له — فشله لا يمنع منشور فيسبوك */
  let blogNote = "";
  let blog = null;
  let cardTitle = topic;

  if (!autoDraftEnabled(env) && (await getBlogHours(env)).includes(slot.hour)) {
   try {
    const article = await generateArticle(env, topic, category);

    cardTitle = article.title;

    /* صورة المقال: لو الصورة الحالية صورة احتياطية عامة، نرسم غلاف للموضوع */
    let blogImg = image;
    if (!blogImg || blogImg.fallback) {
     try { blogImg = await findBlogImage(env, topic, category); } catch (e) { console.log("blog image:", e.message); }
    }

    blog = await publishBlogPost(env, {
     title: article.title,
     html: buildBlogHtml(article.body, blogImg),
     labels: ["ALL", category]
    });

    blogNote = " + مقال: " + blog.url;
   } catch (e) {
    blogNote = " (تعذر نشر المقال: " + String(e.message || e).slice(0, 150) + ")";

    /* المقال مايتلغيش: يتسجل في طابور إعادة المحاولة ويتنفذ لوحده بعد شوية */
    try {
     await env.DB.prepare(
      "INSERT INTO blog_retry (topic,category,next_at,last_error) VALUES (?,?,datetime('now','+45 minutes'),?)"
     ).bind(topic, category, String(e.message || e).slice(0, 400)).run();
    } catch (e2) {
     console.log("blog_retry insert:", e2.message);
    }
   }
  }

  let content = await generateAutoContent(env, topic, category);

  /* حارس: أي ملاحظة داخلية (تعذر/فشل/خطأ) ما توصلش لنص منشور منشور */
  content = content.replace(/\s*\((?:تعذر|فشل|خطأ)[^)]*\)/g, "").trim();

  if (blog) content += "\n\n📖 اقرأ المقال كاملاً: " + blog.url;
  const channelText = content;
  content += "\n\n📢 قناتنا على تليجرام: " + TG_CHANNEL_LINK;

  /* حفظ المسودة */
  const saved = await env.DB.prepare(
   `INSERT INTO posts
    (content,post_type,status,image_url,image_page,image_author,image_license)
    VALUES (?,?,'draft',?,?,?,?)`
  ).bind(
   content,
   category,
   image?.url || null,
   image?.page || null,
   image?.author || null,
   image?.license || null
  ).run();

  postId = saved.meta.last_row_id;

  if (image?.logId) {
   await env.DB.prepare(
    "UPDATE image_logs SET post_id=? WHERE id=?"
   ).bind(postId, image.logId).run();
  }

  /* وضع المسودات: يكتفي بالحفظ ويترك النشر للموافقة اليدوية من لوحة التحكم */
  if (autoDraftEnabled(env)) {
   await env.DB.prepare(
    "INSERT OR IGNORE INTO auto_topics (topic,category) VALUES (?,?)"
   ).bind(topic, category).run();

   await env.DB.prepare(
    "UPDATE auto_runs SET status='success',post_id=?,topic=?,message=? WHERE slot_key=?"
   ).bind(postId, topic, "محفوظ كمسودة بانتظار الموافقة (وضع AUTO_DRAFT)", slot.key).run();

   await notify(
    env,
    "📝 مسودة تلقائية جديدة بانتظار المراجعة\n" +
    "الموضوع: " + (topic || "—") + "\n" +
    "رقم المسودة: " + postId
   );

   return;
  }

  /* النشر: فيسبوك بالبطاقة المصممة، والمنصات الإضافية بالصورة الأصلية مع الشعار */
  image = await ensurePubImage(env, image, topic, { postId, context: content });

  /* نشر مع إعادات محاولة: صورة جديدة ثم منشور نصي — مايتسجلش failed قبل ما يجرّبهم */
  const pubRes = await publishWithFallbacks(env, content, image, { title: cardTitle, category, topic, postId });

  image = pubRes.image;

  const logoImage = await withLogo(env, image);
  const fbId = pubRes.fb;
  const retryNote = pubRes.attempts.length ? " (بعد إعادة محاولة: " + pubRes.attempts.join("؛ ") + ")" : "";

  /* المنصات الإضافية المفعّلة — فشلها لا يؤثر على المنشور */
  const igHour = !fbOnly ? (await env.DB.prepare("SELECT value FROM auto_settings WHERE key='ig_text_slot_hour'").first())?.value : null;
  const skipInstagram = /^(?:[01]?\d|2[0-3])$/.test(igHour || "") && slot.hour !== Number(igHour);
  const extras = fbOnly ? { results: {}, note: " (اختبار: فيسبوك فقط)" } : await publishExtraPlatforms(env, content, logoImage, { skipInstagram });

  /* تحديث حالة المنشور */
  await env.DB.prepare(
   "UPDATE posts SET status='published',facebook_post_id=?,published_at=CURRENT_TIMESTAMP WHERE id=?"
  ).bind(fbId, postId).run();

  await env.DB.prepare(
   "INSERT OR IGNORE INTO auto_topics (topic,category) VALUES (?,?)"
  ).bind(topic, category).run();

  await env.DB.prepare(
   "INSERT INTO publish_logs (post_id,result,message,fb_post_id,image_url,platforms) VALUES (?,'success',?,?,?,?)"
  ).bind(postId, fbId + retryNote, fbId, image?.url || null, JSON.stringify(extras.results)).run();

  /* قصة تلقائية (اختيارية) — فشلها لا يؤثر على المنشور */
  let storyNote = "";

  try {
   if (image?.url && await autoStoryEnabled(env)) {
    let storyUrl = null;

    if (isCreditFree(image.license)) {
     storyUrl = image.url;
    } else {
     /* صورة البوست بتشترط ذكر مصدر، والقصص ملهاش تعليق — نرسم غلاف بتاعنا
        (مصدره هويتنا، مش صورة خارجية) بدل ما القصة تتخطى كل يوم */
     try {
      const cov = await drawTopicCover(env, topic, category);
      storyUrl = cov?.url || null;
     } catch (e) {
      console.log("story cover:", e.message);
     }
    }

    if (storyUrl) {
     storyNote = " + قصة: " + await publishStoryFromUrl(env, storyUrl);
    } else {
     storyNote = " (لم تُنشر قصة: الصورة تشترط ذكر المصدر)";
    }
   }
  } catch (e) {
   storyNote = " (تعذر نشر القصة: " + String(e.message || e).slice(0, 150) + ")";
  }

  await env.DB.prepare(
   "UPDATE auto_runs SET status='success',post_id=?,topic=?,message=? WHERE slot_key=?"
  ).bind(postId, topic, "تم النشر: " + fbId + storyNote + blogNote + extras.note, slot.key).run();
 } catch (e) {
  const msg = String(e.message || e).slice(0, 900);

  await env.DB.prepare(
   "INSERT INTO publish_logs (post_id,result,message) VALUES (?,'failed',?)"
  ).bind(postId, msg).run();

  await env.DB.prepare(
   "UPDATE auto_runs SET status='failed',post_id=?,topic=?,message=? WHERE slot_key=?"
  ).bind(postId, topic, msg, slot.key).run();

  await notify(
   env,
   "❌ فشل النشر التلقائي\n" +
   "الموعد: " + slot.hour + ":00 (القاهرة)\n" +
   "الموضوع: " + (topic || "—") + "\n" +
   "السبب: " + msg.slice(0, 600) +
   (/token|oauth|session|permission/i.test(msg)
    ? "\n🔑 غالباً توكن فيسبوك انتهى أو ينقصه صلاحية."
    : "")
  );

  throw e;
 }
}

/* تجهيز الصورة للنشر: يجلب بايتاتها مرة واحدة بدل إعادة جلبها في كل خطوة
   (الجلب المتكرر من رابط /media الداخلي أو ويكيميديا كان يسقط المنشور بخطأ 404)،
   وإن تعذّر الجلب يبحث عن بديل ثم يولّد صورة بدلاً من إسقاط المنشور */
async function ensurePubImage(env, image, topic, opts = {}) {
 const skip = [];

 const grab = async img => {
  if (img?.bytes?.length) return img;
  if (!img?.url) return null;
  try {
   const r = await fetchWikiImage(img.url);
   const blob = await r.blob();
   if (!blob.type.startsWith("image/") || blob.size > 8 * 1024 * 1024) throw Error("صورة غير صالحة");
   return { ...img, bytes: new Uint8Array(await blob.arrayBuffer()) };
  } catch (e) {
   console.log("ensurePubImage:", e.message);
   skip.push(img.url);
   return null;
  }
 };

 let img = await grab(image);

 if (!img) {
  try {
   const fresh = await findWorkingImage(env, topic, { ...opts, skip });
   if (opts.postId) await saveImageToPost(env, opts.postId, fresh);
   img = await grab(fresh);
  } catch (e) {
   console.log("ensurePubImage re-resolve:", e.message);
  }
 }

 if (!img && (await requireImage(env))) {
  throw Error("تعذر تجهيز صورة صالحة للنشر (بحث + توليد)");
 }

 return img;
}

/* نشر مع إعادات محاولة: الصورة المجهزة، ثم صورة جديدة (بحث ثم توليد)، ثم من غير صورة كآخر حل.
   الإعادة لا تحصل إلا لو فشل النشر نفسه؛ لو فيسبوك رجّع معرّفاً مايتكررش النشر. */
async function publishWithFallbacks(env, content, image, meta = {}) {
 const attempts = [];

 const realPublish = async img => {
  const pub = img ? await withCard(env, img, { title: meta.title || "", content, category: meta.category }) : null;
  return { fb: await publishPost(env, content, pub), image: img };
 };

 const realText = async () => ({ fb: await publishToFacebook(env, content), image: null });

 const publish = meta.publisher || realPublish;
 const textPublish = meta.textPublisher || realText;

 const run = async (img, label) => {
  try {
   const r = await publish(img);
   return { ...r, attempts, label };
  } catch (e) {
   attempts.push(label + ": " + String(e.message || e).slice(0, 200));
   return null;
  }
 };

 let r = await run(image, "المحاولة الأولى");

 if (r) return r;

 /* إعادة المحاولة: صورة جديدة بالبحث ثم التوليد (مع استبعاد الرابط الفاشل) */
 try {
  const fresh = await findWorkingImage(env, meta.topic || topicFromContent(content), {
   context: content,
   skip: image?.url ? [image.url] : [],
   noGenerate: !!meta.noGenerate
  });

  if (meta.postId) await saveImageToPost(env, meta.postId, fresh);

  r = await run(fresh, "إعادة المحاولة بصورة جديدة");

  if (r) return r;
 } catch (e) {
  attempts.push("صورة جديدة: " + String(e.message || e).slice(0, 200));
 }

 /* آخر حل: منشور نصي من غير صورة */
 try {
  const t = await textPublish();
  return { ...t, attempts, label: "من غير صورة" };
 } catch (e) {
  attempts.push("من غير صورة: " + String(e.message || e).slice(0, 200));
 }

 throw Error("فشل النشر بعد كل المحاولات — " + attempts.join(" | "));
}

/* نشر مسودة أو منشور مجدول — منطق مشترك بين لوحة التحكم والمجدول */
async function publishStoredPost(env, id, fromStatus = "draft") {
 await ensureAutoSchema(env.DB);

 const allowed = Array.isArray(fromStatus) ? fromStatus : [fromStatus];

 const cur = await env.DB.prepare(
  "SELECT status FROM posts WHERE id=?"
 ).bind(id).first();

 /* حجز ذري لمنع النشر المزدوج */
 const claim = cur && allowed.includes(cur.status)
  ? await env.DB.prepare(
   "UPDATE posts SET status='publishing' WHERE id=? AND status=?"
  ).bind(id, cur.status).run()
  : { meta: { changes: 0 } };

 if (!claim.meta.changes) {
  const e = Error("المسودة غير موجودة أو سبق نشرها");
  e.status = 404;
  throw e;
 }

 const revertTo = cur.status;

 try {
  const p = await env.DB.prepare(
   "SELECT id,content,post_type,image_url,image_page,image_author,image_license,topic FROM posts WHERE id=?"
  ).bind(id).first();

  /* نص نظيف من أي ماركداون قبل النشر (يُحفظ أيضاً حتى تبقى المسودة نظيفة) */
  const content = stripMd(p.content);

  let image = p.image_url
   ? { url: p.image_url, page: p.image_page, author: p.image_author, license: p.image_license }
   : null;

  /* تجهيز الصورة للنشر: بايتات مضمونة أو بديل/توليد — حتى لو تعذّر جلب المحفوظة */
  image = await ensurePubImage(env, image, topicFromContent(content), { postId: id, context: content });

  /* نشر مع إعادات محاولة: صورة جديدة ثم منشور نصي — مايتسجلش failed قبل ما يجرّبهم */
  const pubRes = await publishWithFallbacks(env, content, image, {
   title: topicFromContent(content),
   category: p.post_type,
   topic: p.topic || topicFromContent(content),
   postId: id
  });

  image = pubRes.image;

  const logoImage = await withLogo(env, image);
  const fb = pubRes.fb;

  const retryNote = pubRes.attempts.length ? " (بعد إعادة محاولة: " + pubRes.attempts.join("؛ ") + ")" : "";

  const extras = await publishExtraPlatforms(env, content, logoImage);

  await env.DB.prepare(
   "UPDATE posts SET status='published',facebook_post_id=?,published_at=CURRENT_TIMESTAMP,scheduled_at=NULL,content=? WHERE id=?"
  ).bind(fb, content, id).run();

  await env.DB.prepare(
   "INSERT INTO publish_logs (post_id,result,message,fb_post_id,image_url,platforms) VALUES (?,'success',?,?,?,?)"
  ).bind(id, fb + retryNote, fb, image?.url || null, JSON.stringify(extras.results)).run();

  /* تسجيل الموضوع كمستخدم حتى لا يتكرر خلال 30 يوماً */
  try {
   await env.DB.prepare("INSERT OR IGNORE INTO auto_topics (topic,category) VALUES (?,?)")
    .bind(String(p.topic || topicFromContent(content)).slice(0, 160), String(p.post_type || "").slice(0, 60)).run();
  } catch (e) {
   console.log("topic record:", e.message);
  }

  return fb;
 } catch (e) {
  await env.DB.prepare(
   "UPDATE posts SET status=? WHERE id=? AND status='publishing'"
  ).bind(revertTo, id).run();

  await env.DB.prepare(
   "INSERT INTO publish_logs (post_id,result,message) VALUES (?,'failed',?)"
  ).bind(id, String(e.message || e).slice(0, 900)).run();

  throw e;
 }
}

/* نشر المنشورات المجدولة التي حان موعدها — تُستدعى مع كل دورة كرون */
async function runDueScheduledPosts(env, now = new Date()) {
 await ensureAutoSchema(env.DB);

 /* قاعدة محمد: مفيش بوست من غير فيديو بنفس المحتوى جاهز ومتحقق.
    أي بوست مالوش فيديو متحقق بيتأجل للسلوت اللي بعده بدل ما ينشر. */
 await env.DB.prepare(
  `CREATE TABLE IF NOT EXISTS post_videos (
   post_id INTEGER PRIMARY KEY, video_id TEXT, status TEXT DEFAULT 'pending',
   file TEXT, checked_at TEXT, defer_count INTEGER DEFAULT 0)`
 ).run();

 const due = (await env.DB.prepare(
  "SELECT p.id, p.scheduled_at, v.status AS vstatus, v.video_id, COALESCE(v.defer_count,0) AS defers " +
  "FROM posts p LEFT JOIN post_videos v ON v.post_id = p.id " +
  "WHERE p.status='scheduled' AND p.scheduled_at IS NOT NULL AND p.scheduled_at <= ? ORDER BY p.scheduled_at LIMIT 3"
 ).bind(now.toISOString()).all()).results || [];

 let published = 0;

 for (const row of due) {
  if (row.vstatus !== "verified" || !row.video_id) {
   const next = nextSlotAfter(now);
   await env.DB.prepare("UPDATE posts SET scheduled_at=? WHERE id=? AND status='scheduled'")
    .bind(next.toISOString(), row.id).run();
   await env.DB.prepare(
    "INSERT INTO post_videos (post_id, status, defer_count) VALUES (?, 'pending', 1) " +
    "ON CONFLICT(post_id) DO UPDATE SET defer_count = COALESCE(defer_count,0) + 1"
   ).bind(row.id).run();
   if (Number(row.defers) === 0) {
    await notify(env, "⏸️ بوست مجدول اتأجل: مفيش فيديو بنفس المحتوى متحقق بعد\nرقم المنشور: " + row.id +
     "\nالموعد الجديد: " + next.toISOString()).catch(() => {});
   }
   continue;
  }
  try {
   await publishStoredPost(env, row.id, "scheduled");
   published++;
  } catch (e) {
   /* يعود مسودة ويُبلَّغ عبر تيليجرام */
   await env.DB.prepare(
    "UPDATE posts SET scheduled_at=NULL WHERE id=? AND status='draft'"
   ).bind(row.id).run();

   await notify(
    env,
    "❌ فشل نشر منشور مجدول\nرقم المنشور: " + row.id + "\nالسبب: " +
    String(e.message || e).slice(0, 600)
   );
  }
 }

 return published;
}

/* أقرب سلوت جدولة بعد اللحظة الحالية: ٠٨:٠٠ أو ١٥:٠٠ UTC */
function nextSlotAfter(now) {
 const d = new Date(now.getTime());
 for (let i = 0; i < 3; i++) {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  for (const h of [8, 15]) {
   const cand = new Date(day.getTime() + h * 3600 * 1000);
   if (cand.getTime() > now.getTime() + 60 * 1000) return cand;
  }
  d.setUTCDate(d.getUTCDate() + 1);
 }
 return new Date(now.getTime() + 12 * 3600 * 1000);
}

/* ---------- توسيع قائمة المواضيع تلقائياً ---------- */

const TOPUP_MIN_DEFAULT = 60;   /* أقل عدد مواضيع فريش قبل التوليد */
const TOPUP_BATCH = 8;          /* مواضيع لكل نداء Gemini */
const TOPUP_BATCHES = 5;        /* عدد النداءات في الدورة */
const TOPUP_MAX = 40;           /* أقصى عدد مواضيع في الدورة */

async function topicPoolStats(env) {
 const custom = ((await env.DB.prepare("SELECT topic FROM custom_topics").all()).results || []).map(r => r.topic);
 const old = ((await env.DB.prepare("SELECT topic FROM auto_topics WHERE created_at >= datetime('now','-30 days')").all()).results || []).map(r => r.topic);
 const sched = ((await env.DB.prepare("SELECT topic FROM posts WHERE status='scheduled' AND topic IS NOT NULL AND topic<>''").all()).results || []).map(r => r.topic);
 const used = new Set([...old, ...sched]);
 const fresh = custom.filter(t => !used.has(t));
 return { custom: custom.length, fresh: fresh.length };
}

/* يضيف مواضيع جديدة لقائمة الاختيار عند قلّة الفريش. أي فشل لا يوقف النشر. */
async function topUpTopicsIfNeeded(env) {
 try {
  await ensureAutoSchema(env.DB);

  const st = await topicPoolStats(env);
  const minRow = await env.DB.prepare("SELECT value FROM auto_settings WHERE key='topics_min_fresh'").first();
  const min = Number(minRow?.value || TOPUP_MIN_DEFAULT) || TOPUP_MIN_DEFAULT;

  if (st.fresh >= min) return { ok: true, skipped: "enough", ...st };

  const lastRow = await env.DB.prepare("SELECT value FROM auto_settings WHERE key='topics_topped_at'").first();
  const last = lastRow?.value ? Date.parse(lastRow.value) : 0;

  if (last && Date.now() - last < 8 * 3600 * 1000) return { ok: true, skipped: "recent", ...st };

  const cats = ((await env.DB.prepare("SELECT category,count(*) n FROM custom_topics GROUP BY category ORDER BY n DESC").all()).results || []).map(r => r.category);

  if (!cats.length) return { ok: false, error: "لا توجد تصنيفات في custom_topics" };

  const have = new Set(((await env.DB.prepare("SELECT topic FROM custom_topics").all()).results || []).map(r => r.topic));
  const usedAll = new Set(((await env.DB.prepare("SELECT topic FROM auto_topics").all()).results || []).map(r => r.topic));
  const schedAll = ((await env.DB.prepare("SELECT topic FROM posts WHERE status='scheduled' AND topic IS NOT NULL AND topic<>''").all()).results || []).map(r => r.topic);

  /* قائمة ممنوعة + فحص تشابه على مستوى الكلمات المفتاحية لمنع تكرار نفس الموضوع بصياغة مختلفة */
  const vidRow = await env.DB.prepare("SELECT value FROM auto_settings WHERE key='video_topics'").first();
  const vidTopics = String(vidRow?.value || "").split("\n").map(x => x.trim()).filter(Boolean);
  const forbidden = [...new Set([...vidTopics, ...schedAll, ...have, ...usedAll])];
  const STOP = new Set(["مصر","العالم","التاريخ","تاريخ","كيف","لماذا","ماذا","الذي","التي","فى","في","من","على","عن","بين","بعد","قبل","أول","أكبر","حين","كان","هو","هي","قصة","سر","أصل","القدماء","القديم","الحديث","الحديثة","الذين","هذه","هذا","ذلك","حول","خلال","عندما","بسبب","دون"]);
  const toks = x => String(x).replace(/[^\u0621-\u064Aa-zA-Z0-9\s]/g, " ").split(/\s+/).filter(w => w.length >= 4 && !STOP.has(w));
  const known = forbidden.map(t => new Set(toks(t)));
  /* تكرار = كلمتان مفتاحيتان مشتركتان فأكثر، أو كلمة مشتركة في موضوع قصير (حتى كلمتين) */
  const isDup = topic => {
   const a = new Set(toks(topic));
   if (!a.size) return true;
   return known.some(k => {
    let n = 0;
    for (const w of a) if (k.has(w)) n++;
    return n >= 2 || (n >= 1 && (a.size <= 2 || k.size <= 2));
   });
  };

  let added = 0;

  for (let b = 0; b < TOPUP_BATCHES && added < TOPUP_MAX; b++) {
   const prompt =
    "أنت محرر محتوى لصفحة عربية تهتم بالتاريخ والثقافة والعلوم. اقترح " + TOPUP_BATCH + " موضوعاً جديداً لمنشورات قصيرة، بصيغة سؤال أو عنوان من 5 إلى 12 كلمة.\n" +
    "شروط إلزامية: اعتمد فقط على أحداث وشخصيات وأماكن وحقائق موثقة ومعروفة، ولا تخترع قصصاً أو أرقاماً أو تفاصيل غير مؤكدة.\n" +
    "اختر لكل موضوع تصنيفاً من هذه القائمة فقط: " + cats.slice(0, 12).join("، ") + "\n" +
    "ممنوع الاقتراب من أي موضوع في هذه القائمة، ولو بصياغة مختلفة أو بكلمات مرادفة:\n" +
    forbidden.slice(0, 150).map(t => "- " + t.slice(0, 80)).join("\n") + "\n" +
    "أخرج كل موضوع في سطر واحد بالصيغة: التصنيف|الموضوع\n" +
    "بدون ترقيم ولا شرح ولا أي نص إضافي.";

   const d = await callGemini(env, {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.9, maxOutputTokens: 900 }
   }, { attempts: 2 });

   const txt = (d.candidates?.[0]?.content?.parts || []).map(x => x.text || "").join("");
   const lines = txt.split("\n").map(x => x.trim()).filter(x => x.includes("|"));

   for (const line of lines) {
    const i = line.indexOf("|");
    const cat = String(line.slice(0, i)).replace(/^[-*\d.\s]+/, "").trim().slice(0, 40);
    const topic = String(line.slice(i + 1)).replace(/^[-*\d.\s]+/, "").trim().slice(0, 120);

    if (topic.length < 8 || have.has(topic) || usedAll.has(topic)) continue;
    if (isDup(topic)) continue;

    const r = await env.DB.prepare("INSERT OR IGNORE INTO custom_topics (category,topic) VALUES (?,?)")
     .bind(cats.includes(cat) ? cat : cats[0], topic).run();

    if (r.meta?.changes) {
     added++;
     have.add(topic);
     known.push(new Set(toks(topic)));
    }
   }
  }

  await env.DB.prepare("INSERT INTO auto_settings (key,value) VALUES ('topics_topped_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
   .bind(new Date().toISOString()).run();

  if (added) {
   await env.DB.prepare("INSERT INTO auto_settings (key,value) VALUES ('topics_added_total','0') ON CONFLICT(key) DO NOTHING").run();
   await env.DB.prepare("UPDATE auto_settings SET value=CAST(CAST(value AS INTEGER)+? AS TEXT) WHERE key='topics_added_total'").bind(added).run();
   await notify(env, "🌱 توسيع قائمة المواضيع: أضفت " + added + " موضوع جديد (الفريش كان " + st.fresh + ")");
  }

  return { ok: true, added, before: st };
 } catch (e) {
  const msg = String(e.message || e).slice(0, 300);

  try {
   await notify(env, "⚠️ تعذر توسيع قائمة المواضيع: " + msg + "\nالنشر مستمر عادي.");
  } catch (x) {}

  return { ok: false, error: msg };
 }
}

/* ---------- إعادة محاولة مقالات المدونة الفاشلة ----------
   أي مقال فشل وقته بيتسجل في blog_retry؛ الدورة الساعية بتحاول تاني كل ٤٥ دقيقة،
   وبعد ٦ محاولات بتوقف وتبلّغ. عشان ازدحام النموذج ماياكلش سلوت المدونة. */
async function processBlogRetries(env) {
 try {
  await ensureAutoSchema(env.DB);

  const rows = (await env.DB.prepare(
   "SELECT id,topic,category,tries FROM blog_retry WHERE next_at <= datetime('now') AND tries < 6 ORDER BY id LIMIT 3"
  ).all()).results || [];

  for (const r of rows) {
   try {
    const article = await generateArticle(env, r.topic, r.category || "عام");
    /* ممنوع مقال بدون صورة: ويكيميديا، وإلا غلاف مرسوم بالكود */
    const image = await findBlogImage(env, r.topic, r.category || "الثقافة والعلوم");

    const blog = await publishBlogPost(env, {
     title: article.title,
     html: buildBlogHtml(article.body, image),
     labels: [r.category || "عام"]
    });

    await env.DB.prepare("DELETE FROM blog_retry WHERE id=?").bind(r.id).run();

    await notify(env, "📰 مقال كان فاشل ونزل بعد إعادة المحاولة\nالموضوع: " + r.topic + "\n" + blog.url).catch(() => {});
   } catch (e) {
    const tries = Number(r.tries || 0) + 1;
    const msg = String(e.message || e).slice(0, 400);

    await env.DB.prepare(
     "UPDATE blog_retry SET tries=?, next_at=datetime('now',?), last_error=? WHERE id=?"
    ).bind(tries, tries >= 6 ? "+3650 days" : "+45 minutes", msg, r.id).run();

    if (tries >= 6) {
     await notify(env, "❌ مقال المدونة فشل ٦ مرات ووقفنا المحاولة\nالموضوع: " + r.topic + "\nالسبب: " + msg.slice(0, 250)).catch(() => {});
    }
   }
  }
 } catch (e) {
  console.log("blog retry:", e.message);
 }
}

export { pickTopic, autoDraftEnabled, runAutomaticPost, publishStoredPost, runDueScheduledPosts, topUpTopicsIfNeeded, topicPoolStats, publishWithFallbacks, processBlogRetries };
