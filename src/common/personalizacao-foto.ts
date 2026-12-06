import {
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { CHAVE_DE_FOTO } from './personalizacao';

// Bucket PRIVADO: são fotos pessoais das clientes. Só o admin vê, por link
// temporário.
const BUCKET = 'personalizacoes';
const VALIDADE_DO_LINK_S = 60 * 60;

// Carregado só na hora do uso, pra quem importa este arquivo (e os testes)
// não exigir as variáveis do Supabase.
function storage() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { supabaseAdmin } =
    require('./supabase/supabase.provider') as typeof import('./supabase/supabase.provider.js');
  return supabaseAdmin.storage;
}

export async function guardarFotoDaCliente(
  arquivo: Express.Multer.File,
): Promise<string> {
  let imagem: Buffer;
  try {
    let entrada = arquivo.buffer;
    const nome = arquivo.originalname?.toLowerCase() ?? '';
    if (/hei[cf]/.test(arquivo.mimetype ?? '') || /\.hei[cf]$/.test(nome)) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const heicConvert = require('heic-convert');
      entrada = await heicConvert({ buffer: entrada, format: 'JPEG' });
    }
    // Reprocessar garante que é imagem mesmo e tira o EXIF (localização).
    imagem = await sharp(entrada)
      .rotate()
      .resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer();
  } catch {
    throw new BadRequestException('Não consegui ler essa foto. Tente outra.');
  }

  const chave = `${randomUUID()}.jpg`;
  const s = storage();
  const enviar = () =>
    s.from(BUCKET).upload(chave, imagem, { contentType: 'image/jpeg' });
  let { error } = await enviar();
  if (error && /bucket not found/i.test(error.message)) {
    await s.createBucket(BUCKET, { public: false });
    ({ error } = await enviar());
  }
  if (error) {
    throw new InternalServerErrorException('Falha ao enviar a foto.');
  }
  return chave;
}

/** Link temporário da foto, ou null se não existir. */
export async function linkDaFoto(chave: string): Promise<string | null> {
  if (!CHAVE_DE_FOTO.test(chave)) return null;
  const s = storage();
  const { data } = await s
    .from(BUCKET)
    .createSignedUrl(chave, VALIDADE_DO_LINK_S);
  return data?.signedUrl ?? null;
}
