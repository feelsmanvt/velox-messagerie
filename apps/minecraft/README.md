# Plugin Zouplin pour Minecraft

Ce plugin relie un serveur Minecraft à un serveur Zouplin : joueurs, carte, chat, statistiques et console.

- **Serveurs** : Paper, Spigot et Purpur, 1.17 ou plus récent, avec Java 17 ou plus récent.
- **Aucun port à ouvrir** : le plugin appelle Zouplin, jamais l'inverse.
- **Aucune dépendance** : tout le code est dans `src/`.

## Installer

1. Téléchargez `zouplin.jar` depuis Zouplin : paramètres du serveur, **Bots**, **Panneau Minecraft**.
2. Déposez-le dans le dossier `plugins`, puis redémarrez le serveur Minecraft.
3. Dans la console Minecraft, tapez `zouplin lier CODE` avec le code affiché par Zouplin.

## Commandes

| Commande | Qui | Effet |
|---|---|---|
| `/zouplin compte` | tout le monde | Donne un code pour relier son compte Zouplin |
| `/zouplin cacher` | tout le monde | Cache ou montre sa position sur la carte |
| `/zouplin lier CODE` | console ou `zouplin.admin` | Relie le serveur |
| `/zouplin etat` | console ou `zouplin.admin` | Dit si la connexion marche |
| `/zouplin couper` | console ou `zouplin.admin` | Oublie le lien |

## Réglages

Dans `plugins/Zouplin/config.yml` :

- `adresse` : adresse de Zouplin. Changez-la seulement si vous hébergez votre propre Zouplin.
- `console` : `false` interdit les commandes, l'arrêt et le redémarrage depuis Zouplin.
- `carte`, `mondes-caches`, `positions` : ce que la carte montre.

Le fichier `plugins/Zouplin/lien.yml` contient le jeton du lien. Ne le partagez pas.

## Ce qui est envoyé

Pseudos, identifiants Minecraft, positions, vie, faim, temps de jeu, adresse du skin, état du serveur, morceaux de carte, messages du chat et lignes de la console. Les inventaires sont envoyés seulement quand l'équipe les ouvre. Zouplin masque les adresses IP de la console.

## Construire

```
JAVA_HOME=/chemin/vers/un/jdk bash construire.sh
```

Le fichier obtenu est toujours identique pour le même code : vous pouvez comparer son empreinte SHA-256 avec celle du fichier distribué.

## Licence

AGPL-3.0, comme le reste de Zouplin.
