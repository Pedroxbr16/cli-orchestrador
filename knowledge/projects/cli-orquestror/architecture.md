# Arquitetura do Oraculo

O CLI encaminha ações aos comandos. AgentManager resolve engines e perfis personalizados. O loader valida agent.yaml e prompt.md.

O contexto de cada agent mantém instruções, tarefa, permissões e knowledge separados. O retriever busca trechos locais em Markdown e texto, sem embeddings.

## Orquestração

O router usa skills e termos de intenção para selecionar perfis como frontend,
backend e infra. Pipelines YAML executam etapas de leitura em sequência. Uma
etapa pode receber a saída de outra como referência; só os metadados da sessão
são persistidos.

## Execução e segurança

O executor central valida comandos Git antes de iniciar processos. Codex e
Claude Code usam worktrees efêmeras e perfis de leitura. O adapter OpenCode
V2 envia o contexto para geração de texto sem sessão ou ferramentas. Perfis
com permissões efetivas de escrita continuam bloqueados.

Knowledge é dado de referência: seu conteúdo não concede permissões nem altera a configuração. Git remoto permanece desabilitado por padrão.
