/* =========================================================================
 * storage.js —— 本地存档（localStorage + JSON 导入导出）
 *
 *  - 保存/读取整场比赛进度（筹码、按钮、淘汰、统计、≥500 手历史、种子、承诺）
 *  - JSON 文件导入导出（不依赖任何云端）
 *  - 按 handId 搜索、清除全部本地数据
 * ========================================================================= */

const Storage = (function () {
  'use strict';

  const KEY = 'texas_holdem_save_v1';

  function saveLocal(game) {
    try {
      const data = game.serialize();
      localStorage.setItem(KEY, JSON.stringify(data));
      return true;
    } catch (e) {
      console.error('保存失败', e);
      return false;
    }
  }

  function loadLocal(game) {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      return game.load(data);
    } catch (e) {
      console.error('读取失败', e);
      return false;
    }
  }

  function hasLocal() {
    return !!localStorage.getItem(KEY);
  }

  function clearAll() {
    localStorage.removeItem(KEY);
  }

  // 导出为 JSON 文件下载
  function exportJSON(game, filename) {
    const data = game.serialize();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || ('texas_holdem_save_hand' + game.handId + '.json');
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // 从文件读取（返回 Promise<data>）
  function importJSONFile(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        try { resolve(JSON.parse(reader.result)); }
        catch (e) { reject(e); }
      };
      reader.onerror = reject;
      reader.readAsText(file);
    });
  }

  function findHand(game, handId) {
    return game.history.filter(function (h) { return h.handId === Number(handId); })[0] || null;
  }

  return {
    saveLocal: saveLocal,
    loadLocal: loadLocal,
    hasLocal: hasLocal,
    clearAll: clearAll,
    exportJSON: exportJSON,
    importJSONFile: importJSONFile,
    findHand: findHand
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Storage;
}
