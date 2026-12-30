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
    const color = SUIT_COLOR[card.suit];
    const label = RANK_LABEL[card.rank];
    const sym = SUIT_SYMBOL[card.suit];
    const corner = '<text x="7" y="19" font-size="' + (card.rank === 10 ? 13 : 16) + '" font-weight="700">' + label +
      '</text><text x="8" y="31" font-size="12">' + sym + '</text>';
    return (
      '<svg class="card-svg" viewBox="0 0 60 84" width="' + (opts.w || 60) + '" height="' + (opts.h || 84) +
        '" role="img" aria-label="' + cardToString(card) + '" xmlns="http://www.w3.org/2000/svg">' +
      '<rect x=".5" y=".5" width="59" height="83" rx="6" fill="#f8f2e6" stroke="#cabb9f"/>' +
      '<g font-family="Georgia, serif" fill="' + color + '">' + corner +
      '<text x="31" y="57" text-anchor="middle" font-size="36">' + sym + '</text>' +
      '<g transform="rotate(180 30 42)">' + corner + '</g></g></svg>'
    );
  }

  function cardBackSVG() {
    return (
      '<svg class="card-svg" viewBox="0 0 60 84" width="60" height="84" role="img" aria-label="盖牌" xmlns="http://www.w3.org/2000/svg">' +
      '<rect x=".5" y=".5" width="59" height="83" rx="6" fill="#f0ddba" stroke="#908061"/>' +
      '<rect x="4" y="4" width="52" height="76" rx="4" fill="#173a2b"/>' +
      '<path d="M6 23 23 6 M6 35 35 6 M6 47 47 6 M6 59 54 11 M6 71 54 23 M12 78 54 36 M24 78 54 48 M36 78 54 60 M48 78 54 72" fill="none" stroke="#41634b"/>' +
      '<rect x="8" y="8" width="44" height="68" rx="3" fill="none" stroke="#a4814f"/>' +
      '<path d="m30 22 14 20-14 20-14-20z" fill="#214434" stroke="#d6b37d"/>' +
      '<text x="30" y="48" text-anchor="middle" font-family="Georgia, serif" font-size="20" fill="#eac68d">♠</text></svg>'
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
