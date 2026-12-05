# Javadoc Reference Import Fixture

Self-contained local fixture for `acc-030-javadoc-reference`, modeled after the [Javadoc tool specification](https://docs.oracle.com/en/java/javase/24/docs/specs/man/javadoc.html).

## Expected inventory

- `symbol:javadoc:package:com.example.codec` — package `com.example.codec`
- `symbol:javadoc:class:com.example.codec.Codec` — class `Codec` with one resolved link (`encode(String)`) and one unresolved symbol link (`MissingHelper`)
- `symbol:javadoc:method:com.example.codec.Codec#encode(byte[])` — deprecated overload taking `byte[]`
- `symbol:javadoc:method:com.example.codec.Codec#encode(java.lang.String)` — overload taking `java.lang.String`

## Expected diagnostics

- `javadoc.unsupported` warning for `com.example.codec.CodecForm` (`serialized_form` kind)
- `javadoc.link` warning for the unresolved symbol link `MissingHelper` in `com.example.codec.Codec`
- `javadoc.version` error at `invalid.json:4:5` for unsupported Javadoc spec `99`
