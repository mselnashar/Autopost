/* صفحات الشروط والخصوصية — عامة بدون مفتاح إدارة (تطلبها منصات المطورين مثل تيك توك) */

function page(title, bodyHtml) {
 return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Aqwal Bot</title>
<style>
 body { font-family: system-ui, sans-serif; max-width: 720px; margin: 40px auto; padding: 0 16px; line-height: 1.7; color: #222; }
 h1 { font-size: 1.6rem; }
 h2 { font-size: 1.15rem; margin-top: 1.6em; }
 p, li { font-size: 0.98rem; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

const CONTACT = "mselnashar@gmail.com";
const PRIVACY_CONTACT = "techhouseeditor@gmail.com";

export const TERMS_HTML = page("Terms of Service", `
<h1>Terms of Service</h1>
<p><strong>Effective date:</strong> December 1, 2026</p>
<p>Aqwal Bot ("the Service") is a personal automation tool operated by an individual ("the Operator"). It publishes content created or approved by the Operator to the Operator's own social media accounts (including Facebook, Instagram, YouTube, TikTok, and X) through their official APIs.</p>
<h2>1. Use of the Service</h2>
<p>The Service is operated for the Operator's own accounts. Access to the publishing dashboard is restricted to the Operator. By connecting a social media account, you confirm that you are the Operator or are authorized by the Operator to do so.</p>
<h2>2. Connected Accounts</h2>
<p>When you connect a social account, you grant the Service permission to publish content to that account on your behalf, within the scopes you approve during the authorization flow. You can revoke this access at any time from the connected platform's settings or by contacting the Operator.</p>
<h2>3. Content Responsibility</h2>
<p>All content published through the Service is the responsibility of the account owner. The Service does not create contractual obligations with any social platform and is not affiliated with Facebook, Instagram, YouTube, TikTok, or X.</p>
<h2>4. Availability</h2>
<p>The Service is provided "as is" without warranties of any kind. It may be modified, suspended, or discontinued at any time without notice.</p>
<h2>5. Contact</h2>
<p>Questions about these terms: <a href="mailto:${CONTACT}">${CONTACT}</a></p>
`);

function bilingualPage(title, bodyHtml) {
 return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
 body { font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 18px; line-height: 1.85; color: #1c1c1c; }
 h1 { font-size: 1.65rem; margin-bottom: 0.2em; }
 h2 { font-size: 1.15rem; margin-top: 1.7em; }
 p, li { font-size: 1rem; }
 .updated { color: #666; font-size: 0.92rem; margin-top: 0; }
 .en { direction: ltr; text-align: left; margin-top: 3em; border-top: 1px solid #ddd; padding-top: 2em; }
 ul { padding-inline-start: 1.3em; }
 a { color: #0b5cad; }
 code { background: #f3f3f3; padding: 0.1em 0.3em; border-radius: 4px; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

export const PRIVACY_HTML = bilingualPage("Privacy Policy / سياسة الخصوصية — Autoposter", `
<h1>سياسة الخصوصية — Autoposter</h1>
<p class="updated">آخر تحديث: ١٥ ديسمبر ٢٠٢٦</p>

<p>تطبيق <strong>Autoposter</strong> أداة نشر شخصية، بيستخدمها صاحب الحساب بس، وبينشر على الصفحات اللي بيديرها هو نفسه: صفحة <strong>Tech house</strong> وصفحة <strong>حدث في مثل هذا اليوم</strong>. مفيش مستخدمين تانيين على التطبيق، ومفيش حسابات بتتسجل فيه.</p>

<h2>١) الصلاحيات اللي التطبيق بيطلبها</h2>
<ul>
<li><strong>صلاحية النشر على الصفحات:</strong> عشان ينشر المنشورات والفيديوهات على صفحات صاحب الحساب.</li>
<li><strong>قراءة أرقام فيديوهات يوتيوب العامة:</strong> عدد المشاهدات واللايكات والتعليقات، لعرضها في لوحة التحكم بس.</li>
</ul>

<h2>٢) البيانات اللي بتتخزن</h2>
<ul>
<li>توكنات التفويض (Access/Refresh tokens) الخاصة بالحسابات الموصولة.</li>
<li>نصوص المنشورات والوسائط اللي في الطابور للنشر.</li>
<li>سجلات تشغيل: وقت كل عملية نشر وحالتها.</li>
<li>أرقام إحصاءات يوتيوب العامة (مشاهدات، لايكات، تعليقات) اللي بتتعرض في لوحة التحكم.</li>
</ul>
<p>كل البيانات دي بتتخزن في قاعدة بيانات <strong>D1</strong> الخاصة بالتطبيق على Cloudflare. مفاتيح الدخول والتوكنات بتتخزن كأسرار مشفّرة على Cloudflare ومش متاحة للعامة.</p>

<h2>٣) مفيش بيع ولا مشاركة</h2>
<p>التطبيق <strong>مش بيبيع ولا بيشارك البيانات مع أي طرف تالت</strong>، ومفيش إعلانات ولا تتبّع ولا تحليل سلوك، ومفيش أي بيانات بتتجمع عن زوار الصفحات أو عن مستخدمي أي منصة.</p>
<p>الحاجة الوحيدة: لما بننشر منشور، المحتوى بيتبعت للمنصة اللي بتنشر عليها (ميتا ويوتيوب) عن طريق الـAPIs الرسمية بتاعتها — وده جزء من عملية النشر نفسها اللي صاحب الحساب طالبها. المحتوى المنشور على المنصات دي بيخضع لسياسات الخصوصية بتاعتها.</p>

<h2>٤) حذف البيانات</h2>
<p>صاحب الحساب يقدر يطلب حذف أي بيانات في أي وقت، ويقدر كمان يفصل الحساب من إعدادات المنصة في أي وقت. لطلب الحذف: <a href="mailto:${PRIVACY_CONTACT}">${PRIVACY_CONTACT}</a></p>

<h2>٥) التواصل</h2>
<p>أي سؤال عن الخصوصية أو طلب حذف بيانات: <a href="mailto:${PRIVACY_CONTACT}">${PRIVACY_CONTACT}</a></p>

<div class="en">
<h1>Privacy Policy — Autoposter</h1>
<p class="updated">Last updated: December 15, 2026</p>

<p><strong>Autoposter</strong> is a personal publishing tool used only by its owner, to post to pages the owner operates: <strong>Tech house</strong> and <strong>حدث في مثل هذا اليوم</strong> ("Today in History"). There are no other users and no sign-ups.</p>

<h2>1. Permissions the app requests</h2>
<ul>
<li><strong>Publish permission on Pages:</strong> to publish posts and videos to the owner's own Pages.</li>
<li><strong>Read public YouTube video statistics:</strong> views, likes and comments, shown in the owner's dashboard only.</li>
</ul>

<h2>2. What data is stored</h2>
<ul>
<li>OAuth access and refresh tokens for the connected accounts.</li>
<li>Post text and media queued for publishing.</li>
<li>Operational logs: timestamp and status of each publish operation.</li>
<li>Public YouTube statistics (views, likes, comments) displayed in the dashboard.</li>
</ul>
<p>This data is stored in the app's own <strong>D1</strong> database on Cloudflare. Credentials and tokens are stored as encrypted secrets on Cloudflare and are never publicly accessible.</p>

<h2>3. No selling, no sharing</h2>
<p>The app <strong>does not sell or share data with any third party</strong>. There is no advertising, no tracking and no profiling, and no data is collected about visitors of the Pages or about users of any platform.</p>
<p>The only outbound flow is the content itself, sent to the platform being published to (Meta and YouTube) through their official APIs as part of the publishing operation the owner requested. Published content is governed by those platforms' own privacy policies.</p>

<h2>4. Data deletion</h2>
<p>The owner can request deletion of any stored data at any time, and can revoke access from the platform's own settings at any time. Deletion requests: <a href="mailto:${PRIVACY_CONTACT}">${PRIVACY_CONTACT}</a></p>

<h2>5. Contact</h2>
<p>Privacy questions or deletion requests: <a href="mailto:${PRIVACY_CONTACT}">${PRIVACY_CONTACT}</a></p>
</div>
`);

