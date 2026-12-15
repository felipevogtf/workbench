import { ProposalSource } from '../entities/proposal.props';

export interface AuditorReply {
  output: string;
  /** Cómo se llama el agente que respondió (Auditor, Ideas). */
  agentName: string;
  /** Lo que costó la llamada, a precio de lista. */
  costUsd: number;
}

/** Los agentes que proponen tickets (el auditor y el de ideas): corren en el servidor y solo leen. */
export interface AuditorAgentPort {
  run(data: {
    agent: ProposalSource;
    prompt: string;
    workdir: string;
  }): Promise<AuditorReply>;
}

export const AUDITOR_AGENT_PORT = Symbol('AUDITOR_AGENT_PORT');
