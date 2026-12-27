/* 桌面页：时钟、阶段进度、打卡、今日任务 */

const DesktopPage = (() => {

  function checkinKeys() {
    return (Store.data.checkinItems && Store.data.checkinItems.length)
      ? Store.data.checkinItems.slice()
      : ['早起', '阅读', '运动', '背单词', '复盘', '专注学习', '早睡'];
  }
  function desktopCheckinKeys() { return checkinKeys().slice(0, 4); }

  // 打卡跳转链接只允许 http/https，裸域名自动补 https，拒绝 javascript:/data:/file: 等协议
  function safeLink(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return '';
    return 'https://' + s;
  }

  const DEFAULT_QUOTES = [
    '每一个清晨都是重新开始的机会。',
    '半山腰太挤，山顶见。',
    '今天的任务量，决定明天的选择权。',
    '把目标拆成今天能做完的事。',
    '状态不好就降低强度，不要中断。',
    '持续投入比短期冲刺更可靠。',
    '完成比完美更重要。',
    '记录进度，本身就是一种推进。',
    '先做最难的那一项。',
    '不必每分钟都在学习，但学习的每分钟都要有产出。',
    '休息是计划的一部分，不是计划的缺口。',
    '每天推进一点，长期看差异很大。'
  ];

  function pad(n) { return String(n).padStart(2, '0'); }

  function todayCheckins() {
    const t = Store.todayStr();
    return (Store.data.checkins && Store.data.checkins[t]) ? Store.data.checkins[t] : {};
  }

  function setCheckin(key, time) {
    const t = Store.todayStr();
    const d = Store.data;
    if (!d.checkins[t]) d.checkins[t] = {};
    d.checkins[t][key] = time;
    if (!d.checkinHistory[key]) d.checkinHistory[key] = [];
    if (d.checkinHistory[key].indexOf(t) < 0) {
      d.checkinHistory[key].push(t);
      d.checkinHistory[key].sort();
    }
    Store.save();
  }

  /** 由专注等模块自动完成打卡，不弹提示、不跳转外链 */
  function markCheckinDone(key) {
    const keys = checkinKeys();
    const match = keys.indexOf(key) >= 0 ? key : keys.find(function (k) { return k.indexOf(key) >= 0 || key.indexOf(k) >= 0; });
    if (!match) return false;
    const today = todayCheckins();
    if (today[match]) return false;
    const now = new Date();
    setCheckin(match, pad(now.getHours()) + ':' + pad(now.getMinutes()));
    if (typeof Router !== 'undefined' && Router.current() === 'desktop') refreshCheckinViews();
    return true;
  }

  function removeCheckin(key) {
    const t = Store.todayStr();
    const d = Store.data;
    if (d.checkins[t]) {
      delete d.checkins[t][key];
      if (Object.keys(d.checkins[t]).length === 0) delete d.checkins[t];
    }
    if (d.checkinHistory[key]) {
      d.checkinHistory[key] = d.checkinHistory[key].filter(function (x) { return x !== t; });
    }
    Store.save();
  }

  function streakOf(key) {
    const list = (Store.data.checkinHistory || {})[key];
    if (!Array.isArray(list) || !list.length) return 0;
    const dates = list.slice().sort().reverse();
    const today = Store.todayStr();
    const yesterday = Store.todayStr(new Date(Date.now() - 86400000));
    if (dates[0] !== today && dates[0] !== yesterday) return 0;

    let streak = 0;
    const cursor = new Date(dates[0] === today ? today : yesterday);
    for (let i = 0; i < dates.length; i++) {
      const expect = Store.todayStr(cursor);
      if (dates[i] === expect) {
        streak++;
        cursor.setDate(cursor.getDate() - 1);
      } else {
        break;
      }
    }
    return streak;
  }

  function toggleDailyTask(cat, text) {
    const date = Store.todayStr();
    const d = Store.data;
    if (!d.dailyTasks[date]) d.dailyTasks[date] = { study: [], tech: [], habit: [] };
    if (!d.dailyTasks[date][cat]) d.dailyTasks[date][cat] = [];
    const arr = d.dailyTasks[date][cat];
    const i = arr.indexOf(text);
    if (i >= 0) arr.splice(i, 1); else arr.push(text);
    Store.save();
    renderTasks();
  }

  function isTaskDone(cat, text) {
    const date = Store.todayStr();
    const d = Store.data.dailyTasks[date];
    return !!(d && d[cat] && d[cat].indexOf(text) >= 0);
  }

  function renderClock() {
    const now = new Date();
    const h = now.getHours();
    let greet = '你好';
    if (h < 6) greet = '凌晨好';
    else if (h < 9) greet = '早上好';
    else if (h < 12) greet = '上午好';
    else if (h < 14) greet = '中午好';
    else if (h < 18) greet = '下午好';
    else if (h < 22) greet = '晚上好';
    else greet = '夜深了';

    const name = (Store.data.profile && Store.data.profile.name) || '';
    const g = document.getElementById('greeting');
    if (g) g.textContent = name ? greet + '，' + name : greet;

    const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
    const hd = document.getElementById('headerDate');
    if (hd) hd.textContent = now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日 · ' + wd;

    const ht = document.getElementById('headerTime');
    if (ht) ht.textContent = pad(h) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());

    const header = document.querySelector('.header-card');
    if (header) {
      const tone = (h >= 5 && h < 11) ? 'morning'
        : (h >= 11 && h < 17) ? 'day'
        : (h >= 17 && h < 20) ? 'sunset'
        : 'night';
      header.classList.remove('tone-morning', 'tone-day', 'tone-sunset', 'tone-night');
      header.classList.add('tone-' + tone);
    }

    const examDate = (Store.data.profile && Store.data.profile.examDate) || '';
    const cdRow = document.querySelector('.header-countdown');
    if (cdRow) cdRow.style.display = examDate ? '' : 'none';
    const cdEl = document.getElementById('countdownDays');
    if (cdEl && examDate) {
      const target = new Date(examDate + 'T00:00:00');
      const days = Math.ceil((target - now) / 86400000);
      cdEl.textContent = days >= 0 ? days : '0';
    }
  }

  function renderPhase() {
    const p = PlanData.overallProgress();
    const label = document.getElementById('phaseLabel');
    if (label) label.textContent = p.label;
    const fill = document.getElementById('phaseProgress');
    if (fill) fill.style.width = p.pct + '%';
    const pct = document.getElementById('phasePct');
    if (pct) pct.textContent = p.pct + '%';
  }

  function renderRing() {
    const today = todayCheckins();
    let done = 0;
    checkinKeys().forEach(function (k) { if (today[k]) done++; });

    const num = document.getElementById('ringDone');
    if (num) num.textContent = done;
    const total = document.querySelector('.ring-total');
    if (total) total.textContent = '/' + checkinKeys().length;

    const circumference = 2 * Math.PI * 73;
    const pct = checkinKeys().length ? done / checkinKeys().length : 0;
    const dash = Math.max(0.1, circumference * pct);
    const ring = document.getElementById('ringFill');
    if (ring) ring.setAttribute('stroke-dasharray', dash + ' ' + (circumference - dash));
  }

  function taskRowHtml(text, cat) {
    const done = isTaskDone(cat, text);
    return '<div class="task-item checkable' + (done ? ' done' : '') +
      '" onclick="DesktopPage.toggleTask(\'' + cat + '\',\'' + UI.escAttr(text) + '\')">' +
      '<span class="check-dot' + (done ? ' checked' : '') + '"></span>' +
      '<span class="task-label">' + UI.esc(text) + '</span>' +
      '</div>';
  }

  function cardHtml(title, cls, tasks, cat) {
    const doneCount = tasks.filter(function (t) { return isTaskDone(cat, t); }).length;
    const rows = tasks.length
      ? tasks.map(function (t) { return taskRowHtml(t, cat); }).join('')
      : '<div class="text-sm text-muted" style="padding:6px 0">本日无任务</div>';
    return '<div class="task-card">' +
      '<div class="task-card-header">' +
      '<span class="task-card-dot ' + cls + '"></span>' +
      '<span class="task-card-cat">' + UI.esc(title) + '</span>' +
      '<span class="task-card-count">' + (tasks.length ? doneCount + '/' + tasks.length : '—') + '</span>' +
      '</div>' + rows + '</div>';
  }

  function renderTasks() {
    const el = document.getElementById('taskCards');
    if (!el) return;
    if (!PlanData.active()) {
      el.innerHTML = '<div class="card" style="grid-column:1/-1">' +
        UI.emptyHtml('今天还没有任务安排', '先建立规划，再按阶段与月份安排每日任务。') +
        '<button class="btn btn-primary btn-block mt-12" onclick="Router.go(\'planner\')">去建立规划</button>' +
        '</div>';
      return;
    }
    const plan = PlanData.dailyFor(new Date());
    el.innerHTML =
      cardHtml('学业', 'study', plan.study, 'study') +
      cardHtml('技能', 'tech', plan.tech, 'tech') +
      cardHtml('习惯', 'habit', plan.habit, 'habit');
  }

  let quotePendingDate = '';
  let quoteFailedDate = '';

  /** 语录必须是简短中文句子，排除提示词回显、英文残片与 Markdown 标记 */
  function validQuote(text) {
    if (!text) return false;
    if (!/[\u4e00-\u9fa5]/.test(text)) return false;
    if (text.length < 6 || text.length > 30) return false;
    if (/角色|任务|要求|日期|输出|JSON|json|prompt|user|assistant|模型|系统|不超过|生成一条|激励语生成器/.test(text)) return false;
    if (/[*`#>\\[\]{}]/.test(text)) return false;
    if ((text.match(/[A-Za-z]/g) || []).length > text.length * 0.3) return false;
    return true;
  }

  function renderQuote() {
    const el = document.getElementById('dailyQuote');
    if (!el) return;
    const t = Store.todayStr();
    const cached = Store.data.dailyQuote || {};
    if (cached.date === t && validQuote(cached.text)) { el.textContent = cached.text; return; }
    if (cached.date === t && cached.text) {
      Store.data.dailyQuote = { date: '', text: '' };
      Store.save();
    }

    const all = DEFAULT_QUOTES.concat(Store.data.customQuotes || []);
    if (all.length) {
      let hash = 0;
      for (let i = 0; i < t.length; i++) hash = ((hash << 5) - hash + t.charCodeAt(i)) | 0;
      el.textContent = all[Math.abs(hash) % all.length];
    }
    if (typeof LLM === 'undefined' || !LLM.isConfigured() || quotePendingDate === t || quoteFailedDate === t) return;
    quotePendingDate = t;
    const msgs = Skills.build('dailyQuote', '日期：' + t);
    LLM.chat(msgs, { maxTokens: 48, temperature: 0.9 }).then(function (raw) {
      const text = String(raw || '').replace(/<think[\s\S]*?<\/think>/gi, '')
        .split('\n')[0].replace(/^[\s"'「『]+|[\s"'」』。！!]+$/g, '').trim().slice(0, 30);
      if (!validQuote(text) || Store.todayStr() !== t) {
        quoteFailedDate = t;
        return;
      }
      Store.data.dailyQuote = { date: t, text: text };
      Store.save();
      if (el.isConnected) el.textContent = text;
    }).catch(function () { /* 生成失败时保留内置语录 */ }).then(function () {
      quotePendingDate = '';
    });
  }

  function renderCheckins() {
    const today = todayCheckins();
    const grid = document.getElementById('checkinGrid');
    const keys = desktopCheckinKeys();

    // 按需重建卡片（项变化或尚未生成）
    if (grid) {
      const links = Store.data.biliLinks || {};
      const expect = keys.map(function (k) {
        return 'check-' + k + (links[k] ? '+link' : '');
      }).join('|');
      if (grid.dataset.keys !== expect) {
        grid.dataset.keys = expect;
        grid.innerHTML = keys.map(function (k) {
          const custom = (Store.data.biliLinks || {})[k];
          const tag = custom ? '<span class="checkin-tag">链接</span>' : '';
          return '<div class="checkin-card" data-check="' + UI.escAttr(k) + '" id="check-' + UI.escAttr(k) +
            '" onclick="DesktopPage.checkin(\'' + UI.escAttr(k) + '\')">' +
            '<div class="checkin-icon undone"></div>' +
            '<div class="checkin-info"><div class="checkin-name">' + UI.esc(k) + '</div></div>' +
            tag + '</div>';
        }).join('');
      }
    }

    keys.forEach(function (k) {
      const el = document.getElementById('check-' + k);
      if (!el) return;
      const icon = el.querySelector('.checkin-icon');
      const info = el.querySelector('.checkin-info');
      if (!icon || !info) return;
      const old = info.querySelector('.checkin-time-done');
      if (old) old.remove();

      if (today[k]) {
        icon.className = 'checkin-icon done';
        const t = document.createElement('div');
        t.className = 'checkin-time-done';
        t.textContent = today[k];
        info.appendChild(t);
        el.setAttribute('data-done', 'true');
      } else {
        icon.className = 'checkin-icon undone';
        el.setAttribute('data-done', 'false');
      }
    });
    renderRing();
  }

  function refreshCheckinViews() {
    renderCheckins();
    const modal = document.getElementById('checkinModal');
    if (modal && modal.classList.contains('show')) openAllCheckins();
  }

  function doCheckin(key) {
    const today = todayCheckins();
    if (today[key]) {
      removeCheckin(key);
      refreshCheckinViews();
      UI.toast(key + ' 已取消');
      return;
    }
    const now = new Date();
    setCheckin(key, pad(now.getHours()) + ':' + pad(now.getMinutes()));
    refreshCheckinViews();
    UI.toast(key + ' 打卡成功');

    const link = safeLink((Store.data.biliLinks || {})[key]);
    if (link) {
      setTimeout(function () {
        try { window.open(link, '_blank', 'noopener,noreferrer'); } catch (e) { /* 弹窗被拦截时忽略 */ }
      }, 320);
    }
  }

  function openAllCheckins() {
    const listEl = document.getElementById('modalCheckinList');
    if (!listEl) return;
    const today = todayCheckins();
    listEl.innerHTML = checkinKeys().map(function (k) {
      const done = !!today[k];
      const streak = streakOf(k);
      const custom = (Store.data.biliLinks || {})[k];
      const tag = custom ? '<span class="tag muted">链接</span>' : '';
      return '<div class="modal-checkin-item" onclick="DesktopPage.checkin(\'' + k + '\')">' +
        '<div class="checkin-icon ' + (done ? 'done' : 'undone') + '"></div>' +
        '<div class="checkin-info">' +
        '<div class="checkin-name">' + UI.esc(k) + '</div>' +
        '<div class="text-xs ' + (done ? '' : 'text-muted') + '" style="' + (done ? 'color:var(--ok);font-weight:600' : '') + '">' +
        (done ? UI.esc(today[k]) + ' · 连续 ' + streak + ' 天' : (streak > 0 ? '连续 ' + streak + ' 天，今日未打卡' : '未完成')) +
        '</div></div>' + tag + '</div>';
    }).join('');
    UI.openSheet('checkinModal');
  }

  function closeAllCheckins(e) {
    if (e && e.target !== e.currentTarget) return;
    UI.closeSheet('checkinModal');
    renderCheckins();
  }

  function render() {
    renderClock();
    renderPhase();
    renderCheckins();
    renderTasks();
    renderQuote();
  }

  // ---------- 打卡统计（供设置页调用）----------

  function pad2(n) { return String(n).padStart(2, '0'); }

  /** 渲染本月打卡热力与各项累计，host 为容器元素 */
  function renderCheckinStatsInto(host) {
    if (!host) return;
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayKey = Store.todayStr();

    // 本月热力格
    let cells = '';
    for (let d = 1; d <= daysInMonth; d++) {
      const key = year + '-' + pad2(month + 1) + '-' + pad2(d);
      const rec = (Store.data.checkins || {})[key] || {};
      const cnt = checkinKeys().filter(function (k) { return rec[k]; }).length;
      const level = cnt === 0 ? 0 : (cnt <= 2 ? 1 : (cnt <= 4 ? 2 : 3));
      const isToday = key === todayKey;
      cells += '<div class="heat-cell lv' + level + (isToday ? ' today' : '') +
        '" title="' + key + '：完成 ' + cnt + '/' + checkinKeys().length + ' 项"></div>';
    }

    // 各项目累计与连续天数
    const rows = checkinKeys().map(function (k) {
      const hist = (Store.data.checkinHistory || {})[k] || [];
      const total = hist.length;
      const monthCount = hist.filter(function (x) { return x.slice(0, 7) === year + '-' + pad2(month + 1); }).length;
      const streak = streakOf(k);
      const link = (Store.data.biliLinks || {})[k] || '';
      return '<div class="checkin-stat-row">' +
        '<div class="csr-name">' + UI.esc(k) +
        (link ? '<span class="csr-link" title="' + UI.escAttr(link) + '">↗</span>' : '') + '</div>' +
        '<div class="csr-nums"><span>本月 ' + monthCount + '</span><span>累计 ' + total + '</span>' +
        '<span class="csr-streak">连续 ' + streak + ' 天</span></div>' +
        '<button class="btn btn-ghost btn-xs" onclick="DesktopPage.renameCheckinItem(\'' + UI.escAttr(k) + '\')">改名</button>' +
        '<button class="btn btn-ghost btn-xs" onclick="DesktopPage.editCheckinLink(\'' + UI.escAttr(k) + '\')">设链接</button>' +
        '<button class="btn btn-ghost btn-xs" onclick="DesktopPage.removeCheckinItem(\'' + UI.escAttr(k) + '\')" title="移除该项目">×</button>' +
        '</div>';
    }).join('');

    host.innerHTML =
      '<div class="card-title">本月打卡热力<span class="spacer"></span>' +
      '<span class="tag muted">' + (month + 1) + ' 月</span></div>' +
      '<div class="heat-grid">' + cells + '</div>' +
      '<div class="heat-legend"><span>少</span>' +
      '<div class="heat-cell lv0"></div><div class="heat-cell lv1"></div>' +
      '<div class="heat-cell lv2"></div><div class="heat-cell lv3"></div><span>多</span></div>' +
      '<div class="divider"></div>' +
      '<div class="card-title" style="font-size:13.5px">各项目累计<span class="spacer"></span>' +
      '<button class="btn btn-soft btn-xs" onclick="DesktopPage.addCheckinItem()">+ 新增项目</button></div>' +
      rows;
  }

  function addCheckinItem() {
    UI.prompt('新增打卡项目', '例如：练字、阅读、冥想', '').then(function (v) {
      if (!v) return;
      const keys = checkinKeys();
      if (keys.indexOf(v) >= 0) { UI.toast('该项目已存在'); return; }
      keys.push(v);
      Store.data.checkinItems = keys;
      Store.save();
      UI.toast('已新增打卡项目：' + v);
      renderCheckinStatsInto(document.getElementById('checkinStatsBox'));
      renderCheckins();
    });
  }

  function renameCheckinItem(key) {
    UI.prompt('重命名打卡项目', '新名称', key).then(function (next) {
      const target = String(next || '').trim();
      if (!target || target === key) return;
      const keys = checkinKeys();
      if (keys.indexOf(target) >= 0) { UI.toast('该项目已存在'); return; }

      Store.data.checkinItems = keys.map(function (k) { return k === key ? target : k; });

      Object.keys(Store.data.checkins || {}).forEach(function (date) {
        const day = Store.data.checkins[date] || {};
        if (Object.prototype.hasOwnProperty.call(day, key)) {
          day[target] = day[key];
          delete day[key];
        }
      });

      const hist = Store.data.checkinHistory || {};
      if (hist[key]) {
        hist[target] = (hist[target] || []).concat(hist[key])
          .filter(function (x, i, arr) { return arr.indexOf(x) === i; })
          .sort();
        delete hist[key];
      }

      const links = Store.data.biliLinks || {};
      if (links[key]) {
        links[target] = links[key];
        delete links[key];
      }

      Store.save();
      UI.toast('已重命名为「' + target + '」');
      renderCheckinStatsInto(document.getElementById('checkinStatsBox'));
      renderCheckins();
      if (Router.current() === 'desktop') render();
    });
  }

  function removeCheckinItem(key) {
    UI.confirm('移除打卡项目', '「' + key + '」将从打卡列表移除，历史记录保留。', '移除').then(function (ok) {
      if (!ok) return;
      Store.data.checkinItems = checkinKeys().filter(function (k) { return k !== key; });
      Store.save();
      UI.toast('已移除');
      renderCheckinStatsInto(document.getElementById('checkinStatsBox'));
      renderCheckins();
      if (Router.current() === 'desktop') render();
    });
  }

  function editCheckinLink(key) {
    const cur = (Store.data.biliLinks || {})[key] || '';
    UI.prompt('设置「' + key + '」跳转链接', '留空则不跳转；支持 http/https 或裸域名', cur).then(function (v) {
      if (v === null) return;
      const link = safeLink(v);
      if (v && v.trim() && !link) { UI.toast('链接只支持 http 或 https 地址'); return; }
      if (!Store.data.biliLinks) Store.data.biliLinks = {};
      if (link) Store.data.biliLinks[key] = link;
      else delete Store.data.biliLinks[key];
      Store.save();
      UI.toast(link ? '链接已保存' : '已取消跳转');
      renderCheckinStatsInto(document.getElementById('checkinStatsBox'));
      renderCheckins();
    });
  }

  return {
    render: render,
    tickClock: renderClock,
    toggleTask: toggleDailyTask,
    checkin: doCheckin,
    markCheckinDone: markCheckinDone,
    openAllCheckins: openAllCheckins,
    closeAllCheckins: closeAllCheckins,
    renderCheckinStatsInto: renderCheckinStatsInto,
    editCheckinLink: editCheckinLink,
    addCheckinItem: addCheckinItem,
    renameCheckinItem: renameCheckinItem,
    removeCheckinItem: removeCheckinItem
  };
})();
