import { expect, test } from "bun:test";
import { Prisma } from "../../src/generated/prisma/client";
import {
  saveGrantDistributions,
  validateDistributionChanges,
} from "../../src/server/api/lib/grant-distributions";

const decimal = (n) => new Prisma.Decimal(n);
const existing = [
  { id: 1, fundPoolId: 10, amount: decimal(60), spentAmount: decimal(20) },
  { id: 2, fundPoolId: 20, amount: decimal(40), spentAmount: decimal(0) },
];
const valid = [
  { id: 1, fundPoolId: 10, amount: 30 },
  { id: 2, fundPoolId: 20, amount: 70 },
];
const check = (rows) =>
  validateDistributionChanges(decimal(100), existing, rows);
test("allows rebalancing and the exact spent minimum", () => {
  expect(() => check(valid)).not.toThrow();
  expect(() =>
    check([
      { ...valid[0], amount: 20 },
      { ...valid[1], amount: 80 },
    ]),
  ).not.toThrow();
});
test("allows replacing an unspent distribution", () => {
  expect(() =>
    check([
      { id: 1, fundPoolId: 10, amount: 20 },
      { fundPoolId: 30, amount: 80 },
    ]),
  ).not.toThrow();
});
test.each([
  ["incorrect total", [{ ...valid[0], amount: 29 }, valid[1]]],
  [
    "below spending",
    [
      { ...valid[0], amount: 19 },
      { ...valid[1], amount: 81 },
    ],
  ],
  ["move spent row", [{ ...valid[0], fundPoolId: 30 }, valid[1]]],
  ["remove spent row", [{ ...valid[1], amount: 100 }]],
  ["duplicate pool", [valid[0], { ...valid[1], fundPoolId: 10 }]],
  ["foreign id", [{ ...valid[0], id: 99 }, valid[1]]],
  ["duplicate id", [valid[0], { ...valid[1], id: 1 }]],
  [
    "fractional cent",
    [
      { ...valid[0], amount: 30.001 },
      { ...valid[1], amount: 69.999 },
    ],
  ],
  [
    "negative",
    [
      { ...valid[0], amount: -1 },
      { ...valid[1], amount: 101 },
    ],
  ],
  ["empty", []],
])("rejects %s", (_, rows) => {
  expect(() => check(rows)).toThrow();
});
test("handles decimal totals exactly", () => {
  expect(() =>
    validateDistributionChanges(
      decimal(0.3),
      [],
      [
        { fundPoolId: 10, amount: 0.1 },
        { fundPoolId: 20, amount: 0.2 },
      ],
    ),
  ).not.toThrow();
});

function fixture() {
  let rows = existing.map((row) => ({ ...row }));
  const balances = new Map([
    [10, decimal(60)],
    [20, decimal(40)],
    [30, decimal(0)],
  ]);
  const updatedAt = new Date("2026-12-02T00:00:00Z");
  let grantPatch;
  const tx = {
    grant: {
      findUnique: async () => ({
        id: 1,
        totalAmount: decimal(100),
        updatedAt,
        distributions: rows,
      }),
      update: async ({ data }) => {
        grantPatch = data;
        return { distributions: rows };
      },
    },
    grantDistribution: {
      updateMany: async ({ where }) => {
        rows = rows.map((row) =>
          where.id.in.includes(row.id) ? { ...row, fundPoolId: null } : row,
        );
      },
      deleteMany: async ({ where }) => {
        rows = rows.filter((row) => where.id.notIn.includes(row.id));
      },
      update: async ({ where, data }) => {
        if (
          rows.some(
            (row) => row.id !== where.id && row.fundPoolId === data.fundPoolId,
          )
        )
          throw new Error("Unique pool constraint");
        rows = rows.map((row) =>
          row.id === where.id ? { ...row, ...data } : row,
        );
      },
      create: async ({ data }) => {
        rows.push({ id: 3, spentAmount: decimal(0), ...data });
      },
    },
    fundPool: {
      findMany: async ({ where }) =>
        where.id.in.filter((id) => balances.has(id)).map((id) => ({ id })),
      updateMany: async ({ where, data }) => {
        const balance = balances.get(where.id);
        if (where.amount && balance.lt(where.amount.gte)) return { count: 0 };
        balances.set(where.id, balance.plus(data.amount.increment));
        return { count: 1 };
      },
    },
  };
  return {
    tx,
    updatedAt,
    balances,
    rows: () => rows,
    grantPatch: () => grantPatch,
  };
}
test("save preserves spent IDs and updates pool deltas without changing grant totals", async () => {
  const f = fixture();
  await saveGrantDistributions(
    f.tx,
    1,
    [
      { id: 1, fundPoolId: 10, amount: 25 },
      { fundPoolId: 30, amount: 75 },
    ],
    f.updatedAt,
  );
  expect(f.rows().map((r) => r.id)).toEqual([1, 3]);
  expect(f.rows()[0].spentAmount.toNumber()).toBe(20);
  expect([...f.balances.values()].map(Number)).toEqual([25, 0, 75]);
  expect(f.grantPatch().totalAmount).toBeUndefined();
  expect(f.grantPatch().unassignedAmount).toBeUndefined();
});
test("stale edits are rejected before writes", async () => {
  const f = fixture();
  await expect(
    saveGrantDistributions(f.tx, 1, valid, new Date(0)),
  ).rejects.toThrow("changed");
  expect([...f.balances.values()].map(Number)).toEqual([60, 40, 0]);
});
test("unknown pool is rejected before writes", async () => {
  const f = fixture();
  await expect(
    saveGrantDistributions(
      f.tx,
      1,
      [valid[0], { ...valid[1], fundPoolId: 999 }],
      f.updatedAt,
    ),
  ).rejects.toThrow("existing fund pool");
  expect([...f.balances.values()].map(Number)).toEqual([60, 40, 0]);
});
test("swaps unspent pools without violating the unique constraint", async () => {
  const f = fixture();
  f.rows()[0].spentAmount = decimal(0);
  await saveGrantDistributions(
    f.tx,
    1,
    [
      { id: 1, fundPoolId: 20, amount: 60 },
      { id: 2, fundPoolId: 10, amount: 40 },
    ],
    f.updatedAt,
  );
  expect(f.rows().map((row) => row.fundPoolId)).toEqual([20, 10]);
  expect([...f.balances.values()].map(Number)).toEqual([40, 60, 0]);
});
