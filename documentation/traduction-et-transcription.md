# Traduction et texte des messages vocaux

Zouplin utilise deux logiciels libres, installés sur la machine Linux à côté de Zouplin. **Gratuit, sans compte, sans clé.** Rien ne part vers un service extérieur.

| Fonction | Logiciel | Mémoire à prévoir (ordre de grandeur) |
|---|---|---|
| Traduire un message | [LibreTranslate](https://github.com/LibreTranslate/LibreTranslate) | 2 à 4 Go pour 8 langues |
| Lire un message vocal | [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | environ 1 Go avec le modèle `small` |

Tant qu'ils ne sont pas installés, les boutons correspondants restent cachés et le reste de Zouplin fonctionne.

## 1. Lancer les deux services

Si Zouplin tourne dans un conteneur Docker, les services rejoignent le même réseau Docker, `velox_nw`. Aucun port n'est ouvert sur Internet (pas d'option `-p`). `127.0.0.1` ne marcherait pas : dans un conteneur, cette adresse désigne le conteneur lui-même.

```bash
# Le réseau Docker de Zouplin doit apparaître dans la liste
docker network ls

# Traduction (le premier démarrage télécharge les langues, plusieurs minutes)
docker run -d --name velox-translate --restart unless-stopped --network velox_nw \
  --cap-drop ALL --security-opt no-new-privileges --memory 4g --cpus 2 \
  -e LT_LOAD_ONLY=fr,en,es,de,it,pt,ar,ja \
  -v velox-translate:/home/libretranslate/.local \
  libretranslate/libretranslate:latest

# Modèle de reconnaissance vocale (environ 500 Mo, une seule fois)
docker run --rm -v velox-whisper:/models ghcr.io/ggml-org/whisper.cpp:main \
  "./models/download-ggml-model.sh small /models"

# Texte des messages vocaux
docker run -d --name velox-whisper --restart unless-stopped --network velox_nw \
  --cap-drop ALL --security-opt no-new-privileges --memory 2g --cpus 2 \
  -v velox-whisper:/models:ro \
  ghcr.io/ggml-org/whisper.cpp:main \
  "/app/build/bin/whisper-server -m /models/ggml-small.bin --host 0.0.0.0 --port 8080 --convert -l auto"
```

`--convert` est obligatoire : les messages vocaux sont au format WebM ou MP4.

## 2. Le dire à Zouplin

Dans le fichier `.env` du serveur Zouplin, puis redémarrer Zouplin :

```
TRANSLATE_URL=http://velox-translate:5000
TRANSCRIBE_URL=http://velox-whisper:8080/inference
```

L'adresse de la transcription se termine par `/inference` ; celle de la traduction s'arrête au port.

## 3. Vérifier

1. Sur un message, ouvrir le menu : « Traduire » apparaît.
2. Sous un message vocal : « Lire le texte » apparaît.
3. En cas d'erreur : `docker logs velox-translate` ou `docker logs velox-whisper`.

Machine modeste : remplacer `small` par `base` (plus rapide, moins précis) et réduire la liste `LT_LOAD_ONLY`.

## Vie privée

- Zouplin ne garde ni la traduction ni le texte d'un vocal.
- Dans une conversation chiffrée, l'appareil doit envoyer le contenu déchiffré au serveur Zouplin le temps du traitement. L'application demande l'accord avant la première fois.
