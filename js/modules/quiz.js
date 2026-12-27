/* 答题模块：题库导入、刷题界面、判分与解析
 * 题目结构沿用单文件题库项目的设计：题型三态、选项键值对、答案字母、解析来源标记 */

const QuizPage = (() => {

  let view = 'list';        // list | practice | exam
  let activeBankId = null;
  let filter = 'all';       // all | undone | wrong | star | doubt
  let studyMode = false;
  let exam = null;          // { list, cursor, answers, startedAt, seconds, showingResult }
  let list = [];            // 当前题序
  let cursor = 0;
  let multiPick = [];       // 多选暂存
  let keyword = '';         // 题库内关键词筛选
  let busy = false;

  // 切页缓存：列表页由 renderList 整体重建，导入/生成的提示与表单选择需存于模块变量
  let ingestStatusHtml = '';
  let genStatusHtml = '';
  let ingestSeq = 0;
  let genSeq = 0;
  let explainStatus = { qid: '', html: '', busyQid: '' };
  let formDraft = { bankId: '', genBank: '', genCount: '10' };

  function setIngestStatus(html, ttl) {
    const seq = ++ingestSeq;
    ingestStatusHtml = html;
    const host = document.getElementById('quizIngestStatus');
    if (host) host.innerHTML = html;
    if (ttl) setTimeout(function () { if (ingestSeq === seq) setIngestStatus(''); }, ttl);
  }

  function setGenStatus(html, ttl) {
    const seq = ++genSeq;
    genStatusHtml = html;
    const host = document.getElementById('genQuizStatus');
    if (host) host.innerHTML = html;
    if (ttl) setTimeout(function () { if (genSeq === seq) setGenStatus(''); }, ttl);
  }

  // ---------- 任务控制：侧栏进度、暂停、中断 ----------
  let activeTask = null;
  let activeController = null;
  let taskPaused = false;
  let taskCancelled = false;
  let activeStatus = 'ingest';
  let lastProgress = { label: '', pct: 0, detail: '' };

  function beginTask(status) {
    taskPaused = false;
    taskCancelled = false;
    activeStatus = status;
    lastProgress = { label: '', pct: 0, detail: '' };
    activeController = new AbortController();
    activeTask = ProgressHub.start('quiz');
  }

  function endTask(ok) {
    if (!activeTask) return;
    if (ok) activeTask.done(); else activeTask.fail();
    activeTask = null;
    activeController = null;
  }

  function controls() {
    return { pause: 'QuizPage.togglePause()', stop: 'QuizPage.cancelTask()', paused: taskPaused };
  }

  function writeProgress(label, pct, detail) {
    if (taskPaused) return;
    lastProgress = { label: label, pct: pct, detail: detail };
    if (activeTask) activeTask.update(pct);
    const html = UI.progressHtml(label, pct, detail, controls());
    if (activeStatus === 'gen') setGenStatus(html);
    else setIngestStatus(html);
  }

  function renderProgress() {
    if (!lastProgress.label) return;
    const html = UI.progressHtml(lastProgress.label, lastProgress.pct, lastProgress.detail, controls());
    if (activeStatus === 'gen') setGenStatus(html);
    else setIngestStatus(html);
  }

  function cancelTask() {
    if (!activeTask) return;
    taskCancelled = true;
    if (activeController) LLM.abort(activeController);
    activeTask.stop();
    activeTask = null;
    activeController = null;
    busy = false;
    const msg = '<div class="notice warn"><span class="notice-icon">!</span><div>任务已中断，本次进度已取消</div></div>';
    if (activeStatus === 'gen') setGenStatus(msg, 4000);
    else setIngestStatus(msg, 4000);
  }

  function togglePause() {
    if (!activeTask) return;
    taskPaused = !taskPaused;
    activeTask.paused(taskPaused);
    renderProgress();
    UI.toast(taskPaused ? '进度显示已暂停（请求仍在进行），可继续或中断' : '已继续');
  }

  // ---------- 工具 ----------

  function questionsOf(bankId) {
    return (Store.data.quiz.questions || []).filter(function (q) { return q.bankId === bankId; });
  }

  function recordOf(qid) {
    return (Store.data.quiz.records || {})[qid] || null;
  }

  function normAnswer(s) {
    return String(s || '').toUpperCase().split('').sort().join('');
  }

  function bankStats(bankId) {
    const qs = questionsOf(bankId);
    let done = 0, graded = 0, right = 0, wrong = 0;
    qs.forEach(function (q) {
      const r = recordOf(q.id);
      if (r) {
        done++;
        if (!r.pending) { graded++; if (r.ok) right++; else wrong++; }
      }
    });
    return {
      total: qs.length, done: done, graded: graded, right: right, wrong: wrong,
      rate: graded ? Math.round(right / graded * 100) : 0,
      progress: qs.length ? Math.round(done / qs.length * 100) : 0
    };
  }

  const DEFAULT_ICONS = [
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19V5l8 9V5l8 9v5"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.5 4 5.6 4 9s-1.4 6.5-4 9c-2.6-2.5-4-5.6-4-9s1.4-6.5 4-9z"/></svg>',
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 5-3.3 8.3-8 9-4.7-.7-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg>'
  ];

  function safeSvg(raw) {
    const m = String(raw || '').trim().match(/<svg[\s\S]*?<\/svg>/i);
    if (!m) return '';
    const allowedEl = /^(svg|path|circle|rect|line|polyline|polygon|ellipse|g)$/i;
    const allowedAttr = /^(viewbox|xmlns|width|height|fill|stroke|stroke-width|stroke-linecap|stroke-linejoin|opacity|d|cx|cy|r|rx|ry|x|y|x1|y1|x2|y2|points|transform)$/i;
    let out = m[0].replace(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g, function (all, close, name, attrs, self) {
      name = name.toLowerCase();
      if (!allowedEl.test(name)) return '';
      let clean = '';
      attrs.replace(/([a-zA-Z:-]+)\s*=\s*(["'])([\s\S]*?)\2/g, function (x, key, q, val) {
        const v = String(val);
        if (!allowedAttr.test(key) || /^on/i.test(key) || /javascript:|url\(|data:/i.test(v)) return '';
        clean += ' ' + key + '="' + v.replace(/"/g, '&quot;') + '"';
        return '';
      });
      if (name === 'svg' && !/viewbox/i.test(clean)) clean += ' viewBox="0 0 24 24"';
      return '<' + close + name + clean + (self ? ' /' : '') + '>';
    });
    if (/<script|on[a-z]+\s*=|href\s*=|javascript:/i.test(out)) return '';
    return out;
  }

  function bankIcon(bank, idx) {
    return safeSvg(bank && bank.icon) || DEFAULT_ICONS[(idx || 0) % DEFAULT_ICONS.length];
  }

  /** 由接入的大模型按题库内容生成图标、简介与主题标签；未配置接口时回退默认图标 */
  async function ensureBankMeta(bankId, sourceName, force) {
    const bank = (Store.data.quiz.banks || []).find(function (b) { return b.id === bankId; });
    if (!bank || (!force && bank.icon)) return null;
    if (typeof LLM === 'undefined' || typeof Skills === 'undefined' || !LLM.isConfigured()) return null;
    const sample = questionsOf(bankId).slice(0, 8).map(function (q) {
      return String(q.q || '').slice(0, 70) + (q.tag ? '（' + q.tag + '）' : '');
    }).join('\n');
    const content = '题库名称：' + bank.name + '\n' +
      (sourceName ? '资料名称：' + sourceName + '\n' : '') +
      (sample ? '题目示例：\n' + sample : '题库新建，暂无题目。');
    try {
      const raw = await LLM.chatJSON(Skills.build('bankIcon', content), { maxTokens: 600, temperature: 0.4 });
      let icon = safeSvg(raw && raw.icon);
      if (!icon) icon = safeSvg(String(raw || '').match(/<svg[\s\S]*?<\/svg>/i) || '');
      if (!icon) return null;
      bank.icon = icon;
      bank.desc = String((raw && raw.desc) || '').trim().slice(0, 60);
      bank.tags = (Array.isArray(raw && raw.tags) ? raw.tags : []).map(function (t) {
        return String(t).trim().slice(0, 8);
      }).filter(Boolean).slice(0, 4);
      Store.save();
      if (view === 'list') renderList();
      return bank;
    } catch (e) {
      return null;
    }
  }

  function flagOf(qid) {
    return (Store.data.quiz.flags || {})[qid] || {};
  }

  function toggleFlag(qid, kind) {
    if (!Store.data.quiz.flags) Store.data.quiz.flags = {};
    const f = Store.data.quiz.flags[qid] || (Store.data.quiz.flags[qid] = {});
    f[kind] = f[kind] ? 0 : 1;
    Store.save();
    if (view === 'practice') renderPractice();
  }

  // ---------- 供问 AI 调用的题库接口 ----------

  const STOP_TERMS = /^(什么|怎么|如何|为什么|是什|么意|意思|这个|那个|一下|请问|帮我|告诉|哪些|哪个|是否|可以|需要|问题|定义)$/;

  function queryTerms(text) {
    const s = String(text || '').toLowerCase();
    const out = [];
    (s.match(/[a-z][a-z0-9]{1,}/g) || []).forEach(function (w) { out.push(w); });
    const cn = s.replace(/[^\u4e00-\u9fa5]/g, '');
    for (let i = 0; i < cn.length - 1; i++) {
      const g = cn.slice(i, i + 2);
      if (!STOP_TERMS.test(g)) out.push(g);
    }
    return out.filter(function (t, i, arr) { return arr.indexOf(t) === i; }).slice(0, 24);
  }

  // 明确询问错题时直接返回真实错题记录，不依赖关键词相似度
  const WRONG_INTENT = /错题|做错|答错|错了|错哪|错的题|没做对|不会做|答不对|做错的/;

  /**
   * 按相关性检索题目，输出可直接放进提示词的上下文。
   * 询问错题时返回真实错题列表；其余按关键词匹配。
   * @returns {{context:string, hits:Array}}
   */
  function buildContext(query, limit) {
    const qs = Store.data.quiz.questions || [];
    if (!qs.length) return { context: '', hits: [] };

    const banks = {};
    (Store.data.quiz.banks || []).forEach(function (b) { banks[b.id] = b.name; });
    const records = Store.data.quiz.records || {};
    const lim = limit || 5;
    const qtext = String(query || '');

    const describe = function (q, rec, idx) {
      const opts = (q.options || []).map(function (o) { return o[0] + '. ' + o[1]; }).join('；');
      let status = '未作答';
      if (rec) {
        if (rec.pending) status = '已作答待判分（你的答案 ' + (rec.picked || '未知') + '）';
        else if (rec.ok) status = '已答对（你的答案 ' + (rec.picked || '') + '）';
        else status = '已答错，属错题（你的答案 ' + (rec.picked || '未知') + '，正确答案 ' + (q.answer || '未提供') + '）';
      }
      return '[题' + (idx + 1) + '] 题库：' + (banks[q.bankId] || '未分类') +
        ' · 知识点：' + (q.tag || '未标注') +
        '\n题干：' + q.q +
        '\n选项：' + opts +
        '\n答案：' + (q.answer || '未提供') +
        (q.explain ? '\n解析：' + q.explain : '') +
        '\n作答状态：' + status;
    };

    if (WRONG_INTENT.test(qtext)) {
      const wrongs = qs.filter(function (q) {
        const r = records[q.id];
        return r && !r.ok && !r.pending;
      });
      const answered = qs.filter(function (q) { return !!records[q.id]; }).length;
      if (!wrongs.length) {
        return {
          context: '作答概况：题库共 ' + qs.length + ' 题，已作答 ' + answered + ' 题，当前没有答错的题。',
          hits: []
        };
      }
      const picked = wrongs.slice(0, Math.max(lim, 10));
      const context = '作答概况：题库共 ' + qs.length + ' 题，已作答 ' + answered + ' 题，错题 ' + wrongs.length + ' 道。\n\n' +
        picked.map(function (q, i) { return describe(q, records[q.id], i); }).join('\n\n');
      return { context: context, hits: picked };
    }

    const terms = queryTerms(qtext);
    if (!terms.length) return { context: '', hits: [] };

    const scored = qs.map(function (q) {
      const hay = [q.q, q.tag, q.explain,
        (q.options || []).map(function (o) { return o[1]; }).join(' ')
      ].join(' ').toLowerCase();
      let score = 0;
      terms.forEach(function (t) { if (hay.indexOf(t) >= 0) score += t.length >= 2 ? 2 : 1; });
      const rec = records[q.id];
      return { q: q, score: score, wrong: !!(rec && !rec.ok && !rec.pending) };
    }).filter(function (x) { return x.score > 0; })
      .sort(function (a, b) {
        if (b.score !== a.score) return b.score - a.score;
        return (b.wrong ? 1 : 0) - (a.wrong ? 1 : 0);
      })
      .slice(0, lim);

    if (!scored.length) return { context: '', hits: [] };

    const context = scored.map(function (x, i) {
      return describe(x.q, records[x.q.id], i);
    }).join('\n\n');

    return { context: context, hits: scored.map(function (x) { return x.q; }) };
  }

  // ---------- 题库列表 ----------

  function renderList() {
    view = 'list';
    exam = null;
    const host = document.getElementById('quizMain');
    if (!host) return;

    const banks = Store.data.quiz.banks || [];

    host.innerHTML =
      '<div class="section-title">我的题库<span class="spacer"></span>' +
      '<button class="btn btn-soft btn-sm" onclick="QuizPage.newBank()">新建题库</button></div>' +
      '<div id="quizIngestBox"></div>' +
      (banks.length
        ? '<div class="bank-grid mt-12">' + banks.map(function (b) {
          const st = bankStats(b.id);
          const pct = st.total ? Math.round(st.done / st.total * 100) : 0;
          return '<div class="bank-card">' +
            '<div class="bk-name">' + UI.esc(b.name) + '</div>' +
            '<div class="bk-meta">' + st.total + ' 题 · 已答 ' + st.done + ' · 正确率 ' + st.rate + '%</div>' +
            '<div class="bank-progress-bar"><div class="bank-progress-fill" style="width:' + pct + '%"></div></div>' +
            '<div class="bk-stat"><span>进度 ' + pct + '%</span>' +
            '<span class="row" style="gap:8px">' +
            '<span style="color:var(--brand);cursor:pointer" onclick="QuizPage.startPractice(\'' + b.id + '\')">开始刷题</span>' +
            '<span style="color:var(--brand);cursor:pointer" onclick="QuizPage.newQuestion(\'' + b.id + '\')">加题</span>' +
            '<span style="color:var(--ink-500);cursor:pointer" onclick="QuizPage.renameBank(\'' + b.id + '\')">重命名</span>' +
            '<span style="color:var(--ink-500);cursor:pointer" onclick="QuizPage.exportBank(\'' + b.id + '\')">导出</span>' +
            '<span style="color:var(--danger);cursor:pointer" onclick="QuizPage.removeBank(\'' + b.id + '\')">删除</span>' +
            '</span></div></div>';
        }).join('') + '</div>'
        : UI.emptyHtml(
          '还没有题库',
          '导入一份带题目的文档，模型会自动抽取题干、选项、答案与解析，生成可刷题的题库。',
          '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/>'
        )) +
      renderIngestPanel(banks);
    bindIngestUi();
  }

  function renderIngestPanel(banks) {
    const cfgReady = LLM.isConfigured();
    const ragBanks = (typeof RagPage !== 'undefined' && RagPage.banks) ? RagPage.banks() : [];
    const ragOpts = ragBanks.length
      ? ragBanks.map(function (b) {
        return '<option value="' + UI.escAttr(b.name) + '">' + UI.esc(b.name) + '（' + b.docs.length + ' 份资料）</option>';
      }).join('')
      : '<option value="">知识库暂无资料</option>';
    return '<div class="card mt-16">' +
      '<div class="card-title">导入题目</div>' +
      (cfgReady ? '' : '<div class="notice warn mb-12"><span class="notice-icon">!</span><div>尚未配置大模型接口，导入功能不可用。</div></div>') +
      '<div class="field"><label>导入到题库</label>' +
      '<div class="input-row">' +
      '<select class="select" id="quizBankSelect">' +
      (banks.length ? banks.map(function (b) {
        return '<option value="' + UI.escAttr(b.id) + '">' + UI.esc(b.name) + '</option>';
      }).join('') : '<option value="">新建题库后可用</option>') +
      '</select>' +
      '<button class="btn btn-ghost btn-sm" onclick="QuizPage.newBank()">新建</button>' +
      '</div></div>' +
      '<div class="drop-zone" id="quizDropZone" onclick="document.getElementById(\'quizFileInput\').click()">' +
      '<div class="dz-title">选择或拖入题目文档</div>' +
      '<div class="dz-desc">支持 .txt .md .pdf .docx .ppt .pptx .html 及图片（png / jpg 等）<br>文档包含题干与选项即可，答案可由 AI 补全</div>' +
      '</div>' +
      '<input type="file" id="quizFileInput" accept="' + FileIO.ACCEPT + '" multiple class="hidden" onchange="QuizPage.onFilesPicked(this.files)">' +
      '<div id="quizIngestStatus">' + ingestStatusHtml + '</div>' +
      '<div class="divider"></div>' +
      '<div class="card-title">从知识库出题</div>' +
      '<div class="text-sm text-muted mb-8">依据知识库中的资料片段生成题目，结果写入上方选择的题库。</div>' +
      '<div class="row form-row" style="gap:10px">' +
      '<div class="field grow"><label>知识册</label><select class="select" id="genQuizBank">' + ragOpts + '</select></div>' +
      '<div class="field" style="width:96px"><label>题量</label><input class="input" type="number" id="genQuizCount" value="10" min="1" max="30"></div>' +
      '</div>' +
      '<button class="btn btn-soft btn-block" onclick="QuizPage.genFromKnowledge()"' + ((cfgReady && ragBanks.length && !busy) ? '' : ' disabled') + '>' + (busy ? '生成中...' : '生成题目') + '</button>' +
      '<div id="genQuizStatus">' + genStatusHtml + '</div>' +
      '</div>';
  }

  function bindIngestUi() {
    const sel = document.getElementById('quizBankSelect');
    if (sel) {
      if (formDraft.bankId) {
        const exists = Array.prototype.some.call(sel.options, function (o) { return o.value === formDraft.bankId; });
        if (exists) sel.value = formDraft.bankId;
      }
      formDraft.bankId = sel.value;
      sel.addEventListener('change', function () { formDraft.bankId = sel.value; });
    }

    const genSel = document.getElementById('genQuizBank');
    if (genSel) {
      if (formDraft.genBank) {
        const has = Array.prototype.some.call(genSel.options, function (o) { return o.value === formDraft.genBank; });
        if (has) genSel.value = formDraft.genBank;
      }
      formDraft.genBank = genSel.value;
      genSel.addEventListener('change', function () { formDraft.genBank = genSel.value; });
    }

    const cnt = document.getElementById('genQuizCount');
    if (cnt) {
      if (formDraft.genCount) cnt.value = formDraft.genCount;
      cnt.addEventListener('input', function () { formDraft.genCount = cnt.value; });
    }

    bindDropZone();
  }

  function bindDropZone() {
    const zone = document.getElementById('quizDropZone');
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

  function newBank() {
    UI.prompt('新建题库', '题库名称', '').then(function (name) {
      if (!name) return;
      const bank = { id: Store.uid('bank'), name: name, createdAt: Store.todayStr() };
      Store.data.quiz.banks.push(bank);
      Store.save();
      renderList();
      UI.toast('已创建题库：' + name);
      ensureBankMeta(bank.id);
    });
  }

  function renameBank(id) {
    const bank = (Store.data.quiz.banks || []).find(function (b) { return b.id === id; });
    if (!bank) return;
    UI.prompt('重命名题库', '题库名称', bank.name).then(function (next) {
      const target = String(next || '').trim();
      if (!target || target === bank.name) return;
      if ((Store.data.quiz.banks || []).some(function (b) { return b.id !== id && b.name === target; })) {
        UI.toast('该名称已存在');
        return;
      }
      bank.name = target;
      Store.save();
      renderList();
      UI.toast('已重命名为「' + target + '」');
    });
  }

  function removeBank(id) {
    const bank = (Store.data.quiz.banks || []).find(function (b) { return b.id === id; });
    if (!bank) return;
    UI.confirm('删除题库', '「' + bank.name + '」及其全部题目与作答记录将被删除。', '删除').then(function (ok) {
      if (!ok) return;
      Store.data.quiz.banks = Store.data.quiz.banks.filter(function (b) { return b.id !== id; });
      const removed = questionsOf(id).map(function (q) { return q.id; });
      Store.data.quiz.questions = Store.data.quiz.questions.filter(function (q) { return q.bankId !== id; });
      removed.forEach(function (qid) { delete Store.data.quiz.records[qid]; });
      Store.save();
      renderList();
      UI.toast('已删除');
    });
  }

  function exportBank(bankId) {
    const bank = (Store.data.quiz.banks || []).find(function (b) { return b.id === bankId; });
    if (!bank) return;
    const qs = questionsOf(bankId);
    if (!qs.length) { UI.toast('该题库还没有题目'); return; }

    const st = bankStats(bankId);
    const blocks = [
      { type: 'h1', text: bank.name },
      { type: 'p', text: '共 ' + qs.length + ' 题 · 已作答 ' + st.done + ' · 正确率 ' + st.rate + '% · 导出日期 ' + Store.todayStr() },
      { type: 'h2', text: '题目' }
    ];

    qs.forEach(function (q, i) {
      blocks.push({ type: 'h3', text: (i + 1) + '. [' + q.type + ']' + (q.tag ? ' ' + q.tag : '') });
      blocks.push({ type: 'p', text: '题干：' + q.q });
      const optRows = (q.options || []).map(function (o) {
        return [o[0], o[1]];
      });
      if (optRows.length) {
        blocks.push({ type: 'table', head: ['选项', '内容'], rows: optRows });
      }
      blocks.push({ type: 'p', text: '答案：' + (q.answer || '（未提供）') });
      if (q.explain) blocks.push({ type: 'p', text: '解析：' + q.explain });
      if (q.suspect) blocks.push({ type: 'p', text: '存疑说明：' + q.suspect });
    });

    FileIO.exportWord(bank.name.replace(/[\\/:*?"<>|]/g, '_') + '_题库', blocks);
    UI.toast('题库已导出为 Word');
  }

  // ---------- 导入 ----------

  async function onFilesPicked(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;

    const sel = document.getElementById('quizBankSelect');
    const bankId = sel ? sel.value : '';
    if (sel) formDraft.bankId = bankId;

    if (!bankId) { UI.toast('请先新建题库'); return; }
    if (busy) return;

    busy = true;
    beginTask('ingest');

    const setParseProgress = function (idx, msg, frac) {
      const pct = Math.round(((idx + Math.max(0, Math.min(1, frac || 0))) / files.length) * 45);
      writeProgress(
        '正在解析文件（' + (idx + 1) + '/' + files.length + '）',
        pct,
        files[idx].name + (msg ? ' · ' + msg : '')
      );
    };

    let textAll = '';
    try {
      for (let i = 0; i < files.length; i++) {
        setParseProgress(i, '准备读取', 0);
        const r = await FileIO.readText(files[i], function (msg, frac) { setParseProgress(i, msg, frac || 0); });
        if (taskCancelled) return;
        setParseProgress(i, '解析完成', 1);
        if (r.ok && textAll.length < 20000) {
          // 单次调用输出上限有限，材料过长会让模型在思考阶段耗尽 token
          textAll += '\n\n【文件：' + r.name + '】\n' + r.text.slice(0, 20000 - textAll.length);
        }
      }
    } catch (e) {
      busy = false;
      setIngestStatus('<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message || '文件解析失败') + '</div></div>');
      endTask(false);
      return;
    }

    if (!textAll.trim()) {
      busy = false;
      setIngestStatus('<div class="notice danger"><span class="notice-icon">×</span><div>未能从文件中读取到文本内容</div></div>');
      endTask(false);
      const input = document.getElementById('quizFileInput');
      if (input) input.value = '';
      return;
    }

    const expectedChars = Math.max(2000, Math.min(12000, Math.round(textAll.length * 0.5)));
    const truncated = textAll.length >= 19990;
    const startedAt = Date.now();
    let lastPaint = 0;
    let received = 0;
    let thinking = false;
    const paint = function (force) {
      const now = Date.now();
      if (!force && now - lastPaint < 120) return;
      lastPaint = now;
      // 文件解析阶段已走到 45%，模型阶段在此基础上继续，避免侧栏进度回退
      const pct = 45 + Math.min(49, Math.round(received / expectedChars * 49));
      const sec = Math.max(1, Math.round((now - startedAt) / 1000));
      const detail = thinking && !received
        ? '模型思考中，用时 ' + sec + ' 秒'
        : '已接收 ' + received + ' 字，用时 ' + sec + ' 秒';
      writeProgress('正在调用模型抽取题目', pct, detail);
    };

    try {
      paint(true);
      const msgs = Skills.build('quizImport', '请从以下文档内容中抽取题目：' + textAll);
      const json = await LLM.chatJSON(msgs, {
        maxTokens: 8000,
        temperature: 0.2,
        controller: activeController,
        onDelta: function (d, full) { received = full.length; paint(false); },
        onReasoning: function () { thinking = true; if (!received) paint(false); }
      });

      const raw = (json && Array.isArray(json.questions)) ? json.questions : [];
      const cleaned = raw.map(normalizeQuestion).filter(Boolean);

      if (!cleaned.length) {
        busy = false;
        endTask(false);
        setIngestStatus('<div class="notice warn"><span class="notice-icon">!</span><div>' +
          '未能从文档中识别出可作答的题目。请确认文档包含题干、选项与答案，或改用「问 AI」逐题提问。</div></div>');
        return;
      }

      const added = cleaned.map(function (q) {
        q.id = Store.uid('q');
        q.bankId = bankId;
        Store.data.quiz.questions.push(q);
        return q;
      });
      Store.save();

      const message = '<div class="notice ok"><span class="notice-icon">✓</span><div>' +
        '成功导入 ' + added.length + ' 题' +
        (raw.length - cleaned.length > 0 ? '（跳过 ' + (raw.length - cleaned.length) + ' 道结构不完整的题目）' : '') +
        (truncated ? '<br>材料超过单次处理上限，仅分析前 2 万字，可分批继续导入' : '') +
        '</div></div>';
      busy = false;
      endTask(true);
      renderList();
      setIngestStatus(message, 6000);
      UI.toast('已导入 ' + added.length + ' 题');
      ensureBankMeta(bankId, files.map(function (f) { return f.name; }).join('、'));
    } catch (e) {
      busy = false;
      if (taskCancelled) return;
      endTask(false);
      setIngestStatus('<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message) + '</div></div>');
    } finally {
      busy = false;
      const input = document.getElementById('quizFileInput');
      if (input) input.value = '';
    }
  }

  async function genFromKnowledge() {
    if (busy) return;
    const targetSel = document.getElementById('quizBankSelect');
    const bankId = targetSel ? targetSel.value : '';
    const srcSel = document.getElementById('genQuizBank');
    const bankName = srcSel ? srcSel.value : '';
    const countEl = document.getElementById('genQuizCount');
    const count = Math.max(1, Math.min(30, parseInt(countEl && countEl.value, 10) || 10));
    if (targetSel) formDraft.bankId = bankId;
    if (srcSel) formDraft.genBank = bankName;
    if (countEl) formDraft.genCount = String(count);

    if (!bankId) { UI.toast('请先新建或选择题库'); return; }
    if (!bankName) { UI.toast('知识库还没有可出题的资料'); return; }
    if (!LLM.isConfigured()) { UI.toast('请先配置大模型接口'); return; }

    const chunks = (Store.data.rag.chunks || []).filter(function (c) {
      return (c.bank || '未分类') === bankName;
    });
    if (!chunks.length) { UI.toast('该知识册没有可出题的片段'); return; }

    const source = chunks.map(function (c) {
      return '【' + c.docName + ' 第' + ((c.seq || 0) + 1) + '段】' + c.text;
    }).join('\n\n').slice(0, 30000);

    busy = true;
    beginTask('gen');
    const expectedChars = count * 450;
    const startedAt = Date.now();
    let lastPaint = 0;
    let received = 0;
    let thinking = false;
    const paint = function (force) {
      const now = Date.now();
      if (!force && now - lastPaint < 120) return;
      lastPaint = now;
      const pct = Math.min(94, Math.round(received / expectedChars * 100));
      const sec = Math.max(1, Math.round((now - startedAt) / 1000));
      const detail = thinking && !received
        ? '模型思考中，用时 ' + sec + ' 秒'
        : '已接收 ' + received + ' 字，已生成约 ' + Math.round(received / Math.max(1, expectedChars / count)) + '/' + count + ' 题，用时 ' + sec + ' 秒';
      writeProgress('正在依据资料生成题目', pct, detail);
    };

    try {
      paint(true);
      const prompt = [
        '请依据以下资料编写 ' + count + ' 道练习题。',
        '覆盖资料中的不同知识点，题目须有明确依据；资料未提供依据的答案与解析留空。',
        '',
        source
      ].join('\n');
      const msgs = Skills.build('quizGenerate', prompt);
      const json = await LLM.chatJSON(msgs, {
        maxTokens: 8000,
        temperature: 0.3,
        controller: activeController,
        onDelta: function (d, full) { received = full.length; paint(false); },
        onReasoning: function () { thinking = true; if (!received) paint(false); }
      });
      const raw = (json && Array.isArray(json.questions)) ? json.questions : [];
      const cleaned = raw.map(normalizeQuestion).filter(Boolean).slice(0, count);

      if (!cleaned.length) {
        busy = false;
        endTask(false);
        setGenStatus('<div class="notice warn"><span class="notice-icon">!</span><div>' +
          '未能生成可作答的题目。请确认资料包含明确知识点，或增加资料后重试。</div></div>');
        return;
      }

      cleaned.forEach(function (q) {
        q.id = Store.uid('q');
        q.bankId = bankId;
        q.source = '知识库：' + bankName;
        Store.data.quiz.questions.push(q);
      });
      Store.save();

      const message = '<div class="notice ok"><span class="notice-icon">✓</span><div>' +
        '已从「' + UI.esc(bankName) + '」生成 ' + cleaned.length + ' 道题' +
        (raw.length > cleaned.length ? '（跳过 ' + (raw.length - cleaned.length) + ' 道结构不完整的题目）' : '') +
        '</div></div>';
      busy = false;
      endTask(true);
      renderList();
      setGenStatus(message, 6000);
      UI.toast('已生成 ' + cleaned.length + ' 道题');
      ensureBankMeta(bankId, '知识库：' + bankName);
    } catch (e) {
      busy = false;
      if (taskCancelled) return;
      endTask(false);
      setGenStatus('<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message) + '</div></div>');
    } finally {
      busy = false;
    }
  }

  function normalizeQuestion(raw) {
    if (!raw || !raw.q) return null;
    const type = ['单选', '多选', '判断'].indexOf(raw.type) >= 0 ? raw.type : '单选';
    let options = Array.isArray(raw.options) ? raw.options : [];
    options = options.map(function (o) {
      if (Array.isArray(o)) return [String(o[0] || '').toUpperCase(), String(o[1] || '')];
      return null;
    }).filter(function (o) { return o && o[0] && o[1]; });

    if (type === '判断' && options.length < 2) {
      options = [['A', '正确'], ['B', '错误']];
    }
    if (options.length < 2) return null;

    const keys = options.map(function (o) { return o[0]; });
    const answer = normAnswer(raw.answer || '').split('').filter(function (c) {
      return keys.indexOf(c) >= 0;
    }).join('');

    const explain = String(raw.explain || '').trim();

    // 无标准答案的题目也保留，由用户作答后借助模型补全
    let v;
    if (!answer) v = 'noanswer';
    else if (!explain) v = 'none';
    else v = 'ok';

    return {
      type: type,
      q: String(raw.q).trim(),
      options: options,
      answer: answer,
      explain: explain,
      tag: String(raw.tag || '').trim(),
      v: v
    };
  }

  // ---------- 刷题 ----------

  function buildList(bankId) {
    const all = questionsOf(bankId);
    let arr = all;
    if (filter === 'undone') {
      arr = all.filter(function (q) { return !recordOf(q.id); });
    } else if (filter === 'wrong') {
      arr = all.filter(function (q) {
        const r = recordOf(q.id);
        return r && !r.ok;
      });
    } else if (filter === 'star' || filter === 'doubt') {
      arr = all.filter(function (q) { return !!flagOf(q.id)[filter]; });
    }
    if (keyword) {
      const k = keyword.toLowerCase();
      arr = arr.filter(function (q) {
        const hay = q.q + ' ' + (q.tag || '') + ' ' + q.options.map(function (o) { return o[1]; }).join(' ');
        return hay.toLowerCase().indexOf(k) >= 0;
      });
    }
    return arr;
  }

  /** 题目在原题库中的序号，筛选后仍沿用原题号 */
  function originalNo(q) {
    if (!q) return 0;
    const all = questionsOf(activeBankId);
    const i = all.findIndex(function (x) { return x.id === q.id; });
    return i >= 0 ? i + 1 : 0;
  }

  function startPractice(bankId) {
    activeBankId = bankId;
    filter = 'all';
    keyword = '';
    cursor = 0;
    multiPick = [];
    list = buildList(bankId);
    view = 'practice';
    if (!list.length) { UI.toast('该题库还没有题目'); return; }
    renderPractice();
  }

  function exitPractice() {
    view = 'list';
    renderList();
  }

  function setFilter(f) {
    filter = f;
    cursor = 0;
    multiPick = [];
    list = buildList(activeBankId);
    if (!list.length) UI.toast('该筛选下没有题目');
    renderPractice();
  }

  function setKeyword(v) {
    keyword = String(v || '').trim();
    cursor = 0;
    multiPick = [];
    list = buildList(activeBankId);
    renderPractice();
  }

  function go(idx) {
    if (idx < 0 || idx >= list.length) return;
    cursor = idx;
    multiPick = [];
    renderPractice();
  }

  function pick(key) {
    if (studyMode) return;
    const q = list[cursor];
    if (!q) return;
    const rec = recordOf(q.id);
    if (rec) return;  // 已作答不再响应

    if (q.type === '多选') {
      const i = multiPick.indexOf(key);
      if (i >= 0) multiPick.splice(i, 1); else multiPick.push(key);
      renderPractice();
      return;
    }
    submit(key);
  }

  function submitMulti() {
    if (!multiPick.length) { UI.toast('请先选择答案'); return; }
    submit(multiPick.join(''));
  }

  function submit(picked) {
    const q = list[cursor];
    if (!q) return;

    // 无标准答案：记录选择但不判对错，等待模型补全
    if (!q.answer) {
      Store.data.quiz.records[q.id] = {
        picked: normAnswer(picked),
        ok: 0,
        pending: 1,
        at: Date.now()
      };
      Store.save();
      renderPractice();
      UI.toast('已记录你的选择');
      return;
    }

    const ok = normAnswer(picked) === normAnswer(q.answer);
    Store.data.quiz.records[q.id] = { picked: normAnswer(picked), ok: ok ? 1 : 0, at: Date.now() };
    Store.save();
    renderPractice();
    if (!ok) UI.toast('已加入错题');
  }

  function redo(qid) {
    delete Store.data.quiz.records[qid];
    Store.save();
    multiPick = [];
    renderPractice();
  }

  function removeQuestion(qid) {
    const q = (Store.data.quiz.questions || []).find(function (x) { return x.id === qid; });
    if (!q) return;
    UI.confirm('移除题目', '该题将从题库中删除，对应的作答记录一并清除。', '移除').then(function (ok) {
      if (!ok) return;
      Store.data.quiz.questions = Store.data.quiz.questions.filter(function (x) { return x.id !== qid; });
      delete Store.data.quiz.records[qid];
      Store.save();
      list = list.filter(function (x) { return x.id !== qid; });
      if (cursor >= list.length) cursor = Math.max(0, list.length - 1);
      multiPick = [];
      renderPractice();
      UI.toast('已移除该题');
    });
  }

  function openQuestionEditor(q, bankId, isNew) {
    const optionText = (q.options || []).map(function (o) { return o[0] + '. ' + o[1]; }).join('\n');
    const wrap = document.createElement('div');
    wrap.className = 'modal-center';
    wrap.id = 'quizEditModal';
    wrap.innerHTML =
      '<div class="modal-dialog" style="max-width:580px">' +
      '<div class="guide-title">' + (isNew ? '新增题目' : '编辑题目') + '</div>' +
      '<div class="guide-sub">选项按行顺序标为 A/B/C，答案按序号填写</div>' +
      '<div class="row mt-12" style="gap:10px">' +
      '<div class="field grow"><label>题型</label><select class="select" id="quizEditType">' +
      ['单选', '多选', '判断'].map(function (t) {
        return '<option value="' + t + '"' + (q.type === t ? ' selected' : '') + '>' + t + '</option>';
      }).join('') + '</select></div>' +
      '<div class="field grow"><label>知识点</label><input class="input" id="quizEditTag" value="' + UI.escAttr(q.tag || '') + '"></div>' +
      '</div>' +
      '<div class="field"><label>题干</label>' +
      '<textarea class="textarea" id="quizEditStem" style="min-height:80px">' + UI.esc(q.q || '') + '</textarea></div>' +
      '<div class="field"><label>选项（每行一个）</label>' +
      '<textarea class="textarea" id="quizEditOptions" style="min-height:120px">' + UI.esc(optionText) + '</textarea></div>' +
      '<div class="field"><label>正确答案（字母，如 A 或 ABD）</label>' +
      '<input class="input" id="quizEditAnswer" value="' + UI.escAttr(q.answer || '') + '"></div>' +
      '<div class="field"><label>解析</label>' +
      '<textarea class="textarea" id="quizEditExplain" style="min-height:90px">' + UI.esc(q.explain || '') + '</textarea></div>' +
      '<div class="modal-actions">' +
      '<button class="btn btn-ghost" data-act="cancel">取消</button>' +
      '<button class="btn btn-primary" data-act="save">保存</button>' +
      '</div></div>';

    document.body.appendChild(wrap);
    requestAnimationFrame(function () { wrap.classList.add('show'); });

    function close() {
      wrap.classList.remove('show');
      setTimeout(function () { wrap.remove(); }, 240);
    }

    wrap.addEventListener('click', function (e) {
      const act = e.target.getAttribute && e.target.getAttribute('data-act');
      if (act === 'cancel' || e.target === wrap) { close(); return; }
      if (act !== 'save') return;

      const typeEl = document.getElementById('quizEditType');
      const stemEl = document.getElementById('quizEditStem');
      const optEl = document.getElementById('quizEditOptions');
      const ansEl = document.getElementById('quizEditAnswer');
      const expEl = document.getElementById('quizEditExplain');
      const tagEl = document.getElementById('quizEditTag');

      const type = typeEl ? typeEl.value : '单选';
      const stem = stemEl ? stemEl.value.trim() : '';
      if (!stem) { UI.toast('题干不能为空'); return; }

      let opts;
      if (type === '判断') {
        opts = [['A', '正确'], ['B', '错误']];
      } else {
        const lines = (optEl ? optEl.value : '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
        opts = lines.map(function (line, i) {
          const m = line.match(/^([A-Za-z])\s*[.、:：)）]?\s*(.+)$/);
          return [String.fromCharCode(65 + i), m ? m[2].trim() : line];
        });
      }
      if (opts.length < 2) { UI.toast('至少需要两个选项'); return; }

      const keys = opts.map(function (o) { return o[0]; });
      const rawAns = ansEl ? ansEl.value.trim() : '';
      const answer = normAnswer(rawAns).split('').filter(function (c) { return keys.indexOf(c) >= 0; }).join('');
      if (rawAns && !answer) { UI.toast('答案需使用选项字母'); return; }

      q.type = type;
      q.q = stem;
      q.options = opts;
      q.answer = answer;
      q.explain = expEl ? expEl.value.trim() : '';
      q.tag = tagEl ? tagEl.value.trim() : '';
      q.v = !q.answer ? 'noanswer' : (!q.explain ? 'none' : 'ok');
      delete q.suspect;
      if (isNew) {
        q.id = Store.uid('q');
        q.bankId = bankId;
        Store.data.quiz.questions.push(q);
      }
      Store.save();
      close();
      if (isNew) {
        renderList();
        UI.toast('已新增题目');
      } else {
        renderPractice();
        UI.toast('题目已更新');
      }
    });
  }

  function editQuestion(qid) {
    const q = (Store.data.quiz.questions || []).find(function (x) { return x.id === qid; });
    if (!q) return;
    openQuestionEditor(q, q.bankId, false);
  }

  function newQuestion(bankId) {
    const bank = (Store.data.quiz.banks || []).find(function (b) { return b.id === bankId; });
    if (!bank) return;
    openQuestionEditor({ type: '单选', q: '', options: [], answer: '', explain: '', tag: '' }, bankId, true);
  }

  async function genExplain() {
    const q = list[cursor];
    if (!q) return;
    if (!LLM.isConfigured()) { UI.toast('请先配置大模型接口'); return; }
    if (explainStatus.busyQid === q.id) return;

    const startedAt = Date.now();
    let lastPaint = 0;
    let received = 0;
    let thinking = false;
    const setProgress = function (html, busyFlag) {
      explainStatus = { qid: q.id, html: html, busyQid: busyFlag === false ? '' : q.id };
      const host = document.getElementById('qExplainProgress');
      if (host) host.innerHTML = html;
    };
    const paint = function (force) {
      const now = Date.now();
      if (!force && now - lastPaint < 120) return;
      lastPaint = now;
      const expected = q.answer ? 320 : 420;
      const pct = Math.min(94, Math.round(received / expected * 100));
      const sec = Math.max(1, Math.round((now - startedAt) / 1000));
      const detail = (thinking && !received ? '模型思考中' : '已接收 ' + received + ' 字') + '，用时 ' + sec + ' 秒';
      setProgress(UI.progressHtml(q.answer ? '正在生成解析' : '正在判断答案并生成解析', pct, detail));
    };

    const content = [
      '题型：' + q.type,
      '题干：' + q.q,
      '选项：' + q.options.map(function (o) { return o[0] + '. ' + o[1]; }).join('；'),
      q.answer ? ('标准答案：' + q.answer) : '标准答案：未提供，请根据题干与选项判断正确答案'
    ].join('\n');

    try {
      paint(true);
      const msgs = Skills.build('quizExplain', content);
      const json = await LLM.chatJSON(msgs, {
        maxTokens: 900,
        temperature: 0.3,
        onDelta: function (d, full) { received = full.length; paint(false); },
        onReasoning: function () { thinking = true; if (!received) paint(false); }
      });

      q.explain = String((json && json.explain) || '').trim();
      q.suspect = String((json && json.suspect) || '').trim();

      // 无标准答案的题目：采纳模型判断的答案
      if (!q.answer && json && json.answer) {
        const keys = q.options.map(function (o) { return o[0]; });
        const ans = normAnswer(json.answer).split('').filter(function (c) {
          return keys.indexOf(c) >= 0;
        }).join('');
        if (ans) q.answer = ans;
      }

      q.v = q.suspect ? 'doubt' : 'ai';
      Store.save();
      explainStatus = { qid: '', html: '', busyQid: '' };
      renderPractice();
      UI.toast(q.answer ? '答案与解析已生成' : '解析已生成');
    } catch (e) {
      setProgress('<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message) + '</div></div>', false);
    }
  }

  // ---------- 模拟考试 ----------

  let examTimer = null;

  function openExamModal() {
    const old = document.getElementById('qzExamModal');
    if (old) old.remove();
    const modal = document.createElement('div');
    modal.id = 'qzExamModal';
    modal.className = 'qz-modal-mask';
    modal.innerHTML = '<div class="qz-modal">' +
      '<h3>模拟考试 · 选择规格</h3>' +
      '<p>从当前题库随机抽题；未选择题库时从全部题库抽题。限时到自动交卷。</p>' +
      [[20, 30], [50, 60], [100, 90]].map(function (x) {
        return '<button class="qz-preset" onclick="QuizPage.startExam(' + x[0] + ',' + x[1] + ')">' +
          '<b>' + x[0] + ' 题 / ' + x[1] + ' 分钟</b><span>限时闭卷 · 交卷后统一判分</span></button>';
      }).join('') +
      '<div class="qz-modal-foot"><button class="btn btn-ghost btn-sm" onclick="QuizPage.closeExamModal()">取消</button></div>' +
      '</div>';
    document.body.appendChild(modal);
  }

  function closeExamModal() {
    const m = document.getElementById('qzExamModal');
    if (m) m.remove();
  }

  function startExam(count, minutes) {
    closeExamModal();
    const pool = (activeBankId ? questionsOf(activeBankId) : (Store.data.quiz.questions || []).slice())
      .filter(function (q) { return q.answer; });
    if (!pool.length) { UI.toast('题库中没有带标准答案的题目'); return; }
    const shuffled = pool.slice().sort(function () { return Math.random() - 0.5; });
    exam = {
      list: shuffled.slice(0, Math.min(count, shuffled.length)),
      cursor: 0,
      answers: {},
      deadline: Date.now() + minutes * 60000,
      total: shuffled.slice(0, Math.min(count, shuffled.length)).length,
      showingResult: false
    };
    view = 'exam';
    renderExam();
    clearInterval(examTimer);
    examTimer = setInterval(function () {
      if (!exam || exam.showingResult || view !== 'exam') { clearInterval(examTimer); return; }
      const left = Math.max(0, Math.ceil((exam.deadline - Date.now()) / 1000));
      const el = document.getElementById('qzExamClock');
      if (el) {
        el.textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
        if (left <= 300) el.classList.add('warn');
      }
      if (!left) submitExam(true);
    }, 1000);
  }

  function examPick(key) {
    if (!exam || exam.showingResult) return;
    const q = exam.list[exam.cursor];
    if (!q) return;
    const cur = exam.answers[q.id] || [];
    const i = cur.indexOf(key);
    if (i >= 0) cur.splice(i, 1); else cur.push(key);
    exam.answers[q.id] = cur;
    renderExam();
  }

  function examGo(idx) {
    if (!exam || idx < 0 || idx >= exam.list.length) return;
    exam.cursor = idx;
    renderExam();
  }

  function submitExam(auto) {
    if (!exam || exam.showingResult) return;
    clearInterval(examTimer);
    exam.showingResult = true;
    exam.auto = !!auto;
    renderExam();
  }

  function exitExam() {
    clearInterval(examTimer);
    exam = null;
    view = 'list';
    renderList();
  }

  function renderExam() {
    const host = document.getElementById('quizMain');
    if (!host || !exam) return;
    const q = exam.list[exam.cursor];

    if (exam.showingResult) {
      let right = 0;
      exam.list.forEach(function (item) {
        if (normAnswer((exam.answers[item.id] || []).join('')) === normAnswer(item.answer)) right++;
      });
      const pct = exam.list.length ? Math.round(right / exam.list.length * 100) : 0;
      const wrongs = exam.list.filter(function (item) {
        return normAnswer((exam.answers[item.id] || []).join('')) !== normAnswer(item.answer);
      });
      host.innerHTML = '<div class="qz-exam-result">' +
        '<div class="qz-score-ring" style="--pct:' + pct + '"><div><b>' + pct + '</b><span>正确率</span></div></div>' +
        '<div class="qz-score-info"><h2>' + right + ' / ' + exam.list.length + ' 题正确</h2>' +
        '<p>' + (exam.auto ? '考试时间到，已自动交卷。' : '已交卷。') + '共答错 ' + wrongs.length + ' 题。</p>' +
        '<button class="btn btn-soft btn-sm" onclick="QuizPage.exitExam()">返回题库</button></div></div>' +
        (wrongs.length ? '<div class="qz-wrong-list"><div class="section-title">错题回顾</div>' + wrongs.map(function (item) {
          return '<div class="qz-wrong-row"><b>' + UI.esc(item.q.slice(0, 70)) + '</b>' +
            '<span>你的答案 ' + UI.esc((exam.answers[item.id] || []).join('') || '未作答') +
            ' · 正确答案 ' + UI.esc(item.answer) + '</span></div>';
        }).join('') + '</div>' : '');
      return;
    }

    const answers = exam.answers[q.id] || [];
    const opts = q.options.map(function (o) {
      return '<div class="qz-opt' + (answers.indexOf(o[0]) >= 0 ? ' picked' : '') +
        '" onclick="QuizPage.examPick(\'' + o[0] + '\')">' +
        '<span class="qz-opt-key">' + o[0] + '</span><span>' + UI.esc(o[1]) + '</span></div>';
    }).join('');
    const dots = exam.list.map(function (item, i) {
      const cls = i === exam.cursor ? ' cur' : (exam.answers[item.id] && exam.answers[item.id].length ? ' done' : '');
      return '<button class="qz-dot' + cls + '" onclick="QuizPage.examGo(' + i + ')">' + (i + 1) + '</button>';
    }).join('');

    host.innerHTML = '<div class="qz-exam-hud"><span>模拟考试</span>' +
      '<strong id="qzExamClock">' + String(Math.floor(Math.max(0, exam.deadline - Date.now()) / 60000)).padStart(2, '0') + ':' +
      String(Math.floor(Math.max(0, exam.deadline - Date.now()) / 1000) % 60).padStart(2, '0') + '</strong>' +
      '<span class="qz-hud-meta">已答 ' + Object.keys(exam.answers).filter(function (k) { return exam.answers[k].length; }).length +
      ' / ' + exam.list.length + '</span>' +
      '<span class="spacer"></span><button class="btn btn-ghost btn-sm" onclick="QuizPage.exitExam()">退出</button>' +
      '<button class="btn btn-primary btn-sm" onclick="QuizPage.submitExam()">交卷</button></div>' +
      '<div class="qz-practice"><aside class="qz-nav"><div class="qz-nav-head">题目导航 <span>' + (exam.cursor + 1) + '/' + exam.list.length + '</span></div>' +
      '<div class="qz-nav-tip">已选题目高亮，交卷前可反复修改。</div>' +
      '<div class="qz-dots">' + dots + '</div></aside>' +
      '<section class="qz-question"><div class="qz-qmeta"><span class="qz-qno">第 ' + (exam.cursor + 1) + ' 题</span>' +
      '<span class="qz-tag">' + UI.esc(q.type) + '</span>' + (q.tag ? '<span class="qz-tag soft">' + UI.esc(q.tag) + '</span>' : '') + '</div>' +
      '<div class="qz-stem">' + UI.esc(q.q) + '</div>' +
      '<div class="qz-opts">' + opts + '</div>' +
      '<div class="qz-actions"><button class="btn btn-ghost btn-sm" onclick="QuizPage.examGo(' + (exam.cursor - 1) + ')"' + (exam.cursor === 0 ? ' disabled' : '') + '>上一题</button>' +
      '<button class="btn btn-primary btn-sm" onclick="QuizPage.examGo(' + (exam.cursor + 1) + ')"' + (exam.cursor === exam.list.length - 1 ? ' disabled' : '') + '>下一题</button></div>' +
      '</section></div>';
  }

  function setStudyMode(v) {
    studyMode = !!v;
    renderPractice();
  }

  function renderPractice() {
    const host = document.getElementById('quizMain');
    if (!host) return;

    if (!activeBankId) { renderList(); return; }
    const bank = (Store.data.quiz.banks || []).find(function (b) { return b.id === activeBankId; });
    if (!bank) { renderList(); return; }

    const st = bankStats(activeBankId);
    const bankPills = (Store.data.quiz.banks || []).map(function (b) {
      return '<button class="qz-pill' + (b.id === activeBankId ? ' on' : '') +
        '" onclick="QuizPage.startPractice(\'' + b.id + '\')">' + UI.esc(b.name) + '</button>';
    }).join('');
    const bankIdx = (Store.data.quiz.banks || []).indexOf(bank);
    const progress = '<div class="qz-topbar"><button class="qz-back" onclick="QuizPage.exitPractice()" title="返回题库">←</button>' +
      '<span class="qz-title"><span class="qz-practice-ico" title="' + UI.escAttr(bank.desc || '') + '">' + bankIcon(bank, bankIdx) + '</span>' + UI.esc(bank.name) + '<i>' + list.length + ' 题</i></span>' +
      '<span class="spacer"></span>' +
      '<div class="qz-seg"><button class="' + (!studyMode ? 'on' : '') + '" onclick="QuizPage.setStudyMode(false)">练习模式</button>' +
      '<button class="' + (studyMode ? 'on' : '') + '" onclick="QuizPage.setStudyMode(true)">背题模式</button></div></div>' +
      '<div class="qz-pills">' + bankPills + '</div>' +
      '<div class="qz-stats"><span>已答 <b>' + st.done + '/' + st.total + '</b></span>' +
      '<span>正确 <b>' + st.right + '</b></span><span>错误 <b>' + st.wrong + '</b></span>' +
      '<span>正确率 <b>' + st.rate + '%</b></span><span class="qz-bar"><i style="width:' + st.progress + '%"></i></span></div>';

    const filters = [
      ['all', '全部'], ['undone', '未做'], ['wrong', '错题'], ['star', '收藏'], ['doubt', '存疑']
    ].map(function (f) {
      return '<button class="' + (filter === f[0] ? 'on' : '') +
        '" onclick="QuizPage.setFilter(\'' + f[0] + '\')">' + f[1] + '</button>';
    }).join('');
    const navHtml = function (dotsHtml) {
      return '<aside class="qz-nav"><div class="qz-nav-head">题目导航 <span>' +
        (list.length ? (cursor + 1) + '/' + list.length : '无题目') + '</span></div>' +
        '<div class="qz-nav-legend"><span><i class="ok"></i>答对</span><span><i class="bad"></i>答错</span><span><i></i>未做</span></div>' +
        '<input class="qz-search" id="quizKeyword" placeholder="搜索题干 / 选项关键字" value="' + UI.escAttr(keyword) + '"' +
        ' onchange="QuizPage.setKeyword(this.value)" onkeydown="if(event.key===\'Enter\')this.blur()">' +
        '<div class="qz-nav-filters">' + filters + '</div>' +
        '<div class="qz-dots">' + dotsHtml + '</div></aside>';
    };

    if (!list.length) {
      host.innerHTML = progress + '<div class="qz-practice qz-practice-stacked">' + navHtml('') +
        '<section class="qz-question"><div class="qz-empty-question">该筛选下没有题目' +
        '<span>切换上方筛选条件，或清空搜索关键字继续作答。</span></div></section></div>';
      return;
    }

    const q = list[cursor];
    const realRec = recordOf(q.id);
    const rec = studyMode ? { picked: normAnswer(q.answer || ''), ok: 1, study: true } : realRec;
    const answered = !!rec;
    const pickedSet = answered ? String(rec.picked || '').split('') : multiPick;
    const flags = flagOf(q.id);
    const qno = originalNo(q);

    const opts = q.options.map(function (o) {
      const key = o[0];
      let cls = '';
      if (answered) {
        cls = 'locked';
        if (!q.answer) {
          if (String(rec.picked || '').indexOf(key) >= 0) cls += ' picked';
        } else if (normAnswer(q.answer).indexOf(key) >= 0) cls += ' correct';
        else if (String(rec.picked || '').indexOf(key) >= 0) cls += ' wrong';
      } else if (pickedSet.indexOf(key) >= 0) {
        cls = 'picked';
      }
      const onclick = answered ? '' : ' onclick="QuizPage.pick(\'' + key + '\')"';
      return '<div class="qz-opt ' + cls + '"' + onclick + '>' +
        '<span class="qz-opt-key">' + key + '</span><span>' + UI.esc(o[1]) + '</span></div>';
    }).join('');

    let feedback = '';
    if (answered) {
      if (!q.answer) {
        feedback = '<div class="qz-feedback warn">本题暂无标准答案 · 你的选择 ' + UI.esc(rec.picked) + '</div>';
      } else if (rec.study) {
        feedback = '<div class="qz-feedback study">背题模式 · 正确答案 ' + UI.esc(q.answer) + '</div>';
      } else {
        feedback = '<div class="qz-feedback ' + (rec.ok ? 'right' : 'wrong') + '">' +
          (rec.ok ? '✓ 回答正确' : '✗ 回答错误') +
          ' · 你选 ' + UI.esc(rec.picked) + ' · 正确答案 ' + UI.esc(q.answer) + '</div>';
      }
    } else if (q.type === '多选') {
      feedback = '<button class="btn btn-primary btn-block mt-12" onclick="QuizPage.submitMulti()">确认答案' +
        (multiPick.length ? '（已选 ' + multiPick.join('') + '）' : '') + '</button>';
    }

    const explainBlock = q.explain
      ? '<div class="qz-explain"><span class="qz-ex-title">解析' + (q.v === 'ai' ? ' · AI 生成' : '') + '</span>' +
      UI.esc(q.explain) + (q.suspect ? '\n\n存疑说明：' + UI.esc(q.suspect) : '') + '</div>'
      : '<div class="qz-explain"><span class="qz-ex-title">' + (q.answer ? '解析' : '答案与解析') + '</span>' +
      (q.answer ? '本题暂无解析。' : '本题未提供标准答案，可先作答再由 AI 判断。') +
      '<div class="mt-8"><button class="btn btn-soft btn-sm" onclick="QuizPage.genExplain()">' +
      (q.answer ? '用 AI 生成解析' : '用 AI 判断答案并生成解析') + '</button></div>' +
      '<div id="qExplainProgress">' + ((explainStatus.qid === q.id && explainStatus.html) ? explainStatus.html : '') + '</div></div>';

    const dots = list.map(function (item, i) {
      const r = recordOf(item.id);
      const f = flagOf(item.id);
      let cls = i === cursor ? ' cur' : (r ? (r.pending ? ' pending' : (r.ok ? ' ok' : ' bad')) : '');
      if (f.star) cls += ' star';
      if (f.doubt) cls += ' doubt';
      const no = originalNo(item);
      return '<button class="qz-dot ' + cls + '" title="第 ' + no + ' 题" onclick="QuizPage.go(' + i + ')">' + no + '</button>';
    }).join('');

    host.innerHTML = progress + '<div class="qz-practice qz-practice-stacked">' + navHtml(dots) +
      '<section class="qz-question"><div class="qz-qmeta"><span class="qz-qno">第 ' + qno + ' 题</span>' +
      '<span class="qz-tag">' + UI.esc(q.type) + '</span>' +
      (q.tag ? '<span class="qz-tag soft">' + UI.esc(q.tag) + '</span>' : '') +
      '<span class="spacer"></span>' +
      '<button class="qz-star' + (flags.star ? ' on' : '') + '" title="收藏" onclick="QuizPage.toggleFlag(\'' + q.id + '\',\'star\')">★</button>' +
      '<button class="qz-star' + (flags.doubt ? ' on doubt' : '') + '" title="存疑" onclick="QuizPage.toggleFlag(\'' + q.id + '\',\'doubt\')">?</button></div>' +
      '<div class="qz-stem">' + UI.esc(q.q) + '</div>' +
      '<div class="qz-opts">' + opts + '</div>' + feedback + explainBlock +
      '<div class="qz-actions"><button class="btn btn-ghost btn-sm" onclick="QuizPage.go(' + (cursor - 1) + ')"' + (cursor === 0 ? ' disabled' : '') + '>上一题</button>' +
      (realRec && !studyMode ? '<button class="btn btn-soft btn-sm" onclick="QuizPage.redo(\'' + q.id + '\')">重做本题</button>' : '') +
      '<button class="btn btn-primary btn-sm" onclick="QuizPage.go(' + (cursor + 1) + ')"' + (cursor >= list.length - 1 ? ' disabled' : '') + '>下一题</button></div>' +
      '<div class="qz-qfoot"><span onclick="QuizPage.editQuestion(\'' + q.id + '\')">编辑本题</span>' +
      '<span onclick="QuizPage.removeQuestion(\'' + q.id + '\')">移除此题</span></div>' +
      '</section></div>';
  }

  function render() {
    if (view === 'exam' && exam) renderExam();
    else if (view === 'practice' && activeBankId) renderPractice();
    else renderList();
  }

  return {
    render: render,
    newBank: newBank,
    renameBank: renameBank,
    newQuestion: newQuestion,
    removeBank: removeBank,
    exportBank: exportBank,
    onFilesPicked: onFilesPicked,
    genFromKnowledge: genFromKnowledge,
    cancelTask: cancelTask,
    togglePause: togglePause,
    startPractice: startPractice,
    exitPractice: exitPractice,
    setFilter: setFilter,
    setKeyword: setKeyword,
    setStudyMode: setStudyMode,
    toggleFlag: toggleFlag,
    openExamModal: openExamModal,
    closeExamModal: closeExamModal,
    startExam: startExam,
    examPick: examPick,
    examGo: examGo,
    submitExam: submitExam,
    exitExam: exitExam,
    go: go,
    pick: pick,
    submitMulti: submitMulti,
    redo: redo,
    editQuestion: editQuestion,
    removeQuestion: removeQuestion,
    genExplain: genExplain,
    buildContext: buildContext
  };
})();
