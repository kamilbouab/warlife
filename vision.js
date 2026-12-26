// VISION.JS : les deux IA du jeu.
//   IA n°1 (personnes.tflite)  : trouve les personnes et les entoure d'un rectangle.
//   IA n°2 (silhouette.task)   : sur UNE personne, dit quels pixels sont du corps et place 33 points (nez, épaules, genoux...).
// Ce fichier est utilisé à deux endroits : dans ia-worker.js (cas normal) et dans app.js.
import { ObjectDetector, PoseLandmarker } from './vision_bundle.js';

export const TAILLE = 320;            // l'IA n°1 lit des images carrées de 320 x 320 pixels
export const DECOUPE = 256;           // l'IA n°2 lit des images carrées de 256 x 256 pixels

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

// ---------- IA n°2 : LA SILHOUETTE ----------
export async function chargerSilhouette() {
  const ia = await PoseLandmarker.createFromOptions(await moteur(), {
    baseOptions: { modelAssetPath: dossier + 'silhouette.task', delegate: 'CPU' },
    runningMode: 'IMAGE',
    numPoses: 1,
    outputSegmentationMasks: true,    // on veut le contour, pas seulement les points
  });
  // image : la personne découpée. vx, vy : où tombe le viseur dans cette découpe. aire : surface du rectangle (en pixels).
  return ({ image, vx, vy, aire }) => {
    const r = ia.detect(image);
    if (!r.landmarks.length) { r.close(); return { verdict: 'illisible' }; }
    // Pour chaque pixel, l'IA donne une note de 0 (décor) à 1 (corps). On coupe à 0,5.
    const notes = r.segmentationMasks[0].getAsFloat32Array();
    const masque = new Uint8Array(notes.length);
    let surface = 0;
    for (let i = 0; i < notes.length; i++) if (notes[i] > 0.5) { masque[i] = 1; surface++; }
    const points = r.landmarks[0].map(p => ({ x: p.x * DECOUPE, y: p.y * DECOUPE, sur: p.visibility }));
    r.close();
    if (surface < aire * 0.08) return { verdict: 'illisible' };   // presque rien de colorié : on ne s'y fie pas
    // Le viseur touche si le pixel visé, ou un de ses voisins, est du corps
    let touche = false;
    for (let y = Math.round(vy) - 1; y <= Math.round(vy) + 1; y++)
      for (let x = Math.round(vx) - 1; x <= Math.round(vx) + 1; x++)
        if (x >= 0 && y >= 0 && x < DECOUPE && y < DECOUPE && masque[y * DECOUPE + x]) touche = true;
    return { verdict: touche ? 'corps' : 'vide', masque, points };
  };
}
