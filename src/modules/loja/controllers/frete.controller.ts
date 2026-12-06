import { Controller, Get, Logger, Query, Res } from '@nestjs/common';
import { erroParaLog } from 'src/common/mascarar-log';
import { Response } from 'express';
import { SuperFreteService } from '../services/superfrete.service';

@Controller('frete')
export class FreteController {
  private readonly logger = new Logger(FreteController.name);

  constructor(private readonly superFreteService: SuperFreteService) {}

  @Get('calcular')
  async calcular(
    @Res() res: Response,
    @Query('cep') cep: string,
    @Query('subtotal') subtotal?: string,
  ): Promise<any> {
    try {
      if (!cep || cep.replace(/\D/g, '').length !== 8) {
        return res.status(400).send({ message: 'CEP inválido.' });
      }

      const subtotalNumero =
        subtotal !== undefined ? Number(subtotal) : undefined;
      const opcoes = await this.superFreteService.calcularFrete(
        cep,
        Number.isFinite(subtotalNumero) ? subtotalNumero : undefined,
      );
      return res.status(200).send(opcoes);
    } catch (err) {
      this.logger.error(`Erro ao calcular o frete: ${erroParaLog(err)}`);
      return res.status(409).send({ message: 'Erro ao calcular o frete.' });
    }
  }
}
