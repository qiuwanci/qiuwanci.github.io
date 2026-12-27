/* 规划数据访问层
 * 所有页面统一从这里读取当前生效的规划，AI 写入也走这里，保证规划可整体替换 */

const PlanData = (() => {

  function active() {
    return Store.activePlan();
  }

  function monthKeyOf(date) {
    const d = date ? new Date(date) : new Date();
    return d.getFullYear() + '.' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function isWeekend(date) {
    const dow = new Date(date).getDay();
    return dow === 0 || dow === 6;
  }

  /** 规划真正生效的第一天：取创建日与首个阶段开始日中较晚者 */
  function effectiveStart(plan) {
    const p = plan || active();
    if (!p) return '';
    const created = String(p.createdAt || '').slice(0, 10);
    const phases = Array.isArray(p.phases) ? p.phases : [];
    const first = phases.length ? String(phases[0].start || '').slice(0, 10) : '';
    if (!created) return first;
    if (!first) return created;
    return created > first ? created : first;
  }


  /**
   * 取某日任务
   * @returns {{study:[], tech:[], habit:[], monthLabel:string, phaseName:string}}
   */
  function dailyFor(date) {
    const plan = active();
    const empty = { study: [], tech: [], habit: [], monthLabel: '', phaseName: '' };
    if (!plan || !plan.months) return empty;

    const mk = monthKeyOf(date);
    const firstDay = effectiveStart(plan);
    if (firstDay && Store.todayStr(date) < firstDay) return empty;
    const m = plan.months[mk];
    if (!m) return empty;

    const bucket = isWeekend(date) ? (m.weekend || {}) : (m.weekday || {});
    return {
      study: bucket.study || [],
      tech: bucket.tech || [],
      habit: bucket.habit || [],
      monthLabel: m.label || mk,
      phaseName: m.phase || '',
      monthGoals: m.goals || []
    };
  }

  function monthKeys(plan) {
    const p = plan || active();
    if (!p || !p.months) return [];
    return Object.keys(p.months).sort();
  }

  function phaseKeys(plan) {
    const p = plan || active();
    return (p && Array.isArray(p.phases)) ? p.phases : [];
  }

  function phaseForDate(date) {
    const d = Store.todayStr(date);
    const list = phaseKeys();
    for (let i = 0; i < list.length; i++) {
      const ph = list[i];
      if (ph.start && ph.end && d >= ph.start && d <= ph.end) return ph;
    }
    return list[0] || null;
  }

  function phaseIndexOfDate(date) {
    const d = Store.todayStr(date);
    const list = phaseKeys();
    for (let i = 0; i < list.length; i++) {
      if (list[i].start && list[i].end && d >= list[i].start && d <= list[i].end) return i;
    }
    return 0;
  }

  /** 整体进度：按阶段区间在时间轴上的位置加权 */
  function overallProgress() {
    const list = phaseKeys();
    if (!list.length) return { pct: 0, label: '未设置规划', phaseName: '' };

    const now = new Date();
    const today = Store.todayStr();
    const rawStart = String((list[0] && list[0].start) || '2020-01-01').slice(0, 10);
    const createdAt = String((active() && active().createdAt) || today).slice(0, 10);
    const firstDay = createdAt > rawStart ? createdAt : rawStart;
    const firstStart = new Date(firstDay + 'T00:00:00');
    const lastEnd = new Date((list[list.length - 1].end || '2030-12-31') + 'T00:00:00');
    const totalSpan = lastEnd - firstStart;

    if (today < firstDay) return { pct: 0, label: '规划尚未开始', phaseName: list[0].name };

    let idx = -1;
    for (let i = 0; i < list.length; i++) {
      if (today >= list[i].start && today <= list[i].end) { idx = i; break; }
    }

    if (idx < 0) {
      return { pct: 100, label: '规划已结束', phaseName: list[list.length - 1].name };
    }

    const ph = list[idx];
    const rawSpanStart = new Date((ph.start || firstDay) + 'T00:00:00');
    const spanStart = rawSpanStart > firstStart ? rawSpanStart : firstStart;
    const spanEnd = new Date((ph.end || '2030-12-31') + 'T00:00:00');
    const inPhase = spanEnd > spanStart ? Math.max(0, Math.min(1, (now - spanStart) / (spanEnd - spanStart))) : 1;

    const pctStart = totalSpan > 0 ? (spanStart - firstStart) / totalSpan : 0;
    const pctEnd = totalSpan > 0 ? (spanEnd - firstStart) / totalSpan : 1;
    const pct = Math.round((pctStart + inPhase * (pctEnd - pctStart)) * 100);

    const monthNames = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
    return {
      pct: Math.max(0, Math.min(100, pct)),
      label: ph.name + ' · ' + monthNames[now.getMonth()] + ' ' + now.getFullYear(),
      phaseName: ph.name
    };
  }

  /** 写入某一日的任务（AI 调整规划的入口） */
  function writeDailyTasks(monthKey, dayType, category, tasks) {
    const plan = active();
    if (!plan) return false;
    if (!plan.months) plan.months = {};
    if (!plan.months[monthKey]) {
      plan.months[monthKey] = {
        label: parseInt(monthKey.split('.')[1], 10) + '月',
        phase: '',
        goals: [],
        weekday: { study: [], tech: [], habit: [] },
        weekend: { study: [], tech: [], habit: [] }
      };
    }
    const m = plan.months[monthKey];
    if (!m[dayType]) m[dayType] = { study: [], tech: [], habit: [] };
    m[dayType][category] = Array.isArray(tasks) ? tasks.slice() : [];
    Store.save();
    Store.emit('plan:change', plan.id);
    return true;
  }

  /** 一次性写入某类日型的全部任务，只触发一次变更事件 */
  function writeDayTasks(monthKey, dayType, tasks) {
    const plan = active();
    if (!plan) return false;
    if (!plan.months) plan.months = {};
    if (!plan.months[monthKey]) {
      plan.months[monthKey] = {
        label: parseInt(monthKey.split('.')[1], 10) + '月',
        phase: '',
        goals: [],
        weekday: { study: [], tech: [], habit: [] },
        weekend: { study: [], tech: [], habit: [] }
      };
    }
    const m = plan.months[monthKey];
    if (!m[dayType]) m[dayType] = { study: [], tech: [], habit: [] };
    ['study', 'tech', 'habit'].forEach(function (k) {
      const list = tasks && Array.isArray(tasks[k]) ? tasks[k] : [];
      m[dayType][k] = list.map(function (t) { return String(t).trim(); }).filter(Boolean);
    });
    Store.save();
    Store.emit('plan:change', plan.id);
    return true;
  }

  /** 写入某月目标列表 */
  function writeMonthGoals(monthKey, goals) {
    const plan = active();
    if (!plan) return false;
    if (!plan.months) plan.months = {};
    if (!plan.months[monthKey]) {
      plan.months[monthKey] = {
        label: parseInt(monthKey.split('.')[1], 10) + '月',
        phase: '',
        goals: [],
        weekday: { study: [], tech: [], habit: [] },
        weekend: { study: [], tech: [], habit: [] }
      };
    }
    plan.months[monthKey].goals = Array.isArray(goals)
      ? goals.map(function (g) { return String(g).trim(); }).filter(Boolean)
      : [];
    Store.save();
    Store.emit('plan:change', plan.id);
    return true;
  }

  /** 编辑阶段名称、说明与目标；改名校验并同步该阶段下的月份引用 */
  function writePhase(index, patch) {
    const plan = active();
    if (!plan || !Array.isArray(plan.phases) || !plan.phases[index]) return false;
    const ph = plan.phases[index];
    const next = patch || {};
    let oldName = ph.name;

    if (typeof next.name === 'string' && next.name.trim()) {
      const name = next.name.trim();
      if (name !== ph.name) {
        const dup = plan.phases.some(function (p, i) { return i !== index && p.name === name; });
        if (dup) return false;
        ph.name = name;
        ph.short = name;
        if (plan.months) {
          Object.keys(plan.months).forEach(function (mk) {
            if (plan.months[mk].phase === oldName) plan.months[mk].phase = name;
          });
        }
      }
    }
    if (typeof next.desc === 'string') ph.desc = next.desc.trim();
    if (Array.isArray(next.goals)) {
      ph.goals = next.goals.map(function (g) { return String(g).trim(); }).filter(Boolean);
    }

    const start = (typeof next.start === 'string' && next.start) ? next.start : ph.start;
    const end = (typeof next.end === 'string' && next.end) ? next.end : ph.end;
    if (start && end && end < start) return false;
    ph.start = start || '';
    ph.end = end || '';
    Store.save();
    Store.emit('plan:change', plan.id);
    return true;
  }

  /** 整体替换当前规划 */
  function replaceActive(newPlan) {
    const p = Store.data.plans;
    const idx = p.items.findIndex(function (x) { return x.id === p.activeId; });
    if (idx >= 0) p.items[idx] = newPlan;
    else p.items.push(newPlan);
    p.activeId = newPlan.id;
    Store.save();
    Store.emit('plan:change', newPlan.id);
  }

  /** 校验并规范化为标准规划结构 */
  function normalize(raw, meta) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const phases = Array.isArray(src.phases) ? src.phases.map(function (ph, i) {
      return {
        name: String(ph.name || ('阶段' + (i + 1))),
        short: String(ph.short || ph.name || ('阶段' + (i + 1))),
        start: String(ph.start || ''),
        end: String(ph.end || ''),
        desc: String(ph.desc || ''),
        goals: Array.isArray(ph.goals) ? ph.goals.map(String) : []
      };
    }) : [];

    const months = {};
    if (src.months && typeof src.months === 'object') {
      Object.keys(src.months).forEach(function (mk) {
        const m = src.months[mk] || {};
        const bucket = function (b) {
          const o = b && typeof b === 'object' ? b : {};
          return {
            study: Array.isArray(o.study) ? o.study.map(String) : [],
            tech: Array.isArray(o.tech) ? o.tech.map(String) : [],
            habit: Array.isArray(o.habit) ? o.habit.map(String) : []
          };
        };
        months[mk] = {
          label: String(m.label || (parseInt(mk.split('.')[1], 10) + '月')),
          phase: String(m.phase || ''),
          goals: Array.isArray(m.goals) ? m.goals.map(String) : [],
          weekday: bucket(m.weekday),
          weekend: bucket(m.weekend)
        };
      });
    }

    const info = meta || {};
    return {
      id: info.id || Store.uid('plan'),
      title: String(info.title || src.title || '未命名规划'),
      source: info.source || 'import',
      createdAt: info.createdAt || Store.todayStr(),
      summary: String(src.summary || info.summary || ''),
      phases: phases,
      months: months
    };
  }

  return {
    active: active,
    dailyFor: dailyFor,
    monthKeyOf: monthKeyOf,
    monthKeys: monthKeys,
    phaseKeys: phaseKeys,
    phaseForDate: phaseForDate,
    phaseIndexOfDate: phaseIndexOfDate,
    effectiveStart: effectiveStart,
    overallProgress: overallProgress,
    writeDailyTasks: writeDailyTasks,
    writeDayTasks: writeDayTasks,
    writeMonthGoals: writeMonthGoals,
    writePhase: writePhase,
    replaceActive: replaceActive,
    normalize: normalize,
    isWeekend: isWeekend
  };
})();
