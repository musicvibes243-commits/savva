// Откуда сайт берёт данные.
// 1) Кабинет в Яндекс Облаке: ссылка на функцию (https://functions.yandexcloud.net/...).
// 2) Если ссылки нет — Google Таблица (SHEET_ID — код из ссылки на таблицу).
window.AVTOVOZ_FN = 'https://functions.yandexcloud.net/d4endb9vbfsq9e4d0i26';
window.AVTOVOZ_BUCKET = 'dst-logistic-avtovoz312';
window.SHEET_ID = '1bBXC9U9NoVz2Czurn9cXSeYaT7gl6aFpcwMBBvHPOsQ';

window.AVTOVOZ_URL = p => window.AVTOVOZ_FN + '?path=' + encodeURIComponent(p);
window.AVTOVOZ_PHOTO = n => /^https?:/.test(n) ? n : 'https://storage.yandexcloud.net/' + window.AVTOVOZ_BUCKET + '/photos/' + encodeURIComponent(n);
