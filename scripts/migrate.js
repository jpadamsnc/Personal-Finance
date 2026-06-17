/**
 * One-time migration: QData.csv → Firestore
 *
 * Setup:
 *   1. Download service account key from Firebase Console →
 *      Project Settings → Service Accounts → Generate new private key
 *   2. Save it as scripts/service-account-key.json
 *   3. cd scripts && npm install
 *   4. node migrate.js
 */

const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');

const SERVICE_ACCOUNT = path.join(__dirname, 'service-account-key.json');
const CSV_PATH = path.join(__dirname, '..', 'Qdata.csv');

if (!fs.existsSync(SERVICE_ACCOUNT)) {
  console.error('ERROR: scripts/service-account-key.json not found.');
  console.error('Download it from Firebase Console → Project Settings → Service Accounts');
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(require(SERVICE_ACCOUNT)),
});
const db = admin.firestore();

// Column indexes (0-based) — only use columns 0-44
const COL = {
  ID: 0, DATE: 1, AMOUNT: 2, DEPOSIT: 3, PAYMENT: 4,
  PAYEE: 5, MEMO: 6, CATEGORY: 7, CLASS: 8, CHECK_NO: 9,
  ADDRESS: 10, ADDRESS2: 11, CLR: 12, REIMBURSE: 13,
  INVEST_ACTION: 14, SECURITY_ID: 15, SECURITY_NAME: 16,
  TICKER: 17, PRICE: 18, QUANTITY: 19, COMMISSION: 20,
  RECORD_TYPE: 21, ACCOUNT_NAME: 22, ACCOUNT_TYPE: 23,
  SPLIT1: 24, SPLIT_CAT1: 25, SPLIT2: 26, SPLIT_CAT2: 27,
  SPLIT3: 28, SPLIT_CAT3: 29, SPLIT4: 30, SPLIT_CAT4: 31,
  SPLIT5: 32, SPLIT_CAT5: 33, SPLIT6: 34, SPLIT_CAT6: 35,
  SPLIT7: 36, SPLIT_CAT7: 37, SPLIT8: 38, SPLIT_CAT8: 39,
  BALANCE: 40, MATCH_DATE: 41, MATCH_DESC: 42,
  MATCH_WD: 43, MATCH_DEP: 44,
};

function parseDate(str) {
  if (!str || str.trim() === '') return null;
  const d = new Date(str.trim());
  return isNaN(d.getTime()) ? null : admin.firestore.Timestamp.fromDate(d);
}

function parseNum(str) {
  if (!str || str.trim() === '') return 0;
  const n = parseFloat(str.replace(/[$,\s]/g, ''));
  return isNaN(n) ? 0 : n;
}

function str(val) {
  return (val || '').trim();
}

async function commitBatch(batch, count) {
  await batch.commit();
  process.stdout.write(`\r  Imported ${count} transactions...`);
}

async function migrate() {
  console.log('Reading CSV...');
  const raw = fs.readFileSync(CSV_PATH, 'utf8');
  // Parse without header row to avoid duplicate-column-name issues
  const rows = parse(raw, {
    columns: false,
    skip_empty_lines: true,
    from_line: 2, // skip header
    relax_column_count: true,
  });
  console.log(`Found ${rows.length} data rows`);

  // ── Pass 1: collect accounts and categories ─────────────────────────────
  const accounts = new Map(); // name → {name, type, active}
  const categories = new Set();

  for (const row of rows) {
    const acctName = str(row[COL.ACCOUNT_NAME]);
    if (acctName && !accounts.has(acctName)) {
      accounts.set(acctName, {
        name: acctName,
        type: str(row[COL.ACCOUNT_TYPE]) || 'Bank',
        active: true,
      });
    }
    if (str(row[COL.CATEGORY])) categories.add(str(row[COL.CATEGORY]));
    for (let i = 0; i < 8; i++) {
      const cat = str(row[COL.SPLIT_CAT1 + i * 2]);
      if (cat) categories.add(cat);
    }
  }

  // ── Write accounts ──────────────────────────────────────────────────────
  console.log(`\nImporting ${accounts.size} accounts...`);
  for (const [, acct] of accounts) {
    const id = acct.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    await db.collection('accounts').doc(id).set(acct, { merge: true });
  }
  console.log('  Accounts done.');

  // ── Write categories ────────────────────────────────────────────────────
  console.log(`Importing ${categories.size} categories...`);
  let catBatch = db.batch();
  let catCount = 0;
  for (const cat of categories) {
    const id = cat.replace(/[^a-zA-Z0-9_\- ]/g, '_').substring(0, 100);
    catBatch.set(db.collection('categories').doc(id), { name: cat });
    catCount++;
    if (catCount % 500 === 0) {
      await catBatch.commit();
      catBatch = db.batch();
    }
  }
  if (catCount % 500 !== 0) await catBatch.commit();
  console.log('  Categories done.');

  // ── Write transactions in batches of 500 ────────────────────────────────
  console.log('Importing transactions...');
  let txBatch = db.batch();
  let txCount = 0;
  let skipped = 0;

  for (const row of rows) {
    const id = str(row[COL.ID]);
    const acctName = str(row[COL.ACCOUNT_NAME]);
    if (!id || !acctName) { skipped++; continue; }

    const splits = [];
    for (let i = 0; i < 8; i++) {
      const amount = parseNum(row[COL.SPLIT1 + i * 2]);
      const cat = str(row[COL.SPLIT_CAT1 + i * 2]);
      if (amount !== 0 || cat) {
        splits.push({ amount, category: cat });
      }
    }

    const tx = {
      id: parseInt(id) || 0,
      date: parseDate(row[COL.DATE]),
      deposit: parseNum(row[COL.DEPOSIT]),
      payment: parseNum(row[COL.PAYMENT]),
      payee: str(row[COL.PAYEE]),
      memo: str(row[COL.MEMO]),
      category: str(row[COL.CATEGORY]),
      checkNo: str(row[COL.CHECK_NO]),
      cleared: str(row[COL.CLR]),
      accountName: acctName,
      accountType: str(row[COL.ACCOUNT_TYPE]),
      splits,
      matchDate: parseDate(row[COL.MATCH_DATE]),
      matchDescription: str(row[COL.MATCH_DESC]),
      matchWithdrawals: parseNum(row[COL.MATCH_WD]),
      matchDeposits: parseNum(row[COL.MATCH_DEP]),
    };

    txBatch.set(db.collection('transactions').doc(id), tx);
    txCount++;

    if (txCount % 500 === 0) {
      await commitBatch(txBatch, txCount);
      txBatch = db.batch();
    }
  }
  if (txCount % 500 !== 0) await commitBatch(txBatch, txCount);

  console.log(`\n\nDone!`);
  console.log(`  Accounts:     ${accounts.size}`);
  console.log(`  Categories:   ${categories.size}`);
  console.log(`  Transactions: ${txCount}`);
  if (skipped) console.log(`  Skipped:      ${skipped} (missing ID or account name)`);
}

migrate().catch(err => {
  console.error('\nMigration failed:', err);
  process.exit(1);
});
