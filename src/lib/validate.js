import { z } from 'zod';
import { HttpError } from './util.js';

const RESERVED = new Set(['admin', 'administrator', 'root', 'system', 'abium', 'moderator', 'support', 'api', 'me', 'null', 'undefined', 'official']);

export const username = z.string().trim()
  .min(3, 'Логин — от 3 символов').max(24, 'Логин — до 24 символов')
  .regex(/^[a-zA-Z0-9_]+$/, 'Логин: латиница, цифры и _')
  .refine((v) => !RESERVED.has(v.toLowerCase()), 'Этот логин зарезервирован');

export const email = z.string().trim().toLowerCase().max(254).email('Неверный адрес почты');

/** Политика паролей (NIST 800-63B): длина важнее «сложности», плюс отсев очевидных. */
const COMMON = ['password', '12345678', '123456789', 'qwerty123', 'qwertyuiop', '11111111', 'abium123', 'iloveyou', '1q2w3e4r', 'password1'];
export const password = z.string()
  .min(10, 'Пароль — минимум 10 символов').max(128, 'Пароль — до 128 символов')
  .refine((v) => !COMMON.includes(v.toLowerCase()), 'Слишком простой пароль')
  .refine((v) => new Set(v).size >= 5, 'Пароль слишком однообразный');

export const registerSchema = z.object({
  username, email, password,
  password2: z.string(),
  agree: z.literal('on', { error: 'Нужно принять правила сообщества' }),
}).refine((d) => d.password === d.password2, { message: 'Пароли не совпадают', path: ['password2'] });

export const loginSchema = z.object({
  login: z.string().trim().min(1, 'Укажите логин или почту').max(254),
  password: z.string().min(1, 'Укажите пароль').max(128),
  remember: z.string().optional(),
});

export const threadSchema = z.object({
  category: z.coerce.number().int().positive(),
  title: z.string().trim().min(6, 'Заголовок — от 6 символов').max(140, 'Заголовок — до 140 символов'),
  body: z.string().trim().min(10, 'Текст — от 10 символов').max(30000, 'Текст — до 30 000 символов'),
  tags: z.string().trim().max(120).optional().default(''),
});

export const postSchema = z.object({
  body: z.string().trim().min(2, 'Сообщение слишком короткое').max(30000, 'Сообщение — до 30 000 символов'),
});

export const profileSchema = z.object({
  display_name: z.string().trim().max(40).optional().default(''),
  bio: z.string().trim().max(600).optional().default(''),
  location: z.string().trim().max(60).optional().default(''),
  website: z.union([z.literal(''), z.string().trim().max(200).url('Неверная ссылка').refine((v) => /^https?:\/\//.test(v), 'Только http(s)')]).optional().default(''),
  avatar_hue: z.coerce.number().int().min(0).max(359).optional().default(220),
  avatar_frame: z.enum(['', 'glow', 'spin', 'rainbow', 'neon', 'fire', 'gold', 'orbit', 'sparkle']).optional().default(''),
  hide_online: z.preprocess((v) => v === '1' || v === 'on' || v === true, z.boolean()).optional().default(false),
  hide_balance: z.preprocess((v) => v === '1' || v === 'on' || v === true, z.boolean()).optional().default(false),
});

export const evmAddress = z.string().trim().regex(/^0x[a-fA-F0-9]{40}$/, 'Неверный адрес кошелька');

/** Разбор формы с понятными ошибками. Бросает HttpError 400 со списком ошибок по полям. */
export function parse(schema, data) {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const fields = {};
  for (const issue of r.error.issues) {
    const k = issue.path[0] ?? '_';
    fields[k] ??= issue.message;
  }
  throw new HttpError(400, Object.values(fields)[0] ?? 'Проверьте форму', { fields });
}
