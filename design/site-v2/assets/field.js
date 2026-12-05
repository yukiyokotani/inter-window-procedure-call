/*
 * Grain graphics for the iwpc site. Two image types, one mark (a square grain):
 *
 *   IwpcField.states(canvas, config, opts)  one grain per reachable model state,
 *                                           placed by breadth-first depth (WebGL,
 *                                           2D canvas fallback)
 *   IwpcField.plate(canvas, config, opts)   the same picture, small and still (2D)
 *   IwpcField.wire(canvas, opts)            messages crossing between two windows (2D)
 *
 * Everything is deterministic (seeded), reads its colours from the page's CSS
 * custom properties, stops when off screen or when the tab is hidden, and draws
 * a single still frame under prefers-reduced-motion.
 */
(function () {
  'use strict';

  var reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  var reduced = function () {
    return reduceQuery.matches || document.documentElement.hasAttribute('data-still');
  };

  // ---------------------------------------------------------------- utilities

  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(r) {
    var u = 0;
    while (u === 0) u = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283185307179586 * r());
  }
  // Distance from the centre below which a fraction q of a normal cloud lies.
  function halfNormalQuantile(q) {
    var a = 0.147;
    var ln = Math.log(1 - q * q);
    var t = 2 / (Math.PI * a) + ln / 2;
    return Math.SQRT2 * Math.sqrt(Math.sqrt(t * t - ln / a) - t);
  }
  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }
  function parseColor(str) {
    var s = String(str).trim();
    var m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) {
      var n = parseInt(m[1], 16);
      return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
    m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(s);
    if (m) return [m[1] / 255, m[2] / 255, m[3] / 255];
    return [0, 0, 0];
  }
  function theme() {
    var cs = getComputedStyle(document.documentElement);
    var get = function (name) {
      return cs.getPropertyValue(name).trim();
    };
    return {
      bg: parseColor(get('--bg')),
      ink: parseColor(get('--grain')),
      accent: parseColor(get('--grain-accent')),
      alpha: [
        parseFloat(get('--grain-a-ended')) || 0.2,
        parseFloat(get('--grain-a-way')) || 0.8,
        parseFloat(get('--grain-a-conn')) || 1
      ],
      add: get('--grain-blend') === 'add'
    };
  }
  function css(c, a) {
    return (
      'rgba(' +
      Math.round(c[0] * 255) +
      ',' +
      Math.round(c[1] * 255) +
      ',' +
      Math.round(c[2] * 255) +
      ',' +
      a +
      ')'
    );
  }
  function dpr() {
    return clamp(window.devicePixelRatio || 1, 1, 3);
  }
  // Size the backing store to the element's box in device pixels; true if it changed.
  function fit(canvas) {
    var r = canvas.getBoundingClientRect();
    var d = dpr();
    var w = Math.max(1, Math.round(r.width * d));
    var h = Math.max(1, Math.round(r.height * d));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      return true;
    }
    return false;
  }
  var themeListeners = [];
  function onTheme(fn) {
    themeListeners.push(fn);
  }
  function fireTheme() {
    themeListeners.forEach(function (fn) {
      fn();
    });
  }
  new MutationObserver(fireTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-still']
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', fireTheme);
  reduceQuery.addEventListener('change', fireTheme);

  // Calls back with true while the element is on screen and the tab is visible.
  function whileVisible(el, fn) {
    var onScreen = false;
    var update = function () {
      fn(onScreen && !document.hidden);
    };
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(
        function (entries) {
          onScreen = entries[entries.length - 1].isIntersecting;
          update();
        },
        { rootMargin: '80px' }
      ).observe(el);
    } else {
      onScreen = true;
    }
    document.addEventListener('visibilitychange', update);
    update();
  }

  // ---------------------------------------------------------------- state grains

  /*
   * One grain per `per` states. x is the breadth-first depth (plus a little
   * scatter so the levels read as one cloud); within a depth, states are
   * ranked from the centre outward: connected, on the way, ended. The spread
   * at a depth grows with the square root of its state count.
   *
   * classes drawn: 0 ended, 1 on the way (incl. connected on different
   * transports), 2 connected on one transport.
   */
  function buildGrains(config, opts) {
    var per = opts.per || 1;
    var levels = config.levels;
    var D = opts.depths || levels.length;
    var peak = opts.peak || 0;
    if (!peak) {
      levels.forEach(function (l) {
        peak = Math.max(peak, l[0] + l[1] + l[2] + l[3]);
      });
    }
    var r = rng(opts.seed || 1);
    var parts = [[], [], []]; // per class: x, y, seed triples
    var carry = [0, 0, 0];
    for (var d = 0; d < levels.length; d++) {
      var l = levels[d];
      var counts = [l[0], l[2] + l[3], l[1]]; // inside-out: connected, way, ended
      var drawClass = [2, 1, 0];
      var n = [0, 0, 0];
      var total = 0;
      for (var c = 0; c < 3; c++) {
        var exact = counts[c] / per + carry[c];
        n[c] = Math.floor(exact);
        carry[c] = exact - n[c];
        total += n[c];
      }
      var all = counts[0] + counts[1] + counts[2];
      var sigma = 0.018 + 0.3 * Math.pow(all / peak, 0.7);
      var rank = 0;
      for (c = 0; c < 3; c++) {
        var blur = c === 0 ? 0.2 : 0.12;
        for (var i = 0; i < n[c]; i++, rank++) {
          var q = (rank + r()) / total + (r() - 0.5) * blur;
          q = Math.abs(q);
          if (q > 1) q = 2 - q;
          q = clamp(q, 0.0004, 0.9994);
          var rad = sigma * halfNormalQuantile(q);
          var x = clamp(d + 0.5 + gauss(r) * 0.52, 0.06, D - 0.06);
          var y = (r() < 0.5 ? -rad : rad) + 0.05 * Math.sin(x * 0.42 + 0.8);
          parts[drawClass[c]].push(x, y, r());
        }
      }
    }
    var count = (parts[0].length + parts[1].length + parts[2].length) / 3;
    var pos = new Float32Array(count * 2);
    var meta = new Float32Array(count * 2);
    var k = 0;
    for (var cls = 0; cls < 3; cls++) {
      var p = parts[cls];
      for (var j = 0; j < p.length; j += 3, k++) {
        pos[k * 2] = p[j];
        pos[k * 2 + 1] = p[j + 1];
        meta[k * 2] = p[j + 2];
        meta[k * 2 + 1] = cls;
      }
    }
    return { pos: pos, meta: meta, count: count, depths: D };
  }

  // Plot rectangle in device pixels, from CSS custom properties on the canvas.
  function plotOf(canvas) {
    var cs = getComputedStyle(canvas);
    var num = function (name, fallback) {
      var v = parseFloat(cs.getPropertyValue(name));
      return isNaN(v) ? fallback : v;
    };
    var w = canvas.width;
    var h = canvas.height;
    return {
      x0: num('--plot-x0', 0.03) * w,
      x1: num('--plot-x1', 0.97) * w,
      cy: num('--plot-cy', 0.5) * h,
      hh: num('--plot-hh', 0.46) * h
    };
  }

  function draw2d(canvas, grains, size) {
    var ctx = canvas.getContext('2d');
    var t = theme();
    var plot = plotOf(canvas);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    var last = -1;
    for (var i = 0; i < grains.count; i++) {
      var cls = grains.meta[i * 2 + 1];
      if (cls !== last) {
        ctx.fillStyle = css(cls === 2 ? t.accent : t.ink, t.alpha[cls]);
        last = cls;
      }
      var s = cls === 2 ? Math.round(size * 1.5) : size;
      var px = plot.x0 + (grains.pos[i * 2] / grains.depths) * (plot.x1 - plot.x0);
      var py = plot.cy + grains.pos[i * 2 + 1] * plot.hh;
      ctx.fillRect(Math.round(px - s / 2), Math.round(py - s / 2), s, s);
    }
  }

  var VERT = [
    'attribute vec2 aPos;',
    'attribute vec2 aMeta;',
    'uniform vec2 uRes;',
    'uniform vec4 uPlot;',
    'uniform vec3 uAlpha;',
    'uniform float uDepths, uTime, uFront, uHover, uSize, uIntro, uAmp;',
    'varying float vAlpha;',
    'varying float vClass;',
    'void main() {',
    '  float s = aMeta.x;',
    '  float c = aMeta.y;',
    '  float px = uPlot.x + aPos.x / uDepths * (uPlot.y - uPlot.x);',
    '  float py = uPlot.z + aPos.y * uPlot.w;',
    '  px += sin(uTime * (0.35 + s * 0.55) + s * 41.0) * uAmp;',
    '  py += cos(uTime * (0.30 + fract(s * 7.13) * 0.5) + s * 97.0) * uAmp;',
    '  float front = 1.0 - smoothstep(0.0, 2.4, abs(aPos.x - uFront));',
    '  float seen = mix(1.0, 0.3 + 0.7 * (1.0 - smoothstep(uFront - 0.6, uFront + 0.6, aPos.x)), uIntro);',
    '  float hov = uHover < 0.0 ? 0.0 : 1.0 - smoothstep(0.42, 0.9, abs(aPos.x - uHover - 0.5));',
    '  float dim = uHover < 0.0 ? 1.0 : mix(0.5, 1.0, hov);',
    '  float a = c < 0.5 ? uAlpha.x : (c < 1.5 ? uAlpha.y : uAlpha.z);',
    '  vAlpha = clamp(a * seen * dim * (1.0 + front * 1.5 + hov * 1.3), 0.0, 1.0);',
    '  vClass = c;',
    '  gl_PointSize = uSize * (c > 1.5 ? 1.5 : 1.0) * (1.0 + front * 0.45);',
    '  vec2 clip = vec2(px, py) / uRes * 2.0 - 1.0;',
    '  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);',
    '}'
  ].join('\n');
  var FRAG = [
    'precision mediump float;',
    'uniform vec3 uInk;',
    'uniform vec3 uAccent;',
    'varying float vAlpha;',
    'varying float vClass;',
    'void main() {',
    '  vec3 col = vClass > 1.5 ? uAccent : uInk;',
    '  gl_FragColor = vec4(col * vAlpha, vAlpha);',
    '}'
  ].join('\n');

  function states(canvas, config, opts) {
    opts = opts || {};
    var narrow = canvas.getBoundingClientRect().width < 700;
    var per = narrow ? opts.perNarrow || 3 : opts.per || 1;
    var grains = buildGrains(config, { per: per, seed: opts.seed || 7 });
    var D = grains.depths;
    var gl = null;
    try {
      gl = canvas.getContext('webgl', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'low-power'
      });
    } catch (e) {
      gl = null;
    }
    var api = { per: per, count: grains.count, depths: D, hover: function () {} };
    var grainSize = function () {
      var d = dpr();
      return narrow ? Math.max(1, Math.round(d * 0.75)) : Math.max(1, Math.round(d * 0.85));
    };

    if (!gl) {
      var paint2d = function () {
        fit(canvas);
        draw2d(canvas, grains, grainSize());
      };
      paint2d();
      window.addEventListener('resize', paint2d);
      onTheme(paint2d);
      return api;
    }

    var compile = function (type, src) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    var prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    var bind = function (name, data) {
      var buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    };
    bind('aPos', grains.pos);
    bind('aMeta', grains.meta);
    var U = {};
    [
      'uRes',
      'uPlot',
      'uAlpha',
      'uDepths',
      'uTime',
      'uFront',
      'uHover',
      'uSize',
      'uIntro',
      'uAmp',
      'uInk',
      'uAccent'
    ].forEach(function (n) {
      U[n] = gl.getUniformLocation(prog, n);
    });
    gl.enable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    var t = theme();
    var hover = -1;
    var start = performance.now();
    var running = false;
    var raf = 0;
    var INTRO = 3.2; // seconds: the first sweep, left to right
    var EVERY = 18; // seconds between later sweeps
    var SWEEP = 6;

    var frame = function (now) {
      var still = reduced();
      var sec = still ? 1000 : (now - start) / 1000;
      var front = -100;
      var intro = 0;
      if (!still) {
        if (sec < INTRO) {
          var p = sec / INTRO;
          p = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
          front = -2 + p * (D + 5);
          intro = 1;
        } else {
          var cyc = (sec - INTRO) % EVERY;
          if (cyc > EVERY - SWEEP) front = -3 + ((cyc - (EVERY - SWEEP)) / SWEEP) * (D + 6);
        }
      }
      var plot = plotOf(canvas);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(t.bg[0], t.bg[1], t.bg[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (t.add) gl.blendFunc(gl.ONE, gl.ONE);
      else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform2f(U.uRes, canvas.width, canvas.height);
      gl.uniform4f(U.uPlot, plot.x0, plot.x1, plot.cy, plot.hh);
      gl.uniform3f(U.uAlpha, t.alpha[0], t.alpha[1], t.alpha[2]);
      gl.uniform3f(U.uInk, t.ink[0], t.ink[1], t.ink[2]);
      gl.uniform3f(U.uAccent, t.accent[0], t.accent[1], t.accent[2]);
      gl.uniform1f(U.uDepths, D);
      gl.uniform1f(U.uTime, still ? 0 : sec);
      gl.uniform1f(U.uFront, front);
      gl.uniform1f(U.uHover, hover);
      gl.uniform1f(U.uSize, grainSize());
      gl.uniform1f(U.uIntro, intro);
      gl.uniform1f(U.uAmp, still ? 0 : 1.5 * dpr());
      gl.drawArrays(gl.POINTS, 0, grains.count);
      if (running && !still) raf = requestAnimationFrame(frame);
    };
    var redraw = function () {
      fit(canvas);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(frame);
    };
    window.addEventListener('resize', redraw);
    onTheme(function () {
      t = theme();
      redraw();
    });
    whileVisible(canvas, function (visible) {
      running = visible;
      if (visible) redraw();
      else cancelAnimationFrame(raf);
    });
    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      cancelAnimationFrame(raf);
    });
    api.hover = function (depth) {
      hover = depth;
      if (reduced() || !running) redraw();
    };
    fit(canvas);
    frame(performance.now());
    return api;
  }

  // A small still plate. `shared` = { depths, peak } puts several on one scale.
  function plate(canvas, config, opts) {
    opts = opts || {};
    var grains = buildGrains(config, {
      per: opts.per || 40,
      seed: opts.seed || 3,
      depths: opts.depths,
      peak: opts.peak
    });
    var paint = function () {
      fit(canvas);
      draw2d(canvas, grains, Math.max(1, Math.round(dpr() * 0.75)));
    };
    paint();
    window.addEventListener('resize', paint);
    onTheme(paint);
  }

  // ---------------------------------------------------------------- wire

  /*
   * Messages between windows. A lane is a dotted line between two points
   * (fractions of the canvas); a message is a packet of grains, dense at the
   * head and thinning behind it, so a still frame also shows its direction.
   * A packet in the accent colour is a message that settles a call.
   *
   * opts: lanes [{ a: [x, y], b: [x, y] }], script [{ lane, rev, accent }],
   *       play: 'visible' | 'hover' | 'manual', onStep(index)
   */
  function wire(canvas, opts) {
    var ctx = canvas.getContext('2d');
    var lanes = opts.lanes;
    var script = opts.script || [];
    var r = rng(opts.seed || 11);
    var scale = opts.scale || 1;
    var shape = [];
    for (var i = 0; i < 150; i++) {
      var back = Math.min(1, -Math.log(1 - r() * 0.98) * 0.26); // 0 at the head
      shape.push([back, gauss(r) * (0.22 + back * 0.7), back < 0.16 ? 2 : 1]);
    }
    var packets = []; // { lane, rev, accent, t0, dur, done }
    var t = theme();
    var raf = 0;
    var visible = false;
    var hovering = false;
    var stepIndex = -1;
    var nextAt = 0;
    var TRAVEL = opts.travel || 1150;
    var GAP = opts.gap || 520;

    var ease = function (p) {
      return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    };
    var playing = function () {
      if (reduced()) return false;
      if (opts.play === 'manual') return false;
      if (opts.play === 'hover') return hovering && visible;
      return visible;
    };
    var drawLane = function (lane, d) {
      var ax = lane.a[0] * canvas.width;
      var ay = lane.a[1] * canvas.height;
      var bx = lane.b[0] * canvas.width;
      var by = lane.b[1] * canvas.height;
      var len = Math.hypot(bx - ax, by - ay);
      var stepPx = 6 * d;
      var n = Math.max(1, Math.floor(len / stepPx));
      var px = Math.max(1, Math.round(d));
      ctx.fillStyle = css(t.ink, 0.3);
      for (var k = 1; k < n; k++) {
        var x = ax + ((bx - ax) * k) / n;
        var y = ay + ((by - ay) * k) / n;
        ctx.fillRect(Math.round(x - px / 2), Math.round(y - px / 2), px, px);
      }
      var cap = Math.round((opts.cap || 5) * d);
      ctx.fillStyle = css(t.ink, 1);
      ctx.fillRect(Math.round(ax - cap / 2), Math.round(ay - cap / 2), cap, cap);
      ctx.fillRect(Math.round(bx - cap / 2), Math.round(by - cap / 2), cap, cap);
    };
    var drawPacket = function (p, progress, d) {
      var lane = lanes[p.lane];
      var a = p.rev ? lane.b : lane.a;
      var b = p.rev ? lane.a : lane.b;
      var ax = a[0] * canvas.width;
      var ay = a[1] * canvas.height;
      var bx = b[0] * canvas.width;
      var by = b[1] * canvas.height;
      var len = Math.hypot(bx - ax, by - ay);
      if (len === 0) return;
      var ux = (bx - ax) / len;
      var uy = (by - ay) / len;
      var tail = Math.min(64 * d * scale, len * 0.6);
      var head = progress * (len + tail * 0.5);
      var spread = 4 * d * scale;
      ctx.fillStyle = css(p.accent ? t.accent : t.ink, 1);
      for (var k = 0; k < shape.length; k++) {
        var s = shape[k];
        var along = head - s[0] * tail;
        if (along < 4 * d || along > len - 4 * d) continue;
        var off = s[1] * spread;
        var sz = Math.max(1, Math.round(s[2] * d * (scale > 1.4 ? 1.5 : 1)));
        var x = ax + ux * along - uy * off;
        var y = ay + uy * along + ux * off;
        ctx.fillRect(Math.round(x - sz / 2), Math.round(y - sz / 2), sz, sz);
      }
    };
    var frame = function (now) {
      var d = dpr();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (var i = 0; i < lanes.length; i++) drawLane(lanes[i], d);
      if (reduced() || (opts.play === 'hover' && !hovering && packets.length === 0)) {
        // still frame: one packet per lane, most of the way across
        if (opts.play === 'manual') return;
        var shown = {};
        script.forEach(function (s) {
          if (shown[s.lane]) return;
          shown[s.lane] = true;
          drawPacket(s, 0.66, d);
        });
        return;
      }
      if (playing() && script.length && now >= nextAt) {
        stepIndex = (stepIndex + 1) % script.length;
        var s = script[stepIndex];
        packets.push({ lane: s.lane, rev: s.rev, accent: s.accent, t0: now, dur: TRAVEL });
        nextAt = now + TRAVEL + GAP;
        if (opts.onStep) opts.onStep(stepIndex);
      }
      packets = packets.filter(function (p) {
        var prog = (now - p.t0) / p.dur;
        if (prog >= 1) {
          if (p.done) p.done();
          return false;
        }
        drawPacket(p, ease(clamp(prog, 0, 1)), d);
        return true;
      });
      if (playing() || packets.length) raf = requestAnimationFrame(frame);
    };
    var kick = function () {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(frame);
    };
    var repaint = function () {
      fit(canvas);
      kick();
    };
    window.addEventListener('resize', repaint);
    onTheme(function () {
      t = theme();
      repaint();
    });
    whileVisible(canvas, function (v) {
      visible = v;
      if (v) kick();
    });
    if (opts.play === 'hover') {
      var host = opts.host || canvas;
      var set = function (v) {
        return function () {
          hovering = v;
          if (v) nextAt = 0;
          kick();
        };
      };
      host.addEventListener('pointerenter', set(true));
      host.addEventListener('pointerleave', set(false));
      host.addEventListener('focusin', set(true));
      host.addEventListener('focusout', set(false));
    }
    fit(canvas);
    kick();
    return {
      // Send one packet now; resolves when it arrives (at once when motion is reduced).
      send: function (msg) {
        return new Promise(function (resolve) {
          if (reduced()) {
            resolve();
            return;
          }
          packets.push({
            lane: msg.lane || 0,
            rev: !!msg.rev,
            accent: !!msg.accent,
            t0: performance.now(),
            dur: msg.dur || TRAVEL,
            done: resolve
          });
          kick();
        });
      }
    };
  }

  window.IwpcField = { states: states, plate: plate, wire: wire, reduced: reduced };
})();
