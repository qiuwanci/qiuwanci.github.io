/* 侧边栏任务进度：用户离开任务所属页面后，沿导航项边框显示发光进度轨迹 */
const ProgressHub = (() => {

  const states = {};
  let seq = 0;

  function navOf(page) {
    return document.querySelector('.nav-item[data-page="' + page + '"]');
  }

  /** 从左侧中点出发、顺时针绕行的圆角矩形路径 */
  function tracePath(x, y, w, h, r) {
    const cy = y + h / 2;
    return 'M ' + x + ' ' + cy +
      ' L ' + x + ' ' + (y + r) +
      ' Q ' + x + ' ' + y + ' ' + (x + r) + ' ' + y +
      ' L ' + (x + w - r) + ' ' + y +
      ' Q ' + (x + w) + ' ' + y + ' ' + (x + w) + ' ' + (y + r) +
      ' L ' + (x + w) + ' ' + (y + h - r) +
      ' Q ' + (x + w) + ' ' + (y + h) + ' ' + (x + w - r) + ' ' + (y + h) +
      ' L ' + (x + r) + ' ' + (y + h) +
      ' Q ' + x + ' ' + (y + h) + ' ' + x + ' ' + (y + h - r) + ' Z';
  }

  function clear(state) {
    if (!state || state.cleared) return;
    state.cleared = true;
    if (states[state.page] === state) delete states[state.page];
    const nav = navOf(state.page);
    if (!nav) return;
    nav.classList.remove('nav-task-running', 'nav-task-paused', 'nav-task-error');
    const svg = nav.querySelector('.nav-progress');
    if (svg) svg.remove();
  }

  function paint(state) {
    if (state.cleared) return;
    const nav = navOf(state.page);
    if (!nav) return;

    let svg = nav.querySelector('.nav-progress');
    if (!svg) {
      svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'nav-progress');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'nav-progress-path');
      svg.appendChild(path);
      svg.addEventListener('click', function (e) {
        if (state.status !== 'error') return;
        e.preventDefault();
        e.stopPropagation();
        clear(state);
      });
      nav.appendChild(svg);
    }

    // 用户已回到任务所属页面：恢复常规选中态，隐藏轨迹
    // 完成态需要露出轨迹播放闪烁动画，即便用户正停留在任务所属页面
    if (typeof Router !== 'undefined' && Router.current() === state.page &&
        state.status !== 'error' && state.status !== 'done') {
      svg.style.display = 'none';
      nav.classList.remove('nav-task-running', 'nav-task-paused', 'nav-task-error');
      return;
    }
    svg.style.display = '';

    const rect = nav.getBoundingClientRect();
    const w = Math.max(24, rect.width);
    const h = Math.max(24, rect.height);
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.style.width = w + 'px';
    svg.style.height = h + 'px';

    const inset = 2;
    const path = svg.querySelector('path');
    path.setAttribute('d', tracePath(inset, inset, w - inset * 2, h - inset * 2, Math.min(12, h / 3)));
    const len = path.getTotalLength();
    path.style.strokeDasharray = len + ' ' + len;
    const shown = state.status === 'error' ? 100 : state.pct;
    path.style.strokeDashoffset = String(len * (1 - shown / 100));

    nav.classList.toggle('nav-task-running', state.status === 'running' || state.status === 'done');
    nav.classList.toggle('nav-task-paused', state.status === 'paused');
    nav.classList.toggle('nav-task-error', state.status === 'error');
  }

  function start(page) {
    if (states[page]) clear(states[page]);
    const state = { page: page, pct: 0, status: 'running', cleared: false };
    states[page] = state;
    paint(state);
    return {
      update: function (pct) {
        if (state.cleared) return;
        state.pct = Math.max(0, Math.min(100, Number(pct) || 0));
        state.status = 'running';
        paint(state);
      },
      paused: function (on) {
        if (state.cleared) return;
        state.status = on ? 'paused' : 'running';
        paint(state);
      },
      done: function () {
        if (state.cleared) return;
        state.pct = 100;
        state.status = 'done';
        paint(state);
        const nav = navOf(state.page);
        const svg = nav && nav.querySelector('.nav-progress');
        if (svg) {
          svg.style.display = '';
          svg.classList.add('is-done');
        }
        // 闪烁动画 0.9s，留余量后清除轨迹
        setTimeout(function () { clear(state); }, 1100);
      },
      fail: function () {
        if (state.cleared) return;
        state.status = 'error';
        paint(state);
      },
      stop: function () { clear(state); }
    };
  }

  function syncRoute() {
    Object.keys(states).forEach(function (k) { paint(states[k]); });
  }

  window.addEventListener('resize', syncRoute);

  return { start: start, syncRoute: syncRoute };
})();
