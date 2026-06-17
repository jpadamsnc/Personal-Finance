import { saveTransaction, getCategories } from './db.js';
import { toast, el } from './utils.js';
import { Timestamp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

// Supported CSV formats keyed by detected header pattern
const FORMATS = {
  pnc_account: {
    detect: h => h.includes('Transaction Date') && h.includes('Description') && !h.includes('Transaction Type'),
    dateCol: 'Transaction Date',
    descCol: 'Description',
    amountCol: 'Amount',
    // positive = deposit, negative = payment
  },
  pnc_credit: {
    detect: h => h.includes('Posted Date') && h.includes('Description') && h.includes('Transaction Type'),
    dateCol: 'Posted Date',
    descCol: 'Description',
    amountCol: 'Amount',
  },
  generic_ofx: {
    detect: h => h.includes('Date') && h.includes('Description') && h.includes('Debit') && h.includes('Credit'),
    dateCol: 'Date',
    descCol: 'Description',
    debitCol: 'Debit',
    creditCol: 'Credit',
  },
};

function parseCSV(text) {
  const lines = text.trim().split('\n');
  const headers = parseCSVLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseCSVLine(lines[i]);
    if (vals.every(v => !v.trim())) continue;
    const row = {};
    headers.forEach((h, idx) => { row[h.trim()] = (vals[idx] || '').trim(); });
    rows.push(row);
  }
  return { headers, rows };
}

function parseCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      result.push(current); current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

function parseAmount(str) {
  if (!str) return 0;
  const n = parseFloat(str.replace(/[$,\s]/g, ''));
  return isNaN(n) ? 0 : n;
}

function parseDate(str) {
  if (!str) return null;
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
}

export async function importCSV(file, accountName, accountType) {
  const text = await file.text();
  const { headers, rows } = parseCSV(text);
  const headerStr = headers.join(',');

  let fmt = null;
  for (const [, f] of Object.entries(FORMATS)) {
    if (f.detect(headerStr)) { fmt = f; break; }
  }

  if (!fmt) {
    // Fall back to generic: look for common column names
    fmt = guessFormat(headers);
  }

  if (!fmt) {
    toast('Unrecognized CSV format. Supported: PNC checking, PNC credit, or Date/Description/Debit/Credit', 'error');
    return 0;
  }

  let imported = 0;
  let skipped = 0;

  for (const row of rows) {
    const dateStr = row[fmt.dateCol];
    const d = parseDate(dateStr);
    if (!d) { skipped++; continue; }

    let payment = 0, deposit = 0;
    if (fmt.amountCol) {
      const amt = parseAmount(row[fmt.amountCol]);
      if (amt < 0) payment = Math.abs(amt);
      else deposit = amt;
    } else {
      payment = parseAmount(row[fmt.debitCol]);
      deposit = parseAmount(row[fmt.creditCol]);
    }

    const tx = {
      date: Timestamp.fromDate(d),
      payee: (row[fmt.descCol] || '').trim(),
      memo: '',
      payment,
      deposit,
      category: '',
      cleared: '*',
      accountName,
      accountType: accountType || 'Bank',
      splits: [],
      matchDate: Timestamp.fromDate(d),
      matchDescription: (row[fmt.descCol] || '').trim(),
      matchWithdrawals: payment,
      matchDeposits: deposit,
    };

    await saveTransaction(tx);
    imported++;
  }

  return { imported, skipped };
}

function guessFormat(headers) {
  const has = name => headers.some(h => h.toLowerCase().includes(name.toLowerCase()));
  if (!has('Date') && !has('date')) return null;
  const dateCol = headers.find(h => h.toLowerCase().includes('date')) || 'Date';
  const descCol = headers.find(h => h.toLowerCase().includes('desc') || h.toLowerCase().includes('payee') || h.toLowerCase().includes('memo')) || '';
  if (!descCol) return null;

  if (has('debit') || has('withdrawal')) {
    return {
      detect: () => true,
      dateCol,
      descCol,
      debitCol: headers.find(h => h.toLowerCase().includes('debit') || h.toLowerCase().includes('withdrawal')) || '',
      creditCol: headers.find(h => h.toLowerCase().includes('credit') || h.toLowerCase().includes('deposit')) || '',
    };
  }
  if (has('amount')) {
    return { detect: () => true, dateCol, descCol, amountCol: 'Amount' };
  }
  return null;
}

export function setupCSVDropzone(accountGetter) {
  const dropzone = el('csv-dropzone');
  const fileInput = el('csv-file-input');
  if (!dropzone || !fileInput) return;

  dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('drag-over'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
  dropzone.addEventListener('drop', async e => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file) await handleCSVFile(file, accountGetter);
  });
  dropzone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async e => {
    if (e.target.files[0]) await handleCSVFile(e.target.files[0], accountGetter);
  });
}

async function handleCSVFile(file, accountGetter) {
  const acct = accountGetter();
  if (!acct) { toast('Select an account first', 'error'); return; }
  toast(`Importing ${file.name}...`, 'info');
  try {
    const { imported, skipped } = await importCSV(file, acct.name, acct.type);
    toast(`Imported ${imported} transactions${skipped ? `, skipped ${skipped}` : ''}`, 'success');
    // Reload register if this is the current account
    window.dispatchEvent(new CustomEvent('transactions-imported', { detail: { accountName: acct.name } }));
  } catch (e) {
    toast('Import error: ' + e.message, 'error');
    console.error(e);
  }
}
