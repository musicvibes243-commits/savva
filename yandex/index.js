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
// закрытый бакет: заявки, заказы, документы, реквизиты — их не видно с сайта
const S3P = 'https://storage.yandexcloud.net/' + (process.env.BUCKET_PRIVATE || BUCKET + '-private');
const MAX_DOC_BYTES = 2.5 * 1024 * 1024;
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
  offices: [
    { title: 'Офис в Бишкеке', address: 'г. Бишкек, Свердловский район, автомагистраль ЭМ‑07 (северная объездная дорога), ТЛЦ «Караван», Биримдик Кут, 2‑я улица, 18/5, 720005' },
    { title: 'Стоянка в Москве', address: 'Москва, м. Аннино, Варшавское шоссе 170Г, стр. 29' },
    { title: 'Офис в Санкт‑Петербурге', address: 'Санкт‑Петербург, м. Купчино, Витебский проспект, 107' },
  ],
  texts: { heroLead: '', aboutLead: '', contactLead: '' },
  reviews: [],
  faq: [],
  snow: true,
};

// ---------- хранилище ----------
let TOKEN = '';
const auth = () => ({ 'X-YaCloud-SubjectToken': TOKEN });
const ready = {};
async function ensureBucket(url = S3, pub = true) {
  if (ready[url]) return;
  const h = await fetch(url, { method: 'HEAD', headers: auth() });
  if (h.status === 404) {
    const r = await fetch(url, { method: 'PUT', headers: { ...auth(), ...(pub ? { 'x-amz-acl': 'public-read' } : {}) } });
    if (!r.ok && r.status !== 409) throw new Error('Не удалось создать бакет: ' + r.status + ' ' + await r.text());
  } else if (!h.ok) throw new Error('Нет доступа к бакету: ' + h.status);
  ready[url] = true;
}
async function getJson(key, fallback, base = S3) {
  const r = await fetch(base + '/' + key, { headers: auth() });
  if (r.status === 404) return fallback;
  if (!r.ok) throw new Error('Ошибка чтения ' + key + ': ' + r.status);
  return r.json();
}
async function putObj(key, body, type, pub, base = S3) {
  const r = await fetch(base + '/' + key, { method: 'PUT', body, headers: { ...auth(), 'Content-Type': type, ...(pub ? { 'x-amz-acl': 'public-read', 'Cache-Control': 'public, max-age=31536000, immutable' } : { 'Cache-Control': 'no-store' }) } });
  if (!r.ok) throw new Error('Ошибка записи ' + key + ': ' + r.status + ' ' + await r.text());
}
const putJson = (key, data, base = S3) => putObj(key, JSON.stringify(data), 'application/json; charset=utf-8', false, base);
const delObj = (key, base = S3) => fetch(base + '/' + key, { method: 'DELETE', headers: auth() }).catch(() => {});
async function privateReady() { await ensureBucket(S3P, false); }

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
const list = (v, max, fn) => (Array.isArray(v) ? v : []).slice(0, max).map(fn);
const cleanOffices = v => list(v, 12, o => ({ title: str(o.title, 60), address: str(o.address, 300) })).filter(o => o.address);
const cleanTexts = t => ({ heroLead: str(t && t.heroLead, 400), aboutLead: str(t && t.aboutLead, 800), contactLead: str(t && t.contactLead, 400) });
const cleanReviews = v => list(v, 40, r => ({ name: str(r.name, 60), city: str(r.city, 60), text: str(r.text, 800), rating: Math.min(5, Math.max(1, Number(r.rating) || 5)) })).filter(r => r.text);
const cleanFaq = v => list(v, 40, f => ({ q: str(f.q, 200), a: str(f.a, 1500) })).filter(f => f.q && f.a);
const id8 = () => crypto.randomBytes(6).toString('hex');
const STAGES = ['request', 'loading', 'transit', 'border', 'delivered', 'canceled'];
function cleanOrder(o, prev = {}) {
  const out = { ...prev };
  for (const [k, max] of Object.entries({ client: 100, phone: 40, sender: 400, receiver: 400, from: 100, to: 100, loadDate: 20, unloadDate: 20,
    driver: 100, driverPhone: 40, driverPassport: 100, truck: 40, trailer: 40, notes: 3000, docsAttached: 300 })) if (k in o) out[k] = str(o[k], max);
  for (const k of ['price', 'paid']) if (k in o) out[k] = num(o[k]);
  if ('currency' in o) out.currency = CURRENCIES.includes(o.currency) ? o.currency : 'USD';
  if ('stage' in o) out.stage = STAGES.includes(o.stage) ? o.stage : 'request';
  if ('cars' in o) out.cars = list(o.cars, 12, c => ({ car: str(c.car, 100), vin: str(c.vin, 30).toUpperCase(), plate: str(c.plate, 20), color: str(c.color, 30) })).filter(c => c.car || c.vin);
  out.stage ||= 'request'; out.currency ||= 'USD'; out.cars ||= [];
  return out;
}
const cleanSettings = s => { const o = {}; for (const [k, max] of Object.entries({ company: 150, address: 300, inn: 40, bank: 300, director: 100, phone: 60, email: 80, cmrPlace: 100 })) o[k] = str(s && s[k], max); return o; };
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
  const hv = n => { for (const k in headers) if (k.toLowerCase() === n) return headers[k]; return ''; };
  const raw = hv('x-avtovoz-token') ? 'Bearer ' + hv('x-avtovoz-token') : hv('authorization');
  const m = /^Bearer (\d+)\.([a-f0-9]{64})$/.exec(raw || '');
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
    if ('offices' in body) site.offices = cleanOffices(body.offices);
    if ('texts' in body) site.texts = cleanTexts(body.texts);
    if ('reviews' in body) site.reviews = cleanReviews(body.reviews);
    if ('faq' in body) site.faq = cleanFaq(body.faq);
    if ('snow' in body) site.snow = !!body.snow;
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

  // ---------- заявки с сайта ----------
  if (parts[1] === 'leads') {
    await privateReady();
    const leads = await getJson('leads.json', [], S3P);
    if (method === 'POST' && !parts[2]) {
      if (body.website) return [201, { ok: true }]; // ловушка для ботов
      const lead = { id: id8(), name: str(body.name, 80), phone: str(body.phone, 40), route: str(body.route, 120), car: str(body.car, 120),
        comment: str(body.comment, 1000), status: 'new', createdAt: Date.now() };
      if (!lead.phone || lead.phone.replace(/\D/g, '').length < 6) throw httpError(400, 'Укажите телефон');
      const recent = leads.filter(l => l.phone === lead.phone && Date.now() - l.createdAt < 60e3);
      if (recent.length) return [201, { ok: true }];
      leads.unshift(lead); await putJson('leads.json', leads.slice(0, 1000), S3P);
      return [201, { ok: true }];
    }
    if (!isAuthed(headers)) throw httpError(401, 'Нужно войти в кабинет');
    if (method === 'GET') return [200, { leads }];
    const i = leads.findIndex(l => l.id === parts[2]);
    if (i === -1) throw httpError(404, 'Заявка не найдена');
    if (method === 'PUT') { leads[i].status = ['new', 'work', 'done'].includes(body.status) ? body.status : leads[i].status; leads[i].note = str(body.note ?? leads[i].note, 500); }
    else if (method === 'DELETE') leads.splice(i, 1);
    else throw httpError(405, 'Метод не поддерживается');
    await putJson('leads.json', leads, S3P);
    return [200, { leads }];
  }

  // ---------- реквизиты компании (для CMR и договоров) ----------
  if (parts[1] === 'settings') {
    if (!isAuthed(headers)) throw httpError(401, 'Нужно войти в кабинет');
    await privateReady();
    if (method === 'GET') return [200, cleanSettings(await getJson('settings.json', {}, S3P))];
    if (method !== 'PUT') throw httpError(405, 'Метод не поддерживается');
    const st = cleanSettings(body); await putJson('settings.json', st, S3P);
    return [200, st];
  }

  // ---------- заказы и документы ----------
  if (parts[1] === 'orders' || parts[1] === 'docs') {
    if (!isAuthed(headers)) throw httpError(401, 'Нужно войти в кабинет');
    await privateReady();
    const orders = await getJson('orders.json', [], S3P);
    const save = () => putJson('orders.json', orders, S3P);
    if (parts[1] === 'orders') {
      const oid = parts[2];
      if (method === 'GET' && !oid) return [200, { orders }];
      if (method === 'POST' && !oid) {
        const o = cleanOrder(body);
        o.id = id8(); o.no = orders.reduce((m, x) => Math.max(m, x.no || 0), 0) + 1; o.docs = [];
        o.createdAt = o.updatedAt = Date.now();
        orders.unshift(o); await save();
        return [201, { order: o }];
      }
      const i = orders.findIndex(o => o.id === oid);
      if (i === -1) throw httpError(404, 'Заказ не найден');
      if (method === 'PUT') { orders[i] = { ...cleanOrder(body, orders[i]), updatedAt: Date.now() }; await save(); return [200, { order: orders[i] }]; }
      if (method === 'DELETE') {
        const [o] = orders.splice(i, 1); await save();
        for (const d of o.docs || []) await delObj(d.key, S3P);
        return [200, { ok: true }];
      }
      throw httpError(405, 'Метод не поддерживается');
    }
    // /api/docs/<orderId>[/<docId>]
    const o = orders.find(x => x.id === parts[2]);
    if (!o) throw httpError(404, 'Заказ не найден');
    o.docs ||= [];
    if (method === 'POST' && !parts[3]) {
      const m = /^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(body.data || ''));
      if (!m) throw httpError(400, 'Не удалось прочитать файл');
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length || buf.length > MAX_DOC_BYTES) throw httpError(400, 'Файл больше 2,5 МБ — уменьшите или сожмите его');
      if (o.docs.length >= 50) throw httpError(400, 'Не больше 50 файлов в заказе');
      const name = str(body.name, 120).replace(/[\\/:*?"<>|]/g, '_') || 'файл';
      const doc = { id: id8(), name, type: m[1], size: buf.length, kind: str(body.kind, 40), at: Date.now() };
      doc.key = `docs/${o.id}/${doc.id}`;
      await putObj(doc.key, buf, m[1], false, S3P);
      o.docs.push(doc); await save();
      return [201, { order: o }];
    }
    const d = o.docs.find(x => x.id === parts[3]);
    if (!d) throw httpError(404, 'Файл не найден');
    if (method === 'GET') {
      const r = await fetch(S3P + '/' + d.key, { headers: auth() });
      if (!r.ok) throw httpError(404, 'Файл не найден');
      return [200, Buffer.from(await r.arrayBuffer()), d.type];
    }
    if (method === 'DELETE') { o.docs = o.docs.filter(x => x !== d); await save(); await delObj(d.key, S3P); return [200, { order: o }]; }
    throw httpError(405, 'Метод не поддерживается');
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
    'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Avtovoz-Token', 'Access-Control-Max-Age': '86400' });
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
    const [status, data, type] = await route(method, path, headers, body);
    if (Buffer.isBuffer(data)) return { statusCode: status, headers: { ...out, 'Content-Type': type || 'application/octet-stream' }, body: data.toString('base64'), isBase64Encoded: true };
    return reply(status, data);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    return reply(status, { error: status === 500 ? 'Ошибка сервера: ' + err.message : err.message });
  }
};
