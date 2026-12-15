# Runbook — kb-chat em produção na Oracle Cloud (Always Free)

Decisão e motivos: [ADR 0010](../adr/0010-deploy-oracle-cloud-always-free.md). Item: [KBC-012](../backlog/KBC-012-deploy-oracle-cloud.md).

Os passos marcados com **👤 DONO** só o dono pode fazer: conta, pagamento, DNS, Google, login do Claude e aprovação do envio do acervo. O resto são comandos prontos.

```
Mac do dono ──rsync/SSH──▶ VM A1 (Ubuntu 24.04, /srv/kb-chat no block volume)
GitHub (merge em main) ──imagens arm64──▶ GHCR ──pull──▶ VM: Caddy :443 → API :3000 (rede privada)
VM ──backup diário cifrado (age)──▶ Object Storage (bucket privado)
```

## 0. Limites que valem (verificados em 2026-10-24)

- Ampere A1 Always Free: **2 OCPU e 12 GB no total** (era 4/24 até junho de 2026).
- Disco: 200 GB somando boot e block volumes (usamos 50 + 50).
- Object Storage: 20 GB. Saída de dados: 10 TB/mês.
- **Ociosidade:** uma VM Always Free pode ser parada se, por 7 dias, CPU (p95), rede e memória ficarem abaixo de 20%. Converter a conta para **Pay As You Go** evita isso e continua sem custo enquanto o uso ficar dentro do Always Free. É o padrão recomendado (passo 1).

## 1. 👤 DONO — conta OCI, região e guarda de custo

1. Crie a conta em <https://www.oracle.com/cloud/free/>. A **região principal** (home region) não muda depois, e o Always Free só existe nela. Sugestão: `sa-saopaulo-1`.
2. **Recomendado:** em *Billing → Upgrade and Manage Payment*, converta para **Pay As You Go**. Isso evita a recuperação por ociosidade. O orçamento do passo 3 avisa no primeiro centavo.
3. Crie um compartimento `kb-chat` (*Identity → Compartments*) e anote o OCID dele e o da tenancy.
4. Instale e configure a OCI CLI no Mac:
   ```bash
   brew install oci-cli
   oci setup config        # gera ~/.oci/config e uma chave de API; suba a pública no Console
   oci iam region list --output table   # teste
   ```

## 2. Chaves SSH (no Mac)

```bash
ssh-keygen -t ed25519 -f ~/.ssh/kb-chat-ci -C kb-chat-ci -N ''   # chave do GitHub Actions (só faz deploy)
ls ~/.ssh/id_ed25519.pub                                         # sua chave pessoal (usuário ubuntu)
age-keygen -o ~/.config/kb-chat/backup-age.key                   # brew install age; guarde a chave privada fora do Mac também
age-keygen -y ~/.config/kb-chat/backup-age.key                   # a pública (age1...) vai para a VM
```

A chave privada do `age` **nunca** vai para a VM. Sem ela os backups não abrem: guarde uma cópia no gerenciador de senhas.

## 3. Provisionar (dry-run primeiro)

```bash
mkdir -p ~/.config/kb-chat
cp deploy/oci/oci.env.example ~/.config/kb-chat/oci.env   # preencha OCIDs, região, e-mail do alerta
deploy/oci/check-cli.sh                                    # confere que a OCI CLI instalada tem todos os comandos do script
deploy/oci/provision.sh --env ~/.config/kb-chat/oci.env            # só lista o que criaria
deploy/oci/provision.sh --env ~/.config/kb-chat/oci.env --apply    # cria o que falta (idempotente)
```

- O orçamento (`BUDGET_USD`) é na moeda de cobrança da conta; o alerta dispara em 1% do gasto real.
- O script recusa tamanhos acima do Always Free (`OCPUS>2`, `MEMORY_GB>12`, disco>200 GB).
- **"Out of host capacity"**: é falta temporária de A1 na região. Tente outro `AVAILABILITY_DOMAIN` ou mais tarde, e rode de novo; ele continua de onde parou.
- Anote o **IP público reservado** e o **namespace** impressos no fim.

Espere o cloud-init terminar, uns 5–10 min. O script `kb-chat-setup` espera a saída para a internet (o IP reservado), monta o volume e só grava o marcador de pronto quando Docker, compose, OCI CLI, o volume e os timers de backup e de sessões estão confirmados. Sem o marcador, veja `/var/log/cloud-init-output.log`:

```bash
ssh ubuntu@<IP> 'cloud-init status --wait; test -f /var/lib/kb-chat-cloud-init-done && echo pronto'
```

## 4. 👤 DONO — domínio e Google

O site precisa de um nome que aponte para o IP reservado. Escolha **um** caminho:

**A. Gratuito: subdomínio do DuckDNS** (ex.: `nova-alexandria.duckdns.org`)

1. Entre em [duckdns.org](https://www.duckdns.org) com uma das contas oferecidas (GitHub, Google etc.).
2. Em *add domain*, crie o subdomínio (ex.: `nova-alexandria`). No campo *current ip* da linha dele, coloque o **IP reservado** do passo 3 e clique em *update ip*.
3. Confira: `dig +short nova-alexandria.duckdns.org` responde o IP reservado. Como o IP reservado não muda, não é preciso rodar o atualizador do DuckDNS nem guardar o token dele na VM.
4. O Caddy pede o certificado ao Let's Encrypt pelo desafio HTTP-01 na porta 80 (já aberta pelo `provision.sh` e pelo cloud-init); o DuckDNS não precisa de registro `TXT`. O e-mail não depende desse domínio (passo 4b): o DuckDNS não dá `MX` nem `TXT`, por isso os códigos saem pelo Gmail.
5. Use `nova-alexandria.duckdns.org` como `KB_CHAT_DOMAIN` (passo 5) e na variável do GitHub (passo 6).

**B. Domínio próprio:** crie um registro `A` de `kb.<seu-domínio>` apontando para o IP reservado (TTL 300). Confira com `dig +short kb.<seu-domínio>`.

**Google:** no [Console de credenciais](https://console.cloud.google.com/apis/credentials), no cliente OAuth do kb-chat, adicione `https://<o host escolhido>` (ex.: `https://nova-alexandria.duckdns.org`) em **Authorized JavaScript origins**. Mantenha `http://localhost:4200` para o uso local. Na **tela de consentimento OAuth**, o nome do app é **Nova Alexandria** e o link da política de privacidade é `https://<o host escolhido>/privacidade` (página pública, KBC-016; o contato mostrado é `KB_CHAT_OWNER_EMAIL`).

Nos passos seguintes, `kb.<seu-domínio>` significa o host escolhido aqui.

## 4b. 👤 DONO — e-mail dos códigos (Gmail, gratuito)

O kb-chat manda por e-mail os códigos de entrada e de cadastro e os avisos de solicitação de acesso (KBC-014, ADR 0011). Sem um provedor completo a API não sobe em produção. O caminho gratuito é o SMTP do Gmail com uma senha de app (ADR 0012): envia para qualquer pessoa, até cerca de 500 destinatários por dia, e o remetente é a própria conta Gmail.

1. **Crie uma conta Gmail só para o envio** (ex.: `nova.alexandria.avisos@gmail.com`). Uma senha de app dá acesso amplo à conta; numa conta dedicada, um vazamento não expõe o seu e-mail pessoal.
2. Nessa conta, ligue a **verificação em duas etapas** ([myaccount.google.com/security](https://myaccount.google.com/security)). Sem ela o Google não oferece senha de app.
3. Crie uma **senha de app** em [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) (nome: `nova-alexandria`). Ela aparece uma vez, com 16 letras. Não cole em chat, em arquivo do repositório nem em argumento de comando.
4. Depois do passo 5 (o `.env` já existe na VM), grave o par no `.env` digitando a senha sem eco:

   ```bash
   ssh ubuntu@<IP>
   ENV=/srv/kb-chat/deploy/.env
   sudo sed -i '/^SMTP_USER=/d; /^SMTP_PASSWORD=/d' "$ENV"
   echo 'SMTP_USER=nova.alexandria.avisos@gmail.com' | sudo tee -a "$ENV" >/dev/null
   read -rsp 'Senha de app: ' SMTP_PW; echo
   printf 'SMTP_PASSWORD=%s\n' "${SMTP_PW// /}" | sudo tee -a "$ENV" >/dev/null; unset SMTP_PW
   sudo grep -c '^SMTP_PASSWORD=.' "$ENV"   # 1 (conta a linha sem mostrar o valor)
   ```

   `SMTP_HOST` (`smtp.gmail.com`) e `SMTP_PORT` (`465`, TLS desde o início) já são o padrão. O remetente fica `Nova Alexandria <SMTP_USER>`; para mudar o nome, use `KB_CHAT_EMAIL_FROM=Nome <a mesma conta>` (o Gmail troca qualquer outro endereço pelo da conta). Vindo do Resend, apague o `KB_CHAT_EMAIL_FROM` antigo, senão ele continua valendo como remetente.
5. Depois do deploy, peça um código em "Entrar com código" com o seu e-mail e confira a chegada (e a pasta de spam). A pasta *Enviados* da conta dedicada mostra cada envio.
6. Se o envio falhar, o log da API mostra só os códigos (ex.: `SMTP refused the email (EAUTH 535)` = senha de app errada ou revogada). Para trocar a senha, revogue a antiga em *apppasswords*, crie outra, repita o item 4 e recrie o contêiner da API (ele só lê o `.env` ao ser criado):

   ```bash
   cd /srv/kb-chat/deploy && sudo docker compose --env-file .env --env-file release.env up -d api
   ```

   Depois peça um código de novo para conferir.

**Alternativa: Resend** (quando houver um domínio próprio verificado). Deixe `SMTP_USER` e `SMTP_PASSWORD` vazios, crie a conta em [resend.com](https://resend.com) (3.000 e-mails por mês, 100 por dia), adicione o domínio em *Domains*, crie no DNS os registros que ele mostrar (SPF/DKIM `TXT` e `MX` de retorno) e espere **Verified**; crie uma chave **Sending access** só para esse domínio e grave `RESEND_API_KEY` (pelo mesmo `read -s`) e `KB_CHAT_EMAIL_FROM=kb-chat <nao-responda@<seu-domínio>>`. Sem domínio verificado o Resend só entrega para o dono da conta. Com o par SMTP preenchido, o Gmail tem prioridade.

SMS fica desligado (`KB_CHAT_SMS=off`): nenhum provedor é gratuito para o Brasil. Para ligar, escolha um provedor (ADR 0011 lista as opções e os preços) e peça o adaptador.

## 5. Instalar os arquivos de deploy e o `.env` na VM

```bash
deploy/oci/bootstrap-vm.sh ubuntu@<IP>
ssh ubuntu@<IP>
sudo nano /srv/kb-chat/deploy/.env     # root, 0600: preencha a partir de deploy/.env.example
```

Obrigatórios: `KB_CHAT_DOMAIN`, `GOOGLE_CLIENT_ID`, `KB_CHAT_OWNER_EMAIL`, `KB_CHAT_SECRETS_KEY` (abaixo) e **um** provedor de e-mail completo (passo 4b): `SMTP_USER` + `SMTP_PASSWORD` (Gmail) ou `RESEND_API_KEY` + `KB_CHAT_EMAIL_FROM`. Sem eles, ou com só metade do par SMTP, `deploy.sh` recusa e a API não sobe. Segredos (senha de app, chaves) entram pelo `read -s` do passo 4b, não pelo `nano` com a tela compartilhada.

**Chave mestra dos segredos (`KB_CHAT_SECRETS_KEY`, ADR 0016).** Cifra (AES-256-GCM) toda chave de IA guardada em disco: a da IA da aplicação e as de cada pessoa. Gere **uma vez, na VM**, direto no `.env`, sem mostrar o valor:

```bash
ENV=/srv/kb-chat/deploy/.env
# Só gera quando ainda não existe: uma chave nova torna ilegíveis as chaves já salvas.
if sudo grep -q '^KB_CHAT_SECRETS_KEY=.' "$ENV"; then echo 'já existe: mantida'; else
  sudo sed -i '/^KB_CHAT_SECRETS_KEY=/d' "$ENV"
  sudo sh -c "printf 'KB_CHAT_SECRETS_KEY=%s\n' \"\$(openssl rand -base64 32)\" >> $ENV"
fi
sudo grep -c '^KB_CHAT_SECRETS_KEY=.' "$ENV"   # 1 (conta a linha sem mostrar o valor)
```

- 👤 **DONO:** guarde uma cópia no seu gerenciador de senhas (`sudo cat` só nessa hora, numa sessão sua). Sem ela, as chaves salvas ficam ilegíveis e cada pessoa precisa conectar de novo; nunca a troque com chaves salvas (o mesmo vale ao restaurar o estado, passo 11).
- Ela fica só no `.env`, fora do backup do estado: o backup cifrado do estado sozinho não abre as chaves.
- **Nenhuma chave de IA vai no `.env`.** A IA da aplicação é conectada na tela (passo 9b); as variáveis `OPENROUTER_API_KEY`/`ANTHROPIC_API_KEY`/`OPENAI_API_KEY` não são lidas em produção.

- `WEB_ORIGIN` fica `https://$KB_CHAT_DOMAIN` (é a origem que o CSRF aceita).
- `ALLOWED_HOSTS` e `TRUST_PROXY` vêm do `compose.yml`.
- Chaves de IA, se usar, entram **só** aqui.

Backup (root, 0600):

```bash
sudo tee /srv/kb-chat/deploy/backup.env >/dev/null <<'EOF'
BACKUP_BUCKET=kb-chat-backups
BACKUP_NAMESPACE=<namespace do passo 3>
BACKUP_AGE_RECIPIENT=age1...
BACKUP_REGION=<região, ex. sa-saopaulo-1>
BACKUP_COMPARTMENT_OCID=<OCID do compartimento kb-chat>
EOF
sudo chmod 0600 /srv/kb-chat/deploy/backup.env
sudo /srv/kb-chat/deploy/scripts/backup-state.sh --dry-run
sudo systemctl start kb-chat-backup && sudo /srv/kb-chat/deploy/scripts/deploy.sh --status   # backup=ok ...
systemctl list-timers --all --no-pager 'kb-chat-*'   # duas linhas (backup e sessões), ambas com horário em NEXT
```

Um `backup=failed` antes deste passo é esperado: o timer pode disparar antes de o `backup.env` existir. O backup manual acima troca o status para `ok`.

👤 **DONO:** confirme o e-mail "Oracle Cloud Notifications" que chega depois do `provision.sh --apply`. Sem a confirmação, o alarme "backup ausente há 48 h" não chega.

## 6. 👤 DONO — ambiente `production` no GitHub

Em *Settings → Environments → New environment* `production`, configure:

| Tipo | Nome | Valor |
|---|---|---|
| secret | `DEPLOY_SSH_KEY` | conteúdo de `~/.ssh/kb-chat-ci` (privada) |
| secret | `DEPLOY_KNOWN_HOSTS` | saída de `ssh-keyscan -t ed25519 <IP>` |
| secret | `DEPLOY_HOST` | o IP reservado |
| variable | `KB_CHAT_DOMAIN` | `kb.<seu-domínio>` |
| variable | `DEPLOY_USER` | `deploy` (opcional) |

- Proteja o ambiente com *Deployment branches: main only*.
- Opcional: *Required reviewers*, para aprovar cada publicação.

Pelo `gh`, sem colar o valor no comando:

```bash
gh secret set DEPLOY_SSH_KEY --env production < ~/.ssh/kb-chat-ci
ssh-keyscan -t ed25519 <IP> | gh secret set DEPLOY_KNOWN_HOSTS --env production
gh secret set DEPLOY_HOST --env production        # pede o valor
gh variable set KB_CHAT_DOMAIN --env production --body kb.<seu-domínio>
```

## 7. 👤 DONO — acervo e índice (aprovar o envio)

> **Desde o KBC-198 (ADR 0042) o original do acervo é o servidor.** As seções 7, 7b e 7c valem só até a migração (7d). Depois dela, o `sync-vault.sh` recusa sem enviar nada, e o Mac só transcreve e baixa links de gravação.

O acervo vai do Mac por SSH, **nunca pelo GitHub**. Primeiro veja o que mudaria:

```bash
deploy/scripts/sync-vault.sh --host ubuntu@<IP> --dry-run
deploy/scripts/sync-vault.sh --host ubuntu@<IP> --with-models   # 1ª vez: também os modelos (~2 GB)
```

- O primeiro envio leva ~325 MB do tópico e ~720 MB do índice.
- Depois de `kb ingest` + `qmd embed` no Mac, rode de novo sem `--with-models`: só vão as diferenças.
- `--with-models` grava os modelos como o usuário da API (uid 10001) via `sudo` sem senha do usuário SSH; eles ficam em `/srv/kb-chat/qmd/cache/models`.
- O script recusa um acervo sem tópicos.
- Ele conta as remoções num dry-run antes de tudo. Com mais de `--max-delete` (200), recusa sem enviar nada nem apagar nada. Confira o acervo e, se for isso mesmo, rode de novo com `--max-delete <n>`.
- Se o índice novo falhar no smoke, o anterior volta sozinho.

### 7b. Sincronização automática pelo transcritor (KBC-100)

Com o Mac marcado **Publica no acervo**, o transcritor publica os documentos das faixas e manda o acervo à produção sozinho, no máximo a cada 30 min e só com mudança pendente:

> **Atenção: só ligue `--sync-host` depois que a release com o KBC-100 estiver em produção.** O transcritor roda o `sync-vault.sh` do checkout do Mac, mas o `install-index.sh` que vale é o da VM. Um `install-index.sh` anterior ao KBC-100 ignora `--hot` e reinicia a API. Por isso o `sync-vault.sh --hot` lê antes o script da VM (`grep -qx KB_CHAT_INSTALL_INDEX_HOT=1`, sem executá-lo). Se a linha não estiver lá, ele recusa sem mandar nada e sem tocar na API, e o transcritor mostra a sincronização como **falhou** até a release chegar à produção.

```bash
uv run --project tools/transcriber transcriber pair --api-url <url> --vault ~/dev/personal/hermetismo --sync-host ubuntu@<IP>
# ou, num pareamento já feito: transcriber run --sync-host ubuntu@<IP>   (--no-sync desliga)
```

- Roda `deploy/scripts/sync-vault.sh --host … --vault … --hot` entre um job e outro; o resultado aparece em Transcritores ("Última sincronização com a produção" ou "falhou às …").
- O rsync do lado da VM espera a trava do deploy (`flock -w 600 /srv/kb-chat/deploy/.lock`): nunca roda junto com um deploy. O limite de remoções (`--max-delete`, 200) continua valendo.
- `install-index.sh --hot` não para a API: instala o índice como `index-<hora UTC>.sqlite`, troca o link `index.sqlite` num só `rename`, escreve `qmd/cache/reload-index`; a API sobe um `qmd mcp` novo, relê o catálogo e responde em `reload-index.ack`. Sem resposta em 60 s (ou com o smoke falhando) o link volta ao índice anterior. Sem `--hot`, o script reinicia a API como antes.
- A trava `deploy/.lock` precisa existir (o primeiro deploy a cria) e ser legível pelo usuário SSH.
- Uma troca interrompida no meio (SSH caído, timeout) devolve juntos o `index.yml` anterior e o link anterior. Um `.index.sqlite.next` que sobrou de uma execução morta é substituído na próxima troca.

### 7c. 👤 DONO — o mesmo Mac atende a produção (KBC-188)

O que é enviado na produção (documentos, links, gravações, faixas) é feito por um Mac pareado com ela. O mesmo Mac atende o app local e a produção: cada um é um **perfil**, com endereço, token (Keychain) e serviço próprios. O cofre é um só, sob a mesma trava.

1. Na produção, em Configurações → Transcritores, pareie um transcritor marcado **Publica no acervo** e copie o token (aparece uma vez).
2. No Mac, cole o token quando pedir (ele vai para o Keychain, nunca para um arquivo):

```bash
uv run --project tools/transcriber transcriber --profile producao pair --api-url https://<domínio> --vault ~/dev/personal/hermetismo --sync-host nova-alexandria
```

- O serviço da produção (`br.com.nova-alexandria.transcriber.producao`) liga sozinho a cada 5 min, pega o que houver e desliga; o do app local continua ligando quando a API local o chama.
- `transcriber --profile producao service status` diz o estado; o log é `~/Library/Logs/nova-alexandria-transcriber/service-producao.log`.
- A sincronização com a produção (7b) fica com o perfil da produção, sob a trava do cofre: nunca envia enquanto o outro perfil escreve nele. O que o app local publica deixa a marca `.kb-chat-sync-pending` no cofre, e a produção a leva na próxima vez.
- Um despertar sem trabalho desliga na hora (sem anunciar "preparando"); com a produção fora do ar, também.
- Na produção, a tela Transcritores mostra o Mac **desligado** entre um despertar e outro: é o normal. Para ligá-lo na hora, no Mac: `launchctl kickstart gui/$(id -u)/br.com.nova-alexandria.transcriber.producao` (o comando que a tela sugere é o do app local).

### 7d. O servidor é o original do acervo (KBC-198, ADR 0042)

O serviço `vault-worker` da VM faz todo o trabalho com o acervo. Ele é o único que escreve no acervo e nunca transcreve. Ele:

- publica as faixas;
- converte e ingere o que é enviado pelo app (Docling, MarkItDown, LibreOffice, Firecrawl);
- classifica e liga (`kb`) e mantém os mapas (`kb-map`);
- entrega o índice novo à API (a mesma troca a quente do 7b, na própria VM).

Migração (uma vez, com a release do KBC-198 já em produção):

```bash
# no Mac: as chaves do kb (Keychain do transcritor) vão para o .env da VM, pela entrada do ssh
deploy/scripts/push-kb-keys.sh --host nova-alexandria
# no Mac: o último envio (mapas como estão, mais _extract/_convert/_duplicates/_tools). Ele segura
# a trava de publicação do cofre o tempo todo e recusa se um mapa estiver sendo escrito. No fim:
# - na VM, roda server-owns-vault.sh: confere KB_CHAT_MEDIA=on e a release; guarda o .env em
#   .env.before-vault; põe o dono 10001, as pastas do worker, o token e o perfil `vault`; sobe
#   API + worker; só então grava a marca vault/.server-owns-vault (se algo falhar, o .env volta);
# - no Mac, os perfis do transcritor que sincronizavam com esse host perdem "sync_host" e
#   "vault_path" e o LaunchAgent deles é reescrito sem KB_CHAT_VAULT: continuam transcrevendo e
#   baixando links, sem publicar nem sincronizar
# rode do checkout principal (~/dev/personal/kb-chat), nunca de um worktree: o LaunchAgent do
# perfil é reescrito apontando para o checkout de onde o comando rodou
deploy/scripts/sync-vault.sh --host nova-alexandria --hot --final
```

- Na produção, Transcritores mostra **Servidor** com "Publica no acervo"; nenhum outro pode ter essa marca (409). Não dá para mudar nem revogar o Servidor pela tela: ele vem do `KB_CHAT_VAULT_WORKER_TOKEN` do `.env`.
- Links de gravação e listas (YouTube e afins) vão para um Mac que transcreve (tipo `link-audio`): o YouTube recusa o endereço da VM. O Mac só baixa o som e o devolve; não escreve em acervo nenhum.
- Uma cópia no Mac (staging, revisões do kb no terminal): `deploy/scripts/pull-vault.sh --host nova-alexandria [--delete]`. Ela nunca volta para o servidor.
- Revisões do kb na VM (o que antes era no terminal do Mac):

```bash
cd /srv/kb-chat/deploy && sudo docker compose --env-file .env --env-file release.env exec vault-worker kb review list hermetismo --vault /vault
sudo docker compose --env-file .env --env-file release.env exec vault-worker uv run --project /opt/kb-map kb-map --vault /vault check hermetismo
```

- Pastas: `/srv/kb-chat/vault` (o original, do 10001), `/srv/kb-chat/qmd/work` (o índice de trabalho do worker; a API nunca o abre), `/srv/kb-chat/vault-worker` (estado, caches, modelos do Docling, arquivos de trabalho).
- Chaves: `KB_WORKER_OPENROUTER_API_KEY` (obrigatória para publicar), `KB_WORKER_FIRECRAWL_API_KEY` e `KB_WORKER_JINA_API_KEY` (links), só no ambiente do worker. Trocar: rode `push-kb-keys.sh` de novo e depois `sudo docker compose … up -d vault-worker`.
- Log: `sudo docker compose … logs -f vault-worker`.
- **Voltar atrás** (o Mac volta a ser o original):
  1. Traga ao Mac o que o servidor escreveu: `deploy/scripts/pull-vault.sh --host nova-alexandria --delete`.
  2. Na VM: `sudo /srv/kb-chat/deploy/scripts/server-owns-vault.sh --undo`. Saem o token e o perfil `vault`, o worker para, a API sobe sem o token (o "Servidor" é revogado) e a marca sai.
  3. Na produção, um master marca de novo um Mac como "Publica no acervo" e devolve `vault_path`/`sync_host` ao perfil dele.
- Memória: worker até 4 GB e 1,5 CPU (`VAULT_WORKER_MEM_LIMIT`, `VAULT_WORKER_CPUS`); API até 6 GB (`API_MEM_LIMIT`).

## 8. Primeiro deploy

O deploy é o merge de `develop` em `main` (**decisão do dono**), ou *Actions → Deploy → Run workflow* em `main`.

- O workflow constrói as imagens arm64 e faz o deploy do SHA.
- Ele confere que a versão no ar é aquele SHA e roda o smoke pela internet.

Para acompanhar: `devflow-deploy-run main --workflow deploy.yml --wait 20` (execução casada pelo SHA).

Smoke à mão, de qualquer lugar:

```bash
deploy/scripts/smoke.sh https://kb.<seu-domínio>
```

Ele confere: `/health`; a página com CSP e HSTS; as páginas públicas `/privacidade` e `/tutorial` sem sessão e sem cache; `/mcp` 404; `/api/v1/topics` 401 sem sessão.

As imagens do tutorial (`/assets/tutorial/*.webp`, nome com hash) saem com cache de um ano. Para trocá-las depois de uma mudança de tela, rode `pnpm tutorial:screenshots` no repositório (README, "Tutorial screenshots") e publique pelo fluxo normal.

## 9. 👤 DONO — login do Claude (opcional)

A assinatura é do dono (KBC-010 BR-5); desde o KBC-024 ele pode cedê-la, por decisão própria, a pessoas escolhidas (ADR 0019).

- Os termos do Claude Code permitem entrar com a **própria** assinatura no binário oficial, mesmo hospedado.
- Eles **proíbem** atender outras pessoas com ela. Ceder a alguém (Pessoas e permissões → "Claude do administrador") é um risco que o dono assume a cada confirmação: pode levar a limites ou ao bloqueio da conta.
- Os convidados usam o plano da casa ou as próprias chaves, salvo a quem o dono ceder a assinatura.

```bash
ssh -t ubuntu@<IP> 'cd /srv/kb-chat/deploy && sudo docker compose --env-file .env --env-file release.env exec api claude'
# dentro do Claude Code: /login → abra a URL no navegador do Mac → cole o código → /exit
```

O login fica em `/srv/kb-chat/claude` (no volume e no backup cifrado). Depois, em ⚙ Configurações → "Assinatura do Claude" → "Testar conexão".

**Assinatura cedida (KBC-024):**
- Se o login cair, cada pesquisa cedida falha com "faça login" e a assinatura fica indisponível por 10 minutos: quem a recebeu passa para a própria IA (ou fica sem IA) e a tela de pessoas avisa "não está disponível agora". Refaça o login com o comando acima e teste a conexão.
- Voltando para uma versão anterior ao KBC-113 (rollback), **não salve "Termos da transcrição"** enquanto ela estiver no ar: a versão anterior não sabe quais termos são do aprendizado e os salvaria como termos dos masters (ADR 0037, emenda 11). Ler a lista e transcrever continuam seguros.
- Antes de voltar para uma versão anterior ao KBC-024 (rollback), revogue todas as cessões (Pessoas e permissões → outra IA): a versão anterior não lê `claude-subscription` no `people.json`, e as respostas salvas da assinatura cedida ficam ilegíveis até a volta da versão nova.
- Antes de voltar para uma versão anterior ao KBC-107 (rollback), tire de todos a permissão **"Classificar nível de conteúdo"** (`content-levels`) em Pessoas e permissões e nos perfis de convite: a versão anterior lê as permissões do `people.json` com uma lista fechada e **não sobe** com uma que não conhece (todo login falha, inclusive o do dono). A partir do KBC-107 a leitura ignora permissões desconhecidas, com um aviso no log (`people.json names features this version does not know`); a primeira gravação do `people.json` nessa versão (qualquer login ou edição de qualquer pessoa) tira a permissão ignorada de **todas** as pessoas, então dê de novo depois de voltar para a versão nova. Os perfis de convite (`invite-profiles.json`) continuam com a lista fechada: um perfil com uma permissão que a versão não conhece desliga os perfis (o arquivo fica como está) até a volta da versão nova. `document-presence.json` (KBC-107) é ignorado pela versão anterior e não precisa de nada.
- A partir do KBC-159, a API regrava o `people.json` e o `invite-profiles.json` uma vez na subida, sem a permissão aposentada `media-speakers`. Essa gravação usa a lista de permissões da versão que está no ar: se ela for uma versão **anterior** a uma permissão que o arquivo já tem (rollback), essa permissão desconhecida sai do arquivo junto (a mesma regra do KBC-107). Depois de voltar para a versão nova, dê de novo as permissões que só ela conhece. Se a regravação falhar, a API sobe mesmo assim, com um aviso no log, e tenta de novo na próxima leitura.
- Antes de voltar para uma versão anterior ao KBC-109 (rollback), tire os níveis dos perfis de convite (Pessoas e permissões → Perfis de convite → Editar: desmarque os acervos com níveis, ou apague o perfil; refaça depois da volta da versão nova): a versão anterior lê `invite-profiles.json` com uma lista fechada de campos e, com um perfil que guarda níveis, **desliga todos os perfis** (o arquivo fica como está) até a volta da versão nova. Perfis sem níveis não têm a chave e continuam valendo. Os níveis já dados às pessoas ficam no `people.json` e valem na versão anterior; a chave `via` das linhas da auditoria de níveis é ignorada por ela. A partir do KBC-109, os perfis também ignoram permissões desconhecidas (com aviso no log), como o `people.json`.

## 9c. 👤 DONO — assinatura do ChatGPT (Codex), no contêiner isolado (opcional)

O Codex nunca roda no contêiner da API: roda no serviço `codex` (mesma imagem, outro usuário, só a pasta `/srv/kb-chat/codex` montada, sem `.env`, sem estado, sem o login do Claude, sem a chave de cifra; ADR 0020, KBC-027). Uma vez, na VM:

```bash
ssh -t ubuntu@<IP>
sudo install -d -o 10002 -g 10002 -m 0700 /srv/kb-chat/codex
# o contêiner do Codex nunca alcança o serviço de metadados da OCI (ADR 0020), também depois de reiniciar o Docker:
sudo install -m 0755 /srv/kb-chat/deploy/scripts/codex-egress.sh /usr/local/sbin/kb-chat-codex-egress
printf '[Service]\nExecStartPost=/usr/local/sbin/kb-chat-codex-egress\n' | sudo tee /etc/systemd/system/docker.service.d/20-kb-chat-codex-egress.conf
sudo systemctl daemon-reload && sudo /usr/local/sbin/kb-chat-codex-egress
# liga o serviço do Codex nos próximos deploys:
echo 'COMPOSE_PROFILES=codex' | sudo tee -a /srv/kb-chat/deploy/.env
cd /srv/kb-chat/deploy
sudo docker compose --env-file .env --env-file release.env up -d --wait codex
# login do dono por código (abra a URL no navegador do Mac e digite o código):
sudo docker compose --env-file .env --env-file release.env exec codex codex login --device-auth
sudo docker compose --env-file .env --env-file release.env exec codex codex login status
```

Antes de ligar, confira o isolamento na própria VM: `sudo /srv/kb-chat/deploy/scripts/codex-vm-check.sh` precisa dizer `sandbox check: ok` (se não disser, deixe o Codex desligado e reporte). Depois, na tela: ⚙ → **IA da aplicação** → "Assinatura do ChatGPT (Codex)" deve dizer "Desligada · Logado no servidor."; marque **Ligar a assinatura do ChatGPT (Codex)**. Faça o login (e o check) com o Codex desligado: antes de cada pesquisa o executor encerra processos soltos no contêiner. Para você: ⚙ → Sua IA → "Assinatura do ChatGPT". Para ceder: Pessoas e permissões → pessoa → "ChatGPT do administrador" (os termos da OpenAI também não permitem atender outras pessoas; a confirmação diz isso).

- O `codex-vm-check.sh` planta um canário no estado e no login do Claude, roda a sonda no contêiner vivo e confere o ambiente do executor; o CI prova o mesmo em todo PR, em arm64.
- O login fica em `/srv/kb-chat/codex` (no backup cifrado). Para revogar: `exec codex codex logout`.
- A sub-rede `172.30.0.0/24` é da rede `codex`; se outra rede Docker da VM já a usar, o `up` falha e diz isso.

## 9d. 👤 DONO — acervo de mídia (KBC-034; só depois do KBC-041)

A mídia fica desligada até o player completo (KBC-041) estar em produção, por decisão do dono. Para ligar, uma vez, na VM:

```bash
ssh -t ubuntu@<IP>
# a pasta da mídia (o deploy também a cria): banco SQLite e áudio convertido, do usuário do app;
# o chown/chmod corrige uma pasta que o Docker criou como root (KBC-116)
sudo install -d -o 10001 -g 10001 -m 0700 /srv/kb-chat/media
sudo chown 10001:10001 /srv/kb-chat/media && sudo chmod 0700 /srv/kb-chat/media
# o token do processador de mídia, gerado na VM direto no .env, nunca exibido (ADR 0022)
sudo sh -c 'printf "KB_CHAT_MEDIA_WORKER_TOKEN=%s\n" "$(openssl rand -base64 32)" >> /srv/kb-chat/deploy/.env'
# liga a mídia na API e o contêiner do processador (some ",codex" se o Codex já estiver ligado)
echo 'KB_CHAT_MEDIA=on' | sudo tee -a /srv/kb-chat/deploy/.env
echo 'COMPOSE_PROFILES=media' | sudo tee -a /srv/kb-chat/deploy/.env
cd /srv/kb-chat/deploy
sudo docker compose --env-file .env --env-file release.env up -d --wait api media-worker
sudo docker compose --env-file .env --env-file release.env ps media-worker   # healthy
```

- Com `KB_CHAT_MEDIA=on`, a API não sobe se `/data/media` não puder ser gravada, se faltar o token ou se uma migração falhar; o log diz o motivo (`docker compose logs api`).
- O processador roda com 1 CPU e 2 GB: a conversão de 1 h de áudio leva cerca de 1 min, sem derrubar a busca.
- Quem pode enviar: masters sempre; outras pessoas, com a permissão **Enviar áudios** em Pessoas e permissões.
- O modo de estudo (KBC-200, ADR 0043) guarda o estado de cada pessoa em `state/study.db`. O backup leva a cópia consistente `state/backup/study.db`, nunca o arquivo vivo. Para restaurar, com a API parada, copie `state/backup/study.db` para `state/study.db` (dono 10001).
- O backup diário leva uma cópia consistente de `media.db` (nunca os áudios, que vêm de quem enviou). A pasta `media/voice-prints/` fica **fora** do backup de propósito (ADR 0032): impressão de voz revogada não pode sobreviver em cópia. `media/voice-revocations.list` também fica fora, para um backup antigo não desfazer uma revogação (seção 11). Perdido o disco, cada perfil pede "Calcular de novo".
- Para desligar: `KB_CHAT_MEDIA=off` e tire `media` de `COMPOSE_PROFILES`; os arquivos ficam em `/srv/kb-chat/media`.

## 9f. 👤 DONO — levar as mídias do Mac para a produção (KBC-116, ADR 0038)

A produção só recebe mídia por esta migração: nunca transcreve de novo, e o transcritor continua no Mac. O comando é o mesmo na primeira vez e nas seguintes: leva só o que mudou, nunca apaga nada na produção e nunca sobrescreve o que mudou lá. A unidade é a gravação com as suas faixas.

**Vai:** as mídias `ready`, os arquivos de áudio, as transcrições (com o índice de "Na fala"), as correções, o aprendizado (termos e chaves), a separação de vozes e os nomes, as faixas, os assuntos, a forma de onda, os silêncios, o estado dos documentos de faixa, o histórico da fila (só o que terminou), o nível de cada mídia, a autoria, os autores que faltam no acervo, e o progresso, os marcadores e as preferências de quem existe na produção (pelo e-mail).
**Não vai:** impressões de voz, a lista de revogações, consentimentos e perfis de voz (ADR 0032); uploads incompletos e gravações com trabalho em andamento no Mac (vão na próxima vez); transcritores pareados, gastos, ajustes de mídia. O pacote nem leva essas linhas: a exportação as apaga da cópia do banco (e o `VACUUM` reescreve o arquivo) antes de calcular os hashes.
**O pacote na VM** fica em `/srv/kb-chat/media-inbox/package` entre uma execução e outra (o `rsync` seguinte manda só as diferenças): leva o progresso e os e-mails das pessoas, nenhum segredo, e só o root e o grupo do app (10001) o leem. Para apagá-lo: `ssh ubuntu@<IP> sudo rm -rf /srv/kb-chat/media-inbox/package` (a próxima vez manda tudo de novo).
**Termos:** os termos do Mac que faltam na produção entram como uma versão nova da lista; um termo que um master tirou na produção volta na importação seguinte enquanto o Mac o tiver. Tire termos no Mac, onde a transcrição roda (ADR 0038 §9).

**Antes:** a release com o KBC-116 em produção (`ssh ubuntu@<IP> sudo /srv/kb-chat/deploy/scripts/deploy.sh --status`: o `running=` é o SHA do merge ou mais novo). A importação é sempre feita pela imagem que está no ar, e as migrações do Mac e da produção têm de ser iguais: rode do checkout do Mac na mesma release (`git switch main && git pull`); senão ela recusa e diz qual lado atualizar.

### Passo a passo (primeira vez)

1. **Backup** (o serviço roda `deploy/scripts/backup-state.sh`, com o snapshot do `media.db` quando ele existe; confira que deu certo):

   ```bash
   ssh ubuntu@<IP> 'sudo systemctl start kb-chat-backup && sudo /srv/kb-chat/deploy/scripts/deploy.sh --status'   # backup=ok <hora de agora>
   ```

2. **Ligar a mídia na VM**, uma vez (seção 9d; o token é gerado na VM, direto no `.env`, e nunca aparece):

   ```bash
   ssh -t ubuntu@<IP>
   sudo install -d -o 10001 -g 10001 -m 0700 /srv/kb-chat/media
   sudo chown 10001:10001 /srv/kb-chat/media && sudo chmod 0700 /srv/kb-chat/media   # hoje ela está como root
   sudo grep -q '^KB_CHAT_MEDIA_WORKER_TOKEN=.' /srv/kb-chat/deploy/.env ||
     sudo sh -c 'printf "KB_CHAT_MEDIA_WORKER_TOKEN=%s\n" "$(openssl rand -base64 32)" >> /srv/kb-chat/deploy/.env'
   sudo sed -i '/^KB_CHAT_MEDIA=/d' /srv/kb-chat/deploy/.env && echo 'KB_CHAT_MEDIA=on' | sudo tee -a /srv/kb-chat/deploy/.env
   # acrescenta "media" aos perfis sem apagar os que já estão (ex.: codex → codex,media); rodar de novo não muda nada
   sudo sh -s /srv/kb-chat/deploy/.env <<'EOF'
   f="$1"; p="$(sed -n 's/^COMPOSE_PROFILES=//p' "$f" | tail -n 1 | tr -d "\"'")"
   case ",$p," in *,media,*) ;; *) grep -v '^COMPOSE_PROFILES=' "$f" > "$f.new"; echo "COMPOSE_PROFILES=${p:+$p,}media" >> "$f.new"; cat "$f.new" > "$f"; rm "$f.new" ;; esac
   EOF
   sudo grep '^COMPOSE_PROFILES=' /srv/kb-chat/deploy/.env   # uma linha só, com media (e codex, se já havia)
   cd /srv/kb-chat/deploy
   sudo docker compose --env-file .env --env-file release.env up -d --wait api media-worker
   sudo docker compose --env-file .env --env-file release.env ps api media-worker   # os dois healthy
   ```

3. **Sync do vault** (seção 7): os documentos das faixas e as pastas dos acervos vão antes da mídia.

   ```bash
   deploy/scripts/sync-vault.sh --host ubuntu@<IP> --dry-run
   deploy/scripts/sync-vault.sh --host ubuntu@<IP>
   ssh ubuntu@<IP> 'ls /srv/kb-chat/vault/{hermetismo,udv,udv/palavra-do-mestre}/topic.yaml'   # os três acervos
   ```

4. **Ensaio** (a API fica no ar; importa numa cópia do banco e não muda nada):

   ```bash
   deploy/scripts/push-media.sh --host ubuntu@<IP> --dry-run
   ```

   Monta o pacote em `~/.cache/kb-chat/media-package` (só lê `~/.kb-chat-media` e `~/.kb-chat`), manda por `rsync` para `/srv/kb-chat/media-inbox/package` e roda `import-media.sh --dry-run`, que confere o sha256 de cada arquivo antes de tudo e monta o estado do app só para leitura. O relatório já lista os arquivos que a execução real copiaria (`files copied`, com os bytes). Esperado hoje: `inserted 11, updated 0, unchanged 0, held 0`, `people mapped 1` (o dono), código 0. Qualquer `held` aparece com o motivo; veja a tabela abaixo antes de seguir.

5. **Migração** (a API e o processador param enquanto a importação roda, cerca de um minuto):

   ```bash
   deploy/scripts/push-media.sh --host ubuntu@<IP>
   ```

   Antes de importar, o script guarda `media/backup/media.db.before-import-<UTC>` e `state/authors.json.before-import-<UTC>`; depois sobe a pilha e roda o smoke. O relatório fica em `/srv/kb-chat/deploy/media-import-<UTC>.log`. Esperado hoje: `inserted 11`, `files copied 90`, `check ok`, código 0.

6. **Conferência:**

   ```bash
   ssh ubuntu@<IP> sudo /srv/kb-chat/deploy/scripts/import-media.sh --verify   # check ok: integrity ok, broken keys 0, index 3101/3101
   deploy/scripts/push-media.sh --host ubuntu@<IP> --dry-run                    # inserted 0, updated 0, unchanged 11, held 0
   deploy/scripts/smoke.sh https://kb.<seu-domínio>
   ```

   Na tela, como dono: a Biblioteca tem as 73 mídias (hermetismo 11, udv 33, udv/palavra-do-mestre 29); um áudio toca e pula para um minuto; "Na fala" acha uma palavra da transcrição; uma faixa abre com as correções. Como uma pessoa sem o acervo: nada aparece.

### As próximas vezes

Depois de transcrever ou editar no Mac: passos 3 a 6 (sync do vault, ensaio, migração, conferência). Só as gravações novas ou mudadas no Mac vão; uma gravação que alguém mudou na produção depois da última importação fica retida.

| Código | Significa |
|---|---|
| 0 | tudo levado e conferido, nada retido |
| 3 | algo ficou retido (listado com o motivo); o resto foi levado |
| 1 | falha: a unidade que falhou não mudou nada; a mensagem diz qual (id e título) e o relatório mostra o que entrou antes dela; corrija e rode de novo |

| Retido por | O que fazer |
|---|---|
| `acervo ausente na produção` | rode o sync do vault (passo 3) e repita |
| `escala ausente na produção` | a mídia tem nível no Mac e o acervo não tem escala na produção: crie a escala lá (Níveis) e repita; sem escala, o nível não restringiria ninguém |
| `mudou na produção desde a última importação` | alguém editou na produção: decida qual vale; a migração nunca mescla. A forma de onda e os silêncios que a produção recalcula sozinha não contam |
| `a última importação usou colunas que não existem mais` | uma migração removeu uma coluna que o livro de importações usava: decida antes de seguir (raro; as migrações só acrescentam) |
| `faixa removida no Mac` | a produção tem uma faixa que o Mac não tem mais: a migração nunca apaga |
| `arquivo diferente na produção` / `já existe na produção sem registro` | um arquivo ou mídia com o mesmo id e outro conteúdo: investigue antes |
| `em andamento no Mac` | termine o preparo no Mac (fila, corte); vai na próxima |

**Níveis:** o nível vai na primeira importação e depois é da produção (uma atualização nunca o muda). Um nível que a escala da produção não tem (os ids são fixos; um nível recriado ganha sufixo, como `ci-2`) chega como "Sem nível", só para masters, e o relatório diz o código do Mac. Hoje nenhuma mídia tem nível e nenhuma escala existe: quando um master criar a escala na produção, as mídias vão para o nível mais baixo (ADR 0036 §4).
**Pessoas:** pelo e-mail. Quem não existe na produção não leva progresso nem marcadores (o relatório conta); a autoria registrada vai como está.

### Rollback

1. Pare a API e o processador; ponha o banco de antes no lugar; devolva os autores; suba:

   ```bash
   ssh -t ubuntu@<IP>
   cd /srv/kb-chat/deploy && S=<UTC do relatório>
   sudo docker compose --env-file .env --env-file release.env stop api media-worker
   sudo sh -c "cd /srv/kb-chat/media && mkdir -p ../media.after-import-$S && mv media.db media.db-wal media.db-shm ../media.after-import-$S/ 2>/dev/null; cp -p backup/media.db.before-import-$S media.db && chown 10001:10001 media.db"
   sudo cp -p /srv/kb-chat/state/authors.json.before-import-$S /srv/kb-chat/state/authors.json
   sudo docker compose --env-file .env --env-file release.env up -d --wait
   ```

2. Na primeira importação também há `before-import` do banco: com a mídia ligada no passo 2 a API já criou um `media.db` vazio, e o script o guardou antes de importar; o item 1 vale igual. Se não houver arquivo `before-import` com o UTC do relatório, mova `media.db*` para `media.after-import-$S/` e suba (a API cria um banco vazio), ou desligue a mídia (seção 9d). O script guarda os cinco últimos pontos de cada tipo e apaga os mais velhos.
3. Os arquivos copiados ficam em `media/audio` e `media/transcripts`, sem linha que os cite (não aparecem); a lista está no relatório (`--json` no ensaio).
4. Nunca toque em `media/voice-prints/` nem em `media/voice-revocations.list` (seção 11).
5. Voltar a imagem para antes do KBC-116 (`rollback.sh`) é seguro: a migração 32 só criou a tabela `media_imports`, que a versão anterior ignora.

## 9b. 👤 DONO — IA da aplicação (na tela, depois do primeiro deploy)

Tudo pela interface (ADR 0016, KBC-022); nada no `.env`.

1. Entre como dono → ⚙ Configurações → **IA da aplicação** → **Conectar OpenRouter**. O OpenRouter pede login e "Authorize"; você volta para a Nova Alexandria com "Conta conectada.". (Alternativa: "Colar uma chave" com uma chave criada em openrouter.ai/settings/keys.) A chave que você usa no Mac fica no Mac: em produção, conecte de novo aqui.
2. Confira "Pedidos gratuitos hoje: 0 de 50". Com **US$ 10 comprados uma vez** na conta do OpenRouter, o limite dos modelos gratuitos sobe para 1000 por dia (sem gastar os créditos com os modelos `:free`).
3. "Modelos gratuitos": deixe "Escolher automaticamente". "Modelo pago de reserva": deixe vazio (custo zero).
4. "Para quem": o padrão "Plano da casa" atende quem não tem IA própria, com 5 pesquisas por dia. Em **Pessoas e permissões**, ajuste por pessoa (IA, "Usar sempre", pesquisas por dia, reserva paga com teto mensal) ou em lote ("Aplicar às selecionadas" / "Aplicar a todos os usuários").
5. Para você: ⚙ → IA → escolha "Assinatura do Claude" (passo 9) ou outra IA sua.

## 9e. 👤 DONO — quadro dos projetos (hub do devflow)

O quadro é uma pilha separada do kb-chat, que só compartilha o Caddy. Se ele cair, o produto continua. Os dados e o `hub.env` ficam em `/srv/kb-chat/board`, no backup cifrado. Um deploy do kb-chat precisa ter rodado antes, porque é ele que cria a rede `kb-chat-board-edge`.

1. **DNS:** crie um host novo para o quadro (ex.: `quadro.<seu-domínio>`, ou outro subdomínio do DuckDNS) apontando para o IP reservado. Coloque esse host em `KB_CHAT_BOARD_DOMAIN` no `/srv/kb-chat/deploy/.env` e reinicie o Caddy:

   ```bash
   cd /srv/kb-chat/deploy && sudo docker compose --env-file .env --env-file release.env up -d web
   ```

2. **Google:** no [Console de credenciais](https://console.cloud.google.com/apis/credentials), crie um cliente OAuth do tipo *Web application*, com o URI de redirecionamento `https://<host do quadro>/auth/callback`.
3. **Instalar** (no Mac, na cópia do `devflow-harness`):

   ```bash
   deploy/hub/install.sh ubuntu@<IP> https://<host do quadro> <e-mail do dono>
   ```

   A primeira execução cria o `hub.env` com segredos novos e para. Preencha `BOARD_HUB_GOOGLE_CLIENT_ID` e `BOARD_HUB_GOOGLE_CLIENT_SECRET` com `sudo nano /srv/kb-chat/board/hub.env` e rode o comando de novo.
4. **Conferir:** `curl -sS https://<host do quadro>/health` responde `{"ok":true}`. Para provar a atualização ao vivo pelo Caddy, abra o quadro e, com o mesmo projeto, rode `devflow-board log <ID> "teste"`: o passo aparece na tela sem recarregar.
5. **Ligar um projeto:** dentro do projeto, no Claude Code, rode `devflow-board connect`. O navegador abre, você entra com Google, clica em Autorizar e pronto; depois faça commit do `.claude/harness.json`. Funciona em qualquer máquina com o harness instalado, sem SSH nem token para copiar. Quem criou o quadro convida com `devflow-board invite pessoa@gmail.com` (`--role view` para só leitura), e a pessoa roda o mesmo `connect` no computador dela. Detalhes no README do `devflow-harness`, em "Project board".

Atualizar o hub é repetir o passo 3: as páginas abertas pegam a versão nova sozinhas. O `/srv/kb-chat/board/data` pertence ao uid 10003.

## 10. Rotina

| O quê | Como |
|---|---|
| Publicar | merge em `main` (o dono decide) |
| Voltar uma versão | `ssh ubuntu@<IP> sudo /srv/kb-chat/deploy/scripts/rollback.sh` (ou `rollback.sh <sha>`; `--list` mostra o histórico). Um segundo rollback continua voltando (C → B → A), nunca volta para a versão da qual saiu **Atenção (ADR 0017):** a primeira versão com o KBC-022 cifra as chaves de IA salvas; voltar para uma versão anterior a ela deixa essas chaves ilegíveis (as pessoas e o master conectam de novo, ou restaure o backup do estado de antes do deploy, passo 11) |
| O que está no ar | `ssh ubuntu@<IP> sudo /srv/kb-chat/deploy/scripts/deploy.sh --status` (tag das imagens em execução e saúde do backup: `ok`, `failed`, `stale` ou `never`) |
| Atualizar o acervo | `deploy/scripts/sync-vault.sh --host ubuntu@<IP>` |
| Levar as mídias novas do Mac | depois do sync: `deploy/scripts/push-media.sh --host ubuntu@<IP> --dry-run`, depois sem `--dry-run` (seção 9f) |
| Logs | `ssh ubuntu@<IP> 'cd /srv/kb-chat/deploy && sudo docker compose --env-file .env --env-file release.env logs -f --tail 200'` |
| Saúde | `curl -s https://kb.<seu-domínio>/health` (`degraded` = QMD parado, busca pelo `kb`) |
| Uso de recursos | `ssh ubuntu@<IP> 'sudo docker stats --no-stream; free -h; df -h /srv/kb-chat'` |
| Backups | `systemctl list-timers kb-chat-*`; `journalctl -u kb-chat-backup`. Uma falha grava `failed` em `deploy/backup-status`, e todo deploy mostra um aviso. Sem backup por 48 h, o alarme do OCI manda e-mail. Há 28 dias para agir antes de a lifecycle apagar o último backup. A VM só cria objetos: a retenção de 30 dias é a lifecycle policy do bucket (`BACKUP_KEEP_DAYS` no `oci.env`) |
| Sessões abandonadas | timer `kb-chat-sweep-sessions` (diário, apaga arquivos sem uso há 31 dias) |
| Atualizações do sistema | unattended-upgrades, com reboot às 05:30 UTC quando precisa; os contêineres voltam sozinhos |

O deploy falhou (imagem com a revisão errada, `compose up`, tag em execução diferente, smoke)? O `deploy.sh` já voltou para a versão anterior, e o workflow fica vermelho. Leia `gh run view <run> --log-failed` e os logs da API antes de tentar de novo.

## 11. Restaurar o estado

```bash
oci os object list --namespace <ns> --bucket-name kb-chat-backups --prefix state/ --output table
oci os object get --namespace <ns> --bucket-name kb-chat-backups --name state/kb-chat-state-<stamp>.tar.zst.age --file backup.age
age --decrypt --identity ~/.config/kb-chat/backup-age.key backup.age |
  ssh ubuntu@<IP> sudo /srv/kb-chat/deploy/scripts/restore-state.sh -
```

- O arquivo é extraído numa pasta temporária primeiro; links e caminhos inesperados são recusados.
- O estado atual fica guardado em `/srv/kb-chat/state.before-restore-<stamp>`.
- **O acervo (KBC-198)** tem arquivos próprios em `vault/`: um completo aos domingos (`…-whole…`) e, nos outros dias, só o que mudou (`…-changes…`). Para restaurar, pare o worker, extraia o completo mais recente e depois cada parcial seguinte, em ordem:

  ```bash
  for name in <completo> <parcial 1> <parcial 2>; do
    oci os object get --namespace <ns> --bucket-name kb-chat-backups --name "vault/$name" --file v.age
    age --decrypt --identity ~/.config/kb-chat/backup-age.key v.age |
      ssh ubuntu@<IP> sudo tar -C /srv/kb-chat --extract --zstd --listed-incremental=/dev/null --file -
  done
  ```

  O índice não está no backup: depois de restaurar, o worker o refaz (`kb index`, `qmd embed`) e o entrega à API.
- **Perfis de voz (ADR 0032):** `media/backup/media.db` pode ser de antes de uma revogação. Restaure só `media.db` e **nunca** toque em `/srv/kb-chat/media/voice-revocations.list` nem em `media/voice-prints/`: essa lista, só com ids, é o que impede o consentimento revogado de voltar. Ao subir, a API revoga de novo cada perfil da lista; o relatório mostra a data desse arranque e "lista de revogações" como quem revogou.
- **Disco perdido, com a lista junto, ou linha ilegível na lista:** o log diz `voice revocation list is lost`, a tela "Perfis de voz" avisa, e cadastrar, "Calcular de novo" e receber impressões respondem 409 (revogar continua funcionando). Isso vale em qualquer ordem: uma API que subiu no disco vazio não escreve nada na lista, e a lista começa com o primeiro consentimento. Restaure o backup **mais recente**. Depois, confira com o dono se houve revogação depois da data desse backup e revogue de novo cada uma pela tela. Só então marque a lista como conferida:

  ```bash
  F=/srv/kb-chat/media/voice-revocations.list
  sudo sh -c "printf '\nvoice-revocations v1\n' >> $F && chown 10001:10001 $F && chmod 600 $F"
  ```

- **Lista exposta:** o log diz `voice revocation list is exposed` e a tela avisa: o arquivo não é do usuário da API (10001) ou não está em 0600. Nada da lista é aplicado no arranque e cadastrar, "Calcular de novo" e receber impressões respondem 409 (revogar continua funcionando). A API não aperta o arquivo sozinha, porque alguém pode ter escrito nele. Confira se cada id da lista é de uma revogação de verdade (o relatório mostra as revogações; id de consentimento em vigor na lista é suspeito e deve sair da lista), depois rode o mesmo comando acima e reinicie a API.

- **Revogação fora da lista:** se a lista não pôde ser gravada (disco cheio, permissão), revogar responde 503 e a tela avisa: o perfil e a impressão já foram apagados, falta a linha na lista. Libere o espaço ou corrija a permissão (sem deixar o arquivo aberto) e reinicie a API: todo arranque grava na lista as revogações que o banco tem e ela não. Se o arranque ainda não conseguir, o log diz `voice revocation list could not be written`. Não restaure backup antes disso.

Ensaio sugerido: um a cada trimestre.

## 12. Reconstruir a VM (perdida ou recuperada)

1. A VM foi só parada por ociosidade? Ligue-a no Console. Os volumes ficam intactos.
2. Para recriar: termine a instância **sem** apagar o block volume e rode `provision.sh --apply`. Ele recria a VM, reanexa o volume e mantém o IP reservado.
3. Depois rode `bootstrap-vm.sh` (o `.env` antigo continua no volume) e dispare o workflow Deploy.

## 13. Custo (ficar no Always Free)

- `provision.sh` recusa formas e tamanhos pagos.
- O orçamento `kb-chat-budget` (US$ 1/mês) manda e-mail no primeiro centavo.
- Não crie outra VM A1, nem volumes além de 200 GB no total, nem backups de volume além de 5.
- Confira mensalmente em *Billing → Cost Analysis*: deve ficar US$ 0,00.
