import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { notificationListSchema, notificationReadSchema } from '@tenant-os/contracts';
import { TenantAuthParam, TenantRequired, type TenantAuth } from '../../common/auth-context';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { NotificationsService } from './notifications.service';

@ApiTags('notifications')
@Controller()
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  /** Notifications this user may see (by permission, outlet scope and mute settings), newest first. */
  @Get('notifications')
  @TenantRequired()
  list(@TenantAuthParam() auth: TenantAuth, @ZQuery(notificationListSchema) q: z.infer<typeof notificationListSchema>) {
    return this.notifications.list(auth, q);
  }

  /** Mark some (ids) or all visible notifications as read for this user. */
  @Post('notifications/read')
  @HttpCode(200)
  @TenantRequired()
  @ApiZodBody(notificationReadSchema)
  read(@TenantAuthParam() auth: TenantAuth, @ZBody(notificationReadSchema) b: z.infer<typeof notificationReadSchema>) {
    return this.notifications.read(auth, b.ids);
  }
}
