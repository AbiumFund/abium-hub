// Админ-панель: тикеты разработки и отчётность по ним.
import express, { Router } from 'express';
import { HttpError, clientIp, paginate } from '../lib/util.js';
import { intParam, wantsJson } from './helpers.js';
import {
  TICKET_TYPES, TICKET_PRIORITIES, TICKET_STATUSES, TICKET_AREAS, TYPE, PRIORITY, STATUS, AREA,
  canTickets, canManageTickets, allowedStatuses,
} from '../services/tickets.js';

export function ticketRoutes(ctx) {
  const { tickets, limits } = ctx;
  const r = Router();
  r.use((req, res, next) => {
    if (!canTickets(req.user)) throw new HttpError(403, 'Тикеты доступны разработчикам, главным разработчикам и администраторам');
    res.locals.T = { TICKET_TYPES, TICKET_PRIORITIES, TICKET_STATUSES, TICKET_AREAS, TYPE, PRIORITY, STATUS, AREA };
    res.locals.canManage = canManageTickets(req.user);
    next();
  });
  const ip = (req) => ({ ip: clientIp(req) });
  const back = (req, res, id, msg, type = 'ok') => {
    if (wantsJson(req)) return res.json({ ok: true, message: msg });
    res.flash(type, msg);
    res.redirect(`/admin/tickets/${id}`);
  };
  /** Действие над тикетом: ошибки проверки (4xx) из формы показываем уведомлением на странице тикета, а не страницей ошибки. */
  const action = (fn) => async (req, res) => {
    const id = intParam(req.params.id);
    try {
      await fn(req, res, id);
    } catch (e) {
      if (!(e instanceof HttpError) || e.status >= 500 || wantsJson(req) || !id) throw e;
      res.flash('error', e.message);
      res.redirect(`/admin/tickets/${id}`);
    }
  };
  const FILTERS = ['status', 'priority', 'type', 'area', 'assignee', 'author', 'q', 'sort', 'overdue'];
  const readFilters = (q) => {
    const f = Object.fromEntries(FILTERS.filter((k) => q[k]).map((k) => [k, String(q[k]).slice(0, 80)]));
    if (!q.status && !q.q && !q.overdue && q.all === undefined) f.status = 'open';
    // Во вкладке «Новые» сверху — самые свежие, а не по приоритету (DEV-38)
    if (f.status === 'new' && !f.sort) f.sort = 'created';
    return f;
  };

  r.get('/', (req, res) => {
    const f = readFilters(req.query);
    const per = 30;
    const page = Math.max(1, intParam(req.query.page) || 1);
    const { total, rows } = tickets.list(req.user, f, { limit: per, offset: (page - 1) * per });
    const qs = new URLSearchParams(Object.entries(f)).toString();
    res.page('admin/tickets', {
      title: 'Тикеты разработки', path: '/admin/tickets', rows, total, f, qs,
      pg: paginate(total, page, per), summary: tickets.summary(req.user), team: tickets.team(),
    });
  });

  r.get('/export.csv', (req, res) => {
    const f = readFilters(req.query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="abium-tickets-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(tickets.csv(req.user, f));
  });

  r.get('/reports', (req, res) => {
    const days = [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    res.page('admin/ticket-reports', { title: 'Отчёты по разработке', path: '/admin/tickets/reports', rep: tickets.report({ days }), days });
  });

  r.get('/new', (req, res) => {
    res.page('admin/ticket-new', { title: 'Новый тикет', path: '/admin/tickets', team: tickets.team(), form: { type: req.query.type || 'bug', priority: 'normal', area: 'other' } });
  });

  r.post('/new', limits.write, (req, res) => {
    try {
      const t = tickets.create(req.user, req.body, ip(req));
      if (wantsJson(req)) return res.json({ ok: true, id: t.id, url: `/admin/tickets/${t.id}` });
      res.flash('ok', `Тикет ${t.code} создан`);
      res.redirect(`/admin/tickets/${t.id}`);
    } catch (e) {
      if (!(e instanceof HttpError) || wantsJson(req)) throw e;
      res.status(e.status).page('admin/ticket-new', { title: 'Новый тикет', path: '/admin/tickets', team: tickets.team(), form: req.body, error: e.message });
    }
  });

  r.get('/media/:file', (req, res) => {
    const p = tickets.filePath(req.params.file);
    if (!p) throw new HttpError(404, 'Файл не найден');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(p, (err) => { if (err && !res.headersSent) res.status(404).end(); });
  });

  r.get('/:id', (req, res) => {
    const t = tickets.load(req.user, intParam(req.params.id));
    const { items, names } = tickets.thread(t.id);
    res.page('admin/ticket', {
      title: `${t.code} · ${t.title}`, path: '/admin/tickets', t, items, names,
      files: tickets.attachments(t.id), team: tickets.team(),
      statuses: allowedStatuses(req.user, t),
      canEdit: canManageTickets(req.user) || (t.author_id === req.user.id && t.status === 'new'),
    });
  });

  r.post('/:id/comment', limits.write, action((req, res, id) => {
    tickets.comment(req.user, id, req.body.body);
    back(req, res, id, 'Комментарий добавлен');
  }));

  r.post('/:id/status', limits.write, action((req, res, id) => {
    const t = tickets.setStatus(req.user, id, String(req.body.status || ''), { resolution: req.body.resolution }, ip(req));
    back(req, res, id, `Статус: ${STATUS[t.status].label}`);
  }));

  r.post('/:id/assign', limits.write, action((req, res, id) => {
    const to = req.body.assignee === 'me' ? req.user.id : intParam(req.body.assignee) || null;
    const t = tickets.assign(req.user, id, to, ip(req));
    back(req, res, id, t.assignee ? `Исполнитель: @${t.assignee}` : 'Исполнитель снят');
  }));

  r.post('/:id/edit', limits.write, action((req, res, id) => {
    tickets.update(req.user, id, req.body, ip(req));
    back(req, res, id, 'Тикет обновлён');
  }));

  r.post('/:id/attach', limits.write, express.raw({ type: ['image/*'], limit: '10mb' }), async (req, res) => {
    const id = intParam(req.params.id);
    const file = await tickets.attach(req.user, id, req.body);
    res.json({ ok: true, url: `/admin/tickets/media/${file}` });
  });

  r.post('/:id/attachments/:aid/replace', limits.write, express.raw({ type: ['image/*'], limit: '10mb' }), async (req, res) => {
    const file = await tickets.replaceAttachment(req.user, intParam(req.params.id), intParam(req.params.aid), req.body, ip(req));
    res.json({ ok: true, url: `/admin/tickets/media/${file}` });
  });

  r.post('/:id/attachments/:aid/delete', limits.write, action((req, res, id) => {
    tickets.removeAttachment(req.user, id, intParam(req.params.aid), ip(req));
    back(req, res, id, 'Вложение удалено');
  }));

  return r;
}
