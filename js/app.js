/* 应用入口：路由、侧边栏、启动流程 */

const Router = (() => {

  const PAGES = {
    desktop: { title: '桌面', render: function () { DesktopPage.render(); } },
    schedule: { title: '周计划', render: function () { SchedulePage.render(); } },
    plan: { title: '阶段计划', render: function () { PlanPage.render(); } },
    todo: { title: '待办', render: function () { TodoPage.render(); } },
    planner: { title: '规划', render: function () { PlannerPage.render(); } },
    focus: { title: '专注', render: function () { FocusPage.render(); } },
    rag: { title: '知识库', render: function () { RagPage.render(); } },
    quiz: { title: '答题', render: function () { QuizPage.render(); } },
    askai: { title: '问 AI', render: function () { AskAIPage.render(); } },
    settings: { title: '设置', render: function () { SettingsPage.render(); } }
  };

  let current = 'desktop';

  function go(name) {
    if (!PAGES[name]) return;
    current = name;

    document.querySelectorAll('.page').forEach(function (p) {
      p.classList.toggle('active', p.id === 'page-' + name);
    });

    document.querySelectorAll('.nav-item').forEach(function (b) {
      b.classList.toggle('active', b.dataset.page === name);
    });

    if (typeof ProgressHub !== 'undefined') ProgressHub.syncRoute();

    const main = document.getElementById('main');
    if (main) main.scrollTop = 0;

    try {
      PAGES[name].render();
    } catch (e) {
      console.error('[router] 页面渲染失败：' + name, e);
      UI.toast('页面加载出错：' + e.message);
    }

    if (typeof App !== 'undefined' && App.closeMobileSidebar) App.closeMobileSidebar();
    history.replaceState(null, '', '#' + name);
  }

  function currentPage() { return current; }

  return { go: go, current: currentPage, PAGES: PAGES };
})();

const App = (() => {

  const MOBILE_QUERY = '(max-width: 760px)';

  function isMobile() {
    return window.matchMedia(MOBILE_QUERY).matches;
  }

  function toggleSidebar() {
    const sb = document.getElementById('sidebar');
    const mask = document.getElementById('sidebarMask');
    if (!sb) return;

    if (isMobile()) {
      // 移动端：抽屉开合
      const open = !sb.classList.contains('expanded');
      sb.classList.toggle('expanded', open);
      if (mask) mask.classList.toggle('show', open);
    } else {
      // 桌面端：折叠态持久化
      const collapsed = !sb.classList.contains('collapsed');
      sb.classList.toggle('collapsed', collapsed);
      document.body.classList.toggle('sidebar-collapsed', collapsed);
      Store.data.settings.sidebarCollapsed = collapsed;
      Store.save();
    }
  }

  function closeMobileSidebar() {
    if (!isMobile()) return;
    const sb = document.getElementById('sidebar');
    const mask = document.getElementById('sidebarMask');
    if (sb) sb.classList.remove('expanded');
    if (mask) mask.classList.remove('show');
  }

  function bindNav() {
    document.querySelectorAll('.nav-item').forEach(function (btn) {
      btn.addEventListener('click', function () {
        Router.go(btn.dataset.page);
      });
    });

    const mask = document.getElementById('sidebarMask');
    if (mask) mask.addEventListener('click', closeMobileSidebar);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeMobileSidebar();
        UI.closeSheet('checkinModal');
      }
    });
  }

  function restoreSidebar() {
    const sb = document.getElementById('sidebar');
    if (!sb) return;
    if (!isMobile()) {
      const collapsed = !!(Store.data.settings && Store.data.settings.sidebarCollapsed);
      sb.classList.toggle('collapsed', collapsed);
      document.body.classList.toggle('sidebar-collapsed', collapsed);
    }
  }

  function boot() {
    Store.init();

    // 文件拖到页面非投放区时阻止浏览器直接打开文件
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    bindNav();
    restoreSidebar();
    FocusPage.init();
    AskAIPage.setRagProvider(RagPage);

    // 语义检索：检测出向量能力后接入一次，失败保持本地字符检索
    let embeddingAttached = false;
    function attachEmbedding() {
      if (embeddingAttached) return;
      if (typeof LLM === 'undefined' || !LLM.embeddingConfigured()) return;
      embeddingAttached = true;
      RagPage.setEmbeddingProvider({
        embed: function (t) { return LLM.embed(t); },
        embedBatch: function (arr) { return LLM.embedBatch(arr); }
      });
    }
    attachEmbedding();
    Store.on('providers:change', attachEmbedding);

    const hash = (location.hash || '').replace('#', '');
    Router.go(Router.PAGES[hash] ? hash : 'desktop');

    if (typeof Guide !== 'undefined') Guide.maybeShow();

    // 时钟与跨日刷新
    setInterval(function () {
      if (Router.current() === 'desktop') DesktopPage.tickClock();
    }, 1000);

    let renderedDate = Store.todayStr();
    setInterval(function () {
      const now = Store.todayStr();
      if (now !== renderedDate) {
        renderedDate = now;
        if (Router.current() === 'desktop') DesktopPage.render();
      }
    }, 60000);

    // 规划变更后同步相关页面
    Store.on('plan:change', function () {
      if (Router.current() === 'schedule') SchedulePage.render();
      if (Router.current() === 'plan') PlanPage.render();
      if (Router.current() === 'desktop') DesktopPage.render();
      if (Router.current() === 'askai') AskAIPage.refreshSuggestions();
    });

    // 知识库导入或共享包导入后，问 AI 的动态建议按最新资料重算
    Store.on('rag:change', function () {
      if (Router.current() === 'askai') AskAIPage.refreshSuggestions();
    });

    // 浏览器发出安装可用信号时，设置页的安装入口随之出现
    Store.on('install:available', function () {
      if (Router.current() === 'settings') SettingsPage.render();
    });

    // 离线缓存：禁用 sw.js 自身的 HTTP 缓存，确保每次启动都能检测到脚本更新。
    // 新 SW 激活后的自动重载由 sw.js 的 activate 事件统一处理，不依赖页面 JS。
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(function (e) {
        console.warn('Service Worker 注册失败', e);
      });
    }

    // 安装能力：仅记录状态，入口放在设置页，避免横幅遮挡内容
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      window.__deferredInstallPrompt = e;
      Store.emit('install:available');
    });

    window.installPWA = function () {
      const prompt = window.__deferredInstallPrompt;
      if (!prompt) return;
      prompt.prompt();
      prompt.userChoice.then(function () {
        window.__deferredInstallPrompt = null;
        Store.emit('install:available');
      });
    };
  }

  return { boot: boot, toggleSidebar: toggleSidebar, closeMobileSidebar: closeMobileSidebar };
})();

document.addEventListener('DOMContentLoaded', App.boot);
