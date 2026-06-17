const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { Configuration, PlaidApi, PlaidEnvironments, Products, CountryCode } = require('plaid');

admin.initializeApp();
const db = admin.firestore();

function getPlaidClient() {
  const envName = process.env.PLAID_ENV || 'sandbox';
  const env = envName === 'production' ? PlaidEnvironments.production
    : envName === 'development' ? PlaidEnvironments.development
    : PlaidEnvironments.sandbox;

  const config = new Configuration({
    basePath: env,
    baseOptions: {
      headers: {
        'PLAID-CLIENT-ID': process.env.PLAID_CLIENT_ID,
        'PLAID-SECRET': process.env.PLAID_SECRET,
      },
    },
  });
  return new PlaidApi(config);
}

// ── Create link token (step 1 of Plaid Link flow) ──────────────────────────
exports.createLinkToken = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Login required');
  const plaid = getPlaidClient();
  const response = await plaid.linkTokenCreate({
    user: { client_user_id: context.auth.uid },
    client_name: 'Personal Finance',
    products: [Products.Transactions],
    country_codes: [CountryCode.Us],
    language: 'en',
  });
  return { link_token: response.data.link_token };
});

// ── Exchange public token (step 2 — after user completes Plaid Link) ───────
exports.exchangePublicToken = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Login required');
  const { public_token, metadata } = data;
  const plaid = getPlaidClient();
  const response = await plaid.itemPublicTokenExchange({ public_token });
  const { access_token, item_id } = response.data;

  await db.collection('plaidItems').doc(item_id).set({
    userId: context.auth.uid,
    accessToken: access_token,
    institutionId: metadata.institution.institution_id,
    institutionName: metadata.institution.name,
    plaidAccounts: metadata.accounts,
    cursor: null,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    lastSynced: null,
  });

  return {
    item_id,
    institution: metadata.institution.name,
    accounts: metadata.accounts,
  };
});

// ── Sync transactions for one Plaid item ───────────────────────────────────
exports.syncTransactions = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Login required');
  const { item_id } = data;

  const itemSnap = await db.collection('plaidItems').doc(item_id).get();
  if (!itemSnap.exists || itemSnap.data().userId !== context.auth.uid) {
    throw new functions.https.HttpsError('permission-denied', 'Access denied');
  }

  const { accessToken, cursor: savedCursor } = itemSnap.data();
  const plaid = getPlaidClient();

  let added = [];
  let modified = [];
  let removed = [];
  let hasMore = true;
  let nextCursor = savedCursor || undefined;

  while (hasMore) {
    const resp = await plaid.transactionsSync({
      access_token: accessToken,
      cursor: nextCursor,
      count: 500,
    });
    added = added.concat(resp.data.added);
    modified = modified.concat(resp.data.modified);
    removed = removed.concat(resp.data.removed);
    hasMore = resp.data.has_more;
    nextCursor = resp.data.next_cursor;
  }

  await db.collection('plaidItems').doc(item_id).update({
    cursor: nextCursor,
    lastSynced: admin.firestore.FieldValue.serverTimestamp(),
  });

  // Store pending transactions in Firestore for the user to review
  const batch = db.batch();
  for (const tx of added) {
    const ref = db.collection('pendingTransactions').doc(tx.transaction_id);
    batch.set(ref, {
      userId: context.auth.uid,
      item_id,
      plaidTransactionId: tx.transaction_id,
      date: tx.date,
      name: tx.name,
      merchantName: tx.merchant_name || tx.name,
      amount: tx.amount, // positive = debit (Plaid convention)
      accountId: tx.account_id,
      pending: tx.pending,
      category: tx.personal_finance_category?.primary || '',
      status: 'pending', // user hasn't accepted yet
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  for (const tx of modified) {
    const ref = db.collection('pendingTransactions').doc(tx.transaction_id);
    batch.set(ref, {
      userId: context.auth.uid,
      item_id,
      plaidTransactionId: tx.transaction_id,
      date: tx.date,
      name: tx.name,
      merchantName: tx.merchant_name || tx.name,
      amount: tx.amount,
      accountId: tx.account_id,
      pending: tx.pending,
      category: tx.personal_finance_category?.primary || '',
      status: 'pending',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  }
  for (const tx of removed) {
    const ref = db.collection('pendingTransactions').doc(tx.transaction_id);
    batch.delete(ref);
  }
  await batch.commit();

  return {
    added: added.length,
    modified: modified.length,
    removed: removed.length,
  };
});

// ── List connected Plaid items for the current user ────────────────────────
exports.listPlaidItems = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Login required');
  const snap = await db.collection('plaidItems')
    .where('userId', '==', context.auth.uid)
    .get();
  return snap.docs.map(d => ({
    item_id: d.id,
    institutionName: d.data().institutionName,
    plaidAccounts: d.data().plaidAccounts,
    lastSynced: d.data().lastSynced,
  }));
});

// ── Remove a Plaid item ────────────────────────────────────────────────────
exports.removePlaidItem = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Login required');
  const { item_id } = data;
  const itemSnap = await db.collection('plaidItems').doc(item_id).get();
  if (!itemSnap.exists || itemSnap.data().userId !== context.auth.uid) {
    throw new functions.https.HttpsError('permission-denied', 'Access denied');
  }
  const plaid = getPlaidClient();
  try {
    await plaid.itemRemove({ access_token: itemSnap.data().accessToken });
  } catch (e) {
    // item may already be removed at Plaid side
  }
  await db.collection('plaidItems').doc(item_id).delete();
  return { success: true };
});
