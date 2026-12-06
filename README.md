# Flagora

Plataforma SaaS de **Feature Flags e Experimentação** (inspirada no LaunchDarkly): gerencie flags, rollouts graduais, targeting, experimentos A/B e auditoria, com suporte a multi-tenancy e um SDK TypeScript.

> **Status:** fase de planejamento. Nenhum código de aplicação foi escrito ainda.

## Estrutura

```
flagora/
├── apps/
│   ├── web/                 # Frontend React + Vite + Tailwind + TanStack Query
│   └── api/                 # Backend Node + Express (Controllers / Use Cases / Repositories)
├── packages/
│   ├── shared/              # Types e schemas Zod compartilhados (contrato da API)
│   ├── eslint-config/       # Configuração ESLint compartilhada
│   └── typescript-config/   # tsconfig base (strict)
├── docs/                    # Documentação de planejamento
├── package.json             # npm workspaces
└── README.md
```

## Gerenciador de pacotes

O projeto usa **npm workspaces** (não pnpm). Não há `pnpm-workspace.yaml`; os workspaces são declarados no `package.json` raiz.

```powershell
npm install                       # instala tudo (quando houver dependências)
npm run <script> -w @flagora/api  # roda script em um workspace
```

## Documentação

Comece por [`docs/PRD.md`](docs/PRD.md) e [`docs/TECHNICAL-DECISIONS.md`](docs/TECHNICAL-DECISIONS.md).

| Documento | Conteúdo |
|---|---|
| [PRD](docs/PRD.md) | Produto, requisitos, MVP vs. pós-MVP |
| [TECHNICAL-DECISIONS](docs/TECHNICAL-DECISIONS.md) | Decisões, alternativas, riscos |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Monorepo, camadas, erros, authn/authz |
| [SYSTEM-DESIGN](docs/SYSTEM-DESIGN.md) | Diagramas, avaliação, cache, performance |
| [DATABASE](docs/DATABASE.md) | Modelo PostgreSQL e ERD |
| [API-SPECIFICATION](docs/API-SPECIFICATION.md) | Endpoints REST |
| [SECURITY](docs/SECURITY.md) | Modelo de segurança |
| [TESTING](docs/TESTING.md) | Estratégia de testes |
| [ROADMAP](docs/ROADMAP.md) | Fases e critérios de aceite |

## Licença

Distribuído sob a licença [MIT](LICENSE).
