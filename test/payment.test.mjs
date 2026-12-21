import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "../worker.mjs";
import { price, paymentState } from "../payments.mjs";
test("discount only complete groups", () => {
  assert.deepEqual(
    [1, 4, 5, 6, 10].map(price),
    [2900, 11600, 12325, 15225, 24650],
  );
  for (const n of [0, -1, "1", 1.5, 10001]) assert.throws(() => price(n));
});
const order = {
  id: "TR-" + "a".repeat(32),
  count: 5,
  key: "b".repeat(64),
  secret: "c".repeat(64),
};
const paid = {
  order_id: order.id,
  transaction_id: "t",
  transaction_status: "settlement",
  gross_amount: "12325.00",
  currency: "IDR",
  status_code: "200",
};
test("only accept settlement for correct order, amount and currency", () => {
  assert.equal(paymentState(paid, order), "paid");
  for (const diff of [
    { order_id: "other" },
    { currency: "USD" },
    { gross_amount: "1" },
    { transaction_status: "pending" },
    { transaction_status: "refund" },
    { fraud_status: "deny" },
    { transaction_id: "" },
  ])
    assert.notEqual(paymentState({ ...paid, ...diff }, order), "paid");
});
test("Snap checkout, private status, signed webhook, duplicate and retry", async (t) => {
  const env = {
    MIDTRANS_ENV: "sandbox",
    MIDTRANS_SIGNATURE_SECRET_KEY: "test",
    MIDTRANS_SERVER_KEY: "test",
  };
  let settled = false;
  t.mock.method(globalThis, "fetch", async (url, opt) => {
    if (url.endsWith("/transactions")) {
      assert.deepEqual(JSON.parse(opt.body).enabled_payments, ["gopay", "other_qris"]);
      assert.equal(
        JSON.parse(opt.body).transaction_details.gross_amount,
        12325,
      );
      return Response.json({
        redirect_url: "https://app.sandbox.midtrans.com/snap/test",
      });
    }
    return Response.json(settled ? paid : { status_code: "404" });
  });
  const send = (path, data) =>
    worker.fetch(
      new Request("https://example.org/api/" + path, {
        method: "POST",
        headers: {
          origin: "https://example.org",
          "content-type": "application/json",
        },
        body: JSON.stringify(data),
      }),
      env,
    );
  const response = await (await send("orders", { ...order, total: 1 })).json();
  assert.equal(response.total, 12325);
  const record = { id: response.id, ticket: response.ticket };
  paid.order_id = response.id;
  assert.equal(
    (await send("status", { ...record, ticket: record.ticket.slice(3) }))
      .status,
    400,
  );
  assert.equal((await send("status", { ...record, id: order.id })).status, 400);
  assert.equal(
    (await send("status", { ...order, secret: order.key })).status,
    400,
  );
  assert.equal((await (await send("status", record)).json()).key, undefined);
  const notify = "midtrans/notify";
  assert.equal((await send(notify, paid)).status, 403);
  const signature_key = createHash("sha512")
    .update(record.id + "20012325.00test")
    .digest("hex");
  const note = { ...paid, signature_key };
  await send(notify, note);
  assert.equal((await (await send("status", record)).json()).key, undefined);
  settled = true;
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await (await send(notify, note)).json(), {
      received: true,
    });
  assert.equal((await (await send("status", record)).json()).key, order.key);
});

test("free downloads pause new orders without changing payment health", async () => {
  const env = {
    FREE_DOWNLOADS: "true",
    MIDTRANS_ENV: "sandbox",
    MIDTRANS_SERVER_KEY: "test",
    MIDTRANS_SIGNATURE_SECRET_KEY: "test",
  };
  const request = (path, method = "GET") =>
    new Request("https://example.org/api/" + path, { method });
  const config = await worker.fetch(request("config"), env);
  assert.deepEqual(await config.json(), { freeDownloads: true });
  const normal = await worker.fetch(request("config"), {});
  assert.deepEqual(await normal.json(), { freeDownloads: false });
  assert.equal((await worker.fetch(request("health"), env)).status, 200);
  const order = await worker.fetch(request("orders", "POST"), env);
  assert.equal(order.status, 503);
  assert.match((await order.json()).error, /gratis/);
});
