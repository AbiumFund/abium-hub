// «Добавить сеть и ABM в MetaMask»: одна кнопка добавляет сеть Abium (с иконкой бегемотика) и переключает на неё кошелёк.
// В кошельке остаётся одна монета — родная ABM сети (DEV-6, DEV-18). Токен WABM (обёрнутый ABM, ERC-20) живёт в блокчейне
// для смарт-контрактов, но в кошелёк больше не добавляется, чтобы не было двух «ABM».
(() => {
  const say = (text, type = 'ok') => {
    const el = Object.assign(document.createElement('div'), { className: `alert alert-${type === 'ok' ? 'ok' : 'error'} toast`, role: 'status', textContent: text });
    (document.getElementById('toasts') || document.body).append(el);
    setTimeout(() => el.remove(), 7000);
  };
  const humanError = (e) => {
    if (e?.code === 4001) return 'Вы отменили запрос в кошельке';
    if (/https/i.test(e?.message || '')) return 'Кошелёк принимает только защищённый адрес сети (https). Он заработает после подключения домена с HTTPS.';
    return e?.message || 'Кошелёк вернул ошибку';
  };

  // Добавить сеть Abium в кошелёк и переключиться на неё. Используется и на странице привязки по QR.
  async function addNetwork(cfg) {
    const eth = window.ethereum;
    const chainId = `0x${Number(cfg.chainId).toString(16)}`;
    await eth.request({ method: 'eth_requestAccounts' });
    try {
      await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
    } catch (e) {
      if (e?.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [{ chainId, chainName: 'Abium Network', nativeCurrency: { name: 'Abium', symbol: 'ABM', decimals: 18 }, rpcUrls: [cfg.rpcUrl], blockExplorerUrls: [cfg.explorer], iconUrls: [cfg.icon] }],
      });
    }
  }
  window.abiumAddNetwork = addNetwork;

  document.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-add-abium]');
    if (!btn) return;
    const cfg = JSON.parse(btn.dataset.addAbium);
    const eth = window.ethereum;
    if (!eth) {
      // На телефоне MetaMask — отдельное приложение: Safari/Chrome его не видят.
      // Открываем эту же страницу во встроенном браузере MetaMask (там кнопка сработает).
      if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) {
        if (location.protocol !== 'https:') {
          say('Откройте сайт во вкладке «Браузер» приложения MetaMask. Автоматический переход заработает после подключения HTTPS.', 'error');
          return;
        }
        say('Открываем сайт в приложении MetaMask…');
        location.href = `https://metamask.app.link/dapp/${location.host}${location.pathname}${location.search}`;
        return;
      }
      say('Установите расширение MetaMask (metamask.io) и обновите страницу', 'error');
      return;
    }
    btn.disabled = true;
    try {
      await addNetwork(cfg);
      say('Готово: сеть Abium добавлена — монета ABM уже в кошельке');
      // Вошедший участник без привязанного кошелька — сразу привязываем этот адрес к профилю (подпись, без газа).
      if (cfg.link && window.abiumLinkWallet) {
        try {
          const address = await window.abiumLinkWallet(cfg.chainId);
          say(`Кошелёк ${address.slice(0, 6)}…${address.slice(-4)} привязан к вашему профилю`);
          setTimeout(() => location.reload(), 1500);
        } catch (e) {
          say(`Сеть добавлена, но кошелёк не привязан к профилю: ${humanError(e)}. Привязать можно в разделе «Кошелёк».`, 'error');
        }
      }
    } catch (e) {
      say(humanError(e), 'error');
    } finally { btn.disabled = false; }
  });
})();
