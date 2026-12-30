/* =========================================================================
 * ui.js —— 界面渲染
 * 负责把 gameState 渲染到牌桌 DOM；处理座位定位、公共牌、底池、行动区、
 * 教学面板、战绩、历史、结算弹窗、验证弹窗。
 * 不含游戏规则逻辑（全部委托 Engine）。
 * ========================================================================= */

const UI = (function () {
  'use strict';

  let game;
  let el;
  let seats = [];
  let currentLegal = null;
  let readyAt = 0;
  let controlsTimer;
  let thinking = -1;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const lastActions = new Map();

  function init(g, elements) {
    game = g;
    el = elements;
    bindEngineEvents();
    bindControls();
  }

  function bindEngineEvents() {
    game.on('init', function () {
      resetPresentation();
      renderSeats();
      renderScores();
    });
    game.on('handStart', startPresentation);
    game.on('street', function (p) {
      disableControls();
      thinking = -1;
      lastActions.clear();
      if (p.street !== 'preflop') {
        collectBetMotion();
        revealCommunity(p.gs);
        setTurnState('发公共牌');
      }
      renderAll();
    });
    game.on('action', function (p) {
      disableControls();
      thinking = -1;
      lastActions.set(p.playerIndex, p.label);
      renderAll();
      const seat = seats[p.playerIndex];
      if (p.amount > 0) {
        sendChip(seat.plate, seat.bet);
      } else if (p.action === 'fold') {
        seat.cards.querySelectorAll('.card-svg').forEach(function (card) {
          animate(card, [{ transform: 'translateY(0)' }, { transform: 'translateY(8px) scale(.9)' }],
            { duration: 230, easing: 'ease-out' });
        });
      }
      renderHistory();
    });
    game.on('actorChanged', function () { renderAll(); });
    game.on('aiThinking', function (p) {
      thinking = p.playerIndex;
      const prefix = game.players[0].folded ? '观战 · ' : '';
      setTurnState(prefix + game.players[thinking].name + ' 思考中');
      renderAll();
    });
    game.on('awaitHuman', function (p) {
      const enable = function () {
        if (game.gs !== p.gs || p.gs.handComplete) return;
        setupHumanControls(p.legal);
        renderAll();
        setTurnState('轮到你了', true);
      };
      const wait = reduceMotion.matches ? 0 : readyAt - performance.now();
      if (wait > 0) {
        setTurnState('发牌中');
        controlsTimer = window.setTimeout(enable, wait);
      } else {
        enable();
      }
    });
    game.on('handComplete', presentResult);
    game.on('gameOver', function (p) {
      el.btnNextHand.hidden = true;
      el.btnRestartMatch.hidden = false;
      el.controls.hidden = true;
      el.handSummary.hidden = false;
      el.btnResult.hidden = !game.gs;
      if (p.winner) el.summaryWinners.textContent = p.winner.name + ' 赢得整场比赛';
      setTurnState('比赛结束');
    });
  }

  function resetPresentation() {
    disableControls();
    readyAt = 0;
    thinking = -1;
    lastActions.clear();
    el.motionLayer.replaceChildren();
    el.community.querySelectorAll('.board-slot').forEach(function (slot) { slot.replaceChildren(); });
    el.historyLog.replaceChildren();
    el.potAmount.textContent = '¥0';
    el.sidePots.hidden = true;
    el.handSummary.hidden = true;
    el.btnRestartMatch.hidden = true;
    el.btnResult.hidden = false;
    el.summaryWinners.textContent = '';
    el.controls.hidden = false;
    el.infoBar.replaceChildren();
    el.streetTrack.querySelectorAll('li').forEach(function (step) {
      step.classList.remove('past');
      step.removeAttribute('aria-current');
    });
    setTurnState('准备发牌');
  }

  function startPresentation(p) {
    resetPresentation();
    el.handId.textContent = '#' + p.handId;
    el.blinds.textContent = '¥' + game.gs.smallBlind + ' / ¥' + game.gs.bigBlind;
    el.commitment.textContent = short(p.commitment);
    el.commitment.title = p.commitment;

    const order = seats.slice(p.positions.sb).concat(seats.slice(0, p.positions.sb)).filter(function (seat) {
      return game.players[seat.index].holeCards.length > 0;
    });
    seats.forEach(function (seat) {
      seat.node.classList.remove('showdown');
      seat.cards.replaceChildren();
      seat.positions.replaceChildren();
      if (seat.index === p.positions.button) addBadge(seat, 'D', '庄家');
      if (seat.index === p.positions.sb) addBadge(seat, 'SB', '小盲');
      if (seat.index === p.positions.bb) addBadge(seat, 'BB', '大盲');
    });
    order.forEach(function (seat) {
      const visible = seat.index === 0;
      const cards = game.players[seat.index].holeCards.map(function (card) { return renderCard(card, visible); });
      seat.cards.append(...cards);
    });
    [0, 1].forEach(function (round) {
      order.forEach(function (seat, i) {
        dealCard(seat.cards.children[round], (i + round * order.length) * 40, seat.index === 0);
      });
    });
    renderAll();
    renderHistory();
    [p.positions.sb, p.positions.bb].forEach(function (index) {
      if (!seats[index].bet.hidden) sendChip(seats[index].plate, seats[index].bet, 150);
    });
  }

  function renderSeats() {
    seats.forEach(function (seat) { seat.node.remove(); seat.bet.remove(); });
    seats = game.players.map(function (p, i) {
      const node = document.createElement('div');
      node.className = 'seat' + (i === 0 ? ' hero' : '');
      node.id = 'seat-' + i;
      node.dataset.seat = i;
      node.innerHTML = '<div class="cards"></div><div class="plate">' +
        '<span class="avatar" aria-hidden="true">' + escapeHtml(p.avatar || '♠') + '</span>' +
        '<div><div class="name">' + escapeHtml(p.name) + '</div><div class="stack"></div></div>' +
        '<div class="positions"></div><div class="status"></div></div>';
      const bet = document.createElement('div');
      bet.className = 'bet-chip';
      bet.dataset.seat = i;
      bet.hidden = true;
      bet.innerHTML = '<span class="chip-icon" aria-hidden="true"></span><span></span>';
      el.table.append(node, bet);
      return {
        index: i, node: node, bet: bet, cards: node.querySelector('.cards'),
        plate: node.querySelector('.plate'), stack: node.querySelector('.stack'),
        status: node.querySelector('.status'), positions: node.querySelector('.positions'),
        betAmount: bet.lastElementChild
      };
    });
  }

  function addBadge(seat, text, label) {
    const badge = document.createElement('span');
    badge.className = 'pos-badge pos-' + text;
    badge.textContent = text;
    badge.title = label;
    seat.positions.appendChild(badge);
  }

  function renderCard(card, visible) {
    const template = document.createElement('template');
    template.innerHTML = visible ? Cards.cardSVG(card) : Cards.cardBackSVG();
    return template.content.firstElementChild;
  }

  function revealCommunity(gs) {
    el.community.querySelectorAll('.board-slot').forEach(function (slot, i) {
      if (slot.firstChild || !gs.communityCards[i]) return;
      const card = renderCard(gs.communityCards[i], true);
      slot.appendChild(card);
      const delay = gs.street === 'flop' ? i * 55 : 0;
      dealCard(card, delay, true);
    });
  }

  function animate(node, frames, options) {
    if (reduceMotion.matches || !node.animate) return;
    return node.animate(frames, options);
  }

  function dealCard(card, delay, faceUp) {
    if (reduceMotion.matches || !card.animate) return;
    const duration = 245;
    const target = card.getBoundingClientRect();
    const back = renderCard(null, false);
    back.style.width = target.width + 'px';
    fly(back, el.deck, card, duration, delay);
    const showAt = delay + duration;
    const reveal = faceUp ? 125 : 0;
    animate(card, [
      { opacity: 0, transform: faceUp ? 'rotateY(90deg)' : 'none' },
      { opacity: 1, transform: 'none' }
    ], { delay: showAt, duration: reveal, fill: 'backwards', easing: 'ease-out' });
    readyAt = Math.max(readyAt, performance.now() + showAt + reveal);
  }

  function fly(node, from, to, duration, delay) {
    const plane = el.motionLayer.getBoundingClientRect();
    const start = from.getBoundingClientRect();
    const end = to.getBoundingClientRect();
    node.style.visibility = 'hidden';
    el.motionLayer.appendChild(node);
    const width = node.getBoundingClientRect().width;
    const height = node.getBoundingClientRect().height;
    node.style.left = (start.left + (start.width - width) / 2 - plane.left) + 'px';
    node.style.top = (start.top + (start.height - height) / 2 - plane.top) + 'px';
    const dx = end.left + end.width / 2 - start.left - start.width / 2;
    const dy = end.top + end.height / 2 - start.top - start.height / 2;
    node.style.visibility = '';
    const motion = animate(node, [
      { transform: 'translate(0, 0) scale(.72) rotate(-12deg)', opacity: 0 },
      { opacity: 1, offset: .19 },
      { transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(1)', opacity: 1 }
    ], { duration: duration, delay: delay || 0, fill: 'backwards', easing: 'cubic-bezier(.2,.65,.25,1)' });
    if (motion) motion.finished.then(function () { node.remove(); }, function () { node.remove(); });
    else node.remove();
  }

  function sendChip(from, to, delay) {
    if (reduceMotion.matches || !el.motionLayer.animate) return;
    const chip = document.createElement('span');
    chip.className = 'chip-icon';
    fly(chip, from, to, 250, delay);
  }

  function collectBetMotion() {
    seats.forEach(function (seat) {
      if (!seat.bet.hidden) sendChip(seat.bet, el.potDisplay);
    });
  }

  function renderAll() {
    const gs = game.gs;
    if (!gs) return;
    seats.forEach(function (seat, i) {
      const p = game.players[i];
      const winner = gs.result && gs.result.potAwards.some(function (pot) { return pot.winners.includes(p.id); });
      seat.node.classList.toggle('active', !gs.handComplete && (thinking === i || (i === 0 && currentLegal !== null)));
      seat.node.classList.toggle('folded', p.folded);
      seat.node.classList.toggle('eliminated', p.eliminated);
      seat.node.classList.toggle('winner', Boolean(winner));
      seat.stack.textContent = '¥' + p.stack;
      seat.bet.hidden = p.streetContribution <= 0 || gs.handComplete;
      seat.betAmount.textContent = '¥' + p.streetContribution;
      seat.status.className = 'status';
      if (winner) {
        seat.status.textContent = '获胜';
        seat.status.classList.add('win');
      } else if (p.eliminated) {
        seat.status.textContent = '已淘汰';
      } else if (p.folded) {
        seat.status.textContent = '弃牌';
      } else if (p.allIn) {
        seat.status.textContent = '全下';
        seat.status.classList.add('allin');
      } else if (thinking === i) {
        seat.status.textContent = '思考中';
      } else if (i === 0 && currentLegal) {
        seat.status.textContent = '轮到你了';
      } else {
        seat.status.textContent = lastActions.get(i) || '';
      }
    });
    renderPots(gs);
    const street = gs.handComplete && gs.result.showdown ? 'showdown' : gs.street;
    let past = true;
    el.streetTrack.querySelectorAll('li').forEach(function (step) {
      const current = step.dataset.street === street;
      if (current) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
      step.classList.toggle('past', !current && past);
      if (current) past = false;
    });
    renderInfoBar(gs);
    if (currentLegal && game.teaching) renderTeaching(currentLegal);
    else el.teachBox.hidden = true;
  }

  function renderPots(gs) {
    el.potAmount.textContent = '¥' + potGrand(gs);
    el.sidePots.hidden = gs.potList.length < 2;
    if (!el.sidePots.hidden) {
      el.sidePots.textContent = gs.potList.map(function (pt) {
        return pt.label + ' ¥' + pt.amount;
      }).join(' · ');
      el.sidePots.title = gs.potList.map(function (pt) {
        return pt.label + '：' + pt.eligibleIds.map(nameById).join('、');
      }).join(' / ');
    }
  }

  function renderInfoBar(gs) {
    const you = game.players[0];
    const toCall = Math.max(0, gs.currentBet - you.streetContribution);
    el.infoBar.innerHTML =
      kv('需跟注', you.folded || you.eliminated || you.allIn ? '—' : '¥' + Math.min(toCall, you.stack)) +
      kv('最低加注到', currentLegal && currentLegal.canRaise ? '¥' + currentLegal.minRaiseTo : '—') +
      kv('本轮投入', '¥' + you.streetContribution) +
      kv('本手投入', '¥' + you.totalContribution);
  }

  function setTurnState(text, active) {
    if (el.turnState.textContent !== text) el.turnState.textContent = text;
    el.turnState.closest('.action-box').classList.toggle('is-your-turn', Boolean(active));
  }

  function presentResult(p) {
    disableControls();
    thinking = -1;
    lastActions.clear();
    collectBetMotion();
    const winners = new Map();
    p.results.potAwards.forEach(function (pot) {
      const awards = pot.awards || [{ id: pot.winners[0], amount: pot.amount }];
      awards.forEach(function (award) {
        winners.set(award.id, (winners.get(award.id) || 0) + award.amount);
      });
    });
    seats.forEach(function (seat, i) {
      const player = game.players[i];
      seat.node.classList.toggle('showdown', Boolean(p.results.evals && p.results.evals[player.id]));
      if (i !== 0 && p.results.evals && p.results.evals[player.id]) {
        player.holeCards.forEach(function (card, j) {
          const face = renderCard(card, true);
          seat.cards.children[j].replaceWith(face);
          animate(face, [{ transform: 'rotateY(90deg)', opacity: 0 }, { transform: 'none', opacity: 1 }],
            { duration: 230, delay: j * 65, fill: 'backwards', easing: 'ease-out' });
        });
      }
      if (winners.has(player.id)) sendChip(el.potDisplay, seat.plate, 180);
    });
    renderAll();
    renderScores();
    renderHistory();
    setTurnState('本手已结束');
    el.controls.hidden = true;
    el.handSummary.hidden = false;
    el.summaryWinners.textContent = Array.from(winners, function (entry) {
      const player = playerById(entry[0]);
      return (player.type === 'human' ? '你赢得' : player.name + ' 赢得') + ' ¥' + entry[1];
    }).join(' · ');
    el.btnNextHand.hidden = game.players.filter(function (player) { return !player.eliminated; }).length < 2;
  }

  // -------------------- 行动控制 --------------------
  function bindControls() {
    el.btnFold.addEventListener('click', function () { doAction('fold'); });
    el.btnCheckCall.addEventListener('click', function () {
      doAction(currentLegal && currentLegal.canCheck ? 'check' : 'call');
    });
    el.btnRaise.addEventListener('click', function () {
      setRaiseTo(Number(el.raiseInput.value));
      doAction('raise', Number(el.raiseInput.value));
    });
    el.btnAllin.addEventListener('click', function () { doAction('allin'); });

    el.raiseSlider.addEventListener('input', function () { setRaiseTo(parseInt(el.raiseSlider.value, 10)); });
    el.raiseInput.addEventListener('change', function () { setRaiseTo(Number(el.raiseInput.value)); });
    el.btnResult.addEventListener('click', function () {
      if (game.gs && game.gs.result) showResult(game.gs, game.gs.result);
    });

    el.quickSizes.addEventListener('click', function (e) {
      const b = e.target.closest('[data-frac]');
      if (!b) return;
      applyQuickSize(b.getAttribute('data-frac'));
    });
  }

  function doAction(action, amount) {
    if (!currentLegal) return;
    disableControls();
    game.humanAction(action, amount);
  }

  function setupHumanControls(legal) {
    currentLegal = legal;
    const you = game.players[0];

    el.btnFold.disabled = legal.actions.indexOf('fold') < 0;

    // Check / Call 按钮
    if (legal.canCheck) {
      el.btnCheckCall.textContent = '过牌';
      el.btnCheckCall.disabled = false;
    } else if (legal.actions.indexOf('call') >= 0) {
      const callAmt = Math.min(legal.toCall, you.stack);
      el.btnCheckCall.textContent = '跟注 ¥' + callAmt + (callAmt >= you.stack ? '（全下）' : '');
      el.btnCheckCall.disabled = false;
    } else {
      el.btnCheckCall.textContent = '跟注';
      el.btnCheckCall.disabled = true;
      el.btnCheckCall.title = legal.reasons.call || '';
    }

    // Raise
    el.btnRaise.disabled = !legal.canRaise;
    el.raiseSlider.disabled = !legal.canRaise;
    el.raiseInput.disabled = !legal.canRaise;
    el.quickSizes.querySelectorAll('[data-frac]').forEach(function (button) { button.disabled = !legal.canRaise; });
    el.reason.textContent = legal.canRaise ? '' : ('加注不可用：' + (legal.reasons.raise || '筹码不足'));
    if (legal.canRaise) {
      el.raiseSlider.min = legal.minRaiseTo;
      el.raiseSlider.max = legal.maxRaiseTo;
      el.raiseInput.min = legal.minRaiseTo;
      el.raiseInput.max = legal.maxRaiseTo;
      setRaiseTo(legal.minRaiseTo);
    }

    // All-in
    el.btnAllin.disabled = legal.actions.indexOf('allin') < 0;
    el.btnAllin.textContent = '全下 ¥' + (legal.allInTo || you.stack + you.streetContribution);
  }

  function setRaiseTo(v) {
    if (!currentLegal || !currentLegal.canRaise) return;
    v = Math.max(currentLegal.minRaiseTo, Math.min(currentLegal.maxRaiseTo, Math.trunc(v) || 0));
    el.raiseSlider.value = v;
    el.raiseInput.value = v;
    el.btnRaise.textContent = '加注到 ¥' + v;
  }

  function applyQuickSize(frac) {
    if (!currentLegal || !currentLegal.canRaise) return;
    const gs = game.gs;
    const pot = potGrand(gs);
    const toCall = currentLegal.toCall;
    let target;
    if (frac === 'max') { target = currentLegal.maxRaiseTo; }
    else if (frac === '2.5bb') { target = Math.round(gs.bigBlind * 2.5); }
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
    window.clearTimeout(controlsTimer);
    currentLegal = null;
    el.reason.textContent = '';
    el.btnCheckCall.textContent = '过牌 / 跟注';
    el.btnRaise.textContent = '加注';
    el.btnAllin.textContent = '全下';
    el.raiseInput.value = 0;
    el.quickSizes.querySelectorAll('[data-frac]').forEach(function (button) { button.disabled = true; });
    [el.btnFold, el.btnCheckCall, el.btnRaise, el.btnAllin, el.raiseSlider, el.raiseInput].forEach(function (b) {
      b.disabled = true;
    });
  }

  // -------------------- 教学面板 --------------------
  function renderTeaching(legal) {
    el.teachBox.hidden = false;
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
      const amount = a.amount > 0 && (a.type === 'blind' || a.type === 'call') ? ' ¥' + a.amount : '';
      return '<div class="line"><span class="st">' + streetName(a.street) + '</span><b>' +
        escapeHtml(name) + '</b><span>' + escapeHtml(a.label) + amount + '</span></div>';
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
        if (!results.evals[p.id]) return;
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
      (el.btnNextHand.hidden ? '' : '<button class="btn primary" id="nextHandBtn">开始下一手</button>') +
      '</div></div>';

    openModal('本手结算', html);
    const nextHandBtn = document.getElementById('nextHandBtn');
    if (nextHandBtn) nextHandBtn.addEventListener('click', function () { closeModal(); Main.nextHand(); });
    document.getElementById('verifyThisHand').addEventListener('click', function () {
      const rec = game.history[game.history.length - 1];
      Main.verifyHand(rec);
    });
  }

  // -------------------- 弹窗工具 --------------------
  function openModal(title, bodyHtml) {
    el.modalTitle.textContent = title;
    el.modalBody.innerHTML = bodyHtml;
    if (!el.modalMask.open) el.modalMask.showModal();
    el.modalMask.scrollTop = 0;
    el.modalClose.focus({ preventScroll: true });
  }
  function closeModal() { el.modalMask.close(); }

  // -------------------- 工具 --------------------
  function potGrand(gs) {
    let t = 0;
    gs.potList.forEach(function (pt) { t += pt.amount; });
    if (!gs.handComplete) game.players.forEach(function (p) { t += p.streetContribution; });
    return t;
  }
  function nameById(id) { const p = playerById(id); return p ? p.name : id; }
  function playerById(id) { for (let i = 0; i < game.players.length; i++) if (game.players[i].id === id) return game.players[i]; return null; }
  function streetName(s) { return { preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌', showdown: '摊牌' }[s] || s; }
  function actionCn(a) { return { fold: '弃牌', check: '过牌', call: '跟注', raise: '加注', allin: 'All-in' }[a] || a; }
  function kv(k, v) { return '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>'; }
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
