import { channelStats } from "./stats.js";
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

/* واجهات API */

import { GRAPH_VERSION, pageId, json, TOPICS, MAX_REEL_BYTES, cleanHtml, topicFromContent } from "./config.js";
import { ensurePostsSchema, ensurePublishLogsSchema, ensureAutoSchema } from "./db.js";
import { getHours, nextCairoRun } from "./time.js";
import { callGemini } from "./gemini.js";
import { generateAutoContent, generateArticle, cleanArticleHtml } from "./generation.js";
import { WIKI_UA, applyWikiUA, fetchWikiImage, requireImage, licenseOk, findTopicImage, saveImageToPost } from "./images.js";
import { publishPost, fbPermalink, publishStoryBlob, publishReel, autoStoryEnabled } from "./facebook.js";
import { blogConfigured, getGoogleToken, getBlogId, getBlogHours, buildBlogHtml, publishBlogPost } from "./blog.js";
import { notifyReady, notify } from "./notify.js";
import { autoDraftEnabled, publishStoredPost } from "./auto.js";
import { scanAnalytics, analyticsOverview, categoryPerformance } from "./analytics.js";
import { platformsStatus, publishExtraPlatforms, platformEnabled } from "./platforms.js";
import { publishVideoPlatforms, videoPlatformsStatus, getSetting, setSetting, ytConfigured, ttConfigured } from "./video.js";
import { withCard, withLogo } from "./cardgen.js";
import { stageVideo, serveMedia, deleteMedia } from "./media.js";
import { handleQueue, queueAuthorized } from "./queuepub.js";
import { html } from "./dashboard.js";
import { I512_B64, I192_B64, I180_B64, LOGIN_B64 } from "./icons.js";
import { TERMS_HTML, PRIVACY_HTML } from "./legal.js";
import { refreshYoutube, ytTable } from "./youtube.js";
import { socialTable } from "./social.js";

const ICON_ROUTES = {
 "/icon-192.png": I192_B64,
 "/icon-512.png": I512_B64,
 "/apple-touch-icon.png": I180_B64,
 "/logo.png": LOGIN_B64
};

/* عامل الخدمة: يجعل التطبيق قابلاً للتثبيت فقط. لا يخزّن أي بيانات ولا يعترض الـ API. */
const SW_JS = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).catch(() => new Response("لا يوجد اتصال بالإنترنت", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } })));
  }
});`;

export async function handleRequest(request, env) {
  applyWikiUA(env);
  const url = new URL(request.url);

  if (url.pathname === "/" && request.method === "GET") {
   return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" }
   });
  }

  /* صفحات عامة: الشروط والخصوصية (تطلبها نماذج منصات المطورين) */
  if ((url.pathname === "/terms" || url.pathname === "/privacy") && request.method === "GET") {
   return new Response(url.pathname === "/terms" ? TERMS_HTML : PRIVACY_HTML, {
    headers: { "Content-Type": "text/html; charset=utf-8" }
   });
  }

  /* ربط يوتيوب/تيك توك عبر OAuth — البداية بمفتاح الإدارة، والعودة محمية بتوقيع الحالة */
  if (url.pathname.startsWith("/auth/")) {
   return handleOAuth(url, env);
  }

  /* ملفات الفيديو المؤقتة (تسحبها خوادم إنستغرام) — مفتاح عشوائي غير قابل للتخمين */
  if (url.pathname.startsWith("/media/") && request.method === "GET") {
   return serveMedia(env, decodeURIComponent(url.pathname.slice(7)));
  }

  /* تطبيق قابل للتثبيت: manifest + عامل خدمة + أيقونات */
  if (request.method === "GET" && url.pathname === "/manifest.webmanifest") {
   return new Response(JSON.stringify({
    name: "أقوال | إدارة المحتوى",
    short_name: "أقوال",
    description: "لوحة إدارة النشر التلقائي لصفحة أقوال",
    lang: "ar",
    dir: "rtl",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#0f766e",
    theme_color: "#0f766e",
    icons: [
     { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
     { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" }
    ]
   }), { headers: { "Content-Type": "application/manifest+json; charset=utf-8" } });
  }

  if (request.method === "GET" && url.pathname === "/sw.js") {
   return new Response(SW_JS, {
    headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" }
   });
  }

  if (request.method === "GET" && ICON_ROUTES[url.pathname]) {
   const bin = Uint8Array.from(atob(ICON_ROUTES[url.pathname]), c => c.charCodeAt(0));
   return new Response(bin, {
    headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" }
   });
  }

  /* معاينات محلية للتصاميم: GET /preview/<name> يخدم HTML محفوظ، POST /preview/<name> (بمفتاح الإدارة) يحفظه */
  if (url.pathname.startsWith("/preview/")) {
   const name = url.pathname.slice("/preview/".length).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
   if (!name) return json({ ok: false, error: "name مطلوب" }, 400);
   if (!env.DB) return json({ ok: false, error: "DB غير مربوطة" }, 500);
   await env.DB.prepare("CREATE TABLE IF NOT EXISTS previews (name TEXT PRIMARY KEY, html TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
   if (request.method === "POST") {
    if (!queueAuthorized(request, env)) return json({ ok: false, error: "غير مصرح" }, 401);
    const html = await request.text();
    if (!html || html.length > 400000) return json({ ok: false, error: "محتوى غير صالح" }, 400);
    await env.DB.prepare("INSERT INTO previews (name, html) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET html=excluded.html, updated_at=CURRENT_TIMESTAMP").bind(name, html).run();
    return json({ ok: true, name, bytes: html.length });
   }
   const row = await env.DB.prepare("SELECT html FROM previews WHERE name=?").bind(name).first();
   if (!row) return new Response("not found", { status: 404 });
   return new Response(row.html, { headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" } });
  }

  if (!url.pathname.startsWith("/api/")) {
   return new Response("Not Found", { status: 404 });
  }

  if ((url.pathname === "/api/queue/yt-info" || url.pathname === "/api/queue/yt-status" || url.pathname === "/api/queue/fb-video-desc" || url.pathname === "/api/queue/ig-container" || url.pathname === "/api/queue/ig-release" || url.pathname === "/api/queue/fb-drafts" || url.pathname === "/api/queue/cover" || url.pathname === "/api/queue/fb-reel-publish" || url.pathname === "/api/queue/fb-videos" || url.pathname === "/api/queue/fb-thumb" || url.pathname === "/api/queue/yt-playlist-remove" || url.pathname === "/api/queue/yt-meta" || url.pathname === "/api/queue/yt-playlists" || url.pathname === "/api/queue/yt-playlist" || url.pathname === "/api/queue/yt-playlist-add" || url.pathname === "/api/queue/yt-videos" || url.pathname === "/api/queue/yt-list" || url.pathname === "/api/queue/fb-video" || url.pathname === "/api/queue/publish" || url.pathname === "/api/queue/receipts" || url.pathname === "/api/queue/health" || url.pathname === "/api/queue/stats-probe" || url.pathname === "/api/queue/image-queries" || url.pathname === "/api/queue/yt-upload" || url.pathname === "/api/queue/yt-thumb" || url.pathname === "/api/queue/yt-delete" || url.pathname === "/api/queue/rewrite-sentences" || url.pathname === "/api/queue/tts" || url.pathname === "/api/queue/blog-test" || url.pathname === "/api/queue/blog-dry" || url.pathname === "/api/queue/blog-get" || url.pathname === "/api/queue/blog-title" || url.pathname === "/api/queue/blog-list" || url.pathname === "/api/queue/yt-channel" || url.pathname === "/api/queue/blog-labels" || url.pathname === "/api/queue/blog-publish" || url.pathname === "/api/queue/blog-th-publish" || url.pathname === "/api/queue/auto-now" || url.pathname === "/api/queue/th-test" || url.pathname === "/api/queue/carousel-card" || url.pathname === "/api/queue/ig-carousel" || url.pathname === "/api/queue/ig-story" || url.pathname === "/api/queue/ig-permalink" || url.pathname === "/api/queue/blog-th-list" || url.pathname === "/api/queue/blog-rewrite" || url.pathname === "/api/queue/blog-reimage" || url.pathname === "/api/queue/blog-setimage" || url.pathname === "/api/queue/card-test" || url.pathname === "/api/queue/post-fix" || url.pathname === "/api/queue/ig-debug" || url.pathname === "/api/queue/ig-share" || url.pathname === "/api/queue/fb-debug" || url.pathname === "/api/queue/notify-test" || url.pathname === "/api/queue/notify-info" || url.pathname === "/api/queue/blog-pages" || url.pathname === "/api/queue/blog-page" || url.pathname === "/api/queue/fb-about" || url.pathname === "/api/queue/channel-test" || url.pathname === "/api/queue/fb-link" || url.pathname === "/api/queue/channel-send" || url.pathname === "/api/queue/publish-draft" || url.pathname === "/api/queue/selftest" || url.pathname === "/api/queue/blog-fixembed" || url.pathname === "/api/queue/blog-settings" || url.pathname === "/api/queue/blog-meta" || url.pathname === "/api/queue/blog-meta-debug" || url.pathname === "/api/queue/gen-test") && queueAuthorized(request, env)) {
   try {
    return await handleQueue(request, env, url);
   } catch (e) {
    return json({ ok: false, error: String(e.message || e).slice(0, 300) }, 500);
   }
  }

  if (!env.ADMIN_KEY) {
   return json({ ok: false, error: "ADMIN_KEY غير مضبوط على الخادم" }, 500);
  }

  if (request.headers.get("Authorization") !== "Bearer " + env.ADMIN_KEY) {
   return json({ ok: false, error: "مفتاح الإدارة غير صحيح" }, 401);
  }

  if (!env.DB) {
   return json({ ok: false, error: "قاعدة البيانات DB غير مربوطة" }, 500);
  }

  if (url.pathname === "/api/status" && request.method === "GET") {
   try {
    if (!env.PAGE_ACCESS_TOKEN) throw Error("PAGE_ACCESS_TOKEN غير موجود");

    const u = new URL(
     `https://graph.facebook.com/${GRAPH_VERSION}/${pageId(env)}`
    );

    u.searchParams.set("fields", "id,name");
    u.searchParams.set("access_token", env.PAGE_ACCESS_TOKEN);

    const r = await fetch(u);
    const d = await r.json();

    if (!r.ok) {
     return json({ ok: false, error: d.error?.message || "Facebook API error" }, 400);
    }

    return json({ ok: true, page: d.name, id: d.id, wikiContact: Boolean(env.WIKI_CONTACT) });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  /* ---------- قسم يوتيوب: جدول النشر والأرقام ---------- */
  if (url.pathname === "/api/yt/table" && request.method === "GET") {
   try {
    const data = await ytTable(env);
    return json(data);
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/yt/refresh" && request.method === "POST") {
   try {
    const r = await refreshYoutube(env);
    const data = await ytTable(env);
    return json({ ...data, refreshed: r });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  /* ---------- لوحتا فيسبوك وإنستجرام ---------- */
  if (url.pathname === "/api/social/table" && request.method === "GET") {
   try {
    return json(await socialTable(env));
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/stats/channels" && request.method === "GET") {
   try {
    const data = await channelStats(env);
    return json({ ok: true, ...data });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/stats" && request.method === "GET") {
   try {
    await ensurePostsSchema(env.DB);

    const x = await env.DB.prepare(
     "SELECT COUNT(*) total,SUM(CASE WHEN status='draft' THEN 1 ELSE 0 END) drafts,SUM(CASE WHEN status='published' THEN 1 ELSE 0 END) published FROM posts"
    ).first();

    return json({
     ok: true,
     total: x?.total || 0,
     drafts: x?.drafts || 0,
     published: x?.published || 0
    });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/auto/status" && request.method === "GET") {
   try {
    await ensureAutoSchema(env.DB);

    const s = await env.DB.prepare(
     "SELECT value FROM auto_settings WHERE key='enabled'"
    ).first();

    const logs = await env.DB.prepare(
     "SELECT status,topic,message,created_at FROM auto_runs ORDER BY id DESC LIMIT 10"
    ).all();

    const hours = await getHours(env);

    return json({
     ok: true,
     enabled: s?.value === "1",
     logs: logs.results || [],
     hours,
     blogHours: await getBlogHours(env),
     blogReady: blogConfigured(env),
     requireImage: await requireImage(env),
     autoStory: await autoStoryEnabled(env),
     notifyReady: notifyReady(env),
     draftMode: autoDraftEnabled(env),
     fallbackCount: (await env.DB.prepare("SELECT COUNT(*) c FROM fallback_images").first()).c,
     nextRun: nextCairoRun(new Date(), hours)
    });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/auto/toggle" && request.method === "POST") {
   try {
    await ensureAutoSchema(env.DB);
    const b = await request.json();
    const v = b.enabled === true ? "1" : "0";

    await env.DB.prepare(
     "UPDATE auto_settings SET value=? WHERE key='enabled'"
    ).bind(v).run();

    return json({ ok: true, enabled: v === "1" });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/generate" && request.method === "POST") {
   try {
    if (!env.GEMINI_API_KEY) throw Error("GEMINI_API_KEY غير موجود");

    const b = await request.json();
    const topic = String(b.topic || "").trim().slice(0, 300);
    const category = String(b.category || "محتوى ثقافي").slice(0, 100);
    const length = String(b.length || "400 إلى 600 كلمة");
    const extra = String(b.extra || "").slice(0, 500);

    if (!topic) return json({ ok: false, error: "اكتب موضوع المنشور" }, 400);

    const prompt = `اكتب مقالاً عربياً لصفحة أقوال. الموضوع: ${topic}. التصنيف: ${category}. الطول: ${length}. تعليمات: ${extra || "لا توجد"}. ابدأ بعنوان جذاب ومقدمة مشوقة وسرد مترابط وخاتمة تفاعلية. لا تختلق تواريخ أو اقتباسات أو مصادر. استخدم العربية الفصحى المبسطة وأخرج المقال فقط.`;

    const d = await callGemini(env, {
     systemInstruction: {
      parts: [{ text: "أنت محرر تاريخي وثقافي محترف والدقة أهم من الإثارة." }]
     },
     contents: [{ role: "user", parts: [{ text: prompt }] }],
     generationConfig: {
      temperature: 0.75,
      maxOutputTokens: 2500
     }
    });

    const content = (d.candidates?.[0]?.content?.parts || [])
     .map(x => x.text || "").join("").trim();

    if (!content) throw Error("لم يرجع Gemini نصاً");

    await ensurePostsSchema(env.DB);

    const saved = await env.DB.prepare(
     "INSERT INTO posts (content,post_type,status) VALUES (?,?,'draft')"
    ).bind(content, category).run();

    const id = saved.meta.last_row_id;
    let image = null;
    let imageError = null;

    try {
     image = await findTopicImage(env, topic, { postId: id });
     await saveImageToPost(env, id, image);
    } catch (e) {
     imageError = e.message;
    }

    return json({ ok: true, id, content, image, imageError });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/save-draft" && request.method === "POST") {
   try {
    const b = await request.json();
    const content = String(b.content || "").trim();
    const category = String(b.category || "محتوى");
    const explicit = String(b.topic || "").trim().slice(0, 300);
    const topic = explicit || topicFromContent(content);
    const context = explicit ? "" : content;

    if (!content) return json({ ok: false, error: "المحتوى فارغ" }, 400);

    await ensurePostsSchema(env.DB);

    const x = await env.DB.prepare(
     "INSERT INTO posts (content,post_type,status) VALUES (?,?,'draft')"
    ).bind(content, category).run();

    const id = x.meta.last_row_id;
    let image = null;
    let imageError = null;

    try {
     image = await findTopicImage(env, topic, { postId: id, context });
     await saveImageToPost(env, id, image);
    } catch (e) {
     imageError = e.message;
    }

    return json({ ok: true, id, image, imageError });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/test-image" && request.method === "POST") {
   try {
    const body = await request.json();
    const topic = String(body.topic || "").trim();

    if (!topic) {
     return json({ ok: false, error: "اكتب موضوع البحث" }, 400);
    }

    const image = await findTopicImage(env, topic);

    return json({ ok: true, topic, image });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/drafts" && request.method === "GET") {
   try {
    await ensurePostsSchema(env.DB);

    const x = await env.DB.prepare(
     "SELECT id,content,post_type,created_at,image_url,image_page,image_author,image_license FROM posts WHERE status='draft' ORDER BY id DESC LIMIT 50"
    ).all();

    return json({ ok: true, items: x.results || [] });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/delete-draft" && request.method === "POST") {
   try {
    const id = Number((await request.json()).id);

    if (!Number.isInteger(id) || id < 1) {
     return json({ ok: false, error: "رقم المسودة غير صحيح" }, 400);
    }

    const x = await env.DB.prepare(
     "DELETE FROM posts WHERE id=? AND status='draft'"
    ).bind(id).run();

    if (!x.meta.changes) {
     return json({ ok: false, error: "المسودة غير موجودة" }, 404);
    }

    return json({ ok: true });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/publish-draft" && request.method === "POST") {
   try {
    const id = Number((await request.json()).id);

    if (!Number.isInteger(id) || id < 1) {
     return json({ ok: false, error: "رقم المسودة غير صحيح" }, 400);
    }

    const fb = await publishStoredPost(env, id, ["draft", "scheduled"]);

    return json({ ok: true, id: fb });
   } catch (e) {
    return json({ ok: false, error: e.message }, e.status || 500);
   }
  }

  if (url.pathname === "/api/schedule-draft" && request.method === "POST") {
   try {
    const b = await request.json();
    const id = Number(b.id);
    const at = new Date(String(b.at || ""));

    if (!Number.isInteger(id) || id < 1) {
     return json({ ok: false, error: "رقم المسودة غير صحيح" }, 400);
    }

    if (isNaN(at.getTime())) {
     return json({ ok: false, error: "موعد غير صالح" }, 400);
    }

    if (at.getTime() < Date.now() + 5 * 60000) {
     return json({ ok: false, error: "الموعد يجب أن يكون في المستقبل" }, 400);
    }

    at.setSeconds(0, 0);

    await ensureAutoSchema(env.DB);

    const x = await env.DB.prepare(
     "UPDATE posts SET status='scheduled',scheduled_at=? WHERE id=? AND status='draft'"
    ).bind(at.toISOString(), id).run();

    if (!x.meta.changes) {
     return json({ ok: false, error: "المسودة غير موجودة أو سبق نشرها" }, 404);
    }

    return json({ ok: true, id, scheduled_at: at.toISOString() });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/unschedule-draft" && request.method === "POST") {
   try {
    const id = Number((await request.json()).id);

    if (!Number.isInteger(id) || id < 1) {
     return json({ ok: false, error: "رقم المنشور غير صحيح" }, 400);
    }

    await ensureAutoSchema(env.DB);

    const x = await env.DB.prepare(
     "UPDATE posts SET status='draft',scheduled_at=NULL WHERE id=? AND status='scheduled'"
    ).bind(id).run();

    if (!x.meta.changes) {
     return json({ ok: false, error: "المنشور المجدول غير موجود" }, 404);
    }

    return json({ ok: true, id });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/calendar" && request.method === "GET") {
   try {
    await ensureAutoSchema(env.DB);

    const scheduled = (await env.DB.prepare(
     "SELECT id,content,post_type,scheduled_at,image_url FROM posts WHERE status='scheduled' ORDER BY scheduled_at LIMIT 100"
    ).all()).results || [];

    const published = (await env.DB.prepare(
     "SELECT id,content,post_type,published_at,facebook_post_id FROM posts WHERE status='published' AND published_at >= datetime('now','-7 days') ORDER BY published_at DESC LIMIT 100"
    ).all()).results || [];

    return json({
     ok: true,
     hours: await getHours(env),
     scheduled,
     published
    });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/publish" && request.method === "POST") {
   try {
    const b = await request.json();
    const message = String(b.message || "").trim();
    const explicit = String(b.topic || "").trim().slice(0, 300);
    const topic = explicit || topicFromContent(message);
    const context = explicit ? "" : message;

    if (!message) return json({ ok: false, error: "نص المنشور فارغ" }, 400);

    await ensureAutoSchema(env.DB);

    let image = null;
    try {
     image = await findTopicImage(env, topic, { context });
    } catch (e) {
     if (await requireImage(env)) throw e;
    }

    const pubImage = await withCard(env, image, { title: topic, content: message, category: "الثقافة والعلوم" });
    const fb = await publishPost(env, message, pubImage);

    const extras = await publishExtraPlatforms(env, message, pubImage);

    await env.DB.prepare(
     "INSERT INTO posts (content,status,facebook_post_id,published_at,image_url,image_page,image_author,image_license) VALUES (?,'published',?,CURRENT_TIMESTAMP,?,?,?,?)"
    ).bind(
     message, fb,
     image?.url || null, image?.page || null,
     image?.author || null, image?.license || null
    ).run();

    await env.DB.prepare(
     "INSERT INTO publish_logs (result,message,fb_post_id,image_url,platforms) VALUES ('success',?,?,?,?)"
    ).bind(fb, fb, image?.url || null, JSON.stringify(extras.results)).run();

    return json({ ok: true, id: fb, platforms: extras.results });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/topics" && request.method === "GET") {
   try {
    await ensureAutoSchema(env.DB);

    const items = (await env.DB.prepare(
     "SELECT id,category,topic FROM custom_topics ORDER BY id DESC LIMIT 300"
    ).all()).results || [];

    const s = await env.DB.prepare(
     "SELECT value FROM auto_settings WHERE key='use_builtin'"
    ).first();

    return json({
     ok: true,
     items,
     builtinCount: TOPICS.length,
     useBuiltin: s?.value !== "0"
    });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/topics/add" && request.method === "POST") {
   try {
    await ensureAutoSchema(env.DB);

    const b = await request.json();
    const category = String(b.category || "").trim().slice(0, 60) || "محتوى";
    const list = [...new Set(
     (Array.isArray(b.topics) ? b.topics : [])
      .map(x => String(x || "").trim().slice(0, 200))
      .filter(x => x.length >= 3)
    )].slice(0, 100);

    if (!list.length) {
     return json({ ok: false, error: "اكتب موضوعاً واحداً على الأقل (3 أحرف فأكثر)" }, 400);
    }

    let added = 0;

    for (const topic of list) {
     const r = await env.DB.prepare(
      "INSERT OR IGNORE INTO custom_topics (category,topic) VALUES (?,?)"
     ).bind(category, topic).run();
     added += r.meta.changes || 0;
    }

    return json({ ok: true, added, skipped: list.length - added });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/topics/delete" && request.method === "POST") {
   try {
    await ensureAutoSchema(env.DB);
    const id = Number((await request.json()).id);

    await env.DB.prepare("DELETE FROM custom_topics WHERE id=?").bind(id).run();

    return json({ ok: true });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/settings/builtin-topics" && request.method === "POST") {
   try {
    await ensureAutoSchema(env.DB);
    const v = (await request.json()).enabled === false ? "0" : "1";

    await env.DB.prepare(
     "UPDATE auto_settings SET value=? WHERE key='use_builtin'"
    ).bind(v).run();

    return json({ ok: true, use_builtin: v === "1" });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/notify/test" && request.method === "POST") {
   if (!notifyReady(env)) {
    return json({ ok: false, error: "أضف TELEGRAM_BOT_TOKEN و TELEGRAM_CHAT_ID في Cloudflare أولاً" }, 400);
   }

   /* نستدعي تيليجرام مباشرة لنعرض سبب الرفض الحقيقي */
   try {
    const r = await fetch(
     `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
     {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
       chat_id: env.TELEGRAM_CHAT_ID,
       text: "✅ تنبيه تجريبي من لوحة أقوال: الاتصال يعمل."
      })
     }
    );
    const d = await r.json().catch(() => ({}));

    if (r.ok && d.ok) return json({ ok: true });

    const why = String(d.description || "");
    let hint = "";

    if (/unauthorized|not found/i.test(why) && r.status === 401) hint = "التوكن خاطئ أو ناقص.";
    else if (/chat not found/i.test(why)) hint = "رقم المحادثة خاطئ، أو لم تضغط Start على البوت.";
    else if (/bot can't initiate|forbidden/i.test(why)) hint = "افتح محادثة مع البوت واضغط Start أولاً.";

    return json({
     ok: false,
     error: "تيليجرام: " + (why || ("HTTP " + r.status)) + (hint ? " — " + hint : "")
    }, 502);
   } catch (e) {
    return json({ ok: false, error: "تعذر الوصول إلى تيليجرام: " + e.message }, 502);
   }
  }

  if (url.pathname === "/api/blog/status" && request.method === "GET") {
   const configured = blogConfigured(env);

   if (!configured) {
    return json({ ok: true, configured: false, connected: false });
   }

   try {
    const token = await getGoogleToken(env);
    const blogId = await getBlogId(env);

    const r = await fetch(
     `https://www.googleapis.com/blogger/v3/blogs/${blogId}?fields=name,url`,
     { headers: { Authorization: "Bearer " + token } }
    );
    const d = await r.json();

    if (!r.ok) throw Error(d.error?.message || "تعذر قراءة المدونة");

    return json({ ok: true, configured: true, connected: true, name: d.name, url: d.url });
   } catch (e) {
    return json({ ok: true, configured: true, connected: false, error: e.message });
   }
  }

  if (url.pathname === "/api/blog/generate" && request.method === "POST") {
   try {
    const b = await request.json();
    const topic = String(b.topic || "").trim().slice(0, 300);
    const category = String(b.category || "محتوى");

    if (!topic) return json({ ok: false, error: "اكتب الموضوع أولاً" }, 400);

    let image = null;
    try {
     image = await findTopicImage(env, topic);
    } catch (e) {
     if (await requireImage(env)) throw e;
    }

    const article = await generateArticle(env, topic, category);

    return json({ ok: true, title: article.title, body: article.body, image });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/blog/publish" && request.method === "POST") {
   try {
    const b = await request.json();
    const title = String(b.title || "").trim().slice(0, 150);
    const body = cleanArticleHtml(b.body);
    const category = String(b.category || "محتوى");
    const topic = String(b.topic || "").trim().slice(0, 300) || title;

    if (!title || !body) {
     return json({ ok: false, error: "العنوان ونص المقال مطلوبان" }, 400);
    }

    /* الصورة المقبولة من ويكيميديا فقط */
    let image = null;
    try {
     const iu = new URL(String(b.image?.url || ""));
     if (iu.protocol === "https:" && (iu.hostname === "upload.wikimedia.org" || iu.hostname === "thumb.wikimedia.org")) {
      image = {
       url: iu.href,
       page: String(b.image.page || ""),
       author: String(b.image.author || "").slice(0, 120),
       license: String(b.image.license || "").slice(0, 60)
      };
     }
    } catch (e) {}

    const blog = await publishBlogPost(env, {
     title,
     html: buildBlogHtml(body, image),
     labels: ["ALL", category]
    });

    let fbId = null;
    let fbError = null;

    if (b.share === true) {
     try {
      await ensureAutoSchema(env.DB);

      const teaser = await generateAutoContent(env, topic, category);
      const content = teaser + "\n\n📖 اقرأ المقال كاملاً: " + blog.url;

      const pubImage = await withCard(env, image, { title, content: teaser, category });
      const logoImage = await withLogo(env, image);
      fbId = await publishPost(env, content, pubImage);
      try { await publishExtraPlatforms(env, content, logoImage); } catch (e) { console.log("extras:", e.message); }

      await env.DB.prepare(
       "INSERT INTO posts (content,post_type,status,facebook_post_id,published_at,image_url,image_page,image_author,image_license) VALUES (?,?,'published',?,CURRENT_TIMESTAMP,?,?,?,?)"
      ).bind(
       content, category, fbId,
       image?.url || null, image?.page || null,
       image?.author || null, image?.license || null
      ).run();

      await env.DB.prepare(
       "INSERT INTO publish_logs (result,message,fb_post_id,image_url) VALUES ('success',?,?,?)"
      ).bind(fbId, fbId, image?.url || null).run();
     } catch (e) {
      fbError = e.message;
     }
    }

    return json({ ok: true, blog_url: blog.url, fb_id: fbId, fbError });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/fallback/add" && request.method === "POST") {
   try {
    await ensureAutoSchema(env.DB);

    const b = await request.json();
    const m = String(b.page || "").match(/commons\.wikimedia\.org\/wiki\/(File:[^?#\s]+)/i);

    if (!m) {
     return json({ ok: false, error: "الصق رابط صفحة الملف من ويكيميديا كومنز (يحتوي File:)" }, 400);
    }

    const api = new URL("https://commons.wikimedia.org/w/api.php");
    api.searchParams.set("action", "query");
    api.searchParams.set("titles", decodeURIComponent(m[1]).replace(/_/g, " "));
    api.searchParams.set("prop", "imageinfo");
    api.searchParams.set("iiprop", "url|extmetadata|size|mime");
    api.searchParams.set("iiurlwidth", "1280");
    api.searchParams.set("format", "json");

    const r = await fetch(api, { headers: { "User-Agent": WIKI_UA } });
    const i = Object.values((await r.json()).query?.pages || {})[0]?.imageinfo?.[0];

    if (!i) return json({ ok: false, error: "لم أجد هذا الملف" }, 404);

    if (!["image/jpeg", "image/png"].includes(i.mime)) {
     return json({ ok: false, error: "الصيغة غير مدعومة (المطلوب JPEG أو PNG)" }, 400);
    }

    const license = cleanHtml(i.extmetadata?.LicenseShortName?.value);

    if (!licenseOk(license)) {
     return json({ ok: false, error: "الترخيص غير مناسب: " + (license || "غير معروف") }, 400);
    }

    const imgUrl = i.thumburl || i.url;

    const exists = await env.DB.prepare(
     "SELECT id FROM fallback_images WHERE url=?"
    ).bind(imgUrl).first();

    if (!exists) {
     await env.DB.prepare(
      "INSERT INTO fallback_images (url,author,license,page_url) VALUES (?,?,?,?)"
     ).bind(
      imgUrl,
      cleanHtml(i.extmetadata?.Artist?.value).slice(0, 120),
      license,
      i.descriptionurl
     ).run();
    }

    const count = (await env.DB.prepare("SELECT COUNT(*) c FROM fallback_images").first()).c;

    return json({ ok: true, count, license, title: m[1].replace(/_/g, " ") });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/image-proxy" && request.method === "GET") {
   try {
    const u = new URL(url.searchParams.get("url") || "");

    if (u.protocol !== "https:" || u.hostname !== "upload.wikimedia.org") {
     return json({ ok: false, error: "مصدر الصورة غير مسموح" }, 400);
    }

    let r;

    try {
     r = await fetchWikiImage(u.href);
    } catch (e) {
     return json({ ok: false, error: e.message }, 502);
    }

    return new Response(r.body, {
     headers: { "Content-Type": r.headers.get("Content-Type") || "image/jpeg" }
    });
   } catch (e) {
    return json({ ok: false, error: "رابط غير صالح" }, 400);
   }
  }

  if (url.pathname === "/api/story/publish" && request.method === "POST") {
   try {
    const bytes = await request.arrayBuffer();

    if (!bytes.byteLength || bytes.byteLength > 8 * 1024 * 1024) {
     return json({ ok: false, error: "حجم الصورة غير صالح" }, 400);
    }

    const id = await publishStoryBlob(
     env, new Blob([bytes], { type: "image/jpeg" })
    );

    await ensurePublishLogsSchema(env.DB);
    await env.DB.prepare(
     "INSERT INTO publish_logs (result,message,fb_post_id) VALUES ('story',?,?)"
    ).bind(id, id).run();

    return json({ ok: true, id });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/reel/publish" && request.method === "POST") {
   try {
    const declared = Number(request.headers.get("content-length") || 0);

    if (declared > MAX_REEL_BYTES) {
     return json({ ok: false, error: "حجم الفيديو أكبر من 60 ميغابايت" }, 413);
    }

    const bytes = await request.arrayBuffer();

    if (!bytes.byteLength || bytes.byteLength > MAX_REEL_BYTES) {
     return json({ ok: false, error: "حجم الفيديو غير صالح" }, 400);
    }

    let description = "";
    try {
     description = decodeURIComponent(request.headers.get("x-description") || "");
    } catch (e) {}

    const videoId = await publishReel(env, bytes, description.slice(0, 800));
    await notify(env, "🎬 تم نشر ريل على فيسبوك\n" + description.split("\n")[0].slice(0, 100) + "\n" + await fbPermalink(env, videoId));

    await ensurePublishLogsSchema(env.DB);
    await env.DB.prepare(
     "INSERT INTO publish_logs (result,message,fb_post_id) VALUES ('reel',?,?)"
    ).bind(videoId, videoId).run();

    return json({ ok: true, video_id: videoId });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/reel/status" && request.method === "GET") {
   try {
    const id = (url.searchParams.get("id") || "").replace(/\D/g, "");

    if (!id) return json({ ok: false, error: "رقم الفيديو مطلوب" }, 400);

    const u = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/${id}`);
    u.searchParams.set("fields", "status");
    u.searchParams.set("access_token", env.PAGE_ACCESS_TOKEN);

    const r = await fetch(u);
    const d = await r.json();

    if (!r.ok) {
     return json({ ok: false, error: d.error?.message || "تعذر فحص الحالة" }, 400);
    }

    return json({ ok: true, status: d.status || null });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/settings/auto-story" && request.method === "POST") {
   try {
    await ensureAutoSchema(env.DB);
    const v = (await request.json()).enabled === true ? "1" : "0";

    await env.DB.prepare(
     "UPDATE auto_settings SET value=? WHERE key='auto_story'"
    ).bind(v).run();

    return json({ ok: true, auto_story: v === "1" });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/auto/hours" && request.method === "POST") {
   try {
    await ensureAutoSchema(env.DB);

    const b = await request.json();
    const list = [...new Set(
     (Array.isArray(b.hours) ? b.hours : []).map(Number)
      .filter(n => Number.isInteger(n) && n >= 0 && n <= 23)
    )].sort((a, c) => a - c);

    if (!list.length) {
     return json({ ok: false, error: "اختر ساعة واحدة على الأقل" }, 400);
    }

    await env.DB.prepare(
     "UPDATE auto_settings SET value=? WHERE key='hours'"
    ).bind(list.join(",")).run();

    /* ساعات المقالات يجب أن تكون ضمن ساعات النشر */
    const blogList = [...new Set(
     (Array.isArray(b.blogHours) ? b.blogHours : []).map(Number)
      .filter(n => list.includes(n))
    )].sort((a, c) => a - c);

    await env.DB.prepare(
     "UPDATE auto_settings SET value=? WHERE key='blog_hours'"
    ).bind(blogList.join(",")).run();

    return json({
     ok: true,
     hours: list,
     blogHours: blogList,
     nextRun: nextCairoRun(new Date(), list)
    });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  const preview = url.pathname.match(/^\/api\/posts\/(\d+)\/image-preview$/);

  if (preview && request.method === "GET") {
   try {
    await ensurePostsSchema(env.DB);

    const p = await env.DB.prepare(
     "SELECT id,image_url,image_page,image_author,image_license FROM posts WHERE id=?"
    ).bind(Number(preview[1])).first();

    if (!p) return json({ ok: false, error: "المنشور غير موجود" }, 404);

    return json({
     ok: true,
     image: p.image_url
      ? { url: p.image_url, page: p.image_page, author: p.image_author, license: p.image_license }
      : null
    });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/regenerate-image" && request.method === "POST") {
   try {
    const b = await request.json();
    const id = Number(b.id);

    await ensurePostsSchema(env.DB);

    const p = await env.DB.prepare(
     "SELECT id,content,status,image_url FROM posts WHERE id=?"
    ).bind(id).first();

    if (!p || p.status !== "draft") {
     return json({ ok: false, error: "المسودة غير موجودة أو سبق نشرها" }, 404);
    }

    const explicit = String(b.topic || "").trim().slice(0, 300);
    const topic = explicit || topicFromContent(p.content);

    let image;

    try {
     image = await findTopicImage(env, topic, {
      postId: id,
      context: explicit ? "" : p.content,
      skip: p.image_url ? [p.image_url] : []
     });
    } catch (e) {
     return json({ ok: false, error: "لا توجد صورة بديلة أخرى لهذا الموضوع" }, 404);
    }

    await saveImageToPost(env, id, image);

    return json({ ok: true, image });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/settings/require-image" && request.method === "POST") {
   try {
    await ensureAutoSchema(env.DB);
    const v = (await request.json()).enabled === false ? "0" : "1";

    await env.DB.prepare(
     "UPDATE auto_settings SET value=? WHERE key='require_image'"
    ).bind(v).run();

    return json({ ok: true, require_image: v === "1" });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/analytics" && request.method === "GET") {
   try {
    const data = await analyticsOverview(env);

    return json({ ok: true, ...data, categories: await categoryPerformance(env) });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/analytics/refresh" && request.method === "POST") {
   try {
    return json({ ok: true, ...(await scanAnalytics(env, { limit: 20 })) });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/platforms/status" && request.method === "GET") {
   try {
    const text = await platformsStatus(env);
    const video = await videoPlatformsStatus(env);

    return json({ ok: true, platforms: { ...text, ...video } });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/platforms/toggle" && request.method === "POST") {
   try {
    const b = await request.json();
    const key = String(b.platform || "");

    if (!["instagram", "telegram", "x", "youtube", "tiktok"].includes(key)) {
     return json({ ok: false, error: "منصة غير معروفة" }, 400);
    }

    await ensureAutoSchema(env.DB);

    const v = b.enabled === true ? "1" : "0";

    await env.DB.prepare(
     "UPDATE auto_settings SET value=? WHERE key=?"
    ).bind(v, "platform_" + key).run();

    return json({ ok: true, platform: key, enabled: v === "1" });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  if (url.pathname === "/api/video/status" && request.method === "GET") {
   try {
    return json({ ok: true, platforms: await videoPlatformsStatus(env) });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  /* نشر الفيديو على فيسبوك + كل المنصات المفعّلة من مكان واحد */
  if (url.pathname === "/api/reel/publish-all" && request.method === "POST") {
   try {
    const declared = Number(request.headers.get("content-length") || 0);

    if (declared > MAX_REEL_BYTES) {
     return json({ ok: false, error: "حجم الفيديو أكبر من 60 ميغابايت" }, 413);
    }

    const bytes = await request.arrayBuffer();

    if (!bytes.byteLength || bytes.byteLength > MAX_REEL_BYTES) {
     return json({ ok: false, error: "حجم الفيديو غير صالح" }, 400);
    }

    let description = "";
    try {
     description = decodeURIComponent(request.headers.get("x-description") || "");
    } catch (e) {}

    const title = description.split("\n")[0].trim() || "أقوال";

    /* فيسبوك أولاً كالمعتاد */
    const videoId = await publishReel(env, bytes, description.slice(0, 800));
    await notify(env, "🎬 تم نشر ريل على فيسبوك\n" + description.split("\n")[0].slice(0, 100) + "\n" + await fbPermalink(env, videoId));

    await ensurePublishLogsSchema(env.DB);
    await env.DB.prepare(
     "INSERT INTO publish_logs (result,message,fb_post_id) VALUES ('reel',?,?)"
    ).bind(videoId, videoId).run();

    /* إنستغرام يحتاج رابطاً عاماً: رفع مؤقت إلى R2 إن كان مفعّلاً */
    let staged = null;

    if (env.MEDIA && await platformEnabled(env, "instagram")) {
     staged = await stageVideo(env, url.origin, bytes);
    }

    /* المنصات الإضافية المفعّلة — فشل أي منها لا يلغي نجاح فيسبوك */
    const others = await publishVideoPlatforms(env, {
     bytes,
     url: staged ? staged.url : null,
     title,
     caption: description
    });

    /* حذف الملف المؤقت بعد انتهاء إنستغرام من سحبه ومعالجته */
    if (staged) await deleteMedia(env, staged.key);

    return json({ ok: true, video_id: videoId, platforms: others });
   } catch (e) {
    return json({ ok: false, error: e.message }, 500);
   }
  }

  return new Response("Not Found", { status: 404 });
 }

/* ---------- ربط يوتيوب وتيك توك (OAuth) ---------- */

/* توقيع الحالة بمفتاح الإدارة حتى لا يُزوَّر رابط العودة */
async function oauthState(env, provider, slot = "") {
 const enc = new TextEncoder();
 const k = await crypto.subtle.importKey(
  "raw", enc.encode(env.ADMIN_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
 );
 const sig = await crypto.subtle.sign("HMAC", k, enc.encode(provider + ":" + slot));
 /* الخانة متشالة جوه الحالة نفسها عشان ترجع مع الـcallback من غير ما نلمس redirect_uri */
 return btoa(slot) + "." + btoa(String.fromCharCode(...new Uint8Array(sig)));
}

/* نفك الخانة من الحالة ونتأكد إن التوقيع صح */
async function oauthSlotFromState(env, provider, st) {
 const [slotB64, sig] = String(st || "").split(".");
 if (sig === undefined) return null;
 let slot = "";
 try { slot = tokenSlot(atob(slotB64)); } catch (e) { return null; }
 const expected = await oauthState(env, provider, slot);
 return expected === st ? slot : null;
}

/* خانة التوكن لكل قناة: "" = أقوال (الخانة الأصلية)، أو science / techhouse / … */
function tokenSlot(raw) {
 const slot = String(raw || "").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 24);
 return slot === "main" ? "" : slot;
}

function slotSetting(slot) {
 return slot ? "yt_refresh_token_" + slot : "yt_refresh_token";
}

/* رمز مؤقت موقّع بمفتاح النشر: exp.hmac */
async function tempTokenOk(env, purpose, t) {
 if (!env.PUBLISH_KEY || !t) return false;
 const [exp, sig] = String(t).split(".");
 if (!(Number(exp) > Date.now() / 1000) || !sig) return false;
 const enc = new TextEncoder();
 const k = await crypto.subtle.importKey("raw", enc.encode(env.PUBLISH_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
 const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(purpose + ":" + exp)));
 const hex = [...mac].map(b => b.toString(16).padStart(2, "0")).join("");
 return hex === sig;
}

function oauthPage(title, body) {
 return new Response(
  `<!doctype html><html dir=rtl lang=ar><head><meta charset=utf-8><title>${title}</title></head>` +
  `<body style="font-family:sans-serif;text-align:center;padding:60px 20px"><h2>${title}</h2><p>${body}</p></body></html>`,
  { headers: { "Content-Type": "text/html; charset=utf-8" } }
 );
}

async function handleOAuth(url, env) {
 const provider = url.pathname.split("/")[2] || "";
 const action = url.pathname.split("/")[3] || "";

 if (!["youtube", "tiktok", "blogger"].includes(provider)) {
  return new Response("Not Found", { status: 404 });
 }

 /* بلوجر يستعمل نفس عنوان العودة المسجّل ليوتيوب (لا حاجة لتغيير إعدادات جوجل) */
 const redirectUri = url.origin + "/auth/" + (provider === "blogger" ? "youtube" : provider) + "/callback";

 if (action === "start") {
  const adminOk = !!env.ADMIN_KEY && url.searchParams.get("key") === env.ADMIN_KEY;
  const tempOk = ["blogger", "youtube"].includes(provider) && (await tempTokenOk(env, provider + "-start", url.searchParams.get("t")));
  if (!adminOk && !tempOk) {
   return oauthPage("مرفوض", "الرابط غير صحيح أو انتهت صلاحيته.");
  }

  const slot = tokenSlot(url.searchParams.get("slot"));
  const state = await oauthState(env, provider, slot);

  if (provider === "blogger") {
   if (!blogConfigured(env)) return oauthPage("غير مضبوط", "عميل جوجل غير مضبوط.");

   const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");

   u.searchParams.set("client_id", env.GOOGLE_CLIENT_ID || env.YT_CLIENT_ID);
   u.searchParams.set("redirect_uri", redirectUri);
   u.searchParams.set("response_type", "code");
   u.searchParams.set("scope", "https://www.googleapis.com/auth/blogger");
   u.searchParams.set("access_type", "offline");
   u.searchParams.set("prompt", "consent");
   u.searchParams.set("state", state);

   return Response.redirect(u.toString(), 302);
  }

  if (provider === "youtube") {
   if (!ytConfigured(env)) return oauthPage("يوتيوب غير مضبوط", "أضف YT_CLIENT_ID و YT_CLIENT_SECRET أولاً.");

   const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");

   u.searchParams.set("client_id", env.YT_CLIENT_ID);
   u.searchParams.set("redirect_uri", redirectUri);
   u.searchParams.set("response_type", "code");
   u.searchParams.set("scope", "https://www.googleapis.com/auth/youtube.upload");
   u.searchParams.set("access_type", "offline");
   u.searchParams.set("prompt", "consent");
   u.searchParams.set("state", state);

   return Response.redirect(u.toString(), 302);
  }

  if (!ttConfigured(env)) return oauthPage("تيك توك غير مضبوط", "أضف TT_CLIENT_KEY و TT_CLIENT_SECRET أولاً.");

  const u = new URL("https://www.tiktok.com/v2/auth/authorize/");

  u.searchParams.set("client_key", env.TT_CLIENT_KEY);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", "video.publish");
  u.searchParams.set("state", state);

  return Response.redirect(u.toString(), 302);
 }

 if (action === "callback") {
  const st = url.searchParams.get("state");

  if (provider === "youtube" && st && st === (await oauthState(env, "blogger"))) {
   const bcode = url.searchParams.get("code") || "";

   if (!bcode) {
    await ensureAutoSchema(env.DB);
    await env.DB.prepare("INSERT INTO auto_settings (key,value) VALUES ('blog_oauth_last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind("no code: " + String(url.searchParams.get("error") || "cancelled").slice(0, 100)).run().catch(() => {});
    return oauthPage("لم يكتمل الربط", "لم يصل رمز التفويض: " + (url.searchParams.get("error") || "أُلغي الطلب"));
   }

   try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
     method: "POST",
     headers: { "Content-Type": "application/x-www-form-urlencoded" },
     body: new URLSearchParams({
      code: bcode,
      client_id: env.GOOGLE_CLIENT_ID || env.YT_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET || env.YT_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code"
     })
    });
    const d = await r.json().catch(() => ({}));

    if (!r.ok || !d.refresh_token) throw Error(d.error_description || d.error || "لم يصل توكن التحديث");

    await ensureAutoSchema(env.DB);
    await env.DB.prepare("INSERT INTO auto_settings (key,value) VALUES ('blog_refresh_token',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(d.refresh_token).run();

    await env.DB.prepare("INSERT INTO auto_settings (key,value) VALUES ('blog_oauth_last','ok') ON CONFLICT(key) DO UPDATE SET value='ok'").run();

    return oauthPage("تم ربط بلوجر ✅", "تم حفظ الربط. ارجع للمحادثة.");
   } catch (e) {
    await env.DB.prepare("INSERT INTO auto_settings (key,value) VALUES ('blog_oauth_last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind("error: " + String(e.message || e).slice(0, 200)).run().catch(() => {});

    return oauthPage("فشل الربط", String(e.message || e).slice(0, 300));
   }
  }

  const slot = await oauthSlotFromState(env, provider, st);
  if (slot === null) {
   return oauthPage("مرفوض", "حالة OAuth غير صحيحة.");
  }

  const code = url.searchParams.get("code") || "";

  if (!code) {
   return oauthPage("لم يكتمل الربط", "لم يصل رمز التفويض: " + (url.searchParams.get("error") || "أُلغي الطلب"));
  }

  try {
   if (provider === "youtube") {
    const r = await fetch("https://oauth2.googleapis.com/token", {
     method: "POST",
     headers: { "Content-Type": "application/x-www-form-urlencoded" },
     body: new URLSearchParams({
      code,
      client_id: env.YT_CLIENT_ID,
      client_secret: env.YT_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code"
     })
    });
    const d = await r.json().catch(() => ({}));

    if (!r.ok || !d.refresh_token) {
     throw Error(d.error_description || d.error || "لم يصل توكن التحديث");
    }

    await setSetting(env, slotSetting(slot), d.refresh_token);

    /* نتأكد القناة اللي اتقرصت فعلًا: نسجّل اسمها عشان ما نغلطش في القناة */
    let who = "";
    try {
     const ch = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&access_token=" + encodeURIComponent(d.access_token || ""));
     const cd = await ch.json();
     who = (cd.items || [])[0]?.snippet?.title || "";
     if (who) await setSetting(env, slotSetting(slot) + "_name", who);
    } catch (e) {}

    return oauthPage("تم ربط يوتيوب ✅",
     (who ? "القناة: " + who + "<br>" : "") + "الخانة: " + (slot || "الأساسية") + "<br>ارجع للوحة التحكم.");
   }

   const r = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
     code,
     client_key: env.TT_CLIENT_KEY,
     client_secret: env.TT_CLIENT_SECRET,
     redirect_uri: redirectUri,
     grant_type: "authorization_code"
    })
   });
   const d = await r.json().catch(() => ({}));

   if (!r.ok || !d.access_token) {
    throw Error(d.error_description || d.error || "تعذر استبدال الرمز");
   }

   await setSetting(env, "tt_access_token", d.access_token);
   await setSetting(env, "tt_access_exp", String(Date.now() + (d.expires_in || 86400) * 1000));

   if (d.refresh_token) {
    await setSetting(env, "tt_refresh_token", d.refresh_token);
    await setSetting(env, "tt_refresh_exp", String(Date.now() + (d.refresh_expires_in || 31536000) * 1000));
   }

   return oauthPage("تم ربط تيك توك ✅", "ارجع للوحة التحكم وفعّل منصة تيك توك. تنبيه: الفيديوهات ستُنشر خاصة (تظهر لك فقط) حتى تعتمد تيك توك التطبيق.");
  } catch (e) {
   return oauthPage("فشل الربط", String(e.message || e).slice(0, 300));
  }
 }

 return new Response("Not Found", { status: 404 });
}
