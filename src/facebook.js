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
import { GRAPH_VERSION, pageId, sleep } from "./config.js";
import { ensureAutoSchema } from "./db.js";
import { notify, notifyChannel } from "./notify.js";
import { fetchWikiImage, requireImage } from "./images.js";

/* ---------- النشر على فيسبوك ---------- */

async function uploadPhoto(env, message, image) {
 /* البطاقة المرسومة تصل بايتاتها مباشرة: العامل لا يستطيع جلب رابطه العام من داخله */
 const blob = image.bytes
  ? new Blob([image.bytes], { type: (image.bytes[0] === 0x89 && image.bytes[1] === 0x50) ? "image/png" : "image/jpeg" })
  : await (await fetchWikiImage(image.url)).blob();

 if (!blob.type.startsWith("image/")) {
  throw Error("الملف الذي تم تحميله ليس صورة");
 }

 if (blob.size > 8 * 1024 * 1024) {
  throw Error("حجم الصورة أكبر من الحد المسموح");
 }

 const attribution =
  "\n\nمصدر الصورة: " + image.page +
  (image.author ? "\nصاحب الصورة: " + image.author : "") +
  (image.license ? "\nالترخيص: " + image.license : "");

 const form = new FormData();

 form.set("source", blob, "aqwal-image." + (blob.type === "image/png" ? "png" : "jpg"));
 form.set("caption", message + attribution);
 form.set("access_token", env.PAGE_ACCESS_TOKEN);
 if (image.unpublished) form.set("published", "false");

 const result = await fetch(
  `https://graph.facebook.com/${GRAPH_VERSION}/${pageId(env)}/photos`,
  { method: "POST", body: form }
 );

 const data = await result.json();

 if (!result.ok || !data.id) {
  throw Error(data.error?.message || "فشل نشر الصورة على Facebook");
 }

 return data.post_id || data.id;
}

/* محاولتان: الثانية بعد 5 ثوانٍ */
async function publishPhotoToFacebook(env, message, image) {
 if (!env.PAGE_ACCESS_TOKEN) {
  throw Error("PAGE_ACCESS_TOKEN غير مضبوط");
 }

 try {
  return await uploadPhoto(env, message, image);
 } catch (e) {
  console.log("Photo attempt 1 failed:", e.message);
  await sleep(5000);
  return await uploadPhoto(env, message, image);
 }
}

async function publishToFacebook(env, message) {
 if (!env.PAGE_ACCESS_TOKEN) {
  throw Error("PAGE_ACCESS_TOKEN غير مضبوط");
 }

 const u = new URL(
  `https://graph.facebook.com/${GRAPH_VERSION}/${pageId(env)}/feed`
 );

 u.searchParams.set("message", message);
 u.searchParams.set("access_token", env.PAGE_ACCESS_TOKEN);

 const r = await fetch(u, { method: "POST" });
 const d = await r.json();

 if (!r.ok || !d.id) {
  throw Error(d.error?.message || "فشل النشر على Facebook");
 }

 return d.id;
}

/* نشر بالصورة. إذا كان require_image مفعّلاً لا يُنشر نص بلا صورة أبداً */
async function publishPostRaw(env, content, image) {
 const mustHaveImage = await requireImage(env);

 if (!image?.url) {
  if (mustHaveImage) throw Error("لا توجد صورة للمنشور — تم إلغاء النشر (require_image)");
  return publishToFacebook(env, content);
 }

 try {
  return await publishPhotoToFacebook(env, content, image);
 } catch (e) {
  if (mustHaveImage) throw e;
  console.log("Photo publish failed, fallback to text:", e.message);
  return publishToFacebook(env, content);
 }
}

/* رابط شغّال فعلاً لمنشور/فيديو: permalink_url من Graph، وإلا صيغة الصفحة/المنشور */
async function fbPermalink(env, id) {
 id = String(id || "");
 try {
  const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(id)}?fields=permalink_url&access_token=${encodeURIComponent(env.PAGE_ACCESS_TOKEN)}`);
  const d = await r.json().catch(() => ({}));
  if (d.permalink_url) return d.permalink_url.startsWith("http") ? d.permalink_url : "https://www.facebook.com" + d.permalink_url;
 } catch (e) {}
 const m = id.match(/^(\d+)_(\d+)$/);
 return m ? `https://www.facebook.com/${m[1]}/posts/${m[2]}` : "https://www.facebook.com/" + id;
}

/* نشر منشور على الصفحة + إشعار تيليجرام عند النجاح (الإشعار لا يؤثر على النشر) */
async function publishPost(env, content, image) {
 const id = await publishPostRaw(env, content, image);
 try {
  await notify(
   env,
   "✅ تم نشر منشور على صفحة أقوال\n" +
   String(content || "").replace(/\s+/g, " ").trim().slice(0, 120) + "\n" +
   await fbPermalink(env, id)
  );
 } catch (e) { console.log("notify post:", e.message); }
 return id;
}



async function autoStoryEnabled(env) {
 await ensureAutoSchema(env.DB);
 const s = await env.DB.prepare(
  "SELECT value FROM auto_settings WHERE key='auto_story'"
 ).first();
 return s?.value === "1";
}

async function publishStoryBlob(env, blob) {
 if (!env.PAGE_ACCESS_TOKEN) throw Error("PAGE_ACCESS_TOKEN غير مضبوط");

 /* الصورة تُرفع غير منشورة ثم تُنشر كقصة (يجب ألا تكون مستخدمة في منشور) */
 const form = new FormData();
 form.set("source", blob, "story.jpg");
 form.set("published", "false");
 form.set("access_token", env.PAGE_ACCESS_TOKEN);

 const up = await fetch(
  `https://graph.facebook.com/${GRAPH_VERSION}/${pageId(env)}/photos`,
  { method: "POST", body: form }
 );
 const ud = await up.json();

 if (!up.ok || !ud.id) {
  throw Error(ud.error?.message || "فشل رفع صورة القصة");
 }

 const st = await fetch(
  `https://graph.facebook.com/${GRAPH_VERSION}/${pageId(env)}/photo_stories`,
  {
   method: "POST",
   body: new URLSearchParams({
    photo_id: ud.id,
    access_token: env.PAGE_ACCESS_TOKEN
   })
  }
 );
 const sd = await st.json();

 if (!st.ok || !sd.success) {
  throw Error(sd.error?.message || "فشل نشر القصة");
 }

 return String(sd.post_id || ud.id);
}

async function publishStoryFromUrl(env, imageUrl) {
 const r = await fetchWikiImage(imageUrl);

 const blob = await r.blob();

 if (!blob.type.startsWith("image/") || blob.size > 8 * 1024 * 1024) {
  throw Error("صورة القصة غير صالحة");
 }

 return publishStoryBlob(env, blob);
}

async function publishReel(env, bytes, description, coverUrl, opts) {
 const stageOnly = !!(opts && opts.stageOnly);
 if (!env.PAGE_ACCESS_TOKEN) throw Error("PAGE_ACCESS_TOKEN غير مضبوط");

 const token = env.PAGE_ACCESS_TOKEN;
 const base = `https://graph.facebook.com/${GRAPH_VERSION}/${pageId(env)}/video_reels`;

 /* 1) بدء جلسة الرفع */
 const start = await fetch(base, {
  method: "POST",
  body: new URLSearchParams({ upload_phase: "start", access_token: token })
 });
 const sd = await start.json();

 if (!start.ok || !sd.video_id) {
  throw Error(sd.error?.message || "تعذر بدء رفع الريلز");
 }

 /* 2) رفع الفيديو (الخادم هنا rupload وليس graph) */
 const up = await fetch(
  sd.upload_url || `https://rupload.facebook.com/video-upload/${sd.video_id}`,
  {
   method: "POST",
   headers: {
    Authorization: "OAuth " + token,
    offset: "0",
    file_size: String(bytes.byteLength)
   },
   body: bytes
  }
 );
 const ud = await up.json().catch(() => ({}));

 if (!up.ok || ud.success === false) {
  throw Error(ud.debug_info?.message || ud.error?.message || "فشل رفع الفيديو");
 }

 /* 3أ) مسار بديل: تركيب الكوفر قبل الإنهاء (جلسة واحدة، مفيش مسودة) */
 if (coverUrl && opts && opts.preFinishThumb) {
  let blob2;
  if (opts.coverKey) {
   const obj2 = env.MEDIA ? await env.MEDIA.get(opts.coverKey) : null;
   if (!obj2) throw Error("الكوفر مش موجود في التخزين: " + opts.coverKey);
   blob2 = new Blob([await obj2.arrayBuffer()], { type: obj2.httpMetadata?.contentType || "image/jpeg" });
  } else {
   const img2 = await fetch(coverUrl);
   if (!img2.ok) throw Error("تعذر تحميل الكوفر: HTTP " + img2.status);
   blob2 = await img2.blob();
  }
  const form2 = new FormData();
  form2.append("source", blob2, "cover.jpg");
  form2.append("is_preferred", "true");
  form2.append("access_token", token);
  const tr2 = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${sd.video_id}/thumbnails`, { method: "POST", body: form2 });
  const td2 = await tr2.json().catch(() => ({}));
  if (!tr2.ok || td2.error) throw Error("تركيب الكوفر قبل الإنهاء فشل: " + (td2.error?.message || tr2.status));

  const vr2 = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${sd.video_id}/thumbnails?fields=uri,is_preferred&access_token=${token}`);
  const vd2 = await vr2.json().catch(() => ({}));
  const pref2 = (vd2.data || []).find(x => x.is_preferred);
  if (!pref2 || !pref2.uri) throw Error("الكوفر ما اتأكدش قبل الإنهاء (مفيش صورة مفضّلة)");

  if (stageOnly) return { staged: true, video_id: sd.video_id, thumb_uri: pref2.uri };

  const fin2 = await fetch(base, {
   method: "POST",
   body: new URLSearchParams({
    upload_phase: "finish",
    video_id: sd.video_id,
    video_state: "PUBLISHED",
    description,
    is_ai_generated: "true",
    access_token: token
   })
  });
  const fd2 = await fin2.json().catch(() => ({}));
  if (!fin2.ok || fd2.success === false) {
   throw Error("الكوفر مركّب بس النشر فشل: " + (fd2.error?.message || fin2.status));
  }
  return sd.video_id;
 }

 /* 3) الإنهاء: لو فيه كوفر معتمد بنعمل الريل مسودة الأول — ممنوع ريل Public من غير كوفر */
 const wantCover = !!coverUrl;
 const fin = await fetch(base, {
  method: "POST",
  body: new URLSearchParams({
   upload_phase: "finish",
   video_id: sd.video_id,
   video_state: wantCover ? "DRAFT" : "PUBLISHED",
   description,
   access_token: token
  })
 });
 const fd = await fin.json().catch(() => ({}));

 if (!fin.ok || fd.success === false) {
  throw Error((wantCover ? "تعذر إنشاء مسودة الريل: " : "فشل نشر الريلز: ") + (fd.error?.message || fin.status));
 }

 if (!wantCover) return sd.video_id;

 /* 4) تركيب الكوفر على المسودة والتحقق منه قبل النشر */
 let blob;
 if (opts && opts.coverKey) {
  const obj = env.MEDIA ? await env.MEDIA.get(opts.coverKey) : null;
  if (!obj) throw Error("الكوفر مش موجود في التخزين: " + opts.coverKey);
  blob = new Blob([await obj.arrayBuffer()], { type: obj.httpMetadata?.contentType || "image/jpeg" });
 } else {
  const img = await fetch(coverUrl);
  if (!img.ok) throw Error("تعذر تحميل الكوفر: HTTP " + img.status);
  blob = await img.blob();
 }
 const form = new FormData();
 form.append("source", blob, "cover.jpg");
 form.append("is_preferred", "true");
 form.append("access_token", token);
 const tr = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${sd.video_id}/thumbnails`, { method: "POST", body: form });
 const td = await tr.json().catch(() => ({}));
 if (!tr.ok || td.error) throw Error("تركيب الكوفر فشل: " + (td.error?.message || tr.status));

 const vr = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${sd.video_id}/thumbnails?fields=uri,is_preferred&access_token=${token}`);
 const vd = await vr.json().catch(() => ({}));
 const thumbs = vd.data || [];
 const pref = thumbs.find(x => x.is_preferred);
 if (!pref || !pref.uri) throw Error("الكوفر ما اتأكدش على المسودة (مفيش صورة مفضّلة)");

 if (stageOnly) return { staged: true, video_id: sd.video_id, thumb_uri: pref.uri };

 /* 5) النشر بعد ما الكوفر اتأكد */
 const pub = await fetch(base, {
  method: "POST",
  body: new URLSearchParams({
   upload_phase: "finish",
   video_id: sd.video_id,
   video_state: "PUBLISHED",
   description,
   access_token: token
  })
 });
 const pd = await pub.json().catch(() => ({}));
 if (!pub.ok || pd.success === false) {
  throw Error("الكوفر مركّب بس النشر فشل: " + (pd.error?.message || pub.status));
 }

 return sd.video_id;
}

/* نشر مسودة ريل اتجهزت بكوفره: النشر خطوة واحدة بعد ما الكوفر اتأكد */
async function publishStagedReel(env, videoId, description) {
 if (!env.PAGE_ACCESS_TOKEN) throw Error("PAGE_ACCESS_TOKEN غير مضبوط");
 const token = env.PAGE_ACCESS_TOKEN;
 const base = `https://graph.facebook.com/${GRAPH_VERSION}/${pageId(env)}/video_reels`;
 const body = { upload_phase: "finish", video_id: videoId, video_state: "PUBLISHED", access_token: token };
 if (description) body.description = description;
 const r = await fetch(base, { method: "POST", body: new URLSearchParams(body) });
 const d = await r.json().catch(() => ({}));
 if (!r.ok || d.success === false) throw Error("نشر المسودة فشل: " + (d.error?.message || r.status));
 return videoId;
}

export { fbPermalink, uploadPhoto, publishPhotoToFacebook, publishToFacebook, publishPost, autoStoryEnabled, publishStoryBlob, publishStoryFromUrl, publishReel, publishStagedReel };
