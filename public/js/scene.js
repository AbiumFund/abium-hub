// Abium Hub — 3D-сцена главной: бегемотик, сфера блоков и «река вкладов» (поток светящихся капель), управляемые курсором и скроллом.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const canvas = document.getElementById('scene');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

function webglOk() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}

// Если WebGL не поднялся или видеокарта сбросила контекст (бывает на 4K при большом буфере) —
// убираем 3D и показываем статичную картинку, а не пустое место.
function fallback() { document.documentElement.classList.remove('has-3d', 'will-3d'); canvas?.remove(); }
if (canvas && webglOk()) { try { start(); } catch (e) { console.warn('3D отключено:', e); fallback(); } } else fallback();

function start() {
  document.documentElement.classList.add('has-3d');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); fallback(); });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x0b1220, 9, 22);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 60);
  camera.position.set(0, 0, 11);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const key = new THREE.PointLight(0x5b8cff, 60, 30); key.position.set(-4, 3, 6); scene.add(key);
  const rim = new THREE.PointLight(0xb18cff, 40, 30); rim.position.set(5, -2, -3); scene.add(rim);
  scene.add(new THREE.AmbientLight(0x8fb0ff, 0.25));

  // ---------- В центре сферы — бегемотик Abium (талисман сообщества) ----------
  const world = new THREE.Group();
  scene.add(world);
  const core = new THREE.Group();   // живёт в сцене (не крутится вместе со сферой), повторяет позицию world
  scene.add(core);
  const hippo = new THREE.Group();
  core.add(hippo);
  const clay = (color, extra = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.42, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.35, sheen: 0.6, sheenColor: new THREE.Color(0xb9cbff), ...extra });
  const skin = clay(0x7489bd), snoutSkin = clay(0x93a6d8), pink = clay(0xf2a5b8, { sheenColor: new THREE.Color(0xffd6e2) });
  const dark = new THREE.MeshPhysicalMaterial({ color: 0x0b1220, roughness: 0.15, clearcoat: 1 });
  const white = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.2, clearcoat: 1 });
  const ball = (r, mat, pos, sc = [1, 1, 1], seg = 40) => { const m = new THREE.Mesh(new THREE.SphereGeometry(r, seg, Math.round(seg * 0.6)), mat); m.position.set(...pos); m.scale.set(...sc); return m; };
  // голова и мордочка
  hippo.add(ball(0.62, skin, [0, 0.05, 0], [1, 0.92, 0.9], 56));
  hippo.add(ball(0.46, snoutSkin, [0, -0.25, 0.4], [1.22, 0.8, 0.86], 56));
  for (const sx of [-1, 1]) {
    hippo.add(ball(0.055, dark, [sx * 0.16, -0.13, 0.79], [1, 0.75, 0.5], 20));                 // ноздри
    hippo.add(ball(0.1, new THREE.MeshBasicMaterial({ color: 0xf2a5b8, transparent: true, opacity: 0.75 }), [sx * 0.44, -0.12, 0.43], [1, 0.6, 0.35], 20)); // румянец
    const ear = new THREE.Group();
    ear.position.set(sx * 0.4, 0.55, 0.02); ear.rotation.z = -sx * 0.35;
    ear.add(ball(0.13, skin, [0, 0, 0], [0.85, 1, 0.55], 24));
    ear.add(ball(0.075, pink, [0, 0, 0.05], [0.8, 1, 0.4], 20));
    hippo.add(ear);
  }
  // глаза: белок, зрачок, блик — в группе, чтобы моргать и смотреть на курсор
  const eyes = [], pupils = [], ears = hippo.children.filter((c) => c.isGroup);
  for (const sx of [-1, 1]) {
    const eye = new THREE.Group();
    eye.position.set(sx * 0.23, 0.2, 0.47);
    eye.add(ball(0.13, white, [0, 0, 0], [1, 1.08, 0.7], 28));
    const pupil = new THREE.Group();
    pupil.add(ball(0.078, dark, [0, 0, 0.07], [1, 1.08, 0.6], 24));
    pupil.add(ball(0.026, new THREE.MeshBasicMaterial({ color: 0xffffff }), [-0.025, 0.03, 0.12], [1, 1, 0.5], 12));
    eye.add(pupil);
    hippo.add(eye); eyes.push(eye); pupils.push(pupil);
  }
  // улыбка
  const smile = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.017, 8, 28, Math.PI), dark);
  smile.position.set(0, -0.36, 0.76); smile.rotation.set(0.35, 0, Math.PI);
  hippo.add(smile);
  // маленький значок ABM на макушке — светящаяся «нода»
  const glow = ball(0.07, new THREE.MeshBasicMaterial({ color: 0x8fb0ff }), [0, 0.66, 0.12], [1, 1, 1], 20);
  hippo.add(glow);
  hippo.scale.setScalar(1.55);
  const halo = new THREE.Mesh(new THREE.SphereGeometry(1.25, 32, 16), new THREE.MeshBasicMaterial({ color: 0x5b8cff, transparent: true, opacity: 0.07, depthWrite: false }));
  core.add(halo);
  const winV = new THREE.Vector3();
  let blinkAt = 1.5, blink = 0, hop = 0;

  // ---------- Блоки: глифы рисуем на canvas (иконки сообщества) ----------
  const GLYPHS = [
    'M16 7.5 8.5 24M16 7.5 23.5 24M11.2 18h9.6', // логотип A (в координатах 32)
    'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
    'M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z',
    'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4',
    'M20 6 9 17l-5-5',
    'M13 2 3 14h9l-1 8 10-12h-9z',
    'M3 11h18v11H3zM7 11V7a5 5 0 0 1 10 0v4',
    'M12 2 2 7l10 5 10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  ];
  function glyphTexture(i, light) {
    const s = 256;
    const c = document.createElement('canvas'); c.width = c.height = s;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, s, s);
    if (light) { grad.addColorStop(0, '#f2f5fb'); grad.addColorStop(1, '#c9d6f2'); } else { grad.addColorStop(0, '#1d2f55'); grad.addColorStop(1, '#0d1729'); }
    g.fillStyle = grad; g.fillRect(0, 0, s, s);
    g.strokeStyle = light ? 'rgba(11,18,32,.12)' : 'rgba(143,176,255,.25)'; g.lineWidth = 6; g.strokeRect(14, 14, s - 28, s - 28);
    const unit = i === 0 ? 32 : 24;
    g.save(); g.translate(s / 2, s / 2); g.scale(118 / unit, 118 / unit); g.translate(-unit / 2, -unit / 2);
    g.strokeStyle = light ? '#0b1220' : '#8fb0ff'; g.lineWidth = unit === 32 ? 2.6 : 2; g.lineCap = 'round'; g.lineJoin = 'round';
    g.stroke(new Path2D(GLYPHS[i]));
    if (i === 0) { g.fillStyle = light ? '#5b8cff' : '#e8ecf4'; for (const [x, y] of [[16, 7.5], [8.5, 24], [23.5, 24]]) { g.beginPath(); g.arc(x, y, 2.6, 0, Math.PI * 2); g.fill(); } }
    g.restore();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }
  const blockGeo = new RoundedBoxGeometry(0.5, 0.5, 0.5, 4, 0.07);
  const mats = [];
  GLYPHS.forEach((_, i) => {
    mats.push(new THREE.MeshPhysicalMaterial({ map: glyphTexture(i, true), roughness: 0.28, metalness: 0.05, clearcoat: 1, clearcoatRoughness: 0.12 }));
    mats.push(new THREE.MeshPhysicalMaterial({ map: glyphTexture(i, false), roughness: 0.22, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 }));
  });
  const accentMat = new THREE.MeshPhysicalMaterial({ color: 0x5b8cff, roughness: 0.25, metalness: 0.2, clearcoat: 1, emissive: 0x16306e, emissiveIntensity: 0.6 });

  const N = innerWidth < 700 ? 36 : 58;
  const blocks = [];
  const rand = (a, b) => a + Math.random() * (b - a);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < N; i++) {
    const mat = i % 7 === 3 ? accentMat : mats[(i * 5) % mats.length];
    const mesh = new THREE.Mesh(blockGeo, mat);
    // Сфера Фибоначчи — равномерное покрытие
    const y = 1 - (i / (N - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const th = golden * i;
    const sphere = new THREE.Vector3(Math.cos(th) * r, y, Math.sin(th) * r).multiplyScalar(2.45);
    const sphereQ = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(sphere, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)));
    const scatter = new THREE.Vector3(rand(-8, 8), rand(-4.5, 4.5), rand(-4, 2.5));
    const scatterQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(rand(0, 6.3), rand(0, 6.3), rand(0, 6.3)));
    mesh.position.copy(scatter);
    mesh.quaternion.copy(scatterQ);
    world.add(mesh);
    blocks.push({ mesh, sphere, sphereQ, scatter, scatterQ, push: new THREE.Vector3(), spin: rand(-0.6, 0.6), phase: rand(0, 6.3) });
  }

  // ---------- Река вкладов: мягкий поток светящихся капель + плывущие кубики ----------
  // Вместо металлической цепи — спокойная «река» в цветах сайта: без бликов и резкого свечения.
  function dotTexture() {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.35, 'rgba(255,255,255,.55)'); r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
  const DROPS = innerWidth < 700 ? 700 : 1500;
  const dropPos = new Float32Array(DROPS * 3);
  const dropCol = new Float32Array(DROPS * 3);
  const drops = [];
  const palette = [new THREE.Color(0x5b8cff), new THREE.Color(0x8fb0ff), new THREE.Color(0x8c9cff), new THREE.Color(0xb9c7ec)];
  for (let i = 0; i < DROPS; i++) {
    // Плотнее к середине русла, реже к берегам
    const lane = (Math.random() + Math.random() + Math.random()) / 1.5 - 1;
    const c = palette[i % palette.length].clone().multiplyScalar(0.55 + Math.random() * 0.45);
    dropCol.set([c.r, c.g, c.b], i * 3);
    drops.push({ u0: Math.random(), speed: 0.0045 + Math.random() * 0.004, lane, depth: (Math.random() - 0.5) * 0.5, phase: Math.random() * 6.3 });
  }
  const dropGeo = new THREE.BufferGeometry();
  dropGeo.setAttribute('position', new THREE.BufferAttribute(dropPos, 3).setUsage(THREE.DynamicDrawUsage));
  dropGeo.setAttribute('color', new THREE.BufferAttribute(dropCol, 3));
  const dropMat = new THREE.PointsMaterial({ size: 0.13, map: dotTexture(), vertexColors: true, transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
  const river = new THREE.Points(dropGeo, dropMat);
  river.frustumCulled = false;
  scene.add(river);
  // Мягкая дымка: те же капли крупными полупрозрачными пятнами — река светится ровно, без бликов
  const hazeMat = new THREE.PointsMaterial({ size: 0.7, map: dropMat.map, vertexColors: true, transparent: true, opacity: 0.05, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
  const haze = new THREE.Points(dropGeo, hazeMat);
  haze.frustumCulled = false;
  scene.add(haze);

  // Плывущие по реке кубики-«вклады»: матовые, в палитре лого
  const FLOATS = 16;
  const floatGeo = new RoundedBoxGeometry(0.26, 0.26, 0.26, 3, 0.07);
  const floatMats = [0x8c9cff, 0x4a56e2, 0xb9c7ec].map((c) => new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, metalness: 0, clearcoat: 0.3, sheen: 0.5, sheenColor: new THREE.Color(0xb9cbff) }));
  const floats = Array.from({ length: FLOATS }, (_, i) => {
    const m = new THREE.Mesh(floatGeo, floatMats[i % floatMats.length]);
    scene.add(m);
    return { mesh: m, u0: i / FLOATS + Math.random() * 0.03, lane: (Math.random() - 0.5) * 1.1, spin: (Math.random() - 0.5) * 0.8, phase: Math.random() * 6.3, scale: 0.75 + Math.random() * 0.5 };
  });

  // Три траектории (длины ~25):
  // A — герой: диагональ снизу слева вверх направо, под заголовком;
  // B — блок «Направления»: справа, огибает сферу и не заходит за список слева;
  // C — блок «Поток»: горизонталь в нижней трети, под карточками.
  // Концы каждой траектории продлены на 20 единиц по касательной далеко за экран:
  // капли переходят с конца на начало за краями, поэтому поток не рвётся.
  const EXT = 20;
  const mk = (pts) => {
    const v = pts.map((p) => new THREE.Vector3(...p));
    const head = v[0].clone().sub(v[1]).normalize().multiplyScalar(EXT).add(v[0]);
    const tail = v.at(-1).clone().sub(v.at(-2)).normalize().multiplyScalar(EXT).add(v.at(-1));
    return new THREE.CatmullRomCurve3([head, ...v, tail]);
  };
  const curveA = mk([[-12, -4.2, 0.4], [-6.5, -3.3, 1.8], [-2, -2.4, 2.6], [2.5, -1.2, 2.4], [7, 0.6, 1], [12, 2.6, -0.8]]);
  const curveB = mk([[7.8, 10, -2], [4.6, 5, 0.6], [3.2, 1.2, 2.2], [3.4, -2.2, 2], [5, -6, 0.4], [8.3, -10.5, -2]]);
  const curveC = mk([[-12.5, -2.9, 0.8], [-6, -2.6, 2], [0, -2.75, 2.6], [6, -2.6, 2], [12.5, -2.9, 0.8]]);
  // Кривые заранее разбиты на таблицы точек и касательных — в кадре только интерполяция.
  const SAMPLES = 600;
  const table = (curve) => {
    const pts = new Float32Array((SAMPLES + 1) * 3), tans = new Float32Array((SAMPLES + 1) * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i <= SAMPLES; i++) {
      curve.getPointAt(i / SAMPLES, v); pts.set([v.x, v.y, v.z], i * 3);
      curve.getTangentAt(i / SAMPLES, v); tans.set([v.x, v.y, v.z], i * 3);
    }
    return { pts, tans };
  };
  const tabs = [table(curveA), table(curveB), table(curveC)];
  const W3 = [0, 0, 0];
  const pos = new THREE.Vector3(), tan = new THREE.Vector3(), side = new THREE.Vector3();
  const FWD = new THREE.Vector3(0, 0, 1);
  /** Точка и касательная смешанной траектории в параметре u. */
  function sampleRiver(u) {
    const f = u * SAMPLES, i0 = Math.floor(f), i1 = Math.min(SAMPLES, i0 + 1), fr = f - i0;
    pos.set(0, 0, 0); tan.set(0, 0, 0);
    for (let k = 0; k < 3; k++) {
      const w = W3[k];
      if (w < 1e-4) continue;
      const { pts, tans } = tabs[k];
      for (let a = 0; a < 3; a++) {
        pos.setComponent(a, pos.getComponent(a) + w * (pts[i0 * 3 + a] * (1 - fr) + pts[i1 * 3 + a] * fr));
        tan.setComponent(a, tan.getComponent(a) + w * (tans[i0 * 3 + a] * (1 - fr) + tans[i1 * 3 + a] * fr));
      }
    }
    tan.normalize();
    side.crossVectors(tan, FWD).normalize(); // поперёк русла в плоскости экрана
  }
  const X = new THREE.Vector3(1, 0, 0), tmpV = new THREE.Vector3();
  const qSpin = new THREE.Quaternion(), eSpin = new THREE.Euler();

  // ---------- Ввод ----------
  const pointer = new THREE.Vector2(0, 0);
  const pointerTarget = new THREE.Vector2(0, 0);
  const ray = new THREE.Raycaster();
  let pointerActive = false;
  addEventListener('pointermove', (e) => {
    pointerTarget.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    pointerActive = true;
  }, { passive: true });
  addEventListener('pointerleave', () => { pointerActive = false; });

  let form = 0;           // 0 — россыпь, 1 — сфера
  let formTarget = 1;
  let reassembleAt = 0;
  const hero = document.querySelector('[data-hero]');
  hero?.addEventListener('click', (e) => {
    if (e.target.closest('a, button')) return;
    formTarget = 0; reassembleAt = performance.now() + 650; hop = 1;
    blocks.forEach((b) => { b.scatter.set(rand(-8, 8), rand(-4.5, 4.5), rand(-4, 2.5)); b.scatterQ.setFromEuler(new THREE.Euler(rand(0, 6.3), rand(0, 6.3), rand(0, 6.3))); });
  });
  addEventListener('keydown', (e) => { if (e.key === ' ' && document.activeElement === document.body && scrollY < innerHeight * 0.5) { e.preventDefault(); hero?.click(); } });

  // ---------- Размер и скролл ----------
  let W = 0, H = 0, mobile = false, mobileTopPx = 200, mobileScale = 0.5;
  function resize() {
    W = innerWidth; H = innerHeight; mobile = W < 900;
    // Положение сферы на телефоне берём из CSS: середина зарезервированной над текстом области
    const pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hero-3d-space')) || 0;
    const headerH = document.querySelector('.header')?.getBoundingClientRect().bottom || 70;
    mobileTopPx = headerH + (pad || 230) / 2 + 8;
    mobileScale = Math.min(0.55, Math.max(0.36, W / 720));
    // Буфер не больше ~4K (8,3 Мп): на 4K-мониторах с масштабом 150–200 % иначе выходило 6720×3780 и больше
    const cap = matchMedia('(max-width: 760px)').matches ? 1.5 : 1.75;
    renderer.setPixelRatio(Math.max(0.75, Math.min(devicePixelRatio, cap, Math.sqrt(3840 * 2160 / (W * H)))));
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.fov = mobile ? 48 : 38;
    camera.updateProjectionMatrix();
  }
  resize();
  addEventListener('resize', resize);

  const zoneEnd = document.querySelector('[data-3d-end]');
  let scrollP = 0;
  const onScroll = () => {
    scrollP = scrollY / Math.max(1, H);
    const end = zoneEnd ? (zoneEnd.getBoundingClientRect().top + scrollY) / H : 3;
    let fade = THREE.MathUtils.clamp((end - scrollP - 0.05) / 0.45, 0, 1);
    // На телефоне 3D уходит, как только начинается текст ниже героя — не перекрывает списки и карточки
    if (mobile) fade = Math.min(fade, THREE.MathUtils.clamp(1 - (scrollP - 0.25) / 0.35, 0, 1));
    canvas.style.opacity = String(fade);
    visible = fade > 0.01;
  };
  let visible = true;
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
  const smooth = (a, b, t) => THREE.MathUtils.smoothstep(t, a, b);
  const clock = new THREE.Clock();
  let raf = 0;

  function frame() {
    raf = 0;
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    if (reassembleAt && performance.now() > reassembleAt) { formTarget = 1; reassembleAt = 0; }
    form += (formTarget - form) * (1 - Math.exp(-dt * (formTarget > form ? 1.6 : 4)));
    pointer.lerp(pointerTarget, 1 - Math.exp(-dt * 6));

    // Фазы скролла: 0 — герой, 1 — список направлений, 2 — светящаяся цепь
    const p1 = smooth(0.15, 1, scrollP);
    const p2 = smooth(0.95, 1.6, scrollP);
    const heroX = mobile ? 0 : 2.9;
    // На телефоне сфера стоит над заголовком: центр — на высоте mobileTopPx от верха экрана (место под неё
    // резервирует CSS .x-hero-in padding-top), чтобы не перекрывать текст.
    const unitsPerPx = (2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / H;
    const mobileY = (H / 2 - mobileTopPx) * unitsPerPx;
    world.position.set(
      THREE.MathUtils.lerp(heroX, mobile ? 0 : 3.4, p1) + pointer.x * 0.25,
      THREE.MathUtils.lerp(mobile ? mobileY : -0.25, mobile ? mobileY + 6 : 0.3, p1) + pointer.y * 0.18 + Math.sin(t * 0.7) * 0.06,
      THREE.MathUtils.lerp(0, -1.6, p1) - p2 * 1.5,
    );
    world.rotation.y += dt * (0.16 + p1 * 0.2);
    world.rotation.x = THREE.MathUtils.lerp(world.rotation.x, -pointer.y * 0.35 + 0.15, 1 - Math.exp(-dt * 3));
    world.rotation.z = THREE.MathUtils.lerp(world.rotation.z, pointer.x * 0.12, 1 - Math.exp(-dt * 3));
    const s = THREE.MathUtils.lerp(mobile ? mobileScale : 0.9, mobile ? mobileScale * 0.6 : 0.78, p1);
    world.scale.setScalar(s);

    // Бегемотик: следит за курсором, моргает, покачивается, подпрыгивает при пересборке
    core.position.copy(world.position);
    core.scale.setScalar(s);
    hippo.rotation.y = THREE.MathUtils.lerp(hippo.rotation.y, pointer.x * 0.55, 1 - Math.exp(-dt * 4));
    hippo.rotation.x = THREE.MathUtils.lerp(hippo.rotation.x, -pointer.y * 0.35, 1 - Math.exp(-dt * 4));
    hippo.rotation.z = Math.sin(t * 1.1) * 0.06;
    hop = Math.max(0, hop - dt * 1.8);
    hippo.position.y = Math.sin(t * 1.6) * 0.06 + Math.sin(hop * Math.PI) * 0.35;
    if (t > blinkAt) { blink = 1; blinkAt = t + 2.5 + Math.random() * 3; }
    blink = Math.max(0, blink - dt * 7);
    const surprised = 1 - form; // в россыпи глаза круглее
    for (const e of eyes) { e.scale.set(1 + surprised * 0.2, Math.max(0.08, 1 - Math.sin(blink * Math.PI)) * (1 + surprised * 0.25), 1); }
    for (const pu of pupils) pu.position.set(pointer.x * 0.035, pointer.y * 0.03, 0);
    ears.forEach((e, i) => { e.rotation.x = Math.sin(t * 3 + i) * 0.12 + Math.sin(hop * Math.PI) * 0.4; });
    const pulse = 0.85 + Math.sin(t * 2.2) * 0.15;
    glow.scale.setScalar(pulse);
    halo.scale.setScalar(1 + Math.sin(t * 2.2) * 0.06);

    // Луч курсора в локальных координатах «мира» — блоки отталкиваются
    let localRay = null;
    if (pointerActive && !mobile) {
      ray.setFromCamera(pointer, camera);
      const inv = new THREE.Matrix4().copy(world.matrixWorld).invert();
      localRay = ray.ray.clone().applyMatrix4(inv);
    }
    const scatterMix = Math.max(1 - form, p2 * 0.85);
    const k = ease(THREE.MathUtils.clamp(1 - scatterMix, 0, 1));
    for (const b of blocks) {
      tmpV.lerpVectors(b.scatter, b.sphere, k);
      tmpV.y += Math.sin(t * 0.9 + b.phase) * 0.08 * (1 - k * 0.6);
      if (localRay) {
        const d = localRay.distanceToPoint(tmpV);
        if (d < 1.3) {
          const closest = localRay.closestPointToPoint(tmpV, new THREE.Vector3());
          const dir = tmpV.clone().sub(closest).normalize();
          b.push.lerp(dir.multiplyScalar((1.3 - d) * 1.1), 0.2);
        } else b.push.multiplyScalar(0.92);
      } else b.push.multiplyScalar(0.92);
      // «Окошко» к бегемотику: кубики, проходящие прямо перед ним, расступаются и уменьшаются
      winV.copy(tmpV).applyQuaternion(world.quaternion);
      const front = THREE.MathUtils.smoothstep(winV.z / Math.max(winV.length(), 0.001), 0.55, 0.9) * k;
      tmpV.multiplyScalar(1 + front * 0.45);
      b.mesh.scale.setScalar(1 - front * 0.55);
      b.mesh.position.copy(tmpV).add(b.push);
      b.mesh.quaternion.slerpQuaternions(b.scatterQ, b.sphereQ, k);
      if (k < 0.98) b.mesh.rotateOnAxis(X, t * b.spin * (1 - k));
    }

    // Река: капли текут вдоль смешанной траектории, слегка колышутся и расходятся по ширине русла.
    const mixAB = smooth(0.3, 0.95, scrollP);
    const mixBC = smooth(1.2, 1.7, scrollP);
    W3[0] = (1 - mixAB) * (1 - mixBC); W3[1] = mixAB * (1 - mixBC); W3[2] = mixBC;
    const width = 0.42 + p2 * 0.25;
    for (let i = 0; i < DROPS; i++) {
      const d = drops[i];
      const u = (d.u0 + t * d.speed) % 1;
      sampleRiver(u);
      const wob = Math.sin(t * 1.3 + d.phase + u * 20) * 0.05;
      const off = d.lane * width + wob;
      dropPos[i * 3] = pos.x + side.x * off + pointer.x * 0.12;
      dropPos[i * 3 + 1] = pos.y + side.y * off + Math.sin(u * 9 - t * 0.9) * 0.1 + pointer.y * 0.12 * Math.sin(u * Math.PI);
      dropPos[i * 3 + 2] = pos.z + d.depth;
    }
    dropGeo.attributes.position.needsUpdate = true;
    dropMat.opacity = 0.75 + p2 * 0.15;
    dropMat.size = 0.17 + p2 * 0.04;
    hazeMat.opacity = 0.05 + p2 * 0.03;
    for (const f of floats) {
      // На узком экране плывущие кубики проходят прямо по тексту — там их не показываем
      f.mesh.visible = !mobile;
      if (mobile) continue;
      const u = (f.u0 + t * 0.0032) % 1;
      sampleRiver(u);
      const off = f.lane * width;
      f.mesh.position.set(
        pos.x + side.x * off + pointer.x * 0.12,
        pos.y + side.y * off + Math.sin(u * 9 - t * 0.9) * 0.1 + Math.sin(t * 1.7 + f.phase) * 0.06 + 0.05,
        pos.z + 0.15,
      );
      eSpin.set(Math.sin(t * 0.8 + f.phase) * 0.35, t * f.spin + f.phase, Math.cos(t * 0.7 + f.phase) * 0.25);
      qSpin.setFromEuler(eSpin);
      f.mesh.quaternion.copy(qSpin);
      f.mesh.scale.setScalar(f.scale * (0.9 + p2 * 0.25));
    }
    key.color.setHSL(0.62 - p2 * 0.06, 1, 0.65);

    camera.position.x = pointer.x * 0.4;
    camera.position.y = pointer.y * 0.25 - p1 * 0.4;
    camera.lookAt(0, -p1 * 0.4, 0);

    renderer.render(scene, camera);
    if (!reduce) schedule();
  }
  function schedule() { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); }
  document.addEventListener('visibilitychange', schedule);
  addEventListener('scroll', schedule, { passive: true });
  if (reduce) { form = 1; formTarget = 1; frame(); addEventListener('resize', () => frame()); addEventListener('scroll', () => requestAnimationFrame(frame), { passive: true }); } else schedule();
  canvas.classList.add('ready');
}
