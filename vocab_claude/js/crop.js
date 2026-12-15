// 照片裁剪：拖曳四個角框住要辨識的段落，同時把拍歪的頁面拉正（透視校正）
import { el } from './util.js';
import { loadBitmap } from './ocr.js';

const MAX_SRC = 3200;   // 原圖最長邊（避免手機記憶體不足）
const MAX_OUT = 3000;   // 裁剪後最長邊

function drawRotated(bitmap, quarter) {
  const w0 = bitmap.width, h0 = bitmap.height;
  const s = Math.min(1, MAX_SRC / Math.max(w0, h0));
  const w = Math.round(w0 * s), h = Math.round(h0 * s);
  const c = document.createElement('canvas');
  const rot = ((quarter % 4) + 4) % 4;
  c.width = rot % 2 ? h : w; c.height = rot % 2 ? w : h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((rot * Math.PI) / 2);
  ctx.drawImage(bitmap, -w / 2, -h / 2, w, h);
  return c;
}

// 解 8 元一次方程組：把輸出矩形的座標對應到照片上的四邊形
function homography(quad, W, H) {
  const dst = [[0, 0], [W, 0], [W, H], [0, H]];
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], { x: u, y: v } = quad[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return b.map((v, i) => v / A[i][i]);
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function warpQuad(src, quad) {
  const [tl, tr, br, bl] = quad;
  let W = Math.max(dist(tl, tr), dist(bl, br)), H = Math.max(dist(tl, bl), dist(tr, br));
  const s = Math.min(1, MAX_OUT / Math.max(W, H));
  W = Math.max(8, Math.round(W * s)); H = Math.max(8, Math.round(H * s));
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const octx = out.getContext('2d', { willReadFrequently: true });
  const axis = Math.abs(tl.y - tr.y) < 2 && Math.abs(bl.y - br.y) < 2 && Math.abs(tl.x - bl.x) < 2 && Math.abs(tr.x - br.x) < 2;
  if (axis) { // 一般矩形：直接裁
    octx.drawImage(src, tl.x, tl.y, tr.x - tl.x, bl.y - tl.y, 0, 0, W, H);
    return out;
  }
  const h = homography(quad, W, H);
  const sw = src.width, sh = src.height;
  const sd = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const img = octx.createImageData(W, H), od = img.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const den = h[6] * x + h[7] * y + 1;
      const u = (h[0] * x + h[1] * y + h[2]) / den, v = (h[3] * x + h[4] * y + h[5]) / den;
      const x0 = Math.min(sw - 2, Math.max(0, Math.floor(u))), y0 = Math.min(sh - 2, Math.max(0, Math.floor(v)));
      const ax = Math.min(1, Math.max(0, u - x0)), ay = Math.min(1, Math.max(0, v - y0));
      const p00 = (y0 * sw + x0) * 4, p01 = p00 + 4, p10 = p00 + sw * 4, p11 = p10 + 4;
      const o = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        od[o + c] = (sd[p00 + c] * (1 - ax) + sd[p01 + c] * ax) * (1 - ay) + (sd[p10 + c] * (1 - ax) + sd[p11 + c] * ax) * ay;
      }
      od[o + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

// 開啟裁剪畫面。回傳：裁好的 canvas；按「不用這張」回傳 null
export function openCropper(file) {
  return new Promise(async (resolve) => {
    const bitmap = await loadBitmap(file);
    let quarter = 0, src = drawRotated(bitmap, quarter), corners = [], scale = 1;

    const view = el('canvas', { class: 'crop-view' });
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'crop-svg');
    const shade = document.createElementNS(svgNS, 'path'); shade.setAttribute('class', 'crop-shade'); shade.setAttribute('fill-rule', 'evenodd');
    const poly = document.createElementNS(svgNS, 'polygon'); poly.setAttribute('class', 'crop-poly');
    svg.append(shade, poly);
    const handles = [0, 1, 2, 3].map((i) => {
      const g = document.createElementNS(svgNS, 'g'); g.setAttribute('class', 'crop-handle'); g.dataset.i = i;
      const hit = document.createElementNS(svgNS, 'circle'); hit.setAttribute('r', 26); hit.setAttribute('class', 'hit');
      const dot = document.createElementNS(svgNS, 'circle'); dot.setAttribute('r', 11); dot.setAttribute('class', 'dot');
      g.append(hit, dot); svg.append(g);
      return g;
    });
    const loupe = el('canvas', { class: 'crop-loupe', width: 240, height: 240, hidden: true });
    const stage = el('div', { class: 'crop-stage' }, view, svg, loupe);
    const busy = el('div', { class: 'crop-busy', hidden: true, text: '處理中…' });
    const onResize = () => layout();
    const close = (result) => { window.removeEventListener('resize', onResize); root.remove(); document.body.style.overflow = ''; resolve(result); };
    const done = el('button', { type: 'button', class: 'primary', text: '完成裁剪' });
    const root = el('div', { class: 'cropper', role: 'dialog', 'aria-modal': 'true', 'aria-label': '裁剪照片' },
      el('div', { class: 'crop-head' },
        el('div', {}, el('strong', { text: '裁剪照片' }), el('p', { text: '拖曳四個角，只框住要讀的段落。拍歪的頁面也會一起拉正。' })),
        el('button', { type: 'button', class: 'crop-x', text: '不用這張', onclick: () => close(null) })),
      stage,
      el('div', { class: 'crop-tools' },
        el('button', { type: 'button', text: '旋轉 90°', onclick: () => { quarter++; src = drawRotated(bitmap, quarter); reset(); layout(); } }),
        el('button', { type: 'button', text: '重設', onclick: () => { reset(); draw(); } }),
        el('button', { type: 'button', text: '使用整張', onclick: () => finish(true) }),
        done),
      busy);
    document.body.append(root);
    document.body.style.overflow = 'hidden';

    function reset() {
      const w = src.width, h = src.height, m = 0.04;
      corners = [{ x: w * m, y: h * m }, { x: w * (1 - m), y: h * m }, { x: w * (1 - m), y: h * (1 - m) }, { x: w * m, y: h * (1 - m) }];
    }
    function layout() {
      const box = stage.getBoundingClientRect();
      scale = Math.min((box.width - 24) / src.width, (box.height - 24) / src.height);
      const dw = Math.round(src.width * scale), dh = Math.round(src.height * scale);
      view.width = dw * (window.devicePixelRatio || 1); view.height = dh * (window.devicePixelRatio || 1);
      view.style.width = dw + 'px'; view.style.height = dh + 'px';
      view.getContext('2d').drawImage(src, 0, 0, view.width, view.height);
      svg.setAttribute('width', dw); svg.setAttribute('height', dh); svg.setAttribute('viewBox', `0 0 ${dw} ${dh}`);
      svg.style.width = dw + 'px'; svg.style.height = dh + 'px';
      draw();
    }
    function draw() {
      const pts = corners.map((c) => [c.x * scale, c.y * scale]);
      poly.setAttribute('points', pts.map((p) => p.join(',')).join(' '));
      const W = src.width * scale, H = src.height * scale;
      shade.setAttribute('d', `M0 0H${W}V${H}H0Z M${pts.map((p) => p.join(' ')).join(' L')}Z`);
      handles.forEach((g, i) => g.setAttribute('transform', `translate(${pts[i][0]},${pts[i][1]})`));
    }
    function showLoupe(i) {
      const c = corners[i], ctx = loupe.getContext('2d'), zoom = 3;
      const span = 120 / zoom / scale; // 放大鏡顯示 120px，放大 3 倍
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, loupe.width, loupe.height);
      ctx.drawImage(src, c.x - span / 2, c.y - span / 2, span, span, 0, 0, loupe.width, loupe.height);
      ctx.strokeStyle = '#F3EE5C'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(loupe.width / 2, 0); ctx.lineTo(loupe.width / 2, loupe.height); ctx.moveTo(0, loupe.height / 2); ctx.lineTo(loupe.width, loupe.height / 2); ctx.stroke();
      loupe.hidden = false;
      loupe.classList.toggle('right', c.x * scale < src.width * scale / 2);
    }
    let dragging = -1;
    svg.addEventListener('pointerdown', (e) => {
      const g = e.target.closest('.crop-handle');
      if (!g) return;
      dragging = Number(g.dataset.i);
      svg.setPointerCapture(e.pointerId);
      showLoupe(dragging);
      e.preventDefault();
    });
    svg.addEventListener('pointermove', (e) => {
      if (dragging < 0) return;
      const r = svg.getBoundingClientRect();
      corners[dragging] = {
        x: Math.min(src.width, Math.max(0, (e.clientX - r.left) / scale)),
        y: Math.min(src.height, Math.max(0, (e.clientY - r.top) / scale))
      };
      draw(); showLoupe(dragging);
    });
    const end = () => { dragging = -1; loupe.hidden = true; };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    // 鍵盤：Tab 到角點後用方向鍵微調
    handles.forEach((g, i) => {
      g.setAttribute('tabindex', '0'); g.setAttribute('role', 'slider'); g.setAttribute('aria-label', ['左上角', '右上角', '右下角', '左下角'][i]);
      g.addEventListener('keydown', (e) => {
        const step = (e.shiftKey ? 40 : 8) / scale, d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
        if (!d) return;
        e.preventDefault();
        corners[i] = { x: Math.min(src.width, Math.max(0, corners[i].x + d[0])), y: Math.min(src.height, Math.max(0, corners[i].y + d[1])) };
        draw();
      });
    });
    async function finish(whole) {
      busy.hidden = false;
      await new Promise((r) => setTimeout(r, 30));
      let out;
      if (whole) out = src;
      else {
        // 依照順時針順序整理四個角（使用者把角拖到交叉時也不會壞掉）
        const cx = corners.reduce((s, c) => s + c.x, 0) / 4, cy = corners.reduce((s, c) => s + c.y, 0) / 4;
        const sorted = [...corners].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
        const start = sorted.reduce((best, c, i) => (c.x + c.y < sorted[best].x + sorted[best].y ? i : best), 0);
        out = warpQuad(src, [0, 1, 2, 3].map((k) => sorted[(start + k) % 4]));
      }
      close(out);
    }
    done.addEventListener('click', () => finish(false));
    window.addEventListener('resize', onResize);
    reset();
    requestAnimationFrame(layout);
  });
}

// 縮圖（給照片清單顯示）
export function thumbnail(canvas, max = 240) {
  const s = Math.min(1, max / Math.max(canvas.width, canvas.height));
  const c = document.createElement('canvas');
  c.width = Math.round(canvas.width * s); c.height = Math.round(canvas.height * s);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}
