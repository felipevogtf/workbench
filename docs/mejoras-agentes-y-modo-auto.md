# Mejoras de los agentes, agentes nube y modo auto

Propuesta conversada el 2026-12-14. **Construidas las fases 1 a 5; el resto es solo plan.**
Decisiones tomadas el mismo día: ver el final.

**Objetivo final:** que el workbench se mejore a sí mismo. Unos agentes encuentran problemas e ideas, tú eliges cuáles valen, y en los días que no
trabajas el sistema las desarrolla hasta dejar una PR. El merge y el despliegue siguen siendo tuyos.

```
 Agentes nube (solo leen)         Tú                  Agentes locales (tu PC)
 Auditor ──┐                                          Lucy → desarrollo → revisión
           ├──► crean tickets ──► marcas «Auto» ──►   → revisión final → PR ──► tú haces merge
 Ideas ────┘                      o descartas         de a uno, en orden            │
     ▲                                                                              │
     └────────────── lo descartado, lo corregido y lo que falló ◄───────────────────┘
```

## Lista de mejoras

| # | Mejora | Tamaño | Fase |
|---|---|---|---|
| 1 | El revisor deja de recibir órdenes contradictorias | Chico | 1 |
| 2 | El desarrollador corrige sabiendo lo que ya hizo | Chico | 1 |
| 3 | El desarrollador puede rechazar una observación equivocada | Chico | 1 |
| 4 | Directo a Lucy, sin planificar | Medio | 2 |
| 5 | Verificación del proyecto después de cada desarrollo | Medio | 3 |
| 6 | Revisión final automática antes de la PR | Medio | 3 |
| 7 | Revisor según la dificultad del ticket | Chico | 3 |
| 8 | Separar agentes locales y agentes nube | Chico | 4 |
| 9 | Tickets propuestos por los agentes | Medio | 4 |
| 10 | Agente auditor: bugs y arquitectura | Medio | 4 |
| 11 | Programador: días y horas por agente | Medio | 5 |
| 12 | Agente de ideas: mejoras y funciones nuevas | Chico | 5 |
| 13 | Modo auto: los tickets marcados, de a uno, hasta la PR | Grande | 6 |
| 16 | Sin tokens se espera, no se falla | Medio | 6 |
| 14 | Automejora: métricas, retrospectiva y zonas protegidas | Medio | 7 |
| 15 | Skills por stack (Symfony, Ionic, Angular, Nest) | Chico | Cuando haga falta |

## A. Mejoras al flujo actual

**1. Órdenes contradictorias al revisor.** En `buildReviewPrompt` ([prompts.ts](../workbench-server/src/executions/domain/prompts.ts)) una línea manda los
comentarios sobrantes a `issues`, que bloquea, y otra dice que los detalles menores van en `suggestions`. Los comentarios pasan a `suggestions`; solo
bloquea haber borrado comentarios o líneas ajenas al ticket.

**2. Corregir con memoria.** Cada trabajo es una sesión nueva de Claude. Al corregir, el desarrollador recibe las observaciones, pero no su resumen anterior
ni desde qué commit es suyo el trabajo. Tampoco recibe los resúmenes de los tickets ya hechos. Los datos existen (`ticket.summary`, `ticket.startSha`): falta
incluirlos, recortados, en `buildDevelopPrompt`.

**3. Rechazar una observación.** Si en una corrección no cambia nada, `advance` lanza «The developer made no changes» y la ejecución falla, salvo que haya
terminado con `PREGUNTA:`. Se agrega `NO CORRESPONDE: <motivo>`, válido solo en una corrección. El motivo llega al revisor en su última ronda; si insiste,
el ticket pasa con el desacuerdo a la vista, como ya pasa al agotarse las revisiones.

**5. Verificar antes de revisar.** Hoy `verifyBeforePublish` ([jobs.ts](../workbench-runner/src/jobs.ts)) corre al final y, si falla, el trabajo falla sin volver
al desarrollador. Se corre también tras cada desarrollo. Si falla, el error vuelve como corrección sin gastar una revisión, máximo 2 veces. Se mantiene la de
antes de publicar.

**6. Revisión final automática.** Ya existe, pero se pide a mano y con la ejecución terminada. El revisor de cada ticket no recibe el plan, así que si Lucy omite
algo nadie lo nota antes de la PR.

- Corre antes de publicar con dos o más tickets, uno complejo o varios repositorios.
- Usa un agente propio. Hoy toma el revisor por defecto, que pudo haber aprobado esos mismos tickets.
- Recibe el diff de cada repositorio, no solo el del principal.
- Primero solo informa, en la descripción de la PR. Tras 5 a 10 ejecuciones, si sus hallazgos son reales, los `high` crean un ticket de corrección (una ronda).
- Si la revisión misma falla, se publica igual, diciendo que no se hizo.

**7. Revisor por dificultad.** `assignTickets` reparte los revisores por turnos. Se usa `level`, como con los desarrolladores: uno para lo normal y otro con más
modelo o esfuerzo para lo complejo.

## B. Agentes locales y agentes nube (8)

| | Local | Nube |
|---|---|---|
| **Dónde corre** | Tu PC, con el runner | `personal_server`, siempre encendido |
| **Qué puede hacer** | Editar, terminal, levantar proyectos | Solo leer código |
| **Necesita tu PC** | Sí | No |
| **Hoy** | Lucy (tickets), desarrolladores, revisores | Planificador, revisión de PRs, chats, respuestas |
| **Nuevos** | Revisor final | Auditor e Ideas |

- El lugar **lo define el módulo, no se elige por agente**: así nadie le da terminal a un agente que corre junto a los tokens del servidor (`server.env`).
- En la app: «Agentes locales» y «Agentes nube», cada uno con su estado. Los nube muestran además su horario y su última corrida.
- Los nube usan lo que ya usa el planificador: los repos clonados en el servidor y `AgentRunnerPort`. Herramientas: las mismas de `planner`.
- El adaptador del servidor (`claude-cli-agent-runner.adapter.ts`) acepta `--max-budget-usd` desde la fase 4, pero **sin tope por ahora** (decisión 3): solo
  se pone si se configura `AGENT_MAX_BUDGET_USD`.
- **Límite:** un agente nube no corre pruebas ni ve dependencias instaladas. Lo que afirma es una hipótesis que Lucy comprueba después en el entorno.

## C. Directo a Lucy (4)

`start` exige un plan listo, y la ejecución, sus prompts y el chat dependen de `planId`. En vez de volverlo opcional en todas partes:

- Al pulsar **«Directo a Lucy»** se guarda un plan de tipo `direct`, con la descripción de la tarea y sin llamar a la IA. El resto del flujo no cambia.
- El prompt de Lucy cambia en ese caso: recibe un **encargo**, no un «plan aprobado». Explora el código, escribe criterios de aceptación y dice qué supuso.
- Si falta una decisión importante, Lucy pregunta antes de crear tickets. Hoy solo pregunta el desarrollador.
- La revisión final compara contra el encargo y los criterios de los tickets.

| Conviene directo | Conviene planificar |
|---|---|
| Bugs, textos, ajustes, un solo repositorio | Varios repositorios, cambios de datos, decisiones de diseño |
| Hallazgos del auditor, que ya traen archivo y evidencia | Funciones nuevas |

## D. Agente auditor (10)

Revisa los proyectos que le indiques, aunque nadie haya abierto una PR. **No arregla nada: crea tickets propuestos.**

**Qué busca:** bugs probables, incumplimientos de las reglas de arquitectura, riesgos de seguridad, código duplicado o muerto, y pruebas que faltan en lógica
delicada. Las reglas salen de `architecture_rules` del proyecto y de `REVIEW_RULES.md`. Sin reglas escritas, no opina de arquitectura: serían gustos suyos.

**Cómo evita el ruido**, que es lo que hace que estos agentes se dejen de usar:

- Máximo 10 tickets por corrida, cada uno con archivo, línea, evidencia y cómo comprobarlo.
- Una segunda pasada intenta refutar cada hallazgo; solo quedan los que sobreviven.
- Recibe los abiertos y los descartados, con tu motivo, para no repetirlos.
- Primero revisa lo que cambió desde la última corrida; después, un módulo por turno. No el repositorio entero cada vez.

## E. Agente de ideas (12)

Propone mejoras y funciones nuevas. Va separado del auditor porque el criterio es otro: uno dice «esto está mal» y el otro «esto podría valer la pena».

- Lee el código, `docs/`, los pendientes y las ejecuciones recientes (qué falla, qué reabres, qué corriges a mano).
- Máximo 5 ideas por corrida: problema, propuesta, beneficio, esfuerzo (chico, medio, grande) y qué se rompe si sale mal.
- Debe decir si ya existe algo parecido. Una idea sin un problema concreto detrás no se entrega.
- **Sus ideas nunca entran solas al modo auto.** Las aceptas tú, y las medianas o grandes pasan por el planificador.

## F. Tickets propuestos (9)

El auditor y el agente de ideas **crean tickets**, no un informe aparte. Son tareas locales del workbench (`Issue.createLocal`, que ya existe), en el proyecto de
tareas que se elija, y nunca se escriben en Plane.

- Nacen como **propuestos**: se ven en su propia lista y no se mezclan con tus tareas hasta que decides.
- Acciones: **Marcar Auto** (entra a la cola), **Aceptar** (queda como una tarea normal) y **Descartar**, con motivo.
- También puedes marcar «Auto» en una tarea tuya.

Lo propio de una propuesta va en una tabla aparte (`proposals`; ver «Fase 4» en Estado), para no cargar `issues`: agente que la creó, tipo (`bug`, `architecture`, `security`,
`tests`, `improvement`, `feature`), gravedad, esfuerzo, archivo, línea, commit, evidencia, huella para no repetirla y motivo del descarte.

## G. Programador (11)

El servidor ya usa `@nestjs/schedule`, pero con horarios fijos en variables de entorno. Hace falta que se editen desde la app.

- Tabla `schedules`: agente o modo auto, proyectos, días, hora, zona horaria, activo, última y próxima corrida.
- Un solo cron por minuto lee la tabla y lanza lo que toca. Es más simple que registrar un cron por fila y sobrevive a un reinicio.
- Nunca dos corridas a la vez de lo mismo. Si el servidor estaba apagado, se hace una sola corrida atrasada, no todas.
- Botones **«Ejecutar ahora»** y **«Pausar todo»**, y un historial con costo, duración y resultado.

Ejemplo: auditor lunes y jueves a las 03:00; ideas, el primer domingo del mes.

## H. Modo auto (13)

Marcas tickets como **Auto**, inicias la sesión a mano cuando no trabajas y el sistema los toma **de a uno, en tu orden**. Lo que te llega es la PR.
Corre siempre en tu PC. Termina cuando se acaba la cola, cuando la detienes o a la hora de término, si pusiste una.

```
Siguiente ticket en «Auto» ──no hay──► termina
        │ hay
¿Hay tokens? ──no──► espera al reinicio de la ventana y vuelve a mirar
        │ sí
Lucy crea los tickets internos → empieza sola → desarrollo, verificación, revisión → revisión final → PR
        │
        ├─ PR lista ─────────────► siguiente
        ├─ falló ────────────────► queda «Falló», sin reintento → siguiente
        ├─ necesita tu respuesta ► queda «Te espera» → siguiente
        └─ sin tokens ───────────► se pausa todo; al reiniciarse, sigue el MISMO ticket donde quedó
```

**La cola** es una tabla propia (`auto_queue`): tarea, posición, ejecución, motivo y estado (`queued`, `running`, `waiting_quota`, `waiting_user`, `done`,
`failed`).

**Qué cambia respecto a hoy**

- Lucy deja un borrador y tú pulsas el play (`begin`). En auto lo pulsa el sistema: **tu aprobación es haber marcado el ticket.**
- Solo toma lo que marcaste. Nunca elige por su cuenta.
- Si un agente pregunta, Lucy contesta cuando el encargo lo dice; si no, el ticket queda «Te espera». `EXECUTIONS_LUCY_ANSWERS` hoy vale para todo el
  servidor: tiene que poder decidirse por ejecución.
- Si el cambio toca una zona protegida (sección I), no se publica y queda «Te espera».

### Sin tokens no es un fallo (16)

Hoy `runClaude` lanza el mismo error si el agente falla o si se acabó la cuota: el trabajo queda fallido y la ejecución también. Hay que distinguirlos.

1. **Detectar.** El runner marca el resultado con `reason: 'quota'` y la hora de reinicio. La señal es `rate_limit_event`, que ya se lee para medir el consumo.
   **Falta capturar un caso real** para saber qué devuelve exactamente `claude -p` al agotarse la cuota, y dejarlo como test.
2. **Pausar.** El trabajo vuelve a pendiente con una columna nueva, `not_before` (la hora de reinicio más 2 minutos), sin sumar un intento. `claimNext` no entrega
   trabajos antes de esa hora. La ejecución sigue activa, no fallida.
3. **No insistir.** Mientras dure la pausa no se lanza ningún agente ni se toma otro ticket: todos comparten la misma cuota.
4. **Comprobar antes de seguir.** Al llegar la hora se hace la medida mínima que ya existe (`probeUsage`). Si todavía no hay cuota, espera al nuevo reinicio. Si no se
   conoce la hora, prueba cada 30 minutos.
5. **Retomar.** El mismo trabajo continúa en la misma carpeta, con lo que alcanzó a editar: el runner reutiliza el worktree y el prompt ya pide mirar `git status`
   antes de empezar. Si lo interrumpido fue una revisión, primero se descarta lo que haya dejado.

- **Cuota semanal agotada:** si el reinicio es después de la hora de término, la sesión termina y el ticket vuelve a la cola.
- **Antes de empezar un ticket** se mira la última medida: si la ventana ya está agotada, espera sin gastar un intento.
- Sirve también fuera del modo auto: una ejecución lanzada a mano deja de caerse por esto.

### Una ejecución fallida no se reintenta

Queda «Falló» con su motivo, sale de la cola y se pasa al siguiente ticket. Se conserva su carpeta, para que puedas reintentarla a mano, pero se baja su entorno para
liberar memoria. Para que vuelva al modo auto hay que marcarla de nuevo.

Esto no cambia las vueltas normales entre desarrollo y revisión, que son parte de la misma ejecución.

| Qué pasó | Qué hace |
|---|---|
| Sin tokens | Pausa todo y retoma el mismo ticket |
| El agente falló, tardó demasiado o no hizo cambios | «Falló» y siguiente |
| La verificación sigue fallando tras las correcciones | «Falló» y siguiente |
| El PC se apagó o se cerró el runner | El ticket vuelve a la cola y la sesión se detiene |
| La sesión de Claude expiró | El ticket vuelve a la cola y la sesión se detiene |
| **3 fallos seguidos** | La sesión se detiene: es probable que el problema sea el entorno, no los tickets |

### PRs que se acumulan

Cada ticket parte de `main`, y las PRs anteriores siguen sin merge. Por eso dos tickets de una misma sesión **no ven el trabajo del otro** y pueden chocar.

- Los tickets que dependen entre sí se marcan como un **grupo**, que ya existe: una rama y una PR para todos.
- Si un ticket toca archivos de otra PR del modo auto todavía abierta, su PR lo avisa y dice cuál conviene mezclar primero.

**Frenos:** sin tope semanal por ahora, hasta ver el consumo real. Queda el límite de gasto por trabajo del runner (`maxBudgetUsd`). Nunca hace merge ni despliega.

**Tu PC** tiene que estar encendido, sin suspenderse y con la sesión de Windows iniciada, porque el runner arranca al entrar.

## I. Automejora del workbench (14)

El workbench se registra como un proyecto más. Su repositorio está en GitHub y ya hay un adaptador que crea PRs ahí, pero **falta probarlo con una ejecución real**.

**Necesita primero:** su receta, `architecture_rules` (la arquitectura hexagonal que ya sigue) y un `verify_command` con lint, build y tests de los tres paquetes.

**Zonas protegidas.** Un sistema que se modifica a sí mismo no puede relajar sus propios controles. El modo auto no toca, sin tu revisión previa:

- permisos y herramientas de los agentes (`modules.ts`, `allowedTools`);
- topes de gasto, horarios y frenos del modo auto;
- aislamiento, llaves y subida de ramas del runner;
- credenciales, migraciones y `deploy/`;
- los prompts de los agentes y esta misma lista.

Se comprueba **en el runner, mirando el diff** antes de publicar, no solo pidiéndoselo al agente en el prompt.

**Cómo aprende.** Una retrospectiva semanal lee las ejecuciones y crea tickets propuestos, con evidencia. Mide:

| Señal | Qué dice |
|---|---|
| Revisiones por ticket | Si Lucy escribe buenos tickets |
| Observaciones rechazadas con razón | Si el revisor se equivoca |
| Propuestas descartadas | Si el auditor hace ruido |
| Tickets reabiertos y commits tuyos en la PR | Qué no supo hacer el sistema |
| PRs aceptadas sin cambios | La medida principal |
| Costo por PR aceptada | Si vale la pena |

**Cambiar un prompt es cambiar código.** Los prompts se editan en la base de datos: hace falta guardar sus versiones y poder volver atrás. Antes de aceptar uno, se prueba
con 5 a 10 tickets pasados y se compara con el actual.

## J. La suscripción

- **Consumo:** según la [página de soporte](https://support.claude.com/en/articles/15036540) (fechada el 30 de octubre de 2026), `claude -p` descuenta de los límites normales
  del plan. El cambio a un crédito aparte, anunciado para junio, está pausado. Puede volver, y cambiaría las cuentas del modo auto.
- **Reglas:** la [página legal](https://code.claude.com/docs/en/legal-and-compliance) dice que los límites suponen un uso «ordinary, individual» y no aclara si el uso programado
  y desatendido cuenta como tal. Por eso: solo para ti y una ejecución a la vez. Ofrecerlo a otras personas exige una API key.
- **No buscar gastar el 100 %.** La meta es tener PRs buenas, no llenar la cuota: si la cola está vacía, el modo auto termina.

## Fases

Cada una se puede usar sola. No se pasa a la siguiente sin cerrar la anterior.

| Fase | Incluye | Hecha cuando |
|---|---|---|
| **1. Corregir bien** | 1, 2, 3 | Una observación equivocada ya no tira la ejecución |
| **2. Directo a Lucy** | 4 | Un bug va de la tarea a la PR sin planificador |
| **3. Calidad antes de la PR** | 5, 6, 7 | Un test roto vuelve al desarrollador y la PR trae el informe final |
| **4. Auditor a mano** | 8, 9, 10 | Auditas el workbench con un botón y al menos la mitad de los tickets te sirven |
| **5. Con horario** | 11, 12 | El auditor corre solo una semana sin repetir tickets |
| **6. Modo auto** | 16, 13 | Se agotan los tokens a mitad de un ticket y, al reiniciarse, termina en una PR sin que intervengas |
| **7. Automejora** | 14 | Una mejora propuesta por el sistema llega a producción, con tu merge |

La fase 3 va antes del modo auto a propósito: sin verificación ni revisión final, el modo auto solo produciría PRs malas más rápido.

## Estado

**Fase 1, construida el 2026-12-14.**

- Los comentarios que sobran son sugerencias. Bloquea haber borrado código, comentarios o líneas comentadas ajenas al ticket.
- Quien corrige, o retoma un ticket reabierto, recibe su resumen y el diff de su trabajo. Todo desarrollador recibe además lo que dejaron los tickets ya terminados.
- `NO CORRESPONDE: <motivo>` se guarda en `ticket.objection`, también cuando corrigió el resto. El revisor recibe las dos versiones. Si la acepta, se borra; si insiste, el
  ticket pasa con el desacuerdo a la vista en el panel, en las dudas y en la PR.
- Sin correcciones pedidas, no hacer cambios sigue siendo un fallo.
- Probado con Claude real en un repositorio desechable, con una observación falsa. La ronda de corrección también se vio en una ejecución completa; un
  desacuerdo, todavía no.

**Fase 2, construida el 2026-12-14.**

- «Directo a Lucy» está en la tarea, junto a «Planificar», salvo en grupos y tareas cerradas. `plans.kind` vale `direct`: esos encargos no salen en el historial
  de planes ni sirven de base para replanificar.
- La pregunta previa y las respuestas viven en `executions.intake`; la ejecución sigue en borrador mientras espera (`POST executions/:id/answer`). Lucy pregunta dos
  veces como máximo, y solo si sin la respuesta el encargo quedaría sin cumplir.
- Lo que Lucy supuso aparece como duda del ticket («Supuse esto: …»), antes de pulsar Ejecutar y también en la PR.
- El runner no cambió.
- Probado de punta a punta con el runner y Claude reales, en un repositorio desechable y con GitHub simulado: un error llegó de la tarea a la PR sin planificador, y una
  tarea vaga generó una pregunta. Falta usarlo en un repositorio de verdad, probar una tarea con varios repositorios y la revisión final de un encargo.

**Fase 3, construida el 2026-12-14.**

- **Verificación tras cada desarrollo (5).** El trabajo `develop` lleva `verify` si el proyecto tiene una. El runner la corre después del commit, solo si hubo
  cambios y si el entorno no está caído, descarta lo que deje y devuelve `result.verification`. Si falla, el ticket vuelve al desarrollador con el final de la
  salida, sin gastar una revisión, como máximo 2 veces por ticket (`ticket.verification.fixes`). Después pasa al revisor con el fallo a la vista y una duda. El
  desarrollador puede decir `NO CORRESPONDE` también aquí. Un runner sin actualizar no manda el resultado y todo sigue como antes. La de antes de publicar sigue.
- **Revisión final automática (6).** Corre antes de la primera PR si hay 2 o más tickets o uno complejo (varios repositorios implican varios tickets). Tiene su
  módulo, `task-final`, y su agente («Revisor final», Opus, esfuerzo medio). Recibe un `git diff` por repositorio, contra la rama base que ahora informa el
  runner al desarrollar. El informe va en la descripción de la PR, con «Revisión final»; si la revisión falla o no hay agente, se publica igual y la PR dice que
  no se hizo. Si se agregan tickets mientras corre, el informe se descarta y se hace otro al terminarlos. Al cancelar, queda fallida. Lo que se corrige con la
  PR ya abierta no la repite: el usuario la pide a mano, como antes.
- **Revisor por dificultad (7).** Los revisores pueden tener nivel. Un ticket va al revisor de su nivel; si no hay, a los revisores sin nivel, por turnos. La
  migración dejó a Pilar como revisora de los complejos (esfuerzo alto) si nadie la había tocado.
- Los hallazgos `high` todavía no crean tickets: se decide tras 5 a 10 ejecuciones.
- **La verificación todavía no está activa en ningún proyecto real:** hay que poner el nombre en el proyecto (`verify_command`) y el comando en
  `verifications` del runner.
- Probado de punta a punta con el runner y Claude reales y GitHub simulado: una verificación que exigía un `CHANGELOG.md` falló, el ticket volvió al
  desarrollador sin gastar revisión y pasó; después vinieron la revisión final y la PR con su informe. En esa prueba el revisor y el revisor final marcaron el
  `CHANGELOG.md` como «no pedido»: ahora sus prompts dicen que lo que se cambió para pasar la verificación lo exige el proyecto. Falta probarlo con un
  proyecto real y con un ticket complejo.

**Fase 4, construida el 2026-12-14.**

- **Agentes locales y nube (8).** `LOCAL_MODULES` (en `ai-agents/domain/modules.ts`, con su espejo en la app) dice qué módulos corren en el PC: los de la
  ejecución de tareas. Los demás corren en el servidor. La página de Trabajadores los muestra en dos grupos. El estado de cada grupo, el horario y la última
  corrida de los nube quedan para la fase 5; la última auditoría se ve en Propuestas. El adaptador de Claude del servidor pone `--max-budget-usd` solo si
  se configura `AGENT_MAX_BUDGET_USD`: por ahora no hay tope.
- **Propuestas (9), con una desviación:** la propuesta vive sola en la tabla `proposals` y **la tarea se crea al aceptarla**, no al proponerla. Así no hubo que
  filtrar un estado nuevo en cada listado de tareas (kanban, organizador, sync, ejecuciones). Al aceptar se elige el proyecto de tareas; la tarea es local, con
  el repositorio puesto y la evidencia en la descripción. Descartar exige motivo. La página es «Propuestas» (`/proposals`). **«Marcar Auto» queda para la
  fase 6**, cuando exista la cola.
- **Auditor (10).** Módulo `auditor` con su agente («Auditor», Opus, esfuerzo alto), con las herramientas del planificador más `git diff`. Se lanza a mano
  desde Propuestas, sobre un proyecto con enlace al repositorio. Corre en el servidor sobre un worktree propio del mirror, al día con la rama principal, y se
  borra al terminar. Mira primero lo que cambió desde la auditoría anterior y después una parte por turno (cada módulo de `src/` o `src/app/` de cada
  carpeta de primer nivel), la que hace más tiempo que no se mira. Recibe las reglas del proyecto, debe leer los `CLAUDE.md` y `REVIEW_RULES.md` del
  repositorio, y las últimas 60 propuestas con el motivo de las descartadas. Máximo 10 hallazgos; una segunda llamada intenta refutar cada uno y solo quedan
  los que sobreviven. La huella (repositorio, tipo, archivo y título normalizado) evita repetirlos. Una auditoría cortada por un reinicio queda fallida.
  Tiene 30 minutos por llamada (`AGENT_TIMEOUT_MS` no aplica). Corridas en `audit_runs`.
- Probado con Claude real sobre el workbench (clonado de GitHub, con el resto de GitHub simulado). La primera corrida tomó `workbench-app/src/app/ai-agents`:
  1 hallazgo, sobrevivió y quedó como propuesta (el formulario de trabajadores manda `claude` aunque esté deshabilitado). Se aceptó desde la app y quedó
  como tarea local con su repositorio. La segunda, sin cambios en el código, tomó la parte siguiente (`core`): 2 hallazgos, 1 refutado, 1 nuevo. Cada
  corrida tardó unos 2 minutos. **Falta lo que dice «Hecha cuando»:** auditar el workbench de producción y ver si al menos la mitad de los tickets sirven.

## Decisiones tomadas (2026-12-14)

1. **El modo auto corre siempre en tu PC.** No habrá un runner en el servidor.
2. **Solo el workbench**, por ahora.
3. **Sin tope semanal**, por ahora: primero se prueba y después se decide el número.
4. **Sin avisos**, por ahora. El estado se ve en la cola.
5. **Nombres genéricos:** «Auditor» e «Ideas».
6. **Los agentes crean tickets y tú marcas cuáles son Auto.** Se toman de a uno.
7. **Sin tokens se espera; una ejecución fallida no se reintenta** y se pasa al siguiente ticket.

### Fase 5 (construida)

- Módulo `schedules` en servidor y app («Programador»): horarios por agente (auditor o ideas), proyectos, días, hora y zona horaria; un cron por
  minuto los revisa. «Pausar todo», «Ejecutar ahora» (corre aunque esté pausado y no mueve la próxima) y un historial con costo, duración y resultado.
- Tras una caída o una pausa corre **una sola vez** y planifica la siguiente desde ahora.
- Agente «Ideas» (módulo `ideas`, nube): una sola pasada, hasta 5 ideas con problema, propuesta, beneficio, esfuerzo, riesgo y si ya existe algo parecido.
  Sus propuestas llevan `source: ideas` y no entran solas al modo auto.
- Probado en local: el cron la lanzó a la hora exacta (`trigger: schedule`), 2 min 17 s, US$1,06, 3 ideas; la pausa frenó un horario vencido y al
  reanudar se puso al día una vez.

Desvíos: Ideas no lee las ejecuciones recientes (el módulo `executions` no exporta nada todavía) ni tiene pasada que refute; «el primer domingo del mes»
es la opción «solo la primera semana»; el historial son las `audit_runs` con agente, disparo y costo; en Trabajadores el grupo nube enlaza al Programador.
Falta comprobar «Hecha cuando»: que el auditor corra solo una semana sin repetir tickets.
