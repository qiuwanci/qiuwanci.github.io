/* 周计划页：按周浏览每日任务 */

const SchedulePage = (() => {

  let weekOffset = 0;
  let selectedIdx = -1;
  let activeMonthKey = '';
  let activeDate = null;
  let activeDayType = 'weekday';

  function weekDates(offset) {
    const now = new Date();
    const monday = new Date(now);
    const dow = now.getDay();
    monday.setDate(now.getDate() - (dow === 0 ? 6 : dow - 1) + offset * 7);

    const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const arr = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      arr.push({
        date: d,
        dayName: names[d.getDay()],
        isToday: Store.todayStr(d) === Store.todayStr()
      });
    }
    return arr;
  }

  function blockHtml(title, cls, tasks) {
    if (!tasks || !tasks.length) return '';
    return '<div class="schedule-block">' +
      '<div class="schedule-block-title"><span class="schedule-block-dot ' + cls + '"></span>' + UI.esc(title) + '</div>' +
      tasks.map(function (t) { return '<div class="schedule-task-row"><span>' + UI.esc(t) + '</span></div>'; }).join('') +
      '</div>';
  }

  function showDay(days, idx) {
    const d = days[idx];
    if (!d) return;
    activeMonthKey = PlanData.monthKeyOf(d.date);
    activeDate = d.date;
    activeDayType = PlanData.isWeekend(d.date) ? 'weekend' : 'weekday';
    const plan = PlanData.dailyFor(d.date);
    const host = document.getElementById('scheduleTasks');
    if (!host) return;

    let html = '';
    html += blockHtml('学业', 'study', plan.study);
    html += blockHtml('技能', 'tech', plan.tech);
    html += blockHtml('习惯', 'habit', plan.habit);

    const goals = plan.monthGoals || [];
    html = '<div class="month-goal-strip">' +
      '<div class="month-goal-head">' +
      '<div class="month-goal-label">' + UI.esc(plan.monthLabel || '本月') + '目标</div>' +
      '<button class="month-goal-edit" onclick="SchedulePage.editGoals()">编辑</button>' +
      '</div><div class="month-goal-list">' +
      (goals.length
        ? goals.map(function (g) { return '<span class="month-goal-chip">' + UI.esc(g) + '</span>'; }).join('')
        : '<span class="text-xs text-muted">未设置月度目标</span>') +
      '</div></div>' + html;

    if (!html) {
      html = UI.emptyHtml('本日无任务安排', '可到「规划」生成或导入一份规划，任务会自动分配到每周。', '<rect x="3" y="4" width="18" height="18" rx="3"/><line x1="3" y1="10" x2="21" y2="10"/>');
    }

    const head = '<div class="card" style="margin-bottom:12px;padding:13px 15px">' +
      '<div class="row-between">' +
      '<div><div style="font-size:14px;font-weight:700;color:var(--brand-deep)">' +
      UI.esc((d.date.getMonth() + 1) + '月' + d.date.getDate() + '日 ' + d.dayName) +
      '</div><div class="text-xs text-muted mt-8">' +
      UI.esc(plan.monthLabel || '') + (plan.phaseName ? ' · ' + UI.esc(plan.phaseName) : '') +
      (plan.isWeekend ? ' · 周末' : '') +
      '</div></div>' +
      '<div class="row" style="gap:8px">' +
      '<button class="btn btn-ghost btn-sm" onclick="SchedulePage.editDayTasks()">编辑任务</button>' +
      '<span class="tag">' + (PlanData.isWeekend(d.date) ? '周末安排' : '工作日安排') + '</span>' +
      '</div></div></div>';

    host.innerHTML = head + html;
  }

  function selectDay(idx) {
    selectedIdx = idx;
    const tabs = document.querySelectorAll('#scheduleDays .schedule-day-tab');
    tabs.forEach(function (el, i) { el.classList.toggle('active', i === idx); });
    showDay(weekDates(weekOffset), idx);
  }

  function editGoals() {
    if (!activeMonthKey) return;
    const idx = selectedIdx;
    const plan = PlanData.active();
    const m = (plan && plan.months && plan.months[activeMonthKey]) || {};
    const goals = m.goals || [];
    UI.promptText('编辑月度目标', '每行一条，留空表示清除', goals.join('\n')).then(function (text) {
      if (text === null) return;
      const list = String(text).split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (!PlanData.writeMonthGoals(activeMonthKey, list)) return;
      selectDay(idx >= 0 ? idx : 0);
      UI.toast('月度目标已更新');
    });
  }

  function editDayTasks() {
    if (!activeDate) return;
    const idx = selectedIdx;
    const plan = PlanData.dailyFor(activeDate);
    const label = (activeDate.getMonth() + 1) + '月' + activeDate.getDate() + '日';
    const wrap = document.createElement('div');
    wrap.className = 'modal-center';
    wrap.id = 'dayEditModal';
    wrap.innerHTML =
      '<div class="modal-dialog" style="max-width:560px">' +
      '<div class="guide-title">编辑' + UI.esc(label) + '任务</div>' +
      '<div class="guide-sub">修改将应用到本月所有' + (activeDayType === 'weekend' ? '周末' : '工作日') + '，每行一条</div>' +
      '<div class="field mt-12"><label>学业</label>' +
      '<textarea class="textarea" id="editDayStudy" style="min-height:96px">' + UI.esc((plan.study || []).join('\n')) + '</textarea></div>' +
      '<div class="field"><label>技能</label>' +
      '<textarea class="textarea" id="editDayTech" style="min-height:96px">' + UI.esc((plan.tech || []).join('\n')) + '</textarea></div>' +
      '<div class="field"><label>习惯</label>' +
      '<textarea class="textarea" id="editDayHabit" style="min-height:80px">' + UI.esc((plan.habit || []).join('\n')) + '</textarea></div>' +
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

    function parseLines(id) {
      const el = document.getElementById(id);
      return el ? el.value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean) : [];
    }

    wrap.addEventListener('click', function (e) {
      const act = e.target.getAttribute && e.target.getAttribute('data-act');
      if (act === 'cancel' || e.target === wrap) { close(); return; }
      if (act !== 'save') return;
      const tasks = {
        study: parseLines('editDayStudy'),
        tech: parseLines('editDayTech'),
        habit: parseLines('editDayHabit')
      };
      if (!PlanData.writeDayTasks(activeMonthKey, activeDayType, tasks)) return;
      close();
      selectDay(idx >= 0 ? idx : 0);
      UI.toast('任务已更新');
    });
  }

  function shiftWeek(dir) {
    weekOffset += dir;
    render();
  }

  function render() {
    const days = weekDates(weekOffset);
    const title = document.getElementById('weekTitle');
    if (title) {
      const a = days[0].date;
      const b = days[6].date;
      title.textContent = (a.getMonth() + 1) + '月' + a.getDate() + '日 — ' + (b.getMonth() + 1) + '月' + b.getDate() + '日';
    }

    const host = document.getElementById('scheduleDays');
    if (host) {
      host.innerHTML = days.map(function (d, i) {
        return '<div class="schedule-day-tab' + (d.isToday ? ' active' : '') + '" onclick="SchedulePage.selectDay(' + i + ')">' +
          '<div class="schedule-day-name">' + d.dayName + '</div>' +
          '<div class="schedule-day-num">' + d.date.getDate() + '</div>' +
          '</div>';
      }).join('');
    }

    const todayIdx = days.findIndex(function (d) { return d.isToday; });
    const idx = (weekOffset === 0 && todayIdx >= 0) ? todayIdx : (selectedIdx >= 0 && selectedIdx < 7 ? selectedIdx : 0);

    const tabs = document.querySelectorAll('#scheduleDays .schedule-day-tab');
    tabs.forEach(function (el, i) { el.classList.toggle('active', i === idx); });

    showDay(days, idx);
    selectedIdx = idx;
  }

  return {
    render: render,
    selectDay: selectDay,
    editGoals: editGoals,
    editDayTasks: editDayTasks,
    shiftWeek: shiftWeek
  };
})();
