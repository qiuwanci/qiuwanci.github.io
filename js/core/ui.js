/* 界面通用工具：提示、转义、格式化、确认框、加载态 */

const UI = (() => {

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escAttr(s) {
    return esc(s).replace(/'/g, '&#39;');
  }

  function toast(msg, ms) {
    let host = document.getElementById('toastHost');
    if (!host) {
      host = document.createElement('div');
      host.id = 'toastHost';
      host.className = 'toast-host';
      document.body.appendChild(host);
    }
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    host.appendChild(t);
    setTimeout(function () {
      t.style.opacity = '0';
      t.style.transition = 'opacity .25s';
      setTimeout(function () { t.remove(); }, 260);
    }, ms || 1900);
  }

  function confirmDialog(title, message, okText, cancelText) {
    return new Promise(function (resolve) {
      const wrap = document.createElement('div');
      wrap.className = 'modal-center';
      wrap.innerHTML =
        '<div class="modal-dialog">' +
        '<div style="font-size:17px;font-weight:700;color:var(--brand-deep);margin-bottom:10px">' + esc(title) + '</div>' +
        '<div style="font-size:13.5px;line-height:1.7;color:var(--text-body)">' + esc(message) + '</div>' +
        '<div class="modal-actions">' +
        '<button class="btn btn-ghost" data-act="cancel">' + esc(cancelText || '取消') + '</button>' +
        '<button class="btn btn-primary" data-act="ok">' + esc(okText || '确定') + '</button>' +
        '</div></div>';
      document.body.appendChild(wrap);
      requestAnimationFrame(function () { wrap.classList.add('show'); });

      function close(val) {
        wrap.classList.remove('show');
        syncSheetScroll();
        setTimeout(function () { wrap.remove(); }, 240);
        resolve(val);
      }
      wrap.addEventListener('click', function (e) {
        const act = e.target.getAttribute && e.target.getAttribute('data-act');
        if (act === 'ok') close(true);
        else if (act === 'cancel' || e.target === wrap) close(false);
      });
    });
  }

  function promptDialog(title, placeholder, defaultValue) {
    return new Promise(function (resolve) {
      const wrap = document.createElement('div');
      wrap.className = 'modal-center';
      wrap.innerHTML =
        '<div class="modal-dialog">' +
        '<div style="font-size:17px;font-weight:700;color:var(--brand-deep);margin-bottom:12px">' + esc(title) + '</div>' +
        '<input class="input" id="promptInput" value="' + escAttr(defaultValue || '') + '">' +
        '<div class="modal-actions">' +
        '<button class="btn btn-ghost" data-act="cancel">取消</button>' +
        '<button class="btn btn-primary" data-act="ok">确定</button>' +
        '</div></div>';
      document.body.appendChild(wrap);
      requestAnimationFrame(function () {
        wrap.classList.add('show');
      syncSheetScroll();
        const inp = wrap.querySelector('#promptInput');
        if (inp) { inp.focus(); inp.select(); }
      });

      function close(val) {
        wrap.classList.remove('show');
        syncSheetScroll();
        setTimeout(function () { wrap.remove(); }, 240);
        resolve(val);
      }
      wrap.addEventListener('click', function (e) {
        const act = e.target.getAttribute && e.target.getAttribute('data-act');
        if (act === 'ok') {
          const v = wrap.querySelector('#promptInput').value.trim();
          close(v || null);
        } else if (act === 'cancel' || e.target === wrap) {
          close(null);
        }
      });
      wrap.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          const v = wrap.querySelector('#promptInput').value.trim();
          close(v || null);
        }
      });
    });
  }

  function promptText(title, placeholder, defaultValue) {
    return new Promise(function (resolve) {
      const wrap = document.createElement('div');
      wrap.className = 'modal-center';
      wrap.innerHTML =
        '<div class="modal-dialog">' +
        '<div style="font-size:17px;font-weight:700;color:var(--brand-deep);margin-bottom:12px">' + esc(title) + '</div>' +
        '<textarea class="textarea" id="promptTextInput" style="min-height:150px">' + esc(defaultValue || '') + '</textarea>' +
        '<div class="modal-actions">' +
        '<button class="btn btn-ghost" data-act="cancel">取消</button>' +
        '<button class="btn btn-primary" data-act="ok">确定</button>' +
        '</div></div>';
      document.body.appendChild(wrap);
      requestAnimationFrame(function () {
        wrap.classList.add('show');
      syncSheetScroll();
        const inp = wrap.querySelector('#promptTextInput');
        if (inp) inp.focus();
      });

      function close(val) {
        wrap.classList.remove('show');
        syncSheetScroll();
        setTimeout(function () { wrap.remove(); }, 240);
        resolve(val);
      }
      wrap.addEventListener('click', function (e) {
        const act = e.target.getAttribute && e.target.getAttribute('data-act');
        if (act === 'ok') {
          const v = wrap.querySelector('#promptTextInput').value.trim();
          close(v || null);
        } else if (act === 'cancel' || e.target === wrap) {
          close(null);
        }
      });
    });
  }

  function sheetCount() {
    return document.querySelectorAll('.modal-overlay.show, .sheet-overlay.show, .modal-center.show').length;
  }

  function syncSheetScroll() {
    document.body.classList.toggle('sheet-open', sheetCount() > 0);
  }

  function openSheet(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('show');
    syncSheetScroll();
  }

  function closeSheet(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('show');
    syncSheetScroll();
  }

  function fmtMin(minutes) {
    const m = Math.max(0, Math.round(minutes || 0));
    if (m < 60) return m + ' 分钟';
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r === 0 ? h + ' 小时' : h + ' 小时 ' + r + ' 分';
  }

  function fmtClock(seconds) {
    const s = Math.max(0, Math.floor(seconds || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(sec).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  function fmtMonthDay(dateStr) {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  function debounce(fn, wait) {
    let t = null;
    return function () {
      const args = arguments;
      const self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  function loadingHtml(text) {
    return '<div class="loading-block"><span class="spinner dark"></span><span>' + esc(text || '处理中') + '</span></div>';
  }

  /**
   * 进度条块：pct 为 null 时显示不确定动画
   * @param {string} text 主标题
   * @param {number|null} pct 0~100
   * @param {string} detail 补充说明（已接收字数、当前文件等）
   */
  function progressHtml(text, pct, detail, controls) {
    const has = typeof pct === 'number' && !isNaN(pct);
    const v = has ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
    const stopIcon = '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/></svg>';
    const pauseIcon = controls && controls.paused
      ? '<svg viewBox="0 0 24 24"><polygon points="8,5 19,12 8,19" fill="currentColor" stroke="none"/></svg>'
      : '<svg viewBox="0 0 24 24"><rect x="7" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.5" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none"/></svg>';
    const actions = controls
      ? '<div class="gp-actions">' +
      (controls.pause ? '<button class="gp-pause" onclick="' + controls.pause + '" title="' + (controls.paused ? '继续进度' : '暂停进度') + '">' + pauseIcon + '</button>' : '') +
      (controls.stop ? '<button class="gp-stop" onclick="' + controls.stop + '" title="中断任务">' + stopIcon + '</button>' : '') +
      '</div>'
      : '';

    return '<div class="gen-progress' + (has ? '' : ' indeterminate') + '">' +
      '<div class="gp-head"><span class="gp-label">' + esc(text || '处理中') + '</span>' +
      '<span class="gp-head-right">' +
      (has ? '<span class="gp-pct">' + v + '%</span>' : '') + actions + '</span></div>' +
      '<div class="gp-bar"><div class="gp-fill" style="width:' + (has ? v : 35) + '%"></div></div>' +
      (detail ? '<div class="gp-detail">' + esc(detail) + '</div>' : '') +
      '</div>';
  }

  function emptyHtml(title, desc, iconPath) {
    const icon = iconPath || '<path d="M4 6h16M4 12h16M4 18h10"/>';
    return '<div class="empty">' +
      '<div class="empty-icon"><svg viewBox="0 0 24 24">' + icon + '</svg></div>' +
      '<div class="empty-title">' + esc(title) + '</div>' +
      '<div class="empty-desc">' + esc(desc || '') + '</div>' +
      '</div>';
  }

  // ---------- 日期输入：文字展示 + 点击弹日历 ----------
  // 原生 date 控件在 Chromium 下会渲染分段输入（yyyy/mm/日、蓝底选中块），
  // 与中文界面不一致且观感杂乱。这里把原生 input 透明覆盖在文字层之上：
  // 空值显示「选择日期」，有值显示中文日期；点击整框调用 showPicker() 弹日历。
  // 原生 input 保留原 id 与 value，业务代码读取方式不变。

  function displayDate(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!m) return '';
    return Number(m[1]) + '年' + Number(m[2]) + '月' + Number(m[3]) + '日';
  }

  function openPicker(el) {
    try {
      if (el.showPicker) { el.showPicker(); return; }
    } catch (e) { /* 部分环境不支持，回退到聚焦 */ }
    el.focus();
  }

  function mountDateField(el) {
    if (!el || el.type !== 'date' || !el.classList) return;
    if (el.dataset.dateMounted) return;
    el.dataset.dateMounted = '1';
    el.classList.add('date-native');

    const wrap = document.createElement('div');
    wrap.className = 'date-wrap';
    const view = document.createElement('div');
    view.className = 'date-view';
    el.parentNode.insertBefore(wrap, el);
    wrap.appendChild(view);
    wrap.appendChild(el);

    el._dateView = view;
    view.addEventListener('click', function () { openPicker(el); });
    el.addEventListener('click', function () { openPicker(el); });
    el.addEventListener('change', function () { markDateInput(el); });
    el.addEventListener('input', function () { markDateInput(el); });
  }

  function markDateInput(el) {
    if (!el || el.type !== 'date' || !el.classList) return;
    mountDateField(el);
    const view = el._dateView;
    if (!view) return;
    const text = displayDate(el.value);
    view.textContent = text || '选择日期';
    view.classList.toggle('is-placeholder', !text);
  }

  function syncDateInputs(root) {
    const scope = root && root.querySelectorAll ? root : document;
    Array.prototype.forEach.call(scope.querySelectorAll('input[type="date"]'), markDateInput);
  }

  function watchDateInputs() {
    syncDateInputs();
    document.addEventListener('input', function (e) { markDateInput(e.target); }, true);
    document.addEventListener('change', function (e) { markDateInput(e.target); }, true);
    if (typeof MutationObserver === 'undefined') return;
    let queued = false;
    const flush = function () { queued = false; syncDateInputs(); };
    new MutationObserver(function (muts) {
      for (let i = 0; i < muts.length; i++) {
        const added = muts[i].addedNodes;
        for (let j = 0; j < added.length; j++) {
          const n = added[j];
          if (n.nodeType !== 1) continue;
          if (n.type === 'date' || (n.querySelector && n.querySelector('input[type="date"]'))) {
            if (!queued) { queued = true; setTimeout(flush, 0); }
            return;
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watchDateInputs);
  } else {
    watchDateInputs();
  }

  return {
    esc: esc,
    escAttr: escAttr,
    toast: toast,
    confirm: confirmDialog,
    prompt: promptDialog,
    promptText: promptText,
    openSheet: openSheet,
    closeSheet: closeSheet,
    fmtMin: fmtMin,
    fmtClock: fmtClock,
    fmtMonthDay: fmtMonthDay,
    fmtSize: fmtSize,
    debounce: debounce,
    loadingHtml: loadingHtml,
    progressHtml: progressHtml,
    emptyHtml: emptyHtml,
    syncDateInputs: syncDateInputs
  };
})();
