# Design VELOX : la planche de référence

Planche unique pour tous les designs de VELOX : https://claude.ai/artifact/ScBw5tYduYoXYAKeDDMm4L

Elle est publique : toute personne qui a le lien peut la voir. N'y mettre ni secret ni donnée réelle.

## Comment l'utiliser

1. Une nouvelle fonctionnalité s'ajoute sur cette planche, dans une nouvelle rangée. On ne crée pas d'autre planche.
   La planche a quatorze pages (menu en haut à gauche) : Nouveautés, Idées 1 à 6, Mise à jour, État des services, Compte et messages, Serveurs, Vocal et modération, Paramètres, Téléphone. Rester sous une quinzaine d'écrans par page : au-delà, la vue d'ensemble affiche des hachures.
2. On dessine d'abord, on recueille les avis, puis on code.
3. Un écran qui existe déjà se copie depuis la vraie application (structure et CSS réels, 1280 × 800 sur PC, 390 × 844 sur téléphone), avec un serveur de test et des personnes inventées. On ne le redessine pas à la main.
4. Quand le code s'écarte du dessin, on met l'écran à jour.
5. Les fichiers sources des écrans sont copiés dans [design/](design/). La planche en ligne fait foi : la relire avant de la modifier.

## Écrans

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
| 10. Paramètres et personnalisation | Mon profil | `design/MonProfil.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | Profil d'une personne | `design/CarteProfil.dc.html` | copie de l'application |
| 10. Paramètres et personnalisation | VELOX+ | `design/VeloxPlus.dc.html` | copie de l'application |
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
| 11. Téléphone | Menu latéral | `design/TelMenu.dc.html` | copie de l'application |
| 11. Téléphone | Conversation | `design/TelSalon.dc.html` | copie de l'application |
| 11. Téléphone | Options à la place du clavier | `design/TelOptions.dc.html` | copie de l'application |
| 11. Téléphone | Messages privés | `design/TelMessages.dc.html` | copie de l'application |
| 11. Téléphone | Salon vocal | `design/TelVocal.dc.html` | copie de l'application |
| 11. Téléphone | Paramètres | `design/TelProfil.dc.html` | copie de l'application |
| 12. Mise à jour sur PC | 1. Mise à jour prête | `design/MajPcPrete.dc.html` | codé |
| 12. Mise à jour sur PC | 2. Mise à jour en cours | `design/MajPcEnCours.dc.html` | codé |
| 12. Mise à jour sur PC | 3. VELOX est à jour | `design/MajPcFaite.dc.html` | codé |
| 12. Mise à jour sur PC | Pendant un appel : on attend la fin | `design/MajPcAppel.dc.html` | codé |
| 13. Mise à jour sur téléphone | 1. Mise à jour prête | `design/MajTelPrete.dc.html` | codé |
| 13. Mise à jour sur téléphone | 2. Mise à jour en cours | `design/MajTelEnCours.dc.html` | codé |
| 13. Mise à jour sur téléphone | 3. VELOX est à jour | `design/MajTelFaite.dc.html` | codé |
| 13. Mise à jour sur téléphone | Cas rare : l'application elle-même change | `design/MajTelApk.dc.html` | codé |
| 20. État des services | 1. Tout fonctionne | `design/UptimeOk.dc.html` | codé (`apps/web/public/uptime/index.html`), à valider |
| 20. État des services | 2. Un service en panne | `design/UptimePanne.dc.html` | codé (`apps/web/public/uptime/index.html`), à valider |
| 20. État des services | 3. Les 90 derniers jours | `design/UptimeHistorique.dc.html` | codé (`apps/web/public/uptime/index.html`), à valider |
| 21. État des services sur téléphone | 1. Tout fonctionne | `design/TelUptimeOk.dc.html` | codé (`apps/web/public/uptime/index.html`), à valider |
| 21. État des services sur téléphone | 2. Un service en panne | `design/TelUptimePanne.dc.html` | codé (`apps/web/public/uptime/index.html`), à valider |
| 21. État des services sur téléphone | 3. Pendant une maintenance | `design/TelUptimeMaintenance.dc.html` | codé (`apps/web/public/uptime/index.html`), à valider |
| 22. Messagerie et tableau d’honneur | 1. Images en spoiler : à l’envoi | `design/SpoilerEnvoi.dc.html` | codé |
| 22. Messagerie et tableau d’honneur | 2. Images en spoiler : dans le salon | `design/SpoilerSalon.dc.html` | codé |
| 22. Messagerie et tableau d’honneur | 3. Tableau d’honneur : le salon | `design/HonneurSalon.dc.html` | codé |
| 22. Messagerie et tableau d’honneur | 4. Tableau d’honneur : les réglages | `design/HonneurReglages.dc.html` | codé |
| 23. Anti-raid et accueil guidé | 5. Anti-raid : l’alerte | `design/RaidAlerte.dc.html` | codé |
| 23. Anti-raid et accueil guidé | 6. Anti-raid : les réglages | `design/RaidReglages.dc.html` | codé |
| 23. Anti-raid et accueil guidé | 7. Accueil guidé : le nouveau membre | `design/AccueilQuestions.dc.html` | codé |
| 23. Anti-raid et accueil guidé | 8. Accueil guidé : les réglages | `design/AccueilReglages.dc.html` | codé |
| 24. Clés d’accès et hors ligne | 9. Clé d’accès : se connecter | `design/CleConnexion.dc.html` | codé |
| 24. Clés d’accès et hors ligne | 10. Clé d’accès : nouvel appareil | `design/CleNouvelAppareil.dc.html` | codé |
| 24. Clés d’accès et hors ligne | 11. Clés d’accès : les gérer | `design/CleReglages.dc.html` | codé |
| 24. Clés d’accès et hors ligne | 12. Lecture hors ligne : les réglages | `design/HorsLigneReglages.dc.html` | codé |
| 25. Sur téléphone (idées 1) | 13. Répondre depuis la notification | `design/TelReponse.dc.html` | codé |
| 25. Sur téléphone (idées 1) | 14. Partager vers VELOX | `design/TelPartage.dc.html` | codé |
| 25. Sur téléphone (idées 1) | 15. Lire et écrire hors ligne | `design/TelHorsLigne.dc.html` | codé |
| 26. Photo à vue unique | 1. Vue unique : à l’envoi | `design/VueEnvoi.dc.html` | codé |
| 26. Photo à vue unique | 2. Vue unique : dans la conversation | `design/VueConversation.dc.html` | codé |
| 26. Photo à vue unique | 3. Vue unique : la photo ouverte | `design/VueOuverte.dc.html` | codé |
| 27. Retouche avant envoi et listes à cocher | 4. Retouche : dessiner et écrire | `design/RetoucheDessin.dc.html` | codé |
| 27. Retouche avant envoi et listes à cocher | 5. Retouche : flouter une zone | `design/RetoucheFlou.dc.html` | codé |
| 27. Retouche avant envoi et listes à cocher | 6. Liste à cocher : la créer | `design/ListeCreer.dc.html` | codé |
| 27. Retouche avant envoi et listes à cocher | 7. Liste à cocher : dans le salon | `design/ListeSalon.dc.html` | codé |
| 28. Code, formules et dates | 8. Couleurs du code et bouton Copier | `design/CodeCouleurs.dc.html` | codé |
| 28. Code, formules et dates | 9. Formules mathématiques | `design/Formules.dc.html` | codé |
| 28. Code, formules et dates | 10. Aller à une date : choisir le jour | `design/DateChoix.dc.html` | codé |
| 28. Code, formules et dates | 11. Aller à une date : le jour choisi | `design/DateArrivee.dc.html` | codé |
| 29. Sur téléphone (idées 2) | 12. Vue unique | `design/TelVueUnique.dc.html` | codé |
| 29. Sur téléphone (idées 2) | 13. Retoucher une image | `design/TelRetouche.dc.html` | codé |
| 29. Sur téléphone (idées 2) | 14. Liste à cocher | `design/TelListe.dc.html` | codé |
| 29. Sur téléphone (idées 2) | 15. Aller à une date | `design/TelDate.dc.html` | codé |
| 30. Vérifier un contact et discussions masquées | 1. Vérifier un contact : comparer le code | `design/VerifCode.dc.html` | codé (`apps/web/src/components/Verify.tsx`) |
| 30. Vérifier un contact et discussions masquées | 2. Vérifier un contact : le code a changé | `design/VerifChange.dc.html` | codé (`apps/web/src/components/Verify.tsx`) |
| 30. Vérifier un contact et discussions masquées | 3. Discussions masquées : choisir le code | `design/MasquerCode.dc.html` | codé (`apps/web/src/components/Masked.tsx`) |
| 30. Vérifier un contact et discussions masquées | 4. Discussions masquées : les retrouver | `design/MasquerRetrouver.dc.html` | codé (`apps/web/src/components/Shell.tsx`) |
| 31. Alerte de nouvelle connexion | 5. Nouvelle connexion : le mail reçu | `design/AlerteMail.dc.html` | codé (`server/core/auth/guard.rs`) |
| 31. Alerte de nouvelle connexion | 6. « Ce n’est pas moi » : confirmer | `design/AlerteConfirmer.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 31. Alerte de nouvelle connexion | 7. « Ce n’est pas moi » : compte protégé | `design/AlerteFaite.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 32. Mot de passe volé et compte en pause | 8. Mot de passe déjà volé | `design/MotDePasseVole.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 32. Mot de passe volé et compte en pause | 9. Compte en pause : ce que voit la personne | `design/ComptePause.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 33. Sur téléphone (idées 3) | 10. Verrouillage de l’application | `design/TelVerrou.dc.html` | codé (`apps/android/app/src/main/java/org/velox/app/LockView.kt`) |
| 33. Sur téléphone (idées 3) | 11. Réglages du verrouillage | `design/TelVerrouReglages.dc.html` | codé (`apps/web/src/components/Security.tsx`) |
| 33. Sur téléphone (idées 3) | 12. Écran protégé | `design/TelRecents.dc.html` | codé (`apps/android/app/src/main/java/org/velox/app/MainActivity.kt`) |
| 33. Sur téléphone (idées 3) | 13. Vérifier un contact | `design/TelVerifier.dc.html` | codé (`apps/web/src/components/Verify.tsx`) |
| 33. Sur téléphone (idées 3) | 14. Alerte de nouvelle connexion | `design/TelAlerte.dc.html` | codé (`apps/android/app/src/main/java/org/velox/app/Notifications.kt`) |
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
| 37. Sur téléphone (idées 4) | 13. Regarder ensemble | `design/TelRegarder.dc.html` | codé (`apps/web/src/components/ActivityPlayer.tsx`) |
| 37. Sur téléphone (idées 4) | 14. Tableau blanc | `design/TelTableau.dc.html` | codé (`apps/web/src/components/ActivityBoard.tsx`) |
| 37. Sur téléphone (idées 4) | 15. Morpion | `design/TelMorpion.dc.html` | codé (`apps/web/src/components/Activities.tsx`) |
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

Les rangées 4 à 11 montrent l'application telle qu'elle existe, pour recueillir des avis. Les noms et les chiffres sont inventés. Le panneau d'administration n'y figure pas : la planche est publique.

## Style

| Élément | Valeur |
|---|---|
| Fonds (Velox Sombre, par défaut) | `#1a1a1d`, panneaux `#212125`, champs et cartes `#2c2c31` |
| Fonds (Velox Nuit) | `#000000`, panneaux `#0a0a0a`, champs et cartes `#161616` |
| Texte | `#ededed`, secondaire `#a3a3ab` |
| Accent | blanc `#fafafa` sur texte noir : bouton principal et élément choisi |
| Couleurs d'état | danger `#ef4444`, réussite `#22c55e`, attention `#f59e0b` |
| Polices | Inter pour le texte, Space Grotesk pour les titres |
| Arrondis | 6 px boutons et champs, 10 px cartes, 14 px fenêtres |
| Zones à toucher | 44 px de haut au minimum sur téléphone |
| Icônes | au trait (Lucide), jamais d'emoji dans l'interface |

Dans le code, ces valeurs sont les variables de `apps/web/src/styles.css` (`--bg`, `--bg2`, `--bg3`, `--accent`…) : utiliser les variables, pour que les thèmes personnalisés continuent de marcher.

Ne pas écrire de couleur, d'arrondi ou de durée en dur : passer par une variable `--vx-…` avec la valeur de base en repli (`var(--vx-card-bg, var(--bg2))`), et l'ajouter au guide CSS (`apps/web/public/docs/css.html`, recopié dans `.claude/skills/velox-theme/docs-css.html`).
