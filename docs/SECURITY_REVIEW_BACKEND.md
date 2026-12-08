# Backend security review: the API does not rely on the frontend / Revisão de segurança do backend

## Português

**Princípio:** nada que o usuário não pode ver ou fazer deve depender do frontend para ficar escondido. Toda decisão de acesso é tomada na API, a partir do banco de dados, a cada requisição.

### Como a revisão foi feita

Percorri todos os controllers e listei, para cada ação, quem pode chamá-la e onde a permissão é verificada (papel, dono do servidor, membro com permissão, ticket de uso único). Depois conferi os DTOs devolvidos e o que cada tela do painel consome.

### O que já estava sólido (sem mudança)

- Cada requisição com sessão confere no banco se a sessão existe, não expirou, o usuário está ativo, o carimbo de segurança não mudou e o papel do token ainda é o do banco (`SessionValidator`). Um token antigo não preserva privilégio depois de um rebaixamento.
- Toda rota de servidor resolve a permissão pelo próprio servidor (`ServerAccess`): dono, administrador ou membro com a permissão exata. Não há decisão tomada pelo cliente.
- Membros não recebem o comando de inicialização do servidor: o backend o remove da resposta (lista e detalhe).
- Os DTOs não carregam hash de senha, segredo TOTP nem variáveis de ambiente.
- Downloads sem sessão (`files/download`, `backups/download`) exigem um ticket de uso único, ligado à conta, à sessão e às permissões que valiam na emissão.
- Login com bloqueio (5 falhas, 15 minutos), sessões de 30 minutos, limites de taxa por rota e trilha de auditoria das requisições que alteram dados.

### O que mudou

1. **Catálogo de jogos exposto.** Os endpoints de cartuchos e de templates de implantação respondiam a qualquer usuário autenticado, incluindo os comandos de instalação e inicialização de cada jogo. Só as telas de administração os usam, então agora são restritos a administradores no backend.
2. **Não havia credencial de API.** Qualquer automação teria que usar uma sessão de usuário. Foi criado o sistema de chaves ([API_KEYS.md](API_KEYS.md)) com **acesso negado por padrão**: um controller ou ação só é alcançável por chave se declarar `[ApiKeyAccess]`. Chaves nunca gerenciam chaves nem a conta.
3. **Rastreabilidade.** Requisições feitas com chave entram na auditoria com o identificador público da chave, inclusive leituras.
4. **Limite de taxa por chave.** Cada chave bem formada tem seu próprio limite (300 requisições por minuto), além do limite por IP.
5. **Login.** Conta inexistente, bloqueada ou inativa agora também paga uma verificação de senha, então o tempo de resposta não revela o estado da conta. Cinco senhas erradas do mesmo IP bloqueiam só aquele IP para aquela conta; o bloqueio da conta inteira só ocorre após 30 erros, para que um atacante isolado não tranque o dono.

6. **Extração de TAR sem bloquear threads.** O leitor de TAR do node não bloqueia mais uma thread do pool esperando uma leitura assíncrona; a leitura síncrona agora é recusada e a extração usa só leituras assíncronas.
7. **Rotação da chave JWT.** Coloque a chave antiga em `Jwt__PreviousKeyFile`, aponte `Jwt__KeyFile` para a nova e reinicie: as sessões assinadas pela chave antiga continuam valendo até expirarem. Depois remova a chave antiga. A chave continua exigindo 48 bytes ou mais e vem de arquivo, não do `appsettings`.
8. **Volume de logs.** Cada ponto de diagnóstico escreve no máximo 30 linhas por minuto; a primeira omitida avisa e as seguintes são descartadas. O log de auditoria no banco tem retenção configurável (padrão 180 dias).
9. **Uploads abandonados.** O node apaga a cada 6 horas os arquivos temporários de upload sem escrita há mais de 48 horas (`UploadSessionRetentionHours`), pois ocupam cota de disco e não aparecem nas listagens. Sessões em uso são puladas. **Não foi exercitado em Linux real** (depende de `openat2`).
10. **CSP do frontend.** O Nginx do frontend já envia `Content-Security-Policy` restrita (`script-src 'self'`), o que reduz o alcance de um XSS sobre o token de sessão.

### Riscos conhecidos que ficaram

- Adivinhação de senha espalhada por muitos IPs só é contida pelo bloqueio global de 30 erros por conta.
- Um administrador que cria uma chave pessoal de escrita dá a ela o poder dele sobre os servidores. Use uma chave de aplicação, com recursos limitados, para automações administrativas.
- O token de sessão fica no `sessionStorage` do navegador, como antes (some ao fechar a aba, mas um XSS conseguiria lê-lo enquanto a aba estiver aberta). As chaves de API não ficam no navegador.
- A resposta de servidor ainda inclui o identificador do container e o nome do node para quem tem acesso ao servidor.

## English

**Principle:** nothing a user may not see or do should depend on the frontend to stay hidden. Every access decision is made in the API, from the database, on every request.

### How it was reviewed

I went through every controller and listed, for each action, who can call it and where the permission is checked (role, server owner, member with a permission, single-use ticket). Then I checked the DTOs returned and what each panel screen consumes.

### What was already sound (unchanged)

- Every session request checks in the database that the session exists and has not expired, the user is active, the security stamp has not changed and the token's role is still the database role (`SessionValidator`). An old token does not keep a privilege after a demotion.
- Every server route resolves the permission from the server itself (`ServerAccess`): owner, administrator or a member holding the exact permission. The client decides nothing.
- Members do not receive the server's startup command: the backend removes it from the response (list and detail).
- The DTOs carry no password hash, TOTP secret or environment variables.
- Downloads without a session (`files/download`, `backups/download`) need a single-use ticket tied to the account, the session and the permissions that applied when it was issued.
- Login lockout (5 failures, 15 minutes), 30-minute sessions, per-route rate limits and an audit trail of requests that change data.

### What changed

1. **Game catalog exposed.** The cartridge and deployment-template endpoints answered any signed-in user, including each game's install and startup commands. Only the administration screens use them, so they are now restricted to administrators in the backend.
2. **No API credential existed.** Any automation would have had to use a user session. The key system was added ([API_KEYS.md](API_KEYS.md)) with **access denied by default**: a controller or action is reachable with a key only if it declares `[ApiKeyAccess]`. Keys can never manage keys or the account.
3. **Traceability.** Requests made with a key enter the audit log with the key's public identifier, reads included.
4. **Per-key rate limit.** Each well-formed key has its own budget (300 requests per minute), on top of the per-IP limit.
5. **Login.** An unknown, locked or inactive account now also pays one password check, so response time no longer reveals the account state. Five wrong passwords from one IP block only that IP for that account; the account-wide lockout happens only after 30 failures, so a lone attacker cannot lock the owner out.

6. **TAR extraction without blocking threads.** The node's TAR reader no longer blocks a pool thread on an async read; synchronous reads are refused and extraction uses asynchronous reads only.
7. **JWT key rotation.** Put the old key in `Jwt__PreviousKeyFile`, point `Jwt__KeyFile` at the new one and restart: sessions signed by the old key keep working until they expire. Then remove the old key. The key still needs 48 bytes or more and comes from a file, not from `appsettings`.
8. **Log volume.** Each diagnostic point writes at most 30 lines per minute; the first omitted one says so and the rest are dropped. The database audit log has configurable retention (default 180 days).
9. **Abandoned uploads.** The node deletes, every 6 hours, upload staging files with no writes for over 48 hours (`UploadSessionRetentionHours`): they take quota and are hidden from listings. Sessions in use are skipped. **Not exercised on real Linux** (it depends on `openat2`).
10. **Frontend CSP.** The frontend Nginx already sends a strict `Content-Security-Policy` (`script-src 'self'`), which limits what an XSS could do with the session token.

### Known risks that remain

- Password guessing spread across many IP addresses is contained only by the global lockout of 30 failures per account.
- An administrator who creates a write-enabled personal key gives it their own power over servers. Use an application key, with limited resources, for administrative automation.
- The session token stays in the browser's `sessionStorage`, as before (it disappears when the tab closes, but an XSS flaw could read it while the tab is open). API keys are never kept in the browser.
- The server response still includes the container identifier and node name for anyone with access to the server.
