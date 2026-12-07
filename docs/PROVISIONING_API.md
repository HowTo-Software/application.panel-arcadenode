# API de provisionamento / Provisioning API

> Contrato para o site de vendas (ou qualquer sistema externo) pedir e gerenciar servidores no ArcadeNode.
> The contract for the sales site (or any outside system) to order and manage servers on ArcadeNode.
> **Nada neste repositório conecta o site ainda. / Nothing in this repository connects the site yet.**

---

## Português

### Princípios

1. **O site escolhe um plano, nunca recursos.** Memória, CPU, disco, jogo, versão e nodes ficam num plano do catálogo, definido pelo administrador em `/api/admin/plans`. O pedido só traz o código do plano.
2. **Idempotência por `externalId`.** O `externalId` é o identificador do pedido no site. Repetir o mesmo pedido devolve o mesmo servidor, sem criar outro (seguro para reenvio após timeout).
3. **Escopo mínimo.** A chave só enxerga e altera os servidores que ela mesma criou. Uma chave com `provisioning` não alcança nenhuma outra rota do painel.
4. **O backend decide.** Cada pedido é validado no servidor (plano ativo, dono existente, capacidade do node, portas).

### Autenticação

Crie uma **chave de aplicação** (SuperAdmin, em *Chaves de API*) com **apenas** o recurso `provisioning`:

- `read`: lista planos e consulta pedidos.
- `write`: também cria, suspende, cancela e apaga.

Envie `Authorization: Bearer ana_<identificador>.<segredo>`. Use a lista de IPs permitidos da chave e guarde o segredo em um cofre: ele é exibido uma única vez. Limite: 300 requisições por minuto por chave.

### Rotas

| Método e caminho | O que faz |
| --- | --- |
| `GET /api/provisioning/plans` | Planos ativos (`code`, `name`, `description`, `memoryLimit`, `cpuLimit`, `diskLimit`). |
| `POST /api/provisioning/servers` | Cria o servidor. Corpo abaixo. `201` ao criar, `200` se o `externalId` já existe. |
| `GET /api/provisioning/servers/{externalId}` | Estado do pedido e do servidor. |
| `POST /api/provisioning/servers/{externalId}/suspend` | Suspende (para o servidor e bloqueia o início). |
| `POST /api/provisioning/servers/{externalId}/unsuspend` | Reativa um servidor suspenso ou cancelado. |
| `POST /api/provisioning/servers/{externalId}/cancel` | Cancela: suspende e marca como `cancelled`. **Os dados são mantidos.** |
| `DELETE /api/provisioning/servers/{externalId}` | Apaga o servidor e os dados. **Só vale para pedidos já cancelados.** `204`. |

Corpo de `POST /api/provisioning/servers`:

```json
{
  "externalId": "order-1001",
  "planCode": "mc-small",
  "ownerEmail": "cliente@example.com",
  "name": "Mundo do cliente",
  "variables": { "SERVER_NAME": "Mundo do cliente" }
}
```

- `externalId`: letras, números e `. _ : -`, até 128 caracteres.
- `ownerEmail`: **precisa ser de uma conta ativa já existente** no painel. Criar contas por esta API ainda não existe (decisão em aberto, ver abaixo).
- `variables` (opcional): valores simples. Os valores fixados pelo plano sempre prevalecem.

Resposta:

```json
{
  "externalId": "order-1001", "planCode": "mc-small", "state": "active",
  "createdAt": "2026-01-01T12:00:00Z", "cancelledAt": null,
  "server": { "id": "…", "identifier": "ab12cd34", "name": "…", "status": "stopped", "isSuspended": false,
              "address": "0.0.0.0", "port": 25565, "memoryLimit": 2048, "cpuLimit": 100, "diskLimit": 10240, "node": "node-1" }
}
```

`state`: `pending` (sendo criado), `active`, `cancelled`.

### Erros

Todo erro traz `code` e `message`.

| HTTP | `code` | Significado |
| --- | --- | --- |
| 400 | `invalid_external_id`, `invalid_variables` | Entrada inválida. |
| 403 | `api_key_not_allowed`, `api_key_permission_missing` | A chave não tem o recurso `provisioning` (ou só tem leitura). |
| 404 | `plan_not_found` | Plano inexistente ou desativado. Em `GET`/ações, pedido que não é desta chave. |
| 409 | `external_id_conflict` | O `externalId` já foi usado com outro plano. |
| 409 | `in_progress` | A criação do mesmo `externalId` ainda está em andamento. Tente de novo em `Retry-After` (5 s). |
| 409 | `no_capacity` | Nenhum node do plano tem espaço agora. |
| 409 | `not_cancelled` | `DELETE` exige cancelar antes. |
| 422 | `owner_not_found`, `invalid_order` | Dono inexistente ou pedido recusado pelas regras do painel. |
| 502 | `provisioning_failed` | Falha ao criar. Nada foi mantido: pode repetir o pedido. |

### Fluxo recomendado

1. Pagamento confirmado → `POST /api/provisioning/servers` com o `externalId` do pedido. Em timeout ou 5xx, **repita o mesmo corpo**.
2. Falta de pagamento → `suspend`. Pagamento regularizado → `unsuspend`.
3. Cancelamento → `cancel`. Após o prazo de retenção definido pelo site → `DELETE`.

### Decisões em aberto

- Criação de conta do cliente por esta API (hoje o `ownerEmail` precisa existir).
- Webhooks do painel para o site (estado do servidor). Hoje o site consulta com `GET`.

### Administração dos planos

`GET/POST /api/admin/plans`, `PUT/DELETE /api/admin/plans/{id}` (SuperAdmin, sessão): `code`, `name`, **um** entre `eggId` e `cartridgeId`, `memoryLimit`, `cpuLimit`, `diskLimit`, `variables` fixas, `allowedNodeIds` (vazio = qualquer node fora de manutenção) e `isActive`. Um plano usado por pedidos só pode ser desativado, não apagado.

---

## English

### Principles

1. **The site picks a plan, never resources.** Memory, CPU, disk, game, version and nodes live in a catalog plan the administrator defines at `/api/admin/plans`. An order carries only the plan code.
2. **Idempotent by `externalId`.** `externalId` is the order's id on the site. Repeating an order returns the same server instead of creating another (safe to resend after a timeout).
3. **Minimal scope.** A key sees and changes only the servers it created itself. A key holding `provisioning` reaches no other route of the panel.
4. **The backend decides.** Every order is validated on the server (active plan, existing owner, node capacity, ports).

### Authentication

Create an **application key** (SuperAdmin, under *API keys*) holding **only** the `provisioning` resource:

- `read`: list plans and look up orders.
- `write`: also create, suspend, cancel and delete.

Send `Authorization: Bearer ana_<identifier>.<secret>`. Use the key's allowed-IP list and keep the secret in a vault: it is shown once. Limit: 300 requests per minute per key.

### Routes

| Method and path | What it does |
| --- | --- |
| `GET /api/provisioning/plans` | Active plans (`code`, `name`, `description`, `memoryLimit`, `cpuLimit`, `diskLimit`). |
| `POST /api/provisioning/servers` | Creates the server. Body below. `201` when created, `200` when the `externalId` already exists. |
| `GET /api/provisioning/servers/{externalId}` | State of the order and the server. |
| `POST /api/provisioning/servers/{externalId}/suspend` | Suspends (stops the server and blocks starting it). |
| `POST /api/provisioning/servers/{externalId}/unsuspend` | Reactivates a suspended or cancelled server. |
| `POST /api/provisioning/servers/{externalId}/cancel` | Cancels: suspends and marks `cancelled`. **The data is kept.** |
| `DELETE /api/provisioning/servers/{externalId}` | Deletes the server and its data. **Only for orders already cancelled.** `204`. |

Body of `POST /api/provisioning/servers`:

```json
{
  "externalId": "order-1001",
  "planCode": "mc-small",
  "ownerEmail": "customer@example.com",
  "name": "Customer world",
  "variables": { "SERVER_NAME": "Customer world" }
}
```

- `externalId`: letters, digits and `. _ : -`, up to 128 characters.
- `ownerEmail`: **must belong to an existing active account** on the panel. Creating accounts through this API does not exist yet (open decision, below).
- `variables` (optional): simple values. Values fixed by the plan always win.

The response has the same shape as the Portuguese section above. `state` is `pending` (being created), `active` or `cancelled`.

### Errors

Every error carries `code` and `message`. The table above lists them: `invalid_external_id`/`invalid_variables` (400), `api_key_not_allowed`/`api_key_permission_missing` (403), `plan_not_found` (404, also for orders that belong to another key), `external_id_conflict`, `in_progress` (retry after `Retry-After`, 5 s), `no_capacity`, `not_cancelled` (409), `owner_not_found`, `invalid_order` (422) and `provisioning_failed` (502: nothing was kept, the order can be repeated).

### Recommended flow

1. Payment confirmed → `POST /api/provisioning/servers` with the order's `externalId`. On a timeout or 5xx, **repeat the same body**.
2. Payment lapsed → `suspend`. Payment restored → `unsuspend`.
3. Cancellation → `cancel`. After the site's retention period → `DELETE`.

### Open decisions

- Creating the customer's account through this API (today `ownerEmail` must already exist).
- Webhooks from the panel to the site (server state). Today the site polls with `GET`.

### Plan administration

`GET/POST /api/admin/plans`, `PUT/DELETE /api/admin/plans/{id}` (SuperAdmin, session): `code`, `name`, **one** of `eggId` and `cartridgeId`, `memoryLimit`, `cpuLimit`, `diskLimit`, fixed `variables`, `allowedNodeIds` (empty = any node not in maintenance) and `isActive`. A plan used by orders can only be turned off, not deleted.
