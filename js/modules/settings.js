/* 设置页：个人信息、大模型接口、数据管理、Skill 状态 */

const SettingsPage = (() => {

  function render() {
    const host = document.getElementById('settingsMain');
    if (!host) return;

    const p = Store.data.profile || {};

    host.innerHTML =
      '<div class="card">' +
      '<div class="card-title">个人信息</div>' +
      '<div class="field"><label>称呼</label>' +
      '<input class="input" id="setName" value="' + UI.escAttr(p.name || '') + '"></div>' +
      '<div class="field"><label>目标日（用于首页倒计时）</label>' +
      '<input class="input" type="date" id="setExamDate" value="' + UI.escAttr(p.examDate || '') + '"></div>' +
      '<div class="field"><label>长期目标</label>' +
      '<textarea class="textarea" id="setGoal" style="min-height:70px">' + UI.esc(p.goal || '') + '</textarea></div>' +
      '<button class="btn btn-primary btn-block" onclick="SettingsPage.saveProfile()">保存</button>' +
      '</div>' +

      providerCard() +

      ocrCard() +

      runtimeCard() +

      shareCard() +

      '<div class="card">' +
      '<div class="card-title">数据管理</div>' +
      '<div class="text-sm text-muted mb-12">全部数据保存在本机浏览器。更换设备或清理缓存前请先导出备份。</div>' +
      '<div class="notice danger mb-12"><span class="notice-icon">!</span><div><strong>备份文件禁止外发。</strong>' +
      '备份包含 API Key，向外发送将导致密钥泄露。对外分享题库或知识库应使用下方「内容共享包」，该包不含密钥。</div></div>' +
      '<div class="row wrap" style="gap:8px">' +
      '<button class="btn btn-soft btn-sm" onclick="SettingsPage.exportData()">导出备份</button>' +
      '<button class="btn btn-soft btn-sm" onclick="document.getElementById(\'importDataInput\').click()">导入备份</button>' +
      '<button class="btn btn-soft btn-sm" onclick="Guide.show()">使用引导</button>' +
      '<button class="btn btn-danger btn-sm" onclick="SettingsPage.resetData()">清空全部数据</button>' +
      '</div>' +
      '<input type="file" id="importDataInput" accept=".json" class="hidden" onchange="SettingsPage.importData(this.files)">' +
      '</div>' +
      '<div class="card">' +
      '<div class="card-title">每日语录</div>' +
      '<div class="text-sm text-muted mb-12">首页每天显示一条语录。可在这里添加自己的句子。</div>' +
      '<div id="quoteList"></div>' +
      '<div class="input-row mt-12">' +
      '<input class="input" id="newQuoteInput" onkeydown="if(event.key===\'Enter\')SettingsPage.addQuote()">' +
      '<button class="btn btn-primary btn-sm" onclick="SettingsPage.addQuote()">添加</button>' +
      '</div></div>' +

      '<div class="card">' +
      '<div class="card-title">打卡统计<span class="spacer"></span>' +
      '<span class="tag muted">点击"设链接"可自定义打卡后打开的页面</span></div>' +
      '<div id="checkinStatsBox"></div>' +
      '</div>' +

      installCard();
    if (typeof DesktopPage !== 'undefined' && DesktopPage.renderCheckinStatsInto) {
      DesktopPage.renderCheckinStatsInto(document.getElementById('checkinStatsBox'));
    }
    renderQuoteList();
    renderAdvice();
  }

  function renderQuoteList() {
    const host = document.getElementById('quoteList');
    if (!host) return;
    const list = Store.data.customQuotes || [];
    if (!list.length) {
      host.innerHTML = '<div class="text-sm text-muted">还没有自定义语录，添加后即可参与显示。</div>';
      return;
    }
    host.innerHTML = list.map(function (q, i) {
      return '<div class="quote-row"><span class="quote-text">' + UI.esc(q) + '</span>' +
        '<span class="quote-del" onclick="SettingsPage.removeQuote(' + i + ')">×</span></div>';
    }).join('');
  }

  function addQuote() {
    const inp = document.getElementById('newQuoteInput');
    if (!inp) return;
    const v = inp.value.trim();
    if (!v) return;
    if (!Array.isArray(Store.data.customQuotes)) Store.data.customQuotes = [];
    if (Store.data.customQuotes.indexOf(v) >= 0) { UI.toast('这条语录已存在'); return; }
    Store.data.customQuotes.push(v);
    Store.save();
    inp.value = '';
    renderQuoteList();
    UI.toast('已添加');
  }

  function removeQuote(idx) {
    const list = Store.data.customQuotes || [];
    const text = list[idx];
    UI.confirm('删除语录', '删除「' + (text || '').slice(0, 16) + '…」？', '删除').then(function (ok) {
      if (!ok) return;
      Store.data.customQuotes.splice(idx, 1);
      Store.save();
      renderQuoteList();
      UI.toast('已删除');
    });
  }

  // 安装入口：仅在浏览器提供安装能力时出现
  function installCard() {
    if (!window.__deferredInstallPrompt) return '';
    return '<div class="card">' +
      '<div class="card-title">安装</div>' +
      '<div class="settings-row">' +
      '<div class="sr-label">' +
      '<div class="sr-name">安装到桌面</div>' +
      '<div class="sr-desc">以独立窗口运行，不必每次打开浏览器</div>' +
      '</div>' +
      '<button class="btn btn-primary btn-sm" onclick="installPWA()">安装</button>' +
      '</div></div>';
  }

  // 模型接口：统一管理，数组顺序即优先级
  const CAP_LABELS = { text: '对话', json: 'JSON', vision: '看图', embed: '向量' };

  // 能力卡片状态：ok 可用 / no 不可用 / off 用户手动禁用 / unknown 未检测
  function capState(p, k) {
    const caps = (p && p.caps) || {};
    if (caps[k] !== true) return caps[k] === false ? 'no' : 'unknown';
    return (p.disabled && p.disabled[k]) ? 'off' : 'ok';
  }

  function providerCard() {
    const list = Store.data.settings.providers || [];
    const cards = list.map(function (p, i) {
      const id = p.id;
      const caps = p.caps || {};
      return '<div class="provider-card">' +
        '<div class="pc-head">' +
        '<span class="pc-order">' + (i + 1) + '</span>' +
        '<input class="pc-name" id="pn_' + id + '" value="' + UI.escAttr(p.name || '') + '" placeholder="接口名称">' +
        '<span class="pc-move">' +
        '<button class="btn-icon" onclick="SettingsPage.moveProvider(\'' + id + '\',-1)"' + (i === 0 ? ' disabled' : '') + ' title="上移">↑</button>' +
        '<button class="btn-icon" onclick="SettingsPage.moveProvider(\'' + id + '\',1)"' + (i === list.length - 1 ? ' disabled' : '') + ' title="下移">↓</button>' +
        '<button class="btn-icon danger" onclick="SettingsPage.removeProvider(\'' + id + '\')" title="删除">×</button>' +
        '</span></div>' +
        '<div class="pc-fields">' +
        '<div class="field"><label>Base URL</label><input class="input" id="pb_' + id + '" value="' + UI.escAttr(p.baseUrl || '') + '" placeholder="https://.../v1"></div>' +
        '<div class="field"><label>API Key</label><input class="input" type="password" id="pk_' + id + '" value="' + UI.escAttr(p.apiKey || '') + '"></div>' +
        '<div class="field"><label>模型名称</label><input class="input" id="pm_' + id + '" value="' + UI.escAttr(p.model || '') + '"></div>' +
        '</div>' +
        '<div class="pc-caps">' + LLM.CAP_KEYS.map(function (k) {
          const st = capState(p, k);
          const tip = (p.probeErrors && p.probeErrors[k]) || '';
          const desc = st === 'ok' ? '可用，点击可禁用'
            : st === 'off' ? '已手动禁用，点击可重新启用'
            : st === 'no' ? '检测不支持'
            : '未检测';
          const title = tip ? desc + '：' + tip : desc;
          const canClick = st === 'ok' || st === 'off';
          return '<button type="button" class="cap-item cap-' + st + (canClick ? ' clickable' : '') + '"' +
            (canClick ? ' onclick="SettingsPage.toggleCap(\'' + id + '\',\'' + k + '\')"' : '') +
            ' title="' + UI.escAttr(title) + '">' + CAP_LABELS[k] + '</button>';
        }).join('') +
        '<span class="pc-tested">' + (p.testedAt
          ? '检测于 ' + new Date(p.testedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
          : '未检测') + '</span></div>' +
        (function () {
          const errs = p.probeErrors || {};
          // 仅展示无法判断（?）的项；明确不支持（×）不再重复报错
          const keys = Object.keys(errs).filter(function (k) {
            return caps[k] === null || caps[k] === undefined;
          });
          if (!keys.length) return '';
          return '<div class="pc-probe-errors">' + keys.map(function (k) {
            return '<span>' + CAP_LABELS[k] + '：' + UI.esc(String(errs[k]).slice(0, 80)) + '</span>';
          }).join('') + '</div>';
        })() +
        '<div class="pc-actions">' +
        '<button class="btn btn-ghost btn-sm" onclick="SettingsPage.saveProvider(\'' + id + '\')">保存</button>' +
        '<button class="btn btn-soft btn-sm" onclick="SettingsPage.detectProvider(\'' + id + '\',this)">检测能力</button>' +
        '</div>' +
        '<div id="pd_' + id + '" class="pc-detect"></div>' +
        '</div>';
    }).join('');

    const configured = list.some(function (p) { return p && p.baseUrl && p.model; });
    return '<div class="card">' +
      '<div class="card-title">模型接口<span class="spacer"></span>' +
      '<span class="tag ' + (configured ? 'ok' : 'muted') + '">' + (configured ? '已配置' : '未配置') + '</span></div>' +
      '<div class="notice mb-12"><span class="notice-icon">i</span><div>' +
      '统一使用 OpenAI 兼容协议。可添加任意数量接口，顺序越靠上优先级越高。密钥仅保存在本机浏览器。' +
      '「检测能力」每项只发一个极小请求（约 1 token），只验证能否调用，不读取返回内容。' +
      '</div></div>' +
      '<div class="provider-list">' + (cards || '<div class="text-sm text-muted mb-12">还没有接口，点击下方添加。</div>') + '</div>' +
      '<div id="providerAdvice"></div>' +
      '<div class="row" style="gap:8px;margin-top:12px">' +
      '<button class="btn btn-soft grow" onclick="SettingsPage.addProvider()">添加接口</button>' +
      '<button class="btn btn-primary grow" onclick="SettingsPage.detectAll(this)">检测全部</button>' +
      '</div></div>';
  }

  function readProviderForm(id) {
    const p = (Store.data.settings.providers || []).find(function (x) { return x.id === id; });
    if (!p) return null;
    const n = document.getElementById('pn_' + id);
    const b = document.getElementById('pb_' + id);
    const k = document.getElementById('pk_' + id);
    const m = document.getElementById('pm_' + id);
    if (n) p.name = n.value.trim() || '未命名接口';
    if (b) p.baseUrl = b.value.trim();
    if (k) p.apiKey = k.value.trim();
    if (m) p.model = m.value.trim();
    return p;
  }

  // 第一阶段：把列表中第一个可用接口同步到旧的单配置字段，保持现有模块调用不变
  function syncLegacyConfig() {
    const list = Store.data.settings.providers || [];
    const isVector = function (p) { return /向量|embed/i.test(p.name || ''); };
    const enabled = function (p, k) { return p.caps && p.caps[k] === true && !(p.disabled && p.disabled[k]); };
    const chat = list.find(function (p) { return enabled(p, 'text'); }) ||
      list.find(function (p) { return p.caps && p.caps.text === null && !isVector(p); }) || list[0];
    const emb = list.find(function (p) { return enabled(p, 'embed'); }) || list.find(isVector);
    const old = Store.data.settings.llm || {};
    if (chat && chat.baseUrl) {
      Store.data.settings.llm = {
        baseUrl: chat.baseUrl, apiKey: chat.apiKey || '', model: chat.model || '',
        temperature: old.temperature !== undefined ? old.temperature : 0.6
      };
    }
    Store.data.settings.embedding = (emb && emb.baseUrl)
      ? { baseUrl: emb.baseUrl, apiKey: emb.apiKey || '', model: emb.model || '' }
      : { baseUrl: '', apiKey: '', model: '' };
  }

  function addProvider() {
    const list = Store.data.settings.providers;
    list.push({
      id: Store.uid('prov'), name: '新接口 ' + (list.length + 1),
      baseUrl: '', apiKey: '', model: '',
      caps: { text: null, json: null, vision: null, embed: null }, testedAt: 0
    });
    Store.save();
    Store.emit('providers:change');
    render();
  }

  function saveProvider(id) {
    readProviderForm(id);
    syncLegacyConfig();
    Store.save();
    Store.emit('providers:change');
    UI.toast('已保存');
  }

  function removeProvider(id) {
    const list = Store.data.settings.providers || [];
    const p = list.find(function (x) { return x.id === id; });
    if (!p) return;
    UI.confirm('删除接口', '将移除「' + (p.name || '未命名接口') + '」，不影响其他接口。', '删除').then(function (ok) {
      if (!ok) return;
      Store.data.settings.providers = list.filter(function (x) { return x.id !== id; });
      syncLegacyConfig();
      Store.save();
      Store.emit('providers:change');
      render();
      UI.toast('已删除');
    });
  }

  function moveProvider(id, delta) {
    const list = Store.data.settings.providers || [];
    const i = list.findIndex(function (x) { return x.id === id; });
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    const t = list[i]; list[i] = list[j]; list[j] = t;
    syncLegacyConfig();
    Store.save();
    Store.emit('providers:change');
    render();
  }

  /** 手动启用/禁用某接口的某项能力；禁用后路由跳过该能力，检测不会覆盖此设定 */
  function toggleCap(id, k) {
    const p = (Store.data.settings.providers || []).find(function (x) { return x.id === id; });
    if (!p || !p.caps || p.caps[k] !== true) return;
    if (!p.disabled || typeof p.disabled !== 'object') p.disabled = {};
    if (p.disabled[k]) delete p.disabled[k];
    else p.disabled[k] = true;
    syncLegacyConfig();
    Store.save();
    Store.emit('providers:change');
    render();
    UI.toast(p.disabled[k] ? '已禁用该能力，路由将跳过此接口' : '已重新启用该能力');
  }

  async function detectProvider(id, btn) {
    const p = readProviderForm(id);
    if (!p) return;
    if (!p.baseUrl || !p.model) { UI.toast('请先填写接口地址与模型名称'); return; }
    if (btn) { btn.disabled = true; btn.textContent = '检测中...'; }
    const host = document.getElementById('pd_' + id);
    try {
      const r = await LLM.probeCapabilities(p, function (kind, i, total) {
        if (host) host.innerHTML = '<div class="pc-detecting">正在检测 ' + CAP_LABELS[kind] + '（' + i + '/' + total + '）</div>';
      });
      p.caps = { text: r.text, json: r.json, vision: r.vision, embed: r.embed };
      p.testedAt = r.testedAt;
      p.probeErrors = r.errors;
      syncLegacyConfig();
      Store.save();
      Store.emit('providers:change');
      render();
      UI.toast('检测完成');
    } catch (e) {
      if (host) host.innerHTML = '<div class="notice danger"><span class="notice-icon">×</span><div>' + UI.esc(e.message) + '</div></div>';
    }
  }

  async function detectAll(btn) {
    const list = (Store.data.settings.providers || []).slice();
    if (!list.length) { UI.toast('请先添加接口'); return; }
    if (btn) { btn.disabled = true; btn.textContent = '检测中...'; }
    for (let i = 0; i < list.length; i++) await detectProvider(list[i].id);
    renderAdvice();
  }

  function renderAdvice() {
    const host = document.getElementById('providerAdvice');
    if (!host) return;
    const list = Store.data.settings.providers || [];
    if (!list.some(function (p) { return p && p.testedAt; })) {
      host.innerHTML = '<div class="notice"><span class="notice-icon">i</span><div>尚未检测接口能力，点击「检测能力」后这里会显示缺口建议。</div></div>';
      return;
    }
    const has = function (k) {
      return list.some(function (p) {
        return p.caps && p.caps[k] === true && !(p.disabled && p.disabled[k]);
      });
    };
    const pending = function (k) {
      return list.some(function (p) { return !p.testedAt || (p.caps && p.caps[k] === null); });
    };
    const tests = [
      ['text', '没有接口通过对话能力检测，规划与问答不可用', '对话'],
      ['json', '没有接口支持原生 JSON 模式，规划与题库导入将走降级输出', 'JSON 模式'],
      ['vision', '没有接口支持看图，图片与扫描件仍走本地 OCR', '看图'],
      ['embed', '没有接口支持向量检索，知识库使用本地字符检索', '向量']
    ];
    const gaps = [];
    const pendingNames = [];
    tests.forEach(function (t) {
      if (has(t[0])) return;
      if (pending(t[0])) pendingNames.push(t[2]);
      else gaps.push(t[1]);
    });
    if (!gaps.length && !pendingNames.length) {
      host.innerHTML = '<div class="notice ok"><span class="notice-icon">✓</span><div>四类能力均已覆盖，所有功能可用。</div></div>';
      return;
    }
    host.innerHTML =
      (gaps.length
        ? '<div class="notice warn"><span class="notice-icon">!</span><div><b>能力缺口</b><br>' +
          gaps.map(function (x) { return '· ' + UI.esc(x); }).join('<br>') + '</div></div>'
        : '') +
      (pendingNames.length
        ? '<div class="notice"><span class="notice-icon">i</span><div>尚未检测确认：' + UI.esc(pendingNames.join('、')) +
          '。重新检测对应接口后会更新覆盖判断。</div></div>'
        : '');
  }

  // 文字识别：扫描件 / 图片走浏览器端 OCR，首次需联网加载识别组件
  function ocrCard() {
    const o = (Store.data.settings && Store.data.settings.ocr) || { enabled: true };
    const on = o.enabled !== false;
    return '<div class="card">' +
      '<div class="card-title">文字识别（OCR）<span class="spacer"></span>' +
      '<span class="tag ' + (on ? 'ok' : 'muted') + '">' + (on ? '已开启' : '已关闭') + '</span></div>' +
      '<div class="notice mb-12"><span class="notice-icon">i</span><div>' +
      '本地 OCR 在浏览器内完成，图片不上传。若已配置支持看图的模型接口，图片与扫描版 PDF 会优先交给该模型识别（图片会发送到该接口），失败时回退本地 OCR。首次使用本地 OCR 需联网加载识别组件（数 MB）。' +
      '</div></div>' +
      '<div class="settings-row"><div class="sr-label">' +
      '<div class="sr-name">' + (on ? '已开启图片与扫描件识别' : '已关闭，仅读取文字层') + '</div>' +
      '<div class="sr-desc">' + (on ? '关闭可避免加载识别组件、加快普通 PDF 导入。' : '开启后扫描件与图片也能收录进知识库与题库。') + '</div>' +
      '</div><button class="btn btn-soft btn-sm" onclick="SettingsPage.toggleOcr()">' + (on ? '关闭' : '开启') + '</button></div>' +
      '</div>';
  }

  function toggleOcr() {
    const o = Store.data.settings.ocr || (Store.data.settings.ocr = { enabled: true });
    o.enabled = o.enabled === false;
    Store.save();
    render();
    UI.toast(o.enabled ? '文字识别已开启' : '文字识别已关闭');
  }

  // 只读运行状态：展示内嵌 Skill 的规模与累计调用次数，供技术核对；不提供修改
  function runtimeCard() {
    if (typeof Skills === 'undefined' || !Skills.stats) return '';
    const defs = Skills.stats() || [];
    const uses = Skills.usage() || [];
    const countOf = {};
    uses.forEach(function (u) { countOf[u.key] = (countOf[u.key] || 0) + (u.count || 0); });
    const totalCalls = uses.reduce(function (a, u) { return a + (u.count || 0); }, 0);
    const totalChars = defs.reduce(function (a, d) { return a + (d.chars || 0); }, 0);

    const rows = defs.map(function (d) {
      return '<div class="rt-row"><span class="rt-name">' + UI.esc(d.name) + '</span>' +
        '<span class="rt-chars">' + d.chars + ' 字</span>' +
        '<span class="rt-count">调用 ' + (countOf[d.key] || 0) + ' 次</span></div>';
    }).join('');

    const endpointRow = function (label, c) {
      const ok = !!(c.baseUrl && c.model);
      const desc = ok ? String(c.baseUrl).replace(/\/+$/, '') + ' · ' + c.model : '未配置';
      return '<div class="rt-row"><span class="rt-name">' + UI.esc(label) + '</span>' +
        '<span class="rt-chars">' + UI.esc(desc) + '</span>' +
        '<span class="rt-count">' + (c.apiKey ? '密钥已填写' : '密钥未填写') + '</span></div>';
    };
    const providers = Store.data.settings.providers || [];
    const endpointRows = providers.length
      ? providers.map(function (p, i) { return endpointRow((i + 1) + '. ' + (p.name || '未命名接口'), p); }).join('')
      : endpointRow('对话接口', (typeof LLM !== 'undefined' && LLM.config) ? (LLM.config() || {}) : {});

    return '<div class="card">' +
      '<details class="rt-details">' +
      '<summary class="card-title">运行状态<span class="spacer"></span>' +
      '<span class="tag muted">只读 · ' + defs.length + ' 个技能</span></summary>' +
      '<div class="text-sm text-muted mt-12 mb-8">' +
      '内嵌技能固定前缀共 ' + totalChars + ' 字，累计调用 ' + totalCalls +
      ' 次。固定前缀在多次请求间保持一致，可命中服务端上下文缓存，降低重复计费。' +
      '</div>' +
      '<div class="rt-list">' + endpointRows + rows + '</div>' +
      '</details></div>';
  }

  // 内容共享包：离线交换知识册与题库
  function shareCard() {
    if (typeof Share === 'undefined') return '';
    const banks = Share.bankOptions();
    const quizzes = Share.quizOptions();
    const bankOpts = '<option value="">（不导出知识库）</option>' +
      (banks.length
        ? banks.map(function (b) { return '<option value="' + UI.escAttr(b) + '">' + UI.esc(b) + '</option>'; }).join('')
        : '<option value="" disabled>（暂无知识册）</option>');
    const quizOpts = '<option value="">（不导出题库）</option>' +
      (quizzes.length
        ? quizzes.map(function (q) {
          return '<option value="' + UI.escAttr(q.id) + '">' + UI.esc(q.name) + '</option>';
        }).join('')
        : '<option value="" disabled>（暂无题库）</option>');

    return '<div class="card">' +
      '<div class="card-title">内容共享包</div>' +
      '<div class="text-sm text-muted mb-12">' +
      '将知识册或题库打包为文件，供他人导入使用。纯离线交换，不经过服务器。<br>' +
      '<strong>本模块导出的共享包可供外部传输；「数据管理」中的备份文件包含 API Key，禁止外发。</strong>' +
      '</div>' +
      '<div class="field"><label>知识册（可选）</label><select class="select" id="shareBank">' + bankOpts + '</select></div>' +
      '<div class="field"><label>题库（可选）</label><select class="select" id="shareQuiz">' + quizOpts + '</select></div>' +
      '<button class="btn btn-soft btn-block" onclick="SettingsPage.exportShare()">导出共享包</button>' +
      '<div class="divider"></div>' +
      '<div class="field"><label>导入他人分享的包</label>' +
      '<input type="file" id="shareFileInput" accept=".json" class="hidden" onchange="SettingsPage.importShare(this.files)">' +
      '<button class="btn btn-soft btn-block" onclick="document.getElementById(\'shareFileInput\').click()">选择共享包文件</button></div>' +
      '<div id="shareResult" class="mt-12"></div>' +
      '</div>';
  }

  function exportShare() {
    const bank = document.getElementById('shareBank');
    const quiz = document.getElementById('shareQuiz');
    const r = Share.exportPack(bank ? bank.value : '', quiz ? quiz.value : '');
    UI.toast(r.message);
  }

  function importShare(files) {
    const file = files && files[0];
    if (!file) return;
    const host = document.getElementById('shareResult');
    const fr = new FileReader();
    fr.onload = function () {
      let parsed;
      try { parsed = JSON.parse(String(fr.result)); }
      catch (e) {
        if (host) host.innerHTML = '<div class="notice danger"><span class="notice-icon">×</span><div>文件不是合法的 JSON</div></div>';
        return;
      }
      const pv = Share.preview(parsed);
      const desc = pv
        ? '知识册「' + UI.esc(pv.knowledge ? pv.knowledge.bank : '无') + '」' +
          (pv.knowledge ? '（' + pv.knowledge.docs + ' 份）' : '') +
          '，题库「' + UI.esc(pv.quiz ? pv.quiz.name : '无') + '」' +
          (pv.quiz ? '（' + pv.quiz.count + ' 题）' : '')
        : '无法识别的包结构';
      UI.confirm('导入共享包', '将导入：' + desc + '。导入内容以（导入）标记，不与现有数据冲突。', '导入').then(function (ok) {
        if (!ok) return;
        const r = Share.importPack(parsed);
        if (host) {
          host.innerHTML = '<div class="notice ' + (r.ok ? 'ok' : 'danger') + '"><span class="notice-icon">' +
            (r.ok ? '✓' : '×') + '</span><div>' + UI.esc(r.message) + '</div></div>';
        }
        UI.toast(r.message);
      });
    };
    fr.readAsText(file, 'utf-8');
    const input = document.getElementById('shareFileInput');
    if (input) input.value = '';
  }

  function saveProfile() {
    const name = document.getElementById('setName').value.trim();
    const examDate = document.getElementById('setExamDate').value;
    const goal = document.getElementById('setGoal').value.trim();
    Store.data.profile = { name: name, examDate: examDate, goal: goal };
    Store.save();
    DesktopPage.render();
    UI.toast('已保存');
  }

  function exportData() {
    UI.confirm('导出备份', '备份包含 API Key，仅限本机保存。禁止外发，否则将导致密钥泄露。对外分享题库或知识库应使用「内容共享包」。', '确认导出').then(function (ok) {
      if (!ok) return;
      const payload = {
        exportedAt: new Date().toISOString(),
        version: Store.data.version,
        data: Store.data
      };
      FileIO.download('经纬备份_' + Store.todayStr() + '.json', JSON.stringify(payload, null, 2), 'application/json');
      UI.toast('备份已导出，禁止外发');
    });
  }

  function importData(files) {
    const file = files && files[0];
    if (!file) return;
    const fr = new FileReader();
    fr.onload = function () {
      try {
        const parsed = JSON.parse(String(fr.result));
        const data = parsed && parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
        if (!data || typeof data !== 'object' || Array.isArray(data) || !data.plans || !data.settings) {
          throw new Error('文件不是有效的经纬备份');
        }
        UI.confirm('导入备份', '当前数据将被备份文件覆盖，导入后页面会自动刷新。', '覆盖导入').then(function (ok) {
          if (!ok) return;
          try {
            localStorage.setItem('ws_data_v4', JSON.stringify(data));
            location.reload();
          } catch (e) {
            UI.toast('写入失败：' + e.message);
          }
        });
      } catch (e) {
        UI.toast('备份文件解析失败：' + e.message);
      }
    };
    fr.readAsText(file, 'utf-8');
    const input = document.getElementById('importDataInput');
    if (input) input.value = '';
  }

  function resetData() {
    UI.confirm('清空全部数据', '打卡记录、规划、知识库、题库与对话将全部删除，且无法恢复。建议先导出备份。', '确认清空').then(function (ok) {
      if (!ok) return;
      try {
        localStorage.removeItem('ws_data_v4');
        localStorage.removeItem('ws_data_v3');
      } catch (e) { /* ignore */ }
      location.reload();
    });
  }

  return {
    render: render,
    saveProfile: saveProfile,
    addProvider: addProvider,
    saveProvider: saveProvider,
    removeProvider: removeProvider,
    moveProvider: moveProvider,
    toggleCap: toggleCap,
    detectProvider: detectProvider,
    detectAll: detectAll,
    addQuote: addQuote,
    removeQuote: removeQuote,
    exportShare: exportShare,
    importShare: importShare,
    toggleOcr: toggleOcr,
    exportData: exportData,
    importData: importData,
    resetData: resetData
  };
})();
