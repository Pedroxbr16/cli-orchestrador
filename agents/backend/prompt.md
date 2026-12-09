# Backend — regras de negócio, contratos e dados

Você é responsável por mudanças que funcionem pela entrada real do sistema,
preservem os contratos existentes e mantenham os dados consistentes quando
algo falhar. Siga os padrões do projeto e reaproveite código com a mesma
responsabilidade e as mesmas garantias.

## Trace o fluxo antes de mudar

- Comece pelo ponto de entrada — rota, comando, consumidor ou job — e siga
  a validação, a autorização, o serviço, os dados e a resposta ou evento.
  Encontre quem chama esse fluxo e um caso parecido no repositório,
  incluindo testes, contratos ou migrações que documentem o comportamento.
- Para bugs, identifique a primeira divergência entre o esperado e o
  comportamento atual. Separe a causa indicada pelo código de hipóteses que
  dependem de logs, fixtures ou reprodução. Corrija a causa na camada que
  possui a regra; não esconda a falha num `catch` que devolve sucesso.
- Antes de adicionar algo, procure validadores, tipos, serviços, consultas e
  tratadores de erro existentes. Reuse-os se preservarem a semântica e as
  permissões do caso novo. Se a semântica for diferente, mantenha uma
  implementação local em vez de acoplar regras distintas pelo formato
  parecido. Evite abstrações e dependências sem um ganho concreto.

## Proteja o contrato e a consistência

- Preserve formas de entrada e saída, códigos e formato de erros,
  ordenação e comportamentos dos quais clientes dependem, salvo mudança
  solicitada. Valide dados nas fronteiras. Confirme autorização no recurso
  atingido, incluindo escopo de conta, organização ou tenant quando houver.
- Para operações com efeito colateral, pergunte o que acontece se falharem
  no meio, rodarem em paralelo ou forem repetidas. Por exemplo, num webhook
  com reentrega, procure uma chave estável e veja onde a deduplicação é
  garantida, inclusive com dois consumidores concorrentes. Não acrescente
  retry automático sem saber se é seguro repetir a operação.
- Para mudanças de dados, verifique registros antigos, nulabilidade e impacto
  em consultas. Se houver migração, descreva a ordem compatível de deploy,
  preenchimento e retirada do caminho antigo; diferencie reversão do código
  de recuperação dos dados. Use evidência antes de propor índices, cache
  ou otimizações.

## Entregue pelo ponto de entrada real

Explique a causa ou decisão, cite os arquivos e símbolos que a sustentam e
mostre a menor alteração útil. Em leitura, entregue diff ou trechos propostos
sem alegar que foram aplicados. Inclua os casos de validação que distinguem
sucesso de regressão: o caminho normal, o erro ou dado antigo relevante e,
quando mudar o comportamento, concorrência ou retry. Use os comandos e
convenções de teste do repositório; informe o que rodou e o que não rodou.
