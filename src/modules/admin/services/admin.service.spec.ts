import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from 'src/prisma/services/prisma.service';
import { AdminService } from './admin.service';

// O serviço cria o cliente do Supabase no construtor; valores falsos, nada
// é chamado de verdade.
process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'chave-de-teste';

const mockPrismaService = {
  uSUARIO: {
    findUnique: jest.fn(),
    create: jest.fn(),
  },
};

describe('AdminService', () => {
  let service: AdminService;
  let prisma: PrismaService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: JwtService, useValue: { sign: jest.fn(), decode: jest.fn() } },
      ],
    }).compile();

    service = module.get<AdminService>(AdminService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  it('produto mais vendido responde em JSON mesmo quando o banco devolve bigint', async () => {
    // O Postgres devolve SUM(inteiro) como bigint e o JSON não serializa
    // bigint (a rota respondia 500).
    (mockPrismaService as any).$queryRaw = jest.fn(async () => [
      { nm_produto: 'Colar', qt_total_vendida: BigInt(7), DS_IMAGEM_THUMB: null },
    ]);

    const r = await service.produtoMaisVendido();

    expect(() => JSON.stringify(r)).not.toThrow();
    expect(r[0].qt_total_vendida).toBe(7);
  });

  it('cria admin com sucesso, gravando só o hash da senha', async () => {
    const dto = {
      NM_USUARIO: 'Administrador Teste',
      DS_EMAIL: 'admin@zephira.com',
      DS_SENHA: 'Senha@123',
      NR_TELEFONE: '71999998888',
    };

    const criado = {
      CD_USUARIO: 1,
      NM_USUARIO: dto.NM_USUARIO,
      DS_EMAIL: dto.DS_EMAIL,
      NR_TELEFONE: dto.NR_TELEFONE,
    };
    mockPrismaService.uSUARIO.findUnique.mockResolvedValue(null);
    mockPrismaService.uSUARIO.create.mockResolvedValue(criado);

    const result = await service.create(dto as any);

    expect(result).toEqual(criado);
    expect(prisma.uSUARIO.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          NM_USUARIO: dto.NM_USUARIO,
          DS_EMAIL: dto.DS_EMAIL,
          NR_TELEFONE: dto.NR_TELEFONE,
          TP_PERFIL: 'ADMIN',
          TS_CRIACAO: expect.any(Date),
          TS_ATUALIZACAO: expect.any(Date),
          DS_SENHA_HASH: expect.any(String),
        }),
      }),
    );
    const { data } = mockPrismaService.uSUARIO.create.mock.calls[0][0];
    expect(data.DS_SENHA_HASH).not.toBe(dto.DS_SENHA);
    expect(data).not.toHaveProperty('DS_SENHA');
  });
});
