# Referências de backend

Para API, endpoint, banco de dados, fila ou integração, procure primeiro uma implementação equivalente e os contratos e testes vigentes.

- Semântica HTTP: https://www.rfc-editor.org/rfc/rfc9110.html — métodos, status e idempotência.
- OpenAPI: https://spec.openapis.org/oas/latest.html — descrição verificável de contratos HTTP.

Verifique quais validadores, serviços e consultas já podem ser reutilizados. Em mudanças de dados, considere compatibilidade, escopo das transações e o que acontece quando a operação falha ou é repetida.
