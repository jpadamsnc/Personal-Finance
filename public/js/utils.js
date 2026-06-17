export function fmt$(amount) {
  if (amount === null || amount === undefined || amount === '') return '';
  const n = parseFloat(amount);
  if (isNaN(n) || n === 0) return '';
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

export function fmtDate(ts) {
  if (!ts) return '';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
}

export function parseDate(str) {
  if (!str) return null;
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
}

export function parseAmount(str) {
  if (!str && str !== 0) return 0;
  const n = parseFloat(String(str).replace(/[$,\s]/g, ''));
  return isNaN(n) ? 0 : n;
}

export function clearedLabel(clr) {
  if (clr === 'X') return '<span class="clr-x" title="Reconciled">X</span>';
  if (clr === '*') return '<span class="clr-star" title="Cleared">*</span>';
  return '';
}

export function el(id) { return document.getElementById(id); }

export function show(id) { el(id).classList.remove('hidden'); }
export function hide(id) { el(id).classList.add('hidden'); }

export function toast(msg, type = 'info') {
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

export function confirm$(msg) {
  return window.confirm(msg);
}
