#!/usr/bin/env node
// El `aws` de los agentes del servidor: aquí no hay llaves, la consulta la hace el runner en el PC del usuario.
const url = `http://127.0.0.1:${process.env.PORT || 3000}/local/aws`;

fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ args: process.argv.slice(2) }),
})
  .then(async (response) => {
    if (!response.ok) throw new Error(`el servidor respondió ${response.status}`);
    const { code, output } = await response.json();
    process.stdout.write(output, () => process.exit(code));
  })
  .catch((error) => {
    console.error(`No se pudo consultar AWS: ${error.message}`);
    process.exit(1);
  });
