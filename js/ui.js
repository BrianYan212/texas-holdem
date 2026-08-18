/* =========================================================================
 * ui.js —— 界面渲染
 * 负责把 gameState 渲染到牌桌 DOM；处理座位定位、公共牌、底池、行动区、
 * 教学面板、战绩、历史、结算弹窗、验证弹窗。
 * 不含游戏规则逻辑（全部委托 Engine）。
 * ========================================================================= */

const UI = (function () {
  'use strict';

  let game = null;
  let el = {};
  let seatPositions = [];
  let currentLegal = null;
  let raiseTo = 0;

  // 5 个座位在椭圆上的相对位置（%）——座位0(真人)固定底部中央
  const SEAT_LAYOUT = [
    { x: 50, y: 92 },   // 0 hero 底部
    { x: 92, y: 62 },   // 1 右下
    { x: 82, y: 16 },   // 2 右上
    { x: 18, y: 16 },   // 3 左上
    { x: 8,  y: 62 }    // 4 左下
  ];
  // 下注筹码位置（朝桌心偏移）
  const BET_LAYOUT = [
    { x: 50, y: 74 }, { x: 74, y: 58 }, { x: 68, y: 30 }, { x: 32, y: 30 }, { x: 26, y: 58 }
  ];

  function init(g, elements) {
    game = g;
    el = elements;
    bindEngineEvents();
    bindControls();
  }

  function bindEngineEvents() {
    game.on('init', function () { renderSeats(); renderScores(); });
    game.on('handStart', function (p) { el.handId.textContent = '#' + p.handId; el.commitment.textContent = short(p.commitment); });
    game.on('street', function () { renderAll(); });
    game.on('action', function () { renderAll(); renderHistory(); });
    game.on('actorChanged', function (p) { currentLegal = p.legal; renderAll(); });
    game.on('aiThinking', function (p) { showThinking(p.playerIndex); });
    game.on('awaitHuman', function (p) { currentLegal = p.legal; setupHumanControls(p.legal); renderTeaching(p.legal); renderAll(); });
    game.on('handComplete', function (p) { disableControls(); renderAll(); renderScores(); showResult(p.gs, p.results); });
    game.on('gameOver', function (p) { showGameOver(p.winner); });
  }

  // -------------------- 座位渲染 --------------------
  function renderSeats() {
    const table = el.table;
    // 清除旧座位
    table.querySelectorAll('.seat, .bet-chip, .pos-badge').forEach(function (n) { n.remove(); });
    game.players.forEach(function (p, i) {
      const seat = document.createElement('div');
      seat.className = 'seat' + (i === 0 ? ' hero' : '');
      seat.id = 'seat-' + i;
      seat.style.left = SEAT_LAYOUT[i].x + '%';
      seat.style.top = SEAT_LAYOUT[i].y + '%';
      seat.innerHTML = seatInner(p, i);
      table.appendChild(seat);
    });
  }

  function seatInner(p, i) {
    const cards = renderHoleCards(p, i);
    const avatar = p.avatar ? '<span class="avatar">' + p.avatar + '</span>' : '';
    return (
      '<div class="cards">' + cards + '</div>' +
      '<div class="plate">' +
        '<div class="name">' + avatar + escapeHtml(p.name) + '</div>' +
        '<div class="stack">筹码 <b>¥' + p.stack + '</b></div>' +
        '<div class="status" id="status-' + i + '"></div>' +
      '</div>'
    );
  }

  function renderHoleCards(p, i) {
    if (p.eliminated) return '';
    if (!p.holeCards || p.holeCards.length === 0) return '';
    if (i === 0 || (game.gs && game.gs.handComplete && !p.folded && game.gs.result && game.gs.result.showdown)) {
      // 真人始终可见；摊牌后展示未弃牌者
      return p.holeCards.map(function (c) { return Cards.cardSVG(c); }).join('');
    }
    return p.holeCards.map(function () { return Cards.cardBackSVG(); }).join('');
  }

  // 显示某座位「思考中…」
  function showThinking(idx) {
    renderAll();
    const st = document.getElementById('status-' + idx);
    if (st) { st.className = 'status thinking'; st.textContent = '思考中…'; }
    const seat = document.getElementById('seat-' + idx);
    if (seat) seat.classList.add('active');
  }

  // -------------------- 全量渲染 --------------------
  function renderAll() {    const gs = game.gs;
    if (!gs) return;

    // 座位状态
    game.players.forEach(function (p, i) {
      const seat = document.getElementById('seat-' + i);
      if (!seat) return;
      seat.classList.toggle('active', i === gs.currentPlayerIndex && !gs.handComplete && !p.folded);
      seat.classList.toggle('folded', p.folded);
      seat.classList.toggle('eliminated', p.eliminated);
      // 更新牌与筹码
      const cardsEl = seat.querySelector('.cards');
      if (cardsEl) cardsEl.innerHTML = renderHoleCards(p, i);
      const stackEl = seat.querySelector('.stack b');
      if (stackEl) stackEl.textContent = '¥' + p.stack;
      // 状态文字
      const st = document.getElementById('status-' + i);
      if (st) {
        st.className = 'status';
        if (p.eliminated) { st.textContent = '已淘汰'; }
        else if (p.folded) { st.textContent = '弃牌'; st.classList.add('fold'); }
        else if (p.allIn) { st.textContent = 'ALL-IN'; st.classList.add('allin'); }
        else { st.textContent = ''; }
      }
    });

    // 下注筹码
    el.table.querySelectorAll('.bet-chip, .pos-badge').forEach(function (n) { n.remove(); });
    game.players.forEach(function (p, i) {
      if (p.streetContribution > 0 && !p.eliminated) {
        const chip = document.createElement('div');
        chip.className = 'bet-chip';
        chip.style.left = BET_LAYOUT[i].x + '%';
        chip.style.top = BET_LAYOUT[i].y + '%';
        chip.innerHTML = '<span class="coin">●</span> ' + p.streetContribution;
        el.table.appendChild(chip);
      }
    });

    // 位置标记
    if (gs.positions) {
      addBadge(gs.positions.button, 'D', 'pos-D');
      if (!gs.positions.heads) {
        addBadge(gs.positions.sb, 'SB', 'pos-SB');
        addBadge(gs.positions.bb, 'BB', 'pos-BB');
      } else {
        addBadge(gs.positions.sb, 'SB', 'pos-SB');
        addBadge(gs.positions.bb, 'BB', 'pos-BB');
      }
    }

    // 公共牌
    el.community.innerHTML = gs.communityCards.map(function (c) { return Cards.cardSVG(c); }).join('');

    // 底池
    renderPots(gs);

    // 阶段
    el.streetTag.textContent = streetName(gs.street);

    // 信息栏
    renderInfoBar(gs);
  }

  function addBadge(seatIndex, text, cls) {
    if (seatIndex == null || seatIndex < 0) return;
    const badge = document.createElement('div');
    badge.className = 'pos-badge ' + cls;
    badge.textContent = text;
    // 放在座位旁
    const lx = SEAT_LAYOUT[seatIndex].x;
    const ly = SEAT_LAYOUT[seatIndex].y;
    badge.style.left = (lx + (lx > 50 ? -14 : 14)) + '%';
    badge.style.top = (ly + (ly > 50 ? -14 : 14)) + '%';
    el.table.appendChild(badge);
  }

  function renderPots(gs) {
    // 计算当前展示的底池：已归集的 potList + 本轮未归集下注
    let liveBets = 0;
    game.players.forEach(function (p) { liveBets += p.streetContribution; });
    let potTotal = 0;
    gs.potList.forEach(function (pt) { potTotal += pt.amount; });
    const grand = potTotal + liveBets;

    let html = '<div class="main-pot"><span class="coin">●</span> 底池 ¥' + grand + '</div>';
    if (gs.potList.length > 1) {
      const parts = gs.potList.map(function (pt) {
        return pt.label + ' ¥' + pt.amount + '（' + pt.eligibleIds.map(nameById).join('/') + '）';
      });
      html += '<div class="side-pots">' + parts.join('　') + '</div>';
    }
    el.potDisplay.innerHTML = html;
  }

  function renderInfoBar(gs) {
    const you = game.players[0];
    const toCall = currentLegal ? currentLegal.toCall : Math.max(0, gs.currentBet - you.streetContribution);
    el.infoBar.innerHTML =
      kv('当前阶段', streetName(gs.street)) +
      kv('当前底池', '¥' + potGrand(gs)) +
      kv('需跟注', '¥' + toCall) +
      kv('最低加注到', '¥' + (currentLegal ? currentLegal.minRaiseTo : gs.currentBet + gs.minimumRaiseIncrement)) +
      kv('你本轮投入', '¥' + you.streetContribution) +
      kv('你本手投入', '¥' + you.totalContribution) +
      kv('你剩余筹码', '¥' + you.stack) +
      kv('行动玩家', gs.currentPlayerIndex >= 0 ? game.players[gs.currentPlayerIndex].name : '-');
  }

  // -------------------- 行动控制 --------------------
  function bindControls() {
    el.btnFold.addEventListener('click', function () { doAction('fold'); });
    el.btnCheckCall.addEventListener('click', function () {
      doAction(currentLegal && currentLegal.canCheck ? 'check' : 'call');
    });
    el.btnRaise.addEventListener('click', function () { doAction('raise', raiseTo); });
    el.btnAllin.addEventListener('click', function () { doAction('allin'); });

    el.raiseSlider.addEventListener('input', function () { setRaiseTo(parseInt(el.raiseSlider.value, 10)); });
    el.raiseInput.addEventListener('input', function () {
      let v = parseInt(el.raiseInput.value, 10);
      if (!isNaN(v)) setRaiseTo(v);
    });

    el.quickSizes.addEventListener('click', function (e) {
      const b = e.target.closest('[data-frac]');
      if (!b) return;
      applyQuickSize(b.getAttribute('data-frac'));
    });
  }

  function doAction(action, amount) {
    disableControls();
    game.humanAction(action, amount);
  }

  function setupHumanControls(legal) {
    currentLegal = legal;
    const you = game.players[0];

    el.btnFold.disabled = legal.actions.indexOf('fold') < 0;
    el.btnFold.title = legal.reasons.fold || '';

    // Check / Call 按钮
    if (legal.canCheck) {
      el.btnCheckCall.textContent = '过牌 Check';
      el.btnCheckCall.disabled = false;
    } else if (legal.actions.indexOf('call') >= 0) {
      const callAmt = Math.min(legal.toCall, you.stack);
      el.btnCheckCall.textContent = '跟注 ¥' + callAmt + (callAmt >= you.stack ? ' (All-in)' : '');
      el.btnCheckCall.disabled = false;
    } else {
      el.btnCheckCall.textContent = '跟注 Call';
      el.btnCheckCall.disabled = true;
      el.btnCheckCall.title = legal.reasons.call || '';
    }

    // Raise
    el.btnRaise.disabled = !legal.canRaise;
    el.raiseSlider.disabled = !legal.canRaise;
    el.raiseInput.disabled = !legal.canRaise;
    el.reason.textContent = legal.canRaise ? '' : ('加注不可用：' + (legal.reasons.raise || '筹码不足'));
    if (legal.canRaise) {
      el.raiseSlider.min = legal.minRaiseTo;
      el.raiseSlider.max = legal.maxRaiseTo;
      setRaiseTo(legal.minRaiseTo);
    }

    // All-in
    el.btnAllin.disabled = legal.actions.indexOf('allin') < 0;
    el.btnAllin.textContent = 'All-in ¥' + (legal.allInTo || you.stack + you.streetContribution);
  }

  function setRaiseTo(v) {
    if (!currentLegal || !currentLegal.canRaise) return;
    v = Math.max(currentLegal.minRaiseTo, Math.min(currentLegal.maxRaiseTo, v));
    raiseTo = v;
    el.raiseSlider.value = v;
    el.raiseInput.value = v;
    el.btnRaise.textContent = '加注到 ¥' + v;
  }

  function applyQuickSize(frac) {
    const gs = game.gs; const you = game.players[0];
    const pot = potGrand(gs);
    const toCall = currentLegal.toCall;
    let target;
    if (frac === 'allin') { setRaiseTo(currentLegal.maxRaiseTo); return; }
    if (frac === '2.5bb') { target = Math.round(gs.bigBlind * 2.5); }
    else if (frac === '3bb') { target = Math.round(gs.bigBlind * 3); }
    else {
      const f = parseFloat(frac);
      // 加注到 = 当前跟注线 + (底池 + 跟注额) * f
      const raiseBy = Math.round((pot + toCall) * f);
      target = gs.currentBet + Math.max(raiseBy, currentLegal.minRaiseTo - gs.currentBet);
    }
    setRaiseTo(target);
  }

  function disableControls() {
    [el.btnFold, el.btnCheckCall, el.btnRaise, el.btnAllin, el.raiseSlider, el.raiseInput].forEach(function (b) {
      b.disabled = true;
    });
  }

  // -------------------- 教学面板 --------------------
  function renderTeaching(legal) {
    if (!game.teaching) { el.teachBox.style.display = 'none'; return; }
    el.teachBox.style.display = '';
    const gs = game.gs; const you = game.players[0];
    const pot = potGrand(gs);
    const toCall = legal.toCall;
    const potOdds = toCall > 0 ? (toCall / (pot + toCall) * 100).toFixed(1) + '%' : '无需跟注';

    // 当前牌型/听牌
    let handInfo = '（翻牌前）';
    let drawInfo = '-';
    if (gs.communityCards.length > 0) {
      const ev = Evaluator.evaluate7(you.holeCards.concat(gs.communityCards));
      handInfo = ev.name;
      const draws = AI.analyzeDraws(you.holeCards, gs.communityCards);
      const d = [];
      if (draws.flushDraw) d.push('同花听牌');
      if (draws.straightDraw) d.push('顺子听牌');
      if (draws.outs) d.push('约 ' + draws.outs + ' 张 outs');
      drawInfo = d.length ? d.join('、') : '无明显听牌';
    }

    // 底池资格说明
    let potElig = '主池所有未弃牌者可争夺';
    if (gs.potList.length > 1) {
      potElig = gs.potList.map(function (pt) { return pt.label + ' 可由 ' + pt.eligibleIds.map(nameById).join('/') + ' 争夺'; }).join('；');
    }

    el.teachBox.innerHTML =
      '<h3>教学提示</h3><div class="teach">' +
      row('合法行动', legal.actions.map(actionCn).join(' / ')) +
      row('跟注需补', toCall > 0 ? '¥' + Math.min(toCall, you.stack) : '¥0（可过牌）') +
      row('最低加注到', legal.canRaise ? '¥' + legal.minRaiseTo : '不可加注') +
      row('底池赔率', potOdds) +
      row('你当前牌型', handInfo) +
      row('你的听牌', drawInfo) +
      row('底池资格', potElig) +
      '<div class="hint">规则提示：加注必须至少达到「最低加注到」金额；若筹码不足，只能选择 All-in。本提示只解释规则与数学，不建议具体动作。</div>' +
      '</div>';
  }

  // -------------------- 战绩 --------------------
  function renderScores() {
    let rows = game.players.map(function (p) {
      const netCls = p.statistics.net > 0 ? 'pos' : (p.statistics.net < 0 ? 'neg' : '');
      const netStr = (p.statistics.net > 0 ? '+' : '') + Math.round(p.statistics.net);
      return '<tr>' +
        '<td>' + (p.avatar || '') + ' ' + escapeHtml(p.name) + (p.eliminated ? ' <span style="color:#999">(淘汰)</span>' : '') + '</td>' +
        '<td>¥' + p.stack + '</td>' +
        '<td class="net ' + netCls + '">' + netStr + '</td>' +
        '<td>' + p.statistics.handsWon + '</td>' +
        '</tr>';
    }).join('');
    el.scoresBody.innerHTML = rows;
  }

  // -------------------- 历史 --------------------
  function renderHistory() {
    const gs = game.gs;
    if (!gs) return;
    const lines = gs.actionHistory.slice(-40).map(function (a) {
      const name = a.playerName || (a.playerIndex != null ? game.players[a.playerIndex].name : '');
      return '<div class="line"><span class="st">[' + streetName(a.street) + ']</span> ' +
        escapeHtml(name) + ' — ' + escapeHtml(a.label) + '</div>';
    }).join('');
    el.historyLog.innerHTML = lines;
    el.historyLog.scrollTop = el.historyLog.scrollHeight;
  }

  // -------------------- 结算弹窗 --------------------
  function showResult(gs, results) {
    renderHistory();
    let html = '<div class="body">';
    html += '<h4>手 #' + results.handId + ' 结果（' + (results.reason === 'fold' ? '仅剩一人，未摊牌' : '摊牌') + '）</h4>';

    // 摊牌牌型
    if (results.showdown && results.evals) {
      html += '<h4>摊牌牌型</h4>';
      game.players.forEach(function (p) {
        if (p.folded || p.eliminated || !results.evals[p.id]) return;
        const ev = results.evals[p.id];
        const best = ev.cards.map(function (c) { return Cards.cardSVG(c, { w: 36, h: 50 }); }).join('');
        html += '<div class="showdown-hand">' + (p.avatar || '') + ' <b>' + escapeHtml(p.name) + '</b>：' + best + ' <span>' + ev.name + '</span></div>';
      });
    }

    // 底池分配明细
    html += '<h4>奖池分配</h4>';
    results.potAwards.forEach(function (pa) {
      const winners = pa.winners.map(nameById).join('、');
      html += '<div class="result-line">' + (pa.potLabel || pa.potId) + ' ¥' + pa.amount +
        ' → <span class="win-tag">' + winners + '</span>';
      if (pa.awards && pa.awards.length > 1) {
        html += '（' + pa.awards.map(function (a) { return nameById(a.id) + ' +¥' + a.amount; }).join('，') + '）';
      }
      html += '</div>';
    });

    // 退还
    if (gs.pendingRefunds && Object.keys(gs.pendingRefunds).length) {
      html += '<h4>退还未匹配筹码</h4>';
      Object.keys(gs.pendingRefunds).forEach(function (id) {
        html += '<div class="result-line">' + nameById(id) + ' 退还 ¥' + gs.pendingRefunds[id] + '</div>';
      });
    }

    // 完整时间线
    html += '<h4>本手行动时间线</h4><div style="font-size:12px;line-height:1.7">';
    gs.actionHistory.forEach(function (a) {
      const name = a.playerName || (a.playerIndex != null ? game.players[a.playerIndex].name : '');
      html += '[' + streetName(a.street) + '] ' + escapeHtml(name) + ' ' + escapeHtml(a.label) + '<br>';
    });
    html += '</div>';

    html += '<div style="margin-top:14px;display:flex;gap:8px">' +
      '<button class="btn" id="verifyThisHand">验证本手</button>' +
      '<button class="btn primary" id="nextHandBtn">下一手</button>' +
      '</div></div>';

    openModal('本手结算', html);
    document.getElementById('nextHandBtn').addEventListener('click', function () {
      closeModal(); Main.nextHand();
    });
    document.getElementById('verifyThisHand').addEventListener('click', function () {
      const rec = game.history[game.history.length - 1];
      Main.verifyHand(rec);
    });
  }

  function showGameOver(winner) {
    openModal('比赛结束', '<div class="body"><h4>🏆 ' + (winner ? escapeHtml(winner.name) : '?') +
      ' 赢得全部筹码！</h4><p>可点击顶部「重新开始整场」再来一局。</p>' +
      '<div style="margin-top:12px"><button class="btn primary" id="restartBtn">重新开始整场</button></div></div>');
    document.getElementById('restartBtn').addEventListener('click', function () { closeModal(); Main.restart(); });
  }

  // -------------------- 弹窗工具 --------------------
  function openModal(title, bodyHtml) {
    el.modalTitle.textContent = title;
    el.modalBody.innerHTML = bodyHtml;
    el.modalMask.classList.add('show');
  }
  function closeModal() { el.modalMask.classList.remove('show'); }

  // -------------------- 工具 --------------------
  function potGrand(gs) {
    let t = 0;
    gs.potList.forEach(function (pt) { t += pt.amount; });
    game.players.forEach(function (p) { t += p.streetContribution; });
    return t;
  }
  function nameById(id) { const p = playerById(id); return p ? p.name : id; }
  function playerById(id) { for (let i = 0; i < game.players.length; i++) if (game.players[i].id === id) return game.players[i]; return null; }
  function streetName(s) { return { preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌', showdown: '摊牌' }[s] || s; }
  function actionCn(a) { return { fold: '弃牌', check: '过牌', call: '跟注', raise: '加注', allin: 'All-in' }[a] || a; }
  function kv(k, v) { return '<div class="k">' + k + '</div><div class="v">' + v + '</div>'; }
  function row(k, v) { return '<div class="row"><span class="k">' + k + '</span><span>' + v + '</span></div>'; }
  function short(s) { return s ? (s.slice(0, 10) + '…' + s.slice(-6)) : '-'; }
  function escapeHtml(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  return {
    init: init,
    renderAll: renderAll,
    renderScores: renderScores,
    renderSeats: renderSeats,
    openModal: openModal,
    closeModal: closeModal
  };
})();
