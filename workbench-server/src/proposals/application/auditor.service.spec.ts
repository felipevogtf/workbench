import { AuditRun } from '@proposals/domain/entities/audit-run.entity';
import { Proposal } from '@proposals/domain/entities/proposal.entity';
import { AuditorService } from './auditor.service';
import {
  FakeAuditor,
  FakeProjects,
  FakeWorkspace,
  InMemoryAuditRuns,
  InMemoryProposals,
} from './testing/fakes';

const finding = (title: string, extra: Record<string, unknown> = {}) => ({
  kind: 'bug',
  severity: 'high',
  effort: 'small',
  title,
  description: 'Se pierde el pedido',
  file: 'server/src/a/x.ts',
  line: 12,
  evidence: 'La línea 12 no espera la promesa',
  verify: 'Una prueba que guarde y lea',
  ...extra,
});
const findings = (...items: object[]) => JSON.stringify({ findings: items });
const verdicts = (...keep: boolean[]) =>
  JSON.stringify({
    verdicts: keep.map((value, index) => ({
      index: index + 1,
      keep: value,
      reason: 'x',
    })),
  });

describe('AuditorService', () => {
  let runs: InMemoryAuditRuns;
  let proposals: InMemoryProposals;
  let projects: FakeProjects;
  let workspace: FakeWorkspace;
  let auditor: FakeAuditor;
  let service: AuditorService;

  beforeEach(() => {
    runs = new InMemoryAuditRuns();
    proposals = new InMemoryProposals();
    projects = new FakeProjects();
    workspace = new FakeWorkspace();
    auditor = new FakeAuditor();
    service = new AuditorService(runs, proposals, projects, workspace, auditor);
  });

  async function audit() {
    const run = await service.start('acme/web');
    await service.settled(run.id);
    return run;
  }

  it('answers at once and leaves the audit running', async () => {
    auditor.replies = [findings()];

    const run = await service.start('acme/web');

    expect(run.status).toBe('running');
    await service.settled(run.id);
    expect(run.status).toBe('done');
  });

  it('keeps only what survives the refutation, as proposals', async () => {
    auditor.replies = [
      findings(finding('Pedido perdido'), finding('Falso positivo')),
      verdicts(true, false),
    ];

    const run = await audit();

    expect(run).toMatchObject({
      status: 'done',
      found: 2,
      kept: 1,
      created: 1,
      area: 'server/src/a',
      commit: 'c2c2c2c2',
      agentName: 'Auditor',
    });
    const [proposal] = await proposals.find({});
    expect(proposal).toMatchObject({
      title: 'Pedido perdido',
      status: 'proposed',
      repo: 'acme/web',
      runId: run.id,
      commit: 'c2c2c2c2',
      agentName: 'Auditor',
    });
    expect(auditor.prompts[1]).toContain('intentar\nrefutarlos');
    expect(auditor.prompts[1]).toContain('Falso positivo');
    expect(workspace.released).toEqual([`/audits/${run.id}`]);
  });

  it('does not ask for a refutation when it found nothing', async () => {
    auditor.replies = [findings()];

    const run = await audit();

    expect(auditor.prompts).toHaveLength(1);
    expect(run).toMatchObject({ status: 'done', found: 0, created: 0 });
  });

  it('gives the auditor the rules and what was already proposed, with the reason it was discarded', async () => {
    const old = Proposal.create({
      ...finding('Vieja'),
      kind: 'bug',
      severity: 'low',
      effort: 'small',
      runId: null,
      agentName: 'Auditor',
      repo: 'acme/web',
      commit: null,
      fingerprint: 'x',
    });
    old.discard('Es intencional');
    await proposals.save(old);

    await audit();

    expect(auditor.prompts[0]).toContain(
      'Los controladores no hablan con la base.',
    );
    expect(auditor.prompts[0]).toContain(
      '[descartada: Es intencional] Vieja — server/src/a/x.ts',
    );
  });

  it('looks first at what changed since the last audit, then at the next part', async () => {
    auditor.replies = [findings(), findings()];
    await audit();
    workspace.commit = 'd3d3d3d3';

    const second = await audit();

    expect(second).toMatchObject({
      area: 'server/src/b',
      fromCommit: 'c2c2c2c2',
      commit: 'd3d3d3d3',
    });
    expect(workspace.asked).toEqual([{ fromCommit: 'c2c2c2c2' }]);
    expect(auditor.prompts[1]).toContain('server/src/a/x.ts');
    expect(auditor.prompts[1]).toContain('`server/src/b`');
    expect(auditor.prompts[0]).not.toContain('desde la auditoría anterior');
  });

  it('says nothing changed when the code is the same as last time', async () => {
    auditor.replies = [findings(), findings()];
    await audit();

    const second = await audit();

    expect(second.fromCommit).toBeNull();
    expect(workspace.asked).toEqual([]);
    expect(auditor.prompts[1]).toContain('Nada: el código es el mismo');
  });

  it('does not propose twice the same finding', async () => {
    auditor.replies = [
      findings(finding('Pedido perdido')),
      verdicts(true),
      findings(finding('Pedido  PERDIDO')),
      verdicts(true),
    ];
    await audit();
    workspace.commit = 'e4e4e4e4';

    const second = await audit();

    expect(second).toMatchObject({ kept: 1, created: 0 });
    expect(proposals.items.size).toBe(1);
  });

  it('fails the audit, not the server, when the agent fails, and frees the folder', async () => {
    auditor.replies = [new Error('sin cuota')];

    const run = await audit();

    expect(run).toMatchObject({ status: 'failed', error: 'sin cuota' });
    expect(workspace.released).toHaveLength(1);
  });

  it('fails when the refutation does not answer, keeping nothing', async () => {
    auditor.replies = [findings(finding('Pedido perdido')), 'no sé'];

    const run = await audit();

    expect(run.status).toBe('failed');
    expect(proposals.items.size).toBe(0);
  });

  it('fails when the repository cannot be brought up to date', async () => {
    workspace.error = new Error('sin red');

    const run = await audit();

    expect(run).toMatchObject({ status: 'failed', error: 'sin red' });
    expect(workspace.released).toEqual([]);
  });

  it('only audits a project with a link, one at a time', async () => {
    await expect(service.start('acme/otro')).rejects.toMatchObject({
      kind: 'not-found',
    });
    projects.project!.repoUrl = null;
    await expect(service.start('acme/web')).rejects.toThrow(/no repository/);
    projects.project!.repoUrl = 'https://github.com/acme/web';

    auditor.replies = [findings()];
    const first = await service.start('acme/web');
    await expect(service.start('acme/web')).rejects.toMatchObject({
      kind: 'conflict',
    });
    await service.settled(first.id);
  });

  it('marks as failed the audits a restart left running', async () => {
    const run = AuditRun.create('acme/web');
    await runs.save(run);

    expect(await service.recoverInterrupted()).toBe(1);
    expect(run.status).toBe('failed');
  });
});
