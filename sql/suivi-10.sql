-- SUIVI — suivi-10.sql — écran « Relances clients » (bloc B, lot 2, 20/12/2026).
-- À exécuter UNE FOIS dans l'éditeur SQL de Neon (projet gentle-firefly-91584148),
-- AVANT d'envoyer la nouvelle version de api/suivi.js. Peut être rejoué sans dommage.

-- 1. Adresse du client à relancer, pièce par pièce (acquéreur et vendeur peuvent différer dans un même dossier)
ALTER TABLE suivi_piece ADD COLUMN IF NOT EXISTS destinataire text;

-- 2. Réglages de SUIVI (adresse du robot mise en copie cachée des relances clients)
CREATE TABLE IF NOT EXISTS suivi_reglage (
  cle     text PRIMARY KEY,
  valeur  text,
  maj_le  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON suivi_reglage TO "matrice_owner";
