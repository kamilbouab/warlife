// IA-WORKER.JS : fait tourner les IA dans des "workers", c'est-à-dire à côté de la page.
// Sans eux, l'écran se figerait un court instant à chaque analyse.
// Ce fichier est lancé deux fois, pour que les IA travaillent en même temps au lieu de se faire la queue :
//   « corps »    : IA n°2 seule. Elle décide du rouge ou du blanc, donc personne ne doit la faire attendre.
//   « reperage » : IA n°1 (rectangles) et IA n°3 (partie du corps).
import { chargerIA, chargerSilhouette, chargerZones } from './vision.js?v=7';

const outils = {};

async function preparer() {
  if (self.name === 'corps') {
    // Si l'IA n°2 ne charge pas, on joue quand même avec les rectangles (mais sans la protection des objets)
    outils.corps = await chargerSilhouette().catch(e => { console.warn('Silhouette indisponible, on garde les rectangles :', e); return () => ({ verdict: 'illisible' }); });
  } else {
    outils.cadres = await chargerIA();
    // Si l'IA n°3 ne charge pas, le jeu marche, mais sans dire quelle partie du corps est visée
    outils.zone = await chargerZones().catch(e => { console.warn('Zones indisponibles :', e); return () => ({ zone: null }); });
  }
  postMessage({ pret: true });
}
preparer().catch(erreur => postMessage({ erreur: String(erreur?.message || erreur) }));

onmessage = ({ data }) => {
  try { postMessage({ reponse: outils[data.quoi](data.quoi === 'cadres' ? data.image : data) }); }
  catch (erreur) { postMessage({ erreur: String(erreur?.message || erreur) }); }
};
