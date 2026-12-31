# ArcadeNode Guard

Proteção dos nodes contra flood UDP nas portas de jogo. **UDP flood detection and blocking for game nodes** (Linux, Python 3, nftables).

## O que faz

- Conta, direto no kernel, os pacotes UDP por origem e porta de jogo, numa tabela nftables própria (`inet arcadeguard`).
- Abre um incidente quando o total ou uma única origem passa do limite, e avisa o bot de segurança no Discord.
- Bloqueia IPs com prazo de validade, a pedido do bot ou sozinho no modo `enforce`.

Vale para ArcadeNode e Pterodactyl, porque a regra age antes do NAT do Docker.

## Limites

- **Não resolve link saturado.** O pacote descartado já passou pela sua internet. Contra ataques maiores que o link, só o provedor ou um serviço anti-DDoS.
- IP de origem UDP pode ser falsificado. Por isso o modo padrão é `observe`, e com muitas origens fortes ao mesmo tempo nada é bloqueado sozinho.
- Só UDP sobre IPv4 nas portas configuradas. Floods TCP ficam de fora.
- Endereços privados, reservados e os da lista `allow` nunca são bloqueados.

## Instalação

```bash
sudo ./install.sh
sudo nano /etc/arcadenode/guard.json
sudo systemctl restart arcadenode-guard
journalctl -u arcadenode-guard -f
```

Remoção: `sudo ./uninstall.sh`. O deploy automático do ArcadeNode **não** instala nem atualiza o Guard.

| Ajuste | Padrão | Significado |
|---|---|---|
| `mode` | `observe` | `enforce` bloqueia sozinho as origens acima de `source_pps` |
| `game_ports` | 7000-7100, 16261-16300, 20000-20999 | Portas UDP vigiadas. Confira as alocações do node |
| `allow` | vazio | Redes que nunca são bloqueadas, ex. `["203.0.113.0/24"]` |
| `total_pps` / `total_mbps` | 5000 / 80 | Limite somado de todas as origens |
| `source_pps` | 2000 | Limite de uma origem |
| `block_seconds` | 3600 | Duração do bloqueio automático (máximo 7 dias) |
| `url` / `secret` | vazio | Endereço do bot e segredo deste node (32+ caracteres, `openssl rand -hex 32`) |

Comece em `observe` por alguns dias de pico, ajuste os limites e só então use `enforce`.

## Protocolo com o bot

Só o node inicia conexões, então nenhuma porta nova é aberta nele. A cada `interval` segundos ele envia `POST /v1/report` com os cabeçalhos `X-Guard-Node`, `X-Guard-Time`, `X-Guard-Nonce` e `X-Guard-Signature`:

```
HMAC-SHA256(segredo, "req\n{node}\n{time}\n{nonce}\n{sha256(corpo)}")
```

A resposta traz `{"commands": [{"id", "action": "block"|"unblock", "ip", "ttl"}]}`, assinada com
`HMAC-SHA256(segredo, "res\n{node}\n{nonce}\n{sha256(corpo)}")`. Use HTTPS. HTTP só é aceito para IP privado.

## Testes

```bash
python3 -m unittest            # sem root
sudo bash smoke_test.sh        # nftables real, em namespaces descartáveis
```
