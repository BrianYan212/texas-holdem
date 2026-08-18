/* =========================================================================
 * evaluator.js —— 牌型判断（7 选 5）
 *
 * 返回一个可直接数值比较的对象：
 *   { category, tiebreak[], name, cards[] }
 *   category: 9=皇家/同花顺, 8=四条, 7=葫芦, 6=同花, 5=顺子,
 *             4=三条, 3=两对, 2=一对, 1=高牌
 * 比较：先比 category，再逐项比 tiebreak（皆为 rank 数值，14=A）
 *
 * 正确处理：
 *  - A 既可作最大牌，也可用于 A2345（轮子）顺子（此时高牌按 5 计）
 *  - 七张选最佳五张
 *  - 踢脚、两对、葫芦、同花逐张、四条第五张
 * ========================================================================= */

const Evaluator = (function () {
  'use strict';

  const CATEGORY_NAME = {
    9: '同花顺',      // 含皇家同花顺（顺子高牌为 A 时）
    8: '四条',
    7: '葫芦',
    6: '同花',
    5: '顺子',
    4: '三条',
    3: '两对',
    2: '一对',
    1: '高牌'
  };

  // 输入 7 张（或 5..7 张）牌，返回最佳牌型评估
  function evaluate7(cards) {
    if (cards.length <= 5) {
      return evaluate5(cards);
    }
    // 枚举所有 5 张组合，取最佳
    let best = null;
    const n = cards.length;
    const idx = [0, 1, 2, 3, 4];
    // 组合生成（C(7,5)=21，很小）
    const combos = kCombinations(n, 5);
    for (let ci = 0; ci < combos.length; ci++) {
      const combo = combos[ci];
      const five = [cards[combo[0]], cards[combo[1]], cards[combo[2]], cards[combo[3]], cards[combo[4]]];
      const ev = evaluate5(five);
      if (best === null || compareEval(ev, best) > 0) {
        best = ev;
      }
    }
    return best;
  }

  // 预生成 C(n,5) 组合
  const _comboCache = {};
  function kCombinations(n, k) {
    const key = n + '_' + k;
    if (_comboCache[key]) return _comboCache[key];
    const res = [];
    const combo = [];
    (function build(start, depth) {
      if (depth === k) { res.push(combo.slice()); return; }
      for (let i = start; i < n; i++) {
        combo.push(i);
        build(i + 1, depth + 1);
        combo.pop();
      }
    })(0, 0);
    _comboCache[key] = res;
    return res;
  }

  // 评估恰好 5 张牌
  function evaluate5(five) {
    const ranks = five.map(function (c) { return c.rank; });
    const suits = five.map(function (c) { return c.suit; });

    // rank 计数
    const countByRank = {};
    for (let i = 0; i < ranks.length; i++) {
      countByRank[ranks[i]] = (countByRank[ranks[i]] || 0) + 1;
    }
    // [ [rank,count], ... ] 按 count desc, 再 rank desc
    const groups = Object.keys(countByRank).map(function (r) {
      return [parseInt(r, 10), countByRank[r]];
    });
    groups.sort(function (a, b) {
      if (b[1] !== a[1]) return b[1] - a[1];
      return b[0] - a[0];
    });

    const isFlush = suits.every(function (s) { return s === suits[0]; });

    // 顺子判断
    const uniqueRanks = Array.from(new Set(ranks)).sort(function (a, b) { return b - a; });
    let straightHigh = 0; // 顺子最高牌，0 表示不是顺子
    if (uniqueRanks.length === 5) {
      // 普通顺子
      if (uniqueRanks[0] - uniqueRanks[4] === 4) {
        straightHigh = uniqueRanks[0];
      } else if (
        // 轮子 A2345
        uniqueRanks[0] === 14 &&
        uniqueRanks[1] === 5 &&
        uniqueRanks[2] === 4 &&
        uniqueRanks[3] === 3 &&
        uniqueRanks[4] === 2
      ) {
        straightHigh = 5; // A 当 1，顺子高牌为 5
      }
    }

    // 同花顺 / 皇家
    if (isFlush && straightHigh) {
      return mk(9, [straightHigh], five);
    }
    // 四条
    if (groups[0][1] === 4) {
      const quad = groups[0][0];
      const kicker = groups[1][0];
      return mk(8, [quad, kicker], five);
    }
    // 葫芦
    if (groups[0][1] === 3 && groups[1][1] === 2) {
      return mk(7, [groups[0][0], groups[1][0]], five);
    }
    // 同花
    if (isFlush) {
      const sorted = ranks.slice().sort(function (a, b) { return b - a; });
      return mk(6, sorted, five);
    }
    // 顺子
    if (straightHigh) {
      return mk(5, [straightHigh], five);
    }
    // 三条
    if (groups[0][1] === 3) {
      const trips = groups[0][0];
      const kick = groups.slice(1).map(function (g) { return g[0]; })
        .sort(function (a, b) { return b - a; });
      return mk(4, [trips].concat(kick), five);
    }
    // 两对
    if (groups[0][1] === 2 && groups[1][1] === 2) {
      const hp = Math.max(groups[0][0], groups[1][0]);
      const lp = Math.min(groups[0][0], groups[1][0]);
      const kicker = groups[2][0];
      return mk(3, [hp, lp, kicker], five);
    }
    // 一对
    if (groups[0][1] === 2) {
      const pair = groups[0][0];
      const kick = groups.slice(1).map(function (g) { return g[0]; })
        .sort(function (a, b) { return b - a; });
      return mk(2, [pair].concat(kick), five);
    }
    // 高牌
    const sorted = ranks.slice().sort(function (a, b) { return b - a; });
    return mk(1, sorted, five);
  }

  function mk(category, tiebreak, cards) {
    let name = CATEGORY_NAME[category];
    if (category === 9 && tiebreak[0] === 14) name = '皇家同花顺';
    return { category: category, tiebreak: tiebreak, name: name, cards: cards.slice() };
  }

  // 比较两个评估结果：>0 表示 a 更强，=0 平手，<0 表示 b 更强
  function compareEval(a, b) {
    if (a.category !== b.category) return a.category - b.category;
    const la = a.tiebreak, lb = b.tiebreak;
    const n = Math.max(la.length, lb.length);
    for (let i = 0; i < n; i++) {
      const va = la[i] || 0, vb = lb[i] || 0;
      if (va !== vb) return va - vb;
    }
    return 0;
  }

  return {
    evaluate7: evaluate7,
    evaluate5: evaluate5,
    compareEval: compareEval,
    CATEGORY_NAME: CATEGORY_NAME,
    kCombinations: kCombinations
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Evaluator;
}
