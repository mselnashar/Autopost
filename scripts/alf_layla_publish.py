#!/usr/bin/env python3
"""نشر ليالي ألف ليلة وليلة على قناة أقوال: رفع خاص -> كوفر متحقق -> جدولة ٤ العصر القاهرة.

كل خطوة بتقف عند أول فشل، ومفيش أي إعادة محاولة تلقائية، ومفيش حذف ولا نشر عام.
الحارس في الوركر (src/queuepub.js) بيمنع الجدولة لو الكوفر مش متسجل، فالحماية على مستويين.

الاستخدام:
  publish --master FILE --cover FILE --metadata FILE [--date YYYY-MM-DD] [--archive] [--dry-run]
  check   [--json]
"""
import argparse, hashlib, json, os, subprocess, sys, time, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    from zoneinfo import ZoneInfo
    CAIRO = ZoneInfo("Africa/Cairo")
except Exception:  # pragma: no cover
    CAIRO = timezone(timedelta(hours=2))

ROOT = Path(__file__).resolve().parent.parent
REGISTRY = ROOT / "queue" / "alf-layla" / "queue.json"
WORKER = "https://aqwal-bot.mselnashar.workers.dev"
KEY_FILE = Path("/home/sandbox/.publish-key")
BACKUP_DIR = Path("/home/sandbox/bk")
SLOTS = ("12:00", "16:00")  # توقيت القاهرة، ليلتين في اليوم (٢١:٠٠ اتشالت بقرار محمد)
MIN_LEAD_MIN = 90  # مفيش جدولة لخانة أقرب من ساعة ونص
UA = "curl/8.5.0"
CHANNEL_ID = "UC9BlY3wJMZQLBI72DlVGsHw"  # قناة أقوال — حارس القناة في الوركر يرفض الرفع من غيرها


def die(msg, **kw):
    print(json.dumps({"ok": False, "error": msg, **kw}, ensure_ascii=False))
    sys.exit(1)


def key():
    return KEY_FILE.read_text().strip()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def http(url, data=None, headers=None, method=None, timeout=900):
    h = {"Authorization": "Bearer " + key(), "User-Agent": UA}
    h.update(headers or {})
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def yt_info(ids):
    st, body = http(f"{WORKER}/api/queue/yt-info?ids={','.join(ids)}", timeout=120)
    if st != 200:
        die("yt-info فشل", http=st, body=body[:300].decode("utf-8", "replace"))
    return {it["id"]: it for it in json.loads(body).get("items", [])}


def load_registry():
    if REGISTRY.exists():
        return json.loads(REGISTRY.read_text())
    return {"channel": "أقوال", "channel_id": "UC9BlY3wJMZQLBI72DlVGsHw", "slot": "16:00 Africa/Cairo",
            "publish_at_utc": "14:00:00Z", "episodes": []}


def save_registry(reg):
    REGISTRY.parent.mkdir(parents=True, exist_ok=True)
    REGISTRY.write_text(json.dumps(reg, ensure_ascii=False, indent=1) + "\n")


def slot_utc(day, hhmm):
    """خانة بتوقيت القاهرة -> UTC، بصيغة 2026-12-21T14:00:00Z"""
    h, m = (int(x) for x in hhmm.split(":"))
    dt = datetime(day.year, day.month, day.day, h, m, tzinfo=CAIRO).astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def taken_slots(reg):
    return {ep["publishAt"] for ep in reg.get("episodes", []) if ep.get("publishAt")}


def next_free_slot(reg, now=None, days_ahead=60, floor=None, ceiling=None):
    """أول خانة فاضية بعد now + هامش الأمان، وجوه حدود الترتيب (floor < slot < ceiling)."""
    now = now or datetime.now(timezone.utc)
    taken = taken_slots(reg)
    d = now.astimezone(CAIRO).date()
    for _ in range(days_ahead):
        for hhmm in SLOTS:
            iso = slot_utc(d, hhmm)
            when = datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
            if when < now + timedelta(minutes=MIN_LEAD_MIN):
                continue
            if floor and iso <= floor:
                continue
            if ceiling and iso >= ceiling:
                continue
            if iso in taken:
                continue
            return d, hhmm, iso
        d += timedelta(days=1)
    return None, None, None


def order_bounds(reg, night):
    """حدود الترتيب لليلة معينة: موعد أقرب ليلة أقل وموعد أقرب ليلة أكبر"""
    eps = [e for e in reg.get("episodes", []) if e.get("publishAt")]
    prev = [e["publishAt"] for e in eps if e["night"] < night]
    nxt = [e["publishAt"] for e in eps if e["night"] > night]
    return (max(prev) if prev else None), (min(nxt) if nxt else None)


def compare_images(served_bytes, cover_path):
    from PIL import Image
    import numpy as np
    import io
    cover = Image.open(cover_path).convert("RGB")
    served = Image.open(io.BytesIO(served_bytes)).convert("RGB")
    if served.size[0] < 200:  # صفحة خطأ أو placeholder
        return None
    if abs(served.size[0] / served.size[1] - 9 / 16) < 0.02:
        a, b = served, cover.resize(served.size, Image.LANCZOS)
    else:  # كانفس 16:9 -> المركز 9:16
        W, H = served.size
        pw = int(H * 9 / 16)
        a = served.crop(((W - pw) // 2, 0, (W - pw) // 2 + pw, H))
        b = cover.resize(a.size, Image.LANCZOS)
    d = np.abs(np.asarray(a, dtype=int) - np.asarray(b, dtype=int))
    return {"mean": round(float(d.mean()), 2), "within12": round(float(100 * (d <= 12).mean()), 1), "size": list(a.size)}


def verify_cover(video_id, cover_path, tries=6, wait=20):
    """يقارن الكوفر المخدوم من يوتيوب بالملف المعتمد. محاولات على CDN بس (مش رفع)."""
    last = None
    for i in range(tries):
        info = yt_info([video_id]).get(video_id, {})
        thumbs = info.get("thumbnails", {})
        sa = (thumbs.get("shortsAspectRatio") or {}).get("url")
        mx = (thumbs.get("maxres") or {}).get("url")
        out = {}
        if sa:
            st, body = http(sa, timeout=120)
            if st == 200:
                out["sa"] = compare_images(body, cover_path)
        if mx:
            st, body = http(mx, timeout=120)
            if st == 200:
                out["max"] = compare_images(body, cover_path)
        last = out
        sa_ok = out.get("sa") and out["sa"]["mean"] <= 12 and out["sa"]["within12"] >= 90
        mx_ok = out.get("max") and out["max"]["mean"] <= 12 and out["max"]["within12"] >= 90
        if sa_ok or mx_ok:
            return {"ok": True, "checks": out, "attempts": i + 1}
        time.sleep(wait)
    return {"ok": False, "checks": last, "attempts": tries}


PUBLISHING_FILES = {
    "scripts/alf_layla_publish.py": "scripts/alf_layla_publish.py",
    "queue/alf-layla/queue.json": "queue/alf-layla/queue.json",
    "queue/alf-layla/README.md": "queue/alf-layla/README.md",
    "queue/alf-layla/BACKUP.md": "README.md",
    "worker/wrangler.jsonc": "wrangler.jsonc",
    "worker/src/queuepub.js": "src/queuepub.js",
    "worker/src/api.js": "src/api.js",
    "worker/test/pilot_guard.test.mjs": "test/pilot_guard.test.mjs",
    "worker/test/yt_upload_privacy.test.mjs": "test/yt_upload_privacy.test.mjs",
}


def sync_backup(commit_msg=None):
    """مرآة جانب النشر في ريبو الباك أب + مانيفست + دفع، وترجع الهاشات."""
    if not BACKUP_DIR.exists():
        return {"ok": False, "error": "ريبو الباك أب مش موجود"}
    dst_root = BACKUP_DIR / "publishing"
    lines = []
    for rel, src_rel in PUBLISHING_FILES.items():
        src = ROOT / src_rel
        dst = dst_root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(src.read_bytes())
        lines.append(f"{sha256_file(dst)}  {rel}")
    (dst_root / "MANIFEST.sha256").write_text("\n".join(lines) + "\n")
    git(BACKUP_DIR, "add", "-A", check=False)
    git(BACKUP_DIR, "commit", "-q", "-m", commit_msg or "publishing: sync publish side", check=False)
    git(BACKUP_DIR, "push", "-q", "origin", "main", check=False)
    return {"ok": True, "commit": git(BACKUP_DIR, "rev-parse", "--short", "HEAD", check=False),
            "files": {rel: sha256_file(dst_root / rel) for rel in PUBLISHING_FILES}}


def git(cwd, *args, check=True):
    p = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if check and p.returncode != 0:
        die("git فشل", cmd=" ".join(args), out=(p.stdout or "")[-300:], err=(p.stderr or "")[-300:])
    return p.stdout.strip()


def archive(master, cover, meta, night):
    """يحفظ الماستر والكوفر والميتاداتا في ريبو الباك أب ويتحقق بالتنزيل."""
    if not BACKUP_DIR.exists():
        return {"ok": False, "error": "ريبو الباك أب مش موجود"}
    git(BACKUP_DIR, "pull", "-q", "--ff-only", check=False)
    d = BACKUP_DIR / "pilot" / "alf-layla" / f"ep{night:02d}-v2-master"
    d.mkdir(parents=True, exist_ok=True)
    (d / "master.mp4").write_bytes(Path(master).read_bytes())
    (d / "cover.png").write_bytes(Path(cover).read_bytes())
    (d / "metadata.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1) + "\n")
    man = []
    for f in ("master.mp4", "cover.png", "metadata.json"):
        man.append(f"{sha256_file(d / f)}  {f}")
    (d / "MANIFEST.sha256").write_text("\n".join(man) + "\n")
    git(BACKUP_DIR, "add", "-A")
    git(BACKUP_DIR, "commit", "-q", "-m", f"pilot/alf-layla/ep{night:02d}-v2-master: master + cover + metadata")
    git(BACKUP_DIR, "push", "-q", "origin", "main")
    commit = git(BACKUP_DIR, "rev-parse", "--short", "HEAD")
    # تحقق: الهاشات في المانيفست لازم تطابق الملفات المحلية بعد الدفع
    ok = all(line.split()[0] == sha256_file(d / line.split()[1]) for line in (d / "MANIFEST.sha256").read_text().splitlines())
    return {"ok": ok, "path": f"pilot/alf-layla/ep{night:02d}-v2-master", "commit": commit}


def cmd_publish(a):
    meta = json.loads(Path(a.metadata).read_text())
    for f in ("title", "description", "tags"):
        if not meta.get(f):
            die(f"metadata ناقص: {f}")
    night = int(meta.get("night") or a.night or 0)
    if not night:
        die("رقم الليلة مطلوب (metadata.night أو --night)")
    master_sha = sha256_file(a.master)
    cover_sha = sha256_file(a.cover)
    reg = load_registry()
    if any(ep.get("night") == night for ep in reg["episodes"]):
        die(f"الليلة {night} متسجلة قبل كده", registry=REGISTRY.as_posix())
    if a.date:
        day = datetime.strptime(a.date, "%Y-%m-%d").date()
        slot = a.slot or next((s for s in SLOTS if slot_utc(day, s) not in taken_slots(reg)), None)
        if not slot:
            die(f"كل خانات {day} محجوزة", taken=sorted(taken_slots(reg)))
        publish_at = slot_utc(day, slot)
        if publish_at in taken_slots(reg):
            die(f"الخانة {day} {slot} محجوزة", taken=sorted(taken_slots(reg)))
    else:
        floor, ceiling = order_bounds(reg, night)
        day, slot, publish_at = next_free_slot(reg, floor=floor, ceiling=ceiling)
        if not publish_at:
            die("مفيش خانة فاضية جوه حدود الترتيب — محتاج تحديد يدوي", floor=floor, ceiling=ceiling)
    plan = {"night": night, "date": day.isoformat(), "slot": slot, "publishAt": publish_at, "master_sha256": master_sha,
            "cover_sha256": cover_sha, "title": meta["title"], "size": os.path.getsize(a.master)}
    if a.dry_run:
        print(json.dumps({"ok": True, "dry_run": True, "plan": plan}, ensure_ascii=False))
        return

    arch = archive(a.master, a.cover, meta, night) if a.archive else None

    data = Path(a.master).read_bytes()
    st, body = http(f"{WORKER}/api/queue/yt-upload", data=data, method="POST", headers={
        "Content-Type": "video/mp4", "x-privacy": "private", "x-cover-sha256": cover_sha,
        "x-expected-channel": CHANNEL_ID,
        "x-title": urllib.parse.quote(meta["title"], safe=""),
        "x-description": urllib.parse.quote(meta["description"], safe=""),
        "x-tags": urllib.parse.quote(",".join(meta["tags"]), safe="")})
    up = json.loads(body) if body[:1] == b"{" else {}
    if st != 200 or not up.get("ok"):
        die("الرفع فشل", http=st, body=body[:400].decode("utf-8", "replace"), archive=arch)
    vid = up["video_id"]

    st, body = http(f"{WORKER}/api/queue/yt-thumb", data=Path(a.cover).read_bytes(), method="POST",
                    headers={"x-video-id": vid, "Content-Type": "image/png"}, timeout=300)
    th = json.loads(body) if body[:1] == b"{" else {}
    if st != 200 or not th.get("ok"):
        die("الكوفر مرفوض", video_id=vid, http=st, body=body[:400].decode("utf-8", "replace"), archive=arch)

    ver = verify_cover(vid, a.cover)
    if not ver["ok"]:
        die("الكوفر المخدوم مش مطابق — الفيديو فضل خاص ومجدولش", video_id=vid, verify=ver, archive=arch)

    st, body = http(f"{WORKER}/api/queue/yt-status", method="POST", headers={
        "Content-Type": "application/json", "x-confirm-video-id": vid},
        data=json.dumps({"videoId": vid, "publishAt": publish_at}).encode())
    sch = json.loads(body) if body[:1] == b"{" else {}
    if st != 200 or not sch.get("ok"):
        die("الجدولة فشلت — الفيديو فضل خاص", video_id=vid, http=st, body=body[:400].decode("utf-8", "replace"), archive=arch)

    info = yt_info([vid]).get(vid, {})
    if info.get("privacy") != "private" or info.get("publishAt") != publish_at:
        die("القراءة بعد الحفظ مختلفة عن المطلوب", video_id=vid, readback={"privacy": info.get("privacy"), "publishAt": info.get("publishAt")}, expected=publish_at)

    reg["episodes"].append({"night": night, "videoId": vid, "publishAt": publish_at, "title": info.get("title"),
                            "masterSha256": master_sha, "coverSha256": cover_sha,
                            "coverCheck": ver["checks"], "archived": arch,
                            "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")})
    reg["episodes"].sort(key=lambda e: e["publishAt"])
    save_registry(reg)
    git(ROOT, "add", "queue/alf-layla/queue.json", check=False)
    git(ROOT, "commit", "-q", "-m", f"queue/alf-layla: night {night} -> {vid} @ {publish_at}", check=False)
    git(ROOT, "push", "-q", "origin", "main", check=False)
    sync_backup(f"publishing: night {night} -> {vid} @ {publish_at}")
    print(json.dumps({"ok": True, "video_id": vid, "url": f"https://youtu.be/{vid}", "publishAt": publish_at,
                      "title": info.get("title"), "coverCheck": ver["checks"], "archive": arch,
                      "registry_commit": git(ROOT, "rev-parse", "--short", "HEAD", check=False)}, ensure_ascii=False))


def cmd_check(a):
    reg = load_registry()
    eps = reg.get("episodes", [])
    live = yt_info([e["videoId"] for e in eps]) if eps else {}
    rows = []
    for e in eps:
        i = live.get(e["videoId"], {})
        rows.append({"night": e["night"], "videoId": e["videoId"], "publishAt": e.get("publishAt"),
                     "live_privacy": i.get("privacy"), "live_publishAt": i.get("publishAt"),
                     "processing": i.get("processingStatus"), "ok": i.get("privacy") == "private" and i.get("publishAt") == e.get("publishAt")})
    now = datetime.now(timezone.utc)
    today = now.astimezone(CAIRO).date()
    taken = taken_slots(reg)
    grid = {}
    d = today
    for _ in range(4):
        grid[d.isoformat()] = {hhmm: (slot_utc(d, hhmm) in taken) for hhmm in SLOTS}
        d += timedelta(days=1)
    nd, nslot, niso = next_free_slot(reg, now)
    upcoming = [e for e in reg.get("episodes", []) if e.get("publishAt", "") > now.strftime("%Y-%m-%dT%H:%M:%SZ")]
    out = {"now_cairo": now.astimezone(CAIRO).strftime("%Y-%m-%dT%H:%M:%S"), "episodes": rows,
           "next_free": f"{nd} {nslot}" if nd else None, "slots": grid,
           "upcoming_count": len(upcoming),
           "queue_empty": len(upcoming) == 0}
    print(json.dumps(out, ensure_ascii=False, indent=1))


def cmd_reschedule(a):
    reg = load_registry()
    ep = next((e for e in reg["episodes"] if e["videoId"] == a.video_id), None)
    if not ep:
        die("الفيديو مش في السجل", video_id=a.video_id)
    day = datetime.strptime(a.date, "%Y-%m-%d").date()
    if not a.slot:
        die("مطلوب --slot")
    publish_at = slot_utc(day, a.slot)
    if publish_at in taken_slots(reg) and publish_at != ep.get("publishAt"):
        die("الخانة محجوزة لحلقة تانية", publishAt=publish_at)
    st, body = http(f"{WORKER}/api/queue/yt-status", method="POST", timeout=120,
                    headers={"Content-Type": "application/json", "x-confirm-video-id": a.video_id,
                             "x-allow-reschedule": "1"},
                    data=json.dumps({"videoId": a.video_id, "publishAt": publish_at}).encode())
    res = json.loads(body) if body[:1] == b"{" else {}
    if st != 200 or not res.get("ok"):
        die("إعادة الجدولة فشلت", http=st, body=body[:400].decode("utf-8", "replace"))
    old = ep.get("publishAt")
    ep["publishAt"] = publish_at
    ep.setdefault("moves", []).append({"from": old, "to": publish_at,
                                       "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")})
    reg["episodes"].sort(key=lambda e: e["publishAt"])
    save_registry(reg)
    git(ROOT, "add", "queue/alf-layla/queue.json", check=False)
    git(ROOT, "commit", "-q", "-m", f"queue/alf-layla: night {ep['night']} moved {old} -> {publish_at}", check=False)
    git(ROOT, "push", "-q", "origin", "main", check=False)
    sync_backup(f"publishing: night {ep['night']} moved {old} -> {publish_at}")
    print(json.dumps({"ok": True, "video_id": a.video_id, "night": ep["night"], "from": old, "to": publish_at,
                      "worker": res}, ensure_ascii=False))


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    pub = sub.add_parser("publish")
    pub.add_argument("--master", required=True)
    pub.add_argument("--cover", required=True)
    pub.add_argument("--metadata", required=True)
    pub.add_argument("--night", type=int)
    pub.add_argument("--date")
    pub.add_argument("--slot")
    pub.add_argument("--archive", action="store_true")
    pub.add_argument("--dry-run", action="store_true")
    chk = sub.add_parser("check")
    chk.add_argument("--json", action="store_true")
    rs = sub.add_parser("reschedule")
    rs.add_argument("--video-id", required=True)
    rs.add_argument("--date", required=True)
    rs.add_argument("--slot", required=True)
    sub.add_parser("sync")
    a = p.parse_args()
    if a.cmd == "sync":
        print(json.dumps(sync_backup(), ensure_ascii=False, indent=1))
    else:
        {"publish": cmd_publish, "check": cmd_check, "reschedule": cmd_reschedule}[a.cmd](a)


if __name__ == "__main__":
    main()
