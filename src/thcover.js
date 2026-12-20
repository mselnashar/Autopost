/* غلاف مقالات Tech-House — مرسوم بالكود (SVG → PNG) بخط عربي مضمّن.
   مفيش أي نموذج صور: النص العربي بيطلع صح ١٠٠٪، والأبعاد ١٢٠٠×٦٣٠ زي أغلفة المدونة. */

import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import tajawalReg from "./assets/tajawal-regular.ttf";
import tajawalBold from "./assets/tajawal-bold.ttf";
import { Resvg, initWasm } from "@resvg/resvg-wasm";

const W = 1200;
const H = 630;

let ready = null;

function boot(w) {
 if (!ready) ready = initWasm(w).catch(e => { ready = null; throw e; });
 return ready;
}

const AR_DIGITS = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };
const latinDigits = s => String(s || "").replace(/[٠-٩]/g, d => AR_DIGITS[d] || d);

const esc = s => latinDigits(s)
 .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
 .replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/* تقطيع العنوان لسطور بتقدير عرض الحرف (تقريبي لكنه مضبوط على حجم ٦٤px) */
function wrap(title, maxChars = 26, maxLines = 3) {
 const words = String(title || "").replace(/\s+/g, " ").trim().split(" ");
 const lines = [];
 let cur = "";

 for (const w of words) {
  const next = cur ? cur + " " + w : w;
  if (next.length <= maxChars) { cur = next; continue; }
  if (cur) lines.push(cur);
  cur = w;
  if (lines.length === maxLines - 1) break;
 }

 if (cur && lines.length < maxLines) lines.push(cur);

 if (lines.length === maxLines) {
  const used = lines.join(" ").split(" ").length;
  if (used < words.length) lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S+$/, "") + "…";
 }

 return lines;
}

function buildSvg({ title, category, wordmark = "Tech House", site = "tech-house-plus.blogspot.com" }) {
 const lines = wrap(title, 26, 3);
 const fs = lines.length >= 3 ? 58 : 66;
 const lh = Math.round(fs * 1.35);
 const startY = 300 - ((lines.length - 1) * lh) / 2;

 const text = lines.map((l, i) =>
  `<text x="1060" y="${Math.round(startY + i * lh)}" text-anchor="end" font-family="Tajawal" font-weight="700" font-size="${fs}" fill="#ffffff">${esc(l)}</text>`
 ).join("\n");

 return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
 <defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
   <stop offset="0" stop-color="#0b1a33"/>
   <stop offset="1" stop-color="#12294d"/>
  </linearGradient>
  <linearGradient id="gold" x1="0" y1="0" x2="1" y2="0">
   <stop offset="0" stop-color="#d8a531"/>
   <stop offset="1" stop-color="#f2cf6b"/>
  </linearGradient>
 </defs>
 <rect width="${W}" height="${H}" fill="url(#bg)"/>
 <rect x="18" y="18" width="${W - 36}" height="${H - 36}" rx="18" fill="none" stroke="url(#gold)" stroke-width="3" opacity="0.85"/>
 <rect x="30" y="30" width="${W - 60}" height="${H - 60}" rx="12" fill="none" stroke="#d8a531" stroke-width="1" opacity="0.45"/>

 <text x="1060" y="96" text-anchor="end" font-family="Tajawal" font-weight="700" font-size="30" fill="#f2cf6b">${esc(wordmark)}</text>
 <line x1="700" y1="118" x2="1060" y2="118" stroke="#d8a531" stroke-width="2" opacity="0.6"/>

 ${text}

 <rect x="820" y="470" width="240" height="54" rx="27" fill="#d8a531"/>
 <text x="940" y="506" text-anchor="middle" font-family="Tajawal" font-weight="700" font-size="26" fill="#0b1a33">${esc(category || "تقنية")}</text>

 <text x="60" y="506" text-anchor="start" font-family="Tajawal" font-weight="400" font-size="24" fill="#9fb3d1">${esc(site)}</text>
</svg>`;
}

async function renderThCover({ title, category, wordmark, site }) {
 await boot(wasm);
 const svg = buildSvg({ title, category, wordmark, site });
 const r = new Resvg(svg, {
  font: { fontBuffers: [new Uint8Array(tajawalReg), new Uint8Array(tajawalBold)], defaultFontFamily: "Tajawal", loadSystemFonts: false },
  fitTo: { mode: "original" }
 });
 return r.render().asPng();
}

export { renderThCover, buildSvg };
