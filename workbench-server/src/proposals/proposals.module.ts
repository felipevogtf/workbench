import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiAgentsModule } from '@ai-agents/ai-agents.module';
import { RepoMirrorModule } from '@core/git/repo-mirror.module';
import { ProjectsModule } from '@projects/projects.module';
import { TasksModule } from '@tasks/tasks.module';
import { ProposalRunsService } from './application/proposal-runs.service';
import { ProposalsService } from './application/proposals.service';
import { AUDIT_RUN_REPOSITORY_PORT } from './domain/ports/audit-run-repository.port';
import { AUDIT_WORKSPACE_PORT } from './domain/ports/audit-workspace.port';
import { AUDITOR_AGENT_PORT } from './domain/ports/auditor-agent.port';
import {
  PROJECTS_GATEWAY_PORT,
  TASKS_GATEWAY_PORT,
} from './domain/ports/gateways.port';
import { PROPOSAL_REPOSITORY_PORT } from './domain/ports/proposal-repository.port';
import { AuditWorkspaceAdapter } from './infrastructure/adapters/audit-workspace.adapter';
import { AuditorAgentAdapter } from './infrastructure/adapters/auditor-agent.adapter';
import { ProjectsGatewayAdapter } from './infrastructure/adapters/projects-gateway.adapter';
import { TasksGatewayAdapter } from './infrastructure/adapters/tasks-gateway.adapter';
import { ProposalsController } from './infrastructure/http/proposals.controller';
import { AuditRunOrmEntity } from './infrastructure/persistence/audit-run.orm-entity';
import { ProposalOrmEntity } from './infrastructure/persistence/proposal.orm-entity';
import { TypeOrmAuditRunRepository } from './infrastructure/repositories/typeorm-audit-run.repository';
import { TypeOrmProposalRepository } from './infrastructure/repositories/typeorm-proposal.repository';
import { ProposalRunsRecovery } from './infrastructure/scheduling/proposal-runs-recovery';

/** Los tickets que proponen los agentes (por ahora, el auditor) y las auditorías que los encuentran. */
@Module({
  imports: [
    TypeOrmModule.forFeature([ProposalOrmEntity, AuditRunOrmEntity]),
    AiAgentsModule,
    ProjectsModule,
    TasksModule,
    RepoMirrorModule,
  ],
  controllers: [ProposalsController],
  providers: [
    ProposalsService,
    ProposalRunsService,
    ProposalRunsRecovery,
    { provide: PROPOSAL_REPOSITORY_PORT, useClass: TypeOrmProposalRepository },
    { provide: AUDIT_RUN_REPOSITORY_PORT, useClass: TypeOrmAuditRunRepository },
    { provide: AUDIT_WORKSPACE_PORT, useClass: AuditWorkspaceAdapter },
    { provide: AUDITOR_AGENT_PORT, useClass: AuditorAgentAdapter },
    { provide: PROJECTS_GATEWAY_PORT, useClass: ProjectsGatewayAdapter },
    { provide: TASKS_GATEWAY_PORT, useClass: TasksGatewayAdapter },
  ],
  // El programador lanza las corridas con horario.
  exports: [ProposalRunsService],
})
export class ProposalsModule {}
