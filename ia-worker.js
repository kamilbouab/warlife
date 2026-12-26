// IA-WORKER.JS : fait tourner les IA dans un "worker", c'est-à-dire à côté de la page.
// Sans lui, l'écran se figerait un court instant à chaque analyse.
import { chargerIA, chargerSilhouette } from './vision.js';

let detecter = null, silhouette = null;

chargerIA().then(
  ia => {
    detecter = ia;
    postMessage({ pret: true });          // on peut déjà jouer avec les rectangles...
    return chargerSilhouette().then(      // ...pendant que la silhouette charge
      ia2 => { silhouette = ia2; },
      erreur => console.warn('Silhouette indisponible, on garde les rectangles :', erreur));
  },
  erreur => postMessage({ erreur: String(erreur?.message || erreur) }),
);

// La page demande soit « trouve les personnes » (cadres), soit « détaille celle-ci » (corps)
onmessage = ({ data }) => {
  try {
    if (data.quoi === 'cadres') postMessage({ reponse: detecter(data.image) });
    else postMessage({ reponse: silhouette ? silhouette(data) : { verdict: 'illisible' } });
  } catch (erreur) { postMessage({ erreur: String(erreur?.message || erreur) }); }
};
