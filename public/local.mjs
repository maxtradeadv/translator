const modelIds={'ja-en':'Xenova/opus-mt-ja-en','en-ja':'Xenova/opus-mt-en-jap','id-en':'Xenova/opus-mt-id-en','en-id':'Xenova/opus-mt-en-id'};
const modelPairs=new Set(Object.keys(modelIds));
function routeFor(source, target) {
  return source === "en" || target === "en"
    ? [source + "-" + target]
    : [source + "-en", "en-" + target];
}

export async function createTranslator(source, target, status, loadOpus = openOpus, retryDownload) {
  const native = [];
  let fallback;
  const useOpus = () => fallback ??= loadOpus(source, target, status, retryDownload);
  const release = () => native.splice(0).forEach(model => model.destroy());
  if (globalThis.Translator) {
    const routes = [[[source, target]]];
    if (source !== "en" && target !== "en")
      routes.push([[source, "en"], ["en", target]]);
    for (const route of routes) {
      try {
        const steps = route.map(([sourceLanguage, targetLanguage]) =>
          ({ sourceLanguage, targetLanguage }));
        const states = await Promise.all(steps.map(step => Translator.availability(step)));
        if (states.includes("unavailable")) continue;
        for (const step of steps) {
          const label = step.sourceLanguage + " → " + step.targetLanguage;
          status("Menyiapkan penerjemah browser " + label + "…");
          native.push(await Translator.create({
            ...step, signal: AbortSignal.timeout(120000),
            monitor(m) {
              m.addEventListener("downloadprogress", e =>
                status("Penerjemah " + label + " · " + Math.round(e.loaded * 100) + "%"));
            },
          }));
        }
        break;
      } catch {
        release();
      }
    }
  }
  if (!native.length) return useOpus();
  return {
    async translate(text) {
      if (native.length) {
        try {
          let result = text;
          for (const model of native) {
            result = await model.translate(result, { signal: AbortSignal.timeout(30000) });
            if (!result?.trim()) throw Error("Terjemahan kosong");
          }
          return result;
        } catch {
          release();
        }
      }
      return (await useOpus()).translate(text);
    },
    async close() {
      release();
      if (fallback) await (await fallback.catch(() => null))?.close?.();
    },
  };
}

export async function downloadModel(pair, pipeline, status, wait = ms =>
  new Promise(resolve => setTimeout(resolve, ms)), retryDownload) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    status("Menyiapkan data bahasa " + pair + " · percobaan " + attempt + "/3");
    try {
      return await pipeline("translation", modelIds[pair], {
        quantized: true,
        progress_callback(p) {
          if (p.status === "progress" && Number.isFinite(p.progress))
            status("Data bahasa " + pair + " · " + (p.file || "model") +
              " · " + Math.round(p.progress) + "%");
        },
      });
    } catch (cause) {
      const network = /fetch|network|load failed|timeout|connection|429|50[0234]/i.test(cause.message);
      if (network && attempt < 3) {
        status("Unduhan terputus. Mencoba lagi…");
        await wait(attempt * 1500);
        continue;
      }
      if (network && retryDownload) {
        const label = pair === "ja-en" ? "Jepang → Inggris (ja-en)" : pair;
        const retry = await retryDownload("Data bahasa " + label +
          " belum berhasil diunduh setelah 3 percobaan.");
        if (retry) {
          attempt = 0;
          continue;
        }
        throw Object.assign(new Error("Proses dibatalkan. File tetap di perangkat Anda."), { code: "MODEL_LOAD" });
      }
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
    for (const pair of route) models.push(await downloadModel(pair, pipeline, status, undefined, retryDownload));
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
export async function translateWorkbook(buffer,translate,progress){const {default:JSZip}=await import('https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm');const zip=await JSZip.loadAsync(buffer);const parser=new DOMParser(),serializer=new XMLSerializer();const docs=[];const tasks=[];const parse=async name=>{const doc=parser.parseFromString(await zip.file(name).async('string'),'application/xml');if(doc.getElementsByTagName('parsererror').length)throw Error('XML workbook invalid');docs.push([name,doc]);return doc};const add=t=>{if(t&&/\p{L}/u.test(t.textContent)&&t.textContent.trim())tasks.push(t)};if(zip.file('xl/sharedStrings.xml')){const d=await parse('xl/sharedStrings.xml');for(const si of d.getElementsByTagNameNS(NS,'si')){const children=Array.from(si.children);if(children.length===1&&children[0].localName==='t')add(children[0])}}for(const name of Object.keys(zip.files).filter(n=>/^xl\/worksheets\/[^/]+\.xml$/.test(n))){const d=await parse(name);for(const c of d.getElementsByTagNameNS(NS,'c')){if(c.getAttribute('t')!=='inlineStr'||c.getElementsByTagNameNS(NS,'f').length)continue;const is=c.getElementsByTagNameNS(NS,'is')[0];if(is&&is.children.length===1&&is.children[0].localName==='t')add(is.children[0])}}if(!tasks.length)throw Error('Tidak ditemukan sel teks biasa yang dapat diterjemahkan.');const cache=new Map();for(const [i,t] of tasks.entries()){const original=t.textContent;if(!cache.has(original)){let result='';for(const part of original.match(/[\s\S]{1,350}/gu)||[])result+=await translate(part);cache.set(original,result)}t.textContent=cache.get(original);progress(i+1,tasks.length)}for(const [name,doc] of docs)zip.file(name,serializer.serializeToString(doc));return zip.generateAsync({type:'uint8array',compression:'DEFLATE'})}
export async function extractPdf(buffer,source='en',status=()=>{}){const pdfjs=await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.mjs');pdfjs.GlobalWorkerOptions.workerSrc='https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.mjs';const doc=await pdfjs.getDocument({data:new Uint8Array(buffer),isEvalSupported:false}).promise;let ocr;const codes={en:'eng',id:'ind',ja:'jpn',zh:'chi_sim',ko:'kor',de:'deu',fr:'fra',es:'spa', 'zh-TW':'chi_tra',vi:'vie',th:'tha',ms:'msa',tl:'tgl',hi:'hin',bn:'ben',ta:'tam',mr:'mar',ur:'urd',it:'ita',pt:'por',nl:'nld',pl:'pol',sv:'swe',uk:'ukr',cs:'ces',el:'ell',ru:'rus',ar:'ara',tr:'tur',he:'heb'};try{const pages=[];for(let i=1;i<=doc.numPages;i++){const page=await doc.getPage(i),content=await page.getTextContent();let text=content.items.map(x=>(x.str||'')+(x.hasEOL?'\n':' ')).join('');if(text.trim().length<5){status('OCR halaman '+i+' / '+doc.numPages+' — memuat model lokal…');if(!ocr){const {createWorker}=await import('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/+esm');ocr=await createWorker(codes[source]||'eng',1,{workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',logger:m=>status('OCR halaman '+i+' — '+m.status+' '+Math.round((m.progress||0)*100)+'%')})}const base=page.getViewport({scale:1}),scale=Math.min(2.5,2400/Math.max(base.width,base.height)),viewport=page.getViewport({scale});const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);try{await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;text=(await ocr.recognize(canvas)).data.text;}finally{canvas.width=canvas.height=0}}if(!text.trim())throw Error('OCR tidak menemukan teks pada halaman '+i+'. Periksa kualitas scan dan bahasa asal.');pages.push(text);page.cleanup()}return pages}finally{try{await ocr?.terminate()}finally{await doc.destroy()}}}
