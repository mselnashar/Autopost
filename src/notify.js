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

/* ---------- التنبيهات (تيليجرام) ---------- */

const notifyReady = env => !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);

async function notify(env, text) {
 if (!notifyReady(env)) return false;

 try {
  const r = await fetch(
   `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
   {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
     chat_id: env.TELEGRAM_CHAT_ID,
     text: String(text).slice(0, 3500),
     disable_web_page_preview: true
    })
   }
  );

  return r.ok;
 } catch (e) {
  console.log("notify:", e.message);
  return false;
 }
}

/* قناة تليجرام العامة (قناة أقوال): نشر عام برابط المقال/الفيديو. فشله لا يؤثر على أي نشر */
const TG_CHANNEL_LINK = "https://t.me/aqwwaal";

/* قاعدة (قرار محمد ٢٠/١٢): أي رسالة على القناة لازم يكون فيها هاشتاجات —
   رسالة من غير هاشتاج = رسالة ميتة. لو النص مفيهوش # نضيف الوسوم الممرَّرة،
   أو وسوم المدونة الافتراضية. */
const DEFAULT_TAGS = ["#أقوال", "#تاريخ", "#ثقافة"];
function ensureTags(text, tags) {
 const t = String(text || "");
 if (t.includes("#")) return t;
 const list = (Array.isArray(tags) && tags.length ? tags : DEFAULT_TAGS)
  .map(x => String(x).trim())
  .filter(Boolean)
  .map(x => x.startsWith("#") ? x : "#" + x.replace(/\s+/g, "_"));
 return t + "\n\n" + list.join(" ");
}

async function notifyChannel(env, text, preview = true, tags = null) {
 if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, error: "no token" };
 text = ensureTags(text, tags);
 try {
  const on = await env.DB.prepare("SELECT value FROM auto_settings WHERE key='platform_telegram'").first();
  if (on?.value !== "1") return { ok: false, skipped: "platform_telegram off" };
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
   method: "POST",
   headers: { "Content-Type": "application/json" },
   body: JSON.stringify({ chat_id: env.TELEGRAM_CHANNEL_ID || "@aqwwaal", text: String(text).slice(0, 3500), disable_web_page_preview: !preview })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.ok) console.log("notifyChannel:", d.description || r.status);
  return { ok: !!(r.ok && d.ok), description: d.description || null };
 } catch (e) {
  console.log("notifyChannel:", e.message);
  return { ok: false, error: e.message };
 }
}

export { notifyReady, notify, notifyChannel, ensureTags, TG_CHANNEL_LINK };
