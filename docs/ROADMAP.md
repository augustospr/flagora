# Roadmap de Desenvolvimento

## Visão geral

```mermaid
gantt
  dateFormat  X
  axisFormat  Fase %s
  section Fundação
  F1 Setup do repositório        :f1, 0, 1
  F2 Banco + Autenticação        :f2, after f1, 2
  F3 Orgs/Projetos/RBAC          :f3, after f2, 2
  section Núcleo
  F4 CRUD de flags               :f4, after f3, 2
  F5 Targeting + Avaliação       :f5, after f4, 3
  F6 SDK                         :f6, after f5, 2
  section Recursos
  F7 Rollouts graduais           :f7, after f6, 1
  F8 Experimentação              :f8, after f7, 3
  F9 Auditoria                   :f9, after f8, 1
  F10 Dashboard                  :f10, after f9, 2
  section Produção
  F11 Hardening                  :f11, after f10, 2
```
*Escala em "unidades relativas" (1 ≈ 1 semana para 1–2 devs). Estimativas indicativas.*

> **Observação de ordem:** a **auditoria** (F9) é um serviço transversal. Recomenda-se criar o **serviço/tabela `audit_logs` já na F3** e registrar eventos desde as primeiras mutações; a F9 entrega a **UI, filtros, hardening e imutabilidade completa**. Isso evita retrabalho em todos os use cases.

## Definição de pronto (DoD) para toda fase
Lint e `tsc` sem erros · testes da fase passando · sem `any` · docs atualizadas (se contrato mudou) · migrations revisadas · PR pequeno e revisado.

---

## Fase 1 — Fundação do repositório
> **Status: concluída (2026-12-06).** Versões adotadas: Node 22+, TypeScript strict, Express 5, Zod 4 (`z.iso.datetime()`, `z.url()`), Vite, Tailwind 4 (`@tailwindcss/vite`), Vitest. Playwright está configurado (`apps/web/e2e`), mas os navegadores ainda não foram baixados (`npx playwright install`). Postgres do compose na porta **5433** do host.

**Objetivos:** monorepo funcional, qualidade e CI mínimos.
**Features:** nenhuma de produto.
**Tarefas técnicas**
- npm workspaces (✔ esqueleto criado); `tsconfig` base strict em `packages/typescript-config` (`base`, `node`, `react`).
- `packages/eslint-config` (base TS strict-type-checked, regras de camadas, `no-explicit-any`); Prettier.
- `apps/api`: Express mínimo, `config/env.ts` (Zod), `app.ts`/`server.ts`, `errorHandler`, `requestId`, `/health`, logger. Vitest + Supertest configurados.
- `apps/web`: Vite + React + TS + Tailwind + TanStack Query + Router; página inicial; Vitest + RTL; Playwright configurado.
- `packages/shared`: build (`tsc`), exportações, 1 schema de exemplo, teste.
- `docker-compose.yml` (Postgres 16), `.env.example`, scripts raiz (`dev`, `build`, `lint`, `typecheck`, `test`).
- CI (lint, typecheck, test, build).
**Dependências:** aprovação das dependências listadas em TECHNICAL-DECISIONS TD-14.
**Critérios de aceite:** `npm ci && npm run lint && npm run typecheck && npm test && npm run build` passam do zero; `GET /health` 200; web renderiza e consome `@flagora/shared`.
**Testes:** smoke de API (Supertest), render do App (RTL), teste de importação de `shared` em api e web.

## Fase 2 — Banco e autenticação
**Objetivos:** persistência e identidade seguras.
**Features:** AUTH-1, AUTH-2.
**Tarefas**
- Camada de DB (pool, Kysely, `UnitOfWork`), migrator, migration `0001` (users, sessions, organizations, organization_members, invitations, audit_logs + trigger).
- Hash scrypt, sessões (hash do token), cookies, middleware `authenticate`, `/auth/*`, rate limit de login.
- Telas: registro, login, layout autenticado, tratamento 401.
**Dependências:** F1.
**Aceite:** registro/login/logout/logout-all funcionam; cookie com flags corretos; senhas nunca em log; sessão expirada/revogada rejeitada.
**Testes:** unit (hash, sessão), integração (repos), Supertest (authn completo, enumeração, rate limit), RTL (forms), E2E 1.

## Fase 3 — Organizações, projetos, ambientes, RBAC
**Objetivos:** multi-tenancy e controle de acesso.
**Features:** AUTH-3..5, ORG-1..4.
**Tarefas**
- Módulos `organizations`, `projects`, `environments`; middleware `resolveTenant` e `authorize`; mapa de permissões em `shared`.
- Convites (link copiável), aceitação, mudança de papel, regras de último owner.
- **Serviço de auditoria** + registro dos eventos desta fase.
- Migration `0002` (projects, environments com FKs compostas).
- UI: seletor de organização, membros, convites, projetos, ambientes, configurações.
**Dependências:** F2.
**Aceite:** usuário de outra org nunca acessa dados (404); matriz de papéis respeitada; projeto novo nasce com 3 ambientes; todas as mutações auditadas.
**Testes:** **suíte de isolamento (gate de CI)**, matriz de authz, concorrência de último owner, RTL de membros/convites.

## Fase 4 — CRUD de feature flags
**Objetivos:** gestão completa de flags e configuração por ambiente (sem regras ainda).
**Features:** FLAG-1..4, FLAG-5 (estrutura de versão).
**Tarefas**
- Migration `0003` (flags, flag_variants, flag_environment_configs, flag_config_versions).
- Use cases: criar/editar/arquivar/restaurar; toggle por ambiente; `If-Match`/`ETag`; snapshot de versão; auditoria.
- UI: lista com busca/filtros/paginação, detalhe, toggle com *optimistic update*, variantes, tags.
**Dependências:** F3.
**Aceite:** flag criada com configs desligadas nos ambientes; toggle persiste, versiona e audita; conflito de versão retorna 412 e a UI se recupera.
**Testes:** unit (validação de variantes), integração (constraints), Supertest (CRUD, 409/412/428), concorrência de `PUT`/`toggle`, RTL (lista, toggle otimista/rollback), E2E 2 (parcial).

## Fase 5 — Targeting e motor de avaliação
**Objetivos:** coração do produto.
**Features:** TGT-1..5.
**Tarefas**
- `shared/evaluation`: tipos `CompiledFlag/Context/Result`, murmur3, operadores, `evaluate()`, vetores de teste, `algorithmVersion`.
- Migration `0004` (flag_rules, flag_targets); validação de regras; `PUT …/environments/:envKey` completo.
- Compilador de ruleset + cache em memória (single-flight, `config_version`); `evaluate-preview`.
- UI: editor de regras (condições, prioridade por arrastar/botões, serve fixo/rollout), targets individuais, simulador.
**Dependências:** F4.
**Aceite:** resultados coincidem 100% com os vetores; mesma entrada ⇒ mesma saída em runs/processos distintos; edições concorrentes não perdem dados; preview reflete regras.
**Testes:** §3.1 de TESTING (completo), integração do compilador, cache (invalidação), RTL do editor.

## Fase 6 — SDK
**Objetivos:** integração de aplicações externas.
**Features:** SDK-1..4.
**Tarefas**
- **Criar `packages/sdk`** (novo workspace; fora da estrutura inicial — proposta).
- Módulo `sdk-keys` (criar/rotacionar/revogar, hash) + UI; endpoints `/sdk/v1/{config,evaluate,events,health}`; middleware de autenticação SDK, CORS por chave, rate limit.
- Cliente: modos local/remoto, polling+ETag, backoff, fallback em cascata, buffer/flush de eventos; build ESM+CJS; limite de bundle; exemplo mínimo e README.
**Dependências:** F5.
**Aceite:** exemplo do briefing funciona; API fora do ar ⇒ SDK devolve fallback sem lançar; mudança na UI chega ao SDK em ≤ 35 s; chave revogada deixa de funcionar; browser recusa `sdk-…`.
**Testes:** SDK (§3.7), Supertest de endpoints SDK, paridade com vetores, segurança de chaves, E2E 2 completo.

## Fase 7 — Rollouts graduais
**Objetivos:** liberar progressivamente com consistência.
**Features:** ROL-1, ROL-2.
**Tarefas**
- Endpoint `PATCH …/rollout`; UI com controle de % (10/25/50/100 + slider), pré-visualização de impacto (nº estimado), histórico de mudanças de %; rollout multivariante.
- Garantia de monotonicidade (testes de propriedade); aviso ao alterar `salt` ("re-randomizar").
**Dependências:** F5, F6.
**Aceite:** aumentar % nunca remove usuário já incluído; distribuição dentro da tolerância; mudanças auditadas.
**Testes:** monotonicidade, distribuição, E2E 3.

## Fase 8 — Experimentação
**Objetivos:** A/B simples e confiável.
**Features:** EXP-1..6.
**Tarefas**
- Migration `0005` (experiments, experiment_variants, experiment_exposures, conversion_events).
- Máquina de estados; índice parcial de experimento ativo; integração no compilador/motor (atribuição por salt próprio); regras de imutabilidade em `running`.
- Ingestão de exposição/track (dedupe) no `/sdk/v1/events`; `client.track()`.
- Cálculo de resultados (exposições, conversões após exposição, taxa, uplift) + UI com aviso "sem significância estatística".
**Dependências:** F6.
**Aceite:** mesmo usuário sempre na mesma variante; participação respeita `trafficAllocation`; exposição única por usuário; resultados batem com dados semeados.
**Testes:** unit (transições, atribuição), integração (dedupe, índice parcial), concorrência de `start`, Supertest, E2E 5.

## Fase 9 — Auditoria (completa)
**Objetivos:** consulta e garantias fortes.
**Features:** AUD-1..3.
**Tarefas:** verificar cobertura de eventos em todos os use cases (teste que enumera mutações); endpoints de listagem com filtros/keyset; UI de linha do tempo e visualização de diff; role de banco com `INSERT, SELECT` apenas.
**Dependências:** F3 (serviço), F8.
**Aceite:** 100% das mutações geram log; UPDATE/DELETE/TRUNCATE falham mesmo com o role da app; filtros e paginação corretos.
**Testes:** imutabilidade, cobertura de eventos, isolamento de leitura, RTL.

## Fase 10 — Dashboard e analytics
**Objetivos:** visibilidade operacional.
**Features:** DSH-1..4.
**Tarefas:** endpoints de resumo/série/rollouts/mudanças; ingestão agregada (`flag_evaluation_stats`) com job de retenção; UI com cards e gráficos simples (SVG/CSS; biblioteca de gráficos só com aprovação).
**Dependências:** F6, F8, F9.
**Aceite:** números batem com dados semeados; consultas p95 < 300 ms com volume de teste; estados vazios claros.
**Testes:** Supertest dos agregados, concorrência de upsert, RTL.

## Fase 11 — Hardening e produção
**Objetivos:** pronto para operar.
**Tarefas**
- **Decisão de Redis** (portão): se > 1 instância → pub/sub de invalidação + rate limit distribuído; senão manter.
- RLS (Postgres) com testes; SSE opcional; teste de carga (metas de SYSTEM-DESIGN §8); otimização de queries (`EXPLAIN`).
- Dockerfiles multi-stage, healthchecks, migrações no deploy, backup/restore documentado, métricas, runbooks, política de retenção, revisão de segurança (OWASP ASVS L2), auditoria de dependências.
- Documentação de usuário/SDK.
**Dependências:** F1–F10.
**Aceite:** metas de desempenho atingidas; restauração de backup testada; zero achados críticos/altos; E2E completos verdes em CI.
**Testes:** carga, caos básico (DB lento/fora), segurança, regressão completa.

---

## MVP vs. avançado

| MVP (F1–F10 + parte da F11) | Pós-MVP (adiável sem afetar a arquitetura) |
|---|---|
| Authn por sessão, RBAC 4 papéis, convites por link | Verificação de e-mail, reset de senha, 2FA, OAuth/SSO |
| Org/projetos/3 ambientes | Ambientes customizados, ambiente crítico com aprovação, workflows de aprovação |
| Flags booleanas/multivariadas, versões gravadas | Rollback via UI, clonar entre ambientes, flags dependentes, agendamento |
| Targets, regras por atributo, rollout %, motor determinístico | Segmentos reutilizáveis, semver/regex/data, prerequisites |
| SDK JS/TS (local + remoto), polling | SSE/streaming, SDKs em outras linguagens, wrapper React, persistência offline |
| A/B simples (exposição, conversão, taxas) | Significância estatística, múltiplas métricas, exclusão mútua |
| Auditoria + dashboard básico | Exportação, retenção configurável, alertas, webhooks/integrações |
| Postgres + cache em memória | Redis, RLS, particionamento, réplicas de leitura |

## Dependências entre fases

```mermaid
flowchart LR
  F1-->F2-->F3-->F4-->F5-->F6-->F7
  F6-->F8
  F3-->F9
  F8-->F9
  F6-->F10
  F8-->F10
  F9-->F10
  F7-->F11
  F10-->F11
```

## Portões de decisão

| Quando | Decisão |
|---|---|
| Antes da F1 | Aprovar dependências (TD-14) e ORM/query builder (TD-06) |
| Fim da F5 | Revisar vetores de teste e congelar `algorithmVersion = 1` |
| Fim da F6 | Confirmar contrato `/sdk/v1` (difícil de mudar depois: clientes externos) |
| Início da F11 | Redis? RLS? SSE? Supabase em produção (pooler, região, custo)? com base em medições reais |
| Fase 2 | Confirmar projeto Supabase de dev como banco compartilhado e a política de conexão (direta vs. pooler) — TD-15 |

## Riscos por fase
Ver [TECHNICAL-DECISIONS.md §4](./TECHNICAL-DECISIONS.md). Os mais críticos: R1 (paridade do motor) na F5/F6; R2 (isolamento) na F3; R4 (concorrência) na F4/F5; R5 (volume de eventos) na F8/F10.
