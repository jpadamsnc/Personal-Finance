import { getTransactions, saveTransaction, deleteTransaction,
         updateTransactionCleared, computeBalances, getCategories } from './db.js';
import { fmt$, fmtDate, clearedLabel, toast, el } from './utils.js';
import { Timestamp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

let currentAccount = null;
let allTransactions = [];
let categories = [];
let editingDocId = null;

export async function loadRegister(account) {
  currentAccount = account;
  el('register-account-name').textContent = account.name;
  el('register-account-type').textContent = account.type;
  allTransactions = await getTransactions(account.name);
  categories = await getCategories();
  renderRegister();
}

export function renderRegister() {
  const search = (el('register-search')?.value || '').toLowerCase();
  let txs = computeBalances(allTransactions);

  if (search) {
    txs = txs.filter(tx =>
      (tx.payee || '').toLowerCase().includes(search) ||
      (tx.memo || '').toLowerCase().includes(search) ||
      (tx.category || '').toLowerCase().includes(search)
    );
  }

  const tbody = el('register-tbody');
  tbody.innerHTML = '';

  for (const tx of txs) {
    const tr = document.createElement('tr');
    tr.dataset.docId = tx.docId;
    tr.className = tx.cleared === 'X' ? 'row-reconciled' : tx.cleared === '*' ? 'row-cleared' : '';
    tr.innerHTML = `
      <td>${fmtDate(tx.date)}</td>
      <td>${tx.checkNo || ''}</td>
      <td class="payee-cell">${escHtml(tx.payee || '')}</td>
      <td class="cat-cell">${escHtml(tx.category || '')}</td>
      <td class="hide-mobile memo-cell">${escHtml(tx.memo || '')}</td>
      <td class="amount-col payment-col">${tx.payment ? fmt$(tx.payment) : ''}</td>
      <td class="amount-col deposit-col">${tx.deposit ? fmt$(tx.deposit) : ''}</td>
      <td class="clr-col">${clearedLabel(tx.cleared)}</td>
      <td class="amount-col hide-mobile bal-col">${fmt$(tx.balance)}</td>
    `;
    tr.addEventListener('click', () => openEditModal(tx));
    tbody.appendChild(tr);
  }

  // Update balance display
  if (txs.length > 0) {
    const lastBal = txs[txs.length - 1].balance;
    el('register-balance').textContent = fmt$(lastBal) || '$0.00';
  } else {
    el('register-balance').textContent = '$0.00';
  }
}

function escHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function openNewTransactionModal() {
  editingDocId = null;
  el('modal-title').textContent = `New Transaction — ${currentAccount?.name || ''}`;
  el('tx-date').value = new Date().toISOString().split('T')[0];
  el('tx-checkno').value = '';
  el('tx-payee').value = '';
  el('tx-category').value = '';
  el('tx-memo').value = '';
  el('tx-payment').value = '';
  el('tx-deposit').value = '';
  el('tx-cleared').value = '';
  clearSplits();
  populateCategoryDropdowns();
  el('modal-transaction').classList.remove('hidden');
  el('tx-payee').focus();
}

function openEditModal(tx) {
  editingDocId = tx.docId;
  el('modal-title').textContent = `Edit Transaction — ${currentAccount?.name || ''}`;
  const d = tx.date?.toDate ? tx.date.toDate() : new Date(tx.date);
  el('tx-date').value = isNaN(d) ? '' : d.toISOString().split('T')[0];
  el('tx-checkno').value = tx.checkNo || '';
  el('tx-payee').value = tx.payee || '';
  el('tx-category').value = tx.category || '';
  el('tx-memo').value = tx.memo || '';
  el('tx-payment').value = tx.payment || '';
  el('tx-deposit').value = tx.deposit || '';
  el('tx-cleared').value = tx.cleared || '';
  populateSplits(tx.splits || []);
  populateCategoryDropdowns();
  el('modal-transaction').classList.remove('hidden');
}

export async function saveTransactionFromModal() {
  const dateStr = el('tx-date').value;
  if (!dateStr) { toast('Date is required', 'error'); return; }

  const splits = collectSplits();
  const tx = {
    docId: editingDocId,
    date: Timestamp.fromDate(new Date(dateStr)),
    checkNo: el('tx-checkno').value.trim(),
    payee: el('tx-payee').value.trim(),
    category: el('tx-category').value.trim(),
    memo: el('tx-memo').value.trim(),
    payment: parseFloat(el('tx-payment').value) || 0,
    deposit: parseFloat(el('tx-deposit').value) || 0,
    cleared: el('tx-cleared').value || '',
    accountName: currentAccount.name,
    accountType: currentAccount.type,
    splits,
  };

  if (!tx.payee) { toast('Payee is required', 'error'); return; }
  if (!tx.payment && !tx.deposit) { toast('Enter a payment or deposit amount', 'error'); return; }

  try {
    const savedId = await saveTransaction(tx);
    // Refresh local list
    if (editingDocId) {
      const idx = allTransactions.findIndex(t => t.docId === editingDocId);
      if (idx >= 0) allTransactions[idx] = { ...tx, docId: editingDocId };
    } else {
      allTransactions.push({ ...tx, docId: savedId });
      allTransactions.sort((a, b) => {
        const da = a.date?.toDate ? a.date.toDate() : new Date(a.date || 0);
        const db2 = b.date?.toDate ? b.date.toDate() : new Date(b.date || 0);
        return da - db2;
      });
    }
    closeTransactionModal();
    renderRegister();
    toast('Transaction saved', 'success');
  } catch (e) {
    toast('Error saving: ' + e.message, 'error');
  }
}

export async function deleteCurrentTransaction() {
  if (!editingDocId) return;
  if (!confirm('Delete this transaction?')) return;
  await deleteTransaction(editingDocId);
  allTransactions = allTransactions.filter(t => t.docId !== editingDocId);
  closeTransactionModal();
  renderRegister();
  toast('Transaction deleted', 'info');
}

export function closeTransactionModal() {
  el('modal-transaction').classList.add('hidden');
  editingDocId = null;
}

// ── Splits ──────────────────────────────────────────────────────────────────

function clearSplits() {
  for (let i = 1; i <= 8; i++) {
    el(`split-amount-${i}`).value = '';
    el(`split-cat-${i}`).value = '';
  }
}

function populateSplits(splits) {
  clearSplits();
  splits.forEach((s, i) => {
    if (i >= 8) return;
    el(`split-amount-${i + 1}`).value = s.amount || '';
    el(`split-cat-${i + 1}`).value = s.category || '';
  });
}

function collectSplits() {
  const splits = [];
  for (let i = 1; i <= 8; i++) {
    const amount = parseFloat(el(`split-amount-${i}`).value) || 0;
    const category = el(`split-cat-${i}`).value.trim();
    if (amount || category) splits.push({ amount, category });
  }
  return splits;
}

function populateCategoryDropdowns() {
  const selects = document.querySelectorAll('.cat-select');
  selects.forEach(sel => {
    const current = sel.value;
    sel.innerHTML = '<option value=""></option>' +
      categories.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('');
    sel.value = current;
  });
}

export function getCurrentTransactions() { return allTransactions; }
