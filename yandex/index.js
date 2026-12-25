// DST‑Logistic — кабинет сайта в Яндекс Облаке (Cloud Functions + Object Storage).
// Без зависимостей. Данные: cars.json и site.json в бакете, фото — photos/ в том же бакете.
//
// Переменные функции:
//   ADMIN_LOGIN, ADMIN_PASSWORD — вход в кабинет (обязательно)
//   BUCKET                      — имя бакета (по умолчанию dst-logistic-avtovoz312)
// Функции нужен сервисный аккаунт с ролью storage.admin — бакет она создаёт сама.
'use strict';
const crypto = require('node:crypto');

const BUCKET = process.env.BUCKET || 'dst-logistic-avtovoz312';
const S3 = 'https://storage.yandexcloud.net/' + BUCKET;
const ADMIN_LOGIN = process.env.ADMIN_LOGIN || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ORIGINS = ['https://avtovoz312.ru', 'https://www.avtovoz312.ru', 'http://localhost:8765'];
const MAX_PHOTOS = 20, MAX_PHOTO_BYTES = 3 * 1024 * 1024, SESSION_DAYS = 30;
const CURRENCIES = ['USD', 'RUB', 'KGS'], STATUSES = ['in_stock', 'reserved', 'sold', 'on_way'];

const DEFAULT_SITE = {
  routes: [
    { id: 'r1', from: 'Бишкек', to: 'Москва', price: null, currency: 'USD', days: '', note: '', visible: true },
    { id: 'r2', from: 'Бишкек', to: 'Санкт‑Петербург', price: null, currency: 'USD', days: '', note: '', visible: true },
    { id: 'r3', from: 'Бишкек', to: 'Минск', price: null, currency: 'USD', days: '', note: '', visible: true },
    { id: 'r4', from: 'Бишкек', to: 'Ош → Манас', price: null, currency: 'USD', days: '', note: 'Перевозка по Кыргызстану', visible: true },
  ],
  contacts: { phone: '+996 777 777 737', whatsapp: '+996 777 777 737', email: 'damka-1984@mail.ru', telegram: '', instagram: 'moskva_kyrgyzstan_avtovoz', extra: [{ role: '', name: 'Тилек', phone: '+996 777 777 757' }] },
  announcement: { enabled: false, text: '' },
};

// ---------- хранилище ----------
let TOKEN = '';
const auth = () => ({ 'X-YaCloud-SubjectToken': TOKEN });
let bucketReady = false;
async function ensureBucket() {
  if (bucketReady) return;
  const h = await fetch(S3, { method: 'HEAD', headers: auth() });
  if (h.status === 404) {
    const r = await fetch(S3, { method: 'PUT', headers: { ...auth(), 'x-amz-acl': 'public-read' } });
    if (!r.ok && r.status !== 409) throw new Error('Не удалось создать бакет: ' + r.status + ' ' + await r.text());
  } else if (!h.ok) throw new Error('Нет доступа к бакету: ' + h.status);
  bucketReady = true;
}
async function getJson(key, fallback) {
  const r = await fetch(S3 + '/' + key, { headers: auth() });
  if (r.status === 404) return fallback;
  if (!r.ok) throw new Error('Ошибка чтения ' + key + ': ' + r.status);
  return r.json();
}
async function putObj(key, body, type, pub) {
  const r = await fetch(S3 + '/' + key, { method: 'PUT', body, headers: { ...auth(), 'Content-Type': type, ...(pub ? { 'x-amz-acl': 'public-read', 'Cache-Control': 'public, max-age=31536000, immutable' } : { 'Cache-Control': 'no-store' }) } });
  if (!r.ok) throw new Error('Ошибка записи ' + key + ': ' + r.status + ' ' + await r.text());
}
const putJson = (key, data) => putObj(key, JSON.stringify(data), 'application/json; charset=utf-8', false);
const delObj = key => fetch(S3 + '/' + key, { method: 'DELETE', headers: auth() }).catch(() => {});

// ---------- проверка данных ----------
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const num = v => { const n = Number(String(v ?? '').replace(/[\s,]/g, '')); return String(v ?? '').trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null; };
function cleanRoutes(list) {
  if (!Array.isArray(list) || list.length > 50) throw httpError(400, 'Неверный список маршрутов');
  return list.map(r => {
    const route = { id: /^[a-z0-9]{1,24}$/.test(r.id) ? r.id : crypto.randomBytes(5).toString('hex'), from: str(r.from, 60), to: str(r.to, 80), price: num(r.price),
      currency: CURRENCIES.includes(r.currency) ? r.currency : 'USD', days: str(r.days, 30), note: str(r.note, 200), visible: r.visible !== false };
    if (!route.from || !route.to) throw httpError(400, 'У каждого маршрута укажите «откуда» и «куда»');
    return route;
  });
}
function cleanContacts(c) {
  if (!c || typeof c !== 'object') throw httpError(400, 'Неверные контакты');
  const extra = Array.isArray(c.extra) ? c.extra.slice(0, 10).map(x => ({ role: str(x.role, 60), name: str(x.name, 60), phone: str(x.phone, 30) })).filter(x => x.name || x.phone) : [];
  const out = { phone: str(c.phone, 30), whatsapp: str(c.whatsapp, 30), email: str(c.email, 80), telegram: str(c.telegram, 60).replace(/^@/, ''), instagram: str(c.instagram, 60).replace(/^@/, ''), extra };
  if (!out.phone) throw httpError(400, 'Укажите основной телефон');
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw httpError(400, 'Проверьте почту');
  return out;
}
const cleanAnnouncement = a => ({ enabled: !!(a && a.enabled), text: str(a && a.text, 200) });
const TEXT_FIELDS = { brand: 60, model: 80, engine: 60, fuel: 30, transmission: 30, drive: 30, country: 40, color: 40, location: 60, description: 3000 };
function cleanCar(input, prev = {}) {
  const car = { ...prev };
  for (const [k, max] of Object.entries(TEXT_FIELDS)) if (k in input) car[k] = str(input[k], max);
  for (const k of ['year', 'price', 'mileage']) if (k in input) car[k] = num(input[k]);
  if ('currency' in input) car.currency = CURRENCIES.includes(input.currency) ? input.currency : 'USD';
  if ('status' in input) car.status = STATUSES.includes(input.status) ? input.status : 'in_stock';
  car.currency ||= 'USD'; car.status ||= 'in_stock';
  return car;
}
const PHOTO_NAME = /^[a-z0-9]+-[a-f0-9]{12}\.(jpg|png|webp)$/;
function cleanPhotos(list) {
  if (!Array.isArray(list)) return [];
  if (list.length > MAX_PHOTOS) throw httpError(400, `Не больше ${MAX_PHOTOS} фото`);
  return list.filter(n => typeof n === 'string' && PHOTO_NAME.test(n));
}

// ---------- вход: подписанный токен, без хранения сессий ----------
const KEY = crypto.createHash('sha256').update('dst|' + ADMIN_LOGIN + '|' + ADMIN_PASSWORD).digest();
const sign = s => crypto.createHmac('sha256', KEY).update(s).digest('hex');
function newToken() { const exp = String(Date.now() + SESSION_DAYS * 864e5); return exp + '.' + sign(exp); }
function isAuthed(headers) {
  const m = /^Bearer (\d+)\.([a-f0-9]{64})$/.exec(headers.authorization || headers.Authorization || '');
  if (!m || Number(m[1]) < Date.now()) return false;
  return crypto.timingSafeEqual(Buffer.from(sign(m[1])), Buffer.from(m[2]));
}
const safeEqual = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

// ---------- обработчик ----------
async function route(method, path, headers, body) {
  const parts = path.split('/').filter(Boolean);
  if (method === 'GET' && path === '/health') return [200, { ok: true }];
  if (parts[0] !== 'api') throw httpError(404, 'Не найдено');

  if (method === 'POST' && parts[1] === 'login') {
    const { login, password } = body;
    if (!safeEqual(login || '', ADMIN_LOGIN) || !safeEqual(password || '', ADMIN_PASSWORD)) {
      await new Promise(r => setTimeout(r, 800)); // замедляем подбор пароля
      throw httpError(401, 'Неверный логин или пароль');
    }
    return [200, { token: newToken() }];
  }
  if (method === 'POST' && parts[1] === 'logout') return [200, { ok: true }];

  if (parts[1] === 'site') {
    const site = { ...DEFAULT_SITE, ...await getJson('site.json', {}) };
    if (method === 'GET') return [200, site];
    if (method !== 'PUT') throw httpError(405, 'Метод не поддерживается');
    if (!isAuthed(headers)) throw httpError(401, 'Нужно войти в кабинет');
    if ('routes' in body) site.routes = cleanRoutes(body.routes);
    if ('contacts' in body) site.contacts = cleanContacts(body.contacts);
    if ('announcement' in body) site.announcement = cleanAnnouncement(body.announcement);
    await putJson('site.json', site);
    return [200, site];
  }

  if (parts[1] === 'photos' && method === 'POST') {
    if (!isAuthed(headers)) throw httpError(401, 'Нужно войти в кабинет');
    const m = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(body.data || ''));
    if (!m) throw httpError(400, 'Фото должно быть картинкой JPG, PNG или WEBP');
    const buf = Buffer.from(m[3], 'base64');
    if (!buf.length || buf.length > MAX_PHOTO_BYTES) throw httpError(400, 'Фото слишком большое');
    const name = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.${m[2] === 'jpeg' ? 'jpg' : m[2]}`;
    await putObj('photos/' + name, buf, m[1], true);
    return [201, { name }];
  }

  if (parts[1] !== 'cars') throw httpError(404, 'Не найдено');
  const id = parts[2];
  const cars = await getJson('cars.json', []);
  if (method === 'GET' && !id) return [200, { cars: [...cars].sort((a, b) => b.createdAt - a.createdAt) }];
  if (!isAuthed(headers)) throw httpError(401, 'Нужно войти в кабинет');

  if (method === 'POST' && !id) {
    const car = cleanCar(body);
    if (!car.brand || !car.model) throw httpError(400, 'Укажите марку и модель');
    car.photos = cleanPhotos(body.photos);
    car.id = crypto.randomBytes(8).toString('hex');
    car.createdAt = car.updatedAt = Date.now();
    cars.push(car); await putJson('cars.json', cars);
    return [201, { car }];
  }
  const idx = cars.findIndex(c => c.id === id);
  if (idx === -1) throw httpError(404, 'Машина не найдена');
  const prev = cars[idx];
  if (method === 'PUT') {
    const car = cleanCar(body, prev);
    if (!car.brand || !car.model) throw httpError(400, 'Укажите марку и модель');
    car.photos = 'photos' in body ? cleanPhotos(body.photos) : prev.photos;
    car.updatedAt = Date.now();
    cars[idx] = car; await putJson('cars.json', cars);
    for (const p of prev.photos || []) if (!car.photos.includes(p)) await delObj('photos/' + p);
    return [200, { car }];
  }
  if (method === 'DELETE') {
    cars.splice(idx, 1); await putJson('cars.json', cars);
    for (const p of prev.photos || []) await delObj('photos/' + p);
    return [200, { ok: true }];
  }
  throw httpError(405, 'Метод не поддерживается');
}

module.exports.handler = async (event, context) => {
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const origin = headers.origin;
  const out = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origin && ORIGINS.includes(origin)) Object.assign(out, {
    'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization,Content-Type', 'Access-Control-Max-Age': '86400' });
  const reply = (status, data) => ({ statusCode: status, headers: out, body: JSON.stringify(data) });
  const method = event.httpMethod || 'GET';
  if (method === 'OPTIONS') return { statusCode: 204, headers: out, body: '' };
  try {
    if (!ADMIN_LOGIN || !ADMIN_PASSWORD) throw new Error('Не заданы ADMIN_LOGIN и ADMIN_PASSWORD');
    TOKEN = context && context.token && context.token.access_token;
    if (!TOKEN) throw new Error('У функции нет сервисного аккаунта');
    await ensureBucket();
    let body = {};
    if (event.body) {
      const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
      try { body = JSON.parse(raw); } catch { throw httpError(400, 'Неверный формат запроса'); }
    }
    const path = (event.queryStringParameters && event.queryStringParameters.path) || '/health';
    const [status, data] = await route(method, path, headers, body);
    return reply(status, data);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    return reply(status, { error: status === 500 ? 'Ошибка сервера: ' + err.message : err.message });
  }
};
