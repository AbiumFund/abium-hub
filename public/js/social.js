// Abium Hub — друзья и личные сообщения. Без inline-кода (строгая CSP); весь пользовательский текст — через textContent.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const csrf = () => $('meta[name="csrf-token"]')?.content ?? '';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const ICONS = {
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    send: '<path d="m22 2-7 20-4-9-9-4zM22 2 11 13"/>',
    trash: '<path d="M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
    heart: '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z"/>',
  };
  const icon = (n, s = 16) => `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;

  async function call(url, { method = 'POST', body } = {}) {
    const res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() } : {}) },
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Ошибка ${res.status}`), { status: res.status });
    return data;
  }

  function toast(text, type = 'ok') {
    const wrap = $('#toasts');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = `alert alert-${type === 'ok' ? 'ok' : 'error'} toast`;
    el.setAttribute('role', 'status');
    el.textContent = text;
    wrap.append(el);
    setTimeout(() => el.remove(), 4500);
  }

  // ---------- Эффекты ----------
  function fly(fromEl) {
    if (reduce || !fromEl) return;
    const b = fromEl.getBoundingClientRect();
    const el = document.createElement('span');
    el.className = 'fly';
    el.innerHTML = icon('send', 26);
    el.style.left = `${b.left + b.width / 2 - 13}px`;
    el.style.top = `${b.top - 6}px`;
    document.body.append(el);
    setTimeout(() => el.remove(), 1000);
  }

  /** Два бегемотика бодаются носами — «теперь вы друзья». */
  function boop(name) {
    const mark = $('.logo-mark');
    if (reduce || !mark) return;
    const o = document.createElement('div');
    o.className = 'boop';
    o.setAttribute('aria-hidden', 'true');
    const stage = document.createElement('div');
    stage.className = 'boop-stage';
    const l = mark.cloneNode(true); l.classList.add('b-l');
    const r = mark.cloneNode(true); r.classList.add('b-r');
    stage.append(l, r);
    for (let i = 0; i < 9; i++) {
      const h = document.createElement('span');
      h.className = 'boop-heart';
      h.innerHTML = icon('heart', 18).replace('fill="none"', 'fill="currentColor"');
      const a = (Math.PI * (i + 0.5)) / 9 + Math.PI;
      h.style.setProperty('--dx', `${Math.cos(a) * (70 + Math.random() * 50)}px`);
      h.style.setProperty('--dy', `${Math.sin(a) * (60 + Math.random() * 40) - 20}px`);
      h.style.setProperty('--r', `${(Math.random() - 0.5) * 60}deg`);
      h.style.animationDelay = `${0.5 + i * 0.03}s`;
      stage.append(h);
    }
    const t = document.createElement('div');
    t.className = 'boop-text';
    t.textContent = name ? `Вы с @${name} теперь друзья!` : 'Теперь вы друзья!';
    stage.append(t);
    o.append(stage);
    document.body.append(o);
    setTimeout(() => o.remove(), 2300);
  }

  // ---------- Кнопка дружбы ----------
  function fbHtml(user, status, next) {
    const form = (action, inner, extra = '') => `<form method="post" action="/me/friends/${encodeURIComponent(user)}/${action}" data-friend-form${extra}><input type="hidden" name="_csrf" value="${esc(csrf())}"><input type="hidden" name="next" value="${esc(next)}">${inner}</form>`;
    switch (status) {
      case 'blocked':
        return form('unblock', `<button class="btn btn-ghost btn-sm fb-blocked" type="submit" title="Нажмите, чтобы разблокировать">${icon('ban')}<span>Заблокирован</span></button>`);
      case 'blocked_by':
        return `<span class="btn btn-ghost btn-sm" aria-disabled="true" style="opacity:.55;cursor:default">${icon('lock')} Недоступно</span>`;
      case 'friends':
        return `<a class="btn btn-primary btn-sm" href="/messenger/@${encodeURIComponent(user)}">${icon('chat')} Написать</a>`
          + form('remove', `<button class="btn btn-ghost btn-sm fb-friends" type="submit" data-confirm="Удалить @${esc(user)} из друзей? Переписка сохранится, но писать будет нельзя." title="Удалить из друзей">${icon('check')}<span>Друзья</span></button>`);
      case 'incoming':
        return form('accept', `<button class="btn btn-ok btn-sm fb-glow" type="submit">${icon('users')} Принять заявку</button>`)
          + form('remove', `<button class="btn btn-ghost btn-sm" type="submit">${icon('x')} Отклонить</button>`);
      case 'outgoing':
        return form('remove', '<button class="btn btn-ghost btn-sm fb-pending" type="submit" title="Нажмите, чтобы отозвать заявку"><span class="fb-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="fb-label">Заявка отправлена</span><span class="fb-hover">Отозвать</span></button>');
      default:
        return form('add', `<button class="btn btn-primary btn-sm" type="submit">${icon('plus')} В друзья</button>`);
    }
  }

  function setFriendBtn(box, status) {
    box.dataset.status = status;
    box.innerHTML = fbHtml(box.dataset.user, status, `/u/${box.dataset.user}`);
    box.classList.remove('fb-enter'); void box.offsetWidth; box.classList.add('fb-enter');
  }

  /** Подпись в заблокированном чате под текущее состояние заявки. */
  const LOCK_TEXT = {
    none: ['Вы не друзья', 'Писать можно только друзьям — отправьте заявку.'],
    outgoing: ['Заявка отправлена', 'Чат откроется, как только её примут.'],
    incoming: ['Вас хотят добавить в друзья', 'Примите заявку, чтобы переписываться.'],
    blocked: ['Вы заблокировали участника', 'Разблокируйте, чтобы снова переписываться.'],
    blocked_by: ['Написать нельзя', 'Участник ограничил сообщения.'],
  };
  function setLockText(st) {
    const box = $('[data-locked]');
    const t = LOCK_TEXT[st];
    if (!box || !t) return;
    $('b', box).textContent = t[0];
    $('.muted', box).textContent = t[1];
    const fb = $('[data-friend-btn]', box);
    if (fb && fb.dataset.status !== st) setFriendBtn(fb, st);
  }

  // ---------- Страница друзей ----------
  const page = $('[data-friends-page]');
  function refreshSections() {
    if (!page) return;
    $$('[data-section]', page).forEach((s) => {
      const n = $$('.fr-card:not(.fr-out)', s).length;
      const c = $('[data-count]', s); if (c) c.textContent = n;
      if (s.dataset.section !== 'friends') s.classList.toggle('hidden', n === 0);
      else $('[data-friends-empty]', page)?.classList.toggle('hidden', n > 0);
    });
  }
  function removeCard(card) {
    card.classList.add('fr-out');
    setTimeout(() => { card.remove(); refreshSections(); }, 450);
  }
  function friendCard(card) {
    const user = card.dataset.user;
    const clone = card.cloneNode(true);
    clone.className = 'fr-card fr-new';
    clone.style.removeProperty('--i');
    $('.xs.dim', clone).textContent = `@${user} · только что стали друзьями`;
    $('.fr-actions', clone).innerHTML = `<a class="btn btn-primary btn-sm" href="/messenger/@${encodeURIComponent(user)}">${icon('chat')} Написать</a>`
      + `<form method="post" action="/me/friends/${encodeURIComponent(user)}/remove" data-friend-form><input type="hidden" name="_csrf" value="${esc(csrf())}"><input type="hidden" name="next" value="/me/friends"><button class="btn-icon" type="submit" aria-label="Удалить из друзей" data-confirm="Удалить @${esc(user)} из друзей? Писать друг другу будет нельзя.">${icon('trash', 17)}</button></form>`;
    $('[data-friends-grid]', page)?.prepend(clone);
  }

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-friend-form]');
    if (!form) return;
    e.preventDefault();
    const box = form.closest('[data-friend-btn]');
    const card = form.closest('.fr-card');
    const busy = box ?? card ?? form;
    if (busy.classList.contains('fb-busy')) return;
    busy.classList.add('fb-busy');
    const action = form.action.split('/').pop();
    const user = decodeURIComponent(form.action.split('/').slice(-2)[0]);
    try {
      const data = await call(form.action);
      if (data.status === 'outgoing' && action === 'add') fly(form);
      if (data.status === 'friends' && action !== 'remove') boop(user);
      if (box) setFriendBtn(box, data.status);
      if (card) {
        if (data.status === 'friends' && card.classList.contains('fr-incoming')) friendCard(card);
        removeCard(card);
      }
      // В чате: дружба открывает переписку
      const locked = form.closest('[data-locked]');
      if (locked && data.status === 'friends') unlockChat();
      else if (locked) setLockText(data.status);
      if (!box && !card) toast(data.text);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busy.classList.remove('fb-busy');
    }
  });

  // Добавление по логину
  const addForm = $('[data-friend-add]');
  addForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('input[name="username"]', addForm);
    const name = input.value.trim().replace(/^@/, '');
    if (!name) return;
    const btn = $('button', addForm);
    btn.disabled = true;
    try {
      const data = await call('/me/friends', { body: { username: name } });
      if (data.status === 'friends') { boop(name); setTimeout(() => location.reload(), 2100); return; }
      fly(btn);
      toast(`Заявка для @${name} отправлена`);
      input.value = '';
      const sec = $('[data-section="outgoing"]', page);
      const grid = $('.fr-grid', sec);
      if (grid && !$$(`.fr-card`, grid).some((c) => c.dataset.user.toLowerCase() === name.toLowerCase())) {
        const c = document.createElement('article');
        c.className = 'fr-card fr-outgoing';
        c.dataset.user = name;
        c.innerHTML = `<span class="fr-ava"><span class="avatar" style="--h:220;--s:56px">${esc(name.slice(0, 2).toUpperCase())}</span></span>`
          + `<div class="grow"><a href="/u/${encodeURIComponent(name)}" class="fr-name truncate">${esc(name)}</a><span class="xs dim"><span class="fb-dots" aria-hidden="true"><i></i><i></i><i></i></span> ждём ответа · только что</span></div>`
          + `<div class="fr-actions"><form method="post" action="/me/friends/${encodeURIComponent(name)}/remove" data-friend-form><input type="hidden" name="_csrf" value="${esc(csrf())}"><button class="btn btn-ghost btn-xs" type="submit">Отозвать</button></form></div>`;
        grid.prepend(c);
        refreshSections();
      }
    } catch (err) {
      toast(err.message, 'error');
      const card = addForm.closest('.friend-add');
      card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- Жалоба на участника ----------
  const dlg = $('[data-report-dialog]');
  /** Открыть окно жалобы с приложенными сообщениями из чата (задаётся ниже, если окно есть на странице). */
  let openReportWith = null;
  let onReported = null;
  if (dlg && typeof dlg.showModal === 'function') {
    let reportMsgs = [];
    const msgsBox = $('[data-report-msgs]', dlg);
    function renderMsgs() {
      if (!msgsBox) return;
      msgsBox.classList.toggle('hidden', !reportMsgs.length);
      $('[data-report-msgs-count]', dlg).textContent = String(reportMsgs.length);
      const list = $('[data-report-msgs-list]', dlg);
      list.replaceChildren(...reportMsgs.map((m, i) => {
        const el = document.createElement('div'); el.className = 'rd-msg'; el.style.setProperty('--i', i);
        const t = document.createElement('span'); t.className = 'txt'; t.textContent = m.body;
        const tm = document.createElement('span'); tm.className = 'xs dim'; tm.textContent = m.time;
        el.append(t, tm); return el;
      }));
    }
    const form = $('[data-user-report-form]', dlg);
    const done = $('.rd-done', dlg);
    const fileIn = $('[data-report-file]', dlg);
    const drop = $('[data-drop]', dlg);
    const preview = $('.rd-preview', dlg);
    const empty = $('.rd-drop-empty', dlg);
    $$('[data-js-only]', dlg).forEach((el) => { el.hidden = false; });
    let file = null;

    function setFile(f) {
      if (f && !/^image\//.test(f.type)) { toast('Можно прикрепить только изображение', 'error'); return; }
      if (f && f.size > 8 * 1024 * 1024) { toast('Файл больше 8 МБ', 'error'); return; }
      file = f || null;
      if (fileIn && !f) fileIn.value = '';
      const img = $('[data-preview]', dlg);
      img.removeAttribute('src');
      if (file) { const fr = new FileReader(); fr.onload = () => { if (file === f) img.src = fr.result; }; fr.readAsDataURL(file); } // CSP: img-src 'self' data:
      preview.classList.toggle('hidden', !file);
      empty.classList.toggle('hidden', !!file);
      fileIn.style.display = file ? 'none' : '';
    }
    fileIn?.addEventListener('change', () => setFile(fileIn.files[0]));
    $('[data-remove-file]', dlg)?.addEventListener('click', (e) => { e.preventDefault(); setFile(null); });
    drop?.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop?.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop?.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); setFile(e.dataTransfer.files[0]); });

    const open = (e, msgs = []) => {
      e?.preventDefault?.();
      reportMsgs = msgs;
      renderMsgs();
      $$('details.menu[open]').forEach((d) => d.removeAttribute('open'));
      form.classList.remove('hidden'); done.classList.add('hidden');
      dlg.showModal();
    };
    const close = (e) => {
      e?.preventDefault();
      if (reduce) return dlg.close();
      dlg.classList.add('closing');
      setTimeout(() => { dlg.classList.remove('closing'); dlg.close(); }, 190);
    };
    $$('[data-open-report]').forEach((a) => a.addEventListener('click', (e) => open(e)));
    openReportWith = (msgs) => open(null, msgs);
    $$('[data-report-close]', dlg).forEach((a) => a.addEventListener('click', close));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
    if (location.hash === '#user-report') { history.replaceState(null, '', location.pathname); open(); }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (form.classList.contains('sending')) return;
      const fd = new FormData(form);
      if (!fd.get('category')) { toast('Выберите причину жалобы', 'error'); return; }
      form.classList.add('sending');
      try {
        const { id, merged } = await call(form.action, { body: { category: fd.get('category'), reason: fd.get('reason'), messages: reportMsgs.map((m) => m.id) } });
        $('.rd-done h2', dlg).textContent = merged ? 'Добавлено к вашей жалобе' : 'Жалоба отправлена';
        if (file) {
          const res = await fetch(`/me/report/${id}/image`, { method: 'POST', headers: { 'Content-Type': file.type, Accept: 'application/json', 'X-CSRF-Token': csrf() }, body: file, credentials: 'same-origin' });
          if (!res.ok) toast(`Жалоба отправлена, но фото не прикрепилось: ${(await res.json().catch(() => ({}))).error || res.status}`, 'error');
        }
        form.reset(); setFile(null);
        form.classList.add('hidden');
        done.classList.remove('hidden');
        const sent = reportMsgs.map((m) => m.id);
        reportMsgs = [];
        onReported?.(sent);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        form.classList.remove('sending');
      }
    });
  }

  // ---------- Счётчики в шапке ----------
  function setCounter(name, n) {
    const a = $(`[data-counter="${name}"]`);
    const c = a && $('.count', a);
    if (!c) return;
    const prev = Number.parseInt(c.textContent, 10) || 0;
    c.textContent = n > 99 ? '99+' : String(n);
    c.classList.toggle('hidden', !n);
    if (n > prev) { c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump'); }
  }
  const chatEl = $('[data-chat]');
  if (!chatEl) {
    setInterval(() => {
      if (document.hidden) return;
      call('/me/social/counters', { method: 'GET' }).then((d) => setCounter('messages', d.messages)).catch(() => {});
    }, 25_000);
  }

  // ---------- Чат ----------
  if (!chatEl) return;
  const dataEl = $('#chat-data');
  const D = JSON.parse(dataEl?.textContent || '{}');
  dataEl?.remove();
  // Один и тот же чат для личного диалога (kind=dm) и беседы (kind=group): различаются адрес API и подписи.
  const kind = chatEl.dataset.kind === 'group' ? 'group' : 'dm';
  const isGroup = kind === 'group';
  const peer = chatEl.dataset.peer || '';
  const chatKey = chatEl.dataset.key || `u:${peer.toLowerCase()}`;
  let chatTitle = chatEl.dataset.title || '';
  const base = chatEl.dataset.base || `/me/messages/${encodeURIComponent(peer)}`;
  const WRITABLE = new Set(['friends', 'open', 'member']);
  const canWrite = () => WRITABLE.has(status);
  const who = (m) => (m?.mine ? 'Вы' : isGroup ? `@${m?.sender?.username ?? m?.name ?? '…'}` : `@${peer}`);
  const composer = $('[data-composer]');
  const ta = composer && $('textarea', composer);
  const locked = $('[data-locked]');
  const chatSec = chatEl.closest('.chat');
  let status = chatEl.dataset.status;
  let lastId = 0;
  let since = Date.now() - 5000; // изменения (удаления, реакции, правки) после загрузки страницы
  let readUpTo = Number(D.readUpTo) || 0;
  let lastDay = '';
  const EDIT_WINDOW = D.editWindow ?? 48 * 3600_000;
  const timeFmt = new Intl.DateTimeFormat((document.documentElement.lang === 'en' ? 'en-GB' : 'ru-RU'), { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
  const dayFmt = new Intl.DateTimeFormat((document.documentElement.lang === 'en' ? 'en-GB' : 'ru-RU'), { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' });
  const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? few : many);
  const msgWord = (n) => `${n} ${plural(n, 'сообщение', 'сообщения', 'сообщений')}`;
  const HIPPO = $('.hippo-mini')?.outerHTML ?? '🦛';
  const SVG = (p, s = 12, cls = '') => `<svg class="ic ${cls}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const P = {
    reply: '<path d="m9 17-5-5 5-5M20 18v-2a4 4 0 0 0-4-4H4"/>',
    pin: '<path d="M12 17v5M9 10.8V4h6v6.8l2.6 3.2a1 1 0 0 1-.8 1.6H7.2a1 1 0 0 1-.8-1.6z"/><path d="M8 4h8"/>',
    edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  };
  const store = new Map(); // id -> данные сообщения
  const msgOf = (id) => $(`.msg[data-id="${id}"]`, chatEl);

  const nearBottom = () => chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight < 140;
  const toBottom = (smooth = true) => chatEl.scrollTo({ top: chatEl.scrollHeight, behavior: smooth && !reduce ? 'smooth' : 'auto' });

  // Ссылки в тексте — кликабельные (только http/https, текст вставляется через textContent)
  const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;
  // Эмодзи и стикеры (DEV-17): тот же набор и лимиты, что на форуме; картинки только из /static/emoji
  const EMO_SET = (() => { try { return JSON.parse(document.getElementById('emoji-set')?.textContent || 'null'); } catch { return null; } })();
  const EMO_UNI = EMO_SET ? new Map(Object.entries(EMO_SET.e).filter(([, v]) => v[2]).map(([k, v]) => [v[2], k])) : new Map();
  const EMO_UNI_RE = EMO_UNI.size ? new RegExp(`(${[...EMO_UNI.keys()].map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\uFE0F?`, 'gu') : null;
  const emoImg = (code, sticker) => {
    const [label, cls] = sticker ? EMO_SET.s[code] : EMO_SET.e[code];
    const img = document.createElement('img');
    img.className = `${sticker ? 'sticker' : 'emo'} ${cls}`; img.src = `/static/emoji/${code}.svg`;
    img.alt = sticker ? label : `:${code}:`; img.title = label; img.draggable = false; img.decoding = 'async';
    img.width = img.height = sticker ? 128 : 22;
    return img;
  };
  function appendEmo(el, text, cnt) {
    if (!EMO_SET) { el.append(text); return; }
    if (EMO_UNI_RE) text = text.replace(EMO_UNI_RE, (m, u) => `:${EMO_UNI.get(u)}:`);
    let i = 0;
    for (const mt of text.matchAll(/:([a-z0-9_]{2,24}):/g)) {
      const code = mt[1];
      const st = EMO_SET.s[code], em = EMO_SET.e[code];
      if (!st && !em) continue;
      if (mt.index > i) el.append(text.slice(i, mt.index));
      if (st && ++cnt.s <= EMO_SET.maxS) el.append(emoImg(code, true));
      else if (em && ++cnt.e <= EMO_SET.maxE) el.append(emoImg(code, false));
      else el.append(em?.[2] ?? mt[0]);
      i = mt.index + mt[0].length;
    }
    if (i < text.length) el.append(text.slice(i));
  }
  const stickerOnly = (body) => Boolean(EMO_SET && /^:([a-z0-9_]+):$/.test((body || '').trim()) && EMO_SET.s[(body || '').trim().slice(1, -1)]);
  const emoPlain = (body) => (EMO_SET ? String(body || '').replace(/:([a-z0-9_]{2,24}):/g, (m, c) => (EMO_SET.s[c] ? `Стикер «${EMO_SET.s[c][0]}»` : EMO_SET.e[c] ? (EMO_SET.e[c][2] ?? EMO_SET.e[c][0]) : m)) : body);

  function fillText(el, text) {
    el.replaceChildren();
    const cnt = { e: 0, s: 0 };
    let i = 0;
    for (const mt of text.matchAll(URL_RE)) {
      if (mt.index > i) appendEmo(el, text.slice(i, mt.index), cnt);
      const a = document.createElement('a');
      a.href = mt[0]; a.textContent = mt[0]; a.target = '_blank'; a.rel = 'noopener noreferrer nofollow ugc';
      el.append(a);
      i = mt.index + mt[0].length;
    }
    if (i < text.length) appendEmo(el, text.slice(i), cnt);
  }

  function msgEl(m, { animate = true } = {}) {
    if (m.kind === 'system') {
      const el = document.createElement('div');
      el.className = `msg-sys${animate ? ' in' : ''}`;
      if (m.id) { el.dataset.id = m.id; el.dataset.sys = ''; }
      const sp = document.createElement('span'); sp.textContent = m.body; el.append(sp);
      return el;
    }
    const el = document.createElement('div');
    el.className = `msg${m.mine ? ' mine' : ''}${animate ? ' in' : ''}${m.mine && m.id && m.id <= readUpTo ? ' read' : ''}${m.deleted ? ' deleted' : ''}${m.image ? ' has-img' : ''}${!m.deleted && !m.image && stickerOnly(m.body) ? ' sticker-only' : ''}${m.image && !m.body ? ' img-only' : ''}`;
    if (m.id) { el.dataset.id = m.id; store.set(m.id, m); }
    el.tabIndex = 0;
    const b = document.createElement('div'); b.className = 'bubble';
    if (isGroup && !m.mine && m.sender) {
      el.dataset.sender = m.sender.username;
      el.classList.add('from');
      const av = document.createElement('a'); av.className = 'msg-ava'; av.href = `/u/${encodeURIComponent(m.sender.username)}`; av.tabIndex = -1;
      av.innerHTML = m.sender.avatar; // готовая разметка аватара с сервера (имя экранировано)
      el.append(av);
      const nm = document.createElement('a'); nm.className = 'msg-name'; nm.href = av.href; nm.textContent = m.sender.name;
      nm.style.setProperty('--h', m.sender.hue);
      b.append(nm);
    } else if (m.mine) el.dataset.sender = '~me';
    if (m.forwarded_name) {
      const f = document.createElement('span'); f.className = 'fwd';
      f.innerHTML = SVG(P.reply, 12, 'flip');
      f.append(` Переслано от @${m.forwarded_name}`);
      b.append(f);
    }
    if (m.reply) {
      const q = document.createElement('button'); q.type = 'button'; q.className = 'quote'; q.dataset.jump = m.reply.id;
      const n = document.createElement('b'); n.textContent = m.reply.mine ? 'Вы' : `@${m.reply.name}`;
      const t = document.createElement('span'); t.textContent = emoPlain(m.reply.body) || (m.reply.photo ? 'Фото' : '…');
      if (m.reply.photo) t.insertAdjacentHTML('afterbegin', `${SVG(P.image, 12)} `);
      q.append(n, t); b.append(q);
    }
    if (m.image) {
      const a = document.createElement('a'); a.className = 'photo'; a.href = m.image.url; a.dataset.photo = '';
      const img = document.createElement('img'); img.src = m.image.url; img.alt = 'Фото'; img.loading = 'lazy';
      if (m.image.w && m.image.h) {
        // компактный размер, как в мессенджерах: не шире 280 px и не выше 320 px, пропорции сохраняются
        const k = Math.min(1, 280 / m.image.w, 320 / m.image.h);
        const w = Math.max(120, Math.round(m.image.w * k));
        img.width = w; img.height = Math.round(m.image.h * k);
        a.style.width = `${w}px`; a.style.aspectRatio = `${m.image.w} / ${m.image.h}`;
      }
      a.append(img); b.append(a);
    }
    const t = document.createElement('span'); t.className = 'txt';
    if (m.deleted) t.textContent = 'Сообщение удалено'; else fillText(t, m.body || '');
    const meta = document.createElement('span'); meta.className = 'meta';
    if (m.pinned) meta.insertAdjacentHTML('beforeend', `<span class="m-pin" title="Закреплено">${SVG(P.pin, 11)}</span>`);
    if (m.edited) { const e = document.createElement('span'); e.className = 'm-edit'; e.textContent = 'изм.'; meta.append(e); }
    meta.append(timeFmt.format(new Date(m.created_at ?? Date.now())));
    if (m.mine && !m.deleted) meta.insertAdjacentHTML('beforeend', '<span class="ticks"><svg viewBox="0 0 18 12" aria-hidden="true"><path class="t1" d="M1 6.5 4.5 10 11 2"/><path class="t2" d="M7 9 8 10 14.5 2"/></svg></span>');
    if (m.body || m.deleted || !m.image) b.append(t);
    b.append(meta);
    if (m.reactions?.length) {
      const rs = document.createElement('span'); rs.className = 'reacts';
      m.reactions.forEach((r) => {
        const c = document.createElement('button'); c.type = 'button'; c.className = `rc${r.mine ? ' mine' : ''}`; c.dataset.react = r.emoji;
        c.title = r.mine ? 'Убрать реакцию' : 'Поставить такую же';
        c.innerHTML = r.emoji === 'hippo' ? HIPPO : '';
        if (r.emoji !== 'hippo') { const e = document.createElement('span'); e.className = 'emo'; e.textContent = r.emoji; c.append(e); }
        if (r.count > 1) { const n = document.createElement('b'); n.textContent = r.count; c.append(n); }
        rs.append(c);
      });
      b.append(rs);
    }
    el.append(b);
    return el;
  }
  /** Перерисовать уже показанное сообщение (правка, реакция, удаление, закрепление). */
  function update(m, { pop = false } = {}) {
    const old = msgOf(m.id);
    if (!old) return;
    const hadReacts = (store.get(m.id)?.reactions ?? []).reduce((s, r) => s + r.count, 0);
    const el = msgEl(m, { animate: false });
    if (old.classList.contains('selected')) el.classList.add('selected');
    if (old.classList.contains('reported')) el.classList.add('reported');
    old.replaceWith(el);
    const now = m.reactions.reduce((s, r) => s + r.count, 0);
    if ((pop || now > hadReacts) && !reduce) { const rs = $('.reacts', el); rs?.classList.add('pop'); if (pop) burst(rs); }
    if (selected.has(m.id) && m.deleted) { selected.delete(m.id); el.classList.remove('selected'); }
    refreshBar();
  }
  function dayEl(ts) {
    const el = document.createElement('div'); el.className = 'chat-day';
    const s = document.createElement('span');
    const d = new Date(ts); const today = new Date();
    const y = new Date(Date.now() - 86400000);
    const same = (a, b2) => dayFmt.format(a) === dayFmt.format(b2);
    s.textContent = same(d, today) ? 'Сегодня' : same(d, y) ? 'Вчера' : dayFmt.format(d) + (d.getFullYear() !== today.getFullYear() ? ` ${d.getFullYear()}` : '');
    el.dataset.day = dayFmt.format(d) + d.getFullYear();
    el.append(s);
    return el;
  }
  function appendDay(ts) {
    const key = dayFmt.format(new Date(ts)) + new Date(ts).getFullYear();
    if (key === lastDay) return;
    lastDay = key;
    chatEl.append(dayEl(ts));
  }
  function hello() {
    if ($('.msg', chatEl) || $('[data-hello]', chatEl)) return;
    const h = document.createElement('div'); h.className = 'chat-hello'; h.dataset.hello = '';
    h.innerHTML = `<div class="cp-art" aria-hidden="true">${$('.brand-logo svg, .logo svg')?.outerHTML ?? ''}</div>`;
    const p = document.createElement('p'); p.className = 'small muted';
    p.textContent = isGroup ? `Это начало беседы «${chatTitle}». Напишите что-нибудь первым 👋` : canWrite() ? `Это начало вашей переписки с @${peer}. Скажите привет 👋` : 'Сообщений пока нет.';
    h.append(p); chatEl.append(h);
  }
  let unseen = 0;
  function append(m) {
    if (m.id && msgOf(m.id)) return;
    $('[data-hello]', chatEl)?.remove();
    const stick = m.mine || nearBottom();
    appendDay(m.created_at);
    chatEl.append(msgEl(m));
    regroup();
    if (m.id) lastId = Math.max(lastId, m.id);
    if (stick) toBottom();
    else if (!m.mine) { unseen++; updateFab(); }
  }
  function applyRead(n) {
    if (n <= readUpTo) return;
    readUpTo = n;
    $$('.msg.mine[data-id]', chatEl).forEach((m) => { if (Number(m.dataset.id) <= n) m.classList.add('read'); });
  }

  /** В беседе подряд идущие сообщения одного автора — одной группой: имя у первого, аватар у последнего. */
  function regroup() {
    if (!isGroup) return;
    const list = $$('.msg, .msg-sys, .chat-day, .unread-sep', chatEl);
    list.forEach((el, i) => {
      if (!el.classList.contains('msg')) return;
      const prev = list[i - 1], next = list[i + 1];
      const same = (x) => x?.classList.contains('msg') && x.dataset.sender === el.dataset.sender;
      el.classList.toggle('cont', same(prev));
      el.classList.toggle('tail', !same(next));
    });
  }

  // Первичная отрисовка
  const moreBtn = document.createElement('button');
  moreBtn.type = 'button'; moreBtn.className = 'btn btn-ghost btn-xs chat-more'; moreBtn.textContent = 'Показать раньше';
  if (D.hasMore) chatEl.append(moreBtn);
  (D.messages ?? []).forEach((m) => {
    if (D.firstUnread && m.id === D.firstUnread && !m.mine) {
      const u = document.createElement('div'); u.className = 'unread-sep'; u.dataset.unreadSep = ''; u.innerHTML = '<span>Непрочитанные сообщения</span>';
      appendDay(m.created_at); chatEl.append(u);
    }
    appendDay(m.created_at);
    chatEl.append(msgEl(m, { animate: false }));
    lastId = Math.max(lastId, m.id);
  });
  hello();
  regroup();
  requestAnimationFrame(() => {
    if (D.jumpTo && msgOf(D.jumpTo)) flash(msgOf(D.jumpTo));
    else if ($('[data-unread-sep]', chatEl)) scrollToEl($('[data-unread-sep]', chatEl), false, 0.25);
    else toBottom(false);
  });

  /** Прокрутить только ленту чата (scrollIntoView двигал бы всю страницу). */
  function scrollToEl(el, smooth = true, at = 0.5) {
    const top = el.getBoundingClientRect().top - chatEl.getBoundingClientRect().top + chatEl.scrollTop;
    chatEl.scrollTo({ top: Math.max(0, top - chatEl.clientHeight * at + el.offsetHeight / 2), behavior: smooth && !reduce ? 'smooth' : 'auto' });
  }
  function flash(el) {
    scrollToEl(el);
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }
  /** Перейти к сообщению: если оно не загружено — открыть переписку вокруг него. */
  function jump(id) {
    const el = msgOf(id);
    if (el) return flash(el);
    location.href = `${base}?at=${id}`;
  }
  chatEl.addEventListener('click', (e) => {
    const q = e.target.closest('[data-jump]');
    if (q) { e.preventDefault(); jump(Number(q.dataset.jump)); return; }
    const rc = e.target.closest('[data-react]');
    if (rc) { e.preventDefault(); react(Number(rc.closest('.msg').dataset.id), rc.dataset.react); return; }
    const ph = e.target.closest('[data-photo]');
    if (ph && !selected.size) { e.preventDefault(); openLightbox(ph.href); }
  });

  // Кнопка «вниз» со счётчиком новых
  const fab = $('[data-to-bottom]');
  function updateFab() {
    const show = !nearBottom();
    fab?.classList.toggle('hidden', !show);
    if (!show) unseen = 0;
    const n = $('[data-to-bottom-n]');
    if (n) { n.textContent = String(unseen); n.classList.toggle('hidden', !unseen); }
  }
  chatEl.addEventListener('scroll', () => { updateFab(); }, { passive: true });
  fab?.addEventListener('click', () => { unseen = 0; toBottom(); });

  function unlockChat(st = 'friends') {
    status = st;
    if (!locked || !composer) return;
    locked.classList.add('unlocking');
    setTimeout(() => { locked.classList.add('hidden'); locked.classList.remove('unlocking'); composer.classList.remove('hidden'); ta?.focus(); }, reduce ? 0 : 650);
  }
  function lockChat(s) {
    status = s;
    composer?.classList.add('hidden');
    setCtx(null);
    if (locked) { locked.classList.remove('hidden'); setLockText(s); }
  }

  // ---------- Ответ / редактирование ----------
  const ctxBox = $('[data-ctx]');
  let ctx = null; // { mode: 'reply' | 'edit', id }
  let draftBeforeEdit = '';
  function setCtx(next) {
    if (ctx?.mode === 'edit' && next?.mode !== 'edit') { ta.value = draftBeforeEdit; autosize(); }
    ctx = next;
    ctxBox?.classList.toggle('hidden', !ctx);
    composer?.classList.toggle('editing', ctx?.mode === 'edit');
    if (!ctx) return;
    const m = store.get(ctx.id);
    $('[data-ctx-icon]', ctxBox).innerHTML = SVG(ctx.mode === 'edit' ? P.edit : P.reply, 18);
    $('[data-ctx-title]', ctxBox).textContent = ctx.mode === 'edit' ? 'Редактирование' : `Ответ ${m.mine ? 'себе' : who(m)}`;
    $('[data-ctx-text]', ctxBox).textContent = emoPlain(m.body) || (m.image ? 'Фото' : '');
    if (ctx.mode === 'edit') { draftBeforeEdit = ta.value; ta.value = m.body; autosize(); }
    ctxBox.classList.remove('in'); void ctxBox.offsetWidth; ctxBox.classList.add('in');
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  $('[data-ctx-close]', ctxBox)?.addEventListener('click', () => setCtx(null));
  ctxBox?.addEventListener('click', (e) => { if (!e.target.closest('[data-ctx-close]') && ctx) jump(ctx.id); });

  // ---------- Поле ввода: автовысота, черновики, «печатает», Enter ----------
  const DRAFT = isGroup ? `abium-draft:${chatKey}` : `abium-draft:${peer.toLowerCase()}`;
  function autosize() { if (!ta) return; ta.style.height = 'auto'; ta.style.height = `${Math.min(180, ta.scrollHeight)}px`; }
  try { if (ta && !ta.value) { ta.value = localStorage.getItem(DRAFT) ?? ''; autosize(); } } catch { /* приватный режим */ }
  const saveDraft = () => { try { if (ctx?.mode === 'edit') return; if (ta.value.trim()) localStorage.setItem(DRAFT, ta.value); else localStorage.removeItem(DRAFT); } catch { /* */ } };
  let typingSent = 0;
  ta?.addEventListener('input', () => {
    autosize(); saveDraft();
    if (ta.value.trim() && Date.now() - typingSent > 3000 && ctx?.mode !== 'edit') {
      typingSent = Date.now();
      call(`${base}/typing`, { body: {} }).catch(() => {});
    }
  });
  ta?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); composer.requestSubmit(); return; }
    if (e.key === 'Escape' && ctx) { e.preventDefault(); setCtx(null); return; }
    if (e.key === 'ArrowUp' && !ta.value && !ctx) { // как в Telegram: ↑ в пустом поле — изменить последнее своё
      const mine = $$('.msg.mine:not(.deleted)', chatEl).reverse().map((x) => store.get(Number(x.dataset.id))).find((m) => canEdit(m));
      if (mine) { e.preventDefault(); setCtx({ mode: 'edit', id: mine.id }); }
    }
  });

  let sentAt = [];
  let slowT = 0;
  function slowDown(sec = 2) {
    composer.classList.remove('shake'); void composer.offsetWidth; composer.classList.add('shake');
    const btn = $('.send-btn', composer);
    btn.disabled = true;
    clearTimeout(slowT);
    slowT = setTimeout(() => { btn.disabled = false; }, sec * 1000);
    if (!$('.toast.slow')) { toast('Не так быстро — не больше 5 сообщений за 2 секунды', 'error'); $$('.toast').at(-1)?.classList.add('slow'); }
  }
  function spamGate() {
    const t = Date.now();
    sentAt = sentAt.filter((x) => t - x < 2000);
    if (sentAt.length >= 5) { slowDown(Math.ceil((2000 - (t - sentAt[0])) / 1000)); return false; }
    sentAt.push(t);
    return true;
  }

  // Эмодзи — в поле ввода, стикер — сразу отдельным сообщением (набранный текст остаётся)
  const dmEmo = $('[data-dm-emoji]'), dmPop = dmEmo && $('[data-emoji-pop]', dmEmo), dmTog = composer && $('[data-emoji-toggle]', composer);
  if (dmPop && dmTog) {
    const show = (on) => { dmPop.classList.toggle('hidden', !on); dmTog.setAttribute('aria-expanded', String(on)); };
    dmTog.addEventListener('click', (e) => { e.stopPropagation(); show(dmPop.classList.contains('hidden')); });
    $$('[data-emoji-tab]', dmPop).forEach((t) => t.addEventListener('click', () => {
      $$('[data-emoji-tab]', dmPop).forEach((x) => x.setAttribute('aria-selected', String(x === t)));
      $$('[data-emoji-panel]', dmPop).forEach((p) => p.classList.toggle('hidden', p.dataset.emojiPanel !== t.dataset.emojiTab));
    }));
    dmPop.addEventListener('click', (e) => {
      const b = e.target.closest('[data-emoji]');
      if (!b) return;
      const code = b.dataset.emoji;
      if (b.hasAttribute('data-block') && !composer.classList.contains('editing')) {
        const draft = ta.value;
        ta.value = code;
        composer.requestSubmit();
        ta.value = draft; autosize();
        show(false);
        return;
      }
      const { selectionStart: s0, selectionEnd: e0, value } = ta;
      const before = value.slice(0, s0);
      const ins = `${before && !/\s$/.test(before) ? ' ' : ''}${code}`;
      ta.value = before + ins + value.slice(e0);
      ta.focus(); ta.selectionStart = ta.selectionEnd = s0 + ins.length; autosize();
    });
    document.addEventListener('click', (e) => { if (!dmPop.contains(e.target) && e.target !== dmTog) show(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') show(false); });
  }

  composer?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = ta.value.trim();
    if (ctx?.mode === 'edit') {
      const id = ctx.id;
      const m = store.get(id);
      if (!body && !m.image) return;
      if (body === m.body) { setCtx(null); ta.value = ''; return; }
      try {
        const { message } = await call(`${base}/edit`, { body: { id, body } });
        ctx = null; ctxBox.classList.add('hidden'); composer.classList.remove('editing');
        ta.value = draftBeforeEdit; autosize();
        update(message);
        const el = msgOf(id); el?.classList.add('edited-pop');
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (!body) return;
    if (!spamGate()) return;
    const reply = ctx?.mode === 'reply' ? store.get(ctx.id) : null;
    const btn = $('.send-btn', composer);
    btn.classList.remove('sending'); void btn.offsetWidth; btn.classList.add('sending');
    ta.value = ''; ta.style.height = ''; saveDraft();
    setCtx(null);
    $('[data-hello]', chatEl)?.remove();
    appendDay(Date.now());
    const tmp = msgEl({ mine: true, body, created_at: Date.now(), reactions: [], reply: reply ? { id: reply.id, mine: reply.mine, name: reply.sender?.username ?? peer, body: reply.body, photo: Boolean(reply.image) } : null });
    tmp.classList.add('pending');
    chatEl.append(tmp);
    toBottom();
    try {
      const { message } = await call(base, { body: { body, reply_to: reply?.id } });
      if (msgOf(message.id)) tmp.replaceWith(); else { const el = msgEl(message, { animate: false }); tmp.replaceWith(el); }
      regroup();
      lastId = Math.max(lastId, message.id);
    } catch (err) {
      tmp.classList.remove('pending');
      if (err.status === 429) { tmp.replaceWith(); if (!ta.value) ta.value = body; slowDown(); return; }
      tmp.classList.add('failed');
      toast(err.message, 'error');
      if (!ta.value) { ta.value = body; saveDraft(); }
    }
  });

  // ---------- Фото: кнопка, вставка из буфера, перетаскивание ----------
  const photoDlg = $('[data-photo-dialog]');
  const fileIn = $('[data-attach-input]');
  // До 20 фото за раз, каждое не больше 10 МБ; уходят отдельными сообщениями по очереди.
  const PHOTO_MAX = 20;
  const PHOTO_MB = 10;
  let photoFiles = [];
  let sendingPhotos = false;
  const grid = $('[data-photo-grid]', photoDlg ?? document);
  function renderPhotos() {
    if (!grid) return;
    grid.classList.toggle('single', photoFiles.length === 1);
    grid.replaceChildren(...photoFiles.map((f, i) => {
      const cell = document.createElement('div'); cell.className = 'pd-cell';
      const img = document.createElement('img'); img.alt = ''; img.src = f.url;
      const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'pd-rm'; rm.dataset.rm = String(i); rm.setAttribute('aria-label', 'Убрать фото'); rm.textContent = '×';
      cell.append(img, rm);
      return cell;
    }));
    const n = photoFiles.length;
    const t = $('[data-photo-title]', photoDlg); if (t) t.textContent = n > 1 ? `Отправить ${n} фото` : 'Отправить фото';
    const more = $('[data-photo-more]', photoDlg); if (more) more.classList.toggle('hidden', n >= PHOTO_MAX);
  }
  function dropPhotos() { photoFiles = []; }
  // превью через data:-адрес: blob: запрещён политикой безопасности сайта (CSP)
  const readUrl = (file) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.onerror = () => r(''); fr.readAsDataURL(file); });
  async function openPhotos(list) {
    if (!photoDlg) return;
    const files = [...(list ?? [])].filter((f) => f && f.type?.startsWith('image/'));
    if (!files.length) return;
    if (!canWrite()) return toast('Сейчас писать в этот чат нельзя', 'error');
    const wasOpen = photoDlg.open;
    if (!wasOpen) dropPhotos();
    let skipped = 0, big = 0, over = false;
    for (const file of files) {
      if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(file.type)) { skipped++; continue; }
      if (file.size > PHOTO_MB * 1024 * 1024) { big++; continue; }
      if (photoFiles.length >= PHOTO_MAX) { over = true; break; }
      photoFiles.push({ file, url: await readUrl(file) });
    }
    if (over) toast(`За раз можно отправить не больше ${PHOTO_MAX} фото`, 'error');
    if (big) toast(`Фото больше ${PHOTO_MB} МБ не отправляются (пропущено: ${big})`, 'error');
    if (skipped) toast('Поддерживаются JPG, PNG, WebP, GIF, AVIF', 'error');
    if (!photoFiles.length) return;
    renderPhotos();
    if (!wasOpen) {
      $('[data-photo-caption]', photoDlg).value = ta.value.trim();
      photoDlg.showModal();
    }
    $('[data-photo-caption]', photoDlg).focus();
  }
  grid?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (!b || sendingPhotos) return;
    photoFiles.splice(Number(b.dataset.rm), 1);
    if (!photoFiles.length) photoDlg.close(); else renderPhotos();
  });
  $('[data-photo-more]', photoDlg ?? document)?.addEventListener('click', () => fileIn?.click());
  photoDlg?.addEventListener('close', () => { if (!sendingPhotos) dropPhotos(); });
  $('[data-attach]')?.addEventListener('click', () => fileIn?.click());
  fileIn?.addEventListener('change', () => { openPhotos(fileIn.files); fileIn.value = ''; });
  ta?.addEventListener('paste', (e) => {
    const fs = [...(e.clipboardData?.files ?? [])].filter((x) => x.type.startsWith('image/'));
    if (fs.length) { e.preventDefault(); openPhotos(fs); }
  });
  chatSec?.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types ?? [])].includes('Files') && canWrite()) { e.preventDefault(); chatSec.classList.add('drop'); } });
  chatSec?.addEventListener('dragleave', (e) => { if (!chatSec.contains(e.relatedTarget)) chatSec.classList.remove('drop'); });
  chatSec?.addEventListener('drop', (e) => {
    chatSec.classList.remove('drop');
    const fs = [...(e.dataTransfer?.files ?? [])].filter((x) => x.type.startsWith('image/'));
    if (fs.length) { e.preventDefault(); openPhotos(fs); }
  });
  $$('[data-photo-close]', photoDlg).forEach((b) => b.addEventListener('click', () => photoDlg.close()));
  photoDlg?.addEventListener('click', (e) => { if (e.target === photoDlg) photoDlg.close(); });
  $('[data-photo-caption]', photoDlg)?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('[data-photo-form]', photoDlg).requestSubmit(); } });
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  async function uploadPhoto(file, caption, reply) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${base}/photo`, {
        method: 'POST', credentials: 'same-origin', body: file,
        headers: { 'Content-Type': file.type, Accept: 'application/json', 'X-CSRF-Token': csrf(), 'X-Caption': encodeURIComponent(caption), ...(reply ? { 'X-Reply-To': String(reply) } : {}) },
      });
      const d = await res.json().catch(() => ({}));
      // защита от флуда на сервере (5 сообщений за 2 с): подождать и повторить
      if (res.status === 429 && attempt < 4) { await pause(1200); continue; }
      if (!res.ok) throw Object.assign(new Error(d.error || `Ошибка ${res.status}`), { status: res.status });
      return d.message;
    }
  }
  $('[data-photo-form]', photoDlg)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!photoFiles.length || sendingPhotos) return;
    if (!spamGate()) return;
    const btn = $('[data-photo-send]', photoDlg);
    const caption = $('[data-photo-caption]', photoDlg).value.trim();
    const queue = [...photoFiles];
    const reply = ctx?.mode === 'reply' ? ctx.id : null;
    sendingPhotos = true;
    btn.disabled = true; btn.classList.add('loading');
    let sent = 0;
    try {
      for (const [i, p] of queue.entries()) {
        const started = Date.now();
        // подпись и ответ — у первого фото, как у альбома
        append(await uploadPhoto(p.file, i === 0 ? caption : '', i === 0 ? reply : null));
        sent++;
        if (queue.length > 1) $('[data-photo-title]', photoDlg).textContent = `Отправлено ${sent} из ${queue.length}`;
        const left = 420 - (Date.now() - started);
        if (i < queue.length - 1 && left > 0) await pause(left);
      }
      sendingPhotos = false;
      photoDlg.close();
      if (caption && caption === ta.value.trim()) { ta.value = ''; autosize(); saveDraft(); }
      if (reply) setCtx(null);
    } catch (err) {
      // уже отправленные убираем из списка, чтобы повтор их не продублировал
      photoFiles.splice(0, sent);
      if (sent) { $('[data-photo-caption]', photoDlg).value = ''; renderPhotos(); }
      toast(sent ? `Отправлено ${sent} из ${queue.length}: ${err.message}` : err.message, 'error');
    } finally {
      sendingPhotos = false;
      btn.disabled = false; btn.classList.remove('loading');
      if (!photoDlg.open) dropPhotos();
    }
  });

  // Просмотр фото
  const lb = $('[data-lightbox]');
  function openLightbox(url) {
    if (!lb) return window.open(url, '_blank', 'noopener');
    $('[data-lightbox-img]', lb).src = url;
    lb.showModal();
  }
  lb?.addEventListener('click', () => lb.close());

  // ---------- Опрос: новые, изменения, «печатает», закреплённые ----------
  const presenceText = $('[data-presence-text]');
  const typingEl = $('[data-typing]');
  async function poll() {
    if (document.hidden) return;
    try {
      const d = await call(`${base}/poll?after=${lastId}&since=${since}`, { method: 'GET' });
      since = d.now - 1000;
      d.messages.forEach((m) => { if (!m.mine || !msgOf(m.id)) append(m); });
      d.updates?.forEach((m) => { if (msgOf(m.id)) update(m); });
      if (isGroup && d.title && d.title !== chatTitle) { chatTitle = d.title; $$('[data-chat-title]').forEach((x) => { x.textContent = d.title; }); }
      const tw = $('[data-typing-who]');
      if (tw) tw.textContent = isGroup && d.typingWho ? `${d.typingWho} ` : '';
      if (d.pinned) setPins(d.pinned);
      applyRead(d.readUpTo);
      $('[data-online]')?.classList.toggle('hidden', !d.online);
      if (presenceText && d.presence) presenceText.textContent = d.presence;
      typingEl?.classList.toggle('hidden', !d.typing);
      presenceText?.classList.toggle('hidden', Boolean(d.typing));
      if (d.status !== status) {
        const was = canWrite();
        if (WRITABLE.has(d.status) && !was) { if (d.status === 'friends') boop(peer); unlockChat(d.status); }
        else if (!WRITABLE.has(d.status) && was) lockChat(d.status);
        else if (!WRITABLE.has(d.status)) { if (/invite/.test(d.status) || /invite/.test(status)) location.reload(); else { status = d.status; setLockText(d.status); } }
        else status = d.status;
      }
      setCounter('messages', d.unread);
    } catch { /* сеть моргнула — попробуем в следующий раз */ }
  }
  setInterval(poll, 2500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

  // Подгрузка истории
  moreBtn.addEventListener('click', async () => {
    const first = $('.msg[data-id]', chatEl);
    if (!first) return moreBtn.remove();
    moreBtn.disabled = true;
    try {
      const d = await call(`${base}/poll?before=${first.dataset.id}`, { method: 'GET' });
      const h = chatEl.scrollHeight;
      const frag = document.createDocumentFragment();
      let day = '';
      d.messages.forEach((m) => {
        const key = dayFmt.format(new Date(m.created_at)) + new Date(m.created_at).getFullYear();
        if (key !== day) { day = key; frag.append(dayEl(m.created_at)); }
        frag.append(msgEl(m, { animate: false }));
      });
      // убрать дубль разделителя дня на стыке
      const nextDay = moreBtn.nextElementSibling;
      if (nextDay?.classList.contains('chat-day') && nextDay.dataset.day === day) nextDay.remove();
      moreBtn.after(frag);
      regroup();
      chatEl.scrollTop += chatEl.scrollHeight - h;
      if (d.messages.length < 40) moreBtn.remove(); else moreBtn.disabled = false;
    } catch (err) { toast(err.message, 'error'); moreBtn.disabled = false; }
  });

  // ---------- Закреплённые сообщения ----------
  const pinBar = $('[data-pin-bar]');
  let pins = [];
  let pinIdx = 0;
  function setPins(list) {
    const same = list.length === pins.length && list.every((m, i) => m.id === pins[i]?.id && m.body === pins[i]?.body);
    pins = list;
    if (pinIdx >= pins.length) pinIdx = 0;
    if (!same) renderPin();
  }
  function renderPin() {
    pinBar?.classList.toggle('hidden', !pins.length);
    if (!pins.length) return;
    const m = pins[pinIdx];
    $('[data-pin-title]', pinBar).textContent = pins.length > 1 ? `Закреплённое сообщение #${pins.length - pinIdx}` : 'Закреплённое сообщение';
    $('[data-pin-text]', pinBar).textContent = emoPlain(m.body) || (m.image ? '🖼 Фото' : '');
    $('[data-pin-lines]', pinBar).innerHTML = pins.slice(0, 4).map((_, i) => `<i class="${i === Math.min(pinIdx, 3) ? 'on' : ''}"></i>`).join('');
    const t = $('[data-pin-text]', pinBar); t.classList.remove('in'); void t.offsetWidth; t.classList.add('in');
  }
  setPins(D.pinned ?? []);
  pinBar?.addEventListener('click', (e) => {
    if (e.target.closest('[data-pin-unpin]')) return;
    const m = pins[pinIdx];
    if (!m) return;
    jump(m.id);
    pinIdx = (pinIdx + 1) % pins.length; // как в Telegram: следующий клик — к предыдущему закреплённому
    renderPin();
  });
  async function togglePin(id, on) {
    try {
      const { message } = await call(`${base}/pin`, { body: { id, on } });
      update(message);
      pins = on ? [message, ...pins.filter((x) => x.id !== id)] : pins.filter((x) => x.id !== id);
      pinIdx = 0; renderPin();
      toast(on ? 'Сообщение закреплено' : 'Сообщение откреплено');
    } catch (err) { toast(err.message, 'error'); }
  }
  const unpinCur = (e) => { e.preventDefault(); e.stopPropagation(); if (pins[pinIdx]) togglePin(pins[pinIdx].id, false); };
  $('[data-pin-unpin]', pinBar)?.addEventListener('click', unpinCur);
  $('[data-pin-unpin]', pinBar)?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') unpinCur(e); });

  // ---------- Поиск по переписке ----------
  const sBox = $('[data-search]');
  const sIn = $('[data-search-input]');
  const sRes = $('[data-search-results]');
  let sT = 0;
  $('[data-search-open]')?.addEventListener('click', () => { sBox.classList.toggle('hidden'); if (!sBox.classList.contains('hidden')) sIn.focus(); else closeSearch(); });
  function closeSearch() { sBox.classList.add('hidden'); sRes.classList.add('hidden'); sIn.value = ''; $('[data-search-count]', sBox).textContent = ''; }
  $('[data-search-close]', sBox)?.addEventListener('click', closeSearch);
  sIn?.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSearch(); });
  sIn?.addEventListener('input', () => {
    clearTimeout(sT);
    const q = sIn.value.trim();
    if (q.length < 2) { sRes.classList.add('hidden'); $('[data-search-count]', sBox).textContent = ''; return; }
    sT = setTimeout(async () => {
      try {
        const { results } = await call(`${base}/search?q=${encodeURIComponent(q)}`, { method: 'GET' });
        if (sIn.value.trim() !== q) return;
        $('[data-search-count]', sBox).textContent = results.length ? `${results.length}${results.length === 50 ? '+' : ''}` : 'ничего';
        sRes.replaceChildren(...results.map((r) => {
          const b = document.createElement('button'); b.type = 'button'; b.className = 'sr-item'; b.dataset.id = r.id; b.setAttribute('role', 'option');
          const whoEl = document.createElement('b'); whoEl.className = 'xs'; whoEl.textContent = r.mine ? 'Вы' : isGroup ? `@${r.name ?? '…'}` : `@${peer}`;
          const when = document.createElement('span'); when.className = 'xs dim'; when.textContent = `${dayFmt.format(new Date(r.created_at))}, ${timeFmt.format(new Date(r.created_at))}`;
          const txt = document.createElement('span'); txt.className = 'small sr-txt';
          const i = r.body.toLowerCase().indexOf(q.toLowerCase());
          const start = Math.max(0, i - 30);
          const pre = (start ? '…' : '') + r.body.slice(start, i);
          const mark = document.createElement('mark'); mark.textContent = r.body.slice(i, i + q.length);
          if (i >= 0) txt.append(pre, mark, r.body.slice(i + q.length, i + q.length + 80)); else txt.textContent = r.body.slice(0, 110);
          const head = document.createElement('span'); head.className = 'row between'; head.append(whoEl, when);
          b.append(head, txt);
          return b;
        }));
        sRes.classList.toggle('hidden', !results.length);
      } catch (err) { toast(err.message, 'error'); }
    }, 250);
  });
  sRes?.addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) { sRes.classList.add('hidden'); jump(Number(b.dataset.id)); } });

  // ---------- Настройки диалога: закрепить, без звука ----------
  let prefs = D.prefs ?? { pinned: false, muted: false };
  $$('[data-pref]').forEach((b) => b.addEventListener('click', async () => {
    const key = b.dataset.pref;
    try {
      const d = await call(`${base}/prefs`, { body: { [key]: !prefs[key] } });
      prefs = d.prefs;
      $$('details.menu[open]').forEach((x) => x.removeAttribute('open'));
      $('[data-pref="pinned"] span').textContent = prefs.pinned ? 'Открепить чат' : 'Закрепить чат';
      $('[data-pref="muted"] span').textContent = prefs.muted ? 'Включить звук' : 'Без звука';
      setCounter('messages', d.unread);
      const conv = $(`[data-conv="${CSS.escape(chatKey)}"]`);
      conv?.classList.toggle('pinned', prefs.pinned);
      if (key === 'pinned' && prefs.pinned && conv) conv.parentElement.prepend(conv);
      toast(key === 'pinned' ? (prefs.pinned ? 'Чат закреплён вверху списка' : 'Чат откреплён') : (prefs.muted ? 'Уведомления выключены' : 'Уведомления включены'));
    } catch (err) { toast(err.message, 'error'); }
  }));

  // ---------- Выделение сообщений и действия ----------
  const bar = $('[data-select-bar]');
  const delPop = $('[data-del-pop]', bar);
  const reactPop = $('[data-react-pop]', bar);
  const selected = new Set();
  const selMsgs = () => [...selected].sort((a, b) => a - b).map((id) => store.get(id)).filter(Boolean);
  const canEdit = (m) => m && m.mine && !m.deleted && !m.forwarded_name && Date.now() - m.created_at < EDIT_WINDOW;

  function refreshBar() {
    if (!bar) return;
    const on = selected.size > 0;
    chatEl.classList.toggle('selecting', on);
    bar.classList.toggle('hidden', !on);
    composer?.classList.toggle('sel-hidden', on);
    locked?.classList.toggle('sel-hidden', on);
    ctxBox?.classList.toggle('sel-hidden', on);
    delPop.classList.add('hidden'); reactPop.classList.add('hidden');
    if (!on) return;
    const ms = selMsgs();
    const live = ms.filter((m) => !m.deleted);
    const one = ms.length === 1 ? ms[0] : null;
    const c = $('[data-select-count]', bar);
    c.textContent = msgWord(selected.size);
    c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump');
    const set = (act, ok) => { const b = $(`[data-act="${act}"]`, bar); if (b) b.disabled = !ok; };
    set('reply', Boolean(one && !one.deleted && canWrite()));
    set('react', Boolean(one && !one.deleted));
    set('copy', live.some((m) => m.body));
    set('forward', live.length === ms.length && live.length > 0);
    set('pin', Boolean(one && !one.deleted));
    set('edit', canEdit(one));
    set('report', live.length === ms.length && ms.every((m) => !m.mine));
    set('delete', true);
    const pinB = $('[data-act="pin"]', bar);
    if (pinB) { pinB.classList.toggle('on', Boolean(one?.pinned)); pinB.title = one?.pinned ? 'Открепить' : 'Закрепить'; }
    $('[data-act="delete-all"]', bar).disabled = !ms.every((m) => !m.deleted && (m.mine || D.canModerate));
    $$('[data-emoji]', reactPop).forEach((b) => b.classList.toggle('on', Boolean(one?.reactions?.some((r) => r.mine && r.emoji === b.dataset.emoji))));
  }
  function toggle(msg) {
    const id = Number(msg.dataset.id);
    if (!id) return;
    if (selected.has(id)) { selected.delete(id); msg.classList.remove('selected'); }
    else {
      if (selected.size >= 20) { toast('Можно выделить не больше 20 сообщений', 'error'); return; }
      selected.add(id); msg.classList.add('selected');
    }
    refreshBar();
  }
  function clearSel() { selected.forEach((id) => msgOf(id)?.classList.remove('selected')); selected.clear(); refreshBar(); }

  chatEl.addEventListener('click', (e) => {
    const msg = e.target.closest('.msg[data-id]');
    if (!msg || e.target.closest('a:not([data-photo]), button')) return;
    if (e.target.closest('[data-photo]') && !selected.size) return;
    if (String(getSelection?.() ?? '').length) return; // выделяют текст — не мешаем
    e.preventDefault();
    toggle(msg);
  });
  chatEl.addEventListener('contextmenu', (e) => { // правый клик — выделить одно сообщение и показать действия
    const msg = e.target.closest('.msg[data-id]');
    if (!msg || e.target.closest('a:not([data-photo])')) return;
    e.preventDefault();
    if (!selected.has(Number(msg.dataset.id))) { clearSel(); toggle(msg); }
  });
  chatEl.addEventListener('keydown', (e) => {
    const msg = e.target.closest?.('.msg[data-id]');
    if (msg && (e.key === 'Enter' || e.key === ' ') && e.target === msg) { e.preventDefault(); toggle(msg); }
  });
  chatEl.addEventListener('dblclick', (e) => { // двойной клик — бегемотик
    const msg = e.target.closest('.msg[data-id]:not(.deleted)');
    if (!msg || e.target.closest('button, a')) return;
    getSelection?.()?.removeAllRanges();
    clearSel();
    const m = store.get(Number(msg.dataset.id));
    if (!m?.reactions?.some((r) => r.mine && r.emoji === 'hippo')) react(m.id, 'hippo');
  });
  // Свайп влево на телефоне — ответить
  let sw = null;
  chatEl.addEventListener('touchstart', (e) => { const msg = e.target.closest('.msg[data-id]:not(.deleted)'); sw = msg ? { msg, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0 } : null; }, { passive: true });
  chatEl.addEventListener('touchmove', (e) => {
    if (!sw || !canWrite()) return;
    const dx = Math.min(0, e.touches[0].clientX - sw.x);
    if (Math.abs(e.touches[0].clientY - sw.y) > 30) { sw.msg.style.transform = ''; sw = null; return; }
    sw.dx = dx; sw.msg.style.transform = `translateX(${Math.max(-70, dx)}px)`;
  }, { passive: true });
  chatEl.addEventListener('touchend', () => {
    if (!sw) return;
    sw.msg.style.transform = '';
    if (sw.dx < -55) { navigator.vibrate?.(10); setCtx({ mode: 'reply', id: Number(sw.msg.dataset.id) }); }
    sw = null;
  });
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    if (selected.size) clearSel();
  });

  async function react(id, emoji) {
    try {
      const { message } = await call(`${base}/react`, { body: { id, emoji } });
      update(message, { pop: message.reactions.some((r) => r.mine) });
    } catch (err) { toast(err.message, 'error'); }
  }
  function burst(el) {
    if (!el || reduce) return;
    for (let i = 0; i < 6; i++) {
      const h = document.createElement('span');
      h.className = 'react-burst';
      h.style.setProperty('--a', `${-170 + i * 32}deg`);
      el.append(h);
      setTimeout(() => h.replaceWith(), 700);
    }
  }

  bar?.addEventListener('click', async (e) => {
    const emo = e.target.closest('[data-emoji]');
    if (emo) { const id = [...selected][0]; clearSel(); return react(id, emo.dataset.emoji); }
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const act = b.dataset.act;
    const ms = selMsgs();
    const ids = ms.map((m) => m.id);
    if (act === 'cancel') return clearSel();
    if (act === 'react') { reactPop.classList.toggle('hidden'); delPop.classList.add('hidden'); return; }
    if (act === 'delete') { delPop.classList.toggle('hidden'); reactPop.classList.add('hidden'); return; }
    if (act === 'reply') { clearSel(); return setCtx({ mode: 'reply', id: ids[0] }); }
    if (act === 'edit') { clearSel(); return setCtx({ mode: 'edit', id: ids[0] }); }
    if (act === 'pin') { const m = ms[0]; clearSel(); return togglePin(m.id, !m.pinned); }
    if (act === 'copy') {
      const text = ms.filter((m) => m.body && !m.deleted).map((m) => m.body).join('\n\n');
      try { await navigator.clipboard.writeText(text); toast(ms.length > 1 ? `Скопировано: ${msgWord(ms.length)}` : 'Текст скопирован'); } catch { toast('Не удалось скопировать', 'error'); }
      return clearSel();
    }
    if (act === 'report') {
      if (!openReportWith) return;
      return openReportWith(ms.map((m) => ({ id: m.id, body: m.body || (m.image ? '[фото]' : ''), time: timeFmt.format(new Date(m.created_at)) })));
    }
    if (act === 'forward') return openForward(ids);
    if (act === 'delete-me' || act === 'delete-all') {
      const scope = act === 'delete-all' ? 'all' : 'me';
      try {
        await call(`${base}/delete`, { body: { ids, scope } });
        const els = ids.map(msgOf).filter(Boolean);
        clearSel();
        els.forEach((el, i) => {
          const id = Number(el.dataset.id);
          if (scope === 'all') { el.classList.add('poof'); setTimeout(() => update({ ...store.get(id), deleted: true, body: '', reactions: [], image: null, reply: null, forwarded_name: null, pinned: false, edited: false }), reduce ? 0 : 320 + i * 40); }
          else { el.classList.add('vanish'); setTimeout(() => { el.replaceWith(); store.delete(id); }, reduce ? 0 : 380 + i * 40); }
        });
        if (scope === 'all') { pins = pins.filter((p) => !ids.includes(p.id)); pinIdx = 0; renderPin(); }
        toast(scope === 'all' ? 'Удалено у всех' : 'Удалено у вас');
      } catch (err) { toast(err.message, 'error'); }
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.act-del')) delPop?.classList.add('hidden');
    if (!e.target.closest('.act-react')) reactPop?.classList.add('hidden');
  });

  // Пересылка другу
  const fwd = $('[data-forward-dialog]');
  let fwdIds = [];
  function openForward(ids) {
    if (!fwd) return;
    fwdIds = ids;
    $('[data-fw-sub]', fwd).textContent = `${msgWord(ids.length)} — выберите чат`;
    $('[data-fw-search]', fwd).value = '';
    $$('[data-fw-to]', fwd).forEach((x) => { x.hidden = false; });
    fwd.showModal();
  }
  $('[data-fw-close]', fwd)?.addEventListener('click', () => fwd.close());
  fwd?.addEventListener('click', (e) => { if (e.target === fwd) fwd.close(); });
  $('[data-fw-search]', fwd)?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    $$('[data-fw-to]', fwd).forEach((x) => { x.hidden = q && !x.dataset.fwName.toLowerCase().includes(q); });
  });
  fwd?.addEventListener('click', async (e) => {
    const to = e.target.closest('[data-fw-to]');
    if (!to || to.classList.contains('sending')) return;
    to.classList.add('sending');
    try {
      const d = await call('/me/forward', { body: { to: to.dataset.fwTo, ids: fwdIds, from: isGroup ? chatKey : `u:${peer}` } });
      to.classList.add('sent');
      fly(to);
      setTimeout(() => { fwd.close(); to.classList.remove('sent'); }, reduce ? 0 : 500);
      clearSel();
      if (d.key === chatKey) poll();
      else toast(`Переслано: ${d.label}`);
    } catch (err) { toast(err.message, 'error'); } finally { to.classList.remove('sending'); }
  });

  onReported = (ids) => {
    ids.forEach((id) => msgOf(id)?.classList.add('reported'));
    clearSel();
  };
})();
