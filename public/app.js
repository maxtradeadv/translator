const $ = (id) => document.getElementById(id);
const status = (s) => ($("status").textContent = s);
let freeDownloads = false;
let downloadUrl;
async function configure() {
  const response = await fetch("/api/config", { cache: "no-store" });
  if (!response.ok) throw Error();
  const config = await response.json();
  if (typeof config.freeDownloads !== "boolean") throw Error();
  freeDownloads = config.freeDownloads;
  $("trial").hidden = !freeDownloads;
  $("pricing").hidden = $("payment").hidden = freeDownloads;
  $("go").disabled = false;
  status("Siap. Pilih dokumen dan bahasa.");
}
configure().catch(() => status("Gagal memuat pengaturan. Muat ulang halaman."));

async function offer(bytes, name, type, count, summary) {
  if (!freeDownloads)
    return (await checkout).offer(bytes, name, type, count, summary);
  const note = document.createElement("p");
  note.textContent = summary;
  const link = document.createElement("a");
  downloadUrl = URL.createObjectURL(new Blob([bytes], { type }));
  link.href = downloadUrl;
  link.download = name;
  link.className = "download";
  link.textContent = "↓ Unduh gratis · " + name;
  $("result").append(note, link);
}
const progress = (n, total) => {
  $("progress").max = Math.max(total, 1);
  $("progress").value = n;
  status("Menerjemahkan " + n + " / " + total);
};
const checkout = import("/checkout.mjs?v=13");
checkout
  .then((m) => m.restore())
  .catch(() =>
    status("Pesanan lama tidak dapat dimuat."),
  );
$("file").addEventListener("change", () => {
  $("ocr").closest("label").hidden = /[.]xlsx$/i.test($("file").files[0]?.name || "");
});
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
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  $("result").replaceChildren();
  $("progress").value = 0;
  let engine;
  try {
    status("Menyiapkan penerjemah…");
    const { createTranslator, translateWorkbook } =
      await import("/local.mjs?v=14.5");
    engine = await createTranslator(source, target, status);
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
      await offer(
        out,
        base + ".xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sheets,
        "Excel selesai. Rumus dipertahankan.",
      );
    } else {
      const { translatePdf } = await import("/pdf-overlay.mjs?v=14.5");
      const out = await translatePdf(
        await file.arrayBuffer(),
        engine.translate,
        source,
        target,
        status,
        progress,
        $("ocr").checked,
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
      await offer(
        bytes,
        base + ".pdf",
        "application/pdf",
        out.pages,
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
    status(freeDownloads ? "Terjemahan selesai. Unduh hasil sebelum menutup halaman atau menerjemahkan lagi." : "Periksa cakupan terjemahan dan tagihan sebelum membayar.");
  } catch (err) {
    status(err.message || String(err));
  } finally {
    await engine?.close?.();
    $("go").disabled = false;
  }
});
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch(() => {});
