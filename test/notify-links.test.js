import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, registerUser } from './helpers.js';
import { notifLink } from '../src/lib/view.js';

// DEV-26: уведомление ведёт туда, откуда оно пришло; DEV-28: счётчики и уведомления команде.
test('уведомления: ссылки, только свои пути, счётчики для команды', async () => {
  assert.equal(notifLink({ kind: 'ticket', text: 'DEV-12 «x»: новый' }), '/admin/tickets/12');
  assert.equal(notifLink({ kind: 'abm', text: 'Покупка ABM: зачислено 1 ABM по заказу №4' }), '/buy/order/4');
  assert.equal(notifLink({ kind: 'like', post_id: 9 }), '/forum/p/9');
  assert.equal(notifLink({ kind: 'friend', text: '@bob принял(а) вашу заявку', actor: 'bob' }), '/messenger/@bob');
  assert.equal(notifLink({ kind: 'support', link: '/me/support/3', text: '' }), '/me/support/3');

  const t = await startApp();
  try {
    const { ctx } = t;
    const a = t.agent(); await registerUser(a, 'staffer');
    const b = t.agent(); await registerUser(b, 'plain');
    ctx.db.run("UPDATE users SET role = 'admin' WHERE username = 'staffer'");
    const admin = ctx.users.byName('staffer');
    // чужие и внешние ссылки не сохраняются
    ctx.notifications.push(admin.id, { kind: 'system', text: 'x', link: 'https://evil.example/' });
    ctx.notifications.push(admin.id, { kind: 'system', text: 'y', link: '//evil.example' });
    assert.equal(ctx.db.get("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND link IS NOT NULL", admin.id).c, 0);

    // жалоба на участника → уведомление и счётчик у админа
    ctx.userReports.create(ctx.users.byName('plain'), admin, { category: ctx.db.get("SELECT 1") && (await import('../src/services/userReports.js')).REPORT_CATEGORIES[0].key, reason: 'тест' });
    const n = ctx.db.get("SELECT * FROM notifications WHERE user_id = ? AND kind = 'report'", admin.id);
    assert.ok(n, 'админ получил уведомление о жалобе');
    assert.equal(n.link, '/admin/reports?kind=users');
    const page = (await a.get('/me/notifications')).text;
    assert.match(page, /href="\/admin\/reports\?kind=users"/);
    const adm = (await a.get('/admin')).text;
    assert.match(adm, /class="staff-dot"[^>]*>1</);
    assert.match(adm, /Жалобы<span class="badge badge-danger"/);
    // обычный участник счётчиков не видит
    assert.doesNotMatch((await b.get('/me')).text, /staff-dot/);
  } finally {
    await t.close();
  }
});
