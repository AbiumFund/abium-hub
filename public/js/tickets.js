// Тикеты: загрузка скриншотов (выбор файла или вставка из буфера).
(() => {
  // Итог обязателен при «Решён» и «Отклонён» — подсказываем сразу, без отправки формы.
  const form = document.querySelector('[data-tk-status]');
  if (form) {
    const sel = form.querySelector('select[name="status"]');
    const note = form.querySelector('[data-tk-note]');
    const hint = form.querySelector('[data-tk-note-hint]');
    const need = (note?.dataset.requiredFor || '').split(',').filter(Boolean);
    const sync = () => {
      const req = need.includes(sel.value);
      note.required = req;
      note.placeholder = req ? (sel.value === 'rejected' ? 'Почему тикет отклонён (обязательно)' : 'Что сделано (обязательно)') : 'Комментарий к смене статуса (необязательно)';
      hint?.classList.toggle('hidden', !req || note.value.trim().length >= 3);
    };
    sel?.addEventListener('change', sync);
    note?.addEventListener('input', sync);
    form.addEventListener('submit', (e) => {
      if (need.includes(sel.value) && note.value.trim().length < 3) { e.preventDefault(); hint?.classList.remove('hidden'); note.focus(); }
    });
    if (sel && note) sync();
  }
})();

(() => {
  const input = document.querySelector('[data-tk-attach]');
  if (!input) return;
  const id = input.dataset.tkAttach;
  const csrf = () => document.querySelector('meta[name="csrf-token"]')?.content ?? '';
  const say = (text, ok) => {
    const el = document.createElement('div');
    el.className = `alert alert-${ok ? 'ok' : 'error'} toast`;
    el.textContent = text;
    (document.getElementById('toasts') ?? document.body).append(el);
    setTimeout(() => el.replaceWith(), 5000);
  };
  async function upload(file) {
    if (!file || !file.type.startsWith('image/')) return say('Можно приложить только изображение', false);
    if (file.size > 10 * 1024 * 1024) return say('Файл больше 10 МБ', false);
    say('Загружаю…', true);
    try {
      const res = await fetch(`/admin/tickets/${id}/attach`, { method: 'POST', body: file, headers: { 'Content-Type': file.type, Accept: 'application/json', 'X-CSRF-Token': csrf() } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Не удалось загрузить');
      location.reload();
    } catch (e) { say(e.message, false); }
  }
  input.addEventListener('change', () => upload(input.files[0]));
  // Замена уже приложенного фото
  for (const r of document.querySelectorAll('[data-tk-replace]')) {
    r.addEventListener('change', async () => {
      const file = r.files[0];
      if (!file || !file.type.startsWith('image/')) return say('Можно приложить только изображение', false);
      if (file.size > 10 * 1024 * 1024) return say('Файл больше 10 МБ', false);
      const [tid, aid] = r.dataset.tkReplace.split('/');
      say('Загружаю…', true);
      try {
        const res = await fetch(`/admin/tickets/${tid}/attachments/${aid}/replace`, { method: 'POST', body: file, headers: { 'Content-Type': file.type, Accept: 'application/json', 'X-CSRF-Token': csrf() } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Не удалось заменить фото');
        location.reload();
      } catch (e) { say(e.message, false); }
    });
  }
  document.addEventListener('paste', (e) => {
    if (e.target.closest('textarea, input')) return;
    const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
    if (item) { e.preventDefault(); upload(item.getAsFile()); }
  });
})();

// Новый тикет: скриншоты выбираются ещё до отправки (DEV-40) — показываем превью,
// создаём тикет, затем по очереди загружаем фото и открываем готовый тикет.
(() => {
  const form = document.querySelector('[data-tk-new]');
  if (!form) return;
  const MAX = 10, MB = 10;
  const box = form.querySelector('[data-tk-new-shots]');
  const input = form.querySelector('[data-tk-new-input]');
  const status = form.querySelector('[data-tk-new-status]');
  const addBtn = box.querySelector('.tk-shot-add');
  const csrf = () => document.querySelector('meta[name="csrf-token"]')?.content ?? form.querySelector('[name="_csrf"]')?.value ?? '';
  const files = [];
  const say = (t, err) => { status.textContent = t; status.classList.toggle('err', Boolean(err)); };
  const readUrl = (f) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(f); });
  async function add(list) {
    for (const f of list) {
      if (files.length >= MAX) { say(`Можно приложить не больше ${MAX} скриншотов`, true); break; }
      if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(f.type)) { say('Можно приложить только изображение', true); continue; }
      if (f.size > MB * 1024 * 1024) { say(`Файл больше ${MB} МБ`, true); continue; }
      const item = { file: f };
      files.push(item);
      const fig = document.createElement('figure');
      fig.className = 'tk-shot';
      const img = document.createElement('img');
      img.alt = '';
      img.src = await readUrl(f);
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'tk-shot-del'; del.setAttribute('aria-label', 'Убрать скриншот'); del.textContent = '×';
      del.addEventListener('click', () => { files.splice(files.indexOf(item), 1); fig.remove(); sync(); });
      fig.append(img, del);
      box.insertBefore(fig, addBtn);
    }
    sync();
  }
  const sync = () => {
    addBtn.classList.toggle('hidden', files.length >= MAX);
    if (!status.classList.contains('err') || !files.length) say(files.length ? `Скриншотов: ${files.length}. Загрузятся сразу после создания тикета.` : 'Фото загрузятся сразу после создания тикета.');
  };
  input.addEventListener('change', () => { add([...input.files]); input.value = ''; });
  form.addEventListener('paste', (e) => {
    const imgs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (imgs.length) { e.preventDefault(); add(imgs); }
  });
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drag'); });
  box.addEventListener('dragleave', () => box.classList.remove('drag'));
  box.addEventListener('drop', (e) => { e.preventDefault(); box.classList.remove('drag'); add([...e.dataTransfer.files]); });

  let busy = false;
  form.addEventListener('submit', async (e) => {
    if (!files.length) return; // без фото — обычная отправка формы
    e.preventDefault();
    if (busy) return;
    busy = true;
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true; btn.classList.add('loading');
    try {
      const res = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)), headers: { Accept: 'application/json', 'X-CSRF-Token': csrf() } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.id) throw new Error(data.error || 'Не удалось создать тикет');
      let failed = 0;
      for (let i = 0; i < files.length; i++) {
        say(`Тикет создан. Загружаю скриншоты: ${i + 1} из ${files.length}…`);
        const f = files[i].file;
        const up = await fetch(`/admin/tickets/${data.id}/attach`, { method: 'POST', body: f, headers: { 'Content-Type': f.type, Accept: 'application/json', 'X-CSRF-Token': csrf() } }).catch(() => null);
        if (!up?.ok) failed++;
      }
      if (failed) alert(`Тикет создан, но ${failed} из ${files.length} скриншотов не загрузились — приложите их на странице тикета.`);
      location.href = data.url;
    } catch (err) {
      say(err.message, true);
      btn.disabled = false; btn.classList.remove('loading');
      busy = false;
    }
  });
})();
