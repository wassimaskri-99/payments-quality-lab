import type { FailureKind, PaymentsFailure } from '../application/payments-gateway';
import type { AmountProblem } from '../domain/amount';
import type { PasswordChangeProblem, PasswordField } from '../domain/password-change';
import type { AccountField, FieldProblem } from '../domain/payer-draft';
import type { Status } from '../domain/payment';

// Every sentence of the pages that depends on what happened. None repeats what the person typed.
const FIELD: Readonly<Record<AccountField, Readonly<Partial<Record<FieldProblem, string>>>>> = {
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
  password: {
    missing: 'Choisissez un mot de passe.',
    tooShort: 'Le mot de passe doit avoir au moins 12 caractères.',
    tooLong: 'Le mot de passe ne peut pas dépasser 128 caractères.',
  },
};

export const fieldMessage = (field: AccountField, problem: FieldProblem | undefined): string | undefined =>
  problem && FIELD[field][problem];

const PASSWORD_CHANGE: Readonly<
  Record<PasswordField, Readonly<Partial<Record<PasswordChangeProblem, string | undefined>>>>
> = {
  current: { missing: 'Indiquez votre mot de passe actuel.', invalid: "Ce n'est pas votre mot de passe actuel." },
  next: { ...FIELD.password, missing: 'Choisissez un nouveau mot de passe.', same: "C'est déjà votre mot de passe." },
};

export const passwordMessage = (field: PasswordField, problem: PasswordChangeProblem | undefined): string | undefined =>
  problem && PASSWORD_CHANGE[field][problem];

export interface Notice {
  readonly title: string;
  readonly text: string;
  /** Sending the same thing again can help. */
  readonly canRetry: boolean;
}

export const PAYER_ID_PROBLEM = 'Un numéro de payeur commence par usr_ et a 12 caractères ensuite.';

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

export const PAYMENT_STATUS: Readonly<Record<Status, string>> = {
  CREATED: 'En attente',
  SUCCEEDED: 'Payé',
  FAILED: 'Échoué',
};

/** CREATED is not done: nobody knows yet, the money may still stay. */
export const REFUND_STATUS: Readonly<Record<Status, string>> = {
  CREATED: 'En cours',
  SUCCEEDED: 'Effectué',
  FAILED: 'Refusé',
};

/** What was tried. Those of NO_DUPLICATE say what a second try does. */
export type Attempt =
  | 'signUp'
  | 'changePassword'
  | 'signIn'
  | 'signOut'
  | 'pay'
  | 'refund'
  | 'findPayment'
  | 'receipt'
  | 'findPayer'
  | 'load';
const NO_DUPLICATE: Readonly<Partial<Record<Attempt, string>>> = {
  signUp: ' Rien ne sera créé en double.',
  pay: ' Vous ne serez pas débité deux fois.',
  changePassword: ' Si le mot de passe actuel est alors refusé, le nouveau est déjà en place.',
  refund: ' Le remboursement ne sera pas fait deux fois.',
};

const final = (title: string, text: string): Notice => ({ title, text, canRetry: false });
const again = (title: string, text: string): Notice => ({ title, text, canRetry: true });
const PAYMENT_NOT_FOUND = final('Paiement introuvable', "Vérifiez l'adresse de la page.");
const PAYER_NOT_FOUND = final('Payeur introuvable', "Vérifiez l'adresse de la page.");

type Notices = Readonly<Partial<Record<FailureKind, Notice>>>;
/** To a read, "refused" means that nothing can have this number. */
const nothingThere = (notice: Notice): Notices => ({ notFound: notice, refused: notice });

/** What a failure means for one attempt, when it says more than the common sentence. */
const SPECIFIC: Readonly<Partial<Record<Attempt, Notices>>> = {
  signUp: {
    refused: final(
      'Vos coordonnées ont été refusées',
      'Vérifiez votre nom, votre adresse e-mail et votre mot de passe, puis validez de nouveau.',
    ),
    emailTaken: final(
      'Vous avez déjà un compte',
      'Cette adresse e-mail est déjà utilisée. Connectez-vous avec votre mot de passe.',
    ),
  },
  signIn: {
    refused: final('Connexion refusée', 'Vérifiez votre adresse e-mail et votre mot de passe.'),
  },
  pay: {
    refused: final('Le paiement ne peut pas commencer', 'Vérifiez le montant, puis validez de nouveau.'),
    notFound: final('Le paiement ne peut pas commencer', 'Déconnectez-vous, reconnectez-vous, puis recommencez.'),
  },
  refund: {
    keyReused: final("Le remboursement n'a pas été envoyé", 'Validez de nouveau le montant.'),
    refused: final('Le remboursement a été refusé', 'Vérifiez le montant, puis validez de nouveau.'),
    notFound: PAYMENT_NOT_FOUND,
    forbidden: final('Remboursement impossible', 'Les remboursements sont fermés sur cet environnement.'),
  },
  findPayment: nothingThere(PAYMENT_NOT_FOUND),
  receipt: nothingThere(PAYMENT_NOT_FOUND),
  findPayer: nothingThere(PAYER_NOT_FOUND),
};

export function failureNotice(failure: PaymentsFailure, attempt: Attempt): Notice {
  const specific = SPECIFIC[attempt]?.[failure.kind];
  return specific ?? COMMON[failure.kind](failure, NO_DUPLICATE[attempt] ?? '');
}

const COMMON: Readonly<Record<FailureKind, (failure: PaymentsFailure, reassurance: string) => Notice>> = {
  refused: () => final("Votre demande n'a pas été acceptée", 'Vérifiez ce que vous avez saisi.'),
  busy: ({ details }, reassurance) =>
    again(
      'Votre demande est déjà en cours',
      `Attendez ${waitFor(details.retryAfterSeconds ?? 5)} avant de réessayer.${reassurance}`,
    ),
  unavailable: (_, reassurance) =>
    again('Le service de paiement ne répond pas', `Réessayez dans un instant.${reassurance}`),
  unreachable: (_, reassurance) =>
    again('Connexion impossible', `Vérifiez votre connexion internet, puis réessayez.${reassurance}`),
  keyReused: () => again("Votre demande n'a pas pu être envoyée", 'Réessayez.'),
  notFound: () => final('Page introuvable', "Vérifiez l'adresse de la page."),
  signedOut: () => final('Votre session est terminée', 'Connectez-vous de nouveau pour continuer.'),
  forbidden: () => final('Accès refusé', "Votre compte ne permet pas d'ouvrir cette page."),
  wrongCredentials: () => final('Connexion refusée', "L'adresse e-mail ou le mot de passe est incorrect."),
  emailTaken: () => final('Adresse déjà utilisée', 'Un compte existe déjà avec cette adresse e-mail.'),
  tooManyAttempts: ({ details }) =>
    final('Trop de tentatives', `Attendez ${waitFor(details.retryAfterSeconds ?? 60)} avant de réessayer.`),
  notRefundable: () =>
    final('Ce paiement ne peut pas être remboursé', "Il n'a pas abouti : il n'y a rien à rembourser."),
  aboveLeft: () =>
    final('Le montant est trop élevé', 'Un autre remboursement a peut-être été demandé. Actualisez, puis recommencez.'),
};

/** "12 secondes", "15 minutes": rounded up, so that the person does not come back too early. */
function waitFor(seconds: number): string {
  if (seconds < 90) return seconds === 1 ? '1 seconde' : `${seconds} secondes`;
  return `${Math.ceil(seconds / 60)} minutes`;
}
