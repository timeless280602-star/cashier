import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  invitationAcceptSchema,
  invitationCreateSchema,
  listQuerySchema,
  memberPinSchema,
  memberUpdateSchema,
  roleCreateSchema,
  roleUpdateSchema,
} from '@tenant-os/contracts';
import { type AuthedRequest, clientIp, Public, RequirePermissions, type TenantAuth, TenantAuthParam } from '../../common/auth-context';
import { forbidden } from '../../common/errors';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { MembersService } from './members.service';

@ApiTags('members')
@Controller()
export class MembersController {
  constructor(private readonly svc: MembersService) {}

  @Get('members')
  @RequirePermissions('member.read')
  list(@TenantAuthParam() auth: TenantAuth, @ZQuery(listQuerySchema) q: z.infer<typeof listQuerySchema>) {
    return this.svc.list(auth, q);
  }

  @Patch('members/:id')
  @RequirePermissions('member.manage')
  @ApiZodBody(memberUpdateSchema)
  update(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(memberUpdateSchema) b: z.infer<typeof memberUpdateSchema>, @Req() req: Request) {
    return this.svc.update(auth, id, b, clientIp(req));
  }

  @Put('members/:id/pin')
  @RequirePermissions('member.manage')
  @ApiZodBody(memberPinSchema)
  setPin(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(memberPinSchema) b: { pin: string }, @Req() req: Request) {
    return this.svc.setPin(auth, id, b.pin, clientIp(req));
  }

  @Get('roles')
  @RequirePermissions('member.read')
  roles(@TenantAuthParam() auth: TenantAuth) {
    return this.svc.roles(auth);
  }

  @Post('roles')
  @RequirePermissions('role.manage')
  @ApiZodBody(roleCreateSchema)
  createRole(@TenantAuthParam() auth: TenantAuth, @ZBody(roleCreateSchema) b: z.infer<typeof roleCreateSchema>, @Req() req: Request) {
    return this.svc.createRole(auth, b, clientIp(req));
  }

  @Patch('roles/:id')
  @RequirePermissions('role.manage')
  @ApiZodBody(roleUpdateSchema)
  updateRole(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(roleUpdateSchema) b: z.infer<typeof roleUpdateSchema>, @Req() req: Request) {
    return this.svc.updateRole(auth, id, b, clientIp(req));
  }

  @Delete('roles/:id')
  @RequirePermissions('role.manage')
  deleteRole(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.svc.deleteRole(auth, id, clientIp(req));
  }

  @Get('invitations')
  @RequirePermissions('member.manage')
  invitations(@TenantAuthParam() auth: TenantAuth) {
    return this.svc.invitations(auth);
  }

  @Post('invitations')
  @RequirePermissions('member.manage')
  @ApiZodBody(invitationCreateSchema)
  invite(@TenantAuthParam() auth: TenantAuth, @ZBody(invitationCreateSchema) b: z.infer<typeof invitationCreateSchema>, @Req() req: Request) {
    return this.svc.createInvitation(auth, b, clientIp(req));
  }

  @Post('invitations/:id/revoke')
  @HttpCode(200)
  @RequirePermissions('member.manage')
  revoke(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.svc.revokeInvitation(auth, id, clientIp(req));
  }

  @Public()
  @Get('invitations/token/:token')
  preview(@Param('token') token: string) {
    return this.svc.previewInvitation(token);
  }

  @Public()
  @Post('invitations/token/:token/accept')
  @HttpCode(200)
  @ApiZodBody(invitationAcceptSchema)
  accept(@Param('token') token: string, @ZBody(invitationAcceptSchema) b: z.infer<typeof invitationAcceptSchema>, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    if (req.auth?.device) throw forbidden('Tidak bisa menerima undangan dari perangkat POS');
    return this.svc.acceptInvitation(token, b, req.auth, res, { ip: clientIp(req), userAgent: req.headers['user-agent'] });
  }
}
