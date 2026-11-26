// Markup on top of the screenshot: shapes, text, numbered markers, redaction
// and crop, with undo. Nothing touches the screenshot's pixels until export -
// the document is a list of shapes plus an optional crop rectangle, and the
// undo history is a list of snapshots of that.
import {
  FONT, RECTS, bounds, dragOut, el, handles, hitPath, norm, paint, rectHandles,
  resize, resizeRect, strokeWidth, svg as shapeNodes, textLayout, translate,
} from './shapes.js';

const KEYS = { r: 'rect', o: 'ellipse', l: 'line', a: 'arrow', p: 'pen', t: 'text', n: 'step', b: 'redact', c: 'crop' };
const CURSORS = {
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', p1: 'crosshair', p2: 'crosshair',
};
const NUDGE = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
const PREFS = 'markup';

const loadPrefs = () => {
  try {
    return JSON.parse(localStorage.getItem(PREFS)) || {};
  } catch {
    return {};
  }
};

export function createEditor({ stage, ink, textbox, toolbar, scroller, src, ratio, onChange }) {
  const width = src.naturalWidth;
  const height = src.naturalHeight;
  const env = { ratio };
  const full = { x: 0, y: 0, w: width, h: height };
  const part = (id) => ink.querySelector(`#${id}`);
  const [clip, items, shade, ui] = ['clip-rect', 'items', 'shade', 'ui'].map(part);
  const shot = part('shot');
  for (const [k, v] of Object.entries({ href: src.src, width, height })) shot.setAttribute(k, v);

  const prefs = loadPrefs();
  let tool = Object.values(KEYS).includes(prefs.tool) && prefs.tool !== 'crop' ? prefs.tool : 'rect';
  let color = prefs.color || '#ff3b30';
  let size = [0, 1, 2].includes(prefs.size) ? prefs.size : 1;
  const savePrefs = () => {
    try {
      localStorage.setItem(PREFS, JSON.stringify({ tool, color, size }));
    } catch {}
  };

  let doc = { items: [], crop: null };
  const history = [JSON.stringify(doc)];
  let at = 0;
  let nextId = 1;

  let active = false; // toolbar open, shapes can be picked up
  let selected = null; // id
  let drag = null; // pointer gesture in progress
  let editing = null; // { id } of the text being typed
  let cropDraft = null; // crop rectangle while the crop tool is out
  let toolBeforeCrop = tool;
  let nudged = false;

  const find = (id) => doc.items.find((it) => it.id === id) || null;
  const sel = () => find(selected);
  const view = () => (cropDraft ? full : doc.crop || full);
  const scale = () => view().w / stage.clientWidth; // image px per screen px

  function point(e) {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ink.getScreenCTM().inverse());
    return { x: p.x, y: p.y };
  }

  // History

  function commit() {
    const snap = JSON.stringify(doc);
    if (snap === history[at]) return;
    history.splice(at + 1, Infinity, snap);
    at = history.length - 1;
    onChange();
  }

  function restore() {
    doc = JSON.parse(history[at]);
    if (!sel()) selected = null;
    onChange();
    render();
  }

  function undo() {
    if (drag || cropDraft) return;
    finishText();
    commit(); // a nudge still waiting for its key to come up
    if (at === 0) return;
    at--;
    restore();
  }

  function redo() {
    if (drag || cropDraft || at === history.length - 1) return;
    at++;
    restore();
  }

  function add(it) {
    it.id = nextId++;
    doc.items.push(it);
    return it;
  }

  function remove(id) {
    doc.items = doc.items.filter((it) => it.id !== id);
    if (selected === id) selected = null;
  }

  // Drawing

  let queued = false;
  function render() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(draw);
  }

  function draw() {
    queued = false;
    const v = view();
    // At the size it had on the page, which on the screen it came from is one
    // image pixel per device pixel.
    stage.style.width = `${v.w / ratio}px`;
    stage.style.aspectRatio = `${v.w} / ${v.h}`;
    ink.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
    ink.classList.toggle('editing', active);
    ink.dataset.tool = tool;
    const k = scale();
    for (const [a, val] of Object.entries({ x: v.x, y: v.y, width: v.w, height: v.h, rx: 6 * k })) clip.setAttribute(a, val);

    const pickable = active && !cropDraft;
    items.replaceChildren(
      ...doc.items.map((it) => {
        const g = el('g', { 'data-id': it.id });
        g.append(...shapeNodes(it, env));
        if (pickable && it.id !== editing?.id) g.append(hitNode(it, k));
        return g;
      })
    );
    drawUi(k);
    placeTextbox();
    syncToolbar();
  }

  function hitNode(it, k) {
    const d = hitPath(it, env);
    if (d) {
      return el('path', {
        d,
        class: 'hit',
        fill: 'none',
        stroke: 'transparent',
        'stroke-width': Math.max(strokeWidth(it, ratio), 14 * k),
        'pointer-events': 'stroke',
      });
    }
    const b = bounds(it, ratio);
    const pad = it.type === 'redact' ? 0 : 4 * k;
    return el('rect', {
      class: 'hit',
      x: b.x - pad,
      y: b.y - pad,
      width: b.w + 2 * pad,
      height: b.h + 2 * pad,
      fill: 'transparent',
      'pointer-events': 'all',
    });
  }

  // Edge handles crowd the corner ones on a small box, so they go first.
  function fit(hs, b, k) {
    return hs.filter(({ name }) => !(
      ((name === 'n' || name === 's') && b.w / k < 40) || ((name === 'e' || name === 'w') && b.h / k < 40)
    ));
  }

  const handleNode = (h, k) => el('circle', {
    class: 'handle',
    cx: h.x,
    cy: h.y,
    r: 5 * k,
    'data-handle': h.name,
    style: `cursor: ${CURSORS[h.name]}`,
  });

  const outline = (b, k, pad = 4 * k) => el('rect', {
    class: 'outline',
    x: b.x - pad,
    y: b.y - pad,
    width: b.w + 2 * pad,
    height: b.h + 2 * pad,
  });

  function drawUi(k) {
    shade.replaceChildren();
    ui.replaceChildren();
    if (cropDraft) {
      const c = cropDraft;
      shade.append(el('path', {
        class: 'shade',
        'fill-rule': 'evenodd',
        d: `M0 0H${width}V${height}H0Z M${c.x} ${c.y}h${c.w}v${c.h}h${-c.w}Z`,
      }));
      const frame = { x: c.x, y: c.y, width: c.w, height: c.h };
      ui.append(el('rect', { class: 'crop-frame under', ...frame }), el('rect', { class: 'crop-frame', ...frame }));
      if (!isFull(c)) ui.append(el('rect', { class: 'crop-body', 'data-crop-body': '', ...frame }));
      ui.append(...fit(rectHandles(c), c, k).map((h) => handleNode(h, k)));
      return;
    }
    const it = active && sel();
    if (!it) return;
    if (editing?.id === it.id) {
      const b = bounds(it, ratio);
      ui.append(outline({ ...b, w: Math.max(b.w, textLayout(it, ratio).size * 0.5) }, k));
      return;
    }
    if (!['rect', 'redact', 'line', 'arrow'].includes(it.type)) ui.append(outline(bounds(it, ratio), k, it.type === 'ellipse' ? 0 : 4 * k));
    ui.append(...fit(handles(it), bounds(it, ratio), k).map((h) => handleNode(h, k)));
  }

  // Toolbar

  const q = (s) => toolbar.querySelector(s);
  const qa = (s) => [...toolbar.querySelectorAll(s)];

  function syncToolbar() {
    for (const b of qa('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === tool);
    const it = sel();
    const c = it ? it.color : color;
    const s = it && it.type !== 'redact' ? it.s : size; // a redaction has no size
    let preset = false;
    for (const b of qa('[data-color]')) {
      const on = b.dataset.color === c;
      preset ||= on;
      b.setAttribute('aria-pressed', on);
    }
    const custom = q('#custom-color');
    custom.parentElement.setAttribute('aria-pressed', !preset);
    custom.parentElement.style.setProperty('--swatch', preset ? '' : c);
    if (!preset) custom.value = c;
    for (const b of qa('[data-size]')) b.setAttribute('aria-pressed', +b.dataset.size === s);
    q('#undo').disabled = at === 0 || !!cropDraft;
    q('#redo').disabled = at === history.length - 1 || !!cropDraft;
    q('#delete').disabled = !it;
    q('#style-group').hidden = !!cropDraft;
    q('#crop-group').hidden = !cropDraft;
    if (cropDraft) q('#crop-size').textContent = `${Math.round(cropDraft.w)} x ${Math.round(cropDraft.h)}`;
  }

  function setTool(t) {
    finishText();
    if (t === 'crop') return cropDraft ? applyCrop() : enterCrop();
    if (cropDraft) applyCrop();
    // A colour picked after switching tools is meant for the next shape, not
    // for whatever was drawn last and is still selected.
    if (t !== tool) selected = null;
    tool = t;
    savePrefs();
    render();
  }

  // Applies to the selected shape too, the way the macOS markup tools do.
  function setStyle(patch, final = true) {
    if ('color' in patch) color = patch.color;
    if ('s' in patch) size = patch.s;
    savePrefs();
    const it = sel();
    if (it) Object.assign(it, it.type === 'redact' ? { color: patch.color ?? it.color } : patch);
    if (final) commit();
    render();
  }

  qa('[data-tool]').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  qa('[data-color]').forEach((b) => (b.onclick = () => setStyle({ color: b.dataset.color })));
  qa('[data-size]').forEach((b) => (b.onclick = () => setStyle({ s: +b.dataset.size })));
  q('#custom-color').oninput = (e) => setStyle({ color: e.target.value }, false);
  q('#custom-color').onchange = (e) => setStyle({ color: e.target.value });
  q('#undo').onclick = undo;
  q('#redo').onclick = redo;
  q('#delete').onclick = () => deleteSelected();
  q('#crop-reset').onclick = () => {
    cropDraft = { ...full };
    render();
  };
  q('#crop-cancel').onclick = () => cancelCrop();
  q('#crop-apply').onclick = () => applyCrop();

  function deleteSelected() {
    if (!sel() || drag) return;
    remove(selected);
    commit();
    render();
  }

  // Crop

  const isFull = (r) => r.x <= 0 && r.y <= 0 && r.x + r.w >= width && r.y + r.h >= height;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  function clampRect(r) {
    const x = clamp(r.x, 0, width);
    const y = clamp(r.y, 0, height);
    return { x, y, w: clamp(r.x + r.w, 0, width) - x, h: clamp(r.y + r.h, 0, height) - y };
  }

  // Keeps what was on screen on screen when the view switches between the
  // cropped area and the whole image.
  function scrollToImage(y) {
    const top = stage.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = top + y / scale() - 20;
  }

  function enterCrop() {
    toolBeforeCrop = tool;
    tool = 'crop';
    selected = null;
    cropDraft = { ...(doc.crop || full) };
    draw();
    if (doc.crop) scrollToImage(doc.crop.y);
  }

  function leaveCrop() {
    cropDraft = null;
    tool = toolBeforeCrop;
    draw();
    if (doc.crop) scroller.scrollTo(0, 0);
  }

  function applyCrop() {
    const x = Math.round(cropDraft.x);
    const y = Math.round(cropDraft.y);
    const r = { x, y, w: Math.round(cropDraft.x + cropDraft.w) - x, h: Math.round(cropDraft.y + cropDraft.h) - y };
    if (r.w >= 8 && r.h >= 8) doc.crop = isFull(r) ? null : r;
    commit();
    leaveCrop();
  }

  function cancelCrop() {
    leaveCrop();
  }

  // Text

  function placeTextbox() {
    const it = editing && find(editing.id);
    textbox.hidden = !it;
    if (!it) return;
    const l = textLayout(it, ratio);
    const v = view();
    const k = scale();
    const fs = l.size / k;
    Object.assign(textbox.style, {
      left: `${(it.x - v.x) / k}px`,
      top: `${(it.y - v.y) / k}px`,
      font: `600 ${fs}px/${l.lh / k}px ${FONT}`,
      width: `${l.w / k + fs}px`,
      height: `${l.h / k}px`,
      caretColor: it.color,
    });
    textbox.scrollLeft = 0;
  }

  function edit(it) {
    editing = { id: it.id };
    selected = it.id;
    textbox.value = it.text;
    draw();
    textbox.focus({ preventScroll: true });
    textbox.setSelectionRange(it.text.length, it.text.length);
  }

  function startText(p) {
    const lh = textLayout({ text: '', s: size, y: 0 }, ratio).lh;
    edit(add({ type: 'text', color, s: size, x: p.x, y: p.y - lh / 2, text: '' }));
  }

  function finishText() {
    if (!editing) return;
    const it = find(editing.id);
    editing = null;
    textbox.hidden = true;
    if (it) {
      it.text = it.text.replace(/\s+$/, '');
      if (!it.text) remove(it.id);
    }
    commit(); // nothing to record when an empty box is thrown away
    render();
  }

  textbox.addEventListener('input', () => {
    const it = editing && find(editing.id);
    if (!it) return;
    it.text = textbox.value;
    draw();
  });
  textbox.addEventListener('keydown', (e) => {
    e.stopPropagation(); // typing is not a shortcut
    if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Escape') {
      e.preventDefault();
      finishText();
    }
  });
  textbox.addEventListener('blur', finishText);

  // Pointer

  ink.addEventListener('pointerdown', (e) => {
    if (!active || e.button !== 0) return;
    e.preventDefault();
    if (editing) return finishText(); // a click away only closes the text box
    // A toolbar button keeps focus otherwise, and Space or Enter would press it.
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
    const p = point(e);
    const k = scale();
    const handle = e.target.closest('[data-handle]')?.dataset.handle;
    const hit = e.target.closest('[data-id]');
    ink.setPointerCapture(e.pointerId);
    ink.style.cursor = getComputedStyle(e.target).cursor;

    if (cropDraft) {
      const orig = { ...cropDraft };
      if (handle) drag = { kind: 'crop-resize', handle, orig };
      else if (e.target.closest('[data-crop-body]')) drag = { kind: 'crop-move', p, orig };
      else drag = { kind: 'crop-new', p, orig };
      return;
    }
    if (handle && sel()) {
      drag = { kind: 'resize', handle, orig: structuredClone(sel()) };
      return;
    }
    if (hit) {
      selected = +hit.dataset.id;
      drag = { kind: 'move', p, orig: structuredClone(sel()), k };
      render();
      return;
    }
    selected = null;
    if (tool === 'text') {
      drag = { kind: 'text', p };
    } else if (tool === 'step') {
      const n = Math.max(0, ...doc.items.filter((it) => it.type === 'step').map((it) => it.n)) + 1;
      const it = add({ type: 'step', color, s: size, x: p.x, y: p.y, n });
      selected = it.id;
      drag = { kind: 'move', p, orig: structuredClone(it), k, created: true };
    } else {
      const it = add({ type: tool, color, s: size, ...(tool === 'pen' ? { points: [[p.x, p.y]] } : dragOut(tool, p, p)) });
      drag = { kind: 'draw', p, item: it, k };
    }
    render();
  });

  ink.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = point(e);
    const it = sel();
    switch (drag.kind) {
      case 'draw': {
        const d = drag.item;
        if (d.type === 'pen') {
          for (const ce of e.getCoalescedEvents?.() || [e]) {
            const c = point(ce);
            const [lx, ly] = d.points.at(-1);
            if (Math.hypot(c.x - lx, c.y - ly) >= 1.5 * drag.k) d.points.push([c.x, c.y]);
          }
        } else {
          Object.assign(d, dragOut(d.type, drag.p, p, e.shiftKey));
        }
        break;
      }
      case 'move': {
        const dx = p.x - drag.p.x;
        const dy = p.y - drag.p.y;
        if (!drag.moved && Math.hypot(dx, dy) < 3 * drag.k) return;
        drag.moved = true;
        Object.assign(it, translate(drag.orig, dx, dy));
        break;
      }
      case 'resize':
        Object.assign(it, resize(drag.orig, drag.handle, p, e.shiftKey));
        break;
      case 'crop-resize':
        cropDraft = clampRect(resizeRect(drag.orig, drag.handle, p));
        break;
      case 'crop-move': {
        const o = drag.orig;
        cropDraft = { ...o, x: clamp(o.x + p.x - drag.p.x, 0, width - o.w), y: clamp(o.y + p.y - drag.p.y, 0, height - o.h) };
        break;
      }
      case 'crop-new':
        if (Math.hypot(p.x - drag.p.x, p.y - drag.p.y) < 3 * scale()) return;
        cropDraft = clampRect(norm(dragOut('rect', drag.p, p, e.shiftKey)));
        break;
    }
    render();
  });

  function endDrag(e) {
    if (!drag) return;
    const d = drag;
    drag = null;
    ink.style.cursor = '';
    if (ink.hasPointerCapture(e.pointerId)) ink.releasePointerCapture(e.pointerId);
    const it = sel();
    switch (d.kind) {
      case 'draw': {
        const s = d.item;
        const tiny = 3 * d.k;
        const small = RECTS.includes(s.type)
          ? Math.abs(s.w) < tiny && Math.abs(s.h) < tiny
          : s.type !== 'pen' && Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < tiny;
        if (small) {
          remove(s.id);
        } else {
          if (RECTS.includes(s.type)) Object.assign(s, norm(s));
          selected = s.id;
          commit();
        }
        break;
      }
      case 'move':
        if (d.moved || d.created) commit();
        else if (tool === 'text' && it?.type === 'text') edit(it);
        break;
      case 'resize':
        if (RECTS.includes(it.type)) Object.assign(it, norm(it));
        commit();
        break;
      case 'text':
        startText(d.p);
        break;
    }
    render();
  }

  function cancelDrag() {
    const d = drag;
    drag = null;
    ink.style.cursor = '';
    if (d.kind === 'draw') remove(d.item.id);
    else if (d.kind === 'move' && d.created) remove(d.orig.id);
    else if (d.kind === 'move' || d.kind === 'resize') Object.assign(sel(), d.orig);
    else if (d.kind.startsWith('crop')) cropDraft = d.orig;
    render();
  }

  ink.addEventListener('pointerup', endDrag);
  ink.addEventListener('pointercancel', endDrag);
  // Pointer capture makes the SVG itself the target of the click, but the
  // first click of the two has already selected whatever was under it.
  ink.addEventListener('dblclick', () => {
    const it = active && !cropDraft && !editing && sel();
    if (it?.type === 'text') edit(it);
  });

  new ResizeObserver(render).observe(stage);

  // Keyboard, fed by the page so it can keep copy and save for itself.
  function key(e) {
    const k = e.key.toLowerCase();
    const mod = e.metaKey || e.ctrlKey;
    if (mod && k === 'z') {
      e.shiftKey ? redo() : undo();
      return true;
    }
    if (mod && k === 'y') {
      redo();
      return true;
    }
    if (mod || e.altKey) return false;
    if (k === 'e') {
      setActive(!active);
      return true;
    }
    if (KEYS[k]) {
      setActive(true);
      setTool(KEYS[k]);
      return true;
    }
    if (!active) return false;
    if (k === 'escape') {
      if (drag) cancelDrag();
      else if (cropDraft) cancelCrop();
      else if (selected) {
        selected = null;
        render();
      } else setActive(false);
      return true;
    }
    if (k === 'enter') {
      if (cropDraft) applyCrop();
      else if (sel()?.type === 'text') edit(sel());
      else return false;
      return true;
    }
    if ((k === 'backspace' || k === 'delete') && sel()) {
      deleteSelected();
      return true;
    }
    if (NUDGE[k] && sel() && !drag) {
      const step = (e.shiftKey ? 10 : 1) * ratio;
      Object.assign(sel(), translate(sel(), NUDGE[k][0] * step, NUDGE[k][1] * step));
      nudged = true;
      render();
      return true;
    }
    return false;
  }

  // A held arrow key is one move in the history, not one per repeat.
  function keyup(e) {
    if (nudged && e.key.startsWith('Arrow')) {
      nudged = false;
      commit();
    }
  }

  function setActive(on) {
    if (active === on) return;
    if (!on) {
      finishText();
      if (cropDraft) applyCrop();
      selected = null;
    }
    active = on;
    toolbar.hidden = !on;
    onChange();
    render();
  }

  const edited = () => doc.items.length > 0 || !!doc.crop;

  // The marked up image, or null when there is nothing on it.
  async function flatten() {
    finishText();
    if (cropDraft) applyCrop();
    commit();
    if (!edited()) return null;
    const r = doc.crop || full;
    const canvas = new OffscreenCanvas(r.w, r.h);
    const g = canvas.getContext('2d');
    g.translate(-r.x, -r.y);
    g.drawImage(src, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    for (const it of doc.items) paint(g, it, env);
    return canvas.convertToBlob({ type: 'image/png' });
  }

  draw();
  return {
    get active() {
      return active;
    },
    setActive,
    key,
    keyup,
    flatten,
    edited,
    size: () => doc.crop || full,
    snapshot: () => history[at],
  };
}
