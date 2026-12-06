import {
  BadRequestException,
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { guardarFotoDaCliente } from 'src/common/personalizacao-foto';

@Controller('loja/personalizacao')
export class PersonalizacaoController {
  // Sem login: a cliente envia a foto na página do produto, antes de entrar
  // na conta. Por isso o limite apertado e o reprocessamento da imagem.
  @Post('foto')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(
    FileInterceptor('foto', { limits: { fileSize: 15 * 1024 * 1024 } }),
  )
  async enviarFoto(@UploadedFile() foto?: Express.Multer.File) {
    if (!foto) throw new BadRequestException('Escolha uma foto.');
    return { chave: await guardarFotoDaCliente(foto) };
  }
}
