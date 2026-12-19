/**
 * Выполняет обработчик формы; при ошибке валидации (4xx) показывает ту же форму
 * с сообщением и заполненными полями вместо отдельной страницы ошибки.
 */
export async function handleForm(view, data, fn) {
  try {
    return await fn();
  } catch (err) {
    if ((err.status ?? 500) < 500) {
      err.formView = view;
      err.formData = typeof data === 'function' ? data() : data;
    }
    throw err;
  }
}

export const wantsJson = (req) => req.xhr || req.get('accept')?.includes('application/json') || req.is('application/json');

export const intParam = (v) => {
  const n = Number.parseInt(v, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};
