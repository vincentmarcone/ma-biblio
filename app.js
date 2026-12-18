// Ma Biblio — bibliothèque personnelle (livres, mangas, films, séries, animés)
// Chaque personne a son compte ; sa bibliothèque est enregistrée en ligne (Firebase)
// et peut être partagée en lecture seule avec ses amis via un lien.

import * as cloud from "./cloud.js?v=4";

// ---------- Réglages ----------

const TYPES = {
  livre: { label: "Livre", plural: "Livres", emoji: "📖", creator: "Auteur", progress: "Ex. Page 120", done: "Lu", todo: "À lire" },
  manga: { label: "Manga", plural: "Mangas", emoji: "📚", creator: "Auteur", progress: "Ex. Tome 12", done: "Lu", todo: "À lire" },
  film: { label: "Film", plural: "Films", emoji: "🎬", creator: "Réalisateur", progress: "", done: "Vu", todo: "À voir" },
  serie: { label: "Série", plural: "Séries", emoji: "📺", creator: "Créateur", progress: "Ex. S2 E5", done: "Vu", todo: "À voir" },
  anime: { label: "Animé", plural: "Animés", emoji: "🍥", creator: "Studio", progress: "Ex. S1 E8", done: "Vu", todo: "À voir" },
};

const STATUSES = ["termine", "en_cours", "a_faire", "attente_suite", "abandonne"];

function statusLabel(status, type) {
  const t = TYPES[type] || TYPES.livre;
  switch (status) {
    case "termine": return t.done;
    case "en_cours": return "En cours";
    case "a_faire": return t.todo;
    case "attente_suite": return "En attente d'une suite";
    case "abandonne": return "Abandonné";
    default: return status;
  }
}

const LOCAL_KEY = "ma-biblio-v1"; // ancienne version (avant les comptes)
const APP_URL = location.origin + location.pathname;

// ---------- État ----------

let user = null; // compte connecté
let profile = null; // { name, shared, friends: [{uid, name}] }
let items = []; // bibliothèque affichée (la mienne ou celle d'un ami)
let viewing = null; // { uid, name } quand on regarde la bibliothèque d'un ami
let filterType = "tout";
let filterStatus = "tout";
let query = "";
let editingId = null;
let readOnly = false;
let draft = null;
let unsubItems = null;
let unsubProfile = null;

// ---------- Outils ----------

const $ = (sel) => document.querySelector(sel);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

function normalize(s) {
  return (s || "").toString().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2800);
}

function stars(n) {
  return n ? "★".repeat(n) + "☆".repeat(5 - n) : "";
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function myName() {
  return (profile && profile.name) || (user && (user.displayName || (user.email || "").split("@")[0])) || "Moi";
}

function authError(e) {
  const code = (e && e.code) || "";
  const map = {
    "auth/invalid-email": "Adresse e-mail invalide.",
    "auth/missing-password": "Il manque le mot de passe.",
    "auth/weak-password": "Mot de passe trop court (6 caractères minimum).",
    "auth/email-already-in-use": "Un compte existe déjà avec cet e-mail : connecte-toi.",
    "auth/invalid-credential": "E-mail ou mot de passe incorrect.",
    "auth/wrong-password": "E-mail ou mot de passe incorrect.",
    "auth/user-not-found": "Aucun compte avec cet e-mail.",
    "auth/too-many-requests": "Trop d'essais. Réessaie dans quelques minutes.",
    "auth/popup-blocked": "La fenêtre Google a été bloquée. Ouvre l'appli dans Safari, ou utilise l'e-mail.",
    "auth/popup-closed-by-user": "",
    "auth/cancelled-popup-request": "",
    "auth/network-request-failed": "Pas de connexion internet.",
  };
  return code in map ? map[code] : "Une erreur est survenue. Réessaie.";
}

// ---------- Écrans ----------

function showScreen(name) {
  $("#screen-auth").hidden = name !== "auth";
  $("#screen-app").hidden = name !== "app";
  $("#screen-loading").hidden = name !== "loading";
}

// ---------- Connexion ----------

let authMode = "login";
let pendingName = "";

function renderAuthMode() {
  const signup = authMode === "signup";
  $("#auth-name-field").hidden = !signup;
  $("#auth-submit").textContent = signup ? "Créer mon compte" : "Se connecter";
  $("#auth-switch").textContent = signup ? "J'ai déjà un compte" : "Créer un compte";
  $("#auth-forgot").hidden = signup;
  $("#auth-password").autocomplete = signup ? "new-password" : "current-password";
  $("#auth-error").textContent = "";
}

$("#auth-switch").addEventListener("click", () => {
  authMode = authMode === "login" ? "signup" : "login";
  renderAuthMode();
});

$("#auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#auth-email").value.trim();
  const password = $("#auth-password").value;
  const name = $("#auth-name").value.trim();
  const btn = $("#auth-submit");
  $("#auth-error").textContent = "";
  if (authMode === "signup" && !name) {
    $("#auth-error").textContent = "Indique ton prénom ou un pseudo.";
    return;
  }
  btn.disabled = true;
  try {
    if (authMode === "signup") {
      pendingName = name;
      await cloud.signupEmail(name, email, password);
    } else {
      await cloud.loginEmail(email, password);
    }
  } catch (err) {
    $("#auth-error").textContent = authError(err);
  } finally {
    btn.disabled = false;
  }
});

$("#auth-google").addEventListener("click", async () => {
  $("#auth-error").textContent = "";
  try {
    await cloud.loginGoogle();
  } catch (err) {
    $("#auth-error").textContent = authError(err);
  }
});

$("#auth-forgot").addEventListener("click", async () => {
  const email = $("#auth-email").value.trim();
  if (!email) {
    $("#auth-error").textContent = "Tape ton e-mail au-dessus, puis appuie de nouveau ici.";
    return;
  }
  try {
    await cloud.resetPassword(email);
    toast("E-mail envoyé pour choisir un nouveau mot de passe.");
  } catch (err) {
    $("#auth-error").textContent = authError(err);
  }
});

// ---------- Démarrage ----------

const params = new URLSearchParams(location.search);
const sharedUid = params.get("biblio");

cloud.watchUser(async (u) => {
  user = u;
  if (unsubProfile) { unsubProfile(); unsubProfile = null; }

  if (u) {
    await ensureProfile();
    unsubProfile = cloud.watchProfile(u.uid, (p) => {
      if (p) profile = p;
      renderMenu();
      renderViewerBar();
    });
    await importLocalItems();
  } else {
    profile = null;
  }

  if (sharedUid && (!u || sharedUid !== u.uid) && !viewing) {
    openFriend(sharedUid);
  } else if (u) {
    openMine();
  } else {
    showScreen("auth");
    renderAuthMode();
  }
});

async function ensureProfile() {
  try {
    const p = await cloud.getProfile(user.uid);
    if (p) {
      profile = p;
      return;
    }
    profile = { name: pendingName || user.displayName || (user.email || "").split("@")[0], shared: false, friends: [] };
    await cloud.saveProfile(user.uid, profile);
  } catch (e) {
    profile = profile || { name: user.displayName || "", shared: false, friends: [] };
  }
}

// Reprend la liste enregistrée sur le téléphone avant la création des comptes.
async function importLocalItems() {
  let local = [];
  try {
    local = JSON.parse(localStorage.getItem(LOCAL_KEY) || "[]");
  } catch (e) { /* rien */ }
  if (!Array.isArray(local) || !local.length) return;
  try {
    await cloud.saveMany(user.uid, local.filter((i) => i && i.id && i.title));
    localStorage.setItem(LOCAL_KEY + "-sauvegarde", JSON.stringify(local));
    localStorage.removeItem(LOCAL_KEY);
    toast(`${local.length} élément${local.length > 1 ? "s" : ""} repris de ce téléphone ✓`);
  } catch (e) { /* on réessaiera au prochain lancement */ }
}

function listenTo(uid, onFail) {
  if (unsubItems) unsubItems();
  items = [];
  render();
  unsubItems = cloud.watchItems(uid, (list) => {
    items = list;
    render();
  }, onFail);
}

function openMine() {
  viewing = null;
  history.replaceState(null, "", APP_URL);
  showScreen("app");
  listenTo(user.uid, () => toast("Impossible de charger ta bibliothèque. Vérifie ta connexion."));
  renderViewerBar();
  renderMenu();
}

async function openFriend(uid) {
  showScreen("loading");
  let p = null;
  try {
    p = await cloud.getProfile(uid);
  } catch (e) { /* non partagée ou introuvable */ }
  if (!p || !p.shared) {
    viewing = null;
    if (user) {
      toast("Cette bibliothèque n'est pas (ou plus) partagée.");
      openMine();
    } else {
      showScreen("auth");
      renderAuthMode();
      $("#auth-error").textContent = "Cette bibliothèque n'est pas (ou plus) partagée.";
    }
    return;
  }
  viewing = { uid, name: p.name || "un ami" };
  history.replaceState(null, "", `${APP_URL}?biblio=${encodeURIComponent(uid)}`);
  filterType = "tout";
  filterStatus = "tout";
  showScreen("app");
  listenTo(uid, () => toast("Impossible de charger cette bibliothèque."));
  renderViewerBar();
  renderMenu();
}

// ---------- Barre « bibliothèque d'un ami » ----------

function renderViewerBar() {
  const bar = $("#viewer-bar");
  const isViewing = !!viewing;
  bar.hidden = !isViewing;
  $("#btn-add").hidden = isViewing;
  $("#app-title").textContent = isViewing ? `Biblio de ${viewing.name}` : "Ma Biblio";
  if (!isViewing) return;

  bar.replaceChildren();
  const friends = (profile && profile.friends) || [];
  const already = friends.some((f) => f.uid === viewing.uid);
  bar.append(el("span", {}, `👀 Tu regardes la bibliothèque de ${viewing.name}`));
  const actions = el("div", { class: "viewer-actions" });
  if (user) {
    if (!already) actions.append(el("button", { class: "btn small", onclick: addFriend }, "⭐ Ajouter à mes amis"));
    actions.append(el("button", { class: "btn small ghost", onclick: openMine }, "← Ma biblio"));
  } else {
    actions.append(el("button", { class: "btn small", onclick: () => { showScreen("auth"); renderAuthMode(); } }, "Créer ma bibliothèque"));
  }
  bar.append(actions);
}

async function addFriend() {
  if (!user || !viewing) return;
  const friends = ((profile && profile.friends) || []).filter((f) => f.uid !== viewing.uid);
  friends.push({ uid: viewing.uid, name: viewing.name });
  try {
    await cloud.saveProfile(user.uid, { friends });
    profile = { ...profile, friends };
    toast(`${viewing.name} ajouté à tes amis ⭐`);
    renderViewerBar();
    renderMenu();
  } catch (e) {
    toast("Impossible d'ajouter cet ami pour l'instant.");
  }
}

// ---------- Liste ----------

function renderFilters() {
  const typeBar = $("#type-filter");
  typeBar.replaceChildren();
  const counts = { tout: items.length };
  for (const k of Object.keys(TYPES)) counts[k] = items.filter((i) => i.type === k).length;

  const typeChip = (key, label) =>
    el("button", {
      class: "chip" + (filterType === key ? " on" : ""),
      onclick: () => { filterType = key; render(); },
    }, label, el("span", { class: "n" }, counts[key]));

  typeBar.append(typeChip("tout", "Tout"));
  for (const [k, t] of Object.entries(TYPES)) typeBar.append(typeChip(k, `${t.emoji} ${t.plural}`));

  const statusBar = $("#status-filter");
  statusBar.replaceChildren();
  const statusChip = (key, label) =>
    el("button", {
      class: "chip" + (filterStatus === key ? " on" : ""),
      onclick: () => { filterStatus = key; render(); },
    }, label);
  statusBar.append(statusChip("tout", "Tous les statuts"));
  const one = filterType === "tout" ? null : filterType;
  const labels = {
    termine: one ? statusLabel("termine", one) : "Lu / Vu",
    en_cours: "En cours",
    a_faire: one ? statusLabel("a_faire", one) : "À lire / À voir",
    attente_suite: "En attente d'une suite",
    abandonne: "Abandonné",
  };
  for (const s of STATUSES) statusBar.append(statusChip(s, labels[s]));
}

function visibleItems() {
  const q = normalize(query);
  return items
    .filter((i) => filterType === "tout" || i.type === filterType)
    .filter((i) => filterStatus === "tout" || i.status === filterStatus)
    .filter((i) => !q || normalize(`${i.title} ${i.creator} ${i.notes}`).includes(q))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function render() {
  renderFilters();
  const list = $("#list");
  list.replaceChildren();
  const shown = visibleItems();

  $("#empty").hidden = items.length > 0;
  $("#empty-text").textContent = viewing
    ? `La bibliothèque de ${viewing.name} est encore vide.`
    : "Ta bibliothèque est vide.";
  $("#empty-hint").hidden = !!viewing;

  const done = shown.filter((i) => i.status === "termine").length;
  $("#summary").textContent = items.length
    ? `${shown.length} élément${shown.length > 1 ? "s" : ""} · ${done} terminé${done > 1 ? "s" : ""}`
    : "";
  if (items.length && !shown.length) {
    list.append(el("li", { class: "summary" }, "Aucun résultat pour ce filtre."));
  }

  for (const it of shown) {
    const t = TYPES[it.type] || TYPES.livre;
    const thumb = el("div", { class: "thumb" });
    if (it.cover) {
      const img = el("img", { src: it.cover, alt: "", loading: "lazy" });
      img.onerror = () => thumb.replaceChildren(t.emoji);
      thumb.append(img);
    } else {
      thumb.append(t.emoji);
    }
    const sub = [t.label, it.creator, it.year].filter(Boolean).join(" · ");
    list.append(
      el("li", { class: "item", onclick: () => openForm(it.id) },
        thumb,
        el("div", { class: "item-body" },
          el("div", { class: "item-title" }, it.title),
          el("div", { class: "item-sub" }, sub),
          el("div", { class: "item-meta" },
            el("span", { class: `badge s-${it.status}` }, statusLabel(it.status, it.type)),
            it.progress ? el("span", { class: "progress" }, it.progress) : null,
            it.rating ? el("span", { class: "mini-stars" }, stars(it.rating)) : null,
          ),
        ),
      ),
    );
  }
}

// ---------- Fiche (ajout / modification / consultation) ----------

const dlg = $("#dlg-item");

function emptyDraft() {
  return {
    id: null,
    type: filterType !== "tout" ? filterType : "livre",
    title: "", creator: "", year: "", status: "termine", progress: "",
    rating: 0, date: "", notes: "", cover: "",
  };
}

function openForm(id = null) {
  editingId = id;
  readOnly = !!viewing;
  const existing = id ? items.find((i) => i.id === id) : null;
  draft = existing ? { ...emptyDraft(), ...existing } : emptyDraft();

  $("#form-title").textContent = readOnly ? (TYPES[draft.type] || TYPES.livre).label : existing ? "Modifier" : "Ajouter";
  $("#btn-save").hidden = readOnly;
  $("#btn-cancel").textContent = readOnly ? "Fermer" : "Annuler";
  $("#btn-delete").hidden = !existing || readOnly;
  deleteArmed = false;
  $("#btn-delete").textContent = "Supprimer de ma bibliothèque";
  $("#lookup-results").hidden = true;
  $("#ocr-status").hidden = true;
  $("#type-seg").hidden = readOnly;
  $(".cover-actions").hidden = readOnly;
  $("#btn-lookup").hidden = readOnly;
  for (const f of dlg.querySelectorAll("input, select, textarea")) f.disabled = readOnly && f.type !== "file";

  $("#f-title").value = draft.title;
  $("#f-creator").value = draft.creator;
  $("#f-year").value = draft.year;
  $("#f-progress").value = draft.progress;
  $("#f-date").value = draft.date;
  $("#f-notes").value = draft.notes;

  renderTypeSeg();
  renderStatusSelect();
  renderStars();
  renderCover();

  dlg.showModal();
  dlg.querySelector(".sheet-body").scrollTop = 0;
}

function renderTypeSeg() {
  const seg = $("#type-seg");
  seg.replaceChildren();
  for (const [k, t] of Object.entries(TYPES)) {
    seg.append(
      el("button", {
        type: "button", role: "radio", "aria-checked": String(draft.type === k),
        class: draft.type === k ? "on" : "",
        onclick: () => { draft.type = k; renderTypeSeg(); renderStatusSelect(); },
      }, el("span", { class: "e" }, t.emoji), t.label),
    );
  }
  const t = TYPES[draft.type];
  $("#lbl-creator").textContent = t.creator;
  $("#f-progress").placeholder = t.progress || "Ex. Vu 2 fois";
}

function renderStatusSelect() {
  const sel = $("#f-status");
  sel.replaceChildren();
  for (const s of STATUSES) {
    sel.append(el("option", { value: s, selected: draft.status === s }, statusLabel(s, draft.type)));
  }
}

function renderStars() {
  const box = $("#f-stars");
  box.replaceChildren();
  for (let n = 1; n <= 5; n++) {
    box.append(
      el("button", {
        type: "button", "aria-label": `${n} sur 5`,
        class: n <= draft.rating ? "on" : "",
        disabled: readOnly,
        onclick: () => { draft.rating = draft.rating === n ? 0 : n; renderStars(); },
      }, "★"),
    );
  }
}

function renderCover() {
  const box = $("#cover-preview");
  box.replaceChildren();
  if (draft.cover) {
    const img = el("img", { src: draft.cover, alt: "Couverture" });
    img.onerror = () => box.replaceChildren(el("span", {}, "Image introuvable"));
    box.append(img);
  } else {
    box.append(el("span", {}, "Pas d'image"));
  }
  $("#btn-remove-cover").hidden = !draft.cover || readOnly;
}

function readForm() {
  draft.title = $("#f-title").value.trim();
  draft.creator = $("#f-creator").value.trim();
  draft.year = $("#f-year").value.trim();
  draft.status = $("#f-status").value;
  draft.progress = $("#f-progress").value.trim();
  draft.date = $("#f-date").value;
  draft.notes = $("#f-notes").value.trim();
}

$("#form-item").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (readOnly || !user) return;
  readForm();
  if (!draft.title) {
    toast("Il manque le titre.");
    $("#f-title").focus();
    return;
  }
  const now = Date.now();
  const existing = editingId ? items.find((i) => i.id === editingId) : null;
  const item = {
    ...draft,
    id: editingId || newId(),
    createdAt: (existing && existing.createdAt) || now,
    updatedAt: now,
  };
  dlg.close();
  try {
    // Avec le cache local, l'enregistrement est immédiat même sans réseau.
    cloud.saveItem(user.uid, item).catch(() => toast("Enregistrement impossible. Réessaie."));
    toast(editingId ? "Modifié ✓" : "Ajouté à ta bibliothèque ✓");
  } catch (err) {
    toast("Enregistrement impossible. Réessaie.");
  }
});

$("#btn-cancel").addEventListener("click", () => dlg.close());

let deleteArmed = false;
$("#btn-delete").addEventListener("click", (e) => {
  if (!editingId || !user) return;
  if (!deleteArmed) {
    deleteArmed = true;
    e.currentTarget.textContent = "Appuie encore pour confirmer la suppression";
    return;
  }
  cloud.removeItem(user.uid, editingId).catch(() => toast("Suppression impossible."));
  dlg.close();
  toast("Supprimé");
});

$("#btn-remove-cover").addEventListener("click", () => {
  draft.cover = "";
  renderCover();
});

// ---------- Photo ----------

function compressImage(file, maxSide = 480, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("image")); };
    img.src = url;
  });
}

async function handlePhoto(file) {
  if (!file) return;
  try {
    draft.cover = await compressImage(file);
    renderCover();
  } catch (e) {
    toast("Impossible de lire cette image.");
    return;
  }
  readForm();
  if (!draft.title) readTitleFromPhoto(file);
}

for (const id of ["#photo-input", "#gallery-input"]) {
  $(id).addEventListener("change", (e) => {
    handlePhoto(e.target.files[0]);
    e.target.value = "";
  });
}

let tesseractLoading = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (!tesseractLoading) {
    tesseractLoading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
      s.onload = () => resolve(window.Tesseract);
      s.onerror = () => { tesseractLoading = null; reject(new Error("ocr")); };
      document.head.append(s);
    });
  }
  return tesseractLoading;
}

async function readTitleFromPhoto(file) {
  const status = $("#ocr-status");
  status.hidden = false;
  status.textContent = "🔤 Lecture du titre sur la photo…";
  try {
    const Tesseract = await loadTesseract();
    const big = await compressImage(file, 1400, 0.9);
    const { data } = await Tesseract.recognize(big, "fra+eng");
    const title = pickTitle(data);
    if (!dlg.open) return;
    if (title && !$("#f-title").value.trim()) {
      $("#f-title").value = title;
      status.textContent = "✓ Titre lu sur la photo. Corrige-le si besoin, puis appuie sur 🔎 Chercher.";
    } else if (!title) {
      status.textContent = "Je n'ai pas réussi à lire le titre. Tape-le, la photo reste en couverture.";
    } else {
      status.hidden = true;
    }
  } catch (e) {
    status.textContent = "Lecture du titre indisponible. Tape-le, la photo reste en couverture.";
  }
}

function pickTitle(data) {
  const lines = (data && data.lines) || [];
  let best = null;
  for (const line of lines) {
    const text = (line.text || "").replace(/[^\p{L}\p{N}'’:!?&\- ]/gu, " ").replace(/\s+/g, " ").trim();
    if (text.length < 2 || line.confidence < 55) continue;
    const letters = (text.match(/\p{L}/gu) || []).length;
    if (letters < 2) continue;
    const h = line.bbox ? line.bbox.y1 - line.bbox.y0 : 0;
    if (!best || h > best.h) best = { text, h };
  }
  if (!best) return "";
  const t = best.text.toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// ---------- Recherche en ligne ----------

async function getJSON(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const LOOKUPS = {
  async livre(q) {
    const d = await getJSON(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=8&fields=title,author_name,first_publish_year,cover_i`);
    return (d.docs || []).map((b) => ({
      title: b.title,
      creator: (b.author_name || [])[0] || "",
      year: b.first_publish_year ? String(b.first_publish_year) : "",
      cover: b.cover_i ? `https://covers.openlibrary.org/b/id/${b.cover_i}-M.jpg` : "",
    }));
  },
  manga: (q) => anilist(q, "MANGA"),
  anime: (q) => anilist(q, "ANIME"),
  async serie(q) {
    const d = await getJSON(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`);
    return (d || []).slice(0, 8).map(({ show }) => ({
      title: show.name,
      creator: (show.network && show.network.name) || (show.webChannel && show.webChannel.name) || "",
      year: show.premiered ? show.premiered.slice(0, 4) : "",
      cover: (show.image && show.image.medium) || "",
    }));
  },
  // Films : Wikipédia en français (on garde les pages dont la description commence par « film »).
  async film(q) {
    const url = "https://fr.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=15" +
      `&gsrsearch=${encodeURIComponent(q + " film")}` +
      "&prop=pageimages|description&piprop=thumbnail&pithumbsize=400&format=json&origin=*";
    const d = await getJSON(url);
    const pages = Object.values((d.query && d.query.pages) || {}).sort((a, b) => a.index - b.index);
    return pages
      .filter((p) => /^(film|téléfilm|long[- ]métrage)/i.test(p.description || ""))
      .slice(0, 8)
      .map((p) => {
        const desc = p.description || "";
        const year = (desc.match(/\b(19|20)\d{2}\b/) || [""])[0];
        const director = (desc.match(/(?:réalisé par|film d'animation de|film de) (.+?)(?:,| sorti| en \d|$)/i) || [, ""])[1].trim();
        return {
          title: p.title.replace(/\s*\((?:film|film, \d{4}|\d{4})\)$/i, ""),
          creator: director,
          year,
          cover: (p.thumbnail && p.thumbnail.source) || "",
          extra: desc,
        };
      });
  },
};

// Mangas et animés : AniList (gratuit, sans clé).
async function anilist(q, type) {
  const gql = `query($s:String,$t:MediaType){Page(perPage:8){media(search:$s,type:$t,isAdult:false,sort:SEARCH_MATCH){
    title{romaji english} startDate{year} episodes volumes coverImage{large}
    studios(isMain:true){nodes{name}} staff(perPage:1,sort:RELEVANCE){nodes{name{full}}}}}}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: gql, variables: { s: q, t: type } }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(res.status);
    const d = await res.json();
    return ((d.data && d.data.Page && d.data.Page.media) || []).map((m) => {
      const studio = ((m.studios && m.studios.nodes) || [])[0];
      const author = ((m.staff && m.staff.nodes) || [])[0];
      const count = type === "ANIME"
        ? (m.episodes ? `${m.episodes} épisodes` : "")
        : (m.volumes ? `${m.volumes} tomes` : "");
      return {
        title: m.title.english || m.title.romaji,
        creator: type === "ANIME" ? (studio ? studio.name : "") : (author ? author.name.full : ""),
        year: m.startDate && m.startDate.year ? String(m.startDate.year) : "",
        cover: (m.coverImage && m.coverImage.large) || "",
        extra: [m.title.english && m.title.romaji !== m.title.english ? m.title.romaji : "", count].filter(Boolean).join(" · "),
      };
    });
  } finally {
    clearTimeout(timer);
  }
}

$("#btn-lookup").addEventListener("click", async () => {
  readForm();
  const q = draft.title;
  const box = $("#lookup-results");
  if (!q) {
    toast("Tape d'abord un titre.");
    $("#f-title").focus();
    return;
  }
  box.hidden = false;
  box.replaceChildren(el("p", {}, "Recherche…"));
  const btn = $("#btn-lookup");
  btn.disabled = true;
  try {
    const results = (await LOOKUPS[draft.type](q)).filter((r) => r.title);
    box.replaceChildren();
    if (!results.length) {
      box.append(el("p", {}, "Rien trouvé. Vérifie le titre ou remplis la fiche à la main."));
      return;
    }
    box.append(el("p", {}, "Touche le bon résultat pour remplir la fiche :"));
    for (const r of results) {
      const pic = r.cover ? el("img", { src: r.cover, alt: "", loading: "lazy" }) : el("div", { class: "noimg" });
      box.append(
        el("button", { type: "button", class: "result", onclick: () => applyResult(r) },
          pic,
          el("div", {},
            el("div", { class: "r-t" }, r.title),
            el("div", { class: "r-s" }, [r.creator, r.year, r.extra].filter(Boolean).join(" · ")),
          ),
        ),
      );
    }
  } catch (e) {
    box.replaceChildren(el("p", {}, "La recherche en ligne ne répond pas. Remplis la fiche à la main."));
  } finally {
    btn.disabled = false;
  }
});

function applyResult(r) {
  readForm();
  draft.title = r.title;
  if (r.creator) draft.creator = r.creator;
  if (r.year) draft.year = r.year;
  if (r.cover && !(draft.cover && draft.cover.startsWith("data:"))) draft.cover = r.cover;
  $("#f-title").value = draft.title;
  $("#f-creator").value = draft.creator;
  $("#f-year").value = draft.year;
  renderCover();
  $("#lookup-results").hidden = true;
  $("#ocr-status").hidden = true;
  toast("Fiche remplie ✓");
}

// ---------- Menu (compte, partage, amis, sauvegarde) ----------

const dlgMenu = $("#dlg-menu");
$("#btn-menu").addEventListener("click", () => { renderMenu(); dlgMenu.showModal(); });
$("#btn-menu-close").addEventListener("click", () => dlgMenu.close());

function shareLink() {
  return `${APP_URL}?biblio=${encodeURIComponent(user.uid)}`;
}

function renderMenu() {
  $("#menu-account").hidden = !user;
  $("#menu-guest").hidden = !!user;
  if (!user) return;
  $("#menu-name").textContent = myName();
  $("#menu-email").textContent = user.email || "";

  const shared = !!(profile && profile.shared);
  $("#share-toggle").checked = shared;
  $("#share-on").hidden = !shared;
  $("#share-link").textContent = shareLink();

  const box = $("#friends-list");
  box.replaceChildren();
  const friends = (profile && profile.friends) || [];
  if (!friends.length) {
    box.append(el("p", { class: "muted small" }, "Ouvre le lien qu'un ami t'envoie, puis appuie sur « Ajouter à mes amis » : il apparaîtra ici."));
  }
  for (const f of friends) {
    box.append(
      el("div", { class: "friend" },
        el("button", { class: "friend-open", onclick: () => { dlgMenu.close(); openFriend(f.uid); } }, `👤 ${f.name}`),
        el("button", { class: "link danger-link", "aria-label": `Retirer ${f.name}`, onclick: () => removeFriend(f.uid) }, "Retirer"),
      ),
    );
  }
}

async function removeFriend(uid) {
  const friends = ((profile && profile.friends) || []).filter((f) => f.uid !== uid);
  try {
    await cloud.saveProfile(user.uid, { friends });
    profile = { ...profile, friends };
    renderMenu();
    renderViewerBar();
  } catch (e) {
    toast("Impossible pour l'instant.");
  }
}

$("#share-toggle").addEventListener("change", async (e) => {
  const shared = e.target.checked;
  try {
    await cloud.saveProfile(user.uid, { shared, name: myName() });
    profile = { ...profile, shared };
    renderMenu();
    toast(shared ? "Ta bibliothèque est partagée 🔗" : "Partage désactivé : le lien ne marche plus.");
  } catch (err) {
    e.target.checked = !shared;
    toast("Impossible de changer le partage pour l'instant.");
  }
});

$("#btn-share").addEventListener("click", async () => {
  const url = shareLink();
  const text = `Viens voir ce que j'ai lu et vu sur Ma Biblio 📚🎬`;
  if (navigator.share) {
    try {
      await navigator.share({ title: "Ma Biblio", text, url });
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast("Lien copié ✓");
  } catch (e) {
    toast("Copie impossible : sélectionne le lien à la main.");
  }
});

$("#btn-rename").addEventListener("click", async () => {
  const field = $("#rename-input");
  const box = $("#rename-box");
  if (box.hidden) {
    field.value = myName();
    box.hidden = false;
    $("#btn-rename").textContent = "Valider";
    field.focus();
    return;
  }
  const name = field.value.trim();
  if (!name) return;
  try {
    await cloud.saveProfile(user.uid, { name });
    profile = { ...profile, name };
    box.hidden = true;
    $("#btn-rename").textContent = "Changer mon nom";
    renderMenu();
    toast("Nom mis à jour ✓");
  } catch (e) {
    toast("Impossible pour l'instant.");
  }
});

$("#btn-logout").addEventListener("click", async () => {
  dlgMenu.close();
  if (unsubItems) { unsubItems(); unsubItems = null; }
  viewing = null;
  items = [];
  await cloud.logout();
});

$("#btn-guest-login").addEventListener("click", () => {
  dlgMenu.close();
  showScreen("auth");
  renderAuthMode();
});

// Sauvegarde : export / import d'un fichier
$("#btn-export").addEventListener("click", async () => {
  const json = JSON.stringify({ app: "ma-biblio", version: 2, exportedAt: new Date().toISOString(), items }, null, 2);
  const name = `ma-biblio-${new Date().toLocaleDateString("fr-CA")}.json`;
  const file = new File([json], name, { type: "application/json" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: "Ma Biblio" });
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  const a = el("a", { href: URL.createObjectURL(file), download: name });
  document.body.append(a);
  a.click();
  a.remove();
});

$("#import-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || !user) return;
  try {
    const data = JSON.parse(await file.text());
    const incoming = Array.isArray(data) ? data : data.items;
    if (!Array.isArray(incoming)) throw new Error("format");
    const known = new Set(items.map((i) => i.id));
    const toAdd = incoming
      .filter((it) => it && it.title && !(it.id && known.has(it.id)))
      .map((it) => ({ ...emptyDraft(), ...it, id: it.id || newId() }));
    await cloud.saveMany(user.uid, toAdd);
    dlgMenu.close();
    toast(`${toAdd.length} élément${toAdd.length > 1 ? "s" : ""} importé${toAdd.length > 1 ? "s" : ""}`);
  } catch (err) {
    toast("Ce fichier n'est pas une sauvegarde Ma Biblio.");
  }
});

// ---------- Divers ----------

$("#btn-add").addEventListener("click", () => openForm());
$("#search").addEventListener("input", (e) => { query = e.target.value; render(); });
