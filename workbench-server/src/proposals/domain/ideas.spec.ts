import { buildIdeasPrompt, parseIdeas } from './ideas';

const idea = {
  kind: 'improvement',
  priority: 'low',
  effort: 'small',
  title: 'Caché de proyectos',
  problem: 'Se pide la lista en cada pantalla',
  proposal: 'Guardarla en un store',
  benefit: 'Menos llamadas',
  risk: 'Datos viejos',
  similar: 'nada',
  measure: 'Una sola llamada por sesión',
  file: './src/app/projects/data-access/projects.store.ts',
};

describe('the answer of the ideas agent', () => {
  it('keeps the ideas with a concrete problem and a proposal, at most five', () => {
    const output = JSON.stringify({
      ideas: [
        idea,
        { ...idea, problem: '' },
        { ...idea, proposal: '' },
        { ...idea, kind: 'bug' },
        ...Array.from({ length: 6 }, (_, i) => ({ ...idea, title: `t${i}` })),
      ],
    });

    const ideas = parseIdeas(output);

    expect(ideas).toHaveLength(5);
    expect(ideas[0]).toMatchObject({
      kind: 'improvement',
      severity: 'low',
      effort: 'small',
      file: 'src/app/projects/data-access/projects.store.ts',
      line: null,
      evidence: 'Se pide la lista en cada pantalla',
      verify: 'Una sola llamada por sesión',
    });
    expect(ideas[0].description).toBe(
      'Guardarla en un store\n\n**Beneficio:** Menos llamadas\n\n**Si sale mal:** Datos viejos\n\n**Parecido que ya existe:** nada',
    );
  });

  it('takes «null» as no file, and is an error without an ideas list', () => {
    expect(
      parseIdeas(JSON.stringify({ ideas: [{ ...idea, file: 'null' }] }))[0]
        .file,
    ).toBeNull();
    expect(() => parseIdeas('{"findings":[]}')).toThrow(/ideas/);
  });
});

describe('the ideas prompt', () => {
  it('asks to read the docs, not to repeat what was proposed, and to bring a problem', () => {
    const prompt = buildIdeasPrompt({
      repo: 'acme/web',
      branch: 'main',
      commit: 'abcdef1234',
      known: [
        {
          title: 'Modo oscuro',
          file: null,
          status: 'discarded',
          discardReason: 'No hace falta',
        },
      ],
    });

    expect(prompt).toContain('`docs/`');
    expect(prompt).toContain('[descartada: No hace falta] Modo oscuro');
    expect(prompt).toContain('Sin un problema concreto detrás no es una idea');
    expect(prompt).toContain('Como mucho 5');
  });
});
