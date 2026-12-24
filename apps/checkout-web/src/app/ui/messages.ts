import type { PaymentsFailure } from '../application/payments-gateway';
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

/** `register` sends details, and can be repeated without creating a second payer; `find` only reads. */
export type Attempt = 'register' | 'find';
const NO_DUPLICATE: Readonly<Record<Attempt, string>> = { register: ' Rien ne sera créé en double.', find: '' };

export function failureNotice({ kind, details }: PaymentsFailure, attempt: Attempt): Notice {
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
        text: `Attendez ${details.retryAfterSeconds ?? 5} secondes avant de réessayer.${NO_DUPLICATE[attempt]}`,
        canRetry: true,
      };
    case 'unavailable':
      return {
        title: 'Le service de paiement ne répond pas',
        text: `Réessayez dans un instant.${NO_DUPLICATE[attempt]}`,
        canRetry: true,
      };
    case 'unreachable':
      return {
        title: 'Connexion impossible',
        text: `Vérifiez votre connexion internet, puis réessayez.${NO_DUPLICATE[attempt]}`,
        canRetry: true,
      };
    case 'keyReused':
      return { title: "Votre demande n'a pas pu être envoyée", text: 'Réessayez.', canRetry: true };
    case 'notFound':
      return { title: 'Dossier introuvable', text: "Vérifiez l'adresse de la page.", canRetry: false };
  }
}
