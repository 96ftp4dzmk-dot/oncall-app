/* Beacon first-page scene: original procedural art (rainy neon skyline, HUD ring, code streams, a six-legged crawler).
 * Canvas only, no external assets, nothing stored or sent. Runs only while body.gate is set (boot / setup / pending / login);
 * app.js calls BeaconFx.set(true|false) from show(). Skips animation when the phone asks for reduced motion. */
(function () {
  'use strict';
  var cv = document.getElementById('fx');
  if (!cv || !cv.getContext) return;
  var ctx = cv.getContext('2d');
  var still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var W = 0, H = 0, dpr = 1, S = 1, gy = 0, city = null;
  var on = false, raf = 0, last = 0, T = 0, rt = 0;
  var rain = [], cols = [], spin = [], cr = null;
  var SEED = crypto.getRandomValues(new Uint32Array(1))[0];

  function mk(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; }; }
  function R(a, b) { return a + Math.random() * (b - a); }

  /* ---------- static skyline (built once per size, same city on every rebuild) ---------- */
  function layer(g, Q, base, minH, maxH, minW, maxW, col, win, fog, edge) {
    var x = -minW * Q();
    while (x < W) {
      var w = minW + Q() * (maxW - minW), h = minH + Q() * (maxH - minH);
      if (edge) { var cx = (x + w / 2) / W; if (cx > 0.3 && cx < 0.7) { x += w; continue; } }
      var top = base - h, tp = Q() < 0.35 ? (0.1 + Q() * 0.3) * w : 0;
      g.fillStyle = col;
      g.beginPath(); g.moveTo(x, base); g.lineTo(x, top + tp * 0.4); g.lineTo(x + tp, top); g.lineTo(x + w - tp, top); g.lineTo(x + w, top + tp * 0.4); g.lineTo(x + w, base); g.closePath(); g.fill();
      if (Q() < 0.3) { g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x + w * 0.5, top); g.lineTo(x + w * 0.5, top - (10 + Q() * 26) * S); g.stroke(); }
      for (var wy = top + 8 * S; wy < base - 6 * S; wy += 7 * S) {
        for (var wx = x + 5 * S; wx < x + w - 5 * S; wx += 6 * S) {
          if (Q() < win) { g.fillStyle = Q() < 0.7 ? 'rgba(255,184,107,.7)' : 'rgba(125,232,255,.65)'; g.fillRect(wx, wy, 2 * S, 3 * S); }
        }
      }
      if (Q() < 0.22) {
        var nc = ['#ff3d9a', '#3df0ff', '#ffa23d', '#a97bff'][Math.floor(Q() * 4)];
        g.shadowBlur = 12; g.shadowColor = nc; g.fillStyle = nc;
        g.fillRect(x + w * (0.15 + Q() * 0.6), top + h * (0.08 + Q() * 0.4), 2.2 * S, h * (0.12 + Q() * 0.25));
        g.shadowBlur = 0;
      }
      x += w + Q() * 3;
    }
    var f = g.createLinearGradient(0, base - maxH, 0, base);
    f.addColorStop(0, 'rgba(20,40,50,0)'); f.addColorStop(1, fog);
    g.fillStyle = f; g.fillRect(0, base - maxH, W, maxH);
  }

  function buildCity() {
    var Q = mk(SEED), c = document.createElement('canvas');
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    var g = c.getContext('2d'); g.scale(dpr, dpr);
    var sky = g.createLinearGradient(0, 0, 0, gy);
    sky.addColorStop(0, '#04060c'); sky.addColorStop(0.45, '#0a1822'); sky.addColorStop(0.8, '#2a2420'); sky.addColorStop(1, '#6b3a1c');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    var gl = g.createRadialGradient(W * 0.6, gy * 0.82, 0, W * 0.6, gy * 0.82, W * 0.75);
    gl.addColorStop(0, 'rgba(255,150,70,.42)'); gl.addColorStop(1, 'rgba(255,150,70,0)');
    g.fillStyle = gl; g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(255,190,120,.15)'; g.beginPath(); g.arc(W * 0.62, gy * 0.6, W * 0.13, 0, 6.2832); g.fill();
    layer(g, Q, gy * 0.95, H * 0.12, H * 0.34, 18 * S, 40 * S, '#0d171d', 0.1, 'rgba(255,140,70,.22)', false);
    layer(g, Q, gy, H * 0.18, H * 0.5, 24 * S, 52 * S, '#081016', 0.14, 'rgba(60,120,140,.2)', false);
    layer(g, Q, gy, H * 0.35, H * 0.8, 50 * S, 90 * S, '#04070a', 0.06, 'rgba(0,0,0,0)', true);
    g.fillStyle = '#04060a'; g.fillRect(0, gy, W, H - gy);
    var wet = g.createLinearGradient(0, gy, 0, H);
    wet.addColorStop(0, 'rgba(255,125,60,.28)'); wet.addColorStop(0.5, 'rgba(40,200,220,.08)'); wet.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = wet; g.fillRect(0, gy, W, H - gy);
    g.strokeStyle = 'rgba(125,245,255,.55)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(0, gy); g.lineTo(W, gy); g.stroke();
    g.strokeStyle = 'rgba(125,245,255,.16)'; g.lineWidth = 1;
    for (var px = 6 * S; px < W; px += 44 * S) { g.beginPath(); g.moveTo(px, gy); g.lineTo(px, gy + 10 * S); g.stroke(); }
    city = c;
  }

  /* ---------- moving parts ---------- */
  function ring(cx, cy, r, t) {
    ctx.save(); ctx.translate(cx, cy); ctx.lineWidth = 1.2;
    for (var i = 0; i < 3; i++) {
      var sg = i % 2 ? -1 : 1, a0 = t * sg * (0.6 + i * 0.3);
      ctx.strokeStyle = 'rgba(95,245,210,' + (0.5 - i * 0.12) + ')';
      ctx.setLineDash(i === 1 ? [4, 6] : [r * 0.5, r * 0.2]);
      ctx.beginPath(); ctx.arc(0, 0, r * (1 - i * 0.2), a0, a0 + 4.5); ctx.stroke();
    }
    ctx.setLineDash([]); ctx.strokeStyle = 'rgba(95,245,210,.4)';
    for (var k = 0; k < 24; k++) {
      var a = k * 0.2618 + t * 0.2, co = Math.cos(a), si = Math.sin(a), e = k % 6 ? 1.13 : 1.22;
      ctx.beginPath(); ctx.moveTo(co * r * 1.08, si * r * 1.08); ctx.lineTo(co * r * e, si * r * e); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(95,245,210,.5)';
    for (var j = 0; j < 4; j++) ctx.fillRect(-r * 0.35, -r * 0.2 + j * 7 * S, r * (0.3 + 0.25 * Math.abs(Math.sin(t + j))), 2 * S);
    ctx.restore();
  }

  function knee(hx, hy, fx, fy, l1, l2, sg) {
    var dx = fx - hx, dy = fy - hy, d = Math.sqrt(dx * dx + dy * dy);
    d = Math.max(Math.abs(l1 - l2) + 0.5, Math.min(d, l1 + l2 - 0.5));
    var ang = Math.atan2(dy, dx) + sg * Math.acos((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d));
    return [hx + Math.cos(ang) * l1, hy + Math.sin(ang) * l1];
  }

  /* six-legged crawler: three body segments, near and far legs on a tripod gait, a swaying tail, one glowing eye */
  var FO = [38, 4, -36, 38, 4, -36], HP = [26, 0, -26, 24, -2, -28];
  function newCr() {
    cr = {x: W * 0.3, dir: 1, sp: 0, tgt: W * 0.7, pause: 1.2, ph: 0, feet: []};
    for (var i = 0; i < 6; i++) cr.feet.push({x: cr.x + FO[i] * S, fx: 0, tx: 0, t: 1, st: false, g: i % 2});
  }
  function stepping(g) { for (var i = 0; i < 6; i++) if (cr.feet[i].g === g && cr.feet[i].st) return true; return false; }
  function updCr(dt) {
    var mv = false;
    if (cr.pause > 0) { cr.pause -= dt; cr.sp += (0 - cr.sp) * Math.min(1, dt * 6); }
    else {
      var d = cr.tgt - cr.x, nd = d >= 0 ? 1 : -1;
      if (nd !== cr.dir) { cr.dir = nd; for (var q = 0; q < 6; q++) { cr.feet[q].x = cr.x + cr.dir * FO[q] * S; cr.feet[q].st = false; cr.feet[q].t = 1; } }
      cr.sp += (46 * S - cr.sp) * Math.min(1, dt * 3); cr.x += cr.dir * cr.sp * dt; mv = true;
      if (Math.abs(d) < 5) {
        cr.pause = R(1, 3);
        cr.tgt = R(0.14, 0.86) * W;
        if (Math.abs(cr.tgt - cr.x) < W * 0.2) cr.tgt = Math.max(0.12 * W, Math.min(0.88 * W, cr.x + (Math.random() < 0.5 ? -1 : 1) * W * 0.32));
      }
    }
    cr.ph += dt * cr.sp / (14 * S);
    for (var i = 0; i < 6; i++) {
      var f = cr.feet[i], home = cr.x + cr.dir * (HP[i] + FO[i] - HP[i]) * S + cr.dir * cr.sp * 0.2;
      if (f.st) { f.t += dt / 0.2; if (f.t >= 1) { f.t = 1; f.st = false; f.x = f.tx; } else { var e = f.t * f.t * (3 - 2 * f.t); f.x = f.fx + (f.tx - f.fx) * e; } }
      else if (mv && Math.abs(f.x - home) > 16 * S && !stepping(1 - f.g)) { f.st = true; f.t = 0; f.fx = f.x; f.tx = home + cr.dir * 9 * S; }
    }
  }
  function leg(i, bright) {
    var f = cr.feet[i], hx = cr.x + cr.dir * HP[i] * S, by = gy - 24 * S + Math.sin(cr.ph * 2) * 1.4 * S;
    var hy = by + 6 * S, fy = gy - (f.st ? Math.sin(f.t * 3.1416) * 11 * S : 0), dx = f.x - hx;
    var sg = Math.abs(dx) < 8 * S ? (cr.dir > 0 ? -1 : 1) : (dx > 0 ? -1 : 1);
    var k = knee(hx, hy, f.x, fy, 30 * S, 36 * S, sg);
    ctx.strokeStyle = bright ? 'rgba(125,245,255,.95)' : 'rgba(60,170,190,.5)';
    ctx.lineWidth = (bright ? 2.4 : 1.8) * S; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(k[0], k[1]); ctx.lineTo(f.x, fy); ctx.stroke();
    ctx.fillStyle = bright ? '#ff8a3d' : 'rgba(255,138,61,.5)';
    ctx.beginPath(); ctx.arc(k[0], k[1], 1.6 * S, 0, 6.2832); ctx.fill();
  }
  function drawCr() {
    var by = gy - 24 * S + Math.sin(cr.ph * 2) * 1.4 * S;
    var rg = ctx.createRadialGradient(cr.x, gy + 3 * S, 0, cr.x, gy + 3 * S, 60 * S);
    rg.addColorStop(0, 'rgba(110,245,255,.2)'); rg.addColorStop(1, 'rgba(110,245,255,0)');
    ctx.fillStyle = rg; ctx.fillRect(cr.x - 60 * S, gy - 4 * S, 120 * S, 16 * S);
    for (var i = 3; i < 6; i++) leg(i, false);
    ctx.save(); ctx.translate(cr.x, by); ctx.scale(cr.dir, 1);
    var tw = Math.sin(T * 2.2) * 9 * S;
    ctx.strokeStyle = 'rgba(110,245,255,.8)'; ctx.lineWidth = 2.2 * S; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-44 * S, 0); ctx.bezierCurveTo(-64 * S, -6 * S, -76 * S + tw, -20 * S, -90 * S + tw, -14 * S + tw * 0.4); ctx.stroke();
    ctx.shadowBlur = 10; ctx.shadowColor = '#3df0ff'; ctx.fillStyle = '#7df5ff';
    ctx.beginPath(); ctx.arc(-90 * S + tw, -14 * S + tw * 0.4, 2.2 * S, 0, 6.2832); ctx.fill(); ctx.shadowBlur = 0;
    var bg = ctx.createLinearGradient(0, -14 * S, 0, 14 * S); bg.addColorStop(0, '#16222c'); bg.addColorStop(1, '#03060a');
    ctx.fillStyle = bg; ctx.strokeStyle = 'rgba(110,245,255,.6)'; ctx.lineWidth = 1.2;
    [[-26, 0, 24, 12], [2, 0, 18, 11], [28, 3, 13, 8]].forEach(function (e) { ctx.beginPath(); ctx.ellipse(e[0] * S, e[1] * S, e[2] * S, e[3] * S, 0, 0, 6.2832); ctx.fill(); ctx.stroke(); });
    ctx.shadowBlur = 8; ctx.shadowColor = '#ff8a3d'; ctx.fillStyle = '#ff8a3d';
    for (var s = 0; s < 5; s++) { var sx = (-40 + s * 11) * S; ctx.beginPath(); ctx.moveTo(sx, -9 * S); ctx.lineTo(sx + 3 * S, -17 * S - (s % 2) * 3 * S); ctx.lineTo(sx + 6 * S, -9 * S); ctx.fill(); }
    ctx.shadowBlur = 0; ctx.strokeStyle = 'rgba(110,245,255,.7)'; ctx.lineWidth = 1.1;
    var an = Math.sin(T * 3) * 3 * S;
    ctx.beginPath(); ctx.moveTo(36 * S, -3 * S); ctx.quadraticCurveTo(46 * S, -14 * S, 52 * S + an, -16 * S); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(35 * S, -1 * S); ctx.quadraticCurveTo(48 * S, -8 * S, 55 * S - an, -8 * S); ctx.stroke();
    var cone = ctx.createLinearGradient(34 * S, 0, 110 * S, 0); cone.addColorStop(0, 'rgba(255,79,160,.2)'); cone.addColorStop(1, 'rgba(255,79,160,0)');
    ctx.fillStyle = cone; ctx.beginPath(); ctx.moveTo(35 * S, 1 * S); ctx.lineTo(110 * S, -8 * S); ctx.lineTo(110 * S, 24 * S); ctx.closePath(); ctx.fill();
    ctx.shadowBlur = 14; ctx.shadowColor = '#ff4fa0'; ctx.fillStyle = 'rgba(255,79,160,' + (0.75 + 0.25 * Math.sin(T * 5)) + ')';
    ctx.beginPath(); ctx.ellipse(34 * S, 1 * S, 4 * S, 2.4 * S, 0, 0, 6.2832); ctx.fill();
    ctx.restore();
    for (var j = 0; j < 3; j++) leg(j, true);
  }

  /* ---------- frame ---------- */
  function draw(dt) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(city, 0, 0, W, H);
    ring(W * 0.24, gy * 0.36, W * 0.12, T);
    var i, c, p;
    ctx.fillStyle = '#58ffc8';
    for (i = 0; i < cols.length; i++) {
      c = cols[i]; c.y += c.v * dt; if (c.y - c.n * 9 * S > gy * 0.9) { c.y = R(-120, 0); }
      for (var j = 0; j < c.n; j++) { ctx.globalAlpha = (1 - j / c.n) * (j ? 0.3 : 0.7); ctx.fillRect(c.x, c.y - j * 9 * S, 3 * S, 6 * S); }
    }
    ctx.globalAlpha = 1;
    for (i = 0; i < spin.length; i++) {
      p = spin[i]; p.x += p.v * p.d * dt; if (p.x > W + 80) p.x = -80; if (p.x < -80) p.x = W + 80;
      var bx = p.x + p.d * 80 * S, g2 = ctx.createLinearGradient(p.x, p.y, bx, p.y + 56 * S);
      g2.addColorStop(0, 'rgba(255,236,210,.28)'); g2.addColorStop(1, 'rgba(255,236,210,0)');
      ctx.fillStyle = g2; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(bx, p.y + 30 * S); ctx.lineTo(bx - p.d * 20 * S, p.y + 66 * S); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
      ctx.fillStyle = Math.sin(T * 4 + i) > 0 ? '#ff3d3d' : 'rgba(255,61,61,.2)'; ctx.fillRect(p.x - p.d * 6 * S, p.y, 2, 2);
    }
    if (cr) { if (dt) updCr(dt); drawCr(); }
    ctx.strokeStyle = 'rgba(170,215,255,.22)'; ctx.lineWidth = 1; ctx.beginPath();
    for (i = 0; i < rain.length; i++) {
      p = rain[i]; p.y += p.v * dt; p.x -= p.v * dt * 0.16;
      if (p.y > H || p.x < -10) { p.y = -p.l; p.x = R(0, W + 40); }
      ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.l * 0.16, p.y + p.l);
    }
    ctx.stroke();
  }

  function size() {
    W = window.innerWidth; H = window.innerHeight;
    if (!W || !H) return false;
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    S = Math.max(0.75, Math.min(1.35, W / 390)); gy = H * 0.86;
    buildCity();
    var Q = mk(SEED + 7), i;
    rain = []; for (i = 0; i < 110; i++) rain.push({x: R(0, W + 40), y: R(0, H), l: R(10, 22), v: R(520, 760)});
    cols = []; for (i = 0; i < 16; i++) cols.push({x: (i % 2 ? 0.78 + Q() * 0.2 : Q() * 0.2) * W, y: R(-H * 0.5, gy * 0.8), v: R(40, 110), n: 8 + Math.floor(Q() * 8)});
    spin = []; for (i = 0; i < 3; i++) spin.push({x: R(0, W), y: gy * (0.2 + i * 0.13), v: R(30, 70), d: i % 2 ? -1 : 1});
    if (!cr) newCr(); else cr.x = Math.min(cr.x, W * 0.9);
    return true;
  }

  function frame(ts) {
    raf = requestAnimationFrame(frame);
    if (ts - last < 33) return;
    var dt = Math.min(0.05, (ts - last) / 1000); last = ts; T += dt; draw(dt);
  }
  function start() { if (raf || still || !on) return; last = performance.now(); raf = requestAnimationFrame(frame); }
  function stop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }

  window.BeaconFx = {
    set: function (v) {
      on = !!v;
      if (!on) { stop(); return; }
      if (!size()) return;
      if (still) { draw(0); return; }
      start();
    }
  };
  document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else if (on) start(); });
  window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { if (on && size() && still) draw(0); }, 200); });
  window.BeaconFx.set(document.body.classList.contains('gate'));
})();
