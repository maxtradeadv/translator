import test from "node:test";
import assert from "node:assert/strict";
import { createTranslator } from "../public/local.mjs";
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
