# PRD — Flagora (Feature Flag & Experimentation Platform)

> Status: planejamento · Versão 0.1 · Idioma: português (termos técnicos em inglês)

## 1. Visão

Flagora é uma plataforma SaaS multi-tenant que permite a times de software **liberar, controlar e testar funcionalidades sem novo deploy**. Um painel web centraliza flags, ambientes, regras de targeting, rollouts graduais, experimentos A/B e auditoria; um SDK TypeScript integra as aplicações dos clientes.

**Proposta de valor:** separar *deploy* de *release*, reduzindo risco (kill switch, rollout gradual) e permitindo decisões orientadas por dados (A/B).

## 2. Personas

| Persona | Necessidade principal |
|---|---|
| **Desenvolvedor** | Criar flags, integrar o SDK, ligar/desligar sem deploy, depurar avaliações |
| **Tech Lead / Admin** | Controlar quem altera Produção, auditar mudanças, gerenciar membros e chaves |
| **Product Manager** | Fazer rollouts graduais, rodar experimentos, ler resultados básicos |
| **Viewer** (stakeholder) | Somente acompanhar estado das flags e experimentos |

## 3. Objetivos e não-objetivos

**Objetivos (MVP)**
1. Criar/editar flags booleanas e multivariadas com configuração por ambiente.
2. Avaliação **determinística** e correta (o mesmo usuário recebe sempre a mesma variante).
3. Targeting por usuário e atributos, rollout percentual.
4. SDK JS/TS com cache local, fallback seguro e atualização de configuração.
5. Multi-tenancy com isolamento garantido e RBAC.
6. Auditoria imutável de mudanças.
7. Experimentos A/B simples (atribuição, exposição, conversão, contagens).

**Não-objetivos (MVP)**
- Motor estatístico avançado (significância, CUPED, bayesiano, sequential testing).
- SSO/SAML, SCIM, billing, workflows de aprovação.
- SDKs para outras linguagens, streaming em tempo real (SSE) — ver pós-MVP.
- Segmentos reutilizáveis, flags dependentes (prerequisites), agendamento.

## 4. Glossário

- **Organization (tenant):** conta cliente. Isola tudo.
- **Project:** agrupa flags de uma aplicação/produto.
- **Environment:** Development, Staging, Production (e custom no futuro) dentro de um projeto.
- **Flag:** chave booleana ou multivariada. Definição é do projeto; configuração é por ambiente.
- **Variant:** valor possível de uma flag (`true/false` ou `"blue"`, `"green"`, números, JSON).
- **Context:** atributos do usuário/entidade avaliada (`userId`, `plan`, `country`...).
- **Rule:** condições + serviço de uma variante ou de um rollout percentual.
- **Bucket:** posição 0–9999 derivada do hash do usuário.
- **Exposure:** momento em que um usuário *viu* uma variante de um experimento.

## 5. Requisitos funcionais por módulo

Prioridade: **P0** = MVP · **P1** = pós-MVP próximo · **P2** = futuro.

### M1 — Autenticação e Autorização
| ID | Requisito | Prio |
|---|---|---|
| AUTH-1 | Registro e login por e-mail/senha | P0 |
| AUTH-2 | Sessão via cookie httpOnly, logout, logout de todas as sessões | P0 |
| AUTH-3 | Convite por e-mail/link para organização com papel definido | P0 |
| AUTH-4 | RBAC: Owner, Admin, Editor, Viewer | P0 |
| AUTH-5 | Alteração de papel e remoção de membros | P0 |
| AUTH-6 | Recuperação de senha, verificação de e-mail | P1 |
| AUTH-7 | 2FA (TOTP), OAuth (Google/GitHub) | P2 |

### M2 — Organizações e Projetos
| ID | Requisito | Prio |
|---|---|---|
| ORG-1 | Criar organização (criador vira Owner); usuário pode pertencer a várias | P0 |
| ORG-2 | Projetos com `key` única na organização | P0 |
| ORG-3 | Ambientes por projeto (Dev/Staging/Prod criados por padrão) | P0 |
| ORG-4 | Configurações da organização (nome, slug) | P0 |
| ORG-5 | Ambientes customizados, ordenação, cor, flag "crítico" (exige Admin) | P1 |
| ORG-6 | Transferência de ownership, exclusão de organização | P1 |

### M3 — Feature Flags
| ID | Requisito | Prio |
|---|---|---|
| FLAG-1 | CRUD de flag: `key` imutável, nome, descrição, tags, tipo (boolean/string/number/json) | P0 |
| FLAG-2 | Variantes (boolean: 2 fixas; multivariada: 2..N) | P0 |
| FLAG-3 | Configuração por ambiente: ligada/desligada, variante "off", fallthrough | P0 |
| FLAG-4 | Ciclo de vida: `active → archived` (soft delete); `deprecated` informativo | P0 |
| FLAG-5 | Histórico de versões da configuração por ambiente + rollback | P1 |
| FLAG-6 | Flags temporárias vs. permanentes, alerta de flag obsoleta | P2 |
| FLAG-7 | Clonar configuração entre ambientes | P1 |

### M4 — Targeting e Avaliação
| ID | Requisito | Prio |
|---|---|---|
| TGT-1 | Targets individuais (lista de `userId` → variante) | P0 |
| TGT-2 | Regras por atributo (`eq, neq, in, notIn, contains, startsWith, endsWith, gt, gte, lt, lte, exists`) | P0 |
| TGT-3 | Múltiplas condições por regra (AND); múltiplas regras com prioridade (primeira que casa vence) | P0 |
| TGT-4 | Serve: variante fixa **ou** rollout percentual entre variantes | P0 |
| TGT-5 | Bucketing determinístico por `bucketBy` (default `userId`) | P0 |
| TGT-6 | Operadores semver/regex/data, segmentos reutilizáveis, prerequisites | P1/P2 |

### M5 — SDK
| ID | Requisito | Prio |
|---|---|---|
| SDK-1 | `createFeatureFlagClient({ apiKey, ... })` + `evaluate`/`variation`/`allFlags` | P0 |
| SDK-2 | Avaliação local (server key) e remota (client-side ID) | P0 |
| SDK-3 | Cache local (memória), polling com ETag, fallback seguro | P0 |
| SDK-4 | Envio assíncrono em lote de exposições/eventos de avaliação e `track()` | P0 |
| SDK-5 | Streaming (SSE), persistência em localStorage (browser) | P1 |
| SDK-6 | Wrapper React (`useFlag`) | P1 |

### M6 — Rollouts graduais
| ID | Requisito | Prio |
|---|---|---|
| ROL-1 | Rollout percentual (0–100%, resolução 0,01%) com monotonicidade | P0 |
| ROL-2 | Rollout multivariante (pesos somam 100%) | P0 |
| ROL-3 | Rollout por etapas agendadas (10→25→50→100) automáticas | P2 (o MVP é manual) |

### M7 — Experimentação
| ID | Requisito | Prio |
|---|---|---|
| EXP-1 | Experimento vinculado a uma flag + ambiente, com ≥2 variantes e alocação de tráfego | P0 |
| EXP-2 | Estados: `draft → running → paused ↔ running → completed` | P0 |
| EXP-3 | Atribuição determinística (salt próprio do experimento) | P0 |
| EXP-4 | Registro de exposição (deduplicado por usuário/experimento) | P0 |
| EXP-5 | Eventos de conversão (`track`) e métrica primária (contagem/taxa de conversão) | P0 |
| EXP-6 | Resultados básicos: usuários expostos, conversões e taxa por variante, uplift | P0 |
| EXP-7 | Significância estatística, métricas múltiplas, exclusão mútua | P2 |
| EXP-8 | Ao concluir: escolher variante vencedora e promovê-la ao fallthrough da flag | P1 |

### M8 — Auditoria
| ID | Requisito | Prio |
|---|---|---|
| AUD-1 | Registrar ator, ação, recurso, timestamp, diff (antes/depois), IP e requestId | P0 |
| AUD-2 | Imutável por operações normais (append-only) | P0 |
| AUD-3 | Listagem filtrável (ator, recurso, ação, período) com paginação | P0 |
| AUD-4 | Exportação, retenção configurável | P2 |

### M9 — Dashboard e Analytics
| ID | Requisito | Prio |
|---|---|---|
| DSH-1 | Cards: total de flags, ativas/inativas (por ambiente), experimentos ativos | P0 |
| DSH-2 | Mudanças recentes (da auditoria) | P0 |
| DSH-3 | Avaliações por flag/variante ao longo do tempo (agregado por hora) | P0 |
| DSH-4 | Distribuição de rollouts (% por flag) | P0 |
| DSH-5 | Flags sem avaliação há N dias (limpeza) | P1 |

## 6. Requisitos não funcionais

| Categoria | Meta |
|---|---|
| Correção | Avaliação 100% determinística; suíte de *test vectors* compartilhada entre API e SDK |
| Latência (avaliação remota) | p95 < 50 ms no servidor com config em cache; p99 < 150 ms |
| Latência (avaliação local no SDK) | < 1 ms por avaliação |
| Propagação de mudanças | ≤ 30 s (polling, MVP); ≤ 5 s (SSE, pós-MVP) |
| Disponibilidade da avaliação | O SDK **nunca** lança por falha de rede: usa cache/fallback |
| Segurança | Ver `SECURITY.md` |
| Escala inicial | ~1k organizações, ~50k flags, ~2k req/s de SDK em instância única horizontalmente escalável |
| Manutenibilidade | TypeScript strict, sem `any`, cobertura alta no motor de avaliação (≥ 95% linhas) |

## 7. Requisitos ausentes identificados (adicionados ao escopo)

O briefing não cobria os itens abaixo; foram incluídos por serem necessários em produção:

1. **Concorrência de edição:** controle otimista (`version` + `If-Match`) na configuração de flags.
2. **Idempotência / dedupe de exposições** e eventos enviados em lote pelo SDK.
3. **Política de limites** (rate limit por IP, por usuário e por SDK key).
4. **Retenção de dados** de eventos (agregação + expiração).
5. **Contrato de erros** e `requestId` para suporte.
6. **Mapeamento de contexto** (quais atributos são enviados ao servidor: privacidade/PII — ver SECURITY).
7. **Slugs/keys** estáveis e regras de naming (`^[a-z0-9][a-z0-9-_]{1,63}$`).
8. **Seed/dev tooling** (dados de exemplo, docker-compose).
9. **Observabilidade mínima** (logs estruturados, health/readiness, métricas básicas).

## 8. Escopo do MVP

**Dentro:** M1 (AUTH-1..5), M2 (ORG-1..4), M3 (FLAG-1..4), M4 (TGT-1..5), M5 (SDK-1..4), M6 (ROL-1..2), M7 (EXP-1..6), M8 (AUD-1..3), M9 (DSH-1..4).

**Pode ser adiado sem comprometer a arquitetura:** recuperação de senha/verificação de e-mail (P1), histórico/rollback visível (a tabela de versões já existe desde o início), SSE, Redis, segmentos, aprovações, ambientes customizados, wrapper React, rollout agendado, significância estatística.

> O desenho de dados e do motor já acomoda os itens adiados, evitando migração dolorosa.

## 9. Métricas de sucesso do produto (internas)

- Tempo para primeira avaliação via SDK (onboarding) < 10 min.
- Taxa de erro de avaliação < 0,1%.
- 100% das mutações em flags/regras/experimentos geram registro de auditoria.
- Zero incidentes de vazamento entre tenants (verificado por testes automatizados de isolamento).

## 10. Dependências e premissas

- Envio de e-mail (convites): no MVP o convite gera **link copiável**; SMTP/provider é pós-MVP (nova dependência → aprovação).
- Um único provedor de hospedagem com PostgreSQL gerenciado.
- Clientes consomem o SDK via npm.
