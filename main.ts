const fs = require('node:fs');

// Top-10 word frequency, tuned for least CPU. Words up to 10 letters
// are packed into one exact integer (base 32, digit = letter - 96; the
// non-zero leading digit also encodes the length) and counted in a
// custom open-addressing table, so no string is allocated per
// occurrence. Longer words go in a Map keyed by the word itself, so
// distinct words are never merged. Only winners are decoded.

const LEFT = [1, 32, 1024, 32768, 1048576, 33554432, 1073741824,
  34359738368, 1099511627776, 35184372088832, 1125899906842624];

function decode(code) {
  let word = '';
  while (code > 0) {
    const digit = code % 32;
    word = String.fromCharCode(digit + 96) + word;
    code = (code - digit) / 32;
  }
  return word;
}

function solve(buf) {
  const n = buf.length;

  let cap = 16384;
  while (cap < 262144 && cap * 10 < n) cap *= 2;
  let mask = cap - 1;
  let keys = new Float64Array(cap);
  let counts = new Int32Array(cap);
  let lens = new Uint8Array(cap);
  let slots = [];
  const longWords = new Map();

  function grow() {
    const oldKeys = keys;
    const oldCounts = counts;
    const oldLens = lens;
    const oldSlots = slots;
    cap *= 2;
    mask = cap - 1;
    keys = new Float64Array(cap);
    counts = new Int32Array(cap);
    lens = new Uint8Array(cap);
    slots = [];
    for (let s = 0; s < oldSlots.length; s++) {
      const old = oldSlots[s];
      const code = oldKeys[old];
      let idx = (Math.imul(code | 0, 2654435761) ^
        Math.imul((code / 4294967296) | 0, 2246822519)) & mask;
      while (keys[idx] !== 0) idx = (idx + 1) & mask;
      keys[idx] = code;
      counts[idx] = oldCounts[old];
      lens[idx] = oldLens[old];
      slots.push(idx);
    }
  }

  let code = 0;
  let len = 0;
  let start = 0;

  for (let i = 0; i <= n; i++) {
    const b = i < n ? buf[i] : 32;
    if (b > 96 && b < 123) {
      if (len === 0) start = i;
      if (len < 10) code = code * 32 + (b - 96);
      len++;
    } else if (len !== 0) {
      if (len <= 10) {
        let idx = (Math.imul(code | 0, 2654435761) ^
          Math.imul((code / 4294967296) | 0, 2246822519)) & mask;
        while (true) {
          const k = keys[idx];
          if (k === code) {
            counts[idx]++;
            break;
          }
          if (k === 0) {
            if (slots.length * 10 > cap * 7) {
              grow();
              idx = (Math.imul(code | 0, 2654435761) ^
                Math.imul((code / 4294967296) | 0, 2246822519)) & mask;
              while (keys[idx] !== 0) idx = (idx + 1) & mask;
            }
            keys[idx] = code;
            counts[idx] = 1;
            lens[idx] = len;
            slots.push(idx);
            break;
          }
          idx = (idx + 1) & mask;
        }
      } else {
        const word = buf.toString('latin1', start, i);
        const c = longWords.get(word);
        longWords.set(word, c === undefined ? 1 : c + 1);
      }
      code = 0;
      len = 0;
    }
  }

  const distinct = slots.length + longWords.size;
  if (distinct === 0) return '';

  // Threshold: the 10th largest count (with multiplicity).
  let threshold = 0;
  if (distinct > 10) {
    const top = [];
    for (let s = 0; s < slots.length; s++) {
      const c = counts[slots[s]];
      if (top.length < 10 || c > top[9]) {
        let j = top.length < 10 ? top.length : 9;
        while (j > 0 && top[j - 1] < c) {
          top[j] = top[j - 1];
          j--;
        }
        top[j] = c;
      }
    }
    for (const c of longWords.values()) {
      if (top.length < 10 || c > top[9]) {
        let j = top.length < 10 ? top.length : 9;
        while (j > 0 && top[j - 1] < c) {
          top[j] = top[j - 1];
          j--;
        }
        top[j] = c;
      }
    }
    threshold = top[9];
  }

  // Winners above the threshold, plus the lexicographically
  // smallest words tied at the threshold to fill the ten places.
  // Packed words compare lexicographically by their left-aligned
  // packing (trailing zero digits make a prefix word come first).
  const winners = [];
  const tied = [];
  let tiedWorst = -1;

  function considerTied(entry) {
    // entry: {left, code, word, count}; exactly one of code/word set.
    if (tied.length < tiedSlots) {
      tied.push(entry);
      if (tied.length === tiedSlots) refreshWorst();
      return;
    }
    if (tiedSlots === 0) return;
    const worst = tied[tiedWorst];
    let smaller;
    if (entry.word === null && worst.word === null) {
      smaller = entry.left < worst.left;
    } else {
      if (entry.word === null) entry.word = decode(entry.code);
      if (worst.word === null) worst.word = decode(worst.code);
      smaller = entry.word < worst.word;
    }
    if (smaller) {
      tied[tiedWorst] = entry;
      refreshWorst();
    }
  }

  function refreshWorst() {
    tiedWorst = 0;
    for (let t = 1; t < tied.length; t++) {
      const a = tied[t];
      const w = tied[tiedWorst];
      let bigger;
      if (a.word === null && w.word === null) {
        bigger = a.left > w.left;
      } else {
        if (a.word === null) a.word = decode(a.code);
        if (w.word === null) w.word = decode(w.code);
        bigger = a.word > w.word;
      }
      if (bigger) tiedWorst = t;
    }
  }

  let above = 0;
  for (let s = 0; s < slots.length; s++) {
    if (counts[slots[s]] > threshold) above++;
  }
  for (const c of longWords.values()) {
    if (c > threshold) above++;
  }
  const tiedSlots = Math.min(10, distinct) - above;

  for (let s = 0; s < slots.length; s++) {
    const idx = slots[s];
    const c = counts[idx];
    if (c > threshold) {
      winners.push({ word: decode(keys[idx]), count: c });
    } else if (c === threshold && tiedSlots > 0) {
      const packed = keys[idx];
      const left = packed * LEFT[10 - lens[idx]];
      // Cheap rejection once the tied list is full of packed words.
      if (tied.length === tiedSlots && tied[tiedWorst].word === null &&
          left >= tied[tiedWorst].left) {
        continue;
      }
      considerTied({ left, code: packed, word: null, count: c });
    }
  }
  for (const [word, c] of longWords) {
    if (c > threshold) {
      winners.push({ word, count: c });
    } else if (c === threshold && tiedSlots > 0) {
      considerTied({ left: 0, code: 0, word, count: c });
    }
  }
  for (const entry of tied) {
    winners.push({
      word: entry.word === null ? decode(entry.code) : entry.word,
      count: entry.count,
    });
  }

  winners.sort((a, b) =>
    b.count - a.count || (a.word < b.word ? -1 : 1));

  let out = '';
  for (const w of winners) out += w.word + ' ' + w.count + '\n';
  return out;
}

let names = null;
try {
  names = fs.readdirSync('/input');
} catch {
  names = null;
}

if (names !== null && names.length > 0) {
  let name = names[0];
  for (const candidate of names) {
    if (candidate.endsWith('.in')) {
      name = candidate;
      break;
    }
  }
  const id = name.endsWith('.in') ? name.slice(0, -3) : name;
  const answer = solve(fs.readFileSync('/input/' + name));
  fs.writeFileSync('/output/' + id + '.out', answer);
} else {
  process.stdout.write(solve(fs.readFileSync(0)));
}
