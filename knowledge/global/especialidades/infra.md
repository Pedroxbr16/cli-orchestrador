# Referências de infraestrutura

Para infraestrutura, CI/CD, Docker, deploy ou observabilidade, identifique a plataforma, a configuração versionada e o procedimento atual de deploy e rollback.

- Docker build: https://docs.docker.com/build/building/best-practices/ — imagens reproduzíveis e dependências.
- Kubernetes deployments: https://kubernetes.io/docs/concepts/workloads/controllers/deployment/ — rollout, histórico e rollback.
- Terraform plan: https://developer.hashicorp.com/terraform/cli/commands/plan — prévia de mudanças antes de aplicar.

Use documentação da versão em produção. Valide em staging ou em dry-run quando suportado; defina os sinais que autorizam avançar ou exigem rollback.
