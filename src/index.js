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

/* نقطة الدخول: الجدولة، قائمة انتظار النشر، وطلبات HTTP */

import { applyWikiUA } from "./images.js";
import { runAutomaticPost, runDueScheduledPosts, topUpTopicsIfNeeded, processBlogRetries } from "./auto.js";
import { scanAnalytics } from "./analytics.js";
import { checkVideoPlatformsHealth } from "./video.js";
import { handleRequest } from "./api.js";
import { refreshYoutube } from "./youtube.js";
import { processIgRetries } from "./queuepub.js";
import { runThSlots } from "./th.js";

export default {
 /* الكرون كل ساعة يضع مهمة النشر في القائمة؛ بدون الربط يعمل مباشرة كما كان */
 async scheduled(event, env, ctx) {
  applyWikiUA(env);

  /* الكرون كل ١٠ دقايق: تحديث أرقام يوتيوب فقط — لا يمس خط النشر */
  if (event.cron === "*/10 * * * *") {
   ctx.waitUntil(refreshYoutube(env).catch(e => console.log("yt refresh:", e.message)));
   ctx.waitUntil(processIgRetries(env).catch(e => console.log("ig retry:", e.message)));
   return;
  }

  if (env.PUBLISH_QUEUE) {
   ctx.waitUntil(env.PUBLISH_QUEUE.sendBatch([
    { body: { type: "auto-slot", scheduledTime: event.scheduledTime } },
    { body: { type: "analytics-scan" } }
   ]));
  } else {
   ctx.waitUntil(runAutomaticPost(env, event.scheduledTime));
   ctx.waitUntil(runDueScheduledPosts(env));
   ctx.waitUntil(processBlogRetries(env));
   ctx.waitUntil(runThSlots(env, event.scheduledTime));
   ctx.waitUntil(topUpTopicsIfNeeded(env).catch(() => {}));
   ctx.waitUntil(scanAnalytics(env));
   ctx.waitUntil(checkVideoPlatformsHealth(env));
  }
 },

 /* مستهلك القائمة: ينفذ مهمة النشر لموعدها، وإعادة المحاولة آمنة (auto_runs.slot_key فريد) */
 async queue(batch, env) {
  applyWikiUA(env);

  for (const message of batch.messages) {
   const body = message.body || {};

   if (body.type === "auto-slot") {
    await runAutomaticPost(env, body.scheduledTime || Date.now());
    await runDueScheduledPosts(env);

    /* إعادة محاولة مقالات المدونة اللي فشلت — لا توقف النشر لو فشلت */
    try {
     await processBlogRetries(env);
    } catch (e) {
     console.log("blog retry:", e.message);
    }

    /* مقالات مدونة Tech-House: ٣ في اليوم (١٠/١٤/١٨ القاهرة) مع إعادة محاولة */
    try {
     await runThSlots(env, body.scheduledTime || Date.now());
    } catch (e) {
     console.log("th slots:", e.message);
    }

    /* توسيع قائمة المواضيع — لا يوقف النشر لو فشل */
    try {
     await topUpTopicsIfNeeded(env);
    } catch (e) {
     console.log("topics topup:", e.message);
    }
   } else if (body.type === "analytics-scan") {
    await scanAnalytics(env);

    /* فحص صحة ربط منصات الفيديو — لا يُسقِط الدورة إن تعذّر */
    try {
     await checkVideoPlatformsHealth(env);
    } catch (e) {
     console.log("video health:", e.message);
    }
   }

   message.ack();
  }
 },

 async fetch(request, env) {
  return handleRequest(request, env);
 }
};
