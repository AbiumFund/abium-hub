import { now } from '../db/index.js';
import { UNIT } from '../lib/util.js';

/** Стартовая структура форума — создаётся один раз, дальше админ правит разделы в панели. */
export const DEFAULT_CATEGORIES = [
  { slug: 'news', title: 'Новости и анонсы', description: 'Официальные новости команды Abium: релизы, обновления сети, партнёрства.', icon: 'megaphone', color: '#5b8cff', staff_only: 1 },
  { slug: 'general', title: 'Общее обсуждение', description: 'Всё о проекте Abium и распределённых реестрах.', icon: 'chat', color: '#8fb0ff' },
  { slug: 'abm-token', title: 'Токен ABM', description: 'Устройство ABM, кошельки, вывод в сеть, смарт-контракты.', icon: 'coin', color: '#f5c46b' },
  { slug: 'testnet', title: 'Сеть и ноды', description: 'Запуск ноды, работа сети Abium, отчёты и вопросы по узлам.', icon: 'server', color: '#55d6be' },
  { slug: 'dev', title: 'Разработка', description: 'Нода сети Abium (EVM, Proof of Authority), смарт-контракты, сайт, API и SDK.', icon: 'code', color: '#b18cff' },
  { slug: 'ideas', title: 'Идеи и предложения', description: 'Как улучшить Abium и сообщество. Лучшие идеи попадают в дорожную карту.', icon: 'bulb', color: '#ff9e6b' },
  { slug: 'help', title: 'Помощь', description: 'Вопросы по аккаунту, кабинету и форуму.', icon: 'help', color: '#6bd1ff' },
  { slug: 'holders', title: 'Клуб холдеров', description: 'Закрытый раздел для участников с балансом от 500 ABM.', icon: 'shield', color: '#ffd36b', min_abm: 500 * UNIT },
  { slug: 'offtopic', title: 'Оффтоп', description: 'Разговоры обо всём, что не про блокчейн.', icon: 'coffee', color: '#a8b3c7' },
];

export function seedCategories(db) {
  if (db.get('SELECT COUNT(*) c FROM categories').c > 0) return;
  DEFAULT_CATEGORIES.forEach((c, i) => {
    db.run('INSERT INTO categories(slug, title, description, icon, color, position, min_abm, staff_only, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      c.slug, c.title, c.description, c.icon, c.color, i, c.min_abm ?? 0, c.staff_only ?? 0, now());
  });
}
