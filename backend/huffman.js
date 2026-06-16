/**
 * huffman.js — Pure Huffman Coding implementation
 *
 * Supports:
 *   - buildFrequencyTable(buffer)
 *   - buildHuffmanTree(freqTable)
 *   - buildCodeTable(tree)
 *   - encode(buffer)  → { encoded: Buffer, tree: Object, stats: Object }
 *   - decode(encoded, tree) → Buffer
 */

'use strict';

// ── Min-heap (priority queue) ──────────────────────────────────────────────

class MinHeap {
  constructor() { this._data = []; }

  push(node) {
    this._data.push(node);
    this._bubbleUp(this._data.length - 1);
  }

  pop() {
    const top = this._data[0];
    const last = this._data.pop();
    if (this._data.length > 0) {
      this._data[0] = last;
      this._sinkDown(0);
    }
    return top;
  }

  get size() { return this._data.length; }

  _bubbleUp(i) {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this._data[parent].freq <= this._data[i].freq) break;
      [this._data[parent], this._data[i]] = [this._data[i], this._data[parent]];
      i = parent;
    }
  }

  _sinkDown(i) {
    const n = this._data.length;
    while (true) {
      let smallest = i;
      const l = 2 * i + 1, r = 2 * i + 2;
      if (l < n && this._data[l].freq < this._data[smallest].freq) smallest = l;
      if (r < n && this._data[r].freq < this._data[smallest].freq) smallest = r;
      if (smallest === i) break;
      [this._data[smallest], this._data[i]] = [this._data[i], this._data[smallest]];
      i = smallest;
    }
  }
}

// ── Frequency table ────────────────────────────────────────────────────────

function buildFrequencyTable(buffer) {
  const freq = new Map();
  for (const byte of buffer) {
    freq.set(byte, (freq.get(byte) || 0) + 1);
  }
  return freq;
}

// ── Build Huffman tree ─────────────────────────────────────────────────────

function buildHuffmanTree(freqTable) {
  if (freqTable.size === 0) return null;

  const heap = new MinHeap();

  for (const [symbol, freq] of freqTable) {
    heap.push({ symbol, freq, left: null, right: null });
  }

  // Edge case: single symbol
  if (heap.size === 1) {
    const leaf = heap.pop();
    return { symbol: null, freq: leaf.freq, left: leaf, right: null };
  }

  while (heap.size > 1) {
    const left = heap.pop();
    const right = heap.pop();
    heap.push({
      symbol: null,
      freq: left.freq + right.freq,
      left,
      right
    });
  }

  return heap.pop();
}

// ── Build code table (symbol → bit string) ────────────────────────────────

function buildCodeTable(tree) {
  const table = new Map(); // symbol (number 0-255) → bit string e.g. "101"

  function traverse(node, prefix) {
    if (!node) return;
    if (node.left === null && node.right === null) {
      // Leaf node
      table.set(node.symbol, prefix || '0'); // single-symbol edge case
      return;
    }
    traverse(node.left, prefix + '0');
    traverse(node.right, prefix + '1');
  }

  traverse(tree, '');
  return table;
}

// ── Encode ────────────────────────────────────────────────────────────────
// Returns { encoded: Buffer, treeJson: string, originalLength: number, stats }

function encode(inputBuffer) {
  if (!Buffer.isBuffer(inputBuffer)) inputBuffer = Buffer.from(inputBuffer);

  const startTime = Date.now();
  const freqTable = buildFrequencyTable(inputBuffer);
  const tree = buildHuffmanTree(freqTable);
  const codeTable = buildCodeTable(tree);

  // Build bit string
  let bitString = '';
  for (const byte of inputBuffer) {
    bitString += codeTable.get(byte);
  }

  // Pad to multiple of 8
  const paddingBits = (8 - (bitString.length % 8)) % 8;
  bitString += '0'.repeat(paddingBits);

  // Convert bit string to bytes
  const encodedBytes = [];
  for (let i = 0; i < bitString.length; i += 8) {
    encodedBytes.push(parseInt(bitString.slice(i, i + 8), 2));
  }

  const encodedBuffer = Buffer.from(encodedBytes);

  // Serialize tree for storage/transmission (compact JSON)
  const treeJson = serializeTree(tree);

  const elapsed = Date.now() - startTime;

  const stats = {
    algorithm: 'huffman',
    originalSize: inputBuffer.length,
    encodedSize: encodedBuffer.length,
    treeSize: Buffer.byteLength(treeJson, 'utf8'),
    totalSize: encodedBuffer.length + Buffer.byteLength(treeJson, 'utf8'),
    compressionRatio: (inputBuffer.length / (encodedBuffer.length + Buffer.byteLength(treeJson, 'utf8'))).toFixed(3),
    spaceSaving: (((inputBuffer.length - encodedBuffer.length - Buffer.byteLength(treeJson, 'utf8')) / inputBuffer.length) * 100).toFixed(2) + '%',
    paddingBits,
    uniqueSymbols: freqTable.size,
    avgBitsPerSymbol: (bitString.length / inputBuffer.length).toFixed(3),
    processingMs: elapsed,
    // Top 5 symbols by frequency
    topSymbols: [...freqTable.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([sym, freq]) => ({
        symbol: sym,
        char: sym >= 32 && sym < 127 ? String.fromCharCode(sym) : `0x${sym.toString(16).padStart(2, '0')}`,
        frequency: freq,
        code: codeTable.get(sym),
        bits: codeTable.get(sym).length
      }))
  };

  return {
    encoded: encodedBuffer,
    treeJson,
    originalLength: inputBuffer.length,
    paddingBits,
    stats
  };
}

// ── Decode ─────────────────────────────────────────────────────────────────

function decode(encodedBuffer, treeJson, originalLength, paddingBits) {
  if (!Buffer.isBuffer(encodedBuffer)) encodedBuffer = Buffer.from(encodedBuffer);

  const tree = deserializeTree(treeJson);

  // Convert bytes back to bit string
  let bitString = '';
  for (const byte of encodedBuffer) {
    bitString += byte.toString(2).padStart(8, '0');
  }

  // Remove padding
  if (paddingBits > 0) {
    bitString = bitString.slice(0, -paddingBits);
  }

  // Single-symbol edge case
  if (tree.left && tree.right === null) {
    return Buffer.alloc(originalLength, tree.left.symbol);
  }

  // Walk tree with bits
  const result = [];
  let node = tree;

  for (const bit of bitString) {
    node = bit === '0' ? node.left : node.right;
    if (node.left === null && node.right === null) {
      result.push(node.symbol);
      node = tree;
      if (result.length === originalLength) break;
    }
  }

  return Buffer.from(result);
}

// ── Tree serialization ─────────────────────────────────────────────────────
// Compact format: leaf = [symbol, freq], internal = [null, freq, left, right]

function serializeTree(node) {
  function toObj(n) {
    if (!n) return null;
    if (n.left === null && n.right === null) {
      return { s: n.symbol, f: n.freq };
    }
    return { f: n.freq, l: toObj(n.left), r: toObj(n.right) };
  }
  return JSON.stringify(toObj(node));
}

function deserializeTree(json) {
  function fromObj(o) {
    if (!o) return null;
    if ('s' in o) {
      return { symbol: o.s, freq: o.f, left: null, right: null };
    }
    return { symbol: null, freq: o.f, left: fromObj(o.l), right: fromObj(o.r) };
  }
  return fromObj(JSON.parse(json));
}

// ── Exports ────────────────────────────────────────────────────────────────

module.exports = {
  buildFrequencyTable,
  buildHuffmanTree,
  buildCodeTable,
  encode,
  decode,
  serializeTree,
  deserializeTree
};
