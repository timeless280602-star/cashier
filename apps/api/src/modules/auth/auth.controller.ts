import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  preferencesUpdateSchema,
  loginSchema,
  memberPinSchema,
  mfaCodeSchema,
  mfaDisableSchema,
  registerSchema,
  switchTenantSchema,
  type LoginInput,
  type RegisterInput,
} from '@tenant-os/contracts';
import { AllowMfaPending, Auth, type AuthContext, type AuthedRequest, clientIp, Public } from '../../common/auth-context';
import { ApiZodBody, ZBody } from '../../common/zod';
import { AuthService } from './auth.service';

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: registerSchema.shape.password,
});

const meta = (req: Request) => ({ ip: clientIp(req), userAgent: req.headers['user-agent'] });

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  @ApiZodBody(registerSchema)
  register(@ZBody(registerSchema) body: RegisterInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.auth.register(body, res, meta(req));
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiZodBody(loginSchema)
  login(@ZBody(loginSchema) body: LoginInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.auth.login(body, res, meta(req));
  }

  @AllowMfaPending()
  @Post('mfa/verify')
  @HttpCode(200)
  @ApiZodBody(mfaCodeSchema)
  verifyMfa(@Auth() auth: AuthContext, @ZBody(mfaCodeSchema) body: { code: string }) {
    return this.auth.verifyMfa(auth, body.code);
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.auth, res);
    return { ok: true };
  }

  /** Personal appearance (accent colour, font size, light/dark) and onboarding tours. */
  @Patch('me/preferences')
  @ApiZodBody(preferencesUpdateSchema)
  preferences(@Auth() auth: AuthContext, @ZBody(preferencesUpdateSchema) b: z.infer<typeof preferencesUpdateSchema>) {
    return this.auth.updatePreferences(auth, b);
  }

  @AllowMfaPending()
  @Get('me')
  me(@Auth() auth: AuthContext) {
    if (auth.mfaPending) return { user: { email: auth.user.email, name: auth.user.name }, mfaPending: true };
    return this.auth.me(auth);
  }

  @Post('switch-tenant')
  @HttpCode(200)
  @ApiZodBody(switchTenantSchema)
  switchTenant(@Auth() auth: AuthContext, @ZBody(switchTenantSchema) body: { tenantId: string }) {
    return this.auth.switchTenant(auth, body.tenantId);
  }

  @Get('sessions')
  sessions(@Auth() auth: AuthContext) {
    return this.auth.listSessions(auth);
  }

  @Delete('sessions/:id')
  revoke(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.auth.revokeSession(auth, id);
  }

  @Post('password')
  @HttpCode(200)
  @ApiZodBody(changePasswordSchema)
  changePassword(@Auth() auth: AuthContext, @ZBody(changePasswordSchema) b: z.infer<typeof changePasswordSchema>) {
    return this.auth.changePassword(auth, b.currentPassword, b.newPassword);
  }

  @Post('pin')
  @HttpCode(200)
  @ApiZodBody(memberPinSchema)
  setPin(@Auth() auth: AuthContext, @ZBody(memberPinSchema) b: { pin: string }) {
    return this.auth.setOwnPin(auth, b.pin);
  }

  @Post('mfa/setup')
  @HttpCode(200)
  setupMfa(@Auth() auth: AuthContext) {
    return this.auth.setupMfa(auth);
  }

  @Post('mfa/enable')
  @HttpCode(200)
  @ApiZodBody(mfaCodeSchema)
  enableMfa(@Auth() auth: AuthContext, @ZBody(mfaCodeSchema) b: { code: string }) {
    return this.auth.enableMfa(auth, b.code);
  }

  @Post('mfa/disable')
  @HttpCode(200)
  @ApiZodBody(mfaDisableSchema)
  disableMfa(@Auth() auth: AuthContext, @ZBody(mfaDisableSchema) b: { code: string; password: string }) {
    return this.auth.disableMfa(auth, b.code, b.password);
  }
}
