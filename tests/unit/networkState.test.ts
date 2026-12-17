import { describe, it, expect } from "vitest";
import {
  NetworkSnapshotSchema,
  type NetworkSnapshot,
} from "../../packages/contracts/src/index";
import {
  summarizeInventory,
  validateNetwork,
} from "../../packages/engine/src/index";
import { loadFixture, FIXTURE_IDS } from "../../apps/api/src/fixtures";

function fixture(): NetworkSnapshot {
  const f = loadFixture("winter-corridor");
  if (!f) throw new Error("fixture missing");
  return structuredClone(f.snapshot);
}

const rules = (s: NetworkSnapshot) => validateNetwork(s).map((v) => v.rule);

describe("bundled fixtures", () => {
  it.each(FIXTURE_IDS)("%s parses and breaks no rule", (id) => {
    const f = loadFixture(id);
    expect(f).not.toBeNull();
    expect(validateNetwork(f!.snapshot)).toEqual([]);
  });

  it("returns null for an unknown fixture", () => {
    expect(loadFixture("nope")).toBeNull();
    expect(loadFixture("__proto__")).toBeNull();
  });
});

describe("inventory summary", () => {
  it("counts each unit in exactly one state", () => {
    expect(summarizeInventory(fixture())).toEqual([
      {
        skuId: "SKU-BLANKET",
        available: 650,
        reserved: 60,
        stored: 0,
        inTransit: 100,
        delivered: 0,
        total: 810,
      },
    ]);
  });

  it("keeps the total when a shipment is delivered", () => {
    const s = fixture();
    const before = summarizeInventory(s)[0]!.total;
    s.shipments[0]!.status = "delivered";
    const after = summarizeInventory(s)[0]!;
    expect(after.total).toBe(before);
    expect(after.inTransit).toBe(0);
    expect(after.delivered).toBe(100);
  });
});

describe("schema-level rejections", () => {
  it("rejects negative stock", () => {
    const s = fixture();
    s.stock[0]!.available = -1;
    expect(NetworkSnapshotSchema.safeParse(s).success).toBe(false);
  });

  it("rejects fractional money and time", () => {
    const s = fixture();
    s.orders[0]!.latePenaltyPaisePerHour = 100.5;
    expect(NetworkSnapshotSchema.safeParse(s).success).toBe(false);
    const t = fixture();
    t.orders[0]!.deadlineMinute = 540.5;
    expect(NetworkSnapshotSchema.safeParse(t).success).toBe(false);
  });

  it("rejects unknown fields", () => {
    const s = fixture() as unknown as { vehicles: Record<string, unknown>[] };
    s.vehicles[0]!.speed = 90;
    expect(NetworkSnapshotSchema.safeParse(s).success).toBe(false);
  });
});

describe("network rules", () => {
  it("rejects duplicate IDs", () => {
    const s = fixture();
    s.vehicles.push({ ...s.vehicles[0]! });
    s.orders.push({ ...s.orders[0]! });
    expect(rules(s).filter((r) => r === "duplicate-id")).toHaveLength(2);
  });

  it("rejects two stock rows for the same warehouse and SKU", () => {
    const s = fixture();
    s.stock.push({ ...s.stock[0]! });
    expect(rules(s)).toContain("duplicate-id");
  });

  it("rejects an overloaded vehicle", () => {
    const s = fixture();
    // 100 cartons of 12 kg on a 1 t truck.
    s.vehicles[0]!.capacityGrams = 1_000_000;
    expect(rules(s)).toContain("vehicle-overloaded");
  });

  it("counts planned shipments against vehicle capacity too", () => {
    const s = fixture();
    s.vehicles[2]!.capacityLitres = 3000; // TRK-3 plans 60 x 60 L = 3600 L
    expect(rules(s)).toContain("vehicle-overloaded");
  });

  it("rejects a warehouse over capacity", () => {
    const s = fixture();
    s.stock[1]!.available = 541; // WH-B: 541 + 60 reserved > 600
    expect(rules(s)).toContain("warehouse-over-capacity");
  });

  it("rejects planned units that are not reserved at the origin", () => {
    const s = fixture();
    s.stock[1]!.reserved = 59;
    expect(rules(s)).toContain("reservation-shortfall");
  });

  it("rejects shipping more than an order asked for", () => {
    const s = fixture();
    s.shipments[0]!.quantity = 101;
    expect(rules(s)).toContain("order-overcommitted");
  });

  it("rejects references to unknown records", () => {
    const s = fixture();
    s.shipments[0]!.vehicleId = "TRK-9";
    s.orders[0]!.customerId = "CUST-Z";
    expect(rules(s).filter((r) => r === "unknown-reference")).toHaveLength(2);
  });

  it("rejects an order addressed to a warehouse", () => {
    const s = fixture();
    s.orders[0]!.customerId = "WH-B";
    expect(rules(s)).toContain("wrong-location-kind");
  });

  it("rejects chilled goods in an ambient-only warehouse", () => {
    const s = fixture();
    s.skus[0]!.storageClass = "chilled";
    expect(rules(s)).toContain("storage-incompatible");
  });

  it("rejects a shipment carrying a different SKU than its order", () => {
    const s = fixture();
    s.skus.push({ ...s.skus[0]!, id: "SKU-OTHER" });
    s.shipments[0]!.skuId = "SKU-OTHER";
    expect(rules(s)).toContain("sku-mismatch");
  });

  it("rejects a route that does not join origin to destination", () => {
    const s = fixture();
    s.shipments[0]!.route = ["E-A-RJP", "E-RJP-B"];
    expect(rules(s)).toContain("route-invalid");
  });

  it("rejects a shipment delivered to a hub", () => {
    const s = fixture();
    s.shipments[0]!.destinationId = "HUB-H";
    s.shipments[0]!.route = ["E-A-RJP", "E-RJP-B", "E-B-KNL", "E-KNL-H"];
    expect(rules(s)).toContain("wrong-location-kind");
  });

  it("rejects a delivered shipment without a delivery minute, and the reverse", () => {
    const s = fixture();
    s.shipments[0]!.status = "delivered";
    s.shipments[1]!.deliveredMinute = 10;
    expect(
      validateNetwork(s).filter((v) => v.rule === "shipment-state"),
    ).toHaveLength(2);
  });

  it("rejects a vehicle carrying in-transit shipments on two routes", () => {
    const s = fixture();
    s.shipments[1]!.vehicleId = "TRK-1";
    s.shipments[1]!.status = "in-transit";
    s.stock[1]!.reserved = 0;
    expect(rules(s)).toContain("vehicle-route-conflict");
  });

  it("rejects road geometry that misses its nodes or misstates its length", () => {
    const s = fixture();
    s.roads.edges[0]!.coordinates[0] = [76.5, 30.0];
    s.roads.edges[1]!.lengthMetres = 5000;
    const geometry = validateNetwork(s).filter(
      (v) => v.rule === "road-geometry",
    );
    expect(geometry.map((v) => v.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("E-A-RJP geometry does not join"),
        expect.stringContaining("E-RJP-B is 5000 m"),
      ]),
    );
  });

  it("rejects a junction that reuses a location ID, and roads to unknown nodes", () => {
    const s = fixture();
    s.roads.junctions[0]!.id = "WH-B";
    expect(rules(s)).toEqual(
      expect.arrayContaining(["duplicate-id", "unknown-reference"]),
    );
  });
});
