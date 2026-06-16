'use strict';

const db = require('./db');
const { v4: uuidv4 } = require('uuid');

// ── Save compression result ────────────────────────────────────────────────

function saveHistory(userId, {
  filename,
  originalName,
  algorithm,
  originalSize,
  compressedSize,
  compressionRatio,
  spaceSaving,
  processingMs,
  downloadUrl,
  stats
}) {
  const id = uuidv4();
  db.prepare(`
    INSERT INTO compression_history
      (id, user_id, filename, original_name, algorithm, original_size,
       compressed_size, compression_ratio, space_saving, processing_ms,
       download_url, stats_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, userId, filename, originalName, algorithm,
    originalSize, compressedSize, compressionRatio, spaceSaving,
    processingMs, downloadUrl || null,
    stats ? JSON.stringify(stats) : null
  );
  return id;
}

// ── Get user history ───────────────────────────────────────────────────────

function getHistory(userId, { limit = 50, offset = 0, algorithm = null } = {}) {
  let query = `
    SELECT id, filename, original_name, algorithm, original_size,
           compressed_size, compression_ratio, space_saving,
           processing_ms, download_url, stats_json, created_at
    FROM compression_history
    WHERE user_id = ?
  `;
  const params = [userId];

  if (algorithm) {
    query += ' AND algorithm = ?';
    params.push(algorithm);
  }

  query += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  params.push(limit, offset);

  const rows = db.prepare(query).all(...params);

  return rows.map(row => ({
    ...row,
    stats: row.stats_json ? JSON.parse(row.stats_json) : null,
    stats_json: undefined
  }));
}

// ── Get single history item ───────────────────────────────────────────────

function getHistoryItem(id, userId) {
  const row = db.prepare(
    'SELECT * FROM compression_history WHERE id = ? AND user_id = ?'
  ).get(id, userId);

  if (!row) return null;
  return {
    ...row,
    stats: row.stats_json ? JSON.parse(row.stats_json) : null,
    stats_json: undefined
  };
}

// ── Delete history item ───────────────────────────────────────────────────

function deleteHistoryItem(id, userId) {
  const result = db.prepare(
    'DELETE FROM compression_history WHERE id = ? AND user_id = ?'
  ).run(id, userId);
  return result.changes > 0;
}

// ── Clear all history ─────────────────────────────────────────────────────

function clearHistory(userId) {
  const result = db.prepare('DELETE FROM compression_history WHERE user_id = ?').run(userId);
  return result.changes;
}

// ── Analytics summary ─────────────────────────────────────────────────────

function getAnalytics(userId) {
  const total = db.prepare(
    'SELECT COUNT(*) as count FROM compression_history WHERE user_id = ?'
  ).get(userId).count;

  const totalSaved = db.prepare(`
    SELECT COALESCE(SUM(original_size - compressed_size), 0) as saved
    FROM compression_history WHERE user_id = ?
  `).get(userId).saved;

  const byAlgorithm = db.prepare(`
    SELECT algorithm, COUNT(*) as count,
           AVG(CAST(REPLACE(space_saving, '%', '') AS REAL)) as avg_saving
    FROM compression_history WHERE user_id = ?
    GROUP BY algorithm ORDER BY count DESC
  `).all(userId);

  const recent = db.prepare(`
    SELECT algorithm, original_size, compressed_size, space_saving, created_at
    FROM compression_history WHERE user_id = ?
    ORDER BY created_at DESC LIMIT 5
  `).all(userId);

  const avgRatio = db.prepare(`
    SELECT AVG(CAST(compression_ratio AS REAL)) as avg_ratio
    FROM compression_history WHERE user_id = ?
  `).get(userId).avg_ratio;

  return {
    totalCompressions: total,
    totalBytesSaved: totalSaved,
    averageRatio: avgRatio ? Number(avgRatio).toFixed(2) : '0',
    byAlgorithm: byAlgorithm.map(r => ({
      algorithm: r.algorithm,
      count: r.count,
      avgSaving: r.avg_saving ? Number(r.avg_saving).toFixed(1) + '%' : '0%'
    })),
    recentActivity: recent
  };
}

module.exports = {
  saveHistory,
  getHistory,
  getHistoryItem,
  deleteHistoryItem,
  clearHistory,
  getAnalytics
};
