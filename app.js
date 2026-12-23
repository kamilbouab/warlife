// APP.JS : le chef d'orchestre. Il ouvre la caméra, envoie des images à l'IA et met l'écran à jour.
import { chargerIA, cadreVise, TAILLE } from './vision.js';

const $ = id => document.getElementById(id);
const video = $('video'), dessin = $('dessin'), pinceau = dessin.getContext('2d');

// Petite image invisible qui sert à préparer ce qu'on donne à l'IA
const petite = Object.assign(document.createElement('canvas'), { width: TAILLE, height: TAILLE });
const petitPinceau = petite.getContext('2d', { willReadFrequently: true });

let analyser = null;          // fonction "analyse cette image", prête une fois l'IA chargée
let occupe = false;           // vrai pendant que l'IA travaille : on ne lui envoie pas deux images à la fois
let gros = true;              // alterne gros plan / plan large
let dernierTouche = -1e9;       // heure de la dernière image où une personne était visée
let voirCadres = false;
let durees = [], heures = []; // pour les mesures affichées en bas

// ---------- 1. LA CAMÉRA ----------
async function ouvrirCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw { name: 'PasDeCamera' };
  const flux = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, // environment = caméra arrière
  });
  video.srcObject?.getTracks().forEach(p => p.stop());
  video.srcObject = flux;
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
  try { analyser = await avecWorker(); }
  catch (e) {                 // téléphone plus ancien : même IA, mais dans la page
    console.warn('Worker indisponible, IA dans la page :', e);
    const detecter = await chargerIA();
    analyser = async image => detecter(image);
  }
}
function avecWorker() {
  return new Promise((ok, echec) => {
    const w = new Worker(new URL('./ia-worker.js', import.meta.url), { type: 'module' });
    let attente = null;
    const rate = e => { w.terminate(); const x = new Error(e); echec(x); attente?.echec(x); };
    w.onerror = e => rate(e.message || 'worker');
    w.onmessage = ({ data }) => {
      if (data.erreur) rate(data.erreur);
      else if (data.pret) ok(image => new Promise((ok, echec) => { attente = { ok, echec }; w.postMessage(image, [image.data.buffer]); }));
      else attente.ok(data.cadres);
    };
  });
}

// ---------- 3. LA BOUCLE : s'exécute à chaque rafraîchissement de l'écran ----------
function boucle() {
  requestAnimationFrame(boucle);
  if (analyser && !occupe && video.videoWidth && video.readyState >= 2) analyserUneImage();
  // On garde le rouge 0,3 s après la dernière détection, sinon il clignoterait
  const vise = performance.now() - dernierTouche < 300;
  $('viseur').classList.toggle('cible', vise);
  $('etat').classList.toggle('cible', vise);
  if (analyser) ecrire($('etat'), vise ? 'Cible !' : 'Aucune cible');
}
const ecrire = (element, texte) => { if (element.textContent !== texte) element.textContent = texte; };

async function analyserUneImage() {
  occupe = true;
  const debut = performance.now();
  // On découpe un carré au centre. Une fois sur deux en gros plan (cible loin), une fois sur deux en large (cible proche).
  gros = !gros;
  const cote = Math.min(video.videoWidth, video.videoHeight) * (gros ? 0.5 : 1);
  petitPinceau.drawImage(video, (video.videoWidth - cote) / 2, (video.videoHeight - cote) / 2, cote, cote, 0, 0, TAILLE, TAILLE);
  try {
    const cadres = await analyser(petitPinceau.getImageData(0, 0, TAILLE, TAILLE));
    if (cadreVise(cadres)) dernierTouche = performance.now();
    if (voirCadres && !gros) dessinerCadres(cadres, cote);
    mesurer(performance.now() - debut);
  } catch (e) {
    console.error(e); analyser = null;
    ecrire($('etat'), "L'IA s'est arrêtée. Recharge la page.");
  }
  occupe = false;
}

// ---------- 4. LES AIDES POUR LE TEST ----------
function dessinerCadres(cadres, cote) {
  const L = dessin.width = innerWidth, H = dessin.height = innerHeight;
  // Passage des pixels de la petite image aux pixels de l'écran
  const e = Math.max(L / video.videoWidth, H / video.videoHeight) * cote / TAILLE;
  pinceau.lineWidth = 3;
  for (const k of cadres) {
    pinceau.strokeStyle = cadreVise([k]) ? '#ff3b2f' : '#e6d9b4';
    pinceau.strokeRect(L / 2 + (k.x - TAILLE / 2) * e, H / 2 + (k.y - TAILLE / 2) * e, k.l * e, k.h * e);
  }
}
function mesurer(ms) {
  const t = performance.now();
  durees = [...durees, ms].slice(-20);
  heures = [...heures, t].filter(h => t - h < 2000);
  if (heures.length % 5 === 0) ecrire($('mesures'), `${Math.round(heures.length / 2)} analyses/s · ${Math.round(durees.reduce((a, b) => a + b) / durees.length)} ms`);
}
$('cadres').onclick = () => {
  voirCadres = !voirCadres;
  $('cadres').setAttribute('aria-pressed', voirCadres);
  $('cadres').textContent = voirCadres ? 'Cacher les cadres' : 'Voir les cadres';
  pinceau.clearRect(0, 0, dessin.width, dessin.height);
};

// ---------- 5. LE DÉMARRAGE ----------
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
