// ZONES.JS : quelle partie du corps est sous le viseur ?
// L'IA n°3 (silhouette.task, MediaPipe Pose) place 33 points sur le corps. On relie ces points pour former
// des segments (épaule-coude, coude-poignet, hanche-genou...) et on cherche le plus proche du viseur.
import { DECOUPE } from './reglages.js?v=7';

export const NOMS = { tete: 'Tête', torse: 'Torse', bras: 'Bras', jambes: 'Jambes' };
// Numéros des points utiles : 0 nez, 7-8 oreilles, 11-12 épaules, 13-14 coudes, 15-16 poignets, 19-20 mains, 23-24 hanches, 25-26 genoux, 27-28 chevilles, 31-32 pieds
export const BRAS = [[11, 13], [13, 15], [15, 19], [12, 14], [14, 16], [16, 20]];
export const JAMBES = [[23, 25], [25, 27], [27, 31], [24, 26], [26, 28], [28, 32]];
const TORSE = [11, 12, 24, 23];

// Distance entre un point et un segment
function versSegment(x, y, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
}
// Le point est-il à l'intérieur du torse (le quadrilatère épaules-hanches) ?
function dansTorse(x, y, p) {
  let dedans = false;
  TORSE.forEach((n, i) => {
    const a = p[n], b = p[TORSE[(i + 1) % 4]];
    if (a.y > y !== b.y > y && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) dedans = !dedans;
  });
  return dedans;
}

// p : les 33 points. Renvoie 'tete', 'torse', 'bras', 'jambes', ou null si les points ne collent pas avec le viseur.
export function trouverZone(p, x, y) {
  const milieu = (a, b) => ({ x: (p[a].x + p[b].x) / 2, y: (p[a].y + p[b].y) / 2 });
  const epaules = milieu(11, 12), hanches = milieu(23, 24), tete = milieu(7, 8);
  // Taille du joueur dans l'image : largeur d'épaules, ou hauteur du buste s'il est de profil
  const taille = Math.max(Math.hypot(p[11].x - p[12].x, p[11].y - p[12].y), 0.6 * Math.hypot(epaules.x - hanches.x, epaules.y - hanches.y), 4);
  const proche = segments => Math.min(...segments.map(([a, b]) => versSegment(x, y, p[a], p[b])));
  // Chaque distance est divisée par l'épaisseur du membre. 0 = en plein milieu, 1 = au bord.
  const scores = {
    tete: Math.min(Math.hypot(x - tete.x, y - tete.y), Math.hypot(x - p[0].x, y - p[0].y)) / (0.42 * taille),
    bras: proche(BRAS) / (0.2 * taille),
    jambes: proche(JAMBES) / (0.27 * taille),
    // Dans le torse : 0,6. Un bras passé devant le torse gagne donc seulement si on vise bien dessus.
    torse: dansTorse(x, y, p) ? 0.6 : 0.6 + Math.min(...TORSE.map((n, i) => versSegment(x, y, p[n], p[TORSE[(i + 1) % 4]]))) / (0.25 * taille),
  };
  const [zone, score] = Object.entries(scores).sort((a, b) => a[1] - b[1])[0];
  return score < 3 ? zone : null;
}

// Prépare la fonction complète : une image et la place du viseur entrent, la zone sort
export function lecteurDeZones(ia) {
  return ({ image, vx, vy }) => {
    const r = ia.detect(image), points = r.landmarks[0]?.map(p => ({ x: p.x * DECOUPE, y: p.y * DECOUPE }));
    r.close();
    return points ? { zone: trouverZone(points, vx, vy), points } : { zone: null };
  };
}
