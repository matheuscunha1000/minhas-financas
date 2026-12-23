# Minhas finanças

Site instalável no iPhone (`public`) com um servidor pequeno (`src/worker.js`) que lê Santander, XP e outras contas pelo Pluggy.

## 1. Publicar
Envie `public`, `src`, `wrangler.jsonc` e este arquivo para o GitHub. Na Cloudflare, abra o Worker `minhas-financas`, vá em Settings, Builds, Connect e escolha o repositório. Comando de build: vazio. Comando de deploy: `npx wrangler deploy`.

Publique antes de criar as chaves do passo 3.

## 2. Pegar as chaves no Meu Pluggy
Em "Acesso à API", ative o acesso e marque Santander e XP. Anote o Client ID, o Client Secret e o Item ID de cada conexão.

## 3. Guardar as chaves na Cloudflare
No Worker, em Settings, Variables and Secrets, crie quatro itens do tipo **Secret**:

| Nome | Valor |
| --- | --- |
| `PLUGGY_CLIENT_ID` | o Client ID |
| `PLUGGY_CLIENT_SECRET` | o Client Secret |
| `PLUGGY_ITENS` | `Santander: item-id-do-santander, XP: item-id-da-xp` |
| `SENHA_DO_APP` | uma senha nova, com 12 caracteres ou mais, que você não use em outro lugar |

## 4. Sincronizar
No app, toque em Sincronizar no card Corretora e digite a senha do app. Depois da primeira vez, ele atualiza sozinho ao abrir.

## Renovações
- O Client Secret vence (o Pluggy informa 180 dias). Gere outro e troque na Cloudflare.
- A autorização de cada banco vale um ano e é renovada no Pluggy. Se o Item ID mudar, atualize `PLUGGY_ITENS`.
- Trocar a senha do app ou o Client Secret desconecta todos os aparelhos.

## Cuidado
Nunca coloque as chaves, nem arquivos de dados exportados do dashboard, no GitHub.

Publicado em 23/12/2026
