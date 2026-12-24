-- Les e-mails d'information de VELOX sont activés par défaut, pour les comptes existants comme
-- pour les nouveaux. Ils ne partent qu'aux adresses vérifiées, et chacun peut se désinscrire
-- dans les paramètres ou par le lien présent dans chaque e-mail.
ALTER TABLE users ALTER COLUMN email_news SET DEFAULT TRUE;
UPDATE users SET email_news = TRUE;
