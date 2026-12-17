(function () {
  const vscode = acquireVsCodeApi();

  const btnPreview = document.getElementById('btn-preview');
  const btnEdit = document.getElementById('btn-edit');
  const btnSave = document.getElementById('btn-save');
  const previewEl = document.getElementById('preview');
  const editorPane = document.getElementById('editor-pane');
  const editorEl = document.getElementById('editor');
  const dirtyEl = document.getElementById('dirty');
  const btnImage = document.getElementById('btn-image');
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
    zoomPoints: []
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
    poster.appendChild(bar);
    poster.appendChild(body);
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

    overlay.innerHTML =
      '<div id="studio">' +
      '  <aside id="studio-rail">' +
      '    <div class="rail-logo">\u2726</div>' +
      '    <button type="button" data-rail="escena" title="Escena">\uD83C\uDFAC<span>Escena</span></button>' +
      '    <button type="button" data-rail="colores" title="Colores y fondo">\uD83C\uDFA8<span>Colores</span></button>' +
      '    <button type="button" data-rail="zoom" title="Puntos de zoom">\uD83D\uDD0D<span>Zoom</span></button>' +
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
      '              <input type="range" id="vid-duration" min="5" max="40" step="1">' +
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
      '      <div class="hint-box">Haz clic en la vista previa para colocar un c\u00EDrculo de zoom en ese punto exacto. Arrastra el c\u00EDrculo para moverlo y elige si acerca o aleja.</div>' +
      '      <div class="zoom-list" id="zoom-list"></div>' +
      '      <div class="zoom-empty" id="zoom-empty">Sin puntos de zoom. El video solo har\u00E1 scroll.</div>' +
      '    </div>' +
      '  </aside>' +
      '  <section id="studio-stage">' +
      '    <div id="studio-scroll">' +
      '      <div id="studio-fit"><div id="studio-scaler"></div></div>' +
      '    </div>' +
      '    <div id="timeline" class="hidden">' +
      '      <div class="timeline-info"><span class="tl-dot"></span><span id="timeline-text">L\u00EDnea de tiempo</span></div>' +
      '      <div id="timeline-track"><div id="timeline-cards"></div></div>' +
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
      rebuildPreview();
    });

    ui.bgColor.addEventListener('input', () => {
      state.settings.color = ui.bgColor.value;
      persist();
      rebuildPreview();
    });

    [ui.gradC1, ui.gradC2, ui.gradC3].forEach((input, idx) => {
      input.addEventListener('input', () => {
        if (!Array.isArray(state.settings.colors)) state.settings.colors = DEFAULT_SETTINGS.colors.slice();
        state.settings.colors[idx] = input.value;
        persist();
        rebuildPreview();
      });
    });

    ui.gradThird.addEventListener('change', () => {
      state.settings.useThird = ui.gradThird.checked;
      persist();
      rebuildPreview();
    });

    ui.gradAngle.addEventListener('input', () => {
      state.settings.angle = Number(ui.gradAngle.value);
      ui.gradAngleVal.textContent = state.settings.angle + '\u00B0';
      persist();
      rebuildPreview();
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
      rebuildPreview();
    });

    ui.bgGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-bg-id]');
      if (!btn) return;
      state.settings.imageId = btn.getAttribute('data-bg-id');
      state.settings.bgType = 'image';
      persist();
      refreshControls();
      rebuildPreview();
    });

    // Kind switch: image / video
    ui.kindTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-kind]');
      if (!btn) return;
      state.settings.kind = btn.getAttribute('data-kind');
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
      rebuildPreview();
    });

    ui.vidQuality.addEventListener('change', () => {
      state.settings.quality = Number(ui.vidQuality.value);
      persist();
      updateStudioInfo();
    });

    ui.vidFps.addEventListener('change', () => {
      state.settings.fps = Number(ui.vidFps.value);
      persist();
      updateStudioInfo();
    });

    ui.vidFormat.addEventListener('change', () => {
      state.settings.videoFormat = ui.vidFormat.value;
      persist();
      updateStudioInfo();
    });

    ui.vidDuration.addEventListener('input', () => {
      state.settings.duration = Number(ui.vidDuration.value);
      ui.vidDurationVal.textContent = state.settings.duration + ' s';
      persist();
      updateStudioInfo();
      renderTimeline();
    });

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
      resizeTimer = setTimeout(rebuildPreview, 120);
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
    if (state.settings.kind === 'video') startVideo();
    else captureImage();
  }

  function refreshControls() {
    const s = state.settings;
    const isVideo = s.kind === 'video';

    ui.rail.querySelectorAll('button[data-rail]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-rail') === studioTab);
    });
    ui.panelEscena.classList.toggle('hidden', studioTab !== 'escena');
    ui.panelColores.classList.toggle('hidden', studioTab !== 'colores');
    ui.panelZoom.classList.toggle('hidden', studioTab !== 'zoom');
    if (studioTab === 'escena') {
      ui.panelTitle.textContent = 'Escena';
      ui.panelSub.textContent = 'Elige el tipo de escena y su formato.';
    } else if (studioTab === 'colores') {
      ui.panelTitle.textContent = 'Colores';
      ui.panelSub.textContent = 'Fondo s\u00F3lido, gradiente o una de las 14 im\u00E1genes.';
    } else {
      ui.panelTitle.textContent = 'Zoom';
      ui.panelSub.textContent = 'Puntos de zoom: acercar o alejar con suavidad.';
    }
    ui.panelBadge.textContent = isVideo ? 'Video' : 'Imagen';

    ui.kindTabs.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-kind') === s.kind);
    });
    ui.imageSections.classList.toggle('hidden', isVideo);
    ui.videoSections.classList.toggle('hidden', !isVideo);
    ui.studioSave.textContent = isVideo ? 'Generar video' : 'Guardar PNG';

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

    renderZoomList();
    renderTimeline();
  }

  function normalizeHex(value, fallback) {
    return /^#[0-9a-fA-F]{6}$/.test(value || '') ? value : fallback;
  }

  function renderZoomList() {
    const list = ui.zoomList;
    if (!list) return;
    const pts = state.settings.zoomPoints || [];
    if (selectedZoom >= pts.length) selectedZoom = pts.length - 1;
    list.innerHTML = '';
    ui.zoomEmpty.classList.toggle('hidden', pts.length > 0);
    pts.forEach((p, i) => {
      const dir = p.dir === 'out' ? 'out' : 'in';
      const item = el('div', 'zoom-item' + (selectedZoom === i ? ' selected' : ''));
      const head = el('div', 'zoom-item-head');
      head.appendChild(el('span', 'zoom-dot', String(i + 1)));
      head.appendChild(el('span', 'zoom-name', 'Punto ' + (i + 1)));
      const dirs = el('div', 'zoom-dir-group');
      [
        { id: 'in', label: 'Acercar' },
        { id: 'out', label: 'Alejar' }
      ].forEach((d) => {
        const b = el('button', 'zoom-dir' + (dir === d.id ? ' active' : ''), d.label);
        b.type = 'button';
        b.title = d.id === 'in' ? 'Acerca la c\u00E1mara en este punto' : 'Empieza cerca y se aleja suavemente en este punto';
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          p.dir = d.id;
          persist();
          refreshControls();
          rebuildPreview();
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
        refreshControls();
        rebuildPreview();
      });
      head.appendChild(del);
      item.appendChild(head);

      const body = el('div', 'zoom-item-body');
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
        const marker = ui.studioScaler.querySelector('.zoom-marker[data-idx="' + i + '"] .zm-text');
        if (marker) marker.textContent = (dir === 'out' ? '\u2212' : '') + p.zoom.toFixed(1) + '\u00D7';
        const card = ui.timelineCards.querySelector('.tl-card[data-idx="' + i + '"] b');
        if (card) card.textContent = p.zoom.toFixed(1) + '\u00D7';
        ui.studioScaler.querySelectorAll('.zoom-marker').forEach((m, mi) => {
          m.classList.toggle('selected', mi === selectedZoom);
        });
        list.querySelectorAll('.zoom-item').forEach((it, ii) => it.classList.toggle('selected', ii === selectedZoom));
        updateStudioInfo();
      });
      body.appendChild(range);
      body.appendChild(val);
      item.appendChild(body);
      item.addEventListener('click', () => {
        if (selectedZoom === i) return;
        selectedZoom = i;
        refreshControls();
        rebuildPreview();
      });
      list.appendChild(item);
    });
  }

  function renderTimeline() {
    if (!ui.timeline) return;
    const s = state.settings;
    const pts = s.zoomPoints || [];
    ui.timeline.classList.toggle('hidden', s.kind !== 'video');
    if (s.kind !== 'video') return;
    ui.timelineText.textContent =
      s.duration +
      ' s \u00B7 scroll completo' +
      (pts.length ? ' \u00B7 ' + pts.length + (pts.length === 1 ? ' zoom' : ' zooms') : '');
    const cards = ui.timelineCards;
    cards.innerHTML = '';
    if (!pts.length) {
      cards.appendChild(el('div', 'tl-empty', 'Haz clic en la vista previa para a\u00F1adir un punto de zoom'));
      return;
    }
    pts.forEach((p, i) => {
      const { fy } = zoomPointXY(p);
      const dir = p.dir === 'out' ? 'out' : 'in';
      const card = el(
        'button',
        'tl-card' + (selectedZoom === i ? ' selected' : '') + (dir === 'out' ? ' out' : '')
      );
      card.type = 'button';
      card.setAttribute('data-idx', String(i));
      card.style.left = Math.min(93, Math.max(7, fy * 100)) + '%';
      card.appendChild(el('span', 'tl-card-title', 'Zoom'));
      const meta = el('span', 'tl-card-meta');
      meta.appendChild(el('b', '', Number(p.zoom).toFixed(1) + '\u00D7'));
      meta.appendChild(document.createTextNode(' \u00B7 ' + (dir === 'out' ? 'Alejar' : 'Acercar')));
      card.appendChild(meta);
      card.appendChild(el('span', 'tl-card-num', String(i + 1)));
      card.addEventListener('click', () => {
        selectedZoom = i;
        refreshControls();
        rebuildPreview();
      });
      cards.appendChild(card);
    });
  }

  function updateStudioInfo() {
    const s = state.settings;
    let text = '';
    let disabled = false;
    if (s.kind === 'video') {
      const d = videoDims();
      const count = (s.zoomPoints || []).length;
      text =
        'Video ' +
        s.aspect +
        ' · ' +
        d.w +
        '×' +
        d.h +
        ' · ' +
        s.fps +
        ' fps · ' +
        s.duration +
        ' s · ' +
        (count ? count + (count === 1 ? ' zoom' : ' zooms') : 'sin zoom');
      disabled = !currentFormat();
      if (disabled) text = 'Este entorno no soporta grabación de video';
    } else if (s.mode === 'window') {
      text = 'Captura de ventana · parte principal del documento';
    } else if (s.mode === 'full') {
      text = 'Documento completo';
    } else if (state.crop && state.crop.w >= 24 && state.crop.h >= 24) {
      text = 'Recorte seleccionado: ' + Math.round(state.crop.w) + ' × ' + Math.round(state.crop.h) + ' px';
    } else {
      text = 'Arrastra un recuadro sobre la vista previa para elegir el área a capturar';
      disabled = true;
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
    const scroll = ui.studioScroll;
    ui.studioScaler.innerHTML = '';
    const poster = buildPoster();
    ui.studioScaler.appendChild(poster);
    if (state.settings.kind === 'video') {
      attachZoomLayer(poster);
    } else {
      layoutPoster(poster);
      if (state.settings.mode === 'crop') attachCropLayer(poster);
    }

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
    render(editorEl.value);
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
    overlay.classList.add('hidden');
    if (studioBuilt) {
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
    ui.captureView.classList.add('hidden');
    ui.captureView.classList.remove('video-mode');
    ui.captureStage.innerHTML = '';
    ui.studio.classList.remove('hidden');
    ui.captureClose.classList.add('hidden');
    capturing = false;
    btnImage.disabled = false;
    ui.studioSave.disabled = false;
    updateStudioInfo();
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

    const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const rampIn = clampN(duration * 0.09, 0.6, 1.0);
    const hold = clampN(duration * 0.1, 0.9, 1.4);
    const rampOut = clampN(duration * 0.1, 0.7, 1.1);

    const points = (s.zoomPoints || []).map((p) => {
      const { fx, fy } = zoomPointXY(p);
      const sf = D > 0 ? Math.min(1, Math.max(0, (topPad + fy * winH - dims.h / 2) / D)) : fy;
      const screenY = topPad + fy * winH - sf * D;
      return {
        zoom: Math.min(2.6, Math.max(1.1, Number(p.zoom) || 1.6)),
        trigger: timeAtProgress(sf),
        dir: p.dir === 'out' ? 'out' : 'in',
        ax: Math.min(dims.w, Math.max(0, winX + fx * winW)),
        ay: Math.min(dims.h, Math.max(0, screenY))
      };
    });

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
      rampIn,
      hold,
      rampOut
    };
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
    const { dims, duration, ease } = plan;
    const progress = ease(Math.min(1, Math.max(0, t / duration)));
    ctx.save();
    drawVideoBackground(ctx, plan, t);

    let zoom = 1;
    let wSum = 0;
    let ax = 0;
    let ay = 0;
    for (const p of plan.points) {
      const d = p.dir === 'out' ? p.trigger - t : t - p.trigger;
      let k = 0;
      if (d >= 0 && d <= plan.rampIn) k = d / plan.rampIn;
      else if (d > plan.rampIn && d <= plan.rampIn + plan.hold) k = 1;
      else if (d > plan.rampIn + plan.hold && d <= plan.rampIn + plan.hold + plan.rampOut) {
        k = 1 - (d - plan.rampIn - plan.hold) / plan.rampOut;
      }
      if (k > 0) {
        const x = Math.min(1, Math.max(0, k));
        const smooth = x * x * x * (x * (x * 6 - 15) + 10);
        const z = 1 + (p.zoom - 1) * smooth;
        const w = Math.max(0.0001, z - 1);
        if (z > zoom) zoom = z;
        ax += (p.ax - dims.w / 2) * w;
        ay += (p.ay - dims.h / 2) * w;
        wSum += w;
      }
    }

    if (wSum > 0) {
      ax = dims.w / 2 + ax / wSum;
      ay = dims.h / 2 + ay / wSum;
    } else {
      ax = dims.w / 2;
      ay = dims.h / 2;
    }

    if (zoom > 1.001) {
      ctx.translate(ax, ay);
      ctx.scale(zoom, zoom);
      ctx.translate(-ax, -ay);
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
    ctx.restore();
  }

  function updateRecordProgress(elapsed, total) {
    const pct = Math.min(100, Math.round((elapsed / total) * 100));
    ui.recordFill.style.width = pct + '%';
    ui.captureText.textContent =
      'Grabando video\u2026 ' + Math.min(elapsed, total).toFixed(1) + ' s / ' + total + ' s';
  }

  async function startVideo() {
    if (capturing || !studioBuilt) return;
    const fmt = currentFormat();
    if (!fmt) return;
    const s = state.settings;

    capturing = true;
    recordingCanceled = false;
    currentRecorder = null;
    ui.studioSave.disabled = true;
    ui.studio.classList.add('hidden');
    ui.captureView.classList.remove('hidden');
    ui.captureView.classList.add('video-mode');
    ui.captureClose.classList.add('hidden');
    ui.captureStage.innerHTML = '';
    resetCapturePill();
    ui.capturePill.classList.add('recording');
    ui.recordTrack.classList.remove('hidden');
    showCapturePill('Preparando video\u2026', false);

    try {
      const windowCanvas = await renderWindowCanvas();

      let bgImg = null;
      if (s.bgType === 'image' && s.imageId) {
        const bg = backgrounds.find((b) => b.id === s.imageId);
        if (bg) bgImg = await loadImageElement(bg.dataUrl);
      }

      const dims = videoDims();
      const out = document.createElement('canvas');
      out.id = 'video-preview';
      out.width = dims.w;
      out.height = dims.h;
      ui.captureStage.appendChild(out);
      const ctx = out.getContext('2d');

      const plan = buildVideoPlan(out, windowCanvas, bgImg);
      drawVideoFrame(ctx, plan, 0);
      await nextFrames();

      const stream = out.captureStream(plan.fps);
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
      showCapturePill('Grabando video\u2026 0.0 s / ' + plan.duration + ' s', true);

      await new Promise((resolve) => {
        const tick = () => {
          if (recordingCanceled) {
            resolve();
            return;
          }
          const elapsed = (performance.now() - startedAt) / 1000;
          if (elapsed >= plan.duration) {
            drawVideoFrame(ctx, plan, plan.duration);
            updateRecordProgress(plan.duration, plan.duration);
            resolve();
            return;
          }
          drawVideoFrame(ctx, plan, elapsed);
          updateRecordProgress(elapsed, plan.duration);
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
          blob = await window.ysFixWebmDuration(blob, Math.round(plan.duration * 1000));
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
  btnPreview.addEventListener('click', () => setMode('preview'));
  btnEdit.addEventListener('click', () => setMode('edit'));
  btnSave.addEventListener('click', save);
  btnImage.addEventListener('click', openStudio);

  editorEl.addEventListener('input', () => {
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
          refreshDirty();
        }
      }
      if (mode === 'preview') render(incoming);
      refreshDirty();
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
