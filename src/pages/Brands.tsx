import { type CSSProperties } from "react";
import { Link } from "../components/LocalizedLink";
import { ArrowRight, ChevronRight } from "lucide-react";
import { approvedBrands } from "../data/brands";
import { SplitTitle } from "../components/HeroSection";
import { pageHeading } from "../config/seo";
import { useLocale } from "../i18n/Locale";

// The best-known brands, shown first in a row of their own.
const FEATURED = ["Carter's", "Disney", "Gap"];
// The shop's pink and blue, alternating, so the page stays on theme.
const tints = ["#fc538e", "#00a8f0"];

// Every brand the shop carries: the leading three in a row, then an A–Z directory of pills that
// always show the full name, so the whole list reads at a glance on a phone.
export default function Brands() {
  const { t, language } = useLocale();
  const sorted = [...approvedBrands].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  const featured = FEATURED.filter((brand) => sorted.includes(brand as (typeof approvedBrands)[number]));
  const groups = new Map<string, string[]>();
  for (const brand of sorted.filter((b) => !FEATURED.includes(b))) {
    const letter = brand[0].toUpperCase();
    groups.set(letter, [...(groups.get(letter) ?? []), brand]);
  }

  return <div className="brands-v3 page-width">
    <nav className="breadcrumbs brands-v3-crumbs" aria-label="Breadcrumb">
      <Link to="/">{t("Home")}</Link><ChevronRight size={12} aria-hidden="true" />
      <Link to="/shop">{t("Shop")}</Link><ChevronRight size={12} aria-hidden="true" />
      <span>{t("Brands")}</span>
    </nav>
    <header className="brands-v3-head">
      <div className="about-fields" aria-hidden="true">
        <span className="about-field about-field-pink" />
        <span className="about-field about-field-blue" />
      </div>
      <div className="section-eyebrow">
        <span aria-hidden="true" />
        <h1 className="section-eyebrow-text shop-hero-keyword">{pageHeading("/brands", language)}</h1>
        <span aria-hidden="true" />
      </div>
      <p className="contact-title"><SplitTitle text={t("The brands we trust.")} byWord={language === "ar"} /></p>
      <p className="contact-lead">{t("Brands you'll find here")}</p>
    </header>

    <ul className="brands-featured" aria-label={t("Featured")}>
      {featured.map((brand, i) => <li key={brand} style={{ "--brand": tints[i % 2], "--i": i } as CSSProperties}>
        <small>{t("Featured")}</small><strong>{brand}</strong>
      </li>)}
    </ul>

    <div className="brands-az">
      {[...groups].map(([letter, brands], g) => <section key={letter} className="brands-az-group" aria-label={letter} style={{ "--i": g } as CSSProperties}>
        <span className="brands-az-letter" aria-hidden="true">{letter}</span>
        <ul>{brands.map((brand, i) => <li key={brand} style={{ "--brand": tints[(g + i) % 2] } as CSSProperties}>{brand}</li>)}</ul>
      </section>)}
    </div>

    <div className="brands-cta">
      <Link className="btn btn-pink" to="/shop">{t("Shop all")} <ArrowRight size={16} aria-hidden="true" /></Link>
    </div>
  </div>;
}
