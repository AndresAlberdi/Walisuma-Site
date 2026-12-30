import "server-only";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";

/**
 * Verificación de un token OIDC de Google (el que envía Cloud Scheduler). La audiencia sola no basta:
 * cualquier cuenta de servicio de Google puede pedir un token con ella; se exige además la cuenta.
 */
const EMISORES = ["https://accounts.google.com", "accounts.google.com"];
const claves = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"), { timeoutDuration: 5000 });

/** Fallas al leer las claves de Google: no dicen nada del token. */
const FALLAS_DE_CLAVES = new Set(["ERR_JOSE_GENERIC", "ERR_JWKS_TIMEOUT", "ERR_JWKS_INVALID"]);

/** ¿Es un token vigente de Google, para `audiencia` y de `cuenta`? Lanza si no se pudo comprobar. */
export async function tokenDeGoogleValido(token: string, esperado: { audiencia: string; cuenta: string }): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(token, claves, {
      algorithms: ["RS256"],
      issuer: EMISORES,
      audience: esperado.audiencia,
      requiredClaims: ["exp"],
      clockTolerance: 30,
    });
    return payload.email === esperado.cuenta && payload.email_verified === true;
  } catch (e) {
    if (e instanceof errors.JOSEError && !FALLAS_DE_CLAVES.has(e.code)) return false;
    throw e;
  }
}
