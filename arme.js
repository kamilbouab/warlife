// ARME.JS : le fusil. Les boutons, les balles, le rechargement, les sons et l'affichage des dégâts.
// Ce fichier ne sait RIEN de la caméra ni des IA : app.js lui donne deux fonctions.
//   photographier() : garde l'image du moment et renvoie « juger », ou null si on ne peut pas tirer
//   juger()         : répond plus tard { touche, zone } après analyse de CETTE image
import { ARME, DEGATS } from './reglages.js?v=6';
import { NOMS } from './zones.js?v=6';

const $ = id => document.getElementById(id);
let balles = ARME.balles;
let recharge = null;       // minuterie du rechargement en cours
let rafale = null;         // minuterie du tir automatique (doigt appuyé)
let dernierTir = 0;
let partie = 0;            // change à chaque remise à zéro : les réponses en retard sont alors ignorées
let photographier = () => null;

// ---------- LES SONS, fabriqués par calcul (aucun fichier) ----------
let audio = null, bruit = null;
// L'iPhone n'autorise le son qu'après un appui du joueur : on appelle cette fonction à chaque appui
export function reveillerSon() {
  const Contexte = window.AudioContext || window.webkitAudioContext;
  if (!Contexte) return;
  if (!audio) {
    audio = new Contexte();
    bruit = audio.createBuffer(1, audio.sampleRate * 0.2, audio.sampleRate);       // 0,2 s de « chhh »
    const s = bruit.getChannelData(0);
    for (let i = 0; i < s.length; i++) s[i] = (Math.random() * 2 - 1) * (1 - i / s.length) ** 3;
  }
  if (audio.state !== 'running') audio.resume().catch(() => {});
}
// Un bip : sa hauteur (Hz), son départ et sa durée (secondes)
function bip(hauteur, depart, duree, force = 0.25, forme = 'square') {
  if (!audio) return;
  const t = audio.currentTime + depart, o = audio.createOscillator(), v = audio.createGain();
  o.type = forme; o.frequency.value = hauteur;
  v.gain.setValueAtTime(force, t); v.gain.exponentialRampToValueAtTime(0.001, t + duree);
  o.connect(v).connect(audio.destination); o.start(t); o.stop(t + duree);
}
const SONS = {
  tir() {                                  // un souffle filtré + un coup grave
    if (!audio) return;
    const s = audio.createBufferSource(), f = audio.createBiquadFilter(), v = audio.createGain();
    s.buffer = bruit; f.type = 'lowpass'; f.frequency.value = 2200; v.gain.value = 0.6;
    s.connect(f).connect(v).connect(audio.destination); s.start();
    bip(90, 0, 0.09, 0.5, 'sine');
  },
  touche: () => bip(880, 0.03, 0.07),
  tete: () => { bip(1320, 0.03, 0.06); bip(1760, 0.1, 0.1); },
  vide: () => bip(160, 0, 0.04, 0.2),
  recharge: () => { bip(300, 0, 0.05); bip(220, 0.15, 0.05); },
  pret: () => bip(520, 0, 0.08),
};

// ---------- L'AFFICHAGE ----------
function compteur() {
  $('balles').textContent = recharge ? 'Recharge…' : balles ? `${balles} / ${ARME.balles}` : 'Vide : recharge';
  $('balles').classList.toggle('bas', !recharge && balles <= 5);
}
let effacer = null;
function annoncer(texte, genre) {
  const d = $('degats');
  d.textContent = texte; d.className = genre;
  clearTimeout(effacer); effacer = setTimeout(() => { d.textContent = ''; }, 600);
}

// ---------- LE TIR ----------
function tirer(auto) {      // auto : appel de la rafale, déjà réglée à la bonne cadence
  if (recharge) return;
  const maintenant = performance.now();
  if (!auto && maintenant - dernierTir < ARME.cadenceMs) return;  // même en tapotant, pas plus vite que la cadence
  if (!balles) { dernierTir = maintenant; SONS.vide(); return; }
  const juger = photographier();                                // l'image de CET instant
  if (!juger) return;                                           // scan pas fini, ou IA débordée : la balle reste
  dernierTir = maintenant;
  balles--; compteur(); SONS.tir();
  $('viseur').classList.add('recul'); setTimeout(() => $('viseur').classList.remove('recul'), 70);
  const duTir = partie;
  juger().then(({ touche, zone }) => {
    if (duTir !== partie) return;
    if (!touche) return annoncer('Raté', 'rate');
    // Corps touché mais partie inconnue : on compte les dégâts les plus faibles
    const points = DEGATS[zone] ?? DEGATS.bras;
    annoncer(`${NOMS[zone] || 'Touché'}  −${points}`, zone === 'tete' ? 'tete' : 'touche');
    zone === 'tete' ? SONS.tete() : SONS.touche();
  }).catch(e => console.warn('Tir non jugé :', e));
}

function lacher() { clearInterval(rafale); rafale = null; $('tirer').classList.remove('appuye'); }
function recharger() {
  if (recharge || balles === ARME.balles) return;
  SONS.recharge();
  recharge = setTimeout(() => { recharge = null; balles = ARME.balles; compteur(); SONS.pret(); }, ARME.rechargeMs);
  compteur();
}
// Chargeur plein, rien en cours (après « Refaire le scan » ou « Inverser »)
export function remettreArme() {
  partie++; lacher(); clearTimeout(recharge); recharge = null; balles = ARME.balles;
  clearTimeout(effacer); $('degats').textContent = ''; compteur();
}

export function preparerArme(fonction) {
  photographier = fonction;
  // « pointerdown » et pas « click » : sur iPhone, un 2e doigt ne déclenche pas de « click »
  const appui = (bouton, action) => bouton.addEventListener('pointerdown', e => { e.preventDefault(); reveillerSon(); action(e); });
  appui($('tirer'), e => {
    lacher();
    try { $('tirer').setPointerCapture(e.pointerId); } catch {}   // le tir continue si le doigt glisse un peu
    $('tirer').classList.add('appuye');
    tirer(); rafale = setInterval(() => tirer(true), ARME.cadenceMs);
  });
  for (const fin of ['pointerup', 'pointercancel', 'lostpointercapture']) $('tirer').addEventListener(fin, lacher);
  appui($('recharger'), recharger);
  appui($('viser'), () => {
    const zoom = $('jeu').classList.toggle('zoom');
    $('viser').setAttribute('aria-pressed', zoom);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) lacher(); });
  matchMedia('(orientation: portrait)').addEventListener('change', lacher);   // téléphone tourné : la rafale s'arrête
  addEventListener('contextmenu', e => e.preventDefault());     // pas de menu quand on garde le doigt appuyé
  compteur();
}
