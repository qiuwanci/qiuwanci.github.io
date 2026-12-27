/* 待办页：创建日期、结束日期与完成打勾 */

const TodoPage = (() => {

  function dayStr(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return Store.todayStr(d);
  }

  function createdDay(t) {
    return t.createdAt || dayStr(t.at) || '';
  }

  function render() {
    const host = document.getElementById('todoList');
    if (!host) return;
    const list = Store.data.todos || [];

    if (!list.length) {
      host.innerHTML = UI.emptyHtml('暂无待办', '记录临时的杂事，按顺序清掉。', '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/>');
      return;
    }

    host.innerHTML = list.map(function (t, i) {
      const created = createdDay(t);
      const ended = t.done ? (t.endAt || '') : '';
      const meta = '创建 ' + (created ? created.slice(5) : '—') +
        (ended ? ' · 完成 ' + ended.slice(5) : (t.done ? ' · 已完成' : ' · 进行中'));
      return '<div class="todo-item' + (t.done ? ' done' : '') + '">' +
        '<div class="todo-check" onclick="TodoPage.toggle(' + i + ')"></div>' +
        '<div class="todo-main">' +
        '<span class="todo-text">' + UI.esc(t.text) + '</span>' +
        '<span class="todo-date">' + UI.esc(meta) + '</span>' +
        '</div>' +
        '<span class="todo-edit" onclick="TodoPage.edit(' + i + ')">改</span>' +
        '<span class="todo-del" onclick="TodoPage.remove(' + i + ')">×</span>' +
        '</div>';
    }).join('');
  }

  function add() {
    const input = document.getElementById('todoInput');
    if (!input) return;
    const text = input.value.trim();
    if (!text) return;
    Store.data.todos.push({
      text: text,
      done: false,
      createdAt: Store.todayStr(),
      at: Date.now()
    });
    Store.save();
    input.value = '';
    render();
  }

  function toggle(idx) {
    const t = Store.data.todos[idx];
    if (!t) return;
    t.done = !t.done;
    // 每次打勾完成时重新计算结束日期为当天；取消勾选则清空结束日期
    t.endAt = t.done ? Store.todayStr() : '';
    Store.save();
    render();
  }

  function edit(idx) {
    const t = Store.data.todos[idx];
    if (!t) return;
    UI.prompt('修改待办', '待办内容', t.text).then(function (text) {
      if (!text) return;
      t.text = text;
      if (!t.createdAt) t.createdAt = createdDay(t);
      Store.save();
      render();
      UI.toast('已修改');
    });
  }

  function remove(idx) {
    Store.data.todos.splice(idx, 1);
    Store.save();
    render();
  }

  return {
    render: render,
    add: add,
    toggle: toggle,
    edit: edit,
    remove: remove
  };
})();
