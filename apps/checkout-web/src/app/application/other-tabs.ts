/** Port: the other tabs of this browser. They share its session, so what one does changes the others. */
export interface OtherTabs {
  /** `accountId`: who is signed in from now on, undefined when nobody is. */
  announce(accountId: string | undefined): void;
  onAnnounced(react: (accountId: string | undefined) => void): void;
}
