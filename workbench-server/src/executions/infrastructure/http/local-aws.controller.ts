import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { RunnerCommandsService } from '@executions/application/runner-commands.service';
import { AwsCommandDto } from '@executions/dto/runner.dto';

const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

/**
 * El `aws` de la imagen del servidor (`docker/aws-runner.js`) llama aquí. Solo desde el propio contenedor: lo que llega
 * por la app pasa por nginx y viene de otra dirección.
 */
@Controller('local')
export class LocalAwsController {
  constructor(private readonly commands: RunnerCommandsService) {}

  @Post('aws')
  @HttpCode(200)
  aws(@Req() request: Request, @Body() dto: AwsCommandDto) {
    if (!LOOPBACK.includes(request.socket.remoteAddress ?? ''))
      throw new ForbiddenException();
    return this.commands.run(dto.args);
  }
}
