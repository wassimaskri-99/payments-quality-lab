import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FindPayer } from '../application/find-payer';
import type { Result } from '../application/result';
import type { Payer } from '../domain/payer';
import { CurrentSession } from './current-session';
import { FailureNotice } from './failure-notice';
import { loaded } from './loaded';
import { PasswordForm } from './password-form';

@Component({
  selector: 'app-profile-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, FailureNotice, PasswordForm],
  template: `
    <h1>Mon profil</h1>
    @let result = profile.result();
    @if (result?.kind === 'done') {
      @let payer = result.value;
      <dl>
        <div>
          <dt>Nom</dt>
          <dd>{{ payer.firstName }} {{ payer.lastName }}</dd>
        </div>
        <div>
          <dt>Adresse e-mail</dt>
          <dd>{{ payer.email }}</dd>
        </div>
        <div>
          <dt>Numéro de payeur, à donner à l'assistance</dt>
          <dd>
            <code>{{ payer.id }}</code>
          </dd>
        </div>
        <div>
          <dt>Compte créé le</dt>
          <dd>{{ payer.createdAt | date: 'd MMMM y' : '' : 'fr' }}</dd>
        </div>
      </dl>
      <app-password-form [email]="payer.email" />
    } @else if (result?.kind === 'failed') {
      <app-failure-notice
        attempt="load"
        [failure]="result.failure"
        [busy]="profile.loading()"
        (retry)="profile.retry()"
      />
    } @else {
      <p role="status">Chargement de votre profil…</p>
    }
  `,
})
export class ProfilePage {
  private readonly findPayer = inject(FindPayer);
  private readonly session = inject(CurrentSession).session;
  protected readonly profile = loaded((): Promise<Result<Payer>> => {
    const session = this.session();
    // the guard lets users only in; without a session the page is already being left
    return session?.role === 'user' ? this.findPayer.execute(session.payerId) : new Promise(() => undefined);
  });
}
