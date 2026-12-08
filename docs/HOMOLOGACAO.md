# Roteiro de homologação / Acceptance checklist

> Tudo o que foi escrito até aqui foi validado por build, 95 probes de segurança (em memória, no Windows) e `tsc`/`i18n:check`/`vite build`.
> **Nada disso rodou contra Docker, SQL Server, MySQL ou um node Linux reais.** Este roteiro lista o que testar nessa máquina, na ordem, e o que esperar.
> Marque cada item e me traga o que falhar (com a mensagem e, se houver, o código de diagnóstico do log).
>
> Everything so far was validated by build, 95 in-memory security probes (on Windows) and the frontend checks. None of it ran against real Docker, SQL Server, MySQL or a Linux node. This list says what to test on that machine, in order, and what to expect. Section titles are in Portuguese; the steps are short enough to follow with the screen labels in English.

## 0. Antes de começar / Before you start

1. **Backup do banco** antes de aplicar as migrations novas (há 6: `ApiKeysV2`, `ServerActivityLog`, `PanelSettings`, `ServerDatabases`, `NodeHostReservation`, `ProvisioningApi`). Siga [deploy/README.md](../deploy/README.md).
2. Faça o merge da PR #26 e depois redirecione a #27 para a `main` (a #27 está empilhada sobre a #26).
3. `docker compose --profile maintenance run --rm migrate` (aplica as migrations com a identidade de manutenção).
4. `docker compose up -d backend frontend` e abra `https://<PANEL_HOST>`.
5. Opcional, no `.env`: `CURSEFORGE_API_KEY`, `STEAM_WEB_API_KEY`, `DatabaseHost__*`, `LocalAssistant__*` (veja `.env.example`). Vazio = recurso desligado.

## 1. Acesso e conta / Access

- [ ] Login do SuperAdmin criado pela migração; troca de idioma PT/EN na interface.
- [ ] Login errado 5 vezes: o IP é bloqueado para essa conta; a conta não fica trancada para o dono.
- [ ] *Configurações do painel* (SuperAdmin): mudar duração da sessão e retenção da auditoria; valores fora dos limites são recusados.
- [ ] *API → chaves*: criar chave pessoal e chave de aplicação; o segredo aparece uma vez; uma chave não consegue criar outras chaves.

## 2. Node e capacidade / Node and capacity

- [ ] Cadastrar o node; a tela mostra o hardware real (CPU, memória, disco livre).
- [ ] *Reserva da máquina*: reservar memória e disco; a capacidade oferecida diminui.
- [ ] Modo manutenção: com ele ligado, criar servidor nesse node é recusado.
- [ ] Alocações de portas: adicionar e remover; conflito de porta é recusado.

## 3. Servidor: ciclo de vida / Server lifecycle

Use primeiro Minecraft Java (mais simples), depois Project Zomboid.

- [ ] Criar servidor a partir do cartucho; o container sobe com a quota de disco (`docker volume inspect` mostra o limite XFS).
- [ ] Iniciar, parar, reiniciar, forçar parada; console recebe saída e aceita comando.
- [ ] Escrever no volume até estourar a quota: o jogo deve falhar ao gravar, sem encher o disco da máquina.
- [ ] **Configuração** (admin, servidor parado): mudar memória/CPU/porta/variáveis → "Aplicar". Esperado: o container é recriado com o volume intacto. Forçar uma falha (por exemplo, porta já usada fora do painel) e confirmar o **rollback**: o container antigo volta e o servidor não fica sem container.
- [ ] **Reinstalar**: com e sem apagar dados; o texto de confirmação é exigido.
- [ ] Suspender: o servidor para e não inicia. Apagar um servidor **suspenso** funciona.
- [ ] Excluir servidor: o volume de dados é tratado conforme o README de deploy.

## 4. Arquivos, upload e backups / Files, uploads and backups

- [ ] Listar, abrir, editar texto, criar pasta, mover, copiar, compactar, extrair, apagar, mudar permissões.
- [ ] Upload pequeno e upload grande em partes (≥ 1 GiB); cancelar no meio e retomar.
- [ ] Deixar um upload abandonado e conferir, após `UploadSessionRetentionHours` (padrão 48 h), que o arquivo temporário `.arcadenode-upload-*` some do disco do node.
- [ ] Download de arquivo com link de uso único.
- [ ] Backup: criar, baixar, restaurar; agendado.
- [ ] Logs grandes (dezenas de MiB): a análise lê só o final (aba Assistente).

## 5. Mods / Mods

- [ ] **Project Zomboid, aba Mods**: abrir. Confirmar que "Itens da Workshop" mostra IDs; o endpoint `GET /api/servers/{id}/mods/installed` lista os mods lidos do `mod.info`. **Se vier vazio**, a pasta da Workshop no volume é diferente das que o painel procura (`steamapps/workshop/content/108600` e variações): me diga o caminho real.
- [ ] Adicionar mod por link da Workshop; salvar (servidor parado) e iniciar; o mod carrega.
- [ ] Aba Assistente → "Analisar o log mais recente"; na aba Mods, "Recomendações pelo log" → "Remover da lista" → salvar.
- [ ] **Minecraft, mods via CurseForge** (precisa de `CURSEFORGE_API_KEY`): buscar, instalar um mod; o arquivo baixa para a pasta `mods` do servidor.

## 6. Assistente local / Local assistant

Requer `LocalAssistant__Enabled=true`, `Endpoint` (Ollama na Spark) e `Model`.

- [ ] Pergunta simples no chat; a resposta chega em fluxo (streaming).
- [ ] Marcar "Incluir a análise dos erros de mods no log": a resposta cita os mods do relatório e a recomendação (remover/atualizar/investigar).
- [ ] Conferir se o Umbrella foi baixado: `GET /api/admin/umbrella` (SuperAdmin) mostra a versão e `lastError` nulo. O painel precisa alcançar `api.github.com` e `codeload.github.com`.
- [ ] O assistente **não** consegue alterar mods sozinho (deve dizer que o painel faz isso com sua confirmação).

## 7. Bancos de dados por servidor / Per-server databases

Requer `DatabaseHost__*` apontando para um MySQL/MariaDB.

- [ ] Criar banco: a senha aparece uma vez; conectar com ela de fora.
- [ ] Rotacionar senha; excluir banco (some do host); excluir o servidor remove os bancos dele.

## 8. Atividade e auditoria / Activity and audit

- [ ] Aba Atividade do servidor: ações do dono e do admin aparecem; o dono não vê endereços IP.
- [ ] Auditoria global (admin) inclui chamadas feitas por chave de API.

## 9. Provisionamento (sem o site) / Provisioning (no site yet)

Contrato em [PROVISIONING_API.md](PROVISIONING_API.md). Use `curl` com uma chave de aplicação que tenha **só** `provisioning`.

- [ ] Criar um plano em *Planos* (cartucho, memória, CPU, disco).
- [ ] `POST /api/provisioning/servers` com `externalId`, `planCode` e `ownerEmail` de uma conta existente → `201`; repetir o mesmo corpo → `200` com o mesmo servidor.
- [ ] `cancel` → servidor suspenso e `state: cancelled`; `DELETE` antes de cancelar → `409`; depois de cancelar → `204`.
- [ ] A mesma chave não enxerga pedidos de outra chave; a chave não alcança outras rotas do painel (`GET /api/servers` → 403).

## 10. Segurança / Security

- [ ] Reiniciar a API com `Jwt__PreviousKeyFile` + nova `Jwt__KeyFile`: uma sessão aberta antes continua válida.
- [ ] Cabeçalhos do frontend: `Content-Security-Policy`, `X-Frame-Options`, HSTS presentes.
- [ ] Rodar `dotnet run -c Release` em `scripts/security-probes` (esperado: todos passam).

## O que ainda não existe / Not built yet

- Métricas históricas (gráficos ao longo do tempo), visão agregada por node e alertas.
- Token de sessão em cookie HttpOnly (hoje fica no `sessionStorage`, risco aceito e documentado).
- Criação de conta do cliente pela API de provisionamento; webhooks para o site.
- Transferência de servidor entre nodes.
- Teste E2E de ponta a ponta (o frontend tem testes Vitest básicos: `npm test`; o backend tem os probes de segurança).

## Como me trazer os problemas / How to report problems

Para cada falha: o passo do roteiro, o que apareceu na tela, e o trecho do log da API (`docker compose logs backend`) com o código `[Dxxx]` se houver. Logs de falha são limitados a 30 linhas por minuto por ponto.
