"use client";

import { useState } from "react";
import { toast } from "sonner";
import { type ColumnDef } from "@tanstack/react-table";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { DataTable } from "~/components/data-table/DataTable";
import { EntityLink, formatMoney } from "~/components/detail-page";
import { api } from "~/trpc/react";
import { type GrantDetailData } from "./grant-fields";

type DraftRow = {
  key: string;
  id?: number;
  fundPoolId: string;
  amount: string;
  spent: number;
};
type Distribution = GrantDetailData["distributions"][number];

export function GrantDistributions({ grant }: { grant: GrantDetailData }) {
  const [draft, setDraft] = useState<DraftRow[] | null>(null);
  const [version, setVersion] = useState(grant.updatedAt);
  const [error, setError] = useState<string | null>(null);
  // grant.update only lets bookkeepers and admins move money between pools
  const { data: me } = api.users.me.useQuery(undefined, { retry: false });
  const canEdit = me?.role === "Bookkeeper" || me?.role === "Admin";
  const {
    data: pools,
    error: poolsError,
    isLoading: loadingPools,
  } = api.fundPool.getAll.useQuery(undefined, { enabled: canEdit });
  const utils = api.useUtils();
  const update = api.grant.update.useMutation({
    onSuccess: async () => {
      setDraft(null);
      await Promise.all([
        utils.grant.invalidate(),
        utils.fundPool.invalidate(),
      ]);
      toast.success("Grant distributions updated.");
    },
    onError: (err) => setError(err.message),
  });
  const start = (addNew = false) => {
    setDraft([
      ...grant.distributions.map((d) => ({
        key: String(d.id),
        id: d.id,
        fundPoolId: d.fundPoolId == null ? "" : String(d.fundPoolId),
        amount: String(d.amount),
        spent: Number(d.spentAmount),
      })),
      ...(addNew
        ? [{ key: crypto.randomUUID(), fundPoolId: "", amount: "", spent: 0 }]
        : []),
    ]);
    setVersion(grant.updatedAt);
    setError(null);
  };
  const columns: ColumnDef<Distribution>[] = [
    {
      header: "FUND POOL",
      cell: ({ row: { original: d } }) =>
        d.fundPool ? (
          <EntityLink href={`/fund-pools/${d.fundPool.id}`}>
            {d.fundPool.category}
          </EntityLink>
        ) : (
          "Uncategorized"
        ),
    },
    {
      header: "ALLOCATED",
      cell: ({ row }) => formatMoney(row.original.amount),
    },
    {
      header: "SPENT",
      cell: ({ row }) => formatMoney(row.original.spentAmount),
    },
    {
      header: "REMAINING",
      cell: ({ row }) =>
        formatMoney(
          Number(row.original.amount) - Number(row.original.spentAmount),
        ),
    },
  ];
  const patch = (key: string, changes: Partial<DraftRow>) =>
    setDraft(
      (rows) =>
        rows?.map((row) => (row.key === key ? { ...row, ...changes } : row)) ??
        null,
    );
  const add = () =>
    setDraft((rows) => [
      ...(rows ?? []),
      { key: crypto.randomUUID(), fundPoolId: "", amount: "", spent: 0 },
    ]);
  const save = () => {
    if (!draft) return;
    setError(null);
    if (
      draft.some(
        (row) =>
          !row.fundPoolId ||
          !/^\d+(\.\d{1,2})?$/.test(row.amount) ||
          Number(row.amount) <= 0,
      )
    ) {
      setError(
        "Choose a fund pool and enter a positive amount with at most two decimal places for every row.",
      );
      return;
    }
    if (new Set(draft.map((row) => row.fundPoolId)).size !== draft.length) {
      setError("Each fund pool can only appear once.");
      return;
    }
    if (draft.some((row) => Number(row.amount) < row.spent)) {
      setError("A distribution cannot be less than its spent amount.");
      return;
    }
    if (
      draft.reduce(
        (sum, row) => sum + Math.round(Number(row.amount) * 100),
        0,
      ) !== Math.round(Number(grant.totalAmount) * 100)
    ) {
      setError("Distribution amounts must add up to the grant total.");
      return;
    }
    update.mutate({
      id: grant.id,
      expectedUpdatedAt: version,
      distributions: draft.map((row) => ({
        id: row.id,
        fundPoolId: Number(row.fundPoolId),
        amount: Number(row.amount),
      })),
    });
  };
  if (!draft)
    return (
      <div className="space-y-3">
        <DataTable
          columns={columns}
          data={grant.distributions}
          emptyMessage="This grant is not distributed to any fund pool."
        />
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {grant.distributions.length > 0 && (
              <Button variant="outline" onClick={() => start()}>
                Edit
              </Button>
            )}
            <Button variant="outline" onClick={() => start(true)}>
              Add distribution
            </Button>
          </div>
        )}
      </div>
    );
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Distributions must total {formatMoney(grant.totalAmount)}. Rows with
        spending cannot be removed or moved to another pool.
      </p>
      {poolsError && (
        <p role="alert" className="text-sm text-destructive">
          {poolsError.message}
        </p>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>FUND POOL</TableHead>
            <TableHead>ALLOCATED</TableHead>
            <TableHead>SPENT</TableHead>
            <TableHead>ACTIONS</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {draft.map((row, index) => (
            <TableRow key={row.key}>
              <TableCell className="py-2">
                <select
                  aria-label={`Fund pool ${index + 1}`}
                  className="h-9 w-full rounded-md border border-input bg-background px-3"
                  value={row.fundPoolId}
                  disabled={
                    row.spent > 0 ||
                    update.isPending ||
                    loadingPools ||
                    !!poolsError
                  }
                  onChange={(e) =>
                    patch(row.key, { fundPoolId: e.target.value })
                  }
                >
                  <option value="">Select fund pool</option>
                  {pools?.map((pool) => (
                    <option key={pool.id} value={pool.id}>
                      {pool.category}
                    </option>
                  ))}
                </select>
              </TableCell>
              <TableCell className="px-2">
                <Input
                  aria-label={`Allocated amount ${index + 1}`}
                  type="number"
                  min={row.spent || 0.01}
                  step="0.01"
                  value={row.amount}
                  disabled={update.isPending}
                  onChange={(e) => patch(row.key, { amount: e.target.value })}
                />
              </TableCell>
              <TableCell>{formatMoney(row.spent)}</TableCell>
              <TableCell>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={row.spent > 0 || update.isPending}
                  onClick={() =>
                    setDraft(draft.filter((d) => d.key !== row.key))
                  }
                >
                  Remove
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-sm">
        Allocated:{" "}
        {formatMoney(
          draft.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
        )}{" "}
        / {formatMoney(grant.totalAmount)}
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={add} disabled={update.isPending}>
          Add distribution
        </Button>
        <Button
          onClick={save}
          disabled={update.isPending || loadingPools || !!poolsError}
        >
          {update.isPending ? "Saving…" : "Save changes"}
        </Button>
        <Button
          variant="outline"
          disabled={update.isPending}
          onClick={() => {
            setDraft(null);
            setError(null);
          }}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
