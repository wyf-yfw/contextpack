(() => {
  'use strict';

  const state = {
    apiBase: '',
    isTauri: Boolean(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke),
    activeView: 'workspace',
    enablePii: true,
    chunkTokens: 0,
    files: [],
    lastResult: null,
    previewMode: 'full',
    chunkIndex: 0,
    license: { active: false, plan: 'trial', license_id: null, trial_max_items: 3 },
    rules: [],
    busy: false,
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function getExt(name) {
    const m = String(name || '').match(/\.([a-zA-Z0-9]+)$/);
    return m ? m[1].toUpperCase().slice(0, 5) : 'FILE';
  }

  function getUrlList() {
    const raw = ($('urlsInput').value || '').trim();
    if (!raw) return [];
    return raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  /* 指针追光：驱动每块 .lg-surface 的菲涅尔高光 */
  function bindGlassPointerHighlight() {
    document.addEventListener('pointermove', (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest('.lg-surface') : null;
      if (!target) return;
      const rect = target.getBoundingClientRect();
      target.style.setProperty('--mx', `${ev.clientX - rect.left}px`);
      target.style.setProperty('--my', `${ev.clientY - rect.top}px`);
    }, { passive: true });
  }

  /* Travel 滑动液态玻璃透镜定位 */
  function positionLens(containerEl, lensEl) {
    if (!containerEl || !lensEl) return;
    const active = containerEl.querySelector('.lg-seg-item.is-active');
    if (!active) return;
    const pad = containerEl.classList.contains('lg-segmented-compact') ? 3 : 4;
    const left = active.offsetLeft - pad;
    const width = active.offsetWidth;
    if (width > 0) {
      lensEl.style.width = `${width}px`;
      lensEl.style.transform = `translateX(${left}px)`;
    }
  }

  function refreshAllLenses() {
    positionLens($('navSegmented'), $('navLens'));
    positionLens($('chunkSegmented'), $('chunkLens'));
    positionLens($('previewModeSegmented'), $('previewModeLens'));
  }

  /* 主题切换 */
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('cp_theme', theme); } catch (_) {}
  }

  function initTheme() {
    let saved = 'light';
    try { saved = localStorage.getItem('cp_theme') || 'light'; } catch (_) {}
    applyTheme(saved === 'dark' ? 'dark' : 'light');
    const toggle = () => {
      const cur = document.documentElement.getAttribute('data-theme');
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    };
    $('themeToggleBtn').addEventListener('click', toggle);
    $('mobileThemeBtn').addEventListener('click', toggle);
  }

  /* Tauri Sidecar 端口握手与健康检查 */
  async function resolveApiBase() {
    if (!state.isTauri) {
      state.apiBase = '';
      $('engineStatusMeta').textContent = '100% 本地离线引擎';
      return;
    }
    $('engineStatusMeta').textContent = '本地引擎启动中';
    for (let i = 0; i < 120; i++) {
      try {
        const base = await window.__TAURI__.core.invoke('get_api_base');
        if (base) {
          state.apiBase = String(base).replace(/\/$/, '');
          const r = await fetch(`${state.apiBase}/api/health`);
          if (r.ok) {
            $('engineStatusMeta').textContent = '桌面端 · 本地引擎就绪';
            return;
          }
        }
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 300));
    }
    $('engineStatusMeta').textContent = '本地引擎连接超时';
  }

  async function apiFetch(path, options = {}) {
    return fetch(`${state.apiBase}${path}`, options);
  }

  /* 授权状态渲染与弹窗 */
  function renderLicenseUI() {
    const lic = state.license;
    const isActive = Boolean(lic && lic.active);
    $('licenseDot').classList.toggle('is-active', isActive);
    $('mobileLicenseDot').classList.toggle('is-active', isActive);

    if (isActive) {
      const planText = lic.plan === 'pro' ? 'Pro 专业版' : '早鸟正式版';
      $('licenseTitle').textContent = planText;
      $('licenseActionText').textContent = lic.license_id || '已解锁';
      $('licenseSub').textContent = '永久买断 · 离线验证有效 · 无限批量';
      $('mobileLicenseLabel').textContent = planText;
    } else {
      const maxItems = lic.trial_max_items || 3;
      $('licenseTitle').textContent = '免费试用版';
      $('licenseActionText').textContent = '输入卡密';
      $('licenseSub').textContent = `单次最多 ${maxItems} 项，激活后永久解锁`;
      $('mobileLicenseLabel').textContent = '试用版 · 激活';
    }
    updateTrialBanner();
  }

  function updateTrialBanner() {
    const total = state.files.length + getUrlList().length;
    const maxItems = state.license.trial_max_items || 3;
    const over = !state.license.active && total > maxItems;
    $('trialLimitBanner').hidden = !over;
    if (over) {
      $('trialBannerText').textContent = `当前已选 ${total} 项，免费试用版单次限 ${maxItems} 项`;
    }
  }

  async function fetchLicense() {
    try {
      const r = await apiFetch('/api/license');
      if (r.ok) {
        state.license = await r.json();
        renderLicenseUI();
      }
    } catch (_) {}
  }

  function openLicenseDialog(errorText = '') {
    const isActive = Boolean(state.license.active);
    $('dialogTitle').textContent = isActive ? '授权信息' : '激活早鸟正式版';
    $('dialogDesc').textContent = isActive
      ? '本机已完成离线签名验证，无需联网即可持续使用全部能力。'
      : '输入离线卡密立即解除单次 3 项限制，支持无限批量清洗与纯净导出。';
    $('dialogActivateForm').hidden = isActive;
    $('dialogActivateActions').hidden = isActive;
    $('dialogActiveInfo').hidden = !isActive;
    $('dialogActiveActions').hidden = !isActive;

    if (isActive) {
      $('activeLicenseId').textContent = state.license.license_id || '已激活';
      $('activeLicensePlan').textContent = state.license.plan === 'pro' ? 'Pro 专业买断版' : '早鸟买断版';
    } else {
      const errEl = $('dialogError');
      if (errorText) {
        errEl.textContent = errorText;
        errEl.hidden = false;
      } else {
        errEl.hidden = true;
      }
    }
    $('licenseDialogBackdrop').hidden = false;
    if (!isActive) {
      setTimeout(() => $('licenseKeyInput').focus(), 40);
    }
  }

  function closeLicenseDialog() {
    $('licenseDialogBackdrop').hidden = true;
    $('dialogError').hidden = true;
  }

  async function submitLicenseKey() {
    const key = ($('licenseKeyInput').value || '').trim();
    const errEl = $('dialogError');
    const formEl = $('dialogActivateForm');
    if (!key) {
      errEl.textContent = '请先粘贴 CP1- 开头的离线卡密。';
      errEl.hidden = false;
      formEl.classList.remove('is-shake');
      void formEl.offsetWidth;
      formEl.classList.add('is-shake');
      return;
    }
    $('dialogSubmitBtn').disabled = true;
    try {
      const r = await apiFetch('/api/license/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ license_key: key }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        errEl.textContent = data.detail || data.message || '卡密无效，请检查是否复制完整。';
        errEl.hidden = false;
        formEl.classList.remove('is-shake');
        void formEl.offsetWidth;
        formEl.classList.add('is-shake');
        return;
      }
      state.license = data;
      renderLicenseUI();
      $('licenseKeyInput').value = '';
      $('clearKeyInputBtn').hidden = true;
      closeLicenseDialog();
      showToast(`已解锁 ${data.license_id || '早鸟正式版'}`);
    } catch (_) {
      errEl.textContent = '无法连接本地引擎，请稍后重试。';
      errEl.hidden = false;
    } finally {
      $('dialogSubmitBtn').disabled = false;
    }
  }

  async function deactivateLicense() {
    try {
      const r = await apiFetch('/api/license', { method: 'DELETE' });
      if (r.ok) {
        state.license = await r.json();
        renderLicenseUI();
        closeLicenseDialog();
        showToast('已移除当前授权');
      }
    } catch (_) {
      showToast('移除授权失败');
    }
  }

  /* 队列管理与渲染 */
  function addFiles(fileList) {
    const existing = new Set(state.files.map((f) => `${f.name}::${f.size}`));
    let added = 0;
    for (const f of Array.from(fileList || [])) {
      const sig = `${f.name}::${f.size}`;
      if (!existing.has(sig)) {
        state.files.push(f);
        existing.add(sig);
        added++;
      }
    }
    if (added > 0) {
      renderQueue();
    }
  }

  function renderQueue() {
    const urls = getUrlList();
    const total = state.files.length + urls.length;
    $('navQueueCount').textContent = String(total);
    $('queueCountBadge').textContent = `${total} 项`;
    $('urlLineCount').textContent = String(urls.length);
    $('clearQueueBtn').hidden = state.files.length === 0;
    $('packBtnText').textContent = total > 0 ? `开始清洗打包 (${total})` : '开始清洗打包';

    const listEl = $('fileList');
    const emptyEl = $('queueEmpty');
    if (state.files.length === 0) {
      emptyEl.hidden = false;
      listEl.hidden = true;
      listEl.innerHTML = '';
      updateTrialBanner();
      return;
    }

    emptyEl.hidden = true;
    listEl.hidden = false;
    const itemMap = new Map();
    if (state.lastResult && Array.isArray(state.lastResult.items)) {
      for (const it of state.lastResult.items) {
        if (it.kind === 'file') itemMap.set(it.source, it);
      }
    }

    listEl.innerHTML = state.files.map((f, idx) => {
      const res = itemMap.get(f.name);
      let extCls = '';
      let metaCls = '';
      let metaText = formatBytes(f.size);
      if (res) {
        if (res.status === 'ok') {
          extCls = 'is-ok';
          const pct = res.raw_bytes > 0 && res.clean_bytes < res.raw_bytes
            ? ` · -${(((res.raw_bytes - res.clean_bytes) / res.raw_bytes) * 100).toFixed(0)}%`
            : '';
          const piiCount = Object.values(res.pii_hits || {}).reduce((a, b) => a + b, 0);
          const piiStr = piiCount > 0 ? ` · 脱敏 ${piiCount}` : '';
          metaText = `${formatBytes(res.raw_bytes)} → ${formatBytes(res.clean_bytes)}${pct} · ${res.tokens} tok${piiStr}`;
        } else {
          extCls = 'is-err';
          metaCls = 'is-err';
          metaText = res.error || '处理失败';
        }
      }
      return `
        <li class="file-row">
          <span class="file-ext ${extCls}">${escapeHtml(getExt(f.name))}</span>
          <div class="file-main">
            <div class="file-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</div>
            <div class="file-meta ${metaCls}">${escapeHtml(metaText)}</div>
          </div>
          <button type="button" class="file-remove" data-remove-idx="${idx}" aria-label="移除文件">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </li>
      `;
    }).join('');

    updateTrialBanner();
  }

  /* 打包请求 */
  async function runPack() {
    if (state.busy) return;
    const urls = getUrlList();
    if (state.files.length === 0 && urls.length === 0) {
      showToast('请先添加至少一个文件或网页链接');
      return;
    }

    state.busy = true;
    $('packBtn').disabled = true;
    $('packSpinner').hidden = false;
    $('packIcon').hidden = true;
    $('packBtnText').textContent = '本地清洗中';

    try {
      const fd = new FormData();
      for (const f of state.files) fd.append('files', f);
      fd.append('urls', urls.join('\n'));
      fd.append('enable_pii', String(state.enablePii));
      fd.append('chunk_tokens', String(state.chunkTokens));

      const r = await apiFetch('/api/pack', { method: 'POST', body: fd });
      if (r.status === 402) {
        const errData = await r.json().catch(() => ({}));
        openLicenseDialog(errData.message || '免费试用版单次最多处理 3 项，请激活早鸟卡密解锁。');
        return;
      }
      if (!r.ok) {
        const errData = await r.json().catch(() => ({}));
        showToast(errData.detail || errData.message || `处理失败（HTTP ${r.status}）`);
        return;
      }

      const data = await r.json();
      state.lastResult = data;
      if (data.license) {
        state.license = data.license;
        renderLicenseUI();
      }
      state.previewMode = 'full';
      state.chunkIndex = 0;
      renderQueue();
      renderResult();
      showToast(`打包完成，共成功 ${data.summary.succeeded} 项`);
    } catch (_) {
      showToast('请求失败，请确认本地服务正在运行');
    } finally {
      state.busy = false;
      $('packBtn').disabled = false;
      $('packSpinner').hidden = true;
      $('packIcon').hidden = false;
      const total = state.files.length + getUrlList().length;
      $('packBtnText').textContent = total > 0 ? `开始清洗打包 (${total})` : '开始清洗打包';
    }
  }

  /* 结果与脱敏高亮渲染 */
  function highlightRedacted(text) {
    return escapeHtml(text).replace(/(\[已脱敏_[^\]]+\])/g, '<span class="pii-mark">$1</span>');
  }

  const PII_LABELS = {
    cn_mobile: '手机号',
    email: '邮箱',
    cn_id_card: '身份证',
    bank_card: '银行卡',
    ipv4: 'IPv4',
    api_key: 'API 密钥',
  };

  function renderResult() {
    const res = state.lastResult;
    if (!res) return;
    const sum = res.summary || {};

    $('previewIdleTitle').hidden = true;
    $('metricsValues').hidden = false;
    $('previewControls').hidden = false;
    $('dockExportGroup').hidden = false;
    $('previewEmpty').hidden = true;
    $('previewContentWrap').hidden = false;

    $('metricSaved').textContent = `${Number(sum.size_reduction_pct || 0).toFixed(1)}%`;
    $('metricBytes').textContent = `${formatBytes(sum.raw_bytes)} → ${formatBytes(sum.clean_bytes)}`;
    $('metricTokens').textContent = Number(sum.total_tokens || 0).toLocaleString('en-US');
    $('metricChunks').textContent = `${sum.chunk_count || 1} 块`;
    $('metricStatus').textContent = `${sum.succeeded || 0} / ${sum.failed || 0}`;

    const piiEntries = Object.entries(sum.pii_redacted || {});
    const piiTotal = piiEntries.reduce((acc, [, v]) => acc + Number(v || 0), 0);
    $('metricPii').textContent = String(piiTotal);

    const piiBar = $('piiTagsBar');
    if (piiEntries.length > 0) {
      piiBar.hidden = false;
      piiBar.innerHTML = piiEntries.map(([k, v]) => {
        const label = PII_LABELS[k] || k.replace(/^custom:/, '自定义:');
        return `<span class="pii-tag">${escapeHtml(label)} ${Number(v)}</span>`;
      }).join('');
    } else {
      piiBar.hidden = true;
      piiBar.innerHTML = '';
    }

    renderPreviewBody();
    requestAnimationFrame(refreshAllLenses);
  }

  function getActivePreviewText() {
    const res = state.lastResult;
    if (!res) return '';
    if (state.previewMode === 'chunks' && Array.isArray(res.chunks) && res.chunks.length > 0) {
      const idx = Math.max(0, Math.min(state.chunkIndex, res.chunks.length - 1));
      return res.chunks[idx] || '';
    }
    return res.llms_full_txt || '';
  }

  function renderPreviewBody() {
    const res = state.lastResult;
    if (!res) return;
    const chunks = Array.isArray(res.chunks) ? res.chunks : [];
    const isChunks = state.previewMode === 'chunks' && chunks.length > 0;
    $('chunkPager').hidden = !isChunks;

    let text = '';
    if (isChunks) {
      state.chunkIndex = Math.max(0, Math.min(state.chunkIndex, chunks.length - 1));
      text = chunks[state.chunkIndex] || '';
      $('chunkPagerText').textContent = `${state.chunkIndex + 1} / ${chunks.length}`;
      const meta = (res.chunk_meta && res.chunk_meta[state.chunkIndex]) || {};
      $('previewMetaLine').textContent = `分片 ${state.chunkIndex + 1}/${chunks.length} · ${text.length.toLocaleString('en-US')} 字符${meta.tokens ? ` · ${meta.tokens.toLocaleString('en-US')} tok` : ''}`;
    } else {
      text = res.llms_full_txt || '';
      const lines = text ? text.split('\n').length : 0;
      $('previewMetaLine').textContent = `完整 llms-full.txt · ${text.length.toLocaleString('en-US')} 字符 · ${lines.toLocaleString('en-US')} 行`;
    }

    const MAX_PREVIEW = 36000;
    const clipped = text.length > MAX_PREVIEW;
    const shown = clipped ? `${text.slice(0, MAX_PREVIEW)}\n\n…（预览已截断，完整内容请直接复制或导出）` : text;
    $('previewCode').innerHTML = highlightRedacted(shown);
  }

  /* 导出工具（Tauri 原生保存对话框 + 浏览器 Blob 降级） */
  function uint8ToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  async function saveBinary(defaultName, bytes, mime) {
    if (state.isTauri) {
      try {
        const savedPath = await window.__TAURI__.core.invoke('save_export_file', {
          defaultName,
          base64Content: uint8ToBase64(bytes),
        });
        if (savedPath) showToast(`已保存到 ${savedPath}`);
        return;
      } catch (_) {}
    }
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已开始下载 ${defaultName}`);
  }

  async function copyPreview() {
    const text = getActivePreviewText();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制到剪贴板');
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('已复制到剪贴板');
    }
  }

  async function saveTxt() {
    const text = getActivePreviewText();
    if (!text) return;
    const name = state.previewMode === 'chunks'
      ? `contextpack_chunk_${String(state.chunkIndex + 1).padStart(3, '0')}.md`
      : 'llms-full.txt';
    const bytes = new TextEncoder().encode(text);
    await saveBinary(name, bytes, 'text/plain;charset=utf-8');
  }

  async function exportZip() {
    if (!state.lastResult) return;
    $('exportZipBtn').disabled = true;
    try {
      const r = await apiFetch('/api/export/zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llms_full_txt: state.lastResult.llms_full_txt || '',
          chunks: state.lastResult.chunks || [],
          summary: state.lastResult.summary || {},
          prefix: 'contextpack',
        }),
      });
      if (!r.ok) {
        showToast('导出 ZIP 失败');
        return;
      }
      const buf = new Uint8Array(await r.arrayBuffer());
      await saveBinary('contextpack-export.zip', buf, 'application/zip');
    } catch (_) {
      showToast('导出 ZIP 失败');
    } finally {
      $('exportZipBtn').disabled = false;
    }
  }

  /* 自定义脱敏词库 */
  async function fetchRules() {
    try {
      const r = await apiFetch('/api/redact/rules');
      if (r.ok) {
        const data = await r.json();
        state.rules = Array.isArray(data.rules) ? data.rules : [];
        renderRules();
      }
    } catch (_) {}
  }

  function renderRules() {
    const count = state.rules.length;
    $('navRulesCount').textContent = String(count);
    $('rulesCountBadge').textContent = `${count} 条规则`;
    const listEl = $('rulesList');
    const emptyEl = $('rulesEmpty');

    if (count === 0) {
      emptyEl.hidden = false;
      listEl.hidden = true;
      listEl.innerHTML = '';
      return;
    }
    emptyEl.hidden = true;
    listEl.hidden = false;
    listEl.innerHTML = state.rules.map((rule, idx) => `
      <div class="rule-row">
        <button type="button" class="lg-switch ${rule.enabled !== false ? 'is-on' : ''}" data-rule-toggle="${idx}" role="switch" aria-checked="${rule.enabled !== false}">
          <span class="lg-switch-thumb" aria-hidden="true"></span>
        </button>
        <span class="rule-term">${escapeHtml(rule.term)}</span>
        <span class="rule-arrow">→</span>
        <span class="rule-repl">${escapeHtml(rule.replacement || '[已脱敏_自定义]')}</span>
        ${rule.is_regex ? '<span class="lg-badge">正则</span>' : ''}
        <span class="rule-spacer"></span>
        <button type="button" class="lg-btn lg-btn-ghost lg-btn-xs" data-rule-del="${idx}">删除</button>
      </div>
    `).join('');
  }

  async function saveRulesToServer() {
    $('saveRulesBtn').disabled = true;
    try {
      const r = await apiFetch('/api/redact/rules', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules: state.rules }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        showToast(data.detail || '保存失败，请检查正则表达式');
        return;
      }
      state.rules = Array.isArray(data.rules) ? data.rules : state.rules;
      renderRules();
      showToast('自定义脱敏词库已保存');
    } catch (_) {
      showToast('保存词库失败');
    } finally {
      $('saveRulesBtn').disabled = false;
    }
  }

  /* 事件绑定 */
  function bindEvents() {
    /* 导航切换 */
    $('navSegmented').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.lg-seg-item');
      if (!btn) return;
      const view = btn.dataset.view;
      state.activeView = view;
      $('navSegmented').querySelectorAll('.lg-seg-item').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      $('workspaceView').hidden = view !== 'workspace';
      $('rulesView').hidden = view !== 'rules';
      refreshAllLenses();
    });

    /* 脱敏开关 */
    $('piiSwitch').addEventListener('click', () => {
      state.enablePii = !state.enablePii;
      $('piiSwitch').classList.toggle('is-on', state.enablePii);
      $('piiSwitch').setAttribute('aria-checked', String(state.enablePii));
    });

    /* Token 分片切换 */
    $('chunkSegmented').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.lg-seg-item');
      if (!btn) return;
      state.chunkTokens = Number(btn.dataset.chunk || 0);
      $('chunkSegmented').querySelectorAll('.lg-seg-item').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-checked', String(active));
      });
      $('chunkHintLabel').textContent = state.chunkTokens === 0 ? '整份合并' : `${state.chunkTokens / 1000}K / 块`;
      positionLens($('chunkSegmented'), $('chunkLens'));
    });

    /* 网页 URL 折叠 */
    $('urlToggleBtn').addEventListener('click', () => {
      const panel = $('urlPanel');
      const expanded = !panel.hidden;
      panel.hidden = expanded;
      $('urlToggleBtn').setAttribute('aria-expanded', String(!expanded));
    });
    $('urlsInput').addEventListener('input', renderQueue);

    /* 文件选择与拖拽 */
    $('addFilesBtn').addEventListener('click', () => $('fileInput').click());
    $('queueEmpty').addEventListener('click', () => $('fileInput').click());
    $('queueEmpty').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        $('fileInput').click();
      }
    });
    $('fileInput').addEventListener('change', (ev) => {
      addFiles(ev.target.files);
      ev.target.value = '';
    });
    $('clearQueueBtn').addEventListener('click', () => {
      state.files = [];
      state.lastResult = null;
      renderQueue();
    });
    $('fileList').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-remove-idx]');
      if (!btn) return;
      const idx = Number(btn.dataset.removeIdx);
      state.files.splice(idx, 1);
      renderQueue();
    });

    const dz = $('dropZone');
    ['dragenter', 'dragover'].forEach((type) => {
      dz.addEventListener(type, (ev) => {
        ev.preventDefault();
        dz.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach((type) => {
      dz.addEventListener(type, (ev) => {
        ev.preventDefault();
        dz.classList.remove('is-dragover');
      });
    });
    dz.addEventListener('drop', (ev) => {
      if (ev.dataTransfer && ev.dataTransfer.files) {
        addFiles(ev.dataTransfer.files);
      }
    });

    /* 预览模式与分片翻页 */
    $('previewModeSegmented').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.lg-seg-item');
      if (!btn) return;
      state.previewMode = btn.dataset.mode;
      $('previewModeSegmented').querySelectorAll('.lg-seg-item').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      positionLens($('previewModeSegmented'), $('previewModeLens'));
      renderPreviewBody();
    });
    $('prevChunkBtn').addEventListener('click', () => {
      if (state.chunkIndex > 0) {
        state.chunkIndex--;
        renderPreviewBody();
      }
    });
    $('nextChunkBtn').addEventListener('click', () => {
      const total = (state.lastResult && state.lastResult.chunks && state.lastResult.chunks.length) || 0;
      if (state.chunkIndex < total - 1) {
        state.chunkIndex++;
        renderPreviewBody();
      }
    });

    /* 操作岛按钮 */
    $('packBtn').addEventListener('click', runPack);
    $('copyBtn').addEventListener('click', copyPreview);
    $('saveTxtBtn').addEventListener('click', saveTxt);
    $('exportZipBtn').addEventListener('click', exportZip);

    /* 授权弹窗 */
    $('licenseCardBtn').addEventListener('click', () => openLicenseDialog());
    $('mobileLicenseBtn').addEventListener('click', () => openLicenseDialog());
    $('trialBannerActivateBtn').addEventListener('click', () => openLicenseDialog());
    $('dialogCancelBtn').addEventListener('click', closeLicenseDialog);
    $('dialogCloseBtn').addEventListener('click', closeLicenseDialog);
    $('dialogSubmitBtn').addEventListener('click', submitLicenseKey);
    $('dialogDeactivateBtn').addEventListener('click', deactivateLicense);
    $('licenseDialogBackdrop').addEventListener('click', (ev) => {
      if (ev.target === $('licenseDialogBackdrop')) closeLicenseDialog();
    });
    $('licenseKeyInput').addEventListener('input', () => {
      $('clearKeyInputBtn').hidden = !$('licenseKeyInput').value;
      $('dialogError').hidden = true;
    });
    $('licenseKeyInput').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') submitLicenseKey();
    });
    $('clearKeyInputBtn').addEventListener('click', () => {
      $('licenseKeyInput').value = '';
      $('clearKeyInputBtn').hidden = true;
      $('licenseKeyInput').focus();
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !$('licenseDialogBackdrop').hidden) closeLicenseDialog();
    });

    /* 自定义脱敏词库操作 */
    $('addRuleBtn').addEventListener('click', () => {
      const term = ($('newRuleTerm').value || '').trim();
      const repl = ($('newRuleRepl').value || '').trim() || '[已脱敏_自定义]';
      const isRegex = $('newRuleRegex').checked;
      if (!term) {
        showToast('请输入敏感词或正则表达式');
        return;
      }
      state.rules.push({
        id: `rule_${Date.now().toString(36)}`,
        term,
        replacement: repl,
        is_regex: isRegex,
        enabled: true,
      });
      $('newRuleTerm').value = '';
      renderRules();
    });
    $('rulesList').addEventListener('click', (ev) => {
      const toggle = ev.target.closest('[data-rule-toggle]');
      if (toggle) {
        const idx = Number(toggle.dataset.ruleToggle);
        state.rules[idx].enabled = state.rules[idx].enabled === false;
        renderRules();
        return;
      }
      const del = ev.target.closest('[data-rule-del]');
      if (del) {
        const idx = Number(del.dataset.ruleDel);
        state.rules.splice(idx, 1);
        renderRules();
      }
    });
    $('saveRulesBtn').addEventListener('click', saveRulesToServer);

    window.addEventListener('resize', refreshAllLenses);
  }

  async function bootstrap() {
    initTheme();
    bindGlassPointerHighlight();
    bindEvents();
    renderQueue();
    requestAnimationFrame(refreshAllLenses);
    await resolveApiBase();
    await Promise.all([fetchLicense(), fetchRules()]);
    requestAnimationFrame(refreshAllLenses);
  }

  bootstrap();
})();
