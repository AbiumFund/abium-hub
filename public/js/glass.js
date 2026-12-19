// Liquid Glass: блик на стекле следует за курсором или пальцем (переменные --lx/--ly).
(() => {
  const SEL = '.btn, .nav a, .card, .bal-chip, .pill, .seg a, .tabs a';
  let el = null, raf = 0, ev = null;
  const paint = () => {
    raf = 0;
    if (!el || !ev) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--lx', `${(((ev.clientX - r.left) / r.width) * 100).toFixed(1)}%`);
    el.style.setProperty('--ly', `${(((ev.clientY - r.top) / r.height) * 100).toFixed(1)}%`);
  };
  const reset = (t) => { t.style.removeProperty('--lx'); t.style.removeProperty('--ly'); };
  const move = (e) => {
    const t = e.target.closest?.(SEL) || null;
    if (t !== el) { if (el) reset(el); el = t; }
    ev = e;
    if (el && !raf) raf = requestAnimationFrame(paint);
  };
  addEventListener('pointermove', move, { passive: true });
  addEventListener('pointerdown', move, { passive: true });
  document.addEventListener('pointerleave', () => { if (el) reset(el); el = null; });
})();
