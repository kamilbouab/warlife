// APP.JS : le chef d'orchestre. Il ouvre la caméra, envoie des images à l'IA et met l'écran à jour.
import { chargerIA, chargerSilhouette, cadresVises, TAILLE, DECOUPE } from './vision.js';

const $ = id => document.getElementById(id);
const video = $('video'), dessin = $('dessin'), pinceau = dessin.getContext('2d');

// Images invisibles qui servent à préparer ce qu'on donne aux IA
const toile = (l, h, options) => Object.assign(document.createElement('canvas'), { width: l, height: h }).getContext('2d', options);
const photo = toile(1280, 720);                                             // copie nette de l'image de la caméra
const petite = toile(TAILLE, TAILLE, { willReadFrequently: true });         // pour l'IA n°1 (rectangles)
const decoupe = toile(DECOUPE, DECOUPE, { willReadFrequently: true });      // pour l'IA n°2 (silhouette)
const decoupe3 = toile(312, 312, { willReadFrequently: true });               // pour l'IA n°3 (tissu)
const calque = toile(DECOUPE, DECOUPE);                                     // silhouette coloriée, pour l'afficher

let ia = null;                // les deux IA : ia.cadres(image) et ia.corps(demande), une fois chargées
let occupe = false;           // vrai pendant que l'IA travaille : on ne lui envoie pas deux images à la fois
let gros = true;              // gros plan (cible loin) ou plan large (cible proche)
let dernierTouche = -1e9;       // heure de la dernière image où une personne était visée
let suivi = null;             // la personne visée à l'analyse précédente, pour ne pas la rechercher à chaque fois
let methode = '';             // ce qui a servi à décider : 'silhouette' ou 'rectangle'
let voirCadres = false;
let sens = 'environment';     // 'environment' = caméra arrière, 'user' = caméra avant
let durees = [], heures = []; // pour les mesures affichées en bas

// ---------- 1. LA CAMÉRA ----------
async function ouvrirCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw { name: 'PasDeCamera' };
  video.srcObject?.getTracks().forEach(p => p.stop());   // l'iPhone veut qu'on ferme une caméra avant d'ouvrir l'autre
  const flux = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: sens }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.srcObject = flux;
  // La caméra avant s'affiche comme un miroir, sinon on se déplace « à l'envers » à l'écran
  $('jeu').classList.toggle('miroir', sens === 'user');
  await video.play();
}

function expliquer(erreur) {
  return {
    NotAllowedError: "La caméra est bloquée. Autorise-la pour ce site dans les réglages de ton navigateur, puis recharge la page.",
    NotFoundError: "Aucune caméra trouvée sur cet appareil.",
    NotReadableError: "La caméra est déjà utilisée par une autre appli. Ferme-la et réessaie.",
    PasDeCamera: "La caméra n'est pas disponible ici. Ouvre la page dans Safari, avec une adresse en https.",
  }[erreur?.name] || "La caméra n'a pas démarré. Recharge la page et réessaie.";
}

// ---------- 2. L'IA ----------
async function preparerIA() {
  try { ia = await avecWorker(); }
  catch (e) {                 // téléphone plus ancien : mêmes IA, mais dans la page
    console.warn('Worker indisponible, IA dans la page :', e);
    const detecter = await chargerIA();
    const silhouette = await chargerSilhouette().catch(e => console.warn('Silhouette indisponible :', e));
    ia = { cadres: async image => detecter(image), corps: async demande => silhouette ? silhouette(demande) : { verdict: 'illisible' } };
  }
}
function avecWorker() {
  return new Promise((ok, echec) => {
    const w = new Worker(new URL('./ia-worker.js', import.meta.url), { type: 'module' });
    let attente = null;
    const demander = message => new Promise((ok, echec) => { attente = { ok, echec }; w.postMessage(message, [message.image.data.buffer]); });
    const rate = e => { w.terminate(); const x = new Error(e); echec(x); attente?.echec(x); };
    w.onerror = e => rate(e.message || 'worker');
    w.onmessage = ({ data }) => {
      if (data.erreur) rate(data.erreur);
      else if (data.pret) ok({ cadres: image => demander({ quoi: 'cadres', image }), corps: demande => demander({ quoi: 'corps', ...demande }) });
      else attente.ok(data.reponse);
    };
  });
}

// L'IA n°3 dit si le tissu sous le viseur est un vêtement porté ou un objet tenu (serviette, oreiller).
// Elle travaille à son rythme, sans faire attendre les deux autres.
const tissu = { etat: 'charge', puce: '', occupe: false, avis: null, duree: 0 };
function preparerTissu() {
  try {
    const w = tissu.w = new Worker(new URL('./tissu-worker.js', import.meta.url), { type: 'module' });
    const rate = e => { console.warn('IA tissu indisponible :', e); w.terminate(); Object.assign(tissu, { etat: 'absent', avis: null }); };
    w.onerror = e => rate(e.message);
    w.onmessage = ({ data }) => {
      if (data.erreur) return rate(data.erreur);
      if (data.pret) return Object.assign(tissu, { etat: 'pret', puce: data.puce });
      const { demande } = tissu, { masque, l, h } = data.reponse;
      tissu.duree = performance.now() - demande.heure;
      tissu.occupe = false;
      if (demande.numero !== tissu.numero) return;       // le viseur a quitté le tissu entre-temps : avis périmé
      const x = Math.min(l - 1, Math.floor(demande.vx * l)), y = Math.min(h - 1, Math.floor(demande.vy * h));
      // Son contour est moins fin : on regarde aussi les 8 cases voisines, 3 sur 9 suffisent
      let nb = 0;
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(l - 1, x + 1); i++) nb += masque[j * l + i];
      tissu.avis = { heure: demande.heure, corps: nb >= 3, masque, l, h };
    };
  } catch (e) { tissu.etat = 'absent'; }
}
// Le viseur est sur du tissu : est-ce la personne ? (découpe : gauche, haut, cote, en pixels de la caméra)
tissu.numero = 0;
function estUnVetement(gauche, haut, cote, L, H) {
  if (tissu.etat === 'absent') return true;              // pas d'IA n°3 : on fait comme avant
  if (tissu.etat === 'pret' && !tissu.occupe) {
    const e = 312 / cote;
    decoupe3.fillStyle = '#808080'; decoupe3.fillRect(0, 0, 312, 312);
    decoupe3.drawImage(photo.canvas, -gauche * e, -haut * e, L * e, H * e);
    const image = decoupe3.getImageData(0, 0, 312, 312);
    tissu.occupe = true;
    tissu.demande = { heure: performance.now(), numero: tissu.numero, vx: (L / 2 - gauche) / cote, vy: (H / 2 - haut) / cote };
    tissu.w.postMessage({ image }, [image.data.buffer]);
  }
  // Tant qu'elle n'a pas répondu, ou si sa réponse est trop vieille : pas de rouge. Dans le doute, pas de dégâts.
  const { avis } = tissu;
  return !!avis && avis.corps && performance.now() - avis.heure < Math.max(600, tissu.duree * 2.5);
}
const oublierTissu = () => { tissu.avis = null; tissu.numero++; };

// ---------- 3. LA BOUCLE : s'exécute à chaque rafraîchissement de l'écran ----------
function boucle() {
  requestAnimationFrame(boucle);
  if (ia && !occupe && video.videoWidth && video.readyState >= 2) analyserUneImage();
  // Le rouge tient jusqu'à l'analyse suivante, sinon il clignoterait sur un téléphone lent
  const vise = performance.now() - dernierTouche < Math.max(300, 1.6 * Math.max(0, ...durees.slice(-5)));
  $('viseur').classList.toggle('cible', vise);
  $('etat').classList.toggle('cible', vise);
  if (ia) ecrire($('etat'), vise ? 'Cible !' : 'Aucune cible');
}
const ecrire = (element, texte) => { if (element.textContent !== texte) element.textContent = texte; };

async function analyserUneImage() {
  occupe = true;
  const debut = performance.now();
  const L = video.videoWidth, H = video.videoHeight;
  // On garde une copie de l'image : les deux IA doivent regarder exactement la même
  if (photo.canvas.width !== L || photo.canvas.height !== H) { photo.canvas.width = L; photo.canvas.height = H; }
  photo.drawImage(video, 0, 0, L, H);
  try {
    // IA n°1 une fois sur trois quand on suit déjà quelqu'un : sa place change peu entre deux images
    const vu = suivi && ++suivi.age <= 2 ? suivi : await chercher(L, H);
    if (!vu.personne) oublierTissu();
    const resultat = vu.personne ? await examiner(vu.personne, vu.carre, L, H) : null;
    if (resultat) {
      methode = resultat.masque ? 'corps ' + resultat.puce : 'rectangle';
      // Touché : rouge. Viseur sur un objet, un mur ou le vide : on éteint tout de suite, sans attendre les 0,3 s.
      if (resultat.touche) dernierTouche = performance.now();
      else if (resultat.masque) dernierTouche = -1e9;
    }
    if (voirCadres && (resultat || !gros)) dessinerCadres(vu.cadres, resultat, L, H);
    // Le plan qui a trouvé quelqu'un est gardé, sinon on essaie l'autre
    if (!resultat) gros = !gros;
    suivi = resultat?.touche ? vu : null;   // pas touché : on recherche tout le monde à la prochaine image
    mesurer(performance.now() - debut);
  } catch (e) {
    console.error(e); ia = null;
    ecrire($('etat'), "L'IA s'est arrêtée. Recharge la page.");
  }
  occupe = false;
}

// IA n°1 : trouve les personnes et choisit celle qui est sous le viseur
async function chercher(L, H) {
  // On lui donne un carré pris au centre
  const cote = Math.min(L, H) * (gros ? 0.5 : 1), gauche = (L - cote) / 2, haut = (H - cote) / 2, e = cote / TAILLE, bord = cote * 0.02;
  petite.drawImage(photo.canvas, gauche, haut, cote, cote, 0, 0, TAILLE, TAILLE);
  // Les cadres reviennent en pixels de la petite image : on les remet en pixels de la caméra
  const cadres = (await ia.cadres(petite.getImageData(0, 0, TAILLE, TAILLE)))
    .map(k => ({ x: gauche + k.x * e, y: haut + k.y * e, l: k.l * e, h: k.h * e }));
  const coupe = k => k.x < gauche + bord || k.y < haut + bord || k.x + k.l > gauche + cote - bord || k.y + k.h > haut + cote - bord;
  // Marge négative : on prend un peu plus large que le rectangle, l'IA n°2 fera le tri
  let vises = cadresVises(cadres, L / 2, H / 2, -0.05);
  if (gros && vises.some(coupe)) vises = [];   // personne trop proche pour le gros plan : le plan large s'en occupe
  // Plusieurs personnes au même endroit : on découpe autour de la plus grande, l'IA n°2 colorie tout le monde
  const personne = vises.sort((a, b) => b.l * b.h - a.l * a.h)[0];
  return { cadres, personne, carre: { gauche, haut, cote, bord }, age: 0 };
}

// IA n°2 : découpe UNE personne dans l'image nette et demande si le viseur est sur son corps
async function examiner(k, carre, L, H) {
  // Personne coupée par le carré de l'IA n°1 : on prolonge le rectangle jusqu'au bord de l'image
  let x1 = k.x, y1 = k.y, x2 = k.x + k.l, y2 = k.y + k.h;
  if (x1 < carre.gauche + carre.bord) x1 = 0;
  if (y1 < carre.haut + carre.bord) y1 = 0;
  if (x2 > carre.gauche + carre.cote - carre.bord) x2 = L;
  if (y2 > carre.haut + carre.cote - carre.bord) y2 = H;
  const m = k.l * 0.06; x1 -= m; y1 -= m; x2 += m; y2 += m;
  const cote = Math.max(x2 - x1, y2 - y1) * 1.1, e = DECOUPE / cote;
  const gauche = (x1 + x2 - cote) / 2, haut = (y1 + y2 - cote) / 2;
  decoupe.fillStyle = '#808080'; decoupe.fillRect(0, 0, DECOUPE, DECOUPE);   // gris là où la découpe dépasse de l'image
  decoupe.drawImage(photo.canvas, -gauche * e, -haut * e, L * e, H * e);
  const r = await ia.corps({
    image: decoupe.getImageData(0, 0, DECOUPE, DECOUPE),
    vx: (L / 2 - gauche) * e, vy: (H / 2 - haut) * e,
  });
  let touche;
  if (r.verdict === 'illisible') touche = cadresVises([k], L / 2, H / 2, 0.08).length > 0;   // IA n°2 absente : rectangle, avec 8 % retirés de chaque côté
  else if (r.verdict === 'corps' && r.tissu) touche = estUnVetement(gauche, haut, cote, L, H);
  else { touche = r.verdict === 'corps'; oublierTissu(); }
  return { ...r, touche, gauche, haut, cote };
}

// ---------- 4. LES AIDES POUR LE TEST ----------
function dessinerCadres(cadres, resultat, Lv, Hv) {
  const L = dessin.width = innerWidth, H = dessin.height = innerHeight;
  // Passage des pixels de la caméra aux pixels de l'écran
  const e = Math.max(L / Lv, H / Hv), X = x => L / 2 + (x - Lv / 2) * e, Y = y => H / 2 + (y - Hv / 2) * e;
  pinceau.lineWidth = 3; pinceau.strokeStyle = '#e6d9b4';
  for (const k of cadres) pinceau.strokeRect(X(k.x), Y(k.y), k.l * e, k.h * e);
  if (!resultat?.masque) return;
  const couleur = calque.createImageData(DECOUPE, DECOUPE), [r, v, b] = resultat.touche ? [255, 59, 47] : [70, 200, 255];
  resultat.masque.forEach((corps, i) => { 
    if (!corps) return;
    // Tissu que l'IA n°3 ne donne pas à la personne : on ne le colorie pas
    const a = tissu.avis;
    if (corps === 2 && a && !a.masque[Math.floor(Math.floor(i / DECOUPE) * a.h / DECOUPE) * a.l + Math.floor(i % DECOUPE * a.l / DECOUPE)]) return;
    couleur.data.set([r, v, b, 130], i * 4);
  });
  calque.putImageData(couleur, 0, 0);
  pinceau.drawImage(calque.canvas, X(resultat.gauche), Y(resultat.haut), resultat.cote * e, resultat.cote * e);
}
function mesurer(ms) {
  const t = performance.now();
  durees = [...durees, ms].slice(-20);
  heures = [...heures, t].filter(h => t - h < 2000);
  if (heures.length % 5 === 0) ecrire($('mesures'), `${Math.round(heures.length / 2)}/s · ${Math.round(durees.reduce((a, b) => a + b) / durees.length)} ms${methode && ' · ' + methode} · tissu ${tissu.etat === 'pret' ? tissu.puce + (tissu.duree ? ' ' + Math.round(tissu.duree) + ' ms' : '') : tissu.etat === 'charge' ? '…' : 'non'}`);
}
$('cadres').onclick = () => {
  voirCadres = !voirCadres;
  $('cadres').setAttribute('aria-pressed', voirCadres);
  $('cadres').textContent = voirCadres ? 'Cacher les cadres' : 'Voir les cadres';
  pinceau.clearRect(0, 0, dessin.width, dessin.height);
};

$('inverser').onclick = async () => {
  $('inverser').disabled = true;
  const avant = sens;
  sens = sens === 'user' ? 'environment' : 'user';
  try { await ouvrirCamera(); }
  catch (e) {                       // l'autre caméra ne marche pas : on revient à la précédente
    console.warn(e); sens = avant;
    await ouvrirCamera().catch(() => ecrire($('etat'), 'Caméra coupée. Recharge la page.'));
  }
  dernierTouche = -1e9;
  pinceau.clearRect(0, 0, dessin.width, dessin.height);
  $('inverser').disabled = false;
};

// ---------- 5. LE DÉMARRAGE ----------
$('activer').onclick = async () => {
  $('activer').disabled = true; $('message').textContent = '';
  try { await ouvrirCamera(); }
  catch (e) { console.warn(e); $('message').textContent = expliquer(e); $('activer').disabled = false; return; }
  $('accueil').hidden = true; $('jeu').hidden = false;
  navigator.wakeLock?.request('screen').catch(() => {});   // empêche l'écran de s'éteindre
  boucle();
  preparerIA().then(preparerTissu).catch(e => { console.error(e); ecrire($('etat'), "L'IA n'a pas chargé. Vérifie ta connexion et recharge."); });
};
// Quand on revient sur la page après l'avoir quittée, iOS coupe parfois la caméra : on la relance
document.addEventListener('visibilitychange', () => {
  if (document.hidden || $('jeu').hidden) return;
  const piste = video.srcObject?.getVideoTracks()[0];
  (piste?.readyState === 'live' && !piste.muted ? video.play() : ouvrirCamera()).catch(e => ecrire($('etat'), 'Caméra coupée. Recharge la page.'));
  navigator.wakeLock?.request('screen').catch(() => {});
});
