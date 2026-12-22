// Local PDF visual reconstruction. No document leaves the browser.
const OCR = {
  en: "eng",
  id: "ind",
  ja: "jpn",
  zh: "chi_sim",
  ko: "kor",
  de: "deu",
  fr: "fra",
  es: "spa",
  ar: "ara",
  ru: "rus",
  th: "tha",
  vi: "vie",
  "zh-TW": "chi_tra",
};
function bounds(x, y, w, h, c) {
  const l = Math.max(0, Math.floor(x)),
    t = Math.max(0, Math.floor(y)),
    r = Math.min(c.width, Math.ceil(x + w)),
    b = Math.min(c.height, Math.ceil(y + h));
  return { x: l, y: t, w: r - l, h: b - t };
}
function background(ctx, b) {
  const x = Math.max(0, b.x - 2),
    y = Math.max(0, b.y - 2),
    p = ctx.getImageData(x, y, 1, 1).data;
  return "rgb(" + p[0] + "," + p[1] + "," + p[2] + ")";
}
const graphemes = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
function wrap(ctx, text, width) {
  const tokens = text.match(/\S+\s*|\s+/gu) || [];
  const lines = [];
  let line = "";
  for (const token of tokens) {
    if (ctx.measureText(line + token).width <= width) {
      line += token;
      continue;
    }
    if (line.trim()) lines.push(line.trimEnd());
    line = "";
    if (ctx.measureText(token).width <= width) {
      line = token;
      continue;
    }
    const chars = graphemes?.segment(token) ?? token;
    for (const item of chars) {
      const ch = item.segment ?? item;
      if (line && ctx.measureText(line + ch).width > width) {
        lines.push(line);
        line = "";
      }
      line += ch;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}
// Keep horizontal rules crossing a text box, including white rules on shaded tables.
function clearText(ctx, box, bg) {
  const { x, y, w, h } = box;
  const before = ctx.getImageData(x, y, w, h);
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  if (w < 12) return;
  const data = before.data;
  for (let row = 0; row < h; row++) {
    if (row > h * 0.28 && row < h * 0.76) continue;
    const start = 4 * row * w;
    let same = 0;
    for (let i = start; i < start + 4 * w; i += 4) {
      if (
        Math.abs(data[i] - data[start]) +
          Math.abs(data[i + 1] - data[start + 1]) +
          Math.abs(data[i + 2] - data[start + 2]) <
        15
      )
        same++;
    }
    // Repaint the dominant rule colour, never copy isolated glyph fragments.
    if (same >= w * 0.96) {
      ctx.fillStyle =
        "rgb(" +
        data[start] +
        "," +
        data[start + 1] +
        "," +
        data[start + 2] +
        ")";
      ctx.fillRect(x, y + row, w, 1);
    }
  }
}
// Infer column alignment from neighbouring rows, independent of page padding.
export function alignment(b, regions, pageWidth) {
  if (b.header) return "center";
  if (b.paragraph || b.w > pageWidth * 0.65) return "left";
  const tolerance = Math.max(2, b.h * 0.18);
  const votes = { left: 0, center: 0, right: 0 };
  for (const q of regions) {
    const distance = Math.abs(q.y - b.y);
    if (distance < b.h * 0.7 || distance > b.h * 7 ||
        Math.abs(q.w - b.w) < tolerance * 2 || q.h > b.h * 1.5) continue;
    if (Math.abs(q.x - b.x) <= tolerance) votes.left++;
    else if (Math.abs(center(q) - center(b)) <= tolerance) votes.center++;
    else if (Math.abs(q.x + q.w - b.x - b.w) <= tolerance) votes.right++;
  }
  if (votes.left && votes.left >= Math.max(votes.center, votes.right)) return "left";
  if (votes.right > votes.center) return "right";
  return votes.center || Math.abs(center(b) - pageWidth / 2) <= tolerance
    ? "center" : "left";
}

const family = 'Arial, "Noto Sans", sans-serif';
const fontStyle = (b, size) => (b.bold ? "bold " : "") + size + "px " + family;

// Match nearby labels of the same original size. One very long label
// can still shrink independently without making its entire row tiny.
export function balanceRows(ctx, translated) {
  const rows = [];
  ctx.save();
  for (const [b, text] of translated) {
    if (b.paragraph || b.second) continue;
    const mid = b.y + b.h / 2;
    let row = rows.find(r => Math.abs(r.mid - mid) <= b.h * 0.22 &&
      Math.abs(r.size - b.fontSize) <= b.fontSize * 0.1 && r.bold === !!b.bold);
    if (!row) {
      row = { mid, size: b.fontSize, bold: !!b.bold, cells: [], scale: 1 };
      rows.push(row);
    }
    row.cells.push(b);
    ctx.font = fontStyle(b, row.size);
    const ratio = (b.w - 2) / Math.max(1, ctx.measureText(text).width);
    row.scale = Math.min(row.scale, Math.max(0.9, ratio * 1.1));
  }
  ctx.restore();
  for (const row of rows) {
    if (row.cells.length < 2) continue;
    for (const b of row.cells) {
      b.rowSize = row.size * row.scale;
      b.rowMid = row.mid;
    }
  }
}

function paint(ctx, b, text, target, measureOnly = false) {
  const bg = b.bg || background(ctx, b);

  const box = b.clean || b;
  const initial = b.fontSize || b.h * 0.78;
  const rtl = ["ar", "he", "ur"].includes(target);
  const align = b.center ? "center" : rtl ? "right" : b.align || "left";
  const x = align === "center" ? center(b) : align === "right" ? b.x + b.w : b.x;
  const width = Math.max(1, b.w - 2);
  let size = b.rowSize || initial;
  ctx.save();
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  let lines, lineH, ascent, descent;
  // Use actual script metrics, including Thai tone marks and Arabic descenders.
  while (true) {
    ctx.font = fontStyle(b, size);
    // Avoid wrapping a one-line label while only one line fits vertically.
    const single = ctx.measureText(text).width <= width * 1.1;
    if (!single && box.h < size * 2 && size > initial * 0.6) {
      size = Math.max(initial * 0.6, size * 0.95);
      continue;
    }
    lines = single ? [text] : wrap(ctx, text, width);
    const metrics = lines.map(line => ctx.measureText(line));
    ascent = Math.max(size * 0.76, ...metrics.map(m => m.actualBoundingBoxAscent || 0));
    descent = Math.max(size * 0.2, ...metrics.map(m => m.actualBoundingBoxDescent || 0));
    lineH = Math.max(size * 1.14, ascent + descent + 1);
    if (lines.length && ascent + descent + (lines.length - 1) * lineH <= box.h) break;
    if (size <= initial * 0.6) {
      ctx.restore();
      return false;
    }
    size = Math.max(initial * 0.6, size * 0.95);
  }
  if (measureOnly) {
    ctx.restore();
    return true;
  }
  const mid = b.rowMid ?? b.y + b.h / 2;
  const span = (lines.length - 1) * lineH;
  const baseline = Math.max(box.y + ascent, Math.min(
    box.y + box.h - descent - span,
    mid + (b.rowSize || size) * 0.29 - span / 2,
  ));
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  clearText(ctx, box, bg);
  ctx.fillStyle = b.ink || "#111";
  for (let i = 0; i < lines.length; i++)
    ctx.fillText(lines[i], x, baseline + i * lineH, width);
  ctx.restore();
  return true;
}
function cleanBox(ctx, b, regions, canvas) {
  const pad = Math.max(2, Math.round(b.h * (b.ocr ? 0.24 : 0.15)));
  let l = Math.max(0, b.x - pad),
    r = Math.min(canvas.width, b.x + b.w + pad),
    t = Math.max(0, b.y - pad),
    bottom = Math.min(canvas.height, b.y + b.h + pad);
  for (const q of regions) {
    if (q === b) continue;
    if (q.y < bottom && q.y + q.h > t) {
      if (q.x + q.w <= b.x) l = Math.max(l, q.x + q.w);
      if (q.x >= b.x + b.w) r = Math.min(r, q.x);
    }
    if (q.x < r && q.x + q.w > l) {
      if (q.y + q.h <= b.y) t = Math.max(t, q.y + q.h);
      if (q.y >= b.y + b.h) bottom = Math.min(bottom, q.y);
    }
  }
  const candidate = { x: l, y: t, w: r - l, h: bottom - t };
  const p = profile(ctx, candidate);
  const original = profile(ctx, b);
  return p.bg === original.bg && p.uniform >= 0.6 ? candidate : b;
}
function profile(ctx, b) {
  const d = ctx.getImageData(b.x, b.y, b.w, b.h).data;
  let paper = 0;
  const hist = new Map(),
    samples = new Map();
  for (let i = 0; i < d.length; i += 16) {
    if (Math.min(d[i], d[i+1], d[i+2]) >= 225) paper++;
    const k = [d[i], d[i + 1], d[i + 2]]
      .map((v) => Math.min(255, Math.round(v / 24) * 24))
      .join(",");
    hist.set(k, (hist.get(k) || 0) + 1);
    if (!samples.has(k)) samples.set(k, [d[i], d[i + 1], d[i + 2]]);
  }
  const sorted = [...hist].sort((a, b) => b[1] - a[1]);
  const bg = sorted[0]?.[0].split(",").map(Number) || [255, 255, 255];
  const dist = (k) =>
    k
      .split(",")
      .map(Number)
      .reduce((s, v, i) => s + Math.abs(v - bg[i]), 0);
  const ink = sorted.find(([k, n]) => dist(k) > 105 && n > 2);
  return {
    bg: "rgb(" + (samples.get(sorted[0]?.[0]) || bg).join(",") + ")",
    paper: paper / Math.ceil(d.length / 16),
    uniform: (sorted[0]?.[1] || 0) / (d.length / 16),
    ink: ink
      ? "rgb(" + (samples.get(ink[0]) || ink[0].split(",")).join(",") + ")"
      : null,
  };
}
const jaTerms = {
  "No Rekening": "口座番号",
  "Hasil Pengembangan": "運用収益",
  "Total Hasil Pengembangan": "運用収益合計",
  "Porsi Pribadi": "個人負担分",
  "Porsi Perusahaan": "会社負担分",
  "Iuran Pribadi": "個人拠出金",
  "Saldo Awal": "期首残高",
  Keterangan: "項目",
  "Tanggal Cetak": "印刷日",
  "Total Akumulasi Iuran": "累計拠出金",
  "Total Pengalihan Dana": "資金移管額合計",
  "Total Saldo": "残高合計",
  "Ringkasan Saldo": "残高概要",
  "Biaya Administrasi Kepesertaan": "加入者管理手数料",
  "Biaya Pengelolaan Dana": "資産運用手数料",
  "Paket Investasi": "運用プラン",
  "Tanggal Lahir": "生年月日",
  "Usia Pensiun Normal": "標準退職年齢",
  "Tanggal Pensiun Normal": "標準退職日",
  "Periode Rekening Koran": "取引明細対象期間",
  "Account Statement": "取引明細書",
};
function protectedText(s) {
  const t = s.trim();
  return (
    /^(?:Simponi (?:Likuid|Moderat|Berimbang|Progresif)(?: Plus| Syariah)?|Wakalah Bil Ujrah|BNI|DPLK BNI|wondr by BNI)$/i.test(
      t,
    ) ||
    /^(?:https?:\/\/|www\.)|@|^[\d\s.,:/()+%−-]+$/.test(t) ||
    (/^[A-Z][A-Z .,'-]{4,}$/.test(t) && !["ACCOUNT STATEMENT"].includes(t))
  );
}
const extraJa = {
  Saldo: "残高",
  Pribadi: "個人",
  Perusahaan: "法人",
  Tanggal: "日付",
  Jenis: "種類",
  Transaksi: "取引",
  "Nilai Transaksi": "取引金額",
  "Harga Per Unit(Rp)": "1口当たり価格（Rp）",
  NAB: "純資産価額",
  Unit: "口数",
  Akad: "契約",
  "Tanpa Biaya": "無料",
  Biaya: "手数料",
  "Informasi Untuk Anda": "お客様へのご案内",
  "Program Pensiun Iuran Pasti - Syariah": "イスラム法準拠の確定拠出年金制度",
  melalui: "を通じて",
  "DPLK Simponi melalui": "DPLK Simponiを",
  "Maksimalkan Investasi": "投資を最大限に活用",
  "Kolektif/Perusahaan sebesar Rp1.000,- /bulan": "団体・法人：月額 Rp1.000,-",
  "Perorangan sebesar Rp1.500,- /bulan": "個人：月額 Rp1.500,-",
  "Kolektif/Perusahaan sebesar 0,0625 /bulan": "団体・法人：月額 0,0625",
  "Perorangan sebesar 0,079 /bulan": "個人：月額 0,079",
  "setiap 1 bulan sekali, setelah 6 bulan kepesertaan)":
    "加入から6か月経過後、月1回変更可能）",
};
Object.assign(jaTerms, extraJa, {
  "Kepada Yth,": "お客様へ",
  "Kepada Yth.": "お客様へ",
  Pos: "郵便",
  "Usia Pensiun Normal": "通常退職年齢",
  "Deposito Syariah": "イスラム法準拠の定期預金",
  "Pasar Uang Syariah": "イスラム短期金融市場",
  "Obligasi Syariah": "イスラム債券",
  "Tanpa Biaya": "手数料無料",
  "Hubungi Layanan 24 Jam BNI Call":
    "24時間対応のBNI Callへお問い合わせください",
});
// Merge only adjacent long prose lines of similar geometry; do not merge table cells.
export function mergeProse(regions, width, allowDates = false) {
  const sorted = [...regions].sort((a, b) => a.y - b.y || a.x - b.x),
    out = [];
  for (const b of sorted) {
    const a = out.at(-1);
    const last = a?.last || a;
    const eligible = (r) =>
      !r.ocr &&
      !r.keep &&
      !r.header &&
      !/\d/.test(allowDates && r.w > width * 0.6
        ? r.text.replace(fullDate, date => english(date) ? "" : date)
        : r.text) &&
      !sensitive(r.text) &&
      r.w > width * 0.32 &&
      r.text.length > 40 &&
      !protectedText(r.text);
    const gap = last ? b.y - (last.y + last.h) : Infinity;
    if (
      a &&
      eligible(b) &&
      eligible(last) &&
      !/[.!?。:]$/.test(last.text.trim()) &&
      !/^\s*[-•\d]/.test(b.text) &&
      Math.abs(last.x - b.x) < last.h * 0.45 &&
      Math.abs(last.h - b.h) < last.h * 0.2 &&
      gap >= -last.h * 0.25 &&
      gap < last.h * 0.65 &&
      a.text.length + b.text.length < 900
    ) {
      const right = Math.max(a.x + a.w, b.x + b.w),
        bottom = Math.max(a.y + a.h, b.y + b.h);
      out[out.length - 1] = {
        ...a,
        w: right - a.x,
        h: bottom - a.y,
        text: a.text + " " + b.text,
        paragraph: true,
        sourceLines: [...(a.sourceLines ?? [a]), b],
        originalHeight: a.originalHeight || a.h,
        last: b,
      };
    } else out.push(b);
  }
  return out;
}

Object.assign(jaTerms, {
  "Tanggal Transaksi": "取引日",
  "Jenis Transaksi": "取引種別",
  Deposito: "定期預金",
  Obligasi: "債券",
  "Pasar Uang": "短期金融市場",
  "Melalui Menu Transfer": "振込メニューから",
  "Melalui Teller": "銀行窓口で",
  "Virtual Account": "バーチャル口座",
  "Saldo (Rp)": "残高（Rp）",
  Reksadana: "投資信託",
  Saham: "株式",
  "Harga Per Unit": "口当たり価格",
  "Nomor Rekening": "口座番号",
  "Tanggal Valuta": "起算日",
  "Tanggal NAB": "基準価額算定日",
});
Object.assign(jaTerms, {
  "Jumlah Unit (Unit)": "保有口数（口）",
  "(Unit)": "（口）",
  Periode: "期間",
  Catatan: "注記",
  "Nama Bank": "銀行名",
  "Jenis Channel Setoran": "入金方法",
  "Cara Melakukan Setoran / Top Up Iuran": "掛金の入金・追加拠出方法",
  "ATM, Mobile Banking & Internet Banking":
    "ATM・モバイルバンキング・ネットバンキング",
  "Kantor Cabang": "支店",
  "Melalui Telle": "銀行窓口で",
  Autodebet: "自動引落し",
  "Virtual Account *)": "バーチャル口座 ※",
  "Melalui Mobile & Internet Banking": "モバイル・ネットバンキングで",
  "Biaya sesuai dengan": "手数料は",
  "ketentuan yang berlaku": "各銀行の規定に",
  "pada Bank": "従います",
  "Biaya - biaya": "手数料一覧",
  "Biaya Pembukaan Rekening": "口座開設手数料",
  "Biaya Administrasi": "管理手数料",
  "Biaya Pengalihan ke DPLK Lain": "他のDPLKへの移管手数料",
  "Biaya Administrasi, Pengelolaan Dana &": "管理・資産運用・",
  "Perubahan Paket Investasi": "運用プラン変更手数料",
  "Biaya Perubahan Paket Investasi (Dapat dilakukan perubahan":
    "運用プラン変更手数料（変更できるのは",
  "Komposisi Paket Investasi": "運用プランの資産構成",
  "Penjelasan Paket Investasi": "運用プランの説明",
  syariah: "シャリア",
  "Untuk Informasi": "お問い合わせ",
  Telepon: "電話",
  Fax: "FAX",
  Email: "メール",
  Website: "ウェブ",
});
const phraseKey = (s) => s.trim().replace(/\s+/g, " ");
// Compare Indonesian dates in their Japanese order only for valid full dates.
function glossaryNumbers(text) {
  return numeric(
    text.replace(
      /\b\d{1,2} [a-z]+ \d{4}\b/gi,
      (date) => japanese(date) ?? date,
    ),
  );
}
export function readGlossary(tsv) {
  const terms = new Map();
  for (const [i, line] of tsv.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const fields = line.split("\t").map(phraseKey);
    if (
      fields.length !== 2 ||
      !fields[0] ||
      !fields[1] ||
      glossaryNumbers(fields[0]) !== glossaryNumbers(fields[1])
    )
      throw Error("Periksa dua kolom dan angka kamus pada baris " + (i + 1));
    terms.set(fields[0], fields[1]);
  }
  return terms;
}

const normalize = (s) =>
  s
    .normalize("NFKC")
    .trim()
    .replace(/[.:,]+$/, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\s*\(\s*/g, "(")
    .replace(/\s*\)/g, ")")
    .toLowerCase();
const glossary = new Map(
  Object.entries(jaTerms).map(([k, v]) => [normalize(k), v]),
);
const months =
  "januari februari maret april mei juni juli agustus september oktober november desember".split(
    " ",
  );
const fullDate = new RegExp(String.raw`\b\d{1,2}\s+(?:${months.join("|")})\s+\d{4}\b`, "gi");
const numeric = (s) =>
  JSON.stringify(s.match(/[+−-]?\d+(?:[.,:/-]\d+)*%?/g) || []);
const enTerms = new Map(Object.entries({
  "Maksimalkan Investasi": "Maximize your investment",
  "DPLK Simponi melalui": "in DPLK Simponi with",
  "Maksimalkan Investasi DPLK Simponi melalui wondr by BNI":
    "Make the most of your DPLK Simponi investment with wondr by BNI",
  "Program Pensiun Iuran Pasti - Syariah": "Sharia-Compliant Defined Contribution Pension Plan",
  "Informasi Untuk Anda": "Information for You",
  "Untuk Informasi": "For more information",
  "Hubungi Layanan 24 Jam BNI Call": "Contact BNI Call 24 hours a day",
  "No Rekening": "Account No.", "Nomor Rekening": "Account Number",
  "Tanggal Lahir": "Date of Birth", "Usia Pensiun Normal": "Normal Retirement Age",
  "Tanggal Pensiun Normal": "Normal Retirement Date", "Tanggal Cetak": "Print Date",
  "Periode Rekening Koran": "Statement Period", Periode: "Period",
  "Ringkasan Saldo": "Balance Summary", "Saldo Awal": "Opening Balance",
  "Saldo Akhir": "Closing Balance", "Total Saldo": "Total Balance",
  "Hasil Pengembangan": "Investment Returns", "Total Hasil Pengembangan": "Total Investment Returns",
  "Porsi Pribadi": "Employee Share", "Porsi Perusahaan": "Employer Share",
  "Iuran Pribadi": "Personal Contributions", "Iuran Perusahaan": "Employer Contributions",
  "Total Akumulasi Iuran": "Total Contributions to Date", "Total Pengalihan Dana": "Total Funds Transferred",
  Pribadi: "Individual", Perusahaan: "Company", Keterangan: "Description",
  "Saldo (Rp)": "Balance (Rp)", Saldo: "Balance", "Jumlah Unit (Unit)": "Units Held (Units)",
  Tanggal: "Date", Jenis: "Type", Transaksi: "Transaction", Akad: "Contract",
  "Tanggal Transaksi": "Transaction Date", "Jenis Transaksi": "Transaction Type",
  "Nilai Transaksi": "Transaction Amount", "Tanggal Valuta": "Value Date",
  "Tanggal NAB": "NAV Date", NAB: "NAV", "Harga Per Unit": "Unit Price",
  "Harga Per Unit (Rp)": "Unit Price (Rp)", "Nilai Transaksi (Rp)": "Amount (Rp)",
  "Biaya Administrasi Kepesertaan": "Membership Administration Fee",
  "Biaya Pengelolaan Dana": "Fund Management Fee", "Biaya Administrasi": "Administration Fee",
  "Biaya Pembukaan Rekening": "Account Opening Fee", "Tanpa Biaya": "Free of Charge",
  "Biaya Pengalihan ke DPLK Lain": "Transfer Fee to Another DPLK",
  Biaya: "Fee", "Biaya - biaya": "Fees", Catatan: "Notes",
  "Nama Bank": "Bank Name", "Jenis Channel Setoran": "Deposit Method",
  "Cara Melakukan Setoran / Top Up Iuran": "How to Make or Top Up Contributions",
  "Kantor Cabang": "Branch", "Melalui Teller": "At the Teller",
  "Melalui Menu Transfer": "Via the Transfer Menu", Autodebet: "Direct Debit",
  "Paket Investasi": "Investment Plan", "Komposisi Paket Investasi": "Asset Allocation",
  "Penjelasan Paket Investasi": "Investment Plan Details",
  "Perubahan Paket Investasi": "Investment Plan Changes",
  Deposito: "Time Deposits", Obligasi: "Bonds", Saham: "Stocks",
  Reksadana: "Mutual Funds", "Pasar Uang": "Money Market Instruments",
  "Deposito Syariah": "Sharia Time Deposits", "Pasar Uang Syariah": "Sharia Money Market Instruments",
  "Obligasi Syariah": "Sukuk", Telepon: "Phone", Halaman: "Page",
}).map(([k, v]) => [normalize(k), v]));

export function english(text, age = false) {
  const key = normalize(text);
  const term = enTerms.get(key);
  if (term && numeric(term) === numeric(text))
    return term + (/:\s*$/.test(text) ? ":" : "");
  const date = key.match(/^(:?\s*)(\d{1,2}) ([a-z]+) (\d{4})$/);
  if (date) {
    const month = months.indexOf(date[3]);
    const d = new Date(Date.UTC(+date[4], month, +date[2]));
    if (month >= 0 && d.getUTCMonth() === month)
      return date[1] + date[2] + " " + d.toLocaleString("en-GB", {month:"long", timeZone:"UTC"}) + " " + date[4];
  }
  if (age && /^:?\s*\d+ tahun$/.test(key)) return key.replace("tahun", "years");
  if (/^halaman \d+$/.test(key)) return key.replace("halaman", "Page");
  if (/^\d+ digit nomor rekening$/.test(key)) return key.replace(" digit nomor rekening", "-digit account number");

  // Translate only complete lists of known instruments, retaining product names.
  const plan = text.trim().match(/^(Simponi [a-z ]+)\s*\((\d+(?:[.,]\d+)?%[^()]+)\)$/i);
  const list = plan ? plan[2] : text.trim();
  if (!/^(?:\d+(?:[.,]\d+)?%\s*)?(?:deposito|pasar uang|obligasi|saham|reksadana)\b/i.test(list)) return;
  const parts = list.split(/(\d+(?:[.,]\d+)?%|,|&|\bdan\/atau\b|\bdan\b|\batau\b)/i);
  const words = [];
  for (const p of parts) {
    const part = p.trim().toLowerCase();
    if (!part) continue;
    if (/^(?:[\d.,]+%|,|&)$/.test(part)) words.push(part);
    else if (/^(?:dan\/atau|dan|atau)$/.test(part))
      words.push(part.replace("dan", "and").replace("atau", "or"));
    else if (/^(deposito|pasar uang|obligasi|saham|reksadana)( syariah)?$/.test(part) && enTerms.has(part))
      words.push(enTerms.get(part));
    else return;
  }
  const result = words.join(" ").replace(/ ,/g, ",");
  if (numeric(result) === numeric(text))
    return plan ? plan[1].trim() + " (" + result + ")" : result;
}

const enHeaders = new Map([
  ["Transaction Date", ["Transaction", "Date"]],
  ["Transaction Type", ["Transaction", "Type"]],
  ["Transaction Amount", ["Transaction", "Amount"]],
  ["Amount (Rp)", ["Amount", "(Rp)"]],
  ["Unit Price (Rp)", ["Unit Price", "(Rp)"]],
  ["Unit Price", ["Unit", "Price"]],
  ["NAV Date", ["NAV", "Date"]],
  ["Value Date", ["Value", "Date"]],
]);
export function japanese(text, age = false) {
  const key = normalize(text),
    term = glossary.get(key);
  // Only this reviewed unit label may introduce a numeral.
  if (term && (numeric(text) === numeric(term) || key === "harga per unit(rp)"))
    return term + (/:\s*$/.test(text) ? "：" : "");
  const page = key.match(/^halaman (\d+)$/);
  if (page) return page[1] + "ページ";
  if (/^([y\d <>=:%.,]+)tahun([\s=:0-9%.,]+)$/.test(key))
    return text.trim().replace(/\s*tahun/i, "年");
  const allocation = text.trim().match(/^([^()]+)\s*\(\s*(\d+%[^()]+)\)$/);
  if (allocation) {
    const list = japanese(allocation[2]);
    if (list) return allocation[1].trim() + "（" + list + "）";
  }
  let m = key.match(/^:?[ ]*(\d+) digit nomor rekening$/);
  if (m) return m[1] + "桁の口座番号";
  m = key.match(
    /^:?\s*(?:(usia|umur|masa kerja|jangka waktu)\s*:?\s*)?(\d+) tahun$/,
  );
  if (m && (m[1] || age)) {
    const prefix = {
      usia: "年齢：",
      umur: "年齢：",
      "masa kerja": "勤続期間：",
      "jangka waktu": "期間：",
    };
    return (
      (prefix[m[1]] || (key.startsWith(":") ? "：" : "")) +
      m[2] +
      (m[1] && !["usia", "umur"].includes(m[1]) ? "年" : "歳")
    );
  }
  m = key.match(/^:?\s*(\d{1,2}) ([a-z]+) (\d{4})$/);
  if (m) {
    const month = months.indexOf(m[2]) + 1,
      d = new Date(Date.UTC(+m[3], month - 1, +m[1]));
    if (month && d.getUTCMonth() === month - 1)
      return m[3] + "年" + month + "月" + m[1] + "日";
  }
  // Translate complete allocation lists only. Preserve quantities and separators.
  if (
    /^(?:\d+(?:[.,]\d+)?%\s*)?(?:deposito|pasar uang|obligasi|saham|reksadana)\b/.test(
      key,
    )
  ) {
    const pieces = key.split(
      /(\d+(?:[.,]\d+)?%|,|&|\bdan\/atau\b|\bdan\b|\batau\b)/,
    );
    const translated = pieces.map(
      (p) =>
        glossary.get(p.trim()) ??
        {
          "dan/atau": "および／または",
          dan: "および",
          atau: "または",
          ",": "、",
        }[p.trim()] ??
        (/^([\d.,]+%|&)?$/.test(p.trim()) ? p.trim() : null),
    );
    if (
      !translated.includes(null) &&
      numeric(translated.join("")) === numeric(text)
    )
      return translated.join("");
  }
}
const identity =
  /^\s*:?\s*(?:jl\.?|jalan|gg\.?|gang|kec\.?|kel\.?|kab\.?|rt|rw|provinsi|alamat|nama(?: nasabah| peserta| lengkap)?(?!\s+bank\b)|pt\.?|cv\.?|kode pos|nomor referensi|no\.? ref)(?:\s|:|$)/i;
function sensitive(text) {
  return (
    identity.test(text) ||
    (/^(?:[A-Z][a-z]+\s+){1,4}[A-Z][a-z]+$/.test(text.trim()) &&
      /^(?:Bapak|Ibu|Sdr)\b/.test(text.trim())) ||
    /^(?=.*\d)[A-Z\d./_-]+$/.test(text.trim())
  );
}
const dateFormats = new Map();
function renderDate(value, target) {
  const [day, name, year] = value.toLowerCase().split(/\s+/);
  const month = months.indexOf(name);
  if (month < 0 || !/^\d{4}$/.test(year) || +year < 1000) return value;
  const date = new Date(Date.UTC(+year, month, +day));
  if (date.getUTCMonth() !== month) return value;
  if (!dateFormats.has(target))
    dateFormats.set(target, new Intl.DateTimeFormat(target === "en" ? "en-GB" : target, {
      calendar: "gregory", numberingSystem: "latn", timeZone: "UTC",
      day: "numeric", month: "long", year: "numeric",
    }));
  return dateFormats.get(target).format(date);
}

const marker = /ZQLOCK[A-Z]{2}QZ/gi;
function copiedPhrase(input, output) {
  const words = s => s.toLowerCase().match(/[\p{L}\p{M}]+/gu) || [];
  const src = words(input.replace(marker, " ")).join(" ");
  const dst = words(output.replace(marker, " "));
  for (let i = 0; i + 4 <= dst.length; i++) {
    const phrase = dst.slice(i, i + 4).join(" ");
    if (phrase.length >= 18 && (" " + src + " ").includes(" " + phrase + " "))
      return true;
  }
  return false;
}

// Retry only plain text. No number, product code or date goes to the model.
async function retryParts(masked, translate) {
  const pieces = masked.split(/(ZQLOCK[A-Z]{2}QZ|[;!?。！？]+\s*|[.,]\s+)/g);
  if (pieces.length === 1) {
    const words = masked.trim().split(/\s+/);
    if (words.length < 8) throw Error("Periksa terjemahan");
    const middle = Math.floor(words.length / 2);
    pieces.splice(0, 1, words.slice(0, middle).join(" "), " ", words.slice(middle).join(" "));
  }
  if (pieces.length > 41) throw Error("Terlalu banyak bagian");
  for (let i = 0; i < pieces.length; i += 2) {
    const part = pieces[i].trim();
    if (!/\p{L}/u.test(part)) continue;
    const translated = (await translate(part)).trim();
    if (!/\p{L}/u.test(translated) || /ZQLOCK|\p{N}/iu.test(translated))
      throw Error("Data berubah");
    pieces[i] = pieces[i].replace(part, () => translated);
  }
  return pieces.join("").trim();
}

export async function safeTranslate(
  text,
  translate,
  source,
  target,
  age = false,
) {
  const ja = source === "id" && target === "ja";
  const exact = ja ? japanese(text, age) : source === "id" && target === "en" && english(text, age);
  if (exact) return exact;
  if (!translate) return text;
  if (protectedText(text) || sensitive(text)) return text;
  if (/ZQLOCK/i.test(text)) return text;
  const locked = [];
  // Keep full dates together so the model cannot change the month.
  const mask =
    /[①-⑳]|(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:PT\.?\s+Bank Negara Indonesia(?:\s+\(Persero\))?(?:\s+Tbk)?|Simponi (?:Likuid|Moderat|Berimbang|Progresif)(?: Plus| Syariah)?|Wakalah Bil Ujrah|wondr by BNI|DPLK BNI|BNI)\b|\bRp\.?\s*[+−-]?\d+(?:[.,]\d+)*%?|\b(?=[a-z\d._/-]*\d)(?=[a-z\d._/-]*[a-z])[a-z\d._/-]+\b|[+−-]?\d+(?:[.,:/-]\d+)*%?/gi;
  const pattern = source === "id" ? new RegExp(fullDate.source + "|" + mask.source, "gi") : mask;
  const compact = text.replace(pattern,
    (v) => {
      const key =
        "ZQLOCK" +
        String.fromCharCode(
          65 + Math.floor(locked.length / 26),
          65 + (locked.length % 26),
        ) +
        "QZ";
      locked.push({ key, original: v, v: source === "id" && /^\d{1,2}\s/.test(v) ? renderDate(v, target) : v });
      return key;
    },
  );
  const masked = compact.replace(marker, " $& ").replace(/ +/g, " ");
  const restore = (result, localized) => {
    let index = 0;
    const output = result.replace(marker, key => {
      const item = locked[index++];
      if (!item || key.toUpperCase() !== item.key) throw Error("Urutan data berubah");
      return localized ? item.v : item.original;
    });
    if (index !== locked.length || !output || /ZQLOCK/i.test(output))
      throw Error("Data berubah");
    return output;
  };
  const validate = result => {
    // Validate with source dates before allowing locale-specific date order.
    if (!/\p{L}/u.test(result.replace(marker, "")) ||
        numeric(restore(result, false)) !== numeric(text) ||
        /\p{N}/u.test(result.replace(marker, "")) ||
        copiedPhrase(masked, result))
      throw Error("Periksa terjemahan");
    return restore(result, true);
  };
  if (!/\p{L}/u.test(masked.replace(marker, "")))
    return restore(compact, true);
  const canRetry = locked.length || /[;!?。！？]|[.,]\s/.test(masked) ||
    masked.trim().split(/\s+/).length >= 8;
  let output;
  try {
    const result = (await translate(masked)).trim();
    if (result === masked.trim()) {
      if (!canRetry) return text;
      throw Error("Teks tidak berubah");
    }
    output = validate(result);
  } catch (error) {
    if (error.code === "MODEL_LOAD") throw error;
    if (!canRetry) throw error;
    const retry = await retryParts(masked, translate);
    if (retry === masked.trim()) return text;
    output = validate(retry);
  }
  if (ja && !/[ぁ-んァ-ヶ一-龯]/u.test(output)) return text;
  return output;
}
const center = (b) => b.x + b.w / 2;
export function structure(regions, ja, en = false) {
  const used = new Set(),
    out = [];
  for (const a of [...regions].sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (used.has(a)) continue;
    if (
      !(ja && japanese(a.text)) &&
      regions.some(
        (b) =>
          /^(?:kepada yth|yth|alamat|nama nasabah|nama peserta)[.,: ]*$/i.test(
            b.text.trim(),
          ) &&
          Math.abs(b.x - a.x) < a.h &&
          a.y > b.y &&
          a.y - b.y < 4.5 * b.h,
      )
    )
      a.keep = true;
    const row = regions
      .filter((b) => b.x + b.w <= a.x + 2 && Math.abs(b.y - a.y) < a.h * 0.55)
      .sort((u, v) => v.x - u.x);
    const label = row.find((b) => /\p{L}/u.test(b.text));
    if (
      label &&
      /^(?:nama(?!\s+bank\b)|alamat|no\.? ref|kode referensi)\b/i.test(
        label.text.trim(),
      )
    )
      a.keep = true;
    if (label && /\b(usia|umur)\b/i.test(label.text)) a.age = true;
    if ((ja || en) && /^(tanggal|jenis|harga|nilai)$/i.test(a.text.trim())) {
      const b = regions
        .filter(
          (b) =>
            !used.has(b) &&
            b.y > a.y + a.h * 0.65 &&
            b.y < a.y + a.h * 2.5 &&
            (Math.abs(center(a) - center(b)) < a.h * 0.75 ||
              Math.abs(a.x - b.x) < a.h * 0.2) &&
            Math.abs(a.h - b.h) < a.h * 0.3,
        )
        .sort((u, v) => u.y - v.y)[0];
      if (b && !a.keep && !b.keep && (en ? enHeaders.has(english(a.text + " " + b.text)) : glossary.has(normalize(a.text + " " + b.text)))) {
        // Keep the gap untouched so that rules and shading survive.
        used.add(b);
        out.push({
          ...a,
          text: a.text + " " + b.text,
          second: b,
          header: true,
        });
        continue;
      }
    }
    out.push(a);
  }
  return out;
}
function intersects(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w &&
    a.y < b.y + b.h && b.y < a.y + a.h;
}

export function ocrLines(lines, canvas, scale, source) {
  const boxes = [];
  for (const { text, bbox, confidence } of lines) {
    if (!text?.trim() || !bbox || !(confidence >= 65)) continue;
    const b = bounds(bbox.x0 / scale, bbox.y0 / scale,
      (bbox.x1 - bbox.x0) / scale, (bbox.y1 - bbox.y0) / scale, canvas);
    if (b.w <= 1 || b.h <= 1 || b.h >= canvas.height * 0.1) continue;
    const clean = text.trim();
    boxes.push({ ...b, ocr: true, confidence,
      text: ["ja", "zh", "zh-TW"].includes(source)
        ? clean.replace(/([\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー])\s+(?=[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー])/gu, "$1")
        : clean });
  }
  return boxes;
}

// Prefer two distinct labels over one line drawn across a column gap.
export function mergeOCR(normal, sparse) {
  const selected = [];
  for (const line of normal) {
    const matches = sparse.filter(b => intersects(line, b));
    const split = matches.some(a => matches.some(b =>
      a.x + a.w + line.h < b.x && Math.abs(a.y - b.y) < line.h * 0.5));
    const numbers = matches.slice().sort((a,b) => a.x - b.x).map(b => b.text).join(" ");
    if (numeric(line.text) === numeric(numbers) &&
        line.text.match(/[①-⑳]/g)?.join("") === numbers.match(/[①-⑳]/g)?.join("") &&
        (split || (matches.length === 1 && matches[0].confidence > line.confidence &&
        matches[0].w >= line.w * 0.9 && matches[0].w <= line.w * 1.1))) continue;
    selected.push(line);
  }
  for (const line of sparse)
    if (!selected.some(b => intersects(line, b))) selected.push(line);
  return selected;
}

async function readImage(worker, image, source, enhanced, status, review) {
  const read = async (input, mode, scale) => {
    const { data } = await worker.recognize(input, { tessedit_pageseg_mode: mode });
    const lines = data.lines || [];
    if (lines.some(l => l.confidence < 65 && /\p{L}/u.test(l.text))) review();
    return ocrLines(lines, image, scale, source);
  };
  const normal = await read(image, "3", 1);
  if (!enhanced) return normal;
  status("OCR lanjutan · Membaca label kecil dan kolom terpisah…");
  const zoom = document.createElement("canvas");
  const scale = Math.min(2, 4200 / Math.max(image.width, image.height),
    Math.sqrt(10000000 / (image.width * image.height)));
  zoom.width = Math.round(image.width * scale);
  zoom.height = Math.round(image.height * scale);
  try {
    const ctx = zoom.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.filter = "grayscale(1) contrast(125%)";
    ctx.drawImage(image, 0, 0, zoom.width, zoom.height);
    return mergeOCR(normal, await read(zoom, "11", scale));
  } finally {
    zoom.width = zoom.height = 0;
  }
}

export async function translatePdf(
  buffer,
  translate,
  source,
  target,
  status,
  progress,
  mixedOCR = false,
  custom = new Map(),
) {
  const pdfjs =
    await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.mjs");
  const { PDFDocument } =
    await import("https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm");
  pdfjs.GlobalWorkerOptions.workerSrc =
    "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.mjs";
  const input = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
  }).promise;
  const output = await PDFDocument.create();
  let ocr;
  let count = 0;
  const reviewPages = new Set();
  let skipped = 0;
  let unchanged = 0;
  const cache = new Map();
  try {
    for (let i = 1; i <= input.numPages; i++) {
      status("Menyiapkan halaman " + i + " / " + input.numPages);
      const page = await input.getPage(i),
        base = page.getViewport({ scale: 1 }),
        scale = Math.min(3, 3000 / Math.max(base.width, base.height)),
        v = page.getViewport({ scale });
      const c = document.createElement("canvas");
      c.width = Math.ceil(v.width);
      c.height = Math.ceil(v.height);
      const ctx = c.getContext("2d", { willReadFrequently: true });
      try {
        await page.render({ canvasContext: ctx, viewport: v }).promise;
        const tc = await page.getTextContent();
        let regions = [];
        for (const item of tc.items) {
          if (!item.str || !item.str.trim()) continue;
          const m = pdfjs.Util.transform(v.transform, item.transform),
            h = Math.hypot(m[2], m[3]);
          if (Math.abs(m[1]) > h * 0.15 || Math.abs(m[2]) > h * 0.15) continue;
          const b = bounds(m[4], m[5] - h, item.width * scale, h * 1.15, c);
          if (b.w > 1 && b.h > 1)
            regions.push({
              ...b,
              text: item.str,
              bold: /bold/i.test(
                tc.styles[item.fontName]?.fontFamily || item.fontName,
              ),
              center: false,
            });
        }
        const scan =
          regions
            .map((r) => r.text)
            .join("")
            .trim().length < 5;
        if (scan || mixedOCR) {
          if (!ocr) {
            status("Mengunduh model OCR lokal…");
            const { createWorker } =
              await import("https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/+esm");
            ocr = await createWorker(OCR[source] || "eng", 1, {
              workerPath:
                "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js",
              corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1",
              logger: (m) =>
                status(
                  "OCR " +
                    m.status +
                    " " +
                    Math.round((m.progress || 0) * 100) +
                    "%",
                ),
            });
          }
          status("OCR halaman " + i);
          let image = c;
          if (!scan) {
            image = document.createElement("canvas");
            image.width = c.width;
            image.height = c.height;
            const mask = image.getContext("2d");
            mask.drawImage(c, 0, 0);
            mask.fillStyle = "white";
            for (const b of regions)
              mask.fillRect(b.x - 3, b.y - 3, b.w + 6, b.h + 6);
          }
          const scanned = await readImage(ocr, image, source, mixedOCR, status,
            () => reviewPages.add(i));
          for (const b of scanned) {
            if (regions.some(r => intersects(r, b))) continue;
            const sample = profile(ctx, b);
            // Dense lettering on white paper has many anti-aliased edge pixels.
            if (sample.uniform <= 0.6 && !(mixedOCR && b.confidence >= 85 &&
                sample.paper >= 0.5 && sample.uniform >= 0.42)) {
              reviewPages.add(i);
              continue;
            }
            regions.push(b);
          }
        }
        const ja = source === "id" && target === "ja";
        const en = source === "id" && target === "en";
        const original = regions;
        regions = mergeProse(structure(regions, ja, en), c.width, source === "id");
        const translated = [];
        for (let [j, b] of regions.entries()) {
          if (
            !/\p{L}/u.test(b.text) ||
            b.keep ||
            ((protectedText(b.text) || sensitive(b.text)) &&
              !(ja && japanese(b.text, b.age)) && !(en && english(b.text, b.age)))
          )
            continue;
          if (
            b.second &&
            !en && b.second.w > b.w &&
            !/^(harga|tanggal nab)/i.test(b.text)
          ) {
            const first = b;
            b = { ...b.second, second: first, header: true, text: first.text };
          }
          const p = profile(ctx, b);
          b.ink = p.ink;
          b.bg = p.bg;
          b.clean = cleanBox(ctx, b, original, c);
          if (b.second) {
            const q = b.second;
            const qp = profile(ctx, q);
            b.second = {
              ...q,
              clean: cleanBox(ctx, q, original, c),
              ink: qp.ink,
              bg: qp.bg,
              center: true,
              fontSize: (q.h / 1.15) * 0.92,
            };
          }
          b.align = alignment(b, original, c.width);
          b.center = b.align === "center";
          b.fontSize = b.ocr
            ? b.h * 0.95
            : ((b.originalHeight || b.h) / 1.15) * 0.92;

          status(
            "Halaman " +
              i +
              "/" +
              input.numPages +
              " — teks " +
              (j + 1) +
              "/" +
              regions.length,
          );
          const key = JSON.stringify([b.text, !!b.age]);
          if (!cache.has(key)) {
            let s;
            try {
              s =
                custom.get(phraseKey(b.text)) ??
                (await safeTranslate(b.text, translate, source, target, b.age));
            } catch (e) {
              if (e.code === "MODEL_LOAD") throw e;
              s = null;
            }
            cache.set(key, s);
          }
          const text = cache.get(key);
          // A bad translation or an oversized paragraph must not discard
          // valid neighbouring lines. Retry their original boxes independently.
          if (b.sourceLines && (!text || text.trim() === b.text.trim() ||
              !paint(ctx, b, text, target, true))) {
            regions.push(...b.sourceLines);
            continue;
          }
          if (text === null) {
            skipped++;
            reviewPages.add(i);
          }
          if (text && text.trim() !== b.text.trim()) translated.push([b, text]);
          else {
            unchanged++;
            reviewPages.add(i);
          }
        }
        balanceRows(ctx, translated);
        // Never paint over a separate numeric cell or a protected identity.
        const guards = original.filter(
          (r) =>
            r.keep ||
            sensitive(r.text) ||
            (!/\p{L}/u.test(r.text) && /\d/.test(r.text)),
        );
        const overlaps = (a, b) =>
          a.x < b.x + b.w &&
          b.x < a.x + a.w &&
          a.y < b.y + b.h &&
          b.y < a.y + a.h;
        for (const [b, text] of translated) {
          if (
            guards.some(
              (r) =>
                overlaps(b.clean, r) ||
                (b.second && overlaps(b.second.clean, r)),
            )
          ) {
            skipped++;
            reviewPages.add(i);
            unchanged++;
            continue;
          }
          // Fit both lines before erasing either source string.
          const split =
            b.second &&
            (en ? enHeaders.get(text) : text === "基準価額算定日"
              ? ["基準価額", "算定日"]
              : text === "1口当たり価格（Rp）"
                ? ["1口当たり", "価格（Rp）"]
                : null);
          if (
            split &&
            paint(ctx, b, split[0], target, true) &&
            paint(ctx, b.second, split[1], target, true)
          ) {
            paint(ctx, b, split[0], target);
            paint(ctx, b.second, split[1], target);
            count++;
          } else if (paint(ctx, b, text, target)) {
            if (b.second) {
              const q = b.second;
              clearText(ctx, q.clean, q.bg);
            }
            count++;
          } else {
            skipped++;
            reviewPages.add(i);
            unchanged++;
          }
        }
        const png = await new Promise((resolve, reject) =>
          c.toBlob(
            (b) => (b ? resolve(b) : reject(Error("Gagal render PDF"))),
            "image/png",
          ),
        );
        const image = await output.embedPng(await png.arrayBuffer());
        const out = output.addPage([base.width, base.height]);
        out.drawImage(image, {
          x: 0,
          y: 0,
          width: base.width,
          height: base.height,
        });
        progress(i, input.numPages);
      } finally {
        c.width = c.height = 0;
        page.cleanup();
      }
    }
    if (!count)
      throw Error(
        "Tidak ada teks yang berhasil diganti. Periksa bahasa asal atau kualitas PDF.",
      );
    return {
      pages: input.numPages,
      reviewPages: [...reviewPages],
      bytes: await output.save(),
      translated: count,
      skipped,
      unchanged,
    };
  } finally {
    try {
      await ocr?.terminate();
    } finally {
      await input.destroy();
    }
  }
}
