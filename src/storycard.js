/* ستوري إنستجرام بهوية أقوال — ١٠٨٠×١٩٢٠، سؤال كبير + الشعار.
   مرسوم بالكود (SVG → PNG) بخط Tajawal/Amiri العربي المضمّن. */

import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import amiriBold from "./assets/amiri-bold.ttf";
import tajawalReg from "./assets/tajawal-regular.ttf";
import tajawalBold from "./assets/tajawal-bold.ttf";
import logo from "./assets/logo.png";
import { Resvg, initWasm } from "@resvg/resvg-wasm";

const W = 1080;
const H = 1920;

let ready = null;

function boot(w) {
 if (!ready) ready = initWasm(w).catch(e => { ready = null; throw e; });
 return ready;
}

const AR_DIGITS = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };
const latinDigits = s => String(s || "").replace(/[٠-٩]/g, d => AR_DIGITS[d] || d);

function esc(s) {
 return latinDigits(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function b64(bytes) {
 let s = "";
 const u = new Uint8Array(bytes);
 for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
 return btoa(s);
}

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

function buildStorySvg({ question, kicker, footer, brand, logo: showLogo, tagline }) {
 const brandText = brand || "أقوال";
 const withLogo = showLogo !== false;
 const taglineText = tagline || ("تابع " + brandText + " كل يوم قصة");
 const lines = wrap(question, 20, 5);
 const fs = lines.length > 3 ? 86 : 100;
 const lh = Math.round(fs * 1.35);
 const startY = 900 - ((lines.length - 1) * lh) / 2;

 const q = lines.map((l, i) =>
  `<text x="540" y="${Math.round(startY + i * lh)}" text-anchor="middle" direction="rtl" font-family="Amiri" font-weight="700" font-size="${fs}" fill="#eedda3">${esc(l)}</text>`
 ).join("");

 return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
<radialGradient id="bg" cx="50%" cy="32%" r="80%"><stop offset="0" stop-color="#1f4a7a"/><stop offset=".45" stop-color="#14305a"/><stop offset="1" stop-color="#0a1830"/></radialGradient>
<pattern id="star" width="120" height="120" patternUnits="userSpaceOnUse"><g fill="none" stroke="#c9a45c" stroke-opacity=".2" stroke-width="1.2"><rect x="30" y="30" width="60" height="60"/><rect x="30" y="30" width="60" height="60" transform="rotate(45 60 60)"/><circle cx="60" cy="60" r="42" stroke-opacity=".1"/></g></pattern>
</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>
<rect width="${W}" height="${H}" fill="url(#star)"/>
<rect x="40" y="40" width="${W - 80}" height="${H - 80}" rx="10" fill="none" stroke="#c9a45c" stroke-opacity=".65" stroke-width="3"/>
<rect x="54" y="54" width="${W - 108}" height="${H - 108}" rx="6" fill="none" stroke="#c9a45c" stroke-opacity=".28" stroke-width="1"/>

${withLogo ? `<image x="${W / 2 + 18}" y="150" width="110" height="110" href="data:image/png;base64,${b64(logo)}"/>
<circle cx="${W / 2 + 73}" cy="205" r="56" fill="none" stroke="#c9a45c" stroke-opacity=".6" stroke-width="3"/>` : ""}
<text x="${W / 2}" y="${withLogo ? 350 : 300}" text-anchor="middle" direction="rtl" font-family="Amiri" font-size="72" fill="#eedda3">${esc(brandText)}</text>

<text x="540" y="470" text-anchor="middle" direction="rtl" font-family="Tajawal" font-size="40" fill="#9fb3d1">${esc(kicker || "سؤال النهاردة")}</text>
<line x1="380" y1="520" x2="700" y2="520" stroke="#c9a45c" stroke-opacity=".7" stroke-width="2"/>

${q}

<rect x="${W / 2 - 200}" y="1330" width="400" height="70" rx="35" fill="#c9a45c"/>
<text x="540" y="1378" text-anchor="middle" direction="rtl" font-family="Tajawal" font-weight="700" font-size="34" fill="#0a1830">${esc(footer || "ردّ في ستوري")}</text>

<text x="540" y="1520" text-anchor="middle" font-family="Tajawal" font-size="32" fill="#c9a45c">${esc(taglineText)}</text>
</svg>`;
}

async function renderStory({ question, kicker, footer, brand, logo, tagline }) {
 await boot(wasm);
 const svg = buildStorySvg({ question, kicker, footer, brand, logo, tagline });
 const r = new Resvg(svg, {
  font: { fontBuffers: [new Uint8Array(amiriBold), new Uint8Array(tajawalReg), new Uint8Array(tajawalBold)], defaultFontFamily: "Tajawal", loadSystemFonts: false },
  fitTo: { mode: "original" }
 });
 return r.render().asPng();
}

export { renderStory, buildStorySvg };
