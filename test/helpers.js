import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

/** Поднимает приложение на случайном порту с БД в памяти и простым «браузером» с cookie. */
export async function startApp(overrides = {}, opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abium-test-'));
  const quiet = { info() {}, warn() {}, error: (e) => console.error(e) };
  const { app, ctx } = createApp({ DB_PATH: ':memory:', DATA_DIR: dataDir, APP_SECRET: 'x'.repeat(40), DISABLE_RATE_LIMIT: 'true', SITE_URL: 'http://127.0.0.1', ...overrides }, { logger: quiet, ...opts });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    ctx, base,
    close: () => new Promise((r) => { server.close(r); ctx.db.close(); }),
    agent: () => createAgent(base),
  };
}

export function createAgent(base) {
  const jar = new Map();
  let csrf = '';
  const store = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const [k, v] = pair.split('=');
      if (attrs.some((a) => /max-age=0|expires=thu, 01 jan 1970/i.test(a.trim())) || v === '') jar.delete(k.trim());
      else jar.set(k.trim(), v);
    }
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(method, url, { form, json, raw, headers = {} } = {}) {
    const h = { cookie: cookie(), ...headers };
    let body = raw;
    if (raw) h['x-csrf-token'] = csrf;
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams({ _csrf: csrf, ...form }).toString(); }
    if (json) { h['content-type'] = 'application/json'; h.accept = 'application/json'; h['x-csrf-token'] = csrf; body = JSON.stringify(json); }
    const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
    store(res);
    const text = await res.text();
    const m = text.match(/name="csrf-token" content="([^"]+)"/);
    if (m) csrf = m[1];
    return { status: res.status, text, location: res.headers.get('location'), json: () => JSON.parse(text) };
  }
  return {
    get: (u, o) => req('GET', u, o),
    post: (u, form) => req('POST', u, { form }),
    postJson: (u, json) => req('POST', u, { json }),
    /** Сырой запрос (например, загрузка файла): { method, body, headers }. */
    request: (u, { method = 'POST', body, headers } = {}) => req(method, u, { raw: body, headers }),
    jar,
    get csrf() { return csrf; },
    set csrf(v) { csrf = v; },
  };
}

export async function registerUser(agent, name, password = 'correct horse battery') {
  await agent.get('/register');
  return agent.post('/register', { username: name, email: `${name}@example.test`, password, password2: password, agree: 'on' });
}
