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
import { ensureAutoSchema } from "./db.js";
import { stripMd } from "./config.js";
import { callGemini, geminiText } from "./gemini.js";
import { topPerformers } from "./analytics.js";

/* ---------- توليد المحتوى عبر Gemini ---------- */

async function generateAutoContent(env, topic, category) {
 if (!env.GEMINI_API_KEY) {
  throw Error("GEMINI_API_KEY غير مضبوط");
 }

 /* عناوين آخر المنشورات لمنع التكرار */
 let recentTopics = "";

 try {
  await ensureAutoSchema(env.DB);

  const rows = (await env.DB.prepare(
   "SELECT content FROM posts WHERE status='published' ORDER BY id DESC LIMIT 20"
  ).all()).results || [];

  recentTopics = rows
   .map(r => String(r.content || "").split("\n").map(x => x.trim()).find(Boolean))
   .filter(Boolean)
   .map(t => "- " + t.slice(0, 90))
   .join("\n");
 } catch (e) {
  console.log("recentTopics:", e.message);
 }

 /* تغذية راجعة: أعلى المنشورات تفاعلاً بإحصاءات فيسبوك الفعلية */
 let topNotes = "";

 try {
  const tops = await topPerformers(env, 5);

  topNotes = tops
   .map(t => {
    const line = String(t.content || "").split("\n").map(x => x.trim()).find(Boolean) || "";
    return "- " + line.slice(0, 90) + " (نقاط " + Math.round(t.score) + "، وصول " + (t.reach || 0) + ")";
   })
   .filter(x => x.length > 4)
   .join("\n");
 } catch (e) {
  console.log("topPerformers:", e.message);
 }

 const prompt = `
أنت محرر محتوى ثقافي وتاريخي محترف تعمل لصالح صفحة
فيسبوك عربية اسمها "أقوال".

مهمتك كتابة منشور معلوماتي قصير يتمتع بقيمة معرفية
حقيقية، ويجعل القارئ يرغب في قراءة المنشور ومشاركته.

بيانات الموضوع:
التصنيف: ${category}
الموضوع: ${topic}

أولاً: البحث والتحقق
- اعتمد على معلومات تاريخية وعلمية موثوقة.
- إذا كانت إمكانية البحث متاحة، تحقق من المعلومة
  بالرجوع إلى مصادر موثوقة قبل الكتابة.
- لا تختلق أحداثاً أو شخصيات أو تواريخ أو أرقاماً.
- لا تنسب اقتباساً إلى شخصية دون التأكد منه.
- ميّز بين الحقيقة التاريخية والروايات المختلف عليها.
- إذا كانت المعلومة غير مؤكدة، لا تعرضها كحقيقة.
- لا تكرر معلومة شائعة ثبت عدم صحتها.

ثانياً: أسلوب الكتابة
- اكتب باللغة العربية الفصحى السهلة والواضحة.
- اجعل الأسلوب طبيعياً وسلساً وغير آلي.
- ابدأ بعنوان قصير يجذب الانتباه دون مبالغة.
- قدم معلومة محددة ومفيدة في كل منشور.
- اشرح الفكرة مباشرة دون مقدمات طويلة.
- استخدم التفاصيل التي تضيف قيمة فقط.
- اجعل النص مناسباً للقراءة على الهاتف.
- لا تستخدم أسلوب المحاضرات أو المقالات المدرسية.
- ابتعد عن التهويل والعناوين المضللة.
- لا تكرر نفس الفكرة بصياغات مختلفة.

ثالثاً: معايير جودة المحتوى
- طول المحتوى من 40 إلى 80 كلمة.
- عنوان واضح ومميز.
- فكرة رئيسية واحدة فقط.
- اذكر الأسماء والتواريخ عند الحاجة فقط.
- وضح لماذا تستحق المعلومة أن يعرفها القارئ.
- اجعل كل منشور مستقلاً ومختلفاً عن غيره.
- لا تخترع قصصاً إنسانية أو حوارات درامية.
- لا تضف نصائح أو آراء شخصية غير مطلوبة.

رابعاً: التفاعل
- استخدم الفضول المعرفي لجذب القارئ.
- لا تستخدم أسئلة سطحية أو مصطنعة.
- لا تطلب الإعجاب أو المشاركة.
- لا تستخدم عبارات مثل:
  "هل تعلم؟" و"لن تصدق!" و"معلومة صادمة!".

خامساً: التنسيق النهائي
- ابدأ بعنوان جذاب.
- اترك سطراً فارغاً بعد العنوان.
- اكتب المحتوى في فقرة أو فقرتين قصيرتين.
- اختم بوسمين مناسبين بحد أقصى.
- لا تضف مصادر أو شروحات خارج المنشور.
- لا تكتب اسم الصفحة داخل المنشور.
- لا تستخدم Markdown أو علامات تنسيق برمجية.

سادساً: منع التكرار
الموضوعات والمنشورات السابقة:
${recentTopics || "لا توجد بيانات سابقة"}

لا تعِد إنتاج فكرة سبق نشرها حتى لو تغير العنوان.

سابعاً: التعلم من تفاعل الجمهور
المنشورات الأعلى تفاعلاً بإحصاءات حقيقية:
${topNotes || "لا توجد بيانات أداء بعد"}

حاكِ أسلوبها في العنونة والإيقاع والطول دون تكرار موضوعاتها.

النتيجة المطلوبة:
منشور عربي احترافي، دقيق، مختصر، ومفيد،
يليق بصفحة ثقافية تسعى لبناء جمهور يثق في محتواها.

أخرج المنشور النهائي فقط.
`;

 const d = await callGemini(env, {
  systemInstruction: {
   parts: [{
    text: "أنت محرر معلوماتي دقيق. الأولوية لصحة المعلومة واختصارها."
   }]
  },
  contents: [{ role: "user", parts: [{ text: prompt }] }],
  generationConfig: {
   temperature: 0.35,
   maxOutputTokens: 1200
  }
 });

 const result = (d.candidates?.[0]?.content?.parts || [])
  .map(x => x.text || "")
  .join("")
  .trim();

 if (!result) throw Error("Gemini لم يرجع محتوى");

 return stripMd(result);
}


/* تنظيف HTML المقال: وسوم مسموحة فقط وبلا أي سمات */
const BLOG_TAGS = new Set(["h2", "h3", "p", "ul", "ol", "li", "strong", "em", "blockquote", "br"]);

function cleanArticleHtml(html) {
 return String(html || "")
  .replace(/```(?:html)?/gi, "")
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1>/gi, "")
  .replace(/<(\/?)h1\b[^>]*>/gi, "<$1h2>")
  .replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (m, tag) => {
   const t = tag.toLowerCase();
   if (!BLOG_TAGS.has(t)) return "";
   return t === "br" ? "<br>" : (m.startsWith("</") ? `</${t}>` : `<${t}>`);
  })
  .trim();
}

async function generateArticle(env, topic, category, source = "") {
 const prompt = (source ? `معلومات أساسية من نص قديم للمدونة (اعتمد عليها كأساس للوقائع ولا تضف تفاصيل محددة غير مؤكدة؛ تجاهل أي أقوال منسوبة منها وأي أسلوب ترويجي):\n"""${String(source).slice(0, 3500)}"""\n\n` : "") + `اكتب مقالاً معلوماتياً أصيلاً لمدونة أقوال عن: ${topic}.
التصنيف: ${category}.

الشروط:
- مقال مفصّل وموسّع جداً: لا يقل عن 1800 كلمة ولا يزيد عن 2500 كلمة بعربية فصيحة سهلة، بتفاصيل وسياق وأمثلة وتسلسل زمني حيث يناسب.
- السطر الأول: TITLE: ثم عنوان جذاب وصادق (حتى 70 حرفاً).
- بعده مباشرة جسم المقال بصيغة HTML فقط باستخدام الوسوم h2 وp وul وli وstrong وblockquote، دون html أو body أو h1 أو أي سمات أو أنماط.
- مقدمة، ثم 6 إلى 9 أقسام بعناوين h2 (كل قسم عدة فقرات)، ثم خلاصة. لا تختصر ولا تكتفِ بنقاط مختصرة.
- الدقة أولاً: لا تختلق أرقاماً أو تواريخ أو أسماء أو اقتباسات أو مصادر. إن لم تكن متأكداً من معلومة فاحذفها أو اذكر أنها محل خلاف.
- لا تنسب أقوالاً حرفية لأشخاص إلا إذا كانت موثقة ومشهورة جداً، وتجنب قوائم الاقتباسات.
- حياد ونبرة هادئة في الموضوعات السياسية والدينية الحساسة، ولا تمجّد العنف أو الكراهية ولا تهاجم جماعة بسبب انتمائها.
- لا تضع روابط ولا قسم مراجع.
- أخرج المقال فقط.`;

 const text = await geminiText(
  env,
  "أنت كاتب محتوى تاريخي وثقافي دقيق. الأولوية لصحة المعلومة وحيادها.",
  prompt, 16000, 0.4
 );

 const m = text.match(/^\s*TITLE:\s*(.+)$/mi);
 const title = (m?.[1] || topic).replace(/<[^>]*>/g, "").trim().slice(0, 120);
 const body = cleanArticleHtml(m ? text.replace(m[0], "") : text);

 if (body.replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean).length < 1000) {
  throw Error("المقال المولّد قصير جداً، أعد المحاولة");
 }

 const proof = await proofreadArticleHead(env, topic, title, body);

 return { title: stripMd(proof.title), body: proof.body, proofread: proof.changed };
}

/* مراجعة لغوية آلية للعنوان وأول فقرة قبل النشر: تصحح الإملاء والأخطاء المطبعية فقط، وأي رد غير منطقي يُهمل ويبقى الأصل */
async function proofreadArticleHead(env, topic, title, body) {
 try {
  const m = body.match(/<p>([\s\S]*?)<\/p>/i);
  const lead = m ? m[1] : "";
  const leadPlain = !/[<>]/.test(lead);

  const out = await geminiText(
   env,
   "أنت مدقق لغوي عربي محترف. تصحح الأخطاء الإملائية والمطبعية والنحوية الواضحة فقط ولا تغيّر المعنى ولا تضيف معلومات.",
   `الموضوع: ${topic}\nTITLE: ${title}\nLEAD: ${leadPlain ? lead : ""}\n\n` +
   `أعد السطرين بعد التصحيح بنفس الصيغة تمامًا (TITLE: ثم LEAD:) دون أي شرح. ` +
   `إذا كان العنوان لا يتعلق بالموضوع أو فيه كلمة غير مفهومة فأصلحه بأقرب صياغة سليمة. لا تضف علامات HTML.`,
   800, 0.1
  );

  const t = (out.match(/^\s*TITLE:\s*(.+)$/mi)?.[1] || "").replace(/<[^>]*>/g, "").trim();
  const l = (out.match(/^\s*LEAD:\s*([\s\S]+)$/mi)?.[1] || "").replace(/<[^>]*>/g, "").trim();
  const ok = (a, b) => a && b && a.length >= b.length * 0.7 && a.length <= b.length * 1.3;
  let newTitle = title, newBody = body, changed = false;

  if (t && ok(t, title) && t.length <= 120 && t !== title) { newTitle = t; changed = true; }

  if (leadPlain && l && ok(l, lead) && l !== lead && m) {
   newBody = body.replace(m[0], "<p>" + l + "</p>");
   changed = true;
  }

  return { title: newTitle, body: newBody, changed };
 } catch (e) {
  console.log("proofread:", e.message);
  return { title, body, changed: false };
 }
}

export { generateAutoContent, cleanArticleHtml, generateArticle };
