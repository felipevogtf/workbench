import { DomainError } from '@core/domain/domain.error';

/**
 * El JSON de la respuesta de un agente: dentro de un bloque ```json o, si no, entre la primera llave y
 * la última. Los modelos suelen agregar texto alrededor aunque se les pida solo JSON.
 */
export function extractJson(text: string): unknown {
  const candidates: string[] = [];

  const fenced = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (const match of text.matchAll(fenced)) candidates.push(match[1].trim());

  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first)
    candidates.push(text.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // se prueba el siguiente
    }
  }
  const start = text.trim().replace(/\s+/g, ' ');
  throw new DomainError(
    `The agent did not answer with valid JSON. Start of its answer: ${start.slice(0, 200)}`,
  );
}
