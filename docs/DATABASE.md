# Modelo de Dados (PostgreSQL 16)

## 1. Princípios

1. **UUIDv7** como PK (geração na aplicação); `bigint identity` apenas para tabelas de evento de alto volume.
2. **`organization_id` em toda tabela de tenant** (denormalizado) + **FKs compostas** `(organization_id, id)` → o banco impede que uma linha do tenant A referencie linha do tenant B.
3. `timestamptz` sempre (UTC). `created_at`/`updated_at` nas entidades mutáveis.
4. Enumerações como `text` + `CHECK` (migração mais simples que `ENUM` nativo).
5. Regras/condições/estratégias de serving em **JSONB** validado por Zod na escrita (sempre lidas/escritas como unidade com a configuração; sem necessidade de consultas relacionais sobre elas).
6. Soft delete (`archived_at`/`deleted_at`) para entidades referenciadas por auditoria/experimentos.
7. `citext` para e-mail (extensão `citext`).

## 2. Diagrama ER

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : has
  USERS ||--o{ ORGANIZATION_MEMBERS : joins
  ORGANIZATIONS ||--o{ ORGANIZATION_MEMBERS : has
  ORGANIZATIONS ||--o{ INVITATIONS : issues
  ORGANIZATIONS ||--o{ PROJECTS : owns
  PROJECTS ||--o{ ENVIRONMENTS : has
  PROJECTS ||--o{ FLAGS : has
  FLAGS ||--o{ FLAG_VARIANTS : defines
  FLAGS ||--o{ FLAG_ENVIRONMENT_CONFIGS : "configured per env"
  ENVIRONMENTS ||--o{ FLAG_ENVIRONMENT_CONFIGS : configures
  FLAG_ENVIRONMENT_CONFIGS ||--o{ FLAG_RULES : "ordered rules"
  FLAG_ENVIRONMENT_CONFIGS ||--o{ FLAG_TARGETS : "individual targets"
  FLAG_ENVIRONMENT_CONFIGS ||--o{ FLAG_CONFIG_VERSIONS : "history"
  FLAG_VARIANTS ||--o{ FLAG_TARGETS : served
  ENVIRONMENTS ||--o{ SDK_KEYS : "scoped"
  FLAGS ||--o{ EXPERIMENTS : "tested by"
  ENVIRONMENTS ||--o{ EXPERIMENTS : "runs in"
  EXPERIMENTS ||--o{ EXPERIMENT_VARIANTS : allocates
  FLAG_VARIANTS ||--o{ EXPERIMENT_VARIANTS : maps
  EXPERIMENTS ||--o{ EXPERIMENT_EXPOSURES : records
  ENVIRONMENTS ||--o{ CONVERSION_EVENTS : receives
  FLAGS ||--o{ FLAG_EVALUATION_STATS : aggregates
  ORGANIZATIONS ||--o{ AUDIT_LOGS : "append-only"

  USERS { uuid id PK
    citext email UK
    text password_hash
    text name
    timestamptz email_verified_at }
  SESSIONS { uuid id PK
    uuid user_id FK
    bytea token_hash UK
    timestamptz expires_at
    timestamptz absolute_expires_at
    timestamptz revoked_at }
  ORGANIZATIONS { uuid id PK
    text name
    text slug UK
    timestamptz deleted_at }
  ORGANIZATION_MEMBERS { uuid organization_id PK
    uuid user_id PK
    text role }
  INVITATIONS { uuid id PK
    uuid organization_id FK
    citext email
    text role
    bytea token_hash UK
    timestamptz expires_at
    timestamptz accepted_at }
  PROJECTS { uuid id PK
    uuid organization_id FK
    text key
    text name
    timestamptz archived_at }
  ENVIRONMENTS { uuid id PK
    uuid organization_id FK
    uuid project_id FK
    text key
    text name
    bool is_critical
    bigint config_version }
  SDK_KEYS { uuid id PK
    uuid organization_id FK
    uuid environment_id FK
    text kind
    text key_prefix
    bytea key_hash UK
    text client_id UK
    text[] allowed_origins
    timestamptz revoked_at
    timestamptz expires_at }
  FLAGS { uuid id PK
    uuid organization_id FK
    uuid project_id FK
    text key
    text name
    text value_type
    text lifecycle
    bool client_side_available
    text salt }
  FLAG_VARIANTS { uuid id PK
    uuid flag_id FK
    text key
    jsonb value
    int sort_order }
  FLAG_ENVIRONMENT_CONFIGS { uuid id PK
    uuid flag_id FK
    uuid environment_id FK
    bool enabled
    uuid off_variant_id FK
    jsonb fallthrough
    int version }
  FLAG_RULES { uuid id PK
    uuid config_id FK
    int priority
    jsonb conditions
    jsonb serve
    text bucket_by }
  FLAG_TARGETS { uuid id PK
    uuid config_id FK
    uuid variant_id FK
    text[] unit_keys }
  FLAG_CONFIG_VERSIONS { uuid id PK
    uuid config_id FK
    int version
    jsonb snapshot
    uuid changed_by }
  EXPERIMENTS { uuid id PK
    uuid organization_id FK
    uuid flag_id FK
    uuid environment_id FK
    text key
    text status
    int traffic_allocation
    text salt
    text primary_metric_key }
  EXPERIMENT_VARIANTS { uuid id PK
    uuid experiment_id FK
    uuid flag_variant_id FK
    int weight
    bool is_control }
  EXPERIMENT_EXPOSURES { uuid experiment_id PK
    text unit_key PK
    uuid variant_id
    timestamptz first_exposed_at }
  CONVERSION_EVENTS { bigint id PK
    uuid environment_id
    text event_key
    text unit_key
    numeric value
    timestamptz occurred_at }
  FLAG_EVALUATION_STATS { uuid environment_id PK
    uuid flag_id PK
    text variant_key PK
    timestamptz bucket_hour PK
    bigint count }
  AUDIT_LOGS { uuid id PK
    uuid organization_id
    text actor_type
    uuid actor_id
    text action
    text resource_type
    uuid resource_id
    jsonb changes
    timestamptz created_at }
```

## 3. DDL de referência (resumo; a migration final será escrita na Fase 2)

```sql
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE users (
  id uuid PRIMARY KEY,
  email citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name text NOT NULL,
  email_verified_at timestamptz,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,                 -- SHA-256 do token
  ip inet, user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,                  -- deslizante
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_user_idx ON sessions(user_id) WHERE revoked_at IS NULL;

CREATE TABLE organizations (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,47}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE organization_members (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','admin','editor','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX org_members_user_idx ON organization_members(user_id);

CREATE TABLE invitations (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email citext NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','editor','viewer')),
  token_hash bytea NOT NULL UNIQUE,
  invited_by uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz, revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX invitations_pending_uq ON invitations(organization_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE projects (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9-_]{1,63}$'),
  name text NOT NULL, description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (organization_id, key),
  UNIQUE (organization_id, id)                      -- alvo das FKs compostas
);

CREATE TABLE environments (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  key text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9-_]{1,63}$'),
  name text NOT NULL, color text, sort_order int NOT NULL DEFAULT 0,
  is_critical boolean NOT NULL DEFAULT false,
  config_version bigint NOT NULL DEFAULT 1,         -- relógio de invalidação
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, key),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE sdk_keys (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('server','client')),
  name text NOT NULL,
  key_prefix text,                                  -- ex.: "sdk-a1b2" (exibição)
  key_hash bytea UNIQUE,                            -- SHA-256 do segredo (só server)
  client_id text UNIQUE,                            -- público (só client)
  allowed_origins text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  expires_at timestamptz,                           -- grace period em rotação
  revoked_at timestamptz,
  CHECK ((kind='server' AND key_hash IS NOT NULL AND client_id IS NULL)
      OR (kind='client' AND client_id IS NOT NULL AND key_hash IS NULL)),
  FOREIGN KEY (organization_id, environment_id) REFERENCES environments (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX sdk_keys_env_idx ON sdk_keys(environment_id) WHERE revoked_at IS NULL;

CREATE TABLE flags (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  key text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9-_.]{1,63}$'),
  name text NOT NULL, description text,
  value_type text NOT NULL CHECK (value_type IN ('boolean','string','number','json')),
  tags text[] NOT NULL DEFAULT '{}',
  lifecycle text NOT NULL DEFAULT 'active' CHECK (lifecycle IN ('active','deprecated','archived')),
  is_temporary boolean NOT NULL DEFAULT true,
  client_side_available boolean NOT NULL DEFAULT false,
  salt text NOT NULL,                               -- imutável; base do bucketing
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (project_id, key),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX flags_project_list_idx ON flags(project_id, lifecycle, created_at DESC);
CREATE INDEX flags_tags_gin ON flags USING gin(tags);
-- busca por nome/key: pg_trgm (extensão padrão do Postgres) em fase posterior

CREATE TABLE flag_variants (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  flag_id uuid NOT NULL,
  key text NOT NULL,
  name text, value jsonb NOT NULL, sort_order int NOT NULL,
  UNIQUE (flag_id, key),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, flag_id) REFERENCES flags (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE flag_environment_configs (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  flag_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  off_variant_id uuid NOT NULL,
  fallthrough jsonb NOT NULL,                       -- {type:'fixed',variantId} | {type:'rollout',weights:[...]}
  version integer NOT NULL DEFAULT 1,               -- concorrência otimista
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (flag_id, environment_id),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, flag_id) REFERENCES flags (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, environment_id) REFERENCES environments (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, off_variant_id) REFERENCES flag_variants (organization_id, id)
);
CREATE INDEX flag_env_cfg_env_idx ON flag_environment_configs(environment_id);

CREATE TABLE flag_rules (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  config_id uuid NOT NULL,
  priority integer NOT NULL,
  name text,
  conditions jsonb NOT NULL,                        -- [{attribute,operator,values,negate}]
  serve jsonb NOT NULL,                             -- {type:'fixed',variantId}|{type:'rollout',weights:[{variantId,weight}]}
  bucket_by text NOT NULL DEFAULT 'userId',
  UNIQUE (config_id, priority) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (organization_id, config_id) REFERENCES flag_environment_configs (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE flag_targets (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  config_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  unit_keys text[] NOT NULL,
  UNIQUE (config_id, variant_id),
  FOREIGN KEY (organization_id, config_id) REFERENCES flag_environment_configs (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, variant_id) REFERENCES flag_variants (organization_id, id)
);
-- Invariante (aplicação + teste): um unit_key aparece em no máximo 1 target por config.

CREATE TABLE flag_config_versions (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  config_id uuid NOT NULL,
  version integer NOT NULL,
  snapshot jsonb NOT NULL,                          -- enabled, off, fallthrough, rules, targets
  changed_by uuid REFERENCES users(id),
  change_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (config_id, version),
  FOREIGN KEY (organization_id, config_id) REFERENCES flag_environment_configs (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE experiments (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  flag_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  key text NOT NULL, name text NOT NULL, hypothesis text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','running','paused','completed','archived')),
  traffic_allocation integer NOT NULL CHECK (traffic_allocation BETWEEN 0 AND 10000),
  salt text NOT NULL,
  primary_metric_key text NOT NULL,
  winner_variant_id uuid,
  started_at timestamptz, ended_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (project_id, key),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, flag_id) REFERENCES flags (organization_id, id),
  FOREIGN KEY (organization_id, environment_id) REFERENCES environments (organization_id, id)
);
-- no máximo 1 experimento ativo por flag/ambiente
CREATE UNIQUE INDEX experiments_active_uq ON experiments(flag_id, environment_id)
  WHERE status IN ('running','paused');

CREATE TABLE experiment_variants (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  flag_variant_id uuid NOT NULL,
  weight integer NOT NULL CHECK (weight BETWEEN 0 AND 10000),  -- soma = 10000 (app)
  is_control boolean NOT NULL DEFAULT false,
  UNIQUE (experiment_id, flag_variant_id),
  FOREIGN KEY (organization_id, experiment_id) REFERENCES experiments (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, flag_variant_id) REFERENCES flag_variants (organization_id, id)
);
CREATE UNIQUE INDEX experiment_control_uq ON experiment_variants(experiment_id) WHERE is_control;

CREATE TABLE experiment_exposures (
  experiment_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  unit_key text NOT NULL,
  variant_id uuid NOT NULL,                         -- experiment_variants.id
  first_exposed_at timestamptz NOT NULL,
  PRIMARY KEY (experiment_id, unit_key),            -- dedupe natural
  FOREIGN KEY (organization_id, experiment_id) REFERENCES experiments (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE conversion_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  event_key text NOT NULL,
  unit_key text NOT NULL,
  value numeric,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES environments (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX conversion_lookup_idx ON conversion_events(environment_id, event_key, unit_key, occurred_at);

CREATE TABLE flag_evaluation_stats (
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  flag_id uuid NOT NULL,
  variant_key text NOT NULL,                        -- inclui '__default' para fallback/erro
  bucket_hour timestamptz NOT NULL,
  count bigint NOT NULL,
  PRIMARY KEY (environment_id, flag_id, variant_key, bucket_hour)
);
CREATE INDEX eval_stats_time_idx ON flag_evaluation_stats(organization_id, bucket_hour);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('user','sdk_key','system')),
  actor_id uuid, actor_label text NOT NULL,         -- snapshot do e-mail/nome
  action text NOT NULL,                             -- ex.: 'flag.updated'
  resource_type text NOT NULL, resource_id uuid, resource_label text,
  project_id uuid, environment_id uuid,
  changes jsonb,                                    -- {before, after} (segredos removidos)
  metadata jsonb NOT NULL DEFAULT '{}',             -- requestId, ip, userAgent
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_org_time_idx ON audit_logs(organization_id, created_at DESC, id DESC);
CREATE INDEX audit_resource_idx ON audit_logs(organization_id, resource_type, resource_id, created_at DESC);
CREATE INDEX audit_actor_idx ON audit_logs(organization_id, actor_id, created_at DESC);

-- Imutabilidade
CREATE FUNCTION audit_logs_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_immutable();
-- Em produção: o role da aplicação recebe apenas INSERT, SELECT em audit_logs.
```

## 4. Isolamento de tenant no banco

| Mecanismo | O que garante |
|---|---|
| `organization_id` NOT NULL em tabelas de tenant | Todo registro pertence a um tenant |
| FKs compostas `(organization_id, X_id)` | Impossível ligar entidades de tenants diferentes |
| Repositórios com `organizationId` obrigatório | Consultas sempre filtradas |
| Testes automáticos de isolamento | Varredura de todos os endpoints com usuário de outra org (esperado 404) |
| RLS (Fase 11) | Defesa em profundidade: `USING (organization_id = current_setting('app.org_id')::uuid)` |

## 5. Histórico / versionamento

| Entidade | Estratégia |
|---|---|
| **Configuração de flag por ambiente** (enabled, off, fallthrough, regras, targets) | **Snapshot completo** em `flag_config_versions` a cada mutação (+ `version` inteiro). Habilita histórico e rollback |
| Definição da flag e variantes | Sem tabela de histórico; coberta pelo `audit_logs.changes` (before/after) |
| Experimentos | Máquina de estados; transições em `audit_logs`; parâmetros críticos (variantes/alocação) **imutáveis após `running`** (evita invalidar resultados) |
| Membros/papéis | Auditoria |
| SDK keys | Nunca atualizadas (só revogadas/expiradas) + auditoria |
| Audit logs | Append-only |

## 6. Padrões de consulta críticos e índices

| Consulta | Índice/estratégia |
|---|---|
| Compilar ruleset do ambiente | `flag_environment_configs(environment_id)` + joins por `config_id`; 1 query agregada com `jsonb_agg` ou 3 queries em paralelo |
| Autenticar SDK key | `UNIQUE(key_hash)` / `UNIQUE(client_id)` → lookup O(log n) + cache |
| Listagem de flags (filtros/cursor) | `(project_id, lifecycle, created_at DESC)` + keyset `(created_at, id)` |
| Linha do tempo de auditoria | `(organization_id, created_at DESC, id DESC)` keyset |
| Resultados de experimento | `experiment_exposures` PK + `conversion_events(environment_id, event_key, unit_key, occurred_at)` |
| Dashboard de avaliações | `flag_evaluation_stats` PK + `(organization_id, bucket_hour)` |

## 7. Gargalos potenciais e mitigação

1. **`conversion_events` / `experiment_exposures` crescem rápido** → retenção, particionamento mensal (nativo do Postgres) quando > ~100 M linhas; agregação periódica dos resultados de experimentos concluídos.
2. **`audit_logs`** → particionar por mês; índices parciais; arquivamento.
3. **Upsert quente em `flag_evaluation_stats`** (muitas instâncias/SDKs atualizando as mesmas linhas) → lote por request, ordenar chaves para evitar deadlock, bucket horário (baixa contenção).
4. **`UPDATE environments SET config_version = config_version + 1`** serializa mutações no mesmo ambiente → aceitável (escritas humanas e raras); documenta-se que é um *lock* intencional.
5. **Arrays/JSONB grandes** (`unit_keys` com dezenas de milhares) → limite aplicativo (ex.: 10 000 por target) e, se necessário, tabela `flag_target_keys` normalizada.
6. **Conexões**: pool por instância (`max` 10–20); evitar transações longas no caminho do SDK.

## 8. Hospedagem (Supabase) e migrations

O schema é Postgres puro e portável. Se o banco de dev/produção for Supabase (TD-15): usar conexão direta ou pooler em modo *session* para a API e jobs (advisory locks, `SET LOCAL`); manter as tabelas fora do schema exposto pela Data API; **todas** as mudanças de schema via migrations do repositório (nunca pelo painel/MCP), para evitar *drift*.

## 9. Migrations e seeds

- Migrations ordenadas e imutáveis após merge (`0001_init.sql`, …), executadas por Kysely migrator; rollback = nova migration.
- Seed de desenvolvimento: 1 org, 1 projeto, 3 ambientes, flags de exemplo, usuários por papel.
- Postgres de teste em container (docker-compose), schema recriado por *template database* para testes rápidos.
