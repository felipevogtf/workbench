import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Button } from '@shared/ui/button/button';
import { BoardCard, Worker } from '../../models/execution';
import { QuestionCard } from '../question-card/question-card';

/**
 * Las preguntas de los desarrolladores que esperan al usuario: Lucy se las escala con su recomendación.
 * El usuario puede aceptarla o escribir su propia respuesta. Esta pieza no guarda nada: avisa al padre.
 */
@Component({
  selector: 'app-ticket-questions',
  imports: [Button, QuestionCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="questions" aria-label="Preguntas de los trabajadores">
      @for (card of cards(); track card.ticket.id) {
        @let question = card.ticket.question;
        @if (question) {
          <app-question-card
            [text]="question.text"
            [asker]="question.from"
            [lucy]="lucy()"
            [busy]="busy()"
            (answer)="answer.emit({ ticketId: card.ticket.id, text: $event })"
          >
            <p about>
              <strong>{{ question.from }}</strong> pregunta en el ticket {{ card.number }} «{{
                card.ticket.title
              }}»:
            </p>

            @if (question.recommendation) {
              <p>
                <strong>Recomendación de {{ lucy()?.name ?? 'Lucy' }}:</strong>
                {{ question.recommendation }}
              </p>
              <button
                app-button
                variant="secondary"
                size="sm"
                type="button"
                [disabled]="busy()"
                (click)="accept(card)"
              >
                Usar la recomendación
              </button>
            } @else {
              <p class="muted">{{ lucy()?.name ?? 'Lucy' }} está pensando qué recomendar…</p>
            }
          </app-question-card>
        }
      }
    </section>
  `,
  styles: `
    .questions {
      display: grid;
      gap: var(--space-3);
    }

    p {
      margin: 0;
    }

    .muted {
      opacity: 0.7;
    }
  `,
})
export class TicketQuestions {
  /** Solo las tarjetas con una pregunta pendiente. */
  readonly cards = input.required<readonly BoardCard[]>();
  readonly lucy = input<Worker | null>(null);
  readonly busy = input(false);

  readonly answer = output<{ ticketId: string; text: string }>();

  protected accept(card: BoardCard): void {
    const text = card.ticket.question?.recommendation;
    if (text) this.answer.emit({ ticketId: card.ticket.id, text });
  }
}
