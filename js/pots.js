/* =========================================================================
 * pots.js —— 主池 / 边池计算（分层算法）
 *
 * 输入：players 数组，每人含 totalContribution（本手总投入）与 folded 标记
 * 输出：potList = [ { amount, eligibleIds:[...] }, ... ]，主池在前
 *
 * 分层算法：
 *  1. 收集所有玩家本手总投入 contribution
 *  2. 取所有 >0 的不同投入额，从低到高作为分层边界
 *  3. 每层厚度 = 当前边界 - 上一边界
 *  4. 该层金额 = 厚度 * 「投入 >= 当前边界的玩家数」
 *  5. 该层资格玩家 = 投入 >= 当前边界 且 未弃牌 的玩家
 *  6. 弃牌玩家的投入仍计入池金额，但不获得资格
 *
 * 另外提供 refundUnmatched：把未被任何对手匹配的多余筹码退还。
 * ========================================================================= */

const Pots = (function () {
  'use strict';

  // 计算未匹配退还：某玩家投入超过第二高投入的部分应退回。
  // 返回 { refunds: {playerId: amount}, adjustedContribs: {id: contrib} }
  function computeRefunds(players) {
    const active = players.filter(function (p) { return p.totalContribution > 0; });
    const refunds = {};
    if (active.length <= 1) {
      // 只有一人有投入，全额退还超出 0 的部分（理论上不会发生）
      active.forEach(function (p) { refunds[p.id] = 0; });
      return refunds;
    }
    // 找最高与次高投入
    const contribs = active.map(function (p) { return p.totalContribution; })
      .sort(function (a, b) { return b - a; });
    const highest = contribs[0];
    const secondHighest = contribs[1];
    if (highest > secondHighest) {
      // 只有一个玩家投入最高，超出次高的部分退还给他
      const topPlayers = active.filter(function (p) { return p.totalContribution === highest; });
      if (topPlayers.length === 1) {
        refunds[topPlayers[0].id] = highest - secondHighest;
      }
    }
    return refunds;
  }

  // 构建底池（在退还之后调用；传入的 contribution 应已扣除退还额）
  // players: [{id, totalContribution, folded}]
  function buildPots(players) {
    // 复制投入
    const contribs = {};
    players.forEach(function (p) {
      contribs[p.id] = p.totalContribution || 0;
    });

    // 分层边界
    const levels = Array.from(new Set(
      players.map(function (p) { return p.totalContribution || 0; })
        .filter(function (v) { return v > 0; })
    )).sort(function (a, b) { return a - b; });

    const pots = [];
    let prev = 0;
    for (let i = 0; i < levels.length; i++) {
      const level = levels[i];
      const thickness = level - prev;
      if (thickness <= 0) { prev = level; continue; }

      // 投入 >= level 的玩家参与本层
      const contributors = players.filter(function (p) {
        return (p.totalContribution || 0) >= level;
      });
      const amount = thickness * contributors.length;

      // 资格：投入 >= level 且未弃牌
      const eligible = contributors
        .filter(function (p) { return !p.folded; })
        .map(function (p) { return p.id; });

      pots.push({
        amount: amount,
        eligibleIds: eligible,
        // 记录参与本层出资的所有人（含弃牌），便于调试
        contributorIds: contributors.map(function (p) { return p.id; }),
        level: level
      });
      prev = level;
    }

    // 合并资格集合完全相同的相邻底池（视觉更清爽，但金额不变）
    const merged = [];
    pots.forEach(function (pot) {
      const last = merged[merged.length - 1];
      if (last && sameSet(last.eligibleIds, pot.eligibleIds)) {
        last.amount += pot.amount;
      } else {
        merged.push({
          amount: pot.amount,
          eligibleIds: pot.eligibleIds.slice(),
          contributorIds: pot.contributorIds.slice()
        });
      }
    });

    // 编号
    merged.forEach(function (pot, i) {
      pot.id = i === 0 ? 'main' : ('side' + i);
      pot.label = i === 0 ? '主池' : ('边池' + i);
    });
    return merged;
  }

  function sameSet(a, b) {
    if (a.length !== b.length) return false;
    const sa = a.slice().sort();
    const sb = b.slice().sort();
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return false;
    return true;
  }

  return {
    computeRefunds: computeRefunds,
    buildPots: buildPots,
    sameSet: sameSet
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Pots;
}
