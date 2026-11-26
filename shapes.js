// Annotation shapes, in image pixel coordinates.
//
// Every shape is described as a short list of drawing operations, and that one
// list is drawn twice: into the SVG on screen and onto a canvas for export.
// Both end up in Skia with the same path data and the same fonts, so what you
// see while editing is what gets copied.

export const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

// Small / medium / large, in CSS pixels of the captured page. Multiplied by
// the capture's pixels per CSS pixel, so a mark has the same weight next to
// the UI it points at whichever screen the capture came from.
const STROKE = [2, 4, 7];
const TEXT = [14, 20, 30];
const STEP = [10, 13, 17]; // marker radius

const measure = new OffscreenCanvas(1, 1).getContext('2d');
const n = (v) => Math.round(v * 100) / 100; // keeps path strings short

export const RECTS = ['rect', 'ellipse', 'redact'];

export const norm = (r) => ({
  x: Math.min(r.x, r.x + r.w),
  y: Math.min(r.y, r.y + r.h),
  w: Math.abs(r.w),
  h: Math.abs(r.h),
});

// White or black, whichever reads better on top of `hex`.
export function contrast(hex) {
  const v = parseInt(hex.slice(1), 16);
  const [r, g, b] = [v >> 16, (v >> 8) & 255, v & 255].map((c) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? '#000000' : '#ffffff';
}

export const strokeWidth = (it, ratio) => STROKE[it.s] * ratio;

// Lines are laid out here rather than left to SVG and canvas, so both put
// every baseline in the same place - and so does the textarea used for typing,
// which centres the font's ascent and descent in each line box the same way.
export function textLayout(it, ratio) {
  const size = TEXT[it.s] * ratio;
  const font = `600 ${n(size)}px ${FONT}`;
  measure.font = font;
  const m = measure.measureText('M');
  const lh = size * 1.25;
  const base = (lh - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent;
  const lines = it.text.split('\n').map((t, i) => ({ t, y: it.y + i * lh + base, w: measure.measureText(t).width }));
  return { font, size, lh, lines, w: Math.max(...lines.map((l) => l.w)), h: lines.length * lh };
}

const rectPath = ({ x, y, w, h }) => `M${n(x)} ${n(y)}h${n(w)}v${n(h)}h${n(-w)}Z`;

function ellipsePath({ x, y, w, h }) {
  const rx = n(w / 2);
  const ry = n(h / 2);
  const cy = n(y + h / 2);
  return `M${n(x)} ${cy}a${rx} ${ry} 0 1 0 ${n(w)} 0a${rx} ${ry} 0 1 0 ${n(-w)} 0Z`;
}

const circlePath = (cx, cy, r) => ellipsePath({ x: cx - r, y: cy - r, w: 2 * r, h: 2 * r });

// Quadratic curves through the midpoints, which smooths the jitter of a hand
// drawn line without pulling it away from where the pointer went.
function penPath(pts) {
  const [x0, y0] = pts[0];
  let d = `M${n(x0)} ${n(y0)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    d += `Q${n(x)} ${n(y)} ${n((x + nx) / 2)} ${n((y + ny) / 2)}`;
  }
  const [lx, ly] = pts[pts.length - 1];
  return `${d}L${n(lx)} ${n(ly)}`; // a single point still draws a dot
}

// A filled head with swept back barbs. The shaft stops inside the head so its
// round cap never pokes out past the barbs.
function arrowOps(it, sw, ratio) {
  const dx = it.x2 - it.x1;
  const dy = it.y2 - it.y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  let head = sw * 2.5 + 9 * ratio;
  head = Math.min(head, len * 0.75);
  const half = head * 0.62;
  const at = (back, side) => `${n(it.x2 - ux * back - uy * side)} ${n(it.y2 - uy * back + ux * side)}`;
  return [
    { d: `M${n(it.x1)} ${n(it.y1)}L${at(head * 0.6, 0)}`, stroke: it.color, width: sw },
    {
      d: `M${n(it.x2)} ${n(it.y2)}L${at(head, half)}L${at(head * 0.78, 0)}L${at(head, -half)}Z`,
      fill: it.color,
      stroke: it.color,
      width: sw * 0.5,
    },
  ];
}

export function ops(it, env) {
  const sw = strokeWidth(it, env.ratio);
  switch (it.type) {
    case 'rect':
      return [{ d: rectPath(norm(it)), stroke: it.color, width: sw }];
    case 'ellipse':
      return [{ d: ellipsePath(norm(it)), stroke: it.color, width: sw }];
    case 'line':
      return [{ d: `M${n(it.x1)} ${n(it.y1)}L${n(it.x2)} ${n(it.y2)}`, stroke: it.color, width: sw }];
    case 'arrow':
      return arrowOps(it, sw, env.ratio);
    case 'pen':
      return [{ d: penPath(it.points), stroke: it.color, width: sw }];
    case 'text': {
      const l = textLayout(it, env.ratio);
      const halo = contrast(it.color);
      return l.lines
        .filter((line) => line.t)
        .map((line) => ({ text: line.t, x: it.x, y: line.y, font: l.font, fill: it.color, halo, haloWidth: l.size * 0.16 }));
    }
    case 'step': {
      const r = STEP[it.s] * env.ratio;
      const label = String(it.n);
      const font = `700 ${n(r * (label.length > 1 ? 0.95 : 1.15))}px ${FONT}`;
      measure.font = font;
      const cap = measure.measureText(label).actualBoundingBoxAscent;
      const ink = contrast(it.color);
      return [
        { d: circlePath(it.x, it.y, r), fill: it.color, stroke: ink, width: r * 0.16 },
        { text: label, x: it.x, y: it.y + cap / 2, font, fill: ink, center: true },
      ];
    }
    case 'redact':
      // Solid, so nothing of what is underneath survives - a blur or mosaic
      // is still an average of the hidden pixels.
      return [{ d: rectPath(norm(it)), fill: it.color }];
  }
  return [];
}

export function paint(g, it, env) {
  for (const op of ops(it, env)) {
    g.save();
    if (op.d) {
      const p = new Path2D(op.d);
      if (op.fill) {
        g.fillStyle = op.fill;
        g.fill(p);
      }
      if (op.stroke) {
        g.strokeStyle = op.stroke;
        g.lineWidth = op.width;
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.stroke(p);
      }
    } else if (op.text) {
      g.font = op.font;
      g.textAlign = op.center ? 'center' : 'left';
      g.textBaseline = 'alphabetic';
      if (op.halo) {
        g.strokeStyle = op.halo;
        g.lineWidth = op.haloWidth;
        g.lineJoin = 'round';
        g.strokeText(op.text, op.x, op.y);
      }
      g.fillStyle = op.fill;
      g.fillText(op.text, op.x, op.y);
    }
    g.restore();
  }
}

const SVG = 'http://www.w3.org/2000/svg';
export function el(tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) node.setAttribute(k, v);
  return node;
}

// The same operations as `paint`, as SVG elements.
export function svg(it, env) {
  return ops(it, env).map((op) => {
    if (op.d) {
      return el('path', {
        d: op.d,
        fill: op.fill || 'none',
        stroke: op.stroke || 'none',
        'stroke-width': op.width,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      });
    }
    const t = el('text', {
      x: op.x,
      y: op.y,
      fill: op.fill,
      'text-anchor': op.center ? 'middle' : null,
      stroke: op.halo,
      'stroke-width': op.haloWidth,
      'stroke-linejoin': op.halo && 'round',
      'paint-order': op.halo && 'stroke',
      style: `font: ${op.font}; white-space: pre`,
    });
    t.textContent = op.text;
    return t;
  });
}

export function bounds(it, ratio) {
  switch (it.type) {
    case 'line':
    case 'arrow':
      return norm({ x: it.x1, y: it.y1, w: it.x2 - it.x1, h: it.y2 - it.y1 });
    case 'pen': {
      const xs = it.points.map((p) => p[0]);
      const ys = it.points.map((p) => p[1]);
      const pad = strokeWidth(it, ratio) / 2;
      const x = Math.min(...xs) - pad;
      const y = Math.min(...ys) - pad;
      return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
    }
    case 'text': {
      const l = textLayout(it, ratio);
      return { x: it.x, y: it.y, w: l.w, h: l.h };
    }
    case 'step': {
      const r = STEP[it.s] * ratio;
      return { x: it.x - r, y: it.y - r, w: 2 * r, h: 2 * r };
    }
  }
  return norm(it);
}

export function rectHandles({ x, y, w, h }) {
  const [cx, cy, x2, y2] = [x + w / 2, y + h / 2, x + w, y + h];
  return [
    ['nw', x, y], ['n', cx, y], ['ne', x2, y], ['e', x2, cy],
    ['se', x2, y2], ['s', cx, y2], ['sw', x, y2], ['w', x, cy],
  ].map(([name, hx, hy]) => ({ name, x: hx, y: hy }));
}

export function handles(it) {
  if (it.type === 'line' || it.type === 'arrow') {
    return [{ name: 'p1', x: it.x1, y: it.y1 }, { name: 'p2', x: it.x2, y: it.y2 }];
  }
  return RECTS.includes(it.type) ? rectHandles(norm(it)) : [];
}

export function resizeRect(o, name, p) {
  let [x1, y1, x2, y2] = [o.x, o.y, o.x + o.w, o.y + o.h];
  if (name.includes('w')) x1 = p.x;
  if (name.includes('e')) x2 = p.x;
  if (name.includes('n')) y1 = p.y;
  if (name.includes('s')) y2 = p.y;
  return norm({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
}

// Snaps `p` to the nearest 45 degrees around `a`.
export function snap(a, p) {
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(p.y - a.y, p.x - a.x) / step) * step;
  const len = Math.hypot(p.x - a.x, p.y - a.y);
  return { x: a.x + Math.cos(angle) * len, y: a.y + Math.sin(angle) * len };
}

// Geometry for a shape dragged out from `s` to `p`. Shift makes squares and
// circles, and keeps lines to 45 degree steps.
export function dragOut(type, s, p, shift) {
  if (type === 'line' || type === 'arrow') {
    const q = shift ? snap(s, p) : p;
    return { x1: s.x, y1: s.y, x2: q.x, y2: q.y };
  }
  let w = p.x - s.x;
  let h = p.y - s.y;
  if (shift) {
    const m = Math.max(Math.abs(w), Math.abs(h));
    w = (w < 0 ? -1 : 1) * m;
    h = (h < 0 ? -1 : 1) * m;
  }
  return { x: s.x, y: s.y, w, h };
}

export function resize(o, name, p, shift) {
  if (name === 'p1' || name === 'p2') {
    const fixed = name === 'p1' ? { x: o.x2, y: o.y2 } : { x: o.x1, y: o.y1 };
    const q = shift ? snap(fixed, p) : p;
    return name === 'p1' ? { x1: q.x, y1: q.y } : { x2: q.x, y2: q.y };
  }
  return resizeRect(norm(o), name, p);
}

export function translate(o, dx, dy) {
  switch (o.type) {
    case 'line':
    case 'arrow':
      return { x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy };
    case 'pen':
      return { points: o.points.map(([x, y]) => [x + dx, y + dy]) };
  }
  return { x: o.x + dx, y: o.y + dy };
}

// The path a pointer has to land on to pick a stroked shape up. Filled ones
// (text, markers, redactions) are picked up anywhere inside their bounds.
export function hitPath(it, env) {
  if (it.type === 'arrow') return `M${n(it.x1)} ${n(it.y1)}L${n(it.x2)} ${n(it.y2)}`;
  if (it.type === 'text' || it.type === 'step' || it.type === 'redact') return null;
  return ops(it, env)[0].d;
}
