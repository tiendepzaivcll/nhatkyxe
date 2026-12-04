/**
 * GarageLog - Cập nhật giá bán lẻ xăng dầu Petrolimex (Vùng 1 & Vùng 2)
 * Hỗ trợ chạy trực tiếp trên Android (CapacitorHttp) và qua proxy /api/fuel-prices khi chạy local server.
 */
const FUEL_PRICE_KEY = 'garagelog_fuel_prices_v1';
const FUEL_PRICE_URL = 'https://webgia.com/gia-xang-dau/petrolimex/';
const FUEL_PRICE_TTL_MS = 3 * 60 * 60 * 1000; // 3 giờ tự làm mới 1 lần

let fuelPriceState = {
  zone: 1, // 1 = Vùng 1, 2 = Vùng 2
  selectedKey: 'ron95_v',
  perVehicleKey: {}, // { [vehicleId]: key }
  updatedText: '',
  fetchedAt: null,
  source: 'Petrolimex',
  items: []
};
let fuelPriceFetching = false;
let fuelPriceLastError = null;

function loadFuelPriceState() {
  try {
    const raw = localStorage.getItem(FUEL_PRICE_KEY);
    if (raw) fuelPriceState = { ...fuelPriceState, ...JSON.parse(raw) };
  } catch (e) {
    console.warn('loadFuelPriceState error', e);
  }
}

function saveFuelPriceState() {
  try {
    localStorage.setItem(FUEL_PRICE_KEY, JSON.stringify(fuelPriceState));
  } catch (e) {
    console.warn('saveFuelPriceState error', e);
  }
}

function parseVnFuelNumber(text) {
  const digits = String(text || '').replace(/[^\d]/g, '');
  if (!digits) return 0;
  const n = parseInt(digits, 10);
  return isFinite(n) ? n : 0;
}

function makeFuelKeyAndShortName(name) {
  const s = String(name || '').toLowerCase();
  if (s.includes('95')) {
    const isLevel5 = s.includes('mức 5') || s.includes('-v') || /\b95\s*v\b/.test(s);
    return isLevel5
      ? { key: 'ron95_v', shortName: 'RON 95-V', isDiesel: false }
      : { key: 'ron95_iii', shortName: 'RON 95-III', isDiesel: false };
  }
  if (s.includes('92') || s.includes('e5')) {
    return { key: 'e5_ron92', shortName: 'E5 RON 92', isDiesel: false };
  }
  if (s.includes('do') || s.includes('diesel')) {
    const isLevel5 = s.includes('0,001') || s.includes('0.001') || s.includes('mức 5') || s.includes('-v');
    return isLevel5
      ? { key: 'do_v', shortName: 'Dầu DO-V', isDiesel: true }
      : { key: 'do_ii', shortName: 'Dầu DO-II', isDiesel: true };
  }
  if (s.includes('hỏa') || s.includes('lửa')) {
    return { key: 'kerosene', shortName: 'Dầu hỏa', isDiesel: true };
  }
  return { key: s.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'fuel', shortName: name, isDiesel: false };
}

function stripHtmlTags(str) {
  return String(str || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseFuelPricesHtml(html) {
  const s = String(html || '');
  const timeMatch = s.match(/Cập nhật lúc\s*([\d:]+\s+[\d/]+)/i) || s.match(/mới nhất vào lúc\s*(?:<[^>]+>)*([\d:]+\s+[\d/]+)/i);
  const updatedText = timeMatch ? timeMatch[1].trim() : '';

  const tableMatch = s.match(/<table[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/i);
  if (!tableMatch) throw new Error('Không tìm thấy bảng giá xăng dầu.');

  const tbody = tableMatch[1];
  const rowMatches = tbody.match(/<tr[\s\S]*?<\/tr>/gi) || [];
  const items = [];
  const seenKeys = {};

  rowMatches.forEach(tr => {
    const thMatch = tr.match(/<th[^>]*>([\s\S]*?)<\/th>/i);
    const tds = tr.match(/<td[^>]*>([\s\S]*?)<\/td>/gi) || [];
    if (!thMatch || tds.length < 2) return;

    const name = stripHtmlTags(thMatch[1]);
    const zone1 = parseVnFuelNumber(stripHtmlTags(tds[0]));
    const zone2 = parseVnFuelNumber(stripHtmlTags(tds[1]));
    if (!name || zone1 < 5000 || zone1 > 100000) return;

    const meta = makeFuelKeyAndShortName(name);
    let key = meta.key;
    if (seenKeys[key]) key = `${key}_${items.length}`;
    seenKeys[key] = true;

    items.push({
      key,
      name,
      shortName: meta.shortName,
      isDiesel: meta.isDiesel,
      zone1,
      zone2: zone2 >= 5000 ? zone2 : zone1
    });
  });

  if (items.length < 2) throw new Error('Dữ liệu bảng giá không đầy đủ.');
  return { updatedText, items, source: 'Petrolimex' };
}

async function fetchRawFuelHtml() {
  const cap = window.Capacitor;
  const isNative = cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform();

  if (isNative && cap.Plugins && cap.Plugins.CapacitorHttp) {
    const res = await cap.Plugins.CapacitorHttp.request({
      url: FUEL_PRICE_URL,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml'
      },
      responseType: 'text',
      connectTimeout: 15000,
      readTimeout: 20000
    });
    if (res.status < 200 || res.status >= 400) {
      throw new Error('HTTP ' + res.status);
    }
    return typeof res.data === 'string' ? res.data : String(res.data || '');
  }

  // GitHub Pages (bản iPhone): đọc thẳng fuel-prices.json do GitHub Actions cập nhật mỗi 3 giờ
  const isStaticHost = typeof location !== 'undefined' && /github\.io$/i.test(location.hostname || '');
  if (isStaticHost) {
    const jsonRes = await fetch('./fuel-prices.json?t=' + Date.now());
    if (!jsonRes.ok) throw new Error('HTTP ' + jsonRes.status);
    const json = await jsonRes.json();
    if (json && json.items && json.items.length) return json;
    throw new Error('Dữ liệu giá xăng trống.');
  }

  // Web/iOS PWA: try local/edge proxy (/api/fuel-prices) first
  try {
    const proxyRes = await fetch('./api/fuel-prices');
    if (proxyRes.ok) {
      const json = await proxyRes.json();
      if (json && json.ok && json.html) return json.html;
      if (json && json.ok && json.items) return json;
    }
  } catch (e) { /* fallback */ }

  // Direct fetch (if CORS allowed)
  try {
    const res = await fetch(FUEL_PRICE_URL);
    if (res.ok) return await res.text();
  } catch (e) { /* fallback */ }

  // Static host fallback (GitHub Pages: fuel-prices.json updated by GitHub Actions)
  try {
    const jsonRes = await fetch('./fuel-prices.json?t=' + Date.now());
    if (jsonRes.ok) {
      const json = await jsonRes.json();
      if (json && json.items && json.items.length) return json;
    }
  } catch (e) { /* fallback */ }

  // Last-resort public CORS proxy
  const fallbackRes = await fetch('https://api.allorigins.win/raw?url=' + encodeURIComponent(FUEL_PRICE_URL));
  if (!fallbackRes.ok) throw new Error('HTTP ' + fallbackRes.status);
  return await fallbackRes.text();
}

async function refreshFuelPrices(manual = false) {
  if (fuelPriceFetching) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (manual) showToast('Không có mạng – đang dùng giá xăng đã lưu.');
    return false;
  }

  fuelPriceFetching = true;
  fuelPriceLastError = null;
  renderFuelPriceWidget();
  renderModalFuelPriceChips();

  try {
    const raw = await fetchRawFuelHtml();
    const parsed = typeof raw === 'string' ? parseFuelPricesHtml(raw) : raw;
    fuelPriceState.items = parsed.items;
    fuelPriceState.updatedText = parsed.updatedText || formatFuelSyncTime(new Date().toISOString());
    fuelPriceState.fetchedAt = new Date().toISOString();
    fuelPriceState.source = parsed.source || 'Petrolimex';
    saveFuelPriceState();

    // If add-entry modal is open, refresh price input if user hasn't typed custom
    const modal = document.getElementById('modal-add-entry');
    if (modal && modal.classList.contains('active')) {
      applySelectedFuelPriceToInput(false);
    }

    if (manual) showToast(`Đã cập nhật giá xăng dầu Petrolimex (${fuelPriceState.updatedText}) ⛽`);
    return true;
  } catch (e) {
    console.warn('refreshFuelPrices error:', e);
    fuelPriceLastError = (e && e.message) ? e.message : String(e);
    if (manual) showToast('Không lấy được giá xăng mới: ' + fuelPriceLastError, 3500);
    return false;
  } finally {
    fuelPriceFetching = false;
    renderFuelPriceWidget();
    renderModalFuelPriceChips();
  }
}

function formatFuelSyncTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function getActiveFuelKey() {
  const v = typeof getActiveVehicle === 'function' ? getActiveVehicle() : null;
  if (v && fuelPriceState.perVehicleKey && fuelPriceState.perVehicleKey[v.id]) {
    return fuelPriceState.perVehicleKey[v.id];
  }
  return fuelPriceState.selectedKey || 'ron95_v';
}

function getFuelItemPrice(item) {
  if (!item) return 0;
  return fuelPriceState.zone === 2 ? item.zone2 : item.zone1;
}

function getSelectedFuelPrice() {
  const items = fuelPriceState.items || [];
  if (!items.length) return null;
  const key = getActiveFuelKey();
  const found = items.find(x => x.key === key) || items[0];
  return found ? { item: found, price: getFuelItemPrice(found) } : null;
}

function selectFuelType(key, fromModal = false) {
  fuelPriceState.selectedKey = key;
  const v = typeof getActiveVehicle === 'function' ? getActiveVehicle() : null;
  if (v) {
    if (!fuelPriceState.perVehicleKey) fuelPriceState.perVehicleKey = {};
    fuelPriceState.perVehicleKey[v.id] = key;
  }
  saveFuelPriceState();
  renderFuelPriceWidget();
  renderModalFuelPriceChips();

  const sel = getSelectedFuelPrice();
  if (sel) {
    if (fromModal) {
      applySelectedFuelPriceToInput(true);
    }
    showToast(`${sel.item.shortName} (Vùng ${fuelPriceState.zone}): ${formatNumber(sel.price)} ₫/L`);
  }
}

function toggleFuelZone() {
  fuelPriceState.zone = fuelPriceState.zone === 1 ? 2 : 1;
  saveFuelPriceState();
  renderFuelPriceWidget();
  renderModalFuelPriceChips();

  const modal = document.getElementById('modal-add-entry');
  if (modal && modal.classList.contains('active')) {
    applySelectedFuelPriceToInput(true);
  }
  const sel = getSelectedFuelPrice();
  if (sel) {
    showToast(`Đã chuyển Vùng ${fuelPriceState.zone} · ${sel.item.shortName}: ${formatNumber(sel.price)} ₫/L`);
  }
}

function applySelectedFuelPriceToInput(force = true) {
  const input = document.getElementById('fuel-price');
  if (!input) return;
  const sel = getSelectedFuelPrice();
  if (!sel || !sel.price) return;
  if (force || !input.value || input.dataset.autoFilled === '1') {
    input.value = sel.price;
    input.dataset.autoFilled = '1';
    if (typeof handleFuelTotalChange === 'function') handleFuelTotalChange();
  }
}

function renderFuelPriceWidget() {
  const box = document.getElementById('fuel-price-widget');
  if (!box) return;

  const items = fuelPriceState.items || [];
  const activeKey = getActiveFuelKey();
  const zoneLabel = `Vùng ${fuelPriceState.zone}`;
  const updated = fuelPriceState.updatedText
    ? `Kỳ ${fuelPriceState.updatedText}`
    : (fuelPriceState.fetchedAt ? formatFuelSyncTime(fuelPriceState.fetchedAt) : 'Chưa cập nhật');

  let bodyHtml = '';
  if (fuelPriceFetching && !items.length) {
    bodyHtml = `<div style="font-size: 0.75rem; color: var(--text-muted); padding: 6px 0;">⏳ Đang tải bảng giá Petrolimex mới nhất...</div>`;
  } else if (!items.length) {
    bodyHtml = `<div style="font-size: 0.74rem; color: var(--text-muted); padding: 4px 0;">${fuelPriceLastError ? '⚠️ ' + fuelPriceLastError + ' · ' : ''}Bấm <b>🔄 Cập nhật</b> để tải bảng giá xăng dầu Petrolimex hôm nay.</div>`;
  } else {
    bodyHtml = `<div class="fuel-price-grid">` + items.map(it => {
      const price = getFuelItemPrice(it);
      const isActive = it.key === activeKey;
      const icon = it.isDiesel ? '🛢️' : '⛽';
      return `
        <button type="button" class="fuel-price-chip ${isActive ? 'active' : ''}" onclick="selectFuelType('${it.key}', false)" title="${it.name}">
          <span class="fuel-chip-name">${icon} ${it.shortName}</span>
          <span class="fuel-chip-val digital">${formatNumber(price)} ₫</span>
        </button>
      `;
    }).join('') + `</div>`;
  }

  box.innerHTML = `
    <div class="fuel-widget-header">
      <div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
        <span style="font-size: 0.78rem; font-weight: 700; color: var(--text-main);">⛽ Giá xăng dầu Petrolimex</span>
      </div>
      <div style="display: flex; align-items: center; gap: 6px;">
        <button type="button" class="fuel-mini-btn" onclick="toggleFuelZone()" title="Đổi Vùng 1 / Vùng 2">${zoneLabel}</button>
        <button type="button" class="fuel-mini-btn" onclick="refreshFuelPrices(true)" ${fuelPriceFetching ? 'disabled' : ''} title="Cập nhật giá mới nhất">
          ${fuelPriceFetching ? '⏳' : '🔄'}
        </button>
      </div>
    </div>
    ${bodyHtml}
    <div class="fuel-widget-foot">
      <span>${updated}</span>
      <span>Chạm loại nhiên liệu để đặt mặc định</span>
    </div>
  `;
}

function renderModalFuelPriceChips() {
  const wrap = document.getElementById('modal-fuel-price-chips');
  if (!wrap) return;
  const items = fuelPriceState.items || [];
  const activeKey = getActiveFuelKey();

  if (!items.length) {
    wrap.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%;">
        <span style="font-size: 0.7rem; color: var(--text-muted);">Chưa tải giá Petrolimex</span>
        <button type="button" class="fuel-mini-btn" onclick="refreshFuelPrices(true)" ${fuelPriceFetching ? 'disabled' : ''}>
          ${fuelPriceFetching ? '⏳ Đang tải...' : '🔄 Lấy giá hôm nay'}
        </button>
      </div>
    `;
    return;
  }

  wrap.innerHTML = items.map(it => {
    const price = getFuelItemPrice(it);
    const isActive = it.key === activeKey;
    return `
      <button type="button" class="fuel-modal-chip ${isActive ? 'active' : ''}" onclick="selectFuelType('${it.key}', true)">
        <span>${it.shortName}</span>
        <span class="digital">${formatNumber(price)}</span>
      </button>
    `;
  }).join('') + `
    <button type="button" class="fuel-modal-chip" onclick="toggleFuelZone()" title="Đổi Vùng 1 / Vùng 2">Vùng ${fuelPriceState.zone} ⇄</button>
    <button type="button" class="fuel-modal-chip" onclick="refreshFuelPrices(true)" title="Cập nhật giá mới">${fuelPriceFetching ? '⏳' : '🔄'}</button>
  `;
}

document.addEventListener('DOMContentLoaded', () => {
  loadFuelPriceState();
  renderFuelPriceWidget();
  const stale = !fuelPriceState.fetchedAt || (Date.now() - new Date(fuelPriceState.fetchedAt).getTime() > FUEL_PRICE_TTL_MS);
  if (stale || !(fuelPriceState.items && fuelPriceState.items.length)) {
    refreshFuelPrices(false);
  }
});
