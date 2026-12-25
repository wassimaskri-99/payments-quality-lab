import type { PaymentsFailure } from '../application/payments-gateway';
import type { AmountProblem } from '../domain/amount';
import type { FieldProblem, PayerField } from '../domain/payer-draft';

// Every sentence of the pages that depends on what happened. None repeats what the person typed.
const FIELD: Readonly<Record<PayerField, Readonly<Record<FieldProblem, string>>>> = {
  firstName: {
    missing: 'Indiquez votre prénom.',
    tooLong: 'Le prénom ne peut pas dépasser 100 caractères.',
    invalid: 'Ce prénom ne peut pas être accepté.',
  },
  lastName: {
    missing: 'Indiquez votre nom.',
    tooLong: 'Le nom ne peut pas dépasser 100 caractères.',
    invalid: 'Ce nom ne peut pas être accepté.',
  },
  email: {
    missing: 'Indiquez votre adresse e-mail.',
    tooLong: "L'adresse e-mail ne peut pas dépasser 254 caractères.",
    invalid: "Cette adresse n'est pas valide. Exemple : nom@exemple.fr",
  },
};

export const fieldMessage = (field: PayerField, problem: FieldProblem | undefined): string | undefined =>
  problem && FIELD[field][problem];

export interface Notice {
  readonly title: string;
  readonly text: string;
  /** Sending the same thing again can help. */
  readonly canRetry: boolean;
}

const AMOUNT: Readonly<Record<AmountProblem, string>> = {
  missing: 'Indiquez un montant.',
  invalid: "Ce montant n'est pas valide. Exemple : 25,00",
  tooSmall: 'Le montant minimum est de 0,01 €.',
  tooLarge: 'Le montant ne peut pas dépasser 10 000 €.',
};

export const amountMessage = (problem: AmountProblem | undefined): string | undefined => problem && AMOUNT[problem];

/** ResultCode of Mangopay -> what happened to the person. */
const DECLINE: Readonly<Record<string, string>> = {
  '101001': "Le paiement n'a pas été terminé.",
  '101002': 'Le paiement a été annulé.',
  '101101': 'Votre banque a refusé la carte.',
  '101109': 'La page de paiement est restée ouverte trop longtemps.',
  '101301': "L'authentification auprès de votre banque a échoué.",
};

export const declineReason = (code: string | undefined): string => DECLINE[code ?? ''] ?? 'Le paiement a été refusé.';

/** What was tried. `register` and `pay` can be sent again without doing it twice; the others only read. */
export type Attempt = 'register' | 'find' | 'pay' | 'findPayment';
const NO_DUPLICATE: Readonly<Record<Attempt, string>> = {
  register: ' Rien ne sera créé en double.',
  find: '',
  pay: ' Vous ne serez pas débité deux fois.',
  findPayment: '',
};
const PAYMENT_REFUSED: Notice = {
  title: 'Le paiement ne peut pas commencer',
  text: 'Vérifiez le montant, puis validez de nouveau.',
  canRetry: false,
};
const PAYMENT_NOT_FOUND: Notice = {
  title: 'Paiement introuvable',
  text: "Vérifiez l'adresse de la page.",
  canRetry: false,
};
const PAYER_NOT_FOUND: Notice = {
  title: 'Dossier introuvable',
  text: "Vérifiez l'adresse de la page.",
  canRetry: false,
};

export function failureNotice(failure: PaymentsFailure, attempt: Attempt): Notice {
  // to a read, "refused" means that no payer and no payment can have this id
  const nothingThere = failure.kind === 'notFound' || failure.kind === 'refused';
  if (attempt === 'findPayment' && nothingThere) return PAYMENT_NOT_FOUND;
  if (attempt === 'find' && nothingThere) return PAYER_NOT_FOUND;
  if (attempt === 'pay' && failure.kind === 'refused') return PAYMENT_REFUSED;
  return commonNotice(failure, NO_DUPLICATE[attempt]);
}

function commonNotice({ kind, details }: PaymentsFailure, reassurance: string): Notice {
  switch (kind) {
    case 'refused':
      return {
        title: 'Vos coordonnées ont été refusées',
        text: 'Vérifiez votre nom et votre adresse e-mail, puis validez de nouveau.',
        canRetry: false,
      };
    case 'busy':
      return {
        title: 'Votre demande est déjà en cours',
        text: `Attendez ${details.retryAfterSeconds ?? 5} secondes avant de réessayer.${reassurance}`,
        canRetry: true,
      };
    case 'unavailable':
      return {
        title: 'Le service de paiement ne répond pas',
        text: `Réessayez dans un instant.${reassurance}`,
        canRetry: true,
      };
    case 'unreachable':
      return {
        title: 'Connexion impossible',
        text: `Vérifiez votre connexion internet, puis réessayez.${reassurance}`,
        canRetry: true,
      };
    case 'keyReused':
      return { title: "Votre demande n'a pas pu être envoyée", text: 'Réessayez.', canRetry: true };
    case 'notFound':
      return PAYER_NOT_FOUND;
  }
}
