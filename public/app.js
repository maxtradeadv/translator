const $ = (id) => document.getElementById(id);
const status = (s) => ($("status").textContent = s);
const excelExtensions = new Set(["xlsx", "xlsm", "xlsb", "xls", "xltx", "xltm", "xlt", "csv"]);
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
function retryDownload(message) {
  status("Unduhan dijeda.");
  $("retryDetail").textContent = message;
  $("retryPanel").hidden = false;
  $("retryDetail").focus();
  return new Promise(resolve => {
    const finish = retry => {
      $("retryPanel").hidden = true;
      $("retry").onclick = $("stop").onclick = null;
      resolve(retry);
    };
    $("retry").onclick = () => finish(true);
    $("stop").onclick = () => finish(false);
  });
}

function beginSession() {
  let active = true, lock, pending = false;
  async function keepAwake() {
    if (!active || document.hidden || pending || !navigator.wakeLock || (lock && !lock.released)) return;
    pending = true;
    try {
      const next = await navigator.wakeLock.request("screen");
      if (active && !document.hidden) lock = next;
      else await next.release();
    } catch {
      // Screen wake lock is optional and may be denied in battery saver mode.
    } finally {
      pending = false;
    }
  }
  document.addEventListener("visibilitychange", keepAwake);
  keepAwake();
  $("go").textContent = "Sedang memproses…";
  const controls = $("form").querySelectorAll("input, select, button");
  for (const control of controls) control.disabled = true;
  return () => {
    active = false;
    document.removeEventListener("visibilitychange", keepAwake);
    lock?.release().catch(() => {});
    $("go").textContent = "Terjemahkan";
    for (const control of controls) control.disabled = false;
  };
}

$("file").addEventListener("change", () => {
  const ext = $("file").files[0]?.name.split(".").pop().toLowerCase();
  $("ocr").closest("label").hidden = excelExtensions.has(ext);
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
  if (!excelExtensions.has(ext) && ext !== "pdf") {
    status("Format belum didukung.");
    return;
  }
  const endSession = beginSession();
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  $("result").replaceChildren();
  $("progress").value = 0;
  let engine;
  try {
    status("Menyiapkan penerjemah…");
    const { createTranslator, translateSpreadsheet } =
      await import("/local.mjs?v=15.0");
    engine = await createTranslator(source, target, status, undefined, retryDownload);
    // Prime the same Japanese → Indonesian engine before processing PDF fragments.
    if (source === "ja" && target === "id") {
      try {
        await engine.translate("おはようございます。");
      } catch (error) {
        if (error.code === "MODEL_LOAD") throw error;
      }
    }
    const base = file.name.replace(/\.[^.]+$/, "") + "_" + target;
    if (excelExtensions.has(ext)) {
      let changed = false, skipped = 0;
      const out = await translateSpreadsheet(
        await file.arrayBuffer(),
        ext,
        async (text) => {
          let value;
          try {
            value = await engine.translate(text);
          } catch (error) {
            if (error.code !== "SEGMENT_FAILED") throw error;
            skipped++;
            return text;
          }
          if (!value?.trim()) {
            skipped++;
            return text;
          }
          if (value.trim() && value.trim() !== text.trim()) changed = true;
          return value;
        },
        progress,
      );
      if (!changed)
        throw Error("Tidak ada teks Excel yang berubah. Tidak dikenai biaya.");
      const mime = {
        xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
        xltx: "application/vnd.openxmlformats-officedocument.spreadsheetml.template",
        xltm: "application/vnd.ms-excel.template.macroEnabled.12",
        csv: "text/csv;charset=utf-8",
      }[out.extension] || "application/octet-stream";
      await offer(
        out.bytes,
        base + "." + out.extension,
        mime,
        out.sheets,
        "Excel selesai. " + out.translated + " bagian teks diproses. " + out.note +
          (skipped ? " Periksa " + skipped + " bagian teks yang gagal diterjemahkan." : ""),
      );
    } else {
      const { translatePdf } = await import("/pdf-overlay.mjs?v=15.0");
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
    endSession();
    await engine?.close?.();
  }
});
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch(() => {});
