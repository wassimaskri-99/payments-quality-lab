/** What the payer can do on the payment page, with the ResultCode Mangopay gives (contracts/mangopay-subset.yaml). */
export const buttons = {
  pay: { label: 'Payer', code: '000000', message: 'Success' },
  decline: {
    label: 'Carte refusée par la banque',
    code: '101101',
    message: 'Transaction refused by the bank (Do not honor)',
  },
  secure: { label: 'Échec du 3-D Secure', code: '101301', message: '3DSecure authentication failed' },
  cancel: { label: 'Annuler', code: '101002', message: 'The transaction has been cancelled by the user' },
  expire: { label: 'Laisser la session finir', code: '101109', message: 'The payment session of 15 minutes is over' },
} as const;
export type Buttons = keyof typeof buttons;

interface Shown {
  readonly Id: string;
  readonly Status: string;
  readonly DebitedFunds: { readonly Amount: number; readonly Currency: string };
}

const escaped = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

/** Stands for the page of Mangopay. It asks for no card: this repository never sees one, even a false one. */
export function paymentPage({ Id, Status, DebitedFunds }: Shown): string {
  const amount = `${(DebitedFunds.Amount / 100).toFixed(2)} ${DebitedFunds.Currency}`;
  const choices = Object.entries(buttons).map(
    ([choice, { label }]) => `<button formaction="/secure-mode/${encodeURIComponent(Id)}/${choice}">${label}</button>`,
  );
  // any choice brings back to the shop: a result is final
  const done = `<p>Ce paiement est terminé.</p><button formaction="/secure-mode/${encodeURIComponent(Id)}/cancel">Retour à la boutique</button>`;
  return `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Simulateur de paiement</title>
    <style>
      :root { color-scheme: light dark; }
      body { max-width: 26rem; margin: 3rem auto; padding: 0 1rem; font: 1rem/1.5 system-ui, sans-serif; }
      form { display: grid; gap: 0.75rem; }
      button { min-height: 2.875rem; font: inherit; }
    </style>
  </head>
  <body>
    <main>
      <h1>Simulateur de paiement</h1>
      <p>Cette page remplace celle de Mangopay. Aucune carte n'est demandée, rien n'est débité.</p>
      <p>Montant : <strong>${escaped(amount)}</strong></p>
      <form method="post">
        ${Status === 'CREATED' ? choices.join('\n        ') : done}
      </form>
    </main>
  </body>
</html>`;
}
