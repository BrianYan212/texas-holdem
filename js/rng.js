/* =========================================================================
 * rng.js  ——  随机种子、确定性 PRNG、SHA-256 承诺、种子派生
 *
 * 设计要点：
 *  - 128 位（4 x 32bit）种子，优先用 crypto.getRandomValues 生成
 *  - 确定性 PRNG 使用 sfc32（同一种子永远产生相同序列）
 *  - 从主种子派生 deckSeed / aiSeedA..D，彼此独立，互不影响
 *  - SHA-256 承诺（异步，使用 SubtleCrypto；离线可用）
 * ========================================================================= */

const RNG = (function () {
  'use strict';

  // -------------------- 128 位种子 --------------------
  // 返回一个 8 字节十六进制字符串数组不方便，这里用 4 个 uint32 表示，
  // 并提供 hex 字符串形式（32 个 hex 字符 = 128 bit）。

  function generateSeed128() {
    const arr = new Uint32Array(4);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(arr);
    } else {
      // 极端降级（几乎不会发生）：混合多个熵源，绝不只用毫秒时间
      const now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : 0;
      let s = (Date.now() ^ (now * 1e6)) >>> 0;
      for (let i = 0; i < 4; i++) {
        // xorshift 扩散
        s ^= s << 13; s >>>= 0;
        s ^= s >> 17;
        s ^= s << 5; s >>>= 0;
        arr[i] = s >>> 0;
      }
    }
    return uint32ArrayToHex(arr);
  }

  function uint32ArrayToHex(arr) {
    let out = '';
    for (let i = 0; i < arr.length; i++) {
      out += (arr[i] >>> 0).toString(16).padStart(8, '0');
    }
    return out;
  }

  function hexToUint32Array(hex) {
    hex = String(hex).replace(/[^0-9a-fA-F]/g, '');
    const n = Math.ceil(hex.length / 8);
    const arr = new Uint32Array(Math.max(n, 1));
    for (let i = 0; i < n; i++) {
      const chunk = hex.slice(i * 8, i * 8 + 8).padEnd(8, '0');
      arr[i] = parseInt(chunk, 16) >>> 0;
    }
    return arr;
  }

  // -------------------- sfc32 确定性 PRNG --------------------
  // 输入 4 个 uint32 作为状态；产出 [0,1) 浮点与整数区间函数。
  function makeSfc32(a, b, c, d) {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    function next() {
      a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
      let t = (a + b) >>> 0;
      a = b ^ (b >>> 9);
      b = (c + (c << 3)) >>> 0;
      c = (c << 21) | (c >>> 11);
      d = (d + 1) >>> 0;
      t = (t + d) >>> 0;
      c = (c + t) >>> 0;
      return t >>> 0;
    }
    return {
      nextUint32: next,
      // [0,1)
      nextFloat: function () {
        return next() / 4294967296;
      },
      // 整数 [0, n)
      nextInt: function (n) {
        // 拒绝采样避免模偏差
        if (n <= 0) return 0;
        const RANGE = 4294967296; // 2^32
        // 注意：不要用 >>> 0，否则当 (RANGE % n)===0 时 limit 会被截断为 0
        const limit = RANGE - (RANGE % n);
        let x;
        do { x = next() >>> 0; } while (x >= limit);
        return x % n;
      }
    };
  }

  // 从 hex 种子创建 PRNG
  function prngFromSeedHex(hex) {
    const s = hexToUint32Array(hex);
    // 保证至少 4 个字，不足补熵扩散
    let a = s[0] || 0x9e3779b9;
    let b = s[1] || 0x243f6a88;
    let c = s[2] || 0xb7e15162;
    let d = s[3] || 0x85a308d3;
    const gen = makeSfc32(a, b, c, d);
    // 预热，抛弃前若干个输出，避免种子低位相似导致早期相关
    for (let i = 0; i < 16; i++) gen.nextUint32();
    return gen;
  }

  // -------------------- 种子派生 --------------------
  // 用一个确定性方式，从 masterSeed + 标签派生出子种子（hex）。
  // 保证 deckSeed 与 aiSeed 彼此独立：不同标签 -> 不同 PRNG 流。
  function deriveSeedHex(masterHex, label) {
    // 将 label 转成数字，混入初始状态
    let h = 0x811c9dc5 >>> 0; // FNV-ish
    const str = String(masterHex) + '::' + String(label);
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    const base = hexToUint32Array(masterHex);
    const gen = makeSfc32(
      (base[0] ^ h) >>> 0,
      (base[1] ^ Math.imul(h, 2654435761)) >>> 0,
      (base[2] ^ (h << 7 | h >>> 25)) >>> 0,
      (base[3] ^ ~h) >>> 0
    );
    for (let i = 0; i < 8; i++) gen.nextUint32();
    const out = new Uint32Array(4);
    for (let i = 0; i < 4; i++) out[i] = gen.nextUint32();
    return uint32ArrayToHex(out);
  }

  // 从主种子一次性派生出全部子种子
  function deriveAll(masterHex, aiCount) {
    const result = { deckSeed: deriveSeedHex(masterHex, 'deck') };
    const labels = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    for (let i = 0; i < (aiCount || 4); i++) {
      result['aiSeed' + labels[i]] = deriveSeedHex(masterHex, 'ai:' + labels[i]);
    }
    return result;
  }

  // -------------------- SHA-256 承诺 --------------------
  // 优先用 SubtleCrypto（离线可用，无网络）。提供同步降级实现以防万一。
  async function sha256Hex(message) {
    const enc = new TextEncoder();
    const data = enc.encode(message);
    if (typeof crypto !== 'undefined' && crypto.subtle && crypto.subtle.digest) {
      try {
        const buf = await crypto.subtle.digest('SHA-256', data);
        return bufToHex(buf);
      } catch (e) {
        // 某些 file:// 环境 subtle 可能不可用，降级
        return sha256HexPure(message);
      }
    }
    return sha256HexPure(message);
  }

  function bufToHex(buffer) {
    const bytes = new Uint8Array(buffer);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  // 纯 JS SHA-256（同步）——用于 file:// 下 subtle 不可用的降级路径
  function sha256HexPure(ascii) {
    function rightRotate(value, amount) {
      return (value >>> amount) | (value << (32 - amount));
    }
    const mathPow = Math.pow;
    const maxWord = mathPow(2, 32);
    let result = '';
    const words = [];
    const asciiBitLength = ascii.length * 8;

    let hash = sha256HexPure.h = sha256HexPure.h || [];
    const k = sha256HexPure.k = sha256HexPure.k || [];
    let primeCounter = k.length;

    const isComposite = {};
    for (let candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (let i = 0; i < 313; i += candidate) {
          isComposite[i] = candidate;
        }
        hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
      }
    }

    // 用 UTF-8 字节
    const utf8 = unescape(encodeURIComponent(ascii));
    const bitLength = utf8.length * 8;
    let asciiArr = utf8;

    asciiArr += '\x80';
    while ((asciiArr.length % 64) - 56) asciiArr += '\x00';
    for (let i = 0; i < asciiArr.length; i++) {
      const j = asciiArr.charCodeAt(i);
      if (j >> 8) return ''; // 不应发生
      words[i >> 2] |= j << ((3 - i) % 4) * 8;
    }
    words[words.length] = (bitLength / maxWord) | 0;
    words[words.length] = bitLength;

    hash = hash.slice(0, 8);

    for (let j = 0; j < words.length;) {
      const w = words.slice(j, (j += 16));
      const oldHash = hash.slice(0);
      hash = hash.slice(0, 8);

      for (let i = 0; i < 64; i++) {
        const w15 = w[i - 15], w2 = w[i - 2];
        const a = hash[0], e = hash[4];
        const temp1 = hash[7]
          + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25))
          + ((e & hash[5]) ^ ((~e) & hash[6]))
          + k[i]
          + (w[i] = (i < 16) ? (w[i] | 0) : (
            (w[i - 16]
              + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3))
              + w[i - 7]
              + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))
            ) | 0
          ));
        const temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22))
          + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash = [(temp1 + temp2) | 0].concat(hash);
        hash[4] = (hash[4] + temp1) | 0;
      }

      for (let i = 0; i < 8; i++) {
        hash[i] = (hash[i] + oldHash[i]) | 0;
      }
    }

    for (let i = 0; i < 8; i++) {
      for (let j = 3; j + 1; j--) {
        const b = (hash[i] >> (j * 8)) & 255;
        result += ((b < 16) ? '0' : '') + b.toString(16);
      }
    }
    return result;
  }

  return {
    generateSeed128: generateSeed128,
    prngFromSeedHex: prngFromSeedHex,
    deriveSeedHex: deriveSeedHex,
    deriveAll: deriveAll,
    sha256Hex: sha256Hex,
    uint32ArrayToHex: uint32ArrayToHex,
    hexToUint32Array: hexToUint32Array,
    makeSfc32: makeSfc32
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RNG;
}
