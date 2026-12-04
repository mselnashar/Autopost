/* ربط بطاقة أقوال بخط النشر: يرسم البطاقة ويحفظها في R2 ويرجع صورة جاهزة للنشر على فيسبوك وإنستغرام.
   أي فشل يرجع الصورة الأصلية دون أن يوقف النشر. */
import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import amiriBold from "./assets/amiri-bold.ttf";
import tajawalReg from "./assets/tajawal-regular.ttf";
import tajawalBold from "./assets/tajawal-bold.ttf";
import logo from "./assets/logo.png";
import { renderCard, renderLogo } from "./card.js";
import { stripMd } from "./config.js";
import { fetchWikiImage } from "./images.js";
import { normalizeBlogLabels } from "./blog.js";

const ORIGIN = "https://aqwal-bot.mselnashar.workers.dev";

/* تمييز نوع الصورة من بايتاتها (PNG أم JPEG) عندما تصل الصورة بايتات جاهزة */
function bytesBlob(bytes) {
 const png = bytes.length > 3 && bytes[0] === 0x89 && bytes[1] === 0x50;
 return new Blob([bytes], { type: png ? "image/png" : "image/jpeg" });
}

function summaryFrom(content, title) {
 const lines = String(content || "")
  .replace(/https?:\/\/\S+/g, " ")
  .split("\n")
  .map(x => x.replace(/[*_`]/g, " ").replace(/[#@][^\s]+/g, " ").replace(/[\u{1F000}-\u{1FFFF}\u2600-\u27BF\uFE0F]/gu, " ").replace(/\s+/g, " ").trim())
  .filter(x => x.length > 12 && !x.startsWith("اقرأ المقال") && !x.includes("قناتنا على تليجرام") && x !== title);
 let s = lines[0] || "";
 if (s.length > 130) {
  const cut = s.slice(0, 130);
  const i = Math.max(cut.lastIndexOf("."), cut.lastIndexOf("،"), cut.lastIndexOf(" "));
  s = cut.slice(0, i > 60 ? i : 130);
 }
 return s;
}

async function withCard(env, image, { title, content, category }) {
 if (!image?.url || !env.MEDIA) return image;
 try {
  const blob = image.bytes ? bytesBlob(image.bytes) : await (await fetchWikiImage(image.url)).blob();
  if (!blob.type.startsWith("image/") || blob.size > 8 * 1024 * 1024) return image;
  const cat = normalizeBlogLabels([category])[0];
  const png = await renderCard(
   { wasm, fonts: [amiriBold, tajawalReg, tajawalBold], logo },
   {
    title: stripMd(title).slice(0, 110),
    summary: summaryFrom(content, title),
    category: cat,
    photoBytes: new Uint8Array(await blob.arrayBuffer()),
    photoMime: blob.type
   }
  );
  const key = "card-" + crypto.randomUUID() + ".png";
  await env.MEDIA.put(key, png, { httpMetadata: { contentType: "image/png" } });
  return { ...image, url: ORIGIN + "/media/" + key, bytes: png, card: true, original: image.url };
 } catch (e) {
  console.log("card:", e.message);
  return image;
 }
}

/* نسخة إنستغرام: صورة المقال كما هي + الشعار فقط (بلا بطاقة مصممة) */
async function withLogo(env, image) {
 if (!image?.url || !env.MEDIA) return image;
 try {
  const blob = image.bytes ? bytesBlob(image.bytes) : await (await fetchWikiImage(image.url)).blob();
  if (!blob.type.startsWith("image/") || blob.size > 8 * 1024 * 1024) return image;
  const png = await renderLogo(
   { wasm, logo },
   { photoBytes: new Uint8Array(await blob.arrayBuffer()), photoMime: blob.type }
  );
  const key = "logo-" + crypto.randomUUID() + ".png";
  await env.MEDIA.put(key, png, { httpMetadata: { contentType: "image/png" } });
  return { ...image, url: ORIGIN + "/media/" + key, bytes: png, logoOnly: true };
 } catch (e) {
  console.log("logo:", e.message);
  return image;
 }
}

export { withCard, withLogo, summaryFrom };
