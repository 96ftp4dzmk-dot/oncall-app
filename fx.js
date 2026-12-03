/* Beacon first page: the background photo (bg.webp) brought to life like a looping GIF, with CSS animations only (cheap on iPhone):
 * slow camera drift, drifting fog, flickering neon, hovering lights with beams, passing traffic, rain, a rare flash.
 * No canvas and no per-frame script. Nothing stored or sent. Shown only while body.gate is set (boot / setup / pending / login);
 * app.js calls BeaconFx.set(true|false). "Reduce Motion" turns every animation off. Positions are percentages of the photo (768 x 1376). */
(function () {
  'use strict';
  var fx = document.getElementById('bgfx');
  if (!fx) return;
  var IW = 768, IH = 1376;
  function pc(v, t) { return (v / t * 100).toFixed(2) + '%'; }

  var css = '' +
    '#bgfx{overflow:hidden}' +
    '#bgfx .ph{position:absolute;left:50%;top:35%;background:url(bg.webp) 0 0/100% 100% no-repeat;transform:translate(-50%,-35%) scale(1.05);animation:fxdrift 16s ease-in-out infinite alternate;will-change:transform}' +
    '@keyframes fxdrift{from{transform:translate(-52%,-36%) scale(1.04)}to{transform:translate(-48%,-34%) scale(1.1)}}' +
    '#bgfx .ph>*{position:absolute}' +
    '#bgfx .fg{width:140%;height:46%;background:radial-gradient(closest-side,rgba(var(--c),var(--a)),rgba(var(--c),0));animation:fxfog var(--d) ease-in-out infinite alternate}' +
    '@keyframes fxfog{from{transform:translateX(-7%)}to{transform:translateX(7%)}}' +
    '#bgfx .sg{transform:scale(2.4);background:radial-gradient(closest-side,rgba(var(--c),var(--a)),rgba(var(--c),0));animation:fxflick var(--d) steps(1,end) infinite}' +
    '@keyframes fxflick{0%{opacity:1}7%{opacity:.35}9%{opacity:1}31%{opacity:.8}34%{opacity:.2}36%{opacity:1}62%{opacity:.7}66%{opacity:1}83%{opacity:.4}85%{opacity:1}100%{opacity:1}}' +
    '#bgfx .car{width:0;height:0;animation:fxbob var(--d) ease-in-out infinite alternate}' +
    '@keyframes fxbob{from{transform:translate(-1.2%,-.15%)}to{transform:translate(1.2%,.2%)}}' +
    '#bgfx .car i,#bgfx .tr i{position:absolute;left:-9px;top:-9px;width:18px;height:18px;border-radius:50%;background:radial-gradient(closest-side,rgba(255,244,230,.95),rgba(255,236,210,0));animation:fxpulse 2.4s ease-in-out infinite alternate}' +
    '#bgfx .car b,#bgfx .tr b{position:absolute;left:0;top:0;width:21vw;height:9vh;max-width:170px;max-height:130px;transform-origin:0 0;background:linear-gradient(90deg,rgba(255,236,210,.3),rgba(255,236,210,0));clip-path:polygon(0 0,100% 14%,86% 100%);animation:fxpulse 2.4s ease-in-out infinite alternate}' +
    '#bgfx .car.l b,#bgfx .tr.l b{transform:scaleX(-1)}' +
    '@keyframes fxpulse{from{opacity:.55}to{opacity:1}}' +
    '#bgfx .tr{left:0;width:0;height:0;animation:fxtrr var(--d) linear infinite}' +
    '#bgfx .tr.l{animation-name:fxtrl}' +
    '@keyframes fxtrr{from{transform:translateX(calc(var(--pw) * -.3))}to{transform:translateX(calc(var(--pw) * 1.1))}}' +
    '@keyframes fxtrl{from{transform:translateX(calc(var(--pw) * 1.1))}to{transform:translateX(calc(var(--pw) * -.3))}}' +
    '#bgfx .fr{width:9%;height:5%;transform:translate(-50%,-50%);background:radial-gradient(closest-side,rgba(170,230,255,.55),rgba(170,230,255,0));animation:fxpulse 2.8s ease-in-out infinite alternate}' +
    '#bgfx .rn{position:absolute;inset:-160px 0 0 0;animation:fxrain var(--d) linear infinite}' +
    '@keyframes fxrain{to{background-position:-24px 160px}}' +
    '#bgfx .fl{position:absolute;inset:0;background:rgba(150,215,255,.14);opacity:0;animation:fxflash 11s linear infinite}' +
    '@keyframes fxflash{0%,95%{opacity:0}96%{opacity:1}100%{opacity:0}}' +
    '@media (prefers-reduced-motion:reduce){#bgfx *{animation:none!important}}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  /* neon signs in the photo: x, y, w, h, colour, strength, flicker period */
  var SIGNS = [[0, 370, 90, 215, '255,61,170', .5, 7], [255, 320, 95, 240, '255,120,200', .35, 9], [160, 700, 30, 118, '255,150,60', .6, 6],
    [436, 520, 18, 74, '255,61,170', .7, 8], [596, 588, 50, 118, '90,240,255', .5, 10], [626, 645, 20, 76, '255,130,60', .6, 7], [665, 795, 72, 60, '90,240,255', .4, 11]];
  /* hovering cars already in the photo: x, y, side the beam points to (1 right, -1 left) */
  var CARS = [[113, 222, 1], [360, 488, 1], [255, 770, 1], [510, 860, -1], [604, 565, -1]];
  /* extra traffic crossing the sky: y, direction, seconds per crossing, start offset */
  var TRAF = [[300, 1, 16, 0], [430, -1, 21, -7], [650, 1, 26, -12]];
  var FOG = [[200, 900, '60,170,190', .12, 19], [560, 1100, '255,140,70', .09, 23], [380, 600, '120,210,230', .07, 27]];

  var h = '<div class="ph">';
  FOG.forEach(function (f) { h += '<div class="fg" style="left:' + pc(f[0] - 540, IW) + ';top:' + pc(f[1] - 316, IH) + ';--c:' + f[2] + ';--a:' + f[3] + ';--d:' + f[4] + 's"></div>'; });
  SIGNS.forEach(function (s) { h += '<div class="sg" style="left:' + pc(s[0], IW) + ';top:' + pc(s[1], IH) + ';width:' + pc(s[2], IW) + ';height:' + pc(s[3], IH) + ';--c:' + s[4] + ';--a:' + s[5] + ';--d:' + s[6] + 's"></div>'; });
  CARS.forEach(function (c, i) { h += '<div class="car' + (c[2] < 0 ? ' l' : '') + '" style="left:' + pc(c[0], IW) + ';top:' + pc(c[1], IH) + ';--d:' + (3 + i) + 's"><b></b><i></i></div>'; });
  TRAF.forEach(function (t) { h += '<div class="tr' + (t[1] < 0 ? ' l' : '') + '" style="top:' + pc(t[0], IH) + ';--d:' + t[2] + 's;animation-delay:' + t[3] + 's"><b></b><i></i></div>'; });
  h += '<div class="fr" style="left:' + pc(492, IW) + ';top:' + pc(783, IH) + '"></div></div>';
  function rainTile(n, w) {
    var s = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="160" viewBox="0 0 ' + w + ' 160"><g stroke="rgba(170,215,255,.35)" stroke-width="1">';
    for (var i = 0; i < n; i++) { var x = Math.random() * w, y = Math.random() * 160, l = 10 + Math.random() * 12; s += '<line x1="' + x.toFixed(0) + '" y1="' + y.toFixed(0) + '" x2="' + (x - l * .16).toFixed(0) + '" y2="' + (y + l).toFixed(0) + '"/>'; }
    return 'url("data:image/svg+xml,' + encodeURIComponent(s + '</g></svg>') + '")';
  }
  h += '<div class="rn" style="background-image:' + rainTile(12, 160) + ';--d:.7s"></div><div class="rn" style="background-image:' + rainTile(8, 230) + ';--d:1.1s;opacity:.7"></div><div class="fl"></div>';
  fx.innerHTML = h;

  var ph = fx.querySelector('.ph');
  function size() {
    var W = fx.clientWidth, H = fx.clientHeight;
    if (!W || !H) return;
    var pw = Math.max(W, H * IW / IH);
    ph.style.width = pw.toFixed(1) + 'px'; ph.style.height = (pw * IH / IW).toFixed(1) + 'px';
    fx.style.setProperty('--pw', pw.toFixed(1) + 'px');
  }
  var rt = 0;
  window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(size, 150); });
  window.BeaconFx = { set: function (v) { if (v) size(); } };
  window.BeaconFx.set(document.body.classList.contains('gate'));
})();
