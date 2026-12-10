# Plan de implementación: terminal libre para los agentes

Plan del punto 1 de [sandbox-y-capacidades.md](sandbox-y-capacidades.md), escrito el 2026-12-10.

**Estado:** fases 0, 1, 2, 6 y 7 hechas y en uso (2026-12-10). Falta probar las fases 1 y 2 con una ejecución real. La fase 3 está desplegada y probada. De la fase 4, los pasos 1 a 3 están desplegados. La fase 5 (AWS) está desplegada. Siguen los pasos 4 y 5 de la fase 4.

**Objetivo:** que los agentes del runner (desarrollador, revisor, revisión final y, más adelante, el chat del organizador) tengan una terminal
libre, para dejar de programar en el runner cómo se levanta cada proyecto y qué comandos puede correr el agente, sin que puedan leer las
llaves ni administrar el Docker de la distro.

Cada fase se puede usar sola, termina con algo comprobable y no se pasa a la siguiente sin cerrar la anterior.

## Cómo queda

**Dos usuarios en `wb-agents`:**

| Usuario | Qué tiene | Qué hace |
|---|---|---|
| `wb-runner` (nuevo) | El código del runner, `runner.config.json`, las llaves SSH, los clones, los secretos, la caché de dependencias, los plugins | Habla con el servidor, trae y sube las ramas, prepara todo para el agente |
| `agent` (el de hoy, sin llaves) | Su sesión de Claude, su Docker sin root, sus copias de trabajo | Trabaja, levanta los proyectos y hace sus commits |

**La regla que sostiene todo: lo que el agente puede modificar es suyo, y el runner nunca ejecuta nada ahí con sus propios permisos.** Si el
runner corriera git en una carpeta que el agente puede escribir, el agente podría dejar un hook o una configuración de git (`core.hooksPath`,
un filtro en `.gitattributes`, `core.sshCommand`) que correría como `wb-runner`, con acceso a las llaves. Por eso:

- todo lo que pasa en las carpetas del agente lo corre el runner **como el agente** (`sudo -u agent`);
- los commits llegan al runner como un **`git bundle`**: un archivo con los commits, sin configuración ni hooks, que el runner trae a su clon.

**Un trabajo de desarrollo, de punta a punta:**

1. `wb-runner`: `git fetch` en su clon (con las llaves).
2. Como `agent`: crea o actualiza su copia del repo, clonando del clon del runner (sin red ni llaves).
3. Como `agent`: copia la caché de dependencias y los archivos de secretos, levanta el proyecto con su Docker y corre la preparación.
4. Como `agent`: `claude -p` con terminal libre.
5. Como `agent`: `git add`, `git commit` (con la firma del agente) y `git bundle create`.
6. `wb-runner`: trae el bundle a su clon, comprueba que solo agrega commits sobre la rama que tenía, y sube.

## Fase 0: prueba chica, sin tocar el runner

Comprobar que los proyectos funcionan con Docker sin root y que el aislamiento se sostiene, antes de cambiar nada.

**Antes:** desinstalar sysbox, restaurar `/etc/docker/daemon.json` desde `/root/daemon.json.antes-de-sysbox` y borrar las imágenes
`docker:dind` y `nestybox/ubuntu-jammy-systemd-docker` (quedaron de la prueba del 2026-12-09).

**Pasos:**

1. Crear un usuario de prueba `wb-prueba`, sin `sudo` y fuera del grupo `docker`.
2. Instalar Docker sin root para él: paquetes `uidmap` y `docker-ce-rootless-extras`, rangos en `/etc/subuid` y `/etc/subgid`,
   `dockerd-rootless-setuptool.sh install` y `loginctl enable-linger wb-prueba` (para que su Docker siga vivo sin sesión abierta).
3. Copiarle un clon de miseguridad-web y sus archivos locales (de `secretsDir`), y levantarlo con los mismos archivos de compose y pasos de
   `prepare` de `runner.config.json`, a mano.
4. Medir: primera vez (sin imágenes) y segunda vez (con caché). Comparar con hoy (~3,5 min y ~1 min).
5. Correr los tests dentro del contenedor, `curl` a la app, y revisar los permisos de lo que crean los contenedores (`var/`, `vendor/`).
6. Firewall: reglas de `iptables` con `-m owner --uid-owner wb-prueba` que bloqueen la red interna: la IP de Windows desde WSL (puertos 3307
   y 5432), la red de la casa y Tailscale `100.64.0.0/10`. Comprobar que **los contenedores** de `wb-prueba` tampoco llegan (su tráfico sale
   por un proceso de `wb-prueba`, así que la regla debería alcanzarlo) y que internet sí (npm, packagist, github).
7. Aislamiento: comprobar que `wb-prueba` no puede leer `~/.ssh` ni `runner.config.json` de `agent`, ni usar `/var/run/docker.sock`.
8. Flujo de git: con `wb-prueba` clonar del clon de `agent`, hacer un commit, crear un bundle; con `agent` traerlo a su clon.

**Hecha cuando:** miseguridad-web responde y sus tests pasan con Docker sin root, levantar con caché tarda ~1 min, `wb-prueba` no puede leer
las llaves ni llegar a la red interna (tampoco desde un contenedor), y el bundle llega al clon.

**Si falla:** si Docker sin root no sirve para estos proyectos (permisos de archivos, red), la alternativa es volver a evaluar sysbox
(anexo B del documento principal) antes de seguir. Se borra con `userdel -r wb-prueba` y quitando las reglas.

### Resultado (2026-12-10): funciona

- **miseguridad-web levanta con Docker sin root en ~50 s** con las imágenes ya bajadas (hoy ~1 min), y responde 200. `compose up` 7–11 s,
  `composer install` desde la caché 4 s, el resto son los pasos de `prepare`. Bajarlo todo tarda 5 s y no deja contenedores.
- **Tests:** phpunit corre dentro del contenedor, pero la rama de prueba (`b0047ee9`, de `main`) tiene un test con sintaxis que PHP 7.3 no
  entiende y no trae phpstan: es del código, no de Docker. Hay que repetirlo con una rama al día en la fase 1.
- **Aislamiento:** `wb-prueba` no puede listar `/home/agent`, ni leer las llaves, `runner.config.json`, los secretos o la sesión de Claude,
  ni usar `/var/run/docker.sock` ni `sudo`.
- **Firewall:** llegan internet y GitHub, y su propia base (desde la máquina y desde el contenedor). No llegan Windows (3307), el servidor por
  Tailscale ni `localhost:3000` de otra distro. Ni desde la máquina ni desde un contenedor.
- **Git:** el bundle del agente llega al clon del runner como avance directo; un hook y un `core.fsmonitor` que dejó el agente en su copia no
  se ejecutan; una historia reescrita se rechaza.

**Lo que hubo que ajustar** (para repetirlo en la fase 1 con `agent`):

1. **Red de Docker sin root:** para que un contenedor llegue a un puerto publicado en la máquina (la base en `host.docker.internal`),
   override del servicio de usuario `docker.service` con `Environment=DOCKERD_ROOTLESS_ROOTLESSKIT_DISABLE_HOST_LOOPBACK=false`, y en
   `~/.config/docker/daemon.json` `{ "host-gateway-ips": ["10.0.2.2"] }`.
2. **Firewall:** la cadena empieza con `-m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT` (si no, se bloquean las respuestas de sus
   propios puertos) y permite en `lo` solo el rango de puertos del runner (`20000–29999`) y DNS. Bloquear `lo` hace falta porque **en WSL2
   todas las distros comparten la red**: sin eso, el agente llega a los puertos de otras distros por `localhost`.
3. **Dueño de los archivos:** con Docker sin root, el root del contenedor es el usuario dueño; `chown()` en `environment.ts` ahora usa `0:0`
   cuando el Docker es sin root (lo detecta con `docker info`). Ya está en el código.
4. **Llaves dentro del contenedor:** el `docker-compose-local.yml` de miseguridad-web (en `secretsDir`) monta `/home/agent/.ssh` en
   `/root/.ssh`. **Hoy las llaves son visibles dentro del contenedor `app`.** En la prueba se cambió a `/home/wb-prueba/.ssh`; en la fase 1 se
   reemplaza por la credencial de solo lectura (paso 9).
5. Los scripts `dockerd-rootless*.sh` se bajan del repo de moby con el tag `docker-v29.1.3` (no `v29.1.3`).

Quedan en la distro, para la fase 1: el usuario `wb-prueba` y sus cadenas `WB-PRUEBA` de `iptables`/`ip6tables`. Se borran cuando `agent`
tenga lo mismo.

## Fase 1: los dos usuarios en la distro

Mover el runner a su propio usuario y dejar a `agent` sin nada valioso. Todavía **sin cambiar qué puede hacer el agente**: las listas
cerradas siguen igual. Solo cambia dónde vive cada cosa.

**Pasos:**

1. Crear `wb-runner` (sin `sudo` general) con Node 24 (nvm propio o Node del sistema).
2. Mover de `agent` a `wb-runner`: el código (`~/workbench`), `runner.config.json` (permiso `600`), las llaves `bitbucket_garagelabs` y
   `github_personal` con su `~/.ssh/config`, los clones (`work/repos/`), los secretos (`/home/agent/secrets`) y la caché de dependencias.
   Hoy `agent` puede leer el token del runner; después ya no.
3. Grupo `wb` con `wb-runner` y `agent`: los clones, la caché y los plugins quedan legibles para `agent` (`g+rX`), nunca escribibles.
4. `sudo`: una regla para que `wb-runner` pueda correr comandos como `agent` (`wb-runner ALL=(agent) NOPASSWD: ALL`). Nunca al revés.
5. Un lanzador `/usr/local/bin/wb-as-agent`, que el runner usa siempre con `sudo -n -u agent`: fija `HOME`, `XDG_RUNTIME_DIR`, `DOCKER_HOST`
   (el socket del Docker sin root de `agent`), el `PATH` con su Node y `claude`, y la `umask`.
6. `agent`: fuera del grupo `docker`; Docker sin root con `linger`, como en la fase 0. Su sesión de Claude (`~/.claude`) se queda donde está.
7. Apagar el Docker con root de la distro (`systemctl disable --now docker docker.socket`) cuando ningún entorno dependa de él.
8. El firewall de la fase 0, para `agent`, persistente (un servicio de systemd que lo aplica al arrancar).
9. Credencial de solo lectura para Composer (paquetes privados de dsarhoya): una llave de acceso de solo lectura de Bitbucket, en un lugar
   que `agent` puede leer, y los `docker-compose-local.yml` de `secretsDir` montando esa llave en vez de `~/.ssh`.
10. El servicio `workbench-runner` pasa a `User=wb-runner`.

Esta fase necesita la fase 2 para funcionar de punta a punta: se hacen juntas, y se prueban juntas.

**Preparado (2026-12-10), sin cambiar nada de lo que usa el runner hoy:** pasos 1 (Node del sistema: `/opt/node-v24.22.1`), 3, 4, 5 y 6
(Docker sin root de `agent` andando, con el mismo arreglo de red de la fase 0; `agent` sigue en el grupo `docker` y su Docker por
defecto sigue siendo el de root hasta el cambio). El lanzador recibe las variables como argumentos (`wb-as-agent VAR=valor… comando`),
porque `sudo` borra el entorno. Quedan para el cambio, con la fase 2 lista: 2, 7, 8, 9 y 10, y sacar a `agent` del grupo `docker`.

**Cambio hecho (2026-12-10):** el runner corre como `wb-runner` (código en `/home/wb-runner/workbench`, clones en
`/home/wb-runner/work`) y el agente trabaja en `/home/agent/wb`, con su Docker sin root, detrás del firewall (`wb-firewall.service`). El
Docker con root está apagado. Lo que se decidió en el camino:

- **Paso 9, Composer:** no hay llave de Bitbucket para el agente. Los paquetes privados de dsarhoya salen solo de la caché de dependencias
  (`/home/agent/wb/deps`), que ya los tiene. Queda pendiente migrar esos paquetes para no depender de la caché.
- **Bitbucket por SSH** ahora se llama `ssh.bitbucket.org` (mismas llaves de servidor): el `~/.ssh/config` de `wb-runner` lo usa con
  `HostKeyAlias bitbucket.org`.
- **El código del runner** también tiene grupo `wb` (`g+rX`, `setgid`): el agente tiene que poder leer `dist/agent-main.js`.
  `runner.config.json` sigue en `600`.
- `npm run check` pasa entero: el agente no lee la configuración, ni las llaves, ni los secretos, ni el socket del Docker con root.

**Volver atrás:** `/root/wb-scripts/f1-atras.sh` en la distro deja todo como antes (`agent` con todo y `User=agent`), con el respaldo de
`/root/wb-cambio-respaldo`.

**Hecha cuando (junto con la fase 2):** una ejecución real funciona de punta a punta, y como `agent` no se puede leer ninguna llave, ni
`runner.config.json`, ni usar el Docker con root.

**Cómo volver atrás:** el servicio vuelve a `User=agent` con los archivos en su lugar original (conviene mover copiando, y borrar los
originales solo cuando la fase 2 funcione).

## Fase 2: el runner actúa como el agente

Cambios en `workbench-runner`. Con la configuración vacía, el runner se comporta como hoy (todo como el mismo usuario), para que las pruebas
y un runner en Windows sigan funcionando.

| Archivo | Cambio |
|---|---|
| `config.ts` | Campo nuevo `agentCommand` (ej.: `["sudo", "-n", "-u", "agent", "/usr/local/bin/wb-as-agent"]`); vacío = como hoy. Carpeta de trabajo del agente (`agentWorkDir`) aparte del `workDir` del runner |
| `claude.ts` | Lanzar `claude` a través de `agentCommand`. **Cancelar:** hoy `killTree` hace `process.kill(pid)`, que solo alcanza al hijo directo; con `sudo` de por medio `claude` quedaría vivo, y `wb-runner` no puede matar procesos de otro usuario. Lanzar en su propio grupo de procesos y cancelar con `sudo -u agent kill -KILL -<grupo>` |
| `workspace.ts` | Separar el clon del runner (con llaves, `fetch` y `push`) de la copia del agente (una por rama, `agentWorkDir/<rama>`), que se crea como `agent` con `git clone` desde el clon del runner. El `origin` de esa copia es el clon del runner: no tiene red ni llaves. `agent` necesita `safe.directory` para leer el clon de otro usuario |
| `jobs.ts` | Todo lo que hoy se hace con git en el worktree (`finishStagedDeletions`, `discardSubmoduleChanges`, `add`, `commit` con `commitIdentity`, `reset --hard` y `clean` de los trabajos de solo lectura) pasa a correr como `agent`. Al final, como `agent`, `git bundle create`; el runner lo trae a su clon y **rechaza** el resultado si no es un avance directo de la rama que tenía (el agente no puede reescribir la historia). `verifyBeforePublish` corre como `agent`: ejecuta código del proyecto |
| `environment.ts` | Todos los `docker …` y los pasos de `prepare` corren como `agent` (su Docker sin root). `chown()`: con Docker sin root, lo que crea el root de un contenedor ya es de `agent`; lo que crean otros usuarios del contenedor (`www-data`) queda a nombre de usuarios raros, y se devuelve con la misma imagen alpine, ahora en el Docker del agente. Los archivos de secretos los escribe el runner en la copia del agente pasándolos por la entrada de `sudo -u agent` |
| `dependency-cache.ts` | La caché es de `wb-runner` y legible por el grupo `wb`. `seed` copia como `agent`; `save` lee de la copia del agente justo después de la preparación (antes de que corra `claude`, como hoy). Nombre único para la carpeta temporal (hoy `data.tmp-${process.pid}`) |
| `codegraph.ts` | El índice se arma en el clon del runner (como hoy) y se copia a la copia del agente como `agent`; el servidor MCP de codegraph lo lanza `claude`, o sea `agent`: tiene que poder leerlo |
| `scratch.ts`, `submodules.ts` | Lo que tocan en el worktree, como `agent` |
| `main.ts` (`npm run check`) | Comprobar: `sudo -n -u agent true` funciona; `agent` no está en el grupo `docker`; el Docker del agente responde; como `agent` no se puede leer `runner.config.json` ni las llaves |
| Pruebas | Las actuales siguen con `agentCommand` vacío. Nuevas: el flujo del bundle (incluido el rechazo de una historia reescrita) y la cancelación |

**Hecha cuando:** lo de la fase 1, más: cancelar un trabajo desde la app no deja procesos de `agent` vivos, y un bundle con historia
reescrita se rechaza.

### Cómo quedó (2026-12-10): un ejecutor que vive como el agente

La tabla de arriba cambiaba archivo por archivo. Al hacerlo apareció un problema: el entorno guarda en memoria qué proyectos tiene
levantados y con qué puertos, para reutilizarlos entre trabajos. Por eso se hizo distinto, y con mucho menos cambio:

- **El ejecutor (`agent-main.ts`)** es un proceso que el runner lanza una vez con `agent.command` y que vive mientras viva el runner.
  Corre como `agent` el mismo código de siempre (`runJob`: carpetas de trabajo, entorno con su Docker sin root, Claude, commits,
  caché, codegraph). Hablan por su entrada y su salida, una línea de JSON por mensaje (`agent-protocol.ts`).
- **El runner (`agent-executor.ts`, `sources.ts`)** solo:
  - trae las ramas a sus clones (sin archivos, con sus llaves);
  - le pasa al ejecutor los secretos del proyecto del trabajo, nunca la carpeta entera;
  - recibe los commits en un bundle, que lee como `agent`;
  - los acepta solo si siguen la historia que ya tenía;
  - sube la rama.
  El token no viaja al ejecutor.
- **Los clones del agente salen de los del runner** (`Workspaces` con `source`): `origin/*` es lo que el runner trajo del remoto y
  `runner/*` lo que ya aceptó. Sin red ni llaves.
- **Configuración:** `"agent": { "command": [...], "workDir": "..." }` en `runner.config.json`. Sin ella, todo como antes.
  `npm run check` comprueba que el agente no lea la configuración ni las llaves, que no esté en el grupo `docker` y que tenga su
  Docker sin root.
- **Cancelar:** el runner le pide al ejecutor que deje el trabajo. Si no lo suelta en 30 s, mata su grupo de procesos como `agent`. Para
  eso `sudo` va con `!use_pty`.
- **La caché de dependencias es del agente,** no del runner como decía la tabla: solo la usa código que corre como `agent`.

**Probado en la distro con los dos usuarios de verdad** (Claude de mentira, remoto local):
- develop: `agent` levantó miseguridad-web con su Docker sin root (7 contenedores, 130 s la primera vez, sin imágenes ni caché), con
  los archivos a su nombre, y el runner aceptó sus commits.
- review: reutilizó el entorno.
- publish: el runner subió la rama.
- cleanup: 0 contenedores, y el ejecutor terminó limpio.
- Pruebas del runner: 169, incluido el rechazo de una historia reescrita y la cancelación.

**Permisos que hacen falta:** la carpeta de trabajo del runner con grupo `wb` y `setgid` (`chmod 2750`), y el runner con `umask 027`. Así
`agent` lee los clones, pero no la configuración (`600`) ni los secretos (`700`).

## Fase 3: terminal libre

Recién aquí el agente recibe la terminal. Todo lo anterior es lo que la hace segura.

1. **Servidor** (`workbench-server/src/ai-agents/domain/modules.ts`): `task-developer` pasa a `Read`, `Grep`, `Glob`, `Edit`, `Write` y
   `Bash`; `task-reviewer` a `Read`, `Grep`, `Glob` y `Bash`. Una migración actualiza los `allowedTools` de los agentes que ya existen de esos
   módulos. `task-tickets`, `task-chat` y los demás no cambian.
2. **Runner** (`config.ts`): lo mismo en los `allowedTools` por defecto de `develop`, `review` y `final`, y en el `runner.config.json` de la
   distro (que manda sobre el servidor).
3. **Quitar lo que reemplazaba a la terminal:** `environmentTools()` y `wb-curl` (`curl.ts`). El firewall cumple lo que hacía `wb-curl`.
4. **Prompts:** en `workbench-server/src/executions/domain/prompts.ts` y en el aviso del entorno (`environment.ts`), quitar las instrucciones
   de `wb-curl` y de comandos permitidos; decir que tiene terminal en su carpeta y su propio Docker, que no hay red interna y que el runner
   hace la subida.
5. El revisor y la revisión final siguen sin poder dejar cambios: el runner los descarta, como hoy.

**Hecha cuando:** en una ejecución real, el desarrollador corre un comando que nunca estuvo en ninguna lista (por ejemplo `npx` o un comando
dentro del contenedor que no sea `exec`) sin tocar configuración, y el revisor prueba una ruta con `curl` directo.

**Desplegada el 2026-12-10.** Probada en la distro con Claude de verdad y un repositorio de mentira: el desarrollador corrió `npx`,
`docker ps` y `curl` sin estar en ninguna lista, no pudo leer las llaves del runner, el runner recibió su commit y descartó el que hizo
el revisor. Como dice arriba, con estas diferencias:

- La terminal libre es el valor por defecto **solo si el agente es otro usuario** (`agent.command`). Un runner sin esa separación sigue
  con la lista cerrada, aunque el servidor pida `Bash`.
- `environmentTools()` no se borró: la planificación y el chat siguen sin terminal libre y la necesitan para `docker compose`. Solo se
  borró `wb-curl`.
- Si el revisor hace un commit o cambia de rama, el runner lo deshace.
- El servidor (con su migración) y el runner se despliegan juntos: un runner viejo con el servidor nuevo dejaría al desarrollador sin
  ningún comando.

## Fase 4: recetas ejecutables

El script de cada proyecto pasa de `runner.config.json` a la app, junto a su receta.

1. **Servidor** (módulo `projects`, donde viven las recetas): la receta suma un script de preparación y sus datos (archivos de compose,
   puertos, base de datos, archivos locales a copiar de `secretsDir`, direcciones a esperar), lo mismo que hoy tiene cada entrada de
   `environments`. Se manda en el trabajo.
2. **App:** un editor para eso en la pantalla de la receta del proyecto.
3. **Runner:** si el trabajo trae la receta ejecutable, la usa; si no, sigue con `environments` de `runner.config.json`. Se migran los cinco
   proyectos configurados (miseguridad-web, miobra-web, melon-web, miplanta-web, melon-volumenes-web) de a uno.
4. **Agente de puesta en marcha:** un trabajo nuevo que recibe el repo, la receta en prosa y el script actual (si hay), levanta el proyecto
   probando, y devuelve el script que le funcionó y un informe. La app muestra el cambio y el usuario lo aprueba antes de guardarlo.
5. **Entorno bajo demanda:** el agente pide el entorno con un comando (`wb-entorno`) que avisa al runner; el runner asigna puertos, entrega
   los secretos y corre el script, una vez por ejecución. Si ningún ticket lo pide, no se levanta. (Detalle por diseñar.)

**Pasos 1 a 3 desplegados el 2026-12-10:**

- Cada proyecto tiene un campo «Entorno de pruebas»: el JSON de su entrada de `environments`, tal cual (un editor de texto, no un
  formulario por campo).
- El servidor lo agrega al trabajo cuando el runner lo pide (no se guarda con el trabajo: un reintento usa el actual).
- El runner lo usa en lugar del de su archivo, con las mismas comprobaciones, más una: `files` no puede salirse de la carpeta de secretos
  del proyecto.
- Los `services` (las bases de datos) y los secretos siguen en el runner.
- Las entradas de ocho proyectos ya están copiadas en la app. `sercom-global-web` no tiene proyecto en la app y sigue usando el archivo.

**Probado el 2026-12-10:** `miseguridad-web` se levantó en 67 s solo con la configuración de la app (sin su entrada del archivo), la
página respondió 200 y el agente leyó los grupos de logs de AWS sin que la tarea le explicara cómo (cierra también la fase 5).

**Sin login, a propósito:** la app no tiene login (solo Tailscale) y con recetas ejecutables quien llegue a ella podría hacer correr comandos
como `agent` en el PC. Se acepta porque la app es privada y solo la usa su dueño (decidido el 2026-12-10). Si eso cambia, poner login antes
de esta fase.

**Hecha cuando:** miseguridad-web se levanta en una ejecución real desde su receta en la app, sin entrada en `runner.config.json`, y un
proyecto nuevo queda configurado con el agente de puesta en marcha sin escribir el script a mano.

## Fase 5: AWS CloudWatch de solo lectura

Se descartó la idea anterior (herramientas configurables en la app, con instalación y credenciales): para una sola herramienta no se
justifica. Quedó así (2026-12-10):

- AWS CLI instalada en el usuario `agent` (`~/.local`), una sola, con los perfiles `melon`, `sercom` y `gl` en `/home/agent/.aws`.
- En cada cuenta, un usuario IAM `ai-agent` con solo `CloudWatchReadOnlyAccess`: el solo lectura lo garantiza AWS. Probado: lee los
  logs; crear un log group y listar S3 se rechazan.
- El runner le avisa en el prompt, a quien tiene terminal libre, qué perfiles hay (`aws.ts`). Sumar o quitar una cuenta es editar
  `~/.aws` del agente.
- Es una casilla de cada agente en la app (`Bash(aws:*)`): la tienen marcada quien crea los tickets, los desarrolladores y los
  revisores. Sin ella el agente corre sin los perfiles (`AWS_CONFIG_FILE=/dev/null`). No es una barrera contra un agente con terminal que
  vaya a leer `~/.aws` a propósito.
- **El chat de una tarea (Gloria)** corre en el servidor, que no tiene llaves: su `aws` (`docker/aws-runner.js`) le pide la consulta al
  runner, que la corre en el PC aunque esté ejecutando otra cosa. El runner solo acepta lecturas de `logs` y `cloudwatch`
  (`commands.ts`). Sin runner conectado, ella lo dice.
- Quitar el acceso del todo: borrar el usuario `ai-agent` en la cuenta.

**Hecha cuando:** en una ejecución real el agente lee logs con `aws logs` sin que la tarea le explique cómo.

## Fase 6: detener una ejecución de verdad

No depende de las fases anteriores: se puede adelantar.

**Hoy:** «Cancelar» solo está en la página de la ejecución (`execution-page.html`, mientras está en borrador o corriendo), con un modal de
confirmación. Desde el organizador no se ve: hay que entrar primero con «Ver la ejecución en curso». Al cancelar, el servidor descarta los
trabajos pendientes y el runner detiene el que corre en su siguiente latido (máximo 15 s), pero **no baja los contenedores** del proyecto
(solo se borran al publicar, al terminar la revisión final o tras 2 h sin uso: `jobs.ts` y `environment.ts`) **ni borra la carpeta de
trabajo** (queda hasta la limpieza de los 7 días).

**Pasos:**

1. **App, organizador:** un botón «Detener» junto al de «Ver la ejecución en curso» (`run-plan-button.ts`), mientras haya una ejecución
   activa. Abre el mismo modal de confirmación que ya usa la página de la ejecución (`confirm.ask` con `tone: 'danger'`).
2. **Texto del modal** (en los dos lugares): «Se detiene lo que esté en curso, se bajan los contenedores del proyecto y se borra la carpeta de
   trabajo. Los tickets ya terminados quedan guardados en la rama; lo que esté a medio hacer se pierde.»
3. **Servidor** (`executions.service.ts`, `cancel`): además de cancelar los trabajos abiertos, encola un trabajo de limpieza para esa
   ejecución. Hace falta un trabajo y no solo el latido: si al cancelar no había nada corriendo (la ejecución esperaba al usuario), el runner
   no se enteraría.
4. **Runner** (`jobs.ts`): el trabajo de limpieza baja el entorno (`tearDown`: contenedores, redes, volúmenes, imágenes y base de la
   ejecución) y quita las carpetas de trabajo de sus repos (`release`), sin borrar la rama del clon. Con los dos usuarios, lo que es del agente
   se borra como `agent`.

**Hecha cuando:** se detiene desde el organizador una ejecución que tiene el proyecto levantado, el modal lo confirma, y al minuto no queda
ningún contenedor ni carpeta de trabajo de esa ejecución; los tickets terminados siguen en la rama.

**Hecho y desplegado (2026-12-10):**
- **App:** botón con ícono de cuadrado junto a «Ver la ejecución en curso» (`run-plan-button.ts`, con `IssueExecutionsStore.cancel()`).
  El botón de la página de la ejecución pasa de «Cancelar» a «Detener». Los dos usan el mismo modal (`components/stop-confirm.ts`).
- **Servidor:** tipo de trabajo nuevo `cleanup` (`job.props.ts`, con `isSideJob()` para `chat` y `cleanup`: no se muestran, no mueven
  la ejecución, no se reintentan). `cancel()` lo encola con el repo principal y los demás de la tarea.
- **Runner:** `cleanup` no prepara nada. Busca las carpetas de trabajo que existan (`Workspaces.dirOf`), baja el entorno con
  `Environments.discard()` (no depende de lo que el runner recuerde: sirve tras reiniciarlo, porque reconoce los contenedores por la
  etiqueta de la ejecución), devuelve los archivos y quita las carpetas. La rama queda en el clon.
- **Hay que desplegar el runner antes que el servidor (o a la vez):** un runner viejo que reciba un `cleanup` lo fallaría. No pasa nada
  grave (el trabajo falla y no mueve la ejecución), pero queda el entorno arriba.
- Probado en la distro con el código desplegado: con miseguridad-web levantado (7 contenedores) y un runner «recién reiniciado», la limpieza dejó 0 contenedores, quitó la carpeta y la rama siguió en el clon (4,7 s). Falta usar el botón con una ejecución real.

## Fase 7: menos tokens por turno, sin tocar la calidad

No depende de las fases anteriores: se puede adelantar.

**Por qué:** el costo de un trabajo crece con la cantidad de turnos por lo que se reenvía en cada uno. Hoy, en cada turno de cada agente
viajan la definición de **todas** las herramientas que trae Claude Code (aunque el agente solo pueda usar las de su lista) y el prompt de
sistema de Claude Code (~31.000 tokens, según `claude.ts`). Medido en la app (2026-10-26 a 2026-12-10): las ejecuciones gastaron US$84, el
56% en desarrollo, y los tokens por trabajo de desarrollo subieron de 0,38 M (octubre) a 2,89 M (diciembre) en el desarrollador de tickets
complejos.

**Pasos** (en `workbench-runner/src/claude.ts`, `claudeArgs`):

1. **`--tools` con solo las herramientas que el agente puede usar.** Se sacan de su lista: `Bash(git diff:*)` → `Bash`, `Read` → `Read`.
   Hoy `--allowedTools` solo dice cuáles están permitidas; con `--tools` las demás ni siquiera se le mandan. No cambia lo que el agente puede
   hacer: las otras igual las tenía prohibidas.
2. **`--exclude-dynamic-system-prompt-sections`:** saca del prompt de sistema lo que cambia de una máquina o carpeta a otra (carpeta, git
   status, rutas) y lo pasa al primer mensaje, para que trabajos seguidos reutilicen el caché del prompt. Solo aplica con el prompt de
   sistema por defecto (el runner lo usa en todos los trabajos salvo la medición de uso).
3. **`--disable-slash-commands`:** no carga las skills ni los comandos que traiga la máquina (había 54 en la distro). Ningún agente del
   runner los usa.
4. **Medir:** comparar los tokens y el costo por trabajo de desarrollo y de revisión de las dos semanas siguientes con los de antes (desde la
   API de la app, `GET /api/executions/:id`).

**Hecha cuando:** los trabajos corren con las tres opciones, las pruebas del runner pasan, y la medición muestra cuánto bajó el costo por
trabajo.

**Hecho y desplegado (2026-12-10):** las tres opciones están en `claudeArgs` (`builtinTools()` saca los nombres de la lista del agente;
las `mcp__…` siguen yendo solo en `--allowedTools`). Probado a mano en la distro con la lista del desarrollador: de 26 herramientas a 6, de
54 skills a 0, y el contexto de cada pedido de 18.200 a 7.800 tokens (−57%). De paso, los revisores dejan de ver `ReportFindings`, que no
está en su lista y cuyos resultados nadie lee (los hallazgos van en el texto, como pide el prompt).

## Riesgos

- **Docker sin root** puede romper algo de estos proyectos (permisos de archivos montados, red, rendimiento de la red sin root). La fase 0
  existe para saberlo antes.
- **La regla de no correr nada como `wb-runner` en carpetas del agente** es lo que sostiene la seguridad: cualquier cambio futuro al runner
  tiene que respetarla. Conviene una prueba que lo verifique.
- **Lo que un agente deja en su usuario** (imágenes, archivos en `~`) lo hereda la siguiente ejecución: fijar las imágenes por *digest* o
  limpiarlas cada cierto tiempo.
- **La credencial de solo lectura de Composer y las de las capacidades** las puede leer el agente: tienen que ser de solo lectura o de prueba.
- **WSL:** Docker sin root necesita la sesión de usuario de systemd (`linger`); comprobar que arranca solo al encender la distro.

## Abierto

- ¿Qué credencial de solo lectura para los paquetes privados de dsarhoya?
- ¿Node para `wb-runner`: nvm propio o Node del sistema?
- ¿Cómo pide el agente el entorno a mitad de un trabajo (`wb-entorno`): archivo, socket o una herramienta MCP del runner?
