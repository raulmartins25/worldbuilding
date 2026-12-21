# Loregrid MCP

Conector remoto (MCP, Streamable HTTP) para administrar o Loregrid pelo Claude.

- Endpoint: `POST https://<domínio-do-mcp>/mcp/<MCP_SECRET>` — o segredo no caminho é a autenticação.
- Saúde: `GET /healthz`.
- Roda como o serviço `mcp` do compose `loregrid` no Easypanel, ao lado de `api` e `web`.

## Ferramentas

| Área | Ferramentas |
|---|---|
| Visão geral | `loregrid_overview`, `app_health` |
| Banco (schema `loregrid`, usuário `loregrid`) | `db_list_tables`, `db_describe_table`, `db_query` (somente leitura), `db_execute` (escrita, com `dry_run`), `db_migrations` |
| Dados do app | `app_stats`, `app_list_users`, `app_list_projects`, `app_search_entries`, `app_get_entry` |
| Importar histórias | `lore_guide`, `lore_create_project`, `lore_world_index`, `lore_import`, `lore_update_entry`, `lore_delete_entries` |
| Manuscrito | `manuscript_outline`, `manuscript_read`, `manuscript_write` |
| Servidor | `containers_status`, `container_logs`, `deploy_redeploy` |
| Código (GitHub) | `repo_recent_commits`, `repo_list_files`, `repo_read_file`, `repo_write_file`*, `repo_delete_file`* |
| IA (OpenRouter) | `ai_status`, `ai_reembed_entries` |

\* exigem `GITHUB_TOKEN`.

## Importar histórias de outros chats

Em qualquer chat do Claude com o conector **Loregrid** ligado, peça algo como:
"Importa essa história para o mundo *X* no Loregrid".

O Claude lê o texto, chama `lore_guide` e `lore_world_index`, grava as fichas com `lore_import` (com apelidos, relações, hierarquia, tags, atributos e linha do tempo) e o texto dos capítulos com `manuscript_write`, direto no Manuscrito.
A extração é feita pelo próprio Claude: a importação não usa créditos do OpenRouter.
Embeddings (busca semântica do app) são opcionais (`embed=true` ou `ai_reembed_entries`).

## Variáveis de ambiente

| Variável | Obrigatória | Descrição |
|---|---|---|
| `MCP_SECRET` | sim | segredo do caminho da URL (24+ caracteres, só letras e números) |
| `DATABASE_URL` / `PGPASSWORD` | sim | conexão como o usuário `loregrid` |
| `API_INTERNAL_URL` / `WEB_INTERNAL_URL` | não | padrão `http://api:3000` e `http://web:80` |
| `PUBLIC_APP_URL` | não | URL pública do site, para checagem |
| `DOCKER_PROXY_URL` | não | padrão `http://dockerproxy:2375` (docker-socket-proxy só leitura) |
| `CONTAINER_PREFIX` | não | só containers com este prefixo aparecem (padrão `n8n_loregrid-`) |
| `EASYPANEL_DEPLOY_URL` | não | URL do "Gatilho de Implantação" do serviço no Easypanel |
| `GITHUB_REPO` / `GITHUB_BRANCH` / `GITHUB_TOKEN` | não | repositório; o token habilita escrita |
| `OPENROUTER_API_KEY` e `OPENAI_*_MODEL` | não | IA |

## Segurança

- O banco é acessado só como `loregrid`, que não enxerga as tabelas do Supabase.
- Os logs vêm de um docker-socket-proxy sem permissão de escrita, e o servidor filtra só os containers do Loregrid.
- Quem tem a URL com o segredo tem acesso às ferramentas: trate a URL como senha e troque `MCP_SECRET` se ela vazar.
