// SUIVI — fonction serveur unique (lot 1, bloc « Étude », lot « pont 1 » : reprise des relevés de mails déposés dans le Drive ;
// 20/12/2026 : pièces attendues et liste du matin, bloc B de la ronde de nuit — voir pieces.js et sql/suivi-9.sql).
// Pièces : GET ?action=matin|relances_clients ; POST piece_ajouter|piece_demandee|piece_relancee|piece_recue|piece_modifier|piece_retirer
// |piece_destinataire|reglage_robot (lot 2 : écran « Relances clients », sql/suivi-10.sql)
// |piece_details|piece_appel (lot 3 : fiche de rappel de la DIA, sql/suivi-11.sql)
// GET ?action=communes ; POST commune_enregistrer|commune_retirer (lot 4 : communes particulières, sql/suivi-12.sql)
// GET ?action=dossiers_moneta (clé MONETA_CLE, lecture seule, pour les actes en cours de MONETA)
// POST reglage_assistante|piece_reponse_safer (lot 5 : permis, agence, SAFER, SRU, état civil ; assistante de l'équipe — pas de SQL)
// GET  /api/suivi?action=etat|liste|dossier&id=…|collaborateurs|releves_repris|a_rattacher|propositions|propositions_reprises|arbitrages|arbitrages_repris
// POST /api/suivi  { action: creer|modifier|etape|delai_reporter|importer_collaborateurs|note|rappel|rappel_fait|rappel_reporter|echeance|echeance_faite|echeance_retirer|deposer|supprimer|releves|mail_rattacher|mail_ignorer|propositions|proposition_ecarter|proposition_fusionner|arbitrages|arbitrage_repondre|arbitrage_appliquer, … }
// Accès : en-tête x-suivi-code comparé à la variable SUIVI_CODE_ADMIN (JFD seul).
// Lecture des réponses aux arbitrages par Claude : GET ?action=arbitrages_claude&lecture=… (ou en-tête x-suivi-lecture),
// comparé à la variable SUIVI_CODE_LECTURE ; lecture seule, rien d'autre n'est accessible avec cette clé.
'use strict';
const crypto = require('crypto');
const cal = require('../calendrier.js');
const types = require('../types.js');
const pont = require('../releves.js');
const props = require('../propositions.js');
const arb = require('../arbitrages.js');
const P = require('../pieces.js');

let sqlInjecte = null; // pour les essais
function db() {
  if (sqlInjecte) return sqlInjecte;
  const { neon } = require('@neondatabase/serverless');
  return neon(process.env.DATABASE_URL);
}

const ETAPES = ['en_cours', 'avant_contrat', 'signe', 'abandonne', 'clos'];
const MOTIFS_CLOTURE = ['Simple demande de renseignement'];   /* + « Autre », avec le contexte en saisie libre */
const MOTIFS_ABANDON = ['Rétractation', 'Condition suspensive non réalisée', 'Refus de prêt', 'Vente à un tiers'];
const GRACE_JOURS = 30;
const LIBELLES_ECHEANCE = ['Levée des conditions suspensives', 'Obtention du prêt', 'Date butoir de réitération'];

function codeValide(recu, variable) {
  const attendu = process.env[variable || 'SUIVI_CODE_ADMIN'] || '';
  if (!attendu || typeof recu !== 'string') return false;
  const a = crypto.createHash('sha256').update(recu).digest();
  const b = crypto.createHash('sha256').update(attendu).digest();
  return crypto.timingSafeEqual(a, b);
}
function texte(v, max) {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max || 300) : null;
}
function date(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) ? v : null; }
function adresses(v) {
  const liste = Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/);
  const ok = liste.map(x => String(x).trim().toLowerCase()).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  return [...new Set(ok)].slice(0, 50);
}
// Répartition des adresses : correspondants d'un côté, étude de l'autre (21/10/2026)
function repartir(liste) {
  const tiers = [], etude = [];
  adresses(liste).forEach(a => { if (types.estEtude(a)) etude.push(a); else if (a !== types.MOI) tiers.push(a); });
  return { tiers, etude };
}
function nomOutlook(d) {
  const p1 = (d.partie1 || '').toUpperCase(), p2 = (d.partie2 || '').toUpperCase();
  return [d.numero, p2 ? p1 + ' / ' + p2 : p1].filter(Boolean).join(' ');
}
function erreur(res, code, message) { res.status(code).json({ erreur: message }); }
const libelle = { en_cours: 'En cours', avant_contrat: 'Avant-contrat', signe: 'Signé', abandonne: 'Abandonné', clos: 'Clos' };
const fr = s => s.split('-').reverse().join('/');

// Un mail déposé : on n'en garde que l'objet, l'expéditeur et la date (jamais le texte)
function ligneMail(m) {
  const objet = texte(m && m.objet, 300) || '(sans objet)';
  const de = texte(m && m.expediteur, 200);
  const d = date(m && m.date);
  return { texte: 'Mail déposé' + (de ? ' — de ' + de : '') + (d ? ', du ' + fr(d) : '') + ' : « ' + objet + ' »', jour: d };
}

const PREFIXE_NEGOCIE = 'Négocié : ';   // MONETA 3.32
async function evenement(sql, id, nature, txt, jour) {
  await sql`INSERT INTO suivi_evenement (dossier_id, nature, texte, date_evt) VALUES (${id}, ${nature}, ${txt}, ${jour})`;
}

async function liste(sql, jour) {
  // Retrait des fiches classées depuis plus de deux ans (les mails restent dans Outlook)
  const limite = (+jour.slice(0, 4) - 2) + jour.slice(4);
  await sql`DELETE FROM suivi_dossier WHERE classe_le IS NOT NULL AND classe_le <= ${limite}`;
  const dossiers = await sql`
    SELECT d.*,
      (SELECT count(*)::int FROM suivi_rappel r WHERE r.dossier_id = d.id AND r.fait_le IS NULL) AS rappels_ouverts,
      (SELECT count(*)::int FROM suivi_rappel r WHERE r.dossier_id = d.id AND r.fait_le IS NULL AND r.echeance <= ${jour}) AS rappels_echus,
      (SELECT max(e.date_evt) FROM suivi_evenement e WHERE e.dossier_id = d.id AND e.nature <> 'creation') AS dernier_evt,
      (SELECT min(x.echeance) FROM suivi_echeance x WHERE x.dossier_id = d.id AND x.faite_le IS NULL) AS prochaine_echeance
    FROM suivi_dossier d ORDER BY d.signature_prevue NULLS FIRST, d.id`;
  const rappels = await sql`
    SELECT r.id, r.dossier_id, r.texte, r.echeance, d.intitule
    FROM suivi_rappel r JOIN suivi_dossier d ON d.id = r.dossier_id
    WHERE r.fait_le IS NULL AND r.echeance <= ${jour} ORDER BY r.echeance, r.id`;
  // échéances de l'acte à moins de 15 jours, ou dépassées
  const horizon = cal.decaler(jour, 15);
  const echeances = await sql`
    SELECT x.id, x.dossier_id, x.libelle, x.echeance, d.intitule
    FROM suivi_echeance x JOIN suivi_dossier d ON d.id = x.dossier_id
    WHERE x.faite_le IS NULL AND x.echeance <= ${horizon} AND d.etape <> 'abandonne' AND d.signature_le IS NULL
    ORDER BY x.echeance, x.id`;
  return { dossiers: dossiers.map(d => ({ ...versChaines(d), nom_outlook: nomOutlook(d) })), rappels_echus: rappels.map(versChaines), echeances_proches: echeances.map(versChaines) };
}

// Les dates renvoyées par la base deviennent des chaînes AAAA-MM-JJ
// Liste du matin (bloc B, 20/12/2026) : ce que la ronde de nuit prépare pour 7 h 30.
// Une ligne par pièce en souffrance, rangée par collaborateur (bloc « Étude » : adresses qui reçoivent les relances,
// à défaut les collaborateurs du dossier) ; la synthèse du notaire reprend tout.
async function matin(sql, jour) {
  const lignes = await sql`
    SELECT p.*, d.intitule, d.numero, d.partie1, d.partie2, d.signature_prevue, d.signature_le, d.etude, d.etude_relances, d.etape
    FROM suivi_piece p JOIN suivi_dossier d ON d.id = p.dossier_id
    WHERE p.recue_le IS NULL AND d.signature_le IS NULL AND d.etape NOT IN ('abandonne', 'clos')
      AND (d.classe_le IS NULL OR d.classe_le > ${jour})
    ORDER BY d.signature_prevue NULLS LAST, d.intitule, p.id`;
  const ouvre = cal.estOuvre(jour);
  const envois = [], taches = [], enAttente = [];
  // Communes particulières (lot 4) : consultées avant toute relance d'urbanisme ; absentes si suivi-12.sql n'a pas été exécuté
  let communes = {};
  try { for (const c of await sql`SELECT * FROM suivi_commune`) communes[c.cle] = c; } catch (e) { communes = {}; }
  // Assistante de l'équipe (lot 5) : reçoit les vérifications à faire dans le logiciel métier (SAFER, état civil)
  let assistante = null;
  try { const [r] = await sql`SELECT valeur FROM suivi_reglage WHERE cle = 'assistante'`; assistante = (r && r.valeur) || null; } catch (e) { assistante = null; }
  const pourAssistante = assistante || '(assistante non réglée)';
  for (const l of lignes.map(versChaines)) {
    const dossier = { id: l.dossier_id, intitule: l.intitule, numero: l.numero, signature_prevue: l.signature_prevue, signature_le: l.signature_le };
    const s = P.situation(l, dossier, jour, cal.estOuvre), n = P.nature(l.nature);
    const collab = (l.etude_relances && l.etude_relances.length ? l.etude_relances : (l.etude || []).filter(a => !types.estPartagee(a)));
    const base = { piece_id: l.id, dossier_id: l.dossier_id, intitule: l.intitule, numero: l.numero, nature: n.id, piece: l.libelle || n.nom,
      aupres: l.aupres, demandee_le: l.demandee_le, nb_relances: l.nb_relances, derniere_relance: l.derniere_relance,
      signature_prevue: l.signature_prevue, collaborateurs: collab, prochaine: s.prochaine || null, mode: s.mode };
    // DIA : fin du délai de deux mois, et alerte si la signature prévue tombe avant (lot 3)
    if (n.id === 'dia') {
      const cm = (l.details || {}).commune ? communes[P.cleCommune(l.details.commune)] : null;
      if (cm && cm.titulaire_dpu) base.titulaire = cm.titulaire_dpu + (cm.titulaire_contact ? ' — ' + cm.titulaire_contact : '');
      base.fin_delai = P.finDelaiDIA((l.details || {}).recue_mairie_le);
      base.alerte_signature = !!(base.fin_delai && l.signature_prevue && l.signature_prevue <= base.fin_delai);
    }
    // Pièces de l'agence : indispensables pour signer ; ORANGE si elles manquent à l'approche de la signature
    if (n.avantSignature && l.signature_prevue && !l.signature_le) {
      const reste = Math.round((Date.parse(l.signature_prevue) - Date.parse(jour)) / 86400000);
      if (reste >= 0 && reste < P.SEUIL_PROCHE) taches.push({ ...base, tache: 'alerte', orange: true,
        texte: 'Pièce indispensable pour signer, toujours manquante : ' + base.piece + ' — signature prévue le ' + fr(l.signature_prevue) });
    }
    // Notification SRU : pas de relance ; une fois la fin du délai passée, vérifier l'absence de rétractation
    if (n.sru) {
      const pres = (l.details || {}).presentee_le;
      base.fin_delai = P.finDelaiSRU(pres, cal.estOuvre);
      if (base.fin_delai && jour > base.fin_delai) taches.push({ ...base, tache: 'sru',
        texte: 'Délai de rétractation expiré le ' + fr(base.fin_delai) + ' : vérifier l’absence de rétractation, puis cocher « Reçue »' });
      else if (base.fin_delai) enAttente.push(base);
      continue;
    }
    if (s.etat === 'a_verifier' || (n.relance === 'safer' && s.verifier)) {
      // vérification dans le logiciel métier, confiée à l'assistante
      taches.push({ ...base, tache: 'verifier', pour: pourAssistante, mail_safer: s.mail_safer || null,
        texte: n.relance === 'safer'
          ? (s.mail_safer ? 'Mail de la SAFER reçu le ' + fr(s.mail_safer) + ' : ' : '') + 'vérifier dans le logiciel métier la réponse de la SAFER, puis indiquer « préemption » ou « pas de préemption »'
          : 'Vérifier dans le logiciel métier l’arrivée de : ' + base.piece + ', puis cocher « Reçue »' });
      if (s.etat !== 'a_relancer') continue;
    }
    if (n.relance === 'safer' && s.etat === 'a_relancer') {
      taches.push({ ...base, tache: 'relance_safer', message: P.texteRelanceSafer(l, dossier),
        texte: 'SAFER sans réponse enregistrée à ' + P.RELANCE_SAFER + ' jours : vérifier d’abord le logiciel métier, puis envoyer la relance préparée' });
      continue;
    }
    if (s.etat === 'a_demander') {
      // pièce attendue, jamais demandée : la demande revient toujours au collaborateur (pièces payantes, état hypothécaire…)
      taches.push({ ...base, tache: 'demander', texte: 'Demander : ' + base.piece + (l.aupres ? ' (' + l.aupres + ')' : '') });
    } else if (s.etat === 'a_relancer') {
      const commune = (l.details || {}).commune ? communes[P.cleCommune(l.details.commune)] : null;
      const consigne = n.commune ? P.consigneUrbanisme(commune) : null;
      if (n.commune && commune && (commune.urba_en_ligne || commune.sans_cu)) {
        // pas de courriel : la relance revient au collaborateur, avec la consigne de la commune
        taches.push({ ...base, tache: 'relance', commune: commune.nom, consigne, texte: 'Relancer (commune particulière : ' + commune.nom + ') : ' + base.piece });
      } else if (s.mode === 'auto') envois.push({ ...base, consigne, message: P.texteRelance(l, dossier) });
      else if (s.mode === 'client') taches.push({ ...base, tache: 'relance_client', texte: 'Relancer le client : ' + base.piece + ' — message préparé à valider' });
      else if (s.mode === 'telephone') taches.push({ ...base, tache: 'telephone', texte: 'Appeler pour relancer : ' + base.piece + (l.aupres ? ' (' + l.aupres + ')' : '') });
      else taches.push({ ...base, tache: 'relance', texte: 'Relancer : ' + base.piece + (l.aupres ? ' (' + l.aupres + ')' : '') });
    } else if (s.etat === 'attente') enAttente.push(base);
  }
  // rangement par collaborateur
  const parCollab = {};
  for (const t of taches) {
    const qui = t.pour ? [t.pour] : (t.collaborateurs.length ? t.collaborateurs : ['(aucun collaborateur désigné)']);
    for (const a of qui) (parCollab[a] = parCollab[a] || []).push(t);
  }
  // Réponses SAFER enregistrées par l'assistante depuis 3 jours : retournées au collaborateur
  const recentes = await sql`
    SELECT p.id, p.dossier_id, p.recue_le, p.details, d.intitule, d.numero, d.etude, d.etude_relances
    FROM suivi_piece p JOIN suivi_dossier d ON d.id = p.dossier_id
    WHERE p.nature = 'safer' AND p.recue_le IS NOT NULL AND p.recue_le >= ${jour}::date - 3`;
  for (const r of recentes.map(versChaines)) {
    const rep = (r.details || {}).reponse_safer;
    const collab = (r.etude_relances && r.etude_relances.length ? r.etude_relances : (r.etude || []).filter(a => !types.estPartagee(a)));
    const t = { piece_id: r.id, dossier_id: r.dossier_id, intitule: r.intitule, numero: r.numero, nature: 'safer', collaborateurs: collab, tache: 'info',
      orange: rep === 'preemption', texte: 'Réponse de la SAFER enregistrée le ' + fr(r.recue_le) + ' : ' + (rep === 'preemption' ? 'PRÉEMPTION' : 'pas de préemption') };
    for (const a of (collab.length ? collab : ['(aucun collaborateur désigné)'])) (parCollab[a] = parCollab[a] || []).push(t);
    taches.push(t);
  }
  return { aujourdhui: jour, jour_ouvre: ouvre, envois, taches, par_collaborateur: parCollab, en_attente: enAttente, assistante,
    boite_automate: false,   // pas encore créée (Septeo) : rien ne part seul ; les envois sont présentés pour mémoire
    rythme: { delai: P.DELAI, delai_proche: P.DELAI_PROCHE, seuil_proche: P.SEUIL_PROCHE } };
}

// Relances clients (lot 2, 20/12/2026) : pièces « client » arrivées à échéance de relance, regroupées par dossier et
// par adresse du client ; le message est préparé, le collaborateur le relit et l'envoie lui-même depuis Outlook.
// L'écran sert aussi le week-end (le collaborateur agit à la main) : l'échéance ne tient pas compte des jours ouvrés.
async function relancesClients(sql, jour) {
  const lignes = await sql`
    SELECT p.*, d.intitule, d.numero, d.signature_prevue, d.signature_le, d.adresses, d.etude, d.etude_relances
    FROM suivi_piece p JOIN suivi_dossier d ON d.id = p.dossier_id
    WHERE p.recue_le IS NULL AND p.demandee_le IS NOT NULL AND d.signature_le IS NULL AND d.etape NOT IN ('abandonne', 'clos')
      AND (d.classe_le IS NULL OR d.classe_le > ${jour})
    ORDER BY d.intitule, p.id`;
  const fiches = {};
  for (const l of lignes.map(versChaines)) {
    const n = P.nature(l.nature);
    if (n.relance !== 'client') continue;
    const dossier = { id: l.dossier_id, intitule: l.intitule, numero: l.numero, signature_prevue: l.signature_prevue, signature_le: l.signature_le };
    const s = P.situation(l, dossier, jour, null);
    if (s.etat !== 'a_relancer') continue;
    const cle = l.dossier_id + '|' + (l.destinataire || '');
    if (!fiches[cle]) fiches[cle] = { dossier, destinataire: l.destinataire || null, adresses_dossier: l.adresses || [],
      collaborateurs: (l.etude_relances && l.etude_relances.length ? l.etude_relances : (l.etude || []).filter(a => !types.estPartagee(a))), pieces: [] };
    fiches[cle].pieces.push({ id: l.id, nature: n.id, piece: l.libelle || n.nom, libelle: l.libelle, demandee_le: l.demandee_le,
      nb_relances: l.nb_relances, derniere_relance: l.derniere_relance, retard: s.retard });
  }
  const liste = Object.values(fiches).map(f => ({ ...f, message: P.texteRelanceClient(f.pieces.map(p => ({ ...p })), f.dossier) }));
  let robot = null;
  const [r] = await sql`SELECT valeur FROM suivi_reglage WHERE cle = 'robot'`;
  if (r) robot = r.valeur || null;
  return { aujourdhui: jour, fiches: liste, robot };
}

// Dossiers en cours vus par MONETA : numéro, intitulé, notaire (JFD) et collaborateurs (bloc « Étude ») avec leurs noms
async function dossiersMoneta(sql, jour) {
  const ds = await sql`SELECT id, numero, intitule, etape, etude, etude_relances FROM suivi_dossier
    WHERE signature_le IS NULL AND etape NOT IN ('abandonne', 'clos') AND (classe_le IS NULL OR classe_le > ${jour})
    ORDER BY intitule LIMIT 500`;
  const collab = {};
  for (const c of await sql`SELECT adresse, nom, prenom FROM suivi_collaborateur`) collab[String(c.adresse).toLowerCase()] = c;
  const personne = (a, role) => { const c = collab[String(a).toLowerCase()] || {}; return { adresse: a, prenom: c.prenom || '', nom: c.nom || '', role }; };
  const notaire = personne(types.MOI, 'notaire');
  if (!notaire.nom) { notaire.prenom = 'Jean-François'; notaire.nom = 'Dumetz'; }
  return { dossiers: ds.map(d => {
    const etude = (d.etude_relances && d.etude_relances.length ? d.etude_relances : (d.etude || []).filter(a => !types.estPartagee(a))).slice(0, 2);
    return { id: d.id, numero: d.numero, intitule: d.intitule, etape: d.etape, membres: [notaire].concat(etude.map(a => personne(a, 'collaborateur'))) };
  }) };
}

async function echeancesMoneta(sql, jour, b) {
  const id = +b.dossier_id, signee = date(b.signee_le), par = texte(b.par, 120) || 'MONETA';
  const [d] = await sql`SELECT id, signature_prevue FROM suivi_dossier WHERE id = ${id}`;
  if (!d) return { erreur: 'Dossier introuvable dans SUIVI.', inscrites: [] };
  const deja = await sql`SELECT libelle, echeance FROM suivi_echeance WHERE dossier_id = ${id} AND faite_le IS NULL`;
  const cle = (l, e) => l + '|' + e;
  const existe = new Set(deja.map(x => { const v = versChaines(x); return cle(v.libelle, v.echeance); }));
  const inscrites = [], doublons = [];
  for (const x of (Array.isArray(b.echeances) ? b.echeances : []).slice(0, 8)) {
    const lib = texte(x.libelle, 200), le = date(x.date);
    if (!lib || !le) continue;
    if (existe.has(cle(lib, le))) { doublons.push(lib); continue; }
    await sql`INSERT INTO suivi_echeance (dossier_id, libelle, echeance) VALUES (${id}, ${lib}, ${le})`;
    await evenement(sql, id, 'echeance', 'Échéance inscrite par MONETA pour le ' + fr(le) + ' : ' + lib, jour);
    existe.add(cle(lib, le)); inscrites.push({ libelle: lib, date: le });
  }
  if (signee) await evenement(sql, id, 'note', 'Promesse signée le ' + fr(signee) + ' (déclarée dans MONETA par ' + par + ')', jour);
  // la date butoir de réitération devient la signature prévue si le dossier n'en a pas
  let signature_prevue = null;
  const butoir = (b.echeances || []).find(x => /réitération/i.test(String(x.libelle || '')) && date(x.date));
  if (butoir && !d.signature_prevue) {
    await sql`UPDATE suivi_dossier SET signature_prevue = ${butoir.date} WHERE id = ${id}`;
    signature_prevue = butoir.date;
  }
  return { inscrites, doublons, signature_prevue };
}

function versChaines(o) {
  const x = { ...o };
  for (const k of ['signature_prevue', 'signature_le', 'classe_le', 'echeance', 'fait_le', 'faite_le', 'date_evt', 'dernier_evt',
    'date_ouverture', 'date_deces', 'prochaine_echeance', 'date_limite',
    'demandee_le', 'derniere_relance', 'recue_le']) {
    if (x[k] instanceof Date) x[k] = x[k].toISOString().slice(0, 10);
  }
  return x;
}

async function traiter(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  // Lecture des réponses aux arbitrages par Claude : clé de lecture seule, distincte du code de JFD
  if (req.method === 'GET' && (req.query || {}).action === 'arbitrages_claude') {
    if (!process.env.SUIVI_CODE_LECTURE) return erreur(res, 503, 'Lecture non configurée (variable SUIVI_CODE_LECTURE absente).');
    if (!codeValide(req.headers['x-suivi-lecture'] || (req.query || {}).lecture, 'SUIVI_CODE_LECTURE')) {
      await new Promise(r => setTimeout(r, sqlInjecte ? 0 : 400));
      return erreur(res, 401, 'Clé de lecture incorrecte.');
    }
    return res.json(await arb.pourClaude(db(), (req.query || {}).depuis));
  }
  // MONETA (bloc C, 20/12/2026) : lecture seule des dossiers en cours, pour rattacher un acte en cours à son dossier ;
  // clé partagée MONETA_CLE posée sur les deux projets, distincte du code de JFD. Rien d'autre n'est lisible avec elle.
  if (req.method === 'GET' && (req.query || {}).action === 'dossiers_moneta') {
    if (!process.env.MONETA_CLE) return erreur(res, 503, 'Lecture non configurée (variable MONETA_CLE absente).');
    if (!codeValide(req.headers['x-moneta-cle'], 'MONETA_CLE')) {
      await new Promise(r => setTimeout(r, sqlInjecte ? 0 : 400));
      return erreur(res, 401, 'Clé incorrecte.');
    }
    return res.json(await dossiersMoneta(db(), cal.aujourdhui()));
  }
  // MONETA (bloc C, 20/12/2026, arbitrage de JFD du 18/12) : à la SIGNATURE DE LA PROMESSE, MONETA inscrit les dates
  // (prêt, levée d'option ou des conditions, date butoir de réitération) comme échéances du dossier, sans ressaisie.
  if (req.method === 'POST' && (req.query || {}).action === 'echeances_moneta') {
    if (!process.env.MONETA_CLE) return erreur(res, 503, 'Lecture non configurée (variable MONETA_CLE absente).');
    if (!codeValide(req.headers['x-moneta-cle'], 'MONETA_CLE')) {
      await new Promise(r => setTimeout(r, sqlInjecte ? 0 : 400));
      return erreur(res, 401, 'Clé incorrecte.');
    }
    const b = (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body) || {};
    return res.json(await echeancesMoneta(db(), cal.aujourdhui(), b));
  }
  // MONETA 3.32 (20/12/2026, arbitrage de JFD du 18/12) : les INSTRUCTIONS SUR LE NÉGOCIÉ notées dans SUIVI (chronologie,
  // note commençant par « Négocié : ») sont lues par MONETA pour le dossier de l'acte en cours. Lecture seule, même clé MONETA_CLE.
  if (req.method === 'GET' && (req.query || {}).action === 'negocie_moneta') {
    if (!process.env.MONETA_CLE) return erreur(res, 503, 'Lecture non configurée (variable MONETA_CLE absente).');
    if (!codeValide(req.headers['x-moneta-cle'], 'MONETA_CLE')) {
      await new Promise(r => setTimeout(r, sqlInjecte ? 0 : 400));
      return erreur(res, 401, 'Clé incorrecte.');
    }
    const did = +(req.query || {}).dossier;
    if (!did) return erreur(res, 400, 'Dossier manquant.');
    const notes = await db()`SELECT id, texte, date_evt FROM suivi_evenement WHERE dossier_id = ${did} AND nature = 'note' AND texte LIKE ${PREFIXE_NEGOCIE + '%'} ORDER BY date_evt, id LIMIT 200`;
    return res.json({ notes: notes.map(versChaines).map(n => ({ ...n, texte: n.texte.slice(PREFIXE_NEGOCIE.length) })) });
  }
  if (!process.env.SUIVI_CODE_ADMIN) return erreur(res, 503, 'Accès non configuré (variable SUIVI_CODE_ADMIN absente).');
  if (!codeValide(req.headers['x-suivi-code'])) {
    await new Promise(r => setTimeout(r, sqlInjecte ? 0 : 400));
    return erreur(res, 401, 'Code incorrect.');
  }
  const sql = db();
  const jour = cal.aujourdhui();
  const q = req.query || {};
  const b = (req.method === 'POST' ? (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body) : null) || {};
  const action = req.method === 'GET' ? q.action : b.action;

  if (req.method === 'GET' && action === 'etat') {
    return res.json({ aujourdhui: jour, jour: cal.infoJour(jour), couleur_du_temps: cal.couleurDuTemps(jour), motifs_abandon: MOTIFS_ABANDON, motifs_cloture: MOTIFS_CLOTURE, libelles_echeance: LIBELLES_ECHEANCE });
  }
  if (req.method === 'GET' && action === 'liste') {
    const l = await liste(sql, jour);
    let releves = null;
    try { releves = await pont.etatReleves(sql); } catch (e) { releves = null; } // tables du pont pas encore créées
    let propositions = null;
    try { propositions = await props.compter(sql); } catch (e) { propositions = null; } // suivi-7.sql pas encore exécuté
    let arbitrages = null;
    try { arbitrages = await arb.compter(sql); } catch (e) { arbitrages = null; } // suivi-8.sql pas encore exécuté
    return res.json({ aujourdhui: jour, ...l, releves, propositions, arbitrages });
  }
  // Pont provisoire : identifiants Drive des fiches déjà reprises (14 derniers jours)
  if (req.method === 'GET' && action === 'releves_repris') {
    const r = await sql`SELECT drive_id FROM suivi_releve WHERE repris_le > now() - interval '14 days'`;
    return res.json({ ids: r.map(x => x.drive_id) });
  }
  if (req.method === 'GET' && action === 'a_rattacher') return res.json({ mails: await pont.aRattacher(sql) });
  // Module de création : fiches proposées à partir du balayage
  if (req.method === 'GET' && action === 'propositions_reprises') {
    const r = await sql`SELECT drive_id FROM suivi_proposition_lot`;
    return res.json({ ids: r.map(x => x.drive_id) });
  }
  if (req.method === 'GET' && action === 'propositions') return res.json({ propositions: await props.lister(sql) });
  // Arbitrages du balayage (26/10/2026)
  if (req.method === 'GET' && action === 'arbitrages_repris') {
    const r = await sql`SELECT drive_id FROM suivi_arbitrage_lot`;
    return res.json({ ids: r.map(x => x.drive_id) });
  }
  if (req.method === 'GET' && action === 'arbitrages') return res.json(await arb.lister(sql));
  if (req.method === 'GET' && action === 'dossier') {
    const id = +q.id;
    const [d] = await sql`SELECT * FROM suivi_dossier WHERE id = ${id}`;
    if (!d) return erreur(res, 404, 'Dossier introuvable.');
    const evenements = await sql`SELECT * FROM suivi_evenement WHERE dossier_id = ${id} ORDER BY date_evt DESC, id DESC`;
    const rappels = await sql`SELECT * FROM suivi_rappel WHERE dossier_id = ${id} ORDER BY fait_le NULLS FIRST, echeance, id`;
    const echeances = await sql`SELECT * FROM suivi_echeance WHERE dossier_id = ${id} ORDER BY faite_le NULLS FIRST, echeance, id`;
    let pieces = null;
    try { pieces = (await sql`SELECT * FROM suivi_piece WHERE dossier_id = ${id} ORDER BY recue_le NULLS FIRST, id`).map(versChaines); }
    catch (e) { pieces = null; } // suivi-9.sql pas encore exécuté
    if (pieces) {
      const cles = [...new Set(pieces.map(p => (p.details || {}).commune).filter(Boolean).map(P.cleCommune))];
      if (cles.length) {
        let cs = [];
        try { cs = await sql`SELECT * FROM suivi_commune WHERE cle = ANY(${cles})`; } catch (e) { cs = []; }
        const par = {}; cs.forEach(c => { par[c.cle] = c; });
        pieces.forEach(p => { const c = (p.details || {}).commune && par[P.cleCommune(p.details.commune)]; if (c) p.commune_particuliere = c; });
      }
    }
    return res.json({ dossier: { ...versChaines(d), nom_outlook: nomOutlook(d) }, evenements: evenements.map(versChaines), rappels: rappels.map(versChaines), echeances: echeances.map(versChaines), pieces });
  }
  // Liste du matin (ronde de nuit) : ce que la ronde ferait aujourd'hui, pièce par pièce
  if (req.method === 'GET' && action === 'matin') {
    try { return res.json(await matin(sql, jour)); }
    catch (e) { if (/suivi_piece/.test(String(e && e.message))) return erreur(res, 503, 'Table des pièces absente : exécutez sql/suivi-9.sql dans Neon.'); throw e; }
  }
  // Écran « Relances clients » (lot 2) : une fiche par client (dossier + adresse), message préparé
  if (req.method === 'GET' && action === 'relances_clients') {
    try { return res.json(await relancesClients(sql, jour)); }
    catch (e) { if (/suivi_piece|suivi_reglage|destinataire/.test(String(e && e.message))) return erreur(res, 503, 'Tables absentes : exécutez sql/suivi-9.sql puis sql/suivi-10.sql dans Neon.'); throw e; }
  }
  if (req.method === 'GET' && action === 'communes') {
    try { return res.json({ communes: await sql`SELECT * FROM suivi_commune ORDER BY nom` }); }
    catch (e) { if (/suivi_commune/.test(String(e && e.message))) return erreur(res, 503, 'Table absente : exécutez sql/suivi-12.sql dans Neon.'); throw e; }
  }
  if (req.method === 'GET' && action === 'collaborateurs') {
    const liste = await sql`SELECT adresse, nom, prenom, site, importe_le FROM suivi_collaborateur ORDER BY nom, prenom`;
    return res.json({ collaborateurs: liste });
  }
  if (req.method !== 'POST') return erreur(res, 405, 'Action inconnue.');

  // Import de la liste des collaborateurs (fichier Excel lu dans le navigateur) : remplace la liste
  if (action === 'importer_collaborateurs') {
    const vus = new Set(), A = [], N = [], P = [], S = [];
    (Array.isArray(b.liste) ? b.liste : []).slice(0, 1000).forEach(x => {
      const a = (adresses([x && x.adresse])[0]) || '', nom = texte(x && x.nom, 80);
      if (!nom || !a.endsWith('@fidal.notaires.fr') || vus.has(a)) return;
      vus.add(a); A.push(a); N.push(nom); P.push(texte(x.prenom, 80)); S.push(texte(x.site, 60));
    });
    if (!A.length) return erreur(res, 400, 'Aucun collaborateur lisible dans le fichier (colonnes « nom » et « mail » attendues).');
    await sql`DELETE FROM suivi_collaborateur`;
    await sql`INSERT INTO suivi_collaborateur (adresse, nom, prenom, site) SELECT * FROM unnest(${A}::text[], ${N}::text[], ${P}::text[], ${S}::text[])`;
    return res.json({ importes: A.length });
  }


  if (action === 'creer' || action === 'modifier') {
    const r1 = repartir(b.adresses), r2 = repartir(Array.isArray(b.etude) ? b.etude : []);
    const etude = [...new Set(r1.etude.concat(r2.etude))];
    const relances = adresses(Array.isArray(b.relances) ? b.relances : []).filter(a => etude.includes(a) && !types.estPartagee(a));
    const champs = {
      intitule: texte(b.intitule, 200), partie1: texte(b.partie1, 120), partie2: texte(b.partie2, 120),
      numero: texte(b.numero, 40), adresses: r1.tiers.concat(r2.tiers.filter(a => !r1.tiers.includes(a))), signature_prevue: date(b.signature_prevue),
      etude, etude_relances: relances,
      collaborateur: null, collab_relances: false,   /* remplacés par le bloc « Étude » */
      type_dossier: types.TYPES.some(t => t.id === b.type_dossier) ? b.type_dossier : null,
      date_ouverture: date(b.date_ouverture) || jour, date_deces: date(b.date_deces), delai_jours: null
    };
    if (!champs.intitule || !champs.partie1) return erreur(res, 400, 'L’intitulé et le nom de la première partie sont obligatoires.');
    if (!champs.type_dossier) return erreur(res, 400, 'Choisissez le type de dossier.');
    const t = types.type(champs.type_dossier);
    if (t.depuis !== 'deces') champs.date_deces = null;
    if (t.ajustable) {
      const n = Math.round(+b.delai_jours);
      if (n >= 1 && n <= 1500 && n !== t.delai) champs.delai_jours = n;
    }
    if (action === 'creer') {
      const etape = b.etape === 'avant_contrat' ? 'avant_contrat' : 'en_cours';
      const [d] = await sql`INSERT INTO suivi_dossier (intitule, partie1, partie2, numero, adresses, etape, signature_prevue, collaborateur, collab_relances,
          type_dossier, date_ouverture, date_deces, delai_jours, etude, etude_relances)
        VALUES (${champs.intitule}, ${champs.partie1}, ${champs.partie2}, ${champs.numero}, ${champs.adresses}, ${etape}, ${champs.signature_prevue}, ${champs.collaborateur}, ${champs.collab_relances},
          ${champs.type_dossier}, ${champs.date_ouverture}, ${champs.date_deces}, ${champs.delai_jours}, ${champs.etude}, ${champs.etude_relances})
        RETURNING *`;
      await evenement(sql, d.id, 'creation', 'Dossier créé — ' + t.nom + ', ouvert le ' + fr(champs.date_ouverture) + ' (dossier Outlook : « ' + nomOutlook(d) + ' »)', champs.date_ouverture);
      if (b.mail) { const l = ligneMail(b.mail); await evenement(sql, d.id, 'note', l.texte, l.jour || jour); }
      // dossier créé depuis « à rattacher » : le mail relevé y est rattaché (rattachement à la main, adresses apprises)
      if (b.mail_outlook) await pont.rattacherMain(sql, texte(b.mail_outlook, 500), d.id);
      // dossier créé depuis une fiche proposée par le balayage : la fiche est marquée validée
      if (b.proposition) {
        const p = await props.marquer(sql, b.proposition, 'valide', d.id);
        if (p) await evenement(sql, d.id, 'note', 'Créé à partir de la fiche proposée par le balayage des mails' + (p.sources && p.sources.length ? ' (tranches ' + p.sources.join(', ') + ')' : '') + (p.resume ? ' — ' + p.resume : ''), champs.date_ouverture);
      }
      return res.json({ dossier: { ...versChaines(d), nom_outlook: nomOutlook(d) } });
    }
    const id = +b.id;
    const [d] = await sql`UPDATE suivi_dossier SET intitule = ${champs.intitule}, partie1 = ${champs.partie1}, partie2 = ${champs.partie2},
        numero = ${champs.numero}, adresses = ${champs.adresses}, signature_prevue = ${champs.signature_prevue},
        collaborateur = ${champs.collaborateur}, collab_relances = ${champs.collab_relances},
        type_dossier = ${champs.type_dossier}, date_ouverture = ${champs.date_ouverture}, date_deces = ${champs.date_deces}, delai_jours = ${champs.delai_jours},
        etude = ${champs.etude}, etude_relances = ${champs.etude_relances}, maj_le = now()
      WHERE id = ${id} RETURNING *`;
    if (!d) return erreur(res, 404, 'Dossier introuvable.');
    return res.json({ dossier: { ...versChaines(d), nom_outlook: nomOutlook(d) } });
  }

  if (action === 'etape') {
    const id = +b.id, cible = b.etape, le = date(b.date);
    if (!ETAPES.includes(cible)) return erreur(res, 400, 'Étape inconnue.');
    if (!le) return erreur(res, 400, 'La date du changement d’étape est obligatoire.');
    const [d] = await sql`SELECT * FROM suivi_dossier WHERE id = ${id}`;
    if (!d) return erreur(res, 404, 'Dossier introuvable.');
    if (d.etape === 'abandonne') return erreur(res, 409, 'Un dossier abandonné ne se réactive pas : créez un nouveau dossier.');
    let maj;
    if (cible === 'signe') {
      const classe = cal.decaler(le, GRACE_JOURS);
      [maj] = await sql`UPDATE suivi_dossier SET etape = 'formalites', signature_le = ${le}, classe_le = ${classe}, maj_le = now() WHERE id = ${id} RETURNING *`;
      await evenement(sql, id, 'etape', 'Acte signé le ' + fr(le) + ' — formalités ; classement dans « signés » le ' + fr(classe), le);
    } else if (cible === 'clos') {
      const motif = texte(b.motif, 300);
      if (!motif) return erreur(res, 400, 'Le motif de clôture est obligatoire.');
      if (d.etape === 'clos') return erreur(res, 409, 'Ce dossier est déjà clos.');
      [maj] = await sql`UPDATE suivi_dossier SET etape = 'clos', motif_cloture = ${motif}, classe_le = ${le}, maj_le = now() WHERE id = ${id} RETURNING *`;
      // les adresses restent rattachées 30 jours après la clôture, comme après une signature
      await evenement(sql, id, 'etape', 'Dossier clos le ' + fr(le) + ' — motif : ' + motif + ' ; adresses rattachées jusqu’au ' + fr(cal.decaler(le, GRACE_JOURS)), le);
    } else if (cible === 'abandonne') {
      const motif = texte(b.motif, 200);
      if (!motif) return erreur(res, 400, 'Le motif d’abandon est obligatoire.');
      [maj] = await sql`UPDATE suivi_dossier SET etape = 'abandonne', motif_abandon = ${motif}, classe_le = ${le}, maj_le = now() WHERE id = ${id} RETURNING *`;
      await evenement(sql, id, 'etape', 'Dossier abandonné le ' + fr(le) + ' — motif : ' + motif, le);
    } else {
      const rouvert = d.etape === 'clos';
      [maj] = await sql`UPDATE suivi_dossier SET etape = ${cible}, signature_le = NULL, classe_le = NULL, motif_cloture = NULL, maj_le = now() WHERE id = ${id} RETURNING *`;
      await evenement(sql, id, 'etape', (rouvert ? 'Dossier rouvert le ' + fr(le) + ', étape « ' : 'Étape « ') + libelle[cible] + (rouvert ? ' »' : ' » le ' + fr(le)), le);
    }
    return res.json({ dossier: { ...versChaines(maj), nom_outlook: nomOutlook(maj) } });
  }

  // Réajustement de la date limite d'un dossier (clic sur le sablier) : motif obligatoire
  if (action === 'delai_reporter') {
    const id = +b.id, nouvelle = date(b.date), motif = texte(b.motif, 500);
    if (!nouvelle) return erreur(res, 400, 'La nouvelle date limite est obligatoire.');
    if (nouvelle < jour) return erreur(res, 400, 'La nouvelle date limite ne peut pas être passée.');
    if (!motif) return erreur(res, 400, 'Le motif du report est obligatoire.');
    const [d] = await sql`SELECT * FROM suivi_dossier WHERE id = ${id}`;
    if (!d) return erreur(res, 404, 'Dossier introuvable.');
    if (d.signature_le || ['abandonne', 'clos', 'formalites'].includes(d.etape)) return erreur(res, 409, 'Ce dossier n’a plus de délai à suivre.');
    const ancienne = types.delais(versChaines(d), jour).fin;
    if (nouvelle === ancienne) return erreur(res, 400, 'La nouvelle date est identique à la date limite actuelle.');
    const [maj] = await sql`UPDATE suivi_dossier SET date_limite = ${nouvelle}, maj_le = now() WHERE id = ${id} RETURNING *`;
    await evenement(sql, id, 'delai', 'Date limite reportée du ' + fr(ancienne) + ' au ' + fr(nouvelle) + ' — motif : ' + motif, jour);
    return res.json({ dossier: { ...versChaines(maj), nom_outlook: nomOutlook(maj) }, ancienne });
  }

  if (action === 'note') {
    const id = +b.id, txt = texte(b.texte, 2000), le = date(b.date) || jour;
    if (!txt) return erreur(res, 400, 'La note est vide.');
    const [d] = await sql`SELECT id FROM suivi_dossier WHERE id = ${id}`;
    if (!d) return erreur(res, 404, 'Dossier introuvable.');
    // MONETA 3.32 : une instruction sur le négocié est une note marquée « Négocié : » (pas de nouvelle nature en base)
    await evenement(sql, id, 'note', b.negocie ? (PREFIXE_NEGOCIE + txt).slice(0, 2000) : txt, le);
    return res.json({ ok: true });
  }

  if (action === 'deposer') {
    const id = +b.id;
    const [d] = await sql`SELECT id FROM suivi_dossier WHERE id = ${id}`;
    if (!d) return erreur(res, 404, 'Dossier introuvable.');
    const l = ligneMail(b.mail || {});
    await evenement(sql, id, 'note', l.texte, l.jour || jour);
    // SUIVI apprend les adresses du mail rattaché à la main
    const nouv = repartir(b.adresses);
    if (nouv.tiers.length) await sql`UPDATE suivi_dossier SET adresses = (SELECT array_agg(DISTINCT x) FROM unnest(adresses || ${nouv.tiers}::text[]) AS x), maj_le = now() WHERE id = ${id}`;
    if (nouv.etude.length) await sql`UPDATE suivi_dossier SET etude = (SELECT array_agg(DISTINCT x) FROM unnest(etude || ${nouv.etude}::text[]) AS x), maj_le = now() WHERE id = ${id}`;
    let rappel = null;
    const txt = texte(b.rappel, 500), delai = +b.delai;
    if (txt && (delai === 3 || delai === 7)) {
      const echeance = cal.ajouterJoursOuvres(jour, delai);
      [rappel] = await sql`INSERT INTO suivi_rappel (dossier_id, texte, echeance) VALUES (${id}, ${txt}, ${echeance}) RETURNING *`;
      await evenement(sql, id, 'rappel', 'Rappel posé pour le ' + fr(echeance) + ' : ' + txt, jour);
    }
    return res.json({ ok: true, rappel: rappel ? versChaines(rappel) : null });
  }

  if (action === 'rappel') {
    const id = +b.id, txt = texte(b.texte, 500), delai = +b.delai;
    if (!txt) return erreur(res, 400, 'Le rappel est vide.');
    if (delai !== 3 && delai !== 7) return erreur(res, 400, 'Échéance : 3 ou 7 jours ouvrés.');
    const [d] = await sql`SELECT id FROM suivi_dossier WHERE id = ${id}`;
    if (!d) return erreur(res, 404, 'Dossier introuvable.');
    const echeance = cal.ajouterJoursOuvres(jour, delai);
    const [r] = await sql`INSERT INTO suivi_rappel (dossier_id, texte, echeance) VALUES (${id}, ${txt}, ${echeance}) RETURNING *`;
    await evenement(sql, id, 'rappel', 'Rappel posé pour le ' + fr(echeance) + ' : ' + txt, jour);
    return res.json({ rappel: versChaines(r) });
  }

  if (action === 'rappel_fait' || action === 'rappel_reporter') {
    const rid = +b.rappel_id;
    const [r] = await sql`SELECT * FROM suivi_rappel WHERE id = ${rid} AND fait_le IS NULL`;
    if (!r) return erreur(res, 404, 'Rappel introuvable ou déjà fait.');
    if (action === 'rappel_fait') {
      await sql`UPDATE suivi_rappel SET fait_le = ${jour} WHERE id = ${rid}`;
      await evenement(sql, r.dossier_id, 'rappel', 'Rappel fait : ' + r.texte, jour);
      return res.json({ ok: true });
    }
    const echeance = cal.ajouterJoursOuvres(jour, 3);
    await sql`UPDATE suivi_rappel SET echeance = ${echeance} WHERE id = ${rid}`;
    await evenement(sql, r.dossier_id, 'rappel', 'Rappel reporté au ' + fr(echeance) + ' : ' + r.texte, jour);
    return res.json({ echeance });
  }

  if (action === 'echeance') {
    const id = +b.id, lib = texte(b.libelle, 200), le = date(b.date);
    if (!lib) return erreur(res, 400, 'Indiquez l’objet de l’échéance.');
    if (!le) return erreur(res, 400, 'La date de l’échéance est obligatoire.');
    const [d] = await sql`SELECT id FROM suivi_dossier WHERE id = ${id}`;
    if (!d) return erreur(res, 404, 'Dossier introuvable.');
    const [x] = await sql`INSERT INTO suivi_echeance (dossier_id, libelle, echeance) VALUES (${id}, ${lib}, ${le}) RETURNING *`;
    await evenement(sql, id, 'echeance', 'Échéance inscrite pour le ' + fr(le) + ' : ' + lib, jour);
    return res.json({ echeance: versChaines(x) });
  }

  if (action === 'echeance_faite' || action === 'echeance_retirer') {
    const xid = +b.echeance_id;
    const [x] = await sql`SELECT * FROM suivi_echeance WHERE id = ${xid}`;
    if (!x) return erreur(res, 404, 'Échéance introuvable.');
    if (action === 'echeance_faite') {
      if (x.faite_le) return erreur(res, 409, 'Échéance déjà marquée comme acquise.');
      const le = date(b.date) || jour;
      await sql`UPDATE suivi_echeance SET faite_le = ${le} WHERE id = ${xid}`;
      await evenement(sql, x.dossier_id, 'echeance', 'Échéance acquise le ' + fr(le) + ' : ' + x.libelle, le);
    } else {
      await sql`DELETE FROM suivi_echeance WHERE id = ${xid}`;
      await evenement(sql, x.dossier_id, 'echeance', 'Échéance retirée : ' + x.libelle + ' (prévue le ' + fr(versChaines(x).echeance) + ')', jour);
    }
    return res.json({ ok: true });
  }

  // ---------- Pièces attendues (bloc B, 20/12/2026) ----------
  if (action === 'piece_ajouter') {
    const id = +b.id, n = P.nature(b.nature);
    if (!b.nature || n.id !== b.nature) return erreur(res, 400, 'Choisissez la nature de la pièce.');
    const [d] = await sql`SELECT id FROM suivi_dossier WHERE id = ${id}`;
    if (!d) return erreur(res, 404, 'Dossier introuvable.');
    const lib = texte(b.libelle, 200), aupres = texte(b.aupres, 200) || n.aupres || null;
    if (n.id === 'autre' && !lib) return erreur(res, 400, 'Précisez la pièce.');
    const dem = date(b.demandee_le);
    if (dem && dem > jour) return erreur(res, 400, 'La date de demande ne peut pas être dans le futur.');
    const delai = b.delai_jours ? Math.max(1, Math.min(60, Math.round(+b.delai_jours) || 0)) || null : null;
    const [x] = await sql`INSERT INTO suivi_piece (dossier_id, nature, libelle, aupres, demandee_le, delai_jours)
      VALUES (${id}, ${n.id}, ${lib}, ${aupres}, ${dem}, ${delai}) RETURNING *`;
    await evenement(sql, id, 'piece', (dem ? 'Pièce demandée le ' + fr(dem) : 'Pièce attendue') + ' : ' + (lib || n.nom) + (aupres ? ' (' + aupres + ')' : ''), dem || jour);
    return res.json({ piece: versChaines(x) });
  }
  if (['piece_demandee', 'piece_relancee', 'piece_recue', 'piece_modifier', 'piece_retirer'].includes(action)) {
    const pid = +b.piece_id;
    const [x] = await sql`SELECT * FROM suivi_piece WHERE id = ${pid}`;
    if (!x) return erreur(res, 404, 'Pièce introuvable.');
    const p = versChaines(x), n = P.nature(p.nature), nom = p.libelle || n.nom;
    const le = date(b.date) || jour;
    if (le > jour) return erreur(res, 400, 'La date ne peut pas être dans le futur.');
    if (action === 'piece_demandee') {
      if (p.recue_le) return erreur(res, 409, 'Pièce déjà reçue.');
      // une nouvelle demande (mise à jour d'une pièce, par exemple) remet le compte des relances à zéro
      await sql`UPDATE suivi_piece SET demandee_le = ${le}, derniere_relance = NULL, nb_relances = 0 WHERE id = ${pid}`;
      await evenement(sql, p.dossier_id, 'piece', 'Pièce demandée le ' + fr(le) + ' : ' + nom + (p.aupres ? ' (' + p.aupres + ')' : ''), le);
    } else if (action === 'piece_relancee') {
      if (p.recue_le) return erreur(res, 409, 'Pièce déjà reçue.');
      if (!p.demandee_le) return erreur(res, 409, 'Cette pièce n’a pas encore été demandée : il n’y a rien à relancer.');
      if (le < p.demandee_le) return erreur(res, 400, 'La relance ne peut pas précéder la demande.');
      await sql`UPDATE suivi_piece SET derniere_relance = ${le}, nb_relances = nb_relances + 1 WHERE id = ${pid}`;
      await evenement(sql, p.dossier_id, 'piece', 'Relance n° ' + ((p.nb_relances || 0) + 1) + ' le ' + fr(le) + ' : ' + nom + (p.aupres ? ' (' + p.aupres + ')' : ''), le);
    } else if (action === 'piece_recue') {
      if (p.recue_le) return erreur(res, 409, 'Pièce déjà reçue.');
      await sql`UPDATE suivi_piece SET recue_le = ${le} WHERE id = ${pid}`;
      await evenement(sql, p.dossier_id, 'piece', 'Pièce reçue le ' + fr(le) + ' : ' + nom, le);
    } else if (action === 'piece_modifier') {
      const lib = texte(b.libelle, 200), aupres = texte(b.aupres, 200);
      const delai = b.delai_jours ? Math.max(1, Math.min(60, Math.round(+b.delai_jours) || 0)) || null : null;
      await sql`UPDATE suivi_piece SET libelle = ${lib}, aupres = ${aupres}, delai_jours = ${delai} WHERE id = ${pid}`;
    } else {
      await sql`DELETE FROM suivi_piece WHERE id = ${pid}`;
      await evenement(sql, p.dossier_id, 'piece', 'Pièce retirée de la liste : ' + nom, jour);
    }
    return res.json({ ok: true });
  }

  if (action === 'piece_destinataire') {
    const ids = (Array.isArray(b.pieces) ? b.pieces : []).map(Number).filter(n => n > 0).slice(0, 50);
    const a = adresses([b.destinataire])[0] || null;
    if (!ids.length) return erreur(res, 400, 'Aucune pièce désignée.');
    if (b.destinataire && !a) return erreur(res, 400, 'Adresse de courriel illisible.');
    if (a && types.estEtude(a)) return erreur(res, 400, 'Cette adresse est celle de l’étude, pas celle du client.');
    await sql`UPDATE suivi_piece SET destinataire = ${a} WHERE id = ANY(${ids}) AND recue_le IS NULL`;
    return res.json({ ok: true, destinataire: a });
  }
  // Lot 3 : renseignements d'une pièce (DIA) et appel de relance fait, avec son compte rendu
  if (action === 'piece_details') {
    const pid = +b.piece_id, recu = b.details && typeof b.details === 'object' ? b.details : {};
    const [x] = await sql`SELECT details FROM suivi_piece WHERE id = ${pid}`;
    if (!x) return erreur(res, 404, 'Pièce introuvable.');
    const d = { ...(x.details || {}) };
    for (const [k, genre] of Object.entries(P.DETAILS)) {
      if (!(k in recu)) continue;
      const v = genre === 'date' ? date(recu[k]) : texte(recu[k], 300);
      if (genre === 'date' && recu[k] && !v) return erreur(res, 400, 'Date illisible.');
      if (genre === 'date' && v && v > jour) return erreur(res, 400, 'La date ne peut pas être dans le futur.');
      if (v) d[k] = v; else delete d[k];
    }
    await sql`UPDATE suivi_piece SET details = ${JSON.stringify(d)}::jsonb WHERE id = ${pid}`;
    return res.json({ ok: true, details: d });
  }
  if (action === 'piece_appel') {
    const pid = +b.piece_id, cr = texte(b.compte_rendu, 2000);
    const [x] = await sql`SELECT * FROM suivi_piece WHERE id = ${pid}`;
    if (!x) return erreur(res, 404, 'Pièce introuvable.');
    const p = versChaines(x), nom = p.libelle || P.nature(p.nature).nom;
    if (p.recue_le) return erreur(res, 409, 'Pièce déjà reçue.');
    if (!p.demandee_le) return erreur(res, 409, 'Cette pièce n’a pas encore été demandée : il n’y a rien à relancer.');
    if (!cr) return erreur(res, 400, 'Notez en une ligne ce qui a été dit (même « pas de réponse »).');
    await sql`UPDATE suivi_piece SET derniere_relance = ${jour}, nb_relances = nb_relances + 1 WHERE id = ${pid}`;
    await evenement(sql, p.dossier_id, 'piece', 'Appel de relance n° ' + ((p.nb_relances || 0) + 1) + ' le ' + fr(jour) + ' : ' + nom + ' — ' + cr, jour);
    return res.json({ ok: true });
  }
  // Lot 4 : communes particulières, remplies au fil de l'eau
  if (action === 'commune_enregistrer') {
    const nom = texte(b.nom, 120);
    if (!nom) return erreur(res, 400, 'Indiquez le nom de la commune.');
    const cp = texte(b.code_postal, 10);
    if (cp && !/^\d{5}$/.test(cp)) return erreur(res, 400, 'Code postal sur cinq chiffres.');
    const cle = P.cleCommune(nom), lien = v => { const x = texte(v, 400); return x && /^https?:\/\//i.test(x) ? x : null; };
    if (b.urba_lien && !lien(b.urba_lien)) return erreur(res, 400, 'Le lien du service en ligne doit commencer par https://');
    if (b.nru_lien && !lien(b.nru_lien)) return erreur(res, 400, 'Le lien des notes de renseignements doit commencer par https://');
    const c = { nom, cp, en_ligne: !!b.urba_en_ligne, urba_lien: lien(b.urba_lien), sans_cu: !!b.sans_cu, nru_lien: lien(b.nru_lien),
      titulaire: texte(b.titulaire_dpu, 200), contact: texte(b.titulaire_contact, 300), remarque: texte(b.remarque, 600), par: texte(b.signale_par, 120) };
    if (!c.en_ligne && !c.sans_cu && !c.titulaire && !c.remarque) return erreur(res, 400, 'Rien de particulier n’est indiqué pour cette commune.');
    const [x] = await sql`INSERT INTO suivi_commune (cle, nom, code_postal, urba_en_ligne, urba_lien, sans_cu, nru_lien, titulaire_dpu, titulaire_contact, remarque, signale_par)
      VALUES (${cle}, ${c.nom}, ${c.cp}, ${c.en_ligne}, ${c.urba_lien}, ${c.sans_cu}, ${c.nru_lien}, ${c.titulaire}, ${c.contact}, ${c.remarque}, ${c.par})
      ON CONFLICT (cle) DO UPDATE SET nom = EXCLUDED.nom, code_postal = EXCLUDED.code_postal, urba_en_ligne = EXCLUDED.urba_en_ligne, urba_lien = EXCLUDED.urba_lien,
        sans_cu = EXCLUDED.sans_cu, nru_lien = EXCLUDED.nru_lien, titulaire_dpu = EXCLUDED.titulaire_dpu, titulaire_contact = EXCLUDED.titulaire_contact,
        remarque = EXCLUDED.remarque, signale_par = COALESCE(EXCLUDED.signale_par, suivi_commune.signale_par), maj_le = now()
      RETURNING *`;
    return res.json({ commune: x });
  }
  if (action === 'commune_retirer') {
    await sql`DELETE FROM suivi_commune WHERE cle = ${String(b.cle || '')}`;
    return res.json({ ok: true });
  }
  if (action === 'reglage_assistante') {
    const a = adresses([b.adresse])[0] || null;
    if (b.adresse && !a) return erreur(res, 400, 'Adresse de courriel illisible.');
    if (a && !types.estEtude(a)) return erreur(res, 400, 'L’assistante doit avoir une adresse de l’étude.');
    await sql`INSERT INTO suivi_reglage (cle, valeur) VALUES ('assistante', ${a})
      ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur, maj_le = now()`;
    return res.json({ ok: true, assistante: a });
  }
  if (action === 'piece_reponse_safer') {
    const pid = +b.piece_id, rep = b.reponse === 'preemption' ? 'preemption' : b.reponse === 'pas_de_preemption' ? 'pas_de_preemption' : null;
    if (!rep) return erreur(res, 400, 'Indiquez « préemption » ou « pas de préemption ».');
    const le = date(b.date) || jour;
    if (le > jour) return erreur(res, 400, 'La date ne peut pas être dans le futur.');
    const [x] = await sql`SELECT * FROM suivi_piece WHERE id = ${pid} AND nature = 'safer'`;
    if (!x) return erreur(res, 404, 'Pièce SAFER introuvable.');
    if (x.recue_le) return erreur(res, 409, 'Réponse déjà enregistrée.');
    const d = { ...(x.details || {}), reponse_safer: rep };
    await sql`UPDATE suivi_piece SET recue_le = ${le}, details = ${JSON.stringify(d)}::jsonb WHERE id = ${pid}`;
    await evenement(sql, x.dossier_id, 'piece', 'Réponse de la SAFER (vérifiée dans le logiciel métier) le ' + fr(le) + ' : ' + (rep === 'preemption' ? 'PRÉEMPTION' : 'pas de préemption'), le);
    return res.json({ ok: true });
  }
  if (action === 'reglage_robot') {
    const a = adresses([b.adresse])[0] || null;
    if (b.adresse && !a) return erreur(res, 400, 'Adresse de courriel illisible.');
    await sql`INSERT INTO suivi_reglage (cle, valeur) VALUES ('robot', ${a})
      ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur, maj_le = now()`;
    return res.json({ ok: true, robot: a });
  }

  // Pont provisoire : reprise d'un lot de fiches lues dans le Drive par la page
  if (action === 'releves') {
    const bilan = await pont.importer(sql, b.fiches, jour);
    const etatR = await pont.etatReleves(sql);
    await pont.signalerManques(sql, etatR);
    return res.json({ bilan, releves: etatR });
  }
  if (action === 'propositions') {
    const bilan = await props.importer(sql, b.fichiers);
    return res.json({ bilan, propositions: await props.compter(sql) });
  }
  if (action === 'arbitrages') {
    const bilan = await arb.importer(sql, b.fichiers);
    return res.json({ bilan, arbitrages: await arb.compter(sql) });
  }
  if (action === 'arbitrage_repondre') {
    const r = await arb.repondre(sql, b.id, texte(b.reponse, 200), b.libre, b.commentaire);
    return r.erreur ? erreur(res, 400, r.erreur) : res.json(r);
  }
  if (action === 'arbitrage_appliquer') {
    const r = await arb.appliquer(sql, b.id, b.elements, b.garder, b.intitule, jour);
    return r.erreur ? erreur(res, 400, r.erreur) : res.json(r);
  }
  if (action === 'proposition_ecarter') {
    const p = await props.marquer(sql, b.cle, 'ecarte', null);
    return p ? res.json({ ok: true }) : erreur(res, 404, 'Fiche introuvable ou déjà tranchée.');
  }
  if (action === 'proposition_fusionner') {
    const r = await props.fusionner(sql, b.cle, +b.id);
    if (r.erreur) return erreur(res, 404, r.erreur);
    await evenement(sql, +b.id, 'note', 'Fiche « ' + r.proposition.intitule + ' » du balayage des mails fusionnée dans ce dossier (adresses reprises)', jour);
    return res.json({ ok: true });
  }
  if (action === 'mail_rattacher') {
    const r = await pont.rattacherMain(sql, texte(b.mail_id, 500), +b.id);
    return r.erreur ? erreur(res, 404, r.erreur) : res.json(r);
  }
  if (action === 'mail_ignorer') {
    const r = await pont.ignorer(sql, texte(b.mail_id, 500));
    return r.erreur ? erreur(res, 404, r.erreur) : res.json(r);
  }

  if (action === 'supprimer') {
    const id = +b.id;
    const r = await sql`DELETE FROM suivi_dossier WHERE id = ${id} RETURNING id`;
    if (!r.length) return erreur(res, 404, 'Dossier introuvable.');
    return res.json({ ok: true });
  }

  return erreur(res, 400, 'Action inconnue.');
}

module.exports = async function handler(req, res) {
  try { await traiter(req, res); }
  catch (e) {
    console.error('SUIVI', e);
    erreur(res, 500, 'La base de données ne répond pas. Réessayez dans un instant.');
  }
};
module.exports._injecter = s => { sqlInjecte = s; };
module.exports._nomOutlook = nomOutlook;
