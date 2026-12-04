/**
 * Nhật Ký Xe - Theo dõi xăng, chi phí & bảo dưỡng xe
 * Vibe code by Nguyễn Mạnh Tiến
 * Core Application Logic & State Management
 */

// Storage Keys
const STORAGE_KEY = 'garagelog_data_v3';

// State Object
let state = {
  vehicles: [],
  logs: [],
  maintOdo: [],
  maintDate: [],
  activeVehicleId: null,
  unitPreference: 'auto', // 'auto' | 'kml' | 'l100km'
  currentTab: 'overview',
  activeFilter: 'all',
  logCategoryFilter: 'all',
  logSearchQuery: '',
  selectedMonthOffset: 0, // 0 = current month, 1 = previous month, ...
  theme: 'dark' // 'dark' | 'light'
};

// Active photo attachments cache
let currentPhotos = {
  fuel: null,
  other: null,
  'complete-odo': null
};

// Chart instances
let fuelChartInstance = null;
let costChartInstance = null;

// ==========================================
// 1. INITIAL STATE (CLEAN EMPTY GARAGE)
// ==========================================
function getInitialMockData() {
  return {
    vehicles: [],
    logs: [],
    maintOdo: [],
    maintDate: [],
    activeVehicleId: null,
    unitPreference: 'auto',
    currentTab: 'overview',
    activeFilter: 'all',
    logCategoryFilter: 'all',
    logSearchQuery: '',
    selectedMonthOffset: 0,
    theme: 'dark'
  };
}

// Load or initialize state
function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      state = { ...state, ...parsed };
    } else {
      // Only first time ever visiting the app
      state = getInitialMockData();
      saveState();
    }
  } catch (e) {
    console.error('Error loading state from localStorage:', e);
    state = getInitialMockData();
    saveState();
  }

  // Ensure active vehicle is valid if vehicles exist
  if (!state.activeVehicleId || !state.vehicles.find(v => v.id === state.activeVehicleId)) {
    state.activeVehicleId = (state.vehicles && state.vehicles.length > 0) ? state.vehicles[0].id : null;
  }

  // Ensure every vehicle has a valid createdAt (fallback to earliest log or today)
  if (state.vehicles) {
    state.vehicles.forEach(v => {
      if (!v.createdAt) {
        const vLogs = (state.logs || []).filter(l => l.vehicleId === v.id).sort((a,b) => new Date(a.date) - new Date(b.date));
        v.createdAt = (vLogs.length > 0) ? vLogs[0].date : new Date().toISOString().split('T')[0];
      }
    });
  }
}

function saveState(opts) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      vehicles: state.vehicles,
      logs: state.logs,
      maintOdo: state.maintOdo,
      maintDate: state.maintDate,
      activeVehicleId: state.activeVehicleId,
      unitPreference: state.unitPreference,
      theme: state.theme || 'dark'
    }));
  } catch (e) {
    console.error('Error saving state:', e);
  }
  // Tự đồng bộ 2 chiều lên Google Sheet (gsheet-sync.js)
  if (!(opts && opts.skipSync) && typeof scheduleGsheetSync === 'function') {
    try { scheduleGsheetSync(); } catch (e) { console.warn('gsheet schedule error', e); }
  }
}

// Toast helper
function showToast(msg, duration = 3000) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.innerHTML = `<span>⚡</span> <span>${msg}</span>`;
  toast.classList.add('show');
  setTimeout(() => {
    toast.classList.remove('show');
  }, duration);
}

// Format numbers
function formatNumber(num) {
  if (num === null || num === undefined || isNaN(num)) return '0';
  return Number(num).toLocaleString('vi-VN');
}

function formatCurrency(amount) {
  return `${formatNumber(amount)} ₫`;
}

// Get active vehicle
function getActiveVehicle() {
  if (!state.vehicles || state.vehicles.length === 0) return null;
  return state.vehicles.find(v => v.id === state.activeVehicleId) || state.vehicles[0];
}

// Apply theme dynamically
function applyVehicleTheme() {
  const vehicle = getActiveVehicle();
  document.body.setAttribute('data-vehicle-type', vehicle ? vehicle.type : 'bike');

  const currentTheme = state.theme || 'dark';
  document.body.setAttribute('data-theme', currentTheme);
  const icon = document.getElementById('theme-toggle-icon');
  if (icon) {
    icon.innerText = currentTheme === 'dark' ? '☀️' : '🌙';
  }
}

function toggleTheme() {
  state.theme = state.theme === 'light' ? 'dark' : 'light';
  saveState();
  applyVehicleTheme();
  if (state.currentTab === 'stats') {
    renderStats();
  }
  showToast(state.theme === 'light' ? 'Đã bật Giao diện Sáng tinh tế' : 'Đã bật Giao diện Tối dịu mắt');
}

// ==========================================
// 2. FUEL & METRICS CALCULATIONS
// ==========================================
function getVehicleFuelLogs(vehicleId) {
  return state.logs
    .filter(l => l.vehicleId === vehicleId && l.type === 'fuel')
    .sort((a, b) => new Date(a.date) - new Date(b.date) || a.odo - b.odo);
}

// Calculate consumption between refills
function calculateFuelMetrics(vehicleId) {
  const fuelLogs = getVehicleFuelLogs(vehicleId);
  const calculations = [];
  let totalKm = 0;
  let totalLiters = 0;

  for (let i = 1; i < fuelLogs.length; i++) {
    const prev = fuelLogs[i - 1];
    const curr = fuelLogs[i];
    const dist = curr.odo - prev.odo;
    const liters = Number(curr.liters);

    if (dist > 0 && liters > 0) {
      const kmPerL = dist / liters;
      const lPer100km = (liters / dist) * 100;

      totalKm += dist;
      totalLiters += liters;

      calculations.push({
        logId: curr.id,
        date: curr.date,
        odo: curr.odo,
        distance: dist,
        liters: liters,
        kmPerL: Number(kmPerL.toFixed(1)),
        lPer100km: Number(lPer100km.toFixed(2))
      });
    }
  }

  const avgKmPerL = totalLiters > 0 ? Number((totalKm / totalLiters).toFixed(1)) : 0;
  const avgLPer100km = totalKm > 0 ? Number(((totalLiters / totalKm) * 100).toFixed(2)) : 0;

  return {
    calculations,
    avgKmPerL,
    avgLPer100km,
    totalTrackedKm: totalKm,
    totalTrackedLiters: Number(totalLiters.toFixed(1))
  };
}

// Get month costs with optional month offset (0 = current month, 1 = previous month, ...)
function getMonthCosts(vehicleId, monthOffset = 0) {
  const now = new Date();
  const targetDate = new Date(now.getFullYear(), now.getMonth() - monthOffset, 1);
  const targetMonth = targetDate.getMonth();
  const targetYear = targetDate.getFullYear();

  const monthLogs = state.logs.filter(l => {
    if (l.vehicleId !== vehicleId) return false;
    const d = new Date(l.date);
    return d.getMonth() === targetMonth && d.getFullYear() === targetYear;
  });

  let fuelCost = 0;
  let otherCost = 0;

  monthLogs.forEach(l => {
    const amt = Number(l.totalAmount) || 0;
    if (l.type === 'fuel') {
      fuelCost += amt;
    } else {
      otherCost += amt;
    }
  });

  return {
    total: fuelCost + otherCost,
    fuel: fuelCost,
    other: otherCost,
    count: monthLogs.length,
    month: targetMonth + 1,
    year: targetYear
  };
}

// Calculate only active months since the vehicle was created / activated
function getVehicleActiveMonths(vehicle) {
  if (!vehicle) return [];

  const now = new Date();
  const currentMonth = now.getMonth();
  const currentYear = now.getFullYear();

  let startYear = currentYear;
  let startMonth = currentMonth;

  if (vehicle.createdAt) {
    const cd = new Date(vehicle.createdAt);
    if (!isNaN(cd.getTime())) {
      startYear = cd.getFullYear();
      startMonth = cd.getMonth();
    }
  }

  // Check if any log is earlier than vehicle.createdAt
  const vLogs = state.logs.filter(l => l.vehicleId === vehicle.id);
  vLogs.forEach(l => {
    const ld = new Date(l.date);
    if (!isNaN(ld.getTime())) {
      if (ld.getFullYear() < startYear || (ld.getFullYear() === startYear && ld.getMonth() < startMonth)) {
        startYear = ld.getFullYear();
        startMonth = ld.getMonth();
      }
    }
  });

  // Calculate month difference between start and now
  const monthDiff = (currentYear - startYear) * 12 + (currentMonth - startMonth);
  // Maximum 12 months, minimum 1 month (this month)
  const totalMonths = Math.min(12, Math.max(1, monthDiff + 1));

  const months = [];
  for (let i = totalMonths - 1; i >= 0; i--) {
    const d = new Date(currentYear, currentMonth - i, 1);
    months.push({
      m: d.getMonth(),
      y: d.getFullYear(),
      offset: i,
      label: `T${d.getMonth() + 1}/${d.getFullYear().toString().slice(-2)}`,
      fullLabel: `Tháng ${d.getMonth() + 1}/${d.getFullYear()}`
    });
  }

  return months;
}

// ==========================================
// 3. UI RENDERING
// ==========================================

// Render Vehicle Selector and Header
function renderHeader() {
  const vehicle = getActiveVehicle();
  const displayCard = document.getElementById('current-vehicle-display');
  const switcherList = document.getElementById('vehicle-switcher-list');

  if (!vehicle) {
    if (displayCard) {
      displayCard.innerHTML = `
        <div class="vehicle-type-icon">🏁</div>
        <div class="vehicle-info">
          <div class="vehicle-name" style="color: #cbd5e1;">Garage trống</div>
          <div class="vehicle-odo-preview">Bấm "+ Thêm xe" để bắt đầu</div>
        </div>
      `;
    }
    if (switcherList) {
      switcherList.innerHTML = `
        <div class="empty-state" style="padding: 24px 16px;">
          <div style="font-size: 2rem; margin-bottom: 8px;">🏎️</div>
          <div style="font-size: 0.95rem; color: #fff; font-weight: 600;">Chưa có xe nào trong Garage</div>
          <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 4px;">Hãy thêm chiếc xe đầu tiên của bạn!</div>
        </div>
      `;
    }
    return;
  }

  const typeIcon = vehicle.type === 'bike' ? '🏍️' : '🚗';
  const typeText = vehicle.type === 'bike' ? 'Xe máy' : 'Ô tô';

  // Current vehicle display card
  if (displayCard) {
    displayCard.innerHTML = `
      <div class="vehicle-type-icon">${typeIcon}</div>
      <div class="vehicle-info">
        <div class="vehicle-name-row">
          <span class="vehicle-name">${typeText} - ${vehicle.name}</span>
        </div>
        <div>
          <span class="vehicle-plate-pill">${vehicle.plate}</span>
        </div>
      </div>
      <div style="color: var(--text-muted); font-size: 0.8rem; margin-left: auto;">▼</div>
    `;
  }

  // Populate vehicle list in switcher modal
  if (switcherList) {
    switcherList.innerHTML = state.vehicles.map(v => {
      const isSelected = v.id === vehicle.id;
      const vIcon = v.type === 'bike' ? '🏍️' : '🚗';
      return `
        <div class="current-vehicle-card ${isSelected ? 'highlight' : ''}" 
             style="cursor: pointer; margin-bottom: 8px; border-color: ${isSelected ? 'var(--accent-color)' : 'var(--border-dim)'}"
             onclick="selectVehicle('${v.id}')">
          <div class="vehicle-type-icon" style="${isSelected ? 'background: var(--accent-color); color: #000;' : ''}">${vIcon}</div>
          <div class="vehicle-info" style="flex: 1;">
            <div class="vehicle-name-row">
              <span class="vehicle-name" style="font-weight: 700;">${v.name}</span>
              <span class="vehicle-plate-pill">${v.plate}</span>
            </div>
            <div class="vehicle-odo-preview">ODO: ${formatNumber(v.currentOdo)} km</div>
          </div>
          ${isSelected ? `<span style="color: var(--accent-color); font-weight: bold; font-size: 0.9rem;">✓ Đang chọn</span>` : ''}
        </div>
      `;
    }).join('');
  }
}

// Populate month selector dropdown in Overview Tab
function renderOverviewMonthSelect() {
  const select = document.getElementById('overview-month-select');
  if (!select) return;

  const vehicle = getActiveVehicle();
  if (!vehicle) {
    select.innerHTML = '<option value="0">Tháng này</option>';
    return;
  }

  const activeMonths = getVehicleActiveMonths(vehicle);
  let optionsHtml = '';

  // Reverse order so newest month is on top
  for (let i = activeMonths.length - 1; i >= 0; i--) {
    const item = activeMonths[i];
    let label = item.fullLabel;
    if (item.offset === 0) label = `Tháng này (T${item.m + 1})`;
    else if (item.offset === 1) label = `Tháng trước (T${item.m + 1})`;

    const isSelected = state.selectedMonthOffset === item.offset ? 'selected' : '';
    optionsHtml += `<option value="${item.offset}" ${isSelected}>${label}</option>`;
  }
  select.innerHTML = optionsHtml;
}

function changeOverviewMonth(offsetVal) {
  state.selectedMonthOffset = parseInt(offsetVal) || 0;
  renderOverview();
  const vehicle = getActiveVehicle();
  const monthCosts = getMonthCosts(vehicle.id, state.selectedMonthOffset);
  showToast(`Hiển thị chi phí Tháng ${monthCosts.month}/${monthCosts.year}`);
}

// Render Overview Tab
function renderOverview() {
  const vehicle = getActiveVehicle();
  renderOverviewMonthSelect();

  const kpiConsumptionVal = document.getElementById('kpi-consumption-value');
  const kpiConsumptionUnit = document.getElementById('kpi-consumption-unit');
  const kpiExpenseMonth = document.getElementById('kpi-expense-month');
  const kpiExpenseSub = document.getElementById('kpi-expense-sub');
  const kpiOdo = document.getElementById('kpi-odo');
  const kpiOdoSub = document.getElementById('kpi-odo-sub');
  const bannerContainer = document.getElementById('alert-banner-container');
  const recentLogsContainer = document.getElementById('recent-logs-container');

  if (!vehicle) {
    if (kpiConsumptionVal) kpiConsumptionVal.innerText = '--';
    if (kpiConsumptionUnit) kpiConsumptionUnit.innerText = 'km/L';
    if (kpiExpenseMonth) kpiExpenseMonth.innerText = '0 ₫';
    if (kpiExpenseSub) kpiExpenseSub.innerText = 'Chưa có xe';
    if (kpiOdo) kpiOdo.innerText = '--';
    if (kpiOdoSub) kpiOdoSub.innerText = 'Chưa có ODO';
    if (bannerContainer) { bannerContainer.innerHTML = ''; bannerContainer.style.display = 'none'; }
    if (recentLogsContainer) {
      recentLogsContainer.innerHTML = `
        <div class="empty-state" style="padding: 40px 16px; background: var(--bg-card); border: 1px solid var(--border-dim); border-radius: 16px;">
          <div style="font-size: 3.2rem; margin-bottom: 12px;">🏎️</div>
          <div style="font-size: 1.1rem; font-weight: 700; color: #fff; margin-bottom: 6px;">Garage của bạn đang trống!</div>
          <div style="font-size: 0.8rem; color: var(--text-muted); line-height: 1.5; margin-bottom: 20px; max-width: 320px; margin-left: auto; margin-right: auto;">
            Dữ liệu cũ đã được xóa sạch. Hãy bấm nút bên dưới để thêm chiếc xe của bạn và bắt đầu theo dõi ODO, tiêu hao xăng và lịch bảo dưỡng.
          </div>
          <button class="btn-primary" style="margin: 0 auto; padding: 12px 24px; font-size: 0.9rem;" onclick="openAddVehicleModal()">
            + Thêm phương tiện mới
          </button>
        </div>
      `;
    }
    return;
  }

  const metrics = calculateFuelMetrics(vehicle.id);
  const monthCosts = getMonthCosts(vehicle.id, state.selectedMonthOffset || 0);

  // Unit display resolution
  const isBike = vehicle.type === 'bike';
  let showKmL = true;
  if (state.unitPreference === 'auto') {
    showKmL = isBike;
  } else {
    showKmL = state.unitPreference === 'kml';
  }

  const consumptionVal = showKmL 
    ? (metrics.avgKmPerL > 0 ? `${metrics.avgKmPerL}` : '--')
    : (metrics.avgLPer100km > 0 ? `${metrics.avgLPer100km}` : '--');
    
  const consumptionUnit = showKmL ? 'km/L' : 'L/100km';

  // 1. KPI Cards
  const kpiUnitToggleBtn = document.getElementById('kpi-unit-toggle');

  if (kpiConsumptionVal) kpiConsumptionVal.innerText = consumptionVal;
  if (kpiConsumptionUnit) kpiConsumptionUnit.innerText = consumptionUnit;
  if (kpiUnitToggleBtn) kpiUnitToggleBtn.innerText = `⇄ ${showKmL ? 'L/100km' : 'km/L'}`;
  
  if (kpiExpenseMonth) kpiExpenseMonth.innerText = formatCurrency(monthCosts.total);
  if (kpiExpenseSub) {
    kpiExpenseSub.innerText = `⛽ ${formatNumber(monthCosts.fuel / 1000)}k | 🛠️ ${formatNumber(monthCosts.other / 1000)}k`;
  }

  if (kpiOdo) kpiOdo.innerText = `${formatNumber(vehicle.currentOdo)}`;
  if (kpiOdoSub) {
    const gained = vehicle.currentOdo - vehicle.initialOdo;
    kpiOdoSub.innerText = `+${formatNumber(gained)} km từ đầu`;
  }

  // 2. Alert Banner for Pending Maintenance / Expiry
  renderAlertBanner(vehicle);

  // 3. Recent Log List
  renderLogList(vehicle);
}

// Render dynamic alert banner
function renderAlertBanner(vehicle) {
  const bannerContainer = document.getElementById('alert-banner-container');
  if (!bannerContainer) return;

  const now = new Date();
  const alerts = [];

  // Check date reminders
  const dateItems = state.maintDate.filter(d => d.vehicleId === vehicle.id);
  dateItems.forEach(item => {
    const due = new Date(item.dueDate);
    const diffDays = Math.ceil((due - now) / (1000 * 60 * 60 * 24));
    if (diffDays <= 0) {
      alerts.push({
        urgent: true,
        text: `<strong>${item.name}</strong> đã quá hạn ${Math.abs(diffDays)} ngày!`
      });
    } else if (diffDays <= 30) {
      alerts.push({
        urgent: diffDays <= 14,
        text: `<strong>${item.name}</strong> sắp đến hạn (còn ${diffDays} ngày)`
      });
    }
  });

  // Check ODO reminders
  const odoItems = state.maintOdo.filter(o => o.vehicleId === vehicle.id);
  odoItems.forEach(item => {
    const remainKm = item.nextOdo - vehicle.currentOdo;
    if (remainKm <= 0) {
      alerts.push({
        urgent: true,
        text: `<strong>${item.name}</strong> đã quá hạn ${Math.abs(remainKm)} km!`
      });
    } else if (remainKm <= item.cycleKm * 0.2) {
      alerts.push({
        urgent: false,
        text: `<strong>${item.name}</strong> cần thực hiện sau ${remainKm} km nữa`
      });
    }
  });

  if (alerts.length > 0) {
    const topAlert = alerts[0];
    bannerContainer.innerHTML = `
      <div class="alert-banner ${topAlert.urgent ? 'urgent' : ''}" onclick="switchTab('maintenance')">
        <span class="alert-icon">${topAlert.urgent ? '🚨' : '⚠️'}</span>
        <div class="alert-text">${topAlert.text} <span style="text-decoration: underline; font-weight: 600; margin-left: 4px;">Xem ngay →</span></div>
      </div>
    `;
    bannerContainer.style.display = 'block';
  } else {
    bannerContainer.innerHTML = '';
    bannerContainer.style.display = 'none';
  }
}

// ==========================================
// PHOTO ATTACHMENT & LIGHTBOX HELPERS
// ==========================================
function handlePhotoUpload(event, type) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(e) {
    const img = new Image();
    img.onload = function() {
      const maxDim = 800;
      let width = img.width;
      let height = img.height;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      const compressedBase64 = canvas.toDataURL('image/jpeg', 0.65);
      currentPhotos[type] = compressedBase64;

      const previewBox = document.getElementById(`${type}-photo-preview`);
      const previewImg = document.getElementById(`${type}-photo-img`);
      if (previewBox && previewImg) {
        previewImg.src = compressedBase64;
        previewBox.style.display = 'inline-flex';
      }
      showToast('Đã đính kèm ảnh hóa đơn thành công! 📸');
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function removePhoto(type) {
  currentPhotos[type] = null;
  const input = document.getElementById(`${type}-photo-input`);
  if (input) input.value = '';
  const previewBox = document.getElementById(`${type}-photo-preview`);
  if (previewBox) previewBox.style.display = 'none';
}

function openPhotoViewer(src, caption) {
  const modal = document.getElementById('modal-photo-viewer');
  const img = document.getElementById('photo-viewer-img');
  const cap = document.getElementById('photo-viewer-caption');
  if (img) img.src = src;
  if (cap) cap.innerText = caption || 'Hóa đơn / Phiếu bảo dưỡng';
  openModal('modal-photo-viewer');
}

// ==========================================
// SEARCH & CATEGORY FILTER HELPERS
// ==========================================
function setLogCategoryFilter(category) {
  state.logCategoryFilter = category;
  const categories = ['all', 'fuel', 'repair', 'wash', 'parking', 'toll', 'paper'];
  categories.forEach(cat => {
    const chip = document.getElementById(`chip-cat-${cat}`);
    if (chip) {
      if (cat === category) chip.classList.add('active');
      else chip.classList.remove('active');
    }
  });
  renderLogList(getActiveVehicle());
}

function handleLogSearch() {
  const input = document.getElementById('log-search-input');
  const clearBtn = document.getElementById('log-search-clear');
  state.logSearchQuery = input ? input.value.trim().toLowerCase() : '';
  if (clearBtn) {
    clearBtn.style.display = state.logSearchQuery ? 'block' : 'none';
  }
  renderLogList(getActiveVehicle());
}

function clearLogSearch() {
  const input = document.getElementById('log-search-input');
  const clearBtn = document.getElementById('log-search-clear');
  if (input) input.value = '';
  if (clearBtn) clearBtn.style.display = 'none';
  state.logSearchQuery = '';
  renderLogList(getActiveVehicle());
}

// Render Timeline / Log List
function renderLogList(vehicle) {
  const container = document.getElementById('recent-logs-container');
  if (!container) return;

  // Filter logs for this vehicle
  let vehicleLogs = state.logs
    .filter(l => l.vehicleId === vehicle.id)
    .sort((a, b) => new Date(b.date) - new Date(a.date) || b.odo - a.odo);

  // 1. Filter by category
  if (state.logCategoryFilter && state.logCategoryFilter !== 'all') {
    if (state.logCategoryFilter === 'fuel') {
      vehicleLogs = vehicleLogs.filter(l => l.type === 'fuel');
    } else {
      vehicleLogs = vehicleLogs.filter(l => l.category === state.logCategoryFilter);
    }
  }

  // 2. Filter by search query
  if (state.logSearchQuery) {
    const q = state.logSearchQuery.toLowerCase();
    vehicleLogs = vehicleLogs.filter(l => {
      const noteMatch = (l.note || '').toLowerCase().includes(q);
      const odoMatch = (l.odo || '').toString().includes(q);
      const costMatch = (l.totalAmount || '').toString().includes(q);
      const catMatch = (l.category || '').toLowerCase().includes(q);
      const dateMatch = (l.date || '').includes(q);
      return noteMatch || odoMatch || costMatch || catMatch || dateMatch;
    });
  }

  // Filter by selected month if user picked a past month (offset > 0)
  const now = new Date();
  let filterNoticeHtml = '';
  if (state.selectedMonthOffset > 0) {
    const targetDate = new Date(now.getFullYear(), now.getMonth() - state.selectedMonthOffset, 1);
    const tm = targetDate.getMonth();
    const ty = targetDate.getFullYear();
    vehicleLogs = vehicleLogs.filter(l => {
      const d = new Date(l.date);
      return d.getMonth() === tm && d.getFullYear() === ty;
    });

    filterNoticeHtml = `
      <div style="background: rgba(var(--accent-rgb), 0.1); border: 1px dashed var(--accent-color); border-radius: 10px; padding: 8px 12px; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between; font-size: 0.75rem;">
        <span>📅 Đang lọc các giao dịch của: <strong>Tháng ${tm + 1}/${ty}</strong></span>
        <button style="background: transparent; border: none; color: var(--accent-color); font-weight: 600; cursor: pointer; text-decoration: underline;" onclick="changeOverviewMonth(0)">✕ Về tháng này</button>
      </div>
    `;
  }

  // Update summary bar
  const countEl = document.getElementById('filter-count-text');
  const totalEl = document.getElementById('filter-total-text');
  const totalFiltered = vehicleLogs.reduce((sum, l) => sum + (Number(l.totalAmount) || 0), 0);
  if (countEl) {
    if (state.logSearchQuery) {
      countEl.innerText = `Tìm thấy ${vehicleLogs.length} kết quả cho "${state.logSearchQuery}"`;
    } else if (state.logCategoryFilter && state.logCategoryFilter !== 'all') {
      countEl.innerText = `Đang lọc danh mục (${vehicleLogs.length} giao dịch)`;
    } else {
      countEl.innerText = `Hiển thị ${vehicleLogs.length} giao dịch`;
    }
  }
  if (totalEl) {
    totalEl.innerText = formatCurrency(totalFiltered);
  }

  if (vehicleLogs.length === 0) {
    container.innerHTML = filterNoticeHtml + `
      <div class="empty-state">
        <div class="empty-state-icon">🔍</div>
        <div class="empty-state-text">Không tìm thấy giao dịch nào phù hợp với bộ lọc hiện tại.</div>
        <button class="btn-primary" style="margin: 0 auto; padding: 10px 20px; font-size: 0.85rem;" onclick="clearLogSearch(); setLogCategoryFilter('all'); changeOverviewMonth(0);">
          Xóa bộ lọc &amp; Xem tất cả
        </button>
      </div>
    `;
    return;
  }

  const fuelMetrics = calculateFuelMetrics(vehicle.id);
  const metricMap = new Map();
  fuelMetrics.calculations.forEach(c => metricMap.set(c.logId, c));

  const isBike = vehicle.type === 'bike';
  const showKmL = state.unitPreference === 'auto' ? isBike : state.unitPreference === 'kml';

  container.innerHTML = filterNoticeHtml + vehicleLogs.map(log => {
    const isFuel = log.type === 'fuel';
    const dateFormatted = new Date(log.date).toLocaleDateString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });

    let icon = '⛽';
    let title = 'Đổ xăng';
    let typeClass = 'fuel';

    if (!isFuel) {
      typeClass = 'other';
      switch (log.category) {
        case 'wash': icon = '🧽'; title = 'Rửa xe'; break;
        case 'parking': icon = '🅿️'; title = 'Gửi xe'; break;
        case 'toll': icon = '🛣️'; title = 'Phí cầu đường ETC'; break;
        case 'repair': icon = '🔧'; title = 'Sửa chữa / Phụ tùng'; typeClass = 'maintenance'; break;
        case 'paper': icon = '📑'; title = 'Đăng kiểm / Bảo hiểm'; typeClass = 'maintenance'; break;
        default: icon = '💸'; title = 'Chi phí khác'; break;
      }
      if (log.note && log.note.length < 30) {
        title = log.note;
      }
    }

    const calc = metricMap.get(log.id);
    let efficiencyBadge = '';
    if (isFuel && calc) {
      const effText = showKmL ? `${calc.kmPerL} km/L` : `${calc.lPer100km} L/100km`;
      // Check if spike
      const isSpike = showKmL 
        ? (fuelMetrics.avgKmPerL > 0 && calc.kmPerL < fuelMetrics.avgKmPerL * 0.82)
        : (fuelMetrics.avgLPer100km > 0 && calc.lPer100km > fuelMetrics.avgLPer100km * 1.18);

      efficiencyBadge = `
        <span class="efficiency-tag ${isSpike ? 'spike' : ''}" title="${isSpike ? 'Ăn xăng bất thường so với mức trung bình!' : 'Mức tiêu hao bình thường'}">
          ${isSpike ? '⚠️ ' : ''}${effText}
        </span>
      `;
    }

    const odoText = log.odo ? `${formatNumber(log.odo)} km` : '';
    const detailsSub = isFuel 
      ? `${formatNumber(log.liters)} L • ${formatNumber(log.pricePerLiter)} ₫/L`
      : (log.note || 'Không có ghi chú');

    const photoBadge = log.photo ? `
      <div style="margin-top: 4px;">
        <button type="button" class="log-item-photo-btn" onclick="event.stopPropagation(); openPhotoViewer('${log.photo}', '${title} - Ngày ${dateFormatted}')">
          📷 Xem hóa đơn
        </button>
      </div>
    ` : '';

    return `
      <div class="log-item ${typeClass}">
        <div class="log-type-icon">${icon}</div>
        <div class="log-details">
          <div class="log-top-row">
            <span class="log-title">${title}</span>
            <span class="log-cost">${formatCurrency(log.totalAmount)}</span>
          </div>
          <div class="log-sub-row">
            <div class="log-metrics">
              <span>${odoText ? `${odoText} • ` : ''}${detailsSub}</span>
              ${efficiencyBadge}
              ${photoBadge}
            </div>
            <div style="display: flex; align-items: center; gap: 6px;">
              <span class="log-date">${dateFormatted}</span>
              <button class="log-action-del" onclick="deleteLog('${log.id}')" title="Xóa giao dịch này">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// Render Statistics Tab & Charts
function renderStats() {
  const vehicle = getActiveVehicle();
  const costPerKmEl = document.getElementById('stat-cost-per-km');
  const totalTrackedDistEl = document.getElementById('stat-total-dist');
  const totalSpendEl = document.getElementById('stat-total-spend');
  const totalLitersEl = document.getElementById('stat-total-liters');
  const breakdownContainer = document.getElementById('monthly-breakdown-container');

  if (!vehicle) {
    if (costPerKmEl) costPerKmEl.innerText = '0 ₫ / km';
    if (totalTrackedDistEl) totalTrackedDistEl.innerText = '0 km';
    if (totalSpendEl) totalSpendEl.innerText = '0 ₫';
    if (totalLitersEl) totalLitersEl.innerText = '0 L';
    if (fuelChartInstance) { fuelChartInstance.destroy(); fuelChartInstance = null; }
    if (costChartInstance) { costChartInstance.destroy(); costChartInstance = null; }
    if (breakdownContainer) {
      breakdownContainer.innerHTML = '<div style="text-align: center; color: var(--text-muted); font-size: 0.8rem; padding: 16px;">Chưa có phương tiện trong Garage.</div>';
    }
    return;
  }

  const metrics = calculateFuelMetrics(vehicle.id);
  const isBike = vehicle.type === 'bike';
  const showKmL = state.unitPreference === 'auto' ? isBike : state.unitPreference === 'kml';

  // Lifetime summaries
  const vehicleLogs = state.logs.filter(l => l.vehicleId === vehicle.id);
  const totalSpend = vehicleLogs.reduce((sum, l) => sum + (Number(l.totalAmount) || 0), 0);
  const trackedDistance = vehicle.currentOdo - vehicle.initialOdo;
  const costPerKm = trackedDistance > 0 ? Math.round(totalSpend / trackedDistance) : 0;

  if (costPerKmEl) costPerKmEl.innerText = `${formatNumber(costPerKm)} ₫ / km`;
  if (totalTrackedDistEl) totalTrackedDistEl.innerText = `${formatNumber(trackedDistance)} km`;
  if (totalSpendEl) totalSpendEl.innerText = formatCurrency(totalSpend);
  if (totalLitersEl) totalLitersEl.innerText = `${formatNumber(metrics.totalTrackedLiters)} L`;

  // Render Charts with Chart.js
  renderFuelEfficiencyChart(vehicle, metrics, showKmL);
  renderMonthlyCostChart(vehicle);
}

function renderFuelEfficiencyChart(vehicle, metrics, showKmL) {
  const canvas = document.getElementById('fuelEfficiencyChart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  if (fuelChartInstance) {
    fuelChartInstance.destroy();
  }

  const calcs = metrics.calculations;
  if (calcs.length === 0) {
    // Show placeholder in canvas
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '12px Inter';
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'center';
    ctx.fillText('Cần ít nhất 2 lần đổ xăng để vẽ biểu đồ tiêu thụ.', canvas.width / 2, canvas.height / 2);
    return;
  }

  const labels = calcs.map(c => {
    const d = new Date(c.date);
    return `${d.getDate()}/${d.getMonth() + 1} (${formatNumber(c.odo)}km)`;
  });

  const values = calcs.map(c => showKmL ? c.kmPerL : c.lPer100km);
  const avgVal = showKmL ? metrics.avgKmPerL : metrics.avgLPer100km;
  const avgArray = new Array(values.length).fill(avgVal);

  const accentColor = vehicle.type === 'bike' ? '#3b82f6' : '#f97316';
  const accentRgb = vehicle.type === 'bike' ? '59, 130, 246' : '249, 115, 22';
  const isLight = (state.theme === 'light');
  const gridColor = isLight ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.06)';
  const tickColor = isLight ? '#64748b' : '#94a3b8';
  const tooltipBg = isLight ? '#ffffff' : '#1f232d';
  const tooltipBorder = isLight ? '#cbd5e1' : '#3d4557';
  const tooltipTextColor = isLight ? '#0f172a' : '#f8fafc';

  // Highlight points that spike consumption
  const pointBgColors = calcs.map(c => {
    const val = showKmL ? c.kmPerL : c.lPer100km;
    const isBad = showKmL ? val < avgVal * 0.85 : val > avgVal * 1.15;
    return isBad ? '#ef4444' : accentColor;
  });

  fuelChartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: showKmL ? 'Tiêu hao (km/L - càng cao càng tốt)' : 'Tiêu hao (L/100km - càng thấp càng tốt)',
          data: values,
          borderColor: accentColor,
          backgroundColor: `rgba(${accentRgb}, 0.12)`,
          borderWidth: 2.5,
          fill: true,
          tension: 0.35,
          pointBackgroundColor: pointBgColors,
          pointBorderColor: isLight ? '#ffffff' : '#1f232d',
          pointBorderWidth: 2,
          pointRadius: 4.5,
          pointHoverRadius: 6.5
        },
        {
          label: `Trung bình (${avgVal} ${showKmL ? 'km/L' : 'L/100km'})`,
          data: avgArray,
          borderColor: isLight ? 'rgba(0, 0, 0, 0.3)' : 'rgba(255, 255, 255, 0.3)',
          borderWidth: 1.5,
          borderDash: [5, 5],
          pointRadius: 0,
          fill: false
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: {
            color: tickColor,
            font: { family: 'Inter', size: 11 }
          }
        },
        tooltip: {
          backgroundColor: tooltipBg,
          borderColor: tooltipBorder,
          borderWidth: 1,
          titleColor: tooltipTextColor,
          bodyColor: tooltipTextColor,
          titleFont: { family: 'Inter', weight: 'bold' },
          callbacks: {
            label: function(context) {
              return ` ${context.dataset.label}: ${context.raw} ${showKmL ? 'km/L' : 'L/100km'}`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { color: gridColor },
          ticks: { color: tickColor, font: { size: 10 } }
        },
        y: {
          grid: { color: gridColor },
          ticks: { color: tickColor, font: { family: 'Inter' } }
        }
      }
    }
  });
}

function renderMonthlyCostChart(vehicle) {
  const canvas = document.getElementById('monthlyCostChart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  if (costChartInstance) {
    costChartInstance.destroy();
  }

  // Calculate only months since the vehicle was activated
  const activeMonths = getVehicleActiveMonths(vehicle);
  const monthLabels = activeMonths.map(item => item.label);
  const fuelData = new Array(activeMonths.length).fill(0);
  const otherData = new Array(activeMonths.length).fill(0);

  const vehicleLogs = state.logs.filter(l => l.vehicleId === vehicle.id);
  vehicleLogs.forEach(log => {
    const d = new Date(log.date);
    const m = d.getMonth();
    const y = d.getFullYear();
    const idx = activeMonths.findIndex(item => item.m === m && item.y === y);
    if (idx !== -1) {
      const amt = Number(log.totalAmount) || 0;
      if (log.type === 'fuel') {
        fuelData[idx] += amt;
      } else {
        otherData[idx] += amt;
      }
    }
  });

  const accentColor = vehicle.type === 'bike' ? '#3b82f6' : '#f97316';
  const isLight = (state.theme === 'light');
  const gridColor = isLight ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.06)';
  const tickColor = isLight ? '#64748b' : '#94a3b8';
  const tooltipBg = isLight ? '#ffffff' : '#1f232d';
  const tooltipBorder = isLight ? '#cbd5e1' : '#3d4557';
  const tooltipTextColor = isLight ? '#0f172a' : '#f8fafc';

  costChartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: monthLabels,
      datasets: [
        {
          label: 'Tiền xăng (₫)',
          data: fuelData,
          backgroundColor: accentColor,
          borderRadius: 6
        },
        {
          label: 'Chi phí khác (₫)',
          data: otherData,
          backgroundColor: '#8b5cf6',
          borderRadius: 6
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: { color: tickColor, font: { family: 'Inter', size: 11 } }
        },
        tooltip: {
          backgroundColor: tooltipBg,
          borderColor: tooltipBorder,
          borderWidth: 1,
          titleColor: tooltipTextColor,
          bodyColor: tooltipTextColor,
          callbacks: {
            label: function(context) {
              return ` ${context.dataset.label}: ${formatNumber(context.raw)} ₫`;
            }
          }
        }
      },
      scales: {
        x: {
          stacked: true,
          grid: { color: gridColor },
          ticks: { color: tickColor }
        },
        y: {
          stacked: true,
          grid: { color: gridColor },
          ticks: {
            color: tickColor,
            callback: value => `${formatNumber(value / 1000)}k`
          }
        }
      }
    }
  });

  // Render detailed month breakdown cards in Tab 2
  const breakdownContainer = document.getElementById('monthly-breakdown-container');
  if (breakdownContainer) {
    let rowsHtml = '';
    // Reverse order so newest month is first
    for (let idx = activeMonths.length - 1; idx >= 0; idx--) {
      const item = activeMonths[idx];
      const fuelAmt = fuelData[idx];
      const otherAmt = otherData[idx];
      const totalAmt = fuelAmt + otherAmt;
      
      let badgeTag = '';
      if (item.offset === 0) badgeTag = '<span style="font-size: 0.68rem; background: var(--accent-dim); color: var(--accent-color); padding: 1px 6px; border-radius: 4px;">Tháng này</span>';
      else if (item.offset === 1) badgeTag = '<span style="font-size: 0.68rem; background: var(--bg-deep); color: var(--text-muted); padding: 1px 6px; border-radius: 4px;">Tháng trước</span>';

      rowsHtml += `
        <div class="month-row-card" onclick="viewMonthDetails(${item.offset})">
          <div>
            <div class="month-row-name">
              <span>${item.fullLabel}</span>
              ${badgeTag}
            </div>
            <div class="month-row-sub">
              ⛽ Xăng: ${formatCurrency(fuelAmt)} • 🛠️ Khác: ${formatCurrency(otherAmt)}
            </div>
          </div>
          <div>
            <div class="month-row-total">${formatCurrency(totalAmt)}</div>
            <div class="month-row-action">Xem chi tiết →</div>
          </div>
        </div>
      `;
    }
    breakdownContainer.innerHTML = rowsHtml;
  }
}

// Click to view a specific month's transactions
function viewMonthDetails(offset) {
  state.selectedMonthOffset = offset;
  switchTab('overview');
  renderOverviewMonthSelect();
  renderOverview();
}

// Render Maintenance Tab
function renderMaintenance() {
  const vehicle = getActiveVehicle();
  const odoContainer = document.getElementById('maint-odo-container');
  const dateContainer = document.getElementById('maint-date-container');

  if (!vehicle) {
    if (odoContainer) {
      odoContainer.innerHTML = `
        <div class="empty-state" style="padding: 24px;">
          <div class="empty-state-text">Chưa có phương tiện nào trong Garage.</div>
          <button class="btn-primary" style="margin: 0 auto; padding: 10px 20px; font-size: 0.85rem;" onclick="openAddVehicleModal()">
            + Thêm xe mới ngay
          </button>
        </div>
      `;
    }
    if (dateContainer) {
      dateContainer.innerHTML = `
        <div class="empty-state" style="padding: 24px;">
          <div class="empty-state-text">Chưa có phương tiện nào trong Garage.</div>
        </div>
      `;
    }
    return;
  }

  const now = new Date();

  // A. ODO Based Maintenance
  const odoItems = state.maintOdo.filter(o => o.vehicleId === vehicle.id);

  if (odoContainer) {
    if (odoItems.length === 0) {
      odoContainer.innerHTML = `
        <div class="empty-state" style="padding: 20px;">
          <div class="empty-state-text">Chưa có hạng mục bảo dưỡng theo Km nào.</div>
        </div>
      `;
    } else {
      odoContainer.innerHTML = odoItems.map(item => {
        const cycle = item.cycleKm || 2000;
        const lastOdo = item.lastOdo || 0;
        const nextOdo = item.nextOdo || (lastOdo + cycle);
        const currentOdo = vehicle.currentOdo;
        
        const distanceDone = currentOdo - lastOdo;
        const remainKm = nextOdo - currentOdo;
        let progress = Math.min(100, Math.max(0, (distanceDone / cycle) * 100));

        let statusClass = 'green';
        let badgeClass = 'badge-green';
        let cardClass = '';
        let statusText = `Còn ${formatNumber(remainKm)} km`;

        if (remainKm <= 0) {
          statusClass = 'red';
          badgeClass = 'badge-red';
          cardClass = 'critical';
          statusText = `QUÁ HẠN ${formatNumber(Math.abs(remainKm))} KM!`;
          progress = 100;
        } else if (progress >= 80) {
          statusClass = 'yellow';
          badgeClass = 'badge-yellow';
          cardClass = 'warning';
          statusText = `Sắp tới hạn (${formatNumber(remainKm)} km)`;
        }

        return `
          <div class="maint-card ${cardClass}">
            <div class="maint-header">
              <div class="maint-title-box">
                <span style="font-size: 1.1rem;">🛠️</span>
                <span class="maint-title">${item.name}</span>
              </div>
              <span class="maint-badge ${badgeClass}">${statusText}</span>
            </div>
            
            <div class="maint-progress-bg">
              <div class="maint-progress-bar ${statusClass}" style="width: ${progress}%;"></div>
            </div>

            <div class="maint-footer">
              <span class="maint-metrics">Chu kỳ: ${formatNumber(cycle)} km • Lần trước: ${formatNumber(lastOdo)} km</span>
              <div style="display: flex; gap: 6px; align-items: center;">
                <button class="btn-maint-edit" onclick="openEditMaintOdoModal('${item.id}')" title="Chỉnh sửa chu kỳ & thông tin">
                  ✏️
                </button>
                <button class="btn-maint-action" onclick="openCompleteOdoModal('${item.id}')">
                  ✓ Đã làm (Reset)
                </button>
              </div>
            </div>
            ${item.note ? `<div style="font-size: 0.7rem; color: var(--text-dim); margin-top: 6px;">Ghi chú: ${item.note}</div>` : ''}
          </div>
        `;
      }).join('');
    }
  }

  // B. Date Based Reminders (Documents & Periodic)
  const dateItems = state.maintDate.filter(d => d.vehicleId === vehicle.id);

  if (dateContainer) {
    if (dateItems.length === 0) {
      dateContainer.innerHTML = `
        <div class="empty-state" style="padding: 20px;">
          <div class="empty-state-text">Chưa có nhắc hạn theo ngày nào.</div>
        </div>
      `;
    } else {
      dateContainer.innerHTML = dateItems.map(item => {
        const dueDate = new Date(item.dueDate);
        const diffDays = Math.ceil((dueDate - now) / (1000 * 60 * 60 * 24));

        let badgeClass = 'badge-green';
        let cardClass = '';
        let badgeText = `Còn ${diffDays} ngày`;

        if (diffDays < 0) {
          badgeClass = 'badge-red';
          cardClass = 'critical';
          badgeText = `HẾT HẠN ${Math.abs(diffDays)} NGÀY!`;
        } else if (diffDays <= 30) {
          badgeClass = diffDays <= 14 ? 'badge-red' : 'badge-yellow';
          cardClass = diffDays <= 14 ? 'critical' : 'warning';
          badgeText = `CÒN ${diffDays} NGÀY`;
        }

        const dateStr = dueDate.toLocaleDateString('vi-VN', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric'
        });

        return `
          <div class="maint-card ${cardClass}">
            <div class="maint-header">
              <div class="maint-title-box">
                <span style="font-size: 1.1rem;">📑</span>
                <span class="maint-title">${item.name}</span>
              </div>
              <span class="maint-badge ${badgeClass}">${badgeText}</span>
            </div>

            <div class="maint-footer" style="margin-top: 8px;">
              <span class="maint-metrics">Hạn chót: <strong>${dateStr}</strong></span>
              <div style="display: flex; gap: 6px; align-items: center;">
                <button class="btn-maint-edit" onclick="openEditMaintDateModal('${item.id}')" title="Chỉnh sửa thông tin">
                  ✏️
                </button>
                <button class="btn-maint-action" onclick="openRenewDateModal('${item.id}')">
                  🔄 Gia hạn (+1 năm)
                </button>
              </div>
            </div>
            ${item.note ? `<div style="font-size: 0.7rem; color: var(--text-dim); margin-top: 6px;">Ghi chú: ${item.note}</div>` : ''}
          </div>
        `;
      }).join('');
    }
  }
}

// Master Render
function renderAll() {
  applyVehicleTheme();
  renderHeader();
  renderOverview();
  if (state.currentTab === 'stats') {
    renderStats();
  } else if (state.currentTab === 'maintenance') {
    renderMaintenance();
  }
}

// ==========================================
// 4. TAB NAVIGATION & FILTERS
// ==========================================
function switchTab(tabName) {
  state.currentTab = tabName;
  document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));

  const targetTab = document.getElementById(`tab-${tabName}`);
  const targetNav = document.getElementById(`nav-${tabName}`);

  if (targetTab) targetTab.classList.add('active');
  if (targetNav) targetNav.classList.add('active');

  window.scrollTo({ top: 0, behavior: 'smooth' });

  if (tabName === 'stats') {
    setTimeout(renderStats, 50);
  } else if (tabName === 'maintenance') {
    renderMaintenance();
  } else {
    renderOverview();
  }
}

function setFilter(filterType) {
  state.activeFilter = filterType;
  document.querySelectorAll('.chip').forEach(el => el.classList.remove('active'));
  const targetChip = document.getElementById(`chip-${filterType}`);
  if (targetChip) targetChip.classList.add('active');

  const vehicle = getActiveVehicle();
  if (vehicle) renderLogList(vehicle);
}

function toggleUnitPreference() {
  const vehicle = getActiveVehicle();
  const isBike = vehicle.type === 'bike';
  const currentShowKmL = state.unitPreference === 'auto' ? isBike : state.unitPreference === 'kml';
  
  state.unitPreference = currentShowKmL ? 'l100km' : 'kml';
  saveState();
  renderOverview();
  if (state.currentTab === 'stats') renderStats();
  showToast(`Đã đổi đơn vị hiển thị sang: ${state.unitPreference === 'kml' ? 'km/Lít' : 'Lít/100km'}`);
}

function selectVehicle(vehicleId) {
  state.activeVehicleId = vehicleId;
  saveState();
  closeModal('modal-vehicle-switcher');
  renderAll();
  if (typeof renderFuelPriceWidget === 'function') renderFuelPriceWidget();
  showToast(`Đã chuyển sang: ${getActiveVehicle().name}`);
}

// ==========================================
// 5. MODAL MANAGEMENT
// ==========================================
function openModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) el.classList.add('active');
}

function closeModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) el.classList.remove('active');
}

// Quick entry modal
let currentEntryType = 'fuel';

function openAddEntryModal(defaultType = 'fuel') {
  currentEntryType = defaultType;
  switchEntryTab(defaultType);

  const vehicle = getActiveVehicle();
  if (!vehicle) {
    alert('Garage của bạn đang trống. Vui lòng thêm chiếc xe đầu tiên trước khi nhập giao dịch!');
    openAddVehicleModal();
    return;
  }

  const now = new Date();
  const dateStr = now.toISOString().split('T')[0];

  // Prefill fuel form
  const fuelOdoInput = document.getElementById('fuel-odo');
  const fuelDateInput = document.getElementById('fuel-date');
  const fuelPriceInput = document.getElementById('fuel-price');
  const fuelTotalInput = document.getElementById('fuel-total');
  const fuelLitersInput = document.getElementById('fuel-liters');

  if (fuelDateInput) fuelDateInput.value = dateStr;
  if (fuelOdoInput) fuelOdoInput.value = vehicle.currentOdo;
  if (fuelPriceInput) {
    const liveSel = typeof getSelectedFuelPrice === 'function' ? getSelectedFuelPrice() : null;
    if (liveSel && liveSel.price) {
      fuelPriceInput.value = liveSel.price;
      fuelPriceInput.dataset.autoFilled = '1';
    } else if (!fuelPriceInput.value) {
      fuelPriceInput.value = vehicle.type === 'bike' ? 21050 : 21050;
      fuelPriceInput.dataset.autoFilled = '1';
    }
  }
  if (typeof renderModalFuelPriceChips === 'function') renderModalFuelPriceChips();
  if (fuelTotalInput) fuelTotalInput.value = '';
  if (fuelLitersInput) fuelLitersInput.value = '';

  // Prefill other expense form
  const otherDateInput = document.getElementById('other-date');
  const otherOdoInput = document.getElementById('other-odo');
  const otherAmountInput = document.getElementById('other-amount');
  const otherNoteInput = document.getElementById('other-note');

  if (otherDateInput) otherDateInput.value = dateStr;
  if (otherOdoInput) otherOdoInput.value = vehicle.currentOdo;
  if (otherAmountInput) otherAmountInput.value = '';
  if (otherNoteInput) otherNoteInput.value = '';

  updateFuelCalcPreview();
  openModal('modal-add-entry');
}

function switchEntryTab(type) {
  currentEntryType = type;
  const btnFuel = document.getElementById('btn-entry-fuel');
  const btnOther = document.getElementById('btn-entry-other');
  const formFuel = document.getElementById('form-entry-fuel');
  const formOther = document.getElementById('form-entry-other');

  if (type === 'fuel') {
    btnFuel.classList.add('active');
    btnOther.classList.remove('active');
    formFuel.style.display = 'flex';
    formOther.style.display = 'none';
  } else {
    btnOther.classList.add('active');
    btnFuel.classList.remove('active');
    formFuel.style.display = 'none';
    formOther.style.display = 'flex';
  }
}

// Realtime fuel math in modal
function handleFuelTotalChange() {
  const total = parseFloat(document.getElementById('fuel-total').value) || 0;
  const price = parseFloat(document.getElementById('fuel-price').value) || 0;
  if (price > 0 && total > 0) {
    const liters = (total / price).toFixed(2);
    document.getElementById('fuel-liters').value = liters;
  }
  updateFuelCalcPreview();
}

function handleFuelLitersChange() {
  const liters = parseFloat(document.getElementById('fuel-liters').value) || 0;
  const price = parseFloat(document.getElementById('fuel-price').value) || 0;
  if (price > 0 && liters > 0) {
    const total = Math.round(liters * price);
    document.getElementById('fuel-total').value = total;
  }
  updateFuelCalcPreview();
}

function updateFuelCalcPreview() {
  const vehicle = getActiveVehicle();
  if (!vehicle) return;

  const previewBox = document.getElementById('fuel-calc-preview');
  if (!previewBox) return;

  const odo = parseInt(document.getElementById('fuel-odo').value) || vehicle.currentOdo;
  const liters = parseFloat(document.getElementById('fuel-liters').value) || 0;
  const prevFuelLogs = getVehicleFuelLogs(vehicle.id);
  const lastLog = prevFuelLogs.length > 0 ? prevFuelLogs[prevFuelLogs.length - 1] : null;

  if (lastLog && odo > lastLog.odo && liters > 0) {
    const dist = odo - lastLog.odo;
    const kmPerL = (dist / liters).toFixed(1);
    const lPer100km = ((liters / dist) * 100).toFixed(2);

    previewBox.innerHTML = `
      <div class="calc-preview-title">Dự tính hiệu suất lần đổ này:</div>
      <div class="calc-preview-metrics">
        <span>Quãng đường: <strong>+${formatNumber(dist)} km</strong></span>
        <span>Hiệu suất: <strong>${kmPerL} km/L</strong> (${lPer100km} L/100km)</span>
      </div>
    `;
    previewBox.style.display = 'flex';
  } else {
    previewBox.innerHTML = `
      <div class="calc-preview-title">Dự tính hiệu suất:</div>
      <div class="calc-preview-metrics">
        <span>Nhập ODO lớn hơn lần trước (${lastLog ? formatNumber(lastLog.odo) : 0} km) để xem hiệu suất</span>
      </div>
    `;
    previewBox.style.display = 'flex';
  }
}

// Save Fuel Entry
function saveFuelEntry(e) {
  e.preventDefault();
  const vehicle = getActiveVehicle();
  if (!vehicle) return;

  const odo = parseInt(document.getElementById('fuel-odo').value);
  const date = document.getElementById('fuel-date').value;
  const price = parseFloat(document.getElementById('fuel-price').value);
  const total = parseFloat(document.getElementById('fuel-total').value);
  const liters = parseFloat(document.getElementById('fuel-liters').value);
  const isFull = document.getElementById('fuel-is-full').checked;
  const note = document.getElementById('fuel-note').value.trim();

  if (!odo || !date || !total || !liters) {
    alert('Vui lòng điền đầy đủ ODO, ngày, số tiền và số lít!');
    return;
  }

  const newLog = {
    id: `log_${Date.now()}`,
    vehicleId: vehicle.id,
    type: 'fuel',
    date,
    odo,
    liters,
    pricePerLiter: price,
    totalAmount: total,
    isFull,
    category: 'fuel',
    note: note || 'Đổ xăng',
    photo: currentPhotos.fuel || null
  };

  state.logs.push(newLog);
  removePhoto('fuel');

  // Update vehicle current ODO if higher
  if (odo > vehicle.currentOdo) {
    vehicle.currentOdo = odo;
  }

  saveState();
  closeModal('modal-add-entry');
  renderAll();
  showToast(`Đã thêm lần đổ xăng: ${formatCurrency(total)} (${liters} L)`);
}

// Save Other Expense Entry
function saveOtherEntry(e) {
  e.preventDefault();
  const vehicle = getActiveVehicle();
  if (!vehicle) return;

  const category = document.getElementById('other-category').value;
  const amount = parseFloat(document.getElementById('other-amount').value);
  const date = document.getElementById('other-date').value;
  const odo = parseInt(document.getElementById('other-odo').value) || vehicle.currentOdo;
  const note = document.getElementById('other-note').value.trim();

  if (!amount || !date) {
    alert('Vui lòng nhập số tiền và ngày!');
    return;
  }

  const newLog = {
    id: `log_${Date.now()}`,
    vehicleId: vehicle.id,
    type: 'other',
    date,
    odo,
    totalAmount: amount,
    category,
    note: note || 'Chi phí vận hành',
    photo: currentPhotos.other || null
  };

  state.logs.push(newLog);
  removePhoto('other');

  if (odo > vehicle.currentOdo) {
    vehicle.currentOdo = odo;
  }

  saveState();
  closeModal('modal-add-entry');
  renderAll();
  showToast(`Đã thêm chi phí: ${formatCurrency(amount)}`);
}

// Delete Log Entry
function deleteLog(logId) {
  if (!confirm('Bạn có chắc muốn xóa bản ghi này?')) return;
  state.logs = state.logs.filter(l => l.id !== logId);
  saveState();
  renderAll();
  showToast('Đã xóa bản ghi!');
}

// ==========================================
// 6. VEHICLE MANAGEMENT
// ==========================================
function openAddVehicleModal() {
  document.getElementById('new-vehicle-name').value = '';
  document.getElementById('new-vehicle-plate').value = '';
  document.getElementById('new-vehicle-odo').value = '';
  openModal('modal-add-vehicle');
}

function saveNewVehicle(e) {
  e.preventDefault();
  const type = document.getElementById('new-vehicle-type').value;
  const name = document.getElementById('new-vehicle-name').value.trim();
  const plate = document.getElementById('new-vehicle-plate').value.trim();
  const odo = parseInt(document.getElementById('new-vehicle-odo').value) || 0;

  if (!name || !plate) {
    alert('Vui lòng nhập tên xe và biển số xe!');
    return;
  }

  const vehicleId = `v_${Date.now()}`;
  const newVehicle = {
    id: vehicleId,
    type,
    name,
    plate,
    initialOdo: odo,
    currentOdo: odo,
    createdAt: new Date().toISOString().split('T')[0]
  };

  state.vehicles.push(newVehicle);

  // Auto initialize default maintenance templates for new vehicle
  initializeVehicleTemplates(vehicleId, type, odo);

  state.activeVehicleId = vehicleId;
  saveState();
  closeModal('modal-add-vehicle');
  renderAll();
  showToast(`Đã thêm thành công xe: ${name}!`);
}

// Initialize templates based on vehicle type
function initializeVehicleTemplates(vehicleId, type, currentOdo) {
  const now = new Date();
  const nextYearStr = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate()).toISOString().split('T')[0];

  if (type === 'bike') {
    state.maintOdo.push(
      {
        id: `m_${Date.now()}_1`,
        vehicleId,
        name: 'Thay nhớt máy',
        cycleKm: 2000,
        lastOdo: currentOdo,
        nextOdo: currentOdo + 2000,
        note: 'Định kỳ mỗi 2.000 km'
      },
      {
        id: `m_${Date.now()}_2`,
        vehicleId,
        name: 'Thay nhớt láp (hộp số)',
        cycleKm: 6000,
        lastOdo: currentOdo,
        nextOdo: currentOdo + 6000,
        note: 'Cứ 3 lần nhớt máy thì 1 lần nhớt láp'
      },
      {
        id: `m_${Date.now()}_3`,
        vehicleId,
        name: 'Vệ sinh & Thay lọc gió',
        cycleKm: 5000,
        lastOdo: currentOdo,
        nextOdo: currentOdo + 5000,
        note: 'Kiểm tra độ sạch lọc gió'
      }
    );

    state.maintDate.push(
      {
        id: `d_${Date.now()}_1`,
        vehicleId,
        name: 'Bảo hiểm TNDS bắt buộc Xe máy',
        dueDate: nextYearStr,
        note: 'Thời hạn 1 năm'
      }
    );
  } else {
    // Car templates
    state.maintOdo.push(
      {
        id: `m_${Date.now()}_1`,
        vehicleId,
        name: 'Thay nhớt máy & Lọc nhớt',
        cycleKm: 5000,
        lastOdo: currentOdo,
        nextOdo: currentOdo + 5000,
        note: 'Nhớt tổng hợp toàn phần'
      },
      {
        id: `m_${Date.now()}_2`,
        vehicleId,
        name: 'Đảo lốp & Cân mâm bấm chì',
        cycleKm: 10000,
        lastOdo: currentOdo,
        nextOdo: currentOdo + 10000,
        note: 'Đảo chéo 4 bánh'
      },
      {
        id: `m_${Date.now()}_3`,
        vehicleId,
        name: 'Thay lọc gió động cơ & Lọc cabin',
        cycleKm: 10000,
        lastOdo: currentOdo,
        nextOdo: currentOdo + 10000,
        note: 'Đảm bảo không khí sạch trong xe'
      }
    );

    state.maintDate.push(
      {
        id: `d_${Date.now()}_1`,
        vehicleId,
        name: 'Đăng kiểm định kỳ Ô tô',
        dueDate: nextYearStr,
        note: 'Kiểm tra phanh và khí thải'
      },
      {
        id: `d_${Date.now()}_2`,
        vehicleId,
        name: 'Bảo hiểm TNDS bắt buộc Ô tô',
        dueDate: nextYearStr,
        note: 'Thời hạn 1 năm'
      },
      {
        id: `d_${Date.now()}_3`,
        vehicleId,
        name: 'Bảo hiểm thân vỏ vật chất',
        dueDate: nextYearStr,
        note: 'Có thủy kích và mất cắp phụ tùng'
      }
    );
  }
}

// ==========================================
// 7. MAINTENANCE ACTION MODALS
// ==========================================
let activeMaintOdoId = null;

function openCompleteOdoModal(maintId) {
  activeMaintOdoId = maintId;
  const item = state.maintOdo.find(m => m.id === maintId);
  const vehicle = getActiveVehicle();
  if (!item || !vehicle) return;

  document.getElementById('complete-odo-name').innerText = item.name;
  document.getElementById('complete-odo-current').value = vehicle.currentOdo;
  document.getElementById('complete-odo-cost').value = '';
  document.getElementById('complete-odo-date').value = new Date().toISOString().split('T')[0];

  openModal('modal-complete-odo');
}

function saveCompleteOdo(e) {
  e.preventDefault();
  const item = state.maintOdo.find(m => m.id === activeMaintOdoId);
  const vehicle = getActiveVehicle();
  if (!item || !vehicle) return;

  const odo = parseInt(document.getElementById('complete-odo-current').value) || vehicle.currentOdo;
  const cost = parseFloat(document.getElementById('complete-odo-cost').value) || 0;
  const date = document.getElementById('complete-odo-date').value;

  // Reset benchmark
  item.lastOdo = odo;
  item.nextOdo = odo + item.cycleKm;

  if (odo > vehicle.currentOdo) {
    vehicle.currentOdo = odo;
  }

  // Optionally log expense
  if (cost > 0) {
    state.logs.push({
      id: `log_${Date.now()}`,
      vehicleId: vehicle.id,
      type: 'other',
      date,
      odo,
      totalAmount: cost,
      category: 'repair',
      note: `Bảo dưỡng: ${item.name}`,
      photo: currentPhotos['complete-odo'] || null
    });
  }
  removePhoto('complete-odo');

  saveState();
  closeModal('modal-complete-odo');
  renderAll();
  showToast(`Đã reset mốc bảo dưỡng "${item.name}"!`);
}

function openRenewDateModal(maintId) {
  const item = state.maintDate.find(d => d.id === maintId);
  if (!item) return;

  const currentDue = new Date(item.dueDate);
  // Add 1 year
  const newDue = new Date(currentDue.getFullYear() + 1, currentDue.getMonth(), currentDue.getDate());
  const newDueStr = newDue.toISOString().split('T')[0];

  const userConfirm = confirm(`Gia hạn thêm 1 năm cho "${item.name}" (Hạn mới: ${newDueStr})?`);
  if (userConfirm) {
    item.dueDate = newDueStr;
    saveState();
    renderAll();
    showToast(`Đã gia hạn "${item.name}" đến ngày ${newDueStr}!`);
  }
}

// Add Custom Maintenance Item
function openAddMaintItemModal() {
  document.getElementById('new-maint-name').value = '';
  document.getElementById('new-maint-cycle').value = '5000';
  document.getElementById('new-maint-duedate').value = '';
  toggleMaintTypeFields();
  openModal('modal-add-maint');
}

function toggleMaintTypeFields() {
  const type = document.getElementById('new-maint-type').value;
  const odoField = document.getElementById('field-maint-odo');
  const dateField = document.getElementById('field-maint-date');

  if (type === 'odo') {
    odoField.style.display = 'flex';
    dateField.style.display = 'none';
  } else {
    odoField.style.display = 'none';
    dateField.style.display = 'flex';
  }
}

function saveNewMaintItem(e) {
  e.preventDefault();
  const vehicle = getActiveVehicle();
  if (!vehicle) return;

  const type = document.getElementById('new-maint-type').value;
  const name = document.getElementById('new-maint-name').value.trim();
  const note = document.getElementById('new-maint-note').value.trim();

  if (!name) {
    alert('Vui lòng nhập tên hạng mục!');
    return;
  }

  if (type === 'odo') {
    const cycle = parseInt(document.getElementById('new-maint-cycle').value) || 2000;
    state.maintOdo.push({
      id: `m_${Date.now()}`,
      vehicleId: vehicle.id,
      name,
      cycleKm: cycle,
      lastOdo: vehicle.currentOdo,
      nextOdo: vehicle.currentOdo + cycle,
      note
    });
  } else {
    const dueDate = document.getElementById('new-maint-duedate').value;
    if (!dueDate) {
      alert('Vui lòng chọn ngày hết hạn!');
      return;
    }
    state.maintDate.push({
      id: `d_${Date.now()}`,
      vehicleId: vehicle.id,
      name,
      dueDate,
      note
    });
  }

  saveState();
  closeModal('modal-add-maint');
  renderAll();
  showToast(`Đã thêm mục "${name}"!`);
}

// ------------------------------------------
// EDIT & DELETE MAINTENANCE ITEMS
// ------------------------------------------
function openEditMaintOdoModal(maintId) {
  const item = state.maintOdo.find(m => m.id === maintId);
  if (!item) return;

  document.getElementById('edit-odo-id').value = item.id;
  document.getElementById('edit-odo-name').value = item.name;
  document.getElementById('edit-odo-cycle').value = item.cycleKm;
  document.getElementById('edit-odo-last').value = item.lastOdo || 0;
  document.getElementById('edit-odo-note').value = item.note || '';

  openModal('modal-edit-maint-odo');
}

function saveEditMaintOdo(e) {
  e.preventDefault();
  const id = document.getElementById('edit-odo-id').value;
  const item = state.maintOdo.find(m => m.id === id);
  if (!item) return;

  const name = document.getElementById('edit-odo-name').value.trim();
  const cycle = parseInt(document.getElementById('edit-odo-cycle').value) || item.cycleKm;
  const lastOdo = parseInt(document.getElementById('edit-odo-last').value) || 0;
  const note = document.getElementById('edit-odo-note').value.trim();

  item.name = name;
  item.cycleKm = cycle;
  item.lastOdo = lastOdo;
  item.nextOdo = lastOdo + cycle;
  item.note = note;

  saveState();
  closeModal('modal-edit-maint-odo');
  renderAll();
  showToast(`Đã cập nhật chu kỳ "${name}" thành ${formatNumber(cycle)} km!`);
}

function deleteMaintOdoItem() {
  const id = document.getElementById('edit-odo-id').value;
  const item = state.maintOdo.find(m => m.id === id);
  if (!item) return;

  if (confirm(`Bạn có chắc muốn xóa hạng mục bảo dưỡng "${item.name}"?`)) {
    state.maintOdo = state.maintOdo.filter(m => m.id !== id);
    saveState();
    closeModal('modal-edit-maint-odo');
    renderAll();
    showToast(`Đã xóa hạng mục "${item.name}"!`);
  }
}

function openEditMaintDateModal(maintId) {
  const item = state.maintDate.find(d => d.id === maintId);
  if (!item) return;

  document.getElementById('edit-date-id').value = item.id;
  document.getElementById('edit-date-name').value = item.name;
  document.getElementById('edit-date-due').value = item.dueDate;
  document.getElementById('edit-date-note').value = item.note || '';

  openModal('modal-edit-maint-date');
}

function saveEditMaintDate(e) {
  e.preventDefault();
  const id = document.getElementById('edit-date-id').value;
  const item = state.maintDate.find(d => d.id === id);
  if (!item) return;

  const name = document.getElementById('edit-date-name').value.trim();
  const dueDate = document.getElementById('edit-date-due').value;
  const note = document.getElementById('edit-date-note').value.trim();

  item.name = name;
  item.dueDate = dueDate;
  item.note = note;

  saveState();
  closeModal('modal-edit-maint-date');
  renderAll();
  showToast(`Đã cập nhật "${name}"!`);
}

function deleteMaintDateItem() {
  const id = document.getElementById('edit-date-id').value;
  const item = state.maintDate.find(d => d.id === id);
  if (!item) return;

  if (confirm(`Bạn có chắc muốn xóa hạng mục "${item.name}"?`)) {
    state.maintDate = state.maintDate.filter(d => d.id !== id);
    saveState();
    closeModal('modal-edit-maint-date');
    renderAll();
    showToast(`Đã xóa "${item.name}"!`);
  }
}

// ------------------------------------------
// QUICK UPDATE ODO
// ------------------------------------------
function openQuickUpdateOdoModal() {
  const vehicle = getActiveVehicle();
  if (!vehicle) return;
  document.getElementById('quick-odo-input').value = vehicle.currentOdo;
  openModal('modal-quick-odo');
}

function saveQuickOdo(e) {
  e.preventDefault();
  const vehicle = getActiveVehicle();
  if (!vehicle) return;

  const newOdo = parseInt(document.getElementById('quick-odo-input').value);
  if (isNaN(newOdo) || newOdo < 0) {
    alert('Vui lòng nhập số ODO hợp lệ!');
    return;
  }

  vehicle.currentOdo = newOdo;
  saveState();
  closeModal('modal-quick-odo');
  renderAll();
  showToast(`Đã cập nhật số ODO xe thành ${formatNumber(newOdo)} km!`);
}

// ==========================================
// 8. DATA EXPORT / IMPORT / RESET
// ==========================================
function openSettingsModal() {
  openModal('modal-settings');
}

async function exportJSON() {
  const jsonContent = JSON.stringify(state, null, 2);
  const dateStr = new Date().toISOString().split('T')[0];
  const fileName = `nhatkyxe_backup_${dateStr}.json`;

  // 1. Android Capacitor Filesystem & Share Sheet
  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem) {
    try {
      const Filesystem = window.Capacitor.Plugins.Filesystem;
      const Share = window.Capacitor.Plugins.Share;
      const writeRes = await Filesystem.writeFile({
        path: fileName,
        data: jsonContent,
        directory: 'CACHE',
        encoding: 'utf8'
      });

      if (Share && writeRes && writeRes.uri) {
        await Share.share({
          title: 'Sao lưu dữ liệu Nhật Ký Xe',
          text: 'File sao lưu dữ liệu xe từ Nhật Ký Xe',
          url: writeRes.uri,
          dialogTitle: 'Lưu hoặc chia sẻ file sao lưu JSON'
        });
        showToast('Đã mở bảng lưu/chia sẻ file JSON!');
        return;
      }
    } catch (e) {
      console.warn('Capacitor exportJSON error:', e);
    }
  }

  // 2. Web Browser Fallback
  const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(jsonContent);
  const downloadAnchor = document.createElement('a');
  downloadAnchor.setAttribute('href', dataStr);
  downloadAnchor.setAttribute('download', fileName);
  document.body.appendChild(downloadAnchor);
  downloadAnchor.click();
  downloadAnchor.remove();
  showToast('Đã xuất file sao lưu JSON thành công!');
}

function importJSON(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(e) {
    try {
      const imported = JSON.parse(e.target.result);
      if (imported.vehicles && Array.isArray(imported.vehicles)) {
        state = { ...state, ...imported };
        saveState();
        renderAll();
        closeModal('modal-settings');
        showToast('Đã khôi phục dữ liệu từ JSON thành công!');
      } else {
        alert('File JSON không đúng cấu trúc của Nhật Ký Xe!');
      }
    } catch (err) {
      alert('Lỗi đọc file JSON: ' + err.message);
    }
  };
  reader.readAsText(file);
}

function resetMockData() {
  if (confirm('Khôi phục lại toàn bộ dữ liệu mẫu ban đầu (sẽ ghi đè dữ liệu hiện tại)?')) {
    state = getInitialMockData();
    saveState();
    closeModal('modal-settings');
    renderAll();
    showToast('Đã khôi phục dữ liệu mẫu thành công!');
  }
}

function clearAllData() {
  if (confirm('CẢNH BÁO: Thao tác này sẽ xóa sạch toàn bộ xe và dữ liệu trong ứng dụng?')) {
    state.vehicles = [];
    state.logs = [];
    state.maintOdo = [];
    state.maintDate = [];
    state.activeVehicleId = null;
    state.selectedMonthOffset = 0;
    saveState();
    closeModal('modal-settings');
    renderAll();
    showToast('Đã xóa toàn bộ dữ liệu thành công! Garage đang trống.');
  }
}

// ==========================================
// EXCEL / CSV REPORT EXPORT (UTF-8 BOM)
// ==========================================
async function exportExcelReport() {
  const vehicle = getActiveVehicle();
  if (!vehicle) {
    alert('Chưa có phương tiện nào được chọn!');
    return;
  }

  const vLogs = state.logs
    .filter(l => l.vehicleId === vehicle.id)
    .sort((a, b) => new Date(b.date) - new Date(a.date));

  if (vLogs.length === 0) {
    alert('Xe này chưa có giao dịch nào để xuất báo cáo!');
    return;
  }

  // Header row with UTF-8 BOM (\uFEFF) for Vietnamese Excel support
  let csvContent = '\uFEFF';
  csvContent += 'STT,Ngày,Tên xe,Biển số xe,Loại chi phí,Số ODO (km),Chi phí (VNĐ),Số lít xăng,Đơn giá (VNĐ/L),Đầy bình,Ghi chú,Ảnh hóa đơn\n';

  vLogs.forEach((log, index) => {
    const isFuel = log.type === 'fuel';
    let catName = 'Chi phí khác';
    if (isFuel) {
      catName = 'Đổ xăng';
    } else {
      switch (log.category) {
        case 'repair': catName = 'Sửa chữa & Phụ tùng'; break;
        case 'wash': catName = 'Rửa xe'; break;
        case 'parking': catName = 'Gửi xe'; break;
        case 'toll': catName = 'Phí cầu đường ETC'; break;
        case 'paper': catName = 'Đăng kiểm & Bảo hiểm'; break;
        default: catName = 'Chi phí khác'; break;
      }
    }

    const row = [
      index + 1,
      `"${log.date}"`,
      `"${vehicle.name}"`,
      `"${vehicle.plate}"`,
      `"${catName}"`,
      log.odo || '',
      log.totalAmount || 0,
      log.liters || '',
      log.pricePerLiter || '',
      log.isFull ? 'Có' : 'Không',
      `"${(log.note || '').replace(/"/g, '""')}"`,
      log.photo ? 'Có đính kèm' : 'Không'
    ];
    csvContent += row.join(',') + '\n';
  });

  const nowStr = new Date().toISOString().split('T')[0];
  const cleanPlate = (vehicle.plate || 'Xe').replace(/[^a-zA-Z0-9]/g, '_');
  const fileName = `NhatKyXe_${cleanPlate}_${nowStr}.csv`;

  // 1. Android Capacitor Filesystem & Share Sheet
  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem) {
    try {
      const Filesystem = window.Capacitor.Plugins.Filesystem;
      const Share = window.Capacitor.Plugins.Share;
      const writeRes = await Filesystem.writeFile({
        path: fileName,
        data: csvContent,
        directory: 'CACHE',
        encoding: 'utf8'
      });

      if (Share && writeRes && writeRes.uri) {
        await Share.share({
          title: `Báo cáo chi phí ${vehicle.name}`,
          text: `Báo cáo chi phí xe ${vehicle.plate} xuất từ Nhật Ký Xe`,
          url: writeRes.uri,
          dialogTitle: 'Mở bằng Excel hoặc Lưu file báo cáo'
        });
        showToast('Đã mở bảng lưu/chia sẻ file Excel! 📊');
        return;
      }
    } catch (e) {
      console.warn('Capacitor exportExcelReport error:', e);
    }
  }

  // 2. Web Browser Fallback
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  showToast('Đã xuất báo cáo Excel (CSV) thành công! 📊');
}

// ==========================================
// NOTIFICATIONS SYSTEM (ANDROID APK & WEB)
// ==========================================
async function toggleNotifications() {
  // 1. Check if running inside Capacitor Android APK
  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) {
    const LocalNotifications = window.Capacitor.Plugins.LocalNotifications;
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display === 'granted') {
        showToast('Thông báo Android đã được bật sẵn! 🔔');
        state.notificationsEnabled = true;
        saveState();
        updateNotificationButton();
        checkAndTriggerReminders(true);
        return;
      }
      const req = await LocalNotifications.requestPermissions();
      if (req.display === 'granted') {
        showToast('Đã cấp quyền thông báo Android thành công! 🔔');
        state.notificationsEnabled = true;
        saveState();
        updateNotificationButton();
        checkAndTriggerReminders(true);
      } else {
        alert('Bạn chưa cấp quyền thông báo cho Nhật Ký Xe trong cài đặt Android.');
      }
    } catch (e) {
      console.warn('Capacitor LocalNotifications error:', e);
      fallbackNotificationToggle();
    }
    return;
  }

  // 2. Check if running in standard Browser with Web Notification API
  if ('Notification' in window) {
    if (Notification.permission === 'granted') {
      showToast('Thông báo nhắc nhở đã được kích hoạt! 🔔');
      state.notificationsEnabled = true;
      saveState();
      updateNotificationButton();
      checkAndTriggerReminders(true);
      return;
    }

    try {
      Notification.requestPermission().then(permission => {
        if (permission === 'granted') {
          showToast('Đã cấp quyền thông báo thành công! 🔔');
          state.notificationsEnabled = true;
          saveState();
          updateNotificationButton();
          checkAndTriggerReminders(true);
        } else {
          alert('Bạn chưa cấp quyền thông báo cho ứng dụng.');
        }
      });
    } catch (e) {
      fallbackNotificationToggle();
    }
    return;
  }

  // 3. Fallback: In-app Notification mode
  fallbackNotificationToggle();
}

function fallbackNotificationToggle() {
  state.notificationsEnabled = !state.notificationsEnabled;
  saveState();
  updateNotificationButton();
  if (state.notificationsEnabled) {
    showToast('Đã bật chế độ nhắc nhở trong ứng dụng! 🔔');
    checkAndTriggerReminders(true);
  } else {
    showToast('Đã tắt chế độ nhắc nhở.');
  }
}

async function updateNotificationButton() {
  const btn = document.getElementById('btn-toggle-notif');
  if (!btn) return;

  let isGranted = false;
  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) {
    try {
      const perm = await window.Capacitor.Plugins.LocalNotifications.checkPermissions();
      isGranted = (perm.display === 'granted');
    } catch (e) {}
  } else if ('Notification' in window) {
    isGranted = (Notification.permission === 'granted');
  } else {
    isGranted = !!state.notificationsEnabled;
  }

  if (isGranted || state.notificationsEnabled) {
    btn.innerText = 'Đã bật 🔔';
    btn.style.color = '#10b981';
    btn.style.borderColor = 'rgba(16, 185, 129, 0.4)';
  } else {
    btn.innerText = 'Bật thông báo';
    btn.style.color = '';
    btn.style.borderColor = '';
  }
}

async function checkAndTriggerReminders(forceTest = false) {
  const vehicle = getActiveVehicle();
  if (!vehicle) return;

  const alerts = [];

  // Check ODO tasks
  const maintOdo = state.maintOdo.filter(m => m.vehicleId === vehicle.id);
  maintOdo.forEach(m => {
    const elapsed = vehicle.currentOdo - m.lastOdo;
    const remaining = m.cycleKm - elapsed;
    if (remaining <= 0) {
      alerts.push(`🚨 Xe ${vehicle.plate}: Hạng mục "${m.name}" đã QUÁ HẠN (${Math.abs(remaining)} km)!`);
    } else if (remaining <= 300) {
      alerts.push(`🔧 Xe ${vehicle.plate}: "${m.name}" sắp đến hạn (còn ${formatNumber(remaining)} km).`);
    }
  });

  // Check Date tasks
  const maintDate = state.maintDate.filter(m => m.vehicleId === vehicle.id);
  const now = new Date();
  maintDate.forEach(m => {
    const target = new Date(m.dueDate);
    const diffDays = Math.ceil((target - now) / (1000 * 60 * 60 * 24));
    if (diffDays <= 0) {
      alerts.push(`🚨 Xe ${vehicle.plate}: "${m.name}" đã QUÁ HẠN ngày ${m.dueDate}!`);
    } else if (diffDays <= 15) {
      alerts.push(`📑 Xe ${vehicle.plate}: "${m.name}" còn ${diffDays} ngày nữa là hết hạn.`);
    }
  });

  // 1. If running in Capacitor Android APK
  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) {
    const LocalNotifications = window.Capacitor.Plugins.LocalNotifications;
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display === 'granted') {
        if (alerts.length > 0) {
          alerts.slice(0, 3).forEach((msg, idx) => {
            LocalNotifications.schedule({
              notifications: [{
                title: 'Nhật Ký Xe – Nhắc nhở 🚗',
                body: msg,
                id: Math.floor(Math.random() * 100000) + idx,
                schedule: { at: new Date(Date.now() + 500) }
              }]
            });
          });
        } else if (forceTest) {
          LocalNotifications.schedule({
            notifications: [{
              title: 'Nhật Ký Xe 🚗',
              body: `Hệ thống nhắc nhở xe ${vehicle.name} (${vehicle.plate}) đang hoạt động tốt. Chưa có mục nào quá hạn!`,
              id: Math.floor(Math.random() * 100000),
              schedule: { at: new Date(Date.now() + 500) }
            }]
          });
        }
        return;
      }
    } catch (e) {
      console.warn('Capacitor schedule error:', e);
    }
  }

  // 2. If running in standard Web Browser
  if ('Notification' in window && Notification.permission === 'granted') {
    if (alerts.length > 0) {
      alerts.slice(0, 2).forEach(msg => {
        try {
          new Notification('Nhật Ký Xe – Nhắc nhở 🚗', {
            body: msg,
            icon: 'icon-192.png'
          });
        } catch (err) {}
      });
    } else if (forceTest) {
      try {
        new Notification('Nhật Ký Xe – Thông báo 🚗', {
          body: `Hệ thống nhắc nhở xe ${vehicle.name} (${vehicle.plate}) đang hoạt động tốt. Chưa có mục nào quá hạn!`,
          icon: 'icon-192.png'
        });
      } catch (err) {}
    }
    return;
  }

  // 3. Fallback: In-app Toast message
  if (forceTest) {
    showToast(`Hệ thống nhắc nhở xe ${vehicle.name} đang hoạt động tốt!`);
  }
}

// Toggle Desktop Screen Width Mode
function toggleDesktopExpand() {
  const container = document.getElementById('app-container');
  if (container) {
    container.classList.toggle('expanded-mode');
    const isExpanded = container.classList.contains('expanded-mode');
    applyLayoutMode();
    showToast(isExpanded ? 'Đã mở rộng giao diện (Màn hình rộng)' : 'Đã thu gọn giao diện (Chuẩn Smartphone)');
    setTimeout(() => {
      if (state.currentTab === 'stats') renderStats();
    }, 300);
  }
}

// ==========================================
// BỐ CỤC MÀN HÌNH NGANG (ô tô / máy tính bảng / laptop)
// ==========================================
function applyLayoutMode() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const container = document.getElementById('app-container');
  const expanded = !!(container && container.classList.contains('expanded-mode'));
  // Tự bật khi màn hình nằm ngang, đủ rộng và không quá cao (màn hình xe, tablet ngang, laptop)
  const autoWide = w >= 700 && w > h && h <= 820;
  const wide = w >= 700 && (autoWide || expanded);
  const was = document.body.classList.contains('layout-wide');
  document.body.classList.toggle('layout-wide', wide);
  if (was !== wide && state.currentTab === 'stats' && typeof renderStats === 'function') {
    setTimeout(renderStats, 150);
  }
}

let layoutResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(layoutResizeTimer);
  layoutResizeTimer = setTimeout(applyLayoutMode, 120);
});
window.addEventListener('orientationchange', () => setTimeout(applyLayoutMode, 250));

// ==========================================
// 9. APP INITIALIZATION & SERVICE WORKER
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
  applyLayoutMode();
  loadState();
  renderAll();
  updateNotificationButton();
  checkAndTriggerReminders(false);

  // Register Service Worker for PWA
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then(
        reg => console.log('NhatKyXe ServiceWorker registered:', reg.scope),
        err => console.log('ServiceWorker registration failed:', err)
      );
    });
  }
});
