// IA-WORKER.JS : fait tourner l'IA dans un "worker", c'est-à-dire à côté de la page.
// Sans lui, l'écran se figerait un court instant à chaque analyse.
import { chargerIA } from './vision.js';

const pret = chargerIA().then(
  detecter => { postMessage({ pret: true }); return detecter; },
  erreur => { postMessage({ erreur: String(erreur?.message || erreur) }); },
);

onmessage = async ({ data }) => {
  const detecter = await pret;
  if (!detecter) return;
  try { postMessage({ cadres: detecter(data) }); }
  catch (erreur) { postMessage({ erreur: String(erreur?.message || erreur) }); }
};
