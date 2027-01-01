import { inject } from '@angular/core';
import {
  type CanActivateFn,
  type CanMatchFn,
  type GuardResult,
  RedirectCommand,
  Router,
  type UrlTree,
} from '@angular/router';
import type { Session } from '../domain/session';
import { type Role, returnPath } from '../domain/session';
import { CurrentSession, homeOf } from './current-session';

/** The space of one role: the others go to their own home, and nobody to the sign-in, then back here. */
export const onlyFor =
  (role: Role): CanMatchFn =>
  () => {
    const router = inject(Router);
    const asked = router.currentNavigation()?.extractedUrl.toString() ?? homeOf(role);
    return decided(session => {
      if (session?.role === role) return true;
      const toSignIn = router.createUrlTree(['/connexion'], { queryParams: { retour: asked } });
      return session ? router.parseUrl(homeOf(session.role)) : toSignIn;
    });
  };

/** Sign-in and sign-up: somebody who is signed in has nothing to do there. */
export const onlySignedOut: CanActivateFn = ({ queryParamMap }) => {
  const router = inject(Router);
  const back = returnPath(queryParamMap.get('retour'));
  return decided(session => (session ? router.parseUrl(back ?? homeOf(session.role)) : true));
};

export const goHome: CanActivateFn = () => {
  const router = inject(Router);
  return decided(session => router.parseUrl(session ? homeOf(session.role) : '/connexion'));
};

/** Nobody can tell who is there: the page says so, at the address that was asked. */
async function decided(decide: (session: Session | undefined) => true | UrlTree): Promise<GuardResult> {
  const router = inject(Router);
  const asked = router.currentNavigation()?.extractedUrl.toString() ?? '/';
  const result = await inject(CurrentSession).read();
  if (result.kind === 'done') return decide(result.value);
  const unavailable = router.createUrlTree(['/indisponible'], { queryParams: { page: asked } });
  return new RedirectCommand(unavailable, { skipLocationChange: true });
}
