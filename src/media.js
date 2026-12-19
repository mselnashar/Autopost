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
/* تخزين فيديو مؤقت في R2: إنستغرام يسحب الفيديو من رابط عام،
   فيُحفظ الملف بمفتاح عشوائي غير قابل للتخمين ويُحذف بعد اكتمال النشر. */

/* حفظ الفيديو وإرجاع رابطه العام المؤقت */
async function stageVideo(env, origin, bytes) {
 if (!env.MEDIA) throw Error("تخزين R2 غير مفعّل (ربط MEDIA غير موجود)");

 const key = "reel-" + crypto.randomUUID() + ".mp4";

 await env.MEDIA.put(key, bytes, {
  httpMetadata: { contentType: "video/mp4" }
 });

 return { key, url: origin + "/media/" + key };
}

/* رفع صورة كوفر على R2 وتقديمها على رابط عام (إنستجرام بياخد cover_url) */
async function stageImage(env, origin, bytes, ext) {
 if (!env.MEDIA) throw Error("تخزين R2 غير مفعّل (ربط MEDIA غير موجود)");
 const e = ext === "png" ? "png" : "jpg";
 const key = "cover-" + crypto.randomUUID() + "." + e;
 await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: e === "png" ? "image/png" : "image/jpeg" } });
 return { key, url: origin + "/media/" + key };
}

/* تقديم الفيديو من الرابط العام (تجلبه خوادم إنستغرام) */
async function serveMedia(env, key) {
 if (!env.MEDIA || !/^(reel-[0-9a-f-]+\.mp4|cover-[0-9a-f-]+\.(jpg|png)|card-[0-9a-f-]+\.png|logo-[0-9a-f-]+\.png|gen-[0-9a-f-]+\.(jpg|png))$/.test(key)) {
  return new Response("Not Found", { status: 404 });
 }

 const obj = await env.MEDIA.get(key);

 if (!obj) return new Response("Not Found", { status: 404 });

 const h = new Headers();

 h.set("Content-Type", key.endsWith(".png") ? "image/png" : key.endsWith(".jpg") ? "image/jpeg" : "video/mp4");
 h.set("Content-Length", String(obj.size));
 h.set("Cache-Control", (key.endsWith(".png") || key.endsWith(".jpg")) ? "public, max-age=86400" : "no-store");

 return new Response(obj.body, { headers: h });
}

/* حذف الفيديو المؤقت بعد النشر */
async function deleteMedia(env, key) {
 if (!env.MEDIA || !key) return;

 try {
  await env.MEDIA.delete(key);
 } catch (e) {
  console.log("R2 delete:", e.message);
 }
}

export { stageVideo, stageImage, serveMedia, deleteMedia };
