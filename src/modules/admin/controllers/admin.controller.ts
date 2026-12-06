import {
  Logger,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { erroParaLog } from 'src/common/mascarar-log';
import { Response } from 'express';
import { CreateAdminDto, loginAdminDto } from '../dto/create-admin.dto';
import {
  UpdateAdminDto,
  UpdateMeuPerfilDto,
  UpdatePasswordDto,
} from '../dto/update-admin.dto';
import { AdminJwtGuard } from '../guards/admin-jwt.guard';
import { GoogleAdminOAuthGuard } from '../guards/google-admin-oauth.guard';
import { AdminService } from '../services/admin.service';

@Controller('admin')
export class AdminController {
  private readonly logger = new Logger(AdminController.name);

  constructor(private readonly adminService: AdminService) {}

  @UseGuards(AdminJwtGuard)
  @Get('listaAdmin')
  async listaAdmin(@Res() res: Response): Promise<any> {
    try {
      const result = await this.adminService.listaAdmin();
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Post()
  async create(
    @Body() createAdminDto: CreateAdminDto,
    @Res() res: Response,
  ): Promise<any> {
    try {
      await this.adminService.create(createAdminDto);
      return res.status(201).send('Sucesso');
    } catch (error) {
      throw error;
    }
  }

  @Get('auth/google')
  @UseGuards(GoogleAdminOAuthGuard)
  async googleAuth() {
    // Passport redireciona automaticamente para o Google
  }

  @Get('auth/google/callback')
  @UseGuards(GoogleAdminOAuthGuard)
  async googleAuthCallback(@Req() req: any, @Res() res: Response) {
    const tokenData = this.adminService.generateAdminToken(req.user);

    res.cookie('zephira-token', tokenData.access_token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 8 * 60 * 60 * 1000,
    });

    return res.redirect(
      `${process.env.FRONTEND_URL ?? 'https://admin.zephirajoias.com.br/'}dashboard`,
    );
  }

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('login')
  async loginAdmin(
    @Body() dto: loginAdminDto,
    @Res() res: Response,
  ): Promise<any> {
    try {
      const response = await this.adminService.authAdmin(dto);
      return res.status(200).json(response);
    } catch (err) {
      throw err;
    }
  }

  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Post('forgot-password')
  async forgotPassword(
    @Body('email') email: string,
    @Res() res: Response,
  ): Promise<any> {
    try {
      const response = await this.adminService.forgotPassword(email);
      return res.status(200).json(response);
    } catch (err) {
      this.logger.error(`forgot-password falhou: ${erroParaLog(err)}`);
      return res
        .status(500)
        .json({ message: 'Erro ao processar a solicitação.' });
    }
  }

  @UseGuards(AdminJwtGuard) // Protege a rota
  @Put('me/password')
  async changePassword(@Body() updatePasswordDto: UpdatePasswordDto) {
    return this.adminService.updatePassword(updatePasswordDto);
  }

  @UseGuards(AdminJwtGuard)
  @Put('me/profile')
  async updateMeuPerfil(
    @Req() req: any,
    @Body() dto: UpdateMeuPerfilDto,
    @Res() res: Response,
  ): Promise<any> {
    try {
      const result = await this.adminService.updateMeuPerfil(
        req.user.userId,
        dto,
      );
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Get('painel')
  async totalPedidos(@Res() res: Response): Promise<any> {
    try {
      const result = await this.adminService.painelAdmin();
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Get('painel-pedidos')
  async painelPedidos(@Res() res: Response): Promise<any> {
    try {
      const result = await this.adminService.painelPedidos();
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Get('pedidos-recentes')
  async pedidosRecentes(@Res() res: Response): Promise<any> {
    try {
      const result = await this.adminService.pedidosRecentes();
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Get('estoque-baixo')
  async estoqueBaixo(@Res() res: Response): Promise<any> {
    try {
      const result = await this.adminService.estoqueBaixo();
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Get('produto-mais-vendido')
  async produtoMaisVendido(@Res() res: Response): Promise<any> {
    try {
      const result = await this.adminService.produtoMaisVendido();
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Get('pedidos-detalhes')
  async pedidosDetalhes(@Res() res: Response): Promise<any> {
    try {
      const result = await this.adminService.pedidosDetalhes();
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Get('estoque-detalhes')
  async estoqueDetalhes(@Res() res: Response): Promise<any> {
    try {
      const result = await this.adminService.estoqueDetalhes();
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Delete(':id')
  async deleteAdmin(
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<any> {
    try {
      await this.adminService.deleteAdmin(Number(id));
      return res.status(200).send('sucesso');
    } catch (err) {
      throw err;
    }
  }

  @UseGuards(AdminJwtGuard)
  @Put(':id')
  async updateAdmin(
    @Param('id') id: string,
    @Body() updateAdminDto: UpdateAdminDto,
    @Res() res: Response,
  ): Promise<any> {
    try {
      const result = await this.adminService.updateAdmin(
        Number(id),
        updateAdminDto,
      );
      return res.status(200).send(result);
    } catch (err) {
      throw err;
    }
  }
}
