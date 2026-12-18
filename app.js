"use strict";

(() => {
  const $ = id => document.getElementById(id);
  let hours = [];
  let blogHours = [];

  /* ---------- أدوات عامة ---------- */

  function showStatus(id, message, type = "") {
    const el = $(id);
    if (!el) return;
    el.textContent = message;
    el.className = "status " + type;
  }

  async function api(path, method = "GET", body = null) {
    const key = $("admin")?.value.trim();
    if (!key) throw new Error("أدخل مفتاح الإدارة");

    const response = await fetch(path, {
      method,
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json"
      },
      body: body ? JSON.stringify(body) : undefined
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "حدث خطأ في الاتصال");
    }

    return data;
  }

  function makeButton(label, style, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = style;
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }

  /* أقسام جوّه «المزيد» — الفوتر فيه ٤ تابات بس */
  const MORE_TABS = ["facebook", "instagram", "drafts", "reels", "stats", "settings", "blog", "stories", "analytics"];

  function showTab(name) {
    document.querySelectorAll(".tab").forEach(t => {
      t.classList.toggle("active", t.id === "tab-" + name);
    });
    document.querySelectorAll(".tabs button").forEach(b => {
      const tab = b.dataset.tab;
      b.classList.toggle("active", tab === name || (tab === "more" && MORE_TABS.includes(name)));
    });
    if (name === "youtube") loadYoutube();
    if (name === "facebook") loadFacebook();
    if (name === "instagram") loadInstagram();
    if (name === "stats") loadStats();
    window.scrollTo({ top: 0 });
  }

  /* ---------- يوتيوب ---------- */

  const YT_STATUS = { scheduled: "مجدول", published: "اتنشر", late: "متأخر" };

  /* عناوين فيها شرطات سفلية (إنجليزي) تتعرض بمسافات */
  function cleanTitle(t) {
    return String(t || "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
  }

  function titleNode(text, href) {
    const el = document.createElement(href ? "a" : "span");
    el.className = "ti";
    el.dir = "auto";
    if (href) {
      el.href = href;
      el.target = "_blank";
      el.rel = "noopener";
    }
    el.textContent = cleanTitle(text);
    return el;
  }

  function channelLine(name) {
    const wrap = document.createElement("div");
    wrap.className = "chline";
    const ch = document.createElement("span");
    ch.className = "ch";
    ch.textContent = name;
    wrap.appendChild(ch);
    return wrap;
  }

  function ytWhen(value) {
    const d = new Date(value);
    if (isNaN(d)) return "—";
    const p = n => String(n).padStart(2, "0");
    const cairo = new Date(d.getTime() + 2 * 3600 * 1000);
    const now = new Date(Date.now() + 2 * 3600 * 1000);
    const sameDay = cairo.getUTCFullYear() === now.getUTCFullYear() && cairo.getUTCMonth() === now.getUTCMonth() && cairo.getUTCDate() === now.getUTCDate();
    const h = cairo.getUTCHours(), mi = cairo.getUTCMinutes();
    const label = (h === 0 ? "12" : h > 12 ? String(h - 12) : String(h)) + ":" + p(mi) + (h < 12 ? " ص" : " م");
    if (sameDay) return "اليوم " + label;
    return p(cairo.getUTCDate()) + "/" + p(cairo.getUTCMonth() + 1) + " " + label;
  }

  function ytTime(value) {
    const d = new Date(value);
    if (isNaN(d)) return "—";
    const c = new Date(d.getTime() + 2 * 3600 * 1000);
    const p = n => String(n).padStart(2, "0");
    const h = c.getUTCHours(), mi = c.getUTCMinutes();
    return (h === 0 ? "12" : h > 12 ? String(h - 12) : String(h)) + ":" + p(mi) + (h < 12 ? " ص" : " م");
  }

  function ytDayKey(value) {
    const d = new Date(value);
    if (isNaN(d)) return "";
    const c = new Date(d.getTime() + 2 * 3600 * 1000);
    return c.getUTCFullYear() + "-" + c.getUTCMonth() + "-" + c.getUTCDate();
  }

  function ytDayLabel(value) {
    const d = new Date(value);
    if (isNaN(d)) return "";
    const c = new Date(d.getTime() + 2 * 3600 * 1000);
    const now = new Date(Date.now() + 2 * 3600 * 1000);
    const p = n => String(n).padStart(2, "0");
    const day = c.getUTCDate() + "/" + p(c.getUTCMonth() + 1);
    const diff = Math.round((Date.UTC(c.getUTCFullYear(), c.getUTCMonth(), c.getUTCDate()) - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) / 86400000);
    if (diff === 0) return "اليوم — " + day;
    if (diff === 1) return "بكرة — " + day;
    if (diff === -1) return "أمس — " + day;
    const names = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
    return names[c.getUTCDay()] + " — " + day;
  }

  function renderYoutube(data) {
    const box = $("ytTable");
    if (!box) return;
    const rows = data.rows || [];

    $("ytVideos").textContent = fmtNum(data.totals?.videos || 0);
    $("ytViews").textContent = fmtNum(data.totals?.views || 0);
    $("ytLikes").textContent = fmtNum(data.totals?.likes || 0);
    $("ytComments").textContent = fmtNum(data.totals?.comments || 0);

    const upd = $("ytUpdated");
    if (upd) upd.textContent = data.lastRefresh ? "آخر تحديث للأرقام: " + ytWhen(data.lastRefresh) : "الأرقام لم تُحدَّث بعد — اضغط تحديث.";

    if (!rows.length) {
      box.textContent = "لا توجد فيديوهات في النافذة الحالية.";
      return;
    }

    const table = document.createElement("table");
    table.className = "tbl";
    const cg = document.createElement("colgroup");
    [["c-time"], ["c-state"], ["c-num"], ["c-num"], ["c-num"]].forEach(([c]) => {
      const col = document.createElement("col");
      col.className = c;
      cg.appendChild(col);
    });
    table.appendChild(cg);

    const thead = document.createElement("thead");
    const head = document.createElement("tr");
    ["الموعد", "الحالة", "مشاهدات", "لايكات", "تعليقات"].forEach(h => {
      const th = document.createElement("th");
      th.textContent = h;
      head.appendChild(th);
    });
    thead.appendChild(head);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    let lastDay = "";
    rows.forEach(r => {
      const dayKey = ytDayKey(r.slotAt);
      if (dayKey && dayKey !== lastDay) {
        lastDay = dayKey;
        const dayRow = document.createElement("tr");
        dayRow.className = "day";
        const dayCell = document.createElement("td");
        dayCell.colSpan = 5;
        dayCell.textContent = ytDayLabel(r.slotAt);
        dayRow.appendChild(dayCell);
        tbody.appendChild(dayRow);
      }

      /* سطر أول: القناة والعنوان */
      const main = document.createElement("tr");
      main.className = "rec-main";
      const titleCell = document.createElement("td");
      titleCell.colSpan = 5;
      titleCell.appendChild(channelLine(r.channelName));
      if (r.videoId) {
        titleCell.appendChild(titleNode(r.title || r.videoId,
          "https://www.youtube.com/watch?v=" + encodeURIComponent(r.videoId)));
      } else if (r.title) {
        titleCell.appendChild(titleNode(r.title));
      } else if (r.status === "scheduled") {
        const soon = document.createElement("span");
        soon.className = "na ti";
        soon.textContent = "العنوان لسه مش محدد";
        titleCell.appendChild(soon);
      } else {
        titleCell.appendChild(document.createTextNode("—"));
      }
      main.appendChild(titleCell);
      tbody.appendChild(main);

      /* سطر تاني: الموعد والحالة والأرقام — كلها ظاهرة على عرض الموبايل */
      const meta = document.createElement("tr");
      meta.className = "rec-meta";
      const tm = document.createElement("td");
      tm.className = "tm";
      tm.textContent = ytTime(r.slotAt);
      meta.appendChild(tm);

      const st = document.createElement("td");
      st.className = "st";
      st.textContent = YT_STATUS[r.status] || r.status;
      if (r.status === "published") st.classList.add("st-success");
      if (r.status === "late") st.classList.add("st-failed");
      meta.appendChild(st);

      [r.views, r.likes, r.comments].forEach(v => {
        const td = document.createElement("td");
        td.className = "num";
        td.textContent = v === null || v === undefined ? "—" : fmtNum(v);
        meta.appendChild(td);
      });
      tbody.appendChild(meta);
    });
    table.appendChild(tbody);

    box.textContent = "";
    box.appendChild(table);
  }

  async function loadYoutube() {
    const box = $("ytTable");
    if (!box) return;
    if (!box.querySelector("table")) box.textContent = "جارٍ التحميل…";
    try {
      renderYoutube(await api("/api/yt/table"));
    } catch (error) {
      box.textContent = "تعذر تحميل الجدول: " + error.message;
    }
  }

  /* ---------- فيسبوك وإنستجرام ---------- */

  const SOCIAL_STATUS = { published: "اتنشر", scheduled: "مجدول", failed: "فشل" };

  function socialNum(v) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "غير متاح";
    return fmtNum(Number(v));
  }

  function renderSocialTable(box, rows, cfg) {
    if (!box) return;
    if (!rows.length) {
      box.textContent = "لا يوجد شيء في النافذة الحالية.";
      return;
    }

    const table = document.createElement("table");
    table.className = "tbl";
    const span = 2 + cfg.nums.length;

    const cg = document.createElement("colgroup");
    [["c-time"], ["c-state"]].concat(cfg.nums.map(() => ["c-num"])).forEach(([c]) => {
      const col = document.createElement("col");
      col.className = c;
      cg.appendChild(col);
    });
    table.appendChild(cg);

    const thead = document.createElement("thead");
    const head = document.createElement("tr");
    ["الموعد", "الحالة"].concat(cfg.nums.map(n => n[1])).forEach(h => {
      const th = document.createElement("th");
      th.textContent = h;
      head.appendChild(th);
    });
    thead.appendChild(head);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    let lastDay = "";
    rows.forEach(r => {
      const dayKey = ytDayKey(r.at);
      if (dayKey && dayKey !== lastDay) {
        lastDay = dayKey;
        const dayRow = document.createElement("tr");
        dayRow.className = "day";
        const dayCell = document.createElement("td");
        dayCell.colSpan = span;
        dayCell.textContent = ytDayLabel(r.at);
        dayRow.appendChild(dayCell);
        tbody.appendChild(dayRow);
      }

      const main = document.createElement("tr");
      main.className = "rec-main";
      const titleCell = document.createElement("td");
      titleCell.colSpan = span;
      titleCell.appendChild(channelLine(r.pageName));
      titleCell.appendChild(titleNode(r.title || "بدون عنوان", r.link || ""));
      if (r.note) {
        const note = document.createElement("div");
        note.className = "na";
        note.style.fontSize = "10.5px";
        note.textContent = r.note;
        titleCell.appendChild(note);
      }
      main.appendChild(titleCell);
      tbody.appendChild(main);

      const meta = document.createElement("tr");
      meta.className = "rec-meta";
      const tm = document.createElement("td");
      tm.className = "tm";
      tm.textContent = ytTime(r.at);
      meta.appendChild(tm);

      const st = document.createElement("td");
      st.className = "st";
      st.textContent = SOCIAL_STATUS[r.status] || r.status || "—";
      if (r.status === "published") st.classList.add("st-success");
      if (r.status === "failed") st.classList.add("st-failed");
      meta.appendChild(st);

      cfg.nums.forEach(([key]) => {
        const td = document.createElement("td");
        td.className = "num";
        const shown = socialNum(r[key]);
        td.textContent = shown;
        if (shown === "غير متاح") td.classList.add("na");
        meta.appendChild(td);
      });
      tbody.appendChild(meta);
    });
    table.appendChild(tbody);

    box.textContent = "";
    box.appendChild(table);
  }

  function socialCard(prefix, data) {
    const t = data.totals || {};
    const set = (id, v) => {
      const el = $(id);
      if (el) el.textContent = v === null || v === undefined ? "غير متاح" : fmtNum(v);
    };
    set(prefix + "Count", t.posts);
    set(prefix + "Likes", t.likes);
    set(prefix + "Comments", t.comments);
    if ($(prefix + "Shares")) set(prefix + "Shares", t.shares);
    const upd = $(prefix + "Updated");
    if (upd) upd.textContent = data.updated || "";
  }

  async function loadFacebook() {
    const box = $("fbTable");
    if (!box) return;
    if (!box.querySelector("table")) box.textContent = "جارٍ التحميل…";
    try {
      const data = await api("/api/social/table");
      socialCard("fb", { ...data.facebook, updated: data.updated ? "آخر تحديث: " + ytWhen(data.updated) : "" });
      renderSocialTable(box, data.facebook.rows || [], {
        nums: [["likes", "لايكات"], ["comments", "تعليقات"], ["shares", "شير"]]
      });
    } catch (error) {
      box.textContent = "تعذر تحميل الجدول: " + error.message;
    }
  }

  async function loadInstagram() {
    const box = $("igTable");
    if (!box) return;
    if (!box.querySelector("table")) box.textContent = "جارٍ التحميل…";
    try {
      const data = await api("/api/social/table");
      socialCard("ig", { ...data.instagram, updated: data.updated ? "آخر تحديث: " + ytWhen(data.updated) : "" });
      renderSocialTable(box, data.instagram.rows || [], {
        nums: [["likes", "لايكات"], ["comments", "تعليقات"]]
      });
    } catch (error) {
      box.textContent = "تعذر تحميل الجدول: " + error.message;
    }
  }

  /* ---------- الإحصائيات ---------- */

  const PLATFORM_LABEL = { "يوتيوب": "يوتيوب", "فيسبوك": "فيسبوك", "إنستجرام": "إنستجرام" };

  function statsCell(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "غير متاح";
    return fmtNum(v);
  }

  function fullNum(v) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return null;
    return Number(v).toLocaleString("en-US");
  }

  function renderStats(data) {
    const box = $("statsTable");
    if (!box) return;
    const channels = data.channels || [];
    if (!channels.length) {
      box.textContent = "لا توجد أرقام بعد.";
      return;
    }

    const table = document.createElement("table");
    table.className = "tbl";
    const cg = document.createElement("colgroup");
    ["s-pf", "s-n", "s-n", "s-n"].forEach(c => {
      const col = document.createElement("col");
      col.className = c;
      cg.appendChild(col);
    });
    table.appendChild(cg);

    const thead = document.createElement("thead");
    const head = document.createElement("tr");
    ["المنصة", "متابعون", "مشاهدات", "تفاعل"].forEach(h => {
      const th = document.createElement("th");
      th.textContent = h;
      head.appendChild(th);
    });
    thead.appendChild(head);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    const notes = [];
    channels.forEach(ch => {
      const grp = document.createElement("tr");
      grp.className = "grp";
      const g = document.createElement("td");
      g.colSpan = 4;
      g.textContent = ch.name;
      grp.appendChild(g);
      tbody.appendChild(grp);

      (ch.platforms || []).forEach(pf => {
        const tr = document.createElement("tr");
        const c0 = document.createElement("td");
        c0.className = "s-pf";
        c0.textContent = pf.platform;
        tr.appendChild(c0);
        [pf.followers, pf.views, pf.engagement].forEach(v => {
          const td = document.createElement("td");
          const shown = fullNum(v);
          td.textContent = shown === null ? "غير متاح" : shown;
          if (shown === null) td.className = "na";
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
        if (pf.note && !notes.includes(pf.platform + ": " + pf.note)) notes.push(pf.platform + ": " + pf.note);
      });
    });
    table.appendChild(tbody);
    box.textContent = "";
    box.appendChild(table);

    const noteBox = $("statsNotes");
    if (noteBox) noteBox.textContent = notes.length ? notes.join("\n") : "";

    const upd = $("statsUpdated");
    if (upd) upd.textContent = data.updated ? "آخر تحديث: " + ytWhen(data.updated) : "";
  }

  async function loadStats() {
    const box = $("statsTable");
    if (!box) return;
    if (!box.querySelector("table")) box.textContent = "جارٍ التحميل…";
    try {
      renderStats(await api("/api/stats/channels"));
    } catch (error) {
      box.textContent = "تعذر تحميل الإحصائيات: " + error.message;
    }
  }

  async function refreshYoutubeNow() {
    showStatus("ytStatus", "جارٍ التحديث من يوتيوب…");
    try {
      renderYoutube(await api("/api/yt/refresh", "POST"));
      showStatus("ytStatus", "تم التحديث", "ok");
    } catch (error) {
      showStatus("ytStatus", error.message, "err");
    }
  }

  function hourLabel(h) {
    if (h === 0) return "12 ص";
    if (h < 12) return h + " ص";
    if (h === 12) return "12 م";
    return (h - 12) + " م";
  }

  /* ---------- الاتصال والإحصائيات ---------- */

  async function checkConnection() {
    const badge = $("connection");

    try {
      const data = await api("/api/status");
      badge.textContent = "متصل: " + data.page;
      return true;
    } catch (error) {
      badge.textContent = "غير متصل";
      showStatus("autoStatus", error.message, "err");
      return false;
    }
  }

  async function stats() {
    try {
      const data = await api("/api/stats");

      $("total").textContent = data.total ?? 0;
      $("draftCount").textContent = data.drafts ?? 0;
      $("publishedCount").textContent = data.published ?? 0;
    } catch (error) {
      console.error("Stats:", error);
    }
  }

  async function refreshAll() {
    if (!(await checkConnection())) return;

    await Promise.all([stats(), loadDrafts(), loadAuto(), blogCheck(), loadTopics(), loadAnalytics(), loadCalendar(), loadPlatforms()]);
  }

  /* ---------- إنشاء المحتوى ---------- */

  function preview() {
    const message = $("message");
    if (!message || !$("wordCount")) return;

    const value = message.value.trim();
    const count = value ? value.split(/\s+/).length : 0;

    $("wordCount").textContent = count + " كلمة";
  }

  async function generate() {
    const topic = $("topic").value.trim();

    if (!topic) {
      showStatus("aiStatus", "اكتب الموضوع أولاً", "err");
      return;
    }

    const button = $("generateBtn");
    button.disabled = true;

    showStatus("aiStatus", "جاري إنشاء المحتوى...");

    try {
      const data = await api("/api/generate", "POST", {
        topic,
        category: $("category").value,
        length: $("length").value,
        extra: $("extra").value
      });

      $("message").value = data.content;
      preview();

      showStatus(
        "aiStatus",
        "تم إنشاء المسودة رقم " + data.id +
          (data.imageError
            ? " — بدون صورة: " + data.imageError
            : " — مع صورة"),
        data.imageError ? "err" : "ok"
      );

      await Promise.all([loadDrafts(), stats()]);

    } catch (error) {
      showStatus("aiStatus", error.message, "err");
    } finally {
      button.disabled = false;
    }
  }

  async function saveDraft() {
    const content = $("message").value.trim();

    if (!content) {
      showStatus("publishStatus", "المحتوى فارغ", "err");
      return;
    }

    showStatus("publishStatus", "جاري الحفظ والبحث عن صورة...");

    try {
      const data = await api("/api/save-draft", "POST", {
        content,
        category: $("category").value,
        topic: $("topic").value.trim()
      });

      showStatus(
        "publishStatus",
        "تم حفظ المسودة رقم " + data.id +
          (data.imageError ? " — بدون صورة: " + data.imageError : ""),
        data.imageError ? "err" : "ok"
      );

      await Promise.all([loadDrafts(), stats()]);

    } catch (error) {
      showStatus("publishStatus", error.message, "err");
    }
  }

  async function publishText() {
    const message = $("message").value.trim();

    if (!message) {
      showStatus("publishStatus", "اكتب المنشور أولاً", "err");
      return;
    }

    if (!confirm("تأكيد النشر على صفحة Facebook؟")) return;

    showStatus("publishStatus", "جاري النشر...");

    try {
      const data = await api("/api/publish", "POST", {
        message,
        topic: $("topic").value.trim()
      });

      showStatus("publishStatus", "تم النشر بنجاح: " + data.id, "ok");
      await stats();

    } catch (error) {
      showStatus("publishStatus", error.message, "err");
    }
  }

  async function copyText() {
    try {
      await navigator.clipboard.writeText($("message").value);
      showStatus("publishStatus", "تم نسخ النص", "ok");
    } catch (error) {
      $("message").select();
      showStatus("publishStatus", "حدد النص وانسخه يدوياً", "err");
    }
  }

  function clearEditor() {
    if (!confirm("هل تريد مسح النص؟")) return;

    $("message").value = "";
    preview();
  }

  /* ---------- المسودات ---------- */

  async function loadDrafts() {
    const box = $("drafts");
    box.textContent = "جاري التحميل...";

    try {
      const data = await api("/api/drafts");
      box.replaceChildren();

      if (!data.items?.length) {
        box.textContent = "لا توجد مسودات";
        return;
      }

      const table = document.createElement("table");
      table.className = "tbl";
      const head = document.createElement("tr");
      ["المنشور", "الإجراء"].forEach(h => { const th = document.createElement("th"); th.textContent = h; head.append(th); });
      table.append(head);

      data.items.forEach(post => {
        const tr = document.createElement("tr");
        const td1 = document.createElement("td");
        td1.textContent = String(post.content || "").replace(/\s+/g, " ").slice(0, 90) + (post.image_url ? "" : " (بلا صورة)");
        const td2 = document.createElement("td");
        td2.className = "act";
        td2.append(
          makeButton("نشر", "primary sm", () => publishDraft(post.id)),
          makeButton("حذف", "danger sm", () => deleteDraft(post.id))
        );
        tr.append(td1, td2);
        table.append(tr);
      });
      box.append(table);

    } catch (error) {
      box.textContent = error.message;
    }
  }

  async function regenerateImage(id) {
    try {
      await api("/api/regenerate-image", "POST", { id });
      await loadDrafts();
    } catch (error) {
      alert(error.message);
    }
  }

  async function deleteDraft(id) {
    if (!confirm("هل تريد حذف هذه المسودة؟")) return;

    try {
      await api("/api/delete-draft", "POST", { id });
      await Promise.all([loadDrafts(), stats()]);
    } catch (error) {
      alert(error.message);
    }
  }

  async function publishDraft(id) {
    if (!confirm("هل تريد نشر هذه المسودة على Facebook؟")) return;

    try {
      const data = await api("/api/publish-draft", "POST", { id });
      alert("تم النشر بنجاح: " + data.id);
      await Promise.all([loadDrafts(), stats()]);
    } catch (error) {
      alert(error.message);
    }
  }

  /* ---------- الجدولة والتقويم (بتوقيت القاهرة) ---------- */

  function cairoPartsOf(date) {
    return Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit",
        year: "numeric", month: "2-digit", day: "2-digit", hourCycle: "h23"
      }).formatToParts(date).map(x => [x.type, x.value])
    );
  }

  function cairoOffsetMs(date) {
    const p = cairoPartsOf(date);
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) -
      (date.getTime() - (date.getTime() % 60000));
  }

  function cairoLocalToUtcIso(local) {
    const m = String(local || "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) return null;

    const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    const utc = new Date(wall - cairoOffsetMs(new Date(wall - cairoOffsetMs(new Date(wall)))));
    return utc.toISOString();
  }

  function cairoDayKey(date) {
    const p = cairoPartsOf(date);
    return p.year + "-" + p.month + "-" + p.day;
  }

  function fmtCairoDay(date) {
    return new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
      timeZone: "Africa/Cairo", weekday: "long", day: "numeric", month: "short"
    }).format(date);
  }

  function fmtCairoTime(iso) {
    return new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
      timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).format(new Date(iso));
  }

  /* published_at من D1 بتنسيق UTC بلا لاحقة منطقة */
  function parseUtc(v) {
    return new Date(String(v).replace(" ", "T") + (String(v).includes("T") ? "" : "") + (String(v).endsWith("Z") ? "" : "Z"));
  }

  async function scheduleDraft(id, localValue) {
    const at = cairoLocalToUtcIso(localValue);

    if (!at) {
      alert("اختر تاريخاً وساعة للنشر");
      return;
    }

    try {
      await api("/api/schedule-draft", "POST", { id, at });
      await Promise.all([loadDrafts(), loadCalendar()]);
    } catch (error) {
      alert(error.message);
    }
  }

  async function unscheduleDraft(id) {
    try {
      await api("/api/unschedule-draft", "POST", { id });
      await Promise.all([loadDrafts(), loadCalendar()]);
    } catch (error) {
      alert(error.message);
    }
  }

  async function loadCalendar() {
    try {
      const data = await api("/api/calendar");
      renderScheduled(data.scheduled || []);
      renderCalendar(data);
    } catch (error) {
      console.error("Calendar:", error);
    }
  }

  function renderScheduled(items) {
    const box = $("scheduledList");
    if (!box) return;
    box.replaceChildren();

    if (!items.length) {
      box.textContent = "لا توجد منشورات مجدولة — جدول أي مسودة من الأسفل.";
      return;
    }

    /* تجميع حسب اليوم (القاهرة) — كل يوم قابل للطي لتوفير المساحة */
    const groups = new Map();
    items.forEach(post => {
      const key = cairoDayKey(parseUtc(post.scheduled_at));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(post);
    });

    let first = true;
    for (const posts of groups.values()) {
      const day = parseUtc(posts[0].scheduled_at);
      const block = el("div", "dayb" + (first ? " open" : ""));
      const toggle = makeButton("", "dayh", () => block.classList.toggle("open"));
      toggle.appendChild(el("span", "", fmtCairoDay(day) + " (" + posts.length + ")"));
      toggle.appendChild(el("span", "arrow", "▸"));
      block.appendChild(toggle);

      const body = el("div", "dayc");
      const table = el("table", "tbl");
      const head = el("tr");
      ["الموعد", "المنشور", "الإجراء"].forEach(h => head.appendChild(el("th", "", h)));
      table.appendChild(head);

      posts.forEach(post => {
        const tr = el("tr");
        const title = String(post.content || "").split("\n").map(x => x.trim()).find(Boolean) || ("منشور #" + post.id);
        const tdDate = el("td", "dt");
        tdDate.appendChild(el("div", "muted2", fmtCairoTime(post.scheduled_at)));
        tr.appendChild(tdDate);
        tr.appendChild(el("td", "", title.slice(0, 60)));
        const td = el("td", "act");
        td.append(
          makeButton("نشر الآن", "primary sm", async () => {
            if (!confirm("نشر هذا المنشور المجدول الآن؟")) return;
            try {
              const data = await api("/api/publish-draft", "POST", { id: post.id });
              alert("تم النشر بنجاح: " + data.id);
              await Promise.all([loadCalendar(), stats()]);
            } catch (error) {
              alert(error.message);
            }
          }),
          makeButton("إلغاء", "secondary sm", () => unscheduleDraft(post.id))
        );
        tr.appendChild(td);
        table.appendChild(tr);
      });
      body.appendChild(table);
      block.appendChild(body);
      box.appendChild(block);
      first = false;
    }
  }

  function renderCalendar(data) {
    const grid = $("calGrid");
    if (!grid) return;
    grid.replaceChildren();

    const hours = data.hours || [];
    const scheduled = data.scheduled || [];
    const published = data.published || [];

    const days = [];
    const seen = new Set();
    let d = new Date();

    while (days.length < 7) {
      const key = cairoDayKey(d);
      if (!seen.has(key)) {
        seen.add(key);
        days.push(new Date(d));
      }
      d = new Date(d.getTime() + 86400000);
    }

    const table = el("table", "tbl");
    const head = el("tr");
    ["اليوم", "المنشورات"].forEach(h => head.appendChild(el("th", "", h)));
    table.appendChild(head);

    days.forEach(day => {
      const key = cairoDayKey(day);
      const row = el("tr");
      row.appendChild(el("td", "nw", fmtCairoDay(day)));
      const cell = el("td", "");

      hours.forEach(h => cell.appendChild(el("span", "chip", hourLabel(h) + " تلقائي")));

      scheduled
        .filter(x => cairoDayKey(parseUtc(x.scheduled_at)) === key)
        .forEach(x => {
          const title = String(x.content || "").split("\n").map(t => t.trim()).find(Boolean) || ("#" + x.id);
          const chip = el("span", "chip sch", fmtCairoTime(x.scheduled_at) + " " + title.slice(0, 25));
          chip.title = title;
          cell.appendChild(chip);
        });

      published
        .filter(x => x.published_at && cairoDayKey(parseUtc(x.published_at)) === key)
        .forEach(x => {
          const title = String(x.content || "").split("\n").map(t => t.trim()).find(Boolean) || ("#" + x.id);
          const chip = el("span", "chip pub", fmtCairoTime(x.published_at) + " " + title.slice(0, 25));
          chip.title = title;
          cell.appendChild(chip);
        });

      row.appendChild(cell);
      table.appendChild(row);
    });
    grid.appendChild(table);
  }

  /* ---------- النشر التلقائي والمواعيد ---------- */

  function renderHours() {
    const grid = $("hoursGrid");
    if (!grid) return;
    grid.replaceChildren();

    for (let h = 0; h < 24; h++) {
      const state = blogHours.includes(h) ? 2 : hours.includes(h) ? 1 : 0;

      const b = makeButton(
        hourLabel(h) + (state === 2 ? " ✍" : ""),
        state === 2 ? "blog" : state === 1 ? "on" : "",
        () => {
          const next = (state + 1) % 3;
          hours = hours.filter(x => x !== h);
          blogHours = blogHours.filter(x => x !== h);
          if (next >= 1) hours.push(h);
          if (next === 2) blogHours.push(h);
          hours.sort((a, c) => a - c);
          blogHours.sort((a, c) => a - c);
          renderHours();
        }
      );
      grid.append(b);
    }

    $("hoursSummary").textContent = hours.length
      ? "منشورات يومياً: " + hours.length +
        (blogHours.length ? " — منها مقالات: " + blogHours.length : "")
      : "لم تختر أي ساعة";
  }

  function setPreset(list, blogList = []) {
    hours = [...list];
    blogHours = [...blogList];
    renderHours();
  }

  async function saveHours() {
    try {
      const data = await api("/api/auto/hours", "POST", { hours, blogHours });
      hours = data.hours;
      blogHours = data.blogHours || [];
      renderHours();
      showStatus("hoursStatus", "تم حفظ المواعيد", "ok");
      await loadAuto();
    } catch (error) {
      showStatus("hoursStatus", error.message, "err");
    }
  }

  async function loadAuto() {
    try {
      const data = await api("/api/auto/status");

      showStatus(
        "autoStatus",
        (data.enabled ? "النشر التلقائي مفعّل" : "النشر التلقائي متوقف") +
          (data.draftMode ? " — وضع المسودات: تُحفظ المنشورات للمراجعة قبل النشر" : ""),
        data.enabled ? "ok" : ""
      );

      $("autoToggle").textContent = data.enabled
        ? "إيقاف النشر التلقائي"
        : "تفعيل النشر التلقائي";

      $("nextRun").textContent = data.nextRun
        ? new Date(data.nextRun).toLocaleString("ar-EG", {
            timeZone: "Africa/Cairo",
            weekday: "long",
            hour: "numeric",
            minute: "2-digit"
          })
        : "لا توجد مواعيد محددة";

      hours = data.hours || [];
      blogHours = data.blogHours || [];
      renderHours();

      if (blogHours.length && !data.blogReady) {
        showStatus(
          "hoursStatus",
          "⚠️ حددت مواعيد للمقالات لكن إعدادات جوجل غير مكتملة، فلن تُنشر.",
          "err"
        );
      }

      $("requireImage").checked = data.requireImage !== false;
      $("autoStory").checked = data.autoStory === true;
      $("fallbackCount").textContent = data.fallbackCount ?? 0;
      showStatus(
        "notifyStatus",
        data.notifyReady ? "التنبيهات مفعّلة" : "التنبيهات غير مفعّلة (أضف متغيرات تيليجرام)",
        data.notifyReady ? "ok" : ""
      );

      const box = $("autoLogs");
      box.replaceChildren();

      if (!data.logs?.length) {
        box.textContent = "لا توجد محاولات بعد";
        return;
      }

      const table = document.createElement("table");
      table.className = "tbl";
      const head = document.createElement("tr");
      ["الحالة", "الموضوع", "الوقت"].forEach(h => { const th = document.createElement("th"); th.textContent = h; head.append(th); });
      table.append(head);
      data.logs.forEach(log => {
        const tr = document.createElement("tr");
        const st = log.status === "success" ? "نجاح" : log.status === "failed" ? "فشل" : "قيد التنفيذ";
        [st, String(log.topic || "").slice(0, 50), String(log.created_at || "").slice(0, 16)].forEach((t, i) => {
          const td = document.createElement("td");
          td.textContent = t;
          if (i === 0) td.className = "nw st-" + (log.status || "run");
          tr.append(td);
        });
        table.append(tr);
      });
      box.append(table);

    } catch (error) {
      showStatus("autoStatus", error.message, "err");
    }
  }

  async function toggleAuto() {
    const enabled = $("autoToggle").textContent.includes("إيقاف");

    if (!confirm(
      enabled
        ? "هل تريد إيقاف النشر التلقائي؟"
        : "هل تريد تفعيل النشر التلقائي والنشر دون موافقة؟"
    )) return;

    try {
      await api("/api/auto/toggle", "POST", { enabled: !enabled });
      await loadAuto();
    } catch (error) {
      showStatus("autoStatus", error.message, "err");
    }
  }

  /* ---------- إعدادات الصور ---------- */

  async function saveRequireImage() {
    try {
      await api("/api/settings/require-image", "POST", {
        enabled: $("requireImage").checked
      });
    } catch (error) {
      alert(error.message);
      $("requireImage").checked = !$("requireImage").checked;
    }
  }

  async function testImage() {
    const topic = $("imageTestTopic").value.trim();
    const img = $("imageTestPreview");

    if (!topic) {
      showStatus("imageTestResult", "اكتب موضوع البحث", "err");
      return;
    }

    showStatus("imageTestResult", "جاري البحث عن صورة...");
    img.style.display = "none";

    try {
      const data = await api("/api/test-image", "POST", { topic });

      img.src = data.image.url;
      img.style.display = "block";

      showStatus(
        "imageTestResult",
        "تم العثور على صورة" + (data.image.fallback ? " (احتياطية)" : "") +
          "\nالمصدر: " + data.image.page +
          "\nصاحب الصورة: " + (data.image.author || "غير محدد") +
          "\nالترخيص: " + (data.image.license || "غير محدد"),
        "ok"
      );
    } catch (error) {
      showStatus("imageTestResult", "خطأ: " + error.message, "err");
    }
  }

  async function addFallback() {
    const page = $("fallbackUrl").value.trim();

    if (!page) {
      showStatus("fallbackStatus", "الصق رابط صفحة الملف أولاً", "err");
      return;
    }

    showStatus("fallbackStatus", "جاري التحقق من الصورة...");

    try {
      const d = await api("/api/fallback/add", "POST", { page });
      $("fallbackUrl").value = "";
      $("fallbackCount").textContent = d.count;
      showStatus("fallbackStatus", "تمت الإضافة (" + d.license + ")", "ok");
    } catch (error) {
      showStatus("fallbackStatus", error.message, "err");
    }
  }

  /* ---------- المواضيع والتنبيهات ---------- */

  async function loadTopics() {
    try {
      const d = await api("/api/topics");

      $("builtinCount").textContent = d.builtinCount;
      $("useBuiltin").checked = d.useBuiltin;

      const box = $("topicsList");
      box.replaceChildren();

      if (!d.items.length) {
        box.append(Object.assign(document.createElement("p"), {
          className: "muted",
          textContent: "لا توجد مواضيع مضافة بعد."
        }));
        return;
      }

      d.items.forEach(t => {
        const row = document.createElement("div");
        row.className = "log";
        row.style.display = "flex";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.gap = "8px";

        const text = document.createElement("span");
        text.textContent = t.topic + " ";

        const chip = document.createElement("span");
        chip.className = "chip";
        chip.textContent = t.category;
        text.append(chip);

        row.append(text, makeButton("حذف", "danger", () => deleteTopic(t.id)));
        box.append(row);
      });
    } catch (error) {
      showStatus("topicsStatus", error.message, "err");
    }
  }

  async function addTopics() {
    const topics = $("topicsText").value.split("\n").map(x => x.trim()).filter(Boolean);

    if (!topics.length) {
      showStatus("topicsStatus", "اكتب موضوعاً واحداً على الأقل", "err");
      return;
    }

    try {
      const d = await api("/api/topics/add", "POST", {
        category: $("topicCategory").value,
        topics
      });

      $("topicsText").value = "";
      showStatus(
        "topicsStatus",
        "تمت إضافة " + d.added + (d.skipped ? " — مكرر: " + d.skipped : ""),
        "ok"
      );
      await loadTopics();
    } catch (error) {
      showStatus("topicsStatus", error.message, "err");
    }
  }

  async function deleteTopic(id) {
    try {
      await api("/api/topics/delete", "POST", { id });
      await loadTopics();
    } catch (error) {
      alert(error.message);
    }
  }

  async function saveBuiltin() {
    try {
      await api("/api/settings/builtin-topics", "POST", {
        enabled: $("useBuiltin").checked
      });
    } catch (error) {
      alert(error.message);
      $("useBuiltin").checked = !$("useBuiltin").checked;
    }
  }

  async function testNotify() {
    showStatus("notifyStatus", "جاري الإرسال...");

    try {
      await api("/api/notify/test", "POST", {});
      showStatus("notifyStatus", "تم الإرسال. تحقق من تيليجرام.", "ok");
    } catch (error) {
      showStatus("notifyStatus", error.message, "err");
    }
  }

  /* ---------- المدونة ---------- */

  let blogImage = null;

  async function blogCheck() {
    try {
      const d = await api("/api/blog/status");

      if (!d.configured) {
        showStatus("blogConn", "إعدادات جوجل غير مكتملة: أضف أسرار GOOGLE_* في Cloudflare.", "err");
      } else if (d.connected) {
        showStatus("blogConn", "متصل بالمدونة: " + d.name, "ok");
      } else {
        showStatus("blogConn", "تعذر الاتصال بالمدونة: " + d.error, "err");
      }
    } catch (error) {
      showStatus("blogConn", error.message, "err");
    }
  }

  function blogPreview() {
    const img = blogImage?.url
      ? '<img src="' + blogImage.url + '" style="max-width:100%;border-radius:8px">'
      : "";

    $("blogFrame").srcdoc =
      '<html dir="rtl"><body style="font-family:Tahoma,Arial;line-height:1.9;padding:10px">' +
      img + $("blogBody").value + "</body></html>";
  }

  async function blogGenerate() {
    const topic = $("blogTopic").value.trim();

    if (!topic) {
      showStatus("blogGenStatus", "اكتب الموضوع أولاً", "err");
      return;
    }

    const button = $("blogGenBtn");
    button.disabled = true;
    showStatus("blogGenStatus", "جاري كتابة المقال والبحث عن صورة... قد يستغرق دقيقة");

    try {
      const data = await api("/api/blog/generate", "POST", {
        topic,
        category: $("blogCategory").value
      });

      blogImage = data.image || null;
      $("blogTitle").value = data.title;
      $("blogBody").value = data.body;

      const img = $("blogImg");
      if (blogImage?.url) {
        img.src = blogImage.url;
        img.style.display = "block";
      } else {
        img.style.display = "none";
      }

      blogPreview();
      showStatus("blogGenStatus", "تم إنشاء المقال. راجعه ثم انشره من البطاقة التالية.", "ok");

    } catch (error) {
      showStatus("blogGenStatus", error.message, "err");
    } finally {
      button.disabled = false;
    }
  }

  async function blogPublish(share) {
    const title = $("blogTitle").value.trim();
    const body = $("blogBody").value.trim();

    if (!title || !body) {
      showStatus("blogPubStatus", "اكتب العنوان والمقال أولاً", "err");
      return;
    }

    if (!confirm(share
      ? "نشر المقال على المدونة ثم مشاركته على فيسبوك؟"
      : "نشر المقال على المدونة؟")) return;

    showStatus("blogPubStatus", "جاري النشر...");

    try {
      const data = await api("/api/blog/publish", "POST", {
        title,
        body,
        image: blogImage,
        category: $("blogCategory").value,
        topic: $("blogTopic").value.trim(),
        share
      });

      let text = "تم النشر على المدونة:\n" + data.blog_url;

      if (share) {
        text += data.fb_id
          ? "\nوتمت مشاركته على فيسبوك: " + data.fb_id
          : "\n⚠️ تعذرت المشاركة على فيسبوك: " + data.fbError;
      }

      showStatus("blogPubStatus", text, share && !data.fb_id ? "err" : "ok");

    } catch (error) {
      showStatus("blogPubStatus", error.message, "err");
    }
  }

  /* ---------- القصص ---------- */

  let storyImg = null;
  let storyMeta = null;

  function wrapLines(ctx, text, width) {
    const lines = [];
    let line = "";

    for (const word of text.split(/\s+/)) {
      const test = line ? line + " " + word : word;

      if (ctx.measureText(test).width > width && line) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }

    if (line) lines.push(line);
    return lines;
  }

  function storyDraw() {
    const canvas = $("storyCanvas");
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#302052";
    ctx.fillRect(0, 0, 1080, 1920);

    if (!storyImg) return;

    const scale = Math.max(1080 / storyImg.width, 1920 / storyImg.height);
    const w = storyImg.width * scale;
    const h = storyImg.height * scale;
    ctx.drawImage(storyImg, (1080 - w) / 2, (1920 - h) / 2, w, h);

    const g = ctx.createLinearGradient(0, 1100, 0, 1920);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, "rgba(0,0,0,.8)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 1100, 1080, 820);

    ctx.direction = "rtl";
    ctx.textAlign = "center";

    const title = $("storyUseText").checked ? $("storyTitle").value.trim() : "";

    if (title) {
      ctx.fillStyle = "#fff";
      ctx.font = "bold 70px Tahoma, Arial";
      wrapLines(ctx, title, 900).slice(0, 4).forEach((line, i) => {
        ctx.fillText(line, 540, 1450 + i * 92);
      });
    }

    /* سطر المصدر على الصورة نفسها (القصص بلا نص مرافق) */
    if (storyMeta) {
      const credit = "📷 " + (storyMeta.author || "").slice(0, 50) +
        " — " + (storyMeta.license || "") + " — Wikimedia Commons";
      ctx.fillStyle = "rgba(255,255,255,.88)";
      ctx.font = "30px Tahoma, Arial";
      ctx.fillText(credit, 540, 1870);
    }
  }

  async function storyFindImage() {
    const topic = $("storyTopic").value.trim();

    if (!topic) {
      showStatus("storyStatus", "اكتب الموضوع أولاً", "err");
      return;
    }

    $("storyPublishBtn").disabled = true;
    showStatus("storyStatus", "جاري البحث عن صورة...");

    try {
      const data = await api("/api/test-image", "POST", { topic });
      storyMeta = data.image;

      const r = await fetch(
        "/api/image-proxy?url=" + encodeURIComponent(data.image.url),
        { headers: { Authorization: "Bearer " + $("admin").value.trim() } }
      );

      if (!r.ok) throw new Error("تعذر تحميل الصورة");

      storyImg = await createImageBitmap(await r.blob());

      if (!$("storyTitle").value) $("storyTitle").value = topic;

      storyDraw();
      $("storyPublishBtn").disabled = false;
      showStatus("storyStatus", "الصورة جاهزة للنشر", "ok");

    } catch (error) {
      showStatus("storyStatus", error.message, "err");
    }
  }

  async function storyPublish() {
    if (!storyImg) return;
    if (!confirm("نشر هذه القصة على صفحة Facebook؟")) return;

    const button = $("storyPublishBtn");
    button.disabled = true;
    showStatus("storyStatus", "جاري نشر القصة...");

    try {
      const blob = await new Promise((resolve, reject) => {
        $("storyCanvas").toBlob(
          b => (b ? resolve(b) : reject(new Error("تعذر تجهيز الصورة"))),
          "image/jpeg",
          0.9
        );
      });

      const response = await fetch("/api/story/publish", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + $("admin").value.trim(),
          "Content-Type": "image/jpeg"
        },
        body: blob
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "فشل نشر القصة");

      showStatus("storyStatus", "تم نشر القصة: " + data.id, "ok");

    } catch (error) {
      showStatus("storyStatus", error.message, "err");
    } finally {
      button.disabled = false;
    }
  }

  async function saveAutoStory() {
    try {
      await api("/api/settings/auto-story", "POST", {
        enabled: $("autoStory").checked
      });
    } catch (error) {
      alert(error.message);
      $("autoStory").checked = !$("autoStory").checked;
    }
  }

  /* ---------- الريلز ---------- */

  let reelFileObj = null;
  let reelVideoId = null;

  function reelPick() {
    const file = $("reelFile").files[0];

    reelFileObj = null;
    $("reelPublishBtn").disabled = true;
    $("reelPublishAllBtn").disabled = true;
    $("reelInfo").textContent = "";

    if (!file) return;

    const mb = (file.size / 1048576).toFixed(1);

    if (file.size > 60 * 1048576) {
      $("reelInfo").textContent = "حجم الملف " + mb + " ميغابايت — أكبر من الحد (60).";
      return;
    }

    const video = document.createElement("video");
    video.preload = "metadata";

    video.onloadedmetadata = () => {
      const warnings = [];

      if (video.videoHeight <= video.videoWidth) warnings.push("الفيديو ليس رأسياً 9:16");
      if (Math.min(video.videoWidth, video.videoHeight) < 540) warnings.push("الدقة أقل من 540p");
      if (!/mp4/i.test(file.type)) warnings.push("الصيغة ليست mp4");

      $("reelInfo").textContent =
        Math.round(video.duration) + " ثانية — " +
        video.videoWidth + "×" + video.videoHeight + " — " + mb + " ميغابايت" +
        (warnings.length ? "\n⚠️ " + warnings.join("، ") : "");

      URL.revokeObjectURL(video.src);
      reelFileObj = file;
      $("reelPublishBtn").disabled = false;
      $("reelPublishAllBtn").disabled = false;
    };

    video.onerror = () => {
      $("reelInfo").textContent = "تعذر قراءة الفيديو، جرّب ملف mp4.";
      URL.revokeObjectURL(video.src);
    };

    video.src = URL.createObjectURL(file);
  }

  /* إرسال الريلز لأي نقطة نشر مع عرض التقدم */
  function reelSend(path, confirmText, done) {
    if (!reelFileObj) return;
    if (!confirm(confirmText)) return;

    const button = $("reelPublishBtn");
    const buttonAll = $("reelPublishAllBtn");
    button.disabled = true;
    buttonAll.disabled = true;
    $("reelCheckBtn").style.display = "none";
    $("reelPlatforms").innerHTML = "";
    showStatus("reelStatus", "جاري الرفع... 0%");

    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.setRequestHeader("Authorization", "Bearer " + $("admin").value.trim());
    xhr.setRequestHeader("Content-Type", reelFileObj.type || "video/mp4");
    xhr.setRequestHeader(
      "X-Description",
      encodeURIComponent($("reelCaption").value.trim().slice(0, 800))
    );

    xhr.upload.onprogress = e => {
      if (e.lengthComputable) {
        const pct = Math.round(e.loaded / e.total * 100);
        showStatus(
          "reelStatus",
          pct < 100 ? "جاري الرفع... " + pct + "%" : "اكتمل الرفع، جاري النشر..."
        );
      }
    };

    xhr.onload = () => {
      button.disabled = false;
      buttonAll.disabled = false;

      try {
        const data = JSON.parse(xhr.responseText);

        if (xhr.status >= 400 || !data.ok) {
          throw new Error(data.error || "فشل نشر الريلز");
        }

        done(data);
      } catch (error) {
        showStatus("reelStatus", error.message, "err");
      }
    };

    xhr.onerror = () => {
      button.disabled = false;
      buttonAll.disabled = false;
      showStatus("reelStatus", "انقطع الاتصال أثناء الرفع", "err");
    };

    xhr.send(reelFileObj);
  }

  const PF_NAMES = { youtube: "يوتيوب", instagram: "إنستغرام", x: "إكس", tiktok: "تيك توك" };

  function reelPublish() {
    reelSend("/api/reel/publish", "نشر هذا الريلز على صفحة Facebook؟", data => {
      reelVideoId = data.video_id;
      showStatus("reelStatus", "تم إرسال الريلز (" + data.video_id + "). قد تستغرق المعالجة دقائق.", "ok");
      $("reelCheckBtn").style.display = "block";
    });
  }

  function reelPublishAll() {
    reelSend("/api/reel/publish-all", "نشر هذا الريلز على فيسبوك وكل المنصات المفعّلة؟", data => {
      reelVideoId = data.video_id;
      showStatus("reelStatus", "تم إرسال الريلز لفيسبوك (" + data.video_id + "). قد تستغرق المعالجة دقائق.", "ok");
      $("reelCheckBtn").style.display = "block";

      const rows = Object.entries(data.platforms || {}).map(([key, r]) => {
        const name = PF_NAMES[key] || key;
        return r.ok
          ? "<div>✅ " + name + "</div>"
          : "<div>❌ " + name + ": " + (r.error || "فشل") + "</div>";
      });

      $("reelPlatforms").innerHTML = rows.join("") || "<div class=muted>لا توجد منصات إضافية مفعّلة</div>";
    });
  }


  async function reelCheck() {
    if (!reelVideoId) return;

    try {
      const data = await api("/api/reel/status?id=" + reelVideoId);
      const st = data.status || {};
      const err = st.processing_phase?.error?.message;

      showStatus(
        "reelStatus",
        "الحالة: " + (st.video_status || "غير معروفة") +
          (err ? "\nخطأ: " + err : ""),
        err ? "err" : ""
      );
    } catch (error) {
      showStatus("reelStatus", error.message, "err");
    }
  }

  /* ---------- الإحصاءات ---------- */

  function fmtNum(n) {
    const v = Math.round(Number(n) || 0);
    return v >= 10000 ? (v / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(v);
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  async function loadAnalytics() {
    try {
      const data = await api("/api/analytics");
      const sum = data.summary || {};

      $("anaMeasured").textContent = sum.measured ?? 0;
      $("anaReach").textContent = fmtNum(sum.avg_reach);
      $("anaScore").textContent = fmtNum(sum.avg_score);
      $("anaReactions").textContent = fmtNum(sum.reactions);
      $("anaComments").textContent = fmtNum(sum.comments);
      $("anaShares").textContent = fmtNum(sum.shares);

      const catBox = $("anaCategories");
      catBox.replaceChildren();

      const cats = data.categories || [];

      if (!cats.length) {
        catBox.textContent = "لا توجد بيانات بعد — تُجمع المقاييس كل ساعة من المنشورات المنشورة.";
      } else {
        cats.forEach(c => {
          const row = el("div", "acat");
          const name = el("span", "", (c.category || "بدون تصنيف") + " (" + c.posts + ")");
          const val = el("span");
          const b = el("b", "", fmtNum(c.avg_score));
          val.appendChild(b);
          val.appendChild(document.createTextNode(" نقاط · وصول " + fmtNum(c.avg_reach)));
          row.appendChild(name);
          row.appendChild(val);
          catBox.appendChild(row);
        });
      }

      const postBox = $("anaPosts");
      postBox.replaceChildren();

      const posts = data.recent || [];

      if (!posts.length) {
        postBox.textContent = "لا توجد مقاييس بعد.";
      } else {
        posts.forEach(pst => {
          const row = el("div", "apost");
          const title = String(pst.content || "").split("\n").map(x => x.trim()).find(Boolean) || "";
          row.appendChild(el("div", "at", title.slice(0, 120)));
          row.appendChild(el("div", "am",
            "وصول " + fmtNum(pst.reach) + " · إعجاب " + fmtNum(pst.reactions) +
            " · تعليق " + fmtNum(pst.comments) + " · مشاركة " + fmtNum(pst.shares) +
            " · " + fmtNum(pst.score) + " نقاط"));
          postBox.appendChild(row);
        });
      }
    } catch (error) {
      console.error("Analytics:", error);
    }
  }

  async function refreshAnalytics() {
    showStatus("anaStatus", "جاري جمع المقاييس من فيسبوك…");

    try {
      const data = await api("/api/analytics/refresh", "POST", {});
      let msg = "تم فحص " + (data.scanned ?? 0) + " منشوراً";

      if (data.failed) msg += " (" + data.failed + " فشل" + (data.lastError ? ": " + data.lastError : "") + ")";
      if (data.insightsError) msg += " — الوصول غير متاح: " + data.insightsError;

      showStatus("anaStatus", msg, data.failed ? "err" : "ok");
      await loadAnalytics();
    } catch (error) {
      showStatus("anaStatus", error.message, "err");
    }
  }

  /* ---------- منصات النشر الإضافية ---------- */

  const PF_LABELS = {
    instagram: ["pfInstagram", "pfInstagramState"],
    telegram: ["pfTelegram", "pfTelegramState"],
    x: ["pfX", "pfXState"],
    youtube: ["pfYoutube", "pfYoutubeState"],
    tiktok: ["pfTiktok", "pfTiktokState"]
  };

  async function loadPlatforms() {
    try {
      const data = await api("/api/platforms/status");
      const platforms = data.platforms || {};

      Object.entries(PF_LABELS).forEach(([key, [boxId, stateId]]) => {
        const pf = platforms[key] || {};
        const box = $(boxId);
        const state = $(stateId);

        if (box) box.checked = pf.enabled === true;
        if (state) {
          state.textContent = pf.configured
            ? ""
            : pf.error
              ? "— " + pf.error
              : "— المفاتيح غير مضبوطة بعد";
        }
      });

      /* روابط ربط يوتيوب وتيك توك تحمل مفتاح الإدارة */
      const adminKey = $("admin").value.trim();
      const ytLink = $("ytConnect");
      const ttLink = $("ttConnect");

      if (ytLink) ytLink.href = "/auth/youtube/start?key=" + encodeURIComponent(adminKey);
      if (ttLink) ttLink.href = "/auth/tiktok/start?key=" + encodeURIComponent(adminKey);
    } catch (error) {
      console.error("Platforms:", error);
    }
  }

  async function togglePlatform(key) {
    const [boxId] = PF_LABELS[key] || [];
    const box = $(boxId);

    try {
      const data = await api("/api/platforms/toggle", "POST", {
        platform: key,
        enabled: box ? box.checked : false
      });

      showStatus("pfStatus", data.enabled ? "تم التفعيل" : "تم الإيقاف", "ok");
    } catch (error) {
      showStatus("pfStatus", error.message, "err");
    }

    await loadPlatforms();
  }


  /* ---------- نشر سريع من الرئيسية ---------- */

  async function quickPublish(mode) {
    const topic = $("topic").value.trim();
    if (!topic) { showStatus("qpStatus", "اكتب الموضوع أولاً", "err"); return; }
    const category = $("category").value;
    const names = { both: "المقال والمنشور", blog: "المقال", post: "المنشور" };
    if (!confirm("نشر " + names[mode] + " عن: " + topic + "؟")) return;
    ["qpBoth", "qpBlog", "qpPost"].forEach(id => { $(id).disabled = true; });

    try {
      let text = "";
      if (mode === "post") {
        showStatus("qpStatus", "جاري كتابة المنشور وتجهيز البطاقة...");
        const g = await api("/api/generate", "POST", { topic, category, length: "200 إلى 300 كلمة", extra: "" });
        const p = await api("/api/publish-draft", "POST", { id: g.id });
        text = "تم نشر المنشور على فيسبوك وإنستغرام";
      } else {
        showStatus("qpStatus", "جاري كتابة المقال والبحث عن صورة... قد يستغرق دقيقة");
        const g = await api("/api/blog/generate", "POST", { topic, category });
        const p = await api("/api/blog/publish", "POST", {
          title: g.title, body: g.body, image: g.image || null, category, topic, share: mode === "both"
        });
        text = "تم نشر المقال:\n" + p.blog_url;
        if (mode === "both") text += p.fb_id ? "\nوتم نشر المنشور على فيسبوك وإنستغرام" : "\nتعذر نشر المنشور: " + (p.fbError || "");
      }
      showStatus("qpStatus", text, "ok");
      $("topic").value = "";
      await Promise.all([stats(), loadAuto()]);
    } catch (error) {
      showStatus("qpStatus", error.message, "err");
    } finally {
      ["qpBoth", "qpBlog", "qpPost"].forEach(id => { $(id).disabled = false; });
    }
  }

  /* ---------- إتاحة الدوال لأزرار الصفحة ---------- */

  Object.assign(window, {
    quickPublish, showTab, refreshAll, generate, saveDraft, publishText, copyText,
    clearEditor, loadDrafts, regenerateImage, deleteDraft, publishDraft,
    loadAuto, toggleAuto, setPreset, saveHours, saveRequireImage, testImage,
    storyFindImage, storyDraw, storyPublish, saveAutoStory,
    reelPick, reelPublish, reelPublishAll, reelCheck, addFallback,
    blogCheck, blogPreview, blogGenerate, blogPublish,
    addTopics, saveBuiltin, testNotify, loadAnalytics, refreshAnalytics,
    scheduleDraft, unscheduleDraft, loadCalendar, loadPlatforms, togglePlatform,
    loadYoutube, refreshYoutubeNow, loadStats
  });

  document.addEventListener("DOMContentLoaded", () => {
    $("message")?.addEventListener("input", preview);
    preview();
    renderHours();
    storyDraw();
  });
})();
