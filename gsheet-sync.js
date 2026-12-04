/**
 * GarageLog <-> Google Sheet Two-Way Auto Sync
 * Đồng bộ 2 chiều (3-way merge theo snapshot gần nhất):
 * - Sửa/thêm/xóa trên App -> tự đẩy lên Google Sheet
 * - Sửa/thêm/xóa trên Google Sheet -> tự kéo về App mà không làm mất thay đổi trên App
 */
const GSHEET_KEY = 'garagelog_gsheet_v1';
const GSHEET_DEBOUNCE_MS = 2500;
const GSHEET_AUTO_PULL_COOLDOWN_MS = 15000;

let gsheet = {
  url: '',
  autoSync: true,
  lastSync: null,
  lastError: null,
  sheetUrl: null,
  sheetName: null,
  pending: false,
  baseline: null
};
let gsheetTimer = null;
let gsheetSyncing = false;
let gsheetResyncAfter = false;
let gsheetErrorToastShown = false;
let gsheetLastPullAt = 0;

function loadGsheetConfig() {
  try {
    const raw = localStorage.getItem(GSHEET_KEY);
    if (raw) gsheet = { ...gsheet, ...JSON.parse(raw) };
  } catch (e) {
    console.warn('gsheet config load error', e);
  }
}

function saveGsheetConfig() {
  try {
    localStorage.setItem(GSHEET_KEY, JSON.stringify(gsheet));
  } catch (e) {
    console.warn('gsheet config save error', e);
  }
}

function isValidAppsScriptUrl(url) {
  return /^https:\/\/script\.google\.com\/(?:a\/macros\/[^/]+\/)?macros\/s\/[^/]+\/exec\/?(?:\?.*)?$/.test((url || '').replace(/\s+/g, ''));
}

// ------------------------------------------
// Normalization & Parsing Helpers
// ------------------------------------------
function gsCategoryLabel(log) {
  if (log.type === 'fuel') return 'Đổ xăng';
  switch (log.category) {
    case 'repair': return 'Sửa chữa & Phụ tùng';
    case 'wash': return 'Rửa xe';
    case 'parking': return 'Gửi xe';
    case 'toll': return 'Phí cầu đường ETC';
    case 'paper': return 'Đăng kiểm & Bảo hiểm';
    default: return 'Chi phí khác';
  }
}

function parseCategoryLabel(label, liters, pricePerLiter) {
  const s = String(label || '').trim().toLowerCase();
  if (!s) {
    return (liters || pricePerLiter) ? { type: 'fuel', category: 'fuel' } : { type: 'other', category: 'other' };
  }
  if (s.includes('xăng') || s === 'fuel') return { type: 'fuel', category: 'fuel' };
  if (s.includes('sửa') || s.includes('phụ tùng') || s.includes('bảo dưỡng') || s === 'repair') return { type: 'other', category: 'repair' };
  if (s.includes('rửa') || s === 'wash') return { type: 'other', category: 'wash' };
  if (s.includes('gửi') || s.includes('bãi') || s === 'parking') return { type: 'other', category: 'parking' };
  if (s.includes('cầu đường') || s.includes('etc') || s.includes('trạm thu phí') || s === 'toll') return { type: 'other', category: 'toll' };
  if (s.includes('đăng kiểm') || s.includes('bảo hiểm') || s.includes('giấy tờ') || s === 'paper') return { type: 'other', category: 'paper' };
  return { type: 'other', category: 'other' };
}

function gsNum(v) {
  const n = Number(v);
  return (v === null || v === undefined || v === '' || isNaN(n)) ? '' : n;
}

function gsNumOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? Math.round(v * 10000) / 10000 : null;
  let s = String(v).trim().replace(/vnđ|đ|km|lít|l|\s/gi, '');
  if (!s) return null;
  if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');
  } else if (/^-?\d{1,3}(,\d{3})+$/.test(s)) {
    s = s.replace(/,/g, '');
  } else if (s.includes('.') && s.includes(',')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  }
  const n = Number(s);
  return isFinite(n) ? Math.round(n * 10000) / 10000 : null;
}

function gsInt(v, fallback = 0) {
  const n = gsNumOrNull(v);
  return n === null ? fallback : Math.round(n);
}

function gsBool(v) {
  if (typeof v === 'boolean') return v;
  const s = String(v || '').trim().toLowerCase();
  return s === 'có' || s === 'co' || s === 'true' || s === '1' || s === 'x' || s === 'yes';
}

function normalizeSheetDate(v) {
  if (!v) return '';
  const s = String(v).trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(s);
  if (!isNaN(d.getTime())) return d.toISOString().split('T')[0];
  return s;
}

function normalizeVehicle(v) {
  const typeRaw = String(v.type || '').trim().toLowerCase();
  const isBike = typeRaw === 'bike' || typeRaw.includes('máy') || typeRaw.includes('moto');
  return {
    id: String(v.id || '').trim(),
    type: isBike ? 'bike' : 'car',
    name: String(v.name || '').trim(),
    plate: String(v.plate || '').trim(),
    initialOdo: gsInt(v.initialOdo, 0),
    currentOdo: gsInt(v.currentOdo, 0),
    createdAt: normalizeSheetDate(v.createdAt) || ''
  };
}

function normalizeLog(l) {
  const isFuel = l.type === 'fuel';
  const amt = gsNumOrNull(l.totalAmount);
  return {
    id: String(l.id || '').trim(),
    vehicleId: String(l.vehicleId || '').trim(),
    type: isFuel ? 'fuel' : 'other',
    date: normalizeSheetDate(l.date) || '',
    odo: gsNumOrNull(l.odo),
    totalAmount: amt !== null ? amt : 0,
    liters: isFuel ? gsNumOrNull(l.liters) : null,
    pricePerLiter: isFuel ? gsNumOrNull(l.pricePerLiter) : null,
    isFull: isFuel ? !!l.isFull : false,
    category: isFuel ? 'fuel' : (l.category || 'other'),
    note: String(l.note || '').trim()
  };
}

function normalizeMaintOdo(m) {
  const cycleKm = gsInt(m.cycleKm, 0);
  const lastOdo = gsInt(m.lastOdo, 0);
  const nextRaw = gsNumOrNull(m.nextOdo);
  return {
    id: String(m.id || '').trim(),
    vehicleId: String(m.vehicleId || '').trim(),
    name: String(m.name || '').trim(),
    cycleKm,
    lastOdo,
    nextOdo: nextRaw === null ? (lastOdo + cycleKm) : Math.round(nextRaw),
    note: String(m.note || '').trim()
  };
}

function normalizeMaintDate(d) {
  return {
    id: String(d.id || '').trim(),
    vehicleId: String(d.vehicleId || '').trim(),
    name: String(d.name || '').trim(),
    dueDate: normalizeSheetDate(d.dueDate) || '',
    note: String(d.note || '').trim()
  };
}

function normalizeStateForSync(src) {
  return {
    vehicles: (src.vehicles || []).map(normalizeVehicle).filter(v => v.id),
    logs: (src.logs || []).map(normalizeLog).filter(l => l.id),
    maintOdo: (src.maintOdo || []).map(normalizeMaintOdo).filter(m => m.id),
    maintDate: (src.maintDate || []).map(normalizeMaintDate).filter(d => d.id)
  };
}

function recordsEqual(a, b) {
  if (!a || !b) return a === b;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (a[k] !== b[k]) return false;
  }
  return true;
}

// ------------------------------------------
// Build sheet data from app state (Push)
// ------------------------------------------
function buildGsheetPayload() {
  const vehicles = state.vehicles || [];
  const logs = state.logs || [];
  const vMap = {};
  vehicles.forEach(v => { vMap[v.id] = v; });
  const vName = id => (vMap[id] ? vMap[id].name : '(Đã xóa)');
  const vPlate = id => (vMap[id] ? vMap[id].plate : '');
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // 1. Chi phí
  const sortedLogs = [...logs].sort((a, b) => new Date(b.date) - new Date(a.date));
  const logRows = sortedLogs.map((log, i) => [
    i + 1,
    log.date || '',
    (log.date || '').slice(0, 7),
    vName(log.vehicleId),
    vPlate(log.vehicleId),
    gsCategoryLabel(log),
    gsNum(log.odo),
    gsNum(log.totalAmount) || 0,
    log.type === 'fuel' ? gsNum(log.liters) : '',
    log.type === 'fuel' ? gsNum(log.pricePerLiter) : '',
    log.type === 'fuel' ? (log.isFull ? 'Có' : 'Không') : '',
    log.note || '',
    log.photo ? 'Có đính kèm' : 'Không',
    log.id || ''
  ]);

  // 2. Xe
  const vehicleRows = vehicles.map(v => {
    const vLogs = logs.filter(l => l.vehicleId === v.id);
    const fuel = vLogs.filter(l => l.type === 'fuel');
    const sum = arr => arr.reduce((s, l) => s + (Number(l.totalAmount) || 0), 0);
    return [
      v.name || '',
      v.type === 'bike' ? 'Xe máy' : 'Ô tô',
      v.plate || '',
      gsNum(v.initialOdo),
      gsNum(v.currentOdo),
      (gsNum(v.currentOdo) || 0) - (gsNum(v.initialOdo) || 0),
      v.createdAt || '',
      sum(vLogs),
      sum(fuel),
      sum(vLogs) - sum(fuel),
      fuel.reduce((s, l) => s + (Number(l.liters) || 0), 0),
      vLogs.length,
      v.id || ''
    ];
  });

  // 3. Tổng hợp theo tháng
  const monthMap = {};
  logs.forEach(l => {
    const m = (l.date || '').slice(0, 7);
    if (!m) return;
    const key = m + '|' + l.vehicleId;
    if (!monthMap[key]) monthMap[key] = { m, vid: l.vehicleId, fuel: 0, other: 0, liters: 0, count: 0 };
    const amt = Number(l.totalAmount) || 0;
    if (l.type === 'fuel') {
      monthMap[key].fuel += amt;
      monthMap[key].liters += Number(l.liters) || 0;
    } else {
      monthMap[key].other += amt;
    }
    monthMap[key].count++;
  });
  const monthRows = Object.values(monthMap)
    .sort((a, b) => (b.m.localeCompare(a.m)) || vName(a.vid).localeCompare(vName(b.vid)))
    .map(r => [r.m, vName(r.vid), vPlate(r.vid), r.fuel, r.other, r.fuel + r.other, r.liters, r.count]);

  // 4. Bảo dưỡng theo ODO
  const odoRows = (state.maintOdo || []).map(m => {
    const v = vMap[m.vehicleId];
    const cur = v ? (Number(v.currentOdo) || 0) : 0;
    const remain = (Number(m.nextOdo) || 0) - cur;
    const cycle = Number(m.cycleKm) || 0;
    let status = 'OK';
    if (remain <= 0) status = 'Quá hạn';
    else if (cycle && remain <= cycle * 0.2) status = 'Sắp đến hạn';
    return [vName(m.vehicleId), vPlate(m.vehicleId), m.name || '', gsNum(m.cycleKm), gsNum(m.lastOdo), gsNum(m.nextOdo), cur, remain, status, m.note || '', m.id || ''];
  });

  // 5. Giấy tờ / hạn theo ngày
  const dateRows = (state.maintDate || []).map(d => {
    let days = '';
    let status = '';
    if (d.dueDate) {
      const due = new Date(d.dueDate);
      due.setHours(0, 0, 0, 0);
      days = Math.round((due - today) / 86400000);
      status = days < 0 ? 'Quá hạn' : (days <= 30 ? 'Sắp hết hạn' : 'Còn hạn');
    }
    return [vName(d.vehicleId), vPlate(d.vehicleId), d.name || '', d.dueDate || '', days, status, d.note || '', d.id || ''];
  });

  const money = '#,##0';
  const date = 'dd/mm/yyyy';
  const month = 'mm/yyyy';
  return {
    action: 'sync',
    app: 'GarageLog',
    sentAt: new Date().toISOString(),
    sheets: [
      {
        name: 'Chi phí',
        header: ['STT', 'Ngày', 'Tháng', 'Tên xe', 'Biển số xe', 'Loại chi phí', 'Số ODO (km)', 'Chi phí (VNĐ)', 'Số lít xăng', 'Đơn giá (VNĐ/L)', 'Đầy bình', 'Ghi chú', 'Ảnh hóa đơn', 'Mã bản ghi'],
        formats: ['0', date, month, '', '', '', money, money, '0.00', money, '', '', '', ''],
        rows: logRows
      },
      {
        name: 'Tổng hợp tháng',
        header: ['Tháng', 'Tên xe', 'Biển số xe', 'Tiền xăng (VNĐ)', 'Chi phí khác (VNĐ)', 'Tổng (VNĐ)', 'Số lít xăng', 'Số giao dịch'],
        formats: [month, '', '', money, money, money, '0.00', '0'],
        rows: monthRows
      },
      {
        name: 'Xe',
        header: ['Tên xe', 'Loại xe', 'Biển số xe', 'ODO ban đầu', 'ODO hiện tại', 'Đã đi (km)', 'Ngày thêm', 'Tổng chi phí (VNĐ)', 'Tiền xăng (VNĐ)', 'Chi phí khác (VNĐ)', 'Tổng lít xăng', 'Số giao dịch', 'Mã xe'],
        formats: ['', '', '', money, money, money, date, money, money, money, '0.00', '0', ''],
        rows: vehicleRows
      },
      {
        name: 'Bảo dưỡng',
        header: ['Tên xe', 'Biển số xe', 'Hạng mục', 'Chu kỳ (km)', 'ODO lần trước', 'ODO kế tiếp', 'ODO hiện tại', 'Còn lại (km)', 'Trạng thái', 'Ghi chú', 'Mã bảo dưỡng'],
        formats: ['', '', '', money, money, money, money, money, '', '', ''],
        rows: odoRows
      },
      {
        name: 'Giấy tờ',
        header: ['Tên xe', 'Biển số xe', 'Hạng mục', 'Ngày hết hạn', 'Còn lại (ngày)', 'Trạng thái', 'Ghi chú', 'Mã giấy tờ'],
        formats: ['', '', '', date, '0', '', '', ''],
        rows: dateRows
      }
    ]
  };
}

// ------------------------------------------
// Parse pulled Google Sheets into State
// ------------------------------------------
function makeHeaderIndexMap(header, aliases) {
  const norm = (header || []).map(h => String(h || '').trim().toLowerCase());
  const map = {};
  Object.keys(aliases).forEach(field => {
    const candidates = aliases[field];
    let idx = -1;
    for (let i = 0; i < candidates.length; i++) {
      idx = norm.indexOf(candidates[i]);
      if (idx !== -1) break;
    }
    if (idx === -1) {
      for (let i = 0; i < candidates.length; i++) {
        idx = norm.findIndex(h => h && h.includes(candidates[i]));
        if (idx !== -1) break;
      }
    }
    map[field] = idx;
  });
  return map;
}

function parsePulledSheets(sheetsObj, localNorm, baseNorm) {
  const sXe = sheetsObj['Xe'];
  const sLog = sheetsObj['Chi phí'];
  const sOdo = sheetsObj['Bảo dưỡng'];
  const sDate = sheetsObj['Giấy tờ'];

  const totalRows =
    ((sXe && sXe.rows) ? sXe.rows.length : 0) +
    ((sLog && sLog.rows) ? sLog.rows.length : 0) +
    ((sOdo && sOdo.rows) ? sOdo.rows.length : 0) +
    ((sDate && sDate.rows) ? sDate.rows.length : 0);

  let createdNewIds = false;
  const nowSeed = Date.now();

  // 1. Parse Vehicles ('Xe')
  const sheetVehicles = [];
  if (sXe && sXe.header && sXe.rows) {
    const col = makeHeaderIndexMap(sXe.header, {
      name: ['tên xe', 'xe', 'name'],
      type: ['loại xe', 'loại', 'type'],
      plate: ['biển số xe', 'biển số', 'plate'],
      initialOdo: ['odo ban đầu', 'odo đầu', 'initialodo'],
      currentOdo: ['odo hiện tại', 'odo', 'currentodo'],
      createdAt: ['ngày thêm', 'ngày tạo', 'createdat'],
      id: ['mã xe', 'id']
    });
    // Also fallback by plate/name to existing local/base vehicle id if older Sheet lacked 'Mã xe' column
    const knownVehicles = [...(localNorm ? localNorm.vehicles : []), ...(baseNorm ? baseNorm.vehicles : [])];
    sXe.rows.forEach((row, idx) => {
      const get = f => (col[f] >= 0 ? row[col[f]] : '');
      const name = String(get('name') || '').trim();
      const plate = String(get('plate') || '').trim();
      let id = String(get('id') || '').trim();
      if (!name && !plate && !id) return;
      if (!id) {
        const match = knownVehicles.find(v =>
          (plate && v.plate.toLowerCase() === plate.toLowerCase()) ||
          (name && v.name.toLowerCase() === name.toLowerCase())
        );
        if (match) {
          id = match.id;
        } else {
          id = `v_${nowSeed}_${idx}`;
        }
        createdNewIds = true;
      }
      sheetVehicles.push(normalizeVehicle({
        id,
        type: get('type'),
        name: name || plate || 'Xe',
        plate,
        initialOdo: get('initialOdo'),
        currentOdo: get('currentOdo'),
        createdAt: get('createdAt') || new Date().toISOString().split('T')[0]
      }));
    });
  }

  // Helper to resolve vehicleId for child sheets
  const allKnownVehicles = [];
  const addKnownV = v => { if (v && !allKnownVehicles.find(x => x.id === v.id)) allKnownVehicles.push(v); };
  sheetVehicles.forEach(addKnownV);
  if (localNorm) localNorm.vehicles.forEach(addKnownV);
  if (baseNorm) baseNorm.vehicles.forEach(addKnownV);

  const extraAutoVehicles = [];
  function resolveVehicleId(vName, vPlate, existingItemId, knownItems) {
    const p = String(vPlate || '').trim().toLowerCase();
    const n = String(vName || '').trim().toLowerCase();
    if (p) {
      const byPlate = allKnownVehicles.find(v => v.plate.toLowerCase() === p);
      if (byPlate) return byPlate.id;
    }
    if (n && n !== '(đã xóa)') {
      const byName = allKnownVehicles.find(v => v.name.toLowerCase() === n);
      if (byName) return byName.id;
    }
    if (existingItemId && knownItems) {
      const prev = knownItems.find(x => x.id === existingItemId);
      if (prev && prev.vehicleId) return prev.vehicleId;
    }
    if (n && n !== '(đã xóa)') {
      const nv = normalizeVehicle({
        id: `v_${nowSeed}_auto_${extraAutoVehicles.length + 1}`,
        type: 'car',
        name: String(vName).trim(),
        plate: String(vPlate || '').trim(),
        initialOdo: 0,
        currentOdo: 0,
        createdAt: new Date().toISOString().split('T')[0]
      });
      extraAutoVehicles.push(nv);
      allKnownVehicles.push(nv);
      createdNewIds = true;
      return nv.id;
    }
    if (allKnownVehicles.length > 0) return allKnownVehicles[0].id;
    return '';
  }

  // 2. Parse Logs ('Chi phí')
  const sheetLogs = [];
  const knownLogs = [...(localNorm ? localNorm.logs : []), ...(baseNorm ? baseNorm.logs : [])];
  if (sLog && sLog.header && sLog.rows) {
    const col = makeHeaderIndexMap(sLog.header, {
      date: ['ngày', 'ngày đổ', 'date'],
      vName: ['tên xe', 'xe'],
      vPlate: ['biển số xe', 'biển số'],
      category: ['loại chi phí', 'loại', 'danh mục', 'category'],
      odo: ['số odo (km)', 'số odo', 'odo'],
      totalAmount: ['chi phí (vnđ)', 'chi phí', 'số tiền', 'tổng tiền', 'amount'],
      liters: ['số lít xăng', 'số lít', 'lít', 'liters'],
      pricePerLiter: ['đơn giá (vnđ/l)', 'đơn giá', 'giá xăng', 'price'],
      isFull: ['đầy bình', 'full'],
      note: ['ghi chú', 'note'],
      id: ['mã bản ghi', 'mã giao dịch', 'id']
    });
    sLog.rows.forEach((row, idx) => {
      const get = f => (col[f] >= 0 ? row[col[f]] : '');
      let id = String(get('id') || '').trim();
      const date = normalizeSheetDate(get('date'));
      const totalAmount = gsNumOrNull(get('totalAmount'));
      let liters = gsNumOrNull(get('liters'));
      let pricePerLiter = gsNumOrNull(get('pricePerLiter'));
      const odo = gsNumOrNull(get('odo'));
      const note = String(get('note') || '').trim();
      const catRaw = get('category');
      if (!date && totalAmount === null && !note && !id) return;

      const parsedCat = parseCategoryLabel(catRaw, liters, pricePerLiter);
      if (parsedCat.type === 'fuel') {
        if (totalAmount && liters && !pricePerLiter) pricePerLiter = Math.round(totalAmount / liters);
        else if (totalAmount && pricePerLiter && !liters) liters = Math.round((totalAmount / pricePerLiter) * 100) / 100;
      }

      if (!id) {
        id = `log_${nowSeed}_${idx}`;
        createdNewIds = true;
      }
      const vehicleId = resolveVehicleId(get('vName'), get('vPlate'), id, knownLogs);
      sheetLogs.push(normalizeLog({
        id,
        vehicleId,
        type: parsedCat.type,
        date: date || new Date().toISOString().split('T')[0],
        odo,
        totalAmount: totalAmount !== null ? totalAmount : 0,
        liters,
        pricePerLiter,
        isFull: parsedCat.type === 'fuel' ? gsBool(get('isFull')) : false,
        category: parsedCat.category,
        note: note || (parsedCat.type === 'fuel' ? 'Đổ xăng' : 'Chi phí vận hành')
      }));
    });
  }

  // 3. Parse Maintenance ODO ('Bảo dưỡng')
  const sheetMaintOdo = [];
  const knownOdo = [...(localNorm ? localNorm.maintOdo : []), ...(baseNorm ? baseNorm.maintOdo : [])];
  if (sOdo && sOdo.header && sOdo.rows) {
    const col = makeHeaderIndexMap(sOdo.header, {
      vName: ['tên xe', 'xe'],
      vPlate: ['biển số xe', 'biển số'],
      name: ['hạng mục', 'tên hạng mục', 'name'],
      cycleKm: ['chu kỳ (km)', 'chu kỳ', 'cyclekm'],
      lastOdo: ['odo lần trước', 'lần trước', 'lastodo'],
      nextOdo: ['odo kế tiếp', 'kế tiếp', 'nextodo'],
      note: ['ghi chú', 'note'],
      id: ['mã bảo dưỡng', 'mã hạng mục', 'id']
    });
    sOdo.rows.forEach((row, idx) => {
      const get = f => (col[f] >= 0 ? row[col[f]] : '');
      const name = String(get('name') || '').trim();
      let id = String(get('id') || '').trim();
      if (!name && !id) return;
      const vId = resolveVehicleId(get('vName'), get('vPlate'), id, knownOdo);
      if (!id) {
        const match = knownOdo.find(m => m.vehicleId === vId && m.name.toLowerCase() === name.toLowerCase());
        id = match ? match.id : `m_${nowSeed}_${idx}`;
        createdNewIds = true;
      }
      sheetMaintOdo.push(normalizeMaintOdo({
        id,
        vehicleId: vId,
        name,
        cycleKm: get('cycleKm'),
        lastOdo: get('lastOdo'),
        nextOdo: get('nextOdo'),
        note: get('note')
      }));
    });
  }

  // 4. Parse Maintenance Date ('Giấy tờ')
  const sheetMaintDate = [];
  const knownDate = [...(localNorm ? localNorm.maintDate : []), ...(baseNorm ? baseNorm.maintDate : [])];
  if (sDate && sDate.header && sDate.rows) {
    const col = makeHeaderIndexMap(sDate.header, {
      vName: ['tên xe', 'xe'],
      vPlate: ['biển số xe', 'biển số'],
      name: ['hạng mục', 'tên hạng mục', 'name'],
      dueDate: ['ngày hết hạn', 'hạn', 'duedate'],
      note: ['ghi chú', 'note'],
      id: ['mã giấy tờ', 'mã hạng mục', 'id']
    });
    sDate.rows.forEach((row, idx) => {
      const get = f => (col[f] >= 0 ? row[col[f]] : '');
      const name = String(get('name') || '').trim();
      let id = String(get('id') || '').trim();
      if (!name && !id) return;
      const vId = resolveVehicleId(get('vName'), get('vPlate'), id, knownDate);
      if (!id) {
        const match = knownDate.find(d => d.vehicleId === vId && d.name.toLowerCase() === name.toLowerCase());
        id = match ? match.id : `d_${nowSeed}_${idx}`;
        createdNewIds = true;
      }
      sheetMaintDate.push(normalizeMaintDate({
        id,
        vehicleId: vId,
        name,
        dueDate: get('dueDate'),
        note: get('note')
      }));
    });
  }

  extraAutoVehicles.forEach(v => sheetVehicles.push(v));

  return {
    isEmpty: totalRows === 0,
    createdNewIds,
    state: {
      vehicles: sheetVehicles,
      logs: sheetLogs,
      maintOdo: sheetMaintOdo,
      maintDate: sheetMaintDate
    }
  };
}

// ------------------------------------------
// Three-Way Merge Engine
// ------------------------------------------
function mergeCollection3Way(localList, sheetList, baseList, customSheetAdjust) {
  const toMap = arr => {
    const m = {};
    (arr || []).forEach(item => { if (item && item.id) m[item.id] = item; });
    return m;
  };
  const lMap = toMap(localList);
  const sMap = toMap(sheetList);
  const bMap = toMap(baseList);

  const ids = [];
  const seen = {};
  const addId = id => { if (id && !seen[id]) { seen[id] = true; ids.push(id); } };
  (localList || []).forEach(x => addId(x.id));
  (sheetList || []).forEach(x => addId(x.id));

  const merged = [];
  let appChanged = false;
  let needPush = false;

  ids.forEach(id => {
    const L = lMap[id];
    let S = sMap[id];
    const B = bMap[id];

    if (S && customSheetAdjust) S = customSheetAdjust(S, B);

    if (!B) {
      if (L && !S) {
        merged.push(L);
        needPush = true;
      } else if (S && !L) {
        merged.push(S);
        appChanged = true;
      } else if (L && S) {
        merged.push(L);
        if (!recordsEqual(L, S)) needPush = true;
      }
      return;
    }

    if (!L && S) {
      // Deleted in App
      if (!recordsEqual(S, B)) {
        // Also edited on Sheet -> keep Sheet edit
        merged.push(S);
        appChanged = true;
      } else {
        needPush = true;
      }
      return;
    }

    if (L && !S) {
      // Deleted on Sheet
      if (!recordsEqual(L, B)) {
        // Also edited in App -> keep App edit
        merged.push(L);
        needPush = true;
      } else {
        appChanged = true;
      }
      return;
    }

    if (L && S) {
      const lChanged = !recordsEqual(L, B);
      const sChanged = !recordsEqual(S, B);
      if (!lChanged && !sChanged) {
        merged.push(L);
      } else if (lChanged && !sChanged) {
        merged.push(L);
        needPush = true;
      } else if (!lChanged && sChanged) {
        merged.push(S);
        appChanged = true;
      } else {
        // Both modified: merge field-by-field
        const m = { ...L };
        Object.keys(S).forEach(k => {
          if (S[k] !== B[k] && L[k] === B[k]) m[k] = S[k];
        });
        merged.push(m);
        if (!recordsEqual(m, L)) appChanged = true;
        if (!recordsEqual(m, S)) needPush = true;
      }
    }
  });

  return { merged, appChanged, needPush };
}

function mergeWithoutBaseline(localNorm, sheetNorm, prefer) {
  const collections = ['vehicles', 'logs', 'maintOdo', 'maintDate'];
  let conflicts = 0;
  const result = {};
  let appChanged = false;
  let needPush = false;

  collections.forEach(colName => {
    const lArr = localNorm[colName] || [];
    const sArr = sheetNorm[colName] || [];
    const lMap = {}; lArr.forEach(x => { lMap[x.id] = x; });
    const sMap = {}; sArr.forEach(x => { sMap[x.id] = x; });
    const ids = [];
    const seen = {};
    lArr.forEach(x => { if (!seen[x.id]) { seen[x.id] = true; ids.push(x.id); } });
    sArr.forEach(x => { if (!seen[x.id]) { seen[x.id] = true; ids.push(x.id); } });

    const out = [];
    ids.forEach(id => {
      const L = lMap[id];
      const S = sMap[id];
      if (L && !S) {
        out.push(L);
        needPush = true;
      } else if (S && !L) {
        out.push(S);
        appChanged = true;
      } else if (L && S) {
        if (recordsEqual(L, S)) {
          out.push(L);
        } else {
          conflicts++;
          if (prefer === 'sheet') {
            out.push(S);
            appChanged = true;
          } else {
            out.push(L);
            needPush = true;
          }
        }
      }
    });
    result[colName] = out;
  });

  return { result, conflicts, appChanged, needPush };
}

function applyMergedStateToApp(mergedNorm, sheetLogsAdded) {
  // Preserve existing photo attachments on logs
  const photoMap = {};
  (state.logs || []).forEach(l => { if (l.id && l.photo) photoMap[l.id] = l.photo; });

  state.vehicles = mergedNorm.vehicles.map(v => ({ ...v }));
  state.logs = mergedNorm.logs.map(l => (photoMap[l.id] ? { ...l, photo: photoMap[l.id] } : { ...l }));
  state.maintOdo = mergedNorm.maintOdo.map(m => ({ ...m }));
  state.maintDate = mergedNorm.maintDate.map(d => ({ ...d }));

  // Update vehicle currentOdo if a newly added Sheet log has higher ODO
  if (sheetLogsAdded && sheetLogsAdded.length) {
    sheetLogsAdded.forEach(nl => {
      if (nl.odo) {
        const v = state.vehicles.find(x => x.id === nl.vehicleId);
        if (v && nl.odo > v.currentOdo) v.currentOdo = nl.odo;
      }
    });
  }

  if (!state.activeVehicleId || !state.vehicles.find(v => v.id === state.activeVehicleId)) {
    state.activeVehicleId = state.vehicles.length > 0 ? state.vehicles[0].id : null;
  }

  saveState({ skipSync: true });
  if (typeof renderAll === 'function') renderAll();
}

// ------------------------------------------
// Network
// ------------------------------------------
function parseAppsScriptResponse(text, status) {
  let data = text;
  if (typeof text === 'string') {
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('Google trả về không phải dữ liệu hợp lệ (HTTP ' + status + '). Kiểm tra lại URL và quyền truy cập "Bất kỳ ai".');
    }
  }
  if (!data || typeof data !== 'object') throw new Error('Phản hồi rỗng từ Google (HTTP ' + status + ').');
  if (!data.ok) throw new Error(data.error || 'Apps Script báo lỗi.');
  return data;
}

async function postToAppsScript(url, payload) {
  const body = JSON.stringify(payload);
  const cap = window.Capacitor;
  const isNative = cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform();
  let nativeErr = null;

  // Android APK: gửi qua HTTP native (không bị chặn CORS)
  if (isNative && cap.Plugins && cap.Plugins.CapacitorHttp) {
    try {
      const res = await cap.Plugins.CapacitorHttp.request({
        url,
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        data: body,
        responseType: 'text',
        connectTimeout: 20000,
        readTimeout: 45000
      });
      return parseAppsScriptResponse(res.data, res.status);
    } catch (e) {
      nativeErr = e;
      console.warn('CapacitorHttp failed, falling back to fetch:', e);
    }
  }

  // Trình duyệt / PWA hoặc fallback nếu CapacitorHttp gặp lỗi trên máy Android cũ
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 45000) : null;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body,
      redirect: 'follow',
      signal: controller ? controller.signal : undefined
    });
    const text = await res.text();
    return parseAppsScriptResponse(text, res.status);
  } catch (fetchErr) {
    if (nativeErr) {
      throw new Error((nativeErr.message || String(nativeErr)) + ' (fallback: ' + (fetchErr.message || String(fetchErr)) + ')');
    }
    throw fetchErr;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ------------------------------------------
// Sync logic (Two-Way)
// ------------------------------------------
function scheduleGsheetSync() {
  if (!gsheet.url || !gsheet.autoSync) return;
  gsheet.pending = true;
  saveGsheetConfig();
  renderGsheetStatus();
  clearTimeout(gsheetTimer);
  gsheetTimer = setTimeout(() => syncToGoogleSheet(false), GSHEET_DEBOUNCE_MS);
}

function maybeAutoPullFromSheet() {
  if (!gsheet.url || !gsheet.autoSync || gsheetSyncing) return;
  if (gsheet.pending) {
    scheduleGsheetSync();
    return;
  }
  const now = Date.now();
  if (now - gsheetLastPullAt < GSHEET_AUTO_PULL_COOLDOWN_MS) return;
  syncToGoogleSheet(false);
}

async function syncToGoogleSheet(manual = false) {
  if (!gsheet.url) {
    if (manual) showToast('Chưa nhập link Google Sheet (Apps Script)!');
    return false;
  }

  if (gsheetSyncing) {
    gsheetResyncAfter = true;
    return false;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    gsheet.pending = true;
    gsheet.lastError = 'Mất mạng – sẽ tự đồng bộ khi có mạng lại.';
    saveGsheetConfig();
    renderGsheetStatus();
    if (manual) showToast('Không có mạng! Sẽ tự đồng bộ khi có mạng lại.');
    return false;
  }

  const url = gsheet.url.trim();
  gsheetSyncing = true;
  renderGsheetStatus('⏳ Đang đồng bộ 2 chiều với Google Sheet...');
  updateHeaderGsheetIcon('syncing');

  try {
    // 1. Pull latest data from Google Sheet
    const pullRes = await postToAppsScript(url, { action: 'pull', app: 'GarageLog' });
    gsheetLastPullAt = Date.now();
    if (pullRes.sheetUrl) gsheet.sheetUrl = pullRes.sheetUrl;
    if (pullRes.sheetName) gsheet.sheetName = pullRes.sheetName;

    if (!pullRes.pulled || !pullRes.sheets) {
      throw new Error('Mã Apps Script trên Google Sheet đang ở bản cũ (chỉ hỗ trợ 1 chiều). Hãy chép lại mã Code.gs mới và chọn Triển khai -> Quản lý triển khai -> Chỉnh sửa -> Phiên bản mới.');
    }

    const localNorm = normalizeStateForSync(state);
    const localEmpty = localNorm.vehicles.length === 0 && localNorm.logs.length === 0;
    const baseNorm = gsheet.baseline ? normalizeStateForSync(gsheet.baseline) : null;
    const parsed = parsePulledSheets(pullRes.sheets, localNorm, baseNorm);
    const sheetNorm = parsed.state;

    // Safety guard when user just cleared app data
    if (localEmpty && !parsed.isEmpty && baseNorm && (baseNorm.vehicles.length > 0 || baseNorm.logs.length > 0)) {
      if (!manual) {
        gsheet.pending = false;
        saveGsheetConfig();
        renderGsheetStatus('App đang trống – bấm "Đồng bộ ngay" để chọn tải lại từ Sheet hoặc xóa Sheet.');
        updateHeaderGsheetIcon('idle');
        return false;
      }
      const loadFromSheet = confirm(
        'App đang trống trong khi Google Sheet đang có dữ liệu.\n\n' +
        '• Bấm OK: Tải dữ liệu từ Google Sheet về App\n' +
        '• Bấm Hủy: Giữ App trống (không ghi đè Sheet)'
      );
      if (!loadFromSheet) {
        gsheet.pending = false;
        saveGsheetConfig();
        renderGsheetStatus('Đã giữ App trống (Sheet không bị thay đổi).');
        updateHeaderGsheetIcon('idle');
        return false;
      }
      applyMergedStateToApp(sheetNorm, []);
      gsheet.baseline = normalizeStateForSync(state);
      gsheet.lastSync = new Date().toISOString();
      gsheet.lastError = null;
      gsheet.pending = false;
      saveGsheetConfig();
      showToast('Đã tải dữ liệu từ Google Sheet về App! ☁️');
      updateHeaderGsheetIcon('idle');
      return true;
    }

    let mergedNorm;
    let appChanged = false;
    let needPush = parsed.createdNewIds;
    let sheetLogsAdded = [];

    if (!baseNorm) {
      // First 2-way sync (no baseline yet)
      if (localEmpty && !parsed.isEmpty) {
        mergedNorm = sheetNorm;
        appChanged = true;
        sheetLogsAdded = sheetNorm.logs;
      } else if (!localEmpty && parsed.isEmpty) {
        mergedNorm = localNorm;
        needPush = true;
      } else {
        const probe = mergeWithoutBaseline(localNorm, sheetNorm, 'sheet');
        if (probe.conflicts > 0) {
          if (!manual) {
            gsheet.lastError = `Có ${probe.conflicts} mục khác nhau giữa App và Sheet. Bấm "Đồng bộ ngay" để chọn bản giữ lại.`;
            saveGsheetConfig();
            renderGsheetStatus();
            updateHeaderGsheetIcon('error');
            return false;
          }
          let prefer = null;
          if (confirm(`Phát hiện ${probe.conflicts} mục khác nhau giữa App và Google Sheet (lần đồng bộ 2 chiều đầu tiên).\n\n• Bấm OK: LẤY DỮ LIỆU TỪ GOOGLE SHEET (vẫn giữ thêm mục mới ở cả 2 bên)\n• Bấm Hủy: Để giữ theo App hoặc dừng lại`)) {
            prefer = 'sheet';
          } else if (confirm('Bạn muốn LẤY DỮ LIỆU TỪ APP để đẩy lên Google Sheet?\n\n• Bấm OK: Lấy theo App\n• Bấm Hủy: Dừng đồng bộ')) {
            prefer = 'app';
          } else {
            renderGsheetStatus('Đã tạm dừng đồng bộ để bạn kiểm tra.');
            updateHeaderGsheetIcon('idle');
            return false;
          }
          const resolved = mergeWithoutBaseline(localNorm, sheetNorm, prefer);
          mergedNorm = resolved.result;
          appChanged = resolved.appChanged;
          needPush = needPush || resolved.needPush || appChanged;
        } else {
          mergedNorm = probe.result;
          appChanged = probe.appChanged;
          needPush = needPush || probe.needPush || appChanged;
        }
      }
    } else {
      // Normal 3-way merge
      const mVeh = mergeCollection3Way(localNorm.vehicles, sheetNorm.vehicles, baseNorm.vehicles);
      const mLog = mergeCollection3Way(localNorm.logs, sheetNorm.logs, baseNorm.logs);
      const mOdo = mergeCollection3Way(localNorm.maintOdo, sheetNorm.maintOdo, baseNorm.maintOdo, (S, B) => {
        if (B && (S.cycleKm !== B.cycleKm || S.lastOdo !== B.lastOdo) && S.nextOdo === B.nextOdo) {
          return { ...S, nextOdo: S.lastOdo + S.cycleKm };
        }
        return S;
      });
      const mDate = mergeCollection3Way(localNorm.maintDate, sheetNorm.maintDate, baseNorm.maintDate);

      mergedNorm = {
        vehicles: mVeh.merged,
        logs: mLog.merged,
        maintOdo: mOdo.merged,
        maintDate: mDate.merged
      };
      appChanged = mVeh.appChanged || mLog.appChanged || mOdo.appChanged || mDate.appChanged;
      needPush = needPush || mVeh.needPush || mLog.needPush || mOdo.needPush || mDate.needPush || appChanged;

      const localLogIds = new Set(localNorm.logs.map(l => l.id));
      sheetLogsAdded = mLog.merged.filter(l => !localLogIds.has(l.id));
    }

    if (appChanged) {
      applyMergedStateToApp(mergedNorm, sheetLogsAdded);
    }

    if (needPush) {
      const pushRes = await postToAppsScript(url, buildGsheetPayload());
      if (pushRes.sheetUrl) gsheet.sheetUrl = pushRes.sheetUrl;
      if (pushRes.sheetName) gsheet.sheetName = pushRes.sheetName;
    }

    gsheet.baseline = normalizeStateForSync(state);
    gsheet.lastSync = new Date().toISOString();
    gsheet.lastError = null;
    gsheet.pending = false;
    gsheetErrorToastShown = false;
    saveGsheetConfig();

    if (appChanged && !manual) {
      showToast('☁️ Đã cập nhật dữ liệu mới từ Google Sheet!');
    } else if (manual) {
      showToast(appChanged ? 'Đã đồng bộ 2 chiều (có cập nhật từ Sheet)! ☁️' : 'Đã đồng bộ 2 chiều với Google Sheet! ☁️');
    }
    return true;
  } catch (e) {
    console.warn('Google Sheet sync error:', e);
    gsheet.lastError = (e && e.message) ? e.message : String(e);
    saveGsheetConfig();
    if (manual || !gsheetErrorToastShown) {
      showToast('Lỗi đồng bộ Google Sheet: ' + gsheet.lastError, 4500);
      gsheetErrorToastShown = true;
    }
    return false;
  } finally {
    gsheetSyncing = false;
    renderGsheetStatus();
    updateHeaderGsheetIcon(gsheet.lastError ? 'error' : 'idle');
    if (gsheetResyncAfter) {
      gsheetResyncAfter = false;
      scheduleGsheetSync();
    }
  }
}

// ------------------------------------------
// Settings UI handlers
// ------------------------------------------
async function connectGoogleSheet() {
  const input = document.getElementById('gsheet-url');
  const url = (input ? input.value : '').replace(/\s+/g, '');
  if (input && input.value !== url) input.value = url;
  if (!isValidAppsScriptUrl(url)) {
    const msg = 'Link chưa đúng! Phải có dạng https://script.google.com/macros/s/.../exec';
    gsheet.lastError = msg;
    renderGsheetStatus('⚠️ ' + msg);
    showToast(msg, 4000);
    try { alert('Link chưa đúng!\n\nLink Web App phải có dạng:\nhttps://script.google.com/macros/s/..../exec'); } catch (x) {}
    return;
  }
  const btn = document.getElementById('gsheet-connect-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Đang kết nối...'; }
  renderGsheetStatus('⏳ Đang kiểm tra kết nối...');
  try {
    const res = await postToAppsScript(url, { action: 'ping', app: 'GarageLog' });
    if (Number(res.version || 1) < 2) {
      throw new Error('Mã Apps Script trên Google Sheet đang ở bản cũ (1 chiều). Hãy dán mã mới trong phần Hướng dẫn và chọn Triển khai -> Quản lý triển khai -> Chỉnh sửa -> Phiên bản mới.');
    }
    if (gsheet.url && gsheet.url !== url) gsheet.baseline = null;
    gsheet.url = url;
    gsheet.sheetUrl = res.sheetUrl || null;
    gsheet.sheetName = res.sheetName || null;
    gsheet.lastError = null;
    saveGsheetConfig();
    showToast('Đã kết nối Google Sheet: ' + (res.sheetName || 'OK') + ' ✅');
    await syncToGoogleSheet(true);
  } catch (e) {
    gsheet.lastError = (e && e.message) ? e.message : String(e);
    renderGsheetStatus();
    showToast('Lỗi kết nối: ' + gsheet.lastError, 4500);
    try { alert('Không kết nối được Google Sheet:\n\n' + gsheet.lastError); } catch (x) {}
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Kết nối'; }
    renderGsheetUI();
  }
}

function disconnectGoogleSheet() {
  if (!confirm('Ngắt kết nối Google Sheet? (Dữ liệu trên Sheet vẫn giữ nguyên)')) return;
  gsheet = { url: '', autoSync: true, lastSync: null, lastError: null, sheetUrl: null, sheetName: null, pending: false, baseline: null };
  saveGsheetConfig();
  renderGsheetUI();
  showToast('Đã ngắt kết nối Google Sheet.');
}

function toggleGsheetAutoSync(checked) {
  gsheet.autoSync = !!checked;
  saveGsheetConfig();
  renderGsheetStatus();
  if (gsheet.autoSync) syncToGoogleSheet(false);
}

function headerGsheetAction() {
  if (!gsheet.url) {
    openSettingsModal();
    setTimeout(() => {
      const card = document.getElementById('gsheet-card');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return;
  }
  syncToGoogleSheet(true);
}

function updateHeaderGsheetIcon(mode) {
  const icon = document.getElementById('header-gsheet-icon');
  const btn = document.getElementById('btn-header-gsheet');
  if (!icon || !btn) return;
  if (!gsheet.url) {
    icon.textContent = '☁️';
    btn.title = 'Kết nối Google Sheet';
    btn.style.opacity = '0.7';
    return;
  }
  btn.style.opacity = '1';
  if (mode === 'syncing') {
    icon.textContent = '⏳';
    btn.title = 'Đang đồng bộ 2 chiều với Google Sheet...';
  } else if (mode === 'error') {
    icon.textContent = '⚠️';
    btn.title = 'Lỗi đồng bộ Google Sheet – bấm để thử lại';
  } else {
    icon.textContent = '☁️';
    btn.title = 'Đồng bộ 2 chiều với Google Sheet ngay';
  }
}

function openGoogleSheet() {
  const url = gsheet.sheetUrl;
  if (!url) {
    showToast('Chưa có link Google Sheet – bấm "Đồng bộ ngay" trước.');
    return;
  }
  const cap = window.Capacitor;
  const isNative = cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform();
  if (isNative) {
    window.location.href = url;
  } else {
    window.open(url, '_blank');
  }
}

async function copyAppsScriptCode() {
  const code = window.GSHEET_APPS_SCRIPT || '';
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(code);
      ok = true;
    }
  } catch (e) { /* fallback below */ }
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = code;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
  }
  showToast(ok ? 'Đã sao chép mã Apps Script! Dán vào Apps Script nhé 📋' : 'Không sao chép được – hãy dùng nút "Gửi mã".');
}

async function shareAppsScriptCode() {
  const code = window.GSHEET_APPS_SCRIPT || '';
  const cap = window.Capacitor;
  try {
    if (cap && cap.Plugins && cap.Plugins.Share) {
      await cap.Plugins.Share.share({ title: 'Mã Apps Script Nhật Ký Xe', text: code, dialogTitle: 'Gửi mã sang máy tính (Zalo, Gmail...)' });
      return;
    }
    if (navigator.share) {
      await navigator.share({ title: 'Mã Apps Script Nhật Ký Xe', text: code });
      return;
    }
  } catch (e) {
    console.warn('share code error', e);
    return;
  }
  copyAppsScriptCode();
}

function formatSyncTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function renderGsheetStatus(overrideMsg) {
  const el = document.getElementById('gsheet-status');
  if (!el) return;
  let msg = '';
  let color = 'var(--text-muted)';
  if (overrideMsg) {
    msg = overrideMsg;
  } else if (!gsheet.url) {
    msg = 'Chưa kết nối.';
  } else if (gsheet.lastError) {
    msg = '⚠️ ' + gsheet.lastError;
    color = '#f59e0b';
  } else if (gsheet.pending) {
    msg = gsheet.autoSync ? '⏳ Có thay đổi, đang chờ đồng bộ...' : '• Có thay đổi chưa đồng bộ (tự đồng bộ đang tắt).';
  } else if (gsheet.lastSync) {
    msg = '✅ Đã đồng bộ 2 chiều lúc ' + formatSyncTime(gsheet.lastSync);
    color = '#10b981';
  } else {
    msg = 'Đã kết nối – chưa đồng bộ lần nào.';
  }
  if (gsheet.url && gsheet.sheetName && !overrideMsg) msg += ` · Sheet: “${gsheet.sheetName}”`;
  el.textContent = msg;
  el.style.color = color;
}

function renderGsheetUI() {
  const connected = !!gsheet.url;
  const input = document.getElementById('gsheet-url');
  if (input && document.activeElement !== input) input.value = gsheet.url || '';
  const auto = document.getElementById('gsheet-auto');
  if (auto) auto.checked = !!gsheet.autoSync;
  const show = (id, on, disp) => { const e = document.getElementById(id); if (e) e.style.display = on ? (disp || 'block') : 'none'; };
  show('gsheet-connected-actions', connected, 'flex');
  show('gsheet-disconnect-btn', connected);
  const guide = document.getElementById('gsheet-guide-wrap');
  if (guide && connected) guide.open = false;
  const badge = document.getElementById('gsheet-badge');
  if (badge) {
    badge.textContent = connected ? 'Đã kết nối (2 chiều)' : 'Chưa kết nối';
    badge.style.color = connected ? '#10b981' : 'var(--text-muted)';
    badge.style.borderColor = connected ? 'rgba(16,185,129,0.5)' : 'var(--border-dim)';
  }
  renderGsheetStatus();
  updateHeaderGsheetIcon(gsheet.lastError ? 'error' : 'idle');
}

// ------------------------------------------
// Init
// ------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  loadGsheetConfig();
  renderGsheetUI();
  if (gsheet.url && gsheet.autoSync) {
    if (gsheet.pending) scheduleGsheetSync();
    else maybeAutoPullFromSheet();
  }
});

window.addEventListener('online', () => {
  if (gsheet.url && gsheet.autoSync) maybeAutoPullFromSheet();
});

window.addEventListener('focus', () => {
  if (gsheet.url && gsheet.autoSync) maybeAutoPullFromSheet();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && gsheet.url && gsheet.autoSync) maybeAutoPullFromSheet();
});
