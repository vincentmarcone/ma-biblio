// Ma Biblio — bibliothèque personnelle (livres, mangas, films, séries, animés)
// Chaque personne a son compte ; sa bibliothèque est enregistrée en ligne (Firebase)
// et peut être partagée en lecture seule avec ses amis via un lien.

import * as cloud from "./cloud.js?v=9";

// ---------- Réglages ----------

const TYPES = {
  livre: { label: "Livre", plural: "Livres", emoji: "📖", creator: "Auteur", progress: "Ex. Page 120", done: "Lu", todo: "À lire" },
  manga: { label: "Manga", plural: "Mangas", emoji: "📚", creator: "Auteur", progress: "Ex. Tome 12", done: "Lu", todo: "À lire" },
  film: { label: "Film", plural: "Films", emoji: "🎬", creator: "Réalisateur", progress: "", done: "Vu", todo: "À voir" },
  serie: { label: "Série", plural: "Séries", emoji: "📺", creator: "Créateur", progress: "Ex. S2 E5", done: "Vu", todo: "À voir" },
  anime: { label: "Animé", plural: "Animés", emoji: "🍥", creator: "Studio", progress: "Ex. S1 E8", done: "Vu", todo: "À voir" },
  jeu: { label: "Jeu vidéo", plural: "Jeux vidéo", emoji: "🎮", creator: "Studio", progress: "Ex. Chapitre 5, 60 %", done: "Joué", todo: "À jouer" },
};

const STATUSES = ["termine", "en_cours", "a_faire", "suite_dispo", "attente_suite", "abandonne"];

function statusLabel(status, type) {
  const t = TYPES[type] || TYPES.livre;
  switch (status) {
    case "termine": return t.done;
    case "en_cours": return "En cours";
    case "a_faire": return t.todo;
    case "suite_dispo": return "🆕 Suite dispo";
    case "attente_suite": return "En attente d'une suite";
    case "abandonne": return "Abandonné";
    default: return status;
  }
}

const LOCAL_KEY = "ma-biblio-v1"; // ancienne version (avant les comptes)
const APP_URL = location.origin + location.pathname;

// Tris de la liste (définis ici, avant tout affichage : la liste peut s'afficher dès le démarrage).
const parNom = (a, b) => (a.title || "").localeCompare(b.title || "", "fr", { sensitivity: "base", numeric: true });
const TRIS = {
  recent: (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
  // Meilleures notes d'abord ; sans note à la fin ; à égalité, par nom.
  note: (a, b) => (b.rating || 0) - (a.rating || 0) || parNom(a, b),
  nom: parNom,
};

// ---------- État ----------

let user = null; // compte connecté
let profile = null; // { name, shared, friends: [{uid, name}] }
let items = []; // bibliothèque affichée (la mienne ou celle d'un ami)
let viewing = null; // { uid, name } quand on regarde la bibliothèque d'un ami
let filterType = "tout";
let filterStatus = "tout";
// Tri choisi (gardé sur le téléphone) : récents, note ou nom.
let sortBy = (() => { try { return localStorage.getItem("ma-biblio-tri") || "recent"; } catch (e) { return "recent"; } })();
let query = "";
let editingId = null;
let readOnly = false;
let draft = null;
let unsubItems = null;
let unsubProfile = null;
let myItems = []; // ma bibliothèque, pour comparer quand je regarde celle d'un ami
let commonOnly = false;
let inbox = [];
let unsubInbox = null;
let unsubReactions = null;
let pendingOpenId = null;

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
  // Remis au premier plan à chaque message, sinon il est caché derrière les fenêtres ouvertes.
  if (t.showPopover) {
    t.setAttribute("popover", "manual");
    if (t.matches(":popover-open")) t.hidePopover();
    t.showPopover();
  }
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

// Images autorisées : photos prises dans l'appli et couvertures des sites de recherche.
const SAFE_IMG = /^(data:image\/(jpeg|png|webp);base64,|https:\/\/(covers\.openlibrary\.org|books\.google\.com|books\.googleusercontent\.com|s4\.anilist\.co|static\.tvmaze\.com|upload\.wikimedia\.org)\/)/;
function safeImg(url) {
  return typeof url === "string" && SAFE_IMG.test(url) ? url : "";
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

// Mémorise qu'on était connecté pour afficher la bibliothèque tout de suite au prochain lancement.
const SESSION_KEY = "ma-biblio-connecte";
function rememberSession(on) {
  try { on ? localStorage.setItem(SESSION_KEY, "1") : localStorage.removeItem(SESSION_KEY); } catch (e) { /* stockage indisponible */ }
}
function wasConnected() {
  try { return localStorage.getItem(SESSION_KEY) === "1"; } catch (e) { return false; }
}

const params = new URLSearchParams(location.search);
if (wasConnected() && !params.get("biblio")) {
  showScreen("app");
  renderViewerBar();
  render();
}
const sharedUid = params.get("biblio");

cloud.watchUser(async (u) => {
  user = u;
  rememberSession(!!u);
  if (unsubProfile) { unsubProfile(); unsubProfile = null; }

  if (u) {
    await ensureProfile();
    if (unsubInbox) unsubInbox();
    unsubInbox = cloud.watchInbox(u.uid, (list) => { inbox = list; renderFeedBadge(); });
    unsubProfile = cloud.watchProfile(u.uid, (p) => {
      if (p) profile = { ...p, friends: (profile && profile.friends) || [] };
      renderMenu();
      renderViewerBar();
    });
    await importLocalItems();
    setTimeout(checkImportLink, 600);
    setTimeout(() => { synchroAmis(); preparerNotifs(); }, 1500);
    apiSociale(`statsprivees?biblio=${encodeURIComponent(u.uid)}`, null, "GET").then((r) => {
      if (r) try { localStorage.setItem(`ma-biblio-stats-privees-${u.uid}`, r.prive ? "1" : "0"); renderMenu(); } catch (e) {}
    });
  } else {
    profile = null;
    if (unsubInbox) { unsubInbox(); unsubInbox = null; }
    inbox = [];
    renderFeedBadge();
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
      let friends = [];
      try {
        friends = p.friends ? await cloud.moveLegacyFriends(user.uid, p.friends) : await cloud.getFriends(user.uid);
      } catch (e) { /* liste d'amis indisponible pour l'instant */ }
      const { friends: _old, ...rest } = p;
      profile = { ...rest, friends };
      return;
    }
    profile = { name: pendingName || user.displayName || (user.email || "").split("@")[0], shared: false, friends: [] };
    await cloud.saveProfile(user.uid, { name: profile.name, shared: false });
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
    if (uid === (user && user.uid)) {
      myItems = list;
      planifierSorties();
    }
    render();
    if (pendingOpenId && items.some((i) => i.id === pendingOpenId)) {
      const id = pendingOpenId;
      pendingOpenId = null;
      openForm(id);
    }
  }, onFail);
}

function openMine() {
  viewing = null;
  history.replaceState(null, "", APP_URL);
  majBoutonStats();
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
  viewing = { uid, name: p.name || "un ami", statsPrivees: true };
  apiSociale(`statsprivees?biblio=${encodeURIComponent(uid)}`, null, "GET").then((r) => {
    if (viewing && viewing.uid === uid) { viewing.statsPrivees = !r || r.prive !== false; majBoutonStats(); }
  });
  if (!user || user.uid !== uid) compterVisite(uid);
  commonOnly = false;
  if (user && !myItems.length) {
    try { myItems = await cloud.getItems(user.uid); } catch (e) { myItems = []; }
  }
  history.replaceState(null, "", `${APP_URL}?biblio=${encodeURIComponent(uid)}`);
  filterType = "tout";
  filterStatus = "tout";
  showScreen("app");
  listenTo(uid, () => toast("Impossible de charger cette bibliothèque."));
  majBoutonStats();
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
    const n = items.filter((i) => myIndex().has(itemKey(i))).length;
    actions.append(el("button", {
      class: "chip common" + (commonOnly ? " on" : ""),
      onclick: () => { commonOnly = !commonOnly; render(); renderViewerBar(); },
    }, `🤝 En commun (${n})`));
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
    await cloud.saveFriends(user.uid, friends);
    profile = { ...profile, friends };
    synchroAmis();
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
    suite_dispo: "🆕 Suite dispo",
    attente_suite: "En attente d'une suite",
    abandonne: "Abandonné",
  };
  for (const s of STATUSES) statusBar.append(statusChip(s, labels[s]));

  const sortBar = $("#sort-bar");
  sortBar.replaceChildren(el("span", { class: "sort-label" }, "Trier :"));
  const sorts = { recent: "🕒 Récents", note: "★ Note", nom: "🔤 Nom (A→Z)" };
  for (const [k, label] of Object.entries(sorts)) {
    sortBar.append(el("button", {
      class: "chip" + (sortBy === k ? " on" : ""),
      onclick: () => {
        sortBy = k;
        try { localStorage.setItem("ma-biblio-tri", k); } catch (e) {}
        render();
      },
    }, label));
  }
}



function visibleItems() {
  const q = normalize(query);
  const mine = viewing && commonOnly ? myIndex() : null;
  return items
    .filter((i) => !mine || mine.has(itemKey(i)))
    .filter((i) => filterType === "tout" || i.type === filterType)
    .filter((i) => filterStatus === "tout" || i.status === filterStatus)
    .filter((i) => !q || normalize(`${i.title} ${i.creator} ${i.notes}`).includes(q))
    .sort(TRIS[sortBy] || TRIS.recent);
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
  $("#empty-hint").hidden = !!viewing || !user;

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
    if (safeImg(it.cover)) {
      const img = el("img", { src: safeImg(it.cover), alt: "", loading: "lazy" });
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
          !viewing && it.status === "suite_dispo" && sortieNote(it.id) ? el("div", { class: "item-new" }, sortieNote(it.id)) : null,
          el("div", { class: "item-meta" },
            el("span", { class: `badge s-${it.status}` }, statusLabel(it.status, it.type)),
            it.progress ? el("span", { class: "progress" }, it.progress) : null,
            it.rating ? el("span", { class: "mini-stars" }, stars(it.rating)) : null,
            mineLabel(it),
          ),
        ),
      ),
    );
  }
  if (viewing) renderViewerBar();
}

// ---------- Comparer avec ma bibliothèque ----------

function itemKey(i) {
  return `${i.type}|${normalize(i.title).replace(/[^a-z0-9]/g, "")}`;
}

function myIndex() {
  const m = new Map();
  for (const i of myItems) m.set(itemKey(i), i);
  return m;
}

// « Toi : ★★★★ » sur les fiches d'un ami que j'ai aussi.
function mineLabel(it) {
  if (!viewing || !user) return null;
  const mine = myIndex().get(itemKey(it));
  if (!mine) return null;
  return el("span", { class: "mine" }, `Toi : ${mine.rating ? stars(mine.rating) : statusLabel(mine.status, mine.type)}`);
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
  if (existing && !readOnly && existing.status === "suite_dispo" && sortieNote(existing.id)) setStatus(sortieNote(existing.id));
  $("#type-seg").hidden = readOnly;
  $(".cover-actions").hidden = readOnly;
  $("#btn-lookup").hidden = readOnly;
  for (const f of dlg.querySelectorAll("input, select, textarea")) {
    if (f.closest("#reactions")) continue; // on peut réagir même en lecture seule
    f.disabled = readOnly && f.type !== "file";
  }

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
  renderCopyButton(existing);
  openReactions(existing);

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
  // Le code-barres sert aux livres et aux mangas (numéro ISBN).
  $("#barcode-btn").hidden = !(draft.type === "livre" || draft.type === "manga");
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
  if (safeImg(draft.cover)) {
    const img = el("img", { src: safeImg(draft.cover), alt: "Couverture" });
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
    cover: safeImg(draft.cover),
    id: editingId || newId(),
    createdAt: (existing && existing.createdAt) || now,
    updatedAt: now,
  };
  dlg.close();
  if (item.status !== "suite_dispo") setSortieNote(item.id, "");
  try {
    // Avec le cache local, l'enregistrement est immédiat même sans réseau.
    cloud.saveItem(user.uid, item).catch(() => toast("Enregistrement impossible. Réessaie."));
    toast(editingId ? "Modifié ✓" : "Ajouté à ta bibliothèque ✓");
    if (!existing || existing.status !== item.status) annoncer(`${activityVerb(item)} « ${item.title} »`);
  } catch (err) {
    toast("Enregistrement impossible. Réessaie.");
  }
});

$("#btn-cancel").addEventListener("click", () => dlg.close());
dlg.addEventListener("close", () => {
  if (unsubReactions) { unsubReactions(); unsubReactions = null; }
});

// ---------- « Je l'ajoute aussi » ----------

function renderCopyButton(existing) {
  const btn = $("#btn-copy");
  btn.hidden = !(viewing && user && existing);
  if (btn.hidden) return;
  const have = myIndex().has(itemKey(existing));
  btn.disabled = have;
  btn.textContent = have ? "✓ Déjà dans ta bibliothèque" : `➕ Je l'ajoute aussi (${statusLabel("a_faire", existing.type)})`;
}

$("#btn-copy").addEventListener("click", async () => {
  const src = items.find((i) => i.id === editingId);
  if (!src || !user) return;
  const now = Date.now();
  const copy = {
    id: newId(), type: src.type, title: src.title, creator: src.creator || "", year: src.year || "",
    status: "a_faire", progress: "", rating: 0, date: "", notes: "", cover: safeImg(src.cover),
    createdAt: now, updatedAt: now,
  };
  try {
    await cloud.saveItem(user.uid, copy);
    myItems = [...myItems, copy];
    renderCopyButton(src);
    render();
    toast(`Ajouté à ta liste « ${statusLabel("a_faire", src.type)} » ✓`);
    annoncer(`${activityVerb(copy)} « ${copy.title} »`);
  } catch (e) {
    toast("Ajout impossible pour l'instant.");
  }
});

// ---------- Réactions ----------

const EMOJIS = ["👍", "❤️", "😂", "🔥", "😮", "😢"];
let myReaction = { emoji: "", comment: "" };

function openReactions(existing) {
  if (unsubReactions) { unsubReactions(); unsubReactions = null; }
  const box = $("#reactions");
  box.hidden = !existing || !user;
  if (box.hidden) return;
  const ownerUid = viewing ? viewing.uid : user.uid;
  const canReact = !!viewing;
  $("#reaction-form").hidden = !canReact;
  $("#reaction-list").replaceChildren(el("p", { class: "muted small" }, "…"));
  myReaction = { emoji: "", comment: "" };
  $("#reaction-comment").value = "";
  renderEmojiRow();
  unsubReactions = cloud.watchReactions(ownerUid, existing.id, (list) => {
    list.sort((a, b) => (b.at || 0) - (a.at || 0));
    const mine = list.find((r) => r.from === user.uid);
    if (mine && canReact && !myReaction.touched) {
      myReaction = { emoji: mine.emoji || "", comment: mine.comment || "" };
      $("#reaction-comment").value = myReaction.comment;
      renderEmojiRow();
    }
    const lb = $("#reaction-list");
    lb.replaceChildren();
    if (!list.length) {
      lb.append(el("p", { class: "muted small" }, canReact ? `Sois le premier à réagir !` : "Pas encore de réaction de tes amis."));
      return;
    }
    for (const r of list) {
      const canDelete = r.from === user.uid || !viewing;
      lb.append(el("div", { class: "reaction" },
        el("span", { class: "emo" }, r.emoji || "💬"),
        el("div", {},
          el("span", { class: "who" }, r.from === user.uid ? "Toi" : (r.name || "Un ami")),
          r.comment ? el("div", { class: "txt" }, r.comment) : null,
          el("span", { class: "muted small" }, timeAgo(r.at)),
        ),
        canDelete ? el("button", {
          type: "button", class: "del", "aria-label": "Retirer cette réaction",
          onclick: () => cloud.removeReaction(ownerUid, existing.id, r.from).catch(() => toast("Impossible de retirer.")),
        }, "✕") : null,
      ));
    }
  });
}

function renderEmojiRow() {
  const row = $("#emoji-row");
  row.replaceChildren();
  for (const e of EMOJIS) {
    row.append(el("button", {
      type: "button", class: myReaction.emoji === e ? "on" : "", "aria-label": `Réagir ${e}`,
      onclick: () => { myReaction.emoji = myReaction.emoji === e ? "" : e; myReaction.touched = true; renderEmojiRow(); },
    }, e));
  }
}

$("#btn-react").addEventListener("click", async () => {
  const it = items.find((i) => i.id === editingId);
  if (!it || !viewing || !user) return;
  const comment = $("#reaction-comment").value.trim().slice(0, 300);
  if (!myReaction.emoji && !comment) {
    toast("Choisis un emoji ou écris un petit mot.");
    return;
  }
  const btn = $("#btn-react");
  btn.disabled = true;
  try {
    await cloud.react(viewing.uid, it, { uid: user.uid, name: myName() }, { emoji: myReaction.emoji, comment });
    myReaction.touched = false;
    toast(`Envoyé à ${viewing.name} ✓`);
  } catch (e) {
    toast("Envoi impossible pour l'instant.");
  } finally {
    btn.disabled = false;
  }
});

// ---------- Fil des amis ----------

function timeAgo(ts) {
  if (!ts) return "";
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  if (s < 86400 * 7) return `il y a ${Math.floor(s / 86400)} j`;
  return new Date(ts).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}

function activityVerb(it) {
  if (it.type === "jeu") {
    switch (it.status) {
      case "termine": return "a joué à";
      case "en_cours": return "joue à";
      case "a_faire": return "veut jouer à";
      case "attente_suite": return "attend la suite de";
      case "suite_dispo": return "a une suite à jouer :";
      case "abandonne": return "a abandonné";
      default: return "a ajouté";
    }
  }
  const reads = it.type === "livre" || it.type === "manga";
  switch (it.status) {
    case "termine": return reads ? "a lu" : "a vu";
    case "en_cours": return reads ? "lit" : "regarde";
    case "a_faire": return reads ? "veut lire" : "veut voir";
    case "attente_suite": return "attend la suite de";
    case "suite_dispo": return "a une suite à voir :";
    case "abandonne": return "a abandonné";
    default: return "a ajouté";
  }
}

function feedThumb(it) {
  const t = TYPES[it.type] || TYPES.livre;
  const th = el("div", { class: "thumb" });
  if (safeImg(it.cover)) {
    const img = el("img", { src: safeImg(it.cover), alt: "", loading: "lazy" });
    img.onerror = () => th.replaceChildren(t.emoji);
    th.append(img);
  } else th.append(t.emoji);
  return th;
}

function lastSeenKey() { return `ma-biblio-vu-${user ? user.uid : ""}`; }
function lastSeen() { try { return Number(localStorage.getItem(lastSeenKey())) || 0; } catch (e) { return 0; } }

function renderFeedBadge() {
  const badge = $("#feed-badge");
  const n = user ? inbox.filter((m) => (m.at || 0) > lastSeen() && m.from !== user.uid).length : 0;
  badge.hidden = n === 0;
  badge.textContent = n > 9 ? "9+" : String(n);
  $("#btn-feed").hidden = !user;
}

const dlgFeed = $("#dlg-feed");
$("#btn-feed-close").addEventListener("click", () => dlgFeed.close());
$("#btn-feed").addEventListener("click", () => {
  if (!user) return;
  renderInbox();
  dlgFeed.showModal();
  try { localStorage.setItem(lastSeenKey(), String(Date.now())); } catch (e) { /* rien */ }
  renderFeedBadge();
  loadFeed();
});

function renderInbox() {
  const box = $("#inbox-list");
  box.replaceChildren();
  const list = inbox.filter((m) => m.from !== user.uid);
  if (!list.length) {
    box.append(el("p", { class: "muted small" }, "Quand un ami réagit à un de tes livres ou films, ça s'affiche ici."));
    return;
  }
  const seen = lastSeen();
  for (const m of list.slice(0, 20)) {
    const mine = myItems.find((i) => i.id === m.itemId);
    box.append(el("button", {
      type: "button", class: "feed-item",
      onclick: () => { dlgFeed.close(); if (viewing) { pendingOpenId = m.itemId; openMine(); } else if (mine) openForm(m.itemId); },
    },
      mine ? feedThumb(mine) : el("div", { class: "thumb" }, m.emoji || "💬"),
      el("div", { class: "feed-text" },
        el("strong", {}, m.fromName || "Un ami"), ` a réagi ${m.emoji || ""} à `, el("strong", {}, m.itemTitle || "un élément"),
        m.comment ? el("span", { class: "quote" }, `« ${m.comment} »`) : null,
        el("span", { class: "when" }, `${(m.at || 0) > seen ? "🆕 " : ""}${timeAgo(m.at)}`),
      ),
    ));
  }
}

async function loadFeed() {
  const box = $("#feed-list");
  const friends = (profile && profile.friends) || [];
  if (!friends.length) {
    box.replaceChildren(el("p", { class: "muted small" }, "Ajoute des amis (ouvre le lien de partage d'un ami puis « Ajouter à mes amis ») pour voir ce qu'ils lisent et regardent."));
    return;
  }
  box.replaceChildren(el("p", { class: "muted small" }, "Chargement…"));
  const all = [];
  await Promise.all(friends.map(async (f) => {
    try {
      const list = await cloud.getRecentItems(f.uid, 8);
      for (const it of list) all.push({ f, it });
    } catch (e) { /* bibliothèque plus partagée */ }
  }));
  all.sort((a, b) => (b.it.updatedAt || 0) - (a.it.updatedAt || 0));
  box.replaceChildren();
  if (!all.length) {
    box.append(el("p", { class: "muted small" }, "Rien de neuf pour l'instant chez tes amis."));
    return;
  }
  for (const { f, it } of all.slice(0, 40)) {
    box.append(el("button", {
      type: "button", class: "feed-item",
      onclick: () => { dlgFeed.close(); pendingOpenId = it.id; openFriend(f.uid); },
    },
      feedThumb(it),
      el("div", { class: "feed-text" },
        el("strong", {}, f.name), ` ${activityVerb(it)} `, el("strong", {}, it.title),
        it.status === "en_cours" && it.progress ? ` (${it.progress})` : "",
        it.rating ? el("span", { class: "mini-stars" }, ` ${stars(it.rating)}`) : null,
        el("span", { class: "when" }, timeAgo(it.updatedAt)),
      ),
    ));
  }
}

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

// Photo de la couverture : elle sert d'image, puis on lit le texte écrit dessus
// et on lance la recherche en ligne pour proposer les bons résultats.
async function handlePhoto(file, { identify = true } = {}) {
  if (!file) return;
  try {
    draft.cover = await compressImage(file);
    renderCover();
  } catch (e) {
    toast("Impossible de lire cette image.");
    return;
  }
  readForm();
  if (identify && !draft.title) identifyFromCover(file);
}

$("#photo-input").addEventListener("change", (e) => {
  handlePhoto(e.target.files[0]);
  e.target.value = "";
});
$("#gallery-input").addEventListener("change", (e) => {
  handlePhoto(e.target.files[0]);
  e.target.value = "";
});
$("#barcode-input").addEventListener("change", (e) => {
  scanBarcode(e.target.files[0]);
  e.target.value = "";
});

function setStatus(text) {
  const status = $("#ocr-status");
  status.hidden = !text;
  status.textContent = text || "";
}

function loadScript(src, globalName) {
  if (window[globalName]) return Promise.resolve(window[globalName]);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => (window[globalName] ? resolve(window[globalName]) : reject(new Error(globalName)));
    s.onerror = () => reject(new Error(globalName));
    document.head.append(s);
  });
}

// Image agrandie, en niveaux de gris et contrastée : l'OCR lit beaucoup mieux.
function prepareForOcr(file, maxSide = 1600) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      const ctx = c.getContext("2d");
      ctx.filter = "grayscale(1) contrast(1.6)";
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/png"));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("image")); };
    img.src = url;
  });
}

// Garde les lignes écrites le plus gros (titre, auteur), dans l'ordre de taille.
function ocrCandidates(data) {
  const lines = [];
  for (const line of (data && data.lines) || []) {
    const text = (line.text || "").replace(/[^\p{L}\p{N}'’:!?&\- ]/gu, " ").replace(/\s+/g, " ").trim();
    const letters = (text.match(/\p{L}/gu) || []).length;
    if (letters < 3 || line.confidence < 45) continue;
    const h = line.bbox ? line.bbox.y1 - line.bbox.y0 : 0;
    lines.push({ text, h });
  }
  lines.sort((a, b) => b.h - a.h);
  return lines.slice(0, 3).map((l) => l.text);
}

// L'IA de Cloudflare lit la couverture (fonction functions/api/couverture.js).
// Renvoie { type, titre, auteur, tome, annee } ou null si elle n'est pas disponible.
async function lireAvecIA(file) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const image = await compressImage(file, 1024, 0.8);
    const res = await fetch("/api/couverture", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image }),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) return { erreur: (data && data.erreur) || "reseau" };
    return data;
  } catch (e) {
    return { erreur: "reseau" };
  } finally {
    clearTimeout(timer);
  }
}

// Remplit la fiche avec ce que l'IA a lu, puis cherche en ligne pour proposer la bonne fiche.
async function remplirDepuisIA(lu) {
  readForm();
  if (lu.type && TYPES[lu.type] && lu.type !== draft.type) {
    draft.type = lu.type;
    renderTypeSeg();
    renderStatusSelect();
  }
  draft.title = lu.titre;
  if (lu.auteur && !draft.creator) draft.creator = lu.auteur;
  if (lu.annee && !draft.year) draft.year = lu.annee;
  if (lu.tome && !draft.progress && (draft.type === "manga" || draft.type === "livre")) draft.progress = `Tome ${lu.tome}`;
  $("#f-title").value = draft.title;
  $("#f-creator").value = draft.creator;
  $("#f-year").value = draft.year;
  $("#f-progress").value = draft.progress;
  setStatus(`🤖 J'ai lu « ${lu.titre}${lu.auteur ? " — " + lu.auteur : ""} ». Je cherche la fiche…`);
  const found = await runLookup(lu.titre, "D'après la photo, c'est sûrement l'un de ceux-là : touche le bon (ou garde ce que j'ai lu).");
  if (!dlg.open) return;
  setStatus(found ? "" : `🤖 J'ai lu « ${lu.titre} ». Rien trouvé en ligne : vérifie la fiche puis enregistre.`);
}

async function identifyFromCover(file) {
  setStatus("🤖 L'IA lit la couverture…");
  const lu = await lireAvecIA(file);
  if (!dlg.open) return;
  if (lu && lu.titre) {
    await remplirDepuisIA(lu);
    return;
  }
  // L'IA n'a rien trouvé ou n'est pas disponible (quota du jour atteint) : lecture simple sur le téléphone.
  const pourquoi = lu && lu.erreur === "quota" ? "L'IA a atteint sa limite gratuite du jour. " : "";
  setStatus(`${pourquoi}🔤 Je lis la couverture…`);
  let candidates = [];
  try {
    const Tesseract = await loadScript("https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js", "Tesseract");
    const { data } = await Tesseract.recognize(await prepareForOcr(file), "fra+eng");
    candidates = ocrCandidates(data);
  } catch (e) { /* lecture impossible */ }
  if (!dlg.open) return;
  if (!candidates.length) {
    setStatus("Je n'ai pas réussi à lire la couverture. Tape le titre puis 🔎 Chercher. Pour un livre ou un manga, le code-barres marche mieux.");
    return;
  }
  // On cherche d'abord avec les deux plus grosses lignes, puis avec la plus grosse seule.
  const tries = [...new Set([candidates.slice(0, 2).join(" "), candidates[0], candidates[1]].filter(Boolean))];
  for (const q of tries) {
    const found = await runLookup(q, "D'après la photo, c'est peut-être l'un de ceux-là : touche le bon.");
    if (!dlg.open) return;
    if (found) {
      setStatus("");
      return;
    }
  }
  setStatus(`J'ai lu « ${candidates[0]} » mais je ne trouve rien en ligne. Corrige le titre puis 🔎 Chercher.`);
  if (!$("#f-title").value.trim()) $("#f-title").value = candidates[0];
}

// ---------- Code-barres (ISBN) ----------

async function scanBarcode(file) {
  if (!file) return;
  setStatus("🔢 Je lis le code-barres…");
  let code = "";
  try {
    const ZX = await loadScript("https://cdn.jsdelivr.net/npm/zxing-wasm@2.2.4/dist/iife/reader/index.js", "ZXingWASM");
    const results = await ZX.readBarcodes(file, { formats: ["EAN-13", "EAN-8", "UPC-A", "UPC-E"], tryHarder: true, maxNumberOfSymbols: 1 });
    code = (results[0] && results[0].text) || "";
  } catch (e) { /* lecture impossible */ }
  if (!dlg.open) return;
  if (!code) {
    if (!$("#f-title").value.trim()) {
      // Pas de code-barres lisible : l'IA essaie de lire le titre sur la même photo.
      await identifyFromCover(file);
      if ($("#f-title").value.trim()) return;
    }
    setStatus("Code-barres illisible. Prends-le bien à plat, de près, avec de la lumière, puis réessaie.");
    return;
  }
  setStatus(`🔎 Code ${code} trouvé, je cherche le livre…`);
  let book = null;
  try {
    book = await lookupIsbn(code);
  } catch (e) { /* pas de réseau */ }
  if (!dlg.open) return;
  if (!book) {
    setStatus(`Code ${code} lu, mais ce livre est introuvable en ligne. Remplis la fiche à la main.`);
    return;
  }
  readForm();
  draft.title = book.title;
  draft.creator = book.creator || draft.creator;
  draft.year = book.year || draft.year;
  if (book.volume && !draft.progress) draft.progress = `Tome ${book.volume}`;
  if (book.cover) draft.cover = book.cover;
  $("#f-title").value = draft.title;
  $("#f-creator").value = draft.creator;
  $("#f-year").value = draft.year;
  $("#f-progress").value = draft.progress;
  renderCover();
  setStatus("");
  $("#lookup-results").hidden = true;
  toast("Fiche remplie avec le code-barres ✓");
}

function httpsUrl(u) {
  return (u || "").replace(/^http:\/\//, "https://");
}

// Sépare « One Piece - Tome 108 » en titre « One Piece » et tome 108.
function splitVolume(title) {
  const m = title.match(/^(.*?)[\s,.:–-]*(?:tome|t\.?|vol\.?|volume|n°)\s*0*(\d{1,3})\b(.*)$/i);
  if (!m || !m[1].trim()) return { title: title.trim(), volume: "" };
  return { title: m[1].trim(), volume: m[2] };
}

// « Oda, Eiichirō (1975-....). Auteur du texte » -> « Eiichirō Oda »
function bnfName(raw) {
  const s = (raw || "").replace(/\(.*?\)/g, "").replace(/\..*$/, "").trim();
  const [last, first] = s.split(",").map((x) => x.trim());
  return first ? `${first} ${last}` : last || "";
}

// Bibliothèque nationale de France : la référence pour les livres et mangas parus en France.
async function lookupBnf(isbn) {
  const q = encodeURIComponent(`bib.isbn adj "${isbn}"`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(`https://catalogue.bnf.fr/api/SRU?version=1.2&operation=searchRetrieve&query=${q}&recordSchema=dublincore&maximumRecords=1`, { signal: ctrl.signal });
    if (!res.ok) return null;
    const xml = new DOMParser().parseFromString(await res.text(), "application/xml");
    const get = (tag) => { const e = xml.getElementsByTagNameNS("*", tag)[0]; return e ? e.textContent.trim() : ""; };
    let raw = get("title");
    if (!raw) return null;
    raw = raw.split(" / ")[0].split(" ; ")[0].replace(/\s*\(.*?\)\s*/g, " ").trim();
    // « One Piece. 56 » ou « Naruto. Tome 12 » -> série + tome
    let title = raw, volume = "";
    const m = raw.match(/^(.*?)\.\s*(?:tome\s*|t\.\s*|vol\.\s*)?0*(\d{1,3})(?:\b.*)?$/i);
    if (m && m[1]) { title = m[1].trim(); volume = m[2]; }
    else ({ title, volume } = splitVolume(raw));
    const creator = bnfName(get("creator"));
    // Retire le nom de l'auteur collé au titre (« Dune Frank Herbert »).
    if (creator) title = title.replace(new RegExp(`\\s+${creator.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "").trim();
    return { title: title.charAt(0).toUpperCase() + title.slice(1), volume, creator, year: (get("date").match(/\d{4}/) || [""])[0], cover: "" };
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function lookupOpenLibrary(isbn) {
  try {
    const d = await getJSON(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
    const b = d[`ISBN:${isbn}`];
    if (!b || !b.title) return null;
    const { title, volume } = splitVolume(b.title);
    return {
      title,
      volume,
      creator: ((b.authors || [])[0] || {}).name || "",
      year: ((b.publish_date || "").match(/\d{4}/) || [""])[0],
      cover: (b.cover && (b.cover.medium || b.cover.large)) || "",
    };
  } catch (e) {
    return null;
  }
}

async function lookupGoogleBooks(isbn) {
  try {
    const d = await getJSON(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
    const v = d.items && d.items[0] && d.items[0].volumeInfo;
    if (!v || !v.title) return null;
    const full = v.subtitle && /tome|vol|t\.\s*\d/i.test(v.subtitle) ? `${v.title} - ${v.subtitle}` : v.title;
    const { title, volume } = splitVolume(full);
    const img = v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail);
    return { title, volume, creator: (v.authors || [])[0] || "", year: (v.publishedDate || "").slice(0, 4), cover: img ? httpsUrl(img).replace("&edge=curl", "") : "" };
  } catch (e) {
    return null;
  }
}

// Couverture : Open Library par ISBN, sinon la série sur AniList (mangas), sinon par titre.
async function findCover(isbn, book) {
  const byIsbn = `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false`;
  const ok = await new Promise((res) => { const i = new Image(); i.onload = () => res(i.naturalWidth > 10); i.onerror = () => res(false); i.src = byIsbn; });
  if (ok) return byIsbn.replace("?default=false", "");
  try {
    const list = await LOOKUPS[draft.type === "manga" ? "manga" : "livre"](book.title);
    const hit = list.find((r) => r.cover);
    if (hit) return hit.cover;
  } catch (e) { /* pas de couverture */ }
  return "";
}

async function lookupIsbn(isbn) {
  const [bnf, ol, gb] = await Promise.all([lookupBnf(isbn), lookupOpenLibrary(isbn), lookupGoogleBooks(isbn)]);
  const book = bnf || gb || ol;
  if (!book) return null;
  book.cover = (gb && gb.cover) || (ol && ol.cover) || "";
  if (!book.cover) book.cover = await findCover(isbn, book);
  return book;
}

// ---------- Recherche en ligne ----------

// Images Wikipédia : même fichier, mais toujours servi par upload.wikimedia.org (seul domaine accepté).
function wikiImg(u) {
  return (u || "").replace(/^https:\/\/thumb\.wikimedia\.org\//, "https://upload.wikimedia.org/").replace(/\?.*$/, "");
}

// Affiches des films sur Wikipédia en anglais (titre anglais → image).
async function affichesAnglaises(titres) {
  const out = {};
  if (!titres.length) return out;
  try {
    const d = await getJSON("https://en.wikipedia.org/w/api.php?action=query&redirects=1&prop=pageimages&piprop=thumbnail" +
      `&pithumbsize=400&pilicense=any&format=json&origin=*&titles=${encodeURIComponent(titres.slice(0, 20).join("|"))}`);
    const q = d.query || {};
    const alias = {};
    for (const r of [...(q.normalized || []), ...(q.redirects || [])]) alias[r.to] = r.from;
    for (const p of Object.values(q.pages || {})) {
      if (!p.thumbnail) continue;
      let t = p.title;
      out[t] = wikiImg(p.thumbnail.source);
      while (alias[t]) { t = alias[t]; out[t] = wikiImg(p.thumbnail.source); }
    }
  } catch (e) { /* pas d'affiche : on garde l'image française */ }
  return out;
}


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
    const out = [];
    try {
      const d = await getJSON(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=8&printType=books`);
      for (const it of d.items || []) {
        const v = it.volumeInfo || {};
        if (!v.title) continue;
        const img = v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail);
        out.push({
          title: v.title,
          creator: (v.authors || [])[0] || "",
          year: (v.publishedDate || "").slice(0, 4),
          cover: img ? httpsUrl(img).replace("&edge=curl", "") : "",
        });
      }
    } catch (e) { /* Open Library prend le relais */ }
    if (out.length) return out;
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
  // Jeux vidéo : Wikipédia en anglais (pages décrites comme « video game »), avec la jaquette.
  async jeu(q) {
    const url = "https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=15" +
      `&gsrsearch=${encodeURIComponent(q + " video game")}` +
      "&prop=pageimages|description&piprop=thumbnail&pithumbsize=400&pilicense=any&format=json&origin=*";
    const d = await getJSON(url);
    return Object.values((d.query && d.query.pages) || {})
      .sort((a, b) => a.index - b.index)
      // « 2005 open world racing game » compte aussi ; on écarte les pages de franchise ou de série.
      .filter((p) => /\bgame\b/i.test(p.description || "") && !/franchise|series/i.test(p.description || ""))
      .slice(0, 8)
      .map((p) => ({
        title: p.title.replace(/\s*\((?:\d{4} )?(?:video )?game\)$/i, ""),
        creator: "",
        year: ((p.description || "").match(/\b(19|20)\d{2}\b/) || [""])[0],
        cover: wikiImg(p.thumbnail && p.thumbnail.source),
        extra: p.description || "",
      }));
  },
  async serie(q) {
    const d = await getJSON(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`);
    return (d || []).slice(0, 8).map(({ show }) => ({
      title: show.name,
      creator: (show.network && show.network.name) || (show.webChannel && show.webChannel.name) || "",
      year: show.premiered ? show.premiered.slice(0, 4) : "",
      cover: (show.image && show.image.medium) || "",
    }));
  },
  // Films : Wikipédia en français pour le titre (on garde les pages dont la description commence par « film »),
  // et l'affiche officielle prise sur Wikipédia en anglais (la version française n'a pas d'affiches).
  async film(q) {
    const url = "https://fr.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=15" +
      `&gsrsearch=${encodeURIComponent(q + " film")}` +
      "&prop=pageimages|description|langlinks&lllang=en&lllimit=50&piprop=thumbnail&pithumbsize=400&format=json&origin=*";
    const d = await getJSON(url);
    const pages = Object.values((d.query && d.query.pages) || {})
      .sort((a, b) => a.index - b.index)
      .filter((p) => /^(film|téléfilm|long[- ]métrage)/i.test(p.description || ""))
      .slice(0, 8);
    const affiches = await affichesAnglaises(pages.map((p) => p.langlinks && p.langlinks[0] && p.langlinks[0]["*"]).filter(Boolean));
    return pages.map((p) => {
      const desc = p.description || "";
      const year = (desc.match(/\b(19|20)\d{2}\b/) || [""])[0];
      const director = (desc.match(/(?:réalisé par|film d'animation de|film de) (.+?)(?:,| sorti| en \d|$)/i) || [, ""])[1].trim();
      const en = p.langlinks && p.langlinks[0] && p.langlinks[0]["*"];
      return {
        title: p.title.replace(/\s*\((?:film|film, \d{4}|\d{4})\)$/i, ""),
        creator: director,
        year,
        cover: (en && affiches[en]) || wikiImg(p.thumbnail && p.thumbnail.source),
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

// Lance la recherche et affiche les résultats ; renvoie true si quelque chose a été trouvé.
async function runLookup(q, intro = "Touche le bon résultat pour remplir la fiche :") {
  const box = $("#lookup-results");
  box.hidden = false;
  box.replaceChildren(el("p", {}, "Recherche…"));
  const btn = $("#btn-lookup");
  btn.disabled = true;
  try {
    const results = (await LOOKUPS[draft.type](q)).filter((r) => r.title);
    box.replaceChildren();
    if (!results.length) {
      box.append(el("p", {}, "Rien trouvé. Vérifie le titre ou remplis la fiche à la main."));
      return false;
    }
    box.append(el("p", {}, intro));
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
    return true;
  } catch (e) {
    box.replaceChildren(el("p", {}, "La recherche en ligne ne répond pas. Remplis la fiche à la main."));
    return false;
  } finally {
    btn.disabled = false;
  }
}

$("#btn-lookup").addEventListener("click", () => {
  readForm();
  if (!draft.title) {
    toast("Tape d'abord un titre.");
    $("#f-title").focus();
    return;
  }
  runLookup(draft.title);
});

function applyResult(r) {
  readForm();
  draft.title = r.title;
  if (r.creator) draft.creator = r.creator;
  if (r.year) draft.year = r.year;
  if (r.cover) draft.cover = r.cover; // la couverture officielle est plus nette que la photo
  $("#f-title").value = draft.title;
  $("#f-creator").value = draft.creator;
  $("#f-year").value = draft.year;
  renderCover();
  $("#lookup-results").hidden = true;
  $("#ocr-status").hidden = true;
  toast("Fiche remplie ✓");
}

// ---------- Nouvelles sorties (animés et séries en attente d'une suite) ----------
// Une fois par jour (à l'ouverture de l'appli), on regarde sur AniList (animés) et TVmaze (séries)
// si un nouvel épisode ou une nouvelle saison est sorti depuis qu'on a mis « En attente d'une suite ».
// Si oui, le statut passe à « 🆕 Suite dispo » et on note ce qui est sorti.

const SORTIES_KEY = "ma-biblio-sorties";
const SORTIES_DELAI = 12 * 3600 * 1000; // pas plus de deux vérifications par jour
let sortiesEnCours = false;
let sortiesTimer = null;

function sortiesNotes() {
  try { return JSON.parse(localStorage.getItem(SORTIES_KEY + "-notes") || "{}"); } catch (e) { return {}; }
}
function sortieNote(id) { return sortiesNotes()[id] || ""; }
function setSortieNote(id, text) {
  const notes = sortiesNotes();
  if (text) notes[id] = text; else delete notes[id];
  try { localStorage.setItem(SORTIES_KEY + "-notes", JSON.stringify(notes)); } catch (e) { /* rien */ }
}

function sortiesDerniere() {
  try { return Number(localStorage.getItem(`${SORTIES_KEY}-${user.uid}`)) || 0; } catch (e) { return 0; }
}

function planifierSorties() {
  if (!user || sortiesTimer || Date.now() - sortiesDerniere() < SORTIES_DELAI) return;
  sortiesTimer = setTimeout(async () => { sortiesTimer = null; await verifierSorties(false); completerImages(false); }, 4000);
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function dateFr(ms) {
  return new Date(ms).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
}

// « S2 E5 », « Saison 3 », « 2e saison »… → numéro de saison, sinon 0.
function saisonDe(progress) {
  const p = normalize(progress || "");
  const m = p.match(/\bs(?:aison)?\s*(\d+)/) || p.match(/\b(\d+)\s*(?:e|eme|er)?\s*saison/);
  return m ? Number(m[1]) : 0;
}

function dateAniList(d) {
  return d && d.year ? Date.UTC(d.year, (d.month || 12) - 1, d.day || 28) : 0;
}

async function aniListQuery(query, variables) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(res.status);
    return (await res.json()).data;
  } finally {
    clearTimeout(timer);
  }
}

const ANI_CHAMPS = `id format status episodes title{romaji english} startDate{year month day} endDate{year month day}
  nextAiringEpisode{episode airingAt} airingSchedule(notYetAired:false,perPage:50){nodes{episode airingAt}}
  relations{edges{relationType node{id type format}}}`;
const FORMATS_SAISON = ["TV", "TV_SHORT", "ONA"];

// Dernière sortie d'un animé : on suit les « suites » (saison 2, 3, films…) jusqu'à la plus récente sortie.
async function derniereSortieAnime(titre) {
  const d = await aniListQuery(`query($s:String){Media(search:$s,type:ANIME,isAdult:false){${ANI_CHAMPS}}}`, { s: titre });
  let media = d && d.Media;
  if (!media) return null;
  let saison = 1;
  let best = null;
  const vus = new Set();
  for (let pas = 0; media && pas < 8 && !vus.has(media.id); pas++) {
    vus.add(media.id);
    if (media.status === "RELEASING" || media.status === "FINISHED") {
      const diffuses = ((media.airingSchedule && media.airingSchedule.nodes) || []).filter((n) => n.airingAt * 1000 <= Date.now());
      let dernierEp = diffuses.sort((a, b) => b.airingAt - a.airingAt)[0];
      // Séries très longues (One Piece…) : la liste est coupée, on se fie au prochain épisode annoncé.
      const prochain = media.nextAiringEpisode;
      const estime = prochain && prochain.airingAt - 7 * 86400; // une semaine avant le prochain épisode
      if (prochain && prochain.episode > 1 && estime * 1000 <= Date.now() && (!dernierEp || dernierEp.episode < prochain.episode - 1)) {
        dernierEp = { episode: prochain.episode - 1, airingAt: estime };
      }
      const quand = dernierEp ? dernierEp.airingAt * 1000 : dateAniList(media.status === "FINISHED" ? media.endDate : media.startDate);
      const nom = media.title.english || media.title.romaji;
      const film = media.format === "MOVIE";
      best = {
        quand,
        saison: film ? (best ? best.saison : saison) : saison,
        texte: film
          ? `Film sorti : ${nom}`
          : dernierEp && media.status === "RELEASING"
            ? `Saison ${saison} : épisode ${dernierEp.episode} sorti le ${dateFr(quand)}`
            : `Saison ${saison} disponible (${media.episodes || "?"} épisodes) : ${nom}`,
      };
    }
    const suite = ((media.relations && media.relations.edges) || [])
      .find((e) => e.relationType === "SEQUEL" && e.node.type === "ANIME" && [...FORMATS_SAISON, "MOVIE"].includes(e.node.format));
    if (!suite) break;
    if (FORMATS_SAISON.includes(suite.node.format)) saison++;
    await pause(700);
    const n = await aniListQuery(`query($id:Int){Media(id:$id){${ANI_CHAMPS}}}`, { id: suite.node.id });
    media = n && n.Media;
  }
  return best;
}

// Dernier épisode sorti d'une série (TVmaze).
async function derniereSortieSerie(titre) {
  const show = await getJSON(`https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(titre)}&embed=previousepisode`);
  const ep = show && show._embedded && show._embedded.previousepisode;
  if (!ep || !ep.airstamp) return null;
  const quand = Date.parse(ep.airstamp);
  return { quand, saison: ep.season || 0, texte: `S${ep.season} E${ep.number} sorti le ${dateFr(quand)}` };
}

async function verifierSorties(manuel) {
  if (!user || viewing || sortiesEnCours) return;
  sortiesEnCours = true;
  try { localStorage.setItem(`${SORTIES_KEY}-${user.uid}`, String(Date.now())); } catch (e) { /* rien */ }
  const aSuivre = myItems.filter((i) => i.status === "attente_suite" && (i.type === "anime" || i.type === "serie")).slice(0, 30);
  if (manuel) toast(aSuivre.length ? `🔄 Je vérifie ${aSuivre.length} titre${aSuivre.length > 1 ? "s" : ""}…` : "Aucun animé ni série « En attente d'une suite ».");
  const trouves = [];
  for (const it of aSuivre) {
    try {
      const sortie = it.type === "anime" ? await derniereSortieAnime(it.title) : await derniereSortieSerie(it.title);
      // Nouveau si c'est sorti après la dernière modification de la fiche,
      // ou si c'est une saison plus loin que celle notée dans « Où j'en suis ».
      const depuis = it.updatedAt || it.createdAt || 0;
      const saisonVue = saisonDe(it.progress);
      if (sortie && (sortie.quand > depuis || (saisonVue && sortie.saison > saisonVue))) {
        setSortieNote(it.id, `🆕 ${sortie.texte}`);
        await cloud.saveItem(user.uid, { ...it, status: "suite_dispo", updatedAt: Date.now() });
        trouves.push(it.title);
      }
    } catch (e) { /* site indisponible : on réessaiera plus tard */ }
    await pause(800);
  }
  sortiesEnCours = false;
  if (trouves.length) toast(`🆕 Suite dispo : ${trouves.slice(0, 3).join(", ")}${trouves.length > 3 ? "…" : ""}`);
  else if (manuel && aSuivre.length) toast("Rien de nouveau pour l'instant.");
}

// ---------- Images manquantes ----------
// Pour chaque fiche sans image, on cherche en ligne (Wikipédia pour les films, TVmaze, AniList, Open Library…)
// et on prend l'image du résultat dont le titre correspond.

function titreProche(a, b) {
  const x = normalize(a).replace(/[^a-z0-9]/g, "");
  const y = normalize(b).replace(/[^a-z0-9]/g, "");
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

async function imageInternet(it) {
  const results = await LOOKUPS[it.type](it.title);
  const exact = (r) => itemKey({ type: it.type, title: r.title }) === itemKey(it);
  const memeAnnee = (r) => !it.year || !r.year || Math.abs(Number(r.year) - Number(it.year)) <= 1;
  const bon = results.find((r) => r.cover && exact(r) && memeAnnee(r))
    || results.find((r) => r.cover && exact(r))
    || results.find((r) => r.cover && titreProche(r.title, it.title) && (!it.year || !r.year || Math.abs(Number(r.year) - Number(it.year)) <= 1))
    || results.find((r) => r.cover && titreProche(r.title, it.title))
    // Titre écrit autrement (« 1re partie » / « partie 1 »…) : même année, parmi les résultats de la recherche.
    || (it.year ? results.find((r) => r.cover && r.year === it.year) : null);
  return bon ? bon.cover : "";
}

let imagesEnCours = false;
async function completerImages(manuel) {
  if (!user || viewing || imagesEnCours) return;
  const sansImage = myItems.filter((i) => !i.cover);
  if (!sansImage.length) {
    if (manuel) toast("Toutes tes fiches ont déjà une image ✓");
    return;
  }
  imagesEnCours = true;
  if (manuel) toast(`🖼️ Je cherche ${sansImage.length} image${sansImage.length > 1 ? "s" : ""}…`);
  let trouvees = 0;
  for (const it of sansImage) {
    try {
      const cover = safeImg(await imageInternet(it));
      if (cover) {
        await cloud.saveItem(user.uid, { ...it, cover });
        trouvees++;
      }
    } catch (e) { /* site indisponible : on réessaiera */ }
    await pause(400);
  }
  imagesEnCours = false;
  if (manuel || trouvees) toast(trouvees ? `🖼️ ${trouvees} image${trouvees > 1 ? "s" : ""} ajoutée${trouvees > 1 ? "s" : ""} ✓` : "Aucune image trouvée pour l'instant.");
}

// ---------- Menu (compte, partage, amis, sauvegarde) ----------

const dlgMenu = $("#dlg-menu");
$("#btn-menu").addEventListener("click", () => { renderMenu(); renderNotifs(); dlgMenu.showModal(); });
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
  $("#stats-private-toggle").checked = mesStatsPrivees();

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
    await cloud.saveFriends(user.uid, friends);
    profile = { ...profile, friends };
    synchroAmis();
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

$("#btn-share").addEventListener("click", envoyerMonLien);

function envoyerMonLien() {
  return envoyerLien(shareLink(), "Viens voir ce que j'ai lu et vu sur Ma Biblio 📚🎬");
}

// Invitation : lien simple vers l'appli, pour que l'ami crée sa propre bibliothèque (ne partage pas la mienne).
function inviterAmi() {
  return envoyerLien(APP_URL, "Crée ta propre bibliothèque sur Ma Biblio : livres, mangas, films, séries, animés et jeux vidéo 📚🎬🎮");
}
$("#btn-invite").addEventListener("click", inviterAmi);
$("#btn-feed-invite").addEventListener("click", inviterAmi);

// Ouvre le partage du téléphone, ou copie le lien si ce n'est pas possible.
async function envoyerLien(url, text) {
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
    toast(`Copie impossible. Voici le lien : ${url}`);
  }
}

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

let deleteAccountArmed = false;
$("#btn-delete-account").addEventListener("click", async (e) => {
  if (!user) return;
  const btn = e.currentTarget;
  if (!deleteAccountArmed) {
    deleteAccountArmed = true;
    btn.textContent = "Appuie encore : tout sera effacé définitivement";
    setTimeout(() => { deleteAccountArmed = false; btn.textContent = "Supprimer mon compte"; }, 6000);
    return;
  }
  btn.disabled = true;
  btn.textContent = "Suppression…";
  try {
    if (unsubItems) { unsubItems(); unsubItems = null; }
    if (unsubProfile) { unsubProfile(); unsubProfile = null; }
    await cloud.deleteAccount(user.uid);
    dlgMenu.close();
    items = [];
    toast("Compte et bibliothèque supprimés.");
  } catch (err) {
    if (err && err.code === "auth/requires-recent-login") {
      toast("Tes données sont effacées. Pour finir, reconnecte-toi puis supprime à nouveau ton compte.");
      await cloud.logout();
    } else {
      toast("Suppression impossible pour l'instant. Réessaie.");
    }
  } finally {
    btn.disabled = false;
    deleteAccountArmed = false;
    btn.textContent = "Supprimer mon compte";
  }
});

$("#btn-guest-login").addEventListener("click", () => {
  dlgMenu.close();
  showScreen("auth");
  renderAuthMode();
});

// Sauvegarde : export / import d'un fichier
$("#btn-images").addEventListener("click", () => {
  dlgMenu.close();
  completerImages(true);
});

$("#btn-sorties").addEventListener("click", () => {
  dlgMenu.close();
  verifierSorties(true);
});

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


// ---------- Ajout depuis un lien ----------
// Lien du type https://ma-biblio.pages.dev/#ajout=<données> : la liste est dans le lien
// (jamais envoyée au serveur) et rien n'est ajouté sans confirmation.

let pendingImport = [];
// Lu au démarrage : l'ouverture de la bibliothèque réécrit l'adresse.
let importHash = location.hash;

function decodeImport(raw) {
  const b64 = raw.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
  const json = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  const list = JSON.parse(json);
  if (!Array.isArray(list)) return [];
  const statuses = new Set(STATUSES);
  return list.slice(0, 200).map((x) => ({
    type: TYPES[x.t] ? x.t : "livre",
    title: String(x.ti || "").trim().slice(0, 300),
    creator: String(x.c || "").slice(0, 200),
    year: String(x.y || "").slice(0, 4),
    status: statuses.has(x.s) ? x.s : "termine",
    progress: String(x.p || "").slice(0, 100),
    rating: Math.max(0, Math.min(5, Number(x.r) || 0)),
    date: /^\d{4}-\d{2}-\d{2}$/.test(x.d || "") ? x.d : "",
    notes: String(x.n || "").slice(0, 5000),
    cover: safeImg(x.co || ""),
  })).filter((x) => x.title);
}

function checkImportLink() {
  if (location.hash.startsWith("#ajout=")) importHash = location.hash;
  const m = importHash.match(/^#ajout=([A-Za-z0-9_\-]+)/);
  if (!m || !user) return;
  importHash = "";
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  try {
    pendingImport = decodeImport(m[1]);
  } catch (e) {
    toast("Ce lien d'ajout est abîmé.");
    return;
  }
  if (!pendingImport.length) return;
  showImportPreview();
}

// Affiche la liste à ajouter (lien d'ajout ou liste collée) et attend la confirmation.
function showImportPreview() {
  if (viewing) openMine();
  const have = new Map(myItems.map((i) => [itemKey(i), i]));
  const seen = new Set();
  const box = $("#import-list");
  box.replaceChildren();
  let fresh = 0;
  for (const it of pendingImport) {
    const dup = have.has(itemKey(it)) || seen.has(itemKey(it));
    seen.add(itemKey(it));
    if (!dup) fresh++;
    it._dup = dup;
    box.append(el("div", { class: "feed-item" + (dup ? " dim" : "") },
      feedThumb(it),
      el("div", { class: "feed-text" },
        el("strong", {}, it.title),
        el("span", { class: "when" }, [TYPES[it.type].label, it.creator, it.year, statusLabel(it.status, it.type), it.rating ? stars(it.rating) : ""].filter(Boolean).join(" · ")),
        it.progress ? el("span", { class: "when" }, it.progress) : null,
        dup ? el("span", { class: "when" }, "Déjà dans ta bibliothèque, ignoré") : null,
      ),
    ));
  }
  $("#import-intro").textContent = fresh
    ? `${fresh} élément${fresh > 1 ? "s" : ""} à ajouter à ta bibliothèque :`
    : "Tout est déjà dans ta bibliothèque.";
  $("#btn-import-ok").hidden = !fresh;
  $("#btn-import-ok-bas").hidden = !fresh;
  $("#btn-import-ok-bas").textContent = `➕ Ajouter ${fresh > 1 ? `les ${fresh}` : ""}`.trim();
  $("#dlg-import").showModal();
}

// Vrai quand la liste vient de « Coller une liste » : Annuler y ramène pour corriger.
let importDepuisListe = false;
$("#btn-import-cancel").addEventListener("click", () => {
  pendingImport = [];
  $("#dlg-import").close();
  if (importDepuisListe) { importDepuisListe = false; dlgPaste.showModal(); }
});
$("#btn-import-ok").addEventListener("click", async () => {
  const btn = $("#btn-import-ok");
  btn.disabled = true;
  const now = Date.now();
  const toAdd = pendingImport.filter((i) => !i._dup).map((i, n) => {
    const { _dup, ...rest } = i;
    return { ...rest, id: newId(), createdAt: now - n, updatedAt: now - n };
  });
  try {
    await cloud.saveMany(user.uid, toAdd);
    $("#dlg-import").close();
    if (importDepuisListe) { importDepuisListe = false; $("#paste-text").value = ""; }
    annoncer(toAdd.length === 1 ? `${activityVerb(toAdd[0])} « ${toAdd[0].title} »` : `a ajouté ${toAdd.length} titres à sa bibliothèque`);
    toast(`${toAdd.length} élément${toAdd.length > 1 ? "s" : ""} ajouté${toAdd.length > 1 ? "s" : ""} ✓`);
    if (toAdd.some((i) => !i.cover)) setTimeout(() => completerImages(false), 2500);
    if (profile && !profile.shared) setTimeout(() => $("#dlg-share-ask").showModal(), 1200);
  } catch (e) {
    toast("Ajout impossible pour l'instant. Réessaie.");
  } finally {
    btn.disabled = false;
    pendingImport = [];
  }
});
$("#btn-import-ok-bas").addEventListener("click", () => $("#btn-import-ok").click());
window.addEventListener("hashchange", checkImportLink);


// ---------- Coller une liste ----------
// L'ami colle ses titres (un par ligne) depuis Notes, un message… Aucune autre appli nécessaire.
// Exemples compris : « Frieren – animé – vu », « One Piece – manga – tome 45 », « Inception ».
// Une ligne « Mangas : » ou « Films vus : » sert de titre de rubrique pour les lignes suivantes.

const MOTS_TYPES = {
  livre: "livre", livres: "livre", roman: "livre", romans: "livre", bd: "livre", bds: "livre", "bande dessinee": "livre", "bandes dessinees": "livre", comics: "livre",
  manga: "manga", mangas: "manga", manhwa: "manga", manhwas: "manga", webtoon: "manga", webtoons: "manga", scan: "manga", scans: "manga",
  film: "film", films: "film", movie: "film", movies: "film",
  serie: "serie", series: "serie", "serie tv": "serie", "series tv": "serie",
  anime: "anime", animes: "anime", "dessin anime": "anime", "dessins animes": "anime",
  jeu: "jeu", jeux: "jeu", "jeu video": "jeu", "jeux video": "jeu", game: "jeu", games: "jeu", "jeux videos": "jeu",
};
const MOTS_STATUTS = {
  lu: "termine", lue: "termine", lus: "termine", lues: "termine", vu: "termine", vue: "termine", vus: "termine", vues: "termine",
  fini: "termine", finie: "termine", finis: "termine", finies: "termine", termine: "termine", terminee: "termine", termines: "termine", terminees: "termine", ok: "termine",
  "en cours": "en_cours", commence: "en_cours", commencee: "en_cours", encours: "en_cours",
  "a lire": "a_faire", "a voir": "a_faire", "a regarder": "a_faire", envie: "a_faire", "pas commence": "a_faire", "a faire": "a_faire",
  "en attente": "attente_suite", attente: "attente_suite", "en attente d'une suite": "attente_suite", "en attente de la suite": "attente_suite", "attente suite": "attente_suite", "a jour": "attente_suite",
  abandonne: "abandonne", abandonnee: "abandonne", abandonnes: "abandonne", arrete: "abandonne", arretee: "abandonne", stop: "abandonne", lache: "abandonne",
};

function motCle(part) {
  return normalize(part).replace(/[:.!]+$/, "").replace(/\s+/g, " ").trim();
}

// Tome, épisode, saison, page… → on garde le texte tel quel.
function estProgression(part) {
  const n = motCle(part);
  return /^(tome|tomes|t|vol|volume|ep|eps|episode|episodes|chapitre|chap|ch|page|p|saison|s)\s*\.?\s*\d/.test(n)
    || /^s\s*\d+\s*e\s*\d+$/.test(n)
    || /^\d+\s*(tomes?|episodes?|eps?|saisons?|chapitres?|pages?)$/.test(n);
}

function noteSur5(part) {
  const t = part.trim();
  const m = t.match(/^([0-5])(?:[.,]\d)?\s*\/\s*5$/);
  if (m) return Number(m[1]);
  if (/^[★☆*]+$/.test(t) && t.includes("★")) return Math.min(5, (t.match(/★/g) || []).length);
  return 0;
}

function decouper(ligne) {
  // Séparateurs : tiret entouré d'espaces, point-virgule, barre, tabulation (copier-coller d'un tableau).
  let parts = ligne.split(/\s+[–—-]\s+|\s*[;|\t]\s*/);
  // Virgules seulement s'il n'y a pas d'autre séparateur.
  if (parts.length === 1 && ligne.includes(",")) parts = ligne.split(/\s*,\s*/);
  return parts.map((p) => p.trim()).filter(Boolean);
}

// « Mangas : », « Films vus », « À lire : » → rubrique pour les lignes suivantes (ou null).
function lireRubrique(ligne) {
  const n = motCle(ligne);
  if (!n || n.length > 40) return null;
  if (MOTS_TYPES[n]) return { type: MOTS_TYPES[n] };
  if (MOTS_STATUTS[n]) return { status: MOTS_STATUTS[n] };
  for (const [mt, type] of Object.entries(MOTS_TYPES)) {
    if (n.startsWith(mt + " ")) {
      const reste = n.slice(mt.length + 1);
      if (MOTS_STATUTS[reste]) return { type, status: MOTS_STATUTS[reste] };
    }
  }
  return null;
}

function analyserListe(texte, typeDefaut, statutDefaut) {
  const out = [];
  let rubrique = {};
  for (let brut of texte.split(/\r?\n/)) {
    // Puces et numéros en début de ligne : « - », « • », « 1. », « 2) », cases à cocher…
    const ligne = brut.replace(/^\s*(?:[-–—•*·▪►✓✔☐☑✅]+|\d{1,3}\s*[.)])\s*/, "").trim();
    if (!ligne) continue;
    if (/:\s*$/.test(ligne) || lireRubrique(ligne)) {
      const r = lireRubrique(ligne);
      if (r) { rubrique = r; continue; }
      if (/:\s*$/.test(ligne)) continue; // titre de rubrique inconnu : on l'ignore
    }
    const parts = decouper(ligne);
    let title = parts.shift();
    let type = "", status = "", progress = "", year = "", rating = 0, creator = "";
    const restes = [];
    for (const part of parts) {
      const n = motCle(part);
      if (!type && MOTS_TYPES[n]) type = MOTS_TYPES[n];
      else if (!status && MOTS_STATUTS[n]) status = MOTS_STATUTS[n];
      else if (!progress && estProgression(part)) progress = part.replace(/^./, (c) => c.toUpperCase());
      else if (!year && /^(19|20)\d\d$/.test(part)) year = part;
      else if (!rating && noteSur5(part)) rating = noteSur5(part);
      else restes.push(part);
    }
    // Rien de reconnu après des virgules : c'était sans doute une virgule du titre (« Love, Rosie »).
    if (restes.length && !type && !status && !progress && !year && !rating && !/\s[–—-]\s|[;|\t]/.test(ligne)) {
      title = [title, ...restes].join(", ");
    } else if (restes.length) {
      creator = restes.shift();
    }
    // Année collée au titre : « Inception (2010) ».
    const an = title.match(/^(.*\S)\s*\(((?:19|20)\d\d)\)$/);
    if (an) { title = an[1]; year = year || an[2]; }
    title = title.slice(0, 300).trim();
    if (!title) continue;
    const t = type || rubrique.type || typeDefaut;
    // Un tome ou un épisode sans statut précisé = en cours.
    const s = status || rubrique.status || (progress ? "en_cours" : statutDefaut);
    out.push({
      type: TYPES[t] ? t : "livre",
      title, creator: creator.slice(0, 200), year, status: STATUSES.includes(s) ? s : "termine",
      progress: progress.slice(0, 100), rating, date: "", notes: "", cover: "",
    });
    if (out.length >= 500) break;
  }
  return out;
}

const dlgPaste = $("#dlg-paste");

function remplirSelectsListe() {
  const type = $("#paste-type");
  const prevType = type.value || (filterType !== "tout" ? filterType : "livre");
  type.replaceChildren(...Object.entries(TYPES).map(([k, t]) => el("option", { value: k, selected: k === prevType }, `${t.emoji} ${t.label}`)));
  const st = $("#paste-status");
  const prevSt = st.value || "termine";
  const labels = { termine: "Lu / Vu", en_cours: "En cours", a_faire: "À lire / À voir", attente_suite: "En attente d'une suite", abandonne: "Abandonné" };
  st.replaceChildren(...Object.entries(labels).map(([k, l]) => el("option", { value: k, selected: k === prevSt }, l)));
}

function ouvrirCollerListe() {
  if (!user) return;
  if (dlgMenu.open) dlgMenu.close();
  remplirSelectsListe();
  dlgPaste.showModal();
}
$("#btn-paste-list").addEventListener("click", ouvrirCollerListe);
$("#btn-empty-paste").addEventListener("click", ouvrirCollerListe);
$("#btn-paste-cancel").addEventListener("click", () => dlgPaste.close());
$("#btn-paste-next").addEventListener("click", () => {
  const list = analyserListe($("#paste-text").value, $("#paste-type").value, $("#paste-status").value);
  if (!list.length) {
    toast("Colle au moins un titre (un par ligne).");
    $("#paste-text").focus();
    return;
  }
  pendingImport = list;
  importDepuisListe = true;
  dlgPaste.close();
  showImportPreview();
});
$("#btn-paste-next-bas").addEventListener("click", () => $("#btn-paste-next").click());

// ---------- Proposer le partage après un ajout groupé ----------

const dlgShareAsk = $("#dlg-share-ask");
$("#btn-share-ask-later").addEventListener("click", () => dlgShareAsk.close());
$("#btn-share-ask-no").addEventListener("click", () => dlgShareAsk.close());
$("#btn-share-ask-yes").addEventListener("click", () => {
  if (!user) return;
  // Pas d'attente du serveur ici : sur iPhone, la fenêtre de partage doit s'ouvrir tout de suite après le toucher.
  profile = { ...profile, shared: true };
  cloud.saveProfile(user.uid, { shared: true, name: myName() }).catch(() => {
    profile = { ...profile, shared: false };
    renderMenu();
    toast("Impossible d'activer le partage pour l'instant. Réessaie depuis le menu ☰.");
  });
  renderMenu();
  dlgShareAsk.close();
  envoyerMonLien();
});


// ---------- Statistiques ----------
// Calculées sur la bibliothèque affichée (la mienne, ou celle de l'ami que je regarde).

function plur(n, mot) { return `${n} ${mot}${n > 1 ? "s" : ""}`; }

function renderStats() {
  const body = $("#stats-body");
  const list = items;
  $("#stats-title").textContent = viewing ? `Stats de ${viewing.name}` : "Mes stats";
  const done = list.filter((i) => i.status === "termine").length;
  const notes = list.filter((i) => i.rating > 0);
  const moyenne = notes.length ? (notes.reduce((s, i) => s + i.rating, 0) / notes.length).toFixed(1).replace(".", ",") : "–";
  const annee = new Date().getFullYear();
  const cetteAnnee = list.filter((i) => i.status === "termine" && (
    (i.date && i.date.startsWith(String(annee))) || (!i.date && i.updatedAt && new Date(i.updatedAt).getFullYear() === annee)
  )).length;

  const blocs = [
    el("div", { class: "stats-total" },
      el("div", {}, el("strong", {}, list.length), el("span", {}, "au total")),
      el("div", {}, el("strong", {}, done), el("span", {}, "lus / vus")),
      el("div", {}, el("strong", {}, moyenne), el("span", {}, "note moyenne")),
    ),
  ];

  const maxType = Math.max(1, ...Object.keys(TYPES).map((k) => list.filter((i) => i.type === k).length));
  const parType = el("section", { class: "block" }, el("h3", {}, "Par catégorie"));
  for (const [k, t] of Object.entries(TYPES)) {
    const du = list.filter((i) => i.type === k);
    const fini = du.filter((i) => i.status === "termine").length;
    const enCours = du.filter((i) => i.status === "en_cours" || i.status === "suite_dispo").length;
    const aFaire = du.filter((i) => i.status === "a_faire").length;
    const attente = du.filter((i) => i.status === "attente_suite").length;
    const detail = [
      enCours ? `${enCours} en cours` : "",
      attente ? `${attente} en attente d'une suite` : "",
      aFaire ? `${aFaire} ${t.todo.toLowerCase()}` : "",
    ].filter(Boolean).join(" · ");
    parType.append(el("div", { class: "stat-row" },
      el("span", { class: "e" }, t.emoji),
      el("span", {}, { livre: "Livres lus", manga: "Mangas lus", film: "Films vus", serie: "Séries vues", anime: "Animés vus", jeu: "Jeux joués" }[k]),
      el("span", { class: "big" }, fini),
      el("div", { class: "stat-bar" }, el("i", { style: `width:${Math.round((du.length / maxType) * 100)}%` })),
      el("div", { class: "stat-detail" }, du.length ? `${plur(du.length, "titre")} en tout${detail ? " · " + detail : ""}` : "Rien pour l'instant"),
    ));
  }
  blocs.push(parType);

  const extras = el("section", { class: "block" }, el("h3", {}, "En bref"));
  const ligne = (txt) => extras.append(el("p", { class: "muted", style: "margin:0" }, txt));
  ligne(`📅 ${plur(cetteAnnee, "titre")} terminé${cetteAnnee > 1 ? "s" : ""} en ${annee}`);
  ligne(`⭐ ${plur(notes.length, "titre")} noté${notes.length > 1 ? "s" : ""}`);
  const top = [...notes].sort((a, b) => b.rating - a.rating || (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 3);
  if (top.length) ligne(`🏆 Meilleures notes : ${top.map((i) => `${i.title} (${i.rating}★)`).join(", ")}`);
  const abandon = list.filter((i) => i.status === "abandonne").length;
  if (abandon) ligne(`🚫 ${plur(abandon, "abandon")}`);
  blocs.push(extras);

  if (!viewing && user) {
    const vues = el("p", { class: "muted", style: "margin:0" }, "Chargement…");
    blocs.push(el("section", { class: "block" }, el("h3", {}, "👀 Visites de ta bibliothèque"), vues));
    if (!(profile && profile.shared)) {
      vues.textContent = "Ta bibliothèque n'est pas partagée : active le partage dans le menu ☰ pour que tes amis puissent la voir.";
    } else {
      apiSociale("vues", null, "GET").then((r) => {
        if (!r || typeof r.total !== "number") { vues.textContent = "Nombre de visites indisponible pour l'instant."; return; }
        vues.textContent = r.total
          ? `${plur(r.total, "personne")} ${r.total > 1 ? "ont" : "a"} regardé ta bibliothèque (${r.semaine} ces 7 derniers jours).`
          : "Personne n'a encore ouvert ton lien de partage. Envoie-le à tes amis depuis le menu ☰ !";
      });
    }
  }

  body.replaceChildren(...blocs);
}

$("#btn-stats").addEventListener("click", () => { renderStats(); $("#dlg-stats").showModal(); });
$("#btn-stats-close").addEventListener("click", () => $("#dlg-stats").close());


// ---------- Visites et notifications (fonctions Cloudflare : functions/api/s/) ----------

async function apiSociale(route, data, method = "POST") {
  try {
    const headers = { "Content-Type": "application/json" };
    const token = user ? await cloud.idToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`/api/s/${route}`, { method, headers, body: method === "POST" ? JSON.stringify(data || {}) : undefined });
    return res.ok ? await res.json() : null;
  } catch (e) {
    return null;
  }
}

// Identifiant du visiteur : son compte s'il est connecté, sinon un numéro tiré au hasard gardé sur le téléphone.
function idVisiteur() {
  if (user) return user.uid;
  try {
    let id = localStorage.getItem("ma-biblio-visiteur");
    if (!id) { id = "v" + crypto.getRandomValues(new Uint32Array(3)).join("").slice(0, 20); localStorage.setItem("ma-biblio-visiteur", id); }
    return id;
  } catch (e) {
    return "";
  }
}

function compterVisite(biblio) {
  const visiteur = idVisiteur();
  if (visiteur) apiSociale("vue", { biblio, visiteur });
}

// Dit au serveur quels amis je suis (pour qu'ils me préviennent quand ils ajoutent quelque chose).
// Envoyé seulement quand la liste a changé.
function synchroAmis() {
  if (!user || !profile) return;
  const amis = ((profile.friends) || []).map((f) => f.uid).sort();
  const cle = `ma-biblio-amis-sync-${user.uid}`;
  const sig = JSON.stringify(amis);
  try { if (localStorage.getItem(cle) === sig) return; } catch (e) {}
  apiSociale("amis", { amis }).then((r) => { if (r && r.ok) try { localStorage.setItem(cle, sig); } catch (e) {} });
}

// Prévient mes amis (seulement si ma bibliothèque est partagée, sinon ils ne pourraient pas la voir).
function annoncer(texte) {
  if (!user || !profile || !profile.shared) return;
  apiSociale("annonce", { nom: myName(), texte });
}

// --- Notifications sur ce téléphone ---

const estIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const estInstallee = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const pushPossible = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
let swReg = null;

function cleEnOctets(b64u) {
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function preparerNotifs() {
  if (pushPossible && !swReg) {
    try { swReg = await navigator.serviceWorker.register("sw.js"); } catch (e) { swReg = null; }
  }
  // Déjà autorisé : on renvoie l'abonnement (il peut changer avec le temps).
  if (swReg && Notification.permission === "granted") {
    try {
      const sub = await swReg.pushManager.getSubscription();
      if (sub) apiSociale("abonner", { abonnement: sub.toJSON() });
    } catch (e) {}
  }
  renderNotifs();
}

async function renderNotifs() {
  const btn = $("#btn-notif");
  const txt = $("#notif-text");
  if (!btn) return;
  btn.hidden = false;
  if (!pushPossible) {
    btn.hidden = true;
    txt.textContent = estIOS && !estInstallee
      ? "Sur iPhone, ajoute d'abord Ma Biblio à ton écran d'accueil (Safari → Partager → « Sur l'écran d'accueil »), puis ouvre-la depuis l'icône pour activer les notifications."
      : "Ce navigateur ne permet pas les notifications.";
    return;
  }
  if (Notification.permission === "denied") {
    btn.hidden = true;
    txt.textContent = "Les notifications sont bloquées pour Ma Biblio. Tu peux les réautoriser dans les réglages de ton téléphone.";
    return;
  }
  let actif = false;
  try { actif = Notification.permission === "granted" && !!(swReg && await swReg.pushManager.getSubscription()); } catch (e) {}
  txt.textContent = actif
    ? "✅ Activées sur cet appareil : tu es prévenu quand un ami ajoute quelque chose."
    : "Reçois une notification quand un ami ajoute un livre, un film ou un animé.";
  btn.textContent = actif ? "🔕 Couper les notifications" : "🔔 Activer les notifications";
  btn.dataset.actif = actif ? "1" : "";
}

$("#btn-notif").addEventListener("click", async () => {
  const btn = $("#btn-notif");
  btn.disabled = true;
  try {
    if (!swReg) swReg = await navigator.serviceWorker.register("sw.js");
    if (btn.dataset.actif) {
      const sub = await swReg.pushManager.getSubscription();
      if (sub) { await apiSociale("desabonner", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      toast("Notifications coupées sur cet appareil.");
    } else {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { toast("Notifications non autorisées."); return; }
      const r = await apiSociale("cle", null, "GET");
      if (!r || !r.cle) { toast("Activation impossible pour l'instant. Réessaie."); return; }
      await navigator.serviceWorker.ready;
      const sub = await swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: cleEnOctets(r.cle) });
      const ok = await apiSociale("abonner", { abonnement: sub.toJSON() });
      toast(ok && ok.ok ? "🔔 Notifications activées !" : "Activation impossible pour l'instant. Réessaie.");
    }
  } catch (e) {
    toast("Activation impossible sur cet appareil.");
  } finally {
    btn.disabled = false;
    renderNotifs();
  }
});


// ---------- Stats privées ----------
// Le réglage est gardé sur Cloudflare (functions/api/s/) et en copie sur le téléphone.
// Chez un ami, l'onglet 📊 est caché tant qu'on ne sait pas qu'il est autorisé.

function mesStatsPrivees() {
  try { return localStorage.getItem(`ma-biblio-stats-privees-${user ? user.uid : ""}`) === "1"; } catch (e) { return false; }
}

function majBoutonStats() {
  $("#btn-stats").hidden = !!(viewing && viewing.statsPrivees);
  if (viewing && viewing.statsPrivees && $("#dlg-stats").open) $("#dlg-stats").close();
}

$("#stats-private-toggle").addEventListener("change", async (e) => {
  const prive = e.target.checked;
  const r = await apiSociale("statsprivees", { prive });
  if (!r || !r.ok) {
    e.target.checked = !prive;
    toast("Impossible de changer ce réglage pour l'instant.");
    return;
  }
  try { localStorage.setItem(`ma-biblio-stats-privees-${user.uid}`, prive ? "1" : "0"); } catch (err) {}
  toast(prive ? "🔒 Tes stats sont maintenant privées." : "📊 Tes amis peuvent voir tes stats.");
});
