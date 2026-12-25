export const modelIds = Object.freeze({
  "ja-en":"Xenova/opus-mt-ja-en", "en-ja":"Xenova/opus-mt-en-jap",
  "id-en":"Xenova/opus-mt-id-en", "en-id":"Xenova/opus-mt-en-id",
  "zh-en":"Xenova/opus-mt-zh-en", "en-zh":"Xenova/opus-mt-en-zh",
  "ko-en":"Xenova/opus-mt-ko-en", "en-ko":"Xenova/opus-mt-en-ko",
  "de-en":"Xenova/opus-mt-de-en", "en-de":"Xenova/opus-mt-en-de",
  "ar-en":"Xenova/opus-mt-ar-en", "en-ar":"Xenova/opus-mt-en-ar",
  "ru-en":"Xenova/opus-mt-ru-en", "en-ru":"Xenova/opus-mt-en-ru",
  "th-en":"Xenova/opus-mt-th-en", "en-th":"Xenova/opus-mt-en-th",
  "vi-en":"Xenova/opus-mt-vi-en", "en-vi":"Xenova/opus-mt-en-vi",
  "fr-en":"Xenova/opus-mt-fr-en", "en-fr":"Xenova/opus-mt-en-fr",
  "es-en":"Xenova/opus-mt-es-en", "en-es":"Xenova/opus-mt-en-es",
});
const modelPairs=new Set(Object.keys(modelIds));
const modelLanguage = language => language === "zh-TW" ? "zh" : language;
const browserLanguage = language => language === "zh-TW" ? "zh-Hant" : language;
export function routeFor(source, target) {
  const from = modelLanguage(source), to = modelLanguage(target);
  if (from === to) return [];
  return from === "en" || to === "en"
    ? [from + "-" + to]
    : [from + "-en", "en-" + to];
}
let openccModule;
async function chineseConverter(from, to) {
  openccModule ??= import("https://cdn.jsdelivr.net/npm/opencc-js@1.3.1/+esm");
  const api = await openccModule;
  const create = api.Converter ?? api.default?.Converter ?? api.default?.default?.Converter;
  if (typeof create !== "function") throw Error("Konverter aksara Mandarin tidak tersedia.");
  return create({ from, to });
}

export async function createTranslator(source, target, status, loadOpus = openOpus, retryDownload) {
  const open = (a,b) => loadOpus(a,b,status,retryDownload);
  async function native(a,b) {
    if (!globalThis.Translator) return null;
    const step = {sourceLanguage:a, targetLanguage:b};
    try {
      if (await Translator.availability(step) === "unavailable") return null;
      const label = a + " → " + b;
      status("Menyiapkan penerjemah browser " + label + "…");
      return await Translator.create({
        ...step, signal: AbortSignal.timeout(120000),
        monitor(m) {
          m.addEventListener("downloadprogress", e =>
            status("Penerjemah " + label + " · " + Math.round(e.loaded * 100) + "%"));
        },
      });
    } catch {
      return null;
    }
  }
  // Keep a working browser stage even if the other language needs OPUS.
  async function stage(a,b,model) {
    if (!model) return open(a,b);
    let fallback, verified = false;
    return {
      async translate(text) {
        if (model) {
          if (!text.trim()) return text;
          // A single unsupported PDF fragment must not replace a working engine.
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const result = await model.translate(text, {signal:AbortSignal.timeout(30000)});
              if (result?.trim()) {
                verified = true;
                return result;
              }
            } catch (error) {
              if (error.name === "TimeoutError" || error.name === "QuotaExceededError") break;
            }
          }
          if (verified) {
            throw Object.assign(new Error("Bagian teks ini tidak dapat diterjemahkan."),
              {code: "SEGMENT_FAILED"});
          }
          model.destroy();
          model = null;
        }
        fallback ??= open(a,b);
        return (await fallback).translate(text);
      },
      async close() {
        model?.destroy();
        if (fallback) await (await fallback.catch(() => null))?.close?.();
      },
    };
  }
  const sourceTag = browserLanguage(source), targetTag = browserLanguage(target);
  const direct = await native(sourceTag,targetTag);
  if (direct) return stage(sourceTag,targetTag,direct);

  const from = modelLanguage(source), to = modelLanguage(target);
  const toSimple = source === "zh-TW" ? await chineseConverter("tw","cn") : null;
  const toTraditional = target === "zh-TW" ? await chineseConverter("cn","tw") : null;
  const route = routeFor(source,target);
  if (!route.length) {
    return {
      async translate(text) { return toTraditional ? toTraditional(text) : toSimple ? toSimple(text) : text; },
      async close() {},
    };
  }
  if (route.some(pair => !modelPairs.has(pair)))
    throw Error("Rute bahasa ini belum tersedia di mesin lokal.");
  let left, right;
  try {
    if (route.length === 1) left = await stage(from,to,null);
    else {
      const first = await native(sourceTag,"en");
      const second = await native("en",targetTag);
      left = await stage(from,"en",first);
      right = await stage("en",to,second);
    }
  } catch (error) {
    await left?.close();
    right?.close?.();
    throw error;
  }
  return {
    async translate(text) {
      const input = toSimple ? toSimple(text) : text;
      const translated = right ? await right.translate(await left.translate(input)) : await left.translate(input);
      return toTraditional ? toTraditional(translated) : translated;
    },
    async close() { await Promise.all([left?.close(), right?.close()]); },
  };
}

// Transformers.js 2.17.2 uses these URL keys in its browser cache.
// Fetch one file at a time when parallel downloads have failed.
export async function prepareFiles(pair, status, storage = globalThis.caches, request = fetch) {
  if (!modelPairs.has(pair) || !storage) return;
  let cache;
  try { cache = await storage.open("transformers-cache"); }
  catch { return; }
  const files = ["config.json", "tokenizer_config.json", "tokenizer.json",
    "generation_config.json", "onnx/encoder_model_quantized.onnx",
    "onnx/decoder_model_merged_quantized.onnx"];
  for (const file of files) {
    const url = "https://huggingface.co/" + modelIds[pair] + "/resolve/main/" + file;
    if (await cache.match(url)) continue;
    status("Menyiapkan " + pair + " · " + file + " (" + (files.indexOf(file)+1) + "/6)");
    let response;
    try {
      response = await request(url, {credentials:"omit", signal:AbortSignal.timeout(180000)});
      if (response.status === 404 && file === "generation_config.json") continue;
      if (response.status !== 200) throw Error("HTTP " + response.status);
      if (response.headers.get("content-type")?.includes("text/html"))
        throw Error("Respons HTML");
      await cache.put(url, response);
    } catch (cause) {
      if (cause.name === "QuotaExceededError") return;
      const detail = response && !response.ok ? "HTTP " + response.status :
        cause.name === "TimeoutError" ? "waktu habis" :
        response ? "gagal menyimpan data lokal" : "tidak ada respons yang bisa dibaca browser";
      throw Object.assign(new Error(pair + " · " + file + " · " + detail, {cause}),
        {code:"MODEL_LOAD", file, http:response?.status});
    }
  }
  return true;
}

export async function downloadModel(pair, pipeline, status, wait = ms =>
  new Promise(resolve => setTimeout(resolve, ms)), retryDownload, serial = false, checkOnly = false) {
  const limit = checkOnly ? 1 : 3;
  for (let attempt = 1; attempt <= limit; attempt++) {
    const pending = new Set();
    let prepared = false;
    status("Menyiapkan data bahasa " + pair + " · percobaan " + attempt + "/" + limit);
    try {
      if (serial && (checkOnly || attempt > 1))
        prepared = await prepareFiles(pair, status);
      return await pipeline("translation", modelIds[pair], {
        quantized: true,
        progress_callback(p) {
          if (p.file && p.status === "initiate") pending.add(p.file);
          if (p.status === "done") pending.delete(p.file);
          if (p.status === "progress" && Number.isFinite(p.progress))
            status("Data bahasa " + pair + " · " + (p.file || "model") +
              " · " + Math.round(p.progress) + "%");
        },
      });
    } catch (cause) {
      const missing = /Could not locate file|Forbidden access to file|Unauthorized access to file/.exec(cause.message);
      if (missing) {
        const file = cause.message.match(/\/resolve\/main\/([a-zA-Z0-9_./-]+)/)?.[1] || "model";
        const reason = missing[0].startsWith("Could") ? "Berkas tidak ditemukan (404)" : "Akses ditolak";
        throw Object.assign(new Error(pair + " · " + file + " · " + reason), { code: "MODEL_LOAD" });
      }
      const network = (cause.file && !cause.http) || /fetch|network|load failed|timeout|connection|429|50[0234]/i.test(cause.message);
      const detail = cause.file ? cause.message : pair + " · " +
        (prepared ? "File model tersedia di cache. Gagal memulai mesin OPUS." :
          "OPUS gagal dimuat. Browser tidak melaporkan file penyebabnya.") +
        (pending.size ? "\nBelum selesai: " + [...pending].join(", ") : "");
      if (network && checkOnly)
        throw Object.assign(new Error(detail, { cause }), { code: "MODEL_LOAD" });
      if (network && attempt < limit) {
        status("Unduhan terputus. Mencoba lagi…");
        await wait(attempt * 1500);
        continue;
      }
      if (network && retryDownload) {
        const label = pair === "ja-en" ? "Jepang → Inggris (ja-en)" : pair;
        const retry = await retryDownload("Data bahasa " + label +
          " belum berhasil diunduh setelah 3 percobaan." +
          "\n" + detail);
        if (retry) {
          attempt = 0;
          continue;
        }
        throw Object.assign(new Error("Proses dibatalkan. File tetap di perangkat Anda."), { code: "MODEL_LOAD" });
      }
      if (cause.file) throw cause;
      const message = network
        ? "Unduhan data bahasa " + pair + " gagal setelah 3 percobaan. Jika diizinkan, coba hotspot HP lalu tekan Terjemahkan lagi."
        : "Data bahasa " + pair + " gagal dimuat. Coba Chrome terbaru di komputer dan periksa ruang penyimpanan.";
      throw Object.assign(new Error(message, { cause }), { code: "MODEL_LOAD" });
    }
  }
}

async function openOpus(source, target, status, retryDownload) {
  const route = routeFor(source, target);
  if (route.some(pair => !modelPairs.has(pair)))
    throw Error("Pasangan bahasa ini belum didukung di browser Anda. Pilih bahasa Indonesia, Inggris, atau Jepang.");
  let library;
  try {
    library = await import("https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2");
  } catch (cause) {
    throw Object.assign(new Error("Penerjemah gagal dimuat dari jsDelivr. Periksa jaringan lalu coba lagi.", { cause }), { code: "MODEL_LOAD" });
  }
  const { pipeline, env } = library;
  env.allowLocalModels = false;
  env.useBrowserCache = typeof globalThis.caches !== "undefined";
  env.backends.onnx.wasm.numThreads = 1;
  const models = [];
  async function close() {
    for (const model of models) await model.dispose();
  }
  try {
    for (const pair of route) models.push(await downloadModel(pair, pipeline, status, undefined, retryDownload, true, !retryDownload));
  } catch (error) {
    await close();
    throw error;
  }
  return {
    async translate(text) {
      for (const model of models) {
        const out = await model(text, { max_new_tokens: 512 });
        text = out[0].translation_text;
      }
      return text;
    },
    close,
  };
}
const NS='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
async function translateChunks(value, translate) {
  let result = "";
  for (const part of value.match(/[\s\S]{1,350}/gu) || []) result += await translate(part);
  return result;
}
async function translateTextNodes(nodes, translate, progress) {
  const tasks = nodes.filter(node => {
    for (let parent = node.parentElement; parent; parent = parent.parentElement)
      if (parent.localName === "rPh") return false;
    return /\p{L}/u.test(node.textContent) && node.textContent.trim();
  });
  if (!tasks.length) throw Error("Tidak ditemukan sel teks biasa yang dapat diterjemahkan.");
  const cache = new Map();
  for (const [index, node] of tasks.entries()) {
    const original = node.textContent;
    if (!cache.has(original)) cache.set(original, await translateChunks(original, translate));
    node.textContent = cache.get(original);
    progress(index + 1, tasks.length);
  }
  return tasks.length;
}
export async function translateWorkbook(buffer, translate, progress = () => {}) {
  const { default: JSZip } = await import("https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm");
  const zip = await JSZip.loadAsync(buffer);
  const parser = new DOMParser(), serializer = new XMLSerializer(), docs = [];
  const parse = async name => {
    const doc = parser.parseFromString(await zip.file(name).async("string"), "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw Error("XML workbook invalid.");
    docs.push([name, doc]);
    return doc;
  };
  const nodes = [];
  if (zip.file("xl/sharedStrings.xml")) {
    const doc = await parse("xl/sharedStrings.xml");
    for (const item of doc.getElementsByTagNameNS(NS, "si"))
      nodes.push(...item.getElementsByTagNameNS(NS, "t"));
  }
  const sheetFiles = Object.keys(zip.files).filter(name => /^xl\/worksheets\/[^/]+\.xml$/.test(name));
  for (const name of sheetFiles) {
    const doc = await parse(name);
    for (const cell of doc.getElementsByTagNameNS(NS, "c")) {
      if (cell.getAttribute("t") !== "inlineStr" || cell.getElementsByTagNameNS(NS, "f").length) continue;
      const inline = cell.getElementsByTagNameNS(NS, "is")[0];
      if (inline) nodes.push(...inline.getElementsByTagNameNS(NS, "t"));
    }
  }
  if (!sheetFiles.length) throw Error("Worksheet tidak ditemukan di file Excel.");
  const translated = await translateTextNodes(nodes, translate, progress);
  for (const [name, doc] of docs) zip.file(name, serializer.serializeToString(doc));
  return { bytes: await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }), sheets: sheetFiles.length, translated };
}

export async function translateLegacyWorkbook(buffer, extension, translate, progress = () => {}, loadXlsx = () => import("https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs")) {
  const module = await loadXlsx();
  const XLSX = module.default ?? module;
  const workbook = XLSX.read(buffer, { type: "array", cellStyles: true, bookVBA: true });
  const cells = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    for (const address of Object.keys(sheet)) {
      if (address.startsWith("!")) continue;
      const cell = sheet[address];
      if (cell && !cell.f && typeof cell.v === "string" && /\p{L}/u.test(cell.v) && cell.v.trim()) cells.push(cell);
    }
  }
  if (!workbook.SheetNames.length) throw Error("Worksheet tidak ditemukan di file Excel.");
  if (!cells.length) throw Error("Tidak ditemukan sel teks biasa yang dapat diterjemahkan.");
  const cache = new Map();
  for (const [index, cell] of cells.entries()) {
    if (!cache.has(cell.v)) cache.set(cell.v, await translateChunks(cell.v, translate));
    cell.v = cache.get(cell.v);
    progress(index + 1, cells.length);
  }
  const csv = extension === "csv";
  const hasMacros = !!workbook.vbaraw;
  const outputExtension = csv ? "csv" : hasMacros ? "xlsm" : "xlsx";
  const output = XLSX.write(workbook, {
    bookType: csv ? "csv" : hasMacros ? "xlsm" : "xlsx",
    type: csv ? "string" : "array",
    cellStyles: true,
    bookVBA: hasMacros,
    compression: true,
  });
  const bytes = csv ? new TextEncoder().encode(output) : output instanceof Uint8Array ? output : new Uint8Array(output);
  const note = csv
    ? "CSV selesai. Format file tetap CSV."
    : hasMacros
      ? "File dikonversi ke XLSM agar makro yang terbaca ikut disertakan; periksa kembali fitur khusus workbook."
      : "File dikonversi ke XLSX. Periksa kembali format lanjutan, chart, tautan, dan fitur khusus workbook.";
  return { bytes, sheets: workbook.SheetNames.length, translated: cells.length, extension: outputExtension, note };
}

const OOXML_WORKBOOK_EXTENSIONS = new Set(["xlsx", "xlsm", "xltx", "xltm"]);
const LEGACY_WORKBOOK_EXTENSIONS = new Set(["xls", "xlsb", "xlt", "csv"]);
export const EXCEL_EXTENSIONS = Object.freeze([...OOXML_WORKBOOK_EXTENSIONS, ...LEGACY_WORKBOOK_EXTENSIONS]);
export async function translateSpreadsheet(buffer, extension, translate, progress = () => {}) {
  if (OOXML_WORKBOOK_EXTENSIONS.has(extension)) {
    const result = await translateWorkbook(buffer, translate, progress);
    return { ...result, extension, note: "Format dan rumus workbook dipertahankan." };
  }
  if (LEGACY_WORKBOOK_EXTENSIONS.has(extension))
    return translateLegacyWorkbook(buffer, extension, translate, progress);
  throw Error("Format Excel belum didukung.");
}
export async function extractPdf(buffer,source='en',status=()=>{}){const pdfjs=await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.mjs');pdfjs.GlobalWorkerOptions.workerSrc='https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.mjs';const doc=await pdfjs.getDocument({data:new Uint8Array(buffer),isEvalSupported:false}).promise;let ocr;const codes={en:'eng',id:'ind',ja:'jpn',zh:'chi_sim',ko:'kor',de:'deu',fr:'fra',es:'spa', 'zh-TW':'chi_tra',vi:'vie',th:'tha',ms:'msa',tl:'tgl',hi:'hin',bn:'ben',ta:'tam',mr:'mar',ur:'urd',it:'ita',pt:'por',nl:'nld',pl:'pol',sv:'swe',uk:'ukr',cs:'ces',el:'ell',ru:'rus',ar:'ara',tr:'tur',he:'heb'};try{const pages=[];for(let i=1;i<=doc.numPages;i++){const page=await doc.getPage(i),content=await page.getTextContent();let text=content.items.map(x=>(x.str||'')+(x.hasEOL?'\n':' ')).join('');if(text.trim().length<5){status('OCR halaman '+i+' / '+doc.numPages+' — memuat model lokal…');if(!ocr){const {createWorker}=await import('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/+esm');ocr=await createWorker(codes[source]||'eng',1,{workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',logger:m=>status('OCR halaman '+i+' — '+m.status+' '+Math.round((m.progress||0)*100)+'%')})}const base=page.getViewport({scale:1}),scale=Math.min(2.5,2400/Math.max(base.width,base.height)),viewport=page.getViewport({scale});const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);try{await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;text=(await ocr.recognize(canvas)).data.text;}finally{canvas.width=canvas.height=0}}if(!text.trim())throw Error('OCR tidak menemukan teks pada halaman '+i+'. Periksa kualitas scan dan bahasa asal.');pages.push(text);page.cleanup()}return pages}finally{try{await ocr?.terminate()}finally{await doc.destroy()}}}
