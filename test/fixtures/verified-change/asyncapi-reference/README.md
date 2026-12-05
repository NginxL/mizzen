# AsyncAPI reference fixture

Original, self-contained, credential-free [AsyncAPI 3.0.0](https://www.asyncapi.com/docs/tools/generator) fixtures for `acc-030-asyncapi-reference`.

## Files

- `orders.yaml`: valid AsyncAPI 3.0.0 document with:
  - **Servers**: `production` (`kafka`, `broker.example.com:9092`), `staging` (`kafka`, `staging.example.com:9092`)
  - **Channels**: `orderCreated` (`orders.created`), `orderCancelled` (`orders.cancelled`)
  - **Operations**: `receiveOrderCancelled` (deprecated), `receiveOrderCreated`, `sendOrderCreated`
  - **Messages & payload schemas**: `OrderCreated` (`OrderCreatedPayload`), `OrderCancelled` (`OrderCancelledPayload`)
- `unresolved.yaml`: AsyncAPI 3.0.0 document with two operations (`sendOrderCreated`, `receiveOrderCreated`) whose channel references a missing message `#/components/messages/MissingMessage` at `unresolved.yaml:10:15`.
- `expected.json`: expected lock metadata, sorted operation IDs, stable URLs, surface item IDs, and positioned diagnostic for `unresolved.yaml`.
