// APP.JS : le chef d'orchestre. Il ouvre la caméra, envoie des images à l'IA et met l'écran à jour.
import { chargerIA, chargerSilhouette, chargerZones, cadresVises } from './vision.js?v=7';
import { VERSION, TAILLE, DECOUPE } from './reglages.js?v=7';
import { preparerArme, remettreArme, reveillerSon } from './arme.js?v=7';
import { NOMS, BRAS, JAMBES } from './zones.js?v=7';

const $ = id => document.getElementById(id);
const video = $('video'), dessin = $('dessin'), pinceau = dessin.getContext('2d');

// Images invisibles qui servent à préparer ce qu'on donne aux IA
const toile = (l, h, options) => Object.assign(document.createElement('canvas'), { width: l, height: h }).getContext('2d', options);
const photo = toile(1280, 720);                                             // copie nette de l'image de la caméra
const petite = toile(TAILLE, TAILLE, { willReadFrequently: true });         // pour l'IA n°1 (rectangles)
const decoupe = toile(DECOUPE, DECOUPE, { willReadFrequently: true });      // pour les IA n°2 (corps) et n°3 (zones)
const calque = toile(DECOUPE, DECOUPE);                                     // silhouette coloriée, pour l'afficher

let ia = null;                // les IA : ia.cadres(image), ia.corps(demande) et ia.zone(demande), une fois chargées
let occupe = false;           // vrai pendant que l'IA travaille : on ne lui envoie pas deux images à la fois
let gros = true;              // gros plan (cible loin) ou plan large (cible proche)
let vise = false;             // le viseur est-il sur un corps ? décidé à chaque analyse
let zone = null;              // partie du corps visée : 'tete', 'torse', 'bras', 'jambes' (ou null)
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
    const zones = await chargerZones().catch(e => console.warn('Zones indisponibles :', e));
    ia = { zone: async demande => zones ? zones(demande) : { zone: null }, cadres: async image => detecter(image), corps: async demande => silhouette ? silhouette(demande) : { verdict: 'illisible' } };
  }
}
async function avecWorker() {
  // Deux workers : pendant que l'un cherche les personnes et les zones, l'autre surveille le viseur sans s'arrêter
  const [reperage, corps] = await Promise.all([lancerWorker('reperage'), lancerWorker('corps')]);
  return {
    cadres: image => reperage({ quoi: 'cadres', image }),
    zone: demande => reperage({ quoi: 'zone', ...demande }),
    corps: demande => corps({ quoi: 'corps', ...demande }),
  };
}
function lancerWorker(name) {
  return new Promise((ok, echec) => {
    const w = new Worker(new URL('./ia-worker.js?v=7', import.meta.url), { type: 'module', name });
    const file = [];             // questions en attente : le worker répond dans l'ordre où on les pose
    const demander = message => new Promise((ok, echec) => { file.push({ ok, echec }); w.postMessage(message, [message.image.data.buffer]); });
    const rate = e => { w.terminate(); const x = new Error(e); echec(x); file.forEach(a => a.echec(x)); };
    w.onerror = e => rate(e.message || 'worker');
    w.onmessage = ({ data }) => {
      if (data.erreur) rate(data.erreur);
      else if (data.pret) ok(demander);
      else file.shift().ok(data.reponse);
    };
  });
}

// ---------- 2 bis. LE SENS DU TÉLÉPHONE : on joue à l'horizontale ----------
// Un site ne peut pas forcer l'écran à tourner sur iPhone : il peut seulement regarder comment on le tient
const debout = matchMedia('(orientation: portrait)');
let tour = 0;                  // change à chaque rotation : une analyse commencée avant est alors jetée
debout.addEventListener('change', () => {
  tour++; suivi = null; vise = false; zone = null; squelette = null;   // l'image a changé de forme : on recherche l'adversaire
  pinceau.clearRect(0, 0, dessin.width, dessin.height);
});

// ---------- 3. LA BOUCLE : s'exécute à chaque rafraîchissement de l'écran ----------
function boucle() {
  requestAnimationFrame(boucle);
  if (ia && !occupe && !debout.matches && video.videoWidth && video.readyState >= 2) analyserUneImage();
  $('viseur').classList.toggle('cible', vise);
  $('etat').classList.toggle('cible', vise);
  $('jeu').classList.toggle('pret', !!ia && scan >= IMAGES_SCAN);
  if (ia) ecrire($('etat'), scan < IMAGES_SCAN ? 'Scan : sans bouclier, tête visible' : vise ? NOMS[zone] || 'Cible !' : 'Aucune cible');
}
const ecrire = (element, texte) => { if (element.textContent !== texte) element.textContent = texte; };

async function analyserUneImage() {
  occupe = true;
  const debut = performance.now(), sensDuTour = tour;
  const L = video.videoWidth, H = video.videoHeight;
  // On garde une copie de l'image : les deux IA doivent regarder exactement la même
  if (photo.canvas.width !== L || photo.canvas.height !== H) { photo.canvas.width = L; photo.canvas.height = H; }
  photo.drawImage(video, 0, 0, L, H);
  try {
    let resultat = null, cadres = [];
    if (suivi) {
      // On suit déjà quelqu'un : IA n°2 d'abord, et on affiche sa réponse tout de suite
      const s = suivi;                       // copie : la recherche en parallèle peut changer « suivi » pendant l'attente
      resultat = await examiner(s, L, H);
      if (sensDuTour !== tour) { occupe = false; return; }     // téléphone tourné pendant l'attente
      afficher(resultat);
      cadres = s.cadres;
      // En parallèle, une fois sur trois, l'IA n°1 met à jour sa place
      if (++s.age > 2 && !recherche && suivi === s) rafraichir(s, resultat.touche, L, H);
    } else {
      const vu = await chercher(L, H);
      cadres = vu.cadres;
      if (vu.personne) resultat = await examiner(vu, L, H);
      if (sensDuTour !== tour) { occupe = false; return; }
      if (vu.personne) suivi = vu;
      afficher(resultat);
      if (!vu.personne) gros = !gros;        // personne : on essaie l'autre plan à la prochaine image
    }
    trouverPartie(resultat);
    if (voirCadres && (resultat || !gros)) dessinerCadres(cadres, resultat, L, H);
    mesurer(performance.now() - debut);
  } catch (e) { arreter(e); }
  occupe = false;
}
function arreter(e) {
  console.error(e); ia = null; vise = false;
  ecrire($('etat'), "L'IA s'est arrêtée. Recharge la page.");
}

// Met à jour la place de la personne suivie, sans faire attendre le viseur
let recherche = false;
async function rafraichir(ancien, touche, L, H) {
  recherche = true;
  try {
    const nouveau = await chercher(L, H);
    if (suivi !== ancien) return;                                   // on est passé à autre chose entre-temps
    if (nouveau.personne) suivi = nouveau;
    else if (touche && ++ancien.perdu <= 3) ancien.age = 0;         // l'IA n°1 l'a perdu, mais l'IA n°2 voit encore un corps
    else suivi = null;
  } catch (e) { arreter(e); }
  finally { recherche = false; }
}

// Quelle partie du corps ? Le visage et les cheveux, l'IA n°2 les connaît déjà. Pour le reste, on demande à l'IA n°3.
let demandeZone = false, squelette = null;
function trouverPartie(resultat) {
  if (!vise || !resultat.masque) { squelette = null; return; }
  if (resultat.tete) { zone = 'tete'; surTete = true; squelette = null; return; }
  if (surTete) { zone = null; surTete = false; }                    // on vient de quitter la tête : on attend la réponse
  if (demandeZone) return;
  demandeZone = true;
  const { gauche, haut, cote } = resultat;
  ia.zone(resultat.pourZone()).then(z => {
    if (!vise || surTete) return;                                   // le viseur a bougé entre-temps
    zone = z.zone; squelette = z.points && { points: z.points, gauche, haut, cote };
  }).catch(e => console.warn(e)).finally(() => { demandeZone = false; });
}
let surTete = false;

// Met le viseur en rouge ou en blanc selon la réponse de l'IA n°2 (ou en blanc s'il n'y a personne)
function afficher(resultat) {
  if (resultat && scan < IMAGES_SCAN) {
    if (resultat.appris) scan++;
    else if (!resultat.masque) scan = IMAGES_SCAN;       // IA n°2 absente : pas de scan possible
    vise = false;
    return;
  }
  vise = !!resultat?.touche;
  if (!vise) zone = null;
  if (resultat) methode = resultat.masque ? 'corps ' + resultat.puce : 'rectangle';
}

// IA n°1 : trouve les personnes et choisit celle qui est sous le viseur
async function chercher(L, H, source = photo.canvas, plan = gros) {
  // On lui donne un carré pris au centre
  const cote = Math.min(L, H) * (plan ? 0.5 : 1), gauche = (L - cote) / 2, haut = (H - cote) / 2, e = cote / TAILLE, bord = cote * 0.02;
  petite.drawImage(source, gauche, haut, cote, cote, 0, 0, TAILLE, TAILLE);
  // Les cadres reviennent en pixels de la petite image : on les remet en pixels de la caméra
  const cadres = (await ia.cadres(petite.getImageData(0, 0, TAILLE, TAILLE)))
    .map(k => ({ x: gauche + k.x * e, y: haut + k.y * e, l: k.l * e, h: k.h * e }));
  const coupe = k => k.x < gauche + bord || k.y < haut + bord || k.x + k.l > gauche + cote - bord || k.y + k.h > haut + cote - bord;
  // Marge négative : on prend un peu plus large que le rectangle, l'IA n°2 fera le tri
  let vises = cadresVises(cadres, L / 2, H / 2, -0.05);
  if (plan && vises.some(coupe)) vises = [];   // personne trop proche pour le gros plan : le plan large s'en occupe
  // Plusieurs personnes au même endroit : on découpe autour de la plus grande, l'IA n°2 colorie tout le monde
  const personne = vises.sort((a, b) => b.l * b.h - a.l * a.h)[0];
  return { cadres, personne, carre: { gauche, haut, cote, bord }, age: 0, perdu: 0 };
}

// IA n°2 : découpe UNE personne dans l'image nette et demande si le viseur est sur son corps
async function examiner({ personne: k, carre }, L, H, source = photo.canvas, rouge = vise) {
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
  decoupe.drawImage(source, -gauche * e, -haut * e, L * e, H * e);
  const r = await ia.corps({
    image: decoupe.getImageData(0, 0, DECOUPE, DECOUPE),
    vx: (L / 2 - gauche) * e, vy: (H / 2 - haut) * e,
    // Zone comparée : un cinquième de la largeur de la personne
    rayon: Math.max(4, Math.round(0.2 * Math.min(k.l, k.h * 0.8) * e)),
    scan: scan >= IMAGES_SCAN ? null : scan ? 'suite' : 'debut', detail: voirCadres, rouge,
  });
  ecartTenue = r.ecart ?? null;
  let touche;
  if (r.verdict === 'illisible') touche = cadresVises([k], L / 2, H / 2, 0.08).length > 0;   // IA n°2 absente : rectangle, avec 8 % retirés de chaque côté
  else touche = r.verdict === 'corps';
  // Pour l'IA n°3, on cache en gris ce qui est hors du rectangle : sinon elle peut choisir le voisin
  const pourZone = () => {
    decoupe.fillRect(0, 0, DECOUPE, DECOUPE);
    decoupe.save();
    decoupe.beginPath(); decoupe.rect((x1 - gauche) * e, (y1 - haut) * e, (x2 - x1) * e, (y2 - y1) * e); decoupe.clip();
    decoupe.drawImage(source, -gauche * e, -haut * e, L * e, H * e);
    decoupe.restore();
    return { image: decoupe.getImageData(0, 0, DECOUPE, DECOUPE), vx: (L / 2 - gauche) * e, vy: (H / 2 - haut) * e };
  };
  return { ...r, touche, gauche, haut, cote, pourZone };
}

// ---------- 3 bis. LE TIR : chaque balle est jugée sur l'image prise au moment de l'appui ----------
// Quatre images de réserve, réutilisées : l'iPhone supporte mal qu'on en crée 6 par seconde
const reserve = Array.from({ length: 4 }, () => toile(1, 1));

function photographier() {
  if (!ia || debout.matches || scan < IMAGES_SCAN || !video.videoWidth || video.readyState < 2) return null;
  const image = reserve.pop();
  if (!image) return null;                       // 4 tirs attendent déjà leur réponse : l'arme patiente
  const L = video.videoWidth, H = video.videoHeight;
  if (image.canvas.width !== L || image.canvas.height !== H) { image.canvas.width = L; image.canvas.height = H; }
  image.drawImage(video, 0, 0, L, H);
  const vu = suivi, rouge = vise;                // ce qu'on savait au moment de l'appui
  return () => juger(image.canvas, L, H, vu, rouge).finally(() => reserve.push(image));
}

async function juger(source, L, H, vu, rouge) {
  let r = null;
  if (vu) r = await examiner(vu, L, H, source, rouge);
  if (!r?.touche) {
    // Personne suivie loin du viseur (ou personne de suivie) : on la cherche sur l'image du tir
    const k = vu?.personne, dedans = k && cadresVises([k], L / 2, H / 2, -0.05).length;
    if (!dedans) for (const plan of [gros, !gros]) {
      const neuf = await chercher(L, H, source, plan);
      if (scan < IMAGES_SCAN) break;                 // scan relancé entre-temps : ne pas le polluer
      if (neuf.personne) { r = await examiner(neuf, L, H, source, rouge); break; }
    }
  }
  if (!r?.touche) return { touche: false, zone: null };
  if (r.tete) return { touche: true, zone: 'tete' };
  if (!r.masque) return { touche: true, zone: null };
  return { touche: true, zone: (await ia.zone(r.pourZone())).zone };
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
  resultat.masque.forEach((corps, i) => { if (corps) couleur.data.set([r, v, b, 130], i * 4); });
  calque.putImageData(couleur, 0, 0);
  pinceau.drawImage(calque.canvas, X(resultat.gauche), Y(resultat.haut), resultat.cote * e, resultat.cote * e);
  if (!squelette) return;
  const { points, gauche, haut, cote } = squelette;
  // Le « squelette » de l'IA n°3 : bras, jambes et torse
  const f = cote / DECOUPE * e, px = n => X(gauche) + points[n].x * f, py = n => Y(haut) + points[n].y * f;
  pinceau.strokeStyle = '#fff'; pinceau.beginPath();
  for (const [a, b] of [...BRAS, ...JAMBES, [11, 12], [12, 24], [24, 23], [23, 11]]) { pinceau.moveTo(px(a), py(a)); pinceau.lineTo(px(b), py(b)); }
  pinceau.stroke();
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

$('rescan').onclick = () => { scan = 0; suivi = null; vise = false; zone = null; remettreArme(); };

$('inverser').onclick = async () => {
  $('inverser').disabled = true;
  const avant = sens;
  sens = sens === 'user' ? 'environment' : 'user';
  try { await ouvrirCamera(); }
  catch (e) {                       // l'autre caméra ne marche pas : on revient à la précédente
    console.warn(e); sens = avant;
    await ouvrirCamera().catch(() => ecrire($('etat'), 'Caméra coupée. Recharge la page.'));
  }
  suivi = null; vise = false; zone = null; remettreArme();
  pinceau.clearRect(0, 0, dessin.width, dessin.height);
  $('inverser').disabled = false;
};

// ---------- 5. LE DÉMARRAGE ----------
// Compare la version de cette page avec celle publiée. Si elle est en retard, on recharge la nouvelle.
$('version').textContent = 'Version ' + VERSION;
// Le conseil « plein écran » ne sert que si le jeu est ouvert dans le navigateur, pas depuis son icône
$('astuce').hidden = navigator.standalone || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
fetch('version.txt', { cache: 'no-store' }).then(r => r.ok ? r.text() : VERSION).then(t => {
  const publiee = t.trim();
  if (publiee === VERSION) return;
  if (new URLSearchParams(location.search).get('v') !== publiee) location.replace('?v=' + publiee);
  else $('version').textContent = `Version ${VERSION}, mais la ${publiee} est publiée : attends quelques minutes, ou il manque des fichiers sur GitHub`;
}).catch(() => {});

$('activer').onclick = async () => {
  $('activer').disabled = true; $('message').textContent = '';
  reveillerSon();
  try { await ouvrirCamera(); }
  catch (e) { console.warn(e); $('message').textContent = expliquer(e); $('activer').disabled = false; return; }
  $('accueil').hidden = true; $('jeu').hidden = false;
  preparerArme(photographier);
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
