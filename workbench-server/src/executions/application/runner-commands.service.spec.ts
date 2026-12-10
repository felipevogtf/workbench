import { RunnerCommandsService } from './runner-commands.service';
import { RunnersService } from './runners.service';

const service = (online: boolean) =>
  new RunnerCommandsService({
    anyOnline: () => Promise.resolve(online),
  } as unknown as RunnersService);

describe('RunnerCommandsService', () => {
  it('hands the question to the runner and returns its answer', async () => {
    const commands = service(true);
    const answer = commands.run(['logs', 'describe-log-groups']);

    const command = await commands.claim(1_000);
    expect(command?.args).toEqual(['logs', 'describe-log-groups']);
    commands.complete(command!.id, { code: 0, output: 'ok' });

    await expect(answer).resolves.toEqual({ code: 0, output: 'ok' });
  });

  it('says so when no runner is connected', async () => {
    const result = await service(false).run(['logs']);
    expect(result.code).toBe(1);
    expect(result.output).toContain('no está conectado');
  });

  it('gives up when the runner does not answer, and nobody gets that question later', async () => {
    const commands = service(true);
    const result = await commands.run(['logs'], 10);

    expect(result.output).toContain('a tiempo');
    await expect(commands.claim(0)).resolves.toBeNull();
  });
});
