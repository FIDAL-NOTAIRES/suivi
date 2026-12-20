-- SUIVI — suivi-11.sql — fiche de rappel téléphonique de la DIA (bloc B, lot 3, 20/12/2026).
-- À exécuter UNE FOIS dans l'éditeur SQL de Neon (projet gentle-firefly-91584148),
-- AVANT d'envoyer la nouvelle version de api/suivi.js. Peut être rejoué sans dommage.

-- Renseignements propres à une pièce (DIA : réception en mairie, service, numéro, interlocuteur, bien, cadastre…)
ALTER TABLE suivi_piece ADD COLUMN IF NOT EXISTS details jsonb NOT NULL DEFAULT '{}'::jsonb;
