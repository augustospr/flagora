# Arquitetura de Segurança

## 1. Modelo de ameaças (resumo)

| Ativo | Ameaça principal | Controle-chave |
|---|---|---|
| Contas de usuário | Credential stuffing, força bruta, roubo de sessão | scrypt, rate limit, cookie httpOnly, revogação de sessões |
| Dados de tenant | Acesso cruzado entre organizações (IDOR) | `organizationId` obrigatório, FKs compostas, 404, testes de isolamento, RLS (Fase 11) |
| Server SDK keys | Vazamento/uso indevido | hash no banco, exibição única, rotação, escopo por ambiente, prefixo detectável |
| Regras de targeting | Exposição a terceiros | ruleset só para server key; browser só recebe valores |
| Integridade das flags | Alteração não autorizada, corrida de escritas | RBAC, `If-Match`, auditoria imutável |
| Disponibilidade | Abuso do endpoint público de avaliação | rate limit, limites de payload, cache |

## 2. Autenticação (painel)

- **Senhas:** mínimo 12 caracteres; sem regras de composição obrigatória (NIST 800-63B); bloqueio de senhas triviais (lista curta embutida); `scrypt` (N=2^15, r=8, p=1), salt único, formato versionado; verificação com `timingSafeEqual`; *re-hash* transparente se parâmetros mudarem.
- **Sessão:** token aleatório de 32 bytes (`crypto.randomBytes`) → no banco só `SHA-256(token)`. Cookie `__Host-flagora_sid` (`httpOnly`, `Secure`, `SameSite=Lax`, `Path=/`). Expiração deslizante (7 d) e absoluta (30 d). **Rotação do ID no login.** Logout e logout-all revogam no servidor.
- **Anti-enumeração:** login/registro/recuperação retornam mensagens genéricas e tempo aproximadamente constante (hash fictício quando o e-mail não existe).
- **Força bruta:** limite por IP **e** por e-mail (ex.: 5 falhas/15 min → atraso/429). Registro de tentativas na auditoria de segurança.
- **CSRF:** `SameSite=Lax` + validação de `Origin`/`Referer` em métodos não-seguros + exigência de `Content-Type: application/json` (impede formulários cross-site) + CORS restrito com `credentials`. Sem GET com efeito colateral.
- **Pós-MVP:** verificação de e-mail, recuperação de senha com token de uso único (hash + expiração 30 min), TOTP, OAuth.

## 3. Autorização e RBAC

- Papéis por organização (owner/admin/editor/viewer) → permissões `recurso:ação` (mapa único em `shared`).
- **Deny by default:** toda rota declara `authorize(permission)`; teste automatizado percorre o roteador e **falha** se alguma rota autenticada não declarar permissão.
- Enforcement em 3 camadas (rota, use case, repositório) — ver ARCHITECTURE §7.
- Regras de integridade: último owner não pode sair/ser rebaixado; admin não altera owners; ninguém se promove acima do próprio papel; mudanças de papel exigem revalidação **na transação**.
- Papel é lido do banco a cada request (ou cache curto < 30 s com invalidação) — remoção de membro tem efeito imediato.

## 4. Isolamento multi-tenant

1. Tenant vem **do path + membership verificada**, nunca de corpo/query/header controlados pelo cliente.
2. Repositórios exigem `organizationId` na assinatura; consultas por ID sempre `WHERE id = $1 AND organization_id = $2`.
3. FKs compostas impedem referências cruzadas no nível do banco.
4. Respostas 404 (não 403) para recursos de outros tenants.
5. Cache: chaves **sempre** prefixadas com `orgId`/`envId`.
6. Logs e auditoria carregam `organizationId`.
7. **Teste de isolamento por contrato:** para cada rota com `:orgId`/IDs, criar recursos na org A e requisitar com usuário da org B ⇒ 404; incluído como *gate* de CI.
8. **Fase 11:** RLS com `app.org_id` por transação (role da aplicação sem `BYPASSRLS`).

## 5. SDK keys: segredo vs. identificador público

| | **Server SDK key** | **Client-side ID** |
|---|---|---|
| Formato | `sdk-<env>-<32 bytes base64url>` | `cid-<16 bytes base64url>` |
| Natureza | **Segredo** | **Público** (vai para o bundle do browser) |
| Onde usar | Backend do cliente apenas | Browser / mobile |
| Acesso | `GET /sdk/v1/config` (ruleset), `/evaluate`, `/events` | `/evaluate`, `/events` (eventos limitados) |
| Armazenamento | `SHA-256(key)` (chave de alta entropia → hash rápido é adequado); prefixo de 8 chars para exibição | texto puro (não é segredo) |
| Escopo | 1 ambiente de 1 projeto de 1 org | idem |
| Mitigações | rotação, revogação, `last_used_at`, alerta de uso anômalo (P1) | allowlist de origens (CORS por chave), rate limit agressivo, só flags `clientSideAvailable`, nunca regras |

Regras:
- O segredo aparece **uma única vez** na criação/rotação; não há endpoint que o recupere.
- **Rotação:** cria nova chave e define `expires_at` na antiga (grace configurável) → zero downtime; revogação imediata disponível.
- O SDK **recusa** iniciar em ambiente de browser com chave `sdk-…` (heurística `typeof window !== 'undefined'`) com erro claro.
- Prefixo `sdk-` facilita *secret scanning* (GitHub secret scanning custom pattern) e detecção em logs.
- Comparação em tempo constante após lookup por hash; falhas de chave → 401 genérico.
- Chave **não** vai em query string (evita vazamento em logs/proxies).
- O ambiente vem **da chave**; qualquer parâmetro `environment` do cliente é ignorado/validado como asserção.

### Proteção contra avaliação não autorizada
- Sem chave válida ⇒ 401; chave revogada/expirada ⇒ 401.
- Client ID só avalia flags marcadas `clientSideAvailable` do seu ambiente; demais ⇒ resposta como se não existissem.
- **Aviso explícito na UI:** tudo que é client-side é visível ao usuário final (valores da flag); não colocar segredos em valores/JSON de flags client-side.
- Limites: contexto ≤ 50 atributos/16 kB; ≤ 100 flags por resposta; ≤ 500 eventos por lote.

## 6. Rate limiting

| Alvo | Limite inicial (ajustável) | Chave |
|---|---|---|
| `/auth/login`, `/auth/register` | 10/min/IP e 5 falhas/15 min/e-mail | IP, e-mail |
| API do painel | 300/min/usuário | userId |
| `/sdk/v1/config` | 60/min/chave (304 é barato) | key id |
| `/sdk/v1/evaluate` (client ID) | 600/min/IP e 6000/min/chave | IP, client id |
| `/sdk/v1/events` | 120/min/chave | key id |

MVP: `express-rate-limit` com store em memória (por instância, 🔶 dependência). Fase 11: store distribuído (Redis). Resposta 429 com `Retry-After`. Atrás de proxy: `trust proxy` configurado corretamente (evita falsificar IP via `X-Forwarded-For`).

## 7. Validação de entrada

- Zod em **todo** body/query/params; `strict()` para rejeitar campos desconhecidos em mutações; limites de tamanho (strings, arrays, profundidade de JSON).
- `express.json({ limit: '256kb' })`; limites específicos para eventos.
- SQL: apenas queries parametrizadas via Kysely; **proibido** concatenar strings em SQL (regra de revisão + lint).
- Regras/condições: validação semântica de domínio (operadores permitidos, regex **fora do MVP** para evitar ReDoS; se entrar, usar limite de tamanho e timeout/engine segura).
- Chaves (`key`) com regex restritiva; normalização Unicode para evitar *homoglyphs* em slugs.
- Contexto de avaliação: tipos primitivos; descartar chaves `__proto__`, `constructor`, `prototype` (prototype pollution).

## 8. CORS, cabeçalhos e transporte

- **Painel/API `/api/v1`:** CORS com allowlist exata (`CORS_ALLOWED_ORIGINS`), `credentials: true`, sem `*`.
- **`/sdk/v1`:** `Access-Control-Allow-Origin` dinâmico = origem presente em `allowed_origins` da chave **client** (sem credenciais/cookies); server keys não usam CORS.
- `helmet` (HSTS, `X-Content-Type-Options`, `frame-ancestors 'none'`, etc.); CSP estrita no painel (sem `unsafe-inline`; Tailwind gera CSS estático).
- HTTPS obrigatório em produção; cookies `Secure`; redirecionamento HTTP→HTTPS no proxy.
- Sem tokens/segredos em URLs (exceto token de convite de uso único, com expiração curta e hash no banco).

## 9. Exposição de informação sensível

- DTOs explícitos: nunca serializar entidades do banco (`password_hash`, `token_hash`, `key_hash` jamais saem).
- Logs: redaction de `authorization`, `cookie`, `password`, `token`, `secret`; contexto de avaliação não é logado.
- Erros 5xx sem stack; mensagem genérica + `requestId`.
- **PII:** a plataforma **não persiste** o contexto completo. Recomenda-se que clientes enviem IDs opacos; `unit_key` (exposições/conversões) é o único identificador guardado. Documentar na política de privacidade; suporte a exclusão por `unit_key` (P1).
- Variáveis de ambiente validadas; segredos fora do repositório; `.env.example` sem valores reais.

## 10. Auditoria e imutabilidade

- Escrita do audit log **na mesma transação** da mutação.
- Conteúdo: ator (tipo/ID/rótulo), ação, recurso, `changes {before, after}` (valores sensíveis redigidos), IP, `requestId`, timestamp do servidor.
- Imutabilidade: triggers `BEFORE UPDATE/DELETE/TRUNCATE` que lançam exceção + privilégios do role da aplicação limitados a `INSERT, SELECT` + sem endpoints de escrita. Opcional pós-MVP: encadeamento por hash (`prev_hash`) para detectar adulteração.
- Eventos de segurança (login falho, criação/rotação/revogação de chave, mudança de papel) também registrados.

### 10.1 Supabase e MCP (TD-15)
- A aplicação acessa o banco só pela API Express; **Data API/PostgREST do Supabase desabilitada** ou sem as tabelas do Flagora expostas; `service_role` e chaves `anon` fora da aplicação e do repositório.
- Role da aplicação dedicado, sem `BYPASSRLS`; em `audit_logs`, somente `INSERT, SELECT` (trigger de imutabilidade continua ativo).
- MCP do Supabase: apenas projeto de **desenvolvimento**, preferencialmente `read_only`; autenticação OAuth feita pelo usuário; nenhum dado de produção ou de clientes acessível pelo MCP. Mudanças de schema só via migrations versionadas.
- `.mcp.json` pode ser commitado (contém só a URL e o `project_ref`); qualquer token fica fora do repositório.

## 11. Dependências e supply chain

- `npm ci` + lockfile commitado; `npm audit` no CI; Dependabot/Renovate; poucas dependências no SDK (zero) e na API.
- Executar `npm audit signatures`; evitar *postinstall* de terceiros (`ignore-scripts` onde possível).
- Imagem Docker mínima, usuário não-root.

## 12. Checklist de segurança por fase (portões)

- Fase 2: hashing, sessão, rate limit de login, testes de authn.
- Fase 3: RBAC + testes de isolamento (gate de CI).
- Fase 5–6: separação de credenciais SDK, testes de CORS por chave.
- Fase 9: imutabilidade do audit log testada com role da aplicação.
- Fase 11: RLS, revisão de dependências, pentest básico (OWASP ASVS L2 como referência), headers, backup/restore.
