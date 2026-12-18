process.env.TZ = "Africa/Cairo";
let lastInitBody = null;
globalThis.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.startsWith("https://oauth2.googleapis.com/token"))
    return new Response(JSON.stringify({ access_token: "t" }), { status: 200, headers: { "content-type": "application/json" } });
  if (url.includes("upload/youtube/v3/videos?uploadType=resumable")) {
    lastInitBody = JSON.parse(o.body);
    return new Response("", { status: 200, headers: { location: "https://upload.example/put" } });
  }
  if (url === "https://upload.example/put")
    return new Response(JSON.stringify({ id: "NewVid12345" }), { status: 200, headers: { "content-type": "application/json" } });
  return new Response("unexpected " + url, { status: 500 });
};
const env = {
  DB: { prepare: () => ({ bind: () => ({ first: async () => ({ value: "r" }), run: async () => ({}), all: async () => ({ results: [] }) }), run: async () => ({}), all: async () => ({ results: [] }), first: async (s) => ({ value: "r" }) }) },
  YT_CLIENT_ID: "cid", YT_CLIENT_SECRET: "sec",
};
const { handleQueue } = await import("/home/sandbox/Autopost/src/queuepub.js");
const req = (headers) => new Request("https://w.example/api/queue/yt-upload", {
  method: "POST", headers: { "content-type": "video/mp4", "x-title": encodeURIComponent("عنوان"), ...headers }, body: new Uint8Array([1, 2, 3]),
});
const cases = [
  ["default (no header)", {}],
  ["private on أقوال", { "x-privacy": "private" }],
  ["private on techhouse", { "x-privacy": "private", "x-slot": "techhouse" }],
  ["public header (rejected)", { "x-privacy": "public" }],
];
for (const [name, h] of cases) {
  lastInitBody = null;
  const r = await handleQueue(req(h), env, new URL("https://w.example/api/queue/yt-upload"));
  const t = await r.text();
  console.log(name.padEnd(24), r.status, (lastInitBody ? "privacyStatus=" + lastInitBody.status.privacyStatus : "-"), t.slice(0, 90));
}
