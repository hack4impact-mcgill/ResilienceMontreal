import { TRPCError } from "@trpc/server";
import { Prisma } from "~/generated/prisma/client";
import { parseGrantMeta } from "~/lib/grant-meta";

export type DistributionInput = {
  id?: number;
  fundPoolId: number;
  amount: number;
};

type Existing = {
  id: number;
  fundPoolId: number | null;
  amount: Prisma.Decimal;
  spentAmount: Prisma.Decimal;
};

export function validateDistributionChanges(
  total: Prisma.Decimal,
  existing: Existing[],
  next: DistributionInput[],
) {
  const bad = (message: string): never => {
    throw new TRPCError({ code: "BAD_REQUEST", message });
  };
  if (!next.length) bad("Distributions must add up to the grant total.");
  const pools = new Set<number>();
  const ids = new Set<number>();
  let sum = new Prisma.Decimal(0);
  for (const row of next) {
    if (pools.has(row.fundPoolId)) bad("Each fund pool can only appear once.");
    pools.add(row.fundPoolId);
    const amount = new Prisma.Decimal(row.amount);
    if (!amount.isFinite() || amount.lte(0) || amount.decimalPlaces() > 2)
      bad("Enter a positive amount with at most two decimal places.");
    sum = sum.plus(amount);
    if (row.id !== undefined) {
      if (ids.has(row.id)) bad("Duplicate distribution ID.");
      ids.add(row.id);
      const old = existing.find((item) => item.id === row.id);
      if (!old) bad("Distribution does not belong to this grant.");
    }
  }
  if (!sum.eq(total))
    bad("Distribution amounts must add up to the grant total.");
  for (const old of existing) {
    const row = next.find((item) => item.id === old.id);
    if (old.spentAmount.gt(0)) {
      if (!row) bad("A distribution with spending cannot be removed.");
      if (row!.fundPoolId !== old.fundPoolId)
        bad("The fund pool cannot change after spending has occurred.");
      if (new Prisma.Decimal(row!.amount).lt(old.spentAmount))
        bad("A distribution cannot be less than its spent amount.");
    }
  }
}

export async function saveGrantDistributions(
  tx: Prisma.TransactionClient,
  id: number,
  next: DistributionInput[],
  expectedUpdatedAt: Date,
) {
  const grant = await tx.grant.findUnique({
    where: { id },
    include: { distributions: true },
  });
  if (!grant)
    throw new TRPCError({ code: "NOT_FOUND", message: "Grant not found" });
  if (grant.updatedAt.getTime() !== expectedUpdatedAt.getTime())
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This grant changed since you started editing. Cancel and reload before trying again.",
    });
  validateDistributionChanges(grant.totalAmount, grant.distributions, next);
  const poolIds = [...new Set(next.map((row) => row.fundPoolId))];
  const pools = await tx.fundPool.findMany({
    where: { id: { in: poolIds } },
    select: { id: true, category: true },
  });
  if (pools.length !== poolIds.length)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Select an existing fund pool.",
    });

  const deltas = new Map<number, Prisma.Decimal>();
  const add = (poolId: number, amount: Prisma.Decimal) =>
    deltas.set(
      poolId,
      (deltas.get(poolId) ?? new Prisma.Decimal(0)).plus(amount),
    );
  for (const old of grant.distributions)
    if (old.fundPoolId !== null) add(old.fundPoolId, old.amount.negated());
  for (const row of next) add(row.fundPoolId, new Prisma.Decimal(row.amount));

  // Clear pool assignments first so swapping two unspent rows cannot violate
  // the unique (grantId, fundPoolId) constraint. Existing IDs/expense links stay intact.
  const moved = grant.distributions.filter((old) => {
    const row = next.find((item) => item.id === old.id);
    return row && row.fundPoolId !== old.fundPoolId;
  });
  await tx.grantDistribution.updateMany({
    where: { id: { in: moved.map((row) => row.id) } },
    data: { fundPoolId: null },
  });
  await tx.grantDistribution.deleteMany({
    where: {
      grantId: id,
      id: {
        notIn: next.flatMap((row) => (row.id === undefined ? [] : [row.id])),
      },
    },
  });
  for (const row of next) {
    const data = {
      fundPoolId: row.fundPoolId,
      amount: new Prisma.Decimal(row.amount),
    };
    if (row.id !== undefined)
      await tx.grantDistribution.update({ where: { id: row.id }, data });
    else await tx.grantDistribution.create({ data: { ...data, grantId: id } });
  }
  for (const [poolId, delta] of [...deltas].sort(([a], [b]) => a - b)) {
    if (delta.isZero()) continue;
    const result = await tx.fundPool.updateMany({
      where: {
        id: poolId,
        ...(delta.lt(0) ? { amount: { gte: delta.negated() } } : {}),
      },
      data: { amount: { increment: delta } },
    });
    if (result.count !== 1)
      throw new TRPCError({
        code: "CONFLICT",
        message: "Fund pool balance changed. Refresh and try again.",
      });
  }
  // Keep the stored category label in step with the pools, as grant.create does
  const meta = parseGrantMeta(grant.description);
  meta.category = next
    .map((row) => pools.find((p) => p.id === row.fundPoolId)?.category)
    .join(" / ");
  return tx.grant.update({
    where: { id },
    data: { updatedAt: new Date(), description: JSON.stringify(meta) },
    include: { distributions: { include: { fundPool: true } } },
  });
}
