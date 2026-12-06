import { Logger, UnauthorizedException } from '@nestjs/common';
import { AdminController } from 'src/modules/admin/controllers/admin.controller';
import { AuthController } from 'src/modules/auth/auth.controller';
import { FiltroErros } from './filtro-erros';
import { erroParaLog, mascararObjeto, mascararTexto } from './mascarar-log';

const SENHA_ATUAL = 'SenhaAtual#123';
const SENHA_NOVA = 'SenhaNova#456';

// Junta tudo que foi escrito em console.*, no Logger do Nest e direto em
// stdout/stderr durante o teste.
function capturarLogs() {
  const linhas: string[] = [];
  const guardar = (...args: unknown[]) => {
    linhas.push(
      args
        .map((a) => {
          if (typeof a === 'string') return a;
          if (a instanceof Error) return `${a.stack}`;
          try {
            return JSON.stringify(a);
          } catch {
            return String(a);
          }
        })
        .join(' '),
    );
  };

  const espioes = [
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      jest.spyOn(console, m).mockImplementation(guardar),
    ),
    ...(['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) =>
      jest.spyOn(Logger.prototype, m).mockImplementation(guardar),
    ),
    jest.spyOn(process.stdout, 'write').mockImplementation((...args: any[]) => {
      guardar(String(args[0]));
      return true;
    }),
    jest.spyOn(process.stderr, 'write').mockImplementation((...args: any[]) => {
      guardar(String(args[0]));
      return true;
    }),
  ];

  return {
    texto: () => linhas.join('\n'),
    soltar: () => espioes.forEach((e) => e.mockRestore()),
  };
}

describe('nenhum log leva senha ou token', () => {
  let logs: ReturnType<typeof capturarLogs>;

  beforeEach(() => {
    logs = capturarLogs();
  });
  afterEach(() => logs.soltar());

  it('troca de senha do admin não registra o corpo da requisição', async () => {
    const adminService = {
      updatePassword: jest.fn(async () => ({ ok: true })),
    };
    const controller = new AdminController(adminService as any);

    await controller.changePassword({
      email: 'admin@zephira.com',
      currentPassword: SENHA_ATUAL,
      newPassword: SENHA_NOVA,
    } as any);

    const saida = logs.texto();
    logs.soltar();
    expect(adminService.updatePassword).toHaveBeenCalled();
    expect(saida).not.toContain(SENHA_ATUAL);
    expect(saida).not.toContain(SENHA_NOVA);
  });

  it('criar admin não registra o usuário criado (hash da senha)', async () => {
    const adminService = {
      create: jest.fn(async () => ({
        CD_USUARIO: 1,
        DS_SENHA_HASH: '$2b$10$hashdasenhadoadmin',
      })),
    };
    const controller = new AdminController(adminService as any);
    const res: any = { status: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.create({ DS_SENHA: SENHA_NOVA } as any, res);

    const saida = logs.texto();
    logs.soltar();
    expect(saida).not.toContain('hashdasenhadoadmin');
    expect(saida).not.toContain(SENHA_NOVA);
  });

  it('login de cliente que falha não registra a tentativa', async () => {
    const authService = {
      login: jest.fn(async () => {
        throw new UnauthorizedException('Credenciais inválidas.');
      }),
    };
    const controller = new AuthController(authService as any);

    await expect(
      controller.login(
        { DS_EMAIL: 'cliente@zephira.com', DS_SENHA: SENHA_ATUAL } as any,
        {} as any,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const saida = logs.texto();
    logs.soltar();
    expect(saida).not.toContain(SENHA_ATUAL);
  });

  it('filtro de erros mascara senha, token e query string no log do 500', () => {
    const filtro = new FiltroErros();
    const res: any = {
      headersSent: false,
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const req = {
      method: 'POST',
      originalUrl: '/admin/auth/google/callback?code=codigo-secreto-do-google',
    };
    const host: any = {
      switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }),
    };

    filtro.catch(
      new Error(
        `Falha: {"DS_SENHA":"${SENHA_ATUAL}","newPassword": "${SENHA_NOVA}"} Authorization: Bearer abc.def.ghi`,
      ),
      host,
    );

    const saida = logs.texto();
    logs.soltar();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(saida).toContain('/admin/auth/google/callback');
    expect(saida).not.toContain('codigo-secreto-do-google');
    expect(saida).not.toContain(SENHA_ATUAL);
    expect(saida).not.toContain(SENHA_NOVA);
    expect(saida).not.toContain('abc.def.ghi');
  });
});

describe('mascarar-log', () => {
  it('mascara campos sensíveis em objeto, inclusive aninhados', () => {
    const mascarado = mascararObjeto({
      email: 'a@b.com',
      currentPassword: SENHA_ATUAL,
      dados: { DS_SENHA: SENHA_NOVA, access_token: 'tok', nome: 'Ana' },
      headers: { Authorization: 'Bearer xyz', cookie: 'zephira-token=1' },
    });

    expect(JSON.stringify(mascarado)).not.toMatch(
      /SenhaAtual|SenhaNova|tok"|xyz|zephira-token=1/,
    );
    expect(mascarado.email).toBe('a@b.com');
    expect(mascarado.dados.nome).toBe('Ana');
  });

  it('mascara texto solto', () => {
    const texto = mascararTexto(
      `senha=${SENHA_ATUAL} password: '${SENHA_NOVA}' token: eyJhbGciOi.eyJzdWIi.assinatura GET /x?token=123`,
    );

    expect(texto).not.toContain(SENHA_ATUAL);
    expect(texto).not.toContain(SENHA_NOVA);
    expect(texto).not.toContain('eyJhbGciOi');
    expect(texto).not.toContain('token=123');
  });

  it('erroParaLog aceita qualquer coisa sem vazar', () => {
    expect(erroParaLog({ DS_SENHA: SENHA_ATUAL })).not.toContain(SENHA_ATUAL);
    expect(erroParaLog(`cookie: sessao-${SENHA_ATUAL}`)).not.toContain(
      SENHA_ATUAL,
    );
    expect(erroParaLog(new Error('normal'))).toContain('normal');
  });
});
