// Connexion et stockage en ligne (Firebase : comptes + base Firestore).
// Les clés ci-dessous identifient le projet ; elles ne sont pas secrètes,
// la sécurité est assurée par les règles Firestore (voir firestore.rules).

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup,
  signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, updateProfile, signOut, setPersistence, browserLocalPersistence,
  connectAuthEmulator,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, setDoc, deleteDoc, collection, getDocs, onSnapshot, writeBatch,
  connectFirestoreEmulator,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDzJxJ2QGZhUSsM_g2JjQyQEPE5ITMhveA",
  authDomain: "ma-biblio-575fe.firebaseapp.com",
  projectId: "ma-biblio-575fe",
  storageBucket: "ma-biblio-575fe.firebasestorage.app",
  messagingSenderId: "149772336489",
  appId: "1:149772336489:web:b787aa73145fedc49c11f8",
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
auth.languageCode = "fr";
setPersistence(auth, browserLocalPersistence).catch(() => {});

// Tests sur l'ordinateur de développement : émulateurs locaux, jamais en ligne.
const LOCAL_TEST = location.hostname === "localhost" && new URLSearchParams(location.search).has("emu");

let db;
try {
  // Cache local : l'appli reste utilisable hors connexion.
  db = initializeFirestore(app, LOCAL_TEST ? {} : { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (e) {
  db = initializeFirestore(app, {});
}
if (LOCAL_TEST) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

export function watchUser(cb) {
  return onAuthStateChanged(auth, cb);
}

export function loginGoogle() {
  return signInWithPopup(auth, new GoogleAuthProvider());
}

export function loginEmail(email, password) {
  return signInWithEmailAndPassword(auth, email, password);
}

export async function signupEmail(name, email, password) {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  if (name) await updateProfile(cred.user, { displayName: name });
  return cred;
}

export function resetPassword(email) {
  return sendPasswordResetEmail(auth, email);
}

export function logout() {
  return signOut(auth);
}

// ---------- Profil ----------

export async function getProfile(uid) {
  const snap = await getDoc(doc(db, "users", uid));
  return snap.exists() ? snap.data() : null;
}

export function saveProfile(uid, data) {
  return setDoc(doc(db, "users", uid), { ...data, updatedAt: Date.now() }, { merge: true });
}

export function watchProfile(uid, cb) {
  return onSnapshot(doc(db, "users", uid), (s) => cb(s.exists() ? s.data() : null), () => cb(null));
}

// ---------- Bibliothèque ----------

export function watchItems(uid, cb, onError) {
  return onSnapshot(
    collection(db, "users", uid, "items"),
    (snap) => cb(snap.docs.map((d) => ({ ...d.data(), id: d.id }))),
    onError,
  );
}

export async function getItems(uid) {
  const snap = await getDocs(collection(db, "users", uid, "items"));
  return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
}

export function saveItem(uid, item) {
  const { id, ...data } = item;
  return setDoc(doc(db, "users", uid, "items", id), data);
}

export function removeItem(uid, id) {
  return deleteDoc(doc(db, "users", uid, "items", id));
}

export async function saveMany(uid, list) {
  for (let i = 0; i < list.length; i += 400) {
    const batch = writeBatch(db);
    for (const item of list.slice(i, i + 400)) {
      const { id, ...data } = item;
      batch.set(doc(db, "users", uid, "items", id), data);
    }
    await batch.commit();
  }
}
