import {
  processOrder,
  json,
  idPattern,
  tokenPattern,
  signed,
  price,
} from "./payments.mjs";

// Best-effort per-isolate throttle, independent of paid account bindings.
const attempts = new Map();
let minute = 0;
function tooMany(req) {
  const now = Math.floor(Date.now() / 60000);
  if (now !== minute) {
    attempts.clear();
    minute = now;
  }
  const ip = req.headers.get("CF-Connecting-IP") || "local";
  const n = attempts.get(ip) || 0;
  if (n >= 10 || attempts.size > 10000) return true;
  attempts.set(ip, n + 1);
  return false;
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    const ready = !!(
      env.MIDTRANS_SERVER_KEY &&
      env.MIDTRANS_SIGNATURE_SECRET_KEY &&
      ["production", "sandbox"].includes(env.MIDTRANS_ENV)
    );
    if (url.pathname === "/api/config")
      return json({ freeDownloads: env.FREE_DOWNLOADS === "true" });
    if (url.pathname === "/api/health")
      return json({ ready, version: 13 }, ready ? 200 : 503);
    if (url.pathname === "/api/orders" && env.FREE_DOWNLOADS === "true")
      return json({ error: "Unduhan gratis. Muat ulang halaman untuk melanjutkan." }, 503);
    if (!ready) return json({ error: "Pembayaran belum dikonfigurasi." }, 503);
    const action = new Map([
      ["/api/orders", "create"],
      ["/api/status", "status"],
      ["/api/midtrans/notify", "notify"],
    ]).get(url.pathname);
    const bad = () => json({ error: "Permintaan tidak valid." }, 400);
    if (
      !action ||
      req.method !== "POST" ||
      !req.headers.get("content-type")?.startsWith("application/json") ||
      Number(req.headers.get("content-length")) > 16384
    )
      return bad();
    if (action !== "notify" && req.headers.get("origin") !== url.origin)
      return bad();
    let body, id;
    try {
      body = await req.json();
      id = action === "notify" ? body.order_id : body.id;
      if (
        action !== "create" &&
        (typeof id !== "string" || !idPattern.test(id))
      )
        return bad();
      if (action === "notify") {
        if (!(await signed(body, env.MIDTRANS_SIGNATURE_SECRET_KEY)))
          return json({ error: "Signature invalid" }, 403);
        body = { id };
      } else if (
        action === "status" &&
        (typeof body.ticket !== "string" || body.ticket.length > 1024)
      )
        return bad();
      if (action === "create") {
        price(body.count);
        if (typeof body.key !== "string" || !tokenPattern.test(body.key))
          return bad();
      }
    } catch {
      return bad();
    }
    try {
      if (action === "create" && tooMany(req))
        return json(
          { error: "Tunggu satu menit sebelum membuat tagihan lagi." },
          429,
        );
      return await processOrder(action, body, env);
    } catch {
      return json(
        { error: "Koneksi pembayaran terganggu. Silakan cek kembali." },
        503,
      );
    }
  },
};
