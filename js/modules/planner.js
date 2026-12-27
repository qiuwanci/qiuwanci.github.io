/* 规划模块：AI 生成规划、导入外部规划文件、导出 Word
 *
 * 不可解析或不合格的文件走拒绝分支，展示具体原因，并提供「用材料重构规划」入口：
 * 用户补充目标与周期后，把材料交给模型重组为标准规划，再走同一套预览与导入流程。 */

const PlannerPage = (() => {

  let tab = 'generate';          // generate | import
  let pendingPlan = null;        // 待导入的规划对象
  let pendingSourceFiles = [];   // 已读取的导入文件
  let busy = false;
  let rejectCtx = null;          // 最近一次拒绝的上下文，供重构使用
  let formDraft = null;          // 生成表单草稿，切页返回后回填
  let genResultHtml = '';        // 生成结果区内容，切页返回后恢复
  let importResultHtml = '';     // 导入结果区内容，切页返回后恢复

  // 拒绝分支的后继处理：把原始材料重组为可执行规划
  const REJECT_HANDLER = {
    label: '用这些材料重构规划',
    enabled: true,
    handler: function (ctx) {
      rejectCtx = ctx || { files: [], rejectCode: '', rejectReason: '' };
      openRepairForm();
    }
  };

  // ---------- 当前规划 ----------

  function renderCurrent() {
    const host = document.getElementById('currentPlanBox');
    if (!host) return;
    const plan = PlanData.active();
    const items = Store.data.plans.items;

    if (!plan) {
      host.innerHTML = '<div class="card" style="padding:14px 16px">' +
        '<div class="row" style="gap:12px;align-items:center;flex-wrap:wrap">' +
        '<div style="flex:1;min-width:170px">' +
        '<div style="font-size:14px;font-weight:700;color:var(--brand-deep)">当前没有生效的规划</div>' +
        '<div class="text-sm text-muted" style="margin-top:2px">用 AI 生成、导入已有文件，或新建空白规划自行安排。</div>' +
        '</div>' +
        '<button class="btn btn-ghost btn-sm" onclick="PlannerPage.createBlank()">新建空白规划</button>' +
        '</div></div>';
      return;
    }

    const srcMap = { ai: 'AI 生成', import: '导入文件', manual: '手动创建' };
    const phases = PlanData.phaseKeys(plan);
    const months = PlanData.monthKeys(plan);

    const switcher = items.length > 1
      ? '<select class="select mt-12" onchange="PlannerPage.switchPlan(this.value)">' +
      items.map(function (p) {
        return '<option value="' + UI.escAttr(p.id) + '"' + (p.id === plan.id ? ' selected' : '') + '>' +
          UI.esc(p.title) + '（' + UI.esc(srcMap[p.source] || p.source) + '）</option>';
      }).join('') + '</select>'
      : '';

    host.innerHTML =
      '<div class="card">' +
      '<div class="card-title">当前生效规划<span class="spacer"></span>' +
      '<span class="tag">' + UI.esc(srcMap[plan.source] || plan.source || '未知') + '</span></div>' +
      '<div style="font-size:16px;font-weight:700;color:var(--brand-deep);margin-bottom:4px">' + UI.esc(plan.title) + '</div>' +
      '<div class="text-sm text-muted">' + phases.length + ' 个阶段 · ' + months.length + ' 个月 · 创建于 ' + UI.esc(plan.createdAt) + '</div>' +
      (plan.summary ? '<div class="plan-detail-desc mt-12">' + UI.esc(plan.summary) + '</div>' : '') +
      switcher +
      '<div class="row mt-12" style="flex-wrap:wrap;gap:8px">' +
      '<button class="btn btn-soft btn-sm" onclick="PlannerPage.exportWord()">导出 Word</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="Router.go(\'plan\')">查看阶段</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="PlannerPage.renamePlan()">重命名</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="PlannerPage.createBlank()">新建空白规划</button>' +
      (items.length > 1 ? '<button class="btn btn-ghost btn-sm" onclick="PlannerPage.removeCurrent()">删除此规划</button>' : '') +
      '</div></div>';
  }

  function switchPlan(id) {
    Store.setActivePlan(id);
    renderCurrent();
    UI.toast('已切换规划');
  }

  function renamePlan() {
    const plan = PlanData.active();
    if (!plan) return;
    UI.prompt('重命名规划', '规划标题', plan.title).then(function (title) {
      if (!title) return;
      plan.title = title;
      Store.save();
      renderCurrent();
      UI.toast('已重命名');
    });
  }

  function two(n) {
    return String(n).padStart(2, '0');
  }

  function createBlank() {
    UI.prompt('新建空白规划', '规划标题', (Store.data.profile && Store.data.profile.goal) || '')
      .then(function (title) {
        if (!title) return;
        const now = new Date();
        const year = now.getFullYear();
        const startMonth = now.getMonth();
        const phases = [];
        const months = {};

        for (let q = 0; q < 4; q++) {
          const s = new Date(year, startMonth + q * 3, 1);
          const e = new Date(year, startMonth + q * 3 + 3, 0);
          phases.push({
            name: '第' + (q + 1) + '阶段',
            short: '第' + (q + 1) + '阶段',
            start: Store.todayStr(s),
            end: Store.todayStr(e),
            desc: '',
            goals: []
          });
        }

        for (let i = 0; i < 12; i++) {
          const d = new Date(year, startMonth + i, 1);
          const mk = d.getFullYear() + '.' + two(d.getMonth() + 1);
          months[mk] = {
            label: (d.getMonth() + 1) + '月',
            phase: '第' + (Math.floor(i / 3) + 1) + '阶段',
            goals: [],
            weekday: { study: [], tech: [], habit: [] },
            weekend: { study: [], tech: [], habit: [] }
          };
        }

        const plan = PlanData.normalize(
          { title: title, summary: '', phases: phases, months: months },
          { title: title, source: 'manual' }
        );
        PlanData.replaceActive(plan);
        render();
        UI.toast('已创建空白规划，可到「阶段计划」「周计划」中编辑');
      });
  }

  function removeCurrent() {
    const plan = PlanData.active();
    if (!plan) return;
    UI.confirm('删除规划', '「' + plan.title + '」将从规划库中移除，关联的月度与每日任务一并删除。', '删除').then(function (ok) {
      if (!ok) return;
      Store.removePlan(plan.id);
      renderCurrent();
      UI.toast('已删除');
    });
  }

  // ---------- AI 生成 ----------

  function renderGenerateForm() {
    const host = document.getElementById('generatePane');
    if (!host) return;

    const cfgReady = LLM.isConfigured();
    // 仅预填开始日期为今天；结束日期、学习目标、时长等留空由用户填写。
    // formDraft 存在时用它回填，保证切页返回后草稿不丢。
    const init = formDraft || {
      goal: '',
      start: Store.todayStr(),
      end: '',
      hours: '',
      base: '',
      extra: ''
    };

    host.innerHTML =
      (cfgReady ? '' : '<div class="notice warn mb-12"><span class="notice-icon">!</span><div>尚未配置大模型接口，请先到「设置」填写 Base URL、API Key 与模型名称。</div></div>') +
      '<div class="card">' +
      '<div class="card-title">用 AI 生成规划</div>' +
      '<div class="field"><label>场景模板</label>' +
      '<select class="select" id="genScene" onchange="PlannerPage.applyScene()">' +
      '<option value="">自定义（不使用模板）</option>' +
      Scenes.all().map(function (s) {
        return '<option value="' + UI.escAttr(s.key) + '"' + (init.scene === s.key ? ' selected' : '') + '>' + UI.esc(s.name) + '</option>';
      }).join('') +
      '</select></div>' +
      '<div class="field"><label>学习目标</label>' +
      '<textarea class="textarea" id="genGoal">' + UI.esc(init.goal) + '</textarea></div>' +

      '<div class="row form-row" style="gap:10px">' +
      '<div class="field grow"><label>开始日期</label><input class="input" type="date" id="genStart" value="' + UI.escAttr(init.start) + '"></div>' +
      '<div class="field grow"><label>结束日期</label><input class="input" type="date" id="genEnd" value="' + UI.escAttr(init.end) + '"></div>' +
      '</div>' +

      '<div class="row form-row" style="gap:10px">' +
      '<div class="field grow"><label>每日可投入时长（小时）</label><input class="input" type="number" id="genHours" value="' + UI.escAttr(init.hours) + '" min="0.5" max="14" step="0.5"></div>' +
      '<div class="field grow"><label>当前基础</label><input class="input" id="genBase" value="' + UI.escAttr(init.base) + '"></div>' +
      '</div>' +

      '<div class="field"><label>补充要求（可选）</label>' +
      '<textarea class="textarea" id="genExtra" style="min-height:70px">' + UI.esc(init.extra) + '</textarea></div>' +

      '<button class="btn btn-primary btn-block" id="genBtn" onclick="PlannerPage.generate()"' + (!cfgReady || busy ? ' disabled' : '') + '>' + (busy ? '生成中...' : '生成规划') + '</button>' +
      '</div>' +

      '<div id="genResult">' + genResultHtml + '</div>';

    // 输入即时存草稿：未点生成就切页，返回后内容仍在
    ['genScene', 'genGoal', 'genStart', 'genEnd', 'genHours', 'genBase', 'genExtra'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', collectForm);
      if (el) el.addEventListener('change', collectForm);
    });
  }

  // 结果区统一写入：同时更新当前 DOM 与缓存，切页返回后由 render 恢复
  function setResult(kind, html) {
    if (kind === 'generate') {
      genResultHtml = html;
      const host = document.getElementById('genResult');
      if (host) host.innerHTML = html;
    } else {
      importResultHtml = html;
      const host = document.getElementById('importResult');
      if (host) host.innerHTML = html;
    }
  }

  // ---------- 任务控制 ----------
  let activeTask = null;
  let activeController = null;
  let taskPaused = false;
  let taskCancelled = false;
  let lastGenProgress = { label: '', pct: 0, detail: '' };

  function beginTask() {
    taskPaused = false;
    taskCancelled = false;
    lastGenProgress = { label: '', pct: 0, detail: '' };
    activeController = new AbortController();
    activeTask = ProgressHub.start('planner');
  }

  function endTask(ok) {
    if (!activeTask) return;
    if (ok) activeTask.done(); else activeTask.fail();
    activeTask = null;
    activeController = null;
  }

  function controls() {
    return { pause: 'PlannerPage.togglePause()', stop: 'PlannerPage.cancelTask()', paused: taskPaused };
  }

  function writeGenProgress(label, pct, detail) {
    if (taskPaused) return;
    lastGenProgress = { label: label, pct: pct, detail: detail };
    if (activeTask) activeTask.update(pct);
    setResult('generate', '<div class="card mt-12">' + UI.progressHtml(label, pct, detail, controls()) + '</div>');
  }

  function renderGenProgress() {
    if (!lastGenProgress.label) return;
    setResult('generate', '<div class="card mt-12">' +
      UI.progressHtml(lastGenProgress.label, lastGenProgress.pct, lastGenProgress.detail, controls()) + '</div>');
  }

  function cancelTask() {
    if (!activeTask) return;
    taskCancelled = true;
    if (activeController) LLM.abort(activeController);
    activeTask.stop();
    activeTask = null;
    activeController = null;
    busy = false;
    const btn = document.getElementById('genBtn');
    if (btn) { btn.disabled = false; btn.textContent = '生成规划'; }
    setResult('generate', '<div class="card mt-12"><div class="notice warn"><span class="notice-icon">!</span><div>任务已中断，本次进度已取消</div></div></div>');
  }

  function togglePause() {
    if (!activeTask) return;
    taskPaused = !taskPaused;
    activeTask.paused(taskPaused);
    renderGenProgress();
    UI.toast(taskPaused ? '进度显示已暂停（请求仍在进行），可继续或中断' : '已继续');
  }

  function collectForm() {
    const v = function (id) {
      const el = document.getElementById(id);
      return el ? el.value.trim() : '';
    };
    const sel = document.getElementById('genScene');
    formDraft = {
      scene: sel ? sel.value : '',
      goal: v('genGoal'),
      start: v('genStart'),
      end: v('genEnd'),
      hours: v('genHours'),
      base: v('genBase'),
      extra: v('genExtra')
    };
    return formDraft;
  }

  function applyScene() {
    const sel = document.getElementById('genScene');
    const scene = sel ? Scenes.byKey(sel.value) : null;
    const setValue = function (id, value) {
      const el = document.getElementById(id);
      if (el) el.value = value;
    };

    if (!scene) {
      // 切回「自定义」：清空模板填入的字段，仅保留开始日期为今天
      setValue('genGoal', '');
      setValue('genStart', Store.todayStr());
      setValue('genEnd', '');
      setValue('genHours', '');
      setValue('genBase', '');
      setValue('genExtra', '');
      collectForm();
      UI.syncDateInputs();
      return;
    }

    // 模板只预填开始日期为今天；结束日期留空由用户自行决定
    setValue('genGoal', scene.goal);
    setValue('genStart', Store.todayStr());
    setValue('genEnd', '');
    setValue('genHours', String(scene.hours));
    setValue('genBase', scene.base);
    setValue('genExtra', scene.extra);
    collectForm();
    UI.syncDateInputs();
    UI.toast('已填入「' + scene.name + '」模板，结束日期请自行选择');
  }

  async function generate() {
    if (busy) return;
    const f = collectForm();

    if (!f.goal) { UI.toast('请填写学习目标'); return; }
    if (!f.start || !f.end) { UI.toast('请选择规划的起止日期'); return; }
    if (f.end <= f.start) { UI.toast('结束日期需晚于开始日期'); return; }

    const btn = document.getElementById('genBtn');
    busy = true;
    beginTask();
    if (btn) { btn.disabled = true; btn.textContent = '生成中...'; }

    const startedAt = Date.now();
    let lastPaint = 0;
    let received = 0;
    let thinking = false;
    const expectedChars = 6000;
    const paint = function (force) {
      const now = Date.now();
      if (!force && now - lastPaint < 120) return;
      lastPaint = now;
      const pct = Math.min(94, Math.round(received / expectedChars * 100));
      const sec = Math.max(1, Math.round((now - startedAt) / 1000));
      const detail = (thinking && !received ? '模型思考中' : '已接收 ' + received + ' 字') + '，用时 ' + sec + ' 秒';
      writeGenProgress('正在生成规划', pct, detail);
    };
    paint(true);

    const userContent = [
      '请按以下信息生成学习规划：',
      '学习目标：' + f.goal,
      '规划周期：' + f.start + ' 至 ' + f.end,
      '每日可投入时长：' + f.hours + ' 小时',
      '当前基础：' + (f.base || '未说明'),
      '补充要求：' + (f.extra || '无'),
      '注意：阶段的起止日期须落在上述周期内，覆盖完整周期；每日任务总量不得超过用户声明的可投入时长。'
    ].join('\n');

    try {
      const msgs = Skills.build('planner', userContent);
      const json = await LLM.chatJSON(msgs, {
        maxTokens: 24000,
        temperature: 0.5,
        controller: activeController,
        onDelta: function (d, full) { received = full.length; paint(false); },
        onReasoning: function () { thinking = true; if (!received) paint(false); }
      });

      if (!json || !json.phases || !json.months) {
        throw new Error('模型返回的规划结构不完整，请重试');
      }

      pendingPlan = PlanData.normalize(json, { title: json.title, source: 'ai' });

      if (!pendingPlan.phases.length || !Object.keys(pendingPlan.months).length) {
        throw new Error('生成的规划缺少阶段或月度安排，请补充需求后重试');
      }

      const previewBox = document.createElement('div');
      renderPreview(previewBox, pendingPlan);
      endTask(true);
      setResult('generate', previewBox.innerHTML);
      UI.toast('规划已生成，确认后导入');
    } catch (e) {
      if (taskCancelled) return;
      endTask(false);
      setResult('generate', '<div class="card mt-12">' +
        '<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message) + '</div></div>' +
        '<button class="btn btn-ghost btn-block mt-12" onclick="PlannerPage.generate()">重新生成</button></div>');
    } finally {
      busy = false;
      const currentBtn = document.getElementById('genBtn');
      if (currentBtn) { currentBtn.disabled = false; currentBtn.textContent = '生成规划'; }
    }
  }

  // ---------- 导入文件 ----------

  function renderImportForm() {
    const host = document.getElementById('importPane');
    if (!host) return;
    const cfgReady = LLM.isConfigured();

    host.innerHTML =
      (cfgReady ? '' : '<div class="notice warn mb-12"><span class="notice-icon">!</span><div>尚未配置大模型接口。导入需要模型判断文件结构，请先完成设置。</div></div>') +
      '<div class="card">' +
      '<div class="card-title">导入已有规划</div>' +
      '<div class="drop-zone" id="planDropZone" onclick="document.getElementById(\'planFileInput\').click()">' +
      '<div class="dz-title">选择或拖入规划文件</div>' +
      '<div class="dz-desc">支持 .txt .md .pdf .docx .ppt .pptx .html .csv 及图片<br>旧版 .doc 请先另存为 .docx</div>' +
      '</div>' +
      '<input type="file" id="planFileInput" accept="' + FileIO.ACCEPT + '" multiple class="hidden" onchange="PlannerPage.onFilesPicked(this.files)">' +
      '<div id="importFileList"></div>' +
      '<button class="btn btn-primary btn-block mt-12" id="importBtn" onclick="PlannerPage.analyzeImport()"' + (!cfgReady || busy ? ' disabled' : '') + '>' + (busy ? '处理中...' : '分析并导入') + '</button>' +
      '</div>' +
      '<div id="importResult">' + importResultHtml + '</div>';

    bindDropZone();
  }

  function bindDropZone() {
    const zone = document.getElementById('planDropZone');
    if (!zone || zone.dataset.bound) return;
    zone.dataset.bound = '1';
    ['dragenter', 'dragover'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) {
        e.preventDefault();
        zone.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) {
        e.preventDefault();
        zone.classList.remove('dragover');
      });
    });
    zone.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files) onFilesPicked(e.dataTransfer.files);
    });
  }

  async function onFilesPicked(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;

    pendingSourceFiles = [];
    const listHost = document.getElementById('importFileList');
    if (listHost) listHost.innerHTML = UI.loadingHtml('正在读取文件');

    for (let i = 0; i < files.length; i++) {
      const r = await FileIO.readText(files[i]);
      pendingSourceFiles.push(r);
    }

    renderFileList();
    const input = document.getElementById('planFileInput');
    if (input) input.value = '';
  }

  function renderFileList() {
    const host = document.getElementById('importFileList');
    if (!host) return;
    if (!pendingSourceFiles.length) { host.innerHTML = ''; return; }

    host.innerHTML = '<div class="file-list">' + pendingSourceFiles.map(function (f, i) {
      const okTag = f.ok ? '<span class="tag ok">已读取</span>' : '<span class="tag danger">读取失败</span>';
      return '<div class="file-row">' +
        okTag +
        '<span class="fname">' + UI.esc(f.name) + '</span>' +
        '<span class="fsize">' + UI.fmtSize(f.size) + '</span>' +
        '<span class="doc-del" onclick="PlannerPage.removeFile(' + i + ')">×</span>' +
        '</div>';
    }).join('') + '</div>';
  }

  function removeFile(idx) {
    pendingSourceFiles.splice(idx, 1);
    renderFileList();
  }

  async function analyzeImport() {
    if (busy) return;

    const readable = pendingSourceFiles.filter(function (f) { return f.ok; });
    const resultHost = document.getElementById('importResult');

    if (!readable.length) {
      const failed = pendingSourceFiles.filter(function (f) { return !f.ok; });
      const reason = failed.length ? failed[0].error : '请先选择文件';
      showReject(resultHost, { rejectCode: 'READ_FAILED', rejectReason: reason }, []);
      return;
    }

    busy = true;
    const btn = document.getElementById('importBtn');
    if (btn) { btn.disabled = true; btn.textContent = '分析中...'; }
    if (resultHost) resultHost.innerHTML = '<div class="card mt-12">' + UI.loadingHtml('正在分析文件结构') + '</div>';

    const merged = readable.map(function (f) {
      return '【文件：' + f.name + '】\n' + f.text.slice(0, 24000);
    }).join('\n\n');

    try {
      const msgs = Skills.build('planImport',
        '以下是用户上传的文件内容，请判断能否转换为学习规划：\n\n' + merged);
      const json = await LLM.chatJSON(msgs, { maxTokens: 24000, temperature: 0.2 });

      if (json && json.ok && json.plan) {
        const plan = PlanData.normalize(json.plan, {
          title: json.plan.title || (readable[0].name.replace(/\.[^.]+$/, '')),
          source: 'import'
        });

        if (!plan.phases.length || !Object.keys(plan.months).length) {
          showReject(resultHost, {
            rejectCode: 'TOO_VAGUE',
            rejectReason: '文件中虽包含规划描述，但缺少可落到具体月份的任务安排，无法分配到每周。'
          }, readable);
        } else {
          pendingPlan = plan;
          renderPreview(resultHost, plan);
          UI.toast('文件解析完成，确认后导入');
        }
      } else {
        showReject(resultHost, {
          rejectCode: (json && json.rejectCode) || 'NOT_PLAN',
          rejectReason: (json && json.rejectReason) || '文件内容不构成一份可执行的学习规划。'
        }, readable);
      }
    } catch (e) {
      if (resultHost) {
        resultHost.innerHTML = '<div class="card mt-12">' +
          '<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message) + '</div></div>' +
          '<button class="btn btn-ghost btn-block mt-12" onclick="PlannerPage.analyzeImport()">重试</button></div>';
      }
    } finally {
      busy = false;
      if (btn) { btn.disabled = false; btn.textContent = '分析并导入'; }
    }
  }

  const REJECT_TEXT = {
    NOT_PLAN: '不是规划文件',
    NO_TIME_RANGE: '缺少时间范围',
    TOO_VAGUE: '内容过于笼统',
    BROKEN_CONTENT: '内容残缺或无法识别',
    WRONG_SUBJECT: '与学习规划无关',
    READ_FAILED: '文件读取失败'
  };

  function showReject(host, info, files) {
    if (!host) return;
    rejectCtx = {
      files: files || [],
      rejectCode: info.rejectCode || 'NOT_PLAN',
      rejectReason: info.rejectReason || ''
    };
    const code = info.rejectCode || 'NOT_PLAN';
    host.innerHTML = '<div class="card mt-12">' +
      '<div class="notice warn"><span class="notice-icon">!</span><div>' +
      '<div style="font-weight:700;margin-bottom:4px">无法导入：' + UI.esc(REJECT_TEXT[code] || '不符合规划要求') + '</div>' +
      '<div>' + UI.esc(info.rejectReason || '') + '</div>' +
      '</div></div>' +
      '<div class="divider"></div>' +
      '<div class="row-between">' +
      '<div class="text-sm text-muted">可尝试的处理方式</div>' +
      '<button class="btn btn-soft btn-sm" onclick="PlannerPage.rejectFollowUp()">' + UI.esc(REJECT_HANDLER.label) + '</button>' +
      '</div>' +
      '</div>';
  }

  function rejectFollowUp() {
    REJECT_HANDLER.handler({
      files: pendingSourceFiles.filter(function (f) { return f.ok; }),
      rejectCode: rejectCtx ? rejectCtx.rejectCode : '',
      rejectReason: rejectCtx ? rejectCtx.rejectReason : ''
    });
  }

  // ---------- 材料重构 ----------

  function openRepairForm() {
    const host = document.getElementById('importResult');
    if (!host) return;
    if (!LLM.isConfigured()) {
      host.innerHTML = '<div class="card mt-12"><div class="notice warn"><span class="notice-icon">!</span>' +
        '<div>重构材料需要调用大模型，请先到「设置」完成接口配置。</div></div></div>';
      return;
    }

    const files = (rejectCtx && rejectCtx.files) || [];
    const fileList = files.length
      ? '<div class="file-list">' + files.map(function (f) {
        return '<div class="file-row"><span class="tag ok">已读取</span>' +
          '<span class="fname">' + UI.esc(f.name) + '</span>' +
          '<span class="fsize">' + UI.fmtSize(f.size) + '</span></div>';
      }).join('') + '</div>'
      : '<div class="text-sm text-muted">没有可读取的文件内容，将仅依据你填写的目标生成规划。</div>';

    const startDefault = Store.todayStr();
    const endDefault = Store.todayStr(new Date(Date.now() + 90 * 86400000));
    const goalDefault = (Store.data.profile && Store.data.profile.goal) || '';

    host.innerHTML =
      '<div class="card mt-12">' +
      '<div class="card-title">用材料重构规划</div>' +
      '<div class="notice mb-12"><span class="notice-icon">i</span><div>' +
      '原文件不构成一份规划，但其中的内容可以作为任务素材。补充目标与时间后，模型会把它们重组为可执行规划。' +
      '</div></div>' +
      fileList +
      '<div class="field mt-12"><label>学习目标</label>' +
      '<textarea class="textarea" id="repairGoal" style="min-height:60px">' + UI.esc(goalDefault) + '</textarea></div>' +
      '<div class="row form-row" style="gap:10px">' +
      '<div class="field grow"><label>开始日期</label><input class="input" type="date" id="repairStart" value="' + startDefault + '"></div>' +
      '<div class="field grow"><label>结束日期</label><input class="input" type="date" id="repairEnd" value="' + endDefault + '"></div>' +
      '</div>' +
      '<div class="field"><label>每日可投入时长（小时）</label>' +
      '<input class="input" type="number" id="repairHours" min="0.5" max="14" step="0.5"></div>' +
      '<div class="row mt-12" style="gap:8px">' +
      '<button class="btn btn-ghost grow" onclick="PlannerPage.backToReject()">返回</button>' +
      '<button class="btn btn-primary grow" onclick="PlannerPage.doRepair()">重构规划</button>' +
      '</div></div>';
  }

  function backToReject() {
    const info = rejectCtx || {};
    const host = document.getElementById('importResult');
    showReject(host, {
      rejectCode: info.rejectCode || 'NOT_PLAN',
      rejectReason: info.rejectReason || ''
    }, pendingSourceFiles.filter(function (f) { return f.ok; }));
  }

  async function doRepair() {
    if (busy) return;
    const v = function (id) {
      const el = document.getElementById(id);
      return el ? el.value.trim() : '';
    };
    const goal = v('repairGoal');
    const start = v('repairStart');
    const end = v('repairEnd');
    const hours = v('repairHours');

    if (!goal) { UI.toast('请填写学习目标'); return; }
    if (!start || !end || end <= start) { UI.toast('请选择有效的起止日期'); return; }

    const files = (rejectCtx && rejectCtx.files) || [];
    if (!files.length && !goal) { UI.toast('没有可用材料'); return; }

    const material = files.map(function (f) {
      return '【材料：' + f.name + '】\n' + String(f.text || '').slice(0, 20000);
    }).join('\n\n');

    const userContent = [
      '补充信息（以此为准）：',
      '学习目标：' + goal,
      '规划周期：' + start + ' 至 ' + end,
      '每日可投入时长：' + hours + ' 小时',
      '',
      '以下是用户上传、但未构成规划的原始材料，请从中提炼任务内容：',
      material || '（无文件材料，请直接依据补充信息生成规划）'
    ].join('\n');

    busy = true;
    const host = document.getElementById('importResult');
    if (host) host.innerHTML = '<div class="card mt-12">' + UI.loadingHtml('正在把材料重组为规划') + '</div>';

    try {
      const msgs = Skills.build('planRepair', userContent);
      const json = await LLM.chatJSON(msgs, { maxTokens: 24000, temperature: 0.5 });
      if (!json || !json.phases || !json.months) {
        throw new Error('模型返回的结构不完整，请重试');
      }
      pendingPlan = PlanData.normalize(json, { title: json.title || goal, source: 'import' });
      if (!pendingPlan.phases.length || !Object.keys(pendingPlan.months).length) {
        throw new Error('重构结果缺少阶段或月度安排，请补充信息后重试');
      }
      renderPreview(host, pendingPlan);
      UI.toast('已重构，确认后导入');
    } catch (e) {
      if (host) {
        host.innerHTML = '<div class="card mt-12">' +
          '<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message) + '</div></div>' +
          '<button class="btn btn-ghost btn-block mt-12" onclick="PlannerPage.doRepair()">重试</button></div>';
      }
    } finally {
      busy = false;
    }
  }

  // ---------- 预览与导入 ----------

  function renderPreview(host, plan) {
    if (!host) return;
    const phases = plan.phases;
    const monthKeys = PlanData.monthKeys(plan);

    const phaseCards = phases.map(function (p) {
      return '<div class="phase-card">' +
        '<div class="ph-head"><span class="ph-name">' + UI.esc(p.name) + '</span>' +
        '<span class="ph-range">' + UI.esc(p.start) + ' 至 ' + UI.esc(p.end) + '</span></div>' +
        (p.desc ? '<div class="ph-desc">' + UI.esc(p.desc) + '</div>' : '') +
        '<div class="ph-goals">' +
        (p.goals || []).map(function (g) { return '<span class="plan-detail-goal">' + UI.esc(g) + '</span>'; }).join('') +
        '</div></div>';
    }).join('');

    const monthLines = monthKeys.slice(0, 14).map(function (mk) {
      const m = plan.months[mk];
      return '<div class="month-mini"><b>' + UI.esc(m.label || mk) + '</b> · ' +
        (m.goals && m.goals.length ? UI.esc(m.goals.join('、')) : '无月度目标') + '</div>';
    }).join('');

    host.innerHTML = '<div class="card mt-12">' +
      '<div class="card-title">规划预览<span class="spacer"></span>' +
      '<span class="tag">' + phases.length + ' 阶段 / ' + monthKeys.length + ' 月</span></div>' +
      '<div style="font-size:16px;font-weight:700;color:var(--brand-deep);margin-bottom:6px">' + UI.esc(plan.title) + '</div>' +
      (plan.summary ? '<div class="text-sm text-muted mb-12">' + UI.esc(plan.summary) + '</div>' : '') +
      '<div class="plan-preview">' + phaseCards + '</div>' +
      '<div class="divider"></div>' +
      '<div class="card-title" style="font-size:13.5px">月度安排</div>' +
      monthLines +
      (monthKeys.length > 14 ? '<div class="text-xs text-muted mt-8">仅显示前 14 个月，完整内容导入后可查看</div>' : '') +
      '<div class="row mt-16" style="gap:8px">' +
      '<button class="btn btn-ghost grow" onclick="PlannerPage.discard()">放弃</button>' +
      '<button class="btn btn-primary grow" onclick="PlannerPage.confirmImport()">导入并启用</button>' +
      '</div></div>';
  }

  function discard() {
    pendingPlan = null;
    setResult('generate', '');
    setResult('import', '');
    UI.toast('已放弃');
  }

  function confirmImport() {
    if (!pendingPlan) { UI.toast('没有待导入的规划'); return; }

    const exists = Store.data.plans.items.some(function (p) { return p.id === pendingPlan.id; });
    if (!exists) Store.addPlan(pendingPlan);
    Store.setActivePlan(pendingPlan.id);

    UI.toast('规划已导入并启用');
    pendingPlan = null;
    pendingSourceFiles = [];
    renderCurrent();
    setResult('generate', '');
    setResult('import', '');
    renderFileList();
  }

  // ---------- Word 导出 ----------

  function exportWord() {
    const plan = PlanData.active();
    if (!plan) { UI.toast('当前没有规划可导出'); return; }

    const blocks = [];
    blocks.push({ type: 'h1', text: plan.title });
    if (plan.summary) blocks.push({ type: 'p', text: plan.summary });
    blocks.push({ type: 'p', text: '生成时间：' + plan.createdAt + '　阶段数：' + plan.phases.length + '　月度数：' + PlanData.monthKeys(plan).length });

    blocks.push({ type: 'h2', text: '阶段划分' });
    plan.phases.forEach(function (p, i) {
      blocks.push({ type: 'h3', text: (i + 1) + '. ' + p.name + '（' + p.start + ' 至 ' + p.end + '）' });
      if (p.desc) blocks.push({ type: 'p', text: p.desc });
      if (p.goals && p.goals.length) {
        blocks.push({ type: 'p', text: '阶段目标：' });
        p.goals.forEach(function (g) { blocks.push({ type: 'li', text: g }); });
      }
    });

    blocks.push({ type: 'h2', text: '月度与每日安排' });
    PlanData.monthKeys(plan).forEach(function (mk) {
      const m = plan.months[mk];
      blocks.push({ type: 'h3', text: (m.label || mk) + (m.phase ? '（' + m.phase + '）' : '') });
      if (m.goals && m.goals.length) {
        blocks.push({ type: 'p', text: '月度目标：' + m.goals.join('；') });
      }
      [['工作日', m.weekday], ['周末', m.weekend]].forEach(function (pair) {
        const b = pair[1] || {};
        const lines = [];
        if (b.study && b.study.length) lines.push('学业：' + b.study.join('；'));
        if (b.tech && b.tech.length) lines.push('技能：' + b.tech.join('；'));
        if (b.habit && b.habit.length) lines.push('习惯：' + b.habit.join('；'));
        if (lines.length) blocks.push({ type: 'p', text: pair[0] + ' —— ' + lines.join('　') });
      });
    });

    FileIO.exportWord(plan.title.replace(/[\\/:*?"<>|]/g, '_'), blocks);
    UI.toast('已导出 Word 文档');
  }

  // ---------- 执行反馈 ----------

  function renderAdaptive() {
    const host = document.getElementById('adaptiveBox');
    if (!host || typeof Adaptive === 'undefined') return;

    // 没有生效规划时，完成率与调整建议都无从谈起，整块留白只会把主表单往下推
    if (!PlanData.active()) { host.innerHTML = ''; return; }

    const a = Adaptive.analyze();
    const stats = a.stats;
    const log = (Store.data.adaptive && Store.data.adaptive.log) || [];

    // 近 14 天完成率柱条
    const bars = stats.map(function (s) {
      const pct = s.rate === null ? 0 : Math.round(s.rate * 100);
      const cls = s.rate === null ? 'empty' : (s.rate < 0.6 ? 'low' : (s.rate >= 0.9 ? 'high' : 'mid'));
      const day = s.date.slice(5).replace('-', '/');
      return '<div class="ad-bar-wrap" title="' + day + '：' + (s.rate === null ? '无任务' : pct + '%（' + s.done + '/' + s.planned + '）') + '">' +
        '<div class="ad-bar ' + cls + '" style="height:' + Math.max(4, pct * 0.55) + 'px"></div>' +
        '<span class="ad-bar-label">' + day + '</span></div>';
    }).join('');

    const avgPct = a.avgRate === null ? '—' : Math.round(a.avgRate * 100) + '%';
    const diagnosis = !a.enoughData
      ? '执行记录不足（至少需要 3 天有任务安排），继续打卡后将自动给出调整建议。'
      : (a.suggestion ? a.suggestion.reason :
        '近两周完成率稳定，暂不需要调整任务量。系统会在连续偏低或偏高时给出建议。');

    let actionHtml = '';
    if (a.suggestion && a.suggestion.direction !== 'none') {
      actionHtml =
        '<button class="btn btn-primary btn-sm" onclick="PlannerPage.applyAdaptive()">应用建议</button>';
    } else if (a.suggestion && a.suggestion.direction === 'none') {
      actionHtml = '<span class="tag muted">冷却期内</span>';
    }

    const undoHtml = log.length
      ? '<button class="btn btn-ghost btn-xs" onclick="PlannerPage.undoAdaptive()">撤销上次调整</button>'
      : '';

    const logHtml = log.length
      ? '<div class="ad-log">' + log.slice(-3).reverse().map(function (e) {
        return '<div class="ad-log-row"><span class="tag ' + (e.direction === 'down' ? 'warn' : 'ok') + '">' +
          (e.direction === 'down' ? '下调' : '上调') + '</span>' +
          '<span>' + UI.esc(e.categoryLabel) + ' ' + Math.round(e.ratio * 100) + '% · ' + UI.esc(e.date) +
          ' · ' + e.changed + ' 处</span></div>';
      }).join('') + '</div>'
      : '';

    host.innerHTML =
      '<div class="card mt-16">' +
      '<div class="card-title">执行反馈<span class="spacer"></span>' +
      '<span class="tag ' + (a.avgRate !== null && a.avgRate < 0.6 ? 'warn' : 'ok') + '">均完成率 ' + avgPct + '</span></div>' +
      '<div class="ad-chart">' + bars + '</div>' +
      '<div class="ad-diagnosis"><span class="ad-diag-icon">i</span><div>' + UI.esc(diagnosis) + '</div></div>' +
      (a.deviation !== null ? '<div class="ad-meta">平均计划偏差 ' + a.deviation + '% · 低完成 ' + a.lowStreak +
        ' 天 · 高完成 ' + a.highStreak + ' 天</div>' : '') +
      '<div class="row mt-12" style="gap:8px">' + actionHtml + undoHtml + '</div>' +
      logHtml +
      '</div>';
  }

  function applyAdaptive() {
    const a = Adaptive.analyze();
    if (!a.suggestion) { UI.toast('当前没有调整建议'); return; }
    UI.confirm('应用调整建议', a.suggestion.reason + '。此操作会修改后续规划的任务量，可在调整记录中撤销。', '应用')
      .then(function (ok) {
        if (!ok) return;
        const r = Adaptive.apply(a.suggestion);
        UI.toast(r.message);
        renderAdaptive();
        Store.emit('plan:change', Store.data.plans.activeId);
      });
  }

  function undoAdaptive() {
    UI.confirm('撤销调整', '最近一次任务量调整将被撤销，规划恢复到调整前状态。', '撤销')
      .then(function (ok) {
        if (!ok) return;
        const r = Adaptive.undo();
        UI.toast(r.message);
        renderAdaptive();
        Store.emit('plan:change', Store.data.plans.activeId);
      });
  }

  // ---------- 渲染 ----------

  function render() {
    // 切页返回重建 DOM 前，先把现存结果区内容存入缓存，避免丢失
    const liveGen = document.getElementById('genResult');
    if (liveGen) genResultHtml = liveGen.innerHTML;
    const liveImp = document.getElementById('importResult');
    if (liveImp) importResultHtml = liveImp.innerHTML;

    renderCurrent();
    renderAdaptive();
    renderGenerateForm();
    renderImportForm();
    renderFileList();
    switchTab(tab);
  }

  function switchTab(name) {
    tab = name;
    const gen = document.getElementById('generatePane');
    const imp = document.getElementById('importPane');
    if (gen) gen.classList.toggle('hidden', name !== 'generate');
    if (imp) imp.classList.toggle('hidden', name !== 'import');
    document.querySelectorAll('#plannerTabs button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === name);
    });
  }

  return {
    render: render,
    switchTab: switchTab,
    generate: generate,
    cancelTask: cancelTask,
    togglePause: togglePause,
    applyScene: applyScene,
    analyzeImport: analyzeImport,
    onFilesPicked: onFilesPicked,
    removeFile: removeFile,
    confirmImport: confirmImport,
    discard: discard,
    exportWord: exportWord,
    switchPlan: switchPlan,
    renamePlan: renamePlan,
    createBlank: createBlank,
    removeCurrent: removeCurrent,
    rejectFollowUp: rejectFollowUp,
    backToReject: backToReject,
    doRepair: doRepair,
    applyAdaptive: applyAdaptive,
    undoAdaptive: undoAdaptive,
    renderAdaptive: renderAdaptive
  };
})();
