# Estratégia de Testes

## 1. Princípios

1. **Pirâmide:** muitos testes unitários rápidos (motor, use cases), integração com banco real nas bordas, poucos E2E nos fluxos críticos.
2. **Prioridade por risco:** (1) motor de avaliação, (2) isolamento de tenant e autorização, (3) concorrência, (4) SDK/fallback, (5) UI.
3. **Banco real nos testes de integração** (Postgres do docker-compose; não mockar o banco): cada suíte usa um *schema/template database* limpo. Determinismo: relógio e gerador de IDs injetáveis.
4. Testes de contrato: schemas Zod de `shared` são usados nos testes para validar respostas reais.
5. Cobertura como guarda-corpo, não como meta: motor ≥ 95% (linhas e ramos), use cases críticos ≥ 90%, global ≥ 80%.

## 2. Ferramentas por camada

| Camada | Ferramenta | Escopo |
|---|---|---|
| `packages/shared` (motor, schemas, hash) | **Vitest** | unitário + *property-based* leve (loops determinísticos; `fast-check` 🔶 opcional) |
| `apps/api` use cases/serviços | **Vitest** | unitário com repositórios *fake* em memória |
| `apps/api` repositórios | **Vitest** + Postgres | integração (SQL, constraints, índices, FKs) |
| `apps/api` HTTP | **Supertest** + Vitest + Postgres | API completa: middleware, auth, RBAC, validação, erros |
| `apps/web` componentes/hooks | **Vitest + React Testing Library** (+ `msw` 🔶 opcional) | comportamento do usuário, estados loading/erro/vazio/sucesso |
| `packages/sdk` | **Vitest** (fetch mockado + servidor HTTP de teste) | cache, polling, fallback, batching |
| Fluxos ponta a ponta | **Playwright** | navegador real + API + Postgres de teste |
| Segurança | Vitest/Supertest dedicados | authz, isolamento, chaves, headers, rate limit |
| Carga (Fase 11) | autocannon/k6 🔶 | metas de latência do SDK |

## 3. O que testar em cada camada

### 3.1 Motor de avaliação (prioridade máxima)
- **Precedência:** off → targets → regras (ordem) → fallthrough; experimento só afeta fallthrough.
- **Operadores:** cada operador com casos positivos, negativos, atributo ausente, tipo errado, `negate`.
- **Múltiplas condições (AND)** e múltiplas regras (primeira vence; reordenar muda resultado).
- **Bucketing determinístico:** vetores fixos `(salt, key) → bucket` publicados em JSON (inclui unicode, strings vazias, muito longas); mesmo resultado em Node e navegador (executar vetores em jsdom/Playwright).
- **Distribuição:** para 100 000 chaves sintéticas, a proporção do rollout p% fica dentro de ±0,5 pp (tolerância estatística calculada, sem flakiness porque as chaves são determinísticas).
- **Monotonicidade:** conjunto servido a 10% ⊂ 25% ⊂ 50% ⊂ 100% (propriedade verificada em todo o conjunto).
- **Independência:** buckets de rollout e de experimento (salts distintos) têm correlação ≈ 0.
- **Estabilidade de versão:** *snapshot* de resultados para `algorithmVersion=1`; alteração acidental quebra o teste.
- **Casos de borda:** 0%, 100%, pesos que somam ≠ 10000 (rejeitado na validação), flag sem variantes, variante removida, `bucketBy` ausente.
- **Paridade API ↔ SDK:** mesmos vetores executados contra `evaluate()` do `shared` (API) e do SDK local; avaliação remota e local devem produzir resultados idênticos.

### 3.2 Backend — unitário (use cases)
Regras de negócio com repositórios fake: validação de variantes, transições de experimento, regras do último owner, geração de auditoria, controle de versão (`VERSION_MISMATCH`), rollback.

### 3.3 Backend — integração (repositórios + Postgres)
- Constraints: unicidade (`key` por projeto), checks, FKs compostas (tentar vincular entidade de outro tenant ⇒ erro do banco).
- Índice único parcial de experimento ativo.
- Trigger de imutabilidade do `audit_logs` (UPDATE/DELETE/TRUNCATE falham, inclusive com o role da aplicação).
- Migrations: subir do zero e validar schema; teste de "migração idempotente" no CI.

### 3.4 API (Supertest)
- **Authn:** registro/login/logout, cookie flags, sessão expirada/revogada, logout-all, rate limit de login, mensagens genéricas.
- **Authz (matriz):** tabela `rota × papel` gerada a partir do mapa de permissões; testa 200/403 para cada combinação (viewer/editor/admin/owner) + teste que garante que toda rota declara permissão.
- **Isolamento de organização:** 2 orgs, 2 usuários; para **cada** rota parametrizada, usuário B acessando recursos de A ⇒ 404; listagens nunca incluem dados de A; tentativa de forjar `organization_id` no body é ignorada/rejeitada.
- **Validação:** campos inválidos/extra/ausentes, limites, tipos, formato de erro.
- **Concorrência de configuração:** ver §4.
- **Convites:** token expirado/usado/revogado, e-mail divergente, papel inicial.
- **SDK endpoints:** chave inválida/revogada/expirada, server vs client key (cliente não acessa `/config`), origem não permitida, ETag/304, eventos em lote (dedupe, limite de tamanho).
- **Erros:** 5xx sem vazamento, `requestId` presente.

### 3.5 Frontend (RTL)
- Formulários (validação Zod, mensagens), tabela de flags (filtros, paginação), editor de regras (adicionar/reordenar/remover condição), toggle com *optimistic update* e rollback em erro/412, estados *loading/empty/error*, `RequirePermission` (UI), tratamento de 401 (redirect).
- Hooks de query: chaves, invalidação após mutação.
- Acessibilidade básica (roles/labels; `jest-axe` 🔶 opcional).

### 3.6 E2E (Playwright) — poucos e estáveis
1. Registro → criar organização → criar projeto (ambientes padrão).
2. Criar flag → ligar em Dev → avaliar via SDK/`evaluate-preview` → valor muda sem deploy.
3. Rollout 10% → 50% → 100% com usuários de teste (consistência).
4. Convite → segundo usuário aceita → permissões de viewer (botões desabilitados, API 403).
5. Experimento: criar → iniciar → exposições/conversões via SDK → resultados.
6. Auditoria: mudanças aparecem na lista com autor/diff.
Executam contra API + Postgres reais em CI (service container), com seed determinístico.

### 3.7 SDK
- Fallback em cascata (rede fora, timeout, 5xx, JSON inválido, ruleset com `algorithmVersion` desconhecido) ⇒ **nunca lança**; devolve cache → defaults → valor do chamador.
- Polling: ETag/304, backoff com jitter (relógio falso), atualização de ruleset refletida em `variation`.
- `ready()` com timeout; `close()` faz *flush*.
- Eventos: agregação de contagens, limite de buffer, retry com descarte, `track` com dedupe de `eventId`.
- Guard de segurança: browser + chave `sdk-…` ⇒ erro de inicialização.
- Tamanho do bundle (limite no CI).

## 4. Cenários críticos de concorrência
| Cenário | Esperado |
|---|---|
| Dois `PUT` simultâneos com o mesmo `If-Match` | Exatamente 1 sucesso (200); o outro 412; `version` incrementa 1 vez; 1 linha de auditoria e 1 versão de snapshot |
| `toggle` concorrente com edição de regras | Serializados via `FOR UPDATE`; sem perda de atualização |
| N criações simultâneas com a mesma `key` | 1×201, demais 409 (nunca 500) |
| Dois `start` do mesmo/ de dois experimentos na mesma flag/ambiente | Apenas 1 `running` (índice parcial) |
| Remoção/rebaixamento simultâneo dos dois últimos owners | Nunca fica sem owner |
| Ingestão paralela de eventos para as mesmas linhas de `flag_evaluation_stats` | Soma correta, sem deadlock |
| Exposição duplicada em paralelo | 1 linha |
| Leitura de ruleset durante mutação | Sempre um snapshot consistente (nunca meia-config) |

Implementação: `Promise.all` com N requisições reais via Supertest contra Postgres real; repetidas em loop no CI noturno para detectar *flakiness*.

## 5. Invalidação de cache
- Após mutação: próximo `GET /sdk/v1/config` retorna nova `version`/ETag (mesma instância).
- Multi-instância simulada: duas instâncias do cache com o mesmo Postgres; mutação via A ⇒ B vê em ≤ intervalo configurado (relógio falso).
- *Single-flight*: 100 leituras simultâneas com miss ⇒ 1 query ao banco.
- Revogação de chave ⇒ 401 em ≤ TTL do cache de principal (e imediato na mesma instância).
- Cache nunca cruza tenants (chaves prefixadas): teste com 2 ambientes.

## 6. Testes de segurança dedicados
- Cabeçalhos (`helmet`), cookies, CORS (origem permitida/negada, `credentials`), CSRF (POST cross-origin sem `Origin` válido ⇒ 403).
- IDOR sistemático (§3.4). Mass assignment (campos extras ignorados/rejeitados).
- SQL injection em filtros/ordenação (`?sort`, `?q`).
- Prototype pollution no contexto de avaliação.
- Redaction de logs (teste captura o logger).
- Segredos nunca retornados em listagens de chaves.
- Imutabilidade do audit log.

## 7. CI (GitHub Actions — a confirmar)
1. `npm ci` → `lint` → `typecheck` (`tsc -b`) → `test:unit` → `test:integration` (Postgres service) → `build` → `e2e` (Playwright, apenas em PR para `main`/noturno).
2. Gates: cobertura mínima do motor, teste de isolamento, teste de authz, `npm audit` (alto/crítico).
3. Scripts na raiz: `npm run test -ws --if-present`, `npm run lint -ws --if-present`.

## 8. Dados e utilidades de teste
- *Factories* tipadas (`makeOrg`, `makeFlag`, `makeEnvConfig`); `buildApp({ clock, idGen, db })` para injetar dependências.
- Relógio falso (`vi.useFakeTimers`) e IDs previsíveis.
- Sem `any` também em testes; helpers tipados com `satisfies`.
