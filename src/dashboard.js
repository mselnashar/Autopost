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
.tabs{position:fixed;bottom:0;left:0;right:0;z-index:5;background:var(--c);border-top:1px solid var(--b);padding-bottom:env(safe-area-inset-bottom);box-shadow:0 -1px 8px rgba(0,0,0,.06)}
.tabs .wrap{display:flex;padding:0;gap:0}
.tabs button{flex:1 1 0;min-width:0;background:none;color:var(--m);padding:7px 0 8px;font-size:9.5px;line-height:1.15;border-radius:0;position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-height:60px;font-weight:600;-webkit-tap-highlight-color:transparent}
.tabs button svg{width:22px;height:22px;display:block;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.tabs button span{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tabs button.active{color:var(--p);font-weight:800}
.tabs button.active:before{content:"";position:absolute;top:0;left:22%;right:22%;height:3px;border-radius:0 0 3px 3px;background:var(--g)}
.tabs button.active svg{stroke-width:2.1}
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
html,body{overflow-x:hidden}
.wrap,.card{min-width:0}
.card{overflow-x:auto}
.tbl{table-layout:auto}
.tbl td{overflow-wrap:anywhere}
.tbl td.dt{width:1%;white-space:nowrap;font-size:13px}
.tbl .muted2{color:var(--m);font-size:12px}
.tbl td.act{width:1%;white-space:nowrap}
.tbl td.act button{display:block;width:100%;margin:0 0 6px;min-height:34px}
.tbl td.act button:last-child{margin-bottom:0}
#statsTable .tbl{font-size:12px;table-layout:fixed;width:100%}
#statsTable .tbl col.s-pf{width:28%}
#statsTable .tbl col.s-n{width:24%}
#statsTable .tbl th{font-size:10.5px;padding:7px 2px;text-align:center;white-space:nowrap}
#statsTable .tbl td{padding:7px 2px;text-align:center;border-bottom:1px solid var(--b);font-variant-numeric:tabular-nums;font-size:12px;white-space:nowrap;font-weight:600}
#statsTable .tbl td.s-pf{text-align:right;font-size:11.5px;color:var(--t);font-weight:700}
#statsTable .tbl td.na{color:var(--m);font-weight:400;font-size:10.5px}
#statsTable .tbl tr.grp td{background:var(--s);color:var(--p);font-weight:800;font-size:12px;text-align:right;padding:6px 8px;border-bottom:1px solid var(--b)}
#statsNotes{font-size:11px;color:var(--m);line-height:1.7;margin:8px 0 0;white-space:pre-line}
#statsTable .tbl tr.yt td.s-pf{color:var(--p)}
#ytTable,#fbTable,#igTable{overflow:visible}
#ytTable .tbl,#fbTable .tbl,#igTable .tbl{font-size:12px;table-layout:fixed;width:100%;line-height:1.45}
#ytTable .tbl col.c-time,#fbTable .tbl col.c-time,#igTable .tbl col.c-time{width:21%}
#ytTable .tbl col.c-state,#fbTable .tbl col.c-state,#igTable .tbl col.c-state{width:20%}
#ytTable .tbl col.c-num,#fbTable .tbl col.c-num,#igTable .tbl col.c-num{width:auto}
#ytTable .tbl th,#fbTable .tbl th,#igTable .tbl th{font-size:10px;padding:6px 2px;text-align:center;white-space:nowrap}
#ytTable .tbl td,#fbTable .tbl td,#igTable .tbl td{padding:5px 3px;overflow-wrap:break-word}
#ytTable .tbl tr.rec-main td,#fbTable .tbl tr.rec-main td,#igTable .tbl tr.rec-main td{padding:11px 6px 3px;border-bottom:0}
#ytTable .tbl tr.rec-main .chline,#fbTable .tbl tr.rec-main .chline,#igTable .tbl tr.rec-main .chline{display:block;margin:0 0 4px}
#ytTable .tbl tr.rec-main .ti,#fbTable .tbl tr.rec-main .ti,#igTable .tbl tr.rec-main .ti{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:normal;word-break:break-word;line-height:1.5;text-align:start;font-weight:700;font-size:13px;color:var(--p);text-decoration:none}
#ytTable .tbl tr.rec-main .ti.na,#fbTable .tbl tr.rec-main .ti.na,#igTable .tbl tr.rec-main .ti.na{color:var(--m);font-weight:600}
#ytTable .tbl tr.rec-meta td,#fbTable .tbl tr.rec-meta td,#igTable .tbl tr.rec-meta td{padding:2px 3px 11px}
#ytTable .tbl tr.rec-main .ch,#fbTable .tbl tr.rec-main .ch,#igTable .tbl tr.rec-main .ch{display:inline-block;font-size:10px;font-weight:700;color:var(--m);background:var(--s);border-radius:6px;padding:1px 6px;margin-inline-end:5px;vertical-align:2px;white-space:nowrap}
#ytTable .tbl tr.rec-main a,#fbTable .tbl tr.rec-main a,#igTable .tbl tr.rec-main a{font-weight:700;color:var(--p);text-decoration:none}
#ytTable .tbl tr.rec-meta td,#fbTable .tbl tr.rec-meta td,#igTable .tbl tr.rec-meta td{padding:0 3px 8px;text-align:center;font-size:11.5px;color:var(--t);border-bottom:1px solid var(--b)}
#ytTable .tbl tr.rec-meta td.tm,#fbTable .tbl tr.rec-meta td.tm,#igTable .tbl tr.rec-meta td.tm{font-variant-numeric:tabular-nums;white-space:nowrap}
#ytTable .tbl tr.rec-meta td.num,#fbTable .tbl tr.rec-meta td.num,#igTable .tbl tr.rec-meta td.num{font-weight:700;font-variant-numeric:tabular-nums}
#ytTable .tbl tr.rec-meta td.st,#fbTable .tbl tr.rec-meta td.st,#igTable .tbl tr.rec-meta td.st{font-weight:700}
#ytTable .tbl tr.day td,#fbTable .tbl tr.day td,#igTable .tbl tr.day td{background:var(--s);color:var(--p);font-weight:700;font-size:11.5px;padding:5px 6px;text-align:right}
.pubgrid{display:grid;gap:10px;margin-top:16px}
.pubgrid button{min-height:52px;font-size:16px;font-weight:700}
.kv td:first-child{color:var(--m);white-space:nowrap;width:1%}
.kv td.status{background:none;margin:0;border-radius:0;padding:9px 10px;font-size:14px;white-space:normal}
.kv td.status.ok{background:none;color:var(--ok);font-weight:700}
.kv td.status.err{background:none}
.acat{display:flex;justify-content:space-between;align-items:center;gap:8px;border-bottom:1px solid var(--b);padding:8px 0;font-size:14px}
.acat:last-child,.apost:last-child{border-bottom:0}
.apost{border-bottom:1px solid var(--b);padding:10px 0;font-size:14px}
.apost .at{white-space:pre-wrap;overflow-wrap:anywhere}
.apost .am{color:var(--m);font-size:12px;margin-top:4px}
.cal{display:grid;grid-template-columns:1fr;gap:8px}
.calday{background:var(--s);border-radius:12px;padding:10px 12px;font-size:13px}
.calday b{display:block;margin-bottom:4px}
.chip{display:inline-block;background:var(--s);color:var(--t);border-radius:8px;padding:2px 8px;margin:2px;font-size:12px}
.dayb{border:1px solid var(--b);border-radius:12px;margin-bottom:8px;overflow:hidden;background:#fff}
.dayh{width:100%;display:flex;justify-content:space-between;align-items:center;background:var(--s);color:var(--t);border:0;padding:10px 12px;font-weight:700;font-size:14px;font-family:inherit;cursor:pointer;text-align:right}
.dayh .arrow{transition:transform .15s;color:var(--m)}
.dayb.open .dayh .arrow{transform:rotate(90deg)}
.dayc{display:none}
.dayb.open .dayc{display:block}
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
<button data-tab="home" class="active" onclick="showTab('home')"><svg viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V21h13V9.5"/></svg><span>الرئيسية</span></button>
<button data-tab="scheduled" onclick="showTab('scheduled')"><svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/></svg><span>المجدولة</span></button>
<button data-tab="youtube" onclick="showTab('youtube')"><svg viewBox="0 0 24 24"><rect x="2.5" y="6" width="19" height="12.5" rx="3.5"/><path d="M10.3 9.6l4.6 2.6-4.6 2.6z"/></svg><span>يوتيوب</span></button>
<button data-tab="more" onclick="showTab('more')"><svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none"/></svg><span>المزيد</span></button>
</div></nav>

<main class="wrap">

<section id="tab-more" class="tab">
<div class="card">
<h2>المزيد</h2>
<p class="muted">باقي أقسام اللوحة.</p>
<div class="pubgrid">
<button class="secondary" onclick="showTab('facebook')">فيسبوك</button>
<button class="secondary" onclick="showTab('instagram')">إنستجرام</button>
<button class="secondary" onclick="showTab('drafts')">المسودات</button>
<button class="secondary" onclick="showTab('reels')">الفيديو</button>
<button class="secondary" onclick="showTab('stats')">إحصائيات</button>
<button class="secondary" onclick="showTab('settings')">الإعدادات</button>
</div>
</div>
</section>

<section id="tab-home" class="tab active">
<div class="card">
<h2>نشر الآن</h2>
<label>الموضوع</label>
<input id="topic" placeholder="مثال: ابن الهيثم">
<label>القسم</label>
<select id="category">
<option>تاريخ مصر</option><option>التاريخ العربي</option><option>التاريخ العالمي</option>
<option>شخصيات مؤثرة</option><option>الثقافة والعلوم</option><option>ألغاز تاريخية</option><option>قصص إنسانية</option>
</select>
<div class="pubgrid">
<button id="qpBoth" class="primary" onclick="quickPublish('both')">مقال ومنشور معاً</button>
<button id="qpBlog" class="secondary" onclick="quickPublish('blog')">مقال على المدونة</button>
<button id="qpPost" class="secondary" onclick="quickPublish('post')">منشور فيسبوك وإنستغرام</button>
</div>
<div id="qpStatus" class="status"></div>
</div>

<div class="card">
<h2>الحالة</h2>
<table class="tbl kv">
<tr><td>النشر التلقائي</td><td id="autoStatus">—</td></tr>
<tr><td>الموعد القادم</td><td id="nextRun">—</td></tr>
<tr><td>المنشورات</td><td><span id="total">—</span> منشور، <span id="publishedCount">—</span> منشورة، <span id="draftCount">—</span> مسودة</td></tr>
</table>
<button id="autoToggle" class="secondary block" style="margin-top:12px" onclick="toggleAuto()">إيقاف النشر التلقائي</button>
</div>

<div class="card">
<h2>آخر عمليات النشر</h2>
<div id="autoLogs">—</div>
</div>
</section>

<section id="tab-scheduled" class="tab">
<div class="card">
<h2>المنشورات المجدولة</h2>
<p class="muted">تُنشر تلقائياً في موعدها بتوقيت القاهرة.</p>
<div id="scheduledList">—</div>
</div>
</section>

<section id="tab-drafts" class="tab">
<div class="card">
<div style="display:flex;justify-content:space-between;align-items:center">
<h2>المسودات</h2>
<button class="secondary sm" onclick="loadDrafts()">تحديث</button>
</div>
<div id="drafts">—</div>
</div>
</section>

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


<section id="tab-youtube" class="tab">
<div class="card">
<h2>يوتيوب</h2>
<p class="muted">آخر ٣ أيام والـ٣ أيام الجاية على كل القنوات. الأرقام تُقرأ من يوتيوب وتتحدث تلقائياً كل ١٠ دقائق.</p>
<div class="stats">
<div class="stat"><strong id="ytVideos">—</strong>فيديو منشور</div>
<div class="stat"><strong id="ytViews">—</strong>مشاهدات</div>
<div class="stat"><strong id="ytLikes">—</strong>لايكات</div>
<div class="stat"><strong id="ytComments">—</strong>تعليقات</div>
</div>
<button class="secondary block" style="margin-top:12px" onclick="refreshYoutubeNow()">تحديث الأرقام الآن</button>
<div id="ytStatus" class="status"></div>
<p class="muted" id="ytUpdated">—</p>
</div>

<div class="card">
<h2>جدول الفيديوهات</h2>
<div id="ytTable">—</div>
</div>
</section>
<section id="tab-facebook" class="tab">
<div class="card">
<h2>فيسبوك</h2>
<p class="muted">آخر ٣ أيام والـ٣ الجايين على كل الصفحات الموصلة. التفاعل بيتقرأ من فيسبوك — اللي مش متاح بيتكتب «غير متاح».</p>
<div class="stats">
<div class="stat"><strong id="fbCount">—</strong>منشور</div>
<div class="stat"><strong id="fbLikes">—</strong>لايكات</div>
<div class="stat"><strong id="fbComments">—</strong>تعليقات</div>
<div class="stat"><strong id="fbShares">—</strong>شير</div>
</div>
<div id="fbStatus" class="status"></div>
<p class="muted" id="fbUpdated">—</p>
</div>
<div class="card">
<h2>جدول النشر</h2>
<div id="fbTable">—</div>
</div>
</section>
<section id="tab-instagram" class="tab">
<div class="card">
<h2>إنستجرام</h2>
<p class="muted">آخر ٣ أيام والـ٣ الجايين على حساب إنستجرام. الأرقام من إنستجرام — اللي مش متاح بيتكتب «غير متاح».</p>
<div class="stats">
<div class="stat"><strong id="igCount">—</strong>منشور</div>
<div class="stat"><strong id="igLikes">—</strong>لايكات</div>
<div class="stat"><strong id="igComments">—</strong>تعليقات</div>
</div>
<div id="igStatus" class="status"></div>
<p class="muted" id="igUpdated">—</p>
</div>
<div class="card">
<h2>جدول النشر</h2>
<div id="igTable">—</div>
</div>
</section>
<section id="tab-stats" class="tab">
<div class="card">
<h2>الإحصائيات</h2>
<p class="muted">أرقام كل قناة على المنصات المربوطة. تُحدَّث تلقائياً كل ربع ساعة.</p>
<div id="statsTable">—</div>
<p id="statsNotes"></p>
<div id="statsStatus" class="status"></div>
<p class="muted" id="statsUpdated">—</p>
</div>
</section>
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



</section>

<div hidden>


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


<div id="calGrid"></div><div id="topicsList"></div><span id="builtinCount"></span><span id="fallbackCount"></span><input type="checkbox" id="requireImage"><input type="checkbox" id="autoStory"><input type="checkbox" id="useBuiltin">
</div>
</main>
<!-- مثبّت على إصدار v1.2.0: عند تعديل app.js أنشئ وسم إصدار جديداً وحدّث الرابط هنا -->
<script src="https://cdn.jsdelivr.net/gh/mselnashar/Autopost@v2.1.1/app.js" defer></script>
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
