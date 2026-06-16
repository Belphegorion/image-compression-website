/**
 * arithmetic.js — Arithmetic Coding (Integer Implementation)
 *
 * Uses integer arithmetic with a 32-bit register to avoid floating-point
 * precision issues. Based on the classic Witten-Neal-Cleary model with
 * a simple order-0 adaptive model (frequency counts updated as we go).
 *
 * encode(buffer) → { encoded: Buffer, model: Object, stats: Object }
 * decode(encoded, model, originalLength) → Buffer
 */

'use strict';

const PRECISION   = 32;
const FULL        = 0xFFFFFFFF >>> 0;  // 2^32 - 1
const HALF        = 0x80000000 >>> 0;  // 2^31
const QUARTER     = 0x40000000 >>> 0;  // 2^30
const THREE_QRTR  = 0xC0000000 >>> 0;  // 3 * 2^30
const EOF_SYMBOL  = 256; // virtual end-of-stream symbol
const ALPHABET    = 257; // 0..255 + EOF

// ── Build cumulative frequency model from buffer ───────────────────────────

function buildModel(buffer) {
  const freq = new Uint32Array(ALPHABET + 1); // freq[i] = count of symbol i
  for (let i = 0; i <= ALPHABET; i++) freq[i] = 1; // Laplace smoothing

  for (const byte of buffer) {
    freq[byte]++;
  }
  freq[EOF_SYMBOL]++; // ensure EOF has weight

  // Build cumulative frequency table
  // cum[i] = sum of freq[0..i-1], cum[ALPHABET] = total
  const cum = new Uint32Array(ALPHABET + 2);
  cum[0] = 0;
  for (let i = 0; i < ALPHABET + 1; i++) {
    cum[i + 1] = cum[i] + freq[i];
  }

  return { freq: Array.from(freq), cum: Array.from(cum), total: cum[ALPHABET + 1] };
}

// ── Encode ────────────────────────────────────────────────────────────────

function encode(inputBuffer) {
  if (!Buffer.isBuffer(inputBuffer)) inputBuffer = Buffer.from(inputBuffer);

  const startTime = Date.now();
  const model = buildModel(inputBuffer);
  const { cum, total } = model;

  let low  = 0 >>> 0;
  let high = FULL >>> 0;
  let pending = 0; // pending bits (scale3 counter)

  const bits = []; // output bit stream

  function emitBit(bit) {
    bits.push(bit);
    // Emit pending opposite bits
    for (let i = 0; i < pending; i++) {
      bits.push(1 - bit);
    }
    pending = 0;
  }

  function encodeSymbol(sym) {
    const range = high - low + 1;
    // Use BigInt only for the multiplication step to avoid 32-bit overflow
    high = (low + Math.floor(Number(BigInt(range) * BigInt(cum[sym + 1])) / total) - 1) >>> 0;
    low  = (low + Math.floor(Number(BigInt(range) * BigInt(cum[sym]))     / total)) >>> 0;

    while (true) {
      if (high < HALF) {
        emitBit(0);
      } else if (low >= HALF) {
        emitBit(1);
        low  = (low  - HALF) >>> 0;
        high = (high - HALF) >>> 0;
      } else if (low >= QUARTER && high < THREE_QRTR) {
        pending++;
        low  = (low  - QUARTER) >>> 0;
        high = (high - QUARTER) >>> 0;
      } else {
        break;
      }
      low  = (low  << 1) >>> 0;
      high = ((high << 1) | 1) >>> 0;
    }
  }

  // Encode all bytes
  for (const byte of inputBuffer) {
    encodeSymbol(byte);
  }
  // Encode EOF
  encodeSymbol(EOF_SYMBOL);

  // Flush remaining bits
  pending++;
  if (low < QUARTER) {
    emitBit(0);
  } else {
    emitBit(1);
  }

  // Pack bits into bytes
  while (bits.length % 8 !== 0) bits.push(0);
  const encodedBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i + b];
    }
    encodedBytes.push(byte);
  }

  const encoded = Buffer.from(encodedBytes);
  const elapsed = Date.now() - startTime;

  const stats = {
    algorithm: 'arithmetic',
    originalSize: inputBuffer.length,
    encodedSize: encoded.length,
    modelSize: JSON.stringify(model).length,
    totalSize: encoded.length + JSON.stringify(model).length,
    compressionRatio: (inputBuffer.length / encoded.length).toFixed(3),
    spaceSaving: (((inputBuffer.length - encoded.length) / inputBuffer.length) * 100).toFixed(2) + '%',
    totalBitsEmitted: bits.length,
    avgBitsPerSymbol: (bits.length / inputBuffer.length).toFixed(3),
    uniqueSymbols: model.freq.filter((f, i) => i < 256 && f > 1).length,
    processingMs: elapsed
  };

  return {
    encoded,
    model,
    originalLength: inputBuffer.length,
    stats
  };
}

// ── Decode ────────────────────────────────────────────────────────────────

function decode(encodedBuffer, model, originalLength) {
  if (!Buffer.isBuffer(encodedBuffer)) encodedBuffer = Buffer.from(encodedBuffer);

  const { cum, total } = model;

  // Unpack bytes to bit array
  const bits = [];
  for (const byte of encodedBuffer) {
    for (let b = 7; b >= 0; b--) {
      bits.push((byte >> b) & 1);
    }
  }

  let bitPos = 0;
  function readBit() {
    return bitPos < bits.length ? bits[bitPos++] : 0;
  }

  let low  = 0 >>> 0;
  let high = FULL >>> 0;
  let value = 0 >>> 0;

  // Initialize value with first PRECISION bits
  for (let i = 0; i < PRECISION; i++) {
    value = ((value << 1) | readBit()) >>> 0;
  }

  function decodeSymbol() {
    const range = high - low + 1;
    // Find symbol where cum[sym] <= scaled_value < cum[sym+1]
    const scaled = Math.floor(Number(BigInt(value - low + 1) * BigInt(total) - BigInt(1)) / BigInt(range));

    // Binary search in cum table
    let lo = 0, hi = ALPHABET;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= scaled) lo = mid;
      else hi = mid;
    }
    const sym = lo;

    // Update range
    high = (low + Math.floor(Number(BigInt(range) * BigInt(cum[sym + 1])) / total) - 1) >>> 0;
    low  = (low + Math.floor(Number(BigInt(range) * BigInt(cum[sym]))     / total)) >>> 0;

    // Renormalize
    while (true) {
      if (high < HALF) {
        // nothing to subtract
      } else if (low >= HALF) {
        low   = (low  - HALF) >>> 0;
        high  = (high - HALF) >>> 0;
        value = (value - HALF) >>> 0;
      } else if (low >= QUARTER && high < THREE_QRTR) {
        low   = (low  - QUARTER) >>> 0;
        high  = (high - QUARTER) >>> 0;
        value = (value - QUARTER) >>> 0;
      } else {
        break;
      }
      low   = (low   << 1) >>> 0;
      high  = ((high  << 1) | 1) >>> 0;
      value = ((value << 1) | readBit()) >>> 0;
    }

    return sym;
  }

  const result = [];
  while (result.length < originalLength) {
    const sym = decodeSymbol();
    if (sym === EOF_SYMBOL) break;
    result.push(sym);
  }

  return Buffer.from(result);
}

// ── Exports ────────────────────────────────────────────────────────────────

module.exports = { encode, decode, buildModel };
