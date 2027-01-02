#!/usr/bin/env bash
# Compile le plugin sans rien télécharger : il faut un JDK récent et l'API de Paper (dossier Maven local, ou PAPER_API=chemin du .jar).
set -euo pipefail
cd "$(dirname "$0")"
JDK="${JAVA_HOME:-}"; [ -n "$JDK" ] && PATH="$JDK/bin:$PATH"
M="$HOME/.m2/repository"
API="${PAPER_API:-$(find "$M/io/papermc/paper/paper-api" -name 'paper-api-*.jar' | sort | tail -1)}"
CP="$API"; for d in net/kyori net/md-5 com/google/guava org/jetbrains/annotations org/jspecify; do
  while read -r j; do CP="$CP;$j"; done < <(find "$M/$d" -name '*.jar' 2>/dev/null | grep -v sources); done
command -v cygpath >/dev/null && CP=$(cygpath -mp "$(echo "$CP" | tr ';' ':')") || CP=$(echo "$CP" | tr ';' ':')
rm -rf build && mkdir -p build/classes
javac --release 17 -encoding UTF-8 -Xlint:-options -Xlint:-classfile -proc:none -cp "$CP" -d build/classes src/org/zouplin/minecraft/*.java
cp plugin.yml config.yml build/classes/
OUT="../web/public/minecraft"; mkdir -p "$OUT"
# Date fixe : le même code donne toujours le même fichier, chacun peut le vérifier.
jar --create --file "$OUT/zouplin.jar" --date 2027-01-02T00:00:00Z -C build/classes .
rm -rf build; ls -l "$OUT/zouplin.jar"; sha256sum "$OUT/zouplin.jar" 2>/dev/null || true
