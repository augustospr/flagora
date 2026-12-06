# System Design

## 1. Diagrama do sistema (MVP)

```mermaid
flowchart TB
  subgraph Customer["Infra do cliente"]
    APP1["Backend do cliente<br/>@flagora/sdk (server)"]
    APP2["Frontend do cliente<br/>@flagora/sdk (browser)"]
  end
  subgraph Flagora["Flagora"]
    LB[Reverse proxy / TLS]
    subgraph API["API (Node/Express) - N instâncias"]
      PANEL["/api/v1 - painel"]
      SDKAPI["/sdk/v1 - SDK"]
      CACHE[("Cache em memória<br/>ruleset por ambiente")]
      JOBS["Jobs in-process<br/>rollup, limpeza"]
    end
    PG[(PostgreSQL)]
    WEB["Painel React (estático/CDN)"]
  end
  APP1 -- "GET /sdk/v1/config (ETag)" --> LB
  APP1 -- "POST /sdk/v1/events (lote)" --> LB
  APP2 -- "POST /sdk/v1/evaluate" --> LB
  WEB -- "cookie session" --> LB
  LB --> PANEL & SDKAPI
  SDKAPI <--> CACHE
  PANEL --> PG
  SDKAPI --> PG
  CACHE -. "miss / version check" .-> PG
  JOBS --> PG
```

*Fase de escala (pós-MVP):* Redis (pub/sub de invalidação, rate limit distribuído) e SSE para streaming de config — ver §7.

## 2. Fluxos principais

### 2.1 Server SDK (avaliação local)
```mermaid
sequenceDiagram
  participant S as Server SDK
  participant A as API /sdk/v1
  participant C as Cache
  participant D as PostgreSQL
  S->>A: GET /config  (Bearer sdk-…, If-None-Match: "v42")
  A->>A: hash(key) -> SdkPrincipal (cache 60s)
  A->>C: get ruleset(envId)
  alt miss
    C->>D: carregar flags+rules do ambiente (1 query agregada)
    D-->>C: ruleset v43
  end
  A-->>S: 200 {version:43, flags:[…]} ou 304
  Note over S: avalia localmente (µs), mantém cache em memória
  S->>A: POST /events (lote a cada 10s: contagens, exposições, conversões)
```

### 2.2 Browser SDK (avaliação remota)
```mermaid
sequenceDiagram
  participant B as Browser SDK
  participant A as API /sdk/v1
  B->>A: POST /evaluate  (X-Client-Id: cid-…, body: {context})
  A->>A: client id -> env; origem ∈ allowlist?
  A->>A: motor.evaluate(ruleset em cache, context) apenas flags clientSideAvailable
  A-->>B: {flags:{key:{value,variant,reason}}, version}
  Note over B: cache em memória/localStorage; refaz ao mudar o contexto
```

## 3. Motor de avaliação

### 3.1 Entradas e saídas
```ts
// Conceitual (será implementado em packages/shared/src/evaluation)
evaluate(flag: CompiledFlag, context: EvaluationContext): EvaluationResult
// EvaluationResult = { variantKey, value, reason: 'OFF' | 'TARGET' | 'RULE' | 'ROLLOUT' | 'FALLTHROUGH' | 'ERROR', ruleId?, experimentId? }
```
Função **pura** (sem I/O, sem relógio, sem aleatoriedade).

### 3.2 Algoritmo (ordem de precedência)
1. Flag `archived` ou configuração do ambiente `enabled = false` → variante **off** (reason `OFF`).
2. **Individual targets:** `context.userId ∈ target.keys` → variante do target (`TARGET`). Têm precedência sobre tudo (permitem "QA sempre vê B" e exclusões de experimentos).
3. **Regras em ordem de `priority`**: primeira regra cujas **todas** as condições casam:
   - `serve.fixed` → variante (`RULE`);
   - `serve.rollout` → bucket entre variantes por peso (`ROLLOUT`).
4. **Experimento ativo** (`running`) no ambiente: se nenhuma regra casou, o experimento **substitui o fallthrough**; o usuário participa se `expBucket < trafficAllocation` → variante do experimento (`EXPERIMENT`). Fora da alocação, segue para o fallthrough.
5. **Fallthrough** (default do ambiente): fixo ou rollout (`FALLTHROUGH`/`ROLLOUT`).
6. Erro (flag inexistente, contexto sem `bucketBy`, tipo inválido) → o **SDK** retorna o *default value* passado pelo chamador (reason `ERROR`), nunca lança.

### 3.3 Condições
`{ attribute, operator, values[], negate? }`. Atributos lidos de `context.attributes[attribute]` (`userId` também disponível como atributo especial `key`). Atributo ausente → condição **falsa** (exceto `negate`/`notIn`/`neq` — semântica explícita documentada e testada: ausente ⇒ `exists=false`; demais operadores ⇒ falso, depois aplica-se `negate`).
Operadores MVP: `eq, neq, in, notIn, contains, startsWith, endsWith, gt, gte, lt, lte, exists`. Comparação numérica só se ambos forem numbers; strings sensíveis a maiúsculas.

### 3.4 Bucketing determinístico
```
bucketKey   = context[rollout.bucketBy ?? 'userId']        # string; obrigatório para rollout
hashInput   = `${flag.salt}:${bucketKey}`
bucket      = murmur3_x86_32(hashInput, seed=0) % 10000    # inteiro 0..9999
```
- **Rollout com pesos** `[{variant:A, weight:2500}, {B, 7500}]` (pesos em 1/100 %, soma = 10000): percorre acumulando; `bucket < acumulado` → variante.
- **Rollout booleano p%:** `weight(true) = p*100`; ordem fixa das variantes (a variante "ligada" ocupa **o início** do intervalo) ⇒ usuários que estão em 10% permanecem em 25% (**monotonicidade**).
- Mudar pesos redistribui apenas fronteiras; mudar `salt` redistribui todos (operação explícita "re-randomizar", registrada em auditoria).
- Sem `bucketBy` no contexto → regra de rollout é **ignorada** (cai para a próxima), reason registrado em debug.
- Para experimentos: `expBucket = murmur3(`${experiment.salt}:${unitKey}`) % 10000`; primeiro decide **participação** (`expBucket < trafficAllocation`), depois a variante usando um **segundo hash** (`salt:variant:key`) para evitar correlação entre "estar no experimento" e "qual variante".

### 3.5 Compilação do ruleset
O backend transforma linhas relacionais em um **ruleset compilado** (JSON, tipos de `shared`): flags do ambiente com variantes, targets, regras ordenadas, rollouts, experimento ativo e `version`. O compilador roda **uma vez por mudança** (ou por miss de cache) — o caminho quente apenas lê objetos em memória.

### 3.6 Paridade
Um arquivo `evaluation-vectors.json` (contexto + flag → resultado esperado, incl. buckets calculados) é executado pela suíte da API e do SDK. Qualquer mudança de algoritmo exige novo `algorithmVersion` e regeneração controlada dos vetores (evita mudança silenciosa de bucketing em produção).

## 4. Local vs remoto vs híbrido

| Critério | Local (server SDK) | Remoto (client SDK) |
|---|---|---|
| Latência | µs após sync | RTT por mudança de contexto |
| Disponibilidade | Funciona com API fora (cache) | Depende da API (cache + fallback) |
| Segurança | Baixa-moderada: ruleset completo (inclui listas de usuários e regras) no servidor do cliente → **chave secreta** | Alta: regras ficam no servidor; só valores |
| Privacidade | Contexto não sai do servidor do cliente | Contexto trafega à plataforma (**não persistido**) |
| Custo da plataforma | Baixo (GET condicional) | Alto (1 request por usuário/sessão) |

**Decisão:** híbrido. Server-side → local. Browser/mobile → remoto, **nunca** receber ruleset (evita vazar targeting/segmentos/IDs de outros usuários).

## 5. SDK (design)

```ts
const client = createFeatureFlagClient({
  apiKey: 'sdk-…' | 'cid-…',        // define o modo automaticamente
  baseUrl?: string,
  pollIntervalMs?: 30_000,
  requestTimeoutMs?: 3_000,
  flushIntervalMs?: 10_000,
  defaults?: Record<string, FlagValue>,   // bootstrap/fallback offline
  onError?: (e: SdkError) => void,
})
await client.ready({ timeoutMs: 2000 })           // opcional
const v = await client.evaluate('new-dashboard', { userId: 'user-123' }, false)  // default como 3º arg
const b = client.variation('new-dashboard', ctx, false)   // síncrono (após ready)
client.track('checkout_completed', ctx, { value: 49.9 })
client.close()
```
- **Ordem de fallback:** valor avaliado → último ruleset em cache → `defaults` → valor padrão do chamador. Nunca lança.
- **Atualização:** polling com `If-None-Match`; backoff exponencial com jitter em erros (máx. 60 s); `ready()` respeita timeout.
- **Eventos:** buffer em memória (limite, ex. 1000), agregação de contagens, flush periódico + `close()`; descarte do mais antigo ao estourar; `keepalive`/`sendBeacon` no browser.
- **Zero dependências**, ESM + CJS, `fetch` nativo (Node ≥ 18), bundle alvo < 10 kB gz.
- **Segurança:** modo browser **recusa** inicializar com chave `sdk-…` (erro explícito) para evitar exposição acidental do segredo.

## 6. Cache, invalidação e propagação

| Camada | Conteúdo | TTL / invalidação |
|---|---|---|
| Cache de principal (API) | hash(SDK key) → principal | 60 s; invalidado em revogação/rotação (local) |
| Cache de ruleset (API) | `envId` → ruleset compilado + `version` | invalida após commit de qualquer mutação do ambiente (mesmo processo) + verificação leve de `config_version` do ambiente a cada ≤ 5 s (multi-instância sem Redis) |
| Cache do SDK | ruleset | atualizado por polling/ETag |
| HTTP | `ETag: "<envId>-<version>"`, `Cache-Control: private, no-cache` | 304 barato |

- **`environments.config_version`** (bigint) é incrementado **na mesma transação** de qualquer mutação que afete o ambiente. É o *único* relógio de invalidação.
- Multi-instância sem Redis: cada instância faz `SELECT id, config_version FROM environments WHERE id = ANY(active_envs)` a cada 5 s (índice PK, trivial) e recarrega os que mudaram. **Propagação ≤ 5 s + 30 s do polling do SDK.**
- Com Redis (pós-MVP): `PUBLISH env:{id}` após commit → invalidação imediata; SSE entrega ao SDK em segundos.
- **Stampede:** *single-flight* por `envId` (promise compartilhada) ao recarregar.

## 7. Escalabilidade horizontal

- API **stateless** (sessões e dados no Postgres) → N instâncias atrás de LB.
- Pontos que impedem escalar além do MVP: rate limit em memória (por instância) e cache sem pub/sub → resolvidos com Redis (portão da Fase 11).
- Postgres: leitura do ruleset é 1 query agregada por ambiente por mudança; escrita de eventos em lote. Réplica de leitura para dashboard se necessário.
- Jobs com `pg_try_advisory_lock` garantem execução única entre instâncias.

## 8. Metas de desempenho

| Operação | Meta | Como atingir |
|---|---|---|
| `GET /sdk/v1/config` (hit, 304) | p95 < 20 ms | cache de principal + ruleset; sem query |
| `POST /sdk/v1/evaluate` | p95 < 50 ms (servidor) | ruleset em memória, motor puro, payload mínimo |
| Avaliação no SDK | < 1 ms | objetos pré-compilados, sem alocação pesada |
| CRUD no painel | p95 < 300 ms | índices, paginação por cursor |
| Ingestão de eventos | 5k eventos/s por instância | lote + upsert agregado |
| Propagação de mudança | ≤ 35 s (MVP), ≤ 5 s (SSE) | §6 |

Validar com teste de carga (autocannon/k6) na Fase 11.

## 9. Concorrência

- Edição de config: `version` otimista (`If-Match`) + `SELECT … FOR UPDATE` dentro da transação → duas escritas simultâneas: uma vence, outra recebe 412.
- Criação de chaves únicas: constraint `UNIQUE` é a fonte da verdade (trata `23505` → 409), nunca "check-then-insert".
- Último owner: verificado dentro de transação com lock da linha da organização.
- Exposições duplicadas: `INSERT … ON CONFLICT DO NOTHING`.
- Experimento `running` único por flag/ambiente: **índice único parcial**.

## 10. Processamento em background (MVP)

| Job | Frequência | Função |
|---|---|---|
| `expireSessionsAndInvites` | 1 h | remove expirados |
| `rollupEvaluationStats` | 5 min | consolida contadores pendentes (se usar tabela *staging*) |
| `retentionEvents` | diário | apaga exposições/conversões/estatísticas além da retenção |
| `refreshEnvVersions` | 5 s | vide §6 |

## 11. Observabilidade mínima

Logs JSON (pino) com `requestId`, `orgId`, `userId`/`sdkKeyId`; `GET /health` (liveness) e `/ready` (checa DB); métricas básicas (latência por rota, taxa de 5xx, idade do cache, tamanho do buffer de eventos) via endpoint interno ou logs. Tracing: fora do MVP.
