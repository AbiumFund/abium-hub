// Abium Hub — оболочка мессенджера: список чатов, «Новый чат», панель беседы. Переписку ведёт social.js.
// Строгая CSP: без inline-кода; пользовательский текст — только через textContent.
(() => {
  const root = document.querySelector('[data-messenger]');
  if (!root) return;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const csrf = () => $('meta[name="csrf-token"]')?.content ?? '';
  const active = root.dataset.active || '';

  async function call(url, { method = 'POST', body } = {}) {
    const res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() } : {}) },
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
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
  const setCounter = (n) => {
    $$('[data-counter="messages"]').forEach((b) => {
      let badge = $('.count', b);
      if (!n) { badge?.remove(); return; }
      if (!badge) { badge = document.createElement('span'); badge.className = 'count'; b.append(badge); }
      badge.textContent = n > 99 ? '99+' : String(n);
    });
  };

  // ---------- Список: поиск и вкладки ----------
  const list = $('[data-ms-list]');
  const filterIn = $('[data-ms-filter]');
  let tab = 'all';
  function applyFilter() {
    const q = (filterIn?.value ?? '').trim().toLowerCase();
    $$('.conv', list).forEach((c) => {
      const okTab = tab === 'all' || c.dataset.kind === tab;
      const okQ = !q || (c.dataset.name ?? '').toLowerCase().includes(q);
      c.hidden = !(okTab && okQ);
    });
    $$('.ms-sec', list).forEach((s) => { s.hidden = !$$('.conv', s).some((c) => !c.hidden) && !$('.ms-empty', s); });
  }
  filterIn?.addEventListener('input', applyFilter);
  filterIn?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = $$('.conv', list).find((c) => !c.hidden); if (first) location.href = first.href; }
    if (e.key === 'Escape') { filterIn.value = ''; applyFilter(); }
  });
  $$('[data-ms-tab]').forEach((b) => b.addEventListener('click', () => {
    tab = b.dataset.msTab;
    $$('[data-ms-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    applyFilter();
  }));
  // Активный чат — в видимой части списка
  requestAnimationFrame(() => { const a = $('.conv.active', list); if (a && list) list.scrollTop = Math.max(0, a.offsetTop - list.clientHeight / 3); });

  // Живое обновление списка (новые сообщения, приглашения); не мешаем, пока пользователь фильтрует
  async function refreshList() {
    if (document.hidden || !list) return;
    try {
      const d = await call(`/messenger/list?active=${encodeURIComponent(active)}`, { method: 'GET' });
      if (filterIn === document.activeElement && filterIn.value) return;
      const top = list.scrollTop;
      const tpl = document.createElement('template');
      tpl.innerHTML = d.html;
      list.replaceChildren(tpl.content);
      $$('.conv', list).forEach((c) => c.style.setProperty('--i', '0'));
      list.scrollTop = top;
      applyFilter();
      setCounter(d.unread);
    } catch { /* сеть моргнула */ }
  }
  setInterval(refreshList, 6000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshList(); });

  // ---------- Приглашение к диалогу (не друг) ----------
  $('[data-dm-invite-open]')?.addEventListener('click', (e) => {
    const f = $('[data-dm-invite-form]');
    f?.classList.toggle('hidden');
    if (f && !f.classList.contains('hidden')) $('input[name="note"]', f).focus();
    e.currentTarget.classList.toggle('hidden', !f?.classList.contains('hidden'));
  });

  // ---------- «Новый чат»: написать участнику / собрать беседу ----------
  const dlg = $('[data-new-dialog]');
  const ncList = dlg && $('[data-nc-list]', dlg);
  const ncSearch = dlg && $('[data-nc-search]', dlg);
  const ncPicked = dlg && $('[data-nc-picked]', dlg);
  const ncCreate = dlg && $('[data-nc-create]', dlg);
  const ncName = dlg && $('[data-nc-name]', dlg);
  const friendRows = ncList ? [...ncList.children] : [];
  let mode = 'dm'; // dm | group | add
  let addTo = 0; // id беседы для режима «Добавить участников»
  const picked = new Map(); // username -> { name, friend }

  function setMode(m) {
    mode = m;
    $$('[data-nc-tab]', dlg).forEach((x) => x.setAttribute('aria-selected', String(x.dataset.ncTab === (m === 'add' ? 'group' : m))));
    $('[data-nc-tabs]', dlg).classList.toggle('hidden', m === 'add');
    $('[data-nc-group]', dlg).classList.toggle('hidden', m !== 'group');
    ncCreate.classList.toggle('hidden', m === 'dm');
    $('span', ncCreate).textContent = m === 'add' ? 'Добавить' : 'Создать беседу';
    $('[data-nc-title]', dlg).textContent = m === 'add' ? 'Добавить участников' : 'Новый чат';
    $('[data-nc-sub]', dlg).textContent = m === 'dm' ? 'Кому написать: друг или любой участник по логину' : 'Выберите друзей или найдите участников по логину';
    $('[data-nc-hint]', dlg).classList.toggle('hidden', m === 'dm');
    dlg.classList.toggle('picking', m !== 'dm');
    renderPicked();
  }
  function renderPicked() {
    if (!ncPicked) return;
    ncPicked.classList.toggle('hidden', mode === 'dm' || !picked.size);
    ncPicked.replaceChildren(...[...picked].map(([u, p]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.dataset.unpick = u;
      b.textContent = `@${u}`; b.title = p.friend ? 'Друг — добавится сразу' : 'Получит приглашение';
      if (!p.friend) b.classList.add('chip-invite');
      return b;
    }));
    $$('[data-pick]', ncList).forEach((x) => x.classList.toggle('on', picked.has(x.dataset.pick)));
    ncCreate.disabled = mode === 'group' ? !(ncName.value.trim()) : !picked.size;
  }
  ncPicked?.addEventListener('click', (e) => { const b = e.target.closest('[data-unpick]'); if (b) { picked.delete(b.dataset.unpick); renderPicked(); } });
  ncName?.addEventListener('input', renderPicked);
  $$('[data-nc-tab]', dlg ?? document).forEach((b) => b.addEventListener('click', () => { setMode(b.dataset.ncTab); (mode === 'group' ? ncName : ncSearch).focus(); }));

  function openNew(m = 'dm', chatId = 0) {
    if (!dlg) return;
    addTo = chatId;
    picked.clear();
    ncSearch.value = ''; if (ncName) ncName.value = '';
    ncList.replaceChildren(...friendRows);
    friendRows.forEach((x) => { x.hidden = false; });
    setMode(m);
    dlg.showModal();
    (m === 'group' ? ncName : ncSearch).focus();
  }
  $$('[data-new-chat]').forEach((b) => b.addEventListener('click', () => openNew('dm')));
  $$('[data-dlg-close]', dlg ?? document).forEach((b) => b.addEventListener('click', () => dlg.close()));
  dlg?.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  let sT = 0;
  ncSearch?.addEventListener('input', () => {
    clearTimeout(sT);
    const q = ncSearch.value.trim().replace(/^@/, '').toLowerCase();
    friendRows.forEach((x) => { x.hidden = Boolean(q) && !x.dataset.pickName.toLowerCase().includes(q); });
    $$('[data-found]', ncList).forEach((x) => x.remove());
    if (q.length < 2) return;
    sT = setTimeout(async () => {
      try {
        const { users } = await call(`/messenger/users?q=${encodeURIComponent(q)}`, { method: 'GET' });
        if (ncSearch.value.trim().replace(/^@/, '').toLowerCase() !== q) return;
        $$('[data-found]', ncList).forEach((x) => x.remove());
        const have = new Set(friendRows.map((x) => x.dataset.pick.toLowerCase()));
        users.filter((u) => !have.has(u.username.toLowerCase())).forEach((u) => {
          const b = document.createElement('button'); b.type = 'button'; b.className = 'fw-item'; b.dataset.found = '';
          b.dataset.pick = u.username; b.dataset.pickName = `${u.name} ${u.username}`; if (u.friend) b.dataset.pickFriend = '1';
          const av = document.createElement('span'); av.className = 'fr-ava'; av.innerHTML = u.avatar;
          const g = document.createElement('span'); g.className = 'grow';
          const nm = document.createElement('b'); nm.className = 'small'; nm.textContent = u.name;
          const sub = document.createElement('span'); sub.className = 'xs dim'; sub.style.display = 'block';
          sub.textContent = `@${u.username}${u.friend ? ' · друг' : u.status === 'open' ? ' · диалог открыт' : ''}`;
          g.append(nm, sub);
          const mk = document.createElement('span'); mk.className = 'pick-mark'; mk.textContent = '✓';
          b.append(av, g, mk);
          b.classList.toggle('on', picked.has(u.username));
          ncList.append(b);
        });
        if (!users.length && !friendRows.some((x) => !x.hidden)) {
          const p = document.createElement('p'); p.className = 'small muted'; p.dataset.found = ''; p.textContent = 'Никого не нашли';
          ncList.append(p);
        }
      } catch (err) { toast(err.message, 'error'); }
    }, 220);
  });
  ncList?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    if (mode === 'dm') { location.href = `/messenger/@${encodeURIComponent(b.dataset.pick)}`; return; }
    if (picked.has(b.dataset.pick)) picked.delete(b.dataset.pick);
    else picked.set(b.dataset.pick, { friend: Boolean(b.dataset.pickFriend) });
    renderPicked();
  });
  ncCreate?.addEventListener('click', async () => {
    if (ncCreate.disabled) return;
    ncCreate.disabled = true;
    const usernames = [...picked.keys()];
    try {
      if (mode === 'add') {
        const { results } = await call(`/me/chats/${addTo}/members`, { body: { usernames } });
        report(results);
        dlg.close();
        loadInfo();
      } else {
        const d = await call('/messenger/chats', { body: { title: ncName.value.trim(), members: usernames } });
        report(d.results);
        location.href = d.href;
      }
    } catch (err) { toast(err.message, 'error'); } finally { ncCreate.disabled = false; }
  });
  function report(results = []) {
    const added = results.filter((r) => r.result === 'added').length;
    const invited = results.filter((r) => r.result === 'invited').length;
    const errs = results.filter((r) => r.error);
    const parts = [];
    if (added) parts.push(`добавлено: ${added}`);
    if (invited) parts.push(`приглашено: ${invited}`);
    if (parts.length) toast(parts.join(', ').replace(/^./, (c) => c.toUpperCase()));
    errs.forEach((r) => toast(r.error, 'error'));
  }

  // ---------- Панель беседы: участники, роли, ссылка, название ----------
  const info = $('[data-ms-info]');
  const chatId = info?.dataset.chatId;
  function toggleInfo(on) {
    if (!info) return;
    const show = on ?? info.classList.contains('hidden');
    info.classList.toggle('hidden', !show);
    root.classList.toggle('info-open', show);
    if (show) loadInfo();
    $$('details.menu[open]').forEach((x) => x.removeAttribute('open'));
  }
  $$('[data-info-open]').forEach((b) => b.addEventListener('click', () => toggleInfo()));
  $('[data-info-close]')?.addEventListener('click', () => toggleInfo(false));
  $$('[data-add-members]').forEach((b) => b.addEventListener('click', () => { $$('details.menu[open]').forEach((x) => x.removeAttribute('open')); openNew('add', Number(chatId)); }));

  const ROLE = { owner: 'владелец', admin: 'админ' };
  async function loadInfo() {
    if (!info || info.classList.contains('hidden')) return;
    try {
      const d = await call(`/me/chats/${chatId}/info`, { method: 'GET' });
      $('[data-members-count]', info).textContent = `Участники · ${d.members.length}${d.online ? ` · ${d.online} в сети` : ''}`;
      const linkIn = $('[data-link-input]', info);
      if (linkIn) linkIn.value = d.chat.link ? new URL(d.chat.link, location.origin).href : '';
      const box = $('[data-members]', info);
      const row = (m, invited) => {
        const el = document.createElement('div'); el.className = `ms-mem${invited ? ' invited' : ''}`;
        const a = document.createElement('a'); a.className = 'fr-ava'; a.href = `/u/${encodeURIComponent(m.username)}`; a.innerHTML = m.avatar;
        if (m.online) { const dot = document.createElement('span'); dot.className = 'online-dot'; a.append(dot); }
        const g = document.createElement('span'); g.className = 'grow';
        const nm = document.createElement('b'); nm.className = 'small truncate'; nm.style.display = 'block'; nm.textContent = m.me ? `${m.name} (вы)` : m.name;
        const sub = document.createElement('span'); sub.className = 'xs dim';
        sub.textContent = invited ? `@${m.username} · приглашён(а)` : `@${m.username}${ROLE[m.role] ? ` · ${ROLE[m.role]}` : ''}`;
        g.append(nm, sub);
        el.append(a, g);
        if (!m.me) {
          const acts = [];
          if (d.isOwner && !invited) {
            if (m.role === 'member') acts.push(['role:admin', 'Сделать админом']);
            if (m.role === 'admin') acts.push(['role:member', 'Снять админа']);
            acts.push(['role:owner', 'Передать владение']);
          }
          if (d.canManage && (invited || (d.isOwner ? m.role !== 'owner' : m.role === 'member'))) acts.push(['remove', invited ? 'Отозвать приглашение' : 'Исключить']);
          if (acts.length) {
            const det = document.createElement('details'); det.className = 'menu';
            const sum = document.createElement('summary'); sum.className = 'btn-icon'; sum.setAttribute('aria-label', 'Действия'); sum.textContent = '⋯';
            const pop = document.createElement('div'); pop.className = 'menu-pop card';
            acts.forEach(([act, label]) => {
              const b = document.createElement('button'); b.type = 'button'; b.dataset.memAct = act; b.dataset.user = m.username; b.textContent = label;
              if (act === 'remove') b.className = 'danger';
              pop.append(b);
            });
            det.append(sum, pop); el.append(det);
          }
        }
        return el;
      };
      box.replaceChildren(...d.members.map((m) => row(m, false)), ...d.invited.map((m) => row(m, true)));
    } catch (err) { toast(err.message, 'error'); }
  }
  info?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-mem-act]');
    if (!b) return;
    const [act, role] = b.dataset.memAct.split(':');
    const user = b.dataset.user;
    if (act === 'remove' && !confirm(`Исключить @${user} из беседы?`)) return;
    if (role === 'owner' && !confirm(`Передать владение беседой @${user}? Вы станете администратором.`)) return;
    try {
      if (act === 'remove') await call(`/me/chats/${chatId}/members/${encodeURIComponent(user)}/remove`);
      else await call(`/me/chats/${chatId}/members/${encodeURIComponent(user)}/role`, { body: { role } });
      if (role === 'owner') return location.reload();
      loadInfo();
    } catch (err) { toast(err.message, 'error'); }
  });
  // Ссылка-приглашение
  $('[data-link-make]', info ?? document)?.addEventListener('click', async () => {
    const had = Boolean($('[data-link-input]', info).value);
    if (had && !confirm('Создать новую ссылку? Старая перестанет работать.')) return;
    try { const d = await call(`/me/chats/${chatId}/link`, { body: { reset: had } }); $('[data-link-input]', info).value = new URL(d.link, location.origin).href; toast('Ссылка готова — её можно отправить кому угодно'); } catch (err) { toast(err.message, 'error'); }
  });
  $('[data-link-revoke]', info ?? document)?.addEventListener('click', async () => {
    try { await call(`/me/chats/${chatId}/link/revoke`); $('[data-link-input]', info).value = ''; toast('Ссылка отключена'); } catch (err) { toast(err.message, 'error'); }
  });
  $('[data-link-copy]', info ?? document)?.addEventListener('click', async () => {
    const v = $('[data-link-input]', info).value;
    if (!v) return toast('Сначала создайте ссылку', 'error');
    try { await navigator.clipboard.writeText(v); toast('Ссылка скопирована'); } catch { toast('Не удалось скопировать', 'error'); }
  });
  // Название и описание
  const ren = $('[data-rename]', info ?? document);
  if (ren && !ren.classList.contains('ro')) {
    const save = $('[data-rename-save]', ren);
    const orig = () => [ren.title.defaultValue, ren.about.defaultValue];
    ren.addEventListener('input', () => { const [t, a] = orig(); save.classList.toggle('hidden', ren.title.value === t && ren.about.value === a); });
    ren.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const d = await call(`/me/chats/${chatId}/update`, { body: { title: ren.title.value, about: ren.about.value } });
        ren.title.defaultValue = d.title; ren.about.defaultValue = d.about; save.classList.add('hidden');
        $$('[data-chat-title]').forEach((x) => { x.textContent = d.title; });
        toast('Сохранено');
      } catch (err) { toast(err.message, 'error'); }
    });
  }
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && info && !info.classList.contains('hidden') && !document.querySelector('dialog[open]')) toggleInfo(false); });
})();
