import { Proposal } from '@proposals/domain/entities/proposal.entity';
import { ProposalsService } from './proposals.service';
import { FakeTasks, InMemoryProposals } from './testing/fakes';

describe('ProposalsService', () => {
  let proposals: InMemoryProposals;
  let tasks: FakeTasks;
  let service: ProposalsService;
  let proposal: Proposal;

  beforeEach(async () => {
    proposals = new InMemoryProposals();
    tasks = new FakeTasks();
    service = new ProposalsService(proposals, tasks);
    proposal = Proposal.create({
      runId: 'run-1',
      source: 'auditor',
      agentName: 'Auditor',
      repo: 'acme/web',
      kind: 'security',
      severity: 'high',
      effort: 'small',
      title: 'El token queda en el registro',
      description: 'Se imprime la URL con el token.',
      file: 'src/git.ts',
      line: 40,
      commit: 'abcdef123456',
      evidence: 'logger.warn(url)',
      verify: 'Buscar el token en el registro',
      fingerprint: 'f',
    });
    await proposals.save(proposal);
  });

  it('turns it into a local task of the chosen task project, with its repository and evidence', async () => {
    const accepted = await service.accept(proposal.id, 'tp-1');

    expect(accepted).toMatchObject({ status: 'accepted', issueId: 'issue-1' });
    expect(tasks.created).toEqual([
      expect.objectContaining({
        name: 'El token queda en el registro',
        taskProjectId: 'tp-1',
        repo: 'acme/web',
      }),
    ]);
    const { description } = tasks.created[0];
    expect(description).toContain('Se imprime la URL con el token.');
    expect(description).toContain('`src/git.ts:40`');
    expect(description).toContain('logger.warn(url)');
    expect(description).toContain(
      'Lo propuso Auditor al revisar el commit abcdef12',
    );
  });

  it('writes an idea as a problem to solve, not as evidence of a bug', async () => {
    const idea = Proposal.create({
      runId: null,
      source: 'ideas',
      agentName: 'Ideas',
      repo: 'acme/web',
      kind: 'feature',
      severity: 'medium',
      effort: 'large',
      title: 'Programar auditorías',
      description: 'Un horario',
      file: null,
      line: null,
      commit: null,
      evidence: 'Se lanzan a mano',
      verify: 'Corre sola una semana',
      fingerprint: 'i',
    });
    await proposals.save(idea);

    await service.accept(idea.id, 'tp-1');

    const { description } = tasks.created[0];
    expect(description).toContain('**Prioridad:** media');
    expect(description).toContain('**Problema**\nSe lanzan a mano');
    expect(description).toContain('**Cómo saber que funcionó**');
    expect(description).toContain('conviene planificarlas');
  });

  it('stays proposed when the task cannot be created', async () => {
    tasks.error = new Error('Project not found');

    await expect(service.accept(proposal.id, 'tp-1')).rejects.toThrow(
      'Project not found',
    );
    expect(proposal.status).toBe('proposed');
  });

  it('discards it with a reason, and only once', async () => {
    await expect(service.discard(proposal.id, '  ')).rejects.toThrow(/why/);

    const discarded = await service.discard(proposal.id, ' Ya se maneja ');

    expect(discarded).toMatchObject({
      status: 'discarded',
      discardReason: 'Ya se maneja',
    });
    await expect(service.accept(proposal.id, 'tp-1')).rejects.toMatchObject({
      kind: 'conflict',
    });
    await expect(service.discard('nope', 'x')).rejects.toMatchObject({
      kind: 'not-found',
    });
  });

  it('lists them by status', async () => {
    await service.discard(proposal.id, 'No');

    expect(await service.list({ status: 'proposed' })).toEqual([]);
    expect(await service.list({ status: 'discarded' })).toHaveLength(1);
  });
});
