process.env.TZ = "Africa/Cairo";
const rows = new Map();
const ytCalls = [];
const sha = async (buf) => {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
};
function db() {
  return {
    prepare(sql) {
      const st = { args: [], bind(...a) { this.args = a; return this; },
        async run() {
          if (sql.startsWith("INSERT INTO pilot_uploads")) {
            const [vid, slot, cover] = this.args;
            rows.set(vid, { video_id: vid, slot, cover_sha256: cover, cover_set_at: null, publish_at: null });
          } else if (sql.startsWith("UPDATE pilot_uploads SET cover_set_at")) {
            const r = rows.get(this.args[0]); if (r) r.cover_set_at = "now";
          } else if (sql.startsWith("UPDATE pilot_uploads SET publish_at")) {
            const r = rows.get(this.args[1]); if (r) r.publish_at = this.args[0];
          }
          return {};
        },
        async first() {
          if (sql.includes("auto_settings")) return { value: "refresh-token" };
          return rows.get(this.args[0]) || null;
        },
        async all() { return { results: [] }; } };
      return st;
    },
  };
}
globalThis.fetch = async (u, o = {}) => {
  const url = String(u); ytCalls.push((o.method || "GET") + " " + url);
  if (url.startsWith("https://oauth2.googleapis.com/token")) return new Response(JSON.stringify({ access_token: "t" }), { status: 200, headers: { "content-type": "application/json" } });
  if (url.includes("upload/youtube/v3/videos?uploadType=resumable")) return new Response("", { status: 200, headers: { location: "https://upload.example/put" } });
  if (url === "https://upload.example/put") return new Response(JSON.stringify({ id: "PilotVid001" }), { status: 200, headers: { "content-type": "application/json" } });
  if (url.includes("upload/youtube/v3/thumbnails/set")) return new Response(JSON.stringify({ kind: "youtube#thumbnailSetResponse" }), { status: 200, headers: { "content-type": "application/json" } });
  if (url.includes("/youtube/v3/videos?part=status,snippet&id=")) {
    const id = url.split("id=")[1];
    return new Response(JSON.stringify({ items: [{ id, status: { privacyStatus: "private", embeddable: true, license: "youtube", publicStatsViewable: true, selfDeclaredMadeForKids: false } }] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.includes("/youtube/v3/videos?part=status") && o.method === "PUT") {
    const b = JSON.parse(o.body);
    return new Response(JSON.stringify({ id: b.id, status: b.status }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response("unexpected " + url, { status: 500 });
};
const env = { DB: db(), YT_CLIENT_ID: "c", YT_CLIENT_SECRET: "s" };
const { handleQueue } = await import("/home/sandbox/Autopost/src/queuepub.js");

const post = (path, body, headers = {}) => new Request("https://w.example" + path, {
  method: "POST", headers: { "content-type": "application/json", ...headers },
  body: body instanceof Uint8Array ? body : JSON.stringify(body),
});
const run = async (label, path, body, headers = {}) => {
  const r = await handleQueue(post(path, body, headers), env, new URL("https://w.example" + path));
  const t = await r.text();
  console.log(label.padEnd(46), r.status, t.slice(0, 130));
  return r.status;
};

const COVER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const HASH = await sha(COVER);
const FUT = new Date(Date.now() + 3600e3).toISOString();

console.log("--- A: arbitrary private id (not a pilot upload) ---");
await run("status on unknown id", "/api/queue/yt-status", { videoId: "RandomVid01", publishAt: FUT }, { "x-confirm-video-id": "RandomVid01" });

console.log("--- B: private upload without cover hash ---");
await run("upload private, no x-cover-sha256", "/api/queue/yt-upload", new Uint8Array([1]), { "x-title": encodeURIComponent("t"), "x-privacy": "private" });

console.log("--- C: private upload with cover hash (records pilot row) ---");
await run("upload private with hash", "/api/queue/yt-upload", new Uint8Array([1]), { "x-title": encodeURIComponent("t"), "x-privacy": "private", "x-cover-sha256": HASH });

console.log("--- D: status before the cover is set on that id ---");
await run("status before cover", "/api/queue/yt-status", { videoId: "PilotVid001", publishAt: FUT }, { "x-confirm-video-id": "PilotVid001" });

console.log("--- E: wrong cover bytes for that id ---");
const before = ytCalls.length;
await run("thumb with different bytes", "/api/queue/yt-thumb", new Uint8Array([9, 9, 9]), { "x-video-id": "PilotVid001", "content-type": "image/jpeg" });
console.log("   youtube calls made by that attempt:", ytCalls.length - before, "(must be 0)");

console.log("--- F: correct cover bytes ---");
await run("thumb with intended bytes", "/api/queue/yt-thumb", COVER, { "x-video-id": "PilotVid001", "content-type": "image/jpeg" });

console.log("--- G: schedule after cover fixed ---");
await run("status after cover", "/api/queue/yt-status", { videoId: "PilotVid001", publishAt: FUT }, { "x-confirm-video-id": "PilotVid001" });

console.log("--- H: second schedule attempt ---");
await run("status again", "/api/queue/yt-status", { videoId: "PilotVid001", publishAt: FUT }, { "x-confirm-video-id": "PilotVid001" });

console.log("--- I: reschedule without the explicit header (old behaviour) ---");
const beforeResched = ytCalls.length;
await run("reschedule, no header", "/api/queue/yt-status", { videoId: "PilotVid001", publishAt: FUT }, { "x-confirm-video-id": "PilotVid001" });
console.log("   youtube PUTs by that attempt:", ytCalls.filter(c => c.startsWith("PUT")).length - beforeResched >= 0 ? "(see above)" : "");

console.log("--- J: reschedule with x-allow-reschedule: 1 ---");
const LATER = new Date(Date.now() + 7200e3).toISOString();
await run("reschedule, allowed", "/api/queue/yt-status", { videoId: "PilotVid001", publishAt: LATER }, { "x-confirm-video-id": "PilotVid001", "x-allow-reschedule": "1" });

console.log("--- K: reschedule a scheduled pilot to public (must refuse) ---");
await run("reschedule to public", "/api/queue/yt-status", { videoId: "PilotVid001", privacy: "public" }, { "x-confirm-video-id": "PilotVid001", "x-allow-reschedule": "1" });

console.log("--- L: reschedule with the header but no publishAt (must refuse) ---");
await run("reschedule, no publishAt", "/api/queue/yt-status", { videoId: "PilotVid001" }, { "x-confirm-video-id": "PilotVid001", "x-allow-reschedule": "1" });

console.log("--- M: header on a non-pilot id still refused ---");
await run("reschedule unknown id", "/api/queue/yt-status", { videoId: "RandomVid01", publishAt: LATER }, { "x-confirm-video-id": "RandomVid01", "x-allow-reschedule": "1" });
