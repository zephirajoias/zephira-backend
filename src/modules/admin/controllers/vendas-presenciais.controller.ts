import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  AtualizarVendaDto,
  CriarVendaDto,
  ImportarVendasDto,
} from '../dto/vendas-presenciais.dto';
import { AdminJwtGuard } from '../guards/admin-jwt.guard';
import { VendasPresenciaisService } from '../services/vendas-presenciais.service';

// Rotas fixas (resumo, catalogo, importar...) antes das com :id.
@Controller('admin/vendas-presenciais')
@UseGuards(AdminJwtGuard)
export class VendasPresenciaisController {
  constructor(private readonly vendas: VendasPresenciaisService) {}

  @Get()
  listar(
    @Query('page') page = '1',
    @Query('limit') limit = '25',
    @Query('q') q?: string,
    @Query('situacao') situacao?: string,
    @Query('origem') origem?: string,
    @Query('de') de?: string,
    @Query('ate') ate?: string,
  ) {
    return this.vendas.listar({
      page: Math.max(Number(page) || 1, 1),
      limit: Math.min(Math.max(Number(limit) || 25, 1), 100),
      q,
      situacao,
      origem,
      de,
      ate,
    });
  }

  @Get('resumo')
  resumo() {
    return this.vendas.resumo();
  }

  @Get('catalogo')
  catalogo(@Query('q') q?: string) {
    return this.vendas.catalogo(q);
  }

  @Post('importar')
  importar(
    @Body() dto: ImportarVendasDto,
    @Query('simular') simular?: string,
  ) {
    return this.vendas.importar(dto, simular === '1');
  }

  @Delete('importacoes/:lote')
  desfazerImportacao(@Param('lote') lote: string) {
    return this.vendas.desfazerImportacao(lote);
  }

  @Post()
  criar(@Body() dto: CriarVendaDto) {
    return this.vendas.criar(dto);
  }

  @Put(':id')
  atualizar(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AtualizarVendaDto,
  ) {
    return this.vendas.atualizar(id, dto);
  }

  @Delete(':id')
  remover(@Param('id', ParseIntPipe) id: number) {
    return this.vendas.remover(id);
  }
}
