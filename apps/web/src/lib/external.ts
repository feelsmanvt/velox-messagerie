// Ouvre une page web hors de l'application : navigateur du système dans les apps PC (Tauri)
// et Android (WebView), nouvel onglet sur le site.
export const HELP_URL = 'https://chat.velox-panel.org/aide/';

/** Seules les pages web (https/http) s'ouvrent hors de l'application : jamais un fichier local,
 *  un programme ou un protocole système (file:, ms-…, search-ms:, javascript:…). */
export function isWebUrl(url: string): boolean {
  try {
    return /^https?:$/.test(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function openExternal(url: string) {
  if (!isWebUrl(url)) return;
  const w = window as any;
  if (w.VeloxAndroid?.openUrl) w.VeloxAndroid.openUrl(url);
  else if (w.__TAURI__?.opener?.openUrl) void w.__TAURI__.opener.openUrl(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}
