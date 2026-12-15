export interface AuditorReply {
  output: string;
  /** Cómo se llama el agente que respondió (Auditor). */
  agentName: string;
}

/** El agente auditor: corre en el servidor y solo lee. */
export interface AuditorAgentPort {
  run(data: { prompt: string; workdir: string }): Promise<AuditorReply>;
}

export const AUDITOR_AGENT_PORT = Symbol('AUDITOR_AGENT_PORT');
