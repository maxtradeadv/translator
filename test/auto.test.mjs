import test from "node:test";
import assert from "node:assert/strict";
import { createTranslator, downloadModel } from "../public/local.mjs";
for (const mode of [
  "available",
  "unavailable",
  "create error",
  "translation error",
]) {
  test("automatic translation: " + mode, async (t) => {
    let loads = 0,
      closed = 0;
    globalThis.Translator = {
      availability: async () => mode,
      create: async () => {
        if (mode === "create error") throw Error();
        return {
          translate: async (text) => {
            if (mode === "translation error") throw Error();
            return "browser " + text;
          },
          destroy() {
            closed++;
          },
        };
      },
    };
    t.after(() => delete globalThis.Translator);
    const engine = await createTranslator(
      "id",
      "en",
      () => {},
      async () => {
        loads++;
        return {
          translate: async (text) => "opus " + text,
          close() {
            closed++;
          },
        };
      },
    );
    for (const text of ["A", "B"])
      assert.equal(
        await engine.translate(text),
        (mode === "available" ? "browser " : "opus ") + text,
      );
    await engine.close();
    assert.equal(loads, mode === "available" ? 0 : 1);
    assert.equal(closed, mode === "translation error" ? 2 : 1);
  });
}

test("Japanese to Indonesian can use two browser models before OPUS", async t => {
  const closed = [];
  globalThis.Translator = {
    availability: async ({sourceLanguage: a, targetLanguage: b}) =>
      a === "ja" && b === "id" ? "unavailable" : "available",
    create: async ({targetLanguage}) => ({
      translate: async s => s + "-" + targetLanguage,
      destroy: () => closed.push(targetLanguage),
    }),
  };
  t.after(() => delete globalThis.Translator);
  const engine = await createTranslator("ja", "id", () => {}, assert.fail);
  assert.equal(await engine.translate("text"), "text-en-id");
  await engine.close();
  assert.deepEqual(closed, ["en", "id"]);
});

test("retry transient OPUS failures and stop after three attempts", async () => {
  let calls = 0;
  const load = async () => {
    if (++calls !== 3) throw TypeError("Failed to fetch");
    return "ready";
  };
  const delays = [];
  assert.equal(await downloadModel("ja-en", load, () => {}, n => delays.push(n)), "ready");
  assert.deepEqual(delays, [1500, 3000]);
  await assert.rejects(downloadModel("ja-en", load, () => {}, () => {}), {code:"MODEL_LOAD"});
  assert.equal(calls, 6);
});

test("skip download retries for local model errors", async () => {
  await assert.rejects(downloadModel("ja-en", () => { throw Error("memory"); },
    () => {}, assert.fail), {code:"MODEL_LOAD"});
});
