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
  $("go").disabled = $("checkEngine").disabled = false;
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
  $("ocr").closest("label").hidden = /[.]xlsx$/i.test($("file").files[0]?.name || "");
});
// Keep only a verified engine for the next job. Never cache document input.
let prepared;
async function releasePrepared() {
  const previous = prepared;
  prepared = undefined;
  await previous?.engine.close();
}
for (const field of ["source", "lang"])
  $(field).addEventListener("change", releasePrepared);

$("checkEngine").addEventListener("click", async () => {
  const source = $("source").value, target = $("lang").value;
  if (source === target) return status("Pilih bahasa tujuan berbeda.");
  const finish = beginSession();
  const nativeInfo = globalThis.Translator
    ? "API penerjemah browser tersedia."
    : "API penerjemah browser tidak tersedia. Aplikasi memakai OPUS.";
  let engine;
  try {
    await releasePrepared();
    const { createTranslator } = await import("/local.mjs?v=14.9");
    engine = await createTranslator(source, target, status);
    const sample = { ja:"おはようございます。", en:"Good morning.", id:"Selamat pagi.",
      zh:"早上好。", "zh-TW":"早安。", ko:"좋은 아침입니다.", de:"Guten Morgen.",
      ar:"صباح الخير", ru:"Доброе утро.", th:"สวัสดีตอนเช้า", vi:"Chào buổi sáng.",
      fr:"Bonjour.", es:"Buenos días." }[source];
    const result = (await engine.translate(sample)).trim();
    if (result && result !== sample) {
      prepared = {source, target, engine};
      engine = undefined;
    }
    status(nativeInfo + "\n" + (prepared
      ? "Uji berhasil. " + sample + " → " + result + "\nMesin siap untuk dokumen berikutnya di tab ini."
      : "Mesin aktif, tetapi kalimat uji tidak berubah."));
  } catch (err) {
    status("Uji gagal · " + nativeInfo + "\n" + err.message);
  } finally {
    finish();
    $("status").scrollIntoView({block:"nearest"});
    await engine?.close?.();
  }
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
  const endSession = beginSession();
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  $("result").replaceChildren();
  $("progress").value = 0;
  let engine;
  try {
    status("Menyiapkan penerjemah…");
    const { createTranslator, translateWorkbook } =
      await import("/local.mjs?v=14.9");
    if (prepared?.source === source && prepared.target === target) {
      engine = prepared.engine;
      prepared = undefined;
      status("Menggunakan penerjemah yang sudah diuji…");
    } else {
      await releasePrepared();
      engine = await createTranslator(source, target, status, undefined, retryDownload);
    }
    const base = file.name.replace(/\.[^.]+$/, "") + "_" + target;
    if (ext === "xlsx") {
      let changed = false, skipped = 0;
      const out = await translateWorkbook(
        await file.arrayBuffer(),
        async (text) => {
          let value;
          try {
            value = await engine.translate(text);
          } catch (error) {
            if (error.code !== "SEGMENT_FAILED") throw error;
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
        "Excel selesai. Rumus dipertahankan." +
          (skipped ? " Periksa " + skipped + " bagian teks yang gagal diterjemahkan." : ""),
      );
    } else {
      const { translatePdf } = await import("/pdf-overlay.mjs?v=14.9");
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
