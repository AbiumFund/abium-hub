import { Router } from 'express';
import QRCode from 'qrcode';
import { requireUser } from '../middleware/auth.js';
import { HttpError, parseAbm, notFound } from '../lib/util.js';
import { intParam } from './helpers.js';
import { ASSETS, ORDER_STATUS, formatUsd, formatCoin, paymentUri } from '../services/exchange.js';

/** Покупка ABM: /buy — витрина и форма, /buy/order/:id — счёт и проверка оплаты. */
export function exchangeRoutes(ctx) {
  const { exchange } = ctx;
  const r = Router();
  const helpers = { ASSETS, ORDER_STATUS, formatUsd, formatCoin };

  // Ошибки формы — сообщением на той же странице, без отдельной страницы ошибки
  const back = (res, url, fn) => fn().catch((e) => {
    if ((e.status ?? 500) >= 500 && e.status !== 503) throw e;
    if (res.req.get('accept')?.includes('application/json')) return res.status(e.status ?? 400).json({ error: e.message });
    res.flash('error', e.message);
    res.redirect(url);
  });

  r.get('/', async (req, res) => {
    const info = await exchange.info();
    res.page('buy', { title: 'Купить ABM', info, orders: req.user ? exchange.myOrders(req.user.id, 10) : [], ...helpers });
  });

  r.post('/', requireUser, ctx.limits.write, (req, res) => back(res, '/buy', async () => {
    if (req.body.agree !== 'on') throw new HttpError(400, 'Подтвердите, что прочитали условия покупки');
    const abm = parseAbm(req.body.abm);
    if (abm == null) throw new HttpError(400, 'Неверное количество ABM');
    const o = await exchange.createOrder(req.user, { asset: String(req.body.asset ?? ''), abm });
    res.redirect(`/buy/order/${o.id}`);
  }));

  const own = (req) => {
    const o = exchange.order(intParam(req.params.id));
    if (!o || o.user_id !== req.user.id) throw notFound('Заказ не найден');
    return o;
  };

  r.get('/order/:id', requireUser, async (req, res) => {
    const o = own(req);
    const uri = paymentUri(o);
    const qr = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b1220', light: '#ffffff' } });
    res.page('buy-order', { title: `Заказ №${o.id}`, o, qr, uri, ...helpers });
  });

  r.post('/order/:id/tx', requireUser, ctx.limits.write, (req, res) => back(res, `/buy/order/${intParam(req.params.id)}`, async () => {
    const o = await exchange.submitTx(req.user, intParam(req.params.id), req.body.txid);
    if (req.get('accept')?.includes('application/json')) return res.json({ ok: true, status: o.status });
    res.flash('ok', o.status === 'paid' ? `Оплата подтверждена — на баланс зачислено ABM` : 'Транзакция найдена. Ждём подтверждений сети — страница обновится сама');
    res.redirect(`/buy/order/${o.id}`);
  }));

  // Статус заказа для автообновления страницы счёта
  r.get('/order/:id/status', requireUser, (req, res) => {
    const o = own(req);
    res.json({ status: o.status, label: ORDER_STATUS[o.status] });
  });

  return r;
}
