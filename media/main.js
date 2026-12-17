(function () {
  const vscode = acquireVsCodeApi();

  const btnPreview = document.getElementById('btn-preview');
  const btnEdit = document.getElementById('btn-edit');
  const btnSave = document.getElementById('btn-save');
  const previewEl = document.getElementById('preview');
  const editorPane = document.getElementById('editor-pane');
  const editorEl = document.getElementById('editor');
  const editorHighlight = document.getElementById('editor-highlight');
  const editorHighlightCode = document.getElementById('editor-highlight-code');
  const dirtyEl = document.getElementById('dirty');
  const btnImage = document.getElementById('btn-image');
  const btnTheme = document.getElementById('btn-theme');
  const btnThemeIco = document.getElementById('btn-theme-ico');
  const btnThemeLabel = document.getElementById('btn-theme-label');
  const overlay = document.getElementById('image-overlay');

  // ---------- State ----------
  let baseUri = '';
  let fileName = '';
  let backgrounds = [];
  let lastKnownText = '';
  let lastRenderedHtml = '';
  let mode = 'preview';
  let ready = false;
  let editTimer = null;
  let baseHooked = false;
  let capturing = false;
  let overlayTimer = null;
  let studioBuilt = false;
  let ui = {};
  let selectedZoom = -1;
  let studioTab = 'escena';
  let recordingCanceled = false;
  let currentRecorder = null;
  let videoFormats = [];

  // Video editor state (live preview canvas, playhead, source canvas)
  const ve = {
    ready: false,
    windowCanvas: null,
    bgImg: null,
    bgKey: null,
    plan: null,
    playing: false,
    t: 0,
    raf: 0,
    lastTs: 0,
    viewScale: 1,
    text: null
  };

  const DEFAULT_SETTINGS = {
    kind: 'image', // image | video
    mode: 'window', // window | full | crop
    bgType: 'gradient', // solid | gradient | image
    color: '#0b0c10',
    colors: ['#0f0c29', '#302b63', '#24243e'],
    angle: 135,
    useThird: true,
    imageId: null,
    aspect: '9:16',
    quality: 1080,
    fps: 30,
    duration: 12,
    videoFormat: 'mp4',
    zoomPoints: [],
    trim: { start: 0, end: null },
    filters: {
      preset: 'original',
      brightness: 100,
      contrast: 100,
      saturation: 100,
      sepia: 0,
      hue: 0,
      blur: 0,
      vignette: 0
    },
    theme: 'dark'
  };

  const state = {
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    crop: null, // { x, y, w, h } in poster CSS px
    zoom: 1
  };

  try {
    const saved = vscode.getState && vscode.getState();
    if (saved && saved.settings) Object.assign(state.settings, saved.settings);
  } catch (_) {}
  if (!Array.isArray(state.settings.zoomPoints)) state.settings.zoomPoints = [];
  if (!Array.isArray(state.settings.colors)) state.settings.colors = DEFAULT_SETTINGS.colors.slice();
  if (!state.settings.trim || typeof state.settings.trim !== 'object') state.settings.trim = { start: 0, end: null };
  if (!state.settings.filters || typeof state.settings.filters !== 'object') {
    state.settings.filters = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.filters));
  } else {
    state.settings.filters = Object.assign({}, DEFAULT_SETTINGS.filters, state.settings.filters);
  }

  function applyTheme() {
    const theme = state.settings.theme === 'light' ? 'light' : 'dark';
    state.settings.theme = theme;
    document.body.setAttribute('data-theme', theme);
    if (btnThemeIco) btnThemeIco.textContent = theme === 'dark' ? '\u263E' : '\u2600';
    if (btnThemeLabel) btnThemeLabel.textContent = theme === 'dark' ? 'Oscuro' : 'Claro';
  }

  function toggleTheme() {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    persist();
  }

  function highlightMarkdown(src) {
    const esc = (t) =>
      t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const lines = String(src || '').split('\n');
    let inFence = false;
    let fenceChar = '';
    const out = lines.map((line) => {
      const raw = line;
      const fence = raw.match(/^(```+|~~~+)/);
      if (fence) {
        const ch = fence[1][0];
        if (!inFence) {
          inFence = true;
          fenceChar = ch;
          return '<span class="md-front">' + esc(raw) + '</span>';
        }
        if (ch === fenceChar) {
          inFence = false;
          fenceChar = '';
          return '<span class="md-front">' + esc(raw) + '</span>';
        }
      }
      if (inFence) return '<span class="md-code">' + esc(raw) + '</span>';
      if (/^(\-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) return '<span class="md-hr">' + esc(raw) + '</span>';

      let html = esc(raw);
      const hm = html.match(/^(#{1,6})(\s+)(.*)$/);
      if (hm) {
        return '<span class="md-hash">' + hm[1] + '</span>' + hm[2] + '<span class="md-h">' + inlineMd(hm[3]) + '</span>';
      }
      const bq = html.match(/^(&gt;\s?)(.*)$/);
      if (bq) {
        return '<span class="md-list">' + bq[1] + '</span><span class="md-quote">' + inlineMd(bq[2]) + '</span>';
      }
      const lm = html.match(/^(\s*)([-*+]\s+|\d+\.\s+)(.*)$/);
      if (lm) {
        return lm[1] + '<span class="md-list">' + lm[2] + '</span>' + inlineMd(lm[3]);
      }
      return inlineMd(html);
    });
    return out.join('\n');
  }

  function inlineMd(html) {
    html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<span class="md-link">![$1]</span><span class="md-url">($2)</span>');
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<span class="md-link">[$1]</span><span class="md-url">($2)</span>');
    html = html.replace(/`([^`]+)`/g, '<span class="md-code">`$1`</span>');
    html = html.replace(/(\*\*|__)(.+?)\1/g, '<span class="md-bold">$1$2$1</span>');
    html = html.replace(/(^|[^*])(\*|_)([^*_]+?)\2(?![*_])/g, '$1<span class="md-italic">$2$3$2</span>');
    html = html.replace(/~~(.+?)~~/g, '<span class="md-strike">~~$1~~</span>');
    return html;
  }

  function syncEditorHighlight() {
    if (!editorHighlightCode || !editorEl) return;
    editorHighlightCode.innerHTML = highlightMarkdown(editorEl.value) + '\n';
    syncEditorScroll();
  }

  function syncEditorScroll() {
    if (!editorHighlight || !editorEl) return;
    editorHighlight.scrollTop = editorEl.scrollTop;
    editorHighlight.scrollLeft = editorEl.scrollLeft;
  }


  function persist() {
    try {
      if (vscode.setState) vscode.setState({ settings: state.settings });
    } catch (_) {}
  }

  const GRADIENT_PRESETS = [
    { name: 'Aurora', colors: ['#0f0c29', '#302b63', '#24243e'], angle: 135 },
    { name: 'Atardecer', colors: ['#1e1b4b', '#9d174d', '#f59e0b'], angle: 120 },
    { name: 'Neón', colors: ['#0b0c10', '#7c3aed', '#06b6d4'], angle: 150 },
    { name: 'Océano', colors: ['#020617', '#0e7490', '#22d3ee'], angle: 140 },
    { name: 'Rosa', colors: ['#2b0b1e', '#be185d', '#fb923c'], angle: 130 },
    { name: 'Bosque', colors: ['#052e16', '#065f46', '#34d399'], angle: 145 }
  ];

  const FILTER_DEFS = [
    { id: 'brightness', label: 'Brillo', min: 50, max: 150, step: 1, unit: '%' },
    { id: 'contrast', label: 'Contraste', min: 60, max: 150, step: 1, unit: '%' },
    { id: 'saturation', label: 'Saturaci\u00F3n', min: 0, max: 200, step: 1, unit: '%' },
    { id: 'sepia', label: 'Sepia', min: 0, max: 100, step: 1, unit: '%' },
    { id: 'hue', label: 'Tono', min: -40, max: 40, step: 1, unit: '\u00B0' },
    { id: 'blur', label: 'Desenfoque', min: 0, max: 8, step: 0.5, unit: ' px' },
    { id: 'vignette', label: 'Vi\u00F1eta', min: 0, max: 80, step: 1, unit: '%' }
  ];

  const FILTER_PRESETS = [
    { id: 'original', name: 'Original', v: { brightness: 100, contrast: 100, saturation: 100, sepia: 0, hue: 0, blur: 0, vignette: 0 } },
    { id: 'vivido', name: 'V\u00EDvido', v: { brightness: 103, contrast: 112, saturation: 140, sepia: 0, hue: 0, blur: 0, vignette: 0 } },
    { id: 'cine', name: 'Cine', v: { brightness: 98, contrast: 118, saturation: 88, sepia: 6, hue: -8, blur: 0, vignette: 38 } },
    { id: 'calido', name: 'C\u00E1lido', v: { brightness: 104, contrast: 104, saturation: 112, sepia: 24, hue: -6, blur: 0, vignette: 14 } },
    { id: 'frio', name: 'Fr\u00EDo', v: { brightness: 102, contrast: 106, saturation: 98, sepia: 0, hue: 16, blur: 0, vignette: 10 } },
    { id: 'byn', name: 'Blanco y negro', v: { brightness: 104, contrast: 114, saturation: 0, sepia: 0, hue: 0, blur: 0, vignette: 22 } },
    { id: 'vintage', name: 'Vintage', v: { brightness: 102, contrast: 96, saturation: 78, sepia: 38, hue: -4, blur: 0, vignette: 46 } },
    { id: 'sueno', name: 'Sue\u00F1o', v: { brightness: 106, contrast: 94, saturation: 114, sepia: 4, hue: 0, blur: 2.5, vignette: 24 } },
    { id: 'limpio', name: 'Limpio', v: { brightness: 106, contrast: 106, saturation: 108, sepia: 0, hue: 0, blur: 0, vignette: 0 } }
  ];

  function clampNum(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function roundTo(v, step) {
    return Math.round(v / step) * step;
  }

  function currentFilters() {
    const f = state.settings.filters || {};
    return Object.assign({}, DEFAULT_SETTINGS.filters, f);
  }

  function filterCss(f, blurScale) {
    const parts = [];
    if (f.brightness !== 100) parts.push('brightness(' + f.brightness + '%)');
    if (f.contrast !== 100) parts.push('contrast(' + f.contrast + '%)');
    if (f.saturation !== 100) parts.push('saturate(' + f.saturation + '%)');
    if (f.sepia) parts.push('sepia(' + f.sepia + '%)');
    if (f.hue) parts.push('hue-rotate(' + f.hue + 'deg)');
    if (f.blur) parts.push('blur(' + (f.blur * (blurScale === undefined ? 1 : blurScale)).toFixed(2) + 'px)');
    return parts.join(' ');
  }

  function presetThumbStyle(p) {
    const v = p.v;
    const css = 'linear-gradient(135deg, #f59e0b 0%, #ec4899 45%, #3b82f6 100%)';
    const filter =
      'brightness(' + v.brightness + '%) contrast(' + v.contrast + '%) saturate(' + v.saturation + '%) sepia(' + v.sepia + '%) hue-rotate(' + v.hue + 'deg)' +
      (v.blur ? ' blur(' + (v.blur * 0.35).toFixed(2) + 'px)' : '');
    const vig = v.vignette ? ' inset 0 0 0 100px rgba(0,0,0,' + (v.vignette / 160).toFixed(2) + ')' : 'none';
    return 'background:' + css + ';filter:' + filter + ';box-shadow:' + vig;
  }

  // ---------- Helpers ----------
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function nextFrames() {
    return new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
  }

  function escapeHtml(text) {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function setDirty(flag) {
    dirtyEl.classList.toggle('hidden', !flag);
    btnSave.disabled = !flag;
  }

  function isDirty() {
    return ready && editorEl.value !== lastKnownText;
  }

  function refreshDirty() {
    setDirty(isDirty());
  }

  // ---------- Preview / edit mode ----------
  function render(md) {
    try {
      const html = window.marked.parse(md, { gfm: true, breaks: false });
      lastRenderedHtml = window.DOMPurify.sanitize(html);
      if (!md.trim()) {
        lastRenderedHtml = '<p class="empty-state">Archivo vacío. Cambia a Edición para escribir.</p>';
      }
    } catch (err) {
      lastRenderedHtml =
        '<p class="empty-state">No se pudo renderizar: ' +
        escapeHtml(String(err && err.message ? err.message : err)) +
        '</p>';
    }
    previewEl.innerHTML = '<article class="markdown-body">' + lastRenderedHtml + '</article>';
    bindAnchors();
  }

  function bindAnchors() {
    previewEl.querySelectorAll('a[href^="#"]').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const raw = a.getAttribute('href') || '';
        let id = raw.slice(1);
        try {
          id = decodeURIComponent(id);
        } catch (_) {}
        const target =
          previewEl.querySelector('[id="' + id.replace(/"/g, '\\"') + '"]') ||
          previewEl.querySelector('a[name="' + id.replace(/"/g, '\\"') + '"]');
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  function setupPurify() {
    if (baseHooked) return;
    baseHooked = true;
    window.DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A') {
        const href = node.getAttribute('href') || '';
        if (/^https?:\/\//i.test(href)) {
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noopener noreferrer');
        }
      }
      if (node.tagName === 'IMG') {
        const src = node.getAttribute('src') || '';
        if (src && !/^(https?:|data:|#|file:|vscode-webview:)/i.test(src)) {
          const clean = src.replace(/^\.\//, '');
          node.setAttribute('src', baseUri.replace(/\/?$/, '/') + clean);
        }
      }
      if (node.tagName === 'INPUT' && node.getAttribute('type') === 'checkbox') {
        node.setAttribute('disabled', 'disabled');
      }
    });
  }

  function setMode(next) {
    if (!ready) return;
    if (next === mode) return;
    if (mode === 'edit') flushEdit();
    mode = next;
    const editing = mode === 'edit';
    btnPreview.setAttribute('aria-selected', String(!editing));
    btnEdit.setAttribute('aria-selected', String(editing));
    previewEl.classList.toggle('hidden', editing);
    editorPane.classList.toggle('hidden', !editing);
    btnSave.classList.toggle('hidden', !editing);
    if (editing) {
      syncEditorHighlight();
      editorEl.focus();
      refreshDirty();
    } else {
      render(editorEl.value);
      previewEl.scrollTop = 0;
    }
  }

  function flushEdit() {
    if (editTimer) {
      clearTimeout(editTimer);
      editTimer = null;
    }
    if (!ready) return;
    const text = editorEl.value;
    if (text !== lastKnownText) {
      lastKnownText = text;
      vscode.postMessage({ type: 'edit', text });
    }
    refreshDirty();
  }

  function save() {
    if (editTimer) {
      clearTimeout(editTimer);
      editTimer = null;
    }
    const text = editorEl.value;
    lastKnownText = text;
    vscode.postMessage({ type: 'save', text });
    refreshDirty();
  }

  // ---------- Poster building ----------
  function applyPosterBackground(poster) {
    const s = state.settings;
    poster.style.backgroundImage = 'none';
    poster.style.background = '';
    if (s.bgType === 'image' && s.imageId) {
      const bg = backgrounds.find((b) => b.id === s.imageId);
      if (bg) {
        poster.style.backgroundImage = 'url("' + bg.dataUrl + '")';
        poster.style.backgroundSize = 'cover';
        poster.style.backgroundPosition = 'center';
        poster.style.backgroundRepeat = 'no-repeat';
        return;
      }
    }
    if (s.bgType === 'solid') {
      poster.style.background = s.color || DEFAULT_SETTINGS.color;
      return;
    }
    const c = Array.isArray(s.colors) ? s.colors : DEFAULT_SETTINGS.colors;
    const cols = s.useThird ? [c[0], c[1], c[2]] : [c[0], c[1]];
    poster.style.background = 'linear-gradient(' + Number(s.angle) + 'deg, ' + cols.join(', ') + ')';
  }

  function buildPoster(opts) {
    const bare = !!(opts && opts.bare);
    const poster = el('div', bare ? 'poster poster-bare' : 'poster');
    if (!bare) applyPosterBackground(poster);

    // Title bar with traffic lights
    const bar = el('div', 'poster-titlebar');
    ['tl-red', 'tl-yellow', 'tl-green'].forEach((cls) => bar.appendChild(el('span', 'tl ' + cls)));
    bar.appendChild(el('div', 'poster-cmdcenter', fileName || 'README.md'));

    const body = el('div', 'poster-body');
    const main = el('div', 'poster-main');

    const tabs = el('div', 'poster-tabs');
    const tab = el('div', 'poster-tab');
    tab.appendChild(el('span', 'poster-tab-icon'));
    tab.appendChild(document.createTextNode(' ' + (fileName || 'README.md')));
    tabs.appendChild(tab);

    const actions = el('div', 'poster-actions');
    const seg = el('div', 'poster-seg');
    seg.appendChild(el('span', 'poster-seg-on', '\u25C9 Vista'));
    seg.appendChild(el('span', 'poster-seg-off', '\u270E Edici\u00F3n'));
    actions.appendChild(seg);
    actions.appendChild(el('div', 'poster-actions-spacer'));
    actions.appendChild(el('div', 'poster-img-btn', '\uD83D\uDCF7 Imagen'));

    const wrap = el('div', 'poster-content-wrap');
    const content = el('div', 'markdown-body poster-content');
    content.innerHTML = lastRenderedHtml || '<p class="empty-state">Archivo vacío.</p>';
    wrap.appendChild(content);

    main.appendChild(tabs);
    main.appendChild(actions);
    main.appendChild(wrap);
    body.appendChild(main);
    const win = el('div', 'poster-window');
    win.appendChild(bar);
    win.appendChild(body);
    poster.appendChild(win);
    return poster;
  }

  // Applies viewport clipping for the "window" capture mode. Must be called once attached.
  function layoutPoster(poster) {
    if (state.settings.mode !== 'window') return;
    const content = poster.querySelector('.poster-content');
    const wrap = poster.querySelector('.poster-content-wrap');
    if (!content || !wrap) return;
    const maxHeight = 560;
    if (content.offsetHeight > maxHeight) {
      wrap.style.height = maxHeight + 'px';
      wrap.appendChild(el('div', 'poster-fade'));
    }
  }

  async function inlineImages(root) {
    const imgs = Array.prototype.slice.call(root.querySelectorAll('img'));
    await Promise.all(
      imgs.map(async (img) => {
        const src = img.getAttribute('src') || '';
        if (!src || src.startsWith('data:')) return;
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 5000);
          const res = await fetch(src, { signal: ctrl.signal, credentials: 'omit' });
          clearTimeout(timer);
          if (!res.ok) return;
          const blob = await res.blob();
          const dataUrl = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(fr.result);
            fr.onerror = () => reject(new Error('read failed'));
            fr.readAsDataURL(blob);
          });
          await new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              resolve();
            };
            img.onload = finish;
            img.onerror = finish;
            img.src = String(dataUrl);
            setTimeout(finish, 4000);
          });
        } catch (_) {
          // keep original src; html2canvas will try with useCORS
        }
      })
    );
  }

  function computeScale(width, height) {
    const maxDim = 16000;
    const maxArea = 90e6;
    const s = Math.min(2, maxDim / width, maxDim / height, Math.sqrt(maxArea / (width * height)));
    return Math.max(0.25, s);
  }

  // ---------- Image studio UI ----------
  function buildStudio() {
    if (studioBuilt) return;
    studioBuilt = true;

    const bgButtons = (backgrounds || [])
      .map(
        (b) =>
          '<button type="button" data-bg-id="' +
          escapeHtml(b.id) +
          '" title="' +
          escapeHtml(b.name) +
          '" style="background-image:url(\'' +
          b.dataUrl +
          '\')"></button>'
      )
      .join('');

    const presetButtons = GRADIENT_PRESETS.map(
      (p, i) =>
        '<button type="button" data-preset="' +
        i +
        '" title="' +
        escapeHtml(p.name) +
        '" style="background:linear-gradient(' +
        p.angle +
        'deg,' +
        p.colors.join(',') +
        ')"></button>'
    ).join('');

    const filterRanges = FILTER_DEFS.map(
      (d) =>
        '<label class="range-field filter-range"><span>' +
        d.label +
        ' <b id="flt-' +
        d.id +
        '-val"></b></span><input type="range" id="flt-' +
        d.id +
        '" min="' +
        d.min +
        '" max="' +
        d.max +
        '" step="' +
        d.step +
        '"></label>'
    ).join('');

    const filterButtons = FILTER_PRESETS.map(
      (p) =>
        '<button type="button" class="filter-preset" data-filter="' +
        p.id +
        '" title="' +
        p.name +
        '"><span class="fp-thumb" style="' +
        presetThumbStyle(p) +
        '"></span><span class="fp-name">' +
        p.name +
        '</span></button>'
    ).join('');

    overlay.innerHTML =
      '<div id="studio">' +
      '  <aside id="studio-rail">' +
      '    <div class="rail-logo">\u2726</div>' +
      '    <button type="button" data-rail="escena" title="Escena">\uD83C\uDFAC<span>Escena</span></button>' +
      '    <button type="button" data-rail="colores" title="Colores y fondo">\uD83C\uDFA8<span>Colores</span></button>' +
      '    <button type="button" data-rail="zoom" title="Puntos de zoom">\uD83D\uDD0D<span>Zoom</span></button>' +
      '    <button type="button" data-rail="filtros" title="Filtros del video" id="rail-filtros">\u2728<span>Filtros</span></button>' +
      '  </aside>' +
      '  <aside id="studio-panel">' +
      '    <div class="panel-head"><h2 id="panel-title">Escena</h2><span class="panel-badge" id="panel-badge">Video</span></div>' +
      '    <div class="panel-sub" id="panel-sub">Elige el tipo de escena y su formato.</div>' +
      '    <div id="panel-escena" class="panel-page">' +
      '      <div class="studio-tabs big" id="kind-tabs">' +
      '        <button type="button" data-kind="image">Imagen</button>' +
      '        <button type="button" data-kind="video">Video</button>' +
      '      </div>' +
      '      <div id="image-sections">' +
      '        <div class="studio-group">' +
      '          <div class="studio-label">Captura</div>' +
      '          <div class="studio-tabs" id="mode-tabs">' +
      '            <button type="button" data-mode="window">Ventana</button>' +
      '            <button type="button" data-mode="full">Completo</button>' +
      '            <button type="button" data-mode="crop">Recorte</button>' +
      '          </div>' +
      '        </div>' +
      '      </div>' +
      '      <div id="video-sections" class="hidden">' +
      '        <div class="studio-group">' +
      '          <div class="studio-label">Proporci\u00F3n</div>' +
      '          <div class="studio-tabs aspect-tabs" id="aspect-tabs">' +
      '            <button type="button" data-aspect="9:16">9:16</button>' +
      '            <button type="button" data-aspect="16:9">16:9</button>' +
      '            <button type="button" data-aspect="4:5">4:5</button>' +
      '            <button type="button" data-aspect="1:1">1:1</button>' +
      '            <button type="button" data-aspect="3:4">3:4</button>' +
      '          </div>' +
      '        </div>' +
      '        <div class="studio-group">' +
      '          <div class="studio-label">Video de scroll</div>' +
      '          <div class="video-grid">' +
      '            <label class="video-field">Calidad' +
      '              <select id="vid-quality"><option value="720">720p</option><option value="1080">1080p</option><option value="1440">1440p</option></select>' +
      '            </label>' +
      '            <label class="video-field">FPS' +
      '              <select id="vid-fps"><option value="24">24</option><option value="30">30</option><option value="60">60</option></select>' +
      '            </label>' +
      '            <label class="video-field">Formato' +
      '              <select id="vid-format"></select>' +
      '            </label>' +
      '            <label class="video-field">Duraci\u00F3n <b id="vid-duration-val">12 s</b>' +
      '              <input type="range" id="vid-duration" min="2" max="60" step="1">' +
      '            </label>' +
      '          </div>' +
      '        </div>' +
      '      </div>' +
      '    </div>' +
      '    <div id="panel-colores" class="panel-page hidden">' +
      '      <div class="studio-label">Fondo</div>' +
      '      <div class="studio-tabs" id="bg-tabs">' +
      '        <button type="button" data-bg="solid">Color</button>' +
      '        <button type="button" data-bg="gradient">Gradiente</button>' +
      '        <button type="button" data-bg="image">Im\u00E1genes</button>' +
      '      </div>' +
      '      <div id="bg-solid" class="bg-pane">' +
      '        <label class="color-field"><input type="color" id="bg-color"><span>Color de fondo</span></label>' +
      '      </div>' +
      '      <div id="bg-gradient" class="bg-pane">' +
      '        <div class="grad-presets" id="grad-presets">' +
      presetButtons +
      '        </div>' +
      '        <label class="color-field"><input type="color" id="grad-c1"><span>Color 1</span></label>' +
      '        <label class="color-field"><input type="color" id="grad-c2"><span>Color 2</span></label>' +
      '        <label class="color-field"><input type="color" id="grad-c3"><span>Color 3</span></label>' +
      '        <label class="check-field"><input type="checkbox" id="grad-third"><span>Usar 3er color</span></label>' +
      '        <label class="range-field"><span>\u00C1ngulo <b id="grad-angle-val">135\u00B0</b></span>' +
      '          <input type="range" id="grad-angle" min="0" max="360" step="5"></label>' +
      '      </div>' +
      '      <div id="bg-image" class="bg-pane">' +
      '        <div class="bg-grid" id="bg-grid">' +
      bgButtons +
      '        </div>' +
      '        <div class="bg-name" id="bg-name"></div>' +
      '      </div>' +
      '    </div>' +
      '    <div id="panel-zoom" class="panel-page hidden">' +
      '      <div class="hint-box">Haz clic sobre la ventana en la vista previa del video para colocar un zoom en ese punto y momento. Arrastra el c\u00EDrculo para moverlo y ajusta aqu\u00ED su tiempo, duraci\u00F3n, intensidad y direcci\u00F3n (o hazlo desde la l\u00EDnea de tiempo).</div>' +
      '      <div class="zoom-list" id="zoom-list"></div>' +
      '      <div class="zoom-empty" id="zoom-empty">Sin puntos de zoom. El video solo har\u00E1 scroll.</div>' +
      '    </div>' +
      '    <div id="panel-filtros" class="panel-page hidden">' +
      '      <div class="studio-label">Estilo</div>' +
      '      <div class="filter-presets" id="filter-presets">' +
      filterButtons +
      '      </div>' +
      '      <div class="studio-label" style="margin-top:16px">Ajustes</div>' +
      filterRanges +
      '      <button type="button" id="filter-reset" class="filter-reset">Restablecer filtros</button>' +
      '      <div class="hint-box">Los filtros se aplican a toda la escena (fondo y ventana) y se ven en la vista previa y en el video exportado.</div>' +
      '    </div>' +
      '  </aside>' +
      '  <section id="studio-stage">' +
      '    <div id="studio-scroll">' +
      '      <div id="studio-fit"><div id="studio-scaler"></div></div>' +
      '    </div>' +
      '    <div id="video-editor" class="hidden">' +
      '      <div id="ve-empty">' +
      '        <div class="ve-empty-icon">\uD83C\uDFAC</div>' +
      '        <h3>Genera el video para editarlo</h3>' +
      '        <p>Elige la escena y pulsa <b>Generar video</b>. Despu\u00E9s podr\u00E1s reproducirlo, recortarlo, mover y redimensionar los zooms en la l\u00EDnea de tiempo, cambiar la duraci\u00F3n y aplicar filtros.</p>' +
      '      </div>' +
      '      <div id="ve-wrap" class="hidden">' +
      '        <div id="ve-canvas-box"><canvas id="video-preview"></canvas><div id="ve-zoom-layer" class="zoom-layer ve-zoom-layer"></div></div>' +
      '      </div>' +
      '    </div>' +
      '    <div id="timeline" class="hidden">' +
      '      <div class="tl-toolbar">' +
      '        <button type="button" id="tl-play" title="Reproducir / pausar">\u25B6</button>' +
      '        <span id="tl-time">0:00.0 / 0:05.0</span>' +
      '        <span class="tl-sep"></span>' +
      '        <label class="tl-field" title="Duraci\u00F3n total del video">Duraci\u00F3n <input type="number" id="tl-duration" min="2" max="60" step="1"> s</label>' +
      '        <span class="tl-sep"></span>' +
      '        <span id="tl-trim-info" class="tl-trim-info">Recorte: completo</span>' +
      '        <button type="button" id="tl-trim-reset" class="tl-trim-reset hidden" title="Quitar recorte">Quitar recorte</button>' +
      '        <span class="tl-grow"></span>' +
      '        <span id="timeline-text" class="tl-hint"></span>' +
      '      </div>' +
      '      <div id="timeline-track">' +
      '        <div class="tl-ruler" id="tl-ruler"></div>' +
      '        <div class="tl-dim tl-dim-left" id="tl-dim-left"></div>' +
      '        <div class="tl-dim tl-dim-right" id="tl-dim-right"></div>' +
      '        <div id="timeline-cards"></div>' +
      '        <div class="tl-trim tl-trim-start" id="tl-trim-start" title="Arrastra para recortar el inicio"><span></span></div>' +
      '        <div class="tl-trim tl-trim-end" id="tl-trim-end" title="Arrastra para recortar el final"><span></span></div>' +
      '        <div class="tl-playhead" id="tl-playhead"></div>' +
      '      </div>' +
      '    </div>' +
      '    <div id="studio-footer">' +
      '      <span id="studio-info"></span>' +
      '      <button type="button" id="studio-cancel">Cerrar</button>' +
      '      <button type="button" id="studio-save">Guardar PNG</button>' +
      '    </div>' +
      '  </section>' +
      '</div>' +
      '<div id="capture-view" class="hidden">' +
      '  <div id="capture-stage"></div>' +
      '  <div id="capture-pill"><div id="record-row"><span id="capture-text"></span><button type="button" id="capture-close" class="hidden">Volver</button></div><div id="record-track" class="hidden"><div id="record-fill"></div></div></div>' +
      '</div>';

    ui = {
      studio: document.getElementById('studio'),
      rail: document.getElementById('studio-rail'),
      panelTitle: document.getElementById('panel-title'),
      panelSub: document.getElementById('panel-sub'),
      panelBadge: document.getElementById('panel-badge'),
      panelEscena: document.getElementById('panel-escena'),
      panelColores: document.getElementById('panel-colores'),
      panelZoom: document.getElementById('panel-zoom'),
      panelFiltros: document.getElementById('panel-filtros'),
      railFiltros: document.getElementById('rail-filtros'),
      filterPresets: document.getElementById('filter-presets'),
      filterReset: document.getElementById('filter-reset'),
      videoEditor: document.getElementById('video-editor'),
      veEmpty: document.getElementById('ve-empty'),
      veWrap: document.getElementById('ve-wrap'),
      veCanvasBox: document.getElementById('ve-canvas-box'),
      videoCanvas: document.getElementById('video-preview'),
      veZoomLayer: document.getElementById('ve-zoom-layer'),
      tlPlay: document.getElementById('tl-play'),
      tlTime: document.getElementById('tl-time'),
      tlDuration: document.getElementById('tl-duration'),
      tlTrimInfo: document.getElementById('tl-trim-info'),
      tlTrimReset: document.getElementById('tl-trim-reset'),
      tlRuler: document.getElementById('tl-ruler'),
      tlDimLeft: document.getElementById('tl-dim-left'),
      tlDimRight: document.getElementById('tl-dim-right'),
      tlTrimStart: document.getElementById('tl-trim-start'),
      tlTrimEnd: document.getElementById('tl-trim-end'),
      tlPlayhead: document.getElementById('tl-playhead'),
      timelineTrack: document.getElementById('timeline-track'),
      timeline: document.getElementById('timeline'),
      timelineCards: document.getElementById('timeline-cards'),
      timelineText: document.getElementById('timeline-text'),
      kindTabs: document.getElementById('kind-tabs'),
      imageSections: document.getElementById('image-sections'),
      videoSections: document.getElementById('video-sections'),
      aspectTabs: document.getElementById('aspect-tabs'),
      vidQuality: document.getElementById('vid-quality'),
      vidFps: document.getElementById('vid-fps'),
      vidFormat: document.getElementById('vid-format'),
      vidDuration: document.getElementById('vid-duration'),
      vidDurationVal: document.getElementById('vid-duration-val'),
      zoomList: document.getElementById('zoom-list'),
      zoomEmpty: document.getElementById('zoom-empty'),
      recordTrack: document.getElementById('record-track'),
      recordFill: document.getElementById('record-fill'),
      modeTabs: document.getElementById('mode-tabs'),
      bgTabs: document.getElementById('bg-tabs'),
      bgSolid: document.getElementById('bg-solid'),
      bgGradient: document.getElementById('bg-gradient'),
      bgImage: document.getElementById('bg-image'),
      bgColor: document.getElementById('bg-color'),
      gradC1: document.getElementById('grad-c1'),
      gradC2: document.getElementById('grad-c2'),
      gradC3: document.getElementById('grad-c3'),
      gradThird: document.getElementById('grad-third'),
      gradAngle: document.getElementById('grad-angle'),
      gradAngleVal: document.getElementById('grad-angle-val'),
      gradPresets: document.getElementById('grad-presets'),
      bgGrid: document.getElementById('bg-grid'),
      bgName: document.getElementById('bg-name'),
      studioScroll: document.getElementById('studio-scroll'),
      studioFit: document.getElementById('studio-fit'),
      studioScaler: document.getElementById('studio-scaler'),
      studioInfo: document.getElementById('studio-info'),
      studioSave: document.getElementById('studio-save'),
      studioCancel: document.getElementById('studio-cancel'),
      captureView: document.getElementById('capture-view'),
      captureStage: document.getElementById('capture-stage'),
      capturePill: document.getElementById('capture-pill'),
      captureText: document.getElementById('capture-text'),
      captureClose: document.getElementById('capture-close')
    };
    ui.filterInputs = {};
    FILTER_DEFS.forEach((d) => {
      ui.filterInputs[d.id] = {
        input: document.getElementById('flt-' + d.id),
        val: document.getElementById('flt-' + d.id + '-val'),
        def: d
      };
    });

    // Left rail: panel pages
    ui.rail.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-rail]');
      if (!btn) return;
      studioTab = btn.getAttribute('data-rail');
      refreshControls();
    });

    // Mode tabs
    ui.modeTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-mode]');
      if (!btn) return;
      state.settings.mode = btn.getAttribute('data-mode');
      if (state.settings.mode !== 'crop') state.crop = null;
      persist();
      refreshControls();
      rebuildPreview();
    });

    // Background type tabs
    ui.bgTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-bg]');
      if (!btn) return;
      state.settings.bgType = btn.getAttribute('data-bg');
      if (state.settings.bgType === 'image' && !state.settings.imageId && backgrounds.length) {
        state.settings.imageId = backgrounds[0].id;
      }
      persist();
      refreshControls();
      refreshVideoStage();
    });

    ui.bgColor.addEventListener('input', () => {
      state.settings.color = ui.bgColor.value;
      persist();
      refreshVideoStage();
    });

    [ui.gradC1, ui.gradC2, ui.gradC3].forEach((input, idx) => {
      input.addEventListener('input', () => {
        if (!Array.isArray(state.settings.colors)) state.settings.colors = DEFAULT_SETTINGS.colors.slice();
        state.settings.colors[idx] = input.value;
        persist();
        refreshVideoStage();
      });
    });

    ui.gradThird.addEventListener('change', () => {
      state.settings.useThird = ui.gradThird.checked;
      persist();
      refreshVideoStage();
    });

    ui.gradAngle.addEventListener('input', () => {
      state.settings.angle = Number(ui.gradAngle.value);
      ui.gradAngleVal.textContent = state.settings.angle + '\u00B0';
      persist();
      refreshVideoStage();
    });

    ui.gradPresets.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-preset]');
      if (!btn) return;
      const preset = GRADIENT_PRESETS[Number(btn.getAttribute('data-preset'))];
      if (!preset) return;
      state.settings.colors = preset.colors.slice();
      state.settings.angle = preset.angle;
      state.settings.useThird = true;
      persist();
      refreshControls();
      refreshVideoStage();
    });

    ui.bgGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-bg-id]');
      if (!btn) return;
      state.settings.imageId = btn.getAttribute('data-bg-id');
      state.settings.bgType = 'image';
      persist();
      refreshControls();
      refreshVideoStage();
    });

    // Kind switch: image / video
    ui.kindTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-kind]');
      if (!btn) return;
      state.settings.kind = btn.getAttribute('data-kind');
      if (state.settings.kind !== 'video') stopPlayback();
      persist();
      refreshControls();
      rebuildPreview();
    });

    // Video options
    ui.aspectTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-aspect]');
      if (!btn) return;
      state.settings.aspect = btn.getAttribute('data-aspect');
      persist();
      refreshControls();
      refreshVideoStage();
    });

    ui.vidQuality.addEventListener('change', () => {
      state.settings.quality = Number(ui.vidQuality.value);
      persist();
      refreshVideoStage();
    });

    ui.vidFps.addEventListener('change', () => {
      state.settings.fps = Number(ui.vidFps.value);
      persist();
      liveVideoUpdate();
      updateStudioInfo();
    });

    ui.vidFormat.addEventListener('change', () => {
      state.settings.videoFormat = ui.vidFormat.value;
      persist();
      updateStudioInfo();
    });

    ui.vidDuration.addEventListener('input', () => {
      setTotalDuration(Number(ui.vidDuration.value), false);
    });

    // Filters panel
    ui.filterPresets.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-filter]');
      if (!btn) return;
      applyFilterPreset(btn.getAttribute('data-filter'));
    });

    Object.keys(ui.filterInputs).forEach((id) => {
      const entry = ui.filterInputs[id];
      entry.input.addEventListener('input', () => {
        const f = currentFilters();
        f[id] = Number(entry.input.value);
        f.preset = 'custom';
        state.settings.filters = f;
        entry.val.textContent = f[id] + entry.def.unit;
        persist();
        syncFilterButtons();
        liveVideoUpdate();
        updateStudioInfo();
      });
    });

    ui.filterReset.addEventListener('click', () => {
      applyFilterPreset('original');
    });

    // Timeline controls
    ui.tlPlay.addEventListener('click', togglePlayback);
    ui.tlDuration.addEventListener('change', () => {
      const v = Number(ui.tlDuration.value);
      setTotalDuration(isFinite(v) ? v : state.settings.duration, true);
    });
    ui.tlTrimReset.addEventListener('click', () => {
      state.settings.trim = { start: 0, end: null };
      persist();
      liveVideoUpdate();
      refreshControls();
      updateStudioInfo();
    });
    ui.timelineTrack.addEventListener('pointerdown', onTimelinePointerDown);

    ui.veZoomLayer.addEventListener('click', onVideoZoomLayerClick);
    ui.studioSave.addEventListener('click', onPrimaryAction);
    ui.studioCancel.addEventListener('click', closeStudio);
    ui.captureClose.addEventListener('click', () => {
      if (currentRecorder && currentRecorder.state !== 'inactive' && capturing) {
        recordingCanceled = true;
        ui.captureClose.classList.add('hidden');
        ui.captureText.textContent = 'Cancelando\u2026';
        return;
      }
      backToStudio();
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (overlay.classList.contains('hidden')) return;
      if (ui.captureView && !ui.captureView.classList.contains('hidden')) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state.settings.kind === 'video') {
          fitVideoCanvas();
          drawNow();
          syncTimelineVisuals();
        } else {
          rebuildPreview();
        }
      }, 120);
    });
  }

  function detectVideoFormats() {
    videoFormats = [];
    const supported = (mime) => {
      try {
        return !!(window.MediaRecorder && window.MediaRecorder.isTypeSupported(mime));
      } catch (_) {
        return false;
      }
    };
    if (supported('video/mp4;codecs=avc1.42E01E')) {
      videoFormats.push({ id: 'mp4', label: 'MP4 (H.264)', mime: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' });
    } else if (supported('video/mp4')) {
      videoFormats.push({ id: 'mp4', label: 'MP4', mime: 'video/mp4', ext: 'mp4' });
    }
    if (supported('video/webm;codecs=vp9')) {
      videoFormats.push({ id: 'webm', label: 'WebM (VP9)', mime: 'video/webm;codecs=vp9', ext: 'webm' });
    } else if (supported('video/webm;codecs=vp8')) {
      videoFormats.push({ id: 'webm', label: 'WebM (VP8)', mime: 'video/webm;codecs=vp8', ext: 'webm' });
    } else if (supported('video/webm')) {
      videoFormats.push({ id: 'webm', label: 'WebM', mime: 'video/webm', ext: 'webm' });
    }
    ui.vidFormat.innerHTML = '';
    videoFormats.forEach((f) => {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.label;
      ui.vidFormat.appendChild(opt);
    });
    if (!videoFormats.some((f) => f.id === state.settings.videoFormat)) {
      state.settings.videoFormat = videoFormats.length ? videoFormats[0].id : '';
    }
    if (state.settings.videoFormat) ui.vidFormat.value = state.settings.videoFormat;
  }

  function currentFormat() {
    return videoFormats.find((f) => f.id === state.settings.videoFormat) || null;
  }

  function videoDims() {
    const s = state.settings;
    const parts = String(s.aspect || '9:16').split(':').map(Number);
    const aw = parts[0] || 9;
    const ah = parts[1] || 16;
    const short = Number(s.quality) || 1080;
    let w, h;
    if (aw <= ah) {
      w = short;
      h = Math.round((short * ah) / aw);
    } else {
      h = short;
      w = Math.round((short * aw) / ah);
    }
    w -= w % 2;
    h -= h % 2;
    return { w, h };
  }

  function onPrimaryAction() {
    if (state.settings.kind === 'video') {
      if (ve.ready) startVideo();
      else generateVideoPreview();
    } else {
      captureImage();
    }
  }

  function refreshControls() {
    const s = state.settings;
    const isVideo = s.kind === 'video';

    if (!isVideo && studioTab === 'filtros') studioTab = 'escena';
    if (ui.railFiltros) ui.railFiltros.classList.toggle('hidden', !isVideo);

    ui.rail.querySelectorAll('button[data-rail]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-rail') === studioTab);
    });
    ui.panelEscena.classList.toggle('hidden', studioTab !== 'escena');
    ui.panelColores.classList.toggle('hidden', studioTab !== 'colores');
    ui.panelZoom.classList.toggle('hidden', studioTab !== 'zoom');
    ui.panelFiltros.classList.toggle('hidden', studioTab !== 'filtros');
    if (studioTab === 'escena') {
      ui.panelTitle.textContent = 'Escena';
      ui.panelSub.textContent = 'Elige el tipo de escena y su formato.';
    } else if (studioTab === 'colores') {
      ui.panelTitle.textContent = 'Colores';
      ui.panelSub.textContent = 'Fondo s\u00F3lido, gradiente o una de las 14 im\u00E1genes.';
    } else if (studioTab === 'zoom') {
      ui.panelTitle.textContent = 'Zoom';
      ui.panelSub.textContent = 'Puntos de zoom: acercar o alejar con suavidad.';
    } else {
      ui.panelTitle.textContent = 'Filtros';
      ui.panelSub.textContent = 'Estilos y ajustes de color para el video.';
    }
    ui.panelBadge.textContent = isVideo ? 'Video' : 'Imagen';

    ui.kindTabs.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-kind') === s.kind);
    });
    ui.imageSections.classList.toggle('hidden', isVideo);
    ui.videoSections.classList.toggle('hidden', !isVideo);
    ui.studioSave.textContent = isVideo ? (ve.ready ? 'Exportar video' : 'Generar video') : 'Guardar PNG';

    ui.aspectTabs.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-aspect') === s.aspect);
    });
    ui.vidQuality.value = String(s.quality);
    ui.vidFps.value = String(s.fps);
    ui.vidDuration.value = String(s.duration);
    ui.vidDurationVal.textContent = s.duration + ' s';
    if (ui.vidFormat.options.length) {
      ui.vidFormat.value = s.videoFormat;
    }

    ui.modeTabs.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-mode') === s.mode);
    });
    ui.bgTabs.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-bg') === s.bgType);
    });

    ui.bgSolid.classList.toggle('hidden', s.bgType !== 'solid');
    ui.bgGradient.classList.toggle('hidden', s.bgType !== 'gradient');
    ui.bgImage.classList.toggle('hidden', s.bgType !== 'image');

    ui.bgColor.value = normalizeHex(s.color, DEFAULT_SETTINGS.color);
    const colors = Array.isArray(s.colors) ? s.colors : DEFAULT_SETTINGS.colors;
    ui.gradC1.value = normalizeHex(colors[0], DEFAULT_SETTINGS.colors[0]);
    ui.gradC2.value = normalizeHex(colors[1], DEFAULT_SETTINGS.colors[1]);
    ui.gradC3.value = normalizeHex(colors[2], DEFAULT_SETTINGS.colors[2]);
    ui.gradThird.checked = !!s.useThird;
    ui.gradAngle.value = Number(s.angle);
    ui.gradAngleVal.textContent = Number(s.angle) + '\u00B0';

    ui.bgGrid.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('selected', b.getAttribute('data-bg-id') === s.imageId);
    });
    const selected = backgrounds.find((b) => b.id === s.imageId);
    ui.bgName.textContent = selected ? 'Fondo: ' + selected.name : '';

    syncFilterControls();
    renderZoomList();
    renderTimeline();
    if (isVideo && ve.ready && ui.videoEditor && !ui.videoEditor.classList.contains('hidden')) {
      buildZoomOverlay();
      fitVideoCanvas();
      drawNow();
      syncTimelineVisuals();
    }
    updateStudioInfo();
  }

  function syncFilterControls() {
    const f = currentFilters();
    syncFilterButtons();
    FILTER_DEFS.forEach((d) => {
      const entry = ui.filterInputs[d.id];
      if (!entry) return;
      entry.input.value = String(f[d.id]);
      entry.val.textContent = f[d.id] + d.unit;
    });
  }

  function syncFilterButtons() {
    const preset = currentFilters().preset;
    ui.filterPresets.querySelectorAll('button[data-filter]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-filter') === preset);
    });
  }

  function applyFilterPreset(id) {
    const preset = FILTER_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    state.settings.filters = Object.assign({ preset: preset.id }, preset.v);
    persist();
    syncFilterControls();
    liveVideoUpdate();
    updateStudioInfo();
  }

  function normalizeHex(value, fallback) {
    return /^#[0-9a-fA-F]{6}$/.test(value || '') ? value : fallback;
  }

  function ensurePointTiming(i) {
    const p = state.settings.zoomPoints[i];
    if (!p) return null;
    const eff = ve.plan && ve.plan.points[i];
    if (p.start == null || p.dur == null) {
      p.start = eff ? roundTo(eff.start, 0.1) : 0;
      p.dur = eff ? roundTo(eff.dur, 0.1) : 2.4;
    }
    return p;
  }

  function renderZoomList() {
    const list = ui.zoomList;
    if (!list) return;
    const pts = state.settings.zoomPoints || [];
    if (selectedZoom >= pts.length) selectedZoom = pts.length - 1;
    list.innerHTML = '';
    ui.zoomEmpty.classList.toggle('hidden', pts.length > 0);
    const duration = ve.plan ? ve.plan.duration : Math.max(2, Number(state.settings.duration) || 12);
    pts.forEach((p, i) => {
      const dir = p.dir === 'out' ? 'out' : 'in';
      const eff = ve.plan && ve.plan.points[i];
      const item = el('div', 'zoom-item' + (selectedZoom === i ? ' selected' : ''));
      const head = el('div', 'zoom-item-head');
      head.appendChild(el('span', 'zoom-dot', String(i + 1)));
      head.appendChild(el('span', 'zoom-name', 'Zoom ' + (i + 1)));
      const dirs = el('div', 'zoom-dir-group');
      [
        { id: 'in', label: 'Acercar' },
        { id: 'out', label: 'Alejar' }
      ].forEach((d) => {
        const b = el('button', 'zoom-dir' + (dir === d.id ? ' active' : ''), d.label);
        b.type = 'button';
        b.title = d.id === 'in' ? 'Acerca la c\u00E1mara en este punto' : 'Se acerca y luego se aleja con calma';
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          p.dir = d.id;
          persist();
          liveVideoUpdate();
          refreshControls();
        });
        dirs.appendChild(b);
      });
      head.appendChild(dirs);
      const del = el('button', 'zoom-del', '\u00D7');
      del.type = 'button';
      del.title = 'Quitar punto de zoom';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        state.settings.zoomPoints.splice(i, 1);
        if (selectedZoom >= state.settings.zoomPoints.length) {
          selectedZoom = state.settings.zoomPoints.length - 1;
        }
        persist();
        liveVideoUpdate();
        refreshControls();
      });
      head.appendChild(del);
      item.appendChild(head);

      // Intensity
      const body = el('div', 'zoom-item-body');
      body.appendChild(el('span', 'zoom-label', 'Intensidad'));
      const range = document.createElement('input');
      range.type = 'range';
      range.min = '1.2';
      range.max = '2.6';
      range.step = '0.1';
      range.value = String(p.zoom);
      range.title = 'Intensidad del zoom';
      const val = el('span', 'zoom-val', Number(p.zoom).toFixed(1) + '\u00D7');
      range.addEventListener('input', () => {
        p.zoom = Math.round(Number(range.value) * 10) / 10;
        val.textContent = p.zoom.toFixed(1) + '\u00D7';
        selectedZoom = i;
        persist();
        liveVideoUpdate();
        updateStudioInfo();
      });
      body.appendChild(range);
      body.appendChild(val);
      item.appendChild(body);

      if (ve.ready && eff) {
        // Time (when the zoom happens)
        const start0 = eff.start;
        const dur0 = eff.dur;
        const rowT = el('div', 'zoom-item-body');
        rowT.appendChild(el('span', 'zoom-label', 'Tiempo'));
        const rT = document.createElement('input');
        rT.type = 'range';
        rT.min = '0';
        rT.max = String(duration);
        rT.step = '0.1';
        rT.value = String(start0);
        rT.title = 'Momento en que empieza el zoom';
        const vT = el('span', 'zoom-val', start0.toFixed(1) + ' s');
        rT.addEventListener('input', () => {
          const q = ensurePointTiming(i);
          if (!q) return;
          q.dur = clampNum(q.dur, 0.6, duration);
          q.start = roundTo(clampNum(Number(rT.value), 0, Math.max(0, duration - q.dur)), 0.1);
          vT.textContent = q.start.toFixed(1) + ' s';
          selectedZoom = i;
          persist();
          liveVideoUpdate();
        });
        rowT.appendChild(rT);
        rowT.appendChild(vT);
        item.appendChild(rowT);

        // Duration (how long the zoom envelope lasts)
        const rowD = el('div', 'zoom-item-body');
        rowD.appendChild(el('span', 'zoom-label', 'Duraci\u00F3n'));
        const rD = document.createElement('input');
        rD.type = 'range';
        rD.min = '0.6';
        rD.max = String(Math.max(0.6, Math.min(8, duration)));
        rD.step = '0.1';
        rD.value = String(Math.min(dur0, Math.max(0.6, Math.min(8, duration))));
        rD.title = 'Cu\u00E1nto dura el zoom (entrada + mantenimiento + salida)';
        const vD = el('span', 'zoom-val', dur0.toFixed(1) + ' s');
        rD.addEventListener('input', () => {
          const q = ensurePointTiming(i);
          if (!q) return;
          q.start = clampNum(q.start, 0, Math.max(0, duration - 0.6));
          q.dur = roundTo(clampNum(Number(rD.value), 0.6, Math.max(0.6, duration - q.start)), 0.1);
          vD.textContent = q.dur.toFixed(1) + ' s';
          selectedZoom = i;
          persist();
          liveVideoUpdate();
        });
        rowD.appendChild(rD);
        rowD.appendChild(vD);
        item.appendChild(rowD);
      }

      item.addEventListener('click', () => {
        if (selectedZoom === i) return;
        selectedZoom = i;
        persist();
        refreshControls();
        buildZoomOverlay();
        drawNow();
        updateStudioInfo();
      });
      list.appendChild(item);
    });
  }

  function fmtTime(sec) {
    const v = Math.max(0, Number(sec) || 0);
    const m = Math.floor(v / 60);
    const r = v - m * 60;
    return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
  }

  function trimRange() {
    const s = state.settings;
    const duration = Math.max(2, Number(s.duration) || 12);
    let start = s.trim && s.trim.start != null ? Number(s.trim.start) : 0;
    let end = s.trim && s.trim.end != null ? Number(s.trim.end) : duration;
    if (!isFinite(start)) start = 0;
    if (!isFinite(end)) end = duration;
    start = clampNum(start, 0, duration);
    end = clampNum(end, 0, duration);
    const minLen = Math.min(1, duration);
    if (end - start < minLen) {
      if (end >= duration - 0.001) start = Math.max(0, duration - minLen);
      end = Math.min(duration, start + minLen);
    }
    return { start, end, duration };
  }

  function clampTrimState() {
    const r = trimRange();
    if (!state.settings.trim) state.settings.trim = { start: 0, end: null };
    state.settings.trim.start = Math.round(r.start * 10) / 10;
    state.settings.trim.end = Math.round(r.end * 10) / 10;
    const pts = state.settings.zoomPoints || [];
    pts.forEach((p) => {
      if (p.start != null) {
        p.dur = clampNum(Number(p.dur) || 2.4, 0.6, r.duration);
        p.start = roundTo(clampNum(Number(p.start), 0, Math.max(0, r.duration - p.dur)), 0.1);
      }
    });
  }

  function setTotalDuration(value, fromTimeline) {
    const old = Math.max(2, Number(state.settings.duration) || 12);
    const duration = Math.round(clampNum(Number(value) || old, 2, 60));
    if (duration === old) {
      if (fromTimeline) {
        ui.tlDuration.value = String(duration);
        syncTimelineVisuals();
      }
      return;
    }
    const wasFull = !state.settings.trim || state.settings.trim.start <= 0.05 && (state.settings.trim.end == null || state.settings.trim.end >= old - 0.05);
    state.settings.duration = duration;
    if (wasFull) {
      state.settings.trim = { start: 0, end: null };
    } else {
      const tr = state.settings.trim;
      tr.start = clampNum(Number(tr.start) || 0, 0, duration - 1);
      tr.end = clampNum(tr.end != null ? Number(tr.end) : duration, tr.start + 1, duration);
    }
    clampTrimState();
    const tr2 = trimRange();
    if (tr2.start <= 0.001 && tr2.end >= duration - 0.001) {
      state.settings.trim = { start: 0, end: null };
    } else {
      state.settings.trim.end = tr2.end;
    }
    if (ve.plan) {
      ve.t = clampNum(ve.t, 0, duration);
      if (ve.playing) stopPlayback();
    }
    persist();
    if (!fromTimeline) {
      ui.vidDuration.value = String(duration);
      ui.vidDurationVal.textContent = duration + ' s';
    }
    liveVideoUpdate();
    refreshControls();
    updateStudioInfo();
  }

  function renderTimeline() {
    if (!ui.timeline) return;
    const s = state.settings;
    const isVideo = s.kind === 'video';
    const show = isVideo && ve.ready;
    ui.timeline.classList.toggle('hidden', !show);
    if (!show) return;
    const plan = ve.plan;
    const duration = plan ? plan.duration : Math.max(2, Number(s.duration) || 12);
    const pts = plan ? plan.points : [];
    ui.tlDuration.value = String(Math.round(duration));
    ui.tlPlay.textContent = ve.playing ? '\u23F8' : '\u25B6';
    ui.tlPlay.classList.toggle('playing', ve.playing);

    // ruler ticks
    ui.tlRuler.innerHTML = '';
    const step = duration <= 10 ? 1 : duration <= 24 ? 2 : 5;
    for (let sec = 0; sec <= duration + 0.001; sec += step) {
      const tick = el('span', 'tl-tick');
      tick.style.left = (sec / duration) * 100 + '%';
      tick.appendChild(el('i', '', String(sec)));
      ui.tlRuler.appendChild(tick);
    }

    const cards = ui.timelineCards;
    cards.innerHTML = '';
    if (!pts.length) {
      cards.appendChild(el('div', 'tl-empty', 'Haz clic sobre la ventana en la vista previa para a\u00F1adir un zoom en ese momento'));
    }
    pts.forEach((p, i) => {
      const dir = p.dir === 'out' ? 'out' : 'in';
      const clip = el('div', 'tl-clip' + (selectedZoom === i ? ' selected' : '') + (dir === 'out' ? ' out' : ''));
      clip.setAttribute('data-idx', String(i));
      clip.style.left = (p.start / duration) * 100 + '%';
      clip.style.width = Math.max(0.001, p.dur / duration) * 100 + '%';
      const hL = el('span', 'tl-clip-handle left');
      hL.title = 'Arrastra para cambiar la duraci\u00F3n';
      const hR = el('span', 'tl-clip-handle right');
      hR.title = 'Arrastra para cambiar la duraci\u00F3n';
      clip.appendChild(hL);
      clip.appendChild(el('span', 'tl-clip-num', String(i + 1)));
      clip.appendChild(el('span', 'tl-clip-label', Number(p.zoom).toFixed(1) + '\u00D7'));
      clip.appendChild(hR);
      clip.title =
        'Zoom ' + (i + 1) + ' \u00B7 ' + (dir === 'out' ? 'Alejar' : 'Acercar') + ' \u00B7 ' + p.dur.toFixed(1) + ' s\nArrastra para moverlo en el tiempo; los bordes cambian su duraci\u00F3n.';
      cards.appendChild(clip);
    });
    ui.timelineText.textContent = pts.length ? pts.length + (pts.length === 1 ? ' zoom' : ' zooms') : 'Sin zooms';
    syncTimelineVisuals();
  }

  function syncTimelineVisuals() {
    if (!ui.timeline || ui.timeline.classList.contains('hidden')) return;
    const plan = ve.plan;
    if (!plan) return;
    const duration = plan.duration;
    const trim = plan.trim;
    const pct = (v) => Math.min(100, Math.max(0, (v / duration) * 100)) + '%';
    ui.tlDimLeft.style.width = pct(trim.start);
    ui.tlDimRight.style.width = pct(duration - trim.end);
    ui.tlTrimStart.style.left = pct(trim.start);
    ui.tlTrimEnd.style.left = pct(trim.end);
    ui.tlPlayhead.style.left = pct(ve.t);
    const trimmed = trim.end - trim.start < duration - 0.05;
    ui.tlTrimInfo.textContent = trimmed
      ? 'Recorte: ' + trim.start.toFixed(1) + ' s \u2013 ' + trim.end.toFixed(1) + ' s (' + (trim.end - trim.start).toFixed(1) + ' s)'
      : 'Recorte: completo (' + duration.toFixed(1) + ' s)';
    ui.tlTrimReset.classList.toggle('hidden', !trimmed);
    ui.tlTime.textContent = fmtTime(ve.t) + ' / ' + fmtTime(duration);
    ui.tlDuration.value = String(Math.round(duration));
    ui.tlPlay.textContent = ve.playing ? '\u23F8' : '\u25B6';
    ui.tlPlay.classList.toggle('playing', ve.playing);
    ui.timelineCards.querySelectorAll('.tl-clip').forEach((clip) => {
      const i = Number(clip.getAttribute('data-idx'));
      const p = plan.points[i];
      if (!p) return;
      clip.style.left = pct(p.start);
      clip.style.width = pct(Math.max(0.05, p.dur));
      const lab = clip.querySelector('.tl-clip-label');
      if (lab) lab.textContent = Number(p.zoom).toFixed(1) + '\u00D7';
      clip.classList.toggle('selected', selectedZoom === i);
    });
    positionZoomOverlay();
  }

  function setClipSelectionDom(idx) {
    ui.timelineCards.querySelectorAll('.tl-clip').forEach((c) => {
      c.classList.toggle('selected', Number(c.getAttribute('data-idx')) === idx);
    });
    ui.zoomList.querySelectorAll('.zoom-item').forEach((it, ii) => it.classList.toggle('selected', ii === idx));
    ui.veZoomLayer.querySelectorAll('.zoom-marker').forEach((m) => {
      m.classList.toggle('selected', Number(m.getAttribute('data-idx')) === idx);
    });
  }

  function onTimelinePointerDown(e) {
    if (e.button !== 0 || !ve.ready || !ve.plan) return;
    const plan = ve.plan;
    const rect = ui.timelineTrack.getBoundingClientRect();
    if (!rect.width) return;
    const xToTime = (clientX) => clampNum((clientX - rect.left) / rect.width, 0, 1) * plan.duration;
    const clipEl = e.target.closest ? e.target.closest('.tl-clip') : null;
    const tStartEl = e.target.closest ? e.target.closest('#tl-trim-start') : null;
    const tEndEl = e.target.closest ? e.target.closest('#tl-trim-end') : null;

    e.preventDefault();
    stopPlayback();

    if (clipEl) {
      const idx = Number(clipEl.getAttribute('data-idx'));
      const raw = state.settings.zoomPoints[idx];
      const eff = plan.points[idx];
      if (!raw || !eff) return;
      selectedZoom = idx;
      setClipSelectionDom(idx);
      const isLeft = !!e.target.closest('.tl-clip-handle.left');
      const isRight = !!e.target.closest('.tl-clip-handle.right');
      const mode = isLeft ? 'resize-l' : isRight ? 'resize-r' : 'move';
      const startX = e.clientX;
      const start0 = eff.start;
      const dur0 = eff.dur;
      let moved = false;
      const onMove = (ev) => {
        const dt = ((ev.clientX - startX) / rect.width) * plan.duration;
        if (Math.abs(ev.clientX - startX) > 2) moved = true;
        raw.start = roundTo(start0, 0.1);
        raw.dur = roundTo(dur0, 0.1);
        if (mode === 'move') {
          raw.start = roundTo(clampNum(start0 + dt, 0, Math.max(0, plan.duration - raw.dur)), 0.1);
        } else if (mode === 'resize-r') {
          raw.dur = roundTo(clampNum(dur0 + dt, 0.6, Math.max(0.6, plan.duration - raw.start)), 0.1);
        } else {
          const minStart = Math.max(0, start0 + dur0 - Math.min(8, plan.duration));
          const ns = roundTo(clampNum(start0 + dt, minStart, start0 + dur0 - 0.6), 0.1);
          raw.dur = roundTo(clampNum(dur0 + (start0 - ns), 0.6, Math.min(8, plan.duration)), 0.1);
          raw.start = roundTo(clampNum(ns, 0, Math.max(0, plan.duration - raw.dur)), 0.1);
        }
        liveVideoUpdate();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        persist();
        if (moved) {
          liveVideoUpdate();
          refreshControls();
        } else {
          updateStudioInfo();
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      return;
    }

    if (tStartEl || tEndEl) {
      const tr = plan.trim;
      const base = { start: tr.start, end: tr.end };
      const onMove = (ev) => {
        const t = roundTo(xToTime(ev.clientX), 0.1);
        if (tStartEl) {
          const end = base.end;
          state.settings.trim = { start: clampNum(t, 0, end - 1), end };
        } else {
          const start = base.start;
          state.settings.trim = { start, end: clampNum(t, start + 1, plan.duration) };
        }
        liveVideoUpdate();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        clampTrimState();
        persist();
        liveVideoUpdate();
        refreshControls();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      return;
    }

    // Scrub on the track
    const scrub = (ev) => {
      ve.t = clampNum(xToTime(ev.clientX), 0, plan.duration);
      drawNow();
      syncTimelineVisuals();
    };
    scrub(e);
    const onMove = (ev) => scrub(ev);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      updateStudioInfo();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function updateStudioInfo() {
    const s = state.settings;
    let text = '';
    let disabled = false;
    if (s.kind === 'video') {
      const d = videoDims();
      const count = (s.zoomPoints || []).length;
      const tr = trimRange();
      const trimmed = tr.end - tr.start < tr.duration - 0.05;
      const f = currentFilters();
      const preset = FILTER_PRESETS.find((p) => p.id === f.preset);
      let filterText = '';
      if (preset && preset.id !== 'original') filterText = ' \u00B7 filtro ' + preset.name;
      else if (f.preset === 'custom') filterText = ' \u00B7 filtro personalizado';
      text =
        'Video ' +
        s.aspect +
        ' \u00B7 ' +
        d.w +
        '\u00D7' +
        d.h +
        ' \u00B7 ' +
        s.fps +
        ' fps \u00B7 ' +
        tr.duration +
        ' s \u00B7 ' +
        (count ? count + (count === 1 ? ' zoom' : ' zooms') : 'sin zoom') +
        (trimmed ? ' \u00B7 recorte ' + (tr.end - tr.start).toFixed(1) + ' s' : '') +
        filterText +
        (ve.ready ? '' : ' \u00B7 vista previa sin generar');
      disabled = !currentFormat();
      if (disabled) text = 'Este entorno no soporta grabaci\u00F3n de video';
      ui.studioSave.textContent = ve.ready ? 'Exportar video' : 'Generar video';
    } else if (s.mode === 'window') {
      text = 'Captura de ventana \u00B7 parte principal del documento';
      ui.studioSave.textContent = 'Guardar PNG';
    } else if (s.mode === 'full') {
      text = 'Documento completo';
      ui.studioSave.textContent = 'Guardar PNG';
    } else if (state.crop && state.crop.w >= 24 && state.crop.h >= 24) {
      text = 'Recorte seleccionado: ' + Math.round(state.crop.w) + ' \u00D7 ' + Math.round(state.crop.h) + ' px';
      ui.studioSave.textContent = 'Guardar PNG';
    } else {
      text = 'Arrastra un recuadro sobre la vista previa para elegir el \u00E1rea a capturar';
      disabled = true;
      ui.studioSave.textContent = 'Guardar PNG';
    }
    ui.studioInfo.textContent = text;
    ui.studioSave.disabled = disabled || capturing;
  }

  function zoomPointXY(p) {
    const fx = p.fx !== undefined ? Number(p.fx) : 0.5;
    const fy = p.fy !== undefined ? Number(p.fy) : Number(p.f) || 0;
    return {
      fx: Math.min(1, Math.max(0, fx)),
      fy: Math.min(1, Math.max(0, fy))
    };
  }

  function attachZoomLayer(poster) {
    const layer = el('div', 'zoom-layer');
    poster.appendChild(layer);
    const winTop = 50;
    const winLeft = 50;
    const winH = Math.max(1, poster.offsetHeight - 100);
    const winW = Math.max(1, poster.offsetWidth - 100);
    const pts = state.settings.zoomPoints || [];
    let dragged = false;

    const place = (marker, p) => {
      const { fx, fy } = zoomPointXY(p);
      marker.style.left = winLeft + fx * winW + 'px';
      marker.style.top = winTop + fy * winH + 'px';
    };

    pts.forEach((p, i) => {
      const isOut = p.dir === 'out';
      const marker = el('div', 'zoom-marker' + (selectedZoom === i ? ' selected' : '') + (isOut ? ' out' : ''));
      marker.setAttribute('data-idx', String(i));
      place(marker, p);
      marker.appendChild(el('span', 'zm-dot', String(i + 1)));
      marker.appendChild(el('span', 'zm-text', (isOut ? '−' : '') + Number(p.zoom).toFixed(1) + '×'));
      marker.addEventListener('click', (e) => {
        e.stopPropagation();
        if (dragged) {
          dragged = false;
          return;
        }
        selectedZoom = i;
        refreshControls();
        rebuildPreview();
      });
      marker.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const bounds = poster.getBoundingClientRect();
        const zoom = state.zoom || 1;
        let moved = false;
        const onMove = (ev) => {
          moved = true;
          const px = (ev.clientX - bounds.left) / zoom;
          const py = (ev.clientY - bounds.top) / zoom;
          const fx = Math.min(1, Math.max(0, (px - winLeft) / winW));
          const fy = Math.min(1, Math.max(0, (py - winTop) / winH));
          p.fx = Math.round(fx * 1000) / 1000;
          p.fy = Math.round(fy * 1000) / 1000;
          delete p.f;
          place(marker, p);
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          if (moved) {
            dragged = true;
            selectedZoom = i;
            persist();
            refreshControls();
            rebuildPreview();
            setTimeout(() => {
              dragged = false;
            }, 0);
          }
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
      layer.appendChild(marker);
    });

    layer.addEventListener('click', (e) => {
      if (pts.length >= 8) return;
      const bounds = poster.getBoundingClientRect();
      const zoom = state.zoom || 1;
      const posterX = (e.clientX - bounds.left) / zoom;
      const posterY = (e.clientY - bounds.top) / zoom;
      const fx = Math.min(1, Math.max(0, (posterX - winLeft) / winW));
      const fy = Math.min(1, Math.max(0, (posterY - winTop) / winH));
      state.settings.zoomPoints.push({
        fx: Math.round(fx * 1000) / 1000,
        fy: Math.round(fy * 1000) / 1000,
        zoom: 1.8
      });
      selectedZoom = state.settings.zoomPoints.length - 1;
      persist();
      refreshControls();
      rebuildPreview();
    });
  }

  function attachCropLayer(poster) {
    const layer = el('div', 'crop-layer');
    poster.appendChild(layer);
    let box = null;

    const drawBox = (rect) => {
      if (!rect) {
        if (box && box.parentNode) box.parentNode.removeChild(box);
        box = null;
        return;
      }
      if (!box) {
        box = el('div', 'crop-box');
        layer.appendChild(box);
      }
      box.style.left = rect.x + 'px';
      box.style.top = rect.y + 'px';
      box.style.width = rect.w + 'px';
      box.style.height = rect.h + 'px';
    };

    if (state.crop) drawBox(state.crop);

    layer.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const bounds = poster.getBoundingClientRect();
      const zoom = state.zoom || 1;
      const toPoster = (ev) => ({
        x: Math.min(Math.max((ev.clientX - bounds.left) / zoom, 0), poster.offsetWidth),
        y: Math.min(Math.max((ev.clientY - bounds.top) / zoom, 0), poster.offsetHeight)
      });
      const start = toPoster(e);
      let current = null;

      const onMove = (ev) => {
        const p = toPoster(ev);
        current = {
          x: Math.min(start.x, p.x),
          y: Math.min(start.y, p.y),
          w: Math.abs(p.x - start.x),
          h: Math.abs(p.y - start.y)
        };
        drawBox(current);
        state.crop = current;
        updateStudioInfo();
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (!current || current.w < 24 || current.h < 24) {
          state.crop = null;
          drawBox(null);
        } else {
          state.crop = {
            x: Math.round(current.x),
            y: Math.round(current.y),
            w: Math.round(current.w),
            h: Math.round(current.h)
          };
        }
        updateStudioInfo();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  function rebuildPreview() {
    if (!studioBuilt) return;
    const isVideo = state.settings.kind === 'video';
    if (studioTab === 'filtros' && !isVideo) studioTab = 'escena';
    if (ui.railFiltros) ui.railFiltros.classList.toggle('hidden', !isVideo);
    ui.studioScroll.classList.toggle('hidden', isVideo);
    ui.videoEditor.classList.toggle('hidden', !isVideo);
    ui.veEmpty.classList.toggle('hidden', ve.ready);
    ui.veWrap.classList.toggle('hidden', !ve.ready);
    ui.timeline.classList.toggle('hidden', !isVideo || !ve.ready);
    if (isVideo) {
      if (ve.ready) {
        fitVideoCanvas();
        buildZoomOverlay();
        drawNow();
        refreshVideoStage();
      } else {
        buildZoomOverlay();
      }
      updateStudioInfo();
      return;
    }
    const scroll = ui.studioScroll;
    ui.studioScaler.innerHTML = '';
    const poster = buildPoster();
    ui.studioScaler.appendChild(poster);
    layoutPoster(poster);
    if (state.settings.mode === 'crop') attachCropLayer(poster);

    const available = Math.max(320, scroll.clientWidth - 56);
    const zoom = Math.min(1, available / poster.offsetWidth);
    state.zoom = zoom;
    ui.studioScaler.style.transform = 'scale(' + zoom + ')';
    ui.studioFit.style.width = Math.round(poster.offsetWidth * zoom) + 'px';
    ui.studioFit.style.height = Math.round(poster.offsetHeight * zoom) + 'px';
    updateStudioInfo();
  }

  function openStudio() {
    if (!ready || capturing) return;
    flushEdit();
    const text = editorEl.value;
    render(text);
    if (ve.ready && ve.text !== text) resetVideoEditor();
    if (overlayTimer) {
      clearTimeout(overlayTimer);
      overlayTimer = null;
    }
    buildStudio();
    if (!videoFormats.length) detectVideoFormats();
    overlay.classList.remove('hidden');
    ui.studio.classList.remove('hidden');
    ui.captureView.classList.add('hidden');
    ui.captureView.classList.remove('video-mode');
    ui.captureClose.classList.add('hidden');
    refreshControls();
    rebuildPreview();
  }

  function resetCapturePill() {
    if (!studioBuilt) return;
    ui.capturePill.classList.remove('recording');
    ui.recordTrack.classList.add('hidden');
    ui.recordFill.style.width = '0%';
    ui.captureClose.textContent = 'Volver';
  }

  function restoreVideoCanvas() {
    if (!studioBuilt || !ui.videoCanvas || !ui.veCanvasBox) return;
    if (ui.videoCanvas.parentNode !== ui.veCanvasBox) {
      ui.veCanvasBox.insertBefore(ui.videoCanvas, ui.veZoomLayer || null);
      ui.videoCanvas.style.width = '';
      ui.videoCanvas.style.height = '';
    }
  }

  function resetVideoEditor() {
    stopPlayback();
    ve.ready = false;
    ve.plan = null;
    ve.windowCanvas = null;
    ve.bgImg = null;
    ve.bgKey = null;
    ve.t = 0;
    ve.text = null;
    if (ui.veZoomLayer) ui.veZoomLayer.innerHTML = '';
    if (ui.timeline) ui.timeline.classList.add('hidden');
  }

  function closeStudio() {
    if (overlayTimer) {
      clearTimeout(overlayTimer);
      overlayTimer = null;
    }
    if (currentRecorder && currentRecorder.state !== 'inactive') {
      recordingCanceled = true;
      try {
        currentRecorder.stop();
      } catch (_) {}
    }
    stopPlayback();
    overlay.classList.add('hidden');
    if (studioBuilt) {
      restoreVideoCanvas();
      resetCapturePill();
      ui.captureStage.innerHTML = '';
      ui.studioScaler.innerHTML = '';
      ui.captureView.classList.add('hidden');
      ui.captureView.classList.remove('video-mode');
      ui.studio.classList.remove('hidden');
      ui.captureClose.classList.add('hidden');
    }
    capturing = false;
    btnImage.disabled = false;
  }

  function backToStudio() {
    if (!studioBuilt) return;
    resetCapturePill();
    restoreVideoCanvas();
    ui.captureView.classList.add('hidden');
    ui.captureView.classList.remove('video-mode');
    ui.captureStage.innerHTML = '';
    ui.studio.classList.remove('hidden');
    ui.captureClose.classList.add('hidden');
    capturing = false;
    btnImage.disabled = false;
    ui.studioSave.disabled = false;
    if (state.settings.kind === 'video' && ve.ready) {
      fitVideoCanvas();
      buildZoomOverlay();
      drawNow();
      refreshVideoStage();
    } else {
      updateStudioInfo();
    }
  }

  function showCapturePill(text, showBack) {
    ui.captureText.textContent = text;
    ui.captureClose.classList.toggle('hidden', !showBack);
  }

  async function captureImage() {
    if (capturing || !studioBuilt) return;
    const s = state.settings;
    if (s.mode === 'crop' && (!state.crop || state.crop.w < 24 || state.crop.h < 24)) return;

    capturing = true;
    ui.studioSave.disabled = true;
    resetCapturePill();
    ui.studio.classList.add('hidden');
    ui.captureView.classList.remove('video-mode');
    ui.captureView.classList.remove('hidden');
    ui.captureClose.classList.add('hidden');
    ui.captureStage.innerHTML = '';
    ui.captureView.scrollTop = 0;

    const poster = buildPoster();
    ui.captureStage.appendChild(poster);
    layoutPoster(poster);
    showCapturePill('Preparando imagen…', false);

    try {
      await document.fonts.ready.catch(() => {});
      await nextFrames();
      await inlineImages(poster.querySelector('.poster-content'));
      await nextFrames();

      if (poster.offsetHeight > 16000) {
        throw new Error('El archivo es demasiado largo para una sola imagen.');
      }

      const usedScale = computeScale(poster.offsetWidth, poster.offsetHeight);
      const rendered = await window.html2canvas(poster, {
        scale: usedScale,
        backgroundColor: null,
        useCORS: true,
        logging: false,
        imageTimeout: 8000,
        windowWidth: Math.max(window.innerWidth, poster.offsetWidth * 2 + 120),
        windowHeight: Math.max(window.innerHeight, poster.offsetHeight + 160),
        scrollX: 0,
        scrollY: 0
      });

      let out = rendered;
      if (s.mode === 'crop') {
        const factor = rendered.width / poster.offsetWidth;
        const pad = 2;
        const sx = Math.max(0, Math.round(state.crop.x * factor) - pad);
        const sy = Math.max(0, Math.round(state.crop.y * factor) - pad);
        const sw = Math.min(rendered.width - sx, Math.round(state.crop.w * factor) + pad * 2);
        const sh = Math.min(rendered.height - sy, Math.round(state.crop.h * factor) + pad * 2);
        const cropped = document.createElement('canvas');
        cropped.width = Math.max(1, sw);
        cropped.height = Math.max(1, sh);
        cropped.getContext('2d').drawImage(rendered, sx, sy, sw, sh, 0, 0, sw, sh);
        out = cropped;
      }

      showCapturePill('Elige dónde guardar la imagen…', false);
      const dataUrl = out.toDataURL('image/png');
      if (!dataUrl || dataUrl.length < 100) throw new Error('No se pudo generar la imagen.');
      vscode.postMessage({ type: 'saveImage', kind: s.mode, dataUrl });
    } catch (err) {
      showCapturePill('Error: ' + String(err && err.message ? err.message : err), true);
      capturing = false;
      btnImage.disabled = false;
    }
  }

  // ---------- Scroll video ----------
  function bufferToBase64(buf) {
    const bytes = new Uint8Array(buf);
    const chunk = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('No se pudo cargar la imagen de fondo.'));
      img.src = src;
    });
  }

  function bitrateForQuality(quality) {
    const q = Number(quality) || 1080;
    if (q >= 1440) return 16e6;
    if (q >= 1080) return 9e6;
    return 5e6;
  }

  async function renderWindowCanvas() {
    const poster = buildPoster({ bare: true });
    ui.captureStage.appendChild(poster);
    await document.fonts.ready.catch(() => {});
    await nextFrames();
    await inlineImages(poster.querySelector('.poster-content'));
    await nextFrames();

    if (poster.offsetHeight > 16000) {
      poster.remove();
      throw new Error('El archivo es demasiado largo para un video.');
    }

    const scale = computeScale(poster.offsetWidth, poster.offsetHeight);
    const canvas = await window.html2canvas(poster, {
      scale,
      backgroundColor: null,
      useCORS: true,
      logging: false,
      imageTimeout: 8000,
      windowWidth: Math.max(window.innerWidth, poster.offsetWidth * 2 + 120),
      windowHeight: Math.max(window.innerHeight, poster.offsetHeight + 160),
      scrollX: 0,
      scrollY: 0
    });
    poster.remove();
    return canvas;
  }

  function buildVideoPlan(out, windowCanvas, bgImg) {
    const s = state.settings;
    const dims = { w: out.width, h: out.height };
    const parts = String(s.aspect || '9:16').split(':').map(Number);
    const portrait = (parts[0] || 9) <= (parts[1] || 16);
    const winW = Math.round(dims.w * (portrait ? 0.86 : 0.8));
    const winH = Math.round((winW * windowCanvas.height) / windowCanvas.width);
    const topPad = Math.round(dims.h * 0.065);
    const D = Math.max(0, winH - (dims.h - topPad * 2));
    const winX = Math.round((dims.w - winW) / 2);
    const duration = Math.max(2, Number(s.duration) || 12);
    const fps = Number(s.fps) || 30;
    const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
    const timeAtProgress = (target) => {
      let lo = 0;
      let hi = duration;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (ease(mid / duration) < target) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    };

    const defaultDur = roundTo(clampNum(duration * 0.3, 1.2, 3.0), 0.1);
    const points = (s.zoomPoints || []).map((p, idx) => {
      const { fx, fy } = zoomPointXY(p);
      const dir = p.dir === 'out' ? 'out' : 'in';
      const ratios = dir === 'out' ? [0.28, 0.14, 0.58] : [0.38, 0.24, 0.38];
      let start;
      let dur;
      if (p.start != null && p.dur != null) {
        dur = clampNum(Number(p.dur) || defaultDur, 0.6, duration);
        start = clampNum(Number(p.start) || 0, 0, Math.max(0, duration - dur));
      } else {
        // Legacy points (without explicit timing): derive from the scroll position.
        const sf = D > 0 ? clampNum((topPad + fy * winH - dims.h / 2) / D, 0, 1) : fy;
        const trig = timeAtProgress(sf);
        dur = clampNum(duration * 0.29, 1.4, 3.4);
        start = clampNum(p.dir === 'out' ? trig - dur : trig - dur * 0.19, 0, Math.max(0, duration - dur));
      }
      const anchorFrac = ratios[0] + ratios[1] * 0.5;
      const anchorT = start + dur * anchorFrac;
      const progressA = ease(clampNum(anchorT / duration, 0, 1));
      const winTopA = topPad - progressA * D;
      return {
        idx,
        fx,
        fy,
        zoom: Math.min(2.6, Math.max(1.2, Number(p.zoom) || 1.8)),
        dir,
        start,
        dur,
        rIn: ratios[0],
        hold: ratios[1],
        rOut: ratios[2],
        ax: clampNum(winX + fx * winW, 0, dims.w),
        ay: clampNum(winTopA + fy * winH, 0, dims.h)
      };
    });

    const tr = trimRange();
    const filters = currentFilters();
    const colors = Array.isArray(s.colors) ? s.colors : DEFAULT_SETTINGS.colors;
    return {
      dims,
      fps,
      duration,
      ease,
      windowCanvas,
      bgImg,
      bgType: s.bgType,
      bgColor: s.color || DEFAULT_SETTINGS.color,
      bgColors: s.useThird ? [colors[0], colors[1], colors[2]] : [colors[0], colors[1]],
      bgAngle: Number(s.angle) || 135,
      winW,
      winH,
      winX,
      topPad,
      D,
      points,
      filters,
      trim: { start: tr.start, end: tr.end }
    };
  }

  function computeZoomState(plan, t) {
    const dims = plan.dims;
    let zoom = 1;
    let wSum = 0;
    let ax = 0;
    let ay = 0;
    for (const p of plan.points) {
      const x = (t - p.start) / p.dur;
      if (x <= 0 || x >= 1) continue;
      let k = 0;
      if (x < p.rIn) k = x / p.rIn;
      else if (x < p.rIn + p.hold) k = 1;
      else k = 1 - (x - p.rIn - p.hold) / p.rOut;
      k = Math.min(1, Math.max(0, k));
      const sm = k * k * k * (k * (k * 6 - 15) + 10);
      const z = 1 + (p.zoom - 1) * sm;
      if (z <= 1.0005) continue;
      const w = Math.max(0.0001, z - 1);
      if (z > zoom) zoom = z;
      ax += (p.ax - dims.w / 2) * w;
      ay += (p.ay - dims.h / 2) * w;
      wSum += w;
    }
    if (wSum > 0) {
      ax = dims.w / 2 + ax / wSum;
      ay = dims.h / 2 + ay / wSum;
    } else {
      ax = dims.w / 2;
      ay = dims.h / 2;
    }
    return { zoom, ax, ay };
  }

  function drawGradientBackground(ctx, w, h, colors, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    const dx = Math.sin(rad);
    const dy = -Math.cos(rad);
    const cx = w / 2;
    const cy = h / 2;
    const half = (Math.abs(dx) * w + Math.abs(dy) * h) / 2;
    const g = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
    if (colors.length >= 3) {
      g.addColorStop(0, colors[0]);
      g.addColorStop(0.5, colors[1]);
      g.addColorStop(1, colors[2]);
    } else {
      g.addColorStop(0, colors[0]);
      g.addColorStop(1, colors[1]);
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  function drawVideoBackground(ctx, plan, t) {
    const w = plan.dims.w;
    const h = plan.dims.h;
    ctx.save();
    if (plan.bgType === 'image' && plan.bgImg) {
      const img = plan.bgImg;
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      const kb = 1.04 + 0.06 * Math.min(1, t / plan.duration);
      const cover = Math.max(w / iw, h / ih) * kb;
      const sw = w / cover;
      const sh = h / cover;
      const sx = Math.max(0, (iw - sw) / 2);
      const sy = Math.max(0, (ih - sh) / 2);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, sx, sy, Math.min(sw, iw), Math.min(sh, ih), 0, 0, w, h);
    } else if (plan.bgType === 'solid') {
      ctx.fillStyle = plan.bgColor;
      ctx.fillRect(0, 0, w, h);
    } else {
      drawGradientBackground(ctx, w, h, plan.bgColors, plan.bgAngle);
    }
    ctx.restore();
  }

  function drawVideoFrame(ctx, plan, t) {
    const dims = plan.dims;
    const duration = plan.duration;
    const time = Math.min(duration, Math.max(0, t));
    const progress = plan.ease(Math.min(1, Math.max(0, time / duration)));
    const f = plan.filters || currentFilters();
    ctx.save();
    const css = filterCss(f, dims.h / 1100);
    if (css) ctx.filter = css;
    drawVideoBackground(ctx, plan, time);

    const zs = computeZoomState(plan, time);
    if (zs.zoom > 1.001) {
      ctx.translate(zs.ax, zs.ay);
      ctx.scale(zs.zoom, zs.zoom);
      ctx.translate(-zs.ax, -zs.ay);
    }
    const winTop = plan.topPad - progress * plan.D;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      plan.windowCanvas,
      0,
      0,
      plan.windowCanvas.width,
      plan.windowCanvas.height,
      plan.winX,
      winTop,
      plan.winW,
      plan.winH
    );
    ctx.filter = 'none';
    ctx.restore();

    if (f.vignette > 0) {
      const cx = dims.w / 2;
      const cy = dims.h / 2;
      const g = ctx.createRadialGradient(cx, cy, Math.min(dims.w, dims.h) * 0.28, cx, cy, Math.hypot(dims.w, dims.h) * 0.56);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,' + (f.vignette / 100).toFixed(3) + ')');
      ctx.save();
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, dims.w, dims.h);
      ctx.restore();
    }
  }

  // ---------- Video editor (live preview, timeline, trim, filters) ----------
  function stopPlayback() {
    ve.playing = false;
    if (ve.raf) {
      cancelAnimationFrame(ve.raf);
      ve.raf = 0;
    }
    ve.lastTs = 0;
  }

  function togglePlayback() {
    if (!ve.ready || !ve.plan) return;
    if (ve.playing) {
      stopPlayback();
      syncTimelineVisuals();
      return;
    }
    const trim = ve.plan.trim;
    if (ve.t < trim.start || ve.t >= trim.end - 0.03) ve.t = trim.start;
    ve.playing = true;
    ve.lastTs = 0;
    syncTimelineVisuals();
    const step = (ts) => {
      if (!ve.playing) return;
      if (ve.lastTs) {
        const dt = Math.min(0.1, (ts - ve.lastTs) / 1000);
        ve.t += dt;
      }
      ve.lastTs = ts;
      const tr = ve.plan ? ve.plan.trim : { start: 0, end: state.settings.duration };
      if (ve.t >= tr.end) {
        ve.t = tr.end;
        stopPlayback();
        drawNow();
        syncTimelineVisuals();
        updateStudioInfo();
        return;
      }
      drawNow();
      syncTimelineVisuals();
      ve.raf = requestAnimationFrame(step);
    };
    ve.raf = requestAnimationFrame(step);
  }

  function drawNow() {
    if (!ve.ready || !ve.plan || !ui.videoCanvas) return;
    const ctx = ui.videoCanvas.getContext('2d');
    drawVideoFrame(ctx, ve.plan, ve.t);
    positionZoomOverlay();
  }

  function fitVideoCanvas() {
    if (!ve.ready || !ve.plan || !ui.videoEditor || ui.videoEditor.classList.contains('hidden')) return;
    const dims = ve.plan.dims;
    const boxW = Math.max(80, ui.videoEditor.clientWidth - 40);
    const boxH = Math.max(80, ui.videoEditor.clientHeight - 28);
    const scale = Math.min(boxW / dims.w, boxH / dims.h);
    const w = Math.max(40, Math.floor(dims.w * scale));
    const h = Math.max(40, Math.floor(dims.h * scale));
    ui.videoCanvas.style.width = w + 'px';
    ui.videoCanvas.style.height = h + 'px';
    ui.veCanvasBox.style.width = w + 'px';
    ui.veCanvasBox.style.height = h + 'px';
    ve.viewScale = w / dims.w;
    positionZoomOverlay();
  }

  function computeZoomStateAtCurrent() {
    return computeZoomState(ve.plan, ve.t);
  }

  function positionZoomOverlay() {
    if (!ve.ready || !ve.plan || !ui.veZoomLayer) return;
    const plan = ve.plan;
    const displayed = ui.videoCanvas.clientWidth;
    const scale = displayed ? displayed / plan.dims.w : ve.viewScale || 1;
    const progress = plan.ease(Math.min(1, Math.max(0, ve.t / plan.duration)));
    const winTop = plan.topPad - progress * plan.D;
    const zs = computeZoomState(plan, ve.t);
    ui.veZoomLayer.querySelectorAll('.zoom-marker').forEach((m) => {
      const i = Number(m.getAttribute('data-idx'));
      const p = plan.points[i];
      if (!p) return;
      const active = ve.t >= p.start - 0.0001 && ve.t <= p.start + p.dur + 0.0001;
      m.style.display = active || selectedZoom === i ? '' : 'none';
      m.classList.toggle('muted', !active);
      m.classList.toggle('selected', selectedZoom === i);
      const ox = plan.winX + p.fx * plan.winW;
      const oy = winTop + p.fy * plan.winH;
      let sx = ox;
      let sy = oy;
      if (zs.zoom > 1.0001) {
        sx = zs.ax + (ox - zs.ax) * zs.zoom;
        sy = zs.ay + (oy - zs.ay) * zs.zoom;
      }
      m.style.left = sx * scale + 'px';
      m.style.top = sy * scale + 'px';
    });
  }

  function buildZoomOverlay() {
    if (!ui.veZoomLayer) return;
    ui.veZoomLayer.innerHTML = '';
    const plan = ve.plan;
    if (!ve.ready || !plan) return;
    plan.points.forEach((p, i) => {
      const isOut = p.dir === 'out';
      const marker = el('div', 'zoom-marker' + (selectedZoom === i ? ' selected' : '') + (isOut ? ' out' : ''));
      marker.setAttribute('data-idx', String(i));
      marker.appendChild(el('span', 'zm-dot', String(i + 1)));
      marker.appendChild(el('span', 'zm-text', (isOut ? '\u2212' : '') + Number(p.zoom).toFixed(1) + '\u00D7'));
      marker.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        selectedZoom = i;
        let moved = false;
        const move = (ev) => {
          const raw = state.settings.zoomPoints[i];
          if (!raw) return;
          const b = ui.videoCanvas.getBoundingClientRect();
          const sc = b.width / plan.dims.w;
          if (!sc) return;
          const cx = (ev.clientX - b.left) / sc;
          const cy = (ev.clientY - b.top) / sc;
          const zs = computeZoomState(plan, ve.t);
          let x = cx;
          let y = cy;
          if (zs.zoom > 1.0001) {
            x = zs.ax + (cx - zs.ax) / zs.zoom;
            y = zs.ay + (cy - zs.ay) / zs.zoom;
          }
          const prog = plan.ease(Math.min(1, Math.max(0, ve.t / plan.duration)));
          const winTop = plan.topPad - prog * plan.D;
          const fx = Math.min(1, Math.max(0, (x - plan.winX) / plan.winW));
          const fy = Math.min(1, Math.max(0, (y - winTop) / plan.winH));
          moved = true;
          raw.fx = Math.round(fx * 1000) / 1000;
          raw.fy = Math.round(fy * 1000) / 1000;
          delete raw.f;
          liveVideoUpdate();
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          if (moved) {
            persist();
          }
          liveVideoUpdate();
          refreshControls();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      });
      ui.veZoomLayer.appendChild(marker);
    });
    positionZoomOverlay();
  }

  function onVideoZoomLayerClick(e) {
    if (!ve.ready || !ve.plan || !ve.windowCanvas) return;
    if (e.target.closest && e.target.closest('.zoom-marker')) return;
    const pts = state.settings.zoomPoints || (state.settings.zoomPoints = []);
    if (pts.length >= 8) return;
    const plan = ve.plan;
    const b = ui.videoCanvas.getBoundingClientRect();
    const sc = b.width / plan.dims.w;
    if (!sc) return;
    const cx = (e.clientX - b.left) / sc;
    const cy = (e.clientY - b.top) / sc;
    const zs = computeZoomState(plan, ve.t);
    let x = cx;
    let y = cy;
    if (zs.zoom > 1.0001) {
      x = zs.ax + (cx - zs.ax) / zs.zoom;
      y = zs.ay + (cy - zs.ay) / zs.zoom;
    }
    const prog = plan.ease(Math.min(1, Math.max(0, ve.t / plan.duration)));
    const winTop = plan.topPad - prog * plan.D;
    const fx = (x - plan.winX) / plan.winW;
    const fy = (y - winTop) / plan.winH;
    if (fx < -0.02 || fx > 1.02 || fy < -0.02 || fy > 1.02) return;
    const dur = roundTo(clampNum(plan.duration * 0.3, 1.2, 3.0), 0.1);
    const start = roundTo(clampNum(ve.t - dur * 0.5, 0, Math.max(0, plan.duration - dur)), 0.1);
    pts.push({
      fx: Math.round(clampNum(fx, 0, 1) * 1000) / 1000,
      fy: Math.round(clampNum(fy, 0, 1) * 1000) / 1000,
      zoom: 1.8,
      dir: 'in',
      start,
      dur
    });
    selectedZoom = pts.length - 1;
    persist();
    liveVideoUpdate();
    refreshControls();
    updateStudioInfo();
  }

  function liveVideoUpdate() {
    if (!ve.ready || !ve.windowCanvas || state.settings.kind !== 'video') return;
    clampTrimState();
    const dims = videoDims();
    if (ui.videoCanvas.width !== dims.w || ui.videoCanvas.height !== dims.h) {
      ui.videoCanvas.width = dims.w;
      ui.videoCanvas.height = dims.h;
    }
    ve.plan = buildVideoPlan(ui.videoCanvas, ve.windowCanvas, ve.bgImg);
    const tr = ve.plan.trim;
    if (ve.t < 0) ve.t = 0;
    if (ve.t > ve.plan.duration) ve.t = ve.plan.duration;
    if (ve.playing && (ve.t < tr.start || ve.t > tr.end)) {
      stopPlayback();
      ve.t = tr.start;
    }
    fitVideoCanvas();
    buildZoomOverlay();
    drawNow();
    syncTimelineVisuals();
  }

  async function refreshVideoStage() {
    if (!ui.videoEditor || ui.videoEditor.classList.contains('hidden')) return;
    if (!ve.ready || !ve.windowCanvas || state.settings.kind !== 'video') {
      buildZoomOverlay();
      updateStudioInfo();
      return;
    }
    const s = state.settings;
    const bgKey = s.bgType === 'image' ? 'image:' + (s.imageId || '') : s.bgType;
    if (bgKey !== ve.bgKey) {
      ve.bgKey = bgKey;
      ve.bgImg = null;
      if (s.bgType === 'image' && s.imageId) {
        const bg = backgrounds.find((b) => b.id === s.imageId);
        if (bg) {
          try {
            ve.bgImg = await loadImageElement(bg.dataUrl);
          } catch (_) {
            ve.bgImg = null;
          }
        }
        if (ve.bgKey !== bgKey) return;
      }
    }
    liveVideoUpdate();
    renderTimeline();
    updateStudioInfo();
  }

  function updateRecordProgress(elapsed, total) {
    const pct = Math.min(100, Math.round((elapsed / total) * 100));
    ui.recordFill.style.width = pct + '%';
    ui.captureText.textContent =
      'Grabando video\u2026 ' + Math.min(elapsed, total).toFixed(1) + ' s / ' + total.toFixed(1) + ' s';
  }

  async function generateVideoPreview() {
    if (capturing || !studioBuilt) return;
    const fmt = currentFormat();
    if (!fmt) return;
    capturing = true;
    stopPlayback();
    ui.studioSave.disabled = true;
    ui.studio.classList.add('hidden');
    ui.captureView.classList.remove('hidden');
    ui.captureView.classList.add('video-mode');
    ui.captureStage.innerHTML = '';
    resetCapturePill();
    ui.recordTrack.classList.add('hidden');
    ui.captureClose.classList.add('hidden');
    showCapturePill('Generando vista previa del video\u2026', false);
    try {
      await nextFrames();
      const wc = await renderWindowCanvas();
      stopPlayback();
      ve.windowCanvas = wc;
      ve.bgImg = null;
      ve.bgKey = null;
      ve.plan = null;
      ve.ready = true;
      ve.text = editorEl.value;
      ve.t = 0;
      ui.captureStage.innerHTML = '';
      ui.captureView.classList.add('hidden');
      ui.captureView.classList.remove('video-mode');
      ui.studio.classList.remove('hidden');
      capturing = false;
      btnImage.disabled = false;
      refreshControls();
      rebuildPreview();
      updateStudioInfo();
    } catch (err) {
      capturing = false;
      btnImage.disabled = false;
      ui.studioSave.disabled = false;
      showCapturePill('Error: ' + String(err && err.message ? err.message : err), true);
    }
  }

  async function startVideo() {
    if (capturing || !studioBuilt) return;
    if (!ve.ready || !ve.windowCanvas) {
      generateVideoPreview();
      return;
    }
    const fmt = currentFormat();
    if (!fmt) return;
    const s = state.settings;
    capturing = true;
    recordingCanceled = false;
    currentRecorder = null;
    stopPlayback();
    ui.studioSave.disabled = true;
    resetCapturePill();
    ui.studio.classList.add('hidden');
    ui.captureView.classList.remove('hidden');
    ui.captureView.classList.add('video-mode');
    ui.captureClose.classList.add('hidden');
    ui.capturePill.classList.add('recording');
    ui.recordTrack.classList.remove('hidden');
    showCapturePill('Preparando video\u2026', false);

    const canvas = ui.videoCanvas;
    ui.captureStage.appendChild(canvas);
    try {
      const dims = videoDims();
      if (canvas.width !== dims.w || canvas.height !== dims.h) {
        canvas.width = dims.w;
        canvas.height = dims.h;
      }
      const plan = buildVideoPlan(canvas, ve.windowCanvas, ve.bgImg);
      const trimStart = plan.trim.start;
      const outDur = Math.max(0.2, plan.trim.end - plan.trim.start);
      const ctx = canvas.getContext('2d');
      drawVideoFrame(ctx, plan, trimStart);
      await nextFrames();

      const stream = canvas.captureStream(plan.fps);
      let recorder;
      try {
        recorder = new MediaRecorder(stream, {
          mimeType: fmt.mime,
          videoBitsPerSecond: bitrateForQuality(s.quality)
        });
      } catch (_) {
        recorder = new MediaRecorder(stream, { mimeType: fmt.mime });
      }
      currentRecorder = recorder;
      const chunks = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size) chunks.push(e.data);
      };
      const stopped = new Promise((resolve) => {
        recorder.onstop = resolve;
      });

      recorder.start(200);
      const startedAt = performance.now();
      ui.captureClose.textContent = 'Cancelar';
      showCapturePill('Grabando video\u2026 0.0 s / ' + outDur.toFixed(1) + ' s', true);

      await new Promise((resolve) => {
        const tick = () => {
          if (recordingCanceled) {
            resolve();
            return;
          }
          const elapsed = (performance.now() - startedAt) / 1000;
          if (elapsed >= outDur) {
            drawVideoFrame(ctx, plan, plan.trim.end);
            updateRecordProgress(outDur, outDur);
            resolve();
            return;
          }
          drawVideoFrame(ctx, plan, trimStart + elapsed);
          updateRecordProgress(elapsed, outDur);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      stream.getTracks().forEach((t) => t.stop());
      currentRecorder = null;

      if (recordingCanceled) {
        backToStudio();
        return;
      }

      ui.capturePill.classList.remove('recording');
      ui.recordTrack.classList.add('hidden');
      ui.captureClose.classList.add('hidden');
      showCapturePill('Procesando video\u2026', false);

      let blob = new Blob(chunks, { type: fmt.mime.split(';')[0] });
      if (fmt.ext === 'webm' && typeof window.ysFixWebmDuration === 'function') {
        try {
          blob = await window.ysFixWebmDuration(blob, Math.round(outDur * 1000));
        } catch (_) {}
      }
      const buf = await blob.arrayBuffer();
      const b64 = bufferToBase64(buf);
      showCapturePill('Elige d\u00F3nde guardar el video\u2026', false);
      vscode.postMessage({ type: 'saveVideo', dataBase64: b64, ext: fmt.ext, mime: fmt.mime });
    } catch (err) {
      currentRecorder = null;
      resetCapturePill();
      showCapturePill('Error: ' + String(err && err.message ? err.message : err), true);
      capturing = false;
      btnImage.disabled = false;
    }
  }

  // ---------- Events ----------
  if (btnTheme) btnTheme.addEventListener('click', toggleTheme);
  applyTheme();
  syncEditorHighlight();

  btnPreview.addEventListener('click', () => setMode('preview'));
  btnEdit.addEventListener('click', () => setMode('edit'));
  btnSave.addEventListener('click', save);
  btnImage.addEventListener('click', openStudio);

  editorEl.addEventListener('input', () => {
    syncEditorHighlight();
    refreshDirty();
    if (editTimer) clearTimeout(editTimer);
    editTimer = setTimeout(() => {
      editTimer = null;
      const text = editorEl.value;
      if (text !== lastKnownText) {
        lastKnownText = text;
        vscode.postMessage({ type: 'edit', text });
      }
    }, 220);
  });
  editorEl.addEventListener('scroll', syncEditorScroll);

  editorEl.addEventListener('blur', () => {
    flushEdit();
  });

  editorEl.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Tab' && !e.shiftKey && !mod) {
      e.preventDefault();
      const start = editorEl.selectionStart;
      const end = editorEl.selectionEnd;
      const value = editorEl.value;
      editorEl.value = value.slice(0, start) + '  ' + value.slice(end);
      editorEl.selectionStart = editorEl.selectionEnd = start + 2;
      editorEl.dispatchEvent(new Event('input'));
      return;
    }
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      save();
      return;
    }
    if (mod && e.altKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      setMode('preview');
    }
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (overlay.classList.contains('hidden')) save();
      return;
    }
    if (mod && e.altKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      if (overlay.classList.contains('hidden')) setMode(mode === 'edit' ? 'preview' : 'edit');
      return;
    }
    if (e.key === 'Escape' && !overlay.classList.contains('hidden')) {
      if (currentRecorder && currentRecorder.state !== 'inactive' && capturing) {
        recordingCanceled = true;
        return;
      }
      if (studioBuilt && !ui.captureView.classList.contains('hidden')) {
        if (!ui.captureClose.classList.contains('hidden')) backToStudio();
      } else if (!capturing) {
        closeStudio();
      }
    }
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'imageResult') {
      if (msg.ok) {
        showCapturePill('\u2713 Imagen guardada', false);
        overlayTimer = setTimeout(closeStudio, 1100);
      } else if (msg.canceled) {
        capturing = false;
        btnImage.disabled = false;
        backToStudio();
      } else {
        showCapturePill('Error: ' + (msg.error || 'No se pudo guardar la imagen'), true);
        capturing = false;
        btnImage.disabled = false;
      }
      return;
    }

    if (msg.type === 'videoResult') {
      if (msg.ok) {
        showCapturePill('\u2713 Video guardado', false);
        overlayTimer = setTimeout(closeStudio, 1300);
      } else if (msg.canceled) {
        capturing = false;
        btnImage.disabled = false;
        backToStudio();
      } else {
        showCapturePill('Error: ' + (msg.error || 'No se pudo guardar el video'), true);
        capturing = false;
        btnImage.disabled = false;
        currentRecorder = null;
      }
      return;
    }

    if (msg.type === 'init') {
      ready = true;
      baseUri = msg.baseUri || '';
      fileName = msg.fileName || '';
      backgrounds = Array.isArray(msg.backgrounds) ? msg.backgrounds : [];
      if (!state.settings.imageId && backgrounds.length) state.settings.imageId = backgrounds[0].id;
      lastKnownText = msg.text || '';
      editorEl.value = lastKnownText;
      syncEditorHighlight();
      setupPurify();
      render(lastKnownText);
      setMode(msg.startMode === 'edit' ? 'edit' : 'preview');
      return;
    }

    if (msg.type === 'update') {
      const incoming = typeof msg.text === 'string' ? msg.text : '';
      lastKnownText = incoming;
      if (mode === 'edit' && editorEl.value !== incoming) {
        const hadLocalEdits = editorEl.value !== incoming && editTimer !== null;
        if (!hadLocalEdits) {
          const pos = editorEl.selectionStart;
          editorEl.value = incoming;
          try {
            editorEl.selectionStart = editorEl.selectionEnd = Math.min(pos, incoming.length);
          } catch (_) {}
          syncEditorHighlight();
          refreshDirty();
        }
      }
      if (mode === 'preview') render(incoming);
      refreshDirty();
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
