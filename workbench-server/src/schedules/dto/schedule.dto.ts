import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { SCHEDULE_TARGETS } from '@schedules/domain/entities/schedule.entity';

export class ScheduleDto {
  @IsIn(SCHEDULE_TARGETS)
  target!: (typeof SCHEDULE_TARGETS)[number];

  /** `organización/repo` de los proyectos. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(/^[\w.-]+\/[\w.-]+$/, { each: true })
  repos!: string[];

  /** 0 = domingo … 6 = sábado. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  days!: number[];

  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/)
  time!: string;

  @IsString()
  @MaxLength(64)
  timezone!: string;

  @IsBoolean()
  firstWeekOnly!: boolean;

  @IsBoolean()
  active!: boolean;
}

export class SchedulerSettingsDto {
  @IsBoolean()
  paused!: boolean;
}

export interface ScheduleResponseDto {
  id: string;
  target: string;
  repos: string[];
  days: number[];
  time: string;
  timezone: string;
  firstWeekOnly: boolean;
  active: boolean;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  lastResult: string | null;
  createdAt: Date;
}
