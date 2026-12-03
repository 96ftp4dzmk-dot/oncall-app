/* Beacon first page: the background photo (bg.webp) brought to life like a looping GIF.
 * Canvas only: slow camera drift, drifting fog, flickering neon, hovering lights with beams, passing traffic, rain, rare flashes.
 * Nothing stored or sent. Runs only while body.gate is set (boot / setup / pending / login); app.js calls BeaconFx.set(true|false).
 * With "Reduce Motion" on, it draws one still frame. Coordinates below are in the photo's own pixels (768 x 1376). */
(function () {
  'use strict';
  var cv = document.getElementById('fx');
  if (!cv || !cv.getContext) return;
  var ctx = cv.getContext('2d');
  var still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var IW = 768, IH = 1376;
  var W = 0, H = 0, dpr = 1, on = false, raf = 0, last = 0, T = 0, rt = 0, ok = false, flash = 0, nextFlash = 8;
  var img = new Image();
  img.onload = function () { ok = true; if (on && (still || !raf)) draw(0); };
  img.src = 'bg.webp';

  function R(a, b) { return a + Math.random() * (b - a); }

  /* neon signs in the photo: x, y, w, h, colour (r,g,b), strength */
  var SIGNS = [
    {x: 0, y: 370, w: 90, h: 215, c: '255,61,170', a: 0.5},
    {x: 255, y: 320, w: 95, h: 240, c: '255,120,200', a: 0.35},
    {x: 160, y: 700, w: 30, h: 118, c: '255,150,60', a: 0.6},
    {x: 436, y: 520, w: 18, h: 74, c: '255,61,170', a: 0.7},
    {x: 596, y: 588, w: 50, h: 118, c: '90,240,255', a: 0.5},
    {x: 626, y: 645, w: 20, h: 76, c: '255,130,60', a: 0.6},
    {x: 665, y: 795, w: 72, h: 60, c: '90,240,255', a: 0.4}
  ];
  SIGNS.forEach(function (s) { s.k = 1; s.cur = 1; s.t = R(0.1, 0.6); });

  /* hovering cars already in the photo: x, y, direction of the beam */
  var CARS = [{x: 113, y: 222, d: 1}, {x: 360, y: 488, d: 1}, {x: 255, y: 770, d: 1}, {x: 510, y: 860, d: -1}, {x: 604, y: 565, d: -1}];
  /* extra traffic crossing the sky */
  var TRAF = [{x: -100, y: 300, v: 62, d: 1, s: 0.8}, {x: 900, y: 430, v: -48, d: -1, s: 1}, {x: -300, y: 650, v: 38, d: 1, s: 0.7}];
  var FOG = [{x: 200, y: 900, r: 520, c: '60,170,190', a: 0.12, v: 0.12, o: 0}, {x: 560, y: 1100, r: 470, c: '255,140,70', a: 0.09, v: -0.09, o: 2}, {x: 380, y: 600, r: 430, c: '120,210,230', a: 0.07, v: 0.07, o: 4}];
  var rain = [];

  function size() {
    W = window.innerWidth; H = window.innerHeight;
    if (!W || !H) return false;
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    rain = []; for (var i = 0; i < 120; i++) rain.push({x: R(0, W + 40), y: R(0, H), l: R(10, 22), v: R(520, 760)});
    return true;
  }

  function glow(x, y, r, col, a) {
    var g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(' + col + ',' + a + ')'); g.addColorStop(1, 'rgba(' + col + ',0)');
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  function beam(x, y, d, s, a) {
    var ex = x + d * 170 * s, g = ctx.createLinearGradient(x, y, ex, y + 70 * s);
    g.addColorStop(0, 'rgba(255,236,210,' + a + ')'); g.addColorStop(1, 'rgba(255,236,210,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ex, y + 20 * s); ctx.lineTo(ex - d * 30 * s, y + 130 * s); ctx.closePath(); ctx.fill();
  }

  /* hologram companion: an original translucent figure of scanlines, flicker and the odd glitch (photo coordinates) */
  var JX = 340, JY = 1060, JS = 2, jg = 0, nextG = 4, MOTES = [];
  for (var mi = 0; mi < 16; mi++) MOTES.push({x: R(-50, 50), y: R(-340, 0), v: R(14, 40)});
  function joiPath() {
    ctx.beginPath(); ctx.moveTo(-6, -308); ctx.lineTo(-34, -288); ctx.quadraticCurveTo(-42, -240, -18, -205);
    ctx.quadraticCurveTo(-34, -150, -62, -14); ctx.quadraticCurveTo(-30, 2, 0, -8); ctx.quadraticCurveTo(30, -16, 62, -14);
    ctx.quadraticCurveTo(34, -150, 18, -205); ctx.quadraticCurveTo(42, -240, 34, -288); ctx.lineTo(6, -308); ctx.closePath();
  }
  function joiFigure(gr) {
    ctx.fillStyle = gr; joiPath(); ctx.fill();
    ctx.beginPath(); ctx.arc(0, -332, 22, 0, 6.2832); ctx.fill();
    ctx.save(); joiPath(); ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,.3)';
    for (var y = -340; y < 10; y += 4) ctx.fillRect(-80, y + (T * 30) % 4, 160, 1.4);
    ctx.fillStyle = 'rgba(255,255,255,.4)'; ctx.fillRect(-80, -340 + (T * 80) % 350, 160, 5);
    ctx.restore();
    ctx.shadowBlur = 12; ctx.shadowColor = '#ff7ad0'; ctx.strokeStyle = 'rgba(255,170,230,.85)'; ctx.lineWidth = 1.3;
    joiPath(); ctx.stroke(); ctx.beginPath(); ctx.arc(0, -332, 22, 0, 6.2832); ctx.stroke();
    ctx.shadowBlur = 0; ctx.strokeStyle = 'rgba(255,160,225,.6)'; ctx.lineWidth = 1.4;
    var sw = Math.sin(T * 1.3) * 10;
    for (var h = 0; h < 4; h++) { ctx.beginPath(); ctx.moveTo(-14 + h * 4, -350); ctx.bezierCurveTo(-40 + sw + h * 6, -330, -34 - sw, -290 + h * 8, -44 + sw * 0.6, -250 + h * 14); ctx.stroke(); }
  }
  function joi(dt) {
    jg -= dt; nextG -= dt; if (nextG <= 0) { jg = 0.18; nextG = R(3, 7); }
    var fl = 0.78 + 0.22 * Math.sin(T * 7) * Math.sin(T * 3.1); if (jg > 0) fl *= 0.55 + Math.random() * 0.6;
    ctx.save(); ctx.translate(JX, JY + Math.sin(T * 0.9) * 8); ctx.scale(JS, JS); ctx.globalAlpha = Math.max(0.12, fl * 0.8);
    var gr = ctx.createLinearGradient(0, -350, 0, 0);
    gr.addColorStop(0, 'rgba(255,110,200,.55)'); gr.addColorStop(0.6, 'rgba(170,140,255,.4)'); gr.addColorStop(1, 'rgba(90,240,255,.28)');
    var bands = jg > 0 ? [[-370, -250, R(-14, 14)], [-250, -120, R(-14, 14)], [-120, 12, R(-14, 14)]] : [[-370, 12, 0]];
    bands.forEach(function (b) { ctx.save(); ctx.beginPath(); ctx.rect(-150, b[0], 300, b[1] - b[0]); ctx.clip(); ctx.translate(b[2], 0); joiFigure(gr); ctx.restore(); });
    ctx.fillStyle = 'rgba(120,240,255,.7)';
    for (var i = 0; i < MOTES.length; i++) { var m = MOTES[i]; m.y -= m.v * dt; if (m.y < -360) { m.y = 0; m.x = R(-50, 50); } ctx.fillRect(m.x, m.y, 2, 2); }
    ctx.restore();
  }

  function draw(dt) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!ok) return;
    var sc = Math.max(W / IW, H / IH) * (1.08 + 0.035 * Math.sin(T * 0.45));
    var ox = (W - IW * sc) * (0.5 + 0.42 * Math.sin(T * 0.3)), oy = (H - IH * sc) * (0.35 + 0.25 * Math.sin(T * 0.22));
    ctx.save(); ctx.translate(ox, oy); ctx.scale(sc, sc);
    ctx.drawImage(img, 0, 0, IW, IH);
    ctx.globalCompositeOperation = 'lighter';
    var i, s, c;
    for (i = 0; i < FOG.length; i++) {
      s = FOG[i]; glow(s.x + Math.sin(T * s.v + s.o) * 90, s.y + Math.cos(T * s.v * 0.7 + s.o) * 30, s.r, s.c, s.a);
    }
    for (i = 0; i < SIGNS.length; i++) {
      s = SIGNS[i];
      if (dt) { s.t -= dt; if (s.t <= 0) { s.t = R(0.05, 0.5); s.k = Math.random() < 0.08 ? 0.15 : 0.6 + Math.random() * 0.4; } s.cur += (s.k - s.cur) * Math.min(1, dt * 18); }
      glow(s.x + s.w / 2, s.y + s.h / 2, Math.max(s.w, s.h) * 1.1, s.c, s.a * s.cur);
    }
    for (i = 0; i < CARS.length; i++) {
      c = CARS[i];
      var cx = c.x + Math.sin(T * 0.5 + i) * 8, cy = c.y + Math.sin(T * 0.7 + i * 2) * 4, p = 0.75 + 0.25 * Math.sin(T * 2 + i);
      beam(cx, cy, c.d, 1, 0.2 * p); glow(cx, cy, 16, '255,240,220', 0.7 * p);
    }
    for (i = 0; i < TRAF.length; i++) {
      s = TRAF[i]; s.x += s.v * dt; if (s.v > 0 && s.x > IW + 260) s.x = -260; if (s.v < 0 && s.x < -260) s.x = IW + 260;
      beam(s.x, s.y, s.d, s.s, 0.22); glow(s.x, s.y, 12 * s.s, '255,240,220', 0.8);
      ctx.fillStyle = Math.sin(T * 5 + i) > 0 ? 'rgba(255,60,60,.9)' : 'rgba(255,60,60,.2)'; ctx.fillRect(s.x - s.d * 8 * s.s, s.y, 3, 3);
    }
    joi(dt);
    glow(492, 783, 34 + Math.sin(T * 2.4) * 8, '170,230,255', 0.45);
    ctx.restore();
    ctx.strokeStyle = 'rgba(170,215,255,.2)'; ctx.lineWidth = 1; ctx.beginPath();
    for (i = 0; i < rain.length; i++) {
      c = rain[i]; c.y += c.v * dt; c.x -= c.v * dt * 0.16;
      if (c.y > H || c.x < -10) { c.y = -c.l; c.x = R(0, W + 40); }
      ctx.moveTo(c.x, c.y); ctx.lineTo(c.x - c.l * 0.16, c.y + c.l);
    }
    ctx.stroke();
    if (dt) { nextFlash -= dt; if (nextFlash <= 0) { flash = 1; nextFlash = R(7, 14); } }
    if (flash > 0) { ctx.fillStyle = 'rgba(150,215,255,' + (0.14 * flash) + ')'; ctx.fillRect(0, 0, W, H); flash = Math.max(0, flash - dt * 3); }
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
