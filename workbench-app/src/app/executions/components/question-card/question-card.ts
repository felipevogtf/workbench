import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Avatar } from '@shared/ui/avatar/avatar';
import { Button } from '@shared/ui/button/button';
import { Worker } from '../../models/execution';

/**
 * Una pregunta que espera al usuario, presentada por Lucy, con su recuadro para contestar. Quién pregunta va en `[about]` y la
 * recomendación, si la hay, en el contenido.
 */
@Component({
  selector: 'app-question-card',
  imports: [Avatar, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <article class="question">
      <header class="question__head">
        @if (lucy(); as who) {
          <app-avatar [name]="who.name" [src]="who.avatar" size="2.25rem" />
        }
        <strong>{{ lucy()?.name ?? 'Lucy' }} necesita tu respuesta</strong>
      </header>

      <ng-content select="[about]" />
      <blockquote class="question__text">{{ text() }}</blockquote>
      <ng-content />

      <form class="question__form" (submit)="$event.preventDefault(); send(box)">
        <label>
          <span>Tu respuesta</span>
          <textarea
            #box
            class="app-control"
            rows="3"
            [disabled]="busy()"
            [attr.aria-label]="'Respuesta para ' + asker()"
          ></textarea>
        </label>
        <button app-button size="sm" type="submit" [disabled]="busy()">Responder</button>
      </form>
    </article>
  `,
  styles: `
    .question {
      display: grid;
      gap: var(--space-3);
      padding: var(--space-4);
      border: 1px solid var(--warning);
      border-radius: var(--border-radius);
      background: var(--tone-warning-bg);
    }

    .question__head {
      display: flex;
      align-items: center;
      gap: var(--space-3);
    }

    .question__text {
      margin: 0;
      padding-left: var(--space-3);
      border-left: 3px solid var(--warning);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .question__form {
      display: grid;
      gap: var(--space-2);
      justify-items: start;
    }

    .question__form label {
      display: grid;
      gap: var(--space-1);
      width: 100%;
      font-size: 0.8125rem;
    }

    .question__form textarea {
      min-height: 5.5rem;
    }
  `,
})
export class QuestionCard {
  readonly text = input.required<string>();
  /** Quién pregunta: nombra el recuadro de la respuesta. */
  readonly asker = input.required<string>();
  readonly lucy = input<Worker | null>(null);
  readonly busy = input(false);

  readonly answer = output<string>();

  protected send(box: HTMLTextAreaElement): void {
    const text = box.value.trim();
    if (!text) return;
    this.answer.emit(text);
    box.value = '';
  }
}
