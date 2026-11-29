/* YO AMO EL PEDEFE · Motor OCR compartido (imágenes, PDF, cámara y editor)
   Mejora la lectura de Tesseract.js con:
   1) modelos de idioma «best» (más precisos que los de serie), con alternativa automática;
   2) preprocesado: escala de grises, corrección de sombras e iluminación desigual, estirado de contraste,
      enderezado automático (hasta ±15°) y reescalado a una resolución de lectura adecuada;
   3) parámetros de Tesseract (espacios entre palabras, DPI) y modo «Máxima precisión» que prueba dos
      variantes de la imagen y se queda con la de mayor confianza.
   Todo se ejecuta en el navegador. Expone window.PedefeOCR. */
(function () {
  'use strict';
  const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  const LANG_BEST = 'https://tessdata.projectnaptha.com/4.0.0_best_int';
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };

  /* ---------- carga del motor ---------- */
  function loadScript(src) {
    return new Promise((ok, ko) => {
      const s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = ok; setTimeout(() => ko(new Error('El motor OCR tarda demasiado en descargarse. Comprueba tu conexión.')), 60000); s.onerror = () => ko(new Error('No se pudo descargar el motor OCR (¿sin conexión?). Se necesita conexión la primera vez.')); document.head.appendChild(s);
    });
  }
  async function tess() {
    if (window.Tesseract && window.Tesseract.createWorker) return window.Tesseract;
    await loadScript(TESS_URL); return window.Tesseract;
  }

  const tick = () => new Promise((r) => setTimeout(r, 40)); // deja pintar la pantalla antes de un cálculo largo
  const withTimeout = (p, ms, msg) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(msg)), ms); p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });

  /** Crea un trabajador de Tesseract con modelos «best» (o los de serie si no se pueden descargar).
   *  onStage(texto, 0..1) informa de cada fase para mostrar una línea de carga; si una fase se queda sin noticias 40 s se abandona. */
  async function getWorker(lang, logger, psm, onStage) {
    const st = (t, p) => { try { onStage && onStage(t, p); } catch (e) { } };
    st('Cargando el motor OCR…', .03);
    const T = await withTimeout(tess(), 60000, 'No se pudo descargar el motor OCR. Comprueba tu conexión a internet (hace falta la primera vez).');
    const mkLogger = (touch) => (m) => {
      touch(); try { logger && logger(m); } catch (e) { }
      const s = m.status || '', pr = m.progress || 0;
      if (s === 'loading tesseract core') st('Cargando el motor OCR…', .05 + .1 * pr);
      else if (s === 'initializing tesseract') st('Iniciando el motor OCR…', .16);
      else if (/loading language/.test(s)) st('Descargando el idioma (solo la primera vez)… ' + Math.round(pr * 100) + ' %', .18 + .5 * pr);
      else if (/initializing api/.test(s)) st('Preparando el idioma…', .72);
    };
    const attempt = (opts, label) => new Promise((res, rej) => {
      let last = Date.now(), dead = false;
      const iv = setInterval(() => { if (Date.now() - last > 40000) { dead = true; clearInterval(iv); rej(new Error('El motor OCR no responde (' + label + ').')); } }, 2000);
      T.createWorker(lang, 1, Object.assign({}, opts, { logger: mkLogger(() => { last = Date.now(); }) })).then(
        (w) => { clearInterval(iv); if (dead) { try { w.terminate(); } catch (e) { } return; } res(w); },
        (e) => { clearInterval(iv); rej(e); });
    });
    let w, best = true;
    try { w = await attempt({ langPath: LANG_BEST, gzip: true }, 'modelos de máxima precisión'); }
    catch (e1) {
      best = false; st('Usando los modelos de idioma estándar…', .2);
      try { w = await attempt({}, 'modelos estándar'); }
      catch (e2) { throw new Error('No se pudo preparar el OCR: ' + ((e2 && e2.message) || e2) + ' Comprueba tu conexión (la primera vez se descarga el idioma) e inténtalo de nuevo.'); }
    }
    try { await w.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '300', tessedit_pageseg_mode: String(psm || 3) }); }
    catch (e) { try { await w.setParameters({ tessedit_pageseg_mode: String(psm || 3) }); } catch (e3) { } }
    w.__best = best; st('Motor OCR listo', .78); return w;
  }

  /* ---------- preprocesado ---------- */
  function toGray(cv) {
    const w = cv.width, h = cv.height, d = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data, g = new Uint8ClampedArray(w * h);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) {
      const a = d[i + 3] / 255; // transparencia → fondo blanco
      g[j] = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * a + 255 * (1 - a);
    }
    return { g, w, h };
  }

  /** Estima el fondo (papel) en una cuadrícula pequeña ignorando el texto (filtro máximo + suavizado). */
  function bgGrid(g, w, h) {
    const cs = Math.max(4, Math.round(Math.max(w, h) / 90)), gw = Math.ceil(w / cs), gh = Math.ceil(h / cs);
    let m = new Float32Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      let s = 0, n = 0; const x1 = Math.min(w, (gx + 1) * cs), y1 = Math.min(h, (gy + 1) * cs);
      for (let y = gy * cs; y < y1; y += 2) for (let x = gx * cs; x < x1; x += 2) { s += g[y * w + x]; n++; }
      m[gy * gw + gx] = n ? s / n : 255;
    }
    const filt = (src, r, fn) => {
      const t = new Float32Array(src.length), o = new Float32Array(src.length);
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let v = fn === 'max' ? -1 : 0, c = 0; for (let k = -r; k <= r; k++) { const xx = clamp(x + k, 0, gw - 1), q = src[y * gw + xx]; if (fn === 'max') { if (q > v) v = q; } else { v += q; c++; } } t[y * gw + x] = fn === 'max' ? v : v / c; }
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { let v = fn === 'max' ? -1 : 0, c = 0; for (let k = -r; k <= r; k++) { const yy = clamp(y + k, 0, gh - 1), q = t[yy * gw + x]; if (fn === 'max') { if (q > v) v = q; } else { v += q; c++; } } o[y * gw + x] = fn === 'max' ? v : v / c; }
      return o;
    };
    m = filt(m, 3, 'max'); m = filt(m, 2, 'avg'); m = filt(m, 2, 'avg');
    return { m, gw, gh, cs };
  }
  /** Recorre la imagen dando el fondo interpolado de cada píxel (sin guardar un mapa del tamaño de la imagen). */
  function eachBg(B, w, h, cb) {
    const { m, gw, gh, cs } = B, X0 = new Int32Array(w), X1 = new Int32Array(w), TX = new Float32Array(w);
    for (let x = 0; x < w; x++) { const fx = clamp(x / cs - .5, 0, gw - 1), x0 = Math.floor(fx); X0[x] = x0; X1[x] = Math.min(gw - 1, x0 + 1); TX[x] = fx - x0; }
    for (let y = 0; y < h; y++) {
      const fy = clamp(y / cs - .5, 0, gh - 1), y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0, r0 = y0 * gw, r1 = y1 * gw;
      for (let x = 0; x < w; x++) {
        const tx = TX[x], a = m[r0 + X0[x]] * (1 - tx) + m[r0 + X1[x]] * tx, b = m[r1 + X0[x]] * (1 - tx) + m[r1 + X1[x]] * tx;
        cb(y * w + x, Math.max(40, a * (1 - ty) + b * ty));
      }
    }
  }

  /** Normaliza iluminación y contraste. Devuelve datos de gris (0–255). */
  function normalize(gr, strength) {
    const { g, w, h } = gr, B = bgGrid(g, w, h), hist = new Uint32Array(256);
    eachBg(B, w, h, (i, bg) => { hist[Math.round(clamp(g[i] / bg, 0, 1.15) * 235)]++; });
    let acc = 0, lo = 0; const tot = w * h; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= tot * .006) { lo = v; break; } }
    const hi = 226, span = Math.max(40, hi - lo), res = new Uint8ClampedArray(w * h);
    eachBg(B, w, h, (i, bg) => { let v = (clamp(g[i] / bg, 0, 1.15) * 235 - lo) / span; v = clamp(v, 0, 1); if (strength > 0) v = v * v * (3 - 2 * v) * strength + v * (1 - strength); res[i] = v * 255; });
    return res;
  }

  /** Umbral adaptativo (Sauvola con imagen integral): variante binaria para fotos difíciles. */
  function sauvola(gray, w, h, win, k) {
    const W = w + 1, I = new Float64Array(W * (h + 1)), I2 = new Float64Array(W * (h + 1));
    for (let y = 1; y <= h; y++) { let rs = 0, rs2 = 0; for (let x = 1; x <= w; x++) { const v = gray[(y - 1) * w + x - 1]; rs += v; rs2 += v * v; I[y * W + x] = I[(y - 1) * W + x] + rs; I2[y * W + x] = I2[(y - 1) * W + x] + rs2; } }
    const r = win >> 1, out = new Uint8ClampedArray(w * h), R = 128;
    for (let y = 0; y < h; y++) { const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1); for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), n = (x1 - x0) * (y1 - y0);
      const s = I[y1 * W + x1] - I[y0 * W + x1] - I[y1 * W + x0] + I[y0 * W + x0], s2 = I2[y1 * W + x1] - I2[y0 * W + x1] - I2[y1 * W + x0] + I2[y0 * W + x0];
      const mean = s / n, sd = Math.sqrt(Math.max(0, s2 / n - mean * mean)), t = mean * (1 + k * (sd / R - 1));
      out[y * w + x] = gray[y * w + x] > t ? 255 : 0; } }
    return out;
  }

  function grayToCanvas(gray, w, h) {
    const c = mk(w, h), cx = c.getContext('2d'), im = cx.createImageData(w, h), d = im.data;
    for (let i = 0, j = 0; j < gray.length; j++, i += 4) { d[i] = d[i + 1] = d[i + 2] = gray[j]; d[i + 3] = 255; }
    cx.putImageData(im, 0, 0); return c;
  }

  /** Ángulo de inclinación (grados, + = el texto va hacia abajo a la derecha) por perfil de proyección. */
  function skewAngle(gray, w, h) {
    const sc = Math.min(1, 800 / Math.max(w, h)), sw = Math.max(1, Math.round(w * sc)), sh = Math.max(1, Math.round(h * sc)), px = [];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { if (gray[Math.min(h - 1, Math.floor(y / sc)) * w + Math.min(w - 1, Math.floor(x / sc))] < 110) px.push(x, y); }
    if (px.length < 400) return { angle: 0, gain: 1 };
    const cx0 = sw / 2, cy0 = sh / 2, n = px.length / 2, bins = sw + sh + 8, off = (sw + sh) / 2 + 4;
    const score = (deg) => {
      const t = Math.tan(deg * Math.PI / 180), cs = Math.cos(deg * Math.PI / 180), H = new Float64Array(bins);
      for (let i = 0; i < px.length; i += 2) { const y = (px[i + 1] - cy0) * cs - (px[i] - cx0) * Math.sin(deg * Math.PI / 180); H[clamp(Math.round(y + off), 0, bins - 1)]++; }
      let s = 0; for (let i = 1; i < bins; i++) { const d = H[i] - H[i - 1]; s += d * d; } return s;
    };
    const s0 = score(0); let best = 0, bs = s0;
    for (let a = -15; a <= 15; a += 1) { const s = score(a); if (s > bs) { bs = s; best = a; } }
    for (let a = best - 1; a <= best + 1; a += .25) { const s = score(a); if (s > bs) { bs = s; best = a; } }
    for (let a = best - .25; a <= best + .25; a += .05) { const s = score(a); if (s > bs) { bs = s; best = a; } }
    return { angle: best, gain: bs / Math.max(1, s0) };
  }

  function rotateGray(gray, w, h, deg) { // rellena con blanco
    const a = deg * Math.PI / 180, cs = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a)), W2 = Math.ceil(w * cs + h * sn), H2 = Math.ceil(w * sn + h * cs);
    const src = grayToCanvas(gray, w, h), dst = mk(W2, H2), cx = dst.getContext('2d');
    cx.fillStyle = '#fff'; cx.fillRect(0, 0, W2, H2); cx.imageSmoothingQuality = 'high'; cx.translate(W2 / 2, H2 / 2); cx.rotate(a); cx.drawImage(src, -w / 2, -h / 2);
    src.width = src.height = 0; return { canvas: dst, W2, H2 };
  }

  /**
   * Prepara un lienzo para el OCR.
   * opts.mode: 'doc' (escaneo/PDF), 'photo' (foto con cámara); opts.minLong / opts.maxLong: píxeles del lado largo deseados;
   * opts.deskew (true); opts.variant: 'gray' | 'bin'.
   * Devuelve { canvas, toOrig(x,y)→{x,y} en coordenadas del lienzo de entrada, angle, scale }.
   */
  function prepare(src, opts) {
    opts = opts || {}; const mode = opts.mode || 'doc', long0 = Math.max(src.width, src.height);
    const small = Math.min(screen.width || 9999, screen.height || 9999) < 900 || (navigator.deviceMemory && navigator.deviceMemory <= 4); // móviles: menos memoria
    const minLong = opts.minLong || (mode === 'photo' ? 2600 : 0), maxLong = Math.min(opts.maxLong || 3800, small ? 2600 : 3800);
    let k = 1; if (minLong && long0 < minLong) k = Math.min(3, minLong / long0); if (long0 * k > maxLong) k = maxLong / long0;
    let base = src;
    if (Math.abs(k - 1) > .02) { base = mk(src.width * k, src.height * k); const cx = base.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.fillStyle = '#fff'; cx.fillRect(0, 0, base.width, base.height); cx.drawImage(src, 0, 0, base.width, base.height); }
    const gr = toGray(base), w = gr.w, h = gr.h;
    let gray = normalize(gr, mode === 'photo' ? .6 : .35); if (base !== src) base.width = base.height = 0;
    let angle = 0, W2 = w, H2 = h, canvas;
    if (opts.deskew !== false) { const sk = skewAngle(gray, w, h); if (Math.abs(sk.angle) >= .35 && sk.gain > 1.04) angle = sk.angle; }
    if (opts.variant === 'bin' && w * h <= 5.5e6) { const bw = Math.max(15, Math.round(Math.min(w, h) / 24) | 1); gray = sauvola(gray, w, h, bw, .22); }
    if (angle) { const r = rotateGray(gray, w, h, -angle); canvas = r.canvas; W2 = r.W2; H2 = r.H2; } else canvas = grayToCanvas(gray, w, h);
    const a = -angle * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
    const toOrig = (x, y) => { // inverso: lienzo preparado → lienzo de entrada
      const dx = x - W2 / 2, dy = y - H2 / 2; return { x: ((w / 2 + dx * cs + dy * sn)) / k, y: ((h / 2 - dx * sn + dy * cs)) / k };
    };
    return { canvas, toOrig, angle, scale: k, w: W2, h: H2 };
  }

  /* ---------- reconocimiento ---------- */
  function wordsOf(data) { return data.words || (data.blocks || []).flatMap(b => b.paragraphs.flatMap(q => q.lines.flatMap(l => l.words))); }

  /**
   * Reconoce un lienzo ya cargado. Devuelve { text, conf, words:[{text,conf,bbox:{x0,y0,x1,y1}}] } con bbox en coordenadas
   * del lienzo ORIGINAL (src). opts.precision: 'fast' | 'normal' | 'max'. opts.mode: 'doc' | 'photo'.
   */
  async function recognizeOnce(worker, src, mode, prec, opts) {
    const variants = prec === 'max' && src.width * src.height <= 7e6 ? ['gray', 'bin'] : ['gray'];
    let best = null;
    for (const v of variants) {
      if (opts.onStage) { opts.onStage('Preparando la imagen (sombras, contraste, enderezado)…'); await tick(); }
      const pr = prepare(src, { mode, variant: v, deskew: prec !== 'fast', minLong: opts.minLong, maxLong: opts.maxLong });
      if (opts.onStage) { opts.onStage('Leyendo el texto…'); await tick(); }
      const { data } = await worker.recognize(pr.canvas, {}, { blocks: true, text: true });
      const words = wordsOf(data).filter(wd => (wd.text || '').trim()).map(wd => {
        const b = wd.bbox, p = [pr.toOrig(b.x0, b.y0), pr.toOrig(b.x1, b.y0), pr.toOrig(b.x0, b.y1), pr.toOrig(b.x1, b.y1)];
        const xs = p.map(q => q.x), ys = p.map(q => q.y);
        return { text: wd.text, conf: wd.confidence, bbox: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
      });
      const r = { text: (data.text || '').trim(), conf: data.confidence || 0, words, angle: pr.angle, variant: v, rot: 0, cover: inkCover(pr.canvas, wordsOf(data)) };
      pr.canvas.width = pr.canvas.height = 0;
      if (!best || r.conf > best.conf) best = r;
      if (r.conf >= 90) break; // ya es muy buena: no hace falta la otra variante
    }
    return best;
  }

  /** Fracción de «tinta» (píxeles oscuros) de la imagen preparada que queda dentro de las palabras reconocidas.
   *  Si es baja, el texto probablemente está de lado/boca abajo o solo se ha leído en parte. */
  function inkCover(cv, ws) {
    const w = cv.width, h = cv.height, d = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data, cov = new Uint8Array(w * h);
    for (const wd of ws) { const b = wd.bbox, pad = 2, x0 = clamp(Math.floor(b.x0) - pad, 0, w), x1 = clamp(Math.ceil(b.x1) + pad, 0, w), y0 = clamp(Math.floor(b.y0) - pad, 0, h), y1 = clamp(Math.ceil(b.y1) + pad, 0, h); for (let y = y0; y < y1; y++) cov.fill(1, y * w + x0, y * w + x1); }
    let ink = 0, inside = 0; for (let i = 0, j = 0; j < cov.length; i += 4, j++) if (d[i] < 110) { ink++; if (cov[j]) inside++; }
    return ink < 200 ? 1 : inside / ink;
  }

  /** Gira el lienzo 90/180/270° (horario). */
  function rotCanvas(src, deg) {
    const w = src.width, h = src.height, sw = deg === 180 ? w : h, sh = deg === 180 ? h : w, c = mk(sw, sh), cx = c.getContext('2d');
    cx.translate(sw / 2, sh / 2); cx.rotate(deg * Math.PI / 180); cx.drawImage(src, -w / 2, -h / 2); return c;
  }
  /** Pasa un punto del lienzo girado `deg` al lienzo original (W×H). */
  function unrot(x, y, deg, W, H) { return deg === 90 ? { x: y, y: H - x } : deg === 270 ? { x: W - y, y: x } : { x: W - x, y: H - y }; }

  /**
   * Reconoce un lienzo ya cargado. Devuelve { text, conf, words:[{text,conf,bbox:{x0,y0,x1,y1}}], angle, rot } con bbox en
   * coordenadas del lienzo ORIGINAL (src). opts.precision: 'fast' | 'normal' | 'max'; opts.mode: 'doc' | 'photo';
   * opts.autoRotate (por defecto sí): si la confianza es baja prueba el texto girado 90°, 270° y 180°.
   */
  /** Calidad de lectura: letras en palabras «plausibles» (≥3 letras, con vocal y buena confianza). La confianza media sola engaña con texto de lado. */
  function quality(r) {
    let good = 0, chars = 0;
    for (const w of r.words) { const t = (w.text || '').replace(/[^A-Za-zÀ-ÿ]/g, ''); if (t.length >= 3 && /[aeiouáéíóúüAEIOUÁÉÍÓÚÜ]/.test(t) && w.conf >= 55) { good++; chars += t.length; } }
    return { score: chars, ratio: r.words.length ? good / r.words.length : 0 };
  }

  async function recognize(worker, src, opts) {
    opts = opts || {}; const prec = opts.precision || 'normal', mode = opts.mode || 'doc';
    let best = await recognizeOnce(worker, src, mode, prec, opts), q0 = quality(best);
    best.q = q0.score;
    if (opts.autoRotate !== false && prec !== 'fast' && (best.cover < .6 || best.words.length < 8 || q0.ratio < .55 || best.conf < 55)) {
      for (const deg of [90, 270, 180]) {
        if (opts.onStage) { opts.onStage('Probando el texto girado ' + deg + '°…'); await tick(); }
        const rc = rotCanvas(src, deg), r = await recognizeOnce(worker, rc, mode, 'normal', opts), q = quality(r);
        if (q.score > best.q * 1.3 + 4) {
          r.words = r.words.map(wd => { const b = wd.bbox, p = [unrot(b.x0, b.y0, deg, src.width, src.height), unrot(b.x1, b.y1, deg, src.width, src.height)];
            return { text: wd.text, conf: wd.conf, bbox: { x0: Math.min(p[0].x, p[1].x), y0: Math.min(p[0].y, p[1].y), x1: Math.max(p[0].x, p[1].x), y1: Math.max(p[0].y, p[1].y) } }; });
          r.rot = deg; r.q = q.score; best = r;
        }
        rc.width = rc.height = 0;
        if (best.rot && best.cover >= .85) break;
      }
    }
    return best;
  }

  /** Tras el OCR: une guiones de fin de línea y limpia espacios (opcional, solo para el texto mostrado/TXT). */
  function tidy(text) {
    return (text || '').replace(/\r/g, '').replace(/([a-záéíóúüñ])-\n([a-záéíóúüñ])/gi, '$1$2').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, m => m.length > 3 ? '   ' : m).trim();
  }

  window.PedefeOCR = { tick, tess, getWorker, prepare, recognize, tidy, normalize, skewAngle, LANG_BEST };
})();
