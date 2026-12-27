/* 首次启动引导：说明配置顺序与各模块职责，可从设置页重新打开 */

const Guide = (() => {

  const STEPS = [
    {
      title: '1. 配置模型接口',
      body: '在「设置」填写 OpenAI 兼容的 Base URL、API Key 与模型名称。密钥只保存在本机浏览器。AI 生成规划、知识问答与题目解析需要先完成这一步。'
    },
    {
      title: '2. 建立规划',
      body: '在「规划」选择场景模板一键填入目标与周期，或直接导入已有规划。系统按阶段、月、周、日四层拆分任务。'
    },
    {
      title: '3. 执行与记录',
      body: '首页完成任务勾选与快捷打卡，可为打卡项设置跳转链接；「周计划」查看每日安排，「专注」记录分科目学习时长。'
    },
    {
      title: '4. 资料与练习',
      body: '「知识库」支持 PDF、DOCX、PPT、PPTX、图片等格式；图片与扫描件在配置了看图模型时优先由模型识别，否则走浏览器端 OCR。「问 AI」依据资料作答并标注来源；「答题」支持导入题库或从知识库生成题目。'
    },
    {
      title: '5. 数据备份与分享',
      body: '全部数据保存在本机浏览器。更换设备或清理缓存前，在「设置」导出备份。备份文件包含 API Key，禁止外发，否则将导致密钥泄露。对外分享题库或知识库时，仅可导出「内容共享包」，该包不含密钥。浏览器支持安装为 PWA，可离线打开已缓存页面。'
    }
  ];

  function markSeen() {
    if (!Store.data.settings) Store.data.settings = {};
    Store.data.settings.guideSeen = true;
    Store.save();
  }

  function show() {
    if (document.getElementById('guideModal')) return;

    const wrap = document.createElement('div');
    wrap.className = 'modal-center';
    wrap.id = 'guideModal';
    wrap.innerHTML =
      '<div class="modal-dialog guide-dialog">' +
      '<div class="guide-title">经纬使用引导</div>' +
      '<div class="guide-sub">按以下顺序开始，约需一分钟</div>' +
      '<div class="guide-steps">' + STEPS.map(function (s) {
        return '<div class="guide-step"><div class="guide-step-title">' + UI.esc(s.title) + '</div>' +
          '<div class="guide-step-body">' + UI.esc(s.body) + '</div></div>';
      }).join('') + '</div>' +
      '<div class="modal-actions">' +
      '<button class="btn btn-primary" data-act="close">明白了！</button>' +
      '</div></div>';

    document.body.appendChild(wrap);
    requestAnimationFrame(function () { wrap.classList.add('show'); });

    function close() {
      markSeen();
      wrap.classList.remove('show');
      setTimeout(function () { wrap.remove(); }, 240);
    }

    wrap.addEventListener('click', function (e) {
      const act = e.target.getAttribute && e.target.getAttribute('data-act');
      if (act === 'close' || e.target === wrap) close();
    });
  }

  function maybeShow() {
    if (Store.data.settings && Store.data.settings.guideSeen) return;
    show();
  }

  return { show: show, maybeShow: maybeShow };
})();
