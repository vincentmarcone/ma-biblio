// Connexion et stockage en ligne (Firebase : comptes + base Firestore).
// Les clés ci-dessous identifient le projet ; elles ne sont pas secrètes,
// la sécurité est assurée par les règles Firestore (voir firestore.rules).

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserPopupRedirectResolver, onAuthStateChanged, GoogleAuthProvider, signInWithPopup,
  signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, updateProfile, signOut,
  connectAuthEmulator, deleteUser,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, setDoc, deleteDoc, collection, getDocs, onSnapshot, writeBatch,
  connectFirestoreEmulator, deleteField, query, orderBy, limit, addDoc,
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
// La connexion est gardée sur l'appareil (IndexedDB, sinon localStorage) :
// une fois connecté, on arrive directement dans sa bibliothèque.
const auth = initializeAuth(app, {
  persistence: [indexedDBLocalPersistence, browserLocalPersistence],
  popupRedirectResolver: browserPopupRedirectResolver,
});
auth.languageCode = "fr";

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

const ITEM_KEYS = ["type", "title", "creator", "year", "status", "progress", "rating", "date", "notes", "cover", "createdAt", "updatedAt"];
function cleanItem(item) {
  const out = {};
  for (const k of ITEM_KEYS) if (item[k] !== undefined) out[k] = item[k];
  return out;
}

export function saveItem(uid, item) {
  const { id } = item;
  const data = cleanItem(item);
  return setDoc(doc(db, "users", uid, "items", id), data);
}

export async function removeItem(uid, id) {
  const reactions = await getDocs(collection(db, "users", uid, "items", id, "reactions")).catch(() => null);
  if (reactions && reactions.docs.length) {
    const batch = writeBatch(db);
    for (const d of reactions.docs) batch.delete(d.ref);
    await batch.commit();
  }
  return deleteDoc(doc(db, "users", uid, "items", id));
}

export async function saveMany(uid, list) {
  for (let i = 0; i < list.length; i += 400) {
    const batch = writeBatch(db);
    for (const item of list.slice(i, i + 400)) {
      batch.set(doc(db, "users", uid, "items", item.id), cleanItem(item));
    }
    await batch.commit();
  }
}

// ---------- Amis (privé : seul le propriétaire peut lire sa liste) ----------

export async function getFriends(uid) {
  const snap = await getDoc(doc(db, "users", uid, "private", "friends"));
  return snap.exists() ? snap.data().list || [] : [];
}

export function saveFriends(uid, list) {
  return setDoc(doc(db, "users", uid, "private", "friends"), { list });
}

// Ancienne version : la liste d'amis était dans le profil public.
export async function moveLegacyFriends(uid, legacy) {
  const current = await getFriends(uid);
  const merged = [...current];
  for (const f of legacy || []) if (f && f.uid && !merged.some((m) => m.uid === f.uid)) merged.push(f);
  await saveFriends(uid, merged);
  await setDoc(doc(db, "users", uid), { friends: deleteField() }, { merge: true });
  return merged;
}

// ---------- Suppression du compte ----------

export async function deleteAccount(uid) {
  const items = await getDocs(collection(db, "users", uid, "items"));
  for (const it of items.docs) {
    const reactions = await getDocs(collection(it.ref, "reactions"));
    if (reactions.docs.length) {
      const batch = writeBatch(db);
      for (const d of reactions.docs) batch.delete(d.ref);
      await batch.commit();
    }
  }
  const inbox = await getDocs(collection(db, "users", uid, "inbox"));
  for (let i = 0; i < inbox.docs.length; i += 400) {
    const batch = writeBatch(db);
    for (const d of inbox.docs.slice(i, i + 400)) batch.delete(d.ref);
    await batch.commit();
  }
  for (let i = 0; i < items.docs.length; i += 400) {
    const batch = writeBatch(db);
    for (const d of items.docs.slice(i, i + 400)) batch.delete(d.ref);
    await batch.commit();
  }
  await deleteDoc(doc(db, "users", uid, "private", "friends"));
  await deleteDoc(doc(db, "users", uid));
  await deleteUser(auth.currentUser);
}

// ---------- Entre amis ----------

// Les derniers éléments modifiés d'une bibliothèque partagée (pour le fil d'actu).
export async function getRecentItems(uid, n = 10) {
  const snap = await getDocs(query(collection(db, "users", uid, "items"), orderBy("updatedAt", "desc"), limit(n)));
  return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
}

// Réactions (une par personne) sur un élément.
export function watchReactions(ownerUid, itemId, cb) {
  return onSnapshot(
    collection(db, "users", ownerUid, "items", itemId, "reactions"),
    (snap) => cb(snap.docs.map((d) => ({ ...d.data(), id: d.id }))),
    () => cb([]),
  );
}

export async function react(ownerUid, item, me, data) {
  const at = Date.now();
  await setDoc(doc(db, "users", ownerUid, "items", item.id, "reactions", me.uid), {
    from: me.uid, name: me.name, emoji: data.emoji || "", comment: data.comment || "", at,
  });
  // Petit message dans la boîte du propriétaire pour qu'il voie la réaction.
  await addDoc(collection(db, "users", ownerUid, "inbox"), {
    from: me.uid, fromName: me.name, itemId: item.id, itemTitle: (item.title || "").slice(0, 300),
    emoji: data.emoji || "", comment: data.comment || "", at,
  });
}

export function removeReaction(ownerUid, itemId, reactorUid) {
  return deleteDoc(doc(db, "users", ownerUid, "items", itemId, "reactions", reactorUid));
}

export function watchInbox(uid, cb) {
  return onSnapshot(
    query(collection(db, "users", uid, "inbox"), orderBy("at", "desc"), limit(40)),
    (snap) => cb(snap.docs.map((d) => ({ ...d.data(), id: d.id }))),
    () => cb([]),
  );
}

// Jeton du compte connecté, pour les fonctions Cloudflare (visites, notifications).
export async function idToken() {
  return auth.currentUser ? auth.currentUser.getIdToken() : null;
}
