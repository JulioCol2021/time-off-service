import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { InvalidRequestError } from '../common/domain-errors';
import { CreateTimeOffRequestDto } from './dto/create-time-off-request.dto';
import { DecisionDto } from './dto/decision.dto';
import { TimeOffService } from './time-off.service';
import { TimeOffStatus } from './time-off-request.entity';
import {
  TimeOffRequestView,
  toTimeOffRequestView,
} from './time-off-request.view';

@Controller('time-off-requests')
export class TimeOffController {
  constructor(private readonly service: TimeOffService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() dto: CreateTimeOffRequestDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<TimeOffRequestView> {
    const request = await this.service.create(dto, idempotencyKey || undefined);
    return toTimeOffRequestView(request);
  }

  @Get(':id')
  async getOne(@Param('id') id: string): Promise<TimeOffRequestView> {
    return toTimeOffRequestView(await this.service.findOne(id));
  }

  @Get()
  async list(
    @Query('employeeId') employeeId?: string,
    @Query('locationId') locationId?: string,
    @Query('status') status?: string,
  ): Promise<TimeOffRequestView[]> {
    const parsedStatus = this.parseStatus(status);
    const requests = await this.service.list({
      employeeId,
      locationId,
      status: parsedStatus,
    });
    return requests.map(toTimeOffRequestView);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  async approve(
    @Param('id') id: string,
    @Body() body: DecisionDto,
  ): Promise<TimeOffRequestView> {
    return toTimeOffRequestView(await this.service.approve(id, body?.note));
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  async reject(
    @Param('id') id: string,
    @Body() body: DecisionDto,
  ): Promise<TimeOffRequestView> {
    return toTimeOffRequestView(await this.service.reject(id, body?.note));
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  async cancel(
    @Param('id') id: string,
    @Body() body: DecisionDto,
  ): Promise<TimeOffRequestView> {
    return toTimeOffRequestView(await this.service.cancel(id, body?.note));
  }

  private parseStatus(status?: string): TimeOffStatus | undefined {
    if (!status) return undefined;
    const upper = status.toUpperCase();
    if (!(upper in TimeOffStatus)) {
      throw new InvalidRequestError(`Unknown status filter: ${status}`, {
        allowed: Object.values(TimeOffStatus),
      });
    }
    return TimeOffStatus[upper as keyof typeof TimeOffStatus];
  }
}
