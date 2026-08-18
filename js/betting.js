/* =========================================================================
 * betting.js —— 下注合法性判断
 *
 * 处理无限注德州扑克的下注规则：
 *  - currentBet：本轮当前最高「下注到」金额（相对本轮 streetContribution）
 *  - minimumRaiseIncrement：最小加注幅度（上一次加注的增量，翻牌前初始为大盲）
 *  - Raise to（加注到 X）与 Raise by 的区别 —— 界面统一用「加注到 X」
 *  - 不足完整加注幅度的 All-in 不重新开放已行动玩家的加注权
 *  - 计算某玩家在当前局面下的合法动作及金额边界
 *
 * 约定：所有金额都以「本轮已投入 streetContribution」为基准。
 *   toCall = currentBet - player.streetContribution
 * ========================================================================= */

const Betting = (function () {
  'use strict';

  // 计算某玩家当前可用的合法动作集合
  // gs: gameState；player: 当前行动玩家
  // 返回 { actions:[...], toCall, minRaiseTo, maxRaiseTo, canCheck, allInAmount, reasons:{} }
  function legalActions(gs, player) {
    const toCall = Math.max(0, gs.currentBet - player.streetContribution);
    const stack = player.stack;
    const reasons = {};
    const actions = [];

    const canCheck = toCall === 0;

    // FOLD：任何需要跟注时可弃牌；不需要跟注时弃牌无意义但仍允许（通常隐藏）
    if (toCall > 0) {
      actions.push('fold');
    } else {
      reasons.fold = '无需跟注时通常选择过牌';
    }

    // CHECK
    if (canCheck) {
      actions.push('check');
    } else {
      reasons.check = '有 ' + toCall + ' 需要跟注，不能过牌';
    }

    // CALL
    if (toCall > 0) {
      if (stack > 0) {
        actions.push('call'); // 若 stack < toCall 则为 all-in call
      } else {
        reasons.call = '没有筹码可跟注';
      }
    } else {
      reasons.call = '无需跟注';
    }

    // 加注 / 下注
    // 最小加注到 = currentBet + minimumRaiseIncrement
    // 若当前没有下注（currentBet==0，即本轮首个自愿下注），最小下注到 = minimumRaiseIncrement(=大盲)
    let minRaiseTo;
    if (gs.currentBet === 0) {
      minRaiseTo = gs.bigBlind; // 首次下注最小为一个大盲
    } else {
      minRaiseTo = gs.currentBet + gs.minimumRaiseIncrement;
    }
    // 玩家最多能加注到 = 本轮已投入 + 全部筹码
    const maxRaiseTo = player.streetContribution + stack;

    let canRaise = false;
    if (stack > toCall) {
      // 有余量加注
      // 若 maxRaiseTo 达不到 minRaiseTo，则只能 all-in（不足额加注）
      canRaise = true;
      if (maxRaiseTo < minRaiseTo) {
        // 只能 all-in，且视为不足额加注
        minRaiseTo = maxRaiseTo;
      }
      actions.push('raise');
    } else {
      reasons.raise = '筹码不足以加注';
    }

    // ALL-IN 永远可用（只要有筹码）
    let allInTo = 0;
    if (stack > 0) {
      actions.push('allin');
      allInTo = player.streetContribution + stack;
    }

    return {
      actions: actions,
      toCall: toCall,
      canCheck: canCheck,
      minRaiseTo: minRaiseTo,
      maxRaiseTo: maxRaiseTo,
      allInTo: allInTo,
      canRaise: canRaise,
      currentBet: gs.currentBet,
      reasons: reasons
    };
  }

  // 校验一次加注到 raiseTo 是否合法（不含 all-in 特例的完整加注）
  function isValidRaiseTo(gs, player, raiseTo) {
    const la = legalActions(gs, player);
    if (!la.canRaise) return false;
    if (raiseTo > la.maxRaiseTo) return false;
    // 允许等于 maxRaiseTo（all-in），否则必须 >= minRaiseTo
    if (raiseTo === la.maxRaiseTo) return true;
    return raiseTo >= la.minRaiseTo;
  }

  // 判断一次「加注到 raiseTo」是否构成完整加注（≥ 最小加注幅度）
  // 用于决定是否重新开放已行动玩家的加注权
  function isFullRaise(gs, raiseTo) {
    const increment = raiseTo - gs.currentBet;
    if (gs.currentBet === 0) {
      // 首次下注：达到一个大盲即为完整下注
      return raiseTo >= gs.bigBlind;
    }
    return increment >= gs.minimumRaiseIncrement;
  }

  return {
    legalActions: legalActions,
    isValidRaiseTo: isValidRaiseTo,
    isFullRaise: isFullRaise
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Betting;
}
