import { describe, expect, it } from "vitest";
import {
  RateCardSchema,
  RoadStretchesSchema,
  type Disruption,
  type NetworkSnapshot,
  type Rate,
  type RecoveryComparison,
} from "../../packages/contracts/src/index";
import {
  advanceTo,
  edgesInZone,
  orderRecovery,
  recoveryFor,
} from "../../packages/engine/src/index";
import { loadFixture } from "../../apps/api/src/fixtures";
import { PRESET_FOG } from "../../apps/web/src/fog";
import rates from "../../data/rates.json";
import stretches from "../../data/road-stretches.json";

/**
 * Costed options on the demo corridor with its sourced rates. These assert
 * which option wins and why, not exact rupees: the figures move whenever the
 * road data or a published rate does.
 */
const card = RateCardSchema.parse(rates);
const ctx = { rates: card, stretches: RoadStretchesSchema.parse(stretches) };

const corridor = (): NetworkSnapshot =>
  structuredClone(loadFixture("winter-corridor")!.snapshot);

let n = 0;
function fog(
  s: NetworkSnapshot,
  zoneId: string,
  startMinute: number,
  lastsMinutes: number,
  effect: Disruption["effect"],
): Disruption {
  return {
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    kind: "fog",
    zoneId,
    edgeIds: edgesInZone(
      s,
      s.fogZones.find((z) => z.id === zoneId)!,
    ),
    injectedMinute: startMinute,
    startMinute,
    endMinute: startMinute + lastsMinutes,
    effect,
    requestDigest: "0".repeat(64),
  };
}

/** The hospital order's options at `minute`, as the page computes them. */
function hospital(
  minute: number,
  ...make: ((s: NetworkSnapshot) => Disruption)[]
): RecoveryComparison {
  const s = corridor();
  s.disruptions = make.map((m) => m(s));
  return orderRecovery(advanceTo(s, minute).snapshot, "ORD-1", minute, ctx)!;
}
const recommended = (c: RecoveryComparison) =>
  c.options.find((o) => o.id === c.recommendedId)!;

describe("the corridor's rate card", () => {
  const rateList: Rate[] = [
    card.distance,
    ...(card.driving ? [card.driving] : []),
    card.waiting,
    card.handling,
    card.storage,
    card.dispatch,
    card.vehicle,
    card.replenishment,
    ...(card.tolls ?? []).map((t) => t.rate),
  ];

  it("cites a title, address and reading day for every sourced rate", () => {
    for (const r of rateList) {
      if (r.basis === "sourced" || r.basis === "derived") {
        expect(r.sources.length).toBeGreaterThan(0);
        for (const src of r.sources) {
          expect(src.url).toMatch(/^https:\/\//);
          // Rates were read on 17 Dec 2026; the national-highway toll on 18 Dec.
          expect(["2026-12-17", "2026-12-18"]).toContain(src.seen);
        }
      }
      expect(["sourced", "derived", "assumption", "unknown"]).toContain(
        r.basis,
      );
    }
  });

  it("prices warehouse and vehicle costs as labelled assumptions, each derived from published rates", () => {
    for (const r of [
      card.handling,
      card.storage,
      card.dispatch,
      card.vehicle,
      card.replenishment,
    ]) {
      expect(r.basis).toBe("assumption");
      expect(r.paise).toBeGreaterThan(0);
      expect(r.sources.length).toBeGreaterThan(0);
      expect(r.note).toMatch(/Rs /);
    }
    // Rs 8 handling, Rs 1 a day storage, Rs 12 dispatch, Rs 12,000 a trip, Rs 60 restock.
    expect(
      [
        card.handling,
        card.storage,
        card.dispatch,
        card.vehicle,
        card.replenishment,
      ].map((r) => r.paise),
    ).toEqual([800, 100, 1200, 1_200_000, 6000]);
  });

  it("charges national highways the 2026-27 plaza fee, not the 2008 base rate", () => {
    const nh = card.tolls!.find((t) => t.id === "national-highway")!.rate;
    // Rs 385 at Anantram (NH-19) over its 73.325 km: Rs 5.25 a km.
    expect(nh.paise).toBe(525);
    expect(nh.per).toBe(1);
    // Worked out from one plaza, so labelled a derived estimate with its sum.
    expect(nh.basis).toBe("derived");
    expect(nh.derivation).toMatch(/₹385 .*÷ 73\.325 km/);
    expect(nh.sources.some((x) => x.url.includes("tis.nhai.gov.in"))).toBe(
      true,
    );
    expect(nh.note).toMatch(/2026-27/);
  });

  it("charges diesel per km and the driver per hour, so fuel is counted once", () => {
    expect(card.distance.includes).toEqual(["fuel"]);
    expect(card.driving?.unit).toBe("hour");
  });
});

describe("costed options on the corridor", () => {
  it("cost nothing extra when there is no fog", () => {
    const c = hospital(300);
    const wait = c.options.find((o) => o.strategy === "wait")!;
    expect(c.recommendedId).toBe(wait.id);
    expect(wait.totalPaise).toBe(0);
    expect(recoveryFor(corridor(), 300, ctx)).toEqual([]);
  });

  it("wait out a 6-hour Etawah–Kannauj closure: the NH19 detour's tolls and fuel cost more than its lateness saves", () => {
    const c = hospital(300, (s) =>
      fog(s, "FOG-ELK", 300, 360, { type: "closure" }),
    );
    const best = recommended(c);
    expect(best.strategy).toBe("wait");
    const detour = c.options.find((o) => o.strategy === "detour")!;
    // The detour arrives earlier but costs more in all.
    expect(detour.arrivals[0]!.minutesLate).toBeLessThan(
      best.arrivals[0]!.minutesLate,
    );
    expect(detour.totalPaise).toBeGreaterThan(best.totalPaise);
  });

  it("send the truck down NH19 via Kanpur when the Etawah–Kannauj stretch closes for 7 hours", () => {
    const c = hospital(300, (s) =>
      fog(s, "FOG-ELK", 300, 420, { type: "closure" }),
    );
    const best = recommended(c);
    expect(best.strategy).toBe("detour");
    expect(best.title).toBe("Detour via Kanpur DC");
    expect(best.changes.reroutes[0]!.route).toEqual(["E-H-D", "E-D-C"]);
    expect(best.changes.reroutes[0]!.fromNodeId).toBe("HUB-H");
    // It leaves the Agra–Lucknow Expressway, so that toll is avoided...
    const avoided = best.costs.find(
      (l) => l.rateKey === "toll:agra-lucknow-expressway",
    )!;
    expect(avoided.amountPaise).toBeLessThan(0);
    // ...and pays the national-highway rate instead.
    expect(
      best.costs.find((l) => l.rateKey === "toll:national-highway")!
        .amountPaise,
    ).toBeGreaterThan(0);
    // Waiting at the hub is later, so its penalty is larger.
    const wait = c.options.find((o) => o.strategy === "wait")!;
    expect(wait.arrivals[0]!.minutesLate).toBeGreaterThan(
      best.arrivals[0]!.minutesLate,
    );
    expect(c.partial).toBe(false);
    expect(c.savings.find((x) => x.optionId === wait.id)!.paise).toBe(
      wait.totalPaise - best.totalPaise,
    );
  });

  it("wait out a short closure at the Etawah hub and still arrive on time", () => {
    const c = hospital(380, (s) =>
      fog(s, "FOG-ELK", 380, 60, { type: "closure" }),
    );
    const best = recommended(c);
    expect(best.strategy).toBe("wait");
    expect(best.title).toMatch(/^Wait at Etawah transfer hub/);
    expect(best.arrivals[0]!.minutesLate).toBe(0);
    expect(best.costs.map((l) => l.kind)).toEqual(["waiting"]);
  });

  it("price every option of the preset fog, line by line, from a named rate", () => {
    const s = corridor();
    s.disruptions = [
      fog(s, PRESET_FOG.zoneId, 10, PRESET_FOG.lastsMinutes, PRESET_FOG.effect),
    ];
    const [c] = recoveryFor(advanceTo(s, 10).snapshot, 10, ctx);
    expect(c!.orderId).toBe("ORD-1");
    expect(c!.recommendedId).not.toBeNull();
    expect(c!.options.length).toBeGreaterThan(1);
    for (const o of c!.options) {
      expect(o.partial).toBe(false);
      expect(o.totalPaise).toBe(
        o.costs.reduce((sum, l) => sum + (l.amountPaise ?? 0), 0),
      );
      for (const l of o.costs) {
        const [key, sub] = l.rateKey.split(":");
        if (key === "toll") {
          expect(card.tolls!.some((t) => t.id === sub)).toBe(true);
        } else if (key === "late-penalty") {
          expect(sub).toBe("ORD-1");
        } else {
          expect(Object.keys(card)).toContain(key);
        }
      }
    }
  });
});
