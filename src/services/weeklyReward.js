// ABM Reward — еженедельная раздача ABM случайным участникам.
// Каждый понедельник в 12:00 по Москве (09:00 UTC) выбираются случайные активные участники,
// каждому — случайная сумма в пределах [min, max], всё вместе — не больше бюджета недели.
// Случайность — crypto.randomInt (криптостойкий генератор), выбор нельзя предсказать заранее.
// Повтор исключён: reward_draws.week UNIQUE + idem_key в журнале ABM на каждое начисление.
import crypto from 'node:crypto';
import { now } from '../db/index.js';
import { formatAbm } from '../lib/util.js';

const DAY = 86_400_000;
const STEP = 1_000_000; // суммы кратны 0,01 ABM
const DRAW_UTC_HOUR = 9; // 12:00 МСК

/** Момент последней (уже наступившей) раздачи: ближайший прошедший понедельник 09:00 UTC. */
export function lastDrawMoment(t = Date.now()) {
  const d = new Date(t);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  const m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - sinceMonday, DRAW_UTC_HOUR);
  return m <= t ? m : m - 7 * DAY;
}
export const nextDrawMoment = (t = Date.now()) => lastDrawMoment(t) + 7 * DAY;
const weekKey = (moment) => new Date(moment).toISOString().slice(0, 10);

export function createWeeklyReward({ db, ledger, settings, notifications, audit, logger = console }) {
  // Устаревшие настройки старых наград за активность больше не используются.
  db.run("DELETE FROM settings WHERE key IN ('signup_bonus','reward_thread','reward_post','reward_like','daily_reward_cap')");
  // Первая раздача — в ближайший понедельник после включения, а не задним числом за текущую неделю.
  if (!db.get("SELECT 1 FROM settings WHERE key = 'weekly_reward_since'")) {
    db.run("INSERT INTO settings(key, value) VALUES ('weekly_reward_since', ?)", String(now()));
  }
  const since = () => Number(db.get("SELECT value FROM settings WHERE key = 'weekly_reward_since'").value);

  function eligible(t) {
    return db.all(`SELECT id FROM users
      WHERE status = 'active' AND is_system = 0 AND role = 'user'
        AND created_at <= ? AND last_seen_at >= ?`,
    t - settings.get('weekly_reward_min_age_days') * DAY, t - settings.get('weekly_reward_active_days') * DAY).map((r) => r.id);
  }

  function randomAmount(min, max) {
    const lo = Math.ceil(min / STEP), hi = Math.floor(max / STEP);
    return (hi > lo ? crypto.randomInt(lo, hi + 1) : lo) * STEP;
  }

  /** Проводит раздачу за неделю week. Возвращает итог или null, если она уже была. */
  function draw(week, t = now()) {
    const min = settings.get('weekly_reward_min'), max = Math.max(min, settings.get('weekly_reward_max'));
    let budget = settings.get('weekly_reward_budget');
    const pool = eligible(t);
    // Перемешивание Фишера — Йетса на криптостойком генераторе
    for (let i = pool.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const picks = [];
    for (const uid of pool.slice(0, settings.get('weekly_reward_winners'))) {
      const amount = Math.min(randomAmount(min, max), budget);
      if (amount < Math.max(min, STEP)) break;
      picks.push({ uid, amount }); budget -= amount;
    }
    const total = picks.reduce((s, p) => s + p.amount, 0);
    const out = db.tx(() => {
      if (db.get('SELECT 1 FROM reward_draws WHERE week = ?', week)) return null;
      const r = db.run('INSERT INTO reward_draws(week, eligible, winners, total, created_at) VALUES (?, ?, ?, ?, ?)', week, pool.length, picks.length, total, t);
      const drawId = Number(r.lastInsertRowid);
      for (const p of picks) {
        ledger.apply(p.uid, p.amount, 'weekly_reward', { ref: `draw:${week}`, idemKey: `weekly:${week}:${p.uid}` });
        db.run('INSERT INTO reward_winners(draw_id, user_id, amount) VALUES (?, ?, ?)', drawId, p.uid, p.amount);
      }
      return { drawId, week, eligible: pool.length, winners: picks.length, total };
    });
    if (!out) return null;
    for (const p of picks) notifications.push(p.uid, { kind: 'abm', actorId: null, text: `ABM Reward: вам выпало ${formatAbm(p.amount)} ABM в еженедельной раздаче!` });
    audit.log('reward.weekly_draw', { targetType: 'draw', targetId: out.drawId, meta: { week, eligible: out.eligible, winners: out.winners, total: formatAbm(total) } });
    logger.info?.(`[ABM Reward] неделя ${week}: ${out.winners} из ${out.eligible}, всего ${formatAbm(total)} ABM`);
    return out;
  }

  /** Вызывается по таймеру: проводит раздачу, если наступил понедельник и за эту неделю её ещё не было. */
  function tick(t = now()) {
    if (!settings.get('weekly_reward_enabled')) return null;
    const moment = lastDrawMoment(t);
    if (moment <= since()) return null;
    const week = weekKey(moment);
    if (db.get('SELECT 1 FROM reward_draws WHERE week = ?', week)) return null;
    return draw(week, t);
  }

  function recent(limit = 4) {
    return db.all('SELECT * FROM reward_draws ORDER BY id DESC LIMIT ?', limit).map((d) => ({
      ...d,
      list: db.all(`SELECT w.amount, u.username, u.display_name, u.avatar_hue, u.avatar_file
        FROM reward_winners w JOIN users u ON u.id = w.user_id WHERE w.draw_id = ? ORDER BY w.amount DESC`, d.id),
    }));
  }

  return { tick, draw, recent, eligible, nextDraw: () => nextDrawMoment(now()) };
}
