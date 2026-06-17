/* ═══════════════════════════════════════════════════════════════
   Compress & Compare — Frontend App
   Handles: Auth, Compression, History, Downloads, UI Routing
═══════════════════════════════════════════════════════════════ */

'use strict';

// ── API Base ───────────────────────────────────────────────────────────────
const API = (() => {
  const backendPort = '3000';
  if (window.location.protocol === 'file:') {
    return `http://localhost:${backendPort}/api`;
  }
  if ((window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') && window.location.port && window.location.port !== backendPort) {
    return `http://localhost:${backendPort}/api`;
  }
  return '/api';
})();

// ── State ──────────────────────────────────────────────────────────────────
let currentUser   = null;
let authToken     = null;
let currentFile   = null;
let lastResult    = null;
let historyOffset = 0;
const HISTORY_LIMIT = 20;

// ── Token helpers ──────────────────────────────────────────────────────────
function saveToken(token) {
  authToken = token;
  localStorage.setItem('cc_token', token);
}
function loadToken() {
  authToken = localStorage.getItem('cc_token');
  return authToken;
}
function clearToken() {
  authToken = null;
  localStorage.removeItem('cc_token');
}

async function apiFetch(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
  if (opts.body instanceof FormData) delete headers['Content-Type'];

  const url = API + path;
  try {
    const res = await fetch(url, { ...opts, headers });
    const data = res.headers.get('content-type')?.includes('application/json')
      ? await res.json()
      : await res.text();

    if (!res.ok) {
      const msg = (typeof data === 'object' ? data.error : data) || `HTTP ${res.status}`;
      const err = Object.assign(new Error(msg), { status: res.status });
      console.error(`API Error [${res.status}] ${path}:`, msg);
      throw err;
    }
    return data;
  } catch (err) {
    if (err.status) throw err;
    // Network error or other fetch error
    console.error(`Network Error: ${path}`, err);
    throw Object.assign(new Error(`Connection failed: ${err.message}`), { status: 0, originalError: err });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════════════════

window.addEventListener('DOMContentLoaded', async () => {
  applyStoredTheme();

  const token = loadToken();
  if (token) {
    try {
      const user = await apiFetch('/auth/me');
      setUser(user);
      showApp();
      try {
        await loadAlgorithmInfo();
      } catch (algoErr) {
        console.error('Failed to load algorithm info:', algoErr);
      }
    } catch (err) {
      console.error('Token verification failed:', err);
      clearToken();
      showAuth();
    }
  } else {
    showAuth();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// AUTH
// ═══════════════════════════════════════════════════════════════════════════

function showAuth() {
  document.getElementById('authOverlay').hidden = false;
  document.getElementById('app').hidden = true;
  const initialPage = location.hash === '#login' ? 'login' : 'register';
  showAuthPage(initialPage, false);
}

function showApp() {
  document.getElementById('authOverlay').hidden = true;
  document.getElementById('app').hidden = false;
  navigateTo('compress');
}

function setUser(user) {
  currentUser = user;
  document.getElementById('userName').textContent = user.username;
  const av = document.getElementById('userAvatar');
  av.textContent = user.username[0].toUpperCase();
}

function showAuthPage(page, updateHash = true) {
  const isLogin = page === 'login';
  document.getElementById('loginPage').hidden = !isLogin;
  document.getElementById('registerPage').hidden = isLogin;
  document.getElementById('loginTab').classList.toggle('active', isLogin);
  document.getElementById('registerTab').classList.toggle('active', !isLogin);
  document.getElementById('loginTab').setAttribute('aria-selected', isLogin);
  document.getElementById('registerTab').setAttribute('aria-selected', !isLogin);
  document.getElementById('loginError').hidden    = true;
  document.getElementById('registerError').hidden = true;
  if (updateHash) {
    history.replaceState(null, '', isLogin ? '#login' : '#signup');
  }
}

async function handleLogin(e) {
  e.preventDefault();
  const btn = document.getElementById('loginBtn');
  const errEl = document.getElementById('loginError');
  errEl.hidden = true;
  setAuthBtnLoading(btn, true);

  try {
    const data = await apiFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username: document.getElementById('loginUser').value.trim(),
        password: document.getElementById('loginPass').value
      })
    });
    saveToken(data.token);
    setUser(data.user);
    showApp();
    try {
      await loadAlgorithmInfo();
    } catch (algoErr) {
      console.error('Failed to load algorithm info:', algoErr);
    }
    showToast('Welcome back, ' + data.user.username + '!', 'success');
  } catch (err) {
    console.error('Login error:', err);
    errEl.textContent = err.message || 'Login failed';
    errEl.hidden = false;
  } finally {
    setAuthBtnLoading(btn, false);
  }
}

async function handleRegister(e) {
  e.preventDefault();
  const btn = document.getElementById('registerBtn');
  const errEl = document.getElementById('registerError');
  errEl.hidden = true;
  setAuthBtnLoading(btn, true);

  try {
    const data = await apiFetch('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: document.getElementById('regUser').value.trim(),
        email:    document.getElementById('regEmail').value.trim(),
        password: document.getElementById('regPass').value
      })
    });
    saveToken(data.token);
    setUser(data.user);
    showApp();
    try {
      await loadAlgorithmInfo();
    } catch (algoErr) {
      console.error('Failed to load algorithm info:', algoErr);
    }
    showToast('Account created! Welcome, ' + data.user.username + '!', 'success');
  } catch (err) {
    console.error('Registration error:', err);
    errEl.textContent = err.message || 'Registration failed';
    errEl.hidden = false;
  } finally {
    setAuthBtnLoading(btn, false);
  }
}

async function handleLogout() {
  try {
    await apiFetch('/auth/logout', { method: 'POST' });
  } catch (_) {}
  clearToken();
  currentUser = null;
  lastResult = null;
  currentFile = null;
  showAuth();
}

function setAuthBtnLoading(btn, loading) {
  btn.querySelector('.btn-text').style.display = loading ? 'none' : '';
  btn.querySelector('.btn-loader').hidden = !loading;
  btn.disabled = loading;
}

function togglePass(inputId, btn) {
  const input = document.getElementById(inputId);
  input.type = input.type === 'password' ? 'text' : 'password';
  btn.style.opacity = input.type === 'text' ? '1' : '';
}

// Password strength indicator
document.addEventListener('DOMContentLoaded', () => {
  const regPass = document.getElementById('regPass');
  if (regPass) {
    regPass.addEventListener('input', () => {
      const v = regPass.value;
      const ps = document.getElementById('passStrength');
      let score = 0;
      if (v.length >= 8)  score++;
      if (/[A-Z]/.test(v)) score++;
      if (/[0-9]/.test(v)) score++;
      if (/[^A-Za-z0-9]/.test(v)) score++;
      const colors = ['', '#ef4444', '#f59e0b', '#22c55e', '#4f8ef7'];
      const widths = ['0%', '25%', '50%', '75%', '100%'];
      ps.style.setProperty('--sw', widths[score]);
      ps.style.setProperty('--sc', colors[score]);
      ps.style.cssText += `; &::after { width: ${widths[score]}; background: ${colors[score]}; }`;
      // Direct style hack for cross-browser
      if (!ps._div) {
        ps._div = document.createElement('div');
        ps._div.style.cssText = 'height:100%;border-radius:2px;transition:width .3s,background .3s';
        ps.appendChild(ps._div);
      }
      ps._div.style.width = widths[score];
      ps._div.style.background = colors[score];
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// NAVIGATION / ROUTING
// ═══════════════════════════════════════════════════════════════════════════

function navigateTo(page) {
  document.querySelectorAll('.page').forEach(p => {
    p.classList.remove('active');
    p.hidden = true;
  });
  document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));

  const pageEl = document.getElementById('page-' + page);
  const tabEl  = document.querySelector(`.nav-tab[data-page="${page}"]`);

  if (pageEl) { pageEl.hidden = false; pageEl.classList.add('active'); }
  if (tabEl)  tabEl.classList.add('active');

  if (page === 'history')   loadHistory(true);
  if (page === 'downloads') loadDownloads();
}

// ═══════════════════════════════════════════════════════════════════════════
// COMPRESS PAGE
// ═══════════════════════════════════════════════════════════════════════════

// Algorithm metadata
const ALGO_META = {
  jpeg:          { name: 'JPEG Quality',         cat: 'lossy',     desc: 'DCT-based lossy compression. Lower quality = smaller file with more artifacts.' },
  webp:          { name: 'WebP',                 cat: 'lossy',     desc: 'Modern format from Google. 25–34% smaller than JPEG at equivalent quality.' },
  avif:          { name: 'AVIF (Next-Gen)',       cat: 'lossy',     desc: 'AV1-based codec. Best compression of any common image format.' },
  grayscale:     { name: 'Grayscale',             cat: 'transform', desc: 'Convert to grayscale using Rec. 709 luminance (0.299R+0.587G+0.114B). Saves ~66% color data.' },
  resize:        { name: 'Resize & Compress',     cat: 'transform', desc: 'Lanczos3 downsampling to reduce dimensions, then JPEG encode.' },
  color_quantize:{ name: 'Color Quantization',    cat: 'lossless',  desc: 'Median-cut algorithm reduces palette to N colors. Good for illustrations.' },
  kmeans:        { name: 'K-means Clustering',    cat: 'lossless',  desc: 'ML-based palette: iteratively assigns pixels to k nearest color clusters.' },
  huffman:       { name: 'Huffman Coding',        cat: 'lossless',  desc: 'Builds a min-heap tree; common bytes get shorter codes. Approaches entropy limit.' },
  rle:           { name: 'Run-Length Encoding',   cat: 'lossless',  desc: 'Encodes runs of identical grayscale values as (count, value) pairs.' },
  lz77:          { name: 'LZ77 Sliding Window',   cat: 'lossless',  desc: 'Replaces repeated byte sequences with back-references (offset, length) into a 32KB window.' },
  deflate:       { name: 'Deflate (LZ77+Huffman)',cat: 'lossless',  desc: 'Two-stage: LZ77 finds repetitions, then Huffman codes the token stream. Used in ZIP, PNG.' },
  arithmetic:    { name: 'Arithmetic Coding',     cat: 'lossless',  desc: 'Encodes entire message as a single fractional number. Approaches theoretical entropy limit.' }
};

function handleAlgorithmChange() {
  const algo = document.getElementById('algorithmSelect').value;
  const meta = ALGO_META[algo] || {};

  document.getElementById('algoDesc').textContent = meta.desc || '';

  // Show/hide controls
  const show = (id, visible) => { const el = document.getElementById(id); if (el) el.hidden = !visible; };
  show('qualityGroup', ['jpeg','webp','avif','grayscale','resize'].includes(algo));
  show('scaleGroup',   algo === 'resize');
  show('kGroup',       algo === 'kmeans');
  show('colorsGroup',  algo === 'color_quantize');
}

function applyPreset(preset, button) {
  const presets = {
    web:   { algo: 'webp',    quality: 82, scale: 100 },
    thumb: { algo: 'resize',  quality: 75, scale: 30  },
    hq:    { algo: 'avif',    quality: 90, scale: 100 },
    small: { algo: 'jpeg',    quality: 40, scale: 60  }
  };
  const p = presets[preset];
  if (!p) return;
  document.getElementById('algorithmSelect').value = p.algo;
  document.getElementById('qualitySlider').value = p.quality;
  document.getElementById('qualityVal').textContent = p.quality;
  document.getElementById('scaleSlider').value = p.scale;
  document.getElementById('scaleVal').textContent = p.scale;
  handleAlgorithmChange();
  document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
  if (button) button.classList.add('active');
}

// ── File drop handlers ─────────────────────────────────────────────────────

function handleDragOver(e) {
  e.preventDefault();
  document.getElementById('uploadArea').classList.add('dragover');
}
function handleDragLeave(e) {
  e.preventDefault();
  document.getElementById('uploadArea').classList.remove('dragover');
}
function handleDrop(e) {
  e.preventDefault();
  document.getElementById('uploadArea').classList.remove('dragover');
  const file = e.dataTransfer?.files[0];
  if (file) loadFile(file);
}

document.addEventListener('DOMContentLoaded', () => {
  const fi = document.getElementById('fileInput');
  if (fi) fi.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) loadFile(file);
  });
  handleAlgorithmChange(); // init controls

  document.getElementById('loginTab')?.addEventListener('click', () => showAuthPage('login'));
  document.getElementById('registerTab')?.addEventListener('click', () => showAuthPage('register'));
  document.getElementById('loginForm')?.addEventListener('submit', handleLogin);
  document.getElementById('registerForm')?.addEventListener('submit', handleRegister);
  document.getElementById('showRegisterLink')?.addEventListener('click', (e) => { e.preventDefault(); showAuthPage('register'); });
  document.getElementById('showLoginLink')?.addEventListener('click', (e) => { e.preventDefault(); showAuthPage('login'); });
  document.querySelectorAll('[data-toggle-input]').forEach(btn => {
    btn.addEventListener('click', () => togglePass(btn.dataset.toggleInput, btn));
  });
  document.getElementById('homeLogo')?.addEventListener('click', (e) => { e.preventDefault(); navigateTo('compress'); });
  document.querySelectorAll('.nav-tab').forEach(tab => tab.addEventListener('click', () => navigateTo(tab.dataset.page)));
  document.getElementById('themeBtn')?.addEventListener('click', toggleTheme);
  document.getElementById('logoutBtn')?.addEventListener('click', handleLogout);

  const uploadArea = document.getElementById('uploadArea');
  if (uploadArea && fi) {
    uploadArea.addEventListener('click', () => fi.click());
    uploadArea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fi.click();
      }
    });
    uploadArea.addEventListener('dragover', handleDragOver);
    uploadArea.addEventListener('dragleave', handleDragLeave);
    uploadArea.addEventListener('drop', handleDrop);
  }

  document.getElementById('algorithmSelect')?.addEventListener('change', handleAlgorithmChange);
  document.getElementById('qualitySlider')?.addEventListener('input', (e) => {
    document.getElementById('qualityVal').textContent = e.target.value;
  });
  document.getElementById('scaleSlider')?.addEventListener('input', (e) => {
    document.getElementById('scaleVal').textContent = e.target.value;
  });
  document.getElementById('kSlider')?.addEventListener('input', (e) => {
    document.getElementById('kVal').textContent = e.target.value;
  });
  document.getElementById('colorsSlider')?.addEventListener('input', (e) => {
    document.getElementById('colorsVal').textContent = e.target.value;
  });
  document.querySelectorAll('.preset-btn').forEach(button => {
    button.addEventListener('click', () => applyPreset(button.dataset.preset, button));
  });
  document.getElementById('compressBtn')?.addEventListener('click', doCompress);
  document.getElementById('downloadBtn')?.addEventListener('click', downloadResult);
  document.getElementById('resetCompressBtn')?.addEventListener('click', resetCompress);
  document.getElementById('viewHistoryBtn')?.addEventListener('click', () => navigateTo('history'));
  document.getElementById('historyFilter')?.addEventListener('change', loadHistory);
  document.getElementById('clearHistoryBtn')?.addEventListener('click', clearAllHistory);

  const historyList = document.getElementById('historyList');
  const downloadsList = document.getElementById('downloadsList');

  const handleListAction = (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    const id = button.dataset.id;
    if (!action || !id) return;

    event.preventDefault();
    if (action === 'download') {
      downloadHistoryItem(id, button.dataset.originalName || 'file');
    } else if (action === 'delete') {
      deleteHistoryItem(id);
    }
  };

  historyList?.addEventListener('click', handleListAction);
  downloadsList?.addEventListener('click', handleListAction);
});

function loadFile(file) {
  if (!file.type.startsWith('image/')) {
    showToast('Please upload an image file.', 'error');
    return;
  }
  if (file.size > 50 * 1024 * 1024) {
    showToast('File exceeds 50 MB limit.', 'error');
    return;
  }

  currentFile = file;
  lastResult  = null;

  // Show workspace
  document.getElementById('uploadSection').hidden = true;
  document.getElementById('workspace').hidden = false;
  document.getElementById('metricsBar').hidden = true;
  document.getElementById('actionRow').hidden = true;

  // Preview original
  const url = URL.createObjectURL(file);
  const img = document.getElementById('origImg');
  img.src = url;
  img.onload = () => {
    document.getElementById('origPlaceholder').style.display = 'none';
    img.style.display = '';
  };
  document.getElementById('origSize').textContent = formatBytes(file.size);
  document.getElementById('origDims').textContent = '—';

  // Get dims from image
  const tempImg = new Image();
  tempImg.onload = () => {
    document.getElementById('origDims').textContent = `${tempImg.width}×${tempImg.height}`;
    URL.revokeObjectURL(tempImg.src);
  };
  tempImg.src = url;

  // Reset result
  const compImg = document.getElementById('compImg');
  compImg.src = '';
  compImg.style.display = 'none';
  document.getElementById('compPlaceholder').style.display = '';
}

async function doCompress() {
  if (!currentFile) { showToast('Upload an image first.', 'error'); return; }

  const algo    = document.getElementById('algorithmSelect').value;
  const quality = parseInt(document.getElementById('qualitySlider').value);
  const scale   = parseInt(document.getElementById('scaleSlider').value) / 100;
  const k       = parseInt(document.getElementById('kSlider').value);
  const colors  = parseInt(document.getElementById('colorsSlider').value);

  const options = { quality, scale, k, numColors: colors };

  const btn = document.getElementById('compressBtn');
  btn.disabled = true;
  showProgress('Compressing with ' + (ALGO_META[algo]?.name || algo) + '…', 30);

  try {
    const fd = new FormData();
    fd.append('file', currentFile);
    fd.append('algorithm', algo);
    fd.append('options', JSON.stringify(options));

    setProgress(50);

    const result = await apiFetch('/compress', {
      method: 'POST',
      body: fd,
      headers: { 'Authorization': `Bearer ${authToken}` }
    });

    setProgress(90);
    lastResult = result;

    // Show compressed preview (only for viewable formats)
    const viewable = ['jpeg','webp','avif','grayscale','resize','color_quantize','kmeans'];
    const compImg = document.getElementById('compImg');

    if (viewable.includes(algo)) {
      // Re-fetch preview from /compress/preview
      const fd2 = new FormData();
      fd2.append('file', currentFile);
      fd2.append('algorithm', algo);
      fd2.append('options', JSON.stringify(options));
      const preview = await apiFetch('/compress/preview', {
        method: 'POST',
        body: fd2,
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      compImg.src = preview.preview;
      compImg.style.display = '';
      document.getElementById('compPlaceholder').style.display = 'none';
    } else {
      // Binary codec — no visual preview, show placeholder with message
      compImg.style.display = 'none';
      const ph = document.getElementById('compPlaceholder');
      ph.style.display = '';
      ph.innerHTML = `
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        <p style="color:var(--success);font-weight:600">${ALGO_META[algo]?.name}<br/>Compressed successfully</p>
        <p style="color:var(--txt3);font-size:.75rem">Binary format — download to use</p>
      `;
    }

    // Update compressed meta
    document.getElementById('compSize').textContent = formatBytes(result.compressedSize);
    document.getElementById('compAlgo').textContent = ALGO_META[algo]?.name || algo;

    // Show metrics
    showMetrics(result);

    // Show action row
    document.getElementById('actionRow').hidden = false;
    setProgress(100);

    showToast(`Compressed! Saved ${result.spaceSaving}`, 'success');

  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    hideProgress();
  }
}

function showMetrics(result) {
  const bar = document.getElementById('metricsBar');
  bar.hidden = false;
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  set('mReduction',  result.spaceSaving);
  set('mRatio',      result.compressionRatio + ':1');
  set('mOrigSize',   formatBytes(result.originalSize));
  set('mCompSize',   formatBytes(result.compressedSize));
  set('mTime',       result.processingMs + 'ms');

  const entropyPill = document.getElementById('mEntropyPill');
  if (result.stats?.uniqueSymbols !== undefined) {
    entropyPill.hidden = false;
    set('mEntropy', result.stats.uniqueSymbols + ' sym');
  } else {
    entropyPill.hidden = true;
  }
}

async function downloadResult() {
  if (!lastResult) { showToast('No result to download.', 'error'); return; }
  const url = `/api/downloads/${lastResult.id}/file`;
  const a = document.createElement('a');
  a.href = url;
  a.download = `compressed_${lastResult.algorithm}_${currentFile.name}`;
  // Need auth header — use fetch+blob
  showToast('Preparing download…', 'info');
  try {
    const res = await fetch(url, { headers: { 'Authorization': `Bearer ${authToken}` } });
    if (!res.ok) throw new Error('Download failed');
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = `compressed_${lastResult.algorithm}_${currentFile?.name || 'file'}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    showToast('Download started!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function resetCompress() {
  currentFile = null;
  lastResult  = null;
  document.getElementById('uploadSection').hidden = false;
  document.getElementById('workspace').hidden = true;
  document.getElementById('fileInput').value = '';
  const compImg = document.getElementById('compImg');
  compImg.src = '';
  compImg.style.display = 'none';
  document.getElementById('compPlaceholder').style.display = '';
  document.getElementById('compPlaceholder').innerHTML = `
    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
    <p>Compress to see result</p>
  `;
}

// ═══════════════════════════════════════════════════════════════════════════
// HISTORY PAGE
// ═══════════════════════════════════════════════════════════════════════════

async function loadHistory(reset = false) {
  if (reset) historyOffset = 0;

  const algo   = document.getElementById('historyFilter')?.value || '';
  const listEl = document.getElementById('historyList');

  try {
    const params = new URLSearchParams({ limit: HISTORY_LIMIT, offset: historyOffset });
    if (algo) params.set('algorithm', algo);

    const { items } = await apiFetch('/history?' + params);

    // Render analytics on first load
    if (historyOffset === 0) loadAnalytics();

    if (items.length === 0 && historyOffset === 0) {
      listEl.innerHTML = `<div class="empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-4.05"/></svg>
        <p>No compression history yet.<br/>Compress an image to see it here.</p>
      </div>`;
      document.getElementById('historyPagination').innerHTML = '';
      return;
    }

    const rows = items.map(item => `
      <div class="history-row">
        <span class="history-algo-badge">${escHtml(item.algorithm.toUpperCase())}</span>
        <div>
          <div class="history-filename">${escHtml(item.original_name)}</div>
          <div class="history-meta">${formatBytes(item.original_size)} → ${formatBytes(item.compressed_size)}</div>
        </div>
        <span class="history-saving">${escHtml(item.space_saving)}</span>
        <span class="history-meta">${escHtml(item.compression_ratio)}:1</span>
        <span class="history-time">${formatDate(item.created_at)}</span>
        <div class="history-actions">
          ${item.download_url ? `<button class="btn btn-success btn-sm" data-action="download" data-id="${escHtml(item.id)}" data-original-name="${escHtml(item.original_name)}">↓</button>` : ''}
          <button class="btn btn-ghost btn-sm" data-action="delete" data-id="${escHtml(item.id)}">🗑</button>
        </div>
      </div>
    `).join('');

    if (historyOffset === 0) {
      listEl.innerHTML = rows;
    } else {
      listEl.insertAdjacentHTML('beforeend', rows);
    }

    // Pagination
    const pgEl = document.getElementById('historyPagination');
    pgEl.innerHTML = '';
    if (items.length === HISTORY_LIMIT) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-secondary';
      btn.textContent = 'Load more';
      btn.onclick = () => { historyOffset += HISTORY_LIMIT; loadHistory(false); };
      pgEl.appendChild(btn);
    }

  } catch (err) {
    listEl.innerHTML = `<div class="empty-state"><p style="color:var(--danger)">${escHtml(err.message)}</p></div>`;
  }
}

async function loadAnalytics() {
  try {
    const data = await apiFetch('/history/analytics');
    const strip = document.getElementById('analyticsStrip');
    strip.innerHTML = `
      <div class="analytics-card">
        <div class="analytics-card-val">${data.totalCompressions}</div>
        <div class="analytics-card-label">Total Compressions</div>
      </div>
      <div class="analytics-card">
        <div class="analytics-card-val">${formatBytes(data.totalBytesSaved)}</div>
        <div class="analytics-card-label">Total Bytes Saved</div>
      </div>
      <div class="analytics-card">
        <div class="analytics-card-val">${data.averageRatio}×</div>
        <div class="analytics-card-label">Avg Ratio</div>
      </div>
      <div class="analytics-card">
        <div class="analytics-card-val">${data.byAlgorithm[0]?.algorithm?.toUpperCase() || '—'}</div>
        <div class="analytics-card-label">Top Algorithm</div>
      </div>
    `;
  } catch (_) {}
}

async function deleteHistoryItem(id) {
  if (!confirm('Delete this history item?')) return;
  try {
    await apiFetch('/history/' + id, { method: 'DELETE' });
    showToast('Deleted.', 'success');
    loadHistory(true);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function clearAllHistory() {
  if (!confirm('Clear ALL compression history? This cannot be undone.')) return;
  try {
    await apiFetch('/history', { method: 'DELETE' });
    showToast('History cleared.', 'success');
    loadHistory(true);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function downloadHistoryItem(id, originalName) {
  showToast('Preparing download…', 'info');
  try {
    const res = await fetch(`/api/downloads/${id}/file`, {
      headers: { 'Authorization': `Bearer ${authToken}` }
    });
    if (!res.ok) throw new Error('Download failed');
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = 'compressed_' + originalName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    showToast('Download started!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// DOWNLOADS PAGE
// ═══════════════════════════════════════════════════════════════════════════

async function loadDownloads() {
  const listEl = document.getElementById('downloadsList');
  listEl.innerHTML = '<div class="empty-state"><div class="progress-spinner"></div></div>';

  try {
    const downloads = await apiFetch('/downloads');

    if (downloads.length === 0) {
      listEl.innerHTML = `<div class="empty-state">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        <p>No files available.<br/>Compress images to generate downloadable files.</p>
      </div>`;
      return;
    }

    listEl.innerHTML = downloads.map(item => `
      <div class="download-row">
        <div class="download-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        </div>
        <div class="download-info">
          <div class="download-name">${escHtml(item.originalName)}</div>
          <div class="download-meta">${escHtml(item.algorithm.toUpperCase())} · ${formatBytes(item.originalSize)} → ${formatBytes(item.compressedSize)} · ${formatDate(item.createdAt)}</div>
        </div>
        <span class="download-saving">${escHtml(item.spaceSaving)}</span>
        <button class="btn btn-success btn-sm" data-action="download" data-id="${escHtml(item.id)}" data-original-name="${escHtml(item.originalName)}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Download
        </button>
      </div>
    `).join('');

  } catch (err) {
    listEl.innerHTML = `<div class="empty-state"><p style="color:var(--danger)">${escHtml(err.message)}</p></div>`;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ALGORITHM INFO CARDS
// ═══════════════════════════════════════════════════════════════════════════

async function loadAlgorithmInfo() {
  try {
    const { algorithms } = await apiFetch('/compress/algorithms');
    const grid = document.getElementById('algoInfoGrid');
    if (!grid) return;
    grid.innerHTML = algorithms.map(a => `
      <div class="info-card">
        <div class="info-card-cat cat-${a.category}">${a.category.toUpperCase()}</div>
        <h3>${escHtml(a.name)}</h3>
        <p>${escHtml(a.description)}</p>
      </div>
    `).join('');
  } catch (err) {
    console.warn('Algorithm info loading failed (non-critical):', err.message);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// THEME
// ═══════════════════════════════════════════════════════════════════════════

function applyStoredTheme() {
  const stored = localStorage.getItem('cc_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', stored);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('cc_theme', next);
}

// ═══════════════════════════════════════════════════════════════════════════
// PROGRESS OVERLAY
// ═══════════════════════════════════════════════════════════════════════════

function showProgress(msg, pct = 0) {
  const el = document.getElementById('progressOverlay');
  el.hidden = false;
  document.getElementById('progressMsg').textContent = msg;
  setProgress(pct);
}

function setProgress(pct) {
  document.getElementById('progressFill').style.width = pct + '%';
  document.getElementById('progressPct').textContent  = pct + '%';
}

function hideProgress() {
  document.getElementById('progressOverlay').hidden = true;
}

// ═══════════════════════════════════════════════════════════════════════════
// TOAST NOTIFICATIONS
// ═══════════════════════════════════════════════════════════════════════════

function showToast(message, type = 'info') {
  const stack = document.getElementById('toastStack');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;

  const icons = {
    success: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>',
    error:   '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    info:    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><circle cx="12" cy="16" r=".5" fill="currentColor"/></svg>'
  };

  toast.innerHTML = (icons[type] || icons.info) + `<span>${escHtml(message)}</span>`;
  stack.appendChild(toast);
  setTimeout(() => {
    toast.style.animation = 'toastIn .3s reverse forwards';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// ═══════════════════════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════════════════════

function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '—';
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(Math.abs(bytes)) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[Math.min(i, sizes.length - 1)];
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso + (iso.endsWith('Z') ? '' : 'Z'));
  const now = new Date();
  const diff = (now - d) / 1000;
  if (diff < 60)   return 'just now';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  return d.toLocaleDateString();
}

function escHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
