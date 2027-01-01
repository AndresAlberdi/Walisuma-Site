import { describe, expect, it } from "vitest";
import { desfaseReloj, tiempoRestante } from "@/lib/reloj";

const MINUTO = 60_000;
const servidor = Date.parse("2027-01-01T12:00:00Z");
const cabecera = new Date(servidor).toUTCString();
/** El cobro vence 10 minutos después de la hora del servidor. */
const vence = new Date(servidor + 10 * MINUTO).toISOString();

describe("cuenta regresiva con la hora del servidor", () => {
  it.each([
    ["adelantado una hora", 60 * MINUTO],
    ["atrasado una hora", -60 * MINUTO],
    ["adelantado un día", 24 * 60 * MINUTO],
    ["en hora", 0],
  ])("con el reloj %s quedan los mismos 10 minutos", (_caso, error) => {
    const dispositivo = servidor + error;
    const desfase = desfaseReloj(cabecera, dispositivo)!;
    expect(tiempoRestante(vence, dispositivo, desfase)).toBe(10 * MINUTO);
    // Y avanza con el reloj del dispositivo hasta llegar a cero en el momento correcto.
    expect(tiempoRestante(vence, dispositivo + 4 * MINUTO, desfase)).toBe(6 * MINUTO);
    expect(tiempoRestante(vence, dispositivo + 11 * MINUTO, desfase)).toBe(0);
  });

  it.each([null, "", "mañana", "1", "2027-01-01T12:00:00Z", "Xxx, 99 Xxx 2027 99:99:99 GMT"])(
    "ignora la cabecera ausente o inválida (%s)",
    (valor) => {
      expect(desfaseReloj(valor, servidor)).toBeNull();
    },
  );

  it("sin desfase conocido usa el reloj del dispositivo, como hasta ahora", () => {
    expect(tiempoRestante(vence, servidor + 60 * MINUTO, 0)).toBe(0);
    expect(tiempoRestante(vence, servidor - 5 * MINUTO, 0)).toBe(15 * MINUTO);
  });
});
