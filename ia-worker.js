// IA-WORKER.JS : fait tourner les IA dans un "worker", c'est-à-dire à côté de la page.
// Sans lui, l'écran se figerait un court instant à chaque analyse.
import { chargerIA, chargerSilhouette } from './vision.js?v=4';

let detecter = null, silhouette = null;

async function preparer() {
  detecter = await chargerIA();
  // Si l'IA n°2 ne charge pas, on joue quand même avec les rectangles (mais sans la protection des objets)
  try { silhouette = await chargerSilhouette(); }
  catch (erreur) { console.warn('Silhouette indisponible, on garde les rectangles :', erreur); }
  postMessage({ pret: true });
}
preparer().catch(erreur => postMessage({ erreur: String(erreur?.message || erreur) }));

// La page demande soit « trouve les personnes » (cadres), soit « détaille celle-ci » (corps)
onmessage = ({ data }) => {
  try {
    if (data.quoi === 'cadres') postMessage({ reponse: detecter(data.image) });
    else postMessage({ reponse: silhouette ? silhouette(data) : { verdict: 'illisible' } });
  } catch (erreur) { postMessage({ erreur: String(erreur?.message || erreur) }); }
};
