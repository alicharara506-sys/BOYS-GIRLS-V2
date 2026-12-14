type SaleProduct = {
  archived: boolean;
  published: boolean;
  visibility: string;
  colorDetails: { name: string; available: boolean }[];
};

export const MAX_SALE_QUANTITY = 999;

export function offersVariant(
  product: SaleProduct,
  color: string,
  online: boolean,
) {
  if (product.archived) return false;
  if (!online) return true;
  return (
    product.published &&
    product.visibility === "website_and_pos" &&
    (!product.colorDetails.length ||
      product.colorDetails.some(
        (entry) => entry.name === color && entry.available,
      ))
  );
}

// Nobody can buy more of a size than is in stock, in the shop or online; online orders also stop at 10.
export function saleQuantityLimit(stock: number, online: boolean) {
  return Math.max(0, Math.min(online ? 10 : MAX_SALE_QUANTITY, stock));
}
