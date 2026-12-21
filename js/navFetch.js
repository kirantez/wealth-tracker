const NavFetch = (() => {
  const CACHE_KEY = 'wealthTracker.navCache.v2';
  const CACHE_MAX_AGE_MS = 8 * 60 * 60 * 1000;

  // ── Cache ──────────────────────────────────────────────────────────────
  function readCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { return {}; }
  }
  function writeCache(c) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch {}
  }
  function getCached(fundId) {
    if (!fundId) return null;
    const e = readCache()[String(fundId)];
    if (!e || !(Number(e.price) > 0)) return null;
    return {
      price: Number(e.price), date: e.date || '', ts: Number(e.ts) || 0,
      source: e.source || 'cache',
      live: Boolean(e.ts && Date.now() - e.ts < CACHE_MAX_AGE_MS)
    };
  }
  function cacheSet(fundId, r) {
    if (!fundId || !(Number(r?.price) > 0)) return;
    const c = readCache();
    c[String(fundId)] = { price: Number(r.price), date: r.date || '', ts: Date.now(), source: r.source || 'unknown' };
    writeCache(c);
  }

  // ── Helpers ────────────────────────────────────────────────────────────
  function timeoutSignal(ms = 10000) {
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) return AbortSignal.timeout(ms);
    const ctl = new AbortController(); setTimeout(() => ctl.abort(), ms); return ctl.signal;
  }

  function normaliseDate(v) {
    const t = String(v || '').trim();
    if (!t) return '';
    const dmy = t.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    const iso = t.match(/^(\d{4}-\d{2}-\d{2})/);
    if (iso) return iso[1];
    const d = new Date(t);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }

  async function fetchJson(url, ms = 10000) {
    const res = await fetch(url, { signal: timeoutSignal(ms), headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  const proxyUrl = () => String(Store.state?.raw?.config?.navProxyUrl || '').trim();

  // ── ETF name → ticker fallback ─────────────────────────────────────────
  const ETF_NAME_MAP = [
    [/nifty\s*50|niftybees/i, 'NIFTYBEES.NS'],
    [/nifty\s*next\s*50|juniorbees/i, 'JUNIORBEES.NS'],
    [/bank\s*nifty|bank\s*bees|bankbees/i, 'BANKBEES.NS'],
    [/nifty\s*it|itbees/i, 'ITBEES.NS'],
    [/nifty\s*100|nif100bees/i, 'NIF100BEES.NS'],
    [/liquid\s*bees|liquidbees/i, 'LIQUIDBEES.NS'],
    [/silver\s*bees|silver\s*etf|silverbees/i, 'SILVERBEES.NS'],
    [/nifty\s*pharma|pharmabees/i, 'PHARMABEES.NS'],
    [/psu\s*bank|psubnkbees/i, 'PSUBNKBEES.NS'],
    [/hang\s*seng|hngsngbees/i, 'HNGSNGBEES.NS'],
    [/sensex.*etf|icicib22/i, 'ICICIB22.NS']
  ];

function tickerFromName(name) {
  const t = String(name || '').trim();
  if (!t) return null;

  // 1. Trust the name as entered if it looks like an exchange symbol
  const compact = t.toUpperCase().replace(/[\s.\-]+/g, '').replace(/NS$/, '');
  if (/^[A-Z0-9&]{3,20}$/.test(compact) && t.split(/\s+/).length <= 2) {
    return compact;
  }

  // 2. Only for long descriptive names, fall back to the guess table
  for (const [re, tk] of ETF_NAME_MAP) if (re.test(t)) return tk.replace(/\.NS$/, '');
  return null;
}

  // ── Mutual fund / ETF NAV via mfapi.in (AMFI) ──────────────────────────
  async function fetchMfNav(schemeCode) {
    const code = String(schemeCode || '').trim();
    if (!/^\d+$/.test(code)) throw new Error('Missing or invalid AMFI scheme code.');
    const json = await fetchJson(`https://api.mfapi.in/mf/${encodeURIComponent(code)}/latest`);
    const latest = Array.isArray(json?.data) ? json.data[0] : null;
    if (!latest?.nav)
      throw new Error(`No NAV returned for scheme code ${code}. Check it matches the exact plan and option.`);
    const price = Number(String(latest.nav).replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) throw new Error(`Invalid NAV for scheme code ${code}.`);
    return { price, date: normaliseDate(latest.date) || Store.today(), source: 'mfapi' };
  }

  // ── ETF market price via Yahoo (own proxy first) ───────────────────────
  function parseYahooPrice(json) {
    let p = json;
    if (p && typeof p.contents === 'string') { try { p = JSON.parse(p.contents); } catch { return null; } }
    const result = p?.chart?.result?.[0], meta = result?.meta;
    if (!meta) return null;
    const price = Number(meta.regularMarketPrice ?? meta.previousClose);
    if (!Number.isFinite(price) || price <= 0) return null;
    const ts = Number(meta.regularMarketTime) || Number(result?.timestamp?.at(-1)) || 0;
    return { price, date: ts ? new Date(ts * 1000).toISOString().slice(0, 10) : Store.today(), source: 'yahoo' };
  }

//   async function fetchEtfPrice(tickerInput) {
//     const input = String(tickerInput || '').trim().toUpperCase();
//     if (!input) throw new Error('Missing NSE ticker.');
//     const ticker = input.includes('.') ? input : `${input}.NS`;
//     const yahoo = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=5d`;

//     const urls = [];
//     const px = proxyUrl();
//     if (px) urls.push(`${px}${px.includes('?') ? '&' : '?'}symbol=${encodeURIComponent(ticker)}`);
//     urls.push(yahoo, `https://api.allorigins.win/raw?url=${encodeURIComponent(yahoo)}`);

//     const errors = [];
//     for (const url of urls) {
//       try {
//         const r = parseYahooPrice(await fetchJson(url, 12000));
//         if (r) return r;
//         errors.push('invalid quote data');
//       } catch (e) { errors.push(e?.message || 'request failed'); }
//     }
//     throw new Error(`Yahoo price for ${ticker} unavailable (${errors.join('; ')}).`);
//   }

// ETF price read from the LivePrices tab (filled by GOOGLEFINANCE in your Sheet)
async function fetchEtfPrice(tickerInput) {
  const symbol = String(tickerInput || '').trim().toUpperCase().replace(/\.NS$/, '');
  if (!symbol) throw new Error('Missing NSE ticker.');

  let rows;
  try {
    rows = await Sheets.readAll('LivePrices');
  } catch (e) {
    throw new Error(`Could not read the "LivePrices" tab (${e.message}). Create it in your Sheet.`);
  }

  const hit = (rows || []).find(
    r => String(r.ticker || '').trim().toUpperCase().replace(/\.NS$/, '') === symbol
  );
  if (!hit) {
    throw new Error(`"${symbol}" not found in the LivePrices tab. Add a row with that ticker.`);
  }

  const price = Number(String(hit.price ?? '').replace(/[₹,\s]/g, ''));
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`LivePrices shows "${hit.price}" for ${symbol}. GOOGLEFINANCE may not support it, or it is still loading.`);
  }

  return { price, date: Store.today(), source: 'googlefinance' };
}

  // ── Fetch one fund ─────────────────────────────────────────────────────
  async function fetchOne(fund, options = {}) {
    if (!fund?.id) throw new Error('Fund is missing its ID.');
    const cached = getCached(fund.id);
    if (options.force === false && cached?.live) return { fundId: fund.id, ...cached, fromCache: true };

    const type = String(fund.type || '').trim().toUpperCase();
    const schemeCode = String(fund.schemeCode || fund.scheme_code || '').trim();
    const ticker = String(fund.ticker || fund.nse_ticker || '').trim() ||
                   (type === 'ETF' ? tickerFromName(fund.name) : '');
    let result = null;
    const errors = [];

    if (type === 'ETF') {
      if (ticker) {
        try { result = await fetchEtfPrice(ticker); } catch (e) { errors.push(e.message); }
      }
      // Fallback: AMFI NAV of the ETF (close to, but not exactly, the exchange price)
      if (!result && schemeCode) {
        try { result = { ...(await fetchMfNav(schemeCode)), source: 'amfi-nav' }; }
        catch (e) { errors.push(e.message); }
      }
      if (!result) {
        throw new Error(errors.join(' | ') ||
          `No ticker or scheme code for "${fund.name}". Add one in the Funds sheet.`);
      }
    } else if (type === 'MF') {
      result = await fetchMfNav(schemeCode);
    } else {
      throw new Error(`Unsupported fund type "${type || '(blank)'}".`);
    }

    cacheSet(fund.id, result);
    return { fundId: fund.id, price: result.price, date: result.date, source: result.source,
             ts: Date.now(), live: true, fromCache: false };
  }

  // ── Refresh all active funds (writes Prices only, never InvTxns) ───────
  async function refreshAll(funds, onProgress) {
    const active = (funds || []).filter(f => f.active !== false && String(f.active).toUpperCase() !== 'FALSE');
    const results = [], errors = [];

    for (let i = 0; i < active.length; i++) {
      const fund = active[i];
      onProgress?.(i + 1, active.length, fund.name || fund.id);
      try {
        const q = await fetchOne(fund, { force: true });
        await Sheets.add('Prices', {
          date: q.date || Store.today(), fundId: fund.id, price: q.price, source: q.source || 'live'
        });
        results.push({ ...q, name: fund.name || fund.id, fromCache: false });
      } catch (e) {
        const cached = getCached(fund.id);
        if (cached) results.push({ fundId: fund.id, name: fund.name || fund.id, ...cached, fromCache: true });
        errors.push(`${fund.name || fund.id}: ${e?.message || 'fetch failed'}`);
      }
    }
    return { results, errors };
  }

  function ageLabel(ts) {
    if (!ts) return 'not refreshed';
    const m = Math.max(0, Math.round((Date.now() - Number(ts)) / 60000));
    if (m < 2) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
  }

  return { fetchOne, fetchMfNav, fetchEtfPrice, refreshAll, getCached, ageLabel, tickerFromName };
})();