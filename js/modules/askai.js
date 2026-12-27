/* 问 AI 模块
 *
 * 定位：面向在校学生的系统内助手，不同于通用对话。三类能力：
 *   1) 规划调整：识别模型回复中的动作标记，写入当前规划（PlanData 写入接口）
 *   2) 知识问答：优先从知识库检索片段再作答，标注来源以抑制幻觉
 *   3) 题目解析：对题库题目给出解析，并可回写题库
 *
 * 扩展点：
 *   registerAction(name, handler)   注册新的动作类型
 *   addContextProvider(fn)          追加系统状态上下文
 *   setRagProvider(provider)        替换知识库实现
 */

const AskAIPage = (() => {

  const MAX_HISTORY = 12;          // 携带的历史消息条数，控制上下文长度
  let sending = false;
  let ragProvider = null;
  let quizProvider = null;
  let contextProviders = [];
  const actionHandlers = {};

  // 滚动跟随：用户主动上滑查看历史时暂停跟随；发送新消息时恢复
  let autoFollow = true;
  let scrollTopCache = 0;
  let restoringScroll = false;
  let chatScrollBound = false;

  // ---------- 上下文 ----------

  function systemSnapshot() {
    const plan = PlanData.active();
    const p = PlanData.overallProgress();
    const today = PlanData.dailyFor(new Date());
    const docList = Store.data.rag.docs || [];
    const docs = docList.length;
    const chunks = (Store.data.rag.chunks || []).length;
    const qList = Store.data.quiz.questions || [];
    const qCount = qList.length;
    const records = Store.data.quiz.records || {};
    const wrongList = qList.filter(function (q) {
      const r = records[q.id];
      return r && !r.ok && !r.pending;
    });
    const wrongCount = wrongList.length;
    const focusToday = (Store.data.focus.sessions || []).filter(function (s) {
      return s.date === Store.todayStr() && s.completed;
    }).reduce(function (a, s) { return a + s.minutes; }, 0);

    const lines = [];
    lines.push('【当前状态】');
    lines.push('日期：' + Store.todayStr());
    lines.push('规划：' + (plan ? plan.title + '（' + plan.phases.length + ' 阶段）' : '无'));
    lines.push('进度：' + p.label + ' ' + p.pct + '%');
    if (today.study.length || today.tech.length) {
      lines.push('今日学业任务：' + (today.study.join('；') || '无'));
      lines.push('今日技能任务：' + (today.tech.join('；') || '无'));
    }
    lines.push('知识库：' + docs + ' 份文档 / ' + chunks + ' 个片段');
    if (docs) {
      lines.push('知识库文档：' + docList.slice(0, 12).map(function (d) { return d.name; }).join('、') +
        (docs.length > 12 ? ' 等' : ''));
    }
    lines.push('题库：' + qCount + ' 题，错题 ' + wrongCount + ' 道');
    if (wrongCount) {
      lines.push('错题列表：' + wrongList.slice(0, 8).map(function (q) {
        const r = records[q.id] || {};
        return '《' + String(q.q || '').slice(0, 30) + '》（你选 ' + (r.picked || '未知') + '，正确答案 ' + (q.answer || '未提供') + '）';
      }).join('；') + (wrongList.length > 8 ? ' 等' : ''));
    }
    lines.push('今日专注：' + focusToday + ' 分钟');

    contextProviders.forEach(function (fn) {
      try {
        const extra = fn();
        if (extra) lines.push(String(extra));
      } catch (e) { /* 单个提供者异常不影响主流程 */ }
    });

    return lines.join('\n');
  }

  /** 判断问题是否值得先检索知识库 */
  function shouldRetrieve(text) {
    if (!(Store.data.rag.chunks || []).length) return false;
    // 规划调整类请求不需要资料
    if (/调整|改成|增加|删除|安排|计划|规划/.test(text) && text.length < 30) return false;
    return true;
  }

  // 系统状态与操作类问题保留助手通道；其余问题命中资料后走知识库问答 Skill
  const SYSTEM_INTENT = /待办|打卡|专注|规划|计划|进度|安排|调整|改成|增加任务|删除任务|复盘|错题|学习情况|时间分配/;

  function pickSkill(text, hitCount, quizHitCount) {
    if ((hitCount > 0 || quizHitCount > 0) && !SYSTEM_INTENT.test(text)) return 'ragQa';
    return 'assistant';
  }

  // ---------- 动作 ----------

  function extractActions(text) {
    const re = /\[\[ACTION:([a-zA-Z_]+)\]\]([\s\S]*?)\[\[\/ACTION\]\]/g;
    const found = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      found.push({ name: m[1], body: m[2].trim(), raw: m[0] });
    }
    return found;
  }

  function stripActions(text) {
    return String(text || '').replace(/\[\[ACTION:[a-zA-Z_]+\]\][\s\S]*?\[\[\/ACTION\]\]/g, '').trim();
  }

  // 规划调整：写入指定月份的工作日或周末任务
  actionHandlers.plan_update = function (body) {
    let payload;
    try {
      payload = JSON.parse(body);
    } catch (e) {
      return { ok: false, message: '规划修改指令格式错误，已忽略' };
    }
    const month = payload.month;
    if (!month || !/^\d{4}\.\d{2}$/.test(month)) {
      return { ok: false, message: '规划修改缺少有效的月份' };
    }
    const dayType = payload.dayType === 'weekend' ? 'weekend' : 'weekday';
    let changed = 0;
    ['study', 'tech', 'habit'].forEach(function (cat) {
      if (Array.isArray(payload[dayType] && payload[dayType][cat])) {
        PlanData.writeDailyTasks(month, dayType, cat, payload[dayType][cat]);
        changed++;
      }
    });
    if (!changed) return { ok: false, message: '规划修改内容为空，已忽略' };
    return { ok: true, planChanged: true, message: '已更新 ' + month + ' 的' + (dayType === 'weekend' ? '周末' : '工作日') + '任务' };
  };

  // 添加待办
  actionHandlers.todo_add = function (body) {
    let payload;
    try { payload = JSON.parse(body); } catch (e) {
      return { ok: false, message: '待办指令格式错误，已忽略' };
    }
    const text = String((payload && payload.text) || '').trim();
    if (!text) return { ok: false, message: '待办内容为空，已忽略' };
    if (!Array.isArray(Store.data.todos)) Store.data.todos = [];
    Store.data.todos.push({ text: text, done: false, createdAt: Store.todayStr(), at: Date.now() });
    Store.save();
    if (typeof TodoPage !== 'undefined' && Router.current() === 'todo') TodoPage.render();
    return { ok: true, message: '已添加待办：' + text.slice(0, 18) };
  };

  // 完成待办（按内容匹配）
  actionHandlers.todo_done = function (body) {
    let payload;
    try { payload = JSON.parse(body); } catch (e) {
      return { ok: false, message: '待办指令格式错误，已忽略' };
    }
    const text = String((payload && payload.text) || '').trim();
    const list = Store.data.todos || [];
    let hit = null;
    if (text) {
      hit = list.find(function (t) { return !t.done && (t.text === text || t.text.indexOf(text) >= 0); });
    }
    if (!hit) return { ok: false, message: '未找到匹配的未完成待办' };
    hit.done = true;
    Store.save();
    if (typeof TodoPage !== 'undefined' && Router.current() === 'todo') TodoPage.render();
    return { ok: true, message: '已完成待办：' + hit.text.slice(0, 18) };
  };

  // 打卡
  actionHandlers.checkin = function (body) {
    let payload;
    try { payload = JSON.parse(body); } catch (e) {
      return { ok: false, message: '打卡指令格式错误，已忽略' };
    }
    const key = String((payload && payload.key) || '').trim();
    const keys = (Store.data.checkinItems || []).slice();
    if (!key) return { ok: false, message: '未指定打卡项目' };
    // 精确匹配或包含匹配
    const match = keys.indexOf(key) >= 0 ? key : keys.find(function (k) { return k.indexOf(key) >= 0 || key.indexOf(k) >= 0; });
    if (!match) return { ok: false, message: '没有名为「' + key + '」的打卡项目' };
    if (typeof DesktopPage === 'undefined') return { ok: false, message: '打卡模块不可用' };
    const today = (Store.data.checkins || {})[Store.todayStr()] || {};
    if (today[match]) return { ok: true, message: '「' + match + '」今天已打过卡' };
    DesktopPage.checkin(match);
    return { ok: true, message: '已打卡：' + match };
  };

  // 开始专注（使用当前选择；不在专注页时先跳过去由用户确认科目与时长）
  actionHandlers.focus_start = function () {
    if (typeof FocusPage === 'undefined') return { ok: false, message: '专注模块不可用' };
    if (Router.current() !== 'focus') {
      Router.go('focus');
      return { ok: true, message: '已打开专注页，请选择科目与时长后开始' };
    }
    FocusPage.start();
    return { ok: true, message: '专注已开始' };
  };

  function runActions(text) {
    const acts = extractActions(text);
    const results = [];
    acts.forEach(function (a) {
      const h = actionHandlers[a.name];
      if (!h) {
        results.push({ ok: false, message: '未识别的指令：' + a.name });
        return;
      }
      try {
        results.push(h(a.body));
      } catch (e) {
        results.push({ ok: false, message: '指令执行失败：' + e.message });
      }
    });
    return results;
  }

  // ---------- 动态建议 ----------

  /**
   * 依据当前系统状态生成建议问题。
   * 全部数据来自本地，不调用模型，进入页面即为最新状态。
   */
  function buildSuggestions() {
    const now = new Date();
    const hour = now.getHours();
    const dateKey = Store.todayStr();
    const progress = PlanData.overallProgress();

    // 今日任务完成情况
    const today = PlanData.dailyFor(now);
    const done = Store.data.dailyTasks[dateKey] || {};
    const doneSet = {};
    ['study', 'tech', 'habit'].forEach(function (k) {
      (done[k] || []).forEach(function (t) { doneSet[t] = 1; });
    });
    const allTasks = []
      .concat(today.study || [])
      .concat(today.tech || [])
      .concat(today.habit || []);
    const undone = allTasks.filter(function (t) { return !doneSet[t]; });

    // 错题
    const records = Store.data.quiz.records || {};
    const wrongIds = Object.keys(records).filter(function (k) {
      const r = records[k];
      return r && !r.ok && !r.pending;
    });

    // 知识库
    const docCount = (Store.data.rag.docs || []).length;
    const chunkCount = (Store.data.rag.chunks || []).length;

    // 今日专注
    const focusToday = (Store.data.focus.sessions || []).filter(function (s) {
      return s.date === dateKey && s.completed;
    });
    const focusMin = focusToday.reduce(function (a, s) { return a + s.minutes; }, 0);

    // 距当前阶段结束的天数
    const phase = PlanData.phaseForDate(now);
    let daysToPhaseEnd = null;
    if (phase && phase.end) {
      daysToPhaseEnd = Math.ceil((new Date(phase.end) - now) / 86400000);
    }

    const out = [];
    const push = function (text, tag, icon) {
      if (out.length >= 4) return;
      out.push({ text: text, tag: tag, icon: icon || '' });
    };

    // 1. 有未完成任务
    if (undone.length >= 2) {
      push('今天还有 ' + undone.length + ' 项任务没完成，帮我按重要性排出剩余时间的顺序', '今日 ' + undone.length + ' 项待做', 'task');
    } else if (undone.length === 1) {
      push('今天只剩「' + undone[0].slice(0, 10) + '」没做，剩下时间怎么安排比较好？', '收尾', 'task');
    }

    // 2. 有错题
    if (wrongIds.length > 0) {
      push('我积累了 ' + wrongIds.length + ' 道错题，帮我分析集中在哪些知识点、该怎么补', '错题 ' + wrongIds.length + ' 道', 'wrong');
    }

    // 3. 今天没专注
    if (focusMin === 0 && hour >= 8 && hour <= 22) {
      push('今天还没有完成过专注，帮我把接下来的时间拆成几个专注时段', '今日 0 分钟', 'focus');
    }

    // 4. 阶段临近结束
    if (daysToPhaseEnd !== null && daysToPhaseEnd >= 0 && daysToPhaseEnd <= 21) {
      push('当前阶段「' + progress.phaseName + '」还剩 ' + daysToPhaseEnd + ' 天，帮我看还有什么没完成、下阶段该准备什么', '阶段收尾', 'phase');
    }

    // 5. 知识库有内容
    if (chunkCount > 0) {
      push('从我导入的 ' + docCount + ' 份资料里，挑出最容易被考、但我可能没掌握的知识点', '知识库 ' + docCount + ' 份', 'book');
    } else {
      push('知识库里还没有资料，告诉我该导入哪些材料、能用来做什么', '引导', 'book');
    }

    // 6. 时间型建议
    if (hour >= 21) {
      push('帮我复盘今天的学习情况，并调整明天的任务安排', '夜间复盘', 'clock');
    } else if (hour >= 6 && hour < 10) {
      push('根据今天的任务，给我一个上午的时间安排', '早晨规划', 'clock');
    }

    // 兜底，保证至少两条
    const fallback = [
      { text: '看一下我这周的整体执行情况，哪里需要调整', tag: '周复盘', icon: 'clock' },
      { text: '当前规划的任务量对我来说合适吗？', tag: '规划评估', icon: 'plan' },
      { text: '帮我把学习方法上最需要改进的一点指出来', tag: '方法', icon: 'book' }
    ];
    for (let i = 0; i < fallback.length && out.length < 2; i++) {
      const f = fallback[i];
      if (!out.some(function (x) { return x.text === f.text; })) out.push(f);
    }

    return out.slice(0, 3);
  }

  const SUGGEST_ICONS = {
    task: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/>',
    wrong: '<circle cx="12" cy="12" r="9"/><line x1="9" y1="9" x2="15" y2="15"/><line x1="15" y1="9" x2="9" y2="15"/>',
    focus: '<circle cx="12" cy="13" r="8"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="9" y1="2" x2="15" y2="2"/>',
    phase: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 16 14"/>',
    book: '<path d="M4 5a2 2 0 012-2h11a1 1 0 011 1v16a1 1 0 01-1 1H6a2 2 0 01-2-2z"/>',
    plan: '<path d="M12 3l2.4 5.3 5.6.7-4.2 3.9 1.2 5.6L12 15.8 6.9 18.5l1.2-5.6L4 9l5.6-.7z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 16 14"/>'
  };

  function renderSuggestions() {
    const host = document.getElementById('quickPrompts');
    if (!host) return;

    // 对话进行中减少建议占位，超过若干轮后隐藏
    const msgCount = (Store.data.chat.messages || []).length;
    if (msgCount > 4) { host.innerHTML = ''; host.classList.add('hidden'); return; }
    host.classList.remove('hidden');

    const items = buildSuggestions();
    const limit = msgCount > 0 ? 2 : items.length;

    host.innerHTML = items.slice(0, limit).map(function (s) {
      const icon = SUGGEST_ICONS[s.icon] || SUGGEST_ICONS.clock;
      return '<button class="quick-prompt" onclick="AskAIPage.quickPrompt(' + JSON.stringify(s.text).replace(/"/g, '&quot;') + ')">' +
        '<span class="qp-icon"><svg viewBox="0 0 24 24">' + icon + '</svg></span>' +
        '<span class="qp-body"><span class="qp-text">' + UI.esc(s.text) + '</span>' +
        '<span class="qp-tag">' + UI.esc(s.tag) + '</span></span>' +
        '</button>';
    }).join('');
  }

  /** 纯文本安全渲染：仅支持加粗与换行，避免历史消息中的 ** 原样显示 */
  function renderRich(text) {
    return UI.esc(text || '')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\n/g, '<br>');
  }

  // ---------- 滚动 ----------
  // 问 AI 页的滚动发生在内容区容器（.main），#chatHost 本身不滚动

  function chatScrollEl() {
    const host = document.getElementById('chatHost');
    if (host) {
      let el = host.parentElement;
      // 只认真正可滚动的祖先（scrollHeight 大于 clientHeight）；布局拉伸的容器不算
      while (el && el !== document.body && el !== document.documentElement) {
        const oy = getComputedStyle(el).overflowY;
        if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') &&
            el.scrollHeight > el.clientHeight + 1) return el;
        el = el.parentElement;
      }
    }
    return document.scrollingElement || document.documentElement;
  }

  function isNearBottom(el) {
    return el.scrollHeight - el.scrollTop - el.clientHeight <= 80;
  }

  function bindChatScroll(el) {
    if (!el || chatScrollBound) return;
    chatScrollBound = true;
    const isDoc = el === document.scrollingElement || el === document.documentElement || el === document.body;
    const target = isDoc ? window : el;
    target.addEventListener('scroll', function () {
      if (restoringScroll) return;
      if (typeof Router !== 'undefined' && Router.current() !== 'askai') return;
      scrollTopCache = el.scrollTop;
      autoFollow = isNearBottom(el);
    });
  }

  // ---------- 对话 ----------

  function history() {
    return (Store.data.chat.messages || []).slice(-MAX_HISTORY).map(function (m) {
      return { role: m.role, content: m.content };
    });
  }

  function isFollowUp(text) {
    const t = String(text || '').trim();
    if (!t) return false;
    if (/^(你好|hi|hello|谢谢|好的|嗯|ok|在吗)/i.test(t)) return false;
    return t.length <= 12 || /(上面|刚才|之前|上一|上文|这条|那条|哪儿查|哪里查|查到|来源|出处)/.test(t);
  }

  /** 组装一次提问的知识库与题库上下文 */
  async function collectContext(query) {
    const out = { sections: [], hitCount: 0, sourceLabels: [], quizHitCount: 0 };
    if (ragProvider && shouldRetrieve(query)) {
      const ctx = await ragProvider.buildContext(query, 4, { strict: true });
      if (ctx && ctx.context) {
        out.sections.push('【参考资料】\n' + ctx.context +
          '\n引用结论时用 [编号] 标注来源；只提及下方列出的资料，未覆盖的内容直接说明"资料中未提及"。');
        out.hitCount = ctx.hits.length;
        out.sourceLabels = ctx.hits.slice(0, 3).map(function (h) {
          return h.docName + '#' + ((h.seq || 0) + 1);
        });
      }
    }
    if (quizProvider && quizProvider.buildContext) {
      const qctx = quizProvider.buildContext(query, 5);
      if (qctx && qctx.context) {
        out.sections.push('【题库题目】\n' + qctx.context +
          '\n题目来源用 [题编号] 标注；未列出的题目不要提及。');
        out.quizHitCount = qctx.hits.length;
      }
    }
    return out;
  }

  async function send() {
    if (sending) return;
    const input = document.getElementById('chatInput');
    if (!input) return;
    const text = input.value.trim();
    if (!text) return;

    if (!LLM.isConfigured()) {
      UI.toast('请先到「设置」配置大模型接口');
      return;
    }

    input.value = '';
    input.style.height = 'auto';

    // 用户主动发起提问，恢复跟随底部
    autoFollow = true;

    const messages = Store.data.chat.messages;
    let prevQuestion = '';
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user' && messages[i].content) { prevQuestion = messages[i].content; break; }
    }
    messages.push({ role: 'user', content: text, at: Date.now() });
    Store.save();
    renderMessages();

    sending = true;
    setSendState(true);

    // 预留助手占位气泡
    const placeholderId = 'msg-pending';
    const host = document.getElementById('chatHost');
    const scope = chatScrollEl();
    if (host) {
      const div = document.createElement('div');
      div.className = 'msg ai';
      div.id = placeholderId;
      div.innerHTML = '<div class="msg-avatar">AI</div><div class="msg-body"><span class="spinner dark"></span></div>';
      host.appendChild(div);
      if (scope) {
        scope.scrollTop = scope.scrollHeight;
        scrollTopCache = scope.scrollTop;
      }
    }

    try {
      // 当前问题检索；追问且未命中（或问来源）时并入上一轮的检索上下文
      let ctxInfo = await collectContext(text);
      if (prevQuestion && isFollowUp(text)) {
        const sourceAsk = /(上面|刚才|之前|上一|上文|查到|来源|出处|哪来的)/.test(text);
        const empty = !ctxInfo.hitCount && !ctxInfo.quizHitCount && !ctxInfo.sections.length;
        if (empty || sourceAsk) {
          const prevInfo = await collectContext(prevQuestion);
          if (prevInfo.hitCount || prevInfo.quizHitCount) {
            ctxInfo = {
              sections: ctxInfo.sections.concat(prevInfo.sections),
              hitCount: ctxInfo.hitCount + prevInfo.hitCount,
              sourceLabels: ctxInfo.sourceLabels.concat(prevInfo.sourceLabels)
                .filter(function (x, i, a) { return a.indexOf(x) === i; }),
              quizHitCount: ctxInfo.quizHitCount + prevInfo.quizHitCount
            };
          }
        }
      }

      const contextBlock = ctxInfo.sections.length ? '\n\n' + ctxInfo.sections.join('\n\n') : '';
      const hitCount = ctxInfo.hitCount;
      const sourceLabels = ctxInfo.sourceLabels;
      const quizHitCount = ctxInfo.quizHitCount;
      const userContent = systemSnapshot() + contextBlock + '\n\n【用户提问】\n' + text;
      const skillKey = pickSkill(text, hitCount, quizHitCount);
      const msgs = Skills.build(skillKey, userContent, history());

      const bodyEl = document.querySelector('#' + placeholderId + ' .msg-body');
      let streamed = '';

      const full = await LLM.chat(msgs, {
        maxTokens: 2000,
        onDelta: function (piece, acc) {
          streamed = acc;
          if (bodyEl) {
            bodyEl.innerHTML = renderRich(stripActions(acc)) || '…';
            // 仅当用户仍在底部附近时跟随，上滑看历史时保持原位
            if (autoFollow && scope) scope.scrollTop = scope.scrollHeight;
          }
        }
      });

      const clean = stripActions(full);
      const actionResults = runActions(full);

      messages.push({
        role: 'assistant',
        content: clean,
        at: Date.now(),
        skill: skillKey,
        ragHits: hitCount,
        ragSources: sourceLabels,
        quizHits: quizHitCount,
        actions: actionResults.length ? actionResults : undefined
      });
      Store.save();

      if (actionResults.length) {
        actionResults.forEach(function (r) { UI.toast(r.message); });
        if (actionResults.some(function (r) { return r.planChanged; })) {
          Store.emit('plan:change', Store.data.plans.activeId);
        }
      }

      renderMessages();
    } catch (e) {
      messages.push({ role: 'assistant', content: '（请求失败）' + e.message, at: Date.now(), error: true });
      Store.save();
      renderMessages();
    } finally {
      sending = false;
      setSendState(false);
      const ph = document.getElementById('msg-pending');
      if (ph) ph.remove();
      renderSuggestions();
    }
  }

  function setSendState(on) {
    const btn = document.getElementById('chatSendBtn');
    if (!btn) return;
    btn.disabled = on;
    btn.innerHTML = on ? '<span class="spinner"></span>' : '<svg viewBox="0 0 24 24"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';
  }

  function renderMessages() {
    const host = document.getElementById('chatHost');
    if (!host) return;
    const scope = chatScrollEl();
    if (!scope) return;
    bindChatScroll(scope);
    const shouldFollow = autoFollow;
    const list = Store.data.chat.messages || [];

    if (!list.length) {
      restoringScroll = true;
      host.innerHTML = '';
      autoFollow = true;
      scrollTopCache = 0;
      scope.scrollTop = 0;
      requestAnimationFrame(function () { restoringScroll = false; });
      const hint = document.getElementById('chatEmptyHint');
      if (hint) hint.classList.remove('hidden');
      return;
    }
    const hint = document.getElementById('chatEmptyHint');
    if (hint) hint.classList.add('hidden');

    restoringScroll = true;
    host.innerHTML = list.map(function (m) {
      const isUser = m.role === 'user';
      const tags = [];
      if (m.skill === 'ragQa') tags.push('<span class="msg-tool">资料问答</span>');
      if (m.ragHits) tags.push('<span class="msg-tool">引用知识库 ' + m.ragHits + ' 条</span>');
      if (m.quizHits) tags.push('<span class="msg-tool">引用题库 ' + m.quizHits + ' 题</span>');
      if (m.ragSources && m.ragSources.length) {
        tags.push('<span class="msg-tool">来源 ' + UI.esc(m.ragSources.join('、')) + '</span>');
      }
      if (m.actions) {
        m.actions.forEach(function (a) {
          tags.push('<span class="msg-tool">' + (a.ok ? '✓ ' : '× ') + UI.esc(a.message) + '</span>');
        });
      }
      return '<div class="msg ' + (isUser ? 'user' : 'ai') + '">' +
        '<div class="msg-avatar">' + (isUser ? '我' : 'AI') + '</div>' +
        '<div class="msg-body"><div class="msg-text">' + renderRich(m.content) + '</div>' +
        (tags.length ? '<div class="row wrap" style="gap:5px;margin-top:6px">' + tags.join('') + '</div>' : '') +
        '<button class="msg-copy" onclick="AskAIPage.copyMessage(this)">复制</button>' +
        '</div></div>';
    }).join('');
    // 重绘后恢复滚动位置；跟随态额外等一帧确保布局完成后仍贴底
    scope.scrollTop = shouldFollow ? scope.scrollHeight : scrollTopCache;
    scrollTopCache = scope.scrollTop;
    autoFollow = shouldFollow;
    requestAnimationFrame(function () {
      if (shouldFollow) scope.scrollTop = scope.scrollHeight;
      scrollTopCache = scope.scrollTop;
      restoringScroll = false;
    });
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  /** 复制单条消息正文（用户输入与 AI 回复共用） */
  function copyMessage(btn) {
    const msg = btn && btn.closest ? btn.closest('.msg') : null;
    const textEl = msg ? msg.querySelector('.msg-text') : null;
    const text = textEl ? (textEl.innerText || textEl.textContent || '') : '';
    if (!text) { UI.toast('没有可复制的内容'); return; }
    const done = function () {
      btn.textContent = '已复制';
      btn.classList.add('copied');
      setTimeout(function () {
        if (!btn.isConnected) return;
        btn.textContent = '复制';
        btn.classList.remove('copied');
      }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () {
        if (fallbackCopy(text)) done(); else UI.toast('复制失败，请手动选择文本');
      });
    } else if (fallbackCopy(text)) {
      done();
    } else {
      UI.toast('复制失败，请手动选择文本');
    }
  }

  function clearChat() {
    UI.confirm('清空对话', '当前会话记录将被删除，规划与知识库数据不受影响。', '清空').then(function (ok) {
      if (!ok) return;
      Store.data.chat.messages = [];
      autoFollow = true;
      scrollTopCache = 0;
      Store.save();
      renderMessages();
      UI.toast('已清空');
    });
  }

  function quickPrompt(text) {
    const input = document.getElementById('chatInput');
    if (!input) return;
    input.value = text;
    input.focus();
  }

  function onInputKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  function autoGrow(el) {
    if (!el) return;
    el.style.height = 'auto';
    const border = el.offsetHeight - el.clientHeight;
    const full = el.scrollHeight + border;
    const LIMIT = 130;
    el.style.height = Math.min(full, LIMIT) + 'px';
    // 未达上限时隐藏滚动条，避免单行文本因小数像素取整出现滚动条
    el.style.overflowY = full > LIMIT ? 'auto' : 'hidden';
  }

  // ---------- 接口 ----------

  function registerAction(name, handler) {
    actionHandlers[name] = handler;
  }

  function addContextProvider(fn) {
    contextProviders.push(fn);
  }

  function setRagProvider(provider) {
    ragProvider = provider;
  }

  function setQuizProvider(provider) {
    quizProvider = provider;
  }

  function render() {
    if (!ragProvider && typeof RagPage !== 'undefined') ragProvider = RagPage;
    if (!quizProvider && typeof QuizPage !== 'undefined') quizProvider = QuizPage;
    renderSuggestions();
    renderMessages();
  }

  return {
    render: render,
    send: send,
    clearChat: clearChat,
    quickPrompt: quickPrompt,
    copyMessage: copyMessage,
    onInputKey: onInputKey,
    autoGrow: autoGrow,
    registerAction: registerAction,
    addContextProvider: addContextProvider,
    setRagProvider: setRagProvider,
    setQuizProvider: setQuizProvider,
    refreshSuggestions: renderSuggestions
  };
})();
