import { getTransactions, updateTransactionCleared, computeBalances } from './db.js';
import { fmt$, fmtDate, toast, el } from './utils.js';

let reconcileAccount = null;
let unclearedTxs = [];
let selectedDocIds = new Set();
let statementBalance = 0;
let openingBalance = 0;

export async function loadReconcile(account, accounts) {
  reconcileAccount = account;
  if (!account) {
    el('reconcile-content').innerHTML = '<p class="muted">Select an account from the sidebar to reconcile.</p>';
    return;
  }

  el('reconcile-acct-name').textContent = account.name;

  // Compute opening balance (last reconciled balance)
  const allTxs = await getTransactions(account.name);
  const withBal = computeBalances(allTxs);

  // Find balance as of last reconciled transaction
  let lastRecIdx = -1;
  for (let i = withBal.length - 1; i >= 0; i--) {
    if (withBal[i].cleared === 'X') { lastRecIdx = i; break; }
  }
  openingBalance = lastRecIdx >= 0 ? withBal[lastRecIdx].balance : 0;

  el('reconcile-opening-bal').textContent = fmt$(openingBalance) || '$0.00';

  // Uncleared = cleared == '*' (bank-cleared but not yet reconciled)
  unclearedTxs = withBal.filter(tx => tx.cleared === '*');
  selectedDocIds = new Set();

  renderUnclearedList();
  updateDifference();
}

function renderUnclearedList() {
  const container = el('reconcile-list');
  if (!container) return;

  if (unclearedTxs.length === 0) {
    container.innerHTML = '<p class="muted">No cleared transactions to reconcile.</p>';
    return;
  }

  const payments = unclearedTxs.filter(tx => tx.payment > 0);
  const deposits = unclearedTxs.filter(tx => tx.deposit > 0);

  container.innerHTML = `
    <div class="reconcile-columns">
      <div class="reconcile-col">
        <h4>Payments / Checks</h4>
        <table class="reconcile-table">
          <thead><tr><th></th><th>Date</th><th>Payee</th><th>Amount</th></tr></thead>
          <tbody>
            ${payments.map(tx => `
              <tr class="${selectedDocIds.has(tx.docId) ? 'selected' : ''}" data-doc-id="${tx.docId}" onclick="window.toggleReconcileRow('${tx.docId}')">
                <td><input type="checkbox" ${selectedDocIds.has(tx.docId) ? 'checked' : ''} readonly></td>
                <td>${fmtDate(tx.date)}</td>
                <td>${escHtml(tx.payee)}</td>
                <td class="payment-col">${fmt$(tx.payment)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      <div class="reconcile-col">
        <h4>Deposits</h4>
        <table class="reconcile-table">
          <thead><tr><th></th><th>Date</th><th>Payee</th><th>Amount</th></tr></thead>
          <tbody>
            ${deposits.map(tx => `
              <tr class="${selectedDocIds.has(tx.docId) ? 'selected' : ''}" data-doc-id="${tx.docId}" onclick="window.toggleReconcileRow('${tx.docId}')">
                <td><input type="checkbox" ${selectedDocIds.has(tx.docId) ? 'checked' : ''} readonly></td>
                <td>${fmtDate(tx.date)}</td>
                <td>${escHtml(tx.payee)}</td>
                <td class="deposit-col">${fmt$(tx.deposit)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

export function toggleReconcileRow(docId) {
  if (selectedDocIds.has(docId)) selectedDocIds.delete(docId);
  else selectedDocIds.add(docId);
  // Update checkbox visually without full re-render
  const row = document.querySelector(`[data-doc-id="${docId}"]`);
  if (row) {
    row.classList.toggle('selected', selectedDocIds.has(docId));
    const cb = row.querySelector('input[type=checkbox]');
    if (cb) cb.checked = selectedDocIds.has(docId);
  }
  updateDifference();
}

function updateDifference() {
  let clearedTotal = openingBalance;
  for (const docId of selectedDocIds) {
    const tx = unclearedTxs.find(t => t.docId === docId);
    if (tx) clearedTotal += (tx.deposit || 0) - (tx.payment || 0);
  }

  const diff = clearedTotal - statementBalance;
  el('reconcile-cleared-bal').textContent = fmt$(clearedTotal) || '$0.00';
  el('reconcile-diff').textContent = fmt$(Math.abs(diff)) || '$0.00';
  el('reconcile-diff').className = Math.abs(diff) < 0.005 ? 'reconcile-diff balanced' : 'reconcile-diff';
  el('reconcile-finish-btn').disabled = Math.abs(diff) >= 0.005;
}

export function setStatementBalance(val) {
  statementBalance = parseFloat(val) || 0;
  updateDifference();
}

export async function finishReconciliation() {
  if (selectedDocIds.size === 0) { toast('No transactions selected', 'error'); return; }
  if (!confirm(`Mark ${selectedDocIds.size} transactions as reconciled (X)?`)) return;

  let done = 0;
  for (const docId of selectedDocIds) {
    await updateTransactionCleared(docId, 'X');
    done++;
  }
  toast(`${done} transactions reconciled`, 'success');
  await loadReconcile(reconcileAccount, []);
}

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
