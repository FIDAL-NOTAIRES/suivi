-- SUIVI — suivi-9.sql — pièces attendues et relances (bloc B de la ronde de nuit, arbitrages des 19 et 20/12/2026).
-- À exécuter UNE FOIS dans l'éditeur SQL de Neon (projet gentle-firefly-91584148),
-- AVANT d'envoyer la nouvelle version de api/suivi.js. Peut être rejoué sans dommage.

-- 1. Les pièces attendues de chaque dossier
CREATE TABLE IF NOT EXISTS suivi_piece (
  id                serial PRIMARY KEY,
  dossier_id        integer NOT NULL REFERENCES suivi_dossier(id) ON DELETE CASCADE,
  nature            text NOT NULL,             -- voir pieces.js (syndic, geometre, diagnostics, urbanisme…)
  libelle           text,                      -- précision : « état daté », « mesurage Carrez »…
  aupres            text,                      -- à qui la pièce a été demandée
  demandee_le       date,                      -- vide : pièce attendue, pas encore demandée
  derniere_relance  date,
  nb_relances       integer NOT NULL DEFAULT 0,
  recue_le          date,
  delai_jours       integer,                   -- rythme propre à la pièce (vide : 7 jours)
  cree_le           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS suivi_piece_dossier ON suivi_piece (dossier_id);
CREATE INDEX IF NOT EXISTS suivi_piece_ouvertes ON suivi_piece (dossier_id) WHERE recue_le IS NULL;

-- 2. La chronologie accepte les lignes « pièce » (demande, relance, réception)
ALTER TABLE suivi_evenement DROP CONSTRAINT IF EXISTS suivi_evenement_nature_check;
ALTER TABLE suivi_evenement ADD CONSTRAINT suivi_evenement_nature_check
  CHECK (nature IN ('note','etape','rappel','creation','echeance','delai','mail','piece'));

-- 3. Droits du rôle applicatif
GRANT SELECT, INSERT, UPDATE, DELETE ON suivi_piece TO "matrice_owner";
GRANT USAGE, SELECT ON SEQUENCE suivi_piece_id_seq TO "matrice_owner";
