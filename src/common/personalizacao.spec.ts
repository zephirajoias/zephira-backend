import { BadRequestException } from '@nestjs/common';
import { personalizacaoDoItem } from './personalizacao';

const colar = { NM_PRODUTO: 'Colar', DS_METADADOS: { personalizavel: true } };
const FOTO = '123e4567-e89b-12d3-a456-426614174000.jpg';

describe('personalizacaoDoItem', () => {
  it('produto comum ignora qualquer escolha', () => {
    expect(
      personalizacaoDoItem(
        { NM_PRODUTO: 'Anel', DS_METADADOS: {} },
        { CORRENTE: 'FEMININA_45', ENVIO: 'WHATSAPP' },
      ),
    ).toBeUndefined();
  });

  it('colar personalizável exige a escolha', () => {
    expect(() => personalizacaoDoItem(colar, undefined)).toThrow(
      BadRequestException,
    );
  });

  it('pelo WhatsApp não guarda foto nem frase', () => {
    expect(
      personalizacaoDoItem(colar, {
        CORRENTE: 'MASCULINA_60',
        ENVIO: 'WHATSAPP',
        FRASE: 'x',
      }),
    ).toEqual({
      TIPO: 'FOTO_FRASE',
      CORRENTE: 'Masculina — 60 cm',
      ENVIO: 'WHATSAPP',
    });
  });

  it('pelo site exige foto e frase', () => {
    const escolha = { CORRENTE: 'FEMININA_45', ENVIO: 'SITE' } as const;
    expect(() => personalizacaoDoItem(colar, escolha)).toThrow();
    expect(() =>
      personalizacaoDoItem(colar, { ...escolha, FRASE: 'oi', FOTO: '../a' }),
    ).toThrow();
    expect(
      personalizacaoDoItem(colar, { ...escolha, FRASE: ' oi ', FOTO }),
    ).toMatchObject({ FRASE: 'oi', FOTO });
  });
});

describe('pulseira personalizável', () => {
  const pulseira = {
    NM_PRODUTO: 'Pulseira',
    DS_METADADOS: { personalizavel: true, tipoPersonalizacao: 'PULSEIRA' },
  };

  it('aceita Feminino e Masculino', () => {
    expect(
      personalizacaoDoItem(pulseira, { CORRENTE: 'FEMININO', ENVIO: 'WHATSAPP' }),
    ).toEqual({ TIPO: 'FOTO_FRASE', CORRENTE: 'Feminino', ENVIO: 'WHATSAPP' });
  });

  it('recusa a corrente de colar numa pulseira, e o contrário', () => {
    expect(() =>
      personalizacaoDoItem(pulseira, {
        CORRENTE: 'FEMININA_45',
        ENVIO: 'WHATSAPP',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      personalizacaoDoItem(colar, { CORRENTE: 'MASCULINO', ENVIO: 'WHATSAPP' }),
    ).toThrow(BadRequestException);
  });
});
