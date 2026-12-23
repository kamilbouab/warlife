// VISION.JS : trouver les personnes dans une image, et dire si le viseur est sur l'une d'elles.
// Ce fichier est utilisé à deux endroits : dans ia-worker.js (cas normal) et dans app.js.
import { FilesetResolver, ObjectDetector } from './lib/vision_bundle.js';

export const TAILLE = 320;            // l'IA lit des images carrées de 320 x 320 pixels

// Charge l'IA (environ 18 Mo la première fois, ensuite le téléphone la garde en mémoire)
export async function chargerIA() {
  const dossier = new URL('./lib/', import.meta.url).href;
  const moteur = {
    wasmLoaderPath: dossier + 'vision_wasm_module_internal.js',
    wasmBinaryPath: dossier + 'vision_wasm_module_internal.wasm',
  };
  if (typeof document !== 'undefined') {   // dans la page (sans worker), il faut charger le moteur nous-mêmes
    self.ModuleFactory = (await import(moteur.wasmLoaderPath)).default;
    delete moteur.wasmLoaderPath;
  }
  const ia = await ObjectDetector.createFromOptions(moteur, {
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

// Le viseur est toujours au centre de l'image. Est-il à l'intérieur d'un cadre ?
export function cadreVise(cadres) {
  const c = TAILLE / 2, marge = 0.08; // on enlève 8 % de chaque côté : les bords du cadre sont souvent du vide
  return cadres.find(k => c > k.x + k.l * marge && c < k.x + k.l * (1 - marge) && c > k.y && c < k.y + k.h) || null;
}
