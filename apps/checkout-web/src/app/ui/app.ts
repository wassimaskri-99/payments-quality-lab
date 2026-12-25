import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  effect,
  type ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import type { PaymentsFailure } from '../application/payments-gateway';
import type { Role } from '../domain/session';
import { CurrentSession } from './current-session';
import { FailureNotice } from './failure-notice';

interface MenuEntry {
  readonly path: string;
  readonly label: string;
  /** `exact`: lit for this very address only, because the others begin with it. */
  readonly paths: 'exact' | 'subset';
}
const MENU: Readonly<Record<Role, readonly MenuEntry[]>> = {
  user: [
    { path: '/espace', label: 'Mes paiements', paths: 'exact' },
    { path: '/espace/payer', label: 'Payer', paths: 'subset' },
    { path: '/espace/profil', label: 'Mon profil', paths: 'subset' },
  ],
  admin: [
    { path: '/admin', label: 'Tableau de bord', paths: 'exact' },
    { path: '/admin/paiements', label: 'Paiements', paths: 'subset' },
    { path: '/admin/payeurs', label: 'Payeurs', paths: 'subset' },
  ],
};

/** The filters in the address do not change the page. */
const IGNORED = { queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored' } as const;

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive, RouterOutlet, FailureNotice],
  templateUrl: './app.html',
  host: {
    '[class.wide]': "session()?.role === 'admin'",
    '[class.checking]': 'current.checking()',
    '(window:pageshow)': 'shownAgain($event)',
  },
})
export class App {
  protected readonly current = inject(CurrentSession);
  protected readonly session = this.current.session;
  protected readonly menu = computed(() => {
    const session = this.session();
    return session && MENU[session.role];
  });
  protected readonly activeWhen = {
    exact: { paths: 'exact', ...IGNORED },
    subset: { paths: 'subset', ...IGNORED },
  } as const;
  protected readonly leaving = signal(false);
  protected readonly failure = signal<PaymentsFailure | undefined>(undefined);
  private readonly document = inject(DOCUMENT);
  private readonly page = viewChild.required<ElementRef<HTMLElement>>('page');
  private opened = false;

  constructor() {
    effect(() => {
      if (!this.session()) this.failure.set(undefined);
    });
  }

  /** After a change of page, as a browser does: a screen reader reads the new one. Not when the site opens. */
  protected focusPage(): void {
    if (this.opened) this.skipMenu();
    this.opened = true;
  }

  protected skipMenu(): void {
    this.page().nativeElement.focus();
  }

  /** Kept by the browser and shown again: hidden until the session is read, then the keyboard is where it was. */
  protected async shownAgain({ persisted }: PageTransitionEvent): Promise<void> {
    if (!persisted) return;
    const focused = this.document.activeElement;
    await this.current.shownAgain();
    if (focused instanceof HTMLElement) requestAnimationFrame(() => focused.focus());
  }

  protected async signOut(): Promise<void> {
    if (this.leaving()) return;
    this.leaving.set(true);
    this.failure.set(await this.current.signOut());
    this.leaving.set(false);
  }
}
