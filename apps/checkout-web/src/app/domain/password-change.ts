import { type FieldProblem, passwordProblem } from './payer-draft';

/** Neither is kept once it is sent. */
export interface PasswordChange {
  readonly current: string;
  readonly next: string;
}
export type PasswordField = keyof PasswordChange;
/** `invalid`: not the current password. `same`: nothing would change. */
export type PasswordChangeProblem = FieldProblem | 'same';
export type PasswordChangeProblems = Readonly<Partial<Record<PasswordField, PasswordChangeProblem>>>;

const sameText = (a: string, b: string) => a.normalize('NFKC') === b.normalize('NFKC');

/** Empty = it can be sent. The current password is only asked for: its rules may have been others when it was chosen. */
export function checkPasswordChange({ current, next }: PasswordChange): PasswordChangeProblems {
  const problem = passwordProblem(next) ?? (sameText(current, next) ? 'same' : undefined);
  return { ...(current === '' && { current: 'missing' as const }), ...(problem && { next: problem }) };
}
