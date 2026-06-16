/**
 * deflate_like.js — LZ77 + Huffman (Deflate-style) Compression
 *
 * Pipeline:
 *   1. LZ77 tokenization (sliding window)
 *   2. Huffman coding on the token stream
 *   3. Packed binary output
 *
 * Format (binary):
 *   [4 bytes: original length]
 *   [4 bytes: huffman tree JSON length]
 *   [N bytes: huffman tree JSON]
 *   [4 bytes: encoded data length]
 *   [M bytes: huffman-encoded LZ77 tokens]
 *
 * This gives significantly better compression than either alone.
 */

'use strict';

const lz77    = require('./lz77');
const huffman = require('./huffman');

// ── Encode ────────────────────────────────────────────────────────────────

function encode(inputBuffer, windowSize = 8192, lookAhead = 128) {
  if (!Buffer.isBuffer(inputBuffer)) inputBuffer = Buffer.from(inputBuffer);

  const startTime = Date.now();

  // Step 1: LZ77 tokenization
  const lzResult = lz77.encode(inputBuffer, windowSize, lookAhead);

  // Step 2: Serialize LZ77 tokens to intermediate byte stream
  // We use a compact token format for Huffman input:
  //   literal:    [0x00, byte]
  //   reference:  [0x01, offsetHi, offsetLo, length]
  // (we drop the "next" literal from LZ77 and encode it as a separate literal)
  const tokenBytes = lzResult.encoded; // already serialized by lz77.js

  // Step 3: Huffman encode the LZ77 byte stream
  const hufResult = huffman.encode(tokenBytes);

  // Step 4: Pack into final output buffer
  const treeJsonBuf = Buffer.from(hufResult.treeJson, 'utf8');
  const origLenBuf  = Buffer.allocUnsafe(4);
  const treeLenBuf  = Buffer.allocUnsafe(4);
  const dataLenBuf  = Buffer.allocUnsafe(4);
  const lzLenBuf    = Buffer.allocUnsafe(4);

  origLenBuf.writeUInt32BE(inputBuffer.length, 0);
  treeLenBuf.writeUInt32BE(treeJsonBuf.length, 0);
  dataLenBuf.writeUInt32BE(hufResult.encoded.length, 0);
  lzLenBuf.writeUInt32BE(tokenBytes.length, 0);

  const paddingBuf = Buffer.from([hufResult.paddingBits]);

  const output = Buffer.concat([
    origLenBuf,     // 4 bytes: original length
    treeLenBuf,     // 4 bytes: tree JSON length
    treeJsonBuf,    // N bytes: tree JSON
    lzLenBuf,       // 4 bytes: LZ77 token stream length
    paddingBuf,     // 1 byte: Huffman padding bits
    dataLenBuf,     // 4 bytes: encoded data length
    hufResult.encoded  // M bytes: Huffman-encoded data
  ]);

  const elapsed = Date.now() - startTime;

  const stats = {
    algorithm: 'deflate-like (lz77+huffman)',
    originalSize: inputBuffer.length,
    lz77TokenBytes: tokenBytes.length,
    lz77Ratio: (inputBuffer.length / tokenBytes.length).toFixed(3),
    huffmanEncodedBytes: hufResult.encoded.length,
    huffmanRatio: (tokenBytes.length / hufResult.encoded.length).toFixed(3),
    finalSize: output.length,
    overallRatio: (inputBuffer.length / output.length).toFixed(3),
    spaceSaving: (((inputBuffer.length - output.length) / inputBuffer.length) * 100).toFixed(2) + '%',
    lz77Stats: lzResult.stats,
    huffmanStats: hufResult.stats,
    processingMs: elapsed
  };

  return { encoded: output, stats };
}

// ── Decode ────────────────────────────────────────────────────────────────

function decode(encodedBuffer) {
  if (!Buffer.isBuffer(encodedBuffer)) encodedBuffer = Buffer.from(encodedBuffer);

  let offset = 0;

  // Read header
  const originalLength = encodedBuffer.readUInt32BE(offset); offset += 4;
  const treeJsonLength = encodedBuffer.readUInt32BE(offset); offset += 4;
  const treeJson = encodedBuffer.slice(offset, offset + treeJsonLength).toString('utf8'); offset += treeJsonLength;
  const lzLength = encodedBuffer.readUInt32BE(offset); offset += 4;
  const paddingBits = encodedBuffer[offset]; offset += 1;
  const dataLength = encodedBuffer.readUInt32BE(offset); offset += 4;
  const huffmanData = encodedBuffer.slice(offset, offset + dataLength);

  // Step 1: Huffman decode to get LZ77 token stream
  const lzTokenBytes = huffman.decode(huffmanData, treeJson, lzLength, paddingBits);

  // Step 2: LZ77 decode to get original data
  const original = lz77.decode(lzTokenBytes, originalLength);

  return original;
}

// ── Exports ────────────────────────────────────────────────────────────────

module.exports = { encode, decode };
