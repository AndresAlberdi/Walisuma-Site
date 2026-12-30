import "server-only";

/** Deja de esperar pasado `ms`. No detiene lo que la promesa ya empezó. */
export async function conLimite<T>(promesa: Promise<T>, ms: number): Promise<T> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rechazar) => {
    reloj = setTimeout(() => rechazar(new Error("tiempo de espera agotado")), ms);
  });
  try {
    return await Promise.race([promesa, limite]);
  } finally {
    clearTimeout(reloj);
  }
}
