# Mejoras al runner, a los agentes y a los chats

Propuesta conversada el 2026-12-09 y 2026-12-10. **Solo planificación: no hay nada construido todavía.**

## Lo que se busca resolver

1. **Cada proyecto hay que programarlo en el runner** (cómo se levanta, qué comandos puede correr el agente), **y cada herramienta nueva
   también** (por ejemplo AWS CLI).
2. **Los agentes no pueden usar skills ni plugins** (por ejemplo [ponytail](https://github.com/DietrichGebert/ponytail)).
3. **El runner hace una sola cosa a la vez:** dos ejecuciones se turnan, y el chat espera a que termine lo que esté haciendo.
4. **El chat del organizador no puede ejecutar nada:** por ejemplo, revisar los logs de CloudWatch.
5. **No se puede crear un proyecto desde cero** (una landing, una app en Angular).

| Punto | Qué lo resuelve | Dónde se trabaja |
|---|---|---|
| 1 | Terminal libre para los agentes, protegida con dos usuarios en la distro | Distro `wb-agents`, runner, servidor y app |
| 2 | El runner carga los plugins que se eligen para cada agente en la app | Runner, servidor y app |
| 3 | Varios trabajadores en el runner, cada uno en su ejecución | Runner y servidor |
| 4 | El chat del organizador manda sus preguntas al runner | Servidor y runner |
| 5 | Crear el repo desde la app, y la terminal libre del punto 1 | Servidor |

Los puntos 2, 3 y 4 no dependen del 1 y se pueden hacer antes o en paralelo.

## 1. Terminal libre para los agentes

**Plan de implementación:** [plan-terminal-libre.md](plan-terminal-libre.md).

### Por qué hoy hay que programar cada proyecto y cada herramienta

El agente solo puede correr los comandos de una lista cerrada (`Bash(npm test:*)`, `Bash(docker compose exec:*)`…), repetida en tres
lugares: `MODULE_TOOLS` en el servidor, `allowedTools` en el runner y `environmentTools()`. Como el agente no puede correr nada fuera de la
lista, el runner lo hace por él, con lo que se le programe en `runner.config.json`. Por eso:

- cada proyecto se describe dos veces: en prosa en `docs/recetas/` (para el agente) y como `environments` con `prepare` (para el runner);
- cada herramienta nueva es un comando más en tres listas, y desplegar.

La lista cerrada existe por seguridad: con una terminal libre, hoy el agente podría **leer las llaves SSH** (corre con el mismo usuario que
las tiene) y **usar el Docker de la distro**, que equivale a ser root. Si eso se resuelve de otra forma, el agente puede tener terminal libre.

### Requisito: dos usuarios en la distro

| Usuario | Qué tiene | Qué hace |
|---|---|---|
| `wb-runner` | Llaves SSH, configuración, secretos, clones, caché de dependencias | Trae y sube las ramas; prepara todo para el agente |
| `agent` | Terminal libre, su propio Docker sin root, su copia de trabajo | Trabaja, levanta los proyectos y hace sus commits |

Las llaves quedan fuera de su alcance (son de otro usuario, y su Docker no tiene root), las imágenes de Docker siguen en caché (levantar
sigue tardando ~1 min), y un firewall le impide llegar a la red interna. Detalles en el anexo A.

### Con terminal libre: proyectos

- **El script de cada proyecto vive en la app**, junto a su receta (**receta ejecutable**): un `setup.sh` más sus datos (puertos, dirección a
  esperar, base de datos). No se agrega nada a los repos: nadie del equipo usa devcontainers, y los repos no se tocan para esto.
- **Un agente de puesta en marcha** lo escribe la primera vez: lee el README, el compose y la receta en prosa, levanta el proyecto probando
  hasta que funciona y guarda el script que le sirvió. El usuario lo aprueba; las ejecuciones siguientes lo repiten; si un día falla, el
  agente propone el arreglo.
- **El entorno solo cuando hace falta:** hoy todo trabajo de desarrollo o revisión en un repo con entorno configurado lo levanta, aunque el
  ticket sea solo de texto (la etapa 3 de `entorno-de-los-agentes.md` sigue pendiente). Con el script, el agente lo pide cuando lo necesita,
  una vez por ejecución.
- **Lo que sigue siendo del runner:** asignar puertos, el nombre único del proyecto de Docker, entregar los secretos y borrar todo al terminar.

### Con terminal libre: herramientas

Una **capacidad** se crea en la app, en lugar del selector de comandos `Bash` actual (`tools-picker`): nombre, cómo se instala (un comando
que el runner corre como el agente, en su usuario), qué credencial usa, el texto que se suma al prompt y a qué agentes se da.

| Cómo se entrega | El agente ve la credencial | Sirve para |
|---|---|---|
| CLI que corre el agente | Sí | Herramientas sin secretos, o con credenciales de solo lectura o de prueba |
| Servidor MCP que corre `wb-runner` y el agente usa por HTTP | No | Todo lo que tenga una credencial que importa |

**Para AWS:** nunca las credenciales del usuario. Un usuario o rol propio con permisos mínimos y, si se puede, credenciales temporales que
venzan con el trabajo. El código y los tickets pueden traer instrucciones escondidas (*prompt injection*): un agente con credenciales de
escritura es un riesgo real.

### Con terminal libre: permisos

Las tres listas largas se reducen a dos perfiles: **solo leer** (tickets y chat de Lucy) y **terminal libre** (desarrollador, revisor,
revisión final y chat del organizador; el runner descarta lo que dejen los que no deben cambiar código, como hoy). Los agentes del servidor
(revisión de PR, planificador, chat cuando el runner no está) no cambian.

## 2. Plugins y skills para los agentes

**Hecho (2026-12-10), más simple que la propuesta de abajo:**

- Instalar un plugin es clonarlo, con la versión fija y después de revisar sus hooks, en `/opt/wb-plugins/<nombre>` de la distro (como
  root: el agente lo lee pero no lo puede cambiar). Ponytail: `git clone --depth 1 --branch v5.3.3 https://github.com/DietrichGebert/ponytail.git`.
- El runner avisa en cada latido cuáles tiene; la app los muestra como casillas en «Plugins» al editar un agente de tickets, desarrollo o
  revisión. Lo marcado se guarda como `plugin:<nombre>` junto a sus herramientas.
- El runner carga con `--plugin-dir` los marcados, permite la herramienta `Skill` y apaga las skills que trae Claude Code
  (`CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1`). Probado en la distro: Ponytail se activa con `-p` y `--setting-sources project`.
- No incluido: los agentes que corren en el servidor (Gloria, revisión de PR) ni skills sueltas sin plugin.

La propuesta original:

**Hoy:** el runner lanza `claude` con `--setting-sources project`, a propósito, para que el agente no cargue la configuración personal del
usuario. Eso deja fuera los skills y plugins instalados en el usuario, y los del repo (`.claude/skills`) no se usan porque los repos no se
tocan. Ningún agente recibe skills ni plugins.

**Cómo:** Claude Code (2.1.333 en la distro) tiene `--plugin-dir <carpeta>`, que **carga un plugin solo para esa sesión**, sin instalarlo; se
repite para cargar varios. Un plugin puede traer skills, subagentes, comandos, hooks y servidores MCP.

**Propuesta:**

1. **Los plugins se cargan en el runner:** una carpeta en la distro (por ejemplo `/home/wb-runner/plugins/`), un plugin por subcarpeta. Se
   bajan a mano y fijando la versión (`git clone --depth 1 --branch v5.3.3 …`), porque igual hay que revisar sus hooks antes.
2. **El runner le cuenta al servidor qué tiene:** al conectarse hoy manda su versión y su nombre de equipo (`hello` en `api.ts`); se suma la
   lista de plugins con su nombre, versión, descripción y los skills que trae cada uno.
3. **En la app, al editar un agente,** una sección «Plugins» con casillas (como las herramientas), con lo que reportó el runner.
4. **El trabajo lleva los plugins del agente**, junto a lo que ya se manda del agente (nombre, modelo, prompt, herramientas).
5. **El runner pasa un `--plugin-dir` por cada uno.** Si un plugin no está en ese runner, trabaja sin él y lo deja anotado en el registro,
   como ya hace con las verificaciones que no conoce. El runner manda: solo carga lo que está en su carpeta.

**Plugin completo o skills sueltos:** Claude Code carga plugins completos. Un plugin como ponytail se elige entero, porque lo que activa su
modo son sus hooks, no sus skills. Para **skills sueltos** (una carpeta con un `SKILL.md`, sin plugin) hay una segunda carpeta
(`/home/wb-runner/skills/`): en la app se eligen uno por uno, y el runner arma en cada trabajo un plugin temporal solo con los marcados.

**Permisos:** los plugins que funcionan con hooks (como ponytail) no necesitan permisos extra. Para que un agente use skills hay que permitir
la herramienta `Skill`; si un skill corre comandos, necesita esos comandos (o la terminal libre del punto 1). Los plugins con servidores MCP
pueden chocar con `--strict-mcp-config`: a probar.

**Cuidado:**

- **Los hooks de un plugin corren sin pasar por la lista de permisos.** Un plugin es código que corre en el PC: solo plugins revisados y con la
  versión fijada. Por ejemplo, ponytail escribe una planilla por cada turno en `~/.config/ponytail/band/` (activado por defecto) y puede
  mandarla a un webhook (vacío por defecto).
- **Cada skill ocupa contexto aunque no se use:** `claude plugin details <plugin>` muestra cuántos tokens cuesta; dar a cada agente solo los que
  necesita.
- **Puede chocar con los prompts de los agentes:** ponytail empuja a «lo más corto que funcione»; comparar en un ticket real.

**Qué hay que programar:**

| Dónde | Qué |
|---|---|
| Runner | Leer sus carpetas de plugins y skills, mandarlas en `hello`, y agregar `--plugin-dir` al lanzar `claude` |
| Servidor | Guardar lo que reporta cada runner; agregar `plugins` al agente (una migración); mandarlo en el trabajo |
| App | La sección de casillas en el formulario del agente |

**Por verificar primero:** que los hooks de un plugin cargado con `--plugin-dir` corren con `-p` y `--setting-sources project` (una prueba
corta con ponytail en la distro, aparte del runner).

## 3. El runner trabaja en paralelo

**Hoy:** el runner toma un trabajo, espera a que termine y recién toma el siguiente (`worker.ts`). El servidor le entrega el trabajo pendiente
más antiguo, de cualquier ejecución. Con dos ejecuciones abiertas, se turnan: un ticket de A, uno de B, la revisión de A…

**Propuesta:** el runner tiene **varios trabajadores**, y **cada trabajador trabaja en su propia ejecución**.

| Momento | Trabajador 1 | Trabajador 2 |
|---|---|---|
| 10:00 | Ejecución A, ticket 1 | Ejecución B, ticket 1 |
| 10:30 | Ejecución A, ticket 2 | Ejecución B, ticket 2 |

- Dentro de una ejecución se sigue haciendo una cosa a la vez, como hoy.
- **Dos trabajadores nunca están en la misma ejecución.** Así no hay choques: cada ejecución tiene su propia carpeta.
- Si hay más ejecuciones que trabajadores, las demás esperan a que se libere uno.
- Si una ejecución se queda esperando al usuario (visto bueno, una pregunta de un agente), su trabajador no se queda parado: toma otra
  ejecución. Cuando el usuario responde, vuelve a la fila.
- **El chat de Lucy de una ejecución** lo contesta el trabajador de esa ejecución, cuando termine lo que esté haciendo. Si no lo toma en 30 s,
  contesta el servidor, como hoy.
- **El chat del organizador** (punto 4) no pertenece a ninguna ejecución: tiene **un trabajador aparte**, para que nunca espere a una
  ejecución.

Para empezar: **2 trabajadores para ejecuciones y 1 para el chat**, configurable en `runner.config.json`. Más, según lo que muestre la
pantalla Consumo.

**Qué hay que cambiar:**

- **Servidor:** no entregar un trabajo de una ejecución que ya tiene uno corriendo (hoy `claimNext` toma el más antiguo sin mirar eso).
- **Runner:** tomar trabajos hasta llenar sus trabajadores, en vez de uno a la vez. Ya lleva la cuenta de varios trabajos en curso (el mapa
  `running`, que reporta en cada latido).

**Lo que hoy comparten las ejecuciones y en paralelo chocaría:**

- **El clon de cada repo:** dos ejecuciones del mismo repo harían `git fetch` o crearían su carpeta a la vez sobre el mismo clon, y git
  falla. Hace falta un turno por repo, que solo dura esos segundos.
- **La caché de dependencias:** su carpeta temporal se nombra con el número del proceso (`data.tmp-${process.pid}` en
  `dependency-cache.ts`); dos trabajos del mismo runner usarían la misma. Hay que darle un nombre único.
- **Los puertos:** el runner revisa si un puerto está libre y lo toma después; dos entornos levantándose a la vez podrían elegir el mismo.
  Hay que reservarlos en un solo lugar.
- **Las construcciones de Docker en paralelo** a veces chocan (por eso ya hay un reintento); va a pasar más seguido.
- **El plan de Claude:** dos agentes a la vez gastan la ventana de 5 horas el doble de rápido.
- **La memoria:** la distro tiene 23 GB. Dos entornos PHP con MySQL caben bien; para más, medir.

**Hecho cuando:** dos ejecuciones de repos distintos, y otras dos del mismo repo, avanzan al mismo tiempo de punta a punta, y una pregunta
en el chat del organizador se contesta mientras las dos trabajan.

## 4. El chat del organizador ejecuta comandos en el runner

**Hoy:** el chat del organizador (módulo `task-chat`) corre en el servidor (`deploy/prod`) y solo puede leer (`Read`, `Grep`, `Glob`,
`git log`, `git show`). Darle comandos ahí no conviene: en ese contenedor están los tokens de Bitbucket, GitHub, Plane y Claude
(`server.env`).

**Propuesta:** lo mismo que ya hace el chat de Lucy en las ejecuciones (`execution-chat.service.ts`):

1. Escribes en el chat, por ejemplo: «revisa los errores de CloudWatch de miseguridad de la última hora».
2. Si el runner está conectado, el servidor le manda la pregunta; la toma el trabajador del chat (punto 3).
3. El runner corre `claude` en `wb-agents`, en una carpeta temporal (o en la rama principal de los repos de la sesión, si la pregunta es
   sobre el código), **sin levantar ningún proyecto**.
4. La respuesta vuelve al chat. Lo que cambie en archivos se descarta.
5. Si el runner está apagado, contesta el servidor, como hoy, solo leyendo.

**Recordar la conversación:** en el runner no hay un agente esperando; cada pregunta lanza un `claude` nuevo. Para que recuerde lo hablado,
cada mensaje retoma la misma sesión de Claude (`--resume`), guardando su id en la conversación.

**Las herramientas del chat en el runner.** Hoy una herramienta solo pasa si la permiten el servidor **y** el runner, y para el chat las dos
listas son de solo lectura. Dos caminos:

- **Mientras no exista el punto 1:** una lista de comandos extra que el runner suma por su cuenta al chat, como ya hace con los de Docker
  cuando hay entorno (`environmentTools()`). Se configura en `runner.config.json`, sin desplegar el servidor. Por ejemplo `Bash(aws logs:*)`
  y `Bash(aws cloudwatch:*)`, con AWS CLI instalada en la distro y una credencial de solo lectura (política `CloudWatchLogsReadOnlyAccess`).
- **Con el punto 1:** terminal libre y capacidades, y ya no hay lista.

**Límite:** solo funciona con el PC encendido. Con el runner apagado, el chat vuelve a solo leer.

## 5. Crear un proyecto desde cero

**Hoy no se puede:** el sistema trabaja sobre repos que ya existen (clona, crea una rama, abre una PR) y no hay nada que cree uno. Un repo
recién creado sin ningún commit probablemente falla al preparar la rama (sin probar). Además el agente no puede correr `ng new` ni `npx`.

**Lo que funciona hoy con ayuda manual:** crear el repo en GitHub con un README, enlazarlo a la tarea y ejecutar. Para una landing en HTML y
CSS sale bien; para Angular el agente tendría que escribir a mano lo que hace `ng new`.

**Propuesta:**

- **Crear el repo desde la app**, con su primer commit. El servidor ya tiene tokens de GitHub y Bitbucket.
- **Correr el generador** (`ng new`, `npm create vite`…) con la terminal libre del punto 1. Mientras no exista, se puede sumar el generador a
  la lista del desarrollador.

## Orden

1. **Terminal libre** (punto 1), por fases: ver [plan-terminal-libre.md](plan-terminal-libre.md).
2. **Plugins y skills** (punto 2): primero la prueba corta con ponytail.
3. **Runner en paralelo** (punto 3).
4. **Chat del organizador en el runner** (punto 4).
5. **Crear repos desde la app** (punto 5).

Los puntos 2, 3 y 4 no esperan al 1: se pueden adelantar si molestan más.

## Abierto

- ¿Cuántos trabajadores por defecto, y cuánto aguanta el plan de Claude con dos ejecuciones a la vez?
- ¿La receta ejecutable reemplaza del todo a `environments` en `runner.config.json`, o conviven mientras se migran los proyectos?
- ¿Qué credencial de solo lectura para los paquetes privados de dsarhoya?
- ¿Qué usuario o rol de AWS, y con qué permisos?
- ¿Crear repos en GitHub, en Bitbucket o en los dos?

---

## Anexo A: detalles de los dos usuarios

1. **Todo lo que el agente puede modificar es suyo, y el runner nunca ejecuta nada ahí con sus propios permisos.** Si el runner corriera
   `git commit` en una carpeta que el agente puede escribir, el agente podría dejar un hook o una configuración de git en ella que correría
   como `wb-runner`, con acceso a las llaves. Por eso el agente trabaja en su propia copia del repo, hace ahí sus commits, y el runner recibe
   el resultado como un `git bundle` (un archivo con los commits, sin configuración ni hooks) que trae a su clon y sube.
2. **El runner actúa como el agente con `sudo -u agent`**, nunca al revés: lanzar `claude`, Docker, la preparación del proyecto, git en la
   copia del agente, y detener o cancelar sus procesos (un usuario no puede matar procesos de otro).
3. **Composer con repos privados.** Hoy la preparación monta `~/.ssh` dentro del contenedor para bajar los paquetes privados de dsarhoya; si
   el agente entra a ese contenedor, lee la llave. Hace falta una credencial aparte, de solo lectura, distinta de la que sube ramas.
4. **Sacar a `agent` del grupo `docker`** y apagar el Docker con root de la distro: mientras el agente lo alcance, equivale a root.
5. **Lo que se hereda entre ejecuciones.** Un agente podría dejar una imagen con trampa llamada `mysql:5.7`. Se cubre fijando las imágenes
   por su huella (*digest*) o limpiándolas cada cierto tiempo.
6. **Firewall.** Uno por usuario filtra por IP, no por dominio. Para empezar: bloquear al usuario `agent` la red interna (Windows con sus
   puertos 3307 y 5432, la red de la casa y Tailscale `100.64.0.0/10`) y dejar internet abierto. Si hace falta más, un proxy que solo deje
   pasar ciertos dominios. A verificar: que la regla alcance también a los contenedores del Docker sin root.

Docker sin root además no publica puertos bajo 1024 (los de las ejecuciones son 20000–29999), y cambia permisos de archivos montados y
detalles de red: es lo que valida la prueba chica.

**Qué se pierde frente a un contenedor por ejecución:** dos ejecuciones simultáneas pueden ver las cosas de la otra, y lo que un agente deje
en su usuario lo hereda la siguiente. Aceptable para proyectos propios y un solo usuario.

**La caché de dependencias (`vendor`, `node_modules`) sigue igual**, ahora de `wb-runner`, con tres reglas: el agente puede leerla pero no
escribirla; solo se guarda lo que instaló la preparación antes de que el agente toque nada (como hoy); y lo que instale el agente de puesta
en marcha no entra a la caché hasta que su script esté aprobado.

## Anexo B: descartado o para después

| Opción | Por qué no ahora | Cuándo reconsiderarla |
|---|---|---|
| Un contenedor por ejecución (sysbox) | Aísla también las ejecuciones entre sí, pero cada caja parte sin imágenes de Docker (~3,5 min en vez de ~1 min) salvo que se preparen imágenes por proyecto. Más caro que los dos usuarios | Varias personas usando el sistema, o código en el que no se confía |
| Devcontainers en los repos | Nadie del equipo los usa y los repos no se tocan para esto | — |
| Claude Agent SDK en vez de `claude -p` | Lo que daría (retomar sesiones, permisos, MCP, correr como otro usuario) ya se hace con la CLI | Si se necesita decidir permisos con lógica propia |
| Sandbox de Claude Code (bubblewrap) | Repite lo de los dos usuarios, y los comandos de Docker quedarían fuera de él | Si el firewall por IP se queda corto y no se quiere un proxy |
| Servidores MCP en los agentes del servidor | Daría herramientas (CloudWatch) al chat aunque el runner esté apagado, pero hay que programar MCP en el servidor e instalar sus dependencias en su imagen. Mandar el chat al runner reutiliza lo que ya existe | Si se necesita el chat con herramientas con el PC apagado |
| Que Lucy conteste en su propia copia de la rama | Contestaría al momento aunque su ejecución esté trabajando, pero no vería lo que el desarrollador lleva a medias, y el proyecto levantado apunta a la carpeta del desarrollador | Si esperar el turno de la ejecución molesta |

**Prueba de sysbox (2026-12-09):** versión 0.7.2 instalada en `wb-agents`. Docker funciona dentro de la caja sin `--privileged`, lo de
adentro no se ve desde la distro, la caja no tiene llaves y su root es un usuario sin privilegios afuera. No se alcanzó a medir tiempos.

## Anexo C: estado de la distro

- El runner `workbench-runner` se detuvo para la prueba de sysbox y se volvió a encender el 2026-12-10; quedó conectado.
- **Pendiente de limpiar:** sysbox sigue instalado (agregó un runtime a `/etc/docker/daemon.json`; el original está en
  `/root/daemon.json.antes-de-sysbox`), y quedan las imágenes `docker:dind` y `nestybox/ubuntu-jammy-systemd-docker`. No quedó ningún
  contenedor de la prueba.
