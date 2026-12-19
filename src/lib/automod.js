// Автомодерация текста: мат, оскорбления, порнография. Работает по словам, а не по подстрокам,
// поэтому не ловит обычные слова вроде «употреблять», «застрахуй», «небо», «мандарин», «оскорблять».
// Распознаёт обходы: латиница вместо кириллицы (xyй, cyka), цифры (3=з, 0=о, 6=б, @=а),
// разделители внутри слова (х.у.й, п-и-з-д-а), разрядку (х у й), повторы букв (бляяяя), ё/е.

const LOOKALIKE = {
  a: 'а', b: 'в', c: 'с', e: 'е', k: 'к', m: 'м', h: 'н', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у', u: 'и', n: 'п',
  '3': 'з', '0': 'о', '6': 'б', '4': 'ч', '@': 'а', $: 'с', ё: 'е', '1': 'и',
};
const TO_LATIN = { '@': 'a', $: 's', '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '!': 'i' };

const PREFIX = '(?:за|на|по|у|вы|от|до|при|про|раз|рас|съ|с|об|изъ|подъ|въ|недо|пере|ни|не|о|до|вз|долбо|ё)?';
const RU = [
  new RegExp(`^${PREFIX}ху[йеяюи]`),
  /пизд/,
  new RegExp(`^${PREFIX}[её]б(?:а|у|л|ну|ись|ан|ал|ет|ут|ош|ище|ырь|ок|ки|н)`),
  /^долбо[её]б/,
  /^бля(?:д|ть|т|$)/,
  /^сук(?:а|и|у|е|ой|ам|ами|ин|ины)$/,
  /^муд(?:ак|ил|озвон|ач)/,
  /пид[оа]р/, /^педик/, /^пидр/,
  /^г[ао]ндон/,
  /залуп/,
  /^шлюх/, /^шалав/,
  /^дроч/,
  /^манд(?:а|у|ой|е|ы)$/,
  /^порн/, /^секс(?:и|уальн)?$/, /^трах(?:а|н|ну)/, /^минет/, /^эротик/,
  /^уеб/, /^еблан/, /^х[еу]р(?:ня|ов|ова)$/,
];
// транслит русского мата латиницей (pizdec, blyat, suka, xuy, ebal…)
const TP = '(?:na|po|za|vy|ot|do|pri|pro|ras|raz|s|u|o|ni|ne)?';
const TRANSLIT = [new RegExp(`^${TP}(?:x|kh)u(?:i|y|j|e|ya|yu)`), new RegExp(`^${TP}hu(?:y|j|ya|yu|ev|esos)`), /pizd/,
  new RegExp(`^${TP}(?:y?e|jo|yo)b(?:al|an|at|ut|ish|is|lan|lo|nu|ky|en)`),
  /^dolbo(?:y?e|jo)b/, /^bl(?:y|j)a(?:d|t|$)/, /^suk(?:a|i|e|u)$/, /^mud(?:ak|il)/, /pid(?:o|a)r/, /^pedik/, /^g(?:a|o)ndon/, /zalup/, /^shlyu?h/, /^droch/, /^porn/, /^seks$/, /^trah(?:a|n)/, /^minet/];
const EN = [/fuck/, /^shit/, /^cunt/, /^bitch/, /^whore/, /^slut/, /^nigg(?:er|a)/, /^fag(?:got)?s?$/, /^puss(?:y|ies)$/, /^porn/, /^xxx$/, /^nsfw$/, /^hentai$/, /^nudes?$/, /^dickhead/, /^asshole/];

const squeeze = (s) => s.replace(/(.)\1{2,}/g, '$1$1').replace(/(.)\1/g, '$1');

/** Разбивает текст на слова, склеивая «разрядку» (х у й) и снимая разделители внутри слова (х.у.й). */
function words(text) {
  const raw = String(text ?? '').toLowerCase().replace(/ё/g, 'е');
  // разделители между одиночными символами: х.у.й, п-и-з-д-а, x_y_й
  const glued = raw.replace(/(?<=^|[\s(])((?:[\p{L}\d@$][.\-_*,'"`~|/\\+]){2,}[\p{L}\d@$])(?=$|[\s).,!?])/gu, (m) => m.replace(/[^\p{L}\d@$]/gu, ''));
  const tokens = glued.split(/[^\p{L}\d@$]+/u).filter(Boolean);
  // разрядка: подряд идущие однобуквенные токены
  const out = [];
  let run = '';
  for (const t of tokens) {
    if ([...t].length === 1) { run += t; continue; }
    if (run.length >= 3) out.push(run);
    run = '';
    out.push(t);
  }
  if (run.length >= 3) out.push(run);
  return out;
}

function toRu(w) { return [...w].map((ch) => LOOKALIKE[ch] ?? ch).join(''); }
function toEn(w) { return [...w].map((ch) => TO_LATIN[ch] ?? ch).join(''); }

/**
 * Проверяет текст. Возвращает null, если всё в порядке, иначе найденное слово.
 * @param {string} text
 * @param {string[]} extra — дополнительные стоп-слова из настроек (ищутся как начало слова)
 */
export function findBadWord(text, extra = []) {
  const extraNorm = extra.map((w) => squeeze(toRu(w.toLowerCase().trim()))).filter((w) => w.length >= 2);
  for (const w of words(text)) {
    const hasLatin = /[a-z]/.test(w);
    const hasCyr = /[а-я]/.test(w);
    const ru = squeeze(toRu(w));
    const ruRaw = toRu(w);
    if (hasCyr || /[\d@$]/.test(w) || hasLatin) {
      // латиницу пробуем как кириллицу только если в слове есть кириллица или «подозрительные» символы,
      // либо если это слово целиком похоже на русское (xyй, cyka)
      if (RU.some((re) => re.test(ru) || re.test(ruRaw))) return w;
    }
    if (hasLatin && !hasCyr) {
      const en = squeeze(toEn(w)), enRaw = toEn(w);
      if (EN.some((re) => re.test(en) || re.test(enRaw))) return w;
      if (TRANSLIT.some((re) => re.test(en) || re.test(enRaw) || re.test(w))) return w;
    }
    if (extraNorm.some((x) => ru.startsWith(x) || ruRaw.startsWith(x))) return w;
  }
  return null;
}

export function createAutomod({ settings, audit, HttpError }) {
  const extraWords = () => String(settings.get('automod_words') ?? '').split(/[\s,;]+/).filter(Boolean);
  return {
    findBadWord: (text) => findBadWord(text, extraWords()),
    /**
     * Проверяет набор полей формы; при нарушении пишет в журнал и бросает 400 с понятным сообщением.
     * @param {Record<string, [string, string]>} fields — { key: [подпись поля, текст] }
     */
    assertClean(fields, { actorId = null, ip = null, where = '' } = {}) {
      if (!settings.get('automod_enabled')) return;
      for (const [key, [label, text]] of Object.entries(fields)) {
        if (!text) continue;
        const bad = findBadWord(text, extraWords());
        if (bad) {
          audit.log('automod.blocked', { actorId, ip, meta: { where, field: key } });
          throw new HttpError(400, `Автомодерация: поле «${label}» содержит недопустимые слова. Исправьте текст и попробуйте снова.`, {
            fields: { [key]: 'Недопустимые слова — исправьте текст' },
          });
        }
      }
    },
  };
}
