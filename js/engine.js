/* =========================================================================
 * engine.js —— 游戏状态机（无限注五人德州扑克核心）
 *
 * 负责：
 *  - 座位/盲注/按钮轮转（含淘汰跳过、单挑特殊处理）
 *  - 每手固定牌堆：生成 128 位种子 -> 派生 deckSeed/aiSeed -> 洗牌 -> SHA-256 承诺
 *  - 四阶段行动流转（preflop/flop/turn/river/showdown）
 *  - 下注合法性（委托 Betting）、底池分层（委托 Pots）、牌型比较（委托 Evaluator）
 *  - 结算、退还、奇数筹码分配
 *  - 记录 handId / seed / 牌堆 / 承诺 / 行动时间线（最近 ≥500 手，种子不重复）
 *  - AI 决策只接收裁剪后的可观察信息
 *
 * 引擎不直接操作 DOM；通过 emit(event, payload) 通知 UI。
 * ========================================================================= */

const Engine = (function () {
  'use strict';

  const START_STACK = 100;
  const SMALL_BLIND = 1;
  const BIG_BLIND = 2;
  const HISTORY_KEEP = 600; // 保留 ≥500 手

  function createGame(options) {
    options = options || {};
    const listeners = {};
    let handRequest = 0;

    const game = {
      players: [],
      buttonIndex: 0,
      handId: 0,
      smallBlind: options.smallBlind || SMALL_BLIND,
      bigBlind: options.bigBlind || BIG_BLIND,
      startStack: options.startStack || START_STACK,
      history: [],          // 最近 ≥500 手完整记录
      usedSeeds: {},        // 去重
      usedDeckOrders: {},   // 去重（可选）
      gs: null,             // 当前手 gameState
      autoMode: false,
      teaching: options.teaching || false,
      thinkTime: (typeof options.thinkTime === 'number') ? options.thinkTime : 2000,
      humanProfile: null,
      onEvent: null
    };

    // -------------------- 事件 --------------------
    game.on = function (evt, cb) {
      (listeners[evt] = listeners[evt] || []).push(cb);
    };
    function emit(evt, payload) {
      (listeners[evt] || []).forEach(function (cb) {
        try { cb(payload); } catch (e) { console.error(e); }
      });
      if (game.onEvent) game.onEvent(evt, payload);
    }
    game._emit = emit;

    // -------------------- 初始化玩家 --------------------
    game.init = function () {
      handRequest++;
      game.gs = null;
      const aiKeys = ['A', 'B', 'C', 'D'];
      game.players = [];
      // 座位 0 = 真人
      game.players.push(makePlayer('you', '你', 'human', game.startStack));
      for (let i = 0; i < 4; i++) {
        const per = AI.PERSONALITIES[aiKeys[i]];
        const pl = makePlayer('ai' + aiKeys[i], per.nick, 'ai', game.startStack);
        pl.aiKey = aiKeys[i];
        pl.avatar = per.avatar;
        pl.color = per.color;
        pl.persona = per.persona;
        pl.style = per.style;
        pl.strategyState = AI.createStrategyState(aiKeys[i]);
        game.players.push(pl);
      }
      game.buttonIndex = 0;
      game.handId = 0;
      game.humanProfile = Profiles.createProfile('you');
      emit('init', { players: game.players });
    };

    function makePlayer(id, name, type, stack) {
      return {
        id: id, name: name, type: type,
        stack: stack,
        holeCards: [],
        folded: false,
        allIn: false,
        streetContribution: 0,
        totalContribution: 0,
        eligiblePotIds: [],
        hasActedThisRound: false,
        eliminated: false,
        statistics: { handsWon: 0, handsPlayed: 0, net: 0, biggestPot: 0 },
        sessionStartStack: stack,
        // AI 专用
        aiKey: null,
        strategyState: null
      };
    }

    // -------------------- 座位辅助 --------------------
    function alivePlayers() {
      return game.players.filter(function (p) { return !p.eliminated && p.stack >= 0 && !p.eliminatedFlag; });
    }
    function activeSeatIndices() {
      const idx = [];
      game.players.forEach(function (p, i) { if (!p.eliminated) idx.push(i); });
      return idx;
    }
    function nextAliveIndex(from) {
      const n = game.players.length;
      for (let step = 1; step <= n; step++) {
        const i = (from + step) % n;
        if (!game.players[i].eliminated) return i;
      }
      return from;
    }

    // -------------------- 开始新的一手 --------------------
    game.startHand = async function () {
      const active = activeSeatIndices();
      if (active.length < 2) {
        emit('gameOver', { winner: game.players[active[0]] });
        return null;
      }
      const request = ++handRequest;
      game.handId++;

      // 1) 生成唯一 128 位种子（去重）
      let seed;
      let guard = 0;
      do {
        seed = RNG.generateSeed128();
        guard++;
      } while (game.usedSeeds[seed] && guard < 50);
      game.usedSeeds[seed] = true;

      // 2) 派生子种子
      const derived = RNG.deriveAll(seed, 4);

      // 3) 洗牌（确定性）
      const deck = Cards.shuffledDeckFromSeed(derived.deckSeed);
      const deckStr = Cards.serializeDeck(deck);
      game.usedDeckOrders[deckStr] = (game.usedDeckOrders[deckStr] || 0) + 1;

      // 4) 承诺哈希
      const commitmentInput = 'handId:' + game.handId + '|seed:' + seed + '|deck:' + deckStr;
      const commitment = await RNG.sha256Hex(commitmentInput);
      if (request !== handRequest) return null;

      // 位置计算
      const positions = computePositions(active, game.buttonIndex);

      // 重置玩家本手状态
      game.players.forEach(function (p) {
        p.holeCards = [];
        p.folded = false;
        p.allIn = false;
        p.streetContribution = 0;
        p.totalContribution = 0;
        p.eligiblePotIds = [];
        p.hasActedThisRound = false;
        p._handFlags = { vpip: false, pfr: false, threeBet: false, threeBetOpp: false,
          cbet: false, cbetOpp: false, faceCbetOpp: false, faceCbetFold: false,
          sawRiver: false, showdown: false, riverCall: false, riverCallOpp: false,
          allin: false, betSize: null };
      });

      // 5) 建立 gameState
      const gs = {
        handId: game.handId,
        seed: seed,
        derivedSeeds: derived,
        deck: deck,
        deckString: deckStr,
        deckCommitment: commitment,
        commitmentInput: commitmentInput,
        street: 'preflop',
        buttonIndex: game.buttonIndex,
        positions: positions,      // {sb, bb, utg, ...}
        currentPlayerIndex: -1,
        currentBet: 0,
        minimumRaiseIncrement: game.bigBlind,
        smallBlind: game.smallBlind,
        bigBlind: game.bigBlind,
        potList: [],
        pendingRefunds: {},
        communityCards: [],
        players: game.players,
        actionHistory: [],
        deckIndex: 0,             // 发牌指针
        handComplete: false,
        preflopRaiseCount: 0,
        lastAggressorIndex: -1,
        aiPrngs: {},
        result: null
      };
      game.gs = gs;

      // 为每个 AI 创建独立 PRNG（与洗牌流隔离）
      ['A', 'B', 'C', 'D'].forEach(function (k) {
        gs.aiPrngs[k] = RNG.prngFromSeedHex(derived['aiSeed' + k]);
      });

      // 6) 发底牌（每人 2 张，标准发牌顺序：从 SB 开始逐张两轮）
      dealHoleCards(gs, positions);

      // 7) 下盲注
      postBlinds(gs, positions);

      emit('handStart', {
        handId: gs.handId,
        commitment: commitment,
        positions: positions,
        buttonIndex: game.buttonIndex
      });

      // 设置首个行动者（大盲后一位 = UTG）
      gs.currentPlayerIndex = firstToActPreflop(gs, positions);
      gs.lastAggressorIndex = positions.bb; // 大盲视为初始完整下注
      emit('street', { street: 'preflop', gs: gs });
      advanceToActor(gs);
      return gs;
    };

    // 发底牌：从 SB 开始，每人一张，两轮
    function dealHoleCards(gs, positions) {
      const order = actingOrderFromSB(gs, positions);
      for (let round = 0; round < 2; round++) {
        for (let i = 0; i < order.length; i++) {
          const p = game.players[order[i]];
          p.holeCards.push(gs.deck[gs.deckIndex++]);
        }
      }
    }

    // 从 SB 起顺时针的活跃座位顺序
    function actingOrderFromSB(gs, positions) {
      const order = [];
      const n = game.players.length;
      let i = positions.sb;
      for (let c = 0; c < n; c++) {
        if (!game.players[i].eliminated) order.push(i);
        i = (i + 1) % n;
      }
      return order;
    }

    function postBlinds(gs, positions) {
      const sbP = game.players[positions.sb];
      const bbP = game.players[positions.bb];
      const sbAmt = Math.min(game.smallBlind, sbP.stack);
      const bbAmt = Math.min(game.bigBlind, bbP.stack);
      commitChips(gs, positions.sb, sbAmt);
      commitChips(gs, positions.bb, bbAmt);
      gs.currentBet = game.bigBlind;
      gs.minimumRaiseIncrement = game.bigBlind;
      gs.actionHistory.push({ type: 'blind', playerIndex: positions.sb, amount: sbAmt, label: '小盲', street: 'preflop' });
      gs.actionHistory.push({ type: 'blind', playerIndex: positions.bb, amount: bbAmt, label: '大盲', street: 'preflop' });
      if (sbP.stack === 0) sbP.allIn = true;
      if (bbP.stack === 0) bbP.allIn = true;
    }

    function commitChips(gs, playerIndex, amount) {
      const p = game.players[playerIndex];
      const pay = Math.min(amount, p.stack);
      p.stack -= pay;
      p.streetContribution += pay;
      p.totalContribution += pay;
      if (p.stack === 0) p.allIn = true;
      return pay;
    }

    // -------------------- 位置计算 --------------------
    function computePositions(activeIdx, buttonIndex) {
      // activeIdx 为按座位号升序的活跃玩家索引
      const n = game.players.length;
      // 确保 button 落在活跃玩家上
      let btn = buttonIndex;
      if (game.players[btn].eliminated) {
        btn = nextAliveIndex(btn);
      }
      const alive = [];
      let i = btn;
      for (let c = 0; c < n; c++) {
        if (!game.players[i].eliminated) alive.push(i);
        i = (i + 1) % n;
      }
      // alive[0] = button
      const pos = { button: alive[0] };
      if (alive.length === 2) {
        // 单挑：按钮=小盲，另一个=大盲
        pos.sb = alive[0];
        pos.bb = alive[1];
        pos.heads = true;
      } else {
        pos.sb = alive[1];
        pos.bb = alive[2];
        pos.utg = alive[3 % alive.length];
        pos.heads = false;
      }
      pos.order = alive;
      return pos;
    }

    function firstToActPreflop(gs, positions) {
      if (positions.heads) {
        // 单挑翻牌前：按钮（=小盲）先行动
        return positions.button;
      }
      // 多人：大盲后一位
      return nextAliveIndex(positions.bb);
    }
    function firstToActPostflop(gs, positions) {
      if (positions.heads) {
        // 单挑翻牌后：大盲（非按钮）先行动
        return positions.bb;
      }
      // 多人：按钮后第一个仍在牌局的玩家（从小盲位起）
      let i = positions.sb;
      const n = game.players.length;
      for (let c = 0; c < n; c++) {
        const p = game.players[i];
        if (!p.eliminated && !p.folded && !p.allIn) return i;
        i = (i + 1) % n;
      }
      // 全部 all-in
      return -1;
    }

    // -------------------- 行动推进 --------------------
    // 找到下一个需要行动的玩家；若本轮结束则进入下一阶段
    function advanceToActor(gs) {
      if (gs.handComplete) return;

      // 仅剩一名未弃牌 -> 立即结束
      const notFolded = game.players.filter(function (p) { return !p.eliminated && !p.folded; });
      if (notFolded.length === 1) {
        return finishHand(gs);
      }

      // 检查本轮是否结束
      if (isBettingRoundComplete(gs)) {
        return nextStreet(gs);
      }

      // 找到下一个可行动玩家
      let idx = gs.currentPlayerIndex;
      idx = findNextToAct(gs, idx);
      if (idx === -1) {
        // 无人可行动 -> 进入下一阶段（可能全 all-in）
        return nextStreet(gs);
      }
      gs.currentPlayerIndex = idx;
      const p = game.players[idx];
      const legal = Betting.legalActions(gs, p);

      emit('actorChanged', { playerIndex: idx, player: p, legal: legal, gs: gs });

      if (p.type === 'ai') {
        // AI 决策（异步以便 UI 有节奏）
        scheduleAIDecision(gs, idx, legal);
      } else if (game.autoMode) {
        // 自动模拟：真人座位由内置策略代打（仅用于随机性测试，不读隐藏信息）
        autoHumanDecision(gs, idx, legal);
      } else {
        // 等待真人通过 game.humanAction 输入
        emit('awaitHuman', { playerIndex: idx, legal: legal, gs: gs });
      }
    }

    // 自动模拟时代替真人的简单策略（复用 AI 决策，性格随机）
    function autoHumanDecision(gs, idx, legal) {
      const p = game.players[idx];
      if (!p._autoPrng) {
        // 从本手 deckSeed 再派生一个独立流，避免影响 AI/牌堆
        p._autoPrng = RNG.prngFromSeedHex(RNG.deriveSeedHex(gs.seed, 'autohuman'));
      }
      // 借用一个中性性格做决策
      if (!p.strategyState) p.strategyState = AI.createStrategyState('A');
      const ctx = buildAIContext(gs, p, legal);
      ctx.prng = p._autoPrng;
      ctx.player = p;
      const decision = AI.decide(ctx);
      applyAction(gs, idx, decision.action, decision.amount, false);
    }

    function findNextToAct(gs, fromIndex) {
      const n = game.players.length;
      for (let step = 1; step <= n; step++) {
        const i = (fromIndex + step) % n;
        const p = game.players[i];
        if (p.eliminated || p.folded || p.allIn) continue;
        // 需要行动条件：未行动，或本轮投入 < currentBet
        if (!p.hasActedThisRound || p.streetContribution < gs.currentBet) {
          return i;
        }
      }
      return -1;
    }

    function isBettingRoundComplete(gs) {
      const inHand = game.players.filter(function (p) { return !p.eliminated && !p.folded; });
      if (inHand.length <= 1) return true;
      const canAct = inHand.filter(function (p) { return !p.allIn; });
      if (canAct.length === 0) return true; // 全 all-in
      // 若只剩一人能行动，且他已匹配 currentBet 或本轮无人下注但他已行动
      for (let k = 0; k < canAct.length; k++) {
        const p = canAct[k];
        if (!p.hasActedThisRound) return false;
        if (p.streetContribution < gs.currentBet) return false;
      }
      return true;
    }

    // -------------------- AI 决策调度 --------------------
    function scheduleAIDecision(gs, idx, legal) {
      const p = game.players[idx];
      // 构造裁剪后的可观察上下文（严格不含隐藏信息）
      const ctx = buildAIContext(gs, p, legal);
      // 思考时间：默认约 2 秒，带自然浮动；自动模拟(autoMode)无延迟
      // 基础 thinkTime 可通过 game.thinkTime 配置（毫秒）
      const base = (typeof game.thinkTime === 'number') ? game.thinkTime : 2000;
      const jitter = Math.floor((gs.aiPrngs[p.aiKey].nextFloat() - 0.5) * base * 0.4); // ±20%
      const delay = game.autoMode ? 0 : Math.max(400, base + jitter);
      const run = function () {
        if (gs !== game.gs || gs.handComplete) return;
        // 若局面已变化（该玩家已非当前行动者），放弃这次调度
        if (gs.currentPlayerIndex !== idx) return;
        const decision = AI.decide(ctx);
        applyAction(gs, idx, decision.action, decision.amount, true);
      };
      if (delay > 0) {
        // 先通知 UI 进入「思考中」状态，再延迟落子
        emit('aiThinking', { playerIndex: idx, player: p, gs: gs });
        setTimeout(run, delay);
      } else {
        run();
      }
    }

    // 关键防作弊：只暴露该 AI 能观察到的信息
    function buildAIContext(gs, aiPlayer, legal) {
      // 裁剪 gameState：不含其他玩家 holeCards、不含 deck、不含 seed
      const publicPlayers = game.players.map(function (p) {
        return {
          id: p.id, name: p.name, type: p.type,
          stack: p.stack, folded: p.folded, allIn: p.allIn,
          streetContribution: p.streetContribution,
          totalContribution: p.totalContribution,
          eliminated: p.eliminated,
          isSelf: p.id === aiPlayer.id
          // 注意：没有 holeCards
        };
      });
      const safeGs = {
        handId: gs.handId,
        street: gs.street,
        buttonIndex: gs.buttonIndex,
        currentBet: gs.currentBet,
        minimumRaiseIncrement: gs.minimumRaiseIncrement,
        smallBlind: gs.smallBlind,
        bigBlind: gs.bigBlind,
        potList: gs.potList.map(function (pt) { return { amount: pt.amount, eligibleIds: pt.eligibleIds.slice() }; }),
        communityCards: gs.communityCards.slice(),
        players: publicPlayers,
        actionHistory: gs.actionHistory.slice(),
        preflopRaiseCount: gs.preflopRaiseCount
      };
      const activeOpponents = game.players.filter(function (p) {
        return !p.eliminated && !p.folded && p.id !== aiPlayer.id;
      }).length;

      // 位置系数：0 前位 .. 1 后位
      const positionFactor = computePositionFactor(gs, aiPlayer);

      return {
        player: aiPlayer,                 // 含自己的 holeCards（合法）
        gs: safeGs,
        legal: legal,
        community: gs.communityCards.slice(),
        activeOpponents: activeOpponents,
        prng: gs.aiPrngs[aiPlayer.aiKey], // 独立随机流
        humanProfile: Profiles.summary(game.humanProfile),
        bigBlind: gs.bigBlind,
        positionFactor: positionFactor
      };
    }

    function computePositionFactor(gs, player) {
      const order = gs.positions.order; // 从按钮开始
      const myPos = order.indexOf(game.players.indexOf(player));
      if (myPos < 0) return 0.5;
      // 按钮(order[0])为最后位=1，UTG 附近为 0
      return order.length <= 1 ? 0.5 : 1 - (myPos / (order.length - 1));
    }

    // -------------------- 应用一个动作 --------------------
    // fromAI 用于统计标记
    game.humanAction = function (action, amount) {
      const gs = game.gs;
      if (!gs || gs.handComplete) return;
      if (game.players[gs.currentPlayerIndex].type !== 'human') return;
      applyAction(gs, gs.currentPlayerIndex, action, amount, false);
    };

    function applyAction(gs, idx, action, amount, fromAI) {
      const p = game.players[idx];
      const legal = Betting.legalActions(gs, p);
      const flags = p._handFlags;
      let logAmount = 0;
      let label = '';

      // 机会标记（在动作发生前，根据当前局面判定）
      if (gs.street === 'preflop') {
        // 面对一个加注（currentBet > 大盲）且尚未有人 3bet -> 这是 3bet 机会
        if (gs.preflopRaiseCount === 1 && legal.canRaise) {
          flags.threeBetOpp = true;
        }
      }

      if (action === 'fold') {
        p.folded = true;
        label = '弃牌';
        if (gs.street === 'preflop' && gs.currentBet > gs.bigBlind && p.id !== 'you') {
          // 记录对手施压弃牌信息可在 profile 里
        }
        // 面对 c-bet 弃牌统计（真人）
        if (p.id === 'you' && gs._facingCbet) { flags.faceCbetOpp = true; flags.faceCbetFold = true; }

      } else if (action === 'check') {
        label = '过牌';
        // 无操作

      } else if (action === 'call') {
        const toCall = Math.min(legal.toCall, p.stack);
        logAmount = commitChips(gs, idx, toCall);
        label = (p.stack === 0) ? '跟注All-in' : '跟注';
        if (p.stack === 0) { p.allIn = true; flags.allin = true; }
        if (gs.street === 'preflop') flags.vpip = true;
        if (gs.street === 'river') { flags.riverCallOpp = true; flags.riverCall = true; }
        if (p.id === 'you' && gs._facingCbet) { flags.faceCbetOpp = true; }

      } else if (action === 'raise') {
        // amount = 加注到（raise to）
        let raiseTo = amount;
        if (raiseTo < legal.minRaiseTo) raiseTo = legal.minRaiseTo;
        if (raiseTo > legal.maxRaiseTo) raiseTo = legal.maxRaiseTo;
        const need = raiseTo - p.streetContribution;
        const isFull = Betting.isFullRaise(gs, raiseTo);
        logAmount = commitChips(gs, idx, need);
        // 更新 currentBet 与最小加注幅度
        if (isFull) {
          gs.minimumRaiseIncrement = raiseTo - gs.currentBet;
          gs.lastAggressorIndex = idx;
          // 完整加注：重新开放其他玩家加注权
          reopenAction(gs, idx);
        } else {
          // 不足额 all-in：不重新开放已行动玩家的加注权
          // 但仍提高 currentBet（其他未行动玩家仍可行动）
        }
        gs.currentBet = Math.max(gs.currentBet, raiseTo);
        label = (p.stack === 0 ? 'All-in 加注到 ' : '加注到 ') + raiseTo;
        if (p.stack === 0) { p.allIn = true; flags.allin = true; }
        if (gs.street === 'preflop') {
          flags.vpip = true; flags.pfr = true;
          const wasCount = gs.preflopRaiseCount;
          gs.preflopRaiseCount++;
          // 若加注前已有一次加注(即面对开池)，这次即为 3bet
          if (wasCount === 1) { flags.threeBet = true; }
        } else {
          // c-bet 标记（翻牌且此人为翻牌前最后加注者）
          if (gs.street === 'flop') { flags.cbetOpp = true; flags.cbet = true; }
        }

      } else if (action === 'allin') {
        const allInAmt = p.stack;
        const raiseTo = p.streetContribution + allInAmt;
        const isRaise = raiseTo > gs.currentBet;
        const isFull = isRaise && Betting.isFullRaise(gs, raiseTo);
        logAmount = commitChips(gs, idx, allInAmt);
        p.allIn = true;
        flags.allin = true;
        if (isRaise) {
          if (isFull) {
            gs.minimumRaiseIncrement = raiseTo - gs.currentBet;
            gs.lastAggressorIndex = idx;
            reopenAction(gs, idx);
          }
          gs.currentBet = Math.max(gs.currentBet, raiseTo);
          if (gs.street === 'preflop') {
            flags.vpip = true; flags.pfr = true; gs.preflopRaiseCount++;
          }
          label = 'All-in 加注到 ' + raiseTo;
        } else {
          label = 'All-in 跟注';
          if (gs.street === 'preflop') flags.vpip = true;
        }
      }

      p.hasActedThisRound = true;

      gs.actionHistory.push({
        type: action, playerIndex: idx, playerName: p.name,
        amount: logAmount, raiseTo: (action === 'raise' || action === 'allin') ? (p.streetContribution) : undefined,
        label: label, street: gs.street,
        stackAfter: p.stack, potAfter: currentTotalPot(gs)
      });

      emit('action', {
        playerIndex: idx, action: action, amount: logAmount,
        label: label, gs: gs
      });

      // 继续推进
      advanceToActor(gs);
    }

    // 完整加注后，除加注者外所有未弃牌未 all-in 玩家需要重新行动
    function reopenAction(gs, raiserIdx) {
      game.players.forEach(function (p, i) {
        if (i === raiserIdx) return;
        if (p.eliminated || p.folded || p.allIn) return;
        p.hasActedThisRound = false;
      });
    }

    function currentTotalPot(gs) {
      let sum = 0;
      gs.potList.forEach(function (pt) { sum += pt.amount; });
      game.players.forEach(function (p) { sum += p.streetContribution; });
      return sum;
    }

    // -------------------- 进入下一阶段 --------------------
    function nextStreet(gs) {
      if (gs !== game.gs || gs.handComplete) return;
      // 把本轮下注归集到底池（重建 potList）
      collectToPots(gs);

      // 重置本轮
      game.players.forEach(function (p) {
        p.streetContribution = 0;
        p.hasActedThisRound = false;
      });
      gs.currentBet = 0;
      gs.minimumRaiseIncrement = gs.bigBlind;

      const order = ['preflop', 'flop', 'turn', 'river', 'showdown'];
      const curIdx = order.indexOf(gs.street);
      const next = order[curIdx + 1];

      // 若仅剩一名未弃牌，直接结束
      const notFolded = game.players.filter(function (p) { return !p.eliminated && !p.folded; });
      if (notFolded.length === 1) return finishHand(gs);

      // 若所有仍在牌局玩家都 all-in（不足 2 人能行动）-> 直接发完公共牌到摊牌
      const canAct = notFolded.filter(function (p) { return !p.allIn; });
      const runOut = canAct.length <= 1;

      if (next === 'flop') {
        burn(gs);
        gs.communityCards.push(gs.deck[gs.deckIndex++]);
        gs.communityCards.push(gs.deck[gs.deckIndex++]);
        gs.communityCards.push(gs.deck[gs.deckIndex++]);
        gs.street = 'flop';
        gs._facingCbet = true;
      } else if (next === 'turn') {
        burn(gs);
        gs.communityCards.push(gs.deck[gs.deckIndex++]);
        gs.street = 'turn';
        gs._facingCbet = false;
      } else if (next === 'river') {
        burn(gs);
        gs.communityCards.push(gs.deck[gs.deckIndex++]);
        gs.street = 'river';
        game.players.forEach(function (p) { if (!p.folded && !p.eliminated) p._handFlags.sawRiver = true; });
      } else {
        return finishHand(gs);
      }

      emit('street', { street: gs.street, community: gs.communityCards.slice(), gs: gs });

      if (runOut) {
        // 无需行动，继续发下一街直到摊牌
        // 用短延迟让 UI 展示
        const cont = function () { nextStreet(gs); };
        if (game.autoMode) cont();
        else setTimeout(cont, 500);
        return;
      }

      // 设定首个行动者
      gs.currentPlayerIndex = firstToActPostflop(gs, gs.positions);
      if (gs.currentPlayerIndex === -1) {
        const cont = function () { nextStreet(gs); };
        if (game.autoMode) cont(); else setTimeout(cont, 400);
        return;
      }
      // 让首个行动者「回退一格」以便 advanceToActor 正确定位
      gs.currentPlayerIndex = prevAliveForAct(gs, gs.currentPlayerIndex);
      advanceToActor(gs);
    }

    function prevAliveForAct(gs, idx) {
      const n = game.players.length;
      return (idx - 1 + n) % n;
    }

    function burn(gs) {
      // 烧一张牌（保持真实发牌顺序，从牌堆消耗）
      gs.deckIndex++;
    }

    // 把当前所有 streetContribution + 之前累积构建为底池
    function collectToPots(gs) {
      // 直接用 totalContribution 重建整套底池（含退还）
      rebuildPots(gs);
    }

    function rebuildPots(gs) {
      // 1) 计算未匹配退还
      const refunds = Pots.computeRefunds(game.players.filter(function (p) { return !p.eliminated; }));
      // 应用退还：从 totalContribution 扣除并返还筹码
      Object.keys(refunds).forEach(function (id) {
        const amt = refunds[id];
        if (amt > 0) {
          const p = playerById(id);
          p.stack += amt;
          p.totalContribution -= amt;
          gs.pendingRefunds[id] = (gs.pendingRefunds[id] || 0) + amt;
          gs.actionHistory.push({ type: 'refund', playerIndex: game.players.indexOf(p), amount: amt, label: '退还未匹配 ' + amt, street: gs.street });
        }
      });
      // 2) 构建底池
      const potPlayers = game.players
        .filter(function (p) { return !p.eliminated; })
        .map(function (p) { return { id: p.id, totalContribution: p.totalContribution, folded: p.folded }; });
      gs.potList = Pots.buildPots(potPlayers);
      // 更新玩家资格
      game.players.forEach(function (p) { p.eligiblePotIds = []; });
      gs.potList.forEach(function (pot) {
        pot.eligibleIds.forEach(function (id) {
          const p = playerById(id);
          if (p) p.eligiblePotIds.push(pot.id);
        });
      });
    }

    function playerById(id) {
      for (let i = 0; i < game.players.length; i++) if (game.players[i].id === id) return game.players[i];
      return null;
    }

    // -------------------- 结算 --------------------
    function finishHand(gs) {
      if (gs.handComplete) return;
      // 归集底池
      rebuildPots(gs);

      const notFolded = game.players.filter(function (p) { return !p.eliminated && !p.folded; });
      const results = { handId: gs.handId, potAwards: [], showdown: notFolded.length > 1 };

      if (notFolded.length === 1) {
        // 无摊牌，唯一玩家赢下所有底池
        const winner = notFolded[0];
        let total = 0;
        gs.potList.forEach(function (pot) { total += pot.amount; });
        winner.stack += total;
        winner.statistics.handsWon++;
        results.potAwards.push({ potId: 'all', potLabel: '全部底池', amount: total, winners: [winner.id] });
        results.reason = 'fold';
      } else {
        // 摊牌：逐个底池按资格比较
        // 预计算每位摊牌玩家的最佳牌型
        const evals = {};
        notFolded.forEach(function (p) {
          p._handFlags.showdown = true;
          evals[p.id] = Evaluator.evaluate7(p.holeCards.concat(gs.communityCards));
        });
        results.evals = evals;

        gs.potList.forEach(function (pot) {
          // 资格玩家中未弃牌者
          const contenders = pot.eligibleIds
            .map(function (id) { return playerById(id); })
            .filter(function (p) { return p && !p.folded; });
          if (contenders.length === 0) return;
          // 找最强
          let best = null;
          contenders.forEach(function (p) {
            if (best === null || Evaluator.compareEval(evals[p.id], evals[best.id]) > 0) best = p;
          });
          const winners = contenders.filter(function (p) {
            return Evaluator.compareEval(evals[p.id], evals[best.id]) === 0;
          });
          // 平分 + 奇数筹码分配（从按钮后第一位开始给奇数筹码）
          const share = Math.floor(pot.amount / winners.length);
          let remainder = pot.amount - share * winners.length;
          const awardIds = [];
          // 奇数筹码分配顺序：从小盲位开始顺时针
          const ordered = orderWinnersForOddChips(winners, gs);
          ordered.forEach(function (p) {
            let amt = share;
            if (remainder > 0) { amt += 1; remainder--; }
            p.stack += amt;
            awardIds.push({ id: p.id, amount: amt });
          });
          winners.forEach(function (p) { p.statistics.handsWon++; });
          results.potAwards.push({
            potId: pot.id, potLabel: pot.label, amount: pot.amount,
            winners: winners.map(function (p) { return p.id; }),
            awards: awardIds,
            eligibleIds: pot.eligibleIds.slice()
          });
        });
        results.reason = 'showdown';
      }

      gs.handComplete = true;
      gs.result = results;

      // 结算净盈亏 & AI 情绪
      game.players.forEach(function (p) {
        const net = p.stack - (p.stack + p.totalContribution - awardedTo(results, p.id)) + 0; // 见下方精确计算
      });
      // 精确计算净额：本手净 = 赢得 - 投入
      const awarded = {};
      results.potAwards.forEach(function (pa) {
        (pa.awards || (pa.winners || []).map(function (id) { return { id: id, amount: pa.amount / pa.winners.length }; }))
          .forEach(function (a) { awarded[a.id] = (awarded[a.id] || 0) + a.amount; });
      });
      game.players.forEach(function (p) {
        if (p.eliminated) return;
        const net = (awarded[p.id] || 0) - p.totalContribution;
        p.statistics.net += net;
        if (p.type === 'ai' && p.strategyState) {
          AI.noteResult(p.strategyState, net, gs.bigBlind);
        }
      });

      // 更新真人画像
      Profiles.recordHand(game.humanProfile, game.players[0]._handFlags || {});

      // 淘汰筹码归零者
      game.players.forEach(function (p) {
        if (!p.eliminated && p.stack <= 0) {
          p.eliminated = true;
          p.eliminatedHandId = gs.handId;
        }
      });

      // 记录历史（保留 ≥500 手）
      recordHistory(gs, results);

      // 移动按钮
      game.buttonIndex = nextAliveIndex(game.buttonIndex);

      emit('handComplete', { gs: gs, results: results });

      // 检查游戏是否结束
      const alive = activeSeatIndices();
      if (alive.length < 2) {
        emit('gameOver', { winner: game.players[alive[0]] });
      }
      return results;
    }

    function awardedTo(results, id) {
      let a = 0;
      results.potAwards.forEach(function (pa) {
        (pa.awards || []).forEach(function (x) { if (x.id === id) a += x.amount; });
      });
      return a;
    }

    function orderWinnersForOddChips(winners, gs) {
      // 从小盲位开始顺时针的顺序分配奇数筹码
      const n = game.players.length;
      const start = gs.positions.sb;
      const ordered = [];
      for (let c = 0; c < n; c++) {
        const i = (start + c) % n;
        const p = game.players[i];
        if (winners.indexOf(p) >= 0) ordered.push(p);
      }
      return ordered;
    }

    function recordHistory(gs, results) {
      const record = {
        handId: gs.handId,
        seed: gs.seed,
        derivedSeeds: gs.derivedSeeds,
        deckString: gs.deckString,
        deckCommitment: gs.deckCommitment,
        commitmentInput: gs.commitmentInput,
        community: gs.communityCards.map(function (c) { return c.id; }),
        holeCards: {},
        actionHistory: gs.actionHistory.slice(),
        potList: gs.potList.map(function (pt) { return { id: pt.id, label: pt.label, amount: pt.amount, eligibleIds: pt.eligibleIds.slice() }; }),
        results: results,
        buttonIndex: gs.buttonIndex,
        positions: gs.positions,
        stacksAfter: game.players.map(function (p) { return { id: p.id, stack: p.stack, eliminated: p.eliminated }; }),
        timestamp: Date.now()
      };
      game.players.forEach(function (p) {
        record.holeCards[p.id] = p.holeCards.map(function (c) { return c.id; });
      });
      game.history.push(record);
      if (game.history.length > HISTORY_KEEP) game.history.shift();
    }

    // -------------------- 验证本手 --------------------
    // 用记录里的 seed 重新洗牌，确认与记录的 deckString 一致，并重算承诺
    game.verifyHand = async function (record) {
      const derived = RNG.deriveAll(record.seed, 4);
      const deck = Cards.shuffledDeckFromSeed(derived.deckSeed);
      const deckStr = Cards.serializeDeck(deck);
      const commitmentInput = 'handId:' + record.handId + '|seed:' + record.seed + '|deck:' + deckStr;
      const commitment = await RNG.sha256Hex(commitmentInput);
      return {
        handId: record.handId,
        seed: record.seed,
        recomputedDeck: deckStr,
        recordedDeck: record.deckString,
        deckMatch: deckStr === record.deckString,
        recomputedCommitment: commitment,
        recordedCommitment: record.deckCommitment,
        commitmentMatch: commitment === record.deckCommitment,
        pass: (deckStr === record.deckString) && (commitment === record.deckCommitment)
      };
    };

    // -------------------- 存档序列化 --------------------
    game.serialize = function () {
      // 存档从新手牌继续，所以正在进行的手牌需要返还已投入的筹码。
      const inProgress = game.gs && !game.gs.handComplete;
      return {
        version: 1,
        buttonIndex: game.buttonIndex,
        handId: game.handId,
        smallBlind: game.smallBlind,
        bigBlind: game.bigBlind,
        startStack: game.startStack,
        players: game.players.map(function (p) {
          return {
            id: p.id, name: p.name, type: p.type,
            stack: p.stack + (inProgress ? p.totalContribution : 0),
            eliminated: p.eliminated, aiKey: p.aiKey,
            statistics: p.statistics,
            strategyState: p.strategyState
          };
        }),
        history: game.history,
        usedSeeds: game.usedSeeds,
        humanProfile: game.humanProfile
      };
    };
    game.load = function (data) {
      if (!data) return false;
      game.init();
      game.buttonIndex = data.buttonIndex || 0;
      game.handId = data.handId || 0;
      game.smallBlind = data.smallBlind || SMALL_BLIND;
      game.bigBlind = data.bigBlind || BIG_BLIND;
      game.startStack = data.startStack || START_STACK;
      game.history = data.history || [];
      game.usedSeeds = data.usedSeeds || {};
      game.humanProfile = data.humanProfile || Profiles.createProfile('you');
      // 恢复玩家
      if (data.players && data.players.length) {
        data.players.forEach(function (sp, i) {
          const p = game.players[i];
          if (!p) return;
          p.stack = sp.stack;
          p.eliminated = sp.eliminated;
          p.statistics = sp.statistics || p.statistics;
          if (sp.strategyState) p.strategyState = sp.strategyState;
        });
      }
      return true;
    };

    game.resetMatch = function () {
      game.init();
    };

    return game;
  }

  return {
    createGame: createGame,
    START_STACK: START_STACK,
    SMALL_BLIND: SMALL_BLIND,
    BIG_BLIND: BIG_BLIND
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Engine;
}
