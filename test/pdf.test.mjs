import test from "node:test";
import assert from "node:assert/strict";
import {
  alignment, balanceRows,
  japanese,
  english,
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
test("English statement labels override uppercase protection only for known terms", async () => {
  const run = text => safeTranslate(text, assert.fail, "id", "en");
  assert.equal(await run("RINGKASAN  SALDO :"), "Balance Summary:");
  assert.equal(await run("CONTOH PRIBADI"), "CONTOH PRIBADI");
  assert.equal(await run("Program Pensiun Iuran Pasti - Syariah"), "Sharia-Compliant Defined Contribution Pension Plan");
  assert.equal(await run("DPLK Simponi melalui"), "in DPLK Simponi with");
  assert.equal(await run("Harga Per Unit(Rp)"), "Unit Price (Rp)");
});
test("English allocation keeps products and exact fractional weights", () => {
  assert.equal(english("Simponi Likuid Syariah (50,5% Deposito Syariah dan 49,5% Obligasi Syariah)"),
    "Simponi Likuid Syariah (50,5% Sharia Time Deposits and 49,5% Sukuk)");
  assert.equal(english("50% Saham & 50% Lainnya"), undefined);
});
test("English stacked headers stay in their columns", () => {
  const boxes = ["Tanggal", "Jenis", "Transaksi", "Transaksi"].map((text,i) =>
    ({text, x: i%2*100, y: Math.floor(i/2)*12, w:80, h:10}));
  const rows = structure(boxes, false, true);
  assert.deepEqual(rows.map(r => english(r.text)), ["Transaction Date", "Transaction Type"]);
  assert.equal(rows[0].second.x, 0);
  assert.equal(structure(boxes, false).length, 4);
});
test("English dates stay intact in prose and changed amounts fail closed", async () => {
  assert.equal(english("29 Februari 2023"), undefined);
  assert.equal(english("29 Februari 2024"), "29 February 2024");
  const run = fn => safeTranslate("Dibayar 7 Mei 2025 sebesar Rp1.200", fn, "id", "en");
  assert.equal(await run(() => "Paid ZQLOCKAAQZ for ZQLOCKABQZ"), "Paid 7 May 2025 for Rp1.200");
  await assert.rejects(run(() => "Paid ZQLOCKABQZ for ZQLOCKAAQZ"));
  await assert.rejects(run(() => "Paid ZQLOCKAAQZ for 1200"));
});
test("only wide English prose can merge across dates, never amounts", () => {
  const a = {x:0,y:0,w:750,h:12,text:"Ketentuan ini berlaku bagi peserta yang terdaftar"};
  const b = {...a,y:14,text:"sejak tanggal 7 Mei 2025 sesuai keputusan pengurus."};
  assert.equal(mergeProse([a,b],800,true).length,1);
  assert.equal(mergeProse([a,b],800).length,2);
  assert.equal(mergeProse([a,{...b,text:b.text+" Rp100"}],800,true).length,2);
});

test("recover two Indonesian dates after lost markers across all target languages", async () => {
  const text = "Surat Keputusan Direksi pada tanggal 6 September 1993 dan telah mendapatkan pengesahan pada tanggal 28 Desember 1992 dari Menteri";
  for (const [target, month] of Object.entries({
    en: "December", th: "ธันวาคม", ja: "12月", zh: "12月", "zh-TW": "12月",
    ko: "12월", de: "Dezember", ar: "ديسمبر", ru: "декабря", vi: "tháng 12",
    fr: "décembre", es: "diciembre",
  })) {
    const parts = [];
    const result = await safeTranslate(text, s => {
      if (s.includes("ZQLOCK")) return "missing markers";
      parts.push(s);
      return "訳";
    }, "id", target);
    assert.deepEqual(parts, ["Surat Keputusan Direksi pada tanggal",
      "dan telah mendapatkan pengesahan pada tanggal", "dari Menteri"]);
    assert.ok(result.includes(month), result);
    assert.match(result, /1993.*1992/);
    assert.doesNotMatch(result, /ZQLOCK|254[0-9]|253[0-9]/);
  }
});

test("retry copied prose, preserve amounts and reject injected digits", async () => {
  const input = "Jumlah yang harus dibayar sebesar Rp1.200,50";
  const result = await safeTranslate(input, s => s.includes("ZQLOCK")
    ? "Total Jumlah yang harus dibayar sebesar ZQLOCKAAQZ" : "Montant dû", "id", "fr");
  assert.equal(result, "Montant dû Rp1.200,50");
  await assert.rejects(safeTranslate(input, () => "Total ٥", "id", "ar"));
  assert.equal(await safeTranslate("Total 25%", s => s.includes("ZQLOCK") ? s : "Jumlah",
    "en", "id"), "Jumlah 25%");
});

test("standalone Thai dates stay Gregorian and invalid dates remain untouched", async () => {
  assert.equal(await safeTranslate("28 Desember 1992", assert.fail, "id", "th"), "28 ธันวาคม 1992");
  assert.equal(await safeTranslate("31 Februari 2024", assert.fail, "id", "th"), "31 Februari 2024");
});

test("retry unchanged long prose without dates", async () => {
  const input = "Jumlah dana pensiun ditentukan berdasarkan hasil pengembangan investasi";
  const result = await safeTranslate(input, s => s === input ? s :
    s.startsWith("Jumlah") ? "Pension funds are determined" : "by investment returns", "id", "en");
  assert.equal(result, "Pension funds are determined by investment returns");
});

test("preserve repeated legal names in translated prose without flagging copied text", async () => {
  const name = "PT Bank Negara Indonesia (Persero) Tbk";
  const text = "Dana Pensiun " + name + " didirikan oleh " + name;
  const output = await safeTranslate(text, s => {
    assert.ok(!s.includes("Bank Negara"));
    return s.replace("Dana Pensiun", "กองทุนบำนาญ").replace("didirikan oleh", "ก่อตั้งโดย");
  }, "id", "th");
  assert.equal(output, "กองทุนบำนาญ " + name + " ก่อตั้งโดย " + name);
});

test("paragraphs retain independent original boxes for line retries", () => {
  const rows = ["Dana pensiun didirikan oleh lembaga keuangan terkait",
    "sesuai keputusan pada tanggal 6 September 1993 dan",
    "telah mendapatkan pengesahan pada tanggal 28 Desember 1992."].map(
      (text, i) => ({ text, x: 10, y: i * 14, w: 710, h: 12 }));
  const merged = mergeProse(rows, 800, true);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].sourceLines, rows);
  assert.ok(merged[0].sourceLines.every(line => !line.sourceLines));
});

test("infer alignment from columns even close to the page centre", () => {
  const box = { x: 400, y: 40, w: 200, h: 16 };
  const near = { ...box, y: 60, w: 120 };
  assert.equal(alignment(box, [near], 1000), "left");
  assert.equal(alignment(box, [{ ...near, x: 480 }], 1000), "right");
  assert.equal(alignment(box, [{ ...near, x: 440 }], 1200), "center");
  assert.equal(alignment({ ...box, header: true }, [near], 1000), "center");
});

test("row labels share size and baseline without shrinking unrelated text", () => {
  const ctx = { save() {}, restore() {}, measureText: s => ({ width: s.length * 10 }) };
  const a = { y: 0, h: 14, w: 100, fontSize: 12 };
  const b = { ...a, y: 1, fontSize: 12.5 };
  const title = { ...a, fontSize: 19 };
  const next = { ...a, y: 24 };
  balanceRows(ctx, [[a,"Label"], [b,"Long text for a narrow cell"], [title,"Title"], [next,"Other"]]);
  assert.equal(a.rowSize, b.rowSize);
  assert.equal(a.rowMid, b.rowMid);
  assert.ok(a.rowSize >= 0.9 * a.fontSize);
  assert.equal(title.rowSize, undefined);
  assert.equal(next.rowSize, undefined);
});
