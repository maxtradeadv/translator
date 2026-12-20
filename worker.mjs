import { json, idPattern, tokenPattern, signed, price } from "./payments.mjs";
export { Order } from "./payments.mjs";
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    const ready = !!(
      env.ORDERS &&
      env.MIDTRANS_SERVER_KEY &&
      env.MIDTRANS_SIGNATURE_SECRET_KEY &&
      ["production", "sandbox"].includes(env.MIDTRANS_ENV)
    );
    if (url.pathname === "/api/health")
      return json({ ready, version: 13 }, ready ? 200 : 503);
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
      if (typeof id !== "string" || !idPattern.test(id)) return bad();
      if (action === "notify") {
        if (!(await signed(body, env.MIDTRANS_SIGNATURE_SECRET_KEY)))
          return json({ error: "Signature invalid" }, 403);
        body = { id };
      } else if (
        typeof body.secret !== "string" ||
        !tokenPattern.test(body.secret)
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
      if (action === "create" && env.CHECKOUT_LIMIT) {
        const { success } = await env.CHECKOUT_LIMIT.limit({
          key: req.headers.get("CF-Connecting-IP") || "local",
        });
        if (!success)
          return json(
            { error: "Terlalu banyak tagihan. Coba lagi dalam satu menit." },
            429,
          );
      }
      const stub = env.ORDERS.get(env.ORDERS.idFromName(env.MIDTRANS_ENV + id));
      return await stub.fetch("https://internal/order", {
        method: "POST",
        body: JSON.stringify({ action, body }),
      });
    } catch {
      return json(
        { error: "Koneksi pembayaran terganggu. Silakan cek kembali." },
        503,
      );
    }
  },
};
