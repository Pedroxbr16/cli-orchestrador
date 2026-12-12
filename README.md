# Oraculo

Chat de terminal para trabalhar com agentes de desenvolvimento. Abra
`oraculo` na raiz do seu projeto, descreva o que quer fazer e continue a
conversa ali. O modo automático escolhe um perfil pelo assunto. As
respostas podem trazer tabelas, listas, blocos de código e diffs.

O Oraculo usa **OpenAI via Codex**, **Anthropic via Claude Code** e
**OpenCode V2 via API de texto**. Os agentes trabalham em **somente leitura**:
analisam, planejam e propõem mudanças. O Oraculo valida as propostas e só
escreve no checkout após confirmação.

## Instalação

No Linux/WSL, com Node 24+, npm e Git, rode na pasta do Oraculo:

```bash
npm ci
npm link
oraculo
```

Sem `npm link`, use `npm run dev` na pasta do Oraculo. Para analisar
um projeto pelo Codex ou pelo Claude Code, use a raiz de um repositório Git
com pelo menos um commit e autentique o CLI do provedor.

## Primeiro uso no chat

1. Abra `oraculo` e envie sua tarefa. Em um projeto sem perfis que permita
   escrita, o chat instala automaticamente `frontend`, `backend`, `infra`,
   `developer` e suas referências. Eles usam Codex por padrão. A instalação
   preserva arquivos existentes.
2. Digite algo como `Compare duas formas de organizar o layout do dashboard`
   e pressione Enter. O banner some ao enviar a primeira tarefa, e o
   chat mostra o perfil que respondeu.
3. Continue com uma pergunta de acompanhamento, por exemplo `Agora mostre
   a ideia em uma tabela`. O último turno e trechos de até cinco turnos
   anteriores entram como referência quando perfil, provedor e modelo
   coincidem. Os trechos usam no máximo 6 KiB no prompt e são compactados
   localmente, sem uma chamada adicional ao modelo. O chat também leva
   fatos da sessão, como caminhos revisados, arquivos aplicados e o resultado
   do último teste, entre perfis. Pedidos recentes entram como trechos curtos
   somente no mesmo provedor. `/new` limpa esse contexto.

| No chat | O que faz |
| --- | --- |
| `Ctrl+P` ou `/` com o prompt vazio | Abre a paleta pesquisável; use `↑` / `↓`, Enter e Esc |
| `?` com o prompt vazio ou `/atalhos` | Mostra os atalhos do chat |
| `Ctrl+O` ou `/atividade` | Mostra etapas e resumos recentes da conversa |
| `/connect` | Mostra o status e abre o login oficial dos provedores |
| `Ctrl+X`, depois `A`, ou `/escolher` | Fixa um perfil ou volta ao modo automático |
| `Alt+P`, `Ctrl+X` seguido de `M`, ou `/models` | Escolhe o modelo; a seleção é salva no perfil |
| `Ctrl+X`, depois `N`, ou `/new` | Começa outra conversa com contexto e contadores vazios |
| `/context` | Mostra a janela informada pelo provedor e as informações disponíveis para o próximo turno |
| `/salvar` | Guarda localmente um ponto de retomada da conversa |
| `/resume [id]` | Abre o seletor de conversas salvas ou carrega pelo ID |
| `Ctrl+J` | Adiciona uma linha ao rascunho; Enter envia a mensagem completa |
| `/uso` | Mostra tokens, janela de contexto e cota, quando disponíveis |
| `Alt+T` ou `/thinking` | Mostra ou oculta o progresso e os resumos do provedor neste chat |
| `/aplicar` | Revisa o diff proposto; use `/aplicar confirmar` para gravar ou `/aplicar cancelar` para descartar |
| `/fazer <tarefa>` | Pede um plano e um diff, testa em worktree e deixa a proposta disponível para revisão |
| `/retomar [id]` | Lista ou carrega uma proposta salva, sem restaurar a aprovação |
| `/agent config <perfil>` | Consulta engine, modelo e esforço do perfil |
| `/sair` | Encerra o chat |
| Tab / ↑ / Esc | Completa comandos, recupera entradas ou interrompe o turno em andamento |

Você pode colar um bloco de código de uma vez: quando o terminal oferece
colagem delimitada, as linhas ficam no rascunho até você pressionar Enter.
O que você digitar enquanto o agente responde também fica no próximo rascunho,
sem envio automático. Fora de um terminal interativo, os menus usam números
e os comandos de texto continuam disponíveis.

Use `/salvar` durante a conversa e `/resume` ao voltar ao mesmo projeto.
O ponto de retomada guarda o último turno, o histórico compactado e até
três pedidos recentes em `.oraculo/conversations/`, com o mascaramento usual
de credenciais. A seleção de perfil continua sendo a do chat atual.
Para retomar um diff, use `/retomar`; `/resume` não recupera propostas
nem aprovações. `/clear` também inicia uma nova conversa, como `/new`.

`/models` consulta o catálogo do Codex ou do servidor OpenCode V2; no Claude
Code, oferece os aliases `sonnet`, `opus` e `haiku`. Use `/models <perfil>`
para escolher diretamente qual perfil será atualizado.

A barra do chat mostra **Modelo**, **Provedor** e **Effort** no prompt, na
paleta e durante a resposta. No modo `auto`, os campos ficam **a definir**
antes do primeiro turno. Entre mensagens, a barra mostra o último perfil
que respondeu; ao enviar, mostra o perfil escolhido para o novo turno.
O esforço configurado é aplicado pelo Codex. Quando há um diff pendente, o
prompt indica se ele precisa de revisão ou de confirmação.

Durante a execução, **Thinking** mostra a atividade do agente e os resumos
oficiais que o Codex envia, quando disponíveis. O Claude Code informa
progresso sem exibir deltas de pensamento; a API de texto do OpenCode V2
fornece somente a resposta final, então o chat mostra o indicador de espera.

`/fazer` exige uma base Git sem mudanças nos arquivos rastreados e
`workflow.test` no `oraculo.config.json`, como `["npm", "--ignore-scripts", "test"]`.
O comando roda em uma worktree temporária criada do commit analisado, sem copiar
arquivos locais não rastreados. Configure um comando de teste confiável:
a worktree separa os checkouts, mas o processo mantém o acesso do seu usuário.
Se o teste passar, use `/aplicar` para revisar e `/aplicar confirmar` para escrever
no checkout, sem criar commit. Mudanças na base ou nos arquivos revisados
invalidam a aprovação. A auditoria em `.oraculo/logs/agents.jsonl` associa os
eventos por ID e não grava o texto da tarefa, do diff ou dos logs do teste.

Para retomar propostas entre sessões, acrescente `"chat": { "persistProposals": true }`
ao `oraculo.config.json`. O Oraculo guarda apenas o diff e os dados de validação
em `.oraculo/proposals/` depois que `/fazer` passa ou que uma proposta manual é
revisada. `/retomar` carrega a única proposta pendente ou lista os IDs quando há
mais de uma. Revise de novo com `/aplicar` antes de confirmar. O registro salvo é
removido no descarte ou imediatamente antes da tentativa de aplicação, para que
uma segunda sessão não possa aplicar a mesma proposta.

Com `"retryOnce": true` dentro de `workflow`, uma falha de teste pode gerar
uma única tentativa de correção. O agente recebe o diff, o código de saída e
um recorte do log com redação de credenciais reconhecidas. O Oraculo testa
um diff revisado em worktree e segue exigindo confirmação para aplicá-lo.

`ask` e `route` permanecem disponíveis para scripts. No chat, apenas digite
a tarefa; `/rota <tarefa>` é opcional e explica a seleção sem usar um modelo.
Para trocar o provedor de um perfil no chat, use, por exemplo,
`/agent config backend engine claude` e depois `/agent config backend model sonnet`.

### Roteamento por intenção

O modo `auto` usa a classificação local por padrão. Para consultar um modelo
quando dois perfis ficam próximos ou o pedido não tem sinais claros, configure
o servidor [OpenCode V2](#conectar-opencode-v2) e acrescente ao `oraculo.config.json`:

```json
{
  "routing": {
    "semantic": { "model": "provedor/modelo", "timeoutMs": 4000 }
  }
}
```

O classificador recebe o pedido e um catálogo curto de perfis elegíveis, sem
histórico, memória, conhecimento recuperado ou arquivos do projeto. Casos claros
continuam locais; se a resposta for inválida, o serviço falhar ou o modelo não
escolher um perfil, o Oraculo usa a rota local. Para testar explicitamente, use
`/rota --semantica <tarefa>` ou `oraculo route --semantic "<tarefa>"`.
Perfis podem declarar `routing.when`, `routing.avoid` e até três `routing.examples`
no `agent.yaml` para explicar quando suas skills se aplicam.

A recuperação de knowledge usa os termos do pedido e inclui o caminho e a
linha inicial de cada trecho. Veja as referências com `oraculo knowledge search "<consulta>"`.
A busca de knowledge usa os documentos locais do projeto.

### Conectar provedores pelo chat

Abra `/connect` e escolha uma opção, ou use `/connect codex`,
`/connect claude` ou `/connect opencode`. O Oraculo consulta o status sem
enviar tarefas. Selecionar um provedor entrega temporariamente o terminal
ao login oficial; ao fechar o login, você volta à mesma conversa.

| Provedor | Fluxo |
| --- | --- |
| OpenAI via Codex | Abre `codex login` e verifica com `codex login status`. |
| Anthropic via Claude Code | Abre `claude auth login` e verifica com `claude auth status`. |
| OpenCode V2 | Conecta provedores do servidor V2 já [configurado](#conectar-opencode-v2) pelo seletor oficial `opencode auth login`. O status verifica o acesso à API, não o login de cada provedor interno. |

Instale o CLI correspondente antes de iniciar o login. As credenciais ficam
com o provedor; não cole chaves nem códigos de autorização no prompt do Oraculo.
Conectar uma conta não muda o perfil ativo. Use `/escolher` ou
`/agent config <perfil> engine <codex|claude|opencode>` para selecionar o engine.

### Tokens, contexto e limites

- **Tokens**: entrada e saída reportadas pelo engine. O total da sessão soma
  os turnos medidos e indica quando a cobertura é parcial.
- **Contexto**: espaço restante na janela do modelo durante o último turno
  medido. O Claude Code fornece essa informação; `codex exec --json` informa
  os tokens do turno, mas não a ocupação da janela. Uma janela não informada
  aparece sem estimativa.
- **Cota da conta**: porcentagem restante e renovação quando conhecidas.
  O Codex consulta os limites do login ChatGPT; o Claude Code usa eventos
  de limite do turno; o OpenCode consulta os limites Go e orçamentos
  Console do workspace. A API de texto do OpenCode V2 não informa tokens
  usados por turno. `/uso` atualiza os limites consultáveis sem gerar uma
  resposta de IA. Limites ausentes aparecem como não informados.

Para preparar projetos por script, `oraculo init --specialists --dry-run`
mostra os arquivos que seriam criados; remova `--dry-run` para instalar.
O `init` sem `--specialists` cria apenas a estrutura base.

> Migração de `maestro`: renomeie `maestro.config.json` para
> `oraculo.config.json` e `.maestro/` para `.oraculo/` e rode `npm link`
> novamente. O binário antigo pode ser removido com `npm unlink -g maestro`.

## Diagnóstico

```bash
oraculo doctor
```

Verifica Node, npm, Git, Codex, OpenCode, configuração, agente padrão e
repositório. Mostra as permissões e o bloqueio dos agentes.

As verificações usam `--version` e `git rev-parse`, com timeout de 5 segundos,
sem prompts de IA nem operações remotas. São diagnósticos de instalação,
não tarefas autorizadas pelo Git Guard. Autenticação e quota não são verificadas.

`OK` indica sucesso; `AVISO` indica limitações ou engine opcional ausente;
`ERRO` indica configuração inválida, Node incompatível, npm/Git indisponível
ou agente padrão desconhecido/indisponível. Retorna 1 se houver erros e 0 caso
contrário. Um diagnóstico sem erros não significa que o ask está liberado.

## Comandos protegidos (Fase 3)

Execute na raiz do repositório:

```bash
oraculo exec -- git status --short
oraculo exec -- git diff --stat
oraculo exec -- git log --oneline --max-count=10
oraculo exec -- git branch
oraculo exec -- git branch feature/minha-feature
oraculo exec -- git add src/
oraculo exec -- git commit -m "Minha alteração"
oraculo exec --dry-run -- git push origin feature/minha-feature
```

O separador `--` encaminha os argumentos seguintes ao comando Git.
O executor recebe argumentos separados e nunca usa shell. Não aceita uma
string como `"git status && git push"`.

O `--dry-run` valida a política e não inicia processos, nem altera arquivos.
Ele não confirma a validade do repositório, a URL remota ou a disponibilidade
de autenticação. Um comando negado continua negado em dry-run.

### Operações suportadas

| Operação | Requisitos |
| --- | --- |
| status, diff, log, branch (listagem), remote -v | filesystem e Git local com leitura |
| add, commit -m, branch (criação) | filesystem e Git local em read-write |
| ls-remote origin | leitura local e Git remoto com leitura |
| fetch origin | escrita local e Git remoto com leitura |
| push origin feature | leitura local e Git remoto em read-write; proteções adicionais |

A lista de flags é deliberadamente limitada. Exemplos: status aceita
`--short`, `--branch` e `--porcelain`; diff aceita `--cached`, `--stat`,
`--name-only`, `--name-status`, `--check` e caminhos depois de `--`;
log aceita `--oneline`, `--all`, `--decorate` e `--max-count=N`.

Shells, wrappers, executáveis diferentes de Git, aliases, opções globais
(`-c`, `-C`, `--git-dir`), flags desconhecidas, caminhos externos,
`pull`, `reset`, `clean` e exclusão de branches locais são recusados.
`gh pr create` e `glab mr create` também são recusados.

Push exige exatamente um remote e uma referência explícita. O destino é
normalizado antes de verificar as proteções: `feature:main` é push para main.
Push implícito, `--all`, `--mirror`, `--tags` e curingas são recusados.
Force push (`--force`, `-f`, `--force-with-lease` ou `+` no refspec) e
exclusões (`--delete`, `-d` ou refspec vazio na origem) exigem liberação
explícita. Para tags, use o destino completo `refs/tags/nome`.

### Limites do transporte e do repositório

- Remotes devem ter uma única URL HTTPS, sem usuário, senha, query ou fragmento.
  SSH, caminhos locais, protocolos customizados e reescrita de URL são recusados.
- Hooks, assinatura automática, pagers, diff externo, textconv, recursão em
  submódulos e credential helpers são desativados no processo do Git.
  Operações que dependem de um credential helper falham sem solicitar login.
- Repositórios com filtros (incluindo Git LFS), partial clones, proxies Git ou
  helpers customizados são recusados antes da operação.
- Worktrees/diretórios Git externos e execução a partir de subdiretórios ainda
  não são suportados. Configure e execute na raiz.
- O executor usa o Git instalado no PATH e confia no sistema local. Não é um
  sandbox para código arbitrário nem protege contra alterações concorrentes
  feitas fora do Oraculo.
- Timeout e Ctrl+C encerram o processo; no Linux/WSL, o grupo de subprocessos
  também é encerrado em falhas. A execução retorna stdout, stderr, exitCode e
  duração. Não há persistência de comandos, prompts ou credenciais em logs.

## Configuração por projeto

O arquivo `oraculo.config.json` é lido no diretório atual. Sem arquivo, ou
quando campos são omitidos, estes defaults são aplicados:

```json
{
  "agents": { "default": "opencode" },
  "permissions": {
    "filesystem": "read-write",
    "gitLocal": "read-write",
    "gitRemote": "disabled"
  },
  "git": {
    "protection": {
      "forcePush": false,
      "pushMain": false,
      "pushDevelop": false,
      "deleteRemoteBranch": false,
      "deleteRemoteTag": false
    }
  },
  "runtime": { "timeout": 300000 }
}
```

Opcionalmente, inclua `"project": { "name": "meu-projeto" }`.
Os níveis de acesso são `disabled`, `read-only` e `read-write`.
As proteções usam a convenção de **permissão**: `false` bloqueia a operação;
`true` a libera, ainda respeitando os demais níveis de acesso.
`runtime.timeout` é um inteiro positivo em milissegundos, aplicado por processo.

JSON inválido, arquivo vazio, campos desconhecidos e tipos incorretos geram
erro claro antes de executar a tarefa. Configuração global ainda não é suportada.

Inspecione a configuração efetiva (arquivo + defaults) sem editar nada:

```bash
oraculo config
oraculo config agents.default
oraculo config permissions.gitLocal
```

A saída indica `source` (`oraculo.config.json` ou `defaults (arquivo
ausente)`). Caminho pontilhado desconhecido ou malformado gera erro claro;
chaves herdadas (`constructor` etc.) são recusadas. Exige leitura do
filesystem.

Altere qualquer chave por comando, com validação e escrita atômica
(temporário + rename; falha não toca no arquivo):

```bash
oraculo config set agents.default revisor
oraculo config set runtime.timeout 60000
oraculo config set git.protection.forcePush true
oraculo config unset project.name
```

O valor é interpretado como JSON (`true`, `60000`) ou texto puro
(`revisor`). Tipos, enums e limites são os do schema: valor inválido,
caminho inexistente e segmentos como `__proto__` são recusados. `unset`
remove a chave (podando objetos esvaziados) e o default volta a valer.
Exige filesystem em read-write. Para a base inicial, use `oraculo init`.

## Sintaxe de agentes

```bash
oraculo ask "analise o projeto"
oraculo ask codex "analise o projeto"
oraculo ask claude "analise o projeto"
oraculo ask opencode "analise o projeto"
```

Um único argumento seleciona `agents.default`; com dois ou mais, o primeiro
é o agente explícito. Perfis **Codex ou Claude Code com permissões efetivas
read-only** (filesystem e Git local) executam em modo somente leitura. OpenCode
e qualquer perfil com escrita terminam em `AGENT_POLICY_UNSUPPORTED` antes de
iniciar o engine.

## Agents personalizados (Fase 4)

```bash
oraculo agents
oraculo agent options
oraculo agent create backend-developer --engine codex --role developer
oraculo agent create revisor --engine codex --role reviewer --model gpt-5.6-terra --reasoning-effort high
oraculo agent create arquiteto --engine codex --role architect --model gpt-6-astra --reasoning-effort high
oraculo agent show backend-developer
oraculo agent run backend-developer "implemente o endpoint"
```

`create` gera `agents/<nome>/agent.yaml` e `prompt.md`, sem sobrescrever
pastas ou arquivos existentes. O engine padrão para criação é OpenCode.
`--model` é opcional e define o modelo do engine naquele perfil
(por exemplo, `gpt-6-astra` no Codex, `sonnet` no Claude Code
ou `provedor/modelo` no OpenCode); omitido,
o engine usa o modelo padrão dele. O Oraculo repassa o valor sem validar
catálogo — modelo desconhecido é erro do engine, não do Oraculo.

Troque engine, papel, modelo ou descrição sem abrir YAML na mão:

```bash
oraculo agent update arquiteto --model gpt-6-astra --reasoning-effort high
oraculo agent update developer --engine opencode --model opencode/muse-spark-1.3-contributor-free --reasoning-effort xhigh
oraculo agent update developer --clear-model --clear-reasoning-effort
```

`update` valida tudo pelo mesmo schema da criação (engine inválido, papel
vazio e modelo vazio são recusados sem gravar), nunca toca no `prompt.md` e
exige filesystem em read-write. `--reasoning-effort` aceita `low`,
`medium`, `high` ou `xhigh`; `--clear-reasoning-effort` volta ao padrão
do engine. Sem flags, informa que não há o que atualizar. Skills continuam editadas no YAML; permissões e escopo de escrita
em knowledge também podem ser alterados por comando.

### Permissões por comando

Consulte ou altere as permissões de um perfil sem editar YAML:

```bash
oraculo agent permissions developer
oraculo agent permissions developer --worktree read-only
oraculo agent permissions developer --git-local read-write --git-remote disabled
oraculo agent permissions developer --knowledge both
```

`--worktree` é um atalho que aplica o mesmo nível a `filesystem` e
`gitLocal`. Os níveis são `disabled`, `read-only` e `read-write`.
`--knowledge` aceita `disabled`, `project`, `global` ou `both`. A permissão
efetiva continua limitada pela configuração do projeto; um perfil nunca amplia
o limite definido em `oraculo.config.json`. Tornar Codex ou Claude gravável não
libera execução com escrita: os adapters seguem bloqueando esse caso até existir
enforcement seguro.

No chat, os equivalentes são:

```text
/agents
/agent options
/agent config developer
/agent config developer engine claude
/agent config developer model opencode/muse-spark-1.3-contributor-free
/agent config developer effort xhigh
/agent config developer model default
/agent config developer effort default
/permissions developer
/permissions developer worktree read-only
/permissions developer git-remote disabled
/permissions developer knowledge both
/worktrees
/worktree create experimento
/worktree remove experimento
```

Esses comandos são tratados pelo REPL e nunca são enviados como prompt ao
agente. Por isso `/agents` não produz mais `AGENT_POLICY_UNSUPPORTED`.
`/agents` mostra engine e modelo atuais; `/agent options` lista os formatos
aceitos por engine. Como os catálogos dependem da conta e dos provedores,
o Codex lista os disponíveis em `/model`, o Claude Code aceita aliases como
`sonnet`, `opus` e `haiku`, e o OpenCode fornece `opencode models`.
Ao trocar o engine pelo chat, o modelo anterior é removido e o novo engine
volta ao padrão. Edite os dois arquivos para especializar o perfil. Nomes usam letras
minúsculas, números e hífens (até 64 caracteres); nomes de engines são reservados.

```yaml
name: backend-developer
description: Especialista em backend Node.js
engine: codex
model: gpt-6-astra
reasoningEffort: high
role: developer
skills:
  - nodejs
knowledge:
  - global/coding-standards
knowledgeWrite: both
permissions:
  filesystem: read-write
  gitLocal: read-write
  gitRemote: disabled
prompt: ./prompt.md
```

O nome do YAML deve corresponder à pasta. `model` é opcional (1 a 200
caracteres, sem `-` inicial); `reasoningEffort` também é opcional e aceita
`low`, `medium`, `high` ou `xhigh`; campos desconhecidos, tipos incorretos,
chaves duplicadas, aliases YAML, arquivos vazios e engines não suportados são
rejeitados. YAML e prompt aceitam até 64 KiB cada. O prompt deve ser um arquivo
diretamente dentro da pasta do agent; symlinks e caminhos externos são recusados.

`show` exibe o perfil, prompt, permissões efetivas e estado de execução.
`agents` lista perfis válidos e erros individuais; retorna 1 se houver
algum perfil inválido. Criar perfis exige filesystem em read-write; listar
e mostrar exigem leitura. Essas operações usam o diretório atual.

As permissões efetivas são a interseção entre perfil e projeto: um agent
pode restringir, mas nunca ampliar, acesso. Campos de permissão omitidos
herdam o projeto. Proteções de Git e timeout continuam sendo os do projeto.

Para usar um perfil como padrão, configure `"agents": { "default": "backend-developer" }`.
`ask "tarefa"`, `ask backend-developer "tarefa"` e `agent run` resolvem
o perfil. Perfis com escrita efetiva são bloqueados antes da execução.
Criar um perfil não contorna a política estabelecida na Fase 3.

O contexto preparado mantém instruções, tarefa, skills e permissões separadas.
As fontes declaradas em knowledge são recuperadas conforme a Fase 5 abaixo.

Além de `architect`, `developer`, `reviewer` e `security`, este repositório
inclui `frontend`, `backend` e `infra`. As instruções ficam nos `prompt.md`
de cada perfil; as referências iniciais ficam em `knowledge/global/especialidades/`.


## Knowledge Base (Fase 5)

```bash
oraculo knowledge add ./docs/padroes.md --scope global
oraculo knowledge add ./docs/arquitetura.md
oraculo knowledge list
oraculo knowledge search "git permissões"
oraculo knowledge search "arquitetura" --scope project --limit 3 --json
oraculo knowledge remove global/padroes.md
```

A importação copia um arquivo `.md` ou `.txt` existente dentro do projeto;
não modifica o original nem sobrescreve documentos. O scope padrão de importação
é `project`. IDs são caminhos relativos à pasta knowledge, como
`global/padroes.md` ou `projects/meu-projeto/arquitetura.md`.
`remove` apaga apenas o documento identificado dentro da base.

Listagem e busca consideram `knowledge/global/` e
`knowledge/projects/<project.name>/`; sem nome configurado, usam o nome da
pasta atual. O nome do projeto deve ser um identificador simples, sem espaços,
barras ou sequências `..`. Outros projetos e `knowledge/index/` não entram na busca.
`global` significa compartilhado pelos perfis deste repositório, sem consulta
a diretórios globais do sistema.

A busca textual ignora caixa e acentos e retorna trechos que contenham pelo
menos um termo. O ranking prioriza a quantidade de termos distintos encontrados,
com desempate por arquivo e linha. Não há busca semântica. Arquivos são lidos
a cada consulta; não há índice persistente, banco de dados ou embeddings.

Limites: 256 KiB por arquivo UTF-8, 500 documentos/5 MiB por consulta, até 2000
entradas e 12 níveis de pastas. Arquivos binários, vazios, symlinks e caminhos
externos são recusados. A consulta aceita até 4096 caracteres; os resultados
usam trechos de até 1200 caracteres, com orçamento total de 6000 caracteres.
O limite padrão é 5 trechos, configurável entre 1 e 20.

### Knowledge no contexto dos agents

Declare fontes no `agent.yaml`:

```yaml
knowledge:
  - global/coding-standards
  - project/current
```

Uma fonte pode ser um ID completo, um nome sem extensão ou uma pasta.
`project/current` seleciona a pasta de conhecimento do projeto atual.
Fontes inexistentes geram `KNOWLEDGE_NOT_FOUND`; fontes repetidas são deduplicadas.

```bash
oraculo agent context developer "git permissões"
```

O comando mostra a prévia em JSON sem executar o engine. Fontes declaradas
pelo perfil são consideradas normalmente. Documentos aprendidos automaticamente
pelo próprio perfil também são recuperados, mesmo com `knowledge: []`.

O contexto inclui IDs, linhas e trechos relevantes, separados das instruções e
marcados como dados de referência. Nenhum conteúdo da base amplia permissões.
A leitura respeita também o filesystem efetivo do agent. Se não houver termos
correspondentes, a lista de trechos fica vazia. `agent show` mostra apenas a
definição; use `agent context` para verificar a recuperação.

Foram incluídos documentos iniciais em `global/coding-standards.md` e
`projects/cli-orquestror/architecture.md`. A importação de PDFs, URLs,
embeddings e bancos vetoriais permanece fora desta fase. Links nos
documentos são referências; a recuperação de knowledge não abre as URLs.

### Escrita automática pelos agents

`knowledgeWrite` controla onde o perfil pode registrar aprendizado durável:

```yaml
knowledgeWrite: both # disabled, project, global ou both
```

Codex e Claude Code continuam dentro do sandbox read-only. Ao identificar uma
regra, decisão, solução ou padrão reutilizável, o agente inclui uma proposta
JSON delimitada na própria resposta. O Oraculo remove esse bloco da resposta,
valida até quatro registros, verifica o scope autorizado e só então cria
documentos imutáveis em `knowledge/global/` ou
`knowledge/projects/<projeto>/`. O turno seguinte do mesmo perfil recupera
esses documentos automaticamente.

A persistência exige filesystem do projeto em `read-write`, mas não concede
escrita ao subprocesso do agente. Campos desconhecidos, scope não autorizado,
conteúdo malformado, controles binários, documentos acima dos limites e
symlinks são recusados. Segredos óbvios são redigidos, conteúdo idêntico é
deduplicado e a auditoria registra apenas os IDs gravados, nunca o conteúdo.

Os especialistas vêm com escrita automática desabilitada. Altere pelo CLI com
`oraculo agent permissions <nome> --knowledge <scope>` ou no chat com
`/permissions <nome> knowledge <scope>`.
## Router (Fase 8)

```bash
oraculo route "Corrigir autenticação LDAP"
oraculo route "Implementar endpoint"
oraculo route "Revisar possíveis regressões"
oraculo route "tarefa" --skill security-review
oraculo route "tarefa" --skill nodejs --skill ldap
oraculo ask --auto "Implementar endpoint"
```

`route` apenas seleciona e explica; não executa engines e não inicia
subprocessos Codex ou OpenCode. A saída é um JSON com `selected`, `candidates`,
`fallback` e `ignored`. `selected` contém `agent`, `engine`, `score` e `reasons`.

`--skill <skill>` é repetível e declara skills obrigatórias: o candidato precisa
possuir todas elas. Uma skill obrigatória inexistente produz erro claro
(`Nenhum agent válido possui todas as skills solicitadas.`) com saída 1, sem
fallback. A tarefa aceita de 1 a 4096 caracteres; são aceitas até 20 skills,
cada uma não vazia com até 100 caracteres.

Regras de pontuação, aplicadas após a filtragem por skills obrigatórias:

| Sinal | Pontos | Motivo registrado |
| --- | --- | --- |
| cada skill obrigatória | +10 | `skills solicitadas: ...` |
| cada skill do perfil mencionada na tarefa | +5 | `skills mencionadas: ...` |
| cada termo de intenção compatível com o `role` | +3 | `intenção compatível com <role>: ...` |
| cada termo de `frontend`, `backend` ou `infra` compatível com o `role` | +7 | `intenção compatível com <role>: ...` |

A detecção é local e ignora caixa e acentos. Usa palavras e expressões
inteiras para skills e especialidades (por exemplo, `design system`,
`banco de dados` e `CI/CD`) e prefixos para as intenções gerais.

O desempate é determinístico: maior `score` primeiro, depois nome do agent em
ordem alfabética. Se o melhor `score` for zero, `selected` usa
`config.agents.default` com `score: 0`, motivo
`sem correspondência; usando agents.default` e `fallback: true`. Perfis
inválidos são ignorados e reportados em `ignored` como `{ name, error }`,
sem escolha silenciosa incorreta.

`ask --auto "tarefa"` usa a mesma seleção e passa pelas permissões normais
do perfil. No chat, `/rota <tarefa>` mostra a seleção sem executá-la.

Limitações: a classificação por palavras-chave não entende sinônimos fora da
lista, contexto do repositório ou histórico; empates entre intenções são
resolvidos pelo placar e pela ordem alfabética.

## Worktrees (Fase 9)

```bash
oraculo worktree list
oraculo worktree create equipe-a --branch wt/equipe-a
oraculo worktree create --dry-run demo
oraculo worktree remove equipe-a
oraculo worktree remove --force equipe-a
oraculo worktree plan "implementar autenticação LDAP"
```

Worktrees isolam checkouts Git para futura execução paralela: cada agent recebe
seu próprio diretório e branch, em vez de dois agents modificarem a mesma
árvore. Nenhum comando desta fase executa engines e nenhum inicia subprocessos
Codex ou OpenCode; apenas o binário `git` é invocado, com os mesmos
endurecimentos do Git Guard (sem shell, sem hooks, sem credential helpers).

`list` mostra as worktrees registradas em JSON (`path`, `head`, `branch`,
`bare`, `detached`), incluindo o checkout principal. Exige leitura do
filesystem. `create <nome>` gera `worktrees/<nome>` com uma branch **nova**
(`-b`); a branch padrão é `wt/<nome>`. Reutilizar branch ou nome existente
falha com erro explícito, sem efeitos colaterais. `remove <nome>` apaga o
checkout (a branch permanece; apague com `git branch -d` quando não precisar
mais); sem `--force`, o Git protege worktrees com alterações não salvas e o
Oraculo repassa o erro. `create` e `remove` exigem filesystem e Git local em
read-write. `--dry-run` valida permissões, nome e branch e mostra o plano sem
criar ou remover nada.

`plan "tarefa" [--file pipeline]` é planejamento puro: combina os steps do
pipeline com um worktree por etapa (`worktrees/<agent>-<índice>`, determinístico
e sem colisões mesmo quando o mesmo agent aparece em várias etapas), sem criar
diretórios, branches ou processos. Para consultar os bloqueios de execução
de cada etapa, use `pipeline --dry-run`.

Regras e limites: nomes usam letras minúsculas, números e hífens, começando com
letra (até 64 caracteres); branches seguem a validação de referências do Git
Guard (sem `..`, `//` ou `.lock`); o path deriva do nome validado, então
travessia (`..`), caminhos absolutos e symlinks são recusados por construção, e
a pasta `worktrees/` nunca pode ser symlink. A tarefa do `plan` aceita de 1 a
4096 caracteres. O checkout principal nunca está sob `worktrees/<nome>`, então
`remove` nunca apaga a raiz do repositório. `oraculo exec` continua restrito à
raiz: executado de dentro de uma worktree, é recusado com a mensagem de Git
externo ainda não suportado. A pasta `worktrees/` está no `.gitignore` para não
ser commitada por acidente.

## Execução Codex somente leitura

```bash
oraculo ask leitor "resuma notas.txt em uma frase"
oraculo ask --auto "revisar possíveis regressões"
oraculo agent run leitor "liste os módulos"
```

Para **codex** ou **claude**, `ask`, `ask --auto` e `agent run` exigem
permissões efetivas `read-only` para filesystem e Git local. `agent show`
indica `execution: read-only` quando o perfil passa pela política e
`blocked` caso contrário.

Cada execução cria uma worktree efêmera `worktrees/<agent>-ask-<id>` (branch
nova `wt/<agent>-ask-<id>`) e chama:

```text
codex exec -s read-only -c approval_policy="never"
  --ignore-user-config --ignore-rules --ephemeral --json
  -C <worktree> -o <resposta> "<tarefa + instruções + referências>"
```

Mapeamento e travas (fail-closed):

| Regra | Efeito |
| --- | --- |
| `-s read-only` + `approval_policy="never"` | leitura sem escalonamento; nada além de leitura é tentado com aprovação |
| `--ignore-user-config` + `--ignore-rules` | config do usuário e `.rules` de projeto não enfraquecem a política |
| `danger-full-access`, `--approve-for-me`, `--dangerously-bypass-*`, `--auto`, `--add-dir`, worktree gerenciada pelo Codex e `--skip-git-repo-check` | nunca passados; verificados no argv por teste |
| `git status --porcelain` na worktree após a execução | qualquer modificação vira `GIT_POLICY_DENIED`, resposta descartada e worktree preservada para auditoria |
| sucesso com árvore limpa | worktree e branch `wt/*` removidas (`cleaned: true`) |
| falha do engine com árvore limpa | worktree removida; falha com árvore suja ou limpeza impossível preserva o path no erro |

Pré-requisitos: projeto com filesystem em `read-write` (a worktree e a
auditoria são infra do Oraculo; o agent permanece read-only), binário `codex`
no PATH e autenticação/quota do engine. Sem contexto, sem resposta, timeout,
binário ausente, auth e quota viram erros tipados (`AGENT_EXECUTION_ERROR`,
`AGENT_TIMEOUT`, `AGENT_BINARY_NOT_FOUND`, `AGENT_AUTH_ERROR`,
`AGENT_USAGE_LIMIT`); cancelamento (Ctrl+C) encerra o subprocesso. A resposta é
limitada a 32 KiB. Cada execução anexa uma linha a
`.oraculo/logs/agents.jsonl` com metadados (agent, engine, sandbox, worktree,
duração, status, limpeza) — nunca prompt, resposta, tokens ou credenciais. O
Oraculo reaproveita a autenticação existente do engine sem injetar chaves.

Instale e autentique o Codex CLI conforme a
[documentação oficial](https://developers.openai.com/codex/cli/).

Limitações honestas: o sandbox é o do Codex (delegado, não reimplementado);
saída de rede do sandbox read-only e exfiltração via resposta não são
bloqueadas — não use em repositórios sensíveis sem isolamento de rede externo.
Conteúdo do repositório e da knowledge é tratado como dado não confiável no
prompt, mas a garantia real é o sandbox + a pós-verificação, nunca o texto.

## Adapter Claude Code somente leitura

Use `engine: claude` em um perfil com `filesystem: read-only` e
`gitLocal: read-only`. O adapter executa o CLI na worktree efêmera com:

```text
claude --print --output-format stream-json --permission-mode plan --max-turns 8 --verbose
  --disallowedTools Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,Task,Agent,mcp__*
  --model <modelo-opcional> -- "<tarefa + instruções + referências>"
```

O modo `plan` impede modificação de arquivos e execução de comandos. A lista
de ferramentas negadas bloqueia também web, subagentes e MCP. O Oraculo nunca
passa `--dangerously-skip-permissions`, `bypassPermissions`,
`--allowedTools` ou `--add-dir`. Depois do turno, `git status --porcelain --untracked-files=all --ignored=matching`
precisa confirmar que a worktree continua limpa; qualquer alteração descarta a
resposta, gera `GIT_POLICY_DENIED` e preserva a worktree para auditoria.

Instale e autentique o CLI conforme a
[documentação oficial](https://docs.anthropic.com/en/docs/claude-code/getting-started).
O adapter reutiliza o login ou as variáveis de autenticação já existentes sem
registrá-las. Timeout, cancelamento, binário ausente, autenticação e quota viram
os mesmos erros tipados usados pelo adapter Codex. A resposta é limitada a
32 KiB, e a auditoria nunca grava prompt, resposta ou credenciais.

Exemplo de perfil:

```yaml
name: revisor
description: Revisa código sem alterar arquivos
engine: claude
model: sonnet
role: reviewer
permissions:
  filesystem: read-only
  gitLocal: read-only
  gitRemote: disabled
```

Os testes usam um executável Claude simulado, sem rede, login ou consumo de
quota, e verificam sucesso, limpeza, falhas tipadas e detecção de escrita.

## Conectar OpenCode V2

Conecte os provedores no OpenCode com `/connect`, conforme a
[documentação do OpenCode](https://opencode.ai/docs/). Aponte o Oraculo para
um servidor V2 que já tenha os provedores configurados. Para um servidor local:

```bash
# No terminal do servidor (com OPENCODE_PASSWORD definido):
opencode serve --hostname 127.0.0.1 --port 4096

# No terminal do Oraculo:
export ORACULO_OPENCODE_URL=http://127.0.0.1:4096
read -rs -p 'Senha do servidor OpenCode: ' ORACULO_OPENCODE_PASSWORD
export ORACULO_OPENCODE_PASSWORD
oraculo
```

No chat, digite `/agent config frontend engine opencode`, selecione o perfil
com `/agent frontend` e escreva sua tarefa. Para escolher um modelo específico,
use `/agent config frontend model provedor/modelo`. O cliente usa Basic
com a senha do servidor (`ORACULO_OPENCODE_PASSWORD` ou `OPENCODE_PASSWORD`).
Se você usa um gateway com Bearer, configure `ORACULO_OPENCODE_TOKEN` em vez
da senha. URLs remotas precisam usar HTTPS.

O adapter usa a [geração de texto sem sessão](https://opencode.ai/docs/build/api/#tag-generate).
Envia tarefa, instruções e trechos de contexto ao servidor configurado. Ele
não abre sessões com ferramentas nem dá ao modelo acesso ao checkout,
terminal ou navegador. Para inspeção local de código, use Codex ou Claude Code.
A disponibilidade de pesquisa externa depende das ferramentas do engine.

## Pipelines do harness

Crie um YAML no projeto combinando perfis de leitura. O `input` de uma etapa
referencia o `output` de uma etapa anterior:

```yaml
name: proposta-dashboard
steps:
  - agent: frontend
    output: proposta
  - agent: backend
    input: proposta
    output: impactos
```

```bash
oraculo pipeline "Planejar o dashboard" --file proposta.yaml --dry-run
oraculo pipeline "Planejar o dashboard" --file proposta.yaml
oraculo sessions list
```

O harness valida todas as etapas antes de iniciar, executa em sequência,
interrompe no primeiro erro e repassa a saída anterior como referência.
As respostas saem no resultado; só metadados são gravados em `.oraculo/sessions/`.
Ctrl+C cancela o pipeline. O pipeline padrão pode incluir perfis de escrita;
para execução use um YAML com perfis compatíveis.

## Modelo, esforço e chat interativo (Fase 11)

Cada perfil define **quem executa, com qual modelo e em qual esforço**:

```yaml
# agents/architect/agent.yaml
name: architect
engine: codex
model: gpt-6-astra
reasoningEffort: high
role: architect
```

```yaml
# agents/developer/agent.yaml
name: developer
engine: opencode
model: opencode/muse-spark-1.3-contributor-free
reasoningEffort: xhigh
role: developer
```

`route` inclui `model` e `reasoningEffort` em `selected` e
`candidates`; `agent show` exibe ambos. O Codex recebe `-m <model>` e
`model_reasoning_effort`; o Claude Code recebe `--model <model>`. O OpenCode
recebe o par `provedor/modelo`; `reasoningEffort` é aplicado apenas no Codex.

```bash
oraculo
oraculo chat
oraculo chat arquiteto
```

Executar somente `oraculo` abre o chat diretamente. No terminal, o modo
automático considera os perfis de `agents/` que passam pela política de
execução; perfil, engine e modelo aparecem no chat conforme são conhecidos.
Nomes crus de engine, como `codex`, `claude` e
`opencode`, não são aceitos por `/agent` nem por `oraculo chat <nome>`.

Digite `/menu` para abrir os atalhos ou `/escolher` para listar os perfis.
No terminal, filtre digitando parte do nome da opção. Enter seleciona,
Esc volta à conversa e Tab coloca o comando no campo de edição. Em saída
por pipe, digite o número da opção; `0` volta à conversa.

Comandos: `/help`, `/uso`, `/iniciar`, `/models`, `/new`, `/rota <tarefa>`, `/agents`, `/agent [nome]`, `/agent auto`,
`/agent options`, `/agent config`, `/permissions`, `/worktrees`,
`/worktree create/remove` e `/sair`
(Ctrl+D também encerra); Esc ou Ctrl+C cancelam o turno em andamento sem sair. Linha vazia é ignorada; erro de um turno
não encerra a sessão. Entrada por pipe funciona (processa até EOF):
`echo "revise X" | oraculo chat revisor`.

O chat usa as mesmas permissões e auditoria do `ask`. Perfis Codex e Claude Code
read-only e perfis OpenCode de texto executam; escrita é recusada com
`AGENT_POLICY_UNSUPPORTED`.

Com TTY, cada turno mostra andamento e renderiza Markdown com tabelas
adaptadas à largura do terminal. Em pipe a resposta preserva o texto
original. O prompt mostra o perfil ativo ou `auto`. Depois do primeiro
envio, o banner de abertura dá lugar à primeira tarefa:

```text
  › Você  Revise o projeto

  ◆ revisor
  │ ┌─────────────┬────────────┐
  │ │ Item        │ Resultado  │
  │ ├─────────────┼────────────┤
  │ │ Testes      │ 2 cenários │
  │ └─────────────┴────────────┘

  ─ codex · 1.200 tokens no turno
  ─ 1.200 tokens na sessão
  ─ Cota: 78% livre no limite mais usado  ·  /uso detalhes
  ┃ auto ›
```

O histórico das tarefas vai para
`.oraculo/chat-history` (últimas 200 linhas, `0o600`), carregado na sessão
seguinte para recall com `↑`; comandos `/` não são persistidos. Persistência
respeita o filesystem do projeto (read-only só avisa) e nunca interrompe a
sessão. Ctrl+C cancela o turno sem sair.

## Empacotar para npm

O manifesto inclui o executável `oraculo`, o código de execução e os modelos
e referências usados pelo `/iniciar`. Antes de publicar, confira o conteúdo
e teste uma instalação do tarball:

```bash
npm ci
npm test
npm pack --dry-run
npm pack
npm install -g ./oraculo-0.1.0.tgz
oraculo
```

O nome `oraculo` já está registrado no npm. Para publicar este projeto,
escolha um nome disponível ou um escopo seu (por exemplo, `@seu-escopo/oraculo`);
o binário pode continuar se chamando `oraculo`. O fluxo acima não publica
nada no registry. Após definir o nome e a versão, use `npm publish --access
public` para um pacote público com escopo.

## Testes

```bash
npm test
```

A suíte cobre configuração, doctor, parsing, permissões, proteções de push,
bloqueio dos adapters, timeout/cancelamento, operações em repositórios
temporários, roteamento determinístico por intenção/skills, fallback,
perfis inválidos, ciclo de vida de worktrees, execução Codex e Claude Code
somente leitura, permissões por comando, escrita/deduplicação de knowledge,
modelo e esforço por agente (`create --model --reasoning-effort`, `agent update`) e chat interativo
(spinner/cores no TTY, histórico capado
em `.oraculo/chat-history`, corrida de pipe corrigida), init idempotente
e config get/set/unset
com validação zod e escrita atômica.
Não usa serviços de IA nem executa pushes/fetches reais; o engine real nunca
é invocado nos testes (motor simulado via PATH).

## Próximas etapas

Adapter OpenCode com mediação equivalente, tarefas de escrita em worktrees
isoladas (com verificação e aprovação explícita) e pipelines com execução
seguem no roadmap.
Nenhuma dessas etapas deve reativar um adapter sem enforcement das políticas.

Referências de implementação: [segurança do Codex](https://developers.openai.com/pt-BR/docs/agent-approvals-security),
[Git](https://git-scm.com/docs/git) e [refspecs de push](https://git-scm.com/docs/git-push).
