// VISION.JS : les IA du jeu.
//   IA n°1 (personnes.tflite)  : trouve les personnes et les entoure d'un rectangle.
//   IA n°2 (corps.tflite)      : classe chaque pixel : décor, cheveux, peau, visage, vêtements ou objet tenu (coussin, sac...).
// Ce fichier est utilisé à deux endroits : dans ia-worker.js (cas normal) et dans app.js.
import { ObjectDetector, ImageSegmenter, PoseLandmarker } from './vision_bundle.js';
import { TAILLE, DECOUPE } from './reglages.js?v=6';
import { lecteurDeZones } from './zones.js?v=6';
import { apprendreTenue, comparerTenue, oublierTenue, SEUIL } from './tenue.js?v=6';

const dossier = new URL('./', import.meta.url).href;

// Prépare le moteur qui fait tourner les IA (il en faut un neuf pour chacune)
async function moteur() {
  self.ModuleFactory = (await import(dossier + 'vision_wasm_module_internal.js')).default;
  return { wasmBinaryPath: dossier + 'vision_wasm_module_internal.wasm' };
}

// ---------- IA n°1 : LES RECTANGLES ----------
export async function chargerIA() {
  const ia = await ObjectDetector.createFromOptions(await moteur(), {
    baseOptions: { modelAssetPath: dossier + 'personnes.tflite', delegate: 'CPU' },
    runningMode: 'IMAGE',
    categoryAllowlist: ['person'],    // on ignore les chaises, les chats, etc.
    scoreThreshold: 0.4,              // sûre à 40 % minimum. Plus haut = moins d'erreurs mais plus d'oublis
    maxResults: 6,
  });
  // On renvoie une fonction simple : une image entre, une liste de cadres sort
  return image => ia.detect(image).detections.map(({ boundingBox: b }) =>
    ({ x: b.originX, y: b.originY, l: b.width, h: b.height }));
}

// Les cadres qui contiennent le point (x, y). La marge retire (ou ajoute si négative) un bord de chaque côté.
export function cadresVises(cadres, x, y, marge) {
  return cadres.filter(k => x > k.x + k.l * marge && x < k.x + k.l * (1 - marge) && y > k.y && y < k.y + k.h);
}

// ---------- IA n°2 : LE CORPS, SANS LES OBJETS ----------
// Les 6 catégories du modèle : 0 décor, 1 cheveux, 2 peau du corps, 3 peau du visage, 4 vêtements, 5 objets
const DECOR = 0, PEAU = 2, VETEMENTS = 4, OBJETS = 5;

const creer = async puce => ImageSegmenter.createFromOptions(await moteur(), {
  baseOptions: { modelAssetPath: dossier + 'corps.tflite', delegate: puce },
  runningMode: 'IMAGE',
  outputConfidenceMasks: true,        // une note de 0 à 1 par pixel, pour chaque catégorie
  outputCategoryMask: false,
});

// Pour chaque pixel : 1 ou 2 si c'est du corps, 0 si c'est du décor (mur...) ou un objet (coussin...)
function colorier(ia, image, notes) {
  const r = ia.segment(image);
  const decor = r.confidenceMasks[DECOR].getAsFloat32Array(), objets = r.confidenceMasks[OBJETS].getAsFloat32Array();
  const masque = new Uint8Array(decor.length);
  // 1 = peau du corps, 2 = tissu (vêtement... ou serviette : tenue.js tranchera), 3 = cheveux ou visage
  const tissu = r.confidenceMasks[VETEMENTS].getAsFloat32Array();
  const peau = r.confidenceMasks[PEAU].getAsFloat32Array();
  notes?.set(decor);                 // pour comparer CPU et GPU au chargement
  for (let i = 0; i < masque.length; i++) if (1 - decor[i] - objets[i] > 0.5) masque[i] = tissu[i] > 0.4 ? 2 : peau[i] > 0.4 ? 1 : 3;
  r.close();
  return masque;
}

// Un bonhomme dessiné par calcul, juste pour vérifier la puce graphique avant de jouer
function bonhomme() {
  const image = new ImageData(DECOUPE, DECOUPE);
  for (let y = 0; y < DECOUPE; y++) for (let x = 0; x < DECOUPE; x++) {
    const tete = ((x - 128) / 26) ** 2 + ((y - 70) / 34) ** 2 < 1, corps = ((x - 128) / 62) ** 2 + ((y - 215) / 110) ** 2 < 1;
    image.data.set(tete ? [214, 165, 138, 255] : corps ? [40, 60, 120, 255] : [190, 190 - y / 8, 180, 255], (y * DECOUPE + x) * 4);
  }
  return image;
}

export async function chargerSilhouette() {
  let ia = await creer('CPU'), puce = 'CPU';       // CPU = processeur : toujours fiable
  const gpu = await creer('GPU').catch(() => null); // GPU = puce graphique : souvent plus rapide, mais pas fiable partout
  if (gpu) {
    // On fait travailler les deux sur la même image : le GPU n'est gardé que s'il est d'accord et plus rapide
    let bon = false;
    try {
      const image = bonhomme();
      const essai = i => { const t = performance.now(); const notes = new Float32Array(DECOUPE * DECOUPE); colorier(i, image, notes); return { notes, ms: performance.now() - t }; };
      if (essai(gpu).ms < 3000) {                  // premier tour : toujours plus lent, on ne le compte pas
        essai(ia);
        const a = essai(ia), b = essai(gpu);
        let ecart = 0, mini = 1, maxi = 0;         // les deux doivent donner les mêmes notes, à 2 % près en moyenne
        a.notes.forEach((n, k) => { ecart += Math.abs(n - b.notes[k]) / a.notes.length; mini = Math.min(mini, n); maxi = Math.max(maxi, n); });
        bon = maxi - mini > 0.1 && ecart < 0.02 && b.ms < a.ms;
      }
    } catch (e) { console.warn('GPU écarté :', e); }
    if (bon) { ia.close(); ia = gpu; puce = 'GPU'; } else try { gpu.close(); } catch {}
  }

  // image : la personne découpée. vx, vy : où tombe le viseur dans cette découpe.
  // rayon : taille de la zone de tissu comparée. scan : on apprend la tenue. detail : on veut le masque complet à afficher.
  // rouge : le viseur était déjà rouge. On est alors un peu plus tolérant, pour qu'il ne clignote pas au bord du corps.
  return ({ image, vx, vy, rayon, scan, detail, rouge }) => {
    const masque = colorier(ia, image);
    // On regarde le pixel visé et ses 8 voisins : il en faut au moins 5 sur 9 qui soient du corps
    let nb = 0, nbTissu = 0, nbTete = 0;
    for (let y = Math.round(vy) - 1; y <= Math.round(vy) + 1; y++)
      for (let x = Math.round(vx) - 1; x <= Math.round(vx) + 1; x++)
        if (x >= 0 && y >= 0 && x < DECOUPE && y < DECOUPE) { const m = masque[y * DECOUPE + x]; nb += m > 0; nbTissu += m === 2; nbTete += m === 3; }
    let verdict = nb >= (rouge ? 3 : 5) ? 'corps' : 'vide', ecart = null;
    if (scan) {
      // Pour un scan utile, il faut voir assez de vêtements ET de peau ou de cheveux
      let tissu = 0, peau = 0;
      for (const m of masque) { tissu += m === 2; peau += m === 1 || m === 3; }
      if (scan === 'debut') oublierTenue();
      if (tissu < 2500 || peau < 300) return { verdict: 'vide', masque, puce, appris: false };
      apprendreTenue(image, masque, rayon);
      return { verdict: 'vide', masque, puce, appris: true };
    }
    if (verdict === 'corps' && nbTissu * 2 > nb) {
      ecart = comparerTenue(image, masque, rayon, vx, vy, detail);
      if (ecart > SEUIL) verdict = 'vide';        // du tissu, mais pas le sien : c'est un bouclier
    } else if (detail) comparerTenue(image, masque, rayon, vx, vy, true);
    return { verdict, ecart, masque, puce, tete: nbTete * 2 > nb };
  };
}

// ---------- IA n°3 : LES 33 POINTS DU CORPS (voir zones.js) ----------
export async function chargerZones() {
  return lecteurDeZones(await PoseLandmarker.createFromOptions(await moteur(), {
    baseOptions: { modelAssetPath: dossier + 'silhouette.task', delegate: 'CPU' },
    runningMode: 'IMAGE',
    numPoses: 1,
  }));
}
