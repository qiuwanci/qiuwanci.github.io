/* 阶段计划页：阶段时间线 + 月份任务展开 */

const PlanPage = (() => {

  let viewPhaseIdx = 0;
  let expandedMonth = null;

  function monthStatus(monthKey) {
    const cur = PlanData.monthKeyOf(new Date());
    if (monthKey < cur) return 'past';
    if (monthKey === cur) return 'current';
    return 'future';
  }

  function expandHtml(monthKey) {
    const plan = PlanData.active();
    const m = plan && plan.months ? plan.months[monthKey] : null;
    if (!m) {
      return '<div class="plan-month-expand"><div class="plan-expand-task">本月暂无详细任务</div></div>';
    }
    const list = function (arr) {
      return (arr || []).map(function (t) { return '<div class="plan-expand-task">' + UI.esc(t) + '</div>'; }).join('');
    };
    const bucket = function (b) {
      return '<div class="plan-expand-sub">学业</div>' + list(b.study) +
        '<div class="plan-expand-sub">技能</div>' + list(b.tech) +
        '<div class="plan-expand-sub">习惯</div>' + list(b.habit);
    };
    return '<div class="plan-month-expand">' +
      '<div class="plan-expand-block"><div class="plan-expand-title">工作日（周一至周五）</div>' +
      bucket(m.weekday || {}) + '</div>' +
      '<div class="plan-expand-block"><div class="plan-expand-title">周末（周六至周日）</div>' +
      bucket(m.weekend || {}) + '</div>' +
      '</div>';
  }

  function renderDetail(idx) {
    const host = document.getElementById('planDetail');
    if (!host) return;

    const plan = PlanData.active();
    const phases = PlanData.phaseKeys();
    const ph = phases[idx];

    if (!plan || !ph) {
      host.innerHTML = UI.emptyHtml(
        '尚未设置规划',
        '到「规划」页用 AI 生成、导入文件，或手动新建空白规划，阶段与月度任务会显示在这里。',
        '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 16 14"/>'
      );
      return;
    }

    const keys = PlanData.monthKeys(plan);
    const inPhase = keys.filter(function (k) {
      const m = plan.months[k];
      return !m.phase || m.phase === ph.name || !ph.name;
    });

    const rows = inPhase.map(function (mk) {
      const m = plan.months[mk];
      const st = monthStatus(mk);
      const rowCls = st === 'current' ? 'current' : (st === 'past' ? 'past' : '');
      const goals = (m.goals || []).map(function (g) {
        return '<span class="plan-month-goal-tag">' + UI.esc(g) + '</span>';
      }).join('');
      const exp = expandedMonth === mk ? expandHtml(mk) : '';
      return '<div class="plan-month-row ' + rowCls + '" onclick="PlanPage.toggleMonth(\'' + mk + '\')">' +
        '<span class="plan-month-dot ' + st + '"></span>' +
        '<span class="plan-month-label">' + UI.esc(m.label || mk) + '</span>' +
        '<span class="plan-month-goals">' + (goals || '<span class="text-xs text-muted">无月度目标</span>') + '</span>' +
        '</div>' + exp;
    }).join('');

    host.innerHTML =
      '<div class="plan-detail-header">' +
      '<div><span class="plan-detail-title">' + UI.esc(ph.name) + '</span>' +
      '<span class="plan-detail-date" style="margin-left:8px">' + UI.esc(ph.start || '') + ' 至 ' + UI.esc(ph.end || '') + '</span></div>' +
      '<button class="btn btn-ghost btn-sm" onclick="PlanPage.editPhase()">编辑</button>' +
      '</div>' +
      (ph.desc ? '<div class="plan-detail-desc">' + UI.esc(ph.desc) + '</div>' : '') +
      '<div class="plan-detail-goals">' +
      (ph.goals || []).map(function (g) { return '<span class="plan-detail-goal">' + UI.esc(g) + '</span>'; }).join('') +
      '</div>' +
      '<div class="section-title mt-16" style="font-size:14px">按月展开<span class="sub">点击月份查看每日任务</span></div>' +
      '<div class="plan-month-list">' + (rows || '<div class="text-sm text-muted">该阶段暂无月度安排</div>') + '</div>';
  }

  function renderTimeline() {
    const host = document.getElementById('planTimeline');
    if (!host) return;
    const phases = PlanData.phaseKeys();

    if (!phases.length) {
      host.innerHTML = '';
      return;
    }

    // 高亮跟随当前选中的阶段，已过期阶段按真实日期判定
    const todayIdx = PlanData.phaseIndexOfDate(new Date());
    host.innerHTML = phases.map(function (p, i) {
      let cls = '';
      if (i === viewPhaseIdx) cls = 'active';
      else if (i < todayIdx) cls = 'past';
      const label = String(p.short || p.name || '').replace(/（/g, '<br>（').replace(/\(/g, '<br>(');
      return '<div class="plan-h-node ' + cls + '" onclick="PlanPage.selectPhase(' + i + ')">' +
        '<div class="plan-h-dot">' + (i + 1) + '</div>' +
        '<div class="plan-h-label">' + label + '</div>' +
        '</div>';
    }).join('');
  }

  function editPhase() {
    const editIdx = viewPhaseIdx;
    const ph = PlanData.phaseKeys()[editIdx];
    if (!ph) return;
    const wrap = document.createElement('div');
    wrap.className = 'modal-center';
    wrap.id = 'phaseEditModal';
    wrap.innerHTML =
      '<div class="modal-dialog" style="max-width:560px">' +
      '<div class="guide-title">编辑阶段</div>' +
      '<div class="guide-sub">名称修改会同步该阶段下的月份归属</div>' +
      '<div class="field mt-12"><label>阶段名称</label>' +
      '<input class="input" id="phaseEditName" value="' + UI.escAttr(ph.name || '') + '"></div>' +
      '<div class="row form-row" style="gap:10px">' +
      '<div class="field grow"><label>开始日期</label><input class="input" type="date" id="phaseEditStart" value="' + UI.escAttr(ph.start || '') + '"></div>' +
      '<div class="field grow"><label>结束日期</label><input class="input" type="date" id="phaseEditEnd" value="' + UI.escAttr(ph.end || '') + '"></div>' +
      '</div>' +
      '<div class="field"><label>阶段说明</label>' +
      '<textarea class="textarea" id="phaseEditDesc" style="min-height:70px">' + UI.esc(ph.desc || '') + '</textarea></div>' +
      '<div class="field"><label>阶段目标（每行一条）</label>' +
      '<textarea class="textarea" id="phaseEditGoals" style="min-height:110px">' + UI.esc((ph.goals || []).join('\n')) + '</textarea></div>' +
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
      const nameEl = document.getElementById('phaseEditName');
      const descEl = document.getElementById('phaseEditDesc');
      const goalsEl = document.getElementById('phaseEditGoals');
      const startEl = document.getElementById('phaseEditStart');
      const endEl = document.getElementById('phaseEditEnd');
      const goals = goalsEl ? goalsEl.value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean) : [];
      const ok = PlanData.writePhase(editIdx, {
        name: nameEl ? nameEl.value : '',
        desc: descEl ? descEl.value : '',
        goals: goals,
        start: startEl ? startEl.value : '',
        end: endEl ? endEl.value : ''
      });
      if (!ok) { UI.toast('阶段名称重复，或结束日期早于开始日期'); return; }
      close();
      viewPhaseIdx = editIdx;
      renderTimeline();
      renderDetail(editIdx);
      UI.toast('阶段已更新');
    });
  }

  function selectPhase(idx) {
    viewPhaseIdx = idx;
    expandedMonth = null;
    renderTimeline();
    renderDetail(idx);
  }

  function toggleMonth(mk) {
    expandedMonth = (expandedMonth === mk) ? null : mk;
    renderDetail(viewPhaseIdx);
  }

  function render() {
    const plan = PlanData.active();
    const bar = document.getElementById('planCurrentBar');
    if (bar) {
      if (plan) {
        const phases = PlanData.phaseKeys();
        const srcMap = { ai: 'AI 生成', import: '导入', manual: '手动创建' };
        bar.innerHTML = '<div class="grow"><div class="name">' + UI.esc(plan.title) + '</div>' +
          '<div class="meta">' + phases.length + ' 个阶段 · ' + PlanData.monthKeys(plan).length +
          ' 个月 · 来源：' + UI.esc(srcMap[plan.source] || plan.source || '未知') + '</div></div>' +
          '<button class="btn btn-soft btn-sm" onclick="Router.go(\'planner\')">管理规划</button>';
        bar.classList.remove('hidden');
      } else {
        bar.classList.add('hidden');
      }
    }

    const autoIdx = PlanData.phaseIndexOfDate(new Date());
    viewPhaseIdx = Math.max(0, Math.min(autoIdx, Math.max(0, PlanData.phaseKeys().length - 1)));
    expandedMonth = null;
    renderTimeline();
    renderDetail(viewPhaseIdx);
  }

  return {
    render: render,
    selectPhase: selectPhase,
    editPhase: editPhase,
    toggleMonth: toggleMonth
  };
})();
