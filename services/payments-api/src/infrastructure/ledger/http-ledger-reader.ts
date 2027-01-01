import type { RequestContext } from '../../application/dto/request-context.js';
import type { LedgerReader, LedgerTotals } from '../../application/ports/ledger-reader.js';

export interface LedgerSettings {
  /** Address of ledger-view (contracts/ledger-view.yaml). */
  readonly url: string;
  readonly timeoutMs: number;
}

const CURRENCIES: readonly unknown[] = ['EUR', 'USD', 'GBP'];
const isCents = (value: unknown): boolean => Number.isSafeInteger(value) && Number(value) >= 0;

function isTotal(item: unknown): item is LedgerTotals {
  const { currency, credits, debits } = (item ?? {}) as Partial<Record<keyof LedgerTotals, unknown>>;
  return CURRENCIES.includes(currency) && isCents(credits) && isCents(debits);
}

/** Adapter: LedgerReader port -> GET /totals of ledger-worker. One try: the dashboard does not wait for it. */
export class HttpLedgerReader implements LedgerReader {
  constructor(private readonly settings: LedgerSettings) {}

  async totals({ requestId }: RequestContext): Promise<readonly LedgerTotals[]> {
    const body = await this.get('/totals', requestId);
    if (!Array.isArray(body) || !body.every(isTotal)) throw new Error('Ledger answer is not readable');
    return body.map(({ currency, credits, debits }) => ({ currency, credits, debits }));
  }

  private async get(path: string, requestId: string): Promise<unknown> {
    const { url, timeoutMs } = this.settings;
    const init = { headers: { 'X-Request-Id': requestId }, signal: AbortSignal.timeout(timeoutMs) };
    const [status, text] = await fetch(`${url}${path}`, init)
      .then(async res => [res.status, await res.text()] as const)
      .catch(() => {
        throw new Error('Ledger unreachable or too slow');
      });
    if (status !== 200) throw new Error(`Ledger answered ${status}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('Ledger answer is not readable');
    }
  }
}
