import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TimeAgoPipe } from '@shared/pipes/time-ago';
import { Badge } from '@shared/ui/badge/badge';
import { AuditRun, SOURCE_LABELS, formatCost, runMinutes, runSummary } from '../../models/proposal';

/** El historial de corridas del auditor y del de ideas: quién, dónde, cuándo, cuánto tardó y costó, y qué dejó. */
@Component({
  selector: 'app-run-list',
  imports: [TimeAgoPipe, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="runs" [attr.aria-label]="label()">
      @for (run of runs(); track run.id) {
        <li class="run">
          <app-badge
            [tone]="run.status === 'failed' ? 'danger' : run.status === 'done' ? 'success' : 'info'"
            [loading]="run.status === 'running'"
          >
            {{ run.status === 'running' ? 'En marcha' : run.status === 'done' ? 'Lista' : 'Falló' }}
          </app-badge>
          <span class="run__agent">{{ sources[run.agent] }}</span>
          <span class="run__repo">{{ run.repo }}</span>
          @if (run.area) {
            <code class="run__area">{{ run.area }}</code>
          }
          <span class="run__summary">{{ summary(run) }}</span>
          <span class="run__meta">
            {{ run.trigger === 'schedule' ? 'Programada' : 'A mano' }},
            {{ run.startedAt | timeAgo }}
            @if (minutes(run); as total) {
              · {{ total }} min
            }
            @if (cost(run.costUsd); as price) {
              · {{ price }}
            }
          </span>
        </li>
      }
    </ul>
  `,
  styles: `
    .runs {
      display: grid;
      gap: var(--space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .run {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-1) var(--space-2);
      font-size: 0.875rem;
    }

    .run__agent,
    .run__repo {
      font-weight: 600;
    }

    .run__area {
      font-size: 0.8125rem;
    }

    .run__summary {
      flex: 1 1 240px;
      overflow-wrap: anywhere;
    }

    .run__meta {
      color: var(--text-color);
    }
  `,
})
export class RunList {
  readonly runs = input.required<readonly AuditRun[]>();
  readonly label = input('Corridas recientes');

  protected readonly sources = SOURCE_LABELS;
  protected readonly summary = runSummary;
  protected readonly minutes = runMinutes;
  protected readonly cost = formatCost;
}
