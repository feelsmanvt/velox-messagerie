# Design Zouplin : la planche de référence

Planche unique pour tous les designs de Zouplin : https://claude.ai/artifact/ScBw5tYduYoXYAKeDDMm4L

Elle est publique : toute personne qui a le lien peut la voir. N'y mettre ni secret ni donnée réelle.

## Comment l'utiliser

1. Une nouvelle fonctionnalité s'ajoute sur cette planche, dans une nouvelle rangée. On ne crée pas d'autre planche.
   Les 31 pages du menu sont rangées en trois groupes : « À valider » (maquettes à relire), « Fait » (nouveautés déjà codées, par sujet) et « Application » (copies des écrans existants). Une page « À valider » passe dans « Fait » quand elle est codée. Rester sous une quinzaine d’écrans par page : au-delà, la vue d’ensemble affiche des hachures.
2. On dessine d'abord, on recueille les avis, puis on code.
3. Un écran qui existe déjà se copie depuis la vraie application (structure et CSS réels, 1280 × 800 sur PC, 390 × 844 sur téléphone), avec un serveur de test et des personnes inventées. On ne le redessine pas à la main.
4. Quand le code s'écarte du dessin, on met l'écran à jour.
5. Les fichiers sources des écrans sont copiés dans [design/](design/). La planche en ligne fait foi : la relire avant de la modifier.

## Pages

| Page | Rangées | Écrans |
|---|---|---|
| Fait · Panneau Minecraft | 86 à 88 | 14 |
| Fait · Bordures, âge et textes | 89 à 90 | 5 |
| Fait · Fin de Zouplin+, quêtes et boosts | 83 à 85 | 6 |
| Fait · QR code, appareils, code d’urgence | 65 à 67 | 6 |
| Fait · Messages, capsules et dépenses | 68 à 70 | 11 |
| Fait · Vocal organisé et nouveaux jeux | 71 à 74 | 11 |
| Fait · Tournois, formulaires, mode calme | 75 à 77 | 13 |
| Fait · Prêts, temps de jeu, examens | 78 à 79 | 7 |
| Fait · Dépôts, couleurs, traductions | 80 à 82 | 6 |
| Fait · Bot GitHub | 64 | 4 |
| Fait · Modération | 45 à 47 | 11 |
| Fait · Amis et stories | 48 à 51 | 11 |
| Fait · Lapin, thèmes et saisons | 52 à 54 | 7 |
| Fait · Travail et révisions | 55 à 57 | 9 |
| Fait · Bots et automatisations | 58 à 59 | 7 |
| Fait · PC, tablette et bulles | 60 à 61 | 6 |
| Fait · Aide, langues, accessibilité | 62 à 63 | 8 |
| Fait · Sondages, projets, traduction | 1 à 3 | 12 |
| Fait · Spoilers, anti-raid, accueil, clés d’accès | 22 à 25 | 15 |
| Fait · Vue unique, retouche, listes, dates | 26 à 29 | 15 |
| Fait · Sécurité et connexion | 30 à 33 | 14 |
| Fait · Activités et jeux en appel | 34 à 37 | 15 |
| Fait · Page publique, candidatures, alliés | 38 à 41 | 15 |
| Fait · Avis, sauvegarde, invitations | 42 à 44 | 11 |
| Fait · Mise à jour | 12 à 13 | 8 |
| Fait · État des services | 20 à 21 | 6 |
| Application · Compte et messages | 4 à 5 | 15 |
| Application · Serveurs | 6 à 7 | 16 |
| Application · Vocal et modération | 8 à 9 | 11 |
| Application · Paramètres | 10 | 16 |
| Application · Téléphone | 11 | 6 |

## Écrans

### À valider

Rien pour le moment.

### Fait

#### Panneau Minecraft

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 86. Relier et régler | 1. Relier un serveur | `design/McRelier.dc.html` | codé |
| 86. Relier et régler | 2. Droits, chat et alertes | `design/McReglages.dc.html` | codé |
| 86. Relier et régler | 3. Démarrage à distance | `design/McHebergeur.dc.html` | codé |
| 86. Relier et régler | 4. Relier son compte | `design/McCompte.dc.html` | codé |
| 87. Le panneau | 5. Infos | `design/McInfos.dc.html` | codé |
| 87. Le panneau | 6. Serveur éteint | `design/McHorsLigne.dc.html` | codé |
| 87. Le panneau | 7. Joueurs | `design/McJoueurs.dc.html` | codé |
| 87. Le panneau | 8. Inventaire | `design/McInventaire.dc.html` | codé |
| 87. Le panneau | 9. Carte en direct | `design/McCarte.dc.html` | codé |
| 88. Chat, statistiques et console | 10. Chat relié | `design/McChat.dc.html` | codé |
| 88. Chat, statistiques et console | 11. Statistiques | `design/McStats.dc.html` | codé |
| 88. Chat, statistiques et console | 12. Console | `design/McConsole.dc.html` | codé |
| 88. Chat, statistiques et console | 13. Joueurs sur téléphone | `design/TelMinecraft.dc.html` | codé |
| 88. Chat, statistiques et console | 14. Carte sur téléphone | `design/TelMcCarte.dc.html` | codé |

#### Bordures, âge et textes

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 89. Bordures de carte de profil | 1. Choisir une bordure | `design/ProfilBordure.dc.html` | codé |
| 89. Bordures de carte de profil | 2. Les quatre bordures portées | `design/ProfilPorte.dc.html` | codé |
| 89. Bordures de carte de profil | 3. Sur téléphone | `design/TelBordure.dc.html` | codé |
| 90. Inscription et textes légaux | 4. Âge et conditions | `design/InscriptionAge.dc.html` | codé |
| 90. Inscription et textes légaux | 5. Politique de confidentialité | `design/PageLegale.dc.html` | codé |

#### Fin de Zouplin+, quêtes et boosts

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 83. Effets de profil par les quêtes | 1. Quêtes de la semaine | `design/QuetesEffets.dc.html` | codé le 31/12/2026 |
| 83. Effets de profil par les quêtes | 2. Effet de profil | `design/EffetsProfil.dc.html` | codé le 31/12/2026 |
| 84. Boosts gratuits et page d’accueil | 3. Booster un serveur | `design/ServeurBooster.dc.html` | codé le 31/12/2026 |
| 84. Boosts gratuits et page d’accueil | 4. Serveurs mis en avant | `design/AccueilServeursBoosts.dc.html` | codé le 31/12/2026 |
| 85. Soutien et grade testeur | 5. Soutenir Zouplin | `design/SoutenirZouplin.dc.html` | codé le 31/12/2026 |
| 85. Soutien et grade testeur | 6. Grades Testeur et Soutien | `design/GradeTesteur.dc.html` | codé le 31/12/2026 |

#### QR code, appareils, code d’urgence

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 65. Se connecter avec son téléphone | 1. Connexion par QR code | `design/QrConnexion.dc.html` | codé le 31/12/2026 |
| 65. Se connecter avec son téléphone | 2. Accepter sur le téléphone | `design/TelQrAccepter.dc.html` | codé le 31/12/2026 |
| 66. Appareil prêté ou perdu | 3. Session sur un ordinateur prêté | `design/SessionPretee.dc.html` | codé le 31/12/2026 |
| 66. Appareil prêté ou perdu | 4. Effacer un appareil perdu | `design/AppareilEffacer.dc.html` | codé le 31/12/2026 |
| 67. Code d’urgence | 5. Régler le code d’urgence | `design/TelCodeUrgence.dc.html` | codé le 31/12/2026 |
| 67. Code d’urgence | 6. Ce que voit l’autre personne | `design/TelUrgenceVue.dc.html` | codé le 31/12/2026 |

#### Messages, capsules et dépenses

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 68. Écrire et retrouver | 1. Brouillon repris du téléphone | `design/BrouillonPartout.dc.html` | codé le 31/12/2026 |
| 68. Écrire et retrouver | 2. Choisir plusieurs messages | `design/ChoixMultiple.dc.html` | codé le 31/12/2026 |
| 68. Écrire et retrouver | 3. Discussion avec soi-même | `design/DiscussionSoi.dc.html` | codé le 31/12/2026 |
| 68. Écrire et retrouver | 4. Prévenir sans réponse | `design/Relance.dc.html` | codé le 31/12/2026 |
| 69. Capsules et comparaison | 5. Créer une capsule | `design/CapsuleCreer.dc.html` | codé le 31/12/2026 |
| 69. Capsules et comparaison | 6. Une capsule fermée, une ouverte | `design/CapsuleSalon.dc.html` | codé le 31/12/2026 |
| 69. Capsules et comparaison | 7. Comparer deux images | `design/AvantApres.dc.html` | codé le 31/12/2026 |
| 70. Dépenses, répétition et place | 8. Dépenses de groupe | `design/Depenses.dc.html` | codé le 31/12/2026 |
| 70. Dépenses, répétition et place | 9. Ajouter une dépense | `design/DepenseAjouter.dc.html` | codé le 31/12/2026 |
| 70. Dépenses, répétition et place | 10. Message qui se répète | `design/MessageRepete.dc.html` | codé le 31/12/2026 |
| 70. Dépenses, répétition et place | 11. Mes plus gros fichiers | `design/FaireDeLaPlace.dc.html` | codé le 31/12/2026 |

#### Vocal organisé et nouveaux jeux

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 71. Régler un appel | 1. Flouter l’arrière-plan | `design/FlouCamera.dc.html` | codé le 31/12/2026 |
| 71. Régler un appel | 2. Passer l’appel sur un autre appareil | `design/PasserAppel.dc.html` | codé le 31/12/2026 |
| 71. Régler un appel | 3. Voix prioritaire et salle d’attente | `design/VocalReglages.dc.html` | codé le 31/12/2026 |
| 71. Régler un appel | 4. Accepter les entrées | `design/SalleAttente.dc.html` | codé le 31/12/2026 |
| 72. Parler à plusieurs | 5. Tour de parole | `design/TourParole.dc.html` | codé le 31/12/2026 |
| 72. Parler à plusieurs | 6. Répartir en petits groupes | `design/PetitsGroupes.dc.html` | codé le 31/12/2026 |
| 73. Nouveaux jeux | 7. Bataille navale | `design/JeuBataille.dc.html` | codé le 31/12/2026 |
| 73. Nouveaux jeux | 8. Échecs | `design/JeuEchecs.dc.html` | codé le 31/12/2026 |
| 73. Nouveaux jeux | 9. Petit bac | `design/JeuPetitBac.dc.html` | codé le 31/12/2026 |
| 73. Nouveaux jeux | 10. Loup-garou | `design/JeuLoupGarou.dc.html` | codé le 31/12/2026 |
| 74. Sur téléphone | 11. L’appel arrive sur le téléphone | `design/TelAppelRepris.dc.html` | codé le 31/12/2026 |

#### Tournois, formulaires, mode calme

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 75. Tournois et défi | 1. Créer un tournoi | `design/TournoiCreer.dc.html` | codé le 31/12/2026 |
| 75. Tournois et défi | 2. Tableau du tournoi | `design/TournoiTableau.dc.html` | codé le 31/12/2026 |
| 75. Tournois et défi | 3. Scores différents | `design/TournoiLitige.dc.html` | codé le 31/12/2026 |
| 75. Tournois et défi | 4. Défi entre serveurs | `design/DefiServeurs.dc.html` | codé le 31/12/2026 |
| 76. Formulaires, agenda et affiche | 5. Créer un formulaire | `design/FormulaireCreer.dc.html` | codé le 31/12/2026 |
| 76. Formulaires, agenda et affiche | 6. Résultats en graphiques | `design/FormulaireResultats.dc.html` | codé le 31/12/2026 |
| 76. Formulaires, agenda et affiche | 7. Suivre l’agenda | `design/AgendaSuivre.dc.html` | codé le 31/12/2026 |
| 76. Formulaires, agenda et affiche | 8. Affiche d’invitation | `design/AfficheInvitation.dc.html` | codé le 31/12/2026 |
| 77. Modération | 9. Bouton Calme | `design/ModeCalme.dc.html` | codé le 31/12/2026 |
| 77. Modération | 10. Serveur en mode calme | `design/CalmeEnCours.dc.html` | codé le 31/12/2026 |
| 77. Modération | 11. Raisons toutes prêtes | `design/RaisonsPretes.dc.html` | codé le 31/12/2026 |
| 77. Modération | 12. Images déjà supprimées | `design/ImageBloquee.dc.html` | codé le 31/12/2026 |
| 77. Modération | 13. Essayer l’AutoMod | `design/AutomodEssai.dc.html` | codé le 31/12/2026 |

#### Prêts, temps de jeu, examens

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 78. Entre amis | 1. L’heure chez l’autre | `design/HeureAutre.dc.html` | codé le 31/12/2026 |
| 78. Entre amis | 2. Montrer mon heure et mon statut | `design/HeureReglage.dc.html` | codé le 31/12/2026 |
| 78. Entre amis | 3. Question du jour | `design/QuestionJour.dc.html` | codé le 31/12/2026 |
| 78. Entre amis | 4. Prêts | `design/PretsListe.dc.html` | codé le 31/12/2026 |
| 79. Jeu et études | 5. Mon temps de jeu | `design/TempsDeJeu.dc.html` | codé le 31/12/2026 |
| 79. Jeu et études | 6. Répondre depuis le jeu | `design/RepondreJeu.dc.html` | codé le 31/12/2026 |
| 79. Jeu et études | 7. Planning de révision | `design/PlanningRevision.dc.html` | codé le 31/12/2026 |

#### Dépôts, couleurs, traductions

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 80. Bots | 1. Galerie d’automatisations | `design/AutoGalerie.dc.html` | codé le 31/12/2026 |
| 80. Bots | 2. Relier GitLab ou Codeberg | `design/BotGitlab.dc.html` | codé le 31/12/2026 |
| 81. Accessibilité | 3. Couleurs et formes | `design/Daltonien.dc.html` | codé le 31/12/2026 |
| 81. Accessibilité | 4. Signal visuel | `design/SignalVisuel.dc.html` | codé le 31/12/2026 |
| 82. Traductions par les membres | 5. Proposer une traduction | `design/TraductionProposer.dc.html` | codé le 31/12/2026 |
| 82. Traductions par les membres | 6. Relire les propositions | `design/TraductionsEquipe.dc.html` | codé le 31/12/2026 |

#### Bot GitHub

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 64. Annoncer les nouvelles d’un dépôt GitHub | 1. Régler le bot | `design/BotGithub.dc.html` | codé le 31/12/2026 |
| 64. Annoncer les nouvelles d’un dépôt GitHub | 2. Relier un dépôt | `design/GithubRelier.dc.html` | codé le 31/12/2026 |
| 64. Annoncer les nouvelles d’un dépôt GitHub | 3. Les messages dans le salon | `design/GithubSalon.dc.html` | codé le 31/12/2026 |
| 64. Annoncer les nouvelles d’un dépôt GitHub | 4. Sur téléphone | `design/TelGithub.dc.html` | codé le 31/12/2026 |

#### Modération

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 45. Signalements | 1. Signaler un message | `design/SignalerQui.dc.html` | codé le 31/12/2026 |
| 45. Signalements | 2. Signalements du serveur | `design/ModFile.dc.html` | codé le 31/12/2026 |
| 45. Signalements | 3. Traiter un signalement | `design/ModCas.dc.html` | codé le 31/12/2026 |
| 45. Signalements | 4. Statistiques de modération | `design/ModStats.dc.html` | codé le 31/12/2026 |
| 46. Sanctions, planning et quarantaine | 5. Sanctions progressives | `design/ModSanctions.dc.html` | codé le 31/12/2026 |
| 46. Sanctions, planning et quarantaine | 6. Planning de l'équipe | `design/ModPlanning.dc.html` | codé le 31/12/2026 |
| 46. Sanctions, planning et quarantaine | 7. Bot Quarantaine | `design/BotQuarantaine.dc.html` | codé le 31/12/2026 |
| 46. Sanctions, planning et quarantaine | 8. Vu par la personne isolée | `design/QuarantaineVue.dc.html` | codé le 31/12/2026 |
| 47. Contester un bannissement | 9. Bot Contestation | `design/BotContestation.dc.html` | codé le 31/12/2026 |
| 47. Contester un bannissement | 10. Contester un bannissement | `design/ContesterDemande.dc.html` | codé le 31/12/2026 |
| 47. Contester un bannissement | 11. Une demande vue par l’équipe | `design/ContesterEquipe.dc.html` | codé le 31/12/2026 |

#### Amis et stories

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 48. Stories et listes d’amis | 1. Stories et listes d’amis | `design/StoriesAmis.dc.html` | codé le 31/12/2026 |
| 48. Stories et listes d’amis | 2. Créer une story | `design/StoryCreer.dc.html` | codé le 31/12/2026 |
| 48. Stories et listes d’amis | 3. Surnom privé | `design/SurnomPrive.dc.html` | codé le 31/12/2026 |
| 49. Anniversaires, quêtes et parrainage | 4. Mon anniversaire | `design/AnniversaireReglage.dc.html` | codé le 31/12/2026 |
| 49. Anniversaires, quêtes et parrainage | 5. Le bot Anniversaires | `design/AnniversaireSalon.dc.html` | codé le 31/12/2026 |
| 49. Anniversaires, quêtes et parrainage | 6. Quêtes de la semaine | `design/Quetes.dc.html` | codé le 31/12/2026 |
| 49. Anniversaires, quêtes et parrainage | 7. Parrainage | `design/Parrainage.dc.html` | codé le 31/12/2026 |
| 50. S’organiser entre amis | 8. Trouver des joueurs | `design/ChercheJoueurs.dc.html` | codé le 31/12/2026 |
| 50. S’organiser entre amis | 9. Trouver une date | `design/TrouverDate.dc.html` | codé le 31/12/2026 |
| 51. Les stories sur téléphone | 10. Regarder une story | `design/TelStory.dc.html` | codé le 31/12/2026 |
| 51. Les stories sur téléphone | 11. Qui a vu ma story | `design/TelStoryVues.dc.html` | codé le 31/12/2026 |

#### Lapin, thèmes et saisons

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 52. Le lapin | 1. Lapin à personnaliser | `design/LievreEditeur.dc.html` | codé le 31/12/2026 |
| 52. Le lapin | 2. Lapin des flammes | `design/LievreFlamme.dc.html` | codé le 31/12/2026 |
| 52. Le lapin | 3. Le lapin dans la conversation | `design/LievreConversation.dc.html` | codé le 31/12/2026 |
| 53. Autocollants, thèmes et saisons | 4. Créer un autocollant | `design/AutocollantCreer.dc.html` | codé le 31/12/2026 |
| 53. Autocollants, thèmes et saisons | 5. Éditeur de thème sans code | `design/ThemeEditeur.dc.html` | codé le 31/12/2026 |
| 53. Autocollants, thèmes et saisons | 6. Saison : Noël | `design/SaisonNoel.dc.html` | codé le 31/12/2026 |
| 54. Le lapin sur téléphone | 7. Mon lapin sur téléphone | `design/TelLievre.dc.html` | codé le 31/12/2026 |

#### Travail et révisions

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 55. Tableur et projets | 1. Salon tableur | `design/SalonTableur.dc.html` | codé le 31/12/2026 |
| 55. Tableur et projets | 2. Historique du tableur | `design/TableurHistorique.dc.html` | codé le 31/12/2026 |
| 55. Tableur et projets | 3. Vue calendrier des projets | `design/ProjetCalendrier.dc.html` | codé le 31/12/2026 |
| 55. Tableur et projets | 4. Transformer un message en tâche | `design/MessageTache.dc.html` | codé le 31/12/2026 |
| 56. Révisions et réunions | 5. Cartes de révision : paquets | `design/CartesPaquets.dc.html` | codé le 31/12/2026 |
| 56. Révisions et réunions | 6. Cartes de révision : réviser | `design/CartesReviser.dc.html` | codé le 31/12/2026 |
| 56. Révisions et réunions | 7. Activer les comptes rendus | `design/ReunionReglage.dc.html` | codé le 31/12/2026 |
| 56. Révisions et réunions | 8. Compte rendu pendant un appel | `design/ReunionAppel.dc.html` | codé le 31/12/2026 |
| 57. Réviser sur téléphone | 9. Réviser sur téléphone | `design/TelCartes.dc.html` | codé le 31/12/2026 |

#### Bots et automatisations

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 58. Automatisations et réponses | 1. Automatisations | `design/AutoListe.dc.html` | codé le 31/12/2026 |
| 58. Automatisations et réponses | 2. Créer une automatisation | `design/AutoEditeur.dc.html` | codé le 31/12/2026 |
| 58. Automatisations et réponses | 3. Bot Réponses automatiques | `design/BotReponses.dc.html` | codé le 31/12/2026 |
| 59. Économie et outils pour développeurs | 4. Bot Économie | `design/BotEconomie.dc.html` | codé le 31/12/2026 |
| 59. Économie et outils pour développeurs | 5. Boutique et jeux du serveur | `design/EconomieBoutique.dc.html` | codé le 31/12/2026 |
| 59. Économie et outils pour développeurs | 6. Kit Python et JavaScript | `design/KitDev.dc.html` | codé le 31/12/2026 |
| 59. Économie et outils pour développeurs | 7. Journal des webhooks | `design/WebhookJournal.dc.html` | codé le 31/12/2026 |

#### PC, tablette et bulles

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 60. Application PC et tablette | 1. Lancer Zouplin avec Windows | `design/PcDemarrage.dc.html` | codé le 31/12/2026 |
| 60. Application PC et tablette | 2. Raccourcis clavier | `design/PcRaccourcis.dc.html` | codé le 31/12/2026 |
| 60. Application PC et tablette | 3. Affichage tablette | `design/TabletteCote.dc.html` | codé le 31/12/2026 |
| 61. Android | 4. Bulle de discussion | `design/TelBulle.dc.html` | codé le 31/12/2026 |
| 61. Android | 5. Réglage des bulles | `design/TelBulleReglage.dc.html` | codé le 31/12/2026 |
| 61. Android | 6. Raccourcis d'icône | `design/TelRaccourcis.dc.html` | codé le 31/12/2026 |

#### Aide, langues, accessibilité

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 62. Aide et idées | 1. Visite guidée | `design/VisiteGuidee.dc.html` | codé le 31/12/2026 |
| 62. Aide et idées | 2. Boîte à idées publique | `design/BoiteIdees.dc.html` | codé le 31/12/2026 |
| 62. Aide et idées | 3. Feuille de route publique | `design/FeuilleRoute.dc.html` | codé le 31/12/2026 |
| 62. Aide et idées | 4. Signaler un bug | `design/SignalerBug.dc.html` | codé le 31/12/2026 |
| 63. Langues et accessibilité | 5. Allemand et portugais | `design/Langues.dc.html` | codé le 31/12/2026 |
| 63. Langues et accessibilité | 6. Lecture, dictée, police et clavier | `design/AccessReglages.dc.html` | codé le 31/12/2026 |
| 63. Langues et accessibilité | 7. Écouter et dicter | `design/AccessDictee.dc.html` | codé le 31/12/2026 |
| 63. Langues et accessibilité | 8. Tout faire au clavier | `design/AccessClavier.dc.html` | codé le 31/12/2026 |

#### Sondages, projets, traduction

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 1. Sondages | Sondage dans un salon | `design/Main.dc.html` | codé (`Polls.tsx`) |
| 1. Sondages | Créer un sondage | `design/SondageCreer.dc.html` | codé (`Polls.tsx`) |
| 1. Sondages | Résultats cachés et sondage fermé | `design/SondageEtats.dc.html` | codé (`Polls.tsx`) |
| 2. Projets | Kanban | `design/ProjetKanban.dc.html` | codé (`Project.tsx`) |
| 2. Projets | Détail d'une tâche | `design/ProjetTache.dc.html` | codé (`Project.tsx`) |
| 2. Projets | Projet sur téléphone | `design/ProjetTelephone.dc.html` | codé (`Project.tsx`) |
| 3. Communication | Boîte de réception | `design/BoiteReception.dc.html` | codé (`Inbox.tsx`) |
| 3. Communication | Messages programmés, modifiables | `design/MessagesDifferes.dc.html` | codé (`Scheduled.tsx`) |
| 3. Communication | Traduction à la demande | `design/Traduction.dc.html` | codé (`Translate.tsx`, `lib/ai.ts`) |
| 3. Communication | Discussion temporaire | `design/DiscussionTemporaire.dc.html` | codé (`Discussion.tsx`) |
| 3. Communication | Message vocal en texte | `design/TranscriptionVocale.dc.html` | codé (`VoicePlayer.tsx`, `lib/ai.ts`) |
| 3. Communication | Emojis à la place du clavier (téléphone) | `design/ClavierEmojis.dc.html` | codé (`Chat.tsx`, `lib/keyboard.ts`) |

#### Spoilers, anti-raid, accueil, clés d’accès

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 22. Messagerie et tableau d’honneur | 1. Images en spoiler : à l’envoi | `design/SpoilerEnvoi.dc.html` | codé le 31/12/2026 |
| 22. Messagerie et tableau d’honneur | 2. Images en spoiler : dans le salon | `design/SpoilerSalon.dc.html` | codé le 31/12/2026 |
| 22. Messagerie et tableau d’honneur | 3. Tableau d’honneur : le salon | `design/HonneurSalon.dc.html` | codé le 31/12/2026 |
| 22. Messagerie et tableau d’honneur | 4. Tableau d’honneur : les réglages | `design/HonneurReglages.dc.html` | codé le 31/12/2026 |
| 23. Anti-raid et accueil guidé | 5. Anti-raid : l’alerte | `design/RaidAlerte.dc.html` | codé le 31/12/2026 |
| 23. Anti-raid et accueil guidé | 6. Anti-raid : les réglages | `design/RaidReglages.dc.html` | codé le 31/12/2026 |
| 23. Anti-raid et accueil guidé | 7. Accueil guidé : le nouveau membre | `design/AccueilQuestions.dc.html` | codé le 31/12/2026 |
| 23. Anti-raid et accueil guidé | 8. Accueil guidé : les réglages | `design/AccueilReglages.dc.html` | codé le 31/12/2026 |
| 24. Clés d’accès et hors ligne | 9. Clé d’accès : se connecter | `design/CleConnexion.dc.html` | codé le 31/12/2026 |
| 24. Clés d’accès et hors ligne | 10. Clé d’accès : nouvel appareil | `design/CleNouvelAppareil.dc.html` | codé le 31/12/2026 |
| 24. Clés d’accès et hors ligne | 11. Clés d’accès : les gérer | `design/CleReglages.dc.html` | codé le 31/12/2026 |
| 24. Clés d’accès et hors ligne | 12. Lecture hors ligne : les réglages | `design/HorsLigneReglages.dc.html` | codé le 31/12/2026 |
| 25. Sur téléphone | 13. Répondre depuis la notification | `design/TelReponse.dc.html` | codé le 31/12/2026 |
| 25. Sur téléphone | 14. Partager vers Zouplin | `design/TelPartage.dc.html` | codé le 31/12/2026 |
| 25. Sur téléphone | 15. Lire et écrire hors ligne | `design/TelHorsLigne.dc.html` | codé le 31/12/2026 |

#### Vue unique, retouche, listes, dates

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 26. Photo à vue unique | 1. Vue unique : à l’envoi | `design/VueEnvoi.dc.html` | codé le 31/12/2026 |
| 26. Photo à vue unique | 2. Vue unique : dans la conversation | `design/VueConversation.dc.html` | codé le 31/12/2026 |
| 26. Photo à vue unique | 3. Vue unique : la photo ouverte | `design/VueOuverte.dc.html` | codé le 31/12/2026 |
| 27. Retouche avant envoi et listes à cocher | 4. Retouche : dessiner et écrire | `design/RetoucheDessin.dc.html` | codé le 31/12/2026 |
| 27. Retouche avant envoi et listes à cocher | 5. Retouche : flouter une zone | `design/RetoucheFlou.dc.html` | codé le 31/12/2026 |
| 27. Retouche avant envoi et listes à cocher | 6. Liste à cocher : la créer | `design/ListeCreer.dc.html` | codé le 31/12/2026 |
| 27. Retouche avant envoi et listes à cocher | 7. Liste à cocher : dans le salon | `design/ListeSalon.dc.html` | codé le 31/12/2026 |
| 28. Code, formules et dates | 8. Couleurs du code et bouton Copier | `design/CodeCouleurs.dc.html` | codé le 31/12/2026 |
| 28. Code, formules et dates | 9. Formules mathématiques | `design/Formules.dc.html` | codé le 31/12/2026 |
| 28. Code, formules et dates | 10. Aller à une date : choisir le jour | `design/DateChoix.dc.html` | codé le 31/12/2026 |
| 28. Code, formules et dates | 11. Aller à une date : le jour choisi | `design/DateArrivee.dc.html` | codé le 31/12/2026 |
| 29. Sur téléphone | 12. Vue unique | `design/TelVueUnique.dc.html` | codé le 31/12/2026 |
| 29. Sur téléphone | 13. Retoucher une image | `design/TelRetouche.dc.html` | codé le 31/12/2026 |
| 29. Sur téléphone | 14. Liste à cocher | `design/TelListe.dc.html` | codé le 31/12/2026 |
| 29. Sur téléphone | 15. Aller à une date | `design/TelDate.dc.html` | codé le 31/12/2026 |

#### Sécurité et connexion

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 30. Vérifier un contact et discussions masquées | 1. Vérifier un contact : comparer le code | `design/VerifCode.dc.html` | codé (`apps/web/src/components/Verify.tsx`) |
| 30. Vérifier un contact et discussions masquées | 2. Vérifier un contact : le code a changé | `design/VerifChange.dc.html` | codé (`apps/web/src/components/Verify.tsx`) |
| 30. Vérifier un contact et discussions masquées | 3. Discussions masquées : choisir le code | `design/MasquerCode.dc.html` | codé (`apps/web/src/components/Masked.tsx`) |
| 30. Vérifier un contact et discussions masquées | 4. Discussions masquées : les retrouver | `design/MasquerRetrouver.dc.html` | codé (`apps/web/src/components/Shell.tsx`) |
| 31. Alerte de nouvelle connexion | 5. Nouvelle connexion : le mail reçu | `design/AlerteMail.dc.html` | codé (`server/core/auth/guard.rs`) |
| 31. Alerte de nouvelle connexion | 6. « Ce n’est pas moi » : confirmer | `design/AlerteConfirmer.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 31. Alerte de nouvelle connexion | 7. « Ce n’est pas moi » : compte protégé | `design/AlerteFaite.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 32. Mot de passe volé et compte en pause | 8. Mot de passe déjà volé | `design/MotDePasseVole.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 32. Mot de passe volé et compte en pause | 9. Compte en pause : ce que voit la personne | `design/ComptePause.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 33. Sur téléphone | 10. Verrouillage de l’application | `design/TelVerrou.dc.html` | codé (`apps/android/app/src/main/java/org/velox/app/LockView.kt`) |
| 33. Sur téléphone | 11. Réglages du verrouillage | `design/TelVerrouReglages.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 33. Sur téléphone | 12. Écran protégé | `design/TelRecents.dc.html` | codé (`apps/android/app/src/main/java/org/velox/app/MainActivity.kt`) |
| 33. Sur téléphone | 13. Vérifier un contact | `design/TelVerifier.dc.html` | codé (`apps/web/src/components/Verify.tsx`) |
| 33. Sur téléphone | 14. Alerte de nouvelle connexion | `design/TelAlerte.dc.html` | codé (`apps/android/app/src/main/java/org/velox/app/Notifications.kt`) |

#### Activités et jeux en appel

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 34. Regarder, écouter et dessiner ensemble | 1. Lancer une activité | `design/ActivitesMenu.dc.html` | codé (`apps/web/src/components/Activities.tsx`) |
| 34. Regarder, écouter et dessiner ensemble | 2. Regarder une vidéo ensemble | `design/RegarderEnsemble.dc.html` | codé (`apps/web/src/components/ActivityPlayer.tsx`) |
| 34. Regarder, écouter et dessiner ensemble | 3. Écouter de la musique ensemble | `design/EcouterEnsemble.dc.html` | codé (`apps/web/src/components/Activities.tsx`) |
| 34. Regarder, écouter et dessiner ensemble | 4. Tableau blanc | `design/TableauBlanc.dc.html` | codé (`apps/web/src/components/ActivityBoard.tsx`) |
| 35. Jeux et écran partagé | 5. Puissance 4 | `design/JeuPuissance4.dc.html` | codé (`apps/web/src/components/Activities.tsx`) |
| 35. Jeux et écran partagé | 6. Dessin à deviner | `design/JeuDessin.dc.html` | codé (`apps/web/src/components/Activities.tsx`) |
| 35. Jeux et écran partagé | 7. Quiz | `design/JeuQuiz.dc.html` | codé (`apps/web/src/components/Activities.tsx`) |
| 35. Jeux et écran partagé | 8. Annoter un écran partagé | `design/AnnoterEcran.dc.html` | codé (`apps/web/src/components/Annotate.tsx`) |
| 36. Absence, affichage en jeu et sons | 9. Salon d’absence | `design/SalonAbsence.dc.html` | codé (`apps/web/src/components/ServerSettings.tsx`) |
| 36. Absence, affichage en jeu et sons | 10. Affichage en jeu sur PC | `design/EnJeu.dc.html` | codé (`apps/desktop/src-tauri/src/overlay.rs`) |
| 36. Absence, affichage en jeu et sons | 11. Régler l’affichage en jeu | `design/EnJeuReglages.dc.html` | codé (`apps/web/src/components/OverlaySettings.tsx`) |
| 36. Absence, affichage en jeu et sons | 12. Un son différent selon la personne | `design/SonPersonnel.dc.html` | codé (`apps/web/src/components/PersonSounds.tsx`) |
| 37. Sur téléphone | 13. Regarder ensemble | `design/TelRegarder.dc.html` | codé (`apps/web/src/components/ActivityPlayer.tsx`) |
| 37. Sur téléphone | 14. Tableau blanc | `design/TelTableau.dc.html` | codé (`apps/web/src/components/ActivityBoard.tsx`) |
| 37. Sur téléphone | 15. Morpion | `design/TelMorpion.dc.html` | codé (`apps/web/src/components/Activities.tsx`) |

#### Page publique, candidatures, alliés

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 38. Page publique et vitrine | 1. La page publique, sans compte | `design/PagePublique.dc.html` | codé (`apps/web/src/components/ServerPages.tsx`) |
| 38. Page publique et vitrine | 2. La vitrine des serveurs (/server) | `design/ServeursVitrine.dc.html` | codé (`apps/web/src/components/ServerPages.tsx`) |
| 38. Page publique et vitrine | 3. Régler sa page publique | `design/PagePubliqueReglages.dc.html` | codé (`apps/web/src/components/ServerPageSettings.tsx`) |
| 38. Page publique et vitrine | 4. Salon galerie | `design/SalonGalerie.dc.html` | codé (`apps/web/src/components/Gallery.tsx`) |
| 39. Candidatures et rôles | 5. Créer un formulaire | `design/CandidatureReglages.dc.html` | codé (`apps/web/src/components/Applications.tsx`) |
| 39. Candidatures et rôles | 6. Traiter les candidatures | `design/CandidatureEquipe.dc.html` | codé (`apps/web/src/components/Applications.tsx`) |
| 39. Candidatures et rôles | 7. Rôle pour une durée | `design/RoleTemporaire.dc.html` | codé (`apps/web/src/components/ServerRoles2.tsx`) |
| 39. Candidatures et rôles | 8. Rôles automatiques | `design/RolesAuto.dc.html` | codé (`apps/web/src/components/ServerRoles2.tsx`) |
| 40. Compteurs, annonces suivies et alliés | 9. Salon compteur | `design/SalonCompteur.dc.html` | codé (`apps/web/src/components/Allies.tsx`) |
| 40. Compteurs, annonces suivies et alliés | 10. Suivre un salon d’annonces | `design/SuivreAnnonces.dc.html` | codé (`apps/web/src/components/Allies.tsx`) |
| 40. Compteurs, annonces suivies et alliés | 11. Serveurs alliés | `design/ServeursAllies.dc.html` | codé (`apps/web/src/components/Allies.tsx`) |
| 40. Compteurs, annonces suivies et alliés | 12. Le canal des alliés | `design/CanalAllies.dc.html` | codé (`apps/web/src/components/Allies.tsx`) |
| 41. Les serveurs sur téléphone | 13. La page publique | `design/TelPagePublique.dc.html` | codé (`apps/web/src/components/ServerPages.tsx`) |
| 41. Les serveurs sur téléphone | 14. Répondre à une candidature | `design/TelCandidature.dc.html` | codé (`apps/web/src/components/Applications.tsx`) |
| 41. Les serveurs sur téléphone | 15. Salon galerie | `design/TelGalerie.dc.html` | codé (`apps/web/src/components/Gallery.tsx`) |

#### Avis, sauvegarde, invitations

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 42. Avis et vitrine | Les avis sur la page publique | `design/AvisServeur.dc.html` | codé (`apps/web/src/components/Reviews.tsx`) |
| 42. Avis et vitrine | Donner son avis | `design/AvisLaisser.dc.html` | codé (`apps/web/src/components/Reviews.tsx`) |
| 42. Avis et vitrine | La vitrine avec les notes | `design/VitrineNotes.dc.html` | codé (`apps/web/src/components/ServerPages.tsx`) |
| 42. Avis et vitrine | Retirer un serveur de la vitrine | `design/VitrineRetirer.dc.html` | codé (`apps/web/src/components/ShowcaseRemoval.tsx`) |
| 43. Sauvegarde, aperçu et saisons | Sauvegarde du serveur | `design/ServeurSauvegarde.dc.html` | codé (`apps/web/src/components/Backups.tsx`) |
| 43. Sauvegarde, aperçu et saisons | Restaurer une copie | `design/SauvegardeRestaurer.dc.html` | codé (`apps/web/src/components/Backups.tsx`) |
| 43. Sauvegarde, aperçu et saisons | Voir comme un membre | `design/VoirCommeMembre.dc.html` | codé (`apps/web/src/components/RolePreview.tsx`) |
| 43. Sauvegarde, aperçu et saisons | Salon saisonnier | `design/SalonSaisonnier.dc.html` | codé (`apps/web/src/components/SeasonModal.tsx`) |
| 44. Invitations et téléphone | Statistiques des invitations | `design/InvitationsStats.dc.html` | codé (`apps/web/src/components/InviteStats.tsx`) |
| 44. Invitations et téléphone | Avis sur téléphone | `design/TelAvis.dc.html` | codé (`apps/web/src/components/Reviews.tsx`) |
| 44. Invitations et téléphone | Invitations sur téléphone | `design/TelInvitations.dc.html` | codé (`apps/web/src/components/InviteStats.tsx`) |

#### Mise à jour

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 12. Mise à jour sur PC | 1. Mise à jour prête | `design/MajPcPrete.dc.html` | codé le 31/12/2026 |
| 12. Mise à jour sur PC | 2. Mise à jour en cours | `design/MajPcEnCours.dc.html` | codé le 31/12/2026 |
| 12. Mise à jour sur PC | 3. Zouplin est à jour | `design/MajPcFaite.dc.html` | codé le 31/12/2026 |
| 12. Mise à jour sur PC | Pendant un appel : on attend la fin | `design/MajPcAppel.dc.html` | codé le 31/12/2026 |
| 13. Mise à jour sur téléphone | 1. Mise à jour prête | `design/MajTelPrete.dc.html` | codé le 31/12/2026 |
| 13. Mise à jour sur téléphone | 2. Mise à jour en cours | `design/MajTelEnCours.dc.html` | codé le 31/12/2026 |
| 13. Mise à jour sur téléphone | 3. Zouplin est à jour | `design/MajTelFaite.dc.html` | codé le 31/12/2026 |
| 13. Mise à jour sur téléphone | Cas rare : l'application elle-même change | `design/MajTelApk.dc.html` | codé le 31/12/2026 |

#### État des services

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 20. État des services | 1. Tout fonctionne | `design/UptimeOk.dc.html` | codé (`apps/web/public/uptime/index.html`) |
| 20. État des services | 2. Un service en panne | `design/UptimePanne.dc.html` | codé (`apps/web/public/uptime/index.html`) |
| 20. État des services | 3. Les 90 derniers jours | `design/UptimeHistorique.dc.html` | codé (`apps/web/public/uptime/index.html`) |
| 21. État des services sur téléphone | 1. Tout fonctionne | `design/TelUptimeOk.dc.html` | codé (`apps/web/public/uptime/index.html`) |
| 21. État des services sur téléphone | 2. Un service en panne | `design/TelUptimePanne.dc.html` | codé (`apps/web/public/uptime/index.html`) |
| 21. État des services sur téléphone | 3. Pendant une maintenance | `design/TelUptimeMaintenance.dc.html` | codé (`apps/web/public/uptime/index.html`) |

### Application

#### Compte et messages

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 4. Compte et accueil | Connexion | `design/Connexion.dc.html` | copie de l'application |
| 4. Compte et accueil | Inscription | `design/Inscription.dc.html` | copie de l'application |
| 4. Compte et accueil | Choisir son apparence à l'inscription | `design/ChoixApparence.dc.html` | codé (`Welcome.tsx`) |
| 4. Compte et accueil | Code reçu par e-mail | `design/CodeEmail.dc.html` | copie de l'application |
| 4. Compte et accueil | Déverrouiller ses conversations | `design/Deverrouiller.dc.html` | copie de l'application |
| 4. Compte et accueil | Accueil et amis | `design/AccueilAmis.dc.html` | copie de l'application |
| 4. Compte et accueil | Aller à un salon ou une personne | `design/AllerA.dc.html` | copie de l'application |
| 4. Compte et accueil | Nouvelle conversation | `design/NouveauGroupe.dc.html` | copie de l'application |
| 5. Messagerie | Salon textuel | `design/SalonTextuel.dc.html` | copie de l'application |
| 5. Messagerie | Message privé et flamme | `design/MessagePrive.dc.html` | copie de l'application |
| 5. Messagerie | Menu d'un message | `design/MenuMessage.dc.html` | copie de l'application |
| 5. Messagerie | Rechercher partout | `design/RechercheGlobale.dc.html` | copie de l'application |
| 5. Messagerie | Transférer un message | `design/Transferer.dc.html` | copie de l'application |
| 5. Messagerie | Me le rappeler | `design/Rappel.dc.html` | copie de l'application |
| 5. Messagerie | Alerte sur un lien | `design/LienDangereux.dc.html` | copie de l'application |

#### Serveurs

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 6. Serveurs et salons | Créer ou rejoindre un serveur | `design/CreerServeur.dc.html` | copie de l'application |
| 6. Serveurs et salons | Découvrir des serveurs | `design/Decouvrir.dc.html` | copie de l'application |
| 6. Serveurs et salons | Créer un salon | `design/CreerSalon.dc.html` | copie de l'application |
| 6. Serveurs et salons | Permissions du salon | `design/PermissionsSalon.dc.html` | copie de l'application |
| 6. Serveurs et salons | Salon de notes | `design/NotesEditeur.dc.html` | copie de l'application |
| 6. Serveurs et salons | Inviter des amis | `design/Inviter.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Vue d'ensemble | `design/ServeurGeneral.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Statistiques | `design/ServeurStats.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Boost du serveur | `design/ServeurBoost.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Rôles | `design/ServeurRoles.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Membres et sanctions | `design/ServeurMembres.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Emojis, autocollants et sons | `design/ServeurEmojis.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Webhooks et flux | `design/ServeurIntegrations.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Bots intégrés et AutoMod | `design/ServeurAutoMod.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Journal d'audit | `design/ServeurAudit.dc.html` | copie de l'application |
| 7. Paramètres du serveur | Importer un serveur Discord | `design/ImportDiscord.dc.html` | copie de l'application |

#### Vocal et modération

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 8. Vocal et vidéo | Salon vocal | `design/SalonVocal.dc.html` | copie de l'application |
| 8. Vocal et vidéo | Partager son écran | `design/PartageEcran.dc.html` | copie de l'application |
| 8. Vocal et vidéo | Scène de conférence | `design/Scene.dc.html` | copie de l'application |
| 8. Vocal et vidéo | Soundboard | `design/Soundboard.dc.html` | copie de l'application |
| 8. Vocal et vidéo | Appel privé entrant | `design/AppelEntrant.dc.html` | copie de l'application |
| 9. Modération, bots et jeux | Ticket de support | `design/Ticket.dc.html` | copie de l'application |
| 9. Modération, bots et jeux | Giveaway | `design/Giveaway.dc.html` | copie de l'application |
| 9. Modération, bots et jeux | Classement des niveaux | `design/NiveauxServeur.dc.html` | copie de l'application |
| 9. Modération, bots et jeux | Signaler | `design/Signaler.dc.html` | copie de l'application |
| 9. Modération, bots et jeux | Planifier un événement | `design/Evenement.dc.html` | copie de l'application |
| 9. Modération, bots et jeux | Créer son bot | `design/MesBots.dc.html` | copie de l'application |

#### Paramètres

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 10. Paramètres et personnalisation | Mon profil | `design/MonProfil.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Profil d'une personne | `design/CarteProfil.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Zouplin+ | `design/VeloxPlus.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Compte et sécurité | `design/CompteSecurite.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Appareils et connexions | `design/Appareils.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Confidentialité | `design/Confidentialite.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Apparence | `design/Apparence.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Galerie de thèmes | `design/GalerieThemes.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Accessibilité | `design/Accessibilite.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Voix et vidéo | `design/VoixVideo.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Notifications | `design/Notifications.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Niveaux et succès | `design/Succes.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Mode Développeur et CSS | `design/ModeDeveloppeur.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Boutique | `design/Boutique.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Mes données | `design/MesDonnees.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Mises à jour | `design/MisesAJour.dc.html` | copie de l'application |

#### Téléphone

| Rangée | Écran | Fichier | État |
|---|---|---|---|
| 11. Téléphone | Menu latéral | `design/TelMenu.dc.html` | copie de l'application |
| 11. Téléphone | Conversation | `design/TelSalon.dc.html` | copie de l'application |
| 11. Téléphone | Options à la place du clavier | `design/TelOptions.dc.html` | copie de l'application |
| 11. Téléphone | Messages privés | `design/TelMessages.dc.html` | copie de l'application |
| 11. Téléphone | Salon vocal | `design/TelVocal.dc.html` | copie de l'application |
| 11. Téléphone | Paramètres | `design/TelProfil.dc.html` | copie de l'application |

Les rangées 4 à 11 montrent l'application telle qu'elle existe, pour recueillir des avis. Les noms et les chiffres sont inventés. Le panneau d'administration n'y figure pas : la planche est publique.

## Style

| Élément | Valeur |
|---|---|
| Fonds (Zouplin Sombre, par défaut) | `#1a1a1d`, panneaux `#212125`, champs et cartes `#2c2c31` |
| Fonds (Zouplin Nuit) | `#000000`, panneaux `#0a0a0a`, champs et cartes `#161616` |
| Texte | `#ededed`, secondaire `#a3a3ab` |
| Accent | blanc `#fafafa` sur texte noir : bouton principal et élément choisi |
| Couleurs d'état | danger `#ef4444`, réussite `#22c55e`, attention `#f59e0b` |
| Polices | Inter pour le texte, Space Grotesk pour les titres |
| Arrondis | 6 px boutons et champs, 10 px cartes, 14 px fenêtres |
| Zones à toucher | 44 px de haut au minimum sur téléphone |
| Icônes | au trait (Lucide), jamais d'emoji dans l'interface |

Dans le code, ces valeurs sont les variables de `apps/web/src/styles.css` (`--bg`, `--bg2`, `--bg3`, `--accent`…) : utiliser les variables, pour que les thèmes personnalisés continuent de marcher.

Ne pas écrire de couleur, d'arrondi ou de durée en dur : passer par une variable `--vx-…` avec la valeur de base en repli (`var(--vx-card-bg, var(--bg2))`), et l'ajouter au guide CSS (`apps/web/public/docs/css.html`, recopié dans `.claude/skills/velox-theme/docs-css.html`).
