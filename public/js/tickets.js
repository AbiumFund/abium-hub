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
