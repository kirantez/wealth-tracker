const Sheets = (() => {
  const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
  const getId = () => localStorage.getItem('sheetId');
  const setId = (id) => localStorage.setItem('sheetId', id.trim());
  let gidCache = null;

  async function api(path, opts = {}) {
    const token = await Auth.getToken(false);
    const res = await fetch(`${BASE}/${getId()}${path}`, {
      ...opts,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      throw new Error(e.error?.message || `HTTP ${res.status}`);
    }
    return res.json();
  }

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  async function getGids() {
    if (gidCache) return gidCache;
    const meta = await api('?fields=sheets.properties(sheetId,title)');
    gidCache = Object.fromEntries(meta.sheets.map(s => [s.properties.title, s.properties.sheetId]));
    return gidCache;
  }

  // Read a tab as an array of objects. Each carries _row (1-based sheet row).
  async function readAll(tab) {
    const data = await api(`/values/${encodeURIComponent(tab)}?valueRenderOption=UNFORMATTED_VALUE`);
    const [head = [], ...rows] = data.values || [];
    return rows.map((r, i) => {
      const o = { _row: i + 2 };
      head.forEach((h, c) => (o[h] = r[c] === undefined ? '' : r[c]));
      return o;
    });
  }

  async function headers(tab) {
    const d = await api(`/values/${encodeURIComponent(tab)}!1:1`);
    return d.values[0];
  }

  // Append one record. id is auto-generated if the tab has an 'id' column.
  async function add(tab, record) {
    const head = await headers(tab);
    if (head.includes('id') && !record.id) record.id = uid();
    const row = head.map(h => record[h] ?? '');
    await api(`/values/${encodeURIComponent(tab)}!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { method: 'POST', body: JSON.stringify({ values: [row] }) });
    return record;
  }

  async function findRow(tab, id) {
    const rows = await readAll(tab);
    const hit = rows.find(r => String(r.id) === String(id));
    if (!hit) throw new Error(`id ${id} not found in ${tab}`);
    return hit;
  }

  async function update(tab, id, changes) {
    const head = await headers(tab);
    const cur = await findRow(tab, id);
    const row = head.map(h => (h in changes ? changes[h] : cur[h]));
    await api(`/values/${encodeURIComponent(tab)}!A${cur._row}?valueInputOption=RAW`,
      { method: 'PUT', body: JSON.stringify({ values: [row] }) });
  }

  async function remove(tab, id) {
    const cur = await findRow(tab, id);
    const gids = await getGids();
    await api(':batchUpdate', {
      method: 'POST',
      body: JSON.stringify({ requests: [{ deleteDimension: { range: {
        sheetId: gids[tab], dimension: 'ROWS', startIndex: cur._row - 1, endIndex: cur._row } } }] })
    });
  }

  // Config tab is key/value
  async function getConfig() {
    const rows = await readAll('Config');
    return Object.fromEntries(rows.map(r => [r.key, r.value]));
  }
  async function setConfig(key, value) {
    const rows = await readAll('Config');
    const hit = rows.find(r => r.key === key);
    if (!hit) throw new Error(`Unknown config key: ${key}`);
    await api(`/values/Config!B${hit._row}?valueInputOption=RAW`,
      { method: 'PUT', body: JSON.stringify({ values: [[value]] }) });
  }

  return { api, getId, setId, readAll, add, update, remove, getConfig, setConfig, uid };
})();