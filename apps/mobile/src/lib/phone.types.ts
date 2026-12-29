/** `ask`: nobody was asked yet, or may be asked again. `blocked`: only the phone's own settings can change it. */
export type Permission = 'granted' | 'ask' | 'blocked';

/** What the app needs of the phone it runs on for notifications. */
export interface PhoneNotifications {
  /** The service that carries them, as the server names it. */
  service: string;
  platform: 'ios' | 'android' | 'web';
  permission(): Promise<Permission>;
  /** Shows the phone's own question, if it may be asked. */
  ask(): Promise<Permission>;
  /** The address of this phone at the service. */
  token(): Promise<string>;
  /** Tells that the address has changed. Returns how to stop. */
  onTokenChange(changed: () => void): () => void;
  /** Tells what was in a notification someone opened, also in the one that started the app. Returns how to stop. */
  onOpened(opened: (data: unknown) => void): () => void;
  /** Whether one that arrives while the app is open is shown. */
  showIf(wanted: (data: unknown) => boolean): void;
  /** Takes away what is on the phone, and lets nothing more arrive until `token` is asked for again. */
  silence(): Promise<void>;
  openSettings(): Promise<void>;
}
