import { useRef, type PointerEvent, type ReactNode } from "react";
import { Link } from "../components/LocalizedLink";
import { ArrowRight, HelpCircle, LayoutGrid, Sparkles } from "lucide-react";
import { whatsAppUrl } from "./WhatsAppLink";
import { socials, WhatsAppIcon } from "./SocialIcons";
import { approvedBrands } from "../data/brands";
import { linkCount, linkLabel, useSiteMenu } from "../state/siteMenu";
import { useCatalog } from "../state/Catalog";
import { useLocale } from "../i18n/Locale";

// A list of footer links with a glass highlight that glides to whichever link is under the
// pointer or has keyboard focus.
function FooterLinkList({ children }: { children: ReactNode }) {
  const pill = useRef<HTMLSpanElement>(null);
  const moveTo = (target: EventTarget | null) => {
    const link = target instanceof Element ? target.closest("a") : null;
    const el = pill.current;
    if (!link || !el) return;
    el.style.setProperty("--pill-y", `${link.offsetTop}px`);
    el.style.setProperty("--pill-h", `${link.offsetHeight}px`);
    el.classList.add("is-visible");
  };
  const hide = () => pill.current?.classList.remove("is-visible");
  return <ul className="footer-links" onPointerOver={(event) => moveTo(event.target)} onFocus={(event) => moveTo(event.target)} onPointerLeave={hide} onBlur={hide}>
    <span className="footer-links-pill" ref={pill} aria-hidden="true" />
    {children}
  </ul>;
}

function FooterLink({ to, children, detail }: { to: string; children: ReactNode; detail?: ReactNode }) {
  return <li>
    <Link to={to}>
      <span className="footer-link-label">{children}</span>
      {detail}
      <ArrowRight className="footer-link-arrow" size={14} aria-hidden="true" />
    </Link>
  </li>;
}

// One of the footer's panels: a glass card whose surface and border light up where the pointer is.
function FooterPanel({ title, icon, count, children }: { title: string; icon: ReactNode; count?: number; children: ReactNode }) {
  const torch = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--x", `${event.clientX - box.left}px`);
    event.currentTarget.style.setProperty("--y", `${event.clientY - box.top}px`);
  };
  return <div className="footer-panel" onPointerMove={torch}>
    <p className="footer-panel-heading">
      <span className="footer-panel-icon" aria-hidden="true">{icon}</span>
      <span className="footer-panel-title">{title}</span>
      {count !== undefined && <span className="footer-panel-count">{count}</span>}
    </p>
    {children}
  </div>;
}

// The site footer, set apart from the light page on a deep ink: a light travelling along its
// top edge, soft pink and blue glows drifting behind it, the brand, the newsletter and every
// way to reach the shop on one side, its categories, brands and help pages on the other, then
// the copyright line.
export default function Footer() {
  const { products } = useCatalog();
  const { t, language } = useLocale();
  // The Shop menu the owner set in the admin, minus entries with nothing in them right now.
  const shopLinks = useSiteMenu().shop
    .filter((link) => !link.external)
    .map((link) => ({ link, count: linkCount(products, link) }))
    .filter(({ count }) => !products.length || count !== 0);
  const whatsapp = whatsAppUrl(language === "ar" ? "مرحباً بويز آند غيرلز! لدي سؤال عن المتجر." : "Hello Boys & Girlz! I have a question about your shop.");
  return <footer className="site-footer-v2">
    <div className="footer-beam" aria-hidden="true"><span /></div>
    <div className="footer-glows" aria-hidden="true">
      <span className="footer-glow footer-glow-top" />
      <span className="footer-glow footer-glow-pink" />
      <span className="footer-glow footer-glow-blue" />
    </div>

    <div className="footer-inner page-width">
      <div className="footer-grid">
        <div className="footer-brand">
          <p>{t("A children's shop in Lebanon")}</p>
          <ul className="footer-socials">
            {socials.map(({ name, href, Icon }) => <li key={name}><a href={href} target="_blank" rel="noreferrer" aria-label={name} title={name}><Icon size={18} /></a></li>)}
            {whatsapp && <li><a href={whatsapp} target="_blank" rel="noreferrer" aria-label="WhatsApp" title="WhatsApp"><WhatsAppIcon size={18} /></a></li>}
          </ul>
        </div>

        <div className="footer-panels">
          <FooterPanel title={t("Shop")} icon={<LayoutGrid size={14} />} count={products.length}>
            <FooterLinkList>
              {shopLinks.map(({ link, count }) => <FooterLink key={link.key} to={link.href}
                detail={count != null ? <span className="footer-link-count">{count}</span> : undefined}>{linkLabel(link, language, t)}</FooterLink>)}
              <FooterLink to="/brands" detail={<span className="footer-link-count">{approvedBrands.length}</span>}>{t("All brands")}</FooterLink>
              <FooterLink to="/shop"><strong>{t("Shop all")}</strong></FooterLink>
            </FooterLinkList>
          </FooterPanel>

          <FooterPanel title={t("Help")} icon={<HelpCircle size={14} />}>
            <FooterLinkList>
              <FooterLink to="/about">{t("About Us")}</FooterLink>
              <FooterLink to="/help/sizing">{t("Size Guide")}</FooterLink>
              <FooterLink to="/help/shipping">{t("Delivery in Lebanon")}</FooterLink>
              <FooterLink to="/help/returns">{t("Returns and exchanges")}</FooterLink>
              <FooterLink to="/faq">{t("Help & FAQs")}</FooterLink>
              <FooterLink to="/contact">{t("Contact")}</FooterLink>
            </FooterLinkList>
          </FooterPanel>
        </div>
      </div>
    </div>

    <div className="footer-bottom-v2">
      <div className="page-width">
        <span>© {new Date().getFullYear()} Boys & Girlz</span>
        <span className="footer-credit"><Sparkles size={13} aria-hidden="true" /> {t("Powered by")} <b dir="ltr">Olon Agency</b></span>
      </div>
    </div>
  </footer>;
}
