'use strict';

/**
 * compressors.js — All compression algorithm implementations
 *
 * Each compressor receives a raw pixel Buffer (RGBA, width*height*4 bytes)
 * plus width/height, and returns { data: Buffer, stats: Object }
 *
 * Algorithms:
 *  1. huffman         — Huffman coding on raw pixel data
 *  2. rle             — Run-Length Encoding on pixel rows
 *  3. color_quantize  — Median-cut palette quantization
 *  4. grayscale       — Luminance grayscale conversion
 *  5. resize          — Bilinear resize + re-encode
 *  6. kmeans          — K-means color clustering
 *  7. deflate         — LZ77 + Huffman (deflate-like)
 *  8. lz77            — Pure LZ77
 *  9. arithmetic      — Arithmetic coding
 */

const huffmanCodec    = require('./huffman');
const lz77Codec       = require('./lz77');
const arithmeticCodec = require('./arithmetic');
const deflateCodec    = require('./deflate_like');
const sharp           = require('sharp');

// ── Shared helpers ─────────────────────────────────────────────────────────

function calcStats(originalSize, encodedSize, algorithm, extraMs) {
  const ratio = originalSize / Math.max(encodedSize, 1);
  const saving = ((originalSize - encodedSize) / originalSize) * 100;
  return {
    algorithm,
    originalSize,
    encodedSize,
    compressionRatio: ratio.toFixed(3),
    spaceSaving: saving.toFixed(2) + '%',
    processingMs: extraMs
  };
}

// ── 1. Huffman ─────────────────────────────────────────────────────────────

async function huffmanCompress(imageBuffer) {
  const start = Date.now();
  const raw = await sharp(imageBuffer).raw().toBuffer({ resolveWithObject: true });
  const pixelBuf = raw.data;

  const result = huffmanCodec.encode(pixelBuf);

  // Pack: [4B original len][4B padding][N tree JSON bytes][M encoded bytes]
  const treeJsonBuf = Buffer.from(result.treeJson, 'utf8');
  const header = Buffer.allocUnsafe(9);
  header.writeUInt32BE(pixelBuf.length, 0);
  header.writeUInt32BE(treeJsonBuf.length, 4);
  header[8] = result.paddingBits;

  const packed = Buffer.concat([header, treeJsonBuf, result.encoded]);

  const ms = Date.now() - start;
  return {
    data: packed,
    metadata: {
      algorithm: 'huffman',
      width: raw.info.width,
      height: raw.info.height,
      channels: raw.info.channels,
      paddingBits: result.paddingBits,
      treeJsonLength: treeJsonBuf.length,
      originalLength: pixelBuf.length
    },
    stats: { ...result.stats, processingMs: ms }
  };
}

async function huffmanDecompress(packedBuffer, metadata) {
  const originalLength = packedBuffer.readUInt32BE(0);
  const treeJsonLength = packedBuffer.readUInt32BE(4);
  const paddingBits    = packedBuffer[8];
  const treeJson       = packedBuffer.slice(9, 9 + treeJsonLength).toString('utf8');
  const encoded        = packedBuffer.slice(9 + treeJsonLength);

  const decoded = huffmanCodec.decode(encoded, treeJson, originalLength, paddingBits);

  // Reconstruct PNG from raw pixels
  const { width, height, channels } = metadata;
  const img = await sharp(decoded, { raw: { width, height, channels } })
    .png()
    .toBuffer();

  return img;
}

// ── 2. RLE ─────────────────────────────────────────────────────────────────
// RLE on grayscale rows: [count, value] pairs for each row

async function rleCompress(imageBuffer) {
  const start = Date.now();
  const raw = await sharp(imageBuffer).grayscale().raw().toBuffer({ resolveWithObject: true });
  const pixels = raw.data;
  const { width, height } = raw.info;

  const rows = [];
  let totalEncoded = 0;

  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    const encodedRow = [];
    let i = 0;
    while (i < width) {
      const val = pixels[rowStart + i];
      let count = 1;
      while (i + count < width && pixels[rowStart + i + count] === val && count < 255) {
        count++;
      }
      encodedRow.push(count, val);
      i += count;
      totalEncoded += 2;
    }
    rows.push(Buffer.from(encodedRow));
  }

  // Header: [4B width][4B height][4B num rows] then [4B row_length][row_bytes]...
  const headerBuf = Buffer.allocUnsafe(12);
  headerBuf.writeUInt32BE(width, 0);
  headerBuf.writeUInt32BE(height, 4);
  headerBuf.writeUInt32BE(rows.length, 8);

  const rowParts = [];
  for (const row of rows) {
    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32BE(row.length, 0);
    rowParts.push(lenBuf, row);
  }

  const packed = Buffer.concat([headerBuf, ...rowParts]);
  const ms = Date.now() - start;

  return {
    data: packed,
    metadata: { algorithm: 'rle', width, height, channels: 1 },
    stats: calcStats(pixels.length, packed.length, 'rle', ms)
  };
}

async function rleDecompress(packedBuffer, metadata) {
  let offset = 0;
  const width  = packedBuffer.readUInt32BE(offset); offset += 4;
  const height = packedBuffer.readUInt32BE(offset); offset += 4;
  const numRows = packedBuffer.readUInt32BE(offset); offset += 4;

  const pixels = Buffer.alloc(width * height);
  let pixelPos = 0;

  for (let r = 0; r < numRows; r++) {
    const rowLen = packedBuffer.readUInt32BE(offset); offset += 4;
    const rowData = packedBuffer.slice(offset, offset + rowLen); offset += rowLen;
    for (let i = 0; i < rowData.length; i += 2) {
      const count = rowData[i];
      const val   = rowData[i + 1];
      for (let c = 0; c < count; c++) pixels[pixelPos++] = val;
    }
  }

  const img = await sharp(pixels, { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();
  return img;
}

// ── 3. Color Quantization (Median Cut) ────────────────────────────────────

async function colorQuantizeCompress(imageBuffer, numColors = 64) {
  const start = Date.now();
  numColors = Math.max(2, Math.min(256, numColors));

  const raw = await sharp(imageBuffer).raw().toBuffer({ resolveWithObject: true });
  const pixels = raw.data;
  const { width, height, channels } = raw.info;

  // Extract RGB pixels (ignore alpha)
  const colors = [];
  for (let i = 0; i < pixels.length; i += channels) {
    colors.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
  }

  // Median-cut
  const palette = medianCut(colors, numColors);

  // Map each pixel to nearest palette color
  const quantized = Buffer.alloc(width * height * 3);
  let q = 0;
  for (const c of colors) {
    const nearest = findNearest(c, palette);
    quantized[q++] = nearest[0];
    quantized[q++] = nearest[1];
    quantized[q++] = nearest[2];
  }

  // Store palette + quantized pixels
  const palBuf = Buffer.alloc(palette.length * 3);
  for (let i = 0; i < palette.length; i++) {
    palBuf[i * 3]     = palette[i][0];
    palBuf[i * 3 + 1] = palette[i][1];
    palBuf[i * 3 + 2] = palette[i][2];
  }

  const header = Buffer.allocUnsafe(16);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt32BE(channels, 8);
  header.writeUInt32BE(palette.length, 12);

  const packed = Buffer.concat([header, palBuf, quantized]);
  const ms = Date.now() - start;

  return {
    data: packed,
    metadata: { algorithm: 'color_quantize', width, height, channels, numColors: palette.length },
    stats: calcStats(pixels.length, packed.length, 'color_quantize', ms)
  };
}

// Median-cut palette extraction
function medianCut(colors, maxColors) {
  let buckets = [colors];

  while (buckets.length < maxColors) {
    // Find bucket with largest range
    let maxRange = -1, splitIdx = 0;
    for (let i = 0; i < buckets.length; i++) {
      const range = channelRange(buckets[i]);
      if (range.max > maxRange) { maxRange = range.max; splitIdx = i; }
    }

    const bucket = buckets[splitIdx];
    const range = channelRange(bucket);
    bucket.sort((a, b) => a[range.channel] - b[range.channel]);
    const mid = Math.floor(bucket.length / 2);
    buckets.splice(splitIdx, 1, bucket.slice(0, mid), bucket.slice(mid));

    if (buckets.length >= maxColors || buckets.every(b => b.length <= 1)) break;
  }

  return buckets.map(bucket => {
    if (bucket.length === 0) return [0, 0, 0];
    const avg = [0, 0, 0];
    for (const c of bucket) { avg[0] += c[0]; avg[1] += c[1]; avg[2] += c[2]; }
    return avg.map(v => Math.round(v / bucket.length));
  });
}

function channelRange(bucket) {
  if (bucket.length === 0) return { max: 0, channel: 0 };
  let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
  for (const [r, g, b] of bucket) {
    if (r < minR) minR = r; if (r > maxR) maxR = r;
    if (g < minG) minG = g; if (g > maxG) maxG = g;
    if (b < minB) minB = b; if (b > maxB) maxB = b;
  }
  const ranges = [maxR - minR, maxG - minG, maxB - minB];
  const channel = ranges.indexOf(Math.max(...ranges));
  return { max: ranges[channel], channel };
}

function findNearest(color, palette) {
  let best = palette[0], bestDist = Infinity;
  for (const p of palette) {
    const d = (color[0]-p[0])**2 + (color[1]-p[1])**2 + (color[2]-p[2])**2;
    if (d < bestDist) { bestDist = d; best = p; }
  }
  return best;
}

async function colorQuantizeDecompress(packedBuffer) {
  let offset = 0;
  const width    = packedBuffer.readUInt32BE(offset); offset += 4;
  const height   = packedBuffer.readUInt32BE(offset); offset += 4;
  const channels = packedBuffer.readUInt32BE(offset); offset += 4;
  const palSize  = packedBuffer.readUInt32BE(offset); offset += 4;

  const pixels = packedBuffer.slice(offset + palSize * 3);

  const img = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  return img;
}

// ── 4. Grayscale ───────────────────────────────────────────────────────────

async function grayscaleCompress(imageBuffer, quality = 80) {
  const start = Date.now();

  const gray = await sharp(imageBuffer)
    .grayscale()
    .jpeg({ quality })
    .toBuffer();

  const original = await sharp(imageBuffer).raw().toBuffer();

  const ms = Date.now() - start;
  return {
    data: gray,
    metadata: { algorithm: 'grayscale', quality },
    stats: calcStats(original.length, gray.length, 'grayscale', ms)
  };
}

// ── 5. Resize & Compress ───────────────────────────────────────────────────

async function resizeCompress(imageBuffer, scale = 0.5, quality = 80) {
  const start = Date.now();
  scale = Math.max(0.1, Math.min(1.0, scale));

  const meta = await sharp(imageBuffer).metadata();
  const newWidth  = Math.max(1, Math.round(meta.width  * scale));
  const newHeight = Math.max(1, Math.round(meta.height * scale));

  const resized = await sharp(imageBuffer)
    .resize(newWidth, newHeight, { kernel: 'lanczos3' })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();

  const original = await sharp(imageBuffer).raw().toBuffer();
  const ms = Date.now() - start;

  return {
    data: resized,
    metadata: { algorithm: 'resize', scale, quality, newWidth, newHeight, originalWidth: meta.width, originalHeight: meta.height },
    stats: calcStats(original.length, resized.length, 'resize', ms)
  };
}

// ── 6. K-means Color Clustering ───────────────────────────────────────────

async function kmeansCompress(imageBuffer, k = 16, iterations = 10) {
  const start = Date.now();
  k = Math.max(2, Math.min(128, k));

  const raw = await sharp(imageBuffer).raw().toBuffer({ resolveWithObject: true });
  const pixels = raw.data;
  const { width, height, channels } = raw.info;

  // Build color list
  const colorList = [];
  for (let i = 0; i < pixels.length; i += channels) {
    colorList.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
  }

  // Initialize centroids (k-means++ style: random from distinct colors)
  const step = Math.max(1, Math.floor(colorList.length / k));
  let centroids = Array.from({ length: k }, (_, i) => [...colorList[i * step % colorList.length]]);

  let assignments = new Int32Array(colorList.length);

  for (let iter = 0; iter < iterations; iter++) {
    // Assign
    let changed = false;
    for (let i = 0; i < colorList.length; i++) {
      const c = colorList[i];
      let best = 0, bestDist = Infinity;
      for (let j = 0; j < centroids.length; j++) {
        const d = (c[0]-centroids[j][0])**2 + (c[1]-centroids[j][1])**2 + (c[2]-centroids[j][2])**2;
        if (d < bestDist) { bestDist = d; best = j; }
      }
      if (assignments[i] !== best) { assignments[i] = best; changed = true; }
    }
    if (!changed) break;

    // Update centroids
    const sums = Array.from({ length: k }, () => [0, 0, 0, 0]); // r, g, b, count
    for (let i = 0; i < colorList.length; i++) {
      const j = assignments[i];
      sums[j][0] += colorList[i][0];
      sums[j][1] += colorList[i][1];
      sums[j][2] += colorList[i][2];
      sums[j][3]++;
    }
    for (let j = 0; j < k; j++) {
      if (sums[j][3] > 0) {
        centroids[j] = [
          Math.round(sums[j][0] / sums[j][3]),
          Math.round(sums[j][1] / sums[j][3]),
          Math.round(sums[j][2] / sums[j][3])
        ];
      }
    }
  }

  // Build output buffer
  const out = Buffer.alloc(width * height * 3);
  for (let i = 0; i < colorList.length; i++) {
    const c = centroids[assignments[i]];
    out[i * 3]     = c[0];
    out[i * 3 + 1] = c[1];
    out[i * 3 + 2] = c[2];
  }

  const resultImg = await sharp(out, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 90 })
    .toBuffer();

  const ms = Date.now() - start;

  return {
    data: resultImg,
    metadata: { algorithm: 'kmeans', k, iterations, width, height },
    stats: calcStats(pixels.length, resultImg.length, 'kmeans', ms)
  };
}

// ── 7. Deflate-like (LZ77 + Huffman) ──────────────────────────────────────

async function deflateCompress(imageBuffer) {
  const start = Date.now();
  const raw = await sharp(imageBuffer).raw().toBuffer({ resolveWithObject: true });
  const pixelBuf = raw.data;

  const result = deflateCodec.encode(pixelBuf, 8192, 64); // reduced lookahead for images

  const header = Buffer.allocUnsafe(8);
  header.writeUInt32BE(raw.info.width, 0);
  header.writeUInt32BE(raw.info.height, 4);

  const packed = Buffer.concat([header, result.encoded]);
  const ms = Date.now() - start;

  return {
    data: packed,
    metadata: {
      algorithm: 'deflate',
      width: raw.info.width,
      height: raw.info.height,
      channels: raw.info.channels,
      originalLength: pixelBuf.length
    },
    stats: { ...result.stats, processingMs: ms }
  };
}

// ── 8. LZ77 ───────────────────────────────────────────────────────────────

async function lz77Compress(imageBuffer) {
  const start = Date.now();
  const raw = await sharp(imageBuffer).raw().toBuffer({ resolveWithObject: true });
  const pixelBuf = raw.data;

  const result = lz77Codec.encode(pixelBuf, 4096, 64);

  const header = Buffer.allocUnsafe(12);
  header.writeUInt32BE(raw.info.width, 0);
  header.writeUInt32BE(raw.info.height, 4);
  header.writeUInt32BE(pixelBuf.length, 8);

  const packed = Buffer.concat([header, result.encoded]);
  const ms = Date.now() - start;

  return {
    data: packed,
    metadata: {
      algorithm: 'lz77',
      width: raw.info.width,
      height: raw.info.height,
      channels: raw.info.channels,
      originalLength: pixelBuf.length
    },
    stats: { ...result.stats, processingMs: ms }
  };
}

// ── 9. Arithmetic Coding ───────────────────────────────────────────────────

async function arithmeticCompress(imageBuffer) {
  const start = Date.now();
  const raw = await sharp(imageBuffer).raw().toBuffer({ resolveWithObject: true });
  const pixelBuf = raw.data;

  const result = arithmeticCodec.encode(pixelBuf);

  const modelJson = JSON.stringify(result.model);
  const modelBuf  = Buffer.from(modelJson, 'utf8');

  const header = Buffer.allocUnsafe(12);
  header.writeUInt32BE(raw.info.width, 0);
  header.writeUInt32BE(raw.info.height, 4);
  header.writeUInt32BE(modelBuf.length, 8);

  const packed = Buffer.concat([header, modelBuf, result.encoded]);
  const ms = Date.now() - start;

  return {
    data: packed,
    metadata: {
      algorithm: 'arithmetic',
      width: raw.info.width,
      height: raw.info.height,
      channels: raw.info.channels,
      originalLength: result.originalLength
    },
    stats: { ...result.stats, processingMs: ms }
  };
}

// ── WebP / JPEG / AVIF (sharp-powered) ────────────────────────────────────

async function webpCompress(imageBuffer, quality = 80) {
  const start = Date.now();
  const original = await sharp(imageBuffer).raw().toBuffer();
  const result = await sharp(imageBuffer).webp({ quality }).toBuffer();
  const ms = Date.now() - start;
  return {
    data: result,
    metadata: { algorithm: 'webp', quality },
    stats: calcStats(original.length, result.length, 'webp', ms)
  };
}

async function jpegCompress(imageBuffer, quality = 80) {
  const start = Date.now();
  const original = await sharp(imageBuffer).raw().toBuffer();
  const result = await sharp(imageBuffer).jpeg({ quality, mozjpeg: true }).toBuffer();
  const ms = Date.now() - start;
  return {
    data: result,
    metadata: { algorithm: 'jpeg', quality },
    stats: calcStats(original.length, result.length, 'jpeg', ms)
  };
}

async function avifCompress(imageBuffer, quality = 50) {
  const start = Date.now();
  const original = await sharp(imageBuffer).raw().toBuffer();
  const result = await sharp(imageBuffer).avif({ quality }).toBuffer();
  const ms = Date.now() - start;
  return {
    data: result,
    metadata: { algorithm: 'avif', quality },
    stats: calcStats(original.length, result.length, 'avif', ms)
  };
}

// ── Dispatcher ─────────────────────────────────────────────────────────────

async function compress(algorithm, imageBuffer, options = {}) {
  switch (algorithm) {
    case 'huffman':         return huffmanCompress(imageBuffer);
    case 'rle':             return rleCompress(imageBuffer);
    case 'color_quantize':  return colorQuantizeCompress(imageBuffer, options.numColors || 64);
    case 'grayscale':       return grayscaleCompress(imageBuffer, options.quality || 80);
    case 'resize':          return resizeCompress(imageBuffer, options.scale || 0.5, options.quality || 80);
    case 'kmeans':          return kmeansCompress(imageBuffer, options.k || 16, options.iterations || 10);
    case 'deflate':         return deflateCompress(imageBuffer);
    case 'lz77':            return lz77Compress(imageBuffer);
    case 'arithmetic':      return arithmeticCompress(imageBuffer);
    case 'webp':            return webpCompress(imageBuffer, options.quality || 80);
    case 'jpeg':            return jpegCompress(imageBuffer, options.quality || 80);
    case 'avif':            return avifCompress(imageBuffer, options.quality || 50);
    default:
      throw Object.assign(new Error(`Unknown algorithm: ${algorithm}`), { status: 400 });
  }
}

module.exports = { compress };
