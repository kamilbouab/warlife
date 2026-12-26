// TENUE.JS : reconnaître les vêtements du joueur, pour ne pas confondre avec un bouclier en tissu.
// Pas d'IA ici, seulement des couleurs. On décrit un carré de tissu par ses proportions de couleurs
// (« 60 % bleu foncé, 30 % blanc, 10 % rouge »). Au scan, on retient des centaines de ces carrés.
// En jeu, on décrit le carré autour du viseur et on cherche le plus ressemblant dans la liste.
import { DECOUPE as N } from './reglages.js?v=4';

export const SEUIL = 2.0;             // écart au-delà duquel ce n'est plus la tenue (0 = identique, 6 = rien en commun)
const CASES_L = 8, CASES_AB = 24, TOTAL = CASES_L + 2 * CASES_AB;
const PAS = 8;                        // au scan, un carré tous les 8 pixels
const TAILLES = [1, 0.7];             // deux tailles de carré, pour reconnaître aussi un motif vu de plus près
let tenue = [];

// Passe de rouge-vert-bleu à luminosité (L), vert-rouge (a), bleu-jaune (b) : plus proche de ce que voit l'œil
const lineaire = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92; });
const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
function preparer(image, masque) {
  const p = image.data, lab = new Float32Array(N * N * 3);
  for (let i = 0; i < N * N; i++) {
    if (masque[i] !== 2) continue;    // seulement le tissu
    const r = lineaire[p[i * 4]], v = lineaire[p[i * 4 + 1]], b = lineaire[p[i * 4 + 2]];
    const x = f((0.412453 * r + 0.35758 * v + 0.180423 * b) / 0.950456), y0 = 0.212671 * r + 0.71516 * v + 0.072169 * b, y = f(y0);
    const z = f((0.019334 * r + 0.119193 * v + 0.950227 * b) / 1.088754);
    // Numéro de case (à virgule) dans chacun des trois histogrammes
    lab[i * 3] = borne((116 * y - 16) / 100 * CASES_L - 0.5, CASES_L);
    lab[i * 3 + 1] = borne(((500 * (x - y) + 128) / 255 - 0.4) / 0.3 * CASES_AB - 0.5, CASES_AB);
    lab[i * 3 + 2] = borne(((200 * (y - z) + 128) / 255 - 0.4) / 0.3 * CASES_AB - 0.5, CASES_AB);
  }
  return lab;
}
const borne = (v, n) => Math.max(0, Math.min(n - 1.001, v));

// Décrit le carré de côté 2 x rayon centré en (cx, cy) : la part de chaque couleur
function decrire(lab, masque, cx, cy, rayon) {
  const h = new Float32Array(TOTAL), pas = rayon > 12 ? 2 : 1;
  let n = 0;
  for (let y = Math.max(0, cy - rayon); y <= Math.min(N - 1, cy + rayon); y += pas)
    for (let x = Math.max(0, cx - rayon); x <= Math.min(N - 1, cx + rayon); x += pas) {
      const i = y * N + x;
      if (masque[i] !== 2) continue;
      n++;
      for (let d = 0, debut = 0; d < 3; debut += d++ ? CASES_AB : CASES_L) {
        const v = lab[i * 3 + d], c = v | 0;    // on partage entre deux cases voisines, pour adoucir
        h[debut + c] += 1 - (v - c); h[debut + c + 1] += v - c;
      }
    }
  if (n) for (let i = 0; i < TOTAL; i++) h[i] /= n;
  return h;
}

function ecart(h) {
  let mini = 9;
  for (const t of tenue) {
    let e = 0;
    for (let i = 0; i < TOTAL && e < mini; i++) e += Math.abs(h[i] - t[i]);
    if (e < mini) mini = e;
  }
  return mini;
}

export const oublierTenue = () => { tenue = []; };

export function apprendreTenue(image, masque, rayon) {
  const lab = preparer(image, masque);
  for (let y = PAS >> 1; y < N; y += PAS) for (let x = PAS >> 1; x < N; x += PAS)
    if (masque[y * N + x] === 2) for (const t of TAILLES) tenue.push(decrire(lab, masque, x, y, Math.max(3, Math.round(rayon * t))));
}

// Écart entre le tissu autour du viseur et la tenue. Avec « detail », efface aussi du masque le tissu étranger (pour l'affichage).
export function comparerTenue(image, masque, rayon, vx, vy, detail) {
  if (!tenue.length) return 0;
  const lab = preparer(image, masque), resultat = ecart(decrire(lab, masque, Math.round(vx), Math.round(vy), rayon));
  if (detail) {
    const G = 16, aEffacer = [];
    for (let y = 0; y < N; y += G) for (let x = 0; x < N; x += G)
      if (masque[(y + G / 2) * N + x + G / 2] === 2 && ecart(decrire(lab, masque, x + G / 2, y + G / 2, rayon)) > SEUIL) aEffacer.push([x, y]);
    for (const [x, y] of aEffacer) for (let j = y; j < y + G; j++) for (let i = x; i < x + G; i++) if (masque[j * N + i] === 2) masque[j * N + i] = 0;
  }
  return resultat;
}
