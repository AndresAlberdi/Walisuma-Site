import type { MotivoRevision } from "./commerce/types";
import { REF_VALIDA } from "./pedido-token";

/**
 * Señales para las alertas de Cloud Monitoring, que filtran por `severity` y `alerta` y muestran en
 * el correo `ref`, `proveedor`, `tx` y `motivo`. Es un contrato: cambiar un nombre apaga la alerta
 * (`tests/alertas.test.ts` lo fija). Nunca llevan montos, datos del cliente ni el texto de un error.
 */
const SENALES = {
  /** Hay dinero real sin aplicar a una orden. */
  pago_revisar: "Pago sin aplicar: requiere revisión",
  /** Un aviso de pago auténtico terminó en error. Solo importa si se repite: el proveedor reintenta. */
  aviso_pago_fallido: "Un aviso de pago auténtico no se pudo procesar",
  /** La orden tiene un cobro que el sitio no puede consultar. No prueba que haya dinero. */
  cobro_por_verificar: "La orden tiene un cobro que el sitio no pudo comprobar",
  /** El sitio deja de vender hasta que baje la cuenta. No hay dinero en juego. */
  tope_pedidos: "Tope de pedidos sin pagar alcanzado: se rechazan pedidos nuevos",
} as const;

interface Motivos {
  pago_revisar: MotivoRevision | "orden_inexistente" | "sin_registrar" | "prueba_semanal";
  aviso_pago_fallido: "error_al_procesar" | "aviso_no_reconocido";
  cobro_por_verificar: "proveedor_no_configurado" | "anulacion_sin_comprobar" | "vencido_sin_verificar";
  tope_pedidos: "pendientes_por_hora";
}

const ID_VALIDO = /^[A-Za-z0-9._:-]{1,200}$/;
const siCumple = (forma: RegExp, valor?: string) => (valor && forma.test(valor) ? valor : undefined);

export function registrarAlerta<A extends keyof Motivos>(alerta: A, d: { ref?: string; proveedor?: string; tx?: string; motivo: Motivos[A] }) {
  console.warn(
    JSON.stringify({
      severity: "ERROR",
      message: d.motivo === "prueba_semanal" ? "Prueba semanal de la alerta: no hay ningún pago que revisar" : SENALES[alerta],
      alerta,
      // La referencia y la transacción pueden venir de fuera: se omiten si no tienen la forma esperada.
      ref: siCumple(REF_VALIDA, d.ref),
      proveedor: siCumple(ID_VALIDO, d.proveedor),
      tx: siCumple(ID_VALIDO, d.tx),
      motivo: d.motivo,
    }),
  );
}

/**
 * Guarda en la orden un pago sin aplicar y avisa la primera vez. `guardar` responde si es nuevo. Si no
 * se pudo guardar, avisa y relanza el error: quien llama debe fallar para que se reintente.
 */
export async function guardarYAvisar(d: { ref: string; proveedor: string; tx: string; motivo: MotivoRevision }, guardar: () => Promise<boolean>) {
  let nuevo: boolean;
  try {
    nuevo = await guardar();
  } catch (e) {
    registrarAlerta("pago_revisar", { ...d, motivo: "sin_registrar" });
    throw e;
  }
  if (nuevo) registrarAlerta("pago_revisar", d);
}
