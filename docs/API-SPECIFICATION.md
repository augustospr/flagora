# Especificação da API REST (v1)

Todos os schemas vivem em `@flagora/shared` (Zod). Aqui os nomes dos schemas e os campos principais; a definição final é o código.

## 1. Convenções

| Tema | Regra |
|---|---|
| Base | Painel: `/api/v1` · SDK: `/sdk/v1` · Health: `/health`, `/ready` |
| Formato | JSON UTF-8; datas ISO-8601 UTC; IDs UUID; `key`s `kebab/snake` minúsculas |
| Auth painel | Cookie `flagora_sid` (httpOnly, Secure, SameSite=Lax). Mutations exigem `Content-Type: application/json` e `Origin` permitido |
| Auth SDK | `Authorization: Bearer sdk-…` (server) ou `X-Client-Id: cid-…` (client) |
| Tenant | `:orgId` no path; o middleware verifica a *membership* do usuário. Recurso de outro tenant → **404** |
| Sucesso | `200` leitura/atualização · `201` criação (+ `Location`) · `204` sem corpo |
| Envelope | Objeto direto (`{ "flag": {...} }` evitado). Listas: `{ "data": [...], "page": { "nextCursor": "…" \| null, "limit": 50 } }` |
| Paginação | Cursor opaco (keyset): `?limit=50&cursor=…` (limit 1–100, default 50) |
| Ordenação/filtros | `?sort=-createdAt`, `?q=`, `?tag=`, `?lifecycle=` por endpoint |
| Concorrência | Config de flag e experimentos: `ETag: "<version>"` na leitura; `If-Match` **obrigatório** na escrita (`428` se ausente, `412` se divergir) |
| Idempotência | `Idempotency-Key` opcional em `POST` de criação sensível (pós-MVP); eventos do SDK deduplicados por `eventId` |
| Rate limit | Headers `RateLimit-Limit/Remaining/Reset`; `429` com `Retry-After` |
| Correlação | `X-Request-Id` aceito/gerado e devolvido |

### Formato de erro (todos os endpoints)
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Invalid request", "details": [{"path":"body.key","message":"Required"}], "requestId": "01J…" } }
```

### Erros comuns (aplicáveis a todos os endpoints autenticados)
`400 VALIDATION_ERROR` · `401 UNAUTHENTICATED` · `403 FORBIDDEN` (papel insuficiente) · `404 NOT_FOUND` · `429 RATE_LIMITED` · `500 INTERNAL_ERROR`. Abaixo listo apenas os **específicos**.

Papéis: **V**=viewer · **E**=editor · **A**=admin · **O**=owner. “E+” = editor ou superior.

---

## 2. Auth — `/api/v1/auth`

| Método | URL | Objetivo | Auth | Request | Response | Erros específicos |
|---|---|---|---|---|---|---|
| POST | `/auth/register` | Criar usuário (e, opcionalmente, 1ª org) | pública (rate limit forte) | `RegisterBody {email, password(min 12), name, organizationName?}` | `201 {user: UserDto, organization?: OrgDto}` + Set-Cookie | `409 EMAIL_ALREADY_EXISTS` |
| POST | `/auth/login` | Autenticar | pública | `LoginBody {email, password}` | `200 {user: UserDto}` + Set-Cookie | `401 INVALID_CREDENTIALS` (mensagem genérica), `429` |
| POST | `/auth/logout` | Encerrar sessão atual | sessão | — | `204` | — |
| POST | `/auth/logout-all` | Revogar todas as sessões | sessão | — | `204` | — |
| GET | `/auth/me` | Usuário + organizações | sessão | — | `200 {user, memberships:[{organization, role}]}` | `401` |
| POST | `/auth/invitations/accept` | Aceitar convite | sessão | `{token}` | `200 {organization, role}` | `404 INVITATION_NOT_FOUND`, `410 INVITATION_EXPIRED`, `403 EMAIL_MISMATCH` |
| *(P1)* POST | `/auth/password/forgot`, `/auth/password/reset`, `/auth/email/verify` | Recuperação/verificação | pública | … | … | … |

## 3. Organizações e membros — `/api/v1/orgs`

| Método | URL | Objetivo | Papel | Request | Response | Erros específicos |
|---|---|---|---|---|---|---|
| POST | `/orgs` | Criar organização (criador = owner) | sessão | `CreateOrgBody {name, slug}` | `201 OrgDto` | `409 SLUG_TAKEN` |
| GET | `/orgs/:orgId` | Detalhe | V+ | — | `200 OrgDto` | — |
| PATCH | `/orgs/:orgId` | Atualizar nome/configs | O | `UpdateOrgBody {name?}` | `200 OrgDto` | — |
| GET | `/orgs/:orgId/members` | Listar membros | V+ | `?limit&cursor` | `200 List<MemberDto {userId,email,name,role}>` | — |
| PATCH | `/orgs/:orgId/members/:userId` | Alterar papel | A+ | `{role}` | `200 MemberDto` | `403 CANNOT_MODIFY_OWNER`, `409 LAST_OWNER` |
| DELETE | `/orgs/:orgId/members/:userId` | Remover/sair | A+ (ou o próprio) | — | `204` | `409 LAST_OWNER` |
| GET | `/orgs/:orgId/invitations` | Convites pendentes | A+ | — | `200 List<InvitationDto>` | — |
| POST | `/orgs/:orgId/invitations` | Convidar | A+ | `{email, role: admin\|editor\|viewer}` | `201 {invitation, inviteUrl}` (token mostrado **1 vez**) | `409 ALREADY_MEMBER`, `409 INVITATION_PENDING` |
| DELETE | `/orgs/:orgId/invitations/:id` | Revogar convite | A+ | — | `204` | — |

## 4. Projetos e ambientes

| Método | URL | Objetivo | Papel | Request | Response | Erros específicos |
|---|---|---|---|---|---|---|
| GET | `/orgs/:orgId/projects` | Listar | V+ | `?q&limit&cursor` | `200 List<ProjectDto>` | — |
| POST | `/orgs/:orgId/projects` | Criar (cria Dev/Staging/Prod) | A+ | `{key, name, description?}` | `201 ProjectDto {…, environments}` | `409 KEY_ALREADY_EXISTS` |
| GET | `/orgs/:orgId/projects/:projectId` | Detalhe | V+ | — | `200 ProjectDto` | — |
| PATCH | `/orgs/:orgId/projects/:projectId` | Editar | A+ | `{name?, description?}` | `200 ProjectDto` | — |
| DELETE | `/orgs/:orgId/projects/:projectId` | Arquivar | A+ | — | `204` | `409 PROJECT_HAS_RUNNING_EXPERIMENTS` |
| GET | `/orgs/:orgId/projects/:projectId/environments` | Listar | V+ | — | `200 List<EnvironmentDto>` | — |
| POST | `/orgs/:orgId/projects/:projectId/environments` *(P1)* | Criar ambiente custom | A+ | `{key, name, color?, isCritical?}` | `201 EnvironmentDto` | `409 KEY_ALREADY_EXISTS` |
| PATCH | `/orgs/:orgId/projects/:projectId/environments/:envKey` | Editar (nome/cor/crítico) | A+ | `{name?, color?, isCritical?}` | `200 EnvironmentDto` | — |

### SDK keys
| Método | URL | Objetivo | Papel | Request | Response | Erros |
|---|---|---|---|---|---|---|
| GET | `…/environments/:envKey/sdk-keys` | Listar (sem segredo) | A+ | — | `200 List<SdkKeyDto {id,kind,name,prefix,clientId?,createdAt,lastUsedAt,expiresAt,revokedAt}>` | — |
| POST | `…/environments/:envKey/sdk-keys` | Criar | A+ | `{kind: server\|client, name, allowedOrigins?}` | `201 SdkKeyDto & {secret}` (**segredo exibido só aqui**; client retorna `clientId`) | — |
| POST | `…/sdk-keys/:id/rotate` | Rotacionar (nova chave; antiga expira em `graceHours`, default 24) | A+ | `{graceHours?}` | `201 SdkKeyDto & {secret}` | `409 ALREADY_ROTATING` |
| DELETE | `…/sdk-keys/:id` | Revogar imediatamente | A+ | — | `204` | — |

## 5. Feature flags — `/api/v1/orgs/:orgId/projects/:projectId/flags`

| Método | URL | Objetivo | Papel | Request | Response | Erros específicos |
|---|---|---|---|---|---|---|
| GET | `/flags` | Listar | V+ | `?q&tag&lifecycle&env&limit&cursor&sort` | `200 List<FlagSummaryDto {key,name,type,tags,lifecycle,environments:{[envKey]:{enabled}}}>` | — |
| POST | `/flags` | Criar (cria configs nos ambientes, desligadas) | E+ | `CreateFlagBody {key,name,description?,type,variants:[{key,name?,value}],tags?,isTemporary?,clientSideAvailable?}` | `201 FlagDto` (+`Location`) | `409 KEY_ALREADY_EXISTS`, `422 INVALID_VARIANTS` |
| GET | `/flags/:flagKey` | Detalhe (definição + resumo por ambiente) | V+ | — | `200 FlagDto` | — |
| PATCH | `/flags/:flagKey` | Editar metadados (não altera `key`/`type`) | E+ | `{name?,description?,tags?,isTemporary?,clientSideAvailable?,lifecycle?}` | `200 FlagDto` | — |
| PUT | `/flags/:flagKey/variants` | Adicionar/editar/remover variantes | E+ | `{variants:[…]}` | `200 FlagDto` | `409 VARIANT_IN_USE` (referenciada em regra/experimento) |
| DELETE | `/flags/:flagKey` | Arquivar (soft) | E+ | — | `204` | `409 FLAG_HAS_RUNNING_EXPERIMENT` |
| POST | `/flags/:flagKey/restore` | Restaurar arquivada | E+ | — | `200 FlagDto` | — |
| GET | `/flags/:flagKey/environments/:envKey` | Config completa do ambiente | V+ | — | `200 FlagEnvConfigDto` + `ETag` | — |
| PUT | `/flags/:flagKey/environments/:envKey` | Substituir config (enabled, off, fallthrough, targets, rules) | E+ (A+ se `is_critical`, P1) | `UpdateFlagEnvConfigBody` + **`If-Match`** | `200 FlagEnvConfigDto` + novo `ETag` | `412 VERSION_MISMATCH`, `428 IF_MATCH_REQUIRED`, `422 INVALID_RULE` / `ROLLOUT_WEIGHTS_INVALID` / `TARGET_CONFLICT` |
| PATCH | `/flags/:flagKey/environments/:envKey/toggle` | Ligar/desligar rápido | E+ | `{enabled}` + `If-Match` | `200 FlagEnvConfigDto` | `412`, `428` |
| PATCH | `/flags/:flagKey/environments/:envKey/rollout` | Ajustar % do rollout do fallthrough | E+ | `{percentage: 0..100}` (ou `weights`) + `If-Match` | `200 FlagEnvConfigDto` | `412`, `422 ROLLOUT_NOT_APPLICABLE` |
| GET | `/flags/:flagKey/environments/:envKey/versions` | Histórico | V+ | `?limit&cursor` | `200 List<ConfigVersionDto {version,changedBy,changedAt,note}>` | — |
| POST | `/flags/:flagKey/environments/:envKey/versions/:version/rollback` *(P1)* | Reverter | E+ | `{note?}` + `If-Match` | `200 FlagEnvConfigDto` | `412` |
| POST | `/flags/:flagKey/environments/:envKey/evaluate-preview` | Simular avaliação com um contexto (sem gravar) | V+ | `{context}` | `200 {value, variantKey, reason, ruleId?}` | — |

**`UpdateFlagEnvConfigBody` (esboço):**
```ts
{
  enabled: boolean,
  offVariantKey: string,
  fallthrough: { type: 'fixed', variantKey } | { type: 'rollout', bucketBy?: string, weights: {variantKey, weight}[] /* soma 10000 */ },
  targets: { variantKey: string, keys: string[] }[],
  rules: { id?: uuid, name?: string,
           conditions: { attribute, operator, values: (string|number|boolean)[], negate?: boolean }[],
           serve: /* fixed | rollout, como acima */ }[],   // ordem do array = prioridade
  note?: string
}
```

## 6. Experimentos — `/api/v1/orgs/:orgId/projects/:projectId/experiments`

| Método | URL | Objetivo | Papel | Request | Response | Erros específicos |
|---|---|---|---|---|---|---|
| GET | `/experiments` | Listar | V+ | `?status&flag&env&limit&cursor` | `200 List<ExperimentSummaryDto>` | — |
| POST | `/experiments` | Criar (draft) | E+ | `{key,name,hypothesis?,flagKey,envKey,trafficAllocation(0..10000),variants:[{variantKey,weight,isControl}],primaryMetricKey}` | `201 ExperimentDto` | `409 KEY_ALREADY_EXISTS`, `409 EXPERIMENT_ALREADY_ACTIVE`, `422 INVALID_ALLOCATION` |
| GET | `/experiments/:expKey` | Detalhe | V+ | — | `200 ExperimentDto` + `ETag` | — |
| PATCH | `/experiments/:expKey` | Editar (draft: tudo; running: só nome/hipótese) | E+ | parcial + `If-Match` | `200 ExperimentDto` | `409 EXPERIMENT_LOCKED`, `412` |
| POST | `/experiments/:expKey/start` | draft→running | E+ | `If-Match` | `200 ExperimentDto` | `409 INVALID_TRANSITION`, `409 EXPERIMENT_ALREADY_ACTIVE`, `409 FLAG_DISABLED` |
| POST | `/experiments/:expKey/pause` | running→paused | E+ | `If-Match` | `200` | `409 INVALID_TRANSITION` |
| POST | `/experiments/:expKey/resume` | paused→running | E+ | `If-Match` | `200` | `409 INVALID_TRANSITION` |
| POST | `/experiments/:expKey/complete` | →completed (opcional `winnerVariantKey`, `promoteWinner`) | E+ | `{winnerVariantKey?, promoteWinner?}` + `If-Match` | `200 ExperimentDto` | `409 INVALID_TRANSITION` |
| GET | `/experiments/:expKey/results` | Resultados básicos | V+ | `?from&to` | `200 {variants:[{key,exposures,conversions,conversionRate,uplift?}], disclaimer}` | — |
| DELETE | `/experiments/:expKey` | Arquivar | E+ | — | `204` | `409 EXPERIMENT_RUNNING` |

Transições válidas: `draft→running → paused ↔ running → completed → archived`; `draft→archived`.

## 7. Auditoria e dashboard

| Método | URL | Objetivo | Papel | Request | Response | Erros |
|---|---|---|---|---|---|---|
| GET | `/orgs/:orgId/audit-logs` | Listar (read-only) | A+ (V+ em recursos de flags — configurável) | `?actorId&action&resourceType&resourceId&projectId&envKey&from&to&limit&cursor` | `200 List<AuditLogDto {id,actor,action,resource,changes,createdAt,metadata}>` | `400` filtros inválidos |
| GET | `/orgs/:orgId/audit-logs/:id` | Detalhe | A+ | — | `200 AuditLogDto` | — |
| GET | `/orgs/:orgId/projects/:projectId/dashboard/summary` | Contagens | V+ | `?envKey` | `200 {flags:{total,active,archived,enabledInEnv},experiments:{running,draft,completed},evaluations24h}` | — |
| GET | `/orgs/:orgId/projects/:projectId/dashboard/evaluations` | Série temporal | V+ | `?envKey&flagKey?&from&to&granularity=hour\|day` | `200 {points:[{t,total,byVariant:{…}}]}` | `400` intervalo > 30 d |
| GET | `/orgs/:orgId/projects/:projectId/dashboard/rollouts` | Distribuição de rollouts | V+ | `?envKey` | `200 {items:[{flagKey,type,percentage?,weights?}]}` | — |
| GET | `/orgs/:orgId/projects/:projectId/dashboard/recent-changes` | Últimas N mudanças | V+ | `?limit` | `200 List<AuditLogDto>` | — |

Não existem `PUT/PATCH/DELETE` em auditoria (imutável).

## 8. SDK — `/sdk/v1`

| Método | URL | Objetivo | Auth | Request | Response | Erros específicos |
|---|---|---|---|---|---|---|
| GET | `/sdk/v1/config` | Ruleset completo do ambiente (avaliação local) | **Server key** | header `If-None-Match` | `200 CompiledRuleset {version, algorithmVersion, flags:[CompiledFlag]}` + `ETag`; `304` | `401 INVALID_SDK_KEY`, `403 CLIENT_KEY_NOT_ALLOWED` |
| POST | `/sdk/v1/evaluate` | Avaliar todas as flags client-side para um contexto | **Client ID** (ou server key) | `{context:{userId, attributes?}, flagKeys?: string[]}` | `200 {version, flags:{[key]:{value,variant,reason}}}` | `401`, `403 ORIGIN_NOT_ALLOWED`, `400 CONTEXT_TOO_LARGE`, `429` |
| POST | `/sdk/v1/evaluate/:flagKey` | Avaliar uma flag | idem | `{context}` | `200 {value,variant,reason}` | `404 FLAG_NOT_FOUND` (ou não client-side) |
| POST | `/sdk/v1/events` | Lote de eventos | Server key **ou** Client ID | `{events:[{type:'evaluation_summary',flagKey,variantKey,count,windowStart}|{type:'exposure',experimentKey,variantKey,unitKey,eventId,timestamp}|{type:'track',eventKey,unitKey,value?,eventId,timestamp}]}` (≤ 500 eventos / 256 kB) | `202 {accepted, rejected}` | `413`, `400`, `429` |
| GET | `/sdk/v1/health` | Verificação de conectividade | qualquer chave | — | `200 {status:'ok', time}` | — |

- `CompiledRuleset`/`CompiledFlag` definidos em `shared/evaluation` (inclui `salt`, variantes, targets, regras, experimento ativo).
- Contexto: `userId` (string ≤ 256), até 50 atributos, valores primitivos ≤ 1 kB; **não persistido**.
- Respostas de erro do SDK nunca revelam se a flag existe para chaves sem permissão.

## 9. Health

`GET /health` → `200 {status:"ok"}` (liveness). `GET /ready` → verifica Postgres (`503` se indisponível).

## 10. Versionamento e evolução

- Mudanças **aditivas** (campos novos opcionais) não mudam a versão; clientes ignoram campos desconhecidos.
- Mudanças incompatíveis → `/api/v2` e `/sdk/v2`, com `v1` mantida por ≥ 12 meses; `algorithmVersion` do ruleset permite que SDKs antigos recusem rulesets que não entendem (fallback seguro).
- Deprecação sinalizada por header `Deprecation`/`Sunset`.
