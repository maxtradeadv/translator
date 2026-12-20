export const price = (n) => {
  if (!Number.isSafeInteger(n) || n < 1 || n > 10000)
    throw Error("Jumlah lembar tidak valid");
  return n * 2900 - Math.floor(n / 5) * 2175;
};
export const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const invalid = () => json({ error: "Pesanan tidak valid." }, 400);
export const idPattern = /^TR-[a-f0-9]{32}$/;
export const tokenPattern = /^[a-f0-9]{64}$/;
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
export async function signed(data, secret) {
  if (
    !secret ||
    !tokenPattern.test(data.signature_key?.slice(0, 64)) ||
    data.signature_key.length !== 128
  )
    return false;
  const raw = data.order_id + data.status_code + data.gross_amount + secret;
  const expected = hex(
    await crypto.subtle.digest("SHA-512", new TextEncoder().encode(raw)),
  );
  let diff = 0;
  for (let i = 0; i < 128; i++)
    diff |= expected.charCodeAt(i) ^ data.signature_key.charCodeAt(i);
  return diff === 0;
}
export function paymentState(data, order) {
  if (
    data.order_id !== order.id ||
    !new RegExp("^" + price(order.count) + "(?:[.]0{1,2})?$").test(
      String(data.gross_amount),
    ) ||
    data.currency !== "IDR"
  )
    return "unknown";
  if (
    [
      "expire",
      "cancel",
      "deny",
      "failure",
      "refund",
      "partial_refund",
      "chargeback",
    ].includes(data.transaction_status)
  )
    return "failed";
  if (
    data.transaction_status === "settlement" &&
    String(data.status_code) === "200" &&
    (!data.fraud_status || data.fraud_status === "accept") &&
    data.transaction_id
  )
    return "paid";
  return "pending";
}
export class Order {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
  async fetch(req) {
    const { action, body } = await req.json();
    const store = this.ctx.storage;
    const live = this.env.MIDTRANS_ENV === "production";
    const snap = live
      ? "https://app.midtrans.com"
      : "https://app.sandbox.midtrans.com";
    const api = live
      ? "https://api.midtrans.com"
      : "https://api.sandbox.midtrans.com";
    const headers = {
      Authorization: "Basic " + btoa(this.env.MIDTRANS_SERVER_KEY + ":"),
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    let order = await store.get("order");
    if (action === "create" && !order) {
      const { id, count, secret, key } = body;
      if (
        !tokenPattern.test(secret) ||
        !tokenPattern.test(key) ||
        secret === key
      )
        return invalid();
      const amount = price(count);
      order = { id, count, secret, key, state: "pending", created: Date.now() };
      await store.setAlarm(order.created + 30 * 86400000);
      await store.put("order", order);
      const response = await fetch(snap + "/snap/v1/transactions", {
        method: "POST",
        headers: {
          ...headers,
          "X-Override-Notification":
            "https://translator.maxsave.workers.dev/api/midtrans/notify",
        },
        body: JSON.stringify({
          transaction_details: { order_id: id, gross_amount: amount },
          item_details: [
            {
              id: "translate",
              name: "MAXSAVE Translator - " + count + " lembar",
              price: amount,
              quantity: 1,
            },
          ],
          enabled_payments: ["gopay", "qris"],
          callbacks: { finish: "https://translator.maxsave.workers.dev/" },
          expiry: { unit: "hours", duration: 1 },
        }),
        signal: AbortSignal.timeout(18000),
      });
      const result = await response.json();
      if (
        !response.ok ||
        !result.redirect_url ||
        new URL(result.redirect_url).origin !== snap
      ) {
        console.error("Snap checkout unavailable", response.status);
        await store.deleteAll();
        return json(
          {
            error:
              "Midtrans belum dapat membuka pembayaran. Belum ada tagihan yang perlu dibayar.",
          },
          502,
        );
      }
      order.url = result.redirect_url;
      await store.put("order", order);
    }
    if (!order)
      return json(
        { error: "Pesanan tidak ditemukan atau sudah kedaluwarsa." },
        404,
      );
    if (action !== "notify" && order.secret !== body.secret) return invalid();
    if (action === "create") {
      if (order.count !== body.count || order.key !== body.key || !order.url)
        return invalid();
      return json({ url: order.url, total: price(order.count) });
    }
    if (
      action === "notify" ||
      (order.state === "pending" && Date.now() - (order.checked || 0) > 4000)
    ) {
      const response = await fetch(api + "/v2/" + order.id + "/status", {
        headers,
        signal: AbortSignal.timeout(10000),
      });
      const data = await response.json();
      const waiting = String(data.status_code) === "404";
      if (!waiting && !response.ok)
        return json({ error: "Status Midtrans belum tersedia." }, 502);
      const state = waiting ? "pending" : paymentState(data, order);
      if (state === "unknown") return invalid();
      order = await store.get("order");
      if (state === "failed" || (state === "paid" && order.state !== "failed"))
        order.state = state;
      order.checked = Date.now();
      await store.put("order", order);
    }
    if (action === "notify") return json({ received: true });
    return json({
      state: order.state,
      total: price(order.count),
      key: order.state === "paid" ? order.key : undefined,
    });
  }
}
