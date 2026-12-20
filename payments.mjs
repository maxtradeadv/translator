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

// Only an authenticated ticket can trigger a status lookup. No file contents are sent.
async function wrappingKey(env) {
  const enc = new TextEncoder();
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    enc.encode(
      "translator:v13:" +
        env.MIDTRANS_ENV +
        ":" +
        env.MIDTRANS_SIGNATURE_SECRET_KEY,
    ),
  );
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}
async function seal(order, env) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await wrappingKey(env),
    new TextEncoder().encode(JSON.stringify(order)),
  );
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(cipher)));
}
async function open(ticket, env) {
  const data = Uint8Array.from(atob(ticket), (c) => c.charCodeAt(0));
  const bytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: data.slice(0, 12) },
    await wrappingKey(env),
    data.slice(12),
  );
  return JSON.parse(new TextDecoder().decode(bytes));
}
export async function processOrder(action, body, env) {
  if (action === "notify") return json({ received: true });
  const live = env.MIDTRANS_ENV === "production";
  const snap = live
    ? "https://app.midtrans.com"
    : "https://app.sandbox.midtrans.com";
  const api = live
    ? "https://api.midtrans.com"
    : "https://api.sandbox.midtrans.com";
  const headers = {
    Authorization: "Basic " + btoa(env.MIDTRANS_SERVER_KEY.trim() + ":"),
    Accept: "application/json",
    "Content-Type": "application/json",
  };

  if (action === "create") {
    const { count, key } = body;
    const id = "TR-" + crypto.randomUUID().replaceAll("-", "");
    const amount = price(count);
    const ticket = await seal({ id, count, key, created: Date.now() }, env);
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
        enabled_payments: ["gopay"],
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
      const reason = String(
        result.error_messages || result.status_message || "",
      );
      const category =
        response.status === 401
          ? "autentikasi Server Key"
          : response.status === 403
            ? "akses merchant"
            : /payment.method|enabled_payments|gopay|qris/i.test(reason)
              ? "metode pembayaran"
              : /merchant|activat|registration/i.test(reason)
                ? "aktivasi merchant"
                : /notification/i.test(reason)
                  ? "URL notifikasi"
                  : /expiry/i.test(reason)
                    ? "waktu kedaluwarsa"
                    : /order_id/i.test(reason)
                      ? "ID pesanan"
                      : "checkout";
      console.error("Snap checkout unavailable", response.status, category);

      return json(
        {
          error: `Midtrans belum dapat membuka pembayaran (${response.status} · ${category}). Tidak perlu membayar.`,
        },
        502,
      );
    }

    return json({ id, ticket, url: result.redirect_url, total: amount });
  }
  let order;
  try {
    order = await open(body.ticket, env);
  } catch {
    return invalid();
  }
  if (order.id !== body.id || Date.now() - order.created > 30 * 86400000)
    return invalid();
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

  return json({
    state,
    total: price(order.count),
    key: state === "paid" ? order.key : undefined,
  });
}
