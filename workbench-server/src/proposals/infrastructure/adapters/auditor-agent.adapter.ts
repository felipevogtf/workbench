import { Injectable } from '@nestjs/common';
import { AgentsService } from '@ai-agents/application/agents.service';
import {
  AuditorAgentPort,
  AuditorReply,
} from '@proposals/domain/ports/auditor-agent.port';

/** Una auditoría lee una parte entera del repositorio: tiene más tiempo que una pregunta. */
const AUDIT_TIMEOUT_MS = 30 * 60 * 1000;

/** Único punto de las propuestas que conoce el módulo ai-agents. */
@Injectable()
export class AuditorAgentAdapter implements AuditorAgentPort {
  constructor(private readonly agents: AgentsService) {}

  async run(data: { prompt: string; workdir: string }): Promise<AuditorReply> {
    const result = await this.agents.run({
      module: 'auditor',
      prompt: data.prompt,
      workdir: data.workdir,
      timeoutMs: AUDIT_TIMEOUT_MS,
    });
    const agent = await this.agents.findById(result.agentId).catch(() => null);
    return {
      output: result.output,
      agentName: agent?.displayName || result.agentName,
    };
  }
}
