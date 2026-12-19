// Abium Hub — мультяшная 3D-монета ABM в стиле талисмана-бегемотика.
// Toon-заливка ступенями, толстый контур, блики-полоски, звёздочки, «пружинящий» бросок.
// Монету можно крутить мышью/пальцем (с инерцией), клик — подбросить. Без WebGL остаётся SVG-логотип.
import * as THREE from 'three';

const stage = document.querySelector('[data-coin]');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const webglOk = () => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } };

const INK = '#0b1220';

// ---------- Рисунок сторон: плоские цвета, толстые обводки ----------
function faceCanvas(side) {
  const S = 1024, C = S / 2, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.translate(C, C);
  g.lineCap = 'round'; g.lineJoin = 'round';
  const circle = (r, fill, stroke, w) => { g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.lineWidth = w; g.strokeStyle = stroke; g.stroke(); } };
  // бортик и поле
  circle(C, '#5b8cff');
  circle(452, '#8fb0ff', INK, 22);
  circle(392, '#a9c2ff');
  // мультяшная тень-полумесяц снизу справа и блик-полоски сверху слева
  g.save(); g.beginPath(); g.arc(0, 0, 392, 0, Math.PI * 2); g.clip();
  g.fillStyle = '#86a6f7'; g.beginPath(); g.arc(0, 0, 392, 0, Math.PI * 2); g.arc(-60, -70, 380, 0, Math.PI * 2, true); g.fill('evenodd');
  g.fillStyle = 'rgba(255,255,255,.6)';
  g.save(); g.rotate(-0.75);
  g.fillRect(-420, -300, 900, 46); g.fillRect(-420, -228, 900, 18);
  g.restore(); g.restore();
  circle(392, null, INK, 14);
  // заклёпки-ноды по бортику
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2, r = 482;
    g.beginPath(); g.arc(Math.cos(a) * r, Math.sin(a) * r, 13, 0, Math.PI * 2);
    g.fillStyle = i % 2 ? '#c9d8ff' : '#ffffff'; g.fill(); g.lineWidth = 6; g.strokeStyle = INK; g.stroke();
  }
  if (side === 'front') {
    // эмблема Abium: толстая «A» из трёх нод с обводкой
    const top = [0, -200], l = [-150, 190], r = [150, 190];
    const path = () => { g.beginPath(); g.moveTo(...l); g.lineTo(...top); g.lineTo(...r); g.moveTo(-90, 80); g.lineTo(90, 80); };
    path(); g.lineWidth = 104; g.strokeStyle = INK; g.stroke();
    path(); g.lineWidth = 64; g.strokeStyle = '#ffffff'; g.stroke();
    [[top, '#ffffff'], [l, '#5b8cff'], [r, '#5b8cff']].forEach(([[x, y], col]) => {
      g.beginPath(); g.arc(x, y, 68, 0, Math.PI * 2); g.fillStyle = col; g.fill(); g.lineWidth = 20; g.strokeStyle = INK; g.stroke();
      g.beginPath(); g.arc(x - 22, y - 22, 16, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,.85)'; g.fill();
    });
  } else {
    // реверс: мордочка бегемотика Abium (по центру поля)
    g.translate(0, 25);
    const ell = (x, y, rx, ry, fill, w = 16) => { g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); if (w) { g.lineWidth = w; g.strokeStyle = INK; g.stroke(); } };
    ell(-170, -205, 62, 70, '#7489bd'); ell(170, -205, 62, 70, '#7489bd');
    ell(-170, -200, 30, 36, '#f2a5b8', 0); ell(170, -200, 30, 36, '#f2a5b8', 0);
    ell(0, -20, 270, 240, '#7489bd');
    ell(0, 110, 230, 140, '#93a6d8');
    ell(-70, 75, 22, 16, INK, 0); ell(70, 75, 22, 16, INK, 0);
    ell(-195, 40, 46, 28, 'rgba(242,165,184,.9)', 0); ell(195, 40, 46, 28, 'rgba(242,165,184,.9)', 0);
    for (const x of [-95, 95]) { ell(x, -95, 52, 58, '#ffffff', 14); ell(x + 8, -88, 28, 32, INK, 0); ell(x - 2, -102, 11, 11, '#ffffff', 0); }
    g.beginPath(); g.arc(0, 150, 60, 0.15 * Math.PI, 0.85 * Math.PI); g.lineWidth = 16; g.strokeStyle = INK; g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.center.set(0.5, 0.5);
  return tex;
}

function toonRamp() {
  const t = new THREE.DataTexture(new Uint8Array([110, 185, 255]), 3, 1, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
  return t;
}

function starSprite(color, size) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.translate(64, 64);
  g.beginPath();
  for (let i = 0; i < 8; i++) { const r = i % 2 ? 16 : 56, a = (i / 8) * Math.PI * 2 - Math.PI / 2; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
  g.closePath(); g.fillStyle = color; g.fill(); g.lineWidth = 7; g.lineJoin = 'round'; g.strokeStyle = INK; g.stroke();
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  s.scale.setScalar(size);
  return s;
}

function start() {
  const canvas = stage.querySelector('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, matchMedia('(max-width: 760px)').matches ? 1.5 : 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  camera.position.set(0, 0, 9);
  const sun = new THREE.DirectionalLight(0xffffff, 2.4); sun.position.set(-3, 4, 5); scene.add(sun);
  scene.add(new THREE.AmbientLight(0xbcd0ff, 1.2));

  const ramp = toonRamp();
  const toon = (color, extra = {}) => new THREE.MeshToonMaterial({ color, gradientMap: ramp, ...extra });
  const inkMat = new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide });
  // Контур «как в мультфильме»: та же форма чуть больше, вывернутая наизнанку и залитая тушью
  const outline = (mesh, k) => { const o = new THREE.Mesh(mesh.geometry, inkMat); o.scale.setScalar(k); mesh.add(o); return mesh; };

  // ---------- Монета ----------
  const R = 1.45, T = 0.36;
  const spinner = new THREE.Group(), squash = new THREE.Group(), coin = new THREE.Group();
  squash.add(coin); spinner.add(squash); scene.add(spinner);
  const front = faceCanvas('front'), backTex = faceCanvas('back');
  front.rotation = Math.PI / 2; backTex.rotation = -Math.PI / 2;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(R, R, T, 96, 1), [toon(0x5b8cff), toon(0xffffff, { map: front }), toon(0xffffff, { map: backTex })]);
  body.rotation.x = Math.PI / 2;
  coin.add(body);
  const ink = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.07, R + 0.07, T + 0.1, 96, 1), inkMat);
  ink.rotation.x = Math.PI / 2; coin.add(ink);
  // рифлёный гурт — тёмные «зубчики» по ребру
  const notches = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.03, T * 0.6), new THREE.MeshBasicMaterial({ color: 0x2c4fa8 }), 48);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1);
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    e.set(0, 0, a); q.setFromEuler(e);
    m4.compose(new THREE.Vector3(Math.cos(a) * (R + 0.01), Math.sin(a) * (R + 0.01), 0), q, one);
    notches.setMatrixAt(i, m4);
  }
  coin.add(notches);

  // ---------- Окружение: тень на «полу», пунктирная орбита с нодами, звёздочки ----------
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 48), new THREE.MeshBasicMaterial({ color: 0x5b8cff, transparent: true, opacity: 0.22, depthWrite: false }));
  shadow.position.set(0, -2.05, -0.5); scene.add(shadow);

  const orbit = new THREE.Group(); orbit.rotation.set(1.2, 0, 0.18); scene.add(orbit);
  const dashes = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.035, 0.16, 4, 8), new THREE.MeshBasicMaterial({ color: 0x8fb0ff, transparent: true, opacity: 0.55 }), 40);
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    e.set(0, 0, a); q.setFromEuler(e);
    m4.compose(new THREE.Vector3(Math.cos(a) * 2.3, Math.sin(a) * 2.3, 0), q, one);
    dashes.setMatrixAt(i, m4);
  }
  orbit.add(dashes);
  const nodes = [0x5b8cff, 0xffffff, 0xf2a5b8].map((col, i) => ({ n: outline(new THREE.Mesh(new THREE.SphereGeometry(i === 1 ? 0.17 : 0.13, 24, 16), toon(col)), 1.22), a: (i / 3) * Math.PI * 2 }));
  nodes.forEach((nd) => orbit.add(nd.n));

  const stars = [];
  const STAR_COLORS = ['#ffffff', '#8fb0ff', '#f2a5b8', '#ffe08a'];
  const tmpV = new THREE.Vector3();
  for (let i = 0; i < 14; i++) {
    const s = starSprite(STAR_COLORS[i % STAR_COLORS.length], 0.32);
    scene.add(s);
    stars.push({ s, a: Math.random() * Math.PI * 2, r: 2.1 + Math.random() * 1.1, y: (Math.random() - 0.5) * 3, ph: Math.random() * 6, vx: 0, vy: 0, burst: 0 });
  }

  // ---------- Ввод: драг с инерцией, наклон за курсором, клик — подбросить ----------
  let angle = -0.4, vel = 0.5, dragging = false, lastX = 0, moved = 0;
  let flip = 0, flipFrom = 0, flipTo = 0, land = 0, nextFlip = 4;
  const tilt = new THREE.Vector2(), tiltTarget = new THREE.Vector2();
  stage.addEventListener('pointerdown', (ev) => { dragging = true; moved = 0; lastX = ev.clientX; stage.setPointerCapture(ev.pointerId); stage.classList.add('grab'); });
  stage.addEventListener('pointermove', (ev) => {
    const r = stage.getBoundingClientRect();
    tiltTarget.set(((ev.clientX - r.left) / r.width) * 2 - 1, ((ev.clientY - r.top) / r.height) * 2 - 1);
    if (!dragging) return;
    const dx = ev.clientX - lastX; lastX = ev.clientX; moved += Math.abs(dx);
    angle += dx * 0.012; vel = dx * 0.7; flip = 0;
  });
  const end = () => { if (!dragging) return; dragging = false; stage.classList.remove('grab'); if (moved < 4) toss(); };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('pointerleave', () => tiltTarget.set(0, 0));
  stage.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toss(); } });
  function toss() {
    if (flip > 0) return;
    flipFrom = angle; flipTo = angle + Math.PI * 4 + (Math.random() > 0.5 ? Math.PI : 0);
    flip = 1e-6; vel = 0;
    stars.forEach((st) => { st.burst = 1; st.vx = Math.cos(st.a) * (2 + Math.random() * 2); st.vy = 1 + Math.random() * 2.5; });
  }

  // ---------- Размер и цикл ----------
  const resize = () => { const w = stage.clientWidth, h = stage.clientHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  new ResizeObserver(resize).observe(stage);
  resize();
  let visible = true;
  new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) loop(); }).observe(stage);

  const clock = new THREE.Clock();
  let raf = 0;
  function frame() {
    raf = 0;
    const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
    tilt.lerp(tiltTarget, 1 - Math.exp(-dt * 5));

    // бросок: присед → полёт с вращением → приземление с «пружинкой»
    let sx = 1, sy = 1, lift = 0;
    if (flip > 0) {
      flip = Math.min(1, flip + dt / 1.3);
      if (flip < 0.12) { const k = Math.sin((flip / 0.12) * Math.PI / 2); sx = 1 + 0.16 * k; sy = 1 - 0.2 * k; }
      else {
        const k = (flip - 0.12) / 0.88, arc = Math.sin(k * Math.PI);
        lift = arc * 1.3;
        sx = 1 - 0.08 * arc; sy = 1 + 0.12 * arc;
        angle = flipFrom + (flipTo - flipFrom) * (1 - (1 - k) ** 3);
      }
      if (flip >= 1) { flip = 0; land = 1; vel = 0.3; }
    } else if (!dragging) {
      vel += (0.3 - vel) * (1 - Math.exp(-dt * 0.8));
      angle += vel * dt;
      if (t > nextFlip && !reduce) { toss(); nextFlip = t + 7 + Math.random() * 4; }
    }
    if (land > 0) {
      land = Math.max(0, land - dt * 2.2);
      const w = Math.sin((1 - land) * Math.PI * 3) * land;
      sx += w * 0.18; sy -= w * 0.22;
    }
    squash.scale.set(sx, sy, sx);
    spinner.rotation.y = angle;
    spinner.rotation.x = tilt.y * 0.3 + Math.sin(t * 0.9) * 0.06;
    spinner.rotation.z = -tilt.x * 0.12 + Math.sin(t * 0.7) * 0.04;
    spinner.position.y = Math.sin(t * 1.6) * 0.1 + lift + 0.1;
    const sh = 1 - lift * 0.25;
    shadow.scale.set(1.5 * sh, 0.28 * sh, 1);
    shadow.material.opacity = 0.22 - lift * 0.08;

    orbit.rotation.z += dt * 0.15;
    nodes.forEach((nd) => { nd.a += dt * 0.7; nd.n.position.set(Math.cos(nd.a) * 2.3, Math.sin(nd.a) * 2.3, 0); });
    stars.forEach((st) => {
      if (st.burst > 0) {
        st.burst = Math.max(0, st.burst - dt * 0.9);
        st.s.position.x += st.vx * dt; st.s.position.y += st.vy * dt; st.vy -= dt * 4;
        st.s.material.rotation += dt * 6;
      } else {
        st.a += dt * 0.12;
        tmpV.set(Math.cos(st.a) * st.r, st.y + Math.sin(t * 1.2 + st.ph) * 0.15, Math.sin(st.a) * st.r * 0.4 - 0.6);
        st.s.position.lerp(tmpV, 1 - Math.exp(-dt * 2));
        st.s.material.rotation = Math.sin(t + st.ph) * 0.3;
      }
      st.s.scale.setScalar(0.32 * (0.75 + 0.35 * Math.max(0, Math.sin(t * 2.2 + st.ph))));
    });

    renderer.render(scene, camera);
    if (!reduce) loop();
  }
  function loop() { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); }
  document.addEventListener('visibilitychange', loop);
  if (reduce) { frame(); stage.addEventListener('pointermove', () => requestAnimationFrame(frame)); } else loop();
  canvas.classList.add('ready');
  document.documentElement.classList.add('has-coin');
}

// Запуск в конце модуля (после объявления констант); при сбое WebGL остаётся SVG-логотип
if (stage && webglOk()) { try { start(); } catch (err) { console.warn('ABM coin:', err); document.documentElement.classList.remove('will-3d'); } } else document.documentElement.classList.remove('will-3d');
