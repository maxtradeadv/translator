import test from "node:test";
import assert from "node:assert/strict";
import {
  japanese,
  safeTranslate,
  structure,
  mergeProse,
} from "../public/pdf-overlay.mjs";
test("normalize labels and units without relaxing financial checks", () => {
  assert.equal(japanese(" SALDO : "), "残高：");
  assert.equal(japanese("Harga Per Unit (Rp)"), "1口当たり価格（Rp）");
  assert.equal(japanese("12 digit nomor rekening"), "12桁の口座番号");
  assert.equal(japanese("50% Deposito & 50% Obligasi"), "50%定期預金&50%債券");
  assert.equal(japanese("12 Mei 2025"), "2025年5月12日");
  assert.equal(japanese("31 Februari 2025"), undefined);
  assert.equal(japanese("55 Tahun"), undefined);
  assert.equal(japanese("55 Tahun", true), "55歳");
  assert.equal(japanese("Masa Kerja 5 Tahun"), "勤続期間：5年");
});
test("reject swapped, missing and extra amounts", async () => {
  const run = (s) =>
    safeTranslate("Dari 10% ke 20%", async () => s, "id", "ja");
  for (const s of [
    "変更 ZQLOCKABQZ ZQLOCKAAQZ",
    "変更 ZQLOCKAAQZ",
    "変更 ZQLOCKAAQZ ZQLOCKABQZ 5",
  ])
    await assert.rejects(run(s));
  assert.equal(await run("変更 ZQLOCKAAQZ ZQLOCKABQZ"), "変更 10% 20%");
});
test("keep addresses, codes and other target languages independent", async () => {
  for (const s of ["Jl. Contoh 77", "PT Contoh Abadi", "AB-123", "123.456,78"])
    assert.equal(await safeTranslate(s, () => assert.fail(), "id", "ja"), s);
  assert.equal(
    await safeTranslate("Saldo", async () => "Balance", "id", "en"),
    "Balance",
  );
});
test("associate stacked headings and adjacent age value by position", () => {
  const box = (x, y, text) => ({ x, y, text, w: 40, h: 10 });
  const r = structure(
    [
      box(0, 0, "Tanggal"),
      box(70, 0, "Jenis"),
      box(0, 16, "Transaksi"),
      box(70, 16, "Transaksi"),
      box(0, 40, "Usia"),
      box(70, 40, "55 Tahun"),
    ],
    true,
  );
  assert.deepEqual(
    r.slice(0, 2).map((b) => japanese(b.text)),
    ["取引日", "取引種別"],
  );
  assert.equal(r[3].age, true);
  assert.equal(mergeProse(r, 150).length, 4);
});
test("preserve protected fields and unknown dictionary entries", async () => {
  const boxes = ["Nama Peserta", "Contoh Pribadi"].map((text, i) => ({
    text,
    x: i * 90,
    y: 12,
    w: 75,
    h: 10,
  }));
  assert.equal(structure(boxes, true)[1].keep, true);
  assert.equal(
    await safeTranslate("Prosa biasa", null, "id", "ja"),
    "Prosa biasa",
  );
  assert.equal(
    await safeTranslate("nilai Rp1.234,56", (s) => s, "id", "ja"),
    "nilai Rp1.234,56",
  );
});
test("join aligned prose but leave separate table cells alone", () => {
  const box = (x, y, text) => ({ x, y, text, w: 350, h: 10 });
  const line = "Contoh paragraf panjang yang melanjutkan kalimat";
  assert.equal(mergeProse([box(0, 0, line), box(0, 11, line)], 800).length, 1);
  assert.equal(mergeProse([box(0, 0, line), box(390, 0, line)], 800).length, 2);
});

import { readGlossary } from "../public/pdf-overlay.mjs";
test("local glossary preserves amounts and rejects malformed lines", () => {
  assert.equal(
    readGlossary("Contoh   20%\t例 20%\r\n").get("Contoh 20%"),
    "例 20%",
  );
  assert.throws(() => readGlossary("Contoh 20%\t例 30%"));
  assert.throws(() => readGlossary("Tanpa tab"));
});
test("do not mistake table headers for personal data", () => {
  const cells = ["Nama Bank", "Jenis Channel Setoran"].map((text, i) => ({
    text,
    x: i * 110,
    y: 10,
    w: 100,
    h: 15,
  }));
  assert.ok(structure(cells, true).every((b) => !b.keep));
  assert.equal(japanese(cells[0].text), "銀行名");
  assert.equal(japanese("Halaman 23"), "23ページ");
  assert.equal(japanese("Dana ( 100% Obligasi )"), "Dana（100%債券）");
});
test("recognize equivalent dates in glossary without permitting a different date", () => {
  assert.equal(readGlossary("Pada 7 Mei 2024\t2024年5月7日に").size, 1);
  assert.throws(() => readGlossary("Pada 7 Mei 2024\t2024年5月8日に"));
});
