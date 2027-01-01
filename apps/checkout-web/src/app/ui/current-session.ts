import { DOCUMENT, inject, Injectable, InjectionToken, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { OtherTabs } from '../application/other-tabs';
import type { PaymentsFailure } from '../application/payments-gateway';
import type { Result } from '../application/result';
import { ReadSession, SignOut } from '../application/sessions';
import { TabMemory } from '../application/tab-memory';
import type { Role, Session } from '../domain/session';

export const OTHER_TABS = new InjectionToken<OtherTabs>('OTHER_TABS');

export const homeOf = (role: Role): string => (role === 'admin' ? '/admin' : '/espace');

/**
 * Who is signed in, for the menu and the guards. Read once, then kept in memory: it protects the screen, not the data,
 * which the API refuses by itself. The session lives in a cookie shared by all the tabs, so this can be out of date.
 */
@Injectable({ providedIn: 'root' })
export class CurrentSession {
  private readonly readSession = inject(ReadSession);
  private readonly closeSession = inject(SignOut);
  private readonly memory = inject(TabMemory);
  private readonly otherTabs = inject(OTHER_TABS);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);

  private readonly known = signal<Session | undefined>(undefined);
  readonly session = this.known.asReadonly();
  /** The page is shown again by the browser, and nobody knows yet if it is still for this person. */
  readonly checking = signal(false);

  constructor() {
    this.otherTabs.onAnnounced(accountId => this.changedElsewhere(accountId));
  }

  /** Nobody is asked again each time, a person who signs in elsewhere is found. */
  async read(): Promise<Result<Session | undefined>> {
    const session = this.known();
    if (session) return { kind: 'done', value: session };
    const result = await this.readSession.execute();
    if (result.kind === 'done') this.known.set(result.value);
    return result;
  }

  opened(session: Session): void {
    this.known.set(session);
    this.otherTabs.announce(session.accountId);
  }

  /** The API says that there is no session any more: sign in, then come back to this page. */
  isOver(): void {
    if (!this.known()) return; // several calls can say it at the same time
    this.known.set(undefined);
    void this.router.navigate(['/connexion'], { queryParams: { retour: this.router.url, fin: 1 } });
  }

  /** Gives the failure, if the person is still signed in. The page is loaded again: nothing is left in its memory. */
  async signOut(): Promise<PaymentsFailure | undefined> {
    const result = await this.closeSession.execute();
    if (result.kind === 'failed') return result.failure;
    this.otherTabs.announce(undefined);
    this.document.location.replace('/connexion?deconnexion=1');
    return undefined;
  }

  /** "Back" can show a page exactly as it was left, even after a sign-out: hidden until the API has answered. */
  async shownAgain(): Promise<void> {
    const session = this.known();
    if (!session) return;
    this.checking.set(true);
    const result = await this.readSession.execute();
    if (result.kind === 'failed') return this.document.location.reload(); // the guard says what happens
    if (result.value?.accountId !== session.accountId) return this.document.location.replace('/');
    this.checking.set(false);
  }

  private changedElsewhere(accountId: string | undefined): void {
    const session = this.known();
    if (!session || session.accountId === accountId) return;
    this.known.set(undefined);
    if (accountId === undefined) this.memory.clear();
    this.document.location.replace('/');
  }
}
