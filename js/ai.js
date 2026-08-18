/* =========================================================================
 * ai.js —— 电脑玩家决策 + 性格定义
 *
 * 关键原则（防作弊）：
 *  - decide() 只接收该 AI 能观察到的信息：自己底牌、公共牌、下注历史、
 *    筹码、位置、底池、对手可观察行为画像。
 *  - Monte Carlo 只从「未知牌」中随机抽样，绝不读取真实未来牌或对手底牌。
 *  - AI 随机数使用从 aiSeed 派生的独立 PRNG，与洗牌流完全隔离；
 *    AI 的任何决策都不会调用 deckSeed，故不影响牌堆。
 *
 * 四种性格：A 紧凶 / B 松凶 / C 紧弱 / D 陷阱自适应
 * ========================================================================= */

const AI = (function () {
  'use strict';

  // -------------------- 性格定义 --------------------
  // 参数不直接展示给真人。字段含义见注释。
  const PERSONALITIES = {
    A: {
      key: 'A', nick: '铁手·凯特', avatar: '\u265B', color: '#5b8def',
      persona: '紧凶型职业玩家',
      style: '范围紧、重视位置、主动加注多于跟注、价值下注精准、诈唬平衡',
      openRange: 0.20,        // 开池比例（越大越松）
      callRange: 0.14,
      threeBet: 0.10,
      fourBet: 0.045,
      cbetFreq: 0.68,
      semiBluff: 0.55,
      pureBluff: 0.16,
      slowplay: 0.12,
      checkRaise: 0.10,
      thinValue: 0.55,
      foldToPressure: 0.42,   // 面对压力弃牌倾向（0 顽固 1 易弃）
      potOddsSens: 1.0,       // 对底池赔率敏感度
      stackSens: 0.9,
      tiltFactor: 0.15,       // 情绪波动幅度（越小越冷静）
      noise: 0.06,
      aggression: 0.72
    },
    B: {
      key: 'B', nick: '飓风·罗萨', avatar: '\u265E', color: '#e8724c',
      persona: '松凶型施压者',
      style: '范围宽、频繁抢盲、3-bet 与持续下注多、爱制造大底池、诈唬偏高',
      openRange: 0.36,
      callRange: 0.22,
      threeBet: 0.16,
      fourBet: 0.06,
      cbetFreq: 0.78,
      semiBluff: 0.70,
      pureBluff: 0.30,
      slowplay: 0.08,
      checkRaise: 0.14,
      thinValue: 0.62,
      foldToPressure: 0.30,
      potOddsSens: 0.75,
      stackSens: 0.7,
      tiltFactor: 0.28,
      noise: 0.12,
      aggression: 0.88
    },
    C: {
      key: 'C', nick: '磐石·唐', avatar: '\u265C', color: '#4caf6d',
      persona: '紧弱型生存玩家',
      style: '起手极谨慎、偏好跟注控池、怕在边缘牌打光筹码、面对大注易弃、强牌直接下注',
      openRange: 0.13,
      callRange: 0.20,
      threeBet: 0.045,
      fourBet: 0.02,
      cbetFreq: 0.50,
      semiBluff: 0.28,
      pureBluff: 0.06,
      slowplay: 0.06,
      checkRaise: 0.04,
      thinValue: 0.40,
      foldToPressure: 0.62,
      potOddsSens: 1.2,
      stackSens: 1.2,
      tiltFactor: 0.10,
      noise: 0.05,
      aggression: 0.40
    },
    D: {
      key: 'D', nick: '影者·薇拉', avatar: '\u265D', color: '#a06bd6',
      persona: '陷阱型自适应玩家',
      style: '节奏难测、慢打与过牌加注、强牌不急于加注、依据真人近况建立画像并缓慢切换风格',
      openRange: 0.24,
      callRange: 0.20,
      threeBet: 0.10,
      fourBet: 0.05,
      cbetFreq: 0.60,
      semiBluff: 0.50,
      pureBluff: 0.18,
      slowplay: 0.30,       // 明显更爱慢打
      checkRaise: 0.22,     // 明显更爱过牌加注
      thinValue: 0.52,
      foldToPressure: 0.40,
      potOddsSens: 1.0,
      stackSens: 1.0,
      tiltFactor: 0.18,
      noise: 0.10,
      aggression: 0.60,
      adaptive: true
    }
  };

  function createStrategyState(key) {
    const base = PERSONALITIES[key];
    return {
      key: key,
      // 情绪：随近期输赢在 [-1,1] 间缓慢移动，影响激进度
      tilt: 0,
      recentResults: [],
      // 对真人的画像权重（不同玩家不同）
      profileWeight: key === 'D' ? 1.0 : (key === 'A' ? 0.7 : (key === 'B' ? 0.5 : 0.4)),
      // 陷阱型的当前模式
      mode: 'balanced'
    };
  }

  // 记录一手结果用于情绪波动
  function noteResult(strat, netChips, bigBlind) {
    const norm = netChips / (bigBlind * 20 || 1);
    strat.recentResults.push(norm);
    if (strat.recentResults.length > 10) strat.recentResults.shift();
    // tilt 向近期均值缓慢靠拢
    let m = 0;
    strat.recentResults.forEach(function (r) { m += r; });
    m /= strat.recentResults.length;
    strat.tilt = clamp(strat.tilt * 0.6 + (-m) * 0.4, -1, 1);
    // 负值（近期亏损）-> tilt 上升 -> 略微更激进/更冒失
  }

  // -------------------- 起手牌强度（0..1，粗略） --------------------
  // 用于翻牌前范围判断，不读取任何隐藏信息
  function preflopStrength(hole) {
    const r1 = hole[0].rank, r2 = hole[1].rank;
    const hi = Math.max(r1, r2), lo = Math.min(r1, r2);
    const suited = hole[0].suit === hole[1].suit;
    const pair = r1 === r2;
    const gap = hi - lo;

    let s = 0;
    if (pair) {
      s = 0.5 + (hi - 2) / 12 * 0.5;         // 22..AA -> 0.5..1.0
    } else {
      s = (hi - 2) / 12 * 0.34 + (lo - 2) / 12 * 0.20;
      if (suited) s += 0.09;
      if (gap === 1) s += 0.06;               // 相连
      else if (gap === 2) s += 0.03;
      else if (gap >= 5) s -= 0.05;
      if (hi === 14) s += 0.05;               // 含 A
      if (hi >= 13 && lo >= 10) s += 0.05;    // 高张组合
    }
    return clamp(s, 0, 1);
  }

  // 将原始起手牌强度映射为「顶部百分位」：1.0=最强(约 AA)，0=最弱(72o)
  // 用一条经验曲线把 preflopStrength 的分布拉直，便于用 openRange 直接当作
  // 「打入最强的 X 比例的手牌」。
  function handPercentile(hole) {
    const s = preflopStrength(hole);
    // preflopStrength 大致落在 0.15~1.0；做分段线性拉伸到 0~1
    // 使得约 top 15% 手牌 => percentile >= 0.85
    let pct;
    if (s >= 0.5) {
      // 对子与强牌：0.5..1.0 -> 0.62..1.0
      pct = 0.62 + (s - 0.5) / 0.5 * 0.38;
    } else {
      // 非对子：0.15..0.5 -> 0..0.62
      pct = clamp((s - 0.15) / 0.35, 0, 1) * 0.62;
    }
    return clamp(pct, 0, 1);
  }

  // -------------------- Monte Carlo 胜率 --------------------
  // 仅从未知牌抽样。knownCards = 自己底牌 + 已知公共牌。
  // opponents = 仍在牌局的对手数（他们的底牌未知）。
  function monteCarloEquity(hole, community, opponents, prng, iterations) {
    iterations = iterations || 220;
    const known = hole.concat(community);
    const knownIds = {};
    known.forEach(function (c) { knownIds[c.id] = true; });

    // 构造未知牌堆
    const unknown = [];
    const SUITS = Cards.SUITS;
    for (let s = 0; s < 4; s++) {
      for (let r = 2; r <= 14; r++) {
        const id = SUITS[s] + r;
        if (!knownIds[id]) unknown.push({ rank: r, suit: SUITS[s], id: id });
      }
    }

    let win = 0, tie = 0;
    const needCommunity = 5 - community.length;
    for (let it = 0; it < iterations; it++) {
      // 部分洗牌抽样（不修改原数组：局部 Fisher-Yates 抽前 k 张）
      const pool = unknown.slice();
      const draws = [];
      const need = needCommunity + opponents * 2;
      for (let i = 0; i < need; i++) {
        const j = i + prng.nextInt(pool.length - i);
        const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
        draws.push(pool[i]);
      }
      const board = community.concat(draws.slice(0, needCommunity));
      const heroEval = Evaluator.evaluate7(hole.concat(board));

      let bestOppCmp = -2; // -1 输,0 平,1 我更强 -> 我们记录对手是否超过我
      let heroWins = true;
      let tied = false;
      let di = needCommunity;
      for (let o = 0; o < opponents; o++) {
        const oppHole = [draws[di], draws[di + 1]];
        di += 2;
        const oppEval = Evaluator.evaluate7(oppHole.concat(board));
        const cmp = Evaluator.compareEval(heroEval, oppEval);
        if (cmp < 0) { heroWins = false; tied = false; break; }
        if (cmp === 0) { tied = true; }
      }
      if (heroWins && !tied) win++;
      else if (heroWins && tied) tie++;
    }
    return (win + tie * 0.5) / iterations;
  }

  // -------------------- 听牌 / outs 粗估 --------------------
  function analyzeDraws(hole, community) {
    const cards = hole.concat(community);
    const suitCount = {};
    const rankSet = {};
    cards.forEach(function (c) {
      suitCount[c.suit] = (suitCount[c.suit] || 0) + 1;
      rankSet[c.rank] = true;
    });
    let flushDraw = false, flushComplete = false;
    Object.keys(suitCount).forEach(function (s) {
      if (suitCount[s] === 4) flushDraw = true;
      if (suitCount[s] >= 5) flushComplete = true;
    });
    // 顺子听牌（简化：检测 4 连 / 缺一张）
    const ranks = Object.keys(rankSet).map(Number).sort(function (a, b) { return a - b; });
    let straightDraw = false;
    const expanded = ranks.slice();
    if (rankSet[14]) expanded.unshift(1); // A 当 1
    for (let i = 0; i <= expanded.length - 4; i++) {
      const window = expanded.slice(i, i + 4);
      if (window[3] - window[0] <= 4) { straightDraw = true; break; }
    }
    let outs = 0;
    if (flushDraw) outs += 9;
    if (straightDraw) outs += 4;
    return { flushDraw: flushDraw, flushComplete: flushComplete, straightDraw: straightDraw, outs: outs };
  }

  // -------------------- 主决策 --------------------
  // ctx 提供该 AI 可观察到的全部信息（引擎负责裁剪，绝不含隐藏信息）
  // ctx = {
  //   player, gs(裁剪后), legal(合法动作), community, activeOpponents,
  //   prng(该 AI 独立随机流), humanProfile(可选), bigBlind
  // }
  function decide(ctx) {
    const p = ctx.player;
    const strat = p.strategyState;
    const person = PERSONALITIES[strat.key];
    const legal = ctx.legal;
    const prng = ctx.prng;
    const bb = ctx.bigBlind;
    const community = ctx.community;
    const street = ctx.gs.street;
    const pot = totalPot(ctx.gs);
    const toCall = legal.toCall;

    // 情绪对激进度的有限扰动
    const tiltAdj = strat.tilt * person.tiltFactor;
    const aggression = clamp(person.aggression + tiltAdj + (prng.nextFloat() - 0.5) * person.noise, 0.1, 0.98);

    // 陷阱型：依据真人画像缓慢切换模式
    let effFoldToPressure = person.foldToPressure;
    let effCbet = person.cbetFreq;
    let bluffMod = 1.0;
    if (person.adaptive && ctx.humanProfile && ctx.humanProfile.confident) {
      const hp = ctx.humanProfile;
      // 真人爱跟注 -> 减少诈唬，增加价值；真人爱弃牌 -> 增加诈唬
      if (hp.foldToCbet > 0.55) { bluffMod = 1.35; strat.mode = 'pressure'; }
      else if (hp.riverCall > 0.55 || hp.showdown > 0.35) { bluffMod = 0.7; strat.mode = 'value'; }
      else { strat.mode = 'balanced'; }
    }
    // 其他性格也做轻度画像利用（权重更低）
    if (!person.adaptive && ctx.humanProfile && ctx.humanProfile.confident) {
      const hp = ctx.humanProfile;
      if (hp.foldToCbet > 0.6) bluffMod *= (1 + 0.2 * strat.profileWeight);
      if (hp.riverCall > 0.55) bluffMod *= (1 - 0.15 * strat.profileWeight);
    }

    // ---- 翻牌前 ----
    if (street === 'preflop' && community.length === 0) {
      return preflopDecision(ctx, person, strat, aggression, bluffMod);
    }

    // ---- 翻牌后 ----
    const opponents = Math.max(1, ctx.activeOpponents);
    const equity = monteCarloEquity(p.holeCards, community, opponents, prng, iterationsFor(street));
    const draws = analyzeDraws(p.holeCards, community);

    // 底池赔率
    const potOdds = toCall > 0 ? toCall / (pot + toCall) : 0;
    // SPR
    const spr = pot > 0 ? p.stack / pot : 99;

    // 需求胜率（含隐含赔率的轻度放宽）
    let requiredEquity = potOdds * (2 - person.potOddsSens); // 敏感度高 -> 要求更接近真实赔率
    requiredEquity = clamp(requiredEquity, 0, 0.95);
    // 有听牌时给予隐含赔率折扣
    if (draws.outs >= 8) requiredEquity *= 0.8;

    // 决策：无需跟注（可过牌）
    if (legal.canCheck) {
      // 价值下注 or 半诈唬 or 过牌
      const wantValue = equity > 0.62 && prng.nextFloat() < mix(person.thinValue, aggression);
      const wantSemiBluff = draws.outs >= 8 && prng.nextFloat() < person.semiBluff * bluffMod;
      const wantPureBluff = equity < 0.35 && prng.nextFloat() < person.pureBluff * bluffMod;
      const wantSlowplay = equity > 0.85 && prng.nextFloat() < person.slowplay;

      if (wantSlowplay) {
        return act('check');
      }
      if ((wantValue || wantSemiBluff || wantPureBluff) && legal.canRaise) {
        const size = chooseBetSize(pot, p, legal, prng, person, equity);
        return act('raise', size);
      }
      return act('check');
    }

    // 面对下注：fold / call / raise
    // 过牌加注倾向（若之前过牌被下注）
    const canValueRaise = equity > 0.72;
    const canSemiBluffRaise = draws.outs >= 9 && equity > 0.4;

    // 强牌加注（价值）
    if (legal.canRaise && canValueRaise && prng.nextFloat() < aggression) {
      // 陷阱型强牌可能慢打（只跟注）
      if (person.adaptive && equity > 0.8 && prng.nextFloat() < person.slowplay) {
        return act('call');
      }
      const size = chooseRaiseSize(pot, p, legal, prng, person, equity);
      return act('raise', size);
    }
    // 半诈唬加注
    if (legal.canRaise && canSemiBluffRaise && prng.nextFloat() < person.semiBluff * bluffMod * aggression) {
      const size = chooseRaiseSize(pot, p, legal, prng, person, equity);
      return act('raise', size);
    }
    // 过牌加注（check-raise 概率）—— 这里是面对下注，按 checkRaise 参数模拟
    if (legal.canRaise && equity > 0.6 && prng.nextFloat() < person.checkRaise) {
      const size = chooseRaiseSize(pot, p, legal, prng, person, equity);
      return act('raise', size);
    }

    // 跟注判断：胜率 >= 需求胜率
    if (equity >= requiredEquity) {
      // 但紧弱型面对大注（相对底池）更易弃牌
      const betRatio = pot > 0 ? toCall / pot : 1;
      const pressureFold = effFoldToPressure * clamp(betRatio, 0, 1.5);
      if (equity < requiredEquity + 0.08 && prng.nextFloat() < pressureFold * (1 - equity)) {
        return act('fold');
      }
      // 若跟注额 >= 剩余筹码则为 all-in call
      return act('call');
    }

    // 边缘：偶尔用底池赔率纯诈唬跟注 / 否则弃牌
    if (draws.outs >= 6 && equity >= requiredEquity - 0.06 && prng.nextFloat() < 0.5 * person.potOddsSens) {
      return act('call');
    }
    return act('fold');
  }

  function preflopDecision(ctx, person, strat, aggression, bluffMod) {
    const p = ctx.player;
    const legal = ctx.legal;
    const prng = ctx.prng;
    const pct = handPercentile(p.holeCards);   // 0..1，越大越强
    const toCall = legal.toCall;
    const bb = ctx.bigBlind;
    const pot = totalPot(ctx.gs);
    const raisesBefore = ctx.gs.preflopRaiseCount || 0;

    // 位置系数：后位放宽（0 前位..1 后位）
    const posFactor = ctx.positionFactor != null ? ctx.positionFactor : 0.5;

    // 各类范围（作为「打入最强 X 比例手牌」）；后位扩大范围
    const openRange = clamp(person.openRange * (0.75 + 0.55 * posFactor), 0.03, 0.9);
    const callRange = clamp(person.callRange * (0.85 + 0.4 * posFactor), 0.03, 0.7);
    const threeBetRange = clamp(person.threeBet * (0.8 + 0.5 * posFactor), 0.01, 0.4);
    const fourBetRange = clamp(person.fourBet, 0.005, 0.2);

    // 阈值：进入最强 openRange 比例 => pct 需 >= 1-openRange
    const openThresh = 1 - openRange;
    const callThresh = 1 - callRange;
    const threeBetThresh = 1 - threeBetRange;
    const fourBetThresh = 1 - fourBetRange;

    // 无人加注（可以开池 / 大盲位可过牌）
    if (raisesBefore === 0 && (legal.canCheck || toCall <= bb)) {
      const openBluff = prng.nextFloat() < person.pureBluff * bluffMod * (0.3 + 0.7 * posFactor);
      if (pct >= openThresh || openBluff) {
        if (legal.canRaise) {
          return act('raise', openSize(ctx.gs, p, legal, prng, person));
        }
        return legal.canCheck ? act('check') : act('call');
      }
      // 大盲位免费看牌
      if (legal.canCheck) return act('check');
      // 紧弱型偶尔跛入边缘牌
      if (pct >= callThresh && prng.nextFloat() < (person.aggression < 0.5 ? 0.45 : 0.15)) {
        return act('call');
      }
      return act('fold');
    }

    // 面对加注
    // 4-bet（面对 3-bet+）
    if (raisesBefore >= 2) {
      if (pct >= fourBetThresh && legal.canRaise && prng.nextFloat() < (0.5 + aggression * 0.5)) {
        return act('raise', reRaiseSize(ctx.gs, p, legal, prng, person));
      }
      // 跟注 4bet：需要相当强
      if (pct >= callThresh + (1 - callThresh) * 0.4) return act('call');
      return act('fold');
    }

    // 3-bet（价值，面对开池）
    if (pct >= threeBetThresh && legal.canRaise && prng.nextFloat() < (0.55 + aggression * 0.4)) {
      return act('raise', reRaiseSize(ctx.gs, p, legal, prng, person));
    }
    // 诈唬 3-bet（松凶型更多，后位更多）
    if (legal.canRaise && pct < threeBetThresh && pct > 0.35 &&
        prng.nextFloat() < person.threeBet * 0.6 * bluffMod * (0.4 + 0.6 * posFactor)) {
      return act('raise', reRaiseSize(ctx.gs, p, legal, prng, person));
    }
    // 跟注开池
    const potOdds = toCall / (pot + toCall);
    if (pct >= callThresh || (pct >= callThresh - 0.08 && potOdds < 0.28)) {
      return act('call');
    }
    return act('fold');
  }

  // -------------------- 下注尺度 --------------------
  function iterationsFor(street) {
    if (street === 'flop') return 200;
    if (street === 'turn') return 260;
    if (street === 'river') return 320;
    return 180;
  }

  function openSize(gs, p, legal, prng, person) {
    // 2.2~3.2 BB
    const bb = gs.bigBlind;
    const mult = 2.2 + prng.nextFloat() * (person.aggression) * 1.2;
    let to = Math.round(bb * mult);
    return clampRaiseTo(to, legal);
  }
  function reRaiseSize(gs, p, legal, prng, person) {
    // 3x 上一个下注量左右
    const base = gs.currentBet;
    const mult = 2.6 + prng.nextFloat() * 1.2 * person.aggression;
    let to = Math.round(base * mult);
    return clampRaiseTo(to, legal);
  }
  function chooseBetSize(pot, p, legal, prng, person, equity) {
    // 半/满池，价值牌偏大
    const fracs = [0.33, 0.5, 0.66, 0.8, 1.0];
    let frac = fracs[Math.min(fracs.length - 1, prng.nextInt(fracs.length))];
    if (equity > 0.8) frac = Math.max(frac, 0.66);
    let to = Math.round(p.streetContribution + Math.max(legal.currentBet, 0) + pot * frac);
    // bet 时 currentBet 为 0，简化为 pot*frac 的「下注到」
    to = Math.round(pot * frac);
    if (to < legal.minRaiseTo) to = legal.minRaiseTo;
    return clampRaiseTo(to, legal);
  }
  function chooseRaiseSize(pot, p, legal, prng, person, equity) {
    // 加注到：当前跟注线 + (pot+toCall)*frac
    const fracs = [0.5, 0.66, 0.8, 1.0];
    let frac = fracs[Math.min(fracs.length - 1, prng.nextInt(fracs.length))];
    if (equity > 0.85 && prng.nextFloat() < person.aggression) frac = 1.0;
    const raiseBy = Math.round((pot + legal.toCall) * frac);
    let to = legal.currentBet + Math.max(raiseBy, legal.minRaiseTo - legal.currentBet);
    return clampRaiseTo(to, legal);
  }
  function clampRaiseTo(to, legal) {
    if (to < legal.minRaiseTo) to = legal.minRaiseTo;
    if (to > legal.maxRaiseTo) to = legal.maxRaiseTo;
    return to;
  }

  // -------------------- 工具 --------------------
  function totalPot(gs) {
    let sum = 0;
    if (gs.potList) gs.potList.forEach(function (pt) { sum += pt.amount; });
    // 加上本轮尚未归池的下注
    if (gs.players) gs.players.forEach(function (pl) { sum += (pl.streetContribution || 0); });
    return sum;
  }
  function act(action, amount) {
    return { action: action, amount: amount || 0 };
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function mix(a, b) { return (a + b) / 2; }

  return {
    PERSONALITIES: PERSONALITIES,
    createStrategyState: createStrategyState,
    noteResult: noteResult,
    decide: decide,
    preflopStrength: preflopStrength,
    handPercentile: handPercentile,
    monteCarloEquity: monteCarloEquity,
    analyzeDraws: analyzeDraws
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = AI;
}
