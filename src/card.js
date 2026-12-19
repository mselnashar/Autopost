/* بطاقة منشور بهوية أقوال (كحلي + ذهبي + الشعار): SVG يتحول إلى PNG داخل العامل عبر resvg */
import { Resvg, initWasm } from "@resvg/resvg-wasm";

const W = 1080, H = 1350;
let ready = null;

/* الأرقام الهندية-العربية بتطلع نقاط في خط Tajawal، فبنحوّلها لأرقام لاتينية في الجرافيك */
const AR_DIGITS = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };

function latinDigits(s) {
 return String(s || "").replace(/[٠-٩]/g, d => AR_DIGITS[d] || d);
}

function esc(s) {
 return latinDigits(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function b64(bytes) {
 let s = "";
 const u = new Uint8Array(bytes);
 for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
 return btoa(s);
}

/* تقسيم تقريبي للأسطر حسب عرض الخط (العربية بلا قياس دقيق هنا) */
function wrap(text, maxChars, maxLines) {
 const words = String(text || "").replace(/\s+/g, " ").trim().split(" ");
 const lines = [];
 let cur = "";
 for (const w of words) {
  if ((cur + " " + w).trim().length > maxChars && cur) { lines.push(cur); cur = w; }
  else cur = (cur + " " + w).trim();
 }
 if (cur) lines.push(cur);
 if (lines.length > maxLines) {
  const keep = lines.slice(0, maxLines);
  keep[maxLines - 1] = keep[maxLines - 1].replace(/[\s،.:؛]+$/, "") + "…";
  return keep;
 }
 return lines;
}

function buildSvg({ title, summary, category, photo, logo }) {
 const tLen = String(title || "").length;
 const tSize = tLen > 60 ? 64 : tLen > 40 ? 72 : 80;
 const tLines = wrap(title, Math.floor(880 / (tSize * 0.40)), 3);
 const sLines = wrap(String(summary || "").replace(/[\s.،:؛]+$/, ""), 40, 3);

 /* كروت الكاروسيل بتبقى بدون صورة: نرفع الكتلة لفوق عشان ميبقاش فيه فراغ كبير */
 const tY0 = photo ? 790 : 575;
 const tSvg = tLines.map((l, i) => `<text x="540" y="${tY0 + i * (tSize * 1.28)}" text-anchor="middle" direction="rtl" font-family="Amiri" font-weight="700" font-size="${tSize}" fill="#eedda3">${esc(l)}</text>`).join("");
 const sY0 = tY0 + tLines.length * tSize * 1.28 + 40;
 const sSvg = sLines.map((l, i) => `<text x="540" y="${sY0 + i * 64}" text-anchor="middle" direction="rtl" font-family="Tajawal" font-size="40" fill="#e8edf5">${esc(l)}</text>`).join("");
 const lineY = Math.min(1180, sY0 + sLines.length * 64 + 10);
 const footY = photo ? 1243 : 1180;

 const photoSvg = photo
  ? `<clipPath id="pc"><rect x="120" y="210" width="840" height="470" rx="10"/></clipPath>
     <image x="120" y="210" width="840" height="470" preserveAspectRatio="xMidYMid slice" clip-path="url(#pc)" href="data:${photo.mime};base64,${photo.b64}"/>
     <rect x="120" y="210" width="840" height="470" rx="10" fill="none" stroke="#c9a45c" stroke-width="3"/>`
  : "";

 return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
<radialGradient id="bg" cx="50%" cy="28%" r="75%"><stop offset="0" stop-color="#1f4a7a"/><stop offset=".45" stop-color="#14305a"/><stop offset="1" stop-color="#0a1830"/></radialGradient>
<pattern id="star" width="120" height="120" patternUnits="userSpaceOnUse"><g fill="none" stroke="#c9a45c" stroke-opacity=".22" stroke-width="1.2"><rect x="30" y="30" width="60" height="60"/><rect x="30" y="30" width="60" height="60" transform="rotate(45 60 60)"/><circle cx="60" cy="60" r="42" stroke-opacity=".12"/></g></pattern>
</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>
<rect width="${W}" height="${H}" fill="url(#star)"/>
<rect x="28" y="28" width="${W - 56}" height="${H - 56}" rx="6" fill="none" stroke="#c9a45c" stroke-opacity=".7" stroke-width="2"/>
<rect x="38" y="38" width="${W - 76}" height="${H - 76}" fill="none" stroke="#c9a45c" stroke-opacity=".3" stroke-width="1"/>
<image x="${W / 2 + 20}" y="68" width="96" height="96" href="data:image/png;base64,${logo}"/>
<circle cx="${W / 2 + 68}" cy="116" r="49" fill="none" stroke="#c9a45c" stroke-opacity=".6" stroke-width="3"/>
<text x="${W / 2 + 4}" y="136" text-anchor="end" direction="rtl" font-family="Amiri" font-size="64" fill="#eedda3">أقوال</text>
${photoSvg}
<rect x="${W / 2 - 150}" y="${photo ? 650 : 415}" width="300" height="52" rx="26" fill="#c9a45c"/>
<text x="${W / 2}" y="${photo ? 687 : 452}" text-anchor="middle" direction="rtl" font-family="Tajawal" font-weight="700" font-size="30" fill="#0a1830">${esc(category)}</text>
${tSvg}
${sSvg}
<line x1="420" y1="${lineY}" x2="660" y2="${lineY}" stroke="#c9a45c" stroke-opacity=".8" stroke-width="2"/>
<text x="540" y="${footY}" text-anchor="middle" font-family="Tajawal" font-size="32" fill="#c9a45c" direction="rtl">اقرأ المقال كاملاً على المدونة</text>
<text x="540" y="${footY + 47}" text-anchor="middle" font-family="Tajawal" font-weight="700" font-size="34" fill="#eedda3" direction="ltr">aqwwaal.blogspot.com</text>
</svg>`;
}

/* assets: { wasm, fonts: [Uint8Array...], logo: Uint8Array } */
async function renderCard(assets, { title, summary, category, photoBytes, photoMime }) {
 if (!ready) ready = initWasm(assets.wasm).catch(e => { ready = null; throw e; });
 await ready;
 const svg = buildSvg({
  title, summary, category,
  logo: b64(assets.logo),
  photo: photoBytes ? { mime: photoMime || "image/jpeg", b64: b64(photoBytes) } : null
 });
 const r = new Resvg(svg, {
  font: { fontBuffers: assets.fonts.map(f => new Uint8Array(f)), defaultFontFamily: "Tajawal", loadSystemFonts: false },
  fitTo: { mode: "original" }
 });
 return r.render().asPng();
}

export { renderCard, buildSvg, renderLogo, imgSize };

/* أبعاد صورة من بايتاتها (PNG أو JPEG) */
function imgSize(bytes, mime) {
 const u = new Uint8Array(bytes);
 const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);

 if (mime === "image/png" && u.length > 24) {
  return { w: dv.getUint32(16), h: dv.getUint32(20) };
 }

 let i = 2;

 while (i + 9 < u.length) {
  if (u[i] !== 0xff) { i++; continue; }

  const m = u[i + 1];

  if (m === 0xd8 || m === 0x01) { i += 2; continue; }
  if (m === 0xda) break;

  if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
   return { h: dv.getUint16(i + 5), w: dv.getUint16(i + 7) };
  }

  i += 2 + dv.getUint16(i + 2);
 }

 return { w: 1280, h: 960 };
}

/* صورة المقال كما هي + شعار أقوال فقط في الزاوية (لإنستغرام) */
function buildLogoSvg({ w, h, photo, logo }) {
 const size = Math.round(Math.min(Math.max(w * 0.14, 90), 240));
 const pad = Math.round(w * 0.03);
 const cx = w - pad - size / 2;
 const cy = pad + size / 2;

 return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<image width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" href="data:${photo.mime};base64,${photo.b64}"/>
<circle cx="${cx}" cy="${cy}" r="${size / 2 + 10}" fill="#0a1830" opacity="0.55"/>
<image x="${cx - size / 2}" y="${cy - size / 2}" width="${size}" height="${size}" href="data:image/png;base64,${logo}"/>
<circle cx="${cx}" cy="${cy}" r="${size / 2 + 4}" fill="none" stroke="#c9a45c" stroke-width="${Math.max(2, Math.round(size * 0.03))}"/>
</svg>`;
}

async function renderLogo(assets, { photoBytes, photoMime }) {
 if (!ready) ready = initWasm(assets.wasm).catch(e => { ready = null; throw e; });
 await ready;

 const { w, h } = imgSize(photoBytes, photoMime);
 const svg = buildLogoSvg({
  w, h,
  photo: { mime: photoMime || "image/jpeg", b64: b64(photoBytes) },
  logo: b64(assets.logo)
 });
 const r = new Resvg(svg, { fitTo: { mode: "original" } });

 return r.render().asPng();
}
