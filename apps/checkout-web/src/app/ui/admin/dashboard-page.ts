import { DatePipe, PercentPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ReadDashboard } from '../../application/admin-reads';
import { FailureNotice } from '../failure-notice';
import { loaded } from '../loaded';
import { MoneyPipe } from '../money';
import { alertLine } from './alerts';

const PERIODS = [
  { name: '24h', label: '24 heures', days: 1 },
  { name: '7j', label: '7 jours', days: 7 },
  { name: '30j', label: '30 jours', days: 30 },
] as const;

@Component({
  selector: 'app-dashboard-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, PercentPipe, RouterLink, FailureNotice, MoneyPipe],
  templateUrl: './dashboard-page.html',
})
export class DashboardPage {
  private readonly readDashboard = inject(ReadDashboard);
  /** From the address: ?periode=7j */
  readonly periode = input<string>();
  protected readonly periods = PERIODS;
  protected readonly period = computed(() => PERIODS.find(({ name }) => name === this.periode()) ?? PERIODS[0]);
  protected readonly dashboard = loaded(() => this.readDashboard.execute(this.period().days));
  protected readonly alerts = computed(() => {
    const result = this.dashboard.result();
    return result?.kind === 'done' ? result.value.alerts.map(alert => alertLine(alert, result.value)) : [];
  });
}
