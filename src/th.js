/* Tech-House — مولّد مقالات المدونة التقنية ونشرها تلقائيًا
 * ٣ مقالات في اليوم على مدونة tech-house-plus.blogspot.com:
 * الساعات ١٠:٠٠ و١٤:٠٠ و١٨:٠٠ بتوقيت القاهرة.
 *
 * المسار: موضوع من القائمة → مقال بـGemini → غلاف بـflux → نشر على بلوجر → تسجيل في D1.
 * أي فشل بيتسجل ويعاد تلقائيًا في الدورة اللي بعدها (٣ محاولات)، وبيوصل إشعار.
 */

import { ensureAutoSchema } from "./db.js";
import { geminiText } from "./gemini.js";
import { topicToEnglish } from "./images.js";
import { publishBlogPost } from "./blog.js";
import { notify } from "./notify.js";
import { cairoSlot } from "./time.js";

const TH_HOURS = [10, 14, 18];
const TH_MAX_TRIES = 3;

/* مواضيع مقالات المدونة — صيغة سؤال تقني، مش مكررة على المقالات المنشورة */
const TH_TOPICS = [
 ["إزاي كابل الشحن بيعرف إنه موصول صح؟", "الهواتف والأجهزة"],
 ["ليه البلوتوث بيقطع لما تبعد خطوتين؟", "الهواتف والأجهزة"],
 ["إزاي الموبايل بيوفّر بطارية وهو نايم؟", "الهواتف والأجهزة"],
 ["ليه الشاشة بتاهت لما الجو يسخن؟", "الهواتف والأجهزة"],
 ["إزاي التاتش بيعرف إنك بتضغط خفيف ولا جامد؟", "الهواتف والأجهزة"],
 ["ليه الكاميرا بتعمل صوت لما تفتحها؟", "الهواتف والأجهزة"],
 ["إزاي الموبايل بيقيس المسافة اللي مشيتها؟", "الهواتف والأجهزة"],
 ["ليه التطبيقات بتطلب صلاحية الموقع وهي مش محتاجاها؟", "الأمن والخصوصية"],
 ["إزاي الراوتر بيوزّع النت على كل الأجهزة؟", "إنترنت ويب"],
 ["ليه النت بيبقى بطيء في الليل؟", "إنترنت ويب"],
 ["إزاي التصفح الخفي بيحميك فعلًا؟ وإيه اللي بيفضحك؟", "الأمن والخصوصية"],
 ["ليه بعض المواقع بتطلب كوكيز وبتفضل تفكّرك؟", "إنترنت ويب"],
 ["إزاي البريد المزعج بيعرف عنوانك؟", "إنترنت ويب"],
 ["إزاي النسخ الاحتياطي السحابي بيمنع ضياع الصور؟", "إنترنت ويب"],
 ["ليه اللابتوب بيسخن أكتر لما يكون في الشاحن؟", "الكمبيوتر وويندوز"],
 ["إزاي المروحة بتعرف امتى تزوّد سرعتها؟", "الكمبيوتر وويندوز"],
 ["ليه الويندوز بيعمل تحديثات في أسوأ وقت؟", "الكمبيوتر وويندوز"],
 ["إزاي الملف بيتمسح نهائيًا من الهارد؟", "الكمبيوتر وويندوز"],
 ["ليه سرعة القرص بتفرق في فتح البرامج؟", "الكمبيوتر وويندوز"],
 ["إزاي الباسورد بيتحول لعلامات مشفرة؟", "الأمن والخصوصية"],
 ["ليه المصادقة الثنائية بتحمي حسابك حتى لو الباسورد اتسرق؟", "الأمن والخصوصية"],
 ["إزاي التطبيق بيعرف إنك بتفتح حساب من جهاز جديد؟", "الأمن والخصوصية"],
 ["ليه الإشعارات بتوصل متأخرة على الموبايل؟", "الهواتف والأجهزة"],
 ["إزاي البلوتوث بيشغّل سماعتين في نفس الوقت؟", "الهواتف والأجهزة"],
 ["ليه الشاحن اللاسلكي بيشحن أبطأ من السلك؟", "الهواتف والأجهزة"],
 ["إزاي الشاشة بتعرض الأسود وهو مش مضيّء؟", "الهواتف والأجهزة"],
 ["ليه الصور بتطلع مهزوزة في الإضاءة الضعيفة؟", "الهواتف والأجهزة"],
 ["إزاي وضع الطيران بيوقف الاتصال كله؟", "الهواتف والأجهزة"],
 ["ليه الموبايل بيسخن لما بتصوّر فيديو طويل؟", "الهواتف والأجهزة"],
 ["إزاي الـGPS بيعرف مكانك من غير ما تبعت حاجة؟", "الهواتف والأجهزة"],
 ["ليه التطبيقات بتفتح أسرع في المرة التانية؟", "البرامج والتطبيقات"],
 ["إزاي التطبيق بيعرف إنك مسحت الكاش؟", "البرامج والتطبيقات"],
 ["ليه بعض التطبيقات بتشتغل من غير نت؟", "البرامج والتطبيقات"],
 ["إزاي المشاركة بين تطبيقين بتشتغل من غير ما تسجّل دخول تاني؟", "البرامج والتطبيقات"],
 ["ليه حجم التطبيق بيكبر بعد التحديث؟", "البرامج والتطبيقات"],
 ["إزاي الساعة الذكية بتقيس نبضك من رسغك؟", "الهواتف والأجهزة"],
 ["ليه السماعة اللاسلكية بتتأخر عن الصوت في الفيديو؟", "الهواتف والأجهزة"],
 ["إزاي التلفزيون بيعرف إنك بتلعب؟", "الهواتف والأجهزة"],
 ["ليه الواي فاي بيبقى أضعف في الأوض الضيقة؟", "إنترنت ويب"],
 ["إزاي الراوتر بيمنع الأجهزة الغريبة من الشبكة؟", "إنترنت ويب"],
 ["ليه الفيديو بيحمّل أسرع من الصوت أحيانًا؟", "إنترنت ويب"],
 ["إزاي المواقع بتعرف إنك زائر جديد ولا قديم؟", "إنترنت ويب"],
 ["ليه النسخ من موقع ممنوع في بعض الصفحات؟", "إنترنت ويب"],
 ["إزاي البطارية بتعرف إنها خلصت فعلًا؟", "الهواتف والأجهزة"],
 ["ليه الشاحن الأصلي بيفرق عن التقليد؟", "الهواتف والأجهزة"],
 ["إزاي الحساس بيعرف إن الغرفة ضلمة؟", "الهواتف والأجهزة"]
];

async function ensureThSchema(env) {
 await ensureAutoSchema(env.DB);

 await env.DB.prepare(
  "CREATE TABLE IF NOT EXISTS th_topics (id INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL UNIQUE, category TEXT, used_at DATETIME)"
 ).run();

 await env.DB.prepare(
  "CREATE TABLE IF NOT EXISTS th_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, slot_key TEXT NOT NULL UNIQUE, topic TEXT, title TEXT, url TEXT, status TEXT, tries INTEGER DEFAULT 0, error TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)"
 ).run();

 const have = await env.DB.prepare("SELECT COUNT(*) c FROM th_topics").first();
 if (!have || !have.c) {
  for (const [topic, category] of TH_TOPICS) {
   await env.DB.prepare("INSERT OR IGNORE INTO th_topics (topic,category) VALUES (?,?)").bind(topic, category).run();
  }
 }
}

/* اختيار موضوع مش مستخدم، مع تفادي عناوين آخر ٣٠ مقال منشور */
async function pickThTopic(env) {
 const recent = (await env.DB.prepare(
  "SELECT title FROM th_posts WHERE title IS NOT NULL ORDER BY id DESC LIMIT 30"
 ).all()).results || [];

 const used = new Set(recent.map(r => String(r.title || "").trim()));

 const rows = (await env.DB.prepare(
  "SELECT id,topic,category FROM th_topics WHERE used_at IS NULL ORDER BY id LIMIT 50"
 ).all()).results || [];

 for (const r of rows) {
  if (!used.has(r.topic)) return r;
 }

 /* لو القائمة خلصت: نرجّع أقدم موضوع مستخدم بعد ما نصفّر */
 await env.DB.prepare("UPDATE th_topics SET used_at=NULL").run();

 const again = (await env.DB.prepare(
  "SELECT id,topic,category FROM th_topics ORDER BY used_at LIMIT 1"
 ).all()).results || [];

 return again[0] || null;
}

/* مقال تقني بستايل المدونة: عنوان سؤال + ٨٠٠–١٢٠٠ كلمة + أقسام h2 */
async function generateThArticle(env, topic, category) {
 const text = await geminiText(
  env,
  "أنت محرر تقني عربي دقيق. الأولوية لصحة المعلومة التقنية وبساطة الشرح.",
  `اكتب مقالاً تقنياً لمدونة عربية اسمها Tech-House عن: ${topic}.
التصنيف: ${category}.

الشروط:
- السطر الأول: TITLE: ثم عنوان على شكل سؤال يبدأ بـ«إزاي» أو «ليه»، حتى ٧٠ حرفاً.
- بعده مباشرة جسم المقال بصيغة HTML فقط بوسوم h2 وp وul وli وstrong وblockquote، بدون html أو body أو h1 أو أي سمات أو أنماط.
- من ٨٠٠ إلى ١٢٠٠ كلمة بعربية فصحى سهلة، مقدمة ثم ٥ إلى ٨ أقسام بعنوان h2 ثم خلاصة.
- اشرح المبدأ التقني خطوة بخطوة، بمثال من الاستخدام اليومي في كل قسم.
- الدقة أولاً: لا تختلق أرقاماً أو مواصفات أو أسماء منتجات. إن لم تكن متأكداً من رقم فاحذفه أو اذكر أنه يختلف من جهاز لآخر.
- لا تضع روابط ولا صوراً ولا أكواداً.
- اختم بقسم <h2>المصادر</h2> فيه قائمة بأسماء الجهات المعيارية أو التوثيقات الرسمية اللي الموضوع بيعتمد عليها (مثل USB-IF أو IEEE أو W3C أو توثيق جوجل وأبل ومايكروسوفت) — أسماء فقط بدون روابط، وماتخترعش مصادر.
- أخرج المقال فقط.`,
  8000, 0.45
 );

 const m = text.match(/^\s*TITLE:\s*(.+)$/mi);
 const title = (m?.[1] || topic).replace(/<[^>]*>/g, "").trim().slice(0, 120);
 let body = (m ? text.replace(m[0], "") : text).trim();

 /* تنظيف: وسوم مسموحة فقط */
 const allowed = new Set(["h2", "h3", "p", "ul", "ol", "li", "strong", "em", "blockquote", "br"]);
 body = body.replace(/```(?:html)?/gi, "")
  .replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1>/gi, "")
  .replace(/<(\/?)h1\b[^>]*>/gi, "<$1h2>")
  .replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (mm, tag) => {
   const t = tag.toLowerCase();
   if (!allowed.has(t)) return "";
   return t === "br" ? "<br>" : (mm.startsWith("</") ? `</${t}>` : `<${t}>`);
  })
  .trim();

 const words = body.replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean).length;
 if (words < 500) throw Error("المقال المولّد قصير (" + words + " كلمة)");

 return { title, body, words };
}

/* غلاف بستايل المدونة: خلفية كحلي + عناصر ذهبية لامعة، بدون نص.
   بنستخدم flux مباشرة ببرومبت تقني خاص بـTech-House، مش برومبت أقوال التاريخي. */
async function generateThCover(env, topic) {
 if (!env.AI || !env.MEDIA) throw Error("توليد الصور غير مفعّل");

 /* وصف إنجليزي للصورة: الموضوع نفسه، مش ترجمة حرفية.
    من غيره flux بيرسم أشكال مجردة ملهاش علاقة بالمقال. */
 let scene = "";
 try {
  scene = await geminiText(
   env,
   "You write short English image prompts for a tech blog cover. Reply with the scene description only.",
   "Describe in one sentence (max 18 words) the concrete objects and setting of this tech article topic, in English, no text in the image: " + topic,
   200, 0.3
  );
  scene = String(scene || "").replace(/\s+/g, " ").replace(/["\n]/g, " ").trim().slice(0, 220);
 } catch (e) {}

 const prompt =
  "Premium tech editorial 3D illustration, wide cinematic composition with the subject centered. Deep navy blue gradient background with a very subtle vignette. " +
  "Glossy dark-navy and gold 3D objects, soft rim lighting, faint reflection on a dark floor, clean and minimal. " +
  "Absolutely no text, no letters, no numbers, no logos, no watermarks, no typography. Scene: " +
  (scene || topic);

 const res = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", { prompt, steps: 4 });
 const b64 = res?.image;
 if (!b64) throw Error("لم يرجع نموذج الصور صورة");

 const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
 const key = "gen-" + crypto.randomUUID() + ".jpg";
 await env.MEDIA.put(key, bin, { httpMetadata: { contentType: "image/jpeg" } });

 return { url: "https://aqwal-bot.mselnashar.workers.dev/media/" + key, key };
}

function buildThHtml(body, image, topic) {
 const pic = image?.url
  ? `<div style="text-align:center"><img src="${image.url}" alt="" style="max-width:100%;height:auto;border-radius:8px"></div>\n` +
    `<p><small>🎨 صورة توضيحية مولّدة بالذكاء الاصطناعي.</small></p>\n`
  : "";

 return pic + body +
  '\n<p>تابع Tech-House على يوتيوب: <a href="https://www.youtube.com/channel/UCMJq-1hAlJI633QY1lkCiZQ">قناة Tech-House</a></p>';
}

/* نشر سلوت واحد */
async function publishThSlot(env, row) {
 const topic = row.topic;
 const category = row.category || "الهواتف والأجهزة";

 const article = await generateThArticle(env, topic, category);

 let image = null;
 try { image = await generateThCover(env, topic); } catch (e) { console.log("th cover:", e.message); }

 const blog = await publishBlogPost(env, {
  title: article.title,
  html: buildThHtml(article.body, image, topic),
  labels: [category],
  blog: "th"
 });

 await env.DB.prepare(
  "UPDATE th_posts SET title=?,url=?,status='published',error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?"
 ).bind(article.title, blog.url, row.id).run();

 await env.DB.prepare("UPDATE th_topics SET used_at=CURRENT_TIMESTAMP WHERE topic=?").bind(topic).run();

 await notify(env, "📰 مقال Tech-House اتنشر\n" + article.title + "\n" + blog.url).catch(() => {});

 return { title: article.title, url: blog.url, words: article.words };
}

/* الدورة: عند الساعات ١٠/١٤/١٨ بتوقيت القاهرة ننشئ سلوت لو مش موجود، وبننفّذ أي سلوت مستني */
async function runThSlots(env, scheduledTime) {
 try {
  await ensureThSchema(env);

  const slot = cairoSlot(new Date(scheduledTime));

  if (slot.minute === 0 && TH_HOURS.includes(slot.hour)) {
   const key = slot.key;
   const exists = await env.DB.prepare("SELECT id FROM th_posts WHERE slot_key=?").bind(key).first();
   if (!exists) {
    const t = await pickThTopic(env);
    if (t) {
     await env.DB.prepare(
      "INSERT OR IGNORE INTO th_posts (slot_key,topic,status) VALUES (?,?,'pending')"
     ).bind(key, t.topic).run();
     await env.DB.prepare("UPDATE th_topics SET used_at=CURRENT_TIMESTAMP WHERE id=?").bind(t.id).run();
    }
   }
  }

  const due = (await env.DB.prepare(
   "SELECT id,slot_key,topic,status,tries FROM th_posts WHERE status IN ('pending','failed') AND tries < ? ORDER BY id LIMIT 2"
  ).bind(TH_MAX_TRIES).all()).results || [];

  for (const row of due) {
   try {
    await publishThSlot(env, row);
   } catch (e) {
    const tries = Number(row.tries || 0) + 1;
    const msg = String(e.message || e).slice(0, 400);
    await env.DB.prepare(
     "UPDATE th_posts SET status=?, tries=?, error=?, updated_at=CURRENT_TIMESTAMP WHERE id=?"
    ).bind(tries >= TH_MAX_TRIES ? "failed_final" : "failed", tries, msg, row.id).run();

    if (tries >= TH_MAX_TRIES) {
     await notify(env, "❌ مقال Tech-House فشل " + tries + " مرات\n" + row.topic + "\n" + msg.slice(0, 250)).catch(() => {});
    }
   }
  }
 } catch (e) {
  console.log("th slots:", e.message);
 }
}

export { runThSlots, ensureThSchema, generateThArticle, generateThCover, publishThSlot, TH_TOPICS };
