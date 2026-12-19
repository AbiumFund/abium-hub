// Обозреватель сети Abium: живое обновление блоков и транзакций, добавление сети в кошелёк.
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const abm = (wei) => (Number(BigInt(wei) / 10n ** 12n) / 1e6).toLocaleString((document.documentElement.lang === 'en' ? 'en-GB' : 'ru-RU'), { maximumFractionDigits: 4 });
  const short = (a, L) => (a ? (L[a] ? esc(L[a]) : `${a.slice(0, 8)}…${a.slice(-4)}`) : 'контракт');
  const ago = (ts) => { const s = Math.max(0, Math.round(Date.now() / 1000 - ts)); return s < 60 ? `${s} с назад` : `${Math.round(s / 60)} мин назад`; };
  const set = (k, v) => { const el = document.querySelector(`[data-k="${k}"]`); if (el) el.textContent = v; };
  let lastHeight = -1;
  async function tick() {
    try {
      const r = await fetch('/api/network/live', { cache: 'no-store' });
      if (!r.ok) throw new Error();
      const { status: s, blocks, txs, vault, labels: L } = await r.json();
      $('[data-net-live]')?.classList.remove('off');
      set('height', `#${s.height.toLocaleString((document.documentElement.lang === 'en' ? 'en-GB' : 'ru-RU'))}`);
      set('blocktime', s.avgBlockTime ? `блок каждые ~${s.avgBlockTime.toFixed(1)} с` : '');
      set('txs', s.totalTxs.toLocaleString((document.documentElement.lang === 'en' ? 'en-GB' : 'ru-RU')));
      set('txs24', `за сутки: ${s.txs24h} · TPS ${s.tps.toFixed(2)}`);
      set('fee', `${(Number(s.baseFee) / 1e9).toFixed(3)} gwei`);
      set('burnt', `сожжено: ${abm(s.burnt)} ABM`);
      set('accounts', `${s.accounts} / ${s.contracts}`);
      set('pending', `в мемпуле: ${s.pending}`);
      set('validator', s.validator); set('client', s.client); set('vault', `${abm(vault)} ABM`);
      const fresh = s.height > lastHeight && lastHeight >= 0;
      $('[data-net-blocks]').innerHTML = blocks.map((b, i) => `<a class="net-row${fresh && i === 0 ? ' new' : ''}" href="/network/block/${b.number}"><span class="net-blk">#${b.number}</span><span class="xs dim">${ago(b.timestamp)}</span><span class="xs">${b.tx_count} тр.</span><b class="xs">${(Number(b.gas_used) / 1e6).toFixed(2)} M газа</b></a>`).join('');
      $('[data-net-txs]').innerHTML = txs.length ? txs.map((t) => `<a class="net-row" href="/network/tx/${t.hash}"><span class="mono xs">${t.hash.slice(0, 12)}…</span><span class="xs">${short(t.from_addr, L)} → ${short(t.to_addr || t.contract_addr, L)}</span><b class="xs">${abm(t.value)} ABM</b></a>`).join('') : '<p class="card-pad dim small">Транзакций пока нет.</p>';
      lastHeight = s.height;
    } catch { $('[data-net-live]')?.classList.add('off'); }
  }
  if ($('[data-net-blocks]')) { tick(); setInterval(tick, 2000); }
})();
