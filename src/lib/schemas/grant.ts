import * as z from "zod";

// Largest Grants page size. Bulk actions select from one page, so they share this cap.
export const MAX_GRANTS_PAGE_SIZE = 100;

export const createGrantSchema = z.object({
  title: z.string().trim().min(1, "title is required"),
  description: z.string().trim().min(1, "description is required"),
  totalAmount: z.coerce
    .number()
    .positive("total amount must be greater than zero"),
  endDate: z.coerce.date(),
  status: z.enum(["PENDING", "APPROVED"]),
});

export const updateGrantSchema = z
  .object({
    id: z.coerce.number().int().positive("grantID must be a positive integer"),
    title: z.string().trim().min(1, "title is empty").optional(),
    description: z.string().trim().min(1, "description is empty").optional(),
    endDate: z.coerce.date().optional(),
    status: z.enum(["PENDING", "APPROVED"]).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.title !== undefined ||
      data.description !== undefined ||
      data.endDate !== undefined ||
      data.status !== undefined,
    { message: "at least one field must be provided for update" },
  );

const toCents = (amount: number) => Math.round(amount * 100);

export const grantSplitSchema = z.object({
  fundPoolId: z.coerce.number().int().positive("FundPoolId required"),
  amount: z.coerce.number().positive("Each split amount must be > 0"),
  notes: z.string().trim().optional(),
});

// New schemas for Grants CRUD used by the new grants router
export const createGrantFullSchema = z
  .object({
    organization: z.string().trim().min(1, "Organization is required"),
    category: z.string().trim().min(1, "Category is required"),
    dateReceived: z.coerce.date(),
    toBeUsedBy: z.coerce.date(),
    email: z.string().email().optional(),
    phoneNumber: z.string().optional(),
    notes: z.string().optional(),
    amount: z.coerce.number().positive("Amount must be > 0"),
    // one fund pool for the whole grant, or `splits` to divide it over several
    fundPoolId: z.coerce.number().int().positive().optional(),
    splits: z
      .array(grantSplitSchema)
      .min(2, "A split needs at least two categories")
      .optional(),
  })
  .superRefine((data, ctx) => {
    if ((data.fundPoolId === undefined) === (data.splits === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["fundPoolId"],
        message: "Provide either a fund pool or a split",
      });
      return;
    }
    if (!data.splits) return;
    const poolIds = data.splits.map((s) => s.fundPoolId);
    if (new Set(poolIds).size !== poolIds.length) {
      ctx.addIssue({
        code: "custom",
        path: ["splits"],
        message: "Each category can only appear once in a split",
      });
    }
    const splitCents = data.splits.reduce(
      (sum, s) => sum + toCents(s.amount),
      0,
    );
    if (splitCents !== toCents(data.amount)) {
      ctx.addIssue({
        code: "custom",
        path: ["splits"],
        message: "Split amounts must add up to the grant amount",
      });
    }
  });

export const updateGrantFullSchema = z
  .object({
    id: z.coerce.number().int().positive("GrantID must be a positive integer"),
    expectedUpdatedAt: z.coerce.date().optional(),
    distributions: z
      .array(
        z.object({
          id: z.number().int().positive().optional(),
          fundPoolId: z.number().int().positive(),
          amount: z.number().finite().positive().max(99999999.99),
        }),
      )
      .min(1)
      .optional(),
    organization: z.string().trim().min(1).optional(),
    category: z.string().trim().min(1).optional(),
    dateReceived: z.coerce.date().optional(),
    toBeUsedBy: z.coerce.date().optional(),
    email: z.string().email().optional(),
    phoneNumber: z.string().optional(),
    notes: z.string().optional(),
    amount: z.coerce.number().positive("Amount must be > 0").optional(),
    fundPoolId: z.coerce.number().int().positive().optional(),
  })
  .refine((data) => Object.keys(data).length > 1, {
    message: "At least one field to update must be provided",
  });

export const bulkUpdateGrantCategorySchema = z.object({
  ids: z
    .array(z.coerce.number().int().positive())
    .min(1, "Select at least one grant")
    .max(MAX_GRANTS_PAGE_SIZE),
  fundPoolId: z.coerce.number().int().positive("FundPoolId required"),
});
export const grantQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .max(MAX_GRANTS_PAGE_SIZE)
    .default(30),

  sortBy: z
    .enum(["createdAt", "totalAmount", "endDate", "title"])
    .default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),

  title: z.string().optional(),
  minAmount: z.coerce.number().positive().optional(),
  maxAmount: z.coerce.number().positive().optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  status: z.enum(["PENDING", "APPROVED"]).optional(),
});
