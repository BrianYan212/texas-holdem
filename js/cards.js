/* =========================================================================
 * cards.js —— 牌与牌堆
 *
 *  - 52 张牌定义（rank 2..14, suit 0..3）
 *  - 用给定 PRNG 做确定性 Fisher-Yates 洗牌
 *  - SVG 牌面渲染（本地生成，无任何外部资源）
 * ========================================================================= */

const Cards = (function () {
  'use strict';

  // rank: 2..14 （11=J,12=Q,13=K,14=A）
  // suit: 0=♠spade,1=♥heart,2=♦diamond,3=♣club
  const SUITS = ['s', 'h', 'd', 'c'];
  const SUIT_SYMBOL = { s: '\u2660', h: '\u2665', d: '\u2666', c: '\u2663' };
  const SUIT_COLOR = { s: '#1a1a2e', c: '#1a1a2e', h: '#d62839', d: '#d62839' };
  const RANK_LABEL = {
    2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
    10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A'
  };

  // 生成标准 52 张有序牌堆
  function makeOrderedDeck() {
    const deck = [];
    for (let s = 0; s < 4; s++) {
      for (let r = 2; r <= 14; r++) {
        deck.push({ rank: r, suit: SUITS[s], id: SUITS[s] + r });
      }
    }
    return deck;
  }

  // 用 PRNG 做 Fisher-Yates 洗牌，返回新数组（不修改输入）
  // 同一 PRNG 序列 => 同一结果
  function shuffle(deck, prng) {
    const arr = deck.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = prng.nextInt(i + 1);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  // 依据 deckSeed 直接生成洗好的牌堆
  function shuffledDeckFromSeed(deckSeedHex) {
    const prng = RNG.prngFromSeedHex(deckSeedHex);
    return shuffle(makeOrderedDeck(), prng);
  }

  // 把牌堆序列化为紧凑字符串（用于承诺哈希 & 存档）
  function serializeDeck(deck) {
    return deck.map(function (c) { return c.id; }).join(',');
  }

  function cardToString(card) {
    return RANK_LABEL[card.rank] + SUIT_SYMBOL[card.suit];
  }

  // -------------------- SVG 牌面 --------------------
  function cardSVG(card, opts) {
    opts = opts || {};
    const w = opts.w || 60, h = opts.h || 84;
    const color = SUIT_COLOR[card.suit];
    const label = RANK_LABEL[card.rank];
    const sym = SUIT_SYMBOL[card.suit];
    const fs = card.rank === 10 ? 15 : 18;
    return (
      '<svg class="card-svg" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '" xmlns="http://www.w3.org/2000/svg">' +
      '<rect x="1" y="1" width="' + (w - 2) + '" height="' + (h - 2) + '" rx="7" ry="7" fill="#ffffff" stroke="#c9ced6" stroke-width="1"/>' +
      '<text x="6" y="20" font-family="Arial, sans-serif" font-size="' + fs + '" font-weight="700" fill="' + color + '">' + label + '</text>' +
      '<text x="6" y="36" font-family="Arial, sans-serif" font-size="14" fill="' + color + '">' + sym + '</text>' +
      '<text x="' + (w / 2) + '" y="' + (h / 2 + 12) + '" text-anchor="middle" font-family="Arial, sans-serif" font-size="30" fill="' + color + '">' + sym + '</text>' +
      '<text x="' + (w - 6) + '" y="' + (h - 8) + '" text-anchor="end" font-family="Arial, sans-serif" font-size="' + fs + '" font-weight="700" fill="' + color + '" transform="rotate(180 ' + (w - 6) + ' ' + (h - 14) + ')">' + label + '</text>' +
      '</svg>'
    );
  }

  function cardBackSVG(opts) {
    opts = opts || {};
    const w = opts.w || 60, h = opts.h || 84;
    return (
      '<svg class="card-svg" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h + '" xmlns="http://www.w3.org/2000/svg">' +
      '<rect x="1" y="1" width="' + (w - 2) + '" height="' + (h - 2) + '" rx="7" ry="7" fill="#2b5876" stroke="#1a3a52" stroke-width="1"/>' +
      '<rect x="6" y="6" width="' + (w - 12) + '" height="' + (h - 12) + '" rx="4" ry="4" fill="none" stroke="#7fb3d5" stroke-width="1.5" stroke-dasharray="3 2"/>' +
      '<circle cx="' + (w / 2) + '" cy="' + (h / 2) + '" r="10" fill="#4e7ea8"/>' +
      '<text x="' + (w / 2) + '" y="' + (h / 2 + 5) + '" text-anchor="middle" font-family="Arial" font-size="14" fill="#e8f0f8">\u2663</text>' +
      '</svg>'
    );
  }

  return {
    SUITS: SUITS,
    RANK_LABEL: RANK_LABEL,
    SUIT_SYMBOL: SUIT_SYMBOL,
    makeOrderedDeck: makeOrderedDeck,
    shuffle: shuffle,
    shuffledDeckFromSeed: shuffledDeckFromSeed,
    serializeDeck: serializeDeck,
    cardToString: cardToString,
    cardSVG: cardSVG,
    cardBackSVG: cardBackSVG
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Cards;
}
