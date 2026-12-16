const $ = (id) => document.getElementById(id);
const status = (s) => ($("status").textContent = s);
status("Siap. Pilih dokumen dan bahasa.");
const progress = (n, total) => {
  $("progress").max = Math.max(total, 1);
  $("progress").value = n;
  status("Menerjemahkan " + n + " / " + total);
};
let activeUrl;
function download(bytes, name, type) {
  if (!(bytes instanceof Uint8Array) && !(bytes instanceof ArrayBuffer))
    throw Error(
      "Data hasil tidak valid; file tidak diunduh. Muat ulang aplikasi.",
    );
  const blob = new Blob([bytes], { type });
  if (!blob.size) throw Error("File hasil kosong.");
  if (activeUrl) URL.revokeObjectURL(activeUrl);
  activeUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = activeUrl;
  a.download = name;
  a.textContent =
    "Unduh ulang " + name + " (" + Math.ceil(blob.size / 1024) + " KB)";
  a.style.display = "block";
  a.style.marginTop = "12px";
  $("result").append(a);
  if (type === "application/pdf") {
    const view = document.createElement("a");
    view.href = activeUrl;
    view.target = "_blank";
    view.rel = "noopener";
    view.textContent = "Buka PDF hasil";
    view.style.display = "block";
    $("result").append(view);
  }
  a.click();
}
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
      await import("/local.mjs?v=12");
    const dictionary = $("engine").value === "dictionary";
    if (dictionary && (source !== "id" || target !== "ja" || ext !== "pdf"))
      throw Error("Kamus hanya untuk PDF Indonesia → Jepang.");
    engine = dictionary
      ? { translate: null }
      : await createTranslator(source, target, $("engine").value, status);
    const base = file.name.replace(/\.[^.]+$/, "") + "_" + target;
    if (ext === "xlsx") {
      const out = await translateWorkbook(
        await file.arrayBuffer(),
        engine.translate,
        progress,
      );
      download(
        out,
        base + ".xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      status("Selesai. Periksa formula, format dan hasil terjemahan.");
    } else {
      const { translatePdf, readGlossary } =
        await import("/pdf-overlay.mjs?v=12");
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
      download(bytes, base + ".pdf", "application/pdf");
      status(
        (dictionary ? "Terjemahan parsial dengan kamus. " : "") +
          "PDF diunduh. " +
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
  } catch (err) {
    status(err.message || String(err));
  } finally {
    await engine?.close?.();
    $("go").disabled = false;
  }
});
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch(() => {});
