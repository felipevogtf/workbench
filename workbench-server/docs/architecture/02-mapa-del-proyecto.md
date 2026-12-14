# 2. Mapa del proyecto

Toda la funcionalidad de tareas vive dentro de `src/tasks/`. Esta es la estructura completa, con
qué representa cada carpeta:

```
src/tasks/
├── domain/                          ← el "adentro" del hexágono
│   ├── entities/                    ← reglas de negocio puras (sin async, sin infraestructura)
│   │   ├── issue.entity.ts, issue.props.ts
│   │   └── … label, state, task-project
│   ├── ports/                       ← interfaces: "qué necesito del mundo exterior"
│   │   ├── issue-repository.port.ts, label-repository.port.ts, …
│   │   └── issue-source.port.ts, project-source.port.ts, ticket-source.port.ts
│   └── *.ts                         ← funciones puras del dominio (group-description, label-colors)
│
├── application/                     ← casos de uso: orquestan los puertos
│   ├── issues.service.ts, task-projects.service.ts, tasks-sync.service.ts, …
│   └── tasks-facade.service.ts      ← la puerta pública: lo que ven los otros módulos
│
├── infrastructure/                  ← el "afuera" del hexágono: implementaciones concretas
│   ├── http/                        ← adaptadores de entrada: un controller por recurso
│   ├── scheduling/                  ← adaptadores de entrada: relojes que llaman a un caso de uso
│   ├── persistence/                 ← entidades de TypeORM (mapeo a tablas SQL)
│   ├── repositories/                ← adaptadores que implementan los *-repository.port.ts
│   ├── clients/                     ← "traductor crudo" del protocolo HTTP de Plane
│   └── adapters/                    ← implementan los demás puertos (plane-api.adapter.ts)
│
├── dto/                             ← forma de los datos que entran y salen por HTTP
└── tasks.module.ts                  ← "el enchufe": conecta puertos con adaptadores
```

Los demás módulos siguen la misma forma. Cuando uno necesita algo de otro, declara su propio puerto
en `domain/ports/` y lo implementa en `infrastructure/adapters/*-gateway.adapter.ts`, que llama a la
fachada o al servicio que el otro módulo exporta. `src/issue-transfer/` es un ejemplo corto: usa
`tasks`, `time-tracking` y `kanban` sin que su caso de uso los conozca.

## Por qué está separado así

### `domain/entities/` — las reglas de negocio, sin excusas

Abrí `src/tasks/domain/entities/issue.entity.ts`. Fijate que:

- La clase `Issue` tiene el **constructor privado**. La única forma de crear una instancia es a
  través de sus métodos estáticos: `Issue.createLocal(...)` (para crear un issue nuevo desde cero)
  o `Issue.reconstruct(...)` (para "revivir" un issue que ya existía, leído desde la base de
  datos). Esto evita que en cualquier parte del código alguien arme un `Issue` con datos inválidos
  a mano.
- Tiene métodos como `validateDates()` que se ejecutan automáticamente al crear o modificar el
  issue, y lanzan un error si `startDate > dueDate`. Esa es una regla de negocio real, y vive **acá
  adentro**, no en un controller ni en un repositorio.
- **No hay ni un solo `import` de TypeORM, NestJS o Axios en este archivo.** Eso no es casualidad:
  es la regla más importante de toda la carpeta `domain/`. Si alguna vez ves un `import` de
  `typeorm` o `@nestjs/axios` dentro de `domain/entities/`, algo está mal.

### `domain/ports/` — los contratos

Abrí `src/tasks/domain/ports/issue-repository.port.ts`:

```ts
export interface IssueRepositoryPort {
  findById(id: string): Promise<Issue | null>;
  findByExternalId(externalId: string): Promise<Issue | null>;
  findByProjectId(projectId: string): Promise<Issue[]>;
  save(issue: Issue): Promise<void>;
  delete(id: string): Promise<void>;
  // …
}

export const ISSUE_REPOSITORY_PORT = Symbol('ISSUE_REPOSITORY_PORT');
```

Esto es un contrato: "quien quiera ser un repositorio de issues tiene que poder hacer estas
cosas". No dice **cómo** — no menciona SQL, TypeORM, ni ningún detalle.
`IssueSourcePort` es igual, pero para "traer issues de una fuente externa" en vez de "persistirlos".

El `Symbol(...)` que ves al final de cada archivo de puertos se explica en detalle en
**[05-inyeccion-de-dependencias.md](./05-inyeccion-de-dependencias.md)** — por ahora alcanza con
saber que es un identificador único que usa NestJS para saber "cuando alguien pida
`IssueRepositoryPort`, dale esta implementación concreta".

### `application/` — los casos de uso

Los servicios de `src/tasks/application/` son distintos a las entidades: **sí** hacen `async/await`,
**sí** llaman a varios puertos en secuencia. Por ejemplo, sincronizar las tareas de un proyecto
(`IssuesService.syncByProject`): pide las tareas remotas al puerto de la fuente, mira en el
repositorio cuáles ya existen y decide cuáles crear y cuáles actualizar.

Eso es "orquestación": ninguno de esos pasos es una regla de negocio en sí misma (esas viven en las
entidades), pero juntarlos en el orden correcto sí es trabajo de la capa de aplicación.

### `infrastructure/` — todo lo que toca el mundo real

Todo lo que necesita hablar con Postgres, HTTP, o cualquier sistema externo vive acá, dividido en:

- **`persistence/`**: las clases con decoradores de TypeORM (`@Entity`, `@Column`, etc.) que
  definen cómo se ven las tablas SQL. Son **distintas** de las entidades de dominio a propósito —
  mirá que `IssueOrmEntity` (en `infrastructure/persistence/issue.orm-entity.ts`) tiene columnas
  como `external_id`, `is_local`, con decoradores de TypeORM, mientras que `Issue` (en
  `domain/entities/issue.entity.ts`) no sabe nada de columnas ni de SQL.
- **`repositories/`**: implementan los puertos de `domain/ports/*-repository.port.ts` usando
  TypeORM. Por ejemplo `TypeOrmIssueRepository implements IssueRepositoryPort`. Acá vive la
  traducción entre "entidad ORM de TypeORM" y "entidad de dominio" (los métodos privados
  `toDomain()` / `toOrm()` que vas a ver en cada repositorio).
- **`clients/`**: el cliente HTTP crudo que sabe hablar el protocolo específico de la API de Plane
  (`plane-api.client.ts`) y los tipos que describen las respuestas tal cual las devuelve Plane
  (`plane-api.types.ts`, con nombres como `PlaneIssue`, con propiedades `snake_case` porque así las
  devuelve la API de Plane).
- **`adapters/`**: implementan los puertos que no son de persistencia. `PlaneApiAdapter` implementa
  `IssueSourcePort` y los otros puertos de origen — usa el `PlaneApiClient` para traer datos de
  Plane y los traduce al lenguaje del dominio (`RemoteIssueData`, sin ningún `snake_case` ni vocabulario de Plane).

### `infrastructure/http/` — la puerta de entrada HTTP

Cada controller recibe requests HTTP y los traduce a llamadas a un caso de uso. No contiene lógica
de negocio, no habla directo con ningún repositorio — ese es justamente uno de los errores que se
corrigió en este proyecto (ver
**[07-reglas-y-errores-comunes.md](./07-reglas-y-errores-comunes.md)**).

### `tasks.module.ts` — el enchufe

Es el único archivo que conoce **ambos lados**: los puertos (interfaces) y los adaptadores
(implementaciones concretas). Le dice a NestJS "cuando alguien pida `ISSUE_REPOSITORY_PORT`, dale
una instancia de `TypeOrmIssueRepository`". Se explica en detalle en el próximo capítulo.

Seguimos con un ejemplo completo, de punta a punta, en
**[03-flujo-sync.md](./03-flujo-sync.md)**.
