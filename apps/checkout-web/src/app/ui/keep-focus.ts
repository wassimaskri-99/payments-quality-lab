import { afterNextRender, DOCUMENT, EnvironmentInjector, inject } from '@angular/core';

/**
 * To call in a constructor. The function it gives is called when what the person asked for replaces the button they
 * have pressed: the focus goes to the page, as after a change of page, unless it is still somewhere.
 */
export function focusKeeper(): () => void {
  const document = inject(DOCUMENT);
  const injector = inject(EnvironmentInjector); // still there if the page is left before the answer
  return () => {
    afterNextRender(
      () => {
        if (document.activeElement === document.body) document.querySelector('main')?.focus();
      },
      { injector },
    );
  };
}
