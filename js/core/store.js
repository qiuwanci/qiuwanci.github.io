/* 统一数据层：持久化、版本迁移、事件广播 */

const Store = (() => {
  const KEY = 'ws_data_v4';
  const LEGACY_KEY = 'ws_data_v3';

  const DEFAULTS = {
    version: 4,
    profile: {
      name: '',
      examDate: '',
      goal: ''
    },
    settings: {
      llm: {
        baseUrl: '',
        apiKey: '',
        model: '',
        temperature: 0.6
      },
      embedding: {
        baseUrl: '',
        apiKey: '',
        model: ''
      },
      providers: [],
      ocr: { enabled: true },
      guideSeen: false,
      sidebarCollapsed: true,
      skillCache: {}
    },
    checkins: {},
    checkinHistory: {},
    checkinItems: ['早起', '阅读', '运动', '背单词', '复盘', '专注学习', '早睡'],
    todos: [],
    customQuotes: [],
    dailyQuote: { date: '', text: '' },
    biliLinks: {},
    dailyTasks: {},
    plans: {
      activeId: null,
      items: []
    },
    focus: {
      sessions: []
    },
    adaptive: {
      log: []          // 自适应调整记录 {id, date, from, to, reason, range}
    },
    rag: {
      docs: [],
      chunks: []
    },
    quiz: {
      banks: [],
      questions: [],
      records: {},
      flags: {}
    },
    chat: {
      messages: []
    }
  };

  let data = null;
  const listeners = {};

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function mergeDeep(base, patch) {
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    if (!patch || typeof patch !== 'object') return out;
    Object.keys(patch).forEach(function (k) {
      const bv = out[k];
      const pv = patch[k];
      if (Array.isArray(pv)) {
        out[k] = pv.slice();
      } else if (pv && typeof pv === 'object' && bv && typeof bv === 'object' && !Array.isArray(bv)) {
        out[k] = mergeDeep(bv, pv);
      } else if (pv !== undefined) {
        out[k] = pv;
      }
    });
    return out;
  }

  function readRaw(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  // 从 v3 迁移：保留打卡、待办、设置等旧字段
  function migrateLegacy() {
    const old = readRaw(LEGACY_KEY);
    if (!old) return null;
    const patch = {};
    if (old.name) patch.profile = { name: old.name };
    if (old.examDate) patch.profile = Object.assign({}, patch.profile, { examDate: old.examDate });
    ['checkins', 'checkinHistory', 'todos', 'customQuotes', 'biliLinks', 'dailyTasks'].forEach(function (k) {
      if (old[k] !== undefined) patch[k] = old[k];
    });
    return patch;
  }

  function init() {
    const saved = readRaw(KEY);
    data = clone(DEFAULTS);

    if (saved) {
      data = mergeDeep(data, saved);
    } else {
      const legacy = migrateLegacy();
      if (legacy) data = mergeDeep(data, legacy);
    }

    ensureIntegrity();
    return data;
  }

  // 多接口迁移：旧的单配置转为接口列表，数组顺序即优先级；已有列表不覆盖
  function ensureProviders() {
    const s = data.settings;
    if (!Array.isArray(s.providers)) s.providers = [];
    if (s.providers.length) {
      s.providers.forEach(function (p) {
        if (!p || typeof p !== 'object') return;
        if (!p.id) p.id = 'prov_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        if (!p.caps || typeof p.caps !== 'object') p.caps = {};
        ['text', 'json', 'vision', 'embed'].forEach(function (k) {
          if (p.caps[k] !== true && p.caps[k] !== false) p.caps[k] = null;
        });
        if (!p.testedAt) p.testedAt = 0;
        if (!p.disabled || typeof p.disabled !== 'object') p.disabled = {};
      });
      return;
    }

    const llm = s.llm || {};
    const emb = s.embedding || {};
    const stamp = Date.now().toString(36);
    if (llm.baseUrl) {
      s.providers.push({
        id: 'prov_' + stamp + 'a',
        name: '对话接口',
        baseUrl: llm.baseUrl,
        apiKey: llm.apiKey || '',
        model: llm.model || '',
        caps: { text: true, json: null, vision: null, embed: null },
        testedAt: 0
      });
    }
    if (emb.baseUrl && !(emb.baseUrl === llm.baseUrl && emb.model === llm.model)) {
      s.providers.push({
        id: 'prov_' + stamp + 'b',
        name: '向量接口',
        baseUrl: emb.baseUrl,
        apiKey: emb.apiKey || '',
        model: emb.model || '',
        caps: { text: false, json: false, vision: false, embed: true },
        testedAt: 0
      });
    }
  }

  function ensureIntegrity() {
    const p = data.plans;
    if (!Array.isArray(p.items)) p.items = [];

    // 清理旧版本遗留的内置示例规划，保留用户自建、AI 生成与导入的规划
    p.items = p.items.filter(function (x) {
      if (!x || typeof x !== 'object') return false;
      return x.source !== 'builtin' && String(x.id || '').indexOf('builtin-') !== 0;
    });

    if (!p.activeId || !p.items.some(function (x) { return x.id === p.activeId; })) {
      p.activeId = p.items.length ? p.items[0].id : null;
    }
    ['checkins', 'checkinHistory', 'dailyTasks', 'biliLinks'].forEach(function (k) {
      if (!data[k] || typeof data[k] !== 'object') data[k] = {};
    });
    if (!Array.isArray(data.checkinItems) || !data.checkinItems.length) {
      data.checkinItems = clone(DEFAULTS.checkinItems);
    }
    ['todos', 'customQuotes'].forEach(function (k) {
      if (!Array.isArray(data[k])) data[k] = [];
    });
    if (!data.focus || !Array.isArray(data.focus.sessions)) data.focus = { sessions: [] };
    if (!data.adaptive || !Array.isArray(data.adaptive.log)) data.adaptive = { log: [] };
    if (!data.rag) data.rag = { docs: [], chunks: [] };
    if (!Array.isArray(data.rag.docs)) data.rag.docs = [];
    if (!Array.isArray(data.rag.chunks)) data.rag.chunks = [];
    if (!data.quiz) data.quiz = { banks: [], questions: [], records: {} };
    if (!data.dailyQuote || typeof data.dailyQuote !== 'object') data.dailyQuote = { date: '', text: '' };
    if (!Array.isArray(data.quiz.banks)) data.quiz.banks = [];
    if (!Array.isArray(data.quiz.questions)) data.quiz.questions = [];
    if (!data.quiz.records) data.quiz.records = {};
    if (!data.quiz.flags) data.quiz.flags = {};
    if (!data.chat || !Array.isArray(data.chat.messages)) data.chat = { messages: [] };
    if (!data.settings) data.settings = clone(DEFAULTS.settings);
    if (!data.settings.llm) data.settings.llm = clone(DEFAULTS.settings.llm);
    if (!data.settings.embedding) data.settings.embedding = clone(DEFAULTS.settings.embedding);
    ensureProviders();
    if (!data.settings.ocr) data.settings.ocr = clone(DEFAULTS.settings.ocr);
    if (typeof data.settings.guideSeen !== 'boolean') data.settings.guideSeen = false;
    if (!data.settings.skillCache) data.settings.skillCache = {};
  }

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch (e) {
      // 存储不可用（隐私模式/不透明源）时静默降级，内存态继续工作
    }
  }

  function emit(event, payload) {
    (listeners[event] || []).forEach(function (cb) {
      try { cb(payload); } catch (e) { console.warn('[store] listener error', e); }
    });
  }

  function on(event, cb) {
    if (!listeners[event]) listeners[event] = [];
    listeners[event].push(cb);
    return function () {
      listeners[event] = listeners[event].filter(function (f) { return f !== cb; });
    };
  }

  return {
    init: init,
    save: save,
    on: on,
    emit: emit,
    clone: clone,
    get data() { return data; },

    // ---- 规划 ----
    activePlan: function () {
      const p = data.plans;
      return p.items.find(function (x) { return x.id === p.activeId; }) || null;
    },
    setActivePlan: function (id) {
      data.plans.activeId = id;
      save();
      emit('plan:change', id);
    },
    addPlan: function (plan) {
      data.plans.items.push(plan);
      save();
      emit('plan:list', plan);
      return plan;
    },
    removePlan: function (id) {
      data.plans.items = data.plans.items.filter(function (x) { return x.id !== id; });
      if (data.plans.activeId === id) {
        data.plans.activeId = data.plans.items.length ? data.plans.items[0].id : null;
      }
      save();
      emit('plan:change', data.plans.activeId);
    },

    // ---- 通用工具 ----
    uid: function (prefix) {
      return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    },
    todayStr: function (d) {
      const dt = d ? new Date(d) : new Date();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const day = String(dt.getDate()).padStart(2, '0');
      return dt.getFullYear() + '-' + m + '-' + day;
    }
  };
})();
