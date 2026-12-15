import { describe, it, expect, vi } from "vitest";

// Alleen de pure rekenstukken testen; opslag en database blijven erbuiten.
vi.mock("@/lib/creaties/wachtrij", () => ({ uploadNaarOpslag: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
import { wegVanRand, vrijePlek, plek } from "./logo";

describe("plak_logo", () => {
  it("haalt alleen het witte vlak aan de rand weg, niet het wit in het logo", () => {
    // 5x5: wit, met een rode ring en een wit hart in het midden
    const w = 5, h = 5, d = new Uint8Array(w * h * 4).fill(255);
    const rood = [6, 7, 8, 11, 13, 16, 17, 18];
    for (const i of rood) { d[i * 4 + 1] = 0; d[i * 4 + 2] = 0; }
    wegVanRand(d, w, h);
    expect(d[0 * 4 + 3]).toBe(0); // rand weg
    expect(d[12 * 4 + 3]).toBe(255); // wit hart blijft
    expect(d[7 * 4 + 3]).toBe(255); // rood blijft
  });
  it("vrije plek blijft binnen het beeld", () => {
    expect(vrijePlek(50, 20, 1000, 1000, 200, 100)).toEqual({ left: 400, top: 150 });
    expect(vrijePlek(100, 100, 1000, 1000, 200, 100)).toEqual({ left: 800, top: 900 });
    expect(vrijePlek(undefined, 20, 1000, 1000, 200, 100)).toBeUndefined();
  });
  it("vaste plekken met marge", () => {
    expect(plek("rechtsonder", 1000, 1000, 200, 100)).toEqual({ left: 750, top: 850 });
  });
});
