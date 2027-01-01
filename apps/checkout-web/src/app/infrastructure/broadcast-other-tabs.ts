import type { OtherTabs } from '../application/other-tabs';

/** Adapter: a channel of the browser, limited to our own site. Only the number of the account goes through it. */
export class BroadcastOtherTabs implements OtherTabs {
  private readonly channel = new BroadcastChannel('session');

  announce(accountId: string | undefined): void {
    this.channel.postMessage(accountId ?? '');
  }

  onAnnounced(react: (accountId: string | undefined) => void): void {
    this.channel.addEventListener('message', ({ data }: MessageEvent<unknown>) =>
      react(typeof data === 'string' && data !== '' ? data : undefined),
    );
  }
}
