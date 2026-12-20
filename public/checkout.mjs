const money = (n) => "Rp" + n.toLocaleString("id-ID");
const hex = (a) =>
  Array.from(a, (x) => x.toString(16).padStart(2, "0")).join("");
const random = () => crypto.getRandomValues(new Uint8Array(32));
const pending = document.getElementById("orders");
function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("translator-orders", 1);
    r.onupgradeneeded = () =>
      r.result.createObjectStore("orders", { keyPath: "id" });
    r.onerror = () =>
      reject(Error("Aktifkan penyimpanan browser untuk memulihkan hasil."));
    r.onsuccess = () => resolve(r.result);
  });
}
async function local(method, value) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction("orders", "readwrite");
    const req = tx.objectStore("orders")[method](value);
    tx.oncomplete = () => {
      d.close();
      resolve(req.result);
    };
    tx.onabort = () => {
      d.close();
      reject(Error("Penyimpanan lokal tidak cukup."));
    };
  });
}
async function post(path, body) {
  const r = await fetch("/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const result = await r.json();
  if (!r.ok) throw Error(result.error || "Pembayaran belum tersedia.");
  return result;
}
const aes = (key, mode) =>
  crypto.subtle.importKey("raw", key, "AES-GCM", false, [mode]);
export async function offer(bytes, name, type, count, summary) {
  const item = { bytes, name, type, count, summary };
  show(item);
}
function show(item) {
  const { name, type, count, summary } = item;
  const normal = count * 2900,
    total = normal - Math.floor(count / 5) * 2175;
  const card = document.createElement("section");
  card.className = "invoice";
  card.innerHTML =
    '<strong></strong><p></p><small></small><div class="price"><s></s> <b></b></div><div role="status"></div><button type="button">Bayar via GoPay / QRIS</button><button type="button" class="secondary">Hapus dari perangkat</button>';
  const [pay, remove] = card.querySelectorAll("button");
  const msg = card.querySelector("[role=status]");
  card.querySelector("strong").textContent = name;
  card.querySelector("p").textContent = summary;
  card.querySelector("small").textContent =
    count +
    " lembar × Rp2.900" +
    (normal > total
      ? " · Diskon 15% per 5 lembar · Hemat " + money(normal - total)
      : "");
  if (normal > total) card.querySelector("s").textContent = money(normal);
  card.querySelector("b").textContent = money(total);
  pending.prepend(card);
  let timer,
    checking = false,
    blobUrl;
  const identity = () => ({ id: item.id, secret: item.secret });
  const stop = () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
  };
  remove.onclick = async () => {
    if (
      !confirm(
        "Hapus hasil ini? Pembayaran tidak dibatalkan. File yang dihapus tidak dapat dipulihkan.",
      )
    )
      return;
    stop();
    if (item.id) await local("delete", item.id);
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    card.remove();
  };
  async function check() {
    if (checking || document.hidden || blobUrl || !card.isConnected) return;
    checking = true;
    try {
      const data = await post("status", identity());
      if (data.total !== total) throw Error("Nominal tidak sesuai.");
      if (data.state === "paid") {
        const key = Uint8Array.from(data.key.match(/../g), (s) =>
          parseInt(s, 16),
        );
        const clear = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: item.iv },
          await aes(key, "decrypt"),
          item.cipher,
        );
        stop();
        blobUrl = URL.createObjectURL(new Blob([clear], { type }));
        const link = document.createElement("a");
        link.href = blobUrl;
        link.download = name;
        link.textContent = "↓ Unduh hasil";
        link.className = "download";
        pay.replaceWith(link);
        msg.textContent =
          "Pembayaran terverifikasi. Simpan file sebelum menghapus pesanan.";
      } else if (data.state === "failed") {
        stop();
        pay.hidden = true;
        msg.textContent =
          "Pembayaran berakhir atau dibatalkan. Silakan terjemahkan ulang.";
      } else msg.textContent = "Menunggu pembayaran · " + item.id;
    } catch {
      msg.textContent =
        "Belum bisa memverifikasi. Jangan bayar ulang. Cek kembali · " +
        item.id;
    } finally {
      checking = false;
    }
  }
  function track() {
    pay.textContent = "Buka kembali pembayaran";
    pay.onclick = () => {
      location.assign(item.url);
    };
    document.addEventListener("visibilitychange", check);
    timer = setInterval(check, 12000);
    check();
  }
  if (item.url) {
    track();
    return;
  }
  msg.textContent =
    "Hasil disimpan terenkripsi di browser ini setelah memulai pembayaran. Unduh dalam 30 hari. Jangan hapus data browser atau gunakan mode privat.";
  pay.onclick = async () => {
    pay.disabled = remove.disabled = true;
    msg.textContent = "Menyiapkan pembayaran aman…";
    try {
      const key = random(),
        iv = random().slice(0, 12);
      const cipher = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        await aes(key, "encrypt"),
        item.bytes,
      );
      const id = "TR-" + crypto.randomUUID().replaceAll("-", ""),
        secret = hex(random());
      const order = await post("orders", { id, secret, count, key: hex(key) });
      if (order.total !== total) throw Error("Nominal tagihan tidak cocok.");
      const record = {
        id,
        secret,
        count,
        name,
        type,
        summary,
        iv,
        cipher,
        url: order.url,
        created: Date.now(),
      };
      await local("put", record);
      item = record;
      track();
      location.assign(item.url);
    } catch (e) {
      msg.textContent = e.message + " Coba lagi sebelum membayar.";
    } finally {
      pay.disabled = remove.disabled = false;
    }
  };
}
export async function restore() {
  for (const item of await local("getAll")) {
    if (Date.now() - item.created > 30 * 86400000)
      await local("delete", item.id);
    else show(item);
  }
}
