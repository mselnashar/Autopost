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
import { BLOG_URL, escHtml } from "./config.js";
import { ensureAutoSchema } from "./db.js";
import { notify, notifyChannel } from "./notify.js";


/* بيانات العميل: GOOGLE_* إن وُجدت وإلا نفس عميل يوتيوب؛ رمز التحديث من D1 (blog_refresh_token) أو GOOGLE_REFRESH_TOKEN */
const googleClient = env => ({
 id: env.GOOGLE_CLIENT_ID || env.YT_CLIENT_ID,
 secret: env.GOOGLE_CLIENT_SECRET || env.YT_CLIENT_SECRET
});

const blogConfigured = env => { const c = googleClient(env); return !!(c.id && c.secret); };

/* كاش التوكن لكل مدونة على حدة ("" = المدونة الأساسية أقوال، "th" = Tech-House) */
const googleTokens = {};

/* معرّفات المدونات المعروفة: الأساسية تُقرأ من الإعدادات، والتانية معرّفها ثابت */
const BLOG_IDS = { th: "1605726467668277941" };

async function blogRefreshToken(env, slot = "") {
 await ensureAutoSchema(env.DB);

 if (slot) {
  const r = await env.DB.prepare("SELECT value FROM auto_settings WHERE key=?")
   .bind("blog_refresh_token_" + slot).first();
  if (r?.value) return r.value;
 }

 const r = await env.DB.prepare("SELECT value FROM auto_settings WHERE key='blog_refresh_token'").first();
 return r?.value || env.GOOGLE_REFRESH_TOKEN || "";
}

async function getGoogleToken(env, slot = "") {
 if (!blogConfigured(env)) {
  throw Error("إعدادات جوجل غير مكتملة (عميل جوجل)");
 }

 const refresh = await blogRefreshToken(env, slot);
 if (!refresh) throw Error("المدونة غير مربوطة بعد (لا يوجد رمز تحديث): افتح رابط ربط بلوجر");
 const client = googleClient(env);

 const cachedTok = googleTokens[slot] || null;
 if (cachedTok && cachedTok.value && Date.now() < cachedTok.exp) return cachedTok.value;

 const r = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  body: new URLSearchParams({
   client_id: client.id,
   client_secret: client.secret,
   refresh_token: refresh,
   grant_type: "refresh_token"
  })
 });
 const d = await r.json();

 if (!r.ok || !d.access_token) {
  throw Error(
   d.error === "invalid_grant"
    ? "انتهت صلاحية رمز جوجل (invalid_grant): أنشئ رمزاً جديداً"
    : (d.error_description || "فشل الاتصال بجوجل")
  );
 }

 googleTokens[slot] = {
  value: d.access_token,
  exp: Date.now() + (Number(d.expires_in || 3600) - 120) * 1000
 };

 return googleTokens[slot].value;
}

async function getBlogId(env, slot = "") {
 if (!slot && env.BLOG_ID) return String(env.BLOG_ID);

 await ensureAutoSchema(env.DB);

 if (slot) {
  if (env.BLOG_ID_TH && slot === "th") return String(env.BLOG_ID_TH);
  const own = await env.DB.prepare("SELECT value FROM auto_settings WHERE key=?")
   .bind("blog_id_" + slot).first();
  return own?.value || BLOG_IDS[slot] || "";
 }

 const cached = await env.DB.prepare(
  "SELECT value FROM auto_settings WHERE key='blog_id'"
 ).first();

 if (cached?.value) return cached.value;

 const token = await getGoogleToken(env);
 const u = new URL("https://www.googleapis.com/blogger/v3/blogs/byurl");
 u.searchParams.set("url", env.BLOG_URL || BLOG_URL);

 const r = await fetch(u, { headers: { Authorization: "Bearer " + token } });
 const d = await r.json();

 if (!r.ok || !d.id) throw Error(d.error?.message || "تعذر العثور على المدونة");

 await env.DB.prepare(
  "INSERT OR REPLACE INTO auto_settings (key,value) VALUES ('blog_id',?)"
 ).bind(String(d.id)).run();

 return String(d.id);
}

async function getBlogHours(env) {
 await ensureAutoSchema(env.DB);

 const s = await env.DB.prepare(
  "SELECT value FROM auto_settings WHERE key='blog_hours'"
 ).first();

 return [...new Set(
  String(s?.value ?? "").split(",").map(x => x.trim()).filter(x => x !== "")
   .map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 23)
 )].sort((a, b) => a - b);
}

function buildBlogHtml(body, image) {
 const pic = image?.url
  ? `<div style="text-align:center"><img src="${escHtml(image.url)}" alt="" style="max-width:100%;height:auto;border-radius:8px"></div>\n`
  : "";

 const credit = image?.card || image?.license === "design"
  ? "\n<p><small>🎨 رسم توضيحي من تصميم أقوال.</small></p>"
  : image?.license === "AI-generated"
  ? "\n<p><small>🎨 صورة توضيحية مولّدة بالذكاء الاصطناعي.</small></p>"
  : image?.url
  ? `\n<p><small>📷 مصدر الصورة: <a href="${escHtml(image.page)}" rel="noopener">Wikimedia Commons</a>` +
    (image.author ? " — " + escHtml(image.author) : "") +
    (image.license ? " — " + escHtml(image.license) : "") + "</small></p>"
  : "";

 return pic + body + credit +
  '\n<h3>شاهد على يوتيوب</h3><div style="text-align:center"><iframe width="320" height="180" src="https://www.youtube.com/embed?listType=playlist&list=UU9BlY3wJMZQLBI72DlVGsHw" title="فيديوهات أقوال" frameborder="0" allow="accelerometer; encrypted-media; picture-in-picture" allowfullscreen></iframe></div><p><a href="https://www.youtube.com/channel/UC9BlY3wJMZQLBI72DlVGsHw">قناة أقوال على يوتيوب</a></p>' +
  '\n<p>تابعنا على فيسبوك: <a href="https://facebook.com/aqwwaal">facebook.com/aqwwaal</a> | قناتنا على تليجرام: <a href="https://t.me/aqwwaal">t.me/aqwwaal</a></p>' +
  '\n<p>تصفّح <a href="https://aqwwaal.blogspot.com/p/blog-page_157.html">خريطة المدونة</a> وأقسامها، أو تعرّف على <a href="https://aqwwaal.blogspot.com/p/blog-page_04.html">من نحن</a> و<a href="https://aqwwaal.blogspot.com/p/blog-page_235.html">سياسة التحرير</a>. لتصويب أي معلومة <a href="https://aqwwaal.blogspot.com/p/contact-us-e-mail-address.html">راسلنا</a>.</p>';
}

/* تسميات المدونة: مجموعة عربية صغيرة فقط، بدون ALL */
const BLOG_LABELS = new Set(["تاريخ مصر", "التاريخ العربي", "التاريخ العالمي", "شخصيات مؤثرة", "الثقافة والعلوم", "ألغاز تاريخية", "قصص إنسانية"]);
const LABEL_MAP = { "أحداث غيرت العالم": "التاريخ العالمي", "ألغاز واكتشافات": "ألغاز تاريخية", "الاقتصاد والحياة": "الثقافة والعلوم", "الحضارات والعادات": "الثقافة والعلوم", "الطبيعة والكون": "الثقافة والعلوم", "عام": "الثقافة والعلوم" };
function normalizeBlogLabels(labels) {
 const out = [];
 for (const l of labels || []) {
  const m = LABEL_MAP[l] || l;
  if (BLOG_LABELS.has(m) && !out.includes(m)) out.push(m);
 }
 return out.length ? out : ["الثقافة والعلوم"];
}

async function publishBlogPost(env, { title, html, labels, published, blog = "" }) {
 /* حارس: ممنوع نشر أي مقال بدون صورة (قاعدة محمد) */
 if (!/<img[\s>]/i.test(String(html || ""))) {
  throw Error("ممنوع نشر مقال بدون صورة: مفيش <img> في محتوى المقال");
 }
 /* مدونة Tech-House ليها تسمياتها الخاصة — من غير خريطة تسميات أقوال */
 labels = blog === "th" ? (labels || []).filter(x => x && String(x).trim()).slice(0, 8) : normalizeBlogLabels(labels);
 const token = await getGoogleToken(env, blog);
 const blogId = await getBlogId(env, blog);
 if (!blogId) throw Error("معرّف المدونة غير معروف: " + blog);

 const r = await fetch(
  `https://www.googleapis.com/blogger/v3/blogs/${blogId}/posts`,
  {
   method: "POST",
   headers: {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json"
   },
   body: JSON.stringify({ kind: "blogger#post", title, content: html, labels, ...(published ? { published } : {}) })
  }
 );
 const d = await r.json();

 if (!r.ok || !d.url) throw Error(d.error?.message || "فشل النشر على المدونة");

 try {
  if (!published) {
   /* هاشتاجات المقال نفسه على رسالة القناة (قرار ٢٠/١٢) */
   const postTags = (labels || []).filter(x => x && x !== "ALL").map(x => "#" + String(x).replace(/\s+/g, "_"));
   await notifyChannel(env, "📰 " + String(title || "").slice(0, 200) + "\n\nاقرأ المقال كاملاً:\n" + d.url, true, postTags);
  }
  await notify(env, (published ? "📰 مقال جديد على المدونة (مجدول)" : "📰 تم نشر مقال على المدونة") + "\n" + String(title || "").slice(0, 120) + "\n" + d.url);
 } catch (e) { console.log("notify blog:", e.message); }

 return { id: d.id, url: d.url };
}

export { normalizeBlogLabels, blogConfigured, getGoogleToken, getBlogId, getBlogHours, buildBlogHtml, publishBlogPost };
