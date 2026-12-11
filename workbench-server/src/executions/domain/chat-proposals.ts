import {
  ExecutionRepo,
  ExecutionStatus,
  ExecutionTicket,
  TICKET_LEVELS,
  TicketLevel,
} from './entities/execution.props';
import { MAX_REPOS, parseRepo } from './repo';

/**
 * Una nota para el agente de un ticket. En uno ya hecho de una ejecución completada la nota lo REABRE: vuelve a desarrollo y
 * revisión con ella.
 */
export interface NoteProposal {
  kind: 'note';
  ticketId: string;
  /** El número del ticket tal como se lista en el contexto de Lucy (desde 1). */
  ticket: number;
  title: string;
  text: string;
  /** Verdadero cuando el ticket ya está hecho: confirmar la nota lo reabre. */
  reopen: boolean;
}

/** Un ticket nuevo (un hotfix, algo que no se consideró) para sumar a una ejecución completada. */
export interface NewTicketProposal {
  kind: 'ticket';
  title: string;
  /** La descripción del ticket. */
  text: string;
  level: TicketLevel;
  /** `organización/repo` cuando la tarea tiene varios; `null` = el primero. */
  repo: string | null;
}

/** Pedir la revisión final de toda la rama. */
export interface FinalReviewProposal {
  kind: 'final-review';
}

/** Sumar un repositorio a la ejecución (p. ej. una integración con otro proyecto), sin tocar las etiquetas de la tarea. */
export interface RepoProposal {
  kind: 'repo';
  /** `organización/repo`. */
  repo: string;
  /** El enlace completo, normalizado. */
  url: string;
  /** Para qué se necesita. */
  text: string;
}

export type ChatProposal =
  NoteProposal | NewTicketProposal | FinalReviewProposal | RepoProposal;

export interface ProposalContext {
  tickets: readonly ExecutionTicket[];
  status: ExecutionStatus;
  /** Ya hay una revisión final en marcha: no se vuelve a ofrecer. */
  finalReviewRunning: boolean;
  /** Los repositorios de la tarea, `organización/repo`. */
  repos: readonly string[];
}

const MAX_PROPOSALS = 5;
const MAX_NOTE = 2_000;
const MAX_TITLE = 120;
const MAX_DESCRIPTION = 4_000;

const NOTE = /^[ \t]*NOTA[ \t]+(\d+)[ \t]*:[ \t]*(.+?)[ \t]*$/i;
// Lo que sigue al título es la descripción y, si el último campo es un repo, el repo: la descripción puede llevar `|` (una
// expresión regular, una tabla) sin que la línea deje de ser una propuesta.
const TICKET =
  /^[ \t]*TICKET[ \t]*(simple|medium|complex)?[ \t]*\|[ \t]*([^|]+?)[ \t]*\|[ \t]*(.+?)[ \t]*$/i;
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;
const FINAL_REVIEW = /^[ \t]*REVISI[OÓ]N[ \t]+FINAL[ \t]*$/i;
const REPO = /^[ \t]*REPO[ \t]+(\S+)(?:[ \t]*\|[ \t]*(.+?))?[ \t]*$/i;

/**
 * Separa de la respuesta de Lucy las líneas que son propuestas y no texto para leer: `NOTA <número>: <instrucción>`,
 * `TICKET <nivel> | <título> | <descripción> [| <repo>]`, `REPO <enlace> | <motivo>` y `REVISION FINAL`. Ninguna se ejecuta sola: el usuario las confirma.
 *
 * Una línea que no se puede ofrecer se deja en la respuesta, a la vista: un ticket que no existe, una nota para un ticket
 * hecho cuando la ejecución no está completada (nadie lo volvería a trabajar), o un ticket nuevo o una revisión final
 * con la ejecución sin terminar.
 */
export function extractProposals(
  reply: string,
  context: ProposalContext,
): { reply: string; proposals: ChatProposal[] } {
  const proposals: ChatProposal[] = [];
  const kept: string[] = [];
  const completed = context.status === 'completed';

  for (const line of reply.split(/\r?\n/)) {
    const proposal =
      proposals.length < MAX_PROPOSALS
        ? proposalOf(unformatted(line), context, completed)
        : null;
    // Dos pedidos de revisión final serían la misma.
    if (
      !proposal ||
      (proposal.kind === 'final-review' &&
        proposals.some((other) => other.kind === 'final-review'))
    ) {
      kept.push(line);
      continue;
    }
    proposals.push(proposal);
  }

  return { reply: withoutEmptyFences(kept.join('\n')).trim(), proposals };
}

/**
 * La línea sin el formato con que los modelos suelen envolverla: viñeta, número o cita (`- `, `1. `, `> `), negritas o comillas invertidas
 * (`**NOTA 2:** …`, `` `NOTA 2: …` ``). Así una propuesta bien escrita no se pierde por cómo se vea.
 */
export function unformatted(line: string): string {
  let text = line.trim().replace(/^(?:(?:[-*+>]|\d+[.)])[ \t]+)+/, '');
  // Si toda la línea va entre marcas (`…`, **…**), se quitan las de las dos puntas.
  const wrap =
    /^([*_`]{1,3})(?=(?:NOTA|TICKET|REPO|REVISI[OÓ]N|CREAR|EDITAR|ELIMINAR|REASIGNAR)\b)/i.exec(
      text,
    );
  if (wrap) {
    text = text.slice(wrap[1].length);
    if (text.endsWith(wrap[1])) text = text.slice(0, -wrap[1].length);
  }
  // `NOTA 2**: …` y `NOTA 2:** …`: las marcas pegadas a la palabra clave.
  return text
    .replace(/^(NOTA[ \t]+\d+)[*_`]+/i, '$1')
    .replace(/^(NOTA[ \t]+\d+[ \t]*:)[*_`]+/i, '$1');
}

/** Si Lucy puso sus líneas dentro de un bloque de código, al sacarlas queda el bloque vacío: se quita. */
function withoutEmptyFences(text: string): string {
  return text.replace(/```[a-z]*[ \t]*\r?\n?[ \t]*```/gi, '');
}

/**
 * Lucy dice que hay un botón para confirmar, pero no escribió la línea que lo crea. Pasa: el modelo se olvida de ponerla. Se
 * detecta por lo que dice y no por la línea, que no existe.
 */
export function promisesAButton(reply: string): boolean {
  return /(?:confirm\w*[^.\n]{0,40}\bbot[oó]n|\bbot[oó]n\s+(?:de\s+abajo|para\s+confirmar)|con\s+el\s+bot[oó]n\s+(?:de\s+abajo|que\s+te))/i.test(
    reply,
  );
}

function proposalOf(
  line: string,
  context: ProposalContext,
  completed: boolean,
): ChatProposal | null {
  const note = NOTE.exec(line);
  if (note) {
    const ticket = context.tickets[Number(note[1]) - 1];
    if (!ticket) return null;
    const done = ticket.status === 'done';
    // Un ticket hecho solo se vuelve a trabajar si se reabre, y eso solo se puede con la ejecución completada.
    if (done && !completed) return null;
    return {
      kind: 'note',
      ticketId: ticket.id,
      ticket: Number(note[1]),
      title: ticket.title,
      text: note[2].slice(0, MAX_NOTE),
      reopen: done,
    };
  }

  const added = TICKET.exec(line);
  if (added) {
    if (!completed) return null;
    let description = added[3];
    let wanted: string | undefined;
    const cut = description.lastIndexOf('|');
    if (cut >= 0) {
      const tail = description.slice(cut + 1).trim();
      // Un último campo con forma de repo lo es, aunque no sea de esta tarea (se ignora); si no, sigue siendo descripción.
      if (REPO_NAME.test(tail)) {
        wanted = tail.toLowerCase();
        description = description.slice(0, cut).trim();
      }
    }
    if (!description) return null;
    const level = TICKET_LEVELS.find(
      (each) => each === added[1]?.toLowerCase(),
    );
    return {
      kind: 'ticket',
      title: added[2].slice(0, MAX_TITLE),
      text: description.slice(0, MAX_DESCRIPTION),
      level: level ?? 'medium',
      repo:
        context.repos.find((repo) => repo.toLowerCase() === wanted) ??
        (wanted
          ? null
          : mentionedRepo(`${added[2]} ${description}`, context.repos)),
    };
  }

  const repoLine = REPO.exec(line);
  if (repoLine) {
    if (!completed || context.repos.length >= MAX_REPOS) return null;
    let repo: ExecutionRepo;
    try {
      repo = parseRepo(repoLine[1]);
    } catch {
      // Un enlace que no sirve se deja en la respuesta, a la vista, en vez de ofrecer un botón que fallaría.
      return null;
    }
    if (
      context.repos.some(
        (each) => each.toLowerCase() === repo.fullName.toLowerCase(),
      )
    ) {
      return null;
    }
    return {
      kind: 'repo',
      repo: repo.fullName,
      url: repo.url,
      text: (repoLine[2] ?? '').slice(0, MAX_NOTE),
    };
  }

  if (FINAL_REVIEW.test(line)) {
    return completed && !context.finalReviewRunning
      ? { kind: 'final-review' }
      : null;
  }
  return null;
}

/**
 * Si el ticket no dice su repo pero nombra uno solo de la tarea («Repo miflota-web», «MiFlota web: …»), es ese: sin repo iría
 * al primero, y un ticket en el repo equivocado termina sin cambios y hace fallar la ejecución.
 */
function mentionedRepo(text: string, repos: readonly string[]): string | null {
  const lower = text.toLowerCase();
  const found = repos.filter((repo) => {
    const name = (repo.split('/')[1] ?? repo)
      .toLowerCase()
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/-/g, '[\\s_-]');
    return new RegExp(`(^|[^\\w-])${name}($|[^\\w-])`).test(lower);
  });
  return found.length === 1 ? found[0] : null;
}
