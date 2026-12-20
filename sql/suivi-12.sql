-- SUIVI — suivi-12.sql — module « Communes particulières » (bloc B, lot 4, 20/12/2026).
-- À exécuter UNE FOIS dans l'éditeur SQL de Neon (projet gentle-firefly-91584148),
-- AVANT d'envoyer la nouvelle version de api/suivi.js. Peut être rejoué sans dommage.
-- La liste se remplit au fil de l'eau (signalements des collaborateurs) ; pas de base nationale.

CREATE TABLE IF NOT EXISTS suivi_commune (
  cle                text PRIMARY KEY,          -- nom normalisé (minuscules, sans accents ni tirets ; « (93) » gardé pour les homonymes)
  nom                text NOT NULL,
  code_postal        text,
  urba_en_ligne      boolean NOT NULL DEFAULT false,   -- demande d'urbanisme acceptée seulement en ligne
  urba_lien          text,                             -- adresse du service en ligne
  sans_cu            boolean NOT NULL DEFAULT false,   -- pas de certificat d'urbanisme : notes de renseignements sur internet (ex. Paris)
  nru_lien           text,
  titulaire_dpu      text,                             -- titulaire du droit de préemption s'il n'est pas la commune (intercommunalité…)
  titulaire_contact  text,                             -- coordonnées, pour l'APPEL DE RELANCE seulement (la DIA part toujours à la mairie)
  remarque           text,
  signale_par        text,
  maj_le             timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON suivi_commune TO "matrice_owner";
