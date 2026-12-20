// Lecture d'une couverture par l'IA de Cloudflare (Workers AI, quota gratuit quotidien).
// L'appli envoie la photo (JPEG en base64) ; on renvoie ce que l'IA a lu : type, titre, auteur, tome, année.
// Pas de clé à cacher : l'IA est branchée au projet Cloudflare (binding « AI », voir wrangler.toml).

const MODELES = [
  "@cf/meta/llama-4-scout-17b-16e-instruct",
  "@cf/google/gemma-4-26b-a4b-it",
];

const CONSIGNE = `Tu regardes la photo d'un livre, d'un manga, d'un DVD/Blu-ray, d'une affiche de film, de série ou d'animé, ou d'une jaquette de jeu vidéo.
Lis ce qui est écrit dessus et réponds UNIQUEMENT avec un objet JSON, sans texte autour :
{"type":"livre|manga|film|serie|anime|jeu","titre":"","auteur":"","tome":"","annee":""}
- "titre" : le titre principal, sans le numéro de tome.
- "auteur" : l'auteur (ou le réalisateur, ou le studio) s'il est écrit, sinon "".
- "tome" : le numéro de tome ou de volume s'il est visible, sinon "".
- "annee" : l'année si elle est écrite, sinon "".
Si tu ne vois aucun titre, mets "titre":"".`;

const ORIGINES = /^https:\/\/([a-z0-9-]+\.)?ma-biblio\.pages\.dev$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function nettoyer(v, max) {
  return typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : "";
}

// L'IA répond parfois avec du texte autour, ou déjà sous forme d'objet.
function extraire(reponse) {
  if (reponse && typeof reponse === "object") return reponse;
  const texte = String(reponse || "");
  const m = texte.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

export async function onRequestPost({ request, env }) {
  const origine = request.headers.get("Origin") || "";
  if (!ORIGINES.test(origine)) return json({ erreur: "origine" }, 403);
  if (!env.AI) return json({ erreur: "ia-absente" }, 503);

  let image = "";
  try {
    const corps = await request.json();
    image = corps && corps.image;
  } catch (e) { /* corps illisible */ }
  if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(image) || image.length > 1_500_000) {
    return json({ erreur: "image" }, 400);
  }

  for (const modele of MODELES) {
    try {
      const res = await env.AI.run(modele, {
        messages: [
          { role: "user", content: [
            { type: "text", text: CONSIGNE },
            { type: "image_url", image_url: { url: image } },
          ] },
        ],
        max_tokens: 200,
        temperature: 0.1,
      });
      const lu = extraire(res && res.response);
      if (!lu) continue;
      const type = ["livre", "manga", "film", "serie", "anime", "jeu"].includes(lu.type) ? lu.type : "";
      return json({
        type,
        titre: nettoyer(lu.titre, 200),
        auteur: nettoyer(lu.auteur, 120),
        tome: nettoyer(lu.tome, 10),
        annee: (nettoyer(lu.annee, 10).match(/\b(1[89]|20)\d{2}\b/) || [""])[0],
        modele,
      });
    } catch (e) {
      // Quota du jour atteint ou modèle indisponible : on essaie le suivant.
      if (/quota|limit|neuron|4006|3036/i.test(String(e && e.message))) return json({ erreur: "quota" }, 429);
    }
  }
  return json({ erreur: "illisible" }, 502);
}
