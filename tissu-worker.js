// TISSU-WORKER.JS : l'IA n°3 (RF-DETR). Elle sépare une personne du tissu qu'elle tient (serviette, oreiller, couverture).
// L'IA n°2 ne sait pas le faire : pour elle, tout tissu est un vêtement.
// Elle est lourde, donc elle tourne dans son propre worker, et on ne l'appelle que si le viseur est sur du tissu.
import * as ort from './ort.js';

const dossier = new URL('./', import.meta.url).href;
const COTE = 312;                     // elle lit des images de 312 x 312 pixels
const MOYENNE = [0.485, 0.456, 0.406], ECART = [0.229, 0.224, 0.225];   // réglages de couleurs imposés par le modèle
let session = null, puce = '';

// Télécharge un fichier compressé (coupé en morceaux, car GitHub refuse plus de 25 Mo par fichier) et le décompresse
async function telecharger(...noms) {
  const morceaux = await Promise.all(noms.map(async nom => {
    const r = await fetch(dossier + nom);
    if (!r.ok) throw new Error(nom + ' introuvable');
    return r.blob();
  }));
  return new Response(new Blob(morceaux).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

async function analyser(image) {
  const p = image.data, n = COTE * COTE, x = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = (p[i * 4 + c] / 255 - MOYENNE[c]) / ECART[c];
  const r = await session.run({ pixel_values: new ort.Tensor('float32', x, [1, 3, COTE, COTE]) });
  const notes = r.logits.data, formes = r.pred_masks.data, [, nb, h, l] = r.pred_masks.dims, classes = r.logits.dims[2];
  if (!notes.every(Number.isFinite)) throw new Error('résultat illisible');
  // Elle propose 100 formes. On garde celles qui sont une personne (catégorie 1) à plus de 40 %
  const masque = new Uint8Array(h * l);
  for (let q = 0; q < nb; q++) {
    if (1 / (1 + Math.exp(-notes[q * classes + 1])) < 0.4) continue;
    for (let i = 0; i < h * l; i++) if (formes[q * h * l + i] > 0) masque[i] = 1;
  }
  return { masque, l, h };
}

async function preparer() {
  const [moteur, modele] = await Promise.all([telecharger('ort-moteur.bin'), telecharger('tissu-1.bin', 'tissu-2.bin')]);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { mjs: dossier + 'ort-moteur.js' };
  ort.env.wasm.wasmBinary = moteur;
  const essai = new ImageData(COTE, COTE);
  essai.data.fill(128);
  // Puce graphique d'abord (WebGPU, bien plus rapide), sinon processeur
  for (const choix of ['webgpu', 'wasm']) {
    try {
      if (choix === 'webgpu' && !(await navigator.gpu?.requestAdapter())) continue;
      session = await ort.InferenceSession.create(new Uint8Array(modele), { executionProviders: [choix] });
      puce = choix === 'webgpu' ? 'GPU' : 'CPU';
      await analyser(essai);          // premier tour pour rien : il est toujours plus lent
      return postMessage({ pret: true, puce });
    } catch (e) { console.warn('IA tissu,', choix, 'écarté :', e); session = null; }
  }
  throw new Error('aucune puce ne convient');
}

preparer().catch(e => postMessage({ erreur: String(e?.message || e) }));
onmessage = async ({ data }) => {
  try { postMessage({ reponse: await analyser(data.image) }); }
  catch (e) { postMessage({ erreur: String(e?.message || e) }); }
};
