import { auth } from './firebase-config.js';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut }
  from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import { getAccounts, saveAccount, deleteAccount } from './db.js';
import { loadRegister, renderRegister, openNewTransactionModal,
         saveTransactionFromModal, deleteCurrentTransaction,
         closeTransactionModal } from './register.js';
import { initPlaidLink, openPlaidLink, renderConnectedBanks,
         syncBank, removeBank, renderPendingTransactions,
         acceptPending, skipPending, acceptAllPending } from './plaid.js';
import { setupCSVDropzone } from './csv-import.js';
import { loadReconcile, toggleReconcileRow, setStatementBalance,
         finishReconciliation } from './reconcile.js';
import { toast, el, show, hide } from './utils.js';

// ── State ────────────────────────────────────────────────────────────────────
let currentUser = null;
let accounts = [];
let currentAccount = null;
let currentView = 'register';

// ── Auth ─────────────────────────────────────────────────────────────────────
onAuthStateChanged(auth, async user => {
  if (user) {
    currentUser = user;
    el('user-email').textContent = user.email;
    hide('login-screen');
    show('app');
    await bootApp();
  } else {
    currentUser = null;
    show('login-screen');
    hide('app');
  }
});

el('login-btn').addEventListener('click', async () => {
  const email = el('login-email').value.trim();
  const pw = el('login-password').value;
  el('login-error').textContent = '';
  try {
    await signInWithEmailAndPassword(auth, email, pw);
  } catch (e) {
    el('login-error').textContent = e.message;
  }
});
el('login-password').addEventListener('keydown', e => {
  if (e.key === 'Enter') el('login-btn').click();
});

el('logout-btn').addEventListener('click', () => signOut(auth));

// ── Boot ─────────────────────────────────────────────────────────────────────
async function bootApp() {
  accounts = await getAccounts();
  renderAccountSidebar();
  setupCSVDropzone(() => currentAccount);
  await initPlaidLink();
  window.addEventListener('transactions-imported', async e => {
    if (currentAccount && e.detail.accountName === currentAccount.name) {
      await loadRegister(currentAccount);
    }
  });
  if (accounts.length > 0) selectAccount(accounts[0]);
  else switchView('sync');
}

// ── Sidebar account list ──────────────────────────────────────────────────────
function renderAccountSidebar() {
  const list = el('account-list');
  list.innerHTML = accounts.map(a => `
    <div class="acct-item ${currentAccount?.docId === a.docId ? 'active' : ''}"
         data-doc-id="${a.docId}">
      <span class="acct-name">${escHtml(a.name)}</span>
      <span class="acct-type">${escHtml(a.type)}</span>
    </div>
  `).join('');
  list.querySelectorAll('.acct-item').forEach(item => {
    item.addEventListener('click', () => {
      const acct = accounts.find(a => a.docId === item.dataset.docId);
      if (acct) selectAccount(acct);
    });
  });
}

async function selectAccount(acct) {
  currentAccount = acct;
  renderAccountSidebar();
  if (currentView === 'register') await loadRegister(acct);
  if (currentView === 'reconcile') await loadReconcile(acct, accounts);
}

// ── Navigation ────────────────────────────────────────────────────────────────
document.querySelectorAll('.nav-link').forEach(link => {
  link.addEventListener('click', e => {
    e.preventDefault();
    switchView(link.dataset.view);
  });
});

async function switchView(view) {
  currentView = view;
  document.querySelectorAll('.view').forEach(s => s.classList.add('hidden'));
  document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
  el(`view-${view}`)?.classList.remove('hidden');
  document.querySelector(`.nav-link[data-view="${view}"]`)?.classList.add('active');

  if (view === 'register' && currentAccount) await loadRegister(currentAccount);
  if (view === 'sync') {
    await renderConnectedBanks();
    await renderPendingTransactions(accounts);
  }
  if (view === 'reconcile') await loadReconcile(currentAccount, accounts);
  if (view === 'reports') renderReports();
}

// ── Register ──────────────────────────────────────────────────────────────────
el('add-transaction-btn')?.addEventListener('click', openNewTransactionModal);
el('register-search')?.addEventListener('input', renderRegister);
el('modal-save-btn')?.addEventListener('click', saveTransactionFromModal);
el('modal-delete-btn')?.addEventListener('click', deleteCurrentTransaction);
el('modal-cancel-btn')?.addEventListener('click', closeTransactionModal);
el('modal-transaction')?.addEventListener('click', e => {
  if (e.target === el('modal-transaction')) closeTransactionModal();
});

// ── Account management ────────────────────────────────────────────────────────
el('add-account-btn')?.addEventListener('click', () => {
  el('modal-account').classList.remove('hidden');
  el('acct-name').value = '';
  el('acct-type').value = 'Bank';
  el('acct-active').checked = true;
});
el('acct-save-btn')?.addEventListener('click', async () => {
  const name = el('acct-name').value.trim();
  const type = el('acct-type').value;
  const active = el('acct-active').checked;
  if (!name) { toast('Account name is required', 'error'); return; }
  await saveAccount({ name, type, active });
  accounts = await getAccounts();
  renderAccountSidebar();
  el('modal-account').classList.add('hidden');
  toast('Account saved', 'success');
});
el('acct-cancel-btn')?.addEventListener('click', () => el('modal-account').classList.add('hidden'));

// ── Sync ──────────────────────────────────────────────────────────────────────
el('connect-bank-btn')?.addEventListener('click', openPlaidLink);

// ── Reconcile ────────────────────────────────────────────────────────────────
el('stmt-balance-input')?.addEventListener('input', e => setStatementBalance(e.target.value));
el('reconcile-finish-btn')?.addEventListener('click', finishReconciliation);

// ── Reports ──────────────────────────────────────────────────────────────────
import { getTransactions, computeBalances } from './db.js';

async function renderReports() {
  if (!currentAccount) {
    el('reports-content').innerHTML = '<p class="muted">Select an account to view reports.</p>';
    return;
  }
  const txs = await getTransactions(currentAccount.name);
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();

  // Current month spending by category
  const monthTxs = txs.filter(tx => {
    const d = tx.date?.toDate ? tx.date.toDate() : new Date(tx.date || 0);
    return d.getFullYear() === year && d.getMonth() === month && tx.payment > 0;
  });

  const catMap = {};
  for (const tx of monthTxs) {
    const cat = tx.category || 'Uncategorized';
    catMap[cat] = (catMap[cat] || 0) + tx.payment;
  }
  const sorted = Object.entries(catMap).sort((a, b) => b[1] - a[1]);

  // Monthly summary for last 12 months
  const monthlyMap = {};
  for (const tx of txs) {
    const d = tx.date?.toDate ? tx.date.toDate() : new Date(tx.date || 0);
    if (isNaN(d)) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (!monthlyMap[key]) monthlyMap[key] = { income: 0, expenses: 0 };
    monthlyMap[key].income += tx.deposit || 0;
    monthlyMap[key].expenses += tx.payment || 0;
  }
  const last12 = Object.entries(monthlyMap).sort().slice(-12);
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  const fmt$ = n => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

  el('reports-content').innerHTML = `
    <div class="report-section">
      <h3>Spending by Category — ${months[month]} ${year}</h3>
      ${sorted.length === 0 ? '<p class="muted">No payment transactions this month.</p>' : `
      <table class="report-table">
        <thead><tr><th>Category</th><th>Amount</th><th></th></tr></thead>
        <tbody>
          ${sorted.map(([cat, amt]) => {
            const pct = Math.round(amt / sorted.reduce((s, [, a]) => s + a, 0) * 100);
            return `<tr>
              <td>${escHtml(cat)}</td>
              <td class="payment-col">${fmt$(amt)}</td>
              <td><div class="bar-cell"><div class="bar" style="width:${pct}%"></div></div></td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`}
    </div>
    <div class="report-section">
      <h3>Monthly Summary — Last 12 Months</h3>
      <table class="report-table">
        <thead><tr><th>Month</th><th>Income</th><th>Expenses</th><th>Net</th></tr></thead>
        <tbody>
          ${last12.map(([key, v]) => {
            const [y, m] = key.split('-');
            const net = v.income - v.expenses;
            return `<tr>
              <td>${months[parseInt(m) - 1]} ${y}</td>
              <td class="deposit-col">${fmt$(v.income)}</td>
              <td class="payment-col">${fmt$(v.expenses)}</td>
              <td class="${net >= 0 ? 'deposit-col' : 'payment-col'}">${fmt$(net)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;
}

// ── Expose globals for inline onclick handlers ────────────────────────────────
window.syncBank = syncBank;
window.removeBank = removeBank;
window.acceptPending = acceptPending;
window.skipPending = skipPending;
window.acceptAllPending = acceptAllPending;
window.toggleReconcileRow = toggleReconcileRow;

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
