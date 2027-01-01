import { describe, expect, it } from "vitest";
import { metadata as portada } from "@/app/page";

describe("metadatos para buscadores", () => {
  it("la portada declara su URL canónica", () => {
    expect(portada.alternates?.canonical).toBe("/");
  });

});
