import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from 'src/prisma/services/prisma.service';
import { AuthService } from './auth.service';

// O serviço cria o cliente do Supabase no construtor; valores falsos, nada
// é chamado de verdade.
process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'chave-de-teste';

describe('AuthService', () => {
  let service: AuthService;
  const prisma = { uSUARIO: { findUnique: jest.fn() } };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: { sign: jest.fn(), decode: jest.fn() } },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('recusa login de e-mail que não existe', async () => {
    prisma.uSUARIO.findUnique.mockResolvedValue(null);

    await expect(
      service.login({ DS_EMAIL: 'x@x.com', DS_SENHA: 'qualquer' } as any),
    ).rejects.toThrow('Credenciais inválidas.');
  });
});
