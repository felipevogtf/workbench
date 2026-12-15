import { Proposal } from './proposal.entity';

const data = {
  runId: null,
  source: 'auditor' as const,
  agentName: 'Auditor',
  repo: 'acme/web',
  kind: 'bug' as const,
  severity: 'high' as const,
  effort: 'small' as const,
  title: '  Pedido perdido  ',
  description: 'd',
  file: null,
  line: null,
  commit: null,
  evidence: 'e',
  verify: 'v',
  fingerprint: 'f',
};

describe('Proposal', () => {
  it('starts proposed, with its title trimmed', () => {
    const proposal = Proposal.create(data);
    expect(proposal.status).toBe('proposed');
    expect(proposal.title).toBe('Pedido perdido');
  });

  it('rejects an empty title or an unknown kind', () => {
    expect(() => Proposal.create({ ...data, title: ' ' })).toThrow();
    expect(() => Proposal.create({ ...data, kind: 'otro' as never })).toThrow(
      /kind/,
    );
  });

  it('is accepted or discarded once', () => {
    const accepted = Proposal.create(data);
    accepted.accept('issue-1');
    expect(accepted).toMatchObject({ status: 'accepted', issueId: 'issue-1' });
    expect(accepted.decidedAt).not.toBeNull();
    expect(() => accepted.discard('x')).toThrow(/already accepted/);
  });
});
