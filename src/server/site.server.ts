import { getRequestScope } from "./env.server";
import { db } from "./commerce/db.server";
import { settings } from "./commerce/sales.server";
import { DEFAULT_DELIVERY, deliveryRuleFromSettings, type DeliveryRule } from "../domain/delivery";
import { DEFAULT_MENU, parseMenu, type SiteCategory, type SiteMenu } from "../domain/menu";

// What every storefront page needs from the admin: the delivery rule, the menu and the product
// categories. Reuse completed data within this request; each new request reads current settings.
export type SiteConfig = { delivery: DeliveryRule; menu: SiteMenu; categories: SiteCategory[] };


export function clearSiteCache() {
  getRequestScope().resources.delete("site");
}

export async function siteCategories(): Promise<SiteCategory[]> {
  return db.category.findMany({
    select: { id: true, name: true, nameAr: true, slug: true, intro: true, introAr: true },
    orderBy: { name: "asc" },
  });
}

export async function storefrontSite(): Promise<SiteConfig> {
  const resources = getRequestScope().resources;
  const cached = resources.get("site") as SiteConfig | undefined;
  if (cached) return cached;
  try {
    const [shop, menuRecord, categories] = await Promise.all([
      settings(),
      db.setting.findUnique({ where: { key: "menu" } }),
      siteCategories(),
    ]);
    const config: SiteConfig = {
      delivery: deliveryRuleFromSettings(shop),
      menu: parseMenu(menuRecord?.value, categories.map((c) => c.id)),
      categories,
    };
    resources.set("site", config);
    return config;
  } catch {
    return { delivery: DEFAULT_DELIVERY, menu: DEFAULT_MENU, categories: [] };
  }
}
