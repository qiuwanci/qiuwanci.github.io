/* 场景模板：规划生成入口的预置参数，仅提供起点，不锁定用户修改 */

const Scenes = (() => {

  const LIST = [
    {
      key: 'exam',
      name: '考试备考',
      days: 180,
      hours: 2.5,
      goal: '在考试日期前完成全科一轮复习与二轮强化，形成完整的知识体系与错题记录',
      base: '已完成基础课程学习，尚未系统刷题',
      extra: '按科目轮换每日任务；周末安排真题与错题整理，任务须可量化'
    },
    {
      key: 'certificate',
      name: '证书与资格',
      days: 120,
      hours: 2,
      goal: '按考试大纲完成各科目复习并通过目标资格认证',
      base: '尚未系统复习考试大纲内容',
      extra: '笔试前以真题与知识点梳理为主，实操类考试安排固定练习时段'
    },
    {
      key: 'skill',
      name: '技能专项提升',
      days: 150,
      hours: 2,
      goal: '按基础到进阶的顺序完成一项专业技能的系统学习与实操',
      base: '掌握相关基础知识，缺少完整实操经历',
      extra: '每周至少完成一个可验证的实操任务，阶段末形成可展示的项目成果'
    },
    {
      key: 'language',
      name: '语言能力提升',
      days: 150,
      hours: 1.5,
      goal: '提升词汇量、阅读速度与听说读写综合能力，达到目标水平',
      base: '具备基础词汇量，缺少持续训练',
      extra: '每日词汇与精读，周末安排听力、口语与写作；任务须可量化'
    },
    {
      key: 'habit',
      name: '生活与习惯养成',
      days: 90,
      hours: 1,
      goal: '建立稳定的作息、运动与阅读习惯，形成可持续的每日记录',
      base: '作息不规律，缺少稳定记录',
      extra: '以 habit 类任务为主，每条任务须可打卡、可计量，避免空泛表述'
    }
  ];

  function all() {
    return LIST.slice();
  }

  function byKey(key) {
    return LIST.find(function (s) { return s.key === key; }) || null;
  }

  return { all: all, byKey: byKey };
})();
