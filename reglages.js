// REGLAGES.JS : les valeurs communes à tous les fichiers.
export const VERSION = '7';           // à changer à chaque publication (aussi dans version.txt et dans les « ?v= »)
export const TAILLE = 320;            // l'IA n°1 lit des images carrées de 320 x 320 pixels
export const DECOUPE = 256;           // l'IA n°2 lit des images carrées de 256 x 256 pixels

// ---------- L'ARME (étape 3) ----------
export const ARME = { balles: 30, rechargeMs: 2000, cadenceMs: 167 };    // 167 ms entre deux tirs = environ 6 par seconde
export const DEGATS = { tete: 70, torse: 35, bras: 21, jambes: 21 };     // base 35 : tête x2, torse x1, membres x0,6
