/* =========================================================================
 * profile.js —— 真人玩家画像系统
 *
 * 统计真人（也可用于任意玩家）最近行为：
 *   VPIP、PFR、3-bet、翻牌 c-bet、面对 c-bet 弃牌率、摊牌率、
 *   河牌跟注倾向、平均下注尺度、all-in 频率、最近 20 / 100 手差异
 *
 * 约束：
 *   - 只记录可观察信息（电脑看不到真人弃牌后的底牌，除非主动展示）
 *   - 样本很少时给出保守（中性）估计，不做极端判断
 *   - 画像仅保存在本地内存/存档
 * ========================================================================= */

const Profiles = (function () {
  'use strict';

  function createProfile(playerId) {
    return {
      playerId: playerId,
      hands: 0,
      vpipCount: 0,      // 主动投入（call/raise，非盲注被动）翻牌前
      pfrCount: 0,       // 翻牌前加注
      threeBetOpp: 0,
      threeBetCount: 0,
      cbetOpp: 0,        // 作为翻牌前加注者、翻牌后有下注机会
      cbetCount: 0,
      faceCbetOpp: 0,
      faceCbetFoldCount: 0,
      wentToShowdown: 0,
      sawRiver: 0,
      riverCallOpp: 0,
      riverCallCount: 0,
      betSizeSamples: [],   // 相对底池的下注尺度
      allinCount: 0,
      // 事件流（记录每手关键动作，用于近 20 / 100 手窗口）
      recentHandFlags: []   // [{vpip, pfr, threeBet, showdown}]
    };
  }

  // 供引擎在每手结束时汇总调用
  function recordHand(profile, flags) {
    profile.hands++;
    if (flags.vpip) profile.vpipCount++;
    if (flags.pfr) profile.pfrCount++;
    if (flags.threeBetOpp) profile.threeBetOpp++;
    if (flags.threeBet) profile.threeBetCount++;
    if (flags.cbetOpp) profile.cbetOpp++;
    if (flags.cbet) profile.cbetCount++;
    if (flags.faceCbetOpp) profile.faceCbetOpp++;
    if (flags.faceCbetFold) profile.faceCbetFoldCount++;
    if (flags.sawRiver) profile.sawRiver++;
    if (flags.showdown) profile.wentToShowdown++;
    if (flags.riverCallOpp) profile.riverCallOpp++;
    if (flags.riverCall) profile.riverCallCount++;
    if (flags.allin) profile.allinCount++;
    if (typeof flags.betSize === 'number') profile.betSizeSamples.push(flags.betSize);
    if (profile.betSizeSamples.length > 200) profile.betSizeSamples.shift();

    profile.recentHandFlags.push({
      vpip: !!flags.vpip, pfr: !!flags.pfr,
      threeBet: !!flags.threeBet, showdown: !!flags.showdown
    });
    if (profile.recentHandFlags.length > 100) profile.recentHandFlags.shift();
  }

  // 平滑比率：样本少时向 0.5*先验收缩，避免极端判断
  function smoothedRate(count, opp, prior, priorWeight) {
    prior = prior == null ? 0.25 : prior;
    priorWeight = priorWeight == null ? 8 : priorWeight;
    if (opp <= 0) return prior;
    return (count + prior * priorWeight) / (opp + priorWeight);
  }

  function summary(profile) {
    const s = {
      hands: profile.hands,
      vpip: smoothedRate(profile.vpipCount, profile.hands, 0.28),
      pfr: smoothedRate(profile.pfrCount, profile.hands, 0.18),
      threeBet: smoothedRate(profile.threeBetCount, profile.threeBetOpp, 0.06),
      cbet: smoothedRate(profile.cbetCount, profile.cbetOpp, 0.55),
      foldToCbet: smoothedRate(profile.faceCbetFoldCount, profile.faceCbetOpp, 0.45),
      showdown: smoothedRate(profile.wentToShowdown, profile.hands, 0.22),
      riverCall: smoothedRate(profile.riverCallCount, profile.riverCallOpp, 0.4),
      allinFreq: smoothedRate(profile.allinCount, profile.hands, 0.03),
      avgBetSize: avg(profile.betSizeSamples, 0.6),
      confident: profile.hands >= 15   // 是否有足够样本
    };

    // 最近 20 手窗口
    const last20 = profile.recentHandFlags.slice(-20);
    s.vpip20 = last20.length ? last20.filter(function (f) { return f.vpip; }).length / last20.length : s.vpip;
    return s;
  }

  function avg(arr, fallback) {
    if (!arr || !arr.length) return fallback;
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += arr[i];
    return sum / arr.length;
  }

  return {
    createProfile: createProfile,
    recordHand: recordHand,
    summary: summary,
    smoothedRate: smoothedRate
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Profiles;
}
