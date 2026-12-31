// Verrouillage et écran protégé : entièrement gérés par l'application Android, le code ne passe jamais ici.
export type LockState = { enabled: boolean; delay: number; biometric: boolean; canBiometric: boolean; secure: boolean; emergency?: boolean; emergencyErase?: boolean };
type Bridge = {
  lockState?: () => string; lockSetup?: () => void; lockChange?: () => void; lockDisable?: () => void;
  setLockDelay?: (s: number) => void; setLockBiometric?: (on: boolean) => void; setSecureScreen?: (on: boolean) => void; isLockCode?: (code: string) => boolean;
  emergencySetup?: () => void; emergencyRemove?: () => void; setEmergencyErase?: (on: boolean) => void;
};
const bridge = () => (window as any).VeloxAndroid as Bridge | undefined;

export const lockSupported = () => typeof bridge()?.lockState === 'function';
export function lockState(): LockState | null {
  try { return JSON.parse(bridge()!.lockState!()); } catch { return null; }
}
export const lock = {
  setup: () => bridge()?.lockSetup?.(),
  change: () => bridge()?.lockChange?.(),
  disable: () => bridge()?.lockDisable?.(),
  delay: (s: number) => bridge()?.setLockDelay?.(s),
  biometric: (on: boolean) => bridge()?.setLockBiometric?.(on),
  secure: (on: boolean) => bridge()?.setSecureScreen?.(on),
  emergency: () => bridge()?.emergencySetup?.(),
  noEmergency: () => bridge()?.emergencyRemove?.(),
  erase: (on: boolean) => bridge()?.setEmergencyErase?.(on),
};
/** Ce code est-il déjà celui qui ouvre Zouplin sur ce téléphone ? */
export const isLockCode = (code: string) => { try { return bridge()?.isLockCode?.(code) === true; } catch { return false; } };

// Rappels de l'application : réglage changé, et Zouplin qui vient de se verrouiller.
(window as any).__veloxLock = () => window.dispatchEvent(new CustomEvent('velox:lock'));
(window as any).__veloxLocked = () => window.dispatchEvent(new CustomEvent('velox:locked'));
