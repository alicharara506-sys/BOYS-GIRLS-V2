import { Prisma } from "#prisma";
import { normalizeVariantCode } from "../../domain/variantCodes";
import type { Tx } from "./ledger.server";
import { CommerceError } from "./rules";

// Both fields can reach the scanner, including on a physical label kept after retirement.
const space = Prisma.raw("' ' || char(9) || char(10) || char(11) || char(12) || char(13)");
const variantAliases = Prisma.sql`
  SELECT id, lower(trim(sku, ${space})) AS code FROM product_variants
  UNION ALL
  SELECT id, lower(trim(barcode, ${space})) AS code FROM product_variants
`;

export async function ambiguousVariantCodes(tx: Tx): Promise<string[]> {
  const rows = await tx.$queryRaw<{ code: string }[]>(Prisma.sql`
    SELECT code FROM (${variantAliases}) AS aliases
    GROUP BY code HAVING count(DISTINCT id) > 1
  `);
  return rows.map(({ code }) => code);
}

export async function checkVariantCodes(tx: Tx, codes: string[], exceptId?: string) {
  const keys = [...new Set(codes.map(normalizeVariantCode))];
  const [conflict] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM (${variantAliases}) AS aliases
    WHERE code IN (${Prisma.join(keys)})
    ${exceptId ? Prisma.sql`AND id <> ${exceptId}` : Prisma.empty}
    LIMIT 1
  `);
  if (conflict) throw new CommerceError("Another variant already uses this SKU or barcode.");
}
