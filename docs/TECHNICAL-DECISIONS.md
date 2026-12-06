# Decisões Técnicas, Trade-offs e Riscos

Formato: **Decisão** · alternativas · justificativa · consequências. Itens marcados com 🔶 exigem **aprovação** por introduzirem tecnologia fora da stack definida.

## 1. Decisões já fixadas pelo briefing

| Área | Escolha |
|---|---|
| Frontend | React, Vite, TypeScript, Tailwind, TanStack Query |
| Backend | Node, Express, TypeScript (Controllers / Use Cases / Repositories) |
| Validação | Zod (schemas compartilhados) |
| Qualidade | ESLint, TS strict, proibido `any` |
| Testes | Vitest, React Testing Library, Playwright, Supertest |
| Infra | PostgreSQL, Docker, Redis (somente se justificado) |
| Gerenciador de pacotes | **npm workspaces** (decisão do time; substitui o pnpm sugerido) |

## 2. Decisões de arquitetura

### TD-01 Monorepo com npm workspaces
- **Decisão:** monorepo (`apps/web`, `apps/api`, `packages/shared`, `packages/eslint-config`, `packages/typescript-config`; `packages/sdk` na Fase 6).
- **Por quê:** contrato Zod único entre front e back; mudanças atômicas; configs compartilhadas.
- **Trade-off npm vs pnpm:** npm não tem `pnpm --filter` nem isolamento estrito de dependências (risco de *phantom dependencies*). Mitigação: regra ESLint `import/no-extraneous-dependencies`, `npm run -w <pkg>`, e `npm ci` no CI. Não há `pnpm-workspace.yaml`; usa-se `"workspaces"` no `package.json` raiz.
- **Orquestração de scripts:** `npm run build --workspaces --if-present` basta no início. Turborepo/Nx **não** adotados (reavaliar se o CI passar de ~5 min).
- **Resolução de pacotes internos:** `@flagora/shared` publicado localmente via workspace symlink; `exports` apontando para `dist` (build com `tsc`) em produção e para `src` em dev via `paths`/Vite alias. Detalhes em ARCHITECTURE.md.

### TD-02 Modular monolith
- **Decisão:** um único processo API Express, organizado em módulos por domínio, com limites claros (cada módulo expõe use cases; não importa repositórios de outro módulo).
- **Alternativa rejeitada:** microserviços — custo operacional sem necessidade. O ponto natural de extração futura é o **serviço de ingestão de eventos** (alto volume de escrita), já isolado como módulo `evaluation/events`.

### TD-03 Compartilhamento de tipos e schemas
- **Decisão:** `packages/shared` contém schemas Zod (request/response/entidades públicas) e tipos inferidos com `z.infer`. API valida com eles; front usa os mesmos tipos e pode reutilizar para validação de formulários; SDK importa apenas o subconjunto de avaliação.
- **Alternativas:** OpenAPI + codegen (🔶 nova ferramenta, dupla fonte de verdade); tRPC (🔶, acopla a Express, não serve ao SDK público). Rejeitadas.
- **Consequência:** API REST pública ainda é documentada manualmente em `API-SPECIFICATION.md`; geração de OpenAPI a partir dos schemas (via `zod-to-openapi`) é opcional pós-MVP.
- **O motor de avaliação** (função pura) mora em `packages/shared/src/evaluation` (ou `packages/sdk-core` se o tamanho crescer) para que **API e SDK executem exatamente o mesmo código**.

### TD-04 Autenticação do painel: sessão por cookie
- **Decisão:** sessão opaca (token aleatório de 256 bits; no banco guarda-se o **hash SHA-256**), cookie `httpOnly; Secure; SameSite=Lax`, expiração deslizante 7 dias, absoluta 30 dias.
- **Alternativa:** JWT access+refresh. Rejeitada: revogação difícil, armazenamento no browser vulnerável a XSS, complexidade sem benefício (o painel não é um sistema distribuído).
- **CSRF:** como a API e o painel ficam no mesmo site (mesmo domínio registrável) e usam `SameSite=Lax` + verificação de `Origin` + header customizado (`X-Requested-With`/`Content-Type: application/json`) para mutações, não é necessário token CSRF dedicado no MVP.
- **Sessões em Postgres** (tabela `sessions`) — suficiente; Redis só se a carga de leitura de sessão virar gargalo.

### TD-05 Hash de senha
- **Decisão:** `scrypt` do módulo nativo `node:crypto` (parâmetros N=2^15, r=8, p=1, salt 16 B), comparação com `timingSafeEqual`. **Zero dependências novas.**
- **Alternativa:** argon2 (🔶 dependência nativa; recomendado pela OWASP, mas scrypt é aceito). Pode ser trocado depois pois o hash é versionado (`$scrypt$v1$...`) e re-hash no login.

### TD-06 Acesso a dados 🔶
- **O briefing não define ORM.** Opções:

| Opção | Prós | Contras |
|---|---|---|
| **A. `pg` + Kysely (query builder tipado)** ✅ recomendada | SQL explícito, tipos fortes sem geração pesada, fácil usar `FOR UPDATE`, `ON CONFLICT`, CTEs, JSONB; migrator embutido | Tipos do schema escritos/gerados (`kysely-codegen` opcional) |
| B. Drizzle | Similar a A, schema em TS | Ecossistema mais jovem, migrations menos maduras |
| C. Prisma | DX ótima | Engine binário, SQL avançado/RLS/concorrência mais difíceis, generator |
| D. `pg` puro + Zod | Zero dependência | Sem tipagem de queries, mais boilerplate |

- **Recomendação:** **A (pg + Kysely)**. Repositórios isolam o Kysely; use cases dependem de **interfaces** de repositório (facilita testes unitários sem banco).
- **Migrations:** migrator do Kysely, arquivos SQL/TS versionados em `apps/api/migrations`.

### TD-07 Isolamento multi-tenant
- **Decisão:** modelo *shared database, shared schema* com `organization_id` em **todas** as tabelas de tenant, denormalizado, mais **FKs compostas** `(organization_id, id)` para impedir referências cruzadas entre tenants no nível do banco.
- **Aplicação:** cada request autenticado resolve um `TenantContext { organizationId, userId, role }` (middleware). Repositórios **exigem** `organizationId` como parâmetro obrigatório (sem overload sem tenant); testes de isolamento percorrem todos os endpoints.
- **Row-Level Security (RLS):** defesa em profundidade **adiada para a Fase 11** (exige `SET LOCAL app.org_id` por transação e cuidado com pool). A modelagem com `organization_id` já o permite.
- **Alternativas rejeitadas:** schema por tenant / banco por tenant (operacionalmente caro, migrações O(n)).

### TD-08 Avaliação: híbrida (local + remota)
Ver `SYSTEM-DESIGN.md §4`. Resumo:

| Modo | Quem usa | Credencial | Regras saem do servidor? | Latência | Risco |
|---|---|---|---|---|---|
| **Local** | Server-side SDK (Node) | **Server SDK key** (secreta) | Sim (ruleset completo do ambiente) | µs | Chave vazada expõe regras/segmentos; tratada como segredo |
| **Remota** | Browser/mobile | **Client-side ID** (público) | **Não** (só o resultado das flags marcadas "client-side") | RTT de rede | Qualquer um pode consultar com o ID → só expor flags explicitamente liberadas, sem PII nas regras |
| Híbrida (ADOTADA) | SDK único com dois modos | conforme o tipo de chave | conforme o modo | — | — |

**Decisão:** implementar os dois modos no MVP porque compartilham o mesmo motor; o modo é inferido pelo prefixo da chave (`sdk-…` vs `cid-…`).

### TD-09 Bucketing determinístico
- **Hash:** MurmurHash3 x86 32-bit, implementada em TS puro (~40 linhas, sem dependências, mesmo resultado em Node e navegador). **Alternativa:** SHA-1 truncado (padrão LaunchDarkly) via WebCrypto — assíncrono no browser, mais lento. Murmur3 escolhido por ser síncrono e rápido; não precisa ser criptográfico.
- **Fórmula:** `bucket = murmur3_32(`${salt}:${bucketByValue}`) % 10000` (0–9999 → resolução 0,01%).
- **Salt:** por flag (rollout) e por experimento (atribuição), imutável após criação. Salt de experimento ≠ salt de rollout → atribuições independentes.
- **Monotonicidade:** usuário com bucket `b` está no rollout de `p%` se `b < p*100`; ao crescer `p`, só entram novos usuários.
- **Vetores de teste** (arquivo JSON) compartilhados por API/SDK garantem paridade.

### TD-10 Redis: **não** no MVP
- **Decisão:** MVP sem Redis. Cache de configuração em memória do processo (`Map` por `(envId)` com `version`), invalidação por `version` bump (leitura barata no Postgres a cada N segundos *ou* invalidação local no mesmo processo após escrita).
- **Quando Redis se justifica (Fase 11 / escala):**
  1. Mais de 1 instância da API → *pub/sub* para invalidar caches e **rate limiting distribuído**;
  2. Fila de eventos de alto volume (se exceder o que o Postgres suporta com batch insert);
  3. Cache de sessão, se necessário.
- **Docker:** `docker-compose` do MVP sobe só PostgreSQL. Redis entra como serviço opcional (`profiles: ["redis"]`).

### TD-11 Eventos de avaliação: agregação, não registro bruto
- Guardar um registro por avaliação é inviável. SDKs agregam localmente (contagem por `flag, variant, janela`) e enviam em lote. A API faz `INSERT … ON CONFLICT DO UPDATE SET count = count + EXCLUDED.count` em `flag_evaluation_stats` (granularidade horária).
- **Exposições e conversões** são eventos individuais (necessários para A/B), deduplicados por `(experiment_id, unit_key)` para exposições.

### TD-12 Processamento em background
- **MVP:** sem fila externa. Jobs periódicos in-process (`setInterval` com lock via `pg_try_advisory_lock`): rollup de estatísticas, limpeza de sessões/convites expirados, retenção de eventos.
- **Futuro:** BullMQ sobre Redis (🔶) se surgirem jobs pesados.

### TD-13 Contrato de API e versionamento
- Prefixo `/api/v1` (painel) e `/sdk/v1` (SDK), versionados independentemente. Mudanças incompatíveis → `/v2`. Paginação por cursor. Erros em formato único (ver API-SPECIFICATION).

### TD-14 Dependências adicionais propostas 🔶 (aguardam aprovação)
| Pacote | Uso | Observação |
|---|---|---|
| `pg`, `kysely` | Banco | TD-06 |
| `pino`, `pino-http` | Logs estruturados | alternativa: `console` + wrapper próprio |
| `helmet`, `cors` | Cabeçalhos de segurança, CORS | padrão Express |
| `express-rate-limit` | Rate limit (store em memória; Redis depois) | alternativa: implementar token bucket próprio |
| `tsx` (dev), `tsup`/`tsc` | Execução/build do TS | |
| `react-router-dom` | Roteamento do painel | não faz parte da lista, mas indispensável para SPA |
| `react-hook-form` + `@hookform/resolvers` | Formulários com Zod | opcional; alternativa: formulários controlados |
| `@testing-library/*`, `jsdom`, `msw` | Testes de UI e mock de rede | `msw` é opcional |
| `testcontainers` ou Postgres do docker-compose | Testes de integração | recomendo usar o compose (sem dependência nova) |
| `prettier` | Formatação | convencional |

**Itens que NÃO serão adicionados sem nova aprovação:** Prisma, Redis client (`ioredis`), BullMQ, serviços de e-mail, bibliotecas de gráficos (para o dashboard usaremos SVG/CSS simples; se necessário propor `recharts`).

### TD-15 Supabase como Postgres gerenciado + MCP de desenvolvimento 🔶 (decisão do time; detalhes a confirmar)

**Contexto:** em 2026-12-05 o time adicionou o servidor MCP do Supabase ao repositório (`.mcp.json`, escopo de projeto, `project_ref` do projeto de desenvolvimento). Isto não estava no plano original.

**Decisão:** usar o Supabase **apenas como PostgreSQL gerenciado e ferramenta de desenvolvimento**, sem acoplar a aplicação aos produtos Supabase.

| Item | Decisão |
|---|---|
| Banco da aplicação | Postgres padrão acessado por `pg` + Kysely via `DATABASE_URL`. Funciona igual em Docker local, Supabase ou qualquer outro Postgres |
| **Não usar** | `supabase-js`, Supabase Auth, Storage, Realtime, Edge Functions, PostgREST/Data API. Autenticação, RBAC e tenant continuam na API Express (TD-04, TD-07). Evita lock-in e dupla fonte de regras de acesso |
| Testes de integração e CI | **Postgres local do docker-compose** (determinístico, offline, gratuito). Nunca rodam contra o Supabase |
| Dev/staging/produção | Supabase é uma opção de hospedagem do banco; projetos **separados por ambiente** (dev ≠ staging ≠ prod) |
| MCP no repositório | Somente o projeto de **desenvolvimento**. Nunca apontar `project_ref` de produção; considerar modo somente-leitura (`read_only=true`) quando só consulta for necessária |
| Migrations | Continuam em `apps/api/migrations` (Kysely migrator). O MCP/painel do Supabase **não** deve criar ou alterar schema fora das migrations, para não gerar *drift* |

**Pontos de atenção técnicos**
1. **Pooler de conexões:** a conexão direta (porta 5432) suporta tudo; o pooler em modo *transaction* (porta 6543) não suporta `SET` de sessão, advisory locks de sessão nem prepared statements persistentes. O plano usa `pg_try_advisory_lock` (jobs) e, na Fase 11, `SET LOCAL app.org_id` (RLS). Regras: a API usa **conexão direta ou pooler em modo *session*** para jobs; trocar para `pg_try_advisory_xact_lock` dentro de transação se o pooler *transaction* for adotado. `SET LOCAL` dentro de transação é compatível.
2. **RLS:** o Supabase habilita RLS e expõe tabelas via PostgREST por padrão. Como o banco **não** será consumido pela Data API, as tabelas do Flagora devem ficar fora do schema exposto (ou a API desabilitada), e o role da aplicação deve ser dedicado (sem `BYPASSRLS`, só `INSERT, SELECT` em `audit_logs`). Ver SECURITY §10.
3. **Extensões:** `citext` e `pg_trgm` estão disponíveis no Supabase; `pgcrypto` não é necessário (UUIDv7 gerado na aplicação).
4. **Segredos:** `DATABASE_URL`, chaves `anon`/`service_role` e tokens OAuth do MCP **nunca** entram no repositório (`.env` ignorado). O `service_role` não é usado pela aplicação.
5. **Latência:** API e banco na mesma região; o caminho quente do SDK não consulta o banco (cache), então a latência de rede ao banco afeta apenas misses e escritas.
6. **Plano gratuito:** pausa por inatividade e limites de conexão/armazenamento — adequado apenas para desenvolvimento.

**Alternativas:** (a) só Docker local (mais simples; sem banco compartilhado); (b) Supabase como plataforma completa (rejeitada: lock-in e conflito com a arquitetura de autenticação própria). **Pendente confirmar:** Supabase também será o banco de **produção**? Recomendação: decidir no portão da Fase 11 com base em custo, região e necessidade de pooler/réplicas.

## 3. Conflitos arquiteturais e requisitos em tensão

| Tensão | Resolução |
|---|---|
| "Avaliação remota" vs "baixa latência" | Local para server-side; remota com cache em memória e payload mínimo |
| Exemplo do SDK usa `await client.evaluate()` (assíncrono) vs avaliação local síncrona | API assíncrona (`evaluate`) *e* variante síncrona após `await client.ready()` (`variation`) |
| `apiKey` + `environment` no exemplo do SDK | A chave **já é escopada ao ambiente**; o parâmetro `environment` fica redundante e é **removido/ignorado** (evita erro de configuração e escalonamento de privilégio). Mantido apenas como *assertion* opcional |
| Redis "recomendado" vs "evitar infraestrutura desnecessária" | Fora do MVP (TD-10) |
| Zod no front e back vs bundle do SDK | SDK **não** depende de Zod (validação mínima manual) para manter o bundle < 10 kB gz |
| Experimentos vs rollouts na mesma flag | Experimento *running* tem precedência sobre o fallthrough; uma flag/ambiente só pode ter 1 experimento ativo (índice único parcial) |
| Auditoria imutável vs LGPD/GDPR (apagar usuário) | Auditoria guarda `actor_id` + snapshot de e-mail; anonimização por *redaction job* documentada, não por UPDATE livre |

## 4. Registro de riscos técnicos

| # | Risco | Prob. | Impacto | Mitigação |
|---|---|---|---|---|
| R1 | Divergência de avaliação entre API e SDK | Média | **Crítico** | Mesmo código no `shared`; vetores de teste; testes de paridade no CI |
| R2 | Vazamento entre tenants | Baixa | **Crítico** | `organizationId` obrigatório em repositórios; FKs compostas; testes de isolamento automatizados; RLS na Fase 11 |
| R3 | Vazamento de server SDK key | Média | Alto | Hash no banco, mostrar 1x, rotação com grace period, prefixo detectável (secret scanning), escopo por ambiente |
| R4 | Escritas concorrentes sobrescrevendo config | Alta | Médio | `version` + `If-Match` (412), transações, testes de concorrência |
| R5 | Volume de eventos sobrecarregando Postgres | Média | Médio | Agregação no SDK, upsert em lote, rollup horário, limites de payload, particionamento futuro |
| R6 | Cache obsoleto servindo config antiga | Média | Alto | `version` monotônica, ETag, TTL máximo, invalidação pós-commit, métricas de staleness |
| R7 | Hot path de avaliação lento sob carga | Baixa | Alto | Config pré-compilada em memória; sem I/O no caminho; teste de carga (k6/autocannon 🔶) |
| R8 | Complexidade do monorepo com npm | Média | Baixo | Scripts raiz, `npm ci`, lint de dependências, builds incrementais com `tsc -b` |
| R9 | Over-engineering (RLS, SSE, Redis cedo demais) | Média | Médio | Roadmap com portões; itens P1/P2 explicitamente adiados |
| R10 | Estatística de experimentos mal interpretada | Média | Médio | MVP mostra só contagens/taxas com aviso "sem significância"; engine estatística é pós-MVP |
| R11 | PII em contexto de avaliação armazenada | Média | Alto | Contexto **nunca** persistido; apenas `unit_key` em exposições (recomendado ID opaco/hasheado) |
| R12 | Abuso do endpoint público de avaliação (client ID) | Alta | Médio | Rate limit por IP + chave, CORS por allowlist de origens do ambiente, flags client-side explícitas |
| R13 | Dependência de conversão `bigint`/datas/JSONB no front | Baixa | Baixo | Zod no contrato, datas ISO-8601 UTC |

| R14 | MCP do Supabase com permissão de escrita alterando schema/dados fora das migrations, ou apontando para produção | Média | Alto | TD-15: só projeto de dev, `read_only` quando possível, migrations como única fonte de schema, revisão de ações do MCP |
| R15 | Pooler *transaction* do Supabase quebrando advisory locks / `SET` de sessão | Média | Médio | TD-15: conexão direta/pooler *session* para jobs; locks `xact` |

## 5. Perguntas em aberto (com recomendação)

0. **Supabase em produção?** Hoje: banco de desenvolvimento + MCP (TD-15). Decidir produção no portão da Fase 11.

1. **Idioma da UI?** Recomendo i18n-ready, texto inicial em **português** (ou inglês, a definir). *Docs em português; código/identificadores em inglês.*
2. **Provedor de e-mail?** MVP: link de convite copiável. Pós-MVP: SMTP genérico via `nodemailer` 🔶.
3. **Exposição ao cliente:** flags client-side por *opt-in* (`clientSideAvailable`).
4. **Conversão:** métrica primária por contagem de eventos nomeados (`eventKey`), com atribuição à variante da primeira exposição.
5. **Hospedagem/CI:** não definidos; recomendo GitHub Actions (+ service container Postgres).
