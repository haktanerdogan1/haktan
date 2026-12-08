/**
 * VELİEFENDİ & PADOK — Elit Yarış ve Derece Bülteni İstemcisi
 * Klasik Kulüp / Yarış Gazetesi Estetiği (Sıcak Fildişi, Yarış Yeşili, Bordo ve Kehribar)
 */

let STATE = {
  program: null,
  currentCityId: null,
  currentRaceIndex: 0,
  activeTab: 'race',
  sortMode: 'quant', // 'quant' | 'agf' | 'no'
  altiliSelections: {},
  altiliGroupIdx: 0,
  date: null,      // null = bugün; 'GG/AA/YYYY' = TJK'nın yayınladığı ileri tarihli bülten
  dates: [],
  extras: {},      // at_id -> safkan karnesi (hafif): 1-5 yüzdeleri, sınıf karnesi, HP seyri
  idman: {},       // kosu_kodu -> koşunun idman (galop/sprint/kenter) tablosu
  pending: {},     // devam eden istekler (aynı veri iki kez istenmesin)
  weights: null // null = sunucu varsayılanı; sunucu tek doğruluk kaynağıdır
};

const WEIGHT_KEYS = ['speed', 'form', 'class', 'jockey', 'weight'];
const WEIGHT_INPUTS = { speed: 'wSpeed', form: 'wForm', class: 'wClass', jockey: 'wJockey', weight: 'wWeight' };
const FALLBACK_DEFAULT_WEIGHTS = { speed: 25, form: 24, class: 18, jockey: 14, weight: 19 };

try {
  const saved = JSON.parse(localStorage.getItem('padok_weights') || 'null');
  if (saved && WEIGHT_KEYS.every(k => typeof saved[k] === 'number')) STATE.weights = saved;
} catch (e) { /* tarayıcı depolaması kapalı olabilir */ }

let LOADING_MARKUP = null;

// TJK'dan gelen tüm metinler şablonlara HTML olarak girer. Veriyi yüklendiği anda
// tek noktada kaçışlıyoruz; böylece hiçbir şablonda unutulma riski kalmaz.
const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(str) {
  return String(str).replace(/[&<>"']/g, ch => HTML_ESC[ch]);
}
function deepEscape(value) {
  if (typeof value === 'string') return esc(value);
  if (Array.isArray(value)) return value.map(deepEscape);
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach(k => { out[esc(k)] = deepEscape(value[k]); });
    return out;
  }
  return value;
}
let HORSE_MODAL_TOKEN = 0;

document.addEventListener('DOMContentLoaded', () => {
  LOADING_MARKUP = document.getElementById('loadingOverlay').innerHTML;
  // Alttan açılan pencereler: karartılmış alana dokununca kapanır
  ['dateTabs', 'cityTabs', 'raceTabs'].forEach(id => enableHorizontalScroll(document.getElementById(id)));
  ['horseModal', 'weightsModal', 'jockeyModal'].forEach(id => {
    const el = document.getElementById(id);
    el.addEventListener('click', e => { if (e.target === el) el.classList.add('hidden'); });
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeJockeyModal(); closeHorseModal(); closeWeightsModal(); }
  });
  loadProgram();

  // PWA: servis çalışanı yalnızca güvenli bağlamda (localhost veya HTTPS) çalışır
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* PWA desteklenmiyor */ });
  }
});

async function loadProgram(cityId = null, forceRefresh = false, opts = {}) {
  const loadingEl = document.getElementById('loadingOverlay');
  const mainEl = document.getElementById('mainContent');
  const silent = !!opts.silent;   // otomatik yenileme: yükleniyor ekranı yok, hata sessiz
  if (!silent) {
    if (LOADING_MARKUP !== null) loadingEl.innerHTML = LOADING_MARKUP;
    loadingEl.classList.remove('hidden');
    mainEl.classList.add('hidden');
  }
  const scrollY = window.scrollY;

  try {
    let url = `/api/program?refresh=${forceRefresh ? '1' : '0'}`;
    if (STATE.date) url += `&date=${encodeURIComponent(STATE.date)}`;
    if (cityId) url += `&city_id=${encodeURIComponent(cityId)}`;
    if (STATE.weights) url += `&w=${WEIGHT_KEYS.map(k => STATE.weights[k]).join(',')}`;

    const requestProgram = async (target, timeoutMs) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(target, { signal: controller.signal });
        const body = await response.text();
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return { json: async () => JSON.parse(body) };
      } finally { clearTimeout(timer); }
    };
    let res;
    try {
      res = await requestProgram(url, 12000);
    } catch (error) {
      // Aynı tarih ve hipodrom: HTML/istatistik sayfalarını beklemeden CSV oku.
      res = await requestProgram(url + '&csv_only=1', 25000);
    }
    let json;
    try {
      json = await res.json();
    } catch (e) {
      throw new Error(`Sunucu yanıtı okunamadı (HTTP ${res.status})`);
    }
    if (!json.ok) throw new Error(json.error || 'Bülten verisi alınamadı');

    const sameCity = String(STATE.currentCityId) === String(json.data.city_id);
    STATE.program = deepEscape(json.data);
    STATE.currentCityId = json.data.city_id;
    if (!(opts.keepRace && sameCity) || STATE.currentRaceIndex >= json.data.races.length) {
      STATE.currentRaceIndex = 0;
    }
    if (!(opts.keepRace && sameCity) || STATE.altiliGroupIdx >= (json.data.altili_groups || []).length) {
      STATE.altiliGroupIdx = 0;
    }
    syncWeightSliders(json.data.weights);

    renderHeaderAndTabs();
    loadDates();
    if (STATE.activeTab === 'surprise') loadSurprise(false);
    if (STATE.activeTab === 'sim') { if (!(opts.keepRace && sameCity)) STATE.simRaceIdx = 0; renderSim(); }
    renderCurrentRace();
    renderValueRadar();
    generateAltiliTicket();
    populateXraySelectors();

    loadingEl.classList.add('hidden');
    mainEl.classList.remove('hidden');
    if (silent) window.scrollTo(0, scrollY);
  } catch (err) {
    if (silent) return;
    loadingEl.innerHTML = `
      <div class="p-6 rounded-xl bg-white border border-[#7A1C1C]/40 text-center max-w-xs shadow-md">
        <div class="text-2xl mb-2">⚠️</div>
        <h3 class="serif-title text-base font-bold text-[#7A1C1C] mb-1">Bülten Bağlantı Hatası</h3>
        <p class="text-xs text-[#57534E] mb-4">${esc(err.message)}</p>
        <button onclick="loadProgram(STATE.currentCityId, true, { keepRace: true })" class="px-4 py-2 rounded-lg bg-[#0F291E] text-[#F9F6F0] text-xs font-bold">Tekrar Dene</button>
      </div>
    `;
  }
}

// Bilgisayarda yatay şeritler: fare tekerleği yatay kaydırır, tutup sürükleyerek kaydırılır
function enableHorizontalScroll(el) {
  if (!el) return;
  el.addEventListener('wheel', e => {
    if (el.scrollWidth <= el.clientWidth) return;              // taşma yoksa sayfa normal kaysın
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;       // dokunmatik yüzey zaten yatay kaydırıyor
    const before = el.scrollLeft;
    el.scrollLeft += e.deltaY;
    if (el.scrollLeft !== before) e.preventDefault();          // şerit kaydıysa sayfa kaymasın
  }, { passive: false });
  let down = false, startX = 0, startLeft = 0, moved = false;
  el.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    down = true; moved = false; startX = e.pageX; startLeft = el.scrollLeft;
  });
  window.addEventListener('mousemove', e => {
    if (!down) return;
    const dx = e.pageX - startX;
    if (Math.abs(dx) > 5) { moved = true; el.classList.add('dragging'); }
    if (moved) el.scrollLeft = startLeft - dx;
  });
  window.addEventListener('mouseup', () => {
    if (!down) return;
    down = false;
    el.classList.remove('dragging');
  });
  // Sürükleme bittiğinde altta kalan düğmeye tıklanmış sayılmasın
  el.addEventListener('click', e => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
}

// Seçili hipodrom/koşu/gün şeritte görünür alana gelsin
function scrollActiveIntoView(id) {
  const el = document.getElementById(id);
  const active = el && el.querySelector('[data-active="1"]');
  if (active) {
    const left = active.offsetLeft - (el.clientWidth - active.offsetWidth) / 2;
    el.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
  }
}

function refreshProgram(force) {
  if (force) {
    // ↻: sunucu önbelleği temizlenir; tarayıcıdaki karne/idman kopyaları da tazelensin
    STATE.extras = {};
    STATE.idman = {};
    STATE.dates = [];  // gece yarısından sonra "Bugün" yeni güne geçsin
  }
  loadProgram(STATE.currentCityId, force, { keepRace: true });
}

// ---------------- GÜN SEÇİCİ ----------------
function loadDates() {
  if (STATE.dates.length) return renderDateTabs();
  fetchJSON('/api/dates').then(days => { STATE.dates = days; renderDateTabs(); }).catch(() => {});
}

function renderDateTabs() {
  const el = document.getElementById('dateTabs');
  if (!el || !STATE.dates.length) return;
  const current = STATE.date || (STATE.dates[0] && STATE.dates[0].date);
  el.innerHTML = STATE.dates.map(d => {
    const label = d.offset === 0 ? 'Bugün' : d.offset === 1 ? 'Yarın' : d.weekday;
    const active = d.date === current;
    const dom = d.domestic.length ? d.domestic.join(', ') : 'Yalnız yabancı';
    return `
      <button onclick="selectDate('${d.date}')" title="${dom}" data-active="${active ? 1 : 0}"
        class="px-2.5 py-1 rounded-md whitespace-nowrap flex items-center gap-1.5 text-[11px] font-bold ${
          active ? 'bg-[#F6F3EC] text-[#0F291E]' : 'bg-[#091912]/60 text-[#B7C9BE] border border-white/10'
        }">
        <span>${label}</span><span class="mono text-[10px] opacity-80">${d.date.slice(0, 5)}</span>
        <span class="text-[9px] opacity-70">${d.cities} hip.</span>
      </button>`;
  }).join('');
  scrollActiveIntoView('dateTabs');
}

function selectDate(date) {
  const first = STATE.dates[0] && STATE.dates[0].date;
  STATE.date = date === first ? null : date;
  STATE.altiliGroupIdx = 0;
  renderDateTabs();
  // Aynı hipodrom o gün de varsa onu aç, yoksa ilk hipodrom
  loadProgram(STATE.currentCityId, false);
}

// ---------------- GÜNCELLİK: bugünün bülteni 2 dk'da bir sessizce yenilenir ----------------
const AUTO_REFRESH_MS = 120000;
function todayStr() {
  const d = new Date(Date.now() + (3 * 60 + new Date().getTimezoneOffset()) * 60000);  // Türkiye saati
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}
function updateFreshness() {
  const el = document.getElementById('freshness');
  const p = STATE.program;
  if (!el || !p || !p.fetched_ts) return;
  const min = Math.max(0, Math.floor((Date.now() / 1000 - p.fetched_ts) / 60));
  el.textContent = `Güncellendi ${(p.fetched_at || '').slice(0, 5)} • ${min ? min + ' dk önce' : 'az önce'}${p.stale ? ' (TJK şu an yanıt vermiyor)' : ''}${p.degraded ? ' • ⚠️ Yedek mod: TJK sayfaları şu an kapalı, bülten CSV\'den (forma, karne, idman gelmiyor; TJK açılınca kendiliğinden düzelir)' : ''}`;
}
function autoRefreshDue() {
  const p = STATE.program;
  if (!p || document.visibilityState !== 'visible' || p.date !== todayStr()) return false;
  const modalOpen = !document.getElementById('horseModal').classList.contains('hidden')
    || !document.getElementById('jockeyModal').classList.contains('hidden');
  // Yedek moddaysa (TJK kapalı) her dakika dene: açılınca tam bülten hemen gelsin
  const every = p.degraded || p.stale ? 60 : AUTO_REFRESH_MS / 1000;
  return !modalOpen && Date.now() / 1000 - (p.fetched_ts || 0) > every - 5;
}
function autoRefresh() {
  if (autoRefreshDue()) loadProgram(STATE.currentCityId, false, { keepRace: true, silent: true });
  updateFreshness();
}
setInterval(autoRefresh, 30000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') autoRefresh(); });

function renderHeaderAndTabs() {
  const p = STATE.program;
  document.getElementById('headerMeta').innerHTML = `${p.city_name} ${p.meeting_day} • ${p.date} • <span id="freshness">Güncellendi ${(p.fetched_at || '').slice(0, 5)}</span>`;
  updateFreshness();

  // City Pills
  const cityContainer = document.getElementById('cityTabs');
  cityContainer.innerHTML = p.available_cities.map(c => {
    const active = String(c.id) === String(p.city_id);
    return `
      <button onclick="loadProgram('${c.id}', false)" data-active="${active ? 1 : 0}"
        class="px-3 py-1 rounded-md text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 ${
          active
            ? 'bg-[#D4AF37] text-[#0F291E] shadow-xs'
            : 'bg-[#1B4332]/80 text-[#E7DFC6] hover:bg-[#23533F] border border-white/10'
        }">
        <span>${c.name}</span>
      </button>
    `;
  }).join('');
  scrollActiveIntoView('cityTabs');

  renderRacePills();
}

function renderRacePills() {
  const p = STATE.program;
  const raceContainer = document.getElementById('raceTabs');
  raceContainer.innerHTML = p.races.map((r, idx) => {
    const active = idx === STATE.currentRaceIndex;
    const isAltiliStart = !!r.is_altili_start;
    return `
      <button onclick="selectRace(${idx})" data-active="${active ? 1 : 0}"
        class="px-2.5 py-1 rounded-md text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1 ${
          active
            ? 'bg-[#F6F3EC] text-[#0F291E] shadow-xs'
            : 'bg-[#091912]/60 text-[#B7C9BE] hover:text-white border border-white/10'
        }">
        <span>${r.race_no}. Koşu</span>
        <span class="text-[10px] opacity-80 mono">${r.time}</span>
        ${isAltiliStart ? '<span class="ml-0.5 px-1 py-0.2 bg-[#7A1C1C] text-white rounded text-[9px]">6\'LI</span>' : ''}
      </button>
    `;
  }).join('');
  scrollActiveIntoView('raceTabs');
}

function selectRace(idx) {
  STATE.currentRaceIndex = idx;
  renderRacePills();
  renderCurrentRace();
  populateXraySelectors();
}

function switchTab(tabName) {
  STATE.activeTab = tabName;
  const tabs = ['race', 'pace', 'value', 'surprise', 'altili', 'xray', 'sim'];
  tabs.forEach(t => {
    const viewEl = document.getElementById(`view-${t}`);
    const navEl = document.getElementById(`nav-${t}`);
    if (t === tabName) {
      viewEl.classList.remove('hidden');
      navEl.className = 'relative flex flex-col items-center py-1 px-1.5 rounded-lg text-[#0F291E] bg-[#0F291E]/10 font-bold';
    } else {
      viewEl.classList.add('hidden');
      navEl.className = 'relative flex flex-col items-center py-1 px-1.5 rounded-lg text-[#57534E] hover:text-[#0F291E]';
    }
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (tabName === 'surprise') loadSurprise(false);
  if (tabName === 'sim') { STATE.simRaceIdx = STATE.currentRaceIndex || 0; renderSim(); }
  if (tabName === 'altili') { showDayiPopup(); loadSurprise(false); loadDayiMaiden(); renderDayi(); }
}

// ---------------- SÜRPRİZ TERCİHLERİ ----------------
const SURPRISE = { key: null, data: null, stats: null, loading: false };

function loadSurprise(force) {
  const p = STATE.program;
  if (!p) return;
  const key = `${p.date}|${p.city_id}`;
  const listEl = document.getElementById('surpriseList');
  if (!force && SURPRISE.key === key && SURPRISE.data) { renderSurprise(); return; }
  SURPRISE.key = key;
  SURPRISE.data = null;
  listEl.innerHTML = `<div class="club-card rounded-xl p-5 text-center text-xs text-[#57534E]">⏳ ${p.city_name} programındaki ihmal edilmiş atların geçmişi TJK'dan inceleniyor (ilk açılışta 20–40 sn sürebilir)...</div>`;
  if (!SURPRISE.stats) {
    fetch('/data/surprise_stats.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null)
      .then(st => { SURPRISE.stats = st ? deepEscape(st) : {}; renderSurpriseKarne(); }).catch(() => { SURPRISE.stats = {}; renderSurpriseKarne(); });
  } else {
    renderSurpriseKarne();
  }
  fetchJSON(`/api/surprise?date=${encodeURIComponent(p.date)}&city_id=${encodeURIComponent(p.city_id)}`)
    .then(d => { if (SURPRISE.key === key) { SURPRISE.data = d; renderSurprise(); } })
    .catch(err => {
      if (SURPRISE.key === key) listEl.innerHTML = `<div class="club-card rounded-xl p-4 text-xs text-[#7A1C1C]">⚠️ Sürpriz listesi alınamadı: ${esc(err.message)} <button onclick="loadSurprise(true)" class="underline font-bold">Tekrar dene</button></div>`;
    });
}

function signalChip(key, d) {
  const w = (d.weights || {})[key] || 0;
  const label = (d.labels || {})[key] || key;
  const pos = w > 0;
  const cls = pos ? 'bg-[#0F291E]/10 text-[#0F291E] border-[#0F291E]/25' : (w < 0 ? 'bg-[#7A1C1C]/10 text-[#7A1C1C] border-[#7A1C1C]/30' : 'bg-[#EFECE4] text-[#57534E] border-[#D8D2C5]');
  return `<span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${cls}" title="Ağırlık ${w > 0 ? '+' : ''}${w}">${pos ? '✓' : (w < 0 ? '✗' : '•')} ${label}</span>`;
}

function renderSurprise() {
  renderDayi();
  const d = SURPRISE.data;
  const listEl = document.getElementById('surpriseList');
  if (!d) return;
  const strong = d.candidates.filter(c => c.score >= d.threshold);
  const watch = d.candidates.filter(c => c.score < d.threshold && c.score > 0);
  const card = c => {
    const raceIdx = STATE.program.races.findIndex(r => r.race_no === c.race_no);
    const tone = c.score >= d.threshold ? 'club-card-cazip' : 'club-card';
    return `
      <div onclick="selectRace(${raceIdx}); switchTab('race'); openHorseModal(${c.no});" class="${tone} rounded-xl p-3.5 cursor-pointer transition hover:translate-y-[-1px]">
        <div class="flex items-center justify-between text-[10px] text-[#8C5A3C] font-bold mb-1">
          <span class="truncate">${c.race_label}</span><span class="mono whitespace-nowrap">${c.time}</span>
        </div>
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            ${c.forma_url ? `<img src="${c.forma_url}" class="w-9 h-9 rounded bg-white border border-[#D8D2C5] object-contain" onerror="this.style.display='none'" />` : ''}
            <div class="min-w-0">
              <h3 class="serif-title text-base font-bold text-[#18181B] truncate">#${c.no} ${c.name}</h3>
              <p class="text-[11px] text-[#57534E] truncate">${c.jockey} • ${c.weight}kg</p>
            </div>
          </div>
          <div class="text-right flex-shrink-0">
            <div class="inline-flex items-center gap-1 px-2 py-0.5 rounded ${c.score >= d.threshold ? 'bg-[#7A1C1C] text-white' : 'bg-[#EFECE4] text-[#18181B]'}">
              <span class="text-[9px] font-bold uppercase">Sürpriz</span><span class="text-sm font-extrabold mono">${c.score}</span>
            </div>
            <div class="text-[11px] mono font-bold text-[#0F291E] mt-0.5">Şans %${c.win_prob} • Eder ${c.fair_ganyan}</div>
            <div class="text-[10px] mono text-[#57534E]">${c.has_agf ? `AGF %${c.agf_pct} (${c.agf_rank}.)` : `Model sırası ${c.model_rank}.`}</div>
          </div>
        </div>
        <div class="flex flex-wrap gap-1 mt-2">${c.signals.length ? c.signals.map(k => signalChip(k, d)).join('') : '<span class="text-[10px] text-[#78716C]">İşaret yok</span>'}</div>
      </div>`;
  };
  const ev = d.value || [];
  const valueCard = v => {
    const raceIdx = STATE.program.races.findIndex(r => r.race_no === v.race_no);
    return `
      <div onclick="selectRace(${raceIdx}); switchTab('race'); openHorseModal(${v.no});" class="club-card-featured rounded-xl p-3.5 cursor-pointer">
        <div class="flex items-center justify-between text-[10px] text-[#8C5A3C] font-bold mb-1"><span class="truncate">${v.race_label}</span><span class="mono">${v.time}</span></div>
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            ${v.forma_url ? `<img src="${v.forma_url}" class="w-9 h-9 rounded bg-white border border-[#D8D2C5] object-contain" onerror="this.style.display='none'" />` : ''}
            <div class="min-w-0"><h3 class="serif-title text-base font-bold text-[#18181B] truncate">#${v.no} ${v.name}</h3>
            <p class="text-[11px] text-[#57534E] truncate">${v.jockey} • ${v.weight}kg • AGF %${v.agf_pct} (${v.agf_rank}.)</p></div>
          </div>
          <div class="text-right flex-shrink-0">
            <div class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0F291E] text-[#F9F6F0]"><span class="text-[9px] text-[#D4AF37] font-bold">DEĞER</span><span class="text-sm font-extrabold mono">${v.ev}×</span></div>
            <div class="text-[11px] mono font-bold text-[#0F291E] mt-0.5">Ganyan ${v.ganyan_live} • Eder ${v.fair_market_ganyan}</div>
            <div class="text-[10px] mono text-[#57534E]">Piyasa şansı %${v.market_prob}</div>
          </div>
        </div>
      </div>`;
  };
  const valueSection = `
    <div class="club-card rounded-xl p-3.5 border-l-4 border-l-[#0F291E]">
      <div class="serif-title text-sm font-bold text-[#0F291E] uppercase">💰 Değerli Ganyan</div>
      <p class="text-[11px] text-[#57534E] mt-0.5">Altılı oyuncularının (AGF) verdiği şansa göre ganyanı olması gerekenden belirgin yüksek atlar: <strong>şans × ganyan ≥ ${d.ev_threshold}</strong>. Geçmiş 60 günde hem öğrenme hem test döneminde artıda kalan tek kural buydu (örneklem küçük; garanti değildir).</p>
    </div>
    ${!d.ganyan_available ? `<div class="club-card rounded-xl p-3 text-[11px] text-[#57534E]">Ganyan oranları henüz açılmadı. TJK'da bahis açıldığında (yarış günü) bu liste canlı oranlarla oluşur; ↻ Yenile ile güncelleyin.</div>`
      : (ev.length ? ev.map(valueCard).join('') : `<div class="club-card rounded-xl p-3 text-[11px] text-[#57534E]">Şu anki ganyan oranlarında eşiği geçen at yok. Oranlar yarışa kadar değişir; ↻ Yenile ile tekrar bakın.</div>`)}
  `;
  listEl.innerHTML = `
    ${valueSection}
    <div class="serif-title text-sm font-bold text-[#57534E] uppercase px-1 pt-2">🎯 İşaretli İhmal Edilen Atlar</div>
    <div class="text-[11px] text-[#57534E] px-1">Bilgi amaçlı: aşağıdaki işaretlerin hiçbiri geçmiş veride halkın tahminini (AGF) tek başına geçemedi.</div>
    <div class="text-[11px] text-[#44403C] px-1 font-semibold">${d.city_name} • ${d.date} — eşik ${d.threshold} puan: <strong class="text-[#7A1C1C]">${strong.length} aday</strong>, ${watch.length} izlemeye değer</div>
    ${strong.length ? strong.map(card).join('') : `<div class="club-card rounded-xl p-4 text-xs text-[#57534E]">Bu programda eşiği geçen sürpriz adayı yok.</div>`}
    ${watch.length ? `<div class="serif-title text-sm font-bold text-[#57534E] uppercase px-1 pt-1">İzlemeye Değer</div>${watch.slice(0, 12).map(card).join('')}` : ''}
  `;
}

function renderSurpriseKarne() {
  const el = document.getElementById('surpriseKarne');
  const st = SURPRISE.stats;
  if (!el) return;
  if (!st || !st.signals) {
    el.innerHTML = `<h3 class="serif-title text-base font-bold text-[#0F291E] uppercase mb-1">📊 İşaretlerin Geçmiş Karnesi</h3><div class="text-xs text-[#57534E]">Geçmiş sonuç analizi henüz yüklenmedi.</div>`;
    return;
  }
  const b = st.baseline;
  const rows = Object.entries(st.signals).sort((a, c) => (c[1].all.roi_pct ?? -999) - (a[1].all.roi_pct ?? -999));
  const roi = v => v == null ? '-' : `<span class="${v >= 0 ? 'text-[#0F291E] font-extrabold' : 'text-[#7A1C1C] font-bold'}">${v > 0 ? '+' : ''}${v}%</span>`;
  el.innerHTML = `
    <h3 class="serif-title text-base font-bold text-[#0F291E] uppercase">📊 Geçmiş Karne (${st.period.days} gün)</h3>
    ${st.market ? `
      <div class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2] my-2 text-[11px] text-[#18181B] space-y-1">
        <div class="text-[9px] font-extrabold text-[#8C5A3C] uppercase">Ne öğrendik</div>
        <div>• <strong>Halkın tahmini (AGF) en isabetli tahmin.</strong> Model + AGF birleşiminde modelin ağırlığı ${st.market.model_weight} çıktı; model, AGF'nin bilmediğini söylemiyor.</div>
        <div>• Model favorilerde aşırı iddialıydı; yüzdeleri artık geçmiş veriden öğrenilen ${st.market.model_temperature} üssüyle yumuşatılıyor.</div>
        <div>• "Değerli Ganyan" kuralı (şans × ganyan ≥ ${st.market.ev_threshold}):
          ${st.market.ev_rule.filter(e => e.threshold === st.market.ev_threshold).map(e => `öğrenme ${e.train.n} at / ${e.train.wins} kazanan / getiri ${roi(e.train.roi_pct)}, test ${e.test.n} at / ${e.test.wins} kazanan / getiri ${roi(e.test.roi_pct)}`).join('')}.</div>
      </div>
      <table class="w-full text-[11px] mono mb-2">
        <thead><tr class="text-[9px] text-[#57534E] uppercase font-sans"><th class="text-left">Şans×Ganyan</th><th class="text-right">Öğrenme at/kaz/getiri</th><th class="text-right">Test at/kaz/getiri</th></tr></thead>
        <tbody>${st.market.ev_rule.map(e => `<tr${e.threshold === st.market.ev_threshold ? ' class="bg-[#0F291E]/10"' : ''}><td class="py-0.5">≥ ${e.threshold}${e.threshold === st.market.ev_threshold ? ' ◀' : ''}</td>
          <td class="py-0.5 text-right">${e.train.n} / ${e.train.wins} / ${roi(e.train.roi_pct)}</td><td class="py-0.5 text-right">${e.test.n} / ${e.test.wins} / ${roi(e.test.roi_pct)}</td></tr>`).join('')}</tbody>
      </table>
      <div class="text-[9px] font-extrabold text-[#8C5A3C] uppercase mt-2">İşaretler (yalnız ihmal edilen atlar)</div>` : ''}
    <p class="text-[11px] text-[#57534E] mb-2">${st.period.from} – ${st.period.to} arası ${st.counts.races} yerli koşu, ${st.counts.runners} koşucu. Yalnız ihmal edilmiş atlar (AGF 4.+). Getiri: her ata 1 TL ganyan oynansaydı net kazanç/kayıp (kapanış ganyanıyla). Ağırlıklar ${st.period.test_from} öncesinden öğrenildi; "Test" sütunu sonrasını gösterir.</p>
    <div class="grid grid-cols-3 gap-2 mb-3 text-center">
      <div class="bg-[#FAF8F3] rounded-lg p-2 border border-[#E2DDD2]"><div class="text-[9px] text-[#57534E] font-bold">İHMAL EDİLENLER</div><div class="text-xs mono font-extrabold">${b.overlooked.n} at</div></div>
      <div class="bg-[#FAF8F3] rounded-lg p-2 border border-[#E2DDD2]"><div class="text-[9px] text-[#57534E] font-bold">KAZANMA</div><div class="text-xs mono font-extrabold">%${b.overlooked.win_pct}</div></div>
      <div class="bg-[#FAF8F3] rounded-lg p-2 border border-[#E2DDD2]"><div class="text-[9px] text-[#57534E] font-bold">HEPSİNE OYNANSA</div><div class="text-xs mono">${roi(b.overlooked.roi_pct)}</div></div>
    </div>
    <div class="overflow-x-auto -mx-1">
      <table class="w-full text-[11px] whitespace-nowrap mono">
        <thead><tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase font-sans">
          <th class="pb-1 px-1 text-left">İşaret</th><th class="pb-1 px-1 text-right">At</th><th class="pb-1 px-1 text-right">Kazanma</th>
          <th class="pb-1 px-1 text-right">Ort. Gny</th><th class="pb-1 px-1 text-right">Getiri</th><th class="pb-1 px-1 text-right">Test</th><th class="pb-1 px-1 text-right">Ağırlık</th>
        </tr></thead>
        <tbody class="divide-y divide-[#E8E3D8]">
          ${rows.map(([k, s]) => `<tr>
            <td class="py-1 px-1 font-sans font-bold text-[#18181B]">${s.label}</td>
            <td class="py-1 px-1 text-right">${s.all.n}</td>
            <td class="py-1 px-1 text-right">%${s.all.win_pct}</td>
            <td class="py-1 px-1 text-right">${s.all.avg_win_ganyan ?? '-'}</td>
            <td class="py-1 px-1 text-right">${roi(s.all.roi_pct)}</td>
            <td class="py-1 px-1 text-right">${roi(s.test.roi_pct)} <span class="text-[9px] text-[#78716C]">(${s.test.n})</span></td>
            <td class="py-1 px-1 text-right font-bold">${(st.weights || {})[k] ?? '-'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    ${(st.thresholds || []).length ? `
      <div class="mt-3 text-[9px] font-extrabold text-[#8C5A3C] uppercase">Sürpriz puanı eşiğine göre (Eğitim → Test)</div>
      <table class="w-full text-[11px] mono mt-1">
        <thead><tr class="text-[9px] text-[#57534E] uppercase font-sans"><th class="text-left">Eşik</th><th class="text-right">Eğitim at/kazanma/getiri</th><th class="text-right">Test at/kazanma/getiri</th></tr></thead>
        <tbody>${st.thresholds.map(t => `<tr${t.threshold === st.recommended_threshold ? ' class="bg-[#0F291E]/10"' : ''}>
          <td class="py-0.5">≥ ${t.threshold}${t.threshold === st.recommended_threshold ? ' ◀' : ''}</td>
          <td class="py-0.5 text-right">${t.train.n} / %${t.train.win_pct} / ${roi(t.train.roi_pct)}</td>
          <td class="py-0.5 text-right">${t.test.n} / %${t.test.win_pct} / ${roi(t.test.roi_pct)}</td></tr>`).join('')}</tbody>
      </table>` : ''}
    ${(st.big_winners || []).length ? `
      <div class="mt-3 text-[9px] font-extrabold text-[#8C5A3C] uppercase">Dönemin en yüksek ganyanlı kazananları</div>
      <div class="space-y-1 mt-1">${st.big_winners.slice(0, 10).map(w => `
        <div class="text-[11px] flex items-start justify-between gap-2 border-t border-[#E8E3D8] pt-1">
          <span><strong>${w.name}</strong> <span class="text-[#57534E]">${w.date.slice(0, 5)} ${w.city} ${w.race_no}. koşu • AGF ${w.agf_rank}.</span><br>
          <span class="text-[10px] text-[#57534E]">${w.signals.map(k => (st.labels || {})[k] || k).join(' • ') || 'işaret yok'}</span></span>
          <span class="mono font-extrabold text-[#7A1C1C] whitespace-nowrap">${w.ganyan} gny</span>
        </div>`).join('')}</div>` : ''}
    <p class="text-[10px] text-[#78716C] mt-3">Geçmiş getiri geleceği garanti etmez; kısa dönemde şans baskındır. Uygulama karar destek aracıdır.</p>
  `;
}

function setSortMode(mode) {
  STATE.sortMode = mode;
  ['quant', 'agf', 'no', 'idman'].forEach(m => {
    const btn = document.getElementById(`sort-${m}`);
    if (m === mode) {
      btn.className = 'px-2.5 py-1 rounded-md bg-[#0F291E] text-[#F9F6F0] font-bold text-[11px]';
    } else {
      btn.className = 'px-2.5 py-1 rounded-md bg-[#E8E3D8] text-[#44403C] font-semibold text-[11px]';
    }
  });
  renderCurrentRace();
}

function surfaceBadge(surface) {
  if (surface.includes('Çim')) {
    return '<span class="px-2 py-0.5 rounded bg-[#1B4332] text-[#F9F6F0] text-[10px] font-bold tracking-wide">ÇİM PİST</span>';
  }
  if (surface.includes('Sentetik')) {
    return '<span class="px-2 py-0.5 rounded bg-[#3F3F46] text-[#F9F6F0] text-[10px] font-bold tracking-wide">SENTETİK PİST</span>';
  }
  return '<span class="px-2 py-0.5 rounded bg-[#8C5A3C] text-[#F9F6F0] text-[10px] font-bold tracking-wide">KUM PİST</span>';
}

function roleBadgeHTML(badge) {
  const map = {
    banko: { cls: 'bg-[#0F291E] text-[#E6C762] border border-[#A67C37]', text: 'BAŞ FAVORİ / TEK' },
    favori: { cls: 'bg-[#1B4332]/15 text-[#0F291E] border border-[#1B4332]/30 font-bold', text: 'ÖN PLANDA' },
    value: { cls: 'bg-[#7A1C1C] text-white font-bold', text: 'CAZİP SÜRPRİZ' },
    plase: { cls: 'bg-[#EFECE4] text-[#44403C] border border-[#D6D0C2] font-semibold', text: 'CİDDİ RAKİP' },
    bomba: { cls: 'bg-[#F7F1E3] text-[#8C5A3C] border border-[#D4AF37]/40 font-semibold', text: 'GENİŞ KUPON' },
    out: { cls: 'bg-[#F5F5F4] text-[#78716C]', text: 'GERİ PLANDA' }
  };
  const item = map[badge.type] || map.out;
  return `<span class="px-2 py-0.5 rounded text-[10px] tracking-wide font-bold ${item.cls}">${item.text}</span>`;
}

function cleanXaiNote(note) {
  return (note || '')
    .replace('VALUE BET: Model kazanma ihtimalini', 'CAZİP ORAN: Bülten hesabımız kazanma ihtimalini')
    .replace('AI Model:', 'Bülten:');
}

function renderCurrentRace() {
  const race = STATE.program.races[STATE.currentRaceIndex];
  if (!race) return;

  const firstPrize = race.prizes && race.prizes.length ? race.prizes[0].replace('1.)', '') : '';
  document.getElementById('raceHeaderCard').innerHTML = `
    <div class="flex items-start justify-between gap-2 pb-2.5 border-b border-[#E2DDD2]">
      <div>
        <div class="flex items-center gap-2 flex-wrap">
          <h2 class="serif-title text-xl font-bold text-[#0F291E]">${race.race_no}. KOŞU • SAAT ${race.time}</h2>
          ${surfaceBadge(race.surface)}
          <span class="px-2 py-0.5 rounded bg-[#EFECE4] text-[#18181B] border border-[#D8D2C5] text-[11px] font-bold mono">${race.distance_m}m</span>
        </div>
        ${race.cup_name ? `<div class="serif-title text-sm font-bold text-[#7A1C1C] mt-0.5">🏆 ${race.cup_name}</div>` : ''}
        <p class="text-xs text-[#57534E] font-medium mt-0.5">${race.condition} • ${race.age_group}</p>
      </div>
      <div class="text-right">
        <div class="text-[10px] text-[#57534E] uppercase font-bold">Birincilik İkramiyesi</div>
        <div class="text-xs font-extrabold text-[#0F291E] mono">${firstPrize || '-'}</div>
        ${race.record_time ? `<div class="text-[10px] text-[#57534E] mono mt-0.5">Pist Rekoru: ${race.record_time}</div>` : ''}
      </div>
    </div>

    <div class="mt-2 flex items-center justify-between text-[11px]">
      <div class="flex items-center gap-1.5 text-[#44403C]">
        <span>⏱️ <strong>Koşu Gidişatı:</strong></span>
        <span class="text-[#7A1C1C] font-bold">${race.pace_scenario.type}</span>
      </div>
      <button onclick="switchTab('pace')" class="text-[#0F291E] font-bold underline">Gidişat Şeması →</button>
    </div>
    ${race.ekuri_info ? `<div class="mt-2 text-[11px] text-[#0F291E] bg-[#EFECE4] border border-[#D8D2C5] rounded-lg px-2.5 py-1 font-medium">🔗 ${race.ekuri_info}</div>` : ''}
    ${(race.scratched || []).length ? `<div class="mt-2 text-[11px] text-[#7A1C1C] bg-[#7A1C1C]/5 border border-[#7A1C1C]/30 rounded-lg px-2.5 py-1 font-semibold">🚫 Koşmaz: ${race.scratched.map(x => `#${x.no} ${x.name}`).join(' • ')} <span class="font-normal text-[#57534E]">(analize dahil edilmedi)</span></div>` : ''}
  `;

  // 2. Başhandikapçı & Bülten İlk 4 Sıralaması
  const sortedByRank = [...race.horses].sort((a, b) => a.model_rank - b.model_rank);
  const top4 = sortedByRank.slice(0, 4);
  const darkHorse = sortedByRank.find(h => h.simulation.is_value_bet || h.simulation.is_dark_horse);

  document.getElementById('aiPicksBanner').innerHTML = `
    <div class="flex items-center justify-between mb-2">
      <div class="serif-title text-sm font-bold text-[#0F291E] uppercase tracking-wider">
        🏛️ BÜLTEN &amp; DERECE SIRALAMASI (ÖNE ÇIKANLAR)
      </div>
      <span class="text-[10px] text-[#57534E] font-semibold">Sıklet &amp; Kronometre Hesabı</span>
    </div>
    <div class="grid grid-cols-4 gap-1.5">
      ${top4.map((h, i) => `
        <div onclick="openHorseModal(${h.no})" class="cursor-pointer bg-[#F6F3EC] hover:bg-[#EFECE4] border ${i === 0 ? 'border-[#0F291E] ring-1 ring-[#0F291E]/20' : 'border-[#D8D2C5]'} rounded-lg p-2 text-center transition">
          <div class="text-[9px] font-extrabold uppercase ${i === 0 ? 'text-[#0F291E]' : 'text-[#57534E]'}">${i === 0 ? 'BAŞ FAVORİ' : (i + 1) + '. ADAY'}</div>
          <div class="text-sm font-extrabold text-[#18181B] mono mt-0.5">#${h.no}</div>
          <div class="text-[10px] font-bold text-[#18181B] truncate">${h.name}</div>
          <div class="text-[11px] font-extrabold text-[#0F291E] mono mt-0.5">%${h.simulation.win_prob}</div>
        </div>
      `).join('')}
    </div>
    ${darkHorse ? `
      <div onclick="openHorseModal(${darkHorse.no})" class="cursor-pointer mt-2 pt-2 border-t border-[#E2DDD2] flex items-center justify-between text-xs">
        <div class="flex items-center gap-1.5">
          <span class="px-1.5 py-0.5 rounded bg-[#7A1C1C] text-white font-bold text-[9px] uppercase">CAZİP SAFKAN</span>
          <span class="font-bold text-[#18181B]">#${darkHorse.no} ${darkHorse.name}</span>
        </div>
        <span class="mono text-[#7A1C1C] font-bold text-[11px]">Bülten: %${darkHorse.simulation.win_prob} • AGF: %${darkHorse.agf_pct}</span>
      </div>
    ` : ''}
  `;

  // 2.5 Kupon Ölçeği Şablonu (Küçük / Orta / Geniş)
  const tiers = race.coupon_tiers || { kucuk: [], orta: [], genis: [] };
  const tierEl = document.getElementById('bankomatTierCard');
  if (tierEl) {
    const fmtTier = (arr, badgeCls) => arr.length
      ? arr.map(x => `<span onclick="openHorseModal(${x.no})" class="cursor-pointer inline-flex items-center gap-1 px-2 py-0.5 rounded ${badgeCls} text-[11px] font-bold mono">#${x.no} ${x.name} <span class="opacity-80">(${x.grade})</span></span>`).join(' ')
      : '<span class="text-[10px] text-[#78716C]">-</span>';

    tierEl.innerHTML = `
      <div class="flex items-center justify-between mb-2">
        <span class="serif-title text-sm font-bold text-[#0F291E] uppercase">
          📋 KUPON ÖLÇEĞİ ŞABLONU (DERECE BÜLTENİ)
        </span>
        <span class="text-[10px] text-[#57534E] font-medium">Safkana Tıkla ➔ Soyağacı &amp; Geçmiş</span>
      </div>
      <div class="grid grid-cols-3 gap-2 text-xs">
        <div class="bg-[#F6F3EC] border border-[#0F291E]/30 rounded-lg p-2">
          <div class="text-[9px] font-extrabold text-[#0F291E] uppercase mb-1">KÜÇÜK ÖLÇEKLİ</div>
          <div class="flex flex-wrap gap-1">${fmtTier(tiers.kucuk, 'bg-[#0F291E] text-[#F9F6F0]')}</div>
        </div>
        <div class="bg-[#F6F3EC] border border-[#A67C37]/40 rounded-lg p-2">
          <div class="text-[9px] font-extrabold text-[#8C5A3C] uppercase mb-1">ORTA ÖLÇEKLİ</div>
          <div class="flex flex-wrap gap-1">${fmtTier(tiers.orta, 'bg-[#EFECE4] text-[#18181B] border border-[#C8C1B2]')}</div>
        </div>
        <div class="bg-[#F6F3EC] border border-[#7A1C1C]/30 rounded-lg p-2">
          <div class="text-[9px] font-extrabold text-[#7A1C1C] uppercase mb-1">GENİŞ KUPONLAR</div>
          <div class="flex flex-wrap gap-1">${fmtTier(tiers.genis, 'bg-[#7A1C1C]/10 text-[#7A1C1C] border border-[#7A1C1C]/30')}</div>
        </div>
      </div>
    `;
  }

  // 3. Sort Horses
  let displayHorses = [...race.horses];
  if (STATE.sortMode === 'quant') {
    displayHorses.sort((a, b) => a.model_rank - b.model_rank);
  } else if (STATE.sortMode === 'agf') {
    displayHorses.sort((a, b) => (b.agf_pct - a.agf_pct) || (a.model_rank - b.model_rank));
  } else if (STATE.sortMode === 'idman') {
    const order = new Map(idmanRanking(race).map((x, i) => [x.h.no, i]));
    displayHorses.sort((a, b) => (order.get(a.no) ?? 999) - (order.get(b.no) ?? 999));
  } else {
    displayHorses.sort((a, b) => a.no - b.no);
  }

  document.getElementById('raceHorseCount').textContent = `${displayHorses.length} Safkan Kayıtlı`;

  // 4. Render Horse Cards
  const container = document.getElementById('horseListContainer');
  container.innerHTML = displayHorses.map(h => {
    const isTop = h.model_rank === 1;
    const isVal = h.simulation.is_value_bet || h.simulation.is_dark_horse;
    const cardCls = isTop ? 'club-card-featured' : (isVal ? 'club-card-cazip' : 'club-card');

    const son6Pills = (h.form_analysis.items || []).map(item => {
      const sColor = item.surface === 'Ç' ? 'text-[#0F291E] border-[#1B4332]/40 bg-[#1B4332]/10'
                   : item.surface === 'S' ? 'text-[#3F3F46] border-[#71717A]/40 bg-[#F4F4F5]'
                   : item.surface === '?' ? 'text-[#44403C] border-[#D8D2C5] bg-[#EFECE4]'
                   : 'text-[#8C5A3C] border-[#8C5A3C]/40 bg-[#8C5A3C]/10';
      const winHighlight = item.pos === 1 ? 'ring-1 ring-[#0F291E] font-extrabold' : '';
      return `<span class="px-1.5 py-0.5 rounded border text-[10px] mono ${sColor} ${winHighlight}">${item.display}</span>`;
    }).join('');

    const styleColors = {
      E: 'text-[#7A1C1C] bg-[#7A1C1C]/10 border-[#7A1C1C]/30',
      P: 'text-[#0F291E] bg-[#0F291E]/10 border-[#0F291E]/30',
      S: 'text-[#8C5A3C] bg-[#8C5A3C]/10 border-[#8C5A3C]/30'
    };

    return `
      <div onclick="openHorseModal(${h.no})" class="${cardCls} rounded-xl p-3.5 cursor-pointer transition-all hover:translate-y-[-1px]">
        <!-- Top Row -->
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="relative flex-shrink-0">
              ${h.forma_url
                ? `<img src="${h.forma_url}" alt="Forma" class="w-11 h-11 rounded-lg object-contain bg-[#F6F3EC] p-0.5 border border-[#D8D2C5]" onerror="this.style.display='none'" />`
                : `<div class="w-11 h-11 rounded-lg bg-[#0F291E] text-[#F9F6F0] flex items-center justify-center font-extrabold text-sm">${h.no}</div>`
              }
              <span class="absolute -top-1.5 -left-1.5 w-5 h-5 rounded-full bg-[#0F291E] text-[#F9F6F0] border border-[#D4AF37] text-[11px] font-extrabold flex items-center justify-center mono">${h.no}</span>
            </div>

            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <h3 class="serif-title text-base font-bold text-[#18181B] truncate leading-tight">${h.name}</h3>
                ${h.is_ekuri ? '<span class="px-1.5 py-0.2 rounded bg-[#0F291E]/10 text-[#0F291E] text-[9px] font-bold">EKÜRİ</span>' : ''}
                ${roleBadgeHTML(h.role_badge)}
                ${weightBadgeHTML(h)}
              </div>
              <div class="text-[11px] text-[#44403C] leading-snug mt-0.5">
                <strong class="text-[#18181B]">${h.jockey}</strong> • ${h.weight}kg • Kulvar:${h.start_no} ${h.handicap ? `• HP:${h.handicap}` : ''}${h.hp_weight ? ` <span class="text-[#8C5A3C] font-bold" title="Kilo Ayarlı HP: HP + (ortanca kilo − kilo) × ${(race.hp_weight || {}).hp_per_kg || 3} HP/kg">(K.A. ${h.hp_weight.eff_hp})</span>` : ''}
              </div>
              ${jockeyLineHTML(h, true)}
              <div id="trn-${h.no}">${trainerLineHTML(race, h)}</div>
              <div class="text-[10px] text-[#57534E] truncate">
                ${h.age} • <strong class="text-[#44403C]">${h.sire}</strong> - ${h.dam}${h.damsire ? ` / <span class="text-[#7A1C1C] font-semibold">${h.damsire}</span>` : ''}
              </div>
            </div>
          </div>

          <!-- Right Score & Grade -->
          <div class="text-right flex-shrink-0">
            <div class="inline-flex items-center gap-1">
              <span class="px-1.5 py-0.5 rounded bg-[#F7F1E3] border border-[#A67C37] text-xs font-extrabold text-[#8C5A3C] mono" title="Form Derecesi">${h.form_grade || 'B'}</span>
              <div class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0F291E] text-[#F9F6F0]">
                <span class="text-[9px] text-[#D4AF37] font-bold uppercase">PUAN</span>
                <span class="text-sm font-extrabold mono">${h.quant_score}</span>
              </div>
            </div>
            <div class="text-xs font-extrabold text-[#18181B] mono mt-1">
              Şans: <span class="text-[#0F291E]">%${h.simulation.win_prob}</span>
            </div>
            ${h.agf_pct > 0 ? `
              <div class="text-[10px] mono ${h.simulation.value_edge >= 3.5 ? 'text-[#7A1C1C] font-bold' : 'text-[#57534E]'}">
                AGF: %${h.agf_pct} (${h.agf_rank}.)
              </div>
            ` : `<div class="text-[10px] text-[#57534E] mono">Ederi: ${h.simulation.fair_ganyan}</div>`}
          </div>
        </div>

        <!-- Middle Row: 5 Classic Bülten Columns -->
        <div class="grid grid-cols-5 gap-1.5 mt-2.5 pt-2.5 border-t border-[#E8E3D8] text-center">
          <div class="bg-[#F6F3EC] rounded p-1.5 border border-[#E2DDD2]">
            <div class="text-[9px] text-[#57534E] font-bold">PERFORMANS</div>
            <div class="text-xs font-extrabold text-[#0F291E] mono">${h.bankomat_summary ? h.bankomat_summary.performans : h.metrics.speed_figure}</div>
          </div>
          <div class="bg-[#F6F3EC] rounded p-1.5 border border-[#E2DDD2]">
            <div class="text-[9px] text-[#57534E] font-bold">KİLOYA GÖRE</div>
            <div class="text-xs font-extrabold text-[#18181B] mono">${h.bankomat_summary ? h.bankomat_summary.kiloya_gore : h.metrics.weight_rating}</div>
          </div>
          <div class="bg-[#F6F3EC] rounded p-1.5 border border-[#E2DDD2]">
            <div class="text-[9px] text-[#57534E] font-bold">ZORLUK</div>
            <div class="text-xs font-extrabold text-[#44403C] mono">${h.bankomat_summary ? h.bankomat_summary.zorluk : h.metrics.class_rating}</div>
          </div>
          <div class="bg-[#F6F3EC] rounded p-1.5 border border-[#E2DDD2]">
            <div class="text-[9px] text-[#57534E] font-bold">ORT. POZ %</div>
            <div class="text-xs font-extrabold text-[#0F291E] mono">%${h.bankomat_summary ? h.bankomat_summary.ortalama_poz : h.simulation.top3_prob}</div>
          </div>
          <div class="bg-[#F6F3EC] rounded p-1.5 border border-[#E2DDD2]">
            <div class="text-[9px] text-[#57534E] font-bold">EN İYİ D.</div>
            <div class="text-[11px] font-extrabold text-[#7A1C1C] mono">${h.best_time || '-'}</div>
          </div>
        </div>

        <!-- Bottom Row: Son 6 & Takılar -->
        <div class="mt-2.5 flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-1 flex-wrap">
            ${son6Pills || '<span class="text-[10px] text-[#78716C]">İlk Koşu / Kayıt Yok</span>'}
          </div>
          <div class="flex items-center gap-1">
            <span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${styleColors[h.running_style.code]}">${h.running_style.label}</span>
            ${h.equipment.map(eq => `<span class="px-1.5 py-0.5 rounded bg-[#EFECE4] text-[#18181B] border border-[#D8D2C5] text-[10px] font-bold mono">${eq}</span>`).join('')}
          </div>
        </div>

        <!-- Derece Karnesi (1.-5.'lik %) & Son İdman (TJK kaydı olmayan yabancı atlarda gösterilmez) -->
        ${(h.at_id || race.kosu_kodu) ? `<div id="hx-${h.no}" class="mt-2 text-[10px] bg-[#F6F3EC] rounded-lg px-2.5 py-1.5 border border-[#E2DDD2]">${horseExtrasHTML(race, h)}</div>` : ''}

        <!-- Komiser / Handikapçı Notu -->
        <div class="mt-2 text-[11px] text-[#44403C] bg-[#FAF8F3] rounded-lg px-2.5 py-1.5 border border-[#E2DDD2] flex items-start gap-1.5">
          <span class="text-[#8C5A3C] font-bold">✒️</span>
          <span class="leading-snug font-medium">${cleanXaiNote(h.xai_notes[0])}</span>
        </div>
      </div>
    `;
  }).join('');

  renderPaceAndSimulationView(race);
  renderDistanceCompare(race);
  renderRaceWarnings(race);
  renderClassCard(race);
  renderIdmanCard(race);
  renderMaidenCard(race);
  loadRaceTrainers(race);
  loadRaceExtras(race);
}

// ------------------------------------------------------------------
// MAİDEN ANALİZİ — Maiden, Şartlı 1, Şartlı 19 (geçmişi az atlar)
// Bu koşularda genel model halkın tahmininden (AGF) zayıf kaldı; geçmiş veri çalışmasında
// en iyi derece (1200 m karşılığı), babanın taylarının birincilik oranı, ilk kez koşma ve
// start numarası AGF'ye anlamlı katkı yaptı. Ayrıntı: maiden.py
// ------------------------------------------------------------------
// ------------------------------------------------------------------
// SINIF SIRALAMASI — atlar geçmişte koştukları en iyi sınıfa göre (Grup 1 en üstte, Maiden en altta).
// Bugünkü koşudan daha iyi sınıflarda koşmuş atlar "SINIF DÜŞÜYOR" ile öne çıkar.
// ------------------------------------------------------------------
// 14.06.2024 -> 14.06.24 ; kaç gün/ay/yıl önce
function shortDate(d) { const p = (d || '').split('.'); return p.length === 3 ? `${p[0]}.${p[1]}.${p[2].slice(2)}` : d; }
function agoText(d) {
  const t = parseDMY(d);
  if (!t) return '';
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days < 31) return `${days} gün önce`;
  if (days < 365) return `${Math.floor(days / 30)} ay önce`;
  const y = Math.floor(days / 365), m = Math.floor((days % 365) / 30);
  return `${y} yıl${m ? ` ${m} ay` : ''} önce`;
}

// Sınıf puanı (yüksek = daha iyi): Şartlı 1 / Maiden / Şartlı 19 aynı seviye; Handikap puanına göre
function classScore(key) {
  const k = key || '';
  let m;
  if ((m = k.match(/^grup(\d)$/))) return { 1: 100, 2: 95, 3: 90 }[m[1]] || 90;
  if (k === 'kv') return 85;
  if ((m = k.match(/^sartli(\d+)$/))) { const n = +m[1]; return n >= 1 && n <= 5 ? 40 + 5 * n : 45; }
  if ((m = k.match(/^handikap(\d+)$/))) return 30 + 1.5 * Math.min(+m[1], 26);
  if (k === 'handikap') return 50;
  if (k === 'maiden') return 45;
  if (k === 'satis') return 35;
  return 30;
}
const CLASS_MARGIN = 2;  // bundan küçük farklar aynı seviye sayılır

function renderClassCard(race) {
  const el = document.getElementById('classCard');
  if (!el) return;
  const todayScore = race.class_key ? classScore(race.class_key) : null;
  const isBetter = b => todayScore != null && classScore(b.key) > todayScore + CLASS_MARGIN;
  const isSame = b => todayScore != null && Math.abs(classScore(b.key) - todayScore) <= CLASS_MARGIN;
  const rows = race.horses.map(h => {
    const ex = h.at_id && STATE.extras[h.at_id];
    const archive = classArchive.get(h);
    const cb = ex && !ex.failed ? (ex.class_breakdown || []) : archive?.class_breakdown;
    const cs = ex && !ex.failed ? ex.career_stats : archive?.career_stats;
    const best = cb && cb.length ? cb.reduce((a, b) => (classScore(b.key) > classScore(a.key) ? b : a)) : null;
    // Bugünden iyi sınıflar: o sınıfta en son koştuğu tarihe göre eskiden yeniye
    const better = cb ? cb.filter(isBetter).sort((a, b) => parseDMY(a.last_date) - parseDMY(b.last_date)) : [];
    return { h, cb, cs, best, better, archive: !!archive && (!ex || ex.failed), loaded: !!ex };
  });
  rows.sort((a, b) => ((b.best ? classScore(b.best.key) : 0) - (a.best ? classScore(a.best.key) : 0)) || ((b.cs ? b.cs.top3_pct : 0) - (a.cs ? a.cs.top3_pct : 0)));
  const pending = rows.filter(r => !r.loaded && !identityFailures.has(r.h)).length;
  const open = !!STATE.classOpen;
  const nBetter = rows.filter(r => r.better.length).length;
  const chip = b => `<span class="inline-block px-1.5 py-0.5 rounded border text-[10px] mr-1 mb-1 ${isBetter(b) ? 'border-[#0F291E]/40 bg-[#0F291E]/5 text-[#0F291E] font-bold' : isSame(b) ? 'border-[#A67C37]/50 bg-[#A67C37]/10 text-[#18181B]' : 'border-[#E2DDD2] text-[#57534E]'}">${b.label}: ${b.starts}K${b.w1 ? ` • ${b.w1} gal.` : ''} • İlk3 %${b.top3_pct}${b.best_pos ? ` • en iyi ${b.best_pos}.` : ''}${b.last_date ? ` • son ${shortDate(b.last_date)}` : ''}</span>`;
  el.innerHTML = `
    <div class="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
      <span class="serif-title text-sm font-bold text-[#0F291E] uppercase">🏆 Sınıf Sıralaması</span>
      <span class="text-[10px] text-[#57534E]">Bugün: <strong class="text-[#18181B]">${race.class_label || race.condition || '—'}</strong>${pending ? ` • ⏳ ${pending} at` : ''}</span>
    </div>
    ${nBetter ? `<div class="text-[11px] text-[#0F291E] font-bold mb-1">⬇️ ${nBetter} at bugünkünden daha iyi sınıflarda koşmuş (sınıf düşüyor)</div>` : ''}
    <div class="divide-y divide-[#E8E3D8]">
      ${rows.map((r, index) => `
        <div onclick="openHorseModal(${r.h.no})" class="cursor-pointer py-1.5">
          <div class="flex items-center gap-2 text-[11px]">
            <span class="mono font-extrabold text-[#0F291E] w-6 flex-shrink-0" title="Sınıf sırası">${r.best ? `${index + 1}.` : '—'}</span>
            <span class="mono text-[#57534E] w-6 flex-shrink-0" title="At numarası">#${r.h.no}</span>
            <span class="flex-1 min-w-0 font-bold text-[#18181B] truncate">${r.h.name}</span>
            ${r.better.length ? '<span class="px-1 rounded bg-[#0F291E] text-[#E6C762] text-[9px] font-extrabold flex-shrink-0">SINIF DÜŞÜYOR</span>'
              : (r.best && todayScore != null && classScore(r.best.key) < todayScore - CLASS_MARGIN ? '<span class="px-1 rounded bg-[#7A1C1C]/10 text-[#7A1C1C] text-[9px] font-extrabold flex-shrink-0">SINIF YÜKSELİYOR</span>' : '')}
            <span class="text-[10px] text-[#44403C] flex-shrink-0 w-[112px] text-right leading-tight">${r.best ? `en iyi: <strong>${r.best.label}</strong>${r.archive ? `<div class="text-[9px] text-[#57534E]">Pedigri Analiz · ${r.cs.starts} koşu</div>` : ''}${r.best.last_date ? `<div class="text-[9px] text-[#57534E]">son: ${shortDate(r.best.last_date)} • ${agoText(r.best.last_date)}</div>` : ''}` : (r.cs?.starts === 0 ? 'İlk koşu' : r.loaded || identityFailures.has(r.h) ? 'Sınıf verisi yok' : 'Yükleniyor…')}</span>
            <span class="mono text-[10px] flex-shrink-0 w-[70px] text-right" title="Tüm yarışlarında kaç kez ilk 3'e girdi / kaç yarış">${r.cs && r.cs.starts ? `İlk3 <strong class="text-[#0F291E]">${(r.cs.w1 || 0) + (r.cs.w2 || 0) + (r.cs.w3 || 0)}/${r.cs.starts}</strong>` : ''}</span>
          </div>
          ${r.better.length ? `<div class="text-[10px] text-[#0F291E] pl-9 leading-snug">Bugünden iyi koşular <span class="text-[#78716C]">(eskiden yeniye)</span>: ${r.better.map(b => `<strong>${b.label}</strong> (${b.starts}K${b.best_pos ? `, en iyi ${b.best_pos}.` : ''}${b.last_date ? `, son ${shortDate(b.last_date)}` : ''})`).join(' → ')}</div>` : ''}
          ${open && r.cb && r.cb.length ? `<div class="pl-9 pt-1">${[...r.cb].sort((a, b) => classScore(b.key) - classScore(a.key)).map(chip).join('')}</div>` : ''}
        </div>`).join('')}
    </div>
    <button onclick="STATE.classOpen = !STATE.classOpen; renderClassCard(STATE.program.races[STATE.currentRaceIndex])"
      class="mt-2 w-full py-1.5 rounded-lg ${open ? 'bg-[#EFECE4] text-[#18181B]' : 'bg-[#0F291E] text-[#F9F6F0]'} text-[11px] font-extrabold">
      ${open ? '▲ Sınıf ayrıntısını gizle' : '📋 Atların koştuğu tüm sınıflar'}
    </button>
    <div class="text-[9px] text-[#78716C] mt-1">Sınıf sırası: Grup 1 → Grup 2 → Grup 3 → KV → Şartlı 5 ≈ Handikap 24 → Şartlı 4 → Şartlı 3 → Şartlı 2 ≈ Handikap 15 → Şartlı 1 = Maiden → Satış. Yeşil: bugünkünden iyi sınıf. İlk3: atın tüm koşularında ilk 3'e girme yüzdesi. ${pending ? 'Karneler yüklendikçe sıralama güncellenir.' : ''}</div>`;
}

function isMaidenRace(race) {
  const c = (race.condition || '').toLocaleUpperCase('tr-TR');
  return /MAIDEN|MAİDEN/.test(c) || /ŞARTLI\s*(1|19)(?!\d)/.test(c);
}

function renderMaidenCard(race) {
  const el = document.getElementById('maidenCard');
  if (!el) return;
  // Tüm koşularda form tablosu; Maiden / Şartlı 1 / Şartlı 19'da şans Maiden modelinden
  const isM = isMaidenRace(race);
  el.classList.remove('hidden');
  const p = STATE.program;
  const url = `/api/maiden?date=${encodeURIComponent(p.date)}&city_id=${encodeURIComponent(p.city_id)}&race_no=${race.race_no}`;
  const head = sub => `
    <div class="flex items-center justify-between mb-1.5">
      <span class="serif-title text-sm font-bold text-[#8C5A3C] uppercase">${isM ? '🐣 Maiden Analizi' : '📈 Form Tablosu'}</span>
      <span class="text-[10px] text-[#57534E]">${sub}</span>
    </div>`;
  if (race._maiden) return paintMaiden(el, race, race._maiden, head);
  el.innerHTML = head('⏳ atların geçmişi ve baba istatistikleri yükleniyor…') +
    '<div class="text-[11px] text-[#57534E]">Atların form, derece, baba taylarının başarısı ve start bilgisi taranıyor.</div>';
  fetchJSON(url).then(d => {
    race._maiden = d;
    if (isCurrentRace(race)) paintMaiden(el, race, d, head);
  }).catch(e => {
    if (isCurrentRace(race)) el.innerHTML = head('') + `<div class="text-[11px] text-[#7A1C1C]">${isM ? 'Maiden analizi' : 'Form tablosu'} alınamadı: ${e.message}. <button class="underline font-bold" onclick="renderMaidenCard(STATE.program.races[STATE.currentRaceIndex])">Tekrar dene</button></div>`;
  });
}

const FORM_TONE = { 'Formda': 'bg-[#0F291E] text-[#F9F6F0]', 'Yükselişte': 'bg-[#A67C37] text-white', 'Orta': 'bg-[#E8E3D8] text-[#18181B]',
  'Durgun': 'bg-[#7A1C1C] text-white', 'Derecesiz': 'bg-[#7A1C1C] text-white', 'İlk koşu': 'bg-[#F6F3EC] text-[#57534E] border border-[#D6CFC0]' };
function formBadge(r) {
  const seq = (r.last3 || []).map(p => p || '–').join('-');
  return `<span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold whitespace-nowrap ${FORM_TONE[r.form] || ''}">${r.form || '—'}</span>
    ${seq ? `<div class="mono text-[9px] text-[#57534E] mt-0.5">${seq}</div>` : ''}
    ${r.days_since != null ? `<div class="text-[9px] text-[#78716C]">${r.days_since} gün</div>` : ''}`;
}

function famLine(race, no) {
  const f = race._maidenFam;
  if (!f) return race._maidenFamErr ? '' : '<span class="text-[#78716C]">⏳ aile ilk koşuları…</span>';
  const row = f.rows.find(x => x.no === no);
  if (!row || !row.family.length) return '';
  const short = { 'Baba': 'Baba', 'Baba babası': 'B.babası', 'Anne': 'Anne', 'Anne babası': 'A.babası' };
  const chip = m => {
    const d = m.debut;
    const lbl = short[m.role] || m.role;
    if (!d) return `<span class="text-[#A8A29E]" title="${m.name}: ${m.found ? 'TJK\'da koşusu yok' : 'yurt dışı at, TJK kaydı yok'}">${lbl} –</span>`;
    const tip = `${m.name} • ilk koşu ${d.tarih} ${d.sehir} ${d.kosu} ${d.sinif}: ${d.sira || '–'}.`;
    return d.won
      ? `<span class="text-[#0F291E] font-bold" title="${tip}">${lbl} ✓</span>`
      : `<span class="text-[#7A1C1C]" title="${tip}">${lbl} ✗${d.sira || ''}</span>`;
  };
  return '🧬 İlk koşu: ' + row.family.map(chip).join(' • ') + (row.debut_known ? ` <span class="font-extrabold text-[#8C5A3C]">(${row.debut_wins}/${row.debut_known})</span>` : '');
}

function loadMaidenFamily(race) {
  if (race._maidenFam || race._famLoading) return;
  race._famLoading = true;
  const p = STATE.program;
  fetchJSON(`/api/maiden_family?date=${encodeURIComponent(p.date)}&city_id=${encodeURIComponent(p.city_id)}&race_no=${race.race_no}`)
    .then(f => { race._maidenFam = f; }).catch(() => { race._maidenFamErr = true; })
    .finally(() => {
      race._famLoading = false;
      if (!isCurrentRace(race)) return;
      race.horses.forEach(h => { const el = document.getElementById(`mfam-${h.no}`); if (el) el.innerHTML = famLine(race, h.no); });
    });
}

function paintMaiden(el, race, d, head) {
  const pct = v => (v === null || v === undefined) ? '—' : `%${v}`;
  const gen = !!d.general;
  const kgOf = no => (race.horses.find(x => x.no === no) || {}).weight;
  const bestHere = d.rows.map(r => r.best_here_str).filter(Boolean).sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  const rows = d.rows.map(r => {
    const diff = d.has_agf && !gen ? r.maiden_prob - r.agf_pct : 0;
    const tags = [];
    if (!r.n_prev) tags.push('<span class="text-[#7A1C1C]">ilk koşu</span>');
    if (gen ? (r.best_here_str && r.best_here_str === bestHere) : r.speed_rank === 1) tags.push('<span class="text-[#0F291E] font-bold">en iyi derece</span>');
    if (r.sire_stats && r.sire_stats.win >= 15) tags.push('<span class="text-[#0F291E] font-bold">güçlü baba</span>');
    const tone = diff >= 4 ? 'text-[#0F291E]' : diff <= -4 ? 'text-[#7A1C1C]' : 'text-[#57534E]';
    return `
      <tr onclick="openHorseModal(${r.no})" class="cursor-pointer border-t border-[#E8E3D8]">
        <td class="py-1 pr-1 mono font-extrabold text-[#0F291E]">#${r.no}</td>
        <td class="py-1 pr-1"><div class="font-bold text-[#18181B] leading-tight">${r.name}</div>
          <div class="text-[9px] text-[#57534E] leading-tight">${r.sire || '—'}${r.sire_stats ? ` • tayları 1. ${pct(r.sire_stats.win)}` : ''}${tags.length ? ' • ' + tags.join(' • ') : ''}</div>
          ${gen ? '' : `<div id="mfam-${r.no}" class="text-[9px] leading-tight mt-0.5">${famLine(race, r.no)}</div>`}</td>
        <td class="py-1 pr-1 text-center">${formBadge(r)}</td>
        <td class="py-1 pr-1 mono text-center">${r.n_prev ?? '—'}</td>
        ${gen
          ? `<td class="py-1 pr-1 mono text-center" title="${r.best_here_from || ''}">${r.best_here_str ? `${r.best_here_str}<div class="text-[9px] text-[#57534E]">${r.best_here_kg ? r.best_here_kg + ' kg' : ''}${kgDiffHTML(r.best_here_kg, kgOf(r.no))}</div>` : '<span class="text-[#A8A29E]">—</span>'}</td>`
          : `<td class="py-1 pr-1 mono text-center" title="${r.best_from || ''}">${r.best_norm_str ? `${r.best_norm_str}<span class="text-[9px] text-[#78716C]"> (${r.speed_rank}.)</span>` : '—'}</td>`}
        <td class="py-1 pr-1 mono text-center">${r.start || '—'}</td>
        <td class="py-1 mono text-right font-extrabold text-[#0F291E]">%${r.maiden_prob}
          ${d.has_agf && !gen ? `<div class="text-[9px] font-semibold ${tone}">AGF %${Math.round(r.agf_pct)}</div>` : ''}</td>
      </tr>`;
  }).join('');
  if (!gen) loadMaidenFamily(race);
  el.innerHTML = head(gen ? `${d.class} • ${d.has_agf ? 'şans: AGF' : 'şans: model (AGF yok)'}` : `${d.class} • ${d.has_agf ? 'AGF + bilgiler' : 'AGF henüz yok: form + bilgiler'}`) + `
    <div class="overflow-x-auto"><table class="w-full text-[11px]">
      <thead><tr class="text-[9px] uppercase text-[#8C5A3C] font-extrabold">
        <th class="text-left pb-1">No</th><th class="text-left pb-1">At / Baba</th><th class="pb-1">Form</th><th class="pb-1">Koşu</th>
        <th class="pb-1">${gen ? `En iyi (${race.distance_m} m ${raceSurfaceName(race)})` : 'En iyi (1200 m)'}</th><th class="pb-1">St</th><th class="text-right pb-1">${gen ? 'Şans' : 'Maiden şansı'}</th>
      </tr></thead><tbody>${rows}</tbody></table></div>
    ${gen ? `<div class="text-[9px] text-[#78716C] mt-1.5 leading-snug">Form: son 3 koşunun sırası ve son koşudan bu yana gün. En iyi: atın bugünkü mesafe ve pistteki en iyi derecesi ve o dereceyi yaptığı kilo (<span class="text-[#7A1C1C] font-bold">+</span> bugün daha ağır, <span class="text-[#0F291E] font-bold">−</span> daha hafif). Şans: AGF açıklandıysa halkın düzeltilmiş şansı, yoksa modelin şansı.</div>` : `<div class="text-[9px] text-[#78716C] mt-1.5 leading-snug">Derece: önceki koşulardaki en iyi derecenin 1200 m karşılığı (parantezde koşudaki sırası). Bu koşularda halkın en çok oynadığı at yalnız ~%30 kazanıyor; en güçlü ek bilgi babanın taylarının birincilik oranı, ilk kez koşan atlar ise halkça fazla oynanıyor. Form (son 3 koşunun sırası): AGF yokken en güçlü bilgi; AGF varken halk formu zaten fiyatlıyor. 🧬 Aile: baba, baba babası, anne ve anne babasının kendi ilk koşusunu kazanıp kazanmadığı (bilgi amaçlı, modele katılmadı). Son 2 ayın 297 koşusundan öğrenildi, örnek küçük: şans sırası için kullanın, tek başına bahis kuralı değildir.</div>`}`;
}

// ------------------------------------------------------------------
// SAFKAN KARNESİ (1.-5.'lik yüzdeleri, HP) ve İDMAN — koşu açıldığında arka planda yüklenir
// ------------------------------------------------------------------
function fetchJSON(url) {
  if (STATE.pending[url]) return STATE.pending[url];
  const p = fetch(url).then(r => r.json()).then(json => {
    if (!json.ok) throw new Error(json.error || 'Veri alınamadı');
    return deepEscape(json.data);
  }).finally(() => { delete STATE.pending[url]; });
  STATE.pending[url] = p;
  return p;
}

// TJK zaman zaman yanıt vermez: başarısız kayıtlar kalıcı değildir, 30 sn sonra yeniden denenir
const RETRY_AFTER_MS = 30000;
function needsFetch(entry) {
  return !entry || (entry.failed && Date.now() - (entry.failedAt || 0) > RETRY_AFTER_MS);
}

function ensureRaceIdman(race) {
  if (!race.kosu_kodu || !race.idman_at_kodu) return Promise.resolve(null);
  if (!needsFetch(STATE.idman[race.kosu_kodu])) return Promise.resolve(STATE.idman[race.kosu_kodu]);
  const date = encodeURIComponent(STATE.program.date || '');
  return fetchJSON(`/api/race_idman?kosu=${race.kosu_kodu}&at=${race.idman_at_kodu}&date=${date}`)
    .then(d => {
      // Son 400m sıralaması yalnızca koşacak atlar arasında (koşmaz atlar idman tablosunda kalabilir)
      const active = new Set(race.horses.map(h => h.no));
      const timed = (d.rows || []).filter(r => active.has(r.no) && r.son_400).sort((a, b) => a.son_400 - b.son_400);
      (d.rows || []).forEach(r => { r.son_400_rank = null; });
      timed.forEach((r, i) => { r.son_400_rank = i + 1; });
      d.timed_count = timed.length;
      STATE.idman[race.kosu_kodu] = d;
      return d;
    })
    .catch(() => { STATE.idman[race.kosu_kodu] = { rows: [], failed: true, failedAt: Date.now() }; return STATE.idman[race.kosu_kodu]; });
}

function idmanForHorse(race, h) {
  const d = race.kosu_kodu ? STATE.idman[race.kosu_kodu] : null;
  if (!d) return undefined;               // henüz yüklenmedi
  return (d.rows || []).find(r => r.no === h.no) || null;  // null = idmanı yok
}

// Ekrandaki koşu hâlâ bu koşu mu? (indeks yetmez: hipodrom değişince yeni programda da 0. koşu olur)
function isCurrentRace(race) {
  return STATE.program && STATE.program.races[STATE.currentRaceIndex] === race;
}

const classArchive = new WeakMap();
const identityRequests = new WeakMap();
const identityFailures = new WeakMap();
const raceExtrasRequests = new WeakSet();

function resolveHorseIdentity(race, h) {
  if (h.at_id) return Promise.resolve(h.at_id);
  if (identityRequests.has(h)) return identityRequests.get(h);
  const arab = (race.age_group || '').toLowerCase().includes('arap') ? '1' : '0';
  const request = fetchJSON(`/api/horse_identity?name=${encodeURIComponent(h.name)}&sire=${encodeURIComponent(h.sire || '')}&dam=${encodeURIComponent(h.dam || '')}&arab=${arab}`)
    .then(identity => {
      if (!identity.at_id) throw new Error('TJK at kimliği bulunamadı');
      h.at_id = identity.at_id;
      identityFailures.delete(h);
      return h.at_id;
    })
    .catch(err => {
      identityFailures.set(h, { failed: true, failedAt: Date.now() });
      throw err;
    })
    .finally(() => identityRequests.delete(h));
  identityRequests.set(h, request);
  return request;
}

function loadRaceExtras(race) {
  ensureRaceIdman(race).then(() => {
    if (!isCurrentRace(race)) return;
    renderIdmanCard(race);
    // İdmana göre dizilim seçiliyse idmanlar gelince kartları yeniden sırala (bir kez)
    if (STATE.sortMode === 'idman' && !race._idmanSorted && race.kosu_kodu && STATE.idman[race.kosu_kodu]) {
      race._idmanSorted = true;
      renderCurrentRace();
      return;
    }
    race.horses.forEach(h => paintHorseExtras(race, h));
  });
  // Hafif karne yalnız o mesafenin derecelerini taşır: başka mesafede koşuyorsa yeniden iste
  const stale = ex => ex && !ex.failed && !ex._full && ex._dist !== race.distance_m;
  if (raceExtrasRequests.has(race)) {
    race.horses.forEach(h => paintHorseExtras(race, h));
    return;
  }
  const queue = race.horses.filter(h => h.at_id
    ? needsFetch(STATE.extras[h.at_id]) || stale(STATE.extras[h.at_id])
    : needsFetch(identityFailures.get(h)));
  if (queue.length) raceExtrasRequests.add(race);
  race.horses.filter(h => !queue.includes(h)).forEach(h => paintHorseExtras(race, h));
  const date = STATE.program.date;
  const loadClassArchive = async h => {
    if (classArchive.has(h) || !h.sire || !h.dam) return;
    const query = new URLSearchParams({ name: h.name, sire: h.sire, dam: h.dam, date });
    try {
      classArchive.set(h, await fetchJSON(`/api/horse_class_archive?${query}`));
    } catch {
      // The primary history error remains visible if the archive has no match.
    }
  };
  let active = 0;
  const next = () => {
    if (!active && (!queue.length || !isCurrentRace(race))) raceExtrasRequests.delete(race);
    if (!queue.length || !isCurrentRace(race)) return;
    // Safkan penceresi açıkken kart karnelerini beklet: pencerenin TJK istekleri öne geçsin
    if (!document.getElementById('horseModal').classList.contains('hidden')) {
      if (!active) setTimeout(next, 800);
      return;
    }
    while (active < 3 && queue.length) {
      const h = queue.shift();
      active++;
      const isArab = (race.age_group || '').toLowerCase().includes('arap') ? '1' : '0';
      resolveHorseIdentity(race, h)
        .then(atId => {
          if (!isCurrentRace(race)) return;
          return fetchJSON(`/api/horse_history?lite=1&at_id=${encodeURIComponent(atId)}&weight=${h.weight}&dist=${race.distance_m}&arab=${isArab}`)
            .then(d => { d._dist = race.distance_m; if (!(STATE.extras[atId] || {})._full) STATE.extras[atId] = d; })
            .catch(async () => {
              await loadClassArchive(h);
              if (!(STATE.extras[atId] || {})._full) STATE.extras[atId] = { failed: true, failedAt: Date.now() };
            });
        }, () => isCurrentRace(race) ? loadClassArchive(h) : undefined)
        .finally(() => {
          active--;
          if (isCurrentRace(race)) paintHorseExtras(race, h);
          next();
        });
    }
  };
  next();
}

function paintHorseExtras(race, h) {
  const el = document.getElementById(`hx-${h.no}`);
  if (el) el.innerHTML = horseExtrasHTML(race, h);
  scheduleDistanceCompare(race);
}

// Sayı + yüzde: 'İlk 3: 12 (%30)' — tüm yarışlarında kaç kez
function cntPill(label, n, pct, strong) {
  return `<span class="${strong ? 'text-[#0F291E] font-extrabold' : 'text-[#44403C] font-bold'}">${label}: <span class="mono">${n || 0}</span> <span class="mono text-[10px] font-semibold opacity-80">(%${Math.round(pct || 0)})</span></span>`;
}

function pctPill(label, val, strong) {
  return `<span class="${strong ? 'text-[#0F291E] font-extrabold' : 'text-[#44403C] font-bold'}">${label} <span class="mono">%${val}</span></span>`;
}

function hpTrendHTML(hp) {
  if (!hp || hp.current == null) return '';
  const ch = hp.change_5 || 0;
  const arrow = ch > 0 ? `<span class="text-[#0F291E]">▲${ch}</span>` : (ch < 0 ? `<span class="text-[#7A1C1C]">▼${Math.abs(ch)}</span>` : '<span class="text-[#78716C]">=</span>');
  return `<span class="mono font-bold text-[#18181B]" title="Son 5 koşudaki HP değişimi">HP ${hp.current} ${arrow}</span>`;
}

function idmanDurumBadge(durum) {
  if (!durum) return '';
  const u = durum.toLocaleUpperCase('tr-TR');
  const cls = u.includes('ÇOK RAHAT') ? 'bg-[#0F291E] text-[#E6C762]'
            : u.includes('RAHAT') ? 'bg-[#1B4332]/15 text-[#0F291E] border border-[#1B4332]/30'
            : u.includes('ÇALIŞ') ? 'bg-[#F7F1E3] text-[#8C5A3C] border border-[#A67C37]/40'
            : 'bg-[#7A1C1C]/10 text-[#7A1C1C]';
  return `<span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold ${cls}">${durum}</span>`;
}

// İdman sıralaması (iyiden kötüye): önce son 400 m derecesi olanlar (hızlıdan yavaşa), sonra yalnız
// uzun mesafe temposu olanlar (200 m başına ortalama), en sonda idmanı olmayanlar
function idmanRanking(race) {
  return race.horses.map(h => ({ h, idm: idmanForHorse(race, h) || null })).sort((a, b) => {
    const g = x => !x.idm ? 2 : x.idm.son_400 ? 0 : x.idm.pace_200 ? 1 : 2;
    const v = x => !x.idm ? 0 : x.idm.son_400 || x.idm.pace_200 || 0;
    // Eşit derecede: daha rahat koşan (çok rahat < rahat < çalışarak), sonra daha yeni idman önde
    const effort = x => (x.idm && x.idm.durum_rank) || 9;
    const age = x => (x.idm && x.idm.days_before != null) ? x.idm.days_before : 999;
    return (g(a) - g(b)) || (v(a) - v(b)) || (effort(a) - effort(b)) || (age(a) - age(b)) || (a.h.no - b.h.no);
  });
}

function renderIdmanCard(race) {
  const el = document.getElementById('idmanCard');
  if (!el) return;
  if (!race.kosu_kodu) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const d = STATE.idman[race.kosu_kodu];
  const head = `<div class="flex items-center justify-between gap-2 mb-1.5">
      <span class="serif-title text-sm font-bold text-[#8C5A3C] uppercase">⏱️ İdman Sıralaması</span>
      <span class="text-[10px] text-[#57534E]">iyiden kötüye • son 400 m</span></div>`;
  if (!d) { el.innerHTML = head + '<div class="text-[11px] text-[#57534E]">⏳ İdmanlar yükleniyor…</div>'; return; }
  if (d.failed) { el.innerHTML = head + '<div class="text-[11px] text-[#7A1C1C]">TJK idman sayfası alınamadı; koşuyu yeniden açınca tekrar denenir.</div>'; return; }
  const rows = idmanRanking(race);
  let rank = 0;
  const best = rows.find(x => x.idm && x.idm.son_400 != null) || rows.find(x => x.idm);
  const bestHTML = best ? `
    <div onclick="openHorseModal(${best.h.no})" class="cursor-pointer flex items-center gap-2 mb-2 px-2.5 py-2 rounded-lg bg-[#0F291E] text-[#F9F6F0]">
      <span class="text-lg">🏆</span>
      <div class="min-w-0 flex-1">
        <div class="text-[9px] uppercase font-extrabold text-[#E6C762]">En iyi idman derecesini yapan</div>
        <div class="font-extrabold text-[13px] truncate">#${best.h.no} ${best.h.name}</div>
        <div class="text-[10px] text-[#F9F6F0]/85">${best.idm.tur || ''} ${best.idm.longest ? `${best.idm.longest.dist}m ${best.idm.longest.time}` : ''}${best.idm.galop_durumu ? ' • ' + best.idm.galop_durumu.toLocaleLowerCase('tr-TR') : ''}${best.idm.days_before != null ? ` • ${best.idm.days_before} gün önce` : ''}</div>
      </div>
      <div class="text-right flex-shrink-0">
        <div class="text-[9px] uppercase font-bold text-[#E6C762]">Son 400</div>
        <div class="mono font-extrabold text-lg">${best.idm.son_400 != null ? best.idm.son_400.toFixed(2) : '—'}</div>
      </div>
    </div>` : '';
  // KOŞUNUN ENLERİ: her ara mesafede en hızlı idman, en taze idman, rahat koşup en hızlı olan
  const withIdm = rows.filter(x => x.idm);
  const byDist = {};
  const nAt = {};
  withIdm.forEach(({ h, idm }) => (idm.splits || []).forEach(sp => {
    if (!sp.sec) return;
    nAt[sp.dist] = (nAt[sp.dist] || 0) + 1;
    const cur = byDist[sp.dist];
    if (!cur || sp.sec < cur.sec || (sp.sec === cur.sec && (idm.durum_rank || 9) < (cur.idm.durum_rank || 9))) byDist[sp.dist] = { h, idm, sec: sp.sec, time: sp.time };
  }));
  const dists = Object.keys(byDist).map(Number).sort((a, b) => a - b);
  const freshest = withIdm.filter(x => x.idm.days_before != null).sort((a, b) => a.idm.days_before - b.idm.days_before)[0];
  const relaxed = withIdm.filter(x => x.idm.durum_rank && x.idm.durum_rank <= 2 && x.idm.son_400 != null).sort((a, b) => a.idm.son_400 - b.idm.son_400)[0];
  const cell = (label, x, val, sub) => `<div onclick="openHorseModal(${x.h.no})" class="cursor-pointer rounded-lg border border-[#E2D3B0] bg-[#FBF6EA] px-2 py-1.5">
      <div class="text-[9px] uppercase font-extrabold text-[#8C5A3C]">${label}</div>
      <div class="text-[11px] font-bold text-[#18181B] truncate">#${x.h.no} ${x.h.name}</div>
      <div class="mono text-[11px] font-extrabold text-[#7A1C1C]">${val}${sub ? ` <span class="text-[9px] font-normal text-[#57534E]">${sub}</span>` : ''}</div>
    </div>`;
  const enler = withIdm.length ? `
    <div class="mb-2">
      <div class="text-[10px] font-extrabold uppercase text-[#0F291E] mb-1">🏅 Koşunun Enleri (idman)</div>
      <div class="grid grid-cols-2 gap-1.5">
        ${dists.map(dd => cell(`En hızlı ${dd} m`, byDist[dd], byDist[dd].time, [byDist[dd].idm.galop_durumu ? byDist[dd].idm.galop_durumu.toLocaleLowerCase('tr-TR') : '', nAt[dd] === 1 ? '(tek at)' : `(${nAt[dd]} at)`].filter(Boolean).join(' '))).join('')}
        ${relaxed && relaxed.h.no !== (best && best.h.no) ? cell('Rahat koşup en hızlı', relaxed, relaxed.idm.son_400.toFixed(2) + ' (son 400)', relaxed.idm.galop_durumu.toLocaleLowerCase('tr-TR')) : ''}
        ${freshest ? cell('En taze idman', freshest, freshest.idm.days_before + ' gün önce', freshest.idm.tur || '') : ''}
      </div>
    </div>` : '';
  el.innerHTML = head + bestHTML + enler + `
    <div class="overflow-x-auto -mx-1"><table class="w-full text-[11px] whitespace-nowrap">
      <thead><tr class="text-[9px] uppercase text-[#8C5A3C] font-extrabold border-b border-[#D8D2C5]">
        <th class="text-left pb-1 px-1">Sıra</th><th class="text-left pb-1 px-1">At</th><th class="text-right pb-1 px-1">Son 400</th>
        <th class="text-left pb-1 px-1">Tür / derece</th><th class="text-left pb-1 px-1">Durum</th><th class="text-right pb-1 px-1">Tarih</th>
      </tr></thead>
      <tbody class="divide-y divide-[#E8E3D8]">
        ${rows.map(({ h, idm }) => {
          if (!idm) return `<tr onclick="openHorseModal(${h.no})" class="cursor-pointer text-[#A8A29E]"><td class="py-1 px-1">—</td><td class="py-1 px-1 font-bold">#${h.no} ${h.name}</td><td colspan="4" class="py-1 px-1">kayıtlı idmanı yok</td></tr>`;
          rank += 1;
          const old = idm.days_before != null && idm.days_before > 21;
          const longest = idm.longest ? `${idm.longest.dist}m ${idm.longest.time}` : '';
          return `<tr onclick="openHorseModal(${h.no})" class="cursor-pointer ${old ? 'opacity-60' : ''}">
            <td class="py-1 px-1 mono font-extrabold ${rank === 1 ? 'text-[#7A1C1C]' : 'text-[#0F291E]'}">${rank}.</td>
            <td class="py-1 px-1 font-bold text-[#18181B]">#${h.no} ${h.name}</td>
            <td class="py-1 px-1 mono text-right font-extrabold ${rank === 1 ? 'text-[#7A1C1C]' : 'text-[#18181B]'}">${idm.son_400 != null ? idm.son_400.toFixed(2) : `<span class="text-[9px] font-normal text-[#57534E]" title="Son 400 yok: 200 m başına ortalama">~${idm.pace_200}/200</span>`}</td>
            <td class="py-1 px-1"><span class="font-bold text-[#8C5A3C]">${idm.tur || ''}</span> <span class="mono text-[10px] text-[#57534E]">${longest}</span></td>
            <td class="py-1 px-1">${idmanDurumBadge(idm.galop_durumu)}</td>
            <td class="py-1 px-1 mono text-right text-[10px] text-[#57534E]">${idm.days_before != null ? idm.days_before + ' gün önce' : (idm.tarih || '')}</td>
          </tr>`;
        }).join('')}
      </tbody></table></div>
    <div class="text-[9px] text-[#78716C] mt-1">Sıra: son 400 m derecesi (küçük = hızlı); eşit derecede daha rahat koşan, sonra daha yeni idman önde (aynı dereceyi "çok rahat" koşmak "çalışarak" koşmaktan değerlidir). 21 günden eski idmanlar soluk gösterilir. Ata dokununca ayrıntı açılır.</div>`;
}

function idmanSplitsText(row) {
  return (row.splits || []).map(x => `<span class="mono">${x.dist}m ${x.time}</span>`).join(' • ');
}

// ---------------- PİST TERCİHİ ----------------
const SURF_VERB = { 'Kum': ['Kumu', '🏜️'], 'Çim': ['Çimi', '🌱'], 'Sentetik': ['Sentetiği', '⚡'] };

function surfacePrefChip(sn, p, isToday) {
  const [acc, icon] = SURF_VERB[sn];
  let text, cls;
  if (p.verdict === 'loves') { text = `${acc} sever`; cls = 'bg-[#0F291E] text-[#E6C762]'; }
  else if (p.verdict === 'dislikes') { text = `${acc} sevmez`; cls = 'bg-[#7A1C1C] text-white'; }
  else if (p.verdict === 'neutral') { text = `${sn}: nötr`; cls = 'bg-[#EFECE4] text-[#44403C] border border-[#D8D2C5]'; }
  else if (p.verdict === 'few') { text = `${sn}: az koşmuş (${p.starts})`; cls = 'bg-[#F7F1E3] text-[#8C5A3C] border border-[#A67C37]/40'; }
  else { text = `${sn}ta hiç koşmamış`.replace('Kumta', 'Kumda').replace('Çimta', 'Çimde').replace('Sentetikta', 'Sentetikte'); cls = 'bg-[#F7F1E3] text-[#8C5A3C] border border-[#A67C37]/40'; }
  const stat = p.starts ? ` <span class="opacity-80 mono">${p.starts}K • İlk3 %${p.top3_pct}</span>` : '';
  return `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${cls} ${isToday ? 'ring-2 ring-[#A67C37]' : ''}" title="${sn} pist: ${p.starts} koşu, birincilik %${p.win_pct}, İlk 3 %${p.top3_pct}">${icon} ${text}${stat}${isToday ? ' • BUGÜN' : ''}</span>`;
}

function surfacePrefLine(race, ex) {
  const sp = ex && ex.surface_pref;
  if (!sp) return '';
  const today = raceSurfaceName(race);
  const chips = [];
  if (sp[today]) chips.push(surfacePrefChip(today, sp[today], true));
  ['Kum', 'Çim', 'Sentetik'].filter(k => k !== today && sp[k] && (sp[k].verdict === 'loves' || sp[k].verdict === 'dislikes'))
    .forEach(k => chips.push(surfacePrefChip(k, sp[k], false)));
  return chips.length ? `<div class="flex items-center gap-1 flex-wrap mt-1 pt-1 border-t border-[#E8E3D8]"><span class="text-[9px] font-extrabold text-[#8C5A3C] uppercase mr-0.5">Pist</span>${chips.join('')}</div>` : '';
}

function horseExtrasHTML(race, h) {
  const ex = h.at_id ? STATE.extras[h.at_id] : null;
  let karne;
  if (!h.at_id) {
    karne = STATE.program.degraded
      ? '<span class="text-[#7A1C1C]">⚠️ Yedek mod: TJK şu an kapalı, karne birazdan gelecek</span>'
      : '<span class="text-[#78716C]">Karne: TJK kimliği yok</span>';
  } else if (!ex || (ex.failed && needsFetch(ex))) {
    karne = '<span class="text-[#78716C]">⏳ Derece karnesi yükleniyor…</span>';
  } else if (ex.failed || !ex.career_stats) {
    karne = '<span class="text-[#78716C]">Karne alınamadı (TJK yanıt vermedi) — koşuyu yeniden açınca tekrar denenir</span>';
  } else {
    const c = ex.career_stats;
    karne = c.starts ? `
      <span class="text-[9px] font-extrabold text-[#8C5A3C] uppercase">Karne</span>
      <span class="mono font-bold text-[#18181B]">${c.starts} yarış</span>
      ${cntPill('1.', c.w1, c.win_pct, true)}
      ${cntPill('İlk 3', (c.w1 || 0) + (c.w2 || 0) + (c.w3 || 0), c.top3_pct, true)}
      ${cntPill('İlk 5', (c.w1 || 0) + (c.w2 || 0) + (c.w3 || 0) + (c.w4 || 0) + (c.w5 || 0), c.top5_pct)}
      <span class="text-[10px] text-[#78716C] mono">2.: ${c.w2 || 0} • 3.: ${c.w3 || 0}</span>
      ${hpTrendHTML(ex.hp_history)}
    ` : '<span class="text-[#78716C]">İlk koşusu — karne yok</span>';
  }

  const idm = idmanForHorse(race, h);
  let idman;
  if (!race.kosu_kodu) {
    idman = '';
  } else if (idm === undefined) {
    idman = '<span class="text-[#78716C]">⏳ İdman bilgisi yükleniyor…</span>';
  } else if (idm === null) {
    idman = '<span class="text-[#78716C]">Bu koşu için kayıtlı idmanı yok</span>';
  } else {
    const ago = idm.days_before != null ? ` <span class="text-[#57534E]">(${idm.days_before} gün önce)</span>` : '';
    const fastest = idm.son_400_rank === 1 ? '<span class="px-1.5 py-0.5 rounded bg-[#7A1C1C] text-white text-[9px] font-bold">EN HIZLI SON 400</span>' : '';
    idman = `
      <span class="text-[9px] font-extrabold text-[#0F291E] uppercase">İdman</span>
      <span class="font-bold text-[#18181B]">${idm.tarih ? idm.tarih.split('.').slice(0, 2).map(x => x.padStart(2, '0')).join('.') : ''}${ago}</span>
      <span class="font-bold text-[#8C5A3C]">${idm.tur || ''}</span>
      ${idmanSplitsText(idm)} ${idmanDurumBadge(idm.galop_durumu)} ${fastest}
    `;
  }
  const es = ex && !ex.failed && ex.earnings_summary;
  const tl = v => (v || 0).toLocaleString('tr-TR') + ' TL';
  const earnLine = es && (es.total || es.this_year) ? `
    <div class="flex items-center gap-x-2 gap-y-0.5 flex-wrap mt-1 pt-1 border-t border-[#E8E3D8]">
      <span class="text-[9px] font-extrabold text-[#8C5A3C] uppercase">Kazanç</span>
      <span class="mono"><span class="text-[#57534E]">${es.year}:</span> <strong class="text-[#0F291E]">${tl(es.this_year)}</strong></span>
      ${es.last_year ? `<span class="mono text-[#57534E]">${+es.year - 1}: ${tl(es.last_year)}</span>` : ''}
      <span class="mono"><span class="text-[#57534E]">Toplam:</span> <strong class="text-[#18181B]">${tl(es.total)}</strong></span>
    </div>` : '';
  const sf = seasonFlag(h);
  const seasonLine = sf ? `<div class="mt-1 pt-1 border-t border-[#E8E3D8] font-bold ${sf.type === 'weak' ? 'text-[#7A1C1C]' : 'text-[#0F291E]'}">${sf.text}</div>` : '';
  return `
    <div class="flex items-center gap-x-2 gap-y-0.5 flex-wrap">${karne}</div>
    ${earnLine}
    ${surfacePrefLine(race, ex)}
    ${idman ? `<div class="flex items-center gap-x-2 gap-y-0.5 flex-wrap mt-1 pt-1 border-t border-[#E8E3D8]">${idman}</div>` : ''}
    ${seasonLine}
  `;
}

// ---------------- MEVSİM ve KİLO UYARILARI ----------------
const SEASON_BY_MONTH = { 12: 'Kış', 1: 'Kış', 2: 'Kış', 3: 'İlkbahar', 4: 'İlkbahar', 5: 'İlkbahar',
                          6: 'Yaz', 7: 'Yaz', 8: 'Yaz', 9: 'Sonbahar', 10: 'Sonbahar', 11: 'Sonbahar' };
const SEASON_LOC = { 'Kış': 'Kışın', 'İlkbahar': 'İlkbaharda', 'Yaz': 'Yazın', 'Sonbahar': 'Sonbaharda' };

function raceSeason() {
  const m = parseInt(((STATE.program && STATE.program.date) || '').split('/')[1], 10);
  return SEASON_BY_MONTH[m] || null;
}

// Atın bu mevsimdeki başarısı diğer mevsimlerden belirgin farklı mı?
function seasonFlag(h) {
  const ex = h.at_id ? STATE.extras[h.at_id] : null;
  const rows = ex && ex.breakdowns && ex.breakdowns.season;
  const cur = raceSeason();
  if (!rows || !cur) return null;
  const c = rows.find(r => r.label === cur);
  const others = rows.filter(r => r.label !== cur);
  const oStarts = others.reduce((a, r) => a + r.starts, 0);
  if (!c || c.starts < 3 || oStarts < 4) return null;
  const top3 = r => r.w1 + r.w2 + r.w3;
  const oTop3 = Math.round(others.reduce((a, r) => a + top3(r), 0) / oStarts * 1000) / 10;
  const best = others.filter(r => r.starts >= 3).sort((a, b) => (b.w1 - a.w1) || (b.top3_pct - a.top3_pct))[0];
  const winlessHere = c.w1 === 0 && c.starts >= 4 && best && best.w1 >= 2;
  if (winlessHere || oTop3 - c.top3_pct >= 20) {
    return { type: 'weak', no: h.no, name: h.name,
      text: `⚠️ MEVSİM ZAAFI: ${SEASON_LOC[cur]} ${c.starts} koşuda ${c.w1} galibiyet (İlk 3 %${c.top3_pct})` +
            (best ? ` — ${SEASON_LOC[best.label]} ${best.starts} koşuda ${best.w1} galibiyet (İlk 3 %${best.top3_pct})` : ` — diğer mevsimlerde İlk 3 %${oTop3}`) };
  }
  if (c.top3_pct - oTop3 >= 20 && c.w1 >= 1) {
    return { type: 'strong', no: h.no, name: h.name,
      text: `🌤️ MEVSİM ATI: ${SEASON_LOC[cur]} ${c.starts} koşuda ${c.w1} galibiyet (İlk 3 %${c.top3_pct}) — diğer mevsimlerde İlk 3 %${oTop3}` };
  }
  return null;
}

// ---------------- APRANTİ (JOKEY YAMAĞI) ----------------
function apprenticeHTML(h) {
  const a = h.apprentice;
  if (!a) return '';
  const cls = a.class ? `${a.class}${a.career_wins != null ? ` • ${a.career_wins} galibiyet` : ''}` : 'sınıf hesaplanıyor';
  let note;
  if (a.y_allowance_kg) note = `${a.y_race} koşusu: ${a.y_allowance_kg} kg indirim`;
  else if (a.eligible) note = 'bu koşuda apranti indirimi var';
  else note = 'bu koşu türünde apranti indirimi yok';
  return `<div class="text-[10px] mt-0.5 flex items-center gap-1 flex-wrap" title="Jokey yamağı (apranti). Yamak sınıfı toplam galibiyete göre: Y0 hiç kazanmamış, Y1 1–79, Y2 80–159, Y3 160–209. Bültendeki kilo indirim düşülmüş kilodur.">
    <span class="px-1.5 py-0.5 rounded bg-[#8C5A3C] text-white text-[9px] font-extrabold">APRANTİ</span>
    <span class="font-bold text-[#8C5A3C]">${cls}</span>
    <span class="${a.eligible ? 'text-[#0F291E] font-semibold' : 'text-[#78716C]'}">• ${note}</span>
  </div>`;
}

// ---------------- JOKEY ORTALAMALARI ----------------
function jockeyLineHTML(h, compact) {
  const js = h.jockey_stats;
  const y = js && js.year;
  if (!y || !y.starts) {
    return apprenticeHTML(h) + ((STATE.program && STATE.program.jockeys_pending && h.jokey_id)
      ? `<div class="text-[10px] text-[#78716C] mt-0.5">🏇 Jokey istatistiği hazırlanıyor… (↻ ile güncelleyin)</div>` : '');
  }
  const c = js.city;
  const rc = js.recent;
  const strong = !!(rc && rc.form);   // son 10 koşuda en az 1 galibiyet ve 5 tabela
  const weak = rc && rc.n >= 10 && rc.wins === 0 && rc.tabela <= 2;
  const tone = strong ? 'text-[#0F291E] font-extrabold' : weak ? 'text-[#7A1C1C] font-bold' : 'text-[#44403C] font-bold';
  const c2 = js.city_two_years;
  const city = c2 && c2.starts
    ? ` • ${cityIn(STATE.program.city_name)} son 2 yıl <span class="mono">%${c2.win_pct}</span> <span class="opacity-70">(${c2.starts}K)</span>`
    : (c && c.starts ? ` • ${cityIn(STATE.program.city_name)} <span class="mono">%${c.win_pct}</span> <span class="opacity-70">(${c.starts}K)</span>` : '');
  const badges = (js.elite ? ' <span class="px-1 rounded bg-[#A67C37] text-white text-[9px] font-extrabold" title="Son 2 yıl düzeltilmiş birincilik oranı %' + js.win_adj2 + '">HER YERDE ETKİLİ</span>' : '')
    + (js.city_strong && !js.elite ? ` <span class="px-1 rounded bg-[#0F291E] text-[#F9F6F0] text-[9px] font-extrabold" title="${STATE.program.city_name}: son 2 yıl düzeltilmiş %${js.city_win_adj2}">BU İLDE ETKİLİ</span>` : '')
    + (js.city_weak ? ` <span class="px-1 rounded bg-[#7A1C1C] text-white text-[9px] font-extrabold" title="${STATE.program.city_name}: %${js.city_win_adj2}, genelde %${js.win_adj2}">BU İLDE ZAYIF</span>` : '');
  const recent = rc && rc.n ? ` • <span class="${strong ? 'text-[#0F291E] font-extrabold' : 'text-[#44403C] font-bold'} underline decoration-dotted">Son ${rc.n}: ${rc.wins} galibiyet, ${rc.tabela} tabela</span>` : '';
  return apprenticeHTML(h) + `<div onclick="event.stopPropagation(); openJockeyModal(${h.no})" class="cursor-pointer text-[10px] mt-0.5 ${compact ? '' : 'leading-snug'}" title="Jokeyin son koşularını görmek için dokunun">
    🏇 <span class="${tone}">Jokey ${js.year_label}: <span class="mono">%${y.win_pct}</span> 1. • İlk3 <span class="mono">%${y.top3_pct}</span></span>
    <span class="text-[#57534E]">(${y.starts} koşu)${city}</span>${recent}${strong ? ' <span class="px-1 rounded bg-[#0F291E] text-[#E6C762] text-[9px] font-extrabold">FORMDA JOKEY</span>' : ''}${badges}</div>`;
}

// ---------------- ANTRENÖR: genel ve bu ildeki başarı (son 2 yıl) ----------------
// Türkçe bulunma eki: Antalya'da, İzmir'de, Şanlıurfa'da, Elazığ'da
function cityIn(name) {
  const n = (name || '').toLocaleLowerCase('tr-TR');
  const vowels = n.match(/[aeıioöuü]/g) || ['e'];
  const back = 'aıou'.includes(vowels[vowels.length - 1]);
  const hard = 'çfhkpsşt'.includes(n.slice(-1));
  return `${name}'${hard ? 't' : 'd'}${back ? 'a' : 'e'}`;
}

function trainerLineHTML(race, h) {
  const t = race._trainers && race._trainers.horses.find(x => x.no === h.no);
  const st = t && t.stats;
  if (!st || !st.two_years) return '';
  const c2 = st.city_two_years;
  const badge = st.city_strong ? ' <span class="px-1 rounded bg-[#0F291E] text-[#F9F6F0] text-[9px] font-extrabold">BU İLDE ETKİLİ</span>'
    : st.city_weak ? ' <span class="px-1 rounded bg-[#7A1C1C] text-white text-[9px] font-extrabold">BU İLDE GALİBİYETSİZ</span>' : '';
  return `<div class="text-[10px] mt-0.5 text-[#44403C]">🎓 <span class="font-bold">Antrenör ${h.trainer || t.trainer}:</span>
    son 2 yıl <span class="mono">%${st.two_years.win_pct}</span> <span class="opacity-70">(${st.two_years.starts}K)</span>${c2 && c2.starts ? ` • ${cityIn(STATE.program.city_name)} <span class="mono">%${c2.win_pct}</span> <span class="opacity-70">(${c2.starts}K)</span>` : ''}${badge}</div>`;
}

function loadRaceTrainers(race) {
  if (race._trainers || race._trnLoading || !race.horses.some(h => h.trainer_id)) return;
  race._trnLoading = true;
  const p = STATE.program;
  fetchJSON(`/api/race_trainers?date=${encodeURIComponent(p.date)}&city_id=${encodeURIComponent(p.city_id)}&race_no=${race.race_no}`)
    .then(d => { race._trainers = d; }).catch(() => {})
    .finally(() => {
      race._trnLoading = false;
      if (!isCurrentRace(race)) return;
      race.horses.forEach(h => { const el = document.getElementById(`trn-${h.no}`); if (el) el.innerHTML = trainerLineHTML(race, h); });
    });
}

function openJockeyModal(horseNo, loaded) {
  const race = STATE.program.races[STATE.currentRaceIndex];
  const h = race && race.horses.find(x => x.no === horseNo);
  const js = h && h.jockey_stats;
  if (!js) return;
  const rc = Object.assign({ rides: [], n: 0, wins: 0, tabela: 0, top3: 0 }, js.recent || {}, loaded || {});
  if (!loaded && h.jokey_id) {
    // Son 10 koşu listesi bülten yanıtında taşınmaz (boyut): pencere açılınca istenir
    fetchJSON(`/api/jockey_recent?jokey_id=${h.jokey_id}&year=${encodeURIComponent(js.year_label || '')}`)
      .then(d => { if (!document.getElementById('jockeyModal').classList.contains('hidden')) openJockeyModal(horseNo, d); })
      .catch(() => {});
  }
  const y = js.year || {};
  const pos = r => {
    if (!r.sira) return '<span class="text-[#78716C]">-</span>';
    const cls = r.sira === 1 ? 'bg-[#0F291E] text-[#E6C762]' : r.sira <= 3 ? 'bg-[#A67C37] text-white' : r.sira <= 5 ? 'bg-[#EFECE4] text-[#18181B] border border-[#D8D2C5]' : 'text-[#78716C]';
    return `<span class="inline-block min-w-[22px] text-center px-1 rounded font-extrabold ${cls}">${r.sira}</span>`;
  };
  document.getElementById('jockeyModalContent').innerHTML = `
    <div class="flex items-start justify-between gap-2 mb-2">
      <div>
        <h3 class="serif-title text-lg font-bold text-[#0F291E]">🏇 ${h.jockey}</h3>
        <p class="text-[11px] text-[#57534E]">#${h.no} ${h.name} • ${js.year_label}: ${y.starts || 0} koşu, %${y.win_pct ?? 0} birincilik, %${y.top3_pct ?? 0} ilk 3</p>
        ${apprenticeHTML(h)}
      </div>
      <button onclick="closeJockeyModal()" class="w-8 h-8 rounded-full bg-[#E8E3D8] text-[#18181B] font-bold">✕</button>
    </div>
    <div class="grid grid-cols-3 gap-2 mb-3 text-center">
      <div class="${rc.form ? 'bg-[#0F291E] text-[#F9F6F0]' : 'bg-white border border-[#D8D2C5]'} rounded-lg p-2">
        <div class="text-[9px] font-bold ${rc.form ? 'text-[#D4AF37]' : 'text-[#57534E]'}">SON ${rc.n} KOŞU</div>
        <div class="text-sm font-extrabold">${rc.form ? 'FORMDA' : 'Formda değil'}</div>
      </div>
      <div class="bg-white border border-[#D8D2C5] rounded-lg p-2"><div class="text-[9px] text-[#57534E] font-bold">GALİBİYET</div><div class="text-base font-extrabold mono text-[#0F291E]">${rc.wins}</div></div>
      <div class="bg-white border border-[#D8D2C5] rounded-lg p-2"><div class="text-[9px] text-[#57534E] font-bold">TABELA (İLK 5)</div><div class="text-base font-extrabold mono text-[#8C5A3C]">${rc.tabela}</div></div>
    </div>
    <p class="text-[10px] text-[#57534E] mb-2">Formda jokey: son 10 koşuda en az 1 galibiyet ve en az 5 tabela (galibiyet dahil ilk 5).</p>
    ${rc.rides.length ? `
      <div class="overflow-x-auto -mx-1">
        <table class="w-full text-[11px] whitespace-nowrap">
          <thead><tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase">
            <th class="pb-1 px-1 text-left">Tarih</th><th class="pb-1 px-1 text-left">At</th><th class="pb-1 px-1 text-left">Şehir</th>
            <th class="pb-1 px-1 text-right">Msf/Pist</th><th class="pb-1 px-1 text-center">Sıra</th><th class="pb-1 px-1 text-right">Gny</th><th class="pb-1 px-1 text-left">Koşu</th>
          </tr></thead>
          <tbody class="divide-y divide-[#E8E3D8]">
            ${rc.rides.map(r => `<tr>
              <td class="py-1 px-1 mono">${r.tarih.slice(0, 5)}</td>
              <td class="py-1 px-1 font-bold text-[#18181B]">${r.at}</td>
              <td class="py-1 px-1">${r.sehir}</td>
              <td class="py-1 px-1 text-right mono text-[10px]">${r.msf} ${r.pist.split(':')[0]}</td>
              <td class="py-1 px-1 text-center mono">${pos(r)}</td>
              <td class="py-1 px-1 text-right mono">${r.gny || '-'}</td>
              <td class="py-1 px-1 text-[10px] text-[#57534E]">${r.kosu_no}. ${r.kcins}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>` : `<div class="text-xs text-[#78716C] py-2 text-center">${loaded ? 'Son koşu bilgisi alınamadı.' : '⏳ Son 10 koşu getiriliyor...'}</div>`}
  `;
  document.getElementById('jockeyModal').classList.remove('hidden');
}

function closeJockeyModal() {
  document.getElementById('jockeyModal').classList.add('hidden');
}

function jockeyModalHTML(h) {
  const js = h.jockey_stats;
  const y = js && js.year;
  if (!y || !y.starts) return '';
  const row = (lbl, b) => b && b.starts ? `<div class="mono text-[10px] text-[#44403C]">${lbl}: ${b.starts}K • ${b.w1}-${b.w2}-${b.w3} • 1. %${b.win_pct} • İlk3 %${b.top3_pct}</div>` : '';
  return `<div class="mt-0.5">${row(js.year_label, y)}${row(STATE.program.city_name, js.city)}</div>`;
}

function weightBadgeHTML(h) {
  const hf = h.hp_weight && h.hp_weight.flag;
  const hpBadge = hf ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold ${hf.type === 'light' ? 'bg-[#A67C37] text-white' : 'bg-[#7A1C1C]/15 text-[#7A1C1C] border border-[#7A1C1C]/30'}" title="${hf.text}">📐 PUANA GÖRE ${hf.kg > 0 ? '+' : ''}${hf.kg}kg</span>` : '';
  const f = h.weight_flag;
  if (!f) return hpBadge;
  const light = f.type === 'light';
  const cls = light ? 'bg-[#0F291E] text-[#E6C762]' : 'bg-[#7A1C1C] text-white';
  return `<span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold ${cls}" title="${f.text}">⚖️ ${light ? 'HAFİF' : 'AĞIR'} ${f.diff > 0 ? '+' : ''}${f.diff}kg${f.alone ? ' • TEK' : ''}</span>${hpBadge}`;
}

function renderRaceWarnings(race) {
  const el = document.getElementById('raceWarnings');
  if (!el) return;
  const wm = race.weight_margin || { flags: [] };
  const hw = race.hp_weight || { flags: [] };
  const season = race.horses.map(seasonFlag).filter(Boolean);
  const todaySurf = raceSurfaceName(race);
  const surfFlags = race.horses.map(h => {
    const p = h.at_id && STATE.extras[h.at_id] && STATE.extras[h.at_id].surface_pref && STATE.extras[h.at_id].surface_pref[todaySurf];
    return p && (p.verdict === 'loves' || p.verdict === 'dislikes') ? { no: h.no, name: h.name, p } : null;
  }).filter(Boolean).sort((a, b) => (a.p.verdict === 'loves' ? 0 : 1) - (b.p.verdict === 'loves' ? 0 : 1));
  const pending = race.horses.filter(h => h.at_id && !STATE.extras[h.at_id]).length;
  if (!wm.flags.length && !season.length && !hw.flags.length && !surfFlags.length) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  const isHandikap = /handikap/i.test(race.condition || '');
  const item = (no, html, tone) => `
    <div onclick="openHorseModal(${no})" class="cursor-pointer flex items-start gap-2 text-[11px] py-1 border-t border-[#E8E3D8] first:border-t-0">
      <span class="mono font-extrabold ${tone} w-7 flex-shrink-0">#${no}</span><span class="text-[#18181B] leading-snug">${html}</span>
    </div>`;
  el.innerHTML = `
    <div class="flex items-center justify-between mb-1.5">
      <span class="serif-title text-sm font-bold text-[#7A1C1C] uppercase">⚠️ Başhandikapçı Uyarıları</span>
      ${pending ? `<span class="text-[10px] text-[#57534E]">⏳ mevsim karnesi: ${pending} at</span>` : `<span class="text-[10px] text-[#57534E]">${raceSeason() || ''} koşusu</span>`}
    </div>
    ${wm.flags.length ? `
      <div class="mb-1.5">
        <div class="text-[9px] font-extrabold text-[#8C5A3C] uppercase">Kilo Marjı • ortanca ${wm.median} kg • aralık ${wm.min}–${wm.max} kg (${wm.spread} kg)</div>
        ${wm.flags.map(f => item(f.no, `<strong>${f.name}</strong> — ${f.text.replace(/^⚖️ /, '')}`, f.type === 'light' ? 'text-[#0F291E]' : 'text-[#7A1C1C]')).join('')}
        ${isHandikap ? '<div class="text-[9px] text-[#78716C] mt-0.5">Not: Handikap koşusunda kilolar handikap puanına göre verilir; hafif kilo genelde düşük puanı da gösterir.</div>' : ''}
      </div>` : ''}
    ${hw.flags.length ? `
      <div class="mb-1.5">
        <div class="text-[9px] font-extrabold text-[#8C5A3C] uppercase">Handikap Puanına Göre Kilo ${hw.used_fit ? `• bu koşuda 1 kg ≈ ${hw.hp_per_kg} HP (uyum %${Math.round(hw.r2 * 100)})` : '• şartlı koşu: puanı yüksek, kilosu hafif atlar'}</div>
        ${hw.flags.map(f => item(f.no, `<strong>${f.name}</strong> — ${f.text.replace(/^⚖️ /, '')}`, f.type === 'light' ? 'text-[#0F291E]' : 'text-[#7A1C1C]')).join('')}
      </div>` : ''}
    ${surfFlags.length ? `
      <div class="mb-1.5">
        <div class="text-[9px] font-extrabold text-[#8C5A3C] uppercase">Bugünkü Pist (${todaySurf}) Uyumu</div>
        ${surfFlags.map(f => item(f.no, `<strong>${f.name}</strong> — ${SURF_VERB[todaySurf][0]} ${f.p.verdict === 'loves' ? 'sever' : 'sevmez'}: ${f.p.starts} koşuda ${f.p.w1} galibiyet, İlk 3 %${f.p.top3_pct}`, f.p.verdict === 'loves' ? 'text-[#0F291E]' : 'text-[#7A1C1C]')).join('')}
      </div>` : ''}
    ${season.length ? `
      <div>
        <div class="text-[9px] font-extrabold text-[#8C5A3C] uppercase">Mevsim Başarısı</div>
        ${season.map(f => item(f.no, `<strong>${f.name}</strong> — ${f.text.replace(/^(⚠️|🌤️) /, '')}`, f.type === 'weak' ? 'text-[#7A1C1C]' : 'text-[#0F291E]')).join('')}
      </div>` : ''}
  `;
}

// ---------------- AYNI MESAFE, FARKLI İLLER: koşudaki atların dereceleri ----------------
let DIST_CMP_TIMER = null;
function scheduleDistanceCompare(race) {
  clearTimeout(DIST_CMP_TIMER);
  DIST_CMP_TIMER = setTimeout(() => { if (isCurrentRace(race)) { renderDistanceCompare(race); renderRaceWarnings(race); renderClassCard(race); } }, 150);
}

function raceSurfaceName(race) {
  const s = race.surface || '';
  return s.includes('Çim') ? 'Çim' : s.includes('Sentetik') ? 'Sentetik' : 'Kum';
}

function renderDistanceCompare(race) {
  const el = document.getElementById('distanceCompare');
  if (!el) return;
  const surf = raceSurfaceName(race);
  const rows = [];
  const cities = new Map();
  race.horses.forEach(h => {
    const ex = h.at_id ? STATE.extras[h.at_id] : null;
    const grp = ex && (ex.distance_city_times || []).find(g => g.msf === race.distance_m && g.surface === surf);
    if (grp) grp.cities.forEach(c => cities.set(c.city, (cities.get(c.city) || 0) + c.count));
    rows.push({ h, grp, loaded: !!ex || !h.at_id });
  });
  const cityList = [...cities.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]);
  // Her il sütununda en hızlı dereceyi vurgula
  const bestBy = {};
  cityList.forEach(c => {
    rows.forEach(r => {
      const cell = r.grp && r.grp.cities.find(x => x.city === c);
      if (cell && (bestBy[c] == null || cell.best_sec < bestBy[c])) bestBy[c] = cell.best_sec;
    });
  });
  const overallBest = r => r.grp ? Math.min(...r.grp.cities.map(c => c.best_sec)) : Infinity;
  rows.sort((a, b) => overallBest(a) - overallBest(b));
  const pending = rows.filter(r => !r.loaded).length;
  el.innerHTML = `
    <div class="flex items-start justify-between gap-2 mb-1">
      <h3 class="serif-title text-base font-bold text-[#0F291E] uppercase">📏 ${race.distance_m}m ${surf}: İl İl Dereceler</h3>
      ${pending ? `<span class="text-[10px] text-[#57534E] whitespace-nowrap">⏳ ${pending} at yükleniyor</span>` : ''}
    </div>
    <p class="text-[11px] text-[#57534E] mb-3">Koşudaki atların bugünkü mesafe ve pistte, farklı hipodromlarda koştuğu en iyi dereceler (parantezde koşu sayısı) ve o dereceyi yaptığı kilo; <span class="text-[#7A1C1C] font-bold">+</span> bugün daha ağır, <span class="text-[#0F291E] font-bold">−</span> daha hafif. Sütundaki en hızlı derece vurgulanır.</p>
    ${cityList.length ? `
      <div class="overflow-x-auto -mx-1">
        <table class="w-full text-[11px] whitespace-nowrap mono">
          <thead><tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase font-sans">
            <th class="pb-1.5 px-1 text-left">Safkan</th>
            ${cityList.map(c => `<th class="pb-1.5 px-1 text-right">${c}</th>`).join('')}
          </tr></thead>
          <tbody class="divide-y divide-[#E8E3D8]">
            ${rows.map(r => `
              <tr onclick="openHorseModal(${r.h.no})" class="cursor-pointer hover:bg-[#F6F3EC]">
                <td class="py-1.5 px-1 font-sans font-bold text-[#18181B]">#${r.h.no} ${r.h.name}<div class="text-[9px] font-semibold text-[#57534E]">bugün ${r.h.weight} kg</div></td>
                ${cityList.map(c => {
                  const cell = r.grp && r.grp.cities.find(x => x.city === c);
                  if (!cell) return `<td class="py-1.5 px-1 text-right text-[#C8C1B2]">${r.loaded ? '—' : '…'}</td>`;
                  const top = Math.abs(cell.best_sec - bestBy[c]) < 0.001;
                  return `<td class="py-1.5 px-1 text-right ${top ? 'font-extrabold text-[#7A1C1C]' : 'font-semibold text-[#18181B]'}" title="En iyi: ${cell.best_date} • ${cell.best_sira}. • ${cell.best_pd} | Ortalama ${cell.avg}">${cell.best}<span class="text-[9px] text-[#78716C]"> (${cell.count})</span>${cell.best_kg ? `<div class="text-[9px] font-normal text-[#57534E]">${cell.best_kg} kg${kgDiffHTML(cell.best_kg, r.h.weight)}</div>` : ''}</td>`;
                }).join('')}
              </tr>`).join('')}
          </tbody>
        </table>
      </div>` : `<div class="text-xs text-[#78716C]">${pending ? 'Safkan karneleri yükleniyor…' : `Koşudaki atların ${race.distance_m}m ${surf} pistte kayıtlı derecesi yok.`}</div>`}
  `;
}

function renderPaceAndSimulationView(race) {
  const ps = race.pace_scenario;
  document.getElementById('paceScenarioCard').innerHTML = `
    <div class="flex items-center justify-between mb-2">
      <span class="serif-title text-base font-bold text-[#0F291E] uppercase">⏱️ KOŞU GİDİŞATI &amp; TEMPO ANALİZİ</span>
      <span class="px-2 py-0.5 rounded bg-[#7A1C1C]/10 text-[#7A1C1C] border border-[#7A1C1C]/30 text-[11px] font-bold">${ps.type}</span>
    </div>
    <p class="text-xs text-[#44403C] leading-relaxed mb-3 font-medium">${ps.description}</p>
    <div class="grid grid-cols-3 gap-2 text-center">
      <div class="p-2 rounded-lg bg-[#FAF8F3] border border-[#7A1C1C]/30">
        <div class="text-xs font-extrabold text-[#7A1C1C] mono">${ps.counts.E} Safkan</div>
        <div class="text-[10px] text-[#57534E] font-semibold">Kaçak / Önde (E)</div>
      </div>
      <div class="p-2 rounded-lg bg-[#FAF8F3] border border-[#0F291E]/30">
        <div class="text-xs font-extrabold text-[#0F291E] mono">${ps.counts.P} Safkan</div>
        <div class="text-[10px] text-[#57534E] font-semibold">Takipçi (P)</div>
      </div>
      <div class="p-2 rounded-lg bg-[#FAF8F3] border border-[#8C5A3C]/40">
        <div class="text-xs font-extrabold text-[#8C5A3C] mono">${ps.counts.S} Safkan</div>
        <div class="text-[10px] text-[#57534E] font-semibold">Son Düzlükçü (S)</div>
      </div>
    </div>
  `;

  const sortedByEarly = [...race.horses].sort((a, b) => b.pace_positions.m400 - a.pace_positions.m400);
  document.getElementById('visualPaceMap').innerHTML = `
    <div class="flex items-center justify-between mb-2">
      <h3 class="serif-title text-base font-bold text-[#0F291E] uppercase">🏁 İlk 600m Piste Yayılış Şeması</h3>
      <span class="text-[10px] text-[#57534E] font-semibold">Sağ Taraf = Bariyer Liderliği</span>
    </div>
    <div class="space-y-2.5 mt-3">
      ${sortedByEarly.map(h => {
        const dotColor = h.running_style.code === 'E' ? 'bg-[#7A1C1C]' : (h.running_style.code === 'P' ? 'bg-[#0F291E]' : 'bg-[#8C5A3C]');
        return `
          <div class="space-y-1">
            <div class="flex justify-between text-[11px]">
              <span class="font-bold text-[#18181B]">#${h.no} ${h.name} <span class="text-[10px] text-[#57534E]">(${h.running_style.code} • St:${h.start_no})</span></span>
              <span class="mono text-[10px] text-[#0F291E] font-bold">Bülten Puanı: ${h.quant_score}</span>
            </div>
            <div class="relative h-5 bg-[#F6F3EC] rounded-full border border-[#D8D2C5] overflow-hidden flex items-center px-2">
              <div style="left: ${h.pace_positions.m400}%" class="absolute -translate-x-1/2 flex items-center gap-1">
                <span class="w-3 h-3 rounded-full ${dotColor} ring-2 ring-white"></span>
                <span class="text-[9px] font-bold text-[#18181B] mono">${h.no}</span>
              </div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;

  const sortedBySim = [...race.horses].sort((a, b) => b.simulation.win_prob - a.simulation.win_prob);
  document.getElementById('monteCarloTable').innerHTML = `
    <h3 class="serif-title text-base font-bold text-[#0F291E] uppercase mb-1">📊 İhtimal &amp; Eder Ganyan Tablosu</h3>
    <p class="text-[11px] text-[#57534E] mb-3">Derece istikrarı ve sıklet dağılımına göre hesaplanan birincilik, ikili ve tabela yüzdeleri:</p>
    <div class="overflow-x-auto">
      <table class="w-full text-left text-xs">
        <thead>
          <tr class="text-[10px] text-[#57534E] border-b border-[#D8D2C5] uppercase">
            <th class="pb-2">Safkan</th>
            <th class="pb-2 text-right">Kazanır %</th>
            <th class="pb-2 text-right">İlk 2 %</th>
            <th class="pb-2 text-right">Tabela %</th>
            <th class="pb-2 text-right">Eder Gny</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-[#E8E3D8]">
          ${sortedBySim.map(h => `
            <tr onclick="openHorseModal(${h.no})" class="hover:bg-[#F6F3EC] cursor-pointer">
              <td class="py-2 font-bold text-[#18181B]">#${h.no} ${h.name}</td>
              <td class="py-2 text-right font-extrabold text-[#0F291E] mono">%${h.simulation.win_prob}</td>
              <td class="py-2 text-right text-[#44403C] mono font-semibold">%${h.simulation.top2_prob}</td>
              <td class="py-2 text-right text-[#8C5A3C] mono font-semibold">%${h.simulation.top3_prob}</td>
              <td class="py-2 text-right text-[#7A1C1C] mono font-bold">${h.simulation.fair_ganyan}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderValueRadar() {
  const p = STATE.program;
  const valuePicks = [];

  p.races.forEach((r, rIdx) => {
    r.horses.forEach(h => {
      if (h.simulation.is_value_bet || h.simulation.is_dark_horse || h.simulation.value_edge >= 3.2) {
        valuePicks.push({ race: r, raceIndex: rIdx, horse: h });
      }
    });
  });

  valuePicks.sort((a, b) => b.horse.simulation.value_edge - a.horse.simulation.value_edge);
  document.getElementById('valueBadgeCount').textContent = valuePicks.length;

  const container = document.getElementById('valueRadarContainer');
  if (!valuePicks.length) {
    container.innerHTML = `<div class="club-card rounded-xl p-6 text-center text-xs text-[#57534E]">Bu programda AGF oranına göre belirgin fark taşıyan cazip sürpriz bulunamadı.</div>`;
    return;
  }

  container.innerHTML = valuePicks.map(item => {
    const { race, raceIndex, horse } = item;
    return `
      <div onclick="selectRace(${raceIndex}); switchTab('race'); openHorseModal(${horse.no});"
        class="club-card-cazip rounded-xl p-3.5 cursor-pointer transition hover:translate-y-[-1px]">
        <div class="flex items-center justify-between text-[11px] text-[#8C5A3C] font-bold mb-1">
          <span>${race.race_no}. KOŞU (${race.time}) • ${race.distance_m}m ${race.surface}</span>
          <span class="px-2 py-0.5 rounded bg-[#7A1C1C] text-white font-bold text-[10px]">+${horse.simulation.value_edge}% ŞANS FARKI</span>
        </div>
        <div class="flex items-center justify-between">
          <div>
            <h3 class="serif-title text-base font-bold text-[#18181B]">#${horse.no} ${horse.name}</h3>
            <p class="text-[11px] text-[#57534E]">${horse.jockey} • ${horse.weight}kg • Stil: ${horse.running_style.label}</p>
          </div>
          <div class="text-right mono">
            <div class="text-xs font-extrabold text-[#0F291E]">Bülten Şansı: %${horse.simulation.win_prob}</div>
            <div class="text-[11px] text-[#57534E]">Halk AGF: %${horse.agf_pct || '-'}</div>
          </div>
        </div>
        <div class="mt-2 pt-2 border-t border-[#E8E3D8] text-[11px] text-[#44403C]">
          ✒️ ${cleanXaiNote(horse.xai_notes[0])}
        </div>
      </div>
    `;
  }).join('');
}

function getAltiliGroup() {
  const p = STATE.program;
  const groups = (p && p.altili_groups) || [];
  if (groups.length) return groups[Math.min(STATE.altiliGroupIdx, groups.length - 1)];
  // Eski sunucu yanıtı için yedek: son 6 koşu
  const start = Math.max(0, p.races.length - 6);
  return { label: 'Altılı Ganyan (Tahmini: Son 6 Koşu)', source: 'fallback',
           race_indices: p.races.slice(start).map((_, i) => start + i) };
}

function getAltiliRaces() {
  return getAltiliGroup().race_indices.map(i => STATE.program.races[i]).filter(Boolean);
}

function selectAltiliGroup(idx) {
  STATE.altiliGroupIdx = parseInt(idx, 10) || 0;
  generateAltiliTicket();
}

function renderAltiliGroupPicker() {
  const groups = STATE.program.altili_groups || [];
  const picker = document.getElementById('altiliGroupPicker');
  const sel = document.getElementById('altiliGroup');
  if (picker && sel) {
    if (groups.length > 1) {
      sel.innerHTML = groups.map((g, i) => {
        const races = g.race_indices.map(ri => STATE.program.races[ri]);
        const first = races[0], last = races[races.length - 1];
        return `<option value="${i}">${g.label} • ${first.race_no}.–${last.race_no}. Koşular (${first.time})</option>`;
      }).join('');
      sel.value = String(STATE.altiliGroupIdx);
      picker.classList.remove('hidden');
    } else {
      picker.classList.add('hidden');
    }
  }
  const note = document.getElementById('altiliGroupNote');
  if (note) {
    const g = getAltiliGroup();
    note.innerHTML = g.source === 'fallback'
      ? `<div class="club-card rounded-xl px-3 py-2 text-[11px] text-[#7A1C1C] border-l-4 border-l-[#7A1C1C]">TJK bülteninde "6'LI GANYAN Bu koşudan başlar" işareti bulunamadı; ayaklar tahmini olarak günün son 6 koşusundan kuruldu.</div>`
      : '';
  }
}

// ------------------------------------------------------------------
// SİMÜLASYON — koşu 500 kez koşturulur (sim.py): sonuç sırası, derece, boy farkı ve tek tek turlar
// ------------------------------------------------------------------
const SIM = {};
function renderSim() {
  const p = STATE.program;
  const tabsEl = document.getElementById('simRaceTabs');
  const el = document.getElementById('simContent');
  if (!p || !tabsEl || !el) return;
  const idx = Math.min(STATE.simRaceIdx || 0, p.races.length - 1);
  tabsEl.innerHTML = p.races.map((r, i) => `<button onclick="STATE.simRaceIdx=${i}; renderSim()"
      class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap ${i === idx ? 'bg-[#0F291E] text-[#F9F6F0]' : 'bg-[#EFECE4] text-[#44403C]'}">${r.race_no}. Koşu <span class="mono opacity-80">${r.time}</span></button>`).join('');
  const race = p.races[idx];
  const key = `${p.date}|${p.city_id}|${race.race_no}`;
  const d = SIM[key];
  if (!d) {
    el.innerHTML = `<div class="club-card rounded-xl p-5 text-center text-xs text-[#57534E]">⏳ ${race.race_no}. koşu 500 kez koşturuluyor… (atların geçmiş dereceleri ilk açılışta TJK'dan çekilir)</div>`;
    fetchJSON(`/api/simulate?date=${encodeURIComponent(p.date)}&city_id=${encodeURIComponent(p.city_id)}&race_no=${race.race_no}`)
      .then(x => { SIM[key] = x; if (STATE.activeTab === 'sim') renderSim(); })
      .catch(e => { if (STATE.activeTab === 'sim') el.innerHTML = `<div class="club-card rounded-xl p-4 text-xs text-[#7A1C1C]">⚠️ Simülasyon yapılamadı: ${esc(e.message)} <button onclick="renderSim()" class="underline font-bold">Tekrar dene</button></div>`; });
    return;
  }
  const maxPos = Math.min(d.rows.length, 8);
  const posBar = r => `<div class="flex items-end gap-px h-6" title="${r.pos_dist.slice(0, maxPos).map((v, i) => `${i + 1}.: %${v}`).join(' • ')}">
      ${r.pos_dist.slice(0, maxPos).map((v, i) => `<div style="height:${Math.max(2, Math.min(100, v * 1.6))}%;width:6px" class="${i === 0 ? 'bg-[#0F291E]' : i < 3 ? 'bg-[#A67C37]' : 'bg-[#C8C1B2]'} rounded-t-sm"></div>`).join('')}
    </div>`;
  const basisTip = { same: 'aynı pistteki derecelerinden', mixed: 'aynı ve farklı pist derecelerinden', other: 'farklı pist derecelerinden (tahmini)', none: 'derecesi yok: sahanın ortalamasından' };
  el.innerHTML = `
    <div class="club-card rounded-xl p-3.5">
      <div class="flex items-start justify-between gap-2 flex-wrap mb-2">
        <div>
          <div class="serif-title text-base font-bold text-[#0F291E]">${race.race_no}. Koşu • ${d.distance} m ${d.surface}</div>
          <div class="text-[10px] text-[#57534E]">${race.condition || ''} • şans kaynağı: ${d.source}</div>
        </div>
        <div class="text-right">
          <div class="text-[9px] uppercase font-bold text-[#8C5A3C]">Tahmini kazanan derecesi</div>
          <div class="mono font-extrabold text-[#7A1C1C] text-base">${d.win_time}</div>
          <div class="text-[9px] mono text-[#57534E]">%80 aralık ${d.win_time_lo} – ${d.win_time_hi}${d.record ? ` • rekor ${d.record}` : ''}</div>
        </div>
      </div>
      <div class="text-[10px] font-extrabold uppercase text-[#0F291E] mb-1">🏁 ${d.n} koşunun sonucu (ortalama bitiş sırasına göre)</div>
      <div class="overflow-x-auto -mx-1">
        <table class="w-full text-[11px]">
          <thead><tr class="text-[9px] uppercase text-[#8C5A3C] font-extrabold border-b border-[#D8D2C5]">
            <th class="text-left pb-1 px-1">Sıra</th><th class="text-left pb-1 px-1">At</th>
            <th class="pb-1 px-1 text-right">1.</th><th class="pb-1 px-1 text-right">İlk 3</th><th class="pb-1 px-1 text-right">Ort.</th>
            <th class="pb-1 px-1" title="1.'den ${maxPos}.'ye bitirme sıklığı">Sıra dağılımı</th><th class="pb-1 px-1 text-right">Derece</th><th class="pb-1 px-1 text-right">Fark</th>
          </tr></thead>
          <tbody class="divide-y divide-[#E8E3D8]">
            ${d.rows.map((r, i) => `
              <tr class="sim-row cursor-pointer" style="animation-delay:${i * 60}ms" onclick="selectRace(${idx}); switchTab('race'); openHorseModal(${r.no});">
                <td class="py-1 px-1 mono font-extrabold ${i === 0 ? 'text-[#7A1C1C]' : 'text-[#0F291E]'}">${r.sim_rank}.</td>
                <td class="py-1 px-1"><div class="font-bold text-[#18181B] leading-tight">#${r.no} ${r.name}</div><div class="text-[9px] text-[#57534E]">${r.jockey || ''} • ${r.weight} kg</div></td>
                <td class="py-1 px-1 mono text-right font-extrabold text-[#0F291E]">%${r.win}</td>
                <td class="py-1 px-1 mono text-right">%${r.top3}</td>
                <td class="py-1 px-1 mono text-right">${r.avg_pos}</td>
                <td class="py-1 px-1">${posBar(r)}</td>
                <td class="py-1 px-1 mono text-right" title="Dayanak: ${basisTip[r.basis] || ''} • %80 aralık ${r.time_lo} – ${r.time_hi}">${r.time}<div class="text-[9px] text-[#78716C]">${r.time_lo}–${r.time_hi}</div></td>
                <td class="py-1 px-1 mono text-right text-[#57534E]">${i === 0 ? '—' : '+' + Math.max(0, (r.t_sec - d.rows[0].t_sec) / 0.2).toFixed(1) + ' boy'}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>

    ${simSurpriseHTML(d, key, idx)}

    <div class="club-card rounded-xl p-3.5">
      <div class="flex items-center justify-between gap-2 mb-2">
        <div class="serif-title text-base font-bold text-[#0F291E]">🏇 Tek koşu izle</div>
        <button onclick="simNextRun('${key}')" class="px-3 py-1.5 rounded-lg bg-[#7A1C1C] text-white text-[12px] font-extrabold">▶ Bir koşu daha koştur</button>
      </div>
      <div id="simRun" class="text-[11px] text-[#57534E]">500 turun içinden rastgele bir koşuyu baştan sona görmek için düğmeye basın.</div>
    </div>

    <div class="text-[9px] text-[#78716C] leading-snug px-1">Nasıl çalışır: her atın geçmiş dereceleri bugünkü mesafe, pist ve kiloya çevrilir; her turda bu derecenin etrafında rastgele bir derece çekilir ve sıralanır. Atların kazanma sıklığı sitenin en iyi tahminine oturtulur (${d.source}). Geçmiş koşularda kazanan derecesi tahmini ortalama ±2 sn tuttu. Fark: tahmini derecenin ilk sıradaki ata göre farkı (1 boy ≈ 0,2 sn). Tahmindir, garanti değildir.</div>`;
}

function simSurpriseHTML(d, key, idx) {
  if (!d.surprises) return '';
  const favs = (d.favorites || []).map(no => `#${no}`).join(', ');
  const pct = v => Math.round(v / d.n * 100);
  const list = d.surprises.slice(0, 6);
  return `
    <div class="club-card rounded-xl p-3.5 border-l-4 border-l-[#7A1C1C]">
      <div class="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
        <div class="serif-title text-base font-bold text-[#7A1C1C]">😮 500 Koşudaki Sürprizler</div>
        ${d.surprise_samples && d.surprise_samples.length ? `<button onclick="simNextRun('${key}', 'surprise')" class="px-3 py-1.5 rounded-lg bg-[#7A1C1C] text-white text-[12px] font-extrabold">▶ Sürprizli bir koşu göster</button>` : ''}
      </div>
      <div class="text-[11px] text-[#18181B] leading-snug mb-2">
        İlk 3 favori (${favs}) dışında bir at <strong>${d.n} koşudan ${d.surprise_wins} tanesinde (%${pct(d.surprise_wins)})</strong> birinci geldi;
        <strong>${d.surprise_top3_runs} koşuda (%${pct(d.surprise_top3_runs)})</strong> ilk 3'e en az bir favori dışı at girdi.
      </div>
      ${list.length ? `
        <table class="w-full text-[11px]">
          <thead><tr class="text-[9px] uppercase text-[#8C5A3C] font-extrabold border-b border-[#D8D2C5]">
            <th class="text-left pb-1">At</th><th class="text-right pb-1">Birinci</th><th class="text-right pb-1">İlk 3</th>
            <th class="text-right pb-1" title="500 koşudaki birincilik sıklığına denk gelen ganyan">Eder gny</th><th class="text-right pb-1" title="Sürpriz yaptığı koşulardaki ortalama derece">Kazandığında</th>
          </tr></thead>
          <tbody class="divide-y divide-[#E8E3D8]">
            ${list.map(x => `<tr class="cursor-pointer" onclick="selectRace(${idx}); switchTab('race'); openHorseModal(${x.no});">
              <td class="py-1"><div class="font-bold text-[#18181B]">#${x.no} ${x.name}</div><div class="text-[9px] text-[#57534E]">${x.jockey || ''}</div></td>
              <td class="py-1 mono text-right font-extrabold text-[#7A1C1C]">${x.wins} <span class="text-[9px] text-[#57534E] font-normal">(%${x.win_pct})</span></td>
              <td class="py-1 mono text-right">${x.top3} <span class="text-[9px] text-[#57534E]">(%${x.top3_pct})</span></td>
              <td class="py-1 mono text-right">${x.eq_ganyan || '—'}</td>
              <td class="py-1 mono text-right">${x.t_win || '—'}</td>
            </tr>`).join('')}
          </tbody>
        </table>` : '<div class="text-[11px] text-[#57534E]">Bu koşuda favori dışı at neredeyse hiç kazanmadı.</div>'}
      <div class="text-[9px] text-[#78716C] mt-1.5">Eder ganyan: 500 koşudaki birincilik sıklığına denk gelen ganyan. Gerçek ganyanı bundan yüksekse değerli sürpriz olabilir.</div>
    </div>`;
}

function simNextRun(key, kind) {
  const d = SIM[key];
  const el = document.getElementById('simRun');
  const runs = d && (kind === 'surprise' ? d.surprise_samples : d.samples);
  if (!d || !el || !runs || !runs.length) return;
  const k = kind === 'surprise' ? 'simSurpIdx' : 'simRunIdx';
  STATE[k] = ((STATE[k] ?? -1) + 1) % runs.length;
  const run = runs[STATE[k]];
  const favs = new Set(d.favorites || []);
  const medal = i => ['🥇', '🥈', '🥉'][i] || `${i + 1}.`;
  if (kind === 'surprise') el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.innerHTML = `<div class="text-[10px] text-[#8C5A3C] font-bold mb-1">${kind === 'surprise' ? `😮 Sürprizli koşu ${STATE[k] + 1} / ${runs.length} (${d.n} koşudan ${d.surprise_wins} tanesi sürprizli)` : `Koşu #${STATE[k] + 1} / ${d.n}`}</div>` + run.map((x, i) => `
    <div class="sim-row flex items-center gap-2 py-1 border-t border-[#E8E3D8] first:border-t-0" style="animation-delay:${i * 180}ms">
      <span class="w-7 text-center font-extrabold ${i < 3 ? 'text-base' : 'mono text-[#57534E]'}">${medal(i)}</span>
      <span class="flex-1 font-bold text-[#18181B]">#${x.no} ${x.name}${i < 3 && !favs.has(x.no) ? ' <span class="px-1 rounded bg-[#7A1C1C] text-white text-[9px] font-extrabold">SÜRPRİZ</span>' : ''}</span>
      <span class="mono text-[#7A1C1C] font-bold">${x.time}</span>
      <span class="mono text-[10px] text-[#57534E] w-14 text-right">${i === 0 ? '' : '+' + x.gap_boy + ' boy'}</span>
    </div>`).join('');
}

// ------------------------------------------------------------------
// KIRAATHANECİ DAYI — "Bülent Ustama Sevgilerle"
// Tahminler sitenin kendi istatistiklerinden: AGF açıklandıysa halkın kalibre şansı (araştırmada en iyi
// tahminci), yoksa modelin şansı. Sürprizler: Sürpriz sekmesinin puanı ve şans × canlı ganyan değeri.
// ------------------------------------------------------------------
const DAYI_LINES = [
  'Gel yeğenim, otur bir çay iç; bugünkü işleri anlatayım.',
  'Kırk yıldır bu masada oturuyorum, atın gözünden anlarım.',
  'Ocakçı! Bülent Ustama bir tavşan kanı çay!',
  'Kuponu acele yazma evladım, önce dayını dinle.',
  'Bugün hipodromda rüzgâr bizden yana esiyor, hissediyorum.',
];
const DAYI_TEK = ['Bu at tek gider, gönlün rahat olsun.', 'Bunu bankoya yaz, gerisini dert etme.', 'Buna tek atmayan pişman olur.'];
const DAYI_SURP = ['Kimse bakmıyor ama ben bu ata gönül verdim.', 'İşaretleri yerinde, sessiz sedasız gelir.', 'Bunu kuponun kenarına yaz, şaşırtır.', 'Halk görmüyor, dayın görüyor.'];
const pickLine = (arr, n) => arr[Math.abs(n) % arr.length];

function showDayiPopup() {
  const el = document.getElementById('dayiPopup');
  if (!el) return;
  const line = document.getElementById('dayiPopupLine');
  if (line) line.textContent = `“${DAYI_LINES[Math.floor(Math.random() * DAYI_LINES.length)]}”`;
  el.classList.remove('hidden');
  el.style.display = 'flex';
}

function closeDayiPopup() {
  const el = document.getElementById('dayiPopup');
  if (el) { el.classList.add('hidden'); el.style.display = 'none'; }
}

function dayiProb(h, race) {
  // Maiden / Şartlı 1 / Şartlı 19: Maiden analizinin şansı (bu koşularda genel modelden isabetli)
  const m = race && race._maiden && !race._maiden.general && race._maiden.rows.find(x => x.no === h.no);
  if (m) return m.maiden_prob;
  const s = h.simulation || {};
  return s.market_prob != null ? s.market_prob : s.win_prob;
}

function loadDayiMaiden() {
  const p = STATE.program;
  (p.races || []).filter(r => isMaidenRace(r) && !r._maiden && !r._dayiMaidenTried).forEach(r => {
    r._dayiMaidenTried = true;
    fetchJSON(`/api/maiden?date=${encodeURIComponent(p.date)}&city_id=${encodeURIComponent(p.city_id)}&race_no=${r.race_no}`)
      .then(d => { r._maiden = d; if (STATE.program === p && STATE.activeTab === 'altili') renderDayi(); }).catch(() => {});
  });
}

// Dayının simülasyonlu raporu (/api/dayi): hazır değilse arkada hazırlanır, birkaç saniyede bir sorulur
const DAYI = { key: null, data: null, progress: '', timer: null };
function loadDayiReport() {
  const p = STATE.program;
  if (!p) return;
  const key = `${p.date}|${p.city_id}`;
  if (DAYI.key !== key) { DAYI.key = key; DAYI.data = null; DAYI.progress = ''; }
  if (DAYI.data || DAYI.timer) return;
  const ask = () => {
    DAYI.timer = null;
    if (DAYI.key !== key) return;
    fetchJSON(`/api/dayi?date=${encodeURIComponent(p.date)}&city_id=${encodeURIComponent(p.city_id)}`).then(d => {
      if (DAYI.key !== key) return;
      if (d.pending) {
        DAYI.progress = d.progress || '';
        if (STATE.activeTab === 'altili') DAYI.timer = setTimeout(ask, 4000);
      } else {
        DAYI.data = d;
      }
      if (STATE.activeTab === 'altili') renderDayi();
    }).catch(() => { if (STATE.activeTab === 'altili') DAYI.timer = setTimeout(ask, 8000); });
  };
  ask();
}

function dayiReportHTML(d, p, horseLink, bubble) {
  const races = p.races || [];
  const raceIdx = no => races.findIndex(r => r.race_no === no);
  const why = (x, n = 3) => x.plus && x.plus.length ? x.plus.slice(0, n).join(', ') : '';
  const minus = x => x.minus && x.minus.length ? ` <span class="text-[#7A1C1C]">ama ${x.minus.slice(0, 2).join(', ')}</span>` : '';
  return `
    <div>
      <div class="serif-title text-base font-bold text-[#7A1C1C] uppercase mb-1.5">🎯 Benim en çok güvendiğim sürprizler</div>
      ${d.surprises.length ? d.surprises.map((s, i) => `
        <div class="flex items-start gap-2 mb-1.5">
          <span class="mono font-extrabold text-white bg-[#7A1C1C] rounded px-1.5 py-0.5 text-[11px] flex-shrink-0">${s.race_no}. K</span>
          ${bubble(`${horseLink(s.race_no, s.no, `<strong>#${s.no} ${s.name}</strong>`)} — ${pickLine(DAYI_SURP, s.no + i)}
            <div class="text-[11px] text-[#0F291E] mt-0.5">✓ ${why(s, 4)}${minus(s)}</div>
            <div class="text-[10px] text-[#57534E]">500 koşuda %${s.win} birinci, %${s.top3} ilk 3 • tahmini derece ${s.time}</div>`)}
        </div>`).join('')
        : bubble('Bugün içime sinen sürpriz yok yeğenim; zorlamayalım, favorilerle gidelim.')}
    </div>
    <div>
      <div class="serif-title text-base font-bold text-[#0F291E] uppercase mb-1.5">🔒 Tek atılacak atlar</div>
      ${d.teks.length ? d.teks.map(t => `
        <div class="flex items-start gap-2 mb-1.5">
          <span class="mono font-extrabold text-[#E6C762] bg-[#0F291E] rounded px-1.5 py-0.5 text-[11px] flex-shrink-0">${t.race_no}. K</span>
          ${bubble(`${horseLink(t.race_no, t.no, `<strong>#${t.no} ${t.name}</strong>`)} — ${pickLine(DAYI_TEK, t.no)}
            ${why(t) ? `<div class="text-[11px] text-[#0F291E] mt-0.5">✓ ${why(t, 4)}${minus(t)}</div>` : ''}
            <div class="text-[10px] text-[#57534E]">500 koşuda %${t.win} birinci (en yakın rakibi %${t.rival}) • tahmini derece ${t.time}</div>`)}
        </div>`).join('')
        : bubble('Bugün gözü kapalı tek atılacak at yok; her ayağa en az iki at yaz.')}
    </div>
    <div>
      <div class="serif-title text-base font-bold text-[#0F291E] uppercase mb-1.5">🏇 Dayının ilk 5 tahmini</div>
      <div class="space-y-1.5">
        ${d.races.map(r => `
          <div class="bg-white border border-[#E2D3B0] rounded-lg px-2.5 py-1.5">
            <div class="flex items-center justify-between text-[10px] font-bold text-[#8C5A3C] gap-2">
              <span>${r.race_no}. Koşu • ${r.time} • ${r.distance}m ${r.surface} • ${r.class_label || ''}</span>
              <span class="text-[#78716C] font-semibold whitespace-nowrap">kazanan ≈ ${r.win_time}</span>
            </div>
            <div class="mt-1 space-y-0.5">
              ${r.top5.map((h, i) => `
                <div onclick="selectRace(${raceIdx(r.race_no)}); switchTab('race'); openHorseModal(${h.no});" class="cursor-pointer flex items-start gap-1.5 text-[11px]">
                  <span class="mono font-extrabold w-5 flex-shrink-0 ${i === 0 ? 'text-[#7A1C1C]' : 'text-[#0F291E]'}">${i + 1}.</span>
                  <span class="min-w-0 flex-1"><strong class="text-[#18181B]">#${h.no} ${h.name}</strong>
                    <span class="mono text-[10px] text-[#57534E]">%${h.win} • ort. ${h.avg_pos}. • ${h.time}</span>
                    ${i < 3 && (h.plus.length || h.minus.length) ? `<div class="text-[10px] text-[#0F291E] leading-snug">${h.plus.length ? '✓ ' + why(h, 3) : ''}${minus(h)}</div>` : ''}</span>
                </div>`).join('')}
            </div>
          </div>`).join('')}
      </div>
    </div>`;
}

function renderDayi() {
  const el = document.getElementById('dayiPanel');
  const p = STATE.program;
  if (!el || !p) return;
  if (STATE.activeTab === 'altili') loadDayiReport();
  const rep = DAYI.key === `${p.date}|${p.city_id}` ? DAYI.data : null;
  const races = p.races || [];
  const hasAgf = r => r.horses.reduce((a, h) => a + (h.agf_pct || 0), 0) > 10;
  const ranked = races.map(r => {
    const hs = [...r.horses].sort((a, b) => dayiProb(b, r) - dayiProb(a, r));
    return { r, hs, agf: hasAgf(r) };
  });
  // Tek atılacaklar: en güçlü at %40+ ve ikincinin en az 2 katı
  const tekler = ranked.filter(x => x.hs.length > 1 && dayiProb(x.hs[0], x.r) >= 40 && dayiProb(x.hs[0], x.r) >= 2 * dayiProb(x.hs[1], x.r));
  // Sürprizler: sürpriz puanı eşiği geçenler + değerli ganyanlar (şans × ganyan ≥ eşik, ganyan ≥ 6)
  const d = SURPRISE.data && SURPRISE.key === `${p.date}|${p.city_id}` ? SURPRISE.data : null;
  const surp = [];
  if (d) {
    d.candidates.filter(c => c.score >= d.threshold).slice(0, 4).forEach(c => surp.push({ race_no: c.race_no, no: c.no, name: c.name, why: `Sürpriz puanı ${c.score}`, extra: c.has_agf ? `AGF ${c.agf_rank}.` : '' }));
    (d.value || []).filter(v => v.ganyan_live >= 6 && !surp.some(s => s.race_no === v.race_no && s.no === v.no)).slice(0, 3)
      .forEach(v => surp.push({ race_no: v.race_no, no: v.no, name: v.name, why: `Ganyan ${v.ganyan_live}, eder ${v.fair_market_ganyan}`, extra: '' }));
  }
  const raceIdx = no => races.findIndex(r => r.race_no === no);
  const horseLink = (raceNo, no, inner) => `<span class="cursor-pointer underline decoration-dotted" onclick="selectRace(${raceIdx(raceNo)}); switchTab('race'); openHorseModal(${no});">${inner}</span>`;
  const bubble = html => `<div class="dayi-bubble flex-1 bg-[#FFFDF7] border border-[#E2D3B0] rounded-xl px-3 py-2 text-[12px] text-[#18181B] leading-snug">${html}</div>`;

  el.innerHTML = `
    <div class="rounded-2xl overflow-hidden border-2 border-[#A67C37] bg-[#FBF6EA] shadow-sm">
      <div class="flex items-center gap-3 p-3 bg-gradient-to-r from-[#0F291E] to-[#1B4332]">
        <img src="/img/dayi.svg" alt="Dayı" style="width:80px;height:88px" class="w-20 h-[88px] rounded-xl border-2 border-[#D4AF37] flex-shrink-0 cursor-pointer" onclick="showDayiPopup()" />
        <div class="min-w-0">
          <div class="serif-title text-xl font-bold text-[#E6C762] leading-tight">Bülent Ustama Sevgilerle…</div>
          <div class="text-[11px] text-[#F9F6F0]/90 mt-0.5">Kıraathaneci Dayı • ${p.city_name} • ${p.date}</div>
          <div class="text-[11px] text-[#F9F6F0] italic mt-1">“${pickLine(DAYI_LINES, (p.date || '').length + races.length)}”</div>
        </div>
      </div>

      <div class="p-3 space-y-3">
        ${rep ? dayiReportHTML(rep, p, horseLink, bubble) : `
        <div class="text-[11px] text-[#8C5A3C] bg-[#F7F1E3] border border-[#E2D3B0] rounded-lg px-2.5 py-1.5">⏳ Dayı her koşuyu 500 kez koşturup sınıf, form, jokey ve kiloya bakıyor${DAYI.progress ? ` (${DAYI.progress})` : ''}… Hazır olana kadar hızlı tahminler:</div>
        <div>
          <div class="serif-title text-base font-bold text-[#7A1C1C] uppercase mb-1.5">🎯 Benim en çok güvendiğim sürprizler</div>
          ${!d ? '<div class="text-[11px] text-[#57534E]">⏳ Dayı sürprizleri tartıyor (ilk açılışta biraz sürebilir)…</div>'
            : surp.length ? surp.map((s, i) => `
              <div class="flex items-start gap-2 mb-1.5">
                <span class="mono font-extrabold text-white bg-[#7A1C1C] rounded px-1.5 py-0.5 text-[11px] flex-shrink-0">${s.race_no}. K</span>
                ${bubble(`${horseLink(s.race_no, s.no, `<strong>#${s.no} ${s.name}</strong>`)} — ${pickLine(DAYI_SURP, s.no + i)} <span class="text-[10px] text-[#57534E]">(${s.why}${s.extra ? ' • ' + s.extra : ''})</span>`)}
              </div>`).join('')
            : bubble('Bugün içime sinen sürpriz yok yeğenim; zorlamayalım, favorilerle gidelim.')}
        </div>

        <div>
          <div class="serif-title text-base font-bold text-[#0F291E] uppercase mb-1.5">🔒 Tek atılacak atlar</div>
          ${tekler.length ? tekler.map(x => `
            <div class="flex items-start gap-2 mb-1.5">
              <span class="mono font-extrabold text-[#E6C762] bg-[#0F291E] rounded px-1.5 py-0.5 text-[11px] flex-shrink-0">${x.r.race_no}. K</span>
              ${bubble(`${horseLink(x.r.race_no, x.hs[0].no, `<strong>#${x.hs[0].no} ${x.hs[0].name}</strong>`)} — ${pickLine(DAYI_TEK, x.hs[0].no)} <span class="text-[10px] text-[#57534E]">(şans %${dayiProb(x.hs[0], x.r)}, en yakın rakibi %${dayiProb(x.hs[1], x.r)})</span>`)}
            </div>`).join('')
          : bubble('Bugün gözü kapalı tek atılacak at yok; her ayağa en az iki at yaz.')}
        </div>

        <div>
          <div class="serif-title text-base font-bold text-[#0F291E] uppercase mb-1.5">🏇 Dayının ilk 5 tahmini</div>
          <div class="space-y-1.5">
            ${ranked.map(x => `
              <div class="bg-white border border-[#E2D3B0] rounded-lg px-2.5 py-1.5">
                <div class="flex items-center justify-between text-[10px] font-bold text-[#8C5A3C]">
                  <span>${x.r.race_no}. Koşu • ${x.r.time} • ${x.r.distance_m}m ${x.r.surface}</span>
                  <span class="text-[#78716C] font-semibold">${x.r._maiden && !x.r._maiden.general ? '🐣 Maiden analizi' : x.agf ? 'AGF + model' : 'AGF yok: model'}</span>
                </div>
                <div class="flex flex-wrap gap-1 mt-1">
                  ${x.hs.slice(0, 5).map((h, i) => `<span onclick="selectRace(${raceIdx(x.r.race_no)}); switchTab('race'); openHorseModal(${h.no});"
                    class="cursor-pointer px-1.5 py-0.5 rounded text-[11px] ${i === 0 ? 'bg-[#0F291E] text-[#F9F6F0] font-extrabold' : 'bg-[#F6F3EC] text-[#18181B] font-bold border border-[#E2D3B0]'}">${i + 1}. #${h.no} ${h.name.split(' ')[0]} <span class="mono opacity-80">%${dayiProb(h, x.r)}</span></span>`).join('')}
                </div>
              </div>`).join('')}
          </div>
        </div>
        `}
        <div class="text-[9px] text-[#78716C] leading-snug">${rep ? 'Sıralama ve yüzdeler: her koşunun 500 kez simülasyonu (kazanma sıklığı AGF / Maiden modeli / modele oturtulur). Gerekçeler: önceki koşulardaki sınıfı (Sınıf Sıralaması ile aynı puanlama), son 3 koşu formu, jokeyin il başarısı ve formu, puanına göre kilo, pist tercihi. Geçmiş testlerde jokey ve antrenör işaretleri AGF üstüne kazanç sağlamadı; gerekçeler açıklama içindir. ' : ''}Dayının sözleri eğlence içindir. Tahminler sitenin istatistiklerinden gelir: AGF açıklanınca halkın düzeltilmiş şansı (geçmiş testlerde en iyi tahminci), yoksa modelin şansı. Kazanç garantisi yoktur.</div>
      </div>
    </div>`;
}

function generateAltiliTicket() {
  renderDayi();
  const p = STATE.program;
  if (!p || !p.races.length) return;

  renderAltiliGroupPicker();
  const altiliRaces = getAltiliRaces();
  const strategy = document.getElementById('altiliStrategy').value;

  const legOrder = altiliRaces.map((r, idx) => ({
    idx,
    race: r,
    confidence: r.banko_confidence,
    topProb: [...r.horses].sort((a, b) => a.model_rank - b.model_rank)[0]?.simulation.win_prob || 0
  })).sort((a, b) => (b.topProb + b.confidence) - (a.topProb + a.confidence));

  const countsPerLeg = {};
  legOrder.forEach((leg, rankIdx) => {
    if (strategy === 'economic') {
      countsPerLeg[leg.idx] = rankIdx <= 1 ? 1 : (rankIdx <= 3 ? 2 : 3);
    } else if (strategy === 'balanced') {
      countsPerLeg[leg.idx] = rankIdx === 0 ? 1 : (rankIdx <= 2 ? 2 : (rankIdx <= 4 ? 4 : 5));
    } else {
      countsPerLeg[leg.idx] = rankIdx === 0 ? 1 : (rankIdx === 1 ? 3 : 5);
    }
  });

  STATE.altiliSelections = {};
  altiliRaces.forEach((r, idx) => {
    const sorted = [...r.horses].sort((a, b) => a.model_rank - b.model_rank);
    const takeCount = Math.min(sorted.length, countsPerLeg[idx] || 3);
    const chosen = new Set(sorted.slice(0, takeCount).map(h => h.no));

    if (strategy !== 'economic' && takeCount >= 3) {
      sorted.forEach(h => {
        if ((h.simulation.is_value_bet || h.simulation.is_dark_horse) && chosen.size < 6) {
          chosen.add(h.no);
        }
      });
    }
    STATE.altiliSelections[idx] = chosen;
  });

  renderAltiliLegs(altiliRaces);
  updateAltiliCost();
}

// TJK'da eküri atlar bahiste tek at sayılır: biri seçilince arkadaşları da kapsanır
function ekuriCovered(race, selectedSet) {
  const covered = new Set();
  (race.ekuri_groups || []).forEach(g => {
    if (g.some(no => selectedSet.has(no))) g.forEach(no => { if (!selectedSet.has(no)) covered.add(no); });
  });
  return covered;
}

function toggleAltiliHorse(legIdx, horseNo) {
  const set = STATE.altiliSelections[legIdx];
  if (!set) return;
  if (set.has(horseNo)) {
    if (set.size > 1) set.delete(horseNo);
  } else {
    set.add(horseNo);
  }
  renderAltiliLegs(getAltiliRaces());
  updateAltiliCost();
}

function renderAltiliLegs(altiliRaces) {
  const container = document.getElementById('altiliLegsContainer');
  container.innerHTML = altiliRaces.map((r, legIdx) => {
    const selectedSet = STATE.altiliSelections[legIdx] || new Set();
    const isBanko = selectedSet.size === 1;
    const sorted = [...r.horses].sort((a, b) => a.model_rank - b.model_rank);
    const covered = ekuriCovered(r, selectedSet);

    return `
      <div class="${isBanko ? 'club-card-featured' : 'club-card'} rounded-xl p-3.5">
        <div class="flex items-center justify-between mb-2">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded bg-[#0F291E] text-[#E6C762] font-bold text-xs">${legIdx + 1}. AYAK</span>
            <span class="text-xs font-bold text-[#18181B]">${r.race_no}. Koşu (${r.time}) • ${r.distance_m}m ${r.surface}</span>
          </div>
          <span class="text-[11px] font-extrabold mono ${isBanko ? 'text-[#0F291E]' : 'text-[#8C5A3C]'}">
            ${isBanko ? '🔒 TEK (BANKO)' : `${selectedSet.size} Safkan`}
          </span>
        </div>

        <div class="flex flex-wrap gap-1.5 mt-2">
          ${sorted.map(h => {
            const active = selectedSet.has(h.no);
            const viaEkuri = !active && covered.has(h.no);
            return `
              <button onclick="toggleAltiliHorse(${legIdx}, ${h.no})" ${viaEkuri ? 'title="Eküri arkadaşı seçili: bu at da kapsanıyor"' : ''}
                class="px-2.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                  active
                    ? 'bg-[#0F291E] text-[#F9F6F0] shadow-xs'
                    : viaEkuri
                      ? 'bg-[#1B4332]/10 text-[#0F291E] border border-dashed border-[#1B4332]/50'
                      : 'bg-[#F6F3EC] text-[#57534E] border border-[#D8D2C5] hover:text-[#18181B]'
                }">
                <span class="mono font-extrabold text-[#D4AF37]">#${h.no}</span>
                <span class="truncate max-w-[95px]">${h.name}</span>
                <span class="text-[10px] opacity-80 mono">%${h.simulation.win_prob}</span>
                ${viaEkuri ? '<span class="text-[9px] font-extrabold">🔗EKÜRİ</span>' : ''}
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }).join('');
}

function updateAltiliCost() {
  const p = STATE.program;
  if (!p) return;
  const altiliRaces = getAltiliRaces();
  const unitCost = parseFloat(document.getElementById('altiliUnitCost').value) || 1.25;

  let combinations = 1;
  let hitProb = 1.0;

  altiliRaces.forEach((r, idx) => {
    const sel = STATE.altiliSelections[idx] || new Set();
    combinations *= Math.max(1, sel.size);
    let legProbSum = 0;
    const covered = ekuriCovered(r, sel);
    r.horses.forEach(h => {
      if (sel.has(h.no) || covered.has(h.no)) legProbSum += h.simulation.win_prob;
    });
    hitProb *= Math.min(99.0, legProbSum) / 100.0;
  });

  const totalCost = (combinations * unitCost).toFixed(2);
  const totalProbPct = (hitProb * 100).toFixed(1);

  document.getElementById('altiliStatsBar').innerHTML = `
    <div>
      <div class="text-[10px] text-[#B7C9BE] uppercase">Kombinasyon</div>
      <div class="text-sm font-extrabold text-white mono">${combinations}</div>
    </div>
    <div>
      <div class="text-[10px] text-[#B7C9BE] uppercase">Kupon Tutarı</div>
      <div class="text-sm font-extrabold text-[#E6C762] mono">${totalCost} ₺</div>
    </div>
    <div>
      <div class="text-[10px] text-[#B7C9BE] uppercase">Kapsama Gücü</div>
      <div class="text-sm font-extrabold text-white mono">%${totalProbPct}</div>
    </div>
  `;
}

// At penceresi: üstte özet + kırmızı "aynı koşu biçimi" alanı, altta sekmeler
const HORSE_TABS = [
  { key: 'ozet', label: '📋 Özet' },
  { key: 'kosular', label: '🏁 Koşular' },
  { key: 'pist', label: '🏟️ Pist & Mesafe' },
  { key: 'idman', label: '⏱️ İdman' },
  { key: 'aile', label: '🧬 Aile' },
];
const SECTION_TAB = {
  sameFormatSection: 'top',
  careerKarneSection: 'ozet',
  surfaceRacesSection: 'kosular', yearlySection: 'kosular', classKarneSection: 'kosular', hpHistorySection: 'kosular',
  surfacePrefSection: 'pist', surfaceAffinitySection: 'pist', breakdownSection: 'pist', distanceCitySection: 'pist', citySection: 'pist',
  idmanSection: 'idman',
  pedigreeTreeSection: 'aile', relativesSection: 'aile',
};
// Sekme içi sıra (yukarıdan aşağı)
const TAB_ORDER = {
  kosular: ['kosular', 'surfaceRacesSection', 'yearlySection', 'classKarneSection', 'hpHistorySection'],
  pist: ['surfacePrefSection', 'surfaceAffinitySection', 'distanceCitySection', 'breakdownSection', 'citySection'],
};

function organizeHorseModal(content) {
  const kids = [...content.children];
  const header = kids[0];
  const top = document.createElement('div');
  const bar = document.createElement('div');
  bar.className = 'sticky -top-4 z-10 -mx-1 px-1 py-1.5 mb-3 bg-[#FAF8F3] border-b border-[#D8D2C5] flex gap-1 overflow-x-auto hscroll';
  const panes = {};
  HORSE_TABS.forEach(t => {
    const b = document.createElement('button');
    b.dataset.tabBtn = t.key;
    b.className = 'px-3 py-1.5 rounded-lg text-[12px] font-bold whitespace-nowrap';
    b.textContent = t.label;
    b.onclick = () => showHorseTab(t.key);
    bar.appendChild(b);
    const pane = document.createElement('div');
    pane.dataset.tabPane = t.key;
    panes[t.key] = pane;
  });
  const placed = {};
  kids.slice(1).forEach(el => {
    const tab = el.dataset.tab || SECTION_TAB[el.id] || 'ozet';
    (placed[tab] = placed[tab] || []).push(el);
  });
  const sortKey = (tab, el) => {
    const order = TAB_ORDER[tab];
    if (!order) return 0;
    const i = order.indexOf(el.id || el.dataset.tab);
    return i < 0 ? 99 : i;
  };
  (placed.top || []).sort((a, b) => (a.id === 'sameFormatSection') - (b.id === 'sameFormatSection')).forEach(el => top.appendChild(el));
  HORSE_TABS.forEach(t => (placed[t.key] || []).sort((a, b) => sortKey(t.key, a) - sortKey(t.key, b)).forEach(el => panes[t.key].appendChild(el)));
  content.replaceChildren(header, top, bar, ...HORSE_TABS.map(t => panes[t.key]));
  showHorseTab(STATE.horseTab || 'ozet');
}

function showHorseTab(key) {
  STATE.horseTab = key;
  document.querySelectorAll('#horseModalContent [data-tab-pane]').forEach(p => { p.style.display = p.dataset.tabPane === key ? '' : 'none'; });
  document.querySelectorAll('#horseModalContent [data-tab-btn]').forEach(b => {
    const on = b.dataset.tabBtn === key;
    b.className = `px-3 py-1.5 rounded-lg text-[12px] font-bold whitespace-nowrap ${on ? 'bg-[#0F291E] text-[#F9F6F0]' : 'bg-[#EFECE4] text-[#44403C]'}`;
  });
}

function openHorseModal(horseNo) {
  let race = STATE.program.races[STATE.currentRaceIndex];
  let h = race && race.horses.find(x => x.no === horseNo);
  if (!h) return;  // seçili koşuda bu numarada koşan at yok (örn. koşmaz)

  const modal = document.getElementById('horseModal');
  const content = document.getElementById('horseModalContent');
  const takiLegend = STATE.program.taki_legend || {};

  const metricBar = (label, val, color = 'bg-[#0F291E]') => `
    <div>
      <div class="flex justify-between text-xs mb-1">
        <span class="text-[#44403C] font-semibold">${label}</span>
        <span class="mono font-bold text-[#18181B]">${val} / 100</span>
      </div>
      <div class="h-2 bg-[#E8E3D8] rounded-full overflow-hidden">
        <div class="h-full ${color} rounded-full" style="width: ${Math.min(100, val)}%"></div>
      </div>
    </div>
  `;

  content.innerHTML = `
    <div class="flex items-start justify-between gap-3 mb-3 pb-2.5 border-b border-[#D8D2C5]">
      <div class="flex items-center gap-3">
        ${h.forma_url ? `<img src="${h.forma_url}" class="w-12 h-12 rounded-xl bg-white p-1 border border-[#D8D2C5]" />` : ''}
        <div>
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded bg-[#0F291E] text-[#E6C762] font-extrabold text-xs mono">#${h.no}</span>
            <h2 class="serif-title text-xl font-bold text-[#0F291E]">${h.name}</h2>
          </div>
          <p class="text-xs text-[#57534E] mt-0.5">${h.age} • Baba: <strong class="text-[#18181B]">${h.sire}</strong> • Anne: <strong class="text-[#18181B]">${h.dam}</strong></p>
        </div>
      </div>
      <button onclick="closeHorseModal()" class="w-8 h-8 rounded-full bg-[#E8E3D8] text-[#18181B] font-bold">✕</button>
    </div>

    <!-- Key Summary Boxes -->
    <div data-tab="top" class="grid grid-cols-4 gap-2 mb-3 text-center">
      <div class="bg-[#0F291E] text-[#F9F6F0] rounded-lg p-2">
        <div class="text-[9px] text-[#D4AF37] font-bold">BÜLTEN PUANI</div>
        <div class="text-base font-extrabold mono">${h.quant_score}</div>
      </div>
      <div class="bg-white border border-[#D8D2C5] rounded-lg p-2">
        <div class="text-[9px] text-[#57534E] font-bold">KAZANMA %</div>
        <div class="text-base font-extrabold text-[#0F291E] mono">%${h.simulation.win_prob}</div>
      </div>
      <div class="bg-white border border-[#D8D2C5] rounded-lg p-2">
        <div class="text-[9px] text-[#57534E] font-bold">İLK 3 (TABELA)</div>
        <div class="text-base font-extrabold text-[#8C5A3C] mono">%${h.simulation.top3_prob}</div>
      </div>
      <div class="bg-white border border-[#D8D2C5] rounded-lg p-2">
        <div class="text-[9px] text-[#57534E] font-bold">EDER GANYAN</div>
        <div class="text-base font-extrabold text-[#7A1C1C] mono">${h.simulation.fair_ganyan}</div>
      </div>
    </div>

    <!-- Künye Bilgileri -->
    <div data-tab="ozet" class="bg-white rounded-xl p-3 border border-[#D8D2C5] mb-3.5 grid grid-cols-2 gap-2 text-xs">
      <div><span class="text-[#57534E]">Jokey:</span> <strong class="text-[#18181B]">${h.jockey}</strong>${jockeyModalHTML(h)}</div>
      <div><span class="text-[#57534E]">Sıklet / Kulvar:</span> <strong class="text-[#18181B]">${h.weight} kg / St: ${h.start_no}</strong></div>
      <div><span class="text-[#57534E]">Antrenör:</span> <strong class="text-[#18181B]">${h.trainer}</strong></div>
      <div><span class="text-[#57534E]">Sahip:</span> <strong class="text-[#18181B]">${h.owner}</strong></div>
      <div><span class="text-[#57534E]">KGS (Dinlenme):</span> <strong class="text-[#0F291E]">${h.metrics.kgs_status}</strong></div>
      <div><span class="text-[#57534E]">En İyi Derece:</span> <strong class="text-[#7A1C1C] mono">${h.best_time || 'İlk / Kayıtsız'}</strong></div>
    </div>

    <!-- Koşu Stili Gerekçesi -->
    ${(h.running_style.factors && h.running_style.factors.length) ? `
      <div data-tab="ozet" class="bg-white rounded-xl p-3 border border-[#D8D2C5] mb-3.5">
        <div class="flex items-center justify-between mb-1.5">
          <h4 class="serif-title text-sm font-bold text-[#0F291E] uppercase">🏁 Koşu Stili: ${h.running_style.label}</h4>
          <span class="text-[10px] mono text-[#57534E] font-bold">Erken Hız Endeksi ${h.running_style.index} • Sahada ${h.running_style.field_rank}.</span>
        </div>
        <div class="flex flex-wrap gap-1">
          ${h.running_style.factors.map(f => `<span class="px-1.5 py-0.5 rounded bg-[#FAF8F3] border border-[#E2DDD2] text-[10px] text-[#44403C]">${f}</span>`).join('')}
        </div>
      </div>
    ` : ''}

    <!-- Komiser / Başhandikapçı Değerlendirmesi -->
    <div data-tab="ozet" class="bg-[#F7F1E3] border border-[#A67C37]/50 rounded-xl p-3 mb-3.5">
      <h4 class="serif-title text-sm font-bold text-[#0F291E] uppercase mb-1">✒️ Başhandikapçı &amp; Bülten Notu</h4>
      <ul class="space-y-1 text-xs text-[#18181B] list-disc pl-4 font-medium">
        ${h.xai_notes.map(n => `<li>${cleanXaiNote(n)}</li>`).join('')}
      </ul>
    </div>

    <!-- DERECE KARNESİ: YARIŞ BAŞINA 1.-2.-3.-4.-5.'LİK -->
    <div id="careerKarneSection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Derece karnesi (1.–5.'lik yüzdeleri) yükleniyor...</div>
    </div>

    <!-- SON İDMAN: GALOP / SPRINT / KENTER -->
    <div id="idmanSection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Son idman bilgisi yükleniyor...</div>
    </div>

    <!-- YILLIK KARNE & KAZANÇ -->
    <div id="yearlySection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Yıllık karne ve kazanç yükleniyor...</div>
    </div>

    <!-- PİST TERCİHİ VE DERECELERİ -->
    <div id="surfacePrefSection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Kum / Çim / Sentetik tercihi ve dereceleri yükleniyor...</div>
    </div>

    <!-- PİST / ZEMİN / MEVSİM / MESAFE KIRILIMI -->
    <div id="breakdownSection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Pist, zemin, mevsim ve mesafe başarı kırılımı yükleniyor...</div>
    </div>

    <!-- AYNI MESAFE, FARKLI İLLER -->
    <div id="distanceCitySection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Mesafe × il dereceleri yükleniyor...</div>
    </div>

    <!-- İL (HİPODROM) KARNESİ -->
    <div id="citySection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ İl il hipodrom karnesi yükleniyor...</div>
    </div>

    <!-- KOŞU SINIFI KARNESİ: GRUP / KV / ŞARTLI / HANDİKAP -->
    <div id="classKarneSection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Koşu sınıfı karnesi yükleniyor...</div>
    </div>

    <!-- HANDİKAP PUANI SEYRİ -->
    <div id="hpHistorySection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Handikap puanı seyri yükleniyor...</div>
    </div>

    <!-- AYNI KOŞU BİÇİMİ: bugünkü mesafe + pistteki son koşular (kırmızı alan) -->
    <div id="sameFormatSection" class="border-2 border-[#7A1C1C] bg-[#7A1C1C]/[0.04] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#7A1C1C] py-1 text-center font-bold">⏳ ${race.distance_m} m ${raceSurfaceName(race)} koşuları yükleniyor...</div>
    </div>

    <!-- 1. PİST SEVGİSİ (KUM vs ÇİM vs SENTETİK) & MESAFE KARNESİ -->
    <div id="surfaceAffinitySection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Çim / Kum / Sentetik pist karnesi ve mesafe istatistikleri yükleniyor...</div>
    </div>

    <!-- 2. 3 KUŞAK SOYAĞACI (PEDİGRİ: BABA, ANNE, KISRAK BABASI VE ATALARI) -->
    <div id="pedigreeTreeSection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ 3 Kuşak Soyağacı (Pedigri) tablosu yükleniyor...</div>
    </div>

    <!-- AKRABA İSTATİSTİKLERİ: BABA / ANNE / KISRAK BABASI / KARDEŞLER -->
    <div id="relativesSection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Baba, anne, kısrak babası ve kardeş istatistikleri yükleniyor...</div>
    </div>

    <!-- PİST BAZINDA KOŞULAR (ÇİM / KUM / SENTETİK) -->
    <div id="surfaceRacesSection" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="text-xs text-[#57534E] py-2 text-center">⏳ Çim / Kum / Sentetik koşu listeleri yükleniyor...</div>
    </div>

    <!-- 3. ÖZEL PERFORMANS VE DERECE BÜLTENİ TABLOSU -->
    <div data-tab="kosular" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 mb-3.5">
      <div class="mb-2">
        <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">📑 Özel Performans ve Derece Bülteni (Geçmiş Koşular)</h4>
        <p class="text-[10px] text-[#57534E]">Pist Durumu (P.D), Koşu Zorluğu, Harf Formu (A-E), Bugünkü Kiloya (${h.weight}kg) Göre Performans ve 1200m Normalize Derece</p>
      </div>
      <div id="bankomatHistoryTable" class="text-xs text-[#57534E] py-3 text-center">
        ⏳ Safkanın geçmiş koşu dereceleri derleniyor...
      </div>
    </div>

    <!-- 6-Dimension Bar Breakdown -->
    <div data-tab="ozet" class="bg-white border border-[#D8D2C5] rounded-xl p-3.5 space-y-2">
      <h4 class="serif-title text-sm font-bold text-[#0F291E] uppercase">📊 Handikap Terazi Dağılımı</h4>
      ${metricBar('Kronometre & Derece Puanı', h.metrics.speed_figure, 'bg-[#0F291E]')}
      ${metricBar('Son 6 Koşu Form & Pist Uyumu', h.metrics.form_rating, 'bg-[#1B4332]')}
      ${metricBar('Handikap & Grup Klası', h.metrics.class_rating, 'bg-[#8C5A3C]')}
      ${metricBar('Jokey & Eküri İstikrarı (s20)', h.metrics.jockey_rating, 'bg-[#A67C37]')}
      ${metricBar('Sıklet (Kilo) & Mesafe Uyumu', h.metrics.weight_rating, 'bg-[#7A1C1C]')}
    </div>
  `;

  organizeHorseModal(content);
  modal.classList.remove('hidden');

  const token = ++HORSE_MODAL_TOKEN;
  const showHistoryError = (msg) => {
    if (token !== HORSE_MODAL_TOKEN) return;
    const errHTML = `<div class="text-xs text-[#7A1C1C] py-2 text-center">⚠️ ${esc(msg)}</div>`;
    ['sameFormatSection', 'surfaceAffinitySection', 'pedigreeTreeSection', 'bankomatHistoryTable', 'careerKarneSection', 'classKarneSection', 'hpHistorySection', 'yearlySection', 'citySection', 'surfaceRacesSection', 'relativesSection', 'breakdownSection', 'distanceCitySection', 'surfacePrefSection'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = errHTML;
    });
  };

  // Son idman (koşu idman tablosundan)
  const paintIdman = () => {
    if (token !== HORSE_MODAL_TOKEN) return;
    const el = document.getElementById('idmanSection');
    if (el) el.innerHTML = modalIdmanHTML(race, h);
  };
  paintIdman();
  ensureRaceIdman(race).then(paintIdman);

  if (!h.at_id) {
    showHistoryError('TJK at kimliği aranıyor; geçmiş kayıtları getirilecek…');
    resolveHorseIdentity(race, h)
      .then(() => {
        if (token !== HORSE_MODAL_TOKEN || !isCurrentRace(race)) return;
        openHorseModal(horseNo);
      })
      .catch(err => showHistoryError('TJK at kaydı alınamadı: ' + err.message));
  } else {
    const irk = (race.age_group || '').toLowerCase().includes('arap') ? '2' : ((race.age_group || '').toLowerCase().includes('ingiliz') ? '1' : '');
    fetchJSON(`/api/horse_relatives?at_id=${encodeURIComponent(h.at_id)}&irk=${irk}&part=parents`)
      .then(rel => {
        if (token !== HORSE_MODAL_TOKEN) return;
        const el = document.getElementById('relativesSection');
        if (el) el.innerHTML = relativesHTML(rel, h, race);
        // Kardeşler TJK'da ayrı ve yavaş bir sayfa: geldiğinde kendi kutusuna yerleşir
        fetchJSON(`/api/horse_relatives?at_id=${encodeURIComponent(h.at_id)}&irk=${irk}&part=siblings`)
          .then(sib => {
            if (token !== HORSE_MODAL_TOKEN) return;
            const box = document.getElementById('siblingsBox');
            if (box) box.outerHTML = siblingsHTML(sib.kardesler);
            const sb = document.getElementById('sireSurfaceBox');
            if (sb) sb.outerHTML = sireSurfaceHTML(sib.baba_by_surface, race);
          })
          .catch(() => {
            const box = document.getElementById('siblingsBox');
            if (box) box.innerHTML = '<div class="text-[11px] text-[#7A1C1C]">⚠️ Kardeş bilgisi alınamadı.</div>';
          });
      })
      .catch(err => {
        if (token !== HORSE_MODAL_TOKEN) return;
        const el = document.getElementById('relativesSection');
        if (el) el.innerHTML = `<div class="text-xs text-[#7A1C1C] py-2 text-center">⚠️ Akraba istatistikleri alınamadı: ${esc(err.message)}</div>`;
      });

    const isArab = (race.age_group || '').toLowerCase().includes('arap') ? '1' : '0';
    fetch(`/api/horse_history?at_id=${encodeURIComponent(h.at_id)}&weight=${encodeURIComponent(h.weight)}&dist=${encodeURIComponent(race.distance_m)}&arab=${isArab}`)
      .then(r => r.json())
      .then(json => {
        // Kullanıcı bu arada başka safkan açtıysa eski yanıtı yazma
        if (token !== HORSE_MODAL_TOKEN) return;
        const surfEl = document.getElementById('surfaceAffinitySection');
        const pedEl = document.getElementById('pedigreeTreeSection');
        const tblEl = document.getElementById('bankomatHistoryTable');
        if (!json.ok || !json.data) {
          showHistoryError(`TJK safkan sayfası alınamadı${json.error ? ': ' + json.error : ''}`);
          return;
        }

        const d = deepEscape(json.data);
        d._full = true;  // tüm mesafeler ve pist listeleri dahil
        STATE.extras[h.at_id] = d;
        if (isCurrentRace(race)) paintHorseExtras(race, h);
        const ck = document.getElementById('careerKarneSection');
        if (ck) ck.innerHTML = careerKarneHTML(d);
        const cl = document.getElementById('classKarneSection');
        if (cl) cl.innerHTML = classKarneHTML(d);
        const hpEl = document.getElementById('hpHistorySection');
        if (hpEl) hpEl.innerHTML = hpHistoryHTML(d);
        const yEl = document.getElementById('yearlySection');
        if (yEl) yEl.innerHTML = yearlyHTML(d);
        const cEl = document.getElementById('citySection');
        if (cEl) cEl.innerHTML = cityHTML(d);
        const spEl = document.getElementById('surfacePrefSection');
        if (spEl) spEl.innerHTML = surfacePrefModalHTML(d.surface_pref, race, h);
        const bEl = document.getElementById('breakdownSection');
        if (bEl) bEl.innerHTML = `
          <div class="mb-2">
            <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🌦️ Pist • Zemin • Mevsim • Mesafe Başarısı</h4>
            <p class="text-[10px] text-[#57534E]">Tüm kariyer (${d.breakdowns ? d.breakdowns.races : 0} koşu) • yarış başına yüzdeler</p>
          </div>${breakdownHTML(d.breakdowns, race)}`;
        const dEl = document.getElementById('distanceCitySection');
        if (dEl) dEl.innerHTML = distanceCityHTML(d, race, h);
        STATE.modalSurfaceRaces = d.surface_races || {};
        STATE.modalWeight = h.weight;
        STATE.sameFormatOpen = true;
        renderSameFormat(race, h);
        const todaySurf = (race.surface || '').includes('Çim') ? 'Çim' : (race.surface || '').includes('Sentetik') ? 'Sentetik' : 'Kum';
        renderSurfaceRaces(STATE.modalSurfaceRaces[todaySurf] && STATE.modalSurfaceRaces[todaySurf].length ? todaySurf
          : (['Çim', 'Kum', 'Sentetik'].find(k => (STATE.modalSurfaceRaces[k] || []).length) || todaySurf));

        // A) Surface Affinity (Kum vs Çim vs Sentetik)
        if (surfEl) {
          const ss = d.surface_summary || {};
          const surfaces = [
            { key: 'Çim', icon: '🌱', barCls: 'bg-[#1B4332]', badgeCls: 'text-[#0F291E] bg-[#1B4332]/10 border-[#1B4332]/30' },
            { key: 'Kum', icon: '🏜️', barCls: 'bg-[#8C5A3C]', badgeCls: 'text-[#8C5A3C] bg-[#8C5A3C]/10 border-[#8C5A3C]/30' },
            { key: 'Sentetik', icon: '⚡', barCls: 'bg-[#3F3F46]', badgeCls: 'text-[#3F3F46] bg-[#E4E4E7] border-[#A1A1AA]' }
          ];
          const tot = ss['TOPLAM'] || { starts: 0, w1: 0, w2: 0, w3: 0, w4: 0, earnings: '0 t' };

          const ds = d.detailed_stats || {};
          const pistDurumRows = ds['Pist'] || [];
          const mesafeKey = Object.keys(ds).find(k => k.startsWith('Mesafe')) || '';
          const mesafeRows = ds[mesafeKey] || [];

          surfEl.innerHTML = `
            <div class="flex items-center justify-between mb-2">
              <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🏟️ Pist Yatkınlığı (Çim • Kum • Sentetik)</h4>
              <span class="text-[10px] text-[#57534E] font-bold mono">Toplam: ${tot.starts} Koşu (${tot.w1} Birincilik)</span>
            </div>
            <div class="mb-3 px-3 py-2 rounded-lg bg-[#0F291E] text-[#F9F6F0] text-xs font-bold flex items-center gap-2">
              <span class="text-[#D4AF37]">🏆</span>
              <span>${d.fav_surface_verdict || ''}</span>
            </div>

            <div class="space-y-2 mb-3">
              ${surfaces.map(sf => {
                const st = ss[sf.key] || { starts: 0, w1: 0, w2: 0, w3: 0, w4: 0, win_pct: 0, podium_pct: 0, tabela_pct: 0, affinity_score: 0, earnings: '0 t' };
                return `
                  <div class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2]">
                    <div class="flex items-center justify-between text-xs mb-1">
                      <div class="flex items-center gap-1.5">
                        <span>${sf.icon}</span>
                        <strong class="text-[#18181B] uppercase">${sf.key} PİST</strong>
                        <span class="px-1.5 py-0.5 rounded border text-[10px] font-bold mono ${sf.badgeCls}">
                          ${st.starts} Koşu: ${st.w1}-${st.w2}-${st.w3}-${st.w4}-${st.w5 || 0}
                        </span>
                      </div>
                      <span class="text-[11px] font-extrabold text-[#0F291E] mono">Uyum: ${st.affinity_score}/100</span>
                    </div>
                    <div class="h-2 bg-[#E8E3D8] rounded-full overflow-hidden mb-1.5">
                      <div class="h-full ${sf.barCls} rounded-full" style="width: ${st.affinity_score}%"></div>
                    </div>
                    <div class="flex items-center justify-between text-[10px] text-[#57534E] mono">
                      <span>Birincilik: <strong class="text-[#18181B]">%${st.win_pct}</strong></span>
                      <span>İlk 3: <strong class="text-[#0F291E]">%${st.podium_pct}</strong></span>
                      <span>Tabela: <strong class="text-[#8C5A3C]">%${st.tabela_pct}</strong></span>
                      <span>Kazanç: <strong class="text-[#18181B]">${st.earnings}</strong></span>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>

            ${(pistDurumRows.length || mesafeRows.length) ? `
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-[#E2DDD2] text-[11px]">
                ${pistDurumRows.length ? `
                  <div class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2]">
                    <div class="text-[10px] font-extrabold text-[#8C5A3C] uppercase mb-1">🌧️ Zemin Durumu Karnesi</div>
                    <div class="space-y-1 mono text-[10px]">
                      ${pistDurumRows.map(r => `
                        <div class="flex justify-between">
                          <span class="text-[#44403C]">${r[0]} (${r[1]})</span>
                          <span class="text-[#18181B] font-bold">${r[2]}K • 1.(${r[3]}) 2.(${r[4]}) 3.(${r[5]})</span>
                        </div>
                      `).join('')}
                    </div>
                  </div>
                ` : ''}
                ${mesafeRows.length ? `
                  <div class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2]">
                    <div class="text-[10px] font-extrabold text-[#0F291E] uppercase mb-1">📏 Mesafe Karnesi (${mesafeKey})</div>
                    <div class="space-y-1 mono text-[10px]">
                      ${mesafeRows.map(r => `
                        <div class="flex justify-between">
                          <span class="text-[#44403C]">${r[0]}m</span>
                          <span class="text-[#18181B] font-bold">${r[1]}K • 1.(${r[2]}) 2.(${r[3]}) 3.(${r[4]})</span>
                        </div>
                      `).join('')}
                    </div>
                  </div>
                ` : ''}
              </div>
            ` : ''}
          `;
        }

        // B) 3-Generation Pedigree Tree
        if (pedEl) {
          const p = d.pedigree;
          if (!p) {
            pedEl.innerHTML = `
              <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase mb-2">🧬 Soyağacı (Orijin)</h4>
              <div class="grid grid-cols-3 gap-2 text-xs">
                <div class="bg-[#FAF8F3] p-2.5 rounded-lg border border-[#E2DDD2]"><span class="text-[#57534E] block text-[10px]">BABA</span><strong class="text-[#18181B]">${h.sire}</strong></div>
                <div class="bg-[#FAF8F3] p-2.5 rounded-lg border border-[#E2DDD2]"><span class="text-[#57534E] block text-[10px]">ANNE</span><strong class="text-[#18181B]">${h.dam}</strong></div>
                <div class="bg-[#FAF8F3] p-2.5 rounded-lg border border-[#E2DDD2]"><span class="text-[#57534E] block text-[10px]">KISRAK BABASI</span><strong class="text-[#7A1C1C]">${h.damsire || '-'}</strong></div>
              </div>
            `;
          } else {
            pedEl.innerHTML = `
              <div class="mb-2.5">
                <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🧬 3 Kuşak Soyağacı (Pedigri Şeması)</h4>
                <p class="text-[10px] text-[#57534E]">Baba, Anne, Kısrak Babası ve 3. Kuşak Kan Hattı</p>
              </div>

              <div class="space-y-2.5 text-[11px]">
                <!-- BABA HATTI -->
                <div class="bg-[#FAF8F3] border border-[#0F291E]/30 rounded-xl p-2.5">
                  <div class="text-[9px] font-extrabold text-[#0F291E] uppercase mb-1.5">♂ BABA KAN HATTI (AYGIR SOYU)</div>
                  <div class="grid grid-cols-12 gap-1.5 items-center">
                    <div class="col-span-4 bg-[#0F291E] text-[#F9F6F0] p-2 rounded-lg">
                      <div class="text-[9px] text-[#D4AF37] font-bold">BABA</div>
                      <div class="font-extrabold text-xs leading-tight">${p.baba}</div>
                    </div>
                    <div class="col-span-4 space-y-1.5">
                      <div class="bg-white p-1.5 rounded border border-[#D8D2C5]">
                        <div class="text-[8px] text-[#57534E]">Baba Babası</div>
                        <div class="font-bold text-[#18181B] text-[10px] leading-tight">${p.baba_baba}</div>
                      </div>
                      <div class="bg-white p-1.5 rounded border border-[#D8D2C5]">
                        <div class="text-[8px] text-[#57534E]">Baba Annesi</div>
                        <div class="font-bold text-[#18181B] text-[10px] leading-tight">${p.baba_anne}</div>
                      </div>
                    </div>
                    <div class="col-span-4 space-y-1 text-[9px] text-[#44403C]">
                      <div class="bg-white px-1.5 py-0.5 rounded border border-[#E2DDD2] truncate">♂ ${p.baba_baba_baba}</div>
                      <div class="bg-white px-1.5 py-0.5 rounded border border-[#E2DDD2] truncate">♀ ${p.baba_baba_anne}</div>
                      <div class="bg-white px-1.5 py-0.5 rounded border border-[#E2DDD2] truncate">♂ ${p.baba_anne_baba}</div>
                      <div class="bg-white px-1.5 py-0.5 rounded border border-[#E2DDD2] truncate">♀ ${p.baba_anne_anne}</div>
                    </div>
                  </div>
                </div>

                <!-- ANNE & KISRAK BABASI HATTI -->
                <div class="bg-[#FAF8F3] border border-[#8C5A3C]/40 rounded-xl p-2.5">
                  <div class="text-[9px] font-extrabold text-[#7A1C1C] uppercase mb-1.5">♀ ANNE KAN HATTI (KISRAK &amp; KISRAK BABASI)</div>
                  <div class="grid grid-cols-12 gap-1.5 items-center">
                    <div class="col-span-4 bg-[#7A1C1C] text-white p-2 rounded-lg">
                      <div class="text-[9px] text-[#F7F1E3] font-bold">ANNE</div>
                      <div class="font-extrabold text-xs leading-tight">${p.anne}</div>
                    </div>
                    <div class="col-span-4 space-y-1.5">
                      <div class="bg-[#F7F1E3] p-1.5 rounded border border-[#A67C37]">
                        <div class="text-[8px] text-[#7A1C1C] font-bold">Kısrak Babası</div>
                        <div class="font-extrabold text-[#18181B] text-[10px] leading-tight">${p.anne_baba}</div>
                      </div>
                      <div class="bg-white p-1.5 rounded border border-[#D8D2C5]">
                        <div class="text-[8px] text-[#57534E]">Anne Annesi</div>
                        <div class="font-bold text-[#18181B] text-[10px] leading-tight">${p.anne_anne}</div>
                      </div>
                    </div>
                    <div class="col-span-4 space-y-1 text-[9px] text-[#44403C]">
                      <div class="bg-white px-1.5 py-0.5 rounded border border-[#E2DDD2] truncate">♂ ${p.anne_baba_baba}</div>
                      <div class="bg-white px-1.5 py-0.5 rounded border border-[#E2DDD2] truncate">♀ ${p.anne_baba_anne}</div>
                      <div class="bg-white px-1.5 py-0.5 rounded border border-[#E2DDD2] truncate">♂ ${p.anne_anne_baba}</div>
                      <div class="bg-white px-1.5 py-0.5 rounded border border-[#E2DDD2] truncate">♀ ${p.anne_anne_anne}</div>
                    </div>
                  </div>
                </div>
              </div>
            `;
          }
        }

        // C) Past Races Performance Table
        if (!tblEl) return;
        if (!d.races || !d.races.length) {
          tblEl.innerHTML = `<span class="text-[#78716C]">Bu safkanın geçmiş yarış kaydı bulunamadı.</span>`;
          return;
        }
        const rows = d.races;
        const sum = d.summary;
        const gradeBadge = g => {
          const map = {
            A: 'bg-[#0F291E] text-[#E6C762]',
            B: 'bg-[#1B4332]/15 text-[#0F291E] border border-[#1B4332]/30',
            C: 'bg-[#F7F1E3] text-[#8C5A3C] border border-[#A67C37]/40',
            D: 'bg-[#EFECE4] text-[#57534E]',
            E: 'bg-[#7A1C1C]/10 text-[#7A1C1C]'
          };
          return `<span class="px-1.5 py-0.5 rounded font-extrabold text-[10px] mono ${map[g] || map.C}">${g}</span>`;
        };

        tblEl.innerHTML = `
          <div class="grid grid-cols-3 gap-2 mb-3 text-center bg-[#FAF8F3] p-2 rounded-lg border border-[#E2DDD2]">
            <div>
              <div class="text-[9px] text-[#57534E] font-bold uppercase">ORT. PERFORMANS</div>
              <div class="text-xs font-extrabold text-[#0F291E] mono">${sum.avg_performans} <span class="text-[10px] text-[#57534E]">(Max: ${sum.max_performans})</span></div>
            </div>
            <div>
              <div class="text-[9px] text-[#57534E] font-bold uppercase">KİLOYA GÖRE ORT.</div>
              <div class="text-xs font-extrabold text-[#18181B] mono">${sum.avg_kiloya_gore}</div>
            </div>
            <div>
              <div class="text-[9px] text-[#57534E] font-bold uppercase">ORTALAMA POZ.</div>
              <div class="text-xs font-extrabold text-[#8C5A3C] mono">%${sum.avg_poz_pct}</div>
            </div>
          </div>
          <div class="overflow-x-auto -mx-1">
            <table class="w-full text-left text-[11px] whitespace-nowrap">
              <thead>
                <tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase">
                  <th class="pb-1.5 px-1">Tarih/Şehir</th>
                  <th class="pb-1.5 px-1">Şart</th>
                  <th class="pb-1.5 px-1">Pist</th>
                  <th class="pb-1.5 px-1">P.D</th>
                  <th class="pb-1.5 px-1 text-right">HP</th>
                  <th class="pb-1.5 px-1 text-center">Sıra</th>
                  <th class="pb-1.5 px-1 text-right">Perf.</th>
                  <th class="pb-1.5 px-1 text-right">Zorluk</th>
                  <th class="pb-1.5 px-1 text-center">Form</th>
                  <th class="pb-1.5 px-1 text-right" title="O koşudaki kilosu ve bugünkü kiloya göre farkı">Kilo</th>
                  <th class="pb-1.5 px-1 text-right">Kiloya G.</th>
                  <th class="pb-1.5 px-1 text-right" title="1200m Normalize Derece">Norm.Der</th>
                  <th class="pb-1.5 px-1 text-right">Poz%</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-[#E8E3D8] mono">
                ${rows.map(r => `
                  <tr class="hover:bg-[#FAF8F3]">
                    <td class="py-1.5 px-1 text-[#18181B] font-sans"><strong>${r.tarih.slice(0,5)}</strong> <span class="text-[10px] text-[#57534E]">${r.sehir}</span></td>
                    <td class="py-1.5 px-1 text-[#44403C] font-sans truncate max-w-[90px]" title="${r.sart}">${r.sart}</td>
                    <td class="py-1.5 px-1 text-[#18181B] font-semibold">${r.pist}</td>
                    <td class="py-1.5 px-1 text-[#8C5A3C] font-bold" title="${r.pd_label || ''}${r.penetrometre ? ' • Penetrometre ' + r.penetrometre : ''}">${r.pd}${r.penetrometre ? `<span class="text-[9px] text-[#78716C]"> ${r.penetrometre}</span>` : ''}</td>
                    <td class="py-1.5 px-1 text-right text-[#18181B] font-bold">${r.hp}</td>
                    <td class="py-1.5 px-1 text-center font-extrabold ${r.sira <= 3 ? 'text-[#0F291E]' : 'text-[#57534E]'}">${r.sira}</td>
                    <td class="py-1.5 px-1 text-right font-bold text-[#18181B]">${r.performans.toFixed(2)}</td>
                    <td class="py-1.5 px-1 text-right text-[#57534E]">${r.zorluk.toFixed(1)}</td>
                    <td class="py-1.5 px-1 text-center">${gradeBadge(r.form)}</td>
                    <td class="py-1.5 px-1 text-right">${r.siklet ?? '-'}${kgDiffHTML(r.siklet, h.weight)}</td>
                    <td class="py-1.5 px-1 text-right font-bold text-[#0F291E]">${r.kiloya_gore.toFixed(2)}</td>
                    <td class="py-1.5 px-1 text-right text-[#7A1C1C] font-bold" title="Gerçek Derece: ${r.gercek_derece}">${r.norm_1200_derece}</td>
                    <td class="py-1.5 px-1 text-right text-[#44403C]">%${r.poz_pct}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `;
      })
      .catch(err => showHistoryError(`TJK bağlantı hatası: ${err.message}`));
  }
}

const SURF_STYLE = {
  'Çim': { icon: '🌱', on: 'bg-[#1B4332] text-[#F9F6F0]', text: 'text-[#0F291E]' },
  'Kum': { icon: '🏜️', on: 'bg-[#8C5A3C] text-[#F9F6F0]', text: 'text-[#8C5A3C]' },
  'Sentetik': { icon: '⚡', on: 'bg-[#3F3F46] text-[#F9F6F0]', text: 'text-[#3F3F46]' },
};

function surfMix(sf) {
  if (!sf) return '';
  return ['Çim', 'Kum', 'Sentetik'].filter(k => sf[k]).map(k => `<span class="${SURF_STYLE[k].text}">${k[0]}${sf[k]}</span>`).join(' ');
}

function yearlyHTML(d) {
  const rows = d.yearly || [];
  const head = `<h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">📅 Yıllık Karne &amp; Kazanç</h4>`;
  if (!rows.length) return head + '<div class="text-xs text-[#78716C] mt-1">Henüz koşu kaydı yok.</div>';
  return `
    <div class="mb-2">${head}<p class="text-[10px] text-[#57534E]">Her yılın koşu sayısı, 1.–5.'likleri, pist dağılımı (Ç/K/S) ve TJK resmi kazancı</p></div>
    <div class="overflow-x-auto -mx-1">
      <table class="w-full text-[11px] whitespace-nowrap mono">
        <thead><tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase font-sans">
          <th class="pb-1 px-1 text-left">Yıl</th><th class="pb-1 px-1 text-right">K</th><th class="pb-1 px-1 text-right">1-2-3-4-5</th>
          <th class="pb-1 px-1 text-right">1.%</th><th class="pb-1 px-1 text-right">İlk 3</th><th class="pb-1 px-1 text-right">Pist</th>
          <th class="pb-1 px-1 text-right">Kazanç</th>
        </tr></thead>
        <tbody class="divide-y divide-[#E8E3D8]">
          ${rows.map(y => `
            <tr>
              <td class="py-1.5 px-1 font-sans font-extrabold text-[#0F291E]">${y.year}</td>
              <td class="py-1.5 px-1 text-right">${y.starts}</td>
              <td class="py-1.5 px-1 text-right text-[#57534E]">${y.w1}-${y.w2}-${y.w3}-${y.w4}-${y.w5}</td>
              <td class="py-1.5 px-1 text-right font-bold text-[#0F291E]">%${y.win_pct}</td>
              <td class="py-1.5 px-1 text-right font-bold">%${y.top3_pct}</td>
              <td class="py-1.5 px-1 text-right text-[10px] font-bold">${surfMix(y.surfaces)}</td>
              <td class="py-1.5 px-1 text-right font-extrabold text-[#8C5A3C]">${y.earnings || '-'}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function cityHTML(d) {
  const rows = d.by_city || [];
  const head = `<h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🗺️ İl İl Hipodrom Karnesi</h4>`;
  if (!rows.length) return head + '<div class="text-xs text-[#78716C] mt-1">Henüz koşu kaydı yok.</div>';
  const best = rows.filter(r => r.starts >= 2).sort((a, b) => b.top3_pct - a.top3_pct)[0];
  return `
    <div class="flex items-start justify-between gap-2 mb-2">
      <div>${head}<p class="text-[10px] text-[#57534E]">Tüm kariyer • İkramiye: koşulardan kazanılan yarış ikramiyelerinin toplamı</p></div>
      ${best ? `<span class="px-2 py-0.5 rounded bg-[#F7F1E3] border border-[#A67C37] text-[10px] font-bold text-[#8C5A3C] whitespace-nowrap">En iyi: ${best.city} %${best.top3_pct}</span>` : ''}
    </div>
    <div class="overflow-x-auto -mx-1">
      <table class="w-full text-[11px] whitespace-nowrap mono">
        <thead><tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase font-sans">
          <th class="pb-1 px-1 text-left">Hipodrom</th><th class="pb-1 px-1 text-right">K</th><th class="pb-1 px-1 text-right">1-2-3</th>
          <th class="pb-1 px-1 text-right">1.%</th><th class="pb-1 px-1 text-right">İlk 3</th><th class="pb-1 px-1 text-right">İlk 5</th>
          <th class="pb-1 px-1 text-right">Ort.S</th><th class="pb-1 px-1 text-right">Pist</th><th class="pb-1 px-1 text-right">İkramiye</th>
        </tr></thead>
        <tbody class="divide-y divide-[#E8E3D8]">
          ${rows.map(c => `
            <tr>
              <td class="py-1.5 px-1 font-sans font-extrabold text-[#18181B]">${c.city}</td>
              <td class="py-1.5 px-1 text-right">${c.starts}</td>
              <td class="py-1.5 px-1 text-right text-[#57534E]">${c.w1}-${c.w2}-${c.w3}</td>
              <td class="py-1.5 px-1 text-right font-bold text-[#0F291E]">%${c.win_pct}</td>
              <td class="py-1.5 px-1 text-right font-extrabold text-[#0F291E]">%${c.top3_pct}</td>
              <td class="py-1.5 px-1 text-right">%${c.top5_pct}</td>
              <td class="py-1.5 px-1 text-right text-[#57534E]">${c.avg_pos ?? '-'}</td>
              <td class="py-1.5 px-1 text-right text-[10px] font-bold">${surfMix(c.surfaces)}</td>
              <td class="py-1.5 px-1 text-right font-bold text-[#8C5A3C]">${c.earnings}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;
}

// Bugünkü kilo ile o koşudaki kilo farkı: bugün daha ağırsa kırmızı (+), daha hafifse yeşil (−)
function kgDiffHTML(past, today) {
  const p = parseFloat(past), t = parseFloat(today);
  if (!p || !t) return '';
  const d = Math.round((t - p) * 10) / 10;
  if (!d) return '<span class="text-[9px] text-[#78716C]"> =</span>';
  return `<span class="text-[9px] font-bold ${d > 0 ? 'text-[#7A1C1C]' : 'text-[#0F291E]'}" title="Bugün ${t} kg: o koşuya göre ${d > 0 ? d + ' kg daha ağır' : -d + ' kg daha hafif'}"> ${d > 0 ? '+' : ''}${d}</span>`;
}

function parseDMY(s) { const [d, m, y] = (s || '').split('.'); return new Date(+y, +m - 1, +d).getTime() || 0; }

// AYNI KOŞU BİÇİMİ: bugünkü mesafe ve pistteki son koşular (en yeni üstte)
function renderSameFormat(race, h) {
  const el = document.getElementById('sameFormatSection');
  if (!el) return;
  const surf = raceSurfaceName(race);
  const dist = race.distance_m;
  const today = parseFloat(h.weight);
  const raceDay = parseDMY((STATE.program.date || '').replace(/\//g, '.'));
  const list = ((STATE.modalSurfaceRaces || {})[surf] || []).filter(r => r.msf === dist && (!raceDay || parseDMY(r.tarih) < raceDay))
    .sort((a, b) => parseDMY(b.tarih) - parseDMY(a.tarih));
  const fin = list.filter(r => r.sira !== '-');
  const wins = fin.filter(r => r.sira === 1).length;
  const top3 = fin.filter(r => r.sira <= 3).length;
  const kgs = list.map(r => parseFloat(r.siklet)).filter(Boolean);
  const best = list.filter(r => r.derece).map(r => r.derece).sort()[0];
  const ow = h.over_weight ? ` <span class="text-[#7A1C1C]">(fazla kilo +${h.over_weight} dahil)</span>` : '';
  const head = `
    <div class="flex items-center justify-between gap-2 flex-wrap">
      <button onclick="STATE.sameFormatOpen = !STATE.sameFormatOpen; renderSameFormat(STATE.program.races[STATE.currentRaceIndex], STATE.program.races[STATE.currentRaceIndex].horses.find(x => x.no === ${h.no}))"
        class="px-3 py-1.5 rounded-lg bg-[#7A1C1C] text-white text-[12px] font-extrabold shadow-sm">
        🔴 Son ${dist} m ${surf} koşuları (${list.length}) ${STATE.sameFormatOpen ? '▲' : '▼'}
      </button>
      <div class="text-[11px] text-[#18181B]">⚖️ Bugün <strong class="mono">${h.weight} kg</strong>${ow}${kgs.length ? ` • bu koşularda ort. <span class="mono">${(kgs.reduce((a, b) => a + b, 0) / kgs.length).toFixed(1)} kg</span>` : ''}</div>
    </div>`;
  if (!list.length) {
    el.innerHTML = head + `<div class="text-xs text-[#7A1C1C] mt-2">Bu safkan daha önce ${dist} m ${surf} pistte koşmadı.</div>`;
    return;
  }
  const summary = `<div class="text-[11px] text-[#44403C] mt-2">${list.length} koşu • <strong>${wins}</strong> birincilik • İlk 3: <strong>${top3}</strong> (%${fin.length ? Math.round(top3 / fin.length * 100) : 0})${best ? ` • en iyi derece <span class="mono text-[#7A1C1C] font-bold">${best}</span>` : ''}</div>`;
  el.innerHTML = head + summary + (STATE.sameFormatOpen ? `
    <div class="overflow-x-auto -mx-1 mt-2 max-h-80 overflow-y-auto">
      <table class="w-full text-[11px] whitespace-nowrap mono">
        <thead class="sticky top-0 bg-[#FBF5F3]"><tr class="text-[9px] text-[#7A1C1C] border-b border-[#7A1C1C]/30 uppercase font-sans">
          <th class="pb-1 px-1 text-left">Tarih</th><th class="pb-1 px-1 text-left">Şehir</th><th class="pb-1 px-1">P.D</th>
          <th class="pb-1 px-1 text-center">Sıra</th><th class="pb-1 px-1 text-right">Derece</th>
          <th class="pb-1 px-1 text-right" title="O koşudaki kilo; yanında bugüne göre fark">Kilo</th>
          <th class="pb-1 px-1 text-left">Jokey</th><th class="pb-1 px-1 text-left">Sınıf</th><th class="pb-1 px-1 text-right">St</th><th class="pb-1 px-1 text-right">Gny</th>
        </tr></thead>
        <tbody class="divide-y divide-[#7A1C1C]/15">
          ${list.map(r => `<tr>
            <td class="py-1 px-1">${r.tarih}</td>
            <td class="py-1 px-1 font-sans">${r.sehir}</td>
            <td class="py-1 px-1 text-[#8C5A3C] font-bold">${r.pd}</td>
            <td class="py-1 px-1 text-center font-extrabold ${r.sira !== '-' && r.sira <= 3 ? 'text-[#0F291E]' : 'text-[#57534E]'}">${r.sira}</td>
            <td class="py-1 px-1 text-right text-[#7A1C1C] font-bold">${r.derece || '-'}</td>
            <td class="py-1 px-1 text-right">${r.siklet ?? '-'}${kgDiffHTML(r.siklet, today)}</td>
            <td class="py-1 px-1 font-sans">${r.jokey}</td>
            <td class="py-1 px-1 font-sans" title="${r.kcins}">${r.sinif}</td>
            <td class="py-1 px-1 text-right">${r.kulvar || '-'}</td>
            <td class="py-1 px-1 text-right">${r.gny || '-'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="text-[9px] text-[#78716C] mt-1">Kilo farkı: <span class="text-[#7A1C1C] font-bold">+</span> bugün daha ağır, <span class="text-[#0F291E] font-bold">−</span> bugün daha hafif. Bugünkü kilo bültenden anlık alınır.</div>` : '');
}

function renderSurfaceRaces(active) {
  const el = document.getElementById('surfaceRacesSection');
  if (!el) return;
  const all = STATE.modalSurfaceRaces || {};
  const list = all[active] || [];
  el.innerHTML = `
    <div class="flex items-center justify-between mb-2 gap-2 flex-wrap">
      <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🏟️ Pist Bazında Koşular</h4>
      <div class="flex gap-1">
        ${['Çim', 'Kum', 'Sentetik'].map(k => `
          <button onclick="renderSurfaceRaces('${k}')" class="px-2.5 py-1 rounded-md text-[11px] font-bold ${k === active ? SURF_STYLE[k].on : 'bg-[#EFECE4] text-[#44403C]'}">
            ${SURF_STYLE[k].icon} ${k} <span class="mono opacity-80">(${(all[k] || []).length})</span>
          </button>`).join('')}
      </div>
    </div>
    ${list.length ? `
      <div class="overflow-x-auto -mx-1 max-h-80 overflow-y-auto">
        <table class="w-full text-[11px] whitespace-nowrap mono">
          <thead class="sticky top-0 bg-white"><tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase font-sans">
            <th class="pb-1 px-1 text-left">Tarih</th><th class="pb-1 px-1 text-left">Şehir</th><th class="pb-1 px-1 text-right">Msf</th>
            <th class="pb-1 px-1">P.D</th><th class="pb-1 px-1 text-center">Sıra</th><th class="pb-1 px-1 text-right">Derece</th>
            <th class="pb-1 px-1 text-left">Sınıf</th><th class="pb-1 px-1 text-right">Kilo</th><th class="pb-1 px-1 text-left">Jokey</th>
            <th class="pb-1 px-1 text-right">İkramiye</th>
          </tr></thead>
          <tbody class="divide-y divide-[#E8E3D8]">
            ${list.map(r => `
              <tr>
                <td class="py-1 px-1">${r.tarih}</td>
                <td class="py-1 px-1 font-sans">${r.sehir}</td>
                <td class="py-1 px-1 text-right">${r.msf}</td>
                <td class="py-1 px-1 text-[#8C5A3C] font-bold" title="${r.penetrometre ? 'Penetrometre ' + r.penetrometre : ''}">${r.pd}${r.penetrometre ? `<span class="text-[9px] text-[#78716C]"> ${r.penetrometre}</span>` : ''}</td>
                <td class="py-1 px-1 text-center font-extrabold ${r.sira !== '-' && r.sira <= 3 ? 'text-[#0F291E]' : 'text-[#57534E]'}">${r.sira}</td>
                <td class="py-1 px-1 text-right text-[#7A1C1C] font-bold">${r.derece || '-'}</td>
                <td class="py-1 px-1 font-sans" title="${r.kcins}">${r.sinif}</td>
                <td class="py-1 px-1 text-right">${r.siklet ?? '-'}${kgDiffHTML(r.siklet, STATE.modalWeight)}</td>
                <td class="py-1 px-1 font-sans">${r.jokey}</td>
                <td class="py-1 px-1 text-right font-bold text-[#8C5A3C]">${r.ikramiye || '-'}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>` : `<div class="text-xs text-[#78716C] py-1">Bu safkan ${active} pistte hiç koşmadı.</div>`}
  `;
}

// Pist / zemin / mevsim / mesafe kırılım tabloları (at ve akrabaları için ortak)
function breakdownHTML(b, race) {
  if (!b || !b.races) return '<div class="text-xs text-[#78716C]">Koşu kaydı yok.</div>';
  const today = race ? raceSurfaceName(race) : null;
  const todayBucket = race ? (race.distance_m <= 1200 ? 'Sprint' : race.distance_m <= 1500 ? '1300' : race.distance_m <= 1700 ? 'Mil' : race.distance_m <= 2000 ? 'Orta' : 'Uzun') : null;
  const table = (title, rows, isToday) => rows && rows.length ? `
    <div class="bg-[#FAF8F3] rounded-lg p-2 border border-[#E2DDD2]">
      <div class="text-[9px] font-extrabold text-[#8C5A3C] uppercase mb-1">${title}</div>
      <table class="w-full text-[10px] mono">
        <thead><tr class="text-[8px] text-[#78716C] uppercase font-sans"><th class="text-left font-bold"></th><th class="text-right font-bold">K</th><th class="text-right font-bold">1.%</th><th class="text-right font-bold">İlk 3</th><th class="text-right font-bold">İlk 5</th></tr></thead>
        <tbody>
          ${rows.map(r => {
            const hl = isToday && isToday(r.label);
            const strong = r.starts >= 3 && r.top3_pct >= 40;
            return `<tr class="${hl ? 'bg-[#0F291E]/10' : ''}">
              <td class="py-0.5 font-sans font-bold ${hl ? 'text-[#0F291E]' : 'text-[#18181B]'}">${r.label}${hl ? ' ◀' : ''}</td>
              <td class="py-0.5 text-right text-[#57534E]">${r.starts}</td>
              <td class="py-0.5 text-right font-bold text-[#0F291E]">%${r.win_pct}</td>
              <td class="py-0.5 text-right ${strong ? 'font-extrabold text-[#7A1C1C]' : 'font-bold'}">%${r.top3_pct}</td>
              <td class="py-0.5 text-right text-[#44403C]">%${r.top5_pct}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>` : '';
  const cond = b.condition || {};
  return `
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
      ${table('🏟️ Pist', b.surface, l => l === today)}
      ${table('🗓️ Mevsim', b.season, null)}
      ${['Kum', 'Çim', 'Sentetik'].filter(k => cond[k] && cond[k].length).map(k => table(`${SURF_STYLE[k].icon} ${k} Zemin Durumu`, cond[k], null)).join('')}
      ${table('📏 Mesafe', b.distance, l => todayBucket && l.startsWith(todayBucket))}
    </div>
    <div class="text-[9px] text-[#78716C] mt-1.5">◀ bugünkü koşunun pisti/mesafesi • <span class="text-[#7A1C1C] font-bold">kırmızı</span>: en az 3 koşuda %40+ İlk 3</div>
  `;
}

function distanceCityHTML(d, race, h) {
  const todayKg = h && h.weight;
  const groups = d.distance_city_times || [];
  const head = `<h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">📏 Aynı Mesafe, Farklı İller</h4>`;
  if (!groups.length) return head + '<div class="text-xs text-[#78716C] mt-1">Derece kaydı yok.</div>';
  const surf = raceSurfaceName(race);
  const sorted = [...groups].sort((a, b) => ((b.msf === race.distance_m && b.surface === surf) - (a.msf === race.distance_m && a.surface === surf)) || (b.count - a.count));
  return `
    <div class="mb-2">${head}<p class="text-[10px] text-[#57534E]">Her mesafe ve pistte hipodrom hipodrom en iyi ve ortalama derece (bugünkü mesafe en üstte)</p></div>
    <div class="space-y-2 max-h-96 overflow-y-auto">
      ${sorted.map(g => {
        const isToday = g.msf === race.distance_m && g.surface === surf;
        return `
          <div class="rounded-lg p-2 border ${isToday ? 'border-[#0F291E] bg-[#0F291E]/5' : 'border-[#E2DDD2] bg-[#FAF8F3]'}">
            <div class="text-[10px] font-extrabold uppercase mb-1 ${isToday ? 'text-[#0F291E]' : 'text-[#8C5A3C]'}">${g.msf}m ${g.surface}${isToday ? ' • BUGÜNKÜ MESAFE' : ''} <span class="text-[#78716C] font-bold">(${g.count} koşu)</span></div>
            <table class="w-full text-[11px] mono">
              <thead><tr class="text-[8px] text-[#78716C] uppercase font-sans"><th class="text-left">Hipodrom</th><th class="text-right">En İyi</th><th class="text-right" title="En iyi dereceyi yaptığı kilo; yanında bugünkü kiloya göre fark">Kilo</th><th class="text-right">Tarih / Sıra / P.D</th><th class="text-right">Ortalama</th><th class="text-right">K</th></tr></thead>
              <tbody>
                ${g.cities.map((c, i) => `<tr>
                  <td class="py-0.5 font-sans font-bold text-[#18181B]">${c.city}</td>
                  <td class="py-0.5 text-right ${i === 0 ? 'font-extrabold text-[#7A1C1C]' : 'font-bold'}">${c.best}</td>
                  <td class="py-0.5 text-right whitespace-nowrap" title="${c.best_jokey || ''}">${c.best_kg ? c.best_kg : '-'}${kgDiffHTML(c.best_kg, todayKg)}</td>
                  <td class="py-0.5 text-right text-[#57534E] text-[10px]">${c.best_date.slice(0, 5)}.${c.best_date.slice(8)} • ${c.best_sira}. • ${c.best_pd}</td>
                  <td class="py-0.5 text-right text-[#44403C]">${c.avg}</td>
                  <td class="py-0.5 text-right text-[#57534E]">${c.count}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>`;
      }).join('')}
    </div>
  `;
}

// Akrabanın (baba / anne / kısrak babası) yavrularından ayrıntılı kırılım — düğmeyle yüklenir
function loadRelativeBreakdown(kind, atId) {
  const el = document.getElementById(`relbd-${kind}`);
  if (!el) return;
  el.innerHTML = `<div class="text-[11px] text-[#57534E] py-2 text-center">⏳ Yavruların koşu kayıtları TJK'dan derleniyor (aygırlarda 10–20 sn sürebilir)...</div>`;
  const race = STATE.program.races[STATE.currentRaceIndex];
  fetchJSON(`/api/relative_breakdown?kind=${kind}&at_id=${encodeURIComponent(atId)}`)
    .then(d => {
      const box = document.getElementById(`relbd-${kind}`);
      if (!box) return;
      const note = d.kind === 'anne'
        ? `Annenin koşmuş ${d.sample_size} yavrusu (bu safkan dahil) • ${d.breakdowns.races} koşu`
        : `${d.is_sample ? `Örneklem: koşmuş ${d.sample_size} tayı` : `Koşmuş ${d.sample_size} tayı`} • ${d.breakdowns.races} koşu${d.is_sample ? ` (TJK'da toplam ${d.offspring_listed} kayıtlı tay)` : ''}`;
      box.innerHTML = `<div class="text-[10px] text-[#57534E] mb-1.5">${note}</div>${breakdownHTML(d.breakdowns, race)}`;
    })
    .catch(err => {
      const box = document.getElementById(`relbd-${kind}`);
      if (box) box.innerHTML = `<div class="text-[11px] text-[#7A1C1C] py-1">⚠️ Alınamadı: ${esc(err.message)} <button onclick="loadRelativeBreakdown('${kind}', '${atId}')" class="underline font-bold">Tekrar dene</button></div>`;
    });
}

function relativeBreakdownSlot(kind, atId, label) {
  return `
    <div id="relbd-${kind}" class="mt-2 pt-2 border-t border-[#E2DDD2]">
      <button onclick="loadRelativeBreakdown('${kind}', '${atId}')" class="w-full py-1.5 rounded-md bg-[#0F291E] text-[#F9F6F0] text-[11px] font-bold">
        🔍 ${label}: Pist • Zemin • Mevsim • Mesafe Analizi
      </button>
    </div>`;
}

function relativeCard(title, tone, blk, opts = {}) {
  if (!blk) {
    return `<div class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2]"><div class="text-[10px] font-extrabold uppercase ${tone}">${title}</div><div class="text-[11px] text-[#78716C] mt-1">TJK istatistiği bulunamadı.</div></div>`;
  }
  const stat = (label, val, strong) => `<div><div class="text-[9px] text-[#57534E] font-bold">${label}</div><div class="text-xs mono ${strong ? 'font-extrabold text-[#0F291E]' : 'font-bold text-[#18181B]'}">${val}</div></div>`;
  return `
    <div class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2]">
      <div class="flex items-center justify-between gap-2">
        <div class="text-[10px] font-extrabold uppercase ${tone}">${title}</div>
        <div class="text-[10px] text-[#57534E]">${[blk.country, blk.breed].filter(Boolean).join(' • ')}</div>
      </div>
      <div class="serif-title text-base font-bold text-[#18181B] leading-tight mb-1.5">${blk.name}</div>
      <div class="grid grid-cols-4 gap-1.5 text-center">
        ${stat(opts.runnersLabel || 'Koşan Tay', blk.runners)}
        ${blk.winners ? stat('Kazanan Yavru', `${blk.winners}${blk.winners_pct ? ` <span class="text-[9px] text-[#57534E]">%${blk.winners_pct}</span>` : ''}`) : stat('Koşu', blk.starts)}
        ${stat('1.%', '%' + blk.win_pct, true)}
        ${stat('İlk 3', '%' + blk.top3_pct, true)}
      </div>
      <div class="flex justify-between text-[10px] text-[#57534E] mono mt-1.5">
        <span>${blk.starts} koşu: ${blk.w1}-${blk.w2}-${blk.w3}-${blk.w4}-${blk.w5}</span>
        <span>İlk 5 %${blk.top5_pct}</span>
        <span class="font-bold text-[#8C5A3C]">${blk.earnings}${/t$/.test(blk.earnings) ? '' : ' t'}</span>
      </div>
      ${opts.extra || ''}
    </div>
  `;
}

function sireSurfaceHTML(bySurfIn, race) {
  const bySurf = bySurfIn || {};
  const today = raceSurfaceName(race);
  return Object.keys(bySurf).length ? `
    <div class="mt-2 pt-2 border-t border-[#E2DDD2]">
      <div class="text-[9px] font-extrabold text-[#57534E] uppercase mb-1">Taylarının pist başarısı</div>
      <div class="grid grid-cols-3 gap-1.5 text-center">
        ${['Çim', 'Kum', 'Sentetik'].filter(k => bySurf[k]).map(k => `
          <div class="rounded p-1.5 ${k === today ? 'bg-[#0F291E] text-[#F9F6F0]' : 'bg-white border border-[#E2DDD2]'}">
            <div class="text-[9px] font-bold ${k === today ? 'text-[#D4AF37]' : 'text-[#57534E]'}">${SURF_STYLE[k].icon} ${k}${k === today ? ' • BUGÜN' : ''}</div>
            <div class="text-[11px] mono font-extrabold">1. %${bySurf[k].win_pct} • İlk3 %${bySurf[k].top3_pct}</div>
            <div class="text-[9px] mono opacity-80">${bySurf[k].starts} koşu</div>
          </div>`).join('')}
      </div>
    </div>` : '';
}

function siblingsHTML(kdIn) {
  const kd = kdIn || { list: [], total: {} };
  return kd.list.length ? `
    <div class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2]">
      <div class="flex items-center justify-between">
        <div class="text-[10px] font-extrabold uppercase text-[#0F291E]">👪 Kardeşler (aynı anneden)</div>
        <div class="text-[10px] mono text-[#57534E]">${kd.total.count} kardeş • ${kd.total.winners} kazanan • ${kd.total.starts} koşu • 1. %${kd.total.win_pct} • İlk 3 %${kd.total.top3_pct}</div>
      </div>
      <div class="overflow-x-auto -mx-1 mt-1.5">
        <table class="w-full text-[11px] whitespace-nowrap mono">
          <thead><tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase font-sans">
            <th class="pb-1 px-1 text-left">Kardeşi</th><th class="pb-1 px-1 text-left">Babası</th><th class="pb-1 px-1 text-right">K</th>
            <th class="pb-1 px-1 text-right">1-2-3-4</th><th class="pb-1 px-1 text-right">1.%</th><th class="pb-1 px-1 text-right">İlk 3</th><th class="pb-1 px-1 text-right">Kazanç</th>
          </tr></thead>
          <tbody class="divide-y divide-[#E8E3D8]">
            ${kd.list.map(k => `
              <tr>
                <td class="py-1 px-1 font-sans font-bold text-[#18181B]">${k.name}</td>
                <td class="py-1 px-1 font-sans text-[#57534E]">${k.sire}</td>
                <td class="py-1 px-1 text-right">${k.starts}</td>
                <td class="py-1 px-1 text-right text-[#57534E]">${k.w1}-${k.w2}-${k.w3}-${k.w4}</td>
                <td class="py-1 px-1 text-right font-bold text-[#0F291E]">%${k.win_pct}</td>
                <td class="py-1 px-1 text-right font-bold">%${k.top3_pct}</td>
                <td class="py-1 px-1 text-right font-bold text-[#8C5A3C]">${k.earnings}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>` : `<div class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2] text-[11px] text-[#78716C]">👪 TJK kayıtlarında yarışmış kardeşi bulunmuyor.</div>`;
}

function relativesHTML(rel, h, race) {
  const today = (race.surface || '').includes('Çim') ? 'Çim' : (race.surface || '').includes('Sentetik') ? 'Sentetik' : 'Kum';
  const sireSurface = rel.baba && rel.baba.by_surface ? sireSurfaceHTML(rel.baba.by_surface, race)
    : (rel.baba ? '<div id="sireSurfaceBox" class="mt-2 pt-2 border-t border-[#E2DDD2] text-[10px] text-[#57534E]">⏳ Taylarının Çim / Kum / Sentetik başarısı getiriliyor...</div>' : '');
  const kardesHTML = rel.kardesler ? siblingsHTML(rel.kardesler)
    : `<div id="siblingsBox" class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2] text-[11px] text-[#57534E]">⏳ 👪 Kardeşler TJK'dan getiriliyor (bu sayfa yavaş açılır)...</div>`;
  return `
    <div class="mb-2">
      <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🧬 Akraba İstatistikleri</h4>
      <p class="text-[10px] text-[#57534E]">Babasının, annesinin ve kısrak babasının yavrularıyla kardeşlerinin TJK yarış başarısı (yarış başına)</p>
    </div>
    <div class="space-y-2">
      ${relativeCard('♂ Baba (Aygır)', 'text-[#0F291E]', rel.baba, { extra: sireSurface + (rel.baba ? relativeBreakdownSlot('baba', h.at_id, 'Taylarının') : '') })}
      ${relativeCard('♀ Anne (Kısrak)', 'text-[#7A1C1C]', rel.anne, { extra: rel.anne ? relativeBreakdownSlot('anne', h.at_id, 'Yavrularının') : '' })}
      ${relativeCard('♂ Kısrak Babası (Annenin Babası)', 'text-[#8C5A3C]', rel.kisrak_baba, { runnersLabel: 'Kızlarının Tayı', extra: rel.kisrak_baba ? relativeBreakdownSlot('kisrak_baba', h.at_id, 'Kendi Taylarının') : '' })}
      ${kardesHTML}
    </div>
  `;
}

function surfacePrefModalHTML(sp, race, h) {
  const todayKg = h && h.weight;
  const head = `<h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🏟️ Pist Tercihi ve Dereceleri</h4>`;
  if (!sp || !sp.overall_starts) return head + '<div class="text-xs text-[#78716C] mt-1">Henüz koşu kaydı yok.</div>';
  const today = raceSurfaceName(race);
  const tone = v => v === 'loves' ? 'border-[#0F291E] bg-[#0F291E]/5' : v === 'dislikes' ? 'border-[#7A1C1C] bg-[#7A1C1C]/5' : 'border-[#E2DDD2] bg-[#FAF8F3]';
  return `
    <div class="mb-2">${head}<p class="text-[10px] text-[#57534E]">Karar atın kendi genel İlk 3 oranına (%${sp.overall_top3}, ${sp.overall_starts} koşu) göre verilir; en az 3 koşu gerekir. Kilo: dereceyi yaptığı sıklet${todayKg ? ` (bugün ${todayKg} kg; <span class="text-[#7A1C1C] font-bold">+</span> bugün daha ağır, <span class="text-[#0F291E] font-bold">−</span> daha hafif)` : ''}.</p></div>
    <div class="space-y-2">
      ${['Kum', 'Çim', 'Sentetik'].map(k => {
        const p = sp[k];
        if (!p) return '';
        return `
          <div class="rounded-lg p-2.5 border ${tone(p.verdict)} ${k === today ? 'ring-1 ring-[#A67C37]' : ''}">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              ${surfacePrefChip(k, p, k === today)}
              ${p.starts ? `<span class="text-[10px] mono text-[#44403C]">${p.starts} koşu • 1. %${p.win_pct} • <strong>İlk 3 %${p.top3_pct}</strong> • İlk 5 %${p.top5_pct}</span>` : ''}
            </div>
            ${p.best_times && p.best_times.length ? `
              <table class="w-full text-[11px] mono mt-1.5">
                <thead><tr class="text-[8px] text-[#78716C] uppercase font-sans"><th class="text-left">Mesafe</th><th class="text-right">En İyi Derece</th><th class="text-right" title="Dereceyi yaptığı kilo; yanında bugünkü kiloya göre fark">Kilo</th><th class="text-right">Nerede / Ne Zaman / Sıra / P.D</th><th class="text-right">K</th></tr></thead>
                <tbody>${p.best_times.map(b => `<tr${b.msf === race.distance_m && k === today ? ' class="bg-[#A67C37]/10 font-bold"' : ''}>
                  <td class="py-0.5">${b.msf}m${b.msf === race.distance_m && k === today ? ' ◀' : ''}</td>
                  <td class="py-0.5 text-right text-[#7A1C1C] font-bold">${b.best}</td>
                  <td class="py-0.5 text-right whitespace-nowrap" title="${b.jokey || ''}">${b.kg ? b.kg : '-'}${kgDiffHTML(b.kg, todayKg)}</td>
                  <td class="py-0.5 text-right text-[10px] text-[#57534E]">${b.city} • ${b.date} • ${b.sira}. • ${b.pd}</td>
                  <td class="py-0.5 text-right text-[#57534E]">${b.count}</td></tr>`).join('')}</tbody>
              </table>` : ''}
          </div>`;
      }).join('')}
    </div>
  `;
}

function careerKarneHTML(d) {
  const ss = d.surface_summary || {};
  const c = d.career_stats;
  if (!c || !c.starts) {
    return `<h4 class="serif-title text-base font-bold text-[#0F291E] uppercase mb-1">🏅 Derece Karnesi</h4><div class="text-xs text-[#78716C]">Henüz koşu kaydı yok.</div>`;
  }
  const rows = [
    ['Kariyer', c, true],
    ['Son 10 Koşu', c.last10, false],
    ['Çim', ss['Çim'], false],
    ['Kum', ss['Kum'], false],
    ['Sentetik', ss['Sentetik'], false],
  ].filter(r => r[1] && r[1].starts);
  const cell = (v, strong) => `<td class="py-1.5 px-1 text-right ${strong ? 'font-extrabold text-[#0F291E]' : 'text-[#44403C] font-semibold'}">%${v}</td>`;
  return `
    <div class="flex items-center justify-between mb-2">
      <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🏅 Derece Karnesi (Yarış Başına)</h4>
      <span class="text-[10px] text-[#57534E] font-bold mono">${c.starts} Koşu: ${c.w1}-${c.w2}-${c.w3}-${c.w4}-${c.w5}</span>
    </div>
    <div class="grid grid-cols-5 gap-1.5 mb-3 text-center">
      ${[['1.\'lik', c.win_pct, 'bg-[#0F291E] text-[#F9F6F0]'], ['2.\'lik', c.second_pct, 'bg-white border border-[#D8D2C5]'], ['3.\'lük', c.third_pct, 'bg-white border border-[#D8D2C5]'],
         ['İlk 3', c.top3_pct, 'bg-[#F7F1E3] border border-[#A67C37]'], ['İlk 5', c.top5_pct, 'bg-[#F7F1E3] border border-[#A67C37]']].map(([l, v, cls]) => `
        <div class="${cls} rounded-lg p-1.5">
          <div class="text-[9px] font-bold ${cls.includes('0F291E') ? 'text-[#D4AF37]' : 'text-[#57534E]'}">${l}</div>
          <div class="text-sm font-extrabold mono">%${v}</div>
        </div>`).join('')}
    </div>
    <div class="overflow-x-auto -mx-1">
      <table class="w-full text-[11px] whitespace-nowrap mono">
        <thead><tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase font-sans">
          <th class="pb-1 px-1 text-left">Kırılım</th><th class="pb-1 px-1 text-right">K</th><th class="pb-1 px-1 text-right">1-2-3-4-5</th>
          <th class="pb-1 px-1 text-right">1.%</th><th class="pb-1 px-1 text-right">2.%</th><th class="pb-1 px-1 text-right">3.%</th>
          <th class="pb-1 px-1 text-right">İlk 3</th><th class="pb-1 px-1 text-right">İlk 5</th>
        </tr></thead>
        <tbody class="divide-y divide-[#E8E3D8]">
          ${rows.map(([label, b, bold]) => `
            <tr>
              <td class="py-1.5 px-1 font-sans ${bold ? 'font-extrabold text-[#0F291E]' : 'font-bold text-[#18181B]'}">${label}</td>
              <td class="py-1.5 px-1 text-right">${b.starts}</td>
              <td class="py-1.5 px-1 text-right text-[#57534E]">${b.w1}-${b.w2}-${b.w3}-${b.w4}-${b.w5}</td>
              ${cell(b.win_pct, true)}${cell(b.second_pct)}${cell(b.third_pct)}${cell(b.top3_pct, true)}${cell(b.top5_pct)}
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function classKarneHTML(d) {
  const rows = d.class_breakdown || [];
  if (!rows.length) {
    return `<h4 class="serif-title text-base font-bold text-[#0F291E] uppercase mb-1">🏛️ Koşu Sınıfı Karnesi</h4><div class="text-xs text-[#78716C]">Henüz koşu kaydı yok.</div>`;
  }
  const tone = key => key.startsWith('grup') ? 'text-[#7A1C1C]' : key === 'kv' ? 'text-[#8C5A3C]' : key.startsWith('sartli') ? 'text-[#0F291E]' : key.startsWith('handikap') ? 'text-[#1B4332]' : 'text-[#57534E]';
  return `
    <div class="mb-2">
      <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🏛️ Koşu Sınıfı Karnesi</h4>
      <p class="text-[10px] text-[#57534E]">Grup, Kısa Vade, Şartlı 1–5 ve Handikap koşularında yarış başına derece başarısı (tüm kariyer)</p>
    </div>
    <div class="overflow-x-auto -mx-1">
      <table class="w-full text-[11px] whitespace-nowrap mono">
        <thead><tr class="text-[9px] text-[#57534E] border-b border-[#D8D2C5] uppercase font-sans">
          <th class="pb-1 px-1 text-left">Sınıf</th><th class="pb-1 px-1 text-right">K</th><th class="pb-1 px-1 text-right">1-2-3</th>
          <th class="pb-1 px-1 text-right">1.%</th><th class="pb-1 px-1 text-right">İlk 3</th><th class="pb-1 px-1 text-right">İlk 5</th>
          <th class="pb-1 px-1 text-right">Ort.S</th><th class="pb-1 px-1 text-right">En İyi</th>
        </tr></thead>
        <tbody class="divide-y divide-[#E8E3D8]">
          ${rows.map(b => `
            <tr>
              <td class="py-1.5 px-1 font-sans font-extrabold ${tone(b.key)}">${b.label}</td>
              <td class="py-1.5 px-1 text-right">${b.starts}</td>
              <td class="py-1.5 px-1 text-right text-[#57534E]">${b.w1}-${b.w2}-${b.w3}</td>
              <td class="py-1.5 px-1 text-right font-bold text-[#0F291E]">%${b.win_pct}</td>
              <td class="py-1.5 px-1 text-right font-extrabold text-[#0F291E]">%${b.top3_pct}</td>
              <td class="py-1.5 px-1 text-right text-[#44403C]">%${b.top5_pct}</td>
              <td class="py-1.5 px-1 text-right text-[#57534E]">${b.avg_pos ?? '-'}</td>
              <td class="py-1.5 px-1 text-right font-bold ${b.best_pos === 1 ? 'text-[#7A1C1C]' : 'text-[#18181B]'}">${b.best_pos ?? '-'}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function hpHistoryHTML(d) {
  const hp = d.hp_history;
  if (!hp || !hp.points || !hp.points.length) {
    return `<h4 class="serif-title text-base font-bold text-[#0F291E] uppercase mb-1">📈 Handikap Puanı Seyri</h4><div class="text-xs text-[#78716C]">Handikap puanı kaydı yok.</div>`;
  }
  const pts = [...hp.points].reverse(); // eskiden yeniye
  const lo = Math.max(0, (hp.min || 0) - 4), hi = (hp.max || 1) + 2;
  const ch = hp.change_5 || 0;
  return `
    <div class="flex items-center justify-between mb-2">
      <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">📈 Handikap Puanı Seyri</h4>
      <span class="text-[10px] font-bold mono text-[#57534E]">Güncel <strong class="text-[#0F291E]">${hp.current}</strong> • En Yüksek ${hp.max} • En Düşük ${hp.min} •
        <span class="${ch > 0 ? 'text-[#0F291E]' : ch < 0 ? 'text-[#7A1C1C]' : ''}">${ch > 0 ? '▲' : ch < 0 ? '▼' : '='}${Math.abs(ch)} (son 5)</span></span>
    </div>
    <div class="flex items-end gap-1 h-24 px-1 border-b border-[#D8D2C5]">
      ${pts.map((p, i) => {
        const hgt = Math.round(((p.hp - lo) / Math.max(1, hi - lo)) * 100);
        const last = i === pts.length - 1;
        return `
          <div class="flex-1 flex flex-col items-center justify-end h-full" title="${p.tarih} • ${p.kcins} • ${p.sira ? p.sira + '.' : 'derecesiz'}">
            <span class="text-[9px] mono font-bold ${last ? 'text-[#0F291E]' : 'text-[#57534E]'}">${p.hp}</span>
            <div class="w-full rounded-t ${last ? 'bg-[#0F291E]' : (p.sira && p.sira <= 3 ? 'bg-[#A67C37]' : 'bg-[#C8C1B2]')}" style="height:${Math.max(6, hgt)}%"></div>
          </div>`;
      }).join('')}
    </div>
    <div class="flex gap-1 px-1 mt-1">
      ${pts.map(p => `<div class="flex-1 text-center text-[8px] text-[#78716C] mono">${p.tarih.slice(0, 5)}</div>`).join('')}
    </div>
    <div class="mt-1.5 text-[9px] text-[#57534E] flex gap-3"><span><span class="inline-block w-2 h-2 bg-[#A67C37] rounded-sm"></span> İlk 3'e girdiği koşu</span><span><span class="inline-block w-2 h-2 bg-[#0F291E] rounded-sm"></span> Son koşu</span></div>
  `;
}

function modalIdmanHTML(race, h) {
  const head = `<h4 class="serif-title text-base font-bold text-[#0F291E] uppercase mb-2">🏇 Son İdman (Galop • Sprint • Kenter)</h4>`;
  if (!race.kosu_kodu) return head + '<div class="text-xs text-[#78716C]">TJK bülteninde bu koşu için idman bağlantısı yok.</div>';
  const idm = idmanForHorse(race, h);
  if (idm === undefined) return head + '<div class="text-xs text-[#57534E] py-1 text-center">⏳ Son idman bilgisi yükleniyor...</div>';
  if (idm === null) {
    const failed = STATE.idman[race.kosu_kodu] && STATE.idman[race.kosu_kodu].failed;
    return head + `<div class="text-xs text-[#78716C]">${failed ? 'TJK idman sayfası alınamadı.' : 'Bu koşu öncesinde kayıtlı idmanı bulunmuyor.'}</div>`;
  }
  const d = STATE.idman[race.kosu_kodu];
  const field = (label, val) => val ? `<div><span class="text-[#57534E]">${label}:</span> <strong class="text-[#18181B]">${val}</strong></div>` : '';
  return `
    <div class="flex items-center justify-between mb-2">
      <h4 class="serif-title text-base font-bold text-[#0F291E] uppercase">🏇 Son İdman (Galop • Sprint • Kenter)</h4>
      ${idmanDurumBadge(idm.galop_durumu)}
    </div>
    <div class="grid grid-cols-3 gap-2 mb-2.5 text-center">
      <div class="bg-[#0F291E] text-[#F9F6F0] rounded-lg p-2">
        <div class="text-[9px] text-[#D4AF37] font-bold">İDMAN TÜRÜ</div>
        <div class="text-sm font-extrabold">${idm.tur || '-'}</div>
      </div>
      <div class="bg-white border border-[#D8D2C5] rounded-lg p-2">
        <div class="text-[9px] text-[#57534E] font-bold">TARİH</div>
        <div class="text-sm font-extrabold mono text-[#18181B]">${idm.tarih || '-'}</div>
        ${idm.days_before != null ? `<div class="text-[9px] text-[#57534E]">${idm.days_before} gün önce</div>` : ''}
      </div>
      <div class="bg-white border border-[#D8D2C5] rounded-lg p-2">
        <div class="text-[9px] text-[#57534E] font-bold">SON 400m</div>
        <div class="text-sm font-extrabold mono text-[#7A1C1C]">${idm.son_400 != null ? idm.son_400.toFixed(2) + 's' : '-'}</div>
        ${idm.son_400_rank ? `<div class="text-[9px] text-[#57534E]">Koşuda ${idm.son_400_rank}. / ${d.timed_count}</div>` : ''}
      </div>
    </div>
    <div class="bg-[#FAF8F3] rounded-lg p-2.5 border border-[#E2DDD2] mb-2">
      <div class="text-[10px] font-extrabold text-[#8C5A3C] uppercase mb-1">Ara Dereceler</div>
      <div class="flex flex-wrap gap-1.5">
        ${(idm.splits || []).map(x => `<span class="px-2 py-0.5 rounded bg-white border border-[#D8D2C5] text-[11px] mono"><strong>${x.dist}m</strong> ${x.time}</span>`).join('') || '<span class="text-[11px] text-[#78716C]">Ara derece yok</span>'}
      </div>
      ${idm.pace_200 ? `<div class="text-[10px] text-[#57534E] mt-1.5 mono">Ortalama tempo: ${idm.pace_200}s / 200m (${idm.longest.dist}m üzerinden)</div>` : ''}
    </div>
    <div class="grid grid-cols-2 gap-1.5 text-xs">
      ${field('Galop Durumu', idm.galop_durumu)}
      ${field('İdman Jokeyi', idm.idman_jokeyi)}
      ${field('Pist', idm.pist)}
      ${field('Pist Durumu', idm.pist_durumu)}
      ${field('Zemin', idm.zemin)}
      ${field('Hava', idm.hava)}
      ${field('Hipodrom', idm.hipodrom)}
      ${field('Takı', idm.taki)}
    </div>
    ${idm.aciklama ? `<div class="mt-2 text-[11px] text-[#44403C] bg-[#F7F1E3] border border-[#A67C37]/40 rounded-lg px-2.5 py-1.5">✒️ ${idm.aciklama}</div>` : ''}
  `;
}

function closeHorseModal() {
  document.getElementById('horseModal').classList.add('hidden');
}

function populateXraySelectors() {
  const race = STATE.program.races[STATE.currentRaceIndex];
  if (!race || !race.horses.length) return;

  const sorted = [...race.horses].sort((a, b) => a.model_rank - b.model_rank);
  const selA = document.getElementById('xrayHorseA');
  const selB = document.getElementById('xrayHorseB');

  const optionsHTML = sorted.map(h => `<option value="${h.no}">#${h.no} ${h.name} (Puan: ${h.quant_score})</option>`).join('');
  selA.innerHTML = optionsHTML;
  selB.innerHTML = optionsHTML;

  if (sorted.length > 1) {
    selA.value = sorted[0].no;
    selB.value = sorted[1].no;
  }
  renderXrayComparison();
}

function renderXrayComparison() {
  const race = STATE.program.races[STATE.currentRaceIndex];
  const noA = parseInt(document.getElementById('xrayHorseA').value);
  const noB = parseInt(document.getElementById('xrayHorseB').value);
  const hA = race.horses.find(h => h.no === noA) || race.horses[0];
  const hB = race.horses.find(h => h.no === noB) || race.horses[0];

  const rows = [
    { label: 'Genel Bülten Puanı', a: hA.quant_score, b: hB.quant_score },
    { label: 'Kazanma Şansı (%)', a: hA.simulation.win_prob, b: hB.simulation.win_prob },
    { label: 'Kronometre & Hız Derecesi', a: hA.metrics.speed_figure, b: hB.metrics.speed_figure },
    { label: 'Son 6 Koşu Form & Pist', a: hA.metrics.form_rating, b: hB.metrics.form_rating },
    { label: 'Handikap & Grup Klası', a: hA.metrics.class_rating, b: hB.metrics.class_rating },
    { label: 'Jokey & Eküri İstikrarı', a: hA.metrics.jockey_rating, b: hB.metrics.jockey_rating },
    { label: 'Sıklet (Kilo) Avantajı', a: hA.metrics.weight_rating, b: hB.metrics.weight_rating },
    { label: 'KGS Dinlenme & Tazelik', a: hA.metrics.fitness_rating, b: hB.metrics.fitness_rating }
  ];
  if (hA.hp_weight && hB.hp_weight) rows.push({ label: 'Kilo Ayarlı Handikap Puanı', a: hA.hp_weight.eff_hp, b: hB.hp_weight.eff_hp });
  const jA = hA.jockey_stats && hA.jockey_stats.year, jB = hB.jockey_stats && hB.jockey_stats.year;
  if (jA && jB && jA.starts && jB.starts) {
    rows.push({ label: 'Jokey Birincilik % (bu yıl)', a: jA.win_pct, b: jB.win_pct },
              { label: 'Jokey İlk 3 % (bu yıl)', a: jA.top3_pct, b: jB.top3_pct });
  }
  const cA = (STATE.extras[hA.at_id] || {}).career_stats, cB = (STATE.extras[hB.at_id] || {}).career_stats;
  if (cA && cB && cA.starts && cB.starts) {
    rows.push(
      { label: 'Kariyer Birincilik %', a: cA.win_pct, b: cB.win_pct },
      { label: 'Kariyer İlk 3 %', a: cA.top3_pct, b: cB.top3_pct },
      { label: 'Kariyer İlk 5 %', a: cA.top5_pct, b: cB.top5_pct }
    );
  }

  document.getElementById('xrayComparisonBody').innerHTML = `
    <div class="space-y-3">
      ${rows.map(r => {
        const total = (r.a + r.b) || 1;
        const pctA = Math.round((r.a / total) * 100);
        const aWins = r.a >= r.b;
        return `
          <div>
            <div class="flex justify-between text-xs mb-1">
              <span class="mono font-extrabold ${aWins ? 'text-[#0F291E]' : 'text-[#78716C]'}">${r.a}</span>
              <span class="text-[#44403C] font-bold text-[11px]">${r.label}</span>
              <span class="mono font-extrabold ${!aWins ? 'text-[#7A1C1C]' : 'text-[#78716C]'}">${r.b}</span>
            </div>
            <div class="h-2.5 bg-[#E8E3D8] rounded-full overflow-hidden flex">
              <div style="width: ${pctA}%" class="bg-[#0F291E] h-full"></div>
              <div style="width: ${100 - pctA}%" class="bg-[#7A1C1C] h-full"></div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function openWeightsModal() {
  // Uygulanmamış sürgü değişikliklerini at, geçerli teraziyi göster
  syncWeightSliders(STATE.program && STATE.program.weights);
  document.getElementById('weightsModal').classList.remove('hidden');
}

function closeWeightsModal() {
  document.getElementById('weightsModal').classList.add('hidden');
}

function updateWeightLabels() {
  Object.values(WEIGHT_INPUTS).forEach(id => {
    const val = document.getElementById(id).value;
    document.getElementById(`lbl-${id}`).textContent = `${val}%`;
  });
}

function syncWeightSliders(weights) {
  const w = weights || STATE.weights || FALLBACK_DEFAULT_WEIGHTS;
  WEIGHT_KEYS.forEach(k => {
    const el = document.getElementById(WEIGHT_INPUTS[k]);
    if (el && w[k] != null) el.value = Math.round(w[k]);
  });
  updateWeightLabels();
}

function resetWeights() {
  syncWeightSliders((STATE.program && STATE.program.default_weights) || FALLBACK_DEFAULT_WEIGHTS);
}

function applyCustomWeights() {
  const w = {};
  WEIGHT_KEYS.forEach(k => { w[k] = parseFloat(document.getElementById(WEIGHT_INPUTS[k]).value); });
  const defaults = (STATE.program && STATE.program.default_weights) || FALLBACK_DEFAULT_WEIGHTS;
  const isDefault = WEIGHT_KEYS.every(k => Math.abs(w[k] - defaults[k]) < 0.01);
  STATE.weights = isDefault ? null : w;
  try {
    if (STATE.weights) localStorage.setItem('padok_weights', JSON.stringify(STATE.weights));
    else localStorage.removeItem('padok_weights');
  } catch (e) { /* depolama kapalı */ }

  closeWeightsModal();
  // Sunucu tüm analizi (tempo, Monte Carlo, rozetler, kupon ölçekleri) yeni teraziyle baştan yapar
  loadProgram(STATE.currentCityId, false, { keepRace: true });
}
