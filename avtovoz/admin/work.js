// Кабинет DST‑Logistic: заявки, заказы и документы, реквизиты, адреса, тексты, отзывы, вопросы.
(() => {
const { api, toast, esc } = window.CAB;
const $ = s => document.querySelector(s);
const CUR = { USD: '$', RUB: '₽', KGS: 'сом' };
const STAGES = [['request', 'Заявка'], ['loading', 'Погрузка'], ['transit', 'В пути'], ['border', 'Граница'], ['delivered', 'Доставлено'], ['canceled', 'Отменён']];
const STAGE = Object.fromEntries(STAGES);
const money = (n, c) => n != null ? n.toLocaleString('ru-RU') + ' ' + CUR[c || 'USD'] : '';
const date = t => new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const dmy = s => s ? s.split('-').reverse().join('.') : '';
const digits = s => String(s || '').replace(/\D/g, '');
const fail = (el, err) => { $(el).textContent = err.message === 'Failed to fetch' ? 'Нет связи с сервером. Попробуйте ещё раз.' : err.message; };
let started = false;

// ================= ЗАЯВКИ =================
let leads = [];
async function loadLeads() {
  try { leads = (await api('/api/leads')).leads; renderLeads(); } catch (e) { toast(e.message); }
}
function renderLeads() {
  const n = leads.filter(l => l.status === 'new').length;
  $('#leadCnt').textContent = n; $('#leadCnt').classList.toggle('hidden', !n);
  $('#leadEmpty').classList.toggle('hidden', leads.length > 0);
  $('#leadList').innerHTML = leads.map(l => `
    <div class="lead ${l.status}" data-id="${l.id}">
      <div><b>${esc(l.name || 'Без имени')}</b> · <a href="tel:+${digits(l.phone)}">${esc(l.phone)}</a>
        <div class="meta">${[l.route, l.car].filter(Boolean).map(esc).join(' · ') || '—'}${l.comment ? '<br>' + esc(l.comment) : ''}</div>
        <div class="meta" style="opacity:.6">${date(l.createdAt)}</div></div>
      <div class="acts">
        <a class="btn btn--ghost btn--sm" target="_blank" rel="noopener" href="https://wa.me/${digits(l.phone)}">WhatsApp</a>
        <select data-st><option value="new"${l.status === 'new' ? ' selected' : ''}>Новая</option><option value="work"${l.status === 'work' ? ' selected' : ''}>В работе</option><option value="done"${l.status === 'done' ? ' selected' : ''}>Обработана</option></select>
        <button class="btn btn--sm" data-mk>Создать заказ</button>
        <button class="btn btn--danger btn--sm" data-rm>✕</button>
      </div>
    </div>`).join('');
}
$('#leadList').addEventListener('change', async e => {
  const row = e.target.closest('[data-id]'); if (!row || !e.target.matches('[data-st]')) return;
  try { leads = (await api('/api/leads/' + row.dataset.id, { method: 'PUT', body: JSON.stringify({ status: e.target.value }) })).leads; renderLeads(); } catch (err) { toast(err.message); }
});
$('#leadList').addEventListener('click', async e => {
  const row = e.target.closest('[data-id]'); if (!row) return;
  const l = leads.find(x => x.id === row.dataset.id);
  if (e.target.closest('[data-rm]')) {
    if (!confirm('Удалить заявку?')) return;
    try { leads = (await api('/api/leads/' + l.id, { method: 'DELETE' })).leads; renderLeads(); } catch (err) { toast(err.message); }
  }
  if (e.target.closest('[data-mk]')) {
    const [from, to] = String(l.route || '').split(/\s*→\s*/);
    document.querySelector('.tab[data-tab="orders"]').click();
    openOrder(null, { client: l.name, phone: l.phone, from: from || '', to: to || '', notes: l.comment || '', cars: l.car ? [{ car: l.car, vin: '', plate: '', color: '' }] : [] });
    if (l.status === 'new') api('/api/leads/' + l.id, { method: 'PUT', body: JSON.stringify({ status: 'work' }) }).then(r => { leads = r.leads; renderLeads(); }).catch(() => {});
  }
});
$('#leadsReload').onclick = loadLeads;

// ================= ЗАКАЗЫ =================
let orders = [], ord = null, ordCars = [], stageFilter = 'active', settings = {};
const OF = ['stage', 'loadDate', 'unloadDate', 'client', 'phone', 'price', 'currency', 'from', 'to', 'paid', 'sender', 'receiver', 'driver', 'driverPhone', 'driverPassport', 'truck', 'trailer', 'docsAttached', 'notes'];
$('#ordForm').stage.innerHTML = STAGES.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
$('#ordStages').innerHTML = [['active', 'В работе'], ...STAGES, ['all', 'Все']].map(([v, t]) => `<button type="button" class="chip${v === 'active' ? ' on' : ''}" data-s="${v}">${t}</button>`).join('');
$('#ordStages').onclick = e => { const b = e.target.closest('[data-s]'); if (!b) return; stageFilter = b.dataset.s; $$chips(); renderOrders(); };
const $$chips = () => document.querySelectorAll('#ordStages .chip').forEach(c => c.classList.toggle('on', c.dataset.s === stageFilter));
$('#ordSearch').oninput = renderOrders;

async function loadOrders() {
  try { orders = (await api('/api/orders')).orders; renderOrders(); fillAc(); } catch (e) { toast(e.message); }
  try { settings = await api('/api/settings'); fillReq(); } catch {}
}
function renderOrders() {
  const q = $('#ordSearch').value.trim().toLowerCase();
  const list = orders.filter(o => {
    if (stageFilter === 'active' && ['delivered', 'canceled'].includes(o.stage)) return false;
    if (!['active', 'all'].includes(stageFilter) && o.stage !== stageFilter) return false;
    if (!q) return true;
    return [o.no, o.client, o.phone, o.from, o.to, o.driver, o.truck, ...(o.cars || []).flatMap(c => [c.car, c.vin, c.plate])].join(' ').toLowerCase().includes(q);
  });
  const active = orders.filter(o => !['delivered', 'canceled'].includes(o.stage)).length;
  $('#ordTitle').textContent = orders.length ? `Заказы · в работе ${active}` : 'Заказы';
  $('#ordEmpty').classList.toggle('hidden', orders.length > 0);
  $('#ordList').innerHTML = list.map(o => {
    const debt = o.price != null && (o.paid || 0) < o.price;
    return `<div class="ord" data-id="${o.id}">
      <div><b>№${o.no} · ${esc(o.client || 'Без клиента')}</b>${o.phone ? ' · ' + esc(o.phone) : ''}
        <div class="meta">${[o.from && o.to ? esc(o.from) + ' → ' + esc(o.to) : '', (o.cars || []).map(c => esc(c.car)).filter(Boolean).join(', '), o.loadDate ? 'погрузка ' + dmy(o.loadDate) : ''].filter(Boolean).join(' · ')}</div>
        ${o.price != null ? `<div class="pay ${debt ? 'debt' : ''}">${money(o.price, o.currency)} · ${debt ? 'оплачено ' + money(o.paid || 0, o.currency) : 'оплачено полностью'}</div>` : ''}
      </div>
      <div style="text-align:right"><span class="st ${o.stage}">${STAGE[o.stage]}</span>${(o.docs || []).length ? `<div class="meta" style="margin-top:6px">📎 ${o.docs.length}</div>` : ''}</div>
    </div>`;
  }).join('') || (orders.length ? '<p style="padding:20px 0">Ничего не найдено.</p>' : '');
}
$('#ordList').onclick = e => { const r = e.target.closest('[data-id]'); if (r) openOrder(orders.find(o => o.id === r.dataset.id)); };

// подсказки из прошлых заказов: постоянные клиенты, водители, тягачи
const AC = {
  client: { el: '#acClient', copy: ['phone', 'sender', 'receiver'] },
  driver: { el: '#acDriver', copy: ['driverPhone', 'driverPassport', 'truck', 'trailer'] },
  truck: { el: '#acTruck', copy: ['trailer'] },
  trailer: { el: '#acTrailer', copy: [] },
};
function fillAc() {
  for (const [k, a] of Object.entries(AC)) {
    const seen = new Set();
    $(a.el).innerHTML = orders.map(o => (o[k] || '').trim()).filter(v => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase())).map(v => `<option value="${esc(v)}">`).join('');
  }
}
for (const [k, a] of Object.entries(AC)) {
  $('#ordForm')[k].addEventListener('change', e => {
    const v = e.target.value.trim().toLowerCase(); if (!v) return;
    const prev = orders.find(o => (o[k] || '').trim().toLowerCase() === v); if (!prev) return;
    const f = $('#ordForm');
    for (const c of a.copy) if (!f[c].value && prev[c]) f[c].value = prev[c];
  });
}
function openOrder(o, preset) {
  ord = o; const f = $('#ordForm'); f.reset();
  const src = o || preset || {};
  for (const k of OF) if (src[k] != null) f[k].value = src[k];
  if (!o && !src.stage) f.stage.value = 'request';
  ordCars = (src.cars || []).map(c => ({ ...c })); if (!ordCars.length) ordCars.push({ car: '', vin: '', plate: '', color: '' });
  renderCars(); renderDocs();
  $('#ordFormTitle').textContent = o ? `Заказ №${o.no}` : 'Новый заказ';
  $('#ordDel').classList.toggle('hidden', !o);
  $('#ordDocsBox').classList.toggle('hidden', !o);
  $('#ordErr').textContent = '';
  f.classList.remove('hidden'); f.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
const closeOrder = () => { $('#ordForm').classList.add('hidden'); ord = null; };
$('#ordNew').onclick = () => openOrder(null);
$('#ordClose').onclick = closeOrder;

function renderCars() {
  $('#ordCars').innerHTML = ordCars.map((c, i) => `
    <div class="carrow" data-i="${i}">
      <label class="f">Марка, модель<input data-k="car" value="${esc(c.car)}" placeholder="Toyota Camry"></label>
      <label class="f">VIN<input data-k="vin" value="${esc(c.vin)}" maxlength="30" style="text-transform:uppercase" placeholder="17 символов"></label>
      <label class="f">Госномер<input data-k="plate" value="${esc(c.plate)}"></label>
      <label class="f">Цвет<input data-k="color" value="${esc(c.color)}"></label>
      <button type="button" data-rm="${i}" aria-label="Убрать">✕</button>
    </div>`).join('');
}
$('#ordCars').addEventListener('input', e => { const r = e.target.closest('[data-i]'); if (r) ordCars[+r.dataset.i][e.target.dataset.k] = e.target.value; });
$('#ordCars').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { ordCars.splice(+b.dataset.rm, 1); renderCars(); } });
$('#ordAddCar').onclick = () => { if (ordCars.length < 12) { ordCars.push({ car: '', vin: '', plate: '', color: '' }); renderCars(); } };

function formOrder() {
  const f = $('#ordForm'), o = {};
  for (const k of OF) o[k] = f[k].value;
  o.cars = ordCars.filter(c => c.car || c.vin);
  return o;
}
$('#ordForm').onsubmit = async e => {
  e.preventDefault(); const btn = $('#ordSave'); btn.disabled = true; $('#ordErr').textContent = '';
  try {
    const body = JSON.stringify(formOrder());
    const r = ord ? await api('/api/orders/' + ord.id, { method: 'PUT', body }) : await api('/api/orders', { method: 'POST', body });
    const i = orders.findIndex(x => x.id === r.order.id);
    if (i === -1) orders.unshift(r.order); else orders[i] = r.order;
    fillAc();
    toast(ord ? 'Заказ сохранён' : `Заказ №${r.order.no} создан — теперь можно загрузить документы`);
    renderOrders(); openOrder(r.order);
  } catch (err) { fail('#ordErr', err); } finally { btn.disabled = false; }
};
$('#ordDel').onclick = async () => {
  if (!ord || !confirm(`Удалить заказ №${ord.no} вместе со всеми документами?`)) return;
  try { await api('/api/orders/' + ord.id, { method: 'DELETE' }); orders = orders.filter(o => o.id !== ord.id); closeOrder(); renderOrders(); toast('Заказ удалён'); }
  catch (err) { toast(err.message); }
};

// ---- документы ----
const ext = n => (String(n).split('.').pop() || '').slice(0, 4).toUpperCase();
const kb = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' МБ' : Math.max(1, Math.round(b / 1024)) + ' КБ';
function renderDocs() {
  const d = (ord && ord.docs) || [];
  $('#ordDocs').innerHTML = d.length ? d.map(x => `
    <div class="doc" data-d="${x.id}"><span class="ic">${esc(ext(x.name)) || 'ФАЙЛ'}</span>
      <div><b style="color:#fff;font-weight:500">${esc(x.name)}</b><div class="meta" style="font-size:12px">${esc(x.kind || '')} · ${kb(x.size)} · ${date(x.at)}</div></div>
      <div class="acts"><button type="button" class="btn btn--ghost btn--sm" data-open>Открыть</button><button type="button" class="btn btn--danger btn--sm" data-del>✕</button></div>
    </div>`).join('') : '<p class="meta" style="font-size:14px">Документов пока нет.</p>';
}
async function fetchDoc(x) {
  const res = await fetch(window.AVTOVOZ_URL(`/api/docs/${ord.id}/${x.id}`), { headers: { Authorization: 'Bearer ' + localStorage.getItem('avtovoz_token') } });
  if (!res.ok) throw new Error('Не удалось открыть файл');
  return res.blob();
}
$('#ordDocs').addEventListener('click', async e => {
  const row = e.target.closest('[data-d]'); if (!row) return;
  const x = ord.docs.find(d => d.id === row.dataset.d);
  if (e.target.closest('[data-open]')) {
    const w = window.open('', '_blank');
    try {
      const url = URL.createObjectURL(await fetchDoc(x));
      if (w) w.location = url; else { const a = document.createElement('a'); a.href = url; a.download = x.name; a.click(); }
    } catch (err) { if (w) w.close(); toast(err.message); }
  }
  if (e.target.closest('[data-del]')) {
    if (!confirm(`Удалить файл «${x.name}»?`)) return;
    try { const r = await api(`/api/docs/${ord.id}/${x.id}`, { method: 'DELETE' }); syncOrder(r.order); } catch (err) { toast(err.message); }
  }
});
function syncOrder(o) { ord = o; const i = orders.findIndex(x => x.id === o.id); if (i > -1) orders[i] = o; renderDocs(); renderOrders(); }
const readUrl = file => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('Не удалось прочитать ' + file.name)); r.readAsDataURL(file); });
function shrinkImg(file) {
  return new Promise((ok, no) => {
    const u = URL.createObjectURL(file), img = new Image();
    img.onload = () => { const k = Math.min(1, 2000 / Math.max(img.width, img.height)); const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u); ok(c.toDataURL('image/jpeg', 0.85)); };
    img.onerror = () => { URL.revokeObjectURL(u); no(new Error('Не удалось открыть ' + file.name)); };
    img.src = u;
  });
}
$('#docInput').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  for (const [i, file] of files.entries()) {
    try {
      toast(`Загружаем ${i + 1} из ${files.length}: ${file.name}`);
      const isImg = /^image\/(jpeg|png|webp|heic|heif)/.test(file.type);
      if (!isImg && file.size > 2.5 * 1048576) throw new Error(`«${file.name}» больше 2,5 МБ — сожмите его или сфотографируйте`);
      const data = isImg ? await shrinkImg(file) : await readUrl(file);
      const name = isImg ? file.name.replace(/\.\w+$/, '') + '.jpg' : file.name;
      const r = await api('/api/docs/' + ord.id, { method: 'POST', body: JSON.stringify({ name, data: data.replace(/^data:;/, 'data:application/octet-stream;'), kind: $('#docKind').value }) });
      syncOrder(r.order);
    } catch (err) { toast(err.message); }
  }
  toast('Готово');
};

// ---- печать CMR и договора ----
function printDoc(title, body) {
  const w = window.open('', '_blank'); if (!w) { toast('Разрешите всплывающие окна для печати'); return; }
  w.document.write(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    @page{size:A4;margin:10mm}*{box-sizing:border-box}body{font:11px/1.35 Arial,sans-serif;color:#000;margin:0}
    h1{font-size:16px;margin:0 0 6px;text-align:center}h2{font-size:13px;margin:14px 0 6px}
    .cmr{display:grid;grid-template-columns:1fr 1fr;border:1.5px solid #000}
    .b{border:1px solid #000;padding:4px 6px;min-height:52px}.b.w{grid-column:1/-1}.n{font-size:9px;color:#333;display:block;margin-bottom:2px}
    .v{white-space:pre-wrap;font-size:12px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #000;padding:4px;text-align:left;font-size:11px}
    .sig{display:grid;grid-template-columns:1fr 1fr 1fr;gap:0}.sig .b{min-height:80px}.muted{color:#555;font-size:10px;margin-top:8px}
    p{margin:0 0 6px}.bar{position:fixed;top:8px;right:8px}.bar button{font-size:14px;padding:8px 14px}@media print{.bar{display:none}}
  </style></head><body><div class="bar"><button onclick="print()">Печать / PDF</button></div>${body}</body></html>`);
  w.document.close();
}
const v = s => esc(s || '');
$('#ordCmr').onclick = () => {
  const o = { ...formOrder(), no: ord ? ord.no : '' }, s = settings;
  const carrier = [s.company, s.address, s.phone].filter(Boolean).join('\n');
  const goods = o.cars.map((c, i) => `<tr><td>${i + 1}</td><td>Легковой автомобиль ${v(c.car)}</td><td>${v(c.vin)}</td><td>${v(c.plate)}</td><td>${v(c.color)}</td><td>1 шт.</td></tr>`).join('');
  printDoc(`CMR №${o.no}`, `
    <h1>Международная товарно‑транспортная накладная CMR ${o.no ? '№' + o.no : ''}</h1>
    <div class="cmr">
      <div class="b"><span class="n">1. Отправитель (наименование, адрес, страна)</span><div class="v">${v(o.sender)}</div></div>
      <div class="b"><span class="n">16. Перевозчик (наименование, адрес, страна)</span><div class="v">${v(carrier)}</div></div>
      <div class="b"><span class="n">2. Получатель (наименование, адрес, страна)</span><div class="v">${v(o.receiver)}</div></div>
      <div class="b"><span class="n">17. Последующий перевозчик</span><div class="v"></div></div>
      <div class="b"><span class="n">3. Место разгрузки груза</span><div class="v">${v(o.to)}</div></div>
      <div class="b"><span class="n">18. Оговорки и замечания перевозчика</span><div class="v"></div></div>
      <div class="b"><span class="n">4. Место и дата погрузки груза</span><div class="v">${v(o.from)}${o.loadDate ? ', ' + dmy(o.loadDate) : ''}</div></div>
      <div class="b"><span class="n">5. Прилагаемые документы</span><div class="v">${v(o.docsAttached)}</div></div>
      <div class="b w"><span class="n">6–12. Груз: наименование, VIN, госномер, цвет, количество</span>
        <table><tr><th>№</th><th>Наименование</th><th>VIN</th><th>Госномер</th><th>Цвет</th><th>Кол‑во</th></tr>${goods || '<tr><td colspan="6">&nbsp;</td></tr>'}</table>
        <p style="margin-top:4px">Всего мест: ${o.cars.length || '—'}</p></div>
      <div class="b"><span class="n">13. Указания отправителя</span><div class="v"></div></div>
      <div class="b"><span class="n">Транспортное средство</span><div class="v">Тягач: ${v(o.truck)}\nПрицеп: ${v(o.trailer)}\nВодитель: ${v(o.driver)} ${v(o.driverPassport)}</div></div>
      <div class="b"><span class="n">14. Возврат / 15. Условия оплаты</span><div class="v"></div></div>
      <div class="b"><span class="n">21. Составлено в</span><div class="v">${v(s.cmrPlace || o.from)}, ${new Date().toLocaleDateString('ru-RU')}</div></div>
    </div>
    <div class="sig cmr" style="border-top:0">
      <div class="b"><span class="n">22. Подпись и печать отправителя</span></div>
      <div class="b"><span class="n">23. Подпись и печать перевозчика</span></div>
      <div class="b"><span class="n">24. Груз получен: подпись и печать получателя</span></div>
    </div>
    <p class="muted">Документ заполнен из кабинета DST‑Logistic. Проверьте данные перед подписанием.</p>`);
};
$('#ordContract').onclick = () => {
  const o = { ...formOrder(), no: ord ? ord.no : '' }, s = settings;
  const cars = o.cars.map((c, i) => `<tr><td>${i + 1}</td><td>${v(c.car)}</td><td>${v(c.vin)}</td><td>${v(c.plate)}</td></tr>`).join('');
  printDoc(`Договор №${o.no}`, `
    <h1>Договор‑заявка на перевозку автомобиля ${o.no ? '№' + o.no : ''}</h1>
    <p style="text-align:right">${v(s.cmrPlace || 'г. Бишкек')}, ${new Date().toLocaleDateString('ru-RU')}</p>
    <p><b>Перевозчик:</b> ${v(s.company || 'DST‑Logistic')}${s.inn ? ', ИНН ' + v(s.inn) : ''}${s.director ? ', в лице ' + v(s.director) : ''}.</p>
    <p><b>Заказчик:</b> ${v(o.client)}${o.phone ? ', тел. ' + v(o.phone) : ''}.</p>
    <h2>1. Предмет договора</h2>
    <p>Перевозчик обязуется доставить автомобиль(и) Заказчика по маршруту <b>${v(o.from)} → ${v(o.to)}</b>, а Заказчик — оплатить перевозку.</p>
    <table><tr><th>№</th><th>Автомобиль</th><th>VIN</th><th>Госномер</th></tr>${cars || '<tr><td colspan="4">&nbsp;</td></tr>'}</table>
    <h2>2. Сроки</h2><p>Дата погрузки: ${dmy(o.loadDate) || '________'}. Ориентировочная дата выгрузки: ${dmy(o.unloadDate) || '________'}.</p>
    <h2>3. Стоимость и оплата</h2><p>Стоимость перевозки: <b>${o.price ? v(Number(o.price).toLocaleString('ru-RU') + ' ' + CUR[o.currency]) : '________'}</b>. Оплачено: ${o.paid ? v(Number(o.paid).toLocaleString('ru-RU') + ' ' + CUR[o.currency]) : '________'}.</p>
    <h2>4. Обязанности сторон</h2>
    <p>Перевозчик обеспечивает сохранность автомобиля с момента погрузки до выдачи получателю, фото‑ и видеофиксацию при погрузке по желанию Заказчика.</p>
    <p>Заказчик передаёт автомобиль с документами, без личных вещей и посторонних грузов, и своевременно оплачивает перевозку.</p>
    <p>Автомобиль принимается и выдаётся по акту с отметкой о внешнем состоянии.</p>
    <h2>5. Реквизиты и подписи</h2>
    <div class="sig cmr"><div class="b"><span class="n">Перевозчик</span><div class="v">${v([s.company, s.address, s.bank, s.phone].filter(Boolean).join('\n'))}\n\n_____________ / ${v(s.director)}</div></div>
      <div class="b"><span class="n">Заказчик</span><div class="v">${v(o.client)}\n${v(o.phone)}\n\n\n_____________</div></div><div class="b"><span class="n">Получатель</span><div class="v">${v(o.receiver)}\n\n_____________</div></div></div>
    <p class="muted">Типовой договор. Если у вас есть свой шаблон договора — его можно подставить сюда.</p>`);
};

// ================= РЕКВИЗИТЫ =================
const RQ = ['company', 'inn', 'address', 'bank', 'director', 'phone', 'email', 'cmrPlace'];
function fillReq() { const f = $('#reqForm'); for (const k of RQ) f[k].value = settings[k] || ''; }
$('#reqForm').onsubmit = async e => {
  e.preventDefault(); const f = e.target, body = {}; for (const k of RQ) body[k] = f[k].value; $('#reqErr').textContent = '';
  try { settings = await api('/api/settings', { method: 'PUT', body: JSON.stringify(body) }); toast('Реквизиты сохранены'); } catch (err) { fail('#reqErr', err); }
};

// ================= САЙТ: адреса, тексты, отзывы, вопросы =================
let site = {};
async function loadSite2() {
  try { site = await api('/api/site'); } catch (e) { toast(e.message); return; }
  offices = (site.offices || []).map(o => ({ ...o })); renderEd('off');
  reviews = (site.reviews || []).map(o => ({ ...o })); renderEd('rev');
  faq = (site.faq || []).map(o => ({ ...o })); renderEd('faq');
  const f = $('#textsForm'), t = site.texts || {};
  f.heroLead.value = t.heroLead || ''; f.aboutLead.value = t.aboutLead || ''; f.contactLead.value = t.contactLead || ''; f.snow.checked = site.snow !== false;
}
async function savePart(part, errEl, msg) {
  $(errEl).textContent = '';
  try { site = await api('/api/site', { method: 'PUT', body: JSON.stringify(part) }); toast(msg); return true; } catch (err) { fail(errEl, err); return false; }
}
let offices = [], reviews = [], faq = [];
const ED = {
  off: { list: () => offices, el: '#offList', blank: { title: '', address: '' }, cls: '',
    row: (o, i) => `<label class="f">Название<input data-k="title" value="${esc(o.title)}" placeholder="Офис в Бишкеке"></label>
      <label class="f">Адрес<input data-k="address" value="${esc(o.address)}"></label><button type="button" class="rowx" data-rm="${i}">✕</button>` },
  rev: { list: () => reviews, el: '#revList', blank: { name: '', city: '', text: '', rating: 5 }, cls: 'rev',
    row: (o, i) => `<label class="f">Имя<input data-k="name" value="${esc(o.name)}"></label><label class="f">Город / маршрут<input data-k="city" value="${esc(o.city)}"></label>
      <label class="f">Оценка<select data-k="rating">${[5, 4, 3].map(n => `<option${+o.rating === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label><button type="button" class="rowx" data-rm="${i}">✕</button>
      <label class="f wide">Отзыв<textarea data-k="text" style="min-height:70px">${esc(o.text)}</textarea></label>` },
  faq: { list: () => faq, el: '#faqList', blank: { q: '', a: '' }, cls: 'faq',
    row: (o, i) => `<label class="f">Вопрос<input data-k="q" value="${esc(o.q)}"></label><button type="button" class="rowx" data-rm="${i}">✕</button>
      <label class="f wide">Ответ<textarea data-k="a" style="min-height:70px">${esc(o.a)}</textarea></label>` },
};
function renderEd(k) {
  const d = ED[k], L = d.list();
  $(d.el).innerHTML = L.length ? L.map((o, i) => `<div class="ed ${d.cls}" data-i="${i}">${d.row(o, i)}</div>`).join('') : '<p class="meta" style="padding:10px 0">Пока пусто — нажмите «Добавить».</p>';
}
for (const k of Object.keys(ED)) {
  const d = ED[k];
  $(d.el).addEventListener('input', e => { const r = e.target.closest('[data-i]'); if (r && e.target.dataset.k) d.list()[+r.dataset.i][e.target.dataset.k] = e.target.value; });
  $(d.el).addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { d.list().splice(+b.dataset.rm, 1); renderEd(k); } });
}
$('#offAdd').onclick = () => { offices.push({ ...ED.off.blank }); renderEd('off'); };
$('#revAdd').onclick = () => { reviews.unshift({ ...ED.rev.blank }); renderEd('rev'); };
$('#faqAdd').onclick = () => { faq.push({ ...ED.faq.blank }); renderEd('faq'); };
$('#offSave').onclick = async () => { if (await savePart({ offices }, '#offErr', 'Адреса сохранены — уже на сайте')) { offices = site.offices.map(o => ({ ...o })); renderEd('off'); } };
$('#revSave').onclick = async () => { if (await savePart({ reviews }, '#revErr', 'Отзывы сохранены — уже на сайте')) { reviews = site.reviews.map(o => ({ ...o })); renderEd('rev'); } };
$('#faqSave').onclick = async () => { if (await savePart({ faq }, '#faqErr', 'Вопросы сохранены — уже на сайте')) { faq = site.faq.map(o => ({ ...o })); renderEd('faq'); } };
$('#textsForm').onsubmit = async e => {
  e.preventDefault(); const f = e.target;
  await savePart({ texts: { heroLead: f.heroLead.value, aboutLead: f.aboutLead.value, contactLead: f.contactLead.value }, snow: f.snow.checked }, '#textsErr', 'Сохранено — уже на сайте');
};

function start() { if (started) return; started = true; loadLeads(); loadOrders(); loadSite2(); setInterval(() => { if (document.visibilityState === 'visible') loadLeads(); }, 60000); }
addEventListener('cab:login', start);
if (window.CAB.authed()) start();
})();
