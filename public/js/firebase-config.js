import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import { getFunctions } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-functions.js';

const firebaseConfig = {
  apiKey: "AIzaSyDJwldnCtixp7Rr9h0GOmNJEhjpT2ahhvw",
  authDomain: "personal-finance-ee5dd.firebaseapp.com",
  projectId: "personal-finance-ee5dd",
  storageBucket: "personal-finance-ee5dd.firebasestorage.app",
  messagingSenderId: "22340906505",
  appId: "1:22340906505:web:07d68a2cf2c626be3112d8",
  measurementId: "G-TX25DZPVV3"
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);
export const fns = getFunctions(app);
