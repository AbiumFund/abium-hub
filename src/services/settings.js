import { UNIT } from '../lib/util.js';

/** Параметры, которые админ меняет в панели без перезапуска. Значения ABM — в базовых единицах. */
export const SETTING_DEFS = {
  registration_open: { type: 'bool', default: true, label: 'Регистрация открыта' },
  // ABM Reward: раз в неделю (понедельник, 12:00 МСК) случайные участники получают случайные суммы ABM.
  weekly_reward_enabled: { type: 'bool', default: true, label: 'ABM Reward: еженедельная раздача включена' },
  weekly_reward_winners: { type: 'int', default: 10, label: 'ABM Reward: сколько участников получают ABM' },
  weekly_reward_min: { type: 'abm', default: 1 * UNIT, label: 'ABM Reward: минимальная сумма одному, ABM' },
  weekly_reward_max: { type: 'abm', default: 25 * UNIT, label: 'ABM Reward: максимальная сумма одному, ABM' },
  weekly_reward_budget: { type: 'abm', default: 100 * UNIT, label: 'ABM Reward: бюджет недели (всего), ABM' },
  weekly_reward_min_age_days: { type: 'int', default: 7, label: 'ABM Reward: аккаунту не меньше N дней' },
  weekly_reward_active_days: { type: 'int', default: 14, label: 'ABM Reward: заходил на сайт за последние N дней' },
  tips_enabled: { type: 'bool', default: true, label: 'Чаевые между участниками' },
  withdraw_enabled: { type: 'bool', default: true, label: 'Заявки на вывод в сеть' },
  withdraw_min: { type: 'abm', default: 50 * UNIT, label: 'Минимальный вывод, ABM' },
  withdraw_require_2fa: { type: 'bool', default: true, label: 'Вывод только с включённой 2FA' },
  withdraw_daily_max: { type: 'abm', default: 10_000 * UNIT, label: 'Вывод: не больше ABM за сутки на участника' },
  withdraw_wallet_cooldown_hours: { type: 'int', default: 24, label: 'Вывод: пауза после привязки нового кошелька, часов' },
  transfer_daily_max: { type: 'abm', default: 10_000 * UNIT, label: 'Переводы и чаевые: не больше ABM за сутки с одного аккаунта' },
  withdraw_min_account_age_days: { type: 'int', default: 7, label: 'Вывод доступен через N дней после регистрации' },
  holder_threshold: { type: 'abm', default: 1000 * UNIT, label: 'Порог бейджа «Холдер», ABM (в кошельке)' },
  announcement: { type: 'text', default: '', label: 'Объявление в шапке сайта (пусто — скрыто)' },
  automod_enabled: { type: 'bool', default: true, label: 'Автомодерация текста (мат, оскорбления, порнография)' },
  automod_words: { type: 'text', default: '', label: 'Дополнительные стоп-слова автомодерации (через запятую)' },
  automod_images: { type: 'bool', default: true, label: 'Автоматическая проверка аватарок и шапок на непристойность' },
  // Покупка ABM (страница /buy). Меняются только на странице «Покупка ABM» в админке, поэтому hidden.
  exchange_enabled: { type: 'bool', default: false, hidden: true, label: 'Покупка ABM включена' },
  exchange_price: { type: 'usd', default: 0, hidden: true, label: 'Цена 1 ABM, USD' },
  exchange_stock: { type: 'abm', default: 0, hidden: true, label: 'Осталось ABM к продаже' },
  exchange_min_usd: { type: 'usd', default: 5_000_000, hidden: true, label: 'Минимальная покупка, USD' },
  exchange_max_usd: { type: 'usd', default: 1_000_000_000, hidden: true, label: 'Максимальная покупка за раз, USD' },
  exchange_daily_usd: { type: 'usd', default: 3_000_000_000, hidden: true, label: 'Лимит одного участника в сутки, USD' },
  exchange_review_usd: { type: 'usd', default: 500_000_000, hidden: true, label: 'Ручная проверка заказов от, USD' },
  exchange_quote_minutes: { type: 'int', default: 60, hidden: true, label: 'Сколько минут действует счёт' },
};

export function createSettings(db) {
  let cache = null;
  const load = () => {
    const rows = db.all('SELECT key, value FROM settings');
    const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    cache = {};
    for (const [k, def] of Object.entries(SETTING_DEFS)) {
      const raw = stored[k];
      if (raw === undefined) { cache[k] = def.default; continue; }
      cache[k] = def.type === 'bool' ? raw === '1' : def.type === 'text' ? raw : Number(raw);
    }
    return cache;
  };
  return {
    all: () => cache ?? load(),
    get: (k) => (cache ?? load())[k],
    set(k, v) {
      const def = SETTING_DEFS[k];
      if (!def) throw new Error(`unknown setting ${k}`);
      const raw = def.type === 'bool' ? (v ? '1' : '0') : String(v);
      db.run('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, raw);
      cache = null;
    },
  };
}
