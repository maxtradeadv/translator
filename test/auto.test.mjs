import test from "node:test";
import assert from "node:assert/strict";
import { createTranslator, downloadModel, prepareFiles } from "../public/local.mjs";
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

test("manual retry resumes the failed model after three automatic attempts", async () => {
  let attempts = 0, prompts = 0;
  const result = await downloadModel("ja-en", async () => {
    if (++attempts <= 3) throw TypeError("Failed to fetch");
    return "ready";
  }, () => {}, () => {}, async message => {
    prompts++;
    assert.match(message, /Jepang → Inggris/);
    return true;
  });
  assert.equal(result, "ready");
  assert.equal(attempts, 4);
  assert.equal(prompts, 1);
});

test("cancel stops a failed download without further attempts", async () => {
  let attempts = 0;
  await assert.rejects(downloadModel("ja-en", async () => {
    attempts++;
    throw TypeError("Failed to fetch");
  }, () => {}, () => {}, async () => false), /dibatalkan/);
  assert.equal(attempts, 3);
});

test("reuse browser ja-en even when en-id needs OPUS", async t => {
  globalThis.Translator = {
    availability: async step => step.targetLanguage === "en" ? "available" : "unavailable",
    create: async () => ({translate: async () => "morning", destroy() {}}),
  };
  t.after(() => delete globalThis.Translator);
  const engine = await createTranslator("ja", "id", () => {}, async (a,b) => {
    assert.equal(a + "-" + b, "en-id");
    return {translate: async s => s === "morning" ? "pagi" : "", close() {}};
  });
  assert.equal(await engine.translate("朝"), "pagi");
  await engine.close();
});

test("serial model download continues at the missing file and reports HTTP status", async () => {
  const saved = new Map();
  const storage = {open: async () => ({
    match: async url => saved.get(url), put: async (url,r) => saved.set(url,r),
  })};
  const urls = [];
  const request = async url => {
    urls.push(url);
    return new Response("test", {status: urls.length === 5 ? 403 : 200});
  };
  await assert.rejects(prepareFiles("ja-en", () => {}, storage, request),
    /ja-en .*encoder_model_quantized.onnx .*HTTP 403/);
  await prepareFiles("ja-en", () => {}, storage, request);
  assert.equal(saved.size, 6);
  assert.equal(urls.length, 7);
  assert.equal(urls[4], urls[5]);
});

test("missing model files are reported without suggesting another network", async () => {
  await assert.rejects(downloadModel("ja-en", async () => {
    throw Error("Could not locate file: https://huggingface.co/Xenova/opus-mt-ja-en/resolve/main/config.json");
  }, () => {}, assert.fail), /ja-en .*config.json .*404/);
});

test("language check stops on first failure and reports incomplete OPUS files", async () => {
  let calls = 0;
  await assert.rejects(downloadModel("ja-en", async (_, id, options) => {
    calls++;
    options.progress_callback({status:"initiate",file:"encoder.onnx"});
    throw TypeError("Failed to fetch");
  }, () => {}, assert.fail, undefined, false, true), /Belum selesai: encoder.onnx/);
  assert.equal(calls, 1);
});

test("verified browser survives a bad segment without another model download", async t => {
  let closed = 0, transient = true;
  globalThis.Translator = {
    availability: async () => "available",
    create: async () => ({
      translate: async text => {
        if (text === "bad") return "";
        if (text === "retry" && transient) {
          transient = false;
          throw Error("temporary");
        }
        return "translated " + text;
      },
      destroy() { closed++; },
    }),
  };
  t.after(() => delete globalThis.Translator);
  const engine = await createTranslator("ja","id", () => {}, assert.fail);
  assert.equal(await engine.translate("test"), "translated test");
  assert.equal(await engine.translate("retry"), "translated retry");
  await assert.rejects(engine.translate("bad"), {code: "SEGMENT_FAILED"});
  assert.equal(await engine.translate("next"), "translated next");
  assert.equal(closed, 0);
  await engine.close();
  assert.equal(closed, 1);
});
