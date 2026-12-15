import {
  AuditFinding,
  buildAuditPrompt,
  fingerprintOf,
  nextArea,
  parseFindings,
  survivors,
} from './audit';

const finding: AuditFinding = {
  kind: 'bug',
  severity: 'high',
  effort: 'small',
  title: 'Pedido perdido',
  description: 'd',
  file: 'src/a.ts',
  line: 3,
  evidence: 'e',
  verify: 'v',
};

describe('the next part to audit', () => {
  const at = (day: number) => new Date(2026, 11, day);

  it('takes first the parts never audited, then the one audited longest ago', () => {
    const areas = ['a', 'b', 'c'];
    expect(nextArea(areas, [])).toBe('a');
    expect(nextArea(areas, [{ area: 'a', startedAt: at(1) }])).toBe('b');
    expect(
      nextArea(areas, [
        { area: 'a', startedAt: at(3) },
        { area: 'b', startedAt: at(1) },
        { area: 'c', startedAt: at(2) },
        { area: 'b', startedAt: at(4) },
      ]),
    ).toBe('c');
    expect(nextArea([], [])).toBeNull();
  });
});

describe('the answer of the auditor', () => {
  it('keeps the complete findings, with defaults for what is unclear, and at most ten', () => {
    const output = JSON.stringify({
      findings: [
        {
          ...finding,
          severity: 'enorme',
          effort: undefined,
          file: './src/a.ts',
          line: 'x',
        },
        { ...finding, evidence: '' },
        { ...finding, kind: 'feature' },
        ...Array.from({ length: 12 }, (_, i) => ({
          ...finding,
          title: `t${i}`,
        })),
      ],
    });

    const parsed = parseFindings(output);

    expect(parsed).toHaveLength(10);
    expect(parsed[0]).toMatchObject({
      severity: 'medium',
      effort: 'medium',
      file: 'src/a.ts',
      line: null,
    });
    expect(parsed.map((item) => item.title)).not.toContain('');
  });

  it('is an error without a findings list', () => {
    expect(() => parseFindings('{"hallazgos":[]}')).toThrow(/findings/);
  });

  it('lets through only what the refutation kept', () => {
    const list = [
      finding,
      { ...finding, title: 'otro' },
      { ...finding, title: 'tercero' },
    ];
    const output = JSON.stringify({
      verdicts: [
        { index: 1, keep: false },
        { index: 3, keep: true },
      ],
    });

    expect(survivors(list, output).map((item) => item.title)).toEqual([
      'tercero',
    ]);
    expect(() => survivors(list, '{}')).toThrow(/verdicts/);
  });
});

describe('the fingerprint of a finding', () => {
  it('ignores case, accents, punctuation and the line, but not the file', () => {
    const same = { ...finding, title: '¡PEDÍDO  perdido!', line: 90 };
    expect(fingerprintOf('Acme/Web', same)).toBe(
      fingerprintOf('acme/web', finding),
    );
    expect(
      fingerprintOf('acme/web', { ...finding, file: 'src/b.ts' }),
    ).not.toBe(fingerprintOf('acme/web', finding));
  });
});

describe('the audit prompt', () => {
  const build = (extra: Partial<Parameters<typeof buildAuditPrompt>[0]> = {}) =>
    buildAuditPrompt({
      repo: 'acme/web',
      branch: 'main',
      commit: 'abcdef123456',
      area: 'server/src/orders',
      changes: null,
      architectureRules: '',
      known: [],
      ...extra,
    });

  it('names the part, asks for evidence and only written architecture rules', () => {
    const prompt = build();
    expect(prompt).toContain('`server/src/orders`');
    expect(prompt).toContain(
      'Sin una regla escrita que lo diga no es un hallazgo',
    );
    expect(prompt).toContain('CLAUDE.md');
    expect(prompt).toContain(
      '(El proyecto no tiene reglas escritas en el workbench.)',
    );
    expect(prompt).toContain('Como mucho 10');
  });

  it('lists what changed, cut at sixty files', () => {
    const files = Array.from({ length: 70 }, (_, i) => `f${i}.ts`);
    const prompt = build({ changes: { fromCommit: '1234567890', files } });
    expect(prompt).toContain('git diff 1234567890 HEAD');
    expect(prompt).toContain('- f59.ts');
    expect(prompt).not.toContain('- f60.ts');
    expect(prompt).toContain('… y 10 más');
  });
});
