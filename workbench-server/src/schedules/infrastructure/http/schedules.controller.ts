import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { SchedulesService } from '@schedules/application/schedules.service';
import { Schedule } from '@schedules/domain/entities/schedule.entity';
import {
  ScheduleDto,
  ScheduleResponseDto,
  SchedulerSettingsDto,
} from '@schedules/dto/schedule.dto';

@Controller('schedules')
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get()
  async list(): Promise<ScheduleResponseDto[]> {
    return (await this.schedules.list()).map((schedule) => toDto(schedule));
  }

  /** El freno general. */
  @Get('settings')
  async settings(): Promise<SchedulerSettingsDto> {
    return { paused: await this.schedules.isPaused() };
  }

  @Put('settings')
  async setSettings(
    @Body() dto: SchedulerSettingsDto,
  ): Promise<SchedulerSettingsDto> {
    await this.schedules.setPaused(dto.paused);
    return { paused: dto.paused };
  }

  @Post()
  async create(@Body() dto: ScheduleDto): Promise<ScheduleResponseDto> {
    return toDto(await this.schedules.create(dto));
  }

  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ScheduleDto,
  ): Promise<ScheduleResponseDto> {
    return toDto(await this.schedules.update(id, dto));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.schedules.remove(id);
  }

  /** «Ejecutar ahora». */
  @Post(':id/run')
  async run(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ScheduleResponseDto> {
    return toDto(await this.schedules.runNow(id));
  }
}

function toDto(schedule: Schedule): ScheduleResponseDto {
  return {
    id: schedule.id,
    target: schedule.target,
    repos: [...schedule.repos],
    days: [...schedule.days],
    time: schedule.time,
    timezone: schedule.timezone,
    firstWeekOnly: schedule.firstWeekOnly,
    active: schedule.active,
    lastRunAt: schedule.lastRunAt,
    nextRunAt: schedule.nextRunAt,
    lastResult: schedule.lastResult,
    createdAt: schedule.createdAt,
  };
}
