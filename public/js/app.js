// Abium Hub — клиентский JS. Без фреймворков и без inline-кода (строгая CSP).
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const csrf = () => $('meta[name="csrf-token"]')?.content ?? '';

  async function post(url, body = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`);
    return data;
  }

  // Лента меню кабинета на телефоне: активная вкладка сразу видна
  if (matchMedia('(max-width: 899px)').matches) {
    const cur = document.querySelector('.layout-left > aside .side-nav a[aria-current="page"]');
    if (cur) cur.parentElement.scrollLeft = cur.offsetLeft - 12;
  }

  function toast(text, type = 'ok') {
    const el = document.createElement('div');
    el.className = `alert alert-${type === 'ok' ? 'ok' : 'error'} toast`;
    el.setAttribute('role', 'status');
    el.textContent = text;
    $('#toasts').append(el);
    setTimeout(() => el.remove(), 5000);
  }
  $$('.toast').forEach((t) => setTimeout(() => t.remove(), 6000));

  // Меню
  $$('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
    const t = $(b.dataset.toggle);
    const open = t.classList.toggle('hidden') === false;
    b.setAttribute('aria-expanded', String(open));
  }));
  document.addEventListener('click', (e) => {
    $$('details.menu[open]').forEach((d) => { if (!d.contains(e.target)) d.removeAttribute('open'); });
  });

  // Поддержка: выбор заказа показывается только для темы «Заказ ABM» (DEV-24)
  $$('[data-support-form]').forEach((f) => {
    const cat = $('[data-support-cat]', f), box = $('[data-support-order]', f);
    if (!cat || !box) return;
    const sync = () => { box.classList.toggle('hidden', cat.value !== 'order'); const sel = $('select', box); if (sel) sel.required = cat.value === 'order'; };
    cat.addEventListener('change', sync); sync();
  });

  // Подтверждение опасных действий
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-confirm]');
    if (b && !window.confirm(b.dataset.confirm)) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  // Пароли: показать / сила
  $$('[data-reveal]').forEach((b) => b.addEventListener('click', () => {
    const i = $(b.dataset.reveal);
    i.type = i.type === 'password' ? 'text' : 'password';
  }));
  $$('[data-strength]').forEach((i) => {
    const bar = i.closest('.field')?.querySelector('.strength i');
    const hint = i.closest('.field')?.querySelector('[data-strength-hint]');
    i.addEventListener('input', () => {
      const v = i.value;
      let s = Math.min(4, Math.floor(v.length / 4));
      if (/[A-ZА-Я]/.test(v) && /[a-zа-я]/.test(v)) s++;
      if (/\d/.test(v)) s++;
      if (/[^\w\sа-яА-Я]/.test(v)) s++;
      if (v.length < 10) s = Math.min(s, 2);
      const pct = Math.min(100, s * 15);
      if (bar) { bar.style.width = `${pct}%`; bar.style.background = pct < 40 ? 'var(--danger)' : pct < 75 ? 'var(--warn)' : 'var(--ok)'; }
      if (hint) hint.textContent = v.length < 10 ? `Ещё ${10 - v.length} симв. минимум` : pct < 75 ? 'Неплохо. Длиннее — надёжнее.' : 'Надёжный пароль';
    });
  });

  // Регистрация: проверка логина
  const reg = $('[data-register]');
  if (reg) {
    const u = $('#username', reg);
    const hint = $('[data-hint-for="username"]', reg);
    let t;
    u.addEventListener('input', () => {
      clearTimeout(t);
      if (!/^[a-zA-Z0-9_]{3,24}$/.test(u.value)) { hint.textContent = 'Латиница, цифры и _, 3–24 символа.'; hint.className = 'hint'; return; }
      t = setTimeout(async () => {
        const r = await fetch(`/register/check?username=${encodeURIComponent(u.value)}`).then((x) => x.json()).catch(() => ({}));
        hint.textContent = r.username === false ? 'Этот логин уже занят' : 'Логин свободен';
        hint.className = r.username === false ? 'err' : 'hint ok';
      }, 350);
    });
  }

  // Бегемотик
  const PHRASES = ['Привет! Я охраняю блоки.', 'Блокчейн — моя любимая лужа.', 'Ed25519 и BLAKE3 — мои друзья.', 'Ещё один блок — и обед!', 'Включите 2FA, пожалуйста 🙏', 'Сид-фразу никому не говори!'];
  $$('[data-hippo]').forEach((w) => {
    const svg = $('svg', w);
    const pupils = $('.hippo-pupils', w);
    const say = $('.hippo-say', w);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!w.hasAttribute('data-lost') && !reduce) {
      addEventListener('pointermove', (e) => {
        const b = svg.getBoundingClientRect();
        const dx = e.clientX - (b.left + b.width / 2);
        const dy = e.clientY - (b.top + b.height * 0.4);
        const len = Math.hypot(dx, dy) || 1;
        pupils.setAttribute('transform', `translate(${((dx / len) * 3).toFixed(2)} ${((dy / len) * 2.5).toFixed(2)})`);
      }, { passive: true });
    }
    $('button', w).addEventListener('click', () => {
      svg.classList.remove('hippo-jump'); void svg.getBBox(); svg.classList.add('hippo-jump');
      say.textContent = PHRASES[Math.floor(Math.random() * PHRASES.length)];
      say.classList.remove('hidden');
      clearTimeout(w._t); w._t = setTimeout(() => say.classList.add('hidden'), 2600);
    });
  });

  // Редактор Markdown
  $$('[data-editor]').forEach((ed) => {
    const ta = $('textarea', ed);
    const pv = $('.preview', ed);
    $$('[data-md]', ed).forEach((b) => b.addEventListener('click', () => {
      const [pre, post] = b.dataset.md.replace(/\\n/g, '\n').split('|');
      const { selectionStart: s, selectionEnd: e, value } = ta;
      ta.value = value.slice(0, s) + pre + value.slice(s, e) + post + value.slice(e);
      ta.focus();
      ta.selectionStart = s + pre.length; ta.selectionEnd = e + pre.length;
    }));
    $('[data-preview]', ed)?.addEventListener('click', async (ev) => {
      const b = ev.currentTarget;
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      if (on) {
        pv.innerHTML = '<p class="dim">Загрузка…</p>';
        try { pv.innerHTML = (await post('/forum/preview', { body: ta.value })).html || '<p class="dim">Пусто</p>'; } catch (e) { pv.textContent = e.message; }
      }
      pv.classList.toggle('hidden', !on); ta.classList.toggle('hidden', on);
    });
    ta.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') ta.form?.requestSubmit(); });
    // Эмодзи и стикеры: вставляется код вида :fire:, картинку подставляет сервер (DEV-17)
    const pop = $('[data-emoji-pop]', ed), tog = $('[data-emoji-toggle]', ed);
    if (pop && tog) {
      const show = (on) => { pop.classList.toggle('hidden', !on); tog.setAttribute('aria-expanded', String(on)); };
      tog.addEventListener('click', () => show(pop.classList.contains('hidden')));
      $$('[data-emoji-tab]', pop).forEach((t) => t.addEventListener('click', () => {
        $$('[data-emoji-tab]', pop).forEach((x) => x.setAttribute('aria-selected', String(x === t)));
        $$('[data-emoji-panel]', pop).forEach((p) => p.classList.toggle('hidden', p.dataset.emojiPanel !== t.dataset.emojiTab));
      }));
      pop.addEventListener('click', (e) => {
        const b = e.target.closest('[data-emoji]');
        if (!b) return;
        const { selectionStart: s, selectionEnd: en, value } = ta;
        const before = value.slice(0, s);
        // стикер — отдельной строкой, эмодзи — через пробел от текста
        const ins = b.hasAttribute('data-block')
          ? `${before && !before.endsWith('\n') ? '\n' : ''}${b.dataset.emoji}\n`
          : `${before && !/\s$/.test(before) ? ' ' : ''}${b.dataset.emoji}`;
        ta.value = before + ins + value.slice(en);
        ta.focus();
        ta.selectionStart = ta.selectionEnd = s + ins.length;
        if (b.hasAttribute('data-block')) show(false);
      });
      document.addEventListener('click', (e) => { if (!ed.contains(e.target)) show(false); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') show(false); });
    }
  });

  // Лайки
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-like]');
    if (!b) return;
    b.disabled = true;
    try {
      const r = await post(`/forum/p/${b.dataset.like}/like`);
      b.classList.toggle('on', r.liked); b.setAttribute('aria-pressed', String(r.liked));
      $('span', b).textContent = r.count;
    } catch (err) { toast(err.message, 'error'); }
    b.disabled = false;
  });

  // Закладки
  $$('[data-bookmark]').forEach((b) => b.addEventListener('click', async () => {
    try {
      const r = await post(`/forum/t/${b.dataset.bookmark}/bookmark`);
      b.setAttribute('aria-pressed', String(r.bookmarked));
      $('span', b).textContent = r.bookmarked ? 'В закладках' : 'В закладки';
    } catch (err) { toast(err.message, 'error'); }
  }));

  // Цитирование
  $$('[data-quote]').forEach((b) => b.addEventListener('click', () => {
    const src = $(`#src${b.dataset.quote}`)?.content.textContent ?? '';
    const ta = $('#reply-body');
    if (!ta) return;
    const q = src.trim().split('\n').slice(0, 12).map((l) => `> ${l}`).join('\n');
    ta.value += `${ta.value ? '\n\n' : ''}> **@${b.dataset.author}** писал(а):\n${q}\n\n`;
    ta.focus(); ta.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));

  // Диалоги
  $$('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  const tipDlg = $('#tip-dialog');
  let tipPost = null;
  $$('[data-tip]').forEach((b) => b.addEventListener('click', () => {
    tipPost = b.dataset.tip;
    $('[data-tip-to]', tipDlg).textContent = `@${b.dataset.to}`;
    $('[data-tip-err]', tipDlg).classList.add('hidden');
    tipDlg.showModal();
  }));
  if (tipDlg) {
    $$('[data-amount]', tipDlg).forEach((b) => b.addEventListener('click', () => { $('#tip-amount').value = b.dataset.amount; }));
    $('[data-tip-form]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('[data-tip-err]', tipDlg);
      try {
        const r = await post(`/forum/p/${tipPost}/tip`, { amount: $('#tip-amount').value });
        $$('[data-balance]').forEach((el) => { el.textContent = r.balanceText; });
        tipDlg.close();
        toast('Чаевые отправлены — спасибо, что поддерживаете авторов!');
      } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); }
    });
  }
  const repDlg = $('#report-dialog');
  let repPost = null;
  $$('[data-report]').forEach((b) => b.addEventListener('click', () => { repPost = b.dataset.report; repDlg.showModal(); }));
  $('[data-report-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await post(`/forum/p/${repPost}/report`, { reason: $('#report-reason').value }); repDlg.close(); toast('Жалоба отправлена модераторам'); } catch (ex) { toast(ex.message, 'error'); }
  });

  // Копирование
  $$('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    await navigator.clipboard.writeText($(b.dataset.copy).innerText.replace(/\s+/g, '\n'));
    toast('Скопировано');
  }));

  // ---------- Просмотр фото в том же окне (вложения тикетов, жалобы, картинки в постах) ----------
  // Ссылка на картинку больше не открывает новую вкладку: фото раскрывается поверх страницы,
  // листается стрелками/свайпом, закрывается Esc, кликом по фону или крестиком.
  const IMG_URL = /\.(webp|png|jpe?g|gif|avif)(\?.*)?$|\/(media|report-media|chat-media|dm-media)\//i;
  const svg = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  let pv = null;
  function viewer() {
    if (pv) return pv;
    const d = document.createElement('dialog');
    d.className = 'pv';
    d.setAttribute('aria-label', 'Просмотр фото');
    d.innerHTML = `<figure class="pv-fig"><img class="pv-img" alt=""><figcaption class="pv-cap"></figcaption></figure>
      <button type="button" class="pv-btn pv-close" aria-label="Закрыть">${svg('<path d="M18 6 6 18M6 6l12 12"/>')}</button>
      <button type="button" class="pv-btn pv-prev" aria-label="Предыдущее фото">${svg('<path d="m15 18-6-6 6-6"/>')}</button>
      <button type="button" class="pv-btn pv-next" aria-label="Следующее фото">${svg('<path d="m9 18 6-6-6-6"/>')}</button>
      <div class="pv-bar"><span class="pv-count"></span><a class="pv-orig" target="_blank" rel="noopener">Оригинал</a></div>`;
    document.body.append(d);
    const img = $('.pv-img', d);
    const state = { list: [], i: 0 };
    const show = (i) => {
      state.i = (i + state.list.length) % state.list.length;
      const it = state.list[state.i];
      img.classList.remove('in'); void img.offsetWidth; img.classList.add('in');
      img.src = it.src; img.alt = it.alt || '';
      $('.pv-cap', d).textContent = it.alt && !/^(Вложение|Фото)/.test(it.alt) ? it.alt : '';
      $('.pv-orig', d).href = it.src;
      const many = state.list.length > 1;
      $('.pv-count', d).textContent = many ? `${state.i + 1} / ${state.list.length}` : '';
      d.classList.toggle('pv-many', many);
    };
    $('.pv-close', d).addEventListener('click', () => d.close());
    $('.pv-prev', d).addEventListener('click', (e) => { e.stopPropagation(); show(state.i - 1); });
    $('.pv-next', d).addEventListener('click', (e) => { e.stopPropagation(); show(state.i + 1); });
    d.addEventListener('click', (e) => { if (e.target === d || e.target.classList.contains('pv-fig')) d.close(); });
    d.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') show(state.i - 1);
      if (e.key === 'ArrowRight') show(state.i + 1);
    });
    let x0 = null;
    d.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    d.addEventListener('touchend', (e) => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (Math.abs(dx) > 50 && state.list.length > 1) show(state.i + (dx < 0 ? 1 : -1));
    });
    d.addEventListener('close', () => { img.removeAttribute('src'); document.documentElement.classList.remove('pv-lock'); });
    pv = { open(list, i) { state.list = list; d.showModal(); document.documentElement.classList.add('pv-lock'); show(i); } };
    return pv;
  }
  const photoOf = (el) => {
    const a = el.closest('a');
    const im = el.tagName === 'IMG' ? el : a?.querySelector('img');
    const src = a && a.origin === location.origin && IMG_URL.test(a.pathname) ? a.href : im?.currentSrc || im?.src;
    return src ? { src, alt: im?.alt || '' } : null;
  };
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const img = e.target.closest('img');
    if (!img || img.closest('.pv, [data-lightbox], .avatar, .avatar-official, .av-fx, .emoji, .sticker, .msg, [data-no-pv]')) return;
    const a = img.closest('a');
    // картинка-ссылка на другую страницу (профиль, тема) — не трогаем
    if (a && !(a.origin === location.origin && IMG_URL.test(a.pathname))) return;
    // без ссылки раскрываем только картинки из текста постов и тикетов
    if (!a && !img.closest('.prose, .post-body, .tk-body, .md')) return;
    const scope = img.closest('.tk-files, .prose, .post-body, .tk-body, .md, .ur-photos, .card, main') || document.body;
    const imgs = [...scope.querySelectorAll('img')].filter((x) => !x.closest('.avatar, .avatar-official, .av-fx, .emoji, .sticker') && (x.closest('a') ? IMG_URL.test(x.closest('a').pathname) : x.closest('.prose, .post-body, .tk-body, .md')));
    const list = imgs.map(photoOf).filter(Boolean);
    const i = Math.max(0, imgs.indexOf(img));
    if (!list.length) return;
    e.preventDefault();
    viewer().open(list, i);
  });

  // ---------- Telegram-бот (DEV-31): привязка в «Безопасности» и вход через Telegram ----------
  const postJson = async (url, body = {}) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf() }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Не удалось выполнить действие');
    return data;
  };
  // окно открываем сразу по клику (иначе браузер заблокирует всплывающее окно), адрес подставляем после ответа
  const openTg = (url, w) => { if (w && !w.closed) w.location.href = url; else window.open(url, '_blank', 'noopener'); };

  $('[data-tg-link]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const st = $('[data-tg-link-status]');
    const w = window.open('about:blank', '_blank'); if (w) w.opener = null;
    btn.disabled = true;
    try {
      const d = await postJson('/me/telegram/link');
      openTg(d.url, w);
      st.classList.remove('hidden');
      st.innerHTML = '';
      st.append('Откройте бота и нажмите «Start» — привязка завершится сама. ');
      const a = document.createElement('a'); a.href = d.url; a.target = '_blank'; a.rel = 'noopener'; a.className = 'accent'; a.textContent = 'Открыть бота';
      st.append(a);
      const until = Date.now() + 10 * 60_000;
      const tick = async () => {
        if (Date.now() > until) { st.textContent = 'Ссылка устарела. Нажмите «Привязать Telegram» ещё раз.'; btn.disabled = false; return; }
        const r = await fetch('/me/telegram/state', { headers: { Accept: 'application/json' } }).then((x) => x.json()).catch(() => ({}));
        if (r.linked) { toast('Telegram привязан'); location.reload(); return; }
        setTimeout(tick, 2500);
      };
      setTimeout(tick, 2500);
    } catch (ex) { w?.close(); btn.disabled = false; toast(ex.message, 'error'); }
  });

  $('[data-tg-login]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const box = $('[data-tg-login-box]');
    const st = $('[data-tg-login-status]');
    const open = $('[data-tg-login-open]');
    const form = document.querySelector('form[action="/login"]');
    const w = window.open('about:blank', '_blank'); if (w) w.opener = null;
    btn.disabled = true;
    box.classList.remove('hidden');
    st.className = 'small';
    st.textContent = 'Готовим вход…';
    try {
      const d = await postJson('/login/telegram', { remember: form?.remember?.checked ? 'on' : '', next: form?.next?.value || new URLSearchParams(location.search).get('next') || '' });
      openTg(d.url, w);
      open.href = d.url; open.classList.remove('hidden');
      st.textContent = 'Подтвердите вход в Telegram: бот пришлёт кнопку «Да, это я». Ждём подтверждения…';
      const until = Date.now() + 5 * 60_000;
      const tick = async () => {
        const r = await postJson('/login/telegram/check').catch(() => ({ status: 'pending' }));
        if (r.status === 'approved') { st.textContent = 'Вход подтверждён, открываем…'; location.href = r.next || '/me'; return; }
        const stop = (text) => { st.textContent = text; st.className = 'small err'; open.classList.add('hidden'); btn.disabled = false; };
        if (r.status === 'denied') return stop('Вход отклонён в Telegram.');
        if (r.status === 'expired' || r.status === 'missing' || r.status === 'used' || Date.now() > until) return stop('Время на подтверждение вышло. Нажмите «Войти через Telegram» ещё раз.');
        setTimeout(tick, 2000);
      };
      setTimeout(tick, 2000);
    } catch (ex) { w?.close(); st.textContent = ex.message; st.className = 'small err'; btn.disabled = false; }
  });

  // Профиль: цвет аватара
  const hue = $('[data-hue]');
  hue?.addEventListener('input', () => {
    $('[data-avatar-preview] .avatar')?.style.setProperty('--h', hue.value);
    $('[data-banner-preview]')?.style.setProperty('--h', hue.value);
  });

  // Профиль: анимированная рамка вокруг аватара — сразу показываем на большом превью
  const framePick = $('[data-frame-pick]');
  const applyFrame = () => {
    const box = $('[data-avatar-preview]');
    const key = framePick?.querySelector('input:checked')?.value ?? '';
    if (!box) return;
    const inner = box.querySelector('.avatar, .avatar-official');
    if (!inner) return;
    box.replaceChildren(inner);
    if (!key) return;
    const wrap = document.createElement('span');
    wrap.className = `av-fx fx-${key}`;
    wrap.style.setProperty('--s', '96px');
    wrap.append(inner);
    box.append(wrap);
  };
  framePick?.addEventListener('change', applyFrame);

  // ---------- Загрузка аватарки и шапки (файл уходит как есть, проверка и обработка — на сервере) ----------
  document.querySelectorAll('[data-upload]').forEach((input) => input.addEventListener('change', async () => {
    const file = input.files?.[0];
    const kind = input.dataset.upload;
    const status = $('[data-upload-status]');
    const say = (text, cls = '') => { if (status) { status.textContent = text; status.className = `xs mt-1 ${cls}`; } };
    input.value = '';
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(file.type)) return say('Поддерживаются JPG, PNG, WebP, GIF, AVIF', 'err');
    if (file.size > 8 * 1024 * 1024) return say('Файл больше 8 МБ', 'err');
    const preview = kind === 'avatar' ? $('[data-avatar-preview]') : $('[data-banner-preview]');
    preview?.classList.add('is-busy');
    say('Проверяем изображение…');
    try {
      const res = await fetch(`/me/profile/${kind}`, { method: 'POST', body: file, headers: { 'Content-Type': file.type, Accept: 'application/json', 'X-CSRF-Token': csrf() } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Не удалось загрузить изображение');
      if (kind === 'avatar') {
        preview.innerHTML = `<img class="avatar avatar-img" src="${data.url}" alt="" width="96" height="96" style="--s:96px">`;
        applyFrame();
        framePick?.querySelectorAll('label').forEach((l) => {
          const old = l.querySelector('.avatar');
          if (old) old.outerHTML = `<img class="avatar avatar-img" src="${data.url}" alt="" width="44" height="44" style="--s:44px">`;
        });
      }
      else { preview.style.backgroundImage = `url('${data.url}')`; preview.classList.add('has-img'); }
      say('Готово! Изображение прошло проверку и сохранено.', 'ok-text');
      toast(kind === 'avatar' ? 'Аватар обновлён' : 'Шапка обновлена');
    } catch (ex) { say(ex.message, 'err'); toast(ex.message, 'error'); }
    finally { preview?.classList.remove('is-busy'); }
  }));

  // Перевод: получатель из ссылки ?to=
  const toInput = $('#to');
  const qTo = new URLSearchParams(location.search).get('to');
  if (toInput && qTo) toInput.value = `@${qTo.replace(/[^\w]/g, '')}`;

  // ---------- Кошелёк (EIP-1193: MetaMask, Rabby и др.) ----------
  const eth = () => window.ethereum;
  async function ensureChain(chainId) {
    const hex = `0x${Number(chainId).toString(16)}`;
    const cur = await eth().request({ method: 'eth_chainId' });
    if (cur !== hex) await eth().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
  }
  /**
   * Привязать кошелёк к аккаунту подписью (без газа). Используется на странице кошелька
   * и после кнопки «Добавить сеть и ABM в MetaMask» на страницах токена и сети.
   */
  // 4100 — «The requested account and/or method has not been authorized by the user»: сайту не выдан доступ
  // к аккаунту (в новом MetaMask — ещё и к сети). Это не отказ пользователя, а повод запросить доступ заново.
  const notAuthorized = (e) => e?.code === 4100 || /not been authorized|unauthorized|address|account/i.test(e?.message || '');
  const NO_ACCESS = 'MetaMask не дал сайту доступ к аккаунту. В MetaMask нажмите значок сайта вверху → «Подключить» (Connect), отметьте нужный аккаунт и сеть Abium, затем нажмите кнопку ещё раз.';
  async function askAccess(chainHex) {
    // Новый MetaMask выдаёт доступ к сетям отдельно (endowment:permitted-chains); другие кошельки такого разрешения не знают
    const perms = chainHex ? [{ eth_accounts: {}, 'endowment:permitted-chains': { caveats: [{ type: 'restrictNetworkSwitching', value: [chainHex] }] } }] : null;
    if (perms) { try { await eth().request({ method: 'wallet_requestPermissions', params: perms }); return; } catch (e) { if (e?.code === 4001) throw e; } }
    await eth().request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
  }
  /**
   * Привязать кошелёк к аккаунту подписью (без газа). Используется на странице кошелька
   * и после кнопки «Добавить сеть и ABM в MetaMask» на страницах токена и сети.
   */
  async function linkWallet(chainId, base = '/me/wallet') {
    if (!eth()) throw new Error('Кошелёк не найден. Установите MetaMask или откройте сайт в браузере кошелька.');
    const chainHex = chainId ? `0x${Number(chainId).toString(16)}` : null;
    // Сначала подключаемся (отказ пользователя — 4001 — показываем как есть), потом переключаем сеть:
    // переключение и подпись без подключения MetaMask отклоняет с кодом 4100.
    let accounts = [];
    try { accounts = await eth().request({ method: 'eth_requestAccounts' }); } catch (e) { if (e?.code === 4001) throw e; }
    if (!accounts?.length) {
      await askAccess(chainHex).catch((e) => { if (e?.code === 4001) throw e; });
      accounts = await eth().request({ method: 'eth_accounts' }).catch(() => []);
    }
    let address = accounts?.[0] ?? eth().selectedAddress;
    if (!address) throw new Error(NO_ACCESS);
    if (chainId) await ensureChain(chainId).catch(() => {});
    const sign = async (addr) => {
      const ch = await post(`${base}/challenge`, { address: addr });
      const hexMsg = `0x${[...new TextEncoder().encode(ch.message)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
      return { nonce: ch.nonce, signature: await eth().request({ method: 'personal_sign', params: [hexMsg, addr] }) };
    };
    let signed;
    try {
      signed = await sign(address);
    } catch (e) {
      if (e?.code === 4001 || !notAuthorized(e)) throw e;
      // Доступ к аккаунту не выдан — просим разрешение заново и подписываем тем аккаунтом, который выбрал пользователь
      try { await askAccess(chainHex); } catch (e2) { throw e2?.code === 4001 ? e2 : new Error(NO_ACCESS); }
      const [again] = await eth().request({ method: 'eth_accounts' }).catch(() => []);
      if (!again) throw new Error(NO_ACCESS);
      address = again;
      try { signed = await sign(address); } catch (e3) { throw e3?.code === 4001 || !notAuthorized(e3) ? e3 : new Error(NO_ACCESS); }
    }
    await post(`${base}/link`, signed);
    return address;
  }
  window.abiumLinkWallet = linkWallet;

  // Страница из персонального QR (/w/код): телефон в браузере MetaMask, вход на сайт не нужен.
  const qrBtn = $('[data-qr-link]');
  if (qrBtn) {
    const cfg = JSON.parse(qrBtn.dataset.qrLink);
    const msg = $('[data-qr-link-msg]');
    const say = (t, bad) => { msg.textContent = t; msg.classList.toggle('danger', Boolean(bad)); };
    let busy = false;
    const run = async () => {
      if (busy) return;
      if (!eth()) {
        if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) && location.protocol === 'https:') { location.href = `https://metamask.app.link/dapp/${location.host}${location.pathname}`; return; }
        return say('Откройте эту страницу в приложении MetaMask: сканер QR в MetaMask или вкладка «Браузер».', true);
      }
      busy = true; qrBtn.disabled = true;
      try {
        say('Добавляем сеть Abium…');
        await window.abiumAddNetwork?.(cfg);
        say('Подпишите сообщение в кошельке…');
        const address = await linkWallet(cfg.chainId, `/w/${cfg.token}`);
        qrBtn.remove();
        say(`Готово: кошелёк ${address.slice(0, 6)}…${address.slice(-4)} привязан. Можно вернуться к компьютеру — страница там обновится сама.`);
      } catch (e) {
        say(e?.code === 4001 ? 'Вы отменили запрос в кошельке. Нажмите «Привязать кошелёк», чтобы попробовать снова.' : (e?.message || 'Не удалось привязать кошелёк'), true);
      } finally { busy = false; qrBtn.disabled = false; }
    };
    qrBtn.addEventListener('click', run);
    // В MetaMask запускаем сразу, без лишнего нажатия
    if (eth()) addEventListener('load', () => setTimeout(run, 300), { once: true });
  }

  // Персональный QR на компьютере: обновляем код до истечения и перезагружаем страницу, когда кошелёк привязан.
  const myQr = $('[data-link-qr]');
  if (myQr) {
    setInterval(() => { myQr.src = `/me/wallet/link-qr.svg?t=${Date.now()}`; }, 8 * 60 * 1000);
    const poll = setInterval(async () => {
      if (document.hidden) return;
      const r = await fetch('/me/wallet/status', { headers: { Accept: 'application/json' } }).then((x) => x.json()).catch(() => null);
      if (r?.address) { clearInterval(poll); toast(`Кошелёк ${r.address.slice(0, 6)}…${r.address.slice(-4)} привязан`); setTimeout(() => location.reload(), 1200); }
    }, 4000);
  }
  $('[data-link-wallet]')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    const err = $('[data-link-err]');
    err.classList.add('hidden');
    b.disabled = true;
    try {
      await linkWallet(b.dataset.chain);
      location.reload();
    } catch (ex) { err.textContent = ex?.code === 4001 ? 'Вы отменили запрос в кошельке' : ex.message || 'Не удалось привязать кошелёк'; err.classList.remove('hidden'); }
    b.disabled = false;
  });
  $('[data-refresh-onchain]')?.addEventListener('click', async () => {
    try { const r = await post('/me/wallet/refresh'); $('[data-onchain]').textContent = r.text; toast('Баланс обновлён'); } catch (ex) { toast(ex.message, 'error'); }
  });
  $$('[data-claim]').forEach((b) => b.addEventListener('click', async () => {
    if (!eth()) return toast('Нужен кошелёк (MetaMask и т.п.)', 'error');
    b.disabled = true;
    try {
      const v = await fetch(`/me/wallet/withdraw/${b.dataset.claim}/claim`, { headers: { Accept: 'application/json' } }).then((r) => r.json());
      if (v.error) throw new Error(v.error);
      await ensureChain(v.chainId);
      const [from] = await eth().request({ method: 'eth_requestAccounts' });
      if (from.toLowerCase() !== v.from.toLowerCase()) throw new Error(`Переключитесь в кошельке на адрес ${v.from}`);
      const tx = await eth().request({ method: 'eth_sendTransaction', params: [{ from, to: v.to, data: v.data }] });
      toast('Транзакция отправлена. Ждём подтверждения…');
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 4000));
        const rc = await eth().request({ method: 'eth_getTransactionReceipt', params: [tx] });
        if (rc) {
          if (rc.status !== '0x1') throw new Error('Транзакция отклонена контрактом');
          await post(`/me/wallet/withdraw/${b.dataset.claim}/claimed`, { tx });
          return location.reload();
        }
      }
      toast('Транзакция ещё в пути — обновите страницу позже');
    } catch (ex) { toast(ex.message || 'Ошибка', 'error'); }
    b.disabled = false;
  }));
  $('[data-add-token]')?.addEventListener('click', async (e) => {
    if (!eth()) return toast('Нужен кошелёк (MetaMask и т.п.)', 'error');
    const t = JSON.parse(e.currentTarget.dataset.addToken);
    try {
      await ensureChain(t.chainId);
      await eth().request({ method: 'wallet_watchAsset', params: { type: 'ERC20', options: { address: t.address, symbol: 'ABM', decimals: 8, image: `${location.origin}/static/img/abm-token.svg` } } });
    } catch (ex) { toast(ex.message, 'error'); }
  });

  // Видеобаннер (DEV-33): ролик грузится, только когда баннер на экране, и стоит на паузе вне экрана.
  // Качество — по ширине экрана; при «уменьшении движения» и экономии трафика — постер и кнопка «Смотреть».
  document.querySelectorAll('[data-promo-video]').forEach((v) => {
    const box = v.closest('.promo-v');
    const chips = [...box.querySelectorAll('[data-promo-seek]')];
    const starts = chips.map((c) => Number(c.dataset.promoSeek));
    const btn = box.querySelector('[data-promo-toggle]');
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || navigator.connection?.saveData;
    let loaded = false; let wanted = !calm; let visible = false;
    const load = () => {
      if (loaded) return;
      loaded = true;
      const w = box.querySelector('.promo-media').clientWidth * (devicePixelRatio || 1);
      const q = w > 1000 ? 1080 : 720;
      v.innerHTML = `<source src="${v.dataset.base}/promo-${q}.webm" type="video/webm"><source src="${v.dataset.base}/promo-${q}.mp4" type="video/mp4">`;
      v.load();
      v.addEventListener('loadedmetadata', () => { v.currentTime = Number(v.dataset.start) || 0; }, { once: true });
    };
    const sync = () => {
      const on = wanted && visible;
      box.classList.toggle('paused', !on);
      btn.setAttribute('aria-label', on ? 'Пауза' : 'Смотреть');
      if (on) { load(); v.play().catch(() => box.classList.add('paused')); } else if (!v.paused) v.pause();
    };
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }, { threshold: 0.35 }).observe(box);
    btn.addEventListener('click', () => { wanted = !wanted || v.paused; if (!visible) visible = true; sync(); });
    chips.forEach((c, i) => c.addEventListener('click', () => { wanted = true; visible = true; load(); const go = () => { v.currentTime = starts[i]; }; v.readyState ? go() : v.addEventListener('loadedmetadata', go, { once: true }); sync(); }));
    // прогресс по сценам
    v.addEventListener('timeupdate', () => {
      const t = v.currentTime;
      chips.forEach((c, i) => {
        const a = starts[i], b = starts[i + 1] ?? (v.duration || a + 2);
        c.classList.toggle('on', t >= a && t < b);
        c.classList.toggle('done', t >= b);
        c.style.setProperty('--p', t >= a && t < b ? `${((t - a) / (b - a)) * 100}%` : '0%');
      });
    });
    sync();
  });

  // Присутствие «в сети»: пока вкладка открыта и видна, раз в минуту отмечаемся на сервере.
  if ($('meta[name="csrf-token"]') && document.querySelector('[data-user-menu], .user-menu, a[href="/me"]')) {
    const ping = () => { if (document.visibilityState === 'visible') fetch('/me/ping', { credentials: 'same-origin', cache: 'no-store' }).catch(() => {}); };
    setInterval(ping, 60_000);
    document.addEventListener('visibilitychange', ping);
  }
})();
