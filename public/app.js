const $ = (id) => document.getElementById(id);
const status = (s) => ($("status").textContent = s);
status("Siap. Pilih dokumen dan bahasa.");
const progress = (n, total) => {
  $("progress").max = Math.max(total, 1);
  $("progress").value = n;
  status("Menerjemahkan " + n + " / " + total);
};
const checkout = import("/checkout.mjs?v=13");
checkout
  .then((m) => m.restore())
  .catch(() =>
    status("Penyimpanan lokal tidak tersedia. Aktifkan sebelum membayar."),
  );
$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = $("file").files[0],
    source = $("source").value,
    target = $("lang").value;
  if (!file || !file.size || file.size > 10485760) {
    status("Pilih file 1 byte–10 MB.");
    return;
  }
  if (source === target) {
    status("Pilih bahasa tujuan berbeda.");
    return;
  }
  const ext = file.name.split(".").pop().toLowerCase();
  if (!["xlsx", "pdf"].includes(ext)) {
    status("Format belum didukung.");
    return;
  }
  $("go").disabled = true;
  $("result").replaceChildren();
  $("progress").value = 0;
  let engine;
  try {
    status("Menyiapkan model AI lokal…");
    const { createTranslator, translateWorkbook } =
      await import("/local.mjs?v=13");
    const dictionary = $("engine").value === "dictionary";
    if (dictionary && (source !== "id" || target !== "ja" || ext !== "pdf"))
      throw Error("Kamus hanya untuk PDF Indonesia → Jepang.");
    engine = dictionary
      ? { translate: null }
      : await createTranslator(source, target, $("engine").value, status);
    const base = file.name.replace(/\.[^.]+$/, "") + "_" + target;
    if (ext === "xlsx") {
      let changed = false;
      const out = await translateWorkbook(
        await file.arrayBuffer(),
        async (text) => {
          const value = await engine.translate(text);
          if (value.trim() && value.trim() !== text.trim()) changed = true;
          return value;
        },
        progress,
      );
      if (!changed)
        throw Error("Tidak ada teks Excel yang berubah. Tidak dikenai biaya.");
      const { default: JSZip } =
        await import("https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm");
      const zip = await JSZip.loadAsync(out);
      const sheets = zip.file(/^xl\/worksheets\/[^/]+\.xml$/).length;
      if (!sheets) throw Error("Worksheet tidak ditemukan.");
      await (
        await checkout
      ).offer(
        out,
        base + ".xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sheets,
        "Excel selesai. Rumus dipertahankan.",
      );
      status("Terjemahan selesai. Periksa tagihan di bawah.");
    } else {
      const { translatePdf, readGlossary } =
        await import("/pdf-overlay.mjs?v=13");
      const out = await translatePdf(
        await file.arrayBuffer(),
        engine.translate,
        source,
        target,
        status,
        progress,
        $("ocr").checked,
        readGlossary((await $("terms").files[0]?.text()) ?? ""),
      );
      const bytes = out instanceof Uint8Array ? out : out?.bytes;
      if (
        !(bytes instanceof Uint8Array) ||
        bytes.length < 100 ||
        new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"
      )
        throw Error("Ekspor PDF tidak valid; unduhan dibatalkan.");
      const { PDFDocument } =
        await import("https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm");
      const validated = await PDFDocument.load(bytes);
      if (validated.getPageCount() !== out.pages)
        throw Error("Jumlah halaman PDF berubah.");
      await (
        await checkout
      ).offer(
        bytes,
        base + ".pdf",
        "application/pdf",
        out.pages,
        (dictionary ? "Terjemahan parsial dengan kamus. " : "") +
          "PDF siap. " +
          (out.translated ?? "—") +
          " area diterjemahkan, " +
          (out.unchanged ?? "—") +
          " area tidak berubah (termasuk " +
          (out.skipped ?? "—") +
          " perlu ditinjau). " +
          (out.reviewPages.length
            ? "Periksa halaman " + out.reviewPages.join(", ") + ". "
            : "") +
          "Periksa teks yang masih asli, angka dan layout.",
      );
    }
    status("Periksa cakupan terjemahan dan tagihan sebelum membayar.");
  } catch (err) {
    status(err.message || String(err));
  } finally {
    await engine?.close?.();
    $("go").disabled = false;
  }
});
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch(() => {});
