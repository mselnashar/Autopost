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

/* واجهة الموقع */

const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0a1830">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Amiri:wght@400;700&family=Tajawal:wght@400;500;700&display=swap">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icon-192.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="أقوال">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<title>أقوال | إدارة المحتوى</title>
<style>
:root{--p:#14305a;--pd:#0a1830;--g:#c9a45c;--g3:#eedda3;--g7:#8f7233;--bg:#f7f4ec;--c:#fff;--t:#1a2233;--m:#6b7385;--b:#e4dfd0;--s:#f1ede1;--ok:#166534;--err:#b91c1c}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:var(--bg);color:var(--t);font:16px/1.65 Tajawal,"Segoe UI",Tahoma,Arial,sans-serif;padding-bottom:84px}
button,input,textarea,select{font:inherit;color:inherit}
button{cursor:pointer;border:0;border-radius:12px;padding:12px 16px;min-height:44px}
button:disabled{opacity:.45;cursor:default}
.wrap{max-width:640px;margin:auto;padding:0 16px}
.top{background:linear-gradient(135deg,#0a1830,#14305a);border-bottom:3px solid var(--g);color:#fff;padding:10px 0;padding-top:max(12px,env(safe-area-inset-top))}
.top .wrap{display:flex;justify-content:space-between;align-items:center;gap:10px}
.brand{font-family:Amiri,serif;font-size:26px;font-weight:700;color:var(--g3);display:flex;align-items:center;gap:10px}
.brand img{width:40px;height:40px;border-radius:50%;box-shadow:0 0 0 2px rgba(201,164,92,.7)}
.conn{font-size:12px;color:rgba(255,255,255,.85);display:flex;align-items:center;gap:6px}
.conn:before{content:"";width:8px;height:8px;border-radius:50%;background:var(--g)}
.top .out{background:rgba(255,255,255,.16);color:#fff;min-height:36px;padding:6px 12px;font-size:13px}
.top .side{display:flex;align-items:center;gap:10px}
body.locked{padding-bottom:0}
body.locked .top,body.locked .tabs,body.locked main{display:none}
#loginView{display:none}
body.locked #loginView{display:flex}
#loginView{position:fixed;inset:0;z-index:20;flex-direction:column;align-items:center;justify-content:center;gap:0;padding:24px;background:radial-gradient(900px 700px at 50% 25%,#1f4a7a 0%,#14305a 50%,#0a1830 100%);color:#fff;text-align:center}
#loginView .logo{width:120px;height:120px;border-radius:50%;box-shadow:0 0 0 4px rgba(201,164,92,.6),0 10px 30px rgba(0,0,0,.45);margin-bottom:18px}
#loginView h1{margin:0 0 6px;font-size:40px;font-family:Amiri,serif;color:var(--g3)}
#loginView p{margin:0 0 26px;opacity:.85;font-size:15px}
#loginView .box{width:100%;max-width:340px}
#loginView input{background:#fff;color:var(--t);text-align:center;padding:14px;border-radius:14px}
#loginView button{width:100%;margin-top:12px;background:var(--g);color:#0a1830;font-weight:700;min-height:50px;border-radius:14px}
#loginErr{min-height:24px;margin-top:12px;font-size:14px;color:#fecaca}
.tabs{position:fixed;bottom:0;left:0;right:0;z-index:5;background:var(--c);border-top:1px solid var(--b);padding-bottom:env(safe-area-inset-bottom)}
.tabs .wrap{display:flex;padding:0 4px}
.tabs button{flex:1;background:none;color:var(--m);padding:10px 2px 12px;font-size:12px;border-radius:0;position:relative}
.tabs button.active{color:var(--p);font-weight:700}
.tabs button.active:before{content:"";position:absolute;top:0;left:25%;right:25%;height:3px;border-radius:0 0 3px 3px;background:var(--g)}
.tab{display:none;padding:16px 0 24px}
.tab.active{display:block}
.card{background:var(--c);border:1px solid var(--b);border-top:3px solid var(--g);border-radius:12px;padding:18px;margin-bottom:14px}
.card h2{font-family:Amiri,serif;font-size:22px;font-weight:700;margin:0 0 6px;color:var(--p)}
.muted{font-size:13px;color:var(--m);margin:2px 0 12px;line-height:1.6}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.stat{background:var(--s);border-radius:12px;padding:12px 6px;text-align:center;font-size:12px;color:var(--m)}
.stat strong{display:block;font-size:26px;line-height:1.2;color:var(--t)}
label{display:block;font-size:13px;font-weight:600;color:var(--m);margin:14px 0 6px}
input,textarea,select{width:100%;padding:12px 14px;border:1px solid transparent;border-radius:12px;background:var(--s);outline:0}
input:focus,textarea:focus,select:focus{border-color:var(--p);background:#fff}
textarea{min-height:220px;line-height:1.9;resize:vertical}
.row{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.row button{flex:1 1 40%}
.primary{background:var(--p);color:#fff;font-weight:600;box-shadow:inset 0 -2px 0 var(--g)}
.secondary{background:var(--s);color:var(--t)}
.danger{background:#fef2f2;color:var(--err)}
.block{width:100%}
.status{padding:10px 14px;background:var(--s);border-radius:12px;margin:12px 0 0;font-size:14px;white-space:pre-wrap}
.status.ok{background:#f0fdf4;color:var(--ok)}
.status.err{background:#fef2f2;color:var(--err)}
.status:empty{display:none}
.hours{display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin:10px 0}
.hours button{background:var(--s);color:var(--m);padding:10px 0;font-size:13px}
.hours button.on{background:var(--p);color:#fff}
.hours button.blog{background:var(--g);color:#0a1830;font-weight:700}
.post{border-top:1px solid var(--b);padding:14px 0 4px;margin-top:14px}
.post:first-child{border-top:0;margin-top:0;padding-top:0}
.post img{width:100%;max-height:190px;object-fit:cover;border-radius:12px;margin:8px 0}
.post p{margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.switch{display:flex;align-items:center;gap:12px;margin-top:14px;font-size:15px;font-weight:500;color:var(--t)}
.switch a{color:var(--p);font-size:13px}
.switch input{width:22px;height:22px;accent-color:var(--p);flex:none}
details summary{cursor:pointer;color:var(--p);font-size:14px;font-weight:600;margin-top:14px;min-height:36px}
details.card summary{margin:0;color:var(--t);font-size:16px}
.log{font-size:13px;border-bottom:1px solid var(--b);padding:8px 0;white-space:pre-wrap}
#blogFrame{width:100%;height:320px;border:1px solid var(--b);border-radius:10px;background:#fff}
#storyCanvas{display:block;width:100%;max-width:280px;margin:12px auto;border-radius:12px;background:#0a1830}
.tbl{width:100%;border-collapse:collapse;font-size:14px;background:#fff}
.tbl th{background:var(--p);color:var(--g3);font-weight:700;text-align:right;padding:9px 10px;font-size:13px}
.tbl td{padding:9px 10px;border-bottom:1px solid var(--b);vertical-align:middle}
.tbl tr:nth-child(even) td{background:#faf8f2}
.tbl .nw{white-space:nowrap}
.tbl .st-success{color:var(--ok);font-weight:700}
.tbl .st-failed{color:var(--err);font-weight:700}
button.sm{min-height:34px;padding:4px 10px;font-size:13px;margin-inline-end:4px}
.cal{display:block;overflow-x:auto}
.acat{display:flex;justify-content:space-between;align-items:center;gap:8px;border-bottom:1px solid var(--b);padding:8px 0;font-size:14px}
.acat:last-child,.apost:last-child{border-bottom:0}
.apost{border-bottom:1px solid var(--b);padding:10px 0;font-size:14px}
.apost .at{white-space:pre-wrap;overflow-wrap:anywhere}
.apost .am{color:var(--m);font-size:12px;margin-top:4px}
.cal{display:grid;grid-template-columns:1fr;gap:8px}
.calday{background:var(--s);border-radius:12px;padding:10px 12px;font-size:13px}
.calday b{display:block;margin-bottom:4px}
.chip{display:inline-block;background:var(--s);color:var(--t);border-radius:8px;padding:2px 8px;margin:2px;font-size:12px}
.chip.sch{background:#f6ecd0;color:var(--g7)}
.chip.pub{background:#dcfce7;color:var(--ok)}
label.filebtn{display:flex;align-items:center;justify-content:center;min-height:48px;margin:0;background:var(--s);color:var(--t);font-size:15px;font-weight:600;border-radius:12px;cursor:pointer;border:1px dashed #d6d3d1}
.filein{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
.filein:focus-visible+*,.filebtn:focus-within{outline:2px solid var(--p)}
#imageTestPreview{display:none;width:100%;border-radius:12px;margin-top:10px}
</style>
</head>
<body class="locked">

<div id="loginView">
<img class="logo" src="/logo.png" alt="أقوال">
<h1>لوحة أقوال</h1>
<p>أدخل مفتاح الإدارة للمتابعة</p>
<form class="box" onsubmit="doLogin();return false">
<input id="admin" type="password" placeholder="مفتاح الإدارة" autocomplete="current-password">
<button type="submit" id="loginBtn">دخول</button>
<div id="loginErr"></div>
</form>
</div>

<header class="top"><div class="wrap">
<div class="brand"><img src="/logo.png" alt="">أقوال</div>
<div class="side"><div id="connection" class="conn">غير متصل</div><button class="out" type="button" onclick="doLogout()">خروج</button></div>
</div></header>

<nav class="tabs"><div class="wrap">
<button data-tab="home" class="active" onclick="showTab('home')">الرئيسية</button>
<button data-tab="create" onclick="showTab('create')">إنشاء</button>
<button data-tab="drafts" onclick="showTab('drafts')">المسودات</button>
<button data-tab="reels" onclick="showTab('reels')">فيديو</button>
<button data-tab="settings" onclick="showTab('settings')">الإعدادات</button>
</div></nav>

<main class="wrap">

<section id="tab-home" class="tab active">
<div class="card">
<div class="stats">
<div class="stat"><strong id="total">—</strong>المنشورات</div>
<div class="stat"><strong id="draftCount">—</strong>المسودات</div>
<div class="stat"><strong id="publishedCount">—</strong>المنشورة</div>
</div>
</div>

<div class="card">
<h2>النشر التلقائي</h2>
<div id="autoStatus" class="status">أدخل مفتاح الإدارة للبدء</div>
<p id="nextRun" class="muted"></p>
<button id="autoToggle" class="primary block" onclick="toggleAuto()">تفعيل النشر التلقائي</button>
<details><summary>آخر المحاولات</summary><div id="autoLogs">—</div></details>
</div>
<div class="card">
<h2>تقويم النشر</h2>
<p class="muted">الأيام السبعة القادمة.</p>
<div id="calGrid" class="cal"></div>
</div>
</section>

<section id="tab-create" class="tab">
<div class="card">
<h2>إنشاء بالذكاء الاصطناعي</h2>
<label>الموضوع</label>
<input id="topic" placeholder="مثال: ابن الهيثم">
<label>التصنيف</label>
<select id="category">
<option>تاريخ مصر</option><option>التاريخ العربي</option>
<option>التاريخ العالمي</option><option>شخصيات مؤثرة</option>
<option>الثقافة والعلوم</option><option>قصص إنسانية</option>
<option>ألغاز تاريخية</option>
</select>
<details><summary>خيارات إضافية</summary>
<label>الحجم</label>
<select id="length">
<option>100 إلى 150 كلمة</option>
<option>200 إلى 300 كلمة</option>
<option selected>400 إلى 600 كلمة</option>
<option>600 إلى 800 كلمة</option>
</select>
<label>تعليمات إضافية</label>
<input id="extra" placeholder="اختياري">
</details>
<button id="generateBtn" class="primary block" style="margin-top:14px" onclick="generate()">إنشاء المحتوى</button>
<div id="aiStatus" class="status"></div>
</div>

<div class="card">
<h2>المنشور</h2>
<textarea id="message" placeholder="اكتب أو أنشئ منشوراً..."></textarea>
<p id="wordCount" class="muted">0 كلمة</p>
<div class="row">
<button class="secondary" onclick="saveDraft()">حفظ مسودة</button>
<button class="primary" onclick="publishText()">نشر الآن</button>
<button class="secondary" onclick="copyText()">نسخ</button>
<button class="danger" onclick="clearEditor()">مسح</button>
</div>
<div id="publishStatus" class="status"></div>
</div>
</section>

<section id="tab-drafts" class="tab">
<div class="card">
<h2>المجدولة</h2>
<p class="muted">تُنشر تلقائياً في موعدها بتوقيت القاهرة.</p>
<div id="scheduledList">أدخل مفتاح الإدارة للبدء</div>
</div>


<div class="card">
<div style="display:flex;justify-content:space-between;align-items:center">
<h2>المسودات</h2>
<button class="secondary" onclick="loadDrafts()">تحديث</button>
</div>
<div id="drafts">أدخل مفتاح الإدارة ثم اضغط تحديث.</div>
</div>
</section>

<div hidden>
<section id="tab-blog" class="tab">
<div class="card">
<h2>مقال للمدونة</h2>
<p class="muted">يُنشأ مقال أصلي بصورة، تراجعه ثم تنشره على المدونة، ويمكن مشاركته على فيسبوك برابطه.</p>
<div id="blogConn" class="status"></div>
<label>الموضوع</label>
<input id="blogTopic" placeholder="مثال: نجيب محفوظ">
<label>التصنيف</label>
<select id="blogCategory">
<option>شخصيات مؤثرة</option><option>التاريخ العربي</option>
<option>تاريخ مصر</option><option>التاريخ العالمي</option>
<option>الثقافة والعلوم</option><option>ألغاز تاريخية</option>
<option>قصص إنسانية</option>
</select>
<button id="blogGenBtn" class="primary block" style="margin-top:12px" onclick="blogGenerate()">إنشاء المقال</button>
<div id="blogGenStatus" class="status"></div>
</div>

<div class="card">
<h2>المراجعة والنشر</h2>
<label>العنوان</label>
<input id="blogTitle">
<img id="blogImg" alt="" style="display:none;width:100%;max-height:220px;object-fit:cover;border-radius:10px;margin-top:10px">
<label>نص المقال (HTML)</label>
<textarea id="blogBody" oninput="blogPreview()" style="min-height:200px;direction:ltr;text-align:left;font-size:13px"></textarea>
<label>معاينة</label>
<iframe id="blogFrame" sandbox></iframe>
<div class="row">
<button class="secondary" onclick="blogPublish(false)">نشر على المدونة</button>
<button class="primary" onclick="blogPublish(true)">المدونة + فيسبوك</button>
</div>
<div id="blogPubStatus" class="status"></div>
</div>
</section>
</div>

<div hidden>
<section id="tab-stories" class="tab">
<div class="card">
<h2>قصة بصورة</h2>
<p class="muted">تبقى القصة 24 ساعة. تُرسم الصورة هنا ثم تُرفع كما تراها.</p>
<label>الموضوع</label>
<input id="storyTopic" placeholder="مثال: ابن الهيثم">
<button class="secondary block" style="margin-top:10px" onclick="storyFindImage()">ابحث عن صورة</button>
<label class="switch"><input type="checkbox" id="storyUseText" checked onchange="storyDraw()"> كتابة عنوان على الصورة</label>
<input id="storyTitle" placeholder="العنوان (اختياري)" oninput="storyDraw()">
<canvas id="storyCanvas" width="1080" height="1920"></canvas>
<button id="storyPublishBtn" class="primary block" onclick="storyPublish()" disabled>نشر القصة</button>
<div id="storyStatus" class="status"></div>
</div>

<div class="card">
<h2>قصص تلقائية</h2>
<label class="switch"><input type="checkbox" id="autoStory" onchange="saveAutoStory()"> نشر قصة مع كل منشور تلقائي</label>
<p class="muted">القصص لا تدعم نصاً مرافقاً، لذلك تُنشر تلقائياً فقط الصور التي لا تشترط ذكر المصدر (المجال العام). غير ذلك يُتخطى، ويظهر السبب في آخر المحاولات.</p>
</div>
</section>
</div>

<section id="tab-reels" class="tab">
<div class="card">
<h2>نشر ريلز</h2>
<p class="muted">فيديو رأسي 9:16، يفضّل mp4، بدقة 540p فأعلى. الحد الأقصى 60 ميغابايت.</p>
<label for="reelFile">ملف الفيديو</label>
<label for="reelFile" class="filebtn">اختر الفيديو</label>
<input id="reelFile" class="filein" type="file" accept="video/*" onchange="reelPick()">
<div id="reelInfo" class="muted"></div>
<label>الوصف (حتى 800 حرف)</label>
<textarea id="reelCaption" maxlength="800" style="min-height:110px" placeholder="وصف الريلز مع الوسوم"></textarea>
<button id="reelPublishBtn" class="primary block" style="margin-top:12px" onclick="reelPublish()" disabled>نشر الريلز</button>
<button id="reelPublishAllBtn" class="secondary block" style="margin-top:8px" onclick="reelPublishAll()" disabled>نشر على كل المنصات المفعّلة</button>
<div id="reelStatus" class="status"></div>
<div id="reelPlatforms"></div>
<button id="reelCheckBtn" class="secondary block" style="display:none;margin-top:8px" onclick="reelCheck()">فحص حالة المعالجة</button>
</div>
</section>

<div hidden>
<section id="tab-analytics" class="tab">
<div class="card">
<h2>أداء المنشورات</h2>
<p class="muted">تُجمع مقاييس فيسبوك (الوصول والتفاعل) كل ساعة لأحدث المنشورات، وتُحسّن التوليد واختيار المواضيع تلقائياً.</p>
<div class="stats">
<div class="stat"><strong id="anaMeasured">—</strong>منشورات مقاسة</div>
<div class="stat"><strong id="anaReach">—</strong>متوسط الوصول</div>
<div class="stat"><strong id="anaScore">—</strong>متوسط النقاط</div>
</div>
<div class="stats" style="margin-top:8px">
<div class="stat"><strong id="anaReactions">—</strong>إعجابات</div>
<div class="stat"><strong id="anaComments">—</strong>تعليقات</div>
<div class="stat"><strong id="anaShares">—</strong>مشاركات</div>
</div>
<button class="secondary block" style="margin-top:12px" onclick="refreshAnalytics()">تحديث المقاييس الآن</button>
<div id="anaStatus" class="status"></div>
</div>

<div class="card">
<h2>أداء التصنيفات</h2>
<p class="muted">النشر التلقائي يرجّح التصنيفات الأعلى تفاعلاً.</p>
<div id="anaCategories">أدخل مفتاح الإدارة للبدء</div>
</div>

<div class="card">
<h2>أحدث المنشورات المقاسة</h2>
<div id="anaPosts">—</div>
</div>
</section>
</div>

<section id="tab-settings" class="tab">
<div class="card">
<h2>مواعيد النشر التلقائي</h2>
<p class="muted">بتوقيت القاهرة. اضغط الساعة: مرة = منشور فيسبوك، مرتان (أخضر ✍) = منشور + مقال على المدونة، ثلاث = إلغاء.</p>
<div class="row" style="margin-top:0">
<button class="secondary" onclick="setPreset([8,13,19,22])">4 يومياً (الحالي)</button>
<button class="secondary" onclick="setPreset([8,14,20])">3 يومياً</button>
<button class="secondary" onclick="setPreset([12])">1 يومياً</button>
</div>
<div id="hoursGrid" class="hours"></div>
<p id="hoursSummary" class="muted"></p>
<button class="primary block" onclick="saveHours()">حفظ المواعيد</button>
<div id="hoursStatus" class="status"></div>
</div>


<div class="card">
<h2>النشر على منصات أخرى</h2>
<p class="muted">يُنشر مع كل منشور فيسبوك على المنصات المفعّلة.</p>
<label class="switch"><input type="checkbox" id="pfInstagram" onchange="togglePlatform('instagram')"> إنستغرام <span id="pfInstagramState" class="muted"></span></label>
<label class="switch"><input type="checkbox" id="pfTelegram" onchange="togglePlatform('telegram')"> قناة تيليجرام <span id="pfTelegramState" class="muted"></span></label>
<label class="switch"><input type="checkbox" id="pfX" onchange="togglePlatform('x')"> إكس (تويتر) <span id="pfXState" class="muted"></span></label>
<label class="switch"><input type="checkbox" id="pfYoutube" onchange="togglePlatform('youtube')"> يوتيوب (فيديو) <span id="pfYoutubeState" class="muted"></span> <a id="ytConnect" href="#" style="margin-inline-start:8px">ربط يوتيوب</a></label>
<label class="switch"><input type="checkbox" id="pfTiktok" onchange="togglePlatform('tiktok')"> تيك توك (فيديو) <span id="pfTiktokState" class="muted"></span> <a id="ttConnect" href="#" style="margin-inline-start:8px">ربط تيك توك</a></label>
<p class="muted">فيديوهات إكس المجانية محدودة بنحو ١٤٠ ثانية، وفيديوهات تيك توك تُنشر خاصة حتى اعتماد التطبيق. يوتيوب وتيك توك يحتاجان الربط بحسابك أولاً.</p>
<div id="pfStatus" class="status"></div>
</div>


<details class="card"><summary><b>إعدادات متقدمة</b> (المواضيع والتنبيهات والصور)</summary>
<div class="card">
<h2>المواضيع التلقائية</h2>
<p class="muted">مواضيعك تُستخدم أولاً، ثم القائمة المدمجة (<b id="builtinCount">0</b> موضوعاً).</p>
<label class="switch"><input type="checkbox" id="useBuiltin" onchange="saveBuiltin()"> استخدام القائمة المدمجة</label>
<label>التصنيف</label>
<select id="topicCategory">
<option>شخصيات مؤثرة</option><option>تاريخ مصر</option>
<option>التاريخ العربي</option><option>التاريخ العالمي</option>
<option>ألغاز واكتشافات</option><option>الثقافة والعلوم</option>
<option>الطبيعة والكون</option><option>الحضارات والعادات</option>
<option>قصص إنسانية</option><option>أحداث غيرت العالم</option>
<option>الاقتصاد والحياة</option>
</select>
<label>المواضيع (موضوع في كل سطر)</label>
<textarea id="topicsText" style="min-height:110px" placeholder="نجيب محفوظ وجائزة نوبل&#10;قصة بناء الهرم الأكبر"></textarea>
<button class="primary block" style="margin-top:10px" onclick="addTopics()">إضافة المواضيع</button>
<div id="topicsStatus" class="status"></div>
<div id="topicsList"></div>
</div>
<div class="card">
<h2>التنبيهات</h2>
<p class="muted">تصلك رسالة على تيليجرام عند فشل أي نشر تلقائي.</p>
<div id="notifyStatus" class="status"></div>
<button class="secondary block" style="margin-top:10px" onclick="testNotify()">إرسال تنبيه تجريبي</button>
</div>
<div class="card">
<h2>الصور</h2>
<label class="switch"><input type="checkbox" id="requireImage" onchange="saveRequireImage()"> عدم النشر بدون صورة</label>
<p class="muted" style="margin-top:14px">الصور الاحتياطية: <b id="fallbackCount">0</b> — تُستخدم عندما لا يجد البحث صورة مناسبة.</p>
<input id="fallbackUrl" placeholder="رابط صفحة ملف من commons.wikimedia.org">
<button class="secondary block" style="margin-top:8px" onclick="addFallback()">إضافة صورة احتياطية</button>
<div id="fallbackStatus" class="status"></div>
<details><summary>اختبار البحث عن صورة</summary>
<label>الموضوع</label>
<input id="imageTestTopic" value="ابن الهيثم وأثره في المنهج العلمي">
<button class="secondary block" style="margin-top:10px" onclick="testImage()">ابحث</button>
<div id="imageTestResult" class="status"></div>
<img id="imageTestPreview" alt="">
</details>
</div>
</details>
</section>

</main>
<!-- مثبّت على إصدار v1.2.0: عند تعديل app.js أنشئ وسم إصدار جديداً وحدّث الرابط هنا -->
<script src="https://cdn.jsdelivr.net/gh/mselnashar/Autopost@v1.6.0/app.js" defer></script>
<script>
document.body.classList.add("locked");
var KEY_STORE="aqwal_admin_key";
async function doLogin(){
 var input=document.getElementById("admin"),err=document.getElementById("loginErr"),btn=document.getElementById("loginBtn");
 if(!input.value.trim()){err.textContent="أدخل المفتاح";return}
 btn.disabled=true;err.textContent="";
 try{await refreshAll()}catch(e){}
 btn.disabled=false;
 if(document.getElementById("connection").textContent.indexOf("متصل:")===0){
  try{localStorage.setItem(KEY_STORE,input.value.trim())}catch(e){}
  document.body.classList.remove("locked");showTab("home");
 }else{
  try{localStorage.removeItem(KEY_STORE)}catch(e){}
  err.textContent="المفتاح غير صحيح، حاول مرة أخرى";
 }
}
function doLogout(){
 try{localStorage.removeItem(KEY_STORE)}catch(e){}
 document.getElementById("admin").value="";
 document.body.classList.add("locked");
}
addEventListener("DOMContentLoaded",function(){
 var k=null;try{k=localStorage.getItem(KEY_STORE)}catch(e){}
 if(k){document.getElementById("admin").value=k;doLogin()}
});
if("serviceWorker" in navigator){addEventListener("load",function(){navigator.serviceWorker.register("/sw.js").catch(function(){})})}
</script>

</body>
</html>`;

export { html };
