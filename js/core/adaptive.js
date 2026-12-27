/* 执行期自适应引擎
 *
 * 依据每日任务完成率与计划偏差，按固定规则生成任务量调整建议，经用户确认后写回规划。
 * 规则（与申报书一致）：
 *   - 连续 3 天完成率低于 60%：后续同类任务量下调 20%；
 *   - 完成率连续一周高于 90%：上调 10%；
 *   - 单次调整幅度不超过 30%；
 *   - 同一方向调整后 14 天为冷却期，避免任务量反复震荡。
 * 所有调整写入 Store.data.adaptive.log，可追溯、可撤销。
 */

const Adaptive = (() => {

  const LOW_RATE = 0.6;
  const HIGH_RATE = 0.9;
  const LOW_STREAK = 3;
  const HIGH_STREAK = 7;
  const DOWN_STEP = 0.2;
  const UP_STEP = 0.1;
  const MAX_STEP = 0.3;
  const COOLDOWN_DAYS = 14;

  // ---------- 数据采集 ----------

  function dayStatsFor(date) {
    const plan = PlanData.dailyFor(date);
    const key = Store.todayStr(date);
    const done = (Store.data.dailyTasks || {})[key] || {};
    let planned = 0, finished = 0;
    const byCat = {};
    ['study', 'tech', 'habit'].forEach(function (c) {
      const arr = (plan && plan[c]) || [];
      const doneArr = done[c] || [];
      let d = 0;
      arr.forEach(function (t) { if (doneArr.indexOf(t) >= 0) d++; });
      byCat[c] = { total: arr.length, done: d };
      planned += arr.length;
      finished += d;
    });
    return {
      date: Store.todayStr(date),
      planned: planned,
      done: finished,
      rate: planned > 0 ? finished / planned : null,
      byCat: byCat
    };
  }

  /** 最近 days 天的逐日统计，按日期升序 */
  function recentStats(days) {
    const n = days || 14;
    const out = [];
    const base = new Date();
    for (let i = n - 1; i >= 0; i--) {
      out.push(dayStatsFor(new Date(base.getTime() - i * 86400000)));
    }
    return out;
  }

  function lastAdjustment(direction) {
    const log = (Store.data.adaptive && Store.data.adaptive.log) || [];
    for (let i = log.length - 1; i >= 0; i--) {
      if (!direction || log[i].direction === direction) return log[i];
    }
    return null;
  }

  function daysSince(dateStr) {
    if (!dateStr) return Infinity;
    return Math.floor((Date.now() - new Date(dateStr + 'T00:00:00').getTime()) / 86400000);
  }

  /** 生成诊断与建议，只读，不修改数据 */
  function analyze() {
    const stats = recentStats(14);
    const usable = stats.filter(function (s) { return s.rate !== null; });
    const last = usable.length ? usable[usable.length - 1] : null;

    let lowStreak = 0;
    for (let i = usable.length - 1; i >= 0; i--) {
      if (usable[i].rate !== null && usable[i].rate < LOW_RATE) lowStreak++;
      else break;
    }
    let highStreak = 0;
    for (let i = usable.length - 1; i >= 0; i--) {
      if (usable[i].rate !== null && usable[i].rate >= HIGH_RATE) highStreak++;
      else break;
    }

    const avg = avgRate(usable);
    const deviation = avg === null ? null : Math.round((1 - avg) * 100);
    let suggestion = null;

    const lastDown = lastAdjustment('down');
    const lastUp = lastAdjustment('up');
    const downCooling = lastDown && daysSince(lastDown.date) < COOLDOWN_DAYS;
    const upCooling = lastUp && daysSince(lastUp.date) < COOLDOWN_DAYS;

    if (lowStreak >= LOW_STREAK && !downCooling) {
      suggestion = {
        direction: 'down',
        ratio: DOWN_STEP,
        reason: '连续 ' + lowStreak + ' 天完成率低于 60%，建议下调后续同类任务量 20%'
      };
    } else if (highStreak >= 7 && !upCooling) {
      suggestion = {
        direction: 'up',
        ratio: UP_STEP,
        reason: '连续 ' + highStreak + ' 天完成率高于 90%，建议上调后续同类任务量 10%'
      };
    } else if (lowStreak >= LOW_STREAK && downCooling) {
      suggestion = {
        direction: 'none',
        ratio: 0,
        reason: '完成率偏低，但处于两周冷却期内，暂不调整以避免任务量反复震荡'
      };
    }

    return {
      stats: stats,
      avgRate: avg,
      deviation: deviation,
      lowStreak: lowStreak,
      highStreak: highStreak,
      suggestion: suggestion,
      enoughData: usable.length >= 3
    };
  }

  function avgRate(stats) {
    const vals = stats.filter(function (s) { return s.rate !== null; }).map(function (s) { return s.rate; });
    if (!vals.length) return null;
    return vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
  }

  /** 找出最需要调整的任务类别：优先完成任务数占比最低的类别 */
  function weakestCategory(stats) {
    const acc = { study: { done: 0, total: 0 }, tech: { done: 0, total: 0 }, habit: { done: 0, total: 0 } };
    stats.forEach(function (s) {
      if (s.rate === null) return;
      Object.keys(acc).forEach(function (c) {
        const cat = s.byCat[c] || { done: 0, total: 0 };
        acc[c].done += cat.done;
        acc[c].total += cat.total;
      });
    });
    let best = null;
    Object.keys(acc).forEach(function (c) {
      if (!acc[c].total) return;
      const rate = acc[c].done / acc[c].total;
      if (!best || rate < best.rate) best = { category: c, rate: rate, total: acc[c].total };
    });
    return best;
  }

  const CAT_LABEL = { study: '学业', tech: '技能', habit: '习惯' };

  /** 应用建议：缩放后续所有月份指定类别的任务量，记录日志用于撤销 */
  function apply(suggestion) {
    if (!suggestion || suggestion.direction === 'none') return { ok: false, message: '当前无可执行调整' };
    const plan = PlanData.active();
    if (!plan) return { ok: false, message: '当前没有生效的规划' };

    const stats = recentStats(14);
    const weak = weakestCategory(stats);
    const cat = weak ? weak.category : 'study';
    const ratio = Math.min(MAX_STEP, suggestion.ratio || 0);

    const monthKeys = PlanData.monthKeys(plan).filter(function (mk) {
      return mk >= PlanData.monthKeyOf(new Date());
    });
    if (!monthKeys.length) return { ok: false, message: '后续没有可调整的月份' };

    const snapshot = [];
    let changed = 0;
    monthKeys.forEach(function (mk) {
      const m = plan.months[mk];
      ['weekday', 'weekend'].forEach(function (dt) {
        const arr = (m[dt] && m[dt][cat]) || [];
        if (!arr.length) return;
        const old = arr.slice();
        let next;
        if (suggestion.direction === 'down') {
          // 至少减 1 条，且比例不超过设定值；小数组也能实际生效
          const cut = Math.max(1, Math.ceil(old.length * ratio));
          const keep = Math.max(1, old.length - cut);
          next = old.slice(0, keep);
        } else {
          // 上调：至少加 1 条，用原任务加练作为占位
          const add = Math.max(1, Math.ceil(old.length * ratio));
          next = old.concat(old.slice(-add).map(function (t) { return t + '（加练）'; }));
        }
        if (next.length !== old.length) {
          snapshot.push({ month: mk, dayType: dt, category: cat, tasks: old });
          PlanData.writeDailyTasks(mk, dt, cat, next);
          changed++;
        }
      });
    });

    if (!changed) return { ok: false, message: '没有可调整的任务项' };

    const entry = {
      id: Store.uid('adapt'),
      date: Store.todayStr(),
      direction: suggestion.direction,
      category: cat,
      categoryLabel: CAT_LABEL[cat],
      ratio: ratio,
      reason: suggestion.reason,
      changed: changed,
      snapshot: snapshot
    };
    Store.data.adaptive.log.push(entry);
    Store.save();
    return { ok: true, message: '已' + (suggestion.direction === 'down' ? '下调' : '上调') +
      CAT_LABEL[cat] + '任务量 ' + Math.round(ratio * 100) + '%（' + changed + ' 处）', entry: entry };
  }

  /** 撤销最近一次调整 */
  function undo() {
    const log = Store.data.adaptive.log;
    if (!log.length) return { ok: false, message: '没有可撤销的调整' };
    const entry = log[log.length - 1];
    entry.snapshot.forEach(function (s) {
      PlanData.writeDailyTasks(s.month, s.dayType, s.category, s.tasks);
    });
    log.pop();
    Store.save();
    return { ok: true, message: '已撤销：' + entry.categoryLabel + '任务量恢复' };
  }

  return {
    analyze: analyze,
    apply: apply,
    undo: undo,
    recentStats: recentStats,
    avgRate: avgRate
  };
})();
