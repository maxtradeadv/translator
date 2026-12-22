import test from "node:test";
import assert from "node:assert/strict";
import { ocrLines, mergeOCR, safeTranslate } from "../public/pdf-overlay.mjs";

const canvas = {width:600, height:437};
const line = (text, x0, x1, confidence = 88) =>
  ({text, confidence, bbox:{x0, x1, y0:30, y1:58}});
test("separate sparse Japanese labels and restore their coordinates", () => {
  const [left,right] = ocrLines([
    line("ター ゲッ トト ルク : 10.0Nm③", 4, 382),
    line("アク ショ ン : 8.0Nm 以 下", 464, 1000),
    line("uncertain", 10, 40, 42),
  ], canvas, 2, "ja");
  assert.equal(left.text, "ターゲットトルク : 10.0Nm③");
  assert.equal(right.x, 232);
  const merged = { ...left, w:500, text:left.text + " " + right.text };
  assert.deepEqual(mergeOCR([merged],[left,right]),[left,right]);
  assert.deepEqual(mergeOCR([merged],[left,{...right,text:"80Nm"}]),[merged]);
  assert.deepEqual(mergeOCR([left],[left]),[left]);
  assert.equal(ocrLines([line("bad",4,80,42)],canvas,2,"ja").length,0);
});
test("preserve units and circled identifiers", async () => {
  assert.equal(await safeTranslate("トルク 10.0Nm③", s => s.replace("トルク","Torsi"),"ja","id"),
    "Torsi 10.0Nm ③");
});
