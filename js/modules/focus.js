/* 专注模块：全屏计时、离开页面自动中断、分科目统计
 * 中断策略：页面进入后台（切出本应用）即判定为放弃，立即停止计时并记录 */

const FocusPage = (() => {

  const PALETTE = ['#4864C2', '#E85972', '#34B960', '#E8A33D', '#9B6BDB', '#2FA8B8', '#7A8699', '#D4537E', '#639922'];

  const DEFAULT_SUBJECTS = ['学习', '阅读', '刷题', '背诵', '写作', '其他'];
  const PRESET_MINUTES = [15, 25, 45, 60, 90];

  let subjects = null;
  let selectedSubject = '';
  let selectedMinutes = null;
  let statsRange = 'day';

  // 运行时状态
  let timer = null;
  let running = false;
  let paused = false;
  let startAt = 0;
  let targetSec = 0;
  let remainSec = 0;
  let elapsedBeforePause = 0;
  let freeMode = false;   // 不限时长：正计时，无目标值

  function loadSubjects() {
    if (subjects) return subjects;
    const saved = Store.data.settings.focusSubjects;
    subjects = Array.isArray(saved) && saved.length ? saved.slice() : DEFAULT_SUBJECTS.slice();
    return subjects;
  }

  function saveSubjects() {
    Store.data.settings.focusSubjects = subjects.slice();
    Store.save();
  }

  // ---------- 计时 ----------

  function start() {
    if (running) return;
    if (!selectedSubject) { UI.toast('请先选择科目'); return; }
    if (!selectedMinutes) { UI.toast('请先选择时长'); return; }

    freeMode = selectedMinutes === 'free';
    targetSec = freeMode ? 0 : selectedMinutes * 60;
    remainSec = targetSec;
    elapsedBeforePause = 0;
    paused = false;
    running = true;
    startAt = Date.now();

    const overlay = document.getElementById('focusOverlay');
    if (overlay) overlay.classList.add('show');

    const subEl = document.getElementById('focusSubject');
    if (subEl) subEl.textContent = selectedSubject;
    const tgtEl = document.getElementById('focusTarget');
    if (tgtEl) tgtEl.textContent = freeMode ? '不限时长 · 正计时' : '目标 ' + selectedMinutes + ' 分钟';

    const pauseBtn = document.getElementById('focusPauseBtn');
    if (pauseBtn) pauseBtn.textContent = '暂停';

    // 今日累计，提供进入专注时的心理锚点
    const todayMin = (Store.data.focus.sessions || [])
      .filter(function (s) { return s.date === Store.todayStr() && s.completed; })
      .reduce(function (a, s) { return a + s.minutes; }, 0);
    const todayEl = document.getElementById('focusToday');
    if (todayEl) todayEl.textContent = todayMin > 0 ? '今日已专注 ' + UI.fmtMin(todayMin) : '今天还没有完成过专注';

    tick();
    timer = setInterval(tick, 1000);
  }

  function tick() {
    if (!running) return;

    if (freeMode) {
      // 不限时长：0 分 0 秒起正向累计
      const elapsed = paused ? elapsedBeforePause : elapsedBeforePause + Math.floor((Date.now() - startAt) / 1000);
      const timeEl = document.getElementById('focusTime');
      if (timeEl) timeEl.textContent = UI.fmtClock(elapsed);
      const ring = document.getElementById('focusRingFill');
      if (ring) ring.setAttribute('stroke-dasharray', '0 628.3');
      const pctEl = document.getElementById('focusPct');
      if (pctEl) pctEl.textContent = '∞';
      return;
    }

    let left;
    if (paused) {
      left = remainSec;
    } else {
      const passed = elapsedBeforePause + Math.floor((Date.now() - startAt) / 1000);
      left = targetSec - passed;
      remainSec = left;
    }

    const timeEl = document.getElementById('focusTime');
    if (timeEl) timeEl.textContent = UI.fmtClock(left);

    const ratio = targetSec > 0 ? Math.max(0, left) / targetSec : 0;
    const ring = document.getElementById('focusRingFill');
    if (ring) {
      const c = 2 * Math.PI * 100;
      ring.setAttribute('stroke-dasharray', (c * (1 - ratio)) + ' ' + c);
    }

    const pctEl = document.getElementById('focusPct');
    if (pctEl) pctEl.textContent = Math.round((1 - ratio) * 100) + '%';

    if (left <= 0 && !paused) finish();
  }

  function pauseToggle() {
    if (!running) return;
    if (!paused) {
      paused = true;
      elapsedBeforePause += Math.floor((Date.now() - startAt) / 1000);
      const btn = document.getElementById('focusPauseBtn');
      if (btn) btn.textContent = '继续';
      const mode = document.getElementById('focusMode');
      if (mode) mode.textContent = '已暂停';
      const overlay = document.getElementById('focusOverlay');
      if (overlay) overlay.classList.add('paused');
    } else {
      paused = false;
      startAt = Date.now();
      const btn = document.getElementById('focusPauseBtn');
      if (btn) btn.textContent = '暂停';
      const mode = document.getElementById('focusMode');
      if (mode) mode.textContent = '专注中';
      const overlay = document.getElementById('focusOverlay');
      if (overlay) overlay.classList.remove('paused');
    }
  }

  function recordSession(seconds, completed, reason) {
    const mins = Math.round(seconds / 60);
    if (mins < 1 && !completed) {
      // 少于 1 分钟的中断不计入统计，避免噪声
      return;
    }
    Store.data.focus.sessions.push({
      id: Store.uid('fs'),
      date: Store.todayStr(),
      subject: selectedSubject,
      minutes: mins,
      completed: !!completed,
      reason: reason || '',
      at: Date.now()
    });
    Store.save();
  }

  /** 完成的专注自动同步到首页打卡项 */
  function syncFocusCheckin() {
    if (typeof DesktopPage === 'undefined' || !DesktopPage.markCheckinDone) return;
    DesktopPage.markCheckinDone('专注学习');
  }

  function finish() {
    const spent = Math.floor((Date.now() - startAt) / 1000) + elapsedBeforePause;
    stopTimer();
    recordSession(targetSec, true, '');
    syncFocusCheckin();
    closeOverlay();
    UI.toast('专注完成：' + UI.fmtMin(targetSec / 60));
    render();
  }

  function abandon(reason) {
    if (!running) return;
    const spent = paused
      ? elapsedBeforePause
      : elapsedBeforePause + Math.floor((Date.now() - startAt) / 1000);
    const recorded = freeMode ? spent : Math.min(spent, targetSec);
    stopTimer();
    recordSession(recorded, false, reason || '手动结束');
    closeOverlay();
    render();
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
    running = false;
    paused = false;
  }

  function closeOverlay() {
    const overlay = document.getElementById('focusOverlay');
    if (overlay) overlay.classList.remove('show');
    if (overlay) overlay.classList.remove('paused');
    const mode = document.getElementById('focusMode');
    if (mode) mode.textContent = '专注中';
    const pauseBtn = document.getElementById('focusPauseBtn');
    if (pauseBtn) pauseBtn.textContent = '暂停';
    const pctEl = document.getElementById('focusPct');
    if (pctEl) pctEl.textContent = '0%';
    const timeEl = document.getElementById('focusTime');
    if (timeEl) timeEl.textContent = '00:00';
    freeMode = false;
  }

  // 结束按钮：直接结束并退出，不再二次确认，避免被全屏层遮挡
  function endManually() {
    if (!running) { closeOverlay(); return; }
    const spent = paused
      ? elapsedBeforePause
      : elapsedBeforePause + Math.floor((Date.now() - startAt) / 1000);

    // 不限时长模式：手动结束即为正常完成
    if (freeMode) {
      stopTimer();
      if (spent >= 60) {
        recordSession(spent, true, '不限时长');
        syncFocusCheckin();
      }
      closeOverlay();
      render();
      UI.toast(spent >= 60 ? '已结束，本次专注 ' + UI.fmtMin(spent / 60) : '本次专注不足 1 分钟，未计入统计');
      return;
    }

    abandon('手动结束');
    UI.toast(spent >= 60 ? '已结束，本次专注 ' + UI.fmtMin(spent / 60) : '已结束');
  }

  // 切出应用即中断
  function bindVisibility() {
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && running && !paused) {
        abandon('离开应用');
        UI.toast('已离开应用，专注中断');
      }
    });
    window.addEventListener('pagehide', function () {
      if (running && !paused) abandon('离开应用');
    });
  }

  // ---------- 统计 ----------

  function rangeStart(range) {
    const now = new Date();
    if (range === 'day') return Store.todayStr();
    if (range === 'week') {
      const d = new Date(now);
      const dow = d.getDay();
      d.setDate(d.getDate() - (dow === 0 ? 6 : dow - 1));
      return Store.todayStr(d);
    }
    if (range === 'month') {
      const d = new Date(now.getFullYear(), now.getMonth(), 1);
      return Store.todayStr(d);
    }
    return '1970-01-01';
  }

  function sessionsInRange(range) {
    const start = rangeStart(range);
    return (Store.data.focus.sessions || []).filter(function (s) { return s.date >= start; });
  }

  function aggregate(list) {
    const map = {};
    list.forEach(function (s) {
      if (!s.completed) return; // 时长分布只统计完成的专注
      map[s.subject] = (map[s.subject] || 0) + s.minutes;
    });
    const arr = Object.keys(map).map(function (k) { return { name: k, value: map[k] }; });
    arr.sort(function (a, b) { return b.value - a.value; });
    arr.forEach(function (item, i) { item.color = PALETTE[i % PALETTE.length]; });
    return arr;
  }

  function pieSvg(items, total) {
    if (!items.length || total <= 0) {
      return '<div class="pie-wrap"><svg viewBox="0 0 190 190"><circle cx="95" cy="95" r="80" fill="#EDEFF7"/></svg>' +
        '<div class="pie-center"><div class="pt">暂无数据</div></div></div>';
    }

    const cx = 95, cy = 95, r = 80;
    let angle = -Math.PI / 2;
    const paths = items.map(function (item) {
      const frac = item.value / total;
      const sweep = frac * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + sweep);
      const y2 = cy + r * Math.sin(angle + sweep);
      const large = sweep > Math.PI ? 1 : 0;

      let d;
      if (items.length === 1) {
        d = 'M ' + cx + ' ' + (cy - r) + ' A ' + r + ' ' + r + ' 0 1 1 ' + (cx - 0.01) + ' ' + (cy - r) + ' Z';
      } else {
        d = 'M ' + cx + ' ' + cy + ' L ' + x1.toFixed(2) + ' ' + y1.toFixed(2) +
          ' A ' + r + ' ' + r + ' 0 ' + large + ' 1 ' + x2.toFixed(2) + ' ' + y2.toFixed(2) + ' Z';
      }
      angle += sweep;
      return '<path d="' + d + '" fill="' + item.color + '"/>';
    }).join('');

    return '<div class="pie-wrap"><svg viewBox="0 0 190 190">' + paths +
      '<circle cx="' + cx + '" cy="' + cy + '" r="42" fill="#FFFFFF"/></svg>' +
      '<div class="pie-center"><div class="pt">总计</div><div class="pv">' + UI.fmtMin(total) + '</div></div></div>';
  }

  function renderStats() {
    const host = document.getElementById('focusStats');
    if (!host) return;

    const all = Store.data.focus.sessions || [];
    const today = Store.todayStr();
    const todayList = all.filter(function (s) { return s.date === today; });

    const sumMin = function (list) {
      return list.reduce(function (a, s) { return a + (s.completed ? s.minutes : 0); }, 0);
    };

    const totalMin = sumMin(all);
    const totalCount = all.filter(function (s) { return s.completed; }).length;
    const daySet = {};
    all.forEach(function (s) { if (s.completed) daySet[s.date] = 1; });
    const activeDays = Object.keys(daySet).length || 1;
    const avgMin = Math.round(totalMin / activeDays);

    const todayMin = sumMin(todayList);
    const todayCount = todayList.filter(function (s) { return s.completed; }).length;
    const todayQuit = todayList.filter(function (s) { return !s.completed; }).length;

    const list = sessionsInRange(statsRange);
    const items = aggregate(list);
    const rangeTotal = items.reduce(function (a, b) { return a + b.value; }, 0);

    const rangeLabel = { day: '今日', week: '本周', month: '本月', all: '全部' };

    host.innerHTML =
      '<div class="card">' +
      '<div class="card-title">累计专注<span class="spacer"></span><span class="tag muted">' + activeDays + ' 天有记录</span></div>' +
      '<div class="stat-row">' +
      '<div class="stat-item"><div class="label">次数</div><div class="value">' + totalCount + '</div></div>' +
      '<div class="stat-item"><div class="label">时长</div><div class="value">' + Math.round(totalMin / 60 * 10) / 10 + '<small>小时</small></div></div>' +
      '<div class="stat-item"><div class="label">日均时长</div><div class="value">' + avgMin + '<small>分</small></div></div>' +
      '</div></div>' +

      '<div class="card">' +
      '<div class="card-title">今日专注</div>' +
      '<div class="stat-row">' +
      '<div class="stat-item"><div class="label">次数</div><div class="value">' + todayCount + '</div></div>' +
      '<div class="stat-item"><div class="label">时长</div><div class="value">' + compactDuration(todayMin) + '</div></div>' +
      '<div class="stat-item"><div class="label">放弃次数</div><div class="value" style="color:' + (todayQuit ? 'var(--danger)' : 'var(--ink-900)') + '">' + todayQuit + '</div></div>' +
      '</div></div>' +

      '<div class="card">' +
      '<div class="card-title">专注时长分布<span class="spacer"></span>' +
      '<div class="segmented">' +
      ['day', 'week', 'month', 'all'].map(function (r) {
        return '<button class="' + (statsRange === r ? 'active' : '') + '" onclick="FocusPage.setRange(\'' + r + '\')">' +
          (r === 'day' ? '日' : r === 'week' ? '周' : r === 'month' ? '月' : '全部') + '</button>';
      }).join('') +
      '</div></div>' +
      '<div class="text-xs text-muted" style="margin-bottom:10px">' + rangeLabel[statsRange] + '已完成专注的科目分布</div>' +
      pieSvg(items, rangeTotal) +
      '<div class="legend-list">' +
      (items.length ? items.map(function (it) {
        const pct = rangeTotal > 0 ? (it.value / rangeTotal * 100) : 0;
        return '<div class="legend-row">' +
          '<span class="legend-dot" style="background:' + it.color + '"></span>' +
          '<span class="legend-name">' + UI.esc(it.name) + '</span>' +
          '<span class="legend-val">' + UI.fmtMin(it.value) + '</span>' +
          '<span class="legend-pct">' + pct.toFixed(1) + '%</span>' +
          '</div>';
      }).join('') : '<div class="text-sm text-muted">当前范围内没有完成的专注记录</div>') +
      '</div></div>' +

      '<div class="card">' +
      '<div class="card-title">近期记录<span class="spacer"></span>' +
      '<button class="btn btn-ghost btn-xs" onclick="FocusPage.clearRecords()">清空</button></div>' +
      recentHtml(all) +
      '</div>';
  }

  /** 时长紧凑格式，避免统计格内换行 */
  function compactDuration(minutes) {
    const m = Math.max(0, Math.round(minutes || 0));
    if (m >= 60) {
      const h = m / 60;
      return (Math.round(h * 10) / 10) + '<small>小时</small>';
    }
    return m + '<small>分</small>';
  }

  function recentHtml(all) {
    const recent = all.slice(-8).reverse();
    if (!recent.length) return '<div class="text-sm text-muted">还没有专注记录</div>';
    return recent.map(function (s) {
      const st = s.completed
        ? '<span class="tag ok">完成</span>'
        : '<span class="tag danger">中断</span>';
      return '<div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--page-bg)">' +
        '<div class="row grow">' + st +
        '<span style="font-size:13.5px;color:var(--text-main)">' + UI.esc(s.subject) + '</span>' +
        '<span class="text-xs text-muted">' + UI.esc(s.date) + (s.reason ? ' · ' + UI.esc(s.reason) : '') + '</span>' +
        '</div>' +
        '<span style="font-size:13px;font-weight:600;color:var(--text-body)">' + UI.fmtMin(s.minutes) + '</span>' +
        (s.id ? '<span class="doc-action" onclick="FocusPage.removeSession(\'' + s.id + '\')">删除</span>' : '') +
        '</div>';
    }).join('');
  }

  function setRange(r) {
    statsRange = r;
    renderStats();
  }

  function removeSession(id) {
    UI.confirm('删除专注记录', '该条记录会从统计与历史中移除，不影响其他记录。', '删除').then(function (ok) {
      if (!ok) return;
      Store.data.focus.sessions = (Store.data.focus.sessions || []).filter(function (s) { return s.id !== id; });
      Store.save();
      render();
      UI.toast('已删除该条记录');
    });
  }

  function clearRecords() {
    UI.confirm('清空专注记录', '所有专注历史将被删除，统计归零。此操作不可恢复。', '清空').then(function (ok) {
      if (!ok) return;
      Store.data.focus.sessions = [];
      Store.save();
      render();
      UI.toast('已清空');
    });
  }

  // ---------- 渲染 ----------

  function renderPicker() {
    const subHost = document.getElementById('subjectPicker');
    if (subHost) {
      subHost.innerHTML = loadSubjects().map(function (s) {
        return '<button class="subject-chip' + (s === selectedSubject ? ' active' : '') +
          '" onclick="FocusPage.pickSubject(\'' + UI.escAttr(s) + '\')">' + UI.esc(s) + '</button>';
      }).join('') +
        '<button class="subject-chip" onclick="FocusPage.addSubject()">+ 科目</button>' +
        '<button class="subject-chip" onclick="FocusPage.manageSubjects()">管理</button>';
    }

    const durHost = document.getElementById('durationPicker');
    if (durHost) {
      durHost.innerHTML = PRESET_MINUTES.map(function (m) {
        return '<button class="dur-chip' + (m === selectedMinutes ? ' active' : '') +
          '" onclick="FocusPage.pickMinutes(' + m + ')">' + m + ' 分钟</button>';
      }).join('') +
        '<button class="dur-chip' + (selectedMinutes === 'free' ? ' active' : '') +
        '" onclick="FocusPage.pickMinutes(\'free\')">不限时长</button>';
    }
  }

  function pickSubject(s) {
    selectedSubject = s;
    renderPicker();
  }

  function pickMinutes(m) {
    selectedMinutes = m;
    renderPicker();
  }

  function addSubject() {
    UI.prompt('新增科目', '科目名称', '').then(function (v) {
      if (!v) return;
      if (subjects.indexOf(v) >= 0) { UI.toast('科目已存在'); return; }
      subjects.push(v);
      saveSubjects();
      selectedSubject = v;
      renderPicker();
      UI.toast('已添加科目：' + v);
    });
  }

  function subjectRowsHtml() {
    return subjects.map(function (s) {
      return '<div class="rt-row"><span class="rt-name">' + UI.esc(s) + '</span>' +
        '<span class="doc-action" onclick="FocusPage.removeSubject(\'' + UI.escAttr(s) + '\')">移除</span></div>';
    }).join('');
  }

  function manageSubjects() {
    loadSubjects();
    const wrap = document.createElement('div');
    wrap.className = 'modal-center';
    wrap.id = 'subjectManageModal';
    wrap.innerHTML =
      '<div class="modal-dialog" style="max-width:420px">' +
      '<div class="guide-title">管理科目</div>' +
      '<div class="guide-sub">删除科目不影响已记录的历史时长</div>' +
      '<div class="rt-list mt-12" id="subjectManageList">' + subjectRowsHtml() + '</div>' +
      '<div class="modal-actions"><button class="btn btn-primary" data-act="close">完成</button></div>' +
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

  function removeSubject(name) {
    loadSubjects();
    if (subjects.length <= 1) { UI.toast('至少保留一个科目'); return; }
    subjects = subjects.filter(function (s) { return s !== name; });
    if (selectedSubject === name) selectedSubject = '';
    saveSubjects();
    renderPicker();
    const host = document.getElementById('subjectManageList');
    if (host) host.innerHTML = subjectRowsHtml();
    UI.toast('已移除科目：' + name);
  }

  function render() {
    loadSubjects();
    renderPicker();
    renderStats();
  }

  function init() {
    bindVisibility();
  }

  return {
    init: init,
    render: render,
    start: start,
    pauseToggle: pauseToggle,
    endManually: endManually,
    pickSubject: pickSubject,
    pickMinutes: pickMinutes,
    addSubject: addSubject,
    manageSubjects: manageSubjects,
    removeSubject: removeSubject,
    setRange: setRange,
    removeSession: removeSession,
    clearRecords: clearRecords
  };
})();
