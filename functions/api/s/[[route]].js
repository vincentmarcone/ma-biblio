// Partie « sociale » de Ma Biblio, sur Cloudflare (gratuit) :
// - compteur de visites des bibliothèques partagées ;
// - notifications sur le téléphone quand un ami ajoute quelque chose (Web Push).
// Stockage : Workers KV (binding « KV », voir wrangler.toml).
//
// Routes :
//   POST /api/s/vue       { biblio, visiteur }        → compte une visite (une par personne et par jour)
//   GET  /api/s/vues                                  → (connecté) nombre de visiteurs de MA bibliothèque
//   GET  /api/s/cle                                   → clé publique pour s'abonner aux notifications
//   POST /api/s/abonner   { abonnement }              → (connecté) enregistre ce téléphone pour les notifications
//   POST /api/s/desabonner { endpoint }               → (connecté) retire ce téléphone
//   POST /api/s/amis      { amis: [uid…] }            → (connecté) liste des amis que je suis
//   POST /api/s/annonce   { nom, texte }              → (connecté) prévient les amis qui me suivent

const PROJET = "ma-biblio-575fe";
const ORIGINES = /^https:\/\/([a-z0-9-]+\.)?ma-biblio\.pages\.dev$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const ID = /^[A-Za-z0-9_-]{6,64}$/;
const JOUR = 86400000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// ---------- Outils base64url ----------

function b64uEnc(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64uDec(str) {
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const txt = (s) => new TextEncoder().encode(s);
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

// ---------- Vérification du compte (jeton Firebase) ----------

let jwksCache = { keys: null, until: 0 };
async function clesGoogle() {
  if (jwksCache.keys && Date.now() < jwksCache.until) return jwksCache.keys;
  const res = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
  const data = await res.json();
  jwksCache = { keys: data.keys || [], until: Date.now() + 3600000 };
  return jwksCache.keys;
}

// Renvoie l'identifiant du compte connecté, ou null.
async function compte(request) {
  try {
    const t = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const [h, p, s] = t.split(".");
    if (!h || !p || !s) return null;
    const head = JSON.parse(new TextDecoder().decode(b64uDec(h)));
    const pl = JSON.parse(new TextDecoder().decode(b64uDec(p)));
    if (head.alg !== "RS256") return null;
    const jwk = (await clesGoogle()).find((k) => k.kid === head.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64uDec(s), txt(`${h}.${p}`));
    const now = Date.now() / 1000;
    if (!ok || pl.aud !== PROJET || pl.iss !== `https://securetoken.google.com/${PROJET}`) return null;
    if (!(pl.exp > now) || pl.iat > now + 300 || !ID.test(pl.sub || "")) return null;
    return pl.sub;
  } catch (e) {
    return null;
  }
}

// ---------- KV ----------

async function lire(env, cle, defaut) {
  const v = await env.KV.get(cle, "json");
  return v == null ? defaut : v;
}
const ecrire = (env, cle, v) => env.KV.put(cle, JSON.stringify(v));

// ---------- Web Push (clés VAPID créées une fois, gardées dans KV) ----------

async function vapid(env) {
  let v = await lire(env, "vapid", null);
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    v = {
      publique: b64uEnc(await crypto.subtle.exportKey("raw", kp.publicKey)),
      privee: await crypto.subtle.exportKey("jwk", kp.privateKey),
    };
    await ecrire(env, "vapid", v);
  }
  return v;
}

async function enteteVapid(env, endpoint) {
  const v = await vapid(env);
  const key = await crypto.subtle.importKey("jwk", v.privee, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64uEnc(txt(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64uEnc(txt(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: "https://ma-biblio.pages.dev",
  })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, txt(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64uEnc(sig)}, k=${v.publique}`;
}

async function hmac(cle, donnees) {
  const k = await crypto.subtle.importKey("raw", cle, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, donnees));
}

// Chiffrement du message (RFC 8291, « aes128gcm ») : seul le téléphone abonné peut le lire.
export async function chiffrer(abonnement, message) {
  const uaPub = b64uDec(abonnement.keys.p256dh);
  const secret = b64uDec(abonnement.keys.auth);
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const partage = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));
  const prkKey = await hmac(secret, partage);
  const ikm = await hmac(prkKey, concat(txt("WebPush: info\0"), uaPub, asPub, new Uint8Array([1])));
  const sel = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(sel, ikm);
  const cek = (await hmac(prk, concat(txt("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(txt("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const k = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const chiffre = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, k, concat(txt(message), new Uint8Array([2]))));
  const entete = concat(sel, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPub.length]), asPub);
  return concat(entete, chiffre);
}

// Envoie à un téléphone. Renvoie false si l'abonnement n'existe plus (à supprimer).
async function envoyer(env, abonnement, message) {
  try {
    const res = await fetch(abonnement.endpoint, {
      method: "POST",
      headers: {
        Authorization: await enteteVapid(env, abonnement.endpoint),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: "86400",
        Urgency: "normal",
      },
      body: await chiffrer(abonnement, message),
    });
    return !(res.status === 404 || res.status === 410);
  } catch (e) {
    return true;
  }
}

async function prevenir(env, uid, message) {
  const subs = await lire(env, `push:${uid}`, []);
  if (!subs.length) return;
  const gardes = [];
  for (const s of subs) if (await envoyer(env, s, message)) gardes.push(s);
  if (gardes.length !== subs.length) await ecrire(env, `push:${uid}`, gardes);
}

function endpointOk(u) {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && u.length < 1000;
  } catch (e) {
    return false;
  }
}

// ---------- Routes ----------

export async function onRequest(context) {
  const { request, env, params } = context;
  const route = (params.route || []).join("/");
  if (!env.KV) return json({ erreur: "stockage indisponible" }, 503);

  if (request.method === "POST") {
    const origine = request.headers.get("Origin") || "";
    if (!ORIGINES.test(origine)) return json({ erreur: "origine refusée" }, 403);
  }
  let corps = {};
  if (request.method === "POST") {
    try { corps = await request.json(); } catch (e) { return json({ erreur: "format" }, 400); }
  }

  // --- Visites ---
  if (route === "vue" && request.method === "POST") {
    const { biblio, visiteur } = corps;
    if (!ID.test(biblio || "") || !ID.test(visiteur || "") || biblio === visiteur) return json({ ok: false }, 400);
    const cle = `vues:${biblio}`;
    const v = await lire(env, cle, { ids: {} });
    const jour = Math.floor(Date.now() / JOUR);
    if (v.ids[visiteur] !== jour) {
      v.ids[visiteur] = jour;
      const ids = Object.entries(v.ids);
      if (ids.length > 3000) v.ids = Object.fromEntries(ids.sort((a, b) => b[1] - a[1]).slice(0, 3000));
      await ecrire(env, cle, v);
    }
    return json({ ok: true });
  }

  if (route === "vues" && request.method === "GET") {
    const uid = await compte(request);
    if (!uid) return json({ erreur: "connexion" }, 401);
    const v = await lire(env, `vues:${uid}`, { ids: {} });
    const jour = Math.floor(Date.now() / JOUR);
    const jours = Object.values(v.ids);
    return json({ total: jours.length, semaine: jours.filter((j) => j >= jour - 6).length });
  }

  // --- Stats privées : réglage lisible par tous, modifiable par le propriétaire ---
  if (route === "statsprivees" && request.method === "GET") {
    const biblio = new URL(request.url).searchParams.get("biblio") || "";
    if (!ID.test(biblio)) return json({ prive: false });
    return json({ prive: (await env.KV.get(`prive:${biblio}`)) === "1" });
  }

  // --- Notifications ---
  if (route === "cle" && request.method === "GET") {
    return json({ cle: (await vapid(env)).publique });
  }

  const uid = await compte(request);
  if (!uid) return json({ erreur: "connexion" }, 401);

  if (route === "statsprivees" && request.method === "POST") {
    await env.KV.put(`prive:${uid}`, corps.prive ? "1" : "0");
    return json({ ok: true, prive: !!corps.prive });
  }

  if (route === "abonner" && request.method === "POST") {
    const a = corps.abonnement || {};
    if (!endpointOk(a.endpoint) || !a.keys || !a.keys.p256dh || !a.keys.auth) return json({ ok: false }, 400);
    const sub = { endpoint: a.endpoint, keys: { p256dh: String(a.keys.p256dh).slice(0, 200), auth: String(a.keys.auth).slice(0, 100) } };
    const subs = (await lire(env, `push:${uid}`, [])).filter((s) => s.endpoint !== sub.endpoint);
    subs.unshift(sub);
    await ecrire(env, `push:${uid}`, subs.slice(0, 5));
    return json({ ok: true });
  }

  if (route === "desabonner" && request.method === "POST") {
    const subs = await lire(env, `push:${uid}`, []);
    const reste = subs.filter((s) => s.endpoint !== corps.endpoint);
    if (reste.length !== subs.length) await ecrire(env, `push:${uid}`, reste);
    return json({ ok: true });
  }

  if (route === "amis" && request.method === "POST") {
    const nouveaux = [...new Set((Array.isArray(corps.amis) ? corps.amis : []).filter((a) => ID.test(a) && a !== uid))].slice(0, 200);
    const anciens = await lire(env, `suit:${uid}`, []);
    const ajoutes = nouveaux.filter((a) => !anciens.includes(a));
    const retires = anciens.filter((a) => !nouveaux.includes(a));
    for (const a of ajoutes) {
      const ab = await lire(env, `abonnes:${a}`, []);
      if (!ab.includes(uid)) { ab.push(uid); await ecrire(env, `abonnes:${a}`, ab.slice(-500)); }
    }
    for (const a of retires) {
      const ab = await lire(env, `abonnes:${a}`, []);
      if (ab.includes(uid)) await ecrire(env, `abonnes:${a}`, ab.filter((x) => x !== uid));
    }
    if (ajoutes.length || retires.length) await ecrire(env, `suit:${uid}`, nouveaux);
    return json({ ok: true });
  }

  if (route === "annonce" && request.method === "POST") {
    const nom = String(corps.nom || "Un ami").replace(/\s+/g, " ").trim().slice(0, 40) || "Un ami";
    const texte = String(corps.texte || "").replace(/\s+/g, " ").trim().slice(0, 160);
    if (!texte) return json({ ok: false }, 400);
    const abonnes = await lire(env, `abonnes:${uid}`, []);
    const message = JSON.stringify({ titre: "Ma Biblio", texte: `${nom} ${texte}`, url: `/?biblio=${uid}` });
    context.waitUntil(Promise.all(abonnes.map((a) => prevenir(env, a, message))));
    return json({ ok: true, amis: abonnes.length });
  }

  return json({ erreur: "inconnu" }, 404);
}
