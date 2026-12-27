/* 内容共享包：把知识册与题库打包为 .json，供他人导入复用
 * 纯离线交换，不依赖服务端；导入时生成新 ID 避免与现有数据冲突 */

const Share = (() => {

  const FORMAT = 'jingwei-share-v1';

  function bankOptions() {
    return (typeof RagPage !== 'undefined' && RagPage.banks)
      ? RagPage.banks().map(function (b) { return b.name; })
      : [];
  }

  function quizOptions() {
    return (Store.data.quiz.banks || []).map(function (b) { return { id: b.id, name: b.name }; });
  }

  /** 导出一个共享包：选择一个知识册 + 一个题库 */
  function exportPack(bankName, quizBankId) {
    const pack = {
      format: FORMAT,
      exportedAt: new Date().toISOString(),
      knowledge: null,
      quiz: null
    };

    if (bankName) {
      const docs = (Store.data.rag.docs || []).filter(function (d) {
        return (d.bank || '未分类') === bankName;
      });
      const docIds = docs.map(function (d) { return d.id; });
      const chunks = (Store.data.rag.chunks || []).filter(function (c) {
        return docIds.indexOf(c.docId) >= 0;
      });
      pack.knowledge = { bank: bankName, docs: docs, chunks: chunks };
    }

    if (quizBankId) {
      const bank = (Store.data.quiz.banks || []).find(function (b) { return b.id === quizBankId; });
      const questions = (Store.data.quiz.questions || []).filter(function (q) { return q.bankId === quizBankId; });
      if (bank) pack.quiz = { bank: bank, questions: questions };
    }

    if (!pack.knowledge && !pack.quiz) return { ok: false, message: '未选择导出内容，请选择知识册或题库' };

    const filename = '经纬共享包_' + Store.todayStr() + '.json';
    FileIO.download(filename, JSON.stringify(pack, null, 2), 'application/json');
    const size = ((pack.knowledge ? pack.knowledge.docs.length : 0) +
      (pack.quiz ? pack.quiz.questions.length : 0));
    return { ok: true, message: '共享包已导出，含 ' + size + ' 项内容' };
  }

  /** 导入共享包，合并到现有数据，返回统计 */
  function importPack(parsed) {
    const pack = parsed && parsed.data ? parsed.data : parsed;
    if (!pack || pack.format !== FORMAT) {
      return { ok: false, message: '不是有效的经纬共享包' };
    }

    let docsAdded = 0, chunksAdded = 0, qsAdded = 0;
    const suffix = '_' + Date.now().toString(36).slice(-5);

    if (pack.knowledge && Array.isArray(pack.knowledge.docs)) {
      const idMap = {};
      pack.knowledge.docs.forEach(function (d) {
        const newId = Store.uid('doc');
        idMap[d.id] = newId;
        const copy = Object.assign({}, d, { id: newId, bank: (d.bank || '未分类') + '（导入）' });
        if (!Array.isArray(Store.data.rag.docs)) Store.data.rag.docs = [];
        Store.data.rag.docs.push(copy);
        docsAdded++;
      });
      (pack.knowledge.chunks || []).forEach(function (c) {
        const copy = Object.assign({}, c, {
          id: Store.uid('chunk'),
          docId: idMap[c.docId] || c.docId,
          bank: (c.bank || '未分类') + '（导入）'
        });
        if (!Array.isArray(Store.data.rag.chunks)) Store.data.rag.chunks = [];
        Store.data.rag.chunks.push(copy);
        chunksAdded++;
      });
    }

    if (pack.quiz && pack.quiz.bank && Array.isArray(pack.quiz.questions)) {
      const newBankId = Store.uid('bank');
      const newBank = Object.assign({}, pack.quiz.bank, {
        id: newBankId,
        name: (pack.quiz.bank.name || '导入题库') + '（导入）' + suffix.slice(-3)
      });
      if (!Array.isArray(Store.data.quiz.banks)) Store.data.quiz.banks = [];
      Store.data.quiz.banks.push(newBank);
      pack.quiz.questions.forEach(function (q) {
        const copy = Object.assign({}, q, { id: Store.uid('q'), bankId: newBankId });
        if (!Array.isArray(Store.data.quiz.questions)) Store.data.quiz.questions = [];
        Store.data.quiz.questions.push(copy);
        qsAdded++;
      });
    }

    if (!docsAdded && !qsAdded) return { ok: false, message: '共享包中没有可导入的内容' };
    Store.save();
    Store.emit('rag:change', null);
    return {
      ok: true,
      message: '导入完成：' + docsAdded + ' 份文档 / ' + chunksAdded + ' 个片段 / ' + qsAdded + ' 道题',
      docsAdded: docsAdded, chunksAdded: chunksAdded, qsAdded: qsAdded
    };
  }

  function preview(pack) {
    const p = pack && pack.data ? pack.data : pack;
    if (!p || p.format !== FORMAT) return null;
    return {
      knowledge: p.knowledge ? { bank: p.knowledge.bank, docs: (p.knowledge.docs || []).length } : null,
      quiz: p.quiz ? { name: p.quiz.bank && p.quiz.bank.name, count: (p.quiz.questions || []).length } : null
    };
  }

  return {
    FORMAT: FORMAT,
    bankOptions: bankOptions,
    quizOptions: quizOptions,
    exportPack: exportPack,
    importPack: importPack,
    preview: preview
  };
})();
