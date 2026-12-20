#!/usr/bin/env python3
"""نسخ ماستر حلقة (وكوفرها) في ريبو النسخ الاحتياطي تحت pilot/alf-layla/masters/.

الاستخدام:
  backup_master.py --night 2 --master FILE --cover FILE [--title "..."] [--push]
بيحدّث MASTERS.md و MANIFEST.sha256، وبيعمل كوميت (ودفع لو --push).
"""
import argparse, hashlib, json, subprocess, sys
from pathlib import Path
BK = Path("/home/sandbox/bk")
DST = BK / "pilot" / "alf-layla" / "masters"

def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()

def probe(p):
    out = subprocess.run(["ffprobe","-v","error","-show_entries","stream=codec_type,width,height,r_frame_rate,bit_rate",
                          "-show_entries","format=duration,size,bit_rate","-of","json",str(p)], capture_output=True, text=True).stdout
    return json.loads(out or "{}")

def main():
    a = argparse.ArgumentParser()
    a.add_argument("--night", type=int, required=True)
    a.add_argument("--master", required=True)
    a.add_argument("--cover", default="")
    a.add_argument("--title", default="")
    a.add_argument("--push", action="store_true")
    x = a.parse_args()
    DST.mkdir(parents=True, exist_ok=True)
    nn = f"{x.night:02d}"
    m_dst = DST / f"ep{nn}_v3_master.mp4"
    c_dst = DST / f"cover_ep{nn}_v3.png"
    m_dst.write_bytes(Path(x.master).read_bytes())
    has_cover = bool(x.cover) and Path(x.cover).exists()
    if has_cover:
        c_dst.write_bytes(Path(x.cover).read_bytes())
    pr = probe(m_dst)
    v = next((s for s in pr.get("streams", []) if s.get("codec_type") == "video"), {})
    entry = {
        "night": x.night, "title": x.title,
        "file": m_dst.name, "bytes": m_dst.stat().st_size, "sha256": sha(m_dst),
        "width": v.get("width"), "height": v.get("height"), "fps": v.get("r_frame_rate"),
        "duration_s": round(float(pr.get("format", {}).get("duration", 0)), 2),
        "bitrate_bps": int(pr.get("format", {}).get("bit_rate", 0) or 0),
        "cover_file": c_dst.name if has_cover else None,
        "cover_bytes": c_dst.stat().st_size if has_cover else None,
        "cover_sha256": sha(c_dst) if has_cover else None,
    }
    rows_p = DST / "masters.json"
    rows = json.loads(rows_p.read_text()) if rows_p.exists() else []
    rows = [r for r in rows if r.get("night") != x.night] + [entry]
    rows.sort(key=lambda r: r["night"])
    rows_p.write_text(json.dumps(rows, ensure_ascii=False, indent=1) + "\n")
    md = ["# ماسترات ألف ليلة وليلة (v3) — نسخة احتياطية", "",
          "كل ماستر هنا هو الملف اللي اترفع على يوتيوب زي ما هو، من غير أي إعادة ترميز.", "",
          "| الليلة | الملف | الحجم (بايت) | المدة | الأبعاد | sha256 | الكوفر |", "|---|---|---|---|---|---|---|"]
    for r in rows:
        md.append(f"| {r['night']} | `{r['file']}` | {r['bytes']:,} | {r['duration_s']} ث | {r['width']}×{r['height']} | `{r['sha256'][:16]}…{r['sha256'][-6:]}` | `{r.get('cover_file') or '-'}` |")
    md += ["", "التفاصيل الكاملة (الهاش الكامل والمعدل والـfps) في `masters.json`، والبصمات في `MANIFEST.sha256`.", ""]
    (DST / "MASTERS.md").write_text("\n".join(md))
    man = []
    for f in sorted(DST.iterdir()):
        if f.is_file() and f.name not in ("MANIFEST.sha256",):
            man.append(f"{sha(f)}  {f.name}")
    (DST / "MANIFEST.sha256").write_text("\n".join(man) + "\n")
    subprocess.run(["git","-C",str(BK),"add","-A"], check=True)
    subprocess.run(["git","-C",str(BK),"-c","user.name=Mohamed Sameh","-c","user.email=mselnashar@users.noreply.github.com",
                    "commit","-q","-m",f"pilot/alf-layla/masters: night {x.night} v3 master + cover"], check=False, capture_output=True)
    commit = subprocess.run(["git","-C",str(BK),"rev-parse","--short","HEAD"], capture_output=True, text=True).stdout.strip()
    pushed = False
    if x.push:
        p = subprocess.run(["git","-C",str(BK),"push","-q","origin","main"], capture_output=True, text=True)
        pushed = p.returncode == 0
    print(json.dumps({"ok": True, "night": x.night, "commit": commit, "pushed": pushed, "entry": entry}, ensure_ascii=False))

if __name__ == "__main__":
    main()
