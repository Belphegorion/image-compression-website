/**
 * lz77.js — LZ77 Sliding-Window Compression
 *
 * Produces a sequence of tokens:
 *   { offset: 0, length: 0, next: byte }  — literal
 *   { offset: N, length: L, next: byte }  — back-reference + next literal
 *
 * Encode returns a compact binary representation:
 *   Each token is encoded as:
 *     [flag byte][data...]
 *     flag = 0  → literal: [0x00][byte]            (2 bytes)
 *     flag = 1  → match:   [0x01][offset_hi][offset_lo][length][next]  (5 bytes)
 *
 * Window size: 32 KB (configurable)
 * Lookahead buffer: 258 bytes (configurable)
 */

'use strict';

const DEFAULT_WINDOW  = 32768;   // 32 KB
const DEFAULT_LOOK    = 258;     // max match length
const MIN_MATCH       = 3;       // minimum match to bother encoding as reference

// ── Encode ────────────────────────────────────────────────────────────────

function encode(inputBuffer, windowSize = DEFAULT_WINDOW, lookAhead = DEFAULT_LOOK) {
  if (!Buffer.isBuffer(inputBuffer)) inputBuffer = Buffer.from(inputBuffer);

  const startTime = Date.now();
  const n = inputBuffer.length;
  const tokens = [];
  let pos = 0;

  while (pos < n) {
    const { offset, length } = findLongestMatch(inputBuffer, pos, windowSize, lookAhead, MIN_MATCH);

    const nextByte = pos + length < n ? inputBuffer[pos + length] : 0;

    if (length >= MIN_MATCH) {
      tokens.push({ offset, length, next: nextByte });
      pos += length + 1;
    } else {
      tokens.push({ offset: 0, length: 0, next: inputBuffer[pos] });
      pos += 1;
    }
  }

  // Serialize tokens to binary
  const parts = [];
  for (const tok of tokens) {
    if (tok.length === 0) {
      // Literal
      parts.push(Buffer.from([0x00, tok.next]));
    } else {
      // Back-reference
      const offsetHi = (tok.offset >> 8) & 0xff;
      const offsetLo = tok.offset & 0xff;
      const len = Math.min(tok.length, 255);
      parts.push(Buffer.from([0x01, offsetHi, offsetLo, len, tok.next]));
    }
  }

  const encoded = Buffer.concat(parts);
  const elapsed = Date.now() - startTime;

  const matchTokens = tokens.filter(t => t.length >= MIN_MATCH).length;
  const literalTokens = tokens.length - matchTokens;

  const stats = {
    algorithm: 'lz77',
    originalSize: n,
    encodedSize: encoded.length,
    compressionRatio: (n / encoded.length).toFixed(3),
    spaceSaving: (((n - encoded.length) / n) * 100).toFixed(2) + '%',
    totalTokens: tokens.length,
    matchTokens,
    literalTokens,
    matchRatio: ((matchTokens / tokens.length) * 100).toFixed(1) + '%',
    windowSize,
    lookAheadSize: lookAhead,
    processingMs: elapsed
  };

  return { encoded, tokens, originalLength: n, stats };
}

// ── Find longest match ─────────────────────────────────────────────────────
// Scans the sliding window for the longest prefix match with the lookahead.

function findLongestMatch(buf, pos, windowSize, lookAhead, minMatch) {
  const n = buf.length;
  const windowStart = Math.max(0, pos - windowSize);

  let bestOffset = 0;
  let bestLength = 0;

  // Build a hash for quick candidate lookup (O(1) average instead of O(window))
  // For correctness-first approach we do linear scan; still fast enough for images

  const maxLength = Math.min(lookAhead, n - pos);

  for (let i = windowStart; i < pos; i++) {
    let len = 0;
    while (
      len < maxLength &&
      buf[i + len] === buf[pos + len]
    ) {
      len++;
    }

    if (len > bestLength) {
      bestLength = len;
      bestOffset = pos - i;
      if (bestLength >= lookAhead) break; // can't do better
    }
  }

  if (bestLength < minMatch) return { offset: 0, length: 0 };
  return { offset: bestOffset, length: bestLength };
}

// ── Decode ────────────────────────────────────────────────────────────────

function decode(encodedBuffer, originalLength) {
  if (!Buffer.isBuffer(encodedBuffer)) encodedBuffer = Buffer.from(encodedBuffer);

  const output = [];
  let i = 0;

  while (i < encodedBuffer.length && (originalLength == null || output.length < originalLength)) {
    const flag = encodedBuffer[i];
    i++;

    if (flag === 0x00) {
      // Literal
      if (i >= encodedBuffer.length) break;
      output.push(encodedBuffer[i]);
      i++;
    } else if (flag === 0x01) {
      // Back-reference
      if (i + 3 >= encodedBuffer.length) break;
      const offsetHi = encodedBuffer[i];
      const offsetLo = encodedBuffer[i + 1];
      const length = encodedBuffer[i + 2];
      const next = encodedBuffer[i + 3];
      i += 4;

      const offset = (offsetHi << 8) | offsetLo;

      if (offset === 0) {
        // Safety: treat as literal
        output.push(next);
        continue;
      }

      // Copy match bytes
      const start = output.length - offset;
      for (let j = 0; j < length; j++) {
        const srcIdx = start + j;
        if (srcIdx < 0 || srcIdx >= output.length + j) {
          // Out of bounds guard
          output.push(0);
        } else {
          output.push(output[srcIdx]);
        }
      }
      // Copy next literal
      output.push(next);
    } else {
      // Unknown flag — skip
      i++;
    }
  }

  return Buffer.from(output.slice(0, originalLength));
}

// ── Exports ────────────────────────────────────────────────────────────────

module.exports = { encode, decode, findLongestMatch };
