/* 文件读写：多格式文本提取、Word 导出、附件下载
 * PDF / DOCX / PPTX / OCR 解析组件按需从 CDN 加载，加载失败时降级为提示手动粘贴 */

const FileIO = (() => {

  const ACCEPT = '.txt,.md,.markdown,.pdf,.doc,.docx,.ppt,.pptx,.csv,.html,.htm,.json,.png,.jpg,.jpeg,.bmp,.webp';

  const OCR_MAX_PAGES = 20;

  const loadedScripts = {};

  function loadScript(url) {
    if (loadedScripts[url]) return loadedScripts[url];
    loadedScripts[url] = new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = url;
      s.onload = function () { resolve(true); };
      s.onerror = function () { reject(new Error('组件加载失败：' + url)); };
      document.head.appendChild(s);
    });
    return loadedScripts[url];
  }

  async function ensurePdf() {
    if (window.pdfjsLib) return window.pdfjsLib;
    await loadScript('https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js');
    if (!window.pdfjsLib) throw new Error('PDF 组件不可用');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
    return window.pdfjsLib;
  }

  async function ensureMammoth() {
    if (window.mammoth) return window.mammoth;
    await loadScript('https://cdn.jsdelivr.net/npm/mammoth@1.6.0/mammoth.browser.min.js');
    if (!window.mammoth) throw new Error('DOCX 组件不可用');
    return window.mammoth;
  }

  async function ensureJSZip() {
    if (window.JSZip) return window.JSZip;
    await loadScript('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js');
    if (!window.JSZip) throw new Error('PPTX 解析组件加载失败，请检查网络');
    return window.JSZip;
  }

  // OCR：按需加载 tesseract.js，中文识别在浏览器本地完成，图片不上传
  async function ensureTesseract(onProgress) {
    if (window.Tesseract) return window.Tesseract;
    if (onProgress) onProgress('首次使用需加载识别组件（约数 MB），请稍候');
    await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js');
    if (!window.Tesseract) throw new Error('OCR 组件加载失败，请检查网络');
    return window.Tesseract;
  }

  function ocrEnabled() {
    const s = (Store.data.settings && Store.data.settings.ocr) || {};
    return s.enabled !== false; // 默认启用，设置页可关闭
  }

  /** 对 canvas 或图片元素做中文 OCR，onProgress(文本, 0~1 进度) */
  async function recognize(image, onProgress) {
    const T = await ensureTesseract(onProgress);
    let lastFrac = 0;
    const result = await T.recognize(image, 'chi_sim+eng', {
      logger: function (m) {
        if (m.status === 'recognizing text') {
          lastFrac = typeof m.progress === 'number' ? m.progress : 0;
          if (onProgress) onProgress('识别中 ' + Math.round(lastFrac * 100) + '%', lastFrac);
        }
      }
    });
    return String((result && result.data && result.data.text) || '').trim();
  }

  const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'bmp', 'webp'];

  function isImageName(name) {
    const ext = String(name || '').split('.').pop().toLowerCase();
    return IMAGE_EXTS.indexOf(ext) >= 0;
  }

  /** 读图片为适合送给视觉模型的 dataURL：长边不超过 maxSide，JPEG 压缩，透明底合并为白底 */
  async function imageDataUrl(file, maxSide) {
    const limit = maxSide || 1600;
    const raw = await new Promise(function (resolve, reject) {
      const fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result)); };
      fr.onerror = function () { reject(new Error('图片读取失败')); };
      fr.readAsDataURL(file);
    });
    const img = await new Promise(function (resolve, reject) {
      const im = new Image();
      im.onload = function () { resolve(im); };
      im.onerror = function () { reject(new Error('图片解码失败，请确认文件为有效图片')); };
      im.src = raw;
    });
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) throw new Error('图片尺寸无效');
    const scale = Math.min(1, limit / Math.max(w0, h0));
    // 尺寸和体积都已足够小时保留原图
    if (scale >= 1 && raw.length <= 1400000) return raw;
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.85);
  }

  function visionAvailable() {
    return typeof LLM !== 'undefined' && typeof LLM.visionConfigured === 'function' && LLM.visionConfigured();
  }

  /** 视觉模型识别一张 dataURL 图片：调用 imageRead Skill，仅提取文字；失败抛错 */
  async function visionReadDataUrl(dataUrl, onProgress) {
    if (typeof Skills === 'undefined') throw new Error('图片识别模块不可用');
    const msgs = Skills.build('imageRead', [
      { type: 'text', text: '请识别这张图片中的文字并按要求输出。' },
      { type: 'image_url', image_url: { url: dataUrl } }
    ]);
    let lastPaint = 0;
    const onDelta = function (d, full) {
      const now = Date.now();
      if (now - lastPaint < 150) return;
      lastPaint = now;
      if (onProgress) onProgress('视觉模型识别中（已接收 ' + full.length + ' 字）', Math.min(0.95, full.length / 1500));
    };
    const raw = await LLM.chat(msgs, {
      maxTokens: 6000,
      temperature: 0.1,
      jsonMode: true,
      onDelta: onDelta
    });
    let text = '';
    try {
      const json = LLM.parseJSON(raw);
      text = String((json && json.text) || '').trim();
    } catch (e) {
      text = '';
    }
    // OCR 专用模型可能直接输出转写文本/Markdown 而非 JSON，或 JSON 中无 text 字段，按纯文本兜底
    if (!text) text = String(raw || '').trim();
    if (text.length < 6 || !/[\u4e00-\u9fa5A-Za-z0-9]{4}/.test(text)) throw new Error('视觉模型未识别出有效文字');
    return text;
  }

  /** 视觉模型识别图片文件：调用 imageRead Skill，仅提取文字 */
  async function extractImageByVision(file, onProgress) {
    if (!visionAvailable()) return null;
    if (typeof Skills === 'undefined') return null;
    if (onProgress) onProgress('视觉模型识别图片中', 0.05);
    const dataUrl = await imageDataUrl(file, 1600);
    return visionReadDataUrl(dataUrl, onProgress);
  }

  /** canvas 转 JPEG dataURL，长边不超过 maxSide（默认 1600） */
  function canvasDataUrl(canvas, maxSide) {
    const limit = maxSide || 1600;
    const w0 = canvas.width;
    const h0 = canvas.height;
    const scale = Math.min(1, limit / Math.max(w0, h0));
    if (scale >= 1) return canvas.toDataURL('image/jpeg', 0.85);
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const ctx = tmp.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(canvas, 0, 0, w, h);
    return tmp.toDataURL('image/jpeg', 0.85);
  }

  /** PDF 页面渲染成 canvas（白底），供视觉模型与本地 OCR 共用 */
  async function renderPdfPageCanvas(doc, pageNo, scale) {
    const page = await doc.getPage(pageNo);
    const viewport = page.getViewport({ scale: scale || 1.5 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: viewport }).promise;
    return canvas;
  }

  /** 图片文件文字提取：视觉模型优先，未配置或失败时回退本地 OCR */
  async function extractImageText(file, onProgress, useVision) {
    if (useVision) {
      try {
        const byVision = await extractImageByVision(file, onProgress);
        if (byVision) return byVision;
      } catch (e) {
        if (/取消/.test(e.message || '')) throw e;
        console.warn('[fileio] 视觉识别失败，回退本地 OCR', e);
        if (onProgress) onProgress('视觉识别失败，改用本地 OCR', 0.1);
      }
    }
    if (!ocrEnabled()) {
      throw new Error('图片识别已在设置中关闭；可在「设置 → 文字识别」开启，或配置支持看图的模型接口');
    }
    await ensureTesseract(onProgress);
    const dataUrl = await new Promise(function (resolve, reject) {
      const fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result)); };
      fr.onerror = function () { reject(new Error('图片读取失败')); };
      fr.readAsDataURL(file);
    });
    const img = await new Promise(function (resolve, reject) {
      const im = new Image();
      im.onload = function () { resolve(im); };
      im.onerror = function () { reject(new Error('图片解码失败，请确认文件为有效图片')); };
      im.src = dataUrl;
    });
    if (onProgress) onProgress('正在识别图片文字', 0);
    return recognize(img, onProgress);
  }

  function readFileAsText(file) {
    return new Promise(function (resolve, reject) {
      const fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(new Error('读取失败')); };
      fr.readAsText(file, 'utf-8');
    });
  }

  function readFileAsBuffer(file) {
    return new Promise(function (resolve, reject) {
      const fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('读取失败')); };
      fr.readAsArrayBuffer(file);
    });
  }

  function stripHtml(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    tmp.querySelectorAll('script,style').forEach(function (n) { n.remove(); });
    return tmp.textContent || '';
  }

  async function extractPdfText(file, onProgress) {
    const pdfjs = await ensurePdf();
    const buf = await readFileAsBuffer(file);
    const doc = await pdfjs.getDocument({ data: buf }).promise;
    const total = Math.min(doc.numPages, 120);
    const pageText = {};
    const pageTag = {};
    const emptyPages = [];
    for (let i = 1; i <= total; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const line = content.items.map(function (it) { return it.str; }).join(' ').trim();
      if (line) { pageText[i] = line; pageTag[i] = 'text'; }
      else emptyPages.push(i);
    }

    // 无文字页判定为非文字版：先走视觉模型，失败或未配置时回退本地 OCR
    if (emptyPages.length) {
      const scanPages = emptyPages.slice(0, OCR_MAX_PAGES);
      let visionDone = false;

      if (visionAvailable()) {
        try {
          for (let k = 0; k < scanPages.length; k++) {
            const pageNo = scanPages[k];
            const baseFrac = k / scanPages.length;
            if (onProgress) onProgress('视觉模型识别第 ' + pageNo + ' 页（' + (k + 1) + '/' + scanPages.length + '）', baseFrac);
            const canvas = await renderPdfPageCanvas(doc, pageNo, 1.6);
            const text = await visionReadDataUrl(canvasDataUrl(canvas, 1600), function (msg, p) {
              if (onProgress) onProgress(msg, baseFrac + ((p || 0) / scanPages.length) * 0.9);
            });
            pageText[pageNo] = text;
            pageTag[pageNo] = 'vision';
          }
          visionDone = true;
        } catch (e) {
          if (/取消/.test(e.message || '')) throw e;
          console.warn('[fileio] PDF 视觉识别失败，回退本地 OCR', e);
          if (onProgress) onProgress('视觉识别失败，改用本地 OCR', 0.05);
          scanPages.forEach(function (p) { delete pageText[p]; delete pageTag[p]; });
        }
      }

      if (!visionDone && ocrEnabled()) {
        await ensureTesseract(onProgress);
        for (let k = 0; k < scanPages.length; k++) {
          const pageNo = scanPages[k];
          const baseFrac = k / scanPages.length;
          if (onProgress) onProgress('正在识别第 ' + pageNo + ' 页（' + (k + 1) + '/' + scanPages.length + '）', baseFrac);
          const canvas = await renderPdfPageCanvas(doc, pageNo, 1.5);
          const text = await recognize(canvas, function (msg, p) {
            if (onProgress) onProgress(msg, baseFrac + ((p || 0) / scanPages.length));
          });
          if (text) { pageText[pageNo] = text; pageTag[pageNo] = 'ocr'; }
        }
      }
    }

    const ordered = Object.keys(pageText).map(Number).sort(function (a, b) { return a - b; });
    const out = ordered.map(function (n) {
      const tag = pageTag[n] === 'vision' ? '·视觉' : (pageTag[n] === 'ocr' ? '·OCR' : '');
      return '[第' + n + '页' + tag + '] ' + pageText[n];
    });
    if (emptyPages.length > OCR_MAX_PAGES) {
      out.push('（扫描件仅识别前 ' + OCR_MAX_PAGES + ' 页无文字页）');
    }
    return out.join('\n');
  }

  async function extractDocxText(file) {
    const mammoth = await ensureMammoth();
    const buf = await readFileAsBuffer(file);
    const result = await mammoth.extractRawText({ arrayBuffer: buf });
    return String(result.value || '');
  }

  // .doc 可能是三种完全不同的容器，只能按文件头区分，不能按扩展名处理
  const OLE_SIGNATURE = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

  async function ensureCfb() {
    if (window.CFB) return window.CFB;
    await loadScript('https://cdn.jsdelivr.net/npm/cfb@1.2.2/dist/cfb.min.js');
    if (!window.CFB) throw new Error('DOC 解析组件加载失败，请检查网络');
    return window.CFB;
  }

  function sniffDoc(bytes) {
    if (OLE_SIGNATURE.every(function (b, i) { return bytes[i] === b; })) return 'ole';
    if (bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04) return 'zip';
    const head = new TextDecoder('utf-8').decode(bytes.subarray(0, 512)).toLowerCase();
    if (head.indexOf('{\\rtf') === 0) return 'rtf';
    if (/<html|<!doctype|<meta|<body|<div/.test(head)) return 'html';
    return 'unknown';
  }

  function stripRtf(text) {
    return String(text || '')
      .replace(/\\u(-?\d+)\??/g, function (_, n) {
        const cp = parseInt(n, 10);
        return String.fromCharCode(cp < 0 ? cp + 65536 : cp);
      })
      .replace(/\\(par|line|sect|row)\b\??/g, '\n')
      .replace(/\\[a-zA-Z]+-?\d* ?/g, '')
      .replace(/[{}]/g, '')
      .replace(/\r/g, '');
  }

  function cleanDocText(text) {
    return String(text || '')
      .replace(/\x07/g, ' ')
      .replace(/[\x0b\x0c]/g, '\n')
      .replace(/[\x00-\x06\x08\x0e-\x1f]/g, '')
      .replace(/\r/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{4,}/g, '\n\n\n')
      .trim();
  }

  // Node 端 CFB 返回 Uint8Array，浏览器端返回 number 数组
  function toBytes(value) {
    return (value instanceof Uint8Array) ? value : new Uint8Array(value);
  }

  function dataView(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** 解析 Word 97-2003 二进制文档：CFB 容器 → FIB → CLX → 分片文本 */
  async function parseBinaryDoc(bytes, onProgress) {
    if (onProgress) onProgress('正在解析 Word 97-2003 文档');
    const CFB = await ensureCfb();
    const ctr = CFB.read(bytes, { type: 'array' });
    const wdEnt = CFB.find(ctr, 'WordDocument');
    if (!wdEnt) throw new Error('未找到 Word 正文流，文件可能已损坏');
    const wd = toBytes(wdEnt.content);
    const wdv = dataView(wd);
    if (wdv.getUint16(0, true) !== 0xA5EC) throw new Error('不是 Word 97-2003 二进制文档');
    const flags = wdv.getUint16(10, true);
    if (flags & 0x100) throw new Error('文档已加密，无法读取。请移除密码后另存为 .docx');

    let tb = null;
    const order = (flags & 0x200) ? ['1Table', '0Table'] : ['0Table', '1Table'];
    for (let i = 0; i < order.length; i++) {
      const ent = CFB.find(ctr, order[i]);
      if (ent) { tb = toBytes(ent.content); break; }
    }
    if (!tb) throw new Error('未找到 Word 格式表，文件可能已损坏');
    const tdv = dataView(tb);

    const fcClx = wdv.getUint32(418, true);
    const lcbClx = wdv.getUint32(422, true);
    if (!fcClx || !lcbClx || fcClx + lcbClx > tb.length) {
      throw new Error('文档正文索引缺失，请另存为 .docx 后重试');
    }

    let p = fcClx;
    const end = fcClx + lcbClx;
    while (p + 5 < end && tb[p] === 1) p += 5 + tdv.getUint32(p + 1, true);
    if (p >= end || tb[p] !== 2) throw new Error('文档结构不受支持，请另存为 .docx 后重试');

    const plc = p + 5;
    const lcbPlc = tdv.getUint32(p + 1, true);
    const count = Math.floor((lcbPlc - 4) / 12);
    if (count < 1 || count > 200000 || plc + lcbPlc > tb.length) {
      throw new Error('文档片段数量异常，请另存为 .docx 后重试');
    }

    const dec16 = new TextDecoder('utf-16le');
    const decGbk = new TextDecoder('gbk');
    const parts = [];
    for (let i = 0; i < count; i++) {
      const cpStart = tdv.getUint32(plc + i * 4, true);
      const cpEnd = tdv.getUint32(plc + (i + 1) * 4, true);
      const pcd = plc + 4 * (count + 1) + i * 8;
      if (pcd + 8 > tb.length) break;
      const fcRaw = tdv.getUint32(pcd + 2, true);
      const compressed = !!(fcRaw & 0x40000000);
      const off = fcRaw & 0x3FFFFFFF;
      const chars = cpEnd - cpStart;
      if (chars <= 0 || chars > 2000000) continue;
      if (compressed) {
        const st = Math.floor(off / 2);
        if (st + chars <= wd.length) parts.push(decGbk.decode(wd.subarray(st, st + chars)));
      } else {
        if (off + chars * 2 <= wd.length) parts.push(dec16.decode(wd.subarray(off, off + chars * 2)));
      }
    }
    return cleanDocText(parts.join(''));
  }

  /** 扩展名为 .doc 的文件按实际内容分流：OLE2 / HTML / RTF / ZIP(docx) */
  async function extractDocText(file, onProgress) {
    const buf = await readFileAsBuffer(file);
    const bytes = new Uint8Array(buf);
    const kind = sniffDoc(bytes);
    if (kind === 'zip') {
      const mammoth = await ensureMammoth();
      const result = await mammoth.extractRawText({ arrayBuffer: buf });
      return String(result.value || '');
    }
    if (kind === 'html') return cleanDocText(stripHtml(new TextDecoder('utf-8').decode(bytes)));
    if (kind === 'rtf') return cleanDocText(stripRtf(new TextDecoder('utf-8').decode(bytes)));
    if (kind === 'ole') return parseBinaryDoc(bytes, onProgress);
    throw new Error('无法识别的 .doc 内容，请另存为 .docx 或直接粘贴文本');
  }

  // ---------- PPT / PPTX ----------

  function decodeXmlEntities(s) {
    return String(s || '')
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCodePoint(parseInt(d, 10)); })
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }

  /** 提取 slide XML 中全部文本节点 <a:t> */
  function slideXmlText(xml) {
    const lines = [];
    const re = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
    let m;
    while ((m = re.exec(xml)) !== null) {
      const texts = [];
      const tre = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
      let t;
      while ((t = tre.exec(m[1])) !== null) texts.push(decodeXmlEntities(t[1]));
      const line = texts.join('').trim();
      if (line) lines.push(line);
    }
    if (!lines.length) {
      // 无段落包裹时兜底直接抓取文本节点
      const tre2 = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
      let t2;
      while ((t2 = tre2.exec(xml)) !== null) {
        const line = decodeXmlEntities(t2[1]).trim();
        if (line) lines.push(line);
      }
    }
    return lines.join('\n');
  }

  async function extractPptxText(file, onProgress) {
    if (onProgress) onProgress('正在解析 PPTX 演示文稿', 0);
    const JSZip = await ensureJSZip();
    const buf = await readFileAsBuffer(file);
    const zip = await JSZip.loadAsync(buf);

    const slideIdx = function (name) {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
      return m ? parseInt(m[1], 10) : 0;
    };
    const slides = Object.keys(zip.files)
      .filter(function (n) { return slideIdx(n) > 0; })
      .sort(function (a, b) { return slideIdx(a) - slideIdx(b); });

    if (!slides.length) throw new Error('未在 PPTX 中找到幻灯片内容，文件可能已损坏');

    const parts = [];
    for (let i = 0; i < slides.length; i++) {
      if (onProgress) onProgress('正在解析第 ' + (i + 1) + '/' + slides.length + ' 张幻灯片', i / slides.length);
      const xml = await zip.file(slides[i]).async('string');
      const text = slideXmlText(xml);
      if (text.trim()) parts.push('[第' + (i + 1) + '页] ' + text.trim());
    }
    return parts.join('\n\n');
  }

  // 二进制 .ppt 按记录结构扫描文本原子：TextCharsAtom(4000) / TextBytesAtom(4008) / CString(4026)
  function scanPptRecords(bytes, start, end, out) {
    const dv = dataView(bytes);
    let pos = start;
    while (pos + 8 <= end) {
      const verInst = dv.getUint16(pos, true);
      const ver = verInst & 0xF;
      const type = dv.getUint16(pos + 2, true);
      const len = dv.getUint32(pos + 4, true);
      const body = pos + 8;
      if (body + len > end) break;

      if (type === 4000 || type === 4026) {
        const t = new TextDecoder('utf-16le').decode(bytes.subarray(body, body + len)).replace(/\u0000+$/, '').trim();
        if (t) out.push(t);
      } else if (type === 4008) {
        let t = '';
        try { t = new TextDecoder('gbk').decode(bytes.subarray(body, body + len)); } catch (e) { t = new TextDecoder('utf-8').decode(bytes.subarray(body, body + len)); }
        t = t.replace(/\u0000+$/, '').trim();
        if (t) out.push(t);
      } else if (ver === 0xF) {
        scanPptRecords(bytes, body, body + len, out);
      }
      pos = body + len;
    }
  }

  async function extractPptText(file, onProgress) {
    if (onProgress) onProgress('正在解析 PPT 演示文稿', 0);
    const buf = await readFileAsBuffer(file);
    const bytes = new Uint8Array(buf);
    if (bytes.length < 512) throw new Error('无法识别的 .ppt 文件，请确认文件完整或另存为 .pptx 后重试');
    const CFB = await ensureCfb();
    let ctr;
    try {
      ctr = CFB.read(bytes, { type: 'array' });
    } catch (e) {
      throw new Error('无法识别的 .ppt 文件，请确认文件完整或另存为 .pptx 后重试');
    }
    const stream = CFB.find(ctr, 'PowerPoint Document') || CFB.find(ctr, '/PowerPoint Document');
    if (!stream || !stream.content) throw new Error('未找到幻灯片正文，文件可能已损坏或已加密');

    const doc = toBytes(stream.content);
    const out = [];
    scanPptRecords(doc, 0, doc.length, out);

    // 相邻记录常被拆成多个文本原子，去重后按出现顺序合并
    const seen = {};
    const lines = [];
    out.forEach(function (t) {
      const k = t.replace(/\s+/g, '');
      if (!k || seen[k]) return;
      seen[k] = 1;
      lines.push(t);
    });
    if (!lines.length) throw new Error('未从 PPT 中提取到文字，请另存为 .pptx 后重试');
    return lines.join('\n');
  }

  /**
   * 读取单个文件为纯文本
   * @param {Function} onProgress 进度回调 (提示文本, 0~1 比例)
   * @param {Object} opts { skipVision: true 跳过视觉模型，直接走本地 OCR }
   * @returns {Promise<{ok:boolean,name:string,size:number,text:string,error:string}>}
   */
  async function readText(file, onProgress, opts) {
    const name = file.name || '未命名';
    const ext = (name.split('.').pop() || '').toLowerCase();
    const base = { name: name, size: file.size || 0, ext: ext };

    try {
      let text = '';
      if (ext === 'txt' || ext === 'md' || ext === 'markdown' || ext === 'csv' || ext === 'json') {
        text = await readFileAsText(file);
      } else if (ext === 'pdf') {
        text = await extractPdfText(file, onProgress);
      } else if (ext === 'docx') {
        text = await extractDocxText(file);
      } else if (ext === 'pptx') {
        text = await extractPptxText(file, onProgress);
      } else if (ext === 'ppt') {
        text = await extractPptText(file, onProgress);
      } else if (ext === 'html' || ext === 'htm') {
        text = stripHtml(await readFileAsText(file));
      } else if (isImageName(name)) {
        const useVision = !(opts && opts.skipVision) && typeof LLM !== 'undefined' &&
          typeof LLM.visionConfigured === 'function' && LLM.visionConfigured();
        text = await extractImageText(file, onProgress, useVision);
      } else if (ext === 'doc') {
        text = await extractDocText(file, onProgress);
      } else {
        return Object.assign(base, { ok: false, text: '', error: '不支持的文件类型：.' + ext });
      }

      text = String(text || '').trim();
      if (!text) {
        return Object.assign(base, {
          ok: false,
          text: '',
          error: '未能从文件中提取到文字。若为扫描件/图片，请确认「设置 → 文字识别」已开启并保持联网；或直接粘贴可复制的文字。'
        });
      }
      return Object.assign(base, { ok: true, text: text, error: '' });
    } catch (e) {
      return Object.assign(base, { ok: false, text: '', error: e.message || '读取失败' });
    }
  }

  function download(filename, content, mime) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      a.remove();
    }, 400);
  }

  /**
   * 导出 Word 文档。
   * 生成 Word 兼容的 HTML 并以下载方式保存为 .doc，Word / WPS 可直接打开编辑。
   * @param {string} filename 不含扩展名
   * @param {Array} blocks [{type:'h1'|'h2'|'h3'|'p'|'li'|'table', text, rows}]
   */
  function exportWord(filename, blocks) {
    const body = (blocks || []).map(function (b) {
      if (b.type === 'h1') return '<h1>' + UI.esc(b.text) + '</h1>';
      if (b.type === 'h2') return '<h2>' + UI.esc(b.text) + '</h2>';
      if (b.type === 'h3') return '<h3>' + UI.esc(b.text) + '</h3>';
      if (b.type === 'li') return '<li>' + UI.esc(b.text) + '</li>';
      if (b.type === 'table') {
        const head = '<tr>' + (b.head || []).map(function (h) { return '<th>' + UI.esc(h) + '</th>'; }).join('') + '</tr>';
        const rows = (b.rows || []).map(function (r) {
          return '<tr>' + r.map(function (c) { return '<td>' + UI.esc(c) + '</td>'; }).join('') + '</tr>';
        }).join('');
        return '<table border="1" cellspacing="0" cellpadding="6">' + head + rows + '</table>';
      }
      return '<p>' + UI.esc(b.text || '').replace(/\n/g, '<br>') + '</p>';
    }).join('\n');

    const html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" ' +
      'xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">' +
      '<head><meta charset="utf-8"><title>' + UI.esc(filename) + '</title>' +
      '<style>' +
      'body{font-family:"Microsoft YaHei","PingFang SC",sans-serif;font-size:11pt;line-height:1.75;color:#222;} ' +
      'h1{font-size:18pt;color:#203480;margin:18pt 0 10pt;} ' +
      'h2{font-size:14pt;color:#3248A1;margin:14pt 0 8pt;} ' +
      'h3{font-size:12pt;color:#4864C2;margin:10pt 0 6pt;} ' +
      'p{margin:6pt 0;} li{margin:3pt 0 3pt 18pt;} ' +
      'table{border-collapse:collapse;width:100%;margin:8pt 0;font-size:10.5pt;} ' +
      'th{background:#E9ECFB;color:#203480;font-weight:bold;text-align:left;} ' +
      'td,th{border:1px solid #C5CCF0;padding:5pt;} ' +
      '</style></head><body>' + body + '</body></html>';

    download(filename + '.doc', '\ufeff' + html, 'application/msword');
  }

  return {
    ACCEPT: ACCEPT,
    readText: readText,
    isImageName: isImageName,
    imageDataUrl: imageDataUrl,
    exportWord: exportWord,
    download: download,
    loadScript: loadScript
  };
})();
