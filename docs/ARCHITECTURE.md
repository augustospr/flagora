# Arquitetura Técnica

## 1. Visão geral

Modular monolith em TypeScript, em um monorepo **npm workspaces**.

```mermaid
flowchart LR
  subgraph Clients
    WEB[Painel React/Vite]
    SRV[Apps do cliente<br/>Server SDK]
    BRW[Apps do cliente<br/>Browser SDK]
  end
  subgraph API[apps/api - Express]
    MW[Middlewares<br/>requestId, auth, tenant, rate limit, validate]
    CTRL[Controllers]
    UC[Use Cases]
    SVC[Domain Services<br/>evaluation engine, audit]
    REPO[Repositories]
  end
  PG[(PostgreSQL)]
  WEB -- "/api/v1 (cookie)" --> MW
  SRV -- "/sdk/v1 (server key)" --> MW
  BRW -- "/sdk/v1 (client id)" --> MW
  MW --> CTRL --> UC --> SVC
  UC --> REPO --> PG
```

## 2. Estrutura do repositório

```
flagora/
├── apps/
│   ├── web/                       # @flagora/web
│   │   ├── src/
│   │   │   ├── app/               # providers (QueryClient, Router), layout raiz, rotas
│   │   │   ├── components/        # UI genérica reutilizável (Button, Modal, Table...)
│   │   │   ├── features/          # módulos por domínio (auth, flags, projects, experiments, ...)
│   │   │   │   └── flags/
│   │   │   │       ├── api/       # funções de fetch + query keys + hooks TanStack Query
│   │   │   │       ├── components/
│   │   │   │       ├── pages/
│   │   │   │       └── types.ts   # tipos locais de UI
│   │   │   ├── hooks/             # hooks genéricos
│   │   │   ├── lib/               # http client, utils, formatters
│   │   │   ├── pages/             # páginas de rota que compõem features
│   │   │   └── styles/
│   │   ├── tests/                 # setup do RTL / testes de componentes (ou colocalizados *.test.tsx)
│   │   └── e2e/                   # Playwright
│   └── api/                       # @flagora/api
│       ├── src/
│       │   ├── config/            # env.ts (Zod), constantes
│       │   ├── middleware/        # requestId, authenticate, tenant, authorize, validate, rateLimit, errorHandler
│       │   ├── infra/
│       │   │   ├── db/            # conexão, transação, tipos do schema
│       │   │   └── cache/         # cache em memória (e adapter Redis futuro)
│       │   ├── shared/            # AppError, result helpers, clock, id generator, logger
│       │   ├── modules/
│       │   │   └── <módulo>/
│       │   │       ├── controllers/   # HTTP <-> use case (sem regra de negócio)
│       │   │       ├── use-cases/     # 1 arquivo por caso de uso
│       │   │       ├── repositories/  # interface + implementação Kysely
│       │   │       ├── services/      # lógica de domínio reutilizável
│       │   │       └── routes.ts
│       │   ├── app.ts             # composição do Express (sem listen)
│       │   ├── container.ts       # composition root (DI manual)
│       │   └── server.ts          # listen + graceful shutdown
│       ├── migrations/
│       └── tests/{unit,integration}
├── packages/
│   ├── shared/                    # @flagora/shared
│   │   └── src/{schemas,types,evaluation,...}
│   ├── sdk/                       # @flagora/sdk (criado na Fase 6)
│   ├── eslint-config/             # @flagora/eslint-config
│   └── typescript-config/         # @flagora/typescript-config
├── docs/
├── package.json  (workspaces)
└── README.md
```

> **Nota:** `packages/sdk` não consta na estrutura inicial aprovada; será criado na Fase 6 (proposta).

### Módulos da API e responsabilidades

| Módulo | Responsabilidade |
|---|---|
| `auth` | registro, login, sessões, senha, `me` |
| `organizations` | orgs, membros, convites, papéis |
| `projects` | projetos |
| `environments` | ambientes por projeto |
| `flags` | definição de flags, variantes, config por ambiente, versões |
| `targeting` | regras, targets individuais, rollouts (parte da config da flag; compartilha transação com `flags`) |
| `evaluation` | endpoints do SDK, *compiler* de ruleset, cache, ingestão de eventos |
| `sdk-keys` | emissão, hash, rotação, revogação de chaves |
| `experiments` | ciclo de vida, atribuição, resultados |
| `audit-logs` | escrita (serviço) e leitura |
| `dashboard` | consultas agregadas de leitura (read models) |

**Regra de dependência entre módulos:** um módulo só chama **use cases/serviços públicos** (`index.ts`) de outro, nunca seus repositórios. Verificação por regra ESLint (`no-restricted-imports`) em `modules/*/repositories/**`.

## 3. Camadas do backend

```mermaid
flowchart TD
  R[Route + Middleware<br/>auth, tenant, authorize, validate Zod] --> C[Controller<br/>traduz HTTP -> input; output -> HTTP]
  C --> U[Use Case<br/>orquestra, transação, autorização de domínio, auditoria]
  U --> S[Domain Services<br/>evaluation engine, rollout math, rule validation]
  U --> RP[Repository interfaces]
  RP --> I[Implementações Kysely]
```

| Camada | Pode | Não pode |
|---|---|---|
| **Route/Middleware** | autenticar, resolver tenant, checar permissão, validar entrada com Zod | regra de negócio |
| **Controller** | chamar 1 use case, mapear resposta/status | acessar banco, conter `if` de negócio |
| **Use Case** | classe/função com `execute(input, ctx)`; coordenar repositórios, serviços e auditoria; abrir transação via `UnitOfWork` | conhecer `req/res` |
| **Domain Service** | lógica pura (motor de avaliação, validação de regras) | I/O |
| **Repository** | queries; **sempre** recebe `organizationId` | regra de negócio; chamar outros repositórios |

**DI:** injeção por construtor, composta manualmente em `container.ts`. Sem framework de DI (evita abstração desnecessária).

**Transações:** `UnitOfWork.run(async (tx) => …)` entrega repositórios ligados à transação. Mutações de flag + versão + auditoria ocorrem **na mesma transação** (auditoria nunca fica órfã nem faltante).

### Exemplo de fluxo (atualizar regras de uma flag)

```mermaid
sequenceDiagram
  participant UI as Painel
  participant MW as Middlewares
  participant UC as UpdateFlagEnvConfig
  participant DB as PostgreSQL
  UI->>MW: PUT /orgs/:o/projects/:p/flags/:k/environments/:e (If-Match: 7)
  MW->>MW: sessão -> user; membership -> role; authorize(flag:update); Zod
  MW->>UC: execute(input, ctx)
  UC->>DB: BEGIN; SELECT ... FOR UPDATE
  UC->>UC: version == 7? senão 412; validar regras (domínio)
  UC->>DB: UPDATE config (version=8); INSERT config_versions; INSERT audit_logs
  UC->>DB: COMMIT
  UC-->>UI: 200 {config, version: 8}
  UC->>UC: após commit: invalidar cache do ambiente
```

## 4. Comunicação front ↔ back e contrato

- REST JSON sobre HTTPS. O painel usa `fetch` encapsulado em `lib/http.ts` (credentials `include`, tratamento padronizado de erro, parse com Zod da resposta quando em dev/teste).
- **Fonte única do contrato:** `@flagora/shared/schemas/*`. Cada endpoint define `RequestSchema` (body/query/params) e `ResponseSchema`. API usa `validate(schema)`; front deriva tipos (`z.infer`) e reaproveita schemas nos formulários.
- Convenção de nomes: `CreateFlagBodySchema`, `CreateFlagBody` (tipo), `FlagDtoSchema`, `FlagDto`.
- Nunca expor tipos do banco ao front: repositórios retornam *entities* de domínio; controllers mapeiam para DTOs.
- Datas: ISO-8601 UTC (`z.string().datetime()`), IDs: UUID v7 (ordenável; gerados na aplicação) ou UUID v4 (`gen_random_uuid()`); recomendado **UUIDv7** para melhor localidade de índice.

## 5. Frontend

### Organização
- **Feature modules**: cada feature contém `api/` (queries/mutations), `components/`, `pages/`. Componentes genéricos em `components/`.
- **Server state** = TanStack Query exclusivamente. **UI state** (modais, filtros, tabs) = `useState`/`useReducer` locais ou Context pontual. Sem store global de dados do servidor.
- **Query keys** centralizadas por feature (`flagKeys.list(projectId, filters)`), evitando strings espalhadas.
- **Invalidação:** mutações invalidam as chaves do recurso afetado (`flagKeys.detail`, `flagKeys.lists()`).
- **Optimistic updates** apenas onde seguro e barato de reverter: toggle de flag on/off, arquivar. Ao falhar (inclui 412), rollback via `onError` + `invalidate`. Nunca em criações com ID gerado no servidor nem em edição de regras.
- **Estados de UI:** todo componente de dados trata `isPending` (skeleton), `isError` (mensagem + retry), vazio (call-to-action) e sucesso (toast).
- **Rotas:** `/login`, `/orgs/:orgSlug/...` (organização ativa na URL → evita mistura de tenants no cache; `orgId` faz parte das query keys).
- **Guards:** componente `RequirePermission` apenas para UX (esconder/desabilitar); a segurança real é no backend.

### Tailwind
Design tokens no `tailwind.config` (cores semânticas, espaçamento), componentes base próprios. Sem biblioteca de UI externa no MVP.

## 6. Tratamento consistente de erros

Hierarquia no backend (`shared/errors.ts`):

| Classe | HTTP | `code` |
|---|---|---|
| `ValidationError` | 400 | `VALIDATION_ERROR` |
| `AuthenticationError` | 401 | `UNAUTHENTICATED` |
| `ForbiddenError` | 403 | `FORBIDDEN` |
| `NotFoundError` | 404 | `NOT_FOUND` |
| `ConflictError` | 409 | `CONFLICT` / `KEY_ALREADY_EXISTS` |
| `PreconditionFailedError` | 412 | `VERSION_MISMATCH` |
| `PreconditionRequiredError` | 428 | `IF_MATCH_REQUIRED` |
| `RateLimitError` | 429 | `RATE_LIMITED` |
| `AppError` genérico / inesperado | 500 | `INTERNAL_ERROR` |

- Use cases **lançam** erros de domínio tipados; **um único** `errorHandler` converte em resposta `{ error: { code, message, details?, requestId } }`.
- Erros 5xx não vazam stack/mensagens internas; são logados com `requestId`.
- **404 em vez de 403** quando o recurso existe em outro tenant (não revelar existência).
- Zod: `details` contém `{ path, message }[]`.
- Front: `HttpError` tipado; `QueryClient` com `retry` desabilitado para 4xx; interceptação global de 401 → redirect para login.

## 7. Autenticação e autorização

### Dois planos de autenticação
| Plano | Rota | Credencial | Identidade resultante |
|---|---|---|---|
| Painel | `/api/v1/**` | cookie de sessão | `User` + `Membership` |
| SDK | `/sdk/v1/**` | `Authorization: Bearer <server key>` ou `X-Client-Id` | `SdkPrincipal { organizationId, projectId, environmentId, kind }` |

Dois conjuntos de middleware totalmente separados; credenciais de um plano **nunca** valem no outro.

### RBAC
Papéis por organização: **owner > admin > editor > viewer**. Permissões são strings `recurso:ação`; um mapa estático papel → permissões (em `shared`, usado pelo backend para impor e pelo front para UX).

| Permissão | viewer | editor | admin | owner |
|---|:-:|:-:|:-:|:-:|
| `flag:read`, `experiment:read`, `audit:read`, `dashboard:read` | ✔ | ✔ | ✔ | ✔ |
| `flag:create/update/archive` (dev/staging) | | ✔ | ✔ | ✔ |
| `flag:update` em ambiente **crítico** (prod) | | opcional* | ✔ | ✔ |
| `experiment:write` | | ✔ | ✔ | ✔ |
| `project:write`, `environment:write` | | | ✔ | ✔ |
| `sdk-key:manage` | | | ✔ | ✔ |
| `member:invite/update/remove` | | | ✔ (não altera owners) | ✔ |
| `org:update`, `org:delete`, transferir ownership | | | | ✔ |

\* MVP: editor pode alterar produção; flag `environments.is_critical` (P1) restringe a Admin.

**Enforcement em 3 pontos:**
1. `authorize('flag:update')` na rota (rejeita rápido, 403);
2. Use case revalida regras de domínio (ex.: admin não pode rebaixar owner; último owner não pode sair);
3. Repositório filtra sempre por `organization_id` (isolamento).

**Fluxo de middleware (painel):**
`requestId → logger → helmet/cors → rateLimit → authenticate(session) → resolveTenant(:orgId, membership) → authorize(perm) → validate(zod) → controller`.

## 8. Gestão de dependências

- Cada workspace declara suas próprias dependências; raiz mantém apenas ferramentas transversais (TypeScript, ESLint, Prettier, Vitest, Playwright).
- Pacotes internos referenciados como `"@flagora/shared": "*"` (npm resolve por workspace).
- `packages/shared` não depende de Node nem DOM (roda em ambos).
- `engines` fixa Node ≥ 22; `.nvmrc` incluso; `npm ci` no CI e Docker.
- Atualizações: Dependabot/Renovate (🔶 serviço) semanal, agrupadas.

## 9. Configuração e ambiente

`apps/api/src/config/env.ts` valida `process.env` com Zod na inicialização (falha rápida). Exemplos: `NODE_ENV`, `PORT`, `DATABASE_URL`, `SESSION_SECRET`, `COOKIE_DOMAIN`, `CORS_ALLOWED_ORIGINS`, `LOG_LEVEL`, `REDIS_URL?`. Front: `VITE_API_URL` validado por Zod em `lib/env.ts`. `.env.example` versionado; `.env` ignorado.

## 10. Convenções de código

- TS `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `verbatimModuleSyntax`.
- ESLint (`@typescript-eslint` strict-type-checked): `no-explicit-any`, `no-unsafe-*`, `no-non-null-assertion`, `consistent-type-assertions` (proíbe `as` desnecessário), `no-floating-promises`, `import/order`.
- Arquivos `kebab-case.ts`; tipos/classes `PascalCase`; funções/variáveis `camelCase`; constantes `UPPER_SNAKE`; colunas SQL `snake_case` com mapeamento no repositório.
- Funções pequenas e focadas; um use case por arquivo; sem utilitários "genéricos" prematuros.
- Commits convencionais; PRs pequenos por fase do roadmap.

## 11. Docker / ambiente local

**Bancos por contexto (ver TD-15):** testes e CI → Postgres do docker-compose; desenvolvimento compartilhado → projeto Supabase de dev (opcional, via `DATABASE_URL`); produção → a definir. O código não depende de nada específico do Supabase.

`docker-compose.yml` (Fase 1): `postgres:16` com volume e healthcheck. API e web rodam no host (hot reload). `Dockerfile` multi-stage da API na Fase 11. Redis, opcional, via `profiles`.
