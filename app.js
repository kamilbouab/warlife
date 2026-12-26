// APP.JS : le chef d'orchestre. Il ouvre la caméra, envoie des images à l'IA et met l'écran à jour.
import { chargerIA, chargerSilhouette, cadresVises } from './vision.js?v=4';
import { VERSION, TAILLE, DECOUPE } from './reglages.js?v=4';

const $ = id => document.getElementById(id);
const video = $('video'), dessin = $('dessin'), pinceau = dessin.getContext('2d');

// Images invisibles qui servent à préparer ce qu'on donne aux IA
const toile = (l, h, options) => Object.assign(document.createElement('canvas'), { width: l, height: h }).getContext('2d', options);
const photo = toile(1280, 720);                                             // copie nette de l'image de la caméra
const petite = toile(TAILLE, TAILLE, { willReadFrequently: true });         // pour l'IA n°1 (rectangles)
const decoupe = toile(DECOUPE, DECOUPE, { willReadFrequently: true });      // pour l'IA n°2 (silhouette)
const calque = toile(DECOUPE, DECOUPE);                                     // silhouette coloriée, pour l'afficher

let ia = null;                // les deux IA : ia.cadres(image) et ia.corps(demande), une fois chargées
let occupe = false;           // vrai pendant que l'IA travaille : on ne lui envoie pas deux images à la fois
let gros = true;              // gros plan (cible loin) ou plan large (cible proche)
let dernierTouche = -1e9;       // heure de la dernière image où une personne était visée
let suivi = null;             // la personne visée à l'analyse précédente, pour ne pas la rechercher à chaque fois
let ecartTenue = null;        // écart entre le tissu visé et la tenue scannée
let methode = '';             // ce qui a servi à décider : 'silhouette' ou 'rectangle'
const IMAGES_SCAN = 5;        // 5 images suffisent, environ une demi-seconde
let scan = 0;                 // images déjà apprises ; le jeu commence quand il y en a 5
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
    const w = new Worker(new URL('./ia-worker.js?v=4', import.meta.url), { type: 'module' });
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

// ---------- 3. LA BOUCLE : s'exécute à chaque rafraîchissement de l'écran ----------
function boucle() {
  requestAnimationFrame(boucle);
  if (ia && !occupe && video.videoWidth && video.readyState >= 2) analyserUneImage();
  // Le rouge tient jusqu'à l'analyse suivante, sinon il clignoterait sur un téléphone lent
  const vise = performance.now() - dernierTouche < Math.max(300, 1.6 * Math.max(0, ...durees.slice(-5)));
  $('viseur').classList.toggle('cible', vise);
  $('etat').classList.toggle('cible', vise);
  if (ia) ecrire($('etat'), scan < IMAGES_SCAN ? 'Scan : vise ton adversaire, sans bouclier' : vise ? 'Cible !' : 'Aucune cible');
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
    const resultat = vu.personne ? await examiner(vu.personne, vu.carre, L, H) : null;
    if (resultat && scan < IMAGES_SCAN) {
      if (resultat.appris) scan++;
      else if (!resultat.masque) scan = IMAGES_SCAN;       // IA n°2 absente : pas de scan possible
    } else if (resultat) {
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
    // Zone comparée : un cinquième de la largeur de la personne
    rayon: Math.max(4, Math.round(0.2 * Math.min(k.l, k.h * 0.8) * e)),
    scan: scan >= IMAGES_SCAN ? null : scan ? 'suite' : 'debut', detail: voirCadres,
  });
  ecartTenue = r.ecart ?? null;
  let touche;
  if (r.verdict === 'illisible') touche = cadresVises([k], L / 2, H / 2, 0.08).length > 0;   // IA n°2 absente : rectangle, avec 8 % retirés de chaque côté
  else touche = r.verdict === 'corps';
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
  resultat.masque.forEach((corps, i) => {  if (corps) couleur.data.set([r, v, b, 130], i * 4); });
  calque.putImageData(couleur, 0, 0);
  pinceau.drawImage(calque.canvas, X(resultat.gauche), Y(resultat.haut), resultat.cote * e, resultat.cote * e);
}
let dernierAffichage = 0;
function mesurer(ms) {
  const t = performance.now();
  durees = [...durees, ms].slice(-20);
  heures = [...heures, t].filter(h => t - h < 2000);
  if (t - dernierAffichage < 400) return;
  dernierAffichage = t;
  ecrire($('mesures'), `${Math.round(heures.length / 2)}/s · ${Math.round(durees.reduce((a, b) => a + b) / durees.length)} ms${methode && ' · ' + methode}${ecartTenue === null ? '' : ' · tenue ' + ecartTenue.toFixed(1)} · v${VERSION}`);
}
$('cadres').onclick = () => {
  voirCadres = !voirCadres;
  $('cadres').setAttribute('aria-pressed', voirCadres);
  $('cadres').textContent = voirCadres ? 'Cacher' : 'Cadres';
  pinceau.clearRect(0, 0, dessin.width, dessin.height);
};

$('rescan').onclick = () => { scan = 0; suivi = null; dernierTouche = -1e9; };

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
// Compare la version de cette page avec celle publiée. Si elle est en retard, on recharge la nouvelle.
$('version').textContent = 'Version ' + VERSION;
fetch('version.txt', { cache: 'no-store' }).then(r => r.ok ? r.text() : VERSION).then(t => {
  const publiee = t.trim();
  if (publiee === VERSION) return;
  if (new URLSearchParams(location.search).get('v') !== publiee) location.replace('?v=' + publiee);
  else $('version').textContent = `Version ${VERSION}, mais la ${publiee} est publiée : attends quelques minutes, ou il manque des fichiers sur GitHub`;
}).catch(() => {});

$('activer').onclick = async () => {
  $('activer').disabled = true; $('message').textContent = '';
  try { await ouvrirCamera(); }
  catch (e) { console.warn(e); $('message').textContent = expliquer(e); $('activer').disabled = false; return; }
  $('accueil').hidden = true; $('jeu').hidden = false;
  navigator.wakeLock?.request('screen').catch(() => {});   // empêche l'écran de s'éteindre
  boucle();
  preparerIA().catch(e => { console.error(e); ecrire($('etat'), "L'IA n'a pas chargé. Vérifie ta connexion et recharge."); });
};
// Quand on revient sur la page après l'avoir quittée, iOS coupe parfois la caméra : on la relance
document.addEventListener('visibilitychange', () => {
  if (document.hidden || $('jeu').hidden) return;
  const piste = video.srcObject?.getVideoTracks()[0];
  (piste?.readyState === 'live' && !piste.muted ? video.play() : ouvrirCamera()).catch(e => ecrire($('etat'), 'Caméra coupée. Recharge la page.'));
  navigator.wakeLock?.request('screen').catch(() => {});
});
