Vigente desde el 1 de enero de 2027.

Esta política explica qué datos usa Stack, para qué los usa y qué puedes pedir. Abarca el sitio público, el inicio de sesión, el panel de la cuenta, Cloud Example y Vault Example en `stack.visomi.dev`.

## Lo más importante

- Usamos tu correo y tus métodos de acceso para que puedas entrar a tu cuenta y protegerla.
- Si entras con Google, recibimos tu correo y el identificador de tu cuenta de Google. No pedimos acceso a tu Gmail, tus contactos ni tus archivos.
- El servidor puede leer las notas de Cloud Example. Las de Vault Example se cifran en tu navegador y el servidor no tiene las claves para leerlas.
- No vendemos tus datos ni los usamos para publicidad.
- Para ver, corregir o borrar tus datos, escribe a [hi@visomi.dev](mailto:hi@visomi.dev).

## Quién es responsable de tus datos

Stack está a cargo de una persona física en Ciudad de México, México. Para cualquier duda o solicitud sobre privacidad, escribe a [hi@visomi.dev](mailto:hi@visomi.dev).

## Datos de tu cuenta

- **Cuenta.** Guardamos un identificador, tu correo, la fecha en que lo verificaste, la fecha de creación de la cuenta, su rol y su estado de seguridad.
- **Contraseña.** Si eliges una, guardamos un resumen criptográfico para comprobarla. No guardamos la contraseña.
- **Llaves de acceso.** Guardamos la clave pública, un identificador, el nombre de la llave, para qué se usa, los datos técnicos del autenticador, un contador de uso y las fechas de registro, uso y retiro. La clave privada se queda en tu dispositivo o con tu proveedor de llaves. No recibimos tu huella ni tu rostro.
- **Sesiones.** Guardamos un identificador de sesión, la cuenta, la forma en que entraste y las fechas. También guardamos el tipo de app que usaste (web, Android, iOS, macOS, Windows o Linux). Si la app no indica un tipo reconocido, guardamos web. Una sesión dura como máximo 30 días.
- **Códigos y solicitudes de acceso.** Los códigos que enviamos por correo duran hasta 10 minutos. Guardamos un resumen criptográfico del código, para qué sirve, los intentos, las fechas y el correo relacionado.
- **Acceso desde una app nativa.** Cuando autorizas el acceso, guardamos el identificador de la sesión original y una copia de tus datos de inicio de sesión. También guardamos un resumen criptográfico hecho con el código de un solo uso, el identificador de la app, su dirección de regreso y un dato de verificación que envía la app. El código vence a los 60 segundos. Borramos el registro cuando se canjea el código o, si vence sin usarse, cuando se autoriza otro acceso desde una app nativa. Si Stack te lleva a Google para iniciar sesión, también guardamos el enlace para volver a la página de confirmación junto con la solicitud de acceso. Ese enlace incluye el identificador de la app, su dirección de regreso y dos datos de verificación que envía la app.
- **Prevención de abusos.** Limitamos los intentos repetidos con contadores temporales. Algunos se calculan a partir de tu dirección IP o de datos de tu cuenta.

Usamos estos datos para crear tu cuenta, comprobar tu identidad, mantener tu sesión, ayudarte a recuperar el acceso y evitar abusos.

## Inicio de sesión con Google

Esta opción solo aparece cuando está disponible. Al elegirla, vas a una página de Google y luego vuelves a Stack. No cargamos código de Google en nuestras páginas.

- **Qué recibimos.** Pedimos a Google solo los permisos `openid` y `email`. Recibimos el identificador de tu cuenta de Google, tu correo, si está verificado y, si tu cuenta es de una organización, su dominio. No pedimos tu nombre, tu foto ni acceso a otros servicios de Google.
- **Para qué lo usamos.** Para crear tu cuenta de Stack, vincularla con Google, permitirte entrar y confirmar que eres tú antes de un cambio importante. En algunos casos te enviamos además un código a ese correo.
- **Qué guardamos.** Guardamos el identificador de tu cuenta de Google y tu correo. No guardamos los tokens que envía Google.
- **Con quién se comparte.** No vendemos estos datos, no los usamos para publicidad ni para entrenar modelos de inteligencia artificial. Solo pasan por los proveedores que alojan Stack y envían sus correos.
- **Cómo se protegen.** Los datos viajan por HTTPS. El servidor comprueba la respuesta de Google y usa los tokens solo para ese paso.
- **Cuánto se guardan.** Los conservamos con tu cuenta. Si desconectas Google, la vinculación deja de funcionar, pero queda un registro marcado como retirado hasta que se borre. Los registros de cada intento de acceso, que incluyen tu identificador y tu correo, no se borran de forma automática, aunque no termines de crear la cuenta.
- **Cómo pedir que se borren.** Escribe a [hi@visomi.dev](mailto:hi@visomi.dev). También puedes quitar el acceso de Stack desde [tu cuenta de Google](https://myaccount.google.com/connections). Eso no borra lo que ya guardamos en Stack.

## Cloud Example

El servidor puede leer el título y el texto de estas notas. Los usa para guardarlas, mostrarlas y buscarlas por título. También guarda permisos, fechas y versiones.

Tú decides si compartes un espacio. Quien es dueño del espacio puede ver los correos de las cuentas con acceso y quitarles el permiso. Un enlace para compartir dura siete días. Cuando vence, quienes ya entraron conservan el acceso hasta que se les quite.

Si eliminas una nota, borramos su título y su texto, y queda un registro mínimo sin contenido. Las notas dejan de estar disponibles a los 90 días de crearse. Su contenido se borra cuando se crea otra nota en ese espacio, así que puede quedar almacenado más tiempo.

## Vault Example

Tu navegador cifra las notas antes de enviarlas. El servidor guarda copias cifradas y no tiene las claves para leerlas. Las 12 palabras de recuperación se crean y se usan en tu dispositivo. Si pierdes todas tus claves y formas de recuperación, no podemos abrir la bóveda por ti.

El servidor sí puede ver los datos necesarios para sincronizar: identificadores de la cuenta, la bóveda y los dispositivos, claves públicas, permisos, tamaños, versiones y fechas.

Puedes eliminar la bóveda completa desde la app. Al hacerlo, se borran las copias cifradas de la nube y sus registros en la base de datos en uso. Pueden quedar copias cifradas en tus dispositivos. Si eliminas solo un elemento, sus datos cifrados se conservan al menos 30 días. Hoy no hay una limpieza automática después de ese plazo. Mientras exista la bóveda, también queda un registro mínimo sin el contenido.

Las notificaciones del navegador son opcionales y vienen desactivadas. Puedes activarlas en **Notificaciones**.

- **Qué guardamos.** Guardamos un identificador de la suscripción, la fecha en que se creó, la dirección de entrega y el idioma. También guardamos una clave pública y un secreto para cifrar los mensajes. Vinculamos la suscripción a tu cuenta y a tu sesión. Si el navegador envía un identificador de dispositivo de Vault, también la vinculamos a ese dispositivo.
- **Qué enviamos.** El mensaje va cifrado para tu navegador. Solo contiene un número de versión y el tipo de aviso. Tu navegador muestra un mensaje predefinido. Puedes enviarte un aviso de prueba.
- **Cuándo lo borramos.** Borramos el registro del servidor cuando desactivas las notificaciones en Stack, reemplazas la suscripción o cierras sesión. También lo borramos cuando se revoca o se elimina la sesión o el dispositivo de Vault vinculado, cuando el servicio de notificaciones avisa que la suscripción ya no existe o cuando se elimina tu cuenta. Si tu sesión vence, deja de recibir avisos. El registro del servidor no se borra de forma automática si tu sesión vence o si bloqueas las notificaciones en tu navegador.

## Cookies y datos en tu navegador

- **Cookie de sesión.** Al usar tu cuenta, Stack usa una cookie propia y necesaria para mantenerla abierta. Dura hasta 30 días y los scripts de la página no pueden leerla. No usamos cookies publicitarias.
- **Preferencias.** Tu navegador guarda el tema y tu decisión sobre compartir datos de uso hasta que los cambies o los borres.
- **Datos temporales.** Una pestaña puede guardar una invitación o un paso pendiente mientras terminas de entrar o de configurar la bóveda.
- **Vault.** Tu navegador guarda notas cifradas, claves protegidas y datos de vinculación y sincronización. No tienen fecha de vencimiento.
- **Notificaciones.** Tu navegador guarda el permiso de notificaciones, la suscripción y el código que se ejecuta en segundo plano para mostrar los avisos. Cuando desactivas las notificaciones en Stack, le pedimos a tu navegador que quite su suscripción. La suscripción puede quedarse en tu navegador aunque se borre el registro del servidor, por ejemplo, al cerrar sesión.

Si borras los datos del sitio, puedes perder claves de la bóveda que solo existan en ese navegador.

## Visitas, uso y errores

Compartir datos de uso es opcional y viene desactivado. Si eliges **Compartir**, recibimos conteos de visitas por tipo de página e idioma, eventos predefinidos de uso, mediciones de rendimiento y categorías de error. No incluyen direcciones completas, identificadores de personas, contenido de notas ni mensajes originales de error. No recogemos estos datos en las páginas de Vault.

Puedes cambiar tu decisión en la [configuración de privacidad](/es/privacy/). También respetamos las señales Global Privacy Control y Do Not Track. Si un error ocurre con el envío desactivado, puedes revisar un reporte breve y decidir si lo envías.

El servidor registra por separado diagnósticos técnicos, como el tipo de operación, su duración y su resultado. Esos registros no incluyen tu correo, tu dirección IP ni el contenido de tus notas. Las trazas de esas operaciones están configuradas para vencer a las 48 horas. Los registros del servidor también llegan a nuestro proveedor de alojamiento, que los conserva según sus propias reglas. Los conteos de visitas de hace 90 días o más se borran cuando llega una visita nueva, así que pueden quedarse más tiempo.

## Con quién compartimos datos

Usamos estos proveedores para que Stack funcione:

- **Railway:** aloja la aplicación, la base de datos y los archivos cifrados. Los servidores están en Virginia, Estados Unidos.
- **Cloudflare:** recibe las conexiones al sitio y las lleva a nuestro servidor.
- **Mailgun:** envía los correos de verificación, acceso, seguridad e invitación. Recibe tu correo y el contenido del mensaje.
- **Google:** se encarga del inicio de sesión con Google si eliges esa opción.
- **Servicios de notificaciones del navegador:** el servicio que usa tu navegador, como Google, Mozilla, Apple o Microsoft, entrega el mensaje cifrado. Recibe la dirección de entrega y el tipo de aviso.

Esto significa que tus datos se procesan fuera de México. Railway y Cloudflare también reciben datos técnicos de tu conexión, como tu dirección IP, para entregar el sitio. Los proveedores pueden conservar registros técnicos y respaldos según sus propias reglas.

Cuando compartes un espacio de Cloud Example, las personas con acceso también ven su contenido.

## Cuánto tiempo guardamos los datos

Conservamos los datos de tu cuenta mientras exista. Hoy no hay una función para eliminarla desde la app, así que debes pedirlo por correo. Las sesiones, los códigos y los contadores vencidos dejan de funcionar, pero algunos registros no se borran de forma automática.

El borrado en Stack no quita de inmediato las copias que pueda haber en los respaldos de un proveedor, en tus dispositivos o en manos de personas con quienes compartiste contenido.

## Tus derechos

Puedes pedir acceso a tus datos, que los corrijamos, que los borremos, que dejemos de usarlos para ciertos fines o retirar tu consentimiento. En México, los cuatro primeros se conocen como derechos ARCO.

Escribe a [hi@visomi.dev](mailto:hi@visomi.dev) desde el correo de tu cuenta y dinos qué necesitas. Podemos pedirte que confirmes que la cuenta es tuya. No envíes contraseñas, códigos ni palabras de recuperación.

Desde la app también puedes cambiar tus métodos de acceso, cerrar sesiones y eliminar una bóveda.

## Seguridad

Usamos HTTPS, cookies de sesión protegidas, resúmenes criptográficos para las contraseñas y cifrado en el navegador para Vault Example. Ningún sistema es completamente seguro. Un dispositivo o una extensión comprometidos pueden exponer lo que ves en pantalla, incluso en una bóveda abierta.

## Cambios a esta política

Si cambia la forma en que usamos los datos, actualizaremos esta página y su fecha de vigencia.
