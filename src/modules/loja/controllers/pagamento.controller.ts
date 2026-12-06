import { Body, Controller, Logger, Post, Query, Res } from '@nestjs/common';
import { erroParaLog } from 'src/common/mascarar-log';
import { Response } from 'express';
import { PagamentoService } from '../services/pagamento.service';

@Controller('pagamentos')
export class PagamentoController {
  private readonly logger = new Logger(PagamentoController.name);

  constructor(private readonly pagamentoService: PagamentoService) {}

  @Post('webhook')
  async webhook(
    @Body() body: any,
    @Query() query: any,
    @Res() res: Response,
  ): Promise<any> {
    const tipo = body?.type ?? query?.type ?? query?.topic;
    const paymentId = body?.data?.id ?? query?.['data.id'] ?? query?.id;

    // Aviso que não é de pagamento (ou sem id): nada a fazer, e reenviar
    // não mudaria isso. 200 pro Mercado Pago parar de mandar.
    if (tipo !== 'payment' || !paymentId) {
      return res.status(200).send();
    }

    try {
      // Aviso inválido, repetido ou já processado volta daqui sem erro.
      await this.pagamentoService.processarWebhook(String(paymentId));
      return res.status(200).send();
    } catch (err) {
      // Banco ou API do Mercado Pago fora: 500 pro Mercado Pago reenviar.
      // Responder 200 aqui perdia o aviso, e o pedido pago ficava PENDENTE
      // até ser cancelado sozinho depois de 24h.
      this.logger.error(`Webhook de pagamento falhou: ${erroParaLog(err)}`);
      return res.status(500).send();
    }
  }
}
