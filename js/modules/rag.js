/* 知识库模块（RAG 框架）
 *
 * 已完成：文档录入、切块、检索、建档成册、成册导出。
 * 检索：当前使用中文二元组 + 余弦相似度的离线实现，零依赖、不外传数据。
 * 预留：setEmbeddingProvider() 可替换为向量检索（本地模型或云端 embedding），
 *       文档入库与检索调用方无需改动。
 */

const RagPage = (() => {

  const CHUNK_SIZE = 520;
  const CHUNK_OVERLAP = 60;
  const TOP_K = 5;

  // 向量检索提供者，接入后替代默认的关键词检索
  let embeddingProvider = null;

  let busy = false;
  let searchResults = null;

  // 切页缓存：静态 DOM 之外的状态与提示统一存于模块变量，返回本页时恢复
  let ingestStatusHtml = '';
  let statusSeq = 0;
  let searchQuery = '';
  let formDraft = { bank: '', pasteTitle: '', pasteText: '' };

  function setIngestStatus(html, ttl) {
    const seq = ++statusSeq;
    ingestStatusHtml = html;
    const host = document.getElementById('ragIngestStatus');
    if (host) host.innerHTML = html;
    if (ttl) {
      setTimeout(function () {
        if (statusSeq === seq) setIngestStatus('');
      }, ttl);
    }
  }

  // ---------- 任务控制 ----------
  let activeTask = null;
  let activeController = null;
  let taskPaused = false;
  let taskCancelled = false;
  let lastProgress = { label: '', pct: 0, detail: '' };

  function beginTask() {
    taskPaused = false;
    taskCancelled = false;
    lastProgress = { label: '', pct: 0, detail: '' };
    activeController = new AbortController();
    activeTask = ProgressHub.start('rag');
  }

  function endTask(ok) {
    if (!activeTask) return;
    if (ok) activeTask.done(); else activeTask.fail();
    activeTask = null;
    activeController = null;
  }

  function controls() {
    return { pause: 'RagPage.togglePause()', stop: 'RagPage.cancelTask()', paused: taskPaused };
  }

  function writeProgress(label, pct, detail) {
    if (taskPaused) return;
    lastProgress = { label: label, pct: pct, detail: detail };
    if (activeTask) activeTask.update(pct);
    setIngestStatus(UI.progressHtml(label, pct, detail, controls()));
  }

  function renderProgress() {
    if (!lastProgress.label) return;
    setIngestStatus(UI.progressHtml(lastProgress.label, lastProgress.pct, lastProgress.detail, controls()));
  }

  function waitWhilePaused() {
    return new Promise(function (resolve) {
      const t = setInterval(function () {
        if (!taskPaused || taskCancelled) { clearInterval(t); resolve(); }
      }, 150);
    });
  }

  function cancelTask() {
    if (!activeTask) return;
    taskCancelled = true;
    if (activeController) LLM.abort(activeController);
    activeTask.stop();
    activeTask = null;
    activeController = null;
    busy = false;
    setIngestStatus('<div class="notice warn"><span class="notice-icon">!</span><div>任务已中断，本次进度已取消</div></div>', 4000);
  }

  function togglePause() {
    if (!activeTask) return;
    taskPaused = !taskPaused;
    activeTask.paused(taskPaused);
    renderProgress();
    UI.toast(taskPaused ? '进度显示已暂停（请求仍在进行），可继续或中断' : '已继续');
  }

  // ---------- 文本处理 ----------

  function normalize(text) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** 按段落与长度切块，保留重叠以维持上下文连续性 */
  function splitChunks(text) {
    const clean = normalize(text);
    if (!clean) return [];

    const paras = clean.split('\n').filter(function (p) { return p.trim(); });
    const chunks = [];
    let buf = '';

    function flush() {
      const t = buf.trim();
      if (t) chunks.push(t);
      buf = '';
    }

    paras.forEach(function (p) {
      if (p.length > CHUNK_SIZE * 1.6) {
        // 超长段落按句号进一步切分
        flush();
        const sents = p.split(/(?<=[。！？；.!?;])/);
        let cur = '';
        sents.forEach(function (s) {
          if ((cur + s).length > CHUNK_SIZE) {
            if (cur) chunks.push(cur.trim());
            cur = s;
          } else {
            cur += s;
          }
        });
        if (cur.trim()) chunks.push(cur.trim());
        return;
      }

      if ((buf + '\n' + p).length > CHUNK_SIZE) {
        flush();
        // 重叠：取上一块尾部若干字符作为上下文衔接
        const prev = chunks[chunks.length - 1];
        buf = prev ? prev.slice(-CHUNK_OVERLAP) + '\n' + p : p;
      } else {
        buf = buf ? buf + '\n' + p : p;
      }
    });

    flush();
    return chunks.filter(function (c) { return c.length >= 12; });
  }

  function gramVector(text) {
    const clean = String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    const vec = {};
    for (let i = 0; i < clean.length - 1; i++) {
      const g = clean.slice(i, i + 2);
      vec[g] = (vec[g] || 0) + 1;
    }
    // 单字兜底，保证极短查询也能命中
    for (let i = 0; i < clean.length; i++) {
      const g = clean.charAt(i);
      vec[g] = (vec[g] || 0) + 0.35;
    }
    return vec;
  }

  function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (const k in a) {
      na += a[k] * a[k];
      if (b[k]) dot += a[k] * b[k];
    }
    for (const k in b) nb += b[k] * b[k];
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  // ---------- 入库 ----------

  function ingestDoc(name, text, bank, meta) {
    let chunks = splitChunks(text);
    if (!chunks.length) {
      // 短文本（如仅有一两行字的图片笔记）低于切块阈值时按单块保留
      const brief = normalize(text);
      if (!brief) return { ok: false, error: '未能从内容中切分出有效片段' };
      chunks = [brief];
    }

    const m = meta || {};
    const docId = Store.uid('doc');
    const now = Date.now();
    const doc = {
      id: docId,
      name: name,
      sourceName: m.sourceName || name,
      bank: bank || '未分类',
      chars: text.length,
      chunkCount: chunks.length,
      summary: m.summary || '',
      outline: Array.isArray(m.outline) ? m.outline.slice(0, 12) : [],
      issues: Array.isArray(m.issues) ? m.issues.slice(0, 12) : [],
      needsReview: !!m.needsReview,
      createdAt: now
    };

    const chunkObjs = chunks.map(function (c, i) {
      return {
        id: docId + '_' + i,
        docId: docId,
        docName: name,
        bank: doc.bank,
        seq: i,
        text: c,
        vec: embeddingProvider ? null : gramVector(c)
      };
    });

    Store.data.rag.docs.push(doc);
    Store.data.rag.chunks = Store.data.rag.chunks.concat(chunkObjs);
    Store.save();
    Store.emit('rag:change', doc);

    if (embeddingProvider) {
      embeddingProvider.embedBatch(chunks).then(function (vectors) {
        chunkObjs.forEach(function (c, i) { c.vec = vectors[i]; });
        Store.save();
      }).catch(function (e) {
        console.warn('[rag] embedding 失败，回退关键词向量', e);
        chunkObjs.forEach(function (c) { if (!c.vec) c.vec = gramVector(c.text); });
        Store.save();
      });
    }

    return { ok: true, doc: doc };
  }

  // ---------- 检索 ----------

  /**
   * 检索相关片段，供知识库页与内置助手共用
   * @returns {Promise<Array<{text,docName,bank,score}>>}
   */
  async function search(query, topK) {
    const q = String(query || '').trim();
    if (!q) return [];
    const chunks = Store.data.rag.chunks || [];
    if (!chunks.length) return [];

    const k = topK || TOP_K;

    if (embeddingProvider) {
      const qv = await embeddingProvider.embed(q);
      return chunks
        .map(function (c) { return { text: c.text, docId: c.docId, docName: c.docName, bank: c.bank, seq: c.seq || 0, score: cosine(qv, c.vec || {}) }; })
        .filter(function (r) { return r.score > 0.15; })
        .sort(function (a, b) { return b.score - a.score; })
        .slice(0, k);
    }

    const qv = gramVector(q);
    return chunks
      .map(function (c) { return { text: c.text, docId: c.docId, docName: c.docName, bank: c.bank, seq: c.seq || 0, score: cosine(qv, c.vec || gramVector(c.text)) }; })
      .filter(function (r) { return r.score > 0.08; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, k);
  }

  // 疑问词不参与相关性判定，避免"XX是什么意思"因"意思"命中无关资料
  const STOP_TERMS = /^(什么|怎么|如何|为什么|是什|什么|么意|意思|这个|那个|一下|请问|帮我|告诉|哪些|哪个|是否|可以|需要|问题|定义)$/;

  function queryTerms(text) {
    const s = String(text || '').toLowerCase();
    const out = [];
    (s.match(/[a-z][a-z0-9]{1,}/g) || []).forEach(function (w) { out.push(w); });
    const cn = s.replace(/[^\u4e00-\u9fa5]/g, '');
    for (let i = 0; i < cn.length - 1; i++) {
      const g = cn.slice(i, i + 2);
      if (!STOP_TERMS.test(g)) out.push(g);
    }
    return out.filter(function (t, i, arr) { return arr.indexOf(t) === i; }).slice(0, 20);
  }

  /**
   * 组装带编号的参考资料文本，用于提示词
   * opts.strict：问 AI 专用。要求命中片段包含查询核心词且相关度达标，否则返回空。
   */
  async function buildContext(query, topK, opts) {
    const o = opts || {};
    let hits = await search(query, topK || TOP_K);
    if (!hits.length) return { context: '', hits: [] };

    if (o.strict) {
      const terms = queryTerms(query);
      if (terms.length) {
        hits = hits.filter(function (h) {
          const hay = String(h.text || '').toLowerCase();
          return terms.some(function (t) { return hay.indexOf(t) >= 0; });
        });
      }
      hits = hits.filter(function (h) { return h.score >= 0.18; });
      if (!hits.length) return { context: '', hits: [] };
    }

    const docMap = {};
    (Store.data.rag.docs || []).forEach(function (d) { docMap[d.id] = d; });
    const context = hits.map(function (h, i) {
      const doc = docMap[h.docId] || {};
      const outline = (doc.outline || []).length ? '\n知识框架：' + doc.outline.join('；') : '';
      return '[' + (i + 1) + '] 来源：' + (doc.name || h.docName) + ' 第' + ((h.seq || 0) + 1) + '段' +
        (h.bank ? '（' + h.bank + '）' : '') + outline + '\n内容：' + h.text;
    }).join('\n\n');
    return { context: context, hits: hits };
  }

  // ---------- 册管理 ----------

  function banks() {
    const map = {};
    (Store.data.rag.docs || []).forEach(function (d) {
      const b = d.bank || '未分类';
      if (!map[b]) map[b] = { name: b, docs: [], chunks: 0 };
      map[b].docs.push(d);
      map[b].chunks += d.chunkCount || 0;
    });
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  function renameBank(name) {
    UI.prompt('重命名知识册', '新名称', name).then(function (next) {
      const target = String(next || '').trim();
      if (!target || target === name) return;
      if (banks().some(function (b) { return b.name === target; })) {
        UI.toast('该名称已存在');
        return;
      }
      (Store.data.rag.docs || []).forEach(function (d) {
        if ((d.bank || '未分类') === name) d.bank = target;
      });
      (Store.data.rag.chunks || []).forEach(function (c) {
        if ((c.bank || '未分类') === name) c.bank = target;
      });
      Store.save();
      searchResults = null;
      render();
      Store.emit('rag:change', null);
      UI.toast('已重命名为「' + target + '」');
    });
  }

  function previewDoc(id) {
    const doc = (Store.data.rag.docs || []).find(function (d) { return d.id === id; });
    if (!doc) return;
    const chunks = (Store.data.rag.chunks || [])
      .filter(function (c) { return c.docId === id; })
      .sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
    const metaHtml = [
      doc.needsReview
        ? '<div class="notice warn"><span class="notice-icon">!</span><div>部分内容未经可靠纠错，已标记待复核。请对照原文确认后再用于复习。</div></div>'
        : '',
      doc.summary ? '<div class="doc-summary"><span class="ex-title">内容摘要</span>' + UI.esc(doc.summary) + '</div>' : '',
      (doc.outline || []).length
        ? '<div class="doc-outline"><span class="ex-title">知识框架</span><ul>' +
        doc.outline.map(function (x) { return '<li>' + UI.esc(x) + '</li>'; }).join('') + '</ul></div>'
        : '',
      (doc.issues || []).length
        ? '<div class="doc-issues"><span class="ex-title">整理说明</span><ul>' +
        doc.issues.map(function (x) { return '<li>' + UI.esc(x) + '</li>'; }).join('') + '</ul></div>'
        : ''
    ].join('');

    const body = chunks.length
      ? chunks.map(function (c, i) {
        return '<div class="snippet"><div class="src">第 ' + (i + 1) + ' 段</div>' + UI.esc(c.text) + '</div>';
      }).join('')
      : '<div class="text-sm text-muted">该文档没有可显示的片段</div>';

    const wrap = document.createElement('div');
    wrap.className = 'modal-center';
    wrap.id = 'docPreviewModal';
    wrap.innerHTML =
      '<div class="modal-dialog" style="max-width:640px;max-height:86vh">' +
      '<div class="guide-title">' + UI.esc(doc.name) + '</div>' +
      '<div class="guide-sub">' + UI.esc(doc.bank || '未分类') + ' · ' + chunks.length + ' 个片段 · ' +
      UI.fmtSize(doc.chars || 0) + '文本' + (doc.sourceName && doc.sourceName !== doc.name ? ' · 原文件：' + UI.esc(doc.sourceName) : '') + '</div>' +
      '<div class="mt-12" style="max-height:58vh;overflow:auto">' + metaHtml + body + '</div>' +
      '<div class="modal-actions"><button class="btn btn-primary" data-act="close">关闭</button></div>' +
      '</div>';
    document.body.appendChild(wrap);
    requestAnimationFrame(function () { wrap.classList.add('show'); });
    wrap.addEventListener('click', function (e) {
      const act = e.target.getAttribute && e.target.getAttribute('data-act');
      if (act === 'close' || e.target === wrap) {
        wrap.classList.remove('show');
        setTimeout(function () { wrap.remove(); }, 240);
      }
    });
  }

  function renameDoc(id) {
    const doc = (Store.data.rag.docs || []).find(function (d) { return d.id === id; });
    if (!doc) return;
    UI.prompt('重命名文档', '文档名称', doc.name).then(function (next) {
      const target = String(next || '').trim();
      if (!target || target === doc.name) return;
      doc.name = target;
      (Store.data.rag.chunks || []).forEach(function (c) {
        if (c.docId === id) c.docName = target;
      });
      Store.save();
      searchResults = null;
      render();
      Store.emit('rag:change', null);
      UI.toast('文档已重命名');
    });
  }

  function moveDoc(id) {
    const doc = (Store.data.rag.docs || []).find(function (d) { return d.id === id; });
    if (!doc) return;
    UI.prompt('移动文档', '目标知识册名称', doc.bank || '未分类').then(function (next) {
      const target = String(next || '').trim();
      if (!target || target === doc.bank) return;
      doc.bank = target;
      (Store.data.rag.chunks || []).forEach(function (c) {
        if (c.docId === id) c.bank = target;
      });
      Store.save();
      searchResults = null;
      render();
      Store.emit('rag:change', null);
      UI.toast('已移动到「' + target + '」');
    });
  }

  function removeDoc(id) {
    UI.confirm('删除文档', '该文档及其全部知识点片段将被移除。', '删除').then(function (ok) {
      if (!ok) return;
      Store.data.rag.docs = Store.data.rag.docs.filter(function (d) { return d.id !== id; });
      Store.data.rag.chunks = Store.data.rag.chunks.filter(function (c) { return c.docId !== id; });
      Store.save();
      searchResults = null;
      render();
      UI.toast('已删除');
    });
  }

  function exportBank(bankName) {
    const docs = (Store.data.rag.docs || []).filter(function (d) { return (d.bank || '未分类') === bankName; });
    if (!docs.length) { UI.toast('该册下没有文档'); return; }

    const blocks = [{ type: 'h1', text: bankName }];
    docs.forEach(function (d) {
      blocks.push({ type: 'h2', text: d.name });
      const cs = (Store.data.rag.chunks || [])
        .filter(function (c) { return c.docId === d.id; })
        .sort(function (a, b) { return a.seq - b.seq; });
      cs.forEach(function (c) { blocks.push({ type: 'p', text: c.text }); });
    });
    FileIO.exportWord(bankName.replace(/[\\/:*?"<>|]/g, '_'), blocks);
    UI.toast('已导出成册文档');
  }

  // ---------- AI 整理 ----------

  /**
   * 大模型校对 OCR 错字、生成标题与知识框架。
   * 失败时由调用方回退为原文，不阻断收录。
   */
  async function organizeWithAI(name, text, onProgress, controller) {
    if (!LLM.isConfigured() || !text.trim()) {
      return {
        name: name.replace(/\.[^.]+$/, ''), text: text, summary: '', outline: [],
        issues: ['未配置模型或内容为空，原文未经 AI 纠错'], degraded: true
      };
    }

    const SEGMENT = 10000;
    const segments = [];
    for (let i = 0; i < text.length && segments.length < 3; i += SEGMENT) {
      segments.push(text.slice(i, i + SEGMENT));
    }
    const tail = segments.length * SEGMENT < text.length ? text.slice(segments.length * SEGMENT) : '';

    const results = [];
    const plainFlags = [];
    for (let i = 0; i < segments.length; i++) {
      let lastPaint = 0;
      const msgs = Skills.build('ragOrganize', '原始资料名称：' + name + '\n\n资料内容：\n' + segments[i]);
      const raw = await LLM.chat(msgs, {
        maxTokens: 14000,
        temperature: 0.1,
        jsonMode: true,
        controller: controller,
        onDelta: function (d, full) {
          const now = Date.now();
          if (now - lastPaint < 150) return;
          lastPaint = now;
          if (onProgress) {
            onProgress('AI 正在整理第 ' + (i + 1) + '/' + segments.length + ' 部分',
              Math.min(0.95, full.length / Math.max(2000, segments[i].length * 1.1)));
          }
        }
      });
      let json = null;
      try {
        json = LLM.parseJSON(raw);
      } catch (e) {
        // 非标准输出模型返回纯文本：保留原文，标记待复核
        json = {};
        plainFlags[i] = true;
      }
      results.push(json || {});
      if (onProgress) onProgress('AI 正在整理第 ' + (i + 1) + '/' + segments.length + ' 部分', 1);
    }

    const first = results[0] || {};
    const title = String(first.title || '').trim().slice(0, 30) || name.replace(/\.[^.]+$/, '');
    const summary = String(first.summary || '').trim().slice(0, 300);
    const outline = [];
    results.forEach(function (r) {
      (Array.isArray(r.outline) ? r.outline : []).forEach(function (x) {
        const t = String(x).trim().slice(0, 40);
        if (t && outline.indexOf(t) < 0) outline.push(t);
      });
    });
    const issues = [];
    let degraded = false;
    results.forEach(function (r) {
      (Array.isArray(r && r.issues) ? r.issues : []).forEach(function (x) {
        const t = String(x).trim().slice(0, 40);
        if (t && issues.indexOf(t) < 0) issues.push(t);
      });
    });

    const cleanedParts = results.map(function (r, i) {
      const c = String((r && r.cleaned) || '').trim();
      // 清洗结果过短视为模型未返回有效正文，保留原文但标记待复核
      if (c && c.length >= Math.min(80, segments[i].length * 0.15)) return c;
      degraded = true;
      if (plainFlags[i]) issues.push('第 ' + (i + 1) + ' 段模型返回非 JSON 纯文本，已保留原文待复核');
      else issues.push('第 ' + (i + 1) + ' 段未返回有效清洗结果，已保留原文待复核');
      return segments[i];
    });
    if (tail) {
      degraded = true;
      issues.push('超出 AI 处理上限的尾部内容按原文保留，需人工复核');
    }
    const cleaned = cleanedParts.join('\n') + (tail ? '\n' + tail : '');

    return {
      name: title,
      text: cleaned || text,
      summary: summary,
      outline: outline.slice(0, 12),
      issues: issues.slice(0, 12),
      degraded: degraded
    };
  }

  /**
   * 图片资料整理：视觉模型一步完成识别、纠错与知识框架构建。
   * 未配置看图能力时返回 null，由调用方回退到「本地 OCR + 文本整理」。
   */
  async function organizeImageWithAI(file, onProgress, controller) {
    if (typeof LLM === 'undefined' || typeof LLM.visionConfigured !== 'function' || !LLM.visionConfigured()) return null;
    if (onProgress) onProgress('视觉模型识别整理中', 0.05);
    const dataUrl = await FileIO.imageDataUrl(file, 1600);
    const startedAt = Date.now();
    let lastPaint = 0;
    const msgs = Skills.build('imageOrganize', [
      { type: 'text', text: '请识别这张图片中的资料并按要求整理。' },
      { type: 'image_url', image_url: { url: dataUrl } }
    ]);
    const raw = await LLM.chat(msgs, {
      maxTokens: 8000,
      temperature: 0.1,
      jsonMode: true,
      controller: controller,
      onDelta: function (d, full) {
        const now = Date.now();
        if (now - lastPaint < 150) return;
        lastPaint = now;
        const sec = Math.max(1, Math.round((now - startedAt) / 1000));
        if (onProgress) {
          onProgress('视觉模型识别整理中（已接收 ' + full.length + ' 字，' + sec + ' 秒）',
            Math.min(0.92, full.length / 2500));
        }
      }
    });
    let json = null;
    let plainFallback = false;
    try {
      json = LLM.parseJSON(raw);
    } catch (e) {
      json = null;
    }
    // OCR 专用模型通常只输出转写文本/Markdown，按纯文本入库并标记待复核
    if (!json || (!json.cleaned && !json.text)) {
      plainFallback = true;
      json = { cleaned: String(raw || '').trim(), issues: [] };
    }
    const cleaned = String((json && (json.cleaned || json.text)) || '').trim();
    const issues = (Array.isArray(json && json.issues) ? json.issues : []).map(function (x) {
      return String(x).trim().slice(0, 40);
    }).filter(Boolean).slice(0, 12);
    if (plainFallback) issues.unshift('模型返回非 JSON 纯文本，已按原文入库');
    if (cleaned.length < 8 || !/[\u4e00-\u9fa5A-Za-z0-9]{4}/.test(cleaned)) {
      throw new Error('视觉模型未识别出有效文字' + (issues.length ? '：' + issues.join('；') : ''));
    }
    const title = String((json && json.title) || '').trim().slice(0, 30) || file.name.replace(/\.[^.]+$/, '');
    const outline = (Array.isArray(json && json.outline) ? json.outline : []).map(function (x) {
      return String(x).trim().slice(0, 40);
    }).filter(Boolean).slice(0, 12);
    return {
      name: title,
      text: cleaned,
      summary: String((json && json.summary) || '').trim().slice(0, 300),
      outline: outline,
      issues: issues,
      degraded: plainFallback
    };
  }

  // ---------- 界面 ----------

  function bindDropZone() {
    const zone = document.getElementById('ragDropZone');
    if (!zone || zone.dataset.bound) return;
    zone.dataset.bound = '1';
    ['dragenter', 'dragover'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.remove('dragover');
      });
    });
    zone.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        onFilesPicked(e.dataTransfer.files);
      }
    });
  }

  function cacheForm() {
    const bankInput = document.getElementById('ragBankInput');
    const titleEl = document.getElementById('ragPasteTitle');
    const textEl = document.getElementById('ragPasteText');
    formDraft = {
      bank: bankInput ? bankInput.value.trim() : formDraft.bank,
      pasteTitle: titleEl ? titleEl.value : formDraft.pasteTitle,
      pasteText: textEl ? textEl.value : formDraft.pasteText
    };
    return formDraft;
  }

  function restoreForm() {
    const bankInput = document.getElementById('ragBankInput');
    const titleEl = document.getElementById('ragPasteTitle');
    const textEl = document.getElementById('ragPasteText');
    if (bankInput && !bankInput.value) bankInput.value = formDraft.bank;
    if (titleEl && !titleEl.value) titleEl.value = formDraft.pasteTitle;
    if (textEl && !textEl.value) textEl.value = formDraft.pasteText;

    [['ragBankInput', 'bank'], ['ragPasteTitle', 'pasteTitle'], ['ragPasteText', 'pasteText']].forEach(function (pair) {
      const el = document.getElementById(pair[0]);
      if (el && !el.dataset.cached) {
        el.dataset.cached = '1';
        el.addEventListener('input', cacheForm);
        el.addEventListener('change', cacheForm);
      }
    });

    if (searchQuery) {
      const searchInput = document.getElementById('ragSearchInput');
      if (searchInput && !searchInput.value) searchInput.value = searchQuery;
    }
    const searchInput = document.getElementById('ragSearchInput');
    if (searchInput && !searchInput.dataset.cached) {
      searchInput.dataset.cached = '1';
      searchInput.addEventListener('input', function () { searchQuery = searchInput.value; });
    }
    const statusHost = document.getElementById('ragIngestStatus');
    if (statusHost) statusHost.innerHTML = ingestStatusHtml;
  }

  async function onFilesPicked(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    if (busy) { UI.toast('文件正在处理中，请稍候'); return; }

    const bankInput = document.getElementById('ragBankInput');
    const bank = (bankInput && bankInput.value.trim()) || '未分类';
    cacheForm();
    busy = true;
    beginTask();

    let okCount = 0;
    const errors = [];

    const update = function (idx, msg, frac) {
      const pct = Math.round(((idx + Math.max(0, Math.min(1, frac || 0))) / files.length) * 100);
      writeProgress(
        '正在收录（' + (idx + 1) + '/' + files.length + '）',
        pct,
        files[idx].name + (msg ? ' · ' + msg : '')
      );
    };

    try {
      for (let i = 0; i < files.length; i++) {
        if (taskPaused) await waitWhilePaused();
        if (taskCancelled) return;
        // 图片资料且视觉接口可用：一步完成识别、纠错与知识框架整理
        if (FileIO.isImageName(files[i].name) && typeof LLM !== 'undefined' && LLM.visionConfigured()) {
          let imgOrganized = null;
          try {
            update(i, '视觉模型识别整理中', 0.05);
            imgOrganized = await organizeImageWithAI(files[i], function (msg, frac) {
              update(i, msg, 0.05 + Math.max(0, Math.min(1, frac || 0)) * 0.85);
            }, activeController);
          } catch (e) {
            if (taskCancelled || /取消/.test(e.message || '')) throw e;
            imgOrganized = null;
          }
          if (taskCancelled) return;
          if (imgOrganized) {
            update(i, '写入知识库', 1);
            const resImg = ingestDoc(imgOrganized.name, imgOrganized.text, bank, {
              sourceName: files[i].name, summary: imgOrganized.summary,
              outline: imgOrganized.outline, issues: imgOrganized.issues,
              needsReview: imgOrganized.degraded
            });
            if (resImg.ok) okCount++;
            else errors.push(files[i].name + '：' + resImg.error);
            continue;
          }
          // 视觉整理失败：回退本地 OCR 与原文本整理
        }

        update(i, '准备读取', 0);
        const r = await FileIO.readText(files[i], function (msg, frac) { update(i, msg, (frac || 0) * 0.4); }, { skipVision: true });
        if (taskCancelled) return;
        update(i, '解析完成', 0.4);
        if (!r.ok) { errors.push(r.name + '：' + r.error); continue; }

        let organized;
        try {
          organized = await organizeWithAI(r.name, r.text, function (msg, frac) {
            update(i, msg, 0.4 + Math.max(0, Math.min(1, frac || 0)) * 0.55);
          }, activeController);
        } catch (e) {
          if (/取消/.test(e.message)) throw e;
          organized = { name: r.name.replace(/\.[^.]+$/, ''), text: r.text, summary: '', outline: [] };
        }
        if (taskCancelled) return;
        update(i, '写入知识库', 1);
        const res = ingestDoc(organized.name, organized.text, bank, {
          sourceName: r.name, summary: organized.summary, outline: organized.outline,
          issues: organized.issues, needsReview: organized.degraded
        });
        if (res.ok) okCount++;
        else errors.push(r.name + '：' + res.error);
      }
      endTask(true);
    } catch (e) {
      if (taskCancelled) { busy = false; return; }
      endTask(false);
      setIngestStatus('<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message || '收录失败') + '</div></div>', 6000);
    } finally {
      busy = false;
    }

    const input = document.getElementById('ragFileInput');
    if (input) input.value = '';

    setIngestStatus(okCount
      ? '<div class="notice ok"><span class="notice-icon">✓</span><div>已收录 ' + okCount + ' 份文档到「' + UI.esc(bank) + '」' +
      (errors.length ? '；' + errors.length + ' 份失败：' + UI.esc(errors.join('；')) : '') + '</div></div>'
      : '<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(errors.join('\n') || '未收录任何文档') + '</div></div>', 6000);
    render();
  }

  /** 对已收录文档重新做 AI 纠错、标题与知识框架整理 */
  async function organizeDoc(id) {
    if (busy) { UI.toast('有任务正在进行，请稍候'); return; }
    const doc = (Store.data.rag.docs || []).find(function (d) { return d.id === id; });
    if (!doc) return;
    if (!LLM.isConfigured()) { UI.toast('请先配置大模型接口'); return; }

    const oldChunks = (Store.data.rag.chunks || [])
      .filter(function (c) { return c.docId === id; })
      .sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
    if (!oldChunks.length) { UI.toast('该文档没有可整理的片段'); return; }

    busy = true;
    beginTask();
    try {
      writeProgress('AI 正在重新整理文档', 5, doc.name);
      const organized = await organizeWithAI(
        doc.sourceName || doc.name,
        oldChunks.map(function (c) { return c.text; }).join('\n'),
        function (msg, frac) { writeProgress('AI 正在重新整理文档', Math.round(5 + frac * 90), msg); },
        activeController
      );
      if (taskCancelled) return;
      writeProgress('更新知识库', 100, organized.name);

      const rebuilt = splitChunks(organized.text);
      if (!rebuilt.length) throw new Error('整理后的内容为空，已保留原文');
      const chunkObjs = rebuilt.map(function (c, i) {
        return {
          id: doc.id + '_' + i, docId: doc.id, docName: organized.name, bank: doc.bank,
          seq: i, text: c, vec: embeddingProvider ? null : gramVector(c)
        };
      });
      Store.data.rag.chunks = (Store.data.rag.chunks || []).filter(function (c) { return c.docId !== id; }).concat(chunkObjs);
      doc.name = organized.name;
      doc.summary = organized.summary;
      doc.outline = organized.outline;
      doc.issues = organized.issues || [];
      doc.needsReview = !!organized.degraded;
      doc.chars = organized.text.length;
      doc.chunkCount = chunkObjs.length;
      Store.save();
      if (embeddingProvider) {
        embeddingProvider.embedBatch(rebuilt).then(function (vecs) {
          chunkObjs.forEach(function (c, i) { c.vec = vecs[i]; });
          Store.save();
        }).catch(function () { /* 向量化失败不影响本地检索回退 */ });
      }
      Store.emit('rag:change', doc);
      searchResults = null;
      endTask(true);
      setIngestStatus('<div class="notice ok"><span class="notice-icon">✓</span><div>已重新整理「' +
        UI.esc(organized.name) + '」</div></div>', 6000);
      render();
      UI.toast('已重新整理：' + organized.name);
    } catch (e) {
      if (taskCancelled) { busy = false; return; }
      endTask(false);
      setIngestStatus('<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message) + '</div></div>', 6000);
    } finally {
      busy = false;
    }
  }

  async function ingestPastedText() {
    if (busy) { UI.toast('文件正在处理中，请稍候'); return; }
    cacheForm();
    const titleEl = document.getElementById('ragPasteTitle');
    const textEl = document.getElementById('ragPasteText');
    const bankEl = document.getElementById('ragBankInput');
    const title = (titleEl && titleEl.value.trim()) || '未命名笔记';
    const text = (textEl && textEl.value.trim()) || '';
    const bank = (bankEl && bankEl.value.trim()) || '未分类';

    if (!text) { UI.toast('请粘贴内容'); return; }
    busy = true;
    beginTask();
    try {
      writeProgress('AI 正在整理这段文本', 5, '正在读取内容');
      const organized = await organizeWithAI(title, text, function (msg, frac) {
        writeProgress('AI 正在整理这段文本', Math.round(5 + Math.max(0, Math.min(1, frac || 0)) * 90), msg);
      }, activeController);
      if (taskCancelled) return;
      writeProgress('写入知识库', 100, organized.name);
      const res = ingestDoc(organized.name, organized.text, bank, {
        sourceName: title, summary: organized.summary, outline: organized.outline,
        issues: organized.issues, needsReview: organized.degraded
      });
      endTask(true);
      if (!res.ok) { UI.toast(res.error); return; }
      if (titleEl) titleEl.value = '';
      if (textEl) textEl.value = '';
      cacheForm();
      setIngestStatus('<div class="notice ok"><span class="notice-icon">✓</span><div>已将「' + UI.esc(organized.name) + '」收录到「' + UI.esc(bank) + '」，共 ' + res.doc.chunkCount + ' 个片段</div></div>', 6000);
      UI.toast('已收录，共 ' + res.doc.chunkCount + ' 个片段');
      render();
    } catch (e) {
      if (taskCancelled) { busy = false; return; }
      endTask(false);
      setIngestStatus('<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message) + '</div></div>');
    } finally {
      busy = false;
    }
  }

  async function doSearch() {
    const input = document.getElementById('ragSearchInput');
    const q = input ? input.value.trim() : '';
    if (!q) { UI.toast('请输入检索内容'); return; }
    searchQuery = q;
    const host = document.getElementById('ragSearchResult');
    if (host) host.innerHTML = UI.loadingHtml('检索中');
    searchResults = await search(q, TOP_K);
    renderSearchResult();
  }

  function renderSearchResult() {
    const host = document.getElementById('ragSearchResult');
    if (!host) return;
    if (!searchResults) { host.innerHTML = ''; return; }
    if (!searchResults.length) {
      host.innerHTML = '<div class="notice warn"><span class="notice-icon">!</span><div>未检索到相关片段。可换用更具体的关键词，或先收录相关资料。</div></div>';
      return;
    }
    host.innerHTML = searchResults.map(function (r, i) {
      return '<div class="snippet">' +
        '<div class="src">[' + (i + 1) + '] ' + UI.esc(r.docName) + ' 第' + ((r.seq || 0) + 1) + '段 · ' + UI.esc(r.bank) +
        '<span style="margin-left:auto;color:var(--text-muted);font-weight:400">相关度 ' + r.score.toFixed(2) + '</span></div>' +
        UI.esc(r.text) + '</div>';
    }).join('');
  }

  function renderStats() {
    const host = document.getElementById('ragStats');
    if (!host) return;
    const docs = Store.data.rag.docs || [];
    const chunks = Store.data.rag.chunks || [];
    const totalChars = docs.reduce(function (a, d) { return a + (d.chars || 0); }, 0);
    host.innerHTML = '<div class="stat-row">' +
      '<div class="stat-item"><div class="label">文档</div><div class="value">' + docs.length + '</div></div>' +
      '<div class="stat-item"><div class="label">知识片段</div><div class="value">' + chunks.length + '</div></div>' +
      '<div class="stat-item"><div class="label">收录字数</div><div class="value">' + (totalChars > 1000 ? Math.round(totalChars / 1000) + '<small>千</small>' : totalChars) + '</div></div>' +
      '</div>';
  }

  function renderBanks() {
    const host = document.getElementById('ragBanks');
    if (!host) return;
    const list = banks();
    if (!list.length) {
      host.innerHTML = '<div class="text-sm text-muted">还没有建档。收录文档时填写册名即可自动归档。</div>';
      return;
    }
    host.innerHTML = list.map(function (b) {
      return '<div class="doc-card" onclick="RagPage.exportBank(\'' + UI.escAttr(b.name) + '\')">' +
        '<div class="doc-icon">' + b.docs.length + '</div>' +
        '<div class="doc-info"><div class="doc-name">' + UI.esc(b.name) + '</div>' +
        '<div class="doc-meta">' + b.docs.length + ' 份文档 · ' + b.chunks + ' 个片段 · 点击导出成册</div></div>' +
        '<span class="doc-action" onclick="event.stopPropagation();RagPage.renameBank(\'' + UI.escAttr(b.name) + '\')">重命名</span>' +
        '<span class="text-muted" style="font-size:16px">›</span>' +
        '</div>';
    }).join('');
  }

  function renderDocs() {
    const host = document.getElementById('ragDocs');
    if (!host) return;
    const docs = (Store.data.rag.docs || []).slice().reverse();
    if (!docs.length) {
      host.innerHTML = '<div class="text-sm text-muted">尚未收录任何资料</div>';
      return;
    }
    host.innerHTML = docs.map(function (d) {
      return '<div class="doc-card">' +
        '<div class="doc-icon">' + Math.max(1, Math.round((d.chars || 0) / 1000)) + 'k</div>' +
        '<div class="doc-info"><div class="doc-name">' + UI.esc(d.name) + '</div>' +
        '<div class="doc-meta">' + UI.esc(d.bank) + ' · ' + d.chunkCount + ' 个片段 · ' + UI.fmtSize(d.chars || 0) + '文本</div></div>' +
        '<span class="doc-action" onclick="RagPage.previewDoc(\'' + d.id + '\')">查看</span>' +
        '<span class="doc-action" onclick="RagPage.organizeDoc(\'' + d.id + '\')">AI 整理</span>' +
        '<span class="doc-action" onclick="RagPage.renameDoc(\'' + d.id + '\')">重命名</span>' +
        '<span class="doc-action" onclick="RagPage.moveDoc(\'' + d.id + '\')">移动</span>' +
        '<span class="doc-del" onclick="RagPage.removeDoc(\'' + d.id + '\')">×</span>' +
        '</div>';
    }).join('');
  }

  function render() {
    restoreForm();
    bindDropZone();
    renderStats();
    renderBanks();
    renderDocs();
    renderSearchResult();
  }

  /** 接入向量检索：provider 需提供 embed(text) 与 embedBatch(texts) */
  function setEmbeddingProvider(provider) {
    embeddingProvider = provider;
    if (provider) {
      // 已入库文档重新向量化
      const chunks = Store.data.rag.chunks || [];
      if (chunks.length) {
        provider.embedBatch(chunks.map(function (c) { return c.text; })).then(function (vecs) {
          chunks.forEach(function (c, i) { c.vec = vecs[i]; });
          Store.save();
          UI.toast('知识库已完成向量化');
        }).catch(function (e) {
          UI.toast('向量化失败：' + e.message);
        });
      }
    }
  }

  return {
    render: render,
    onFilesPicked: onFilesPicked,
    cancelTask: cancelTask,
    togglePause: togglePause,
    organizeDoc: organizeDoc,
    ingestPastedText: ingestPastedText,
    doSearch: doSearch,
    removeDoc: removeDoc,
    previewDoc: previewDoc,
    renameDoc: renameDoc,
    renameBank: renameBank,
    moveDoc: moveDoc,
    exportBank: exportBank,
    search: search,
    buildContext: buildContext,
    banks: banks,
    setEmbeddingProvider: setEmbeddingProvider
  };
})();
