// Comptes enregistrés sur cet appareil, pour passer de l'un à l'autre sans retaper le mot de passe.
// Chaque entrée garde le jeton de session du compte ; la clé E2EE est rangée par compte dans IndexedDB.
export type SavedAccount = { id: number; username: string; display_name?: string | null; avatar?: string | null; token: string };

const KEY = 'velox.accounts';

/** Entrées lisibles seulement : une entrée abîmée (sans identifiant ni jeton) est ignorée,
 *  et un compte sans pseudo enregistré reçoit un nom par défaut au lieu de faire planter l'affichage. */
export function savedAccounts(): SavedAccount[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(v)) return [];
    return v
      .filter((a) => a && typeof a === 'object' && Number.isFinite(Number(a.id)) && typeof a.token === 'string' && a.token)
      .map((a) => ({
        ...a,
        id: Number(a.id),
        username: typeof a.username === 'string' && a.username ? a.username : `compte-${a.id}`,
        display_name: typeof a.display_name === 'string' ? a.display_name : null,
        avatar: typeof a.avatar === 'string' ? a.avatar : null,
      }));
  } catch {
    return [];
  }
}

function write(list: SavedAccount[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
}

export function rememberAccount(me: any, token: string) {
  if (!me?.id || !token) return;
  const prev = savedAccounts().find((a) => a.id === me.id);
  const entry: SavedAccount = {
    id: me.id,
    // Réponse partielle (ex. connexion en deux étapes) : on garde ce qu'on savait déjà.
    username: me.username || prev?.username || `compte-${me.id}`,
    display_name: me.display_name ?? prev?.display_name ?? null,
    avatar: me.avatar_url ?? me.avatar ?? prev?.avatar ?? null,
    token,
  };
  const list = savedAccounts().filter((a) => a.id !== me.id);
  write([entry, ...list].slice(0, 8));
}

export function forgetAccount(match: { id?: number; token?: string }) {
  write(savedAccounts().filter((a) => !(match.id !== undefined && a.id === match.id) && !(match.token !== undefined && a.token === match.token)));
}
