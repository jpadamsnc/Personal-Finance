import { fns } from './firebase-config.js';
import { httpsCallable } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-functions.js';
import { auth } from './firebase-config.js';
import { getPendingTransactions, dismissPendingTransaction,
         saveTransaction, getTransactions, computeBalances } from './db.js';
import { fmt$, fmtDate, toast, el } from './utils.js';
import { Timestamp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

const createLinkToken = httpsCallable(fns, 'createLinkToken');
const exchangePublicToken = httpsCallable(fns, 'exchangePublicToken');
const syncTransactionsFn = httpsCallable(fns, 'syncTransactions');
const listPlaidItemsFn = httpsCallable(fns, 'listPlaidItems');
const removePlaidItemFn = httpsCallable(fns, 'removePlaidItem');

let plaidHandler = null;

export async function initPlaidLink() {
  try {
    const result = await createLinkToken();
    const linkToken = result.data.link_token;

    plaidHandler = Plaid.create({
      token: linkToken,
      onSuccess: async (publicToken, metadata) => {
        toast('Connecting to bank...', 'info');
        try {
          await exchangePublicToken({ public_token: publicToken, metadata });
          toast(`Connected to ${metadata.institution.name}`, 'success');
          await renderConnectedBanks();
        } catch (e) {
          toast('Error connecting: ' + e.message, 'error');
        }
      },
      onExit: (err) => {
        if (err) toast('Plaid error: ' + err.display_message, 'error');
      },
    });
  } catch (e) {
    toast('Could not initialize bank connection: ' + e.message, 'error');
  }
}

export function openPlaidLink() {
  if (!plaidHandler) {
    toast('Bank connection not ready — try again in a moment', 'error');
    return;
  }
  plaidHandler.open();
}

export async function renderConnectedBanks() {
  try {
    const result = await listPlaidItemsFn();
    const items = result.data;
    const container = el('connected-banks');
    if (!container) return;
    if (items.length === 0) {
      container.innerHTML = '<p class="muted">No banks connected yet.</p>';
      return;
    }
    container.innerHTML = items.map(item => `
      <div class="bank-item" data-item-id="${item.item_id}">
        <div class="bank-info">
          <strong>${item.institutionName}</strong>
          <span class="muted">${item.plaidAccounts?.map(a => a.name).join(', ') || ''}</span>
          <span class="muted small">Last synced: ${item.lastSynced ? fmtDate(item.lastSynced) : 'Never'}</span>
        </div>
        <div class="bank-actions">
          <button class="btn-secondary btn-sm" onclick="window.syncBank('${item.item_id}')">Sync Now</button>
          <button class="btn-danger btn-sm" onclick="window.removeBank('${item.item_id}')">Remove</button>
        </div>
      </div>
    `).join('');
  } catch (e) {
    console.error('Error listing banks:', e);
  }
}

export async function syncBank(itemId) {
  const btn = document.querySelector(`[data-item-id="${itemId}"] .btn-secondary`);
  if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
  try {
    const result = await syncTransactionsFn({ item_id: itemId });
    const { added, modified, removed } = result.data;
    toast(`Synced: ${added} new, ${modified} updated, ${removed} removed`, 'success');
    await renderConnectedBanks();
    await renderPendingTransactions();
  } catch (e) {
    toast('Sync error: ' + e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Sync Now'; }
  }
}

export async function removeBank(itemId) {
  if (!confirm('Remove this bank connection? Existing transactions are not affected.')) return;
  try {
    await removePlaidItemFn({ item_id: itemId });
    toast('Bank removed', 'info');
    await renderConnectedBanks();
  } catch (e) {
    toast('Error removing bank: ' + e.message, 'error');
  }
}

// ── Pending transactions review ─────────────────────────────────────────────

let pendingList = [];
let accountList = [];

export async function renderPendingTransactions(accounts = []) {
  if (accounts.length) accountList = accounts;
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  pendingList = await getPendingTransactions(uid);

  const container = el('pending-transactions');
  if (!container) return;

  if (pendingList.length === 0) {
    container.innerHTML = '<p class="muted">No pending transactions from bank.</p>';
    return;
  }

  container.innerHTML = `
    <table class="pending-table">
      <thead>
        <tr>
          <th>Date</th><th>Description</th><th>Amount</th>
          <th>Account</th><th>Actions</th>
        </tr>
      </thead>
      <tbody>
        ${pendingList.map((tx, i) => `
          <tr>
            <td>${tx.date}</td>
            <td>${escHtml(tx.merchantName || tx.name || '')}</td>
            <td class="${tx.amount > 0 ? 'payment-col' : 'deposit-col'}">
              ${tx.amount > 0 ? fmt$(tx.amount) : fmt$(Math.abs(tx.amount))}
            </td>
            <td>
              <select class="pending-acct-sel" data-idx="${i}">
                <option value="">-- Select account --</option>
                ${accountList.map(a => `<option value="${escHtml(a.name)}">${escHtml(a.name)}</option>`).join('')}
              </select>
            </td>
            <td class="pending-actions">
              <button class="btn-primary btn-sm" onclick="window.acceptPending(${i})">Accept</button>
              <button class="btn-secondary btn-sm" onclick="window.skipPending(${i})">Skip</button>
            </td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    <div class="bulk-actions">
      <button class="btn-primary" onclick="window.acceptAllPending()">Accept All (unmatched)</button>
    </div>
  `;
}

export async function acceptPending(idx) {
  const pending = pendingList[idx];
  if (!pending) return;
  const sel = document.querySelector(`.pending-acct-sel[data-idx="${idx}"]`);
  const accountName = sel?.value;
  if (!accountName) { toast('Select an account first', 'error'); return; }

  const acct = accountList.find(a => a.name === accountName);
  // Plaid: positive amount = debit (payment), negative = credit (deposit)
  const payment = pending.amount > 0 ? pending.amount : 0;
  const deposit = pending.amount < 0 ? Math.abs(pending.amount) : 0;

  // Try to find a matching existing transaction
  const existingTxs = await getTransactions(accountName);
  const match = findMatch(existingTxs, pending);

  if (match) {
    // Mark the existing transaction as cleared
    const { updateTransactionCleared } = await import('./db.js');
    await updateTransactionCleared(match.docId, '*', {
      matchDate: pending.date,
      matchDescription: pending.merchantName || pending.name,
      matchWithdrawals: payment,
      matchDeposits: deposit,
    });
    toast(`Matched to existing transaction: ${match.payee}`, 'success');
  } else {
    // Create a new transaction
    await saveTransaction({
      date: Timestamp.fromDate(new Date(pending.date)),
      payee: pending.merchantName || pending.name,
      memo: pending.name !== pending.merchantName ? pending.name : '',
      payment,
      deposit,
      category: '',
      cleared: '*',
      accountName,
      accountType: acct?.type || 'Bank',
      splits: [],
      matchDate: Timestamp.fromDate(new Date(pending.date)),
      matchDescription: pending.merchantName || pending.name,
      matchWithdrawals: payment,
      matchDeposits: deposit,
      plaidTransactionId: pending.plaidTransactionId,
    });
    toast('New transaction created', 'success');
  }

  await dismissPendingTransaction(pending.docId);
  await renderPendingTransactions();
}

export async function skipPending(idx) {
  const pending = pendingList[idx];
  if (!pending) return;
  await dismissPendingTransaction(pending.docId);
  pendingList.splice(idx, 1);
  await renderPendingTransactions();
}

export async function acceptAllPending() {
  toast('Accepting all unmatched pending transactions...', 'info');
  // Accept only ones that have no obvious match and have an account pre-selected
  const sels = document.querySelectorAll('.pending-acct-sel');
  for (let i = pendingList.length - 1; i >= 0; i--) {
    const sel = sels[i];
    if (sel?.value) await acceptPending(i);
  }
}

function findMatch(existing, pending) {
  const pendingDate = new Date(pending.date);
  const amount = Math.abs(pending.amount);
  return existing.find(tx => {
    if (tx.cleared === 'X' || tx.cleared === '*') return false;
    const txDate = tx.date?.toDate ? tx.date.toDate() : new Date(tx.date || 0);
    const dayDiff = Math.abs((txDate - pendingDate) / 86400000);
    if (dayDiff > 5) return false;
    const txAmt = pending.amount > 0 ? tx.payment : tx.deposit;
    return Math.abs(txAmt - amount) < 0.01;
  }) || null;
}

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
