// Аватарки и шапки профиля: проверка формата, перекодирование, автоматическая проверка на непристойность.
// Перекодирование через sharp убирает EXIF (геометку), скрытые данные и «полиглоты» — на диск попадает
// только чистый WebP фиксированного размера со случайным именем.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { HttpError } from '../lib/util.js';
import { randomToken } from '../lib/crypto.js';

const KINDS = {
  avatar: { w: 400, h: 400, column: 'avatar_file', label: 'Аватар' },
  banner: { w: 1600, h: 480, column: 'banner_file', label: 'Шапка профиля' },
};
const MAX_BYTES = 8 * 1024 * 1024;
// Анимированный аватар (GIF или анимированный WebP): до 200 кадров, итоговый файл до 1,5 МБ
const ANIM_MAX_FRAMES = 200;
const ANIM_MAX_OUT = 1.5 * 1024 * 1024;
const FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);

// Пороги: «порно»/«хентай» — явный контент, «sexy» — откровенные фото без явного контента.
const LIMITS = { unsafe: 0.4, sexy: 0.7 };

let modelPromise = null;
let queue = Promise.resolve();

async function loadModel() {
  const tf = await import('@tensorflow/tfjs');
  await tf.setBackend('cpu');
  const nsfw = await import('nsfwjs');
  const origWarn = console.warn, origLog = console.log, origInfo = console.info;
  console.warn = console.log = console.info = () => {};   // библиотека шумит в консоль при загрузке
  try { return { tf, model: await nsfw.load('MobileNetV2') }; } finally { console.warn = origWarn; console.log = origLog; console.info = origInfo; }
}

/** Оценивает изображение (Buffer RGB 224×224). Последовательно — чтобы не перегружать CPU. */
function classify(rgb) {
  const run = queue.then(async () => {
    modelPromise ??= loadModel().catch((e) => { modelPromise = null; throw e; });
    const { tf, model } = await modelPromise;
    const img = tf.tensor3d(new Uint8Array(rgb), [224, 224, 3]);
    try {
      const preds = await model.classify(img, 5);
      return Object.fromEntries(preds.map((p) => [p.className.toLowerCase(), p.probability]));
    } finally { img.dispose(); }
  });
  queue = run.catch(() => {});
  return run;
}

export function createMedia({ db, config, settings, audit }) {
  const dir = path.join(config.dataDir, 'media');
  fs.mkdirSync(dir, { recursive: true });

  async function moderate(input) {
    if (!settings.get('automod_images')) return { checked: false };
    // проверяем и кадр целиком, и центр — чтобы не спрятать содержимое полями
    const views = [
      await sharp(input).resize(224, 224, { fit: 'contain', background: '#000' }).removeAlpha().raw().toBuffer(),
      await sharp(input).resize(224, 224, { fit: 'cover' }).removeAlpha().raw().toBuffer(),
    ];
    let worst = { unsafe: 0, sexy: 0 };
    for (const v of views) {
      let s;
      try { s = await classify(v); } catch (err) {
        throw new HttpError(503, 'Проверка изображений временно недоступна — попробуйте позже');
      }
      worst = { unsafe: Math.max(worst.unsafe, (s.porn ?? 0) + (s.hentai ?? 0)), sexy: Math.max(worst.sexy, s.sexy ?? 0) };
    }
    return { checked: true, ...worst, ok: worst.unsafe < LIMITS.unsafe && worst.sexy < LIMITS.sexy };
  }

  /** Принимает загруженный файл, проверяет и сохраняет. Возвращает имя нового файла. */
  async function upload(user, kind, buf, { ip } = {}) {
    const k = KINDS[kind];
    if (!k) throw new HttpError(400, 'Неизвестный тип изображения');
    if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'Файл не получен');
    if (buf.length > MAX_BYTES) throw new HttpError(413, 'Файл больше 8 МБ');
    let meta;
    try { meta = await sharp(buf, { limitInputPixels: 50e6 }).metadata(); } catch { throw new HttpError(400, 'Это не изображение или файл повреждён'); }
    if (!FORMATS.has(meta.format)) throw new HttpError(400, 'Поддерживаются JPG, PNG, WebP, GIF, AVIF');
    if ((meta.width ?? 0) < 64 || (meta.height ?? 0) < 64) throw new HttpError(400, 'Изображение слишком маленькое (минимум 64×64)');

    const reject = (verdict) => {
      audit.log('automod.image_rejected', { actorId: user.id, targetType: 'user', targetId: user.id, ip, meta: { kind, unsafe: +verdict.unsafe.toFixed(3), sexy: +verdict.sexy.toFixed(3) } });
      throw new HttpError(422, 'Изображение не прошло автомодерацию: обнаружен непристойный контент. Выберите другое фото.');
    };
    const pages = meta.pages ?? 1;
    const animated = kind === 'avatar' && pages > 1 && (meta.format === 'gif' || meta.format === 'webp');
    let out;
    if (animated) {
      if (pages > ANIM_MAX_FRAMES) throw new HttpError(400, `В анимации слишком много кадров (${pages}). Можно до ${ANIM_MAX_FRAMES}.`);
      // проверяем несколько кадров по всей длине анимации, а не только первый
      const sample = [...new Set([0, Math.floor(pages / 3), Math.floor((2 * pages) / 3), pages - 1])];
      for (const page of sample) {
        const frame = await sharp(buf, { limitInputPixels: 50e6, page, pages: 1 }).png().toBuffer();
        const verdict = await moderate(frame);
        if (verdict.checked && !verdict.ok) reject(verdict);
      }
      // ужимаем, пока файл не станет лёгким: аватар показывается во многих местах сразу
      for (const [size, quality] of [[256, 72], [200, 62], [160, 50]]) {
        out = await sharp(buf, { limitInputPixels: 200e6, animated: true }).resize(size, size, { fit: 'cover' })
          .webp({ quality, effort: 4, loop: 0 }).toBuffer();
        if (out.length <= ANIM_MAX_OUT) break;
      }
      if (out.length > ANIM_MAX_OUT) throw new HttpError(413, 'Анимация слишком тяжёлая даже после сжатия. Возьмите GIF покороче или поменьше.');
    } else {
      // первый кадр, с учётом поворота из EXIF
      const base = await sharp(buf, { limitInputPixels: 50e6, animated: false }).rotate().toBuffer();
      const verdict = await moderate(base);
      if (verdict.checked && !verdict.ok) reject(verdict);
      out = await sharp(base).resize(k.w, k.h, { fit: 'cover', position: sharp.strategy.attention }).webp({ quality: 82 }).toBuffer();
    }
    const name = `${kind}-${user.id}-${randomToken(9).replace(/[^\w-]/g, '')}.webp`;
    fs.writeFileSync(path.join(dir, name), out, { mode: 0o644 });
    const prev = db.get(`SELECT ${k.column} f FROM users WHERE id = ?`, user.id)?.f;
    db.run(`UPDATE users SET ${k.column} = ? WHERE id = ?`, name, user.id);
    if (prev) removeFile(prev);
    audit.log('media.updated', { actorId: user.id, targetType: 'user', targetId: user.id, ip, meta: { kind, animated } });
    return name;
  }

  function removeFile(name) {
    if (!/^[\w.-]+\.webp$/.test(name)) return;
    try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* файл уже удалён */ }
  }

  /** Удаляет аватар/шапку (сам пользователь или модератор). */
  function clear(userId, kind, { actorId, ip } = {}) {
    const k = KINDS[kind];
    if (!k) throw new HttpError(400, 'Неизвестный тип изображения');
    const prev = db.get(`SELECT ${k.column} f FROM users WHERE id = ?`, userId)?.f;
    db.run(`UPDATE users SET ${k.column} = NULL WHERE id = ?`, userId);
    if (prev) removeFile(prev);
    audit.log('media.removed', { actorId: actorId ?? userId, targetType: 'user', targetId: userId, ip, meta: { kind } });
  }

  return { dir, upload, clear, moderate, KINDS };
}
