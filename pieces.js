/* SUIVI — pièces attendues et relances (bloc B de la ronde de nuit).
   Arbitrages de JFD, 19 et 20/12/2026 (relances pièce par pièce, liste arrêtée le 20/12 à 13 h 50) :
   - rien n'est envoyé la nuit ; tous les envois partent à 7 h 30 (jamais un jour férié ni le week-end) ;
   - pièces payantes (syndic, géomètre) : la DEMANDE est faite par le collaborateur, la RELANCE part seule ;
     une demande de mise à jour d'une pièce déjà reçue est une DEMANDE (collaborateur) ;
   - diagnostics, urbanisme, décompte de remboursement : relance seule ;
   - pièces que seul le client peut fournir, offre de prêt : jamais de relance automatique ; le message est
     préparé, le collaborateur le valide et l'envoie (écran « Relances clients ») ;
   - DIA : relance au téléphone par le collaborateur (fiche de rappel) ;
   - copie du titre au confrère, observations du confrère : relance par le collaborateur ;
   - état hypothécaire : aucune relance (réponse automatique du service).
   Rythme (20/12/2026, 15 h 05) : 1re relance 7 jours après la demande, puis tous les 7 jours ; 3 jours quand la
   signature prévue est à moins de 15 jours ; délai modifiable pièce par pièce.
   Le libellé de toute relance dit sans ambiguïté qu'il s'agit d'une relance d'une demande DÉJÀ formulée.
   Complément du 20/12/2026 (vocal, ~16 h 30) : permis de construire et conformité (mairie) = relance seule, comme
   l'urbanisme ; pièces de l'agence = relance seule, et ORANGE dans la liste du matin si elles manquent à l'approche de
   la signature ; purge SAFER = vérification par l'ASSISTANTE dans le logiciel métier à 15 jours (ou dès un mail de la
   SAFER), brouillon de relance pour le collaborateur à 18 jours ; notification SRU = pas de relance, fin du délai de
   rétractation calculée ; état civil = pas de relance, vérification par l'assistante à 15 jours.
   Toutes les dates sont des chaînes « AAAA-MM-JJ ». */
(function (racine) {
  'use strict';

  /* relance : auto (part seule à 7 h 30) | client (message préparé, validé par le collaborateur)
     | telephone (le collaborateur appelle, fiche de rappel) | collab (le collaborateur relance) | aucune */
  var NATURES = [
    { id: 'syndic', nom: 'Pièce du syndic (pré-état daté, état daté…)', aupres: 'Syndic', relance: 'auto', payante: true },
    { id: 'geometre', nom: 'Géomètre (mesurage, bornage)', aupres: 'Géomètre', relance: 'auto', payante: true },
    { id: 'diagnostics', nom: 'Diagnostics techniques', aupres: 'Diagnostiqueur ou vendeur', relance: 'auto' },
    { id: 'urbanisme', nom: 'Certificat ou note de renseignements d’urbanisme', aupres: 'Mairie', relance: 'auto', commune: true },
    { id: 'decompte', nom: 'Décompte de remboursement du prêt du vendeur', aupres: 'Banque du vendeur', relance: 'auto' },
    { id: 'client', nom: 'Pièce à fournir par le client', aupres: 'Client', relance: 'client' },
    { id: 'offre_pret', nom: 'Offre de prêt', aupres: 'Client acquéreur', relance: 'client' },
    { id: 'dia', nom: 'Réponse à la DIA (droit de préemption)', aupres: 'Mairie', relance: 'telephone' },
    { id: 'titre', nom: 'Copie du titre de propriété', aupres: 'Confrère', relance: 'collab' },
    { id: 'observations', nom: 'Observations du confrère sur le projet d’acte', aupres: 'Confrère', relance: 'collab' },
    { id: 'etat_hypo', nom: 'État hypothécaire', aupres: 'Service de la publicité foncière', relance: 'aucune' },
    { id: 'permis', nom: 'Copie du permis de construire, de la déclaration d’achèvement ou de la conformité', aupres: 'Mairie', relance: 'auto', commune: true },
    { id: 'agence', nom: 'Pièce de l’agence (mandat, carte professionnelle)', aupres: 'Agence immobilière', relance: 'auto', avantSignature: true },
    { id: 'safer', nom: 'Purge SAFER (réponse dans le logiciel métier)', aupres: 'SAFER', relance: 'safer' },
    { id: 'sru', nom: 'Notification SRU (délai de rétractation)', aupres: 'Acquéreur', relance: 'aucune', sru: true },
    { id: 'etat_civil', nom: 'Extrait d’acte de naissance ou d’état civil (logiciel métier)', aupres: 'Logiciel métier', relance: 'assistante' },
    { id: 'autre', nom: 'Autre pièce', aupres: '', relance: 'collab' }
  ];
  var PAR_ID = {}; NATURES.forEach(function (n) { PAR_ID[n.id] = n; });
  function nature(id) { return PAR_ID[id] || PAR_ID.autre; }

  var MODES = {
    auto: 'Relance envoyée seule à 7 h 30',
    client: 'Message préparé, envoyé par le collaborateur',
    telephone: 'Relance par téléphone (collaborateur)',
    collab: 'Relance par le collaborateur',
    aucune: 'Pas de relance',
    assistante: 'Pas de relance ; vérification par l’assistante dans le logiciel métier à 15 jours',
    safer: 'Vérification par l’assistante à 15 jours (ou dès un mail de la SAFER) ; relance préparée pour le collaborateur à 18 jours'
  };
  var VERIF_ASSISTANTE = 15, RELANCE_SAFER = 18;

  var DELAI = 7, DELAI_PROCHE = 3, SEUIL_PROCHE = 15;

  function versDate(s) { var p = s.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function versChaine(d) { return d.toISOString().slice(0, 10); }
  function decaler(s, n) { var d = versDate(s); d.setUTCDate(d.getUTCDate() + n); return versChaine(d); }
  function jours(a, b) { return Math.round((versDate(b) - versDate(a)) / 86400000); }
  function fr(s) { return s ? s.split('-').reverse().join('/') : ''; }

  /* délai entre deux relances pour cette pièce, ce jour-là */
  function delaiDe(p, dossier, aujourdhui) {
    var sig = dossier && !dossier.signature_le && dossier.signature_prevue;
    if (sig && jours(aujourdhui, sig) >= 0 && jours(aujourdhui, sig) < SEUIL_PROCHE) return DELAI_PROCHE;
    return p.delai_jours > 0 ? p.delai_jours : DELAI;
  }

  /* État d'une pièce un jour donné.
     estOuvre(s) : fonction du calendrier (pas de relance le week-end ni un jour férié).
     Retour : { etat: recue|a_demander|attente|a_relancer|sans_relance, prochaine, mode, retard } */
  function situation(p, dossier, aujourdhui, estOuvre) {
    var n = nature(p.nature);
    if (p.recue_le) return { etat: 'recue', mode: n.relance };
    if (!p.demandee_le) return { etat: 'a_demander', mode: n.relance };
    if (n.relance === 'aucune') return { etat: 'sans_relance', mode: 'aucune' };
    var age = jours(p.demandee_le, aujourdhui), ouvre = !estOuvre || estOuvre(aujourdhui);
    if (n.relance === 'assistante') {
      var pa = decaler(p.demandee_le, VERIF_ASSISTANTE);
      return { etat: age >= VERIF_ASSISTANTE && ouvre ? 'a_verifier' : 'attente', prochaine: pa, mode: 'assistante', retard: age };
    }
    if (n.relance === 'safer') {
      var mail = (p.details || {}).mail_safer_le;
      var verif = (age >= VERIF_ASSISTANTE || !!mail) && ouvre;
      var depuisS = p.derniere_relance || decaler(p.demandee_le, RELANCE_SAFER - DELAI);
      var relS = age >= RELANCE_SAFER && ouvre && decaler(depuisS, DELAI) <= aujourdhui;
      return { etat: relS ? 'a_relancer' : (verif ? 'a_verifier' : 'attente'), verifier: verif, mail_safer: mail || null,
        prochaine: decaler(p.demandee_le, mail ? 0 : VERIF_ASSISTANTE), mode: 'safer', retard: age };
    }
    var depuis = p.derniere_relance || p.demandee_le;
    var prochaine = decaler(depuis, delaiDe(p, dossier, aujourdhui));
    var due = prochaine <= aujourdhui && (!estOuvre || estOuvre(aujourdhui));
    return { etat: due ? 'a_relancer' : 'attente', prochaine: prochaine, mode: n.relance, retard: jours(p.demandee_le, aujourdhui) };
  }

  /* Texte d'une relance envoyée seule (relances aux tiers) : objet et corps disent RELANCE et rappellent la date
     de la demande, pour qu'elle ne soit jamais prise pour une nouvelle demande (payante). */
  function texteRelance(p, dossier) {
    var n = nature(p.nature), lib = p.libelle || n.nom;
    var ref = [dossier.numero, dossier.intitule].filter(Boolean).join(' — ');
    var rang = (p.nb_relances || 0) + 1;
    return {
      objet: 'RELANCE' + (rang > 1 ? ' n° ' + rang : '') + ' — demande déjà formulée le ' + fr(p.demandee_le) + ' — ' + lib + (ref ? ' — ' + ref : ''),
      corps: 'Madame, Monsieur,\n\n' +
        'Nous revenons vers vous au sujet de notre demande du ' + fr(p.demandee_le) + ' : ' + lib + (ref ? ', dossier ' + ref : '') + '.\n\n' +
        'Il s’agit d’une RELANCE de cette demande déjà formulée, et non d’une nouvelle demande.' +
        (n.payante ? ' Merci de ne pas la traiter comme une nouvelle commande.' : '') + '\n\n' +
        'Sauf erreur de notre part, nous n’avons pas encore reçu ce document. Pourriez-vous nous indiquer où en est son traitement, ' +
        'ou nous l’adresser si vous l’avez déjà établi ?\n\n' +
        'Si vous l’avez adressé entre-temps, merci de ne pas tenir compte de ce message.\n\n' +
        'Bien cordialement,'
    };
  }

  /* Relance d'un CLIENT (19/12/2026) : jamais envoyée seule ; préparée ici, relue et envoyée par le collaborateur,
     depuis son Outlook, avec sa signature. Ton humain : le temps gagné sert la relation client.
     pieces : les pièces manquantes de ce client dans ce dossier (un seul message). */
  function texteRelanceClient(pieces, dossier) {
    var ref = dossier.intitule || '';
    var noms = pieces.map(function (p) { return p.libelle || nature(p.nature).nom; });
    var plus = pieces.length > 1;
    var depuis = pieces.map(function (p) { return p.demandee_le; }).filter(Boolean).sort()[0];
    var liste = plus ? noms.map(function (n) { return '- ' + n; }).join('\n') : noms[0];
    return {
      objet: (dossier.numero ? dossier.numero + ' — ' : '') + ref + ' — ' + (plus ? 'documents en attente' : noms[0]),
      corps: 'Bonjour,\n\n' +
        'Je me permets de revenir vers vous au sujet de votre dossier' + (ref ? ' « ' + ref + ' »' : '') + '.\n\n' +
        (plus ? 'Pour avancer, il nous manque encore les documents suivants' + (depuis ? ' (notre demande du ' + fr(depuis) + ')' : '') + ' :\n' + liste + '\n\n'
              : 'Pour avancer, il nous manque encore un document : ' + liste + (depuis ? ' (notre demande du ' + fr(depuis) + ')' : '') + '.\n\n') +
        'Pourriez-vous nous ' + (plus ? 'les ' : 'l’') + 'adresser dès que possible, en réponse à ce message ? ' +
        'Si vous rencontrez la moindre difficulté pour ' + (plus ? 'les ' : 'l’') + 'obtenir, n’hésitez pas à m’appeler : nous trouverons une solution ensemble.\n\n' +
        'Si vous nous ' + (plus ? 'les ' : 'l’') + 'avez adressé' + (plus ? 's' : '') + ' entre-temps, merci de ne pas tenir compte de ce message.\n\n' +
        'Bien cordialement,',
      telephone: 'Bonjour Madame / Monsieur, [votre nom], de FIDAL Notaires. Je vous appelle au sujet de votre dossier' + (ref ? ' « ' + ref + ' »' : '') + '. ' +
        'Il nous manque encore ' + (plus ? 'quelques documents : ' + noms.join(', ') : 'un document : ' + noms[0]) + '. ' +
        'Est-ce que vous pensez pouvoir nous ' + (plus ? 'les ' : 'l’') + 'adresser rapidement ? Y a-t-il une difficulté pour ' + (plus ? 'les ' : 'l’') + 'obtenir, sur laquelle je peux vous aider ?'
    };
  }

  /* DIA (lot 3, 20/12/2026) — délai de réponse : deux mois à compter de la RÉCEPTION de la déclaration par la mairie
     (art. L213-2 et R213-7 C. urb., vérifiés sur Légifrance) ; une demande de pièces ou de visite le SUSPEND
     (à la reprise : le reliquat, ou un mois s'il restait moins d'un mois). Le calcul ci-dessous ne connaît pas les suspensions. */
  function ajouterMois(s, n) {
    var p = s.split('-'), a = +p[0], m = +p[1] - 1 + n, j = +p[2];
    a += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    var dernier = new Date(Date.UTC(a, m + 1, 0)).getUTCDate();
    return versChaine(new Date(Date.UTC(a, m, Math.min(j, dernier))));
  }
  function finDelaiDIA(recueParMairie) { return recueParMairie ? ajouterMois(recueParMairie, 2) : null; }

  /* Renseignements gardés pour une pièce (colonne details) : seules ces clés sont acceptées */
  var DETAILS = { commune: 'texte', recue_mairie_le: 'date', service: 'texte', telephone: 'texte', interlocuteur: 'texte', civilite: 'texte',
    bien: 'texte', cadastre: 'texte', titulaire: 'texte', titulaire_contact: 'texte',
    presentee_le: 'date', mail_safer_le: 'date' };

  /* Fiche de rappel DIA : phrases dictées par JFD le 19/12/2026 (vocal), reprises telles quelles. */
  function ficheDIA(p, dossier, appelant) {
    var d = p.details || {}, envoi = p.demandee_le, recue = d.recue_mairie_le;
    var civ = d.civilite || 'Madame / Monsieur';
    return {
      fin_delai: finDelaiDIA(recue),
      ouverture: 'Bonjour ' + civ + (d.interlocuteur ? ' ' + d.interlocuteur : '') + ', ' + (appelant || '[votre nom]') + ', de FIDAL Notaires. ' +
        'Je me permets de vous contacter au sujet d’une déclaration d’intention d’aliéner qui porte sur un bien compris dans le périmètre de votre commune. ' +
        'J’aurais aimé m’assurer avec vous que vous l’avez bien reçue, et voir avec vous où en était son traitement. ' +
        'Est-ce que je peux vous donner l’adresse du bien, ou ses références cadastrales ?',
      objection_date: 'C’était une lettre recommandée, partie le ' + (envoi ? fr(envoi) : '[date d’envoi]') + ', et qui est arrivée chez vous le ' + (recue ? fr(recue) : '[date de réception]') + '.',
      objection_intercommunalite: 'Très bien. Est-ce que vous auriez, s’il vous plaît, les coordonnées mail ou téléphoniques de la personne ou du service qui s’en occupe ?',
      si_refus: 'Bon, c’est bien noté. Est-ce que vous pouvez me redonner le nom de l’entité ou de la communauté de communes qui est titulaire du droit de préemption ?',
      // 20/12/2026 (bloc B, arbitrage de JFD du 19/12 : enregistrement sur clic, après information de l'interlocuteur) —
      // phrase proposée par Claude, à valider par JFD
      information: 'Avant de commencer, je vous précise que je souhaiterais enregistrer notre échange, uniquement pour en garder une trace écrite dans le dossier. Cela vous convient-il ?',
      apres_refus: 'Ensuite : chercher le standard de cette entité et l’appeler pour obtenir l’adresse mail de la personne qui traite la DIA. Ne pas insister auprès de la mairie.'
    };
  }

  /* Communes particulières (lot 4, 20/12/2026) : clé de rapprochement d'un nom de commune
     (« Saint-Ouen-sur-Seine » = « saint ouen sur seine » = « ST OUEN SUR SEINE ») ; le département écrit
     entre parenthèses est gardé, pour distinguer les homonymes (« Saint-Denis (93) »). */
  function cleCommune(nom) {
    var s = String(nom || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ').trim();
    s = s.replace(/^st /, 'saint ').replace(/ st /g, ' saint ').replace(/^ste /, 'sainte ').replace(/ ste /g, ' sainte ');
    return s;
  }
  /* Ce que la commune change à la relance d'urbanisme : null si rien */
  function consigneUrbanisme(c) {
    if (!c) return null;
    var l = [];
    if (c.sans_cu) l.push('Pas de certificat d’urbanisme dans cette commune : notes de renseignements à aller chercher sur internet' + (c.nru_lien ? ' (' + c.nru_lien + ')' : '') + '.');
    if (c.urba_en_ligne) l.push('Demande et relance EN LIGNE seulement' + (c.urba_lien ? ' (' + c.urba_lien + ')' : '') + ' : pas de relance par courriel.');
    if (c.remarque) l.push(c.remarque);
    return l.length ? l.join(' ') : null;
  }

  /* Notification SRU (art. L271-1 CCH) : dix jours à compter du LENDEMAIN de la première présentation de la lettre ;
     dernier jour un samedi, un dimanche ou un jour férié → premier jour ouvrable suivant (art. 642 CPC). */
  function finDelaiSRU(presentee, estOuvre) {
    if (!presentee) return null;
    var fin = decaler(presentee, 10);
    if (estOuvre) { var garde = 0; while (!estOuvre(fin) && garde++ < 10) fin = decaler(fin, 1); }
    return fin;
  }
  /* Brouillon de relance à la SAFER (18 jours), préparé pour le collaborateur qui vérifie d'abord le logiciel métier */
  function texteRelanceSafer(p, dossier) {
    var ref = [dossier.numero, dossier.intitule].filter(Boolean).join(' — ');
    return {
      objet: 'RELANCE — notification du ' + fr(p.demandee_le) + ' — droit de préemption de la SAFER' + (ref ? ' — ' + ref : ''),
      corps: 'Madame, Monsieur,\n\nNous revenons vers vous au sujet de notre notification du ' + fr(p.demandee_le) + (ref ? ', dossier ' + ref : '') + '.\n\n' +
        'Il s’agit d’une RELANCE de cette notification déjà effectuée. Sauf erreur de notre part, nous n’avons pas encore reçu votre réponse. ' +
        'Pourriez-vous nous indiquer si la SAFER entend exercer son droit de préemption ?\n\n' +
        'Si vous nous avez répondu entre-temps, merci de ne pas tenir compte de ce message.\n\nBien cordialement,'
    };
  }

  var api = {
    finDelaiSRU: finDelaiSRU, texteRelanceSafer: texteRelanceSafer, VERIF_ASSISTANTE: VERIF_ASSISTANTE, RELANCE_SAFER: RELANCE_SAFER,
    cleCommune: cleCommune, consigneUrbanisme: consigneUrbanisme,
    finDelaiDIA: finDelaiDIA, ficheDIA: ficheDIA, DETAILS: DETAILS,
    NATURES: NATURES, MODES: MODES, nature: nature, situation: situation, delaiDe: delaiDe, texteRelance: texteRelance, texteRelanceClient: texteRelanceClient,
    DELAI: DELAI, DELAI_PROCHE: DELAI_PROCHE, SEUIL_PROCHE: SEUIL_PROCHE
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else racine.SuiviPieces = api;
})(this);
