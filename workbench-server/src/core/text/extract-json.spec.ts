import { extractJson } from './extract-json';

describe('extractJson', () => {
  it('reads plain JSON', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
  });

  it('reads JSON inside a fenced block, ignoring the text around it', () => {
    expect(extractJson('Claro:\n```json\n{"a":1}\n```\nListo.')).toEqual({
      a: 1,
    });
  });

  it('reads JSON surrounded by text without a fence', () => {
    expect(extractJson('Aquí va {"a":{"b":2}} y nada más')).toEqual({
      a: { b: 2 },
    });
  });

  it('skips a fenced block that is not JSON and uses the next candidate', () => {
    expect(extractJson('```ts\nconst a = 1;\n```\n{"ok":true}')).toEqual({
      ok: true,
    });
  });

  it('rejects text without JSON', () => {
    expect(() => extractJson('nada')).toThrow('valid JSON');
  });
});
