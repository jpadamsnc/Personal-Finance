import { db } from './firebase-config.js';
import {
  collection, doc, getDoc, getDocs, addDoc, setDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, startAfter, writeBatch,
  serverTimestamp, Timestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

// ── Accounts ────────────────────────────────────────────────────────────────

export async function getAccounts() {
  const snap = await getDocs(collection(db, 'accounts'));
  return snap.docs.map(d => ({ docId: d.id, ...d.data() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveAccount(acct) {
  const id = acct.name.replace(/[^a-zA-Z0-9_-]/g, '_');
  await setDoc(doc(db, 'accounts', id), acct, { merge: true });
  return id;
}

export async function deleteAccount(docId) {
  await deleteDoc(doc(db, 'accounts', docId));
}

// ── Categories ──────────────────────────────────────────────────────────────

export async function getCategories() {
  const snap = await getDocs(query(collection(db, 'categories'), orderBy('name')));
  return snap.docs.map(d => d.data().name);
}

export async function saveCategory(name) {
  const id = name.replace(/[^a-zA-Z0-9_\- ]/g, '_').substring(0, 100);
  await setDoc(doc(db, 'categories', id), { name }, { merge: true });
}

// ── Transactions ─────────────────────────────────────────────────────────────

export async function getTransactions(accountName, opts = {}) {
  const { searchText, clearedFilter, pageSize = 500, after = null } = opts;
  let q = query(
    collection(db, 'transactions'),
    where('accountName', '==', accountName),
    orderBy('date', 'asc'),
  );
  if (clearedFilter) q = query(q, where('cleared', '==', clearedFilter));
  if (after) q = query(q, startAfter(after));
  q = query(q, limit(pageSize));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ docId: d.id, ...d.data() }));
}

export async function getTransaction(docId) {
  const snap = await getDoc(doc(db, 'transactions', docId));
  return snap.exists() ? { docId: snap.id, ...snap.data() } : null;
}

export async function saveTransaction(tx) {
  const { docId, ...data } = tx;
  data.updatedAt = serverTimestamp();
  if (!data.date && data.dateStr) {
    data.date = Timestamp.fromDate(new Date(data.dateStr));
  }
  if (docId) {
    await updateDoc(doc(db, 'transactions', docId), data);
    return docId;
  } else {
    // Auto-assign an ID based on max existing + 1
    const snap = await getDocs(
      query(collection(db, 'transactions'), orderBy('id', 'desc'), limit(1))
    );
    const maxId = snap.empty ? 0 : (snap.docs[0].data().id || 0);
    data.id = maxId + 1;
    data.createdAt = serverTimestamp();
    const ref = await addDoc(collection(db, 'transactions'), data);
    return ref.id;
  }
}

export async function deleteTransaction(docId) {
  await deleteDoc(doc(db, 'transactions', docId));
}

export async function updateTransactionCleared(docId, cleared, matchData = {}) {
  const updates = { cleared, updatedAt: serverTimestamp() };
  if (matchData.matchDate) updates.matchDate = Timestamp.fromDate(new Date(matchData.matchDate));
  if (matchData.matchDescription) updates.matchDescription = matchData.matchDescription;
  if (matchData.matchWithdrawals !== undefined) updates.matchWithdrawals = matchData.matchWithdrawals;
  if (matchData.matchDeposits !== undefined) updates.matchDeposits = matchData.matchDeposits;
  await updateDoc(doc(db, 'transactions', docId), updates);
}

// ── Pending transactions (from Plaid) ───────────────────────────────────────

export async function getPendingTransactions(userId) {
  const snap = await getDocs(
    query(collection(db, 'pendingTransactions'),
      where('userId', '==', userId),
      where('status', '==', 'pending'),
      orderBy('date', 'desc'),
    )
  );
  return snap.docs.map(d => ({ docId: d.id, ...d.data() }));
}

export async function dismissPendingTransaction(docId) {
  await deleteDoc(doc(db, 'pendingTransactions', docId));
}

// ── Account balance (last transaction's running balance) ────────────────────
// We compute balance client-side from loaded transactions.
export function computeBalances(transactions) {
  let bal = 0;
  return transactions.map(tx => {
    bal += (tx.deposit || 0) - (tx.payment || 0);
    return { ...tx, balance: bal };
  });
}
