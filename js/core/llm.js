/* 大模型客户端：OpenAI 兼容协议，支持 DeepSeek / 通义 / Kimi / Ollama / OpenAI 等
 * 多接口按优先级路由：数组顺序即优先级；能力不满足或运行时失败时自动切换到下一个接口
 * 密钥仅存本地 localStorage */

const LLM = (() => {
  let activeController = null;

  // ---------- 接口候选与路由 ----------

  function providerReady(p) {
    if (!p || !p.baseUrl || !p.model) return false;
    if (!p.apiKey && !/localhost|127\.0\.0\.1/.test(p.baseUrl)) return false;
    return true;
  }

  function configuredProviders() {
    return ((Store.data.settings && Store.data.settings.providers) || []).filter(providerReady);
  }

  function legacyChatProvider() {
    const l = (Store.data.settings && Store.data.settings.llm) || {};
    if (!providerReady(l)) return null;
    return { id: 'legacy-llm', name: '对话接口', baseUrl: l.baseUrl, apiKey: l.apiKey, model: l.model, caps: {} };
  }

  function legacyEmbedProvider() {
    const e = (Store.data.settings && Store.data.settings.embedding) || {};
    if (!e.baseUrl || !e.model) return null;
    return {
      id: 'legacy-embed', name: '向量接口', baseUrl: e.baseUrl, apiKey: e.apiKey, model: e.model,
      caps: { text: false, json: false, vision: false, embed: true }
    };
  }

  /** 已配置的接口列表；新列表为空时回退到旧的单配置字段 */
  function baseProviders() {
    const list = configuredProviders();
    if (list.length) return list;
    const out = [];
    const a = legacyChatProvider();
    if (a) out.push(a);
    const b = legacyEmbedProvider();
    if (b) out.push(b);
    return out;
  }

  /** 某接口的某项能力是否处于「用户启用」状态：检测为可用且未被手动禁用 */
  function capEnabled(p, k) {
    if (!p || !p.caps || p.caps[k] !== true) return false;
    return !(p.disabled && p.disabled[k]);
  }

  /**
   * 按所需能力筛选候选接口，保持数组顺序（越靠前优先级越高）。
   * 明确不支持的能力跳过；未检测(null)的保留，由实际调用时验证。
   * 用户手动禁用的能力等同缺失，跳到下一个接口。
   */
  function candidates(need) {
    const n = need || {};
    let list = baseProviders().filter(function (p) {
      const caps = p.caps || {};
      if (n.text && (caps.text === false || (p.disabled && p.disabled.text))) return false;
      if (n.vision && (caps.vision === false || (p.disabled && p.disabled.vision))) return false;
      if (n.embed && (caps.embed === false || (p.disabled && p.disabled.embed))) return false;
      return true;
    });
    if (n.json) {
      const rank = function (p) {
        if (p.disabled && p.disabled.json) return 2;
        const v = p.caps && p.caps.json;
        return v === true ? 0 : (v === false ? 2 : 1);
      };
      list = list.slice().sort(function (a, b) { return rank(a) - rank(b); });
    }
    return list;
  }

  function messageNeedsVision(messages) {
    return (messages || []).some(function (m) {
      return m && Array.isArray(m.content) && m.content.some(function (c) {
        return c && c.type === 'image_url';
      });
    });
  }

  function isConfigured() {
    return candidates({ text: true }).length > 0;
  }

  function embeddingConfigured() {
    const list = configuredProviders();
    if (list.length) {
      return list.some(function (p) { return capEnabled(p, 'embed'); });
    }
    return !!legacyEmbedProvider();
  }

  /** 是否已检测出启用的看图接口，用于图片资料走视觉模型 */
  function visionConfigured() {
    return configuredProviders().some(function (p) { return capEnabled(p, 'vision'); });
  }

  function cfg() {
    const p = candidates({ text: true })[0];
    const old = (Store.data.settings && Store.data.settings.llm) || {};
    if (p) {
      return {
        baseUrl: p.baseUrl, apiKey: p.apiKey || '', model: p.model,
        temperature: old.temperature !== undefined ? old.temperature : 0.6
      };
    }
    return old;
  }

  function embedCfg() {
    const p = candidates({ embed: true })[0];
    if (p) return { baseUrl: p.baseUrl, apiKey: p.apiKey || '', model: p.model };
    return (Store.data.settings && Store.data.settings.embedding) || {};
  }

  function chatEndpoint(c) {
    const base = String(c.baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    if (/\/chat\/completions$/.test(base)) return base;
    return base + '/chat/completions';
  }

  function embedEndpoint(c) {
    const base = String(c.baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    if (/\/embeddings$/.test(base)) return base;
    return base + '/embeddings';
  }

  function authHeaders(c) {
    const h = { 'Content-Type': 'application/json' };
    if (c.apiKey) h['Authorization'] = 'Bearer ' + c.apiKey;
    return h;
  }

  function errorText(body) {
    if (!body) return '';
    if (typeof body === 'string') return body.replace(/\s+/g, ' ').trim().slice(0, 160);
    const e = body.error;
    if (e && typeof e === 'object') return String(e.message || e.msg || e.type || '').trim().slice(0, 160);
    if (typeof e === 'string') return e.replace(/\s+/g, ' ').trim().slice(0, 160);
    return String(body.message || body.msg || body.detail || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  }

  function describeError(status, body) {
    if (status === 401 || status === 403) return 'API 密钥无效或无权限，请检查设置中的 Key';
    if (status === 404) return '接口地址不存在，请确认 Base URL（通常以 /v1 结尾）';
    if (status === 429) return '请求过于频繁或额度不足，请稍后再试';
    if (status === 402) return '账户余额不足';
    if (status >= 500) return '服务端错误（' + status + '），请稍后重试';
    return errorText(body) || ('请求失败（HTTP ' + status + '）');
  }

  function notifySwitch(from, to, err) {
    if (typeof UI === 'undefined' || !UI.toast) return;
    const reason = String((err && err.message) || '').split('\n')[0].slice(0, 36);
    UI.toast('「' + (from.name || '接口') + '」不可用，已切换至「' + (to.name || '接口') + '」' + (reason ? '：' + reason : ''));
  }

  // 每次尝试独立的取消控制器，同时响应外部的主动取消
  function makeAttempt(logical) {
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = function () { controller.abort(); };
    if (logical.signal.aborted) controller.abort();
    else logical.signal.addEventListener('abort', onAbort, { once: true });
    return {
      controller: controller,
      cleanup: function () { logical.signal.removeEventListener('abort', onAbort); },
      markTimeout: function () { timedOut = true; },
      isTimeout: function () { return timedOut; }
    };
  }

  async function requestOnce(provider, messages, o, attempt) {
    const payload = {
      model: provider.model,
      messages: messages,
      temperature: o.temperature !== undefined ? o.temperature : 0.6,
      stream: !!o.onDelta
    };
    if (o.maxTokens) payload.max_tokens = o.maxTokens;
    if (o.jsonMode) payload.response_format = { type: 'json_object' };

    const url = chatEndpoint(provider);
    if (!url) throw new Error('接口地址为空');

    if (!o.onDelta) {
      const timer = setTimeout(function () {
        attempt.markTimeout();
        attempt.controller.abort();
      }, o.timeout || 120000);
      let res;
      try {
        res = await fetch(url, {
          method: 'POST', headers: authHeaders(provider),
          body: JSON.stringify(payload), signal: attempt.controller.signal
        });
      } catch (e) {
        clearTimeout(timer);
        if (e.name === 'AbortError') throw new Error(attempt.isTimeout() ? '请求超时' : '请求已取消');
        throw new Error('网络请求失败。可能原因：接口不允许浏览器跨域调用，或网络不可达。本地模型请为 Ollama 设置 OLLAMA_ORIGINS=*');
      }
      clearTimeout(timer);

      let body = null;
      try { body = await res.json(); } catch (e) { body = null; }
      if (!res.ok) throw new Error(describeError(res.status, body));

      const choice = body && body.choices && body.choices[0];
      const msg = choice && choice.message;
      const content = msg && msg.content;
      const reasoning = msg && (msg.reasoning_content || msg.reasoning);
      if (!content && (o.noReasoningFallback || !reasoning)) {
        throw new Error('模型未返回有效内容；若为思考型模型，可能是思考超出输出上限，请减少材料或更换模型');
      }
      return content || reasoning;
    }

    // 流式：逐块回调
    let res;
    try {
      res = await fetch(url, {
        method: 'POST', headers: authHeaders(provider),
        body: JSON.stringify(payload), signal: attempt.controller.signal
      });
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('请求已取消');
      throw new Error('网络请求失败，请检查接口地址与网络');
    }
    if (!res.ok) {
      let body = null;
      try { body = await res.json(); } catch (e) { /* ignore */ }
      throw new Error(describeError(res.status, body));
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let full = '';
    let reasoning = '';

    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.indexOf('data:') !== 0) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        try {
          const json = JSON.parse(data);
          const delta = json.choices && json.choices[0] && json.choices[0].delta;
          if (!delta) continue;
          if (delta.content) {
            full += delta.content;
            if (o.onDelta) o.onDelta(delta.content, full);
          } else if (delta.reasoning_content || delta.reasoning) {
            reasoning += delta.reasoning_content || delta.reasoning;
            if (o.onReasoning) o.onReasoning(reasoning);
          }
        } catch (e) { /* 跳过不完整分片 */ }
      }
    }

    if (o.noReasoningFallback) return full;
    return full || reasoning;
  }

  /**
   * 单轮或多轮对话：按接口优先级路由
   * @param {Array} messages OpenAI 格式消息数组
   * @param {Object} opts { temperature, maxTokens, jsonMode, timeout, onDelta, controller, need }
   * @returns {Promise<string>} 助手回复文本
   */
  async function chat(messages, opts) {
    const o = opts || {};
    const need = {};
    if (o.jsonMode) need.json = true;
    if (o.vision || messageNeedsVision(messages)) need.vision = true;
    if (Array.isArray(o.need)) o.need.forEach(function (k) { need[k] = true; });
    // 视觉请求只要求视觉能力；纯文本请求要求对话能力
    if (!need.vision) need.text = true;

    const list = candidates(need);
    if (!list.length) throw new Error('没有可用的模型接口，请到「设置」配置或检测能力');

    const logical = o.controller || new AbortController();
    if (!o.controller) activeController = logical;
    let lastError = null;
    let notified = false;

    try {
      for (let i = 0; i < list.length; i++) {
        const provider = list[i];
        if (logical.signal.aborted) throw new Error('请求已取消');

        let jsonMode = !!(o.jsonMode && !(provider.caps && provider.caps.json === false));
        let attempt = makeAttempt(logical);
        let streamedAny = false;

        while (true) {
          try {
            const reply = await requestOnce(provider, messages, Object.assign({}, o, {
              jsonMode: jsonMode,
              onDelta: o.onDelta
                ? function (piece, acc) { streamedAny = true; return o.onDelta(piece, acc); }
                : undefined
            }), attempt);
            if (typeof o.validate === 'function') {
              try {
                o.validate(reply);
              } catch (ve) {
                const err = new Error(ve.message || '返回内容校验未通过');
                err.validation = true;
                throw err;
              }
            }
            return reply;
          } catch (e) {
            attempt.cleanup();
            if (logical.signal.aborted) throw new Error('请求已取消');
            // 明确不支持 JSON 模式时，换新控制器降级重试同一接口
            if (!e.validation && !streamedAny && jsonMode && /response_format|json_object|unsupported|invalid/i.test(e.message)) {
              jsonMode = false;
              attempt = makeAttempt(logical);
              continue;
            }
            // 返回内容不合规（如非 JSON）同样切到下一个接口，不受是否流式输出影响
            if (streamedAny && !e.validation) throw e;
            lastError = e;
            if (i < list.length - 1 && !notified) {
              notified = true;
              notifySwitch(provider, list[i + 1], e);
            }
            break;
          }
        }
      }
      throw lastError || new Error('所有模型接口均不可用');
    } finally {
      if (activeController === logical) activeController = null;
    }
  }

  /** 要求模型返回 JSON，自动剥离代码围栏并容错解析 */
  async function chatJSON(messages, opts) {
    const o = Object.assign({ jsonMode: true, temperature: 0.2, noReasoningFallback: true }, opts || {});
    const text = await chat(messages, Object.assign({}, o, {
      validate: function (t) {
        if (!t || !t.trim()) {
          throw new Error('模型未返回有效内容；若为思考型模型，可能是思考超出输出上限，请减少材料或更换模型');
        }
        parseJSON(t);
      }
    }));
    return parseJSON(text);
  }

  // 对截断的 JSON 补齐未闭合的括号与引号；只按括号配对补全，不修正内部语法。
  function closeJSON(s) {
    let out = '';
    const stack = [];
    let inStr = false;
    let esc = false;
    for (let i = 0; i < s.length; i++) {
      const c = s.charAt(i);
      out += c;
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') stack.push(c);
      else if (c === '}' || c === ']') {
        if (stack.length && ((c === '}' && stack[stack.length - 1] === '{') || (c === ']' && stack[stack.length - 1] === '['))) stack.pop();
      }
    }
    if (inStr) out += '"';
    for (let i = stack.length - 1; i >= 0; i--) out += stack[i] === '{' ? '}' : ']';
    return out;
  }

  function tryParse(s) {
    const first = s.search(/[[{]/);
    if (first < 0) return null;
    let body = s.slice(first);
    const lastBrace = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'));
    if (lastBrace >= 0 && lastBrace < body.length - 1) body = body.slice(0, lastBrace + 1);
    try { return JSON.parse(body); } catch (e) { /* 继续尝试 */ }
    try { return JSON.parse(closeJSON(body)); } catch (e) { return null; }
  }

  function parseJSON(text) {
    const raw = String(text || '').trim();
    const plain = raw
      .replace(/<think[\s\S]*?<\/think>/gi, '')
      .replace(/<reasoning[\s\S]*?<\/reasoning>/gi, '')
      .trim();
    const attempts = [plain.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()];
    const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
    let m;
    while ((m = fenceRe.exec(plain))) attempts.push(m[1].trim());
    for (let i = 0; i < attempts.length; i++) {
      const parsed = tryParse(attempts[i]);
      if (parsed) return parsed;
    }
    // 说明文字包裹 JSON：从每个 { 或 [ 起点尝试解析，最多 40 个起点
    let tries = 0;
    for (let i = 0; i < plain.length && tries < 40; i++) {
      if (plain.charAt(i) !== '{' && plain.charAt(i) !== '[') continue;
      tries++;
      const parsed = tryParse(plain.slice(i));
      if (parsed) return parsed;
    }
    const preview = raw.replace(/\s+/g, ' ').slice(0, 160);
    throw new Error('模型未按 JSON 格式返回（该接口可能不支持结构化输出），原文片段：' + preview + (raw.length > 160 ? '…' : ''));
  }

  function abort(controller) {
    const c = controller || activeController;
    if (c) {
      c.abort();
      if (activeController === c) activeController = null;
    }
  }

  // ---------- Embedding（用于知识库语义检索，按接口优先级路由）----------

  async function embedOnce(provider, inputs) {
    const url = embedEndpoint(provider);
    if (!url) throw new Error('向量接口地址为空');
    let res;
    try {
      res = await fetch(url, {
        method: 'POST', headers: authHeaders(provider),
        body: JSON.stringify({ model: provider.model, input: inputs })
      });
    } catch (e) {
      throw new Error('向量接口网络请求失败，请检查地址与跨域设置');
    }
    let body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    if (!res.ok) {
      const msg = errorText(body);
      throw new Error(msg || ('向量接口请求失败（HTTP ' + res.status + '）'));
    }
    const rows = body && Array.isArray(body.data) ? body.data : [];
    if (!rows.length) throw new Error('向量接口返回为空');
    rows.sort(function (a, b) { return (a.index || 0) - (b.index || 0); });
    const vectors = rows.map(function (r) { return r.embedding || []; });
    if (!vectors.length || !vectors[0].length) throw new Error('向量接口返回的向量无效');
    return vectors;
  }

  /** 调用 OpenAI 兼容 embeddings 接口，按优先级尝试接口列表 */
  async function embedBatch(inputs) {
    const list = (inputs || []).map(function (x) { return String(x || ''); });
    if (!list.length) return [];
    const cand = candidates({ embed: true });
    if (!cand.length) throw new Error('尚未配置支持向量的接口');
    let lastError = null;
    let notified = false;
    for (let i = 0; i < cand.length; i++) {
      try {
        return await embedOnce(cand[i], list);
      } catch (e) {
        lastError = e;
        if (i < cand.length - 1 && !notified) {
          notified = true;
          notifySwitch(cand[i], cand[i + 1], e);
        }
      }
    }
    throw lastError || new Error('向量接口均不可用');
  }

  async function embed(text) {
    const rows = await embedBatch([text]);
    return rows[0] || [];
  }

  async function test() {
    const reply = await chat([
      { role: 'system', content: '只回复"ok"两个字符。' },
      { role: 'user', content: '连通性测试' }
    ], { maxTokens: 256 });
    return reply;
  }

  // ---------- 能力探测 ----------
  // 仅验证接口是否具备某项能力：最小输入 + max_tokens:1，不读取返回内容。
  // ok=true 支持，false 明确拒绝，null 无法判断（网络/鉴权/限流）。

  const CAP_KEYS = ['text', 'json', 'vision', 'embed'];
  // 64×64 白底 PNG，132 字节；避免极小图片被服务端判为无效请求
  const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAS0lEQVR42u3PMQ0AAAwDoPo33UrYvQQckD4XAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAYHLAMpT0sIcNbcEAAAAAElFTkSuQmCC';

  function probeEndpoint(c, kind) {
    return kind === 'embed' ? embedEndpoint(c) : chatEndpoint(c);
  }

  function probeHeaders(c) {
    return authHeaders(c);
  }

  function probePayload(c, kind) {
    if (kind === 'embed') return { model: c.model, input: ['a'] };
    if (kind === 'json') {
      // JSON 模式要求提示词中包含 json 字样，否则服务端会拒绝
      return {
        model: c.model, messages: [{ role: 'user', content: '请返回 json' }],
        max_tokens: 16, response_format: { type: 'json_object' }
      };
    }
    if (kind === 'vision') {
      return {
        model: c.model,
        messages: [{ role: 'user', content: [
          { type: 'text', text: '?' },
          { type: 'image_url', image_url: { url: TINY_PNG } }
        ] }],
        max_tokens: 16
      };
    }
    return { model: c.model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 };
  }

  async function probeOne(c, kind) {
    const url = probeEndpoint(c, kind);
    if (!url) return { ok: false, error: '未填写接口地址' };
    if (!c.model) return { ok: false, error: '未填写模型名称' };

    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, 15000);
    const started = Date.now();
    let res;
    try {
      res = await fetch(url, {
        method: 'POST', headers: probeHeaders(c),
        body: JSON.stringify(probePayload(c, kind)), signal: controller.signal
      });
    } catch (e) {
      clearTimeout(timer);
      if (e.name === 'AbortError') return { ok: null, error: '请求超时' };
      return { ok: null, error: '网络或跨域不可达' };
    }
    clearTimeout(timer);
    const ms = Date.now() - started;

    let body = null;
    try { body = await res.json(); } catch (e) { /* 非 JSON 响应按错误处理 */ }

    if (res.ok) {
      if (kind === 'embed') {
        const rows = body && Array.isArray(body.data) ? body.data : [];
        return (rows.length && rows[0].embedding)
          ? { ok: true, ms: ms }
          : { ok: false, ms: ms, error: '返回中没有向量数据' };
      }
      const choices = body && Array.isArray(body.choices) ? body.choices : [];
      return choices.length
        ? { ok: true, ms: ms }
        : { ok: false, ms: ms, error: '返回中没有有效结果' };
    }

    const msg = errorText(body);
    if (res.status === 400 || res.status === 404 || res.status === 422) {
      const unsupported = /not support|unsupported|不支持|does not support|cannot input|not available/i.test(msg);
      if (unsupported) {
        if (kind === 'json') return { ok: false, ms: ms, error: '不支持原生 JSON 模式' };
        if (kind === 'vision') return { ok: false, ms: ms, error: '不支持图片输入' };
        if (kind === 'embed') return { ok: false, ms: ms, error: '模型不支持向量或名称有误' };
        return { ok: false, ms: ms, error: msg };
      }
      // 向量接口返回 400/404/422：标准输入仍被拒绝，判定该接口不提供向量能力
      if (kind === 'embed') {
        return { ok: false, ms: ms, error: '接口不提供向量能力' + (msg ? '（' + msg + '）' : '') };
      }
      // 参数或格式类错误不代表能力不存在，保留服务端原文供排查
      return { ok: null, ms: ms, error: msg || describeError(res.status, body) };
    }
    if (res.status === 401 || res.status === 403) return { ok: null, ms: ms, error: '密钥无效或无权限' };
    if (res.status === 429) return { ok: null, ms: ms, error: '请求过于频繁或额度不足' };
    if (res.status === 402) return { ok: null, ms: ms, error: '账户余额不足' };
    return { ok: null, ms: ms, error: describeError(res.status, body) };
  }

  /** 顺序探测四项能力，逐步回调进度；单次请求输入约 1 token、输出上限 1 token */
  async function probeCapabilities(c, onStep) {
    const out = { text: null, json: null, vision: null, embed: null, errors: {}, ms: {} };
    for (let i = 0; i < CAP_KEYS.length; i++) {
      const kind = CAP_KEYS[i];
      if (onStep) onStep(kind, i + 1, CAP_KEYS.length);
      const r = await probeOne(c, kind);
      out[kind] = r.ok;
      out.ms[kind] = r.ms || 0;
      if (r.error) out.errors[kind] = r.error;
    }
    // 对话可用但 /embeddings 返回 404：该服务明确不提供向量能力，避免路由先试错再切换
    if (out.embed === null && out.text === true && /not found|404/i.test(out.errors.embed || '')) {
      out.embed = false;
      out.errors.embed = '接口不提供向量能力（/embeddings 不存在）';
    }
    // 名称含 OCR 的专用模型只承担看图转文字，不参与对话与 JSON 路由
    if (/ocr/i.test(String(c.model || ''))) {
      ['text', 'json'].forEach(function (k) {
        out[k] = false;
        delete out.errors[k];
      });
    }
    // 向量可用但对话类返回 400：该模型为向量专用，非对话/视觉能力
    if (out.embed === true && out.text === null && /400/.test(out.errors.text || '')) {
      out.text = false;
      ['json', 'vision'].forEach(function (k) {
        if (out[k] === null && /400/.test(out.errors[k] || '')) out[k] = false;
      });
      ['text', 'json', 'vision'].forEach(function (k) {
        if (out[k] === false && /400/.test(out.errors[k] || '')) delete out.errors[k];
      });
    }
    out.testedAt = Date.now();
    return out;
  }

  return {
    probeCapabilities: probeCapabilities,
    CAP_KEYS: CAP_KEYS,
    isConfigured: isConfigured,
    chat: chat,
    chatJSON: chatJSON,
    abort: abort,
    test: test,
    parseJSON: parseJSON,
    config: cfg,
    embed: embed,
    embedBatch: embedBatch,
    embeddingConfigured: embeddingConfigured,
    embeddingConfig: embedCfg,
    visionConfigured: visionConfigured,
    capEnabled: capEnabled,
    // 供设置页/调试查看当前路由候选
    candidates: candidates
  };
})();
