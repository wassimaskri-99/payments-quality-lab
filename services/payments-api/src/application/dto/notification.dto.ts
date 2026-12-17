export interface ProviderNotificationCommand {
  readonly eventType: string;
  readonly resourceId: string;
  readonly unixDate: number;
}

export type NotificationOutcome = 'published' | 'duplicate';
