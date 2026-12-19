// Покупка ABM: живой расчёт суммы в выбранной монете и автообновление статуса счёта.
(() => {
  const form = document.querySelector('[data-buy]');
  if (form) {
    const est = JSON.parse(form.dataset.buy);
    const input = form.querySelector('[data-buy-abm]');
    const usdOut = form.querySelector('[data-buy-usd]');
    const hint = form.querySelector('[data-buy-hint]');
    const submit = form.querySelector('button:not([type="button"])');
    const UNIT = 1e8;
    // Допускаем только обычное число: цифры и до 8 знаков после запятой (без «1e9», минусов и мусора).
    const RE = /^\d{1,11}([.,]\d{0,8})?$/;
    const parse = (s) => {
      const t = String(s).replace(/\s/g, '');
      if (!RE.test(t)) return NaN;
      const n = Number(t.replace(',', '.'));
      return Number.isFinite(n) ? n : NaN;
    };
    const fmt = (n, d) => n.toLocaleString((document.documentElement.lang === 'en' ? 'en-GB' : 'ru-RU'), { maximumFractionDigits: d, minimumFractionDigits: 0 });
    // Границы в ABM из лимитов в долларах (цена и лимиты — в микродолларах).
    const minAbm = est.price > 0 ? est.minUsd / est.price : 0;
    const maxAbm = Math.min(est.price > 0 && est.maxUsd > 0 ? est.maxUsd / est.price : Infinity, est.available > 0 ? est.available / UNIT : Infinity);
    const check = (raw, abm) => {
      if (!raw.trim()) return '';
      if (Number.isNaN(abm)) return 'Введите число, например 100 или 12,5 (до 8 знаков после запятой)';
      if (abm <= 0) return 'Количество должно быть больше нуля';
      if (abm < minAbm) return `Минимум — ${fmt(Math.ceil(minAbm * 100) / 100, 2)} ABM`;
      if (abm > maxAbm) return `Максимум за один заказ — ${fmt(Math.floor(maxAbm * 100) / 100, 2)} ABM`;
      return '';
    };
    const update = () => {
      // Убираем недопустимые символы прямо при вводе
      const cleaned = input.value.replace(/[^\d.,\s]/g, '');
      if (cleaned !== input.value) input.value = cleaned;
      const value = parse(input.value);
      const err = check(input.value, value);
      input.setCustomValidity(err);
      input.classList.toggle('is-invalid', Boolean(err));
      if (hint) { hint.textContent = err; hint.classList.toggle('error', Boolean(err)); }
      if (submit) submit.disabled = Boolean(err) || submit.dataset.locked === '1';
      const abm = err || Number.isNaN(value) ? 0 : value;
      const usd = abm * est.price / 1e6;
      usdOut.textContent = fmt(usd, 2);
      for (const el of form.querySelectorAll('[data-buy-coin]')) {
        const k = el.dataset.buyCoin;
        if (!est.rates[k]) continue;
        el.textContent = abm ? `≈ ${fmt(usd / (est.rates[k] / 1e6), Math.min(est.decimals[k], 8))}` : `${fmt(est.rates[k] / 1e6, 2)} $`;
      }
    };
    if (submit && submit.disabled) submit.dataset.locked = '1';
    input.addEventListener('input', update);
    update();
  }

  // Оплата через кошелёк в браузере (MetaMask, Rabby и др.): адрес и точная сумма подставляются сами.
  const payBtn = document.querySelector('[data-pay-wallet]');
  if (payBtn) {
    const msg = document.querySelector('[data-pay-wallet-msg]');
    const show = (text, bad) => { msg.textContent = text; msg.classList.toggle('danger', Boolean(bad)); };
    payBtn.addEventListener('click', async () => {
      const p = JSON.parse(payBtn.dataset.payWallet);
      const eth = window.ethereum;
      if (!eth) {
        if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) { location.href = `https://metamask.app.link/dapp/${location.host}${location.pathname}`; return; }
        return show('Кошелёк в браузере не найден. Установите MetaMask или воспользуйтесь кнопкой «Открыть в приложении кошелька» / QR-кодом.', true);
      }
      payBtn.disabled = true;
      try {
        const [from] = await eth.request({ method: 'eth_requestAccounts' });
        const chain = `0x${p.chainId.toString(16)}`;
        if ((await eth.request({ method: 'eth_chainId' })) !== chain) {
          show('Переключаем кошелёк на сеть Ethereum…');
          await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: chain }] });
        }
        const hex = (v) => `0x${BigInt(v).toString(16)}`;
        const tx = p.token
          // ERC-20 transfer(address,uint256)
          ? { from, to: p.token, value: '0x0', data: `0xa9059cbb${p.to.slice(2).toLowerCase().padStart(64, '0')}${BigInt(p.amount).toString(16).padStart(64, '0')}` }
          : { from, to: p.to, value: hex(p.amount) };
        show('Подтвердите перевод в кошельке…');
        const hash = await eth.request({ method: 'eth_sendTransaction', params: [tx] });
        show('Перевод отправлен. Проверяем оплату — страница обновится сама.');
        const csrf = document.querySelector('meta[name="csrf-token"]')?.content ?? '';
        const id = document.querySelector('[data-order-status]')?.dataset.orderStatus;
        // Сразу привязываем хеш к заказу; если сеть ещё не видит транзакцию — сайт найдёт её сам по сумме.
        for (let i = 0; i < 8; i++) {
          await new Promise((res) => setTimeout(res, 8_000));
          const r = await fetch(`/buy/order/${id}/tx`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-csrf-token': csrf, accept: 'application/json' }, body: new URLSearchParams({ txid: hash, _csrf: csrf }) });
          if (r.ok) break;
          const j = await r.json().catch(() => ({}));
          // Пока сеть не видит транзакцию — ждём; остальные ошибки показываем
          if (r.status !== 404 && r.status !== 503) { show(j.error || 'Не удалось проверить оплату', true); return; }
        }
        location.reload();
      } catch (e) {
        show(e?.code === 4001 ? 'Вы отменили перевод в кошельке' : (e?.message || 'Кошелёк вернул ошибку'), true);
      } finally { payBtn.disabled = false; }
    });
  }

  // Страница счёта: пока ждём подтверждений, раз в 20 секунд спрашиваем статус и перезагружаемся при смене
  const st = document.querySelector('[data-order-status]');
  if (st && ['confirming', 'review', 'awaiting'].includes(st.dataset.status)) {
    const every = st.dataset.status === 'awaiting' ? 60_000 : 20_000;
    setInterval(async () => {
      try {
        const r = await fetch(`/buy/order/${st.dataset.orderStatus}/status`, { headers: { accept: 'application/json' } });
        const j = await r.json();
        if (j.status && j.status !== st.dataset.status) location.reload();
      } catch { /* сеть недоступна — попробуем позже */ }
    }, every);
  }
})();
