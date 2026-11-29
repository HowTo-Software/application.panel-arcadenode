# API keys / Chaves de API

## Português

O ArcadeNode aceita dois tipos de chave de API, além da sessão de login do painel.

| | Pessoal (`anp_…`) | Aplicação (`ana_…`) |
| --- | --- | --- |
| Quem cria | Qualquer usuário, em **Minha conta** | Só um **SuperAdmin**, em **Administração → API** |
| Age como | O próprio usuário, com as permissões dele nos servidores | Uma conta de serviço com o papel Admin, limitada ao que a chave recebeu |
| Controle de acesso | Somente leitura por padrão; pode receber escrita | Um nível por recurso: nenhum, leitura ou escrita |
| Limite | 25 chaves ativas por usuário | 100 chaves |

Recursos de uma chave de aplicação: `servers`, `nodes`, `users`, `eggs`, `migrations` e `audit`. Escrita inclui leitura.

### Como usar

```sh
curl -H "Authorization: Bearer anp_xxxxxxxxxxxxxxxx.yyyyyyyy…" https://painel.exemplo.com/api/servers
```

O token completo é mostrado **uma única vez**, ao criar a chave. O painel guarda só o SHA-256 do segredo (a parte depois do ponto), então não há como recuperá-lo: se perder, revogue a chave e crie outra.

Cada chave pode ter uma lista de **endereços IP ou faixas CIDR** permitidos (IPv4 ou IPv6) e uma **validade** (de 1 a 730 dias). O painel registra o último uso e o endereço de origem.

### O que a chave nunca pode fazer

- Criar, listar ou revogar chaves, trocar senha, ver ou editar a conta, entrar em outra sessão. Essas rotas aceitam apenas a sessão de login.
- Chamar um endpoint que não foi liberado para chaves. **O acesso é negado por padrão**: cada controller ou ação precisa declarar `[ApiKeyAccess(...)]` para ser alcançável por uma chave, e o frontend não participa dessa decisão.
- Sobreviver à conta: se o dono for desativado, a chave para de funcionar. Uma chave de aplicação também para se quem a criou deixar de ser SuperAdmin.

Os pedidos feitos com uma chave aparecem no log de auditoria com o identificador público dela (`usuario [key:abcd…]`). Respostas `403` trazem um `code`: `api_key_not_allowed` (endpoint não liberado para chaves), `api_key_read_only` (chave pessoal sem escrita) ou `api_key_permission_missing` (recurso sem o nível necessário).

### Endpoints de gerenciamento (só sessão)

| Método e rota | Função |
| --- | --- |
| `GET /api/account/api-keys` | Lista as suas chaves pessoais |
| `POST /api/account/api-keys` | Cria uma chave pessoal: `{ name, allowWrite, allowedIps[], expiresInDays }` |
| `DELETE /api/account/api-keys/{id}` | Revoga uma chave pessoal |
| `GET /api/admin/api-keys` | Lista as chaves de aplicação (SuperAdmin) |
| `GET /api/admin/api-keys/resources` | Recursos que podem ser concedidos |
| `POST /api/admin/api-keys` | Cria uma chave de aplicação: `{ name, permissions: { servers: "read", … }, allowedIps[], expiresInDays }` |
| `DELETE /api/admin/api-keys/{id}` | Revoga uma chave de aplicação |

## English

ArcadeNode accepts two kinds of API key in addition to the panel login session.

| | Personal (`anp_…`) | Application (`ana_…`) |
| --- | --- | --- |
| Created by | Any user, under **My account** | A **SuperAdmin** only, under **Administration → API** |
| Acts as | The user, with that user's own permissions on servers | A service account with the Admin role, limited to what the key was granted |
| Access control | Read-only by default; can be granted write | One level per resource: none, read or write |
| Limit | 25 active keys per user | 100 keys |

Application key resources: `servers`, `nodes`, `users`, `eggs`, `migrations` and `audit`. Write includes read.

### Using a key

```sh
curl -H "Authorization: Bearer anp_xxxxxxxxxxxxxxxx.yyyyyyyy…" https://panel.example.com/api/servers
```

The full token is shown **once**, when the key is created. The panel stores only the SHA-256 of the secret (the part after the dot), so it cannot be recovered: if it is lost, revoke the key and create another.

A key can carry a list of allowed **IP addresses or CIDR ranges** (IPv4 or IPv6) and an **expiry** (1 to 730 days). The panel records the last use and the address it came from.

### What a key can never do

- Create, list or revoke keys, change a password, read or edit the account, or open another session. Those routes accept the login session only.
- Call an endpoint that was not opened to keys. **Access is denied by default**: each controller or action must declare `[ApiKeyAccess(...)]` to be reachable with a key, and the frontend takes no part in that decision.
- Outlive its account: if the owner is deactivated, the key stops working. An application key also stops if its creator is no longer a SuperAdmin.

Requests made with a key appear in the audit log with its public identifier (`user [key:abcd…]`). `403` answers carry a `code`: `api_key_not_allowed` (endpoint not opened to keys), `api_key_read_only` (personal key without write) or `api_key_permission_missing` (resource without the needed level).

### Management endpoints (session only)

| Method and route | Purpose |
| --- | --- |
| `GET /api/account/api-keys` | List your personal keys |
| `POST /api/account/api-keys` | Create a personal key: `{ name, allowWrite, allowedIps[], expiresInDays }` |
| `DELETE /api/account/api-keys/{id}` | Revoke a personal key |
| `GET /api/admin/api-keys` | List application keys (SuperAdmin) |
| `GET /api/admin/api-keys/resources` | Resources that can be granted |
| `POST /api/admin/api-keys` | Create an application key: `{ name, permissions: { servers: "read", … }, allowedIps[], expiresInDays }` |
| `DELETE /api/admin/api-keys/{id}` | Revoke an application key |
