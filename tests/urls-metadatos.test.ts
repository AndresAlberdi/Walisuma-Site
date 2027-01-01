import { describe, expect, it } from "vitest";
import { metadata as noEncontrado } from "@/app/not-found";
import { metadata as portada } from "@/app/page";

describe("metadatos para buscadores", () => {
  it("la portada declara su URL canónica", () => {
    expect(portada.alternates?.canonical).toBe("/");
  });

  it("la 404 general tiene título propio", () => {
    expect(noEncontrado.title).toBe("Página no encontrada");
  });
});
